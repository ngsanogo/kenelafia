import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { inspect, serviceBlocks } from './check-compose-hardening.mjs'

const REAL = readFileSync(new URL('../docker-compose.yml', import.meta.url), 'utf8')

test('the shipped compose file passes', () => {
  assert.deepEqual(inspect(REAL), [])
})

test('every service the guard names exists in the shipped file', () => {
  const names = [...serviceBlocks(REAL).keys()]
  for (const n of ['web', 'sync-api', 'sync-api-migrate', 'backup', 'traefik']) {
    assert.ok(names.includes(n), n)
  }
})

test('a service without a user is flagged, and so is root', () => {
  const noUser = REAL.replace("    user: '1000:1000'\n", '')
  assert.ok(inspect(noUser).some((f) => /no explicit numeric `user:`/.test(f)))
  const root = REAL.replace("user: '101:101'", "user: '0:0'")
  assert.ok(inspect(root).some((f) => /runs as root/.test(f)))
})

test('a /tmp tmpfs without a cap or noexec is flagged', () => {
  const uncapped = REAL.replace('/tmp:size=64m,noexec,nosuid,nodev', '/tmp')
  assert.ok(inspect(uncapped).some((f) => /needs a size= cap and noexec/.test(f)))
  const exec = REAL.replace('/tmp:size=64m,noexec,nosuid,nodev', '/tmp:size=64m')
  assert.ok(inspect(exec).some((f) => /needs a size= cap and noexec/.test(f)))
})

test('a production service mounting docker.sock is flagged; a profiled read-only one is not', () => {
  const sneaky = REAL.replace(
    '  web:\n',
    '  web:\n    volumes:\n      - /var/run/docker.sock:/var/run/docker.sock:ro\n',
  )
  assert.ok(inspect(sneaky).some((f) => /web mounts docker.sock outside a profile/.test(f)))
  const writable = REAL.replace(
    '/var/run/docker.sock:/var/run/docker.sock:ro',
    '/var/run/docker.sock:/var/run/docker.sock',
  )
  assert.ok(inspect(writable).some((f) => /mounts docker.sock writable/.test(f)))
  assert.deepEqual(inspect(REAL), [])
})

test('a dropped hardening line is flagged', () => {
  assert.ok(
    inspect(REAL.replaceAll('    read_only: true\n', '')).some((f) => /lacks `read_only: true`/.test(f)),
  )
  assert.ok(
    inspect(REAL.replaceAll("      - 'no-new-privileges:true'\n", '')).some((f) =>
      /no-new-privileges/.test(f),
    ),
  )
})
