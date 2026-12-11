/**
 * ABO blood group helpers. The four determined groups are self-labelling universal codes
 * (A/B/AB/O); `unknown` is the "not determined" sentinel. There is no i18n label to resolve for the
 * codes — only validation and a defensive normaliser for values arriving from a form field or a
 * legacy free-text record.
 *
 * ⛔ §7: nothing here reasons about transfusion COMPATIBILITY — that is medical logic requiring a
 * qualified health professional. See {@link AboGroup}.
 */
import type { AboGroup } from './entities'

/** The four DETERMINED groups, in the order a form offers them (the `unknown` sentinel is separate). */
export const ABO_GROUPS = ['A', 'B', 'AB', 'O'] as const satisfies readonly AboGroup[]

/**
 * Coerce a form input or a legacy free-text value to a DETERMINED `AboGroup`, or `undefined` when it
 * does not map cleanly. Trims and upper-cases (so "o", " A " become 'O'/'A'). It deliberately does
 * NOT split a combined "O+" into group + rhesus (rhesus is a separate field, and guessing which half
 * a legacy string meant would silently drop the other), and it never returns the `unknown` sentinel —
 * an unrecognised value is simply re-entered rather than half-invented.
 */
export function normalizeBloodGroup(raw: string | undefined | null): AboGroup | undefined {
  if (raw == null) return undefined
  const up = raw.trim().toUpperCase()
  return (ABO_GROUPS as readonly string[]).includes(up) ? (up as AboGroup) : undefined
}
