import type { AppRuntime } from '@/app/runtime'
import type { ReadScope } from '@/auth/readGuard'
import { listActiveUsers } from '@/auth/session'
import { can } from '@kenelafia/api-contract'
import type { Appointment, ClinicalReport, Encounter, User } from '@kenelafia/domain/entities'
import { primaryPerformerId } from '@kenelafia/domain/encounterPerformer'
import { listAgendas } from '@/repo/practitionerAgendas'

/**
 * Reading the account rows needs `admin:users`, which only an administrator's session holds — yet the
 * desk books, and the clinician signs, under a clinician's name. These two reads open the accounts
 * for that purpose only: who may be booked, and who performed a visit.
 */
const STAFF_NAMES_SCOPE = {
  kind: 'system',
  reason: 'agenda and documents: name the clinicians of this facility',
  permits: ['admin:users'],
} as const satisfies ReadScope

/**
 * Every active account of this facility, by name: what a screen needs to name whoever an appointment
 * or an act carries — including someone who no longer receives patients, whose past visits still
 * say who they were with.
 */
export async function listStaff(rt: AppRuntime): Promise<User[]> {
  const users = await rt.readGuard.runAsSystem(STAFF_NAMES_SCOPE, () => listActiveUsers(rt))
  return users.sort((a, b) => a.name.localeCompare(b.name, 'fr'))
}

/**
 * An account whose role performs visits (`clinical:write`): someone who may keep an agenda. Read
 * off the role, not the session: a clinician of a facility that runs the agenda without the chart
 * still receives patients.
 */
export function performsVisits(user: Pick<User, 'role'>): boolean {
  return can(user.role, 'clinical:write')
}

/**
 * Whether patients are booked with this person: a role that performs visits, except the
 * administrator, whose clinical breadth lets a solo owner work from it but does not make every
 * administrator a clinician — they receive patients only once an agenda says when. The desk writes
 * appointments but is never in them.
 */
function receivesPatients(user: Pick<User, 'id' | 'role'>, agendaHolders: ReadonlySet<string>): boolean {
  if (!performsVisits(user)) return false
  return user.role !== 'ItAdmin' || agendaHolders.has(user.id)
}

/** The clinicians patients may be booked with ({@link receivesPatients}), by name. */
export async function listBookablePractitioners(rt: AppRuntime): Promise<User[]> {
  const [staff, agendas] = await Promise.all([listStaff(rt), listAgendas(rt.repos)])
  const holders = new Set(agendas.keys())
  return staff.filter((u) => receivesPatients(u, holders))
}

/** Everyone who may keep an agenda ({@link performsVisits}), by name: the agenda settings list them. */
export async function listClinicians(rt: AppRuntime): Promise<User[]> {
  return (await listStaff(rt)).filter(performsVisits)
}

/**
 * The clinician a new booking starts on: the one asked for, while they still receive patients;
 * else the person booking, if they receive patients themselves; else the only clinician there is.
 * Otherwise nobody — defaulting to the secretary would fill her agenda with patients she never sees.
 */
export function defaultPractitionerId(
  practitioners: readonly Pick<User, 'id'>[],
  sessionUserId: string,
  preferred?: string,
): string {
  const ids = new Set(practitioners.map((p) => p.id))
  if (preferred && ids.has(preferred)) return preferred
  if (ids.has(sessionUserId)) return sessionUserId
  return practitioners.length === 1 ? practitioners[0].id : ''
}

/**
 * Display name of the clinician who performed the encounter — its `primary` performer, captured at
 * the visit — so a report credits whoever saw the patient, not whoever later generates the
 * document. `fallbackName` stands in only when no performer is recorded (legacy encounters): a
 * performer this workstation does not know is left blank, never replaced by someone else.
 */
export async function encounterPractitionerName(
  rt: AppRuntime,
  encounter: Pick<Encounter, 'performers'>,
  fallbackName: string,
): Promise<string> {
  const id = primaryPerformerId(encounter)
  if (!id) return fallbackName
  return (await staffName(rt, id)) ?? '—'
}

/**
 * Display name of a clinician of this facility — the prescriber printed on an ordonnance, the
 * author named on a document — deactivated or not: whoever has left still wrote what they wrote.
 * `undefined` when the account is unknown on this workstation.
 */
export async function staffName(rt: AppRuntime, userId: string): Promise<string | undefined> {
  return (await staffAccount(rt, userId))?.name
}

/** The names of the accounts a report credits, by id; one unknown on this workstation is left out. */
export async function staffNames(
  rt: AppRuntime,
  userIds: readonly string[],
): Promise<ReadonlyMap<string, string>> {
  const names = new Map<string, string>()
  for (const id of userIds) {
    const name = await staffName(rt, id)
    if (name) names.set(id, name)
  }
  return names
}

/** The number printed under the name of whoever wrote or signed, when the facility recorded one. */
export async function professionalNumber(
  rt: AppRuntime,
  userId: string | undefined,
): Promise<string | undefined> {
  if (!userId) return undefined
  return (await staffAccount(rt, userId))?.professionalNumber ?? undefined
}

/** The number of each signatory of a report, by account. */
export async function signatoryNumbers(
  rt: AppRuntime,
  report: Pick<ClinicalReport, 'signature' | 'coSignature'>,
): Promise<ReadonlyMap<string, string>> {
  const numbers = new Map<string, string>()
  for (const signature of [report.signature, report.coSignature]) {
    const number = await professionalNumber(rt, signature?.signatoryId)
    if (signature && number) numbers.set(signature.signatoryId, number)
  }
  return numbers
}

function staffAccount(rt: AppRuntime, userId: string): Promise<User | undefined> {
  return rt.readGuard.runAsSystem(STAFF_NAMES_SCOPE, () => rt.repos.users.getIncludingDeleted(userId))
}

/** Agenda filter: `'all'`, `'me'`, or a practitioner user id. */
export type PractitionerFilter = string

export function filterAppointmentsByPractitioner(
  appointments: readonly Appointment[],
  filter: PractitionerFilter,
  myUserId: string,
): Appointment[] {
  if (filter === 'all') return [...appointments]
  const target = filter === 'me' ? myUserId : filter
  return appointments.filter((a) => (a.practitionerId ?? myUserId) === target)
}
