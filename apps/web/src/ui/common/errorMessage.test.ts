import { describe, expect, it, vi, afterEach } from 'vitest'
import { S } from '@/i18n'
import { userFacingError } from './errorMessage'
import { BillingError, EntityNotFoundError, StaleWriteError } from '@kenelafia/domain/errors'

/**
 * The point of these oracles is NOT that the helper returns a string — it is that the string it
 * returns is never the error's own message. That is the defect being fixed, so it is what gets
 * pinned: a raw internal message reaching the UI must turn a test red.
 */
describe('userFacingError', () => {
  afterEach(() => vi.restoreAllMocks())

  it('maps a known code to a localized sentence, not to the internal message', () => {
    const err = new StaleWriteError('patient-1', 3, 5)
    const shown = userFacingError(err)
    expect(shown).toBe(S.errors.staleWrite)
    // The internal message names version numbers; none of it may reach the screen.
    expect(shown).not.toBe(err.message)
    expect(shown).not.toContain('5')
  })

  it('never leaks an entity id for a not-found error', () => {
    const err = new EntityNotFoundError('Patient', 'ba5eba11-dead-4bee-8badf00dba5eba11')
    const shown = userFacingError(err)
    expect(shown).toBe(S.errors.notFound)
    expect(shown).not.toContain('ba5eba11')
  })

  it('maps a coded billing failure', () => {
    expect(userFacingError(new BillingError('invoice-void', 'internal detail'))).toBe(
      S.errors.billingInvalid,
    )
  })

  it('maps a Dexie open timeout to the localized multi-tab guidance', () => {
    const err = Object.assign(new Error('hang'), { code: 'DB_OPEN_TIMEOUT', name: 'DbOpenTimeoutError' })
    expect(userFacingError(err)).toBe(S.errors.dbOpenTimeout)
  })

  it('maps the unavailability booking refusal (#211) — the clerk must learn WHY, not "an error occurred"', async () => {
    const { PractitionerUnavailableError } = await import('@/repo/practitionerUnavailability')
    const err = new PractitionerUnavailableError([], '2026-07-16T09:00:00')
    expect(userFacingError(err)).toBe(S.errors.practitionerUnavailable)
  })

  it('falls back to the generic sentence for an unmapped error, and logs the real one', () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
    const err = new Error('ECONNREFUSED 127.0.0.1:5433 — internal plumbing')
    const shown = userFacingError(err)
    expect(shown).toBe(S.errors.generic)
    expect(shown).not.toContain('ECONNREFUSED')
    // Hidden from the user, not discarded: debugging must still be possible. WHAT the console is
    // allowed to carry is `diagnostics/consoleSafe.test.ts`'s job — here it only has to be told.
    expect(spy).toHaveBeenCalled()
    expect(String(spy.mock.calls[0]?.[0])).toContain('errorMessage.unhandled')
  })

  it('survives a non-Error throw without rendering it', () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
    expect(userFacingError('raw string thrown')).toBe(S.errors.generic)
    expect(userFacingError(null)).toBe(S.errors.generic)
    expect(spy).toHaveBeenCalled()
  })

  it('never returns an empty string — a blank banner reads as "nothing went wrong"', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    for (const input of [new StaleWriteError('p', 1, 2), new Error('x'), undefined, 42]) {
      expect(userFacingError(input).length).toBeGreaterThan(0)
    }
  })
})
