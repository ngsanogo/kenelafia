import { describe, expect, it, vi } from 'vitest'
import { dropLegacyRootServiceWorkers } from './dropLegacyRootServiceWorkers'

describe('dropLegacyRootServiceWorkers', () => {
  it('unregisters only registrations whose scope path is /', async () => {
    const root = { scope: 'http://demo.kenelafia.localhost/', unregister: vi.fn(async () => true) }
    const pro = { scope: 'http://demo.kenelafia.localhost/pro/', unregister: vi.fn(async () => true) }
    await dropLegacyRootServiceWorkers(async () => [root, pro])
    expect(root.unregister).toHaveBeenCalledTimes(1)
    expect(pro.unregister).not.toHaveBeenCalled()
  })

  it('ignores a malformed scope and leaves other registrations alone', async () => {
    const bad = { scope: 'not-a-url', unregister: vi.fn(async () => true) }
    const pro = { scope: 'http://demo.kenelafia.localhost/pro/', unregister: vi.fn(async () => true) }
    await dropLegacyRootServiceWorkers(async () => [bad, pro])
    expect(bad.unregister).not.toHaveBeenCalled()
    expect(pro.unregister).not.toHaveBeenCalled()
  })

  it('does nothing when there are no registrations', async () => {
    await expect(dropLegacyRootServiceWorkers(async () => [])).resolves.toBeUndefined()
  })
})
