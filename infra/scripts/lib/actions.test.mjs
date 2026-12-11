/**
 * Pins actions.sh: DRY_RUN logs without executing; redaction keeps secrets out of action logs.
 */
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import { tmpdir } from 'node:os'

const lib = join(dirname(fileURLToPath(import.meta.url)), 'actions.sh')

/** Source the lib in bash and run `script`, in a fresh temp dir. Returns witness/log/result. */
function run(script, env = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'kenelafia-actions-'))
  const witness = join(dir, 'witness')
  const log = join(dir, 'actions.log')
  const result = spawnSync('bash', ['-c', `set -euo pipefail; source "${lib}"; ${script}`], {
    encoding: 'utf8',
    env: { ...process.env, WITNESS: witness, KENELAFIA_ACTION_LOG: log, ...env },
  })
  return {
    result,
    ranWitness: existsSync(witness),
    log: existsSync(log) ? readFileSync(log, 'utf8') : '',
    cleanup: () => rmSync(dir, { recursive: true, force: true }),
  }
}

describe('actions.sh — run_action', () => {
  it('executes AND logs the decision when an action log is set', () => {
    const r = run('run_action touch "$WITNESS"')
    assert.equal(r.result.status, 0, r.result.stderr)
    assert.equal(r.ranWitness, true, 'the command did not run')
    assert.match(r.log, /^ACTION: touch /m)
    r.cleanup()
  })

  it('under DRY_RUN=1: logs the decision but does NOT execute — proven by the missing witness', () => {
    const r = run('run_action touch "$WITNESS"', { DRY_RUN: '1' })
    assert.equal(r.result.status, 0, r.result.stderr)
    assert.equal(
      r.ranWitness,
      false,
      'DRY_RUN executed the command — the whole point is that it must not',
    )
    assert.match(r.log, /^ACTION: touch /m)
    r.cleanup()
  })

  it('is a transparent pass-through on a normal run (no DRY_RUN, no action log): runs, writes no log', () => {
    const r = run('run_action touch "$WITNESS"', { KENELAFIA_ACTION_LOG: '' })
    assert.equal(r.result.status, 0, r.result.stderr)
    assert.equal(r.ranWitness, true)
    assert.equal(r.log, '', 'a normal run must write no action log')
    r.cleanup()
  })

  it('propagates the wrapped command exit status on a real run', () => {
    const r = run('run_action false || echo "caught rc=$?" >"$WITNESS"; cat "$WITNESS"')
    assert.match(r.result.stdout, /caught rc=1/)
    r.cleanup()
  })
})

describe('actions.sh — redaction (no secret ever reaches a shared log)', () => {
  it('masks the value of a KENELAFIA_REDACT_VARS variable that appears in an action', () => {
    const secret = 'S3cr3t-Passphrase-Value-do-not-log'
    const r = run('run_action echo "using $BACKUP_ENCRYPT_PASSPHRASE"', {
      BACKUP_ENCRYPT_PASSPHRASE: secret,
    })
    assert.equal(r.result.status, 0, r.result.stderr)
    assert.doesNotMatch(
      r.log,
      new RegExp(secret.replace(/[.*+?^${}()|[\]\\-]/g, '\\$&')),
      'the secret VALUE leaked into the action log',
    )
    assert.match(r.log, /<redacted:BACKUP_ENCRYPT_PASSPHRASE>/)
    r.cleanup()
  })

  it('masks Postgres password and SSE key too (the three named in the issue)', () => {
    const r = run('run_action echo "$POSTGRES_PASSWORD $S3_SSE_MASTER_KEY"', {
      POSTGRES_PASSWORD: 'pg-pw-1234567890',
      S3_SSE_MASTER_KEY: 'sse-key-abcdefghij',
    })
    assert.doesNotMatch(r.log, /pg-pw-1234567890/)
    assert.doesNotMatch(r.log, /sse-key-abcdefghij/)
    r.cleanup()
  })
})

describe('actions.sh — run_action_sh and action_note', () => {
  it('run_action_sh evals under a real run and skips under DRY_RUN', () => {
    const real = run('run_action_sh "echo ok >\\"$WITNESS\\""')
    assert.equal(real.ranWitness, true)
    assert.match(real.log, /^ACTION_SH: echo ok/m)
    real.cleanup()
    const dry = run('run_action_sh "echo ok >\\"$WITNESS\\""', { DRY_RUN: '1' })
    assert.equal(dry.ranWitness, false)
    dry.cleanup()
  })

  it('action_note records a pure decision (no command to run)', () => {
    const r = run('action_note "recovery run: carrying 5 secrets"')
    assert.match(r.log, /^NOTE: recovery run: carrying 5 secrets$/m)
    r.cleanup()
  })
})
