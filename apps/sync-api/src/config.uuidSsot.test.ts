import { readdirSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { isUuidV4 } from '@kenelafia/api-contract'

/**
 * Pins `isUuidV4` from `@kenelafia/api-contract` as the only UUID-v4 check under `apps/sync-api/src`
 * (strict v4; v1 would leak MAC/clock on ids that gate Art.17 erasure, attachments and audit).
 */

/** A v4 UUID, as `newUuid()` / `randomUUID()` produce. */
const V4 = '11111111-1111-4111-8111-111111111111'
/** A v1 UUID (version nibble `1`) — must stay rejected. */
const V1 = '11111111-1111-1111-8111-111111111111'
const NIL = '00000000-0000-0000-0000-000000000000'

/** Strip comments so historical regex text in docs does not count as an inlined validator. */
function stripComments(src: string): string {
  return src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '')
}

/** Opening of any UUID-shaped regex literal — one hit means an inlined validator. */
const UUID_REGEX_SIGNATURE = '[0-9a-f]{8}'

function tsSourceFiles(dir: string): string[] {
  return readdirSync(dir, { recursive: true, encoding: 'utf8' })
    .filter((p) => p.endsWith('.ts') && !p.endsWith('.d.ts') && !p.endsWith('.test.ts'))
    .map((p) => `${dir}/${p}`)
}

describe('UUID-v4 validator is a single, strict source (#352)', () => {
  it('the validator the server imports enforces v4 strictly — rejects v1 and the nil UUID', () => {
    expect(isUuidV4(V4)).toBe(true)
    // Passing for V1 means a laxer copy is gating PHI ids again.
    expect(isUuidV4(V1)).toBe(false)
    expect(isUuidV4(NIL)).toBe(false)
  })

  it('no file under apps/sync-api/src inlines a UUID regex — the contract owns the only one', () => {
    const srcRoot = fileURLToPath(new URL('.', import.meta.url)).replace(/\/$/, '')
    const offenders = tsSourceFiles(srcRoot).filter((file) =>
      stripComments(readFileSync(file, 'utf8')).includes(UUID_REGEX_SIGNATURE),
    )
    expect(
      offenders,
      `these files inline a UUID regex instead of importing isUuidV4 from @kenelafia/api-contract:\n` +
        offenders.map((f) => `  ${f.slice(srcRoot.length + 1)}`).join('\n'),
    ).toEqual([])
  })
})
