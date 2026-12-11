import { S } from '@/i18n'
import type {
  BirthRecord,
  LaborOnset,
  PerinealTearGrade,
  PlacentaDelivery,
} from '@kenelafia/domain/entities'
import { laborDurationMinutes } from '@kenelafia/domain/delivery'
import { nowIso } from '@/core/clock'
import { conceptLabel } from '@/clinical/conceptNames'
import { getValueSet } from '@/clinical/registry'

export function laborOnsetLabel(onset: LaborOnset): string {
  if (onset === 'induced') return S.delivery.laborOnsetInduced
  if (onset === 'cesarean-before-labor') return S.delivery.laborOnsetCesarean
  return S.delivery.laborOnsetSpontaneous
}

export function birthOutcomeLabel(outcome: BirthRecord['outcome']): string {
  if (outcome === 'stillbirth-fresh') return S.delivery.outcomeStillFresh
  if (outcome === 'stillbirth-macerated') return S.delivery.outcomeStillMacerated
  return S.delivery.outcomeLive
}

export function placentaDeliveryLabel(kind: PlacentaDelivery): string {
  if (kind === 'directed') return S.delivery.placentaDirected
  if (kind === 'manual') return S.delivery.placentaManual
  return S.delivery.placentaSpontaneous
}

export function perinealTearLabel(grade: PerinealTearGrade): string {
  if (grade === 1) return S.delivery.perinealTear1
  if (grade === 2) return S.delivery.perinealTear2
  if (grade === 3) return S.delivery.perinealTear3
  return S.delivery.perinealTear4
}

export function deliveryModeLabel(code: string | undefined): string | undefined {
  if (!code) return undefined
  const vs = getValueSet('VS_MODE_ACCOUCHEMENT')
  const answer = vs?.answers.find((a) => a.code === code)
  return answer ? conceptLabel(answer) : code
}

/**
 * Elapsed labour as a display string ("31 h 48 min") — raw duration, never a clinical threshold
 * (§7). Written beside the "in labour" status, so it does not repeat it.
 */
export function formatLaborDuration(
  onsetIso: string | undefined,
  atIso: string = nowIso(),
): string | undefined {
  const mins = laborDurationMinutes({ laborOnsetAt: onsetIso, deliveredAt: atIso })
  if (mins == null) return undefined
  const h = Math.floor(mins / 60)
  const m = mins % 60
  return S.delivery.durationHoursMinutes(h, m)
}
