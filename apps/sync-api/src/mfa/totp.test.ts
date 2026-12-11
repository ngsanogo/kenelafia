import { describe, expect, it } from 'vitest'
import { generateTotpSecret, otpauthUrl, totpCode, verifyTotp } from './totp.js'

describe('TOTP (RFC 6238 SHA-1)', () => {
  // RFC 6238 appendix B, SHA-1, secret ASCII "12345678901234567890", T=59 → 287082.
  const rfcSecret = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ'

  it('matches the RFC 6238 SHA-1 test vector at T=59', () => {
    expect(totpCode(rfcSecret, 59_000)).toBe('287082')
  })

  it('accepts the current step and rejects a wrong code', () => {
    const secret = generateTotpSecret()
    const now = 1_700_000_000_000
    const code = totpCode(secret, now)
    expect(verifyTotp(secret, code, now)).not.toBeNull()
    expect(verifyTotp(secret, '000000', now)).toBeNull()
    expect(verifyTotp(secret, 'abcdef', now)).toBeNull()
  })

  it('refuses replay of the same counter', () => {
    const secret = generateTotpSecret()
    const now = 1_700_000_030_000
    const code = totpCode(secret, now)
    const counter = verifyTotp(secret, code, now)
    expect(counter).not.toBeNull()
    expect(verifyTotp(secret, code, now, counter)).toBeNull()
  })

  it('builds an otpauth URL a standard authenticator can parse', () => {
    const url = otpauthUrl({
      secret: 'JBSWY3DPEHPK3PXP',
      accountName: 'awa',
      issuer: 'Kenelafia',
    })
    expect(url).toContain('otpauth://totp/Kenelafia')
    expect(url).toContain('secret=JBSWY3DPEHPK3PXP')
    expect(url).toContain('digits=6')
  })
})
