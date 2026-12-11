import type { ChangeLogEntry } from '@kenelafia/domain/changelog'
import {
  stripForbiddenSyncFields,
  LOCAL_ONLY_SYNC_FIELDS,
  type EnrollRequest,
  type EnrollResponse,
  type WireChange,
} from '@kenelafia/api-contract'
import { fillCreatePatch, needsCreateFill, openChangeLogPatch } from '@/repo/auditSeal'
import { SealedRecordLockedError } from '@kenelafia/domain/errors'
import {
  createSyncFetch,
  readProblem,
  saveSyncToken,
  SyncHttpError,
  type SyncClientOptions,
} from './config'
import { resolveEnrollSecret } from './enrollSecret'
import { loadSiteEnrollToken } from './siteEnrollToken'

/**
 * A push can run before the background seal of a creation lands. Its journal row then has no
 * protected field, and the server would store the record without them. They come from the record's
 * envelope; without the facility key the change waits, like any sealed one.
 */
async function wholePatch(
  entry: ChangeLogEntry,
  dek: CryptoKey | undefined,
): Promise<Record<string, unknown>> {
  if (entry.patch == null || !needsCreateFill(entry, entry.patch)) {
    return openChangeLogPatch(dek, entry)
  }
  if (!dek) throw new SealedRecordLockedError(entry.entityType, entry.entityId)
  return fillCreatePatch(dek, entry, entry.patch)
}

/** Converts a local outbox entry into a wire change (without seq/syncState). */
export async function toWireChange(entry: ChangeLogEntry, dek?: CryptoKey): Promise<WireChange> {
  const rawPatch = await wholePatch(entry, dek)
  const {
    seq: _seq,
    syncState: _sync,
    attemptCount: _a,
    errorHash: _e,
    nextAttemptAt: _n,
    encPatch: _enc,
    patch: _patch,
    ...wire
  } = entry
  // Defense in depth: credentials (passwordHash) are device-local and must never cross the wire,
  // not even named in changedFields (the server rejects a User change that carries or names one).
  // This is the single chokepoint every outgoing change flows through.
  //
  // The full patch travels beside `enc`: the sync server is a trusted processor that stores it
  // encrypted at rest, merges every field, and serves the warehouse feed from it. `enc` still
  // travels too, to keep the receiving workstation's disk sealed (the wire is TLS; the envelope is
  // for disks).
  const patch = stripForbiddenSyncFields(entry.entityType, rawPatch)
  const localOnly = new Set(LOCAL_ONLY_SYNC_FIELDS[entry.entityType] ?? [])
  const changedFields = wire.changedFields.filter(
    (f) => !localOnly.has(f) && (f in patch || f === 'enc' || f === 'fieldMeta'),
  )
  return { ...wire, changedFields, patch }
}

export async function enrollDevice(
  req: EnrollRequest,
  opts: SyncClientOptions & { siteEnrollToken?: string } = {},
): Promise<EnrollResponse> {
  // Same AbortController timeout as every other sync call (45 s): a half-open 2G link during
  // enrollment must not hang forever, the one moment a clinician cannot work yet.
  // `token: null` is deliberate: enrollment must not reuse a stale bearer from a prior session.
  const fetchFn = createSyncFetch({ ...opts, token: null })
  const siteToken = opts.siteEnrollToken ?? loadSiteEnrollToken()
  const headers: Record<string, string> = { 'Content-Type': 'application/json' }

  if (siteToken) {
    headers['X-Site-Enroll-Token'] = siteToken
  } else {
    const enrollSecret = await resolveEnrollSecret()
    if (!enrollSecret) {
      throw new SyncHttpError(403, 'enroll_secret_missing')
    }
    headers['X-Sync-Enroll-Secret'] = enrollSecret
  }

  const res = await fetchFn('/api/v1/enroll', {
    method: 'POST',
    headers,
    body: JSON.stringify(req),
  })
  if (!res.ok) throw new SyncHttpError(res.status, (await readProblem(res)).code)
  const body = (await res.json()) as EnrollResponse
  // No owner: `/enroll` registers the device with no user session, and the server leaves
  // `role = null` until a `facility/login` links `devices.user_id` (see ARCHITECTURE.md § Server).
  // A token with no owner opens no local login shortcut — that is what `syncTokenBelongsTo` means.
  saveSyncToken(body.token, body.siteId)
  return body
}

export async function checkSyncHealth(opts: SyncClientOptions = {}): Promise<boolean> {
  const fetchFn = createSyncFetch(opts)
  try {
    const res = await fetchFn('/api/v1/health')
    if (!res.ok) return false
    const body = (await res.json()) as { db: string }
    return body.db === 'up'
  } catch {
    return false
  }
}
