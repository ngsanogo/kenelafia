import { describe, expect, it } from 'vitest'
import { inTurn } from './inTurn'

const later = () => new Promise<void>((resolve) => setTimeout(resolve, 5))

describe('inTurn', () => {
  it('runs the calls of one key one after the other, a failed one included', async () => {
    const seen: string[] = []
    const call = (name: string, fails = false) =>
      inTurn('a', async () => {
        seen.push(`${name} starts`)
        await later()
        seen.push(`${name} ends`)
        if (fails) throw new Error(name)
        return name
      })
    const results = await Promise.allSettled([call('1', true), call('2'), call('3')])

    expect(results.map((r) => r.status)).toEqual(['rejected', 'fulfilled', 'fulfilled'])
    expect(seen).toEqual(['1 starts', '1 ends', '2 starts', '2 ends', '3 starts', '3 ends'])
  })

  it('does not make another key wait', async () => {
    let release!: () => void
    const held = inTurn('a', () => new Promise<void>((resolve) => (release = resolve)))
    expect(await inTurn('b', () => Promise.resolve('b'))).toBe('b')
    release()
    await held
  })
})
