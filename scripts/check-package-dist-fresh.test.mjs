import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { inspect, staleModules } from './check-package-dist-fresh.mjs'

describe('check-package-dist-fresh', () => {
  it('exposes inspect() for the gated packages', () => {
    // After a fresh build this is empty; the shape must stay callable from the quality gate.
    assert.equal(typeof inspect, 'function')
    assert.equal(typeof staleModules, 'function')
    assert.ok(Array.isArray(inspect()))
  })
})
