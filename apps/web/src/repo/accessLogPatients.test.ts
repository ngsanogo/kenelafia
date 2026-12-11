import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { Patient } from '@kenelafia/domain/entities'
import { openDb, type KenelafiaDB } from '@/repo/db/schema'
import { PatientIndex } from '@/repo/patientIndex'
import type { Repositories } from '@/repo/repositories'
import Dexie from 'dexie'
import { journalPatientNames } from './accessLogPatients'

const person = (id: string, family: string, given: string, extra: Partial<Patient> = {}) =>
  ({ id, kind: 'Patient', family, given: [given], readableId: `R-${id}`, del: 0, ...extra }) as Patient

let counter = 0
let dbName: string
let db: KenelafiaDB
beforeEach(() => {
  dbName = `test-journal-names-${counter++}`
  db = openDb(dbName)
})
afterEach(async () => {
  db.close()
  await Dexie.delete(dbName)
})

const noRepos = {} as Repositories

describe('journalPatientNames', () => {
  it('names a record with its number, and answers nothing for an id that is not one', async () => {
    const index = new PatientIndex()
    index.replaceAll([person('p1', 'Konaté', 'Awa')])

    const nameOf = await journalPatientNames(db, noRepos, index)

    expect(nameOf('p1')).toBe('Konaté Awa (R-p1)')
    expect(nameOf('someone-else')).toBeUndefined()
  })

  it('names a merged record after the one it ended up in, and survives a loop', async () => {
    const index = new PatientIndex()
    index.replaceAll([person('final', 'Konaté', 'Awa')])
    const merged = (id: string, into: string) =>
      person(id, 'Doublon', 'Awa', { del: 1, deletedAt: '2026-01-01T00:00:00.000Z', mergedInto: into })
    await db.patients.bulkAdd([
      merged('first', 'second'),
      merged('second', 'final'),
      merged('loop-a', 'loop-b'),
      merged('loop-b', 'loop-a'),
    ])

    const nameOf = await journalPatientNames(db, noRepos, index)

    expect(nameOf('first')).toBe('Konaté Awa (R-final)')
    expect(nameOf('loop-a')).toBeUndefined()
  })

  it('reads the records themselves while the in-memory index is closed', async () => {
    const repos = {
      patients: { listActive: async () => [person('p1', 'Konaté', 'Awa')] },
    } as unknown as Repositories

    const nameOf = await journalPatientNames(db, repos, new PatientIndex())

    expect(nameOf('p1')).toBe('Konaté Awa (R-p1)')
  })
})
