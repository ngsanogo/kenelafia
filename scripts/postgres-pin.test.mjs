import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { ROOT } from './lib/entry.mjs'

// Tests prove nothing about a database they do not run on. Dependabot updates Dockerfiles and
// Compose files in separate pull requests and never the scripts, so the development pin had drifted.
test('every PostgreSQL image is pinned to the same version and digest', () => {
  const files = execFileSync('git', ['ls-files', '-z'], { cwd: ROOT, encoding: 'utf8' })
    .split('\0')
    .filter((f) => /(Dockerfile|\.(ya?ml|mjs|sh))$/.test(f))
  const pins = new Map()
  for (const file of files) {
    const text = readFileSync(join(ROOT, file), 'utf8')
    for (const [pin] of text.matchAll(/postgres:\d[\w.-]*@sha256:[0-9a-f]{64}/g)) {
      pins.set(pin, [...(pins.get(pin) ?? []), file])
    }
  }
  const where = [...pins].map(([pin, at]) => `${pin}\n    ${at.join('\n    ')}`).join('\n  ')

  assert.ok(pins.size > 0, 'no PostgreSQL pin found: the pattern no longer matches')
  assert.equal(pins.size, 1, `PostgreSQL pins differ:\n  ${where}`)
})
