import { AlertTriangle, Plus, Trash2 } from 'lucide-react'
import { Button, IconButton } from '@/ui/common/primitives'
import { S } from '@/i18n'
import type { DoseUnit, MedicationRoute } from '@kenelafia/domain/entities'
import {
  DOSE_UNITS,
  type DraftLine,
  doseUnitLabel,
  draftDose,
  emptyLine,
  lineState,
} from '@/ui/screens/prescriptionForm'
import { CELL, GROW, LINE_GRID, LineField, oneLine } from './lineUi'

/** Lines editor: one grid for the heads and every line, so the columns align. */
export function PrescriptionLinesEditor({
  lines,
  onChange,
}: {
  lines: DraftLine[]
  onChange: (lines: DraftLine[]) => void
}) {
  function setLine(index: number, patch: Partial<DraftLine>) {
    onChange(lines.map((l, i) => (i === index ? { ...l, ...patch } : l)))
  }
  function removeLine(index: number) {
    onChange(lines.filter((_, i) => i !== index))
  }

  return (
    <section aria-labelledby="rx-lines-title" className="flex flex-col gap-2">
      <h3 id="rx-lines-title" className="text-base font-semibold text-ink">
        {S.prescription.linesTitle}
      </h3>
      {lines.length > 0 ? (
        <>
          <div
            aria-hidden
            className={`${LINE_GRID} hidden border-b border-line pb-2 text-xs text-muted md:grid`}
          >
            <span />
            <span>{S.prescription.medication}</span>
            <span>{S.prescription.dosage}</span>
            <span>{S.prescription.route}</span>
            <span>{S.prescription.frequency}</span>
            <span>{S.prescription.duration}</span>
            <span>{S.prescription.quantity}</span>
            <span />
          </div>
          <ol className="flex flex-col">
            {lines.map((l, i) => {
              const incomplete = lineState(l) === 'incomplete'
              const doseInvalid = draftDose(l) === 'invalid'
              return (
                <li key={i} className={`${LINE_GRID} items-start py-3`}>
                  <span className="pt-2 text-sm font-semibold text-muted tabular-nums">{i + 1}.</span>
                  <LineField label={S.prescription.medication}>
                    <textarea
                      rows={1}
                      value={l.label}
                      onChange={(e) => setLine(i, { label: oneLine(e.target.value) })}
                      placeholder={S.prescription.medicationPlaceholder}
                      className={`${CELL} ${GROW} font-semibold`}
                    />
                  </LineField>
                  <LineField label={S.prescription.dosage}>
                    <textarea
                      rows={1}
                      value={l.dosage}
                      onChange={(e) => setLine(i, { dosage: oneLine(e.target.value) })}
                      placeholder={S.prescription.dosagePlaceholder}
                      aria-invalid={incomplete && l.dosage.trim() === '' ? true : undefined}
                      className={`${CELL} ${GROW}`}
                    />
                  </LineField>
                  <LineField label={S.prescription.route}>
                    <select
                      value={l.route}
                      onChange={(e) => setLine(i, { route: e.target.value as MedicationRoute | '' })}
                      className={CELL}
                    >
                      <option value="">{S.prescription.routeNone}</option>
                      {(Object.keys(S.prescription.routes) as MedicationRoute[]).map((r) => (
                        <option key={r} value={r}>
                          {S.prescription.routes[r]}
                        </option>
                      ))}
                    </select>
                  </LineField>
                  <LineField label={S.prescription.frequency}>
                    <textarea
                      rows={1}
                      value={l.frequency}
                      onChange={(e) => setLine(i, { frequency: oneLine(e.target.value) })}
                      placeholder={S.prescription.frequencyPlaceholder}
                      className={`${CELL} ${GROW}`}
                    />
                  </LineField>
                  <LineField label={S.prescription.duration}>
                    <input
                      type="text"
                      inputMode="numeric"
                      value={l.durationDays}
                      onChange={(e) => setLine(i, { durationDays: e.target.value })}
                      className={`${CELL} tabular-nums`}
                    />
                  </LineField>
                  <LineField label={S.prescription.quantity}>
                    <input
                      type="text"
                      inputMode="numeric"
                      value={l.quantity}
                      onChange={(e) => setLine(i, { quantity: e.target.value })}
                      className={`${CELL} tabular-nums`}
                    />
                  </LineField>
                  <IconButton label={S.prescription.removeLine} onPress={() => removeLine(i)}>
                    <Trash2 size={16} aria-hidden />
                  </IconButton>
                  <div className="md:col-span-4 md:col-start-2">
                    <LineField label={S.prescription.instructions}>
                      <textarea
                        rows={1}
                        value={l.instructions}
                        onChange={(e) => setLine(i, { instructions: oneLine(e.target.value) })}
                        placeholder={S.prescription.instructionsPlaceholder}
                        className={`${CELL} ${GROW}`}
                      />
                    </LineField>
                  </div>
                  <label className="flex min-h-10 items-center gap-2 self-end text-sm text-ink md:col-span-3">
                    <input
                      type="checkbox"
                      checked={l.asNeeded === true}
                      onChange={(e) => setLine(i, { asNeeded: e.target.checked ? true : undefined })}
                      className="size-4 accent-ink"
                    />
                    {S.prescription.asNeeded}
                  </label>
                  <DoseFields line={l} invalid={doseInvalid} onChange={(patch) => setLine(i, patch)} />
                  {incomplete ? (
                    <p className="flex items-start gap-1 text-sm text-warn md:col-span-7 md:col-start-2">
                      <span className="flex h-5 shrink-0 items-center">
                        <AlertTriangle size={16} aria-hidden />
                      </span>
                      {doseInvalid ? S.prescription.dose.incomplete : S.prescription.lineIncomplete}
                    </p>
                  ) : null}
                </li>
              )
            })}
          </ol>
        </>
      ) : (
        <p className="text-sm text-muted">{S.prescription.noLines}</p>
      )}
      <div>
        <Button onPress={() => onChange([...lines, emptyLine()])}>
          <Plus size={16} aria-hidden /> {S.prescription.addFreeLine}
        </Button>
      </div>
    </section>
  )
}

/**
 * The posology as numbers, beside the free text: amount per take, its unit, takes per day, and on an
 * "as needed" line its reason. Optional; the dose check reads it first (§7: typed, never suggested).
 */
function DoseFields({
  line,
  invalid,
  onChange,
}: {
  line: DraftLine
  invalid: boolean
  onChange: (patch: Partial<DraftLine>) => void
}) {
  const D = S.prescription.dose
  const asNeeded = line.asNeeded === true
  return (
    <fieldset className="flex flex-wrap items-end gap-x-3 gap-y-2 md:col-span-6 md:col-start-2">
      <legend className="sr-only">{D.label}</legend>
      {/* The legend names the group for a screen reader; this is its visible twin. */}
      <span aria-hidden className="self-center text-xs text-muted" title={D.hint}>
        {D.label}
      </span>
      <label className="flex flex-col gap-1">
        <span className="sr-only">{D.amount}</span>
        <input
          type="text"
          inputMode="decimal"
          value={line.doseAmount}
          onChange={(e) => onChange({ doseAmount: e.target.value })}
          placeholder={D.amount}
          aria-invalid={invalid && line.doseAmount.trim() === '' ? true : undefined}
          className={`${CELL} w-28 tabular-nums`}
        />
      </label>
      <label className="flex flex-col gap-1">
        <span className="sr-only">{D.unit}</span>
        <select
          value={line.doseUnit}
          onChange={(e) => onChange({ doseUnit: e.target.value as DoseUnit })}
          className={CELL}
        >
          {DOSE_UNITS.map((u) => (
            <option key={u} value={u}>
              {doseUnitLabel(u, line.form, 2)}
            </option>
          ))}
        </select>
      </label>
      <span aria-hidden className="self-center text-sm text-muted">
        {D.times}
      </span>
      <label className="flex flex-col gap-1">
        <span className="sr-only">{asNeeded ? D.timesPerDayAsNeeded : D.timesPerDay}</span>
        <input
          type="text"
          inputMode="numeric"
          value={line.timesPerDay}
          onChange={(e) => onChange({ timesPerDay: e.target.value })}
          placeholder={asNeeded ? D.timesPerDayAsNeeded : D.timesPerDay}
          aria-invalid={invalid && line.timesPerDay.trim() === '' ? true : undefined}
          className={`${CELL} w-40 tabular-nums`}
        />
      </label>
      <span className="self-center text-sm text-muted">{D.perDay}</span>
      {asNeeded ? (
        <label className="flex min-w-48 flex-1 flex-col gap-1">
          <span className="sr-only">{S.prescription.asNeededReason}</span>
          <input
            type="text"
            value={line.asNeededReason}
            onChange={(e) => onChange({ asNeededReason: e.target.value })}
            placeholder={`${S.prescription.asNeededReason} — ${S.prescription.asNeededReasonPlaceholder}`}
            className={CELL}
          />
        </label>
      ) : null}
    </fieldset>
  )
}
