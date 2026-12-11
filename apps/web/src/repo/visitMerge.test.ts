import { describe, expect, it } from 'vitest'
import { afterWrite, keptFromRecord, mergeWithRecord, sameValue, type Opened } from './visitMerge'

/** The form opened on a weight of 60 and nothing else. */
const opened: Opened = { record: { weight: 60 }, shown: { weight: 60 } }

describe('a save compared with what the form opened on', () => {
  it.each([
    ['nobody else changed anything', { weight: 60 }, { weight: 63 }, { weight: 63 }],
    ['the person erased what they saw', { weight: 60 }, {}, {}],
    [
      'a colleague recorded something new',
      { weight: 60, height: 161 },
      { weight: 63 },
      { weight: 63, height: 161 },
    ],
    ['a colleague corrected a value left alone here', { weight: 62 }, { weight: 60 }, { weight: 62 }],
    ['a colleague erased a value left alone here', {}, { weight: 60 }, {}],
    ['both changed it: the person chose', { weight: 62 }, { weight: 65 }, { weight: 65 }],
    ['a colleague corrected what the person erased unseen', { weight: 62 }, {}, { weight: 62 }],
  ])('%s', (_case, record, form, stored) => {
    expect(mergeWithRecord(opened, record, form)).toEqual(stored)
  })

  it('counts a resumed draft as typed: it differs from what the record showed', () => {
    const resumed: Opened = { record: { weight: 60 }, shown: { weight: 60 } }
    expect(keptFromRecord(resumed, { weight: 62 }, { weight: 61 })).toEqual(new Set())
  })

  it('does not take a reordered object for a change', () => {
    expect(sameValue({ a: 1, b: [2, 3] }, { b: [2, 3], a: 1 })).toBe(true)
    expect(sameValue([2, 3], [3, 2])).toBe(false)
    expect(sameValue(undefined, null)).toBe(true)
  })
})

describe('after a write', () => {
  it('opens the form on what it wrote, so that erasing it later works', () => {
    const next = afterWrite({ record: {}, shown: {} }, { weight: 63 }, { weight: 63 })
    expect(mergeWithRecord(next, { weight: 63 }, {})).toEqual({})
  })

  it('still keeps a colleague’s value that the form does not show', () => {
    const stored = { weight: 62, height: 160 }
    const form = { weight: 60, height: 160 }
    const next = afterWrite(opened, stored, form)
    expect(mergeWithRecord(next, stored, { ...form, height: 165 })).toEqual({ weight: 62, height: 165 })
  })

  it('forgets a value both sides no longer hold', () => {
    const next = afterWrite(opened, {}, {})
    expect(keptFromRecord(next, { weight: 70 }, {})).toEqual(new Set(['weight']))
    expect(mergeWithRecord(next, {}, { weight: 64 })).toEqual({ weight: 64 })
  })
})
