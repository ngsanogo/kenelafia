import type { KenelafiaDB } from '@/repo/db/schema'
import type { Repositories } from '../repositories'
import type { WriteContext } from '../repository'
import type { Tariff, TariffCategory } from '@kenelafia/domain/entities'
import { assertPermissionForContext } from '@kenelafia/api-contract'
import { BillingError } from '@kenelafia/domain/errors'
import { isValidAmount } from '@kenelafia/domain/billing'
import { DEFAULT_TARIFFS } from '@kenelafia/domain/billingCatalog'
import { facilityCurrency } from '@/repo/siteSettings'

// ── Tariff catalog ──────────────────────────────────────────────────────

export interface CreateTariffInput {
  code: string
  label: string
  category: TariffCategory
  priceXof: number
}

/** Validates a tariff price (integer ≥ 0) — otherwise `BillingError('invalid-amount')`. */
function assertValidPrice(priceXof: number): void {
  if (!isValidAmount(priceXof)) {
    throw new BillingError('invalid-amount', `Invalid price: ${priceXof} (integer ≥ 0 expected).`)
  }
}

/** Creates a site tariff in the grid. RBAC `billing:tariffs`. */
export async function createTariff(
  _db: KenelafiaDB,
  repos: Repositories,
  input: CreateTariffInput,
  ctx: WriteContext,
): Promise<Tariff> {
  assertPermissionForContext(ctx, 'billing:tariffs')
  assertValidPrice(input.priceXof)
  return repos.tariffs.create(
    {
      code: input.code.trim(),
      label: input.label.trim(),
      category: input.category,
      priceXof: input.priceXof,
      active: true,
    },
    ctx,
  )
}

/** Updates a tariff label / price / category. RBAC `billing:tariffs`. */
export async function updateTariff(
  _db: KenelafiaDB,
  repos: Repositories,
  tariffId: string,
  patch: Partial<Pick<Tariff, 'label' | 'priceXof' | 'category' | 'active'>>,
  ctx: WriteContext,
): Promise<Tariff> {
  assertPermissionForContext(ctx, 'billing:tariffs')
  if (patch.priceXof != null) assertValidPrice(patch.priceXof)
  return repos.tariffs.update(tariffId, patch, ctx)
}

/** Removes a tariff from entry (kept for invoice history). RBAC `billing:tariffs`. */
export async function deactivateTariff(
  db: KenelafiaDB,
  repos: Repositories,
  tariffId: string,
  ctx: WriteContext,
): Promise<Tariff> {
  return updateTariff(db, repos, tariffId, { active: false }, ctx)
}

/**
 * Lists tariffs (active only by default), sorted by category then label. Must hydrate before
 * filtering on `active`: only `code` and `category` stay cleartext (`sealOptions.ts`), so filtering
 * the raw row would filter ciphertext and silently drop every tariff.
 */
export async function listTariffs(
  db: KenelafiaDB,
  repos: Repositories,
  opts: { includeInactive?: boolean } = {},
): Promise<Tariff[]> {
  const rows = await db.tariffs.where('del').equals(0).toArray()
  const hydrated = await repos.tariffs.hydrateRows(rows)
  const tariffs = hydrated.filter((t): t is Tariff => t != null)
  const filtered = opts.includeInactive ? tariffs : tariffs.filter((t) => t.active)
  return filtered.sort((a, b) =>
    a.category !== b.category
      ? a.category.localeCompare(b.category)
      : a.label.localeCompare(b.label, 'fr'),
  )
}

/**
 * Seeds the default tariff grid if a `code` does not exist yet. IDEMPOTENT (never overwrites an
 * existing tariff, active or not) → replayable without duplicates. RBAC `billing:tariffs`.
 * Its prices are orders of magnitude in CFA francs: a facility that counts in another currency gets
 * the acts with a price of zero, to fill in.
 * Returns the number of tariffs created.
 */
export async function seedDefaultTariffs(
  db: KenelafiaDB,
  repos: Repositories,
  ctx: WriteContext,
): Promise<number> {
  assertPermissionForContext(ctx, 'billing:tariffs')
  const existing = await db.tariffs.where('del').equals(0).toArray()
  const known = new Set(existing.map((t) => t.code))
  const inFrancs = ['XOF', 'XAF'].includes(await facilityCurrency(db))
  let created = 0
  for (const t of DEFAULT_TARIFFS) {
    if (known.has(t.code)) continue
    await repos.tariffs.create({ ...t, ...(inFrancs ? {} : { priceXof: 0 }), active: true }, ctx)
    created++
  }
  return created
}
