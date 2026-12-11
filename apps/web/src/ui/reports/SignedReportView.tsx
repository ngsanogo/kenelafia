import { useEffect, useState } from 'react'
import { Printer, ShieldCheck, ShieldAlert, FilePlus } from 'lucide-react'
import { Button } from '@/ui/common/primitives'
import { S, fmt } from '@/i18n'
import { formatRecordedDay } from '@/ui/agenda/agendaFormat'
import type { ClinicalReport } from '@kenelafia/domain/entities'
import { verifyReportIntegrity } from '@/reports/clinicalReport'

/**
 * READ view of a FINALIZED report (Reports module) — narrative + signatures + print / co-sign /
 * amend actions. SHARED component between consultation panel (`ReportsPanel`) and patient detail panel
 * (`PatientReportsPanel`): single presentation.
 *
 * `canCoSignThis` = role has `report:cosign`, report not already co-signed, co-signer is NOT author
 * (co-signature is review by another clinician).
 */
export function SignedReportView({
  report,
  busy,
  canWrite,
  canCoSign,
  currentUserId,
  onPrint,
  onCoSign,
  onAmend,
}: {
  report: ClinicalReport
  busy: boolean
  canWrite: boolean
  canCoSign: boolean
  currentUserId: string
  onPrint: () => void
  onCoSign: () => void
  onAmend: () => void
}) {
  const sig = report.signature
  const co = report.coSignature
  const canCoSignThis = canCoSign && !co && sig?.signatoryId !== currentUserId

  /**
   * The digest is recomputed and compared, instead of being assumed: a green shield on tampered
   * content would turn an absence of control into an attestation, inside a medical record.
   *
   * Scope reminder (`entities.ts`): this is not a qualified signature, only an integrity seal — it
   * proves non-alteration, never the identity of the signatory.
   */
  const [integrity, setIntegrity] = useState<'checking' | 'intact' | 'broken'>('checking')
  useEffect(() => {
    let cancelled = false
    verifyReportIntegrity(report)
      .then((ok) => {
        if (!cancelled) setIntegrity(ok ? 'intact' : 'broken')
      })
      // Fail-closed: a verification that throws is not a verification that succeeded.
      .catch(() => {
        if (!cancelled) setIntegrity('broken')
      })
    return () => {
      cancelled = true
    }
  }, [report])

  return (
    <div className="flex flex-col gap-3">
      {integrity === 'broken' ? (
        <p className="flex items-start gap-1 text-sm font-semibold text-alert">
          <span className="flex h-5 shrink-0 items-center">
            <ShieldAlert size={16} aria-hidden />
          </span>{' '}
          {S.reports.integrityBroken}
        </p>
      ) : (
        <p className="flex items-center gap-1 text-sm font-semibold text-ink">
          <ShieldCheck size={16} aria-hidden /> {S.reports.statusFinal}
        </p>
      )}
      {report.recipient ? (
        <p className="text-sm font-medium break-words text-ink">
          {fmt(S.reports.letters.recipientLine, { recipient: report.recipient })}
        </p>
      ) : null}
      {report.narrative.trim().length > 0 ? (
        <p className="max-w-prose text-base break-words whitespace-pre-wrap text-ink">
          {report.narrative}
        </p>
      ) : null}
      {sig || co ? (
        <div className="flex flex-col gap-1 text-sm text-muted">
          {sig ? (
            <p>
              {fmt(S.reports.signedOn, {
                date: formatRecordedDay(sig.signedAt),
                name: sig.signatoryName,
              })}
            </p>
          ) : null}
          {co ? (
            <p>
              {fmt(S.reports.coSignedOn, {
                date: formatRecordedDay(co.signedAt),
                name: co.signatoryName,
              })}
            </p>
          ) : null}
        </div>
      ) : null}
      <div className="flex flex-wrap gap-2">
        <Button onPress={onPrint} isDisabled={busy}>
          <Printer size={16} aria-hidden /> {S.reports.print}
        </Button>
        {canCoSignThis ? (
          <Button onPress={onCoSign} isDisabled={busy}>
            <ShieldCheck size={16} aria-hidden /> {S.reports.coSign}
          </Button>
        ) : null}
        {canWrite ? (
          <Button variant="quiet" onPress={onAmend} isDisabled={busy}>
            <FilePlus size={16} aria-hidden /> {S.reports.amend}
          </Button>
        ) : null}
      </div>
    </div>
  )
}
