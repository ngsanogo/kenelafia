/**
 * Module ids and effective flags shared by web and server. The server refuses writes to a module
 * the site is not entitled to (`module_disabled`); the browser alone is not a control.
 *
 * A site whose config never says `moduleEntitlements: 'explicit'` keeps the historical consultation
 * practice (dossier, agenda, ordonnance, comptes-rendus, facturation, portail). An explicit site
 * runs only the modules the operator turned on. `patients` (the nominative file) is not a checkbox:
 * it is on when the dossier, the agenda or the portal is.
 */

import type { Permission } from './rbac.js'
import type { EntityKind } from './types.js'

/** Stable id of a functional module. Frozen once shipped: persisted in `SiteSingleton.moduleFlags`. */
export type ModuleId =
  | 'patients'
  | 'record'
  | 'agenda'
  | 'portal'
  | 'reports'
  | 'prescription'
  | 'billing'
  | 'pharmacy'
  | 'imaging'
  | 'analytics'
  | 'research'

/**
 * Catalog order. `patients` is derived. `record` is the clinical chart. `portal` is the person
 * account's participation in this facility (no workspace tab of its own).
 */
export const MODULE_IDS = [
  'patients',
  'record',
  'agenda',
  'portal',
  'prescription',
  'reports',
  'billing',
  'pharmacy',
  'imaging',
  'analytics',
  'research',
] as const satisfies readonly ModuleId[]

/** A module with a workspace tab. The chart lives inside Patients, the account on `/pro/compte`. */
export type TabModuleId = Exclude<ModuleId, 'record' | 'portal'>

/** Not an operator checkbox. Resolved from the modules that need a nominative file. */
export const DERIVED_MODULE_IDS: readonly ModuleId[] = ['patients']

export function isModuleId(raw: unknown): raw is ModuleId {
  return typeof raw === 'string' && (MODULE_IDS as readonly string[]).includes(raw)
}

/** What the operator may entitle. Derived ids are refused. */
export const SELLABLE_MODULE_IDS: readonly ModuleId[] = MODULE_IDS.filter(
  (id) => !DERIVED_MODULE_IDS.includes(id),
)

/**
 * What a config that never says `explicit` still runs: a facility saved before modules were
 * sold apart, portal included. A facility created now does not get this set (ADR 0018).
 */
export const CONSULTATION_PRACTICE_FLAGS: Partial<Record<ModuleId, boolean>> = {
  record: true,
  agenda: true,
  portal: true,
  prescription: true,
  reports: true,
  billing: true,
}

/**
 * What the console ticks for a new facility, and what a creation that names no modules stores.
 * The patient account, the pharmacy and the frozen modules stay off until an operator ticks them.
 */
export const PILOT_PRACTICE_FLAGS: Partial<Record<ModuleId, boolean>> = {
  record: true,
  agenda: true,
  prescription: true,
  reports: true,
  billing: true,
}

/** These stay off unless `record` is on, even if the stored flag says true. */
export const MODULES_REQUIRING_RECORD: readonly ModuleId[] = [
  'prescription',
  'reports',
  'billing',
  'pharmacy',
  'imaging',
  'analytics',
  'research',
]

export interface ModuleFlagContext {
  moduleFlags?: Partial<Record<ModuleId, boolean>>
  /**
   * Absent: the consultation practice ({@link CONSULTATION_PRACTICE_FLAGS}), plus the stored flags.
   * `'explicit'`: only stored `true` flags, after dependency rules.
   */
  moduleEntitlements?: 'explicit'
}

/**
 * Read the entitlement mode off a `sites.config` blob. A blob that does not say `explicit` is the
 * consultation practice: a facility that enrolled itself, or one saved before modules were sold
 * apart, keeps working. Unknown flag keys are dropped.
 */
export function moduleContextFromConfig(config: unknown): ModuleFlagContext {
  if (!config || typeof config !== 'object' || Array.isArray(config)) return {}
  const raw = config as { moduleFlags?: unknown; moduleEntitlements?: unknown }
  const moduleFlags: Partial<Record<ModuleId, boolean>> = {}
  if (raw.moduleFlags && typeof raw.moduleFlags === 'object' && !Array.isArray(raw.moduleFlags)) {
    for (const [key, value] of Object.entries(raw.moduleFlags as Record<string, unknown>)) {
      if (isModuleId(key) && typeof value === 'boolean') moduleFlags[key] = value
    }
  }
  return {
    moduleFlags,
    ...(raw.moduleEntitlements === 'explicit' ? { moduleEntitlements: 'explicit' as const } : {}),
  }
}

/** Effective flags. Dependencies fail closed: a prescription flag without the dossier is off. */
export function resolveModuleFlags(ctx: ModuleFlagContext): Record<ModuleId, boolean> {
  const explicit = ctx.moduleEntitlements === 'explicit'
  const stored = ctx.moduleFlags ?? {}
  const out = {} as Record<ModuleId, boolean>
  for (const id of MODULE_IDS) {
    if (id === 'patients') continue
    const practice = !explicit && CONSULTATION_PRACTICE_FLAGS[id] === true
    out[id] = practice || stored[id] === true
  }
  if (!out.record) {
    for (const id of MODULES_REQUIRING_RECORD) out[id] = false
  }
  if (out.portal && !out.agenda && !out.record) out.portal = false
  out.patients = out.record || out.agenda || out.portal
  return out
}

/**
 * Why an operator's set is refused. `null` when the true-flags are a coherent offer.
 * A facility has at least one module. Portal needs the agenda or the dossier. Clinical options
 * need the dossier.
 */
export function moduleDependencyField(flags: Partial<Record<ModuleId, boolean>>): string | null {
  const on = (id: ModuleId) => flags[id] === true
  if (!MODULE_IDS.some(on)) return 'moduleFlags'
  if (on('portal') && !on('agenda') && !on('record')) return 'moduleFlags.portal'
  for (const id of MODULES_REQUIRING_RECORD) {
    if (on(id) && !on('record')) return `moduleFlags.${id}`
  }
  return null
}

/**
 * Normalise a platform entitlement map: only `true` for sellable ids.
 * Unknown and derived ids, an empty set and a broken dependency are refused (fail-closed).
 */
export function parseSellableModuleOverrides(
  raw: unknown,
): { ok: true; value: Partial<Record<ModuleId, boolean>> } | { ok: false; field: string } {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, field: 'moduleFlags' }
  }
  const out: Partial<Record<ModuleId, boolean>> = {}
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (!isModuleId(key)) return { ok: false, field: `moduleFlags.${key}` }
    if (!SELLABLE_MODULE_IDS.includes(key)) return { ok: false, field: `moduleFlags.${key}` }
    if (value !== true && value !== false) return { ok: false, field: `moduleFlags.${key}` }
    if (value === true) out[key] = true
  }
  const dependency = moduleDependencyField(out)
  if (dependency) return { ok: false, field: dependency }
  return { ok: true, value: out }
}

/**
 * Module owning each entity kind for the write gate. `null` = ungated (bootstrap/policy must sync
 * with every optional module off). `Record<EntityKind, …>` forces a compile-time decision per kind.
 *
 * `patients` owns the nominative file only. The clinical chart is `record`.
 */
export const ENTITY_KIND_MODULE: Record<EntityKind, ModuleId | null> = {
  Patient: 'patients',
  // What the person agreed to (care, research, reminders by SMS) is said of the file, chart or not.
  Consent: 'patients',
  Pregnancy: 'record',
  Encounter: 'record',
  Observation: 'record',
  FormDefinition: 'record',
  FormResponse: 'record',
  AllergyIntolerance: 'record',
  Procedure: 'record',
  Immunization: 'record',
  MedicationStatement: 'record',
  Delivery: 'record',
  Condition: 'record',
  ProgramEnrollment: 'record',
  ProgramStateTransition: 'record',
  UncodedTerm: 'record',
  MedicalCertificate: 'record',
  Attachment: 'record',
  Appointment: 'agenda',
  PractitionerUnavailability: 'agenda',
  VisitMotive: 'agenda',
  PractitionerAgenda: 'agenda',
  WaitlistEntry: 'agenda',
  ContactAttempt: 'agenda',
  ClinicalReport: 'reports',
  Prescription: 'prescription',
  PrescriptionTemplate: 'prescription',
  Tariff: 'billing',
  Invoice: 'billing',
  Payment: 'billing',
  CashClosing: 'billing',
  StockItem: 'pharmacy',
  StockMovement: 'pharmacy',
  ImagingOrder: 'imaging',
  User: null,
  UserPolicy: null,
  DebugRecord: null,
}

/**
 * Returns `module_disabled` when the entity's owning module is effectively off for the site.
 * Ungated kinds (`ENTITY_KIND_MODULE[kind] === null`) never refuse.
 */
export function moduleDisabledReason(
  kind: EntityKind,
  flags: Readonly<Record<ModuleId, boolean>>,
): 'module_disabled' | null {
  const moduleId = ENTITY_KIND_MODULE[kind]
  if (moduleId === null) return null
  return flags[moduleId] === true ? null : 'module_disabled'
}

/**
 * The module each permission acts in. `null` = the facility's own running (accounts, settings,
 * exports), which no module turns off. `Record<Permission, …>` forces a decision per permission.
 */
export const PERMISSION_MODULE: Record<Permission, ModuleId | null> = {
  'patient:read': 'patients',
  'patient:write': 'patients',
  'patient:merge': 'patients',
  'patient:delete': 'patients',
  'clinical:read': 'record',
  'clinical:read:sensitive': 'record',
  'clinical:write': 'record',
  'certificate:write': 'record',
  'appointment:write': 'agenda',
  'agenda:configure': 'agenda',
  'imaging:write': 'imaging',
  'imaging:report': 'imaging',
  'pharmacy:write': 'pharmacy',
  'prescription:write': 'prescription',
  'billing:read': 'billing',
  'billing:manage': 'billing',
  'billing:reverse': 'billing',
  'billing:tariffs': 'billing',
  'report:write': 'reports',
  'report:cosign': 'reports',
  'research:read': 'research',
  'research:export': 'research',
  'research:export-real-dates': 'research',
  'research:reidentify': 'research',
  'admin:users': null,
  'admin:access': null,
  'admin:sync': null,
  'settings:write': null,
  'user:manage': null,
  'verification:deposit': null,
  'data:export': null,
  'data:import': null,
  'warehouse:read': null,
  'fhir:read': null,
  'access-log:read': null,
}

/**
 * The permissions that act in a module this facility does not run. A workstation takes them off
 * the session, so that no screen offers an act the server would park as `module_disabled`.
 */
export function permissionsOfModulesOff(flags: Record<ModuleId, boolean>): Permission[] {
  return (Object.keys(PERMISSION_MODULE) as Permission[]).filter((permission) => {
    const module = PERMISSION_MODULE[permission]
    return module !== null && !flags[module]
  })
}
