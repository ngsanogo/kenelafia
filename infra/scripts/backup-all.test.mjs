/**
 * Dry-run decision goldens + ordering invariants for backup scripts (UPDATE_GOLDENS=1 to refresh).
 * Stub pgbackrest on PATH for recoverability probe in backup-files plan.
 */
import { after, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import { tmpdir } from 'node:os'

const here = dirname(fileURLToPath(import.meta.url))

/** `pgbackrest` as the plans see it: `check` exits STUB_CHECK, `info` prints STUB_INFO. */
const stubBin = mkdtempSync(join(tmpdir(), 'kenelafia-pgbackrest-stub-'))
writeFileSync(
  join(stubBin, 'pgbackrest'),
  '#!/bin/sh\ncase "$*" in\n  *check*) exit "${STUB_CHECK:-0}" ;;\n  *info*) printf \'%s\\n\' "${STUB_INFO-}" ;;\nesac\n',
  { mode: 0o755 },
)
after(() => rmSync(stubBin, { recursive: true, force: true }))
/** What `pgbackrest info` prints once a base backup exists. */
const RESTORABLE = { STUB_CHECK: '0', STUB_INFO: '        full backup: 20261011-010000F' }

function dryRunLog(script, args, probe = RESTORABLE) {
  const log = join(mkdtempSync(join(tmpdir(), 'kenelafia-backup-')), 'actions.log')
  // Fixed paths and env for byte-stable goldens.
  const env = {
    ...process.env,
    DRY_RUN: '1',
    KENELAFIA_ACTION_LOG: log,
    BACKUP_STATUS_DIR: '/status',
    // pgbackrest-backup fails closed without cipher pass even in DRY_RUN.
    PGBACKREST_REPO1_CIPHER_PASS: 'dry-run-not-a-secret',
    PATH: `${stubBin}:${process.env.PATH}`,
    ...probe,
  }
  // Do not inherit caller overrides that would drift the golden.
  for (const name of ['ERASURE_LEDGER_DIR', 'PGBACKREST_STANZA']) delete env[name]
  const r = spawnSync('bash', [join(here, script), ...args], { encoding: 'utf8', env })
  assert.equal(r.status, 0, r.stderr)
  return readFileSync(log, 'utf8')
}

function goldenCase(script, args, goldenName) {
  const goldenPath = join(here, goldenName)
  const actual = dryRunLog(script, args)
  if (process.env.UPDATE_GOLDENS) writeFileSync(goldenPath, actual)
  it(`${script} matches its committed decision golden`, () => {
    assert.equal(
      actual,
      readFileSync(goldenPath, 'utf8'),
      `${script} decision sequence drifted from ${goldenName} (regenerate with UPDATE_GOLDENS=1 if intended)`,
    )
  })
  return actual
}

describe('backup scripts — decision goldens + ordering invariants (#260, #257)', () => {
  const all = goldenCase('backup-all.sh', ['/backups'], 'backup-all.golden.txt')
  it('backup-all: database is backed up BEFORE the attachments', () => {
    const lines = all.trim().split('\n')
    const db = lines.findIndex((l) => l.includes('pgbackrest-backup.sh'))
    const files = lines.findIndex((l) => l.includes('backup-files.sh'))
    assert.ok(db >= 0 && files >= 0, 'a half is missing from backup-all')
    assert.ok(
      db < files,
      'database must be backed up BEFORE attachments (else a restore points at a missing image)',
    )
  })

  const db = goldenCase('pgbackrest-backup.sh', ['full'], 'pgbackrest-backup.golden.txt')
  it('pgbackrest-backup: the base backup runs BEFORE expire (never prune before a fresh backup)', () => {
    const lines = db.trim().split('\n')
    const backup = lines.findIndex((l) => l.includes(' backup'))
    const expire = lines.findIndex((l) => l.includes(' expire'))
    assert.ok(backup >= 0 && expire >= 0, 'backup or expire missing')
    assert.ok(backup < expire, 'expire (retention prune) must run AFTER the backup')
  })

  const files = goldenCase('backup-files.sh', ['/backups'], 'backup-files.golden.txt')
  it('backup-files: attachments, then the ledger snapshot, then the heartbeat; no off-host step', () => {
    const lines = files.trim().split('\n')
    const att = lines.findIndex((l) => l.includes('attachments-backup.sh'))
    const ledger = lines.findIndex((l) => /^ACTION: cp .*erasure-ledger/.test(l))
    const beat = lines.findIndex((l) => l.includes('write_heartbeat'))
    assert.ok(att >= 0 && ledger >= 0 && beat >= 0, 'a backup-files step is missing')
    assert.ok(att < beat, 'the heartbeat must be stamped only AFTER the mirror is on disk')
    assert.ok(
      ledger < beat,
      'the heartbeat must be stamped only AFTER the erasure ledger is in the backups',
    )
    assert.ok(
      !lines.some((l) => l.includes('offsite-copy.sh')),
      'shipping backups off the host belongs to the operator, not the sidecar',
    )
  })

  it('backup-files: no heartbeat while WAL archiving is broken', () => {
    const plan = dryRunLog('backup-files.sh', ['/backups'], { ...RESTORABLE, STUB_CHECK: '1' })

    assert.doesNotMatch(plan, /write_heartbeat/)
    assert.match(plan, /database not recoverable/)
  })

  it('backup-files: no heartbeat before the first base backup exists', () => {
    const plan = dryRunLog('backup-files.sh', ['/backups'], { STUB_CHECK: '0', STUB_INFO: 'status: ok' })

    assert.doesNotMatch(plan, /write_heartbeat/)
  })

  it('backup-files: refuses a real cycle when the erasure ledger is not mounted', () => {
    const dir = mkdtempSync(join(tmpdir(), 'kenelafia-backup-'))
    const r = spawnSync('bash', [join(here, 'backup-files.sh'), join(dir, 'backups')], {
      encoding: 'utf8',
      env: {
        ...process.env,
        ERASURE_LEDGER_DIR: join(dir, 'not-mounted'),
        S3_ENDPOINT: 'http://127.0.0.1:9',
        S3_BUCKET: 'b',
        S3_ACCESS_KEY: 'k',
        S3_SECRET_KEY: 's',
        BACKUP_ENCRYPT_PASSPHRASE: 'not-a-secret',
        BACKUP_STATUS_DIR: join(dir, 'status'),
      },
    })
    rmSync(dir, { recursive: true, force: true })
    assert.notEqual(r.status, 0, r.stdout)
    assert.match(r.stderr, /erasure ledger is not mounted/)
  })
})
