import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { ROOT } from './lib/entry.mjs'

// A line of .env.demo that docker-compose.yml never reads changes nothing: the demo would claim a
// setting it does not have (it once said the operator's second factor was off while it was on).
test('docker-compose.yml reads every variable .env.demo sets', () => {
  const env = readFileSync(join(ROOT, '.env.demo'), 'utf8')
  const compose = readFileSync(join(ROOT, 'docker-compose.yml'), 'utf8')
  const set = [...env.matchAll(/^([A-Z][A-Z0-9_]*)=/gm)].map((m) => m[1])
  const read = new Set([...compose.matchAll(/\$\{([A-Z][A-Z0-9_]*)/g)].map((m) => m[1]))

  assert.ok(set.length > 0, '.env.demo sets no variable: the pattern no longer matches')
  assert.deepEqual(
    set.filter((name) => !read.has(name)),
    [],
  )
})
