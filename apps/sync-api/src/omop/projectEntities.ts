/**
 * Project decrypted facility entities into `@kenelafia/omop-cdm` subject inputs, pseudonymised.
 *
 * Field names are the domain's: every bag is typed with its `@kenelafia/domain/entities` type, so a
 * name that does not exist on the entity fails the compiler instead of silently projecting nothing.
 *
 * What the server cannot do that the PWA does, and so does not pretend to:
 *  - catalogue enrichment (LOINC of an observation concept, CVX of a catalogued vaccine): the
 *    clinical registry lives with the workstation, so local codes leave with their sentinel prefix
 *    and the vocabulary step (`resolveConcepts.ts`) maps them when a curated row exists;
 *  - the coded-diagnosis disclosure barrier: ICD-10 codes (an operator's coding pack) are candidates
 *    until a clinician approves the clinical content pack, and the server has no copy of that
 *    approval. It therefore applies the barrier's safe default — {@link DIAGNOSIS_CODES_DISCLOSED}
 *    is `false`: conditions leave under their local code, their ICD-10 codes are withheld and
 *    counted — until that approval reaches the server.
 *
 * Imports from the domain are type-only: its runtime modules are TypeScript source, which Node
 * will not load from `node_modules` in the production image (see `researchConsent.ts`).
 */

import type {
  OmopClinicalFactInput,
  OmopConditionInput,
  OmopDrugInput,
  OmopProcedureInput,
  OmopSubjectInput,
  OmopVisitInput,
} from '@kenelafia/omop-cdm/build'
import type {
  AllergyIntolerance,
  Condition,
  Delivery,
  Encounter,
  Immunization,
  Observation,
  Patient,
  Pregnancy,
  Prescription,
  Procedure,
} from '@kenelafia/domain/entities'
import type { SitePseudonymiser } from './pseudonym.js'

/**
 * The server's copy of the coded-diagnosis disclosure barrier, at the barrier's safe default.
 * The PWA reads the signed clinical content pack's approval (`mayDiscloseDiagnosisCodes`); nothing
 * tells the server that the pack was approved, so ICD-10 codes do not leave it. Reopening this is a
 * clinical sign-off carried to the server, not an edit of this constant.
 */
export const DIAGNOSIS_CODES_DISCLOSED = false

/** A decrypted payload: the domain's shape, with nothing guaranteed present. */
type Row<T> = Partial<T> & { id?: string }

export interface SiteEntityBags {
  patients: Row<Patient>[]
  encounters: Row<Encounter>[]
  observations: Row<Observation>[]
  conditions: Row<Condition>[]
  prescriptions: Row<Prescription>[]
  immunizations: Row<Immunization>[]
  procedures: Row<Procedure>[]
  deliveries: Row<Delivery>[]
  allergies: Row<AllergyIntolerance>[]
  pregnancies: Row<Pregnancy>[]
}

export interface ProjectionResult {
  subjects: OmopSubjectInput[]
  /** Patients left out because their effective general research decision is not a permit. */
  withoutConsent: number
  /** Coded diagnoses held back by the disclosure barrier. */
  diagnosisCodesWithheld: number
}

function str(v: unknown): string | undefined {
  return typeof v === 'string' && v.length > 0 ? v : undefined
}

/** The `YYYY-MM-DD` part of an ISO value; anything else is not a date. */
function day(v: unknown): string | undefined {
  const s = str(v)
  return s && /^\d{4}-\d{2}-\d{2}/.test(s) ? s.slice(0, 10) : undefined
}

function byPatient<T extends { patientId?: string }>(rows: T[]): Map<string, T[]> {
  const m = new Map<string, T[]>()
  for (const r of rows) {
    const pid = str(r.patientId)
    if (!pid) continue
    const list = m.get(pid) ?? []
    list.push(r)
    m.set(pid, list)
  }
  return m
}

/** Every visit is ambulatory (OMOP 9202); only its pseudonymised key and dates leave. */
function collectVisits(encounters: Row<Encounter>[], p: SitePseudonymiser): OmopVisitInput[] {
  const out: OmopVisitInput[] = []
  for (const e of encounters) {
    const id = str(e.id)
    const start = day(e.periodStart)
    if (!id || !start || e.status === 'cancelled') continue
    out.push({
      encounterId: id,
      sourceValue: p.visit(id),
      startDate: start,
      endDate: day(e.periodEnd),
    })
  }
  return out
}

function collectConditions(conditions: Row<Condition>[]): {
  conditions: OmopConditionInput[]
  withheld: number
} {
  const out: OmopConditionInput[] = []
  let withheld = 0
  for (const c of conditions) {
    if (c.verificationStatus === 'entered-in-error' || c.verificationStatus === 'refuted') continue
    const localCode = str(c.code)
    const start = day(c.onsetDate) ?? day(c.recordedAt)
    if (!localCode || !start) continue
    // The problem leaves under its local code; an ICD-10 code (the operator's coding pack) joins it
    // only past the barrier, and is counted when it stays.
    const icd10 = str(c.icd10)
    if (icd10 && !DIAGNOSIS_CODES_DISCLOSED) withheld += 1
    out.push({
      startDate: start,
      ...(icd10 && DIAGNOSIS_CODES_DISCLOSED ? { icd10 } : {}),
      localCode,
      encounterId: str(c.encounterId),
    })
  }
  return { conditions: out, withheld }
}

/** Observations a research surface may carry: final, not corrected away, not entered in error. */
function exportableObservations(observations: Row<Observation>[]): Row<Observation>[] {
  const superseded = new Set(observations.map((o) => str(o.supersedes)).filter(Boolean))
  return observations.filter(
    (o) =>
      o.status !== 'entered-in-error' &&
      o.status !== 'preliminary' &&
      !superseded.has(o.id) &&
      day(o.effectiveDateTime) !== undefined,
  )
}

function scalarFact(
  sourceId: string,
  start: string,
  conceptCode: string,
  valueType: unknown,
  value: unknown,
  unitCode: string | undefined,
  encounterId: string | undefined,
): OmopClinicalFactInput[] {
  const base = { startDate: start, conceptCode, sourceCode: conceptCode, encounterId }
  if (valueType === 'quantity' || valueType === 'integer') {
    if (typeof value !== 'number' || !Number.isFinite(value)) return []
    return [
      {
        ...base,
        sourceId,
        domain: 'measurement',
        valueAsNumber: value,
        valueAsString: null,
        unitSource: unitCode ?? null,
      },
    ]
  }
  if (valueType === 'boolean' && typeof value === 'boolean') {
    return [
      {
        ...base,
        sourceId,
        domain: 'observation',
        valueAsNumber: null,
        valueAsString: value ? 'true' : 'false',
        unitSource: null,
      },
    ]
  }
  if (valueType === 'code') {
    const codes = (Array.isArray(value) ? value : [value]).filter(
      (c): c is string => typeof c === 'string' && c.length > 0,
    )
    return codes.map((code) => ({
      ...base,
      sourceId: `${sourceId}#${code}`,
      domain: 'observation' as const,
      valueAsNumber: null,
      valueAsString: code,
      unitSource: null,
    }))
  }
  // Free text (`string`) and anything unknown never leave: a narrative can name anyone.
  return []
}

function collectFacts(
  observations: Row<Observation>[],
  allergies: Row<AllergyIntolerance>[],
  pregnancies: Row<Pregnancy>[],
): OmopClinicalFactInput[] {
  const facts: OmopClinicalFactInput[] = []

  for (const o of exportableObservations(observations)) {
    const id = String(o.id)
    const start = day(o.effectiveDateTime)!
    const encounterId = str(o.encounterId)
    if (Array.isArray(o.components) && o.components.length > 0) {
      for (const c of o.components) {
        const code = str(c?.code?.coding?.[0]?.code)
        if (!code) continue
        facts.push(
          ...scalarFact(
            `${id}:${code}`,
            start,
            code,
            c.valueType,
            c.value,
            str(c.unitCode),
            encounterId,
          ),
        )
      }
      continue
    }
    const conceptCode = str(o.conceptCode)
    if (!conceptCode) continue
    facts.push(...scalarFact(id, start, conceptCode, o.valueType, o.value, str(o.unitCode), encounterId))
  }

  for (const a of allergies) {
    if (a.verificationStatus === 'refuted') continue
    const code = str(a.allergenCode)
    const start = day(a.onsetDate) ?? day(a.recordedAt)
    if (!code || !start) continue
    const sourceCode = `ALLERGY|${code}`
    facts.push({
      sourceId: `allergy:${String(a.id)}`,
      startDate: start,
      conceptCode: sourceCode,
      domain: 'observation',
      valueAsNumber: null,
      valueAsString: str(a.clinicalStatus) ?? 'active',
      unitSource: null,
      sourceCode,
      encounterId: str(a.encounterId),
    })
  }

  for (const preg of pregnancies) {
    // Obstetric history is dated by the LMP; a pregnancy without one has no date to carry.
    const start = day(preg.lmp)
    if (!start) continue
    for (const field of ['gravida', 'para', 'abortions'] as const) {
      const n = preg[field]
      if (typeof n !== 'number' || !Number.isFinite(n)) continue
      const sourceCode = `PREG|${field}`
      facts.push({
        sourceId: `pregnancy:${String(preg.id)}#${field}`,
        startDate: start,
        conceptCode: sourceCode,
        domain: 'observation',
        valueAsNumber: n,
        valueAsString: null,
        unitSource: null,
        sourceCode,
      })
    }
  }

  return facts
}

function collectDrugs(
  prescriptions: Row<Prescription>[],
  immunizations: Row<Immunization>[],
): OmopDrugInput[] {
  const out: OmopDrugInput[] = []
  for (const rx of prescriptions) {
    if (rx.status === 'cancelled') continue
    const start = day(rx.prescribedAt)
    if (!start) continue
    const lines = Array.isArray(rx.lines) ? rx.lines : []
    lines.forEach((line, index) => {
      const code = str(line?.code)
      if (!code) return
      out.push({
        sourceId: `${String(rx.id)}#${index}`,
        startDate: start,
        sourceCode: `DRUG|${code}`,
        durationDays: typeof line.durationDays === 'number' ? line.durationDays : undefined,
        quantity: typeof line.quantity === 'number' ? line.quantity : undefined,
        route: line.route,
        encounterId: str(rx.encounterId),
      })
    })
  }
  for (const dose of immunizations) {
    if (dose.status !== 'completed') continue
    const start = day(dose.administeredAt)
    const vaccineCode = str(dose.vaccineCode)
    if (!start || !vaccineCode) continue
    out.push({
      sourceId: String(dose.id),
      startDate: start,
      sourceCode: `VACCINE|${vaccineCode}`,
      quantity: typeof dose.doseNumber === 'number' ? dose.doseNumber : 1,
      lotNumber: str(dose.lotNumber),
      route: dose.route,
      encounterId: str(dose.encounterId),
    })
  }
  return out
}

function collectProcedures(
  procedures: Row<Procedure>[],
  deliveries: Row<Delivery>[],
): OmopProcedureInput[] {
  const out: OmopProcedureInput[] = []
  for (const proc of procedures) {
    if (proc.status !== 'completed') continue
    const start = day(proc.performedAt)
    const code = str(proc.code)
    if (!start || !code) continue
    out.push({
      startDate: start,
      localCode: code,
      category: str(proc.category) ?? 'unknown',
      encounterId: str(proc.encounterId),
    })
  }
  for (const d of deliveries) {
    if (d.status !== 'completed') continue
    const start = day(d.deliveredAt)
    if (!start) continue
    const mode = str(d.deliveryMode)
    out.push({
      startDate: start,
      localCode: mode ? `DELIVERY|${mode}` : 'DELIVERY',
      category: 'obstetric',
      encounterId: str(d.encounterId),
    })
  }
  return out
}

function eventDates(
  visits: OmopVisitInput[],
  conditions: OmopConditionInput[],
  facts: OmopClinicalFactInput[],
  drugs: OmopDrugInput[],
  procedures: OmopProcedureInput[],
): string[] {
  const out: string[] = []
  for (const v of visits) {
    out.push(v.startDate)
    if (v.endDate) out.push(v.endDate)
  }
  for (const c of conditions) out.push(c.startDate)
  for (const f of facts) out.push(f.startDate)
  for (const d of drugs) out.push(d.startDate)
  for (const p of procedures) out.push(p.startDate)
  return out
}

const GENDERS = new Set(['male', 'female', 'other', 'unknown'])

/**
 * One OMOP subject per live patient who permitted research. Every key that leaves is a keyed
 * pseudonym (`person_source_value`, `visit_source_value`), and every date is
 * moved by the patient's secret shift — `buildCdmExport` applies it under the `deidentified`
 * policy, which also keeps the birth year only.
 */
export function projectSiteEntitiesToOmopSubjects(
  bags: SiteEntityBags,
  pseudonymiser: SitePseudonymiser,
  permitted: ReadonlySet<string>,
): ProjectionResult {
  const encByPatient = byPatient(bags.encounters)
  const obsByPatient = byPatient(bags.observations)
  const condByPatient = byPatient(bags.conditions)
  const rxByPatient = byPatient(bags.prescriptions)
  const immByPatient = byPatient(bags.immunizations)
  const procByPatient = byPatient(bags.procedures)
  const delByPatient = byPatient(bags.deliveries)
  const allByPatient = byPatient(bags.allergies)
  const pregByPatient = byPatient(bags.pregnancies)

  const subjects: OmopSubjectInput[] = []
  let withoutConsent = 0
  let diagnosisCodesWithheld = 0
  for (const patient of bags.patients) {
    if (patient.deletedAt != null) continue
    const id = str(patient.id)
    const birthDate = day(patient.birthDate)
    const gender = str(patient.gender)
    if (!id || !birthDate || !gender || !GENDERS.has(gender)) continue
    if (!permitted.has(id)) {
      withoutConsent += 1
      continue
    }

    const visits = collectVisits(encByPatient.get(id) ?? [], pseudonymiser)
    const { conditions, withheld } = collectConditions(condByPatient.get(id) ?? [])
    diagnosisCodesWithheld += withheld
    const facts = collectFacts(
      obsByPatient.get(id) ?? [],
      allByPatient.get(id) ?? [],
      pregByPatient.get(id) ?? [],
    )
    const drugs = collectDrugs(rxByPatient.get(id) ?? [], immByPatient.get(id) ?? [])
    const procedures = collectProcedures(procByPatient.get(id) ?? [], delByPatient.get(id) ?? [])

    subjects.push({
      pseudonym: pseudonymiser.person(id),
      gender: gender as OmopSubjectInput['gender'],
      birthDate,
      eventDates: eventDates(visits, conditions, facts, drugs, procedures),
      // Into the past (`≤ 0`), the convention `buildCdmExport` expects.
      shiftDays: -pseudonymiser.shiftDays(id),
      visits,
      conditions,
      facts,
      drugs,
      procedures,
    })
  }
  return { subjects, withoutConsent, diagnosisCodesWithheld }
}
