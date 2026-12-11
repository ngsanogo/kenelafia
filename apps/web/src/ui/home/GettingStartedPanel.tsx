import { useCallback, useEffect, useId, useState } from 'react'
import { Circle, CircleCheck, Clock } from 'lucide-react'
import { can, type SmsOverview } from '@kenelafia/api-contract'
import type { SiteSingleton } from '@kenelafia/domain/identity'
import type { AppRuntime } from '@/app/runtime'
import { listFacilityVerificationDocuments } from '@/api/facility'
import { listActiveUsers, sessionCan, type Session } from '@/auth/session'
import { S, fmt } from '@/i18n'
import { listTariffs } from '@/repo/billing'
import { listAgendas } from '@/repo/practitionerAgendas'
import { listMotives } from '@/repo/visitMotives'
import { createSyncFetch, readProblem } from '@/sync/config'
import { Button, Card } from '@/ui/common/primitives'
import { LoadErrorCard } from '@/ui/common/LoadErrorCard'
import { useLoadable } from '@/ui/common/useLoadable'
import { canDepositVerificationDocuments } from '@/ui/settings/verificationDesk'
import {
  dismissGettingStarted,
  gettingStartedComplete,
  gettingStartedDismissed,
  gettingStartedSteps,
  type StartFacts,
  type StartStep,
  type StartStepTarget,
} from './gettingStarted'

/** Credit left for text messages; `0` when the server cannot be reached (step stays honest). */
async function readSmsCredit(siteId: string): Promise<number> {
  try {
    const res = await createSyncFetch({ siteId })('/api/v1/facility/sms')
    if (!res.ok) {
      await readProblem(res)
      return 0
    }
    return ((await res.json()) as SmsOverview).balance
  } catch {
    return 0
  }
}

/**
 * Read what the list needs, each fact only when this person may read it AND act on it: a step
 * they cannot complete is left out rather than read past their role (`readGuard`). Counts leave
 * this function, never a row.
 */
async function readFacts(rt: AppRuntime, session: Session, site: SiteSingleton): Promise<StartFacts> {
  const canDo = (p: Parameters<typeof sessionCan>[1]) => sessionCan(session, p)
  const agendaReadable = canDo('agenda:configure') && canDo('patient:read')
  const canEditSms = canDo('settings:write') && canDo('appointment:write')
  const [motives, agendas, tariffs, users, deposited, smsCredit] = await Promise.all([
    agendaReadable ? listMotives(rt.repos) : null,
    agendaReadable ? listAgendas(rt.repos) : null,
    canDo('billing:manage') && canDo('billing:read') ? listTariffs(rt.db, rt.repos) : null,
    canDo('admin:users') ? listActiveUsers(rt) : null,
    site.verified !== true && canDepositVerificationDocuments(session, site.siteId)
      ? listFacilityVerificationDocuments(site.siteId).then(
          (res) => res.documents.some((d) => d.status === 'ready'),
          // The deposit desk is on the server: offline, the step reads as still to do, which it may be.
          () => false,
        )
      : null,
    canEditSms ? readSmsCredit(site.siteId) : null,
  ])
  return {
    site,
    pricedMotives: motives ? motives.filter((m) => m.active && Boolean(m.tariffId)).length : null,
    bookableAgendas: agendas
      ? [...agendas.values()].filter((a) => a.onlineBookable && a.weekly.length > 0).length
      : null,
    activeTariffs: tariffs?.length ?? null,
    clinicianAccounts: users ? users.filter((u) => can(u.role, 'clinical:write')).length : null,
    verificationDeposited: deposited,
    canEditBooking: canDo('settings:write') && canDo('agenda:configure'),
    canEditSms,
    smsCredit,
  }
}

/**
 * « Pour bien démarrer » on the administrator's home: what is left between "facility
 * created" and "clinic running", each line with its state and a button to the place where it is
 * done. Gone once nothing is left — remembered, like the administrator hiding it — on this
 * workstation, for this facility.
 */
export function GettingStartedPanel({
  rt,
  session,
  site,
  onOpen,
}: {
  rt: AppRuntime
  session: Session
  site: SiteSingleton
  onOpen: (target: StartStepTarget) => void
}) {
  const [dismissed, setDismissed] = useState(() => gettingStartedDismissed(site.siteId))
  const load = useCallback(() => readFacts(rt, session, site), [rt, session, site])
  const { data, loadError, reload } = useLoadable(load, {
    fallbackMessage: S.home.gettingStarted.loadError,
  })

  const steps = data ? gettingStartedSteps(data) : null
  const complete = steps !== null && gettingStartedComplete(steps)
  // A facility set up is done with the list for good on this workstation: it is a way in, not a
  // monitor, so a tariff archived next year does not bring it back.
  useEffect(() => {
    if (complete) dismissGettingStarted(site.siteId)
  }, [complete, site.siteId])

  if (dismissed) return null
  if (loadError) return <LoadErrorCard message={loadError} onRetry={() => void reload()} />
  if (!steps || complete) return null
  const done = steps.filter((step) => step.state !== 'todo').length

  return (
    <Card
      title={S.home.gettingStarted.title}
      description={S.home.gettingStarted.hint}
      bodyClassName="flex flex-col gap-4"
    >
      <p className="text-sm text-muted tabular-nums">
        {fmt(S.home.gettingStarted.progress, { done: String(done), total: String(steps.length) })}
      </p>
      <ul className="flex flex-col divide-y divide-line">
        {steps.map((step) => (
          <StepRow key={step.id} step={step} onOpen={() => onOpen(step.target)} />
        ))}
      </ul>
      <Button
        variant="quiet"
        className="self-start"
        onPress={() => {
          dismissGettingStarted(site.siteId)
          setDismissed(true)
        }}
      >
        {S.home.gettingStarted.dismiss}
      </Button>
    </Card>
  )
}

function StepRow({ step, onOpen }: { step: StartStep; onOpen: () => void }) {
  const titleId = useId()
  const text = S.home.gettingStarted.steps[step.id]
  const hint = step.state === 'waiting' && 'waitingHint' in text ? text.waitingHint : text.hint
  return (
    <li className="flex flex-wrap items-center gap-3 py-3">
      <span className="flex shrink-0" aria-hidden>
        {step.state === 'done' ? (
          <CircleCheck size={20} className="text-ok" />
        ) : step.state === 'waiting' ? (
          <Clock size={20} className="text-warn" />
        ) : (
          <Circle size={20} className="text-muted" />
        )}
      </span>
      <span className="flex min-w-0 flex-1 flex-col">
        <span
          id={titleId}
          className={`text-base ${step.state === 'todo' ? 'font-medium text-ink' : 'text-muted'}`}
        >
          {text.title}
        </span>
        <span className="text-sm text-muted">{hint}</span>
      </span>
      {step.state === 'todo' ? (
        // Every row's button says « Ouvrir »; the step it opens is its description.
        <Button onPress={onOpen} aria-describedby={titleId}>
          {S.home.gettingStarted.open}
        </Button>
      ) : (
        <span className="text-sm text-muted">
          {step.state === 'done' ? S.home.gettingStarted.done : S.home.gettingStarted.waiting}
        </span>
      )}
    </li>
  )
}
