import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import assert from 'node:assert/strict'
import { test } from 'node:test'

const script = fileURLToPath(
  new URL('../apps/web/docker-entrypoint.d/40-app-config.sh', import.meta.url),
)

function generate(locale) {
  const dir = mkdtempSync(join(tmpdir(), 'app-config-'))
  const out = join(dir, 'config.js')
  const result = spawnSync('sh', [script], {
    env: { ...process.env, DEFAULT_LOCALE: locale, APP_CONFIG_PATH: out },
    encoding: 'utf8',
  })
  assert.equal(result.status, 0, result.stderr)
  return readFileSync(out, 'utf8')
}

test('locale assignment stays a JS string and a breakout is stripped', () => {
  const js = generate('fr";alert(1)//')
  assert.match(
    js,
    /window\.__APP_CONFIG__ = \{"defaultLocale":"fralert","legal":\{"publisherName":"","publisherAddress":"","publisherContact":"","hostingProvider":"","dpoContact":""\},"support":\{"phone":"","email":"","whatsapp":"","hours":""\}\};/,
  )
  const check = join(tmpdir(), 'app-config-syntax.js')
  writeFileSync(check, js)
  assert.equal(spawnSync('node', ['--check', check]).status, 0)
})

test('a failed dynamic import is what activates a waiting service worker', () => {
  const js = generate('en')
  assert.match(js, /SKIP_WAITING/)
  assert.match(js, /dynamically imported module/)
  assert.match(js, /if \(!broken \|\| recovering\) return/)
})
