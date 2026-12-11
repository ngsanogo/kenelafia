import { useState } from 'react'
import { AlertTriangle, Check, CircleCheck, X } from 'lucide-react'
import { Alert, Button, Card } from '@/ui/common/primitives'
import { runDurabilitySuite, type DurabilityReport } from '@/telemetry/durability'
import type { AppRuntime } from '@/app/runtime'
import { S, fmt, getIntlLocaleTag } from '@/i18n'
import { userFacingError } from '../common/errorMessage'

/**
 * Crash-test suite on a throwaway DB so power-cut durability is visible on screen. Passes
 * `rt.keyProvider` so it exercises this workstation's real write path (sealed or plaintext).
 */
export function DurabilityPanel({ rt }: { rt: AppRuntime }) {
  const [running, setRunning] = useState(false)
  const [report, setReport] = useState<DurabilityReport | null>(null)
  const [error, setError] = useState<string | null>(null)

  async function run() {
    setRunning(true)
    setError(null)
    setReport(null)
    try {
      setReport(await runDurabilitySuite({ keyProvider: rt.keyProvider }))
    } catch (e) {
      setError(userFacingError(e))
    } finally {
      setRunning(false)
    }
  }

  return (
    <Card
      title={S.home.durabilityTitle}
      description={S.home.durabilityHint}
      action={
        <Button onPress={() => void run()} isPending={running} isDisabled={running}>
          {running ? S.home.durabilityRunning : S.home.durabilityRun}
        </Button>
      }
    >
      {error ? (
        <Alert tone="error" icon={<AlertTriangle size={16} aria-hidden />}>
          {S.home.durabilityError.replace('{message}', error)}
        </Alert>
      ) : null}

      {report ? (
        <div className="flex flex-col gap-4">
          <Alert
            tone={report.allPassed ? 'success' : 'error'}
            icon={
              report.allPassed ? (
                <CircleCheck size={16} aria-hidden />
              ) : (
                <AlertTriangle size={16} aria-hidden />
              )
            }
          >
            <span className="font-medium">
              {report.allPassed ? S.home.durabilityAllPassed : S.home.durabilityOneFailed}
            </span>
            {report.durationMs != null ? (
              <>
                {' '}
                {fmt(S.home.durabilityDuration, {
                  ms: new Intl.NumberFormat(getIntlLocaleTag()).format(report.durationMs),
                })}
              </>
            ) : null}
          </Alert>
          <ul className="flex flex-col gap-2">
            {report.checks.map((c) => (
              <li key={c.name} className="flex items-start gap-2 text-sm">
                <span className="flex h-5 shrink-0 items-center">
                  {c.passed ? (
                    <Check size={16} className="text-ok" aria-hidden />
                  ) : (
                    <X size={16} className="text-alert" aria-hidden />
                  )}
                </span>
                <span className="min-w-0">
                  <span className="text-ink">{c.name}</span>
                  <span className="block text-muted">{c.detail}</span>
                </span>
              </li>
            ))}
          </ul>
          <p className="text-sm text-muted tabular-nums">
            {S.home.durabilityStats
              .replace('{created}', String(report.stats.created))
              .replace('{updated}', String(report.stats.updated))
              .replace('{deleted}', String(report.stats.deleted))
              .replace('{journal}', String(report.stats.changeLogEntries))}
          </p>
        </div>
      ) : null}
    </Card>
  )
}
