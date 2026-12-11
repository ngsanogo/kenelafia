import type { AlertLevel } from './types'
import { evaluateAlerts, type Alert, type AlertContext } from './alerts'
import type { PatientVitalsSummary } from '@kenelafia/domain/vitalsSummary'

/**
 * STOP POINT §7 (medical logic) — TO BE VALIDATED BY A CLINICIAN.
 * Banner coloring reuses signed adult/pregnancy thresholds from `evaluateAlerts`; not validated for
 * paediatrics (no pediatric thresholds → no color) or adult SpO2/HR (no threshold → no color).
 * Adjunct only — numeric values stay visible; do not add thresholds here without validation.
 */

const LEVEL_RANK: Record<AlertLevel, number> = { critical: 0, warning: 1, info: 2 }

export function vitalsSummaryToValues(vitals: PatientVitalsSummary): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  if (vitals.poids != null) out.poids = vitals.poids
  if (vitals.taille != null) out.taille = vitals.taille
  if (vitals.imc != null) out.imc = vitals.imc
  if (vitals.taSystolique != null) out['ta-systolique'] = vitals.taSystolique
  if (vitals.taDiastolique != null) out['ta-diastolique'] = vitals.taDiastolique
  if (vitals.frequenceCardiaque != null) out['frequence-cardiaque'] = vitals.frequenceCardiaque
  if (vitals.temperature != null) out.temperature = vitals.temperature
  if (vitals.spo2 != null) out.spo2 = vitals.spo2
  return out
}

/** Worst alert per concept (critical before warning before info), with message and source kept. */
export function vitalAlertsByConcept(
  vitals: PatientVitalsSummary,
  ctx: AlertContext = {},
): Map<string, Alert> {
  const values = vitalsSummaryToValues(vitals)
  if (Object.keys(values).length === 0) return new Map()
  const alerts = evaluateAlerts(values, {
    ...ctx,
    atIso: ctx.atIso ?? vitals.recordedAt,
  })
  const map = new Map<string, Alert>()
  for (const a of alerts) {
    const prev = map.get(a.conceptCode)
    if (prev == null || LEVEL_RANK[a.level] < LEVEL_RANK[prev.level]) {
      map.set(a.conceptCode, a)
    }
  }
  return map
}

export function vitalAlertLevels(
  vitals: PatientVitalsSummary,
  ctx: AlertContext = {},
): Map<string, AlertLevel> {
  const map = new Map<string, AlertLevel>()
  for (const [code, alert] of vitalAlertsByConcept(vitals, ctx)) {
    map.set(code, alert.level)
  }
  return map
}

export function bloodPressureAlertLevel(levels: Map<string, AlertLevel>): AlertLevel | undefined {
  const sys = levels.get('ta-systolique')
  const dia = levels.get('ta-diastolique')
  if (sys == null && dia == null) return undefined
  if (sys == null) return dia
  if (dia == null) return sys
  return LEVEL_RANK[sys] <= LEVEL_RANK[dia] ? sys : dia
}

/** Prefer the worse of systolic / diastolic so the summary shows one BP why-line. */
export function bloodPressureAlert(byConcept: Map<string, Alert>): Alert | undefined {
  const sys = byConcept.get('ta-systolique')
  const dia = byConcept.get('ta-diastolique')
  if (sys == null) return dia
  if (dia == null) return sys
  return LEVEL_RANK[sys.level] <= LEVEL_RANK[dia.level] ? sys : dia
}
