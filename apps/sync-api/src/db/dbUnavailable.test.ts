import { connect, createServer, type AddressInfo, type Server, type Socket } from 'node:net'
import { randomUUID } from 'node:crypto'
import type pg from 'pg'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createApp } from '../app.js'
import {
  bindDeviceToRole,
  openTestPool,
  seedSignedInSite,
  syncAuthHeaders,
  TEST_DB,
} from '../sync/testHelpers.js'
import { createPool, isDatabaseUnavailable, withTransaction } from './db.js'

/**
 * A database out of reach, on real connections: a closed port, a server that never answers, no
 * connection left, a session that ends inside a transaction. node-postgres gives some of these no
 * code, only a message: this file fails if an update of the driver changes one.
 */
let pool: pg.Pool

beforeAll(async () => {
  pool = await openTestPool()
})

afterAll(async () => {
  await pool?.end()
})

/** A pool with its own settings; the environment is put back once it is created. */
function poolWith(env: Record<string, string>): pg.Pool {
  const before = Object.fromEntries(Object.keys(env).map((key) => [key, process.env[key]]))
  Object.assign(process.env, env)
  try {
    return createPool()
  } finally {
    for (const [key, value] of Object.entries(before)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
  }
}

async function listen(
  onConnection: (socket: Socket) => void = () => undefined,
): Promise<{ server: Server; port: number; url: string }> {
  const server = createServer(onConnection)
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address() as AddressInfo
  return { server, port, url: `postgres://nobody:nothing@127.0.0.1:${port}/none_test` }
}

/** The address of a port nobody listens on. */
async function closedUrl(): Promise<string> {
  const { server, url } = await listen()
  await new Promise((resolve) => server.close(resolve))
  return url
}

const failureOf = (promise: Promise<unknown>): Promise<unknown> =>
  promise.then(
    () => undefined,
    (err: unknown) => err,
  )

describe('isDatabaseUnavailable', () => {
  it('recognises a server that refuses the connection', async () => {
    const down = poolWith({ DATABASE_URL: await closedUrl() })
    try {
      expect(isDatabaseUnavailable(await failureOf(down.query('SELECT 1')))).toBe(true)
    } finally {
      await down.end()
    }
  })

  it('recognises a server that accepts the connection and never answers', async () => {
    const { server, url } = await listen()
    const silent = poolWith({ DATABASE_URL: url, PG_CONNECT_TIMEOUT_MS: '200' })
    try {
      expect(isDatabaseUnavailable(await failureOf(silent.query('SELECT 1')))).toBe(true)
    } finally {
      await silent.end()
      server.close()
    }
  })

  it('recognises a pool with no connection left to give', async () => {
    const small = poolWith({
      DATABASE_URL: TEST_DB,
      PG_POOL_MAX: '1',
      PG_CONNECT_TIMEOUT_MS: '200',
    })
    const held = await small.connect()
    try {
      expect(isDatabaseUnavailable(await failureOf(small.query('SELECT 1')))).toBe(true)
    } finally {
      held.release()
      await small.end()
    }
  })

  it('recognises a session that ends during a query, and the next query of the same transaction', async () => {
    let next: unknown
    const during = await failureOf(
      withTransaction(pool, async (client) => {
        const ended = await failureOf(client.query('SELECT pg_terminate_backend(pg_backend_pid())'))
        next = await failureOf(client.query('SELECT 1'))
        throw ended
      }),
    )
    expect(isDatabaseUnavailable(during)).toBe(true)
    expect(isDatabaseUnavailable(next)).toBe(true)
  })

  it('recognises a connection cut during a query, whether it is closed or reset', async () => {
    const real = new URL(TEST_DB)
    for (const cut of ['destroy', 'resetAndDestroy'] as const) {
      let poolSide: Socket | undefined
      const { server, port } = await listen((socket) => {
        poolSide = socket
        const upstream = connect(Number(real.port), real.hostname)
        for (const side of [socket, upstream]) side.on('error', () => undefined)
        socket.pipe(upstream).pipe(socket)
      })
      const throughProxy = new URL(TEST_DB)
      throughProxy.host = `127.0.0.1:${port}`
      const proxied = poolWith({ DATABASE_URL: throughProxy.href, PG_POOL_MAX: '1' })
      try {
        await proxied.query('SELECT 1')
        const during = failureOf(proxied.query('SELECT pg_sleep(1)'))
        poolSide?.[cut]()
        const err = await during
        expect({ cut, lost: isDatabaseUnavailable(err) }).toEqual({ cut, lost: true })
      } finally {
        await proxied.end()
        server.close()
      }
    }
  })

  /** What Node raises on a request whose body stops arriving: the workstation's link, not ours. */
  it('leaves alone a workstation that hangs up while it sends its request', () => {
    const hungUp = Object.assign(new Error('aborted'), { code: 'ECONNRESET' })
    expect(isDatabaseUnavailable(hungUp)).toBe(false)
  })

  it('leaves alone a statement the database refused or cut short, and any other error', async () => {
    const cutShort = await failureOf(
      withTransaction(pool, async (client) => {
        await client.query("SET LOCAL statement_timeout = '20ms'")
        await client.query('SELECT pg_sleep(5)')
      }),
    )
    expect(cutShort).toMatchObject({ code: '57014' })
    const refused = await failureOf(pool.query('SELECT 1 / 0'))
    expect(refused).toMatchObject({ code: '22012' })
    // A bug of ours that PostgreSQL files under "connection exception".
    const misbound = await failureOf(pool.query('SELECT $1::int, $2::int', [1]))
    expect(misbound).toMatchObject({ code: '08P01' })
    for (const err of [cutShort, refused, misbound, new TypeError('not a function'), 'text', null]) {
      expect(isDatabaseUnavailable(err)).toBe(false)
    }
  })
})

describe('a request while the database is out of reach', () => {
  it('answers database.unavailable with a delay, not an internal error', async () => {
    const down = poolWith({ DATABASE_URL: await closedUrl() })
    try {
      const res = await createApp(down).request('/api/v1/facility/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          username: 'nobody',
          password: 'a-password-of-the-right-size-1',
          deviceId: randomUUID(),
        }),
      })
      expect(res.status).toBe(503)
      expect(await res.json()).toMatchObject({ code: 'database.unavailable' })
      expect(Number(res.headers.get('Retry-After'))).toBeGreaterThan(0)
    } finally {
      await down.end()
    }
  })

  /**
   * The pool loses PostgreSQL from its `n`th transaction on. Counting first, then losing it at each
   * one in turn, covers every step of a route: none may read as a refusal of access or as a record
   * that cannot be decrypted.
   */
  function losingFrom(n: number): { lossy: pg.Pool; transactions: () => number } {
    let opened = 0
    const connect = (): Promise<pg.PoolClient> => {
      opened += 1
      if (opened < n) return pool.connect()
      return Promise.reject(Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' }))
    }
    const lossy = new Proxy(pool, {
      get(target, key) {
        if (key === 'connect') return connect
        const value: unknown = Reflect.get(target, key)
        return typeof value === 'function' ? (value.bind(target) as unknown) : value
      },
    })
    return { lossy, transactions: () => opened }
  }

  async function expectUnavailableAtEveryStep(
    path: string,
    headers: Record<string, string>,
  ): Promise<void> {
    const whole = losingFrom(Infinity)
    expect((await createApp(whole.lossy).request(path, { headers })).status).toBe(200)
    expect(whole.transactions()).toBeGreaterThan(0)

    for (let step = 1; step <= whole.transactions(); step += 1) {
      const res = await createApp(losingFrom(step).lossy).request(path, { headers })
      const body = (await res.json()) as { code?: string }
      expect({ step, status: res.status, code: body.code }).toEqual({
        step,
        status: 503,
        code: 'database.unavailable',
      })
    }
  }

  it('says so at every step of a pull of patients, and of visits read without the sensitive ones', async () => {
    const site = await seedSignedInSite(pool)
    const physician = syncAuthHeaders(site.token, site.personSession)
    await expectUnavailableAtEveryStep('/api/v1/sync/entities/Patient', physician)

    const nurse = await bindDeviceToRole(pool, site.siteId, randomUUID(), randomUUID(), 'Nurse')
    await expectUnavailableAtEveryStep(
      '/api/v1/sync/entities/Encounter',
      syncAuthHeaders(nurse.token, nurse.personSession),
    )
  })

  it('says so at every step of the warehouse feed and of the OMOP archive', async () => {
    const site = await seedSignedInSite(pool)
    const etl = await bindDeviceToRole(pool, site.siteId, randomUUID(), randomUUID(), 'DataEngineer')
    const asEtl = { Authorization: `Bearer ${etl.token}` }
    await expectUnavailableAtEveryStep('/api/v1/data/entities?kind=Patient', asEtl)

    const secret = process.env.OMOP_PSEUDONYM_SECRET
    process.env.OMOP_PSEUDONYM_SECRET = 'test-omop-pseudonym-secret-with-32-characters'
    try {
      await expectUnavailableAtEveryStep('/api/v1/data/omop', asEtl)
    } finally {
      if (secret === undefined) delete process.env.OMOP_PSEUDONYM_SECRET
      else process.env.OMOP_PSEUDONYM_SECRET = secret
    }
  })
})
