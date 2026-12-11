import { THRESHOLDS, CPN_CONTENT_VERSION } from './cpnContent'
import type { AlertLevel, ThresholdPredicate } from './types'
import { maternalAgeYears } from './obstetric'
import { ageYears } from '@kenelafia/domain/birthDate'
import type { AdministrativeGender } from '@kenelafia/domain/entities'
import { applicableThresholds, type ThresholdContext } from './thresholdScope'

/**
 * ALERT THRESHOLD engine — evaluated LOCALLY from the VERSIONED pack.
 * ⚠️ Content "TO BE VALIDATED BY A CLINICIAN".
 *
 * Locale-free: coded/composite/info alerts carry `messageKey` / `sourceKey` (keys under
 * `S.clinical.alerts`). The banner resolves them. Threshold hits keep pack French in `message` /
 * `source` because that text is signed clinical content.
 */

export interface Alert {
  conceptCode: string
  level: AlertLevel
  contentVersion: string
  /** Key under `S.clinical.alerts` for coded / composite / info rules. */
  messageKey?: string
  messageParams?: Record<string, string | number>
  /** Key under `S.clinical.alerts` for the rule provenance line. */
  sourceKey?: string
  /** Pack French rule text (threshold rules from the signed clinical pack). */
  message?: string
  /** Pack French source (threshold rules). */
  source?: string
}

export interface AlertContext {
  /** Patient birth date (for maternal age). */
  birthDate?: string
  /** Visit reference date. */
  atIso?: string
  /** Administrative sex, for thresholds guarded by a `criteria` on `$sex`. */
  sex?: AdministrativeGender
  /**
   * Pregnant: an OPEN pregnancy record exists, or the visit belongs to one. Antenatal thresholds and
   * the maternal-age factor apply only when this is `true`; anyone else gets the general ones.
   */
  pregnant?: boolean
}

/** Evaluates a signed numeric predicate. Shared with derived indicators (SNIS) so the report and the alert read one comparator. */
export function testPredicate(p: ThresholdPredicate, v: number): boolean {
  switch (p.op) {
    case '>=':
      return v >= p.value
    case '>':
      return v > p.value
    case '<=':
      return v <= p.value
    case '<':
      return v < p.value
    case '==':
      return v === p.value
    case '!=':
      return v !== p.value
  }
}

/**
 * Dipstick severity order (proteinuria, glycosuria). Clinical DATA → included in signed pack
 * fingerprint (contentPackSource), because relative severity affects alerts.
 */
export const DIPSTICK_ORDER = ['NEGATIF', 'TRACES', 'UN_PLUS', 'DEUX_PLUS', 'TROIS_PLUS', 'QUATRE_PLUS']

/**
 * Threshold VALUES for composite/info rules, and the gestational-age gates of two coded rules.
 * Extracted as a DATA table to enter the signed pack fingerprint: changing these values (e.g.
 * preeclampsia threshold 140/90 → 900/900) changes contentHash and requires re-signature.
 * Comparison STRUCTURE below stays application code (integrity = bundle). The signed rule text of
 * each one names these numbers, and `alerts.test.ts` holds the two equal. TO BE VALIDATED.
 *
 * The fundal-height window is McDonald's rule range, 20–36 weeks: before 20 weeks the fundus is
 * not measured with a tape, and after 36 weeks engagement makes the height plateau, so a
 * discordance there says little. ⛔ §7.1 — window and tolerance await a clinician
 * (`docs/clinical-thresholds-to-validate.md`).
 */
export const COMPOSITE_ALERT_PARAMS: {
  preeclampsiaSystolic: number
  preeclampsiaDiastolic: number
  preeclampsiaProteinuria: string
  huAgSaMin: number
  huAgSaMax: number
  huAgToleranceCm: number
  fetalHeartAbsentFromSa: number
  fetalMovementsAbsentFromSa: number
  bmiLow: number
  bmiHigh: number
  maternalAgeLow: number
  maternalAgeHigh: number
  grandeMultipariteGestite: number
} = {
  preeclampsiaSystolic: 140,
  preeclampsiaDiastolic: 90,
  preeclampsiaProteinuria: 'DEUX_PLUS',
  huAgSaMin: 20,
  huAgSaMax: 36,
  huAgToleranceCm: 3,
  fetalHeartAbsentFromSa: 12,
  fetalMovementsAbsentFromSa: 20,
  bmiLow: 18.5,
  bmiHigh: 30,
  maternalAgeLow: 18,
  maternalAgeHigh: 35,
  grandeMultipariteGestite: 5,
}

const dipstickAtLeast = (v: unknown, min: string) =>
  typeof v === 'string' &&
  DIPSTICK_ORDER.indexOf(v) >= DIPSTICK_ORDER.indexOf(min) &&
  DIPSTICK_ORDER.includes(v)

const CODED_RULES: {
  conceptCode: string
  level: AlertLevel
  messageKey: string
  triggered: (v: unknown, ctx: AlertContext, all: Record<string, unknown>) => boolean
}[] = [
  {
    conceptCode: 'signes-danger',
    level: 'critical',
    messageKey: 'signesDanger',
    triggered: (v) => Array.isArray(v) && v.some((x) => x !== 'AUCUN'),
  },
  {
    conceptCode: 'bruits-coeur-foetal',
    level: 'critical',
    messageKey: 'bruitsCoeurAbsents',
    triggered: (v, _ctx, all) =>
      v === 'ABSENTS' &&
      typeof all['age-gestationnel-sa'] === 'number' &&
      all['age-gestationnel-sa'] >= COMPOSITE_ALERT_PARAMS.fetalHeartAbsentFromSa,
  },
  {
    conceptCode: 'serologie-vih',
    level: 'critical',
    messageKey: 'vihPositif',
    triggered: (v) => v === 'POSITIF',
  },
  {
    conceptCode: 'proteinurie',
    level: 'warning',
    messageKey: 'proteinurie',
    triggered: (v) => dipstickAtLeast(v, 'UN_PLUS'),
  },
  {
    conceptCode: 'syphilis-rpr',
    level: 'warning',
    messageKey: 'rprPositif',
    triggered: (v) => v === 'POSITIF',
  },
  {
    conceptCode: 'syphilis-tpha',
    level: 'warning',
    messageKey: 'tphaPositif',
    triggered: (v) => v === 'POSITIF',
  },
  {
    conceptCode: 'antigene-hbs',
    level: 'warning',
    messageKey: 'aghbsPositif',
    triggered: (v) => v === 'POSITIF',
  },
  {
    conceptCode: 'rhesus',
    level: 'warning',
    messageKey: 'rhesusNegatif',
    triggered: (v) => v === 'RH_NEGATIF',
  },
  {
    conceptCode: 'oedemes',
    level: 'warning',
    messageKey: 'oedemes',
    triggered: (v) => v === 'GENERALISES',
  },
  {
    conceptCode: 'paleur-conjonctivale',
    level: 'warning',
    messageKey: 'paleurSevere',
    triggered: (v) => v === 'SEVERE',
  },
  {
    conceptCode: 'mouvements-actifs-foetaux',
    level: 'warning',
    messageKey: 'mafAbsents',
    triggered: (v, _ctx, all) =>
      v === 'NON_PERCUS' &&
      typeof all['age-gestationnel-sa'] === 'number' &&
      all['age-gestationnel-sa'] >= COMPOSITE_ALERT_PARAMS.fetalMovementsAbsentFromSa,
  },
  {
    conceptCode: 'electrophorese-hb',
    level: 'warning',
    messageKey: 'drepanocytose',
    triggered: (v) => v === 'SS' || v === 'SC',
  },
  {
    conceptCode: 'glycosurie',
    level: 'warning',
    messageKey: 'glycosurie',
    triggered: (v) => dipstickAtLeast(v, 'UN_PLUS'),
  },
]

/**
 * DECLARATIVE projection of coded rules (concept, severity level, messageKey) — DATA portion of coded
 * alerts, included in signed pack fingerprint. Changing severity (e.g. `critical` → `info`) or
 * messageKey is detected. `triggered` PREDICATE (firing logic) stays application code, outside
 * fingerprint (integrity = app bundle).
 */
export const CODED_RULE_DESCRIPTORS: {
  conceptCode: string
  level: AlertLevel
  messageKey: string
}[] = CODED_RULES.map(({ conceptCode, level, messageKey }) => ({ conceptCode, level, messageKey }))

const LEVEL_RANK: Record<AlertLevel, number> = { critical: 0, warning: 1, info: 2 }

function compositeAlerts(values: Record<string, unknown>): Alert[] {
  const P = COMPOSITE_ALERT_PARAMS
  const out: Alert[] = []
  const pas = values['ta-systolique']
  const pad = values['ta-diastolique']
  const prot = values.proteinurie
  if (
    typeof pas === 'number' &&
    pas >= P.preeclampsiaSystolic &&
    typeof pad === 'number' &&
    pad >= P.preeclampsiaDiastolic &&
    dipstickAtLeast(prot, P.preeclampsiaProteinuria)
  ) {
    out.push({
      conceptCode: 'proteinurie',
      level: 'critical',
      messageKey: 'preeclampsia',
      sourceKey: 'compositePreeclampsiaSource',
      contentVersion: CPN_CONTENT_VERSION,
    })
  }
  const sa = values['age-gestationnel-sa']
  const hu = values['hauteur-uterine']
  if (
    typeof sa === 'number' &&
    sa >= P.huAgSaMin &&
    sa <= P.huAgSaMax &&
    typeof hu === 'number' &&
    Math.abs(hu - sa) > P.huAgToleranceCm
  ) {
    out.push({
      conceptCode: 'hauteur-uterine',
      level: 'warning',
      messageKey: 'huAgDiscordance',
      messageParams: { hu, sa },
      sourceKey: 'huAgSource',
      contentVersion: CPN_CONTENT_VERSION,
    })
  }
  return out
}

function infoAlerts(values: Record<string, unknown>, ctx: AlertContext): Alert[] {
  const P = COMPOSITE_ALERT_PARAMS
  const out: Alert[] = []
  const imc = values.imc
  if (typeof imc === 'number') {
    if (imc < P.bmiLow)
      out.push({
        conceptCode: 'imc',
        level: 'info',
        messageKey: 'imcLow',
        messageParams: { imc },
        source: 'OMS',
        contentVersion: CPN_CONTENT_VERSION,
      })
    if (imc >= P.bmiHigh)
      out.push({
        conceptCode: 'imc',
        level: 'info',
        messageKey: 'imcHigh',
        messageParams: { imc },
        source: 'OMS',
        contentVersion: CPN_CONTENT_VERSION,
      })
  }
  // Maternal age is a risk factor OF A PREGNANCY, not of age alone: gated on `ctx.pregnant` so it
  // never fires for a non-pregnant patient.
  if (ctx.pregnant === true && ctx.birthDate && ctx.atIso) {
    const age = maternalAgeYears(ctx.birthDate, ctx.atIso)
    if (age != null && (age < P.maternalAgeLow || age >= P.maternalAgeHigh)) {
      out.push({
        conceptCode: 'date-naissance',
        level: 'info',
        messageKey: 'maternalAge',
        messageParams: { age },
        source: 'OMS',
        contentVersion: CPN_CONTENT_VERSION,
      })
    }
  }
  const g = values.gestite
  if (typeof g === 'number' && g >= P.grandeMultipariteGestite) {
    out.push({
      conceptCode: 'gestite',
      level: 'info',
      messageKey: 'grandeMultiparite',
      sourceKey: 'clinicalUsageSource',
      contentVersion: CPN_CONTENT_VERSION,
    })
  }
  return out
}

/** Evaluates clinical alerts, most severe first (critical → warning → info). */
export function evaluateAlerts(values: Record<string, unknown>, ctx: AlertContext = {}): Alert[] {
  const alerts: Alert[] = []
  const at = ctx.atIso ? new Date(ctx.atIso) : new Date()
  const gestationalWeeks = values['age-gestationnel-sa']
  const scope: ThresholdContext = {
    ageYears: ctx.birthDate ? ageYears(ctx.birthDate, at) : undefined,
    sex: ctx.sex,
    pregnant: ctx.pregnant,
    // Read off the visit's own values rather than asked of the caller: the gestational age is
    // already derived there, and a second source would be a second chance to disagree.
    gestationalWeeks: typeof gestationalWeeks === 'number' ? gestationalWeeks : undefined,
  }

  for (const t of applicableThresholds(THRESHOLDS, scope)) {
    if (!t.predicate) continue
    const v = values[t.conceptCode]
    if (typeof v === 'number' && testPredicate(t.predicate, v)) {
      alerts.push({
        conceptCode: t.conceptCode,
        level: t.level,
        message: t.rule,
        source: t.source,
        contentVersion: CPN_CONTENT_VERSION,
      })
    }
  }

  for (const rule of CODED_RULES) {
    if (rule.triggered(values[rule.conceptCode], ctx, values)) {
      alerts.push({
        conceptCode: rule.conceptCode,
        level: rule.level,
        messageKey: rule.messageKey,
        sourceKey: 'codedRuleSource',
        contentVersion: CPN_CONTENT_VERSION,
      })
    }
  }

  alerts.push(...compositeAlerts(values))
  alerts.push(...infoAlerts(values, ctx))

  return alerts.sort((a, b) => LEVEL_RANK[a.level] - LEVEL_RANK[b.level])
}

/** Suggests risk level from alerts (excluding info). */
export function suggestRiskLevel(alerts: Alert[]): 'BAS' | 'ELEVE' | null {
  const serious = alerts.filter((a) => a.level !== 'info')
  if (serious.some((a) => a.level === 'critical')) return 'ELEVE'
  if (serious.length >= 2) return 'ELEVE'
  if (serious.length === 1) return 'ELEVE'
  return null
}
