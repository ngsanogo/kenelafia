import {
  ACCEPTED_VERIFICATION_CONTENT_TYPES,
  MAX_VERIFICATION_DOCUMENT_BYTES,
  type VerificationDocumentKind,
} from '@kenelafia/api-contract'
import { S, fmt } from '@/i18n'

/** Label for a verification document kind (facility panel and operator desk). */
export function verificationKindLabel(kind: VerificationDocumentKind): string {
  switch (kind) {
    case 'practice_authorization':
      return S.booking.verificationKindAuthorization
    case 'professional_order':
      return S.booking.verificationKindOrder
    case 'other':
      return S.booking.verificationKindOther
  }
}

/**
 * Why the server would refuse this file, before reading it (`null` if ok). Size is checked first:
 * upload hashes the whole file in memory (`arrayBuffer` + SHA-256). Limits come from the contract.
 */
export function verificationFileProblem(file: Pick<File, 'type' | 'size'>): string | null {
  if (!ACCEPTED_VERIFICATION_CONTENT_TYPES.has(file.type)) return S.booking.verificationTypeError
  if (file.size > MAX_VERIFICATION_DOCUMENT_BYTES) {
    return fmt(S.booking.verificationTooLarge, {
      max: String(Math.floor(MAX_VERIFICATION_DOCUMENT_BYTES / (1024 * 1024))),
    })
  }
  return null
}
