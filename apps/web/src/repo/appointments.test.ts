import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import Dexie from 'dexie'
import { openDb, type KenelafiaDB } from '@/repo/db/schema'
import { makeRepositories, type Repositories } from './repositories'
import { SessionKeyProvider } from './keyProvider'
import { generateDek, importDek } from '@/core/keyvault'
import type { WriteContext } from './repository'
import { SINGLETON, type SiteSingleton } from '@kenelafia/domain/identity'
import { nowIso } from '@/core/clock'
import {
  createAppointment,
  createRecurringAppointments,
  cancelAppointmentSeries,
  listAppointmentsInRange,
  listPatientAppointments,
  listSlotConflicts,
  listResourceConflicts,
  listWaitingRoom,
  linkAppointmentToVisit,
  checkInAppointment,
  cancelAppointment,
  updateAppointmentStatus,
  rescheduleAppointment,
  rescheduleAppointmentSeries,
  AppointmentNotReschedulableError,
  AppointmentNoShowRefusedError,
  markNoShowAppointment,
} from './appointments'
import { declareUnavailability, PractitionerUnavailableError } from './practitionerUnavailability'
import { todayLocalIso } from '@/core/clock'
import { finishEncounterWithFollowUp } from './encounterWorkflow'
import { startEncounter } from './clinical'
import { mergePatients } from './patients'
import { defaultAgendaSettings, saveAgenda } from './practitionerAgendas'

let dbCounter = 0
let db: KenelafiaDB
let repos: Repositories
let dbName: string
let patientId: string
const ctx: WriteContext = {
  siteId: 'site-1',
  deviceId: 'device-1',
  userId: 'user-1',
  role: 'ItAdmin',
}

async function seed() {
  const site: SiteSingleton = {
    key: SINGLETON.site,
    siteId: ctx.siteId,
    name: 'CSCOM',
    codePrefix: 'CSK',
    createdAt: nowIso(),
    enrolledBy: ctx.userId,
  }
  await db.singletons.put(site)
  const p = await repos.patients.create(
    {
      family: 'Diallo',
      given: ['Mamadou'],
      gender: 'male',
      birthDate: '2020-01-01',
      birthDatePrecision: 'day',
      birthDateEstimated: false,
    },
    ctx,
  )
  patientId = p.id
}

beforeEach(async () => {
  dbName = `test-appt-${dbCounter++}`
  db = openDb(dbName)
  // Repositories with a DEK: without a key, `practitionerId` reads back in the clear, and
  // double-booking detection would look like it works while finding nothing in production.
  const kp = new SessionKeyProvider()
  kp.setDek(await importDek(generateDek()))
  repos = makeRepositories(db, kp)
  await seed()
})
afterEach(async () => {
  db.close()
  await Dexie.delete(dbName)
})

describe('appointments', () => {
  it('creates appointments and lists them per patient', async () => {
    const a = await createAppointment(
      db,
      repos,
      {
        patientId,
        programId: 'vitals',
        scheduledStart: '2026-07-10T09:00:00',
        reason: 'Contrôle',
      },
      ctx,
    )
    expect(a.status).toBe('booked')
    expect(a.practitionerId).toBe(ctx.userId)
    const list = await listPatientAppointments(db, repos, patientId)
    expect(list).toHaveLength(1)
    expect(list[0].id).toBe(a.id)
  })

  it('derives scheduledEnd from the duration (default 30 min)', async () => {
    const def = await createAppointment(
      db,
      repos,
      { patientId, programId: 'vitals', scheduledStart: '2026-07-10T09:00:00' },
      ctx,
    )
    expect(def.scheduledEnd).toBe('2026-07-10T09:30:00')

    const long = await createAppointment(
      db,
      repos,
      { patientId, programId: 'vitals', scheduledStart: '2026-07-10T11:00:00', durationMinutes: 60 },
      ctx,
    )
    expect(long.scheduledEnd).toBe('2026-07-10T12:00:00')
  })

  it('stores the appointment type and derives the slot from its default duration (#39)', async () => {
    // No explicit durationMinutes → the "follow-up" type (15 min) drives the slot.
    const followUp = await createAppointment(
      db,
      repos,
      {
        patientId,
        programId: 'vitals',
        scheduledStart: '2026-07-10T09:00:00',
        appointmentType: 'follow-up',
      },
      ctx,
    )
    expect(followUp.appointmentType).toBe('follow-up')
    expect(followUp.scheduledEnd).toBe('2026-07-10T09:15:00')

    // An explicit duration still wins over the type default.
    const override = await createAppointment(
      db,
      repos,
      {
        patientId,
        programId: 'vitals',
        scheduledStart: '2026-07-10T10:00:00',
        appointmentType: 'follow-up',
        durationMinutes: 45,
      },
      ctx,
    )
    expect(override.scheduledEnd).toBe('2026-07-10T10:45:00')

    // A recurring series carries the type onto every occurrence and clamps to its default too.
    const series = await createRecurringAppointments(
      db,
      repos,
      {
        patientId,
        programId: 'vitals',
        scheduledStart: '2026-07-10T14:00:00',
        appointmentType: 'procedure',
      },
      { frequency: 'weekly', interval: 1, count: 2 },
      ctx,
    )
    expect(series).toHaveLength(2)
    expect(series.every((a) => a.appointmentType === 'procedure')).toBe(true)
    // procedure defaults to 45 min.
    expect(series[0].scheduledEnd).toBe('2026-07-10T14:45:00')
  })

  it('normalises a legacy scheduledStart (UTC instant) without shifting the wall-clock time', async () => {
    const a = await createAppointment(
      db,
      repos,
      { patientId, programId: 'vitals', scheduledStart: '2026-07-10T09:00:00.000Z' },
      ctx,
    )
    expect(a.scheduledStart).toBe('2026-07-10T09:00:00')
    expect(a.scheduledEnd).toBe('2026-07-10T09:30:00')
  })

  describe('listSlotConflicts', () => {
    const OTHER_DOC = 'user-2'

    it('flags an overlap for the same practitioner, and not for a different one', async () => {
      await createAppointment(
        db,
        repos,
        { patientId, programId: 'vitals', scheduledStart: '2026-07-10T09:00:00' },
        ctx,
      )
      const same = await listSlotConflicts(db, repos, {
        practitionerId: ctx.userId,
        start: '2026-07-10T09:15:00',
        end: '2026-07-10T09:45:00',
      })
      expect(same).toHaveLength(1)

      const other = await listSlotConflicts(db, repos, {
        practitionerId: OTHER_DOC,
        start: '2026-07-10T09:15:00',
        end: '2026-07-10T09:45:00',
      })
      expect(other).toEqual([])
    })

    it('lets two back-to-back slots through (consultations run one after another)', async () => {
      await createAppointment(
        db,
        repos,
        { patientId, programId: 'vitals', scheduledStart: '2026-07-10T09:00:00' }, // → 09:30
        ctx,
      )
      const back2back = await listSlotConflicts(db, repos, {
        practitionerId: ctx.userId,
        start: '2026-07-10T09:30:00',
        end: '2026-07-10T10:00:00',
      })
      expect(back2back).toEqual([])
    })

    it('frees the slot when the appointment is cancelled', async () => {
      const a = await createAppointment(
        db,
        repos,
        { patientId, programId: 'vitals', scheduledStart: '2026-07-10T09:00:00' },
        ctx,
      )
      const candidate = {
        practitionerId: ctx.userId,
        start: '2026-07-10T09:00:00',
        end: '2026-07-10T09:30:00',
      }
      expect(await listSlotConflicts(db, repos, candidate)).toHaveLength(1)
      await cancelAppointment(db, repos, a.id, ctx)
      expect(await listSlotConflicts(db, repos, candidate)).toEqual([])
    })

    it('sees an appointment from the DAY BEFORE that runs past midnight (widened read window)', async () => {
      await createAppointment(
        db,
        repos,
        { patientId, programId: 'vitals', scheduledStart: '2026-07-09T23:45:00', durationMinutes: 60 },
        ctx,
      ) // → 2026-07-10T00:45:00
      const conflicts = await listSlotConflicts(db, repos, {
        practitionerId: ctx.userId,
        start: '2026-07-10T00:15:00',
        end: '2026-07-10T00:45:00',
      })
      expect(conflicts).toHaveLength(1)
    })
  })

  describe('listResourceConflicts (#211 — room clash detected like a practitioner clash)', () => {
    const OTHER_DOC = 'user-2'

    it('flags a same-ROOM overlap even for a DIFFERENT practitioner', async () => {
      // `resourceId` is sealed: this only passes because the repo hydrates before comparing. Without a
      // key the room would read back undefined and the clash would never be found.
      await createAppointment(
        db,
        repos,
        {
          patientId,
          programId: 'vitals',
          scheduledStart: '2026-07-10T09:00:00',
          practitionerId: ctx.userId,
          resourceId: 'room-2',
        },
        ctx,
      )
      const clash = await listResourceConflicts(db, repos, {
        practitionerId: OTHER_DOC, // different doctor…
        start: '2026-07-10T09:15:00',
        end: '2026-07-10T09:45:00',
        resourceId: 'room-2', // …same room → a clash
      })
      expect(clash).toHaveLength(1)
    })

    it('does not flag a different room, and returns nothing when the candidate books no room', async () => {
      await createAppointment(
        db,
        repos,
        {
          patientId,
          programId: 'vitals',
          scheduledStart: '2026-07-10T09:00:00',
          resourceId: 'room-2',
        },
        ctx,
      )
      const otherRoom = await listResourceConflicts(db, repos, {
        practitionerId: ctx.userId,
        start: '2026-07-10T09:15:00',
        end: '2026-07-10T09:45:00',
        resourceId: 'room-3',
      })
      expect(otherRoom).toEqual([])
      const noRoom = await listResourceConflicts(db, repos, {
        practitionerId: ctx.userId,
        start: '2026-07-10T09:15:00',
        end: '2026-07-10T09:45:00',
      })
      expect(noRoom).toEqual([])
    })
  })

  it('listAppointmentsInRange honours the window', async () => {
    await createAppointment(
      db,
      repos,
      { patientId, programId: 'vitals', scheduledStart: '2026-07-08T10:00:00' },
      ctx,
    )
    await createAppointment(
      db,
      repos,
      { patientId, programId: 'vitals', scheduledStart: '2026-07-15T10:00:00' },
      ctx,
    )
    const inRange = await listAppointmentsInRange(
      db,
      repos,
      '2026-07-07T00:00:00',
      '2026-07-10T00:00:00',
    )
    expect(inRange).toHaveLength(1)
  })

  it('check-in and cancel change the status', async () => {
    const a = await createAppointment(
      db,
      repos,
      { patientId, programId: 'general-medicine', scheduledStart: '2026-07-10T09:00:00' },
      ctx,
    )
    const checked = await checkInAppointment(db, repos, a.id, ctx)
    expect(checked.status).toBe('checked-in')
    const cancelled = await cancelAppointment(db, repos, a.id, ctx)
    expect(cancelled.status).toBe('cancelled')
  })
})

describe('finishEncounterWithFollowUp', () => {
  it('closes the encounter, completes the source appointment and creates the next one', async () => {
    const appt = await createAppointment(
      db,
      repos,
      {
        patientId,
        programId: 'vitals',
        scheduledStart: '2026-07-10T09:00:00',
      },
      ctx,
    )
    const enc = await startEncounter(
      db,
      repos,
      {
        patientId,
        typeCode: 'VITALS',
        typeLabel: 'Constantes',
        at: '2026-07-10',
      },
      ctx,
    )
    await finishEncounterWithFollowUp(db, repos, enc.id, nowIso(), ctx, {
      patientId,
      nextProgramId: 'vitals',
      nextAppointmentDate: '2026-08-10',
      sourceAppointmentId: appt.id,
    })
    const finished = await repos.encounters.get(enc.id)
    expect(finished?.status).toBe('finished')
    expect(finished?.nextAppointmentDate).toBe('2026-08-10')
    const source = await repos.appointments.get(appt.id)
    expect(source?.status).toBe('completed')
    expect(source?.encounterId).toBe(enc.id)
    const all = await listPatientAppointments(db, repos, patientId)
    expect(all.filter((a) => a.status === 'booked')).toHaveLength(1)
    const next = all.find((a) => a.status === 'booked')
    expect(next?.scheduledStart).toContain('2026-08-10')
    expect(next?.appointmentType).toBe('follow-up')
    expect(next?.scheduledEnd).toBe('2026-08-10T09:15:00')
  })

  it.each([
    ['with a next date', '2026-08-10'],
    ['without a next date', undefined],
  ])('closes a visit %s where the session may not book (no agenda)', async (_, nextDate) => {
    const appt = await createAppointment(
      db,
      repos,
      { patientId, programId: 'vitals', scheduledStart: '2026-07-10T09:00:00' },
      ctx,
    )
    const enc = await startEncounter(
      db,
      repos,
      { patientId, typeCode: 'VITALS', typeLabel: 'Constantes', at: '2026-07-10' },
      ctx,
    )
    await linkAppointmentToVisit(db, repos, appt.id, enc.id, ctx)
    const withoutAgenda: WriteContext = {
      ...ctx,
      permissionOverrides: { grant: [], revoke: ['appointment:write'] },
    }
    await finishEncounterWithFollowUp(db, repos, enc.id, nowIso(), withoutAgenda, {
      patientId,
      nextProgramId: 'vitals',
      nextAppointmentDate: nextDate,
    })
    const finished = await repos.encounters.get(enc.id)
    expect(finished?.status).toBe('finished')
    expect(finished?.nextAppointmentDate).toBe(nextDate)
    // The register is not this session's to write: nothing booked, nothing moved.
    const all = await listPatientAppointments(db, repos, patientId)
    expect(all.map((a) => [a.id, a.status])).toEqual([[appt.id, 'booked']])
  })

  it('completes the appointment linked to the visit when the screen lost sourceAppointmentId', async () => {
    // Sabotage: omit sourceAppointmentId after linkAppointmentToVisit — the Ordonnances return path.
    const appt = await createAppointment(
      db,
      repos,
      {
        patientId,
        programId: 'vitals',
        scheduledStart: '2026-07-10T09:00:00',
      },
      ctx,
    )
    const enc = await startEncounter(
      db,
      repos,
      {
        patientId,
        typeCode: 'VITALS',
        typeLabel: 'Constantes',
        at: '2026-07-10',
      },
      ctx,
    )
    await linkAppointmentToVisit(db, repos, appt.id, enc.id, ctx)
    await finishEncounterWithFollowUp(db, repos, enc.id, nowIso(), ctx, {
      patientId,
      nextProgramId: 'vitals',
      // No sourceAppointmentId — only the encounterId on the appointment row.
    })
    const source = await repos.appointments.get(appt.id)
    expect(source?.status).toBe('completed')
    expect(source?.encounterId).toBe(enc.id)
  })

  it('lands the follow-up on the first open slot of the day with the source clinician', async () => {
    const clinician = 'prat-follow-up'
    await saveAgenda(repos, clinician, defaultAgendaSettings(), ctx)
    const appt = await createAppointment(
      db,
      repos,
      {
        patientId,
        programId: 'vitals',
        scheduledStart: '2026-07-10T09:00:00',
        practitionerId: clinician,
      },
      ctx,
    )
    // Monday 2026-08-10: 08:00–08:30 already taken — the grid should skip to 08:30.
    await createAppointment(
      db,
      repos,
      {
        patientId,
        programId: 'vitals',
        scheduledStart: '2026-08-10T08:00:00',
        durationMinutes: 30,
        practitionerId: clinician,
      },
      ctx,
    )
    const enc = await startEncounter(
      db,
      repos,
      {
        patientId,
        typeCode: 'VITALS',
        typeLabel: 'Constantes',
        at: '2026-07-10',
      },
      ctx,
    )
    await finishEncounterWithFollowUp(db, repos, enc.id, nowIso(), ctx, {
      patientId,
      nextProgramId: 'vitals',
      nextAppointmentDate: '2026-08-10',
      sourceAppointmentId: appt.id,
    })
    const booked = (await listPatientAppointments(db, repos, patientId)).find(
      (a) => a.status === 'booked' && a.appointmentType === 'follow-up',
    )
    expect(booked?.scheduledStart).toBe('2026-08-10T08:30:00')
    expect(booked?.scheduledEnd).toBe('2026-08-10T08:45:00')
    expect(booked?.appointmentType).toBe('follow-up')
    expect(booked?.practitionerId).toBe(clinician)
  })

  describe('cut off part-way, by a power cut or a write that fails', () => {
    async function visitWithAppointment() {
      const appt = await createAppointment(
        db,
        repos,
        { patientId, programId: 'vitals', scheduledStart: '2026-07-10T09:00:00' },
        ctx,
      )
      const enc = await startEncounter(
        db,
        repos,
        { patientId, typeCode: 'VITALS', typeLabel: 'Constantes', at: '2026-07-10' },
        ctx,
      )
      return { appt, enc }
    }
    const finish = (encounterId: string, sourceAppointmentId: string) =>
      finishEncounterWithFollowUp(db, repos, encounterId, nowIso(), ctx, {
        patientId,
        nextProgramId: 'vitals',
        nextAppointmentDate: '2026-08-10',
        sourceAppointmentId,
      })
    const booked = async () =>
      (await listPatientAppointments(db, repos, patientId)).filter((a) => a.status === 'booked')

    it('leaves the visit open when the follow-up could not be booked, so it is finished again', async () => {
      const { appt, enc } = await visitWithAppointment()
      const cut = vi.spyOn(repos.appointments, 'create').mockRejectedValueOnce(new Error('power cut'))
      await expect(finish(enc.id, appt.id)).rejects.toThrow('power cut')
      cut.mockRestore()
      expect((await repos.encounters.get(enc.id))?.status).toBe('in-progress')

      await finish(enc.id, appt.id)
      expect((await repos.encounters.get(enc.id))?.status).toBe('finished')
      expect((await booked()).map((a) => a.scheduledStart.slice(0, 10))).toEqual(['2026-08-10'])
    })

    it('books the follow-up once when the visit is finished again after a cut', async () => {
      const { appt, enc } = await visitWithAppointment()
      const cut = vi.spyOn(repos.encounters, 'update').mockRejectedValueOnce(new Error('power cut'))
      await expect(finish(enc.id, appt.id)).rejects.toThrow('power cut')
      cut.mockRestore()
      expect(await booked()).toHaveLength(1)
      const sourceVersion = (await repos.appointments.get(appt.id))?.version

      await finish(enc.id, appt.id)
      expect((await repos.encounters.get(enc.id))?.status).toBe('finished')
      expect(await booked()).toHaveLength(1)
      expect((await repos.appointments.get(appt.id))?.version).toBe(sourceVersion)
    })
  })
})

describe('sealing — the practitioner and the reason survive, so conflicts are actually visible', () => {
  /**
   * `practitionerId` and `scheduledEnd` are sealed (only patientId/programId/scheduledStart/status
   * stay in the clear). A read against raw rows leaves `findSlotConflicts` comparing
   * `practitionerId` values that are all `undefined`: no conflict would ever be found and the
   * double-booking alert would never fire, while the agenda would pile every appointment into the
   * signed-in clinician's column — a suite green on plaintext rows cannot see any of this.
   */
  it('practitionerId / scheduledEnd / reason come back, and double-booking is detected', async () => {
    const a = await createAppointment(
      db,
      repos,
      {
        patientId,
        programId: 'cpn',
        scheduledStart: '2026-08-10T09:00:00',
        scheduledEnd: '2026-08-10T09:30:00',
        practitionerId: 'prat-1',
        reason: 'Contrôle mensuel',
      },
      ctx,
    )

    // Ground truth: neither the practitioner nor the reason is in the clear at rest.
    const raw = await db.appointments.get(a.id)
    expect(raw?.enc).toBeDefined()
    expect(raw?.practitionerId).toBeUndefined()
    expect(raw?.reason).toBeUndefined()
    expect(raw?.scheduledStart).toBe('2026-08-10T09:00:00') // this one stays in the clear (agenda index)

    const range = await listAppointmentsInRange(db, repos, '2026-08-10T00:00:00', '2026-08-11T00:00:00')
    expect(range[0]?.practitionerId).toBe('prat-1')
    expect(range[0]?.scheduledEnd).toBe('2026-08-10T09:30:00')

    const patientList = await listPatientAppointments(db, repos, patientId)
    expect(patientList.find((x) => x.id === a.id)?.reason).toBe('Contrôle mensuel')

    // The real point: same practitioner, overlapping slot → conflict detected.
    const conflicts = await listSlotConflicts(db, repos, {
      practitionerId: 'prat-1',
      start: '2026-08-10T09:15:00',
      end: '2026-08-10T09:45:00',
    })
    expect(conflicts.map((c) => c.id)).toEqual([a.id])

    // …and another practitioner on the same slot must not count as a conflict.
    const other = await listSlotConflicts(db, repos, {
      practitionerId: 'prat-2',
      start: '2026-08-10T09:15:00',
      end: '2026-08-10T09:45:00',
    })
    expect(other).toEqual([])
  })
})

describe('recurring appointments (#39)', () => {
  const HB = {
    patientId: '',
    programId: 'cpn',
    scheduledStart: '2026-09-07T09:00:00',
    durationMinutes: 30,
  }
  const input = () => ({ ...HB, patientId })

  it('creates one occurrence per period, all sharing a seriesId, correct starts', async () => {
    const series = await createRecurringAppointments(
      db,
      repos,
      input(),
      { frequency: 'weekly', interval: 1, count: 4 },
      ctx,
    )
    expect(series).toHaveLength(4)
    const ids = new Set(series.map((a) => a.seriesId))
    expect(ids.size).toBe(1) // one shared series id
    expect([...ids][0]).toBeTruthy()
    expect(series.map((a) => a.scheduledStart)).toEqual([
      '2026-09-07T09:00:00',
      '2026-09-14T09:00:00',
      '2026-09-21T09:00:00',
      '2026-09-28T09:00:00',
    ])
    expect(series.every((a) => a.status === 'booked')).toBe(true)
    expect(series[0].scheduledEnd).toBe('2026-09-07T09:30:00') // duration applied to every occurrence
  })

  it('creating again after a cut mid-series finishes the same series, without a second half', async () => {
    const seriesId = '11111111-1111-4111-8111-111111111111'
    const realCreate = repos.appointments.create.bind(repos.appointments)
    let creates = 0
    const cut = vi.spyOn(repos.appointments, 'create').mockImplementation(async (draft, writeCtx) => {
      creates += 1
      if (creates === 2) throw new Error('power cut')
      return realCreate(draft, writeCtx)
    })
    await expect(
      createRecurringAppointments(
        db,
        repos,
        { ...input(), seriesId },
        { frequency: 'weekly', interval: 1, count: 3 },
        ctx,
      ),
    ).rejects.toThrow('power cut')
    cut.mockRestore()

    expect(await listPatientAppointments(db, repos, patientId)).toHaveLength(1)

    const again = await createRecurringAppointments(
      db,
      repos,
      { ...input(), seriesId },
      { frequency: 'weekly', interval: 1, count: 3 },
      ctx,
    )
    expect(again).toHaveLength(3)
    expect(new Set(again.map((a) => a.seriesId))).toEqual(new Set([seriesId]))
    expect(await listPatientAppointments(db, repos, patientId)).toHaveLength(3)
  })

  it('rejects an out-of-bounds recurrence rule', async () => {
    await expect(
      createRecurringAppointments(
        db,
        repos,
        input(),
        { frequency: 'weekly', interval: 1, count: 999 },
        ctx,
      ),
    ).rejects.toThrow(/Invalid recurrence rule/)
  })

  it('cancels the whole series in bulk, leaving per-occurrence cancel available', async () => {
    const series = await createRecurringAppointments(
      db,
      repos,
      input(),
      { frequency: 'weekly', interval: 1, count: 4 },
      ctx,
    )
    const seriesId = series[0].seriesId!
    const cancelled = await cancelAppointmentSeries(db, repos, seriesId, patientId, ctx, {
      reason: 'Patient déménage',
    })
    expect(cancelled).toHaveLength(4)
    expect(
      cancelled.every((a) => a.status === 'cancelled' && a.cancelReason === 'Patient déménage'),
    ).toBe(true)
    const after = await listPatientAppointments(db, repos, patientId)
    expect(after.every((a) => a.status === 'cancelled')).toBe(true)
  })

  it('cancelling the series leaves a checked-in occurrence untouched', async () => {
    const series = await createRecurringAppointments(
      db,
      repos,
      input(),
      { frequency: 'weekly', interval: 1, count: 3 },
      ctx,
    )
    await checkInAppointment(db, repos, series[0].id, ctx) // the first is now checked-in
    const cancelled = await cancelAppointmentSeries(db, repos, series[0].seriesId!, patientId, ctx)
    expect(cancelled.map((a) => a.id).sort()).toEqual([series[1].id, series[2].id].sort())
    const kept = await listPatientAppointments(db, repos, patientId)
    expect(kept.find((a) => a.id === series[0].id)?.status).toBe('checked-in')
  })

  it('notBefore cancels only the future occurrences of the series', async () => {
    const series = await createRecurringAppointments(
      db,
      repos,
      input(),
      { frequency: 'weekly', interval: 1, count: 4 }, // 09-07, 09-14, 09-21, 09-28
      ctx,
    )
    const cancelled = await cancelAppointmentSeries(db, repos, series[0].seriesId!, patientId, ctx, {
      notBefore: '2026-09-21T00:00:00',
    })
    expect(cancelled.map((a) => a.scheduledStart)).toEqual([
      '2026-09-21T09:00:00',
      '2026-09-28T09:00:00',
    ])
  })

  it('records seriesId / recurrence / cancelReason SEALED at rest', async () => {
    const [a] = await createRecurringAppointments(
      db,
      repos,
      input(),
      { frequency: 'monthly', interval: 1, count: 2 },
      ctx,
    )
    await cancelAppointment(db, repos, a.id, ctx, 'motif confidentiel')
    const raw = await db.appointments.get(a.id)
    expect(raw?.enc).toBeDefined()
    expect(raw?.seriesId).toBeUndefined()
    expect(raw?.recurrence).toBeUndefined()
    expect(raw?.cancelReason).toBeUndefined()
    expect(JSON.stringify(raw)).not.toContain('motif confidentiel')
    // Hydrated, the fields come back.
    const read = await repos.appointments.get(a.id)
    expect(read?.recurrence).toEqual({ frequency: 'monthly', interval: 1, count: 2 })
    expect(read?.cancelReason).toBe('motif confidentiel')
  })

  it('cancels ONLY the targeted series, leaving a coexisting series booked (scoped by seriesId)', async () => {
    const a = await createRecurringAppointments(
      db,
      repos,
      input(),
      { frequency: 'weekly', interval: 1, count: 3 },
      ctx,
    )
    const b = await createRecurringAppointments(
      db,
      repos,
      { ...input(), scheduledStart: '2026-10-05T14:00:00' },
      { frequency: 'monthly', interval: 1, count: 3 },
      ctx,
    )
    await cancelAppointmentSeries(db, repos, a[0].seriesId!, patientId, ctx)
    const all = await listPatientAppointments(db, repos, patientId)
    const status = (id: string) => all.find((x) => x.id === id)?.status
    // Series A fully cancelled…
    expect(a.every((x) => status(x.id) === 'cancelled')).toBe(true)
    // …and series B, sharing the patient but not the seriesId, is untouched.
    expect(b.every((x) => status(x.id) === 'booked')).toBe(true)
  })

  it('cancels a series booked under a since-merged patient id, via the merge alias set', async () => {
    const dup = await repos.patients.create(
      {
        family: 'Diallo',
        given: ['Mamadou'],
        gender: 'male',
        birthDate: '2020-01-01',
        birthDatePrecision: 'day',
        birthDateEstimated: false,
      },
      ctx,
    )
    const series = await createRecurringAppointments(
      db,
      repos,
      { ...input(), patientId: dup.id },
      { frequency: 'weekly', interval: 1, count: 3 },
      ctx,
    )
    await mergePatients(db, repos, patientId, dup.id, ctx) // survivor = patientId
    // Cancel via the survivor id; the occurrences live under the absorbed dup id (never repointed).
    const cancelled = await cancelAppointmentSeries(db, repos, series[0].seriesId!, patientId, ctx)
    expect(cancelled).toHaveLength(3)
  })
})

describe('waiting room (#211)', () => {
  const today = todayLocalIso()

  function bookedAt(time: string, extra: Partial<Parameters<typeof createAppointment>[2]> = {}) {
    return createAppointment(
      db,
      repos,
      { patientId, programId: 'vitals', scheduledStart: `${today}T${time}:00`, ...extra },
      ctx,
    )
  }

  it('check-in stamps a LOCAL wall-clock checkedInAt in the same write as the status', async () => {
    const a = await bookedAt('09:00')
    const checked = await checkInAppointment(db, repos, a.id, ctx)
    expect(checked.status).toBe('checked-in')
    // Local wall-clock format (sortable against scheduledStart), never a UTC 'Z' instant.
    expect(checked.checkedInAt).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}$/)
  })

  it('lists only today’s checked-in patients — booked, completed and other days stay out', async () => {
    const waiting = await bookedAt('09:00')
    await checkInAppointment(db, repos, waiting.id, ctx)
    await bookedAt('10:00') // booked, not arrived
    const started = await bookedAt('11:00')
    await checkInAppointment(db, repos, started.id, ctx)
    await updateAppointmentStatus(db, repos, started.id, 'completed', ctx, 'enc-1') // visit done
    const inConsultation = await bookedAt('11:30')
    await checkInAppointment(db, repos, inConsultation.id, ctx)
    await linkAppointmentToVisit(db, repos, inConsultation.id, 'enc-2', ctx) // with the clinician
    const otherDay = await createAppointment(
      db,
      repos,
      { patientId, programId: 'vitals', scheduledStart: '2020-01-01T09:00:00' },
      ctx,
    )
    await checkInAppointment(db, repos, otherDay.id, ctx)

    const room = await listWaitingRoom(db, repos, today)
    expect(room.map((a) => a.id)).toEqual([waiting.id])
  })

  it('orders by real ARRIVAL, not by scheduled time, with pre-field rows falling back to the plan', async () => {
    // Scheduled 09:00 but arrived last; scheduled 10:00 arrived first — arrival must win.
    const early = await bookedAt('09:00')
    const late = await bookedAt('10:00')
    await repos.appointments.update(
      early.id,
      { status: 'checked-in', checkedInAt: `${today}T10:30:00.000` },
      ctx,
    )
    await repos.appointments.update(
      late.id,
      { status: 'checked-in', checkedInAt: `${today}T10:05:00.000` },
      ctx,
    )
    // Legacy row: checked in before `checkedInAt` existed — sorts by its scheduledStart (09:30).
    const legacy = await bookedAt('09:30')
    await updateAppointmentStatus(db, repos, legacy.id, 'checked-in', ctx)

    const room = await listWaitingRoom(db, repos, today)
    expect(room.map((a) => a.id)).toEqual([legacy.id, late.id, early.id])
  })
})

describe('no-show — only a visit still booked can be missed', () => {
  async function bookedAt(scheduledStart: string) {
    return createAppointment(db, repos, { patientId, programId: 'vitals', scheduledStart }, ctx)
  }

  it('marks a booked appointment absent', async () => {
    const a = await bookedAt('2026-10-01T09:00:00')
    await markNoShowAppointment(db, repos, a.id, ctx)
    expect((await repos.appointments.get(a.id))?.status).toBe('no-show')
  })

  it('refuses a patient already checked in, and leaves them in the waiting room', async () => {
    const a = await bookedAt('2026-10-01T09:00:00')
    await checkInAppointment(db, repos, a.id, ctx)
    await expect(markNoShowAppointment(db, repos, a.id, ctx)).rejects.toBeInstanceOf(
      AppointmentNoShowRefusedError,
    )
    expect((await repos.appointments.get(a.id))?.status).toBe('checked-in')
  })

  it('refuses a visit already over or cancelled', async () => {
    const done = await bookedAt('2026-10-01T09:00:00')
    await updateAppointmentStatus(db, repos, done.id, 'completed', ctx, 'enc-1')
    const cancelled = await bookedAt('2026-10-01T10:00:00')
    await cancelAppointment(db, repos, cancelled.id, ctx)
    for (const a of [done, cancelled]) {
      await expect(markNoShowAppointment(db, repos, a.id, ctx)).rejects.toBeInstanceOf(
        AppointmentNoShowRefusedError,
      )
    }
    expect((await repos.appointments.get(done.id))?.status).toBe('completed')
    expect((await repos.appointments.get(cancelled.id))?.status).toBe('cancelled')
  })
})

describe('reschedule — modify an appointment (#211 criterion 2, "à l\'unité")', () => {
  it('moves a single booked appointment to a new start, carrying its duration', async () => {
    const a = await createAppointment(
      db,
      repos,
      {
        patientId,
        programId: 'general-medicine',
        scheduledStart: '2026-09-01T09:00:00',
        scheduledEnd: '2026-09-01T09:45:00',
        practitionerId: 'prat-1',
      },
      ctx,
    )
    const moved = await rescheduleAppointment(
      db,
      repos,
      a.id,
      { scheduledStart: '2026-09-01T14:00:00' },
      ctx,
    )
    expect(moved.scheduledStart).toBe('2026-09-01T14:00:00')
    expect(moved.scheduledEnd).toBe('2026-09-01T14:45:00') // 45-min length carried onto the new start
    // The cleartext `scheduledStart` index moved with it, so the agenda window finds it at the new time.
    const reread = (await listPatientAppointments(db, repos, patientId)).find((x) => x.id === a.id)
    expect(reread?.scheduledStart).toBe('2026-09-01T14:00:00')
  })

  it('changes practitioner, room, type and duration in one edit', async () => {
    const a = await createAppointment(
      db,
      repos,
      {
        patientId,
        programId: 'general-medicine',
        scheduledStart: '2026-09-02T09:00:00',
        durationMinutes: 30,
        practitionerId: 'prat-1',
        resourceId: 'box-1',
      },
      ctx,
    )
    const edited = await rescheduleAppointment(
      db,
      repos,
      a.id,
      {
        practitionerId: 'prat-2',
        resourceId: 'box-2',
        appointmentType: 'procedure',
        durationMinutes: 60,
      },
      ctx,
    )
    expect(edited.practitionerId).toBe('prat-2')
    expect(edited.resourceId).toBe('box-2')
    expect(edited.appointmentType).toBe('procedure')
    expect(edited.scheduledStart).toBe('2026-09-02T09:00:00') // time unchanged
    expect(edited.scheduledEnd).toBe('2026-09-02T10:00:00') // new 60-min duration
  })

  /**
   * Sync merges field by field. A station that moves the visit and another that only shortens it
   * must not merge into a start after its end: every change of the time sends both fields, so they
   * always come from the same writer.
   */
  it.each([
    ['only its length changes', { durationMinutes: 15 }],
    ['only its start changes', { scheduledStart: '2026-09-03T10:00:00' }],
  ])('sends the start and the end together when %s', async (_, change) => {
    const a = await createAppointment(
      db,
      repos,
      {
        patientId,
        programId: 'general-medicine',
        scheduledStart: '2026-09-03T09:00:00',
        durationMinutes: 30,
        practitionerId: 'prat-1',
      },
      ctx,
    )

    await rescheduleAppointment(db, repos, a.id, change, ctx)

    const sent = await db.changeLog.where('entityId').equals(a.id).last()
    expect(sent?.changedFields).toEqual(expect.arrayContaining(['scheduledStart', 'scheduledEnd']))
  })

  it('refuses to reschedule a non-booked appointment, moving nothing', async () => {
    const a = await createAppointment(
      db,
      repos,
      { patientId, programId: 'vitals', scheduledStart: '2026-09-03T09:00:00' },
      ctx,
    )
    await cancelAppointment(db, repos, a.id, ctx, 'patient annulé')
    await expect(
      rescheduleAppointment(db, repos, a.id, { scheduledStart: '2026-09-03T10:00:00' }, ctx),
    ).rejects.toBeInstanceOf(AppointmentNotReschedulableError)
    const reread = (await listPatientAppointments(db, repos, patientId)).find((x) => x.id === a.id)
    expect(reread?.status).toBe('cancelled')
    expect(reread?.scheduledStart).toBe('2026-09-03T09:00:00')
  })

  it('an empty change returns the appointment untouched', async () => {
    const a = await createAppointment(
      db,
      repos,
      { patientId, programId: 'vitals', scheduledStart: '2026-09-04T09:00:00', durationMinutes: 30 },
      ctx,
    )
    const same = await rescheduleAppointment(db, repos, a.id, {}, ctx)
    expect(same.scheduledStart).toBe(a.scheduledStart)
    expect(same.scheduledEnd).toBe(a.scheduledEnd)
  })

  it('HARD-blocks a move onto a declared unavailability, writing nothing', async () => {
    const a = await createAppointment(
      db,
      repos,
      {
        patientId,
        programId: 'general-medicine',
        scheduledStart: '2026-09-05T09:00:00',
        durationMinutes: 30,
        practitionerId: 'prat-1',
      },
      ctx,
    )
    await declareUnavailability(
      db,
      repos,
      {
        practitionerId: 'prat-1',
        start: '2026-09-05T14:00:00',
        end: '2026-09-05T18:00:00',
        reason: 'leave',
      },
      ctx,
    )
    await expect(
      rescheduleAppointment(db, repos, a.id, { scheduledStart: '2026-09-05T15:00:00' }, ctx),
    ).rejects.toBeInstanceOf(PractitionerUnavailableError)
    const reread = (await listPatientAppointments(db, repos, patientId)).find((x) => x.id === a.id)
    expect(reread?.scheduledStart).toBe('2026-09-05T09:00:00') // unchanged
  })

  it('re-checks availability for the NEW practitioner when only reassigning', async () => {
    const a = await createAppointment(
      db,
      repos,
      {
        patientId,
        programId: 'general-medicine',
        scheduledStart: '2026-09-06T09:00:00',
        durationMinutes: 30,
        practitionerId: 'prat-1',
      },
      ctx,
    )
    await declareUnavailability(
      db,
      repos,
      {
        practitionerId: 'prat-2',
        start: '2026-09-06T08:00:00',
        end: '2026-09-06T12:00:00',
        reason: 'on-call',
      },
      ctx,
    )
    // The time does not move, but the new practitioner is on call over that slot → refused.
    await expect(
      rescheduleAppointment(db, repos, a.id, { practitionerId: 'prat-2' }, ctx),
    ).rejects.toBeInstanceOf(PractitionerUnavailableError)
  })

  it('the appointment being rescheduled never clashes with itself (excludeAppointmentId)', async () => {
    const a = await createAppointment(
      db,
      repos,
      {
        patientId,
        programId: 'general-medicine',
        scheduledStart: '2026-09-07T09:00:00',
        durationMinutes: 30,
        practitionerId: 'prat-1',
      },
      ctx,
    )
    const candidate = {
      practitionerId: 'prat-1',
      start: '2026-09-07T09:00:00',
      end: '2026-09-07T09:30:00',
    }
    // Without exclusion the appointment would be reported as a conflict with its own (unchanged) slot.
    const withoutExclusion = await listSlotConflicts(db, repos, candidate)
    expect(withoutExclusion.map((c) => c.id)).toEqual([a.id])
    const withExclusion = await listSlotConflicts(db, repos, {
      ...candidate,
      excludeAppointmentId: a.id,
    })
    expect(withExclusion).toEqual([])
  })
})

describe('reschedule a recurring series in bulk (#211 criterion 2, "en bloc")', () => {
  const seriesInput = () => ({
    patientId,
    programId: 'cpn',
    scheduledStart: '2026-11-02T09:00:00',
    durationMinutes: 30,
    practitionerId: 'prat-1',
  })
  const weekly4 = { frequency: 'weekly' as const, interval: 1, count: 4 }

  it('shifts every booked occurrence by a delta, keeping their dates and cadence', async () => {
    const series = await createRecurringAppointments(db, repos, seriesInput(), weekly4, ctx)
    const seriesId = series[0].seriesId!
    const updated = await rescheduleAppointmentSeries(
      db,
      repos,
      seriesId,
      patientId,
      { startShiftMinutes: 60 },
      ctx,
    )
    expect(updated).toHaveLength(4)
    const after = (await listPatientAppointments(db, repos, patientId)).filter(
      (a) => a.seriesId === seriesId,
    )
    expect(after.map((a) => a.scheduledStart)).toEqual([
      '2026-11-02T10:00:00',
      '2026-11-09T10:00:00',
      '2026-11-16T10:00:00',
      '2026-11-23T10:00:00',
    ])
    expect(after.every((a) => a.scheduledEnd === `${a.scheduledStart.slice(0, 11)}10:30:00`)).toBe(true)
  })

  it('moving again after a cut mid-series reaches the same targets, without shifting twice', async () => {
    const series = await createRecurringAppointments(db, repos, seriesInput(), weekly4, ctx)
    const seriesId = series[0].seriesId!
    const baselineStarts = Object.fromEntries(series.map((a) => [a.id, a.scheduledStart]))
    const realUpdate = repos.appointments.update.bind(repos.appointments)
    let updates = 0
    const cut = vi.spyOn(repos.appointments, 'update').mockImplementation(async (...args) => {
      updates += 1
      if (updates === 2) throw new Error('power cut')
      return realUpdate(...args)
    })
    await expect(
      rescheduleAppointmentSeries(db, repos, seriesId, patientId, { startShiftMinutes: 60 }, ctx, {
        baselineStarts,
      }),
    ).rejects.toThrow('power cut')
    cut.mockRestore()

    const mid = (await listPatientAppointments(db, repos, patientId))
      .filter((a) => a.seriesId === seriesId)
      .map((a) => a.scheduledStart)
    expect(mid).toContain('2026-11-02T10:00:00')
    expect(mid).toContain('2026-11-09T09:00:00')

    await rescheduleAppointmentSeries(db, repos, seriesId, patientId, { startShiftMinutes: 60 }, ctx, {
      baselineStarts,
    })
    const after = (await listPatientAppointments(db, repos, patientId))
      .filter((a) => a.seriesId === seriesId)
      .map((a) => a.scheduledStart)
    expect(after).toEqual([
      '2026-11-02T10:00:00',
      '2026-11-09T10:00:00',
      '2026-11-16T10:00:00',
      '2026-11-23T10:00:00',
    ])
  })

  it('reassigns the practitioner across the whole series', async () => {
    const series = await createRecurringAppointments(db, repos, seriesInput(), weekly4, ctx)
    const seriesId = series[0].seriesId!
    await rescheduleAppointmentSeries(db, repos, seriesId, patientId, { practitionerId: 'prat-2' }, ctx)
    const after = (await listPatientAppointments(db, repos, patientId)).filter(
      (a) => a.seriesId === seriesId,
    )
    expect(after.every((a) => a.practitionerId === 'prat-2')).toBe(true)
    expect(after.every((a) => a.scheduledStart.endsWith('T09:00:00'))).toBe(true) // times unchanged
  })

  it('touches only still-booked occurrences at or after notBefore', async () => {
    const series = await createRecurringAppointments(db, repos, seriesInput(), weekly4, ctx)
    const seriesId = series[0].seriesId!
    await cancelAppointment(db, repos, series[1].id, ctx) // the 9 Nov occurrence drops out
    const updated = await rescheduleAppointmentSeries(
      db,
      repos,
      seriesId,
      patientId,
      { startShiftMinutes: 30 },
      ctx,
      { notBefore: '2026-11-16T00:00:00' },
    )
    expect(updated.map((a) => a.id).sort()).toEqual([series[2].id, series[3].id].sort())
    const byStart = new Map(
      (await listPatientAppointments(db, repos, patientId))
        .filter((a) => a.seriesId === seriesId)
        .map((a) => [a.id, a.scheduledStart]),
    )
    expect(byStart.get(series[0].id)).toBe('2026-11-02T09:00:00') // before notBefore → untouched
    expect(byStart.get(series[2].id)).toBe('2026-11-16T09:30:00') // moved +30
    expect(byStart.get(series[3].id)).toBe('2026-11-23T09:30:00') // moved +30
  })

  it('fails closed: a bulk shift onto a leave writes NOTHING (series never half-moved)', async () => {
    const series = await createRecurringAppointments(db, repos, seriesInput(), weekly4, ctx)
    const seriesId = series[0].seriesId!
    // A leave that only the shifted 16 Nov occurrence (10:00–10:30) would hit.
    await declareUnavailability(
      db,
      repos,
      {
        practitionerId: 'prat-1',
        start: '2026-11-16T10:00:00',
        end: '2026-11-16T11:00:00',
        reason: 'training',
      },
      ctx,
    )
    await expect(
      rescheduleAppointmentSeries(db, repos, seriesId, patientId, { startShiftMinutes: 60 }, ctx),
    ).rejects.toBeInstanceOf(PractitionerUnavailableError)
    const after = (await listPatientAppointments(db, repos, patientId)).filter(
      (a) => a.seriesId === seriesId,
    )
    expect(after.map((a) => a.scheduledStart).sort()).toEqual([
      '2026-11-02T09:00:00',
      '2026-11-09T09:00:00',
      '2026-11-16T09:00:00',
      '2026-11-23T09:00:00',
    ])
  })
})

describe('conflict detection stays correct after sync between two workstations (#211 criterion 4)', () => {
  // A faithful two-station model without the HTTP server: two Dexie DBs sharing one facility DEK. The
  // sync receive path stores the sealed row; copying it A→B is what B ends up with, and — holding the
  // same DEK — B can hydrate it. If the sealed `practitionerId`/`scheduledEnd` survive the crossing,
  // B's conflict detection sees A's booking; otherwise the double-booking alert stays silent on B.
  interface Station {
    db: KenelafiaDB
    repos: Repositories
    dbName: string
    patientId: string
  }
  let stationA: Station
  let stationB: Station

  async function makeStation(tag: string, dekBytes: Uint8Array): Promise<Station> {
    const name = `test-appt-2ws-${tag}-${dbCounter++}`
    const database = openDb(name)
    const kp = new SessionKeyProvider()
    kp.setDek(await importDek(dekBytes))
    const r = makeRepositories(database, kp)
    const site: SiteSingleton = {
      key: SINGLETON.site,
      siteId: ctx.siteId,
      name: 'CSCOM',
      codePrefix: 'CSK',
      createdAt: nowIso(),
      enrolledBy: ctx.userId,
    }
    await database.singletons.put(site)
    const p = await r.patients.create(
      {
        family: 'Traore',
        given: ['Awa'],
        gender: 'female',
        birthDate: '2000-01-01',
        birthDatePrecision: 'day',
        birthDateEstimated: false,
      },
      ctx,
    )
    return { db: database, repos: r, dbName: name, patientId: p.id }
  }

  // Land a source station's row verbatim on the target — the sealed envelope and the cleartext clearKeys,
  // exactly as the sync receive path would write it.
  async function syncAppointment(from: Station, to: Station, id: string): Promise<void> {
    const raw = await from.db.appointments.get(id)
    if (!raw) throw new Error(`appointment ${id} not found on source station`)
    await to.db.appointments.put(raw)
  }
  async function syncUnavailability(from: Station, to: Station, id: string): Promise<void> {
    const raw = await from.db.practitionerUnavailabilities.get(id)
    if (!raw) throw new Error(`unavailability ${id} not found on source station`)
    await to.db.practitionerUnavailabilities.put(raw)
  }

  beforeEach(async () => {
    const dekBytes = generateDek() // ONE facility key, shared by both stations
    stationA = await makeStation('a', dekBytes)
    stationB = await makeStation('b', dekBytes)
  })
  afterEach(async () => {
    stationA.db.close()
    await Dexie.delete(stationA.dbName)
    stationB.db.close()
    await Dexie.delete(stationB.dbName)
  })

  it('a booking on station A is detected as a double-book on station B after sync', async () => {
    const a = await createAppointment(
      stationA.db,
      stationA.repos,
      {
        patientId: stationA.patientId,
        programId: 'general-medicine',
        scheduledStart: '2026-10-01T09:00:00',
        scheduledEnd: '2026-10-01T09:30:00',
        practitionerId: 'prat-1',
      },
      ctx,
    )
    const candidate = {
      practitionerId: 'prat-1',
      start: '2026-10-01T09:15:00',
      end: '2026-10-01T09:45:00',
    }
    // Before sync, station B knows nothing → no clash.
    expect(await listSlotConflicts(stationB.db, stationB.repos, candidate)).toEqual([])
    await syncAppointment(stationA, stationB, a.id)
    // After sync, B decrypts A's sealed practitionerId and sees the overlap.
    const after = await listSlotConflicts(stationB.db, stationB.repos, candidate)
    expect(after.map((c) => c.id)).toEqual([a.id])
  })

  it('a room clash on station A is detected on station B after sync', async () => {
    const a = await createAppointment(
      stationA.db,
      stationA.repos,
      {
        patientId: stationA.patientId,
        programId: 'general-medicine',
        scheduledStart: '2026-10-02T09:00:00',
        scheduledEnd: '2026-10-02T09:30:00',
        practitionerId: 'prat-1',
        resourceId: 'salle-echo',
      },
      ctx,
    )
    await syncAppointment(stationA, stationB, a.id)
    // A different practitioner, same room, overlapping slot → the room clash is visible on B.
    const clash = await listResourceConflicts(stationB.db, stationB.repos, {
      practitionerId: 'prat-9',
      start: '2026-10-02T09:15:00',
      end: '2026-10-02T09:45:00',
      resourceId: 'salle-echo',
    })
    expect(clash.map((c) => c.id)).toEqual([a.id])
  })

  it('an unavailability declared on station A blocks a booking on station B after sync', async () => {
    const u = await declareUnavailability(
      stationA.db,
      stationA.repos,
      {
        practitionerId: 'prat-1',
        start: '2026-10-03T08:00:00',
        end: '2026-10-03T12:00:00',
        reason: 'leave',
      },
      ctx,
    )
    // Before sync, B does not know the leave → booking succeeds (the honest pre-sync residual).
    const ok = await createAppointment(
      stationB.db,
      stationB.repos,
      {
        patientId: stationB.patientId,
        programId: 'vitals',
        scheduledStart: '2026-10-03T09:00:00',
        durationMinutes: 30,
        practitionerId: 'prat-1',
      },
      ctx,
    )
    expect(ok.status).toBe('booked')
    await syncUnavailability(stationA, stationB, u.id)
    // Once B has the window, the hard block holds there too.
    await expect(
      createAppointment(
        stationB.db,
        stationB.repos,
        {
          patientId: stationB.patientId,
          programId: 'vitals',
          scheduledStart: '2026-10-03T10:00:00',
          durationMinutes: 30,
          practitionerId: 'prat-1',
        },
        ctx,
      ),
    ).rejects.toBeInstanceOf(PractitionerUnavailableError)
  })
})
