import type { Encounter, Observation, Patient, Pregnancy } from '@kenelafia/domain/entities'
import { pregnancySummary } from '@/repo/pregnancy'
import { formatAge, formatPatientName } from '@/ui/patient/patientLabels'
import { formatRecordedDate } from '@/ui/agenda/agendaFormat'
import { gestationalAgeLabel, measureText } from '@/clinical/measureText'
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

/** What the register reads of a measure. */
type RegisterMeasure = Pick<
  Observation,
  'patientId' | 'pregnancyId' | 'conceptCode' | 'value' | 'status' | 'effectiveDateTime'
>

export interface RegisterInput {
  siteName: string
  periodStart: string
  periodEnd: string
  patients: Patient[]
  pregnancies: Pregnancy[]
  encounters: Encounter[]
  observations: RegisterMeasure[]
  at: string
}

/**
 * The pregnancy a visit followed. A visit that names none falls back on the ongoing one, then on the
 * latest: a register printed later must not show the pregnancy that came after.
 */
function pregnancyOf(visit: Encounter, pregnancies: readonly Pregnancy[]): Pregnancy | undefined {
  const theirs = pregnancies.filter((p) => p.patientId === visit.patientId)
  return (
    theirs.find((p) => p.id === visit.pregnancyId) ??
    theirs.find((p) => p.status === 'ongoing') ??
    theirs.sort((a, b) => (b.lmp ?? '').localeCompare(a.lmp ?? ''))[0]
  )
}

/**
 * A woman's measures the register may show, oldest first: those of the pregnancy on her line and
 * those of the period, none taken after it. A value of an earlier pregnancy is not this one's.
 */
function measuresFor(
  theirs: readonly RegisterMeasure[],
  pregnancy: Pregnancy | undefined,
  { periodStart, periodEnd }: RegisterInput,
): RegisterMeasure[] {
  return theirs
    .filter((o) => {
      const day = o.effectiveDateTime.slice(0, 10)
      if (o.status === 'entered-in-error' || day > periodEnd) return false
      return day >= periodStart || (pregnancy !== undefined && o.pregnancyId === pregnancy.id)
    })
    .sort((a, b) => (a.effectiveDateTime < b.effectiveDateTime ? -1 : 1))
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
  const obsByPatient = new Map<string, RegisterMeasure[]>()
  for (const o of input.observations) {
    const theirs = obsByPatient.get(o.patientId)
    if (theirs) theirs.push(o)
    else obsByPatient.set(o.patientId, [o])
  }

  const rows: RegisterRow[] = []
  for (const pid of patientIds) {
    const patient = input.patients.find((p) => p.id === pid)
    if (!patient) continue
    const visits = encInPeriod
      .filter((e) => e.patientId === pid)
      .sort((a, b) => (a.periodStart < b.periodStart ? -1 : 1))
    const lastVisit = visits[visits.length - 1]
    const preg = pregnancyOf(lastVisit, input.pregnancies)
    const measures = measuresFor(obsByPatient.get(pid) ?? [], preg, input)
    const latest = (code: string) => measures.filter((o) => o.conceptCode === code).at(-1)?.value
    const hb = latest('taux-hemoglobine')
    const hivResult = latest('serologie-vih')
    // Her age and the pregnancy's as they were at her last visit of the period, not on the day the
    // register is printed.
    const summary = preg ? pregnancySummary(preg, lastVisit.periodStart) : null
    rows.push({
      readableId: patient.readableId,
      name: formatPatientName(patient),
      age: formatAge(patient.birthDate, patient.birthDateEstimated, new Date(lastVisit.periodStart)),
      village: patient.village,
      lmp: preg?.lmp && formatRecordedDate(preg.lmp),
      ga: summary?.ga ? gestationalAgeLabel(summary.ga.totalDays) : undefined,
      visits: visits.map((e) => e.type.text).join(', '),
      gravida: preg?.gravida,
      para: preg?.para,
      hb: typeof hb === 'number' ? measureText(hb) : undefined,
      vih: typeof hivResult === 'string' ? answerLabel('VS_RESULTAT_SEROLOGIE', hivResult) : undefined,
      // Referred during the period, whatever a later visit answers.
      reference: measures.some(
        (o) =>
          o.conceptCode === 'reference-evacuation' &&
          o.value === true &&
          o.effectiveDateTime.slice(0, 10) >= periodStart,
      ),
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
