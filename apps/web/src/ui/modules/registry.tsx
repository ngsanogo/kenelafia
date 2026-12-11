import type { ModuleUi } from './contract'
import { lazyWithRetry } from '@/ui/shell/lazyWithRetry'

/**
 * Module PRESENTATION registry: SSOT "which active module shows which tab + screen".
 * Order = tab order: the consultation in the order it happens (agenda, patient, prescription,
 * report, payment), then optional practice modules.
 * Every `ModuleId` has exactly one entry; `registry.test.tsx` locks that alignment.
 *
 * Lazy screens: each module screen loads on demand (`React.lazy` + dynamic `import()`) → Vite emits
 * one chunk per module, outside the initial bundle. A practice never downloads/parses Statistics or
 * Research code (heavy charts/OMOP) until opened. Full offline preserved: Workbox precaches all
 * emitted JS chunks (build `js` glob).
 * `Workspace` renders the active screen under `<Suspense>` + a local ErrorBoundary. Loading goes
 * through `lazyWithRetry` (network retries) to absorb transient 2G dropouts.
 */
const PatientsScreen = lazyWithRetry(() =>
  import('@/ui/screens/PatientsScreen').then((m) => ({ default: m.PatientsScreen })),
)
const AgendaScreen = lazyWithRetry(() =>
  import('@/ui/screens/AgendaScreen').then((m) => ({ default: m.AgendaScreen })),
)
const AnalyticsScreen = lazyWithRetry(() =>
  import('@/ui/screens/AnalyticsScreen').then((m) => ({ default: m.AnalyticsScreen })),
)
const ResearchScreen = lazyWithRetry(() =>
  import('@/ui/screens/ResearchScreen').then((m) => ({ default: m.ResearchScreen })),
)
const BillingScreen = lazyWithRetry(() =>
  import('@/ui/screens/BillingScreen').then((m) => ({ default: m.BillingScreen })),
)
const PharmacyScreen = lazyWithRetry(() =>
  import('@/ui/screens/PharmacyScreen').then((m) => ({ default: m.PharmacyScreen })),
)
const PrescriptionScreen = lazyWithRetry(() =>
  import('@/ui/screens/PrescriptionScreen').then((m) => ({ default: m.PrescriptionScreen })),
)
const ReportsScreen = lazyWithRetry(() =>
  import('@/ui/screens/ReportsScreen').then((m) => ({ default: m.ReportsScreen })),
)
const ImagingScreen = lazyWithRetry(() =>
  import('@/ui/screens/ImagingScreen').then((m) => ({ default: m.ImagingScreen })),
)
export const MODULE_REGISTRY: readonly ModuleUi[] = [
  // `requires`: three modules carried none (agenda, dossier, pilotage) where the other seven have
  // one. Navigation therefore offered them to every role, including to write in them.
  // `patient:read` is the minimum to OPEN these screens; writing is guarded in the service
  // (`savePatient`), because hidden navigation is not an access control.
  {
    id: 'agenda',
    label: (s) => s.nav.agenda,
    Screen: AgendaScreen,
    requires: 'patient:read',
  },
  {
    id: 'patients',
    label: (s) => s.nav.patients,
    Screen: PatientsScreen,
    requires: 'patient:read',
  },
  {
    id: 'prescription',
    label: (s) => s.nav.prescription,
    requires: 'prescription:write',
    Screen: PrescriptionScreen,
  },
  {
    id: 'reports',
    label: (s) => s.nav.reports,
    requires: 'report:write',
    Screen: ReportsScreen,
  },
  {
    id: 'billing',
    label: (s) => s.nav.billing,
    requires: 'billing:read',
    Screen: BillingScreen,
  },
  {
    id: 'imaging',
    label: (s) => s.nav.imaging,
    requires: 'imaging:write',
    Screen: ImagingScreen,
  },
  {
    id: 'pharmacy',
    label: (s) => s.nav.pharmacy,
    requires: 'pharmacy:write',
    Screen: PharmacyScreen,
  },
  {
    id: 'analytics',
    label: (s) => s.nav.analytics,
    requires: 'patient:read',
    Screen: AnalyticsScreen,
  },
  {
    id: 'research',
    label: (s) => s.nav.research,
    requires: 'research:read',
    Screen: ResearchScreen,
  },
]
