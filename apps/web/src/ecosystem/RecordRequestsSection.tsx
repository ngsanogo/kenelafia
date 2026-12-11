import { useCallback, useState } from 'react'
import type {
  EcosystemRecordLink,
  SubjectRequestKind,
  SubjectRequestStatus,
} from '@kenelafia/api-contract'
import { AlertTriangle, CircleCheck, CircleX, Clock, type LucideIcon } from 'lucide-react'
import { Alert, Button, SectionHeading } from '@/ui/common/primitives'
import { S, fmt } from '@/i18n'
import { formatRecordedDate } from '@/ui/agenda/agendaFormat'
import { useConfirm } from '@/ui/common/ConfirmDialog'
import { useLoadable } from '@/ui/common/useLoadable'
import { messageFor } from './accountMessages'
import { EcosystemRequestError, type EcosystemClient } from './ecosystemClient'

const KIND_LABEL: Record<SubjectRequestKind, () => string> = {
  access: () => S.ecosystem.requestKindAccess,
  erasure: () => S.ecosystem.requestKindErasure,
  account_deletion: () => S.ecosystem.requestKindAccount,
}

const STATUS_LABEL: Record<SubjectRequestStatus, () => string> = {
  received: () => S.ecosystem.requestStatusReceived,
  fulfilled: () => S.ecosystem.requestStatusFulfilled,
  refused: () => S.ecosystem.requestStatusRefused,
}

/** The word says where the request stands; the icon and its tone repeat it. */
const STATUS_ICON: Record<SubjectRequestStatus, LucideIcon> = {
  received: Clock,
  fulfilled: CircleCheck,
  refused: CircleX,
}

const STATUS_TONE: Record<SubjectRequestStatus, string> = {
  received: 'text-warn',
  fulfilled: 'text-ok',
  refused: 'text-muted',
}

/** A list that could not be read says so; it never renders as "no requests". */
const describeListError = (): string => S.ecosystem.requestListError

/**
 * Copy/erasure requests per establishment that holds the record (`records`, never `memberships`).
 */
export function RecordRequestsSection({
  client,
  records,
}: {
  client: EcosystemClient
  records: EcosystemRecordLink[]
}) {
  const confirm = useConfirm()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)

  const loadRequests = useCallback(() => client.requests(), [client])
  const {
    data: requests,
    loadError,
    reload,
  } = useLoadable(loadRequests, { describeError: describeListError })

  async function file(kind: 'access' | 'erasure', record: EcosystemRecordLink): Promise<void> {
    if (kind === 'erasure') {
      const ok = await confirm({
        title: S.ecosystem.requestErasureConfirmTitle,
        message: fmt(S.ecosystem.requestErasureConfirm, { site: record.siteName }),
        confirmLabel: S.ecosystem.requestErasureConfirmLabel,
        danger: true,
      })
      if (!ok) return
    }
    setBusy(true)
    setError(null)
    setNotice(null)
    try {
      const opened = await client.request({ kind, siteId: record.siteId })
      setNotice(opened.created ? S.ecosystem.requestSent : S.ecosystem.requestAlreadyOpen)
    } catch (err) {
      setError(err instanceof EcosystemRequestError ? messageFor(err.code) : S.ecosystem.offline)
    } finally {
      setBusy(false)
      await reload()
    }
  }

  return (
    <section aria-label={S.ecosystem.recordsTitle} className="flex flex-col gap-4">
      <SectionHeading size="lg" title={S.ecosystem.recordsTitle} description={S.ecosystem.recordsHint} />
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
      {records.length === 0 ? (
        <p className="text-muted">{S.ecosystem.recordsEmpty}</p>
      ) : (
        <ul className="flex flex-col gap-4">
          {records.map((record) => (
            <li key={record.siteId} className="flex flex-col gap-2">
              <p className="font-medium break-words">{record.siteName}</p>
              <div className="flex flex-wrap gap-2">
                <Button
                  isDisabled={busy}
                  onPress={() => void file('access', record)}
                  aria-label={fmt(S.ecosystem.requestAccessNamed, { site: record.siteName })}
                >
                  {S.ecosystem.requestAccess}
                </Button>
                <Button
                  variant="quiet"
                  isDisabled={busy}
                  onPress={() => void file('erasure', record)}
                  aria-label={fmt(S.ecosystem.requestErasureNamed, { site: record.siteName })}
                >
                  <span className="text-alert">{S.ecosystem.requestErasure}</span>
                </Button>
              </div>
            </li>
          ))}
        </ul>
      )}

      <div className="mt-4 flex flex-col gap-3">
        <h3 className="font-semibold">{S.ecosystem.requestListTitle}</h3>
        {loadError ? (
          <Alert tone="error" role="alert" icon={<AlertTriangle size={16} aria-hidden />}>
            {loadError}
          </Alert>
        ) : null}
        {!loadError && requests && requests.length === 0 ? (
          <p className="text-muted">{S.ecosystem.requestListEmpty}</p>
        ) : null}
        {requests && requests.length > 0 ? (
          <ul className="flex flex-col gap-3">
            {requests.map((request) => {
              const Icon = STATUS_ICON[request.status]
              return (
                <li key={request.requestId} className="flex flex-col">
                  <span className="break-words">
                    {fmt(S.ecosystem.requestEntry, {
                      kind: KIND_LABEL[request.kind](),
                      site: request.siteName,
                      date: formatRecordedDate(request.createdAt),
                    })}
                  </span>
                  <span className="flex items-center gap-1 text-sm">
                    <Icon size={16} aria-hidden className={STATUS_TONE[request.status]} />
                    {STATUS_LABEL[request.status]()}
                  </span>
                </li>
              )
            })}
          </ul>
        ) : null}
      </div>
    </section>
  )
}
