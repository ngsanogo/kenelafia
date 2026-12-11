/**
 * Test environment bootstrap (Vitest, Node). `fake-indexeddb/auto` gives Dexie an in-memory IDB.
 */
// Fast KDF under Vitest only. Must be set before any test calls hashPassword/wrapDek.
// Do NOT set this in vite.config.ts — that file also loads for production builds.
process.env.KENELAFIA_FAST_KDF ??= '1'

import { afterEach, vi } from 'vitest'
import 'fake-indexeddb/auto'

if (typeof globalThis.structuredClone !== 'function') {
  throw new Error('structuredClone missing: Node >= 18 required for tests.')
}
if (!globalThis.crypto?.subtle || typeof globalThis.crypto.randomUUID !== 'function') {
  throw new Error('Web Crypto (subtle + randomUUID) missing: Node >= 20 required for tests.')
}

/**
 * DOM teardown between render tests. Testing Library auto-cleanup needs Vitest `globals`, which we
 * do not use — without this, renders stack in `document.body` across tests in a file.
 */
if (typeof document !== 'undefined') {
  const { cleanup, configure } = await import('@testing-library/react')
  afterEach(cleanup)

  // Lazy module screens need more than the default 1 s `findBy*` wait (§3.8).
  configure({ asyncUtilTimeout: 5_000 })
}

/** Same longer default for `vi.waitFor` (explicit timeout/interval still wins). */
const waitFor = vi.waitFor.bind(vi)
vi.waitFor = (callback, options) =>
  waitFor(callback, typeof options === 'number' ? options : { timeout: 5_000, ...options })
