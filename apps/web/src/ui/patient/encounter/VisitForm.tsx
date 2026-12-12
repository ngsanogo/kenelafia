import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { focusUnreadNumber } from '@/ui/common/typedNumber'
import { useConfirm } from '@/ui/common/ConfirmDialog'
import { ArrowLeft, Info, ShieldAlert } from 'lucide-react'
import { Alert, Button } from '@/ui/common/primitives'
import { buildConsultationReport, type ConsultationReportData } from '@/reports/consultationReport'
import { PrintConsultationReport } from '@/reports/PrintConsultationReport'
import { EncounterAttachmentsPanel } from '@/ui/attachments/EncounterAttachmentsPanel'
import { ReportsPanel } from '@/ui/reports/ReportsPanel'
import { S, fmt } from '@/i18n'
import type { AppRuntime } from '@/app/runtime'
import { loadSite } from '@/app/runtime'
import { canUseModuleAction } from '@/ui/modules/select'
import type { Session } from '@/auth/session'
import { sessionCan } from '@/auth/session'
import type { DerivationProvenance, Encounter, Patient, Pregnancy } from '@kenelafia/domain/entities'
import type { ProgramId } from '@kenelafia/domain/programs'
import type { FormDefinition } from '@kenelafia/domain/forms'
import { evaluateAlerts } from '@/clinical/alerts'
import { clinicalSafetyDisabled } from '@/demo/config'
import { growthEntryAlerts } from '@/clinical/growthEntryCheck'
import { ageYears } from '@kenelafia/domain/birthDate'
import { ClinicalContentWarning } from '@/ui/shell/ClinicalContentWarning'
import { checkPlausibility, plausibilitySaveDecision } from '@/clinical/plausibility'
import { closingSuggestions } from '@/clinical/closingSuggestions'
import { derivationProvenance } from '@/clinical/derivation'
import {
  answeredConcepts,
  enteredAnswers,
  evaluateForm,
  flattenFields,
  prefillConceptCodes,
  type FormContext,
  type FormState,
} from '@/forms/engine'
import { fieldLabel } from '@/forms/fieldLabel'
import { pregnancyHistoryAnswers } from '@/clinical/obstetric'
import { FormRenderer } from '@/forms/FormRenderer'
import type { FieldFlag } from '@/forms/FieldRenderer'
import { EncounterPatientStrip } from '@/ui/patient/EncounterPatientStrip'
import { usePatientClinicalContext } from '@/ui/patient/PatientClinicalContextLine'
import { PregnancyFlowsheetPanel } from '@/ui/patient/PregnancyFlowsheetPanel'
import { encounterPractitionerName, professionalNumber } from '@/auth/practitioners'
import { primaryPerformerId } from '@kenelafia/domain/encounterPerformer'
import {
  cancelEncounter,
  concurrentActiveConceptCodes,
  encounterObservations,
  prefillFromHistory,
  markEncounterSensitive,
} from '@/repo/clinical'
import { ConcurrentMeasuresBanner } from '@/ui/patient/ConcurrentMeasuresBanner'
import {
  EncounterClosedError,
  openFormResponse,
  readVisitRecord,
  saveFilledForm,
  saveFormDraft,
  type OpenedVisit,
} from '@/repo/formResponse'
import { NOTHING, afterShowing, afterWrite, keptFromRecord, type Values } from '@/repo/visitMerge'
import { getCurrentPregnancy } from '@/repo/pregnancy'
import { finishEncounterWithFollowUp } from '@/repo/encounterWorkflow'
import { nowIso } from '@/core/clock'
import { useUnsavedConsultation } from '@/app/unsaved'
import { localCodeOf } from '@kenelafia/domain/coding'
import type { ModuleNav } from '@/ui/modules/contract'
import { billEncounterConsultation, findEncounterConsultationInvoice } from '@/repo/encounterBilling'
import { seedDefaultTariffs } from '@/repo/billing'
import { ClinicalAlertBanner } from './ClinicalAlertBanner'
import { ClosedVisitSummary } from './ClosedVisitSummary'
import { VisitAllergies } from './VisitAllergies'
import { PreventionDueBanner } from './PreventionDueBanner'
import { isBenignPostUnmountRejection, useLoadEffect } from '@/ui/common/useLoadEffect'
import { useRefreshOnSyncApplied } from '@/ui/common/useRefreshOnSyncApplied'
import { EncounterFormToolbar } from './EncounterFormToolbar'
import { EncounterHeader } from './EncounterHeader'
import { GrowthEntryBanner } from './GrowthEntryBanner'
import { PlausibilityConfirm, PlausibilityWarnings } from './PlausibilityPanels'
import { userFacingError } from '@/ui/common/errorMessage'
import { ListSkeleton } from '@/ui/common/ListSkeleton'
import { logFailure } from '@/telemetry/consoleSafe'
import { formatTime } from '@/ui/agenda/agendaFormat'
import type { FormAnswers } from '@kenelafia/domain/forms'

/**
 * How long typing may pause before the draft is written. Short, so a power cut costs at most this
 * much; not zero, so a burst of keystrokes is one sealed write, not twenty. Hiding the tab, closing
 * the page and leaving the form all write at once.
 */
const DRAFT_DELAY_MS = 800

/** The free-text allergies concept: the visit sets the structured allergy list beside it. */
const ALLERGIES_FREE_TEXT = 'allergies-connues'

/** The sentence for each kind of note under the action bar (read lazily: `S` follows the locale). */
const DRAFT_NOTE = {
  saved: () => S.encounter.draftSaved,
  restored: () => S.encounter.draftRestored,
  recorded: () => S.encounter.visitSavedOpen,
} as const

/** What the form holds for each concept it asks for, derived values included. */
function conceptValues(formDef: FormDefinition, state: FormState): Values {
  return Object.fromEntries(answeredConcepts(formDef, state).map((a) => [a.conceptCode, a.value]))
}

/** Active visit form: clinical engine, alerts, persistence, attachments. */
export function VisitForm({
  rt,
  session,
  nav,
  patient,
  pregnancy,
  encounter,
  formDef,
  programId,
  sourceAppointmentId,
  onBack,
  onDone,
}: {
  rt: AppRuntime
  session: Session
  nav?: ModuleNav
  patient: Patient
  pregnancy?: Pregnancy
  encounter: Encounter
  formDef: FormDefinition
  programId: ProgramId
  sourceAppointmentId?: string
  onBack: () => void
  onDone: () => void
}) {
  const root = useRef<HTMLDivElement>(null)
  const [answers, setAnswers] = useState<Record<string, unknown>>({})
  const confirm = useConfirm()
  const [loaded, setLoaded] = useState(false)
  /** Moves when this visit writes to the record what the identity band shows. */
  const [bandChanges, setBandChanges] = useState(0)
  const band = usePatientClinicalContext(rt, patient.id, bandChanges)
  const [busy, setBusy] = useState(false)
  const [saveError, setSaveError] = useState<string | null>(null)
  const [plausibilityConfirm, setPlausibilityConfirm] = useState(false)
  const [site, setSite] = useState<Awaited<ReturnType<typeof loadSite>>>(undefined)
  const [report, setReport] = useState<ConsultationReportData | null>(null)
  const [encounterInvoiceId, setEncounterInvoiceId] = useState<string | null>(null)
  /**
   * What the clinician last needs to know about the record of this visit: a draft written or
   * resumed on this workstation, or the visit saved and still open.
   */
  const [draftNote, setDraftNote] = useState<{
    kind: 'saved' | 'restored' | 'recorded'
    at: string
  } | null>(null)
  /** The visit as it was when this form opened, so that a save knows what changed elsewhere. */
  const opened = useRef<OpenedVisit | null>(null)
  const formContext = useRef<FormContext>({ today: nowIso() })
  /** Pending draft answers; cleared when the visit closes elsewhere before a flush can write. */
  const pendingDraft = useRef<FormAnswers | null>(null)
  const draftTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  /** The fields a save has stopped to show: they are checked before anything is written. */
  const [changedElsewhere, setChangedElsewhere] = useState<readonly string[]>([])
  /** Required-field errors show once the clinician has tried to finish, not on opening. */
  const [showErrors, setShowErrors] = useState(false)
  /** Edits made in this form since it opened. Its own count, not the app-wide unsaved flag. */
  const [edits, setEdits] = useState(0)
  const [billingBusy, setBillingBusy] = useState(false)
  const [billingError, setBillingError] = useState<string | null>(null)
  // Local mirror of the clearKey so marking sensitive updates the header without remounting the form.
  const [sensitive, setSensitive] = useState(encounter.sensitive === true)
  const [sensitiveBusy, setSensitiveBusy] = useState(false)
  /** Concept codes with more than one active Observation on this visit (unsynced workstations). */
  const [concurrentConcepts, setConcurrentConcepts] = useState<string[]>([])
  /**
   * Live encounter row: the prop is frozen when EncounterScreen opened the form. A colleague who
   * finishes or cancels (locally or after sync) must flip this screen to read-only without a remount.
   */
  const [liveEncounter, setLiveEncounter] = useState(encounter)
  /** True once we learned the visit closed while this form was already open (not on first paint). */
  const [closedWhileOpen, setClosedWhileOpen] = useState(false)

  // Seed only when the screen opens another visit. Live status updates come from reloadEncounter;
  // re-applying the prop on every parent render would undo a close learned while the form was open.
  useEffect(() => {
    setLiveEncounter(encounter)
    setClosedWhileOpen(false)
    // eslint-disable-next-line react-hooks/exhaustive-deps -- intentional: id only
  }, [encounter.id])

  useEffect(() => {
    setSensitive(liveEncounter.sensitive === true)
  }, [liveEncounter.id, liveEncounter.sensitive])

  // Billing is a module and a permission — both must hold. `site` loads asynchronously, so
  // this is fail-closed while it is still `undefined`: no billing action is offered until we know the
  // billing module is enabled for this site. RBAC alone would let a billing-off site bill.
  const canBill = canUseModuleAction(site, 'billing', sessionCan(session, 'billing:manage'))

  const loadEncounterInvoice = useCallback(async () => {
    const inv = await findEncounterConsultationInvoice(rt.db, liveEncounter.id)
    setEncounterInvoiceId(inv?.id ?? null)
  }, [rt, liveEncounter.id])

  useLoadEffect(loadEncounterInvoice)

  const { dirty, setDirty } = useUnsavedConsultation()
  useEffect(() => () => setDirty(false), [setDirty])
  useEffect(() => {
    if (!dirty) return
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault()
      e.returnValue = ''
    }
    window.addEventListener('beforeunload', onBeforeUnload)
    return () => window.removeEventListener('beforeunload', onBeforeUnload)
  }, [dirty])

  const loadSiteSettings = useCallback(async () => {
    setSite(await loadSite(rt.db))
  }, [rt])

  useLoadEffect(loadSiteSettings)

  const typeCode = localCodeOf(liveEncounter.type) ?? liveEncounter.type.text

  // A finished or cancelled visit is a record, not a form: it opens read-only (a summary of what was
  // recorded), and a complement is written as a signed report or an amendment below it.
  const closed = liveEncounter.status !== 'in-progress'

  const applyClosedEncounter = useCallback(
    (next: Encounter) => {
      if (next.status === 'in-progress') {
        setLiveEncounter(next)
        return
      }
      setLiveEncounter((prev) => {
        if (prev.status === 'in-progress') setClosedWhileOpen(true)
        return next
      })
      pendingDraft.current = null
      if (draftTimer.current != null) {
        clearTimeout(draftTimer.current)
        draftTimer.current = null
      }
      setDirty(false)
      setBusy(false)
      setPlausibilityConfirm(false)
      setChangedElsewhere([])
    },
    [setDirty],
  )

  const reloadEncounter = useCallback(async () => {
    const next = await rt.repos.encounters.get(liveEncounter.id)
    if (!next) return
    if (next.status === 'in-progress') {
      setLiveEncounter(next)
      return
    }
    applyClosedEncounter(next)
  }, [rt, liveEncounter.id, applyClosedEncounter])

  useRefreshOnSyncApplied(reloadEncounter)

  useEffect(() => {
    // A closed visit has no form to fill: its summary reads the record itself.
    if (closed) return
    let cancelled = false
    void (async () => {
      const obs = await encounterObservations(rt.db, rt.repos, encounter.id)
      setConcurrentConcepts(concurrentActiveConceptCodes(obs))
      const init: Record<string, unknown> = {}
      // Oldest first: later rows win, matching findActiveObservation / dose checks.
      for (const o of obs) if (!o.derived) init[o.conceptCode] = o.value
      const prefilled = await prefillFromHistory(
        rt.db,
        rt.repos,
        patient.id,
        prefillConceptCodes(formDef),
        encounter.id,
      )
      // A consultation interrupted before its save — power cut, closed tab, flat battery — left its
      // answers as the visit's in-progress response. They win over the recorded facts: they are what
      // the clinician typed last.
      const draft = await openFormResponse(rt.db, rt.repos, encounter.id, formDef.code)
      const resumed = draft?.status === 'in-progress' ? (draft.answers ?? {}) : {}
      // The history given when the pregnancy was opened (G/P…) fills the CPN's own questions until a
      // visit has answered them; what earlier visits and this one recorded wins over it.
      const asked = new Set(flattenFields(formDef).map((f) => f.conceptCode))
      const onFile = pregnancy
        ? Object.fromEntries(
            Object.entries(pregnancyHistoryAnswers(pregnancy)).filter(([code]) => asked.has(code)),
          )
        : {}
      const fromRecord = { ...onFile, ...prefilled, ...init }
      const merged = { ...fromRecord, ...resumed }
      if (!cancelled) {
        // A resumed draft counts as typed here: it is compared with the record alone.
        const show = (values: Values) => evaluateForm(formDef, values, formContext.current)
        opened.current = {
          concepts: {
            record: Object.fromEntries(obs.map((o) => [o.conceptCode, o.value])),
            shown: conceptValues(formDef, show(fromRecord)),
          },
          answers: {
            record: draft?.answers ?? NOTHING,
            shown: enteredAnswers(formDef, show(merged)),
          },
        }
        setAnswers(merged)
        if (draft && JSON.stringify(merged) !== JSON.stringify(fromRecord)) {
          setDraftNote({ kind: 'restored', at: draft.updatedAt })
        }
        setLoaded(true)
      }
    })().catch((err: unknown) => {
      // The database closing under a visit already left (logout, lock) is not a fault; anything
      // else stays loud, through the global handler (`useLoadEffect` applies the same rule).
      if (isBenignPostUnmountRejection(err, cancelled)) return
      throw err
    })
    return () => {
      cancelled = true
    }
  }, [rt, encounter.id, patient.id, formDef, closed, pregnancy])

  const ctx: FormContext = useMemo(
    () => ({
      patient: { birthDate: patient.birthDate },
      pregnancy: pregnancy ? { lmp: pregnancy.lmp, edd: pregnancy.edd } : {},
      encounter: { periodStart: encounter.periodStart, typeCode },
      today: nowIso(),
    }),
    [patient, pregnancy, encounter, typeCode],
  )

  // Read by the load, which must not run again when the patient or the visit is refreshed: it would
  // replace what is being typed.
  useEffect(() => {
    formContext.current = ctx
  }, [ctx])

  const state = useMemo(() => evaluateForm(formDef, answers, ctx), [formDef, answers, ctx])
  const answerAudience = useMemo(
    () => ({ gender: patient.gender, birthDate: patient.birthDate }),
    [patient.gender, patient.birthDate],
  )
  // Which thresholds apply — antenatal or general — turns on pregnancy. The pregnancy this visit
  // belongs to is the fact; a general visit of a patient whose pregnancy is open on the chart is
  // still a pregnancy, so it is looked up. Nothing found: not pregnant, and the general wording
  // applies — an "unknown" sex must not keep the antenatal bounds, or a male patient could be
  // warned of eclampsia.
  const [openPregnancy, setOpenPregnancy] = useState(false)
  const loadOpenPregnancy = useCallback(async () => {
    if (pregnancy) return
    setOpenPregnancy((await getCurrentPregnancy(rt.db, rt.repos, patient.id)) != null)
  }, [rt, patient.id, pregnancy])
  useLoadEffect(loadOpenPregnancy)
  const alertCtx = useMemo(
    () => ({
      birthDate: patient.birthDate,
      atIso: encounter.periodStart,
      sex: patient.gender,
      pregnant: pregnancy != null || openPregnancy,
    }),
    [patient, encounter, pregnancy, openPregnancy],
  )
  const patientAgeYears = useMemo(
    () => (patient.birthDate ? ageYears(patient.birthDate, new Date(encounter.periodStart)) : undefined),
    [patient.birthDate, encounter.periodStart],
  )
  const alerts = useMemo(
    () => (clinicalSafetyDisabled() ? [] : evaluateAlerts(state.values, alertCtx)),
    [state.values, alertCtx],
  )
  const plausibility = useMemo(
    () => checkPlausibility(state.values, { ageYears: patientAgeYears }),
    [state.values, patientAgeYears],
  )
  // The word under each flagged field: the alert rules first, then the entry checks, the more
  // serious finding winning when both speak about one value. Display only — what the rules found is
  // listed in full in the notes above the form.
  const fieldFlags = useMemo(() => {
    const flags: Record<string, FieldFlag> = {}
    const raise = (code: string, flag: FieldFlag) => {
      if (flags[code]?.tone !== 'alert') flags[code] = flag
    }
    for (const a of alerts) {
      if (a.level === 'critical')
        raise(a.conceptCode, { tone: 'alert', word: S.encounter.levelCritical })
      else if (a.level === 'warning')
        raise(a.conceptCode, { tone: 'warn', word: S.encounter.levelWarning })
    }
    for (const p of plausibility) {
      raise(
        p.conceptCode,
        p.refused
          ? { tone: 'alert', word: S.encounter.valueImpossible }
          : { tone: 'warn', word: S.encounter.valueToCheck },
      )
    }
    for (const code of concurrentConcepts) {
      raise(code, { tone: 'warn', word: S.encounter.concurrentMeasureFlag })
    }
    return flags
  }, [alerts, plausibility, concurrentConcepts])
  const growthAlerts = useMemo(
    () =>
      clinicalSafetyDisabled()
        ? []
        : growthEntryAlerts(state.values, patient, encounter.periodStart ?? nowIso()),
    [state.values, patient, encounter.periodStart],
  )

  // The answers as they stand are written as a draft shortly after each change, and at once when the
  // tab is hidden, the page closes or the form is left. A ref, not state: the flush that runs on the
  // way out must see the latest answers without waiting for a render.
  const pregnancyId = pregnancy?.id
  const writeDraft = useCallback(async () => {
    if (draftTimer.current != null) {
      clearTimeout(draftTimer.current)
      draftTimer.current = null
    }
    const pending = pendingDraft.current
    if (!pending) return
    pendingDraft.current = null
    try {
      // Asked for before anything else is awaited: a form opened on this visit right after this one
      // is left waits for the write (`openFormResponse`).
      const saved = await saveFormDraft(
        rt.db,
        rt.repos,
        {
          formDef,
          patientId: patient.id,
          encounterId: liveEncounter.id,
          pregnancyId,
          answers: pending,
          opened: opened.current?.answers,
        },
        session.ctx,
      )
      if (saved && opened.current) {
        opened.current = {
          ...opened.current,
          answers: afterWrite(opened.current.answers, saved.answers ?? NOTHING, pending),
        }
      }
      if (saved) {
        setDraftNote({ kind: 'saved', at: saved.updatedAt })
        // Nothing typed since: leaving the page would lose nothing, so it need not ask.
        if (!pendingDraft.current) setDirty(false)
      }
      // Nothing is written in a visit closed elsewhere: the form closes too.
      if (!saved) await reloadEncounter()
    } catch (err) {
      // The leave-page warning stays armed (`dirty` is untouched): that is the fallback.
      logFailure('visitForm.draft', err)
    }
  }, [rt, formDef, patient.id, liveEncounter.id, pregnancyId, session.ctx, setDirty, reloadEncounter])

  useEffect(() => {
    if (!loaded || edits === 0 || closed) return
    pendingDraft.current = enteredAnswers(formDef, state)
    if (draftTimer.current != null) clearTimeout(draftTimer.current)
    draftTimer.current = setTimeout(() => void writeDraft(), DRAFT_DELAY_MS)
  }, [loaded, edits, formDef, state, writeDraft, closed])

  useEffect(() => {
    const flush = () => void writeDraft()
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') flush()
      else void reloadEncounter()
    }
    window.addEventListener('pagehide', flush)
    document.addEventListener('visibilitychange', onVisibility)
    return () => {
      window.removeEventListener('pagehide', flush)
      document.removeEventListener('visibilitychange', onVisibility)
      flush()
    }
  }, [writeDraft, reloadEncounter])

  const gaLabel =
    typeof state.values['age-gestationnel-sa'] === 'number' ||
    typeof state.values['age-gestationnel-sa'] === 'string'
      ? String(state.values['age-gestationnel-sa'])
      : undefined

  async function billConsultation() {
    if (!canBill || encounterInvoiceId) return
    setBillingBusy(true)
    setBillingError(null)
    try {
      // The default prices are for whoever sets prices; the till alone bills on those that exist.
      if (sessionCan(session, 'billing:tariffs')) {
        await seedDefaultTariffs(rt.db, rt.repos, session.ctx)
      }
      const inv = await billEncounterConsultation(
        rt.db,
        rt.repos,
        { patientId: patient.id, encounterId: liveEncounter.id, programId },
        session.ctx,
      )
      setEncounterInvoiceId(inv.id)
    } catch {
      setBillingError(S.encounter.billError)
    } finally {
      setBillingBusy(false)
    }
  }

  async function toggleSensitive() {
    if (!sessionCan(session, 'clinical:write')) return
    const next = !sensitive
    if (next) {
      if (!(await confirm({ message: S.encounter.markSensitiveConfirm, danger: true }))) return
    }
    setSensitiveBusy(true)
    try {
      const updated = await markEncounterSensitive(rt.db, rt.repos, liveEncounter.id, next, session.ctx)
      setSensitive(updated.sensitive ?? next)
    } finally {
      setSensitiveBusy(false)
    }
  }

  /**
   * Shows what was recorded or drafted elsewhere since the form opened, where the person changed
   * nothing. What depends on those values is computed again (body mass index, alerts), so they must
   * be checked before anything is saved. Returns whether there was anything to show.
   */
  async function showNewerValues(): Promise<boolean> {
    const at = opened.current
    if (!at) return false
    const record = await readVisitRecord(rt.db, rt.repos, liveEncounter.id, formDef.code)
    const concepts = keptFromRecord(at.concepts, record.concepts, conceptValues(formDef, state))
    const questions = keptFromRecord(at.answers, record.answers, enteredAnswers(formDef, state))
    const changed = flattenFields(formDef).flatMap((field) => {
      const { linkId, conceptCode } = field
      if (questions.has(linkId)) return [{ field, value: record.answers[linkId] }]
      if (!conceptCode || !concepts.has(conceptCode)) return []
      return [{ field, value: record.concepts[conceptCode] }]
    })
    const byQuestion = (list: typeof changed) =>
      Object.fromEntries(list.map((c) => [c.field.linkId, c.value]))
    // A question this form hides cannot be checked: the write keeps what the record holds for it.
    const { enabled } = evaluateForm(formDef, { ...answers, ...byQuestion(changed) }, ctx)
    const visible = changed.filter((c) => enabled[c.field.linkId])
    const inputs = visible.filter((c) => !c.field.calculatedExpression)
    if (inputs.length === 0) return false
    // From here, changing or erasing one of those values is the person's choice. An input has two
    // records, its answer and its observation: the form is now open on both. A computed value too,
    // or the one a colleague's input gave could outlive that input.
    opened.current = {
      concepts: afterShowing(
        at.concepts,
        record.concepts,
        Object.fromEntries(
          visible.flatMap((c) => (c.field.conceptCode ? [[c.field.conceptCode, c.value]] : [])),
        ),
      ),
      answers: afterShowing(at.answers, record.answers, byQuestion(inputs)),
    }
    setAnswers((current) => ({ ...current, ...byQuestion(inputs) }))
    setEdits((n) => n + 1)
    const names = inputs.map((c) => fieldLabel(c.field))
    setChangedElsewhere((before) => [...new Set([...before, ...names])])
    return true
  }

  async function persist(finish: boolean, skipPlausibility = false) {
    // A measure that could not be read is not in the answers: saving now would leave it out.
    if (focusUnreadNumber(root.current)) return
    if (finish && Object.keys(state.errors).length > 0) {
      setShowErrors(true)
      return
    }
    const decision = plausibilitySaveDecision(plausibility, skipPlausibility)
    if (decision === 'refused') {
      setPlausibilityConfirm(false)
      setSaveError(S.encounter.plausibilityRefused)
      return
    }
    if (decision === 'confirm') {
      setPlausibilityConfirm(true)
      return
    }
    setBusy(true)
    setSaveError(null)
    try {
      const current = await rt.repos.encounters.get(liveEncounter.id)
      if (!current || current.status !== 'in-progress') {
        if (current) applyClosedEncounter(current)
        else setBusy(false)
        return
      }
      if (await showNewerValues()) {
        setPlausibilityConfirm(false)
        setBusy(false)
        return
      }
      // The save writes everything the draft would have; a draft landing after it would only
      // re-write the same answers, or be refused once the visit is completed.
      pendingDraft.current = null
      if (draftTimer.current != null) clearTimeout(draftTimer.current)
      // Values the system fills in at closing time persist as derived, with their recipe: written as
      // plain answers, an algorithm's output would be indistinguishable from the midwife's own.
      const suggestion = finish
        ? closingSuggestions({
            programId,
            values: state.values,
            alerts,
            pregnancy,
            site,
            visitCode: typeCode,
          })
        : { values: {}, provenance: new Map<string, DerivationProvenance>() }
      const finalValues = { ...state.values, ...suggestion.values }
      const tempState = { ...state, values: finalValues }
      await saveFilledForm(
        rt.db,
        rt.repos,
        {
          formDef,
          patientId: patient.id,
          encounterId: liveEncounter.id,
          pregnancyId: pregnancy?.id,
          answers: enteredAnswers(formDef, tempState),
          answered: answeredConcepts(formDef, tempState),
          effectiveDateTime: liveEncounter.periodStart,
          suggested: suggestion.provenance,
          derivationProvenance,
          status: finish ? 'completed' : 'in-progress',
          opened: opened.current ?? undefined,
        },
        session.ctx,
      )
      setChangedElsewhere([])
      if (opened.current) {
        const record = await readVisitRecord(rt.db, rt.repos, liveEncounter.id, formDef.code)
        opened.current = {
          concepts: afterWrite(
            opened.current.concepts,
            record.concepts,
            conceptValues(formDef, tempState),
          ),
          answers: afterWrite(
            opened.current.answers,
            record.answers,
            enteredAnswers(formDef, tempState),
          ),
        }
      }
      if (finish) {
        const nextDate =
          typeof finalValues['date-prochaine-cpn'] === 'string'
            ? finalValues['date-prochaine-cpn'].slice(0, 10)
            : typeof finalValues['date-prochain-rdv'] === 'string'
              ? finalValues['date-prochain-rdv'].slice(0, 10)
              : undefined
        await finishEncounterWithFollowUp(rt.db, rt.repos, liveEncounter.id, nowIso(), session.ctx, {
          patientId: patient.id,
          nextProgramId: programId,
          nextAppointmentDate: nextDate,
          sourceAppointmentId,
        })
      }
      setDirty(false)
      if (finish) {
        onDone()
        return
      }
      // Saved, not finished: the clinician stays on the visit. Leaving it would drop it from the
      // chart's history (which lists only finished visits), and a later "Démarrer" would open a
      // second one beside it.
      setDraftNote({ kind: 'recorded', at: nowIso() })
      setBusy(false)
      // After the form is usable again: a save that kept both concurrent values must still say so;
      // a correction clears them. Failure here must not leave the visit stuck busy.
      void encounterObservations(rt.db, rt.repos, liveEncounter.id)
        .then((after) => setConcurrentConcepts(concurrentActiveConceptCodes(after)))
        .catch((err: unknown) => logFailure('visit.concurrentMeasures', err))
    } catch (e) {
      if (e instanceof EncounterClosedError) {
        void reloadEncounter()
        setBusy(false)
        return
      }
      setSaveError(userFacingError(e))
      setBusy(false)
    }
  }

  async function doCancel() {
    if (closed) {
      onBack()
      return
    }
    if (dirty && !(await confirm({ message: S.encounter.cancelConfirm, danger: true }))) return
    setBusy(true)
    try {
      await cancelEncounter(rt.db, rt.repos, liveEncounter.id, session.ctx)
      setDirty(false)
      onBack()
    } catch (e) {
      setSaveError(userFacingError(e))
      setBusy(false)
    }
  }

  async function openReport() {
    const obs = await encounterObservations(rt.db, rt.repos, liveEncounter.id)
    setReport(
      buildConsultationReport({
        patient,
        encounter: liveEncounter,
        observations: obs,
        practitionerName: await encounterPractitionerName(rt, liveEncounter, session.user.name),
        practitionerNumber: await professionalNumber(
          rt,
          primaryPerformerId(liveEncounter) ?? session.user.id,
        ),
        at: nowIso(),
      }),
    )
  }

  const errorCount = showErrors ? Object.keys(state.errors).length : 0
  const mayReadSensitive = sessionCan(session, 'clinical:read:sensitive')
  const withheldSensitive = sensitive && !mayReadSensitive

  if (withheldSensitive) {
    return (
      <div className="flex flex-col gap-6">
        <Button variant="quiet" onPress={onBack} className="self-start">
          <ArrowLeft size={16} aria-hidden /> {S.common.back}
        </Button>
        <Alert tone="warn" role="status" icon={<ShieldAlert size={16} aria-hidden />}>
          <p className="font-semibold">{S.encounter.sensitiveWithheldTitle}</p>
          <p className="mt-1 text-sm">{S.encounter.sensitiveWithheldBody}</p>
        </Alert>
      </div>
    )
  }

  return (
    <div ref={root} className="flex flex-col gap-6">
      <Button variant="quiet" onPress={onBack} className="self-start">
        <ArrowLeft size={16} aria-hidden /> {S.common.back}
      </Button>
      {/* A direct child of the page column: the band stays sticky over the whole visit. */}
      <EncounterPatientStrip patient={patient} context={band} />

      <EncounterHeader
        encounter={{ ...liveEncounter, sensitive }}
        gaLabel={gaLabel}
        nav={nav}
        canBill={canBill}
        encounterInvoiceId={encounterInvoiceId}
        billingBusy={billingBusy}
        sensitiveBusy={sensitiveBusy}
        onOpenReport={() => void openReport()}
        onBillConsultation={() => void billConsultation()}
        onToggleSensitive={
          sessionCan(session, 'clinical:write') ? () => void toggleSensitive() : undefined
        }
      />

      {billingError ? (
        <Alert tone="error" role="alert">
          {billingError}
        </Alert>
      ) : null}

      {closedWhileOpen ? (
        <Alert tone="warn" role="alert">
          {S.encounter.closedElsewhere}
        </Alert>
      ) : null}

      {closed ? <ClosedVisitSummary rt={rt} patient={patient} encounter={liveEncounter} /> : null}

      {closed ? null : (
        <>
          <ClinicalContentWarning />
          <ConcurrentMeasuresBanner conceptCodes={concurrentConcepts} />
          {clinicalSafetyDisabled() ? (
            <Alert tone="info" icon={<Info size={16} aria-hidden />}>
              {S.encounter.decisionSupportOff}
            </Alert>
          ) : (
            <ClinicalAlertBanner alerts={alerts} />
          )}
          <PlausibilityWarnings items={plausibility} />
          <GrowthEntryBanner alerts={growthAlerts} />
          <PreventionDueBanner
            values={state.values}
            visitDateIso={liveEncounter.periodStart.slice(0, 10)}
          />
        </>
      )}

      {/* No field before the band has its allergies: nobody writes without seeing them, and a band that
          grows later moves the page, which closes an open list and empties what was typed in it. */}
      {closed ? null : loaded && !band.loading ? (
        <FormRenderer
          def={formDef}
          state={state}
          answers={answers}
          flags={fieldFlags}
          patient={answerAudience}
          at={liveEncounter.periodStart}
          showErrors={showErrors}
          renderField={(item, field) =>
            item.conceptCode === ALLERGIES_FREE_TEXT ? (
              <VisitAllergies
                rt={rt}
                session={session}
                patientId={patient.id}
                encounterId={liveEncounter.id}
                freeText={answers[item.linkId]}
                onChanged={() => setBandChanges((n) => n + 1)}
                field={field}
              />
            ) : undefined
          }
          onChange={(linkId, value) => {
            setAnswers((a) => ({ ...a, [linkId]: value }))
            setEdits((n) => n + 1)
            setDirty(true)
          }}
          // Only when this visit belongs to a pregnancy: the flowsheet is scoped to one pregnancy
          // (usePregnancyFlowsheet), and a programme without that context renders the group as an
          // ordinary — here empty — group rather than a flowsheet of the wrong scope.
          renderLongitudinal={
            pregnancy
              ? () => <PregnancyFlowsheetPanel rt={rt} session={session} pregnancy={pregnancy} />
              : undefined
          }
        />
      ) : (
        <ListSkeleton rows={4} />
      )}

      {closed ? null : (
        <EncounterFormToolbar
          session={session}
          nav={nav}
          patientId={patient.id}
          encounterId={liveEncounter.id}
          busy={busy}
          errorCount={errorCount}
          saveError={saveError}
          draftNote={
            draftNote ? fmt(DRAFT_NOTE[draftNote.kind](), { time: formatTime(draftNote.at) }) : undefined
          }
          onSave={() => void persist(false)}
          onFinish={() => void persist(true)}
          onCancel={() => void doCancel()}
        >
          {changedElsewhere.length > 0 ? (
            <Alert tone="warn" role="alert">
              {fmt(S.encounter.changedElsewhere, { fields: changedElsewhere.join(', ') })}
            </Alert>
          ) : null}
          {plausibilityConfirm ? (
            <PlausibilityConfirm
              onConfirm={() => void persist(true, true)}
              onCancel={() => setPlausibilityConfirm(false)}
            />
          ) : null}
        </EncounterFormToolbar>
      )}

      {sessionCan(session, 'clinical:read') ? (
        <EncounterAttachmentsPanel
          rt={rt}
          session={session}
          patientId={patient.id}
          encounterId={liveEncounter.id}
        />
      ) : null}

      {liveEncounter.status === 'finished' && site ? (
        <>
          <ReportsPanel
            rt={rt}
            site={site}
            session={session}
            patient={patient}
            encounter={liveEncounter}
          />
          <ReportsPanel
            rt={rt}
            site={site}
            session={session}
            patient={patient}
            encounter={liveEncounter}
            variant="letter"
          />
        </>
      ) : null}

      {report && site ? (
        <PrintConsultationReport data={report} site={site} onClose={() => setReport(null)} />
      ) : null}
    </div>
  )
}
