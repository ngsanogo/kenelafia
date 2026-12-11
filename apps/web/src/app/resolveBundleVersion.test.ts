import { describe, expect, it } from 'vitest'
import { resolveBundleVersion } from './resolveBundleVersion'

describe('resolveBundleVersion', () => {
  it('prefers a non-empty APP_VERSION stamp and strips a leading v', () => {
    expect(
      resolveBundleVersion({
        stamped: 'v1.2.3',
        gitTag: 'v9.9.9',
        packageVersion: '0.1.0',
      }),
    ).toBe('1.2.3')
  })

  it('falls back to the nearest git tag before package.json (lag window)', () => {
    expect(
      resolveBundleVersion({
        stamped: '  ',
        gitTag: 'v0.36.0',
        packageVersion: '0.35.1',
      }),
    ).toBe('0.36.0')
  })

  it('falls back to package.json when no stamp and no tag', () => {
    expect(
      resolveBundleVersion({
        stamped: null,
        gitTag: null,
        packageVersion: '0.35.1',
      }),
    ).toBe('0.35.1')
  })
})
