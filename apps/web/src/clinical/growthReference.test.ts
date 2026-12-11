import { describe, expect, it } from 'vitest'
import {
  bmiForAgeReferenceCurves,
  headCircumferenceForAgeReferenceCurves,
  heightForAgeReferenceCurves,
  weightForAgeReferenceCurves,
  weightForLengthReferenceCurves,
} from './growthReference'

const birth = '2024-01-01'
const anchors = [
  { date: '2024-04-01', x: 100 },
  { date: '2024-07-01', x: 200 },
]

describe('growth reference curves', () => {
  it('draws none, because no reference table is shipped', () => {
    expect(weightForAgeReferenceCurves(birth, anchors, 'male')).toEqual([])
    expect(heightForAgeReferenceCurves(birth, anchors, 'female')).toEqual([])
    expect(bmiForAgeReferenceCurves(birth, anchors, 'male')).toEqual([])
    expect(headCircumferenceForAgeReferenceCurves(birth, anchors, 'male')).toEqual([])
    expect(
      weightForLengthReferenceCurves(
        anchors,
        new Map([
          ['2024-04-01', 64],
          ['2024-07-01', 65],
        ]),
        'male',
      ),
    ).toEqual([])
  })
})
