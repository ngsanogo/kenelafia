import { useState } from 'react'
import {
  CHART_GRANT_DURATIONS,
  type ChartGrantDuration,
  type EcosystemAccount,
  type EcosystemChart,
} from '@kenelafia/api-contract'
import { Button, Field, NativeSelect, SectionHeading } from '@/ui/common/primitives'
import { useConfirm } from '@/ui/common/ConfirmDialog'
import { S, fmt } from '@/i18n'
import { formatRecordedDate, formatTime } from '@/ui/agenda/agendaFormat'
import { ChartFactList } from './ChartFactList'
import type { EcosystemClient } from './ecosystemClient'

/** Chart view on `/pro/compte`: facts, grants, shared reads, unlink. */
export function AccountRecordPanel({
  chart,
  busy,
  feedback,
  client,
  run,
  onChartChange,
  onAccountChange,
}: {
  chart: EcosystemChart
  busy: boolean
  feedback: React.ReactNode
  client: EcosystemClient
  run: (task: () => Promise<void>) => Promise<void>
  onChartChange: (chart: EcosystemChart) => void
  onAccountChange: (account: EcosystemAccount) => void
}) {
  const confirm = useConfirm()
  const [granteeLogin, setGranteeLogin] = useState('')
  const [sourceSiteId, setSourceSiteId] = useState(chart.establishments[0]?.siteId ?? '')
  const [grantDuration, setGrantDuration] = useState<ChartGrantDuration>('until_revoked')

  const grant = () =>
    run(async () => {
      await client.grant({ granteeLogin, sourceSiteId, duration: grantDuration })
      setGranteeLogin('')
      setGrantDuration('until_revoked')
      onChartChange(await client.chart())
    })

  const revoke = (grantId: string) =>
    run(async () => {
      await client.revoke(grantId)
      onChartChange(await client.chart())
    })

  const unlink = async (siteId: string, siteName: string) => {
    // Confirm before unlink — facility must re-attach to restore.
    if (
      !(await confirm({
        message: S.ecosystem.unlinkConfirm(siteName),
        confirmLabel: S.ecosystem.unlink,
        danger: true,
      }))
    )
      return
    await unlinkNow(siteId)
  }
  const unlinkNow = (siteId: string) =>
    run(async () => {
      await client.unlink(siteId)
      onChartChange(await client.chart())
      onAccountChange(await client.account())
    })

  return (
    <>
      {feedback}
      {chart.establishments.length === 0 ? (
        <p className="text-muted">{S.ecosystem.emptyRecord}</p>
      ) : (
        <ChartFactList establishments={chart.establishments} headingLevel="h2" showSensitive />
      )}

      <section className="flex flex-col gap-4">
        <SectionHeading size="lg" title={S.ecosystem.grantsTitle} description={S.ecosystem.grantsHint} />
        <ul className="flex flex-col gap-4">
          {chart.grants.length === 0 ? <li className="text-muted">{S.ecosystem.noGrants}</li> : null}
          {chart.grants.map((grantRow) => (
            <li
              key={grantRow.id}
              className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2"
            >
              <p className="min-w-0 flex-1 break-words">
                {grantRow.expiresAt
                  ? fmt(S.ecosystem.grantedUntil, {
                      name: grantRow.granteeName,
                      site: grantRow.sourceSiteName,
                      // Date and time: a 24-hour grant ends at the minute it was given.
                      date: formatRecordedDate(grantRow.expiresAt),
                      time: formatTime(grantRow.expiresAt),
                    })
                  : fmt(S.ecosystem.granted, {
                      name: grantRow.granteeName,
                      site: grantRow.sourceSiteName,
                    })}
              </p>
              <Button onPress={() => void revoke(grantRow.id)} isDisabled={busy}>
                {S.ecosystem.revoke}
              </Button>
            </li>
          ))}
        </ul>
        {chart.establishments.length > 0 ? (
          <form
            className="flex flex-col gap-4"
            onSubmit={(event) => {
              event.preventDefault()
              void grant()
            }}
          >
            <Field
              label={S.ecosystem.clinicianLogin}
              value={granteeLogin}
              onChange={setGranteeLogin}
              autoComplete="off"
            />
            <NativeSelect
              label={S.ecosystem.sourceSite}
              value={sourceSiteId}
              onChange={(event) => setSourceSiteId(event.target.value)}
            >
              {chart.establishments.map((place) => (
                <option key={place.siteId} value={place.siteId}>
                  {place.siteName}
                </option>
              ))}
            </NativeSelect>
            <NativeSelect
              label={S.ecosystem.grantDuration}
              value={grantDuration}
              onChange={(event) => setGrantDuration(event.target.value as ChartGrantDuration)}
            >
              {CHART_GRANT_DURATIONS.map((duration) => (
                <option key={duration} value={duration}>
                  {S.ecosystem.grantDurations[duration]}
                </option>
              ))}
            </NativeSelect>
            <Button
              type="submit"
              variant="primary"
              size="lg"
              isDisabled={busy || !granteeLogin.trim() || !sourceSiteId}
            >
              {S.ecosystem.grant}
            </Button>
          </form>
        ) : null}
      </section>

      <section className="flex flex-col gap-4">
        <SectionHeading
          size="lg"
          title={S.ecosystem.sharedReadsTitle}
          description={S.ecosystem.sharedReadsHint}
        />
        <ul className="flex flex-col gap-2">
          {chart.sharedReads.length === 0 ? (
            <li className="text-muted">{S.ecosystem.sharedReadsEmpty}</li>
          ) : null}
          {chart.sharedReads.map((read) => (
            <li key={read.id} className="break-words">
              {fmt(S.ecosystem.sharedReadEntry, {
                name: read.readerName,
                site: read.sourceSiteName,
                date: formatRecordedDate(read.at),
              })}
            </li>
          ))}
        </ul>
      </section>

      {chart.establishments.length > 0 ? (
        <div className="flex flex-col items-start gap-1">
          {chart.establishments.map((place) => (
            <Button
              key={place.siteId}
              variant="quiet"
              className="-ml-4 text-left"
              onPress={() => void unlink(place.siteId, place.siteName)}
              isDisabled={busy}
            >
              <span className="text-alert">
                {S.ecosystem.unlink} — {place.siteName}
              </span>
            </Button>
          ))}
        </div>
      ) : null}
    </>
  )
}
