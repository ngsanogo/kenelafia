/** Wire types shared client ↔ server — SINGLE SOURCE of the sync contract. */

import type { ServerIdentity } from './serverIdentity.js'

export type WriteOp = 'create' | 'update' | 'delete'

/**
 * Outbox item state — a DURABLE state machine. Every change-log item is also a unit of work for
 * sync; its state is written at each transition, which is what makes recovery after an outage
 * possible (`runBootRecovery`).
 *
 *   pending → in-flight → acked             (nominal path)
 *              in-flight → error → pending  (network failure, retry with backoff)
 *              in-flight → review           (dead letter: poisoned item / arbitrable conflict)
 *
 * `in-flight` is the checked-out state: an outage mid-send leaves an item stuck there. Boot
 * recovery returns those to `pending` — never a lost item, never one marked `acked` before the
 * ACK was confirmed.
 */
export type SyncState = 'pending' | 'in-flight' | 'acked' | 'error' | 'review'

/**
 * Flow category (atomfeed `category` pattern). Change-log content and MERGE STRATEGY differ by
 * domain: mutable demographics merge field-wise LWW (the patch carries the field value plus its
 * HLC), clinical data is append-only (the patch is a light reference; a correction creates a new
 * Observation). Fixed at the first write.
 *
 * `financial`: invoices and payments are their OWN merge domain — a cash register does not merge
 * under naive LWW, a payment is never "lost". Replication is the append-only payment journal plus
 * an absorbing void on the invoice, not field-LWW of a running total.
 */
export type FlowCategory = 'demographic' | 'clinical' | 'config' | 'system' | 'financial' | 'inventory'

/**
 * The ENTIRE entity taxonomy — the single definition, shared by web and server.
 *
 * `syncMeta.ts` re-exports this rather than restating the union, exactly as `auth/rbac.ts`
 * re-exports the RBAC model: a hand-maintained duplicate of a 22-member union across a
 * client/server boundary, on health data, is a risk not worth keeping.
 *
 * The subset actually synced is {@link SYNCABLE_ENTITY_KINDS} — narrower (no credentials, no
 * debug). Financial and inventory journals replicate.
 */
export type EntityKind =
  | 'Patient'
  | 'Pregnancy'
  | 'Encounter'
  | 'Observation'
  | 'Consent'
  | 'FormDefinition'
  | 'FormResponse'
  | 'Appointment'
  // Imaging exam request + signed radiology report — clinical, synced.
  | 'ImagingOrder'
  | 'Prescription'
  | 'AllergyIntolerance'
  | 'StockItem'
  | 'StockMovement'
  | 'User'
  | 'UserPolicy'
  | 'DebugRecord'
  // Billing and cash desk — replicated as a journal, not as LWW totals.
  | 'Tariff'
  | 'Invoice'
  | 'Payment'
  // Signed consultation report (Reports module) — clinical, synced.
  | 'ClinicalReport'
  // Templated medical certificate (sick leave, attendance, fitness) — clinical, synced.
  | 'MedicalCertificate'
  // Attachment metadata (bytes live in a separate store) — workstation-local in v1.
  | 'Attachment'
  /**
   * A performed clinical ACT (suture, delivery, incision-drainage, ultrasound…) — clinical, synced.
   *
   * Without this kind, the only trace that an act happened is an `ACTE-*` line on an `Invoice`: the
   * deed is a PRICE, never a clinical fact, invisible to the chart, FHIR (`Procedure`) and OMOP
   * (`procedure_occurrence`), and an act performed for free or written off leaves no record at all.
   * Act and tariff stay separate, merely linked: the act is a clinical fact, its price a tariff that
   * changes on its own schedule and may not apply at all.
   */
  | 'Procedure'
  /**
   * An ADMINISTERED vaccine dose — clinical, synced.
   *
   * Free text (`statut-vaccinal`) and a `vat-dose` observation alone can answer neither "who
   * received lot X" (recall, adverse-event investigation) nor "who is overdue" (no dose number, no
   * schedule to compare against). So each record is the dose given: which vaccine, which dose of its
   * series, when, and from which lot.
   */
  | 'Immunization'
  /**
   * A medicine the patient takes outside this facility's prescriptions (self-medication, a
   * traditional remedy, another prescriber's) — clinical, synced. Not an order: it is what the
   * duplicate and interaction checks and the reconciliation must also see.
   */
  | 'MedicationStatement'
  /**
   * The DELIVERY itself — labour, its mode, its complications, and one row per baby born.
   *
   * Three summary fields on `Pregnancy` (date, mode, outcome) cannot carry this: a twin birth
   * collapses to a single outcome, a haemorrhage has nowhere to be written, and no baby links to the
   * labour that produced them — exactly where maternal and neonatal mortality happens.
   */
  | 'Delivery'
  /**
   * A CURATED problem — a condition a clinician asserts the patient has, with a lifecycle.
   *
   * A read-only PROJECTION over diagnosis observations cannot express the three things chronic care
   * needs: that a problem is still ACTIVE, when it STARTED, and that it was RESOLVED, nor carry a
   * comorbidity that was never the reason for a visit. The projection stays — it is free
   * and it is useful — and this kind is unioned over it at read.
   */
  | 'Condition'
  /**
   * Enrolment of a patient in a longitudinal programme (ANC, TB, HIV, nutrition, EPI) and the dated
   * transitions of its workflows. A FORM alone cannot represent this: a form is what you fill in,
   * not the pathway a patient is on — who is enrolled, in which state, since when.
   */
  | 'ProgramEnrollment'
  | 'ProgramStateTransition'
  /**
   * A clinical term a clinician typed in free text because the signed pack has no code for it —
   * clinical, synced. The pack only lets CONTROLLED values cross the research boundary, so the
   * export drops the free text; without this kind the fact would be lost to analysis with no
   * trace. It keeps the term in a queue until a terminologist assigns it a code or dismisses it.
   */
  | 'UncodedTerm'
  | 'ContactAttempt'
  /**
   * A window during which a practitioner is NOT bookable — leave, on-call, training.
   * Scheduling, synced, MUTABLE (per-field LWW, NOT append-only): a leave can be shortened or
   * cancelled. It replicates like the `Appointment` it constrains, so the hard booking refusal it
   * drives holds on every workstation that has seen it.
   */
  | 'PractitionerUnavailability'
  /**
   * What a visit is for, as the facility offers it: duration, who may book it, which clinicians take
   * it. Configuration, synced, mutable under per-field LWW, archived rather than deleted.
   */
  | 'VisitMotive'
  /**
   * A clinician's weekly hours and online-booking settings. One per clinician, its id
   * derived from theirs. Configuration, synced, mutable under per-field LWW.
   */
  | 'PractitionerAgenda'
  /**
   * Medication lines a prescriber keeps under a name to start a prescription from. No
   * patient, never issued. Synced, mutable under per-field LWW, archived rather than deleted.
   */
  | 'PrescriptionTemplate'
  /**
   * A patient waiting for an appointment slot — the waiting list behind
   * rescheduling-on-cancellation. Scheduling, synced, MUTABLE (per-field LWW: `status` flips to
   * `booked` when an appointment satisfies it), NOT append-only.
   */
  | 'WaitlistEntry'
  /**
   * Daily cash closing for one workstation — the cashier's count against the payment
   * journal for that station's day. Append-only: one row per series + day; a wrong count is a
   * new operational question, not an edit of the closed day.
   */
  | 'CashClosing'

/** Serialized entity as sent/received (canonical JSON payload). */
export interface EntityPayload {
  id: string
  kind: EntityKind
  siteId: string
  version: number
  updatedAtHlc: string
  deletedAt: string | null
  del?: 0 | 1
  fieldMeta?: Record<string, { hlc: string; deviceId: string }>
  [key: string]: unknown
}

/** Single change — mirror of ChangeLogEntry without local fields (seq, syncState). */
export interface WireChange {
  changeId: string
  entityType: EntityKind
  entityId: string
  category: FlowCategory
  op: WriteOp
  version: number
  baseVersion: number | null
  hlc: string
  deviceId: string
  siteId: string
  authorId: string
  wallClock: string
  changedFields: string[]
  patch: Record<string, unknown>
}

export interface PushChangesRequest {
  siteId: string
  deviceId: string
  changes: WireChange[]
}

export type ApplyOutcome = 'applied' | 'skipped' | 'duplicate' | 'review'

/** Why a change was a no-op: already superseded, or already gone. Never an error. */
export type SkipReason = 'hlc_stale' | 'already_absent'

/** Every reason `applyChange` can attach to a non-applied outcome. */
export type ApplyReason = SkipReason | ReviewReason

/**
 * What a push answers for one change: a verdict the server recorded, or `deferred` — nothing
 * recorded. A deferred change updates a record the server does not hold yet: after a restore, a
 * colleague's creation can come back after an edit of it (ADR 0020). The workstation keeps it and
 * sends it again later. A workstation that predates `deferred` does the same with any outcome it
 * does not know.
 */
export type PushOutcome = ApplyOutcome | 'deferred'

export interface ChangeResult {
  changeId: string
  outcome: PushOutcome
  reason?: ApplyReason
}

/**
 * The identity fields answer for the facility and the pushing workstation once this batch is in
 * (ADR 0020). Absent from a server that predates them.
 */
export interface PushChangesResponse extends Partial<ServerIdentity> {
  acked: string[]
  results: ChangeResult[]
  serverTime: string
  /**
   * How many attachment object-store deletes failed after the batch committed (best-effort S3).
   * Absent or 0 means none failed. Clients count this toward soft sync failure.
   */
  attachmentPurgeFailed?: number
}

export interface EnrollRequest {
  siteId: string
  siteName: string
  codePrefix: string
  deviceId: string
  deviceLabel?: string
}

/**
 * `Partial<ServerIdentity>` on both responses below, and deliberately not required.
 *
 * The workstation must survive talking to a server too old to report an identity — that is the
 * `unverifiable` verdict, the one concession to availability in `serverIdentity.ts`. Making the
 * fields required here would turn a deployment window into a type error rather than the visible
 * degraded state it should be. The current server always sends them, and a server test asserts it;
 * the optionality describes what a CLIENT may receive, not what a server may omit.
 */
export interface EnrollResponse extends Partial<ServerIdentity> {
  token: string
  siteId: string
  deviceId: string
  enrolledAt: string
}

export interface SyncStatusResponse extends Partial<ServerIdentity> {
  siteId: string
  entityCounts: Record<string, number>
  /** Number of server-side rejected changes awaiting human review (sync_review table). */
  reviewCount: number
  lastSyncAt: string | null
  serverTime: string
}

/**
 * One entity erased at a data subject's request, as the erasure feed reports it. Ids and
 * kinds only — the feed is the order to destroy, never the data. `entityType` stays a string: the
 * feed names every erased row, including a kind this build no longer replicates, and the
 * workstation counts those rather than dropping them.
 */
export interface PurgeFeedEntry {
  seq: number
  entityType: string
  entityId: string
}

/**
 * One page of the erasure feed — `GET /sync/purges` (workstation) and `GET /data/purges`
 * (warehouse) serve this same body. `nextSince` is present only when the page was full: keep
 * pulling while it is. The cursor is `entity_purges.seq`, an integer that only grows.
 */
export interface PurgeFeedPage {
  purges: PurgeFeedEntry[]
  nextSince?: number
  serverTime: string
}

/**
 * Cheap "what changed?" probe the client hits ONCE per cycle before pulling anything.
 *
 * Without it, a no-op sync costs one `GET /entities/:type` per syncable kind — ~27 serial round
 * trips, a 30-60 s stall at 1-2 s RTT on a weak link with years of data, repeated every interval.
 * This lets a workstation ask for the site's highest `updated_at_hlc` PER TYPE in a
 * single request and then pull only the kinds whose max is strictly beyond its own pull cursor —
 * the exact condition under which `GET /entities/:type` would return anything, so skipping the
 * rest cannot miss data (see {@link maxHlcByType}).
 *
 * The map is ROLE-FILTERED with the same `canReadEntity` gate as `/entities/:type`
 * (the role with its `UserPolicy` exceptions): a kind absent from it is one this role may not read OR
 * one with no rows — either way there is nothing to pull, and the client never issues a request
 * that would 403. A client talking to a server too old to serve this route falls back to pulling
 * every type (its previous behaviour), so the optimisation is best-effort and never a correctness
 * dependency.
 */
export interface SyncSummaryResponse {
  /**
   * Max `updated_at_hlc` per readable entity type that has at least one row. Absent kind ⇒ no rows
   * (or not readable by this role). The client pulls a kind iff this value is strictly newer than
   * its local cursor (`hlcNewer`, i.e. plain string `>` on the fixed-width HLC grammar — the SAME
   * comparison the server's `WHERE updated_at_hlc > $cursor` uses, so the two can never disagree).
   */
  maxHlcByType: Partial<Record<EntityKind, string>>
  /**
   * The last change number (`change_seq`) per readable entity type. The client pulls a kind iff it
   * differs from its own cursor: lower means the server went back in time, so start again from 0.
   * Absent from a server older than ADR 0006; the client then compares `maxHlcByType`.
   */
  maxSeqByType?: Partial<Record<EntityKind, number>>
  /**
   * Max `entity_purges.seq` for the site (0 when nothing was ever erased). The client skips the
   * erasure-feed pull when this is `<=` its purge cursor — the same strict-cursor logic as the
   * entity types, applied to the numeric feed cursor.
   */
  maxPurgeSeq: number
  serverTime: string
}

/**
 * Why the server refused to apply a change and parked it in `sync_review`.
 *
 * Two families, and the distinction drives {@link isRetryableReviewReason}:
 * - *Ordering races* — the change is valid but arrived before a prerequisite it depends on.
 *   These heal on their own once the missing entity syncs, so retrying can succeed.
 * - *Terminal rejections* — the change is malformed, or a rule refuses it by design.
 *   `applyChange` is deterministic, so a retry re-derives the identical verdict. Forever.
 */
export type ReviewReason =
  /** `update` for an entity the server has never seen — its `create` has not synced yet. */
  | 'update_without_base'
  /** Author `User` not on the server yet — that device has not pushed its bootstrap. */
  | 'unknown_author'
  /** `authorId` is not a UUID v4 — the change is malformed, no retry can fix it. */
  | 'invalid_author'
  /** In-place edit of append-only clinical data — refused by design (see `isDestructiveClinicalUpdate`). */
  | 'clinical_inplace_update'
  /**
   * The signed-in role may not WRITE this entity type (server-side RBAC). Terminal: a
   * retry re-derives the same verdict. Defence in depth — the client already gates these writes, so
   * a change landing here means the client was bypassed (bug or tampering).
   */
  | 'forbidden_role'
  /**
   * The role MAY write this entity type, but the change's patch mutates a PRIVILEGED field it is not
   * authorized to set — a separation-of-duties act (signing a radiology report, co-signing a report,
   * reversing a payment). See {@link PRIVILEGED_FIELD_RULES}. Terminal, exactly like
   * `forbidden_role`: `applyChange` is deterministic and the field authorization is not a race.
   * Distinct from `forbidden_role` so the operator sees the true cause — the role can write
   * ImagingOrders, it just may not SIGN them. Defence in depth: the browser gates these
   * (repo/imaging.ts), so a change landing here means the client was bypassed (a crafted LWW delta).
   */
  | 'forbidden_field'
  /**
   * The entity kind is not replicated at all — see {@link SYNCABLE_ENTITY_KINDS}. Terminal.
   *
   * The server enforces this itself rather than trusting the browser (`selectPendingChanges`,
   * `pullAll`) to honour it: a boundary the server does not enforce is a comment, not a boundary.
   * Checked BEFORE the role gate: "this kind never replicates" is the more fundamental refusal, and
   * it must not depend on who is asking.
   */
  | 'not_replicated'
  /**
   * The entity was ERASED at the data subject's request (`purged_at` is set), and this change would
   * write PHI back into it. Terminal — never applied.
   *
   * The offline-first design makes this the normal case, not an exotic one: a workstation that was
   * offline during the erasure knows nothing about it, and pushes on return an edit made before it.
   * Accepting that edit would leave `purged_at` set while the row holds live data again, and the
   * retention sweep — which only looks at rows where it is NULL — would never revisit it: the
   * subject's data would come back permanently, with no sweep able to see it.
   *
   * Parked rather than dropped: the change is a legitimate act by a clinician who could not have
   * known, and an operator must be able to see that it happened.
   */
  | 'subject_erased'
  /**
   * The change carries a serialized HLC the server refuses to adopt — either MALFORMED (not the
   * fixed-width `millis(15):counter(5):deviceId` grammar, which would break lexicographic order and
   * let it win every LWW race) or implausibly far in the FUTURE (a workstation whose RTC restarted
   * on a wrong date after a power cut). Terminal: the stamp is a property of the change and a retry
   * re-derives the same verdict. Parked, not applied and not 400 — so one poisoned change never
   * fails the batch travelling with it, and its clock never reaches storage where every legitimate
   * HLC sorts below it forever (uncorrectable data, frozen pull cursors). See {@link isAdoptableRemoteHlc}.
   */
  | 'implausible_hlc'
  /**
   * The entity's owning module is not enabled for this site (profile defaults + `moduleFlags`).
   * Terminal on a single push, but **retryable** on requeue: an admin enabling the module is an
   * intentional act that should let a previously parked change through (unlike `forbidden_role`,
   * where a demotion must stay refused). See {@link ENTITY_KIND_MODULE}.
   */
  | 'module_disabled'
  /**
   * The patch is coherent as an ENVELOPE but not as CONTENT: a field inside it breaks a declared
   * structural invariant of its entity kind — an empty posology on a medication line, a `lines` that
   * is not an array, a negative dispensed quantity, a `status` outside its closed vocabulary, or a
   * `kind` discriminant contradicting the change's own `entityType`. See
   * {@link payloadInvariantViolation}.
   *
   * Terminal, and deliberately so: the defect is a property of the bytes pushed, and a retry
   * re-derives the same verdict. Parked rather than 400 — one malformed change must not fail the
   * well-formed changes travelling with it, exactly like `not_replicated` and `implausible_hlc`.
   *
   * Defence in depth: the workstation builds these payloads, so a change landing here means the
   * client was bypassed or is buggy — a directly-called `/sync/push` could otherwise store a record
   * that reads as a prescription and is not one.
   *
   * ⛔ This reason NEVER means "clinically unsafe". Interaction, allergy and dose-bound findings are
   * advisory and overridable by a prescriber; the server does not adjudicate them (§7 — see the
   * header of `payloadInvariants.ts`).
   */
  | 'invalid_payload'
  /** Unsupported `op` — a contract violation, not a race. */
  | `unknown_op:${string}`

/**
 * Every literal `ReviewReason`, as data.
 *
 * A `Record` over the union rather than an array, so adding a reason above without listing it here
 * FAILS TO COMPILE. That matters because a `ReviewReason` is shown to a human deciding what to do
 * about a refused change, and the French wording lives in `@kenelafia/i18n` — a leaf package that
 * cannot import this contract, so nothing else ties the two together. The web test that checks the
 * wording iterated a hand-written list and had already drifted: `forbidden_role` was never added to
 * it, so nothing verified its sentence. Its wording happened to be written; the next one might not
 * be. Iterate this instead.
 *
 * `unknown_op:${string}` is absent because it is a template, not a member — callers add a sample.
 */
export const REVIEW_REASON_LITERALS: Record<Exclude<ReviewReason, `unknown_op:${string}`>, true> = {
  update_without_base: true,
  unknown_author: true,
  invalid_author: true,
  clinical_inplace_update: true,
  forbidden_role: true,
  forbidden_field: true,
  not_replicated: true,
  subject_erased: true,
  implausible_hlc: true,
  module_disabled: true,
  invalid_payload: true,
}

/**
 * Reasons a change can be retried for: those caused purely by push ordering, which a later
 * sync may have resolved. Everything else is terminal — see {@link ReviewReason}.
 *
 * Deliberately a closed allow-list: an unrecognised reason is treated as terminal, so a new
 * rejection reason can never become silently retryable by default.
 */
const RETRYABLE_REVIEW_REASONS: ReadonlySet<string> = new Set<ReviewReason>([
  'update_without_base',
  'unknown_author',
  // Module may be enabled after the change was parked — requeue re-reads current flags.
  'module_disabled',
])

/**
 * Whether requeueing a parked change could plausibly change its outcome.
 *
 * SSOT for both sides: the server enforces it on `POST /review/:id/requeue`, the client uses it
 * to decide whether to offer a Retry button. Notably `clinical_inplace_update` is NOT retryable —
 * retry must never become a way to wave through the append-only clinical rule.
 */
export function isRetryableReviewReason(reason: string): boolean {
  return RETRYABLE_REVIEW_REASONS.has(reason)
}

export interface SyncReviewItem {
  changeId: string
  entityType: EntityKind
  entityId: string
  op: WriteOp
  reason: ReviewReason
  deviceLabel: string | null
  createdAt: string
}

export interface SyncReviewListResponse {
  items: SyncReviewItem[]
  serverTime: string
}

export interface SyncReviewDismissResponse {
  dismissed: number
  serverTime: string
}

/**
 * Result of replaying a parked change. The server re-applies it from the payload it already holds,
 * so this is the true post-replay verdict — never a mere "accepted for later".
 */
export interface SyncReviewRequeueResponse {
  /**
   * - `applied` — the change landed; the review entry is gone.
   * - `skipped` — a newer write already superseded it (LWW); the review entry is gone.
   * - `review` — still refused; the entry stays, with `reason` refreshed.
   */
  outcome: Extract<ApplyOutcome, 'applied' | 'skipped' | 'review'>
  /** Present when `outcome` is `review`: why it was refused again. */
  reason?: ReviewReason
  serverTime: string
}

export interface HealthResponse {
  /**
   * Overall liveness for operators/scripts. HTTP status is still the primary signal
   * (200 when DB is up, 503 when down); this field must never say `ok` when `db` is `down`
   * — naive scrapers that only read JSON were misled by a permanent `"status":"ok"`.
   */
  status: 'ok' | 'degraded'
  /**
   * Build identifier — OMITTED on every unauthenticated surface.
   *
   * `/api/v1/health`, `/live` and `/ready` are reachable without a credential, and a build
   * identifier there hands an anonymous caller the one thing they need to map published CVEs onto
   * the deployed binary before trying anything. The rest of this body is already mute by design —
   * `degraded` says "come and look", it does not name the failing component — and the version was
   * the single field breaking that discipline.
   *
   * It is not lost: `/api/v1/platform/system-health` (operator session) and the token-guarded
   * `kenelafia_build_info` metric still carry it, so "which build is running?"
   * stays answerable by anyone entitled to ask. Optional rather than
   * removed, because those authenticated surfaces share this shape.
   */
  version?: string
  db: 'up' | 'down'
}

/**
 * State of one infrastructure component observed by the server, for the operator
 * "System status" view (observability, Level 0).
 * - `up`       — the component answered its probe (fresh backup / disk with headroom included).
 * - `down`     — the component is required/configured but failed its probe. Fail-closed: a backup
 *                whose freshness cannot be proven, or a disk that is nearly full, reads `down`.
 * - `disabled` — the component is intentionally not configured (a solo practice with no
 *                imaging has no object storage; a deployment without the backup sidecar wired in
 *                has no backup heartbeat). Not a fault.
 */
export type ComponentState = 'up' | 'down' | 'disabled'

/**
 * Health of a single named infrastructure component. Never carries patient data — pure
 * infrastructure signals (reachability, backup freshness, disk headroom).
 */
export interface ComponentHealth {
  /** Stable identifier — the browser maps it to a translated label. */
  name: 'database' | 'storage' | 'backup' | 'disk'
  state: ComponentState
  /** Probe round-trip in milliseconds; absent when the component is `disabled`. */
  latencyMs?: number
  /**
   * `backup` only — age of the last COMPLETE backup, in seconds. Absent when no backup has ever
   * completed (state `down`, "never") or when backup monitoring is `disabled`; present lets the
   * browser tell "stale" from "never" and render a relative time.
   */
  ageSeconds?: number
  /** `disk` only — free bytes on the monitored filesystem. Absent when the filesystem is unreadable. */
  freeBytes?: number
  /** `disk` only — total bytes of the monitored filesystem. */
  totalBytes?: number
}

/**
 * Operator-facing "System status" snapshot (observability, Level 0).
 *
 * Aggregates the reachability and health of the server's infrastructure so an admin can see, from
 * inside the product and without shell access, whether the database and object storage are up, the
 * last backup is fresh, and the disk has headroom. Deliberately holds NO patient data and NO
 * per-site figures — it is pure infrastructure health (site counts live on the sync `/status`
 * route instead). The same snapshot backs the Prometheus `/metrics` endpoint (Level 1).
 */
export interface SystemHealthResponse {
  /** `ok` when no required component is `down` (`disabled` is acceptable); else `degraded`. */
  status: 'ok' | 'degraded'
  version: string
  serverTime: string
  components: ComponentHealth[]
  /**
   * Threshold the backup probe uses (seconds). Always present so the System Status screen can
   * show "last backup X ago · alarm after Y" without a second round-trip or a hard-coded UI guess.
   * Independent of whether backup monitoring is configured (`disabled` still carries the default).
   */
  backupMaxAgeSeconds: number
}

/**
 * Entity kinds replicated to the server. Excludes local credentials (`User.passwordHash`) and
 * debug. Financial and inventory journals replicate: `Payment` / `StockMovement` are
 * append-only facts; `Tariff` is a LWW catalogue; `Invoice` is issued-then-voided with frozen
 * lines and absorbing void; `StockItem.quantityOnHand` is a **local derived total** stripped from
 * the wire — the movement journal is the SSOT, never LWW of a counter.
 *
 * `Consent` is APPEND-ONLY and IMMUTABLE: a decision is never edited, a new record supersedes it.
 * LWW has nothing to destroy, and chain-head resolution is deterministic and clock-independent
 * (`domain/consent.ts`), so concurrent devices converge on the same answer.
 */
export const SYNCABLE_ENTITY_KINDS: readonly EntityKind[] = [
  'Patient',
  'Pregnancy',
  'Encounter',
  'Observation',
  'FormDefinition',
  'FormResponse',
  'Appointment',
  'ImagingOrder',
  'Prescription',
  'AllergyIntolerance',
  /**
   * Consent: LEGAL LOCK on secondary use (must satisfy the facility's local law before real
   * patients). Kept single-workstation, it would be invisible from another workstation: consent
   * collected at reception would not exist for an export launched elsewhere, silently excluding the
   * patient — correct error semantics (exclude rather than disclose) but invisible data loss, and
   * consent would never reach the server backups.
   */
  'Consent',
  /** Caregiver profile (name, role) — PIN stays local to the workstation. */
  'User',
  /** Permission overrides (RBAC) — syncable. */
  'UserPolicy',
  /** Signed consultation report — multi-workstation convergence of clinical documents. */
  'ClinicalReport',
  /** Templated medical certificate — multi-workstation convergence of issued documents. */
  'MedicalCertificate',
  /**
   * Programme enrolment and its state transitions. Synced for the same reason `Encounter` is: a
   * patient enrolled at reception and moved to high-risk in the consulting room must be the same
   * patient on both workstations, or the follow-up list is wrong on one of them.
   */
  'ProgramEnrollment',
  'ProgramStateTransition',
  /** Attachment metadata — bytes via object storage S3 (v2). */
  'Attachment',
  /** Performed clinical act — the chart must show it from any workstation of the facility. */
  'Procedure',
  /** Administered vaccine dose — the immunisation record must follow the child across workstations. */
  'Immunization',
  /** External treatment — every prescriber of the facility must see what the patient already takes. */
  'MedicationStatement',
  /** Delivery record — the maternity ward and the postnatal clinic are rarely the same workstation. */
  'Delivery',
  /** Curated problem — the chronic-disease follow-up must be the same from every workstation. */
  'Condition',
  /**
   * Uncoded term: synced so a terminologist processing the queue from ANY workstation sees every
   * uncoded term the facility produced, and so the capture reaches the server backups. Mutable
   * (its `state`/`assignedCode` move under per-field LWW, like `Condition` — NOT append-only):
   * a terminologist's decision converges the same way a clinician's status change does.
   */
  'UncodedTerm',
  // Recall contact-attempt history — replicated so a peer workstation does not call the same patient
  // twice. Purely local traceability; the app never SENDS the reminder (needs a server).
  'ContactAttempt',
  // Practitioner unavailability window — replicated so the hard booking refusal it drives
  // holds on every workstation that has seen the leave, exactly like the Appointment it constrains.
  // Mutable (shorten/cancel a leave) under per-field LWW, so NOT in APPEND_ONLY_ENTITY_KINDS.
  'PractitionerUnavailability',
  // Visit motives and clinicians' agendas — every desk offers the same motives and the
  // same hours, and the server reads them to answer the public page.
  'VisitMotive',
  'PractitionerAgenda',
  // Prescription templates: a shared one reaches every prescriber's station.
  'PrescriptionTemplate',
  // Waiting-list entry — replicated so a freed slot is proposed from any workstation and two
  // stations do not both promise it. Mutable (status flips to booked), NOT append-only.
  'WaitlistEntry',
  /**
   * Site tariff catalogue — every cash desk of the facility must offer the same prices.
   * Mutable (edit/retire) under per-field LWW.
   */
  'Tariff',
  /**
   * Issued invoice — create freezes lines; the only mutation is void, which ABSORBS.
   * Settlement is not a field: it derives from the payment journal.
   */
  'Invoice',
  /**
   * Cash-register movement — append-only accounting fact. A correction is a reversal row, never
   * an edit. Distinct ids converge; LWW is never asked to merge two totals.
   */
  'Payment',
  /**
   * Daily cash closing — append-only fact per workstation series and calendar day.
   * Replicated so every desk can see that a station's day is closed, and so the closed counts
   * survive a workstation loss.
   */
  'CashClosing',
  /**
   * Pharmacy catalogue row. `quantityOnHand` does NOT travel (local derived total); label / unit /
   * threshold / lot identity do, under per-field LWW.
   */
  'StockItem',
  /**
   * Stock movement journal — append-only. The convergent type for on-hand quantity: sum of
   * `delta`, never LWW of a stored counter.
   */
  'StockMovement',
] as const

/**
 * Takes a `string` and NARROWS: callers routinely hold an unvalidated kind off the wire, and the
 * previous `(kind: EntityKind) => boolean` forced them to cast BEFORE the check — which is exactly
 * the moment the check exists to protect. Every member of `SYNCABLE_ENTITY_KINDS` is an
 * `EntityKind`, so returning true genuinely proves it.
 */
export function isSyncableEntityKind(kind: string): kind is EntityKind {
  return (SYNCABLE_ENTITY_KINDS as readonly string[]).includes(kind)
}

/**
 * APPEND-ONLY entities: an immutable fact, corrected by creating a successor, never by editing.
 *
 * SSOT shared client ↔ server, rather than each side approximating it independently: the server
 * cannot infer this from `category === 'clinical'` alone, since a plain `update` to an append-only
 * kind must go to review, not merge in place.
 *
 * `Observation`, `Consent`, `ProgramStateTransition`, `ContactAttempt`, `Payment`, `CashClosing` and
 * `StockMovement` are the replicated append-only kinds. `Payment` and `StockMovement` are
 * in `SYNCABLE_ENTITY_KINDS`: both are append-only on the repository, and now that the counter
 * (`quantityOnHand`) and the invoice deed have their own merge rules, omitting them here would make
 * the constant lie.
 */
export const APPEND_ONLY_ENTITY_KINDS: readonly EntityKind[] = [
  'Observation',
  'Consent',
  /**
   * A state transition is a dated FACT ("she entered high-risk on the 12th"), not a mutable row.
   *
   * This is why a state carries no `endDate`: a state ends where the next transition of the same
   * workflow begins, so closing a state writes NOTHING to the previous row. Under per-field LWW that distinction is not cosmetic — two
   * workstations closing the same state would each write `endDate`, LWW would keep one, and the
   * interval would shift with no conflict ever reported. Deriving the end makes "one open state per
   * workflow, no overlap" true by construction instead of true by validation.
   */
  'ProgramStateTransition',
  'StockMovement',
  'Payment',
  // Daily cash closing: one immutable row per station series + day — never edited.
  'CashClosing',
  // Contact-attempt history: each attempt is an immutable dated row with its own id, like an
  // Observation — a new attempt is a NEW row, never an edit. Unlike a counter, distinct rows converge
  // fine under LWW, so it stays in SYNCABLE too (a peer station must see the attempt to skip the line).
  'ContactAttempt',
] as const

export function isAppendOnlyEntityKind(kind: EntityKind): boolean {
  return (APPEND_ONLY_ENTITY_KINDS as readonly string[]).includes(kind)
}
