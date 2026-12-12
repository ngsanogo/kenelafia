// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import type { SmsOverview } from '@kenelafia/api-contract'
import type { SiteSingleton } from '@kenelafia/domain/identity'
import type { AppRuntime } from '@/app/runtime'
import type { Session } from '@/auth/session'
import { S } from '@/i18n'
import { SmsSection } from './SmsSection'

const updateSiteSettings = vi.hoisted(() =>
  vi.fn(async (_db: unknown, patch: Record<string, unknown>) => ({ siteId: 'site-1', ...patch })),
)
vi.mock('@/repo/siteSettings', () => ({ updateSiteSettings }))

const site = { siteId: 'site-1', name: 'Cabinet', codePrefix: 'CAB' } as SiteSingleton

function sessionAs(role: 'ItAdmin' | 'MedicalSecretary'): Session {
  return {
    user: { id: 'u', name: 'U', role },
    ctx: { siteId: 'site-1', deviceId: 'd', userId: 'u', role },
  } as unknown as Session
}

function serve(overview: SmsOverview, phone: unknown[] = []) {
  const calls: string[] = []
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      const path = new URL(url, 'http://server').pathname
      calls.push(`${init?.method ?? 'GET'} ${path}`)
      if (path.endsWith('/sms/demo-phone'))
        return new Response(JSON.stringify({ messages: phone }), { status: 200 })
      if (path.endsWith('/sms/test')) return new Response('{}', { status: 200 })
      return new Response(JSON.stringify(overview), { status: 200 })
    }),
  )
  return calls
}

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  updateSiteSettings.mockClear()
})

describe('Settings → text messages', () => {
  it('saves the texts and leads, prefilled with the default wording', async () => {
    serve({ driver: 'log', balance: 120, journal: [] })
    const onSiteUpdated = vi.fn()
    render(
      <SmsSection
        rt={{ db: {} } as unknown as AppRuntime}
        session={sessionAs('ItAdmin')}
        site={site}
        onSiteUpdated={onSiteUpdated}
      />,
    )
    expect(await screen.findByText(S.sms.balance(120))).toBeInTheDocument()
    // The preview fills every placeholder: the code read "Code .".
    expect(screen.getByText(/Code [A-Z0-9]{8}\./)).toBeInTheDocument()
    expect(screen.getByRole('heading', { level: 2, name: S.sms.title })).toBeInTheDocument()
    expect(screen.getByDisplayValue(S.sms.defaultReminder)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('checkbox', { name: S.sms.enabled }))
    fireEvent.click(screen.getByRole('checkbox', { name: S.sms.leadHours(2) }))
    fireEvent.click(screen.getByRole('button', { name: S.common.save }))
    await vi.waitFor(() =>
      expect(updateSiteSettings).toHaveBeenCalledWith(
        {},
        {
          sms: {
            enabled: true,
            leadHours: [24, 2],
            confirmation: S.sms.defaultConfirmation,
            reminder: S.sms.defaultReminder,
            offer: S.sms.defaultOffer,
            recall: S.sms.defaultRecall,
          },
        },
        'ItAdmin',
      ),
    )
    expect(onSiteUpdated).toHaveBeenCalled()
  })

  it('shows the demo phone with clickable links, and the journal with masked numbers', async () => {
    serve(
      {
        driver: 'log',
        balance: 3,
        journal: [
          {
            id: 'm1',
            kind: 'reminder',
            status: 'suppressed',
            reason: 'opted_out',
            plannedFor: '2026-10-12T08:00:00Z',
            to: '•• •• •• 01',
            segments: 1,
          },
        ],
      },
      [
        {
          id: 'm2',
          to: '+223 00 00 00 01',
          text: 'RDV le 13/10. Gérer : http://localhost/r/abc',
          sentAt: '2026-10-12T08:00:00Z',
        },
      ],
    )
    render(
      <SmsSection
        rt={{ db: {} } as unknown as AppRuntime}
        session={sessionAs('ItAdmin')}
        site={{
          ...site,
          sms: { enabled: true, leadHours: [24], confirmation: 'C {link}', reminder: 'R {link}' },
        }}
        onSiteUpdated={vi.fn()}
      />,
    )
    expect(await screen.findByRole('link', { name: 'http://localhost/r/abc' })).toHaveAttribute(
      'href',
      'http://localhost/r/abc',
    )
    const journal = screen.getByRole('table', { name: S.sms.journalTitle })
    expect(within(journal).getByText(S.sms.reason.opted_out)).toBeInTheDocument()
    expect(within(journal).getByText('•• •• •• 01')).toBeInTheDocument()
    expect(screen.getByText(S.sms.lowCredit)).toBeInTheDocument()
  })

  it('offers the earlier-time and recall texts to a facility that saved its settings before they existed, and an emptied one sends none of its kind', async () => {
    serve({ driver: 'log', balance: 120, journal: [] })
    render(
      <SmsSection
        rt={{ db: {} } as unknown as AppRuntime}
        session={sessionAs('ItAdmin')}
        site={{
          ...site,
          sms: { enabled: true, leadHours: [24], confirmation: 'C {link}', reminder: 'R {link}' },
        }}
        onSiteUpdated={vi.fn()}
      />,
    )
    const offer = await screen.findByDisplayValue(S.sms.defaultOffer)
    fireEvent.change(offer, { target: { value: ' ' } })
    fireEvent.click(screen.getByRole('button', { name: S.common.save }))
    await vi.waitFor(() =>
      expect(updateSiteSettings).toHaveBeenCalledWith(
        {},
        {
          sms: {
            enabled: true,
            leadHours: [24],
            confirmation: 'C {link}',
            reminder: 'R {link}',
            recall: S.sms.defaultRecall,
          },
        },
        'ItAdmin',
      ),
    )
    fireEvent.change(screen.getByDisplayValue(S.sms.defaultRecall), { target: { value: '' } })
    fireEvent.click(screen.getByRole('button', { name: S.common.save }))
    await vi.waitFor(() =>
      expect(updateSiteSettings).toHaveBeenLastCalledWith(
        {},
        { sms: { enabled: true, leadHours: [24], confirmation: 'C {link}', reminder: 'R {link}' } },
        'ItAdmin',
      ),
    )
  })

  it('sends a test message to the number typed', async () => {
    const calls = serve({ driver: 'log', balance: 50, journal: [] })
    render(
      <SmsSection
        rt={{ db: {} } as unknown as AppRuntime}
        session={sessionAs('ItAdmin')}
        site={site}
        onSiteUpdated={vi.fn()}
      />,
    )
    fireEvent.change(await screen.findByRole('textbox', { name: S.sms.testPhone }), {
      target: { value: '+223 00 00 00 09' },
    })
    fireEvent.click(screen.getByRole('button', { name: S.sms.testSend }))
    expect(await screen.findByText(S.sms.testSent)).toBeInTheDocument()
    expect(calls).toContain('POST /api/v1/facility/sms/test')
  })

  it('says the server sends nothing, and keeps the settings to the administrator', async () => {
    serve({ driver: 'none', balance: 0, journal: [] })
    render(
      <SmsSection
        rt={{ db: {} } as unknown as AppRuntime}
        session={sessionAs('MedicalSecretary')}
        site={site}
        onSiteUpdated={vi.fn()}
      />,
    )
    expect(await screen.findByText(S.sms.noGateway)).toBeInTheDocument()
    expect(screen.getByRole('checkbox', { name: S.sms.enabled })).toBeDisabled()
    expect(screen.queryByRole('button', { name: S.common.save })).not.toBeInTheDocument()
  })
})
