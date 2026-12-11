import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

/**
 * Clinical service worker must not own patient doors (/legal, public home). Workbox
 * `directoryIndex: "index.html"` lets `/` match the precached clinical shell before the denylist;
 * scope `/` then traps the whole origin until site data is cleared.
 */
const VITE_CONFIG = path.resolve(import.meta.dirname, '../../vite.config.ts')

function pwaSections(): {
  registrationBlock: string
  workboxBlock: string
  manifestBlock: string
} {
  const source = readFileSync(VITE_CONFIG, 'utf8')
  const pwaAt = source.indexOf('VitePWA({')
  if (pwaAt < 0) throw new Error('VitePWA({ missing from vite.config.ts')
  const pwaBlock = source.slice(pwaAt)
  const workboxAt = pwaBlock.indexOf('workbox:')
  const manifestAt = pwaBlock.indexOf('manifest:')
  if (workboxAt < 0 || manifestAt <= workboxAt) {
    throw new Error('VitePWA workbox/manifest blocks not found in expected order')
  }
  return {
    registrationBlock: pwaBlock.slice(0, workboxAt),
    workboxBlock: pwaBlock.slice(workboxAt, manifestAt),
    manifestBlock: pwaBlock.slice(manifestAt),
  }
}

describe('clinical PWA doors', () => {
  it('registers the service worker under /pro/ (not the whole origin)', () => {
    const { registrationBlock } = pwaSections()
    expect(registrationBlock).toMatch(/scope:\s*['"]\/pro\/['"]/)
    expect(registrationBlock).not.toMatch(/scope:\s*['"]\/['"]/)
  })

  it('keeps the web manifest on the clinical door only', () => {
    const { manifestBlock } = pwaSections()
    expect(manifestBlock).toMatch(/start_url:\s*['"]\/pro\/\?source=pwa['"]/)
    expect(manifestBlock).toMatch(/scope:\s*['"]\/pro\/['"]/)
    expect(manifestBlock).not.toMatch(/scope:\s*['"]\/['"]/)
  })

  it('disables Workbox directoryIndex so / cannot resolve to clinical index.html', () => {
    const { workboxBlock } = pwaSections()
    expect(workboxBlock).toMatch(/directoryIndex:\s*null/)
    expect(workboxBlock).toMatch(/navigateFallbackDenylist:\s*\[\s*\/\^\\\/\$\//)
  })

  it('keeps the public legal pack out of the clinical navigateFallback', () => {
    const { workboxBlock } = pwaSections()
    expect(workboxBlock).toMatch(/annuaire\|legal/)
  })

  it('keeps the professionals’ page out of the clinical navigateFallback', () => {
    const { workboxBlock } = pwaSections()
    expect(workboxBlock).toMatch(/\|professionnels\)/)
  })
})
