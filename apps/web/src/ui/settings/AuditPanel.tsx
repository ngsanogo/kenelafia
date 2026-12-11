import { useCallback, useState, type FormEvent } from 'react'
import { AlertTriangle, Download, Search, ShieldAlert } from 'lucide-react'
import { Button, Card, Field, SegmentedControl, Table, TD_CLASS, TR_CLASS } from '@/ui/common/primitives'
import { formatRecordedDateTime } from '@/ui/agenda/agendaFormat'
import { S, fmt } from '@/i18n'
import type { AppRuntime } from '@/app/runtime'
import {
  accessLogToCsv,
  logAccessBestEffort,
  queryAccessLog,
  type AccessLogFilter,
} from '@/repo/accessLog'
import { journalPatientNames } from '@/repo/accessLogPatients'
import { downloadTextFile } from '@/ui/common/download'
import { userFacingError } from '@/ui/common/errorMessage'
import { ListSkeleton } from '@/ui/common/ListSkeleton'
import { useLoadable } from '@/ui/common/useLoadable'
import { accessActionLabel } from './auditLabels'
import type { Session } from '@/auth/session'
import { sessionActor, sessionCan } from '@/auth/session'

/**
 * Local access log (§7.2) — visible to supervisors (`access-log:read`). Searched by dossier or by
 * person, on request rather than at each keystroke: a search reads the whole journal. The CSV export
 * holds every match, including those the list does not show.
 */
export function AuditPanel({
  rt,
  refreshKey,
  session,
}: {
  rt: AppRuntime
  refreshKey?: number
  session: Session
}) {
  // Names come from the patient records, so only a reader who may read them searches by name.
  const namesPatients = sessionCan(session, 'patient:read')
  const [filter, setFilter] = useState<AccessLogFilter>('all')
  const [patientDraft, setPatientDraft] = useState('')
  const [userDraft, setUserDraft] = useState('')
  const [search, setSearch] = useState({ patientQuery: '', userQuery: '' })
  const [exporting, setExporting] = useState(false)
  const [exportError, setExportError] = useState<string | null>(null)
  const runSearch = useCallback(
    async (limit?: number) => {
      const patientNameOf = namesPatients
        ? await journalPatientNames(rt.db, rt.repos, rt.patientIndex)
        : undefined
      return queryAccessLog(rt.db, { filter, ...search, limit, patientNameOf }, rt.keyProvider)
    },
    [rt, filter, search, namesPatients],
  )
  /**
   * A failed read must never render as `S.settings.auditEmpty`: on this screen "no access" and "the
   * read failed" are not interchangeable, since a supervisor investigating a suspicion would read a
   * failure as proof nobody opened the record. The shared hook also guards against a stale read
   * settling after a `refreshKey` bump and repainting the log as it was before.
   */
  const load = useCallback(() => runSearch(), [runSearch])
  const { data, loadError } = useLoadable(load, {
    signals: [refreshKey],
    fallbackMessage: S.settings.auditLoadError,
  })
  const searching = search.patientQuery !== '' || search.userQuery !== ''

  function onSearch(e: FormEvent) {
    e.preventDefault()
    setSearch({ patientQuery: patientDraft.trim(), userQuery: userDraft.trim() })
  }

  async function onExport() {
    setExporting(true)
    setExportError(null)
    try {
      const { rows } = await runSearch(Infinity)
      // The export itself takes data out: recorded before the file is handed over.
      await logAccessBestEffort(
        rt.db,
        {
          actor: sessionActor(session),
          action: 'export',
          targetType: 'AccessLog',
          targetLabel: `local:${rows.length}`,
        },
        rt.keyProvider,
      )
      const stamp = new Date().toISOString().slice(0, 10)
      downloadTextFile(accessLogToCsv(rows), `journal-acces-${stamp}.csv`, 'text/csv;charset=utf-8')
    } catch (err) {
      setExportError(userFacingError(err, S.settings.auditLoadError))
    } finally {
      setExporting(false)
    }
  }

  return (
    <Card title={S.settings.audit} description={S.settings.auditHint}>
      <div className="flex flex-col gap-4">
        <SegmentedControl
          aria-label={S.settings.audit}
          options={[
            { id: 'all', label: S.settings.auditFilterAll },
            { id: 'access', label: S.settings.auditFilterAccess },
            { id: 'policy', label: S.settings.auditFilterPolicy },
            { id: 'emergency', label: S.settings.auditFilterEmergency },
          ]}
          selected={filter}
          onSelect={setFilter}
        />
        <form onSubmit={onSearch} className="flex flex-col gap-4">
          <div className="grid gap-4 sm:grid-cols-2">
            <Field
              label={namesPatients ? S.settings.auditQueryPatient : S.settings.auditQueryPatientId}
              value={patientDraft}
              onChange={setPatientDraft}
              placeholder={
                namesPatients
                  ? S.settings.auditQueryPatientPlaceholder
                  : S.settings.auditQueryPatientIdPlaceholder
              }
              autoComplete="off"
            />
            <Field
              label={S.settings.auditQueryUser}
              value={userDraft}
              onChange={setUserDraft}
              placeholder={S.settings.auditQueryUserPlaceholder}
              autoComplete="off"
            />
          </div>
          <div className="flex flex-wrap gap-2">
            <Button type="submit">
              <Search size={16} aria-hidden /> {S.common.search}
            </Button>
            <Button
              variant="quiet"
              onPress={() => void onExport()}
              isDisabled={exporting || !data || data.rows.length === 0}
            >
              <Download size={16} aria-hidden /> {S.settings.auditExportCsv}
            </Button>
          </div>
        </form>
        {loadError || exportError ? (
          <p role="alert" className="flex items-start gap-1 text-sm text-alert">
            <span className="flex h-5 shrink-0 items-center">
              <AlertTriangle size={16} aria-hidden />
            </span>
            {loadError ?? exportError}
          </p>
        ) : null}
        {loadError ? null : data === null ? (
          <ListSkeleton rows={3} />
        ) : data.rows.length === 0 ? (
          <p className="text-sm text-muted">
            {searching || filter !== 'all' ? S.settings.auditNoMatch : S.settings.auditEmpty}
          </p>
        ) : (
          <>
            {data.more ? (
              <p className="text-sm text-muted">{fmt(S.settings.auditMore, { n: data.rows.length })}</p>
            ) : null}
            <Table caption={S.settings.audit} captionHidden>
              <tbody>
                {data.rows.map((r) => (
                  <tr key={r.id} className={TR_CLASS}>
                    <td className={`${TD_CLASS} whitespace-nowrap text-muted tabular-nums`}>
                      {formatRecordedDateTime(r.at)}
                    </td>
                    <td className={TD_CLASS}>
                      <p className="flex flex-wrap items-center gap-x-1 font-medium text-ink">
                        {r.emergency ? (
                          <ShieldAlert size={16} className="shrink-0 text-alert" aria-hidden />
                        ) : null}
                        {accessActionLabel(r)}
                        {r.emergency ? (
                          <span className="text-alert"> · {S.settings.auditEmergency}</span>
                        ) : null}
                      </p>
                      {r.patientName || r.targetLabel || r.targetId ? (
                        <p className="break-words text-muted">
                          {r.patientName ?? r.targetLabel ?? r.targetId}
                          {r.targetType === 'UserPolicy' ? ` (${S.settings.policyEdit})` : ''}
                        </p>
                      ) : null}
                      {r.reason ? <p className="break-words text-muted">{r.reason}</p> : null}
                    </td>
                    <td className={`${TD_CLASS} text-right break-words text-ink`}>
                      {r.userName ?? r.userId}
                    </td>
                  </tr>
                ))}
              </tbody>
            </Table>
          </>
        )}
      </div>
    </Card>
  )
}
