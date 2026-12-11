import { EMBEDDED_SIGNED_PACK } from './contentTrust'
import { CONTENT_HEADLINE_VERSION } from './registry'
import type { DerivationProvenance } from '@kenelafia/domain/entities'

/** Non–form-expression derivation ids (tests and export provenance). */
export const DERIVATION_RULE = {
  cpnRiskLevel: 'suggestRiskLevel(alerts)',
  cpnNextVisitDate: 'suggestNextVisitDate(lmp, visitCode, schedule)',
  cpnNextDoseDate: 'nextDoseDue(rule, lastDoseCode, lastGivenIso)',
} as const

/** Hash of the embedded signed pack, or `'unsigned'` when the build carries none. */
function embeddedContentHash(): string {
  return EMBEDDED_SIGNED_PACK?.manifest.contentHash ?? 'unsigned'
}

/**
 * Provenance stamped on derived values from the embedded pack (what this build ships), not the runtime
 * trust verdict — which rules ran stays true even when signature verification fails.
 */
export function derivationProvenance(
  rule: string,
  params?: Record<string, string>,
): DerivationProvenance {
  const out: DerivationProvenance = {
    rule,
    contentVersion: EMBEDDED_SIGNED_PACK?.manifest.contentVersion ?? CONTENT_HEADLINE_VERSION,
    contentHash: embeddedContentHash(),
  }
  if (params && Object.keys(params).length > 0) out.params = params
  return out
}
