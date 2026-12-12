/**
 * Unified clinical timeline — read projection over existing chart entities.
 * No new EntityKind: the workstation assembles visits, prescriptions, reports,
 * allergies, imaging, immunisations and curated conditions into one sorted feed.
 */
import type { KenelafiaDB } from '@/repo/db/schema'
import type { Repositories } from './repositories'
import type { EncounterListAccess } from './clinical'
import { finishedClinicalTimeline } from './clinicalTimeline'
import { listPatientPrescriptions } from './prescriptions'
import { listPatientReports } from './reports'
import { listPatientAllergies } from './allergies'
import { listPatientImagingOrders } from './imaging'
import { listPatientImmunizations } from './immunizations'
import { listPatientConditions } from './conditions'
import type { ImagingModality, MedicationLine } from '@kenelafia/domain/entities'
import { formatMedicationLabel } from '@kenelafia/domain/prescription'

export const UNIFIED_TIMELINE_KINDS = [
  'visit',
  'prescription',
  'report',
  'allergy',
  'imaging',
  'immunization',
  'condition',
] as const

export type UnifiedTimelineKind = (typeof UNIFIED_TIMELINE_KINDS)[number]

export type UnifiedTimelineTarget =
  | { type: 'encounter'; id: string }
  | { type: 'prescription'; id: string }
  | { type: 'report'; id: string }
  | { type: 'allergy'; id: string }
  | { type: 'imaging'; id: string }
  | { type: 'immunization'; id: string }
  | { type: 'condition'; id: string }

export interface UnifiedTimelineEvent {
  kind: UnifiedTimelineKind
  /** ISO instant used for ordering. */
  at: string
  /** Stable tie-breaker (entity id). */
  sortId: string
  /** Empty when an imaging request names neither a body site nor an indication. */
  title: string
  subtitle?: string
  /** What an imaging request asks for, as a code: the screen puts it in words. */
  modality?: ImagingModality
  status?: string
  encounterId?: string
  target: UnifiedTimelineTarget
}

export interface BuildUnifiedTimelineOptions {
  /** User-view callers must pass access; omit only for system derivations. */
  access?: EncounterListAccess
  /** When set, only these kinds are loaded and returned. Default: all kinds. */
  includeKinds?: readonly UnifiedTimelineKind[]
  /** Max events after filter/sort. */
  limit?: number
}

const DEFAULT_LIMIT = 100

function wants(
  includeKinds: readonly UnifiedTimelineKind[] | undefined,
  kind: UnifiedTimelineKind,
): boolean {
  return includeKinds == null || includeKinds.includes(kind)
}

/** Pure merge: filter by kind, newest first, stable by sortId, then apply limit. */
export function mergeUnifiedTimelineEvents(
  events: readonly UnifiedTimelineEvent[],
  options?: { includeKinds?: readonly UnifiedTimelineKind[]; limit?: number },
): UnifiedTimelineEvent[] {
  const includeKinds = options?.includeKinds
  const limit = options?.limit ?? DEFAULT_LIMIT
  const filtered =
    includeKinds == null ? [...events] : events.filter((e) => includeKinds.includes(e.kind))
  filtered.sort((a, b) => {
    if (a.at !== b.at) return a.at < b.at ? 1 : -1
    if (a.sortId !== b.sortId) return a.sortId < b.sortId ? -1 : 1
    return 0
  })
  return filtered.slice(0, Math.max(0, limit))
}

function prescriptionTitle(lines: readonly MedicationLine[]): string {
  const labels = lines.map((line) => formatMedicationLabel(line)).filter((s) => s.length > 0)
  if (labels.length === 0) return '—'
  const first = labels[0] ?? '—'
  if (labels.length === 1) return first
  const second = labels[1] ?? ''
  if (labels.length === 2) return `${first}, ${second}`
  return `${first}, ${second} (+${labels.length - 2})`
}

/**
 * Builds the unified timeline for one patient from local sealed stores.
 * Imaging is only fetched when `includeKinds` contains `'imaging'` or is omitted —
 * callers that know the imaging module is off should pass an explicit kind list without it.
 */
export async function buildUnifiedClinicalTimeline(
  db: KenelafiaDB,
  repos: Repositories,
  patientId: string,
  options: BuildUnifiedTimelineOptions = {},
): Promise<UnifiedTimelineEvent[]> {
  const { access, includeKinds, limit } = options
  const events: UnifiedTimelineEvent[] = []

  const loadVisits = wants(includeKinds, 'visit')
    ? finishedClinicalTimeline(db, repos, patientId, access).then((entries) => {
        for (const entry of entries) {
          events.push({
            kind: 'visit',
            at: entry.encounter.periodStart,
            sortId: entry.encounter.id,
            title: entry.encounter.type.text ?? entry.typeCode,
            status: entry.encounter.status,
            encounterId: entry.encounter.id,
            target: { type: 'encounter', id: entry.encounter.id },
          })
        }
      })
    : Promise.resolve()

  const loadRx = wants(includeKinds, 'prescription')
    ? listPatientPrescriptions(db, repos, patientId).then((rows) => {
        for (const rx of rows) {
          events.push({
            kind: 'prescription',
            at: rx.prescribedAt,
            sortId: rx.id,
            title: prescriptionTitle(rx.lines),
            status: rx.status,
            encounterId: rx.encounterId,
            target: { type: 'prescription', id: rx.id },
          })
        }
      })
    : Promise.resolve()

  const loadReports = wants(includeKinds, 'report')
    ? listPatientReports(db, repos, patientId).then((rows) => {
        for (const report of rows) {
          events.push({
            kind: 'report',
            at: report.finalizedAt ?? report.updatedAt ?? report.createdAt,
            sortId: report.id,
            title: report.title,
            status: report.status,
            encounterId: report.encounterId,
            target: { type: 'report', id: report.id },
          })
        }
      })
    : Promise.resolve()

  const loadAllergies = wants(includeKinds, 'allergy')
    ? listPatientAllergies(db, repos, patientId).then((rows) => {
        for (const allergy of rows) {
          events.push({
            kind: 'allergy',
            at: allergy.recordedAt,
            sortId: allergy.id,
            title: allergy.allergenLabel,
            subtitle: allergy.reaction,
            status: allergy.clinicalStatus,
            encounterId: allergy.encounterId,
            target: { type: 'allergy', id: allergy.id },
          })
        }
      })
    : Promise.resolve()

  const loadImaging = wants(includeKinds, 'imaging')
    ? listPatientImagingOrders(db, repos, patientId).then((rows) => {
        for (const order of rows) {
          events.push({
            kind: 'imaging',
            at: order.orderedAt,
            sortId: order.id,
            title: order.bodySite?.trim() || order.indication.trim(),
            modality: order.modality,
            status: order.status,
            encounterId: order.encounterId,
            target: { type: 'imaging', id: order.id },
          })
        }
      })
    : Promise.resolve()

  const loadImmunizations = wants(includeKinds, 'immunization')
    ? listPatientImmunizations(db, repos, patientId).then((rows) => {
        for (const dose of rows) {
          if (dose.status === 'entered-in-error') continue
          events.push({
            kind: 'immunization',
            at: dose.administeredAt,
            sortId: dose.id,
            title: dose.label,
            status: dose.status,
            encounterId: dose.encounterId,
            target: { type: 'immunization', id: dose.id },
          })
        }
      })
    : Promise.resolve()

  const loadConditions = wants(includeKinds, 'condition')
    ? listPatientConditions(db, repos, patientId).then((rows) => {
        for (const condition of rows) {
          if (condition.verificationStatus === 'entered-in-error') continue
          events.push({
            kind: 'condition',
            at: condition.recordedAt,
            sortId: condition.id,
            title: condition.label,
            status: condition.clinicalStatus,
            encounterId: condition.encounterId,
            target: { type: 'condition', id: condition.id },
          })
        }
      })
    : Promise.resolve()

  await Promise.all([
    loadVisits,
    loadRx,
    loadReports,
    loadAllergies,
    loadImaging,
    loadImmunizations,
    loadConditions,
  ])

  return mergeUnifiedTimelineEvents(events, { includeKinds, limit })
}
