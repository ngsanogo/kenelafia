import { useCallback, useEffect, useState } from 'react'
import { AlertTriangle, CircleCheck, Info } from 'lucide-react'
import type {
  StaffSubjectRequestKind,
  SubjectRequest,
  SubjectRequestFulfilment,
  SubjectRequestKind,
  SubjectRequestStatus,
} from '@kenelafia/api-contract'
import { Alert, Badge, Button, Card, Field, NativeSelect, type BadgeTone } from '@/ui/common/primitives'
import { fmt, S } from '@/i18n'
import type { AppRuntime } from '@/app/runtime'
import type { Session } from '@/auth/session'
import { sessionCan } from '@/auth/session'
import { loadSyncToken } from '@/sync/config'
import { formatRecordedDate } from '@/ui/agenda/agendaFormat'
import {
  FacilityHttpError,
  fulfillSubjectRequest,
  listSubjectRequests,
  openSubjectRequest,
  refuseSubjectRequest,
} from '@/api/facility'
import { useConfirm } from '../common/ConfirmDialog'
import { resolveMerged } from '@/repo/patients'
import { runWithStepUp, useStepUp } from '../account/StepUpDialog'
import { useLoadable } from '../common/useLoadable'
import { findRecordByNumber, type RecordMatch } from './subjectRecordLookup'
import { MorePatientsNote, PatientSearchNote } from '@/ui/patient/PatientSearchNote'
import { formatPatientName } from '../patient/patientLabels'

const KIND_LABEL: Record<SubjectRequestKind, () => string> = {
  access: () => S.security.kindAccess,
  erasure: () => S.security.kindErasure,
  account_deletion: () => S.security.kindAccount,
}

const STATUS_LABEL: Record<SubjectRequestStatus, () => string> = {
  received: () => S.security.statusReceived,
  fulfilled: () => S.security.statusFulfilled,
  refused: () => S.security.statusRefused,
}

const STATUS_TONE: Record<SubjectRequestStatus, BadgeTone> = {
  received: 'warn',
  fulfilled: 'success',
  refused: 'default',
}

/** A list that could not be read says so; it never renders as "no requests". */
const describeLoadError = (): string => S.security.requestLoadError

/** The sentence a problem code becomes in this panel. Never the code itself. */
function messageFor(err: unknown): string {
  if (!(err instanceof FacilityHttpError)) return S.security.requestError
  switch (err.code) {
    case 'subject.not_found':
      return S.security.requestRecordGone
    case 'subject.request_not_found':
      return S.security.requestNotFound
    case 'subject.request_not_open':
      return S.security.requestNotOpen
    case 'subject.account_deletion_patient_only':
      return S.security.requestAccountPatientOnly
    case 'auth.role_required':
    case 'auth.forbidden':
      return S.security.requestForbidden
    default:
      return S.security.requestError
  }
}

/** The requests, and the name this workstation knows for each record (empty when it knows none). */
interface RequestList {
  requests: SubjectRequest[]
  names: Record<string, string>
}

function recordLabel(request: SubjectRequest, names: Record<string, string>): string | null {
  if (request.kind === 'account_deletion') return null
  const name = request.patientId ? names[request.patientId] : undefined
  if (request.recordNumber && name) {
    return fmt(S.security.requestRecordMatch, { number: request.recordNumber, name })
  }
  if (request.recordNumber) return fmt(S.security.requestRecordLine, { number: request.recordNumber })
  // The number goes with the record: an honoured erasure no longer has one, by design.
  if (request.kind === 'erasure' && request.status === 'fulfilled') return S.security.requestRecordErased
  return S.security.requestRecordUnknown
}

function filedLine(request: SubjectRequest): string {
  const date = formatRecordedDate(request.createdAt)
  if (request.requestedBy === 'patient') return fmt(S.security.requestFiledByPatient, { date })
  if (request.requestedByName) {
    return fmt(S.security.requestFiledByStaff, { name: request.requestedByName, date })
  }
  return fmt(S.security.requestFiledByStaffUnknown, { date })
}

function closedLine(request: SubjectRequest): string | null {
  if (!request.closedAt) return null
  const date = formatRecordedDate(request.closedAt)
  const name = request.closedByName
  if (request.status === 'fulfilled') {
    return name
      ? fmt(S.security.statusFulfilledOnBy, { date, name })
      : fmt(S.security.statusFulfilledOn, { date })
  }
  return name
    ? fmt(S.security.statusRefusedOnBy, { date, name })
    : fmt(S.security.statusRefusedOn, { date })
}

/** Hand the copy to the browser as a file named after the record number, never after an id. */
function downloadCopy(request: SubjectRequest, access: NonNullable<SubjectRequestFulfilment['access']>) {
  const file = fmt(S.security.requestAccessFileName, {
    number: request.recordNumber ?? access.exportedAt.slice(0, 10),
  })
  const blob = new Blob([JSON.stringify(access, null, 2)], { type: 'application/json' })
  const href = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = href
  anchor.download = file
  anchor.click()
  URL.revokeObjectURL(href)
  return file
}

/**
 * Settings → "Demandes de dossier": the one place a copy or an erasure of a record is asked for and
 * honoured. Staff find the record by name, phone or number — never by pasting an id —
 * and see whose record it is before registering; the server checks it exists here. Honouring and refusing are confirmed first, and an
 * incomplete copy or erasure is shown as an error with the request still open — never as done.
 */
export function SubjectRightsPanel({
  rt,
  siteId,
  session,
}: {
  rt: AppRuntime
  siteId: string
  session: Session
}) {
  const can = sessionCan(session, 'patient:delete')
  const online = Boolean(loadSyncToken(siteId))
  const confirm = useConfirm()
  const askStepUp = useStepUp()
  const [kind, setKind] = useState<StaffSubjectRequestKind>('access')
  const [query, setQuery] = useState('')
  const [match, setMatch] = useState<RecordMatch | null | 'none'>(null)
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  // Nothing is read without the permission or the server: those cases render no list at all.
  const loadRequests = useCallback(async (): Promise<RequestList> => {
    if (!online || !can) return { requests: [], names: {} }
    const { requests } = await listSubjectRequests(siteId)
    const names: Record<string, string> = {}
    await Promise.all(
      requests.map(async (row) => {
        if (!row.patientId) return
        try {
          const patient = await resolveMerged(rt.repos, row.patientId)
          if (patient) names[row.patientId] = formatPatientName(patient)
        } catch {
          // A sealed or missing local row stays unnamed; the line falls back to the number.
        }
      }),
    )
    return { requests, names }
  }, [siteId, can, online, rt])
  const {
    data: list,
    loadError,
    reload,
  } = useLoadable(loadRequests, {
    describeError: describeLoadError,
  })

  // Resolve the typed text as a record number as it is typed: the person at the desk sees whose
  // record it is before registering anything. A number also finds a record merged into another or
  // deleted, which no name search shows — and an erasure must reach those too.
  useEffect(() => {
    // Forget the previous match at once: until this text is resolved, nothing can be registered
    // against the record the field designated a keystroke ago.
    setMatch(null)
    const typed = query.trim()
    if (!typed) return
    let cancelled = false
    findRecordByNumber(rt, typed)
      .then((found) => {
        if (!cancelled) setMatch(found ?? 'none')
      })
      .catch(() => {
        // A lookup that failed is not "no such record": say the action failed, register nothing.
        if (!cancelled) setError(S.security.requestError)
      })
    return () => {
      cancelled = true
    }
  }, [rt, query])

  async function run(task: () => Promise<void>): Promise<void> {
    setBusy(true)
    setError(null)
    setNotice(null)
    try {
      await task()
    } catch (err) {
      setError(messageFor(err))
    } finally {
      setBusy(false)
      await reload()
    }
  }

  const register = () =>
    run(async () => {
      if (!match || match === 'none') return
      const opened = await openSubjectRequest(siteId, { kind, patientId: match.patientId })
      setNotice(opened.created ? S.security.requestOpened : S.security.requestAlreadyOpen)
      setQuery('')
    })

  async function honour(request: SubjectRequest): Promise<void> {
    const number = request.recordNumber ?? '—'
    const ask =
      request.kind === 'access'
        ? {
            title: S.security.requestConfirmAccessTitle,
            message: fmt(S.security.requestConfirmAccess, { number }),
            confirmLabel: S.security.requestConfirmAccessLabel,
            danger: false,
          }
        : request.kind === 'erasure'
          ? {
              title: S.security.requestConfirmErasureTitle,
              message: fmt(S.security.requestConfirmErasure, { number }),
              confirmLabel: S.security.requestConfirmErasureLabel,
              danger: true,
            }
          : {
              title: S.security.requestConfirmAccountTitle,
              message: S.security.requestConfirmAccount,
              confirmLabel: S.security.requestConfirmAccountLabel,
              danger: true,
            }
    if (!(await confirm(ask))) return
    await run(async () => {
      const result = await runWithStepUp(
        askStepUp,
        () => {
          const username = session.user.username?.trim()
          if (!username) throw new FacilityHttpError(401, 'auth.step_up_required')
          return { siteId, username }
        },
        () => fulfillSubjectRequest(siteId, request.requestId),
      )
      if (result.access) {
        const file = downloadCopy(request, result.access)
        if (result.complete) setNotice(fmt(S.security.requestAccessReady, { file }))
        else {
          setError(fmt(S.security.requestAccessIncomplete, { u: result.access.unreadableRows, file }))
        }
        return
      }
      if (result.erasure) {
        const e = result.erasure
        if (result.complete) {
          setNotice(fmt(S.security.erasureDone, { n: e.purgedEntities, a: e.attachmentObjectsPurged }))
        } else {
          // A partial erasure must never read as a completed one: the person at the desk is about
          // to tell someone their record is gone.
          setError(
            fmt(S.security.erasureIncomplete, {
              n: e.purgedEntities,
              u: e.unreadableRows,
              f: e.attachmentObjectsFailed,
              r: e.attachmentObjectsUnreachable,
            }),
          )
        }
        return
      }
      setNotice(
        result.accountDeleted === false
          ? S.security.requestAccountAlreadyGone
          : S.security.requestAccountDone,
      )
    })
  }

  async function refuse(request: SubjectRequest): Promise<void> {
    const ok = await confirm({
      title: S.security.requestConfirmRefuseTitle,
      message: S.security.requestConfirmRefuse,
      confirmLabel: S.security.requestConfirmRefuseLabel,
      danger: true,
    })
    if (!ok) return
    await run(async () => {
      await refuseSubjectRequest(siteId, request.requestId)
      setNotice(S.security.requestRefused)
    })
  }

  if (!can) return null

  const rows = list?.requests
  const names = list?.names ?? {}
  // Not a record number: offer the records whose name or phone match, as every search does. Picking
  // one puts its number in the field, and the number lookup above confirms it.
  const typed = query.trim()
  const found = match === 'none' && typed.length >= 2 ? rt.patientIndex.search(typed, 8) : null

  const matchLine =
    match && match !== 'none'
      ? match.name
        ? fmt(S.security.requestRecordMatch, { number: match.recordNumber, name: match.name })
        : fmt(S.security.requestRecordMatchNoName, { number: match.recordNumber })
      : null

  return (
    <Card title={S.security.rightsTitle} description={S.security.rightsHint}>
      {!online ? (
        <Alert tone="info" icon={<Info size={16} aria-hidden />}>
          {S.security.serverRequired}
        </Alert>
      ) : (
        <div className="flex flex-col gap-6">
          {error ? (
            <Alert tone="error" role="alert" icon={<AlertTriangle size={16} aria-hidden />}>
              {error}
            </Alert>
          ) : null}
          {notice ? (
            <Alert tone="success" icon={<CircleCheck size={16} aria-hidden />}>
              {notice}
            </Alert>
          ) : null}

          <div className="flex flex-col gap-2">
            <form
              className="flex flex-wrap items-end gap-2"
              onSubmit={(event) => {
                event.preventDefault()
                void register()
              }}
            >
              <NativeSelect
                label={S.security.requestKind}
                value={kind}
                onChange={(event) => setKind(event.target.value as StaffSubjectRequestKind)}
              >
                <option value="access">{S.security.kindAccess}</option>
                <option value="erasure">{S.security.kindErasure}</option>
              </NativeSelect>
              <div className="min-w-0 flex-1 sm:max-w-sm">
                <Field
                  label={S.security.searchPatient}
                  placeholder={S.security.searchPatientPlaceholder}
                  value={query}
                  onChange={setQuery}
                  autoComplete="off"
                />
              </div>
              <Button type="submit" isDisabled={busy || !match || match === 'none'}>
                {busy ? S.security.requestBusy : S.security.openRequest}
              </Button>
            </form>
            {matchLine ? <p className="text-sm font-semibold text-ink">{matchLine}</p> : null}
            {found && found.patients.length > 0 ? (
              <>
                <PatientSearchNote found={found} />
                <ul className="flex flex-col items-start gap-1" aria-label={S.security.searchPatient}>
                  {found.patients.map((patient) => (
                    <li key={patient.id}>
                      <Button variant="quiet" onPress={() => setQuery(patient.readableId)}>
                        {fmt(S.security.requestRecordMatch, {
                          number: patient.readableId,
                          name: formatPatientName(patient),
                        })}
                      </Button>
                    </li>
                  ))}
                </ul>
                <MorePatientsNote found={found} />
              </>
            ) : null}
            {match === 'none' && !found?.patients.length ? (
              <p className="flex items-start gap-1 text-sm text-alert">
                <span className="flex h-5 shrink-0 items-center">
                  <AlertTriangle size={16} aria-hidden />
                </span>
                {S.security.noPatientMatch}
              </p>
            ) : null}
          </div>

          <section className="flex flex-col gap-2">
            <h3 className="text-sm font-semibold text-ink">{S.security.requestListTitle}</h3>
            {loadError ? (
              <Alert tone="error" role="alert" icon={<AlertTriangle size={16} aria-hidden />}>
                <p>{loadError}</p>
                <Button className="mt-2" onPress={() => void reload()}>
                  {S.security.requestRetry}
                </Button>
              </Alert>
            ) : null}
            <ul className="flex flex-col text-sm">
              {!loadError && rows && rows.length === 0 ? (
                <li className="text-muted">{S.security.noRequests}</li>
              ) : null}
              {(rows ?? []).map((request) => {
                const record = recordLabel(request, names)
                const closed = closedLine(request)
                return (
                  <li key={request.requestId} className="flex flex-col gap-1 py-3">
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                      <span className="font-semibold text-ink">{KIND_LABEL[request.kind]()}</span>
                      <Badge tone={STATUS_TONE[request.status]}>{STATUS_LABEL[request.status]()}</Badge>
                      {record ? <span className="break-words text-ink">{record}</span> : null}
                    </div>
                    <p className="text-muted">{filedLine(request)}</p>
                    {closed ? <p className="text-muted">{closed}</p> : null}
                    {request.status === 'received' &&
                    request.lastAttemptComplete === false &&
                    request.lastAttemptAt ? (
                      <p className="text-alert">
                        {fmt(S.security.requestLastAttemptIncomplete, {
                          date: formatRecordedDate(request.lastAttemptAt),
                        })}
                      </p>
                    ) : null}
                    {request.status === 'received' ? (
                      <div className="mt-1 flex flex-wrap gap-2">
                        <Button
                          variant={request.kind === 'access' ? 'secondary' : 'danger'}
                          isDisabled={busy}
                          onPress={() => void honour(request)}
                        >
                          {S.security.fulfill}
                        </Button>
                        <Button variant="quiet" isDisabled={busy} onPress={() => void refuse(request)}>
                          {S.security.refuse}
                        </Button>
                      </div>
                    ) : null}
                  </li>
                )
              })}
            </ul>
          </section>
        </div>
      )}
    </Card>
  )
}
