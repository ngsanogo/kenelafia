// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import { S, fmt } from '@/i18n'
import type { Session } from '@/auth/session'
import type { SyncEngineSnapshot } from '@/sync/engine'
import { SideNav, type SideNavEntry } from './SideNav'

afterEach(cleanup)

const session = { user: { name: 'Mariam Coulibaly', role: 'MedicalSecretary' } } as unknown as Session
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

function entry(id: SideNavEntry['id'], label: string, badge = 0): SideNavEntry {
  return { id, label, badge, onPress: vi.fn() }
}

function renderNav(entries: SideNavEntry[], tab: SideNavEntry['id'] = 'home') {
  const handlers = {
    onOpenActivePatient: vi.fn(),
    onDismissActivePatient: vi.fn(),
    onGoHelp: vi.fn(),
    onGoAccount: vi.fn(),
    onLogout: vi.fn(),
    onShowShortcuts: vi.fn(),
  }
  render(
    <SideNav
      siteName="Cabinet Médical Kalaban"
      tab={tab}
      entries={entries}
      session={session}
      sync={sync}
      storage={null}
      activePatient={null}
      {...handlers}
    />,
  )
  return handlers
}

describe('SideNav', () => {
  it('groups the destinations a person may open and heads only the groups that hold one', () => {
    renderNav([
      entry('home', S.nav.dashboard),
      entry('agenda', S.nav.agenda),
      entry('patients', S.nav.patients),
      entry('billing', S.nav.billing),
    ])

    const nav = screen.getByRole('navigation', { name: S.topBar.mainNav })
    // The desk group holds Facturation, so it has its heading; care and management hold nothing.
    expect(within(nav).getByText(S.nav.groupDesk)).toBeInTheDocument()
    expect(within(nav).queryByText(S.nav.groupCare)).toBeNull()
    expect(within(nav).queryByText(S.nav.groupManage)).toBeNull()
    expect(
      within(nav)
        .getAllByRole('button')
        .map((b) => b.textContent),
    ).toEqual([S.nav.dashboard, S.nav.agenda, S.nav.patients, S.nav.billing])
  })

  it('marks the screen on show as current and opens a destination on press', () => {
    const agenda = entry('agenda', S.nav.agenda)
    renderNav([entry('home', S.nav.dashboard), agenda], 'agenda')

    const current = screen.getByRole('button', { name: S.nav.agenda })
    expect(current).toHaveAttribute('aria-current', 'page')
    expect(screen.getByRole('button', { name: S.nav.dashboard })).not.toHaveAttribute('aria-current')
    fireEvent.click(current)
    expect(agenda.onPress).toHaveBeenCalledTimes(1)
  })

  it('names a count by what it counts', () => {
    renderNav([entry('home', S.nav.dashboard, 4), entry('billing', S.nav.billing, 2)])

    expect(
      screen.getByRole('button', {
        name: fmt(S.nav.followUpBadgeAria, { label: S.nav.dashboard, n: 4 }),
      }),
    ).toBeInTheDocument()
    expect(
      screen.getByRole('button', { name: fmt(S.nav.billingBadgeAria, { label: S.nav.billing, n: 2 }) }),
    ).toBeInTheDocument()
  })

  it('leads to help, the profile, the public site and the way out', () => {
    const handlers = renderNav([entry('home', S.nav.dashboard)])

    fireEvent.click(screen.getByRole('button', { name: S.nav.help }))
    fireEvent.click(screen.getByRole('button', { name: new RegExp(session.user.name) }))
    fireEvent.click(screen.getByRole('button', { name: S.header.logoutAria }))

    expect(handlers.onGoHelp).toHaveBeenCalledTimes(1)
    expect(handlers.onGoAccount).toHaveBeenCalledTimes(1)
    expect(handlers.onLogout).toHaveBeenCalledTimes(1)
    expect(screen.getByRole('link', { name: S.nav.publicSite })).toHaveAttribute('href', '/')
  })
})
