// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import Dexie from 'dexie'
import { createRuntime, type AppRuntime } from '@/app/runtime'
import { enroll } from '@/auth/enrollment'
import { authenticate, type Session } from '@/auth/session'
import { finishEncounter, startEncounter } from '@/repo/clinical'
import { S } from '@/i18n'
import type { Patient } from '@kenelafia/domain/entities'
import { OpenVisitBanner } from './OpenVisitBanner'

/** Open-visit banner under a physician read guard (history lists finished visits only). */
let openRuntimes: AppRuntime[] = []
const dbNames: string[] = []
let counter = 0

async function setup(): Promise<{ rt: AppRuntime; session: Session; patient: Patient }> {
  const dbName = `kenelafia-open-visit-banner-${counter++}`
  dbNames.push(dbName)
  const rt = await createRuntime(dbName)
  openRuntimes.push(rt)
  const password = 'SecurePass2024!'
  const { site, user } = await enroll(rt, {
    siteName: 'Cabinet',
    codePrefix: 'CAB',
    userName: 'Dr Amadou',
    username: 'amadou',
    role: 'Physician',
    password,
  })
  const auth = await authenticate(rt, site, 'amadou', password)
  if (!auth?.session.dek) throw new Error('expected unlocked DEK')
  rt.keyProvider.setDek(auth.session.dek)
  rt.readGuard.set({ kind: 'session', ctx: { role: user.role } })
  const patient = await rt.repos.patients.create(
    {
      family: 'Traoré',
      given: ['Modibo'],
      gender: 'male',
      birthDate: '1980-06-30',
      birthDatePrecision: 'day',
      birthDateEstimated: false,
    },
    auth.session.ctx,
  )
  return { rt, session: auth.session, patient }
}

afterEach(async () => {
  cleanup()
  for (const rt of openRuntimes) rt.db.close()
  openRuntimes = []
  await Promise.all(dbNames.splice(0).map((n) => Dexie.delete(n)))
})

describe('OpenVisitBanner', () => {
  it('names the visit still in progress and resumes it', async () => {
    const { rt, session, patient } = await setup()
    const open = await startEncounter(
      rt.db,
      rt.repos,
      { patientId: patient.id, typeCode: 'MG', typeLabel: 'Consultation générale', at: '2026-10-14' },
      session.ctx,
    )
    const onResume = vi.fn()
    render(<OpenVisitBanner rt={rt} session={session} patient={patient} onResume={onResume} />)

    expect(await screen.findByText(S.encounter.openVisitTitle)).toBeInTheDocument()
    expect(screen.getByText(/Consultation générale, 14 oct\., Dr Amadou/)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: S.encounter.resume }))
    expect(onResume).toHaveBeenCalledWith(
      expect.objectContaining({
        encounter: expect.objectContaining({ id: open.id }),
        programId: 'general-medicine',
      }),
    )
  })

  it('says nothing once every visit is finished', async () => {
    const { rt, session, patient } = await setup()
    const done = await startEncounter(
      rt.db,
      rt.repos,
      { patientId: patient.id, typeCode: 'MG', typeLabel: 'Consultation générale', at: '2026-10-14' },
      session.ctx,
    )
    await finishEncounter(rt.db, rt.repos, done.id, '2026-10-14T11:00:00.000Z', session.ctx)
    // Second banner with an open visit must render — proves this read finished empty.
    const other = await rt.repos.patients.create(
      {
        family: 'Keita',
        given: ['Awa'],
        gender: 'female',
        birthDate: '1990-01-01',
        birthDatePrecision: 'day',
        birthDateEstimated: false,
      },
      session.ctx,
    )
    await startEncounter(
      rt.db,
      rt.repos,
      { patientId: other.id, typeCode: 'MG', typeLabel: 'Consultation générale', at: '2026-10-14' },
      session.ctx,
    )
    render(
      <>
        <OpenVisitBanner rt={rt} session={session} patient={patient} onResume={vi.fn()} />
        <OpenVisitBanner rt={rt} session={session} patient={other} onResume={vi.fn()} />
      </>,
    )
    expect(await screen.findAllByRole('button', { name: S.encounter.resume })).toHaveLength(1)
  })
})
