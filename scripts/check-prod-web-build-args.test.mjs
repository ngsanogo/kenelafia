/**
 * Production web image must not bake draft/demo clinical content by default.
 * Reads ARG defaults from apps/web/Dockerfile — a flipped default fails this suite.
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, it } from 'node:test'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const dockerfile = readFileSync(join(root, 'apps/web/Dockerfile'), 'utf8')

function argDefault(name) {
  const re = new RegExp(`^ARG ${name}=(.*)$`, 'm')
  const m = re.exec(dockerfile)
  assert.ok(m, `ARG ${name} missing from apps/web/Dockerfile`)
  return m[1].trim()
}

describe('production web Dockerfile ARG defaults', () => {
  it('keeps demo and draft clinical boots off', () => {
    assert.equal(argDefault('VITE_DEMO_BOOTSTRAP'), 'false')
    assert.equal(argDefault('VITE_ALLOW_DRAFT_CONTENT'), 'false')
    assert.equal(argDefault('VITE_E2E_ENROLLMENT'), 'false')
  })

  it('ships with decision support off', () => {
    assert.equal(argDefault('VITE_DISABLE_CLINICAL_SAFETY'), 'true')
  })
})
