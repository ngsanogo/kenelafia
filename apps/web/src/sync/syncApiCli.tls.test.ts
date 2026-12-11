import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { allowDevTlsIfNeeded, assertLocalHttpsCaConfigured } from '../../scripts/syncApiCli'

const SCRIPT = join(dirname(fileURLToPath(import.meta.url)), '../../scripts/syncApiCli.ts')

describe('sync CLI TLS posture', () => {
  it('never disables certificate validation in source (CodeQL js/disabling-certificate-validation)', () => {
    const source = readFileSync(SCRIPT, 'utf8')
    expect(source).not.toMatch(/NODE_TLS_REJECT_UNAUTHORIZED/)
    expect(source).not.toMatch(/rejectUnauthorized\s*:\s*false/)
  })

  it('allowDevTlsIfNeeded never sets NODE_TLS_REJECT_UNAUTHORIZED when it succeeds', () => {
    const beforeTls = process.env.NODE_TLS_REJECT_UNAUTHORIZED
    const beforeCa = process.env.NODE_EXTRA_CA_CERTS
    delete process.env.NODE_TLS_REJECT_UNAUTHORIZED
    // Succeed regardless of whether SYNC_API_URL is local HTTPS (CA set) or HTTP.
    process.env.NODE_EXTRA_CA_CERTS = '/tmp/traefik-ca.pem'
    try {
      allowDevTlsIfNeeded()
      expect(process.env.NODE_TLS_REJECT_UNAUTHORIZED).toBeUndefined()
    } finally {
      if (beforeTls === undefined) delete process.env.NODE_TLS_REJECT_UNAUTHORIZED
      else process.env.NODE_TLS_REJECT_UNAUTHORIZED = beforeTls
      if (beforeCa === undefined) delete process.env.NODE_EXTRA_CA_CERTS
      else process.env.NODE_EXTRA_CA_CERTS = beforeCa
    }
  })

  it('accepts http origins without a CA', () => {
    expect(() => assertLocalHttpsCaConfigured('http://localhost:3000', {})).not.toThrow()
  })

  it('refuses local HTTPS without NODE_EXTRA_CA_CERTS (fail-closed)', () => {
    expect(() => assertLocalHttpsCaConfigured('https://api.kenelafia.localhost', {})).toThrow(
      /NODE_EXTRA_CA_CERTS/,
    )
  })

  it('allows local HTTPS when NODE_EXTRA_CA_CERTS is set', () => {
    expect(() =>
      assertLocalHttpsCaConfigured('https://api.kenelafia.localhost', {
        NODE_EXTRA_CA_CERTS: '/tmp/traefik-ca.pem',
      }),
    ).not.toThrow()
  })
})
