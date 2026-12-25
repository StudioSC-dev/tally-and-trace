// STU-992: what a page works out of the server's estimate. Every figure is made up.
import { describe, expect, it } from 'vitest'
import type { CashflowTimeline, CurrencyEstimate, CurrencyEstimateFigures, EstimatedBalance, SpendingEstimate } from '@tally-trace/shared'
import { aMonth, adjustText, countsUnder, figuresIn, modeFor, usualBalance, whyNone } from './estimate'

const spent = (status: CurrencyEstimateFigures['status'] = 'ok'): CurrencyEstimateFigures => ({
  currency: 'PHP',
  status,
  counts_by_default: status === 'ok',
  months_used: 9,
  everyday_level: 11_200.4,
  one_off_share: 899.6,
  one_offs: [],
  categories: [],
  left_out: [],
  purchases: { total: 0, cash: 0, cards_in_period: 0, still_owed_on_cards: 0, absorbed: 0, unconverted: 0 },
  monthly_repeats: [],
  months: [],
  notes: [],
})
/** A balance of these amounts, a day apart from March 12. */
const balance = (amounts: readonly number[], only = false): EstimatedBalance => ({
  currency: 'PHP',
  days: amounts.map((estimated, i) => ({ date: `2026-03-${12 + i}`, estimated, low: estimated, high: estimated })),
  estimated_below_zero_on: null,
  low_below_zero_on: null,
  estimate_only_shortfall: only,
})
const estimate = (by_currency: CurrencyEstimate[], balances: EstimatedBalance[], adjust = 0): SpendingEstimate => ({ adjust, by_currency, balances, fx: { rates: [], unconverted_count: 0 } })
const having = (e?: SpendingEstimate): CashflowTimeline => ({ estimate: e }) as CashflowTimeline

describe('the figures of a currency', () => {
  it('are there with figures and days', () => {
    for (const status of ['ok', 'rough_guess'] as const) expect(figuresIn(having(estimate([spent(status)], [balance([1])])), 'PHP')?.spent.status).toBe(status)
  })

  it('are none without either of them', () => {
    const none: CurrencyEstimate = { currency: 'PHP', status: 'not_enough_history', starts_on: null, counts_by_default: false }
    for (const timeline of [undefined, having(), having(estimate([], [balance([1])])), having(estimate([spent()], [])), having(estimate([spent()], [balance([])])), having(estimate([none], [balance([1])]))])
      expect(figuresIn(timeline, 'PHP')).toBeNull()
    expect(figuresIn(having(estimate([spent()], [balance([1])])), 'USD')).toBeNull()
  })
})

describe('the choice', () => {
  it('counts every currency, those with three months, or none', () => {
    expect((['on', 'default', 'off'] as const).map((mode) => [countsUnder(mode, 'ok'), countsUnder(mode, 'rough_guess')])).toEqual([[true, true], [true, false], [false, false]])
  })

  it('is saved so that it holds for the currency pressed', () => {
    expect([modeFor('ok', true), modeFor('ok', false), modeFor('rough_guess', true), modeFor('rough_guess', false)]).toEqual(['default', 'off', 'on', 'default'])
    for (const status of ['ok', 'rough_guess'] as const) for (const on of [true, false]) expect(countsUnder(modeFor(status, on), status)).toBe(on)
  })
})

describe('the lowest point', () => {
  const lowest = (scheduled: number, on: string | null, amounts: readonly number[]): [number, string | null] => {
    const { lowest: low, lowestOn } = usualBalance({ lowest_balance: scheduled, trough_date: on }, balance(amounts))
    return [low, lowestOn]
  }

  it('is the lowest day, the first of those as low', () => {
    expect(lowest(900, '2026-03-13', [1_000, 300, 500, 300])).toEqual([300, '2026-03-13'])
  })

  it('is the scheduled one where that is lower or as low', () => {
    expect(lowest(200, '2026-03-15', [1_000, 300])).toEqual([200, '2026-03-15'])
    expect(lowest(300, '2026-03-12', [1_000, 300])).toEqual([300, '2026-03-12'])
    expect(lowest(300, null, [300, 900])).toEqual([300, null])
  })

  it('"could" is the server\'s word, and never for a balance below zero on schedule', () => {
    const could = (scheduled: number, only: boolean): boolean => usualBalance({ lowest_balance: scheduled, trough_date: null }, balance([-5], only)).couldRunShort
    expect([could(10, true), could(0, true), could(10, false), could(-1, true)]).toEqual([true, true, false, false])
  })
})

describe('the words', () => {
  it('a month is both parts, with the saved adjustment', () => {
    expect(aMonth(spent(), estimate([], []))).toBeCloseTo(12_100, 6)
    expect(aMonth(spent(), estimate([], [], -10))).toBeCloseTo(10_890, 6)
    expect([-10, 0, 15].map(adjustText)).toEqual(['10% less than usual', null, '15% more than usual'])
  })

  it('say why nothing counts, when that is known', () => {
    const none = (starts_on: string | null): CurrencyEstimate => ({ currency: 'PHP', status: 'not_enough_history', starts_on, counts_by_default: false })
    expect(whyNone(none('2026-04-01'), '2026-03-12')).toBe('Usual spending can be counted from Apr 1, after one full month of entries.')
    expect(whyNone(none('2027-01-01'), '2026-12-12')).toBe('Usual spending can be counted from Jan 1, 2027, after one full month of entries.')
    expect(whyNone(none(null), '2026-03-12')).toBe('Usual spending can be counted after one full month of entries.')
    expect(whyNone({ currency: 'PHP', status: 'not_available', reason: 'tag', counts_by_default: false }, '2026-03-12')).toBe("Usual spending isn't available while a tag is chosen.")
    expect([whyNone(undefined, '2026-03-12'), whyNone(spent(), '2026-03-12')]).toEqual([null, null])
  })
})
