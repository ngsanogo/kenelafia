# Data protection impact assessment

> **Status: unsigned draft.** Written by the project's maintainer as engineering preparation. It is
> not legal advice, has not been reviewed by counsel or a data-protection officer, and does not state
> that any law is met. The operator of a deployment redoes it with its own advisers before any real
> patient data.

A skeleton. The description and the risk register describe what the code does; the necessity and
proportionality assessment and the sign-off are `TODO (legal)` for each deployment and each country it
opens in. An unsigned assessment is not an assessment.

**Trust model (a design decision):** the sync server reads health data; it is not a zero-knowledge
relay. It stores and merges the full payload of every create and update.

## 1. Description of the processing

Controller, purposes, categories and recipients: [`records-of-processing.md`](records-of-processing.md).
Data flows (detail in [`ARCHITECTURE.md`](../../ARCHITECTURE.md#synchronization)):

- **Workstation**: IndexedDB rows sealed at rest; without the key a sealed read throws instead of
  returning cleartext.
- **Sync**: each push carries the full patch beside the sealed envelope `enc`; the server stores it
  encrypted under its payload keyring and merges every field. Pull answers carry `enc` and the
  declared clear keys only. Identity fields live in a separate vault under their own key and database
  role. → R1
- **Patient account and public booking**: the account lists the establishments that attached the
  person and files subject requests; the booking page stores the booker's identity encrypted until
  staff import it. → R10
- **Integrations**: an API key and HMAC-signed webhooks carry ids and times only. → R11
- **Attachments**: uploaded to RustFS by pre-signed URL, sealed by the workstation under the site key,
  with bucket encryption as a second layer. → R2
- **Exports**: FHIR (care, portability); CSV cohort (pseudonymised; rows dropped when fewer than `k`
  people share an age band, sex and region); OMOP from the workstation (pseudonymised, minimum cohort
  size). → R7
- **Warehouse and analytics**: the identified feed `/api/v1/data/*` for the facility's own pipeline
  (`warehouse:read`, every page journalled); the OMOP site archive `GET /api/v1/data/omop`; the
  per-site analytic schema `omop_<site>` built from `ops_extract.entities`. Both OMOP surfaces carry
  patients with a research permit only, under keyed pseudonyms, with shifted dates, the birth year
  only, no free text and no ICD-10 code. → R13
- **Telemetry**: aggregated counters from a closed vocabulary (`packages/api-contract/src/telemetry.ts`),
  keyed `site + device + role + day`. → R9
- **Backups**: database and attachments, encrypted by the backup scripts; the restore drill and the
  off-site copy are the operator's. → R4

## 2. Necessity and proportionality — `TODO (legal)`

Per deployment: lawful basis per purpose, minimisation, accuracy, storage limitation
([`retention-policy.md`](retention-policy.md)), information and rights
([`records-of-processing.md`](records-of-processing.md#data-subject-rights)). One fact the
assessment can use: the safety checks warn or ask for a written reason, and the clinician decides.
Whether that answers the question of solely automated decisions is for the operator's advisers.

## 3. Risk register

Severities and residuals are the maintainer's provisional reading, accepted by nobody. The operator
re-scores them with counsel for the deployment, and the controller accepts or refuses each residual.

| # | Risk | Severity | Mitigation in the product | Residual |
|---|---|---|---|---|
| R1 | **The operator reads identified health data.** Whoever holds `SYNC_PAYLOAD_SECRET` and database access reads names, diagnoses and the care timeline — of every facility at once, since one hosted instance serves them all | High | Row-level security, encryption at rest under the server keyring with an online rotation path (`docs/runbooks/key-rotation.md`), access journal. Outside the product: TLS at the operator's edge, the env file mode 600 on an encrypted disk, a processor agreement | For the controller to accept, and to name in the processor agreement. The full payload is what lets the server merge fields, police privileged fields and serve the warehouse feed |
| R2 | Attachments sit in RustFS, a young 1.x object store, on the health-data path | Medium–High | S3 API only, never the volume; workstation seal; bucket encryption; encrypted backups of both halves; the pin moves only as a reviewed migration | Accept for the deployment, or replace the store |
| R3 | **Journal attribution**: the access journal's `userId` is declared by the workstation; a backlog flushed after a change of user arrives under the next person's session | Medium | `/sync/audit` requires a person session; the proven person is stored beside the declared author (`authoritative_user_id`); rows are labelled `attested` / `mismatch` / `unbound`; a foreign-authored row is kept as `mismatch`, never dropped | Reduced. Reviewers read `mismatch` rows as unverified attribution |
| R4 | **Key loss is data loss**: `S3_SSE_MASTER_KEY`, `BACKUP_ENCRYPT_PASSPHRASE`, or every generation of `SYNC_PAYLOAD_SECRET` | High (availability) | Off-server copies in dual custody are a go-live prerequisite ([`pre-production-gates.md`](pre-production-gates.md)) | Depends on the operator's discipline |
| R5 | Code-level vulnerabilities | Medium | Semgrep, gitleaks, Trivy and `pnpm audit` in `security.yml` | Reduced. Scanners match patterns; no human security review has taken place, and commissioning one is the operator's |
| R6 | Running the hosted platform puts patching, backups and key custody on the operator, for every facility at once: one outage or one lost key reaches all of them | Medium | Host requirements in `SECURITY.md`; a health endpoint that reports its real status | Depends on the operator |
| R7 | **Re-identification from a workstation OMOP export**: a narrow query (age band, rare diagnosis, district) could release a cohort of one | High | Refuses, never warns, a non-empty cohort below `DEFAULT_K`; surrogate ids; HMAC linkage with no lookup table; a secret per-patient date shift; free text dropped; `research:export`; research consent; a protocol reference and the forbidden-uses acknowledgement on every export (§ 5) | Reduced, not closed. The export keeps the exact birth year and does not generalise quasi-identifiers. Full k-anonymity over the relational tables needs relational suppression, a decision for the clinical and legal reviews. Governance does not turn pseudonymisation into anonymisation |
| R8 | Erasure reaching other workstations | High | The erasure feed (`GET /sync/purges`) is applied first in every pull and hard-deletes the row and its attachment, never arbitrated by last-write-wins | Covered for a workstation that syncs again. A device that never syncs again keeps the record: device revocation and disk encryption are what limit that case |
| R9 | **Telemetry is pseudonymous, not anonymous**: in a one-clinician site, `role + day` designates a person and describes when they worked | Low | A closed vocabulary: the counters take no free string, which `apps/web/src/telemetry/noPhi.test.ts` checks; rows are stored under the facility's tenant; reading needs `admin:sync`; purged after 30 days on the workstation and 90 on the server. The prescription alerts also carry the safety rule met, which tells which kind of alert a prescriber passed over: the server serves it only summed over 30 days and every workstation and role, never by day or role | Proposed as acceptable for the intra-facility scope; the controller decides. The staff privacy notice must cover it; analytics that left the facility would be a new processing, entered here first |
| R10 | **Public doors**: booking and account registration take identity data from anyone; a taken-over account shows the person's records across establishments | Medium–High | Per-IP rate limits; booking answers carry no chart; the booker's identity is encrypted; passwords hashed (Argon2id) and checked against breached lists; a lockout shared with the other doors; the account session is its own token, refused by facility routes; another establishment opens only by a grant to one clinician; an optional, journalled account TOTP | Reduced. The account's second factor is optional. Re-score with counsel |
| R11 | **Data leaving through integrations**: webhooks go to a URL an administrator types; an API key reads the event feed | Medium | Ids and times only; public HTTPS addresses only, no redirect followed; HMAC-signed; switched off after repeated failures; secrets encrypted, keys hashed, both revocable | Proposed as acceptable at that shape; the controller decides. A new event kind carrying a chart field is a new processing |
| R12 | Second-factor and request-queue records about staff and patients | Low | TOTP secrets encrypted; challenges expire; request rows hold kinds, states and ids, not the data; row-level security | Retention of fulfilled requests: `TODO (legal)` |
| R13 | **A whole site's pseudonymised research data inside the facility database**: whoever holds `OMOP_PSEUDONYM_SECRET` and the care store can link it back, and in a small site shifted dates and rare facts can single a person out | Medium | Strict research opt-in; an allow-list of fields; keyed HMAC pseudonyms under their own secret; a secret 1–365-day shift per patient; birth year only; the landing table is read by the extract only; one reader role per site; purge, erasure and the ledger re-apply forget the person in both tables in the same transaction; a withdrawn consent leaves at the next extract; offboarding drops the schema and its role; the extract refuses `NODE_ENV=production` without `--allow-production` and journals itself; the archive refuses fewer than five persons | Open until the legal review decides the basis for this analytic use, whether the shift and the five-person floor suffice for the population, and who may hold `OMOP_PSEUDONYM_SECRET` |

## 4. Privacy-engineering controls

Controls that health-data warehouse frameworks commonly ask for, applied to the care record so
irreversible structure is not postponed. Not a conformity claim: the product has been assessed
against no framework, and the operator's advisers map this table to the deployment's regime.
**Present** means the code and the named test exist, not that the control was reviewed; **Partial**
names a gap; **Host** is a requirement on the operator (`SECURITY.md`).

| Practice | Implementation | Proof | Status |
|---|---|---|---|
| Identity apart from health data, own key, own database role | `identity.patient_identity` under `SYNC_IDENTITY_SECRET` (boot refuses it equal to `SYNC_PAYLOAD_SECRET`); only `kenelafia_identity` holds grants, entered through `asIdentityRole` | `apps/sync-api/src/crypto/identityVault.test.ts`, `identityVaultRole.test.ts` | Present |
| Opaque join keys | A random patient UUID; names, record number and national ids only in the vault | `packages/domain/src/patientPartition.test.ts` | Present |
| Attachment hygiene | Opaque stored names; JPEG, PNG, WebP and PDF metadata stripped on import (`packages/domain/src/attachmentSanitize.ts`) | `attachmentSanitize.test.ts` | Partial: compressed PDF object streams, encrypted PDFs |
| Separation between facilities | Forced row-level security on every site-keyed table, the vault included | `apps/sync-api/src/tenancy/tenantIsolation.test.ts` | Present: a shared database, not one per client |
| One key per facility | A per-site key derived from the deployment secret | crypto suites | Partial: one deployment secret, no per-client key service |
| Export and deletion of a whole facility | `site:export` (entities, identity vault, facility key vault, attachment registrations and the stored objects' bytes checked against their registered digest, digest-checked manifest, journalled); `site:purge` (offboarded site, typed confirmation, recorded legal basis) | `apps/sync-api/src/sites/siteExportPurge.test.ts`, `siteOffboardingPurge.test.ts` | Present: attachment bytes are copied as stored, sealed under the facility key, which opens with a member's password through the exported key vault; backups age out separately |
| Purge at expiry | Tombstone, offboarding, journal, telemetry and integration sweeps; destruction refused without a ratified window | `apps/sync-api/src/sites/retentionAuthorization.test.ts` | Partial: care windows await counsel |
| Second factor for professionals | `mfaMandatory` facility setting, on for new facilities | `apps/sync-api/src/mfa/mfa.test.ts` | Present when on; turning it on for an older facility is the facility's act |
| Least privilege | Server RBAC (`packages/api-contract/src/rbac.ts`); a read ACL on sensitive encounters; a role projection that hides identity from support roles and clinical notes from the front desk | `apps/sync-api/src/sync/sync.patientProjection.test.ts` | Present: the care perimeter is the facility's patients, not a personal caseload |
| Access review, immediate revocation | A review records a decision for every open account, kept or removed (ADR 0002), and the export carries each decision; deactivation and the session epoch end access from the next request; a temporary account ends on its last day at every door | `apps/sync-api/src/audit/accessReview.test.ts`, `apps/sync-api/src/audit/entitlementExport.test.ts`, `apps/sync-api/src/facility/facility.test.ts` | Present |
| Journal integrity | `access_audit` with a per-row digest | `apps/sync-api/src/audit/accessAuditIntegrity.test.ts` | Partial: not a write-once store; nothing flags unusual access automatically |
| Health and identity data kept out of logs | Closed telemetry vocabulary; deny-by-default log redaction by field name | `apps/web/src/telemetry/noPhi.test.ts`, `apps/sync-api/src/runtime/observability.test.ts` | Present as a mechanism; no review of what a deployment's logs hold |
| Small-count floor | Dashboards roll cells under five into "other" and withhold small totals and means (`packages/domain/src/smallCounts.ts`) | `apps/web/src/reports/activityPublish.test.ts` | Present: one viewer can still difference repeated windows |
| Container hardening | Non-root, read-only root filesystem, capabilities dropped, `no-new-privileges`, `/tmp` a capped `noexec` tmpfs, no Docker socket in production, database unpublished | `docker-compose.yml`; Trivy configuration scan (`security.yml`) | Present |
| Incident register | `GET/POST/PATCH /facility/security-incidents`, playbook [`data-breach-procedure.md`](data-breach-procedure.md) | `apps/sync-api/src/audit/securityIncidents.test.ts` | Present: owner and rehearsal `TODO (legal)` |
| Service-to-service mTLS, encrypted volumes, bastion, geographic deny at the edge | Not in the product | — | Host |

## 5. The research path

Three paths that must never be conflated, in screens, documents or contracts
(`packages/domain/src/researchWarehouse.ts`):

| Path | Identifying | Surface |
|---|---|---|
| Care | Yes | The chart, sync |
| Identified warehouse feed | Yes, for the facility's own pipeline | `GET /api/v1/data/*`, `warehouse:read` |
| Pseudonymised research | No direct identifier; pseudonymised, so still personal data | Cohort CSV/FHIR, OMOP archive |

Controls on the research path: the `research:export` permission; research consent as a strict
opt-in; pseudonyms with suppression of small age-band, sex and region groups (cohort) or a date shift
and a cohort floor (OMOP); a protocol or
ethics-opinion reference and an acknowledgement of the forbidden uses before every export, written
into the access-journal reason. Forbidden uses (`RESEARCH_FORBIDDEN_USES`): promoting health products
to professionals or facilities; insurance exclusion or premium adjustment.

The product offers re-identification only on a workstation with an unlocked vault, under
`research:reidentify`, with a bounded purpose code (`REIDENTIFY_PURPOSES`) and a note. An export file
carries no lookup table; that does not make it anonymous (R7). A research copy is kept at most 20 years from collection
(`RESEARCH_WAREHOUSE_RETENTION_YEARS_MAX`); counsel may shorten that.

## 6. Sign-off

Nobody has signed this assessment. The trust model for R1 is a design decision, not an accepted
risk. The assessment cannot be signed until the operator's advisers complete section 2 and the
controller accepts the residual risks for the deployment.

| Sign-off | Name | Date | Decision |
|---|---|---|---|
| Data-protection / counsel | `TODO (legal)` | | |
| Controller (facility) | `TODO` | | |
| Prior consultation of the competent authority, if residual risk stays high under local law | `TODO (legal)` | | |
