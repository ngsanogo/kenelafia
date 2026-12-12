import { describe, expect, it } from 'vitest'
import { hydratePatientsById } from './hydratePatients'
import type { Repositories } from '@/repo/repositories'
import type { Patient } from '@kenelafia/domain/entities'

const patient = (id: string, over: Partial<Patient> = {}): Patient =>
  ({ id, family: 'Test', given: ['Pat'], deletedAt: null, ...over }) as Patient

/** A register of these records, and the ids it was asked for. */
function register(...records: Patient[]) {
  const calls: string[] = []
  const getIncludingDeleted = (id: string) => {
    calls.push(id)
    return Promise.resolve(records.find((record) => record.id === id))
  }
  return { repos: { patients: { getIncludingDeleted } } as unknown as Repositories, calls }
}

const deletedAt = '2026-12-01T08:00:00.000Z'

describe('hydratePatientsById', () => {
  it('reads each patient once and skips the unknown', async () => {
    const { repos, calls } = register(patient('a'), patient('b'))
    const map = await hydratePatientsById(repos, ['a', 'b', 'a', 'missing'])
    expect([...map.keys()].sort()).toEqual(['a', 'b'])
    expect(calls.sort()).toEqual(['a', 'b', 'missing'])
  })

  it('answers the record that absorbed the one a row names, under the id of the row', async () => {
    const { repos } = register(
      patient('kept', { family: 'Traoré' }),
      patient('middle', { deletedAt, mergedInto: 'kept' }),
      patient('old', { deletedAt, mergedInto: 'middle' }),
    )
    const map = await hydratePatientsById(repos, ['old', 'kept'])
    expect(map.get('old')?.id).toBe('kept')
    expect(map.get('kept')?.family).toBe('Traoré')
  })

  it('names nobody for a record that was deleted', async () => {
    const { repos } = register(patient('gone', { deletedAt }))
    expect((await hydratePatientsById(repos, ['gone'])).size).toBe(0)
  })
})
