/** Sabotage tests for `inspect()` / `run()` — same code path as `pnpm licenses:check`. */
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import {
  POLICY_PATH,
  inspect,
  partitionScopes,
  run,
  satisfiesSpdx,
  spdxIds,
  validatePolicy,
} from './check-licenses.mjs'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')

/** Minimal policy shape for fixtures. */
function basePolicy() {
  return {
    production: { allow: ['MIT', 'Apache-2.0'], rationale: {}, exceptions: [] },
    development: { allow: ['MIT', 'Apache-2.0', 'WTFPL'], rationale: {}, exceptions: [] },
    denied: [
      { pattern: 'AGPL-*', reason: 'network copyleft' },
      { pattern: 'SEE LICENSE IN *', reason: 'unclassifiable custom text' },
      { pattern: 'UNLICENSED', reason: 'no grant' },
    ],
  }
}

const pkg = (name, license, versions = ['1.0.0']) => ({ name, license, versions })

/** Judge one package as production (present in both lists) or development (only in `all`). */
function judge(license, { scope = 'production', policy = basePolicy(), name = 'demo' } = {}) {
  const p = pkg(name, license)
  const prod = scope === 'production' ? [p] : []
  return inspect({ policy, prod, all: [p, pkg('always-prod', 'MIT')] })
}

describe('satisfiesSpdx — expression semantics', () => {
  const allow = (id) => ['MIT', 'Apache-2.0'].includes(id)

  it('accepts a bare allowed id and refuses an unlisted one', () => {
    assert.equal(satisfiesSpdx('MIT', allow), true)
    assert.equal(satisfiesSpdx('AGPL-3.0-only', allow), false)
  })

  it('accepts an OR expression when ONE operand is allowed', () => {
    assert.equal(satisfiesSpdx('(MIT OR AGPL-3.0-only)', allow), true)
    assert.equal(satisfiesSpdx('(GPL-2.0-only OR AGPL-3.0-only)', allow), false)
  })

  it('requires EVERY operand of an AND expression', () => {
    assert.equal(satisfiesSpdx('(MIT AND Apache-2.0)', allow), true)
    assert.equal(satisfiesSpdx('(MIT AND AGPL-3.0-only)', allow), false)
  })

  it('does not let an allowed licence smuggle in a WITH exception', () => {
    // `WITH` changes terms — not covered by bare Apache-2.0 on the allowlist.
    assert.equal(satisfiesSpdx('Apache-2.0 WITH LLVM-exception', allow), false)
    assert.equal(satisfiesSpdx('Apache-2.0', allow), true)
  })

  it('treats an unparseable string as one opaque id, so it fails closed', () => {
    assert.equal(satisfiesSpdx('Totally Made Up 1.0', allow), false)
  })

  it('lists the ids an expression mentions, for the refusal message only', () => {
    assert.deepEqual(spdxIds('(MIT OR AGPL-3.0-only)'), ['MIT', 'AGPL-3.0-only'])
  })
})

describe('inspect — an unreviewed licence family fails, a reviewed one passes', () => {
  it('passes a package whose licence is on the production allowlist', () => {
    assert.deepEqual(judge('MIT').violations, [])
  })

  it('FAILS a production package carrying a family nobody allowed', () => {
    const { violations } = judge('GPL-3.0-only')
    assert.equal(violations.length, 1)
    assert.equal(violations[0].scope, 'production')
    assert.match(violations[0].reason, /not on the production allowlist/)
  })

  it('FAILS a denied family and quotes the recorded reason', () => {
    const { violations } = judge('AGPL-3.0-only', { scope: 'development' })
    assert.equal(violations.length, 1)
    assert.match(violations[0].reason, /denied by policy \("AGPL-\*"\): network copyleft/)
  })

  it('FAILS npm\'s "no licence granted" marker', () => {
    assert.match(judge('UNLICENSED').violations[0].reason, /denied by policy/)
  })

  it('FAILS a custom licence text no automatic check can classify', () => {
    assert.match(judge('SEE LICENSE IN LICENSE.md').violations[0].reason, /denied by policy/)
  })

  it('does not let the "SEE LICENSE IN *" pattern over-match a real id', () => {
    // Glob must not treat spaces in `SEE LICENSE IN *` as wildcards.
    const policy = basePolicy()
    policy.production.allow.push('SEExLICENSEyINz')
    assert.deepEqual(judge('SEExLICENSEyINz', { policy }).violations, [])
  })
})

describe('inspect — the two scopes are judged by their own allowlist', () => {
  it('accepts in development a family only the development allowlist carries', () => {
    assert.deepEqual(judge('WTFPL', { scope: 'development' }).violations, [])
  })

  it('REFUSES the same family when the package ships in production', () => {
    const { violations } = judge('WTFPL', { scope: 'production' })
    assert.equal(violations.length, 1)
    assert.equal(violations[0].scope, 'production')
  })
})

describe('partitionScopes — dev is what the shipped tree does not contain', () => {
  it('judges a package present in both inventories as production only', () => {
    const p = pkg('shared', 'MIT')
    const { production, development } = partitionScopes([p], [p])
    assert.equal(production.length, 1)
    assert.equal(development.length, 0)
  })

  it('splits a package that ships at one version and is dev-only at another', () => {
    const shipped = { name: 'dual', license: 'MIT', versions: ['1.0.0'] }
    const both = { name: 'dual', license: 'MIT', versions: ['1.0.0', '2.0.0'] }
    const { development } = partitionScopes([shipped], [both])
    assert.deepEqual(development, [{ name: 'dual', license: 'MIT', versions: ['2.0.0'] }])
  })
})

describe('inspect — exceptions are narrow, and they expire', () => {
  function withException(extra = {}) {
    const policy = basePolicy()
    policy.development.exceptions.push({
      packages: '@img/sharp-libvips-*',
      license: 'LGPL-3.0-or-later',
      reason: 'build-time only, shipped in no image',
      record: '',
      ...extra,
    })
    return policy
  }

  it('accepts the exact package/licence pair the exception names', () => {
    const { violations } = judge('LGPL-3.0-or-later', {
      scope: 'development',
      policy: withException(),
      name: '@img/sharp-libvips-darwin-arm64',
    })
    assert.deepEqual(violations, [])
  })

  it('still refuses the SAME licence on a package the exception does not name', () => {
    const { violations } = judge('LGPL-3.0-or-later', {
      scope: 'development',
      policy: withException(),
      name: 'some-other-library',
    })
    assert.equal(violations.length, 1)
  })

  it('still refuses a DIFFERENT licence on the package the exception names', () => {
    const { violations } = judge('GPL-3.0-only', {
      scope: 'development',
      policy: withException(),
      name: '@img/sharp-libvips-darwin-arm64',
    })
    assert.equal(violations.length, 1)
  })

  it('does NOT let an exception outvote a denied family', () => {
    const policy = withException({ packages: 'evil-*', license: 'AGPL-3.0-only' })
    const { violations } = judge('AGPL-3.0-only', {
      scope: 'development',
      policy,
      name: 'evil-tool',
    })
    assert.equal(violations.length, 1)
    assert.match(violations[0].reason, /denied by policy/)
  })

  it('flags that same exception in the policy itself, not only at run time', () => {
    const policy = withException({ packages: 'evil-*', license: 'AGPL-3.0-only' })
    assert.match(validatePolicy(policy).problems.join('\n'), /Denial outranks an exception/)
  })

  it('reports an exception that matches no installed package, so it cannot rot', () => {
    const { unusedExceptions } = judge('MIT', {
      scope: 'development',
      policy: withException(),
      name: 'unrelated',
    })
    assert.equal(unusedExceptions.length, 1)
    assert.equal(unusedExceptions[0].packages, '@img/sharp-libvips-*')
  })
})

describe('validatePolicy — an unreadable policy is a failure, never a default', () => {
  it('accepts the committed policy', () => {
    const raw = JSON.parse(readFileSync(join(root, POLICY_PATH), 'utf8'))
    assert.deepEqual(validatePolicy(raw).problems, [])
  })

  it('refuses a permission that a deny pattern can never let through', () => {
    const policy = basePolicy()
    policy.production.allow.push('AGPL-3.0-only')
    assert.match(validatePolicy(policy).problems.join('\n'), /a permission that can never apply/)
  })

  it('refuses an exception with no reason a reviewer could read', () => {
    const policy = basePolicy()
    policy.development.exceptions.push({
      packages: 'x-*',
      license: 'LGPL-3.0-or-later',
      reason: '',
      record: '',
    })
    assert.match(validatePolicy(policy).problems.join('\n'), /needs a non-empty "reason"/)
  })

  it('refuses a rationale that explains a permission no longer granted', () => {
    const policy = basePolicy()
    policy.production.rationale = { 'MPL-2.0': 'file-level copyleft' }
    assert.match(validatePolicy(policy).problems.join('\n'), /which is not in production\.allow/)
  })

  it('refuses a policy missing a scope entirely', () => {
    const policy = basePolicy()
    delete policy.development
    assert.match(validatePolicy(policy).problems.join('\n'), /missing "development" scope/)
  })
})

describe('run — the committed policy against an injected tree', () => {
  const grouped = (obj) => JSON.stringify(obj)

  it('refuses an empty inventory instead of certifying a tree with no packages', () => {
    const result = run({ cwd: root, fetch: () => grouped({}) })
    assert.match(result.problems.join('\n'), /empty dependency inventory/)
  })

  it('goes red on a package the committed policy does not allow', () => {
    const result = run({
      cwd: root,
      fetch: ({ prod }) =>
        grouped(
          prod
            ? { MIT: [{ name: 'ok', versions: ['1.0.0'] }] }
            : {
                MIT: [{ name: 'ok', versions: ['1.0.0'] }],
                'AGPL-3.0-only': [{ name: 'bad', versions: ['2.0.0'] }],
              },
        ),
    })
    assert.equal(result.violations.length, 1)
    assert.equal(result.violations[0].name, 'bad')
  })

  it('goes green on a tree whose licences the committed policy allows', () => {
    // Committed policy exception for libvips must appear in the fixture or unusedExceptions fires.
    const result = run({
      cwd: root,
      fetch: ({ prod }) =>
        grouped(
          prod
            ? { MIT: [{ name: 'ok', versions: ['1.0.0'] }] }
            : {
                MIT: [{ name: 'ok', versions: ['1.0.0'] }],
                'LGPL-3.0-or-later': [{ name: '@img/sharp-libvips-linux-x64', versions: ['1.2.3'] }],
              },
        ),
    })
    assert.deepEqual(result.problems, [])
    assert.deepEqual(result.violations, [])
    assert.deepEqual(result.unusedExceptions, [])
  })

  it('refuses that same libvips licence on a package the exception does not cover', () => {
    const result = run({
      cwd: root,
      fetch: ({ prod }) =>
        grouped(
          prod
            ? { MIT: [{ name: 'ok', versions: ['1.0.0'] }] }
            : {
                MIT: [{ name: 'ok', versions: ['1.0.0'] }],
                'LGPL-3.0-or-later': [
                  { name: '@img/sharp-libvips-linux-x64', versions: ['1.2.3'] },
                  { name: 'some-lgpl-tool', versions: ['4.0.0'] },
                ],
              },
        ),
    })
    assert.equal(result.violations.length, 1)
    assert.equal(result.violations[0].name, 'some-lgpl-tool')
  })
})
