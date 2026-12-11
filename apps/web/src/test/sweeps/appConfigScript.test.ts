import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

const SCRIPT = join(import.meta.dirname, '../../../docker-entrypoint.d/40-app-config.sh')

describe('40-app-config.sh', () => {
  const dirs: string[] = []

  afterEach(() => {
    for (const dir of dirs) rmSync(dir, { recursive: true, force: true })
    dirs.length = 0
  })

  it('writes locale and legal identity into window.__APP_CONFIG__', () => {
    const dir = mkdtempSync(join(tmpdir(), 'app-config-'))
    dirs.push(dir)
    const out = join(dir, 'config.js')
    execFileSync('sh', [SCRIPT], {
      env: {
        ...process.env,
        APP_CONFIG_PATH: out,
        DEFAULT_LOCALE: 'en',
        LEGAL_PUBLISHER_NAME: 'Acme "Santé"',
        LEGAL_PUBLISHER_ADDRESS: '1 rue\nTest',
        LEGAL_PUBLISHER_CONTACT: 'a@b.invalid',
        LEGAL_HOSTING_PROVIDER: 'Host',
        LEGAL_DPO_CONTACT: 'dpo@b.invalid',
        SUPPORT_PHONE: '+223 00 20 00 00',
        SUPPORT_EMAIL: 'help@b.invalid',
        SUPPORT_WHATSAPP: '+223 00 70 00 00',
        SUPPORT_HOURS: 'Lun–sam "8–18"',
      },
    })
    const body = readFileSync(out, 'utf8')
    expect(body).toContain('window.__APP_CONFIG__')
    // Control characters (newline in the address) must not break the JS literal.
    expect(body).toMatch(/"defaultLocale":"en"/)
    expect(body).toMatch(/"publisherName":"Acme \\"Santé\\""/)
    expect(body).toMatch(/"publisherAddress":"1 rueTest"/)
    expect(body).toMatch(/"dpoContact":"dpo@b.invalid"/)
    expect(body).toMatch(
      /"support":\{"phone":"\+223 00 20 00 00","email":"help@b.invalid","whatsapp":"\+223 00 70 00 00","hours":"Lun–sam \\"8–18\\""\}/,
    )
  })

  it('ships empty legal fields when the operator left them unset', () => {
    const dir = mkdtempSync(join(tmpdir(), 'app-config-'))
    dirs.push(dir)
    const out = join(dir, 'config.js')
    execFileSync('sh', [SCRIPT], {
      env: { ...process.env, APP_CONFIG_PATH: out, DEFAULT_LOCALE: 'fr' },
    })
    const body = readFileSync(out, 'utf8')
    expect(body).toMatch(
      /"legal":\{"publisherName":"","publisherAddress":"","publisherContact":"","hostingProvider":"","dpoContact":""\}/,
    )
    expect(body).toMatch(/"support":\{"phone":"","email":"","whatsapp":"","hours":""\}/)
  })
})
