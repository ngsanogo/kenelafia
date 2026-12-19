import { useCallback, useState, type ReactNode } from 'react'
import { useLoadable } from '../common/useLoadable'
import {
  CalendarClock,
  UserX,
  Receipt,
  CheckCircle2,
  PhoneCall,
  PhoneOff,
  GitBranch,
  MessageSquare,
  Syringe,
} from 'lucide-react'
import { Card, Button, EmptyState, SectionHeading } from '@/ui/common/primitives'
import { S, fmt } from '@/i18n'
import { formatRecordedDate, formatRecordedDay, formatTime } from '@/ui/agenda/agendaFormat'
import { useRefreshOnSyncApplied } from '@/ui/common/useRefreshOnSyncApplied'
import type { AppRuntime } from '@/app/runtime'
import { sessionCan, type Session } from '@/auth/session'
import type { Appointment, ContactOutcome, Patient } from '@kenelafia/domain/entities'
import { loadWorklistData } from '@/repo/worklist'
import { markNoShowAppointment } from '@/repo/appointments'
import { recordContactAttempt } from '@/repo/contactAttempt'
import { RecallsRefused, recallDueCode, sendRecalls } from '@/sms/recalls'
import type { RecallItem, RecallOutcome } from '@kenelafia/api-contract'
import { formatPatientName, patientContactLine } from '@/ui/patient/patientLabels'
import { getProgram } from '@/clinical/catalog'
import { nowIso, nowLocalDateTimeIso, todayLocalIso } from '@/core/clock'
import { mayMarkNoShow } from '@kenelafia/domain/appointmentActs'
import { ListSkeleton } from '../common/ListSkeleton'
import { resolveMother } from '@/repo/patientFamily'
import { hydratePatientsById } from '@/ui/common/hydratePatients'
import { useMoney } from '@/ui/common/money'

/**
 * "Follow-ups & reminders" — OFFLINE worklist on the home screen. Honest reminder version:
 * surfaces what needs follow-up (missed appointments, confirmations, unpaid invoices, ANC lost to
 * follow-up, overdue EPI doses). NO message is sent to the patient (§7). Agenda / billing sections
 * stay module-gated; pathway and immunisation recalls are clinical core.
 */
const MAX_ROWS = 5

export function WorklistPanel({
  rt,
  session,
  agenda,
  billing,
  recallsBySms,
  onOpenPatient,
  onOpenInvoice,
}: {
  rt: AppRuntime
  session: Session
  agenda: boolean
  billing: boolean
  /** The facility texts recalls: its SMS are on and it wrote a recall text. */
  recallsBySms: boolean
  onOpenPatient: (patientId: string) => void
  /** Opens the invoice in Billing (collect / receipt) — same `open-invoice` intent as the chart. */
  onOpenInvoice?: (invoiceId: string) => void
}) {
  const money = useMoney()
  /** What the server answered for each recall sent from this screen, by `patientId|dueCode`. */
  const [recallOutcomes, setRecallOutcomes] = useState<ReadonlyMap<string, RecallOutcome>>(new Map())
  const [recallError, setRecallError] = useState<string | null>(null)
  const [recalling, setRecalling] = useState(false)
  const canRecall = recallsBySms && sessionCan(session, 'appointment:write')
  const load = useCallback(async () => {
    const now = nowIso()
    const today = todayLocalIso()
    const excluded = rt.patientIndex.remindersExcludedIds()
    const canSweep = sessionCan(session, 'clinical:write')
    const clinicalRead = sessionCan(session, 'clinical:read')
    const {
      overdue: ovLive,
      toConfirm: tcLive,
      unpaid: up,
      lost,
      epi,
      contacted,
    } = await loadWorklistData(rt.db, rt.repos, {
      agenda,
      billing,
      clinicalRead,
      sweepCtx: canSweep ? session.ctx : undefined,
      excludePatientIds: excluded,
      patients: rt.patientIndex.all(),
      nowIso: now,
      today,
    })
    const ids = [
      ...ovLive.map((a) => a.patientId),
      ...tcLive.map((a) => a.patientId),
      ...up.map((u) => u.invoice.patientId),
      ...lost.map((l) => l.patientId),
      ...epi.map((e) => e.patientId),
    ]
    const patients = await hydratePatientsById(rt.repos, ids)
    const mothers = await mothersToCall(
      rt,
      epi.slice(0, MAX_ROWS).flatMap((e) => patients.get(e.patientId) ?? []),
    )
    return {
      overdue: ovLive,
      toConfirm: tcLive,
      unpaid: up,
      lost,
      epi,
      patients,
      mothers,
      contacted,
    }
  }, [rt, session, agenda, billing])

  // A failed read is an alert, never "nothing to follow up" — on a home worklist that hides overdue
  // recalls, that empty state is a clinical statement.
  const { data, loadError, reload } = useLoadable(load, { fallbackMessage: S.errors.generic })

  // A peer workstation's booking / payment moves the home worklist within one sync cycle.
  useRefreshOnSyncApplied(reload)

  /** Text a recall to these patients, then show what became of each. */
  async function recall(items: RecallItem[]) {
    if (items.length === 0) return
    setRecalling(true)
    setRecallError(null)
    try {
      const results = await sendRecalls(rt, session, session.ctx.siteId, items)
      setRecallOutcomes((current) => {
        const next = new Map(current)
        for (const r of results) next.set(`${r.patientId}|${r.dueCode}`, r.outcome)
        return next
      })
      void reload()
    } catch (err) {
      setRecallError(
        err instanceof RecallsRefused && err.code === 'sms.unavailable'
          ? S.worklist.recallUnavailable
          : S.worklist.recallFailed,
      )
    } finally {
      setRecalling(false)
    }
  }

  async function noShow(a: Appointment) {
    await markNoShowAppointment(rt.db, rt.repos, a.id, session.ctx)
    void reload()
  }

  /**
   * Record that this patient was contacted about a recall — a phone attempt with its outcome.
   * The app sends nothing; it TRACES the attempt, and the line then hides for the window (whichever
   * outcome), so a peer station does not call again. The appointment's id is the recall key.
   */
  async function markContacted(a: Appointment, outcome: ContactOutcome) {
    await recordContactAttempt(
      rt.db,
      rt.repos,
      { patientId: a.patientId, dueCode: a.id, channel: 'phone', outcome },
      session.ctx,
    )
    void reload()
  }

  const overdue = data?.overdue ?? null
  const toConfirm = data?.toConfirm ?? []
  const unpaid = data?.unpaid ?? []
  const lost = data?.lost ?? []
  const epi = data?.epi ?? []
  const patients = data?.patients ?? new Map<string, Patient>()
  const mothers = data?.mothers
  const contacted = data?.contacted ?? new Set<string>()
  const lostItems = lost.slice(0, MAX_ROWS).map((row) => ({
    patientId: row.patientId,
    dueCode: recallDueCode('cpn', row.enrollmentId),
  }))
  const epiItems = epi.slice(0, MAX_ROWS).map((row) => ({
    patientId: row.patientId,
    dueCode: recallDueCode('vax', row.oldest.vaccineCode, row.oldest.doseNumber),
  }))
  /** The recall control of one line: the button, or what became of the recall. */
  const recallControl = (item: RecallItem): ReactNode => {
    if (!canRecall) return undefined
    const key = `${item.patientId}|${item.dueCode}`
    const outcome = recallOutcomes.get(key)
    if (outcome === 'planned' || (outcome === undefined && contacted.has(key))) {
      return <span className="text-sm text-muted">{S.worklist.recallSent}</span>
    }
    if (outcome) return <span className="text-sm text-muted">{S.worklist.recallOutcome[outcome]}</span>
    return (
      <Button variant="quiet" isDisabled={recalling} onPress={() => void recall([item])}>
        <MessageSquare size={16} aria-hidden /> {S.worklist.recallSms}
      </Button>
    )
  }
  /** The section's "recall them all": the lines not yet texted or answered. */
  const recallAll = (items: RecallItem[]): ReactNode => {
    if (!canRecall) return undefined
    const pending = items.filter((item) => {
      const key = `${item.patientId}|${item.dueCode}`
      return !contacted.has(key) && !recallOutcomes.has(key)
    })
    if (pending.length < 2) return undefined
    return (
      <Button variant="quiet" isDisabled={recalling} onPress={() => void recall(pending)}>
        <MessageSquare size={16} aria-hidden /> {fmt(S.worklist.recallAll, { n: pending.length })}
      </Button>
    )
  }
  const loading = overdue == null
  const nothing =
    !loading &&
    (overdue?.length ?? 0) === 0 &&
    toConfirm.length === 0 &&
    unpaid.length === 0 &&
    lost.length === 0 &&
    epi.length === 0

  return (
    <Card title={S.worklist.title} description={S.worklist.hint}>
      {recallError ? (
        <p className="mb-3 text-sm text-alert" role="alert">
          {recallError}
        </p>
      ) : null}
      {loadError ? (
        <p className="text-sm text-alert" role="alert">
          {loadError}
        </p>
      ) : loading ? (
        <ListSkeleton rows={3} />
      ) : nothing ? (
        <EmptyState icon={<CheckCircle2 size={22} aria-hidden />} title={S.worklist.empty} />
      ) : (
        <div className="flex flex-col gap-6">
          {canRecall && lost.length + epi.length > 0 ? (
            <p className="text-sm text-muted">{S.worklist.smsHint}</p>
          ) : null}
          {lost.length > 0 ? (
            <Section
              icon={<GitBranch size={16} aria-hidden />}
              title={S.worklist.lostTitle}
              hint={S.worklist.lostHint}
              action={recallAll(lostItems)}
            >
              {lost.slice(0, MAX_ROWS).map((row, i) => (
                <Row
                  key={row.enrollmentId}
                  patient={patients.get(row.patientId)}
                  sub={`${row.programLabel} · ${
                    row.lastVisitAt
                      ? fmt(S.worklist.lostLastVisit, { date: formatRecordedDay(row.lastVisitAt) })
                      : S.worklist.lostNoVisit
                  }`}
                  onOpen={() => onOpenPatient(row.patientId)}
                >
                  {lostItems[i] ? recallControl(lostItems[i]) : null}
                </Row>
              ))}
              <More total={lost.length} />
            </Section>
          ) : null}

          {epi.length > 0 ? (
            <Section
              icon={<Syringe size={16} aria-hidden />}
              title={S.worklist.immunizationTitle}
              hint={S.worklist.immunizationHint}
              action={recallAll(epiItems)}
            >
              {epi.slice(0, MAX_ROWS).map((row, i) => (
                <Row
                  key={row.patientId}
                  patient={patients.get(row.patientId)}
                  mother={mothers?.get(patients.get(row.patientId)?.id ?? '')}
                  sub={S.worklist.immunizationOverdue(
                    row.overdueCount,
                    formatRecordedDate(row.oldest.dueDate),
                  )}
                  onOpen={() => onOpenPatient(row.patientId)}
                >
                  {epiItems[i] ? recallControl(epiItems[i]) : null}
                </Row>
              ))}
              <More total={epi.length} />
            </Section>
          ) : null}

          {agenda && (overdue?.length ?? 0) > 0 ? (
            <Section
              icon={<UserX size={16} aria-hidden />}
              title={S.worklist.overdueTitle}
              hint={S.worklist.overdueHint}
            >
              {overdue.slice(0, MAX_ROWS).map((a) => (
                <Row
                  key={a.id}
                  patient={patients.get(a.patientId)}
                  sub={`${S.worklist.scheduledFor} ${formatRecordedDay(a.scheduledStart)} · ${getProgram(a.programId)?.frLabel ?? a.programId}`}
                  onOpen={() => onOpenPatient(a.patientId)}
                >
                  <Button variant="quiet" onPress={() => void markContacted(a, 'reached')}>
                    <PhoneCall size={16} aria-hidden /> {S.worklist.contactReached}
                  </Button>
                  <Button variant="quiet" onPress={() => void markContacted(a, 'no-answer')}>
                    <PhoneOff size={16} aria-hidden /> {S.worklist.contactNoAnswer}
                  </Button>
                  {/* A patient checked in has come: only a visit still booked can be missed. */}
                  {mayMarkNoShow(a, nowLocalDateTimeIso()) ? (
                    <Button variant="quiet" onPress={() => void noShow(a)}>
                      <UserX size={16} aria-hidden /> {S.appointment.markNoShow}
                    </Button>
                  ) : null}
                </Row>
              ))}
              <More total={overdue.length} />
            </Section>
          ) : null}

          {agenda && toConfirm.length > 0 ? (
            <Section
              icon={<CalendarClock size={16} aria-hidden />}
              title={S.worklist.confirmTitle}
              hint={S.worklist.confirmHint}
            >
              {toConfirm.slice(0, MAX_ROWS).map((a) => (
                <Row
                  key={a.id}
                  patient={patients.get(a.patientId)}
                  sub={`${formatRecordedDay(a.scheduledStart)} ${formatTime(a.scheduledStart)} · ${getProgram(a.programId)?.frLabel ?? a.programId}`}
                  onOpen={() => onOpenPatient(a.patientId)}
                >
                  <Button variant="quiet" onPress={() => void markContacted(a, 'reached')}>
                    <PhoneCall size={16} aria-hidden /> {S.worklist.contactReached}
                  </Button>
                  <Button variant="quiet" onPress={() => void markContacted(a, 'no-answer')}>
                    <PhoneOff size={16} aria-hidden /> {S.worklist.contactNoAnswer}
                  </Button>
                </Row>
              ))}
              <More total={toConfirm.length} />
            </Section>
          ) : null}

          {billing && unpaid.length > 0 ? (
            <Section
              icon={<Receipt size={16} aria-hidden />}
              title={S.worklist.unpaidTitle}
              hint={S.worklist.unpaidHint}
            >
              {unpaid.slice(0, MAX_ROWS).map(({ invoice, balanceXof }) => (
                <Row
                  key={invoice.id}
                  patient={patients.get(invoice.patientId)}
                  sub={`${invoice.readableId} · ${S.worklist.balanceDue} ${money(balanceXof)}`}
                  onOpen={() =>
                    onOpenInvoice ? onOpenInvoice(invoice.id) : onOpenPatient(invoice.patientId)
                  }
                />
              ))}
              <More total={unpaid.length} />
            </Section>
          ) : null}
        </div>
      )}
    </Card>
  )
}

/**
 * Whom to call for young children who have no number of their own, by child. Only for the overdue
 * vaccinations, whose list stops at early childhood: an older child's appointment is not their
 * mother's to hear of from a list.
 */
async function mothersToCall(
  rt: AppRuntime,
  children: readonly Patient[],
): Promise<ReadonlyMap<string, Patient>> {
  const found = await Promise.all(
    children
      .filter((child) => !child.phone?.trim())
      .map(async (child) => ({ child, mother: await resolveMother(rt.repos, child) })),
  )
  return new Map(
    found.flatMap(({ child, mother }) =>
      mother?.phone?.trim() && !mother.deceasedBoolean ? [[child.id, mother] as const] : [],
    ),
  )
}

function Section({
  icon,
  title,
  hint,
  action,
  children,
}: {
  icon: ReactNode
  title: string
  hint: string
  action?: ReactNode
  children: ReactNode
}) {
  return (
    <section>
      <SectionHeading level="h3" icon={icon} title={title} description={hint} action={action} />
      <ul className="mt-2 flex flex-col">{children}</ul>
    </section>
  )
}

/** One person to follow up: who, at which number; the name opens the record, the actions trace the call. */
function Row({
  patient,
  mother,
  sub,
  onOpen,
  children,
}: {
  patient: Patient | undefined
  mother?: Patient
  sub: string
  onOpen: () => void
  children?: ReactNode
}) {
  return (
    <li className="flex flex-wrap items-center gap-x-4 gap-y-1 py-2">
      <div className="min-w-0 flex-1 basis-64">
        <button
          type="button"
          onClick={onOpen}
          className="text-left text-sm font-semibold break-words text-ink underline-offset-2 hover:underline"
        >
          {patient ? formatPatientName(patient) : S.agenda.unknownPatient}
        </button>
        {patient ? (
          <p className="text-sm break-words text-ink tabular-nums">
            {patientContactLine(patient, mother)}
          </p>
        ) : null}
        <p className="text-sm break-words text-muted">{sub}</p>
      </div>
      {children ? <div className="flex flex-wrap gap-1">{children}</div> : null}
    </li>
  )
}

function More({ total }: { total: number }) {
  if (total <= MAX_ROWS) return null
  return <li className="py-2 text-sm text-muted">{fmt(S.worklist.andMore, { n: total - MAX_ROWS })}</li>
}
