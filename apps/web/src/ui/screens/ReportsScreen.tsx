import { useCallback, useState, type ReactNode } from 'react'
import { ArrowRight, FileText, Printer, ShieldCheck } from 'lucide-react'
import { useLoadable } from '../common/useLoadable'
import { useConfirm } from '@/ui/common/ConfirmDialog'
import {
  Alert,
  Button,
  Card,
  EmptyState,
  Table,
  TD_CLASS,
  TH_CLASS,
  TR_CLASS,
} from '@/ui/common/primitives'
import { S, fmt } from '@/i18n'
import { formatRecordedDay } from '@/ui/agenda/agendaFormat'
import type { ModuleScreenProps } from '@/ui/modules/contract'
import type { ClinicalReport, Patient } from '@kenelafia/domain/entities'
import { formatPatientName } from '@/ui/patient/patientLabels'
import { coSignReport, listDraftReports, listFinalReports, countDraftReports } from '@/repo/reports'
import { QueueBody } from '@/ui/common/QueueBody'
import { DraftStatus, SignedStatus } from '@/ui/reports/reportStatus'
import { RowAction } from '@/ui/screens/RowAction'
import { sessionCan } from '@/auth/session'
import { PrintConsultationReport } from '@/reports/PrintConsultationReport'
import { signedReportPrintData } from '@/reports/signedReportView'
import { signatoryNumbers } from '@/auth/practitioners'
import type { ConsultationReportData } from '@/reports/consultationReport'
import { userFacingError } from '@/ui/common/errorMessage'
import { hydratePatientsById } from '@/ui/common/hydratePatients'

/**
 * Clinical reports module screen — cross-cutting work queue: drafts to finalize and
 * recently signed reports (all patients), fully offline. Draft rows jump into the consultation where
 * the report is written and signed; signed rows offer print and co-sign without opening the chart first.
 */
export function ReportsScreen({ rt, site, session, nav }: ModuleScreenProps) {
  const confirm = useConfirm()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [printing, setPrinting] = useState<ConsultationReportData | null>(null)

  const canWrite = sessionCan(session, 'report:write')
  const canCoSign = sessionCan(session, 'report:cosign')
  const currentUserId = session.user.id

  const load = useCallback(async () => {
    const [drafts, signed, draftTotal] = await Promise.all([
      listDraftReports(rt.db, rt.repos, 50),
      listFinalReports(rt.db, rt.repos, 40),
      countDraftReports(rt.db),
    ])
    const patients = await hydratePatientsById(
      rt.repos,
      [...drafts, ...signed].map((r) => r.patientId),
    )
    return { drafts, signed, draftTotal, patients }
  }, [rt])
  // `data === null` = still reading, `[]` = genuinely nothing: conflating them would show "no report
  // yet" for a beat before rows appear, breaking the honest-queue contract. A failure is said in
  // place, never as an empty worklist.
  const { data, loadError, reload } = useLoadable(load)
  const drafts = data?.drafts ?? null
  const signed = data?.signed ?? null
  const draftTotal = data?.draftTotal ?? 0
  const patients = data?.patients ?? new Map<string, Patient>()
  const loading = drafts === null || signed === null

  const name = (id: string) => {
    const p = patients.get(id)
    return p ? formatPatientName(p) : id.slice(0, 8)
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
    setBusy(true)
    setError(null)
    try {
      await coSignReport(rt.db, rt.repos, report.id, session.ctx)
      await reload()
    } catch (e) {
      setError(userFacingError(e))
    }
    setBusy(false)
  }

  function openDraftInEncounter(report: ClinicalReport) {
    nav.dispatch({
      kind: 'open-patient',
      patientId: report.patientId,
      encounterId: report.encounterId,
      tab: 'documents',
    })
  }

  return (
    <div className="flex flex-col gap-8">
      <div className="min-w-0">
        <h1 className="text-xl font-semibold text-ink">{S.reports.title}</h1>
        <p className="mt-1 text-sm text-muted">{S.reports.subtitle}</p>
      </div>

      {error ? (
        <Alert tone="error" role="alert">
          {error}
        </Alert>
      ) : null}

      {!loading && !loadError && drafts.length === 0 && signed.length === 0 ? (
        // An empty queue says where a report is born — in a visit — and leads there.
        <EmptyState
          icon={<FileText size={22} aria-hidden />}
          title={S.reports.worklistEmpty}
          description={S.reports.howToStart}
          action={<Button onPress={() => nav.goTo('patients')}>{S.reports.openPatients}</Button>}
        />
      ) : null}

      <Card
        title={
          <>
            {S.reports.worklistDraftsTitle}
            {/* No count while loading: "0" is an answer, and we do not have one yet. */}
            <span className="ml-2 font-normal text-muted tabular-nums">
              {loading || loadError ? '—' : draftTotal}
            </span>
          </>
        }
      >
        <QueueBody
          loading={loading}
          loadError={loadError}
          empty={(drafts ?? []).length === 0}
          emptyMessage={S.reports.worklistNoDrafts}
          skeletonRows={3}
        >
          <ReportTable
            caption={S.reports.worklistDraftsTitle}
            reports={drafts ?? []}
            name={name}
            dateOf={(r) => r.updatedAt}
            onOpenPatient={(r) => nav.dispatch({ kind: 'open-patient', patientId: r.patientId })}
            renderActions={(r) =>
              canWrite && r.encounterId ? (
                <RowAction
                  icon={ArrowRight}
                  label={S.reports.finishInEncounter}
                  isDisabled={busy}
                  onPress={() => openDraftInEncounter(r)}
                />
              ) : null
            }
          />
          {!loading && !loadError && draftTotal > (drafts?.length ?? 0) ? (
            <p className="mt-2 px-3 text-sm text-muted">
              {fmt(S.worklist.andMore, { n: draftTotal - (drafts?.length ?? 0) })}
            </p>
          ) : null}
        </QueueBody>
      </Card>

      <Card
        title={
          <>
            {S.reports.worklistSignedTitle}
            <span className="ml-2 font-normal text-muted tabular-nums">
              {loading || loadError ? '—' : signed.length}
            </span>
          </>
        }
      >
        <QueueBody
          loading={loading}
          loadError={loadError}
          empty={(signed ?? []).length === 0}
          emptyMessage={S.reports.worklistEmpty}
          skeletonRows={3}
        >
          <ReportTable
            caption={S.reports.worklistSignedTitle}
            reports={signed ?? []}
            name={name}
            dateOf={(r) => r.finalizedAt ?? r.updatedAt}
            onOpenPatient={(r) => nav.dispatch({ kind: 'open-patient', patientId: r.patientId })}
            renderActions={(r) => {
              const sig = r.signature
              const canCoSignThis = canCoSign && !r.coSignature && sig?.signatoryId !== currentUserId
              return (
                <>
                  <RowAction
                    icon={Printer}
                    label={S.reports.print}
                    isDisabled={busy}
                    onPress={() => void printSigned(r)}
                  />
                  {canCoSignThis ? (
                    <RowAction
                      icon={ShieldCheck}
                      label={S.reports.coSign}
                      isDisabled={busy}
                      onPress={() => void coSign(r)}
                    />
                  ) : null}
                </>
              )
            }}
          />
        </QueueBody>
      </Card>

      {printing ? (
        <PrintConsultationReport data={printing} site={site} onClose={() => setPrinting(null)} />
      ) : null}
    </div>
  )
}

/**
 * A register of reports: one line each, the patient's name opens the chart. On a phone it keeps the
 * day, the patient and the status; the title and the clinician come back from a small tablet up.
 */
function ReportTable({
  caption,
  reports,
  name,
  dateOf,
  onOpenPatient,
  renderActions,
}: {
  caption: string
  reports: ClinicalReport[]
  name: (patientId: string) => string
  dateOf: (r: ClinicalReport) => string
  onOpenPatient: (r: ClinicalReport) => void
  renderActions?: (r: ClinicalReport) => ReactNode
}) {
  const showActions = renderActions != null
  // Sized by its section, not by its rows: a wide table scrolls in its own region.
  return (
    <Table caption={caption} captionHidden>
      <thead>
        <tr>
          <th scope="col" className={TH_CLASS}>
            {S.common.date}
          </th>
          <th scope="col" className={TH_CLASS}>
            {S.common.patient}
          </th>
          <th scope="col" className={`${TH_CLASS} hidden sm:table-cell`}>
            {S.reports.colReport}
          </th>
          <th scope="col" className={TH_CLASS}>
            {S.common.status}
          </th>
          <th scope="col" className={`${TH_CLASS} hidden sm:table-cell`}>
            {S.reports.colClinician}
          </th>
          {showActions ? (
            <th scope="col" className={TH_CLASS}>
              <span className="sr-only">{S.common.actions}</span>
            </th>
          ) : null}
        </tr>
      </thead>
      <tbody>
        {reports.map((r) => (
          <tr key={r.id} className={TR_CLASS}>
            <td className={`${TD_CLASS} whitespace-nowrap text-muted tabular-nums`}>
              {formatRecordedDay(dateOf(r))}
            </td>
            <td className={TD_CLASS}>
              <button
                type="button"
                onClick={() => onOpenPatient(r)}
                className="inline-flex rounded-sm text-left font-semibold text-ink underline-offset-2 hover:underline"
              >
                {name(r.patientId)}
              </button>
            </td>
            <td className={`${TD_CLASS} hidden sm:table-cell`}>{r.title}</td>
            <td className={`${TD_CLASS} whitespace-nowrap`}>
              {r.status === 'draft' ? <DraftStatus label={S.reports.statusDraft} /> : <SignedStatus />}
            </td>
            {/* The author of a draft, the signatory of a signed report. */}
            <td className={`${TD_CLASS} hidden text-muted sm:table-cell`}>
              {r.signature?.signatoryName ?? r.authorName}
            </td>
            {showActions ? (
              <td className={`${TD_CLASS} whitespace-nowrap`}>{renderActions(r)}</td>
            ) : null}
          </tr>
        ))}
      </tbody>
    </Table>
  )
}
