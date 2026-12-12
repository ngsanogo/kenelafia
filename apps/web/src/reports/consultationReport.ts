import type { Encounter, Observation, Patient } from '@kenelafia/domain/entities'
import { localCodeOf } from '@kenelafia/domain/coding'
import { buildFlowsheet } from '@/clinical/flowsheet'
import { isClinicalContentApproved } from '@/clinical/contentTrust'
import { getProgram, programIdFromEncounterType } from '@/clinical/catalog'
import { getConcept } from '@/clinical/registry'
import { conceptLabel } from '@/clinical/conceptNames'
import { flattenFields } from '@/forms/engine'
import { birthLine } from '@/ui/patient/patientLabels'
import { formatRecordedDate } from '@/ui/agenda/agendaFormat'
import { S } from '@/i18n'
import { localCalendarDate } from '@/core/clock'

/**
 * Pure consultation report assembly via `buildFlowsheet` (SSOT for labels/coded values) — reproduces
 * what was entered, no new clinical assertion. `contentApproved` reflects the clinical pack status.
 */

export interface ReportField {
  label: string
  value: string
}

export interface ReportObservation {
  label: string
  unit?: string
  value: string
}

/** One electronic signature line (author or co-signatory) — presentational. */
export interface ReportSignatureLine {
  label: string
  name: string
  detail: string
  /** Professional number of the signatory, when the facility recorded one. */
  number?: string
}

/**
 * A letter's own block, frozen with it at signature: who it is for, and what the receiving
 * clinician must know before anything else. Each item is the chart's own wording, as it stood.
 */
export interface ReportLetter {
  purpose: 'referral' | 'counter-referral'
  recipient: string
  allergies: string[]
  treatments: string[]
  problems: string[]
}

export interface ConsultationReportData {
  title: string
  /**
   * Identity-block heading. Optional: a report signed before it existed has none in its frozen
   * snapshot.
   */
  patientHeading?: string
  identity: ReportField[]
  encounter: ReportField[]
  observations: ReportObservation[]
  practitionerName: string
  practitionerNumber?: string
  generatedAt: string // 'YYYY-MM-DD'
  /** Clinical content pack clinician-approved at print time. */
  contentApproved: boolean
  /** Narrative (signed report). Absent for on-the-fly preview. */
  narrative?: string
  /** Electronic signatures. Absent → handwritten signature line. */
  signatures?: ReportSignatureLine[]
  /** Signed-content integrity. `undefined` = unsigned preview. */
  integrityVerified?: boolean
  /** For the print audit when the live patient is still known. */
  patientId?: string
  /** A referral or counter-referral letter. Absent: a consultation report. */
  letter?: ReportLetter
}

export interface ConsultationReportInput {
  patient: Patient
  encounter: Encounter
  observations: Observation[]
  practitionerName: string
  practitionerNumber?: string
  at: string // generation date (ISO)
}

export function buildConsultationReport(input: ConsultationReportInput): ConsultationReportData {
  const { patient: p, encounter: e } = input
  // Single-visit flowsheet: GA label + entered measurements (SSOT for labels/coded values).
  const fs = buildFlowsheet([e], input.observations)
  const gaLabel = fs.columns[0]?.gaLabel

  const identity: ReportField[] = [
    { label: S.patient.readableId, value: p.readableId },
    { label: S.patient.family, value: p.family },
    { label: S.patient.given, value: p.given.join(' ') },
    { label: S.patient.birthDate, value: birthLine(p) },
    { label: S.patient.village, value: [p.village, p.commune].filter(Boolean).join(' / ') || '—' },
    { label: S.patient.phone, value: p.phone ?? '—' },
  ]

  const encounter: ReportField[] = [
    { label: S.documents.encounterType, value: e.type.text ?? '—' },
    { label: S.documents.encounterDate, value: formatRecordedDate(e.periodStart) },
  ]
  if (gaLabel) encounter.push({ label: S.documents.encounterGa, value: gaLabel })
  if (e.nextAppointmentDate) {
    encounter.push({
      label: S.documents.encounterNext,
      value: formatRecordedDate(e.nextAppointmentDate),
    })
  }

  // Visit form order (motive → history → exam → conclusion), not dictionary order.
  const order = formOrder(e)
  const rank = (code: string) => order.get(code) ?? Number.MAX_SAFE_INTEGER
  const observations: ReportObservation[] = fs.rows
    .map((row, i) => ({ row, i }))
    .sort((a, b) => rank(a.row.conceptCode) - rank(b.row.conceptCode) || a.i - b.i)
    .map(({ row }) => {
      // Full label: report is read away from the form (e.g. « CAT » alone is opaque).
      const concept = getConcept(row.conceptCode)
      return {
        label: concept ? conceptLabel(concept) : row.label,
        unit: row.unit,
        value: row.cells[0]?.display ?? '—',
      }
    })

  return {
    title: S.documents.consultationReport,
    patientHeading:
      p.gender === 'female' ? S.documents.sectionPatientFemale : S.documents.sectionPatient,
    identity,
    encounter,
    observations,
    practitionerName: input.practitionerName,
    practitionerNumber: input.practitionerNumber,
    generatedAt: localCalendarDate(input.at),
    contentApproved: isClinicalContentApproved(),
    patientId: p.id,
  }
}

/** Concept code → position in the visit programme form. Empty if programme unknown. */
function formOrder(e: Encounter): Map<string, number> {
  const typeCode = e.type.coding?.length ? localCodeOf(e.type) : undefined
  const program = typeCode ? getProgram(programIdFromEncounterType(typeCode)) : undefined
  const codes = program ? flattenFields(program.form).map((f) => f.conceptCode) : []
  const order = new Map<string, number>()
  codes.forEach((code, i) => {
    if (code && !order.has(code)) order.set(code, i)
  })
  return order
}
