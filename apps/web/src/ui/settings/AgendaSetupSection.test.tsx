// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import Dexie from 'dexie'
import type { Role } from '@kenelafia/api-contract'
import type { SiteSingleton } from '@kenelafia/domain/identity'
import { createRuntime, type AppRuntime } from '@/app/runtime'
import type { Session } from '@/auth/session'
import { generateDek, importDek } from '@/core/keyvault'
import { S } from '@/i18n'
import { listAgendas } from '@/repo/practitionerAgendas'
import { AgendaSetupSection } from './AgendaSetupSection'

vi.mock('@/repo/siteSettings', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/repo/siteSettings')>()),
  updateSiteSettings: vi.fn(async (_db: unknown, patch: Record<string, unknown>) => ({
    siteId: 'site-1',
    ...patch,
  })),
}))

const DR = '00000000-0000-4000-8000-0000000000d1'
const site = { siteId: 'site-1', name: 'Cabinet', codePrefix: 'CAB' } as SiteSingleton

let rt: AppRuntime
let dbName: string

function sessionAs(role: Role, userId = 'u-desk'): Session {
  return {
    user: { id: userId, name: 'Desk', role },
    ctx: { siteId: site.siteId, deviceId: 'device-1', userId, role },
  } as unknown as Session
}

beforeEach(async () => {
  dbName = `test-agenda-setup-${crypto.randomUUID()}`
  rt = await createRuntime(dbName)
  rt.keyProvider.setDek(await importDek(generateDek()))
  await rt.repos.users.create(
    { id: DR, name: 'Dr Koné', username: 'kone', role: 'Physician' },
    { siteId: site.siteId, deviceId: 'device-1', userId: 'u-admin', role: 'ItAdmin' },
  )
})

afterEach(async () => {
  cleanup()
  rt.db.close()
  await Dexie.delete(dbName)
})

function renderAs(role: Role) {
  const session = sessionAs(role)
  rt.readGuard.set({ kind: 'session', ctx: { role } })
  render(<AgendaSetupSection rt={rt} session={session} site={site} onSiteUpdated={vi.fn()} />)
}

describe('Settings → agenda and online booking', () => {
  it('starts the desk from the standard motives, then adds the facility’s own', async () => {
    renderAs('MedicalSecretary')
    expect(screen.getByRole('heading', { level: 2, name: S.agendaSetup.title })).toBeInTheDocument()
    fireEvent.click(await screen.findByRole('button', { name: S.agendaSetup.motivesStandard }))
    const table = await screen.findByRole('table')
    await waitFor(() => expect(within(table).getAllByRole('row')).toHaveLength(7))
    expect(within(table).getByText(S.appointmentType.consultation)).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: S.agendaSetup.motivesNew }))
    const dialog = await screen.findByRole('dialog')
    fireEvent.change(within(dialog).getByRole('textbox', { name: new RegExp(S.agendaSetup.label) }), {
      target: { value: 'Échographie obstétricale' },
    })
    fireEvent.change(within(dialog).getByRole('combobox', { name: S.agendaSetup.duration }), {
      target: { value: '45' },
    })
    fireEvent.change(within(dialog).getByRole('combobox', { name: S.agendaSetup.audience }), {
      target: { value: 'staff' },
    })
    fireEvent.click(within(dialog).getByRole('button', { name: S.common.save }))

    const row = (await screen.findByText('Échographie obstétricale')).closest('tr')!
    expect(within(row).getByText(S.appointment.durationMinutes(45))).toBeInTheDocument()
    expect(within(row).getByText(S.agendaSetup.audienceStaff)).toBeInTheDocument()
  })

  it('opens a clinician to online booking with their weekly hours', async () => {
    renderAs('MedicalSecretary')
    expect(await screen.findByText(S.agendaSetup.noHours)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: S.agendaSetup.hoursEdit }))
    const dialog = await screen.findByRole('dialog', { name: S.agendaSetup.hoursFormTitle('Dr Koné') })
    fireEvent.click(within(dialog).getByRole('checkbox', { name: S.agendaSetup.onlineBookable }))
    fireEvent.click(within(dialog).getByRole('button', { name: S.common.save }))

    expect(await screen.findByText(S.agendaSetup.onlineYes)).toBeInTheDocument()
    expect(screen.getByText(/Lun 08:00–12:00, 14:00–18:00/)).toBeInTheDocument()
    const agenda = (await listAgendas(rt.repos)).get(DR)
    expect(agenda?.onlineBookable).toBe(true)
  })

  it('keeps the facility’s booking rules to its administrator', async () => {
    renderAs('MedicalSecretary')
    await screen.findByText(S.agendaSetup.motivesTitle)
    expect(screen.queryByText(S.agendaSetup.policyTitle)).not.toBeInTheDocument()
    cleanup()
    renderAs('ItAdmin')
    expect(await screen.findByText(S.agendaSetup.policyTitle)).toBeInTheDocument()
  })
})
