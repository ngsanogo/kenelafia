/**
 * Which patients an OMOP surface may carry: the people whose consents, read together across their
 * merged records, make them eligible for research under the domain's own rule
 * (`isEligibleForResearch`: an explicit research permit, and no objection to secondary use —
 * strict opt-in, the health-data rules).
 *
 * The rule is imported, not restated: a local copy could read the research decision alone and
 * export a patient who had objected to secondary use.
 *
 * A person's consents may sit on any record of their merge family: a refusal recorded on a duplicate
 * before the merge still speaks for the person. So consents are grouped by merge root, and the
 * root is the record the export carries.
 *
 * The general research decision only: a study-specific decision (`studyId`) speaks for that study,
 * and these surfaces export for no study in particular.
 */
import type pg from 'pg'
import { isEligibleForResearch } from '@kenelafia/domain/consent'
import type { Consent } from '@kenelafia/domain/entities'
import type { PayloadKeyring } from '../crypto/payloadCrypto.js'
import { mergeRootOf, readMergeParents } from '../rights/record.js'

/**
 * The merge roots (surviving patient ids) whose family's consents permit research.
 *
 * @param rootOf the merge root of a patient id (`mergeRootOf` in `rights/record.ts`); identity when
 *   the site has no merge.
 */
export function researchPermittedPatients(
  consents: readonly Consent[],
  rootOf: (patientId: string) => string,
): Set<string> {
  const byPerson = new Map<string, Consent[]>()
  for (const consent of consents) {
    const person = rootOf(consent.patientId)
    const family = byPerson.get(person)
    if (family) family.push(consent)
    else byPerson.set(person, [consent])
  }
  const permitted = new Set<string>()
  for (const [person, family] of byPerson) {
    if (isEligibleForResearch(family)) permitted.add(person)
  }
  return permitted
}

/**
 * The merge root of every patient of the site, for {@link researchPermittedPatients}. Runs inside
 * the site's tenant context.
 *
 * Refuses when a Patient row will not decrypt: its `mergedInto` is unknown, so a refusal recorded on
 * it could be missed, and an export that might carry an objector is worse than no export.
 */
export async function readMergeRootsForResearch(
  client: pg.PoolClient,
  keyring: PayloadKeyring,
  siteId: string,
): Promise<(patientId: string) => string> {
  const { parentOf, unreadable } = await readMergeParents(client, keyring, siteId)
  if (unreadable > 0) {
    throw new Error(
      `research export: ${unreadable} patient record(s) could not be decrypted, so a refusal on a ` +
        'merged record could be missed; nothing is exported.',
    )
  }
  return mergeRootOf(parentOf)
}
