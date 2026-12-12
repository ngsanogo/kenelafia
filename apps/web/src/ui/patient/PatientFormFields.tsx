import type { ReactNode } from 'react'
import { AreaField, Card, DateField, Field, SelectField } from '@/ui/common/primitives'
import { S } from '@/i18n'
import { todayLocalIso } from '@/core/clock'
import type {
  AboGroup,
  AdministrativeGender,
  MaritalStatus,
  RhesusFactor,
} from '@kenelafia/domain/entities'
import type { CoverageInput } from '@kenelafia/domain/coverage'
import { BirthDateField, type BirthDateDraft } from './BirthDateField'
import { PatientCoverageSection } from './PatientCoverageSection'
import { PatientIdentifierFields } from './PatientIdentifierFields'
import type { PatientIdentifier } from '@/core/identifier'
import { ABO_OPTIONS, GENDER_OPTIONS, MARITAL_OPTIONS, RHESUS_OPTIONS } from './patientFormOptions'

function FormSection({ title, children }: { title: string; children: ReactNode }) {
  return (
    <Card title={title} bodyClassName="flex flex-col gap-4">
      {children}
    </Card>
  )
}

function CheckField({
  checked,
  onChange,
  label,
  hint,
}: {
  checked: boolean
  onChange: (v: boolean) => void
  label: string
  hint?: string
}) {
  return (
    <div className="flex flex-col gap-1">
      <label className="flex items-start gap-2 text-sm font-medium text-ink">
        <input
          type="checkbox"
          checked={checked}
          onChange={(e) => onChange(e.target.checked)}
          className="mt-1 size-4 shrink-0 accent-ink"
        />
        {label}
      </label>
      {hint ? <p className="pl-6 text-sm text-muted">{hint}</p> : null}
    </div>
  )
}

export function PatientFormAdminFields({
  email,
  setEmail,
  address,
  setAddress,
  city,
  setCity,
  region,
  setRegion,
  nationality,
  setNationality,
  identifiers,
  setIdentifiers,
  nationalIdName,
  maritalStatus,
  setMaritalStatus,
  occupation,
  setOccupation,
  bloodGroup,
  setBloodGroup,
  rhesus,
  setRhesus,
  emergencyContactName,
  setEmergencyContactName,
  emergencyContactPhone,
  setEmergencyContactPhone,
  trustedPersonName,
  setTrustedPersonName,
  trustedPersonPhone,
  setTrustedPersonPhone,
  advanceDirectivesSummary,
  setAdvanceDirectivesSummary,
  coverage,
  patchCoverage,
  allergiesSummary,
  setAllergiesSummary,
  medicalHistorySummary,
  setMedicalHistorySummary,
  adminNotes,
  setAdminNotes,
  deceased,
  setDeceased,
  deceasedDate,
  setDeceasedDate,
  deceasedDateError,
  inactive,
  setInactive,
  identifiersError,
}: {
  email: string
  setEmail: (v: string) => void
  address: string
  setAddress: (v: string) => void
  city: string
  setCity: (v: string) => void
  region: string
  setRegion: (v: string) => void
  nationality: string
  setNationality: (v: string) => void
  identifiers: PatientIdentifier[]
  setIdentifiers: (next: PatientIdentifier[]) => void
  nationalIdName?: string
  maritalStatus: MaritalStatus
  setMaritalStatus: (v: MaritalStatus) => void
  occupation: string
  setOccupation: (v: string) => void
  bloodGroup: AboGroup
  setBloodGroup: (v: AboGroup) => void
  rhesus: RhesusFactor
  setRhesus: (v: RhesusFactor) => void
  emergencyContactName: string
  setEmergencyContactName: (v: string) => void
  emergencyContactPhone: string
  setEmergencyContactPhone: (v: string) => void
  trustedPersonName: string
  setTrustedPersonName: (v: string) => void
  trustedPersonPhone: string
  setTrustedPersonPhone: (v: string) => void
  advanceDirectivesSummary: string
  setAdvanceDirectivesSummary: (v: string) => void
  coverage: CoverageInput
  patchCoverage: (p: Partial<CoverageInput>) => void
  allergiesSummary: string
  setAllergiesSummary: (v: string) => void
  medicalHistorySummary: string
  setMedicalHistorySummary: (v: string) => void
  adminNotes: string
  setAdminNotes: (v: string) => void
  deceased: boolean
  setDeceased: (v: boolean) => void
  deceasedDate: string
  setDeceasedDate: (v: string) => void
  deceasedDateError?: string
  inactive: boolean
  setInactive: (v: boolean) => void
  identifiersError?: string
}) {
  return (
    <>
      <FormSection title={S.patient.sectionContactMore}>
        <Field
          label={S.patient.email}
          value={email}
          onChange={setEmail}
          type="email"
          autoComplete="off"
        />
        <Field label={S.patient.address} value={address} onChange={setAddress} autoComplete="off" />
        <Field label={S.patient.city} value={city} onChange={setCity} autoComplete="off" />
        <Field label={S.patient.region} value={region} onChange={setRegion} autoComplete="off" />
        <Field
          label={S.patient.nationality}
          value={nationality}
          onChange={setNationality}
          autoComplete="off"
        />
      </FormSection>
      <FormSection title={S.patient.identifiers}>
        <PatientIdentifierFields
          identifiers={identifiers}
          setIdentifiers={setIdentifiers}
          nationalIdName={nationalIdName}
          errorMessage={identifiersError}
        />
      </FormSection>
      <FormSection title={S.patient.sectionSituation}>
        <SelectField
          label={S.patient.maritalStatus}
          options={MARITAL_OPTIONS}
          selectedKey={maritalStatus}
          onChange={(k) => setMaritalStatus(k as MaritalStatus)}
        />
        <Field
          label={S.patient.occupation}
          value={occupation}
          onChange={setOccupation}
          autoComplete="off"
        />
        <Field
          label={S.patient.emergencyContact}
          value={emergencyContactName}
          onChange={setEmergencyContactName}
          autoComplete="off"
        />
        <Field
          label={S.patient.emergencyContactPhone}
          value={emergencyContactPhone}
          onChange={setEmergencyContactPhone}
          type="tel"
          autoComplete="off"
        />
        <Field
          label={S.patient.trustedPerson}
          value={trustedPersonName}
          onChange={setTrustedPersonName}
          autoComplete="off"
        />
        <Field
          label={S.patient.trustedPersonPhone}
          value={trustedPersonPhone}
          onChange={setTrustedPersonPhone}
          type="tel"
          autoComplete="off"
        />
        <AreaField
          label={S.patient.advanceDirectives}
          value={advanceDirectivesSummary}
          onChange={setAdvanceDirectivesSummary}
          rows={3}
          placeholder={S.patient.advanceDirectivesHint}
        />
      </FormSection>
      <PatientCoverageSection value={coverage} onChange={patchCoverage} />
      <FormSection title={S.patient.sectionMedical}>
        <SelectField
          label={S.patient.bloodGroup}
          options={ABO_OPTIONS}
          selectedKey={bloodGroup}
          onChange={(k) => setBloodGroup(k as AboGroup)}
        />
        <SelectField
          label={S.patient.rhesus}
          options={RHESUS_OPTIONS}
          selectedKey={rhesus}
          onChange={(k) => setRhesus(k as RhesusFactor)}
        />
        <Field label={S.patient.allergies} value={allergiesSummary} onChange={setAllergiesSummary} />
        <Field
          label={S.patient.medicalHistory}
          value={medicalHistorySummary}
          onChange={setMedicalHistorySummary}
        />
      </FormSection>
      <FormSection title={S.patient.sectionStatus}>
        <Field label={S.patient.adminNotes} value={adminNotes} onChange={setAdminNotes} />
        <CheckField checked={deceased} onChange={setDeceased} label={S.patient.deceased} />
        {deceased ? (
          <DateField
            label={S.patient.deceasedDate}
            value={deceasedDate}
            onChange={setDeceasedDate}
            max={todayLocalIso()}
            validationBehavior="aria"
            errorMessage={deceasedDateError}
            autoComplete="off"
          />
        ) : null}
        <CheckField
          checked={inactive}
          onChange={setInactive}
          label={S.patient.inactive}
          hint={S.patient.inactiveHint}
        />
      </FormSection>
    </>
  )
}

export function PatientFormIdentityFields({
  family,
  setFamily,
  given,
  setGiven,
  gender,
  setGender,
  birth,
  setBirth,
  village,
  setVillage,
  commune,
  setCommune,
  phone,
  setPhone,
  editing,
  provisionalIdentity,
  setProvisionalIdentity,
  errors,
}: {
  family: string
  setFamily: (v: string) => void
  given: string
  setGiven: (v: string) => void
  gender: AdministrativeGender
  setGender: (v: AdministrativeGender) => void
  birth: BirthDateDraft
  setBirth: (v: BirthDateDraft) => void
  village: string
  setVillage: (v: string) => void
  commune: string
  setCommune: (v: string) => void
  phone: string
  setPhone: (v: string) => void
  editing: boolean
  provisionalIdentity: boolean
  setProvisionalIdentity: (v: boolean) => void
  /** Why a value was refused at save, written under its field. */
  errors: { family?: string; given?: string; birth?: string }
}) {
  return (
    <>
      <FormSection title={S.patient.sectionIdentity}>
        {/* Provisional identity (§7.1): checked FIRST, before the name — it makes the name
            fields optional for a person who cannot state who they are. */}
        <CheckField
          checked={provisionalIdentity}
          onChange={setProvisionalIdentity}
          label={S.patient.provisionalIdentity}
          hint={S.patient.provisionalIdentityHint}
        />
        {/* `aria` validation announces required without browser-blocking empty fields before save. */}
        <Field
          label={S.patient.family}
          value={family}
          onChange={setFamily}
          autoComplete="off"
          isRequired={!provisionalIdentity}
          validationBehavior="aria"
          autoFocus={!editing}
          errorMessage={errors.family}
        />
        <Field
          label={S.patient.given}
          value={given}
          onChange={setGiven}
          autoComplete="off"
          isRequired={!provisionalIdentity}
          validationBehavior="aria"
          errorMessage={errors.given}
        />
        <SelectField
          label={S.patient.gender}
          options={[...GENDER_OPTIONS]}
          selectedKey={gender}
          onChange={(k) => setGender(k as AdministrativeGender)}
        />
        <BirthDateField value={birth} onChange={setBirth} errorMessage={errors.birth} />
      </FormSection>
      <FormSection title={S.patient.sectionContact}>
        <Field label={S.patient.village} value={village} onChange={setVillage} autoComplete="off" />
        <Field label={S.patient.commune} value={commune} onChange={setCommune} autoComplete="off" />
        <Field
          label={S.patient.phone}
          value={phone}
          onChange={setPhone}
          type="tel"
          inputMode="tel"
          autoComplete="off"
          placeholder={S.patient.phonePlaceholder}
        />
      </FormSection>
    </>
  )
}
