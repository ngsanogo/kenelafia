import type { Pregnancy } from '@kenelafia/domain/entities'
import type { OmopClinicalFactInput } from './clinicalFacts'

/**
 * Pregnancy fact namespace in the warehouse: `observation_source_value` carries "PREG|<field>".
 * Warehouse ETL then resolves to standard concepts (gravidity, parity, delivery mode…), without
 * guessing a `concept_id` we do not know here.
 */
export const PREGNANCY_OBSERVATION_PREFIX = 'PREG'

/**
 * Projects structured pregnancy facts (GPA, delivery mode/outcome) into OMOP observations.
 *
 * §5: never export `deliveryNotes` (narrative), nor `lmp`/`edd` as VALUES — an unshifted
 * date-value vs the shifted event date would reveal the patient's secret shift.
 */
export function projectPregnancyFacts(pregnancies: Pregnancy[]): OmopClinicalFactInput[] {
  const facts: OmopClinicalFactInput[] = []

  for (const p of pregnancies) {
    // GPA dated from LMP (only reliable anchor). No date → omit rather than invent one for shifting.
    const historyDate = p.lmp?.slice(0, 10)
    if (historyDate) {
      pushNumber(facts, p, historyDate, 'gravida', p.gravida)
      pushNumber(facts, p, historyDate, 'para', p.para)
      pushNumber(facts, p, historyDate, 'abortions', p.abortions)
      pushNumber(facts, p, historyDate, 'stillbirths', p.stillbirths)
      pushNumber(facts, p, historyDate, 'livingChildren', p.livingChildren)
      pushNumber(facts, p, historyDate, 'termBirths', p.termBirths)
      pushNumber(facts, p, historyDate, 'pretermBirths', p.pretermBirths)
      pushNumber(facts, p, historyDate, 'fetuses', p.fetuses)
      if (p.priorCesarean != null) {
        pushString(facts, p, historyDate, 'priorCesarean', p.priorCesarean ? 'true' : 'false')
      }
    }

    // Outcome dated from delivery.
    const deliveryDate = p.deliveryDate?.slice(0, 10)
    if (deliveryDate) {
      if (p.deliveryMode) pushString(facts, p, deliveryDate, 'deliveryMode', p.deliveryMode)
      if (p.deliveryOutcome) {
        pushString(facts, p, deliveryDate, 'deliveryOutcome', p.deliveryOutcome)
      }
      pushString(facts, p, deliveryDate, 'status', p.status)
    }
  }
  return facts
}

function sourceValue(field: string): string {
  return `${PREGNANCY_OBSERVATION_PREFIX}|${field}`
}

function pushNumber(
  out: OmopClinicalFactInput[],
  p: Pregnancy,
  date: string,
  field: string,
  value: number | undefined,
): void {
  if (value == null || !Number.isFinite(value)) return
  const code = sourceValue(field)
  out.push({
    sourceId: `pregnancy:${p.id}#${field}`,
    startDate: date,
    conceptCode: code,
    // Counts → `observation`, not `measurement` (warehouse domain distinction).
    domain: 'observation',
    valueAsNumber: value,
    valueAsString: null,
    unitSource: null,
    sourceCode: code,
  })
}

function pushString(
  out: OmopClinicalFactInput[],
  p: Pregnancy,
  date: string,
  field: string,
  value: string,
): void {
  const code = sourceValue(field)
  out.push({
    sourceId: `pregnancy:${p.id}#${field}`,
    startDate: date,
    conceptCode: code,
    domain: 'observation',
    valueAsNumber: null,
    valueAsString: value,
    unitSource: null,
    sourceCode: code,
  })
}
