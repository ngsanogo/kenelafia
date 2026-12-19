import { describe, expect, it } from 'vitest'
import { trimTrailingSlashes } from './trimTrailingSlashes'

describe('trimTrailingSlashes', () => {
  it('drops trailing slashes and keeps a lone slash', () => {
    expect(trimTrailingSlashes('/pro/')).toBe('/pro')
    expect(trimTrailingSlashes('/pro///')).toBe('/pro')
    expect(trimTrailingSlashes('/')).toBe('/')
    expect(trimTrailingSlashes('/legal/cookies/')).toBe('/legal/cookies')
  })
})
