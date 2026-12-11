/**
 * Append-only Art. 17 erasure ledger.
 *
 * Live subject erasure strips PostgreSQL + attachment objects and queues `entity_purges`. Those
 * rows live **inside** `pgdata`, so a restore to a pre-erase PITR point resurrects the subject
 * **and** forgets that the erasure ever happened. This ledger lives on a volume that restore does
 * not overwrite; after every restore the operator re-applies it so erased subjects stay erased.
 *
 * Format: one JSON object per line (JSONL), append-only. Entries are idempotent under re-apply
 * (`erasePatientSubject` + attachment purge already no-op on purged rows).
 */
import { appendFileSync, mkdirSync, readFileSync, existsSync } from 'node:fs'
import { dirname } from 'node:path'
import type pg from 'pg'
import { withTenant } from '../db/db.js'
import { erasePatientSubject } from './entityPurge.js'
import { purgeAttachmentObjectsForSite } from '../storage/attachmentPurge.js'
import { errorCode, errorName, log } from '../runtime/observability.js'
import { isProductionRuntime } from '../config.js'

const ERASURE_LEDGER_SCHEMA = 1 as const

/** One subject-level erasure that must survive a database restore. */
export interface ErasureLedgerEntry {
  v: typeof ERASURE_LEDGER_SCHEMA
  siteId: string
  subjectId: string
  erasedAt: string
  /** Attachment entity ids known at erase time — re-delete object bytes after restore. */
  attachmentIds: string[]
}

/**
 * Path of the append-only ledger file.
 *
 * - Explicit `ERASURE_LEDGER_PATH` always wins.
 * - Production defaults to `/var/lib/kenelafia/erasure-ledger/ledger.jsonl` (dedicated volume).
 * - Non-production returns null unless set — tests/dev without restore durability unless opted in.
 */
export function erasureLedgerPath(): string | null {
  const raw = process.env.ERASURE_LEDGER_PATH?.trim()
  if (raw) return raw
  if (isProductionRuntime()) return '/var/lib/kenelafia/erasure-ledger/ledger.jsonl'
  return null
}

export function serializeErasureLedgerEntry(entry: ErasureLedgerEntry): string {
  return `${JSON.stringify(entry)}\n`
}

export function parseErasureLedgerLine(line: string): ErasureLedgerEntry | null {
  const trimmed = line.trim()
  if (!trimmed) return null
  let raw: unknown
  try {
    raw = JSON.parse(trimmed)
  } catch {
    return null
  }
  if (!raw || typeof raw !== 'object') return null
  const o = raw as Record<string, unknown>
  if (o.v !== ERASURE_LEDGER_SCHEMA) return null
  if (typeof o.siteId !== 'string' || typeof o.subjectId !== 'string') return null
  if (typeof o.erasedAt !== 'string') return null
  const attachmentIds = Array.isArray(o.attachmentIds)
    ? o.attachmentIds.filter((id): id is string => typeof id === 'string')
    : []
  return {
    v: ERASURE_LEDGER_SCHEMA,
    siteId: o.siteId,
    subjectId: o.subjectId,
    erasedAt: o.erasedAt,
    attachmentIds,
  }
}

/**
 * Append one subject erasure. Fail-closed: throws if the path is required and the write fails.
 * Uses O_APPEND so concurrent erasures never tear a line.
 */
export function appendErasureLedgerEntry(entry: ErasureLedgerEntry, path = erasureLedgerPath()): void {
  if (!path) {
    if (isProductionRuntime()) {
      throw new Error('ERASURE_LEDGER_PATH unresolved in production — refuse to complete Art. 17 erase')
    }
    return
  }
  mkdirSync(dirname(path), { recursive: true })
  appendFileSync(path, serializeErasureLedgerEntry(entry), { encoding: 'utf8', mode: 0o644 })
}

/** Read every well-formed entry; malformed lines are skipped and counted (never halt re-apply). */
export function readErasureLedger(path: string): {
  entries: ErasureLedgerEntry[]
  malformedLines: number
} {
  if (!existsSync(path)) return { entries: [], malformedLines: 0 }
  const text = readFileSync(path, 'utf8')
  const entries: ErasureLedgerEntry[] = []
  let malformedLines = 0
  for (const line of text.split('\n')) {
    if (!line.trim()) continue
    const parsed = parseErasureLedgerLine(line)
    if (!parsed) {
      malformedLines++
      continue
    }
    entries.push(parsed)
  }
  return { entries, malformedLines }
}

/**
 * Collapse to the latest entry per (siteId, subjectId) — re-apply once per subject is enough;
 * attachmentIds from the latest entry are the most complete set recorded after prior erases.
 */
export function uniqueSubjects(entries: ErasureLedgerEntry[]): ErasureLedgerEntry[] {
  const map = new Map<string, ErasureLedgerEntry>()
  for (const e of entries) {
    map.set(`${e.siteId}\0${e.subjectId}`, e)
  }
  return [...map.values()]
}

export interface ReapplyErasureLedgerResult {
  subjects: number
  purgedEntities: number
  attachmentObjectsPurged: number
  unreadableRows: number
  attachmentObjectsFailed: number
  attachmentObjectsUnreachable: number
  malformedLines: number
}

/**
 * Re-apply every ledger subject onto the live store after a restore. Idempotent.
 *
 * Does not write facility access-audit rows (the original erase already did; a restore re-apply is
 * an ops act, not a new Art. 17 request). Fail-soft per subject: one bad subject does not skip the
 * rest; totals surface unreadable/failed counts for the exit-code contract.
 */
export async function reapplyErasureLedger(
  pool: pg.Pool,
  path: string,
): Promise<ReapplyErasureLedgerResult> {
  const { entries, malformedLines } = readErasureLedger(path)
  const subjects = uniqueSubjects(entries)
  const totals: ReapplyErasureLedgerResult = {
    subjects: subjects.length,
    purgedEntities: 0,
    attachmentObjectsPurged: 0,
    unreadableRows: 0,
    attachmentObjectsFailed: 0,
    attachmentObjectsUnreachable: 0,
    malformedLines,
  }

  for (const entry of subjects) {
    try {
      const erased = await withTenant(pool, entry.siteId, (client) =>
        erasePatientSubject(client, entry.siteId, entry.subjectId, new Date()),
      )
      totals.purgedEntities += erased.purgedEntities
      totals.unreadableRows += erased.unreadableRows
      const attachmentIds = [...new Set([...entry.attachmentIds, ...erased.attachmentIds])]
      if (attachmentIds.length > 0) {
        const att = await purgeAttachmentObjectsForSite(pool, entry.siteId, attachmentIds)
        totals.attachmentObjectsPurged += att.purged
        totals.attachmentObjectsFailed += att.failed
        totals.attachmentObjectsUnreachable += att.unreachable
      }
    } catch (err) {
      totals.unreadableRows++
      log('error', 'erasure_ledger_reapply_subject_failed', {
        error: errorName(err),
        code: errorCode(err),
      })
    }
  }
  return totals
}

/**
 * Exit 0 only when every subject re-applied cleanly (operator contract). A line that could
 * not be read names a subject nobody re-applied — one a restore may have brought back — so it fails
 * the run too, after every readable line has been re-applied.
 */
export function reapplyErasureLedgerExitCode(result: ReapplyErasureLedgerResult): 0 | 1 {
  return result.unreadableRows > 0 ||
    result.attachmentObjectsFailed > 0 ||
    result.attachmentObjectsUnreachable > 0 ||
    result.malformedLines > 0
    ? 1
    : 0
}
