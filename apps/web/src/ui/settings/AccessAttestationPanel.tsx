import { useEffect, useRef, useState, type FormEvent } from 'react'
import { AlertTriangle, Download, Search, ShieldAlert, ShieldCheck, UserX } from 'lucide-react'
import {
  ACCESS_AUDIT_QUERY_LIMITS,
  type FacilityAccessAuditQuery,
  type FacilityAccessAuditResponse,
} from '@kenelafia/api-contract'
import {
  FacilityHttpError,
  exportFacilityAccessAuditCsv,
  fetchFacilityAccessAudit,
} from '@/api/facility'
import { loadSyncToken } from '@/sync/config'
import type { SiteSingleton } from '@kenelafia/domain/identity'
import type { AppRuntime } from '@/app/runtime'
import type { Session } from '@/auth/session'
import { sessionCan } from '@/auth/session'
import { S, fmt } from '@/i18n'
import { JournalPerson, JournalRecord, useJournalNames } from './journalCells'
import {
  DateField,
  Alert,
  Button,
  Card,
  Field,
  NativeSelect,
  Table,
  TD_CLASS,
  TH_CLASS,
  TR_CLASS,
} from '@/ui/common/primitives'
import { formatRecordedDateTime } from '@/ui/agenda/agendaFormat'
import { downloadBlob } from '@/ui/common/download'
import { ListSkeleton } from '@/ui/common/ListSkeleton'
import { formatTypedNumber } from '@/ui/common/typedNumber'
import { runWithStepUp, useStepUp } from '@/ui/account/StepUpDialog'
import { accessActionLabel } from './auditLabels'

/** Actions a supervisor is most likely to ask for — free text still accepted via "other". */
const AUDIT_ACTION_CHOICES = [
  '',
  'view-record',
  'search',
  'export',
  'print',
  'break-glass',
  'login',
  'login-failed',
  'policy-change',
  'merge',
  'reidentify',
] as const

/** Entries asked for in one read; the older ones come on request. */
const PAGE_SIZE = 20

/**
 * Admin view of the central access journal. Filters by period / person / action / dossier; export
 * is CSV without encrypted reason. Every successful server read is itself journalled, so a search is
 * sent on request, never while a filter is being typed.
 */
export function AccessAttestationPanel({
  site,
  session,
  rt,
}: {
  site: SiteSingleton
  session: Session
  rt: AppRuntime
}) {
  const T = S.settings.accessAttestation
  const canAudit = sessionCan(session, 'admin:access')
  const hasServer = Boolean(loadSyncToken(site.siteId))
  const askStepUp = useStepUp()
  const [data, setData] = useState<FacilityAccessAuditResponse | null>(null)
  const [failed, setFailed] = useState(false)
  const [older, setOlder] = useState<'idle' | 'loading' | 'failed'>('idle')
  /** The search `data` answers: an older page that comes back after a new search is dropped. */
  const current = useRef<FacilityAccessAuditQuery | null>(null)
  const [action, setAction] = useState('')
  const [userId, setUserId] = useState('')
  const [targetId, setTargetId] = useState('')
  const [from, setFrom] = useState('')
  const [to, setTo] = useState('')
  const [exporting, setExporting] = useState(false)
  const [exportNote, setExportNote] = useState<string | null>(null)
  /** The search on screen, which is also what an export holds. */
  const [query, setQuery] = useState<FacilityAccessAuditQuery>({ limit: PAGE_SIZE })

  const { staff, personName, patientNameOf, namesFailed } = useJournalNames(rt, session, canAudit)

  useEffect(() => {
    if (!canAudit || !hasServer) return
    setFailed(false)
    setData(null)
    setOlder('idle')
    setExportNote(null)
    current.current = query
    let cancelled = false
    fetchFacilityAccessAudit(site.siteId, query)
      .then((r) => {
        if (!cancelled) setData(r)
      })
      .catch(() => {
        if (!cancelled) setFailed(true)
      })
    return () => {
      cancelled = true
    }
  }, [canAudit, hasServer, site.siteId, query])

  if (!canAudit) return null

  function onSearch(e: FormEvent) {
    e.preventDefault()
    setQuery({
      action: action.trim() || undefined,
      userId: userId.trim() || undefined,
      targetId: targetId.trim() || undefined,
      // Both ends are days of this workstation, like the times in the list. A date alone would be
      // read as midnight UTC.
      from: from ? new Date(`${from}T00:00:00.000`).toISOString() : undefined,
      to: to ? new Date(`${to}T23:59:59.999`).toISOString() : undefined,
      limit: PAGE_SIZE,
    })
  }

  async function onOlder() {
    const last = data?.recent.at(-1)
    if (!data || !last) return
    setOlder('loading')
    try {
      const page = await fetchFacilityAccessAudit(site.siteId, { ...query, beforeId: last.id })
      if (current.current !== query) return
      setData({ ...page, recent: [...data.recent, ...page.recent] })
      setOlder('idle')
    } catch {
      if (current.current === query) setOlder('failed')
    }
  }

  async function onExport() {
    setExporting(true)
    setExportNote(null)
    try {
      const { file, capped } = await runWithStepUp(
        askStepUp,
        () => {
          const username = session.user.username?.trim()
          if (!username) throw new FacilityHttpError(401, 'auth.step_up_required')
          return { siteId: site.siteId, username }
        },
        () => exportFacilityAccessAuditCsv(site.siteId, query),
      )
      downloadBlob(file, 'access-audit.csv')
      if (capped) {
        setExportNote(
          fmt(T.exportCapped, { n: formatTypedNumber(ACCESS_AUDIT_QUERY_LIMITS.exportMax, true) }),
        )
      }
    } catch (err) {
      // The journal on screen was read and stays. A password prompt that was closed is no failure.
      const closed = err instanceof FacilityHttpError && err.code === 'auth.step_up_required'
      if (!closed) setExportNote(T.exportFailed)
    } finally {
      setExporting(false)
    }
  }

  return (
    <Card title={T.title} description={T.intro}>
      <div className="flex flex-col gap-4">
        {!hasServer ? (
          <p className="text-sm text-muted">{T.serverRequired}</p>
        ) : (
          <form onSubmit={onSearch} className="flex flex-col gap-4">
            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
              <DateField label={T.filterFrom} value={from} onChange={setFrom} />
              <DateField label={T.filterTo} value={to} onChange={setTo} />
              <NativeSelect
                label={T.filterUser}
                value={userId}
                onChange={(e) => setUserId(e.target.value)}
              >
                <option value="">{T.filterUserAny}</option>
                {staff.map((u) => (
                  <option key={u.id} value={u.id}>
                    {u.name}
                    {u.username ? ` (${u.username})` : ''}
                  </option>
                ))}
              </NativeSelect>
              <NativeSelect
                label={T.filterAction}
                value={action}
                onChange={(e) => setAction(e.target.value)}
              >
                {AUDIT_ACTION_CHOICES.map((code) => (
                  <option key={code || 'any'} value={code}>
                    {code
                      ? ((S.settings.auditActions as Record<string, string>)[code] ?? code)
                      : T.filterActionAny}
                  </option>
                ))}
              </NativeSelect>
              <Field
                label={T.filterTarget}
                value={targetId}
                onChange={setTargetId}
                placeholder={T.filterTargetPlaceholder}
                autoComplete="off"
              />
            </div>
            <div className="flex flex-wrap gap-2">
              <Button type="submit">
                <Search size={16} aria-hidden /> {S.common.search}
              </Button>
              <Button variant="quiet" onPress={() => void onExport()} isDisabled={exporting || failed}>
                <Download size={16} aria-hidden /> {T.exportCsv}
              </Button>
            </div>
            {exportNote ? (
              <p role="alert" className="text-sm text-alert">
                {exportNote}
              </p>
            ) : null}
          </form>
        )}

        {hasServer && failed ? (
          <p className="flex items-start gap-1 text-sm text-alert">
            <span className="flex h-5 shrink-0 items-center">
              <AlertTriangle size={16} aria-hidden />
            </span>
            {T.loadFailed}
          </p>
        ) : hasServer && !data ? (
          <ListSkeleton rows={2} />
        ) : data ? (
          <>
            {data.counts.mismatch > 0 ? (
              <Alert tone="error" role="status" icon={<ShieldAlert size={16} aria-hidden />}>
                {fmt(T.mismatchWarn, { n: data.counts.mismatch })}
              </Alert>
            ) : (
              <p className="flex items-center gap-2 text-sm text-ink">
                <ShieldCheck size={16} className="shrink-0" aria-hidden /> {T.allAttested}
              </p>
            )}
            <dl className="grid grid-cols-3 gap-4 text-sm">
              <div>
                <dt className="text-muted">{T.attested}</dt>
                <dd className="mt-1 text-lg font-semibold text-ink tabular-nums">
                  {data.counts.attested}
                </dd>
              </div>
              <div>
                <dt className="text-muted">{T.unbound}</dt>
                <dd className="mt-1 text-lg font-semibold text-ink tabular-nums">
                  {data.counts.unbound}
                </dd>
              </div>
              <div>
                <dt className="text-muted">{T.mismatch}</dt>
                <dd
                  className={`mt-1 text-lg font-semibold tabular-nums ${data.counts.mismatch > 0 ? 'text-alert' : 'text-ink'}`}
                >
                  {data.counts.mismatch}
                </dd>
              </div>
            </dl>
            {namesFailed ? (
              <p role="status" className="text-sm text-muted">
                {T.namesFailed}
              </p>
            ) : null}
            <Table caption={T.title} captionHidden>
              <thead>
                <tr>
                  <th scope="col" className={TH_CLASS}>
                    {S.common.date}
                  </th>
                  <th scope="col" className={TH_CLASS}>
                    {T.filterUser}
                  </th>
                  <th scope="col" className={TH_CLASS}>
                    {T.filterAction}
                  </th>
                  <th scope="col" className={TH_CLASS}>
                    {T.filterTarget}
                  </th>
                  <th scope="col" className={TH_CLASS}>
                    {S.common.status}
                  </th>
                </tr>
              </thead>
              <tbody>
                {data.recent.map((e) => (
                  <tr key={e.id} className={TR_CLASS}>
                    <td className={`${TD_CLASS} whitespace-nowrap text-muted tabular-nums`}>
                      {formatRecordedDateTime(e.at)}
                    </td>
                    <td className={`${TD_CLASS} break-words text-ink`}>
                      <JournalPerson entry={e} nameOf={personName} />
                    </td>
                    <td className={`${TD_CLASS} break-words text-ink`}>
                      {accessActionLabel(e)}
                      {e.emergency ? (
                        <span className="text-alert"> · {S.settings.auditEmergency}</span>
                      ) : null}
                    </td>
                    <td className={`${TD_CLASS} break-words`}>
                      <JournalRecord
                        entry={e}
                        patientName={e.targetId ? patientNameOf?.(e.targetId) : undefined}
                      />
                    </td>
                    <td className={TD_CLASS}>
                      {e.attested === 'mismatch' ? (
                        <span className="inline-flex items-center gap-1 font-medium text-alert">
                          <ShieldAlert size={16} className="shrink-0" aria-hidden />
                          {T.rowMismatch}
                        </span>
                      ) : e.attested === 'unbound' ? (
                        <span className="inline-flex items-center gap-1 text-muted">
                          <UserX size={16} className="shrink-0" aria-hidden />
                          {T.rowUnbound}
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1 text-ink">
                          <ShieldCheck size={16} className="shrink-0" aria-hidden />
                          {T.rowAttested}
                        </span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </Table>
            {data.hasMore ? (
              <div className="flex flex-col items-center gap-2">
                {older === 'failed' ? (
                  <p role="alert" className="text-sm text-alert">
                    {T.olderFailed}
                  </p>
                ) : null}
                <Button onPress={() => void onOlder()} isDisabled={older === 'loading'}>
                  {S.common.loadMore}
                </Button>
              </div>
            ) : null}
          </>
        ) : null}
      </div>
    </Card>
  )
}
