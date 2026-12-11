import type { ComponentType, LazyExoticComponent } from 'react'
import type { Permission, TabModuleId } from '@kenelafia/api-contract'
import type { Strings } from '@/i18n'
import type { AppRuntime } from '@/app/runtime'
import type { Session } from '@/auth/session'
import type { SiteSingleton } from '@kenelafia/domain/identity'
import type { StorageStatus } from '@/app/persist'
import type { Appointment, Patient } from '@kenelafia/domain/entities'
import type { ProgramId } from '@kenelafia/domain/programs'
import type { ChartTabId } from '@/ui/patient/chartTabs'

/**
 * Module PRESENTATION contract. Separate from module ACTIVATION
 * (`@kenelafia/api-contract` `modules.ts`, pure data without React/i18n): here we describe what a
 * module SHOWS — its tab and screen. UNIDIRECTIONAL anti-cycle dependency:
 * `modules.ts` (pure) ← `contract.ts` (type-only) ← `registry.tsx` → screens → panels/domain.
 * No screen or panel may import `registry.tsx` or `Workspace.tsx`.
 */

/**
 * CROSS-CUTTING navigation intents (inter-module deep-links). Discriminated union: each
 * intent targets ONE module, resolved by `moduleForIntent` (src/ui/modules/select.ts).
 * Today two intents target the "patients" module (open a patient, start an appointment).
 * An emitter (Home, Agenda) expresses an INTENT; it ignores the module's internal sub-navigation.
 */
export type ModuleIntent =
  | {
      kind: 'open-patient'
      patientId: string
      /** Chart tab to land on when not opening a consultation directly. */
      tab?: ChartTabId
      /** When set, open this consultation (report authoring lives there). */
      encounterId?: string
      /**
       * Open the clinician's visit still in progress with this patient, if there is one, instead of
       * the chart — what the "Patient en cours" chip means.
       */
      resumeVisit?: boolean
    }
  | { kind: 'start-appointment'; appointment: Appointment; patient: Patient; programId: ProgramId }
  | {
      kind: 'new-prescription'
      patientId: string
      encounterId?: string
      /** A past prescription of this patient whose lines start the new one: a renewal, not a revision. */
      renewOf?: string
    }
  | { kind: 'open-invoice'; invoiceId: string }

/** Navigation provided by the shell (Workspace) to every module screen. */
export interface ModuleNav {
  /** Switch to a module tab (clears any pending intent). */
  goTo(id: TabModuleId): void
  /** Emit a cross-cutting intent: set intent then route to target module. */
  dispatch(intent: ModuleIntent): void
}

/**
 * UNIFORM props received by every module screen (superset; a screen ignores what it does not use).
 * Uniform props let Workspace render any screen generically.
 */
export interface ModuleScreenProps {
  rt: AppRuntime
  site: SiteSingleton
  session: Session
  storage: StorageStatus | null
  nav: ModuleNav
  /** Pending intent for THIS module on mount (null otherwise). Only "patients" consumes it. */
  intent: ModuleIntent | null
}

/**
 * Module presence in the workspace: what it SHOWS. `id: TabModuleId` BINDS the registry to the
 * catalog — unknown id or permission becomes a `tsc` compile error.
 * `label` is an i18n SELECTOR `(s) => s.nav.x` (not a hard-coded string, the language rule): the contract
 * stays decoupled from singleton `S`, and tests can inject a registry fixture without building i18n.
 */
export interface ModuleUi {
  id: TabModuleId
  label: (s: Strings) => string
  /** Permission required to SEE the module (e.g. donnees-rwe → 'research:read'). Absent = any role. */
  requires?: Permission
  /**
   * Module screen. Accepts a NORMAL component or a LAZY component (`React.lazy`):
   * module code loads only when active → lighter initial bundle.
   * Rendering goes through `<Suspense>` (see `Workspace`). Offline preserved: Workbox precaches all chunks.
   */
  Screen: ComponentType<ModuleScreenProps> | LazyExoticComponent<ComponentType<ModuleScreenProps>>
}
