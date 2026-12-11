/**
 * Bridge from the signed clinical content pack into the pure prescription-safety engine.
 *
 * The pack projects the drug families of each rule + severity (tamper-evident). Display labels stay on the domain
 * table keyed by `code` so a re-signed pack without a label still renders something usable.
 * Call sites that evaluate interactions must go through this helper — never import
 * `DRUG_INTERACTIONS` directly when the pack is the go-live SSOT.
 */
import { DRUG_INTERACTIONS, type DrugInteractionDef } from '@kenelafia/domain/reference/drugInteractions'
import { contentPackSource } from './registry'

/** Interaction rules as the signed pack projects them, with domain labels for display. */
export function signedDrugInteractions(): readonly DrugInteractionDef[] {
  const byCode = new Map(DRUG_INTERACTIONS.map((r) => [r.code, r] as const))
  return contentPackSource().drugInteractions.map((r) => {
    const local = byCode.get(r.code)
    return {
      code: r.code,
      frLabel: local?.frLabel ?? r.code,
      classesA: r.classesA,
      classesB: r.classesB,
      severity: r.severity,
    }
  })
}
