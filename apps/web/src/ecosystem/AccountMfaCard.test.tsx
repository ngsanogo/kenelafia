// @vitest-environment jsdom
/**
 * Account-door MFA card: a failed status read must stay visible; confirm/disable must reload status.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import type { PersonMfaStatusResponse } from '@kenelafia/api-contract'
import { S } from '@/i18n'
import { AccountMfaCard } from './AccountMfaCard'
import { EcosystemRequestError, type EcosystemClient } from './ecosystemClient'

function makeClient(enrolled: boolean, over: Partial<EcosystemClient> = {}) {
  let state: PersonMfaStatusResponse = { enrolled, serverTime: '2026-10-10T12:00:00.000Z' }
  const client = {
    mfaStatus: vi.fn(async () => state),
    setupMfa: vi.fn(async () => ({
      otpauthUrl: undefined,
      totpSecret: 'JBSWY3DPEHPK3PXP',
    })),
    confirmMfa: vi.fn(async () => {
      state = { ...state, enrolled: true }
    }),
    disableMfa: vi.fn(async () => {
      state = { ...state, enrolled: false }
    }),
    ...over,
  }
  return client as unknown as EcosystemClient & typeof client
}

function typeCode(code: string) {
  fireEvent.change(screen.getByLabelText(new RegExp(`^${S.mfa.codeLabel}`)), {
    target: { value: code },
  })
  fireEvent.click(screen.getByRole('button', { name: S.mfa.continue }))
}

afterEach(() => cleanup())

describe('AccountMfaCard', () => {
  it('says the status could not be read instead of disappearing', async () => {
    const client = makeClient(false, {
      mfaStatus: vi.fn(async () => {
        throw new EcosystemRequestError('request_failed')
      }),
    })
    render(<AccountMfaCard client={client} />)
    expect(await screen.findByRole('alert')).toHaveTextContent(S.ecosystem.mfa.statusLoadFailed)
    expect(screen.getByText(S.ecosystem.mfa.title)).toBeInTheDocument()
  })

  it('says the server is unreachable when it is', async () => {
    const client = makeClient(false, {
      mfaStatus: vi.fn(async () => {
        throw new EcosystemRequestError('ecosystem.offline')
      }),
    })
    render(<AccountMfaCard client={client} />)
    expect(await screen.findByRole('alert')).toHaveTextContent(S.ecosystem.offline)
  })

  it('enables: shows the secret, confirms a code, then reads the status again', async () => {
    const client = makeClient(false)
    render(<AccountMfaCard client={client} />)
    expect(await screen.findByText(S.mfa.statusInactive)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: S.ecosystem.mfa.enable }))
    expect(await screen.findByText(S.mfa.confirmHint)).toBeInTheDocument()
    typeCode('123456')
    expect(await screen.findByText(S.ecosystem.mfa.confirmed)).toBeInTheDocument()
    expect(client.confirmMfa).toHaveBeenCalledWith('123456')
    expect(await screen.findByText(S.mfa.statusActive)).toBeInTheDocument()
  })

  it('keeps the confirm step and says why when the code is refused', async () => {
    const client = makeClient(false, {
      confirmMfa: vi.fn(async () => {
        throw new EcosystemRequestError('auth.mfa_invalid')
      }),
    })
    render(<AccountMfaCard client={client} />)
    fireEvent.click(await screen.findByRole('button', { name: S.ecosystem.mfa.enable }))
    await screen.findByText(S.mfa.confirmHint)
    typeCode('000000')
    expect(await screen.findByText(S.mfa.errors['auth.mfa_invalid'])).toBeInTheDocument()
    expect(screen.getByText(S.mfa.confirmHint)).toBeInTheDocument()
  })

  it('disables with a current code, then reads the status again', async () => {
    const client = makeClient(true)
    render(<AccountMfaCard client={client} />)
    expect(await screen.findByText(S.mfa.statusActive)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: S.ecosystem.mfa.disable }))
    expect(screen.getByText(S.mfa.disableHint)).toBeInTheDocument()
    typeCode('654321')
    expect(await screen.findByText(S.ecosystem.mfa.disabled)).toBeInTheDocument()
    expect(client.disableMfa).toHaveBeenCalledWith('654321')
    expect(await screen.findByText(S.mfa.statusInactive)).toBeInTheDocument()
  })
})
