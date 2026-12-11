import type { BirthRecord, Delivery } from './entities'

/**
 * PURE delivery logic — counts, durations and the lossy summary projection.
 *
 * ⛔ §7 — this module deliberately embeds NO clinical threshold. There is no postpartum-haemorrhage
 * cut-off here, no partogram action line, no "act now" rule. `estimatedBloodLossMl` is recorded raw
 * and shown raw. Those thresholds are clinical content: they belong in the signed content pack,
 * validated by a qualified health professional, not hard-coded in a domain helper where nobody can
 * review or re-approve them.
 */

/** Babies born alive. */
export function liveBirths(d: Pick<Delivery, 'births'>): BirthRecord[] {
  return (d.births ?? []).filter((b) => b.outcome === 'live-birth')
}

/** Babies born dead, fresh or macerated. */
export function stillbirths(d: Pick<Delivery, 'births'>): BirthRecord[] {
  return (d.births ?? []).filter((b) => b.outcome !== 'live-birth')
}

/**
 * Labour duration in whole minutes, or `undefined` when either end is unknown.
 *
 * Returns `undefined` rather than 0 for a missing timestamp: a labour of unknown length and a labour
 * of zero minutes are different facts, and collapsing them would put impossible zeros into every
 * duration statistic.
 */
export function laborDurationMinutes(
  d: Pick<Delivery, 'laborOnsetAt' | 'deliveredAt'>,
): number | undefined {
  if (!d.laborOnsetAt || !d.deliveredAt) return undefined
  const ms = Date.parse(d.deliveredAt) - Date.parse(d.laborOnsetAt)
  if (!Number.isFinite(ms) || ms < 0) return undefined
  return Math.round(ms / 60_000)
}

/**
 * `VS_ISSUE_GROSSESSE` code summarising the delivery, for `Pregnancy.deliveryOutcome`.
 *
 * ⚠️ LOSSY BY DESIGN, and that is the whole reason `Delivery.births` exists. A twin birth where one
 * baby lived and one was stillborn cannot be one code. The rule here is "any live birth wins",
 * because the summary field's readers are counting live births; the TRUTH — both babies, each with
 * its own outcome — stays on the delivery and is what any serious analysis must read.
 */
export function summaryOutcomeCode(d: Pick<Delivery, 'births'>): string {
  const births = d.births ?? []
  if (births.length === 0) return 'NON_CONNUE'
  if (births.some((b) => b.outcome === 'live-birth')) return 'NE_VIVANT'
  if (births.some((b) => b.outcome === 'stillbirth-fresh')) return 'MORT_NE_PENDANT_TRAVAIL'
  return 'MORT_NE_AVANT_TRAVAIL'
}

/**
 * Is this set of birth rows internally coherent?
 *
 * Checks what a data-entry slip would break: duplicate or non-sequential birth order. A caller uses
 * this to refuse the write rather than store a delivery whose second twin is also "number 1" — an
 * error nobody notices until someone counts births and gets the wrong answer.
 */
export function birthOrderProblems(births: readonly BirthRecord[]): string[] {
  const problems: string[] = []
  const orders = births.map((b) => b.order)
  if (new Set(orders).size !== orders.length) problems.push('duplicate birth order')
  const expected = births.map((_, i) => i + 1).join(',')
  if ([...orders].sort((a, b) => a - b).join(',') !== expected) {
    problems.push(`birth order must be 1..${births.length}`)
  }
  return problems
}
