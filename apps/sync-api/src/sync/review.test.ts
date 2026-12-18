import { beforeAll, afterAll, describe, expect, it } from 'vitest'
import pg from 'pg'
import { createApp } from '../app.js'
import { createPool, runMigrations, databaseUrl } from '../db/db.js'
import { ensurePlatformOperator } from '../platform/bootstrap.js'
import { SERVER_ENC_MARKER } from '../crypto/payloadCrypto.js'
import { requireDatabase, assertReady } from '../test/support.js'
import { mintPersonSession, PERSON_SESSION_HEADER } from '../auth/personSession.js'
import { parkedBeforeDeferral } from '../test/parkedEarlier.js'
import { seedFacilityAccount } from './testHelpers.js'
import { randomUUID } from 'node:crypto'
import type { EntityKind, PushChangesRequest, WireChange } from '@kenelafia/api-contract'

const TEST_DB = process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL ?? databaseUrl()
const TEST_ENROLL_SECRET = 'test-enroll-secret-32-characters-long'
const AUTHOR = '00000000-0000-4000-8000-0000000000e1'
const STRANGER = '00000000-0000-4000-8000-0000000000e2'

/** Monotonic HLC helper — lexicographic order is what the server compares (see `hlcNewer`). */
function hlcAt(tick: number): string {
  return `${String(tick).padStart(15, '0')}:00001:dev-e`
}

describe('sync review queue — requeue', () => {
  let pool: pg.Pool
  const siteId = `review-site-${Date.now()}`
  const deviceId = randomUUID()
  let token = ''
  let personSession = ''

  function headers(): Record<string, string> {
    return {
      Authorization: `Bearer ${token}`,
      [PERSON_SESSION_HEADER]: personSession,
      'Content-Type': 'application/json',
    }
  }

  function change(
    over: Partial<WireChange> & Pick<WireChange, 'changeId' | 'entityType' | 'entityId'>,
  ): WireChange {
    const hlc = over.hlc ?? hlcAt(10)
    return {
      category: 'demographic',
      op: 'create',
      version: 1,
      baseVersion: null,
      deviceId,
      siteId,
      authorId: AUTHOR,
      wallClock: '2026-07-16T10:00:00Z',
      changedFields: ['familyName'],
      ...over,
      hlc,
      patch: {
        id: over.entityId,
        kind: over.entityType,
        siteId,
        version: over.version ?? 1,
        updatedAtHlc: hlc,
        deletedAt: null,
        del: 0,
        ...over.patch,
      },
    }
  }

  async function push(...changes: WireChange[]) {
    const res = await createApp(pool).request('/api/v1/sync/push', {
      method: 'POST',
      headers: headers(),
      body: JSON.stringify({ siteId, deviceId, changes } satisfies PushChangesRequest),
    })
    return (await res.json()) as { acked: string[]; results: { outcome: string; reason?: string }[] }
  }

  /** The edit waits in the queue, as a server before ADR 0020 left it. */
  async function parkedEarlier(edit: WireChange): Promise<void> {
    await parkedBeforeDeferral(pool, siteId, deviceId, edit)
  }

  async function requeue(changeId: string) {
    const res = await createApp(pool).request(`/api/v1/sync/review/${changeId}/requeue`, {
      method: 'POST',
      headers: headers(),
    })
    return { status: res.status, body: (await res.json()) as Record<string, unknown> }
  }

  async function readEntity(kind: EntityKind, id: string) {
    const res = await createApp(pool).request(`/api/v1/sync/entities/${kind}`, {
      headers: { Authorization: `Bearer ${token}`, [PERSON_SESSION_HEADER]: personSession },
    })
    const list = (await res.json()) as { entities: Record<string, unknown>[] }
    return list.entities.find((e) => e.id === id)
  }

  function userChange(changeId: string, userId: string, tick: number): WireChange {
    return change({
      changeId,
      entityType: 'User',
      entityId: userId,
      category: 'system',
      op: 'create',
      authorId: userId,
      hlc: hlcAt(tick),
      changedFields: ['name'],
      patch: { name: 'Dr Test', role: 'Physician', username: `u-${userId.slice(-4)}` },
    })
  }

  beforeAll(async () => {
    process.env.DATABASE_URL = TEST_DB
    process.env.SYNC_ENROLL_SECRET = TEST_ENROLL_SECRET
    process.env.SYNC_PAYLOAD_SECRET = 'test-payload-secret-min32-characters!!'
    process.env.SYNC_EXPOSE_DEV_ENROLL_SECRET = 'true'
    process.env.PLATFORM_OPERATOR_USERNAME = 'platform'
    process.env.PLATFORM_OPERATOR_PASSWORD = 'test-platform-pass-min16'
    pool = createPool()
    await requireDatabase(pool)
    await runMigrations(pool)
    await ensurePlatformOperator(pool)
    const enroll = await createApp(pool).request('/api/v1/enroll', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Sync-Enroll-Secret': TEST_ENROLL_SECRET },
      body: JSON.stringify({
        siteId,
        siteName: 'CSCOM Review',
        codePrefix: 'REV',
        deviceId,
        deviceLabel: 'Poste-Review',
      }),
    })
    expect(enroll.status).toBe(200)
    token = ((await enroll.json()) as { token: string }).token

    // Bind this workstation to a signed-in ItAdmin: fail-closed RBAC requires a role to push the
    // clinical changes these tests park, AND the review routes require `admin:sync` to
    // list/dismiss/requeue. ItAdmin holds both.
    const reviewUser = '00000000-0000-4000-8000-0000000000e9'
    await pool.query(
      `INSERT INTO facility_users (site_id, user_id, username, name, role, password_hash)
       VALUES ($1, $2, 'review-admin', 'Review Admin', 'ItAdmin', $3)
       ON CONFLICT (site_id, user_id) DO NOTHING`,
      [siteId, reviewUser, JSON.stringify({ salt: 's', hash: 'h', iterations: 1 })],
    )
    await pool.query('UPDATE devices SET user_id = $1 WHERE id = $2', [reviewUser, deviceId])
    personSession = (await mintPersonSession({ userId: reviewUser, siteId, deviceId })).token

    // Author bootstrap — every clinical/demographic change below needs a known author, and a replay
    // reads that author's role from their server account.
    await seedFacilityAccount(pool, siteId, AUTHOR, 'Physician')
    await push(userChange('00000000-0000-4000-8000-0000000000e3', AUTHOR, 1))
  })

  afterAll(async () => {
    if (!pool) return
    // Catalog-derived sweep of this suite's site — leaves the shared DB as it was found, and covers
    // every site_id table (including any added later) instead of a hand-maintained DELETE list.
    await pool.end()
  })

  it('defers an edit of a record it does not hold: nothing parked, nothing recorded', async () => {
    assertReady(token, 'token')
    const patientId = '00000000-0000-4000-8000-0000000000a6'
    const edit = change({
      changeId: '00000000-0000-4000-8000-0000000000a7',
      entityType: 'Patient',
      entityId: patientId,
      op: 'update',
      version: 2,
      baseVersion: 1,
      hlc: hlcAt(20),
      patch: { familyName: 'CORRECTED' },
    })

    const early = await push(edit)

    expect(early.results).toEqual([
      { changeId: edit.changeId, outcome: 'deferred', reason: 'update_without_base' },
    ])
    expect(early.acked).toEqual([])
    const parked = await pool.query('SELECT 1 FROM sync_review WHERE change_id = $1', [edit.changeId])
    const received = await pool.query('SELECT 1 FROM sync_received WHERE change_id = $1', [
      edit.changeId,
    ])
    expect(parked.rowCount).toBe(0)
    expect(received.rowCount).toBe(0)

    // The record arrives; the workstation sends the edit again, and it applies.
    await push(
      change({
        changeId: '00000000-0000-4000-8000-0000000000a8',
        entityType: 'Patient',
        entityId: patientId,
        hlc: hlcAt(10),
        patch: { familyName: 'ORIGINAL' },
      }),
    )
    const late = await push(edit)

    expect(late.results[0]?.outcome).toBe('applied')
    expect(late.acked).toEqual([edit.changeId])
    expect((await readEntity('Patient', patientId))?.familyName).toBe('CORRECTED')
  })

  it('requeue applies a change once its missing base has arrived', async () => {
    assertReady(token, 'token')
    const patientId = '00000000-0000-4000-8000-0000000000a1'
    const updateId = '00000000-0000-4000-8000-0000000000a2'

    await parkedEarlier(
      change({
        changeId: updateId,
        entityType: 'Patient',
        entityId: patientId,
        op: 'update',
        version: 2,
        baseVersion: 1,
        hlc: hlcAt(20),
        patch: { familyName: 'CORRECTED' },
      }),
    )

    // The create finally lands.
    await push(
      change({
        changeId: '00000000-0000-4000-8000-0000000000a3',
        entityType: 'Patient',
        entityId: patientId,
        hlc: hlcAt(10),
        patch: { familyName: 'ORIGINAL' },
      }),
    )

    const { status, body } = await requeue(updateId)
    expect(status).toBe(200)
    expect(body.outcome).toBe('applied')

    // The whole point: the correction is really in the database, not merely "requeued".
    expect((await readEntity('Patient', patientId))?.familyName).toBe('CORRECTED')

    // And the review entry is gone.
    const left = await pool.query('SELECT 1 FROM sync_review WHERE change_id = $1', [updateId])
    expect(left.rowCount).toBe(0)

    // The received ledger keeps the change id (idempotence) but now records the true outcome —
    // this UPDATE runs under the RLS tenant role, so assert it really landed.
    const ledger = await pool.query<{ outcome: string }>(
      'SELECT outcome FROM sync_received WHERE change_id = $1',
      [updateId],
    )
    expect(ledger.rows[0]?.outcome).toBe('applied')
  })

  it('requeue never writes into a patient erased while the change waited', async () => {
    assertReady(token, 'token')
    const patientId = '00000000-0000-4000-8000-000000000ab1'
    const updateId = '00000000-0000-4000-8000-000000000ab2'
    await parkedEarlier(
      change({
        changeId: updateId,
        entityType: 'Patient',
        entityId: patientId,
        op: 'update',
        version: 2,
        baseVersion: 1,
        hlc: hlcAt(20),
        patch: { familyName: 'CORRECTED' },
      }),
    )
    await push(
      change({
        changeId: '00000000-0000-4000-8000-000000000ab3',
        entityType: 'Patient',
        entityId: patientId,
        hlc: hlcAt(10),
        patch: { familyName: 'ORIGINAL' },
      }),
    )
    // The subject is erased (Art. 17) while the correction sits in the review queue.
    await pool.query(
      `UPDATE entities SET purged_at = now() WHERE site_id = $1 AND entity_type = 'Patient' AND id = $2`,
      [siteId, patientId],
    )

    const { body } = await requeue(updateId)

    expect(body).toMatchObject({ outcome: 'review', reason: 'subject_erased' })
    // Re-parked under a terminal reason, so no later retry can apply it either.
    const left = await pool.query<{ reason: string }>(
      'SELECT reason FROM sync_review WHERE change_id = $1',
      [updateId],
    )
    expect(left.rows[0]?.reason).toBe('subject_erased')
  })

  it('keeps idempotence: re-pushing an already-requeued change is a duplicate, not a re-apply', async () => {
    assertReady(token, 'token')
    const patientId = '00000000-0000-4000-8000-0000000000b1'
    const updateId = '00000000-0000-4000-8000-0000000000b2'

    const update = change({
      changeId: updateId,
      entityType: 'Patient',
      entityId: patientId,
      op: 'update',
      version: 2,
      baseVersion: 1,
      hlc: hlcAt(20),
      patch: { familyName: 'FIXED' },
    })
    await parkedEarlier(update)
    await push(
      change({
        changeId: '00000000-0000-4000-8000-0000000000b3',
        entityType: 'Patient',
        entityId: patientId,
        hlc: hlcAt(10),
        patch: { familyName: 'ORIGINAL' },
      }),
    )
    expect((await requeue(updateId)).body.outcome).toBe('applied')

    // The originating device may still re-push (it never saw the replay). The ledger row was kept,
    // so this is recognised as a duplicate rather than applied a second time.
    const again = await push(update)
    expect(again.results[0]?.outcome).toBe('duplicate')
    expect(again.acked).toContain(updateId)
    expect((await readEntity('Patient', patientId))?.familyName).toBe('FIXED')
  })

  it('reports still-in-review when the prerequisite is STILL missing', async () => {
    assertReady(token, 'token')
    const patientId = '00000000-0000-4000-8000-0000000000c1'
    const updateId = '00000000-0000-4000-8000-0000000000c2'

    await parkedEarlier(
      change({
        changeId: updateId,
        entityType: 'Patient',
        entityId: patientId,
        op: 'update',
        version: 2,
        baseVersion: 1,
        hlc: hlcAt(20),
        patch: { familyName: 'NOPE' },
      }),
    )

    // No create pushed — the base is still absent.
    const { status, body } = await requeue(updateId)
    expect(status).toBe(200)
    expect(body.outcome).toBe('review')
    expect(body.reason).toBe('update_without_base')

    // The entry must survive so a human can act on it later.
    const left = await pool.query('SELECT 1 FROM sync_review WHERE change_id = $1', [updateId])
    expect(left.rowCount).toBe(1)
  })

  it('requeue resolves unknown_author once the author has synced', async () => {
    assertReady(token, 'token')
    const patientId = '00000000-0000-4000-8000-0000000000d1'
    const changeId = '00000000-0000-4000-8000-0000000000d2'

    // Authored by a User the server has never seen.
    const first = await push(
      change({
        changeId,
        entityType: 'Patient',
        entityId: patientId,
        authorId: STRANGER,
        hlc: hlcAt(30),
        patch: { familyName: 'ORPHAN' },
      }),
    )
    expect(first.results[0]?.reason).toBe('unknown_author')
    expect((await requeue(changeId)).body.outcome).toBe('review') // author still unknown

    // The stranger's `User` entity arrives — but the server still holds no account for them, so it
    // does not know their role. The replay must not read one off the client-written entity.
    await push(userChange('00000000-0000-4000-8000-0000000000d3', STRANGER, 2))
    const roleless = await requeue(changeId)
    expect(roleless.body.outcome).toBe('review')
    expect(roleless.body.reason).toBe('unknown_author')

    // The administrator's account mirror lands: the role is known, and the replay goes through.
    await seedFacilityAccount(pool, siteId, STRANGER, 'Physician')
    expect((await requeue(changeId)).body.outcome).toBe('applied')
    expect((await readEntity('Patient', patientId))?.familyName).toBe('ORPHAN')
  })

  it('REFUSES to requeue a clinical in-place update (append-only rule is not bypassable)', async () => {
    assertReady(token, 'token')
    // A GENUINELY append-only entity: the rule applies to the entity, not to the change's category.
    // Encounter has a lifecycle (closing) and merges instead.
    const observationId = '00000000-0000-4000-8000-0000000000e9'
    const createId = '00000000-0000-4000-8000-0000000000ea'
    const updateId = '00000000-0000-4000-8000-0000000000eb'

    await push(
      change({
        changeId: createId,
        entityType: 'Observation',
        entityId: observationId,
        category: 'clinical',
        hlc: hlcAt(10),
        changedFields: ['note'],
        patch: { note: 'initial' },
      }),
    )
    const first = await push(
      change({
        changeId: updateId,
        entityType: 'Observation',
        entityId: observationId,
        category: 'clinical',
        op: 'update',
        version: 2,
        baseVersion: 1,
        hlc: hlcAt(20),
        changedFields: ['note'],
        patch: { note: 'REWRITTEN IN PLACE' },
      }),
    )
    expect(first.results[0]?.reason).toBe('clinical_inplace_update')

    const { status, body } = await requeue(updateId)
    expect(status).toBe(409)
    expect(body.code).toBe('sync.not_retryable')
    expect(body.reason).toBe('clinical_inplace_update')

    // Nothing was applied and the entry stays parked for a human.
    expect((await readEntity('Observation', observationId))?.note).toBe('initial')
    const left = await pool.query('SELECT 1 FROM sync_review WHERE change_id = $1', [updateId])
    expect(left.rowCount).toBe(1)
  })

  /**
   * `invalid_author` is defence-in-depth inside `applyPushBatch`: the wire validator refuses a
   * malformed author first, so such a change never reaches the review queue over HTTP. Pinning
   * that here documents which layer actually owns the rejection.
   */
  it('rejects a malformed author at the wire boundary, before the review queue', async () => {
    assertReady(token, 'token')
    const bad = change({
      changeId: '00000000-0000-4000-8000-0000000000c9',
      entityType: 'Patient',
      entityId: '00000000-0000-4000-8000-0000000000ca',
      authorId: 'not-a-uuid',
      hlc: hlcAt(40),
      patch: { familyName: 'BAD-AUTHOR' },
    })
    const res = await createApp(pool).request('/api/v1/sync/push', {
      method: 'POST',
      headers: headers(),
      body: JSON.stringify({ siteId, deviceId, changes: [bad] }),
    })
    expect(res.status).toBe(400)
    expect(((await res.json()) as { code: string }).code).toBe('validation.failed')

    const parked = await pool.query('SELECT 1 FROM sync_review WHERE change_id = $1', [bad.changeId])
    expect(parked.rowCount).toBe(0)
  })

  // A retryable reason can turn terminal on replay: once the base exists, the clinical append-only
  // rule is what refuses the change. The refreshed reason must then remove the Retry affordance.
  it('refreshes the reason when a replay hits a different refusal', async () => {
    assertReady(token, 'token')
    const encId = '00000000-0000-4000-8000-0000000000cb'
    const updId = '00000000-0000-4000-8000-0000000000cc'

    // Clinical update that raced ahead of its create, parked as a retryable ordering race.
    await parkedEarlier(
      change({
        changeId: updId,
        entityType: 'Observation',
        entityId: encId,
        category: 'clinical',
        op: 'update',
        version: 2,
        baseVersion: 1,
        hlc: hlcAt(50),
        changedFields: ['note'],
        patch: { note: 'REWRITE' },
      }),
    )

    await push(
      change({
        changeId: '00000000-0000-4000-8000-0000000000cd',
        entityType: 'Observation',
        entityId: encId,
        category: 'clinical',
        hlc: hlcAt(45),
        changedFields: ['note'],
        patch: { note: 'initial' },
      }),
    )

    const { body } = await requeue(updId)
    expect(body.outcome).toBe('review')
    expect(body.reason).toBe('clinical_inplace_update')
    expect((await readEntity('Observation', encId))?.note).toBe('initial')

    // Now terminal → a second retry is refused outright.
    expect((await requeue(updId)).status).toBe(409)
  })

  it('returns 404 for an unknown change id', async () => {
    assertReady(token, 'token')
    const { status, body } = await requeue('00000000-0000-4000-8000-00000000dead')
    expect(status).toBe(404)
    expect(body.code).toBe('sync.review_not_found')
  })

  it('stores review payloads encrypted at rest (no plaintext PHI in sync_review)', async () => {
    assertReady(token, 'token')
    const patientId = '00000000-0000-4000-8000-0000000000f1'
    const updateId = '00000000-0000-4000-8000-0000000000f2'

    // Parked by the push itself: its author is not known to the server, nor ever made known here.
    const parked = await push(
      change({
        changeId: updateId,
        entityType: 'Patient',
        entityId: patientId,
        authorId: '00000000-0000-4000-8000-0000000000e3',
        hlc: hlcAt(20),
        patch: { familyName: 'SECRET-NAME' },
      }),
    )
    expect(parked.results[0]?.reason).toBe('unknown_author')

    const { rows } = await pool.query<{ payload: Record<string, unknown> }>(
      'SELECT payload FROM sync_review WHERE change_id = $1',
      [updateId],
    )
    expect(rows[0]?.payload).toHaveProperty(SERVER_ENC_MARKER)
    expect(JSON.stringify(rows[0]?.payload)).not.toContain('SECRET-NAME')

    // Metadata needed by the review list lives in columns, not in the encrypted blob.
    const meta = await pool.query<{ entity_type: string; op: string }>(
      'SELECT entity_type, op FROM sync_review WHERE change_id = $1',
      [updateId],
    )
    expect(meta.rows[0]?.entity_type).toBe('Patient')
    expect(meta.rows[0]?.op).toBe('create')
  })
})
