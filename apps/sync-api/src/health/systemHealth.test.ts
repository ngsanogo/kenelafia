import { beforeAll, afterAll, afterEach, describe, expect, it } from 'vitest'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import pg from 'pg'
import { createApp } from '../app.js'
import { resetHealthSnapshotForTests } from './snapshot.js'
import { newToken, hashToken, deviceTokenExpiry } from '../auth/auth.js'
import { mintPersonSession, PERSON_SESSION_HEADER } from '../auth/personSession.js'
import { checkStorage, resetS3ClientForTests } from '../storage/s3.js'
import { probeBackup, probeDisk } from './probes.js'
import { renderPrometheus } from './metrics.js'
import { createPool, runMigrations } from '../db/db.js'
import { requireDatabase } from '../test/support.js'
import { openTestPool, TEST_PLATFORM_PASS } from '../sync/testHelpers.js'
import { VERSION } from '../version.js'
import type {
  ComponentHealth,
  PlatformLoginResponse,
  SystemHealthResponse,
} from '@kenelafia/api-contract'

/** Find one component of the health report by name, failing loudly if absent. */
function component(body: SystemHealthResponse, name: ComponentHealth['name']): ComponentHealth {
  const found = body.components.find((comp) => comp.name === name)
  if (!found) throw new Error(`system-health report is missing the "${name}" component`)
  return found
}

describe('checkStorage (unit)', () => {
  afterEach(() => {
    resetS3ClientForTests()
  })

  it('reports "disabled" when object storage is not configured', async () => {
    delete process.env.S3_ENDPOINT
    delete process.env.S3_BUCKET
    delete process.env.S3_ACCESS_KEY
    delete process.env.S3_SECRET_KEY
    resetS3ClientForTests()
    // An unconfigured store is a valid setup (a cabinet with no imaging), not a fault.
    expect(await checkStorage()).toBe('disabled')
  })
})

describe('probeBackup (unit)', () => {
  const original = process.env.BACKUP_STATUS_PATH
  afterEach(() => {
    if (original === undefined) delete process.env.BACKUP_STATUS_PATH
    else process.env.BACKUP_STATUS_PATH = original
    delete process.env.BACKUP_MAX_AGE_SECONDS
  })

  async function withHeartbeat(contents: string): Promise<string> {
    const dir = await mkdtemp(join(tmpdir(), 'kl-backup-'))
    const path = join(dir, 'last-backup.json')
    await writeFile(path, contents)
    process.env.BACKUP_STATUS_PATH = path
    return dir
  }

  it('reports "disabled" when no heartbeat path is configured (sidecar not wired in)', async () => {
    delete process.env.BACKUP_STATUS_PATH
    expect(await probeBackup()).toEqual({ name: 'backup', state: 'disabled' })
  })

  it('reports "down" with NO age when the heartbeat is missing (never completed a backup)', async () => {
    process.env.BACKUP_STATUS_PATH = join(tmpdir(), 'kl-heartbeat-does-not-exist.json')
    const res = await probeBackup()
    expect(res.state).toBe('down')
    expect(res.ageSeconds).toBeUndefined()
  })

  it('reports "up" with an age for a fresh backup', async () => {
    const now = 1_800_000_000_000
    const epochSeconds = Math.floor(now / 1000) - 3600
    const dir = await withHeartbeat(JSON.stringify({ schema: 1, epochSeconds }))
    const res = await probeBackup(now)
    expect(res.state).toBe('up')
    expect(res.ageSeconds).toBe(3600)
    await rm(dir, { recursive: true, force: true })
  })

  it('reports "down" WITH an age when the backup is stale (older than the max age)', async () => {
    const now = 1_800_000_000_000
    const ageSeconds = 7 * 24 * 3600
    const dir = await withHeartbeat(
      JSON.stringify({ epochSeconds: Math.floor(now / 1000) - ageSeconds }),
    )
    const res = await probeBackup(now)
    expect(res.state).toBe('down')
    expect(res.ageSeconds).toBe(ageSeconds)
    await rm(dir, { recursive: true, force: true })
  })

  it('reports "down" on a corrupt heartbeat rather than pretending fresh (fail-closed)', async () => {
    const dir = await withHeartbeat('not valid json {{')
    const res = await probeBackup()
    expect(res.state).toBe('down')
    expect(res.ageSeconds).toBeUndefined()
    await rm(dir, { recursive: true, force: true })
  })

  it('falls back to completedAt (ISO) when epochSeconds is absent', async () => {
    const now = Date.parse('2026-07-18T12:00:00Z')
    const dir = await withHeartbeat(JSON.stringify({ completedAt: '2026-07-18T11:00:00Z' }))
    const res = await probeBackup(now)
    expect(res.state).toBe('up')
    expect(res.ageSeconds).toBe(3600)
    await rm(dir, { recursive: true, force: true })
  })
})

describe('probeDisk (unit)', () => {
  const original = process.env.DISK_MONITOR_PATH
  afterEach(() => {
    if (original === undefined) delete process.env.DISK_MONITOR_PATH
    else process.env.DISK_MONITOR_PATH = original
  })

  it('reports byte figures for a readable filesystem', async () => {
    delete process.env.DISK_MONITOR_PATH // defaults to '/'
    const res = await probeDisk()
    expect(res.name).toBe('disk')
    expect(res.totalBytes ?? 0).toBeGreaterThan(0)
    expect(typeof res.freeBytes).toBe('number')
  })

  it('reports "down" (never throws) when the path cannot be read', async () => {
    process.env.DISK_MONITOR_PATH = join(tmpdir(), 'kl-no-such-dir-for-statfs-98765')
    expect(await probeDisk()).toEqual({ name: 'disk', state: 'down' })
  })
})

describe('renderPrometheus (unit)', () => {
  it('renders the snapshot as Prometheus exposition text', () => {
    const body = renderPrometheus(
      {
        status: 'ok',
        version: '9.9.9',
        serverTime: '2026-07-18T12:00:00.000Z',
        backupMaxAgeSeconds: 172800,
        components: [
          { name: 'database', state: 'up', latencyMs: 3 },
          { name: 'storage', state: 'disabled' },
          { name: 'backup', state: 'up', ageSeconds: 3600 },
          { name: 'disk', state: 'up', freeBytes: 40_000_000_000, totalBytes: 50_000_000_000 },
        ],
      },
      { uptimeSeconds: 120, residentMemoryBytes: 12_345_678 },
    )
    expect(body).toContain('# TYPE kenelafia_component_up gauge')
    expect(body).toContain('kenelafia_component_up{component="database"} 1')
    expect(body).toContain('kenelafia_component_up{component="storage"} 0')
    expect(body).toContain('kenelafia_component_disabled{component="storage"} 1')
    expect(body).toContain('kenelafia_backup_age_seconds 3600')
    expect(body).toContain('kenelafia_disk_free_bytes 40000000000')
    expect(body).toContain('kenelafia_build_info{version="9.9.9"} 1')
    expect(body).toContain('kenelafia_system_ok 1')
    // Exposition format requires a trailing newline.
    expect(body.endsWith('\n')).toBe(true)
  })

  it('exposes auth-refusal counters when signals have been recorded (go-live alert series)', async () => {
    const { noteAuthSignal, resetAuthSignalsForTests } = await import('../auth/authSignals.js')
    resetAuthSignalsForTests()
    noteAuthSignal('auth.invalid_credentials')
    noteAuthSignal('auth.invalid_credentials')
    noteAuthSignal('auth.mfa_required')
    try {
      const body = renderPrometheus(
        {
          status: 'ok',
          version: '9.9.9',
          serverTime: '2026-07-18T12:00:00.000Z',
          backupMaxAgeSeconds: 172800,
          components: [
            { name: 'database', state: 'up', latencyMs: 1 },
            { name: 'backup', state: 'up', ageSeconds: 900 },
          ],
        },
        { uptimeSeconds: 10, residentMemoryBytes: 1_000_000 },
      )
      expect(body).toContain('# TYPE kenelafia_auth_refusals_total counter')
      expect(body).toContain('kenelafia_auth_refusals_total{code="auth.invalid_credentials"} 2')
      expect(body).toContain('kenelafia_auth_refusals_total{code="auth.mfa_required"} 1')
      expect(body).toContain('kenelafia_backup_age_seconds 900')
    } finally {
      resetAuthSignalsForTests()
    }
  })
})

describe('GET /api/v1/platform/system-health (PostgreSQL integration)', () => {
  let pool: pg.Pool
  const siteId = `sys-health-${Date.now()}`
  const adminDeviceId = '00000000-0000-4000-8000-0000000010a1'
  const adminUserId = '00000000-0000-4000-8000-0000000010b1'
  let operatorToken = ''
  let facilityAdminToken = ''

  beforeAll(async () => {
    pool = await openTestPool()
    // Backup monitoring not wired in this suite → the backup component reports "disabled".
    delete process.env.BACKUP_STATUS_PATH
    // The disk component here asserts the ROUTE WIRING, not a threshold (thresholds are covered by
    // the unit tests): pin the floor near zero so a nearly-full CI runner cannot flip the overall
    // status to "degraded" and make an unrelated test flake.
    delete process.env.DISK_MONITOR_PATH
    process.env.DISK_MIN_FREE_RATIO = '0.0000001'
    delete process.env.METRICS_ENABLED
    delete process.env.METRICS_TOKEN

    const login = await createApp(pool).request('/api/v1/platform/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'platform', password: TEST_PLATFORM_PASS }),
    })
    expect(login.status).toBe(200)
    operatorToken = ((await login.json()) as PlatformLoginResponse).token

    // A facility administrator's workstation: holds `admin:sync`, which no longer opens this report.
    await pool.query(
      `INSERT INTO sites (id, name, code_prefix) VALUES ($1, 'CSCOM SysHealth', 'CSH')
       ON CONFLICT (id) DO NOTHING`,
      [siteId],
    )
    await pool.query(
      `INSERT INTO facility_users (site_id, user_id, username, name, role, password_hash)
       VALUES ($1, $2, 'admin-si', 'Admin SI', 'ItAdmin', $3)
       ON CONFLICT (site_id, user_id) DO NOTHING`,
      [siteId, adminUserId, JSON.stringify({ salt: 's', hash: 'h', iterations: 1 })],
    )
    facilityAdminToken = newToken()
    await pool.query(
      `INSERT INTO devices (id, site_id, label, token_hash, expires_at, user_id)
       VALUES ($1, $2, 'poste admin', $3, $4, $5)
       ON CONFLICT (id) DO NOTHING`,
      [adminDeviceId, siteId, hashToken(facilityAdminToken), deviceTokenExpiry(), adminUserId],
    )
  })

  afterAll(async () => {
    delete process.env.DISK_MIN_FREE_RATIO
    if (!pool) return
    await pool.query('DELETE FROM devices WHERE site_id = $1', [siteId])
    await pool.query('DELETE FROM facility_users WHERE site_id = $1', [siteId])
    await pool.query('DELETE FROM sites WHERE id = $1', [siteId])
    await pool.end()
  })

  it('returns the report to the platform operator: db up, storage disabled, status ok', async () => {
    const app = createApp(pool)
    const res = await app.request('/api/v1/platform/system-health', {
      headers: { Authorization: `Bearer ${operatorToken}` },
    })
    expect(res.status).toBe(200)
    const body = (await res.json()) as SystemHealthResponse
    expect(body.status).toBe('ok')
    // The build identifier lives here, behind authentication, never on the public probe. An
    // unstamped build must be RECOGNISABLE as unstamped rather than pass for a release.
    const stamped = process.env.APP_VERSION?.trim()
    expect(body.version).toBe(stamped != null && stamped !== '' ? stamped : '0.0.0-dev')
    expect(Date.parse(body.serverTime)).not.toBeNaN()

    const db = component(body, 'database')
    expect(db.state).toBe('up')
    expect(typeof db.latencyMs).toBe('number')

    const storage = component(body, 'storage')
    expect(storage.state).toBe('disabled')
    // A disabled component has nothing to time — no misleading latency.
    expect(storage.latencyMs).toBeUndefined()

    // Backup monitoring is not wired in this suite → disabled, not a fault.
    const backup = component(body, 'backup')
    expect(backup.state).toBe('disabled')
    expect(backup.ageSeconds).toBeUndefined()

    // Disk is always present; with the floor pinned near zero it reads up and carries byte figures.
    const disk = component(body, 'disk')
    expect(disk.state).toBe('up')
    expect(disk.totalBytes ?? 0).toBeGreaterThan(0)

    // Threshold always present so the UI can show "alarm after X" without guessing.
    expect(body.backupMaxAgeSeconds).toBe(48 * 60 * 60)
  })

  it("refuses a facility administrator's workstation: one server serves every facility", async () => {
    const app = createApp(pool)
    const res = await app.request('/api/v1/platform/system-health', {
      headers: { Authorization: `Bearer ${facilityAdminToken}` },
    })
    expect(res.status).toBe(401)
  })

  it('is gone from the facility surface, even for a signed-in facility administrator', async () => {
    const session = await mintPersonSession({ userId: adminUserId, siteId, deviceId: adminDeviceId })
    const app = createApp(pool)
    const res = await app.request('/api/v1/sync/system-health', {
      headers: { Authorization: `Bearer ${facilityAdminToken}`, [PERSON_SESSION_HEADER]: session.token },
    })
    expect(res.status).toBe(404)
  })

  it('refuses an unauthenticated request with 401', async () => {
    const app = createApp(pool)
    const res = await app.request('/api/v1/platform/system-health')
    expect(res.status).toBe(401)
  })

  describe('GET /metrics (Prometheus seam)', () => {
    // Held to the boot floor like every other secret: 32 characters at least.
    const SCRAPE_TOKEN = 'scrape-secret-32-characters-long!!'
    afterEach(() => {
      delete process.env.METRICS_ENABLED
      delete process.env.METRICS_TOKEN
    })

    it('does not exist (404) when metrics are disabled — no surface unless opted in', async () => {
      delete process.env.METRICS_ENABLED
      const app = createApp(pool)
      expect((await app.request('/metrics')).status).toBe(404)
    })

    it('serves Prometheus exposition text when enabled with a token', async () => {
      process.env.METRICS_ENABLED = 'true'
      process.env.METRICS_TOKEN = SCRAPE_TOKEN
      const app = createApp(pool)
      const res = await app.request('/metrics', {
        headers: { Authorization: `Bearer ${SCRAPE_TOKEN}` },
      })
      expect(res.status).toBe(200)
      expect(res.headers.get('content-type')).toContain('text/plain')
      const text = await res.text()
      expect(text).toContain('kenelafia_build_info')
      expect(text).toContain('kenelafia_component_up{component="database"}')
    })

    it('refuses to build the app when enabled without a token (fail-closed)', () => {
      process.env.METRICS_ENABLED = 'true'
      delete process.env.METRICS_TOKEN
      expect(() => createApp(pool)).toThrow(/METRICS_TOKEN/)
    })

    it('requires the bearer token when METRICS_TOKEN is set', async () => {
      process.env.METRICS_ENABLED = 'true'
      process.env.METRICS_TOKEN = SCRAPE_TOKEN
      const app = createApp(pool)
      expect((await app.request('/metrics')).status).toBe(401)
      expect(
        (await app.request('/metrics', { headers: { Authorization: 'Bearer wrong' } })).status,
      ).toBe(401)
      const ok = await app.request('/metrics', {
        headers: { Authorization: `Bearer ${SCRAPE_TOKEN}` },
      })
      expect(ok.status).toBe(200)
    })
  })
})

/**
 * THE PUBLIC PROBE TELLS THE TRUTH — and still says the service is alive.
 *
 * `/api/v1/health` is the endpoint an operator points their external monitoring at. It reported the database and nothing else, so it stayed green while backups
 * had been failing for six months, the disk sat at 99 %, and the object store was dead. Every one
 * of those was already measured by `probeBackup` / `probeDisk` — behind an admin-only screen that
 * nobody is watching at 02:00.
 *
 * The HTTP CODE must not follow, though: this endpoint is the container healthcheck
 * (`docker-compose.yml` exits non-zero on `!r.ok`), so answering 503 for a stale
 * backup would restart a working API in a loop — turning a monitoring gap into an outage.
 */
describe('/api/v1/health — honest body, liveness code', () => {
  let pool: pg.Pool
  let dir: string

  beforeAll(async () => {
    pool = createPool()
    await requireDatabase(pool)
    await runMigrations(pool)
    dir = await mkdtemp(join(tmpdir(), 'kl-health-'))
    // Hermetic: a neighbouring suite may have left S3 pointed somewhere unreachable, which would
    // make every case here read "degraded" for a reason that has nothing to do with what is tested.
    delete process.env.S3_ENDPOINT
    delete process.env.S3_BUCKET
    delete process.env.S3_ACCESS_KEY
    delete process.env.S3_SECRET_KEY
    delete process.env.DISK_MIN_FREE_RATIO
    resetS3ClientForTests()
  })

  afterAll(async () => {
    delete process.env.BACKUP_STATUS_PATH
    delete process.env.BACKUP_MAX_AGE_SECONDS
    resetHealthSnapshotForTests()
    await rm(dir, { recursive: true, force: true })
    if (pool) await pool.end()
  })

  afterEach(() => {
    resetHealthSnapshotForTests()
  })

  it('says degraded — with HTTP 200 — when the last backup is stale', async () => {
    const path = join(dir, 'stale.json')
    await writeFile(
      path,
      JSON.stringify({ completedAt: new Date(Date.now() - 30 * 24 * 3600 * 1000).toISOString() }),
    )
    process.env.BACKUP_STATUS_PATH = path
    process.env.BACKUP_MAX_AGE_SECONDS = '3600'
    resetHealthSnapshotForTests()

    const res = await createApp(pool).request('/api/v1/health')

    // Alive: the container healthcheck must keep passing.
    expect(res.status).toBe(200)
    const body = (await res.json()) as { status: string; db: string }
    // But not "ok": this is what an external probe reads, and a backup or disk fault must show.
    expect(body.status).toBe('degraded')
    expect(body.db).toBe('up')
    // Still no detail for an unauthenticated caller: which component failed stays admin-only,
    // as does the build identifier.
    expect(Object.keys(body).sort()).toEqual(['db', 'status'])
  })

  it('says ok when every component is healthy', async () => {
    const path = join(dir, 'fresh.json')
    await writeFile(path, JSON.stringify({ completedAt: new Date().toISOString() }))
    process.env.BACKUP_STATUS_PATH = path
    process.env.BACKUP_MAX_AGE_SECONDS = '3600'
    resetHealthSnapshotForTests()

    const res = await createApp(pool).request('/api/v1/health')
    expect(res.status).toBe(200)
    expect(((await res.json()) as { status: string }).status).toBe('ok')
  })

  /**
   * No build identifier on an unauthenticated surface.
   *
   * Asserted on the RAW body, not on a named field. A future change that re-adds the build string
   * under `build`, `rev` or inside a nested object would satisfy `body.version === undefined` and
   * still hand an anonymous caller the CVE-mapping key this test exists to withhold.
   *
   * Sabotage: put `version: VERSION` back in any of the three handlers — each case below fails,
   * naming the route.
   */
  it.each(['/api/v1/health', '/api/v1/live', '/api/v1/ready'])(
    '%s discloses no build identifier to an anonymous caller',
    async (route) => {
      // A weak VERSION would make the substring search below vacuous ('1' occurs everywhere).
      expect(VERSION.length).toBeGreaterThanOrEqual(5)

      const res = await createApp(pool).request(route)
      const raw = await res.text()

      expect(raw).not.toContain(VERSION)
      expect(raw.toLowerCase()).not.toContain('version')
    },
  )
})

/**
 * Split probes: Compose HEALTHCHECK and K8s readiness use `/ready`;
 * K8s liveness uses `/live` so a brief DB blip does not restart the process.
 */
describe('/api/v1/live and /api/v1/ready', () => {
  let pool: pg.Pool

  beforeAll(async () => {
    pool = createPool()
    await requireDatabase(pool)
    await runMigrations(pool)
    delete process.env.S3_ENDPOINT
    delete process.env.S3_BUCKET
    delete process.env.S3_ACCESS_KEY
    delete process.env.S3_SECRET_KEY
    resetS3ClientForTests()
  })

  afterAll(async () => {
    resetHealthSnapshotForTests()
    if (pool) await pool.end()
  })

  afterEach(() => {
    resetHealthSnapshotForTests()
  })

  it('live returns 200 without consulting the database body gate', async () => {
    const res = await createApp(pool).request('/api/v1/live')
    expect(res.status).toBe(200)
    const body = (await res.json()) as { status: string }
    expect(body.status).toBe('live')
  })

  it('ready returns 200 when the database is up', async () => {
    const res = await createApp(pool).request('/api/v1/ready')
    expect(res.status).toBe(200)
    const body = (await res.json()) as { status: string; db: string }
    expect(body.status).toBe('ready')
    expect(body.db).toBe('up')
  })

  it('ready returns 503 when the database probe is down', async () => {
    // A real pool whose server does not answer: nothing listens on port 1.
    const dead = new pg.Pool({
      connectionString: 'postgres://kenelafia:unused@127.0.0.1:1/kenelafia',
      connectionTimeoutMillis: 1_000,
    })
    const res = await createApp(dead).request('/api/v1/ready')
    await dead.end()
    expect(res.status).toBe(503)
    const body = (await res.json()) as { status: string; db: string }
    expect(body.status).toBe('not_ready')
    expect(body.db).toBe('down')
  })
})
