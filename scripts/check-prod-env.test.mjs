import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { inspectProdEnv, parseEnv, resolveProdEnvPath } from './check-prod-env.mjs'

describe('check-prod-env', () => {
  it('parses KEY=value and ignores comments', () => {
    const env = parseEnv(`# comment\nCORS_ORIGIN=https://a.example\nEMPTY=\n`)
    assert.equal(env.CORS_ORIGIN, 'https://a.example')
    assert.equal(env.EMPTY, '')
  })

  it('accepts a clean production-like env', () => {
    const findings = inspectProdEnv({
      CORS_ORIGIN: 'https://kenelafia.example',
      PLATFORM_OPERATOR_PASSWORD: 'LongPlatformPass9x!',
      SYNC_PAYLOAD_SECRET: 'not-a-placeholder-secret-value-32b',
      VITE_DISABLE_CLINICAL_SAFETY: 'true',
    })
    assert.deepEqual(findings, [])
  })

  it('flags demo switches, wildcard CORS, MFA off, and placeholders', () => {
    const findings = inspectProdEnv({
      SYNC_ACCEPT_DEMO_SECRETS: 'true',
      VITE_ALLOW_DRAFT_CONTENT: 'true',
      VITE_DISABLE_CLINICAL_SAFETY: 'false',
      VITE_E2E_ENROLLMENT: 'true',
      CORS_ORIGIN: '*',
      PLATFORM_OPERATOR_MFA_REQUIRED: 'false',
      PLATFORM_OPERATOR_PASSWORD: 'CHANGE_ME_platform_operator_min16ch1',
      RETENTION_LEGAL_BASIS: 'TODO (legal)',
      WEBHOOK_DEV_ALLOW_LOOPBACK: 'true',
    })
    assert.ok(findings.some((f) => f.includes('SYNC_ACCEPT_DEMO_SECRETS')))
    assert.ok(findings.some((f) => f.includes('VITE_ALLOW_DRAFT_CONTENT')))
    assert.ok(findings.some((f) => f.includes('VITE_DISABLE_CLINICAL_SAFETY')))
    assert.ok(findings.some((f) => f.includes('VITE_E2E_ENROLLMENT')))
    assert.ok(findings.some((f) => f.includes('CORS_ORIGIN')))
    assert.ok(findings.some((f) => f.includes('PLATFORM_OPERATOR_MFA_REQUIRED')))
    assert.ok(findings.some((f) => f.includes('PLATFORM_OPERATOR_PASSWORD')))
    assert.ok(findings.some((f) => f.includes('RETENTION_LEGAL_BASIS')))
    assert.ok(findings.some((f) => f.includes('WEBHOOK_DEV_ALLOW_LOOPBACK')))
  })

  it('reads only env files, and a relative path cannot leave the repository', () => {
    const root = '/repo'
    assert.equal(resolveProdEnvPath('.env.prod', root), '/repo/.env.prod')
    assert.equal(
      resolveProdEnvPath('/var/lib/kenelafia/.env.prod', root),
      '/var/lib/kenelafia/.env.prod',
    )
    assert.throws(() => resolveProdEnvPath('../.env.prod', root), /outside the repository/)
    assert.throws(() => resolveProdEnvPath('/etc/passwd', root), /does not start with \.env/)
    assert.throws(() => resolveProdEnvPath('secrets.txt', root), /does not start with \.env/)
  })
})
