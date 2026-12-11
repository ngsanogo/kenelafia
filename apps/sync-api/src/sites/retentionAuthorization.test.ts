/**
 * The refusal is the feature, so the refusal is what these tests are about.
 *
 * A guard that only ever proves its happy path is a known false-green pattern:
 * a check verified in one direction shipped the mirror-image bug (the TLS `-r` case), and a
 * fail-closed component can be "correctly refusing" while the nominal path is broken. So every
 * refusal below has an acceptance beside it.
 *
 * `retentionPurgeAuthorization` takes the environment as an argument precisely so both branches are
 * reachable here without mutating `process.env` — a test that has to delete a global to reach the
 * dangerous branch tends not to be written.
 */
import { describe, expect, it } from 'vitest'
import {
  RETENTION_LEGAL_BASIS_VAR,
  retentionPurgeAuthorization,
  retentionRefusalMessage,
  type RetentionWindowVar,
} from './retentionAuthorization.js'

const WINDOWS: RetentionWindowVar[] = ['TOMBSTONE_RETENTION_DAYS', 'SITE_OFFBOARDING_RETENTION_DAYS']

/** A basis that reads like something counsel actually said. */
const REAL_BASIS = 'Art. L1111-7 CSP, 20 years — memo from counsel 2026-08-08'

describe.each(WINDOWS)('%s', (windowVar) => {
  it('authorises the sweep when the window and its legal basis are both stated', () => {
    const auth = retentionPurgeAuthorization(
      { [windowVar]: '7300', [RETENTION_LEGAL_BASIS_VAR]: REAL_BASIS },
      windowVar,
    )
    expect(auth).toEqual({ authorized: true, days: 7300, legalBasis: REAL_BASIS })
  })

  it('refuses when the window was never set — the state EVERY deployment was in', () => {
    const auth = retentionPurgeAuthorization({ [RETENTION_LEGAL_BASIS_VAR]: REAL_BASIS }, windowVar)
    expect(auth).toEqual({ authorized: false, reason: 'window_unset' })
  })

  it.each(['', '   ', '\t'])(
    'refuses a BLANK window (%j) rather than reading it as zero — Compose sends `${VAR:-}` as ""',
    (blank) => {
      // The trap this repo already paid for once: `Number('')` is 0, and 0 on a destruction window
      // means "purge everything at the next sweep". Silence must never become the most destructive
      // possible instruction.
      const auth = retentionPurgeAuthorization(
        { [windowVar]: blank, [RETENTION_LEGAL_BASIS_VAR]: REAL_BASIS },
        windowVar,
      )
      expect(auth).toEqual({ authorized: false, reason: 'window_unset' })
    },
  )

  it.each(['not-a-number', '30d', '-1', 'NaN'])('refuses an unusable window (%j)', (bad) => {
    const auth = retentionPurgeAuthorization(
      { [windowVar]: bad, [RETENTION_LEGAL_BASIS_VAR]: REAL_BASIS },
      windowVar,
    )
    expect(auth).toEqual({ authorized: false, reason: 'window_invalid' })
  })

  it('refuses a stated window with NO legal basis — a number with no source is still a guess', () => {
    const auth = retentionPurgeAuthorization({ [windowVar]: '30' }, windowVar)
    expect(auth).toEqual({ authorized: false, reason: 'legal_basis_unset' })
  })

  it.each(['TODO', 'todo (legal)', 'TBD', 'n/a', 'NA', '?', 'unknown', 'none', '  tbd  '])(
    'refuses the placeholder %j pasted in to silence the refusal',
    (placeholder) => {
      // `retention-policy.md` literally contains `TODO (legal)`, so this is the string a hurried
      // operator will reach for. A fail-closed check that a copy-paste disarms is a formality.
      const auth = retentionPurgeAuthorization(
        { [windowVar]: '30', [RETENTION_LEGAL_BASIS_VAR]: placeholder },
        windowVar,
      )
      expect(auth).toEqual({ authorized: false, reason: 'legal_basis_placeholder' })
    },
  )

  it('honours an explicit ZERO — "purge at the next sweep" is a real, deliberate choice', () => {
    // Distinct from blank on purpose: refusing 0 too would make the module unable to express an
    // operator who genuinely wants immediate purge, and they would work around it with `0.0001`.
    const auth = retentionPurgeAuthorization(
      { [windowVar]: '0', [RETENTION_LEGAL_BASIS_VAR]: REAL_BASIS },
      windowVar,
    )
    expect(auth).toEqual({ authorized: true, days: 0, legalBasis: REAL_BASIS })
  })

  it('reads only ITS OWN window, so authorising one sweep cannot authorise the other', () => {
    const other = WINDOWS.find((w) => w !== windowVar)
    if (!other) throw new Error('expected two windows')
    const auth = retentionPurgeAuthorization(
      { [other]: '30', [RETENTION_LEGAL_BASIS_VAR]: REAL_BASIS },
      windowVar,
    )
    expect(auth).toEqual({ authorized: false, reason: 'window_unset' })
  })
})

describe('retentionRefusalMessage', () => {
  it.each(['window_unset', 'window_invalid', 'legal_basis_unset', 'legal_basis_placeholder'] as const)(
    'names the variable and a remedy for %s',
    (reason) => {
      const msg = retentionRefusalMessage('TOMBSTONE_RETENTION_DAYS', reason)
      // An operator meets this text at the moment a sweep declines. A bare code tells them nothing
      // they can act on (state the variable, the consequence and the remedy).
      expect(msg).toContain('TOMBSTONE_RETENTION_DAYS')
      expect(msg).toContain(RETENTION_LEGAL_BASIS_VAR)
      expect(msg).toContain('retention-policy.md')
    },
  )

  it('says plainly that nothing is destroyed, so the state does not read as data loss', () => {
    expect(retentionRefusalMessage('TOMBSTONE_RETENTION_DAYS', 'window_unset')).toContain(
      'no patient data will be destroyed',
    )
  })
})
