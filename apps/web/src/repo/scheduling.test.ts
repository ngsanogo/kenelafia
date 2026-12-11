import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import Dexie from 'dexie'
import { openDb, type KenelafiaDB } from '@/repo/db/schema'
import { makeRepositories, type Repositories } from './repositories'
import { SessionKeyProvider } from './keyProvider'
import { generateDek, importDek } from '@/core/keyvault'
import type { WriteContext } from './repository'
import { SINGLETON, type SiteSingleton } from '@kenelafia/domain/identity'
import { nowIso } from '@/core/clock'
import { createAppointment } from './appointments'
import { declareUnavailability } from './practitionerUnavailability'
import {
  MotiveInputError,
  createMotive,
  createStandardMotives,
  listMotives,
  moveMotive,
  resolveMotive,
  setMotiveActive,
  updateMotive,
} from './visitMotives'
import {
  agendaIdFor,
  defaultAgendaSettings,
  listAgendas,
  firstOpenSlotOnDay,
  nextFreeSlot,
  saveAgenda,
} from './practitionerAgendas'

let dbCounter = 0
let db: KenelafiaDB
let repos: Repositories
let dbName: string
const DR = '00000000-0000-4000-8000-0000000000d1'
const desk: WriteContext = {
  siteId: 'site-1',
  deviceId: 'device-1',
  userId: 'u-desk',
  role: 'MedicalSecretary',
}
const cashier: WriteContext = { ...desk, userId: 'u-till', role: 'Cashier' }

beforeEach(async () => {
  dbName = `test-scheduling-${dbCounter++}`
  db = openDb(dbName)
  const kp = new SessionKeyProvider()
  kp.setDek(await importDek(generateDek()))
  repos = makeRepositories(db, kp)
  await db.singletons.put({
    key: SINGLETON.site,
    siteId: desk.siteId,
    name: 'CSCOM',
    codePrefix: 'CSK',
    createdAt: nowIso(),
    enrolledBy: desk.userId,
  } satisfies SiteSingleton)
})
afterEach(async () => {
  db.close()
  await Dexie.delete(dbName)
})

describe('visit motives', () => {
  it('lists active motives in the order the desk set, and keeps an archived one for its appointments', async () => {
    const consult = await createMotive(
      repos,
      { label: ' Consultation ', durationMinutes: 20, audience: 'public' },
      desk,
    )
    const vaccine = await createMotive(
      repos,
      { label: 'Vaccination', durationMinutes: 10, audience: 'staff' },
      desk,
    )
    await moveMotive(repos, vaccine.id, -1, desk)
    expect((await listMotives(repos)).map((m) => m.label)).toEqual(['Vaccination', 'Consultation'])

    await setMotiveActive(repos, consult.id, false, desk)
    expect((await listMotives(repos)).map((m) => m.label)).toEqual(['Vaccination'])
    const all = await listMotives(repos, { includeArchived: true })
    expect(all.map((m) => [m.label, m.active])).toEqual([
      ['Vaccination', true],
      ['Consultation', false],
    ])
    expect(resolveMotive({ motiveId: consult.id }, all)?.label).toBe('Consultation')
  })

  it('clears the instructions and the clinicians an edit removes', async () => {
    const motive = await createMotive(
      repos,
      {
        label: 'Suivi',
        durationMinutes: 15,
        audience: 'returning',
        instructions: 'Bring the card',
        practitionerIds: [DR],
      },
      desk,
    )
    const edited = await updateMotive(
      repos,
      motive.id,
      { label: 'Suivi', durationMinutes: 15, audience: 'returning' },
      desk,
    )
    expect([edited.instructions, edited.practitionerIds]).toEqual(['', []])
  })

  it('refuses a duration the agenda cannot place, and a desk that may not shape the agenda', async () => {
    await expect(
      createMotive(repos, { label: 'Long', durationMinutes: 22, audience: 'public' }, desk),
    ).rejects.toEqual(new MotiveInputError('durationMinutes'))
    await expect(
      createMotive(repos, { label: 'Till', durationMinutes: 20, audience: 'public' }, cashier),
    ).rejects.toThrow('agenda:configure')
  })

  it('creates the standard motives once, with the same ids on every workstation', async () => {
    const first = await createStandardMotives(repos, (type) => `label:${type}`, desk)
    expect(first.map((m) => [m.legacyTypeId, m.durationMinutes, m.audience])).toEqual([
      ['consultation', 30, 'public'],
      ['follow-up', 15, 'returning'],
      ['procedure', 45, 'staff'],
      ['counseling', 30, 'public'],
      ['prevention', 15, 'public'],
      ['extended', 60, 'staff'],
    ])
    expect(await createStandardMotives(repos, (type) => `label:${type}`, desk)).toEqual([])

    const otherDb = openDb(`${dbName}-other`)
    try {
      const otherKey = new SessionKeyProvider()
      otherKey.setDek(await importDek(generateDek()))
      const otherRepos = makeRepositories(otherDb, otherKey)
      const second = await createStandardMotives(otherRepos, (type) => `label:${type}`, desk)
      expect(second.map((m) => m.id)).toEqual(first.map((m) => m.id))
    } finally {
      otherDb.close()
      await Dexie.delete(`${dbName}-other`)
    }
  })

  it('finds the motive of an appointment booked before motives through its visit type', async () => {
    const standard = await createStandardMotives(repos, (type) => type, desk)
    expect(resolveMotive({ appointmentType: 'follow-up' }, standard)?.legacyTypeId).toBe('follow-up')
    expect(resolveMotive({ appointmentType: 'unknown-type' }, standard)).toBeUndefined()
  })
})

describe('clinician agendas', () => {
  it('keeps one agenda per clinician, whose id every workstation derives the same way', async () => {
    await saveAgenda(repos, DR, defaultAgendaSettings(), desk)
    await saveAgenda(repos, DR, { ...defaultAgendaSettings(), onlineBookable: true }, desk)
    const agendas = await listAgendas(repos)
    expect([...agendas.keys()]).toEqual([DR])
    expect(agendas.get(DR)?.id).toBe(await agendaIdFor(desk.siteId, DR))
    expect(agendas.get(DR)?.onlineBookable).toBe(true)
  })

  it('gives the desk the next free time that fits the motive, past booked visits and a leave', async () => {
    const motive = await createMotive(
      repos,
      { label: 'Consultation', durationMinutes: 30, audience: 'public' },
      desk,
    )
    const agenda = await saveAgenda(
      repos,
      DR,
      {
        ...defaultAgendaSettings(),
        stepMinutes: 30,
        weekly: [{ weekday: 2, start: '08:00', end: '10:00' }],
      },
      desk,
    )
    const patient = await repos.patients.create(
      {
        family: 'Diallo',
        given: ['Awa'],
        gender: 'female',
        birthDate: '1990-01-01',
        birthDatePrecision: 'day',
        birthDateEstimated: false,
      },
      desk,
    )
    // Tuesday 13 October 2026: 08:00 is booked, 08:30–09:30 is leave, 09:30 is free.
    await createAppointment(
      db,
      repos,
      {
        patientId: patient.id,
        programId: 'general-medicine',
        scheduledStart: '2026-10-13T08:00:00',
        durationMinutes: 30,
        practitionerId: DR,
      },
      desk,
    )
    await declareUnavailability(
      db,
      repos,
      { practitionerId: DR, start: '2026-10-13T08:30:00', end: '2026-10-13T09:30:00', reason: 'leave' },
      desk,
    )
    expect(await nextFreeSlot(db, repos, { agenda, motive, now: '2026-10-12T18:00:00' })).toEqual({
      start: '2026-10-13T09:30:00',
      end: '2026-10-13T10:00:00',
    })
  })

  it('firstOpenSlotOnDay returns the earliest free start on one date', async () => {
    const agenda = await saveAgenda(
      repos,
      DR,
      {
        ...defaultAgendaSettings(),
        stepMinutes: 30,
        weekly: [{ weekday: 2, start: '08:00', end: '10:00' }],
      },
      desk,
    )
    const patient = await repos.patients.create(
      {
        family: 'Koné',
        given: ['Mariam'],
        gender: 'female',
        birthDate: '1990-01-01',
        birthDatePrecision: 'day',
        birthDateEstimated: false,
      },
      desk,
    )
    await createAppointment(
      db,
      repos,
      {
        patientId: patient.id,
        programId: 'general-medicine',
        scheduledStart: '2026-10-13T08:00:00',
        durationMinutes: 30,
        practitionerId: DR,
      },
      desk,
    )
    expect(
      await firstOpenSlotOnDay(db, repos, {
        practitionerId: DR,
        dateIso: '2026-10-13',
        durationMinutes: 30,
      }),
    ).toEqual({
      start: '2026-10-13T08:30:00',
      end: '2026-10-13T09:00:00',
    })
    expect(agenda.practitionerId).toBe(DR)
  })

  it('offers nothing for a motive kept to another clinician', async () => {
    const motive = await createMotive(
      repos,
      {
        label: 'Échographie',
        durationMinutes: 30,
        audience: 'staff',
        practitionerIds: ['someone-else'],
      },
      desk,
    )
    const agenda = await saveAgenda(repos, DR, defaultAgendaSettings(), desk)
    expect(await nextFreeSlot(db, repos, { agenda, motive, now: '2026-10-12T08:00:00' })).toBeNull()
  })
})
