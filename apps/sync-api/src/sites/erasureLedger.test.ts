/**
 * Pure-oracle tests for the Art. 17 erasure ledger. Filesystem append + parse are
 * exercised against a temp path; re-apply orchestration against a live pool lives in
 * sync.erasure.test.ts so this file never needs Postgres.
 */
import { describe, expect, it, afterEach } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  appendErasureLedgerEntry,
  parseErasureLedgerLine,
  readErasureLedger,
  reapplyErasureLedgerExitCode,
  serializeErasureLedgerEntry,
  uniqueSubjects,
  type ErasureLedgerEntry,
  type ReapplyErasureLedgerResult,
} from './erasureLedger.js'

const dirs: string[] = []
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
})

function tempLedger(): string {
  const dir = mkdtempSync(join(tmpdir(), 'erasure-ledger-'))
  dirs.push(dir)
  return join(dir, 'ledger.jsonl')
}

const sample = (over: Partial<ErasureLedgerEntry> = {}): ErasureLedgerEntry => ({
  v: 1,
  siteId: 'site-a',
  subjectId: '00000000-0000-4000-8000-000000000001',
  erasedAt: '2026-08-06T12:00:00.000Z',
  attachmentIds: ['att-1'],
  ...over,
})

describe('erasure ledger JSONL', () => {
  it('round-trips a well-formed entry', () => {
    const entry = sample()
    expect(parseErasureLedgerLine(serializeErasureLedgerEntry(entry))).toEqual(entry)
  })

  it('rejects malformed lines without throwing', () => {
    expect(parseErasureLedgerLine('')).toBeNull()
    expect(parseErasureLedgerLine('not-json')).toBeNull()
    expect(parseErasureLedgerLine('{"v":2,"siteId":"s","subjectId":"p","erasedAt":"t"}')).toBeNull()
    expect(parseErasureLedgerLine('{"v":1,"siteId":1,"subjectId":"p","erasedAt":"t"}')).toBeNull()
  })

  it('appends without tearing concurrent lines', () => {
    const path = tempLedger()
    appendErasureLedgerEntry(sample({ subjectId: 'p1' }), path)
    appendErasureLedgerEntry(sample({ subjectId: 'p2', attachmentIds: [] }), path)
    const { entries, malformedLines } = readErasureLedger(path)
    expect(malformedLines).toBe(0)
    expect(entries.map((e) => e.subjectId)).toEqual(['p1', 'p2'])
    expect(readFileSync(path, 'utf8').endsWith('\n')).toBe(true)
  })

  it('skips malformed lines when reading', () => {
    const path = tempLedger()
    writeFileSync(
      path,
      `${serializeErasureLedgerEntry(sample())}BOGUS\n${serializeErasureLedgerEntry(sample({ subjectId: 'p2' }))}`,
    )
    const { entries, malformedLines } = readErasureLedger(path)
    expect(malformedLines).toBe(1)
    expect(entries).toHaveLength(2)
  })

  it('uniqueSubjects keeps the latest entry per site+subject', () => {
    const a1 = sample({ erasedAt: '2026-01-01T00:00:00.000Z', attachmentIds: ['old'] })
    const a2 = sample({ erasedAt: '2026-06-01T00:00:00.000Z', attachmentIds: ['new'] })
    const b = sample({ siteId: 'site-b', subjectId: a1.subjectId })
    expect(uniqueSubjects([a1, b, a2])).toEqual([a2, b])
  })
})

describe('reapplyErasureLedgerExitCode', () => {
  const clean: ReapplyErasureLedgerResult = {
    subjects: 1,
    purgedEntities: 2,
    attachmentObjectsPurged: 1,
    unreadableRows: 0,
    attachmentObjectsFailed: 0,
    attachmentObjectsUnreachable: 0,
    malformedLines: 0,
  }

  it('is 0 only when every subject re-applied cleanly', () => {
    expect(reapplyErasureLedgerExitCode(clean)).toBe(0)
  })

  it('is 1 when any unreadable / failed / unreachable counter is non-zero (sabotage oracle)', () => {
    expect(reapplyErasureLedgerExitCode({ ...clean, unreadableRows: 1 })).toBe(1)
    expect(reapplyErasureLedgerExitCode({ ...clean, attachmentObjectsFailed: 1 })).toBe(1)
    expect(reapplyErasureLedgerExitCode({ ...clean, attachmentObjectsUnreachable: 1 })).toBe(1)
  })

  it('is 1 when a line of the ledger could not be read: its subject was not re-applied', () => {
    expect(reapplyErasureLedgerExitCode({ ...clean, malformedLines: 1 })).toBe(1)
  })
})
