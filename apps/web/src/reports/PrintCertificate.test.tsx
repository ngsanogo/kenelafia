// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import { S, fmt } from '@/i18n'
import { roleLabel } from '@/auth/roleLabel'
import type { CertificateFields, MedicalCertificate, Patient } from '@kenelafia/domain/entities'
import type { SiteSingleton } from '@kenelafia/domain/identity'
import { PrintCertificate } from './PrintCertificate'

/** A certificate is read by an employer or a school: words and dates, never the stored codes. */

const site = { name: 'CSCOM Test' } as unknown as SiteSingleton

const patient = {
  id: 'pat-1',
  readableId: 'CSK-1A2B3C',
  family: 'Traoré',
  given: ['Awa'],
  gender: 'female',
  birthDate: '1993-05-14',
  birthDatePrecision: 'day',
  birthDateEstimated: false,
} as unknown as Patient

function print(fields: CertificateFields, professionalNumber?: string) {
  const certificate = {
    id: 'cert-1',
    patientId: patient.id,
    templateId: fields.templateId,
    fields,
    status: 'issued',
    authorName: 'Dr Test',
    issuedAt: '2026-07-13T10:00:00.000Z',
    signature: {
      signatoryId: 'user-1',
      signatoryName: 'Dr Test',
      signatoryRole: 'Physician',
      signedAt: '2026-07-13T10:00:00.000Z',
      contentHash: 'sealed',
    },
  } as unknown as MedicalCertificate
  const { container } = render(
    <PrintCertificate
      data={{ certificate, patient, integrityVerified: true, professionalNumber }}
      site={site}
      onClose={() => {}}
    />,
  )
  return container.textContent ?? ''
}

describe('PrintCertificate', () => {
  afterEach(cleanup)

  it('names the job of the signatory in words', () => {
    const text = print({ templateId: 'attendance', presenceDate: '2026-07-13' })

    expect(screen.getByText(new RegExp(roleLabel('Physician')))).toBeInTheDocument()
    expect(text).not.toContain('Physician')
  })

  it('prints the professional number of the signatory, and no empty line without one', () => {
    const fields: CertificateFields = { templateId: 'attendance', presenceDate: '2026-07-13' }
    const line = fmt(S.documents.professionalNumber, { number: 'M-1234' })
    expect(print(fields, 'M-1234')).toContain(line)
    cleanup()
    expect(print(fields)).not.toContain(fmt(S.documents.professionalNumber, { number: '' }).trim())
  })

  it('writes the dates of every certificate as a person reads them', () => {
    const certificates: [CertificateFields, string[]][] = [
      [
        { templateId: 'sick-leave', startDate: '2026-07-13', endDate: '2026-08-02' },
        ['13 juil. 2026', '2 août 2026'],
      ],
      [{ templateId: 'attendance', presenceDate: '2026-04-12' }, ['12 avr. 2026']],
      [
        {
          templateId: 'fitness',
          examinedOn: '2026-07-13',
          conclusion: 'fit',
          validUntil: '2027-07-12',
        },
        ['13 juil. 2026', '12 juil. 2027'],
      ],
    ]
    for (const [fields, dates] of certificates) {
      const text = print(fields)
      for (const date of dates) expect(text).toContain(date)
      expect(text).not.toMatch(/\d{4}-\d{2}-\d{2}/)
      cleanup()
    }
  })
})
