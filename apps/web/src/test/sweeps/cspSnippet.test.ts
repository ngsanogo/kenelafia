import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

/**
 * Production CSP is generated at container start: `connect-src` must name the attachment origin
 * (`storage.<domain>`). Also asserts no `'unsafe-inline'` beside hashes (hashes would be decoration).
 */
const SCRIPT = path.resolve(import.meta.dirname, '../../../docker-entrypoint.d/50-csp.sh')

let workdir: string | null = null

function runScript(env: Record<string, string>): string {
  workdir = mkdtempSync(path.join(tmpdir(), 'csp-'))
  const out = path.join(workdir, 'csp.conf')
  execFileSync('sh', [SCRIPT], {
    env: { ...process.env, ...env, CSP_FILE: out },
    stdio: 'pipe',
  })
  return readFileSync(out, 'utf8')
}

afterEach(() => {
  if (workdir) rmSync(workdir, { recursive: true, force: true })
  workdir = null
})

describe('generated Content-Security-Policy', () => {
  it('allows the attachment origin the server signs its pre-signed URLs for', () => {
    const csp = runScript({ S3_PUBLIC_ENDPOINT: 'https://storage.example.org' })
    expect(csp).toContain("connect-src 'self' https://storage.example.org;")
  })

  it('keeps the directives that make the policy worth having', () => {
    const csp = runScript({ S3_PUBLIC_ENDPOINT: 'https://storage.example.org' })
    for (const directive of [
      "default-src 'self'",
      // Argon2id (`hash-wasm`) needs WASM compile; never bare 'unsafe-eval'.
      "script-src 'self' 'wasm-unsafe-eval'",
      "style-src 'self' 'sha256-", // react-aria styles by hash, never a keyword
      "object-src 'none'",
      "frame-ancestors 'none'",
      "base-uri 'self'",
      "form-action 'self'",
    ]) {
      expect(csp).toContain(directive)
    }
  })

  it('refuses to widen connect-src beyond one bare origin', () => {
    // Each of these would smuggle extra reach into a security header if interpolated as-is.
    for (const hostile of [
      'https://storage.example.org https://evil.test',
      'https://evil.test/path',
      '*',
      'https://evil.test"; script-src \'unsafe-inline\'; x="',
    ]) {
      const csp = runScript({ S3_PUBLIC_ENDPOINT: hostile })
      expect(csp).toContain("connect-src 'self';")
      expect(csp).not.toContain('evil.test')
      expect(csp).not.toContain('unsafe-inline; ')
    }
  })

  it('never re-admits an inline-anything keyword', () => {
    // Positive directives can hold while `'unsafe-inline'` also sits beside them — hashes then become decoration.
    const csp = runScript({ S3_PUBLIC_ENDPOINT: 'https://storage.example.org' })
    expect(csp).not.toContain("'unsafe-inline'")
    // Strip `'wasm-unsafe-eval'` before asserting bare `unsafe-eval` is absent.
    const withoutWasm = csp.replaceAll("'wasm-unsafe-eval'", '')
    expect(withoutWasm).not.toContain("'unsafe-eval'")
  })

  it('emits a usable policy when object storage is not configured', () => {
    const csp = runScript({ S3_PUBLIC_ENDPOINT: '' })
    expect(csp).toContain("connect-src 'self';")
    expect(csp).toMatch(/^add_header Content-Security-Policy ".*" always;$/m)
  })
})
