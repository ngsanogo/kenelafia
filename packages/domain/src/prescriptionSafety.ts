import { stripDiacritics } from '@kenelafia/core/phonetics'
import { ALLERGEN_CATALOG, getAllergen, type AllergenDef } from './reference/allergyCatalog'
import { getPosology, ADULT_DOSING_MIN_WEIGHT_KG, type PosologyDef } from './reference/posologyCatalog'
import {
  PREGNANCY_CONTRAINDICATIONS,
  trimesterOfWeeks,
  type Trimester,
} from './reference/pregnancyContraindications'
import { DRUG_INTERACTIONS, type DrugInteractionDef } from './reference/drugInteractions'
import { inAnyClass, type DrugClass } from './reference/drugClasses'
import { MEDICATION_CATALOG, getMedication, type MedicationCatalogItem } from './prescriptionCatalog'
import type { AllergyIntolerance, MedicationLine } from './entities'

/**
 * Prescription safety checks — the barrier that `prescription.ts` documented the absence of.
 *
 * ⛔⛔ §7 STOP POINT (MEDICAL LOGIC). This module is the ENGINE. The clinical assertions it evaluates
 * are DATA, and they live in the signed content pack (`clinical/allergyCatalog.ts` →
 * `clinical/registry.ts`). The split is deliberate: an engine is reviewed by an engineer, an
 * assertion ("allergic to sulfonamides contraindicates sulfadoxine-pyrimethamine") is signed by a
 * clinician. Nothing here is validated until that signature exists.
 *
 * PURE by construction — no I/O, no database, no clock, no network. It takes the lines being
 * prescribed and the patient's active allergies, and returns findings. This is what makes it usable
 * offline, which is not a nice-to-have: the check must hold on a workstation that has been off the
 * network for a week.
 *
 * It also checks dose against weight and age, pregnancy contraindications by family and
 * trimester (both when a patient context is supplied), and a CURATED SUBSET of drug–drug
 * interactions between the lines of one prescription — and, when the caller passes them, against
 * lines still active on the patient's other prescriptions. Every clinical assertion is DATA in the
 * signed pack (`clinical/posologyCatalog.ts`,
 * `clinical/pregnancyContraindications.ts`, `clinical/drugInteractions.ts`); the arithmetic and the
 * matching are code here. The daily dose is the line's structured dose when the prescriber entered
 * one (amount × takes a day), else it is derived from `quantity` (course total) and `durationDays` —
 * `quantity / durationDays` units per day, times the reference `mgPerUnit` — which is why a line with
 * none of these yields `dose-unverifiable` rather than a silent pass; likewise a
 * trimester-scoped contraindication on a pregnancy with no computable gestational age yields
 * `pregnancy-unverifiable`.
 *
 * The interaction subset is DELIBERATELY non-exhaustive (a licensed base is ruled out),
 * so its findings WARN and never block: a short list must not imply « safe » by staying silent.
 */

/** How sure we are that the finding names a real conflict — drives whether it blocks or informs. */
export type SafetyFindingKind =
  /** The prescribed molecule IS the recorded allergen (INN match). */
  | 'allergy-direct'
  /** The prescribed molecule belongs to a family the patient is recorded as allergic to. */
  | 'allergy-class'
  /** Two lines of the SAME prescription carry the same active ingredient. */
  | 'duplicate-ingredient'
  /**
   * The line could not be checked at all. NOT a clean bill of health — the opposite. Raised when the
   * patient has medication allergies on file and the line's medicine is placed in no family list
   * (free-text line, or a catalog entry without `classes`) and no INN token matched it.
   */
  | 'unverifiable'
  /** Computed daily dose is ABOVE the mg/kg window or the adult ceiling — a possible overdose. */
  | 'dose-high'
  /** Computed daily dose is BELOW the mg/kg window — possibly sub-therapeutic. */
  | 'dose-low'
  /** The patient is younger than the drug's hard age floor (e.g. aspirin under 16). */
  | 'dose-below-min-age'
  /**
   * A dose-critical molecule could not be dose-checked: bounds exist but no weight on file, no
   * `quantity`/`durationDays` to derive a daily dose from, OR the prescribed FORM has no bounds (a
   * syrup) while the same molecule is dose-checked in another form (its tablet). Fail-closed, like
   * `unverifiable` — silence would read as a clean bill of health.
   */
  | 'dose-unverifiable'
  /** The drug is contraindicated in the patient's ongoing pregnancy (for the relevant trimester). */
  | 'pregnancy-contraindicated'
  /**
   * A trimester-scoped pregnancy contraindication could not be evaluated because the gestational age
   * is unknown (no LMP on the ongoing pregnancy). Fail-closed, like the other `*-unverifiable`.
   */
  | 'pregnancy-unverifiable'
  /** Two lines of the SAME prescription form a known dangerous combination (curated subset). */
  | 'interaction'

export type SafetySeverity = 'blocking' | 'warning'

export interface SafetyFinding {
  kind: SafetyFindingKind
  severity: SafetySeverity
  /** Index into the `lines` array passed in — lets the screen point at the offending row. */
  lineIndex: number
  /** Prescribed label, as entered. */
  lineLabel: string
  /** Allergen code involved, when the finding comes from an allergy. */
  allergenCode?: string
  /** Allergen label as recorded on the patient (may be free text for `AUTRE`). */
  allergenLabel?: string
  /** The family that matched, for a class finding — so the clinician can judge the reasoning. */
  matchedClass?: DrugClass
  /** Computed daily dose in mg/kg/day (dose-high/dose-low), rounded for display. */
  computedMgPerKgPerDay?: number
  /** The mg/kg/day bound that was breached (max for dose-high, min for dose-low). */
  limitMgPerKgPerDay?: number
  /** Computed daily dose in mg/day, when the breach is the weight-independent adult ceiling. */
  computedMgPerDay?: number
  /** The adult ceiling in mg/day that was breached. */
  limitAdultMgPerDay?: number
  /** The drug's hard age floor in completed years (dose-below-min-age). */
  minAgeYears?: number
  /** Clinical class contraindicated in pregnancy (e.g. "AINS"), for the message. */
  pregnancyClassLabel?: string
  /** Trimesters the pregnancy contraindication applies to — so the screen can phrase the scope. */
  pregnancyTrimesters?: readonly Trimester[]
  /** The OTHER line involved in an interaction — index into `lines`, to point at both rows. */
  interactionWithLineIndex?: number
  /** Label of the other line involved in an interaction, so the message names both drugs. */
  interactionWithLabel?: string
  /** Clinical description of the interaction risk (from the signed table). */
  interactionLabel?: string
  /**
   * True when the conflict is with a line already active on another prescription for this patient,
   * not with another line of this draft. The screen phrases the finding accordingly.
   */
  againstOngoingTreatment?: boolean
  /** Label of that already-active treatment line, when `againstOngoingTreatment` is set. */
  ongoingTreatmentLabel?: string
}

/**
 * The patient facts the safety barrier needs. Passing this object TURNS ON the dose and pregnancy
 * checks; omitting it entirely leaves the barrier at allergy checks only, so existing callers keep
 * working unchanged.
 *
 * An absent FIELD is not the same as an absent context: `weightKg` absent yields `dose-unverifiable`
 * (there was a patient to weigh), while no context at all yields no dose finding. Likewise `pregnancy`
 * present with no `gestationalAgeWeeks` means "pregnant, dates unknown" → trimester-scoped rules go
 * `pregnancy-unverifiable`; `pregnancy` absent means "not pregnant (or unknown)" → no pregnancy finding.
 */
export interface PatientSafetyContext {
  /** Age in completed years, for the hard age floor. Absent → the age floor is not evaluated. */
  ageYears?: number
  /** Last known weight in kilograms. Absent → mg/kg cannot be computed → `dose-unverifiable`. */
  weightKg?: number
  /**
   * The patient's ONGOING pregnancy, if any. Presence (not a boolean) is what marks pregnancy — it
   * mirrors `getCurrentPregnancy` returning a record or `undefined`. `gestationalAgeWeeks` is the
   * completed weeks of gestation, absent when the pregnancy carries no LMP to compute it from.
   */
  pregnancy?: { gestationalAgeWeeks?: number }
}

const norm = (s: string): string => stripDiacritics(s).toLowerCase().trim()

/** Rounds a dose to one decimal for display — the finding carries numbers a clinician reads. */
const round1 = (n: number): number => Math.round(n * 10) / 10

/**
 * Families of a prescribed line's medicine. The line itself carries none (`MedicationLine` has
 * `code` and `dci`), so they are resolved through the catalog. A free-text line has no code and
 * therefore no family list — which is precisely the `unverifiable` path, not a pass.
 */
function lineClasses(line: MedicationLine): readonly DrugClass[] | undefined {
  return line.code ? getMedication(line.code)?.classes : undefined
}

/**
 * Searchable text of a line, for the INN path. The catalogue's INN is part of it: a catalogued
 * line whose label was retyped as a brand name is still the molecule its code names.
 */
function lineText(line: MedicationLine): string {
  const catalogDci = line.code ? getMedication(line.code)?.dci : undefined
  return norm([catalogDci, line.dci, line.label].filter(Boolean).join(' '))
}

/**
 * Active ingredient key used to spot the same molecule prescribed twice: the normalised INN, the
 * catalogue's when the line has a code (two forms of amoxicillin share one). A line with neither
 * has no identity and cannot be proven to duplicate another.
 */
function ingredientKey(line: MedicationLine): string | undefined {
  const catalogDci = line.code ? getMedication(line.code)?.dci : undefined
  return norm(catalogDci ?? line.dci ?? '') || undefined
}

function allergyFindings(
  line: MedicationLine,
  lineIndex: number,
  allergies: readonly AllergyIntolerance[],
): SafetyFinding[] {
  const classes = lineClasses(line)
  const text = lineText(line)
  const out: SafetyFinding[] = []

  for (const allergy of allergies) {
    const def = getAllergen(allergy.allergenCode)
    const base = {
      lineIndex,
      lineLabel: line.label,
      allergenCode: allergy.allergenCode,
      allergenLabel: allergy.allergenLabel,
    }

    const matched = classes && def?.classes?.find((c) => classes.includes(c))
    if (matched) {
      out.push({ ...base, kind: 'allergy-class', severity: 'blocking', matchedClass: matched })
      continue
    }

    // No family matched: the INN text. It can only ever produce a direct match — text cannot see
    // a family.
    if (text && def?.dciTokens?.some((t) => text.includes(norm(t)))) {
      out.push({ ...base, kind: 'allergy-direct', severity: 'blocking' })
    }
  }
  return out
}

/** An allergen the content pack describes with at least one way to match a prescribed line. */
function isEvaluable(allergenCode: string): boolean {
  const def = getAllergen(allergenCode)
  if (!def) return false
  return (def.classes?.length ?? 0) > 0 || (def.dciTokens?.length ?? 0) > 0
}

/**
 * An allergy that may well concern a drug and that this engine CANNOT evaluate at all.
 *
 * Two ways in: the substance was recorded as free text (`AUTRE`), outside the medication catalog
 * (quinine, a local brand); or the allergen code belongs to a content pack this build does not have
 * (version skew between sites), so `getAllergen` returns undefined. Either way the barrier must flag
 * it rather than stay silent — a patient whose record says they are allergic to something must never
 * read as cleared.
 */
function cannotBeEvaluated(allergy: AllergyIntolerance): boolean {
  if (isEvaluable(allergy.allergenCode)) return false
  if (allergy.category === 'medication') return true
  // `AUTRE` + `other` is what the form produces for ANY free-text substance, drug or not. Unknown
  // is not the same as harmless, so it counts — narrowed the day the form asks for a category.
  return allergy.allergenCode === 'AUTRE' && allergy.category === 'other'
}

/**
 * Units prescribed PER DAY, derived from the course total and its length: `quantity / durationDays`.
 * `quantity` is the whole-course total in this model — `isLineFullyDispensed` and `remainingQuantity`
 * both read it that way — so dividing by the number of days yields the daily intake. `undefined` when
 * either field is missing or non-positive; the dose then cannot be computed and the caller says so.
 */
function dailyUnits(line: MedicationLine): number | undefined {
  const { quantity, durationDays } = line
  if (typeof quantity !== 'number' || typeof durationDays !== 'number') return undefined
  if (!(quantity > 0) || !(durationDays > 0)) return undefined
  return quantity / durationDays
}

/**
 * Daily active-ingredient milligrams for a line, using the reference `mgPerUnit` (never parsed).
 *
 * A structured dose, when the prescriber entered one, is what is taken: amount × takes a day, in
 * milligrams directly or in units of the line's form. It wins over the course total, which is often
 * rounded up to whole boxes and would overstate the daily dose. On an "as needed" line the takes a
 * day are the most allowed, so the check holds the worst day. A dose in millilitres has no milligram
 * figure here: it cannot be counted, and the caller says so rather than fall back on the total.
 */
function dailyMg(line: MedicationLine, ref: PosologyDef): number | undefined {
  const dose = line.dose
  if (dose) {
    if (dose.unit === 'mg') return dose.amount * dose.timesPerDay
    if (dose.unit === 'unit') return dose.amount * dose.timesPerDay * ref.mgPerUnit
    return undefined
  }
  const units = dailyUnits(line)
  return units === undefined ? undefined : units * ref.mgPerUnit
}

/**
 * Is this molecule dose-checked in ANY of its catalog forms? True when another catalog entry sharing
 * this one's normalised INN carries reference posology bounds. This is
 * what lets an un-doseable form — a syrup, whose "one unit" has no single milligram figure — still say
 * `dose-unverifiable` instead of passing silently, when the SAME drug's tablet IS dose-checked. A
 * molecule dose-checked NOWHERE stays out of the model (no noise).
 */
function moleculeIsDoseChecked(code: string): boolean {
  const self = getMedication(code)
  if (!self) return false
  return MEDICATION_CATALOG.some(
    (m) => m.code !== code && !!getPosology(m.code) && norm(m.dci) === norm(self.dci),
  )
}

/**
 * Dose findings for ONE line against the patient's age and weight.
 *
 * Empty when the line carries no catalog code or its code has no reference bounds — an unbounded drug
 * is simply not dose-checked (no noise). Otherwise, in order: the hard age floor (blocking, needs
 * only age); then the daily dose. A dose
 * that cannot be computed (no `quantity`/`durationDays`) or that cannot be put per-kilogram (no weight)
 * yields `dose-unverifiable` rather than silence — except the adult ceiling, which needs no weight and
 * still catches a plainly excessive total for an unweighed patient.
 *
 * The mg/kg WINDOW is paediatric (see `ADULT_DOSING_MIN_WEIGHT_KG`): at or above the adult-dosing
 * weight it is not applied, because a standard adult dose exceeds a per-kg figure meant for children
 * and would be falsely blocked. The absolute adult ceiling and the age floor apply to everyone.
 */
function doseFindings(
  line: MedicationLine,
  lineIndex: number,
  patient: PatientSafetyContext,
): SafetyFinding[] {
  const base = { lineIndex, lineLabel: line.label }
  const ref = line.code ? getPosology(line.code) : undefined
  if (!ref) {
    // No reference bounds for THIS form. If the SAME molecule is dose-checked in another form — a syrup
    // of a drug whose tablet carries bounds — staying silent would hide an overdose the tablet form
    // catches, and silence reads as "checked, safe". Say `dose-unverifiable` instead. A molecule with no
    // bounds in ANY form is genuinely out of the dose model's scope, and stays silent (no noise).
    return line.code && moleculeIsDoseChecked(line.code)
      ? [{ ...base, kind: 'dose-unverifiable', severity: 'warning' }]
      : []
  }
  const out: SafetyFinding[] = []

  if (
    ref.minAgeYears !== undefined &&
    patient.ageYears !== undefined &&
    patient.ageYears < ref.minAgeYears
  ) {
    out.push({ ...base, kind: 'dose-below-min-age', severity: 'blocking', minAgeYears: ref.minAgeYears })
  }

  const mgPerDay = dailyMg(line, ref)
  if (mgPerDay === undefined) {
    out.push({ ...base, kind: 'dose-unverifiable', severity: 'warning' })
    return out
  }

  const overAdultCeiling = ref.adultMaxMgPerDay !== undefined && mgPerDay > ref.adultMaxMgPerDay
  const ceilingFinding: SafetyFinding = {
    ...base,
    kind: 'dose-high',
    severity: 'blocking',
    computedMgPerDay: round1(mgPerDay),
    limitAdultMgPerDay: ref.adultMaxMgPerDay,
  }

  if (patient.weightKg === undefined) {
    // The adult ceiling needs no weight; short of it, the mg/kg window cannot be evaluated.
    out.push(
      overAdultCeiling ? ceilingFinding : { ...base, kind: 'dose-unverifiable', severity: 'warning' },
    )
    return out
  }

  const perKg = mgPerDay / patient.weightKg
  const window = ref.mgPerKgPerDay
  // The mg/kg window is a PAEDIATRIC constraint. A patient dosed as an adult is governed by the
  // absolute ceiling instead — applying the per-kg ceiling to them falsely blocks a standard adult dose
  // (paracetamol 4 g at 58 kg = 69 > 60 mg/kg, yet 4 g is the recommended adult maximum). "Adult" holds
  // only when an adult ceiling EXISTS to catch an overdose in the window's place; without one, the
  // per-kg window is kept rather than leaving a heavy patient unbounded (over-warn beats a silent gap).
  const dosedAsAdult =
    patient.weightKg >= ADULT_DOSING_MIN_WEIGHT_KG && ref.adultMaxMgPerDay !== undefined
  if (!dosedAsAdult && window && perKg > window.max) {
    // Prefer the mg/kg framing for a weighed child — the reasoning a paediatric prescriber uses.
    out.push({
      ...base,
      kind: 'dose-high',
      severity: 'blocking',
      computedMgPerKgPerDay: round1(perKg),
      limitMgPerKgPerDay: window.max,
    })
  } else if (overAdultCeiling) {
    out.push(ceilingFinding)
  } else if (!dosedAsAdult && window && perKg < window.min) {
    out.push({
      ...base,
      kind: 'dose-low',
      severity: 'warning',
      computedMgPerKgPerDay: round1(perKg),
      limitMgPerKgPerDay: window.min,
    })
  }
  return out
}

/**
 * Pregnancy-contraindication findings for ONE line against the patient's ongoing pregnancy.
 *
 * Empty when the patient is not pregnant or the line's medicine is placed in no family list (a free-text line is not matched,
 * and warning on every free-text line during a pregnancy would be noise, not safety — unlike an
 * allergy, pregnancy is a general state, not a named hazard to clear against).
 *
 * A rule covering all three trimesters fires on the pregnancy alone. A trimester-scoped rule needs a
 * known gestational age: when it is known, the rule fires only in its trimesters; when it is NOT
 * (pregnancy with no LMP), the rule reports `pregnancy-unverifiable` rather than assume it is safe.
 */
function pregnancyFindings(
  line: MedicationLine,
  lineIndex: number,
  pregnancy: NonNullable<PatientSafetyContext['pregnancy']>,
): SafetyFinding[] {
  const classes = lineClasses(line)
  if (!classes) return []
  const trimester =
    pregnancy.gestationalAgeWeeks !== undefined
      ? trimesterOfWeeks(pregnancy.gestationalAgeWeeks)
      : undefined
  const out: SafetyFinding[] = []

  for (const rule of PREGNANCY_CONTRAINDICATIONS) {
    if (!inAnyClass(classes, rule.classes)) continue
    const base = {
      lineIndex,
      lineLabel: line.label,
      pregnancyClassLabel: rule.frLabel,
      pregnancyTrimesters: rule.trimesters,
    }
    const appliesEveryTrimester = ([1, 2, 3] as Trimester[]).every((t) => rule.trimesters.includes(t))

    if (appliesEveryTrimester || (trimester !== undefined && rule.trimesters.includes(trimester))) {
      out.push({ ...base, kind: 'pregnancy-contraindicated', severity: rule.severity })
    } else if (trimester === undefined) {
      // Trimester-scoped rule, gestational age unknown: cannot confirm or clear it.
      out.push({ ...base, kind: 'pregnancy-unverifiable', severity: 'warning' })
    }
  }
  return out
}

/**
 * Checks a prescription against the patient's ACTIVE allergies, and — when a `patient` context is
 * supplied — against the reference dose bounds (age/weight) and pregnancy contraindications.
 *
 * Only allergies the caller passes are considered — filtering to `clinicalStatus === 'active'` is
 * the caller's job (`listActivePatientAllergies` does it), because this function stays pure and
 * makes no policy decision about what "active" means. The `patient` context is likewise the caller's
 * to assemble (age from `birthDate`, weight from `lastKnownWeightKg`).
 *
 * Findings are returned; NOTHING is thrown here. Whether a blocking finding stops the write is the
 * repository's decision (`prescribe`), and whether it stops the user is the screen's. Keeping the
 * rule free of that choice is what lets the screen show the alert BEFORE the prescriber commits,
 * instead of after.
 */
/**
 * Optional data injection for the pure engine. Production call sites pass the signed content pack's
 * interaction subset so a re-signed catalogue change takes effect without a code redeploy of the
 * hardcoded {@link DRUG_INTERACTIONS} fallback. Omit to use the shipped domain table.
 */
export interface PrescriptionSafetyOptions {
  interactions?: readonly DrugInteractionDef[]
  /**
   * Lines still active on other prescriptions for this patient. Compared with the draft for
   * duplicate ingredients and curated interactions; never with each other (those were checked when
   * written). Omit when the caller has not loaded them.
   */
  ongoingLines?: readonly MedicationLine[]
}

export function checkPrescriptionSafety(
  lines: readonly MedicationLine[],
  allergies: readonly AllergyIntolerance[],
  patient?: PatientSafetyContext,
  options?: PrescriptionSafetyOptions,
): SafetyFinding[] {
  const findings: SafetyFinding[] = []
  // A patient with no recorded medication allergy cannot produce an allergy finding — and, just as
  // importantly, must not produce `unverifiable` noise on every free-text line.
  const medicationAllergies = allergies.filter(
    (a) => a.category === 'medication' && isEvaluable(a.allergenCode),
  )
  const opaqueAllergies = allergies.filter(cannotBeEvaluated)
  const interactions = options?.interactions ?? DRUG_INTERACTIONS
  const ongoing = options?.ongoingLines ?? []

  lines.forEach((line, lineIndex) => {
    const hits = allergyFindings(line, lineIndex, medicationAllergies)
    findings.push(...hits)

    // Unverifiable fires only when there was something to verify against and no way to do it: either
    // the line's medicine is placed in no family list (a textual INN match cannot see family
    // membership, so it does not count as "checked"), or the allergy itself is opaque and clears no
    // line however well it is coded. Reporting it with no medication allergy on file would be noise
    // nobody can act on.
    const cannotClear = opaqueAllergies.length > 0 || !lineClasses(line)
    if (medicationAllergies.length + opaqueAllergies.length > 0 && hits.length === 0 && cannotClear) {
      findings.push({
        kind: 'unverifiable',
        severity: 'warning',
        lineIndex,
        lineLabel: line.label,
      })
    }

    // Dose/weight/age — only when the caller supplied a patient context.
    if (patient) findings.push(...doseFindings(line, lineIndex, patient))
    // Pregnancy contraindications — only for a patient with an ongoing pregnancy.
    if (patient?.pregnancy) findings.push(...pregnancyFindings(line, lineIndex, patient.pregnancy))
  })

  findings.push(...duplicateIngredientFindings(lines, ongoing))
  findings.push(...interactionFindings(lines, interactions, ongoing))
  return findings
}

/**
 * Drug–drug interactions between the lines of ONE prescription, and between each draft line and any
 * still-active treatment the caller passed.
 *
 * A CURATED SUBSET, not a database: each rule pairs two families, and a finding is raised when two
 * DISTINCT lines each match one side (in either order — the pair is symmetric). Free-text lines
 * belong to no family and take part in none. Every finding WARNS: the list is short on purpose, and a block would
 * imply that its silence means « safe ». The finding is anchored on the draft line and names the
 * other drug, so the screen can point at both.
 */
function interactionFindings(
  lines: readonly MedicationLine[],
  interactions: readonly DrugInteractionDef[],
  ongoing: readonly MedicationLine[] = [],
): SafetyFinding[] {
  const classes = lines.map((l) => lineClasses(l))
  const ongoingClasses = ongoing.map((l) => lineClasses(l))
  const pairs = (a: readonly DrugClass[], b: readonly DrugClass[], rule: DrugInteractionDef): boolean =>
    (inAnyClass(a, rule.classesA) && inAnyClass(b, rule.classesB)) ||
    (inAnyClass(a, rule.classesB) && inAnyClass(b, rule.classesA))
  const out: SafetyFinding[] = []
  for (let j = 0; j < lines.length; j++) {
    const classesJ = classes[j]
    if (!classesJ) continue
    for (let i = 0; i < j; i++) {
      const classesI = classes[i]
      if (!classesI) continue
      for (const rule of interactions) {
        if (pairs(classesI, classesJ, rule)) {
          out.push({
            kind: 'interaction',
            severity: rule.severity,
            lineIndex: j,
            lineLabel: lines[j].label,
            interactionWithLineIndex: i,
            interactionWithLabel: lines[i].label,
            interactionLabel: rule.frLabel,
          })
        }
      }
    }
    for (let k = 0; k < ongoing.length; k++) {
      const classesK = ongoingClasses[k]
      if (!classesK) continue
      for (const rule of interactions) {
        if (pairs(classesK, classesJ, rule)) {
          out.push({
            kind: 'interaction',
            severity: rule.severity,
            lineIndex: j,
            lineLabel: lines[j].label,
            interactionWithLabel: ongoing[k].label,
            interactionLabel: rule.frLabel,
            againstOngoingTreatment: true,
            ongoingTreatmentLabel: ongoing[k].label,
          })
        }
      }
    }
  }
  return out
}

/**
 * Same active ingredient on two draft lines — or on a draft line and an already-active treatment.
 * Needs no external data, so it works even where the allergy check cannot.
 */
function duplicateIngredientFindings(
  lines: readonly MedicationLine[],
  ongoing: readonly MedicationLine[] = [],
): SafetyFinding[] {
  const seen = new Map<string, { lineIndex: number; fromOngoing: boolean; label: string }>()
  for (const line of ongoing) {
    const key = ingredientKey(line)
    if (!key || seen.has(key)) continue
    seen.set(key, { lineIndex: -1, fromOngoing: true, label: line.label })
  }
  const out: SafetyFinding[] = []
  lines.forEach((line, lineIndex) => {
    const key = ingredientKey(line)
    if (!key) return
    const first = seen.get(key)
    if (first === undefined) {
      seen.set(key, { lineIndex, fromOngoing: false, label: line.label })
      return
    }
    out.push(
      first.fromOngoing
        ? {
            kind: 'duplicate-ingredient',
            severity: 'warning',
            lineIndex,
            lineLabel: line.label,
            againstOngoingTreatment: true,
            ongoingTreatmentLabel: first.label,
          }
        : {
            kind: 'duplicate-ingredient',
            severity: 'warning',
            lineIndex,
            lineLabel: line.label,
          },
    )
  })
  return out
}

/**
 * The rules met at one severity, each once: what the alert counters count, so that a draft with the
 * same allergy on three lines is one allergy alert, not three.
 */
export function safetyRulesAt(
  findings: readonly SafetyFinding[],
  severity: SafetySeverity,
): SafetyFindingKind[] {
  return [...new Set(findings.filter((f) => f.severity === severity).map((f) => f.kind))]
}

/** True when at least one finding must not be passed silently. */
export function hasBlockingFinding(findings: readonly SafetyFinding[]): boolean {
  return findings.some((f) => f.severity === 'blocking')
}

/**
 * Can ANY drug in the embedded formulary match this allergen?
 *
 * The two catalogs are maintained independently, so an allergen CAN name a family that no formulary
 * entry belongs to — a rule that can never fire reads exactly
 * like a protection. `allergensWithNoFormularyMatch` is the BUILD-TIME INVARIANT that keeps this
 * closed: the guard test asserts it is empty, so a catalog edit that re-opens a gap fails the build.
 */
function formularyCanMatch(def: AllergenDef, catalog: readonly MedicationCatalogItem[]): boolean {
  return catalog.some((m) => {
    if (m.classes && def.classes && inAnyClass(m.classes, def.classes)) return true
    const dci = norm(m.dci)
    return def.dciTokens?.some((t) => dci.includes(norm(t))) ?? false
  })
}

/**
 * Medication allergens in `allergens` that NO drug in `catalog` can trigger. PURE, with both
 * catalogs injected on purpose: it lets the guard test exercise the discrimination on a synthetic
 * catalog instead of depending on a real allergen. The cross-product is computed, never frozen, so a
 * formulary that drops a covering drug re-opens the gap and the test catches it. Sorted for a stable
 * oracle.
 */
export function medicationAllergensWithoutFormularyMatch(
  allergens: readonly AllergenDef[],
  catalog: readonly MedicationCatalogItem[],
): string[] {
  return allergens
    .filter((a) => a.category === 'medication' && !formularyCanMatch(a, catalog))
    .map((a) => a.code)
    .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
}

/**
 * Medication allergens that no SHIPPED formulary drug can trigger — EMPTY, and kept so by the guard
 * test. An allergen naming a family no catalog drug belongs to can never
 * raise an alert, and a ticked allergy that is silently unwatched reads as protection; keeping this at
 * zero is what makes the barrier's coverage a structural fact rather than a runtime disclaimer.
 */
export function allergensWithNoFormularyMatch(): readonly string[] {
  return medicationAllergensWithoutFormularyMatch(ALLERGEN_CATALOG, MEDICATION_CATALOG)
}

/**
 * Interaction rules in `interactions` that CANNOT fire against `catalog` — either side has no stocked
 * drug, so the pair reads like a protection while watching nothing. PURE and injected so the guard
 * test exercises it on a synthetic catalog. Sorted.
 */
export function interactionPairsWithoutFormularyCoverage(
  interactions: readonly DrugInteractionDef[],
  catalog: readonly MedicationCatalogItem[],
): string[] {
  const covered = (named: readonly DrugClass[]): boolean =>
    catalog.some((m) => !!m.classes && inAnyClass(m.classes, named))
  return interactions
    .filter((r) => !(covered(r.classesA) && covered(r.classesB)))
    .map((r) => r.code)
    .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
}

/**
 * Interaction pairs no shipped-formulary drug pair can trigger — EMPTY by the invariant, kept
 * so by the guard test: every curated pair ships with both of its classes present in the formulary.
 */
export function interactionsUnreachableInFormulary(): readonly string[] {
  return interactionPairsWithoutFormularyCoverage(DRUG_INTERACTIONS, MEDICATION_CATALOG)
}
