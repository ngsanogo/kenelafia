// @vitest-environment jsdom
/** API faked; page, strings, and lead validation rule are real. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import type { PublicPlan } from '@kenelafia/api-contract'
import { BookingApiError, type CommercialApi } from './api'
import { ProfessionalsPage } from './ProfessionalsPage'
import { P, fmt } from './strings'

afterEach(() => {
  cleanup()
  delete (globalThis as { __APP_CONFIG__?: unknown }).__APP_CONFIG__
})

function plan(over: Partial<PublicPlan> = {}): PublicPlan {
  return {
    id: 'centre-de-sante',
    name: 'Centre de santé',
    tagline: 'Jusqu’à dix soignants',
    currency: 'XOF',
    monthlyPrice: 60_000,
    yearlyPrice: 600_000,
    maxPractitioners: 10,
    smsPerMonth: 500,
    modules: ['pharmacy', 'analytics'],
    highlighted: true,
    ...over,
  }
}

function fakeApi(
  plans: Promise<PublicPlan[]>,
): CommercialApi & { requestDemo: ReturnType<typeof vi.fn> } {
  return { plans: () => plans, requestDemo: vi.fn(() => Promise.resolve()) }
}

const startsWith = (label: string) => (name: string) => name.startsWith(label)

function type(label: string, value: string) {
  fireEvent.change(screen.getByRole('textbox', { name: startsWith(label) }), { target: { value } })
}

function fillRequired() {
  type(P.pro.facilityName, 'Cabinet Horizon')
  type(P.pro.contactName, 'Awa Diallo')
  type(P.pro.phone, '+223 00 70 00 00')
  type(P.pro.city, 'Ségou')
}

describe('ProfessionalsPage', () => {
  it('shows each published offer with its monthly and yearly price, its limits and its options', async () => {
    render(
      <ProfessionalsPage
        api={fakeApi(
          Promise.resolve([
            plan(),
            plan({
              id: 'clinique',
              name: 'Clinique',
              maxPractitioners: null,
              highlighted: false,
              yearlyPrice: null,
              modules: [],
            }),
            plan({
              id: 'cabinet-solo',
              name: 'Cabinet solo',
              maxPractitioners: 1,
              highlighted: false,
              modules: [],
            }),
          ]),
        )}
      />,
    )
    const card = (await screen.findByRole('heading', { name: 'Centre de santé' })).closest('li')
    if (!card) throw new Error('no card')
    const text = card.textContent ?? ''
    expect(text.replace(/\D/g, '')).toContain('60000')
    expect(text.replace(/\D/g, '')).toContain('600000')
    expect(within(card).getByText(fmt(P.pro.practitioners, { count: '10' }))).toBeInTheDocument()
    expect(within(card).getByText(fmt(P.pro.smsIncluded, { count: '500' }))).toBeInTheDocument()
    expect(
      within(card).getByText(fmt(P.pro.modulesIncluded, { modules: 'Pharmacie, Statistiques' })),
    ).toBeInTheDocument()
    expect(within(card).getByText(P.pro.highlighted)).toBeInTheDocument()

    const clinic = screen.getByRole('heading', { name: 'Clinique' }).closest('li')
    expect(clinic?.textContent).toContain(P.pro.practitionersUnlimited)
    expect(clinic?.textContent).not.toContain(P.pro.highlighted)
    const solo = screen.getByRole('heading', { name: 'Cabinet solo' }).closest('li')
    expect(solo?.textContent).toContain('Un seul soignant')
    expect(screen.queryByText(P.pro.onQuote)).not.toBeInTheDocument()
  })

  it('says "on quotation" when no offer is published', async () => {
    render(<ProfessionalsPage api={fakeApi(Promise.resolve([]))} />)
    expect(await screen.findByText(P.pro.onQuote)).toBeInTheDocument()
    expect(screen.getByText(P.pro.onQuoteBody)).toBeInTheDocument()
  })

  it('says offers are offline when the server cannot be reached', async () => {
    render(<ProfessionalsPage api={fakeApi(Promise.reject(new BookingApiError('offline')))} />)
    expect(await screen.findByText(P.pro.plansOfflineTitle)).toBeInTheDocument()
    expect(screen.getByText(P.pro.plansOfflineBody)).toBeInTheDocument()
    expect(screen.queryByText(P.pro.onQuote)).not.toBeInTheDocument()
  })

  it('focuses the first invalid field when the lead would be refused', async () => {
    const api = fakeApi(Promise.resolve([]))
    render(<ProfessionalsPage api={api} />)
    fillRequired()
    type(P.pro.phone, 'appelez-moi')
    fireEvent.click(screen.getByRole('button', { name: P.pro.submit }))
    const phone = await screen.findByRole('textbox', { name: startsWith(P.pro.phone) })
    expect(phone).toHaveAttribute('aria-invalid', 'true')
    await waitFor(() => expect(phone).toHaveFocus())
  })

  it('leads a professional to sign in on the clinical app', () => {
    render(<ProfessionalsPage api={fakeApi(new Promise(() => undefined))} />)
    expect(screen.getByRole('link', { name: P.pro.signIn })).toHaveAttribute('href', '/pro/')
    expect(screen.getByRole('link', { name: P.pro.askDemo })).toHaveAttribute('href', '#demo')
  })

  it('sends a demo request for the offer chosen, then confirms it with the number to be called on', async () => {
    const api = fakeApi(Promise.resolve([plan()]))
    render(<ProfessionalsPage api={api} />)
    fireEvent.click(await screen.findByRole('button', { name: P.pro.choosePlan }))
    fillRequired()
    type(P.pro.practitionerCount, '4')
    fireEvent.change(screen.getByRole('textbox', { name: P.pro.message }), {
      target: { value: 'Mardi matin.' },
    })
    fireEvent.click(screen.getByRole('button', { name: P.pro.submit }))

    await waitFor(() => expect(api.requestDemo).toHaveBeenCalledTimes(1))
    expect(api.requestDemo).toHaveBeenCalledWith({
      facilityName: 'Cabinet Horizon',
      contactName: 'Awa Diallo',
      phone: '+223 00 70 00 00',
      email: '',
      city: 'Ségou',
      country: '',
      practitionerCount: 4,
      planId: 'centre-de-sante',
      message: 'Mardi matin.',
      website: '',
    })
    expect(
      await screen.findByText(fmt(P.pro.sentBody, { phone: '+223 00 70 00 00' })),
    ).toBeInTheDocument()
  })

  it('names the field to fix and sends nothing when the request would be refused', async () => {
    const api = fakeApi(Promise.resolve([]))
    render(<ProfessionalsPage api={api} />)
    fillRequired()
    type(P.pro.phone, 'appelez-moi')
    fireEvent.click(screen.getByRole('button', { name: P.pro.submit }))

    expect(await screen.findByText(P.pro.invalid.phone)).toBeInTheDocument()
    expect(screen.getByRole('textbox', { name: startsWith(P.pro.phone) })).toHaveAttribute(
      'aria-invalid',
      'true',
    )
    expect(api.requestDemo).not.toHaveBeenCalled()
  })

  it('says to wait when the server counts too many requests from this connection', async () => {
    const api = fakeApi(Promise.resolve([]))
    api.requestDemo.mockRejectedValue(new BookingApiError('rate.limited'))
    render(<ProfessionalsPage api={api} />)
    fillRequired()
    fireEvent.click(screen.getByRole('button', { name: P.pro.submit }))
    expect(await screen.findByText(P.errors.rateLimited)).toBeInTheDocument()
    expect(screen.queryByText(P.pro.sentTitle)).not.toBeInTheDocument()
  })

  it('keeps the trap field out of sight, of the tab order and of screen readers', () => {
    const { container } = render(<ProfessionalsPage api={fakeApi(Promise.resolve([]))} />)
    const trap = container.querySelector('input[name="website"]')
    expect(trap).not.toBeNull()
    expect(trap).toHaveAttribute('tabindex', '-1')
    expect(trap?.closest('[aria-hidden="true"]')).not.toBeNull()
  })

  it('shows the operator’s support contact when one is configured', async () => {
    ;(globalThis as { __APP_CONFIG__?: unknown }).__APP_CONFIG__ = {
      support: {
        phone: '+223 00 00 00 01',
        email: 'ventes@example.org',
        whatsapp: '+223 00 00 00 02',
      },
    }
    render(<ProfessionalsPage api={fakeApi(Promise.resolve([]))} />)
    expect(await screen.findByRole('heading', { name: P.pro.supportTitle })).toBeInTheDocument()
    expect(screen.getByRole('link', { name: '+223 00 00 00 01' })).toHaveAttribute(
      'href',
      'tel:+22300000001',
    )
    expect(screen.getByRole('link', { name: '+223 00 00 00 02' })).toHaveAttribute(
      'href',
      'https://wa.me/22300000002',
    )
    expect(screen.getByRole('link', { name: 'ventes@example.org' })).toHaveAttribute(
      'href',
      'mailto:ventes@example.org',
    )
  })

  it('sells optional modules as options and isolation that yields to the patient’s grant', async () => {
    render(<ProfessionalsPage api={fakeApi(Promise.resolve([]))} />)
    await screen.findByRole('heading', { name: P.pro.forWhoTitle })
    expect(screen.getByText(P.pro.posts[4].title)).toBeInTheDocument()
    expect(P.pro.posts[4].title).toMatch(/option/i)
    expect(P.pro.why[2].body).toMatch(/autoris/i)
    expect(P.pro.why[2].body).not.toMatch(/jamais visibles/)
  })
})
