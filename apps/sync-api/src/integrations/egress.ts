/**
 * The one way this server opens an outbound connection to a tenant-chosen URL.
 *
 * Three guarantees, each closing a hole the first webhook sender had:
 *
 * 1. **The address that is checked is the address that is dialled.** The host name is resolved
 *    ONCE, every resulting address is judged by `addressPolicy.ts`, and the socket is handed those
 *    vetted addresses through a custom `lookup` — Node never asks DNS a second time. A name that
 *    resolves to a public address for the check and to 10.0.0.5 for the connect (DNS rebinding)
 *    therefore cannot get through. If ANY address of a name is internal, the delivery is refused:
 *    a name that mixes public and private answers is either broken or hostile.
 * 2. **Redirects are never followed.** `node:http` does not follow them, and a 3xx is recorded as a
 *    failed delivery (`redirect`). A public receiver could otherwise bounce the signed POST to an
 *    internal or cleartext target the policy would have refused outright.
 * 3. **Every attempt is bounded.** One deadline covers DNS, connect, TLS and the response head; the
 *    body is never read.
 *
 * `fetch` was replaced rather than configured: its redirect mode can be set, but the global
 * `fetch` offers no supported way to pin the dialled address to the one that was vetted.
 */
import { request as httpRequest, type ClientRequest, type IncomingMessage } from 'node:http'
import { request as httpsRequest } from 'node:https'
import { lookup as dnsLookup } from 'node:dns/promises'
import type { LookupAddress } from 'node:dns'
import { isIP } from 'node:net'
import type { WebhookDeliveryError } from '@kenelafia/api-contract'
import { isProductionRuntime } from '../config.js'
import { checkWebhookUrl, isAllowedDestination, type EgressPolicy } from './addressPolicy.js'

/** One attempt — DNS, connect, TLS and the response head together — may take this long. */
export const WEBHOOK_ATTEMPT_TIMEOUT_MS = 5_000

/**
 * Reads the development-only loopback switch (`WEBHOOK_DEV_ALLOW_LOOPBACK=true`).
 *
 * It lets a developer or a test point a webhook at a receiver on this same machine, over plain
 * HTTP. It is NEVER honoured in production, and {@link assertWebhookEgressConfig} refuses to boot a
 * production process that sets it, so a copied development `.env` cannot quietly open the operator's
 * loopback to every tenant (no silent magic).
 */
export function webhookEgressPolicy(): EgressPolicy {
  return {
    allowLoopback: process.env.WEBHOOK_DEV_ALLOW_LOOPBACK?.trim() === 'true' && !isProductionRuntime(),
  }
}

/** Boot check: a production process with the loopback switch on, or a typo in it, does not start. */
export function assertWebhookEgressConfig(): void {
  // Spelled out (not through a constant) so the config-surface gate can see the read.
  const raw = process.env.WEBHOOK_DEV_ALLOW_LOOPBACK?.trim() ?? ''
  if (raw !== '' && raw !== 'true' && raw !== 'false') {
    throw new Error(
      `WEBHOOK_DEV_ALLOW_LOOPBACK must be "true" or "false" when set (got ${JSON.stringify(raw)}).`,
    )
  }
  if (raw === 'true' && isProductionRuntime()) {
    throw new Error(
      'WEBHOOK_DEV_ALLOW_LOOPBACK=true is a development setting and is refused when NODE_ENV=production: ' +
        'it would let any facility administrator point a webhook at this server itself.',
    )
  }
}

interface ResolvedAddress {
  address: string
  family: 4 | 6
}

/** Name → addresses. Injected in tests so "a name that resolves to 10.0.0.5" needs no real DNS. */
export type Resolver = (hostname: string) => Promise<ResolvedAddress[]>

/** The system resolver (`getaddrinfo`), which also reads `/etc/hosts` — as the socket would. */
export const systemResolver: Resolver = async (hostname) => {
  const rows = await dnsLookup(hostname, { all: true, order: 'verbatim' })
  return rows.map((row) => ({ address: row.address, family: row.family === 6 ? 6 : 4 }))
}

export type HostVetting =
  | { ok: true; addresses: ResolvedAddress[] }
  | { ok: false; error: Extract<WebhookDeliveryError, 'dns' | 'address_refused' | 'timeout'> }

function withDeadline<T>(work: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('deadline')), ms)
    timer.unref()
    work.then(
      (value) => {
        clearTimeout(timer)
        resolve(value)
      },
      (err: unknown) => {
        clearTimeout(timer)
        reject(err instanceof Error ? err : new Error('resolve failed'))
      },
    )
  })
}

/**
 * Resolve a host and judge every address it yields. An IP literal is judged as is.
 */
export async function resolveAndVet(
  host: string,
  policy: EgressPolicy,
  resolve: Resolver,
  timeoutMs: number = WEBHOOK_ATTEMPT_TIMEOUT_MS,
): Promise<HostVetting> {
  const family = isIP(host)
  if (family === 4 || family === 6) {
    return isAllowedDestination(host, policy)
      ? { ok: true, addresses: [{ address: host, family }] }
      : { ok: false, error: 'address_refused' }
  }
  let addresses: ResolvedAddress[]
  try {
    addresses = await withDeadline(resolve(host), timeoutMs)
  } catch (err) {
    return { ok: false, error: err instanceof Error && err.message === 'deadline' ? 'timeout' : 'dns' }
  }
  if (addresses.length === 0) return { ok: false, error: 'dns' }
  if (!addresses.every((a) => isAllowedDestination(a.address, policy))) {
    return { ok: false, error: 'address_refused' }
  }
  return { ok: true, addresses }
}

export type EgressOutcome =
  | { ok: true; status: number; error: null }
  | { ok: false; status: number | null; error: WebhookDeliveryError }

export interface PostOptions {
  policy: EgressPolicy
  resolve: Resolver
  timeoutMs: number
}

type LookupCallback = (
  err: NodeJS.ErrnoException | null,
  address: string | LookupAddress[],
  family?: number,
) => void

/**
 * A `lookup` for `net.connect` that answers only with the addresses already vetted for `host`.
 * Node (≥ 20) asks with `{ all: true }` when it races address families, so both shapes are served.
 */
function pinnedLookup(host: string, addresses: readonly ResolvedAddress[]) {
  return (hostname: string, options: { all?: boolean }, callback: LookupCallback): void => {
    if (hostname.toLowerCase().replace(/\.$/, '') !== host) {
      const err: NodeJS.ErrnoException = new Error('lookup for a host that was not vetted')
      err.code = 'EWEBHOOKADDRESS'
      callback(err, '')
      return
    }
    if (options.all) {
      callback(
        null,
        addresses.map((a) => ({ address: a.address, family: a.family })),
      )
      return
    }
    callback(null, addresses[0].address, addresses[0].family)
  }
}

function errorFromSocket(err: NodeJS.ErrnoException): WebhookDeliveryError {
  if (err.code === 'EWEBHOOKADDRESS') return 'address_refused'
  if (err.code === 'ENOTFOUND' || err.code === 'EAI_AGAIN') return 'dns'
  return 'network'
}

/**
 * POST `body` to `rawUrl` under the egress policy. Never throws: every failure is an outcome.
 */
export async function postWebhook(
  rawUrl: string,
  body: string,
  headers: Readonly<Record<string, string>>,
  options: PostOptions,
): Promise<EgressOutcome> {
  // The stored URL is judged again under TODAY's policy: one registered while the development
  // switch was on must not keep reaching loopback after it is turned off.
  const checked = checkWebhookUrl(rawUrl, options.policy)
  if (!checked.ok) return { ok: false, status: null, error: 'address_refused' }

  const started = Date.now()
  const vetted = await resolveAndVet(checked.host, options.policy, options.resolve, options.timeoutMs)
  if (!vetted.ok) return { ok: false, status: null, error: vetted.error }
  const remaining = Math.max(1, options.timeoutMs - (Date.now() - started))

  return new Promise<EgressOutcome>((settleOutcome) => {
    let settled = false
    let req: ClientRequest | null = null
    const settle = (outcome: EgressOutcome): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      settleOutcome(outcome)
      // Nothing more is wanted from this socket: the status line is the whole answer.
      req?.destroy()
    }
    const timer = setTimeout(() => settle({ ok: false, status: null, error: 'timeout' }), remaining)
    timer.unref()

    const send = checked.url.protocol === 'https:' ? httpsRequest : httpRequest
    req = send(
      checked.url,
      {
        method: 'POST',
        headers: { ...headers, 'Content-Length': String(Buffer.byteLength(body)) },
        // A fresh connection per attempt: a pooled socket would skip the vetted lookup.
        agent: false,
        lookup: pinnedLookup(checked.host, vetted.addresses),
      },
      (res: IncomingMessage) => {
        res.on('error', () => undefined)
        res.resume()
        const status = res.statusCode ?? 0
        if (status >= 200 && status < 300) settle({ ok: true, status, error: null })
        else if (status >= 300 && status < 400) settle({ ok: false, status, error: 'redirect' })
        else settle({ ok: false, status, error: 'http_status' })
      },
    )
    req.on('error', (err: NodeJS.ErrnoException) =>
      settle({ ok: false, status: null, error: errorFromSocket(err) }),
    )
    req.end(body)
  })
}

/**
 * Worth trying again? A receiver that is down, slow or overloaded may recover; one that answered
 * 4xx, redirected, or sits on a refused address will answer the same way next time.
 */
export function isRetryable(outcome: EgressOutcome): boolean {
  if (outcome.ok) return false
  switch (outcome.error) {
    case 'timeout':
    case 'network':
    case 'dns':
      return true
    case 'http_status':
      return outcome.status === 408 || outcome.status === 429 || (outcome.status ?? 0) >= 500
    case 'redirect':
    case 'address_refused':
      return false
  }
}
