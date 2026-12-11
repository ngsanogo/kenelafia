import { describe, expect, it } from 'vitest'
import { INERT_TYPE, safePreviewType } from './attachmentPreview'

describe('safePreviewType', () => {
  it('keeps the types a clinician actually needs to see inline', () => {
    for (const type of ['application/pdf', 'image/png', 'image/jpeg', 'image/webp']) {
      expect(safePreviewType(type)).toBe(type)
    }
  })

  /**
   * A `blob:` URL inherits the document origin, so executable types would run inside the EHR with
   * the unlocked DEK and the authenticated API. The stored type is attacker-chosen (`file.type`).
   */
  it.each([
    'text/html',
    'text/html; charset=utf-8',
    'TEXT/HTML',
    'image/svg+xml', // scriptable
    'application/xhtml+xml',
    'text/xml',
    'application/javascript',
    'text/javascript',
  ])('neutralises %s', (hostile) => {
    expect(safePreviewType(hostile)).toBe(INERT_TYPE)
  })

  it('neutralises a missing or empty type rather than letting the browser sniff', () => {
    expect(safePreviewType(undefined)).toBe(INERT_TYPE)
    expect(safePreviewType('')).toBe(INERT_TYPE)
  })

  it('matches on the essence only, so parameters cannot hide the real type', () => {
    expect(safePreviewType('application/pdf; qs=0.9')).toBe('application/pdf')
    expect(safePreviewType('  Application/PDF  ')).toBe('application/pdf')
  })
})
