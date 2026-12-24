import { describe, expect, it } from 'vitest'
import type { ComparedFigure } from '@tally-trace/shared'
import { changeLine, sinceDate } from './figureChange'

const TODAY = '2026-03-12'
const YEAR_AGO = '2025-03-12'

/** A figure as the server sends it: `change` is `now` less `then`. */
const figure = (now: number, then: number): ComparedFigure => ({ now, then, change: Math.round((now - then) * 100) / 100, blocked_by: [] })
const line = (now: number, then: number) => changeLine(figure(now, then), now, YEAR_AGO, TODAY, 'PHP')

describe('the change since a date (STU-994 AC3)', () => {
  it('reads a rise and a fall, in whole units with the percentage', () => {
    expect(line(348_580, 264_073)).toMatchObject({ text: 'Up ₱84,507 (32%) since Mar 12, 2025', direction: 'up' })
    expect(line(75_000, 100_000)).toMatchObject({ text: 'Down ₱25,000 (25%) since Mar 12, 2025', direction: 'down' })
  })

  it('reads no change when it rounds to zero, with halves going up in size', () => {
    expect(line(1_000, 1_000)).toMatchObject({ text: 'No change since Mar 12, 2025', direction: null })
    expect(line(1_000.49, 1_000)?.text).toBe('No change since Mar 12, 2025')
    expect(line(999.51, 1_000)?.text).toBe('No change since Mar 12, 2025')
    expect(line(1_000.5, 1_000)).toMatchObject({ text: 'Up ₱1 (under 1%) since Mar 12, 2025', direction: 'up' })
    expect(line(999.5, 1_000)).toMatchObject({ text: 'Down ₱1 (under 1%) since Mar 12, 2025', direction: 'down' })
  })

  it('says under 1% below one percent and a whole number from there', () => {
    expect(line(100_999, 100_000)?.text).toBe('Up ₱999 (under 1%) since Mar 12, 2025')
    expect(line(101_000, 100_000)?.text).toBe('Up ₱1,000 (1%) since Mar 12, 2025')
    expect(line(101_600, 100_000)?.text).toBe('Up ₱1,600 (2%) since Mar 12, 2025')
  })

  it('leaves the percentage out unless both now and then are above zero', () => {
    expect(line(500, 0)?.text).toBe('Up ₱500 since Mar 12, 2025')
    expect(line(500, -500)?.text).toBe('Up ₱1,000 since Mar 12, 2025')
    expect(line(-500, 500)?.text).toBe('Down ₱1,000 since Mar 12, 2025')
    expect(line(0, 500)?.text).toBe('Down ₱500 since Mar 12, 2025')
  })

  it('writes the day only when it is a year ago, 28 February standing for 29', () => {
    expect(sinceDate(YEAR_AGO, TODAY)).toBe('Mar 12, 2025')
    expect(sinceDate('2025-10-31', TODAY)).toBe('Oct 2025')
    expect(sinceDate('2025-03-31', TODAY)).toBe('Mar 2025')
    expect(sinceDate('2027-02-28', '2028-02-29')).toBe('Feb 28, 2027')
    expect(sinceDate('2027-02-28', '2028-02-28')).toBe('Feb 28, 2027')
  })

  it('takes the change from the server, not from the figure on screen', () => {
    expect(changeLine(figure(1_200, 1_000), 5_000, YEAR_AGO, TODAY, 'PHP')).toMatchObject({ text: 'Up ₱200 (20%) since Mar 12, 2025', householdLeftOut: true })
    expect(changeLine(figure(1_200, 1_000), 1_200, YEAR_AGO, TODAY, 'PHP')?.householdLeftOut).toBe(false)
  })

  it('writes each currency its own way', () => {
    expect(changeLine(figure(2_500, 1_000), 2_500, YEAR_AGO, TODAY, 'EUR')?.text).toBe('Up 1 500 € (150%) since Mar 12, 2025')
    expect(changeLine(figure(2_500, 1_000), 2_500, YEAR_AGO, TODAY, 'JPY')?.text).toBe('Up ¥1,500 (150%) since Mar 12, 2025')
  })

  it('says why the server cannot compare', () => {
    const blocked = (...blocked_by: ComparedFigure['blocked_by']) => changeLine({ now: null, then: null, change: null, blocked_by }, 9, '2025-10-31', TODAY, 'PHP')
    expect(blocked('closed_with_balance')).toEqual({ text: "Can't compare with Oct 2025. An account was closed with a balance left.", direction: null, householdLeftOut: false, blocked: true })
    expect(blocked('currency_changed')?.text).toBe("Can't compare with Oct 2025. An account's currency was changed.")
    expect(blocked('closed_with_balance', 'currency_changed')?.text).toBe("Can't compare with Oct 2025. An account was closed with a balance left, and a currency was changed.")
  })
})
