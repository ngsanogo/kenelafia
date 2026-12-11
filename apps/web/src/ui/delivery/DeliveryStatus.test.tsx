// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import type { Delivery } from '@kenelafia/domain/entities'
import { S } from '@/i18n'
import { DeliveryStatus } from './DeliveryStatus'

afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

describe('DeliveryStatus', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-07-04T12:00:00'))
  })

  it('shows running labour duration beside the in-labor label', () => {
    const delivery = {
      status: 'in-labor',
      laborOnsetAt: '2026-07-04T09:15:00',
    } as Delivery
    render(<DeliveryStatus delivery={delivery} />)
    expect(screen.getByText(S.delivery.inLabor)).toBeInTheDocument()
    expect(screen.getByText('2 h 45 min')).toBeInTheDocument()
  })

  it('shows delivered without a running clock', () => {
    const delivery = { status: 'completed' } as Delivery
    render(<DeliveryStatus delivery={delivery} />)
    expect(screen.getByText(S.delivery.completed)).toBeInTheDocument()
    expect(screen.queryByText(/min/)).toBeNull()
  })
})
