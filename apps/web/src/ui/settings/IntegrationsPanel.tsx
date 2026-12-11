import { useConfirm } from '@/ui/common/ConfirmDialog'
import { useCallback, useState, type FormEvent } from 'react'
import { AlertTriangle, Check, Copy, Info, KeyRound } from 'lucide-react'
import { Alert, Badge, Button, Card, Field, Table, TD_CLASS, TR_CLASS } from '@/ui/common/primitives'
import { fmt, getIntlLocaleTag, S } from '@/i18n'
import type { Session } from '@/auth/session'
import { sessionCan } from '@/auth/session'
import { loadSyncToken } from '@/sync/config'
import {
  createIntegrationKey,
  createIntegrationWebhook,
  deleteIntegrationWebhook,
  enableIntegrationWebhook,
  FacilityHttpError,
  listIntegrationKeys,
  listIntegrationWebhooks,
  revokeIntegrationKey,
} from '@/api/facility'
import { useLoadable } from '../common/useLoadable'
import {
  API_KEY_NAME_MAX_LENGTH,
  MAX_WEBHOOKS_PER_FACILITY,
  WEBHOOK_DISABLE_AFTER_FAILURES,
  WEBHOOK_EVENT_KINDS,
  type FacilityApiKeySummary,
  type FacilityWebhookSummary,
  type ProblemCode,
  type WebhookDeliveryError,
  type WebhookEventKind,
} from '@kenelafia/api-contract'

const DEFAULT_EVENTS: readonly WebhookEventKind[] = ['booking.created', 'subject_request.opened']

type IntegrationProblem = Extract<ProblemCode, `integrations.${string}`>

/** Exhaustive map of integrations problem codes → admin sentence; a missing code fails the build. */
const PROBLEM_MESSAGES: Record<IntegrationProblem, () => string> = {
  'integrations.unknown_key': () => S.integrations.errors.unknownKey,
  'integrations.key_not_found': () => S.integrations.errors.keyNotFound,
  'integrations.webhook_not_found': () => S.integrations.errors.webhookNotFound,
  'integrations.webhook_url_refused': () => S.integrations.errors.urlRefused,
  'integrations.webhook_url_unresolved': () => S.integrations.errors.urlUnresolved,
  'integrations.webhook_limit_reached': () =>
    fmt(S.integrations.errors.limitReached, { n: MAX_WEBHOOKS_PER_FACILITY }),
}

function isIntegrationProblem(code: string): code is IntegrationProblem {
  return Object.hasOwn(PROBLEM_MESSAGES, code)
}

/** Codes that mean "the person must sign in again", whatever their HTTP status. */
const SESSION_CODES = new Set<string>([
  'auth.missing_token',
  'auth.invalid_token',
  'auth.person_session_required',
  'auth.person_session_invalid',
  'auth.person_device_mismatch',
  'auth.reauthentication_required',
])

/**
 * Admin sentence for a failed integrations call — distinct next steps, not one generic offline line.
 *
 * @param validationMessage what a `validation.failed` means for the call at hand
 */
export function integrationErrorMessage(
  err: unknown,
  validationMessage: string = S.integrations.errors.generic,
): string {
  if (!(err instanceof FacilityHttpError)) return S.integrations.errors.offline
  if (err.status === 0) return S.integrations.errors.notEnrolled
  if (isIntegrationProblem(err.code)) return PROBLEM_MESSAGES[err.code]()
  if (err.code === 'validation.failed') return validationMessage
  if (err.code === 'rate.limited') return S.integrations.errors.rateLimited
  if (SESSION_CODES.has(err.code)) return S.integrations.errors.sessionExpired
  if (err.code === 'auth.role_required' || err.status === 403) return S.integrations.errors.forbidden
  if (err.status === 401) return S.integrations.errors.sessionExpired
  return S.integrations.errors.generic
}

function formatWhen(iso: string): string {
  return new Intl.DateTimeFormat(getIntlLocaleTag(), {
    dateStyle: 'medium',
    timeStyle: 'short',
  }).format(new Date(iso))
}

function deliveryErrorText(error: WebhookDeliveryError, status: number | null): string {
  return fmt(S.integrations.deliveryErrors[error], { status: status ?? '' })
}

function eventLabel(kind: WebhookEventKind): string {
  const labels: Record<WebhookEventKind, string> = S.integrations.eventKinds
  return labels[kind]
}

/** A secret shown exactly once: a copy button, and a plain warning that it will not come back. */
function SecretReveal({
  title,
  value,
  onDismiss,
}: {
  title: string
  value: string
  onDismiss: () => void
}) {
  const [copy, setCopy] = useState<'idle' | 'copied' | 'failed'>('idle')

  async function copyValue(): Promise<void> {
    try {
      // Missing outside a secure context: report failure, do not crash.
      if (!navigator.clipboard) throw new Error('clipboard unavailable')
      await navigator.clipboard.writeText(value)
      setCopy('copied')
    } catch {
      setCopy('failed')
    }
  }

  return (
    <Alert tone="warn" icon={<KeyRound size={16} aria-hidden />}>
      <p className="font-medium">{title}</p>
      <p className="mt-1">{S.integrations.secretWarning}</p>
      <code className="mt-2 block rounded-sm bg-page px-2 py-1 font-mono text-sm break-all text-ink">
        {value}
      </code>
      <div className="mt-3 flex flex-wrap gap-2">
        <Button onPress={() => void copyValue()}>
          {copy === 'copied' ? <Check size={16} aria-hidden /> : <Copy size={16} aria-hidden />}
          {copy === 'copied' ? S.integrations.copied : S.integrations.copy}
        </Button>
        <Button variant="quiet" onPress={onDismiss}>
          {S.integrations.dismissSecret}
        </Button>
      </div>
      {copy === 'failed' ? (
        <p role="alert" className="mt-2 text-alert">
          {S.integrations.copyFailed}
        </p>
      ) : null}
    </Alert>
  )
}

function KeyRow({
  apiKey,
  busy,
  onRevoke,
}: {
  apiKey: FacilityApiKeySummary
  busy: boolean
  onRevoke: () => void
}) {
  return (
    <tr className={TR_CLASS}>
      <td className={TD_CLASS}>
        <p className="font-medium break-words text-ink">{apiKey.name}</p>
        <p className="font-mono text-muted">{`${apiKey.tokenPrefix}…`}</p>
      </td>
      <td className={`${TD_CLASS} text-muted`}>
        {fmt(S.integrations.keyCreated, { date: formatWhen(apiKey.createdAt) })}
        {' · '}
        {apiKey.lastUsedAt
          ? fmt(S.integrations.keyLastUsed, { date: formatWhen(apiKey.lastUsedAt) })
          : S.integrations.keyNeverUsed}
      </td>
      <td className={`${TD_CLASS} text-right`}>
        {apiKey.revokedAt ? (
          <Badge tone="default">{S.integrations.keyRevoked}</Badge>
        ) : (
          <Button variant="quiet" isDisabled={busy} onPress={onRevoke}>
            {S.integrations.revokeKey}
          </Button>
        )}
      </td>
    </tr>
  )
}

function WebhookHealth({ hook }: { hook: FacilityWebhookSummary }) {
  const { delivery } = hook
  const lines: string[] = []
  if (delivery.lastSuccessAt) {
    lines.push(fmt(S.integrations.webhookLastSuccess, { date: formatWhen(delivery.lastSuccessAt) }))
  }
  if (delivery.lastError && delivery.lastAttemptAt) {
    lines.push(
      fmt(S.integrations.webhookLastFailure, {
        date: formatWhen(delivery.lastAttemptAt),
        reason: deliveryErrorText(delivery.lastError, delivery.lastStatus),
      }),
    )
  }
  if (hook.enabled && delivery.consecutiveFailures > 0) {
    lines.push(fmt(S.integrations.webhookFailures, { n: delivery.consecutiveFailures }))
  }
  if (!delivery.lastAttemptAt) lines.push(S.integrations.webhookNeverSent)
  return (
    <>
      {lines.map((line) => (
        <p key={line} className="text-muted">
          {line}
        </p>
      ))}
    </>
  )
}

function WebhookRow({
  hook,
  busy,
  onEnable,
  onDelete,
}: {
  hook: FacilityWebhookSummary
  busy: boolean
  onEnable: () => void
  onDelete: () => void
}) {
  return (
    <tr className={TR_CLASS}>
      <td className={TD_CLASS}>
        <p className="font-mono break-all text-ink">{hook.url}</p>
        <p className="mt-1 text-ink">
          {fmt(S.integrations.webhookReceives, { events: hook.events.map(eventLabel).join(', ') })}
        </p>
        <WebhookHealth hook={hook} />
      </td>
      <td className={TD_CLASS}>
        {hook.enabled ? (
          <Badge tone="success">{S.integrations.webhookActive}</Badge>
        ) : (
          <Badge tone="error">
            {fmt(S.integrations.webhookDisabled, {
              date: hook.disabledAt ? formatWhen(hook.disabledAt) : '',
              n: Math.max(hook.delivery.consecutiveFailures, WEBHOOK_DISABLE_AFTER_FAILURES),
            })}
          </Badge>
        )}
      </td>
      <td className={`${TD_CLASS} text-right`}>
        <div className="flex flex-wrap justify-end gap-1">
          {hook.enabled ? null : (
            <Button variant="quiet" isDisabled={busy} onPress={onEnable}>
              {S.integrations.enableWebhook}
            </Button>
          )}
          <Button variant="quiet" isDisabled={busy} onPress={onDelete}>
            {S.integrations.deleteWebhook}
          </Button>
        </div>
      </td>
    </tr>
  )
}

interface IntegrationLists {
  keys: FacilityApiKeySummary[]
  hooks: FacilityWebhookSummary[]
}

/** Stable callback for `useLoadable`: a failed read becomes the panel sentence. */
const describeListError = (err: unknown): string => integrationErrorMessage(err)

/**
 * API keys and webhooks. Server-only (never cached on the workstation); failures are named, not hidden.
 */
export function IntegrationsPanel({ siteId, session }: { siteId: string; session: Session }) {
  const confirm = useConfirm()
  const canManage = sessionCan(session, 'settings:write')
  const enrolled = loadSyncToken(siteId) !== null
  const [actionError, setActionError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [name, setName] = useState('')
  const [url, setUrl] = useState('')
  const [events, setEvents] = useState<ReadonlySet<WebhookEventKind>>(new Set(DEFAULT_EVENTS))
  const [reveal, setReveal] = useState<{ title: string; value: string } | null>(null)

  // Unlinked or without manage right: return empty lists; the panel explains why and never shows them.
  const loadLists = useCallback(async (): Promise<IntegrationLists> => {
    if (!enrolled || !canManage) return { keys: [], hooks: [] }
    const [k, w] = await Promise.all([listIntegrationKeys(siteId), listIntegrationWebhooks(siteId)])
    return { keys: k.keys, hooks: w.webhooks }
  }, [siteId, canManage, enrolled])
  const {
    data: lists,
    loadError,
    reload,
  } = useLoadable(loadLists, {
    describeError: describeListError,
  })
  const keys = lists?.keys ?? null
  const hooks = lists?.hooks ?? null

  /** Irreversible acts ask first (danger confirm), then run like any other. */
  async function confirmThen(message: string, confirmLabel: string, action: () => Promise<void>) {
    if (await confirm({ message, confirmLabel, danger: true })) await act(action)
  }

  /** Run one action; never rejects. The list is re-read afterwards, success or not. */
  async function act(action: () => Promise<void>, validationMessage?: string): Promise<void> {
    setBusy(true)
    setActionError(null)
    try {
      await action()
    } catch (err) {
      setActionError(integrationErrorMessage(err, validationMessage))
    } finally {
      setBusy(false)
    }
    await reload()
  }

  function submitKey(event: FormEvent): void {
    event.preventDefault()
    const trimmed = name.trim()
    if (!trimmed) {
      setActionError(S.integrations.errors.nameRequired)
      return
    }
    if (trimmed.length > API_KEY_NAME_MAX_LENGTH) {
      setActionError(fmt(S.integrations.errors.nameTooLong, { max: API_KEY_NAME_MAX_LENGTH }))
      return
    }
    void act(async () => {
      const created = await createIntegrationKey(siteId, trimmed)
      setReveal({ title: S.integrations.secretKeyTitle, value: created.token })
      setName('')
    }, S.integrations.errors.nameRequired)
  }

  function submitWebhook(event: FormEvent): void {
    event.preventDefault()
    if (events.size === 0) {
      setActionError(S.integrations.errors.eventsRequired)
      return
    }
    if (!url.trim()) {
      setActionError(S.integrations.errors.urlInvalid)
      return
    }
    void act(async () => {
      const created = await createIntegrationWebhook(siteId, {
        url: url.trim(),
        events: WEBHOOK_EVENT_KINDS.filter((kind) => events.has(kind)),
      })
      setReveal({ title: S.integrations.secretWebhookTitle, value: created.secret })
      setUrl('')
    }, S.integrations.errors.urlInvalid)
  }

  function toggleEvent(kind: WebhookEventKind, on: boolean): void {
    setEvents((current) => {
      const next = new Set(current)
      if (on) next.add(kind)
      else next.delete(kind)
      return next
    })
  }

  if (!canManage) return null

  return (
    <Card title={S.integrations.title} description={S.integrations.intro}>
      {!enrolled ? (
        <Alert tone="info" icon={<Info size={16} aria-hidden />}>
          {S.integrations.errors.notEnrolled}
        </Alert>
      ) : (
        <div className="flex flex-col gap-8">
          {loadError ? (
            <Alert tone="error" role="alert" icon={<AlertTriangle size={16} aria-hidden />}>
              {loadError}
            </Alert>
          ) : null}
          {actionError ? (
            <Alert tone="error" role="alert" icon={<AlertTriangle size={16} aria-hidden />}>
              {actionError}
            </Alert>
          ) : null}
          {reveal ? (
            <SecretReveal title={reveal.title} value={reveal.value} onDismiss={() => setReveal(null)} />
          ) : null}

          <section className="flex flex-col gap-3">
            <div>
              <h3 className="text-sm font-semibold text-ink">{S.integrations.keysTitle}</h3>
              <p className="mt-1 text-sm text-muted">{S.integrations.keysHint}</p>
            </div>
            <form className="flex flex-wrap items-end gap-2" onSubmit={submitKey}>
              <div className="min-w-0 flex-1 sm:max-w-sm">
                <Field
                  label={S.integrations.keyName}
                  placeholder={S.integrations.keyNamePlaceholder}
                  value={name}
                  onChange={setName}
                  autoComplete="off"
                />
              </div>
              <Button type="submit" isDisabled={busy || !name.trim()}>
                {S.integrations.createKey}
              </Button>
            </form>
            {keys === null && !loadError ? (
              <p className="text-sm text-muted">{S.integrations.loading}</p>
            ) : null}
            {keys !== null ? (
              keys.length === 0 ? (
                <p className="text-sm text-muted">{S.integrations.noKeys}</p>
              ) : (
                <Table caption={S.integrations.keysTitle} captionHidden>
                  <tbody>
                    {keys.map((k) => (
                      <KeyRow
                        key={k.keyId}
                        apiKey={k}
                        busy={busy}
                        onRevoke={() =>
                          void confirmThen(
                            S.integrations.revokeKeyConfirm(k.name),
                            S.integrations.revokeKey,
                            () => revokeIntegrationKey(siteId, k.keyId),
                          )
                        }
                      />
                    ))}
                  </tbody>
                </Table>
              )
            ) : null}
          </section>

          <section className="flex flex-col gap-3">
            <div>
              <h3 className="text-sm font-semibold text-ink">{S.integrations.webhooksTitle}</h3>
              <p className="mt-1 text-sm text-muted">{S.integrations.webhooksHint}</p>
            </div>
            <form className="flex flex-col gap-4" onSubmit={submitWebhook}>
              <Field
                label={S.integrations.webhookUrl}
                placeholder={S.integrations.webhookUrlPlaceholder}
                value={url}
                onChange={setUrl}
                autoComplete="off"
                inputMode="text"
              />
              <fieldset className="flex flex-col gap-2">
                <legend className="mb-2 text-sm font-medium text-ink">
                  {S.integrations.webhookEvents}
                </legend>
                {WEBHOOK_EVENT_KINDS.map((kind) => (
                  <label key={kind} className="flex items-center gap-3 text-sm text-ink">
                    <input
                      type="checkbox"
                      className="size-4 shrink-0 accent-ink"
                      checked={events.has(kind)}
                      onChange={(e) => toggleEvent(kind, e.target.checked)}
                    />
                    {eventLabel(kind)}
                  </label>
                ))}
              </fieldset>
              <div>
                <Button type="submit" isDisabled={busy || !url.trim() || events.size === 0}>
                  {S.integrations.createWebhook}
                </Button>
              </div>
            </form>
            {hooks !== null ? (
              hooks.length === 0 ? (
                <p className="text-sm text-muted">{S.integrations.noWebhooks}</p>
              ) : (
                <Table caption={S.integrations.webhooksTitle} captionHidden>
                  <tbody>
                    {hooks.map((h) => (
                      <WebhookRow
                        key={h.webhookId}
                        hook={h}
                        busy={busy}
                        onEnable={() => void act(() => enableIntegrationWebhook(siteId, h.webhookId))}
                        onDelete={() =>
                          void confirmThen(
                            S.integrations.deleteWebhookConfirm,
                            S.integrations.deleteWebhook,
                            () => deleteIntegrationWebhook(siteId, h.webhookId),
                          )
                        }
                      />
                    ))}
                  </tbody>
                </Table>
              )
            ) : null}
          </section>
        </div>
      )}
    </Card>
  )
}
