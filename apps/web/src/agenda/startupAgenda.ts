/**
 * Facility public agenda bootstrap: same motive/tariff links as demo, without demo patients.
 */
import type { VisitMotive } from '@kenelafia/domain/entities'
import type { KenelafiaDB } from '@/repo/db/schema'
import type { Repositories } from '@/repo/repositories'
import type { WriteContext } from '@/repo/repository'
import { listTariffs, seedDefaultTariffs } from '@/repo/billing'
import { createStandardMotives, listMotives, updateMotive } from '@/repo/visitMotives'

const STARTUP_MOTIVE_TARIFFS: Readonly<Record<string, string>> = {
  consultation: 'CONSULT-GEN',
  'follow-up': 'CONSULT-GEN',
}

export interface StartupAgendaSeed {
  motivesCreated: number
  tariffsCreated: number
  motivesPriced: number
}

/** Idempotent: existing motive/tariff edits stay. */
export async function seedStartupMotivesAndTariffs(
  db: KenelafiaDB,
  repos: Repositories,
  ctx: WriteContext,
  labelOf: (typeId: string) => string,
  options: { priceMotives: boolean },
): Promise<StartupAgendaSeed> {
  const motivesCreated = (await createStandardMotives(repos, labelOf, ctx)).length
  let tariffsCreated = 0
  let motivesPriced = 0
  if (options.priceMotives) {
    tariffsCreated = await seedDefaultTariffs(db, repos, ctx)
    const idOf = new Map((await listTariffs(db, repos)).map((t) => [t.code, t.id]))
    for (const motive of await listMotives(repos)) {
      if (await priceMotiveIfNeeded(repos, ctx, motive, idOf)) motivesPriced++
    }
  }
  return { motivesCreated, tariffsCreated, motivesPriced }
}

async function priceMotiveIfNeeded(
  repos: Repositories,
  ctx: WriteContext,
  motive: VisitMotive,
  idOf: Map<string, string>,
): Promise<boolean> {
  const code = motive.legacyTypeId ? STARTUP_MOTIVE_TARIFFS[motive.legacyTypeId] : undefined
  const tariffId = code ? idOf.get(code) : undefined
  if (!tariffId || motive.tariffId) return false
  await updateMotive(
    repos,
    motive.id,
    {
      label: motive.label,
      durationMinutes: motive.durationMinutes,
      audience: motive.audience,
      practitionerIds: motive.practitionerIds ?? [],
      instructions: motive.instructions ?? '',
      ...(motive.sensitive ? { sensitive: true } : {}),
      ...(motive.programId ? { programId: motive.programId } : {}),
      tariffId,
    },
    ctx,
  )
  return true
}
