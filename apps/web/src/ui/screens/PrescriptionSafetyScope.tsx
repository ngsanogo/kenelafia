import { AlertTriangle, Info } from 'lucide-react'
import { Alert } from '@/ui/common/primitives'
import { clinicalSafetyDisabled } from '@/demo/config'
import { S } from '@/i18n'

/**
 * What the prescription form checks, said once, above the lines: either the scope of the barrier,
 * never implying that an unlisted pair is safe, or that nothing is checked by the software at all.
 */
export function PrescriptionSafetyScope() {
  if (clinicalSafetyDisabled()) {
    return (
      <Alert tone="warn" icon={<AlertTriangle size={16} aria-hidden />}>
        <p className="text-sm font-semibold text-ink">{S.prescription.safetyDisabledTitle}</p>
        <p className="mt-1 text-sm text-ink">{S.prescription.safetyDisabledBody}</p>
      </Alert>
    )
  }
  return (
    <Alert tone="info" icon={<Info size={16} aria-hidden />}>
      <p className="text-sm font-semibold text-ink">{S.prescription.safetyScopeTitle}</p>
      <p className="mt-1 text-sm text-ink">{S.prescription.safetyScopeBody}</p>
    </Alert>
  )
}
