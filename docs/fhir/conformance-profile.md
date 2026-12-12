# Kéné Lafia FHIR conformance profile

The written, versioned contract for the FHIR R4 that Kéné Lafia emits: which resources leave, which
fields are guaranteed on each, which code systems are admitted, and which project-defined extensions
are contractual. A receiving system (a ministry hub, another facility, a research warehouse) reads
it to know what it gets.

The `meta.profile` URIs below are what `igProfileUri()` in
[`packages/domain/src/fhir/namespace.ts`](../../packages/domain/src/fhir/namespace.ts) produces, and
`apps/web/src/fhir/resources.test.ts` pins the emitted URIs and the resource list to this file — the
code and this document cannot drift.

Every URI the product coins — its code systems, extensions, identifier systems and profiles here,
and the problem types of its API errors — sits under one root, `https://ngsanogo.github.io/kenelafia`
(`NAMESPACE_ROOT` in [`packages/api-contract/src/namespace.ts`](../../packages/api-contract/src/namespace.ts)).
These URIs are identifiers, not addresses: nothing is published at them today, and a receiver
compares them as strings and never fetches them
([ADR 0013](../adr/0013-identifier-namespace.md)).

## Posture

The internal compact model is the source of truth; FHIR is a **boundary format, never storage**
(`apps/web/src/fhir/resources.ts`).

- A workstation export is a **one-way bulk export** (transfer, referral, research) of **profiled**
  FHIR: every Bundle asserts one of the profiles below in `meta.profile`.
- The sync server answers a **read-only FHIR R4 API** ([below](#server-read-api)). Its resources are
  projected when read and **do not assert these profiles** (no `meta.profile`, no sync extensions,
  fewer elements).
- **No Bundle ingestion and no inbound write path**, on either side. An inbound path opens a write
  into the sealed record and is a project of its own.
- Any enumeration value not aligned with a target IG is remapped on the day of the first
  federation; freezing the contract at a small resource count is cheaper than remapping what was
  disseminated without one.

## Bundles (profiles)

Each `meta.profile` canonical is `<local CodeSystem>/ig/<name>|<version>`, with
`<local CodeSystem>` = `https://ngsanogo.github.io/kenelafia/fhir/CodeSystem/local` and `<version>` = `IG_VERSION`.
The names are `IG_PROFILE_NAME` in `namespace.ts`.

| Profile | Builder | `meta.profile` | Contents |
| --- | --- | --- | --- |
| Complete patient chart | `buildPatientBundle` | `https://ngsanogo.github.io/kenelafia/fhir/CodeSystem/local/ig/patient-record-bundle|0.1.7` | The canonical record for one patient, duplicates merged into it included (every resource is under the surviving `Patient`): demographics, pregnancies, visits, observations, problems, acts, deliveries, immunisations, documents, scheduling, billing, medication circuit, consent history, and filled forms |
| ANC visit | `buildEncounterBundle` | `https://ngsanogo.github.io/kenelafia/fhir/CodeSystem/local/ig/cpn-encounter-bundle|0.1.7` | "1 antenatal visit = 1 bundle": the `Encounter` and its `Observation`s (+ optionally the upstream `Patient`/`EpisodeOfCare`) |
| Patient summary | `buildPatientSummary` | `https://ngsanogo.github.io/kenelafia/fhir/CodeSystem/local/ig/patient-summary-document|0.1.7` | An [International Patient Summary](#international-patient-summary): what a clinician who does not know the person needs first |

The first two are FHIR R4 **transaction** Bundles whose entries are idempotent `PUT` by stable client UUID (no
placeholder resolution). Structural references (patient / visit / pregnancy) must resolve **inside**
the bundle or the build fails loudly; provenance links to soft-deleted rows are pruned so the bundle
stays self-consistent.

## International Patient Summary

The same `data:export` right, reason and trace as the whole record, for another purpose: a FHIR R4
**document** Bundle built to the HL7 International Patient Summary 2.0
(`http://hl7.org/fhir/uv/ips/StructureDefinition/Bundle-uv-ips`, asserted beside ours in
`meta.profile`). It has not been run through HL7's validator.

- **Contents.** A `Composition` first (LOINC `60591-5`), then one `Patient`, the facility as an
  `Organization`, and the resources its sections list: allergies (`48765-2`), current treatments
  (`10160-0`), active problems (`11450-4`), and, when there are any, resolved problems (`11348-0`), the
  ongoing pregnancy with its due date (`10162-6`, in words only: the profile codes it in SNOMED CT, which
  the product does not ship) and immunisations given (`11369-6`). Each section carries a text a person can read, in the language of the
  workstation.
- **Nothing recorded is not « none ».** The record does not hold that a clinician asked and that there is
  nothing. A required section without an entry says so in its text and in `emptyReason.text`.
  It carries no code: each of HL7's (asked and none, not asked, cannot be obtained, withheld) claims more
  than the record knows.
- **A sensitive visit never leaves.** What was noted during a visit marked sensitive is left out, whoever
  exports. The dialog says so before the export. Every summary says it may be incomplete, so that its
  text does not tell one that left something out from one that did not.
- **It stands alone.** Every entry is addressed by `urn:uuid:` and every reference resolves inside the
  document. Visits, staff, devices and the sync extensions are not in it. The author is the facility; no
  one signs it, hence `status` `preliminary`.
- **Treatments.** A prescription whose course still runs is `active` even when everything was handed over.
  A treatment taken outside the facility's prescriptions says that its start is unknown
  (`data-absent-reason`): the record knows when it was told, not since when it is taken.
- Codings are the local ones: candidate standard codes wait behind the same gate as on the whole record.

## Resources emitted

The whole record emits exactly the resource types below. Every one is a **pure projection** built at
export time; none is stored.

<!-- fhir-profile:resources-start -->
- `Bundle`
- `Patient`
- `RelatedPerson`
- `EpisodeOfCare`
- `Encounter`
- `Observation`
- `Condition`
- `Procedure`
- `Immunization`
- `AllergyIntolerance`
- `MedicationRequest`
- `MedicationDispense`
- `MedicationStatement`
- `Consent`
- `DocumentReference`
- `Appointment`
- `Coverage`
- `Invoice`
- `Questionnaire`
- `QuestionnaireResponse`
<!-- fhir-profile:resources-end -->

Types named in the product backlog but **not yet projected** (must not appear in the list above
until a builder is wired into `buildPatientBundle` — the test fails a phantom listing):

<!-- fhir-profile:deferred-start -->
<!-- (empty — every named domain export type above is wired) -->
<!-- fhir-profile:deferred-end -->

### Mandatory fields (by resource)

"Mandatory" means *the builder always sets it*, so a receiver may rely on it; optional elements
appear when the source record holds them.

| Resource | Always present |
| --- | --- |
| `Patient` | `id`, `identifier` (facility record number first, then each issued identifier under its own system), `name`, `active` |
| `RelatedPerson` | `id`, `patient`, `relationship` (mother = HL7 v3 `MTH`) — never the related person's demographics |
| `EpisodeOfCare` | `id`, `status`, `patient` |
| `Encounter` | `id`, `status`, `class` (v3-ActCode), `type`, `subject`, `period` |
| `Observation` | `id`, `status`, `code`, `subject`, `effectiveDateTime` (+ `value[x]` when a value exists) |
| `Condition` | `id`, `clinicalStatus`, `code`, `subject`, `category`, `recordedDate` |
| `Procedure` | `id`, `status`, `code`, `subject`, and a performed time — `performedDateTime` for a performed act, `performedPeriod` (labour onset → birth) for a delivery |
| `Immunization` | `id`, `status`, `vaccineCode`, `patient`, `occurrenceDateTime`, `primarySource` |
| `AllergyIntolerance` | `id`, `patient`, `code`, `clinicalStatus`, `verificationStatus` |
| `MedicationRequest` | `id`, `status`, `intent`, `medicationCodeableConcept`, `subject`, `authoredOn`, `dosageInstruction` |
| `MedicationDispense` | `id`, `status`, `medicationCodeableConcept`, `subject`, `authorizingPrescription`, `quantity`, `whenHandedOver` |
| `MedicationStatement` | `id`, `status`, `category` (local source code: self-medication, traditional, other-prescriber), `medicationCodeableConcept`, `subject`, `dateAsserted` |
| `Consent` | `id`, `status`, `scope`, `category`, `patient`, `dateTime`, `provision` (`type` + `period.start`) |
| `DocumentReference` | `id`, `status`, `docStatus`/`category`, `subject`, `content` (report narrative embedded; attachment metadata only — the bytes stay local) |
| `Appointment` | `id`, `status`, `serviceType`, `start`, `participant` |
| `Coverage` | `id`, `status`, `type`, `beneficiary`, `payor` |
| `Invoice` | `id`, `identifier`, `status`, `subject`, `date`, `lineItem`, `totalGross` |
| `Questionnaire` | `id` (`<code>-<version>`), `url`, `version`, `name`, `title`, `status`, `item` |
| `QuestionnaireResponse` | `id`, `status`, `subject`, `encounter`, `authored`, `questionnaire` (fragment ref to the contained snapshot), `contained` (the frozen `Questionnaire`), `item` |

### Birth dates and allergies

`Patient.birthDate` carries the precision the record was given: a full date, a year and a month
(`1994-05`), or a year alone (`1990`) when only the year or an estimated age is known. The record's own
completed date is never sent.

`AllergyIntolerance.category` is absent when the record's category is `other`, which FHIR's closed list
does not have. An allergy the record holds only as free text (the identity form, not the coded list)
leaves on the patient export as an `AllergyIntolerance` of its own, `unconfirmed`, with the text as
`code.text` and no coding; it is left out when a coded active allergy already says the same. The server
read API does not carry it.

### Revised prescriptions (`MedicationRequest`)

A revision replaces a whole prescription and leaves the replaced row untouched. On the patient
export the replaced prescription's requests are `stopped`, and each request of the revision carries
`priorPrescription`. R4 allows one reference there, so it names the replaced prescription's first
request; it is dropped when that prescription is not in the bundle.

### `Delivery` → `Procedure` (the delivery act)

A `Delivery` (labour and birth) projects to one `Procedure` whose subject is the **mother**:
`status` (`completed` → `completed`, `in-labor` → `in-progress`), `code` (the delivery mode
`VS_MODE_ACCOUCHEMENT` under the value-set CodeSystem, or a generic textual act when no mode is
recorded — never a guessed procedure code), `category` = `obstetric`, the labour `performedPeriod`
(onset → birth), `performer`, `encounter`, `complication` (free text: no coded set is validated) and
`note`.

Not carried, named here rather than dropped silently:

- the granular obstetric variables (`laborOnset`, `fetalPresentation`, `episiotomy`, `perinealTear`,
  `placentaDelivery`, `retainedPlacenta`, `estimatedBloodLossMl`) have no native `Procedure`
  element; a validated pass will carry them rather than fabricate bespoke extensions;
- the per-newborn vitals (`births[]`: birth weight, Apgar, resuscitation) belong to the newborn's
  own record — their subject is the baby's `Patient`, so they cannot ride in the mother's bundle,
  and coding them needs clinician-validated LOINC.

### `Questionnaire` / `QuestionnaireResponse` (form dialect projection)

The internal form dialect (`packages/domain/src/forms.ts`) is an item tree aligned with FHIR
Questionnaire. The projection (`formDefinitionToFhir`, `formResponseToFhir`) is:

- **`Questionnaire`** — one per distinct `(code, version)`. `item.type` is derived from the field's
  concept datatype (`code` → `choice`, `quantity`/`integer`/`boolean`/`dateTime`/`string`, with
  `date`/`text` widget refinements); a coded field carries its value set as `answerOption` (local
  codings). A `-draft` version projects `status: draft`, otherwise `active`.
- **`QuestionnaireResponse`** — one per filled response. It **embeds its own frozen definition** as a
  `contained` Questionnaire, referenced by `questionnaire: "#<id>"`, so a response read years later
  is self-describing without a catalogue lookup. Answers project to `answer.valueCoding` (one entry
  per selected code), `valueQuantity`, `valueInteger`, `valueBoolean`, `valueDateTime` or
  `valueString`.

## Code systems

Local code systems are owned by Kéné Lafia and frozen (`CODE_SYSTEM` in `namespace.ts`); every
coded element carries its local code first. External systems carry their official canonical URIs
and are added **only** alongside a local code, never instead of it, and never guessed.

**Candidate mappings and the disclosure barrier.** Every LOINC, CVX and ICHI code in the
catalogues, and every ICD-10 code an operator adds through the coding pack (none ships), is a
**candidate** until a clinician signs the content pack. At the
export boundary (`apps/web/src/repo/fhirExport.ts`) they cross only when the signed pack is approved
(`mayDiscloseDiagnosisCodes()`): `emitStandardDiagnosisCodes` gates ICD-10 (problem list, coded
diagnoses, a procedure's indication), `emitCandidateCodings` gates CVX on vaccines, and
ICHI on acts. With the draft pack a bundle carries the local codes only. Direct
projections (`buildEncounterBundle`, round-trip tests) default both to on. The structural HL7
systems and the document-type LOINC below are not candidate mappings and are always emitted. The
server's read API emits **no** candidate mapping, approved pack or not: the approval is verified on
the workstation, against the pack it embeds, and the server holds neither.

| System | URI | Role | Crosses an export |
| --- | --- | --- | --- |
| Local concept | `https://ngsanogo.github.io/kenelafia/fhir/CodeSystem/local` | Observation/Condition identity; base of the IG profile URIs | always |
| Value set | `https://ngsanogo.github.io/kenelafia/fhir/CodeSystem/value-set` | Closed coded answers (and `Questionnaire.answerOption`) | always |
| Encounter class | `http://terminology.hl7.org/CodeSystem/v3-ActCode` | `Encounter.class` (always `AMB`) | always |
| v3-ParticipationType · v3-RoleCode · condition / observation / consent HL7 code systems | `http://terminology.hl7.org/CodeSystem/…` | Participant type, `RelatedPerson.relationship` (`MTH`), FHIR status and category vocabularies | always |
| UCUM | `http://unitsofmeasure.org` | Quantity units | always |
| LOINC (document type) | `http://loinc.org` | `DocumentReference.type` of a consultation report (`11488-4`) — a document class, not a clinical mapping | always |
| ICD-10 | `http://hl7.org/fhir/sid/icd-10` | Diagnosis crosswalk, from the operator's coding pack only; a procedure's `reasonCode` | approved pack only |
| CVX | `http://hl7.org/fhir/sid/cvx` | Parallel coding of an administered vaccine | approved pack only |
| ICHI | `http://id.who.int/ichi` | Parallel coding of a performed act (no act carries one in the catalogue) | approved pack only |
| SNOMED CT | `http://snomed.info/sct` | **Not emitted** (see below) | never |

**SNOMED CT is not shipped.** No SNOMED CT concept id or fully specified name is in the repository
or on the FHIR or OMOP wire: using them in a product requires a SNOMED International affiliate
licence, which the product does not hold. Routes, diagnoses and drugs leave with the product's own
codes (and an operator's ICD-10, or LOINC, where those are carried under their own terms). A warehouse that
holds the licence can map the local route code (`oral`, `iv`, …) at load time; this repository does
not do that mapping for it.

## Contractual extensions

Project-defined extensions under `https://ngsanogo.github.io/kenelafia/fhir/StructureDefinition/…` (frozen, one
extension = one stable URI + one documented value shape — `EXTENSION` in `namespace.ts`):

| Extension | URI suffix | Carried on | Value |
| --- | --- | --- | --- |
| HLC | `/hlc` | every synced resource | `valueString` (hybrid logical clock) |
| Field meta (LWW) | `/field-meta` | synced resources | composite (per-field HLC + deviceId) |
| Tombstone | `/tombstone` | soft-deleted resources | `valueDateTime` |
| Site id | `/site-id` | patient/prescription/… | `valueString` |
| LMP / EDD method | `/lmp`, `/edd-method` | `EpisodeOfCare` | `valueDate` / `valueCode` |
| Report signature | `/report-signature` | `DocumentReference` (signed report) | composite seal |
| Related patient | `/related-patient` | `RelatedPerson` | `valueReference` |
| Research age band | `/research-age-band` | pseudonymised research export | `valueString` |
| **enableWhen expression** | `/enable-when-expression` | `Questionnaire.item` | `valueString` — the local safe expression, verbatim |
| **Calculated expression** | `/calculated-expression` | `Questionnaire.item` (readOnly) | `valueString` — the derivation recipe, verbatim |

The two form-dialect extensions carry the local expression language **verbatim** rather than
fabricate a structured FHIR `enableWhen`, which the expressions cannot be lowered to without
misrepresenting them. A generic consumer that ignores them treats the item as always-enabled — a safe
degradation for a form definition.

## Versioning

`IG_VERSION` in `namespace.ts` is bumped on **any shape change** to the emitted resources — a new
mandatory field, a new resource, a changed code system, a changed extension shape. Bumping it moves
every `meta.profile` canonical, which tells a receiver the contract changed. This document is
updated in the same commit (the test above fails otherwise).

## Server read API

Read-only FHIR **R4 JSON** at `/api/v1/fhir/R4` (`apps/sync-api/src/fhir/`). Every resource is
projected from the JSONB entities when it is read. No write, no ingestion. Same code systems and
status vocabularies as above, without profiles, sync extensions or candidate mappings. A type of a
module the facility does not run is answered as not supported, like an unknown type, and a bulk
export leaves it out.

**Auth (fail-closed):** `Authorization: Bearer <device-token>`, `X-Person-Session: <jwt>`, and a
role holding `fhir:read` (`ROLE_PERMISSIONS` in `packages/api-contract/src/rbac.ts`; a per-user
override cannot grant it). These refusals answer `application/problem+json`. A FHIR-level refusal
(unknown type, malformed id, unsupported parameter, patient not found) answers an
`OperationOutcome` (`application/fhir+json`) whose diagnostics never repeat a request value.

**No patient id in a URL, with one exception.** A search or an export that names a patient takes it
in a **POST body**; the GET forms refuse `patient`, `subject` and `_id` with an `OperationOutcome`
naming the POST form. An export's `_cursor` is refused in a URL the same way: it names the last
record of its page, which can be a Patient. The read `GET /{type}/{id}` is the exception, because it is how FHIR names a
resource: the path is never logged (log lines carry the route pattern), it needs the device bearer,
a live person session and `fhir:read`, and the read is journalled against the patient. A proxy or
edge that records request paths records these ids; what it logs is the operator's to configure.

| Method | Path | Body | Purpose |
| --- | --- | --- | --- |
| GET | `/metadata` | — | CapabilityStatement |
| GET | `/{type}/{id}` | — | Read one resource |
| POST | `/{type}/_search` | `application/x-www-form-urlencoded` | Search one patient's compartment → `searchset` Bundle |
| GET | `/$export?_type=…` (also `/Patient/$export`) | — | Whole-site NDJSON export, first page |
| POST | `/Patient/$export` | `Parameters` (`application/fhir+json`) | NDJSON export of the named patients, any page |
| POST | `/$export` | `Parameters` | Whole-site export, any page; `_type` and `_cursor` only |

Resource types are `FHIR_READ_RESOURCE_TYPES` (`apps/sync-api/src/fhir/types.ts`), also listed by
`/metadata`. A `MedicationRequest` is one Prescription line, id `{prescriptionUuid}-{lineIndex}`; a
`DocumentReference` id is `cr-{uuid}` for a clinical report, `att-{uuid}` for an attachment.

**Search.** Parameters: `patient` (every type), `subject` (types that have a subject), `_id`
(Patient only), `_count`, `_format=json`. Any other parameter is **refused** (400), not ignored: an
ignored filter returns rows the client believes it excluded. One patient, as `Patient/{id}` or
`{id}`. A compartment search for a patient that is not a live record here answers **404**, never an
empty bundle — an empty allergy list for a mistyped id would read as "no known allergy". A Patient
search by `_id` that matches nothing is an empty bundle. Every match is returned unless `_count`
asks for fewer; `total` always counts every match; there is no paging link.

**Export.** Synchronous NDJSON (`application/fhir+ndjson`), gzip with `Accept-Encoding: gzip`, by
pages of `FHIR_BULK_EXPORT_MAX_RESOURCES` (`apps/sync-api/src/fhir/service.ts`), announced in
`X-FHIR-Export-Limit`. A page ends between two records, so it may hold a few more (the lines of its
last prescription). When more remains, `X-FHIR-Export-Truncated: true` and
`X-FHIR-Export-Next-Cursor` carries an opaque cursor: the next page is a `POST` of the same
parameters plus `_cursor` (`valueString`), also after a first page asked by `GET`. The last page has
no cursor; it may be empty. A cursor from another `_type` list, or not written here, is refused
(400). Records are walked in a fixed order by their last change, so a record changed between two
pages comes again, as it now is, on a later page; none is skipped. Each page is journalled on its
own. `_type` is a comma list of the served types; an unknown type or parameter is refused.
`POST /Patient/$export` takes `patient` (`valueReference`, repeatable), `_type` and `_cursor`
(`valueString`); each patient must be a live
record here (404 otherwise). Live rows only; an appointment only when `checked-in` or `completed`
**and** linked to a visit.

A Condition carries its local code and label; a stored coding in an external system is dropped.

The allergies typed as free text on the identity form leave as one `AllergyIntolerance` of their own,
id `{patientUuid}-allergy-summary`, `unconfirmed` and without a code, beside the coded ones. The text
leaves even when it repeats one of them.

**Merged records.** A search, a read or an export answers for the surviving record: what was noted on
a duplicate it absorbed comes with it, under the survivor's id, and is journalled against the
survivor. The duplicate itself is no longer a live record: its Patient read and a search that names
it answer 404. A response is refused (500) when a deleted Patient row does not decrypt, because a
merge could be missing from it.

**Journal.** Every response that discloses patient data writes `access_audit` rows in the same
transaction as the read — one per patient, `target_id` = the patient, `action` = `export`:

| Interaction | `target_type` | Rows |
| --- | --- | --- |
| Read | `FhirRead` | the resource's patient |
| Search | `FhirRead` | the searched patient, even with no match |
| Whole-site export | `FhirBulkExport` | every patient the file carries |
| Patient export | `FhirBulkExport` | every patient asked for |

Each row carries `session_id` (`<userId>:<auth_time>`) and a `request_id` shared by the rows of one
response. A row that cannot be written rolls the read back: nothing leaves unjournalled.

```bash
curl -sS -X POST \
  -H "Authorization: Bearer $DEVICE_TOKEN" \
  -H "X-Person-Session: $PERSON_SESSION" \
  -H "Content-Type: application/x-www-form-urlencoded" \
  --data "patient=Patient/$PATIENT_ID" \
  "https://<host>/api/v1/fhir/R4/AllergyIntolerance/_search"
```

Tests: `src/fhir/projectors.test.ts` and `src/fhir/capability.test.ts` in `apps/sync-api`; the HTTP
suite `src/fhir/fhir.test.ts` needs PostgreSQL and runs under `pnpm test:server`.
