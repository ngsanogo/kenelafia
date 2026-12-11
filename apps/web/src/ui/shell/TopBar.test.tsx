// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import { S, fmt } from '@/i18n'
import type { Session } from '@/auth/session'
import type { SyncEngineSnapshot } from '@/sync/engine'
import type { ModuleUi } from '../modules/contract'
import { TopBar, shortDisplayName } from './TopBar'

afterEach(cleanup)

const session = { user: { name: 'Dr Awa Traoré', role: 'Physician' } } as unknown as Session
const sync = {
  browserOnline: true,
  serverReachability: 'unknown',
  live: false,
  enrolled: false,
  pendingCount: 0,
  phase: 'idle',
  lastSuccessAt: null,
  lastError: null,
  lastAttachmentErrors: 0,
} as unknown as SyncEngineSnapshot
const Screen = (() => null) as unknown as ModuleUi['Screen']
const visible: ModuleUi[] = [
  { id: 'agenda', label: (s) => s.nav.agenda, Screen },
  { id: 'billing', label: (s) => s.nav.billing, Screen },
]

function renderBar(overrides: Partial<Parameters<typeof TopBar>[0]> = {}) {
  const handlers = {
    onOpenActivePatient: vi.fn(),
    onDismissActivePatient: vi.fn(),
    onGoHome: vi.fn(),
    onGoModule: vi.fn(),
    onGoSettings: vi.fn(),
    onGoAccount: vi.fn(),
    onGoHelp: vi.fn(),
    onLogout: vi.fn(),
    onShowShortcuts: vi.fn(),
  }
  render(
    <TopBar
      siteName="CSCOM Test"
      tab="agenda"
      visible={visible}
      showSettings
      cashQueueBadge={3}
      followUpBadge={0}
      session={session}
      sync={sync}
      storage={null}
      activePatient={null}
      {...handlers}
      {...overrides}
    />,
  )
  return handlers
}

describe('TopBar', () => {
  it('names the facility and marks the current module as the page', () => {
    renderBar()
    expect(screen.getByText('CSCOM Test')).toBeInTheDocument()
    const nav = screen.getByRole('navigation', { name: S.topBar.mainNav })
    expect(within(nav).getByRole('button', { name: S.nav.agenda })).toHaveAttribute(
      'aria-current',
      'page',
    )
    expect(within(nav).getByRole('button', { name: S.nav.dashboard })).not.toHaveAttribute(
      'aria-current',
    )
  })

  it('says what the cash-queue count means, and routes each link', () => {
    const h = renderBar()
    const billing = screen.getByRole('button', {
      name: fmt(S.nav.billingBadgeAria, { label: S.nav.billing, n: 3 }),
    })
    // The count shows beside the link, and the link's visible words start its name (WCAG 2.5.3).
    expect(billing).toHaveTextContent(S.nav.billing)
    expect(billing.parentElement).toHaveTextContent('3')
    fireEvent.click(billing)
    expect(h.onGoModule).toHaveBeenCalledWith('billing')
    fireEvent.click(screen.getByRole('button', { name: S.nav.dashboard }))
    expect(h.onGoHome).toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: S.nav.settings }))
    expect(h.onGoSettings).toHaveBeenCalled()
  })

  it('dashboard badge aria when follow-ups are due', () => {
    renderBar({ followUpBadge: 4 })
    expect(
      within(screen.getByRole('navigation', { name: S.topBar.mainNav })).getByRole('button', {
        name: fmt(S.nav.followUpBadgeAria, { label: S.nav.dashboard, n: 4 }),
      }),
    ).toBeInTheDocument()
  })

  it('leaves Paramètres out for a person who may not open it', () => {
    renderBar({ showSettings: false })
    expect(screen.queryByRole('button', { name: S.nav.settings })).toBeNull()
  })

  it('the person’s name opens their profile, and sign-out signs out', () => {
    const h = renderBar()
    fireEvent.click(screen.getByRole('button', { name: new RegExp(S.nav.account) }))
    expect(h.onGoAccount).toHaveBeenCalled()
    expect(screen.getByRole('button', { name: /Dr Awa/ })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: S.header.logoutAria }))
    expect(h.onLogout).toHaveBeenCalled()
  })

  it('the phone menu lists every destination and closes on the one chosen', () => {
    const h = renderBar()
    fireEvent.click(screen.getByRole('button', { name: S.topBar.openMenu }))
    const sheet = screen.getByRole('dialog')
    for (const label of [S.nav.dashboard, S.nav.agenda, S.nav.settings, S.nav.account]) {
      expect(within(sheet).getByRole('button', { name: label })).toBeInTheDocument()
    }
    expect(within(sheet).getByText(session.user.name)).toBeInTheDocument()
    fireEvent.click(within(sheet).getByRole('button', { name: S.nav.agenda }))
    expect(h.onGoModule).toHaveBeenCalledWith('agenda')
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('keeps the mid-visit patient one press away', () => {
    const h = renderBar({ activePatient: { id: 'p1', name: 'Fatoumata Diarra' } })
    const name = 'Fatoumata Diarra'
    fireEvent.click(
      screen.getByRole('button', {
        name: `${S.header.activePatient} ${name}. ${fmt(S.header.activePatientReturn, { name })}`,
      }),
    )
    expect(h.onOpenActivePatient).toHaveBeenCalled()
  })
})

describe('shortDisplayName', () => {
  it('keeps the courtesy title in the short name', () => {
    expect(shortDisplayName('Dr Driver')).toBe('Dr Driver')
    expect(shortDisplayName('Dr Awa Traoré')).toBe('Dr Awa')
    expect(shortDisplayName('Awa Traoré')).toBe('Awa')
    expect(shortDisplayName('Dr')).toBe('Dr')
  })
})
