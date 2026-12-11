/**
 * Allow-listed projection into `ops_extract.entities` (data minimisation): typed against the domain
 * so a rename fails the compiler. No names, identifiers, phones, free text or typed labels; dates
 * are day-only after the patient's secret shift; the patient is `person_key` beside the payload.
 * Encounter care UUIDs stay as ELT join keys only; the analytic schema sees keyed `visitKey`s.
 */
import type {
  AllergyIntolerance,
  Condition,
  Delivery,
  Encounter,
  Immunization,
  Observation,
  Patient,
  Prescription,
  Procedure,
} from '@kenelafia/domain/entities'
import { DIAGNOSIS_CODES_DISCLOSED } from '../omop/projectEntities.js'
import { shiftedDay, type SitePseudonymiser } from '../omop/pseudonym.js'

/** Entity kinds the analytic models read; every other kind stays in the care store. */
export const EXTRACT_KINDS = [
  'Patient',
  'Encounter',
  'Observation',
  'Condition',
  'Prescription',
  'Immunization',
  'Procedure',
  'Delivery',
  'AllergyIntolerance',
] as const

export type ExtractKind = (typeof EXTRACT_KINDS)[number]

type Row<T> = Partial<T> & { id?: string }

export interface ProjectionContext {
  /** Care UUID of the row being projected. */
  id: string
  /** Days this row's patient's dates move into the past. */
  shift: number
  pseudonymiser: SitePseudonymiser
}

/** Why a row was not copied — counted so an extract can say what it left behind. */
export type Skip = 'incomplete' | 'free-text' | 'diagnosis-withheld' | 'not-occurred'

type Projected = Record<string, unknown>
type Result = Projected | Skip

function str(v: unknown): string | undefined {
  return typeof v === 'string' && v.length > 0 ? v : undefined
}

function num(v: unknown): number | undefined {
  return typeof v === 'number' && Number.isFinite(v) ? v : undefined
}

function compact(o: Record<string, unknown>): Projected {
  return Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined))
}

function patient(p: Row<Patient>): Result {
  const birth = str(p.birthDate)
  const gender = str(p.gender)
  if (!birth || !/^\d{4}/.test(birth) || !gender) return 'incomplete'
  // Year only, as every OMOP surface here publishes it, and unshifted (already coarse).
  return { gender, birthYear: Number(birth.slice(0, 4)) }
}

function encounter(e: Row<Encounter>, c: ProjectionContext): Result {
  const periodStart = shiftedDay(e.periodStart, c.shift)
  if (!periodStart) return 'incomplete'
  // Occurred events only: cancelled or still-open is not yet a visit.
  if (e.status !== 'finished') return 'not-occurred'
  return compact({
    status: e.status,
    periodStart,
    periodEnd: shiftedDay(e.periodEnd, c.shift),
    visitKey: c.pseudonymiser.visit(c.id),
  })
}

function observation(o: Row<Observation>, c: ProjectionContext): Result {
  const effectiveDate = shiftedDay(o.effectiveDateTime, c.shift)
  const conceptCode = str(o.conceptCode)
  if (!effectiveDate || !conceptCode) return 'incomplete'
  if (o.status === 'entered-in-error' || o.status === 'preliminary') return 'not-occurred'
  const value = o.value
  const kept =
    o.valueType === 'quantity' || o.valueType === 'integer'
      ? num(value)
      : o.valueType === 'boolean' && typeof value === 'boolean'
        ? value
        : o.valueType === 'code'
          ? (Array.isArray(value) ? value : [value]).filter(
              (v): v is string => typeof v === 'string' && v.length > 0,
            )
          : undefined
  // Free-text or unknown type can name anyone: leave the row out.
  if (kept === undefined || (Array.isArray(kept) && kept.length === 0)) return 'free-text'
  return compact({
    status: o.status,
    effectiveDate,
    encounterId: str(o.encounterId),
    conceptCode,
    valueType: o.valueType,
    value: kept,
    unitCode: str(o.unitCode),
  })
}

function condition(k: Row<Condition>, c: ProjectionContext): Result {
  if (k.verificationStatus === 'entered-in-error' || k.verificationStatus === 'refuted') {
    return 'not-occurred'
  }
  const icd10 = str(k.icd10)
  const onsetDate = shiftedDay(k.onsetDate, c.shift)
  const recordedDate = shiftedDay(k.recordedAt, c.shift)
  if (!icd10 || !(onsetDate ?? recordedDate)) return 'incomplete'
  // Coded-diagnosis barrier (`projectEntities.ts`): no ICD-10 before sign-off.
  if (!DIAGNOSIS_CODES_DISCLOSED) return 'diagnosis-withheld'
  return compact({
    icd10,
    onsetDate,
    recordedDate,
    abatementDate: shiftedDay(k.abatementDate, c.shift),
    encounterId: str(k.encounterId),
  })
}

function prescription(p: Row<Prescription>, c: ProjectionContext): Result {
  const prescribedDate = shiftedDay(p.prescribedAt, c.shift)
  if (!prescribedDate) return 'incomplete'
  if (p.status !== 'active' && p.status !== 'completed') return 'not-occurred'
  // Product identity and quantities only: dosage, frequency and instructions are typed text.
  const lines = (Array.isArray(p.lines) ? p.lines : [])
    .filter((l) => str(l?.code))
    .map((l) =>
      compact({
        code: l.code,
        durationDays: num(l.durationDays),
        quantity: num(l.quantity),
        route: str(l.route),
      }),
    )
  if (lines.length === 0) return 'incomplete'
  return compact({ status: p.status, prescribedDate, encounterId: str(p.encounterId), lines })
}

function immunization(i: Row<Immunization>, c: ProjectionContext): Result {
  const administeredDate = shiftedDay(i.administeredAt, c.shift)
  const vaccineCode = str(i.vaccineCode)
  if (!administeredDate || !vaccineCode) return 'incomplete'
  if (i.status !== 'completed') return 'not-occurred'
  return compact({
    status: i.status,
    administeredDate,
    vaccineCode,
    doseNumber: num(i.doseNumber),
    lotNumber: str(i.lotNumber),
    route: str(i.route),
    encounterId: str(i.encounterId),
  })
}

function procedure(p: Row<Procedure>, c: ProjectionContext): Result {
  const performedDate = shiftedDay(p.performedAt, c.shift)
  const code = str(p.code)
  if (!performedDate || !code) return 'incomplete'
  if (p.status !== 'completed') return 'not-occurred'
  return compact({
    status: p.status,
    performedDate,
    code,
    laterality: str(p.laterality),
    encounterId: str(p.encounterId),
  })
}

function delivery(d: Row<Delivery>, c: ProjectionContext): Result {
  const deliveredDate = shiftedDay(d.deliveredAt, c.shift)
  if (!deliveredDate) return 'incomplete'
  if (d.status !== 'completed') return 'not-occurred'
  return compact({
    status: d.status,
    deliveredDate,
    deliveryMode: str(d.deliveryMode),
    encounterId: str(d.encounterId),
  })
}

function allergy(a: Row<AllergyIntolerance>, c: ProjectionContext): Result {
  const allergenCode = str(a.allergenCode)
  const recordedDate = shiftedDay(a.recordedAt, c.shift)
  if (!allergenCode || !recordedDate) return 'incomplete'
  if (a.verificationStatus === 'refuted') return 'not-occurred'
  return compact({
    allergenCode,
    clinicalStatus: str(a.clinicalStatus),
    verificationStatus: str(a.verificationStatus),
    onsetDate: shiftedDay(a.onsetDate, c.shift),
    recordedDate,
    encounterId: str(a.encounterId),
  })
}

/** Landing payload of one decrypted care record, or the skip reason. Payload fields are not trusted present. */
export function projectForExtract(
  kind: ExtractKind,
  payload: Record<string, unknown>,
  context: ProjectionContext,
): Result {
  switch (kind) {
    case 'Patient':
      return patient(payload)
    case 'Encounter':
      return encounter(payload, context)
    case 'Observation':
      return observation(payload, context)
    case 'Condition':
      return condition(payload, context)
    case 'Prescription':
      return prescription(payload, context)
    case 'Immunization':
      return immunization(payload, context)
    case 'Procedure':
      return procedure(payload, context)
    case 'Delivery':
      return delivery(payload, context)
    case 'AllergyIntolerance':
      return allergy(payload, context)
  }
}
