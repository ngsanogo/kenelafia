import type { KenelafiaDB } from '@/repo/db/schema'
import type { Patient } from '@kenelafia/domain/entities'
import { SealedRecordLockedError } from '@kenelafia/domain/errors'
import { openRecord } from '@/core/keyvault'
import { nationalPhone, normalizeName, phoneticKeyFr, phoneticTokens } from '@/core/phonetics'
import { scoreMatch, type MatchInput, type MatchScore } from '@kenelafia/domain/patientMatch'
import { answersQuery, nearnessTo, readPatientQuery } from '@kenelafia/domain/patientSearch'
import type { KeyProvider } from './keyProvider'

/**
 * In-memory patient index: search and fuzzy dedup need names in clear, but records are encrypted at
 * rest with no cleartext database index. Rebuilt at unlock (decryption under the session DEK),
 * maintained by writes, purged at logout so no cleartext outlives the session. A linear scan over
 * active records stays fast enough at the supported scale (~10k records/workstation); an inverted
 * index is the upgrade path if that changes. Merge resolution (`mergedAliasIds`, `resolveMerged`)
 * does not need this index and stays in `patients.ts`.
 */

export interface DuplicateQuery {
  family: string
  given: string[]
  birthDate?: string
  phone?: string
  excludeId?: string // excludes the record being edited from its own detection
}

export interface DuplicateCandidate {
  patient: Patient
  match: MatchScore
}

/** What a search box shows. */
export interface PatientSearch {
  /** Most recently updated first. */
  patients: Patient[]
  /**
   * No record has every word typed: these are the nearest ones. A screen that shows them says so,
   * or a near name reads as the person asked for.
   */
  closest: boolean
  /** Others answer as well, past the limit. */
  more: boolean
}

const NOBODY: PatientSearch = { patients: [], closest: false, more: false }

const SEARCH_LIMIT = 50

export { SEARCH_LIMIT }

function birthYearOf(birthDate?: string): number | undefined {
  if (!birthDate) return undefined
  const y = Number.parseInt(birthDate.slice(0, 4), 10)
  return Number.isFinite(y) ? y : undefined
}

/** Sort by update recency (most recent first), deterministic. */
function byRecent(a: Patient, b: Patient): number {
  return a.updatedAt < b.updatedAt ? 1 : a.updatedAt > b.updatedAt ? -1 : 0
}

export class PatientIndex {
  /** Active records (del === 0), decrypted — the only live cleartext copy outside point reads. */
  private readonly active = new Map<string, Patient>()

  /**
   * Open between `replaceAll` (unlock) and `clear` (logout). While closed, `apply` is a no-op: a
   * patient write that resolves after logout must not re-insert cleartext into a purged index.
   */
  private open = false

  /**
   * Hooked here rather than at each caller, so no call site can forget to audit a search. The query
   * itself is never passed: a search string is patient data (often a full name).
   */
  private onSearch: (() => void) | null = null

  /** Wire the audit sink (runtime bootstrap). Absent in tests and benches: searching still works. */
  setSearchAuditSink(sink: (() => void) | null): void {
    this.onSearch = sink
  }

  /** Count of indexed active records (diagnostic / test). */
  get size(): number {
    return this.active.size
  }

  /** All active (del=0) decrypted records, including deceased. For whole-set reads (e.g. children). */
  all(): Patient[] {
    return [...this.active.values()]
  }

  /** True between unlock (`replaceAll`) and purge (`clear`). Diagnostic / test. */
  get isOpen(): boolean {
    return this.open
  }

  /**
   * Ids of active deceased patients, read from the in-memory index so a status check never has to
   * hydrate every record. For appointment reminders use {@link remindersExcludedIds}, which also
   * drops administratively inactive patients.
   */
  deceasedIds(): Set<string> {
    const out = new Set<string>()
    for (const p of this.active.values()) if (p.deceasedBoolean) out.add(p.id)
    return out
  }

  /**
   * Ids excluded from appointment reminders: deceased or administratively inactive patients — a
   * reminder should never chase someone who has died or left the facility. Billing is deliberately
   * not gated this way; see `worklist.outstandingInvoices`.
   */
  remindersExcludedIds(): Set<string> {
    const out = new Set<string>()
    for (const p of this.active.values()) {
      if (p.deceasedBoolean || p.active === false) out.add(p.id)
    }
    return out
  }

  /** Replaces all content and opens the index (rebuild at login). Indexes active records only. */
  replaceAll(patients: readonly Patient[]): void {
    this.active.clear()
    for (const p of patients) if (p.del === 0) this.active.set(p.id, p)
    this.open = true
  }

  /**
   * Integrates a write result. A tombstone (`del === 1`) removes the record; otherwise insert/update.
   * Call after the mutation commits — the repository returns cleartext with `enc` already stripped.
   */
  apply(patient: Patient): void {
    if (!this.open) return
    if (patient.del === 0) this.active.set(patient.id, patient)
    else this.active.delete(patient.id)
  }

  /** Purges and closes the index (logout / unmount): no patient cleartext survives the session. */
  clear(): void {
    this.active.clear()
    this.open = false
  }

  /**
   * Most recently updated records for the home list. Deceased and administratively inactive patients
   * are excluded here but not from `search`, so their record stays reachable by an explicit query and
   * remains a dedup candidate. Tests `active === false`, never `!active`: an absent value is active
   * by default (FHIR).
   */
  listRecent(limit = SEARCH_LIMIT): Patient[] {
    return [...this.active.values()]
      .filter((p) => !p.deceasedBoolean && p.active !== false)
      .sort(byRecent)
      .slice(0, limit)
  }

  /**
   * Search of active records, accents and case aside. Every word typed must be found: in a name, as a
   * phone number (5+ digits), as a year or date of birth, as the beginning of a record number. An
   * issued identifier (NINA, CNI, insurance…) is matched whole. When nobody has them all, the records
   * that have the most of them, close spellings included, and `closest` is set.
   *
   * An empty query returns the recent records.
   */
  search(query: string, limit = SEARCH_LIMIT): PatientSearch {
    if (!query.trim()) return this.page(this.listRecent(limit + 1), limit, false)
    // After the empty-query short-circuit: an empty box is not a search.
    this.onSearch?.()
    const asked = readPatientQuery(query)
    if (!asked) return NOBODY

    const records = [...this.active.values()]
    const answers = records.filter((p) => answersQuery(p, asked))
    if (answers.length > 0) return this.page(answers.sort(byRecent), limit, false)

    const nearness = nearnessTo(asked)
    const near = records.map((patient) => ({ patient, ...nearness(patient) }))
    const best = near.reduce((most, n) => Math.max(most, n.found), 0)
    if (best === 0) return NOBODY
    const closest = near
      .filter((n) => n.found === best)
      .sort((a, b) => b.asTyped - a.asTyped || byRecent(a.patient, b.patient))
      .map((n) => n.patient)
    return this.page(closest, limit, true)
  }

  private page(sorted: Patient[], limit: number, closest: boolean): PatientSearch {
    return { patients: sorted.slice(0, limit), closest, more: sorted.length > limit }
  }

  /**
   * Proposes active records resembling the candidate, sorted by descending score. The pool is built
   * by affinity (same phonetic family key, a shared phonetic token, or same phone) then scored.
   */
  findDuplicates(q: DuplicateQuery): DuplicateCandidate[] {
    const phonetic = phoneticKeyFr(q.family)
    const tokens = new Set(phoneticTokens(q.family))
    const phoneDigits = q.phone ? nationalPhone(q.phone) : ''

    const input: MatchInput = {
      familyNormalized: normalizeName(q.family),
      givenNormalized: normalizeName(q.given.join(' ')),
      birthYear: birthYearOf(q.birthDate),
      phoneDigits: phoneDigits || undefined,
    }

    const out: DuplicateCandidate[] = []
    for (const p of this.active.values()) {
      if (p.id === q.excludeId) continue
      const inPool =
        (phonetic !== '' && p.familyPhonetic === phonetic) ||
        (tokens.size > 0 && (p.phoneticTokens ?? []).some((t) => tokens.has(t))) ||
        (phoneDigits !== '' && p.phoneDigits === phoneDigits)
      if (!inPool) continue
      const match = scoreMatch(input, {
        familyNormalized: p.familyNormalized,
        givenNormalized: p.givenNormalized,
        birthYear: p.birthYear,
        phoneDigits: p.phoneDigits,
      })
      if (match.level) out.push({ patient: p, match })
    }
    out.sort((a, b) => b.match.score - a.match.score)
    return out
  }
}

/**
 * Decrypts a record read raw from the database: no `enc` → returned as-is; `enc` present → opened
 * under the session DEK (AAD `${kind}:${id}` guards against a swapped row) and merged over residual
 * cleartext, `enc` stripped. No DEK on a sealed row → `SealedRecordLockedError`, never partial
 * cleartext. Mirror of `Repository.hydrate`.
 */
async function hydratePatient(row: Patient, keyProvider: KeyProvider): Promise<Patient> {
  if (row.enc == null) return row
  const dek = keyProvider.getDek()
  if (!dek) throw new SealedRecordLockedError('Patient', row.id)
  const fields = await openRecord<Partial<Patient>>(dek, 'Patient', row.id, row.enc)
  const { enc: _enc, ...clear } = row
  return { ...clear, ...fields }
}

/** Result of index (re)build: decrypted active records + ids of unreadable rows. */
export interface ActivePatientsLoad {
  patients: Patient[]
  /**
   * Ids (non-PHI UUIDs) of active records that could not be decrypted (corrupt `enc` envelope, or
   * missing DEK) and were skipped. Invisible in search until repaired, so the caller must signal it.
   */
  unreadableIds: string[]
}

/**
 * Loads decrypted active records under the session DEK, called at unlock. Decryption runs outside
 * the Dexie transaction (crypto is async) — never inside `rw`. An unreadable row is skipped and
 * reported via `unreadableIds` rather than failing the whole load.
 */
export async function loadActivePatients(
  db: KenelafiaDB,
  keyProvider: KeyProvider,
): Promise<ActivePatientsLoad> {
  const rows = await db.patients.where('del').equals(0).toArray()
  const patients: Patient[] = []
  const unreadableIds: string[] = []
  const concurrency = 8
  let index = 0

  async function worker(): Promise<void> {
    while (index < rows.length) {
      const i = index++
      const row = rows[i]
      try {
        patients.push(await hydratePatient(row, keyProvider))
      } catch {
        unreadableIds.push(row.id)
      }
    }
  }

  await Promise.all(Array.from({ length: Math.min(concurrency, rows.length || 1) }, () => worker()))
  return { patients, unreadableIds }
}

/**
 * Builds a fresh index from the database (utility — tests, tools). In session, prefer
 * `loadActivePatients` + `replaceAll` (the runtime index is a stable reference held by UI).
 *
 * Key provider is mandatory: without it every sealed record goes to `unreadableIds` and the index
 * is silently empty. To test a locked vault, pass a `SessionKeyProvider` without a DEK.
 */
export async function buildPatientIndex(
  db: KenelafiaDB,
  keyProvider: KeyProvider,
): Promise<PatientIndex> {
  const index = new PatientIndex()
  index.replaceAll((await loadActivePatients(db, keyProvider)).patients)
  return index
}
