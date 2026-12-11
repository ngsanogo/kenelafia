// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import type { AppRuntime } from '@/app/runtime'
import type { SiteSingleton } from '@kenelafia/domain/identity'
import { S } from '@/i18n'
import { LoginScreen } from './LoginScreen'

const site = { siteId: 'demo-cdb', name: 'Cabinet Médical Kalaban' } as unknown as SiteSingleton
const rt = { db: {}, device: { deviceId: 'dev-1' } } as unknown as AppRuntime

/** Demo login is facility-scoped; with `onOtherFacility`, offer a path to ordinary sign-in. */
describe('the demo sign-in, for another establishment', () => {
  afterEach(cleanup)

  it('offers another establishment, which goes through the ordinary sign-in', () => {
    const onOtherFacility = vi.fn()
    render(
      <LoginScreen rt={rt} site={site} onLogin={vi.fn()} demoMode onOtherFacility={onOtherFacility} />,
    )
    fireEvent.click(screen.getByRole('button', { name: S.login.otherFacility }))
    expect(onOtherFacility).toHaveBeenCalledOnce()
  })

  it('offers nothing of the kind where nobody asked for it', () => {
    render(<LoginScreen rt={rt} site={site} onLogin={vi.fn()} demoMode />)
    expect(screen.getByRole('button', { name: S.ecosystem.openAccount })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: S.login.otherFacility })).toBeNull()
  })
})
