import { useState } from 'react'
import {
  CHART_GRANT_DURATIONS,
  type ChartAccessRequest,
  type ChartGrantDuration,
  type EcosystemAccount,
  type EcosystemChart,
  type EcosystemRecordLink,
} from '@kenelafia/api-contract'
import { Button, NativeSelect, SectionHeading } from '@/ui/common/primitives'
import { S, fmt } from '@/i18n'
import { formatRecordedDate } from '@/ui/agenda/agendaFormat'
import type { EcosystemClient } from './ecosystemClient'

/** Pending clinician access requests on the signed-in account home. */
export function AccountAccessRequestsSection({
  accessRequests,
  records,
  chart,
  busy,
  client,
  run,
  onAccountChange,
  onChartChange,
}: {
  accessRequests: ChartAccessRequest[]
  records: EcosystemRecordLink[]
  chart: EcosystemChart | null
  busy: boolean
  client: EcosystemClient
  run: (task: () => Promise<void>) => Promise<void>
  onAccountChange: (account: EcosystemAccount) => void
  onChartChange: (chart: EcosystemChart) => void
}) {
  const [chosenSites, setChosenSites] = useState<Record<string, string[]>>({})
  /** Duration applied when approving a clinician's request. */
  const [requestDurations, setRequestDurations] = useState<Record<string, ChartGrantDuration>>({})

  function toggleSite(requestId: string, siteId: string, checked: boolean): void {
    setChosenSites((current) => {
      const previous = current[requestId] ?? []
      const next = checked ? [...new Set([...previous, siteId])] : previous.filter((id) => id !== siteId)
      return { ...current, [requestId]: next }
    })
  }

  const answer = (request: ChartAccessRequest, sourceSiteIds: string[]) =>
    run(async () => {
      const duration = requestDurations[request.id] ?? 'until_revoked'
      await client.answerAccessRequest(request.id, {
        sourceSiteIds,
        ...(sourceSiteIds.length > 0 ? { duration } : {}),
      })
      onAccountChange(await client.account())
      if (chart) onChartChange(await client.chart())
    })

  if (accessRequests.length === 0) return null

  return (
    <section aria-label={S.ecosystem.requestsTitle} className="flex flex-col gap-4">
      <SectionHeading
        size="lg"
        title={S.ecosystem.requestsTitle}
        description={S.ecosystem.requestsHint}
      />
      <ul className="flex flex-col gap-8">
        {accessRequests.map((request) => {
          const openable = records.filter((record) => record.siteId !== request.workplaceSiteId)
          const chosen = chosenSites[request.id] ?? []
          return (
            <li key={request.id} className="flex flex-col gap-4">
              <div className="flex flex-col gap-1">
                <p className="break-words">
                  {fmt(S.ecosystem.requestLine, {
                    name: request.requesterName,
                    site: request.workplaceSiteName,
                    date: formatRecordedDate(request.requestedAt),
                  })}
                </p>
                {request.reason ? (
                  <p className="break-words text-muted">
                    {fmt(S.ecosystem.requestReason, { reason: request.reason })}
                  </p>
                ) : null}
              </div>
              {openable.length === 0 ? (
                <p className="text-muted">{S.ecosystem.requestNothingToOpen}</p>
              ) : (
                <>
                  <fieldset className="flex flex-col">
                    <legend className="mb-1 text-sm font-medium">{S.ecosystem.requestChoose}</legend>
                    {openable.map((record) => (
                      <label key={record.siteId} className="flex min-h-10 items-center gap-3">
                        <input
                          type="checkbox"
                          className="size-5 shrink-0 accent-ink"
                          checked={chosen.includes(record.siteId)}
                          onChange={(event) =>
                            toggleSite(request.id, record.siteId, event.target.checked)
                          }
                        />
                        <span className="min-w-0 break-words">{record.siteName}</span>
                      </label>
                    ))}
                  </fieldset>
                  <NativeSelect
                    label={S.ecosystem.grantDuration}
                    value={requestDurations[request.id] ?? 'until_revoked'}
                    onChange={(event) =>
                      setRequestDurations((current) => ({
                        ...current,
                        [request.id]: event.target.value as ChartGrantDuration,
                      }))
                    }
                  >
                    {CHART_GRANT_DURATIONS.map((duration) => (
                      <option key={duration} value={duration}>
                        {S.ecosystem.grantDurations[duration]}
                      </option>
                    ))}
                  </NativeSelect>
                </>
              )}
              <div className="flex flex-wrap gap-2">
                <Button
                  isDisabled={busy || chosen.length === 0}
                  onPress={() => void answer(request, chosen)}
                >
                  {S.ecosystem.requestApprove}
                </Button>
                <Button variant="quiet" isDisabled={busy} onPress={() => void answer(request, [])}>
                  {S.ecosystem.requestDecline}
                </Button>
              </div>
            </li>
          )
        })}
      </ul>
    </section>
  )
}
