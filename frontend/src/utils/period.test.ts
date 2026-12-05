import { describe, expect, it } from 'vitest'
import { isLatestPeriod, periodRange, shownYear, stepPeriod, switchPeriod } from './period'

// Local calendar days, as the page builds them, with the year set exactly (`new Date(99, 0, 1)` is 1999). Today is
// mid-June 2026.
const day = (year: number, month: number, date = 1): Date => {
  const d = new Date(2000, 0, 1)
  d.setFullYear(year, month - 1, date)
  return d
}
const TODAY = day(2026, 6, 15)
const ymd = (date: Date): string =>
  `${String(date.getFullYear()).padStart(4, '0')}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
const range = (r: { start: Date; end: Date }): [string, string] => [ymd(r.start), ymd(r.end)]

describe('shownYear', () => {
  it('keeps a past or current year', () => {
    expect(shownYear(day(2025, 3), TODAY)).toBe(2025)
    expect(shownYear(day(2026, 6), TODAY)).toBe(2026)
  })
  it('caps a future anchor at the current year', () => expect(shownYear(day(2028, 3), TODAY)).toBe(2026))
})

describe('periodRange', () => {
  it('month: the first to the last day of the anchor month', () => {
    expect(range(periodRange('month', day(2026, 2), TODAY))).toEqual(['2026-02-01', '2026-02-28'])
    expect(range(periodRange('month', day(2024, 2), TODAY))).toEqual(['2024-02-01', '2024-02-29'])
  })
  it('year: 1 January to 31 December of a past year', () =>
    expect(range(periodRange('year', day(2025, 3), TODAY))).toEqual(['2025-01-01', '2025-12-31']))
  it('year: 1 January to 31 December of the current year', () =>
    expect(range(periodRange('year', day(2026, 6), TODAY))).toEqual(['2026-01-01', '2026-12-31']))
  it('year: a future anchor (a custom start in 2028) shows the current year', () =>
    expect(range(periodRange('year', day(2028, 3), TODAY))).toEqual(['2026-01-01', '2026-12-31']))
})

describe('isLatestPeriod', () => {
  it('month: only the current month', () => {
    expect(isLatestPeriod('month', day(2026, 6), TODAY)).toBe(true)
    expect(isLatestPeriod('month', day(2026, 5), TODAY)).toBe(false)
  })
  it('year: the current year and any capped future anchor', () => {
    expect(isLatestPeriod('year', day(2026, 1), TODAY)).toBe(true)
    expect(isLatestPeriod('year', day(2028, 3), TODAY)).toBe(true)
    expect(isLatestPeriod('year', day(2025, 1), TODAY)).toBe(false)
  })
})

describe('stepPeriod', () => {
  it('month: one month back and forward, across a year end', () => {
    expect(ymd(stepPeriod('month', day(2026, 1), 'prev', TODAY))).toBe('2025-12-01')
    expect(ymd(stepPeriod('month', day(2025, 12), 'next', TODAY))).toBe('2026-01-01')
  })
  it('month: next from the current month keeps it', () => {
    const anchor = day(2026, 6)
    expect(stepPeriod('month', anchor, 'next', TODAY)).toBe(anchor)
  })
  it('year: one year back and forward, to 1 January', () => {
    expect(ymd(stepPeriod('year', day(2025, 1), 'prev', TODAY))).toBe('2024-01-01')
    expect(ymd(stepPeriod('year', day(2024, 1), 'next', TODAY))).toBe('2025-01-01')
    expect(ymd(stepPeriod('year', day(2025, 1), 'next', TODAY))).toBe('2026-01-01')
  })
  it('year: next from the current year never steps past it', () => {
    const anchor = day(2026, 1)
    expect(stepPeriod('year', anchor, 'next', TODAY)).toBe(anchor)
    // The raw anchor comes back: a step to 2029 (shown capped as 2026) would fail here.
    const future = day(2028, 3)
    expect(stepPeriod('year', future, 'next', TODAY)).toBe(future)
    expect(ymd(stepPeriod('year', future, 'next', TODAY))).toBe('2028-03-01')
  })
  it('year: previous from a capped future anchor goes to the year before the current one', () =>
    expect(ymd(stepPeriod('year', day(2028, 3), 'prev', TODAY))).toBe('2025-01-01'))
})

describe('switchPeriod', () => {
  it('to year keeps the year shown', () => {
    expect(ymd(switchPeriod('year', day(2025, 3), TODAY))).toBe('2025-01-01')
    expect(ymd(switchPeriod('year', day(2026, 6), TODAY))).toBe('2026-01-01')
  })
  it('to year caps a future anchor at the current year', () =>
    expect(ymd(switchPeriod('year', day(2028, 3), TODAY))).toBe('2026-01-01'))
  it('to month from the current year goes to the current month', () =>
    expect(ymd(switchPeriod('month', day(2026, 1), TODAY))).toBe('2026-06-01'))
  it('to month from an earlier year goes to its January', () =>
    expect(ymd(switchPeriod('month', day(2024, 1), TODAY))).toBe('2024-01-01'))
  it('to month from a capped future anchor goes to the current month', () =>
    expect(ymd(switchPeriod('month', day(2028, 3), TODAY))).toBe('2026-06-01'))
})

// A custom start can be typed in any year; a year below 100 must stay that year, not 19xx.
describe('years before 100', () => {
  it('periodRange keeps years 99 and 100 exact', () => {
    expect(range(periodRange('year', day(100, 1), TODAY))).toEqual(['0100-01-01', '0100-12-31'])
    expect(range(periodRange('year', day(99, 7), TODAY))).toEqual(['0099-01-01', '0099-12-31'])
    expect(range(periodRange('month', day(99, 2), TODAY))).toEqual(['0099-02-01', '0099-02-28'])
  })
  it('stepPeriod from year 100 goes back to year 99', () => {
    expect(ymd(stepPeriod('year', day(100, 1), 'prev', TODAY))).toBe('0099-01-01')
    expect(ymd(stepPeriod('year', day(99, 1), 'next', TODAY))).toBe('0100-01-01')
    expect(ymd(stepPeriod('month', day(100, 1), 'prev', TODAY))).toBe('0099-12-01')
  })
  it('switchPeriod keeps year 99', () => {
    expect(ymd(switchPeriod('year', day(99, 5), TODAY))).toBe('0099-01-01')
    expect(ymd(switchPeriod('month', day(99, 5), TODAY))).toBe('0099-01-01')
  })
})
