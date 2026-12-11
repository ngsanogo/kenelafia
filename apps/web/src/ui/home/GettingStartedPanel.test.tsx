// @vitest-environment jsdom
/**
 * « Pour bien démarrer » against real, sealed repositories read through the session's
 * read guard — the guard the running app installs — so a read past the person's role would throw
 * here as it does on screen. The server (verification documents) is the faked boundary.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import type { Role } from '@kenelafia/api-contract'
import { SINGLETON, type SiteSingleton } from '@kenelafia/domain/identity'
import type { AppRuntime } from '@/app/runtime'
import type { Session } from '@/auth/session'
import { ReadGuard } from '@/auth/readGuard'
import { generateDek, importDek } from '@/core/keyvault'
import { nowIso } from '@/core/clock'
import { S, fmt } from '@/i18n'
import { openDb, type KenelafiaDB } from '@/repo/db/schema'
import { SessionKeyProvider } from '@/repo/keyProvider'
import { makeRepositories, type Repositories } from '@/repo/repositories'
import type { WriteContext } from '@/repo/repository'
import { createTariff } from '@/repo/billing'
import { createMotive } from '@/repo/visitMotives'
import { defaultAgendaSettings, saveAgenda } from '@/repo/practitionerAgendas'
import { saveSyncToken } from '@/sync/config'

const facilityApi = vi.hoisted(() => ({ listFacilityVerificationDocuments: vi.fn() }))
const syncFetch = vi.hoisted(() => ({
  createSyncFetch: vi.fn(
    () => async () => new Response(JSON.stringify({ balance: 0 }), { status: 200 }),
  ),
}))
vi.mock('@/api/facility', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/api/facility')>()),
  ...facilityApi,
}))
vi.mock('@/sync/config', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/sync/config')>()),
  createSyncFetch: () => syncFetch.createSyncFetch(),
}))
const { GettingStartedPanel } = await import('./GettingStartedPanel')
const { gettingStartedDismissed } = await import('./gettingStarted')

const G = S.home.gettingStarted
const SITE_ID = 'site-start'
let counter = 0
let db: KenelafiaDB
let repos: Repositories
let rt: AppRuntime

const admin: WriteContext = { siteId: SITE_ID, deviceId: 'device-1', userId: 'admin-1', role: 'ItAdmin' }

function session(role: Role, grant: Session['ctx']['role'][] = []): Session {
  const overrides = grant.length > 0 ? { grant: ['settings:write' as const], revoke: [] } : null
  return {
    user: { id: 'admin-1', name: 'Admin', username: 'admin', role },
    ctx: { ...admin, role },
    permissionOverrides: overrides,
  } as unknown as Session
}

function site(over: Partial<SiteSingleton> = {}): SiteSingleton {
  return {
    key: SINGLETON.site,
    siteId: SITE_ID,
    name: 'Cabinet Horizon',
    codePrefix: 'CHZ',
    createdAt: nowIso(),
    enrolledBy: 'admin-1',
    ...over,
  }
}

/** Repositories under a key and under the read guard of `who` — as the signed-in app builds them. */
async function build(who: Session): Promise<void> {
  db = openDb(`test-getting-started-${counter++}`)
  const kp = new SessionKeyProvider()
  kp.setDek(await importDek(generateDek()))
  const readGuard = new ReadGuard()
  readGuard.set({
    kind: 'session',
    ctx: { role: who.user.role, permissionOverrides: who.permissionOverrides ?? null },
  })
  repos = makeRepositories(db, kp, readGuard)
  rt = { db, repos, readGuard } as unknown as AppRuntime
  await repos.users.create({ id: 'admin-1', name: 'Admin', username: 'admin', role: 'ItAdmin' }, admin)
}

/** The step rows, as the person reads them: title, then its state or its button. */
function row(title: string): HTMLElement {
  const item = screen.getByText(title).closest('li')
  if (!item) throw new Error(`no row ${title}`)
  return item
}

beforeEach(() => {
  facilityApi.listFacilityVerificationDocuments.mockResolvedValue({ documents: [] })
  saveSyncToken('device-token', SITE_ID)
  syncFetch.createSyncFetch.mockReturnValue(
    async () => new Response(JSON.stringify({ balance: 0 }), { status: 200 }),
  )
})
afterEach(async () => {
  cleanup()
  vi.clearAllMocks()
  localStorage.clear()
  sessionStorage.clear()
  db?.close()
})

describe('GettingStartedPanel', () => {
  it('lists what a new facility still has to do, and opens the place of each step', async () => {
    const who = session('ItAdmin')
    await build(who)
    // An agenda with hours but closed to online booking does not open the clinic to patients.
    await saveAgenda(repos, 'admin-1', defaultAgendaSettings(), admin)
    const onOpen = vi.fn()
    render(<GettingStartedPanel rt={rt} session={who} site={site()} onOpen={onOpen} />)

    expect(await screen.findByText(G.title)).toBeInTheDocument()
    // The first administrator holds clinical:write, so the team step is already done.
    expect(screen.getByText(fmt(G.progress, { done: '1', total: '8' }))).toBeInTheDocument()
    expect(within(row(G.steps.agenda.title)).getByRole('button')).toBeInTheDocument()
    fireEvent.click(within(row(G.steps.tariffs.title)).getByRole('button'))
    expect(onOpen).toHaveBeenLastCalledWith({ kind: 'module', module: 'billing' })
    fireEvent.click(within(row(G.steps.motives.title)).getByRole('button'))
    expect(onOpen).toHaveBeenLastCalledWith({ kind: 'settings', section: 'agenda-setup' })
  })

  it('reads each step done from what the workstation holds and the server answers', async () => {
    const who = session('ItAdmin')
    await build(who)
    facilityApi.listFacilityVerificationDocuments.mockResolvedValue({
      documents: [{ documentId: 'd', status: 'ready' }],
    })
    const tariff = await createTariff(
      db,
      repos,
      { code: 'CONS', label: 'Consultation', category: 'consultation', priceXof: 5000 },
      admin,
    )
    await createMotive(
      repos,
      {
        label: 'Consultation',
        durationMinutes: 20,
        audience: 'public',
        tariffId: tariff.id,
      },
      admin,
    )
    await saveAgenda(repos, 'admin-1', { ...defaultAgendaSettings(), onlineBookable: true }, admin)
    await repos.users.create({ id: 'nurse-1', name: 'Inf', username: 'inf', role: 'Nurse' }, admin)

    render(
      <GettingStartedPanel
        rt={rt}
        session={who}
        site={site({ address: '1 rue du Fleuve', city: 'Ségou', phone: '+223 00 20 00 00' })}
        onOpen={() => undefined}
      />,
    )

    // Directory and text messages are left: the rest is done, the document waits on the operator.
    // waiting counts in the progress figure; auto-dismiss still refuses until verification is done.
    expect(await screen.findByText(fmt(G.progress, { done: '6', total: '8' }))).toBeInTheDocument()
    for (const step of ['contact', 'motives', 'agenda', 'tariffs', 'team'] as const) {
      expect(within(row(G.steps[step].title)).getByText(G.done)).toBeInTheDocument()
    }
    expect(within(row(G.steps.verification.title)).getByText(G.waiting)).toBeInTheDocument()
    expect(screen.getByText(G.steps.verification.waitingHint)).toBeInTheDocument()
    expect(
      within(row(G.steps.sms.title)).getByRole('button', { name: new RegExp(G.open) }),
    ).toBeInTheDocument()
  })

  it('goes away once nothing is left to do, and stays away on this workstation', async () => {
    const who = session('ItAdmin')
    await build(who)
    syncFetch.createSyncFetch.mockReturnValue(
      async () => new Response(JSON.stringify({ balance: 40 }), { status: 200 }),
    )
    const tariff = await createTariff(
      db,
      repos,
      { code: 'CONS', label: 'Consultation', category: 'consultation', priceXof: 5000 },
      admin,
    )
    await createMotive(
      repos,
      {
        label: 'Consultation',
        durationMinutes: 20,
        audience: 'public',
        tariffId: tariff.id,
      },
      admin,
    )
    await saveAgenda(repos, 'admin-1', { ...defaultAgendaSettings(), onlineBookable: true }, admin)
    await repos.users.create({ id: 'nurse-1', name: 'Inf', username: 'inf', role: 'Nurse' }, admin)
    const ready = site({
      address: 'a',
      city: 'b',
      phone: 'c',
      verified: true,
      booking: {
        enabled: true,
        horizonDays: 30,
        minLeadMinutes: 60,
        cancelCutoffHours: 2,
        directoryListed: true,
        paymentMethods: ['cash'],
        languages: [],
      },
      sms: { enabled: true, leadHours: [24], confirmation: 'x', reminder: 'y' },
    })
    const { container } = render(
      <GettingStartedPanel rt={rt} session={who} site={ready} onOpen={() => undefined} />,
    )

    // The witness that the read settled: a finished list is remembered as done on this workstation.
    await waitFor(() => expect(gettingStartedDismissed(SITE_ID)).toBe(true))
    expect(container).toBeEmptyDOMElement()
  })

  it('stays hidden on this workstation once the administrator hides it', async () => {
    const who = session('ItAdmin')
    await build(who)
    render(<GettingStartedPanel rt={rt} session={who} site={site()} onOpen={() => undefined} />)
    fireEvent.click(await screen.findByRole('button', { name: G.dismiss }))
    expect(screen.queryByText(G.title)).not.toBeInTheDocument()
    cleanup()

    render(<GettingStartedPanel rt={rt} session={who} site={site()} onOpen={() => undefined} />)
    expect(screen.queryByText(G.title)).not.toBeInTheDocument()
  })

  it('reads nothing past the role of a clinician granted the settings: no account list, no throw', async () => {
    // A Physician granted `settings:write` holds no `admin:users`: the account rows are refused to
    // their read guard, so the team step is left out instead of throwing on the home screen.
    const who = session('Physician', ['Physician'])
    await build(who)
    render(<GettingStartedPanel rt={rt} session={who} site={site()} onOpen={() => undefined} />)

    expect(await screen.findByText(G.title)).toBeInTheDocument()
    expect(screen.queryByText(G.steps.team.title)).not.toBeInTheDocument()
    expect(screen.queryByText(G.loadError)).not.toBeInTheDocument()
    // The steps a physician can act on are still there.
    expect(screen.getByText(G.steps.motives.title)).toBeInTheDocument()
    expect(screen.getByText(G.steps.tariffs.title)).toBeInTheDocument()
  })
})
