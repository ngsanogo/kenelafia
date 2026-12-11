import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { QUIET_CATCH_ALLOWLIST } from './quietCatch'

const WEB_SRC = join(__dirname, '..', '..')

/** Walk `apps/web/src` for `.ts`/`.tsx` call sites of `quietCatch('…')`. */
function collectQuietCatchContexts(root: string): { file: string; context: string }[] {
  const hits: { file: string; context: string }[] = []
  const stack = [root]
  while (stack.length > 0) {
    const dir = stack.pop()!
    for (const ent of readdirSync(dir, { withFileTypes: true })) {
      if (
        ent.name === 'node_modules' ||
        ent.name.endsWith('.test.ts') ||
        ent.name.endsWith('.test.tsx')
      ) {
        continue
      }
      const path = join(dir, ent.name)
      if (ent.isDirectory()) {
        stack.push(path)
        continue
      }
      if (!/\.tsx?$/.test(ent.name)) continue
      const text = readFileSync(path, 'utf8')
      const re = /quietCatch\(\s*['"]([^'"]+)['"]\s*\)/g
      let m: RegExpExecArray | null
      while ((m = re.exec(text)) !== null) {
        hits.push({ file: path.slice(WEB_SRC.length + 1), context: m[1] })
      }
    }
  }
  return hits
}

describe('quietCatch allowlist (clinical panels must not soft-fail)', () => {
  it('every call-site context is allowlisted', () => {
    const hits = collectQuietCatchContexts(WEB_SRC)
    expect(hits.length).toBeGreaterThan(0)
    const allowed = new Set<string>(QUIET_CATCH_ALLOWLIST)
    const offenders = hits.filter((h) => !allowed.has(h.context))
    expect(offenders, JSON.stringify(offenders, null, 2)).toEqual([])
  })

  it('allowlist has no unused entries (dead soft-fail contexts)', () => {
    const used = new Set(collectQuietCatchContexts(WEB_SRC).map((h) => h.context))
    const unused = QUIET_CATCH_ALLOWLIST.filter((c) => !used.has(c))
    expect(unused, `unused quietCatch contexts: ${unused.join(', ')}`).toEqual([])
  })
})
