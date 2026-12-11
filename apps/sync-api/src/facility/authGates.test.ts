import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { ROLE_PERMISSIONS } from '@kenelafia/api-contract'

/**
 * Every route must gate on the PERMISSION that names its act, never on a hand-written role list:
 * a role literal is easy to miss in one folder while the guard reads another, and easy to drift
 * from the RBAC table it is supposed to mirror. So the guard reads every production source of the
 * server, not one folder: any role literal in live code is a failure, whichever shape it takes (a
 * Set, a `===`, a `.includes`, a default).
 *
 * Comments are stripped first, so a role name that appears only in a comment does not trip it —
 * only live code counts. A role the code genuinely needs as data comes from the contract
 * (`FIRST_ACCOUNT_ROLE`), never as a literal here.
 */
function stripComments(src: string): string {
  return src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1')
}

const SRC = fileURLToPath(new URL('..', import.meta.url))

function productionSources(dir: string): string[] {
  const out: string[] = []
  for (const name of readdirSync(dir)) {
    const path = join(dir, name)
    if (statSync(path).isDirectory()) out.push(...productionSources(path))
    else if (name.endsWith('.ts') && !name.endsWith('.test.ts')) out.push(path)
  }
  return out
}

/**
 * Test fixtures — and the demo showcase's fictional clinicians — seed accounts by job on
 * purpose; they decide no access.
 */
const FIXTURES = new Set(['testSupport.ts', 'sync/testHelpers.ts', 'demo/demoShowcase.ts'])

const SOURCES = productionSources(SRC)
  .map((path) => ({ path, file: relative(SRC, path).split('\\').join('/') }))
  .filter(({ file }) => !FIXTURES.has(file))

describe('server auth gates (#337)', () => {
  const roleNames = Object.keys(ROLE_PERMISSIONS)

  it('reads every route folder, the verification desk included', () => {
    const files = SOURCES.map((s) => s.file)
    for (const routes of [
      'facility/routes.ts',
      'verification/routes.ts',
      'sync/routes.ts',
      'ecosystem/routes.ts',
      'platform/routes.ts',
      'data/routes.ts',
      'fhir/routes.ts',
      'booking/routes.ts',
    ]) {
      expect(files).toContain(routes)
    }
  })

  it.each(SOURCES.map((s) => [s.file, s.path] as const))(
    '%s names no role literal in live code — it gates on permissions',
    (file, path) => {
      const code = stripComments(readFileSync(path, 'utf8'))
      for (const role of roleNames) {
        // A role name only ever belongs in a comment here; in code it means an authorization
        // decision is being made from a role literal instead of a permission.
        expect(code, `${file} uses the role literal '${role}' in live code`).not.toContain(`'${role}'`)
      }
      // And the artifacts of the old model must be gone entirely.
      expect(code).not.toContain('ADMIN_ROLES')
      expect(code).not.toContain('isAdminRole')
    },
  )

  it('sees a role literal when one is there (a blind guard would pass on anything)', () => {
    const planted = stripComments(
      "// 'Physician' in a comment is history\nconst ok = role === 'Physician' || role === 'Midwife'\n",
    )
    expect(planted).toContain(`'Physician'`)
    expect(stripComments("// only 'Physician' in a comment\n")).not.toContain(`'Physician'`)
  })

  it('routes enforce acts through permissions the SSOT actually grants', () => {
    // Every permission a route gates on must be a real Permission the SSOT grants to someone — a
    // typo like 'setting:write' would fail closed forever and nobody would notice.
    const grantable = new Set(Object.values(ROLE_PERMISSIONS).flat())
    const gated = SOURCES.flatMap(({ path }) =>
      [
        ...stripComments(readFileSync(path, 'utf8')).matchAll(/requirePermission\(c,\s*'([^']+)'\)/g),
      ].map((m) => m[1]),
    )
    expect(gated.length).toBeGreaterThanOrEqual(10)
    for (const p of gated) expect(grantable, `gate on unknown permission '${p}'`).toContain(p)
    // The verification desk is one of them.
    expect(gated).toContain('verification:deposit')
  })
})
