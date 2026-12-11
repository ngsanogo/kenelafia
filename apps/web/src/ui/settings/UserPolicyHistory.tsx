import { useCallback, useState } from 'react'
import { S, fmt } from '@/i18n'
import type { AppRuntime } from '@/app/runtime'
import { listUserPolicyHistory } from '@/repo/accessLog'
import { formatRecordedDateTime } from '@/ui/agenda/agendaFormat'
import { ListSkeleton } from '@/ui/common/ListSkeleton'
import { useLoadEffect } from '@/ui/common/useLoadEffect'

/** Per-user UserPolicy change history from the local access log. */
export function UserPolicyHistory({ rt, userId }: { rt: AppRuntime; userId: string }) {
  const [rows, setRows] = useState<Awaited<ReturnType<typeof listUserPolicyHistory>> | null>(null)

  const loadHistory = useCallback(async () => {
    setRows(await listUserPolicyHistory(rt.db, userId, undefined, rt.keyProvider))
  }, [rt, userId])

  useLoadEffect(loadHistory)

  return (
    <section className="flex flex-col gap-2">
      <div>
        <h4 className="text-sm font-semibold text-ink">{S.settings.policyHistoryTitle}</h4>
        <p className="mt-1 text-sm text-muted">{S.settings.policyHistoryHint}</p>
      </div>
      {rows === null ? (
        <ListSkeleton rows={3} />
      ) : rows.length === 0 ? (
        <p className="text-sm text-muted">{S.settings.policyHistoryEmpty}</p>
      ) : (
        <ul className="flex flex-col">
          {rows.map((r) => (
            <li key={r.id} className="py-2 text-sm">
              <p className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
                <span className="text-muted tabular-nums">{formatRecordedDateTime(r.at)}</span>
                <span className="text-ink">
                  {fmt(S.settings.policyHistoryBy, { name: r.userName ?? r.userId })}
                </span>
              </p>
              {r.reason ? <p className="mt-1 break-words text-muted">{r.reason}</p> : null}
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}
