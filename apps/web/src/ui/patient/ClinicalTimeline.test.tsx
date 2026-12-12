// @vitest-environment jsdom
import 'fake-indexeddb/auto'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { cleanup, render, screen, within } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import Dexie from 'dexie'
import type { AppRuntime } from '@/app/runtime'
import type { Session } from '@/auth/session'
import { generateDek, importDek } from '@/core/keyvault'
import { recordAllergy } from '@/repo/allergies'
import { openDb, type KenelafiaDB } from '@/repo/db/schema'
import { orderImaging } from '@/repo/imaging'
import { SessionKeyProvider } from '@/repo/keyProvider'
import { makeRepositories, type Repositories } from '@/repo/repositories'
import type { WriteContext } from '@/repo/repository'
import type { Patient } from '@kenelafia/domain/entities'
import { SINGLETON, type SiteSingleton } from '@kenelafia/domain/identity'
import { ClinicalTimeline } from './ClinicalTimeline'

const ctx: WriteContext = {
  siteId: 'site-1',
  deviceId: 'device-1',
  userId: 'user-1',
  role: 'Physician',
}
const session = { user: { id: 'user-1', role: 'Physician' }, ctx } as unknown as Session

let counter = 0
let dbName: string
let db: KenelafiaDB
let repos: Repositories
let site: SiteSingleton
let patient: Patient

beforeEach(async () => {
  dbName = `test-timeline-ui-${counter++}`
  db = openDb(dbName)
  const keys = new SessionKeyProvider()
  keys.setDek(await importDek(generateDek()))
  repos = makeRepositories(db, keys)
  site = {
    key: SINGLETON.site,
    siteId: ctx.siteId,
    name: 'Cabinet',
    codePrefix: 'CAB',
    createdAt: '2026-01-01T08:00:00',
    enrolledBy: ctx.userId,
    moduleFlags: { imaging: true },
  }
  await db.singletons.put(site)
  patient = await repos.patients.create(
    {
      family: 'Keita',
      given: ['Aminata'],
      gender: 'female',
      birthDate: '1990-05-15',
      birthDatePrecision: 'day',
      birthDateEstimated: false,
    },
    ctx,
  )
})

afterEach(async () => {
  cleanup()
  db.close()
  await Dexie.delete(dbName)
})

describe('ClinicalTimeline', () => {
  it('says each event in words: what was asked for, then the detail', async () => {
    const patientId = patient.id
    await orderImaging(
      db,
      repos,
      {
        patientId,
        modality: 'radiography',
        indication: 'Toux',
        bodySite: 'Thorax',
        orderedAt: '2026-03-02T09:00:00',
      },
      ctx,
    )
    await recordAllergy(
      db,
      repos,
      {
        patientId,
        allergenCode: 'PENICILLINE',
        reaction: 'Urticaire',
        recordedAt: '2026-03-01T09:00:00',
      },
      ctx,
    )
    render(
      <ClinicalTimeline
        rt={{ db, repos } as unknown as AppRuntime}
        session={session}
        patient={patient}
        site={site}
        onOpenEncounter={() => {}}
        onNavigateTarget={() => {}}
      />,
    )
    const rows = within(await screen.findByRole('table')).getAllByRole('button')
    expect(rows.map((row) => row.textContent)).toEqual([
      'Radiographie — Thorax',
      'Pénicilline — Urticaire',
    ])
  })
})
