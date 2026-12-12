import type { ModuleId } from '@kenelafia/api-contract'
import type { User } from '@kenelafia/domain/entities'
import type { SiteSingleton } from '@kenelafia/domain/identity'
import { S } from '@/i18n'

/** Bump when the multi-facility demo matrix changes (triggers re-seed on next load). */
export const DEMO_BOOTSTRAP_VERSION = 9
export const DEMO_BOOTSTRAP_VERSION_KEY = 'kenelafia:demo-bootstrap-version'

/** Demo bootstrap is active only when baked into the demo bundle (`VITE_DEMO_BOOTSTRAP=true`). */
export function isDemoBootstrapEnabled(): boolean {
  return import.meta.env.VITE_DEMO_BOOTSTRAP === 'true'
}

/**
 * The facility the demo server provisioned for this demo bundle, or `null` when the demo
 * runs without a server (the Playwright preview of the demo bundle). With one, the demo signs in to
 * it exactly as a facility's workstation does, and everything it records reaches the server: the
 * public booking page, reminders and the patient's account then have a real facility to show.
 */
export function demoFacilityId(): string | null {
  const id: unknown = import.meta.env.VITE_DEMO_FACILITY_ID
  return isDemoBootstrapEnabled() && typeof id === 'string' && id.trim() ? id.trim() : null
}

/**
 * E2E bundle: a build made to be DRIVEN by Playwright, never deployed.
 *
 * It is, by construction, not production — it already lets anyone enrol a workstation with no
 * platform key (`allowLocalWorkspaceManagement`), which is a far wider relaxation than
 * anything else keyed off this flag. Production pins `VITE_E2E_ENROLLMENT=false` (and
 * `VITE_DEMO_BOOTSTRAP=false`) in Dockerfile defaults and in release/artifact prod builds
 * — the flag exists only so the enrollment Playwright suite can bake a dedicated image.
 */
export function isE2eEnrollmentBundle(): boolean {
  return import.meta.env.VITE_E2E_ENROLLMENT === 'true'
}

/**
 * May a production Vite build boot while the embedded clinical pack is still `draft`?
 *
 * Production refuse-to-boot is correct for real deployments. Demo and E2E bundles are not
 * deployments: they exist to be driven under CI with the same draft pack the product ships until
 * clinician sign-off.
 */
export function allowsDraftClinicalContentBoot(): boolean {
  return (
    import.meta.env.VITE_ALLOW_DRAFT_CONTENT === 'true' ||
    isDemoBootstrapEnabled() ||
    isE2eEnrollmentBundle()
  )
}

/**
 * Whether this build hides unsigned clinical rules: prescription findings, thresholds on a
 * vital or a visit, growth bands, and a risk level written when an antenatal visit closes.
 *
 * The image that ships sets `VITE_DISABLE_CLINICAL_SAFETY=true`. A development server and the
 * test runner leave it unset, so the engine still runs there: that is how a rule is tested
 * before a clinician signs it. `false` is a build that shows the rules, and it waits on that
 * sign-off.
 */
export function clinicalSafetyDisabled(): boolean {
  // `?.`: outside a Vite build (the sync scripts run the seeder under tsx) there is no
  // `import.meta.env`, and the safety engine stays on.
  return import.meta.env?.VITE_DISABLE_CLINICAL_SAFETY === 'true'
}

/**
 * Are the demo TOOLS (seeding synthetic patients) offered at all?
 *
 * WHY this is a gate of its own, distinct from the RBAC permission: seeding fake patients into a
 * REAL facility's record list is a clinical hazard, not mere clutter — the health-data rules forbid
 * synthetic data from mixing with real patients. The permission answers "may this user write?"; it
 * never answers "does a demo tool belong on this deployment at all?". That is this function's job.
 *
 * Three deployments where a demo tool DOES belong, and no fourth: `DEV` (`pnpm dev`), the demo
 * bundle, and the E2E bundle. A production build is none of them, so the panel is unreachable there
 * — pinned by the truth table in `config.test.ts`, because that is the whole claim.
 *
 * The E2E bundle needs the panel to seed through it, since it is a compiled build with no other way
 * to reach its own fixtures; the demo bundle also auto-bootstraps, which would short-circuit the
 * very enrolment the E2E suite drives. Splitting "tools offered" from "bootstrap runs" is what lets
 * both bundles share this flag without short-circuiting each other.
 */
export function demoToolsEnabled(): boolean {
  return import.meta.env.DEV || isDemoBootstrapEnabled() || isE2eEnrollmentBundle()
}

/** Shared synthetic credentials — test only, never production. SSOT for demo password in docs. */
export const DEMO_CREDENTIALS = {
  userName: 'Dr Administrateur',
  username: 'admin',
  password: 'DemoClinic2024!',
  // The facility administrator, created first — clinical breadth included.
  role: 'ItAdmin' as User['role'],
} as const

/**
 * Patient person-account (`/pro/compte`) — same password as staff. The server provisions the `persons`
 * row; the workstation bootstrap links Konaté's chart after sync.
 */
export const DEMO_PERSON_CREDENTIALS = {
  login: 'aissata',
  displayName: 'Aïssata Konaté',
  password: DEMO_CREDENTIALS.password,
} as const

/** Version marker for idempotent multi-account seeding (per facility DB). */
export const DEMO_ACCOUNTS_VERSION = 5

export type DemoFacilityId = 'cdb'

/** One pre-provisioned consultation practice. */
export interface DemoFacilityDef {
  id: DemoFacilityId
  dbName: string
  codePrefix: string
  address: string
  city: string
  phone: string
  cpnSchedule: NonNullable<SiteSingleton['cpnSchedule']>
  termDays: NonNullable<SiteSingleton['termDays']>
  /** Optional-module entitlements of the demo practice. */
  moduleFlags: Partial<Record<ModuleId, boolean>>
}

/** Locale copy for a demo facility (site name, public page) — never hardcode in UI. */
export function demoFacilityCopy(id: DemoFacilityId): {
  siteName: string
  publicPresentation: string
  publicAccess: string
} {
  return S.demoPlaybook.facilities[id]
}

/**
 * Demo facility definition. The live demo opens the consultation cabinet (`cdb`) only.
 * The DB is fully enrolled, seeded (19 curated records — 16 curated patients + 3 newborns — plus the
 * weighted background ANC cohort of `DEMO_BACKGROUND_PATIENTS`), and populated
 * with role accounts.
 */
export const DEMO_FACILITIES: readonly DemoFacilityDef[] = [
  {
    id: 'cdb',
    dbName: 'kenelafia-demo-cdb',
    codePrefix: 'CDB',
    // Same geography as `.env.demo` (`DEMO_FACILITY_*`): the home city chips and the directory
    // search Bamako. A placeholder "Demo" city would make the only bookable cabinet invisible from
    // the advertised happy path.
    address: '1 Avenue de la Clinique, Hamdallaye',
    city: 'Bamako',
    phone: '+223 00 21 00 01',
    cpnSchedule: 'FANC4',
    termDays: 280,
    // Every sellable module entitled: pharmacy / imaging / analytics / research tabs and sync
    // must be exercisable in `pnpm demo` (operator-only flags — see sync-api demoFacility).
    moduleFlags: { pharmacy: true, imaging: true, analytics: true, research: true },
  },
] as const

export function demoFacilityByDbName(dbName: string): DemoFacilityDef | undefined {
  return DEMO_FACILITIES.find((f) => f.dbName === dbName)
}

type DemoRoleUsername =
  'medecin' | 'sagefemme' | 'infirmier' | 'stagiaire' | 'secretaire' | 'caissier' | 'itadmin'

export interface DemoRoleAccount {
  username: DemoRoleUsername
  /** Synthetic display name (fixture identity, like patient names — not UI chrome). */
  name: string
  role: User['role']
  /** A temporary account: its last day falls this many days after the demo is set up. */
  accessEndsInDays?: number
}

/** Pre-created role accounts (admin is created at enrollment). Same password in every facility. */
export const DEMO_ROLE_ACCOUNTS: readonly DemoRoleAccount[] = [
  {
    username: 'medecin',
    name: 'Dr Amadou Diallo',
    role: 'Physician',
  },
  {
    username: 'sagefemme',
    name: 'Fatoumata Sidibé',
    role: 'Midwife',
  },
  {
    username: 'infirmier',
    name: 'Ibrahim Touré',
    role: 'Nurse',
  },
  // An intern whose access ends within the week: Users shows the day, and she is told on sign-in.
  {
    username: 'stagiaire',
    name: 'Awa Sangaré',
    role: 'Nurse',
    accessEndsInDays: 5,
  },
  {
    username: 'secretaire',
    name: 'Mariam Coulibaly',
    role: 'MedicalSecretary',
  },
  {
    username: 'caissier',
    name: 'Ousmane Keïta',
    role: 'Cashier',
  },
  {
    username: 'itadmin',
    name: 'Aïssata Diarra',
    role: 'ItAdmin',
  },
]
