import { describe, expect, it } from 'vitest'
import { EXAM_CATALOG, findExam } from './examCatalog'

describe('EXAM_CATALOG', () => {
  it('has unique codes covering far vision, near vision and Ishihara', () => {
    expect(new Set(EXAM_CATALOG.map((e) => e.code)).size).toBe(EXAM_CATALOG.length)
    expect(EXAM_CATALOG.map((e) => e.code)).toEqual(
      expect.arrayContaining([
        'vision-loin',
        'vision-loin-od',
        'vision-loin-og',
        'vision-pres',
        'ishihara',
      ]),
    )
  })

  it('looks up by code and returns nothing for an unknown code', () => {
    expect(findExam('ishihara')?.frLabelShort).toBe('Ishihara')
    expect(findExam('no-such-exam')).toBeUndefined()
  })
})
