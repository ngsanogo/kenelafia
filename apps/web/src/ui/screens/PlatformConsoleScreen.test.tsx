// @vitest-environment jsdom
/**
 * Operator console site actions (`/pro/platform`): two-click suspend, docs panel on
 * `site.verification_documents_required`, logout on 401. Server-backed; not covered by door e2e.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import type { PlatformPlan, SalesLead, SiteSummary } from '@kenelafia/api-contract'
import { S, fmt } from '@/i18n'

const api = vi.hoisted(() => ({
  listPlatformSites: vi.fn(),
  suspendPlatformSite: vi.fn(),
  activatePlatformSite: vi.fn(),
  verifyPlatformSite: vi.fn(),
  regeneratePlatformInstallationKey: vi.fn(),
  deletePlatformSite: vi.fn(),
  listPlatformVerificationDocuments: vi.fn(),
  platformLogout: vi.fn(),
  listPlatformPlans: vi.fn(),
  listPlatformLeads: vi.fn(),
  renamePlatformSite: vi.fn(),
  setPlatformSiteSubscription: vi.fn(),
  grantPlatformSmsCredit: vi.fn(),
  updatePlatformSiteModules: vi.fn(),
  createPlatformSite: vi.fn(),
  setPlatformLeadStatus: vi.fn(),
}))
vi.mock('@/api/platform', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/api/platform')>()),
  ...api,
}))
const { PlatformHttpError } = await import('@/api/platform')
const { PlatformConsoleScreen } = await import('./PlatformConsoleScreen')

function site(over: Partial<SiteSummary> = {}): SiteSummary {
  return {
    siteId: '11111111-1111-4111-8111-111111111111',
    name: 'Cabinet Nord',
    codePrefix: 'CAB',
    status: 'active',
    verified: false,
    verificationDocumentsReady: 0,
    createdAt: '2026-10-01T08:00:00.000Z',
    deviceCount: 1,
    bootstrapActivated: true,
    entitlements: [],
    city: 'Ségou',
    adminUsername: 'admin.nord',
    subscription: {
      planId: null,
      trialEndsOn: null,
      paidUntil: null,
      billingContact: { name: '', phone: '', email: '' },
    },
    smsBalance: 0,
    ...over,
  }
}

beforeEach(() => {
  api.listPlatformSites.mockResolvedValue({ sites: [site()] })
  api.listPlatformVerificationDocuments.mockResolvedValue({ documents: [] })
  api.listPlatformPlans.mockResolvedValue({ plans: [] })
  api.listPlatformLeads.mockResolvedValue({ leads: [] })
})
afterEach(() => {
  cleanup()
  vi.clearAllMocks()
  delete (globalThis as { __APP_CONFIG__?: unknown }).__APP_CONFIG__
})

function plan(over: Partial<PlatformPlan> = {}): PlatformPlan {
  return {
    id: 'centre',
    name: 'Centre de santé',
    tagline: '',
    currency: 'XOF',
    monthlyPrice: 60_000,
    yearlyPrice: null,
    maxPractitioners: 10,
    smsPerMonth: 500,
    modules: ['pharmacy'],
    highlighted: false,
    sortOrder: 1,
    active: true,
    siteCount: 0,
    ...over,
  }
}

function lead(over: Partial<SalesLead> = {}): SalesLead {
  return {
    id: '7c9e6679-7425-40de-944b-e07fc1f90ae7',
    facilityName: 'Cabinet Horizon',
    contactName: 'Awa Diallo',
    phone: '+223 00 70 00 00',
    email: 'awa@example.org',
    city: 'Ségou',
    country: 'Mali',
    practitionerCount: 3,
    planId: null,
    message: 'Une démonstration mardi.',
    status: 'new',
    siteId: null,
    createdAt: '2026-10-12T09:00:00.000Z',
    updatedAt: '2026-10-12T09:00:00.000Z',
    ...over,
  }
}

const contract = (over: Partial<SiteSummary['subscription']> = {}): SiteSummary['subscription'] => ({
  planId: null,
  trialEndsOn: null,
  paidUntil: null,
  billingContact: { name: '', phone: '', email: '' },
  ...over,
})

/** Match accessible names that start with `label` (required fields append a mark). */
const startsWith = (label: string) => (name: string) => name.startsWith(label)

async function rowOf(name: string): Promise<HTMLElement> {
  const cell = await screen.findByText(name)
  const row = cell.closest('tr')
  if (!row) throw new Error(`no row for ${name}`)
  return row
}

describe('PlatformConsoleScreen', () => {
  it('lists the provisioned sites with their state', async () => {
    render(<PlatformConsoleScreen onLogout={() => undefined} />)
    expect(await screen.findByText('Cabinet Nord')).toBeInTheDocument()
    expect(
      within(screen.getByRole('table')).getByText(new RegExp(S.platform.console.statusUnverified)),
    ).toBeInTheDocument()
  })

  it('opens a row’s panel across the whole table, held in view when the table is scrolled', async () => {
    render(<PlatformConsoleScreen onLogout={() => undefined} />)
    const row = await screen.findByRole('row', { name: /Cabinet Nord/ })
    fireEvent.click(
      within(row).getByRole('button', {
        name: fmt(S.platform.sites.renameAria, { name: 'Cabinet Nord' }),
      }),
    )
    const cell = row.nextElementSibling?.querySelector('td')
    expect(cell?.colSpan).toBe(screen.getAllByRole('columnheader').length)
    expect(cell?.firstElementChild).toHaveClass('sticky')
  })

  it('suspends a live site only on the second, confirming click', async () => {
    api.suspendPlatformSite.mockResolvedValue({})
    render(<PlatformConsoleScreen onLogout={() => undefined} />)
    fireEvent.click(await screen.findByRole('button', { name: S.platform.console.suspendAria }))
    expect(api.suspendPlatformSite).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: S.platform.console.suspendConfirm }))
    await waitFor(() => expect(api.suspendPlatformSite).toHaveBeenCalledWith(site().siteId))
  })

  it('reactivates a suspended site in one click', async () => {
    api.listPlatformSites.mockResolvedValue({ sites: [site({ status: 'suspended' })] })
    api.activatePlatformSite.mockResolvedValue({})
    render(<PlatformConsoleScreen onLogout={() => undefined} />)
    fireEvent.click(await screen.findByRole('button', { name: S.platform.console.activateAria }))
    await waitFor(() => expect(api.activatePlatformSite).toHaveBeenCalledWith(site().siteId))
  })

  it('opens the documents when verifying a practice that has none ready', async () => {
    api.verifyPlatformSite.mockRejectedValue(
      new PlatformHttpError(409, 'site.verification_documents_required'),
    )
    render(<PlatformConsoleScreen onLogout={() => undefined} />)
    fireEvent.click(await screen.findByRole('button', { name: S.platform.console.verify }))
    expect(await screen.findByText(S.platform.console.verifyNeedsDocs)).toBeInTheDocument()
    expect(await screen.findByText(S.platform.console.documentsHint)).toBeInTheDocument()
  })

  it('reveals a regenerated installation key once, after the confirming click', async () => {
    api.regeneratePlatformInstallationKey.mockResolvedValue({ installationKey: 'KEY-123' })
    render(<PlatformConsoleScreen onLogout={() => undefined} />)
    fireEvent.click(await screen.findByRole('button', { name: S.platform.console.regenerateAria }))
    fireEvent.click(screen.getByRole('button', { name: S.platform.console.regenerateConfirm }))
    expect(await screen.findByText(S.platform.console.regeneratedTitle)).toBeInTheDocument()
    expect(screen.getByText('KEY-123')).toBeInTheDocument()
  })

  it('deletes a site only after confirming', async () => {
    api.deletePlatformSite.mockResolvedValue({})
    render(<PlatformConsoleScreen onLogout={() => undefined} />)
    fireEvent.click(
      await screen.findByRole('button', {
        name: fmt(S.platform.console.deleteAria, { name: 'Cabinet Nord' }),
      }),
    )
    expect(api.deletePlatformSite).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: S.platform.console.deleteConfirm }))
    await waitFor(() => expect(api.deletePlatformSite).toHaveBeenCalledWith(site().siteId))
  })

  it('leaves the console when the operator session has expired', async () => {
    api.listPlatformSites.mockRejectedValue(new PlatformHttpError(401, 'auth.required'))
    const onLogout = vi.fn()
    render(<PlatformConsoleScreen onLogout={onLogout} />)
    await waitFor(() => expect(onLogout).toHaveBeenCalled())
  })

  it('signs out on the server and leaves the console without waiting for its answer', async () => {
    api.platformLogout.mockReturnValue(new Promise(() => undefined))
    const onLogout = vi.fn()
    render(<PlatformConsoleScreen onLogout={onLogout} />)
    fireEvent.click(await screen.findByRole('button', { name: S.platform.console.logout }))
    expect(api.platformLogout).toHaveBeenCalledTimes(1)
    expect(onLogout).toHaveBeenCalledTimes(1)
  })

  it('says the list could not be loaded on any other failure', async () => {
    api.listPlatformSites.mockRejectedValue(new PlatformHttpError(503, 'request_failed'))
    render(<PlatformConsoleScreen onLogout={() => undefined} />)
    expect(await screen.findByText(S.platform.console.loadError)).toBeInTheDocument()
  })

  it('finds a facility by its city and narrows the register by offer', async () => {
    api.listPlatformPlans.mockResolvedValue({ plans: [plan({ id: 'cabinet', name: 'Cabinet' })] })
    api.listPlatformSites.mockResolvedValue({
      sites: [
        site(),
        site({
          siteId: '22222222-2222-4222-8222-222222222222',
          name: 'Clinique Sud',
          city: 'Bamako',
          subscription: contract({ planId: 'cabinet' }),
        }),
      ],
    })
    render(<PlatformConsoleScreen onLogout={() => undefined} />)
    await screen.findByText('Clinique Sud')

    fireEvent.change(screen.getByRole('searchbox', { name: S.platform.sites.search }), {
      target: { value: 'segou' },
    })
    expect(screen.getByText('Cabinet Nord')).toBeInTheDocument()
    expect(screen.queryByText('Clinique Sud')).not.toBeInTheDocument()
    expect(screen.getByText(fmt(S.platform.sites.count, { count: '1', total: '2' }))).toBeInTheDocument()

    fireEvent.change(screen.getByRole('searchbox', { name: S.platform.sites.search }), {
      target: { value: '' },
    })
    fireEvent.change(screen.getByRole('combobox', { name: S.platform.sites.filterPlan }), {
      target: { value: 'cabinet' },
    })
    expect(screen.getByText('Clinique Sud')).toBeInTheDocument()
    expect(screen.queryByText('Cabinet Nord')).not.toBeInTheDocument()
  })

  it('renames a facility from its row and reloads the register', async () => {
    api.renamePlatformSite.mockResolvedValue(undefined)
    render(<PlatformConsoleScreen onLogout={() => undefined} />)
    fireEvent.click(
      within(await rowOf('Cabinet Nord')).getByRole('button', {
        name: fmt(S.platform.sites.renameAria, { name: 'Cabinet Nord' }),
      }),
    )
    const field = screen.getByRole('textbox', { name: S.platform.rename.name })
    expect(field).toHaveValue('Cabinet Nord')
    expect(screen.getByText(fmt(S.platform.rename.hint, { prefix: 'CAB' }))).toBeInTheDocument()

    fireEvent.change(field, { target: { value: '  Clinique Nord ' } })
    fireEvent.click(screen.getByRole('button', { name: S.platform.rename.save }))

    await waitFor(() =>
      expect(api.renamePlatformSite).toHaveBeenCalledWith(site().siteId, 'Clinique Nord'),
    )
    await waitFor(() => expect(api.listPlatformSites).toHaveBeenCalledTimes(2))
  })

  it('records a contract and grants message credit with a note for the journal', async () => {
    api.listPlatformPlans.mockResolvedValue({ plans: [plan()] })
    api.listPlatformSites.mockResolvedValue({ sites: [site({ smsBalance: 40 })] })
    api.setPlatformSiteSubscription.mockResolvedValue(undefined)
    api.grantPlatformSmsCredit.mockResolvedValue({ balance: 240 })
    render(<PlatformConsoleScreen onLogout={() => undefined} />)
    fireEvent.click(
      within(await rowOf('Cabinet Nord')).getByRole('button', { name: S.platform.sites.contractManage }),
    )

    fireEvent.change(screen.getByRole('combobox', { name: S.platform.contract.plan }), {
      target: { value: 'centre' },
    })
    fireEvent.change(screen.getByLabelText(S.platform.contract.paidUntil), {
      target: { value: '2027-10-31' },
    })
    fireEvent.change(screen.getByRole('textbox', { name: S.platform.contract.billingName }), {
      target: { value: 'Awa Diallo' },
    })
    fireEvent.change(screen.getByRole('textbox', { name: S.platform.contract.billingPhone }), {
      target: { value: '+223 00 70 00 00' },
    })
    fireEvent.click(screen.getByRole('button', { name: S.platform.contract.save }))

    await waitFor(() =>
      expect(api.setPlatformSiteSubscription).toHaveBeenCalledWith(site().siteId, {
        planId: 'centre',
        trialEndsOn: null,
        paidUntil: '2027-10-31',
        billingContact: { name: 'Awa Diallo', phone: '+223 00 70 00 00', email: '' },
      }),
    )
    expect(await screen.findByText(S.platform.contract.saved)).toBeInTheDocument()

    expect(screen.getByText(fmt(S.platform.credit.balance, { count: '40' }))).toBeInTheDocument()
    fireEvent.change(screen.getByRole('textbox', { name: S.platform.credit.amount }), {
      target: { value: '200' },
    })
    fireEvent.change(screen.getByRole('textbox', { name: S.platform.credit.note }), {
      target: { value: 'Mobile money 4471' },
    })
    fireEvent.click(screen.getByRole('button', { name: S.platform.credit.submit }))
    await waitFor(() =>
      expect(api.grantPlatformSmsCredit).toHaveBeenCalledWith(site().siteId, 200, 'Mobile money 4471'),
    )
    expect(await screen.findByText(fmt(S.platform.credit.done, { count: '240' }))).toBeInTheDocument()
  })

  it('refuses a credit outside 1 to 100 000 messages before asking the server', async () => {
    render(<PlatformConsoleScreen onLogout={() => undefined} />)
    fireEvent.click(
      within(await rowOf('Cabinet Nord')).getByRole('button', { name: S.platform.sites.contractManage }),
    )
    fireEvent.change(screen.getByRole('textbox', { name: S.platform.credit.amount }), {
      target: { value: '0' },
    })
    fireEvent.click(screen.getByRole('button', { name: S.platform.credit.submit }))
    expect(await screen.findByText(S.platform.credit.errAmount)).toBeInTheDocument()
    expect(api.grantPlatformSmsCredit).not.toHaveBeenCalled()
  })

  it('offers to turn on the offer’s options when the facility’s differ', async () => {
    api.listPlatformPlans.mockResolvedValue({ plans: [plan()] })
    api.listPlatformSites.mockResolvedValue({
      sites: [site({ subscription: contract({ planId: 'centre' }) })],
    })
    api.updatePlatformSiteModules.mockResolvedValue(site())
    render(<PlatformConsoleScreen onLogout={() => undefined} />)
    fireEvent.click(
      within(await rowOf('Cabinet Nord')).getByRole('button', { name: S.platform.sites.contractManage }),
    )
    fireEvent.click(screen.getByRole('button', { name: S.platform.contract.modulesApply }))
    await waitFor(() =>
      expect(api.updatePlatformSiteModules).toHaveBeenCalledWith(site().siteId, { pharmacy: true }),
    )
  })

  it('says nothing of the options when the facility already has the offer’s', async () => {
    api.listPlatformPlans.mockResolvedValue({ plans: [plan()] })
    api.listPlatformSites.mockResolvedValue({
      sites: [site({ entitlements: ['pharmacy'], subscription: contract({ planId: 'centre' }) })],
    })
    render(<PlatformConsoleScreen onLogout={() => undefined} />)
    fireEvent.click(
      within(await rowOf('Cabinet Nord')).getByRole('button', { name: S.platform.sites.contractManage }),
    )
    expect(screen.getByRole('button', { name: S.platform.credit.submit })).toBeInTheDocument()
    expect(
      screen.queryByRole('button', { name: S.platform.contract.modulesApply }),
    ).not.toBeInTheDocument()
  })

  it('says in the row when a contract is overdue', async () => {
    api.listPlatformSites.mockResolvedValue({
      sites: [site({ subscription: contract({ paidUntil: '2020-01-31' }) })],
    })
    render(<PlatformConsoleScreen onLogout={() => undefined} />)
    expect(within(await rowOf('Cabinet Nord')).getByText(/^Échu depuis le /)).toBeInTheDocument()
  })

  it('prints a welcome sheet with the app’s address, the administrator’s identifier and support, never a password', async () => {
    ;(globalThis as { __APP_CONFIG__?: unknown }).__APP_CONFIG__ = {
      support: { phone: '+223 00 00 00 01', hours: 'Lundi–vendredi 8 h–18 h' },
    }
    render(<PlatformConsoleScreen onLogout={() => undefined} />)
    fireEvent.click(
      within(await rowOf('Cabinet Nord')).getByRole('button', {
        name: fmt(S.platform.sites.welcomeAria, { name: 'Cabinet Nord' }),
      }),
    )

    expect(screen.getByRole('heading', { name: S.platform.welcome.title })).toBeInTheDocument()
    expect(screen.getByText(`${window.location.origin}/pro/`)).toBeInTheDocument()
    expect(screen.getByText('admin.nord')).toBeInTheDocument()
    expect(screen.getByText(`${window.location.origin}/rdv/${site().siteId}`)).toBeInTheDocument()
    expect(screen.getByText('+223 00 00 00 01')).toBeInTheDocument()
    expect(screen.getByText('Lundi–vendredi 8 h–18 h')).toBeInTheDocument()
    for (const step of S.platform.welcome.steps) expect(screen.getByText(step)).toBeInTheDocument()
    expect(screen.getByText(S.platform.welcome.passwordHint)).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: S.documents.close }))
    expect(await screen.findByText('Cabinet Nord')).toBeInTheDocument()
  })

  it('counts the new demo requests on their tab', async () => {
    api.listPlatformLeads.mockResolvedValue({
      leads: [lead(), lead({ id: '9b2b6f7e-1c1d-4e3f-8a9b-0c1d2e3f4a5b' })],
    })
    render(<PlatformConsoleScreen onLogout={() => undefined} />)
    expect(await screen.findByRole('tab', { name: `${S.platform.tabs.leads} 2` })).toBeInTheDocument()
  })

  it('creates a facility from a demo request: prefilled, and converting the request', async () => {
    api.listPlatformLeads.mockResolvedValue({ leads: [lead()] })
    api.createPlatformSite.mockResolvedValue({
      site: site({ name: 'Cabinet Horizon' }),
      installationKey: 'KEY-9',
      bootstrapAdmin: { userId: 'u', name: 'Awa Diallo', username: 'awa', role: 'ItAdmin' },
    })
    render(<PlatformConsoleScreen onLogout={() => undefined} />)
    fireEvent.click(await screen.findByRole('tab', { name: new RegExp(S.platform.tabs.leads) }))
    fireEvent.click(await screen.findByRole('button', { name: S.platform.leads.createSite }))

    expect(screen.getByRole('textbox', { name: startsWith(S.platform.create.siteName) })).toHaveValue(
      'Cabinet Horizon',
    )
    expect(screen.getByRole('textbox', { name: startsWith(S.platform.create.adminName) })).toHaveValue(
      'Awa Diallo',
    )
    fireEvent.change(screen.getByRole('textbox', { name: startsWith(S.platform.create.codePrefix) }), {
      target: { value: 'chz' },
    })
    fireEvent.change(
      screen.getByRole('textbox', { name: startsWith(S.platform.create.adminUsername) }),
      {
        target: { value: 'awa' },
      },
    )
    fireEvent.change(screen.getByLabelText(S.platform.create.adminPassword), {
      target: { value: 'AdminTest2026!' },
    })
    fireEvent.change(screen.getByLabelText(S.platform.create.adminPasswordConfirm), {
      target: { value: 'AdminTest2026!' },
    })
    const currency = screen.getByRole('combobox', { name: startsWith(S.platform.create.currency) })
    expect(currency).toHaveValue('XOF')
    fireEvent.change(currency, { target: { value: 'EUR' } })
    fireEvent.click(screen.getByRole('button', { name: S.platform.create.submit }))

    await waitFor(() => expect(api.createPlatformSite).toHaveBeenCalledTimes(1))
    expect(api.createPlatformSite.mock.calls[0][0]).toMatchObject({
      name: 'Cabinet Horizon',
      currency: 'EUR',
      codePrefix: 'CHZ',
      bootstrapAdmin: { name: 'Awa Diallo', username: 'awa' },
    })
    expect(api.createPlatformSite.mock.calls[0][0].moduleFlags).toEqual({
      record: true,
      agenda: true,
      prescription: true,
      reports: true,
      billing: true,
    })
    expect(api.createPlatformSite.mock.calls[0][0]).toMatchObject({
      leadId: lead().id,
      subscription: {
        planId: null,
        trialEndsOn: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/),
        paidUntil: null,
        billingContact: {
          name: 'Awa Diallo',
          phone: '+223 00 70 00 00',
          email: 'awa@example.org',
        },
      },
    })
    expect(await screen.findByText(S.platform.created.title)).toBeInTheDocument()
  })

  it('creates no facility whose contract leaves the chart out of a module that needs it', async () => {
    render(<PlatformConsoleScreen onLogout={() => undefined} />)
    fireEvent.click(await screen.findByRole('button', { name: S.platform.console.createSite }))
    fireEvent.change(screen.getByRole('textbox', { name: startsWith(S.platform.create.siteName) }), {
      target: { value: 'Cabinet Est' },
    })
    fireEvent.change(screen.getByRole('textbox', { name: startsWith(S.platform.create.codePrefix) }), {
      target: { value: 'CES' },
    })
    fireEvent.change(screen.getByRole('textbox', { name: startsWith(S.platform.create.adminName) }), {
      target: { value: 'Admin Est' },
    })
    fireEvent.change(
      screen.getByRole('textbox', { name: startsWith(S.platform.create.adminUsername) }),
      { target: { value: 'admin.est' } },
    )
    fireEvent.change(screen.getByLabelText(S.platform.create.adminPassword), {
      target: { value: 'AdminTest2026!' },
    })
    fireEvent.change(screen.getByLabelText(S.platform.create.adminPasswordConfirm), {
      target: { value: 'AdminTest2026!' },
    })
    // Billing stays ticked, and bills nothing without the chart.
    fireEvent.click(screen.getByRole('checkbox', { name: S.platform.console.moduleRecord }))
    fireEvent.click(screen.getByRole('button', { name: S.platform.create.submit }))

    expect(await screen.findByText(S.platform.console.entitlementsDependency)).toBeInTheDocument()
    expect(api.createPlatformSite).not.toHaveBeenCalled()
  })

  it('says the administrator identifier is taken when the server says so', async () => {
    api.createPlatformSite.mockRejectedValue(new PlatformHttpError(409, 'user.username_taken'))
    render(<PlatformConsoleScreen onLogout={() => undefined} />)
    fireEvent.click(await screen.findByRole('button', { name: S.platform.console.createSite }))
    fireEvent.change(screen.getByRole('textbox', { name: startsWith(S.platform.create.siteName) }), {
      target: { value: 'Cabinet Est' },
    })
    fireEvent.change(screen.getByRole('textbox', { name: startsWith(S.platform.create.codePrefix) }), {
      target: { value: 'CES' },
    })
    fireEvent.change(screen.getByRole('textbox', { name: startsWith(S.platform.create.adminName) }), {
      target: { value: 'Admin Est' },
    })
    fireEvent.change(
      screen.getByRole('textbox', { name: startsWith(S.platform.create.adminUsername) }),
      {
        target: { value: 'admin.est' },
      },
    )
    fireEvent.change(screen.getByLabelText(S.platform.create.adminPassword), {
      target: { value: 'AdminTest2026!' },
    })
    fireEvent.change(screen.getByLabelText(S.platform.create.adminPasswordConfirm), {
      target: { value: 'AdminTest2026!' },
    })
    fireEvent.click(screen.getByRole('button', { name: S.platform.create.submit }))

    expect(await screen.findByText(S.platform.create.errors['user.username_taken'])).toBeInTheDocument()
  })

  it('moves a demo request to contacted on the operator’s word', async () => {
    api.listPlatformLeads.mockResolvedValue({ leads: [lead()] })
    api.setPlatformLeadStatus.mockResolvedValue(lead({ status: 'contacted' }))
    render(<PlatformConsoleScreen onLogout={() => undefined} />)
    fireEvent.click(await screen.findByRole('tab', { name: new RegExp(S.platform.tabs.leads) }))
    expect(await screen.findByText('Une démonstration mardi.')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: S.platform.leads.markContacted }))
    await waitFor(() => expect(api.setPlatformLeadStatus).toHaveBeenCalledWith(lead().id, 'contacted'))
  })
})
