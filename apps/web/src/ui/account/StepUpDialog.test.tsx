// @vitest-environment jsdom
import { describe, expect, it, vi, afterEach } from 'vitest'
import '@testing-library/jest-dom/vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { FacilityHttpError } from '@/api/facility'
import { S } from '@/i18n'
import { runWithStepUp, StepUpProvider, useStepUp } from './StepUpDialog'

const reprovePersonSession = vi.hoisted(() => vi.fn(async () => true))
vi.mock('@/sync/personSessionRenewal', () => ({ reprovePersonSession }))

afterEach(() => {
  cleanup()
  reprovePersonSession.mockReset()
  reprovePersonSession.mockResolvedValue(true)
})

function Probe({ onReady }: { onReady: (ask: ReturnType<typeof useStepUp>) => void }) {
  const ask = useStepUp()
  onReady(ask)
  return null
}

describe('runWithStepUp', () => {
  it('returns the action result when no step-up is needed', async () => {
    const ask = vi.fn(async () => true)
    await expect(runWithStepUp(ask, { siteId: 's1', username: 'awa' }, async () => 42)).resolves.toBe(42)
    expect(ask).not.toHaveBeenCalled()
  })

  it('asks once, reproves via the dialog, and retries the action', async () => {
    let ask!: ReturnType<typeof useStepUp>
    render(
      <StepUpProvider>
        <Probe
          onReady={(a) => {
            ask = a
          }}
        />
      </StepUpProvider>,
    )

    let calls = 0
    const action = vi.fn(async () => {
      calls += 1
      if (calls === 1) throw new FacilityHttpError(401, 'auth.step_up_required')
      return 'ok'
    })

    const promise = runWithStepUp(ask, { siteId: 's1', username: 'awa' }, action)
    expect(await screen.findByRole('heading', { name: S.mfa.stepUpTitle })).toBeTruthy()
    fireEvent.change(screen.getByLabelText(S.login.password), {
      target: { value: 'correct-horse' },
    })
    fireEvent.click(screen.getByRole('button', { name: S.mfa.stepUpSubmit }))
    await expect(promise).resolves.toBe('ok')
    expect(reprovePersonSession).toHaveBeenCalledWith('s1', {
      username: 'awa',
      password: 'correct-horse',
    })
    expect(action).toHaveBeenCalledTimes(2)
  })

  it('propagates the original refusal when the person cancels', async () => {
    let ask!: ReturnType<typeof useStepUp>
    render(
      <StepUpProvider>
        <Probe
          onReady={(a) => {
            ask = a
          }}
        />
      </StepUpProvider>,
    )

    const refusal = new FacilityHttpError(401, 'auth.step_up_required')
    const promise = runWithStepUp(ask, { siteId: 's1', username: 'awa' }, async () => {
      throw refusal
    })
    await screen.findByRole('heading', { name: S.mfa.stepUpTitle })
    fireEvent.click(screen.getByRole('button', { name: S.common.cancel }))
    await expect(promise).rejects.toBe(refusal)
    expect(reprovePersonSession).not.toHaveBeenCalled()
  })

  it('keeps the dialog open when the password is wrong', async () => {
    reprovePersonSession.mockResolvedValueOnce(false)
    let ask!: ReturnType<typeof useStepUp>
    render(
      <StepUpProvider>
        <Probe
          onReady={(a) => {
            ask = a
          }}
        />
      </StepUpProvider>,
    )

    void runWithStepUp(ask, { siteId: 's1', username: 'awa' }, async () => {
      throw new FacilityHttpError(401, 'auth.step_up_required')
    })
    await screen.findByRole('heading', { name: S.mfa.stepUpTitle })
    fireEvent.change(screen.getByLabelText(S.login.password), { target: { value: 'wrong' } })
    fireEvent.click(screen.getByRole('button', { name: S.mfa.stepUpSubmit }))
    await waitFor(() => expect(reprovePersonSession).toHaveBeenCalled())
    expect(screen.getByRole('heading', { name: S.mfa.stepUpTitle })).toBeTruthy()
    expect(screen.getByText(S.mfa.errors['auth.step_up_required'])).toBeTruthy()
  })
})
