/**
 * What the charts say today about texting their patients: who accepts it, and at which number.
 *
 * Asked when a text is planned and again when it leaves: up to two days pass in between, time
 * enough to withdraw a consent or correct a number.
 */
import type pg from 'pg'
import { latestConsentPerPurpose } from '@kenelafia/domain/consent'
import type { Consent } from '@kenelafia/domain/entities'
import { requirePayloadKeyring } from '../../config.js'
import { decryptPayload } from '../../crypto/payloadCrypto.js'
import { loadPatientIdentities } from '../../crypto/identityVault.js'
import { openMergeFamilies } from '../../rights/record.js'

interface ChartContact {
  /** The record that stands for the patient now: theirs, or the one that absorbed it. */
  personId: string
  /** Their latest decision on texts is an explicit yes. */
  consents: boolean
  /** The number on that record; `null` when it holds none. */
  phone: string | null
}

interface ChartContacts {
  of: (patientId: string) => ChartContact
  /** Every id the rows of these patients may carry. */
  ids: readonly string[]
}

/**
 * A merge moves neither the appointments nor the decisions of the duplicate: the decisions noted on
 * every record of a person are read together, and the latest speaks for them.
 */
export async function chartContacts(
  client: pg.PoolClient,
  siteId: string,
  patientIds: readonly string[],
): Promise<ChartContacts> {
  if (patientIds.length === 0) {
    return { of: (id) => ({ personId: id, consents: false, phone: null }), ids: [] }
  }
  const keyring = requirePayloadKeyring()
  const { survivorOf, withDuplicates } = await openMergeFamilies(client, keyring, siteId)
  const people = [...new Set(patientIds.map(survivorOf))]
  const ids = withDuplicates(people)
  const { rows } = await client.query<{ subject_id: string | null; payload: Record<string, unknown> }>(
    `SELECT subject_id, payload FROM entities
      WHERE site_id = $1 AND entity_type = 'Consent' AND deleted_at IS NULL
        AND subject_id = ANY($2::text[])`,
    [siteId, ids],
  )
  const decisions = new Map<string, Consent[]>()
  for (const row of rows) {
    const consent = decryptPayload(keyring, siteId, row.payload) as unknown as Consent
    if (!row.subject_id || consent.purpose !== 'sms-reminders') continue
    const person = survivorOf(row.subject_id)
    decisions.set(person, [...(decisions.get(person) ?? []), consent])
  }
  const consenting = new Set(
    [...decisions].flatMap(([person, consents]) =>
      latestConsentPerPurpose(consents).get('sms-reminders')?.decision === 'permit' ? [person] : [],
    ),
  )
  const identities = await loadPatientIdentities(client, siteId, [...consenting])
  return {
    of: (patientId) => {
      const personId = survivorOf(patientId)
      const phone = identities.get(personId)?.phone
      return {
        personId,
        consents: consenting.has(personId),
        phone: typeof phone === 'string' && phone.trim() !== '' ? phone : null,
      }
    },
    ids,
  }
}
