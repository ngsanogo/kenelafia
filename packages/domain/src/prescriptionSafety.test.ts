import { describe, expect, it } from 'vitest'
import {
  allergensWithNoFormularyMatch,
  checkPrescriptionSafety,
  hasBlockingFinding,
  interactionPairsWithoutFormularyCoverage,
  interactionsUnreachableInFormulary,
  medicationAllergensWithoutFormularyMatch,
} from './prescriptionSafety'
import { MEDICATION_CATALOG, getMedication, type MedicationCatalogItem } from './prescriptionCatalog'
import { ALLERGEN_CATALOG, type AllergenDef } from './reference/allergyCatalog'
import { DRUG_CLASSES } from './reference/drugClasses'
import { DRUG_INTERACTIONS, type DrugInteractionDef } from './reference/drugInteractions'
import { PREGNANCY_CONTRAINDICATIONS } from './reference/pregnancyContraindications'
import type { AllergyIntolerance, MedicationLine } from './entities'

/**
 * Oracles for the prescription safety barrier.
 *
 * These tests are written against the SCENARIO, not the implementation: each one names a patient, a
 * prescription and the outcome a clinician would expect. That is deliberate — the mutation gauge
 * rates a test by what breaks it, and a test that merely re-states the code cannot
 * fail when the code is wrong.
 *
 * ⛔ The clinical assertions being exercised here are NOT validated (§7). What these tests prove is
 * that the ENGINE evaluates the table it is given; they prove nothing about whether the table is
 * clinically right.
 */

/** Minimal active medication allergy — only the fields the pure rule reads. */
function allergy(allergenCode: string, allergenLabel = allergenCode): AllergyIntolerance {
  return {
    allergenCode,
    allergenLabel,
    category: 'medication',
    clinicalStatus: 'active',
  } as AllergyIntolerance
}

/** Prescribed line built from a catalog code, the way the screen builds it. */
function line(code: string, overrides: Partial<MedicationLine> = {}): MedicationLine {
  const m = getMedication(code)
  if (!m) throw new Error(`fixture references a missing catalog code: ${code}`)
  return {
    code,
    label: `${m.dci} ${m.form}`,
    dci: m.dci,
    dosage: '1 cp x3/j',
    ...overrides,
  }
}

/** Free-text line — no catalog code, therefore no family list. */
function freeLine(label: string): MedicationLine {
  return { label, dosage: '1 cp/j' }
}

describe('allergy ↔ prescription — the cross-check that did not exist', () => {
  it('BLOCKS the exact molecule: amoxicillin to a patient allergic to amoxicillin', () => {
    const findings = checkPrescriptionSafety([line('AMOX-500')], [allergy('AMOXICILLINE')])
    expect(findings).toHaveLength(1)
    expect(findings[0]).toMatchObject({
      kind: 'allergy-direct',
      severity: 'blocking',
      lineIndex: 0,
      allergenCode: 'AMOXICILLINE',
    })
    expect(hasBlockingFinding(findings)).toBe(true)
  })

  it('BLOCKS by class: amoxicillin to a patient allergic to PENICILLIN (never named amoxicillin)', () => {
    const findings = checkPrescriptionSafety([line('AMOX-500')], [allergy('PENICILLINE')])
    expect(findings).toHaveLength(1)
    expect(findings[0]).toMatchObject({
      kind: 'allergy-class',
      severity: 'blocking',
      allergenCode: 'PENICILLINE',
      matchedClass: 'penicillin',
    })
  })

  /**
   * Pins that SULFAMIDES matches sulfadoxine-pyrimethamine through the sulfonamide family: taking
   * SP out of that family must turn this test red.
   */
  it('BLOCKS sulfadoxine-pyrimethamine (malaria IPT) for a sulfonamide-allergic patient, BY CLASS', () => {
    const findings = checkPrescriptionSafety([line('SP')], [allergy('SULFAMIDES')])
    // Pinning `matchedClass` matters: asserting only "something blocked" would still pass with SP
    // out of the family, because the INN path also catches "sulfadoxine".
    expect(findings).toEqual([
      expect.objectContaining({
        kind: 'allergy-class',
        severity: 'blocking',
        allergenCode: 'SULFAMIDES',
        matchedClass: 'sulfonamide',
      }),
    ])
  })

  it('does NOT block a molecule outside the recorded class — paracetamol is not a penicillin', () => {
    expect(checkPrescriptionSafety([line('PARA-500')], [allergy('PENICILLINE')])).toEqual([])
  })

  it('a record naming one molecule is a direct finding, with no family named', () => {
    const [finding] = checkPrescriptionSafety([line('AMOX-500')], [allergy('AMOXICILLINE')])
    expect(finding.kind).toBe('allergy-direct')
    expect(finding.matchedClass).toBeUndefined()
  })

  it('still names the molecule of a catalogue line whose label was retyped as a brand', () => {
    const branded = line('AMOX-500', { label: 'Clamoxyl 500', dci: undefined })
    expect(checkPrescriptionSafety([branded], [allergy('AMOXICILLINE')])).toEqual([
      expect.objectContaining({ kind: 'allergy-direct', severity: 'blocking' }),
    ])
  })

  it('a narrow record is not widened: allergy to AMOXICILLIN alone does not block every penicillin', () => {
    // Ampicillin is a penicillin but not amoxicillin. Widening AMOXICILLINE to the penicillin
    // family would rewrite what the clinician recorded — this test locks that decision down.
    const ampicillinLine = { label: 'Ampicilline 1 g', code: undefined, dosage: '1/j' } as MedicationLine
    expect(checkPrescriptionSafety([ampicillinLine], [allergy('AMOXICILLINE')])).toEqual([
      // no allergy finding — only the honest "I could not check this by class"
      expect.objectContaining({ kind: 'unverifiable' }),
    ])
  })

  it('ignores non-medication allergies — a peanut allergy blocks no prescription', () => {
    const peanut = { ...allergy('ARACHIDE'), category: 'food' } as AllergyIntolerance
    expect(checkPrescriptionSafety([line('AMOX-500')], [peanut])).toEqual([])
  })

  it('ignores an allergy the caller did not consider active (filtering is the caller job)', () => {
    // Passing an empty list must yield nothing, whatever the lines are.
    expect(checkPrescriptionSafety([line('AMOX-500'), line('SP')], [])).toEqual([])
  })
})

describe('unverifiable — the finding that refuses to stay silent', () => {
  it('flags a free-text line when the patient HAS medication allergies', () => {
    const findings = checkPrescriptionSafety([freeLine('Sirop du marché')], [allergy('PENICILLINE')])
    expect(findings).toEqual([
      expect.objectContaining({ kind: 'unverifiable', severity: 'warning', lineIndex: 0 }),
    ])
  })

  it('stays QUIET when the patient has no medication allergy — an alert nobody can act on is noise', () => {
    expect(checkPrescriptionSafety([freeLine('Sirop du marché')], [])).toEqual([])
  })

  it('flags a CATALOG line placed in no family list — the class could not be checked', () => {
    // METRO-500 carries no `classes`. The family check is therefore impossible, and knowing the
    // INN does not replace it: a textual comparison cannot see family membership. The system must
    // SAY it cannot verify rather than keep quiet.
    const findings = checkPrescriptionSafety([line('METRO-500')], [allergy('SULFAMIDES')])
    expect(findings).toEqual([expect.objectContaining({ kind: 'unverifiable', severity: 'warning' })])
  })

  it('does not go silent on a FREE-TEXT allergen the catalog does not contain', () => {
    // A substance outside the medication catalog (quinine, a local brand) has no path but `AUTRE` +
    // a label, landing as `category: 'other'`. That must still count as an unverifiable allergy —
    // filtering on `category === 'medication'` alone would silently clear the whole prescription.
    const freeTextAllergy = {
      allergenCode: 'AUTRE',
      allergenLabel: 'Quinine',
      category: 'other',
      clinicalStatus: 'active',
    } as AllergyIntolerance
    const quinine: MedicationLine = { label: 'Quinine 500 mg', dosage: '1 cp x3/j' }
    expect(checkPrescriptionSafety([quinine], [freeTextAllergy])).toEqual([
      expect.objectContaining({ kind: 'unverifiable', severity: 'warning' }),
    ])
    // And a perfectly coded line is not cleared either: a known family proves nothing against an
    // allergen the engine cannot read.
    expect(checkPrescriptionSafety([line('AMOX-500')], [freeTextAllergy])).toEqual([
      expect.objectContaining({ kind: 'unverifiable' }),
    ])
  })

  it('does not go silent on an allergen code this build does not know (content-pack skew)', () => {
    // Sites do not all run the same signed content pack. An allergen added on a newer pack can
    // arrive by replication with `category: 'medication'` and a code `getAllergen` cannot resolve,
    // so there is nothing to match on.
    const fromNewerPack = {
      allergenCode: 'QUININE',
      allergenLabel: 'Quinine',
      category: 'medication',
      clinicalStatus: 'active',
    } as AllergyIntolerance
    expect(checkPrescriptionSafety([line('AMOX-500')], [fromNewerPack])).toEqual([
      expect.objectContaining({ kind: 'unverifiable' }),
    ])
  })

  it('a food allergy recorded as free text does NOT make every line unverifiable', () => {
    // The counterweight: `AUTRE` counts as opaque only while the form cannot say what it is. An
    // allergen explicitly recorded as food is not a drug question, and warning on it would teach
    // the prescriber to dismiss the warning that matters.
    const peanutish = {
      allergenCode: 'AUTRE',
      allergenLabel: 'Arachide de brousse',
      category: 'food',
      clinicalStatus: 'active',
    } as AllergyIntolerance
    expect(checkPrescriptionSafety([line('AMOX-500')], [peanutish])).toEqual([])
  })

  it('a free-text line whose INN IS recognisable still gets checked, and blocks', () => {
    // No catalog code, so no family list — the INN path must still catch it.
    const findings = checkPrescriptionSafety(
      [freeLine('Amoxicilline 500 mg boîte de 12')],
      [allergy('AMOXICILLINE')],
    )
    expect(findings).toEqual([expect.objectContaining({ kind: 'allergy-direct', severity: 'blocking' })])
  })
})

describe('dose — the structured posology the prescriber entered', () => {
  const adult = { ageYears: 30, weightKg: 70 }

  it('counts what is taken, not the course total rounded up to whole boxes', () => {
    // 1 × 500 mg three times a day = 1500 mg/day. Read by the total, the 18 tablets dispensed for 2
    // days are 4500 mg/day, over the ceiling, and would block; the posology says otherwise and wins.
    const dosed = line('PARA-500', {
      quantity: 18,
      durationDays: 2,
      dose: { amount: 1, unit: 'unit', timesPerDay: 3 },
    })
    expect(checkPrescriptionSafety([dosed], [], adult)).toEqual([])
    const byTotal = line('PARA-500', { quantity: 18, durationDays: 2 })
    expect(checkPrescriptionSafety([byTotal], [], adult)).toEqual([
      expect.objectContaining({ kind: 'dose-high', computedMgPerDay: 4500 }),
    ])
  })

  it('blocks a posology above the adult ceiling even when the course total looks fine', () => {
    const dosed = line('PARA-500', {
      quantity: 8,
      durationDays: 2,
      dose: { amount: 2, unit: 'unit', timesPerDay: 5 },
    })
    expect(checkPrescriptionSafety([dosed], [], adult)).toEqual([
      expect.objectContaining({ kind: 'dose-high', severity: 'blocking', computedMgPerDay: 5000 }),
    ])
  })

  it('reads a dose written in milligrams as milligrams', () => {
    const dosed = line('PARA-500', { dose: { amount: 1500, unit: 'mg', timesPerDay: 3 } })
    expect(checkPrescriptionSafety([dosed], [], adult)).toEqual([
      expect.objectContaining({ kind: 'dose-high', computedMgPerDay: 4500 }),
    ])
  })

  it('holds the worst day of an as-needed line: its most takes a day', () => {
    const prn = line('PARA-500', {
      asNeeded: true,
      asNeededReason: 'si fièvre',
      dose: { amount: 2, unit: 'unit', timesPerDay: 5 },
    })
    expect(checkPrescriptionSafety([prn], [], adult)).toEqual([
      expect.objectContaining({ kind: 'dose-high', computedMgPerDay: 5000 }),
    ])
  })

  it('says a dose in millilitres cannot be counted, rather than fall back on the total', () => {
    const dosed = line('PARA-500', {
      quantity: 6,
      durationDays: 2,
      dose: { amount: 5, unit: 'mL', timesPerDay: 3 },
    })
    expect(checkPrescriptionSafety([dosed], [], adult)).toEqual([
      expect.objectContaining({ kind: 'dose-unverifiable', severity: 'warning' }),
    ])
  })

  it('counts a weighed child by the structured dose against the mg/kg window', () => {
    // 15 kg child, 1 × 500 mg four times a day = 2000 mg/day = 133 mg/kg/day > 60.
    const dosed = line('PARA-500', { dose: { amount: 1, unit: 'unit', timesPerDay: 4 } })
    expect(checkPrescriptionSafety([dosed], [], { ageYears: 4, weightKg: 15 })).toEqual([
      expect.objectContaining({ kind: 'dose-high', severity: 'blocking' }),
    ])
  })
})

describe('dose / weight / age — the paediatric barrier (issue #63)', () => {
  it('BLOCKS a paediatric overdose by mg/kg: amoxicillin 1500 mg/day for a 10 kg child', () => {
    // 3 caps × 500 mg = 1500 mg/day; 1500 / 10 kg = 150 mg/kg/day, above the 90 mg/kg/day ceiling.
    const findings = checkPrescriptionSafety([line('AMOX-500', { quantity: 3, durationDays: 1 })], [], {
      ageYears: 2,
      weightKg: 10,
    })
    expect(findings).toEqual([
      expect.objectContaining({
        kind: 'dose-high',
        severity: 'blocking',
        lineIndex: 0,
        computedMgPerKgPerDay: 150,
        limitMgPerKgPerDay: 90,
      }),
    ])
    expect(hasBlockingFinding(findings)).toBe(true)
  })

  it('BLOCKS on the adult ceiling even when the mg/kg window is respected', () => {
    // Paracetamol 4500 mg/day for an 80 kg adult: 56.25 mg/kg/day (≤ 60) but 4500 > 4000 mg/day.
    const findings = checkPrescriptionSafety([line('PARA-500', { quantity: 9, durationDays: 1 })], [], {
      ageYears: 30,
      weightKg: 80,
    })
    expect(findings).toEqual([
      expect.objectContaining({
        kind: 'dose-high',
        severity: 'blocking',
        computedMgPerDay: 4500,
        limitAdultMgPerDay: 4000,
      }),
    ])
  })

  it('does NOT block a standard adult dose that exceeds the PAEDIATRIC mg/kg window', () => {
    // Paracetamol 4 g/day (8 × 500 mg) for a 58 kg adult = 69 mg/kg/day, above the paediatric 60
    // ceiling — but 4 g IS the recommended adult maximum (= the ceiling, not over it). The per-kg
    // window is paediatric and must not oppose an adult on a recommended dose.
    expect(
      checkPrescriptionSafety([line('PARA-500', { quantity: 8, durationDays: 1 })], [], {
        ageYears: 30,
        weightKg: 58,
      }),
    ).toEqual([])
  })

  it('STILL blocks the same mg/kg overshoot for an UNDER-weight patient (per-kg still governs)', () => {
    // Same 69 mg/kg framing, but a 40 kg patient (< the adult-dosing weight): the paediatric window is
    // the correct, stricter check — 40 × 60 = 2400 mg/day is their ceiling, and 3200 mg/day exceeds it.
    const findings = checkPrescriptionSafety(
      [line('PARA-500', { quantity: 6.4, durationDays: 1 })],
      [],
      { ageYears: 14, weightKg: 40 },
    )
    expect(findings).toEqual([
      expect.objectContaining({
        kind: 'dose-high',
        severity: 'blocking',
        limitMgPerKgPerDay: 60,
      }),
    ])
    expect(hasBlockingFinding(findings)).toBe(true)
  })

  it('an adult over the ABSOLUTE ceiling is still blocked — the ceiling governs everyone', () => {
    // 55 kg adult (≥ the adult-dosing weight, so the per-kg window is off) on 4.5 g/day: the paediatric
    // window would have blocked it too, but the point is the ABSOLUTE ceiling still does (4500 > 4000).
    const findings = checkPrescriptionSafety([line('PARA-500', { quantity: 9, durationDays: 1 })], [], {
      ageYears: 40,
      weightKg: 55,
    })
    expect(findings).toEqual([
      expect.objectContaining({
        kind: 'dose-high',
        severity: 'blocking',
        computedMgPerDay: 4500,
        limitAdultMgPerDay: 4000,
      }),
    ])
  })

  it('WARNS, does not block, on a sub-therapeutic dose', () => {
    // Amoxicillin 250 mg/day for a 20 kg child = 12.5 mg/kg/day, below the 20 mg/kg/day floor.
    const findings = checkPrescriptionSafety([line('AMOX-500', { quantity: 1, durationDays: 2 })], [], {
      ageYears: 5,
      weightKg: 20,
    })
    expect(findings).toEqual([
      expect.objectContaining({
        kind: 'dose-low',
        severity: 'warning',
        computedMgPerKgPerDay: 12.5,
        limitMgPerKgPerDay: 20,
      }),
    ])
    expect(hasBlockingFinding(findings)).toBe(false)
  })

  it('BLOCKS below the hard age floor, whatever the dose: aspirin to a 10-year-old', () => {
    // The floor is checked from the AGE alone — a perfectly reasonable milligram figure does not clear
    // it. Aspirin under 16 is Reye's syndrome, the canonical paediatric contraindication.
    const findings = checkPrescriptionSafety([line('ASA-500', { quantity: 1, durationDays: 1 })], [], {
      ageYears: 10,
      weightKg: 30,
    })
    expect(findings).toEqual([
      expect.objectContaining({ kind: 'dose-below-min-age', severity: 'blocking', minAgeYears: 16 }),
    ])
  })

  it('accepts a correct paediatric dose without a peep', () => {
    // Paracetamol 1500 mg/day for a 30 kg child = 50 mg/kg/day, inside [40, 60], under the ceiling.
    expect(
      checkPrescriptionSafety([line('PARA-500', { quantity: 6, durationDays: 2 })], [], {
        ageYears: 8,
        weightKg: 30,
      }),
    ).toEqual([])
  })

  it('says dose-unverifiable when the weight is unknown — never a silent pass', () => {
    // Amoxicillin 1500 mg/day, no weight on file: under the 3 g/day ceiling, so the ceiling clears it,
    // but the mg/kg check simply cannot run. The barrier SAYS so instead of reporting a clean bill.
    const findings = checkPrescriptionSafety([line('AMOX-500', { quantity: 3, durationDays: 1 })], [], {
      ageYears: 4,
    })
    expect(findings).toEqual([
      expect.objectContaining({ kind: 'dose-unverifiable', severity: 'warning' }),
    ])
  })

  it('says dose-unverifiable when no quantity/duration lets a daily dose be computed', () => {
    const findings = checkPrescriptionSafety([line('PARA-500')], [], { ageYears: 3, weightKg: 15 })
    expect(findings).toEqual([
      expect.objectContaining({ kind: 'dose-unverifiable', severity: 'warning' }),
    ])
  })

  it('the adult ceiling still catches an excessive total for an UNWEIGHED patient', () => {
    // Paracetamol 6000 mg/day, no weight: mg/kg is impossible, but 6000 > 4000 is caught regardless.
    const findings = checkPrescriptionSafety([line('PARA-500', { quantity: 12, durationDays: 1 })], [], {
      ageYears: 40,
    })
    expect(findings).toEqual([
      expect.objectContaining({
        kind: 'dose-high',
        severity: 'blocking',
        computedMgPerDay: 6000,
        limitAdultMgPerDay: 4000,
      }),
    ])
  })

  it('does not dose-check a drug with no reference bounds, however complete the context', () => {
    // METRO-500 has no posology entry AND no sibling form that carries one; a full patient context
    // must not manufacture a finding, or every unbounded drug becomes noise.
    expect(
      checkPrescriptionSafety([line('METRO-500', { quantity: 6, durationDays: 1 })], [], {
        ageYears: 5,
        weightKg: 15,
      }),
    ).toEqual([])
  })

  it('a paediatric SYRUP is not silently un-checked when the same molecule’s tablet IS dose-checked', () => {
    // AMOX-SUSP carries no posology (a syrup's "one unit" has no single mg figure), but plain
    // amoxicillin IS dose-checked (AMOX-500, same J01CA04). Silence on the very formulation children
    // receive would read as "dose checked, safe" — so the barrier says it cannot verify instead.
    const findings = checkPrescriptionSafety([line('AMOX-SUSP', { quantity: 1, durationDays: 5 })], [], {
      ageYears: 3,
      weightKg: 14,
    })
    expect(findings).toEqual([
      expect.objectContaining({ kind: 'dose-unverifiable', severity: 'warning' }),
    ])
    expect(hasBlockingFinding(findings)).toBe(false)
  })

  it('does NO dose checking at all when no patient context is passed (pre-#63 callers unchanged)', () => {
    // The third argument is what turns dose checking on. Omit it — as callers did — and even a
    // wild quantity yields nothing, so the allergy-only contract is untouched.
    expect(checkPrescriptionSafety([line('AMOX-500', { quantity: 99, durationDays: 1 })], [])).toEqual(
      [],
    )
  })
})

describe('pregnancy contraindications by trimester (issue #64)', () => {
  /** Ongoing pregnancy at a given completed-weeks gestation (undefined = dates unknown). */
  const preg = (gestationalAgeWeeks?: number) => ({ pregnancy: { gestationalAgeWeeks } })

  /**
   * Sulfadoxine-pyrimethamine IS the recommended IPTp — blocking it would deny the commonest ANC
   * prescription in this context. It carries no rule and `P01B` appears in no table; add one
   * carelessly and this test goes red.
   */
  it('NEVER opposes sulfadoxine-pyrimethamine (IPTp) — a recommended pregnancy prescription', () => {
    expect(checkPrescriptionSafety([line('SP')], [], preg(12))).toEqual([])
    expect(checkPrescriptionSafety([line('SP')], [], preg(20))).toEqual([])
    expect(checkPrescriptionSafety([line('SP')], [], preg(34))).toEqual([])
  })

  it('BLOCKS an NSAID in the THIRD trimester — an absolute contraindication', () => {
    // Ibuprofen dosed WITHIN its window (26.7 mg/kg/day for 60 kg) so no dose finding masks the point:
    // a correctly-dosed drug is still stopped by the pregnancy rule alone.
    const findings = checkPrescriptionSafety([line('IBUP-400', { quantity: 4, durationDays: 1 })], [], {
      ...preg(30),
      ageYears: 28,
      weightKg: 60,
    })
    expect(findings).toEqual([
      expect.objectContaining({
        kind: 'pregnancy-contraindicated',
        severity: 'blocking',
        pregnancyClassLabel: 'AINS',
        pregnancyTrimesters: [3],
      }),
    ])
    expect(hasBlockingFinding(findings)).toBe(true)
  })

  it('does NOT oppose that same NSAID in the FIRST trimester — the rule is trimester-scoped', () => {
    expect(
      checkPrescriptionSafety([line('IBUP-400', { quantity: 4, durationDays: 1 })], [], {
        ...preg(10),
        ageYears: 28,
        weightKg: 60,
      }),
    ).toEqual([])
  })

  it('WARNS on a fluoroquinolone throughout pregnancy, even with the gestational age unknown', () => {
    // The rule covers all three trimesters, so it fires on the pregnancy alone — no LMP needed.
    const findings = checkPrescriptionSafety([line('CIPRO-500')], [], preg())
    expect(findings).toEqual([
      expect.objectContaining({
        kind: 'pregnancy-contraindicated',
        severity: 'warning',
        pregnancyClassLabel: 'Fluoroquinolone',
      }),
    ])
  })

  it('WARNS on deworming in the first trimester (WHO defers it), a relative caution', () => {
    const findings = checkPrescriptionSafety([line('ALBEND-400')], [], preg(8))
    expect(findings).toEqual([
      expect.objectContaining({ kind: 'pregnancy-contraindicated', severity: 'warning' }),
    ])
  })

  it('says pregnancy-unverifiable for a trimester-scoped rule when the gestational age is unknown', () => {
    // Deworming is a first-trimester caution; with no LMP the trimester cannot be established, so the
    // engine reports it cannot verify rather than assume the pregnancy is far enough along to be safe.
    const findings = checkPrescriptionSafety([line('ALBEND-400')], [], preg())
    expect(findings).toEqual([
      expect.objectContaining({ kind: 'pregnancy-unverifiable', severity: 'warning' }),
    ])
  })

  it('says nothing for a patient who is not pregnant', () => {
    expect(
      checkPrescriptionSafety([line('IBUP-400', { quantity: 4, durationDays: 1 })], [], {
        ageYears: 28,
        weightKg: 60,
      }),
    ).toEqual([])
  })

  it('does not flag a free-text line during pregnancy — no family, and blanket noise is not safety', () => {
    expect(checkPrescriptionSafety([freeLine('Sirop du marché')], [], preg(30))).toEqual([])
  })
})

describe('duplicate active ingredient — accidental overdose, no external data needed', () => {
  it('catches the same molecule prescribed twice under two catalog entries', () => {
    // PARA-500 and PARA-SIROP are two forms of paracetamol: one INN.
    const findings = checkPrescriptionSafety([line('PARA-500'), line('PARA-SIROP')], [])
    expect(findings).toEqual([
      expect.objectContaining({ kind: 'duplicate-ingredient', severity: 'warning', lineIndex: 1 }),
    ])
  })

  it('catches a typed line that names the molecule of a catalogue line', () => {
    const typed: MedicationLine = { label: 'Doliprane 1 g', dci: 'Paracétamol', dosage: '1 cp x3/j' }
    expect(checkPrescriptionSafety([line('PARA-500'), typed], [])).toEqual([
      expect.objectContaining({ kind: 'duplicate-ingredient', lineIndex: 1 }),
    ])
  })

  it('does not call a fixed combination a duplicate of one of its molecules', () => {
    expect(checkPrescriptionSafety([line('PARA-500'), line('PARA-COD')], [])).toEqual([])
  })

  it('does not cry duplicate on two genuinely different molecules', () => {
    expect(checkPrescriptionSafety([line('PARA-500'), line('AMOX-500')], [])).toEqual([])
  })

  it('works with no allergy data at all — this check never depended on the patient file', () => {
    expect(hasBlockingFinding(checkPrescriptionSafety([line('PARA-500'), line('PARA-SIROP')], []))).toBe(
      false,
    )
  })

  it('flags a draft line that repeats an already-active treatment (other prescription)', () => {
    const findings = checkPrescriptionSafety([line('PARA-SIROP')], [], undefined, {
      ongoingLines: [line('PARA-500')],
    })
    expect(findings).toEqual([
      expect.objectContaining({
        kind: 'duplicate-ingredient',
        againstOngoingTreatment: true,
        ongoingTreatmentLabel: expect.any(String),
        lineIndex: 0,
      }),
    ])
  })
})

describe('drug interactions — the curated subset (issue #62)', () => {
  it('WARNS on an NSAID + analgesic salicylate, naming both lines', () => {
    // Ibuprofen (M01A) + aspirin (N02BA): additive bleeding/renal risk. Anchored on the later line,
    // pointing back at the earlier one so the screen can highlight both rows.
    const findings = checkPrescriptionSafety([line('IBUP-400'), line('ASA-500')], [])
    expect(findings).toEqual([
      expect.objectContaining({
        kind: 'interaction',
        severity: 'warning',
        lineIndex: 1,
        interactionWithLineIndex: 0,
        interactionLabel: expect.stringContaining('AINS'),
      }),
    ])
  })

  it('is symmetric — swapping the two lines does not change the finding', () => {
    expect(checkPrescriptionSafety([line('ASA-500'), line('IBUP-400')], [])).toEqual([
      expect.objectContaining({
        kind: 'interaction',
        severity: 'warning',
        lineIndex: 1,
        interactionWithLineIndex: 0,
      }),
    ])
  })

  it('WARNS on a fluoroquinolone + NSAID (seizure threshold)', () => {
    expect(checkPrescriptionSafety([line('CIPRO-500'), line('IBUP-400')], [])).toEqual([
      expect.objectContaining({
        kind: 'interaction',
        severity: 'warning',
        interactionLabel: expect.stringContaining('Fluoroquinolone'),
      }),
    ])
  })

  it('never blocks — a non-exhaustive subset must not imply « safe » by blocking', () => {
    expect(hasBlockingFinding(checkPrescriptionSafety([line('IBUP-400'), line('ASA-500')], []))).toBe(
      false,
    )
  })

  it('does not invent an interaction between two unrelated drugs', () => {
    expect(checkPrescriptionSafety([line('PARA-500'), line('AMOX-500')], [])).toEqual([])
  })

  it('WARNS when a draft line interacts with an already-active treatment', () => {
    const findings = checkPrescriptionSafety([line('ASA-500')], [], undefined, {
      ongoingLines: [line('IBUP-400')],
    })
    expect(findings).toEqual([
      expect.objectContaining({
        kind: 'interaction',
        againstOngoingTreatment: true,
        ongoingTreatmentLabel: expect.any(String),
        interactionLabel: expect.stringContaining('AINS'),
        lineIndex: 0,
      }),
    ])
  })

  it('ignores a free-text line — no family, no pair', () => {
    expect(checkPrescriptionSafety([freeLine('Sirop du marché'), line('IBUP-400')], [])).toEqual([])
  })

  it('honours an injected interaction catalogue (signed-pack expansion hook)', () => {
    const custom = [
      {
        code: 'TEST-PAIR',
        frLabel: 'Custom pair (test)',
        classesA: ['benzimidazole' as const],
        classesB: ['penicillin' as const],
        severity: 'warning' as const,
      },
    ]
    expect(
      checkPrescriptionSafety([line('ALBEND-400'), line('AMOX-500')], [], undefined, {
        interactions: custom,
      }),
    ).toEqual([
      expect.objectContaining({
        kind: 'interaction',
        interactionLabel: 'Custom pair (test)',
      }),
    ])
    // Empty injection disables the shipped pairs for that call.
    expect(
      checkPrescriptionSafety([line('IBUP-400'), line('ASA-500')], [], undefined, {
        interactions: [],
      }),
    ).toEqual([])
  })
})

describe('catalog integrity — the data the engine trusts', () => {
  it('every medication allergen carries at least one way to be matched', () => {
    const medication = ALLERGEN_CATALOG.filter((a) => a.category === 'medication')
    expect(medication.length).toBeGreaterThan(0)
    for (const a of medication) {
      expect(
        (a.classes?.length ?? 0) + (a.dciTokens?.length ?? 0),
        `allergen ${a.code} can never be matched against a prescription`,
      ).toBeGreaterThan(0)
    }
  })

  it('no NON-medication allergen names a drug family — one on a food allergy is a data error', () => {
    for (const a of ALLERGEN_CATALOG.filter((x) => x.category !== 'medication')) {
      expect(a.classes, `allergen ${a.code}`).toBeUndefined()
    }
  })

  it('every family a rule or a medicine names is a declared one', () => {
    const declared = new Set<string>(DRUG_CLASSES)
    const named = [
      ...ALLERGEN_CATALOG.flatMap((a) => a.classes ?? []),
      ...MEDICATION_CATALOG.flatMap((m) => m.classes ?? []),
      ...PREGNANCY_CONTRAINDICATIONS.flatMap((r) => r.classes),
      ...DRUG_INTERACTIONS.flatMap((r) => [...r.classesA, ...r.classesB]),
    ]
    expect(named.filter((c) => !declared.has(c))).toEqual([])
    // A family no rule names would be a tag that watches nothing.
    const ruled = new Set<string>([
      ...ALLERGEN_CATALOG.flatMap((a) => a.classes ?? []),
      ...PREGNANCY_CONTRAINDICATIONS.flatMap((r) => r.classes),
      ...DRUG_INTERACTIONS.flatMap((r) => [...r.classesA, ...r.classesB]),
    ])
    expect(DRUG_CLASSES.filter((c) => !ruled.has(c))).toEqual([])
  })

  it('every medication allergen is reachable by the formulary — the #72 invariant', () => {
    // Ampicillin, codeine and lidocaine each have a formulary drug reaching them, so the unreachable
    // set is EMPTY. Asserted against the PRODUCTION derivation over the shipped catalogs: this is the
    // SSOT the invariant rests on, and it goes red the day a catalog edit drops a covering drug or
    // adds an allergen nothing matches.
    expect(allergensWithNoFormularyMatch()).toEqual([])
  })

  it('the SAME derivation still names a medication allergen no drug can match (not vacuously green)', () => {
    // The discrimination oracle: proves the empty result above is coverage, not a function wired to
    // return nothing. It exercises the PRODUCTION function on a synthetic catalog — no second
    // implementation to drift, and the shipped catalogs stay untouched.
    const covered = {
      code: 'X',
      frLabel: '',
      category: 'medication',
      classes: ['penicillin'],
    } as AllergenDef
    const unreachable = {
      code: 'FICTIF',
      frLabel: '',
      category: 'medication',
      classes: ['opioid'],
    } as AllergenDef
    const alsoUnreachable = {
      code: 'AUTRE',
      frLabel: '',
      category: 'medication',
      classes: ['opioid'],
    } as AllergenDef
    const food = { code: 'PEANUT', frLabel: '', category: 'food' } as AllergenDef
    const catalog = [
      { code: 'D', dci: 'Amoxicilline', form: 'capsule', classes: ['penicillin'], category: '' },
    ] as MedicationCatalogItem[]
    // `covered` matches amoxicillin (a penicillin), `food` is not a drug; unmatched codes come back sorted.
    expect(
      medicationAllergensWithoutFormularyMatch([covered, unreachable, alsoUnreachable, food], catalog),
    ).toEqual(['AUTRE', 'FICTIF'])
  })

  it('the barrier now ACTUALLY fires for the three allergens #72 made reachable', () => {
    // Proves the formulary coverage matters behaviourally: prescribing each of these drugs to a
    // patient allergic to it blocks, not just clears the empty-list check above.
    expect(checkPrescriptionSafety([line('AMPI-INJ')], [allergy('AMPICILLINE')])).toEqual([
      expect.objectContaining({
        kind: 'allergy-direct',
        severity: 'blocking',
        allergenCode: 'AMPICILLINE',
      }),
    ])
    expect(checkPrescriptionSafety([line('PARA-COD')], [allergy('CODEINE')])).toEqual([
      expect.objectContaining({
        kind: 'allergy-class',
        severity: 'blocking',
        allergenCode: 'CODEINE',
        matchedClass: 'opioid',
      }),
    ])
    expect(checkPrescriptionSafety([line('LIDO-INJ')], [allergy('LIDOCAINE')])).toEqual([
      expect.objectContaining({
        kind: 'allergy-class',
        severity: 'blocking',
        allergenCode: 'LIDOCAINE',
        matchedClass: 'amide-local-anaesthetic',
      }),
    ])
  })

  it('every interaction pair is reachable by the formulary — the invariant', () => {
    // A pair whose class no drug stocks reads like a protection while watching nothing. Both classes
    // of both shipped pairs are in the formulary, so the unreachable set is empty.
    expect(interactionsUnreachableInFormulary()).toEqual([])
  })

  it('the SAME derivation flags an interaction pair a formulary cannot reach (not vacuously green)', () => {
    const reachable = {
      code: 'OK',
      frLabel: '',
      classesA: ['penicillin'],
      classesB: ['nsaid'],
      severity: 'warning',
    } as DrugInteractionDef
    const unreachable = {
      code: 'FICTIF',
      frLabel: '',
      classesA: ['penicillin'],
      classesB: ['opioid'],
      severity: 'warning',
    } as DrugInteractionDef
    const alsoUnreachable = {
      code: 'AUTRE',
      frLabel: '',
      classesA: ['penicillin'],
      classesB: ['opioid'],
      severity: 'warning',
    } as DrugInteractionDef
    const catalog = [
      { code: 'A', dci: 'Amoxicilline', form: 'capsule', classes: ['penicillin'], category: '' },
      { code: 'B', dci: 'Ibuprofène', form: 'tablet', classes: ['nsaid'], category: '' },
    ] as MedicationCatalogItem[]
    // `reachable` has both families stocked; unmatched pairs come back sorted.
    expect(
      interactionPairsWithoutFormularyCoverage([reachable, unreachable, alsoUnreachable], catalog),
    ).toEqual(['AUTRE', 'FICTIF'])
  })
})
