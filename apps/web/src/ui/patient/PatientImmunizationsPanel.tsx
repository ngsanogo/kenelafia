import { useCallback, useId, useMemo, useRef, useState } from 'react'
import {
  AlertTriangle,
  Ban,
  Circle,
  CircleCheck,
  CircleX,
  Plus,
  Printer,
  Syringe,
  X,
} from 'lucide-react'
import {
  FIELD_CLASS,
  FIELD_LABEL_CLASS,
  TD_CLASS,
  TH_CLASS,
  TR_CLASS,
  Button,
  Card,
  NumberInput,
  Table,
} from '@/ui/common/primitives'
import { S, fmt } from '@/i18n'
import { todayLocalIso, nowIso } from '@/core/clock'
import { formatRecordedDate } from '@/ui/agenda/agendaFormat'
import { userFacingError } from '@/ui/common/errorMessage'
import { focusUnreadNumber } from '@/ui/common/typedNumber'
import { QueueBody } from '@/ui/common/QueueBody'
import { useLoadable } from '@/ui/common/useLoadable'
import type { AppRuntime } from '@/app/runtime'
import { loadSite } from '@/app/runtime'
import type { Session } from '@/auth/session'
import { sessionCan } from '@/auth/session'
import type { Patient } from '@kenelafia/domain/entities'
import { VACCINE_CATALOG } from '@kenelafia/domain/reference/vaccineCatalog'
import {
  childScheduleOutgrown,
  dueImmunizations,
  immunizationCoverage,
} from '@kenelafia/domain/immunization'
import {
  listPatientImmunizations,
  markImmunizationEnteredInError,
  recordImmunization,
  recordImmunizationNotGiven,
} from '@/repo/immunizations'
import { useConfirm } from '@/ui/common/ConfirmDialog'
import { buildVaccinationCarnet, type VaccinationCarnetData } from '@/reports/vaccinationCarnet'
import { PrintVaccinationCarnet } from '@/reports/PrintVaccinationCarnet'
import { ROW_ACTION_CLASS, StatusMark } from './registerParts'

/**
 * Immunisation booklet on the patient chart.
 *
 * Shows what was GIVEN (with its lot — the only key a recall can follow) and what is DUE.
 * `asOf` is injected rather than read from a clock inside the component, so the panel renders
 * deterministically in tests — the same discipline the pure schedule function follows.
 */
export function PatientImmunizationsPanel({
  rt,
  session,
  patient,
  asOf,
}: {
  rt: AppRuntime
  session: Session
  patient: Patient
  /** Reference day 'YYYY-MM-DD'. Defaults to today. */
  asOf?: string
}) {
  /*
   * `null` = still reading, `[]` = genuinely no dose recorded.
   *
   * `dueImmunizations` is a function of the doses already given, so an empty list while Dexie
   * loads would make every vaccine in the schedule appear due, several of them "overdue" — a fully
   * vaccinated child would render as unvaccinated for a beat, on the EPI screen. Everything derived
   * from `items` therefore waits for the read to settle rather than being computed from `[]`.
   *
   * In place, not through the global banner: a failed read that renders as "no dose recorded" is
   * the bug, and on this panel it would also render as "every vaccine overdue".
   */
  const loadImmunizations = useCallback(
    () => listPatientImmunizations(rt.db, rt.repos, patient.id),
    [rt, patient.id],
  )
  const { data: items, loadError, reload } = useLoadable(loadImmunizations)
  const [adding, setAdding] = useState(false)
  const [carnet, setCarnet] = useState<VaccinationCarnetData | null>(null)
  const [vaccineCode, setVaccineCode] = useState('')
  /** `NaN` while no dose number is given. */
  const [doseNumber, setDoseNumber] = useState(Number.NaN)
  const [lotNumber, setLotNumber] = useState('')
  const [expiryDate, setExpiryDate] = useState('')
  const [site, setSite] = useState('')
  const [notGivenReason, setNotGivenReason] = useState('')
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)
  const formRoot = useRef<HTMLDivElement>(null)
  /** A failed "entered in error" correction, said beside the history it applies to. */
  const [historyError, setHistoryError] = useState<string | null>(null)
  const confirm = useConfirm()

  const canWrite = sessionCan(session, 'clinical:write')
  const canRead = sessionCan(session, 'clinical:read')
  const today = asOf ?? todayLocalIso()

  const loading = items === null
  // Memoised, not `items ?? []` inline: a fresh `[]` on every render makes it a new dependency
  // every render, so the two schedule computations below would re-run on each paint.
  const loaded = useMemo(() => items ?? [], [items])
  const due = useMemo(
    () => dueImmunizations(patient.birthDate, loaded, today),
    [patient.birthDate, loaded, today],
  )
  const coverage = useMemo(
    () => immunizationCoverage(patient.birthDate, loaded, today),
    [patient.birthDate, loaded, today],
  )
  // Past every catch-up limit the child calendar has nothing to say: "0 dose(s) sur 0" would read
  // as a fault, so the panel says the calendar no longer applies.
  const outgrown = childScheduleOutgrown(patient.birthDate, today)

  async function openCarnet() {
    if (items == null) return
    const siteRow = await loadSite(rt.db)
    setCarnet(
      buildVaccinationCarnet({
        siteName: siteRow?.name ?? '',
        patient,
        immunizations: items,
        at: nowIso(),
      }),
    )
  }

  /**
   * Retract a dose recorded by mistake (wrong patient, wrong vaccine): it stops counting towards the
   * schedule and stays on the booklet as "entered in error", never deleted — the audit trail keeps
   * what was written and who corrected it.
   */
  async function markEnteredInError(immunizationId: string) {
    if (!(await confirm({ message: S.immunization.markErrorConfirm, danger: true }))) return
    setHistoryError(null)
    try {
      await markImmunizationEnteredInError(rt.db, rt.repos, immunizationId, session.ctx)
      await reload()
    } catch (err) {
      setHistoryError(userFacingError(err, S.immunization.markErrorFailed))
    }
  }

  function resetForm() {
    setAdding(false)
    setVaccineCode('')
    setDoseNumber(Number.NaN)
    setLotNumber('')
    setExpiryDate('')
    setSite('')
    setNotGivenReason('')
    setError('')
  }

  /** Pre-fills the form from a due line — the commonest gesture in an EPI session. */
  function startFromDue(code: string, dose: number) {
    setAdding(true)
    setVaccineCode(code)
    setDoseNumber(dose)
    setError('')
  }

  async function save(given: boolean) {
    if (!vaccineCode) {
      setError(S.immunization.unknownVaccine)
      return
    }
    // A dose number the field could not read stays on screen with its reason; nothing is recorded.
    if (focusUnreadNumber(formRoot.current)) return
    const dose = Number.isFinite(doseNumber) ? doseNumber : undefined
    setSaving(true)
    try {
      if (given) {
        await recordImmunization(
          rt.db,
          rt.repos,
          {
            patientId: patient.id,
            vaccineCode,
            doseNumber: dose,
            lotNumber: lotNumber.trim() || undefined,
            expiryDate: expiryDate.trim() || undefined,
            site: site.trim() || undefined,
          },
          session.ctx,
        )
      } else {
        await recordImmunizationNotGiven(
          rt.db,
          rt.repos,
          {
            patientId: patient.id,
            vaccineCode,
            doseNumber: dose,
            reason: notGivenReason.trim(),
          },
          session.ctx,
        )
      }
      resetForm()
      await reload()
    } catch (e) {
      setError(userFacingError(e))
    } finally {
      setSaving(false)
    }
  }

  return (
    <Card
      title={S.immunization.panelTitle}
      icon={<Syringe size={16} />}
      description={S.immunization.panelHint}
      action={
        <div className="flex flex-wrap items-center gap-2">
          {canRead && !loading && !loadError ? (
            <Button variant="secondary" onPress={() => void openCarnet()}>
              <Printer size={16} aria-hidden /> {S.immunization.printCarnet}
            </Button>
          ) : null}
          {canWrite && !adding ? (
            <Button variant="secondary" onPress={() => setAdding(true)}>
              <Plus size={16} aria-hidden /> {S.immunization.addBtn}
            </Button>
          ) : null}
        </div>
      }
      bodyClassName="flex flex-col gap-4"
    >
      {/* A coverage ratio computed from an unread list is a clinical claim we cannot make.
          On a failed read the alert below is the message; "loading" would contradict it. */}
      {loading ? (
        <div className="h-4 w-48 animate-pulse rounded-sm bg-fill" aria-hidden />
      ) : loadError ? null : outgrown && coverage.due === 0 ? (
        <p className="text-sm text-muted">{S.immunization.scheduleOutgrown}</p>
      ) : (
        <p className="text-sm text-ink tabular-nums">
          {fmt(S.immunization.coverageLabel, {
            settled: String(coverage.settled),
            due: String(coverage.due),
          })}
        </p>
      )}

      {adding ? (
        <div ref={formRoot} className="flex max-w-2xl flex-col gap-4">
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="flex flex-col gap-2">
              <label className={FIELD_LABEL_CLASS} htmlFor="immunization-vaccine">
                {S.immunization.vaccineLabel}
              </label>
              <select
                id="immunization-vaccine"
                className={FIELD_CLASS}
                value={vaccineCode}
                onChange={(e) => setVaccineCode(e.target.value)}
              >
                <option value="">—</option>
                {VACCINE_CATALOG.map((v) => (
                  <option key={v.code} value={v.code}>
                    {v.label}
                  </option>
                ))}
              </select>
            </div>
            <NumberInput
              label={S.immunization.doseNumberLabel}
              value={doseNumber}
              onChange={setDoseNumber}
              minValue={1}
            />
            <div className="flex flex-col gap-2">
              <label className={FIELD_LABEL_CLASS} htmlFor="immunization-lot">
                {S.immunization.lotLabel}
              </label>
              <input
                id="immunization-lot"
                className={FIELD_CLASS}
                placeholder={S.immunization.lotPlaceholder}
                value={lotNumber}
                onChange={(e) => setLotNumber(e.target.value)}
              />
              <p className="text-sm text-muted">{S.immunization.lotHint}</p>
            </div>
            <div className="flex flex-col gap-2">
              <label className={FIELD_LABEL_CLASS} htmlFor="immunization-expiry">
                {S.immunization.expiryLabel}
              </label>
              <input
                id="immunization-expiry"
                className={FIELD_CLASS}
                value={expiryDate}
                onChange={(e) => setExpiryDate(e.target.value)}
              />
            </div>
          </div>

          <div className="flex flex-col gap-2">
            <label className={FIELD_LABEL_CLASS} htmlFor="immunization-site">
              {S.immunization.siteLabel}
            </label>
            <input
              id="immunization-site"
              className={FIELD_CLASS}
              placeholder={S.immunization.sitePlaceholder}
              value={site}
              onChange={(e) => setSite(e.target.value)}
            />
          </div>

          <div className="flex flex-col gap-2">
            <label className={FIELD_LABEL_CLASS} htmlFor="immunization-not-given">
              {S.immunization.notGivenReasonLabel}
            </label>
            <input
              id="immunization-not-given"
              className={FIELD_CLASS}
              placeholder={S.immunization.notGivenReasonPlaceholder}
              value={notGivenReason}
              onChange={(e) => setNotGivenReason(e.target.value)}
            />
          </div>

          {error ? (
            <p role="alert" className="text-sm text-alert">
              {error}
            </p>
          ) : null}

          <div className="flex flex-wrap gap-2">
            <Button onPress={() => void save(true)} isDisabled={!vaccineCode || saving}>
              {S.immunization.saveBtn}
            </Button>
            {/* A refusal or a stock-out needs its reason: without one there is nothing to read back. */}
            <Button
              variant="secondary"
              onPress={() => void save(false)}
              isDisabled={!vaccineCode || notGivenReason.trim() === '' || saving}
            >
              {S.immunization.notGivenBtn}
            </Button>
            <Button variant="quiet" onPress={resetForm}>
              <X size={16} aria-hidden /> {S.immunization.cancelBtn}
            </Button>
          </div>
        </div>
      ) : null}

      <section className="flex flex-col gap-2">
        <h3 className="text-sm font-semibold text-ink">{S.immunization.dueTitle}</h3>
        {loading || loadError ? null : due.length === 0 ? (
          <p className="text-sm text-muted">{S.immunization.dueNone}</p>
        ) : (
          <Table caption={S.immunization.dueTitle} captionHidden>
            <thead>
              <tr>
                <th className={TH_CLASS}>{S.immunization.vaccineLabel}</th>
                <th className={TH_CLASS}>{S.immunization.carnetDueCol}</th>
                <th className={TH_CLASS}>{S.immunization.carnetStatusCol}</th>
                {canWrite ? (
                  <th className={TH_CLASS}>
                    <span className="sr-only">{S.common.columnActions}</span>
                  </th>
                ) : null}
              </tr>
            </thead>
            <tbody>
              {due.map((d) => (
                <DueRow
                  key={`${d.vaccineCode}#${d.doseNumber}`}
                  label={`${d.label} · ${d.contactLabel}`}
                  dueDate={d.dueDate}
                  overdue={d.overdue}
                  onRecord={canWrite ? () => startFromDue(d.vaccineCode, d.doseNumber) : undefined}
                />
              ))}
            </tbody>
          </Table>
        )}
      </section>

      <section className="flex flex-col gap-2">
        <h3 className="text-sm font-semibold text-ink">{S.immunization.carnetGivenTitle}</h3>
        <QueueBody
          loading={loading}
          loadError={loadError}
          empty={loaded.length === 0}
          emptyMessage={S.immunization.empty}
          skeletonRows={2}
        >
          {historyError ? (
            <p role="alert" className="text-sm text-alert">
              {historyError}
            </p>
          ) : null}
          <Table caption={S.immunization.carnetGivenTitle} captionHidden>
            <thead>
              <tr>
                <th className={TH_CLASS}>{S.immunization.vaccineLabel}</th>
                <th className={`${TH_CLASS} text-right`}>{S.immunization.doseNumberLabel}</th>
                <th className={TH_CLASS}>{S.immunization.carnetDateCol}</th>
                <th className={TH_CLASS}>{S.immunization.lotLabel}</th>
                <th className={TH_CLASS}>{S.immunization.carnetStatusCol}</th>
                {canWrite ? (
                  <th className={TH_CLASS}>
                    <span className="sr-only">{S.common.columnActions}</span>
                  </th>
                ) : null}
              </tr>
            </thead>
            <tbody>
              {loaded.map((im) => {
                const retracted = im.status === 'entered-in-error'
                return (
                  <tr key={im.id} className={TR_CLASS}>
                    <td className={TD_CLASS}>
                      <span className={retracted ? 'text-muted line-through' : 'font-medium text-ink'}>
                        {im.label}
                      </span>
                    </td>
                    <td className={`${TD_CLASS} text-right tabular-nums`}>{im.doseNumber ?? ''}</td>
                    <td className={`${TD_CLASS} whitespace-nowrap tabular-nums text-muted`}>
                      {formatRecordedDate(im.administeredAt)}
                    </td>
                    <td className={`${TD_CLASS} tabular-nums`}>{im.lotNumber ?? ''}</td>
                    <td className={TD_CLASS}>
                      {im.status === 'not-done' ? (
                        <StatusMark icon={Ban} tone="warn">
                          {S.immunization.notGivenBadge}
                          {im.notGivenReason ? ` — ${im.notGivenReason}` : ''}
                        </StatusMark>
                      ) : retracted ? (
                        <StatusMark icon={CircleX} tone="muted">
                          {S.immunization.errorBadge}
                        </StatusMark>
                      ) : (
                        <StatusMark icon={CircleCheck} tone="muted">
                          {S.immunization.administeredBadge}
                        </StatusMark>
                      )}
                    </td>
                    {canWrite ? (
                      <td className={`${TD_CLASS} text-right`}>
                        {!retracted ? (
                          <Button
                            variant="quiet"
                            className={ROW_ACTION_CLASS}
                            onPress={() => void markEnteredInError(im.id)}
                          >
                            {S.immunization.markError}
                          </Button>
                        ) : null}
                      </td>
                    ) : null}
                  </tr>
                )
              })}
            </tbody>
          </Table>
        </QueueBody>
      </section>
      {carnet ? <PrintVaccinationCarnet data={carnet} onClose={() => setCarnet(null)} /> : null}
    </Card>
  )
}

/** A dose the schedule expects. Recording it starts the form pre-filled — the commonest EPI gesture. */
function DueRow({
  label,
  dueDate,
  overdue,
  onRecord,
}: {
  label: string
  dueDate: string
  overdue: boolean
  onRecord?: () => void
}) {
  const labelId = useId()
  return (
    <tr className={TR_CLASS}>
      <td id={labelId} className={`${TD_CLASS} text-ink`}>
        {label}
      </td>
      <td className={`${TD_CLASS} whitespace-nowrap tabular-nums text-muted`}>
        {formatRecordedDate(dueDate)}
      </td>
      <td className={`${TD_CLASS} whitespace-nowrap`}>
        {overdue ? (
          <StatusMark icon={AlertTriangle} tone="warn">
            {S.immunization.overdueBadge}
          </StatusMark>
        ) : (
          <StatusMark icon={Circle} tone="muted">
            {S.immunization.dueBadge}
          </StatusMark>
        )}
      </td>
      {onRecord ? (
        <td className={`${TD_CLASS} text-right`}>
          <Button
            variant="quiet"
            className={ROW_ACTION_CLASS}
            onPress={onRecord}
            aria-describedby={labelId}
          >
            {S.immunization.addBtn}
          </Button>
        </td>
      ) : null}
    </tr>
  )
}
