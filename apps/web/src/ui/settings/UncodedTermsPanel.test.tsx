// @vitest-environment jsdom
/**
 * The term-coding queue in Settings. Sabotage: drop the panel from Settings — nothing can
 * resolve an uncoded term and this suite has no screen to drive; store the free text as the assigned
 * code — `mapUncodedTerm` refuses it and the coding case reads the failure.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import Dexie from 'dexie'
import { openDb, type KenelafiaDB } from '@/repo/db/schema'
import { makeRepositories, type Repositories } from '@/repo/repositories'
import { SessionKeyProvider } from '@/repo/keyProvider'
import { generateDek, importDek } from '@/core/keyvault'
import type { WriteContext } from '@/repo/repository'
import { SINGLETON, type SiteSingleton } from '@kenelafia/domain/identity'
import { nowIso } from '@/core/clock'
import { saveObservation, startEncounter } from '@/repo/clinical'
import { uncodedTermCounts } from '@/repo/uncodedTerms'
import type { AppRuntime } from '@/app/runtime'
import { S, fmt } from '@/i18n'
import { UncodedTermsPanel } from './UncodedTermsPanel'

let counter = 0
let dbName: string
let db: KenelafiaDB
let repos: Repositories
const ctx: WriteContext = { siteId: 'site-1', deviceId: 'd1', userId: 'u1', role: 'Physician' }

async function fileFreeTextDiagnosis(text: string) {
  const p = await repos.patients.create(
    {
      family: 'Coulibaly',
      given: ['Awa'],
      gender: 'female',
      birthDate: '1990-01-01',
      birthDatePrecision: 'day',
      birthDateEstimated: false,
    },
    ctx,
  )
  const enc = await startEncounter(
    db,
    repos,
    { patientId: p.id, typeCode: 'CONS', typeLabel: 'Consultation', at: '2026-04-01' },
    ctx,
  )
  await saveObservation(
    db,
    repos,
    {
      encounterId: enc.id,
      patientId: p.id,
      conceptCode: 'diagnostic-principal',
      value: text,
      effectiveDateTime: '2026-04-01',
    },
    ctx,
  )
}

function renderPanel() {
  render(<UncodedTermsPanel rt={{ db, repos } as unknown as AppRuntime} ctx={ctx} />)
}

beforeEach(async () => {
  dbName = `test-uncoded-terms-panel-${counter++}`
  db = openDb(dbName)
  const kp = new SessionKeyProvider()
  kp.setDek(await importDek(generateDek()))
  repos = makeRepositories(db, kp)
  await db.singletons.put({
    key: SINGLETON.site,
    siteId: ctx.siteId,
    name: 'Cabinet',
    codePrefix: 'CAB',
    createdAt: nowIso(),
    enrolledBy: ctx.userId,
  } satisfies SiteSingleton)
})

afterEach(async () => {
  cleanup()
  db.close()
  await Dexie.delete(dbName)
})

describe('UncodedTermsPanel', () => {
  it('says the queue is empty when no term waits', async () => {
    renderPanel()
    expect(await screen.findByText(S.settings.termsEmpty)).toBeInTheDocument()
  })

  it('codes a waiting term with a catalog diagnosis, and counts it as coded', async () => {
    await fileFreeTextDiagnosis('Palu grave chez la femme enceinte')
    renderPanel()
    expect(await screen.findByText(/Palu grave chez la femme enceinte/)).toBeInTheDocument()
    expect(
      screen.getByText(fmt(S.settings.termsCounts, { proposed: 1, mapped: 0, rejected: 0 })),
    ).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: S.settings.termsMap }))
    fireEvent.change(screen.getByPlaceholderText(S.patient.problemsSearchPlaceholder), {
      target: { value: 'paludisme' },
    })
    fireEvent.click(await screen.findByRole('button', { name: 'Paludisme' }))
    fireEvent.click(screen.getByRole('button', { name: S.settings.termsMapSave }))
    expect(await screen.findByText(S.settings.termsMapped)).toBeInTheDocument()
    expect(await screen.findByText(S.settings.termsEmpty)).toBeInTheDocument()
    expect(await uncodedTermCounts(db)).toEqual({ proposed: 0, mapped: 1, rejected: 0 })
  })

  it('dismisses a term only after confirm, and keeps it counted', async () => {
    await fileFreeTextDiagnosis('Douleurs diffuses')
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false)
    renderPanel()
    fireEvent.click(await screen.findByRole('button', { name: S.settings.termsReject }))
    await vi.waitFor(() => expect(confirm).toHaveBeenCalled())
    expect(await uncodedTermCounts(db)).toEqual({ proposed: 1, mapped: 0, rejected: 0 })

    confirm.mockReturnValue(true)
    fireEvent.click(screen.getByRole('button', { name: S.settings.termsReject }))
    expect(await screen.findByText(S.settings.termsRejected)).toBeInTheDocument()
    expect(await uncodedTermCounts(db)).toEqual({ proposed: 0, mapped: 0, rejected: 1 })
    confirm.mockRestore()
  })
})
