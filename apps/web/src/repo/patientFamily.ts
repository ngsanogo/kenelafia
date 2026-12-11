import type { KenelafiaDB } from '@/repo/db/schema'
import type { Patient } from '@kenelafia/domain/entities'
import { MotherLinkError, EntityNotFoundError } from '@kenelafia/domain/errors'
import { evaluateMotherLink } from '@kenelafia/domain/motherLink'
import type { PatientIndex } from './patientIndex'
import type { Repositories } from './repositories'
import type { WriteContext } from './repository'
import { mergedAliasIds, resolveMerged } from './patients'

/**
 * Mother ↔ child navigation, resolved at read through the merge alias set: `mergePatients`
 * never repoints `child.motherId`, so a stored back-pointer would need re-syncing on every
 * link, unlink and merge across every workstation. The forward link is the single source.
 *
 * Writes are fail-closed at two layers: {@link setMotherLink} / {@link clearMotherLink} for
 * intentional callers, and repository `assertWrite` on any Patient update touching `motherId`,
 * so a raw `patients.update({ motherId })` cannot smuggle an impossible link past the journal.
 */

/**
 * The surviving mother record of a patient, or `undefined` if none is linked (or the link is dangling
 * — a mother record that no longer resolves). Follows the merge chain, so a `motherId` pointing at a
 * record later absorbed into another still reaches the survivor.
 *
 * A blank `motherId` (the cleared state, `''`) is treated as no link.
 */
export async function resolveMother(
  repos: Repositories,
  patient: Pick<Patient, 'id' | 'motherId'>,
): Promise<Patient | undefined> {
  const motherId = patient.motherId?.trim()
  if (!motherId) return undefined
  const mother = await resolveMerged(repos, motherId)
  // A record cannot be its own mother, even after a merge folded the two ids together.
  if (!mother || mother.id === patient.id) return undefined
  return mother
}

/**
 * Active children of a mother, most recent birth first. A child counts when its `motherId` resolves
 * to this mother — including through a merge: children may point at any id in the mother's alias set,
 * so we match against `mergedAliasIds`, not the bare id.
 *
 * Reads the in-memory index (already decrypted): `motherId` is sealed, so a raw Dexie scan cannot
 * see it. Deceased children are kept — a death does not sever the parentage.
 */
export async function listChildren(
  db: KenelafiaDB,
  index: PatientIndex,
  motherId: string,
): Promise<Patient[]> {
  const aliases = new Set(await mergedAliasIds(db, motherId))
  return index
    .all()
    .filter((p) => {
      if (p.id === motherId) return false
      const link = p.motherId?.trim()
      return !!link && aliases.has(link)
    })
    .sort((a, b) => (a.birthDate < b.birthDate ? 1 : a.birthDate > b.birthDate ? -1 : 0))
}

/**
 * Links `motherId` as the child's mother after fail-closed plausibility checks.
 * Stores the surviving mother id when the pick resolves through a merge, so the write does not
 * freeze on a tombstone the caregiver just searched past.
 */
export async function setMotherLink(
  repos: Repositories,
  childId: string,
  motherId: string,
  ctx: WriteContext,
): Promise<Patient> {
  const child = await repos.patients.get(childId)
  if (!child) throw new EntityNotFoundError('Patient', childId)

  const trimmed = motherId.trim()
  if (!trimmed) {
    throw new MotherLinkError('not-found', 'Mother link refused: empty mother id (use clearMotherLink).')
  }

  const mother = await resolveMerged(repos, trimmed)
  const verdict = evaluateMotherLink(child, mother)
  if (!verdict.ok) {
    throw new MotherLinkError(verdict.reason, `Mother link refused: ${verdict.reason}.`)
  }

  return repos.patients.update(childId, { motherId: mother!.id }, ctx)
}

/** Clears the mother link (`''` is a real change; `undefined` would be dropped by the repository). */
export async function clearMotherLink(
  repos: Repositories,
  childId: string,
  ctx: WriteContext,
): Promise<Patient> {
  const child = await repos.patients.get(childId)
  if (!child) throw new EntityNotFoundError('Patient', childId)
  return repos.patients.update(childId, { motherId: '' }, ctx)
}
