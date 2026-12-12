import { assert, describe, expect, it } from 'vitest'
import { SYNCABLE_ENTITY_KINDS, type PushChangesRequest, type WireChange } from './types.js'
import {
  type AccessAuditEvent,
  isValidAuditEvent,
  MAX_DEVICE_LABEL_LENGTH,
  SYNC_LIMITS,
  validateAccessAuditBatch,
  validateFacilityAccessAuditQuery,
  validateCreateSiteRequest,
  validateUpdateSiteModulesRequest,
  validateDataFeedCursor,
  validateEnrollRequest,
  validateEntityKind,
  validatePlatformLoginRequest,
  validatePullLimit,
  validatePushChangesRequest,
  validateSinceHlc,
  validateSiteStatusUpdate,
  type ValidationResult,
} from './validation.js'
import type { FieldError } from './problems.js'

/**
 * REALISTIC test identifiers: any field written to a PostgreSQL `uuid` column must be
 * a genuine UUID v4 — the kind the client actually produces (packages/core →
 * newUuid()). Fake tokens like "chg-1" passed the old validation but blew up the
 * database (500): fixtures have to look like the real thing, otherwise the tests
 * validate a world that does not exist.
 */
const CHANGE_ID = '11111111-1111-4111-8111-111111111111'
const ENTITY_ID = '22222222-2222-4222-8222-222222222222'
const DEVICE_ID = '33333333-3333-4333-8333-333333333333'
const AUTHOR_ID = '00000000-0000-4000-8000-0000000000b1'

/**
 * A valid, minimal WireChange — the baseline that rejection tests corrupt one field at a time.
 * `overrides` is deliberately `Record<string, unknown>`: the tests inject wrong types AND unknown
 * keys (forward compatibility), which WireChange's strict type would forbid.
 */
function validChange(overrides: Record<string, unknown> = {}): unknown {
  const base: WireChange = {
    changeId: CHANGE_ID,
    entityType: 'Patient',
    entityId: ENTITY_ID,
    category: 'demographic',
    op: 'create',
    version: 1,
    baseVersion: null,
    hlc: '000000000000010:00001:dev-a',
    deviceId: DEVICE_ID,
    siteId: 'site-a',
    authorId: AUTHOR_ID,
    wallClock: '2026-07-05T12:00:00Z',
    changedFields: ['familyName'],
    patch: { id: ENTITY_ID, kind: 'Patient', familyName: 'Traoré' },
  }
  return { ...base, ...overrides }
}

function validPush(changes: unknown[] = [validChange()]): unknown {
  return { siteId: 'site-a', deviceId: DEVICE_ID, changes }
}

/** Requires a rejection AND checks it leaks no sensitive value. */
function expectReject(result: ValidationResult<unknown>): FieldError[] {
  expect(result.ok).toBe(false)
  if (result.ok) throw new Error('expected a rejection')
  // Anti-leak guard: a patch value must never travel inside a rejection.
  expect(JSON.stringify(result.errors)).not.toContain('Traoré')
  // A rejection always names the field it rejected, else the client cannot act.
  expect(result.errors.length).toBeGreaterThan(0)
  for (const e of result.errors) expect(e.field).not.toBe('')
  return result.errors
}

/** The field path of the first rejected field. */
function rejectedField(result: ValidationResult<unknown>): string {
  return expectReject(result)[0].field
}

describe('validatePushChangesRequest — acceptance', () => {
  it('accepts a valid batch (patient create)', () => {
    const r = validatePushChangesRequest(validPush())
    assert(r.ok)
    expect(r.value.changes).toHaveLength(1)
  })

  it('accepts an EMPTY batch (nothing to apply)', () => {
    const r = validatePushChangesRequest(validPush([]))
    expect(r.ok).toBe(true)
  })

  it('accepts an integer baseVersion (update) and the update/delete ops', () => {
    expect(
      validatePushChangesRequest(validPush([validChange({ baseVersion: 3, op: 'update' })])).ok,
    ).toBe(true)
    expect(validatePushChangesRequest(validPush([validChange({ op: 'delete' })])).ok).toBe(true)
  })

  it('accepts every syncable entity type', () => {
    for (const kind of SYNCABLE_ENTITY_KINDS) {
      const r = validatePushChangesRequest(validPush([validChange({ entityType: kind })]))
      expect(r.ok, `type ${kind}`).toBe(true)
    }
  })

  it('tolerates extra unknown keys (forward compatibility)', () => {
    expect(validatePushChangesRequest(validPush([validChange({ champInconnu: 42 })])).ok).toBe(true)
  })
})

describe('validatePushChangesRequest — rejection (malformed input)', () => {
  it('rejects null / non-object / array', () => {
    expectReject(validatePushChangesRequest(null))
    expectReject(validatePushChangesRequest('coucou'))
    expectReject(validatePushChangesRequest(42))
    expectReject(validatePushChangesRequest([]))
  })

  it('rejects a missing or non-string siteId/deviceId', () => {
    expectReject(validatePushChangesRequest({ deviceId: DEVICE_ID, changes: [] }))
    expectReject(validatePushChangesRequest({ siteId: 'site-a', changes: [] }))
    expectReject(validatePushChangesRequest({ siteId: 1, deviceId: DEVICE_ID, changes: [] }))
    expectReject(validatePushChangesRequest({ siteId: '', deviceId: DEVICE_ID, changes: [] }))
  })

  it('rejects a missing or non-array changes', () => {
    expectReject(validatePushChangesRequest({ siteId: 'site-a', deviceId: DEVICE_ID }))
    expectReject(validatePushChangesRequest({ siteId: 'site-a', deviceId: DEVICE_ID, changes: 'x' }))
    expectReject(validatePushChangesRequest({ siteId: 'site-a', deviceId: DEVICE_ID, changes: {} }))
  })

  it('rejects a change that is not an object', () => {
    expectReject(validatePushChangesRequest(validPush([null])))
    expectReject(validatePushChangesRequest(validPush(['pas-un-objet'])))
  })

  it('rejects a missing changeId/entityId/hlc/authorId', () => {
    expectReject(validatePushChangesRequest(validPush([validChange({ changeId: undefined })])))
    expectReject(validatePushChangesRequest(validPush([validChange({ entityId: '' })])))
    expectReject(validatePushChangesRequest(validPush([validChange({ hlc: 123 })])))
    expectReject(validatePushChangesRequest(validPush([validChange({ authorId: null })])))
  })

  it('rejects an out-of-enum entityType / op / category', () => {
    const e1 = rejectedField(
      validatePushChangesRequest(validPush([validChange({ entityType: 'Martien' })])),
    )
    expect(e1).toContain('entityType')
    expectReject(validatePushChangesRequest(validPush([validChange({ op: 'upsert' })])))
    expectReject(validatePushChangesRequest(validPush([validChange({ category: 'secret' })])))
  })

  it('rejects a wrongly typed version / baseVersion', () => {
    expectReject(validatePushChangesRequest(validPush([validChange({ version: NaN })])))
    expectReject(validatePushChangesRequest(validPush([validChange({ version: 1.5 })])))
    expectReject(validatePushChangesRequest(validPush([validChange({ version: -1 })])))
    expectReject(validatePushChangesRequest(validPush([validChange({ version: '1' })])))
    expectReject(validatePushChangesRequest(validPush([validChange({ baseVersion: 'x' })])))
  })

  it('rejects changedFields that is not an array of strings, and a non-object patch', () => {
    expectReject(validatePushChangesRequest(validPush([validChange({ changedFields: 'nom' })])))
    expectReject(validatePushChangesRequest(validPush([validChange({ changedFields: [1, 2] })])))
    expectReject(validatePushChangesRequest(validPush([validChange({ patch: null })])))
    expectReject(validatePushChangesRequest(validPush([validChange({ patch: [] })])))
  })

  it('points the error at the right change index', () => {
    const push = validPush([validChange(), validChange({ hlc: undefined })])
    const e = rejectedField(validatePushChangesRequest(push))
    expect(e).toContain('changes[1]')
  })

  it('the accepted batch comes back properly typed and usable', () => {
    const r = validatePushChangesRequest(validPush())
    assert(r.ok)
    const body: PushChangesRequest = r.value
    expect(body.siteId).toBe('site-a')
  })
})

describe('validateEnrollRequest', () => {
  it('accepts a valid enrollment (with and without deviceLabel)', () => {
    const base = { siteId: 's', siteName: 'CSCOM', codePrefix: 'BKO', deviceId: DEVICE_ID }
    expect(validateEnrollRequest(base).ok).toBe(true)
    expect(validateEnrollRequest({ ...base, deviceLabel: 'Tablette 1' }).ok).toBe(true)
    // A label at the exact bound is still fine; one character past it is not.
    expect(validateEnrollRequest({ ...base, deviceLabel: 'x'.repeat(MAX_DEVICE_LABEL_LENGTH) }).ok).toBe(
      true,
    )
  })

  it('rejects a device label past the length bound (#352 — no unbounded write channel)', () => {
    const base = { siteId: 's', siteName: 'CSCOM', codePrefix: 'BKO', deviceId: DEVICE_ID }
    const result = validateEnrollRequest({
      ...base,
      deviceLabel: 'x'.repeat(MAX_DEVICE_LABEL_LENGTH + 1),
    })
    expect(result.ok).toBe(false)
    assert(!result.ok)
    expect(result.errors[0]).toEqual({ field: 'deviceLabel', code: 'validation.max_length' })
  })

  it('rejects missing or wrongly typed required fields', () => {
    expectReject(validateEnrollRequest(null))
    expectReject(validateEnrollRequest({ siteName: 'CSCOM', codePrefix: 'BKO', deviceId: DEVICE_ID }))
    expectReject(validateEnrollRequest({ siteId: 's', codePrefix: 'BKO', deviceId: DEVICE_ID }))
    expectReject(validateEnrollRequest({ siteId: 's', siteName: 'CSCOM', deviceId: DEVICE_ID }))
    expectReject(validateEnrollRequest({ siteId: 's', siteName: 'CSCOM', codePrefix: 'BKO' }))
    expectReject(
      validateEnrollRequest({
        siteId: 's',
        siteName: 'CSCOM',
        codePrefix: 'BKO',
        deviceId: DEVICE_ID,
        deviceLabel: 7,
      }),
    )
  })
})

/**
 * Every field bound for a PostgreSQL `uuid` column is rejected AT THE NETWORK EDGE (400), not on
 * contact with the database (500): a malformed value reaching PostgreSQL gets copied into its
 * error log.
 */
describe('network edge — UUID identifiers', () => {
  const MALFORMED = ['pas-un-uuid', 'dev-a', '', '11111111-1111-4111-8111', 42, null, undefined]

  it('enroll: rejects a deviceId that is not a UUID v4', () => {
    for (const deviceId of MALFORMED) {
      const e = rejectedField(
        validateEnrollRequest({ siteId: 's', siteName: 'CSCOM', codePrefix: 'BKO', deviceId }),
      )
      expect(e).toContain('deviceId')
    }
  })

  it('push: rejects a deviceId / changeId / entityId that is not a UUID v4', () => {
    for (const bad of MALFORMED) {
      expect(
        rejectedField(validatePushChangesRequest({ siteId: 's', deviceId: bad, changes: [] })),
      ).toContain('deviceId')
      expect(
        rejectedField(validatePushChangesRequest(validPush([validChange({ changeId: bad })]))),
      ).toContain('changeId')
      expect(
        rejectedField(validatePushChangesRequest(validPush([validChange({ entityId: bad })]))),
      ).toContain('entityId')
    }
  })

  it('rejects a UUID of any other version (the client only ever produces v4)', () => {
    // v1 (timestamped, leaks the MAC address) and the nil UUID: never generated by newUuid().
    for (const bad of ['11111111-1111-1111-8111-111111111111', '00000000-0000-0000-0000-000000000000']) {
      expectReject(validatePushChangesRequest(validPush([validChange({ entityId: bad })])))
    }
  })

  it('siteId stays a FREE-FORM string (the sites.id column is TEXT, not a UUID)', () => {
    // Guard against over-zealous tightening: constraining siteId would break every
    // real facility ("cscom-banconi", "test-site-1752…").
    expect(
      validatePushChangesRequest({ siteId: 'cscom-banconi', deviceId: DEVICE_ID, changes: [] }).ok,
    ).toBe(true)
  })
})

describe('validateSinceHlc', () => {
  it('accepts an absent or valid HLC', () => {
    expect(validateSinceHlc(undefined).ok).toBe(true)
    expect(validateSinceHlc('').ok).toBe(true)
    expect(validateSinceHlc('000000001700000:00001:dev-a').ok).toBe(true)
  })

  it('rejects an invalid format', () => {
    expectReject(validateSinceHlc('not-an-hlc'))
    expectReject(validateSinceHlc(42))
  })
})

describe('validateDataFeedCursor', () => {
  const HLC = '000000001700000:00001:dev-a'

  it('reads an absent cursor as 0, the start of the stream', () => {
    expect(validateDataFeedCursor(undefined)).toEqual({ ok: true, value: 0 })
    expect(validateDataFeedCursor('')).toEqual({ ok: true, value: 0 })
  })

  it('reads the change number the feed hands back', () => {
    expect(validateDataFeedCursor('0')).toEqual({ ok: true, value: 0 })
    expect(validateDataFeedCursor('4217')).toEqual({ ok: true, value: 4217 })
  })

  /**
   * The clock order skipped a change sent late: a warehouse that resumes from one of its cursors
   * gets one full pass, not a resume that would keep the gap.
   */
  it('starts again from 0 on a cursor of the clock order, in both of its forms', () => {
    expect(validateDataFeedCursor(HLC)).toEqual({ ok: true, value: 0 })
    expect(validateDataFeedCursor(`${HLC}|${ENTITY_ID}`)).toEqual({ ok: true, value: 0 })
  })

  /**
   * A malformed cursor must REFUSE. The two silent alternatives are both data-integrity failures:
   * restarting from the beginning re-reads the whole site on every run, and ignoring the tail skips
   * rows the consumer will never be offered again.
   */
  it('refuses anything malformed rather than salvaging part of it', () => {
    expectReject(validateDataFeedCursor('not-an-hlc'))
    expectReject(validateDataFeedCursor(42))
    expectReject(validateDataFeedCursor('-1'))
    expectReject(validateDataFeedCursor('1.5'))
    expectReject(validateDataFeedCursor(' 12'))
    expectReject(validateDataFeedCursor('1'.repeat(16)))
    // Tiebreaker that is not a UUID v4 — including a v1, which a `[1-5]` regex would have let in.
    expectReject(validateDataFeedCursor(`${HLC}|nope`))
    expectReject(validateDataFeedCursor(`${HLC}|22222222-2222-1222-8222-222222222222`))
    // Empty tiebreaker: `hlc|` is not the bare form, it is a truncated composite.
    expectReject(validateDataFeedCursor(`${HLC}|`))
    // More than one separator — neither half can be trusted.
    expectReject(validateDataFeedCursor(`${HLC}|${ENTITY_ID}|${ENTITY_ID}`))
  })
})

describe('validatePushChangesRequest — User without credentials', () => {
  it('rejects a User change carrying a passwordHash', () => {
    const req: PushChangesRequest = {
      siteId: 'site-a',
      deviceId: DEVICE_ID,
      changes: [
        {
          ...(validChange() as WireChange),
          entityType: 'User',
          entityId: AUTHOR_ID,
          category: 'config',
          patch: { id: AUTHOR_ID, kind: 'User', name: 'A', passwordHash: { hash: 'x' } },
          changedFields: ['name'],
        },
      ],
    }
    expectReject(validatePushChangesRequest(req))
  })
})

/**
 * Validators for the platform-admin and pull endpoints, not the push hot path everything above
 * concentrates on.
 *
 * Written against the CONTRACT — reject bad input, normalise good input — rather than against the
 * current code, so that a mutation which loosens a rule has somewhere to fail.
 */

function validAdmin(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return { name: 'Awa Diallo', username: 'adiallo', password: 'SecurePass2024!', ...overrides }
}

function validSite(overrides: Record<string, unknown> = {}): unknown {
  return {
    name: 'CSCOM de Sikasso',
    codePrefix: 'CSK',
    timeZone: 'Africa/Bamako',
    bootstrapAdmin: validAdmin(),
    ...overrides,
  }
}

describe('validateEntityKind', () => {
  it('accepts every kind the taxonomy declares syncable', () => {
    for (const kind of SYNCABLE_ENTITY_KINDS) {
      const r = validateEntityKind(kind)
      assert(r.ok)
      expect(r.value).toBe(kind)
    }
  })

  it('rejects an unknown kind, and a non-string, without echoing what was sent', () => {
    expect(rejectedField(validateEntityKind('Prescriptions'))).toBe('entityType')
    expect(rejectedField(validateEntityKind(42))).toBe('entityType')
    expect(rejectedField(validateEntityKind(null))).toBe('entityType')
  })

  it('rejects a property inherited from Object rather than declared by the taxonomy', () => {
    // `input in ENTITY_KIND_SET` is a prototype-aware test: 'constructor' and 'toString' are `in`
    // any plain object. A record built with an object literal therefore answers true for them.
    expect(rejectedField(validateEntityKind('constructor'))).toBe('entityType')
    expect(rejectedField(validateEntityKind('toString'))).toBe('entityType')
  })
})

describe('validatePullLimit', () => {
  it('treats absent, null and empty as "no limit given"', () => {
    for (const empty of [undefined, null, '']) {
      const r = validatePullLimit(empty)
      assert(r.ok)
      expect(r.value).toBeUndefined()
    }
  })

  it('accepts a query-string integer and returns it as a number', () => {
    const r = validatePullLimit('250')
    assert(r.ok)
    expect(r.value).toBe(250)
  })

  it('rejects zero, negatives and non-integers — a page of 0 rows is a client bug, not a request', () => {
    expect(rejectedField(validatePullLimit(0))).toBe('limit')
    expect(rejectedField(validatePullLimit(-1))).toBe('limit')
    expect(rejectedField(validatePullLimit(1.5))).toBe('limit')
    expect(rejectedField(validatePullLimit('abc'))).toBe('limit')
    expect(rejectedField(validatePullLimit(true))).toBe('limit')
  })

  it('rejects a limit above the ceiling instead of silently clamping it', () => {
    // Clamping would let a client believe it received everything. The ceiling is a refusal.
    const r = validatePullLimit(SYNC_LIMITS.maxPullLimit + 1)
    expect(rejectedField(r)).toBe('limit')
    expect(validatePullLimit(SYNC_LIMITS.maxPullLimit).ok).toBe(true)
  })
})

describe('validatePlatformLoginRequest', () => {
  it('accepts a username and password', () => {
    expect(validatePlatformLoginRequest({ username: 'ops', password: 'x' }).ok).toBe(true)
  })

  it('rejects a missing field, a non-object body, and never echoes the password', () => {
    expect(rejectedField(validatePlatformLoginRequest({ password: 'hunter2' }))).toBe('username')
    expect(rejectedField(validatePlatformLoginRequest({ username: 'ops' }))).toBe('password')
    expect(rejectedField(validatePlatformLoginRequest('ops'))).toBe('body')
    const errs = expectReject(validatePlatformLoginRequest({ password: 'hunter2' }))
    expect(JSON.stringify(errs)).not.toContain('hunter2')
  })
})

describe('validateCreateSiteRequest', () => {
  it('accepts a complete request and NORMALISES what it stores', () => {
    const r = validateCreateSiteRequest(validSite({ name: '  CSCOM de Sikasso  ', codePrefix: 'csk' }))
    assert(r.ok)
    expect(r.value.name).toBe('CSCOM de Sikasso')
    expect(r.value.codePrefix).toBe('CSK')
  })

  it('rejects a name that is only whitespace instead of storing an empty one', () => {
    // The function trims for storage, so validating the UNTRIMMED value let "   " through and
    // produced `name: ''` — an establishment with no name, created through the supported API and
    // not fixable through it either (`sites.name` is NOT NULL but has no emptiness constraint).
    expect(rejectedField(validateCreateSiteRequest(validSite({ name: '   ' })))).toBe('name')
  })

  it('rejects a code prefix outside 2–5 letters, digits included', () => {
    for (const bad of ['C', 'TOOLONG', 'CS1', 'CS-K', '']) {
      expect(rejectedField(validateCreateSiteRequest(validSite({ codePrefix: bad })))).toBe('codePrefix')
    }
  })

  it('accepts a composed offer and refuses an unknown module or a clinical option without the dossier', () => {
    const ok = validateCreateSiteRequest(
      validSite({ moduleFlags: { record: true, pharmacy: true, analytics: true } }),
    )
    assert(ok.ok)
    expect(ok.value.moduleFlags).toEqual({ record: true, pharmacy: true, analytics: true })
    expect(
      rejectedField(validateCreateSiteRequest(validSite({ moduleFlags: { laboratory: true } }))),
    ).toBe('moduleFlags.laboratory')
    expect(
      rejectedField(validateCreateSiteRequest(validSite({ moduleFlags: { teleconsultation: true } }))),
    ).toBe('moduleFlags.teleconsultation')
    expect(
      rejectedField(validateCreateSiteRequest(validSite({ moduleFlags: { patients: true } }))),
    ).toBe('moduleFlags.patients')
    expect(
      rejectedField(validateCreateSiteRequest(validSite({ moduleFlags: { pharmacy: true } }))),
    ).toBe('moduleFlags.pharmacy')
    const agenda = validateCreateSiteRequest(validSite({ moduleFlags: { agenda: true, portal: true } }))
    assert(agenda.ok)
    expect(agenda.value.moduleFlags).toEqual({ agenda: true, portal: true })
    // No set at all is left to the service, which writes the consultation practice; an empty one
    // would be a facility that runs nothing.
    const unsaid = validateCreateSiteRequest(validSite({ moduleFlags: undefined }))
    assert(unsaid.ok)
    expect(unsaid.value.moduleFlags).toBeUndefined()
    expect(rejectedField(validateCreateSiteRequest(validSite({ moduleFlags: {} })))).toBe('moduleFlags')
  })

  it('refuses a facility created without a time zone the runtime knows', () => {
    expect(rejectedField(validateCreateSiteRequest(validSite({ timeZone: undefined })))).toBe('timeZone')
    expect(rejectedField(validateCreateSiteRequest(validSite({ timeZone: 'Africa/Atlantis' })))).toBe(
      'timeZone',
    )
  })

  it('takes the currency a facility counts in, and refuses one nobody can name', () => {
    expect(validateCreateSiteRequest(validSite({ currency: 'EUR' }))).toMatchObject({
      ok: true,
      value: { currency: 'EUR' },
    })
    expect(rejectedField(validateCreateSiteRequest(validSite({ currency: 'euro' })))).toBe('currency')
    const unsaid = validateCreateSiteRequest(validSite())
    expect(unsaid.ok && 'currency' in unsaid.value).toBe(false)
  })

  it('carries the demo request a facility is created from, and refuses an id that is not one', () => {
    const leadId = '3f0c2b1e-8d4a-4c6b-9e2f-1a2b3c4d5e6f'
    const withLead = validateCreateSiteRequest(validSite({ leadId }))
    assert(withLead.ok)
    expect(withLead.value.leadId).toBe(leadId)
    const without = validateCreateSiteRequest(validSite())
    assert(without.ok)
    expect('leadId' in without.value).toBe(false)
    for (const bad of ['lead-1', 42, null]) {
      expect(expectReject(validateCreateSiteRequest(validSite({ leadId: bad })))).toEqual([
        { field: 'leadId', code: 'validation.invalid_uuid_v4' },
      ])
    }
  })

  it('accepts a pilot contract and SMS credit, and drops a zero credit', () => {
    const ok = validateCreateSiteRequest(
      validSite({
        subscription: {
          planId: 'centre-de-sante',
          trialEndsOn: '2026-11-30',
          paidUntil: null,
          billingContact: { name: 'Awa', phone: '+223 00 70 00 00', email: '' },
        },
        smsCredit: 500,
      }),
    )
    assert(ok.ok)
    expect(ok.value.subscription).toEqual({
      planId: 'centre-de-sante',
      trialEndsOn: '2026-11-30',
      paidUntil: null,
      billingContact: { name: 'Awa', phone: '+223 00 70 00 00', email: '' },
    })
    expect(ok.value.smsCredit).toBe(500)
    const zero = validateCreateSiteRequest(validSite({ smsCredit: 0 }))
    assert(zero.ok)
    expect('smsCredit' in zero.value).toBe(false)
    expect(rejectedField(validateCreateSiteRequest(validSite({ smsCredit: -1 })))).toBe('smsCredit')
    expect(rejectedField(validateCreateSiteRequest(validSite({ smsCredit: 100_001 })))).toBe('smsCredit')
    expect(
      rejectedField(
        validateCreateSiteRequest(
          validSite({
            subscription: {
              planId: 'bad plan!',
              trialEndsOn: null,
              paidUntil: null,
              billingContact: { name: '', phone: '', email: '' },
            },
          }),
        ),
      ),
    ).toBe('planId')
  })

  it('propagates the bootstrap admin rejection with its own field path', () => {
    expect(rejectedField(validateCreateSiteRequest(validSite({ bootstrapAdmin: undefined })))).toBe(
      'bootstrapAdmin',
    )
    expect(
      rejectedField(
        validateCreateSiteRequest(validSite({ bootstrapAdmin: validAdmin({ password: 'short' }) })),
      ),
    ).toBe('bootstrapAdmin.password')
    // Former floor was 8; SSOT is now 12 (browser + bootstrap). An 11-char password must fail.
    expect(
      rejectedField(
        validateCreateSiteRequest(
          validSite({ bootstrapAdmin: validAdmin({ password: 'Abcdefg12!!' }) }),
        ),
      ),
    ).toBe('bootstrapAdmin.password')
    expect(
      validateCreateSiteRequest(
        validSite({ bootstrapAdmin: validAdmin({ password: 'SecurePass2024!' }) }),
      ).ok,
    ).toBe(true)
    // Full account policy, not length alone — letter/digit/blocklist/breached patterns.
    expect(
      rejectedField(
        validateCreateSiteRequest(
          validSite({ bootstrapAdmin: validAdmin({ password: 'aaaaaaaaaaaa' }) }),
        ),
      ),
    ).toBe('bootstrapAdmin.password')
    expect(
      rejectedField(
        validateCreateSiteRequest(
          validSite({ bootstrapAdmin: validAdmin({ password: '123456789012' }) }),
        ),
      ),
    ).toBe('bootstrapAdmin.password')
    expect(
      rejectedField(
        validateCreateSiteRequest(validSite({ bootstrapAdmin: validAdmin({ role: 'Cashier' }) })),
      ),
    ).toBe('bootstrapAdmin.role')
    expect(
      rejectedField(
        validateCreateSiteRequest(validSite({ bootstrapAdmin: validAdmin({ role: 'Physician' }) })),
      ),
    ).toBe('bootstrapAdmin.role')
  })

  it('rejects a bootstrap admin username that is only whitespace — it becomes the login handle', () => {
    expect(
      rejectedField(
        validateCreateSiteRequest(validSite({ bootstrapAdmin: validAdmin({ username: '  ' }) })),
      ),
    ).toBe('bootstrapAdmin.username')
    expect(
      rejectedField(
        validateCreateSiteRequest(validSite({ bootstrapAdmin: validAdmin({ name: '  ' }) })),
      ),
    ).toBe('bootstrapAdmin.name')
  })

  it('never echoes the bootstrap password in a rejection', () => {
    const errs = expectReject(
      validateCreateSiteRequest(
        validSite({ name: '  ', bootstrapAdmin: validAdmin({ password: 'hunter2' }) }),
      ),
    )
    expect(JSON.stringify(errs)).not.toContain('hunter2')
  })
})

describe('validateUpdateSiteModulesRequest', () => {
  it('requires moduleFlags and only keeps true sellable overrides', () => {
    expect(rejectedField(validateUpdateSiteModulesRequest({}))).toBe('moduleFlags')
    const ok = validateUpdateSiteModulesRequest({
      moduleFlags: { record: true, pharmacy: true, imaging: false, research: true },
    })
    assert(ok.ok)
    expect(ok.value.moduleFlags).toEqual({ record: true, pharmacy: true, research: true })
  })
})

describe('validateAccessAuditBatch (envelope only)', () => {
  it('accepts an object with an events array (empty or not)', () => {
    expect(validateAccessAuditBatch({ events: [] }).ok).toBe(true)
    expect(validateAccessAuditBatch({ events: [{ anything: true }] }).ok).toBe(true)
  })

  it('rejects a non-object body or a missing/wrong events field', () => {
    expectReject(validateAccessAuditBatch(null))
    expectReject(validateAccessAuditBatch('nope'))
    expectReject(validateAccessAuditBatch({}))
    expectReject(validateAccessAuditBatch({ events: 'not-an-array' }))
  })
})

describe('isValidAuditEvent (per-event shape)', () => {
  const base: AccessAuditEvent = {
    id: DEVICE_ID,
    at: '2026-07-05T12:00:00Z',
    userId: DEVICE_ID,
    action: 'patient.read',
  }

  it('accepts a well-formed event', () => {
    expect(isValidAuditEvent(base)).toBe(true)
  })

  it('rejects a non-v4 id, a non-parseable date, and over-long text columns', () => {
    expect(isValidAuditEvent({ ...base, id: '11111111-1111-1111-8111-111111111111' })).toBe(false)
    expect(isValidAuditEvent({ ...base, at: 'not-a-date' })).toBe(false)
    expect(isValidAuditEvent({ ...base, action: '' })).toBe(false)
    expect(isValidAuditEvent({ ...base, action: 'x'.repeat(129) })).toBe(false)
    expect(isValidAuditEvent({ ...base, targetId: 'not-a-uuid' })).toBe(false)
    expect(isValidAuditEvent({ ...base, reason: 'x'.repeat(2001) })).toBe(false)
  })
})

describe('validateFacilityAccessAuditQuery', () => {
  it('accepts an empty query with the default limit', () => {
    const r = validateFacilityAccessAuditQuery({})
    expect(r).toEqual({ ok: true, value: { limit: 200 } })
  })

  it('normalises ISO bounds and caps limit', () => {
    const r = validateFacilityAccessAuditQuery({
      from: '2026-01-01T00:00:00.000Z',
      to: '2026-12-31T23:59:59.000Z',
      userId: DEVICE_ID,
      action: 'view-record',
      targetId: DEVICE_ID,
      limit: '9999',
    })
    assert(r.ok)
    expect(r.value.limit).toBe(500)
    expect(r.value.from).toBe('2026-01-01T00:00:00.000Z')
    expect(r.value.action).toBe('view-record')
  })

  it('rejects a bad uuid, a bad date, and an inverted range', () => {
    expect(validateFacilityAccessAuditQuery({ userId: 'nope' }).ok).toBe(false)
    expect(validateFacilityAccessAuditQuery({ from: 'yesterday' }).ok).toBe(false)
    expect(validateFacilityAccessAuditQuery({ beforeId: 'nope' }).ok).toBe(false)
    expect(
      validateFacilityAccessAuditQuery({
        from: '2026-12-01T00:00:00.000Z',
        to: '2026-01-01T00:00:00.000Z',
      }).ok,
    ).toBe(false)
  })
})

describe('validateSiteStatusUpdate', () => {
  it('accepts active and suspended', () => {
    expect(validateSiteStatusUpdate({ status: 'active' })).toEqual({
      ok: true,
      value: { status: 'active' },
    })
    expect(validateSiteStatusUpdate({ status: 'suspended' }).ok).toBe(true)
  })

  it('rejects deleted (not settable through the API), unknown, and non-object bodies', () => {
    expectReject(validateSiteStatusUpdate({ status: 'deleted' }))
    expectReject(validateSiteStatusUpdate({ status: 'archived' }))
    expectReject(validateSiteStatusUpdate({}))
    expectReject(validateSiteStatusUpdate(null))
  })
})

/**
 * The request boundary, field by field — WHICH field was rejected and WITH WHICH CODE, pinning the
 * two things a client actually consumes: the `field` path it highlights on screen, and the `code`
 * it translates into a message. `validation.invalid_uuid_v4` and `validation.required` are
 * different bugs for whoever is holding the workstation — one says "this identifier is malformed",
 * the other "you did not send it" — and the codes are a published contract (`problems.ts`).
 *
 * One bad field at a time, because the validator short-circuits on the FIRST failure — a fixture
 * with two faults would silently only ever prove the first one.
 */
describe('validateWireChange — the exact field and code for every rejection', () => {
  /** The single `{field, code}` a corrupted change is rejected with. */
  const rejection = (overrides: Record<string, unknown>): FieldError => {
    const r = validatePushChangesRequest(validPush([validChange(overrides)]))
    assert(!r.ok, `expected a rejection for ${JSON.stringify(Object.keys(overrides))}`)
    expect(r.errors).toHaveLength(1)
    return r.errors[0]
  }

  const CASES: readonly [string, Record<string, unknown>, string, string][] = [
    ['changeId not a uuid', { changeId: 'chg-1' }, 'changes[0].changeId', 'validation.invalid_uuid_v4'],
    ['changeId absent', { changeId: undefined }, 'changes[0].changeId', 'validation.invalid_uuid_v4'],
    [
      'entityType unknown',
      { entityType: 'Martien' },
      'changes[0].entityType',
      'validation.unknown_value',
    ],
    ['entityId not a uuid', { entityId: 'ent-1' }, 'changes[0].entityId', 'validation.invalid_uuid_v4'],
    ['category unknown', { category: 'secret' }, 'changes[0].category', 'validation.unknown_value'],
    ['op unknown', { op: 'upsert' }, 'changes[0].op', 'validation.unknown_value'],
    ['version not an integer', { version: 1.5 }, 'changes[0].version', 'validation.invalid_integer'],
    ['version negative', { version: -1 }, 'changes[0].version', 'validation.invalid_integer'],
    [
      'baseVersion wrong type',
      { baseVersion: 'x' },
      'changes[0].baseVersion',
      'validation.invalid_integer',
    ],
    ['hlc empty', { hlc: '' }, 'changes[0].hlc', 'validation.required'],
    ['deviceId not a uuid', { deviceId: 'dev-a' }, 'changes[0].deviceId', 'validation.invalid_uuid_v4'],
    ['siteId empty', { siteId: '' }, 'changes[0].siteId', 'validation.required'],
    ['authorId not a uuid', { authorId: 'author' }, 'changes[0].authorId', 'validation.invalid_uuid_v4'],
    ['wallClock empty', { wallClock: '' }, 'changes[0].wallClock', 'validation.required'],
    [
      'changedFields not an array',
      { changedFields: 'nom' },
      'changes[0].changedFields',
      'validation.invalid_type',
    ],
    [
      'changedFields not strings',
      { changedFields: [1] },
      'changes[0].changedFields',
      'validation.invalid_type',
    ],
    ['patch null', { patch: null }, 'changes[0].patch', 'validation.invalid_type'],
    ['patch an array', { patch: [] }, 'changes[0].patch', 'validation.invalid_type'],
  ]

  it.each(CASES)(
    'rejects %s at the right field with the right code',
    (_label, overrides, field, code) => {
      expect(rejection(overrides)).toEqual({ field, code })
    },
  )

  it('rejects a change that is not an object at the CHANGE path, not at a field of it', () => {
    const r = validatePushChangesRequest(validPush([null]))
    assert(!r.ok)
    expect(r.errors[0]).toEqual({ field: 'changes[0]', code: 'validation.invalid_type' })
  })

  it('reports a credential smuggled into a User change at the change path', () => {
    // Not a field error: the whole change is refused. `passwordHash` never leaves the workstation,
    // so this is the code that says "you tried", not "this field is malformed".
    const r = validatePushChangesRequest(
      validPush([
        validChange({
          entityType: 'User',
          changedFields: ['passwordHash'],
          patch: { id: ENTITY_ID, kind: 'User', passwordHash: 'x' },
        }),
      ]),
    )
    assert(!r.ok)
    expect(r.errors[0]).toEqual({ field: 'changes[0]', code: 'validation.forbidden_credential' })
  })

  it('locates the offending change by INDEX, not merely by name', () => {
    const r = validatePushChangesRequest(
      validPush([validChange(), validChange(), validChange({ hlc: '' })]),
    )
    assert(!r.ok)
    expect(r.errors[0]).toEqual({ field: 'changes[2].hlc', code: 'validation.required' })
  })
})

/**
 * `isUuidV4` is strict about the VERSION nibble, and that was a real fix: the constant was named
 * UUID_V4 and every message said "UUID v4 expected" while the regex accepted versions 1 to 5 —
 * name, message and behaviour disagreeing. A v1 UUID encodes the issuing machine's clock and MAC
 * address, so accepting one here would put hardware identity into a health-data request.
 */
describe('UUID strictness at the boundary', () => {
  const withUuid = (id: string) => validatePushChangesRequest(validPush([validChange({ changeId: id })]))

  it('accepts a genuine v4 and refuses every other version', () => {
    expect(withUuid('11111111-1111-4111-8111-111111111111').ok).toBe(true)
    for (const version of ['1', '2', '3', '5', '0', 'a']) {
      const id = `11111111-1111-${version}111-8111-111111111111`
      expect(withUuid(id).ok, id).toBe(false)
    }
  })

  it('refuses a v4 with an out-of-range variant nibble', () => {
    for (const variant of ['0', '7', 'c', 'f']) {
      const id = `11111111-1111-4111-${variant}111-111111111111`
      expect(withUuid(id).ok, id).toBe(false)
    }
    for (const variant of ['8', '9', 'a', 'b']) {
      const id = `11111111-1111-4111-${variant}111-111111111111`
      expect(withUuid(id).ok, id).toBe(true)
    }
  })

  it('refuses the near-misses a hand-built identifier produces', () => {
    for (const bad of [
      '11111111-1111-4111-8111-11111111111', // one short
      '11111111-1111-4111-8111-1111111111111', // one long
      '11111111111141118111111111111111', // no dashes
      ' 11111111-1111-4111-8111-111111111111', // padded
      '11111111-1111-4111-8111-11111111111g', // non-hex
    ]) {
      expect(withUuid(bad).ok, JSON.stringify(bad)).toBe(false)
    }
  })

  it('accepts upper case — a UUID is hex, not a case-sensitive token', () => {
    expect(withUuid('11111111-1111-4111-8111-111111111111'.toUpperCase()).ok).toBe(true)
  })
})

/**
 * The DoS ceilings, pinned to their values.
 *
 * `SYNC_LIMITS` is the SSOT the server reads — it replaced a second copy in
 * `apps/sync-api/src/config.ts` precisely because two numbers drift. A constant nothing asserts is
 * a constant any refactor can quietly rewrite, and each of these is the only thing standing between
 * a hostile client and an unbounded batch, page or body.
 */
describe('SYNC_LIMITS — the ceilings, at their declared values', () => {
  it('holds the published numbers', () => {
    expect(SYNC_LIMITS.maxChangesPerPush).toBe(200)
    expect(SYNC_LIMITS.maxPullLimit).toBe(1000)
    expect(SYNC_LIMITS.defaultPullLimit).toBe(500)
    expect(SYNC_LIMITS.maxPushBodyBytes).toBe(2 * 1024 * 1024)
    expect(MAX_DEVICE_LABEL_LENGTH).toBe(200)
  })

  it('keeps the default page size under the hard cap — otherwise the cap is decorative', () => {
    expect(SYNC_LIMITS.defaultPullLimit).toBeLessThanOrEqual(SYNC_LIMITS.maxPullLimit)
  })

  it('accepts a batch AT the ceiling and refuses the one past it', () => {
    const atLimit = Array.from({ length: SYNC_LIMITS.maxChangesPerPush }, (_, i) =>
      validChange({ changeId: `11111111-1111-4111-8111-${String(i).padStart(12, '0')}` }),
    )
    expect(validatePushChangesRequest(validPush(atLimit)).ok).toBe(true)
    const overLimit = [...atLimit, validChange({ changeId: '11111111-1111-4111-8111-999999999999' })]
    expect(validatePushChangesRequest(validPush(overLimit)).ok).toBe(false)
  })
})
