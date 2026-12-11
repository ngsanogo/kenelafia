// @vitest-environment jsdom
/**
 * The operator's offers. Prices are typed in the currency's main unit and sent in its
 * minor unit; an offer a facility holds is refused deletion, and the screen says what to do
 * instead. Sabotage: send the typed number as is — the EUR case sends 25.5; drop the `plan.in_use`
 * branch — the refusal reads as a generic failure.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import type { PlatformPlan } from '@kenelafia/api-contract'
import { S, fmt } from '@/i18n'

const api = vi.hoisted(() => ({
  createPlatformPlan: vi.fn(),
  updatePlatformPlan: vi.fn(),
  deletePlatformPlan: vi.fn(),
}))
vi.mock('@/api/platform', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/api/platform')>()),
  ...api,
}))
const { PlatformHttpError } = await import('@/api/platform')
const { PlatformPlansTab } = await import('./PlatformPlansTab')

function plan(over: Partial<PlatformPlan> = {}): PlatformPlan {
  return {
    id: 'cabinet',
    name: 'Cabinet',
    tagline: 'Un ou deux soignants',
    currency: 'XOF',
    monthlyPrice: 25_000,
    yearlyPrice: 250_000,
    maxPractitioners: 2,
    smsPerMonth: 100,
    modules: ['agenda'],
    highlighted: false,
    sortOrder: 1,
    active: true,
    siteCount: 3,
    ...over,
  }
}

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

const startsWith = (label: string) => (name: string) => name.startsWith(label)

function type(label: string, value: string) {
  fireEvent.change(screen.getByRole('textbox', { name: startsWith(label) }), { target: { value } })
}

describe('PlatformPlansTab', () => {
  it('lists each offer with its price, limits and how many facilities hold it', () => {
    render(
      <PlatformPlansTab
        plans={[
          plan(),
          plan({ id: 'clinique', name: 'Clinique', maxPractitioners: null, active: false }),
        ]}
        onChanged={() => Promise.resolve()}
      />,
    )
    const row = screen.getByText('Clinique').closest('tr')
    expect(row).not.toBeNull()
    expect(row?.textContent).toContain(S.platform.plans.unlimited)
    expect(row?.textContent).toContain(S.platform.plans.inactive)
    expect(screen.getByText('cabinet').closest('tr')?.textContent?.replace(/\D/g, '')).toContain('25000')
  })

  it('creates an offer in euros from prices typed in euros, stored in cents', async () => {
    api.createPlatformPlan.mockResolvedValue(undefined)
    const onChanged = vi.fn(() => Promise.resolve())
    render(<PlatformPlansTab plans={[]} onChanged={onChanged} />)
    fireEvent.click(screen.getByRole('button', { name: S.platform.plans.create }))

    type(S.platform.plans.form.id, 'Cabinet-Plus!')
    type(S.platform.plans.form.name, 'Cabinet plus')
    type(S.platform.plans.form.currency, 'eur')
    type(S.platform.plans.form.monthlyPrice, '25,50')
    type(S.platform.plans.form.yearlyPrice, '255')
    type(S.platform.plans.form.maxPractitioners, '3')
    type(S.platform.plans.form.smsPerMonth, '150')
    fireEvent.click(screen.getByRole('checkbox', { name: S.platform.console.moduleRecord }))
    fireEvent.click(screen.getByRole('checkbox', { name: S.platform.console.modulePharmacy }))
    fireEvent.click(screen.getByRole('checkbox', { name: S.platform.plans.form.highlighted }))
    fireEvent.click(screen.getByRole('button', { name: S.platform.plans.form.save }))

    await waitFor(() => expect(api.createPlatformPlan).toHaveBeenCalledTimes(1))
    expect(api.createPlatformPlan).toHaveBeenCalledWith({
      id: 'cabinet-plus',
      name: 'Cabinet plus',
      tagline: '',
      currency: 'EUR',
      monthlyPrice: 2550,
      yearlyPrice: 25_500,
      maxPractitioners: 3,
      smsPerMonth: 150,
      modules: ['record', 'pharmacy'],
      highlighted: true,
      sortOrder: 0,
      active: true,
    })
    await waitFor(() => expect(onChanged).toHaveBeenCalled())
  })

  it('edits an offer from its prices as stored, and refuses a price that is not one', async () => {
    api.updatePlatformPlan.mockResolvedValue(undefined)
    render(<PlatformPlansTab plans={[plan()]} onChanged={() => Promise.resolve()} />)
    fireEvent.click(
      screen.getByRole('button', { name: fmt(S.platform.plans.editAria, { name: 'Cabinet' }) }),
    )
    expect(
      screen.getByRole('textbox', { name: startsWith(S.platform.plans.form.monthlyPrice) }),
    ).toHaveValue('25000')
    expect(
      screen.queryByRole('textbox', { name: startsWith(S.platform.plans.form.id) }),
    ).not.toBeInTheDocument()

    type(S.platform.plans.form.monthlyPrice, 'vingt mille')
    fireEvent.click(screen.getByRole('button', { name: S.platform.plans.form.save }))
    expect(await screen.findByText(S.platform.plans.form.errPrice)).toBeInTheDocument()
    expect(api.updatePlatformPlan).not.toHaveBeenCalled()

    type(S.platform.plans.form.monthlyPrice, '30 000')
    type(S.platform.plans.form.maxPractitioners, '')
    fireEvent.click(screen.getByRole('button', { name: S.platform.plans.form.save }))
    await waitFor(() =>
      expect(api.updatePlatformPlan).toHaveBeenCalledWith(
        'cabinet',
        expect.objectContaining({ monthlyPrice: 30_000, maxPractitioners: null, yearlyPrice: 250_000 }),
      ),
    )
  })

  it('says to deactivate an offer facilities hold when its deletion is refused', async () => {
    api.deletePlatformPlan.mockRejectedValue(new PlatformHttpError(409, 'plan.in_use'))
    render(<PlatformPlansTab plans={[plan()]} onChanged={() => Promise.resolve()} />)
    fireEvent.click(
      screen.getByRole('button', { name: fmt(S.platform.plans.deleteAria, { name: 'Cabinet' }) }),
    )
    expect(api.deletePlatformPlan).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: S.platform.plans.deleteConfirm }))
    expect(await screen.findByText(S.platform.plans.inUse)).toBeInTheDocument()
    expect(api.deletePlatformPlan).toHaveBeenCalledWith('cabinet')
  })
})
