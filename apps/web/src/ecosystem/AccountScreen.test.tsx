// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import '@testing-library/jest-dom/vitest'
import type { EcosystemHome, PersonSubjectRequest, SubjectRequestKind } from '@kenelafia/api-contract'
import { EcosystemRequestError, type EcosystemClient } from './ecosystemClient'
import { AccountScreen } from './AccountScreen'
import { ConfirmProvider } from '@/ui/common/ConfirmDialog'
import { S, fmt } from '@/i18n'

const home: EcosystemHome = {
  session: 'tok',
  expiresAt: '2026-10-04T18:00:00.000Z',
  person: { id: 'p1', login: 'amina', displayName: 'Amina Diarra' },
  memberships: [{ siteId: 'centre', siteName: 'Centre Sud', role: 'Physician' }],
  records: [{ siteId: 'cabinet', siteName: 'Cabinet Nord' }],
  accessRequests: [],
}

function makeClient(
  overrides: Partial<EcosystemClient> = {},
  state: EcosystemHome = home,
): EcosystemClient {
  return {
    hasSession: () => false,
    login: vi.fn(async () => state),
    register: vi.fn(async () => state),
    account: vi.fn(async () => state),
    appointments: vi.fn(async () => [
      {
        siteId: 'cabinet',
        siteName: 'Cabinet Nord',
        start: '2026-10-13T09:00:00',
        end: '2026-10-13T09:30:00',
        clinicianName: 'Dr Awa',
        motiveLabel: 'Consultation',
        status: 'booked' as const,
        manageToken: 'abcdefghijklmnopqrstuv',
        forName: 'Fanta Diarra',
      },
    ]),
    profiles: vi.fn(async () => []),
    addProfile: vi.fn(),
    updateProfile: vi.fn(),
    removeProfile: vi.fn(async () => undefined),
    chart: vi.fn(async () => ({
      establishments: [
        {
          siteId: 'cabinet',
          siteName: 'Cabinet Nord',
          patientId: 'pat',
          facts: [
            {
              kind: 'encounter' as const,
              entityId: 'e1',
              at: '2026-03-01T09:00:00.000Z',
              title: 'Consultation',
              detail: '',
              sensitive: false,
            },
          ],
        },
      ],
      grants: [],
      sharedReads: [],
    })),
    grant: vi.fn(async () => ({
      id: 'g1',
      granteeLogin: 'moussa',
      granteeName: 'Dr Moussa',
      sourceSiteId: 'cabinet',
      sourceSiteName: 'Cabinet Nord',
      grantedAt: '2026-10-04T10:00:00.000Z',
      expiresAt: null,
    })),
    revoke: vi.fn(async () => undefined),
    unlink: vi.fn(async () => undefined),
    confirmWorkplace: vi.fn(async () => undefined),
    leaveWorkplace: vi.fn(async () => undefined),
    enter: vi.fn(),
    answerAccessRequest: vi.fn(async () => ({ status: 'approved' as const })),
    request: vi.fn(async (input: { kind: SubjectRequestKind; siteId: string }) => ({
      created: true,
      request: {
        requestId: 'q-new',
        siteId: input.siteId,
        siteName: 'Cabinet Nord',
        kind: input.kind,
        status: 'received' as const,
        createdAt: '2026-10-05T09:00:00.000Z',
        closedAt: null,
      },
    })),
    requests: vi.fn(async (): Promise<PersonSubjectRequest[]> => []),
    deleteAccount: vi.fn(async (_password: string) => undefined),
    completeMfa: vi.fn(async () => state),
    mfaStatus: vi.fn(async () => ({ enrolled: false, serverTime: '2026-10-10T12:00:00.000Z' })),
    setupMfa: vi.fn(async () => ({
      totpSecret: 'SECRET',
      otpauthUrl: 'otpauth://totp/Kenelafia:amina?secret=SECRET',
      expiresAt: '2026-10-10T12:15:00.000Z',
      serverTime: '2026-10-10T12:00:00.000Z',
    })),
    confirmMfa: vi.fn(async () => undefined),
    disableMfa: vi.fn(async () => undefined),
    logout: vi.fn(),
    ...overrides,
  }
}

function press(name: string | RegExp): void {
  const button = screen.getByRole('button', { name })
  fireEvent.pointerDown(button)
  fireEvent.pointerUp(button)
  fireEvent.click(button)
}

async function signIn(): Promise<void> {
  fireEvent.change(screen.getByRole('textbox', { name: /^Identifiant/ }), {
    target: { value: 'amina' },
  })
  fireEvent.change(screen.getByLabelText(/^Mot de passe/), { target: { value: 'SecurePass2024!' } })
  press('Entrer')
  await screen.findByRole('button', { name: 'Se déconnecter' })
}

/** Types the account password in the form that asks for it again, and sends it. */
function answerWithPassword(inForm: HTMLElement, password = 'SecurePass2024!'): void {
  const form = inForm.closest('form')
  if (!form) throw new Error('the password is not asked in a form')
  fireEvent.change(within(form).getByLabelText(/^Mot de passe/), { target: { value: password } })
  fireEvent.submit(form)
}

describe('AccountScreen', () => {
  afterEach(() => cleanup())

  it('opens on the same soft-green paper and brand mark as the public home', () => {
    const { container } = render(<AccountScreen client={makeClient()} onClose={() => {}} />)
    expect(container.firstChild).toHaveClass('bg-fill')
    expect(screen.getByRole('link', { name: S.topBar.publicHomeAria })).toHaveTextContent(S.app.name)
    expect(screen.getByRole('button', { name: S.topBar.languageMenu })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: S.appearance.title })).toBeInTheDocument()
  })

  it('stands on the page once signed in: a filled button has the colour of the door’s paper', async () => {
    const { container } = render(<AccountScreen client={makeClient()} onClose={() => {}} />)
    await signIn()
    expect(container.firstChild).toHaveClass('bg-page')
    expect(container.firstChild).not.toHaveClass('bg-fill')
    for (const title of [S.ecosystem.myRecord, S.ecosystem.deleteAccount]) {
      expect(screen.getByRole('heading', { name: title })).toBeInTheDocument()
    }
  })

  it('signs in, lists the organisation, and opens the record with its place', async () => {
    const client = makeClient()
    render(<AccountScreen client={client} onClose={() => {}} />)
    expect(screen.getByRole('heading', { name: 'Mon compte' })).toBeInTheDocument()
    await signIn()
    const recordForm = screen.getByRole('button', { name: 'Ouvrir mon dossier' }).closest('form')
    if (!recordForm) throw new Error('record button is not in a form')
    fireEvent.submit(recordForm)
    expect(await screen.findByRole('heading', { name: 'Cabinet Nord' })).toBeInTheDocument()
    expect(screen.getAllByText('Consultation').length).toBeGreaterThan(0)
    expect(client.chart).toHaveBeenCalled()
    expect(screen.getByText('Qui a consulté ce que vous avez ouvert')).toBeInTheDocument()
    expect(
      screen.getByText('Aucun médecin n’a encore consulté ce que vous avez ouvert.'),
    ).toBeInTheDocument()
  })

  it('opens on the person’s appointments, with the link that moves or cancels one booked online', async () => {
    const client = makeClient()
    render(<AccountScreen client={client} onClose={() => {}} />)
    await signIn()
    expect(client.chart).not.toHaveBeenCalled()
    expect(
      await screen.findByRole('heading', { name: S.ecosystem.appointmentsTitle }),
    ).toBeInTheDocument()
    expect(await screen.findByText('Consultation · Dr Awa · Cabinet Nord')).toBeInTheDocument()
    expect(
      screen.getByText(fmt(S.ecosystem.appointmentFor, { name: 'Fanta Diarra' })),
    ).toBeInTheDocument()
    expect(await screen.findByRole('region', { name: S.ecosystem.profilesTitle })).toBeInTheDocument()
    expect(screen.getByRole('link', { name: S.ecosystem.manageAppointment })).toHaveAttribute(
      'href',
      '/r/abcdefghijklmnopqrstuv',
    )
    expect(
      screen.getByRole('link', { name: fmt(S.ecosystem.bookAt, { site: 'Cabinet Nord' }) }),
    ).toHaveAttribute('href', '/rdv/cabinet')
  })

  it('lists a shared-record opening on the patient’s journal', async () => {
    const client = makeClient({
      chart: vi.fn(async () => ({
        establishments: [
          {
            siteId: 'cabinet',
            siteName: 'Cabinet Nord',
            patientId: 'pat',
            facts: [],
          },
        ],
        grants: [],
        sharedReads: [
          {
            id: 'r1',
            at: '2026-10-10T11:00:00.000Z',
            readerLogin: 'moussa',
            readerName: 'Dr Moussa',
            sourceSiteId: 'cabinet',
            sourceSiteName: 'Cabinet Nord',
          },
        ],
      })),
    })
    render(<AccountScreen client={client} onClose={() => {}} />)
    await signIn()
    const recordForm = screen.getByRole('button', { name: 'Ouvrir mon dossier' }).closest('form')
    if (!recordForm) throw new Error('record button is not in a form')
    fireEvent.submit(recordForm)
    expect(
      await screen.findByText(/Dr Moussa a consulté ce qui a été fait à Cabinet Nord/),
    ).toBeInTheDocument()
  })

  it('challenges a TOTP code when login returns auth.mfa_required, then opens the home', async () => {
    const completeMfa = vi.fn(async () => home)
    const client = makeClient({
      login: vi.fn(async () => {
        throw new EcosystemRequestError('auth.mfa_required', { ticket: 'ticket-1' })
      }),
      completeMfa,
    })
    render(<AccountScreen client={client} onClose={() => {}} />)
    fireEvent.change(screen.getByRole('textbox', { name: /^Identifiant/ }), {
      target: { value: 'amina' },
    })
    fireEvent.change(screen.getByLabelText(/^Mot de passe/), { target: { value: 'SecurePass2024!' } })
    press('Entrer')
    fireEvent.change(await screen.findByLabelText(/^Code de vérification/), {
      target: { value: '123456' },
    })
    press('Continuer')
    await screen.findByRole('button', { name: 'Se déconnecter' })
    expect(completeMfa).toHaveBeenCalledWith({ ticket: 'ticket-1', code: '123456' })
  })

  async function reachCodeForm(client: EcosystemClient): Promise<void> {
    render(<AccountScreen client={client} onClose={() => {}} />)
    fireEvent.change(screen.getByRole('textbox', { name: /^Identifiant/ }), {
      target: { value: 'amina' },
    })
    fireEvent.change(screen.getByLabelText(/^Mot de passe/), { target: { value: 'SecurePass2024!' } })
    press('Entrer')
    await screen.findByLabelText(/^Code de vérification/)
    fireEvent.change(screen.getByLabelText(/^Code de vérification/), { target: { value: '123456' } })
    press('Continuer')
  }
  const challenged = {
    login: vi.fn(async () => {
      throw new EcosystemRequestError('auth.mfa_required', { ticket: 'ticket-1' })
    }),
  }

  it('says a wrong code is wrong, and keeps the code form on the live challenge', async () => {
    const client = makeClient({
      ...challenged,
      completeMfa: vi.fn(async () => {
        throw new EcosystemRequestError('auth.mfa_invalid')
      }),
    })
    await reachCodeForm(client)
    expect(await screen.findByText(S.ecosystem.entryErrors['auth.mfa_invalid'])).toBeInTheDocument()
    expect(screen.getByLabelText(/^Code de vérification/)).toBeInTheDocument()
  })

  it.each(['auth.mfa_attempts_exhausted', 'auth.mfa_ticket_invalid'] as const)(
    'after %s, says so and goes back to the password: the challenge is gone',
    async (code) => {
      const client = makeClient({
        ...challenged,
        completeMfa: vi.fn(async () => {
          throw new EcosystemRequestError(code)
        }),
      })
      await reachCodeForm(client)
      expect(await screen.findByText(S.ecosystem.entryErrors[code])).toBeInTheDocument()
      expect(screen.queryByLabelText(/^Code de vérification/)).toBeNull()
      expect(screen.getByRole('button', { name: 'Entrer' })).toBeInTheDocument()
    },
  )

  it('says the account is locked when too many wrong codes were sent', async () => {
    const client = makeClient({
      login: vi.fn(async () => {
        throw new EcosystemRequestError('auth.mfa_locked')
      }),
    })
    render(<AccountScreen client={client} onClose={() => {}} />)
    fireEvent.change(screen.getByRole('textbox', { name: /^Identifiant/ }), {
      target: { value: 'amina' },
    })
    fireEvent.change(screen.getByLabelText(/^Mot de passe/), { target: { value: 'SecurePass2024!' } })
    press('Entrer')
    expect(await screen.findByText(S.ecosystem.entryErrors['auth.mfa_locked'])).toBeInTheDocument()
  })

  it('enters an establishment with the password just proven, without asking twice', async () => {
    const onEnter = vi.fn()
    render(<AccountScreen client={makeClient()} onClose={() => {}} onEnter={onEnter} />)
    await signIn()
    press('Entrer dans Centre Sud')
    expect(onEnter).toHaveBeenCalledWith({
      siteId: 'centre',
      siteName: 'Centre Sud',
      accountLogin: 'amina',
      password: 'SecurePass2024!',
    })
    expect(screen.queryByText(/confirmez votre mot de passe/)).not.toBeInTheDocument()
  })

  it('asks for the password once when the session was restored without it', async () => {
    const onEnter = vi.fn()
    const client = makeClient({ hasSession: () => true })
    render(<AccountScreen client={client} onClose={() => {}} onEnter={onEnter} />)
    // Enter control — site names also appear on the privacy notice.
    await screen.findByRole('button', { name: 'Entrer dans Centre Sud' })
    press('Entrer dans Centre Sud')
    expect(onEnter).not.toHaveBeenCalled()
    const prompt = await screen.findByText('Pour entrer dans Centre Sud, confirmez votre mot de passe.')
    answerWithPassword(prompt)
    expect(onEnter).toHaveBeenCalledWith(
      expect.objectContaining({ siteId: 'centre', password: 'SecurePass2024!' }),
    )
  })

  it('confirms a workplace that waits, with the password when the session was restored without it', async () => {
    const clinic = { siteId: 'clinique', siteName: 'Clinique Est', role: 'Physician' }
    const waiting: EcosystemHome = { ...home, memberships: [], invitations: [clinic] }
    const client = makeClient({
      hasSession: () => true,
      account: vi
        .fn(async (): Promise<EcosystemHome> => ({ ...waiting, memberships: [clinic], invitations: [] }))
        .mockResolvedValueOnce(waiting),
    })
    render(<AccountScreen client={client} onClose={() => {}} />)
    await screen.findByRole('heading', { name: S.ecosystem.invitationsTitle })
    expect(screen.queryByRole('button', { name: 'Entrer dans Clinique Est' })).not.toBeInTheDocument()

    press('Confirmer que je travaille à Clinique Est')
    expect(client.confirmWorkplace).not.toHaveBeenCalled()
    const prompt = screen.getByText(
      'Pour confirmer que vous travaillez à Clinique Est, saisissez votre mot de passe.',
    )
    answerWithPassword(prompt)

    expect(client.confirmWorkplace).toHaveBeenCalledWith('clinique', 'SecurePass2024!')
    expect(await screen.findByRole('button', { name: 'Entrer dans Clinique Est' })).toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: S.ecosystem.invitationsTitle })).not.toBeInTheDocument()
  })

  it('declines a workplace at once, and asks before leaving a confirmed one', async () => {
    const clinic = { siteId: 'clinique', siteName: 'Clinique Est', role: 'Physician' }
    const client = makeClient({}, { ...home, invitations: [clinic] })
    render(
      <ConfirmProvider>
        <AccountScreen client={client} onClose={() => {}} />
      </ConfirmProvider>,
    )
    await signIn()

    press('Refuser la demande de Clinique Est')
    await vi.waitFor(() => expect(client.leaveWorkplace).toHaveBeenCalledWith('clinique'))

    await vi.waitFor(() =>
      expect(screen.getByRole('button', { name: 'Ne plus travailler à Centre Sud' })).toBeEnabled(),
    )
    press('Ne plus travailler à Centre Sud')
    const dialog = await screen.findByRole('dialog')
    expect(client.leaveWorkplace).toHaveBeenCalledTimes(1)
    fireEvent.click(within(dialog).getByRole('button', { name: S.ecosystem.leaveSite }))
    await vi.waitFor(() => expect(client.leaveWorkplace).toHaveBeenLastCalledWith('centre'))
  })

  it('shows a clinician’s request and opens only the ticked establishments', async () => {
    const asked: EcosystemHome = {
      ...home,
      records: [
        { siteId: 'cabinet', siteName: 'Cabinet Nord' },
        { siteId: 'centre', siteName: 'Centre Sud' },
      ],
      accessRequests: [
        {
          id: 'r1',
          requesterLogin: 'moussa',
          requesterName: 'Dr Moussa',
          workplaceSiteId: 'centre',
          workplaceSiteName: 'Centre Sud',
          requestedAt: '2026-10-04T10:00:00.000Z',
          reason: 'Second avis pour la fièvre',
        },
      ],
    }
    const client = makeClient({}, asked)
    render(<AccountScreen client={client} onClose={() => {}} />)
    await signIn()
    const section = screen.getByRole('region', { name: S.ecosystem.requestsTitle })
    expect(within(section).getByText(/Dr Moussa \(Centre Sud\)/)).toBeInTheDocument()
    expect(within(section).getByText(/Motif : Second avis pour la fièvre/)).toBeInTheDocument()
    // Requester's workplace must not be offered as a grant source.
    expect(within(section).queryByLabelText('Centre Sud')).not.toBeInTheDocument()
    const approve = within(section).getByRole('button', { name: 'Ouvrir les établissements cochés' })
    expect(approve).toBeDisabled()
    fireEvent.click(within(section).getByLabelText('Cabinet Nord'))
    expect(approve).toBeEnabled()
    fireEvent.pointerDown(approve)
    fireEvent.pointerUp(approve)
    fireEvent.click(approve)
    await vi.waitFor(() =>
      expect(client.answerAccessRequest).toHaveBeenCalledWith('r1', {
        sourceSiteIds: ['cabinet'],
        duration: 'until_revoked',
      }),
    )
  })

  it('approves a request with a timed grant when the patient picks a duration', async () => {
    const asked: EcosystemHome = {
      ...home,
      records: [
        { siteId: 'cabinet', siteName: 'Cabinet Nord' },
        { siteId: 'centre', siteName: 'Centre Sud' },
      ],
      accessRequests: [
        {
          id: 'r1b',
          requesterLogin: 'moussa',
          requesterName: 'Dr Moussa',
          workplaceSiteId: 'centre',
          workplaceSiteName: 'Centre Sud',
          requestedAt: '2026-10-04T10:00:00.000Z',
        },
      ],
    }
    const client = makeClient({}, asked)
    render(<AccountScreen client={client} onClose={() => {}} />)
    await signIn()
    const section = screen.getByRole('region', { name: S.ecosystem.requestsTitle })
    fireEvent.click(within(section).getByLabelText('Cabinet Nord'))
    fireEvent.change(within(section).getByLabelText('Durée de l’accès'), {
      target: { value: '7d' },
    })
    const approve = within(section).getByRole('button', { name: 'Ouvrir les établissements cochés' })
    fireEvent.pointerDown(approve)
    fireEvent.pointerUp(approve)
    fireEvent.click(approve)
    await vi.waitFor(() =>
      expect(client.answerAccessRequest).toHaveBeenCalledWith('r1b', {
        sourceSiteIds: ['cabinet'],
        duration: '7d',
      }),
    )
  })

  it('declines a request with an empty list', async () => {
    const asked: EcosystemHome = {
      ...home,
      accessRequests: [
        {
          id: 'r2',
          requesterLogin: 'moussa',
          requesterName: 'Dr Moussa',
          workplaceSiteId: 'cabinet',
          workplaceSiteName: 'Cabinet Nord',
          requestedAt: '2026-10-04T10:00:00.000Z',
        },
      ],
    }
    const client = makeClient({}, asked)
    render(<AccountScreen client={client} onClose={() => {}} />)
    await signIn()
    expect(
      screen.getByText('Votre dossier ne contient aucun autre établissement à ouvrir.'),
    ).toBeInTheDocument()
    press('Refuser')
    await vi.waitFor(() =>
      expect(client.answerAccessRequest).toHaveBeenCalledWith('r2', { sourceSiteIds: [] }),
    )
  })
})

describe('AccountScreen — requests about the record and the account', () => {
  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
  })

  /** A patient who works nowhere: no membership, one record. */
  const patientOnly: EcosystemHome = { ...home, memberships: [] }

  it('speaks to a patient as a person: no workplace, a way to book, the account’s own privacy text', async () => {
    const newcomer: EcosystemHome = { ...home, memberships: [], records: [] }
    const client = makeClient({ appointments: vi.fn(async () => []) }, newcomer)
    render(<AccountScreen client={client} onClose={() => {}} />)
    expect(screen.getByText(S.ecosystem.intro)).toBeInTheDocument()
    await signIn()
    await screen.findByText(S.ecosystem.noAppointments)
    expect(screen.getByRole('link', { name: S.ecosystem.findFacility })).toHaveAttribute(
      'href',
      '/annuaire',
    )
    expect(screen.getByText(S.privacy.accountBody)).toBeInTheDocument()
    expect(await screen.findByRole('button', { name: S.ecosystem.mfa.enable })).toBeInTheDocument()
    const text = document.body.textContent ?? ''
    expect(text).not.toMatch(
      /travailler|travaillez|Ce poste|Cet établissement enregistre|sur Mon compte/,
    )
  })

  it('shows a person an establishment employs where they work, and lets them enter it', async () => {
    render(<AccountScreen client={makeClient()} onClose={() => {}} />)
    await signIn()
    const work = screen.getByRole('heading', { name: S.ecosystem.organizations }).closest('section')
    if (!work) throw new Error('no workplace section')
    expect(within(work).getByText(S.ecosystem.orgHint)).toBeInTheDocument()
    expect(within(work).getByText('Centre Sud')).toBeInTheDocument()
    expect(within(work).getByRole('button', { name: 'Entrer dans Centre Sud' })).toBeInTheDocument()
  })

  it('offers a copy and an erasure per establishment holding the record, even with no workplace', async () => {
    const client = makeClient({}, patientOnly)
    render(<AccountScreen client={client} onClose={() => {}} />)
    await signIn()
    const section = screen.getByRole('region', { name: 'Mon dossier dans les établissements' })
    expect(within(section).getByText('Cabinet Nord')).toBeInTheDocument()
    expect(
      within(section).getByRole('button', { name: 'Demander une copie du dossier à Cabinet Nord' }),
    ).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Supprimer mon compte' })).toBeInTheDocument()
  })

  it('files a copy with the establishment that holds the record — never a workplace', async () => {
    const client = makeClient()
    render(<AccountScreen client={client} onClose={() => {}} />)
    await signIn()
    press('Demander une copie du dossier à Cabinet Nord')
    await vi.waitFor(() =>
      expect(client.request).toHaveBeenCalledWith({ kind: 'access', siteId: 'cabinet' }),
    )
    expect(
      await screen.findByText(
        'Demande enregistrée. L’établissement la traitera après avoir vérifié votre identité.',
      ),
    ).toBeInTheDocument()
    expect(client.requests).toHaveBeenCalledTimes(2)
  })

  it('asks before filing an erasure, and sends nothing when the person cancels', async () => {
    const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(false)
    const client = makeClient()
    render(<AccountScreen client={client} onClose={() => {}} />)
    await signIn()
    press('Demander l’effacement du dossier à Cabinet Nord')
    await vi.waitFor(() => expect(confirmSpy).toHaveBeenCalledTimes(1))
    expect(String(confirmSpy.mock.calls[0]?.[0])).toContain('Cabinet Nord')
    expect(client.request).not.toHaveBeenCalled()

    confirmSpy.mockReturnValue(true)
    press('Demander l’effacement du dossier à Cabinet Nord')
    await vi.waitFor(() =>
      expect(client.request).toHaveBeenCalledWith({ kind: 'erasure', siteId: 'cabinet' }),
    )
  })

  it('says in words why a request was refused, and that one is already open', async () => {
    const client = makeClient({
      request: vi
        .fn()
        .mockRejectedValueOnce(new EcosystemRequestError('ecosystem.not_linked'))
        .mockResolvedValueOnce({
          created: false,
          request: {
            requestId: 'q1',
            siteId: 'cabinet',
            siteName: 'Cabinet Nord',
            kind: 'access',
            status: 'received',
            createdAt: '2026-10-05T09:00:00.000Z',
            closedAt: null,
          },
        }),
    })
    render(<AccountScreen client={client} onClose={() => {}} />)
    await signIn()
    press('Demander une copie du dossier à Cabinet Nord')
    expect(
      await screen.findByText(
        'Cet établissement n’a pas rattaché votre dossier à ce compte. Demandez-lui de le faire.',
      ),
    ).toBeInTheDocument()
    press('Demander une copie du dossier à Cabinet Nord')
    expect(
      await screen.findByText(
        'Vous avez déjà une demande de ce type en cours auprès de cet établissement.',
      ),
    ).toBeInTheDocument()
  })

  it('lists the person’s requests with their establishment and a translated status', async () => {
    const client = makeClient({
      requests: vi.fn(async (): Promise<PersonSubjectRequest[]> => [
        {
          requestId: 'q1',
          siteId: 'cabinet',
          siteName: 'Cabinet Nord',
          kind: 'erasure',
          status: 'fulfilled',
          createdAt: '2026-10-01T09:00:00.000Z',
          closedAt: '2026-10-02T09:00:00.000Z',
        },
        {
          requestId: 'q2',
          siteId: 'cabinet',
          siteName: 'Cabinet Nord',
          kind: 'access',
          status: 'refused',
          createdAt: '2026-09-20T09:00:00.000Z',
          closedAt: '2026-09-21T09:00:00.000Z',
        },
      ]),
    })
    render(<AccountScreen client={client} onClose={() => {}} />)
    await signIn()
    expect(await screen.findByText(/^Demande d’effacement — Cabinet Nord, le /)).toBeInTheDocument()
    expect(screen.getByText('Honorée')).toBeInTheDocument()
    expect(screen.getByText(/^Demande de copie du dossier — Cabinet Nord, le /)).toBeInTheDocument()
    expect(screen.getByText('Refusée')).toBeInTheDocument()
    // Wire enums must not leak onto the screen.
    expect(screen.queryByText(/fulfilled|refused|erasure|account_deletion/)).not.toBeInTheDocument()
  })

  it('deletes the account only after a confirmation with the password', async () => {
    const client = makeClient()
    render(<AccountScreen client={client} onClose={() => {}} />)
    await signIn()
    press('Supprimer mon compte')
    expect(screen.getByText('Supprimer définitivement votre compte ?')).toBeInTheDocument()
    expect(screen.getByText(/Vos dossiers restent dans les établissements/)).toBeInTheDocument()
    const confirmButton = screen.getByRole('button', { name: 'Supprimer définitivement mon compte' })
    expect(confirmButton).toBeDisabled()
    expect(client.deleteAccount).not.toHaveBeenCalled()

    answerWithPassword(confirmButton)
    await vi.waitFor(() => expect(client.deleteAccount).toHaveBeenCalledWith('SecurePass2024!'))
    expect(await screen.findByText('Votre compte a été supprimé.')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Se déconnecter' })).not.toBeInTheDocument()
  })

  it('keeps the account and says why when the password is wrong', async () => {
    const client = makeClient({
      deleteAccount: vi.fn(async () => {
        throw new EcosystemRequestError('auth.invalid_credentials')
      }),
    })
    render(<AccountScreen client={client} onClose={() => {}} />)
    await signIn()
    press('Supprimer mon compte')
    const form = screen
      .getByRole('button', { name: 'Supprimer définitivement mon compte' })
      .closest('form')
    if (!form) throw new Error('the confirmation is not a form')
    fireEvent.change(within(form).getByLabelText(/^Mot de passe/), {
      target: { value: 'wrong-password-1' },
    })
    fireEvent.submit(form)
    expect(await within(form).findByRole('alert')).toHaveTextContent('Mot de passe incorrect.')
    expect(screen.getByRole('button', { name: 'Se déconnecter' })).toBeInTheDocument()
  })
})
