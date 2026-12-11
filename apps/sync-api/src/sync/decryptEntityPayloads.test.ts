import { describe, expect, it, vi } from 'vitest'
import { decryptEntityPayloads } from './service.js'
import * as config from '../config.js'
import { encryptPayload } from '../crypto/payloadCrypto.js'

/**
 * `requirePayloadKeyring()` re-reads up to five boot secret files + a Zod parse per call, so
 * resolving it once per row would cost thousands of syscalls before a single byte of a 500-row page
 * reached the client. The keyring is process-global boot config (site-independent, unchanged after
 * start), so one resolution serves the whole page; the per-site key is still derived per row from
 * `siteId` inside `decryptPayload`.
 *
 * Boot secrets come from `vitest.setup.ts` (`SYNC_PAYLOAD_SECRET` et al.), inline — no DB needed.
 */
describe('decryptEntityPayloads — one keyring resolution per page (#346)', () => {
  const SITE = 'site-batch-346'

  it('resolves the keyring ONCE regardless of row count, and round-trips every row', () => {
    const keyring = config.requirePayloadKeyring()
    const clear = [{ a: 1 }, { b: 'two' }, { c: true }, { d: [1, 2, 3] }, { e: null }]
    const raws = clear.map((obj) => encryptPayload(keyring, SITE, obj))

    const spy = vi.spyOn(config, 'requirePayloadKeyring')
    const out = decryptEntityPayloads(SITE, raws)

    // The whole page shares ONE keyring resolution — the per-row cost is gone. Oracle: resolving
    // inside the map would make this the row count instead.
    expect(spy).toHaveBeenCalledTimes(1)
    // ...and decryption is byte-for-byte unchanged: every row round-trips.
    expect(out).toEqual(clear)
    spy.mockRestore()
  })

  it('still throws on the first row that will not decrypt (fail-loud contract preserved)', () => {
    // A row that is not an envelope must throw, never be silently dropped — see the function's doc
    // comment. One bad row fails the whole page, loudly.
    expect(() => decryptEntityPayloads(SITE, [{ not: 'an-envelope' }])).toThrow(/not encrypted at rest/)
  })
})
