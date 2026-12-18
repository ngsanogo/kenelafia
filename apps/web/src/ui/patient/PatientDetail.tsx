import { useCallback, useEffect, useState } from 'react'
import { ArrowLeft, Pencil, Stethoscope, IdCard } from 'lucide-react'
import { Button, TabPanel, TabStrip } from '@/ui/common/primitives'
import { PatientIdentityBanner } from './PatientIdentityBanner'
import { S, fmt } from '@/i18n'
import type { AppRuntime } from '@/app/runtime'
import { sessionActor, sessionCan, type Session } from '@/auth/session'
import type { SiteSingleton } from '@kenelafia/domain/identity'
import { resolveModuleFlags } from '@kenelafia/api-contract'
import type { ModuleNav } from '@/ui/modules/contract'
import { logAccessBestEffort } from '@/repo/accessLog'
import type { Appointment, Patient } from '@kenelafia/domain/entities'
import { getCurrentPregnancy, listPregnancies } from '@/repo/pregnancy'
import { listPatientDeliveries } from '@/repo/deliveries'
import { MergePatientPanel } from './MergePatientPanel'
import { PatientExportButton } from './PatientExportButton'
import { ConsentSection } from './ConsentSection'
import type { ProgramId } from '@kenelafia/domain/programs'
import type { ClinicalTimelineEntry } from '@/repo/clinicalTimeline'
import type { UnifiedTimelineTarget } from '@/repo/unifiedClinicalTimeline'
import { PatientBillingPanel } from './PatientBillingPanel'
import { PatientPrescriptionsPanel } from './PatientPrescriptionsPanel'
import { PatientDocumentsPanel } from './PatientDocumentsPanel'
import { chartTabSpecs, showDeliveryTab, type ChartTabId, type ObstetricKnowledge } from './chartTabs'
import { PatientFamilyPanel } from './PatientFamilyPanel'
import { PatientHouseholdPanel } from './PatientHouseholdPanel'
import { PatientImagingPanel } from './PatientImagingPanel'
import { PatientDeliveriesPanel } from './PatientDeliveriesPanel'
import { PrintPatientCard } from '@/reports/PrintPatientCard'
import { clinicalTimeline } from '@/repo/clinicalTimeline'
import { encounterListAccessForSession } from '@/repo/clinical'
import { quietCatch } from '@/ui/shell/quietCatch'
import { ChartSkeleton } from '@/ui/common/ListSkeleton'
import { useLoadable } from '@/ui/common/useLoadable'
import { patientBillingTabBadgeCount, patientCashQueueSummary } from '@/repo/cashQueue'
import { linkPatientAccount, loadSharedRecord, requestSharedRecordAccess } from '@/api/facility'
import { EcosystemPatientLink } from '@/ecosystem/EcosystemPatientLink'
import {
  PatientClinicalContextLine,
  clinicalContextAllergyCount,
  usePatientClinicalContext,
} from './PatientClinicalContextLine'
import { OpenVisitBanner } from './OpenVisitBanner'
import { useMediaQuery } from '@/ui/common/useMediaQuery'
import { listPatientAppointments } from '@/repo/appointments'
import { survivorIdOf } from '@/repo/patients'
import { IdentityPanel } from './PatientDetail/IdentityPanel'
import { AppointmentsPanel } from './PatientDetail/AppointmentsPanel'
import { visitToStart, type VisitToStart } from './PatientDetail/visitToStart'
import { enabledPrograms, programsOfferedTo } from '@/clinical/catalog'
import { nowIso, todayLocalIso } from '@/core/clock'
import { scrollToVisitLauncher } from './PatientDetail/scrollToVisitLauncher'
import { PatientDetailResumeTab } from './PatientDetail/ResumeTab'
import { PatientDetailClinicalTab } from './PatientDetail/ClinicalTab'

type PatientTab = ChartTabId

/** Sections inside a tab are grouped by their headings and the space between them, never a box. */
const PANEL_CLASS = 'flex flex-col gap-8 pt-6'

interface PatientDetailProps {
  rt: AppRuntime
  session: Session
  site: SiteSingleton
  nav?: ModuleNav
  patientId: string
  onEdit: (p: Patient) => void
  onBack: () => void
  onOpenPatient: (id: string) => void
  /** Visit launcher + slim pregnancy strip for the Résumé tab. */
  clinical?: (p: Patient, onRecordChanged: () => void) => React.ReactNode
  /** Full pregnancy panel (calendar, carnet, visits, history) for the Dossier tab. */
  pregnancyDossier?: (p: Patient, onRecordChanged: () => void) => React.ReactNode
  onStartAppointment: (appointment: Appointment, patient: Patient, programId: ProgramId) => void
  /** Opens a new visit of `programId`, today. */
  onStartProgram: (patient: Patient, programId: ProgramId) => void
  onOpenEncounter: (entry: ClinicalTimelineEntry, patient: Patient) => void
  /** The tab to open on; by default Résumé for a clinical reader, Identité for anyone else. */
  initialTab?: PatientTab
}

/**
 * The chart of a patient. A row written before a merge still names the record that was absorbed: the
 * chart opened is the one that stays, which holds both. Nothing shows before that is known, so the
 * chart opened before this one is never taken for it.
 */
export function PatientDetail(props: PatientDetailProps) {
  const { rt, patientId } = props
  const [record, setRecord] = useState<{ asked: string; id: string } | null>(null)
  useEffect(() => {
    let current = true
    void survivorIdOf(rt.db, patientId)
      // Unreadable here, unreadable below: the chart says so itself.
      .catch(() => patientId)
      .then((id) => {
        if (current) setRecord({ asked: patientId, id })
      })
    return () => {
      current = false
    }
  }, [rt, patientId])
  if (record?.asked !== patientId) return <ChartSkeleton />
  return <RecordDetail {...props} patientId={record.id} />
}

/**
 * Tabbed patient chart — summary, full identity, clinical journey, appointments.
 */
function RecordDetail({
  rt,
  session,
  site,
  nav,
  patientId,
  onEdit,
  onBack,
  onOpenPatient,
  clinical,
  pregnancyDossier,
  onStartAppointment,
  onStartProgram,
  onOpenEncounter,
  initialTab,
}: PatientDetailProps) {
  const clinicalReader = sessionCan(session, 'clinical:read')
  // Résumé holds only clinical panels: the desk and the till open on who the person is, not on a
  // wall of "your role does not allow this action".
  const [tab, setTab] = useState<PatientTab>(initialTab ?? (clinicalReader ? 'resume' : 'identity'))
  const [obstetric, setObstetric] = useState<ObstetricKnowledge>('pending')
  const [recordChanges, setRecordChanges] = useState(0)
  const [billingBadge, setBillingBadge] = useState(0)
  const [cardOpen, setCardOpen] = useState(false)
  const clinicalContext = usePatientClinicalContext(rt, patientId, recordChanges)
  const chartWide = useMediaQuery('(min-width: 40rem)', true)

  const loadPatient = useCallback(
    async () => ({ patient: (await rt.repos.patients.get(patientId)) ?? null }),
    [rt, patientId],
  )
  const patientRead = useLoadable(loadPatient, { fallbackMessage: S.patient.loadError })
  const loadedPatient = patientRead.data?.patient
  const reloadPatient = patientRead.reload

  const loadAppointments = useCallback(
    () => listPatientAppointments(rt.db, rt.repos, patientId),
    [rt, patientId],
  )
  const appointmentsRead = useLoadable(loadAppointments, { fallbackMessage: S.appointment.loadError })
  const appointments = appointmentsRead.data
  const reloadAppointments = appointmentsRead.reload

  const refreshBillingBadge = useCallback(() => {
    if (!resolveModuleFlags(site).billing || !sessionCan(session, 'billing:read')) {
      setBillingBadge(0)
      return
    }
    void patientCashQueueSummary(rt.db, rt.repos, patientId, {
      dispensing: sessionCan(session, 'pharmacy:write'),
    })
      .then((summary) => setBillingBadge(patientBillingTabBadgeCount(summary)))
      .catch(quietCatch('patient.billingBadge'))
  }, [rt, site, session, patientId])

  const refreshSoftReads = useCallback(() => {
    refreshBillingBadge()
    if (!clinicalReader) return
    // A failed read must not hide a labour: `unreadable` keeps the Delivery tab.
    // `pending` is reset when the patient changes (below), not on every reload — an appointment
    // refresh must not blink the tab off a chart that already has a birth.
    void Promise.all([
      listPregnancies(rt.db, rt.repos, patientId).then(
        (rows) => ({ ok: true as const, rows }),
        () => ({ ok: false as const }),
      ),
      listPatientDeliveries(rt.db, rt.repos, patientId).then(
        (rows) => ({ ok: true as const, rows }),
        () => ({ ok: false as const }),
      ),
    ]).then(([pregnancies, deliveries]) => {
      if (!pregnancies.ok || !deliveries.ok) {
        setObstetric('unreadable')
        return
      }
      setObstetric(pregnancies.rows.length > 0 || deliveries.rows.length > 0 ? 'present' : 'absent')
    })
  }, [rt, patientId, refreshBillingBadge, clinicalReader])

  /** A panel of this chart wrote to the record: the identity band and the tabs follow. */
  const onRecordChanged = useCallback(() => {
    setRecordChanges((n) => n + 1)
    refreshSoftReads()
  }, [refreshSoftReads])

  const reload = useCallback(() => {
    void reloadPatient()
    void reloadAppointments()
    onRecordChanged()
  }, [reloadPatient, reloadAppointments, onRecordChanged])

  useEffect(() => {
    setObstetric('pending')
    refreshSoftReads()
  }, [patientId, refreshSoftReads])

  useEffect(() => {
    if (tab === 'billing') refreshBillingBadge()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab])

  // Access log (§7.2): records chart open (read). Never blocks display.
  useEffect(() => {
    void logAccessBestEffort(
      rt.db,
      {
        actor: sessionActor(session),
        action: 'view-record',
        targetType: 'Patient',
        targetId: patientId,
      },
      rt.keyProvider,
    )
  }, [rt, patientId, session])

  const loadShared = useCallback(
    () => loadSharedRecord(site.siteId, patientId),
    [site.siteId, patientId],
  )
  const askShared = useCallback(
    (reason: string) => requestSharedRecordAccess(site.siteId, patientId, reason),
    [site.siteId, patientId],
  )

  if (patientRead.data === null) return <ChartSkeleton />
  if (patientRead.loadError || loadedPatient === null) {
    return (
      <div className="flex flex-col gap-3">
        <Button variant="quiet" onPress={onBack} className="-ml-4 self-start">
          <ArrowLeft size={16} aria-hidden /> {S.common.back}
        </Button>
        <p
          className={`text-sm ${patientRead.loadError ? 'text-alert' : 'text-muted'}`}
          role={patientRead.loadError ? 'alert' : undefined}
        >
          {patientRead.loadError ?? S.patient.empty}
        </p>
      </div>
    )
  }
  if (!loadedPatient) return <ChartSkeleton />
  const patient = loadedPatient

  // Any other programme: the chart's list, second to the note the main button opens.
  const showProgrammes = () => {
    setTab('resume')
    queueMicrotask(scrollToVisitLauncher)
  }
  // The note this clinician came to write; without one, the programmes below to choose from.
  // Read when pressed: the desk may have booked or checked the patient in from another workstation.
  const startVisit = async () => {
    let target: VisitToStart | null
    try {
      const [due, pregnancy] = await Promise.all([
        listPatientAppointments(rt.db, rt.repos, patient.id),
        getCurrentPregnancy(rt.db, rt.repos, patient.id),
      ])
      target = visitToStart({
        today: todayLocalIso(),
        appointments: due,
        programs: programsOfferedTo(enabledPrograms(site.enabledPrograms), patient, new Date(nowIso())),
        hasPregnancy: pregnancy != null,
        userId: session.ctx.userId,
      })
    } catch {
      // Unreadable: the programmes, to choose from, rather than a guess.
      target = null
    }
    if (target?.kind === 'appointment') {
      onStartAppointment(target.appointment, patient, target.programId)
    } else if (target) {
      onStartProgram(patient, target.programId)
    } else {
      showProgrammes()
    }
  }

  const moduleFlags = resolveModuleFlags(site)
  const billingTabVisible = moduleFlags.billing && sessionCan(session, 'billing:read')
  // Same rule as billing: the module must be enabled for this site AND the reader must hold the
  // permission that governs the entity everywhere else (ENTITY_READ_PERMISSION → clinical:read).
  const imagingTabVisible = moduleFlags.imaging && clinicalReader
  const prescriptionsTabVisible = moduleFlags.prescription && clinicalReader

  const deliveryTabVisible = showDeliveryTab({
    clinicalReader,
    gender: patient.gender,
    obstetric,
    pinned: initialTab === 'delivery' || tab === 'delivery',
  })
  const tabLabel: Record<ChartTabId, string> = {
    resume: S.patient.tabSummary,
    clinical: S.patient.tabClinical,
    prescriptions: S.patient.tabPrescriptions,
    imaging: S.patient.tabImaging,
    delivery: S.patient.tabDelivery,
    identity: S.patient.tabIdentity,
    appointments: S.patient.tabAppointments,
    documents: S.patient.tabDocuments,
    billing: S.patient.tabBilling,
  }
  const tabs = chartTabSpecs({
    summary: clinicalReader,
    clinical: clinicalReader,
    prescriptions: prescriptionsTabVisible,
    imaging: imagingTabVisible,
    delivery: deliveryTabVisible,
    appointments: moduleFlags.agenda,
    documents: clinicalReader,
    billing: billingTabVisible,
  }).map((spec) => ({
    ...spec,
    label: tabLabel[spec.id],
    badge:
      spec.id === 'billing' && billingBadge > 0
        ? billingBadge > 99
          ? '99+'
          : String(billingBadge)
        : undefined,
    ariaLabel:
      spec.id === 'billing' && billingBadge > 0
        ? fmt(S.patient.tabBillingBadgeAria, { label: S.patient.tabBilling, n: billingBadge })
        : undefined,
  }))
  // A tab this reader cannot see — a deep link to one — opens the first one they can.
  const shownTab = tabs.some((t) => t.id === tab) ? tab : tabs[0].id

  function navigateTimelineTarget(target: UnifiedTimelineTarget) {
    switch (target.type) {
      case 'prescription':
        if (prescriptionsTabVisible) setTab('prescriptions')
        else setTab('clinical')
        break
      case 'report':
        setTab('documents')
        break
      case 'imaging':
        if (imagingTabVisible) setTab('imaging')
        else setTab('clinical')
        break
      case 'allergy':
      case 'immunization':
      case 'condition':
      case 'encounter':
        setTab('clinical')
        break
    }
  }

  const chartClinicalLine = clinicalReader ? (
    <PatientClinicalContextLine patient={patient} state={clinicalContext} embeddedInBand={chartWide} />
  ) : null
  const chartIdentityBand = (
    <PatientIdentityBanner
      patient={patient}
      // Clinical flags: a reader without the record has none to show.
      hasOngoingPregnancy={clinicalReader && clinicalContext.hasOngoingPregnancy}
      activeAllergyCount={clinicalReader ? clinicalContextAllergyCount(clinicalContext) : 0}
      actions={
        <div className="flex flex-wrap items-center gap-2">
          {clinical && sessionCan(session, 'clinical:write') && !patient.mergedInto ? (
            <>
              <Button variant="primary" onPress={() => void startVisit()}>
                <Stethoscope size={16} aria-hidden /> {S.encounter.start}
              </Button>
              <Button variant="quiet" onPress={showProgrammes}>
                {S.encounter.otherProgram}
              </Button>
            </>
          ) : null}
          <Button onPress={() => onEdit(patient)}>
            <Pencil size={16} aria-hidden /> {S.common.edit}
          </Button>
          <Button variant="quiet" onPress={() => setCardOpen(true)}>
            <IdCard size={16} aria-hidden /> {S.patient.cardPrint}
          </Button>
          <PatientExportButton rt={rt} session={session} patient={patient} />
        </div>
      }
    >
      {chartWide ? chartClinicalLine : null}
    </PatientIdentityBanner>
  )

  return (
    <div className="flex flex-col">
      {/* Way back to the register: quiet, the chart is what this screen is for. */}
      <Button variant="quiet" onPress={onBack} className="-ml-4 self-start">
        <ArrowLeft size={16} aria-hidden /> {S.patient.listTitle}
      </Button>

      {/* Persistent identity band — same clinical line as the visit strip. */}
      {chartWide ? (
        chartIdentityBand
      ) : (
        <>
          {chartIdentityBand}
          {chartClinicalLine}
        </>
      )}

      {clinicalReader ? (
        <OpenVisitBanner
          rt={rt}
          session={session}
          patient={patient}
          onResume={(entry) => onOpenEncounter(entry, patient)}
        />
      ) : null}

      <TabStrip
        aria-label={S.patient.tabsNav}
        tabs={tabs}
        selected={shownTab}
        onSelect={setTab}
        className="mt-4"
      />

      <TabPanel tabId="resume" selected={shownTab} className={PANEL_CLASS}>
        <PatientDetailResumeTab
          rt={rt}
          session={session}
          site={site}
          patient={patient}
          clinical={clinical}
          onRecordChanged={onRecordChanged}
          onOpenEncounter={onOpenEncounter}
          onNavigateTarget={navigateTimelineTarget}
        />
      </TabPanel>
      <TabPanel tabId="clinical" selected={shownTab} className={PANEL_CLASS}>
        <PatientDetailClinicalTab
          rt={rt}
          session={session}
          site={site}
          patient={patient}
          pregnancyDossier={pregnancyDossier}
          loadShared={loadShared}
          askShared={askShared}
          onRecordChanged={onRecordChanged}
          onOpenEncounter={onOpenEncounter}
          onNavigateTarget={navigateTimelineTarget}
        />
      </TabPanel>
      <TabPanel tabId="identity" selected={shownTab} className={PANEL_CLASS}>
        <IdentityPanel patient={patient} />
        {moduleFlags.portal && sessionCan(session, 'patient:write') ? (
          <EcosystemPatientLink onLink={(login) => linkPatientAccount(site.siteId, patient.id, login)} />
        ) : null}
        <PatientFamilyPanel rt={rt} session={session} patient={patient} onOpenPatient={onOpenPatient} />
        <PatientHouseholdPanel
          rt={rt}
          session={session}
          patient={patient}
          onOpenPatient={onOpenPatient}
        />
        <ConsentSection rt={rt} session={session} patient={patient} />
      </TabPanel>
      <TabPanel tabId="delivery" selected={shownTab} className={PANEL_CLASS}>
        <PatientDeliveriesPanel
          rt={rt}
          session={session}
          patient={patient}
          onOpenPatient={onOpenPatient}
        />
      </TabPanel>
      <TabPanel tabId="documents" selected={shownTab} className={PANEL_CLASS}>
        <PatientDocumentsPanel
          rt={rt}
          site={site}
          session={session}
          patient={patient}
          onOpenEncounter={(encounterId) => {
            void clinicalTimeline(
              rt.db,
              rt.repos,
              patient.id,
              encounterListAccessForSession(session),
            ).then((entries) => {
              const entry = entries.find((e) => e.encounter.id === encounterId)
              if (entry) onOpenEncounter(entry, patient)
            })
          }}
        />
      </TabPanel>
      <TabPanel tabId="prescriptions" selected={shownTab} className={PANEL_CLASS}>
        <PatientPrescriptionsPanel
          rt={rt}
          patientId={patient.id}
          onRenew={
            nav && sessionCan(session, 'prescription:write')
              ? (rx) => nav.dispatch({ kind: 'new-prescription', patientId: patient.id, renewOf: rx.id })
              : undefined
          }
        />
      </TabPanel>
      <TabPanel tabId="imaging" selected={shownTab} className={PANEL_CLASS}>
        <PatientImagingPanel rt={rt} session={session} patientId={patient.id} />
      </TabPanel>
      <TabPanel tabId="billing" selected={shownTab} className={PANEL_CLASS}>
        <PatientBillingPanel
          rt={rt}
          patientId={patient.id}
          onOpenInvoice={
            nav ? (invoiceId) => nav.dispatch({ kind: 'open-invoice', invoiceId }) : undefined
          }
        />
      </TabPanel>
      <TabPanel tabId="appointments" selected={shownTab} className={PANEL_CLASS}>
        <AppointmentsPanel
          rt={rt}
          session={session}
          patient={patient}
          appointments={appointments}
          appointmentsLoadError={appointmentsRead.loadError}
          onReload={reload}
          onStart={onStartAppointment}
        />
      </TabPanel>

      <MergePatientPanel
        rt={rt}
        session={session}
        patient={patient}
        onMerged={reload}
        className="mt-12"
      />

      {cardOpen ? (
        <PrintPatientCard patient={patient} site={site} onClose={() => setCardOpen(false)} />
      ) : null}
    </div>
  )
}
