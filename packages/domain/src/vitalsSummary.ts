/**
 * Latest known vitals — shape only (domain, not repo). Field names are clinical-catalog
 * observation codes (French, §9).
 */
export interface PatientVitalsSummary {
  poids?: number
  taille?: number
  imc?: number
  taSystolique?: number
  taDiastolique?: number
  frequenceCardiaque?: number
  temperature?: number
  spo2?: number
  /** The most recent of the dates below. */
  recordedAt?: string
  /**
   * Per-field capture date — latest vitals need not share one visit. `imc` uses the visit of the
   * weight/height pair; `taSystolique` is the BP reading date.
   */
  takenAt?: Partial<Record<VitalSummaryField, string>>
  /**
   * Concept codes among the shown vitals that still have more than one active value on the visit
   * that supplied them (two workstations that had not synced). Empty or omitted means none.
   */
  concurrentConcepts?: string[]
}

/** The measured fields of the summary. */
export type VitalSummaryField = Exclude<
  keyof PatientVitalsSummary,
  'recordedAt' | 'takenAt' | 'concurrentConcepts'
>
