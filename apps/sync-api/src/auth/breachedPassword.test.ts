import { afterEach, describe, expect, it } from 'vitest'
import { assertPasswordNotBreached, hibpRangeHit, setHibpFetchForTests } from './breachedPassword.js'

describe('breachedPassword', () => {
  afterEach(() => {
    setHibpFetchForTests(null)
  })

  it('refuses the offline deny-list without calling HIBP', async () => {
    let called = 0
    setHibpFetchForTests(async () => {
      called += 1
      return new Response('', { status: 500 })
    })
    const verdict = await assertPasswordNotBreached('password1234')
    expect(verdict).toEqual({
      ok: false,
      code: 'auth.password_breached',
      reason: 'offline-list',
    })
    expect(called).toBe(0)
  })

  it('refuses when HIBP reports the suffix', async () => {
    // Must pass the offline deny-list so the HIBP path is the one that refuses.
    const password = 'CorrectHorseBatteryStaple9!'
    process.env.KENELAFIA_HIBP = '1'
    setHibpFetchForTests(async (input) => {
      const url = String(input)
      expect(url).toMatch(/\/range\/[0-9A-F]{5}$/)
      const prefix = url.slice(-5)
      const { createHash } = await import('node:crypto')
      const digest = createHash('sha1').update(password, 'utf8').digest('hex').toUpperCase()
      expect(digest.startsWith(prefix)).toBe(true)
      const suffix = digest.slice(5)
      return new Response(`${suffix}:12\nDEADBEEFDEADBEEFDEADBEEFDEADBEEFDEAD:1\n`, {
        status: 200,
      })
    })
    try {
      const verdict = await assertPasswordNotBreached(password)
      expect(verdict).toEqual({ ok: false, code: 'auth.password_breached', reason: 'hibp' })
    } finally {
      delete process.env.KENELAFIA_HIBP
    }
  })

  it('allows a strong password when HIBP says clean', async () => {
    process.env.KENELAFIA_HIBP = '1'
    setHibpFetchForTests(
      async () => new Response('DEADBEEFDEADBEEFDEADBEEFDEADBEEFDEAD:1\n', { status: 200 }),
    )
    try {
      const verdict = await assertPasswordNotBreached('Tr0ub4dor&3xx')
      expect(verdict).toEqual({ ok: true })
    } finally {
      delete process.env.KENELAFIA_HIBP
    }
  })

  it('does not refuse when HIBP is unreachable (offline-first floor already ran)', async () => {
    process.env.KENELAFIA_HIBP = '1'
    setHibpFetchForTests(async () => {
      throw new Error('network down')
    })
    try {
      const hit = await hibpRangeHit('Tr0ub4dor&3xx')
      expect(hit).toBeNull()
      const verdict = await assertPasswordNotBreached('Tr0ub4dor&3xx')
      expect(verdict).toEqual({ ok: true })
    } finally {
      delete process.env.KENELAFIA_HIBP
    }
  })
})
