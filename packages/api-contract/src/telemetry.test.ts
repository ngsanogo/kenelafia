import { assert, describe, expect, it } from 'vitest'
import {
  KNOWN_ERROR_NAMES,
  TELEMETRY_DAY_PATTERN,
  TELEMETRY_DIMENSIONS,
  TELEMETRY_ENGINE_PATTERN,
  TELEMETRY_NONE,
  isDurationBucket,
  isKnownErrorName,
  isNavigationKind,
  isTelemetryCode,
  toErrorNameBucket,
  type TelemetryCode,
} from './telemetry.js'
import { MODULE_IDS, isModuleId } from './modules.js'
import { validateTelemetryPushRequest } from './validation.js'

describe('toErrorNameBucket', () => {
  it('keeps a name that is on the allowlist', () => {
    expect(toErrorNameBucket('SealedRecordLockedError')).toBe('SealedRecordLockedError')
    expect(toErrorNameBucket('TypeError')).toBe('TypeError')
  })

  /**
   * The point of the whole design. A normalizer that only strips punctuation would let
   * `TraoreAwaNotFoundError` through: it is alphanumeric and short. An allowlist does not.
   */
  it('collapses a PHI-shaped name to Other instead of sanitizing it', () => {
    expect(toErrorNameBucket('TraoreAwaNotFoundError')).toBe('Other')
    expect(toErrorNameBucket('PatientA3F9NotFound')).toBe('Other')
    expect(toErrorNameBucket('Billing:IPP-2026-0042')).toBe('Other')
  })

  it('collapses anything that is not a string', () => {
    expect(toErrorNameBucket(undefined)).toBe('Other')
    expect(toErrorNameBucket(null)).toBe('Other')
    expect(toErrorNameBucket({ familyName: 'Diallo' })).toBe('Other')
    expect(toErrorNameBucket(42)).toBe('Other')
  })

  it('exposes Other itself so a caller can never produce a name outside the set', () => {
    for (const name of KNOWN_ERROR_NAMES) expect(toErrorNameBucket(name)).toBe(name)
    expect(KNOWN_ERROR_NAMES).toContain('Other')
  })
})

describe('closed vocabulary', () => {
  it('rejects a code that is not declared', () => {
    expect(isTelemetryCode('module.opened')).toBe(true)
    expect(isTelemetryCode('patient.viewed')).toBe(false)
    expect(isTelemetryCode('')).toBe(false)
    expect(isTelemetryCode(undefined)).toBe(false)
  })

  it('is not fooled by inherited Object properties', () => {
    // `Object.hasOwn` and not `in`: 'toString' is on the prototype of every object.
    expect(isTelemetryCode('toString')).toBe(false)
    expect(isTelemetryCode('constructor')).toBe(false)
    expect(isModuleId('toString')).toBe(false)
  })

  it('declares dimensions for every code, and only known dimensions', () => {
    const allowed = new Set(['module', 'role', 'errorName', 'duration', 'navigation', 'rule'])
    for (const [code, dims] of Object.entries(TELEMETRY_DIMENSIONS)) {
      expect(Array.isArray(dims), `${code} must declare its dimensions`).toBe(true)
      for (const d of dims) expect(allowed.has(d), `${code} declares unknown ${d}`).toBe(true)
    }
  })

  /**
   * Boot-time codes cannot carry a role: there is no session yet when the app restarts
   * after a power cut. Claiming otherwise would invent a dimension we cannot fill.
   */
  it('does not claim a role for events that happen before any session exists', () => {
    const bootCodes: TelemetryCode[] = ['app.unclean_restart', 'app.start', 'app.update_applied']
    for (const code of bootCodes) expect(TELEMETRY_DIMENSIONS[code]).not.toContain('role')
  })

  it('keeps cardinality bounded by not giving every code every dimension', () => {
    const total = Object.values(TELEMETRY_DIMENSIONS).reduce((n, d) => n + d.length, 0)
    const cartesian = Object.keys(TELEMETRY_DIMENSIONS).length * 6
    expect(total).toBeLessThan(cartesian / 2)
  })
})

describe('absent dimension sentinel', () => {
  /**
   * Not cosmetic: `undefined` keeps a row out of EVERY composite IndexedDB index, and NULL
   * makes PostgreSQL `ON CONFLICT` never match. Both fail silently.
   */
  it('is a non-empty string that is not a valid module or code', () => {
    expect(TELEMETRY_NONE).toBe('-')
    expect(TELEMETRY_NONE.length).toBeGreaterThan(0)
    expect(isModuleId(TELEMETRY_NONE)).toBe(false)
    expect(isTelemetryCode(TELEMETRY_NONE)).toBe(false)
  })
})

describe('funnel telemetry codes (#306)', () => {
  // The learning-loop additions: enrollment completion + the sync outcome classes. Named here so the
  // vocabulary and their PHI-safety are locked, not just declared.
  const FUNNEL: TelemetryCode[] = ['enrollment.completed', 'sync.completed', 'sync.partial']

  it('are part of the closed vocabulary', () => {
    for (const c of FUNNEL) expect(isTelemetryCode(c)).toBe(true)
  })

  it('carry NO dimension — a bare counter cannot leak a facility id, a role or PHI', () => {
    // The PHI/sovereignty review, mechanized: adding a dimension (a site id, a role) to any of these
    // turns this red. A funnel milestone is a count, never a who or a where.
    for (const c of FUNNEL) expect(TELEMETRY_DIMENSIONS[c]).toEqual([])
  })
})

describe('module ids', () => {
  it('accepts the catalogue and rejects anything else', () => {
    for (const id of MODULE_IDS) expect(isModuleId(id)).toBe(true)
    expect(isModuleId('dossier-patient')).toBe(false)
    expect(isModuleId('')).toBe(false)
  })
})

describe('validateTelemetryPushRequest', () => {
  const valid = {
    epoch: '3f2a1b9c-0d4e-4f6a-8b1c-2d3e4f5a6b7c',
    day: '2026-07-18',
    code: 'error.boundary',
    module: 'prescription',
    role: 'Physician',
    errorName: 'TypeError',
    duration: '-',
    navigation: '-',
    appVersion: '0.1.0',
    engine: 'chromium-142',
    count: 3,
  }

  it('accepts a well-formed batch', () => {
    const out = validateTelemetryPushRequest({ counters: [valid] })
    expect(out.ok).toBe(true)
  })

  it('takes the rule of a prescription alert, and reads a counter without one as the sentinel', () => {
    const alert = { ...valid, code: 'prescription.safety_overridden', errorName: '-' }
    const withRule = validateTelemetryPushRequest({ counters: [{ ...alert, rule: 'allergy-class' }] })
    expect(withRule.ok && withRule.value.counters[0]?.rule).toBe('allergy-class')
    // A workstation older than the dimension does not send it: still accepted, stored under '-'.
    const older = validateTelemetryPushRequest({ counters: [alert] })
    expect(older.ok && older.value.counters[0]?.rule).toBe('-')
  })

  it('accepts the sentinel in every optional dimension', () => {
    const bare = { ...valid, module: '-', role: '-', errorName: '-' }
    expect(validateTelemetryPushRequest({ counters: [bare] }).ok).toBe(true)
  })

  /**
   * The server does not trust the workstation. A compromised client must not be able to write
   * arbitrary strings into the establishment's database — that is what the closed vocabulary buys.
   */
  it('rejects anything outside the vocabulary', () => {
    for (const bad of [
      { code: 'patient.viewed' },
      { module: 'dossier-patient' },
      { role: 'Chef' },
      { errorName: 'TraoreAwaNotFoundError' },
      { duration: '42ms' },
      { navigation: 'teleport' },
      { rule: 'allergie-amoxicilline' },
      { rule: '' },
    ]) {
      const out = validateTelemetryPushRequest({ counters: [{ ...valid, ...bad }] })
      expect(out.ok, `${JSON.stringify(bad)} should be rejected`).toBe(false)
    }
  })

  /**
   * `epoch`, `appVersion` and `engine` are the only three fields that cannot be enumerated, so
   * they are the only places a free string could hide. Leaving them loose would make "closed
   * vocabulary" true of eight fields out of eleven.
   */
  it('pins the three non-enumerable fields to a narrow format', () => {
    expect(validateTelemetryPushRequest({ counters: [{ ...valid, epoch: 'not-a-uuid' }] }).ok).toBe(
      false,
    )
    expect(
      validateTelemetryPushRequest({
        counters: [{ ...valid, engine: 'Mozilla/5.0 (Linux; Android 9; TECNO-KC2)' }],
      }).ok,
    ).toBe(false)
    expect(validateTelemetryPushRequest({ counters: [{ ...valid, appVersion: 'Traoré Awa' }] }).ok).toBe(
      false,
    )
    // The honest marker a build without injection reports must still be accepted.
    expect(validateTelemetryPushRequest({ counters: [{ ...valid, appVersion: 'unknown' }] }).ok).toBe(
      true,
    )
    // So must the version an image published without a release reports: `sha-` and a full commit.
    const shaVersion = `sha-${'0f'.repeat(20)}`
    expect(validateTelemetryPushRequest({ counters: [{ ...valid, appVersion: shaVersion }] }).ok).toBe(
      true,
    )
    expect(
      validateTelemetryPushRequest({ counters: [{ ...valid, appVersion: 'v'.repeat(65) }] }).ok,
    ).toBe(false)
  })

  it('rejects a malformed day, a negative count and an absurd count', () => {
    expect(validateTelemetryPushRequest({ counters: [{ ...valid, day: '18/07/2026' }] }).ok).toBe(false)
    expect(validateTelemetryPushRequest({ counters: [{ ...valid, count: -1 }] }).ok).toBe(false)
    expect(validateTelemetryPushRequest({ counters: [{ ...valid, count: 1e9 }] }).ok).toBe(false)
  })

  /**
   * The rule written at the top of validation.ts: a rejection names a field PATH and a stable
   * code, NEVER the value. The reason travels back to the client and into the logs, so echoing
   * the submitted value would be a way of leaking through the error channel.
   */
  it('names the field path and never echoes the submitted value', () => {
    const out = validateTelemetryPushRequest({
      counters: [valid, { ...valid, errorName: 'TraoreAwaNotFoundError' }],
    })
    expect(out.ok).toBe(false)
    if (out.ok) return
    expect(out.errors[0].field).toBe('counters[1].errorName')
    expect(JSON.stringify(out.errors)).not.toContain('Traore')
  })

  it('refuses an oversized batch rather than truncating it silently', () => {
    const counters = Array.from({ length: 501 }, () => valid)
    const out = validateTelemetryPushRequest({ counters })
    assert(!out.ok)
    expect(out.errors[0].code).toBe('validation.max_items')
  })

  it('rejects a body that is not an object or has no counters array', () => {
    expect(validateTelemetryPushRequest(null).ok).toBe(false)
    expect(validateTelemetryPushRequest({ counters: 'nope' }).ok).toBe(false)
  })
})

/**
 * `TELEMETRY_DIMENSIONS` row by row — the table `keepDeclaredDimensions` reads to decide what may
 * leave a workstation.
 *
 * It is the PHI barrier, and it is DATA: the compiler checks that the keys are codes and the values
 * are dimension names, and nothing checks WHICH dimensions a given code declares. Both directions
 * of a silent edit are damaging and neither fails anything today: emptying a row loses the
 * dimension the metric exists for, and WIDENING one emits a dimension the code has no business
 * carrying — a `role` on `app.unclean_restart` is a session that does not exist yet, and a
 * `module` on a funnel counter is exactly what a bare enrollment counter must not carry.
 *
 * Written out in full rather than derived from the source table: a test that recomputes the thing
 * it is checking asserts nothing.
 */
describe('TELEMETRY_DIMENSIONS — the declared dimensions of every code', () => {
  const EXPECTED: Record<TelemetryCode, readonly string[]> = {
    'app.start': ['navigation'],
    'app.unclean_restart': ['duration'],
    'app.update_applied': [],
    'app.reload_requested': ['module', 'role'],
    'patient.index_unreadable': [],
    'patient.index_refresh_failed': ['errorName'],
    'appointment.visit_link_failed': ['errorName'],
    'pathway.rules_failed': [],
    'error.unhandled': ['errorName'],
    'error.rejection': ['errorName'],
    'error.boundary': ['errorName', 'module', 'role'],
    'sync.push_failed': ['errorName'],
    'sync.pull_failed': ['errorName'],
    'sync.forbidden': ['role'],
    'sync.schema_incompatible': [],
    'sync.attachment_failed': [],
    'sync.applied': [],
    'sync.completed': [],
    'sync.partial': [],
    'perf.screen_slow': ['module', 'duration'],
    'storage.quota_low': [],
    'module.opened': ['module', 'role'],
    'enrollment.completed': [],
    'telemetry.push_failed': ['errorName'],
    'telemetry.dropped': [],
    'audit.seal_failed': ['errorName'],
    'audit.push_failed': ['errorName'],
    'audit.write_failed': ['errorName'],
    'audit.push_incomplete': [],
    'audit.identity_unattested': [],
    'auth.credential_push_failed': ['errorName'],
    'sync.key_vault_publish_failed': ['errorName'],
    'prescription.safety_blocked': ['role', 'rule'],
    'prescription.safety_overridden': ['role', 'rule'],
    'prescription.safety_warning': ['role', 'rule'],
  }

  it('declares exactly these dimensions, code by code', () => {
    for (const [code, dims] of Object.entries(EXPECTED)) {
      expect(TELEMETRY_DIMENSIONS[code as TelemetryCode], code).toEqual(dims)
    }
  })

  it('holds exactly these codes — no row added or removed without this test moving', () => {
    expect(Object.keys(TELEMETRY_DIMENSIONS).sort()).toEqual(Object.keys(EXPECTED).sort())
  })

  it('never lets a code carry a dimension outside the ones the wire knows', () => {
    const KNOWN = new Set(['module', 'role', 'errorName', 'duration', 'navigation', 'rule'])
    for (const [code, dims] of Object.entries(TELEMETRY_DIMENSIONS)) {
      for (const d of dims) expect(KNOWN.has(d), `${code} → ${d}`).toBe(true)
      // A duplicated dimension would be counted twice downstream.
      expect(new Set(dims).size, code).toBe(dims.length)
    }
  })
})

/**
 * The runtime guards the SERVER runs on what a workstation sent. Each was pinned only through the
 * validator, so a guard that started answering `true` for everything stayed green.
 */
describe('telemetry runtime guards — exhaustive, both directions', () => {
  it('recognises every duration bucket and nothing else', () => {
    for (const ok of ['lt1s', '1to3s', '3to10s', 'gte10s']) expect(isDurationBucket(ok), ok).toBe(true)
    for (const no of ['', 'lt1', '10s', 'LT1S', 0, null, undefined, {}])
      expect(isDurationBucket(no), String(no)).toBe(false)
  })

  it('recognises every navigation kind and nothing else', () => {
    for (const ok of ['reload', 'navigate', 'back_forward', 'unknown'])
      expect(isNavigationKind(ok), ok).toBe(true)
    for (const no of ['', 'forward', 'Reload', 7, null, undefined, []])
      expect(isNavigationKind(no), String(no)).toBe(false)
  })

  it('recognises every declared telemetry code and nothing else', () => {
    for (const code of Object.keys(TELEMETRY_DIMENSIONS)) expect(isTelemetryCode(code), code).toBe(true)
    for (const no of ['', 'app.started', 'APP.START', 42, null, undefined])
      expect(isTelemetryCode(no), String(no)).toBe(false)
  })

  it('recognises every known error name and nothing else', () => {
    for (const name of KNOWN_ERROR_NAMES) expect(isKnownErrorName(name), name).toBe(true)
    for (const no of ['TraoreAwaNotFoundError', '', 1, null, undefined])
      expect(isKnownErrorName(no), String(no)).toBe(false)
  })

  /**
   * The prototype chain, on all four. `raw in TABLE` walks it, so `'constructor'`, `'toString'`,
   * `'valueOf'` and `'hasOwnProperty'` would each pass as a legitimate member — the exact defect
   * this repository already found and fixed on its other closed vocabularies. `Object.hasOwn` and a
   * `Set` are what make these answer honestly, and nothing was checking.
   */
  it('refuses an inherited Object property on every closed vocabulary', () => {
    for (const poison of ['constructor', 'toString', 'valueOf', 'hasOwnProperty', '__proto__']) {
      expect(isDurationBucket(poison), poison).toBe(false)
      expect(isNavigationKind(poison), poison).toBe(false)
      expect(isTelemetryCode(poison), poison).toBe(false)
      expect(isKnownErrorName(poison), poison).toBe(false)
      expect(toErrorNameBucket(poison), poison).toBe('Other')
    }
  })
})

/**
 * The two free-format fields of the wire shape. They are the only ones that are not a closed union,
 * so their patterns are the whole of what stops a free string smuggling something through — and a
 * loosened anchor is invisible until something is already in the store.
 */
describe('telemetry wire patterns', () => {
  it('accepts a calendar day and refuses anything looser', () => {
    expect(TELEMETRY_DAY_PATTERN.test('2026-08-25')).toBe(true)
    for (const no of ['2026-8-25', '26-08-25', '2026-08-25T00:00:00Z', 'x2026-08-25', '2026-08-250', ''])
      expect(TELEMETRY_DAY_PATTERN.test(no), no).toBe(false)
  })

  it('accepts engine-major and refuses anything looser', () => {
    for (const ok of ['chromium-120', 'firefox-9', 'webkit-1234', 'samsung-2', 'other-0'])
      expect(TELEMETRY_ENGINE_PATTERN.test(ok), ok).toBe(true)
    for (const no of [
      'chromium',
      'chromium-',
      'chromium-12345',
      'opera-1',
      'Chromium-1',
      'chromium-1x',
      '',
    ])
      expect(TELEMETRY_ENGINE_PATTERN.test(no), no).toBe(false)
  })
})
