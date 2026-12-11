import { useCallback, useState, type FormEvent } from 'react'
import {
  AGENDA_STEPS,
  isHhMm,
  SPECIALTIES,
  type IsoWeekday,
  type WeeklyRange,
} from '@kenelafia/api-contract'
import type { PractitionerAgenda, User } from '@kenelafia/domain/entities'
import type { AppRuntime } from '@/app/runtime'
import type { Session } from '@/auth/session'
import { listClinicians } from '@/auth/practitioners'
import { S } from '@/i18n'
import {
  defaultAgendaSettings,
  listAgendas,
  saveAgenda,
  type AgendaSettings,
} from '@/repo/practitionerAgendas'
import { Alert, Button, Field, ModalShell, NativeSelect } from '@/ui/common/primitives'
import { useLoadable } from '@/ui/common/useLoadable'
import { LoadErrorCard } from '@/ui/common/LoadErrorCard'
import { userFacingError } from '@/ui/common/errorMessage'

// ── Clinicians' hours ───────────────────────────────────────────────────────────────────────────

const WEEKDAYS: readonly IsoWeekday[] = [1, 2, 3, 4, 5, 6, 7]

function weekSummary(weekly: readonly WeeklyRange[]): string {
  return WEEKDAYS.map((day) => {
    const ranges = weekly.filter((r) => r.weekday === day).sort((a, b) => a.start.localeCompare(b.start))
    if (ranges.length === 0) return null
    return `${S.agendaSetup.weekdayShort(day)} ${ranges.map((r) => `${r.start}–${r.end}`).join(', ')}`
  })
    .filter((line): line is string => line !== null)
    .join(' · ')
}

export function HoursPanel({ rt, session }: { rt: AppRuntime; session: Session }) {
  const load = useCallback(async () => {
    const [practitioners, agendas] = await Promise.all([listClinicians(rt), listAgendas(rt.repos)])
    return { practitioners, agendas }
  }, [rt])
  const { data, loadError, reload } = useLoadable(load)
  const [editing, setEditing] = useState<User | null>(null)

  return (
    <section className="flex flex-col gap-4" aria-labelledby="agenda-hours-title">
      <h3 id="agenda-hours-title" className="text-base font-semibold text-ink">
        {S.agendaSetup.hoursTitle}
      </h3>
      <p className="text-muted">{S.agendaSetup.hoursIntro}</p>
      {loadError ? <LoadErrorCard message={loadError} onRetry={() => void reload()} /> : null}
      {data && data.practitioners.length === 0 ? (
        <p className="text-muted">{S.agendaSetup.noPractitioners}</p>
      ) : null}
      {data && data.practitioners.length > 0 ? (
        <ul className="flex flex-col divide-y divide-line">
          {data.practitioners.map((p) => {
            const agenda = data.agendas.get(p.id)
            return (
              <li key={p.id} className="flex flex-wrap items-start justify-between gap-3 py-3">
                <div className="min-w-0">
                  <p className="font-medium text-ink">{p.name}</p>
                  <p className="text-sm text-muted">
                    {agenda ? weekSummary(agenda.weekly) || S.agendaSetup.closed : S.agendaSetup.noHours}
                  </p>
                  {agenda ? (
                    <p className="text-sm text-ink">
                      {agenda.onlineBookable ? S.agendaSetup.onlineYes : S.agendaSetup.onlineNo}
                    </p>
                  ) : null}
                </div>
                <Button variant="secondary" onPress={() => setEditing(p)}>
                  {S.agendaSetup.hoursEdit}
                </Button>
              </li>
            )
          })}
        </ul>
      ) : null}
      {editing && data ? (
        <AgendaFormModal
          practitioner={editing}
          agenda={data.agendas.get(editing.id) ?? null}
          onClose={() => setEditing(null)}
          onSave={async (settings) => {
            await saveAgenda(rt.repos, editing.id, settings, session.ctx)
            setEditing(null)
            await reload()
          }}
        />
      ) : null}
    </section>
  )
}

function AgendaFormModal({
  practitioner,
  agenda,
  onClose,
  onSave,
}: {
  practitioner: User
  agenda: PractitionerAgenda | null
  onClose: () => void
  onSave: (settings: AgendaSettings) => Promise<void>
}) {
  const initial = agenda ?? defaultAgendaSettings()
  const [onlineBookable, setOnlineBookable] = useState(initial.onlineBookable)
  const [acceptsNewPatients, setAcceptsNewPatients] = useState(initial.acceptsNewPatients)
  const [specialty, setSpecialty] = useState(initial.specialty ?? '')
  const [stepMinutes, setStepMinutes] = useState(initial.stepMinutes)
  const [presentation, setPresentation] = useState(initial.presentation ?? '')
  const [weekly, setWeekly] = useState<WeeklyRange[]>(initial.weekly.map((r) => ({ ...r })))
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const invalid = weekly.some((r) => !isHhMm(r.start) || !isHhMm(r.end) || r.start >= r.end)

  function setRange(index: number, patch: Partial<WeeklyRange>) {
    setWeekly((ranges) => ranges.map((r, i) => (i === index ? { ...r, ...patch } : r)))
  }

  async function submit(event: FormEvent) {
    event.preventDefault()
    if (invalid) return setError(S.agendaSetup.rangeInvalid)
    setBusy(true)
    setError(null)
    try {
      await onSave({ onlineBookable, acceptsNewPatients, specialty, stepMinutes, presentation, weekly })
    } catch (err) {
      setError(userFacingError(err))
      setBusy(false)
    }
  }

  return (
    <ModalShell onClose={onClose} title={S.agendaSetup.hoursFormTitle(practitioner.name)} size="lg">
      <form onSubmit={(e) => void submit(e)} className="flex flex-col gap-5">
        <div className="flex flex-col gap-2">
          <label className="flex items-center gap-2 text-ink">
            <input
              type="checkbox"
              className="h-4 w-4 accent-ink"
              checked={onlineBookable}
              onChange={(e) => setOnlineBookable(e.target.checked)}
            />
            {S.agendaSetup.onlineBookable}
          </label>
          <label className="flex items-center gap-2 text-ink">
            <input
              type="checkbox"
              className="h-4 w-4 accent-ink"
              checked={acceptsNewPatients}
              onChange={(e) => setAcceptsNewPatients(e.target.checked)}
            />
            {S.agendaSetup.acceptsNewPatients}
          </label>
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          <NativeSelect
            label={S.agendaSetup.specialty}
            value={specialty}
            onChange={(e) => setSpecialty(e.target.value)}
          >
            <option value="">{S.agendaSetup.noSpecialty}</option>
            {SPECIALTIES.map((code) => (
              <option key={code} value={code}>
                {S.specialty[code]}
              </option>
            ))}
          </NativeSelect>
          <NativeSelect
            label={S.agendaSetup.step}
            value={String(stepMinutes)}
            onChange={(e) => setStepMinutes(Number(e.target.value))}
          >
            {AGENDA_STEPS.map((m) => (
              <option key={m} value={m}>
                {S.agendaSetup.stepMinutes(m)}
              </option>
            ))}
          </NativeSelect>
        </div>
        <fieldset className="flex flex-col gap-3">
          <legend className="text-sm font-medium text-ink">{S.agendaSetup.hoursTitle}</legend>
          {WEEKDAYS.map((day) => (
            <div key={day} className="flex flex-col gap-2 border-b border-line pb-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-medium text-ink">{S.agendaSetup.weekday(day)}</span>
                <Button
                  variant="quiet"
                  onPress={() =>
                    setWeekly((ranges) => [...ranges, { weekday: day, start: '08:00', end: '12:00' }])
                  }
                >
                  {S.agendaSetup.addRange}
                </Button>
              </div>
              {weekly.map((range, index) =>
                range.weekday === day ? (
                  <div key={index} className="flex flex-wrap items-end gap-3">
                    <Field
                      label={S.agendaSetup.rangeFrom}
                      type="time"
                      value={range.start}
                      onChange={(value) => setRange(index, { start: value })}
                    />
                    <Field
                      label={S.agendaSetup.rangeTo}
                      type="time"
                      value={range.end}
                      onChange={(value) => setRange(index, { end: value })}
                    />
                    <Button
                      variant="quiet"
                      onPress={() => setWeekly((ranges) => ranges.filter((_, i) => i !== index))}
                    >
                      {S.agendaSetup.removeRange(S.agendaSetup.weekday(day))}
                    </Button>
                  </div>
                ) : null,
              )}
              {weekly.some((r) => r.weekday === day) ? null : (
                <p className="text-sm text-muted">{S.agendaSetup.closed}</p>
              )}
            </div>
          ))}
        </fieldset>
        <label className="flex flex-col gap-2">
          <span className="text-sm font-medium text-ink">{S.agendaSetup.presentation}</span>
          <span className="text-sm text-muted">{S.agendaSetup.presentationHint}</span>
          <textarea
            value={presentation}
            onChange={(e) => setPresentation(e.target.value)}
            rows={3}
            maxLength={600}
            className="rounded-md border-b border-edge bg-fill px-3 py-2 text-base text-ink"
          />
        </label>
        {invalid ? <Alert tone="warn">{S.agendaSetup.rangeInvalid}</Alert> : null}
        {error ? <Alert tone="error">{error}</Alert> : null}
        <div className="flex gap-2 border-t border-line pt-4">
          <Button type="submit" variant="primary" isPending={busy} isDisabled={invalid}>
            {S.common.save}
          </Button>
          <Button variant="secondary" onPress={onClose}>
            {S.common.cancel}
          </Button>
        </div>
      </form>
    </ModalShell>
  )
}
