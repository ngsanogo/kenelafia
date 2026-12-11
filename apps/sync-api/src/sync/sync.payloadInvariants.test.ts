/**
 * The payload-content gate, exercised through the REAL HTTP push route.
 *
 * Why an integration suite and not only the pure tests in `packages/api-contract`: those prove the
 * RULE, and a rule nobody calls protects nothing. What is at stake here is that `/sync/push` — which
 * is directly callable, which is the whole reason the gate exists — refuses the row and that the row
 * is NOT in `entities` afterwards. Only a real request through `createApp` can say that.
 *
 * Every "was it refused?" assertion is paired with a POSITIVE CONTROL in the same batch: a
 * well-formed prescription that must land. Without it, "the malformed row is absent from `entities`"
 * is satisfied just as well by a fixture that stores nothing at all — the shape of a false green.
 */
import { beforeAll, afterAll, describe, expect, it } from 'vitest'
import type pg from 'pg'
import { randomUUID } from 'node:crypto'
import { createApp } from '../app.js'
import { assertReady } from '../test/support.js'
import type { PushChangesRequest, WireChange } from '@kenelafia/api-contract'
import { bindDeviceToRole, syncAuthHeaders, bootSyncApiFixture } from './testHelpers.js'

describe('sync API — payload content invariants (PostgreSQL integration)', () => {
  let pool: pg.Pool
  const siteId = `test-site-${Date.now()}-${randomUUID().slice(0, 8)}`
  const deviceId = randomUUID()
  let token = ''
  let personSession = ''
  const prescriber = '00000000-0000-4000-8000-0000000000e1'
  const patientId = '00000000-0000-4000-8000-0000000000e2'

  beforeAll(async () => {
    const boot = await bootSyncApiFixture({ siteId, deviceId })
    pool = boot.pool
    // A Physician session on a core module: the module gate and the RBAC gate are both CLEARED, or a
    // refusal here would prove nothing about the payload gate — it would be `module_disabled` or
    // `forbidden_role` wearing the same "not stored" outcome.
    const bound = await bindDeviceToRole(pool, siteId, deviceId, prescriber, 'Physician')
    token = bound.token
    personSession = bound.personSession
    await push([userBootstrap(prescriber, '000000000000400:00001:dev-e')])
  })

  afterAll(async () => {
    await pool?.end()
  })

  async function push(
    changes: WireChange[],
  ): Promise<{ results: { changeId: string; outcome: string; reason?: string }[] }> {
    const app = createApp(pool)
    const res = await app.request('/api/v1/sync/push', {
      method: 'POST',
      headers: syncAuthHeaders(token, personSession, { 'Content-Type': 'application/json' }),
      body: JSON.stringify({ siteId, deviceId, changes } satisfies PushChangesRequest),
    })
    expect(res.status).toBe(200)
    return (await res.json()) as { results: { changeId: string; outcome: string; reason?: string }[] }
  }

  function userBootstrap(user: string, hlc: string): WireChange {
    return {
      changeId: randomUUID(),
      entityType: 'User',
      entityId: user,
      category: 'system',
      op: 'create',
      version: 1,
      baseVersion: null,
      hlc,
      deviceId,
      siteId,
      authorId: user,
      wallClock: '2026-08-08T09:00:00Z',
      changedFields: ['name', 'role'],
      patch: {
        id: user,
        kind: 'User',
        siteId,
        version: 1,
        updatedAtHlc: hlc,
        deletedAt: null,
        del: 0,
        name: 'Physician',
        role: 'Physician',
        username: `wire-${user.slice(-6)}`,
      },
    } as unknown as WireChange
  }

  function prescription(
    entityId: string,
    hlc: string,
    lines: unknown,
    overrides: Record<string, unknown> = {},
  ): WireChange {
    return {
      changeId: randomUUID(),
      entityType: 'Prescription',
      entityId,
      category: 'clinical',
      op: 'create',
      version: 1,
      baseVersion: null,
      hlc,
      deviceId,
      siteId,
      authorId: prescriber,
      wallClock: '2026-08-08T09:05:00Z',
      changedFields: ['patientId', 'prescriberId', 'prescribedAt', 'status', 'lines'],
      patch: {
        id: entityId,
        kind: 'Prescription',
        siteId,
        version: 1,
        updatedAtHlc: hlc,
        deletedAt: null,
        del: 0,
        patientId,
        prescriberId: prescriber,
        prescribedAt: '2026-08-08T09:05:00.000Z',
        status: 'active',
        lines,
        ...overrides,
      },
    } as unknown as WireChange
  }

  const GOOD_LINES = [{ label: 'Amoxicilline 500 mg', dosage: '1 gélule matin et soir' }]

  async function storedIds(): Promise<Set<string>> {
    const { rows } = await pool.query<{ id: string }>(
      `SELECT id FROM entities WHERE site_id = $1 AND entity_type = 'Prescription'`,
      [siteId],
    )
    return new Set(rows.map((r) => r.id))
  }

  it('parks a prescription whose posology is empty, and stores the well-formed one beside it', async () => {
    assertReady(token, 'token')
    const badId = randomUUID()
    const goodId = randomUUID()

    const body = await push([
      prescription(badId, '000000000000410:00001:dev-e', [{ label: 'Amoxicilline 500 mg', dosage: '' }]),
      prescription(goodId, '000000000000411:00001:dev-e', GOOD_LINES),
    ])

    const bad = body.results.find((r) => r.outcome === 'review')
    expect(bad?.reason).toBe('invalid_payload')

    const stored = await storedIds()
    // The refusal reached storage, not just the response body.
    expect(stored.has(badId)).toBe(false)
    // POSITIVE CONTROL: the batch was not failed wholesale, and this fixture DOES store
    // prescriptions — so the assertion above is about the gate, not about an inert fixture.
    expect(stored.has(goodId)).toBe(true)
  })

  it('parks it in sync_review so an operator can see it, rather than dropping it', async () => {
    const badId = randomUUID()
    await push([prescription(badId, '000000000000420:00001:dev-e', [{ label: '', dosage: '1 matin' }])])
    const { rows } = await pool.query<{ reason: string }>(
      `SELECT reason FROM sync_review WHERE site_id = $1 AND entity_id = $2`,
      [siteId, badId],
    )
    expect(rows.map((r) => r.reason)).toEqual(['invalid_payload'])
  })

  it('refuses a `lines` that is not an array at all', async () => {
    const badId = randomUUID()
    const body = await push([prescription(badId, '000000000000430:00001:dev-e', 'Amoxicilline')])
    expect(body.results[0]?.reason).toBe('invalid_payload')
    expect((await storedIds()).has(badId)).toBe(false)
  })

  it('refuses a payload whose `kind` contradicts the routed entityType', async () => {
    const badId = randomUUID()
    const body = await push([
      prescription(badId, '000000000000440:00001:dev-e', GOOD_LINES, { kind: 'Observation' }),
    ])
    expect(body.results[0]?.reason).toBe('invalid_payload')
    expect((await storedIds()).has(badId)).toBe(false)
  })

  it('stores an external treatment under its patient, and parks one of an unknown source', async () => {
    const statement = (entityId: string, hlc: string, source: string): WireChange =>
      ({
        changeId: randomUUID(),
        entityType: 'MedicationStatement',
        entityId,
        category: 'clinical',
        op: 'create',
        version: 1,
        baseVersion: null,
        hlc,
        deviceId,
        siteId,
        authorId: prescriber,
        wallClock: '2026-12-11T09:05:00Z',
        changedFields: ['patientId', 'status', 'recordedAt', 'source', 'label', 'recordedBy'],
        patch: {
          id: entityId,
          kind: 'MedicationStatement',
          siteId,
          version: 1,
          updatedAtHlc: hlc,
          deletedAt: null,
          del: 0,
          patientId,
          status: 'active',
          recordedAt: '2026-12-11T09:05:00.000Z',
          source,
          label: 'Tisane de kinkéliba',
          recordedBy: prescriber,
        },
      }) as unknown as WireChange
    const goodId = randomUUID()
    const badId = randomUUID()
    const body = await push([
      statement(goodId, '000000000000450:00001:dev-e', 'traditional'),
      statement(badId, '000000000000451:00001:dev-e', 'pharmacy'),
    ])
    expect(body.results.find((r) => r.outcome === 'review')?.reason).toBe('invalid_payload')
    const { rows } = await pool.query<{ id: string; subject_id: string }>(
      `SELECT id, subject_id FROM entities WHERE site_id = $1 AND entity_type = 'MedicationStatement'`,
      [siteId],
    )
    // Its subject is the patient, so an erasure or an access request reaches it.
    expect(rows).toEqual([{ id: goodId, subject_id: patientId }])
  })

  it('refuses a negative dispensed quantity', async () => {
    const badId = randomUUID()
    const body = await push([
      prescription(badId, '000000000000450:00001:dev-e', [
        { label: 'Amoxicilline', dosage: '1 matin', dispensedQuantity: -10 },
      ]),
    ])
    expect(body.results[0]?.reason).toBe('invalid_payload')
    expect((await storedIds()).has(badId)).toBe(false)
  })

  describe('the replay path', () => {
    let adminToken = ''
    let adminPerson = ''

    beforeAll(async () => {
      // Requeue is `admin:sync`, held by ItAdmin alone — a Physician gets 403 before any replay
      // logic runs, which would make a "it was refused" assertion here prove only the permission.
      const adminUser = '00000000-0000-4000-8000-0000000000e8'
      const bound = await bindDeviceToRole(pool, siteId, randomUUID(), adminUser, 'ItAdmin')
      adminToken = bound.token
      adminPerson = bound.personSession
    })

    async function requeue(
      changeId: string,
    ): Promise<{ status: number; body: Record<string, unknown> }> {
      const app = createApp(pool)
      const res = await app.request(`/api/v1/sync/review/${changeId}/requeue`, {
        method: 'POST',
        headers: syncAuthHeaders(adminToken, adminPerson, { 'Content-Type': 'application/json' }),
      })
      return { status: res.status, body: (await res.json()) as Record<string, unknown> }
    }

    it('refuses to replay a change parked as invalid_payload — the reason is terminal', async () => {
      const badId = randomUUID()
      const bad = prescription(badId, '000000000000460:00001:dev-e', [
        { label: 'Amoxicilline', dosage: '   ' },
      ])
      expect((await push([bad])).results[0]?.reason).toBe('invalid_payload')

      const { status, body } = await requeue(bad.changeId)
      // `isRetryableReviewReason` is a closed allow-list and `invalid_payload` is deliberately
      // absent, so the route refuses LOUDLY (409) rather than let the UI imply a retry might land.
      expect(status).toBe(409)
      expect(body.reason).toBe('invalid_payload')
      expect((await storedIds()).has(badId)).toBe(false)
    })

    /**
     * THE UPGRADE CASE, and the only reason the replay-path gate is not dead code.
     *
     * A change cannot be parked as `update_without_base` *and* be malformed on this build: the
     * payload gate runs before `applyChange`, so push would have stamped `invalid_payload`. It can
     * happen across an upgrade — rows parked for a RETRYABLE reason by the PREVIOUS server, which
     * had no payload gate, and requeued after this one is deployed. Requeue accepts them (their
     * stored reason is retryable) and would drive them straight into `entities`.
     *
     * Simulated by rewriting the stored reason, which is exactly what such a row looks like.
     */
    it('re-parks a pre-upgrade row whose stored reason is retryable but whose payload is malformed', async () => {
      const badId = randomUUID()
      const bad = prescription(badId, '000000000000480:00001:dev-e', [
        { label: 'Amoxicilline', dosage: '' },
      ])
      expect((await push([bad])).results[0]?.reason).toBe('invalid_payload')

      await pool.query(`UPDATE sync_review SET reason = 'update_without_base' WHERE change_id = $1`, [
        bad.changeId,
      ])

      const { body } = await requeue(bad.changeId)
      expect(body.reason).toBe('invalid_payload')
      expect((await storedIds()).has(badId)).toBe(false)

      const { rows } = await pool.query<{ reason: string }>(
        `SELECT reason FROM sync_review WHERE change_id = $1`,
        [bad.changeId],
      )
      // Re-parked under the true reason, so the operator is not left reading a stale one.
      expect(rows[0]?.reason).toBe('invalid_payload')
    })
  })

  it('lets an ordinary field-wise update through — the gate must not block normal traffic', async () => {
    const id = randomUUID()
    await push([prescription(id, '000000000000470:00001:dev-e', GOOD_LINES)])
    expect((await storedIds()).has(id)).toBe(true)

    const update = {
      ...prescription(id, '000000000000471:00001:dev-e', GOOD_LINES),
      op: 'update',
      version: 2,
      baseVersion: 1,
      changedFields: ['status'],
      patch: {
        id,
        kind: 'Prescription',
        siteId,
        version: 2,
        updatedAtHlc: '000000000000471:00001:dev-e',
        deletedAt: null,
        del: 0,
        status: 'completed',
      },
    } as unknown as WireChange

    const body = await push([update])
    expect(body.results[0]?.outcome).toBe('applied')
  })

  describe('billing journals on the real push gate (CAI-03 / CAI-06 / CAI-07)', () => {
    const cashier = '00000000-0000-4000-8000-0000000000c1'
    let cashierToken = ''
    let cashierPerson = ''
    let cashierDevice = ''

    beforeAll(async () => {
      cashierDevice = randomUUID()
      // Cashier holds billing:manage — clears the entity write gate so a parking here is about
      // payload shape (or privileged reverse), not role.
      const bound = await bindDeviceToRole(pool, siteId, cashierDevice, cashier, 'Cashier')
      cashierToken = bound.token
      cashierPerson = bound.personSession
      const hlc = '000000000000500:00001:dev-c'
      await pushAs(cashierToken, cashierPerson, cashierDevice, [
        {
          changeId: randomUUID(),
          entityType: 'User',
          entityId: cashier,
          category: 'system',
          op: 'create',
          version: 1,
          baseVersion: null,
          hlc,
          deviceId: cashierDevice,
          siteId,
          authorId: cashier,
          wallClock: '2026-10-06T09:00:00Z',
          changedFields: ['name', 'role'],
          patch: {
            id: cashier,
            kind: 'User',
            siteId,
            version: 1,
            updatedAtHlc: hlc,
            deletedAt: null,
            del: 0,
            name: 'Cashier',
            role: 'Cashier',
            username: `wire-${cashier.slice(-6)}`,
          },
        } as unknown as WireChange,
      ])
    })

    async function pushAs(
      tok: string,
      personTok: string,
      dev: string,
      changes: WireChange[],
    ): Promise<{ results: { changeId: string; outcome: string; reason?: string }[] }> {
      const app = createApp(pool)
      const res = await app.request('/api/v1/sync/push', {
        method: 'POST',
        headers: syncAuthHeaders(tok, personTok, { 'Content-Type': 'application/json' }),
        body: JSON.stringify({ siteId, deviceId: dev, changes } satisfies PushChangesRequest),
      })
      expect(res.status).toBe(200)
      return (await res.json()) as {
        results: { changeId: string; outcome: string; reason?: string }[]
      }
    }

    function financialEnvelope(
      entityType: 'Invoice' | 'Payment' | 'CashClosing',
      entityId: string,
      hlc: string,
      patch: Record<string, unknown>,
      author: string = cashier,
      dev: string = cashierDevice,
    ): WireChange {
      return {
        changeId: randomUUID(),
        entityType,
        entityId,
        category: 'financial',
        op: 'create',
        version: 1,
        baseVersion: null,
        hlc,
        deviceId: dev,
        siteId,
        authorId: author,
        wallClock: '2026-10-06T18:00:00Z',
        changedFields: Object.keys(patch),
        patch: {
          id: entityId,
          kind: entityType,
          siteId,
          version: 1,
          updatedAtHlc: hlc,
          deletedAt: null,
          del: 0,
          ...patch,
        },
      } as unknown as WireChange
    }

    async function storedFinancial(entityType: string): Promise<Set<string>> {
      const { rows } = await pool.query<{ id: string }>(
        `SELECT id FROM entities WHERE site_id = $1 AND entity_type = $2`,
        [siteId, entityType],
      )
      return new Set(rows.map((r) => r.id))
    }

    it('parks a Payment with amount 0 and stores a well-formed collection beside it', async () => {
      const invoiceId = randomUUID()
      const badId = randomUUID()
      const goodId = randomUUID()
      const patient = randomUUID()
      await pushAs(cashierToken, cashierPerson, cashierDevice, [
        financialEnvelope('Invoice', invoiceId, '000000000000510:00001:dev-c', {
          patientId: patient,
          readableId: 'F-26-P01-000001',
          status: 'issued',
          issuedAt: '2026-10-06T10:00:00.000Z',
          currency: 'XOF',
          lines: [{ label: 'Consult', category: 'consultation', unitPriceXof: 2000, quantity: 1 }],
        }),
        financialEnvelope('Payment', badId, '000000000000511:00001:dev-c', {
          invoiceId,
          patientId: patient,
          method: 'cash',
          direction: 'in',
          amountXof: 0,
          receivedAt: '2026-10-06T10:05:00.000Z',
        }),
        financialEnvelope('Payment', goodId, '000000000000512:00001:dev-c', {
          invoiceId,
          patientId: patient,
          method: 'cash',
          direction: 'in',
          amountXof: 2000,
          receivedAt: '2026-10-06T10:05:00.000Z',
          receiptNo: 'R-2026-P01-000001',
        }),
      ])
      const stored = await storedFinancial('Payment')
      expect(stored.has(badId)).toBe(false)
      expect(stored.has(goodId)).toBe(true)
    })

    it('parks an Invoice void that carries no motif', async () => {
      const invoiceId = randomUUID()
      const patient = randomUUID()
      await pushAs(cashierToken, cashierPerson, cashierDevice, [
        financialEnvelope('Invoice', invoiceId, '000000000000520:00001:dev-c', {
          patientId: patient,
          readableId: 'F-26-P01-000002',
          status: 'issued',
          issuedAt: '2026-10-06T10:00:00.000Z',
          currency: 'XOF',
          lines: [{ label: 'Consult', category: 'consultation', unitPriceXof: 2000, quantity: 1 }],
        }),
      ])
      const voidChange: WireChange = {
        ...financialEnvelope('Invoice', invoiceId, '000000000000521:00001:dev-c', {
          status: 'void',
        }),
        op: 'update',
        version: 2,
        baseVersion: 1,
        changedFields: ['status'],
      }
      const body = await pushAs(cashierToken, cashierPerson, cashierDevice, [voidChange])
      expect(body.results[0]?.reason).toBe('invalid_payload')
    })

    it('applies a well-formed CashClosing and parks one with a blank series', async () => {
      const goodId = randomUUID()
      const badId = randomUUID()
      await pushAs(cashierToken, cashierPerson, cashierDevice, [
        financialEnvelope('CashClosing', badId, '000000000000530:00001:dev-c', {
          businessDate: '2026-10-06',
          stationSeries: '   ',
          closedAt: '2026-10-06T18:00:00.000Z',
          counts: [{ method: 'cash', expectedXof: 2000, countedXof: 2000 }],
        }),
        financialEnvelope('CashClosing', goodId, '000000000000531:00001:dev-c', {
          businessDate: '2026-10-06',
          stationSeries: 'P01',
          closedAt: '2026-10-06T18:00:00.000Z',
          counts: [{ method: 'cash', expectedXof: 2000, countedXof: 2000 }],
        }),
      ])
      const stored = await storedFinancial('CashClosing')
      expect(stored.has(badId)).toBe(false)
      expect(stored.has(goodId)).toBe(true)
    })

    it('parks a Tariff from a Cashier, who collects at the prices but does not set them', async () => {
      const tariffId = randomUUID()
      const invoiceId = randomUUID()
      const hlc = '000000000000550:00001:dev-c'
      const body = await pushAs(cashierToken, cashierPerson, cashierDevice, [
        {
          changeId: randomUUID(),
          entityType: 'Tariff',
          entityId: tariffId,
          category: 'config',
          op: 'create',
          version: 1,
          baseVersion: null,
          hlc,
          deviceId: cashierDevice,
          siteId,
          authorId: cashier,
          wallClock: '2026-10-06T18:00:00Z',
          changedFields: ['code', 'label', 'category', 'priceXof', 'active'],
          patch: {
            id: tariffId,
            kind: 'Tariff',
            siteId,
            version: 1,
            updatedAtHlc: hlc,
            deletedAt: null,
            del: 0,
            code: 'CONSULT-GEN',
            label: 'Consultation',
            category: 'consultation',
            priceXof: 100,
            active: true,
          },
        } as unknown as WireChange,
        // The witness: the same cashier, the same push, an invoice — which the till may write.
        financialEnvelope('Invoice', invoiceId, '000000000000551:00001:dev-c', {
          patientId: randomUUID(),
          readableId: 'F-26-P01-000004',
          status: 'issued',
          issuedAt: '2026-10-06T10:00:00.000Z',
          currency: 'XOF',
          lines: [{ label: 'Consult', category: 'consultation', unitPriceXof: 2000, quantity: 1 }],
        }),
      ])
      expect(body.results.map((r) => r.reason ?? r.outcome)).toEqual(['forbidden_role', 'applied'])
      expect((await storedFinancial('Tariff')).has(tariffId)).toBe(false)
      expect((await storedFinancial('Invoice')).has(invoiceId)).toBe(true)
    })

    it('parks a Payment reversal from a Cashier (billing:reverse is admin-only)', async () => {
      const invoiceId = randomUUID()
      const paymentId = randomUUID()
      const reversalId = randomUUID()
      const patient = randomUUID()
      await pushAs(cashierToken, cashierPerson, cashierDevice, [
        financialEnvelope('Invoice', invoiceId, '000000000000540:00001:dev-c', {
          patientId: patient,
          readableId: 'F-26-P01-000003',
          status: 'issued',
          issuedAt: '2026-10-06T10:00:00.000Z',
          currency: 'XOF',
          lines: [{ label: 'Consult', category: 'consultation', unitPriceXof: 2000, quantity: 1 }],
        }),
        financialEnvelope('Payment', paymentId, '000000000000541:00001:dev-c', {
          invoiceId,
          patientId: patient,
          method: 'cash',
          direction: 'in',
          amountXof: 2000,
          receivedAt: '2026-10-06T10:05:00.000Z',
          receiptNo: 'R-2026-P01-000002',
        }),
      ])
      const body = await pushAs(cashierToken, cashierPerson, cashierDevice, [
        financialEnvelope('Payment', reversalId, '000000000000542:00001:dev-c', {
          invoiceId,
          patientId: patient,
          method: 'cash',
          direction: 'reversal',
          amountXof: 2000,
          receivedAt: '2026-10-06T10:10:00.000Z',
          reversalOf: paymentId,
          notes: 'Erreur',
        }),
      ])
      expect(body.results[0]?.reason).toBe('forbidden_field')
      expect((await storedFinancial('Payment')).has(reversalId)).toBe(false)
    })
  })
})
