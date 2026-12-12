import { describe, expect, it } from 'vitest'
import { ordinalDay } from './ordinal'

describe('ordinalDay', () => {
  it('ordinalDay gives the right suffix for every edge day', () => {
    expect([1, 2, 3, 4, 11, 12, 13, 21, 22, 23, 31].map(ordinalDay)).toEqual(
      ['1st', '2nd', '3rd', '4th', '11th', '12th', '13th', '21st', '22nd', '23rd', '31st'],
    )
  })

  it('ordinalDay matches the old wording for days 1 to 31', () => {
    const written = [
      '1st', '2nd', '3rd', '4th', '5th', '6th', '7th', '8th', '9th', '10th',
      '11th', '12th', '13th', '14th', '15th', '16th', '17th', '18th', '19th', '20th',
      '21st', '22nd', '23rd', '24th', '25th', '26th', '27th', '28th', '29th', '30th', '31st',
    ]
    expect(Array.from({ length: 31 }, (_, i) => ordinalDay(i + 1))).toEqual(written)
  })
})
