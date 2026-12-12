import { describe, expect, it } from 'vitest'
import { formatBytes } from './formatBytes'

describe('formatBytes', () => {
  it('writes a size in the unit of the language, the largest it fills', () => {
    const plain = (bytes: number) => formatBytes(bytes).replace(/\s/g, ' ')
    expect(plain(0)).toBe('0 octet')
    expect(plain(13)).toBe('13 octets')
    expect(plain(482_400)).toBe('482 ko')
    expect(plain(1_440_000)).toBe('1,4 Mo')
    expect(plain(8_200_000_000)).toBe('8,2 Go')
  })
})
