import { describe, expect, it } from 'vitest'
import { recordKindLabel } from './recordKindLabel'

describe('recordKindLabel', () => {
  it('names a record, and an object of the server’s journal that is no record', () => {
    expect(recordKindLabel('FormResponse')).toBe('Questionnaire rempli')
    expect(recordKindLabel('research-cohort')).toBe('Cohorte de recherche')
  })

  it('shows as it came a kind this workstation does not know', () => {
    expect(recordKindLabel('SomethingNewer')).toBe('SomethingNewer')
    expect(recordKindLabel('constructor')).toBe('constructor')
  })
})
