import { useEffect, useRef, useState, type FormEvent } from 'react'
import { ChevronDown } from 'lucide-react'
import { Alert, Button } from '@/ui/common/primitives'
import { S, fmt } from '@/i18n'
import { todayLocalIso } from '@/core/clock'
import { formatRecordedDate } from '@/ui/agenda/agendaFormat'
import type { AppRuntime } from '@/app/runtime'
import type { Session } from '@/auth/session'
import type {
  AboGroup,
  AdministrativeGender,
  MaritalStatus,
  Patient,
  RhesusFactor,
} from '@kenelafia/domain/entities'
import type { DuplicateCandidate } from '@/repo/patientIndex'
import { birthDateFromDraft, emptyBirthDate, type BirthDateDraft } from './BirthDateField'
import {
  coverageForSave,
  coverageInputFromPatient,
  type CoverageInput,
} from '@kenelafia/domain/coverage'
import { draftFromPatient } from './patientFormDraft'
import { onlyChanged } from './patientFormChanges'
import { normalizeBloodGroup } from '@kenelafia/domain/bloodGroup'
import { validateIdentifiers } from './patientIdentifierInput'
import { clearableChoice, clearableList, clearableText } from '@/core/clearableField'
import type { PatientIdentifier } from '@/core/identifier'
import { PatientDuplicateReview } from './PatientDuplicateReview'
import { PatientFormAdminFields, PatientFormIdentityFields } from './PatientFormFields'
import { userFacingError } from '@/ui/common/errorMessage'
import { formatPatientName } from './patientLabels'
import { formatDisplayReadableId } from '@kenelafia/domain/identity'
import { useCurrency } from '@/ui/common/money'
import { UNREAD_NUMBER } from '@/ui/common/typedNumber'

/** Why a value was refused at save, by field; written under that field. */
interface FieldErrors {
  family?: string
  given?: string
  birth?: string
  identifiers?: string
  deceasedDate?: string
}

export function PatientForm({
  rt,
  session,
  patient,
  nationalIdName,
  onSaved,
  onOpenExisting,
  onCancel,
}: {
  rt: AppRuntime
  session: Session
  patient?: Patient
  nationalIdName?: string
  onSaved: (p: Patient) => void
  onOpenExisting: (id: string) => void
  onCancel: () => void
}) {
  const editing = patient != null
  const [family, setFamily] = useState(patient?.family ?? '')
  const [given, setGiven] = useState(patient?.given.join(' ') ?? '')
  // 'unknown' like maritalStatus/rhesus below — never a silent guess: a pre-selected value would be
  // recorded as fact without the user choosing, and downstream sex-keyed logic (growth curves,
  // mother-link refusal) trusts it, so 'unknown' keeps both fail-closed.
  const [gender, setGender] = useState<AdministrativeGender>(patient?.gender ?? 'unknown')
  const [birth, setBirth] = useState<BirthDateDraft>(
    patient ? draftFromPatient(patient) : emptyBirthDate(),
  )
  const [village, setVillage] = useState(patient?.village ?? '')
  const [commune, setCommune] = useState(patient?.commune ?? '')
  const [phone, setPhone] = useState(patient?.phone ?? '')
  const [email, setEmail] = useState(patient?.email ?? '')
  const [address, setAddress] = useState(patient?.address ?? '')
  const [city, setCity] = useState(patient?.city ?? '')
  const [region, setRegion] = useState(patient?.region ?? '')
  const [nationality, setNationality] = useState(patient?.nationality ?? '')
  const [maritalStatus, setMaritalStatus] = useState<MaritalStatus>(patient?.maritalStatus ?? 'unknown')
  const [occupation, setOccupation] = useState(patient?.occupation ?? '')
  const [identifiers, setIdentifiers] = useState<PatientIdentifier[]>(patient?.identifiers ?? [])
  const [emergencyContactName, setEmergencyContactName] = useState(patient?.emergencyContactName ?? '')
  const [emergencyContactPhone, setEmergencyContactPhone] = useState(
    patient?.emergencyContactPhone ?? '',
  )
  const [trustedPersonName, setTrustedPersonName] = useState(patient?.trustedPersonName ?? '')
  const [trustedPersonPhone, setTrustedPersonPhone] = useState(patient?.trustedPersonPhone ?? '')
  const [advanceDirectivesSummary, setAdvanceDirectivesSummary] = useState(
    patient?.advanceDirectivesSummary ?? '',
  )
  const currency = useCurrency()
  const [coverage, setCoverage] = useState<CoverageInput>(() =>
    coverageInputFromPatient(patient?.coverage, currency),
  )
  const patchCoverage = (p: Partial<CoverageInput>) => setCoverage((c) => ({ ...c, ...p }))
  // `normalizeBloodGroup` defends the select against a legacy free-text value: a clean 'A'/'O'
  // passes through, anything the coded set does not recognise falls back to 'unknown'.
  const [bloodGroup, setBloodGroup] = useState<AboGroup>(
    normalizeBloodGroup(patient?.bloodGroup) ?? 'unknown',
  )
  const [rhesus, setRhesus] = useState<RhesusFactor>(patient?.rhesus ?? 'unknown')
  const [allergiesSummary, setAllergiesSummary] = useState(patient?.allergiesSummary ?? '')
  const [medicalHistorySummary, setMedicalHistorySummary] = useState(
    patient?.medicalHistorySummary ?? '',
  )
  const [adminNotes, setAdminNotes] = useState(patient?.adminNotes ?? '')
  const [deceased, setDeceased] = useState(patient?.deceasedBoolean ?? false)
  const [deceasedDate, setDeceasedDate] = useState(patient?.deceasedDateTime ?? '')
  // FHIR Patient.active defaults to active, so the checkbox tracks the non-default (inactive), the
  // exact mirror of the deceased checkbox.
  const [inactive, setInactive] = useState(patient?.active === false)
  // Provisional identity (§7.1): default false, so the checkbox tracks the flag directly.
  // When set, the name fields become optional and the duplicate pre-check is skipped (no declared
  // name to match on) — reconciliation happens later by editing or merging.
  const [provisionalIdentity, setProvisionalIdentity] = useState(patient?.provisionalIdentity ?? false)
  const inputs = {
    family,
    given,
    gender,
    birth,
    village,
    commune,
    phone,
    email,
    address,
    city,
    region,
    nationality,
    maritalStatus,
    occupation,
    identifiers,
    emergencyContactName,
    emergencyContactPhone,
    trustedPersonName,
    trustedPersonPhone,
    advanceDirectivesSummary,
    coverage,
    bloodGroup,
    rhesus,
    allergiesSummary,
    medicalHistorySummary,
    adminNotes,
    deceased,
    deceasedDate,
    inactive,
    provisionalIdentity,
  }
  // As the form opened: `useState` keeps the first value, even if the caller passes a newer record.
  const [opened] = useState({ patient, inputs })
  const [showExtra, setShowExtra] = useState(editing)
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({})
  // A save that failed after validation (storage, permission): not a field's fault, said once.
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [duplicates, setDuplicates] = useState<DuplicateCandidate[] | null>(null)
  const formRef = useRef<HTMLFormElement>(null)
  // Bumped by each refused save, so the focus moves to the first refused field even when the same
  // fields are refused twice in a row.
  const [refusals, setRefusals] = useState(0)
  useEffect(() => {
    if (refusals === 0) return
    const first = formRef.current?.querySelector<HTMLElement>('[aria-invalid="true"]')
    if (!first) return
    // Centred, not at the top edge, where the sticky header would cover it.
    first.focus({ preventScroll: true })
    if (typeof first.scrollIntoView === 'function') first.scrollIntoView({ block: 'center' })
  }, [refusals])

  /** A field's refusal goes away as soon as the person edits that field. */
  const clearingOnEdit =
    <T,>(set: (v: T) => void, key: keyof FieldErrors) =>
    (v: T) => {
      set(v)
      setFieldErrors((errors) => (errors[key] ? { ...errors, [key]: undefined } : errors))
    }

  const givenList = () => given.trim().split(/\s+/).filter(Boolean)

  async function save(force: boolean) {
    setError(null)
    // An unread number is held by its field. The optional section stays mounted when closed, so a
    // save still finds it and opens the section: the refusal stays on screen.
    if (formRef.current?.querySelector(`input[${UNREAD_NUMBER}]`)) {
      setShowExtra(true)
      setRefusals((n) => n + 1)
      return
    }
    // Every refusal at once, each under its field: the person fixes them in one pass.
    // A provisional record (§7.1) may be opened without a declared name; every other field, birth
    // date included (an apparent age suffices via estimated-age precision), stays validated as usual.
    const refused: FieldErrors = {}
    if (!provisionalIdentity) {
      if (!family.trim()) refused.family = S.validation.familyRequired
      if (givenList().length === 0) refused.given = S.validation.givenRequired
    }
    const bd = birthDateFromDraft(birth)
    if (!bd.ok) refused.birth = bd.error
    const ids = validateIdentifiers(identifiers)
    if (!ids.ok) refused.identifiers = ids.error
    const today = todayLocalIso()
    if (deceased && deceasedDate.slice(0, 10) > today)
      refused.deceasedDate = fmt(S.validation.dateTooLate, { date: formatRecordedDate(today) })
    setFieldErrors(refused)
    if (!bd.ok || !ids.ok || Object.values(refused).some(Boolean)) {
      // Both live in the optional section: open it, or the refusal would be out of sight.
      if (refused.identifiers || refused.deceasedDate) setShowExtra(true)
      setRefusals((n) => n + 1)
      return
    }

    setBusy(true)
    try {
      if (!editing && !force && !provisionalIdentity) {
        const dups = rt.patientIndex.findDuplicates({
          family,
          given: givenList(),
          birthDate: bd.value.birthDate,
          birthDatePrecision: bd.value.birthDatePrecision,
          gender,
          phone,
        })
        if (dups.length > 0) {
          setDuplicates(dups)
          setBusy(false)
          return
        }
      }

      // `prev` is the record as the form opened it: `clearable*` emits an erasing write only on a genuine
      // set → empty transition (`core/clearableField`), so an emptied field is actually removed
      // instead of silently surviving `Repository.stripProtected`.
      const prev = opened.patient
      const fields = {
        family: family.trim(),
        given: givenList(),
        gender,
        ...bd.value,
        village: clearableText(village, prev?.village),
        commune: clearableText(commune, prev?.commune),
        phone: clearableText(phone, prev?.phone),
        email: clearableText(email, prev?.email),
        address: clearableText(address, prev?.address),
        city: clearableText(city, prev?.city),
        region: clearableText(region, prev?.region),
        nationality: clearableText(nationality, prev?.nationality),
        maritalStatus: clearableChoice(maritalStatus, 'unknown', prev?.maritalStatus),
        occupation: clearableText(occupation, prev?.occupation),
        identifiers: clearableList(ids.value, prev?.identifiers),
        emergencyContactName: clearableText(emergencyContactName, prev?.emergencyContactName),
        emergencyContactPhone: clearableText(emergencyContactPhone, prev?.emergencyContactPhone),
        trustedPersonName: clearableText(trustedPersonName, prev?.trustedPersonName),
        trustedPersonPhone: clearableText(trustedPersonPhone, prev?.trustedPersonPhone),
        advanceDirectivesSummary: clearableText(
          advanceDirectivesSummary,
          prev?.advanceDirectivesSummary,
        ),
        coverage: coverageForSave(coverage, prev?.coverage, currency),
        bloodGroup: clearableChoice(bloodGroup, 'unknown', prev?.bloodGroup),
        rhesus: clearableChoice(rhesus, 'unknown', prev?.rhesus),
        allergiesSummary: clearableText(allergiesSummary, prev?.allergiesSummary),
        medicalHistorySummary: clearableText(medicalHistorySummary, prev?.medicalHistorySummary),
        adminNotes: clearableText(adminNotes, prev?.adminNotes),
        // Reversible: unchecking sends an explicit `false` when the record was deceased (a real
        // change, not the stripped-undefined no-op), so the patient returns to the active list. The
        // date rides with the mark — cleared whenever the box is off.
        deceasedBoolean: deceased ? true : prev?.deceasedBoolean ? false : undefined,
        deceasedDateTime: deceased
          ? clearableText(deceasedDate, prev?.deceasedDateTime)
          : prev?.deceasedDateTime
            ? ''
            : undefined,
        // Mirror of deceased: send `false` to deactivate; send `true` only to reverse a prior
        // deactivation (a real change); otherwise undefined so an unchanged save bumps no HLC.
        active: inactive ? false : prev?.active === false ? true : undefined,
        // Provisional identity (§7.1). Same three-arm shape as `active`: `true` to mark
        // provisional; an explicit `false` only to reconcile a record that was flagged (a real change
        // — `stripProtected` drops undefined, so an untouched save writes nothing); else undefined.
        provisionalIdentity: provisionalIdentity ? true : prev?.provisionalIdentity ? false : undefined,
      }

      const saved = editing
        ? await rt.repos.patients.update(
            patient.id,
            onlyChanged(fields, opened.inputs, inputs),
            session.ctx,
          )
        : await rt.repos.patients.create(fields, session.ctx)
      rt.patientIndex.apply(saved)
      onSaved(saved)
    } catch (e) {
      setError(userFacingError(e))
      setBusy(false)
    }
  }

  function onSubmit(e: FormEvent) {
    e.preventDefault()
    void save(false)
  }

  if (duplicates) {
    return (
      <PatientDuplicateReview
        candidates={duplicates}
        onOpenExisting={onOpenExisting}
        onCreateAnyway={() => {
          setDuplicates(null)
          void save(true)
        }}
        onBack={() => setDuplicates(null)}
      />
    )
  }

  return (
    <div className="mx-auto flex w-full max-w-xl flex-col gap-8">
      <div>
        <h1 className="text-xl font-semibold text-ink">{editing ? S.patient.edit : S.patient.new}</h1>
        {editing ? (
          <p className="mt-1 text-sm break-words text-muted">
            {formatPatientName(patient)} ·{' '}
            <span className="tabular-nums">
              {formatDisplayReadableId(patient.readableId, patient.provisionalIdentity)}
            </span>
          </p>
        ) : null}
      </div>

      {/* `noValidate`: the form says what is missing under each field, in its own words, instead of
          the browser stopping the save with a bubble on the first one. */}
      <form ref={formRef} onSubmit={onSubmit} noValidate className="flex flex-col gap-8">
        <PatientFormIdentityFields
          family={family}
          setFamily={clearingOnEdit(setFamily, 'family')}
          given={given}
          setGiven={clearingOnEdit(setGiven, 'given')}
          gender={gender}
          setGender={setGender}
          birth={birth}
          setBirth={clearingOnEdit(setBirth, 'birth')}
          village={village}
          setVillage={setVillage}
          commune={commune}
          setCommune={setCommune}
          phone={phone}
          setPhone={setPhone}
          editing={editing}
          provisionalIdentity={provisionalIdentity}
          setProvisionalIdentity={(v) => {
            setProvisionalIdentity(v)
            // The name stops being required: its refusals no longer apply.
            setFieldErrors(({ family: _f, given: _g, ...rest }) => rest)
          }}
          errors={fieldErrors}
        />

        <div className="flex flex-col gap-8">
          <Button
            variant="quiet"
            className="-ml-4 self-start"
            aria-expanded={showExtra}
            aria-controls="patient-form-extra"
            onPress={() => setShowExtra((v) => !v)}
          >
            <ChevronDown
              size={16}
              aria-hidden
              className={`transition-transform ${showExtra ? 'rotate-180' : ''}`}
            />
            {S.patient.sectionAdmin}
          </Button>

          {/* Stays mounted when closed. Unmounting would drop an unread number and keep the cleared
              value, so the next save would store the erasure. */}
          <div
            id="patient-form-extra"
            hidden={!showExtra}
            className={showExtra ? 'flex flex-col gap-8' : undefined}
          >
            <PatientFormAdminFields
              email={email}
              setEmail={setEmail}
              address={address}
              setAddress={setAddress}
              city={city}
              setCity={setCity}
              region={region}
              setRegion={setRegion}
              nationality={nationality}
              setNationality={setNationality}
              identifiers={identifiers}
              setIdentifiers={clearingOnEdit(setIdentifiers, 'identifiers')}
              nationalIdName={nationalIdName}
              identifiersError={fieldErrors.identifiers}
              maritalStatus={maritalStatus}
              setMaritalStatus={setMaritalStatus}
              occupation={occupation}
              setOccupation={setOccupation}
              bloodGroup={bloodGroup}
              setBloodGroup={setBloodGroup}
              rhesus={rhesus}
              setRhesus={setRhesus}
              emergencyContactName={emergencyContactName}
              setEmergencyContactName={setEmergencyContactName}
              emergencyContactPhone={emergencyContactPhone}
              setEmergencyContactPhone={setEmergencyContactPhone}
              trustedPersonName={trustedPersonName}
              setTrustedPersonName={setTrustedPersonName}
              trustedPersonPhone={trustedPersonPhone}
              setTrustedPersonPhone={setTrustedPersonPhone}
              advanceDirectivesSummary={advanceDirectivesSummary}
              setAdvanceDirectivesSummary={setAdvanceDirectivesSummary}
              coverage={coverage}
              patchCoverage={patchCoverage}
              allergiesSummary={allergiesSummary}
              setAllergiesSummary={setAllergiesSummary}
              medicalHistorySummary={medicalHistorySummary}
              setMedicalHistorySummary={setMedicalHistorySummary}
              adminNotes={adminNotes}
              setAdminNotes={setAdminNotes}
              deceased={deceased}
              setDeceased={setDeceased}
              deceasedDate={deceasedDate}
              setDeceasedDate={clearingOnEdit(setDeceasedDate, 'deceasedDate')}
              deceasedDateError={fieldErrors.deceasedDate}
              inactive={inactive}
              setInactive={setInactive}
            />
          </div>
        </div>

        {error ? (
          <Alert tone="error" role="alert">
            {error}
          </Alert>
        ) : null}

        <div className="flex flex-wrap gap-2">
          <Button type="submit" variant="primary" isPending={busy}>
            {S.common.save}
          </Button>
          <Button type="button" variant="quiet" onPress={onCancel} isDisabled={busy}>
            {S.common.cancel}
          </Button>
        </div>
      </form>
    </div>
  )
}
