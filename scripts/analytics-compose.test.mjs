/** End-to-end via a stub `docker` on PATH: every step runs and OMOP_SCHEMA reaches the container. */
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { after, before, describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import { stepsFor } from './analytics-compose.mjs'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const SITE = '11111111-1111-4111-8111-111111111111'
const SCHEMA = 'omop_11111111_1111_4111_8111_111111111111'

let dir
let log
let envFile

before(() => {
  dir = mkdtempSync(join(tmpdir(), 'analytics-compose-'))
  log = join(dir, 'calls.jsonl')
  envFile = join(dir, 'analytics.env')
  writeFileSync(envFile, 'ANALYTICS_NETWORK=probe\n')
  writeFileSync(
    join(dir, 'docker'),
    `#!/usr/bin/env node
const { appendFileSync } = require('node:fs')
const argv = process.argv.slice(2)
appendFileSync(${JSON.stringify(log)}, JSON.stringify({ argv, schema: process.env.OMOP_SCHEMA, site: process.env.SITE_ID }) + '\\n')
process.exit(process.env.STUB_FAIL_SERVICE && argv.includes(process.env.STUB_FAIL_SERVICE) ? 7 : 0)
`,
  )
  chmodSync(join(dir, 'docker'), 0o755)
})

after(() => rmSync(dir, { recursive: true, force: true }))

function run(args, env = {}) {
  writeFileSync(log, '')
  const r = spawnSync(process.execPath, ['scripts/analytics-compose.mjs', ...args], {
    cwd: ROOT,
    encoding: 'utf8',
    env: {
      PATH: `${dir}:${process.env.PATH}`,
      SITE_ID: SITE,
      ANALYTICS_ENV_FILE: envFile,
      ...env,
    },
  })
  const calls = readFileSync(log, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((l) => JSON.parse(l))
  return { status: r.status, stderr: r.stderr, calls }
}

describe('analytics-compose', () => {
  it('names the project, directory, file and env file on every call', () => {
    const { status, calls } = run(['ddl'])
    assert.equal(status, 0)
    assert.equal(calls.length, 1)
    const [argv] = calls.map((c) => c.argv)
    assert.deepEqual(argv.slice(0, 9), [
      'compose',
      '--project-name',
      'kenelafia-analytics',
      '--project-directory',
      join(ROOT, 'analytics'),
      '--file',
      join(ROOT, 'analytics/docker-compose.yml'),
      '--env-file',
      envFile,
    ])
    assert.deepEqual(argv.slice(9), ['run', '--rm', '--build', 'omop-ddl'])
  })

  it('hands the derived schema name to the DDL container', () => {
    const { calls } = run(['ddl'])
    assert.equal(calls[0].schema, SCHEMA)
    assert.equal(calls[0].site, SITE)
  })

  it('runs every step of a multi-step command — the second one too', () => {
    const { status, calls } = run(['all'])
    assert.equal(status, 0)
    assert.deepEqual(
      calls.map((c) => c.argv.slice(9, 13)),
      [
        ['run', '--rm', '--build', 'omop-ddl'],
        ['run', '--rm', '--build', 'dbt'],
      ],
    )
    const vars = JSON.parse(calls[1].argv.at(-1))
    assert.deepEqual(vars, { site_id: SITE, omop_schema: SCHEMA })
    assert.equal(calls[1].argv.at(-3), 'build')
  })

  it('stops at the first failing step and exits with its status', () => {
    const { status, calls } = run(['all'], { STUB_FAIL_SERVICE: 'omop-ddl' })
    assert.equal(status, 7)
    assert.equal(calls.length, 1)
  })

  it('refuses without an env file, before calling docker', () => {
    const { status, stderr, calls } = run(['ddl'], { ANALYTICS_ENV_FILE: join(dir, 'absent.env') })
    assert.equal(status, 1)
    assert.match(stderr, /analytics\/\.env\.example/)
    assert.equal(calls.length, 0)
  })

  it('refuses a site id that is not one, before calling docker', () => {
    const { status, calls } = run(['ddl'], { SITE_ID: "x'; drop schema public; --" })
    assert.equal(status, 1)
    assert.equal(calls.length, 0)
  })

  it('knows its commands and nothing else', () => {
    assert.equal(stepsFor(['dbt', 'compile'], { siteId: SITE, schema: SCHEMA })[0][4], 'compile')
    assert.throws(() => stepsFor(['dbt', 'seed'], { siteId: SITE, schema: SCHEMA }), /unknown command/)
    assert.throws(() => stepsFor([], { siteId: SITE, schema: SCHEMA }), /unknown command/)
  })
})
