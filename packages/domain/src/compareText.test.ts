import { describe, expect, it } from 'vitest'
import { compareText } from './compareText.js'

describe('compareText', () => {
  it('orders strings ascending', () => {
    expect(['b', 'a', 'c'].sort(compareText)).toEqual(['a', 'b', 'c'])
    expect(compareText('a', 'a')).toBe(0)
  })
})
