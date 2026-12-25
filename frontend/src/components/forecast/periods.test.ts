import { describe, expect, it } from 'vitest'
import { isLong } from '../../utils/calendarDay'
import { HORIZONS, periodsFrom } from './periods'

describe('the periods', () => {
  it('are five, and the last is about the year of today', () => {
    expect(periodsFrom('2027-01-01').map(({ name, short }) => [name, short])).toEqual([['30 days', '30d'], ['60 days', '60d'], ['90 days', '90d'], ['6 months', '6 mo'], ['End of 2027', 'End 2027']])
    expect(periodsFrom('2027-01-01').map(({ value }) => HORIZONS[value])).toEqual(['30d', '60d', '90d', '6m', 'eoy'])
  })

  it('are long past ninety days', () => expect([1, 90, 91, 365].map(isLong)).toEqual([false, false, true, true]))
})
