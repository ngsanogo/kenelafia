/**
 * Config shape guards for pgBackRest PITR (encryption, retention, no inline comments, socket wiring).
 * Documented --entrypoint scripts must exist in the service Dockerfile.
 */
import { before, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

const here = dirname(fileURLToPath(import.meta.url))
const repoRoot = join(here, '..', '..')
const conf = readFileSync(join(repoRoot, 'infra/pgbackrest/pgbackrest.conf'), 'utf8')
const entrypoint = readFileSync(join(repoRoot, 'infra/backup/entrypoint.sh'), 'utf8')
const compose = readFileSync(join(repoRoot, 'docker-compose.yml'), 'utf8')

/** The text of one top-level service of docker-compose.yml (two-space indented key). */
function serviceBlock(text, name) {
  const lines = text.split('\n')
  const start = lines.findIndex((l) => l === `  ${name}:`)
  assert.ok(start >= 0, `docker-compose.yml has no service '${name}'`)
  let end = lines.findIndex((l, i) => i > start && /^ {2}[A-Za-z0-9_-]+:\s*$/.test(l))
  if (end < 0) end = lines.length
  return lines.slice(start, end).join('\n')
}

describe('pgbackrest.conf — the repository cannot be silently weakened (#257)', () => {
  /** @type {Map<string, string>} */
  const settings = new Map()
  /** @type {string[]} */
  const valueLines = []
  /** @type {string[]} */
  const malformed = []

  before(() => {
    for (const raw of conf.split('\n')) {
      const line = raw.trim()
      if (!line || line.startsWith('#') || line.startsWith('[')) continue
      const eq = line.indexOf('=')
      if (eq <= 0) {
        malformed.push(line)
        continue
      }
      settings.set(line.slice(0, eq).trim(), line.slice(eq + 1).trim())
      valueLines.push(line)
    }
  })

  it('holds only sections, comments and key=value settings', () => {
    assert.deepEqual(malformed, [], 'a line pgBackRest would not read as a setting')
  })

  it('encrypts the repository at rest (aes-256)', () => {
    assert.equal(settings.get('repo1-cipher-type'), 'aes-256-cbc')
  })

  it('never carries the cipher passphrase (it must come from the environment)', () => {
    assert.ok(!settings.has('repo1-cipher-pass'), 'repo1-cipher-pass must not be in the committed file')
    assert.doesNotMatch(conf, /cipher-pass\s*=/, 'no cipher-pass=… anywhere in the config')
  })

  it('keeps TIERED retention — several horizons, not a single number', () => {
    assert.equal(settings.get('repo1-retention-full-type'), 'time')
    for (const key of ['repo1-retention-full', 'repo1-retention-diff', 'repo1-retention-archive']) {
      assert.ok(/^\d+$/.test(settings.get(key) ?? ''), `${key} must be a positive integer`)
    }
    assert.equal(settings.get('repo1-retention-archive-type'), 'diff')
  })

  it('has NO trailing "# comment" on a value line (pgBackRest would fold it into the value)', () => {
    for (const line of valueLines) {
      assert.doesNotMatch(
        line,
        /=\S.*\s#/,
        `trailing comment folds into the value — move it to its own line: ${JSON.stringify(line)}`,
      )
    }
  })

  it('wires the control connection over the Unix socket to the maintenance database', () => {
    assert.equal(settings.get('pg1-path'), '/var/lib/postgresql/18/docker')
    assert.equal(settings.get('pg1-socket-path'), '/var/run/postgresql')
    assert.equal(settings.get('pg1-database'), 'postgres')
  })

  it('takes the role from POSTGRES_USER, never from a literal in the file', () => {
    assert.ok(!settings.has('pg1-user'), 'pg1-user must not be hard-coded in pgbackrest.conf')
    for (const service of ['postgres', 'backup']) {
      const env = serviceBlock(compose, service)
      assert.match(
        env,
        /^ {6}PGBACKREST_PG1_USER: \$\{POSTGRES_USER:\?[^}]*\}$/m,
        `${service} must pass PGBACKREST_PG1_USER from POSTGRES_USER (fail-closed)`,
      )
    }
  })
})

/**
 * Runbook --entrypoint paths must be COPYed into the named service image.
 */
const SERVICE_DOCKERFILE = {
  postgres: 'infra/postgres/Dockerfile',
  backup: 'infra/backup/Dockerfile',
  'sync-api': 'apps/sync-api/Dockerfile',
}
// `docker compose run` flags that consume the NEXT token, so it is not mistaken for the service.
const FLAGS_WITH_VALUE = new Set([
  '-e',
  '--env',
  '-v',
  '--volume',
  '-u',
  '--user',
  '-w',
  '--workdir',
  '--name',
  '-l',
  '--label',
  '-p',
  '--publish',
])

/** Every `--entrypoint /usr/local/bin/<script> … <service>` in a tracked Markdown file. */
function documentedEntrypoints() {
  const files = execFileSync('git', ['ls-files', '-z', '*.md'], { cwd: repoRoot, encoding: 'utf8' })
    .split('\0')
    .filter((f) => f && !f.startsWith('docs/decisions/'))
  const found = []
  for (const file of files) {
    // Join backslash continuations so a command split over lines is read as one.
    const text = readFileSync(join(repoRoot, file), 'utf8').replace(/\\\n\s*/g, ' ')
    for (const line of text.split('\n')) {
      const tokens = line.trim().split(/\s+/)
      const at = tokens.indexOf('--entrypoint')
      if (at < 0 || !tokens[at + 1]?.startsWith('/usr/local/bin/')) continue
      let i = at + 2
      while (i < tokens.length && tokens[i].startsWith('-')) i += FLAGS_WITH_VALUE.has(tokens[i]) ? 2 : 1
      found.push({ file, script: tokens[at + 1], service: tokens[i] })
    }
  }
  return found
}

describe('documented entrypoints exist in the image of the service that runs them', () => {
  const entries = documentedEntrypoints()

  it('finds the PITR restore command, so this guard is never vacuous', () => {
    assert.ok(
      entries.some(
        (e) => e.script === '/usr/local/bin/pgbackrest-restore.sh' && e.service === 'postgres',
      ),
      `infra/scripts/README.md must document the PITR restore on the postgres service; found ${JSON.stringify(entries)}`,
    )
  })

  it('every such script is COPYed to that path in the service Dockerfile', () => {
    for (const { file, script, service } of entries) {
      const dockerfile = SERVICE_DOCKERFILE[service]
      assert.ok(dockerfile, `${file}: unknown service '${service}' for ${script} — map it above`)
      const copies = readFileSync(join(repoRoot, dockerfile), 'utf8')
        .split('\n')
        .some((l) => /^COPY\s/.test(l) && l.trim().endsWith(` ${script}`))
      assert.ok(
        copies,
        `${file}: runs ${script} on '${service}', but ${dockerfile} does not COPY it there`,
      )
    }
  })
})

describe('entrypoint.sh — initialises the repo and schedules both halves (#257)', () => {
  it('creates the stanza on boot (idempotent) before scheduling', () => {
    assert.match(entrypoint, /pgbackrest\s+--stanza=.*stanza-create/)
  })

  it('schedules the DB full, DB diff and attachment crons — no single nightly job', () => {
    assert.match(entrypoint, /BACKUP_DB_FULL_CRON.*pgbackrest-backup\.sh full/)
    assert.match(entrypoint, /BACKUP_DB_DIFF_CRON.*pgbackrest-backup\.sh diff/)
    assert.match(entrypoint, /BACKUP_FILES_CRON.*backup-files\.sh/)
    assert.doesNotMatch(entrypoint, /BACKUP_CRON\b/, 'the retired single BACKUP_CRON must be gone')
  })
})
