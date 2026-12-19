// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, render, screen, fireEvent, waitFor, within } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import Dexie from 'dexie'
import { createRuntime, type AppRuntime } from '@/app/runtime'
import { enroll } from '@/auth/enrollment'
import { Workspace } from './Workspace'
import { focusSettingsSection } from '../settings/SettingsView'
import { CashDeskCard } from '../home/CashDeskCard'
import { seedDefaultTariffs, createInvoice, recordFullCashPayment } from '@/repo/billing'
import { createAppointment } from '@/repo/appointments'
import { todayLocalIso } from '@/core/clock'
import { SIGN_IN_SCOPE } from '@/auth/readGuard'
import { authenticate } from '@/auth/session'
import { fmt, S } from '@/i18n'

/**
 * File-level timeout, for the same reason as `demoSeed.test.ts`.
 *
 * This suite enrolls a real runtime and mounts the whole modular shell: enrolment runs a real
 * PBKDF2. Alone it takes seconds; under the parallel load of the whole suite, CPU contention pushes
 * it past the 10s default.
 */
// `hookTimeout` too: the heavy work is in `beforeEach` (seeding / enrolment), and a test
// timeout does not cover hooks.
vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 })

/** What a test says of sync, over the quiet default (not enrolled, nothing to say). */
const syncState = vi.hoisted(() => ({ over: {} as Record<string, unknown> }))

vi.mock('@/sync/useSyncEngine', () => ({
  useSyncEngine: () => ({
    snapshot: {
      browserOnline: true,
      serverReachability: 'unknown' as const,
      live: false,
      enrolled: false,
      pendingCount: 0,
      phase: 'idle' as const,
      lastSuccessAt: null,
      lastError: null,
      lastAttachmentErrors: 0,
      ...syncState.over,
    },
    refreshStatus: async () => {},
    triggerSync: () => Promise.resolve(null),
  }),
}))

/**
 * Render smoke test for the Workspace: proves that the navigation shell generated from the
 * module registry actually mounts (not just in theory via the pure selector), that the right tabs are
 * displayed, and that switching tab mounts the module screen without crashing.
 * Real runtime on fake-indexeddb (no network, no real patient data).
 */

let counter = 0
let openDbs: AppRuntime[] = []
const dbNames: string[] = []

async function setup(role: 'ItAdmin' | 'Physician' = 'ItAdmin') {
  const dbName = `kenelafia-ws-test-${counter++}`
  dbNames.push(dbName)
  const rt = await createRuntime(dbName)
  openDbs.push(rt)
  const password = 'SecurePass2024!'
  const { site, user } = await enroll(rt, {
    siteName: 'CSCOM Test',
    codePrefix: 'CSK',
    userName: 'Dr Test',
    username: 'dtest',
    role,
    password,
  })
  // Unlock the vault DEK onto the runtime keyProvider — product path after sign-in.
  const auth = await authenticate(rt, site, 'dtest', password)
  if (!auth?.session.dek) throw new Error('Workspace test setup: expected unlocked session DEK')
  rt.keyProvider.setDek(auth.session.dek)
  rt.patientIndex.replaceAll([]) // open index = unlocked session (as it is after sign-in)
  // Arm the read guard as App does after sign-in. Without this the fixture claimed a signed-in
  // session while the guard was still at the sign-in scope — a state the real app never reaches.
  rt.readGuard.set({ kind: 'session', ctx: { role: user.role } })
  const session = auth.session
  return { rt, site, session }
}

afterEach(async () => {
  cleanup()
  syncState.over = {}
  // The shell writes the screen into the address; the next test opens on a clean one.
  window.history.replaceState(null, '', '/')
  for (const rt of openDbs) rt.db.close()
  openDbs = []
  for (const name of dbNames.splice(0)) await Dexie.delete(name)
})

/**
 * The home screen's worklist, by its heading: Settings quotes the worklist's name in a sentence
 * (the SMS recall text), so plain text would also find Settings still on show.
 */
const findHome = () => screen.findByRole('heading', { name: 'Relances & rappels' })

describe('Workspace — modular shell (step 1.1)', () => {
  it('renders the home screen plus the expected tabs, without Statistiques or Recherche', async () => {
    const { rt, site, session } = await setup()
    render(<Workspace rt={rt} site={site} session={session} storage={null} onLogout={() => {}} />)

    // Home is day-of-clinic: worklist marker present; IT chrome absent.
    expect(await findHome()).toBeInTheDocument()
    expect(screen.queryByText(/Ce poste est prêt/)).not.toBeInTheDocument()
    expect(screen.queryByText(/Sauvegarde chiffrée/)).not.toBeInTheDocument()
    expect(screen.queryByText(/Test des coupures de courant/)).not.toBeInTheDocument()

    // Tabs generated from the registry (solo: Agenda + Patients; no optional modules).
    expect(screen.getByRole('button', { name: S.nav.dashboard })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /Agenda/ })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /Patients/ })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /Paramètres/ })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Statistiques/ })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Recherche/ })).not.toBeInTheDocument()
  })

  it('keeps the state of sync in the bar: offline, a partial send, documents to transfer raise no note', async () => {
    const { rt, site, session } = await setup('Physician')
    syncState.over = { enrolled: true, live: true, lastError: 'sync_partial', lastAttachmentErrors: 6 }
    const { unmount } = render(
      <Workspace rt={rt} site={site} session={session} storage={null} onLogout={() => {}} />,
    )
    expect(await findHome()).toBeInTheDocument()
    expect(document.body.textContent).not.toContain(S.syncStatus.attachmentErrors(6))
    expect(document.body.textContent).not.toContain(S.syncStatus.partialFailureDetail)
    // The bar says it, in so many words, to whoever looks.
    expect(
      screen.getByRole('status', { name: new RegExp(S.syncStatus.partialFailure) }),
    ).toHaveAccessibleName(expect.stringContaining(S.syncStatus.attachmentErrors(6)))
    unmount()

    syncState.over = { enrolled: true, browserOnline: false }
    render(<Workspace rt={rt} site={site} session={session} storage={null} onLogout={() => {}} />)
    expect(await findHome()).toBeInTheDocument()
    expect(document.body.textContent).not.toContain('Aucune connexion réseau')
    expect(
      screen.getByRole('status', { name: new RegExp(S.syncStatus.offlineWorking) }),
    ).toBeInTheDocument()
  })

  it('still asks for the password under the bar when the person session lapsed', async () => {
    const { rt, site, session } = await setup('Physician')
    syncState.over = { enrolled: true, live: true, lastError: 'auth.person_session_required' }
    const onReauthenticate = vi.fn()
    render(
      <Workspace
        rt={rt}
        site={site}
        session={session}
        storage={null}
        onLogout={() => {}}
        onReauthenticate={onReauthenticate}
      />,
    )
    expect(await findHome()).toBeInTheDocument()
    expect(screen.getByRole('alert')).toHaveTextContent(S.syncStatus.personSessionExpired)
    fireEvent.click(screen.getByRole('button', { name: S.syncStatus.reauthenticate }))
    expect(onReauthenticate).toHaveBeenCalledOnce()
  })

  it('asks to install the app in a line above the screen, never over it, and remembers “Later”', async () => {
    const { rt, site, session } = await setup()
    const storage = { supported: true, persisted: false }
    const view = render(
      <Workspace rt={rt} site={site} session={session} storage={storage} onLogout={() => {}} />,
    )
    expect(await findHome()).toBeInTheDocument()
    const main = screen.getByRole('main')
    const note = within(main).getByText(S.install.body)
    expect(note.closest('.fixed')).toBeNull()

    fireEvent.click(within(main).getByRole('button', { name: S.install.later }))
    expect(screen.queryByText(S.install.body)).toBeNull()
    view.unmount()
    render(<Workspace rt={rt} site={site} session={session} storage={storage} onLogout={() => {}} />)
    expect(await findHome()).toBeInTheDocument()
    expect(screen.queryByText(S.install.body)).toBeNull()
    localStorage.removeItem('kenelafia:install-dismissed')
  })

  it('Settings hosts workstation IT chrome (foundations, backup, durability)', async () => {
    const { rt, site, session } = await setup()
    render(<Workspace rt={rt} site={site} session={session} storage={null} onLogout={() => {}} />)
    await findHome()

    fireEvent.click(screen.getByRole('button', { name: /Paramètres/ }))
    // Settings opens on the facility; the workstation's IT chrome is the technical page,
    // the backup the data page — none of it on the way to setting the clinic up.
    expect(
      await screen.findByRole('heading', { name: S.settings.pages.facility.title }),
    ).toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: /Ce poste est prêt/ })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: S.settings.pages.technical.title }))
    expect(await screen.findByRole('heading', { name: /Ce poste est prêt/ })).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: /Test des coupures de courant/ })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: S.settings.pages.data.title }))
    expect(await screen.findByRole('heading', { name: /Sauvegarde chiffrée/ })).toBeInTheDocument()
  })

  it('a section asked for from elsewhere opens on its own page (the sync review queue)', async () => {
    const { rt, site, session } = await setup()
    render(<Workspace rt={rt} site={site} session={session} storage={null} onLogout={() => {}} />)
    await findHome()
    fireEvent.click(screen.getByRole('button', { name: /Paramètres/ }))
    await screen.findByRole('heading', { name: S.settings.pages.facility.title })

    act(() => focusSettingsSection('sync'))

    expect(
      await screen.findByRole('heading', { name: S.settings.pages.technical.title }),
    ).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: S.sync.title })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: S.settings.pages.technical.title })).toHaveAttribute(
      'aria-current',
      'page',
    )
  })

  it('the getting-started list on the home opens Settings on the page of its step', async () => {
    const { rt, site, session } = await setup()
    render(<Workspace rt={rt} site={site} session={session} storage={null} onLogout={() => {}} />)
    await findHome()
    // The enrolled administrator already satisfies the clinician-account step; open a todo step.
    const step = (await screen.findByText(S.home.gettingStarted.steps.contact.title)).closest('li')
    if (!step) throw new Error('no contact step')
    fireEvent.click(within(step).getByRole('button'))

    expect(
      await screen.findByRole('heading', { name: S.settings.pages.facility.title }),
    ).toBeInTheDocument()
    expect(screen.getByRole('button', { name: S.settings.pages.facility.title })).toHaveAttribute(
      'aria-current',
      'page',
    )
  })

  it('clicking the Patients tab mounts the dossier module screen', async () => {
    const { rt, site, session } = await setup()
    render(<Workspace rt={rt} site={site} session={session} storage={null} onLogout={() => {}} />)
    await findHome()

    fireEvent.click(screen.getByRole('button', { name: /Patients/ }))

    // The dossier screen (core module) is mounted: its "New patient" button shows up.
    //
    // Explicit budget: `PatientsScreen` is `lazyWithRetry` (React.lazy), so this waits on a
    // code-split chunk resolving, not a state update. Testing-library's 1 s default is sized for
    // the latter, and the full suite's parallelism can overrun it. The budget matches what is
    // actually awaited; it does not weaken the assertion, which still fails if the screen never
    // mounts. The test's own timeout must exceed this query's, or the test dies before the retry
    // window elapses.
    expect(
      await screen.findByRole('button', { name: /Nouveau patient/ }, { timeout: 20_000 }),
    ).toBeInTheDocument()
  }, 30_000)

  it('writes the screen into the address, and Back shows the screen before', async () => {
    const { rt, site, session } = await setup()
    render(<Workspace rt={rt} site={site} session={session} storage={null} onLogout={() => {}} />)
    await findHome()
    expect(window.location.pathname).toBe('/pro/home')
    const before = window.history.length

    fireEvent.click(screen.getByRole('button', { name: /Paramètres/ }))
    expect(
      await screen.findByRole('heading', { name: S.settings.pages.facility.title }),
    ).toBeInTheDocument()
    expect(window.location.pathname).toBe('/pro/settings')
    expect(window.history.length).toBe(before + 1)

    // What the browser does on Back: the address changes, then `popstate`.
    window.history.replaceState(null, '', '/pro/home')
    window.dispatchEvent(new PopStateEvent('popstate'))
    expect(await findHome()).toBeInTheDocument()
    expect(
      screen.queryByRole('heading', { name: S.settings.pages.facility.title }),
    ).not.toBeInTheDocument()
  })

  it('opens on the screen the address names, when this person may open it', async () => {
    const { rt, site, session } = await setup()
    window.history.replaceState(null, '', '/pro/settings')
    render(<Workspace rt={rt} site={site} session={session} storage={null} onLogout={() => {}} />)
    expect(
      await screen.findByRole('heading', { name: S.settings.pages.facility.title }),
    ).toBeInTheDocument()
  })

  it('the labour ward opens on a consultation practice (maternity)', async () => {
    const practice = await setup()
    render(
      <Workspace
        rt={practice.rt}
        site={practice.site}
        session={practice.session}
        storage={null}
        onLogout={() => {}}
      />,
    )
    await findHome()
    fireEvent.click(screen.getByRole('button', { name: /Patients/ }))
    expect(
      await screen.findByRole('button', { name: /Salle de travail/ }, { timeout: 20_000 }),
    ).toBeInTheDocument()
  }, 60_000)

  it('settings states the one consultation product and does not offer a module shop', async () => {
    const { rt, site, session } = await setup()
    render(<Workspace rt={rt} site={site} session={session} storage={null} onLogout={() => {}} />)
    await findHome()

    fireEvent.click(screen.getByRole('button', { name: /Paramètres/ }))
    expect(await screen.findByText(/Un seul produit/)).toBeInTheDocument()
    expect(screen.queryByLabelText(/Profil du centre/)).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Statistiques/ })).not.toBeInTheDocument()
  })

  it('shows the facility name in the top bar', async () => {
    const { rt, site, session } = await setup()
    render(<Workspace rt={rt} site={site} session={session} storage={null} onLogout={() => {}} />)
    await findHome()
    expect(screen.getAllByText('CSCOM Test').length).toBeGreaterThan(0)
  })

  it('draws the side column on a desk-sized screen, with each destination once and no bar', async () => {
    // jsdom has no matchMedia: give it one that answers the desk query.
    window.matchMedia = (query: string) =>
      ({
        matches: query === '(min-width: 64rem)',
        media: query,
        addEventListener: () => {},
        removeEventListener: () => {},
      }) as unknown as MediaQueryList
    try {
      const { rt, site, session } = await setup()
      render(<Workspace rt={rt} site={site} session={session} storage={null} onLogout={() => {}} />)
      await findHome()

      expect(screen.getByRole('complementary')).toBeInTheDocument()
      expect(screen.queryByRole('button', { name: S.topBar.openMenu })).toBeNull()
      expect(screen.getAllByRole('button', { name: S.nav.patients })).toHaveLength(1)
      fireEvent.click(screen.getByRole('button', { name: S.nav.help }))
      expect(
        await screen.findByRole('heading', { name: S.helpCentre.title, level: 1 }),
      ).toBeInTheDocument()
      expect(window.location.pathname).toBe('/pro/help')
    } finally {
      delete (window as { matchMedia?: unknown }).matchMedia
    }
  })

  it('shows Mon profil in the navigation and opens the profile screen', async () => {
    const { rt, site, session } = await setup()
    render(<Workspace rt={rt} site={site} session={session} storage={null} onLogout={() => {}} />)
    await findHome()

    fireEvent.click(screen.getByRole('button', { name: /Mon profil/ }))
    expect(await screen.findByText(/Vos informations de connexion/)).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: /Identité/ })).toBeInTheDocument()
  })

  it('lands a physician on the day, opened on their own patients', async () => {
    const { rt, site, session } = await setup('Physician')
    render(<Workspace rt={rt} site={site} session={session} storage={null} onLogout={() => {}} />)

    await findHome()
    expect(window.location.pathname).toBe('/pro/home')
    expect(screen.getByRole('button', { name: S.dashboard.scopeMine })).toHaveAttribute(
      'aria-pressed',
      'true',
    )
  })

  it('shows a physician of an agenda-only facility the agenda and the patient file, and no clinical screen', async () => {
    const { rt, site, session } = await setup('Physician')
    const agendaOnly = {
      ...site,
      moduleEntitlements: 'explicit' as const,
      moduleFlags: { agenda: true, portal: true },
    }
    render(<Workspace rt={rt} site={agendaOnly} session={session} storage={null} onLogout={() => {}} />)

    await findHome()
    expect(screen.getByRole('button', { name: /Agenda/ })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /Patients/ })).toBeInTheDocument()
    for (const label of [S.nav.prescription, S.nav.reports, S.nav.billing]) {
      expect(screen.queryByRole('button', { name: label })).not.toBeInTheDocument()
    }
    // Still a clinician's day, opened on their own patients.
    expect(screen.getByRole('button', { name: S.dashboard.scopeMine })).toHaveAttribute(
      'aria-pressed',
      'true',
    )
  })

  it('offers the administrator of an agenda-only facility the agenda settings, and none about care', async () => {
    const { rt, site, session } = await setup()
    const agendaOnly = {
      ...site,
      moduleEntitlements: 'explicit' as const,
      moduleFlags: { agenda: true, portal: true },
    }
    render(<Workspace rt={rt} site={agendaOnly} session={session} storage={null} onLogout={() => {}} />)
    await findHome()

    fireEvent.click(screen.getByRole('button', { name: /Paramètres/ }))
    await screen.findByRole('heading', { name: S.settings.pages.facility.title })
    expect(screen.getByRole('button', { name: S.settings.pages.agenda.title })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: S.settings.pages.care.title })).not.toBeInTheDocument()
  })

  it('tells the till how many patients wait to pay, and opens the cash desk', async () => {
    const { rt, session } = await setup()
    const patient = await rt.repos.patients.create(
      {
        family: 'Keita',
        given: ['Samba'],
        gender: 'male',
        birthDate: '1990-01-01',
        birthDatePrecision: 'day',
        birthDateEstimated: false,
      },
      session.ctx,
    )
    await createInvoice(
      rt.db,
      rt.repos,
      {
        patientId: patient.id,
        lines: [{ label: 'Consultation', category: 'consultation', unitPriceXof: 3000, quantity: 1 }],
      },
      session.ctx,
    )
    const open = vi.fn()

    render(<CashDeskCard rt={rt} dispensing={false} onOpenCashDesk={open} />)

    expect(await screen.findByRole('heading', { name: S.dashboard.toCollect(1) })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: S.dashboard.openCashDesk }))
    expect(open).toHaveBeenCalledTimes(1)
  })

  it('Facturation badge when the cashier queue holds unpaid invoices', async () => {
    const { rt, site, session } = await setup()
    const patient = await rt.repos.patients.create(
      {
        family: 'Keita',
        given: ['Samba'],
        gender: 'male',
        birthDate: '1990-01-01',
        birthDatePrecision: 'day',
        birthDateEstimated: false,
      },
      session.ctx,
    )
    await seedDefaultTariffs(rt.db, rt.repos, session.ctx)
    await createInvoice(
      rt.db,
      rt.repos,
      {
        patientId: patient.id,
        lines: [{ label: 'Consultation', category: 'consultation', unitPriceXof: 3000, quantity: 1 }],
      },
      session.ctx,
    )

    render(<Workspace rt={rt} site={site} session={session} storage={null} onLogout={() => {}} />)
    await findHome()

    expect(await screen.findByRole('button', { name: /Facturation, 1 patient/i })).toBeInTheDocument()
  })

  it('recounts the Facturation badge after a collection, without waiting for a sync', async () => {
    const { rt, site, session } = await setup()
    const patient = await rt.repos.patients.create(
      {
        family: 'Keita',
        given: ['Samba'],
        gender: 'male',
        birthDate: '1990-01-01',
        birthDatePrecision: 'day',
        birthDateEstimated: false,
      },
      session.ctx,
    )
    const invoice = await createInvoice(
      rt.db,
      rt.repos,
      {
        patientId: patient.id,
        lines: [{ label: 'Consultation', category: 'consultation', unitPriceXof: 3000, quantity: 1 }],
      },
      session.ctx,
    )
    render(<Workspace rt={rt} site={site} session={session} storage={null} onLogout={() => {}} />)
    await findHome()
    expect(await screen.findByRole('button', { name: /Facturation, 1 patient/i })).toBeInTheDocument()

    // The sync engine is mocked with no success ever: only the collection itself can move the badge.
    await recordFullCashPayment(rt.db, rt.repos, invoice.id, session.ctx)

    await waitFor(() =>
      expect(screen.queryByRole('button', { name: /Facturation, 1 patient/i })).not.toBeInTheDocument(),
    )
    expect(screen.getByRole('button', { name: 'Facturation' })).toBeInTheDocument()
  })

  it('a refresh still reading when the person signs out raises no error for the next one', async () => {
    const { rt, site, session } = await setup()
    const { unmount } = render(
      <Workspace rt={rt} site={site} session={session} storage={null} onLogout={() => {}} />,
    )
    await findHome()
    const unhandled: unknown[] = []
    const listener = (reason: unknown) => void unhandled.push(reason)
    process.on('unhandledRejection', listener)
    try {
      // Coming back to the tab refreshes the session and the badges...
      act(() => void document.dispatchEvent(new Event('visibilitychange')))
      // ...and the person signs out before those reads are done, as App does it.
      unmount()
      rt.readGuard.set(SIGN_IN_SCOPE)
      rt.keyProvider.clear()
      await new Promise((resolve) => setTimeout(resolve, 300))
    } finally {
      process.off('unhandledRejection', listener)
    }
    expect(unhandled).toEqual([])
  })

  it('Aujourd’hui badge when follow-ups are open', async () => {
    vi.setSystemTime(new Date('2026-07-13T14:00:00'))
    try {
      const { rt, site, session } = await setup()
      const patient = await rt.repos.patients.create(
        {
          family: 'Diallo',
          given: ['Aminata'],
          gender: 'female',
          birthDate: '1990-01-01',
          birthDatePrecision: 'day',
          birthDateEstimated: false,
        },
        session.ctx,
      )
      await createAppointment(
        rt.db,
        rt.repos,
        {
          patientId: patient.id,
          programId: 'vitals',
          scheduledStart: '2026-07-13T08:00:00',
        },
        session.ctx,
      )
      render(<Workspace rt={rt} site={site} session={session} storage={null} onLogout={() => {}} />)
      await findHome()
      expect(
        await screen.findByRole('button', {
          name: fmt(S.nav.followUpBadgeAria, { label: S.nav.dashboard, n: 1 }),
        }),
      ).toBeInTheDocument()
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('Workspace — asking for the screen already shown', () => {
  async function onPatients() {
    const { rt, site, session } = await setup('Physician')
    const person = (family: string, given: string) =>
      rt.repos.patients.create(
        {
          family,
          given: [given],
          gender: 'female',
          birthDate: '1990-01-01',
          birthDatePrecision: 'day',
          birthDateEstimated: false,
        },
        session.ctx,
      )
    const awa = await person('Diallo', 'Awa')
    const fanta = await person('Keita', 'Fanta')
    rt.patientIndex.replaceAll([awa, fanta])
    await createAppointment(
      rt.db,
      rt.repos,
      { patientId: awa.id, programId: 'vitals', scheduledStart: `${todayLocalIso()}T09:00:00` },
      session.ctx,
    )
    render(<Workspace rt={rt} site={site} session={session} storage={null} onLogout={() => {}} />)
    await findHome()
    // Opened from the day, Awa is the patient the shell keeps at hand.
    fireEvent.click((await screen.findAllByRole('button', { name: /Diallo Awa/ }))[0])
    await chartOf('Diallo Awa')
  }
  const chartOf = (name: string) => screen.findByRole('heading', { level: 1, name })
  const menu = () => screen.getByRole('button', { name: /^Patients/ })

  it('comes back to the list from an open chart', async () => {
    await onPatients()
    fireEvent.click(menu())
    expect(await screen.findByRole('searchbox')).toBeInTheDocument()
    expect(screen.queryByRole('heading', { level: 1, name: 'Diallo Awa' })).toBeNull()
  })

  it('opens the patient at hand though another chart is on screen', async () => {
    await onPatients()
    fireEvent.click(screen.getByRole('button', { name: S.patient.listTitle }))
    fireEvent.click(await screen.findByRole('button', { name: /Keita Fanta/ }))
    await chartOf('Keita Fanta')

    fireEvent.click(screen.getByRole('button', { name: /Diallo Awa/ }))
    expect(await chartOf('Diallo Awa')).toBeInTheDocument()
    expect(screen.queryByRole('heading', { level: 1, name: 'Keita Fanta' })).toBeNull()
  })
})
