import type { EntityKind } from './types.js'
import { disambiguateUsername } from './username.js'

/**
 * Role-based access control (RBAC) — SINGLE SOURCE shared client ↔ server.
 *
 * The browser checks these permissions to shape its screens; the server checks them again on every
 * route and every synced change, because its API is directly callable and a browser check is not a
 * control. Both import this one file, so the two cannot diverge.
 *
 * Every role in the table is one a practice may assign ({@link CONSULTATION_ROLES},
 * {@link PRACTICE_SERVICE_ROLES}): there is no role kept only so a stored row resolves.
 * Extending the taxonomy is a DATA change in `ROLE_PERMISSIONS` plus one of those lists, without
 * touching the guards (`can`/`assertPermission`).
 */

export type Role =
  | 'ItAdmin'
  | 'Physician'
  | 'Nurse'
  | 'Midwife'
  | 'MedicalSecretary'
  | 'Cashier'
  // ETL service identity for the facility's data warehouse: may drive the extraction
  // API, holds NO interactive clinical permission. Bound to a headless enrolled device. A
  // practice may create one ({@link PRACTICE_SERVICE_ROLES}).
  | 'DataEngineer'
  /**
   * Technical support / ops: clinical payloads and sync diagnostics WITHOUT identifying attributes
   * (privacy-by-design identity vault). Must never hold `patient:read`.
   */
  | 'TechnicalSupport'

export interface PermissionContext {
  role: Role
  permissionOverrides?: Partial<PermissionOverrides> | null
}

export type Permission =
  | 'patient:read'
  | 'patient:write'
  | 'patient:merge'
  | 'patient:delete'
  | 'clinical:read'
  /**
   * Open visits marked `Encounter.sensitive` (HIV, mental health, GBV).
   * Distinct from `clinical:read` so a pharmacist or technical-support account can read
   * the clinical surface without every sensitive visit. Break-glass eligible like `clinical:read`.
   */
  | 'clinical:read:sensitive'
  | 'clinical:write'
  | 'appointment:write'
  /**
   * Shape the agenda: the facility's visit motives, the clinicians' weekly hours, who may
   * book whom online. Held by who runs the agenda — the administrator, the clinicians who receive,
   * the desk — not by the till.
   */
  | 'agenda:configure'
  // Imaging: request an exam and attach clinical photos.
  | 'imaging:write'
  // Sign a structured radiology report (interpretation). Senior/physician act — same band as
  // `report:cosign`: ordering (`imaging:write`) and interpreting are separated.
  | 'imaging:report'
  // Pharmacy / stock (step 6): manage items, stock in/out, dispensing.
  | 'pharmacy:write'
  // Prescription / e-prescribing: create/renew/cancel a prescription. ⛔ §7 STOP POINT: which role
  // may prescribe is a clinical/legal decision to validate; kept in MEDICAL_STAFF (like pharmacy).
  | 'prescription:write'
  // Billing & cashier (step 2.3). `read`: view invoices/receipts (module visibility).
  // `manage`: issue an invoice, collect payment — cashier action at the point of care.
  // `reverse`: reverse (contre-pass) a collection — administrator only; not conferred by
  // `manage`, or a cashier could undo the till they just filled.
  | 'billing:read'
  | 'billing:manage'
  | 'billing:reverse'
  /**
   * Set the facility's price list — add, reprice or retire a tariff. Held by who answers
   * for the facility's prices (administrator, physician), not by the till: `billing:manage` collects
   * at the prices set, and a cashier who could also set them could reprice the act they are about to
   * bill.
   */
  | 'billing:tariffs'
  // Signed clinical reports (comptes-rendus). `write`: author a draft, finalize (sign),
  // amend. `cosign`: senior co-signature of another practitioner's finalized report.
  | 'report:write'
  | 'report:cosign'
  // Medical certificates. `write`: author a draft and issue (sign + number).
  | 'certificate:write'
  // Application administration (accounts, roles, diagnostics) — reserved.
  | 'admin:users'
  | 'admin:access'
  | 'admin:sync'
  | 'settings:write'
  | 'user:manage'
  /**
   * Deposit the facility's verification documents — a practice authorisation, a professional
   * registration — on the verification desk, and list or withdraw a pending one. Held by
   * whoever may answer for the facility: its administrator and its senior clinicians. A permission
   * rather than the role list the routes once spelled out, so the RBAC table is the one
   * place that says who may.
   */
  | 'verification:deposit'
  // In-APP export of data a human is already looking at: the workstation backup file, a patient's
  // FHIR chart. Break-glass eligible, policy-overridable, held by senior clinical + governance roles.
  | 'data:export'
  // Restore a backup into the live database (functional-admin act; ItAdmin only by default).
  | 'data:import'
  /**
   * The IDENTIFIED bulk warehouse feed (`/api/v1/data`) — and nothing else.
   *
   * Deliberately NOT `data:export`. Those two acts look alike and are not: `data:export` is a human
   * exporting the record in front of them, and every senior clinical/governance role holds it, so
   * gating the feed on it silently handed the whole facility's identified corpus to four roles and
   * made 's own promise ("a leaked ETL credential opens nothing but the feed it exists for")
   * false in BOTH directions — a `DataEngineer` holding `data:export` also reached the workstation
   * backup export. One machine surface, one permission, one role.
   *
   * Never break-glass eligible (a headless feed has no emergency), never policy-grantable
   * (see OVERRIDE_UNGRANTABLE): reaching it must mean holding the role.
   */
  | 'warehouse:read'
  /**
   * Read-only FHIR R4 on `/api/v1/fhir/R4`: any patient by id and the facility-wide
   * `$export`, behind a person session — a person at a keyboard, not a pipeline. The server-side
   * twin of `data:export`, held by exactly the roles that hold it: FHIR hands out whole
   * charts without the per-kind filter of `canReadEntity`, so it is a governance act, never a
   * clinical one and never the warehouse identity's.
   */
  | 'fhir:read'
  | 'access-log:read'
  // Data/Research module: view research aggregates (consent counters, cohorts).
  // Data governance ⇒ the facility administrator.
  | 'research:read'
  // Export a pseudonymized cohort (file): sensitive and traceable action, break-glass eligible.
  | 'research:export'
  // OMOP export with real dates (re-identifiable dataset): outside break-glass, never granted by default.
  | 'research:export-real-dates'
  // Re-identify a pseudonym (find the patient again): the most sensitive — justification + audit mandatory.
  | 'research:reidentify'

export interface PermissionOverrides {
  grant: readonly Permission[]
  revoke: readonly Permission[]
}

/**
 * Clinical staff: the record, the visit, the agenda.
 * The doctor also holds the cash desk because a consultation cabinet often has no separate cashier.
 */
const CLINICAL_BASE: readonly Permission[] = [
  'patient:read',
  'patient:write',
  'clinical:read',
  // Authoring clinicians see sensitive visits; pharmacy / support do not by default.
  'clinical:read:sensitive',
  'clinical:write',
  'appointment:write',
]

const MEDICAL_STAFF: readonly Permission[] = [
  ...CLINICAL_BASE,
  // Requesting an imaging exam + attaching clinical photos is a clinical-staff act.
  'imaging:write',
  'pharmacy:write',
  'prescription:write',
  'billing:read',
  // Authoring/finalizing a signed consultation report is a clinical-staff act (like prescribing).
  'report:write',
  // Issuing a medical certificate is the same band of clinical staff act.
  'certificate:write',
]

const CASHIER: readonly Permission[] = ['patient:read', 'billing:read', 'billing:manage']

export const ROLE_PERMISSIONS: Record<Role, readonly Permission[]> = {
  // Facility administrator: settings, accounts, devices, sync, restore, governance. Clinical breadth
  // stays so a solo owner can work from this one account.
  ItAdmin: [
    ...MEDICAL_STAFF,
    'billing:manage',
    'billing:tariffs',
    // Cash reversal is an administrator act — not the till's.
    'billing:reverse',
    // Senior co-signature of another practitioner's report (validation act).
    'report:cosign',
    // Signing a radiology report — same senior band as report co-signature.
    'imaging:report',
    'patient:merge',
    'patient:delete',
    'settings:write',
    'agenda:configure',
    'verification:deposit',
    'user:manage',
    'admin:users',
    'admin:access',
    'admin:sync',
    'data:export',
    'fhir:read',
    'access-log:read',
    'research:read',
    'research:export',
    'research:reidentify',
    // Restoring a backup is here and nowhere else by default.
    'data:import',
  ],
  Physician: [
    ...MEDICAL_STAFF,
    'billing:manage',
    'billing:tariffs',
    'report:cosign',
    'imaging:report',
    'agenda:configure',
    // A physician answers for the licence a cabinet practises under.
    'verification:deposit',
  ],
  Nurse: [...MEDICAL_STAFF],
  // A midwife may lead a maternity practice and answer for its authorisation.
  Midwife: [...MEDICAL_STAFF, 'verification:deposit', 'agenda:configure'],
  MedicalSecretary: [
    'patient:read',
    'patient:write',
    'appointment:write',
    'agenda:configure',
    'billing:read',
    'billing:manage',
    // Front desk of a consultation cabinet: identity, agenda, till. Not accounts, not settings.
  ],
  Cashier: CASHIER,
  // `warehouse:read` ONLY: the warehouse
  // feed under identified rules — every page audited, the OMOP export included. No screen
  // permission, no clinical read/write, no research surface, NOT `data:export` (which would also
  // open the workstation backup export) and NOT `fhir:read` (whole charts outside the feed's
  // journal): a leaked ETL credential must open nothing but the feed it exists for.
  DataEngineer: ['warehouse:read'],
  // Clinical stub + journal + sync — never identity (no patient:read / patient:write).
  TechnicalSupport: ['clinical:read', 'admin:sync', 'access-log:read'],
}

export function permissionsFor(role: Role): readonly Permission[] {
  // `Object.hasOwn`, not `?? []`: at runtime `role` is often a string read back from a free DB
  // column, and an inherited key ('constructor', '__proto__') indexes to a truthy non-array —
  // `can()` would then throw instead of refusing. Own-key or nothing, fail-closed.
  return Object.hasOwn(ROLE_PERMISSIONS, role) ? ROLE_PERMISSIONS[role] : []
}

/**
 * Permissions a per-user override may NEVER GRANT — they come ONLY from the base ROLE.
 *
 * Separation of duties: re-identifying a patient and exporting
 * identifiable/research data are governance acts, and these actions run entirely in the browser with
 * no server re-check. `UserPolicy` overrides sync between devices and can be edited locally, so
 * honouring a grant of these would let a user who ALREADY holds the clinical data self-authorise them
 * — defeating who-may-re-identify/export. An admin who wants a user to hold these assigns a role that
 * carries them, not an exception. `revoke` still applies (reducing access is always safe), and
 * break-glass is unaffected (a separate emergency path, see {@link assertBreakGlassEligible}).
 */
export const OVERRIDE_UNGRANTABLE: ReadonlySet<Permission> = new Set<Permission>([
  'research:reidentify',
  'research:export',
  'research:export-real-dates',
  // Same rule, machine surfaces: the identified warehouse feed is reached by
  // HOLDING the DataEngineer role, and the FHIR API by holding a governance role, never by an
  // exception added to a clinical account. The server resolves the role live from
  // `facility_users`, so a granted override would not open either today — listing them here keeps
  // the intent enforced if a future path ever consults effective permissions.
  'warehouse:read',
  'fhir:read',
  // Cash reversal: separation of duties on the till. The server already parks a
  // forged `direction: 'reversal'` without the base role (`PRIVILEGED_FIELD_RULES`), and the admin
  // UI never offers this permission — listing it here closes the browser path too: a crafted
  // UserPolicy grant must not make `sessionCan(…, 'billing:reverse')` true for a Cashier.
  'billing:reverse',
])

export function effectivePermissionsFor(
  role: Role,
  overrides?: Partial<PermissionOverrides> | null,
): readonly Permission[] {
  const base = new Set(permissionsFor(role))
  // A grant of a role-only permission is ignored — it can never be conferred by an override.
  for (const p of overrides?.grant ?? []) if (!OVERRIDE_UNGRANTABLE.has(p)) base.add(p)
  for (const p of overrides?.revoke ?? []) base.delete(p)
  return [...base]
}

export function canWithOverrides(
  role: Role,
  overrides: Partial<PermissionOverrides> | null | undefined,
  permission: Permission,
): boolean {
  return effectivePermissionsFor(role, overrides).includes(permission)
}

export function can(role: Role, permission: Permission): boolean {
  return permissionsFor(role).includes(permission)
}

/**
 * BREAK-GLASS ELIGIBLE permissions (§4.1/§7.2): a role that does not hold them may still perform
 * the action IN EMERGENCY, with traced justification and review by an administrator.
 * Other permissions (administration: `settings:write`, `user:manage`) remain HARD refusals.
 *
 * `clinical:read` is eligible: the canonical night-guard scenario — a staff member without
 * `clinical:read` who must open a chart in an emergency — is a legitimate break-glass, not a hard
 * refusal. Denying emergency READ access to the record is itself a patient-safety failure; the safe
 * design is a traced, reviewed override, exactly as for `data:export`. `clinical:write`
 * is DELIBERATELY absent: emergency access is to SEE the record, never to alter it under a role that
 * cannot; altering it requires a traced role change, so unauthorised writes stay a hard refusal. See
 * `docs/runbooks/break-glass.md` for the operational trigger / justification / review process.
 */
export const BREAK_GLASS_ELIGIBLE: ReadonlySet<Permission> = new Set<Permission>([
  'patient:merge',
  'data:export',
  'research:export',
  'clinical:read',
  'clinical:read:sensitive',
])

export function isBreakGlassEligible(permission: Permission): boolean {
  return BREAK_GLASS_ELIGIBLE.has(permission)
}

/**
 * Guard to pass BEFORE opening break-glass access. Every break-glass path must call this rather
 * than check {@link BREAK_GLASS_ELIGIBLE} itself, or a future screen could open a hard refusal
 * (`settings:write`, `user:manage`) under the emergency path.
 */
export function assertBreakGlassEligible(permission: Permission, role: Role): void {
  if (!isBreakGlassEligible(permission)) throw new ForbiddenError(permission, role)
}

export class ForbiddenError extends Error {
  readonly code = 'FORBIDDEN'
  constructor(
    readonly permission: Permission,
    readonly role: Role,
  ) {
    super(`Action not authorized for role « ${role} » (permission: ${permission}).`)
    this.name = 'ForbiddenError'
  }
}

export function assertPermission(
  role: Role,
  permission: Permission,
  overrides?: Partial<PermissionOverrides> | null,
): void {
  if (!canWithOverrides(role, overrides, permission)) throw new ForbiddenError(permission, role)
}

/** RBAC guard using role + optional per-user policy overrides. */
export function assertPermissionForContext(ctx: PermissionContext, permission: Permission): void {
  assertPermission(ctx.role, permission, ctx.permissionOverrides)
}

/**
 * SYNC authorization map — which permission governs READ (pull) and WRITE (push) of each entity type,
 * applied SERVER-SIDE (browser control is not a control).
 *
 * `null` = no role guard: either the data is not PHI and is required for operation
 * (profiles `User`, models `FormDefinition`), or authorization is governed elsewhere by dedicated
 * logic (`User`/`UserPolicy` writes: bootstrap + `/users` route).
 *
 * FAIL-CLOSED by construction: `Record<EntityKind, …>` forces an EXPLICIT decision for EACH
 * type. A new entity type does not compile until its permission is declared here — so
 * no data can leak through simple omission.
 */
export const ENTITY_READ_PERMISSION: Record<EntityKind, Permission | null> = {
  Patient: 'patient:read',
  Pregnancy: 'clinical:read',
  Encounter: 'clinical:read',
  Observation: 'clinical:read',
  // `patient:read`: consent is collected at the FRONT DESK, by roles that do not hold
  // `clinical:read` (MedicalSecretary, Cashier).
  Consent: 'patient:read',
  FormDefinition: null, // form template, non-PHI; required for rendering by any clinical role
  FormResponse: 'clinical:read',
  Appointment: 'patient:read',
  ImagingOrder: 'clinical:read',
  Prescription: 'clinical:read',
  AllergyIntolerance: 'clinical:read',
  StockItem: 'pharmacy:write',
  // A DISPENSE movement carries `patientId` (the beneficiary) in its cleartext skeleton, so a
  // StockMovement is NOT uniformly non-PHI. Read is gated at `pharmacy:write` — the same band the
  // local pharmacy screen already uses — now that Stock* is syncable. A null read
  // permission on a syncable patient-bearing kind would fail `nullReadPermIsNonPhi`.
  StockMovement: 'pharmacy:write',
  User: null, // profile (name, role) — required for login/display; password hash stays local
  UserPolicy: null, // RBAC config — required on workstation to compute effective permissions
  DebugRecord: null,
  Tariff: 'billing:read',
  Invoice: 'billing:read',
  Payment: 'billing:read',
  ClinicalReport: 'clinical:read',
  MedicalCertificate: 'clinical:read',
  Attachment: 'clinical:read',
  // A performed act names the patient and what was done to them: PHI, same band as any other
  // clinical record. NOT `billing:read` — the clinical act and its price are separate concerns,
  // which is the whole point of introducing this kind.
  Procedure: 'clinical:read',
  Immunization: 'clinical:read',
  MedicationStatement: 'clinical:read',
  Delivery: 'clinical:read',
  Condition: 'clinical:read',
  // Enrolment and state transitions ARE clinical: "enrolled in ANC, high-risk since the 12th" is a
  // statement about a patient's health, not a scheduling detail. `clinical:read` accordingly — and
  // never `null`, both kinds being syncable and patient-bearing.
  ProgramEnrollment: 'clinical:read',
  ProgramStateTransition: 'clinical:read',
  // An uncoded term carries the clinician's verbatim free text (`typedText`, sealed) — PHI, same band
  // as the observation it was captured from. Never `null`: it IS syncable, so a null read permission
  // would fail `nullReadPermIsNonPhi`, and rightly.
  UncodedTerm: 'clinical:read',
  // The desk is who calls patients about their appointments: an attempt (channel, outcome, the
  // recall key) is gated like the `Appointment` it is about, its free-text note sealed.
  ContactAttempt: 'patient:read',
  // Part of the scheduling surface: gated like the `Appointment` it constrains (`patient:read`), so
  // the same booking roles that pull the calendar also pull the unavailability windows they must
  // honour. Not patient PHI (a staff id + two timestamps; the only free text, `note`, is sealed), but
  // a real permission keeps it off the `nullReadPermIsNonPhi` allow-list and fail-closed.
  PractitionerUnavailability: 'patient:read',
  // Motives and agendas: facility configuration with no patient in it, read by every
  // role that books or receives, and by the server to answer the public page.
  VisitMotive: null,
  PractitionerAgenda: null,
  // Prescription templates: no patient in them, but a prescriber's working material,
  // read in the clinical band like the prescriptions they start.
  PrescriptionTemplate: 'clinical:read',
  // Waiting list: part of the scheduling surface, gated like the `Appointment` it becomes —
  // `patient:read`, so the front desk (MedicalSecretary, no `clinical:read`) can work the queue.
  WaitlistEntry: 'patient:read',
  // Cash closing: same band as Invoice/Payment — anyone who may read the register may
  // see that a workstation's day is closed.
  CashClosing: 'billing:read',
}

export const ENTITY_WRITE_PERMISSION: Record<EntityKind, Permission | null> = {
  Patient: 'patient:write',
  Pregnancy: 'clinical:write',
  Encounter: 'clinical:write',
  Observation: 'clinical:write',
  // Front desk records consent and secondary-reuse opposition (`patient:write`); clinicians hold it too.
  Consent: 'patient:write',
  FormDefinition: 'clinical:write',
  FormResponse: 'clinical:write',
  Appointment: 'appointment:write',
  ImagingOrder: 'imaging:write',
  Prescription: 'prescription:write',
  AllergyIntolerance: 'clinical:write',
  StockItem: 'pharmacy:write',
  StockMovement: 'pharmacy:write',
  // No entity-level gate: a person edits their own profile, and a workstation records the account
  // it signed in with. The one privileged field, `role`, is policed field by field instead — see the
  // `User.role` rule in {@link PRIVILEGED_FIELD_RULES}.
  User: null,
  // RBAC overrides: only an admin (`user:manage`) may PUSH them. Prevents a self-granted policy
  // (a workstation writing its own UserPolicy) from propagating to other workstations.
  UserPolicy: 'user:manage',
  DebugRecord: null,
  Tariff: 'billing:tariffs',
  Invoice: 'billing:manage',
  Payment: 'billing:manage',
  CashClosing: 'billing:manage',
  ClinicalReport: 'report:write',
  MedicalCertificate: 'certificate:write',
  Attachment: 'clinical:write',
  // `clinical:write`, deliberately generic: the acts recorded here span a nurse's dressing, a
  // midwife's delivery and a surgeon's laparotomy. Gating on a narrower permission would have made
  // the highest-volume recorders (nurses, midwives) unable to document what they actually do.
  Procedure: 'clinical:write',
  // Vaccination is overwhelmingly a nurse/midwife act in an EPI session — same band as any other
  // clinical record, never a narrower one that would exclude the people who actually vaccinate.
  Immunization: 'clinical:write',
  MedicationStatement: 'clinical:write',
  // A midwife conducts most deliveries; `clinical:write` is the band that includes them.
  Delivery: 'clinical:write',
  Condition: 'clinical:write',
  ProgramEnrollment: 'clinical:write',
  ProgramStateTransition: 'clinical:write',
  // `clinical:write`, deliberately generic. The CAPTURE is a side effect of writing a diagnosis, and
  // resolving the queue (map/reject) is curation over already-recorded clinical data — both sit in
  // the same band as recording the observation. A narrower "terminology" permission would exist for
  // no role today and would only split one workflow across two gates.
  UncodedTerm: 'clinical:write',
  ContactAttempt: 'appointment:write',
  // Declaring a practitioner's leave/on-call window is a scheduling act — the same band that books
  // and moves appointments (`appointment:write`), not a clinical one.
  PractitionerUnavailability: 'appointment:write',
  VisitMotive: 'agenda:configure',
  PractitionerAgenda: 'agenda:configure',
  PrescriptionTemplate: 'prescription:write',
  // Registering / booking / removing a waiting-list entry is a scheduling act, same band.
  WaitlistEntry: 'appointment:write',
}

export function entityReadPermission(kind: EntityKind): Permission | null {
  return ENTITY_READ_PERMISSION[kind]
}

export function entityWritePermission(kind: EntityKind): Permission | null {
  return ENTITY_WRITE_PERMISSION[kind]
}

/**
 * Can the role READ this entity type via sync?
 *
 * `role` null (no account role: a device with no signed-in user, or a user whose account row is
 * gone) fails every non-null guard — fail-closed: it reads only the kinds whose read permission is
 * `null` in {@link ENTITY_READ_PERMISSION}.
 */
export function canReadEntity(role: string | null, kind: EntityKind): boolean {
  const perm = entityReadPermission(kind)
  if (perm === null) return true
  if (role === null) return false
  // `role` comes from the server database (free column): typed `string`. An unknown role goes through
  // `permissionsFor … ?? []` → no permissions. Fail-closed, never an exception.
  if (can(role as Role, perm)) return true
  // Technical support pulls Patient clinical stubs without identity (`patient:read`).
  if (kind === 'Patient' && can(role as Role, 'clinical:read')) return true
  return false
}

/** Can the role WRITE this entity type via sync? Same fail-closed rule as read. */
export function canWriteEntity(role: string | null, kind: EntityKind): boolean {
  const perm = entityWritePermission(kind)
  if (perm === null) return true
  if (role === null) return false
  return can(role as Role, perm)
}

/**
 * Can the role WRITE this entity type AFTER applying the user's per-user REVOKES?
 *
 * Same fail-closed rule as {@link canWriteEntity}, minus any base-role permission the user has had
 * administratively revoked (a UserPolicy `revoke`). GRANTS are deliberately NOT honored here: on the
 * server write path the base role stays the ceiling, so this only ever REMOVES access, never adds it
 * — no new elevation path. It exists because per-user revokes were enforced only in the browser while
 * `/push` is directly callable, and a control the server does not enforce is not a control.
 * `revoke` carries permission strings straight from a stored UserPolicy; an unknown
 * string simply matches nothing.
 */
export function canWriteEntityWithRevokes(
  role: string | null,
  revoke: readonly string[] | null | undefined,
  kind: EntityKind,
): boolean {
  const perm = entityWritePermission(kind)
  if (perm === null) return true
  if (role === null) return false
  if (revoke?.includes(perm)) return false
  return can(role as Role, perm)
}

/**
 * Can the role READ this entity type AFTER applying the user's per-user REVOKES?
 *
 * Same fail-closed rule and Patient/`clinical:read` stub path as {@link canReadEntity}, minus any
 * base-role permission the user has had administratively revoked. GRANTS are deliberately NOT
 * honored here (base role stays the ceiling), matching {@link canWriteEntityWithRevokes}.
 *
 * Exists because pull (`/sync/entities/:type`, `/summary`, status counters) is directly callable
 * with a device bearer: a control the server does not enforce on read is not a control, and the
 * browser's revoke check alone was theatre.
 */
export function canReadEntityWithRevokes(
  role: string | null,
  revoke: readonly string[] | null | undefined,
  kind: EntityKind,
): boolean {
  const perm = entityReadPermission(kind)
  if (perm === null) return true
  if (role === null) return false
  const revoked = (p: Permission): boolean => Boolean(revoke?.includes(p))
  if (can(role as Role, perm) && !revoked(perm)) return true
  // Technical support Patient stub — only when clinical:read itself is still held.
  if (kind === 'Patient' && can(role as Role, 'clinical:read') && !revoked('clinical:read')) {
    return true
  }
  return false
}

/**
 * Server-side permission check, tolerant of the `string | null` role type (free column,
 * no session). `null` (device without user) and unknown role → refusal. Fail-closed.
 */
export function hasPermission(role: string | null, permission: Permission): boolean {
  if (role === null) return false
  return can(role as Role, permission)
}

/**
 * Is this string one of the known roles?
 *
 * Derived from `ROLE_PERMISSIONS` rather than restating the union, so a role added to the table
 * is recognised here automatically — a second list would drift, and a drifting list on a security
 * boundary fails in the permissive direction.
 */
export function isRole(raw: unknown): raw is Role {
  return typeof raw === 'string' && Object.hasOwn(ROLE_PERMISSIONS, raw)
}

/**
 * Jobs a consultation practice may create or assign.
 * The first account is the facility administrator; clinicians and the front desk follow.
 */
export const CONSULTATION_ROLES: readonly Role[] = [
  'ItAdmin',
  'Physician',
  'Nurse',
  'Midwife',
  'MedicalSecretary',
  'Cashier',
  'TechnicalSupport',
]

/** The job of the first account a platform creates for a facility. */
export const FIRST_ACCOUNT_ROLE: Role = 'ItAdmin'

/**
 * Service accounts a practice may create beside its staff: an identity a machine signs
 * in as, holding no clinical permission. `DataEngineer` is the facility's warehouse pipeline — the
 * only holder of `warehouse:read`, so without it no practice could read its own feed or its OMOP
 * export at all.
 */
export const PRACTICE_SERVICE_ROLES: readonly Role[] = ['DataEngineer']

/**
 * FIELD-level authorization — the SECOND write gate, beyond {@link ENTITY_WRITE_PERMISSION}.
 *
 * Some fields encode a SEPARATION-OF-DUTIES act — signing a radiology report, co-signing a report,
 * reversing a payment — that the entity's plain write permission must NOT confer (ordering an exam,
 * `imaging:write`, is not signing its interpretation, `imaging:report`). The browser already gates
 * these UI-side, but `/sync/push` is directly callable, so this table lets the SERVER re-check a
 * crafted LWW delta on both the push and replay paths. Read against `change.patch`, not
 * `change.changedFields`, because that is what `mergePayloadFieldAware` actually applies.
 *
 * For a policed field that is also a clearKey (`ImagingOrder.status`/`reportSignature`,
 * `ClinicalReport.coSignedBy`…), the client additionally strips clearKeys from any opened envelope
 * before re-sealing, so a value smuggled inside `enc` can neither be displayed nor laundered into
 * the policed row — these rules and that client-side stripping are two halves of one control. A
 * policed field that is SEALED but not a clearKey (`ImagingOrder.reportConclusion`/`reportFindings`)
 * has no such guarantee: a DEK-holding insider can seal forged text into `enc` and it reaches every
 * workstation unchanged. What stands against it there is the workstation recomputing
 * `reportSignature.contentHash` before attesting the report (`verifyImagingReport`); this table does
 * not police anything inside `enc`.
 *
 * `whenValueIn` narrows a rule to the privileged VALUE (`status → 'reported'` is the senior act;
 * any other status move is ordinary `imaging:write`). Without it, a rule fires on the field's mere
 * presence, because that field is only ever written by the privileged act.
 *
 * FAIL-CLOSED: a new sealed separation-of-duties field is unguarded until listed here, enforced by
 * `apply.test.ts` / `rbac.test.ts`.
 */
export interface PrivilegedFieldRule {
  readonly entity: EntityKind
  readonly field: string
  /** Fire only when the patched value is one of these; omitted → fire on the field's mere presence. */
  readonly whenValueIn?: readonly unknown[]
  /**
   * Fire only when the patched value DIFFERS from the value the server already holds for this field
   * (the `current` argument of {@link forbiddenFieldTransition}). For a field every honest write
   * repeats — a workstation recording the account it signed in with names its role — where only a
   * CHANGE is the privileged act. Without a known current value the rule fires on presence:
   * fail-closed, never "nothing to compare with, so allowed".
   */
  readonly whenChanged?: true
  /**
   * What `whenChanged` compares, when it is not the raw value: two values with one meaning are no
   * change. A tombstone's time differs between the workstation that wrote it and the account row
   * that mirrors it, yet both say "deactivated".
   */
  readonly meaning?: (value: unknown) => unknown
  /**
   * The rule does not fire on the actor's own record (`change.entityId` is the actor's id): a person
   * may change it on their own account and on nobody else's. Without a known actor it fires.
   */
  readonly unlessOwnAccount?: true
  /**
   * A change the rule lets through whoever makes it, recognised from the held value, the new one
   * and the record's id: the one move any workstation must be able to replicate.
   */
  readonly exceptWhen?: (held: unknown, next: unknown, entityId: string | undefined) => boolean
  /** Permission the author must additionally hold for this transition. */
  readonly permission: Permission
}

const isTombstoned = (deletedAt: unknown): boolean => deletedAt != null
const lastDay = (accessEndsOn: unknown): unknown => accessEndsOn ?? null
const isDeletedFlag = (del: unknown): boolean => del === 1
/** The rename `reconcileUsernames` writes on a twin record: decided by the login and the id alone. */
const isTwinRename = (held: unknown, next: unknown, entityId: string | undefined): boolean =>
  typeof held === 'string' && entityId !== undefined && next === disambiguateUsername(held, entityId)

export const PRIVILEGED_FIELD_RULES: readonly PrivilegedFieldRule[] = [
  // Radiology report signing: interpreting is separated from ordering (`imaging:write`). Any of
  // the report fields, or the `reported` transition, is the `imaging:report` senior act.
  { entity: 'ImagingOrder', field: 'status', whenValueIn: ['reported'], permission: 'imaging:report' },
  { entity: 'ImagingOrder', field: 'reportSignature', permission: 'imaging:report' },
  { entity: 'ImagingOrder', field: 'reportConclusion', permission: 'imaging:report' },
  { entity: 'ImagingOrder', field: 'reportFindings', permission: 'imaging:report' },
  // Clinical report co-signature: co-signing a finalized report is the senior-review
  // separation-of-duties act (`report:cosign`), never the `report:write` author who wrote it.
  // `coSignedBy` is a clearKey (sealedCleartext.ts) written ONLY by the co-sign act, so it fires on
  // mere presence — a `report:write`-only push that sets it is parked `forbidden_field`. The sealed
  // `coSignature` rides in `enc`; the read path renders it only when `coSignedBy` matches its
  // `signatoryId` (reportSignatureLines), so a forged envelope without the policed marker is not shown.
  { entity: 'ClinicalReport', field: 'coSignedBy', permission: 'report:cosign' },
  // Payment reversal: writing `direction: 'reversal'` is the administrator act
  // (`billing:reverse`), never the cashier's `billing:manage` collection. `direction` is a clearKey
  // (sealedCleartext.ts), so a crafted push that forges a reversal without the elevated permission
  // is parked `forbidden_field`. Ordinary collections (`direction: 'in'`) stay on `billing:manage`.
  { entity: 'Payment', field: 'direction', whenValueIn: ['reversal'], permission: 'billing:reverse' },
  // Account role: granting or changing a job is the administrator act (`user:manage`), the
  // same permission `POST /facility/users` and `UserPolicy` require. `User` has no entity-level gate
  // (a person edits their own name), so without this rule any role could push its own `User` with
  // `role: 'ItAdmin'` — and every workstation that pulls it would compute permissions from it.
  // `whenChanged`: a workstation that records the account it signed in with repeats the role the
  // server already holds, and that is not a grant.
  { entity: 'User', field: 'role', whenChanged: true, permission: 'user:manage' },
  // Account activation: a `User` tombstone is a deactivation and clearing it a reactivation
  // (`persist.ts` mirrors both onto the server account). Without these rules any role could bring
  // back the account of someone who left, or close an administrator's. `del` mirrors `deletedAt`
  // and is policed with it, so neither can move alone.
  {
    entity: 'User',
    field: 'deletedAt',
    whenChanged: true,
    meaning: isTombstoned,
    permission: 'user:manage',
  },
  { entity: 'User', field: 'del', whenChanged: true, meaning: isDeletedFlag, permission: 'user:manage' },
  // An account's last day: setting, moving or clearing it decides how long someone keeps access,
  // so a person may not push their own date further. Absent and null both say "no end".
  {
    entity: 'User',
    field: 'accessEndsOn',
    whenChanged: true,
    meaning: lastDay,
    permission: 'user:manage',
  },
  // An account's display name is the signatory of every document its holder issues next
  // (`ctx.userName`) and the name colleagues see: a person renames their own account, nobody
  // renames someone else's without `user:manage`.
  {
    entity: 'User',
    field: 'name',
    whenChanged: true,
    unlessOwnAccount: true,
    permission: 'user:manage',
  },
  // The login a workstation signs its people in with, offline included. A colleague may not move
  // someone else's; any workstation may write the twin rename that settles two records claiming one
  // login after a sync, which the server recognises.
  {
    entity: 'User',
    field: 'username',
    whenChanged: true,
    unlessOwnAccount: true,
    exceptWhen: isTwinRename,
    permission: 'user:manage',
  },
]

/**
 * The elevated {@link Permission} a change's patch requires beyond {@link ENTITY_WRITE_PERMISSION}, or
 * `null` when it demands none. Server-side companion to {@link canWriteEntity}: pass the pushing
 * session's role on the push path, the author's CURRENT role on the replay path (mirroring how
 * `apply.ts` resolves each). Fail-closed via {@link hasPermission} (null / unknown role → refused).
 *
 * `current` carries the values the server already holds for the entity's policed fields; a
 * `whenChanged` rule lets an unchanged value through and fires on a different one. A field absent
 * from `current` (nothing stored yet) is a change.
 *
 * `actorId` is who acts — the pushing session's person, or the author on replay — for the
 * `unlessOwnAccount` rules.
 */
export function forbiddenFieldTransition(
  role: string | null,
  change: { entityType: EntityKind; entityId?: string; patch: Record<string, unknown> },
  current?: Readonly<Record<string, unknown>> | null,
  actorId?: string | null,
): Permission | null {
  for (const rule of PRIVILEGED_FIELD_RULES) {
    if (rule.entity !== change.entityType) continue
    if (!Object.hasOwn(change.patch, rule.field)) continue
    if (rule.unlessOwnAccount && actorId != null && change.entityId === actorId) continue
    if (rule.exceptWhen?.(current?.[rule.field], change.patch[rule.field], change.entityId)) continue
    if (rule.whenValueIn && !rule.whenValueIn.includes(change.patch[rule.field])) continue
    const meaning = rule.meaning ?? ((value: unknown) => value)
    if (
      rule.whenChanged &&
      current != null &&
      Object.hasOwn(current, rule.field) &&
      meaning(current[rule.field]) === meaning(change.patch[rule.field])
    ) {
      continue
    }
    if (!hasPermission(role, rule.permission)) return rule.permission
  }
  return null
}
