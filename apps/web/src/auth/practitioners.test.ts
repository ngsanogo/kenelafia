import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import Dexie from 'dexie'
import { openDb, type KenelafiaDB } from '@/repo/db/schema'
import { makeRepositories, type Repositories } from '@/repo/repositories'
import { SessionKeyProvider } from '@/repo/keyProvider'
import { generateDek, importDek } from '@/core/keyvault'
import type { WriteContext } from '@/repo/repository'
import { SINGLETON, type SiteSingleton } from '@kenelafia/domain/identity'
import type { ReportSignature } from '@kenelafia/domain/entities'
import { nowIso } from '@/core/clock'
import type { AppRuntime } from '@/app/runtime'
import { ReadGuard } from '@/auth/readGuard'
import { createAppointment } from '@/repo/appointments'
import { defaultAgendaSettings, saveAgenda } from '@/repo/practitionerAgendas'
import {
  defaultPractitionerId,
  encounterPractitionerName,
  filterAppointmentsByPractitioner,
  listBookablePractitioners,
  listClinicians,
  listStaff,
  professionalNumber,
  signatoryNumbers,
  staffName,
} from './practitioners'

let db: KenelafiaDB
let repos: Repositories
let rt: AppRuntime
let counter = 0
let patientId: string

const ctx: WriteContext = { siteId: 'site-1', deviceId: 'device-1', userId: 'user-1', role: 'Physician' }

beforeEach(async () => {
  db = openDb(`test-practitioners-${counter++}`)
  // Repositories built WITH a DEK — as in production. Without a key, the repo writes in CLEARTEXT
  // (repository.ts:308): every sealed field is read back from the raw row, so the suite would stay
  // green on broken code.
  const kp = new SessionKeyProvider()
  kp.setDek(await importDek(generateDek()))
  // Read as a desk member would: the account rows are `admin:users`, which the desk does not hold.
  const readGuard = new ReadGuard()
  readGuard.set({ kind: 'session', ctx: { role: 'MedicalSecretary' } })
  repos = makeRepositories(db, kp, readGuard)
  rt = { db, repos, readGuard } as unknown as AppRuntime
  const site: SiteSingleton = {
    key: SINGLETON.site,
    siteId: ctx.siteId,
    name: 'CSCOM',
    codePrefix: 'CSK',
    createdAt: nowIso(),
    enrolledBy: ctx.userId,
  }
  await db.singletons.put(site)
  await repos.users.create(
    { id: 'user-1', name: 'Dr A', username: 'dra', role: 'Physician' },
    { ...ctx, userId: 'user-1' },
  )
  await repos.users.create(
    { id: 'user-2', name: 'SF B', username: 'sfb', role: 'Midwife' },
    { ...ctx, userId: 'user-1' },
  )
  await repos.users.create(
    { id: 'user-3', name: 'Caisse C', username: 'caissec', role: 'Cashier' },
    { ...ctx, userId: 'user-1' },
  )
  await repos.users.create(
    { id: 'user-4', name: 'Accueil D', username: 'accueild', role: 'MedicalSecretary' },
    { ...ctx, userId: 'user-1' },
  )
  await repos.users.create(
    { id: 'user-5', name: 'Inf E', username: 'infe', role: 'Nurse' },
    { ...ctx, userId: 'user-1' },
  )
  await repos.users.create(
    { id: 'user-6', name: 'Admin F', username: 'adminf', role: 'ItAdmin' },
    { ...ctx, userId: 'user-1' },
  )
  await repos.users.create(
    { id: 'user-7', name: 'Dr Admin G', username: 'admin', role: 'ItAdmin' },
    { ...ctx, userId: 'user-1' },
  )
  const p = await repos.patients.create(
    {
      family: 'Traoré',
      given: ['Awa'],
      gender: 'female',
      birthDate: '1990-01-01',
      birthDatePrecision: 'day',
      birthDateEstimated: false,
    },
    ctx,
  )
  patientId = p.id
})
afterEach(async () => {
  db.close()
  await Dexie.delete(db.name)
})

describe('listBookablePractitioners — who receives patients', () => {
  it('lists the clinicians, never the desk or the till, and an administrator only with an agenda', async () => {
    // The administrator "Dr Admin G" practises: their agenda says when they receive.
    await saveAgenda(repos, 'user-7', defaultAgendaSettings(), ctx)
    const list = await listBookablePractitioners(rt)
    // By name: Dr A, Dr Admin G, Inf E, SF B. Not Accueil D (desk), Caisse C (till), Admin F (no agenda).
    expect(list.map((u) => u.id)).toEqual(['user-1', 'user-7', 'user-5', 'user-2'])
  })

  it('leaves an administrator without an agenda out of the booking list', async () => {
    const list = await listBookablePractitioners(rt)
    expect(list.map((u) => u.id)).toEqual(['user-1', 'user-5', 'user-2'])
  })
})

describe('listClinicians and listStaff', () => {
  it('lists everyone who may keep an agenda, administrators included, for the agenda settings', async () => {
    const list = await listClinicians(rt)
    expect(list.map((u) => u.id)).toEqual(['user-6', 'user-1', 'user-7', 'user-5', 'user-2'])
  })

  it('names every active account, the desk and the till included', async () => {
    const staff = await listStaff(rt)
    expect(staff.map((u) => u.name)).toEqual([
      'Accueil D',
      'Admin F',
      'Caisse C',
      'Dr A',
      'Dr Admin G',
      'Inf E',
      'SF B',
    ])
  })
})

describe('defaultPractitionerId', () => {
  const clinicians = [{ id: 'dr' }, { id: 'sf' }]

  it('starts a clinician on their own agenda', () => {
    expect(defaultPractitionerId(clinicians, 'sf')).toBe('sf')
  })

  it('starts the desk on nobody when there is a choice to make', () => {
    expect(defaultPractitionerId(clinicians, 'secretary')).toBe('')
  })

  it('starts the desk on the only clinician there is', () => {
    expect(defaultPractitionerId([{ id: 'dr' }], 'secretary')).toBe('dr')
  })

  it('keeps a preferred clinician who still receives patients, and ignores one who does not', () => {
    expect(defaultPractitionerId(clinicians, 'secretary', 'sf')).toBe('sf')
    expect(defaultPractitionerId(clinicians, 'dr', 'gone')).toBe('dr')
    expect(defaultPractitionerId(clinicians, 'secretary', 'gone')).toBe('')
  })
})

describe('filterAppointmentsByPractitioner', () => {
  it('filters by me or a specific practitioner', async () => {
    const a1 = await createAppointment(
      db,
      repos,
      {
        patientId,
        programId: 'vitals',
        scheduledStart: '2026-07-10T09:00:00',
        practitionerId: 'user-1',
      },
      ctx,
    )
    const a2 = await createAppointment(
      db,
      repos,
      {
        patientId,
        programId: 'vitals',
        scheduledStart: '2026-07-10T10:00:00',
        practitionerId: 'user-2',
      },
      ctx,
    )
    const rows = [a1, a2]
    expect(filterAppointmentsByPractitioner(rows, 'all', ctx.userId)).toHaveLength(2)
    expect(filterAppointmentsByPractitioner(rows, 'me', 'user-1').map((a) => a.id)).toEqual([a1.id])
    expect(filterAppointmentsByPractitioner(rows, 'user-2', 'user-1').map((a) => a.id)).toEqual([a2.id])
  })
})

describe('encounterPractitionerName — report attribution follows the performer', () => {
  it('resolves the primary performer, even when it is not the current user', async () => {
    const name = await encounterPractitionerName(
      rt,
      { performers: [{ practitionerId: 'user-2', role: 'primary' }] },
      'Dr A',
    )
    expect(name).toBe('SF B') // the midwife who saw the patient, not the caller
  })

  it('falls back to the caller name for an encounter with no performer (legacy data)', async () => {
    expect(await encounterPractitionerName(rt, {}, 'Dr A')).toBe('Dr A')
    expect(await encounterPractitionerName(rt, { performers: [] }, 'Dr A')).toBe('Dr A')
  })

  it('names whoever saw the patient after they have left, never the person printing', async () => {
    await repos.users.softDelete('user-2', 'left the facility', { ...ctx, role: 'ItAdmin' })
    const performers = [{ practitionerId: 'user-2', role: 'primary' as const }]
    expect(await encounterPractitionerName(rt, { performers }, 'Dr A')).toBe('SF B')
    expect(await staffName(rt, 'user-2')).toBe('SF B')
  })

  it('gives the number of each signatory of a report, and of nobody else', async () => {
    const admin = { ...ctx, role: 'ItAdmin' as const }
    await repos.users.update('user-2', { professionalNumber: 'SF-22' }, admin)
    const signed = (signatoryId: string) => ({ signatoryId }) as ReportSignature
    expect(await professionalNumber(rt, 'user-2')).toBe('SF-22')
    expect(await professionalNumber(rt, undefined)).toBeUndefined()
    const numbers = await signatoryNumbers(rt, {
      signature: signed('user-1'),
      coSignature: signed('user-2'),
    })
    expect([...numbers]).toEqual([['user-2', 'SF-22']])
  })

  it('credits nobody else with a visit whose performer is unknown here', async () => {
    const performers = [{ practitionerId: 'ghost', role: 'primary' as const }]
    expect(await encounterPractitionerName(rt, { performers }, 'Dr A')).toBe('—')
    expect(await staffName(rt, 'ghost')).toBeUndefined()
  })
})
