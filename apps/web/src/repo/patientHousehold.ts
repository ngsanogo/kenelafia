import type { HouseholdHousing, Patient } from '@kenelafia/domain/entities'
import { formatPatientName } from '@kenelafia/domain/patientDisplay'
import type { PatientIndex } from './patientIndex'

/**
 * Household grouping, resolved at read from the shared `householdId`: not a stored entity, its
 * members are computed from the key they share (as `patientFamily.ts` derives children from
 * `motherId`). `householdId` is an opaque group UUID with no merge-alias chain: a merge gives the
 * absorbed member's household to a survivor that has none, else the survivor keeps its own.
 *
 * Reads the in-memory index since `householdId` is sealed. Deceased and inactive members are
 * kept: a household is a factual grouping, not the active file.
 */

/** A blank/whitespace `householdId` (the cleared state, `''`) counts as no household. */
function normalizedHousehold(id: string | undefined): string {
  return id?.trim() ?? ''
}

/**
 * Members of a household: the canonical head first, then everyone else by name. Includes every
 * active record whose `householdId` matches, including the anchor patient; empty for a blank id.
 *
 * "Head first" means the one head {@link householdHeadOf} resolves, not every flagged member, so
 * the order agrees with the badge even when two offline stations each flagged their own patient.
 */
export function listHouseholdMembers(index: PatientIndex, householdId: string): Patient[] {
  const hid = normalizedHousehold(householdId)
  if (!hid) return []
  const members = index.all().filter((p) => normalizedHousehold(p.householdId) === hid)
  const head = householdHeadOf(members)
  return members.sort((a, b) => {
    if (head) {
      if (a.id === head.id) return b.id === head.id ? 0 : -1
      if (b.id === head.id) return 1
    }
    // Bare domain name: a member with no declared name sorts on '' (i.e. first after the
    // head), not under the display placeholder — the id tie-break keeps the order stable.
    return cmp(formatPatientName(a).toLowerCase(), formatPatientName(b).toLowerCase()) || cmp(a.id, b.id)
  })
}

/**
 * The head of the household among a member set, or `undefined` if none is designated. Deterministic
 * tie-break (earliest `createdAt`, then id) so two stations that both flagged a head still resolve to
 * one stable answer at read — the write layer never enforces exactly-one-head (see `householdHead` on
 * `Patient`).
 */
export function householdHeadOf(members: readonly Patient[]): Patient | undefined {
  const heads = members.filter((p) => p.householdHead === true)
  if (heads.length === 0) return undefined
  return [...heads].sort((a, b) => cmp(a.createdAt, b.createdAt) || cmp(a.id, b.id))[0]
}

/**
 * The dwelling recorded for a household (§7.3), or `undefined` when none is. Resolved from the
 * one {@link householdHeadOf} head, since the dwelling is an attribute of the household anchored
 * on its reference person, not stored per member — so there is no per-member value to drift.
 */
export function householdHousing(members: readonly Patient[]): HouseholdHousing | undefined {
  return householdHeadOf(members)?.housing
}

/** Total string comparator (0 on equality) for a stable, reproducible sort. */
function cmp(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0
}
