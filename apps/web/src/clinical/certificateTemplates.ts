import type {
  AttendanceFields,
  CertificateFields,
  CertificateTemplateId,
  FitnessFields,
  SickLeaveFields,
} from '@kenelafia/domain/entities'

/** Empty/invalid certificate fields are refused — never silently repaired. */

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/
const TIME_RE = /^\d{2}:\d{2}$/

export class InvalidCertificateFieldsError extends Error {
  readonly code = 'INVALID_CERTIFICATE_FIELDS'
  constructor(readonly reason: string) {
    super(`Invalid certificate fields: ${reason}`)
    this.name = 'InvalidCertificateFieldsError'
  }
}

function requireDate(label: string, value: string | undefined): string {
  const v = value?.trim() ?? ''
  if (!DATE_RE.test(v)) {
    throw new InvalidCertificateFieldsError(`${label} must be YYYY-MM-DD`)
  }
  return v
}

function optionalTime(label: string, value: string | undefined): string | undefined {
  if (value === undefined || value.trim() === '') return undefined
  const v = value.trim()
  if (!TIME_RE.test(v)) {
    throw new InvalidCertificateFieldsError(`${label} must be HH:MM`)
  }
  return v
}

function optionalNote(value: string | undefined): string | undefined {
  const v = value?.trim()
  return v && v.length > 0 ? v : undefined
}

export function validateCertificateFields(
  templateId: CertificateTemplateId,
  raw: CertificateFields,
): CertificateFields {
  if (raw.templateId !== templateId) {
    throw new InvalidCertificateFieldsError('fields.templateId must match certificate.templateId')
  }
  switch (templateId) {
    case 'sick-leave':
      return validateSickLeave(raw as SickLeaveFields)
    case 'attendance':
      return validateAttendance(raw as AttendanceFields)
    case 'fitness':
      return validateFitness(raw as FitnessFields)
  }
}

function validateSickLeave(raw: SickLeaveFields): SickLeaveFields {
  const startDate = requireDate('startDate', raw.startDate)
  const endDate = requireDate('endDate', raw.endDate)
  if (endDate < startDate) {
    throw new InvalidCertificateFieldsError('endDate must be on or after startDate')
  }
  return {
    templateId: 'sick-leave',
    startDate,
    endDate,
    partial: raw.partial === true ? true : undefined,
    reasonNote: optionalNote(raw.reasonNote),
  }
}

function validateAttendance(raw: AttendanceFields): AttendanceFields {
  const presenceDate = requireDate('presenceDate', raw.presenceDate)
  const timeFrom = optionalTime('timeFrom', raw.timeFrom)
  const timeTo = optionalTime('timeTo', raw.timeTo)
  if (timeFrom && timeTo && timeTo < timeFrom) {
    throw new InvalidCertificateFieldsError('timeTo must be on or after timeFrom')
  }
  return {
    templateId: 'attendance',
    presenceDate,
    timeFrom,
    timeTo,
  }
}

function validateFitness(raw: FitnessFields): FitnessFields {
  const examinedOn = requireDate('examinedOn', raw.examinedOn)
  const conclusion = raw.conclusion
  if (conclusion !== 'fit' && conclusion !== 'unfit' && conclusion !== 'fit-with-restrictions') {
    throw new InvalidCertificateFieldsError('conclusion must be fit | unfit | fit-with-restrictions')
  }
  const restrictionsNote = optionalNote(raw.restrictionsNote)
  if (conclusion === 'fit-with-restrictions' && !restrictionsNote) {
    throw new InvalidCertificateFieldsError(
      'restrictionsNote is required when conclusion is fit-with-restrictions',
    )
  }
  const validUntil = raw.validUntil?.trim() ? requireDate('validUntil', raw.validUntil) : undefined
  if (validUntil && validUntil < examinedOn) {
    throw new InvalidCertificateFieldsError('validUntil must be on or after examinedOn')
  }
  return {
    templateId: 'fitness',
    examinedOn,
    conclusion,
    restrictionsNote,
    validUntil,
  }
}

export function emptyFieldsFor(templateId: CertificateTemplateId): CertificateFields {
  switch (templateId) {
    case 'sick-leave':
      return { templateId: 'sick-leave', startDate: '', endDate: '' }
    case 'attendance':
      return { templateId: 'attendance', presenceDate: '' }
    case 'fitness':
      return { templateId: 'fitness', examinedOn: '', conclusion: 'fit' }
  }
}

export const CERTIFICATE_TEMPLATE_IDS: readonly CertificateTemplateId[] = [
  'sick-leave',
  'attendance',
  'fitness',
] as const
