import { describe, expect, it } from 'vitest'
import Dexie from 'dexie'
import { mergeSealedPayload } from '@kenelafia/api-contract'
import { openDb } from '@/repo/db/schema'
import { makeRepositories } from '@/repo/repositories'
import { SessionKeyProvider } from '@/repo/keyProvider'
import { generateDek, importDek, openRecord } from '@/core/keyvault'
import type { WriteContext } from '@/repo/repository'
import { toWireChange } from './enroll'

/**
 * Why a workstation no longer reads the server's envelope (ADR 0007): the server keeps both field
 * edits, but the envelope is replaced whole and hides one of them. A workstation that does not ask
 * for merged records still reads it. `twoWorkstations.test.ts` pins what the others read. Do not
 * read the clear columns of a local row instead: nothing protects them from tampering on the disk.
 */

const ctxA: WriteContext = { siteId: 's1', deviceId: 'dev-A', userId: 'u1', role: 'ItAdmin' }
const ctxB: WriteContext = { siteId: 's1', deviceId: 'dev-B', userId: 'u2', role: 'ItAdmin' }

describe('the server’s envelope is replaced whole, not merged', () => {
  it('a stale workstation editing ANOTHER field reverts a peer correction on read', async () => {
    // One site DEK — both workstations can open each other's envelopes.
    const dek = await importDek(generateDek())
    const dbA = openDb(`sealed-merge-a-${Date.now()}`)
    const dbB = openDb(`sealed-merge-b-${Date.now()}`)
    const kpA = new SessionKeyProvider()
    const kpB = new SessionKeyProvider()
    kpA.setDek(dek)
    kpB.setDek(dek)
    const reposA = makeRepositories(dbA, kpA)
    const reposB = makeRepositories(dbB, kpB)

    try {
      // A registers the patient; both start from the pulled create patch.
      const patient = await reposA.patients.create(
        {
          family: 'Diallo',
          given: ['Awa'],
          gender: 'female',
          birthDate: '1990-01-01',
          birthDatePrecision: 'day',
          birthDateEstimated: false,
          phone: '00700000',
        } as never,
        ctxA,
      )
      const createEntry = (await dbA.changeLog.toArray()).find((e) => e.op === 'create')!
      const wireCreate = await toWireChange(createEntry, dek)
      let server = { ...wireCreate.patch } as Record<string, unknown>

      // B corrects phone after storing the create patch (as pull would).
      await dbB.table('patients').put({ ...(wireCreate.patch as object) })
      await reposB.patients.update(patient.id, { phone: '00543210' }, ctxB)
      const updateB = (await dbB.changeLog.toArray()).find((e) => e.op === 'update')!
      const wireB = await toWireChange(updateB, dek)
      const afterB = mergeSealedPayload(server as never, wireB.patch, wireB.hlc)
      expect(afterB, 'B correction must apply on the server').not.toBeNull()
      server = afterB!.payload

      // A never pulled B's correction; edits a different field with a later HLC.
      await reposA.patients.update(patient.id, { given: ['Awa', 'Fatoumata'] }, ctxA)
      const updateA = (await dbA.changeLog.toArray()).find((e) => e.op === 'update')!
      const wireA = await toWireChange(updateA, dek)
      expect(wireA.hlc > wireB.hlc, 'A must write after B for this scenario').toBe(true)
      const afterA = mergeSealedPayload(server as never, wireA.patch, wireA.hlc)
      expect(afterA, 'A edit must apply on the server').not.toBeNull()
      server = afterA!.payload

      // Server store: both field edits survive mergeSealedPayload.
      expect(server.phone).toBe('00543210')
      expect(server.given).toEqual(['Awa', 'Fatoumata'])

      const sealed = await openRecord<Record<string, unknown>>(
        dek,
        'Patient',
        patient.id,
        server.enc as never,
      )
      expect(sealed.given).toEqual(['Awa', 'Fatoumata'])
      // Client read: stale `enc` still shows the old phone until re-edit.
      expect(sealed.phone).toBe('00700000')
      const { enc: _enc, ...clear } = server
      expect({ ...clear, ...sealed }.phone).toBe('00700000')
    } finally {
      dbA.close()
      dbB.close()
      await Dexie.delete(dbA.name)
      await Dexie.delete(dbB.name)
    }
  })
})
