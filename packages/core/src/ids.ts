/** Stable client-side identifier generation: UUID v4, never server auto-increment. */
function formatUuidV4(bytes: Uint8Array): string {
  const b6 = bytes[6] ?? 0
  const b8 = bytes[8] ?? 0
  bytes[6] = (b6 & 0x0f) | 0x40
  bytes[8] = (b8 & 0x3f) | 0x80
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
}

function uuidFromRandomBytes(): string {
  const bytes = new Uint8Array(16)
  crypto.getRandomValues(bytes)
  return formatUuidV4(bytes)
}

export function newUuid(): string {
  if (typeof crypto.randomUUID === 'function') return crypto.randomUUID()
  if (typeof crypto.getRandomValues === 'function') return uuidFromRandomBytes()
  throw new Error('WEB_CRYPTO_UNAVAILABLE')
}

/**
 * The same UUID v4-shaped id from the same parts, on every workstation: the first 16 bytes of the
 * SHA-256 of the parts, with the version and variant bits set. For a row that must exist once per
 * facility and thing — a clinician's agenda, a standard motive — and that two desks may create
 * offline: both create the same id, and the server keeps the later write instead of two rows.
 */
export async function deterministicUuid(...parts: readonly string[]): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(parts.join('\u0000')))
  return formatUuidV4(new Uint8Array(digest).slice(0, 16))
}
