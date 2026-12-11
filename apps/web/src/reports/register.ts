import type { Encounter, Patient, Pregnancy } from '@kenelafia/domain/entities'
import { pregnancySummary } from '@/repo/pregnancy'
import { formatAge } from '@/ui/patient/patientLabels'
import { answerLabel } from '@/clinical/registry'
import { localCalendarDate } from '@/core/clock'
import { programIdFromEncounterType } from '@/clinical/catalog'
import { localCodeOf } from '@kenelafia/domain/coding'

/**
 * Periodic antenatal (CPN) register of a health centre — the product's own indicative columns, chosen
 * from what an antenatal visit records. Not an official register: TO BE ALIGNED with the register
 * of the target country.
 */

interface RegisterRow {
  readableId: string
  name: string
  age: string
  village?: string
  lmp?: string
  ga?: string
  visits: string // ex. « CPN1, CPN2 »
  gravida?: number
  para?: number
  hb?: string
  vih?: string
  reference?: boolean
}

export interface RegisterData {
  siteName: string
  periodStart: string
  periodEnd: string
  generatedAt: string
  rows: RegisterRow[]
}

export interface RegisterInput {
  siteName: string
  periodStart: string
  periodEnd: string
  patients: Patient[]
  pregnancies: Pregnancy[]
  encounters: Encounter[]
  observations: { patientId: string; conceptCode: string; value: unknown }[]
  at: string
}

export function buildRegister(input: RegisterInput): RegisterData {
  const { periodStart, periodEnd } = input
  // Antenatal visits only — not every closed consultation in the period.
  const encInPeriod = input.encounters.filter(
    (e) =>
      e.periodStart.slice(0, 10) >= periodStart &&
      e.periodStart.slice(0, 10) <= periodEnd &&
      e.status === 'finished' &&
      isAntenatalVisit(e),
  )
  const patientIds = new Set(encInPeriod.map((e) => e.patientId))
  const obsByPatient = new Map<string, Map<string, unknown>>()
  for (const o of input.observations) {
    if (!obsByPatient.has(o.patientId)) obsByPatient.set(o.patientId, new Map())
    obsByPatient.get(o.patientId)!.set(o.conceptCode, o.value)
  }

  const rows: RegisterRow[] = []
  for (const pid of patientIds) {
    const patient = input.patients.find((p) => p.id === pid)
    if (!patient) continue
    const preg =
      input.pregnancies.find((p) => p.patientId === pid && p.status === 'ongoing') ??
      input.pregnancies
        .filter((p) => p.patientId === pid)
        .sort((a, b) => (b.lmp ?? '').localeCompare(a.lmp ?? ''))[0]
    const visits = encInPeriod
      .filter((e) => e.patientId === pid)
      .map((e) => e.type.text)
      .join(', ')
    const obs = obsByPatient.get(pid)
    const summary = preg ? pregnancySummary(preg, input.at) : null
    rows.push({
      readableId: patient.readableId,
      name: `${patient.family} ${patient.given.join(' ')}`,
      age: formatAge(patient.birthDate, patient.birthDateEstimated),
      village: patient.village,
      lmp: preg?.lmp,
      ga: summary?.ga?.label,
      visits,
      gravida: preg?.gravida,
      para: preg?.para,
      hb: obs?.get('taux-hemoglobine') != null ? String(obs.get('taux-hemoglobine')) : undefined,
      vih:
        typeof obs?.get('serologie-vih') === 'string'
          ? answerLabel('VS_RESULTAT_SEROLOGIE', obs.get('serologie-vih') as string)
          : undefined,
      reference: obs?.get('reference-evacuation') === true,
    })
  }
  rows.sort((a, b) => a.name.localeCompare(b.name, 'fr'))
  return {
    siteName: input.siteName,
    periodStart,
    periodEnd,
    generatedAt: localCalendarDate(input.at),
    rows,
  }
}

/** A CPN visit, by its local encounter-type code (or, for a type without coding, its label). */
function isAntenatalVisit(encounter: Encounter): boolean {
  const code = encounter.type.coding?.length ? localCodeOf(encounter.type) : encounter.type.text
  return programIdFromEncounterType(code) === 'cpn'
}
