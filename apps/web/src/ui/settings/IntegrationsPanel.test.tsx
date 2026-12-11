// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import type { FacilityApiKeySummary, FacilityWebhookSummary, ProblemCode } from '@kenelafia/api-contract'
import { fmt, S } from '@/i18n'
import type { Session } from '@/auth/session'
import { FacilityHttpError } from '@/api/facility'
import { IntegrationsPanel, integrationErrorMessage } from './IntegrationsPanel'

const api = {
  listIntegrationKeys: vi.fn(),
  listIntegrationWebhooks: vi.fn(),
  createIntegrationKey: vi.fn(),
  revokeIntegrationKey: vi.fn(),
  createIntegrationWebhook: vi.fn(),
  deleteIntegrationWebhook: vi.fn(),
  enableIntegrationWebhook: vi.fn(),
}

vi.mock('@/api/facility', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/api/facility')>()),
  get listIntegrationKeys() {
    return api.listIntegrationKeys
  },
  get listIntegrationWebhooks() {
    return api.listIntegrationWebhooks
  },
  get createIntegrationKey() {
    return api.createIntegrationKey
  },
  get revokeIntegrationKey() {
    return api.revokeIntegrationKey
  },
  get createIntegrationWebhook() {
    return api.createIntegrationWebhook
  },
  get deleteIntegrationWebhook() {
    return api.deleteIntegrationWebhook
  },
  get enableIntegrationWebhook() {
    return api.enableIntegrationWebhook
  },
}))

let syncToken: string | null = 'device-token'
vi.mock('@/sync/config', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/sync/config')>()),
  loadSyncToken: () => syncToken,
}))

function session(role: 'Physician' | 'ItAdmin'): Session {
  return {
    user: { role },
    permissionOverrides: null,
    ctx: { siteId: 's1', deviceId: 'd', userId: 'u', role, permissionOverrides: null },
  } as unknown as Session
}

const KEY: FacilityApiKeySummary = {
  keyId: 'k1',
  name: 'Tableau de bord',
  tokenPrefix: 'klf_abcdefgh',
  createdAt: '2026-10-01T08:00:00.000Z',
  lastUsedAt: null,
  revokedAt: null,
}

const HOOK: FacilityWebhookSummary = {
  webhookId: 'w1',
  url: 'https://hooks.example.org/kenelafia',
  events: ['booking.created', 'subject.erased'],
  enabled: true,
  disabledAt: null,
  createdAt: '2026-10-01T08:00:00.000Z',
  delivery: {
    lastAttemptAt: '2026-10-04T09:00:00.000Z',
    lastSuccessAt: null,
    lastStatus: 503,
    lastError: 'http_status',
    consecutiveFailures: 2,
  },
}

function httpError(status: number, code: string): FacilityHttpError {
  return new FacilityHttpError(status, code)
}

async function settle(): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0))
  })
}

async function renderPanel(role: 'Physician' | 'ItAdmin' = 'ItAdmin') {
  render(<IntegrationsPanel siteId="s1" session={session(role)} />)
  await settle()
}

beforeEach(() => {
  syncToken = 'device-token'
  for (const fn of Object.values(api)) fn.mockReset()
  api.listIntegrationKeys.mockResolvedValue({ keys: [KEY] })
  api.listIntegrationWebhooks.mockResolvedValue({ webhooks: [HOOK] })
})

afterEach(() => {
  vi.restoreAllMocks()
  cleanup()
})

describe('IntegrationsPanel', () => {
  it('renders nothing for a role without settings:write', async () => {
    const { container } = render(<IntegrationsPanel siteId="s1" session={session('Physician')} />)
    await settle()
    expect(container.innerHTML).toBe('')
    expect(api.listIntegrationKeys).not.toHaveBeenCalled()
  })

  it('says the workstation is not linked to the server, instead of a blank panel', async () => {
    syncToken = null
    await renderPanel()
    expect(screen.getByText(S.integrations.errors.notEnrolled)).toBeTruthy()
    expect(api.listIntegrationKeys).not.toHaveBeenCalled()
  })

  it('prefills no jargon: the key name and the webhook address start empty', async () => {
    await renderPanel()
    expect(screen.getByLabelText(S.integrations.keyName)).toHaveProperty('value', '')
    expect(screen.getByLabelText(S.integrations.webhookUrl)).toHaveProperty('value', '')
    expect(screen.queryByDisplayValue('ELT')).toBeNull()
    expect(screen.getByRole('button', { name: S.integrations.createKey })).toHaveProperty(
      'disabled',
      true,
    )
  })

  it('shows what each webhook receives and how its deliveries are going', async () => {
    await renderPanel()
    const receives = fmt(S.integrations.webhookReceives, {
      events: `${S.integrations.eventKinds['booking.created']}, ${S.integrations.eventKinds['subject.erased']}`,
    })
    expect(screen.getByText(receives)).toBeTruthy()
    expect(screen.getByText(S.integrations.webhookActive)).toBeTruthy()
    expect(screen.getByText(fmt(S.integrations.webhookFailures, { n: 2 }))).toBeTruthy()
    expect(
      screen.getByText((text) =>
        text.includes(fmt(S.integrations.deliveryErrors.http_status, { status: 503 })),
      ),
    ).toBeTruthy()
    expect(screen.getByText(S.integrations.keyNeverUsed, { exact: false })).toBeTruthy()
  })

  it('shows a webhook the server switched off, and switches it back on', async () => {
    api.listIntegrationWebhooks.mockResolvedValue({
      webhooks: [{ ...HOOK, enabled: false, disabledAt: '2026-10-04T10:00:00.000Z' }],
    })
    api.enableIntegrationWebhook.mockResolvedValue(undefined)
    await renderPanel()
    expect(screen.queryByText(S.integrations.webhookActive)).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: S.integrations.enableWebhook }))
    await settle()
    expect(api.enableIntegrationWebhook).toHaveBeenCalledWith('s1', 'w1')
  })

  it('lets the administrator choose the events of a new webhook', async () => {
    api.createIntegrationWebhook.mockResolvedValue({ ...HOOK, secret: 'whsec_once' })
    await renderPanel()
    fireEvent.change(screen.getByLabelText(S.integrations.webhookUrl), {
      target: { value: 'https://hooks.example.org/new' },
    })
    fireEvent.click(screen.getByLabelText(S.integrations.eventKinds['subject_request.opened']))
    fireEvent.click(screen.getByLabelText(S.integrations.eventKinds['subject.erased']))
    fireEvent.click(screen.getByRole('button', { name: S.integrations.createWebhook }))
    await settle()
    expect(api.createIntegrationWebhook).toHaveBeenCalledWith('s1', {
      url: 'https://hooks.example.org/new',
      events: ['booking.created', 'subject.erased'],
    })
  })

  it('shows a new secret once, warns it will not come back, and copies it', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined)
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })
    api.createIntegrationKey.mockResolvedValue({ ...KEY, keyId: 'k2', token: 'klf_secret-value' })
    await renderPanel()
    fireEvent.change(screen.getByLabelText(S.integrations.keyName), { target: { value: 'Entrepôt' } })
    fireEvent.click(screen.getByRole('button', { name: S.integrations.createKey }))
    await settle()

    expect(api.createIntegrationKey).toHaveBeenCalledWith('s1', 'Entrepôt')
    expect(screen.getByText('klf_secret-value')).toBeTruthy()
    expect(screen.getByText(S.integrations.secretWarning)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: S.integrations.copy }))
    await settle()
    expect(writeText).toHaveBeenCalledWith('klf_secret-value')
    expect(screen.getByRole('button', { name: S.integrations.copied })).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: S.integrations.dismissSecret }))
    expect(screen.queryByText('klf_secret-value')).toBeNull()
  })

  it('says so when the copy itself fails', async () => {
    Object.defineProperty(navigator, 'clipboard', { value: undefined, configurable: true })
    api.createIntegrationKey.mockResolvedValue({ ...KEY, keyId: 'k2', token: 'klf_other' })
    await renderPanel()
    fireEvent.change(screen.getByLabelText(S.integrations.keyName), { target: { value: 'Outil' } })
    fireEvent.click(screen.getByRole('button', { name: S.integrations.createKey }))
    await settle()
    fireEvent.click(screen.getByRole('button', { name: S.integrations.copy }))
    await settle()
    expect(screen.getByText(S.integrations.copyFailed)).toBeTruthy()
  })

  it('names a revoked key and offers no second revocation', async () => {
    api.listIntegrationKeys.mockResolvedValue({
      keys: [{ ...KEY, revokedAt: '2026-10-02T08:00:00.000Z' }],
    })
    await renderPanel()
    expect(screen.getByText(S.integrations.keyRevoked)).toBeTruthy()
    expect(screen.queryByRole('button', { name: S.integrations.revokeKey })).toBeNull()
  })

  it('reports a failed revocation instead of leaving an unhandled rejection', async () => {
    api.revokeIntegrationKey.mockRejectedValue(httpError(404, 'integrations.key_not_found'))
    const unhandled = vi.fn()
    window.addEventListener('unhandledrejection', unhandled)
    try {
      await renderPanel()
      const ask = vi.spyOn(window, 'confirm').mockReturnValueOnce(false).mockReturnValueOnce(true)
      fireEvent.click(screen.getByRole('button', { name: S.integrations.revokeKey }))
      await settle()
      expect(api.revokeIntegrationKey).not.toHaveBeenCalled()
      fireEvent.click(screen.getByRole('button', { name: S.integrations.revokeKey }))
      await settle()
      expect(ask).toHaveBeenCalledTimes(2)
      expect(screen.getByText(S.integrations.errors.keyNotFound)).toBeTruthy()
      expect(unhandled).not.toHaveBeenCalled()
      expect(api.listIntegrationKeys).toHaveBeenCalledTimes(2)
    } finally {
      window.removeEventListener('unhandledrejection', unhandled)
    }
  })

  it('reports a failed deletion with the right sentence', async () => {
    api.deleteIntegrationWebhook.mockRejectedValue(httpError(404, 'integrations.webhook_not_found'))
    await renderPanel()
    const ask = vi.spyOn(window, 'confirm').mockReturnValue(true)
    fireEvent.click(screen.getByRole('button', { name: S.integrations.deleteWebhook }))
    await settle()
    expect(ask).toHaveBeenCalled()
    expect(screen.getByText(S.integrations.errors.webhookNotFound)).toBeTruthy()
  })

  it('explains a refused webhook address', async () => {
    api.createIntegrationWebhook.mockRejectedValue(httpError(422, 'integrations.webhook_url_refused'))
    await renderPanel()
    fireEvent.change(screen.getByLabelText(S.integrations.webhookUrl), {
      target: { value: 'https://10.0.0.5/hook' },
    })
    fireEvent.click(screen.getByRole('button', { name: S.integrations.createWebhook }))
    await settle()
    expect(screen.getByText(S.integrations.errors.urlRefused)).toBeTruthy()
  })

  it('tells an expired session apart from an unreachable server', async () => {
    api.listIntegrationKeys.mockRejectedValue(httpError(401, 'auth.person_session_invalid'))
    await renderPanel()
    expect(screen.getByText(S.integrations.errors.sessionExpired)).toBeTruthy()
    expect(screen.queryByText(S.integrations.errors.offline)).toBeNull()

    cleanup()
    api.listIntegrationKeys.mockRejectedValue(new TypeError('Failed to fetch'))
    await renderPanel()
    expect(screen.getByText(S.integrations.errors.offline)).toBeTruthy()
  })
})

describe('integrationErrorMessage', () => {
  it('has a sentence for every integrations problem code', () => {
    const codes: ProblemCode[] = [
      'integrations.unknown_key',
      'integrations.key_not_found',
      'integrations.webhook_not_found',
      'integrations.webhook_url_refused',
      'integrations.webhook_url_unresolved',
      'integrations.webhook_limit_reached',
    ]
    const generic = S.integrations.errors.generic
    for (const code of codes) {
      expect(integrationErrorMessage(httpError(400, code)), code).not.toBe(generic)
    }
  })

  it('maps transport, session, rights and throttling to distinct sentences', () => {
    expect(integrationErrorMessage(new TypeError('Failed to fetch'))).toBe(S.integrations.errors.offline)
    expect(integrationErrorMessage(httpError(0, 'request_failed'))).toBe(
      S.integrations.errors.notEnrolled,
    )
    expect(integrationErrorMessage(httpError(401, 'auth.person_session_required'))).toBe(
      S.integrations.errors.sessionExpired,
    )
    expect(integrationErrorMessage(httpError(401, 'auth.reauthentication_required'))).toBe(
      S.integrations.errors.sessionExpired,
    )
    expect(integrationErrorMessage(httpError(403, 'auth.role_required'))).toBe(
      S.integrations.errors.forbidden,
    )
    expect(integrationErrorMessage(httpError(429, 'rate.limited'))).toBe(
      S.integrations.errors.rateLimited,
    )
    expect(integrationErrorMessage(httpError(400, 'validation.failed'), 'X')).toBe('X')
    expect(integrationErrorMessage(httpError(500, 'internal.unexpected_error'))).toBe(
      S.integrations.errors.generic,
    )
  })
})
