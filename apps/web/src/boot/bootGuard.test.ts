// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { BOOT_TEXT } from '@kenelafia/i18n/boot'
import { BOOT_RETRY_KEY, BOOT_RETRY_WINDOW_MS, boot, type BootDeps } from './bootGuard'

const NOW = Date.UTC(2026, 9, 12, 8, 0, 0)

function memoryStorage(initial: Record<string, string> = {}) {
  const items = new Map(Object.entries(initial))
  return {
    getItem: (key: string) => items.get(key) ?? null,
    setItem: (key: string, value: string) => void items.set(key, value),
    removeItem: (key: string) => void items.delete(key),
    items,
  }
}

function page(overrides: Partial<BootDeps> = {}) {
  const root = document.createElement('div')
  document.body.replaceChildren(root)
  const storage = memoryStorage()
  const deps: BootDeps = {
    reload: vi.fn(),
    now: () => NOW,
    storage,
    root,
    locale: () => 'fr',
    ...overrides,
  }
  return { deps, root, storage }
}

const cannotLoad = () => Promise.reject(new TypeError('Failed to fetch dynamically imported module'))

afterEach(() => {
  document.body.replaceChildren()
})

describe('the boot guard of a page', () => {
  it('starts the page, and forgets an earlier automatic reload once it has', async () => {
    const { deps, root, storage } = page()
    storage.setItem(BOOT_RETRY_KEY, String(NOW - 1000))
    const load = vi.fn(async () => undefined)

    await boot(load, deps)

    expect(load).toHaveBeenCalledOnce()
    expect(deps.reload).not.toHaveBeenCalled()
    expect(storage.items.has(BOOT_RETRY_KEY)).toBe(false)
    expect(root.childElementCount).toBe(0)
  })

  it('reloads once by itself when the page’s code cannot load', async () => {
    const { deps, root, storage } = page()

    await boot(cannotLoad, deps)

    expect(deps.reload).toHaveBeenCalledOnce()
    expect(storage.getItem(BOOT_RETRY_KEY)).toBe(String(NOW))
    expect(root.childElementCount).toBe(0)
  })

  it('says so, with a button, when it fails again right after that reload', async () => {
    const { deps, root, storage } = page()
    storage.setItem(BOOT_RETRY_KEY, String(NOW - BOOT_RETRY_WINDOW_MS + 1000))

    await boot(cannotLoad, deps)

    expect(deps.reload).not.toHaveBeenCalled()
    expect(root.querySelector('[role="alert"]')?.textContent).toBe(BOOT_TEXT.fr.failed)
    const retry = root.querySelector('button')
    expect(retry?.textContent).toBe(BOOT_TEXT.fr.retry)
    retry?.click()
    expect(deps.reload).toHaveBeenCalledOnce()
    expect(storage.items.has(BOOT_RETRY_KEY)).toBe(false)
  })

  it('reloads by itself again for an outage long after the last one', async () => {
    const { deps, storage } = page()
    storage.setItem(BOOT_RETRY_KEY, String(NOW - BOOT_RETRY_WINDOW_MS - 1000))

    await boot(cannotLoad, deps)

    expect(deps.reload).toHaveBeenCalledOnce()
  })

  it('never reloads on its own without storage, which could loop: it says so at once', async () => {
    const { deps, root } = page({ storage: null, locale: () => 'en' })

    await boot(cannotLoad, deps)

    expect(deps.reload).not.toHaveBeenCalled()
    expect(root.querySelector('[role="alert"]')?.textContent).toBe(BOOT_TEXT.en.failed)
  })
})
