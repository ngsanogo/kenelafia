import { AlertOctagon } from 'lucide-react'
import { S } from '@/i18n'
import { getContentTrust } from '@/clinical/contentTrust'
import { Alert } from '@/ui/common/primitives'

/**
 * Technical integrity banner. Shown only when the bundled clinical content's signature cannot be
 * verified (altered pack or unrecognised key). A draft / unapproved pack is not a UI warning —
 * that status lives in the registry and the operator gate, not on the clinician's screen.
 */
export function ClinicalContentWarning() {
  if (!getContentTrust().integrityFailure) return null
  return (
    <Alert tone="error" role="alert" icon={<AlertOctagon size={16} aria-hidden />}>
      <span className="font-semibold">{S.clinical.contentIntegrityTitle}</span>{' '}
      {S.clinical.contentIntegrityBody}
    </Alert>
  )
}
