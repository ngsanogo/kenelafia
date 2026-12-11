import { useCallback, useEffect, useState } from 'react'
import { AlertTriangle, ShieldAlert, ShieldCheck } from 'lucide-react'
import type {
  EmergencyAccessEntry,
  EmergencyAccessResponse,
  EmergencyAccessStatus,
  EmergencyReviewDecision,
} from '@kenelafia/api-contract'
import type { SiteSingleton } from '@kenelafia/domain/identity'
import {
  FacilityHttpError,
  fetchEmergencyAccess,
  fetchEmergencyAccessReason,
  postEmergencyAccessReview,
} from '@/api/facility'
import { loadSyncToken } from '@/sync/config'
import type { AppRuntime } from '@/app/runtime'
import type { Session } from '@/auth/session'
import { sessionCan } from '@/auth/session'
import { S, fmt } from '@/i18n'
import {
  Button,
  Card,
  SegmentedControl,
  Table,
  TD_CLASS,
  TH_CLASS,
  TR_CLASS,
} from '@/ui/common/primitives'
import { formatRecordedDateTime } from '@/ui/agenda/agendaFormat'
import { ListSkeleton } from '@/ui/common/ListSkeleton'
import { runWithStepUp, useStepUp } from '@/ui/account/StepUpDialog'
import { accessActionLabel } from './auditLabels'
import { JournalPerson, JournalRecord, useJournalNames } from './journalCells'

/** Refusals that mean the list on screen is stale: it is read again, and the reason is said. */
const STALE: Record<string, () => string> = {
  'emergency.already_reviewed': () => S.settings.emergencyAccess.alreadyReviewed,
  'emergency.not_found': () => S.settings.emergencyAccess.notFound,
}

/**
 * The review of emergency accesses (ADR 0009): each break-glass and each overridden clinical alert
 * of the central journal waits for the decision of someone other than its author. The reviewer reads
 * the reason first (a recent password proof, journalled), then decides once.
 */
export function EmergencyAccessPanel({
  site,
  session,
  rt,
}: {
  site: SiteSingleton
  session: Session
  rt: AppRuntime
}) {
  const canReview = sessionCan(session, 'admin:access')
  const hasServer = Boolean(loadSyncToken(site.siteId))
  const askStepUp = useStepUp()
  const { personName, patientNameOf, namesFailed } = useJournalNames(rt, session, canReview)
  const [status, setStatus] = useState<EmergencyAccessStatus>('pending')
  const [data, setData] = useState<EmergencyAccessResponse | null>(null)
  const [failed, setFailed] = useState(false)
  const [reload, setReload] = useState(0)
  /** Reasons read on this screen, by journal row: a string, or null when none was recorded. */
  const [reasons, setReasons] = useState<Record<string, string | null>>({})
  const [busy, setBusy] = useState<string | null>(null)
  const [notice, setNotice] = useState<{ tone: 'alert' | 'muted'; text: string } | null>(null)

  useEffect(() => {
    if (!canReview || !hasServer) return
    setFailed(false)
    setData(null)
    let cancelled = false
    fetchEmergencyAccess(site.siteId, status)
      .then((r) => {
        if (!cancelled) setData(r)
      })
      .catch(() => {
        if (!cancelled) setFailed(true)
      })
    return () => {
      cancelled = true
    }
  }, [canReview, hasServer, site.siteId, status, reload])

  const stepUpFor = useCallback(() => {
    const username = session.user.username?.trim()
    if (!username) throw new FacilityHttpError(401, 'auth.step_up_required')
    return { siteId: site.siteId, username }
  }, [session.user.username, site.siteId])

  if (!canReview) return null

  const T = S.settings.emergencyAccess
  const me = session.user.id
  const isMine = (e: EmergencyAccessEntry) => e.userId === me || e.authoritativeUserId === me

  function refusal(err: unknown, fallback: string) {
    const code = err instanceof FacilityHttpError ? err.code : ''
    const stale = STALE[code]
    if (stale) {
      setNotice({ tone: 'muted', text: stale() })
      setReload((n) => n + 1)
    } else if (code === 'emergency.self_review') {
      setNotice({ tone: 'alert', text: T.selfReview })
    } else {
      setNotice({ tone: 'alert', text: fallback })
    }
  }

  async function onShowReason(entry: EmergencyAccessEntry) {
    setBusy(entry.id)
    setNotice(null)
    try {
      const { reason } = await runWithStepUp(askStepUp, stepUpFor, () =>
        fetchEmergencyAccessReason(site.siteId, entry.id),
      )
      setReasons((r) => ({ ...r, [entry.id]: reason }))
    } catch (err) {
      refusal(err, T.reasonFailed)
    } finally {
      setBusy(null)
    }
  }

  async function onDecide(entry: EmergencyAccessEntry, decision: EmergencyReviewDecision) {
    setBusy(entry.id)
    setNotice(null)
    try {
      await runWithStepUp(askStepUp, stepUpFor, () =>
        postEmergencyAccessReview(site.siteId, entry.id, decision),
      )
      setReload((n) => n + 1)
    } catch (err) {
      refusal(err, T.reviewFailed)
    } finally {
      setBusy(null)
    }
  }

  const decisionLabel = (d: EmergencyReviewDecision) => (d === 'justified' ? T.justified : T.escalated)
  const pendingCount = data?.pendingCount ?? 0
  const options = [
    { id: 'pending' as const, label: fmt(T.pending, { n: pendingCount }) },
    { id: 'reviewed' as const, label: T.reviewed },
  ]

  return (
    <Card title={T.title} description={T.intro}>
      <div className="flex flex-col gap-4">
        {!hasServer ? (
          <p className="text-sm text-muted">{T.serverRequired}</p>
        ) : (
          <SegmentedControl
            aria-label={T.viewLabel}
            options={options}
            selected={status}
            onSelect={(id) => {
              setNotice(null)
              setStatus(id)
            }}
          />
        )}

        {notice ? (
          <p
            role="status"
            className={`text-sm ${notice.tone === 'alert' ? 'text-alert' : 'text-muted'}`}
          >
            {notice.text}
          </p>
        ) : null}

        {hasServer && failed ? (
          <p className="flex items-start gap-1 text-sm text-alert">
            <span className="flex h-5 shrink-0 items-center">
              <AlertTriangle size={16} aria-hidden />
            </span>
            {T.loadFailed}
          </p>
        ) : hasServer && !data ? (
          <ListSkeleton rows={2} />
        ) : data && data.entries.length === 0 ? (
          <p className="flex items-center gap-2 text-sm text-ink">
            <ShieldCheck size={16} className="shrink-0" aria-hidden />
            {status === 'pending' ? T.nonePending : T.noneReviewed}
          </p>
        ) : data ? (
          <>
            {namesFailed ? (
              <p role="status" className="text-sm text-muted">
                {S.settings.accessAttestation.namesFailed}
              </p>
            ) : null}
            {status === 'pending' && data.pendingCount > data.entries.length ? (
              <p className="text-sm text-muted">
                {fmt(T.truncated, { shown: data.entries.length, n: data.pendingCount })}
              </p>
            ) : null}
            <Table caption={T.title} captionHidden>
              <thead>
                <tr>
                  <th scope="col" className={TH_CLASS}>
                    {S.common.date}
                  </th>
                  <th scope="col" className={TH_CLASS}>
                    {S.settings.accessAttestation.filterUser}
                  </th>
                  <th scope="col" className={TH_CLASS}>
                    {S.settings.accessAttestation.filterAction}
                  </th>
                  <th scope="col" className={TH_CLASS}>
                    {S.settings.accessAttestation.filterTarget}
                  </th>
                  <th scope="col" className={TH_CLASS}>
                    {T.columnDecision}
                  </th>
                </tr>
              </thead>
              <tbody>
                {data.entries.map((e) => (
                  <tr key={e.id} className={TR_CLASS}>
                    <td className={`${TD_CLASS} whitespace-nowrap text-muted tabular-nums`}>
                      {formatRecordedDateTime(e.at)}
                    </td>
                    <td className={`${TD_CLASS} break-words text-ink`}>
                      <JournalPerson entry={e} nameOf={personName} />
                    </td>
                    <td className={`${TD_CLASS} break-words text-ink`}>{accessActionLabel(e)}</td>
                    <td className={`${TD_CLASS} break-words`}>
                      <JournalRecord
                        entry={e}
                        patientName={e.targetId ? patientNameOf?.(e.targetId) : undefined}
                      />
                    </td>
                    <td className={`${TD_CLASS} break-words`}>
                      {e.review ? (
                        <span
                          className={`inline-flex items-center gap-1 ${e.review.decision === 'escalated' ? 'font-medium text-alert' : 'text-ink'}`}
                        >
                          {e.review.decision === 'escalated' ? (
                            <ShieldAlert size={16} className="shrink-0" aria-hidden />
                          ) : (
                            <ShieldCheck size={16} className="shrink-0" aria-hidden />
                          )}
                          {fmt(T.decidedBy, {
                            decision: decisionLabel(e.review.decision),
                            name: personName(e.review.reviewedBy),
                            date: formatRecordedDateTime(e.review.reviewedAt),
                          })}
                        </span>
                      ) : isMine(e) ? (
                        <span className="text-muted">{T.ownEntry}</span>
                      ) : (
                        <PendingDecision
                          reason={reasons[e.id]}
                          busy={busy === e.id}
                          onShowReason={() => void onShowReason(e)}
                          onDecide={(d) => void onDecide(e, d)}
                        />
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </Table>
            {status === 'pending' ? <p className="text-sm text-muted">{T.escalatedHint}</p> : null}
          </>
        ) : null}
      </div>
    </Card>
  )
}

/**
 * The decision is offered once the reason has been read: judging an emergency without its
 * justification would record a review that did not look at what it reviews.
 */
function PendingDecision({
  reason,
  busy,
  onShowReason,
  onDecide,
}: {
  /** Undefined until read; null when the row carries none. */
  reason: string | null | undefined
  busy: boolean
  onShowReason: () => void
  onDecide: (decision: EmergencyReviewDecision) => void
}) {
  const T = S.settings.emergencyAccess
  if (reason === undefined) {
    return (
      <Button variant="quiet" onPress={onShowReason} isDisabled={busy}>
        {T.showReason}
      </Button>
    )
  }
  return (
    <div className="flex flex-col gap-2">
      <p className="text-ink">
        <span className="text-muted">{T.reasonLabel}</span> {reason ?? T.reasonEmpty}
      </p>
      {/* Two decisions of equal rank: neither is the accent, so neither is the easy click. */}
      <div className="flex flex-wrap gap-2">
        <Button onPress={() => onDecide('justified')} isDisabled={busy}>
          <ShieldCheck size={16} aria-hidden />
          {T.justified}
        </Button>
        <Button onPress={() => onDecide('escalated')} isDisabled={busy}>
          <ShieldAlert size={16} aria-hidden />
          {T.escalated}
        </Button>
      </div>
    </div>
  )
}
