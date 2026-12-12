# Records of processing activities

> **Status: unsigned draft.** Written by the project's maintainer as engineering preparation. It is
> not legal advice, has not been reviewed by counsel or a data-protection officer, and does not state
> that any law is met. The operator of a deployment redoes it with its own advisers before any real
> patient data.

The files in `docs/compliance/` are templates that describe what the code does. Each one becomes a
compliance record only once a qualified lawyer or data-protection officer for the facility's country
of establishment fills the determinations marked `TODO (legal)`, reviews the rest and signs it. The
repository names no regulator and takes no statute as met: lawful bases, retention minima, authority
contacts, notices and notification delays are per-country fill-ins, and a regulation named in these
files is a mapping aid only. Never present an unsigned draft to an authority as a finished record.

## Controller, processor, sub-processors

The allocation below is the one the architecture assumes. Who is controller and who is processor in
law is for the operator's and each facility's advisers to settle.

| Role | Who | Notes |
|---|---|---|
| Controller | Each healthcare facility using the platform | Every facility is a tenant of the same hosted instance, separated by row-level security |
| Processor | The platform operator, which hosts one instance (`sync-api`, PostgreSQL, RustFS) for every facility | A **trusted processor**: the server stores, and can read, the full clinical payload of every facility. A processor agreement is required with each facility (below) |
| Data-protection contact | `TODO (legal)` | Whether a DPO is mandatory depends on local law |
| Sub-processors | None by design on the health-data path | A third party holding the off-site backup copy becomes one; name it here. So does the text-message gateway when one is configured (`SMS_DRIVER=http`): it receives patients' phone numbers and the texts |

## Purposes

1. Medical care: records, prescriptions, appointments, imaging, certificates.
2. Facility administration and billing.
3. Statutory health reporting where configured: aggregated and consent-gated.
4. Research: pseudonymised exports and the server's analytic OMOP copy ([`dpia.md`](dpia.md) R7, R13).
5. Patient self-service: booking a visit on the public page, and the patient account that lists the
   person's establishments, files data-subject requests, and keeps the booking details of the
   relatives its holder books for (the holder enters them; the relatives are not asked).
6. Machine integrations: event notifications (ids and times) to systems the facility connects.
7. Text messages to patients: a booking's confirmation, reminders before a visit (to a patient who
   asked when booking, or whose `sms-reminders` consent is recorded), and an earlier free time to a
   patient who asked for one from their appointment's link.

Legal basis: `TODO (legal)` per purpose. Health data is a special category under most regimes, and
care, research and statutory reporting usually need distinct bases.

## Data subjects

Patients (including deceased persons and minors) and their related persons; people who book a visit
or hold a patient account; facility staff.

## Categories of personal data and where they are kept

| Category | Examples | Store |
|---|---|---|
| Patient identity | names, birth date, gender, identifiers (national, insurer, programme), contact and address, coverage, deceased status, family links | `Patient` and related persons; identity vault `identity.patient_identity` under `SYNC_IDENTITY_SECRET` |
| Clinical (special category) | encounters, observations, conditions, allergies, procedures, immunisations, pregnancies and deliveries, forms, care programmes, prescriptions, signed reports, medical certificates | modules `patients`, `prescription`, `reports` |
| Attachments | scans, photos | RustFS: sealed by the workstation under the site key, plus bucket encryption |
| Schedule | appointments, waitlist, contact attempts, staff unavailability | module `agenda` |
| Billing | tariffs, invoices, payments, cash closings | module `billing` |
| Optional modules | stock items and movements; imaging orders | modules `pharmacy`, `imaging` |
| Consent | per purpose, including the dated `secondary-reuse` opposition; a denial wins | `Consent` |
| Accountability | clinical audit seal; access journal; operational telemetry keyed `site + device + role + day` (pseudonymous staff data, [`dpia.md`](dpia.md) R9); security-incident register (the event, never a person) | `auditSeal`, `access_audit`, telemetry and incident tables |
| Staff credentials | username, password hash, role, MFA mode, TOTP secret (encrypted), WebAuthn credentials | `facility_users`, `User`, MFA tables |
| Patient account | login, display name, password hash, optional TOTP, linked establishments and charts, grants, access requests; the people the account books for — the holder's and relatives' names, birth date, sex, and the holder's number, sealed | `persons`, `person_memberships`, `patient_links`, `chart_grants`, `chart_access_requests`, `person_profiles`, `person_bookings` |
| Online booking | booker's name, phone and birth date (encrypted), clinician, slot; whether they asked to hear of an earlier time | `online_bookings` |
| Text messages | the number (encrypted) and a keyed digest of it, the visit and clinician the message is about, status and times; never the text. Opt-outs and booking bars as keyed digests of the number | `sms_messages`, `phone_rules` |
| Data-subject requests | kind, state, record or account id, acting staff | `subject_requests` |
| Integration events | event kind, ids, times; webhook URL and its secret (encrypted); API key hash | `facility_outbound_events`, `facility_webhooks`, `facility_api_keys` |
| Analytic research copy | per consenting patient: sex, birth year, shifted dates, coded facts, drugs, acts, under keyed pseudonyms; no name, identifier, free text or ICD-10 code | `ops_extract.entities`, `omop_<site>` |

Each workstation also holds a sealed IndexedDB copy of what it synchronised.

## Recipients

- Staff of the same facility, by role: server-side RBAC and row-level security.
- A clinician of another establishment, only for the establishments the patient granted to that
  clinician from the account: visits, problems, prescriptions, acts, vaccines and allergies. A
  sensitive visit never leaves its establishment.
- Systems the facility connects (API key, webhooks): ids and times only.
- The text-message gateway the operator configures, when there is one: the patient's number and the
  text — the facility's name, a date and time, the clinician's name and the appointment's link.
- The processor: the server stores and merges the full payload of every create and update, encrypted
  at rest under its keyring. Whoever holds that keyring and the database reads identified health data
  ([`dpia.md`](dpia.md) R1).
- Statutory reporting: aggregated, consent-gated, when configured.
- Research: pseudonymised exports under a protocol reference.
- Technical recipients that see no patient data, listed because a record of processing names every
  recipient:
  - the certificate authority the edge uses, and its DNS-01 provider when used: the domain name;
  - GitHub Container Registry: the installation pulls its images from it;
  - the Have I Been Pwned range API: the first five hex characters of the SHA-1 of a new password
    written on the server (patient account, platform operator), and the server's address.
  - the OpenStreetMap Foundation's tile servers, when the operator sets `MAP_TILE_USER_AGENT`: the
    web container then relays the tiles of the public directory map (`/map-tiles/`), so they see
    the tile coordinates a visitor looks at, the address of the directory page (Referer), the
    installation's name and contact from that setting, and the server's address, never the
    visitor's. Their tile usage policy applies to the installation (the map shows the
    attribution); an installation with heavy traffic points the relay at a tile provider of its
    own. Unset, nothing is relayed.

## Transfers outside the country of establishment

The stack sends health data to no third-party service: the operator hosts all of it. Whether a
transfer exists therefore depends on where the operator hosts the stack and keeps the off-site backup
copy, which is a cross-border transfer when its target sits in another jurisdiction: `TODO (legal)`
safeguards.

## Processor agreement: what it must state

Counsel drafts it under local law. It covers:

1. Subject matter and nature: hosting and synchronising the record of the named facility; storing,
   transmitting, merging field-level updates, backing up, restoring.
2. What the processor can read, plainly: the server stores and merges the full clinical payload of
   every create and update, encrypted at rest under `SYNC_PAYLOAD_SECRET`; whoever holds that keyring
   and database access reads names, diagnoses and the care timeline. The sealed envelope sent back to
   workstations protects the workstation disk, not the operator's database. Attachment bytes are
   sealed by the workstation under the facility key, and the server stores that ciphertext; it also
   stores the facility key wrapped under each member's password, and receives that password at
   sign-in. The agreement therefore does not say the operator is unable to read attachments.
3. Duration, and the end of service: export (`site:export`), deletion (`site:purge`) or return,
   backups ageing out. Periods: `TODO (legal)`.
4. Security measures: those of `SECURITY.md`, including what the stack expects from its host; no real
   patient data outside production.
5. Confidentiality of personnel, least privilege, no use for the processor's own purposes.
6. Sub-processing only with prior written authorisation, the same obligations flowed down.
7. Assistance with subject requests, impact assessments and breach notification, within the delays of
   local law.
8. The controller's right to audit the technical measures: logs, configuration, a restore drill.
9. Breach notification to the controller without undue delay, with no patient identifier in a ticket.

It must **not** call the service zero-knowledge or end-to-end encrypted, for records or for
attachments, nor say the operator cannot access patient data. Those claims are false for this
architecture.

One instance serves every facility, so the agreement is the same for each tenant and must say so:
the facilities share one database and one server keyring, separated by row-level security and a
per-facility key derivation. Signed version: `TODO (legal)` reference and date.

## Data-subject rights

The intake channel, identity verification of the requester, response deadlines and the log of
requests are `TODO (legal)`. Legal retention of medical records may lawfully limit erasure.

| Right | What the product does | Limits |
|---|---|---|
| Information | Public pack at `/legal` (imprint, privacy, cookies, terms); short `PrivacyNotice` / `PrivacyFooter` on `/pro/compte` and booking name the facility controller; staff notice on facility sign-in and Settings → Data protection | Engineering copy, with no counsel note on the public page (the gate is in `pre-production-gates.md`); publisher / host / DPO from `LEGAL_*` env, an empty one left out — counsel replaces before go-live |
| Access | The person files an `access` request on `/pro/compte`, or staff register one in Settings → "Demandes de dossier". Staff honour it with a JSON copy of everything the server stores for the record and every record merged with it, identity vault rejoined, journalled `subject-access-export`. A copy with an unreadable row is reported incomplete and the request stays open. FHIR export for clinical documents | The copy lists attachments; it does not carry the files |
| Rectification | Staff edit the record in the establishment that holds it; no separate request kind exists. Emptying an optional identity or contact field clears it (`clearableText` / `clearableChoice` / `clearableList`, `packages/core/src/clearableField.ts`; `apps/web/src/ui/patient/PatientForm.rectification.test.tsx` empties every optional field of the patient form and checks the stored record); sending `undefined` instead is a silent no-op. The edit is journalled like any update. Another establishment cannot rewrite these rows | Pure create paths omit empty optional notes (`clearableText(next, undefined)` → `undefined`); revise/complete paths that prefill notes emit a clear (`''`) when emptied |
| Erasure | One door: an `erasure` request, honoured in Settings → "Demandes de dossier" over the record's whole merge family. It removes the clinical rows, the identity-vault row, the attachment files and the person's rows in the analytic tables; the erasure feed removes the record from every workstation at its next sync; an append-only erasure ledger outside the database is re-applied after every restore. The request closes as honoured only when no row was unreadable and no file survived | Encrypted backups keep pre-erasure ciphertext until they age out; a restore that skips the ledger re-apply resurrects the subject; an OMOP archive a warehouse already loaded leaves at its next full reload. Never claim "erased everywhere instantly" |
| Portability | FHIR export, whole or as an International Patient Summary; the `access` JSON copy | Export only, no import |
| Objection, restriction | Replicated consent where a denial wins; the dated `secondary-reuse` opposition | No restriction flag for care processing: that needs a product decision |
| No solely automated decision | Safety checks warn or ask for a written reason; a clinician decides | Keep this invariant; whether it meets the local rule is `TODO (legal)` |

**Account deletion.** The person deletes their account on `/pro/compte`, proving the password again
(`DELETE /api/v1/ecosystem/me`), or asks an establishment that holds their record or employs them
(an `account_deletion` request, which staff cannot register on the person's behalf). One transaction
removes the sign-in, workplaces, record links, grants given and received, and access requests, and
writes an access-journal row at every establishment that knew the account. Clinical records stay in
each establishment until an erasure request is honoured there.

## Retention, security, risks

Retention per category: [`retention-policy.md`](retention-policy.md). Security measures:
[`SECURITY.md`](../../SECURITY.md). Risks and residuals: [`dpia.md`](dpia.md).
