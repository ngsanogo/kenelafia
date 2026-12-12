import { describe, expect, it } from 'vitest'
import type { AllergyIntolerance, Prescription } from '@kenelafia/domain/entities'
import type { PatientProblem } from '@/repo/patientProblems'
import { buildReportLetter } from './referralLetter'

const allergy = (allergenLabel: string, reaction?: string) =>
  ({ allergenLabel, ...(reaction !== undefined ? { reaction } : {}) }) as AllergyIntolerance
const prescription = (...lines: { label: string; dosage: string }[]) => ({ lines }) as Prescription
const problem = (label: string, code: string) => ({ label, code }) as PatientProblem

describe('buildReportLetter', () => {
  it('freezes the chart’s own wording: allergies, current treatments, active problems', () => {
    const letter = buildReportLetter({
      purpose: 'referral',
      recipient: '  Hôpital de district A  ',
      allergies: [allergy('Pénicillines', 'Urticaire'), allergy('Arachide', '  ')],
      prescriptions: [
        prescription({ label: 'Metformine 500 mg', dosage: '1 cp matin et soir ' }),
        prescription(
          { label: 'Metformine 500 mg', dosage: '1 cp matin et soir' },
          { label: 'Amlodipine 5 mg', dosage: '1 cp le matin' },
        ),
      ],
      problems: [problem('Diabète de type 2', 'U99.1')],
    })
    expect(letter).toEqual({
      purpose: 'referral',
      recipient: 'Hôpital de district A',
      allergies: ['Pénicillines — Urticaire', 'Arachide'],
      // The same line on two prescriptions is one treatment.
      treatments: ['Metformine 500 mg — 1 cp matin et soir', 'Amlodipine 5 mg — 1 cp le matin'],
      problems: ['Diabète de type 2 (U99.1)'],
    })
  })

  it('leaves out a line that is not a treatment yet (no dosage), and says nothing it does not hold', () => {
    const letter = buildReportLetter({
      purpose: 'counter-referral',
      recipient: 'Centre de santé B',
      allergies: [],
      prescriptions: [prescription({ label: 'Paracétamol 500 mg', dosage: '' })],
      problems: [],
    })
    expect(letter).toMatchObject({ allergies: [], treatments: [], problems: [] })
  })

  it('lists what is taken outside our prescriptions after what is prescribed here', () => {
    const letter = buildReportLetter({
      purpose: 'referral',
      recipient: 'Hôpital de district A',
      allergies: [],
      prescriptions: [prescription({ label: 'Amlodipine 5 mg', dosage: '1 cp le matin' })],
      externalTreatments: ['Tisane de kinkéliba (remède traditionnel)'],
      problems: [],
    })
    expect(letter?.treatments).toEqual([
      'Amlodipine 5 mg — 1 cp le matin',
      'Tisane de kinkéliba (remède traditionnel)',
    ])
  })

  it('carries the allergy the chart holds only as free text', () => {
    const allergiesOf = (allergiesSummary: string, ...allergies: AllergyIntolerance[]) =>
      buildReportLetter({
        purpose: 'referral',
        recipient: 'Hôpital de district A',
        allergies,
        allergiesSummary,
        prescriptions: [],
        problems: [],
      })?.allergies
    expect(allergiesOf(' Pénicilline (choc) ')).toEqual(['Pénicilline (choc)'])
    expect(allergiesOf('Pénicilline (choc)', allergy('Latex'))).toEqual(['Latex', 'Pénicilline (choc)'])
    // The same allergy, already in the list: said once.
    expect(allergiesOf('pénicilline (choc)', allergy('Pénicilline', 'Choc'))).toEqual([
      'Pénicilline — Choc',
    ])
  })

  it('makes no letter block for a consultation report', () => {
    expect(
      buildReportLetter({
        purpose: 'consultation',
        recipient: '',
        allergies: [allergy('Pénicillines')],
        prescriptions: [],
        problems: [],
      }),
    ).toBeUndefined()
  })
})
