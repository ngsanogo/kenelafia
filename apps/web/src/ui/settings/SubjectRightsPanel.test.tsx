// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import type { SubjectRequest, SubjectRequestFulfilment } from '@kenelafia/api-contract'
import type { Patient, User } from '@kenelafia/domain/entities'
import type { AppRuntime } from '@/app/runtime'
import type { Session } from '@/auth/session'
import {
  FacilityHttpError,
  fulfillSubjectRequest,
  listSubjectRequests,
  openSubjectRequest,
  refuseSubjectRequest,
} from '@/api/facility'
import { findRecordByNumber } from './subjectRecordLookup'
import { SubjectRightsPanel } from './SubjectRightsPanel'
import { foundPatients } from '@/test/foundPatients'

vi.mock('@/sync/config', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/sync/config')>()),
  loadSyncToken: () => 'device-token',
}))

vi.mock('@/api/facility', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/api/facility')>()),
  listSubjectRequests: vi.fn(),
  openSubjectRequest: vi.fn(),
  fulfillSubjectRequest: vi.fn(),
  refuseSubjectRequest: vi.fn(),
}))

vi.mock('./subjectRecordLookup', () => ({ findRecordByNumber: vi.fn() }))

const PATIENT_ID = '6f1c2b8e-3d4a-4f5b-9c6d-7e8f9a0b1c2d'

function session(role: User['role']): Session {
  const user = { id: 'u-admin', role, name: 'Admin' } as unknown as User
  return { user, ctx: { siteId: 'site-a', deviceId: 'dev', userId: user.id, role } }
}

const KONATE = { id: PATIENT_ID, readableId: 'CSK-000042', family: 'Konaté', given: ['Awa'] } as Patient

const rt = {
  patientIndex: {
    search: (query: string) => foundPatients(...(query.toLowerCase().includes('kona') ? [KONATE] : [])),
  },
  repos: {
    patients: { getIncludingDeleted: async (id: string) => (id === PATIENT_ID ? KONATE : undefined) },
  },
} as unknown as AppRuntime

function request(overrides: Partial<SubjectRequest> = {}): SubjectRequest {
  return {
    requestId: 'b1f0c6a2-1111-4aaa-8bbb-000000000001',
    siteId: 'site-a',
    kind: 'erasure',
    status: 'received',
    patientId: PATIENT_ID,
    recordNumber: 'CSK-000042',
    requestedBy: 'staff',
    requestedByName: 'Awa Traoré',
    createdAt: '2026-10-01T09:00:00.000Z',
    closedAt: null,
    closedByName: null,
    lastAttemptAt: null,
    lastAttemptComplete: null,
    ...overrides,
  }
}

function press(name: string | RegExp, scope: HTMLElement = document.body): void {
  const button = within(scope).getByRole('button', { name })
  fireEvent.pointerDown(button)
  fireEvent.pointerUp(button)
  fireEvent.click(button)
}

beforeEach(() => {
  vi.mocked(listSubjectRequests).mockResolvedValue({ requests: [] })
  vi.mocked(findRecordByNumber).mockResolvedValue(null)
})

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
  vi.restoreAllMocks()
})

describe('SubjectRightsPanel — the one door to a copy or an erasure', () => {
  it('is not shown to a role without patient:delete', () => {
    const { container } = render(
      <SubjectRightsPanel rt={rt} siteId="site-a" session={session('MedicalSecretary')} />,
    )
    expect(container).toBeEmptyDOMElement()
    expect(listSubjectRequests).not.toHaveBeenCalled()
  })

  it('lists requests in words: kind, status, record number, who filed it and when', async () => {
    vi.mocked(listSubjectRequests).mockResolvedValue({
      requests: [
        request({ lastAttemptAt: '2026-10-02T09:00:00.000Z', lastAttemptComplete: false }),
        request({
          requestId: 'b1f0c6a2-1111-4aaa-8bbb-000000000002',
          kind: 'access',
          status: 'fulfilled',
          requestedBy: 'patient',
          requestedByName: null,
          closedAt: '2026-10-03T09:00:00.000Z',
          closedByName: 'Awa Traoré',
        }),
        request({
          requestId: 'b1f0c6a2-1111-4aaa-8bbb-000000000003',
          kind: 'account_deletion',
          status: 'refused',
          patientId: null,
          recordNumber: null,
          requestedBy: 'patient',
          requestedByName: null,
          closedAt: '2026-10-03T09:00:00.000Z',
          closedByName: null,
        }),
      ],
    })
    render(<SubjectRightsPanel rt={rt} siteId="site-a" session={session('ItAdmin')} />)
    const items = await screen.findAllByRole('listitem')
    expect(items).toHaveLength(3)

    expect(within(items[0]).getByText('Demande d’effacement')).toBeInTheDocument()
    expect(within(items[0]).getByText('Reçue')).toBeInTheDocument()
    expect(within(items[0]).getByText('Dossier CSK-000042 : Konaté Awa')).toBeInTheDocument()
    expect(within(items[0]).getByText(/^Enregistrée par Awa Traoré, le /)).toBeInTheDocument()
    expect(within(items[0]).getByText(/^Dernière tentative le .*: incomplète/)).toBeInTheDocument()
    expect(within(items[0]).getByRole('button', { name: 'Honorer' })).toBeInTheDocument()

    expect(within(items[1]).getByText('Demande de copie du dossier')).toBeInTheDocument()
    expect(within(items[1]).getByText('Honorée')).toBeInTheDocument()
    expect(
      within(items[1]).getByText(/^Déposée par la personne depuis Mon compte, le /),
    ).toBeInTheDocument()
    expect(within(items[1]).getByText(/^Honorée le .* par Awa Traoré$/)).toBeInTheDocument()
    expect(within(items[1]).queryByRole('button')).not.toBeInTheDocument()

    expect(within(items[2]).getByText('Suppression du compte')).toBeInTheDocument()
    expect(within(items[2]).getByText('Refusée')).toBeInTheDocument()

    // No wire enum values or ids on screen.
    const text = document.body.textContent ?? ''
    expect(text).not.toMatch(/received|fulfilled|refused|account_deletion|erasure ·/)
    expect(text).not.toContain(PATIENT_ID)
    expect(text).not.toContain('b1f0c6a2')
  })

  it('picks the patient by record number, shows whose record it is, and registers the request', async () => {
    vi.mocked(findRecordByNumber).mockImplementation(async (_rt, typed) =>
      typed.trim().toUpperCase() === 'CSK-000042'
        ? { patientId: PATIENT_ID, recordNumber: 'CSK-000042', name: 'KONATÉ Awa' }
        : null,
    )
    vi.mocked(openSubjectRequest).mockResolvedValue({ created: true, request: request() })
    render(<SubjectRightsPanel rt={rt} siteId="site-a" session={session('ItAdmin')} />)

    const field = screen.getByRole('textbox', { name: 'Rechercher le patient' })
    const submit = screen.getByRole('button', { name: 'Enregistrer la demande' })
    expect(submit).toBeDisabled()

    fireEvent.change(field, { target: { value: 'CSK-999' } })
    expect(await screen.findByText('Aucun dossier ne correspond.')).toBeInTheDocument()
    expect(submit).toBeDisabled()

    fireEvent.change(field, { target: { value: 'csk-000042' } })
    expect(await screen.findByText('Dossier CSK-000042 : KONATÉ Awa')).toBeInTheDocument()
    fireEvent.change(screen.getByRole('combobox', { name: 'Type de demande' }), {
      target: { value: 'erasure' },
    })
    await vi.waitFor(() => expect(submit).toBeEnabled())
    press('Enregistrer la demande')
    await vi.waitFor(() =>
      expect(openSubjectRequest).toHaveBeenCalledWith('site-a', {
        kind: 'erasure',
        patientId: PATIENT_ID,
      }),
    )
    expect(await screen.findByText(/^Demande enregistrée\./)).toBeInTheDocument()
    // Staff cannot open an account-deletion request.
    expect(screen.queryByRole('option', { name: 'Suppression du compte' })).not.toBeInTheDocument()
  })

  it('finds the record by name, and picking it fills in its number', async () => {
    vi.mocked(findRecordByNumber).mockImplementation(async (_rt, typed) =>
      typed.trim().toUpperCase() === 'CSK-000042'
        ? { patientId: PATIENT_ID, recordNumber: 'CSK-000042', name: 'KONATÉ Awa' }
        : null,
    )
    vi.mocked(openSubjectRequest).mockResolvedValue({ created: true, request: request() })
    render(<SubjectRightsPanel rt={rt} siteId="site-a" session={session('ItAdmin')} />)
    const field = screen.getByRole('textbox', { name: 'Rechercher le patient' })
    fireEvent.change(field, { target: { value: 'kona' } })
    const results = await screen.findByRole('list', { name: 'Rechercher le patient' })
    expect(screen.queryByText('Aucun dossier ne correspond.')).not.toBeInTheDocument()
    press(/CSK-000042/, results)
    expect(field).toHaveValue('CSK-000042')
    expect(await screen.findByText('Dossier CSK-000042 : KONATÉ Awa')).toBeInTheDocument()
    const submit = screen.getByRole('button', { name: 'Enregistrer la demande' })
    await vi.waitFor(() => expect(submit).toBeEnabled())
    press('Enregistrer la demande')
    await vi.waitFor(() =>
      expect(openSubjectRequest).toHaveBeenCalledWith('site-a', {
        kind: 'access',
        patientId: PATIENT_ID,
      }),
    )
  })

  it('says when the same request is already open', async () => {
    vi.mocked(findRecordByNumber).mockResolvedValue({
      patientId: PATIENT_ID,
      recordNumber: 'CSK-000042',
      name: '',
    })
    vi.mocked(openSubjectRequest).mockResolvedValue({ created: false, request: request() })
    render(<SubjectRightsPanel rt={rt} siteId="site-a" session={session('ItAdmin')} />)
    fireEvent.change(screen.getByRole('textbox', { name: 'Rechercher le patient' }), {
      target: { value: 'CSK-000042' },
    })
    expect(await screen.findByText('Dossier CSK-000042')).toBeInTheDocument()
    press('Enregistrer la demande')
    expect(
      await screen.findByText('Une demande de ce type est déjà ouverte pour ce dossier.'),
    ).toBeInTheDocument()
  })

  it('asks before erasing, does nothing on cancel, and shows an incomplete erasure as an error', async () => {
    vi.mocked(listSubjectRequests).mockResolvedValue({ requests: [request()] })
    const incomplete: SubjectRequestFulfilment = {
      complete: false,
      request: request({ lastAttemptAt: '2026-10-05T09:00:00.000Z', lastAttemptComplete: false }),
      erasure: {
        erasedRecordIds: [PATIENT_ID],
        purgedEntities: 7,
        attachmentObjectsPurged: 0,
        unreadableRows: 0,
        attachmentObjectsFailed: 0,
        attachmentObjectsUnreachable: 2,
      },
    }
    vi.mocked(fulfillSubjectRequest).mockResolvedValue(incomplete)
    const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(false)
    render(<SubjectRightsPanel rt={rt} siteId="site-a" session={session('ItAdmin')} />)
    const item = (await screen.findAllByRole('listitem'))[0]

    press('Honorer', item)
    await vi.waitFor(() => expect(confirmSpy).toHaveBeenCalledTimes(1))
    expect(String(confirmSpy.mock.calls[0]?.[0])).toMatch(
      /^Effacer définitivement le dossier CSK-000042/,
    )
    expect(fulfillSubjectRequest).not.toHaveBeenCalled()

    confirmSpy.mockReturnValue(true)
    press('Honorer', item)
    await vi.waitFor(() =>
      expect(fulfillSubjectRequest).toHaveBeenCalledWith('site-a', request().requestId),
    )
    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent(/^Effacement INCOMPLET : 7 élément\(s\) effacé\(s\)/)
    expect(alert).toHaveTextContent('2 injoignable(s)')
    expect(alert).toHaveTextContent('La demande reste ouverte')
  })

  it('hands the copy over as a file named after the record number', async () => {
    vi.mocked(listSubjectRequests).mockResolvedValue({ requests: [request({ kind: 'access' })] })
    vi.mocked(fulfillSubjectRequest).mockResolvedValue({
      complete: true,
      request: request({ kind: 'access', status: 'fulfilled' }),
      access: {
        requestId: request().requestId,
        patientId: PATIENT_ID,
        recordIds: [PATIENT_ID],
        exportedAt: '2026-10-05T09:00:00.000Z',
        unreadableRows: 0,
        entities: [],
      },
    })
    vi.spyOn(window, 'confirm').mockReturnValue(true)
    const createObjectURL = vi.fn(() => 'blob:copy')
    const revokeObjectURL = vi.fn()
    Object.assign(URL, { createObjectURL, revokeObjectURL })
    const downloads: string[] = []
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (
      this: HTMLAnchorElement,
    ) {
      downloads.push(this.download)
    })
    render(<SubjectRightsPanel rt={rt} siteId="site-a" session={session('ItAdmin')} />)
    press('Honorer', (await screen.findAllByRole('listitem'))[0])
    expect(
      await screen.findByText(
        /^Copie du dossier téléchargée sous le nom copie-dossier-CSK-000042\.json/,
      ),
    ).toBeInTheDocument()
    expect(downloads).toEqual(['copie-dossier-CSK-000042.json'])
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:copy')
  })

  it('confirms a refusal and names a failure in words', async () => {
    vi.mocked(listSubjectRequests).mockResolvedValue({ requests: [request()] })
    vi.mocked(refuseSubjectRequest).mockRejectedValue(
      new FacilityHttpError(409, 'subject.request_not_open'),
    )
    vi.spyOn(window, 'confirm').mockReturnValue(true)
    render(<SubjectRightsPanel rt={rt} siteId="site-a" session={session('ItAdmin')} />)
    press('Refuser', (await screen.findAllByRole('listitem'))[0])
    await vi.waitFor(() => expect(refuseSubjectRequest).toHaveBeenCalled())
    expect(await screen.findByRole('alert')).toHaveTextContent('Cette demande a déjà été traitée.')
  })

  it('shows a list that failed to load as a failure, with a retry', async () => {
    vi.mocked(listSubjectRequests)
      .mockRejectedValueOnce(new FacilityHttpError(503, 'request_failed'))
      .mockResolvedValueOnce({ requests: [] })
    render(<SubjectRightsPanel rt={rt} siteId="site-a" session={session('ItAdmin')} />)
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Les demandes n’ont pas pu être chargées.',
    )
    expect(screen.queryByText('Aucune demande.')).not.toBeInTheDocument()
    press('Réessayer')
    expect(await screen.findByText('Aucune demande.')).toBeInTheDocument()
  })
})
