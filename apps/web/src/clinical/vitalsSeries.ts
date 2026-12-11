import type { Encounter, Observation } from '@kenelafia/domain/entities'
import { CONCEPTS, getConcept } from './registry'
import { conceptShortLabel } from './conceptNames'

/**
 * Longitudinal VITALS series at PATIENT level (all visits) — core chart data: patient trajectory at a
 * glance (weight, height, BP, pulse, BMI, temperature…). PURE and testable. Unlike pregnancy flowsheet,
 * INCLUDES derived values (BMI) and spans ALL visits (not just one pregnancy). SSOT for
 * `PatientTrendsPanel`.
 */

interface VitalPoint {
  /** Visit clinical date 'YYYY-MM-DD' (x-axis label). */
  date: string
  value: number
  /** Real-scale x-axis: day-epoch of date (visits unevenly spaced). */
  x: number
}

export interface VitalSeries {
  kind?: 'single'
  conceptCode: string
  label: string
  unit?: string
  /** Chronological points (≥ 2). */
  points: VitalPoint[]
}

export const BP_SYSTOLIC_CODE = 'ta-systolique'
export const BP_DIASTOLIC_CODE = 'ta-diastolique'

/** Combined SBP+DBP chart. It carries no label: the screen titles it from the UI locale. */
export interface BloodPressureSeries {
  kind: 'blood-pressure'
  unit: string
  /** Visits aligned SBP+DBP (≥ 2). */
  points: { date: string; x: number; systolic: number; diastolic: number }[]
}

export type PatientVitalChart = VitalSeries | BloodPressureSeries

export function isBloodPressureSeries(chart: PatientVitalChart): chart is BloodPressureSeries {
  return chart.kind === 'blood-pressure'
}

export function isVitalSeries(chart: PatientVitalChart): chart is VitalSeries {
  return !isBloodPressureSeries(chart)
}

const CONCEPT_ORDER = new Map(CONCEPTS.map((c, i) => [c.code, i]))

/**
 * Concepts charted as another: the antenatal form records the pulse (`pouls`), the vitals and
 * general forms the heart rate (`frequence-cardiaque`) — at a consultation both are the beats per
 * minute taken at the visit. One chart, under the heart rate; at a visit holding both, the heart
 * rate wins.
 */
const CHARTED_AS: Readonly<Record<string, string>> = { pouls: 'frequence-cardiaque' }

/**
 * Builds one series per NUMERIC concept measured ≥ 2 times, ordered like dictionary (universal vitals
 * first). One value per visit (visit date is authoritative); duplicate on same visit → most recent wins.
 */
export function buildPatientVitals(
  encounters: Encounter[],
  observations: Observation[],
): PatientVitalChart[] {
  // Date of each non-cancelled visit (point x-axis = ITS visit date, not entry time).
  const encDate = new Map<string, string>()
  const cancelled = new Set<string>()
  for (const e of encounters) {
    if (e.status === 'cancelled') cancelled.add(e.id)
    else if (e.periodStart) encDate.set(e.id, e.periodStart.slice(0, 10))
  }

  // Per concept: at most one point per visit (tie-break by effectiveDateTime then id → deterministic).
  const byConcept = new Map<string, Map<string, { point: VitalPoint; tie: string }>>()
  for (const o of observations) {
    if (o.status === 'entered-in-error') continue
    if (typeof o.value !== 'number' || !Number.isFinite(o.value)) continue
    // CANCELLED visit: measure still exists (cancelEncounter does not delete observations) but must
    // NOT be charted — otherwise `effectiveDateTime` fallback would resurrect it and skew the
    // clinical trend. Exclude explicitly.
    if (o.encounterId && cancelled.has(o.encounterId)) continue
    const date =
      (o.encounterId ? encDate.get(o.encounterId) : undefined) ?? o.effectiveDateTime?.slice(0, 10)
    if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(date)) continue
    const x = Math.round(Date.parse(date) / 86_400_000)
    if (!Number.isFinite(x)) continue
    // Dedup key: one value per (concept, visit) — else by date if outside visit.
    const slot = o.encounterId ?? date
    const charted = CHARTED_AS[o.conceptCode] ?? o.conceptCode
    // An aliased reading ranks below the concept's own at the same visit ('0' < '1').
    const tie = `${charted === o.conceptCode ? 1 : 0}:${o.effectiveDateTime ?? ''}:${o.id}`
    const perSlot = byConcept.get(charted) ?? new Map<string, { point: VitalPoint; tie: string }>()
    const prev = perSlot.get(slot)
    if (!prev || prev.tie < tie) perSlot.set(slot, { point: { date, value: o.value, x }, tie })
    byConcept.set(charted, perSlot)
  }

  const series: VitalSeries[] = []
  for (const [conceptCode, perSlot] of byConcept) {
    if (perSlot.size < 2) continue // a single measurement: no curve
    const concept = getConcept(conceptCode)
    const points = [...perSlot.values()]
      .map((s) => s.point)
      .sort((a, b) => a.x - b.x || (a.date < b.date ? -1 : a.date > b.date ? 1 : 0))
    series.push({
      conceptCode,
      label: concept ? conceptShortLabel(concept) : conceptCode,
      unit: concept?.unit,
      points,
    })
  }
  const sorted = series.sort(
    (a, b) => (CONCEPT_ORDER.get(a.conceptCode) ?? 999) - (CONCEPT_ORDER.get(b.conceptCode) ?? 999),
  )
  return mergeBloodPressureIfPossible(sorted)
}

function mergeBloodPressureIfPossible(series: VitalSeries[]): PatientVitalChart[] {
  const sysIdx = series.findIndex((s) => s.conceptCode === BP_SYSTOLIC_CODE)
  const diaIdx = series.findIndex((s) => s.conceptCode === BP_DIASTOLIC_CODE)
  if (sysIdx < 0 || diaIdx < 0) return series

  const sys = series[sysIdx]
  const dia = series[diaIdx]
  const diaByX = new Map(dia.points.map((p) => [p.x, p]))
  const aligned: BloodPressureSeries['points'] = []
  for (const s of sys.points) {
    const d = diaByX.get(s.x)
    if (d?.date === s.date) {
      aligned.push({ date: s.date, x: s.x, systolic: s.value, diastolic: d.value })
    }
  }
  if (aligned.length < 2) return series

  aligned.sort((a, b) => a.x - b.x || (a.date < b.date ? -1 : a.date > b.date ? 1 : 0))
  const bp: BloodPressureSeries = {
    kind: 'blood-pressure',
    unit: sys.unit ?? dia.unit ?? 'mmHg',
    points: aligned,
  }
  const out: PatientVitalChart[] = []
  const drop = new Set([BP_SYSTOLIC_CODE, BP_DIASTOLIC_CODE])
  for (let i = 0; i < series.length; i++) {
    if (drop.has(series[i].conceptCode)) {
      if (i === Math.min(sysIdx, diaIdx)) out.push(bp)
      continue
    }
    out.push(series[i])
  }
  return out
}
