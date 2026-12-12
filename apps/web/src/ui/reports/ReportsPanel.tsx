import { useCallback, useState } from 'react'
import { useLoadEffect } from '../common/useLoadEffect'
import { useConfirm } from '@/ui/common/ConfirmDialog'
import { Save, PenLine, Printer, Eye, Send, Reply } from 'lucide-react'
import { Alert, Button, Card, FIELD_CLASS } from '@/ui/common/primitives'
import { SignedReportView } from './SignedReportView'
import { DraftStatus, SupersededStatus } from './reportStatus'
import { S } from '@/i18n'
import { formatRecordedDay } from '@/ui/agenda/agendaFormat'
import type { AppRuntime } from '@/app/runtime'
import type { Session } from '@/auth/session'
import { sessionCan } from '@/auth/session'
import type { SiteSingleton } from '@kenelafia/domain/identity'
import type {
  ClinicalReport,
  ClinicalReportPurpose,
  Encounter,
  Patient,
} from '@kenelafia/domain/entities'
import { nowIso } from '@/core/clock'
import { encounterObservations } from '@/repo/clinical'
import { encounterPractitionerName, signatoryNumbers } from '@/auth/practitioners'
import { buildConsultationReport, type ConsultationReportData } from '@/reports/consultationReport'
import { PrintConsultationReport } from '@/reports/PrintConsultationReport'
import { reportSnapshotFrom, signedReportPrintData } from '@/reports/signedReportView'
import {
  amendReport,
  coSignReport,
  createReportDraft,
  finalizeReport,
  isLetter,
  isReportSuperseded,
  listReportsForEncounter,
  updateReportDraft,
} from '@/repo/reports'
import { listActivePatientAllergies } from '@/repo/allergies'
import { listPatientCurrentPrescriptions } from '@/repo/prescriptions'
import { listActivePatientMedicationStatements } from '@/repo/medicationStatements'
import { externalTreatmentLabel } from '@/ui/pharmacy/medicationText'
import { listActiveProblems } from '@/repo/patientProblems'
import { buildReportLetter } from '@/reports/referralLetter'
import { userFacingError } from '@/ui/common/errorMessage'

/**
 * Signed REPORTS panel for a consultation (Reports module) — mounted in consultation screen
 * after visit ends. Full on-screen cycle: draft, save, PREVIEW (unsigned), FINALIZE & SIGN (freeze
 * snapshot + seal signature), CO-SIGN (senior reviewer), PRINT signed version, or draft AMENDMENT.
 *
 * Narrative is the clinician's words: the app freezes and signs faithfully; it adds no conclusion
 * (not a §7 stop point).
 *
 * `variant="letter"`: the same cycle for the visit's referral or counter-referral letter, which
 * names its recipient and, at signature, also freezes the chart's allergies, current treatments and
 * active problems.
 */
export function ReportsPanel({
  rt,
  site,
  session,
  patient,
  encounter,
  variant = 'report',
}: {
  rt: AppRuntime
  site: SiteSingleton
  session: Session
  patient: Patient
  encounter: Encounter
  variant?: 'report' | 'letter'
}) {
  const letters = variant === 'letter'
  const L = S.reports.letters
  const [reports, setReports] = useState<ClinicalReport[]>([])
  const [recipient, setRecipient] = useState('')
  const confirm = useConfirm()
  const [supersededIds, setSupersededIds] = useState<Set<string>>(new Set())
  const [draftText, setDraftText] = useState('')
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [printing, setPrinting] = useState<ConsultationReportData | null>(null)

  const canWrite = sessionCan(session, 'report:write')
  const canCoSign = sessionCan(session, 'report:cosign')

  const reload = useCallback(async () => {
    const list = (await listReportsForEncounter(rt.db, rt.repos, encounter.id)).filter(
      (r) => isLetter(r) === letters,
    )
    setReports(list)
    const superseded = new Set<string>()
    for (const r of list) {
      if (r.supersedes && (await isReportSuperseded(rt.db, r.supersedes))) superseded.add(r.supersedes)
    }
    setSupersededIds(superseded)
  }, [rt, encounter.id, letters])

  useLoadEffect(reload)

  // The active report = latest, non-superseded. Keep the draft textarea in sync with it.
  const active = reports.find((r) => !supersededIds.has(r.id)) ?? reports[0] ?? null
  const activeDraftId = active?.status === 'draft' ? active.id : null
  // Set as the editor is drawn, not in an effect after it: what is typed in between would be lost.
  const [editedDraftId, setEditedDraftId] = useState<string | null>(null)
  if (editedDraftId !== activeDraftId) {
    setEditedDraftId(activeDraftId)
    setDraftText(activeDraftId ? (active?.narrative ?? '') : '')
    setRecipient(activeDraftId ? (active?.recipient ?? '') : '')
  }

  function fail(e: unknown) {
    setError(userFacingError(e))
    setBusy(false)
  }

  async function run(action: () => Promise<void>, done?: string) {
    setBusy(true)
    setError(null)
    setNotice(null)
    try {
      await action()
      await reload()
      if (done) setNotice(done)
    } catch (e) {
      fail(e)
      return
    }
    setBusy(false)
  }

  async function startDraft(purpose?: Exclude<ClinicalReportPurpose, 'consultation'>) {
    await run(async () => {
      await createReportDraft(
        rt.db,
        rt.repos,
        {
          patientId: patient.id,
          encounterId: encounter.id,
          ...(purpose
            ? {
                purpose,
                title: purpose === 'referral' ? L.titleReferral : L.titleCounterReferral,
              }
            : {}),
        },
        session.ctx,
      )
    })
  }

  /** What the editor holds, as a draft patch: a letter's recipient goes with its narrative. */
  const draftPatch = () => ({ narrative: draftText, ...(letters ? { recipient } : {}) })

  async function saveDraft() {
    if (!activeDraftId) return
    await run(async () => {
      await updateReportDraft(rt.db, rt.repos, activeDraftId, draftPatch(), session.ctx)
    }, S.reports.saved)
  }

  /** Build the live structured report data for this encounter (used for preview + snapshot freeze). */
  async function liveReportData(narrative: string): Promise<ConsultationReportData> {
    const obs = await encounterObservations(rt.db, rt.repos, encounter.id)
    const base = buildConsultationReport({
      patient,
      encounter,
      observations: obs,
      practitionerName: await encounterPractitionerName(rt, encounter, session.user.name),
      at: nowIso(),
    })
    if (!letters || !active?.purpose) return { ...base, narrative }
    const [allergies, prescriptions, external, problems] = await Promise.all([
      listActivePatientAllergies(rt.db, rt.repos, patient.id),
      listPatientCurrentPrescriptions(rt.db, rt.repos, patient.id),
      listActivePatientMedicationStatements(rt.db, rt.repos, patient.id),
      listActiveProblems(rt.db, rt.repos, patient.id),
    ])
    const letter = buildReportLetter({
      purpose: active.purpose,
      recipient,
      allergies,
      allergiesSummary: patient.allergiesSummary,
      prescriptions,
      externalTreatments: external.map((s) =>
        s.dosage ? `${externalTreatmentLabel(s)} — ${s.dosage}` : externalTreatmentLabel(s),
      ),
      problems,
    })
    return { ...base, title: active.title, narrative, ...(letter ? { letter } : {}) }
  }

  async function previewDraft() {
    setBusy(true)
    setError(null)
    try {
      setPrinting(await liveReportData(draftText))
    } catch (e) {
      fail(e)
      return
    }
    setBusy(false)
  }

  async function finalize() {
    if (!activeDraftId) return
    if (draftText.trim().length === 0) {
      setError(S.reports.emptyNarrative)
      return
    }
    if (letters && recipient.trim().length === 0) {
      setError(L.recipientMissing)
      return
    }
    if (!(await confirm({ message: letters ? L.finalizeConfirm : S.reports.finalizeConfirm }))) return
    await run(
      async () => {
        // Persist the latest narrative, then freeze the structured snapshot and sign.
        await updateReportDraft(rt.db, rt.repos, activeDraftId, draftPatch(), session.ctx)
        const snapshot = reportSnapshotFrom(await liveReportData(draftText))
        await finalizeReport(rt.db, rt.repos, activeDraftId, { contentSnapshot: snapshot }, session.ctx)
      },
      letters ? L.signed : S.reports.signed,
    )
  }

  async function coSign(report: ClinicalReport) {
    if (!(await confirm({ message: S.reports.coSignConfirm }))) return
    await run(async () => {
      await coSignReport(rt.db, rt.repos, report.id, session.ctx)
    }, S.reports.coSigned)
  }

  async function amend(report: ClinicalReport) {
    if (!(await confirm({ message: S.reports.amendConfirm }))) return
    await run(async () => {
      await amendReport(rt.db, rt.repos, report.id, session.ctx)
    })
  }

  async function printSigned(report: ClinicalReport) {
    setBusy(true)
    setError(null)
    try {
      setPrinting(await signedReportPrintData(report, await signatoryNumbers(rt, report)))
    } catch (e) {
      fail(e)
      return
    }
    setBusy(false)
  }

  // Nothing to show and no right to create → hide the panel entirely.
  if (reports.length === 0 && !canWrite) return null

  const previous = reports.filter((r) => r !== active)

  return (
    <Card
      title={letters ? L.panelTitle : S.reports.panelTitle}
      action={
        reports.length === 0 && canWrite ? (
          letters ? (
            <div className="flex flex-wrap gap-2">
              <Button onPress={() => void startDraft('referral')} isDisabled={busy}>
                <Send size={16} aria-hidden /> {L.newReferral}
              </Button>
              <Button onPress={() => void startDraft('counter-referral')} isDisabled={busy}>
                <Reply size={16} aria-hidden /> {L.newCounterReferral}
              </Button>
            </div>
          ) : (
            <Button onPress={() => void startDraft()} isDisabled={busy}>
              <PenLine size={16} aria-hidden /> {S.reports.newDraft}
            </Button>
          )
        ) : undefined
      }
      bodyClassName="flex flex-col gap-4"
    >
      {notice ? <Alert tone="info">{notice}</Alert> : null}
      {error ? (
        <Alert tone="error" role="alert">
          {error}
        </Alert>
      ) : null}

      {reports.length === 0 && !canWrite ? (
        <p className="text-sm text-muted">{letters ? L.none : S.reports.none}</p>
      ) : null}

      {/* Active report: draft editor OR signed view. */}
      {active ? (
        active.status === 'draft' && canWrite ? (
          <div className="flex flex-col gap-3">
            <DraftStatus />
            {letters ? (
              <label className="flex flex-col gap-2" htmlFor={`${variant}-recipient`}>
                <span className="text-sm font-medium text-ink">{L.recipientLabel}</span>
                <input
                  id={`${variant}-recipient`}
                  value={recipient}
                  onChange={(e) => setRecipient(e.target.value)}
                  placeholder={L.recipientPlaceholder}
                  className={FIELD_CLASS}
                />
              </label>
            ) : null}
            <label className="flex flex-col gap-2" htmlFor={`${variant}-narrative`}>
              <span className="text-sm font-medium text-ink">
                {!letters
                  ? S.reports.narrativeLabel
                  : active.purpose === 'counter-referral'
                    ? L.narrativeLabelCounterReferral
                    : L.narrativeLabelReferral}
              </span>
              <textarea
                id={`${variant}-narrative`}
                value={draftText}
                onChange={(e) => setDraftText(e.target.value)}
                placeholder={letters ? L.narrativePlaceholder : S.reports.narrativePlaceholder}
                rows={6}
                aria-describedby={`${variant}-narrative-hint`}
                className={FIELD_CLASS}
              />
            </label>
            <p id={`${variant}-narrative-hint`} className="text-sm text-muted">
              {letters ? L.narrativeHint : S.reports.narrativeHint}
            </p>
            <div className="flex flex-wrap gap-2">
              <Button onPress={() => void finalize()} isDisabled={busy || draftText.trim().length === 0}>
                <PenLine size={16} aria-hidden /> {S.reports.finalize}
              </Button>
              <Button onPress={() => void saveDraft()} isDisabled={busy}>
                <Save size={16} aria-hidden /> {S.reports.saveDraft}
              </Button>
              <Button variant="quiet" onPress={() => void previewDraft()} isDisabled={busy}>
                <Eye size={16} aria-hidden /> {S.reports.preview}
              </Button>
            </div>
          </div>
        ) : (
          <SignedReportView
            report={active}
            busy={busy}
            canWrite={canWrite}
            canCoSign={canCoSign}
            currentUserId={session.user.id}
            onPrint={() => void printSigned(active)}
            onCoSign={() => void coSign(active)}
            onAmend={() => void amend(active)}
          />
        )
      ) : null}

      {/* Previous versions (superseded originals) — read-only, printable. */}
      {previous.length > 0 ? (
        <ul className="flex flex-col gap-1 border-t border-line pt-3">
          {previous.map((r) => (
            <li key={r.id} className="flex flex-wrap items-center gap-x-4 gap-y-1">
              <SupersededStatus />
              <span className="text-sm text-muted tabular-nums">
                {formatRecordedDay(r.finalizedAt ?? r.updatedAt)}
              </span>
              {r.status === 'final' ? (
                <Button variant="quiet" onPress={() => void printSigned(r)}>
                  <Printer size={16} aria-hidden /> {S.reports.print}
                </Button>
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}

      {printing ? (
        <PrintConsultationReport data={printing} site={site} onClose={() => setPrinting(null)} />
      ) : null}
    </Card>
  )
}
