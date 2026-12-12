# Retention policy

> **Status: unsigned draft.** Written by the project's maintainer as engineering preparation. It is
> not legal advice, has not been reviewed by counsel or a data-protection officer, and does not state
> that any law is met. The operator of a deployment redoes it with its own advisers before any real
> patient data.

The legal retention period of each category is `TODO (legal)`: health, fiscal and data-protection
law of the country of establishment set it, not this repository. This page maps each category to
its technical enforcement so the legal periods can be wired in.

## Enforcement points

| Setting | Effect | Code |
|---|---|---|
| `TOMBSTONE_RETENTION_DAYS` (no default) | After deletion, a tombstone loses its health payload and its identity-vault row; the row stays as delete bookkeeping. A duplicate merged into another record is part of that record: it is stripped once the record that absorbed it has been. Refuses to run unless the window and `RETENTION_LEGAL_BASIS` are both set | `apps/sync-api/src/sites/entityPurge.ts` |
| `SITE_OFFBOARDING_RETENTION_DAYS` (no default) | After a facility is offboarded (`DELETE /platform/sites/:id`), removes its entities and attachments, rows and bytes; the `sites` row (`purged_at`) and a `site.purge` platform-audit entry remain. Same refusal | `apps/sync-api/src/sites/siteOffboardingPurge.ts` |
| `ACCESS_AUDIT_RETENTION_DAYS` (default 730, floor 90) | The hourly `access-audit-purge` job deletes journal rows older than the window, site by site. The database enforces the floor: a restrictive row-level policy lets the application role delete only rows past 90 days, so the application role cannot delete a younger row; the database owner can. A window below the floor is raised to it | `apps/sync-api/src/audit/accessAuditPurge.ts` |
| `BACKUP_RETENTION_DAYS`, pgBackRest tiered retention | Encrypted backups age out | `infra/scripts/`, `infra/pgbackrest/` |
| Telemetry | Purged after 30 days on the workstation and 90 on the server (`telemetry-purge`) | `apps/web/src/telemetry`, `apps/sync-api/src/runtime/telemetry.ts` |
| Integration events | `integration-event-purge` deletes rows older than 30 days | `apps/sync-api/src/integrations/retention.ts` |
| Online bookings | `online-booking-purge` deletes bookings, patients' changes and manage links a month past the visit, and text messages a quarter after they were due | `apps/sync-api/src/booking/retention.ts` |
| Demo requests | `sales-lead-purge` deletes a prospect's request 180 days after it was converted or declined, and an open one a year after its last change | `apps/sync-api/src/commercial/service.ts` |

`sync_received` is not age-purged: it is the change-id deduplication set.

## The two sweeps of patient records wait for a stated basis

The two sweeps that irreversibly destroy patient data, `tombstone-phi-purge` and
`offboarded-site-purge`, refuse to run until the deployment states the window **and**
`RETENTION_LEGAL_BASIS`, the source counsel gave for it
(`apps/sync-api/src/sites/retentionAuthorization.ts`). Placeholders such as `TODO`, `TBD`, `n/a` or
`TODO (legal)` are refused, so pasting one does not switch destruction on. Record the same basis in
the table below.

The asymmetry is the reason. Keeping data too long is a storage-limitation finding, visible and
remediable the day the number arrives. Destroying a clinical record too early is unrecoverable and
may itself breach the retention duty the missing number was going to state.

Outside that refusal, by design: erasure at a data subject's request (an explicit, per-subject
instruction, not a timer on a guess) and the access-journal ceiling (a privacy bound on a journal,
above a floor the database enforces).

## Category → retention (set by counsel)

| Category | Purpose ends when | Legal minimum | Technical action at the end |
|---|---|---|---|
| Clinical record (encounters, prescriptions, reports, certificates) | End of the legal medical-record retention | `TODO (legal)`: health law | Delete → tombstone. The health-data purge refuses until `TOMBSTONE_RETENTION_DAYS` and `RETENTION_LEGAL_BASIS` are set |
| Patient identity | With the clinical record it anchors | `TODO (legal)` | As above; the identity-vault row goes with the purge |
| Attachments (imaging, documents) | With the clinical record | `TODO (legal)` | Deleted from RustFS; backups age out |
| Billing, payments | End of accounting and tax retention | `TODO (legal)`: fiscal law | Delete → tombstone |
| Consent records | Kept as proof of consent beyond the data they gate | `TODO (legal)` | Kept as long as proof is required |
| Access journal, clinical audit | Kept for accountability, then minimised | `TODO (legal)` | Rows older than `ACCESS_AUDIT_RETENTION_DAYS` deleted. If the legal floor is longer, raise the setting before go-live |
| Aggregated telemetry | Rolling window | Operational | Purged: 30 days on the workstation, 90 on the server |
| Staff accounts | Employment ends | `TODO (legal)` | Deactivate, then delete |
| Patient account (`persons` and its links) | The person deletes it, or staff fulfil an account-deletion request | `TODO (legal)` | The `persons` row is deleted with its memberships, links and grants; clinical rows stay until erasure |
| Online booking identity (`online_bookings`), patients' changes (`patient_actions`), manage links (`manage_links`) | The visit has passed: an attached booking lives on in the chart | `TODO (legal)`: 30 days after the visit, to confirm | `online-booking-purge` deletes bookings 30 days after their time, changes 30 days after the desk decided them, and links when they expire (30 days after the visit) |
| Text messages (`sms_messages`) | Sent, delivered or dropped | `TODO (legal)`: 90 days after the message was due, to confirm | `online-booking-purge` deletes rows 90 days after they were due |
| Prospects' demo requests (`sales_leads`): business contact, no patient data | The sale is decided, or the request lies untouched | `TODO (legal)`: 180 days after it is closed, a year if never closed, to confirm | `sales-lead-purge` deletes them; a facility a request became keeps its own billing contact on its row |
| Data-subject requests (`subject_requests`) | Kept as proof that a request was handled | `TODO (legal)` | **None**: rows are kept |
| TOTP secrets, MFA challenges | Second factor turned off, or account deleted | Operational | Turning the factor off clears the secret; a challenge is deleted when answered, and an expired one when the same person next signs in. No background sweep removes them |
| Integration events (`facility_outbound_events`) | Delivered and read by the connected system | Operational | Rows older than 30 days deleted |
| Pseudonymised research copies derived from care | End of the research need, or counsel's shorter window | At most 20 years from collection (`RESEARCH_WAREHOUSE_RETENTION_YEARS_MAX`); counsel may shorten, lengthening needs a new basis | Anonymise or destroy copies outside care; care rows follow the clinical row above. No timer destroys them until counsel sets the window |

## Erasure and backups

On-demand erasure strips the live store over the record's whole merge family and appends to an
append-only erasure ledger outside the database. After every database restore the operator re-applies
that ledger, in the order of `infra/scripts/README.md` § Restore: without that step a point-in-time
rewind brings an erased subject back.

Encrypted backups still hold pre-erasure ciphertext until `BACKUP_RETENTION_DAYS` and pgBackRest
retention age them out; a restore that skips the ledger re-apply, or a forensic read of an aged backup
file, still sees the subject. Tell data subjects so, and never claim "erased everywhere instantly".
Legal retention of medical records may also lawfully limit erasure (`TODO (legal)`).

## Decommissioning a server or a disk

Every rule above governs a running system. A retired disk carries all of it at once, beyond any
application control. This is why full-disk encryption of the host is a prerequisite: on an encrypted
volume, destroying the key is the erasure, and it works on a disk returned under warranty, on storage
you cannot reach, and on a disk that has failed. On an unencrypted volume none of those cases has a
remedy.

| Situation | Required action |
|---|---|
| Server retired or replaced | Erase before the machine leaves the premises, then record the disposal |
| Disk returned under warranty | Refuse the return and destroy the disk, unless the volume was encrypted and its key is destroyed |
| Managed server destroyed by a provider | The provider's deletion is a claim; only key destruction on an encrypted volume is verifiable on your side |

Procedure, in order, for the operator:

1. Take a final backup and verify it restores, if the data is still needed. Nothing below is
   reversible.
2. Destroy the LUKS key slots of every volume that held product data (`cryptsetup luksErase`).
3. Overwrite the media anyway when it is reachable and healthy (`blkdiscard -f`, or the drive's
   secure erase).
4. Physically destroy a disk that was never encrypted, or whose key could not be destroyed.
5. Record the date, serial number, the steps performed and by whom: the only evidence an authority
   can be shown afterwards.
6. Revoke what the server still holds elsewhere: registry pull credentials, the off-site backup key,
   device tokens of workstations that will not follow it.

No gate in this repository can perform or verify these steps; the disposal plan exists in writing
before real patient data (`pre-production-gates.md` § C).
