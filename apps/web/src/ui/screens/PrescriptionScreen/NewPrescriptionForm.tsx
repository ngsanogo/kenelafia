import { useCallback, useMemo, useState, type FormEvent } from 'react'
import { useLoadable } from '@/ui/common/useLoadable'
import { TemplateBar } from '../PrescriptionTemplates'
import { AlertTriangle, Link2, RefreshCw, Search } from 'lucide-react'
import { Alert, Button, SectionHeading } from '@/ui/common/primitives'
import { S, fmt } from '@/i18n'
import { formatRecordedDay } from '@/ui/agenda/agendaFormat'
import type { ModuleScreenProps } from '@/ui/modules/contract'
import type { WriteContext } from '@/repo/repository'
import type {
  AllergyIntolerance,
  MedicationLine,
  Patient,
  Prescription,
} from '@kenelafia/domain/entities'
import {
  prescribe,
  revisePrescription,
  listPatientOngoingLines,
  PrescriptionAlreadyRevisedError,
  PrescriptionNotRevisableError,
  PrescriptionSafetyError,
  PrescriptionSealBrokenError,
} from '@/repo/prescriptions'
import { userFacingError } from '@/ui/common/errorMessage'
import { listActivePatientAllergies } from '@/repo/allergies'
import { lastKnownWeightKg } from '@/repo/clinical'
import { getCurrentPregnancy } from '@/repo/pregnancy'
import { ageYears } from '@kenelafia/domain/birthDate'
import { unlistedAllergySummary } from '@/clinical/allergySummary'
import { gestationalAge } from '@/clinical/obstetric'
import { checkPrescriptionSafety, hasBlockingFinding } from '@kenelafia/domain/prescriptionSafety'
import { signedDrugInteractions } from '@/clinical/signedSafetyCatalog'
import { clinicalSafetyDisabled } from '@/demo/config'
import { clearableText } from '@/core/clearableField'
import { sessionActor, type Session } from '@/auth/session'
import {
  MEDICATION_CATALOG,
  searchMedications,
  type MedicationCatalogItem,
} from '@kenelafia/domain/prescriptionCatalog'
import { formatPatientName } from '@/ui/patient/patientLabels'
import { PatientAllergyNames } from '@/ui/patient/PatientClinicalContextLine'
import { PatientIdentityBanner } from '@/ui/patient/PatientIdentityBanner'
import { SafetyPanel } from '@/ui/settings/SafetyPanel'
import {
  type DraftLine,
  type SafetyReadFailures,
  canIssuePrescription,
  failedSafetyReadsNeeded,
  lineFromCatalog,
  linesFromMedication,
  lineState,
  toMedicationLine,
} from '@/ui/screens/prescriptionForm'
import { usePatientQuickSearch } from '@/ui/patient/usePatientQuickSearch'
import { PrescriptionSafetyScope } from '@/ui/screens/PrescriptionSafetyScope'
import { catalogMedicationLabel, externalTreatmentLabel } from '@/ui/pharmacy/medicationText'
import { PatientPicker } from '@/ui/patient/PatientPicker'
import { PrescriptionLinesEditor } from './PrescriptionLinesEditor'
import { MedReconciliationPanel } from './MedReconciliationPanel'
import { CELL, SEARCH_WELL } from './lineUi'

/** Stable empty lists while a safety read is in flight, so the findings memo does not re-run. */
const NO_ALLERGIES: AllergyIntolerance[] = []
const NO_ONGOING_LINES: MedicationLine[] = []

/** New or revised prescription: patient search → build medication lines → issue / revise. */
export function NewPrescriptionForm({
  rt,
  ctx,
  session,
  initialPatient,
  encounterId,
  renewing,
  revising,
  onCancel,
  onIssued,
  onFailed,
}: {
  rt: ModuleScreenProps['rt']
  ctx: WriteContext
  /** Needed for the audit actor: `ctx` has no readable name, and an override trace without one is poor. */
  session: Session
  initialPatient?: Patient
  encounterId?: string
  /** When set, the form starts from this past prescription's lines: a renewal, a new issue. */
  renewing?: Prescription | null
  /** When set, the form revises this active prescription instead of creating a first issue. */
  revising?: Prescription | null
  onCancel: () => void
  onIssued: (patientName: string) => void
  onFailed?: () => void
}) {
  const [query, setQuery] = useState('')
  const [selected, setSelected] = useState<Patient | null>(initialPatient ?? null)
  const found = usePatientQuickSearch(rt, query, selected !== null && !revising)
  const [medQuery, setMedQuery] = useState('')
  const [lines, setLines] = useState<DraftLine[]>(() => {
    const from = revising ?? renewing
    return from ? linesFromMedication(from.lines) : []
  })
  const [notes, setNotes] = useState(() => revising?.notes ?? '')
  const [busy, setBusy] = useState(false)
  const [submitError, setSubmitError] = useState<string | null>(null)
  const [overrideReason, setOverrideReason] = useState('')

  /**
   * Loads the patient's active allergies, last known weight and ongoing pregnancy through the
   * repository, never a raw Dexie row: those fields live inside the encrypted envelope. A missing
   * weight or pregnancy leaves the field undefined (shows as a `*-unverifiable` advisory); a failed
   * read is different and goes through `useLoadable` so it holds the issue button instead of reading
   * as an empty result.
   */
  const patientId = selected?.id
  const loadAllergies = useCallback(
    async (): Promise<AllergyIntolerance[]> =>
      patientId ? listActivePatientAllergies(rt.db, rt.repos, patientId) : [],
    [rt, patientId],
  )
  const loadWeight = useCallback(
    async () => ({ kg: patientId ? await lastKnownWeightKg(rt.db, rt.repos, patientId) : undefined }),
    [rt, patientId],
  )
  const loadPregnancy = useCallback(async () => {
    const preg = patientId ? await getCurrentPregnancy(rt.db, rt.repos, patientId) : undefined
    return {
      pregnancy: preg
        ? {
            gestationalAgeWeeks: preg.lmp
              ? gestationalAge(preg.lmp, new Date().toISOString())?.weeks
              : undefined,
          }
        : undefined,
    }
  }, [rt, patientId])
  const loadActiveTreatments = useCallback(async () => {
    if (!patientId) return []
    // A treatment taken outside is named with its source, so an alert says where it comes from.
    return listPatientOngoingLines(rt.db, rt.repos, patientId, {
      excludePrescriptionId: revising?.id,
      externalLabel: externalTreatmentLabel,
    })
  }, [rt, patientId, revising?.id])
  const allergyRead = useLoadable(loadAllergies)
  const weightRead = useLoadable(loadWeight)
  const pregnancyRead = useLoadable(loadPregnancy)
  const activeTreatmentsRead = useLoadable(loadActiveTreatments)
  const allergies = allergyRead.data ?? NO_ALLERGIES
  // Once the list has answered: before that, a text that repeats it would look unchecked.
  const uncheckedAllergy =
    selected && allergyRead.data ? unlistedAllergySummary(selected, allergyRead.data) : undefined
  const weightKg = weightRead.data?.kg
  const pregnancy = pregnancyRead.data?.pregnancy
  const ongoingLines = activeTreatmentsRead.data ?? NO_ONGOING_LINES
  const failedReads: SafetyReadFailures = {
    allergies: allergyRead.loadError !== null,
    weight: weightRead.loadError !== null,
    pregnancy: pregnancyRead.loadError !== null,
    activeTreatments: activeTreatmentsRead.loadError !== null,
  }
  // Still in flight: the barrier would run on facts it does not have yet.
  const safetyPending =
    selected !== null &&
    [allergyRead, weightRead, pregnancyRead, activeTreatmentsRead].some(
      (r) => r.data === null && r.loadError === null,
    )
  // With no check in this build, a read that failed matters only for what the page then cannot
  // show: the allergies of the band. A message about a check that never runs would contradict it.
  const safetyOff = clinicalSafetyDisabled()
  const unreadNotes = safetyOff
    ? failedReads.allergies
      ? [S.prescription.allergiesUnread]
      : []
    : [
        failedReads.allergies && S.prescription.safetyReadAllergiesFailed,
        failedReads.weight && S.prescription.safetyReadWeightFailed,
        failedReads.pregnancy && S.prescription.safetyReadPregnancyFailed,
        failedReads.activeTreatments && S.prescription.safetyReadActiveTreatmentsFailed,
      ].filter((note): note is string => typeof note === 'string')
  function retrySafetyReads() {
    if (failedReads.allergies) void allergyRead.reload()
    if (failedReads.weight) void weightRead.reload()
    if (failedReads.pregnancy) void pregnancyRead.reload()
    if (activeTreatmentsRead.loadError !== null) void activeTreatmentsRead.reload()
  }

  /**
   * Findings are computed as the prescriber types, not on submit: an alert after the record is
   * written is a report, not a barrier. `prescribe` re-runs the same rule, so this screen is never
   * the only guard.
   */
  const completeLines = useMemo(
    () => lines.filter((l) => lineState(l) === 'complete').map(toMedicationLine),
    [lines],
  )
  const findings = useMemo(() => {
    // The image that ships leaves this empty. See clinicalSafetyDisabled().
    if (clinicalSafetyDisabled()) return []
    return checkPrescriptionSafety(
      completeLines,
      allergies,
      selected ? { ageYears: ageYears(selected.birthDate), weightKg, pregnancy } : undefined,
      { interactions: signedDrugInteractions(), ongoingLines },
    )
  }, [completeLines, allergies, selected, weightKg, pregnancy, ongoingLines])
  const blocked = hasBlockingFinding(findings)
  const heldByFailedRead =
    selected !== null &&
    failedSafetyReadsNeeded(completeLines, failedReads, ageYears(selected.birthDate)).length > 0

  const medMatches = useMemo(
    () => (medQuery.trim() ? searchMedications(medQuery, 8) : MEDICATION_CATALOG.slice(0, 8)),
    [medQuery],
  )

  // Issues only when every line is complete or blank, so a medication whose posology was forgotten
  // is never silently dropped. A blocking safety finding also holds the button until a reason is
  // written. The rule lives in `prescriptionForm.ts`, where it is tested.
  const canIssue =
    canIssuePrescription(lines, findings, overrideReason) && !heldByFailedRead && !safetyPending

  function addFromCatalog(m: MedicationCatalogItem) {
    setLines((prev) => [...prev, lineFromCatalog(m)])
    setMedQuery('')
  }

  async function submit(e: FormEvent) {
    e.preventDefault()
    if (!selected || !canIssue) return
    setBusy(true)
    setSubmitError(null)
    try {
      const input = {
        patientId: selected.id,
        lines: completeLines,
        // Revise prefills prior notes; emptying must clear on the successor (`clearableText`).
        notes: clearableText(notes, revising?.notes),
        encounterId: revising?.encounterId ?? encounterId,
        // Sent only when something is actually blocked, so a reason typed then resolved does not
        // manufacture an override trace for a prescription that no longer conflicts.
        safetyOverrideReason: blocked ? overrideReason.trim() : undefined,
      }
      const audit = { actor: sessionActor(session) }
      if (revising) {
        await revisePrescription(rt.db, rt.repos, revising.id, input, ctx, audit)
      } else {
        await prescribe(rt.db, rt.repos, input, ctx, audit)
      }
      onIssued(formatPatientName(selected))
    } catch (err) {
      if (
        err instanceof PrescriptionAlreadyRevisedError ||
        err instanceof PrescriptionNotRevisableError
      ) {
        onFailed?.()
        return
      }
      // Said in the form, which stays open with what the prescriber typed: a rejection that escaped
      // to the global handler lost the context and the lines along with it.
      if (err instanceof PrescriptionSealBrokenError) setSubmitError(S.prescription.reviseSealBroken)
      else if (err instanceof PrescriptionSafetyError)
        setSubmitError(S.prescription.safetyBlockedAtIssue)
      else setSubmitError(userFacingError(err, S.prescription.issueFailed))
    } finally {
      setBusy(false)
    }
  }

  const linked = (revising?.encounterId ?? encounterId) !== undefined

  return (
    <form onSubmit={(e) => void submit(e)} className="flex flex-col gap-6">
      {!selected ? (
        <>
          <h1 className="text-xl font-semibold text-ink">{S.prescription.newRx}</h1>
          <PatientPicker
            label={S.prescription.searchPatient}
            query={query}
            onQuery={setQuery}
            found={found}
            onPick={setSelected}
          />
        </>
      ) : (
        <>
          <PatientIdentityBanner
            patient={selected}
            hasOngoingPregnancy={pregnancy !== undefined}
            activeAllergyCount={allergies.length}
          >
            <div className="mt-2 text-sm">
              <PatientAllergyNames patient={selected} allergies={allergies} />
            </div>
          </PatientIdentityBanner>
          <SectionHeading
            size="lg"
            title={
              revising
                ? S.prescription.reviseTitle
                : renewing
                  ? S.prescription.renewTitle
                  : S.prescription.newRx
            }
            description={
              linked ? (
                <span className="inline-flex items-center gap-1">
                  <Link2 size={14} aria-hidden /> {S.prescription.linkedEncounter}
                </span>
              ) : undefined
            }
          />
          {renewing ? (
            <Alert tone="info">
              {fmt(S.prescription.renewHint, { date: formatRecordedDay(renewing.prescribedAt) })}
            </Alert>
          ) : null}
          {revising ? (
            <Alert tone="info">
              {fmt(S.prescription.reviseHint, { date: formatRecordedDay(revising.prescribedAt) })}
            </Alert>
          ) : null}

          <PrescriptionSafetyScope />

          <TemplateBar
            rt={rt}
            ctx={ctx}
            lines={completeLines}
            onUse={(added) =>
              setLines((current) => [
                ...current.filter((l) => lineState(l) !== 'blank'),
                ...linesFromMedication(added),
              ])
            }
          />

          {/* Catalog picker (convenience): a pick adds a line, the posology is still typed. */}
          <div className="flex flex-col gap-2">
            <div className={SEARCH_WELL}>
              <Search size={16} className="shrink-0 text-muted" aria-hidden />
              <input
                type="search"
                value={medQuery}
                onChange={(e) => setMedQuery(e.target.value)}
                placeholder={S.prescription.searchMed}
                aria-label={S.prescription.searchMed}
                className="min-h-11 w-full min-w-0 bg-transparent py-2 text-base text-ink outline-none placeholder:text-muted"
              />
            </div>
            <div className="flex flex-wrap gap-2">
              {medMatches.map((m) => (
                <button
                  key={m.code}
                  type="button"
                  onClick={() => addFromCatalog(m)}
                  className="min-h-11 rounded-md bg-fill px-3 text-left text-base text-ink transition-colors hover:bg-fill-strong"
                >
                  + {catalogMedicationLabel(m)}
                </button>
              ))}
            </div>
            <p className="text-xs text-muted">{S.prescription.catalogNote}</p>
          </div>

          <PrescriptionLinesEditor lines={lines} onChange={setLines} />

          <MedReconciliationPanel rt={rt} patientId={selected.id} draftLines={completeLines} />

          {unreadNotes.length > 0 ? (
            <Alert tone="error" role="alert" icon={<AlertTriangle size={16} aria-hidden />}>
              <ul className="flex flex-col gap-1">
                {unreadNotes.map((note) => (
                  <li key={note}>{note}</li>
                ))}
              </ul>
              <Button className="mt-2" onPress={retrySafetyReads}>
                <RefreshCw size={16} aria-hidden /> {S.prescription.safetyReadRetry}
              </Button>
            </Alert>
          ) : null}

          {uncheckedAllergy && !safetyOff ? (
            <Alert tone="warn" icon={<AlertTriangle size={16} aria-hidden />}>
              {fmt(S.prescription.safetyFreeTextAllergy, { allergy: uncheckedAllergy })}
            </Alert>
          ) : null}

          <SafetyPanel
            findings={findings}
            blocked={blocked}
            overrideReason={overrideReason}
            onOverrideReason={setOverrideReason}
            prescriberRole={ctx.role ?? undefined}
            showInteractionSilence={completeLines.length >= 2 && !safetyOff}
          />

          <label className="flex flex-col gap-2">
            <span className="text-sm font-medium text-ink">{S.prescription.notes}</span>
            <textarea
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              rows={2}
              className={`${CELL} text-base`}
            />
          </label>
        </>
      )}

      {submitError ? (
        <Alert tone="error" role="alert" icon={<AlertTriangle size={16} aria-hidden />}>
          {submitError}
        </Alert>
      ) : null}
      <div className="flex flex-wrap gap-2">
        {selected ? (
          <Button type="submit" variant="primary" isDisabled={busy || !canIssue}>
            {busy
              ? revising
                ? S.prescription.revising
                : S.prescription.issuing
              : revising
                ? S.prescription.reviseIssue
                : S.prescription.issue}
          </Button>
        ) : null}
        <Button variant="quiet" onPress={onCancel}>
          {S.prescription.cancel}
        </Button>
      </div>
    </form>
  )
}
