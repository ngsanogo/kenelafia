import type { KenelafiaDB } from '@/repo/db/schema'
import type { AccessAction, AccessLogEntry } from '@kenelafia/domain/entities'
import { SealedRecordLockedError } from '@kenelafia/domain/errors'
import { csvField } from '@/core/csv'
import { newUuid } from '@/core/ids'
import { nowIso } from '@/core/clock'
import { reportEvent } from '@/core/observability'
import { stripDiacritics } from '@/core/phonetics'
import type { KeyProvider } from './keyProvider'
import { buildStoredAccessLogEntry, hydrateAccessLogRows } from './auditSeal'

/**
 * ACCESS LOG (§7.2) — traceability of READS (record open, search, export, print) and BREAK-GLASS
 * events that the `changeLog` (writes) does not cover. Append-only, local to the workstation.
 * Audit writes must never interrupt the care flow: on critical paths, callers use
 * {@link logAccessBestEffort}, which absorbs failure without hiding it. A bare `.catch(() => {})`
 * would make a mute journal indistinguishable from a workstation where nobody opened a record.
 */

/** Actor for an access event (derived from the current session). */
export interface AccessActor {
  siteId: string
  deviceId: string
  userId: string
  userName?: string
  role?: string
}

export interface AccessEvent {
  actor: AccessActor
  action: AccessAction
  targetType?: string
  targetId?: string
  targetLabel?: string
  reason?: string
  emergency?: boolean
}

/**
 * Records one access. `keyProvider` is required: without it, the names and reasons would be written
 * in clear and stay so until `resealJournals` runs at the next sign-in. A workstation with no key
 * still passes its provider, which answers `undefined`.
 */
export async function logAccess(
  db: KenelafiaDB,
  ev: AccessEvent,
  keyProvider: KeyProvider,
  at: string = nowIso(),
): Promise<void> {
  const id = newUuid()
  const dek = keyProvider.getDek()
  const entry = await buildStoredAccessLogEntry(
    {
      id,
      at,
      siteId: ev.actor.siteId,
      deviceId: ev.actor.deviceId,
      userId: ev.actor.userId,
      role: ev.actor.role,
      action: ev.action,
      targetType: ev.targetType,
      targetId: ev.targetId,
      emergency: ev.emergency ? true : undefined,
    },
    {
      userName: ev.actor.userName,
      targetLabel: ev.targetLabel,
      reason: ev.reason,
    },
    dek,
  )
  await db.accessLog.add(entry)
}

/**
 * Records an access without ever interrupting the care flow: the write failure is swallowed but
 * counted (`audit.write_failed`), mirroring the telemetry seam's own self-observation, so a
 * journal that silently stopped recording still shows up somewhere. `reportEvent` carries the
 * error NAME only — messages interpolate patient ids.
 *
 * Returns a promise that never rejects: `await` it where the entry must exist before returning
 * (`mergePatients`), or `void` it on a render path where waiting would stall the screen.
 */
export function logAccessBestEffort(
  db: KenelafiaDB,
  ev: AccessEvent,
  keyProvider: KeyProvider,
  at: string = nowIso(),
): Promise<void> {
  return logAccess(db, ev, keyProvider, at).catch((e: unknown) => {
    reportEvent('audit.write_failed', {
      errorName: e instanceof Error ? e.name : 'Other',
    })
  })
}

/** A break-glass override was requested without the justification that makes it accountable. */
export class BreakGlassReasonRequiredError extends Error {
  readonly code = 'BREAK_GLASS_REASON_REQUIRED'
  constructor() {
    super('A break-glass override requires a non-empty justification.')
    this.name = 'BreakGlassReasonRequiredError'
  }
}

/**
 * BREAK-GLASS (§4.1/§7.2): traced override of a permission normally denied. Records a
 * `break-glass` access in emergency, with mandatory justification. Its review is recorded on the
 * server, against the central journal's row (ADR 0009).
 *
 * Fails closed on the justification: an empty reason would turn a traceable override into an
 * untraceable one, so it is checked here rather than trusted to every caller.
 */
export async function recordBreakGlass(
  db: KenelafiaDB,
  ev: Omit<AccessEvent, 'action' | 'emergency'> & { reason: string },
  keyProvider: KeyProvider,
): Promise<void> {
  if (ev.reason.trim().length === 0) throw new BreakGlassReasonRequiredError()
  await logAccess(db, { ...ev, action: 'break-glass', emergency: true }, keyProvider)
}

/** How many rows the audit panel shows at once; its CSV export has no such limit. */
export const ACCESS_LOG_PANEL_LIMIT = 500

/**
 * Rows read per step of a search, so that a long journal never blocks the screen. One more than the
 * panel shows: opening it, with nothing searched, takes a single step.
 */
const SEARCH_STEP = ACCESS_LOG_PANEL_LIMIT + 1

/**
 * Most recent access entries, newest first.
 *
 * This is the workstation-local view; `seq` orders it but is not proof of integrity. The
 * authoritative journal is the server's `access_audit`, verified server-side by recomputing its
 * append-only SHA-256 digest (`access_audit_digest`, `verifyAccessAuditIntegrity`) to flag rows
 * altered or deleted out of band — detecting corruption, not non-repudiation.
 */
export async function listAccessLog(
  db: KenelafiaDB,
  limit = ACCESS_LOG_PANEL_LIMIT,
  keyProvider?: KeyProvider,
): Promise<AccessLogEntry[]> {
  const rows = await db.accessLog.orderBy('seq').reverse().limit(limit).toArray()
  return hydrateAccessLogRows(keyProvider?.getDek(), rows)
}

export type AccessLogFilter = 'all' | 'policy' | 'emergency' | 'access'

/** Client-side filter for the audit panel (local journal only). */
export function matchesAccessLogFilter(row: AccessLogEntry, filter: AccessLogFilter): boolean {
  if (filter === 'all') return true
  if (filter === 'policy') return row.action === 'policy-change'
  if (filter === 'emergency') return row.emergency === true
  return (
    row.action === 'view-record' ||
    row.action === 'search' ||
    row.action === 'export' ||
    row.action === 'print' ||
    row.action === 'reidentify' ||
    row.action === 'merge' ||
    row.action === 'login' ||
    row.action === 'login-failed'
  )
}

export interface AccessLogQuery {
  /** Segmented control: kind of event. */
  filter?: AccessLogFilter
  /**
   * Free text matched against the record id, its label and, with `patientNameOf`, the patient's
   * name, accents and case aside. Empty = any record. Most entries hold an id and no name, so "who
   * opened Konaté" finds them only through `patientNameOf`.
   */
  patientQuery?: string
  /**
   * Free text matched against the actor's name or user id, accents and case aside. Empty = any.
   */
  userQuery?: string
  limit?: number
  /** Names the patient behind a `targetId` (`journalPatientNames`), for someone who may read them. */
  patientNameOf?: (targetId: string) => string | undefined
}

/** A journal entry as it is shown, with the patient it points at when the reader may know them. */
export interface AccessLogRow extends AccessLogEntry {
  patientName?: string
}

/** How names are compared: « konate » finds « Konaté ». */
function fold(text: string): string {
  return stripDiacritics(text).toLocaleLowerCase()
}

export interface AccessLogResult {
  /** Newest first, at most `limit`. */
  rows: AccessLogRow[]
  /** Older entries also match: `rows` is not the whole answer. */
  more: boolean
}

/**
 * Local journal, newest first, filtered for a supervisor's investigation. Reads back through the
 * whole journal until `limit` entries match, never through its newest entries only: an empty answer
 * is read as proof that nobody opened the record.
 *
 * Names are sealed, so a name cannot be searched without the key: that throws, it does not answer
 * "none".
 */
export async function queryAccessLog(
  db: KenelafiaDB,
  query: AccessLogQuery = {},
  keyProvider?: KeyProvider,
): Promise<AccessLogResult> {
  const limit = query.limit ?? ACCESS_LOG_PANEL_LIMIT
  const filter = query.filter ?? 'all'
  const patient = fold(query.patientQuery?.trim() ?? '')
  const user = fold(query.userQuery?.trim() ?? '')
  const dek = keyProvider?.getDek()
  const matches = (needle: string, ...values: (string | undefined)[]) =>
    needle === '' || values.some((value) => value !== undefined && fold(value).includes(needle))

  const found: AccessLogRow[] = []
  let before = Infinity
  while (found.length <= limit) {
    const step = await db.accessLog.where('seq').below(before).reverse().limit(SEARCH_STEP).toArray()
    const oldest = step.at(-1)?.seq
    if (oldest === undefined) break
    before = oldest
    // The kind of event is in clear: only what it keeps is worth decrypting.
    const candidates = step.filter((row) => matchesAccessLogFilter(row, filter))
    const sealed = !dek && (patient || user) ? candidates.find((row) => row.enc != null) : undefined
    if (sealed) throw new SealedRecordLockedError('AccessLog', sealed.id)
    for (const row of await hydrateAccessLogRows(dek, candidates)) {
      const patientName = row.targetId ? query.patientNameOf?.(row.targetId) : undefined
      if (
        matches(patient, row.targetId, row.targetLabel, patientName) &&
        matches(user, row.userId, row.userName)
      ) {
        found.push({ ...row, patientName })
      }
    }
  }
  return { rows: found.slice(0, limit), more: found.length > limit }
}

/** CSV of the entries a supervisor sees, for a spreadsheet (UTF-8 with BOM). Never the reason. */
export function accessLogToCsv(rows: readonly AccessLogRow[]): string {
  const lines = [
    [
      'at',
      'action',
      'userId',
      'userName',
      'targetType',
      'targetId',
      'targetLabel',
      'patientName',
      'emergency',
    ],
    ...rows.map((r) => [
      r.at,
      r.action,
      r.userId,
      r.userName ?? '',
      r.targetType ?? '',
      r.targetId ?? '',
      r.targetLabel ?? '',
      r.patientName ?? '',
      r.emergency ? 'true' : '',
    ]),
  ]
  return `\uFEFF${lines.map((cells) => cells.map((cell) => csvField(cell)).join(',')).join('\n')}`
}

/** Policy-change entries about one person, newest first, from this workstation's whole journal. */
export async function listUserPolicyHistory(
  db: KenelafiaDB,
  targetUserId: string,
  limit = 20,
  keyProvider?: KeyProvider,
): Promise<AccessLogEntry[]> {
  const rows = await db.accessLog
    .where('targetId')
    .equals(targetUserId)
    .filter((row) => row.action === 'policy-change')
    .sortBy('seq')
  return hydrateAccessLogRows(keyProvider?.getDek(), rows.reverse().slice(0, limit))
}
