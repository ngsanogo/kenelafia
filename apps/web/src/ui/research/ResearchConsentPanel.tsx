import { useCallback, useState } from 'react'
import { RefreshCw, Users, Check, X } from 'lucide-react'
import { Button, Card, Field } from '@/ui/common/primitives'
import { S } from '@/i18n'
import type { AppRuntime } from '@/app/runtime'
import { summarizeResearchConsent } from '@/repo/consent'
import { useLoadable } from '@/ui/common/useLoadable'
import { LoadErrorCard } from '@/ui/common/LoadErrorCard'

/**
 * Data/Research module — consent oversight. Shows how many patients consented to research use of
 * their data, in aggregate: counts only, never a nominal list. A study filter shows study-specific
 * consent (overrides general consent).
 *
 * Supervisor-only (RBAC `research:read` gating by caller) and `research` module.
 */
export function ResearchConsentPanel({ rt }: { rt: AppRuntime }) {
  const [studyFilter, setStudyFilter] = useState('')
  const [requestedStudyFilter, setRequestedStudyFilter] = useState<string | undefined>(undefined)

  const loadSummary = useCallback(
    () => summarizeResearchConsent(rt.db, rt.repos, requestedStudyFilter),
    [rt, requestedStudyFilter],
  )
  const { data: summary, loadError, reload } = useLoadable(loadSummary)

  function refresh() {
    const next = studyFilter.trim() || undefined
    if (next === requestedStudyFilter) void reload()
    else setRequestedStudyFilter(next)
  }

  return (
    <Card title={S.research.title} description={S.research.hint} bodyClassName="flex flex-col gap-4">
      <div className="flex flex-wrap items-end gap-3">
        <div className="min-w-0 flex-1">
          <Field
            label={S.research.studyFilterLabel}
            value={studyFilter}
            onChange={setStudyFilter}
            placeholder={S.research.studyFilterPlaceholder}
          />
        </div>
        <Button onPress={refresh}>
          <RefreshCw size={16} aria-hidden />{' '}
          {summary === null && !loadError ? S.research.refreshing : S.research.refresh}
        </Button>
      </div>

      {loadError ? <LoadErrorCard message={loadError} onRetry={() => void reload()} /> : null}
      {summary ? (
        <dl className="grid grid-cols-3 gap-6">
          <Stat
            icon={<Check size={16} aria-hidden />}
            label={S.research.eligible}
            value={summary.eligible}
            tone="ok"
          />
          <Stat
            icon={<X size={16} aria-hidden />}
            label={S.research.denied}
            value={summary.denied}
            tone="alert"
          />
          <Stat
            icon={<Users size={16} aria-hidden />}
            label={S.research.patientsTotal}
            value={summary.patientsTotal}
            tone="muted"
          />
        </dl>
      ) : null}

      <div className="flex flex-col gap-1 text-sm text-muted">
        <p>{S.research.noNominative}</p>
        <p>{S.research.gateNote}</p>
      </div>
    </Card>
  )
}

/** A count, read as a figure: its label (an icon and a word) above, the number in ink. */
function Stat({
  icon,
  label,
  value,
  tone,
}: {
  icon: React.ReactNode
  label: string
  value: number
  tone: 'ok' | 'alert' | 'muted'
}) {
  const valueCls = tone === 'alert' ? 'text-alert' : 'text-ink'
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <dt className="flex items-center gap-1 text-sm text-muted">
        {icon} {label}
      </dt>
      <dd className={`text-xl font-semibold tabular-nums ${valueCls}`}>{value}</dd>
    </div>
  )
}
