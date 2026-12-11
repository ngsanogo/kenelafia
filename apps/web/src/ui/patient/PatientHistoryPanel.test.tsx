// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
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
import { PatientHistoryPanel } from './PatientHistoryPanel'
import { S } from '@/i18n'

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

async function recordHistory(conceptCode: string, value: string[], date: string) {
  const enc = await startEncounter(
    db,
    repos,
    { patientId, typeCode: 'GEN', typeLabel: 'Consultation', at: date },
    ctx,
  )
  await recordObservation(
    db,
    repos,
    { encounterId: enc.id, patientId, conceptCode, value, effectiveDateTime: date },
    ctx,
  )
}

beforeEach(async () => {
  dbName = `test-history-panel-${dbCounter++}`
  db = openDb(dbName)
  // Repositories built with a DEK, as in production: without a key the repo writes in cleartext and
  // the suite would stay green on broken code.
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
  const p = await repos.patients.create(
    {
      family: 'Diallo',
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
  cleanup()
  db.close()
  await Dexie.delete(dbName)
})

describe('PatientHistoryPanel', () => {
  it('groups structured history by family', async () => {
    await recordHistory('atcd-medicaux-codes', ['HTA_CHRONIQUE'], '2026-01-10')
    await recordHistory('atcd-familiaux-codes', ['HTA_FAM'], '2026-02-01')

    render(<PatientHistoryPanel rt={{ db, repos } as never} patientId={patientId} />)

    expect(await screen.findByText(S.history.familyMedical)).toBeInTheDocument()
    expect(screen.getByText(/HTA chronique/i)).toBeInTheDocument()
    expect(screen.getByText(S.history.familyFamily)).toBeInTheDocument()
    expect(screen.getByText(/HTA familiale/i)).toBeInTheDocument()
  })

  it('renders nothing when the patient has no coded history', async () => {
    const { container } = render(
      <PatientHistoryPanel rt={{ db, repos } as never} patientId={patientId} />,
    )
    await waitFor(() => expect(container).toBeEmptyDOMElement())
    expect(screen.queryByText(S.history.title)).toBeNull()
  })

  it('calls onOpenEncounter with the most recent encounter id', async () => {
    await recordHistory('atcd-medicaux-codes', ['HTA_CHRONIQUE'], '2026-01-10')
    const onOpen = vi.fn()
    render(
      <PatientHistoryPanel rt={{ db, repos } as never} patientId={patientId} onOpenEncounter={onOpen} />,
    )
    const link = await screen.findByRole('button', { name: /HTA chronique/i })
    fireEvent.click(link)
    expect(onOpen).toHaveBeenCalledTimes(1)
    expect(typeof onOpen.mock.calls[0][0]).toBe('string')
  })
})
