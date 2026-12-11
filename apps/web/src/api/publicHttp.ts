/**
 * URL and problem-body reading for callers that are not a clinical workstation.
 * Kept out of `sync/config`, which also holds device tokens and the person session.
 */

export function normalizeSyncApiBase(url: string): string {
  const trimmed = url.replace(/\/$/, '')
  if (trimmed === '/api') return ''
  if (trimmed.endsWith('/api')) return trimmed.slice(0, -4)
  return trimmed
}

/** Sync API origin. Paths in the client stay rooted at `/api/v1/...`. */
export function syncApiBase(): string {
  const url = import.meta.env.VITE_SYNC_API_URL as string | undefined
  if (url !== undefined && url !== '') {
    return normalizeSyncApiBase(url)
  }
  if (import.meta.env.DEV) {
    return normalizeSyncApiBase('http://localhost:3100')
  }
  throw new Error(
    'VITE_SYNC_API_URL must be set at build time (e.g. /api or http://localhost:3100). Refusing to guess.',
  )
}

/** What the client reads from the RFC 9457 body of a refused call. `code` is always set. */
export interface ApiProblem {
  code: string
  mfaTicket?: string
  otpauthUrl?: string
  totpSecret?: string
  webauthnAvailable: boolean
}

/** The one way the web client reads a refused response. Never throws. */
export async function readProblem(res: Response): Promise<ApiProblem> {
  const body: unknown = await res.json().catch(() => null)
  const member = (name: keyof ApiProblem): unknown =>
    typeof body === 'object' && body !== null ? (body as Record<string, unknown>)[name] : undefined
  const text = (name: keyof ApiProblem): string | undefined => {
    const value = member(name)
    return typeof value === 'string' ? value : undefined
  }
  return {
    code: text('code') ?? 'request_failed',
    mfaTicket: text('mfaTicket'),
    otpauthUrl: text('otpauthUrl'),
    totpSecret: text('totpSecret'),
    webauthnAvailable: member('webauthnAvailable') === true,
  }
}
