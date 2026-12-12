import type { Encounter, Observation, Patient, Pregnancy } from '@kenelafia/domain/entities'
import { buildFlowsheet, type Flowsheet } from '@/clinical/flowsheet'
import { pregnancySummary } from '@/repo/pregnancy'
import { birthLine } from '@/ui/patient/patientLabels'
import { formatRecordedDate } from '@/ui/agenda/agendaFormat'
import { gestationalAgeLabel } from '@/clinical/measureText'
import { S } from '@/i18n'
import { localCalendarDate } from '@/core/clock'

/**
 * Offline printable ANC (CPN) booklet assembly (flowsheet + pregnancy summary — no ad hoc
 * recomputation). Layout (fields, columns) must be VALIDATED BY A CLINICIAN / SUPERVISOR against
 * the national format.
 */

interface ReportDef {
  id: string
  title: string
}

const REPORTS: readonly ReportDef[] = [{ id: 'carnet-cpn', title: S.carnet.title }]

interface CarnetField {
  label: string
  value: string
}

export interface CarnetData {
  siteName: string
  title: string
  identity: CarnetField[]
  pregnancy: CarnetField[]
  flowsheet: Flowsheet
  generatedAt: string // 'YYYY-MM-DD'
  /** For the print audit: which dossier left the room. */
  patientId: string
}

export interface CarnetInput {
  siteName: string
  patient: Patient
  pregnancy: Pregnancy
  encounters: Encounter[]
  observations: Observation[]
  at: string // reference date (ISO)
}

export function buildCarnet(input: CarnetInput): CarnetData {
  const { patient: p, pregnancy: pg, at } = input
  const summary = pregnancySummary(pg, at)

  const identity: CarnetField[] = [
    { label: S.patient.readableId, value: p.readableId },
    { label: S.patient.family, value: p.family },
    { label: S.patient.given, value: p.given.join(' ') },
    { label: S.patient.birthDate, value: birthLine(p) },
    { label: S.patient.village, value: [p.village, p.commune].filter(Boolean).join(' / ') || '—' },
    { label: S.patient.phone, value: p.phone ?? '—' },
  ]

  const pregnancy: CarnetField[] = [
    { label: S.pregnancy.lmp, value: pg.lmp ? formatRecordedDate(pg.lmp) : '—' },
    { label: S.pregnancy.edd, value: pg.edd ? formatRecordedDate(pg.edd) : '—' },
    { label: S.pregnancy.ga, value: summary.ga ? gestationalAgeLabel(summary.ga.totalDays) : '—' },
    {
      label: `${S.pregnancy.gravida} / ${S.pregnancy.para}`,
      value: `${pg.gravida ?? '—'} / ${pg.para ?? '—'}`,
    },
  ]

  return {
    siteName: input.siteName,
    title: REPORTS[0].title,
    identity,
    pregnancy,
    flowsheet: buildFlowsheet(input.encounters, input.observations),
    generatedAt: localCalendarDate(at),
    patientId: p.id,
  }
}
