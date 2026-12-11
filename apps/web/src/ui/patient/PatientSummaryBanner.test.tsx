// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import Dexie from 'dexie'
import { createRuntime, type AppRuntime } from '@/app/runtime'
import { enroll } from '@/auth/enrollment'
import { authenticate, type Session } from '@/auth/session'
import { saveObservation, startEncounter } from '@/repo/clinical'
import { inTimeZone } from '@/test/timeZone'
import type { Patient } from '@kenelafia/domain/entities'
import { PatientSummaryBanner } from './PatientSummaryBanner'

/** Each summary value carries its own measurement day when it is not from the latest visit. */
let openRuntimes: AppRuntime[] = []
const dbNames: string[] = []
let counter = 0

async function setup(): Promise<{ rt: AppRuntime; session: Session; patient: Patient }> {
  const dbName = `kenelafia-summary-banner-${counter++}`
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

describe('PatientSummaryBanner — each value with its own day', () => {
  inTimeZone('UTC')

  it('dates the values that are not from the latest measures', async () => {
    const { rt, session, patient } = await setup()
    const visit = async (at: string, values: Record<string, number>) => {
      const enc = await startEncounter(
        rt.db,
        rt.repos,
        { patientId: patient.id, typeCode: 'VITALS', typeLabel: 'Constantes', at },
        session.ctx,
      )
      for (const [conceptCode, value] of Object.entries(values)) {
        await saveObservation(
          rt.db,
          rt.repos,
          { encounterId: enc.id, patientId: patient.id, conceptCode, value, effectiveDateTime: at },
          session.ctx,
        )
      }
    }
    await visit('2026-10-06', { poids: 75.8, taille: 176, spo2: 97 })
    await visit('2026-10-14', { poids: 74 })

    render(<PatientSummaryBanner rt={rt} patient={patient} />)

    expect(await screen.findByText(/Dernières mesures du 14 oct\./)).toBeInTheDocument()
    const term = (label: string) => screen.getByText(label, { selector: 'dt' }).nextElementSibling
    expect(term('Poids')?.textContent).toBe('74 kg')
    expect(term('Taille')?.textContent).toBe('176 cm (6 oct.)')
    expect(term('SpO₂')?.textContent).toBe('97 % (6 oct.)')
    expect(term('IMC')?.textContent).toBe('24,5 (6 oct.)')
  })

  it('names the threshold rule when a vital is out of range', async () => {
    const { rt, session, patient } = await setup()
    const enc = await startEncounter(
      rt.db,
      rt.repos,
      {
        patientId: patient.id,
        typeCode: 'VITALS',
        typeLabel: 'Constantes',
        at: '2026-10-14T10:00:00.000Z',
      },
      session.ctx,
    )
    await saveObservation(
      rt.db,
      rt.repos,
      {
        encounterId: enc.id,
        patientId: patient.id,
        conceptCode: 'temperature',
        value: 38.5,
        effectiveDateTime: '2026-10-14T10:00:00.000Z',
      },
      session.ctx,
    )

    render(<PatientSummaryBanner rt={rt} patient={patient} />)

    expect(await screen.findByText(/38,5/)).toBeInTheDocument()
    expect(screen.getByText(/fièvre/i)).toBeInTheDocument()
    expect(screen.queryByText(/hors seuil/i)).not.toBeInTheDocument()
  })
})
