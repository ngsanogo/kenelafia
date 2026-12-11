import { describe, expect, it } from 'vitest'
import { BUNDLES, bundleFor } from './bundles'
import { LOCALE_IDS } from './locale'

describe('bundles', () => {
  /** Runtime check: a typed `Record` is not a guarantee every locale ships a bundle. */
  it('ships one bundle per supported locale', () => {
    for (const id of LOCALE_IDS) {
      expect(BUNDLES[id], id).toBeDefined()
      expect(bundleFor(id), id).toBe(BUNDLES[id])
    }
    expect(Object.keys(BUNDLES).sort()).toEqual([...LOCALE_IDS].sort())
  })

  it('serves distinct bundles — fr is not aliased to en', () => {
    expect(bundleFor('fr')).not.toBe(bundleFor('en'))
    expect(bundleFor('fr').common.save).not.toBe(bundleFor('en').common.save)
  })
})
