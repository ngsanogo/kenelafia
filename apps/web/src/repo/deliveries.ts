import type { KenelafiaDB } from '@/repo/db/schema'
import type { Repositories } from './repositories'
import type {
  AdministrativeGender,
  BirthRecord,
  Delivery,
  LaborOnset,
  Patient,
  PerinealTearGrade,
  PlacentaDelivery,
} from '@kenelafia/domain/entities'
import type { WriteContext } from './repository'
import { assertPermissionForContext } from '@kenelafia/api-contract'
import { localCalendarDate, nowIso, todayLocalIso } from '@/core/clock'
import { EntityNotFoundError } from '@kenelafia/domain/errors'
import { birthOrderProblems, summaryOutcomeCode } from '@kenelafia/domain/delivery'
import { mergedAliasIds } from './patients'
import { closeCpnPathwayForPregnancy } from './programs'
import { finishEncounter } from './clinical'
import { deterministicUuid } from '@/core/ids'

/**
 * Deliveries — the record of labour and of every baby it produced.
 *
 * One write path for the pregnancy summary: `completeDelivery` writes the `Delivery` and updates
 * `Pregnancy.deliveryDate`/`deliveryMode`/`deliveryOutcome` in the same call. Those three fields
 * predate this entity and have readers; leaving them to be maintained separately would guarantee
 * they drift, and a summary that disagrees with the detail is worse than no summary.
 */

export class InvalidBirthRecordsError extends Error {
  readonly code = 'INVALID_BIRTH_RECORDS'
  constructor(readonly problems: string[]) {
    super(`Invalid birth records: ${problems.join('; ')}`)
    this.name = 'InvalidBirthRecordsError'
  }
}

export class DeliveryClosedError extends Error {
  readonly code = 'DELIVERY_CLOSED'
  constructor(readonly deliveryId: string) {
    super(`Delivery ${deliveryId} is already completed.`)
    this.name = 'DeliveryClosedError'
  }
}

export class AlreadyInLaborError extends Error {
  readonly code = 'ALREADY_IN_LABOR'
  constructor(readonly patientId: string) {
    super(`Patient ${patientId} is already in labour.`)
    this.name = 'AlreadyInLaborError'
  }
}

export interface OpenLaborInput {
  patientId: string
  pregnancyId?: string
  encounterId?: string
  laborOnset?: LaborOnset
  laborOnsetAt?: string
  fetalPresentation?: string
  attendantId?: string
  notes?: string
}

/**
 * Opens a labour (`in-labor`) — this is what puts a woman on the labour-ward board.
 *
 * Deliberately separate from recording the birth: labour is a period during which the partogram is
 * filled in, and a record that only exists once the baby is out cannot carry any of it.
 */
export async function openLabor(
  db: KenelafiaDB,
  repos: Repositories,
  input: OpenLaborInput,
  ctx: WriteContext,
): Promise<Delivery> {
  assertPermissionForContext(ctx, 'clinical:write')
  // Two in-labor rows for one woman would split the partogram and the board. Refuse here, not in
  // the UI: a second workstation can call the repository directly.
  const existing = await listPatientDeliveries(db, repos, input.patientId)
  if (existing.some((d) => d.status === 'in-labor')) throw new AlreadyInLaborError(input.patientId)
  return repos.deliveries.create(
    {
      patientId: input.patientId,
      pregnancyId: input.pregnancyId,
      encounterId: input.encounterId,
      status: 'in-labor',
      laborOnsetAt: input.laborOnsetAt ?? nowIso(),
      laborOnset: input.laborOnset,
      fetalPresentation: input.fetalPresentation,
      attendantId: input.attendantId ?? ctx.userId,
      notes: input.notes,
    },
    ctx,
  )
}

export interface CompleteDeliveryInput {
  deliveredAt?: string
  deliveryMode?: string
  births: BirthRecord[]
  episiotomy?: boolean
  perinealTear?: PerinealTearGrade
  placentaDelivery?: PlacentaDelivery
  retainedPlacenta?: boolean
  estimatedBloodLossMl?: number
  complications?: string[]
  attendantId?: string
  notes?: string
}

/**
 * Closes a labour with its outcome, and closes the pregnancy with it.
 *
 * Refuses incoherent birth rows rather than storing them: a second twin also numbered "1" is an
 * error nobody notices until someone counts births and gets the wrong answer.
 */
export async function completeDelivery(
  db: KenelafiaDB,
  repos: Repositories,
  deliveryId: string,
  input: CompleteDeliveryInput,
  ctx: WriteContext,
): Promise<Delivery> {
  assertPermissionForContext(ctx, 'clinical:write')
  const existing = await repos.deliveries.get(deliveryId)
  if (!existing) throw new EntityNotFoundError('Delivery', deliveryId)
  if (existing.status === 'completed') throw new DeliveryClosedError(deliveryId)

  const problems = birthOrderProblems(input.births)
  if (problems.length > 0) throw new InvalidBirthRecordsError(problems)

  const deliveredAt = input.deliveredAt ?? nowIso()

  // Each write below is its own transaction. The delivery is written last: until then the labour
  // stays on the board, and completing it again does only what is missing.
  //
  // The same call closes the antenatal record, so a delivery is never recorded against a
  // pregnancy that still reads `ongoing`. Its summary follows what was typed last, which after a
  // cut may be a correction. The CPN pathway enrolment closes with it, or Accueil would chase a
  // delivered woman as lost to follow-up.
  if (existing.pregnancyId) {
    const pregnancy = await repos.pregnancies.get(existing.pregnancyId)
    const summary = {
      status: 'completed' as const,
      deliveryDate: localCalendarDate(deliveredAt),
      deliveryMode: input.deliveryMode,
      deliveryOutcome: summaryOutcomeCode({ births: input.births }),
    }
    const behind =
      pregnancy?.status === 'ongoing' ||
      (pregnancy?.status === 'completed' &&
        (pregnancy.deliveryDate !== summary.deliveryDate ||
          pregnancy.deliveryMode !== summary.deliveryMode ||
          pregnancy.deliveryOutcome !== summary.deliveryOutcome))
    if (behind) await repos.pregnancies.update(existing.pregnancyId, summary, ctx)
    await closeCpnPathwayForPregnancy(
      db,
      repos,
      existing.patientId,
      existing.pregnancyId,
      'delivered',
      ctx,
      deliveredAt,
    )
  }
  // The labour encounter that carried the partogram ends with the birth — history stays readable
  // on the finished visit; leaving it in-progress would look like an open consultation forever.
  if (existing.encounterId) {
    const enc = await repos.encounters.get(existing.encounterId)
    if (enc?.status === 'in-progress') {
      await finishEncounter(db, repos, existing.encounterId, deliveredAt, ctx)
    }
  }

  return repos.deliveries.update(
    deliveryId,
    {
      status: 'completed',
      deliveredAt,
      deliveryMode: input.deliveryMode,
      births: input.births,
      episiotomy: input.episiotomy,
      perinealTear: input.perinealTear,
      placentaDelivery: input.placentaDelivery,
      retainedPlacenta: input.retainedPlacenta,
      estimatedBloodLossMl: input.estimatedBloodLossMl,
      complications: input.complications,
      attendantId: input.attendantId ?? existing.attendantId ?? ctx.userId,
      // `undefined` keeps labour-phase notes; `''` clears them. Using `?? existing.notes` would
      // treat a cleared textarea as a silent no-op — same Art. 16 trap as patient optional fields.
      notes: input.notes !== undefined ? input.notes : existing.notes,
    },
    ctx,
  )
}

export interface RegisterNewbornInput {
  deliveryId: string
  /** Which baby of this labour (matches `BirthRecord.order`). */
  birthOrder: number
  family: string
  given: string[]
  gender: AdministrativeGender
  /** Birth date 'YYYY-MM-DD'. Defaults to the delivery date. */
  birthDate?: string
}

/**
 * Creates the baby's own patient record and links it both ways.
 *
 * A newborn is a patient, not a field on their mother: they need a chart, a growth curve and an
 * immunisation booklet from day one. This creates a real `Patient` with `motherId` set, and
 * writes the id back onto the matching `BirthRecord` so either record can find the other.
 *
 * Only for a live birth: a stillbirth stays on the delivery and must not get a patient chart,
 * an appointment queue or a vaccination schedule.
 */
export async function registerNewborn(
  _db: KenelafiaDB,
  repos: Repositories,
  input: RegisterNewbornInput,
  ctx: WriteContext,
): Promise<{ newborn: Patient; delivery: Delivery }> {
  assertPermissionForContext(ctx, 'patient:write')
  const delivery = await repos.deliveries.get(input.deliveryId)
  if (!delivery) throw new EntityNotFoundError('Delivery', input.deliveryId)

  const births = delivery.births ?? []
  const birth = births.find((b) => b.order === input.birthOrder)
  if (!birth) {
    throw new EntityNotFoundError('BirthRecord', `${input.deliveryId}#${input.birthOrder}`)
  }
  if (birth.outcome !== 'live-birth') {
    throw new InvalidBirthRecordsError(['a stillbirth does not get a patient record'])
  }
  if (birth.newbornPatientId) {
    throw new InvalidBirthRecordsError([`birth ${input.birthOrder} already has a patient record`])
  }

  // The chart and the link are two writes. The chart's id comes from the birth, so registering
  // again after a cut between them finds the chart already made instead of making a second one.
  const id = await deterministicUuid(ctx.siteId, 'newborn', input.deliveryId, String(input.birthOrder))
  const birthDate =
    input.birthDate ?? (delivery.deliveredAt ? localCalendarDate(delivery.deliveredAt) : todayLocalIso())
  const newborn =
    (await repos.patients.getIncludingDeleted(id)) ??
    (await repos.patients.create(
      {
        id,
        family: input.family,
        given: input.given,
        gender: input.gender,
        birthDate,
        birthDatePrecision: 'day',
        birthDateEstimated: false,
        motherId: delivery.patientId,
      },
      ctx,
    ))

  const updated = await repos.deliveries.update(
    input.deliveryId,
    {
      births: births.map((b) =>
        b.order === input.birthOrder ? { ...b, newbornPatientId: newborn.id } : b,
      ),
    },
    ctx,
  )
  return { newborn, delivery: updated }
}

async function hydrateAll(repos: Repositories, rows: readonly Delivery[]): Promise<Delivery[]> {
  return repos.deliveries.hydrateRows(rows)
}

/** Women currently in labour — the labour-ward board. Longest-labouring first. */
export async function listActiveLabors(db: KenelafiaDB, repos: Repositories): Promise<Delivery[]> {
  const rows = await db.deliveries.where('[del+status]').equals([0, 'in-labor']).toArray()
  return (await hydrateAll(repos, rows)).sort((a, b) =>
    (a.laborOnsetAt ?? '') < (b.laborOnsetAt ?? '') ? -1 : 1,
  )
}

/** Delivery history for a woman (merged aliases included), most recent first. */
export async function listPatientDeliveries(
  db: KenelafiaDB,
  repos: Repositories,
  patientId: string,
): Promise<Delivery[]> {
  const aliasIds = await mergedAliasIds(db, patientId)
  const rows = (
    await Promise.all(
      aliasIds.map((id) => db.deliveries.where('[del+patientId]').equals([0, id]).toArray()),
    )
  ).flat()
  return (await hydrateAll(repos, rows)).sort((a, b) =>
    (a.deliveredAt ?? a.laborOnsetAt ?? '') < (b.deliveredAt ?? b.laborOnsetAt ?? '') ? 1 : -1,
  )
}
