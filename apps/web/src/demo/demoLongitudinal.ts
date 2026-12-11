import type { ObservationValue } from '@kenelafia/domain/entities'

/**
 * Deterministic longitudinal vitals for demo seeding (coherent, not noise).
 * Pure functions; clinical values are SYNTHETIC (§5).
 */

/** Minimum finished visits with vitals for trend charts (≥ 2 points). */
export const MIN_TREND_VISITS = 3

function round1(n: number): number {
  return Math.round(n * 10) / 10
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t
}

/** Target calendar day offsets from LMP for FANC-4 CPN (≈ 12 / 26 / 32 / 38 SA). */
export const CPN_DAYS_FROM_LMP = [84, 182, 224, 266] as const

export type DemoPathology = 'normal' | 'hta' | 'anemia' | 'severe'

export interface CpnVitalProfile {
  poidsStart: number
  taille: number
  taSysStart: number
  taDiaStart: number
  hbStart: number
  pathology?: DemoPathology
}

/** Coherent CPN vitals per rank (weight gain, HU rises, optional HTA/anemia arc). */
export function cpnVitalsForRank(
  rank: 1 | 2 | 3 | 4,
  profile: CpnVitalProfile,
): Record<string, ObservationValue> {
  const path = profile.pathology ?? 'normal'
  const poids = round1(profile.poidsStart + (rank - 1) * 3)
  const hu = 12 + (rank - 1) * 6 + (rank >= 3 ? 2 : 0)
  let taSys = profile.taSysStart + (rank - 1) * 2
  let taDia = profile.taDiaStart + (rank - 1) * 1
  let hb = profile.hbStart - (rank - 1) * 0.3

  if (path === 'hta' || path === 'severe') {
    taSys += (rank - 1) * 4
    taDia += (rank - 1) * 3
  }
  if (path === 'anemia' || path === 'severe') {
    hb -= (rank - 1) * 0.5
  }
  if (path === 'severe' && rank === 3) {
    taSys = 165
    taDia = 112
    hb = 8.5
  }

  const tailleM = profile.taille / 100
  const imc = round1(poids / (tailleM * tailleM))

  return {
    poids,
    taille: profile.taille,
    imc,
    'ta-systolique': Math.round(taSys),
    'ta-diastolique': Math.round(taDia),
    'hauteur-uterine': hu,
    'taux-hemoglobine': round1(Math.max(7, hb)),
    temperature: round1(36.7 + (rank - 1) * 0.05),
    pouls: 78 + rank * 3,
  }
}

export interface MgFollowUpProfile {
  poidsStart: number
  taille: number
  taSysStart: number
  taDiaStart: number
  visitIndex: number
  visitCount: number
  taTrend?: 'stable' | 'rising' | 'improving'
  febrile?: boolean
}

/** General-medicine visit vitals along a follow-up series. */
export function mgVitalsForVisit(profile: MgFollowUpProfile): Record<string, ObservationValue> {
  const t = profile.visitCount <= 1 ? 0 : profile.visitIndex / (profile.visitCount - 1)
  const trend = profile.taTrend ?? 'stable'
  let taSys = profile.taSysStart
  let taDia = profile.taDiaStart
  if (trend === 'rising') {
    taSys += profile.visitIndex * 5
    taDia += profile.visitIndex * 3
  } else if (trend === 'improving') {
    taSys -= profile.visitIndex * 4
    taDia -= profile.visitIndex * 2
  }
  const poids = round1(profile.poidsStart + lerp(-1, 1.5, t))
  const temp =
    profile.febrile && profile.visitIndex === 0
      ? 39.2
      : profile.febrile && profile.visitIndex === 1
        ? 37.8
        : 36.8
  const tailleM = profile.taille / 100
  return {
    poids,
    taille: profile.taille,
    imc: round1(poids / (tailleM * tailleM)),
    'ta-systolique': Math.round(taSys),
    'ta-diastolique': Math.round(taDia),
    temperature: round1(temp),
    pouls: 72 + profile.visitIndex * 2,
    'frequence-cardiaque': 72 + profile.visitIndex * 2,
    spo2: 97,
  }
}

export interface PediatricGrowthProfile {
  ageMonthsStart: number
  visitIndex: number
  visitCount: number
  poidsStart: number
  tailleStart: number
}

/** Synthetic growth trajectory for pediatric demo (not validated clinically). */
export function pediatricVitalsForVisit(
  profile: PediatricGrowthProfile,
): Record<string, ObservationValue> {
  const poids = round1(profile.poidsStart + profile.visitIndex * 0.55)
  const taille = Math.round(profile.tailleStart + profile.visitIndex * 1.2)
  return {
    poids,
    taille,
    temperature: round1(36.8 + (profile.visitIndex % 2) * 0.1),
    'frequence-cardiaque': 105 + profile.visitIndex * 2,
  }
}

/** Malaria follow-up: fever resolves over 3 visits. */
export function paluVitalsForVisit(
  visitIndex: number,
  base: { poids: number; taille: number },
): Record<string, ObservationValue> {
  const temps = [39.2, 37.6, 36.9]
  return {
    ...mgVitalsForVisit({
      poidsStart: base.poids,
      taille: base.taille,
      taSysStart: 104,
      taDiaStart: 64,
      visitIndex,
      visitCount: 3,
      febrile: visitIndex === 0,
    }),
    temperature: temps[visitIndex] ?? 36.8,
  }
}

/** Evenly spaced day offsets ending near `lastDelta` (negative = past). */
export function spacedVisitDeltas(count: number, lastDelta: number, spanDays: number): number[] {
  if (count <= 1) return [lastDelta]
  const start = lastDelta - spanDays
  return Array.from({ length: count }, (_, i) => Math.round(start + (i * spanDays) / (count - 1)))
}
