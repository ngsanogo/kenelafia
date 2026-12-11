/**
 * The webhook address policy, as pure functions. No DNS and no sockets here: what a
 * NAME resolves to is `egress.test.ts`'s business.
 */
import { describe, expect, it } from 'vitest'
import {
  checkWebhookUrl,
  classifyAddress,
  isAllowedDestination,
  parseIPv6,
  type AddressVerdict,
} from './addressPolicy.js'

const STRICT = { allowLoopback: false }
const DEV = { allowLoopback: true }

/** What `classifyAddress` says of each address — compared whole, so one run names every miss. */
function classified(cases: Record<string, AddressVerdict>): Record<string, AddressVerdict> {
  return Object.fromEntries(Object.keys(cases).map((address) => [address, classifyAddress(address)]))
}

describe('classifyAddress — IPv4', () => {
  it('names every private, loopback and link-local block', () => {
    const cases: Record<string, AddressVerdict> = {
      '10.0.0.1': 'private',
      '10.255.255.255': 'private',
      '172.16.0.0': 'private',
      '172.31.255.255': 'private',
      '192.168.1.10': 'private',
      '100.64.0.1': 'private',
      '100.127.255.255': 'private',
      '127.0.0.1': 'loopback',
      '127.42.0.9': 'loopback',
      '169.254.169.254': 'link_local',
      '0.0.0.0': 'unspecified',
      '224.0.0.1': 'multicast',
      '239.255.255.250': 'multicast',
      '255.255.255.255': 'reserved',
      '240.0.0.1': 'reserved',
      '192.0.2.10': 'reserved',
      '198.18.0.1': 'reserved',
      '203.0.113.7': 'reserved',
    }
    expect(classified(cases)).toEqual(cases)
  })

  it('leaves the neighbours of each block public — the masks are not off by one', () => {
    const cases: Record<string, AddressVerdict> = {
      '9.255.255.255': 'public',
      '11.0.0.0': 'public',
      '172.15.255.255': 'public',
      '172.32.0.0': 'public',
      '192.167.255.255': 'public',
      '192.169.0.0': 'public',
      '100.63.255.255': 'public',
      '100.128.0.0': 'public',
      '169.253.255.255': 'public',
      '8.8.8.8': 'public',
      '1.1.1.1': 'public',
    }
    expect(classified(cases)).toEqual(cases)
  })

  it('refuses malformed quads rather than guessing', () => {
    for (const bad of ['256.1.1.1', '1.2.3', '1.2.3.4.5', '01.2.3.4x', 'localhost', '']) {
      expect(classifyAddress(bad), bad).toBe('invalid')
    }
  })
})

describe('classifyAddress — IPv6', () => {
  it('names loopback, unspecified, link-local, unique-local and multicast', () => {
    const cases: Record<string, AddressVerdict> = {
      '::1': 'loopback',
      '[::1]': 'loopback',
      '0:0:0:0:0:0:0:1': 'loopback',
      '::': 'unspecified',
      'fe80::1': 'link_local',
      'fe80::1%eth0': 'link_local',
      'febf:ffff::1': 'link_local',
      'fc00::1': 'private',
      'fd12:3456:789a::1': 'private',
      'fec0::1': 'private',
      'ff02::1': 'multicast',
    }
    expect(classified(cases)).toEqual(cases)
  })

  it('judges an IPv4-mapped address by the IPv4 it carries, in either spelling', () => {
    const cases: Record<string, AddressVerdict> = {
      '::ffff:127.0.0.1': 'loopback',
      '::ffff:7f00:1': 'loopback',
      '::ffff:10.0.0.1': 'private',
      '::ffff:a9fe:a9fe': 'link_local',
      '::ffff:8.8.8.8': 'public',
    }
    expect(classified(cases)).toEqual(cases)
  })

  it('judges NAT64 and 6to4 by the IPv4 they embed', () => {
    const cases: Record<string, AddressVerdict> = {
      '64:ff9b::10.0.0.1': 'private',
      '64:ff9b::7f00:1': 'loopback',
      '64:ff9b::8.8.8.8': 'public',
      '64:ff9b:1::1': 'private',
      '2002:0a00:0001::1': 'private',
      '2002:0808:0808::1': 'public',
    }
    expect(classified(cases)).toEqual(cases)
  })

  it('refuses the special-purpose, documentation and unassigned space', () => {
    const cases: Record<string, AddressVerdict> = {
      '::127.0.0.1': 'reserved',
      '2001::1': 'reserved',
      '2001:db8::1': 'reserved',
      '3fff::1': 'reserved',
      '4000::1': 'reserved',
      '100::1': 'reserved',
    }
    expect(classified(cases)).toEqual(cases)
  })

  it('accepts global unicast', () => {
    const cases: Record<string, AddressVerdict> = {
      '2606:4700:4700::1111': 'public',
      '2a00:1450:4007:80e::200e': 'public',
    }
    expect(classified(cases)).toEqual(cases)
  })

  it('parses compression and refuses malformed text', () => {
    expect(parseIPv6('1::')).toEqual(new Uint8Array([0, 1, ...new Array<number>(14).fill(0)]))
    for (const bad of ['1:::2', '1::2::3', '12345::1', 'g::1', '1:2:3:4:5:6:7:8:9', '1.2.3.4::']) {
      expect(parseIPv6(bad), bad).toBeNull()
    }
  })
})

describe('isAllowedDestination', () => {
  it('allows public addresses only, and loopback only under the development switch', () => {
    expect(isAllowedDestination('8.8.8.8', STRICT)).toBe(true)
    expect(isAllowedDestination('127.0.0.1', STRICT)).toBe(false)
    expect(isAllowedDestination('127.0.0.1', DEV)).toBe(true)
    expect(isAllowedDestination('::1', DEV)).toBe(true)
    // The switch opens loopback, never the rest of the internal network.
    expect(isAllowedDestination('10.0.0.1', DEV)).toBe(false)
    expect(isAllowedDestination('169.254.169.254', DEV)).toBe(false)
    expect(isAllowedDestination('fd00::1', DEV)).toBe(false)
  })
})

describe('checkWebhookUrl', () => {
  it('accepts a public HTTPS URL and normalises its host', () => {
    expect(checkWebhookUrl('https://Hooks.Example.ORG./kenelafia?x=1', STRICT)).toMatchObject({
      ok: true,
      host: 'hooks.example.org',
      literal: false,
    })
    expect(checkWebhookUrl('https://8.8.8.8:8443/hook', STRICT).ok).toBe(true)
    expect(checkWebhookUrl('https://[2606:4700:4700::1111]/hook', STRICT).ok).toBe(true)
  })

  it('refuses internal targets however they are spelled', () => {
    const refused = [
      'http://hooks.example.org/x',
      'https://localhost/hook',
      'https://api.localhost/hook',
      'https://127.0.0.1/hook',
      'https://2130706433/hook',
      'https://0x7f000001/hook',
      'https://127.1/hook',
      'https://10.0.0.5/hook',
      'https://169.254.169.254/latest/meta-data/',
      'https://[::1]/hook',
      'https://[::ffff:127.0.0.1]/hook',
      'https://[fe80::1]/hook',
      'https://[fd00::1]/hook',
      'https://sync-api/hook',
      'https://rustfs:9000/bucket',
      'https://postgres/',
      'https://printer.local/hook',
      'https://db.internal/hook',
      'https://nas.home.arpa/hook',
      'https://0.0.0.0/hook',
      'ftp://hooks.example.org/x',
      'javascript://hooks.example.org/x',
    ]
    for (const url of refused) {
      expect(checkWebhookUrl(url, STRICT), url).toEqual({ ok: false, reason: 'refused' })
    }
  })

  it('refuses credentials in the URL', () => {
    const withCreds = new URL('https://hooks.example.org/x')
    withCreds.username = 'alice'
    withCreds.password = 'secret'
    expect(checkWebhookUrl(withCreds.href, STRICT)).toEqual({ ok: false, reason: 'refused' })
  })

  it('reports junk as malformed, not as refused', () => {
    for (const junk of [
      'not-a-url',
      '',
      'https://',
      42,
      null,
      `https://example.org/${'x'.repeat(2048)}`,
    ]) {
      expect(checkWebhookUrl(junk, STRICT)).toEqual({ ok: false, reason: 'malformed' })
    }
  })

  it('under the development switch, opens loopback (HTTP included) and nothing else', () => {
    expect(checkWebhookUrl('http://127.0.0.1:8787/hook', DEV).ok).toBe(true)
    expect(checkWebhookUrl('http://localhost:8787/hook', DEV).ok).toBe(true)
    expect(checkWebhookUrl('http://[::1]:8787/hook', DEV).ok).toBe(true)
    expect(checkWebhookUrl('https://localhost/hook', DEV).ok).toBe(true)
    // Cleartext stays refused off this machine, and private ranges stay refused entirely.
    expect(checkWebhookUrl('http://hooks.example.org/x', DEV).ok).toBe(false)
    expect(checkWebhookUrl('http://192.168.1.10/hook', DEV).ok).toBe(false)
    expect(checkWebhookUrl('https://10.0.0.5/hook', DEV).ok).toBe(false)
    expect(checkWebhookUrl('https://sync-api/hook', DEV).ok).toBe(false)
  })
})
