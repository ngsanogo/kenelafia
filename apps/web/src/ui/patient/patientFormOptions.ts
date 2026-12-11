import { S } from '@/i18n'
import type { AdministrativeGender } from '@kenelafia/domain/entities'
import { COVERAGE_TYPES } from '@kenelafia/domain/coverage'
import { coverageTypeLabel } from './coverageLabels'
import { ABO_GROUPS } from '@kenelafia/domain/bloodGroup'

export const COVERAGE_OPTIONS = COVERAGE_TYPES.map((t) => ({ key: t, label: coverageTypeLabel(t) }))

/**
 * ABO options for the blood-group select — the four determined codes (self-labelling, so no
 * i18n label) plus the `unknown` sentinel last, exactly like {@link RHESUS_OPTIONS}.
 */
export const ABO_OPTIONS = [
  ...ABO_GROUPS.map((g) => ({ key: g, label: g })),
  { key: 'unknown', label: S.patient.genderUnknown },
]

export const RHESUS_OPTIONS = [
  { key: 'positive', label: S.patient.rhesusPositive },
  { key: 'negative', label: S.patient.rhesusNegative },
  { key: 'unknown', label: S.patient.genderUnknown },
]

export const MARITAL_OPTIONS = [
  { key: 'single', label: S.patient.maritalSingle },
  { key: 'married', label: S.patient.maritalMarried },
  { key: 'divorced', label: S.patient.maritalDivorced },
  { key: 'widowed', label: S.patient.maritalWidowed },
  { key: 'unknown', label: S.patient.genderUnknown },
]

export const GENDER_OPTIONS = [
  { key: 'female', label: S.patient.genderFemale },
  { key: 'male', label: S.patient.genderMale },
  { key: 'other', label: S.patient.genderOther },
  { key: 'unknown', label: S.patient.genderUnknown },
] as const satisfies readonly { key: AdministrativeGender; label: string }[]

export type { AdministrativeGender }
