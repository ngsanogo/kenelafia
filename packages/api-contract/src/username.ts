/** Login identifiers: lowercase, unique per site, synced across workstations. */

const MIN_USERNAME_LENGTH = 3
const MAX_USERNAME_LENGTH = 32

const USERNAME_PATTERN = /^[a-z][a-z0-9._-]{2,31}$/

export type UsernameProblem = 'empty' | 'invalid-format' | 'too-short' | 'too-long'

export function sanitizeUsername(raw: string): string {
  return raw
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9._-]/g, '')
    .slice(0, MAX_USERNAME_LENGTH)
}

const TITLE_PREFIXES = new Set(['dr', 'pr', 'm', 'mme', 'mr', 'mlle', 'inf', 'sf'])

/** From display name; caller still checks uniqueness (may append a suffix). */
export function suggestUsername(displayName: string): string {
  const parts = displayName
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .split(/\s+/)
    .map((p) => p.replace(/[^a-z]/g, ''))
    .filter((p) => p.length > 1 && !TITLE_PREFIXES.has(p))
  if (parts.length === 0) return ''
  if (parts.length === 1) return parts[0].slice(0, MAX_USERNAME_LENGTH)
  const first = parts[0]
  const last = parts[parts.length - 1]
  const candidate = `${first[0] ?? ''}${last}`.slice(0, MAX_USERNAME_LENGTH)
  return candidate.length >= MIN_USERNAME_LENGTH ? candidate : last.slice(0, MAX_USERNAME_LENGTH)
}

export function usernameProblem(username: string): UsernameProblem | null {
  const trimmed = username.trim()
  if (!trimmed) return 'empty'
  if (trimmed.length < MIN_USERNAME_LENGTH) return 'too-short'
  if (trimmed.length > MAX_USERNAME_LENGTH) return 'too-long'
  if (!USERNAME_PATTERN.test(trimmed)) return 'invalid-format'
  return null
}

export function isAcceptableUsername(username: string): boolean {
  return usernameProblem(username) === null
}

/** Sync collision suffix from user id; {@link uniqueUsername} uses numeric order locally. */
export function disambiguateUsername(base: string, userId: string): string {
  const tag = userId.replace(/-/g, '').slice(0, 4).toLowerCase()
  const suffix = `-${tag}`
  const root = base.slice(0, Math.max(MIN_USERNAME_LENGTH, MAX_USERNAME_LENGTH - suffix.length))
  const candidate = sanitizeUsername(`${root}${suffix}`)
  return candidate.length >= MIN_USERNAME_LENGTH ? candidate : `user${tag}`.slice(0, MAX_USERNAME_LENGTH)
}

export function uniqueUsername(base: string, taken: ReadonlySet<string>): string {
  const root = sanitizeUsername(base)
  if (!root) return ''
  if (!taken.has(root)) return root
  for (let n = 2; n < 10_000; n++) {
    const suffix = String(n)
    const candidate = `${root.slice(0, MAX_USERNAME_LENGTH - suffix.length)}${suffix}`
    if (!taken.has(candidate)) return candidate
  }
  return root
}
