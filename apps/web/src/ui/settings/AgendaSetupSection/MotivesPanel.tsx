import { useCallback, useState, type FormEvent } from 'react'
import { ArrowDown, ArrowUp } from 'lucide-react'
import type { MotiveAudience, Tariff, User, VisitMotive } from '@kenelafia/domain/entities'
import type { AppRuntime } from '@/app/runtime'
import { sessionCan, type Session } from '@/auth/session'
import { listClinicians } from '@/auth/practitioners'
import { S } from '@/i18n'
import { listTariffs } from '@/repo/billing'
import { seedStartupMotivesAndTariffs } from '@/agenda/startupAgenda'
import { appointmentTypeLabel } from '@/ui/appointment/appointmentLabels'
import {
  createMotive,
  listMotives,
  moveMotive,
  setMotiveActive,
  updateMotive,
  type MotiveInput,
} from '@/repo/visitMotives'
import {
  Alert,
  Button,
  Field,
  IconButton,
  ModalShell,
  NativeSelect,
  Table,
  TD_CLASS,
  TH_CLASS,
  TR_CLASS,
} from '@/ui/common/primitives'
import { useLoadable } from '@/ui/common/useLoadable'
import { LoadErrorCard } from '@/ui/common/LoadErrorCard'
import { userFacingError } from '@/ui/common/errorMessage'
import { useMoney } from '@/ui/common/money'

// ── Motives ─────────────────────────────────────────────────────────────────────────────────────

interface MotivesData {
  motives: VisitMotive[]
  practitioners: User[]
  tariffs: Tariff[]
}

function audienceLabel(audience: MotiveAudience): string {
  if (audience === 'public') return S.agendaSetup.audiencePublic
  if (audience === 'returning') return S.agendaSetup.audienceReturning
  return S.agendaSetup.audienceStaff
}

export function MotivesPanel({ rt, session }: { rt: AppRuntime; session: Session }) {
  const canReadTariffs = sessionCan(session, 'billing:read')
  const load = useCallback(async (): Promise<MotivesData> => {
    const [motives, practitioners, tariffs] = await Promise.all([
      listMotives(rt.repos, { includeArchived: true }),
      listClinicians(rt),
      canReadTariffs ? listTariffs(rt.db, rt.repos) : Promise.resolve([]),
    ])
    return { motives, practitioners, tariffs }
  }, [rt, canReadTariffs])
  const { data, loadError, reload } = useLoadable(load)
  const [editing, setEditing] = useState<VisitMotive | 'new' | null>(null)
  const [error, setError] = useState<string | null>(null)

  async function act(work: () => Promise<unknown>) {
    setError(null)
    try {
      await work()
      await reload()
    } catch (err) {
      setError(userFacingError(err))
    }
  }

  const names = new Map((data?.practitioners ?? []).map((p) => [p.id, p.name]))
  const active = data?.motives.filter((m) => m.active) ?? []

  return (
    <section className="flex flex-col gap-4" aria-labelledby="agenda-motives-title">
      <div className="flex flex-wrap items-baseline justify-between gap-3">
        <h3 id="agenda-motives-title" className="text-base font-semibold text-ink">
          {S.agendaSetup.motivesTitle}
        </h3>
        <div className="flex flex-wrap gap-2">
          {data && (data.motives.length === 0 || data.motives.every((m) => !m.tariffId)) ? (
            <Button
              onPress={() =>
                void act(() =>
                  seedStartupMotivesAndTariffs(rt.db, rt.repos, session.ctx, appointmentTypeLabel, {
                    priceMotives:
                      sessionCan(session, 'billing:manage') && sessionCan(session, 'billing:tariffs'),
                  }).then(() => undefined),
                )
              }
            >
              {S.agendaSetup.motivesStandard}
            </Button>
          ) : null}
          <Button variant="secondary" onPress={() => setEditing('new')}>
            {S.agendaSetup.motivesNew}
          </Button>
        </div>
      </div>
      {loadError ? <LoadErrorCard message={loadError} onRetry={() => void reload()} /> : null}
      {error ? <Alert tone="error">{error}</Alert> : null}
      {data && data.motives.length === 0 ? (
        <p className="text-muted">{S.agendaSetup.motivesEmpty}</p>
      ) : null}
      {data && data.motives.length > 0 ? (
        <Table caption={S.agendaSetup.motivesTitle} captionHidden>
          <thead>
            <tr>
              <th scope="col" className={TH_CLASS}>
                {S.agendaSetup.motiveColumn}
              </th>
              <th scope="col" className={TH_CLASS}>
                {S.agendaSetup.durationColumn}
              </th>
              <th scope="col" className={TH_CLASS}>
                {S.agendaSetup.audienceColumn}
              </th>
              <th scope="col" className={TH_CLASS}>
                {S.agendaSetup.practitionersColumn}
              </th>
              <th scope="col" className={TH_CLASS}>
                {S.agendaSetup.actionsColumn}
              </th>
            </tr>
          </thead>
          <tbody>
            {data.motives.map((motive) => {
              const position = active.findIndex((m) => m.id === motive.id)
              return (
                <tr key={motive.id} className={TR_CLASS}>
                  <td className={`${TD_CLASS} ${motive.active ? 'text-ink' : 'text-muted'}`}>
                    {motive.label}
                    {motive.active ? null : (
                      <span className="block text-sm">{S.agendaSetup.archived}</span>
                    )}
                  </td>
                  <td className={`${TD_CLASS} tabular-nums`}>
                    {S.appointment.durationMinutes(motive.durationMinutes)}
                  </td>
                  <td className={TD_CLASS}>{audienceLabel(motive.audience)}</td>
                  <td className={TD_CLASS}>
                    {motive.practitionerIds?.length
                      ? motive.practitionerIds.map((id) => names.get(id) ?? id).join(', ')
                      : S.agendaSetup.allPractitioners}
                  </td>
                  <td className={TD_CLASS}>
                    <div className="flex flex-wrap items-center gap-1">
                      <Button variant="quiet" onPress={() => setEditing(motive)}>
                        {S.agendaSetup.edit}
                      </Button>
                      {motive.active ? (
                        <>
                          <IconButton
                            label={`${S.agendaSetup.moveUp} — ${motive.label}`}
                            isDisabled={position <= 0}
                            onPress={() =>
                              void act(() => moveMotive(rt.repos, motive.id, -1, session.ctx))
                            }
                          >
                            <ArrowUp size={16} aria-hidden />
                          </IconButton>
                          <IconButton
                            label={`${S.agendaSetup.moveDown} — ${motive.label}`}
                            isDisabled={position === active.length - 1}
                            onPress={() =>
                              void act(() => moveMotive(rt.repos, motive.id, 1, session.ctx))
                            }
                          >
                            <ArrowDown size={16} aria-hidden />
                          </IconButton>
                        </>
                      ) : null}
                      <Button
                        variant="quiet"
                        onPress={() =>
                          void act(() =>
                            setMotiveActive(rt.repos, motive.id, !motive.active, session.ctx),
                          )
                        }
                      >
                        {motive.active ? S.agendaSetup.archive : S.agendaSetup.restore}
                      </Button>
                    </div>
                  </td>
                </tr>
              )
            })}
          </tbody>
        </Table>
      ) : null}
      {editing && data ? (
        <MotiveFormModal
          motive={editing === 'new' ? null : editing}
          practitioners={data.practitioners}
          tariffs={data.tariffs}
          onClose={() => setEditing(null)}
          onSave={async (input) => {
            if (editing === 'new') await createMotive(rt.repos, input, session.ctx)
            else await updateMotive(rt.repos, editing.id, input, session.ctx)
            setEditing(null)
            await reload()
          }}
        />
      ) : null}
    </section>
  )
}

const MOTIVE_DURATIONS = Array.from({ length: 48 }, (_, i) => (i + 1) * 5)

function MotiveFormModal({
  motive,
  practitioners,
  tariffs,
  onClose,
  onSave,
}: {
  motive: VisitMotive | null
  practitioners: readonly User[]
  tariffs: readonly Tariff[]
  onClose: () => void
  onSave: (input: MotiveInput) => Promise<void>
}) {
  const money = useMoney()
  const [label, setLabel] = useState(motive?.label ?? '')
  const [durationMinutes, setDurationMinutes] = useState(motive?.durationMinutes ?? 20)
  const [audience, setAudience] = useState<MotiveAudience>(motive?.audience ?? 'public')
  const [practitionerIds, setPractitionerIds] = useState<string[]>(motive?.practitionerIds ?? [])
  const [instructions, setInstructions] = useState(motive?.instructions ?? '')
  const [tariffId, setTariffId] = useState(motive?.tariffId ?? '')
  const [sensitive, setSensitive] = useState(motive?.sensitive ?? false)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  async function submit(event: FormEvent) {
    event.preventDefault()
    if (!label.trim()) return setError(S.agendaSetup.labelRequired)
    setBusy(true)
    setError(null)
    try {
      await onSave({
        label,
        durationMinutes,
        audience,
        practitionerIds,
        instructions,
        tariffId,
        sensitive,
      })
    } catch (err) {
      setError(userFacingError(err))
      setBusy(false)
    }
  }

  return (
    <ModalShell
      onClose={onClose}
      title={motive ? S.agendaSetup.motiveFormEdit : S.agendaSetup.motiveFormNew}
      size="lg"
    >
      <form onSubmit={(e) => void submit(e)} className="flex flex-col gap-4">
        <Field
          label={S.agendaSetup.label}
          description={S.agendaSetup.labelHint}
          value={label}
          onChange={setLabel}
          isRequired
          validationBehavior="aria"
          autoFocus
        />
        <div className="grid gap-4 sm:grid-cols-2">
          <NativeSelect
            label={S.agendaSetup.duration}
            value={String(durationMinutes)}
            onChange={(e) => setDurationMinutes(Number(e.target.value))}
          >
            {MOTIVE_DURATIONS.map((m) => (
              <option key={m} value={m}>
                {S.appointment.durationMinutes(m)}
              </option>
            ))}
          </NativeSelect>
          <NativeSelect
            label={S.agendaSetup.audience}
            value={audience}
            onChange={(e) => setAudience(e.target.value as MotiveAudience)}
          >
            {(['public', 'returning', 'staff'] as const).map((value) => (
              <option key={value} value={value}>
                {audienceLabel(value)}
              </option>
            ))}
          </NativeSelect>
        </div>
        {practitioners.length > 1 ? (
          <fieldset className="flex flex-col gap-2">
            <legend className="text-sm font-medium text-ink">{S.agendaSetup.practitioners}</legend>
            <p className="text-sm text-muted">{S.agendaSetup.practitionersHint}</p>
            {practitioners.map((p) => (
              <label key={p.id} className="flex items-center gap-2 text-ink">
                <input
                  type="checkbox"
                  className="h-4 w-4 accent-ink"
                  checked={practitionerIds.includes(p.id)}
                  onChange={(e) =>
                    setPractitionerIds((ids) =>
                      e.target.checked ? [...ids, p.id] : ids.filter((id) => id !== p.id),
                    )
                  }
                />
                {p.name}
              </label>
            ))}
          </fieldset>
        ) : null}
        <label className="flex flex-col gap-2">
          <span className="text-sm font-medium text-ink">{S.agendaSetup.instructions}</span>
          <span className="text-sm text-muted">{S.agendaSetup.instructionsHint}</span>
          <textarea
            value={instructions}
            onChange={(e) => setInstructions(e.target.value)}
            rows={3}
            maxLength={500}
            className="rounded-md border-b border-edge bg-fill px-3 py-2 text-base text-ink"
          />
        </label>
        {tariffs.length > 0 ? (
          <NativeSelect
            label={S.agendaSetup.tariff}
            value={tariffId}
            onChange={(e) => setTariffId(e.target.value)}
          >
            <option value="">{S.agendaSetup.noTariff}</option>
            {tariffs.map((t) => (
              <option key={t.id} value={t.id}>
                {t.label} — {money(t.priceXof)}
              </option>
            ))}
          </NativeSelect>
        ) : null}
        <label className="flex items-start gap-2 text-ink">
          <input
            type="checkbox"
            className="mt-1 h-4 w-4 accent-ink"
            checked={sensitive}
            onChange={(e) => setSensitive(e.target.checked)}
          />
          <span>
            {S.agendaSetup.sensitive}
            <span className="block text-sm text-muted">{S.agendaSetup.sensitiveHint}</span>
          </span>
        </label>
        {error ? <Alert tone="error">{error}</Alert> : null}
        <div className="flex gap-2 border-t border-line pt-4">
          <Button type="submit" variant="primary" isPending={busy}>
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
