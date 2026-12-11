import type { KenelafiaDB } from '@/repo/db/schema'
import type { Repositories } from './repositories'
import type { WriteContext } from './repository'
import type { Pregnancy } from '@kenelafia/domain/entities'
import { EntityNotFoundError } from '@kenelafia/domain/errors'
import {
  DEFAULT_GESTATION_DAYS,
  estimatedDueDate,
  gestationalAge,
  lmpFromReportedDelivery,
  type GestationalAge,
} from '@/clinical/obstetric'
import { mergedAliasIds } from './patients'
import { assertPermissionForContext } from '@kenelafia/api-contract'
import { closeCpnPathwayForPregnancy, type CpnPathwayCloseKind } from './programs'

/**
 * Pregnancy lifecycle (EpisodeOfCare). `lmp` is the single source of truth for timing; `edd` and
 * gestational age are derived, never entered. Invariant: at most one ongoing pregnancy per patient.
 * Maps to EpisodeOfCare: `period.start` = lmp, status tracked until closure (delivery / abortion).
 */

export class OngoingPregnancyExistsError extends Error {
  readonly code = 'ONGOING_PREGNANCY_EXISTS'
  constructor(readonly patientId: string) {
    super('This patient already has an ongoing pregnancy. Close it before opening a new one.')
    this.name = 'OngoingPregnancyExistsError'
  }
}

/** Opening a pregnancy with neither/both timing inputs, or a reported delivery that is not usable. */
export class PregnancyEntryError extends Error {
  readonly code = 'PREGNANCY_ENTRY_INVALID'
  constructor(message: string) {
    super(message)
    this.name = 'PregnancyEntryError'
  }
}

export interface OpenPregnancyInput {
  /** Certain LMP 'YYYY-MM-DD' for a current pregnancy. Omit when entering a reported past delivery. */
  lmp?: string
  lmpCertain?: boolean
  /**
   * Retrospective entry: a delivery the patient reports, with no card. Mutually exclusive with
   * `lmp` — the LMP is derived from it and the pregnancy opens already `completed`.
   */
  reportedDelivery?: {
    deliveryDate: string // reported delivery date 'YYYY-MM-DD'
    weeksAtDelivery: number // gestational age reached, in weeks (20–45)
    daysAtDelivery?: number // extra days on top of the weeks (0–6)
  }
  gravida?: number
  para?: number
  abortions?: number
  stillbirths?: number
  livingChildren?: number
  termBirths?: number
  pretermBirths?: number
  priorCesarean?: boolean
  fetuses?: number
  gestationDays?: number // term convention (default WHO 280 d)
}

export interface ClosePregnancyInput {
  outcome: PregnancyOutcome
  deliveryDate?: string
  deliveryMode?: string
  deliveryOutcome?: string
  deliveryNotes?: string
}

/** Active pregnancies for a patient and records merged into her (union by alias). */
async function activePregnanciesAcrossAliases(db: KenelafiaDB, patientId: string): Promise<Pregnancy[]> {
  const aliasIds = await mergedAliasIds(db, patientId)
  return (
    await Promise.all(
      aliasIds.map((id) => db.pregnancies.where('[del+patientId]').equals([0, id]).toArray()),
    )
  ).flat()
}

/** Stable pregnancy order: most recent first (by LMP), tie-break by id. */
function byLmpDesc(a: Pregnancy, b: Pregnancy): number {
  const al = a.lmp ?? ''
  const bl = b.lmp ?? ''
  if (al !== bl) return al < bl ? 1 : -1
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0
}

/**
 * Is there an ongoing pregnancy — existence check, without decryption.
 *
 * `status` is cleartext at rest (`sealOptions.ts`), so this needs no crypto, unlike
 * `getCurrentPregnancy`. That matters where a hydrating read is forbidden: decrypting yields to the
 * event loop and would auto-commit an in-flight Dexie rw transaction.
 */
async function hasOngoingPregnancy(db: KenelafiaDB, patientId: string): Promise<boolean> {
  return (await activePregnanciesAcrossAliases(db, patientId)).some((p) => p.status === 'ongoing')
}

/**
 * Patient's ongoing pregnancy (invariant: at most one per record).
 *
 * `repos` is required: only `patientId` and `status` are cleartext (`sealOptions.ts`); `lmp`, `edd`,
 * `gravida`, `para`… are sealed. Rows must be hydrated before `byLmpDesc` sorts by `lmp`, or every
 * raw row compares `'' vs ''`.
 */
export async function getCurrentPregnancy(
  db: KenelafiaDB,
  repos: Repositories,
  patientId: string,
): Promise<Pregnancy | undefined> {
  const rows = (await activePregnanciesAcrossAliases(db, patientId)).filter(
    (p) => p.status === 'ongoing',
  )
  const ongoing = (await repos.pregnancies.hydrateRows(rows)).filter((p): p is Pregnancy => p != null)
  // A merge of two records that each had an ongoing pregnancy can leave two; pick the most recent
  // LMP deterministically.
  return ongoing.sort(byLmpDesc)[0]
}

/** All active pregnancies for a patient (merge aliases included), most recent first. */
export async function listPregnancies(
  db: KenelafiaDB,
  repos: Repositories,
  patientId: string,
): Promise<Pregnancy[]> {
  const rows = await activePregnanciesAcrossAliases(db, patientId)
  const hydrated = (await repos.pregnancies.hydrateRows(rows)).filter((p): p is Pregnancy => p != null)
  return hydrated.sort(byLmpDesc)
}

/**
 * Opens a pregnancy. Enforces "single ongoing pregnancy" within the transaction (check and creation
 * share the transaction → no race). EDD derived immediately.
 */
export async function openPregnancy(
  db: KenelafiaDB,
  repos: Repositories,
  patientId: string,
  input: OpenPregnancyInput,
  ctx: WriteContext,
): Promise<Pregnancy> {
  assertPermissionForContext(ctx, 'clinical:write')
  if (input.reportedDelivery && input.lmp != null) {
    throw new PregnancyEntryError('Provide either a certain LMP or a reported delivery, not both.')
  }
  // Resolved once, then both derived from and recorded — reading the setting twice would let the
  // stored convention drift from the date it actually produced.
  const gestationDays = input.gestationDays ?? DEFAULT_GESTATION_DAYS
  const history = {
    gravida: input.gravida,
    para: input.para,
    abortions: input.abortions,
    stillbirths: input.stillbirths,
    livingChildren: input.livingChildren,
    termBirths: input.termBirths,
    pretermBirths: input.pretermBirths,
    priorCesarean: input.priorCesarean,
    fetuses: input.fetuses ?? 1,
  }

  // Retrospective entry: a past delivery with no card, so the LMP is reconstructed and never
  // certain. It opens already `completed`, so unlike a current pregnancy it never conflicts with
  // an ongoing one.
  if (input.reportedDelivery) {
    const { deliveryDate, weeksAtDelivery, daysAtDelivery } = input.reportedDelivery
    const lmp = lmpFromReportedDelivery(deliveryDate, weeksAtDelivery, daysAtDelivery)
    if (lmp == null) {
      throw new PregnancyEntryError(
        `Reported delivery is not obstetrically usable (${weeksAtDelivery}w${daysAtDelivery ?? 0}d).`,
      )
    }
    return repos.pregnancies.create(
      {
        patientId,
        status: 'completed',
        lmp,
        lmpCertain: false, // reconstructed from a recollection — never presented as measured
        edd: estimatedDueDate(lmp, gestationDays),
        eddMethod: 'lmp',
        gestationDays,
        deliveryDate,
        ...history,
      },
      ctx,
    )
  }

  if (input.lmp == null) {
    throw new PregnancyEntryError('A pregnancy needs a certain LMP or a reported delivery.')
  }
  if (await hasOngoingPregnancy(db, patientId)) throw new OngoingPregnancyExistsError(patientId)
  return repos.pregnancies.create(
    {
      patientId,
      status: 'ongoing',
      lmp: input.lmp,
      lmpCertain: input.lmpCertain ?? false,
      edd: estimatedDueDate(input.lmp, gestationDays),
      eddMethod: 'lmp',
      gestationDays,
      ...history,
    },
    ctx,
  )
}

export type PregnancyOutcome = 'completed' | 'aborted' | 'unknown'

/** Closes a pregnancy with optional delivery details, and closes any open CPN pathway with it. */
export async function closePregnancy(
  db: KenelafiaDB,
  repos: Repositories,
  pregnancyId: string,
  input: ClosePregnancyInput,
  ctx: WriteContext,
): Promise<Pregnancy> {
  assertPermissionForContext(ctx, 'clinical:write')
  const p = await repos.pregnancies.get(pregnancyId)
  if (!p) throw new EntityNotFoundError('Pregnancy', pregnancyId)
  // Accueil lost-to-follow-up only looks at active enrolments. Closing the pregnancy
  // without exiting CPN would leave a delivered / interrupted woman on the recall list.
  // The pathway closes first: a cut before the pregnancy's own write leaves it open, and a closed
  // pregnancy has nothing that closes it again.
  const kind: CpnPathwayCloseKind =
    input.outcome === 'completed' ? 'delivered' : input.outcome === 'aborted' ? 'aborted' : 'unknown'
  await closeCpnPathwayForPregnancy(db, repos, p.patientId, pregnancyId, kind, ctx)
  return repos.pregnancies.update(
    pregnancyId,
    {
      status: input.outcome,
      deliveryDate: input.deliveryDate,
      deliveryMode: input.deliveryMode,
      deliveryOutcome: input.deliveryOutcome,
      deliveryNotes: input.deliveryNotes,
    },
    ctx,
  )
}

/** Corrects LMP of an ongoing pregnancy → recalculates derived EDD (never out of sync). */
export async function correctLmp(
  _db: KenelafiaDB,
  repos: Repositories,
  pregnancyId: string,
  lmp: string,
  ctx: WriteContext,
  gestationDays: number = DEFAULT_GESTATION_DAYS,
): Promise<Pregnancy> {
  assertPermissionForContext(ctx, 'clinical:write')
  return repos.pregnancies.update(
    pregnancyId,
    { lmp, edd: estimatedDueDate(lmp, gestationDays), eddMethod: 'lmp', gestationDays },
    ctx,
  )
}

export interface PregnancySummary {
  pregnancy: Pregnancy
  ga: GestationalAge | null // gestational age at reference date
  edd?: string
}

/** Derived view of a pregnancy at a reference date (gestational age + EDD). Pure. */
export function pregnancySummary(pregnancy: Pregnancy, atIso: string): PregnancySummary {
  return {
    pregnancy,
    ga: pregnancy.lmp ? gestationalAge(pregnancy.lmp, atIso) : null,
    edd: pregnancy.edd,
  }
}
