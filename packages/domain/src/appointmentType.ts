/**
 * Appointment TYPES — the NATURE of a visit (a quick follow-up, a technical act, a counselling
 * session), orthogonal to `programId` (the clinical pathway/specialty). A type carries a sensible
 * DEFAULT DURATION so booking a "follow-up" pre-fills 15 min and a "procedure" 45, cutting the clicks
 * on the daily-critical booking path — the operator can still override the duration.
 *
 * A curated code catalog, like `APPOINTMENT_DURATION_CHOICES` — NOT the signed clinical content pack
 * (a scheduling category is neither a drug nor a dose; it needs no §7 medical validation and no
 * re-signing). `id` is an English technical identifier (persisted); the DISPLAY label is UI
 * chrome, resolved in the web app (`apps/web/src/ui/appointment/appointmentLabels.ts` — same
 * pattern as `coverageTypeLabel`). It carries no `frLabel`: a scheduling category is not
 * a clinical catalog label needing §7 validation, so it is ordinary translatable UI text.
 *
 * Every `defaultMinutes` is one of `APPOINTMENT_DURATION_CHOICES`, so selecting a type always lands on
 * a real option in the duration picker (an off-list default would show the picker as blank).
 * Per-facility configurable types are deferred — this fixed set covers the common visit natures.
 */

export interface AppointmentTypeDef {
  /** Persisted technical id (English, kebab-case). */
  readonly id: string
  /** Pre-filled slot length in minutes when this type is chosen; one of `APPOINTMENT_DURATION_CHOICES`. */
  readonly defaultMinutes: number
}

/** The default type a fresh booking starts on. */
export const DEFAULT_APPOINTMENT_TYPE_ID = 'consultation'

export const APPOINTMENT_TYPES: readonly AppointmentTypeDef[] = [
  { id: 'consultation', defaultMinutes: 30 },
  { id: 'follow-up', defaultMinutes: 15 },
  { id: 'procedure', defaultMinutes: 45 },
  { id: 'counseling', defaultMinutes: 30 },
  { id: 'prevention', defaultMinutes: 15 },
  { id: 'extended', defaultMinutes: 60 },
]

const BY_ID: ReadonlyMap<string, AppointmentTypeDef> = new Map(APPOINTMENT_TYPES.map((t) => [t.id, t]))

/** The type definition for an id, or `undefined` for an unknown/legacy id. */
export function getAppointmentType(id: string | undefined): AppointmentTypeDef | undefined {
  return id == null ? undefined : BY_ID.get(id)
}

/** Default duration for a type id, or `undefined` when the id is unknown (caller falls back). */
export function appointmentTypeDefaultMinutes(id: string | undefined): number | undefined {
  return getAppointmentType(id)?.defaultMinutes
}
