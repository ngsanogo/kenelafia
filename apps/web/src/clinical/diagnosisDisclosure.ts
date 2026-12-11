/**
 * Coded diagnosis disclosure barrier (§7 stop point).
 *
 * ICD-10 here is the operator's coding pack (`codingPack.ts`), candidate until the content pack is
 * clinician-approved (`contentTrust.ts`). Exporting unvalidated ICD-10 (research, identifying FHIR) presents a false
 * classification; off-device data cannot be recalled. Export paths call this gate; when false, local
 * code and FR label still flow — only standardized ICD-10 is withheld.
 */
import { isClinicalContentApproved } from './contentTrust'

/**
 * True if ICD-10 may leave the device in an export; false until pack is clinician-approved.
 */
export function mayDiscloseDiagnosisCodes(
  contentApproved: boolean = isClinicalContentApproved(),
): boolean {
  return contentApproved
}
