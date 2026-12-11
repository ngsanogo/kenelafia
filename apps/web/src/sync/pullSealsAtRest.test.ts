import { describe, expect, it } from 'vitest'
import Dexie from 'dexie'
import { mergePayloadFieldAware } from '@kenelafia/api-contract'
import { openDb } from '@/repo/db/schema'
import { makeRepositories } from '@/repo/repositories'
import { SessionKeyProvider } from '@/repo/keyProvider'
import { generateDek, importDek } from '@/core/keyvault'
import type { WriteContext } from '@/repo/repository'
import { toWireChange } from './enroll'
import { pullEntityType } from './pull'

/**
 * A replicated record must be as sealed at rest as one written locally.
 *
 * The push wire and the server store carry the full payload; the server strips its pull
 * responses back to clearKeys + `enc`. The client-side strip exercised here is the defense in
 * depth behind that: whatever a server sends — full-fidelity, buggy, or hostile — no sealed-domain
 * cleartext may reach the workstation disk beside an envelope.
 */

const ctx: WriteContext = { siteId: 's1', deviceId: 'dev-A', userId: 'u1', role: 'ItAdmin' }

/** Pull options serving one page holding `payload` — the real pull path, no server. */
function serving(payload: Record<string, unknown>) {
  const fetchFn = (() =>
    Promise.resolve({
      ok: true,
      json: () => Promise.resolve({ entities: [payload] }),
    })) as unknown as typeof fetch
  return { baseUrl: 'http://test', token: 'tok', fetchFn }
}

/** Full-fidelity payload after create + update — what the server stores. */
async function serverPayloadAfterAnUpdate(dek: CryptoKey, dbName: string) {
  const db = openDb(dbName)
  const kp = new SessionKeyProvider()
  kp.setDek(dek)
  const repos = makeRepositories(db, kp)
  const patient = await repos.patients.create(
    {
      family: 'Diallo',
      given: ['Awa'],
      gender: 'female',
      birthDate: '1990-01-01',
      birthDatePrecision: 'day',
      birthDateEstimated: false,
      phone: '00700000',
    } as never,
    ctx,
  )
  const created = (await db.changeLog.toArray()).find((e) => e.op === 'create')!
  let payload = { ...(await toWireChange(created, dek)).patch } as Record<string, unknown>
  await repos.patients.update(patient.id, { phone: '00543210', family: 'Konate' }, ctx)
  const updated = (await db.changeLog.toArray()).find((e) => e.op === 'update')!
  const wire = await toWireChange(updated, dek)
  payload = mergePayloadFieldAware(payload as never, wire.patch, wire.hlc)
  return { payload, patientId: patient.id, db }
}

describe('a pulled record is sealed at rest like a local one', () => {
  it('stores no sealed field in cleartext, and stays readable through the envelope', async () => {
    const dek = await importDek(generateDek())
    const stamp = Date.now()
    const { payload, patientId, db: dbA } = await serverPayloadAfterAnUpdate(dek, `seal-rest-a-${stamp}`)
    const dbB = openDb(`seal-rest-b-${stamp}`)
    const kpB = new SessionKeyProvider()
    kpB.setDek(dek)
    const reposB = makeRepositories(dbB, kpB)

    try {
      // Witness: the inbound payload really carries sealed-domain cleartext (the server-store
      // shape) — otherwise the strip below would be proven against an empty threat.
      expect(payload.family).toBe('Konate')
      expect(payload.phone).toBe('00543210')
      expect(payload.enc).toBeDefined()

      expect((await pullEntityType(dbB, 'Patient', serving(payload))).applied).toBe(1)

      const raw = (await dbB.patients.get(patientId)) as unknown as Record<string, unknown>
      for (const sealed of ['family', 'given', 'phone', 'birthDate', 'familyNormalized']) {
        expect(raw[sealed], `sealed field ${sealed} stored in cleartext`).toBeUndefined()
      }
      expect(raw.enc).toBeDefined()
      expect(raw.readableId).toBeDefined()

      const read = (await reposB.patients.get(patientId)) as unknown as Record<string, unknown>
      expect(read.family).toBe('Konate')
      expect(read.phone).toBe('00543210')
    } finally {
      dbA.close()
      dbB.close()
      await Dexie.delete(dbA.name)
      await Dexie.delete(dbB.name)
    }
  })

  it('leaves the payload of an UNSEALED kind untouched — there the cleartext IS the record', async () => {
    // `User` carries no envelope (`ENTITY_SECURITY`), so the strip is conditioned on `enc` being
    // present: stripping its cleartext would erase the record instead of protecting it.
    const db = openDb(`seal-rest-plain-${Date.now()}`)
    try {
      const user = {
        id: '11111111-1111-4111-8111-111111111111',
        kind: 'User',
        siteId: 's1',
        originDeviceId: 'dev-A',
        version: 1,
        createdAt: '2026-01-01T00:00:00.000Z',
        createdBy: 'u1',
        createdDevice: 'dev-A',
        updatedAt: '2026-01-01T00:00:00.000Z',
        updatedBy: 'u1',
        updatedDevice: 'dev-A',
        updatedAtHlc: '000000001700000:00001:dev-A',
        deletedAt: null,
        del: 0,
        schemaVersion: 1,
        name: 'Awa Traoré',
        username: 'atraore',
        role: 'Physician',
      }
      expect((await pullEntityType(db, 'User', serving(user))).applied).toBe(1)
      const raw = (await db.users.get(user.id)) as unknown as Record<string, unknown>
      expect(raw.name).toBe('Awa Traoré')
      expect(raw.username).toBe('atraore')
    } finally {
      db.close()
      await Dexie.delete(db.name)
    }
  })
})
