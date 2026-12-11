import { afterEach, describe, expect, it, vi } from 'vitest'
import { deterministicUuid, newUuid } from './ids'

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

describe('newUuid', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('uses crypto.randomUUID when available', () => {
    expect(newUuid()).toMatch(UUID_RE)
  })

  it('falls back to getRandomValues when randomUUID is missing', () => {
    const randomUUID = crypto.randomUUID.bind(crypto)
    vi.stubGlobal('crypto', {
      ...crypto,
      randomUUID: undefined,
      getRandomValues: crypto.getRandomValues.bind(crypto),
    })
    expect(newUuid()).toMatch(UUID_RE)
    expect(randomUUID).toBeTypeOf('function')
  })
})

describe('deterministicUuid', () => {
  it('gives the same v4-shaped id for the same parts, and another for other parts', async () => {
    const a = await deterministicUuid('site-1', 'agenda', 'user-1')
    expect(a).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
    expect(await deterministicUuid('site-1', 'agenda', 'user-1')).toBe(a)
    expect(await deterministicUuid('site-1', 'agenda', 'user-2')).not.toBe(a)
    expect(await deterministicUuid('site-2', 'agenda', 'user-1')).not.toBe(a)
  })

  it('does not confuse two ways of splitting the same characters', async () => {
    expect(await deterministicUuid('ab', 'c')).not.toBe(await deterministicUuid('a', 'bc'))
  })
})
