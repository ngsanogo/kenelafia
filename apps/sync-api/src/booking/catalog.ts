/**
 * What a facility offers online, read from its own configuration.
 *
 * The desks keep the visit motives and each clinician's agenda as synced entities; this
 * reads them back from `entities`, with the active accounts' display names, and keeps only what a
 * patient may book: an active motive open to the public or to returning patients, taken by at least
 * one clinician whose agenda is open online and well formed. A row that does not read cleanly offers
 * nothing — never a guessed default.
 *
 * Every field read here is configuration the facility publishes (`sealedCleartext.ts` keeps both
 * kinds in clear for that reason), plus the price of a tariff a motive names.
 */
import type pg from 'pg'
import {
  AGENDA_STEPS,
  MOTIVE_MAX_MINUTES,
  MOTIVE_MIN_MINUTES,
  isSpecialty,
  isUuidV4,
  isValidWeekly,
  type BookableAgenda,
  type PublicClinician,
  type PublicMotive,
} from '@kenelafia/api-contract'
import { requirePayloadKeyring } from '../config.js'
import { decryptPayload } from '../crypto/payloadCrypto.js'

export interface BookingSetup {
  /** In the facility's order. */
  motives: PublicMotive[]
  /** By name. */
  clinicians: PublicClinician[]
  agendas: Map<string, BookableAgenda>
}

const TEXT_MAX = 1000

function text(value: unknown, max = TEXT_MAX): string | undefined {
  return typeof value === 'string' && value.trim() !== '' && value.length <= max
    ? value.trim()
    : undefined
}

function stringList(value: unknown): string[] | null {
  if (value === undefined) return []
  if (!Array.isArray(value) || !value.every((v): v is string => typeof v === 'string')) return null
  return value
}

interface MotiveRow {
  id: string
  label: string
  durationMinutes: number
  audience: 'public' | 'returning'
  practitionerIds: string[]
  instructions?: string
  tariffId?: string
  sortOrder: number
}

/** A motive the public may book, or `null`: archived, desk-only, or not well formed. */
function publicMotiveOf(id: string, payload: Record<string, unknown>): MotiveRow | null {
  if (payload.active !== true) return null
  if (payload.audience !== 'public' && payload.audience !== 'returning') return null
  const label = text(payload.label, 120)
  const duration = payload.durationMinutes
  if (
    !label ||
    typeof duration !== 'number' ||
    !Number.isInteger(duration) ||
    duration < MOTIVE_MIN_MINUTES ||
    duration > MOTIVE_MAX_MINUTES ||
    duration % 5 !== 0
  ) {
    return null
  }
  const practitionerIds = stringList(payload.practitionerIds)
  if (!practitionerIds) return null
  const sortOrder = typeof payload.sortOrder === 'number' ? payload.sortOrder : 0
  const instructions = text(payload.instructions)
  const tariffId = text(payload.tariffId, 64)
  return {
    id,
    label,
    durationMinutes: duration,
    audience: payload.audience,
    practitionerIds,
    sortOrder,
    ...(instructions ? { instructions } : {}),
    ...(tariffId ? { tariffId } : {}),
  }
}

interface AgendaRow {
  agenda: BookableAgenda
  acceptsNewPatients: boolean
  specialty?: string
  languages: string[]
  presentation?: string
}

/** An agenda open to online booking, or `null`. */
function bookableAgendaOf(payload: Record<string, unknown>): AgendaRow | null {
  if (payload.onlineBookable !== true) return null
  const clinicianId = payload.practitionerId
  if (typeof clinicianId !== 'string') return null
  const step = payload.stepMinutes
  if (!(AGENDA_STEPS as readonly unknown[]).includes(step)) return null
  if (!isValidWeekly(payload.weekly)) return null
  const languages = stringList(payload.languages)
  if (!languages) return null
  const specialty = isSpecialty(payload.specialty) ? payload.specialty : undefined
  const presentation = text(payload.presentation)
  return {
    agenda: { clinicianId, weekly: payload.weekly, stepMinutes: step as number },
    acceptsNewPatients: payload.acceptsNewPatients === true,
    languages,
    ...(specialty ? { specialty } : {}),
    ...(presentation ? { presentation } : {}),
  }
}

async function readEntities(
  client: pg.PoolClient,
  siteId: string,
  types: readonly string[],
  ids?: readonly string[],
): Promise<{ entity_type: string; id: string; payload: Record<string, unknown> }[]> {
  const keyring = requirePayloadKeyring()
  const { rows } = await client.query<{
    entity_type: string
    id: string
    payload: Record<string, unknown>
  }>(
    `SELECT entity_type, id::text AS id, payload
       FROM entities
      WHERE site_id = $1
        AND entity_type = ANY($2::text[])
        AND deleted_at IS NULL
        AND ($3::uuid[] IS NULL OR id = ANY($3::uuid[]))`,
    [siteId, [...types], ids ? [...ids] : null],
  )
  return rows.map((row) => ({
    entity_type: row.entity_type,
    id: row.id,
    payload: decryptPayload(keyring, siteId, row.payload),
  }))
}

/** The tariffs' prices the motives name, by tariff id. A retired tariff shows no price. */
async function pricesOf(
  client: pg.PoolClient,
  siteId: string,
  tariffIds: readonly string[],
): Promise<Map<string, number>> {
  const ids = [...new Set(tariffIds)].filter((id) => isUuidV4(id))
  if (ids.length === 0) return new Map()
  const prices = new Map<string, number>()
  for (const row of await readEntities(client, siteId, ['Tariff'], ids)) {
    const price = row.payload.priceXof
    if (
      row.payload.active === true &&
      typeof price === 'number' &&
      Number.isInteger(price) &&
      price >= 0
    ) {
      prices.set(row.id, price)
    }
  }
  return prices
}

/** Everything a patient may book at `siteId`, under the tenant role. */
export async function readBookingSetup(client: pg.PoolClient, siteId: string): Promise<BookingSetup> {
  const rows = await readEntities(client, siteId, ['VisitMotive', 'PractitionerAgenda'])
  const users = await client.query<{ user_id: string; name: string }>(
    `SELECT user_id::text AS user_id, name FROM facility_users
      WHERE site_id = $1 AND deactivated_at IS NULL`,
    [siteId],
  )
  const names = new Map(users.rows.map((u) => [u.user_id, u.name]))

  const open = new Map<string, AgendaRow>()
  for (const row of rows) {
    if (row.entity_type !== 'PractitionerAgenda') continue
    const agenda = bookableAgendaOf(row.payload)
    if (agenda && names.has(agenda.agenda.clinicianId)) open.set(agenda.agenda.clinicianId, agenda)
  }
  const byName = [...open.keys()].sort((a, b) =>
    (names.get(a) ?? '').localeCompare(names.get(b) ?? '', 'fr'),
  )

  const motiveRows = rows
    .filter((row) => row.entity_type === 'VisitMotive')
    .map((row) => publicMotiveOf(row.id, row.payload))
    .filter((m): m is MotiveRow => m !== null)
    .sort((a, b) => a.sortOrder - b.sortOrder || a.label.localeCompare(b.label, 'fr'))
  const prices = await pricesOf(
    client,
    siteId,
    motiveRows.flatMap((m) => (m.tariffId ? [m.tariffId] : [])),
  )

  const motives: PublicMotive[] = []
  for (const m of motiveRows) {
    const named = new Set(m.practitionerIds)
    const clinicianIds = byName.filter((id) => named.size === 0 || named.has(id))
    if (clinicianIds.length === 0) continue
    const price = m.tariffId ? prices.get(m.tariffId) : undefined
    motives.push({
      id: m.id,
      label: m.label,
      durationMinutes: m.durationMinutes,
      audience: m.audience,
      clinicianIds,
      ...(m.instructions ? { instructions: m.instructions } : {}),
      ...(price !== undefined ? { priceXof: price } : {}),
    })
  }

  const taking = new Set(motives.flatMap((m) => m.clinicianIds))
  const clinicians: PublicClinician[] = []
  const agendas = new Map<string, BookableAgenda>()
  for (const id of byName) {
    if (!taking.has(id)) continue
    const row = open.get(id) as AgendaRow
    agendas.set(id, row.agenda)
    clinicians.push({
      id,
      name: names.get(id) as string,
      languages: row.languages,
      acceptsNewPatients: row.acceptsNewPatients,
      ...(row.specialty ? { specialty: row.specialty } : {}),
      ...(row.presentation ? { presentation: row.presentation } : {}),
    })
  }
  return { motives, clinicians, agendas }
}
