import { describe, expect, it, afterEach } from 'vitest'
import { serve } from '@hono/node-server'
import { Hono } from 'hono'
import { connect, type Socket } from 'node:net'
import { Server as NodeHttpServer } from 'node:http'
import {
  HTTP_HANDLER_TIMEOUT_MS,
  HTTP_HEADERS_TIMEOUT_MS,
  HTTP_REQUEST_TIMEOUT_MS,
  HTTP_SOCKET_IDLE_TIMEOUT_MS,
  S3_COMMAND_TIMEOUT_MS,
  S3_CONNECT_TIMEOUT_MS,
  S3_HEALTH_TIMEOUT_MS,
  S3_SOCKET_TIMEOUT_MS,
} from './timeouts.js'
import { ASSISTANT_HANDLER_TIMEOUT_MS, ASSISTANT_PROVIDER_TIMEOUT_MS } from '../assistant/config.js'
import { requestDeadline } from './requestDeadline.js'

/**
 * The ordering invariant is the whole point of putting these constants in one file.
 * A reviewer can read six numbers and get the arithmetic wrong; this cannot. Each assertion names
 * the failure it prevents, because a bare `toBeLessThan` teaches the next person nothing about why
 * the order matters.
 */
describe('the timeout ladder is ordered', () => {
  it('bounds a connect attempt below one socket attempt', () => {
    // A connect timeout at or above the socket timeout would make the socket timeout unreachable:
    // every failure would report as a connect failure, including a genuinely half-open store.
    expect(S3_CONNECT_TIMEOUT_MS).toBeLessThan(S3_SOCKET_TIMEOUT_MS)
  })

  it('bounds one socket attempt below the whole-command budget', () => {
    // The SDK retries. If one attempt could consume the command budget, the budget would cut the
    // FIRST attempt and no retry would ever run — a transient blip would surface as a hard failure.
    expect(S3_SOCKET_TIMEOUT_MS).toBeLessThan(S3_COMMAND_TIMEOUT_MS)
  })

  it('keeps the health probe cheaper than a real command', () => {
    // `/api/v1/health` is the container healthcheck. A probe that waits the full command budget
    // makes a dead object store look like a dead API and gets the process restarted for being
    // honest.
    expect(S3_HEALTH_TIMEOUT_MS).toBeLessThan(S3_COMMAND_TIMEOUT_MS)
  })

  it('gives the handler strictly more room than the object store it may wait on', () => {
    // The inverse ordering is the trap this file exists to prevent: the request would be cut off
    // while the handler was still inside its own fail-closed path, so the purge accounting would
    // never see the typed failure the object-store budget produces.
    expect(HTTP_HANDLER_TIMEOUT_MS).toBeGreaterThan(S3_COMMAND_TIMEOUT_MS)
  })

  it('lets the socket idle bound outlast a handler that is merely thinking', () => {
    // A handler doing CPU or awaiting a slow dependency is a socket over which nothing flows. Set
    // below the handler budget, the inactivity timer would kill legitimate work — and it would
    // look exactly like the bug we are fixing. The assistant waits on a model the same way.
    expect(HTTP_SOCKET_IDLE_TIMEOUT_MS).toBeGreaterThan(HTTP_HANDLER_TIMEOUT_MS)
    expect(HTTP_SOCKET_IDLE_TIMEOUT_MS).toBeGreaterThan(ASSISTANT_HANDLER_TIMEOUT_MS)
    expect(ASSISTANT_HANDLER_TIMEOUT_MS).toBeGreaterThan(ASSISTANT_PROVIDER_TIMEOUT_MS)
  })

  it('keeps the headers timeout below the request timeout, as Node requires', () => {
    expect(HTTP_HEADERS_TIMEOUT_MS).toBeLessThan(HTTP_REQUEST_TIMEOUT_MS)
  })

  it('leaves room to upload a full push batch on a weak link', () => {
    // §6: a 2 MiB push body (SYNC_LIMITS.maxPushBodyBytes) must fit under 100 kbit/s, or the
    // product refuses the very connections it was built for. 2 MiB at 100 kbit/s ≈ 168 s.
    expect(HTTP_REQUEST_TIMEOUT_MS).toBeGreaterThanOrEqual(170_000)
  })

  it('leaves every bound finite and positive', () => {
    // "No timeout" is spelled `0` in Node and `undefined` in the SDK, and both were the bug.
    for (const ms of [
      S3_CONNECT_TIMEOUT_MS,
      S3_SOCKET_TIMEOUT_MS,
      S3_COMMAND_TIMEOUT_MS,
      S3_HEALTH_TIMEOUT_MS,
      HTTP_HANDLER_TIMEOUT_MS,
      HTTP_SOCKET_IDLE_TIMEOUT_MS,
      HTTP_REQUEST_TIMEOUT_MS,
      HTTP_HEADERS_TIMEOUT_MS,
    ]) {
      expect(Number.isFinite(ms)).toBe(true)
      expect(ms).toBeGreaterThan(0)
    }
  })
})

/**
 * The ladder above is arithmetic; this is the behaviour.
 *
 * `serverOptions.requestTimeout` alone does not work: Node's `requestTimeout` bounds *receiving*
 * the request and stops applying the moment the last body byte arrives. The first test below pins
 * that — a never-resolving handler under a 400 ms `requestTimeout` still holds its socket long
 * after — so nobody "simplifies" the middleware away. The second proves the middleware does what
 * the option cannot.
 */
describe('bounding a stalled handler', () => {
  let close: (() => Promise<void>) | undefined
  afterEach(async () => {
    await close?.()
    close = undefined
  })

  /** Boot an app on an ephemeral port and hand back its base URL. */
  const listen = async (app: Hono, serverOptions: Record<string, unknown>): Promise<string> => {
    const server = serve({ fetch: app.fetch, port: 0, hostname: '127.0.0.1', serverOptions })
    // Same narrowing `index.ts` does: these tests drive `http.Server` behaviour, so the type must
    // be the one production actually gets, not an assertion that hides a change.
    if (!(server instanceof NodeHttpServer)) throw new Error('expected an http.Server')
    await new Promise((resolve) => server.once('listening', resolve))
    const address = server.address()
    if (address === null || typeof address === 'string') throw new Error('expected a TCP address')
    close = () =>
      new Promise<void>((resolve) => {
        // `close` waits for open connections, and these tests deliberately hold one.
        server.closeAllConnections()
        server.close(() => resolve())
      })
    return `http://127.0.0.1:${String(address.port)}`
  }

  /** A handler that never returns — "stuck on non-SQL I/O", which no SQL budget can reach. */
  const stalling = (): Hono => {
    const app = new Hono()
    app.get('/stall', () => new Promise<Response>(() => {}))
    return app
  }

  it("Node's requestTimeout does NOT release a handler that never returns", async () => {
    const budgetMs = 300
    const base = await listen(stalling(), {
      requestTimeout: budgetMs,
      headersTimeout: budgetMs,
      // Node sweeps connections rather than arming a per-request timer; without this the sweep
      // interval (30 s) would dominate and the test would prove nothing either way.
      connectionsCheckingInterval: 50,
    })

    // A raw socket, not `fetch`: the subject is the CONNECTION. A fetch abort would only prove our
    // own client gave up.
    const socket: Socket = connect(new URL(base).port as unknown as number, '127.0.0.1')
    const closed = new Promise<'closed' | 'still-open'>((resolve) => {
      socket.once('close', () => resolve('closed'))
      setTimeout(() => resolve('still-open'), budgetMs * 10).unref()
    })
    socket.write('GET /stall HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n')

    // If this ever starts returning 'closed', Node changed its semantics and the middleware below
    // could be reconsidered. Until then, this is why the middleware exists.
    expect(await closed).toBe('still-open')
    socket.destroy()
  })

  it('the requestDeadline middleware answers a problem document and frees the socket', async () => {
    const budgetMs = 200
    const app = new Hono()
    app.use('*', requestDeadline(budgetMs))
    app.get('/stall', () => new Promise<Response>(() => {}))
    const base = await listen(app, {})

    const startedAt = Date.now()
    const res = await fetch(`${base}/stall`)
    const elapsed = Date.now() - startedAt

    expect(res.status).toBe(503)
    expect(res.headers.get('Content-Type')).toContain('application/problem+json')
    expect(res.headers.get('Retry-After')).toBe('1')
    const body: unknown = await res.json()
    expect(body).toMatchObject({ code: 'request.timeout' })
    // It answered BECAUSE of the budget, not because something refused the connection outright.
    expect(elapsed).toBeGreaterThanOrEqual(budgetMs - 50)
    expect(elapsed).toBeLessThan(budgetMs * 20)
  })

  it('lets a handler that finishes inside the budget through untouched', async () => {
    // The mirror-image sabotage: a guard verified only in the failing direction is how a bound that
    // rejects everything ships green.
    const app = new Hono()
    app.use('*', requestDeadline(5_000))
    app.get('/fast', (c) => c.json({ ok: true }))
    const base = await listen(app, {})

    const res = await fetch(`${base}/fast`)
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ ok: true })
  })

  it('propagates a handler failure instead of swallowing it into a timeout', async () => {
    const app = new Hono()
    app.onError((_err, c) => c.json({ handled: true }, 500))
    app.use('*', requestDeadline(5_000))
    app.get('/boom', () => {
      throw new Error('handler exploded')
    })
    const base = await listen(app, {})

    const res = await fetch(`${base}/boom`)
    expect(res.status).toBe(500)
    expect(await res.json()).toEqual({ handled: true })
  })
})
