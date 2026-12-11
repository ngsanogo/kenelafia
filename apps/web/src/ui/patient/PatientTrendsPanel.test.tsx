// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import Dexie from 'dexie'
import { openDb, type KenelafiaDB } from '@/repo/db/schema'
import { makeRepositories, type Repositories } from '@/repo/repositories'
import { SessionKeyProvider } from '@/repo/keyProvider'
import { generateDek, importDek } from '@/core/keyvault'
import type { WriteContext } from '@/repo/repository'
import { SINGLETON, type SiteSingleton } from '@kenelafia/domain/identity'
import { nowIso } from '@/core/clock'
import { recordObservation, startEncounter } from '@/repo/clinical'
import { PatientTrendsPanel } from './PatientTrendsPanel'
import { S } from '@/i18n'

let dbCounter = 0
let db: KenelafiaDB
let repos: Repositories
let dbName: string
const ctx: WriteContext = {
  siteId: 'site-1',
  deviceId: 'device-1',
  userId: 'user-1',
  role: 'ItAdmin',
}

async function recordWeight(patientId: string, weightKg: number, date: string) {
  const enc = await startEncounter(
    db,
    repos,
    { patientId, typeCode: 'GEN', typeLabel: 'Consultation', at: date },
    ctx,
  )
  await recordObservation(
    db,
    repos,
    { encounterId: enc.id, patientId, conceptCode: 'poids', value: weightKg, effectiveDateTime: date },
    ctx,
  )
}

async function makePatient(gender: 'female' | 'male' | 'other', birthDate: string): Promise<string> {
  const p = await repos.patients.create(
    {
      family: 'Traoré',
      given: ['Fatoumata'],
      gender,
      birthDate,
      birthDatePrecision: 'day',
      birthDateEstimated: false,
    },
    ctx,
  )
  return p.id
}

beforeEach(async () => {
  dbName = `test-trends-panel-${dbCounter++}`
  db = openDb(dbName)
  // Without a DEK the repo writes cleartext and sealed reads silently pass.
  const kp = new SessionKeyProvider()
  kp.setDek(await importDek(generateDek()))
  repos = makeRepositories(db, kp)
  const site: SiteSingleton = {
    key: SINGLETON.site,
    siteId: ctx.siteId,
    name: 'CSCOM',
    codePrefix: 'CSK',
    createdAt: nowIso(),
    enrolledBy: ctx.userId,
  }
  await db.singletons.put(site)
})

afterEach(async () => {
  cleanup()
  db.close()
  await Dexie.delete(dbName)
})

describe('PatientTrendsPanel — weight chart without a growth reference', () => {
  it('shows the recorded weights and does not claim a z-score', async () => {
    const patient = await makePatient('female', '2025-01-01')
    await recordWeight(patient, 7.0, '2025-06-15')
    await recordWeight(patient, 7.6, '2025-08-15')

    render(
      <PatientTrendsPanel
        rt={{ db, repos } as never}
        session={
          {
            user: { role: 'Physician' },
            permissionOverrides: null,
          } as never
        }
        patient={{ id: patient, birthDate: '2025-01-01', gender: 'female' }}
      />,
    )

    expect(await screen.findByText(S.patient.trendsTitle)).toBeInTheDocument()
    expect(screen.getByText(S.patient.trendsPediatricHint)).toBeInTheDocument()
    expect(screen.queryByText(S.growth.zScoreUnavailable)).toBeNull()
  })
})
