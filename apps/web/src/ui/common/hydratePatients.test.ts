import { describe, expect, it } from 'vitest'
import { hydratePatientsById } from './hydratePatients'
import type { Patient } from '@kenelafia/domain/entities'

function fakePatient(id: string): Patient {
  return {
    id,
    family: 'Test',
    given: ['Pat'],
    gender: 'female',
    birthDate: '1990-01-01',
    identifiers: [],
    schemaVersion: 1,
    createdAt: '2020-01-01T00:00:00.000Z',
    updatedAt: '2020-01-01T00:00:00.000Z',
    updatedAtHlc: '0',
    version: 1,
    del: 0,
  } as unknown as Patient
}

describe('hydratePatientsById', () => {
  it('fetches unique ids in parallel and skips misses', async () => {
    const calls: string[] = []
    const get = (id: string): Promise<Patient | undefined> => {
      calls.push(id)
      if (id === 'missing') return Promise.resolve(undefined)
      return Promise.resolve(fakePatient(id))
    }
    const map = await hydratePatientsById(get, ['a', 'b', 'a', 'missing'])
    expect([...map.keys()].sort()).toEqual(['a', 'b'])
    expect(calls.sort()).toEqual(['a', 'b', 'missing'])
  })
})
