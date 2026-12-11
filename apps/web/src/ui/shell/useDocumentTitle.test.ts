import { describe, expect, it } from 'vitest'
import { documentTitle } from './useDocumentTitle'

describe('documentTitle', () => {
  it('names the screen, then the facility, then the product', () => {
    expect(documentTitle('Agenda', 'Cabinet Nord')).toBe('Agenda · Cabinet Nord · Kéné Lafia')
  })

  it('skips the parts that are missing', () => {
    expect(documentTitle()).toBe('Kéné Lafia')
    expect(documentTitle('Prendre rendez-vous', undefined, ' ')).toBe('Prendre rendez-vous · Kéné Lafia')
  })
})
