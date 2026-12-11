import { FileCheck } from 'lucide-react'
import { Badge, Card, type BadgeTone } from '@/ui/common/primitives'
import { S } from '@/i18n'
import { getContentTrust } from '@/clinical/contentTrust'
import { isApprovedStatus } from '@/clinical/contentPack'

/**
 * Content pack on this workstation (version, signing key, approval). Embedded so it still renders
 * offline. The clinician validation sheet (docs/clinical-content-to-validate.md) asks its reviewer
 * to check this value before signing anything.
 */
export function ClinicalContentPanel() {
  const trust = getContentTrust()
  const status = trust.status
  const approved = isApprovedStatus(status)
  const badgeTone: BadgeTone = trust.integrityFailure ? 'error' : approved ? 'success' : 'warn'
  const badgeLabel = trust.integrityFailure
    ? S.clinicalContent.integrityFailure
    : approved
      ? S.clinicalContent.approved
      : S.clinicalContent.draft
  return (
    <Card title={S.clinicalContent.title} description={S.clinicalContent.hint}>
      <div className="flex flex-col gap-1">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <FileCheck size={16} className="shrink-0 text-muted" aria-hidden />
          {trust.contentVersion !== undefined ? (
            <span className="font-mono text-sm text-muted">
              {S.clinicalContent.versionLine(
                trust.contentVersion,
                trust.keyId !== undefined ? trust.keyId.slice(0, 8) : '—',
              )}
            </span>
          ) : null}
          <Badge tone={badgeTone}>{badgeLabel}</Badge>
        </div>
        <p className="text-sm text-muted">
          {approved
            ? S.clinicalContent.approvedBy(status.approvedBy, status.country)
            : trust.integrityFailure
              ? S.clinicalContent.integrityHint
              : S.clinicalContent.draftHint}
        </p>
      </div>
    </Card>
  )
}
