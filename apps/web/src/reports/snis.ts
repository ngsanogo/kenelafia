/**
 * Monthly SNIS aggregates + DHIS2 export.
 *
 * PURE, testable logic: from local encounters and observations, produces AGGREGATED indicators (no
 * nominative data ever leaves) and then a DHIS2 `dataValueSet` exportable as a file (deferred
 * transfer, DHIS2 import). 100% offline. The clinical indicators (thresholds, code mappings) are
 * indicative — TO BE VALIDATED by a supervisor/DHIS2. Clinical cutoffs are read from the SIGNED
 * content pack (see {@link anemiaBoundFrom}), never written as literals here.
 */
import { testPredicate } from '@/clinical/alerts'
import { thresholdsFor } from '@/clinical/registry'
import { applicableThresholds } from '@/clinical/thresholdScope'
import type { ThresholdDef, ThresholdPredicate } from '@/clinical/types'

export interface SnisEncounter {
  patientId: string
  typeText: string // encounter type label (e.g. « CPN1 »)
  date: string // periodStart (ISO or YYYY-MM-DD)
  finished: boolean
}

export interface SnisObservation {
  patientId: string
  conceptCode: string
  value: unknown
  date: string // effectiveDateTime (ISO or YYYY-MM-DD)
}

/**
 * Pre-resolved coded diagnosis (SSOT `exportableDiagnosisObservations` on the caller side: never a
 * superseded or entered-in-error diagnosis). The ICD-10 code comes from the operator's coding pack
 * and is a CANDIDATE as long as the clinical content is not validated — its release as morbidity is
 * gated by `discloseDiagnoses`.
 */
export interface SnisDiagnosis {
  icd10: string
  date: string // effectiveDateTime (ISO or YYYY-MM-DD)
}

export interface SnisInput {
  siteName: string
  periodStart: string // YYYY-MM-DD
  periodEnd: string
  orgUnit?: string // DHIS2 UID (deployment config)
  encounters: SnisEncounter[]
  observations: SnisObservation[]
  /** Pre-resolved coded diagnoses (ICD-10), for morbidity. Filtered by period inside the report. */
  diagnoses?: SnisDiagnosis[]
}

interface SnisIndicator {
  key: string
  label: string
  value: number
}

/** One morbidity row: number of cases (diagnosed contacts) for an ICD-10 code over the period. */
interface SnisMorbidityRow {
  icd10: string
  count: number
}

export interface SnisReport {
  siteName: string
  periodStart: string
  periodEnd: string
  period: string // DHIS2 period = YYYYMM (derived from periodStart)
  indicators: SnisIndicator[]
  /** Morbidity by ICD-10 (cases over the period), sorted by decreasing frequency. Empty if withheld. */
  morbidity: SnisMorbidityRow[]
  /** Number of diagnosis cases WITHHELD (barrier 1.9: unvalidated clinical content). 0 if released. */
  diagnosisCasesWithheld: number
  /**
   * True when no diagnosis answer carries an ICD-10 code — no coding pack — so morbidity cannot be
   * counted at all: an empty table would read as "no case", and nothing is being withheld.
   */
  morbidityNeedsCodingPack: boolean
}

/** Monthly DHIS2 period (YYYYMM) derived from a YYYY-MM-DD date. */
export function dhis2Period(date: string): string {
  return date.slice(0, 7).replace('-', '')
}

function cpnRank(typeText: string): number | null {
  const m = /^\s*CPN\s*0*(\d)/i.exec(typeText)
  return m ? Number(m[1]) : null
}

const HB_CONCEPT = 'taux-hemoglobine'
const LOWER_ABNORMAL_OPS = new Set<ThresholdPredicate['op']>(['<', '<='])

/**
 * The signed bound that DEFINES the anaemia indicator: the lower edge of the haemoglobin
 * reference interval (`class: 'normal'`) applicable to the ANC population. Reading it from
 * the pack — count AND label — means the SNIS row and the clinical alert can never quietly
 * disagree when a clinician re-signs the threshold.
 *
 * Deliberately STRICTER than `referenceBandFor(...).low`, and not a duplicate of it: that band is
 * an indicative chart aid and may widen to the `critical` bound when no `normal` edge exists. Here
 * that fallback would silently redefine "anaemia" as SEVERE anaemia (Hb < 7) in a statistic the
 * DHIS2 export ships label-free — the receiving instance would never see the change. So: `normal`
 * class only, and REFUSE (fail closed) when the pack carries no machine-evaluable
 * bound, rather than emit "0 anaemia cases" that really means "threshold unknown". Exported pure
 * over the threshold list so the refusal is provable with a fabricated pack.
 */
export function anemiaBoundFrom(thresholds: ThresholdDef[]): ThresholdPredicate {
  let mildest: ThresholdPredicate | undefined
  for (const t of applicableThresholds(thresholds, { pregnant: true })) {
    if (t.class !== 'normal' || !t.predicate || !LOWER_ABNORMAL_OPS.has(t.predicate.op)) continue
    if (mildest == null || t.predicate.value > mildest.value) mildest = t.predicate
  }
  if (!mildest) {
    throw new Error(
      'SNIS anaemia indicator: the signed pack carries no normal-class lower haemoglobin bound ' +
        '(refusing to fall back to the critical bound or a literal)',
    )
  }
  return mildest
}

function snisAnemiaBound(): ThresholdPredicate {
  return anemiaBoundFrom(thresholdsFor(HB_CONCEPT))
}

export function buildSnisReport(
  input: SnisInput,
  opts: {
    discloseDiagnoses?: boolean
    /** False when the catalogues carry no ICD-10 code (`diagnosisCodesSupplied()`). */
    diagnosisCodesSupplied?: boolean
  } = {},
): SnisReport {
  const start = input.periodStart
  const end = input.periodEnd
  const inRange = (date: string): boolean => {
    const d = date.slice(0, 10)
    return d >= start && d <= end
  }
  const inPeriod = input.encounters.filter((e) => e.finished && inRange(e.date))
  const cpn = inPeriod.map((e) => ({ ...e, rank: cpnRank(e.typeText) })).filter((e) => e.rank != null)

  // Women seen in ANC (CPN) over the period (deduplicated).
  const womenSeen = new Set(cpn.map((e) => e.patientId))

  // Contact count per ANC (CPN) rank.
  const rankCount = (r: number) => cpn.filter((e) => e.rank === r).length

  // What was measured or decided over the period, for the women seen in it: a referral or a screening
  // of an earlier pregnancy is not this month's activity. Deduplicated per patient.
  const obsOfSeen = input.observations.filter((o) => womenSeen.has(o.patientId) && inRange(o.date))
  const patientsWith = (pred: (o: SnisObservation) => boolean) =>
    new Set(obsOfSeen.filter(pred).map((o) => o.patientId)).size

  const hbValue = (o: SnisObservation) => (typeof o.value === 'number' ? o.value : Number(o.value))
  const anemiaBound = snisAnemiaBound()
  const anemie = new Set(
    obsOfSeen
      .filter(
        (o) =>
          o.conceptCode === HB_CONCEPT &&
          Number.isFinite(hbValue(o)) &&
          testPredicate(anemiaBound, hbValue(o)),
      )
      .map((o) => o.patientId),
  ).size

  // These labels stay FRENCH on purpose, against the English-only rule: their readers are the
  // French-speaking health administration that receives the export, not the app's end-user UI.
  // They are the product's own indicative wording, not an official nomenclature: before use they are
  // to be aligned with the target country's information system, so that a figure a district office
  // has to reconcile reads as it does on its own register.
  // `key` is the stable identifier; `label` is what the administration reads.
  const indicators: SnisIndicator[] = [
    // GENERAL activity (beyond ANC): every finished consultation of the period.
    { key: 'consultations_total', label: 'Consultations (total finalisées)', value: inPeriod.length },
    { key: 'cpn_contacts', label: 'Contacts CPN (total)', value: cpn.length },
    { key: 'cpn1', label: '1re CPN (CPN1)', value: rankCount(1) },
    { key: 'cpn2', label: 'CPN2', value: rankCount(2) },
    { key: 'cpn3', label: 'CPN3', value: rankCount(3) },
    { key: 'cpn4', label: 'CPN4 et +', value: cpn.filter((e) => (e.rank ?? 0) >= 4).length },
    { key: 'femmes_vues', label: 'Femmes vues (dédoublonnées)', value: womenSeen.size },
    {
      key: 'vih_depistees',
      label: 'Dépistées VIH',
      value: patientsWith((o) => o.conceptCode === 'serologie-vih' && o.value != null && o.value !== ''),
    },
    {
      key: 'anemie',
      label: `Anémie (Hb ${anemiaBound.op === '<=' ? '≤' : '<'} ${anemiaBound.value} g/dL)`,
      value: anemie,
    },
    {
      key: 'referees',
      label: 'Référées / évacuées',
      value: patientsWith((o) => o.conceptCode === 'reference-evacuation' && o.value === true),
    },
  ]

  // MORBIDITY by ICD-10 (the heart of the RMA): cases diagnosed over the period, per code — the
  // national reporting key is the ICD-10 code, so it needs the operator's coding pack. BARRIER 1.9
  // — as long as the clinical content is not validated, the ICD-10 codes are CANDIDATES and are NOT
  // reported to the ministry (irreversible release of an unreliable classification): we WITHHOLD them
  // and only record how many there were (see `diagnosisCasesWithheld`).
  const morbidityNeedsCodingPack = opts.diagnosisCodesSupplied === false
  const dxInPeriod = morbidityNeedsCodingPack
    ? []
    : (input.diagnoses ?? []).filter((d) => inRange(d.date))
  let morbidity: SnisMorbidityRow[] = []
  let diagnosisCasesWithheld = 0
  if (opts.discloseDiagnoses) {
    const byCode = new Map<string, number>()
    for (const d of dxInPeriod) byCode.set(d.icd10, (byCode.get(d.icd10) ?? 0) + 1)
    morbidity = [...byCode.entries()]
      .map(([icd10, count]) => ({ icd10, count }))
      // Deterministic sort: decreasing frequency, then increasing code.
      .sort((a, b) => b.count - a.count || (a.icd10 < b.icd10 ? -1 : a.icd10 > b.icd10 ? 1 : 0))
  } else {
    diagnosisCasesWithheld = dxInPeriod.length
  }

  return {
    siteName: input.siteName,
    periodStart: start,
    periodEnd: end,
    period: dhis2Period(start),
    indicators,
    morbidity,
    diagnosisCasesWithheld,
    morbidityNeedsCodingPack,
  }
}

interface Dhis2DataValue {
  dataElement: string
  value: string
}
export interface Dhis2DataValueSet {
  dataSet?: string
  period: string
  orgUnit?: string
  dataValues: Dhis2DataValue[]
}

/** Internal keys a report would emit as `dataElement` WITHOUT a DHIS2 mapping. */
export function unmappedDhis2Elements(
  report: SnisReport,
  elementMap?: Record<string, string>,
): string[] {
  const keys = [...report.indicators.map((i) => i.key), ...report.morbidity.map((m) => `dx_${m.icd10}`)]
  return keys.filter((k) => !elementMap?.[k])
}

/**
 * File name for the DHIS2 export. Carries the unmapped admission because the FILE outlives the
 * screen: the district office or DHIS2 administrator who opens it never saw the warning above the
 * export button.
 */
export function dhis2FileName(report: SnisReport, elementMap?: Record<string, string>): string {
  const suffix = unmappedDhis2Elements(report, elementMap).length > 0 ? '-unmapped' : ''
  return `snis-dhis2-${report.period}${suffix}.json`
}

/**
 * Converts an SNIS report into a DHIS2 `dataValueSet`. `elementMap` maps our indicator keys to DHIS2
 * dataElement UIDs (deployment-specific); without it, the internal key is used as-is. `dataSet`/`orgUnit`
 * = config.
 *
 * ⚠️ An unmapped key travels as `dataElement`, where a DHIS2 UID is expected. That fallback is kept —
 * no deployment has supplied a map yet, and refusing would leave no export at all — but it is no longer
 * SILENT: {@link unmappedDhis2Elements} names every key that went out unmapped, and `ui/settings/SnisPanel.tsx`
 * puts that count in front of the user and in the file name. `cpn_total` is not a UID and the receiving
 * instance will reject or, worse, silently mis-file it; the person clicking Export is the only one who
 * can tell that the file is a draft to be remapped, so they are the one who must be told.
 */
export function toDhis2DataValueSet(
  report: SnisReport,
  opts: { orgUnit?: string; dataSet?: string; elementMap?: Record<string, string> } = {},
): Dhis2DataValueSet {
  const map = opts.elementMap
  const dataValues: Dhis2DataValue[] = report.indicators.map((i) => ({
    dataElement: map?.[i.key] ?? i.key,
    value: String(i.value),
  }))
  // Morbidity: one dataValue per ICD-10 code, internal key `dx_<code>` (remappable to a dataElement +
  // "disease" category option combo specific to the DHIS2 deployment). Empty if diagnoses are withheld.
  for (const m of report.morbidity) {
    const key = `dx_${m.icd10}`
    dataValues.push({ dataElement: map?.[key] ?? key, value: String(m.count) })
  }
  return {
    dataSet: opts.dataSet,
    period: report.period,
    orgUnit: opts.orgUnit,
    dataValues,
  }
}
