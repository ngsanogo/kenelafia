import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import { AlertTriangle, Baby, Search, UserPlus, UserRound, UserRoundX, X } from 'lucide-react'
import {
  Button,
  EmptyState,
  IconButton,
  Kbd,
  Table,
  TD_CLASS,
  TH_CLASS,
  TR_CLASS,
} from '@/ui/common/primitives'
import { S, fmt } from '@/i18n'
import type { AppRuntime } from '@/app/runtime'
import { sessionCan, type Session } from '@/auth/session'
import type { Patient } from '@kenelafia/domain/entities'
import { formatPatientName, genderLabel, patientAgeLine } from './patientLabels'
import { formatDisplayReadableId, parseReadableId } from '@kenelafia/domain/identity'
import { SEARCH_LIMIT } from '@/repo/patientIndex'
import { encounterListAccessForSession } from '@/repo/clinical'
import { lastVisitStarts } from '@/repo/patientSummary'
import { formatRecordedDate } from '@/ui/agenda/agendaFormat'
import { useLoadMore } from '@/ui/common/useLoadMore'
import { useLoadable } from '@/ui/common/useLoadable'
import { HelpButton } from '@/ui/help/HelpButton'

/** The button that opens a row's chart, so the arrow keys can walk from one row to the next. */
const ROW_OPEN = '[data-open-patient]'

/**
 * The patient register: search first, then one line per patient (entry point E1).
 *
 * A real table so the columns line up and a screen reader reads each cell with its header. The
 * whole line opens the chart under the mouse; the keyboard reaches one control per line, the
 * patient's name (Enter opens it, the arrows move between lines and back up to the search field).
 */
export function PatientList({
  rt,
  session,
  onOpen,
  onNew,
  onLabourWard,
}: {
  rt: AppRuntime
  /** Shows the last-visit column when the reader may read visits (`clinical:read`). */
  session?: Session
  onOpen: (id: string) => void
  /** Absent for a role that may not create a record: the button is then not offered. */
  onNew?: () => void
  onLabourWard?: () => void
}) {
  const [query, setQuery] = useState('')
  const searchRef = useRef<HTMLInputElement>(null)
  const bodyRef = useRef<HTMLTableSectionElement>(null)
  // Growing window: the list is capped at `SEARCH_LIMIT` and "Afficher plus" reveals the next
  // page. Fetch one more than the window so `hasMore` is known without a second query — cheap here
  // because the index is fully in memory (see below), so paging decrypts nothing extra.
  const { limit, loadMore, reset } = useLoadMore(SEARCH_LIMIT)
  // In-memory search: the patient index is already decrypted when this screen shows (App opens the
  // workspace only once the index is rebuilt). A synchronous, derived result, not `useState`
  // refreshed by an effect: two sources of truth for one list would double every keystroke's
  // layout+paint on the low-end machines §6 targets, and show the wrong page size on the first frame.
  const results = useMemo(() => rt.patientIndex.search(query, limit + 1), [rt, query, limit])

  // The search is what this screen is for: it holds the focus on arrival.
  useEffect(() => searchRef.current?.focus(), [])

  // "/" shortcut: focus search from anywhere on screen, unless already typing in a field (do not
  // steal user keystrokes).
  useEffect(() => {
    function onKey(e: globalThis.KeyboardEvent) {
      if (e.key !== '/' || e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey) return
      const el = document.activeElement as HTMLElement | null
      const tag = el?.tagName
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || el?.isContentEditable) return
      e.preventDefault()
      searchRef.current?.focus()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  // When the input has the shape of an IPP but the check character does not match, it is a typo:
  // warn without blocking name search.
  const parsedId = parseReadableId(query)
  const invalidReadableId = parsedId !== null && !parsedId.valid
  // The +1 probe: if the index returned more than the window, another page exists.
  const hasMore = results.length > limit
  const visible = hasMore ? results.slice(0, limit) : results

  const showLastVisit = session != null && sessionCan(session, 'clinical:read')
  const lastVisits = useLastVisits(rt, session, showLastVisit ? visible : [])

  function changeQuery(next: string) {
    setQuery(next)
    reset() // a new query starts at the top, not at the previous window depth
  }

  /** Moves the focus to the row `step` away from the one holding it; above the first is the search. */
  function moveFocus(from: HTMLElement, step: 1 | -1) {
    const buttons = [...(bodyRef.current?.querySelectorAll<HTMLElement>(ROW_OPEN) ?? [])]
    const next = buttons.indexOf(from) + step
    if (next < 0) searchRef.current?.focus()
    else buttons[next]?.focus()
  }

  function onRowKey(e: KeyboardEvent<HTMLButtonElement>) {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return
    e.preventDefault()
    moveFocus(e.currentTarget, e.key === 'ArrowDown' ? 1 : -1)
  }

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <h1 className="text-xl font-semibold text-ink">{S.patient.listTitle}</h1>
            <HelpButton topic="patients" />
          </div>
          <p className="mt-1 text-sm text-muted tabular-nums">
            {fmt(S.patient.listCount, { n: rt.patientIndex.size })}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {onLabourWard ? (
            <Button variant="quiet" onPress={onLabourWard}>
              <Baby size={16} aria-hidden />
              {S.delivery.wardButton}
            </Button>
          ) : null}
          {onNew ? (
            <Button variant="primary" onPress={onNew}>
              <UserPlus size={16} aria-hidden />
              {S.patient.new}
            </Button>
          ) : null}
        </div>
      </div>

      <div className="flex flex-col gap-2">
        <div className="relative">
          <Search
            size={16}
            className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-muted"
            aria-hidden
          />
          <input
            ref={searchRef}
            type="search"
            value={query}
            onChange={(e) => changeQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key !== 'ArrowDown') return
              const first = bodyRef.current?.querySelector<HTMLElement>(ROW_OPEN)
              if (!first) return
              e.preventDefault()
              first.focus()
            }}
            placeholder={S.patient.searchPlaceholder}
            aria-label={S.common.search}
            aria-keyshortcuts="/"
            // The browser's own clear cross is drawn in its accent blue; the one below is in ink.
            className="min-h-12 w-full rounded-t-md border-0 border-b border-edge bg-fill py-2 pr-12 pl-10 text-base text-ink transition-colors placeholder:text-muted hover:bg-fill-strong [&::-webkit-search-cancel-button]:appearance-none"
          />
          <span className="absolute top-1/2 right-1 -translate-y-1/2">
            {query ? (
              <IconButton
                label={S.common.clear}
                onPress={() => {
                  changeQuery('')
                  searchRef.current?.focus()
                }}
              >
                <X size={16} aria-hidden />
              </IconButton>
            ) : (
              // Only a hint for a keyboard: a phone has no "/" to press.
              <span className="pointer-events-none hidden px-2 sm:block" aria-hidden>
                <Kbd>/</Kbd>
              </span>
            )}
          </span>
        </div>
        {invalidReadableId ? (
          <p role="status" className="flex items-start gap-1 text-sm text-warn">
            <span className="flex h-5 shrink-0 items-center">
              <AlertTriangle size={16} aria-hidden />
            </span>
            {S.patient.invalidReadableId}
          </p>
        ) : null}
      </div>

      {results.length === 0 ? (
        query ? (
          <EmptyState
            icon={<Search size={24} aria-hidden />}
            title={S.patient.emptySearch}
            description={S.patient.emptySearchHint}
          />
        ) : (
          <EmptyState
            icon={<UserRound size={24} aria-hidden />}
            title={S.patient.empty}
            description={S.patient.emptyHint}
          />
        )
      ) : (
        <Table caption={S.patient.listTitle} captionHidden>
          <thead>
            <tr>
              <th scope="col" className={TH_CLASS}>
                {S.patient.colName}
              </th>
              <th scope="col" className={`${TH_CLASS} hidden sm:table-cell`}>
                {S.patient.colSexAge}
              </th>
              <th scope="col" className={`${TH_CLASS} hidden sm:table-cell`}>
                {S.patient.readableId}
              </th>
              {showLastVisit ? (
                <th scope="col" className={`${TH_CLASS} hidden md:table-cell`}>
                  {S.patient.colLastVisit}
                </th>
              ) : null}
              <th scope="col" className={`${TH_CLASS} hidden lg:table-cell`}>
                {S.patient.village}
              </th>
              <th scope="col" className={`${TH_CLASS} hidden md:table-cell`}>
                {S.patient.phone}
              </th>
            </tr>
          </thead>
          <tbody ref={bodyRef}>
            {visible.map((p) => {
              const readableId = formatDisplayReadableId(p.readableId, p.provisionalIdentity)
              const sexAge = `${genderLabel(p.gender)}, ${patientAgeLine(p)}`
              return (
                // One handler serves the mouse and the keyboard: a click on the name bubbles here, and
                // Enter on the focused name button fires that same click. The row adds no tab stop.
                <tr key={p.id} onClick={() => onOpen(p.id)} className={`cursor-pointer ${TR_CLASS}`}>
                  <td className={TD_CLASS}>
                    <button
                      type="button"
                      data-open-patient=""
                      onKeyDown={onRowKey}
                      className="rounded-sm text-left text-sm font-semibold break-words text-ink"
                    >
                      {formatPatientName(p)}
                    </button>
                    {p.provisionalIdentity ? (
                      <span className="ml-2 inline-flex items-center gap-1 text-sm text-warn">
                        <UserRoundX size={16} aria-hidden />
                        {S.patient.flagProvisionalIdentity}
                      </span>
                    ) : null}
                    {/* Below `sm` the other columns are hidden: the facts that tell two homonyms
                        apart stay under the name. */}
                    <span className="block text-sm text-muted sm:hidden">
                      {sexAge} · <span className="tabular-nums">{readableId}</span>
                    </span>
                  </td>
                  <td className={`${TD_CLASS} hidden text-muted sm:table-cell`}>{sexAge}</td>
                  <td className={`${TD_CLASS} hidden whitespace-nowrap tabular-nums sm:table-cell`}>
                    {readableId}
                  </td>
                  {showLastVisit ? (
                    <td className={`${TD_CLASS} hidden whitespace-nowrap tabular-nums md:table-cell`}>
                      <LastVisit lastVisits={lastVisits} patientId={p.id} />
                    </td>
                  ) : null}
                  <td className={`${TD_CLASS} hidden text-muted lg:table-cell`}>{p.village}</td>
                  <td className={`${TD_CLASS} hidden whitespace-nowrap tabular-nums md:table-cell`}>
                    {p.phone}
                  </td>
                </tr>
              )
            })}
          </tbody>
        </Table>
      )}

      {hasMore ? (
        <div className="flex justify-center">
          <Button variant="secondary" onPress={loadMore}>
            {S.common.loadMore}
          </Button>
        </div>
      ) : null}
    </div>
  )
}

/**
 * Last visit of each listed patient, read in one batch for the visible page. `null` while the read
 * is in flight or after it failed: the cell then stays blank rather than claiming "no visit".
 */
function useLastVisits(
  rt: AppRuntime,
  session: Session | undefined,
  patients: readonly Patient[],
): Map<string, string> | null {
  const idsKey = patients.map((p) => p.id).join(',')
  const mayReadSensitive = session ? encounterListAccessForSession(session).mayReadSensitive : false
  const load = useCallback(
    () =>
      idsKey
        ? lastVisitStarts(rt.db, rt.repos, idsKey.split(','), { mayReadSensitive })
        : Promise.resolve(new Map<string, string>()),
    [rt, idsKey, mayReadSensitive],
  )
  return useLoadable(load).data
}

function LastVisit({
  lastVisits,
  patientId,
}: {
  lastVisits: Map<string, string> | null
  patientId: string
}) {
  if (lastVisits == null) return null
  const start = lastVisits.get(patientId)
  return start ? (
    <>{formatRecordedDate(start)}</>
  ) : (
    <span className="text-muted">{S.patient.noVisit}</span>
  )
}
