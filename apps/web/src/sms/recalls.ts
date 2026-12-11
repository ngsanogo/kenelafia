/**
 * SMS recalls from the worklist: workstation names due consenting patients; server sends.
 * A contact attempt is recorded so another station does not recall the same line again.
 */
import type { RecallItem, RecallResult } from '@kenelafia/api-contract'
import type { AppRuntime } from '@/app/runtime'
import type { Session } from '@/auth/session'
import { recordContactAttempt } from '@/repo/contactAttempt'
import { createSyncFetch, readProblem } from '@/sync/config'

export class RecallsRefused extends Error {
  constructor(readonly code: string) {
    super(code)
    this.name = 'RecallsRefused'
  }
}

/** Server-safe recall key: prefix + letters, digits, `:_.-` only. */
export function recallDueCode(kind: 'cpn' | 'vax', ...parts: (string | number)[]): string {
  return `${kind}:${parts.map((part) => String(part).replace(/[^A-Za-z0-9_.-]/g, '_')).join(':')}`
}

export async function sendRecalls(
  rt: AppRuntime,
  session: Session,
  siteId: string,
  items: readonly RecallItem[],
): Promise<RecallResult[]> {
  const res = await createSyncFetch({ siteId })('/api/v1/facility/sms/recalls', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ recalls: items }),
  }).catch(() => null)
  if (!res) throw new RecallsRefused('offline')
  if (!res.ok) throw new RecallsRefused((await readProblem(res)).code)
  const { results } = (await res.json()) as { results: RecallResult[] }
  for (const result of results) {
    if (result.outcome !== 'planned') continue
    await recordContactAttempt(
      rt.db,
      rt.repos,
      {
        patientId: result.patientId,
        dueCode: result.dueCode,
        channel: 'sms',
        outcome: 'message-left',
      },
      session.ctx,
    )
  }
  return results
}
