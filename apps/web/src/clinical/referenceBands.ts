import { thresholdsFor } from './registry'
import { applicableThresholds, type ThresholdContext } from './thresholdScope'
import type { ThresholdClass, ThresholdDef } from './types'

/** Indicative "normal zone" for trend charts — derived from signed clinical thresholds. */
export interface ReferenceBand {
  low?: number
  high?: number
}

/** Patient context selecting which signed bounds apply (age window + `criteria`). */
export type ReferenceBandContext = ThresholdContext

const UPPER_ABNORMAL_OPS = new Set(['>=', '>'])
const LOWER_ABNORMAL_OPS = new Set(['<=', '<'])

function mildestBound(
  thresholds: ThresholdDef[],
  cls: ThresholdClass,
  ops: Set<string>,
  keep: (a: number, b: number) => number,
): number | undefined {
  let out: number | undefined
  for (const t of thresholds) {
    if (t.class !== cls || !t.predicate || !ops.has(t.predicate.op)) continue
    out = out == null ? t.predicate.value : keep(out, t.predicate.value)
  }
  return out
}

/**
 * Reference interval edge: prefer `normal` class per direction; else mildest `critical` on that side.
 */
function bandFromThresholds(applicable: ThresholdDef[]): ReferenceBand | undefined {
  const high =
    mildestBound(applicable, 'normal', UPPER_ABNORMAL_OPS, Math.min) ??
    mildestBound(applicable, 'critical', UPPER_ABNORMAL_OPS, Math.min)
  const low =
    mildestBound(applicable, 'normal', LOWER_ABNORMAL_OPS, Math.max) ??
    mildestBound(applicable, 'critical', LOWER_ABNORMAL_OPS, Math.max)
  if (high == null && low == null) return undefined
  return {
    ...(low != null ? { low } : {}),
    ...(high != null ? { high } : {}),
  }
}

/**
 * Chart "normal zone" from signed thresholds (`normal` class first). Undefined when none apply
 * (e.g. paediatric patient until validated bands exist). TO BE VALIDATED BY A CLINICIAN (§7).
 */
export function referenceBandFor(
  conceptCode: string,
  ctx: ReferenceBandContext = {},
): ReferenceBand | undefined {
  return bandFromThresholds(applicableThresholds(thresholdsFor(conceptCode), ctx))
}
