import { describe, expect, it } from 'vitest'
import { decodeSpreadsheetText } from './textFile'

const TEXT = 'Traoré;Aïssata'
const latin = (text: string) => Uint8Array.from(text, (c) => c.charCodeAt(0))

describe('decodeSpreadsheetText', () => {
  it('reads UTF-8, with or without its mark', () => {
    const bytes = new TextEncoder().encode(TEXT)
    expect(decodeSpreadsheetText(bytes)).toBe(TEXT)
    expect(decodeSpreadsheetText(Uint8Array.of(0xef, 0xbb, 0xbf, ...bytes))).toBe(TEXT)
  })

  it('reads what Excel on Windows writes by default', () => {
    expect(decodeSpreadsheetText(latin(TEXT))).toBe(TEXT)
    // 0x92 is the typographic apostrophe of that encoding, and nothing in ISO 8859-1.
    expect(decodeSpreadsheetText(Uint8Array.of(0x4e, 0x92, 0x44))).toBe('N’D')
  })

  it('reads the "Unicode text" of Excel, in either order', () => {
    const little = Uint8Array.from(
      [...`﻿${TEXT}`].flatMap((c) => [c.charCodeAt(0) & 255, c.charCodeAt(0) >> 8]),
    )
    const big = Uint8Array.from(
      [...`﻿${TEXT}`].flatMap((c) => [c.charCodeAt(0) >> 8, c.charCodeAt(0) & 255]),
    )
    expect(decodeSpreadsheetText(little)).toBe(TEXT)
    expect(decodeSpreadsheetText(big)).toBe(TEXT)
  })
})
