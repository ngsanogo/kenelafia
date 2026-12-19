import { afterEach, describe, expect, it } from 'vitest'
import Dexie from 'dexie'
import { createRuntime, type AppRuntime } from '@/app/runtime'
import { enroll } from '@/auth/enrollment'
import { authenticate, type Session } from '@/auth/session'
import { addUser } from '@/auth/userManagement'
import { seedDefaultTariffs } from '@/repo/billing'
import { DEMO_MARKER } from '@kenelafia/domain/demoData'
import { enrollPatient, recordTransition } from '@/repo/programs'
import { startEncounter } from '@/repo/clinical'
import { ensureDemoToday } from './demoToday'

const PASSWORD = 'SecurePass2024!'
const DAY = '2026-10-14'
let counter = 0
const runtimes: AppRuntime[] = []

/** A facility with the demo's three clinicians, a few seeded patients and its tariffs. */
async function clinic(): Promise<{ rt: AppRuntime; session: Session }> {
  const rt = await createRuntime(`demo-today-${counter++}`)
  runtimes.push(rt)
  const { site } = await enroll(rt, {
    siteName: 'Cabinet',
    codePrefix: 'CAB',
    userName: 'Dr Administrateur',
    username: 'admin',
    role: 'ItAdmin',
    password: PASSWORD,
  })
  const auth = await authenticate(rt, site, 'admin', PASSWORD)
  if (!auth?.session.dek) throw new Error('expected an unlocked session')
  rt.keyProvider.setDek(auth.session.dek)
  rt.readGuard.set({ kind: 'session', ctx: { role: 'ItAdmin' } })
  const session = auth.session
  for (const [username, role, name] of [
    ['medecin', 'Physician', 'Dr Amadou Diallo'],
    ['sagefemme', 'Midwife', 'Fatoumata Sidibé'],
    ['infirmier', 'Nurse', 'Seydou Traoré'],
  ] as const) {
    const added = await addUser(rt, session, PASSWORD, { name, username, role, password: PASSWORD })
    if (!added.ok) throw new Error(`could not add ${username}`)
  }
  const people = [
    { family: 'Traoré', given: ['Modibo'], gender: 'male', birthDate: '1980-06-30' },
    { family: 'Konaté', given: ['Aïssata'], gender: 'female', birthDate: '1993-02-11' },
    { family: 'Doumbia', given: ['Bakary'], gender: 'male', birthDate: '2024-05-02' },
  ] as const
  for (const p of people) {
    await rt.repos.patients.create(
      {
        family: p.family,
        given: [...p.given],
        gender: p.gender,
        birthDate: p.birthDate,
        birthDatePrecision: 'day',
        birthDateEstimated: false,
        adminNotes: DEMO_MARKER,
      },
      session.ctx,
    )
  }
  await seedDefaultTariffs(rt.db, rt.repos, session.ctx)
  return { rt, session }
}

afterEach(async () => {
  for (const rt of runtimes.splice(0)) {
    rt.db.close()
    await Dexie.delete(rt.db.name)
  }
})

describe('ensureDemoToday', () => {
  it('shows the day as it stands at the hour the demo is opened', async () => {
    const { rt, session } = await clinic()

    const first = await ensureDemoToday(rt, session, `${DAY}T10:05:00`)

    const today = (await rt.repos.appointments.listActive()).filter((a) =>
      a.scheduledStart.startsWith(DAY),
    )
    expect(first.created).toBe(today.length)
    const users = await rt.repos.users.listActive()
    const doctor = users.find((u) => u.username === 'medecin')?.id
    const mine = today
      .filter((a) => a.practitionerId === doctor)
      .sort((a, b) => a.scheduledStart.localeCompare(b.scheduledStart))
    expect(mine.map((a) => a.scheduledStart.slice(11, 16))).toEqual([
      '08:00',
      '08:20',
      '08:40',
      '09:00',
      '09:20',
      '09:40',
      '10:00',
      '10:20',
      '14:30',
      '14:50',
      '15:10',
      '15:30',
      '15:50',
    ])
    const past = mine.slice(0, 6)
    expect(past.every((a) => a.status === 'completed' || a.status === 'no-show')).toBe(true)
    expect(past.filter((a) => a.status === 'completed').every((a) => a.encounterId)).toBe(true)
    expect(mine[6]).toMatchObject({ status: 'checked-in' })
    expect(mine[6].encounterId).toBeDefined()
    expect(mine[7]).toMatchObject({ status: 'checked-in' })
    expect(mine[7].encounterId).toBeUndefined()
    expect(mine.slice(8).every((a) => a.status === 'booked')).toBe(true)

    const invoices = await rt.repos.invoices.listActive()
    const finished = today.filter((a) => a.status === 'completed')
    expect(invoices).toHaveLength(finished.length)
    const payments = await rt.repos.payments.listActive()
    expect(payments.length).toBeGreaterThan(0)
    expect(payments.length).toBeLessThan(invoices.length)
  })

  it('writes the day once, however many times or workstations open it', async () => {
    const { rt, session } = await clinic()
    await ensureDemoToday(rt, session, `${DAY}T10:05:00`)
    const before = (await rt.repos.appointments.listActive()).length

    const again = await ensureDemoToday(rt, session, `${DAY}T11:30:00`)

    expect(again.created).toBe(0)
    expect(await rt.repos.appointments.listActive()).toHaveLength(before)
  })

  it('writes each appointment once, already in its state, so no workstation pulls it half-written', async () => {
    const { rt, session } = await clinic()

    await ensureDemoToday(rt, session, `${DAY}T10:05:00`)

    // One changelog entry per appointment (final status), not a stepwise status chain.
    const today = (await rt.repos.appointments.listActive()).filter((a) =>
      a.scheduledStart.startsWith(DAY),
    )
    const ids = new Set(today.map((a) => a.id))
    const changes = (await rt.db.changeLog.toArray()).filter(
      (c) => c.entityType === 'Appointment' && ids.has(c.entityId),
    )
    expect(changes).toHaveLength(today.length)
  })

  it('does not book today a woman the desk is told to call back as lost to follow-up', async () => {
    const { rt, session } = await clinic()
    const konate = (await rt.repos.patients.listActive()).find((p) => p.family === 'Konaté')
    if (!konate) throw new Error('expected Konaté')
    const enrollment = await enrollPatient(
      rt.db,
      rt.repos,
      { patientId: konate.id, programId: 'cpn' },
      session.ctx,
    )
    await recordTransition(
      rt.db,
      rt.repos,
      {
        enrollmentId: enrollment.id,
        workflowCode: 'suivi',
        stateCode: 'perdue-de-vue',
        effectiveAt: `${DAY}T07:00:00.000Z`,
      },
      session.ctx,
    )

    await ensureDemoToday(rt, session, `${DAY}T10:05:00`)

    const hers = (await rt.repos.appointments.listActive()).filter(
      (a) => a.patientId === konate.id && a.scheduledStart.startsWith(DAY),
    )
    expect(hers).toEqual([])
  })

  it("applies the desk's inactivity rule before booking: a woman unseen for 70 days is not booked", async () => {
    const { rt, session } = await clinic()
    const konate = (await rt.repos.patients.listActive()).find((p) => p.family === 'Konaté')
    if (!konate) throw new Error('expected Konaté')
    await enrollPatient(rt.db, rt.repos, { patientId: konate.id, programId: 'cpn' }, session.ctx)
    // Her last visit, 70 days before; nothing has flagged her yet (the desk has not opened today).
    const seen = new Date(`${DAY}T09:00:00.000Z`)
    seen.setUTCDate(seen.getUTCDate() - 70)
    await startEncounter(
      rt.db,
      rt.repos,
      { patientId: konate.id, typeCode: 'CPN1', typeLabel: 'CPN 1', at: seen.toISOString() },
      session.ctx,
    )

    await ensureDemoToday(rt, session, `${DAY}T10:05:00`)

    const hers = (await rt.repos.appointments.listActive()).filter(
      (a) => a.patientId === konate.id && a.scheduledStart.startsWith(DAY),
    )
    expect(hers).toEqual([])
  })

  it('books one record per person: a near-duplicate of a patient already booked is left out', async () => {
    const { rt, session } = await clinic()
    // The same woman registered twice, the second time with an estimated birth date.
    await rt.repos.patients.create(
      {
        family: 'Konaté',
        given: ['Aïssata'],
        gender: 'female',
        birthDate: '1992-01-01',
        birthDatePrecision: 'year',
        birthDateEstimated: true,
        adminNotes: DEMO_MARKER,
      },
      session.ctx,
    )
    rt.patientIndex.replaceAll(await rt.repos.patients.listActive())

    await ensureDemoToday(rt, session, `${DAY}T10:05:00`)

    const konate = new Set(
      (await rt.repos.patients.listActive()).filter((p) => p.family === 'Konaté').map((p) => p.id),
    )
    const booked = (await rt.repos.appointments.listActive()).filter(
      (a) => konate.has(a.patientId) && a.scheduledStart.startsWith(DAY),
    )
    expect(new Set(booked.map((a) => a.patientId)).size).toBe(1)
  })

  it('writes nothing for a person who may not book', async () => {
    const { rt, session } = await clinic()
    const cashier = { ...session, ctx: { ...session.ctx, role: 'Cashier' as const } }
    const result = await ensureDemoToday(
      rt,
      { ...cashier, user: { ...session.user, role: 'Cashier' } },
      `${DAY}T10:05:00`,
    )
    expect(result.created).toBe(0)
  })
})
