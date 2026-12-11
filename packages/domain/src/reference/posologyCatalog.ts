/**
 * Reference posology bounds — the DATA the dose/weight/age barrier evaluates (sibling of the allergy
 * table).
 *
 * ⛔ §7 STOP POINT (MEDICAL LOGIC). Every number below is a CLINICAL ASSERTION awaiting validation.
 * "Amoxicillin is 20–90 mg/kg/day and its adult ceiling is 3 g/day" is a statement a clinician signs,
 * not a developer. Like the allergen table, these bounds are DATA on purpose, and they are projected
 * into the SIGNED content pack (`registry.ts` → `contentPackSource`): a clinician's correction is then
 * a re-signature (`pnpm content:sign`), not an application release. The ENGINE that reads them
 * (`domain/prescriptionSafety.ts`) is code and lives outside this file.
 *
 * DELIBERATELY SHORT. Four solid oral tablets whose active-ingredient strength maps to a single number
 * per unit. Syrups, sachets and combinations (`120 mg/5 mL`, `20/120 mg`, ORS) are OMITTED, not
 * forgotten: "one dispensing unit" does not carry a single milligram figure for them, so a mg/kg
 * computation off `quantity` / `durationDays` would be inventing a dose the model cannot back. A drug
 * with no entry here is simply not dose-checked — the engine says nothing rather than guessing, the
 * same discipline as a medicine placed in no family list on the allergen side.
 *
 * `mgPerUnit` is AUTHORITATIVE and is never parsed from the free-text `strength` label on the catalog
 * or the line: a display string (`"500 mg"`, `"20/120 mg"`) is for humans, and reading a dose out of
 * it is exactly the kind of silent guess §7 forbids.
 */

/**
 * Weight (kg) at or above which a patient is dosed as an ADULT: the absolute `adultMaxMgPerDay` ceiling
 * governs and the paediatric `mgPerKgPerDay` window no longer applies.
 *
 * ⛔ §7 draft. Without it the barrier would block adults wrongly: `mgPerKgPerDay` is a PAEDIATRIC
 * figure (paracetamol 60 mg/kg/day), and applied to an adult it FALSELY BLOCKS a usual dose — a 58 kg
 * adult on 4 g/day of paracetamol computes to 69 > 60 mg/kg. Over-blocking a usual dose is a harm too:
 * it trains clinicians to override reflexively. Below this weight the per-kg window is the stricter
 * check (a 35 kg patient on 4 g is over it). Weight, not age, because dosing is weight-driven and the
 * mg/kg path already requires a weight; 50 kg is a common adult-dosing cut-off, kept here as a draft
 * value for the clinician to confirm. Projected into the signed pack like every other bound, so a
 * clinician tunes it by re-signature, not a release.
 */
export const ADULT_DOSING_MIN_WEIGHT_KG = 50

/** Reference dosing for one catalog medication. All fields are §7 clinical assertions (draft). */
export interface PosologyDef {
  /** Catalog code — MUST match a `MEDICATION_CATALOG` entry (`prescriptionCatalog.ts`). */
  code: string
  /** Active-ingredient milligrams in ONE dispensing unit (tablet/capsule). Authoritative, not parsed. */
  mgPerUnit: number
  /**
   * Paediatric daily window in mg per kilogram per day. A computed daily dose ABOVE `max` is an
   * overdose (blocking); BELOW `min` is sub-therapeutic (advisory). Absent when the molecule is not
   * weight-dosed in this context (e.g. aspirin, kept only for its adult ceiling and age floor).
   */
  mgPerKgPerDay?: { min: number; max: number }
  /**
   * Absolute daily ceiling in mg, INDEPENDENT of weight — the "adult ceiling". Checked even when no
   * weight is on file, so a plainly excessive total is still caught for an unweighed patient.
   */
  adultMaxMgPerDay?: number
  /**
   * Hard age floor in COMPLETED years: the drug is contraindicated below it, whatever the dose.
   * Aspirin < 16 (Reye's syndrome) is the canonical one. Checkable from age alone.
   */
  minAgeYears?: number
}

export const POSOLOGY_CATALOG: readonly PosologyDef[] = [
  {
    // Paracétamol 500 mg — 15 mg/kg per intake, up to 4×/day; adult ceiling 4 g/day.
    code: 'PARA-500',
    mgPerUnit: 500,
    mgPerKgPerDay: { min: 40, max: 60 },
    adultMaxMgPerDay: 4000,
  },
  {
    // Ibuprofène 400 mg — 20–30 mg/kg/day; prescription ceiling 2.4 g/day.
    code: 'IBUP-400',
    mgPerUnit: 400,
    mgPerKgPerDay: { min: 20, max: 30 },
    adultMaxMgPerDay: 2400,
  },
  {
    // Acide acétylsalicylique 500 mg — NOT weight-dosed here; carried for its adult ceiling and, above
    // all, the paediatric contraindication (Reye's syndrome) that a dose window cannot express.
    code: 'ASA-500',
    mgPerUnit: 500,
    adultMaxMgPerDay: 4000,
    minAgeYears: 16,
  },
  {
    // Amoxicilline 500 mg — 20–90 mg/kg/day (high-dose otitis reaches 80–90); adult 3 g/day.
    code: 'AMOX-500',
    mgPerUnit: 500,
    mgPerKgPerDay: { min: 20, max: 90 },
    adultMaxMgPerDay: 3000,
  },
] as const

const BY_CODE = new Map(POSOLOGY_CATALOG.map((p) => [p.code, p]))

/** Reference posology for a catalog code, or `undefined` when the drug is not dose-checked. */
export function getPosology(code: string): PosologyDef | undefined {
  return BY_CODE.get(code)
}
