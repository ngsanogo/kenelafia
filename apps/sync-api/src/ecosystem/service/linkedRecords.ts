/**
 * Which records an account holds at each establishment, and which account holds a record, with the
 * establishment's merges followed.
 *
 * A merge deletes the duplicate and moves neither its rows nor the account linked to it. Read by the
 * linked id alone, an account would show the history up to the merge and nothing after, and a chart
 * would say that the patient has no account.
 */
import type pg from 'pg'
import { requirePayloadKeyring } from '../../config.js'
import { withTenant } from '../../db/db.js'
import { openMergeFamilies } from '../../rights/record.js'

export interface LinkedRecord {
  siteId: string
  siteName: string
  /** The record the establishment linked to the account: the one its journal names. */
  patientId: string
  /** The live record it stands for now. */
  recordId: string
  /** Every id its rows may carry. */
  ids: string[]
}

const familiesAt = (pool: pg.Pool, siteId: string) =>
  withTenant(pool, siteId, (client) => openMergeFamilies(client, requirePayloadKeyring(), siteId))

/**
 * The records linked to this account, one line per person at an establishment however many of their
 * duplicates were linked.
 *
 * Where another account holds one of the merged records, the merge says one person and the links say
 * two: the account keeps to the record it was linked to.
 */
export async function linkedRecordsOf(
  pool: pg.Pool,
  personId: string,
  /** The establishments to read; no other is opened. */
  wanted: (siteId: string) => boolean = () => true,
): Promise<LinkedRecord[]> {
  const { rows: links } = await pool.query<{ site_id: string; name: string; patient_id: string }>(
    `SELECT l.site_id, s.name, l.patient_id::text AS patient_id
     FROM patient_links l
     JOIN sites s ON s.id = l.site_id
     WHERE l.person_id = $1
     ORDER BY s.name, l.site_id, l.created_at, l.patient_id`,
    [personId],
  )
  const records: LinkedRecord[] = []
  for (const siteId of new Set(links.map((link) => link.site_id))) {
    if (!wanted(siteId)) continue
    const { survivorOf, withDuplicates } = await familiesAt(pool, siteId)
    const { rows: others } = await pool.query<{ patient_id: string }>(
      `SELECT patient_id::text AS patient_id FROM patient_links WHERE site_id = $1 AND person_id <> $2`,
      [siteId, personId],
    )
    const claimed = new Set(others.map((other) => survivorOf(other.patient_id)))
    const shown = new Set<string>()
    for (const link of links) {
      if (link.site_id !== siteId) continue
      const survivor = survivorOf(link.patient_id)
      const recordId = claimed.has(survivor) ? link.patient_id : survivor
      if (shown.has(recordId)) continue
      shown.add(recordId)
      records.push({
        siteId,
        siteName: link.name,
        patientId: link.patient_id,
        recordId,
        ids: claimed.has(survivor) ? [link.patient_id] : withDuplicates([survivor]),
      })
    }
  }
  return records
}

/** The accounts linked to a record or to one merged with it, the record's own first. */
export async function accountsHolding(
  pool: pg.Pool,
  siteId: string,
  patientId: string,
): Promise<{ personId: string; own: boolean }[]> {
  const { survivorOf, withDuplicates } = await familiesAt(pool, siteId)
  const { rows } = await pool.query<{ person_id: string; own: boolean }>(
    `SELECT person_id, bool_or(patient_id = $2::uuid) AS own FROM patient_links
     WHERE site_id = $1 AND patient_id = ANY($3::uuid[])
     GROUP BY person_id
     ORDER BY own DESC`,
    [siteId, patientId, withDuplicates([survivorOf(patientId)])],
  )
  return rows.map((row) => ({ personId: row.person_id, own: row.own }))
}

/**
 * The account of the person whose chart is open. Null when none is linked, and when merged records
 * are held by different accounts and none of them is this record's: nothing says which is right.
 */
export async function accountOfRecord(
  pool: pg.Pool,
  siteId: string,
  patientId: string,
): Promise<string | null> {
  const holders = await accountsHolding(pool, siteId, patientId)
  return holders[0]?.own || holders.length === 1 ? holders[0].personId : null
}
