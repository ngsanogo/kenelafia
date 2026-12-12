import type { Immunization, Patient } from '@kenelafia/domain/entities'
import { dueImmunizations, immunizationCoverage } from '@kenelafia/domain/immunization'
import { birthLine } from '@/ui/patient/patientLabels'
import { formatRecordedDate } from '@/ui/agenda/agendaFormat'
import { S, fmt } from '@/i18n'
import { localCalendarDate } from '@/core/clock'

interface VaccinationCarnetField {
  label: string
  value: string
}

interface VaccinationCarnetDoseRow {
  label: string
  doseNumber: string
  administeredOn: string
  lot: string
  status: string
}

interface VaccinationCarnetDueRow {
  label: string
  doseNumber: string
  dueOn: string
  overdue: boolean
}

export interface VaccinationCarnetData {
  siteName: string
  title: string
  identity: VaccinationCarnetField[]
  coverageLabel: string
  doses: VaccinationCarnetDoseRow[]
  due: VaccinationCarnetDueRow[]
  generatedAt: string
  /** For the print audit: which dossier left the room. */
  patientId: string
}

export interface VaccinationCarnetInput {
  siteName: string
  patient: Patient
  immunizations: readonly Immunization[]
  at: string
}

function statusLabel(status: Immunization['status']): string {
  if (status === 'completed') return S.immunization.administeredBadge
  if (status === 'not-done') return S.immunization.notGivenBadge
  return S.immunization.errorBadge
}

export function buildVaccinationCarnet(input: VaccinationCarnetInput): VaccinationCarnetData {
  const { patient: p, immunizations, at } = input
  // Local day of `at` (same as on-screen `todayLocalIso()`), not the UTC date prefix —
  // otherwise due/overdue can disagree with the panel near midnight.
  const asOf = localCalendarDate(at)
  const coverage = immunizationCoverage(p.birthDate, immunizations, asOf)
  const due = dueImmunizations(p.birthDate, immunizations, asOf)

  const identity: VaccinationCarnetField[] = [
    { label: S.patient.readableId, value: p.readableId },
    { label: S.patient.family, value: p.family },
    { label: S.patient.given, value: p.given.join(' ') },
    { label: S.patient.birthDate, value: birthLine(p) },
    { label: S.patient.village, value: [p.village, p.commune].filter(Boolean).join(' / ') || '—' },
    { label: S.patient.phone, value: p.phone ?? '—' },
  ]

  const doses: VaccinationCarnetDoseRow[] = [...immunizations]
    .filter((im) => im.status !== 'entered-in-error')
    .sort((a, b) =>
      a.administeredAt < b.administeredAt ? -1 : a.administeredAt > b.administeredAt ? 1 : 0,
    )
    .map((im) => ({
      label: im.label,
      doseNumber: im.doseNumber != null ? String(im.doseNumber) : '—',
      administeredOn: formatRecordedDate(im.administeredAt),
      lot: im.lotNumber?.trim() || '—',
      status: statusLabel(im.status),
    }))

  return {
    siteName: input.siteName,
    title: S.immunization.carnetTitle,
    identity,
    coverageLabel: fmt(S.immunization.coverageLabel, {
      settled: String(coverage.settled),
      due: String(coverage.due),
    }),
    doses,
    due: due.map((d) => ({
      label: d.label,
      doseNumber: String(d.doseNumber),
      dueOn: formatRecordedDate(d.dueDate),
      overdue: d.overdue,
    })),
    generatedAt: asOf,
    patientId: p.id,
  }
}
