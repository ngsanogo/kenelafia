import type { Patient } from '@kenelafia/domain/entities'
import { MotherLinkError } from '@kenelafia/domain/errors'
import { evaluateMotherLink } from '@kenelafia/domain/motherLink'
import type { WriteAssertContext } from './repository'

/**
 * Fail-closed mother-link gate for Patient create/update.
 *
 * Only runs when the write touches `motherId` — a phone rename on a legacy record with a bad link
 * must not suddenly refuse. Clearing (`''`) is always allowed. The mother row is resolved through
 * `mergedInto` the same way `resolveMerged` does, so a pick that lands on a tombstone is judged
 * against the survivor.
 */
export async function assertPatientMotherLink(ctx: WriteAssertContext<Patient>): Promise<void> {
  const touching =
    ctx.op === 'create'
      ? typeof ctx.next.motherId === 'string' && ctx.next.motherId.trim() !== ''
      : ctx.patchKeys?.has('motherId') === true
  if (!touching) return

  const motherId = typeof ctx.next.motherId === 'string' ? ctx.next.motherId.trim() : ''
  if (!motherId) return

  const mother = await resolveMotherForAssert(ctx, motherId)
  const gender = ctx.next.gender ?? ctx.prev?.gender
  const birthDate = ctx.next.birthDate ?? ctx.prev?.birthDate
  if (gender == null || birthDate == null) {
    // Patient drafts always carry both; refuse rather than evaluate half a child.
    throw new MotherLinkError(
      'not-found',
      'Mother link refused: child gender/birthDate missing on write.',
    )
  }

  const verdict = evaluateMotherLink({ id: ctx.id, gender, birthDate }, mother)
  if (!verdict.ok) {
    throw new MotherLinkError(verdict.reason, `Mother link refused: ${verdict.reason}.`)
  }
}

async function resolveMotherForAssert(
  ctx: WriteAssertContext<Patient>,
  id: string,
): Promise<Patient | undefined> {
  const seen = new Set<string>()
  let currentId = id
  while (!seen.has(currentId)) {
    seen.add(currentId)
    const current = await ctx.getIncludingDeleted(currentId)
    if (!current) return undefined
    if (current.mergedInto) {
      currentId = current.mergedInto
      continue
    }
    return (await ctx.get(currentId)) ?? undefined
  }
  return undefined
}
