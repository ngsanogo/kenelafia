import { useCallback, useState } from 'react'
import { AlertTriangle, CircleCheck } from 'lucide-react'
import type { UncodedTerm } from '@kenelafia/domain/entities'
import { Alert, Button, Card } from '@/ui/common/primitives'
import { S, fmt } from '@/i18n'
import type { AppRuntime } from '@/app/runtime'
import type { WriteContext } from '@/repo/repository'
import {
  dismissUncodedTerm,
  listWaitingUncodedTerms,
  mapUncodedTerm,
  uncodedTermCounts,
} from '@/repo/uncodedTerms'
import { getConcept } from '@/clinical/registry'
import { conceptLabel } from '@/clinical/conceptNames'
import { formatRecordedDate } from '@/ui/agenda/agendaFormat'
import { useConfirm } from '@/ui/common/ConfirmDialog'
import { userFacingError } from '@/ui/common/errorMessage'
import { useLoadable } from '@/ui/common/useLoadable'
import { ListSkeleton } from '@/ui/common/ListSkeleton'
import { DiagnosisPickField, type DiagnosisPick } from '@/ui/common/DiagnosisPickField'

/**
 * The term-coding queue: diagnoses a clinician wrote in free text because the catalog had no code,
 * each waiting for someone to code it or dismiss it.
 *
 * Without this screen a written diagnosis stays out of every coded export for good. Coding stores
 * the picked catalog answer as `assignedCode` (a controlled code, never the free text) and the
 * catalog label as `retainedLabel`; dismissing keeps the term, counted, out of the exports. Guarded
 * by `clinical:write` in the repository, as here.
 * §7.1 — the choice of code is a coding decision for a clinician.
 */
export function UncodedTermsPanel({ rt, ctx }: { rt: AppRuntime; ctx: WriteContext }) {
  const confirm = useConfirm()
  const [coding, setCoding] = useState<string | null>(null)
  const [pick, setPick] = useState<DiagnosisPick | null>(null)
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  const load = useCallback(async () => {
    const [queue, counts] = await Promise.all([
      listWaitingUncodedTerms(rt.db, rt.repos),
      uncodedTermCounts(rt.db),
    ])
    return { queue, counts }
  }, [rt])
  const { data, loadError, reload } = useLoadable(load, {
    fallbackMessage: S.settings.termsLoadFailed,
  })

  async function act(task: () => Promise<unknown>, done: string) {
    setBusy(true)
    setError(null)
    setNotice(null)
    try {
      await task()
      setCoding(null)
      setPick(null)
      setNotice(done)
      await reload()
    } catch (err) {
      setError(userFacingError(err, S.settings.termsActionFailed))
    } finally {
      setBusy(false)
    }
  }

  function saveCode(term: UncodedTerm) {
    if (!pick) return
    void act(
      () =>
        mapUncodedTerm(
          rt.db,
          rt.repos,
          term.id,
          { assignedCode: pick.answer.code, retainedLabel: conceptLabel(pick.answer) },
          ctx,
        ),
      S.settings.termsMapped,
    )
  }

  async function dismiss(term: UncodedTerm) {
    if (!(await confirm({ message: S.settings.termsRejectConfirm, danger: true }))) return
    void act(
      () => dismissUncodedTerm(rt.db, rt.repos, term.id, undefined, ctx),
      S.settings.termsRejected,
    )
  }

  return (
    <Card title={S.settings.termsTitle} description={S.settings.termsHint}>
      <div className="flex flex-col gap-4">
        {data ? (
          <p className="text-sm text-ink tabular-nums">
            {fmt(S.settings.termsCounts, {
              proposed: data.counts.proposed,
              mapped: data.counts.mapped,
              rejected: data.counts.rejected,
            })}
          </p>
        ) : null}
        {notice ? (
          <Alert tone="success" role="status" icon={<CircleCheck size={16} aria-hidden />}>
            {notice}
          </Alert>
        ) : null}
        {error ? (
          <Alert tone="error" role="alert" icon={<AlertTriangle size={16} aria-hidden />}>
            {error}
          </Alert>
        ) : null}
        {loadError ? (
          <Alert tone="error" role="alert" icon={<AlertTriangle size={16} aria-hidden />}>
            {loadError}
          </Alert>
        ) : data == null ? (
          <ListSkeleton rows={2} />
        ) : data.queue.length === 0 ? (
          <p className="text-sm text-muted">{S.settings.termsEmpty}</p>
        ) : (
          <ul className="flex flex-col gap-2">
            {data.queue.map((term) => {
              const concept = getConcept(term.conceptCode)
              return (
                <li key={term.id} className="flex flex-col gap-2 py-2">
                  <p className="text-sm break-words text-ink">
                    {fmt(S.settings.termsEntry, {
                      text: term.typedText,
                      concept: concept ? conceptLabel(concept) : term.conceptCode,
                      date: formatRecordedDate(term.effectiveDateTime),
                    })}
                  </p>
                  {coding === term.id ? (
                    <div className="flex flex-col gap-3">
                      <DiagnosisPickField
                        label={S.settings.termsPickLabel}
                        selected={pick}
                        onSelect={setPick}
                        autoFocus
                      />
                      <div className="flex flex-wrap gap-2">
                        <Button isDisabled={busy || !pick} onPress={() => saveCode(term)}>
                          {S.settings.termsMapSave}
                        </Button>
                        <Button
                          variant="quiet"
                          isDisabled={busy}
                          onPress={() => {
                            setCoding(null)
                            setPick(null)
                          }}
                        >
                          {S.common.cancel}
                        </Button>
                      </div>
                    </div>
                  ) : (
                    <div className="flex flex-wrap gap-2">
                      <Button
                        isDisabled={busy}
                        onPress={() => {
                          setCoding(term.id)
                          setPick(null)
                        }}
                      >
                        {S.settings.termsMap}
                      </Button>
                      <Button variant="quiet" isDisabled={busy} onPress={() => void dismiss(term)}>
                        {S.settings.termsReject}
                      </Button>
                    </div>
                  )}
                </li>
              )
            })}
          </ul>
        )}
      </div>
    </Card>
  )
}
