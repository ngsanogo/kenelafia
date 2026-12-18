import { useEffect, useId, useRef, useState } from 'react'
import type { AssistantChatMessage, AssistantChatReply, AssistantStatus } from '@kenelafia/api-contract'
import { S } from '@/i18n'
import { createSyncFetch, readProblem } from '@/sync/config'
import { Button } from '@/ui/common/primitives'

const CHAT_TIMEOUT_MS = 150_000

type Turn = AssistantChatMessage

/**
 * Product help chat when the sync API has a model wired (ADR 0022). Hidden when the server
 * reports the assistant unavailable — the guides above stay the offline path.
 */
export function AssistantPanel({ siteId }: { siteId: string }) {
  const titleId = useId()
  const listRef = useRef<HTMLDivElement>(null)
  const [status, setStatus] = useState<AssistantStatus | 'loading' | 'error'>('loading')
  const [turns, setTurns] = useState<Turn[]>([])
  const [draft, setDraft] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let cancelled = false
    void (async () => {
      try {
        const res = await createSyncFetch({ siteId })('/api/v1/facility/assistant')
        if (!res.ok) {
          if (!cancelled) setStatus('error')
          return
        }
        const body = (await res.json()) as AssistantStatus
        if (!cancelled) setStatus(body)
      } catch {
        if (!cancelled) setStatus('error')
      }
    })()
    return () => {
      cancelled = true
    }
  }, [siteId])

  useEffect(() => {
    const el = listRef.current
    if (el && typeof el.scrollTo === 'function') {
      el.scrollTo({ top: el.scrollHeight })
    }
  }, [turns, busy])

  if (status === 'loading') {
    return (
      <section aria-labelledby={titleId} className="flex flex-col gap-3">
        <h2 id={titleId} className="text-lg font-semibold text-ink">
          {S.helpCentre.assistant.title}
        </h2>
        <p className="text-sm text-muted">{S.common.loading}</p>
      </section>
    )
  }

  if (status === 'error' || status.available === false) {
    return null
  }

  async function send() {
    const text = draft.trim()
    if (!text || busy) return
    const before: Turn[] = [...turns]
    const nextTurns: Turn[] = [...before, { role: 'user', content: text }]
    setDraft('')
    setError(null)
    setBusy(true)
    setTurns(nextTurns)
    try {
      const res = await createSyncFetch({ siteId, timeoutMs: CHAT_TIMEOUT_MS })(
        '/api/v1/facility/assistant/chat',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ messages: nextTurns }),
        },
      )
      if (!res.ok) {
        const { code } = await readProblem(res)
        setError(errorMessage(code))
        setTurns(before)
        return
      }
      const body = (await res.json()) as AssistantChatReply
      setTurns([...nextTurns, { role: 'assistant', content: body.reply }])
    } catch {
      setError(S.helpCentre.assistant.errorNetwork)
      setTurns(before)
    } finally {
      setBusy(false)
    }
  }

  return (
    <section aria-labelledby={titleId} className="flex flex-col gap-3">
      <h2 id={titleId} className="text-lg font-semibold text-ink">
        {S.helpCentre.assistant.title}
      </h2>
      <p className="text-sm text-muted">{S.helpCentre.assistant.intro}</p>
      <p className="rounded-md border border-line bg-surface px-3 py-2 text-sm text-ink">
        {S.helpCentre.assistant.disclaimer}
      </p>

      <div
        ref={listRef}
        className="flex max-h-80 flex-col gap-3 overflow-y-auto rounded-md border border-line bg-page p-3"
        role="log"
        aria-live="polite"
        aria-relevant="additions"
      >
        {turns.length === 0 ? (
          <p className="text-sm text-muted">{S.helpCentre.assistant.empty}</p>
        ) : (
          turns.map((turn, i) => (
            <div
              key={`${turn.role}-${i}`}
              className={
                turn.role === 'user'
                  ? 'ml-8 rounded-md bg-accent/10 px-3 py-2 text-sm text-ink'
                  : 'mr-8 rounded-md bg-surface px-3 py-2 text-sm text-ink'
              }
            >
              <p className="mb-1 text-xs font-semibold text-muted">
                {turn.role === 'user' ? S.helpCentre.assistant.you : S.helpCentre.assistant.assistant}
              </p>
              <p className="whitespace-pre-wrap">{turn.content}</p>
            </div>
          ))
        )}
        {busy ? <p className="text-sm text-muted">{S.helpCentre.assistant.thinking}</p> : null}
      </div>

      {error ? (
        <p className="text-sm text-alert" role="alert">
          {error}
        </p>
      ) : null}

      <form
        className="flex flex-col gap-2 sm:flex-row sm:items-end"
        onSubmit={(e) => {
          e.preventDefault()
          void send()
        }}
      >
        <label className="flex min-w-0 flex-1 flex-col gap-1">
          <span className="text-sm font-medium text-ink">{S.helpCentre.assistant.inputLabel}</span>
          <textarea
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            rows={2}
            maxLength={4_000}
            disabled={busy}
            className="min-h-[2.75rem] w-full resize-y rounded-md border border-line bg-page px-3 py-2 text-sm text-ink"
            placeholder={S.helpCentre.assistant.placeholder}
          />
        </label>
        <Button type="submit" isDisabled={busy || !draft.trim()}>
          {busy ? S.helpCentre.assistant.sending : S.helpCentre.assistant.send}
        </Button>
      </form>
    </section>
  )
}

function errorMessage(code: string): string {
  if (code === 'assistant.unavailable') return S.helpCentre.assistant.errorUnavailable
  if (code === 'assistant.provider_error') return S.helpCentre.assistant.errorProvider
  if (code === 'assistant.refused') return S.helpCentre.assistant.errorRefused
  if (code === 'rate.limited') return S.helpCentre.assistant.errorRate
  return S.helpCentre.assistant.errorNetwork
}
