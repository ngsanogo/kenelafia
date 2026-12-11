// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import { openDb, type KenelafiaDB } from '@/repo/db/schema'
import { makeRepositories, type Repositories } from '@/repo/repositories'
import { SessionKeyProvider } from '@/repo/keyProvider'
import { generateDek, importDek } from '@/core/keyvault'
import type { WriteContext } from '@/repo/repository'
import { SINGLETON } from '@kenelafia/domain/identity'
import { nowIso } from '@/core/clock'
import { activeUnavailabilityRows, declareUnavailability } from '@/repo/practitionerUnavailability'
import { S } from '@/i18n'
import { UnavailabilityModal } from './UnavailabilityModal'
import type { AppRuntime } from '@/app/runtime'
import type { Session } from '@/auth/session'
import type { User } from '@kenelafia/domain/entities'

let dbCounter = 0
let db: KenelafiaDB
let repos: Repositories

const ctx: WriteContext = {
  siteId: 'site-1',
  deviceId: 'device-1',
  userId: 'user-1',
  role: 'ItAdmin',
}

function makeRt(): AppRuntime {
  return { db, repos } as unknown as AppRuntime
}

function makeSession(): Session {
  return { ctx, user: { id: ctx.userId, role: 'ItAdmin' } } as unknown as Session
}

const PRACTITIONERS = [
  { id: 'user-1', name: 'Dr Keïta', role: 'Physician' },
  { id: 'user-2', name: 'Awa Sangaré', role: 'Midwife' },
] as unknown as readonly User[]

beforeEach(async () => {
  db = openDb(`test-unavailmodal-${dbCounter++}`)
  const kp = new SessionKeyProvider()
  kp.setDek(await importDek(generateDek()))
  repos = makeRepositories(db, kp)
  await db.singletons.put({
    key: SINGLETON.site,
    siteId: ctx.siteId,
    name: 'CSCOM',
    codePrefix: 'CSK',
    createdAt: nowIso(),
    enrolledBy: ctx.userId,
  })
})

afterEach(async () => {
  cleanup()
  db.close()
  await db.delete()
})

function renderModal(onChanged = () => {}) {
  return render(
    <UnavailabilityModal
      rt={makeRt()}
      session={makeSession()}
      practitioners={PRACTITIONERS}
      onClose={() => {}}
      onChanged={onChanged}
    />,
  )
}

describe('UnavailabilityModal', () => {
  it('declares a window for the selected practitioner — proof at the source, not the screen', async () => {
    const onChanged = vi.fn()
    renderModal(onChanged)
    expect(await screen.findByText(S.unavailability.empty)).toBeInTheDocument()

    fireEvent.change(screen.getByLabelText(/^Du \(date\)/), { target: { value: '2026-08-03' } })
    fireEvent.change(screen.getByLabelText(/^Début \(heure\)/), { target: { value: '09:00' } })
    fireEvent.change(screen.getByLabelText(/^Au \(date\)/), { target: { value: '2026-08-03' } })
    fireEvent.change(screen.getByLabelText(/^Fin \(heure\)/), { target: { value: '12:00' } })
    fireEvent.change(screen.getByLabelText('Motif'), { target: { value: 'training' } })
    fireEvent.click(screen.getByRole('button', { name: 'Déclarer' }))

    // The list refreshes with the new window (reason shown IN the row — the select also says
    // "Formation", so the assertion is scoped to the list item).
    const windowRow = (await screen.findByText(/09:00–12:00/)).closest('li')
    expect(windowRow).not.toBeNull()
    expect(within(windowRow as HTMLElement).getByText(/Formation/)).toBeInTheDocument()
    expect(onChanged).toHaveBeenCalled()
    // …and the row is really in Dexie, for the CONNECTED user (the default selection).
    const rows = await activeUnavailabilityRows(db, 'user-1')
    expect(rows).toHaveLength(1)
    expect(rows[0].start).toBe('2026-08-03T09:00:00')
    expect(rows[0].end).toBe('2026-08-03T12:00:00')
    expect(rows[0].reason).toBe('training')
  })

  it('refuses an inverted window and writes nothing', async () => {
    renderModal()
    await screen.findByText(S.unavailability.empty)

    fireEvent.change(screen.getByLabelText(/^Du \(date\)/), { target: { value: '2026-08-03' } })
    fireEvent.change(screen.getByLabelText(/^Début \(heure\)/), { target: { value: '12:00' } })
    fireEvent.change(screen.getByLabelText(/^Au \(date\)/), { target: { value: '2026-08-03' } })
    fireEvent.change(screen.getByLabelText(/^Fin \(heure\)/), { target: { value: '09:00' } })
    fireEvent.click(screen.getByRole('button', { name: 'Déclarer' }))

    expect(await screen.findByRole('alert')).toBeInTheDocument()
    expect(await activeUnavailabilityRows(db, 'user-1')).toHaveLength(0)
  })

  it('cancels a window after an explicit confirm — the leave disappears from Dexie too', async () => {
    await declareUnavailability(
      db,
      repos,
      {
        practitionerId: 'user-1',
        start: '2026-08-04T08:00:00',
        end: '2026-08-04T18:00:00',
        reason: 'leave',
      },
      ctx,
    )
    const onChanged = vi.fn()
    renderModal(onChanged)

    expect(await screen.findByText(/08:00–18:00/)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Annuler' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Confirmer ?' }))

    await waitFor(async () => {
      expect(await activeUnavailabilityRows(db, 'user-1')).toHaveLength(0)
    })
    expect(await screen.findByText(S.unavailability.empty)).toBeInTheDocument()
    expect(onChanged).toHaveBeenCalled()
  })

  it('switching practitioner shows THAT practitioner’s windows', async () => {
    await declareUnavailability(
      db,
      repos,
      { practitionerId: 'user-2', start: '2026-08-05T08:00:00', end: '2026-08-05T12:00:00' },
      ctx,
    )
    renderModal()
    // Default selection (user-1) sees nothing…
    expect(await screen.findByText(S.unavailability.empty)).toBeInTheDocument()
    // …switching to user-2 shows the seeded window.
    fireEvent.change(screen.getByLabelText('Praticien'), { target: { value: 'user-2' } })
    expect(await screen.findByText(/08:00–12:00/)).toBeInTheDocument()
  })
})
