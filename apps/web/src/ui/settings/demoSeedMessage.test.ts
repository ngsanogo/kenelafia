import { describe, expect, it } from 'vitest'
import { S, fmt } from '@/i18n'
import { moduleLabel } from '@/ui/platform/contractLabels'
import { demoSeedMessage } from './demoSeedMessage'

describe('demoSeedMessage', () => {
  it('names every module the facility lacks when the bench loaded nothing', () => {
    const text = demoSeedMessage({
      added: 0,
      alreadyPresent: false,
      missingModules: ['agenda', 'billing'],
    })
    expect(text).toContain(moduleLabel('agenda'))
    expect(text).toContain(moduleLabel('billing'))
    expect(text).not.toBe(S.settings.demoAlready)
  })

  it('says how many records were added, or that the demo was already there', () => {
    expect(demoSeedMessage({ added: 19, alreadyPresent: false, missingModules: [] })).toBe(
      fmt(S.settings.demoAdded, { n: 19 }),
    )
    expect(demoSeedMessage({ added: 0, alreadyPresent: true, missingModules: [] })).toBe(
      S.settings.demoAlready,
    )
  })
})
