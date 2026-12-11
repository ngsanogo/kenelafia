import { describe, expect, it } from 'vitest'
import { publicDirectoryShowcaseEnabled } from './publicShowcase.js'

describe('publicDirectoryShowcaseEnabled', () => {
  it('is on when PUBLIC_DIRECTORY_SHOWCASE=true', () => {
    expect(
      publicDirectoryShowcaseEnabled({
        PUBLIC_DIRECTORY_SHOWCASE: 'true',
        CORS_ORIGIN: 'https://demo.kenelafia.example',
      }),
    ).toBe(true)
  })

  it('is off by default, including on the local demo secrets path', () => {
    expect(
      publicDirectoryShowcaseEnabled({
        PUBLIC_DIRECTORY_SHOWCASE: undefined,
        SYNC_ACCEPT_DEMO_SECRETS: 'true',
        CORS_ORIGIN: 'http://demo.kenelafia.localhost',
      }),
    ).toBe(false)
    expect(
      publicDirectoryShowcaseEnabled({
        CORS_ORIGIN: 'https://kenelafia.example',
      }),
    ).toBe(false)
  })
})
