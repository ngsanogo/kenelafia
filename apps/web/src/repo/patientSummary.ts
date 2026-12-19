import type { KenelafiaDB } from '@/repo/db/schema'
import type { Repositories } from './repositories'
import type { PatientVitalsSummary, VitalSummaryField } from '@kenelafia/domain/vitalsSummary'
import type { Encounter } from '@kenelafia/domain/entities'
import { readableEncounters } from '@kenelafia/domain/sensitiveEncounter'
import {
  encounterObservations,
  listEncounters,
  observationSeries,
  type EncounterListAccess,
} from './clinical'
import { answerLabel, diagnosisIcd10, getConcept, isDiagnosisConcept } from '@/clinical/registry'
import { mergedAliasIds } from './patients'

/** Codes read as their latest value on their own. */
const SINGLE_CODES = {
  poids: 'poids',
  taille: 'taille',
  'frequence-cardiaque': 'frequenceCardiaque',
  temperature: 'temperature',
  spo2: 'spo2',
} as const satisfies Record<string, VitalSummaryField>

function bmi(weightKg: number, heightCm: number): number | undefined {
  if (!(heightCm > 0) || !(weightKg > 0)) return undefined
  const m = heightCm / 100
  return Math.round((weightKg / (m * m)) * 10) / 10
}

/** A recorded number of the patient, as the summary reads it. */
interface Reading {
  value: number
  at: string
  encounterId: string
}

/** Visits that still hold more than one active reading of this concept. */
function concurrentOnVisit(readings: Reading[]): Set<string> {
  const byVisit = new Map<string, number>()
  for (const r of readings) byVisit.set(r.encounterId, (byVisit.get(r.encounterId) ?? 0) + 1)
  return new Set([...byVisit].filter(([, n]) => n > 1).map(([id]) => id))
}

/** Entered (not derived), numeric, still valid readings of one concept, most recent first. */
async function readings(
  db: KenelafiaDB,
  repos: Repositories,
  patientId: string,
  code: string,
): Promise<Reading[]> {
  return (await observationSeries(db, repos, patientId, code))
    .filter((o) => !o.derived && o.status !== 'entered-in-error' && typeof o.value === 'number')
    .map((o) => ({ value: o.value as number, at: o.effectiveDateTime, encounterId: o.encounterId }))
    .reverse()
}

/**
 * The most recent pair of readings taken in the same visit (weight with height, systolic with
 * diastolic), so a computed BMI or a "128/82" never joins figures from two different days.
 */
function latestPair(first: Reading[], second: Reading[]): [Reading, Reading] | undefined {
  const byVisit = new Map<string, Reading>()
  for (const r of second) if (!byVisit.has(r.encounterId)) byVisit.set(r.encounterId, r)
  for (const r of first) {
    const other = byVisit.get(r.encounterId)
    if (other) return [r, other]
  }
  return undefined
}

/**
 * The latest vitals of the patient (all programmes), each with the date it was taken. BMI is
 * computed from the weight and height of a single visit, never mixing the latest weight with a
 * height taken on a different day; blood pressure is likewise read from one visit.
 */
export async function latestPatientVitals(
  db: KenelafiaDB,
  repos: Repositories,
  patientId: string,
): Promise<PatientVitalsSummary> {
  const out: PatientVitalsSummary = {}
  const takenAt: Partial<Record<VitalSummaryField, string>> = {}
  const concurrent = new Set<string>()

  const series = new Map<string, Reading[]>()
  for (const code of [...Object.keys(SINGLE_CODES), 'ta-systolique', 'ta-diastolique']) {
    series.set(code, await readings(db, repos, patientId, code))
  }

  for (const [code, field] of Object.entries(SINGLE_CODES)) {
    const list = series.get(code) ?? []
    const latest = list[0]
    if (!latest) continue
    out[field] = latest.value
    takenAt[field] = latest.at
    if (concurrentOnVisit(list).has(latest.encounterId)) concurrent.add(code)
  }

  const body = latestPair(series.get('poids') ?? [], series.get('taille') ?? [])
  const imc = body ? bmi(body[0].value, body[1].value) : undefined
  if (body && imc != null) {
    out.imc = imc
    takenAt.imc = body[0].at
  }

  const bp = latestPair(series.get('ta-systolique') ?? [], series.get('ta-diastolique') ?? [])
  if (bp) {
    out.taSystolique = bp[0].value
    out.taDiastolique = bp[1].value
    takenAt.taSystolique = bp[0].at
    takenAt.taDiastolique = bp[1].at
    const sysList = series.get('ta-systolique') ?? []
    const diaList = series.get('ta-diastolique') ?? []
    if (concurrentOnVisit(sysList).has(bp[0].encounterId)) concurrent.add('ta-systolique')
    if (concurrentOnVisit(diaList).has(bp[1].encounterId)) concurrent.add('ta-diastolique')
  }

  const dates = Object.values(takenAt).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
  if (dates.length > 0) {
    out.recordedAt = dates[dates.length - 1]
    out.takenAt = takenAt
  }
  if (concurrent.size > 0)
    out.concurrentConcepts = [...concurrent].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
  return out
}

/**
 * Count of finished consultations for a patient (merged aliases included). `status` is sealed, so
 * rows must be hydrated before filtering — filtering the raw row would compare against
 * `undefined` and undercount.
 */
export async function countFinishedEncounters(
  db: KenelafiaDB,
  repos: Repositories,
  patientId: string,
): Promise<number> {
  const aliasIds = await mergedAliasIds(db, patientId)
  let n = 0
  for (const id of aliasIds) {
    const rows = await db.encounters.where('[del+patientId]').equals([0, id]).toArray()
    const hydrated = await repos.encounters.hydrateRows(rows)
    n += hydrated.filter((e) => e?.status === 'finished').length
  }
  return n
}

/**
 * Start of each patient's most recent non-cancelled visit, keyed by patient id, for the register's
 * "last visit" column. A patient with no such visit is absent from the map.
 *
 * Reads in bulk for a full page of the register rather than per-patient: one query to resolve merge
 * aliases, one for all visits. `periodStart` is cleartext so sorting runs on raw rows, but `status`
 * is sealed, so each visit is hydrated newest-first, decrypting an older visit only when a
 * patient's newest one turns out cancelled.
 */
export async function lastVisitStarts(
  db: KenelafiaDB,
  repos: Repositories,
  patientIds: readonly string[],
  access: EncounterListAccess,
): Promise<Map<string, string>> {
  // Every record id → the register's patient it belongs to (itself, or the survivor of a merge).
  const ownerOf = new Map<string, string>(patientIds.map((id) => [id, id]))
  let frontier = [...patientIds]
  while (frontier.length > 0) {
    const aliases = await db.patients.where('mergedInto').anyOf(frontier).toArray()
    frontier = []
    for (const alias of aliases) {
      const owner = alias.mergedInto ? ownerOf.get(alias.mergedInto) : undefined
      if (owner == null || ownerOf.has(alias.id)) continue
      ownerOf.set(alias.id, owner)
      frontier.push(alias.id)
    }
  }

  const rows = await db.encounters
    .where('[del+patientId]')
    .anyOf([...ownerOf.keys()].map((id) => [0, id]))
    .toArray()
  // Newest first per patient; the id breaks ties so the order is deterministic.
  const pending = new Map<string, Encounter[]>()
  for (const row of readableEncounters(rows, access.mayReadSensitive)) {
    const owner = ownerOf.get(row.patientId)
    if (owner == null) continue
    pending.set(owner, [...(pending.get(owner) ?? []), row])
  }
  for (const list of pending.values()) {
    list.sort((a, b) =>
      a.periodStart !== b.periodStart ? (a.periodStart < b.periodStart ? 1 : -1) : a.id < b.id ? -1 : 1,
    )
  }

  const out = new Map<string, string>()
  while (pending.size > 0) {
    const owners = [...pending.keys()]
    const newest = owners.map((owner) => pending.get(owner)![0])
    const hydrated = await repos.encounters.hydrateRows(newest)
    owners.forEach((owner, i) => {
      const visit = hydrated[i]
      const rest = pending.get(owner)!.slice(1)
      if (visit && visit.status !== 'cancelled') {
        out.set(owner, visit.periodStart)
        pending.delete(owner)
      } else if (rest.length > 0) pending.set(owner, rest)
      else pending.delete(owner)
    })
  }
  return out
}

/** What the chart's summary says of the last finished visit. */
export interface LastVisitSummary {
  encounter: Encounter
  /** The motive as typed. */
  motive?: string
  /** Coded diagnoses, "label · ICD-10". */
  diagnoses: string[]
  /** The plan as typed (conduite à tenir). */
  plan?: string
}

/**
 * The patient's last FINISHED visit, with its motive, coded diagnoses and plan — the "last visit"
 * line of the chart summary. `undefined` when no visit was finished.
 */
export async function lastFinishedVisit(
  db: KenelafiaDB,
  repos: Repositories,
  patientId: string,
  access?: EncounterListAccess,
): Promise<LastVisitSummary | undefined> {
  const last = (await listEncounters(db, repos, patientId, undefined, access)).find(
    (e) => e.status === 'finished',
  )
  if (!last) return undefined
  const facts = (await encounterObservations(db, repos, last.id)).filter(
    (o) => o.status !== 'entered-in-error',
  )
  const text = (code: string) => {
    const v = facts.filter((o) => o.conceptCode === code).at(-1)?.value
    return typeof v === 'string' && v.trim() ? v.trim() : undefined
  }
  const diagnoses: string[] = []
  for (const o of facts) {
    if (!isDiagnosisConcept(o.conceptCode)) continue
    const answerSet = getConcept(o.conceptCode)?.answerSet
    for (const code of Array.isArray(o.value) ? o.value : [o.value]) {
      if (typeof code !== 'string' || !answerSet) continue
      const icd10 = diagnosisIcd10(o.conceptCode, code)
      const label = answerLabel(answerSet, code)
      diagnoses.push(icd10 ? `${label} · ${icd10}` : label)
    }
  }
  return {
    encounter: last,
    motive: text('motif-consultation'),
    diagnoses,
    plan: text('conduite-a-tenir'),
  }
}
