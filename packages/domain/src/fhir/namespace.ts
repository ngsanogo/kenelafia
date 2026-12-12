import { NAMESPACE_ROOT } from '@kenelafia/api-contract'
import type { IdentifierSystem } from '@kenelafia/core/identifier'

/**
 * Kéné Lafia FHIR namespace — RESERVED AND FROZEN from day one.
 *
 * These URIs identify our local CodeSystems and extensions in exported FHIR bundles. Changing them
 * would break every bundle already written to a USB key or already synced — the interoperability
 * boundary must be stable. Discipline: one extension = one stable URI + one documented, unique value
 * shape.
 */

/** Canonical root of the FHIR names. An identifier, not an address: nothing is served there. */
export const FHIR_BASE = `${NAMESPACE_ROOT}/fhir` as const

/** Code systems OWNED by Kéné Lafia (the local code remains the stable internal identity). */
export const CODE_SYSTEM = {
  /** Local clinical concepts (Observation key). [0] of the CodeableConcept. */
  local: `${FHIR_BASE}/CodeSystem/local`,
  /** CPN encounter types (CPN1..CPN4, first CPN vs follow-up). */
  encounterType: `${FHIR_BASE}/CodeSystem/encounter-type`,
  /** FHIR encounter class v3-ActCode (AMB). */
  actCode: 'http://terminology.hl7.org/CodeSystem/v3-ActCode',
  /** FHIR encounter participant type v3-ParticipationType (PPRF, SPRF, ATND…). */
  participationType: 'http://terminology.hl7.org/CodeSystem/v3-ParticipationType',
  /** Coded values (closed answers): presentation, VAT, TPI-SP, blood group/Rh, serologies… */
  valueSet: `${FHIR_BASE}/CodeSystem/value-set`,
  /** Local medication catalog code (INN-based, not a regulatory code). §7: clinical validation required. */
  medication: `${FHIR_BASE}/CodeSystem/medication`,
  /** Where a medicine taken outside our prescriptions comes from — MedicationStatement.category. */
  medicationStatementSource: `${FHIR_BASE}/CodeSystem/medication-statement-source`,
  /**
   * Route of administration. The local code is the only identity we ship. SNOMED CT is not
   * emitted.
   */
  route: `${FHIR_BASE}/CodeSystem/route`,
  /** Local allergen catalog code (substance). Mapping to SNOMED CT is a §7 follow-up. */
  allergen: `${FHIR_BASE}/CodeSystem/allergen`,
  /** Patient coverage type (self-pay / AMO / mutual / program / indigent / other) — Coverage. */
  coverageType: `${FHIR_BASE}/CodeSystem/coverage-type`,
  /** Appointment programme / specialty code (cpn, general-medicine…) — Appointment.serviceType. */
  program: `${FHIR_BASE}/CodeSystem/program`,
  /** Billing / tariff category on an invoice line — Invoice.lineItem. */
  billingCategory: `${FHIR_BASE}/CodeSystem/billing-category`,
  /**
   * Local PERFORMED-ACT code (`clinical/procedureCatalog.ts`). Deliberately local: WHO's ICHI is the
   * geography-neutral target (rules out a national nomenclature as the default), and its
   * codes are carried alongside — never guessed — once the published set is available (§7).
   */
  procedure: `${FHIR_BASE}/CodeSystem/procedure`,
  /** Activity family of an act (nursing, obstetric, surgery…) — `Procedure.category`. */
  procedureCategory: `${FHIR_BASE}/CodeSystem/procedure-category`,
  /**
   * Local VACCINE code (`clinical/vaccineCatalog.ts`). Local rather than a WHO identifier for the
   * same reason as the act catalogue: a mapping must be published, not guessed (§7).
   */
  vaccine: `${FHIR_BASE}/CodeSystem/vaccine`,
  /**
   * Local consent PURPOSE (`care` / `quality` / `research` / `data-sharing`). Carried as
   * `Consent.category` — not substituted for HL7 `consentscope`, which is coarser and already
   * mapped alongside. Labels stay the clinical working language of the default catalogues.
   */
  consentPurpose: `${FHIR_BASE}/CodeSystem/consent-purpose`,
} as const

/** FHIR extensions — Kéné Lafia-specific metadata carried by exported resources. */
export const EXTENSION = {
  /** Hybrid logical clock (sync sort authority) → valueString "millis:counter:nodeId". */
  hlc: `${FHIR_BASE}/StructureDefinition/hlc`,
  /** Per-field LWW: HLC of last write per field → composite extension. */
  fieldMeta: `${FHIR_BASE}/StructureDefinition/field-meta`,
  /** Capture provenance: form + version + linkId that produced the Observation. */
  formProvenance: `${FHIR_BASE}/StructureDefinition/form-provenance`,
  /** Tombstone (soft-delete): date + reason + author. */
  tombstone: `${FHIR_BASE}/StructureDefinition/tombstone`,
  /** LMP carried by the Pregnancy EpisodeOfCare → valueDate. */
  lmp: `${FHIR_BASE}/StructureDefinition/lmp`,
  /** EDD dating method (ddr | echographie | clinique) → valueCode. */
  eddMethod: `${FHIR_BASE}/StructureDefinition/edd-method`,
  /** Site identity (assigning authority for readable IDs) → valueString. */
  siteId: `${FHIR_BASE}/StructureDefinition/site-id`,
  /**
   * Signed report seal carried by the exported DocumentReference →
   * COMPOSITE extension (signatureType author|cosigner, signatory, role, timestamp, SHA-256
   * fingerprint of canonical signed content). Repeatable (author signature + co-signature).
   */
  reportSignature: `${FHIR_BASE}/StructureDefinition/report-signature`,
  /** GENERALIZED age band of a de-identified research export (never date of birth) → valueString "20-24". */
  researchAgeBand: `${FHIR_BASE}/StructureDefinition/research-age-band`,
  /**
   * A RelatedPerson who is ALSO a patient of this facility → valueReference to their own Patient
   * record. FHIR R4 has no core element to say "this related person is that Patient", and we do hold
   * both records; this carries the cross-reference so a consumer can reconcile mother and child.
   */
  relatedPatient: `${FHIR_BASE}/StructureDefinition/related-patient`,
  /**
   * A `Questionnaire.item` conditionally shown/active — carries the form dialect's SAFE expression
   * (`FormItem.enableWhen`) VERBATIM → valueString. FHIR R4 `enableWhen` is a structured
   * `{question, operator, answer}` triple that cannot express our arbitrary expressions without
   * lying about them; the local expression is carried as-is instead, and a generic consumer that
   * ignores the extension simply treats the item as always enabled — a safe degradation for a form
   * DEFINITION. See `apps/web/src/fhir/resources.ts` (`formDefinitionToFhir`).
   */
  enableWhenExpression: `${FHIR_BASE}/StructureDefinition/enable-when-expression`,
  /**
   * A DERIVED `Questionnaire.item` (gestational age, EDD, BMI) — carries the form dialect's
   * `FormItem.calculatedExpression` VERBATIM → valueString, beside `readOnly: true`. Same reasoning
   * as {@link enableWhenExpression}: the recipe is local and not a core FHIR element.
   */
  calculatedExpression: `${FHIR_BASE}/StructureDefinition/calculated-expression`,
} as const

/**
 * Assigning authority of each patient identifier — the `system` of a FHIR `Patient.identifier`.
 *
 * A TOTAL record over `IdentifierSystem`: a system added to the vocabulary does not compile until
 * its authority is decided here. The alternative is a `Partial` that yields `undefined` for the new
 * one, and an identifier exported with NO system is an identifier attributed to nobody — the same
 * reasoning that made `ENTITY_SECURITY` total.
 *
 * ⛔ These are OUR namespace, not official national URIs: many countries publish no FHIR system URI for the
 * NINA or the CNI. They are frozen like the rest of this file — a bundle already written to a USB
 * key must keep meaning — and swapping in an official URI later is an interoperability decision
 * (§7), not a rename.
 */
const IDENTIFIER_SYSTEM_URI: Record<IdentifierSystem, string> = {
  nina: `${FHIR_BASE}/sid/nina`,
  national: `${FHIR_BASE}/sid/national-id`,
  cni: `${FHIR_BASE}/sid/cni`,
  insurance: `${FHIR_BASE}/sid/insurance-member`,
  program: `${FHIR_BASE}/sid/program-enrolment`,
  record: `${FHIR_BASE}/sid/facility-record`,
} as const

/**
 * The `system` of one identifier. A `national` number belongs to a country nothing here names, and
 * two countries give the same number to two people: its URI carries the facility that wrote it, so
 * that a reader who matches on system and value never takes one person for the other.
 */
export function identifierSystemUri(system: IdentifierSystem, siteId: string): string {
  const uri = IDENTIFIER_SYSTEM_URI[system]
  return system === 'national' ? `${uri}/${siteId}` : uri
}

/** EXTERNAL code systems (mapping table) — official canonical URIs, versioned separately. */
export const EXTERNAL_SYSTEM = {
  loinc: 'http://loinc.org',
  snomed: 'http://snomed.info/sct',
  icd10: 'http://hl7.org/fhir/sid/icd-10',
  ucum: 'http://unitsofmeasure.org',
  /** CDC vaccine administered codes. */
  cvx: 'http://hl7.org/fhir/sid/cvx',
  /** HL7 v3 RoleCode — family-relationship roles carried by a RelatedPerson (`MTH` = mother). */
  roleCode: 'http://terminology.hl7.org/CodeSystem/v3-RoleCode',
  /**
   * WHO International Classification of Health Interventions — the geography-neutral successor to
   * ICD-9-CM procedures. Declared here so the mapping slot has a canonical URI; no act carries an
   * ICHI code yet, because inventing one would be worse than the honest gap (§7).
   */
  ichi: 'http://id.who.int/ichi',
} as const

/**
 * What the International Patient Summary needs of HL7's own names. Identifiers, compared as strings
 * and never fetched: the scheme is part of the name, and `https` would name something else.
 */
export const HL7_NAME = {
  /** Root of the IPS profiles; the profile's name follows. */
  ipsProfile: 'http://hl7.org/fhir/uv/ips/StructureDefinition',
  /** Why a required value is missing. */
  dataAbsentReason: 'http://hl7.org/fhir/StructureDefinition/data-absent-reason',
} as const

/** Kéné Lafia bundle Implementation Guide (IG) version — bumped on any shape change. */
export const IG_VERSION = '0.1.7' as const

/**
 * IG bundle profile NAMES — the `<name>` segment of a transaction Bundle's `meta.profile` canonical.
 *
 * SSOT for the profiles the outbound projection ASSERTS. Each name is a written, versioned contract
 * documented in `docs/fhir/conformance-profile.md`: a receiver reads `meta.profile` to
 * know which resources and fields to expect. A new bundle shape adds a name here AND a section in
 * that document — the two are kept in lockstep by a test (`apps/web/src/fhir/resources.test.ts`).
 */
export const IG_PROFILE_NAME = {
  /** `buildPatientBundle` — the complete patient chart export (transfer, referral, reference). */
  patientRecord: 'patient-record-bundle',
  /** `buildEncounterBundle` — "1 ANC visit = 1 bundle" (Encounter + its Observations). */
  cpnEncounter: 'cpn-encounter-bundle',
  /** `buildPatientSummary` — an International Patient Summary, as a FHIR document. */
  patientSummary: 'patient-summary-document',
} as const
export type IgProfileName = (typeof IG_PROFILE_NAME)[keyof typeof IG_PROFILE_NAME]

/**
 * The exact `meta.profile` canonical (`<system>/ig/<name>|<version>`) a Bundle asserts for a profile.
 *
 * SINGLE source of the string emitted in `Bundle.meta.profile`: builders call this, the written
 * profile document quotes what it returns, and the consistency test compares the two. Changing
 * `IG_VERSION` or a profile name therefore moves the emitted URI and the document in one place each,
 * and the test refuses any drift between them.
 */
export function igProfileUri(name: IgProfileName): string {
  return `${CODE_SYSTEM.local}/ig/${name}|${IG_VERSION}`
}
