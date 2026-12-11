/**
 * The outbound HTTP path of webhooks, against real sockets on 127.0.0.1.
 *
 * A receiver on loopback is only reachable because these tests pass `allowLoopback: true` — the
 * very switch production refuses. The strict-policy cases below prove the same receiver is NOT
 * reached without it: the server-side counter stays at zero.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import {
  assertWebhookEgressConfig,
  isRetryable,
  postWebhook,
  resolveAndVet,
  webhookEgressPolicy,
  type Resolver,
} from './egress.js'

const DEV = { allowLoopback: true }
const STRICT = { allowLoopback: false }

interface Hit {
  path: string
  host: string | undefined
  body: string
}

let handler: (req: IncomingMessage, res: ServerResponse) => void = (_req, res) => res.end()
const hits: Hit[] = []
let server: Server
let port = 0

beforeAll(async () => {
  server = createServer((req, res) => {
    let body = ''
    req.on('data', (chunk: Buffer) => (body += chunk.toString('utf8')))
    req.on('end', () => {
      hits.push({ path: req.url ?? '', host: req.headers.host, body })
      handler(req, res)
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  port = (server.address() as AddressInfo).port
})

afterAll(async () => {
  server.closeAllConnections()
  await new Promise<void>((resolve) => server.close(() => resolve()))
})

afterEach(() => {
  hits.length = 0
  handler = (_req, res) => res.end()
})

const noDns: Resolver = () => Promise.reject(new Error('no DNS in this test'))

function post(url: string, policy = DEV, resolve: Resolver = noDns, timeoutMs = 2_000) {
  return postWebhook(
    url,
    '{"ping":1}',
    { 'Content-Type': 'application/json' },
    {
      policy,
      resolve,
      timeoutMs,
    },
  )
}

describe('resolveAndVet', () => {
  const fixed =
    (...addresses: string[]): Resolver =>
    () =>
      Promise.resolve(addresses.map((address) => ({ address, family: address.includes(':') ? 6 : 4 })))

  it('accepts a name whose every address is public', async () => {
    expect(await resolveAndVet('hooks.example.org', STRICT, fixed('93.184.215.14'))).toEqual({
      ok: true,
      addresses: [{ address: '93.184.215.14', family: 4 }],
    })
  })

  it('refuses a name that resolves to a private, loopback or metadata address', async () => {
    for (const address of ['10.0.0.5', '127.0.0.1', '169.254.169.254', 'fd00::1', '::ffff:10.0.0.5']) {
      expect(await resolveAndVet('hooks.example.org', STRICT, fixed(address)), address).toEqual({
        ok: false,
        error: 'address_refused',
      })
    }
  })

  it('refuses a name that mixes a public and a private answer', async () => {
    expect(await resolveAndVet('hooks.example.org', STRICT, fixed('93.184.215.14', '10.0.0.5'))).toEqual(
      {
        ok: false,
        error: 'address_refused',
      },
    )
  })

  it('reports a name that does not resolve, and one that resolves too slowly', async () => {
    expect(await resolveAndVet('nowhere.example.org', STRICT, noDns)).toEqual({
      ok: false,
      error: 'dns',
    })
    expect(await resolveAndVet('nowhere.example.org', STRICT, fixed())).toEqual({
      ok: false,
      error: 'dns',
    })
    const hang: Resolver = () => new Promise(() => undefined)
    expect(await resolveAndVet('slow.example.org', STRICT, hang, 50)).toEqual({
      ok: false,
      error: 'timeout',
    })
  })

  it('judges an IP literal without asking DNS', async () => {
    expect(await resolveAndVet('10.0.0.5', STRICT, noDns)).toEqual({
      ok: false,
      error: 'address_refused',
    })
    expect(await resolveAndVet('8.8.8.8', STRICT, noDns)).toEqual({
      ok: true,
      addresses: [{ address: '8.8.8.8', family: 4 }],
    })
  })
})

describe('postWebhook', () => {
  it('delivers to a 2xx receiver', async () => {
    handler = (_req, res) => {
      res.statusCode = 204
      res.end()
    }
    expect(await post(`http://127.0.0.1:${port}/hook`)).toEqual({ ok: true, status: 204, error: null })
    expect(hits).toHaveLength(1)
    expect(hits[0].body).toBe('{"ping":1}')
  })

  it('records a non-2xx answer as a failure with its status', async () => {
    handler = (_req, res) => {
      res.statusCode = 503
      res.end('busy')
    }
    expect(await post(`http://127.0.0.1:${port}/hook`)).toEqual({
      ok: false,
      status: 503,
      error: 'http_status',
    })
  })

  it('never follows a redirect: the 3xx is the outcome and the target is never contacted', async () => {
    handler = (req, res) => {
      if (req.url === '/hook') {
        res.statusCode = 302
        res.setHeader('Location', `http://127.0.0.1:${port}/internal-target`)
      }
      res.end()
    }
    expect(await post(`http://127.0.0.1:${port}/hook`)).toEqual({
      ok: false,
      status: 302,
      error: 'redirect',
    })
    expect(hits.map((h) => h.path)).toEqual(['/hook'])
  })

  it('gives up on a receiver that does not answer in time', async () => {
    handler = () => undefined // never responds
    const started = Date.now()
    expect(await post(`http://127.0.0.1:${port}/hook`, DEV, noDns, 150)).toEqual({
      ok: false,
      status: null,
      error: 'timeout',
    })
    expect(Date.now() - started).toBeLessThan(2_000)
  })

  it('reports a closed port as a network failure', async () => {
    const closed = createServer()
    await new Promise<void>((resolve) => closed.listen(0, '127.0.0.1', resolve))
    const closedPort = (closed.address() as AddressInfo).port
    await new Promise<void>((resolve) => closed.close(() => resolve()))
    expect(await post(`http://127.0.0.1:${closedPort}/hook`)).toEqual({
      ok: false,
      status: null,
      error: 'network',
    })
  })

  it('without the development switch, refuses loopback before any connection is made', async () => {
    expect(await post(`http://127.0.0.1:${port}/hook`, STRICT)).toEqual({
      ok: false,
      status: null,
      error: 'address_refused',
    })
    expect(hits).toHaveLength(0)
  })

  it('refuses a public-looking name that resolves to a private address, without connecting', async () => {
    let asked = 0
    const rebinding: Resolver = () => {
      asked++
      return Promise.resolve([{ address: '127.0.0.1', family: 4 }])
    }
    expect(await post(`https://hooks.example.org:${port}/hook`, STRICT, rebinding)).toEqual({
      ok: false,
      status: null,
      error: 'address_refused',
    })
    expect(asked).toBe(1)
    expect(hits).toHaveLength(0)
  })

  it('dials exactly the address it vetted: the socket never asks DNS again', async () => {
    let asked = 0
    const once: Resolver = () => {
      asked++
      return Promise.resolve([{ address: '127.0.0.1', family: 4 }])
    }
    // `.localhost` is a loopback name, allowed under the switch. The system resolver is never
    // consulted: if it were, a second lookup would be counted or would fail outright.
    const outcome = await post(`http://receiver.localhost:${port}/hook`, DEV, once)
    expect(outcome).toEqual({ ok: true, status: 200, error: null })
    expect(asked).toBe(1)
    expect(hits[0].host).toBe(`receiver.localhost:${port}`)
  })
})

describe('isRetryable', () => {
  it('retries what may recover and stops on what will answer the same way', () => {
    expect(isRetryable({ ok: false, status: null, error: 'timeout' })).toBe(true)
    expect(isRetryable({ ok: false, status: null, error: 'network' })).toBe(true)
    expect(isRetryable({ ok: false, status: null, error: 'dns' })).toBe(true)
    expect(isRetryable({ ok: false, status: 500, error: 'http_status' })).toBe(true)
    expect(isRetryable({ ok: false, status: 429, error: 'http_status' })).toBe(true)
    expect(isRetryable({ ok: false, status: 408, error: 'http_status' })).toBe(true)
    expect(isRetryable({ ok: false, status: 400, error: 'http_status' })).toBe(false)
    expect(isRetryable({ ok: false, status: 401, error: 'http_status' })).toBe(false)
    expect(isRetryable({ ok: false, status: 302, error: 'redirect' })).toBe(false)
    expect(isRetryable({ ok: false, status: null, error: 'address_refused' })).toBe(false)
    expect(isRetryable({ ok: true, status: 200, error: null })).toBe(false)
  })
})

describe('the development loopback switch', () => {
  const saved = { switch: process.env.WEBHOOK_DEV_ALLOW_LOOPBACK, env: process.env.NODE_ENV }
  afterEach(() => {
    if (saved.switch === undefined) delete process.env.WEBHOOK_DEV_ALLOW_LOOPBACK
    else process.env.WEBHOOK_DEV_ALLOW_LOOPBACK = saved.switch
    process.env.NODE_ENV = saved.env
  })

  it('is off unless set, and never on in production', () => {
    delete process.env.WEBHOOK_DEV_ALLOW_LOOPBACK
    process.env.NODE_ENV = 'development'
    expect(webhookEgressPolicy()).toEqual({ allowLoopback: false })
    process.env.WEBHOOK_DEV_ALLOW_LOOPBACK = 'true'
    expect(webhookEgressPolicy()).toEqual({ allowLoopback: true })
    process.env.NODE_ENV = 'production'
    expect(webhookEgressPolicy()).toEqual({ allowLoopback: false })
  })

  it('stops a production boot that sets it, and any boot with a typo in it', () => {
    process.env.NODE_ENV = 'production'
    process.env.WEBHOOK_DEV_ALLOW_LOOPBACK = 'true'
    expect(() => assertWebhookEgressConfig()).toThrow(/refused when NODE_ENV=production/)
    process.env.WEBHOOK_DEV_ALLOW_LOOPBACK = 'false'
    expect(() => assertWebhookEgressConfig()).not.toThrow()
    process.env.NODE_ENV = 'development'
    process.env.WEBHOOK_DEV_ALLOW_LOOPBACK = 'yes'
    expect(() => assertWebhookEgressConfig()).toThrow(/must be "true" or "false"/)
    process.env.WEBHOOK_DEV_ALLOW_LOOPBACK = 'true'
    expect(() => assertWebhookEgressConfig()).not.toThrow()
  })
})
