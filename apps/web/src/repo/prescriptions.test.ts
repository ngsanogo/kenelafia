import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { openDb, type KenelafiaDB } from '@/repo/db/schema'
import { makeRepositories, type Repositories } from './repositories'
import { SessionKeyProvider } from './keyProvider'
import { generateDek, importDek } from '@/core/keyvault'
import type { WriteContext } from './repository'
import { SINGLETON, type SiteSingleton } from '@kenelafia/domain/identity'
import { nowIso } from '@/core/clock'
import {
  prescribe,
  revisePrescription,
  PrescriptionSealBrokenError,
  isPrescriptionSuperseded,
  cancelPrescription,
  listActivePrescriptions,
  listPatientPrescriptions,
  EmptyPrescriptionError,
  PrescriptionSafetyError,
  PrescriptionNotRevisableError,
  PrescriptionAlreadyRevisedError,
} from './prescriptions'
import { recordAllergy, resolveAllergy } from './allergies'
import { startEncounter, recordObservation } from './clinical'
import { openPregnancy } from './pregnancy'
import { mergePatients } from './patients'
import { listAccessLog } from './accessLog'
import { installTelemetry, uninstallTelemetry } from '@/telemetry/install'
import { listTelemetry, resetTelemetryEpochCache } from '@/telemetry/store'

let db: KenelafiaDB
let repos: Repositories
let kp: SessionKeyProvider
let counter = 0
let dbName: string
let patientId: string

const ctx: WriteContext = {
  siteId: 'site-1',
  deviceId: 'device-1',
  userId: 'user-1',
  role: 'Physician',
}

/**
 * Waits until a counter has actually landed. Telemetry writes are fire-and-forget, so a fixed sleep
 * would make an assertion pass against an empty store and prove nothing at all.
 */
async function waitForTelemetry(code: string): Promise<{ role?: string; rule?: string }> {
  const deadline = Date.now() + 2_000
  for (;;) {
    const row = (await listTelemetry(db)).find((r) => r.code === code)
    if (row) return row
    if (Date.now() > deadline) throw new Error(`timed out waiting for telemetry ${code}`)
    await new Promise((r) => setTimeout(r, 5))
  }
}

const LINES = [
  { code: 'PARA-500', label: 'Paracétamol 500 mg', dci: 'Paracétamol', dosage: '1 comprimé x3/j' },
  { code: 'AMOX-500', label: 'Amoxicilline 500 mg', dosage: '1 gélule matin et soir', quantity: 20 },
]

async function seedSite() {
  const site: SiteSingleton = {
    key: SINGLETON.site,
    siteId: ctx.siteId,
    name: 'Cabinet',
    codePrefix: 'CAB',
    createdAt: nowIso(),
    enrolledBy: ctx.userId,
  }
  await db.singletons.put(site)
}

beforeEach(async () => {
  dbName = `test-rx-${counter++}`
  db = openDb(dbName)
  // Repositories with a DEK: without a key, `lines` reads back in the clear and this suite would
  // stay green over a broken Prescriptions screen.
  kp = new SessionKeyProvider()
  kp.setDek(await importDek(generateDek()))
  repos = makeRepositories(db, kp)
  await seedSite()
  const p = await repos.patients.create(
    {
      family: 'Traoré',
      given: ['Awa'],
      gender: 'female',
      birthDate: '1992-05-01',
      birthDatePrecision: 'day',
      birthDateEstimated: false,
    },
    ctx,
  )
  patientId = p.id
})
afterEach(async () => {
  await db.delete()
})

describe('prescribe / listActivePrescriptions', () => {
  it('creates an active prescription and lists it', async () => {
    const rx = await prescribe(db, repos, { patientId, lines: LINES }, ctx)
    expect(rx.status).toBe('active')
    expect(rx.prescriberId).toBe('user-1')
    expect(rx.lines.map((l) => l.code)).toEqual(['PARA-500', 'AMOX-500'])
    expect((await listActivePrescriptions(db, repos)).map((x) => x.id)).toEqual([rx.id])
  })

  it('drops empty lines and keeps prescribable ones', async () => {
    const rx = await prescribe(
      db,
      repos,
      { patientId, lines: [...LINES, { label: '', dosage: '' }] },
      ctx,
    )
    expect(rx.lines).toHaveLength(2)
  })

  it('throws EmptyPrescriptionError when no line is prescribable', async () => {
    await expect(
      prescribe(db, repos, { patientId, lines: [{ label: 'X', dosage: '' }] }, ctx),
    ).rejects.toBeInstanceOf(EmptyPrescriptionError)
  })
})

/**
 * Exercises the barrier through the real write path under a real DEK, not a hand-built payload: that
 * `prescribe` actually consults it, refuses, and leaves a trace (the pure rule is unit-tested in
 * `domain/prescriptionSafety.test.ts`).
 */
describe('safety barrier — allergy cross-check on the real write path', () => {
  const AMOX_ONLY = [
    { code: 'AMOX-500', label: 'Amoxicilline 500 mg', dci: 'Amoxicilline', dosage: '1 gélule x2/j' },
  ]

  async function recordPenicillinAllergy() {
    await recordAllergy(db, repos, { patientId, allergenCode: 'PENICILLINE' }, ctx)
  }

  it('REFUSES amoxicillin for a penicillin-allergic patient, and writes NOTHING', async () => {
    await recordPenicillinAllergy()
    await expect(prescribe(db, repos, { patientId, lines: AMOX_ONLY }, ctx)).rejects.toBeInstanceOf(
      PrescriptionSafetyError,
    )
    // Fail-closed means the record does not exist, not that an error was shown next to one that does.
    expect(await listActivePrescriptions(db, repos)).toEqual([])
  })

  it('carries the findings on the error, so the screen can name the conflict', async () => {
    await recordPenicillinAllergy()
    const err: unknown = await prescribe(db, repos, { patientId, lines: AMOX_ONLY }, ctx).catch(
      (e: unknown) => e,
    )
    expect(err).toBeInstanceOf(PrescriptionSafetyError)
    // `arrayContaining`, not exact: the dose barrier also runs on the real write path, and this
    // weightless patient additionally gets a `dose-unverifiable` warning (asserted below). Here the
    // pinned claim is that the allergy conflict — code and class — reaches the screen so it can be
    // named.
    expect((err as PrescriptionSafetyError).findings).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ kind: 'allergy-class', allergenCode: 'PENICILLINE' }),
      ]),
    )
  })

  it('also reports the dose as UNVERIFIABLE when the patient has no recorded weight', async () => {
    // A bounded drug (amoxicillin) with no weight on file cannot be dose-checked per kilogram — the
    // barrier says so rather than passing it in silence. The allergy still blocks; this is the warning
    // that rides alongside, and it is what tells the prescriber the mg/kg check did not run.
    await recordPenicillinAllergy()
    const err: unknown = await prescribe(db, repos, { patientId, lines: AMOX_ONLY }, ctx).catch(
      (e: unknown) => e,
    )
    expect((err as PrescriptionSafetyError).findings).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ kind: 'dose-unverifiable', severity: 'warning' }),
      ]),
    )
  })

  it('lets the same prescription through WITH a written reason, and journals the override', async () => {
    await recordPenicillinAllergy()
    const rx = await prescribe(
      db,
      repos,
      { patientId, lines: AMOX_ONLY, safetyOverrideReason: 'Allergie ancienne, éruption bénigne' },
      ctx,
    )
    expect(rx.status).toBe('active')

    const entries = await listAccessLog(db, 50, kp)
    const override = entries.filter((e) => e.action === 'safety-override')
    expect(override).toHaveLength(1)
    expect(override[0]).toMatchObject({
      targetType: 'Patient',
      targetId: patientId,
      userId: 'user-1',
      emergency: true,
      reason: 'Allergie ancienne, éruption bénigne',
    })
    // The reason is clinical free text: sealed on disk, whatever the caller passed.
    expect(JSON.stringify(await db.accessLog.toArray())).not.toContain('éruption')
    // The trace must say what was overridden — a reason without the conflict is unreadable later.
    expect(override[0].targetLabel).toContain('Amoxicilline')
  })

  it('a BLANK reason is not a reason — whitespace does not unlock the barrier', async () => {
    await recordPenicillinAllergy()
    await expect(
      prescribe(db, repos, { patientId, lines: AMOX_ONLY, safetyOverrideReason: '   ' }, ctx),
    ).rejects.toBeInstanceOf(PrescriptionSafetyError)
  })

  it('does not journal an override when nothing was blocked', async () => {
    // A reason supplied without a blocking finding must not manufacture an incident trace.
    await prescribe(
      db,
      repos,
      { patientId, lines: LINES, safetyOverrideReason: 'motif fourni sans raison' },
      ctx,
    )
    const entries = await listAccessLog(db, 50, kp)
    expect(entries.filter((e) => e.action === 'safety-override')).toEqual([])
  })

  it('leaves an unrelated prescription alone — the barrier is not a blanket refusal', async () => {
    await recordPenicillinAllergy()
    const rx = await prescribe(db, repos, { patientId, lines: [LINES[0]] }, ctx)
    expect(rx.status).toBe('active')
  })

  it('stops blocking once the allergy is resolved — the check reads CURRENT state', async () => {
    const allergy = await recordAllergy(db, repos, { patientId, allergenCode: 'PENICILLINE' }, ctx)
    await expect(prescribe(db, repos, { patientId, lines: AMOX_ONLY }, ctx)).rejects.toBeInstanceOf(
      PrescriptionSafetyError,
    )
    await resolveAllergy(db, repos, allergy.id, ctx)
    await expect(prescribe(db, repos, { patientId, lines: AMOX_ONLY }, ctx)).resolves.toMatchObject({
      status: 'active',
    })
  })

  /**
   * Pins that both the refusal and the override are counted — with only the override counted, a
   * barrier that protects and one nobody reads look identical. Counters rather than the sealed
   * journal: refusing to write is not an access to a record.
   */
  describe('the refusal and the override are counted', () => {
    beforeEach(async () => {
      resetTelemetryEpochCache()
      await installTelemetry(db)
    })
    afterEach(() => {
      uninstallTelemetry()
    })

    it('counts a refusal, which until now left no trace of any kind', async () => {
      await recordPenicillinAllergy()
      await expect(prescribe(db, repos, { patientId, lines: AMOX_ONLY }, ctx)).rejects.toBeInstanceOf(
        PrescriptionSafetyError,
      )

      const row = await waitForTelemetry('prescription.safety_blocked')
      expect(row.role).toBe('Physician')
      expect(row.rule).toBe('allergy-class')
      // And the sealed journal stays untouched — the point of routing this to a counter.
      expect(await listAccessLog(db, 50, kp)).toEqual([])
    })

    it('counts an override in ADDITION to its journal entry, so a rate can be computed', async () => {
      await recordPenicillinAllergy()
      await prescribe(
        db,
        repos,
        { patientId, lines: AMOX_ONLY, safetyOverrideReason: 'Allergie ancienne, éruption bénigne' },
        ctx,
      )

      const row = await waitForTelemetry('prescription.safety_overridden')
      expect(row.role).toBe('Physician')
      // Under the rule that was passed over: the override rate is read rule by rule.
      expect(row.rule).toBe('allergy-class')
      // Both halves, or the numerator and the denominator live in stores that cannot be divided.
      const entries = await listAccessLog(db, 50, kp)
      expect(entries.filter((e) => e.action === 'safety-override')).toHaveLength(1)
    })

    it('counts nothing for a prescription that was never blocked', async () => {
      await prescribe(
        db,
        repos,
        { patientId, lines: LINES, safetyOverrideReason: 'motif fourni sans raison' },
        ctx,
      )

      // Positive control, and not a fixed wait: a real refusal is provoked afterwards and waited on.
      // Without it "no override counted" would also be true of a counter that had not landed yet.
      await recordPenicillinAllergy()
      await expect(prescribe(db, repos, { patientId, lines: AMOX_ONLY }, ctx)).rejects.toBeInstanceOf(
        PrescriptionSafetyError,
      )
      await waitForTelemetry('prescription.safety_blocked')

      const rows = await listTelemetry(db)
      expect(rows.filter((r) => r.code === 'prescription.safety_overridden')).toEqual([])
    })
  })
})

/**
 * The dose/weight/age barrier on the real write path — the sibling of the allergy suite above. The
 * pure arithmetic is unit-tested in `domain/prescriptionSafety.test.ts`; what is proved here is that
 * `prescribe` reads the patient's age and last known weight, refuses an overdose, and — on override —
 * leaves the same opposable trace an allergy override does.
 */
describe('safety barrier — dose/weight/age on the real write path (#63)', () => {
  const OVERDOSE = [
    // 6 caps/day × 500 mg = 3000 mg/day; for a 12 kg child that is 250 mg/kg/day, far above 90.
    {
      code: 'AMOX-500',
      label: 'Amoxicilline 500 mg',
      dci: 'Amoxicilline',
      dosage: '2 gélules x3/j',
      quantity: 6,
      durationDays: 1,
    },
  ]

  /** A child of known weight — birth date recent enough to be a minor whatever the run date. */
  async function seedChildWithWeight(kg: number): Promise<string> {
    const child = await repos.patients.create(
      {
        family: 'Coulibaly',
        given: ['Moussa'],
        gender: 'male',
        birthDate: '2021-01-01',
        birthDatePrecision: 'day',
        birthDateEstimated: false,
      },
      ctx,
    )
    const enc = await startEncounter(
      db,
      repos,
      { patientId: child.id, typeCode: 'CONSULT', typeLabel: 'Consultation', at: '2026-07-01' },
      ctx,
    )
    await recordObservation(
      db,
      repos,
      {
        encounterId: enc.id,
        patientId: child.id,
        conceptCode: 'poids',
        value: kg,
        effectiveDateTime: '2026-07-01',
      },
      ctx,
    )
    return child.id
  }

  it('REFUSES a paediatric overdose and writes NOTHING', async () => {
    const childId = await seedChildWithWeight(12)
    const err: unknown = await prescribe(db, repos, { patientId: childId, lines: OVERDOSE }, ctx).catch(
      (e: unknown) => e,
    )
    expect(err).toBeInstanceOf(PrescriptionSafetyError)
    expect((err as PrescriptionSafetyError).findings).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          kind: 'dose-high',
          severity: 'blocking',
          computedMgPerKgPerDay: 250,
          limitMgPerKgPerDay: 90,
        }),
      ]),
    )
    expect(await listActivePrescriptions(db, repos)).toEqual([])
  })

  it('lets it through WITH a written reason, and journals the dose override', async () => {
    const childId = await seedChildWithWeight(12)
    const rx = await prescribe(
      db,
      repos,
      { patientId: childId, lines: OVERDOSE, safetyOverrideReason: 'Infection sévère, dose assumée' },
      ctx,
    )
    expect(rx.status).toBe('active')
    const override = (await listAccessLog(db, 50, kp)).filter((e) => e.action === 'safety-override')
    expect(override).toHaveLength(1)
    expect(override[0]).toMatchObject({
      targetType: 'Patient',
      targetId: childId,
      reason: 'Infection sévère, dose assumée',
      emergency: true,
    })
  })

  it('does not fire for a correct paediatric dose', async () => {
    const childId = await seedChildWithWeight(12)
    // 1 cap/day × 500 mg = 500 mg/day → 41.7 mg/kg/day, inside amoxicillin's [20, 90].
    const rx = await prescribe(
      db,
      repos,
      {
        patientId: childId,
        lines: [
          {
            code: 'AMOX-500',
            label: 'Amoxicilline 500 mg',
            dci: 'Amoxicilline',
            dosage: '1 gélule/j',
            quantity: 1,
            durationDays: 1,
          },
        ],
      },
      ctx,
    )
    expect(rx.status).toBe('active')
  })
})

/**
 * The pregnancy barrier on the real write path. The two claims that matter most are opposite: an
 * NSAID in the third trimester must be refused, and IPTp (sulfadoxine-pyrimethamine) must not be —
 * blocking the recommended antenatal treatment is its own harm. Gestational age is computed from a
 * live LMP, so the fixtures place the LMP relative to today.
 */
describe('safety barrier — pregnancy contraindications on the real write path (#64)', () => {
  const IBUPROFEN = [
    {
      code: 'IBUP-400',
      label: 'Ibuprofène 400 mg',
      dci: 'Ibuprofène',
      dosage: '1 cp x3/j',
      quantity: 4,
      durationDays: 1,
    },
  ]
  const SP = [
    {
      code: 'SP',
      label: 'Sulfadoxine-pyriméthamine',
      dci: 'Sulfadoxine + Pyriméthamine',
      dosage: '3 cp',
    },
  ]

  /** An LMP that places the patient `weeks` completed weeks into gestation, relative to today. */
  const lmpForWeeks = (weeks: number): string =>
    new Date(Date.now() - weeks * 7 * 86_400_000).toISOString().slice(0, 10)

  it('DOES NOT oppose IPTp (sulfadoxine-pyrimethamine) for an ongoing pregnancy', async () => {
    await openPregnancy(db, repos, patientId, { lmp: lmpForWeeks(20) }, ctx)
    const rx = await prescribe(db, repos, { patientId, lines: SP }, ctx)
    expect(rx.status).toBe('active')
  })

  it('REFUSES an NSAID in the third trimester and writes NOTHING', async () => {
    await openPregnancy(db, repos, patientId, { lmp: lmpForWeeks(32) }, ctx)
    await expect(prescribe(db, repos, { patientId, lines: IBUPROFEN }, ctx)).rejects.toBeInstanceOf(
      PrescriptionSafetyError,
    )
    expect(await listActivePrescriptions(db, repos)).toEqual([])
  })

  it('lets the NSAID through WITH a written reason, and names the class in the journal', async () => {
    await openPregnancy(db, repos, patientId, { lmp: lmpForWeeks(32) }, ctx)
    const rx = await prescribe(
      db,
      repos,
      {
        patientId,
        lines: IBUPROFEN,
        safetyOverrideReason: 'Bénéfice supérieur au risque, terme proche',
      },
      ctx,
    )
    expect(rx.status).toBe('active')
    const override = (await listAccessLog(db, 50, kp)).filter((e) => e.action === 'safety-override')
    expect(override).toHaveLength(1)
    // The opposable trace must name what was overridden — the contraindicated class, not a bare code.
    expect(override[0].targetLabel).toContain('AINS')
  })

  it('does not oppose that NSAID early in pregnancy — the rule is third-trimester only', async () => {
    await openPregnancy(db, repos, patientId, { lmp: lmpForWeeks(8) }, ctx)
    const rx = await prescribe(db, repos, { patientId, lines: IBUPROFEN }, ctx)
    expect(rx.status).toBe('active')
  })
})

/**
 * The interaction subset on the real write path. Its whole severity contract is that it warns and
 * never blocks — a non-exhaustive list must not stop a prescription. The end-to-end assertion is
 * therefore the opposite of the allergy/pregnancy ones: the flagged prescription still writes.
 */
describe('safety barrier — drug interactions on the real write path (#62)', () => {
  const NSAID_PLUS_ASPIRIN = [
    { code: 'IBUP-400', label: 'Ibuprofène 400 mg', dci: 'Ibuprofène', dosage: '1 cp x3/j' },
    { code: 'ASA-500', label: 'Aspirine 500 mg', dci: 'Acide acétylsalicylique', dosage: '1 cp/j' },
  ]

  it('a known interaction WARNS but does not block — the prescription still writes', async () => {
    const rx = await prescribe(db, repos, { patientId, lines: NSAID_PLUS_ASPIRIN }, ctx)
    expect(rx.status).toBe('active')
    expect(rx.lines).toHaveLength(2)
    // No override reason was needed, and none was journalled: a warning is not a block.
    expect((await listAccessLog(db, 50, kp)).filter((e) => e.action === 'safety-override')).toEqual([])
  })
})

describe('cancelPrescription', () => {
  it('cancels the prescription and removes it from the active list', async () => {
    const rx = await prescribe(db, repos, { patientId, lines: LINES }, ctx)
    const cancelled = await cancelPrescription(db, repos, rx.id, ctx, 'saisie erronée')
    expect(cancelled.status).toBe('cancelled')
    expect(cancelled.cancelReason).toBe('saisie erronée')
    expect(cancelled.cancelledAt).toBeTruthy()
    expect(await listActivePrescriptions(db, repos)).toEqual([])
  })
})

describe('listPatientPrescriptions', () => {
  it("returns the patient's history, most recent first", async () => {
    const a = await prescribe(
      db,
      repos,
      { patientId, lines: LINES, prescribedAt: '2026-01-01T08:00:00.000Z' },
      ctx,
    )
    const b = await prescribe(
      db,
      repos,
      { patientId, lines: LINES, prescribedAt: '2026-06-01T08:00:00.000Z' },
      ctx,
    )
    expect((await listPatientPrescriptions(db, repos, patientId)).map((x) => x.id)).toEqual([b.id, a.id])
  })
})

describe('RBAC', () => {
  it('a cashier cannot prescribe', async () => {
    await expect(
      prescribe(db, repos, { patientId, lines: LINES }, { ...ctx, role: 'Cashier' }),
    ).rejects.toThrow(/not authorized for role/)
  })
})

describe('sealing — the lists render the MEDICATIONS, not just identifiers', () => {
  /**
   * Pins that `lines` actually survives the sealed round-trip — an id comparison alone would pass
   * even if `lines` came back `undefined` for every sealed field.
   */
  it('lines survives the sealed round-trip, on both lists', async () => {
    const rx = await prescribe(db, repos, { patientId, lines: LINES }, ctx)

    // Ground truth: the medications are not in the clear at rest.
    const raw = await db.prescriptions.get(rx.id)
    expect(raw?.enc).toBeDefined()
    expect(raw?.lines).toBeUndefined()

    const active = await listActivePrescriptions(db, repos)
    expect(active[0]?.lines?.[0]?.label).toBe(LINES[0].label)
    expect(active[0]?.lines?.[0]?.dosage).toBe(LINES[0].dosage)

    const history = await listPatientPrescriptions(db, repos, patientId)
    expect(history[0]?.lines?.[0]?.label).toBe(LINES[0].label)
  })
})

// ── order lifecycle: revision chaining, no in-place mutation, bounded active list ──

const daysAgo = (n: number): string => new Date(Date.now() - n * 86_400_000).toISOString()
/** Fer-folates, a 30-day antenatal supplementation (used for the re-prescription tests below). */
const FER = [{ code: 'FER-FOL', label: 'Fer + acide folique', dosage: '1 cp/j', durationDays: 30 }]

describe('revisePrescription — chaining (#279)', () => {
  it('creates a NEW prescription linked by supersedes, leaving the original untouched', async () => {
    const original = await prescribe(db, repos, { patientId, lines: LINES }, ctx)
    const revised = await revisePrescription(
      db,
      repos,
      original.id,
      { patientId, lines: [{ code: 'PARA-500', label: 'Paracétamol 500 mg', dosage: '2 cp x3/j' }] },
      ctx,
    )

    // Two distinct rows, chained new → old.
    expect(revised.id).not.toBe(original.id)
    expect(revised.supersedes).toBe(original.id)
    expect(original.supersedes).toBeUndefined()

    // The original row is byte-for-byte what it was — no in-place edit of its clinical content.
    const stillOriginal = await repos.prescriptions.get(original.id)
    expect(stillOriginal?.status).toBe('active')
    expect(stillOriginal?.prescribedAt).toBe(original.prescribedAt)
    expect(stillOriginal?.prescriberId).toBe(original.prescriberId)
    expect(stillOriginal?.lines).toEqual(original.lines)
    expect(stillOriginal?.supersedes).toBeUndefined()

    // The superseded original drops off the active board; only the successor remains.
    expect(await isPrescriptionSuperseded(db, original.id)).toBe(true)
    expect((await listActivePrescriptions(db, repos)).map((x) => x.id)).toEqual([revised.id])
    // Both remain in the patient's full history.
    expect((await listPatientPrescriptions(db, repos, patientId)).map((x) => x.id).sort()).toEqual(
      [original.id, revised.id].sort(),
    )
  })

  it('runs the safety barrier on the revision, like any first issue', async () => {
    // A penicillin allergy cross-reacts with amoxicillin (same cross-class logic the allergy suite
    // above pins). The original is paracetamol-only (safe); the revision adds amoxicillin.
    await recordAllergy(db, repos, { patientId, allergenCode: 'PENICILLINE' }, ctx)
    const original = await prescribe(db, repos, { patientId, lines: LINES.slice(0, 1) }, ctx)
    // Revising to add the allergen must be blocked without an override reason.
    await expect(
      revisePrescription(db, repos, original.id, { patientId, lines: LINES }, ctx),
    ).rejects.toBeInstanceOf(PrescriptionSafetyError)
    // The original is untouched by the refused revision.
    expect(await isPrescriptionSuperseded(db, original.id)).toBe(false)
  })

  it('revises one noted on a merged record for the record that stays, and checks its allergies', async () => {
    const duplicate = await repos.patients.create(
      {
        family: 'Traoré',
        given: ['Awa'],
        gender: 'female',
        birthDate: '1992-05-01',
        birthDatePrecision: 'day',
        birthDateEstimated: false,
      },
      ctx,
    )
    const original = await prescribe(
      db,
      repos,
      { patientId: duplicate.id, lines: LINES.slice(0, 1) },
      ctx,
    )
    await recordAllergy(db, repos, { patientId, allergenCode: 'PENICILLINE' }, ctx)
    await mergePatients(db, repos, patientId, duplicate.id, { ...ctx, role: 'ItAdmin' })

    await expect(
      revisePrescription(db, repos, original.id, { patientId, lines: LINES }, ctx),
    ).rejects.toBeInstanceOf(PrescriptionSafetyError)
    const revised = await revisePrescription(
      db,
      repos,
      original.id,
      { patientId, lines: LINES.slice(0, 1) },
      ctx,
    )
    expect(revised).toMatchObject({ patientId, supersedes: original.id })
  })

  it('refuses to revise a prescription that is not active', async () => {
    const rx = await prescribe(db, repos, { patientId, lines: LINES }, ctx)
    await cancelPrescription(db, repos, rx.id, ctx, 'erreur')
    await expect(
      revisePrescription(db, repos, rx.id, { patientId, lines: LINES }, ctx),
    ).rejects.toBeInstanceOf(PrescriptionNotRevisableError)
  })

  it('refuses to revise the same prescription twice (append-only chain has one head)', async () => {
    const original = await prescribe(db, repos, { patientId, lines: LINES }, ctx)
    await revisePrescription(db, repos, original.id, { patientId, lines: LINES }, ctx)
    await expect(
      revisePrescription(db, repos, original.id, { patientId, lines: LINES }, ctx),
    ).rejects.toBeInstanceOf(PrescriptionAlreadyRevisedError)
  })

  it('refuses to revise a prescription whose lines no longer match its seal', async () => {
    const original = await prescribe(db, repos, { patientId, lines: LINES }, ctx)
    // An edit that bypasses issue/revise: the posology a reviser would carry forward changes.
    await repos.prescriptions.update(
      original.id,
      { lines: [{ ...original.lines[0], dosage: '6 cp x3/j' }] },
      ctx,
    )
    await expect(
      revisePrescription(db, repos, original.id, { patientId, lines: LINES }, ctx),
    ).rejects.toBeInstanceOf(PrescriptionSealBrokenError)
    // Nothing was re-sealed under the reviser's name.
    expect(await isPrescriptionSuperseded(db, original.id)).toBe(false)
  })

  it('refuses to revise a prescription that does not exist', async () => {
    await expect(
      revisePrescription(db, repos, 'no-such-id', { patientId, lines: LINES }, ctx),
    ).rejects.toThrow(/Prescription not found/)
  })
})

describe('listActivePrescriptions is BOUNDED by the derived end date (#279)', () => {
  it('excludes treatments whose prescribedAt + durationDays has passed', async () => {
    // Eight antenatal re-prescriptions of fer-folates, one a month, all still status "active".
    // Seven are old enough that their 30-day course has ended; only the most recent is still running.
    for (let month = 8; month >= 2; month--) {
      await prescribe(db, repos, { patientId, lines: FER, prescribedAt: daysAgo(month * 30) }, ctx)
    }
    const current = await prescribe(db, repos, { patientId, lines: FER, prescribedAt: daysAgo(3) }, ctx)

    // Ground truth: all eight are stored active — the bound is the derived end date, not the status.
    const rawActive = await db.prescriptions.where('[del+status]').equals([0, 'active']).count()
    expect(rawActive).toBe(8)

    // The board shows only the treatment actually in course — bounded, not growing to eight.
    expect((await listActivePrescriptions(db, repos)).map((x) => x.id)).toEqual([current.id])
  })

  it('keeps an open-ended prescription (no line duration) on the board forever', async () => {
    const chronic = await prescribe(
      db,
      repos,
      { patientId, lines: LINES, prescribedAt: daysAgo(3650) }, // ten years ago, no durationDays
      ctx,
    )
    expect((await listActivePrescriptions(db, repos)).map((x) => x.id)).toEqual([chronic.id])
  })
})
