import { useCallback, useState } from 'react'
import { useConfirm } from '@/ui/common/ConfirmDialog'
import { ArrowRight, Printer } from 'lucide-react'
import { Alert, Button } from '@/ui/common/primitives'
import { S } from '@/i18n'
import { formatRecordedDay } from '@/ui/agenda/agendaFormat'
import type { AppRuntime } from '@/app/runtime'
import type { Session } from '@/auth/session'
import { sessionCan } from '@/auth/session'
import type { SiteSingleton } from '@kenelafia/domain/identity'
import type { ClinicalReport } from '@kenelafia/domain/entities'
import { PrintConsultationReport } from '@/reports/PrintConsultationReport'
import { signedReportPrintData } from '@/reports/signedReportView'
import { signatoryNumbers } from '@/auth/practitioners'
import { type ConsultationReportData } from '@/reports/consultationReport'
import { SignedReportView } from './SignedReportView'
import { DraftStatus, SupersededStatus } from './reportStatus'
import { amendReport, coSignReport, listPatientReports } from '@/repo/reports'
import { userFacingError } from '@/ui/common/errorMessage'
import { ListSkeleton } from '@/ui/common/ListSkeleton'
import { LoadErrorCard } from '@/ui/common/LoadErrorCard'
import { useLoadable } from '@/ui/common/useLoadable'

/**
 * Patient REPORTS panel (patient detail, dedicated tab). TRANSVERSE view of all record
 * reports (all consultations): print signed report, CO-SIGN (senior review), AMEND, see PENDING drafts —
 * to finalize in their consultation (open button). Closes loop from Reports tab back to patient detail.
 *
 * Draft AUTHORING/SIGNING stays in consultation screen (clinical context + structured snapshot freeze);
 * this panel reads, prints, co-signs and amends.
 */
export function PatientReportsPanel({
  rt,
  site,
  session,
  patientId,
  onOpenEncounter,
}: {
  rt: AppRuntime
  site: SiteSingleton
  session: Session
  patientId: string
  /** Open consultation for draft to finalize (resolved by record timeline). */
  onOpenEncounter: (encounterId: string) => void
}) {
  const loadReports = useCallback(() => listPatientReports(rt.db, rt.repos, patientId), [rt, patientId])
  const { data: reports, loadError, reload } = useLoadable(loadReports)
  const confirm = useConfirm()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [printing, setPrinting] = useState<ConsultationReportData | null>(null)

  const canWrite = sessionCan(session, 'report:write')
  const canCoSign = sessionCan(session, 'report:cosign')

  async function run(action: () => Promise<void>) {
    setBusy(true)
    setError(null)
    try {
      await action()
      await reload()
    } catch (e) {
      setError(userFacingError(e))
    }
    setBusy(false)
  }

  async function printSigned(report: ClinicalReport) {
    setBusy(true)
    setError(null)
    try {
      setPrinting(await signedReportPrintData(report, await signatoryNumbers(rt, report)))
    } catch (e) {
      setError(userFacingError(e))
    }
    setBusy(false)
  }

  async function coSign(report: ClinicalReport) {
    if (!(await confirm({ message: S.reports.coSignConfirm }))) return
    await run(async () => {
      await coSignReport(rt.db, rt.repos, report.id, session.ctx)
    })
  }

  async function amend(report: ClinicalReport) {
    if (!(await confirm({ message: S.reports.amendConfirm }))) return
    await run(async () => {
      await amendReport(rt.db, rt.repos, report.id, session.ctx)
    })
  }

  if (loadError) return <LoadErrorCard message={loadError} onRetry={() => void reload()} />
  if (reports == null) return <ListSkeleton rows={3} />

  // A report is superseded when another (active) report supersedes it (an amendment was written).
  const supersededIds = new Set(
    reports.filter((r) => r.supersedes && r.del === 0).map((r) => r.supersedes),
  )

  if (reports.length === 0) {
    return <p className="text-sm text-muted">{S.reports.nonePatient}</p>
  }

  return (
    <div className="flex flex-col gap-8">
      {error ? (
        <Alert tone="error" role="alert">
          {error}
        </Alert>
      ) : null}
      {reports.map((r) => (
        <article key={r.id} aria-labelledby={`report-${r.id}`} className="flex flex-col gap-3">
          <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
            <h3 id={`report-${r.id}`} className="text-base font-semibold break-words text-ink">
              {r.title}
            </h3>
            <span className="text-sm text-muted tabular-nums">
              {formatRecordedDay(r.finalizedAt ?? r.updatedAt)}
            </span>
          </div>

          {supersededIds.has(r.id) ? (
            <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
              <SupersededStatus />
              {r.status === 'final' ? (
                <Button variant="quiet" onPress={() => void printSigned(r)} isDisabled={busy}>
                  <Printer size={16} aria-hidden /> {S.reports.print}
                </Button>
              ) : null}
            </div>
          ) : r.status === 'draft' ? (
            <div className="flex flex-col gap-3">
              <DraftStatus />
              {r.narrative.trim().length > 0 ? (
                <p className="max-w-prose text-base break-words whitespace-pre-wrap text-muted">
                  {r.narrative}
                </p>
              ) : null}
              {r.encounterId ? (
                <div>
                  <Button onPress={() => onOpenEncounter(r.encounterId!)}>
                    <ArrowRight size={16} aria-hidden /> {S.reports.finishInEncounter}
                  </Button>
                </div>
              ) : null}
            </div>
          ) : (
            <SignedReportView
              report={r}
              busy={busy}
              canWrite={canWrite}
              canCoSign={canCoSign}
              currentUserId={session.user.id}
              onPrint={() => void printSigned(r)}
              onCoSign={() => void coSign(r)}
              onAmend={() => void amend(r)}
            />
          )}
        </article>
      ))}

      {printing ? (
        <PrintConsultationReport data={printing} site={site} onClose={() => setPrinting(null)} />
      ) : null}
    </div>
  )
}
