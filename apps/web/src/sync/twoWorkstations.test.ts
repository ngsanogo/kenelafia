import { afterEach, describe, expect, it } from 'vitest'
import Dexie from 'dexie'
import {
  applyChange,
  mergedRecordForPull,
  stripSealedCleartext,
  type EntityKind,
  type EntityPayload,
  type StoredEntity,
  type WireChange,
} from '@kenelafia/api-contract'
import { projectPatientForAccess } from '@kenelafia/domain/patientPartition'
import type { Role } from '@kenelafia/api-contract'
import { openDb, type KenelafiaDB } from '@/repo/db/schema'
import { makeRepositories, type Repositories } from '@/repo/repositories'
import { SessionKeyProvider } from '@/repo/keyProvider'
import { generateDek, importDek } from '@/core/keyvault'
import type { WriteContext } from '@/repo/repository'
import { toWireChange } from './enroll'
import { pullEntityType } from './pull'

/**
 * Two workstations, one facility key, and a server that merges with the real rules. Whatever the
 * order in which edits are written and sent, every workstation must end up with the record the
 * server merged (ADR 0007).
 */

/** Merges like the server, numbers what it accepts, and answers a pull like `sync/routes.ts`. */
class Server {
  private readonly rows = new Map<string, { kind: EntityKind; stored: StoredEntity; seq: number }>()
  private last = 0

  push(change: WireChange): void {
    const key = `${change.entityType}:${change.entityId}`
    const existing = this.rows.get(key)?.stored ?? null
    const result = applyChange({ existing, change })
    if (result.outcome !== 'applied') throw new Error(`${result.outcome}: ${result.reason}`)
    // The server stamps again a merge that left the clock where it was.
    const stalled = existing?.updatedAtHlc === result.next.updatedAtHlc
    const updatedAtHlc = stalled
      ? `${String(Number(existing.updatedAtHlc.slice(0, 15)) + 1).padStart(15, '0')}:00001:server`
      : result.next.updatedAtHlc
    const payload = { ...result.next.payload, updatedAtHlc }
    const stored = { ...result.next, updatedAtHlc, payload }
    this.rows.set(key, { kind: change.entityType, stored, seq: ++this.last })
  }

  record(id: string): EntityPayload | undefined {
    return [...this.rows.values()].find((r) => r.stored.payload.id === id)?.stored.payload
  }

  /**
   * `withheld`: a record this role may not read, sent as its clear keys only. `desk`: a patient as
   * the front desk gets it, the identity half and never an envelope.
   */
  options(withheld: ReadonlySet<string> = new Set(), desk = false) {
    const fetchFn = ((input: string | URL | Request) => {
      const url = new URL(input instanceof Request ? input.url : input)
      const kind = url.pathname.split('/').at(-1) as EntityKind
      const numbered = url.searchParams.has('sinceSeq')
      const merged = numbered && url.searchParams.get('merged') === '1'
      const rows = [...this.rows.values()]
        .filter((r) => r.kind === kind && r.seq > Number(url.searchParams.get('sinceSeq') ?? 0))
        .sort((a, b) => a.seq - b.seq)
      const entities = rows.map(({ stored }) => {
        const payload = desk
          ? (projectPatientForAccess(stored.payload, DESK_ACCESS) as EntityPayload)
          : stored.payload
        const stripped = stripSealedCleartext(kind, payload)
        if (withheld.has(payload.id)) {
          const { enc: _enc, ...stub } = stripped
          return stub
        }
        return merged ? mergedRecordForPull(kind, payload) : stripped
      })
      const changeSeqs = Object.fromEntries(rows.map((r) => [r.stored.payload.id, r.seq]))
      const answer = {
        entities,
        ...(numbered ? { changeSeqs } : {}),
        ...(merged ? { merged } : {}),
      }
      return Promise.resolve(new Response(JSON.stringify(answer)))
    }) as typeof fetch
    return { baseUrl: 'http://test', token: 'tok', fetchFn }
  }
}

const DESK_ACCESS = { identity: true, clinical: false }

const open: KenelafiaDB[] = []
let counter = 0

interface Workstation {
  db: KenelafiaDB
  repos: Repositories
  keyProvider: SessionKeyProvider
  ctx: WriteContext
  send: (server: Server, adapt?: (change: WireChange) => WireChange) => Promise<void>
  receive: (server: Server, kind?: EntityKind, withheld?: ReadonlySet<string>) => Promise<void>
}

function workstation(name: string, dek: CryptoKey, role: Role = 'Physician'): Workstation {
  const db = openDb(`two-workstations-${name}-${counter++}`)
  open.push(db)
  const keyProvider = new SessionKeyProvider()
  keyProvider.setDek(dek)
  const repos = makeRepositories(db, keyProvider)
  return {
    db,
    repos,
    keyProvider,
    ctx: { siteId: 's1', deviceId: `dev-${name}`, userId: `user-${name}`, role },
    async send(server, adapt = (change) => change) {
      const unsent = await db.changeLog.where('syncState').equals('pending').sortBy('seq')
      for (const entry of unsent) {
        server.push(adapt(await toWireChange(entry, dek)))
        await db.changeLog.update(entry.seq!, { syncState: 'acked' })
      }
    },
    async receive(server, kind = 'Patient', withheld) {
      await pullEntityType(db, kind, { ...server.options(withheld), keyProvider })
    },
  }
}

afterEach(async () => {
  for (const db of open.splice(0)) {
    db.close()
    await Dexie.delete(db.name)
  }
})

/** Well-formed, but sealed under no key of ours. */
const BAD_ENVELOPE = { iv: 'AAAAAAAAAAAAAAAA', ct: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAA' }

const facilityKey = async () => importDek(generateDek())
const pause = () => new Promise((resolve) => setTimeout(resolve, 5))

async function newPatient(w: Workstation) {
  return w.repos.patients.create(
    {
      family: 'Diallo',
      given: ['Awa'],
      gender: 'female',
      birthDate: '1990-01-01',
      birthDatePrecision: 'day',
      birthDateEstimated: false,
      phone: '00700000',
      occupation: 'before',
    },
    w.ctx,
  )
}

describe('two workstations converge on what the server merged', () => {
  it('keeps both edits when one workstation was offline on an old copy', async () => {
    const dek = await facilityKey()
    const [a, b, server] = [workstation('a', dek), workstation('b', dek), new Server()]
    const { id } = await newPatient(a)
    await a.send(server)
    await b.receive(server)

    await b.repos.patients.update(id, { phone: '00543210' }, b.ctx)
    await b.send(server)
    await pause()
    await a.repos.patients.update(id, { occupation: 'after' }, a.ctx)
    await a.send(server)
    await a.receive(server)
    await b.receive(server)

    for (const w of [a, b]) {
      const read = await w.repos.patients.get(id)
      expect(read).toMatchObject({ phone: '00543210', occupation: 'after' })
    }
  })

  it('keeps an edit that was written first and sent last', async () => {
    const dek = await facilityKey()
    const [a, b, server] = [workstation('a', dek), workstation('b', dek), new Server()]
    const { id } = await newPatient(a)
    await a.send(server)
    await b.receive(server)

    await a.repos.patients.update(id, { occupation: 'after' }, a.ctx)
    await pause()
    await b.repos.patients.update(id, { phone: '00543210' }, b.ctx)
    await b.send(server)
    await a.send(server)
    await a.receive(server)
    await b.receive(server)

    for (const w of [a, b]) {
      const read = await w.repos.patients.get(id)
      expect(read).toMatchObject({ phone: '00543210', occupation: 'after' })
    }
  })

  /** The server keeps no envelope from a role that reads part of the record (`patientChangeForRole`). */
  it('brings the clinicians what the front desk corrected', async () => {
    const dek = await facilityKey()
    const [doctor, desk, server] = [
      workstation('doctor', dek),
      workstation('desk', dek, 'MedicalSecretary'),
      new Server(),
    ]
    const { id } = await newPatient(doctor)
    await doctor.send(server)
    await desk.receive(server)

    await desk.repos.patients.update(id, { phone: '00543210' }, desk.ctx)
    await desk.send(server, (change) => ({
      ...change,
      patch: projectPatientForAccess(change.patch, DESK_ACCESS),
    }))
    await doctor.receive(server)

    expect((await doctor.repos.patients.get(id))?.phone).toBe('00543210')
  })
})

describe('a prescription dispensed from two workstations', () => {
  const line = { medication: 'Paracétamol', dosage: '500 mg', quantity: 20 }

  it('shows the highest dispensed quantity everywhere, whoever sent last', async () => {
    const dek = await facilityKey()
    const [a, b, server] = [workstation('a', dek), workstation('b', dek), new Server()]
    const { id } = await a.repos.prescriptions.create(
      {
        patientId: '11111111-1111-4111-8111-111111111111',
        prescriberId: a.ctx.userId,
        prescribedAt: '2026-01-01T09:00:00.000Z',
        status: 'active',
        lines: [line],
      } as never,
      a.ctx,
    )
    await a.send(server)
    await b.receive(server, 'Prescription')

    const dispense = (w: Workstation, dispensedQuantity: number) =>
      w.repos.prescriptions.update(id, { lines: [{ ...line, dispensedQuantity }] } as never, w.ctx)
    await dispense(b, 15)
    await b.send(server)
    await pause()
    await dispense(a, 5)
    await a.send(server)
    await a.receive(server, 'Prescription')
    await b.receive(server, 'Prescription')

    for (const w of [a, b]) {
      expect((await w.repos.prescriptions.get(id))?.lines[0]).toMatchObject({ dispensedQuantity: 15 })
    }
  })
})

describe('a server copy that is incomplete', () => {
  /** A power cut right after a creation can leave only the envelope to send. */
  it('keeps the whole record, filled from the envelope, and what was merged since', async () => {
    const dek = await facilityKey()
    const [a, b, server] = [workstation('a', dek), workstation('b', dek), new Server()]
    const { id } = await newPatient(a)
    await a.send(server, (change) => ({
      ...change,
      patch: stripSealedCleartext('Patient', change.patch),
    }))
    // What a write keeps in `fieldMeta`, which the strip above prunes with the fields.
    const created = (await a.db.changeLog.toArray())[0]
    server.record(id)!.fieldMeta = Object.fromEntries(
      created.changedFields.map((field) => [field, { hlc: created.hlc, deviceId: created.deviceId }]),
    )
    await b.receive(server)
    expect(await b.repos.patients.get(id)).toMatchObject({ family: 'Diallo', phone: '00700000' })

    await b.repos.patients.update(id, { phone: '00543210' }, b.ctx)
    await b.send(server, (change) => {
      const { enc: _enc, ...patch } = change.patch
      return { ...change, patch }
    })
    await a.receive(server)
    expect(await a.repos.patients.get(id)).toMatchObject({ family: 'Diallo', phone: '00543210' })
  })

  it('does not stop the other records when one envelope cannot be opened', async () => {
    const dek = await facilityKey()
    const [a, b, server] = [workstation('a', dek), workstation('b', dek), new Server()]
    const damaged = await newPatient(a)
    const intact = await newPatient(a)
    await a.send(server, (change) =>
      change.entityId === damaged.id
        ? { ...change, patch: { ...stripSealedCleartext('Patient', change.patch), enc: BAD_ENVELOPE } }
        : change,
    )
    await b.receive(server)

    expect((await b.repos.patients.get(intact.id))?.family).toBe('Diallo')
    expect(await b.db.patients.get(damaged.id)).toMatchObject({ enc: BAD_ENVELOPE })
  })
})

describe('what a workstation writes to its disk', () => {
  /**
   * The stored row without its envelope, where no protected value may be. The envelope's
   * ciphertext is random text: a short value such as "Awa" turns up in it now and then.
   */
  const besideTheEnvelope = (row: object | undefined): string => {
    const { enc: _envelope, ...clear } = (row ?? {}) as Record<string, unknown>
    return JSON.stringify(clear)
  }

  it('seals every protected field of a merged record before storing it', async () => {
    const dek = await facilityKey()
    const [a, b, server] = [workstation('a', dek), workstation('b', dek), new Server()]
    const { id } = await newPatient(a)
    await a.send(server)
    // Witness: the server does hold these fields in clear.
    expect(server.record(id)).toMatchObject({ family: 'Diallo', phone: '00700000' })
    await b.receive(server)

    const row = besideTheEnvelope(await b.db.patients.get(id))
    for (const value of ['Diallo', 'Awa', '00700000', '1990-01-01', 'before']) {
      expect(row).not.toContain(value)
    }
    expect(await b.db.patients.get(id)).toHaveProperty('enc.ct')
    expect((await b.repos.patients.get(id))?.family).toBe('Diallo')
  })

  /** This half comes without an envelope: the workstation used to store it in clear. */
  it('seals the half of a patient the front desk may read', async () => {
    const dek = await facilityKey()
    const [a, desk, server] = [workstation('a', dek), workstation('desk', dek), new Server()]
    const { id } = await newPatient(a)
    await a.send(server)
    const stored = async () => besideTheEnvelope(await desk.db.patients.get(id))

    // Witness: without the facility key, the same pull does leave it in clear.
    await pullEntityType(desk.db, 'Patient', server.options(undefined, true))
    expect(await stored()).toContain('Diallo')

    await pullEntityType(desk.db, 'Patient', {
      ...server.options(undefined, true),
      keyProvider: desk.keyProvider,
    })
    for (const value of ['Diallo', 'Awa', '00700000', '1990-01-01']) {
      expect(await stored()).not.toContain(value)
    }
    expect((await desk.repos.patients.get(id))?.family).toBe('Diallo')
  })

  it('does not seal a record whose content is withheld as if it were whole', async () => {
    const dek = await facilityKey()
    const [a, b, server] = [workstation('a', dek), workstation('b', dek), new Server()]
    const { id } = await newPatient(a)
    await a.send(server)
    await b.receive(server, 'Patient', new Set([id]))

    expect(await b.db.patients.get(id)).toBeDefined()
    expect(await b.db.patients.get(id)).not.toHaveProperty('enc')
  })
})
