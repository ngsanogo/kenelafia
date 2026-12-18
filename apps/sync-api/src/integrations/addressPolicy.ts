/**
 * Where a webhook may point. Pure functions: no DNS, no sockets, no environment.
 *
 * The stack may be hosted by an operator for many facilities. A facility
 * administrator registers the webhook URL, so the URL is tenant input, and the server is the one
 * that connects to it. Without this policy a tenant could make the server POST into the
 * operator's own network: the database, the object store, a cloud metadata endpoint at
 * 169.254.169.254, a Compose service by its bare name. The rule is therefore an ALLOW-list:
 * public unicast addresses only, everything else refused. Loopback is the single exception, and
 * only behind the development switch (`WEBHOOK_DEV_ALLOW_LOOPBACK`, see `egress.ts`).
 *
 * These functions judge one string. They are called twice per delivery path: on the URL (a
 * literal address, or a name that can never be public) and on every address the name resolves
 * to (`egress.ts`), which is the check that actually matters.
 */

export type AddressVerdict =
  'public' | 'loopback' | 'private' | 'link_local' | 'unspecified' | 'multicast' | 'reserved' | 'invalid'

/** One IPv4 range: first address as a 32-bit number, prefix length, verdict. */
type V4Range = readonly [base: number, prefix: number, verdict: Exclude<AddressVerdict, 'public'>]

function v4(a: number, b: number, c: number, d: number): number {
  return ((a << 24) >>> 0) + (b << 16) + (c << 8) + d
}

/**
 * Every IPv4 block that is not ordinary public unicast (IANA special-purpose registry).
 * CGNAT (100.64/10) counts as private: on an operator host it is somebody's internal network.
 */
const V4_RANGES: readonly V4Range[] = [
  [v4(0, 0, 0, 0), 8, 'unspecified'],
  [v4(10, 0, 0, 0), 8, 'private'],
  [v4(100, 64, 0, 0), 10, 'private'],
  [v4(127, 0, 0, 0), 8, 'loopback'],
  [v4(169, 254, 0, 0), 16, 'link_local'],
  [v4(172, 16, 0, 0), 12, 'private'],
  [v4(192, 0, 0, 0), 24, 'reserved'],
  [v4(192, 0, 2, 0), 24, 'reserved'],
  [v4(192, 88, 99, 0), 24, 'reserved'],
  [v4(192, 168, 0, 0), 16, 'private'],
  [v4(198, 18, 0, 0), 15, 'reserved'],
  [v4(198, 51, 100, 0), 24, 'reserved'],
  [v4(203, 0, 113, 0), 24, 'reserved'],
  [v4(224, 0, 0, 0), 4, 'multicast'],
  [v4(240, 0, 0, 0), 4, 'reserved'],
]

/** Strict dotted quad, as `new URL()` and `dns.lookup` print it. `null` for anything else. */
function parseIPv4(text: string): number[] | null {
  const match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(text)
  if (!match) return null
  const octets = match.slice(1).map(Number)
  return octets.every((o) => o <= 255) ? octets : null
}

function classifyV4(octets: readonly number[]): AddressVerdict {
  const value = v4(octets[0], octets[1], octets[2], octets[3])
  for (const [base, prefix, verdict] of V4_RANGES) {
    const mask = prefix === 0 ? 0 : (0xffffffff << (32 - prefix)) >>> 0
    if ((value & mask) >>> 0 === base) return verdict
  }
  return 'public'
}

/**
 * IPv6 text to 16 bytes, or `null`. Handles `::` compression, an embedded dotted IPv4 tail
 * (`::ffff:127.0.0.1`) and a zone suffix (`fe80::1%eth0`, which is link-local anyway).
 */
export function parseIPv6(text: string): Uint8Array | null {
  const zone = text.indexOf('%')
  const body = zone >= 0 ? text.slice(0, zone) : text
  if (body.length === 0 || body.length > 45) return null
  const halves = body.split('::')
  if (halves.length > 2) return null

  const groupsOf = (part: string, mayEndInV4: boolean): number[] | null => {
    if (part === '') return []
    const pieces = part.split(':')
    const out: number[] = []
    for (let i = 0; i < pieces.length; i++) {
      const piece = pieces[i]
      if (mayEndInV4 && i === pieces.length - 1 && piece.includes('.')) {
        const octets = parseIPv4(piece)
        if (!octets) return null
        out.push((octets[0] << 8) | octets[1], (octets[2] << 8) | octets[3])
        continue
      }
      if (!/^[0-9a-f]{1,4}$/i.test(piece)) return null
      out.push(Number.parseInt(piece, 16))
    }
    return out
  }

  let groups: number[]
  if (halves.length === 1) {
    const all = groupsOf(halves[0], true)
    if (!all || all.length !== 8) return null
    groups = all
  } else {
    const head = groupsOf(halves[0], false)
    const tail = groupsOf(halves[1], true)
    if (!head || !tail) return null
    const missing = 8 - head.length - tail.length
    if (missing < 1) return null
    groups = [...head, ...new Array<number>(missing).fill(0), ...tail]
  }
  const bytes = new Uint8Array(16)
  groups.forEach((g, i) => {
    bytes[i * 2] = g >> 8
    bytes[i * 2 + 1] = g & 0xff
  })
  return bytes
}

function startsWith(bytes: Uint8Array, prefix: readonly number[], bits: number): boolean {
  for (let bit = 0; bit < bits; bit++) {
    const byte = bit >> 3
    const mask = 0x80 >> (bit & 7)
    if ((bytes[byte] & mask) !== ((prefix[byte] ?? 0) & mask)) return false
  }
  return true
}

function classifyV6(bytes: Uint8Array): AddressVerdict {
  const zeroUpTo = (n: number) => bytes.slice(0, n).every((b) => b === 0)
  if (zeroUpTo(16)) return 'unspecified'
  if (zeroUpTo(15) && bytes[15] === 1) return 'loopback'
  // IPv4-mapped (::ffff:a.b.c.d): the socket really talks IPv4 to the embedded address.
  if (zeroUpTo(10) && bytes[10] === 0xff && bytes[11] === 0xff) return classifyV4([...bytes.slice(12)])
  // IPv4-compatible (::a.b.c.d), deprecated: nothing legitimate lives there.
  if (zeroUpTo(12)) return 'reserved'
  // NAT64 well-known prefix: a translator forwards to the embedded IPv4, so judge that one.
  if (startsWith(bytes, [0x00, 0x64, 0xff, 0x9b, 0, 0, 0, 0, 0, 0, 0, 0], 96)) {
    return classifyV4([...bytes.slice(12)])
  }
  // Local-use NAT64 (64:ff9b:1::/48) translates into a private network by definition.
  if (startsWith(bytes, [0x00, 0x64, 0xff, 0x9b, 0x00, 0x01], 48)) return 'private'
  // 6to4 embeds an IPv4 in bits 16–47.
  if (startsWith(bytes, [0x20, 0x02], 16)) return classifyV4([...bytes.slice(2, 6)])
  if (startsWith(bytes, [0xfc], 7)) return 'private'
  if (startsWith(bytes, [0xfe, 0x80], 10)) return 'link_local'
  if (startsWith(bytes, [0xfe, 0xc0], 10)) return 'private'
  if (startsWith(bytes, [0xff], 8)) return 'multicast'
  // IETF special-purpose block (Teredo, ORCHID, benchmarking, …) and the documentation prefixes.
  if (startsWith(bytes, [0x20, 0x01, 0x00, 0x00], 23)) return 'reserved'
  if (startsWith(bytes, [0x20, 0x01, 0x0d, 0xb8], 32)) return 'reserved'
  if (startsWith(bytes, [0x3f, 0xff], 20)) return 'reserved'
  // Global unicast is 2000::/3. Everything else is unassigned or special.
  if (!startsWith(bytes, [0x20], 3)) return 'reserved'
  return 'public'
}

/** What kind of address this is. Accepts a bare or bracketed literal; anything else is `invalid`. */
export function classifyAddress(address: string): AddressVerdict {
  const literal = address.startsWith('[') && address.endsWith(']') ? address.slice(1, -1) : address
  const octets = parseIPv4(literal)
  if (octets) return classifyV4(octets)
  if (literal.includes(':')) {
    const bytes = parseIPv6(literal)
    if (bytes) return classifyV6(bytes)
  }
  return 'invalid'
}

export interface EgressPolicy {
  /** Development only: also accept loopback addresses and plain HTTP to them. */
  allowLoopback: boolean
}

/** May the server open a connection to this address? */
export function isAllowedDestination(address: string, policy: EgressPolicy): boolean {
  const verdict = classifyAddress(address)
  return verdict === 'public' || (policy.allowLoopback && verdict === 'loopback')
}

/**
 * Name suffixes that never resolve publicly — a host under one is an internal machine by
 * construction. A bare name (no dot at all) is refused separately: that is how a Compose service
 * (`sync-api`, `postgres`, `rustfs`) or an intranet host is addressed.
 */
const INTERNAL_SUFFIXES = [
  'localhost',
  'local',
  'localdomain',
  'internal',
  'intranet',
  'lan',
  'home',
  'corp',
  'home.arpa',
] as const

function isInternalName(host: string): boolean {
  return INTERNAL_SUFFIXES.some((suffix) => host === suffix || host.endsWith(`.${suffix}`))
}

function isLoopbackName(host: string): boolean {
  return host === 'localhost' || host.endsWith('.localhost')
}

const WEBHOOK_URL_MAX_LENGTH = 2048

export type WebhookUrlCheck =
  | {
      ok: true
      url: URL
      /** Host as the resolver should see it: lower case, no brackets, no trailing dot. */
      host: string
      /** Set when the host is an IP literal: no DNS is involved, it was judged here. */
      literal: boolean
    }
  | { ok: false; reason: 'malformed' | 'refused' }

/**
 * The URL-level half of the policy: scheme, credentials, literal addresses, internal names.
 *
 * `malformed` means it is not a URL at all (a 400 with a field error); `refused` means it is a URL
 * pointing somewhere a webhook may not go (`integrations.webhook_url_refused`).
 */
export function checkWebhookUrl(raw: unknown, policy: EgressPolicy): WebhookUrlCheck {
  if (typeof raw !== 'string' || raw.length < 8 || raw.length > WEBHOOK_URL_MAX_LENGTH) {
    return { ok: false, reason: 'malformed' }
  }
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    return { ok: false, reason: 'malformed' }
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return { ok: false, reason: 'refused' }
  // Credentials in a URL would be stored in clear and replayed as Basic auth on every delivery.
  if (url.username || url.password) return { ok: false, reason: 'refused' }

  let host = url.hostname.toLowerCase()
  if (host.startsWith('[') && host.endsWith(']')) host = host.slice(1, -1)
  if (host.endsWith('.')) host = host.slice(0, -1)
  if (host === '') return { ok: false, reason: 'malformed' }

  const verdict = classifyAddress(host)
  const literal = verdict !== 'invalid'
  let loopback: boolean
  if (literal) {
    if (!isAllowedDestination(host, policy)) return { ok: false, reason: 'refused' }
    loopback = verdict === 'loopback'
  } else {
    loopback = isLoopbackName(host)
    if (loopback && !policy.allowLoopback) return { ok: false, reason: 'refused' }
    if (!loopback && (!host.includes('.') || isInternalName(host))) {
      return { ok: false, reason: 'refused' }
    }
  }
  // Cleartext only ever to this same machine, and only in development: event ids are
  // health-adjacent, and a LAN is not a trusted wire.
  if (url.protocol === 'http:' && !(policy.allowLoopback && loopback)) {
    return { ok: false, reason: 'refused' }
  }
  return { ok: true, url, host, literal }
}
