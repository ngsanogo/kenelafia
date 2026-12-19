// @vitest-environment jsdom
import { StrictMode } from 'react'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import '@testing-library/jest-dom/vitest'
import type { AppRuntime } from '@/app/runtime'
import { S } from '@/i18n'
import type { EntryIntent } from './entryIntent'
import { EntryError, EntryMfaChallenge, type EntryResult } from './enterEstablishment'
import { EnterEstablishmentScreen } from './EnterEstablishmentScreen'

const enterMock = vi.hoisted(() => vi.fn<() => Promise<EntryResult>>())
const finishMfaMock = vi.hoisted(() => vi.fn<() => Promise<EntryResult>>())

vi.mock('./enterEstablishment', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./enterEstablishment')>()
  return {
    ...actual,
    enterEstablishmentFromAccount: enterMock,
    finishEntryMfa: finishMfaMock,
  }
})

// The screen hands `rt` and `client` straight to the (mocked) entry; neither is read here.
const rt = {} as AppRuntime
const client = { enter: vi.fn() }

function intent(): EntryIntent {
  return { siteId: 'centre', siteName: 'Centre Sud', accountLogin: 'amina', password: 'pw' }
}

const result: EntryResult = {
  site: { key: 'site', siteId: 'centre', name: 'Centre Sud', codePrefix: 'CS' } as EntryResult['site'],
  auth: {} as EntryResult['auth'],
  createdSite: false,
}

afterEach(() => {
  cleanup()
  enterMock.mockReset()
  finishMfaMock.mockReset()
})

describe('EnterEstablishmentScreen', () => {
  it('runs ONE entry per intent even when StrictMode mounts the effect twice', async () => {
    enterMock.mockResolvedValue(result)
    const onEntered = vi.fn()
    render(
      <StrictMode>
        <EnterEstablishmentScreen
          rt={rt}
          site={null}
          intent={intent()}
          client={client}
          onEntered={onEntered}
          onFallback={() => {}}
        />
      </StrictMode>,
    )
    await vi.waitFor(() => expect(onEntered).toHaveBeenCalledWith(result))
    // Two concurrent bootstraps on one new database would race on the site singleton: the second
    // attempt must reuse the first's promise, never start its own.
    expect(enterMock).toHaveBeenCalledTimes(1)
  })

  it('holds the recovery key until it is acknowledged, then lands', async () => {
    enterMock.mockResolvedValue({ ...result, recoveryKey: 'ABCD-EFGH', createdSite: true })
    const onEntered = vi.fn()
    render(
      <EnterEstablishmentScreen
        rt={rt}
        site={null}
        intent={intent()}
        client={client}
        onEntered={onEntered}
        onFallback={() => {}}
      />,
    )
    expect(await screen.findByText('ABCD-EFGH')).toBeInTheDocument()
    expect(onEntered).not.toHaveBeenCalled()
    const next = screen.getByRole('button', { name: /Continuer/ })
    expect(next).toBeDisabled()
    fireEvent.click(screen.getByRole('checkbox'))
    fireEvent.click(next)
    expect(onEntered).toHaveBeenCalledTimes(1)
  })

  it('names a refusal and offers the ordinary sign-in of that establishment', async () => {
    enterMock.mockRejectedValue(new EntryError('local_password_mismatch'))
    const onFallback = vi.fn()
    render(
      <EnterEstablishmentScreen
        rt={rt}
        site={null}
        intent={intent()}
        client={client}
        onEntered={() => {}}
        onFallback={onFallback}
      />,
    )
    expect(await screen.findByText(/Impossible d’entrer/)).toBeInTheDocument()
    expect(screen.getByText(/protégés par le mot de passe de l’établissement/)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: /Continuer vers la connexion/ }))
    expect(onFallback).toHaveBeenCalledTimes(1)
  })

  it('asks for a verification code when the establishment challenges the entry', async () => {
    enterMock.mockRejectedValue(new EntryMfaChallenge('auth.mfa_required', 'ticket-1'))
    render(
      <EnterEstablishmentScreen
        rt={rt}
        site={null}
        intent={intent()}
        client={client}
        onEntered={() => {}}
        onFallback={() => {}}
      />,
    )
    expect(await screen.findByLabelText(S.login.mfaCode)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: S.login.mfaSubmit })).toBeDisabled()
  })

  it('keeps the ticket after a wrong code so the person can type again', async () => {
    enterMock.mockRejectedValue(new EntryMfaChallenge('auth.mfa_required', 'ticket-1'))
    finishMfaMock.mockRejectedValue(new EntryError('auth.mfa_invalid'))
    render(
      <EnterEstablishmentScreen
        rt={rt}
        site={null}
        intent={intent()}
        client={client}
        onEntered={() => {}}
        onFallback={() => {}}
      />,
    )
    const field = await screen.findByLabelText(S.login.mfaCode)
    fireEvent.change(field, { target: { value: '123456' } })
    fireEvent.click(screen.getByRole('button', { name: S.login.mfaSubmit }))
    expect(await screen.findByText(S.ecosystem.entryErrors['auth.mfa_invalid'])).toBeInTheDocument()
    expect(finishMfaMock).toHaveBeenCalledWith(
      rt,
      null,
      expect.objectContaining({ siteId: 'centre' }),
      'ticket-1',
      '123456',
    )
    expect(screen.getByLabelText(S.login.mfaCode)).toBeInTheDocument()
  })

  it('lands after a valid verification code', async () => {
    enterMock.mockRejectedValue(new EntryMfaChallenge('auth.mfa_required', 'ticket-1'))
    finishMfaMock.mockResolvedValue(result)
    const onEntered = vi.fn()
    render(
      <EnterEstablishmentScreen
        rt={rt}
        site={null}
        intent={intent()}
        client={client}
        onEntered={onEntered}
        onFallback={() => {}}
      />,
    )
    const field = await screen.findByLabelText(S.login.mfaCode)
    fireEvent.change(field, { target: { value: '654321' } })
    fireEvent.click(screen.getByRole('button', { name: S.login.mfaSubmit }))
    await vi.waitFor(() => expect(onEntered).toHaveBeenCalledWith(result))
  })

  it('offers a fresh start when the MFA ticket is spent', async () => {
    enterMock.mockRejectedValueOnce(new EntryMfaChallenge('auth.mfa_required', 'ticket-1'))
    finishMfaMock.mockRejectedValue(new EntryError('auth.mfa_ticket_invalid'))
    enterMock.mockResolvedValueOnce(result)
    const onEntered = vi.fn()
    render(
      <EnterEstablishmentScreen
        rt={rt}
        site={null}
        intent={intent()}
        client={client}
        onEntered={onEntered}
        onFallback={() => {}}
      />,
    )
    const field = await screen.findByLabelText(S.login.mfaCode)
    fireEvent.change(field, { target: { value: '111111' } })
    fireEvent.click(screen.getByRole('button', { name: S.login.mfaSubmit }))
    expect(await screen.findByRole('button', { name: S.ecosystem.entryRetry })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: S.ecosystem.entryRetry }))
    await vi.waitFor(() => expect(onEntered).toHaveBeenCalledWith(result))
  })
})
