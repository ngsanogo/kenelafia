import { Info } from 'lucide-react'
import { Alert } from '@/ui/common/primitives'
import { S } from '@/i18n'

/**
 * §7-honest scope of the prescribing safety barrier.
 *
 * Shown on the prescription screen so a prescriber knows what is cross-checked offline, what is
 * draft clinical content awaiting validation, and that interaction findings warn on a curated subset
 * only — never implying that unlisted pairs are safe.
 */
export function PrescriptionSafetyScope() {
  return (
    <Alert tone="info" icon={<Info size={16} aria-hidden />}>
      <p className="text-sm font-semibold text-ink">{S.prescription.safetyScopeTitle}</p>
      <p className="mt-1 text-sm text-ink">{S.prescription.safetyScopeBody}</p>
    </Alert>
  )
}
