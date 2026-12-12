import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

/** A date field drawn by hand says nothing of the day the browser understood. */
const ALLOWED: Record<string, string> = {
  'ui/common/primitives/fields.tsx': 'DateField itself',
  'patient/IdentityForm.tsx': 'the public pages have their own fields; it writes the day under it',
  'ui/agenda/AgendaView/AgendaChrome.tsx': 'a jump: the agenda writes the day it shows',
}

describe('every typed day goes through DateField', () => {
  it('finds no other date input', () => {
    const root = new URL('../../', import.meta.url).pathname
    const files = (readdirSync(root, { recursive: true }) as string[]).filter(
      (f) => f.endsWith('.tsx') && !f.endsWith('.test.tsx'),
    )
    const drawn = files.filter((f) =>
      /['"](?:date|datetime-local)['"]/.test(
        (readFileSync(join(root, f), 'utf8').match(/type=(?:"[^"]*"|\{[^}]*\})/g) ?? []).join(' '),
      ),
    )
    expect(drawn.sort()).toEqual(Object.keys(ALLOWED).sort())
  })
})
