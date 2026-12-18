import type { ReactNode } from 'react'
import { AlertTriangle, CircleSlash, GitMerge, HeartPulse, UserRound, UserRoundX } from 'lucide-react'
import { S } from '@/i18n'
import type { Patient } from '@kenelafia/domain/entities'
import { patientHeaderFlags, type PatientFlag } from '@kenelafia/domain/patientDisplay'
import { formatDisplayReadableId } from '@kenelafia/domain/identity'
import { formatPatientName, genderLabel, patientAgeLine } from './patientLabels'
import { coverageShortLabel } from './coverageLabels'

/**
 * Shared patient identity band (name, sex, age, id, care flags). Sticky by default; `children`
 * adds a screen-specific line under identity.
 */
export function PatientIdentityBanner({
  patient,
  hasOngoingPregnancy,
  activeAllergyCount,
  actions,
  sticky = true,
  headingLevel = 'h1',
  children,
}: {
  patient: Patient
  hasOngoingPregnancy: boolean
  activeAllergyCount: number
  actions?: ReactNode
  sticky?: boolean
  /** The band names the patient in the page's h1; shown inside another page (a gallery), an h2. */
  headingLevel?: 'h1' | 'h2'
  children?: ReactNode
}) {
  const Heading = headingLevel
  return (
    <section
      aria-label={S.patient.identityBand}
      className={`border-b border-line bg-page py-4 ${sticky ? 'sticky top-14 z-20 lg:top-0' : ''}`}
    >
      <div className="flex flex-wrap items-start gap-x-6 gap-y-3">
        {/* The identity keeps 16rem before the buttons may sit beside it; on a narrow screen they
            go under it instead of squeezing the name a word a line. */}
        <div className="min-w-0 flex-1 basis-64">
          <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
            <Heading className="text-lg font-semibold break-words text-ink">
              {formatPatientName(patient)}
            </Heading>
            {patient.mergedInto ? (
              <span className="inline-flex items-center gap-1 text-sm text-muted">
                <GitMerge size={14} aria-hidden /> {S.patient.mergedBadge}
              </span>
            ) : null}
          </div>
          <p className="mt-1 text-sm text-muted">
            {genderLabel(patient.gender)}, {patientAgeLine(patient)},{' '}
            <span className="tabular-nums">
              {formatDisplayReadableId(patient.readableId, patient.provisionalIdentity)}
            </span>
          </p>
          <PatientFlags
            patient={patient}
            hasOngoingPregnancy={hasOngoingPregnancy}
            activeAllergyCount={activeAllergyCount}
          />
          {children}
        </div>
        {actions ? <div className="flex min-w-0 flex-wrap items-center gap-2">{actions}</div> : null}
      </div>
    </section>
  )
}

function PatientFlags({
  patient,
  hasOngoingPregnancy,
  activeAllergyCount,
}: {
  patient: Patient
  hasOngoingPregnancy: boolean
  activeAllergyCount: number
}) {
  const flags = patientHeaderFlags(patient, hasOngoingPregnancy, activeAllergyCount)
  if (flags.length === 0) return null
  return (
    <ul className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-sm">
      {flags.map((f) => (
        <li key={f}>
          <Flag
            flag={f}
            coverageLabel={patient.coverage ? coverageShortLabel(patient.coverage) : undefined}
          />
        </li>
      ))}
    </ul>
  )
}

const FLAG_STYLE: Record<PatientFlag, string> = {
  'provisional-identity': 'font-semibold text-warn',
  deceased: 'font-semibold text-ink',
  inactive: 'text-muted',
  pregnancy: 'font-semibold text-ink',
  allergy: 'font-semibold text-alert',
  coverage: 'text-muted',
}

const FLAG_ICON: Partial<Record<PatientFlag, typeof UserRound>> = {
  'provisional-identity': UserRoundX,
  deceased: UserRound,
  inactive: CircleSlash,
  pregnancy: HeartPulse,
  allergy: AlertTriangle,
}

const FLAG_LABEL: Record<Exclude<PatientFlag, 'coverage'>, () => string> = {
  'provisional-identity': () => S.patient.flagProvisionalIdentity,
  deceased: () => S.patient.flagDeceased,
  inactive: () => S.patient.flagInactive,
  pregnancy: () => S.patient.flagPregnancy,
  allergy: () => S.patient.flagAllergy,
}

function Flag({ flag, coverageLabel }: { flag: PatientFlag; coverageLabel?: string }) {
  const Icon = FLAG_ICON[flag]
  const label = flag === 'coverage' ? (coverageLabel ?? '') : FLAG_LABEL[flag]()
  return (
    <span className={`inline-flex items-center gap-1 ${FLAG_STYLE[flag]}`}>
      {Icon ? <Icon size={16} aria-hidden /> : null}
      {label}
    </span>
  )
}
