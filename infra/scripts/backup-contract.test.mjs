/**
 * x-off-site-volumes must list exactly the DB repo volume and attachments volume the sidecar writes.
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
const read = (rel) => readFileSync(join(repoRoot, rel), 'utf8')
const compose = read('docker-compose.yml')

/** Items of a top-level block-style list (`key:` then `  - item` lines). */
function topLevelList(text, key) {
  const lines = text.split('\n')
  const start = lines.indexOf(`${key}:`)
  assert.ok(start >= 0, `docker-compose.yml has no top-level ${key}`)
  const items = []
  for (const line of lines.slice(start + 1)) {
    const m = /^ {2}- ([A-Za-z0-9_-]+)\s*$/.exec(line)
    if (!m) break
    items.push(m[1])
  }
  return items
}

/** Keys of a top-level mapping (`key:` then two-space indented `name:` lines). */
function topLevelKeys(text, key) {
  const lines = text.split('\n')
  const start = lines.indexOf(`${key}:`)
  assert.ok(start >= 0, `docker-compose.yml has no top-level ${key}`)
  const keys = []
  for (const line of lines.slice(start + 1)) {
    if (/^\S/.test(line)) break
    const m = /^ {2}([A-Za-z0-9_-]+):\s*$/.exec(line)
    if (m) keys.push(m[1])
  }
  return keys
}

/** `volume-name -> container path` for the named volumes one service mounts. */
function serviceMounts(text, service) {
  const lines = text.split('\n')
  const start = lines.indexOf(`  ${service}:`)
  assert.ok(start >= 0, `docker-compose.yml has no service ${service}`)
  const mounts = new Map()
  let inVolumes = false
  for (const line of lines.slice(start + 1)) {
    if (/^ {2}\S/.test(line) || /^\S/.test(line)) break
    if (/^ {4}volumes:\s*$/.test(line)) {
      inVolumes = true
      continue
    }
    if (inVolumes && /^ {4}\S/.test(line)) inVolumes = false
    const m = inVolumes && /^ {6}- ([A-Za-z0-9_-]+):([^:\s]+)/.exec(line)
    if (m) mounts.set(m[1], m[2])
  }
  return mounts
}

const offSite = topLevelList(compose, 'x-off-site-volumes')
const declared = topLevelKeys(compose, 'volumes')
const backupMounts = serviceMounts(compose, 'backup')

/** The volume the backup sidecar mounts at `path`, or a failure naming what is missing. */
function volumeAt(path) {
  const hit = [...backupMounts].find(([, target]) => target === path)
  assert.ok(hit, `the backup service mounts no named volume at ${path}`)
  return hit[0]
}

/** What the sidecar writes, read from its own configuration rather than restated here. */
function derivedHalves() {
  const repoPath = /^repo1-path=(\S+)$/m.exec(read('infra/pgbackrest/pgbackrest.conf'))
  assert.ok(repoPath, 'pgbackrest.conf names no repo1-path')
  const backupDir = /^BACKUP_DIR="\$\{BACKUP_DIR:-(\/[^}]+)\}"$/m.exec(
    read('infra/backup/entrypoint.sh'),
  )
  assert.ok(backupDir, 'infra/backup/entrypoint.sh no longer defaults BACKUP_DIR')
  assert.match(
    read('infra/backup/entrypoint.sh'),
    /backup-files\.sh \$BACKUP_DIR/,
    'the scheduler no longer hands BACKUP_DIR to backup-files.sh',
  )
  return { database: volumeAt(repoPath[1]), attachments: volumeAt(backupDir[1]) }
}

/** Volume names written in backticks inside one section of a document. */
function namedVolumes(text, from, to) {
  const start = text.indexOf(from)
  assert.ok(start >= 0, `section '${from}' not found`)
  const end = to ? text.indexOf(to, start + from.length) : -1
  const section = text.slice(start, end < 0 ? undefined : end)
  return new Set(
    [...section.matchAll(/`([a-z_]+)`/g)].map((m) => m[1]).filter((n) => declared.includes(n)),
  )
}

describe('x-off-site-volumes names exactly what the backup sidecar writes', () => {
  it('lists the database half and the attachment half', () => {
    const { database, attachments } = derivedHalves()
    assert.deepEqual([...offSite].sort(), [database, attachments].sort())
  })

  it('names only declared volumes, none twice', () => {
    for (const name of offSite) assert.ok(declared.includes(name), `${name} is not a declared volume`)
    assert.equal(new Set(offSite).size, offSite.length)
  })

  it('never lists the live stores, whose raw copy is not a restorable backup', () => {
    for (const live of ['pgdata', 'rustfs_data']) assert.ok(!offSite.includes(live), live)
  })

  it('covers the erasure ledger through its snapshot, not its live volume', () => {
    // Ledger travels inside attachment half snapshot, not as its own off-site volume.
    assert.match(read('infra/scripts/backup-files.sh'), /\$\{BACKUP_DIR\}\/erasure-ledger/)
    assert.ok(offSite.includes(derivedHalves().attachments))
  })
})

describe('the documents that name the volumes name the same ones', () => {
  const expected = new Set(offSite)

  it('infra/scripts/README.md § The off-site contract', () => {
    const found = namedVolumes(read('infra/scripts/README.md'), '## The off-site contract', '## Restore')
    assert.deepEqual(found, expected)
  })

  it('.env.prod.example § OFF-SITE COPY', () => {
    const found = namedVolumes(read('.env.prod.example'), '# --- OFF-SITE COPY', '# --- ')
    assert.deepEqual(found, expected)
  })
})
