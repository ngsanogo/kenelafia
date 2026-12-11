import { describe, expect, it } from 'vitest'
import { inBoundingBox, isCoherentLocation, isLatitude, isLongitude, parseBoundingBox } from './geo.js'

describe('WGS84 coordinates', () => {
  it('accepts finite degrees inside the globe and refuses the rest', () => {
    expect(isLatitude(12.6392)).toBe(true)
    expect(isLatitude(-90)).toBe(true)
    expect(isLatitude(90)).toBe(true)
    expect(isLatitude(90.1)).toBe(false)
    expect(isLatitude(Number.NaN)).toBe(false)
    expect(isLongitude(-8.0029)).toBe(true)
    expect(isLongitude(180)).toBe(true)
    expect(isLongitude(-180.01)).toBe(false)
    expect(isLongitude('12')).toBe(false)
  })

  it('keeps latitude and longitude as a pair', () => {
    expect(isCoherentLocation(undefined, undefined)).toBe(true)
    expect(isCoherentLocation(null, null)).toBe(true)
    expect(isCoherentLocation(12.6, -8)).toBe(true)
    expect(isCoherentLocation(12.6, undefined)).toBe(false)
    expect(isCoherentLocation(undefined, -8)).toBe(false)
    expect(isCoherentLocation(100, -8)).toBe(false)
  })
})

describe('a directory bounding box', () => {
  it('is absent when every parameter is empty, and refused when only some are set', () => {
    expect(parseBoundingBox({})).toBeUndefined()
    expect(parseBoundingBox({ north: '', south: '', east: '', west: '' })).toBeUndefined()
    expect(parseBoundingBox({ north: '13', south: '12' })).toBeNull()
  })

  it('reads a coherent box and refuses an inverted or out-of-range one', () => {
    expect(parseBoundingBox({ north: '13.1', south: '12.4', east: '-7.8', west: '-8.2' })).toEqual({
      north: 13.1,
      south: 12.4,
      east: -7.8,
      west: -8.2,
    })
    expect(parseBoundingBox({ north: '12', south: '13', east: '-7', west: '-8' })).toBeNull()
    expect(parseBoundingBox({ north: '13', south: '12', east: '-9', west: '-7' })).toBeNull()
    expect(parseBoundingBox({ north: '91', south: '12', east: '-7', west: '-8' })).toBeNull()
    expect(parseBoundingBox({ north: 'x', south: '12', east: '-7', west: '-8' })).toBeNull()
  })

  it('keeps a point on the edge inside the box', () => {
    const box = { north: 13, south: 12, east: -7, west: -9 }
    expect(inBoundingBox(12.5, -8, box)).toBe(true)
    expect(inBoundingBox(13, -7, box)).toBe(true)
    expect(inBoundingBox(12, -9, box)).toBe(true)
    expect(inBoundingBox(13.1, -8, box)).toBe(false)
    expect(inBoundingBox(12.5, -6.9, box)).toBe(false)
  })
})
