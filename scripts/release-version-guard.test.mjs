import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { verifyRelease } from './release-version-guard.mjs'

function checkoutAt(version) {
  const cwd = mkdtempSync(join(tmpdir(), 'release-guard-'))
  writeFileSync(join(cwd, 'package.json'), JSON.stringify({ name: 'x', version }))
  return cwd
}

test('lets a release through when package.json already names its version', async (t) => {
  const cwd = checkoutAt('0.2.0')
  t.after(() => rmSync(cwd, { recursive: true, force: true }))
  await assert.doesNotReject(verifyRelease({}, { cwd, nextRelease: { version: '0.2.0' } }))
})

test('refuses a release package.json does not name, and says which version to set', async (t) => {
  const cwd = checkoutAt('0.1.0')
  t.after(() => rmSync(cwd, { recursive: true, force: true }))
  await assert.rejects(verifyRelease({}, { cwd, nextRelease: { version: '0.2.0' } }), {
    message: /This release is 0\.2\.0 but package\.json says 0\.1\.0: set "version": "0\.2\.0"/,
  })
})
