import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import Dexie from 'dexie'
import type { AccessLogEntry } from '@kenelafia/domain/entities'
import { openDb, type KenelafiaDB } from '@/repo/db/schema'
import { generateDek, importDek } from '@/core/keyvault'
import {
  ACCESS_LOG_PANEL_LIMIT,
  accessLogToCsv,
  listUserPolicyHistory,
  logAccess,
  matchesAccessLogFilter,
  queryAccessLog,
  type AccessLogFilter,
} from './accessLog'

function row(partial: Partial<AccessLogEntry> & Pick<AccessLogEntry, 'action'>): AccessLogEntry {
  return {
    id: partial.id ?? 'e1',
    at: partial.at ?? '2026-11-01T10:00:00.000Z',
    siteId: 'site',
    deviceId: 'dev',
    userId: partial.userId ?? 'u1',
    userName: partial.userName,
    action: partial.action,
    targetId: partial.targetId,
    targetLabel: partial.targetLabel,
    emergency: partial.emergency,
  }
}

let counter = 0
let dbName: string
let db: KenelafiaDB
beforeEach(() => {
  dbName = `test-accesslog-query-${counter++}`
  db = openDb(dbName)
})
afterEach(async () => {
  db.close()
  await Dexie.delete(dbName)
})

/** `count` unrelated record openings, on top of whatever the journal already holds. */
async function busyDays(count: number): Promise<void> {
  await db.accessLog.bulkAdd(
    Array.from({ length: count }, (_, i) =>
      row({ id: `busy-${i}`, action: 'view-record', targetId: 'p-other', userName: 'Dr Diallo' }),
    ),
  )
}

describe('matchesAccessLogFilter', () => {
  it('keeps every row for all, and splits policy / emergency / access', () => {
    const view = row({ action: 'view-record' })
    const policy = row({ action: 'policy-change' })
    const glass = row({ action: 'break-glass', emergency: true })
    const filters: AccessLogFilter[] = ['all', 'access', 'policy', 'emergency']
    expect(filters.map((f) => matchesAccessLogFilter(view, f))).toEqual([true, true, false, false])
    expect(filters.map((f) => matchesAccessLogFilter(policy, f))).toEqual([true, false, true, false])
    expect(filters.map((f) => matchesAccessLogFilter(glass, f))).toEqual([true, false, false, true])
  })
})

describe('queryAccessLog — an empty answer is read as proof, so it must be one', () => {
  it('finds an access older than everything the panel shows', async () => {
    await db.accessLog.add(row({ id: 'old', action: 'view-record', targetId: 'p-konate' }))
    await busyDays(ACCESS_LOG_PANEL_LIMIT * 2 + 1)

    const { rows, more } = await queryAccessLog(db, { patientQuery: 'p-konate' })

    expect(rows.map((r) => r.id)).toEqual(['old'])
    expect(more).toBe(false)
  })

  it('finds who opened a record by the patient’s name, though the entry holds only an id', async () => {
    await db.accessLog.add(row({ id: 'opened', action: 'view-record', targetId: 'p-1' }))
    await busyDays(3)
    const patientNameOf = (id: string) => (id === 'p-1' ? 'Konaté Awa (R-1)' : undefined)

    const { rows } = await queryAccessLog(db, { patientQuery: 'konate', patientNameOf })

    expect(rows.map((r) => [r.id, r.patientName])).toEqual([['opened', 'Konaté Awa (R-1)']])
  })

  it('compares names without accents or case, for the person as for the record', async () => {
    await db.accessLog.bulkAdd([
      row({ id: 'a', action: 'print', userName: 'Dr Traoré', targetLabel: 'Dossier Cissé' }),
      row({ id: 'b', action: 'print', userName: 'Dr Diallo', targetLabel: 'Dossier Ba' }),
    ])

    const byPerson = await queryAccessLog(db, { userQuery: 'TRAORE' })
    const byRecord = await queryAccessLog(db, { patientQuery: 'cisse' })

    expect(byPerson.rows.map((r) => r.id)).toEqual(['a'])
    expect(byRecord.rows.map((r) => r.id)).toEqual(['a'])
  })

  it('shows the newest first, says when older ones match too, and holds them all without a limit', async () => {
    await busyDays(7)

    const page = await queryAccessLog(db, { limit: 3 })
    const exact = await queryAccessLog(db, { limit: 7 })
    const all = await queryAccessLog(db, { limit: Infinity })

    expect(page.rows.map((r) => r.id)).toEqual(['busy-6', 'busy-5', 'busy-4'])
    expect(page.more).toBe(true)
    expect(exact.more).toBe(false)
    expect(all.rows).toHaveLength(7)
    expect(all.more).toBe(false)
  })

  it('refuses to search sealed names without the key, rather than answering that nobody matches', async () => {
    const dek = await importDek(generateDek())
    const actor = { siteId: 'site', deviceId: 'dev', userId: 'u1', userName: 'Dr Traoré' }
    await logAccess(db, { actor, action: 'view-record', targetId: 'p1' }, { getDek: () => dek })

    const unlocked = await queryAccessLog(db, { userQuery: 'traore' }, { getDek: () => dek })

    expect(unlocked.rows).toHaveLength(1)
    await expect(queryAccessLog(db, { userQuery: 'traore' })).rejects.toMatchObject({
      name: 'SealedRecordLockedError',
    })
  })
})

describe('listUserPolicyHistory', () => {
  it('finds a change older than the latest 500 events, newest first, for that person only', async () => {
    const change = (id: string, targetId: string) => row({ id, action: 'policy-change', targetId })
    await db.accessLog.bulkAdd([change('first', 'u-9'), change('other', 'u-8'), change('second', 'u-9')])
    await busyDays(600)

    const history = await listUserPolicyHistory(db, 'u-9')

    expect(history.map((r) => r.id)).toEqual(['second', 'first'])
  })
})

describe('accessLogToCsv', () => {
  it('exports a UTF-8 BOM CSV with the columns a supervisor needs, without the reason', () => {
    const csv = accessLogToCsv([
      {
        ...row({ action: 'print', userId: 'u-doc', userName: 'Dr Konaté', targetId: 'p1' }),
        targetType: 'receipt',
        patientName: 'Diallo Awa (R-1)',
        reason: 'a private reason',
      },
    ])
    expect(csv).toBe(
      '﻿at,action,userId,userName,targetType,targetId,targetLabel,patientName,emergency\n' +
        '2026-11-01T10:00:00.000Z,print,u-doc,Dr Konaté,receipt,p1,,Diallo Awa (R-1),',
    )
  })

  it('a name that starts like a formula is written as text, so no spreadsheet runs it', () => {
    const name = '=HYPERLINK("http://x","click")'
    const csv = accessLogToCsv([{ ...row({ action: 'print', userName: name }), patientName: name }])
    const defused = `"'=HYPERLINK(""http://x"",""click"")"`
    expect(csv.split(defused)).toHaveLength(3)
    expect(csv).not.toContain(',=')
  })
})
