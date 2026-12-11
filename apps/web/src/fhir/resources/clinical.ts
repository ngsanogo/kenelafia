import type {
  Condition,
  Delivery,
  Encounter,
  Immunization,
  Observation,
  Patient,
  Pregnancy,
  Procedure,
} from '@kenelafia/domain/entities'
import { patientToFhir as sharedPatientToFhir } from '@kenelafia/domain/fhir/patientProjection'
import { EXTENSION, EXTERNAL_SYSTEM, CODE_SYSTEM } from '@kenelafia/domain/fhir/namespace'
import { ENCOUNTER_ROLE_FHIR } from '@kenelafia/domain/encounterPerformer'
import { findProcedure } from '@/clinical/procedureCatalog'
import { findVaccine } from '@kenelafia/domain/reference/vaccineCatalog'
import type { FhirCoding, FhirProjectionOptions, FhirResource } from './types'
import {
  answerFhirLabel,
  meta,
  ref,
  routeCodeableConcept,
  syncExtensions,
  toFhirConcept,
} from './common'
import { valueToFhir } from './value'

export const patientToFhir = sharedPatientToFhir

/**
 * Mother as a FHIR `RelatedPerson` of the child — the canonical projection of parentage. FHIR puts
 * the maternity link on the CHILD's record: a RelatedPerson whose `patient` is the child and whose
 * `relationship` is `MTH` (HL7 v3 RoleCode). Never embeds the mother's name/gender/birthDate: that
 * would ship a second person's identifying data inside the child's bundle, so she is linked only via
 * `EXTENSION.relatedPatient` and consumers resolve demographics from her own Patient resource.
 * `Patient.link` is not used: that element links records of the SAME person, not a family relationship.
 * Deterministic id (`rp-<childId>-mother`): one mother per child, stable across exports.
 */
export function motherRelatedPersonToFhir(child: Patient, mother: Patient): FhirResource {
  return {
    resourceType: 'RelatedPerson',
    id: `rp-${child.id}-mother`,
    patient: ref('Patient', child.id),
    relationship: [{ coding: [{ system: EXTERNAL_SYSTEM.roleCode, code: 'MTH', display: 'mother' }] }],
    extension: [{ url: EXTENSION.relatedPatient, valueReference: ref('Patient', mother.id) }],
  }
}

/** Pregnancy = EpisodeOfCare (period.start = LMP; LMP/EDD method in extensions). */
export function pregnancyToFhir(pg: Pregnancy): FhirResource {
  const ext = syncExtensions(pg)
  if (pg.lmp) ext.push({ url: EXTENSION.lmp, valueDate: pg.lmp })
  if (pg.eddMethod) ext.push({ url: EXTENSION.eddMethod, valueCode: pg.eddMethod })
  return {
    resourceType: 'EpisodeOfCare',
    id: pg.id,
    meta: meta(pg),
    extension: ext,
    status: pg.status === 'ongoing' ? 'active' : 'finished',
    patient: ref('Patient', pg.patientId),
    period: { start: pg.lmp, end: pg.edd },
  }
}

/** Encounter → FHIR `Encounter`. Every visit is ambulatory (class AMB). */
export function encounterToFhir(e: Encounter): FhirResource {
  const res: FhirResource = {
    resourceType: 'Encounter',
    id: e.id,
    meta: meta(e),
    extension: syncExtensions(e),
    status: e.status,
    class: { system: CODE_SYSTEM.actCode, code: 'AMB', display: 'ambulatoire' },
    type: [toFhirConcept(e.type)],
    subject: ref('Patient', e.patientId),
    episodeOfCare: e.pregnancyId ? [ref('EpisodeOfCare', e.pregnancyId)] : undefined,
    period: { start: e.periodStart, end: e.periodEnd },
  }
  if (e.performers?.length) {
    // Encounter.participant: WHO performed the act. `individual` → Practitioner, `type` → the
    // v3-ParticipationType code for the role (PPRF for the responsible clinician).
    res.participant = e.performers.map((p) => {
      const fhir = ENCOUNTER_ROLE_FHIR[p.role]
      return {
        type: [
          {
            coding: [{ system: CODE_SYSTEM.participationType, code: fhir.code, display: fhir.display }],
          },
        ],
        individual: ref('Practitioner', p.practitionerId),
      }
    })
  }
  return res
}

/** Observation → typed value[x] by datatype + derivedFrom. Faithful value[x] round-trip; component[] export-only. */
export function observationToFhir(o: Observation, opts?: FhirProjectionOptions): FhirResource {
  const res: FhirResource = {
    resourceType: 'Observation',
    id: o.id,
    meta: meta(o),
    extension: syncExtensions(o),
    status: o.status === 'entered-in-error' ? 'entered-in-error' : o.status,
    code: toFhirConcept(o.code),
    subject: ref('Patient', o.patientId),
    encounter: ref('Encounter', o.encounterId),
    effectiveDateTime: o.effectiveDateTime,
  }
  if (o.supersedes) res.derivedFrom = [ref('Observation', o.supersedes)]
  if (o.value !== undefined) Object.assign(res, valueToFhir(o.valueType, o.value, o, opts))
  // Composite observations (e.g. BP = systolic + diastolic): emit FHIR Observation.component[]
  // (purely additive). No inverse mapper — no producer writes them yet; avoid
  // speculative gold-plating, but we no longer silently DROP a frozen model field.
  if (o.components?.length) {
    res.component = o.components.map((c) => ({
      code: toFhirConcept(c.code),
      ...valueToFhir(c.valueType, c.value, c, opts),
    }))
  }
  return res
}

/**
 * Performed act → FHIR `Procedure`. `status` is the FHIR value as is (`completed`); the local code
 * is identity, with ICHI carried alongside if and when the catalogue holds one — never guessed
 * (§7, same rule as CVX on vaccines).
 */
export function procedureToFhir(p: Procedure, opts?: FhirProjectionOptions): FhirResource {
  const entry = findProcedure(p.code)
  const coding: FhirCoding[] = [{ system: CODE_SYSTEM.procedure, code: p.code, display: p.label }]
  if (entry?.ichi && opts?.emitCandidateCodings !== false) {
    coding.push({ system: EXTERNAL_SYSTEM.ichi, code: entry.ichi })
  }

  const res: FhirResource = {
    resourceType: 'Procedure',
    id: p.id,
    meta: meta(p),
    extension: syncExtensions(p),
    status: p.status,
    // `label` is the FROZEN wording, deliberately preferred over the catalogue's current one: the
    // export must say what was recorded, not what the catalogue says today.
    code: { coding, text: p.label },
    category: {
      coding: [{ system: CODE_SYSTEM.procedureCategory, code: p.category }],
    },
    subject: ref('Patient', p.patientId),
    performedDateTime: p.performedAt,
  }
  if (p.encounterId) res.encounter = ref('Encounter', p.encounterId)
  if (p.performerId) res.performer = [{ actor: ref('Practitioner', p.performerId) }]
  if (p.bodySite) res.bodySite = [{ text: p.bodySite }]
  if (p.laterality) {
    // Carried as a qualifier on the body site rather than a bespoke extension: a receiver that
    // ignores it still reads the site, and one that reads it needs no local profile.
    res.bodySite = [{ text: p.bodySite ? `${p.bodySite} (${p.laterality})` : p.laterality }]
  }
  // The indication is an ICD-10 diagnosis code: it crosses the same barrier as every other
  // diagnosis (barrier 1.9), or it would be the one candidate code that leaves unsigned.
  if (p.indicationCode && opts?.emitStandardDiagnosisCodes !== false) {
    res.reasonCode = [{ coding: [{ system: EXTERNAL_SYSTEM.icd10, code: p.indicationCode }] }]
  }
  if (p.outcome) res.outcome = { text: p.outcome }
  if (p.notes) res.note = [{ text: p.notes }]
  return res
}

/**
 * A DELIVERY → FHIR `Procedure` (the delivery act), subject = the MOTHER. Scoped to the maternal act
 * itself (that a birth happened, when, by which mode, by whom, with which complications): the
 * granular obstetric variables have no native `Procedure` element, and a bespoke extension per field
 * would be a rushed mapping, so they are not projected. Per-newborn vitals (`births[]`) belong to the
 * BABY's own record — their FHIR subject is the newborn `Patient`, and coding them needs
 * clinician-validated LOINC (§7) — so they project separately, against the newborn's record.
 *
 * The delivery MODE is the act's code under our value-set CodeSystem, never mapped to a guessed
 * ICHI/procedure code. An unresolvable mode yields NO `display`, like `valueToFhir`: a receiver
 * cannot tell a fabricated reading of a code from a real one.
 */
export function deliveryToFhir(d: Delivery): FhirResource {
  const modeLabel = d.deliveryMode ? answerFhirLabel('VS_MODE_ACCOUCHEMENT', d.deliveryMode) : undefined
  const res: FhirResource = {
    resourceType: 'Procedure',
    id: d.id,
    meta: meta(d),
    extension: syncExtensions(d),
    status: d.status === 'completed' ? 'completed' : 'in-progress',
    // `Accouchement` is the clinical French working label, consistent with the value-set labels that
    // also live in French in code — it names the act's nature, it is not a reading of a coded value.
    code: d.deliveryMode
      ? {
          coding: [{ system: CODE_SYSTEM.valueSet, code: d.deliveryMode, display: modeLabel }],
          text: modeLabel,
        }
      : { text: 'Accouchement' },
    category: { coding: [{ system: CODE_SYSTEM.procedureCategory, code: 'obstetric' }] },
    subject: ref('Patient', d.patientId),
  }
  // Performed time carries the labour DURATION when both ends are known — the denominator of every
  // obstetric duration statistic — as a period; a completed birth with no recorded onset falls back
  // to the instant, and an ongoing labour to its open-ended start.
  if (d.deliveredAt && d.laborOnsetAt) {
    res.performedPeriod = { start: d.laborOnsetAt, end: d.deliveredAt }
  } else if (d.deliveredAt) {
    res.performedDateTime = d.deliveredAt
  } else if (d.laborOnsetAt) {
    res.performedPeriod = { start: d.laborOnsetAt }
  }
  if (d.encounterId) res.encounter = ref('Encounter', d.encounterId)
  if (d.attendantId) res.performer = [{ actor: ref('Practitioner', d.attendantId) }]
  // Complications are recorded coded-where-known or free-form (§7: no coded set validated), so they
  // project as `complication.text` — faithful without asserting a classification we do not hold.
  if (d.complications?.length) res.complication = d.complications.map((c) => ({ text: c }))
  if (d.notes) res.note = [{ text: d.notes }]
  return res
}

/**
 * Curated problem → FHIR `Condition`. The ICD-10 annotation obeys the disclosure barrier: a
 * candidate coding is withheld unless the content pack is clinician-approved. The LOCAL code always
 * leaves, so care content is never lost — only the disseminable classification waits.
 */
export function conditionToFhir(c: Condition, opts?: FhirProjectionOptions): FhirResource {
  const coding: FhirCoding[] = [{ system: CODE_SYSTEM.local, code: c.code, display: c.label }]
  if (c.icd10 && opts?.emitStandardDiagnosisCodes !== false) {
    coding.push({ system: EXTERNAL_SYSTEM.icd10, code: c.icd10 })
  }
  const res: FhirResource = {
    resourceType: 'Condition',
    id: c.id,
    meta: meta(c),
    extension: syncExtensions(c),
    clinicalStatus: {
      coding: [
        {
          system: 'http://terminology.hl7.org/CodeSystem/condition-clinical',
          code: c.clinicalStatus,
        },
      ],
    },
    code: { coding, text: c.label },
    subject: ref('Patient', c.patientId),
    recordedDate: c.recordedAt,
  }
  if (c.verificationStatus) {
    res.verificationStatus = {
      coding: [
        {
          system: 'http://terminology.hl7.org/CodeSystem/condition-ver-status',
          code: c.verificationStatus,
        },
      ],
    }
  }
  if (c.encounterId) res.encounter = ref('Encounter', c.encounterId)
  if (c.onsetDate) res.onsetDateTime = c.onsetDate
  if (c.abatementDate) res.abatementDateTime = c.abatementDate
  // `problem-list-item` vs `encounter-diagnosis` is the FHIR distinction that makes a comorbidity
  // legible: a principal diagnosis belongs to its visit, a carried problem belongs to the list.
  res.category = [
    {
      coding: [
        {
          system: 'http://terminology.hl7.org/CodeSystem/condition-category',
          code: c.isPrimary ? 'encounter-diagnosis' : 'problem-list-item',
        },
      ],
    },
  ]
  if (c.notes) res.note = [{ text: c.notes }]
  return res
}

/**
 * Administered dose → FHIR `Immunization`. `lotNumber` and `expirationDate` are emitted
 * deliberately: they are what makes a dose traceable to a manufacturer recall, and the whole reason
 * the entity stores them.
 */
export function immunizationToFhir(im: Immunization, opts?: FhirProjectionOptions): FhirResource {
  const res: FhirResource = {
    resourceType: 'Immunization',
    id: im.id,
    meta: meta(im),
    extension: syncExtensions(im),
    status: im.status,
    vaccineCode: {
      coding: [
        { system: CODE_SYSTEM.vaccine, code: im.vaccineCode, display: im.label },
        ...((): { system: string; code: string }[] => {
          const v = findVaccine(im.vaccineCode)
          const extra: { system: string; code: string }[] = []
          if (opts?.emitCandidateCodings === false) return extra
          if (v?.cvx) extra.push({ system: EXTERNAL_SYSTEM.cvx, code: v.cvx })
          return extra
        })(),
      ],
      text: im.label,
    },
    patient: ref('Patient', im.patientId),
    occurrenceDateTime: im.administeredAt,
    // FHIR uses `primarySource` to say whether this is first-hand knowledge. A dose recorded by the
    // facility that gave it is first-hand; one transcribed from a paper booklet is not — and we
    // cannot yet tell the two apart, so we do NOT assert `true`. Claiming first-hand knowledge we do
    // not have would corrupt precisely the field a receiver uses to arbitrate duplicate doses.
    primarySource: false,
  }
  if (im.encounterId) res.encounter = ref('Encounter', im.encounterId)
  if (im.lotNumber) res.lotNumber = im.lotNumber
  if (im.expiryDate) res.expirationDate = im.expiryDate
  if (im.site) res.site = { text: im.site }
  if (im.route) res.route = routeCodeableConcept(im.route)
  if (im.performerId) res.performer = [{ actor: ref('Practitioner', im.performerId) }]
  if (im.notGivenReason) res.statusReason = { text: im.notGivenReason }
  if (im.doseNumber != null) {
    const series = findVaccine(im.vaccineCode)?.seriesDoses
    res.protocolApplied = [
      {
        doseNumberPositiveInt: im.doseNumber,
        ...(series != null ? { seriesDosesPositiveInt: series } : {}),
      },
    ]
  }
  const notes = [im.notes, im.adverseEventNote && `EIAV : ${im.adverseEventNote}`].filter(Boolean)
  if (notes.length > 0) res.note = notes.map((text) => ({ text }))
  return res
}
