/**
 * Partogram — write and read path for intrapartum observations.
 *
 * Observations on the labour encounter (not fields on Delivery) so charting, FHIR and OMOP stay the
 * same path as every other measurement. Use `recordObservation` (append) — never `saveObservation`,
 * which would upsert and erase the previous dilation of the same labour.
 *
 * §7 — no alert line, no action line, no threshold. This module only records.
 */
import type { KenelafiaDB } from '@/repo/db/schema'
import type { Repositories } from './repositories'
import type { WriteContext } from './repository'
import type { Delivery, Observation, ObservationValue } from '@kenelafia/domain/entities'
import { assertPermissionForContext } from '@kenelafia/api-contract'
import { EntityNotFoundError } from '@kenelafia/domain/errors'
import { nowLocalDateTimeIso } from '@/core/clock'
import { deterministicUuid } from '@/core/ids'
import { PARTOGRAM_CONCEPT_CODES } from '@/clinical/partogramContent'
import { getConcept } from '@/clinical/registry'
import {
  LABOR_ENCOUNTER_TYPE,
  encounterObservations,
  recordObservation,
  startEncounter,
} from './clinical'

const PARTOGRAM_CODE_SET = new Set(PARTOGRAM_CONCEPT_CODES)

export class EmptyPartogramEntryError extends Error {
  readonly code = 'EMPTY_PARTOGRAM_ENTRY'
  constructor() {
    super('A partogram entry needs at least one measured value.')
    this.name = 'EmptyPartogramEntryError'
  }
}

/** Same refusal as closing a birth twice — kept here so this module does not import `deliveries`. */
export class PartogramOnClosedDeliveryError extends Error {
  readonly code = 'DELIVERY_CLOSED'
  constructor(readonly deliveryId: string) {
    super(`Delivery ${deliveryId} is already completed.`)
    this.name = 'PartogramOnClosedDeliveryError'
  }
}

export class UnknownPartogramConceptError extends Error {
  readonly code = 'UNKNOWN_PARTOGRAM_CONCEPT'
  constructor(readonly conceptCode: string) {
    super(`Concept ${conceptCode} is not a partogram measurement.`)
    this.name = 'UnknownPartogramConceptError'
  }
}

export interface RecordPartogramEntryInput {
  deliveryId: string
  /** Clinical time of this recording. Defaults to the workstation's local now. */
  effectiveDateTime?: string
  values: { conceptCode: string; value: ObservationValue }[]
}

/**
 * Ensures the labour has an encounter for observations; idempotent.
 *
 * The encounter and its link on the delivery are two writes. The encounter's id comes from the
 * delivery's, so a first entry recorded again after a cut between them, or on two workstations
 * before they sync, finds or makes the same encounter: the partogram reads one encounter's
 * observations, and a second would hide what was recorded on it.
 */
export async function ensureLaborEncounter(
  db: KenelafiaDB,
  repos: Repositories,
  deliveryId: string,
  ctx: WriteContext,
): Promise<Delivery> {
  assertPermissionForContext(ctx, 'clinical:write')
  const delivery = await repos.deliveries.get(deliveryId)
  if (!delivery) throw new EntityNotFoundError('Delivery', deliveryId)
  if (delivery.encounterId) {
    const existing = await repos.encounters.get(delivery.encounterId)
    if (existing) return delivery
  }
  const id = await deterministicUuid(ctx.siteId, 'labour-encounter', deliveryId)
  const at = delivery.laborOnsetAt ?? nowLocalDateTimeIso()
  const encounter =
    (await repos.encounters.getIncludingDeleted(id)) ??
    (await startEncounter(
      db,
      repos,
      {
        id,
        patientId: delivery.patientId,
        pregnancyId: delivery.pregnancyId,
        typeCode: LABOR_ENCOUNTER_TYPE.code,
        typeLabel: LABOR_ENCOUNTER_TYPE.label,
        at,
      },
      ctx,
    ))
  return repos.deliveries.update(deliveryId, { encounterId: encounter.id }, ctx)
}

/**
 * One Observation per filled concept, same effective time. Opens a labour encounter when missing.
 * Refuses a completed delivery.
 */
export async function recordPartogramEntry(
  db: KenelafiaDB,
  repos: Repositories,
  input: RecordPartogramEntryInput,
  ctx: WriteContext,
): Promise<{ delivery: Delivery; observations: Observation[] }> {
  assertPermissionForContext(ctx, 'clinical:write')
  const existing = await repos.deliveries.get(input.deliveryId)
  if (!existing) throw new EntityNotFoundError('Delivery', input.deliveryId)
  if (existing.status === 'completed') throw new PartogramOnClosedDeliveryError(input.deliveryId)

  const filled = input.values.filter((v) => v.value !== '' && v.value != null)
  if (filled.length === 0) throw new EmptyPartogramEntryError()
  for (const v of filled) {
    if (!PARTOGRAM_CODE_SET.has(v.conceptCode)) throw new UnknownPartogramConceptError(v.conceptCode)
    if (!getConcept(v.conceptCode)) throw new UnknownPartogramConceptError(v.conceptCode)
  }

  const delivery = await ensureLaborEncounter(db, repos, input.deliveryId, ctx)
  const encounterId = delivery.encounterId
  if (!encounterId) {
    // ensureLaborEncounter always sets it; refuse rather than write orphan observations.
    throw new EntityNotFoundError('Encounter', input.deliveryId)
  }

  const effectiveDateTime = input.effectiveDateTime ?? nowLocalDateTimeIso()
  const observations: Observation[] = []
  for (const v of filled) {
    observations.push(
      await recordObservation(
        db,
        repos,
        {
          encounterId,
          patientId: delivery.patientId,
          pregnancyId: delivery.pregnancyId,
          conceptCode: v.conceptCode,
          value: v.value,
          effectiveDateTime,
        },
        ctx,
      ),
    )
  }
  return { delivery, observations }
}

/**
 * Takes a recording out of the partogram, every measure of it: it was entered by mistake. The rows
 * stay under a deletion mark, with who withdrew them. Refuses a completed delivery, like a new one.
 */
export async function withdrawPartogramEntry(
  db: KenelafiaDB,
  repos: Repositories,
  input: { deliveryId: string; observationIds: readonly string[] },
  ctx: WriteContext,
): Promise<void> {
  assertPermissionForContext(ctx, 'clinical:write')
  const delivery = await repos.deliveries.get(input.deliveryId)
  if (!delivery) throw new EntityNotFoundError('Delivery', input.deliveryId)
  if (delivery.status === 'completed') throw new PartogramOnClosedDeliveryError(input.deliveryId)
  // Only what this labour still shows: a measure withdrawn meanwhile elsewhere is already gone.
  const shown = new Set((await listPartogramObservations(db, repos, delivery)).map((o) => o.id))
  for (const id of input.observationIds) {
    if (shown.has(id)) await repos.observations.softDelete(id, 'Entered in error', ctx)
  }
}

/** Active partogram observations for a labour, oldest first. Empty when no encounter yet. */
export async function listPartogramObservations(
  db: KenelafiaDB,
  repos: Repositories,
  delivery: Pick<Delivery, 'encounterId'>,
): Promise<Observation[]> {
  if (!delivery.encounterId) return []
  const all = await encounterObservations(db, repos, delivery.encounterId)
  return all
    .filter((o) => PARTOGRAM_CODE_SET.has(o.conceptCode))
    .sort((a, b) => {
      if (a.effectiveDateTime !== b.effectiveDateTime) {
        return a.effectiveDateTime < b.effectiveDateTime ? -1 : 1
      }
      const ai = PARTOGRAM_CONCEPT_CODES.indexOf(a.conceptCode)
      const bi = PARTOGRAM_CONCEPT_CODES.indexOf(b.conceptCode)
      if (ai !== bi) return ai - bi
      if (a.createdAt !== b.createdAt) return a.createdAt < b.createdAt ? -1 : 1
      return a.id < b.id ? -1 : a.id > b.id ? 1 : 0
    })
}

export interface PartogramEntryRow {
  effectiveDateTime: string
  byCode: Record<string, Observation>
}

/**
 * Groups observations into chronological rows, one per recording time. A measure taken twice at one
 * time opens a second row: both are in the record, so both are shown.
 */
export function groupPartogramEntries(observations: Observation[]): PartogramEntryRow[] {
  const rows: PartogramEntryRow[] = []
  for (const o of observations) {
    const row = rows.find(
      (r) => r.effectiveDateTime === o.effectiveDateTime && !(o.conceptCode in r.byCode),
    )
    if (row) row.byCode[o.conceptCode] = o
    else rows.push({ effectiveDateTime: o.effectiveDateTime, byCode: { [o.conceptCode]: o } })
  }
  return rows
}
