import { describe, expect, it } from 'vitest'
import type { FullTransaction, LimitedTransaction, Transaction } from '@tally-trace/shared'
import { cutDays, dayHeading, dayText, dayTotals, dayTotalText } from './dayTotals'

const TODAY = '2026-03-12'
let id = 0
const row = (patch: Partial<FullTransaction>): Transaction =>
  ({ view: 'full', id: ++id, amount: 100, currency: 'PHP', transaction_type: 'debit', is_posted: true, transaction_date: `${TODAY}T00:00:00`, ...patch }) as FullTransaction
const limited = (patch: Partial<LimitedTransaction>): Transaction =>
  ({ view: 'limited', id: ++id, amount: 100, currency: 'PHP', transaction_type: 'debit', is_posted: true, date: `${TODAY}T00:00:00`, ...patch }) as LimitedTransaction
const total = (...rows: Transaction[]): string[] => dayTotals(rows, 'PHP').map(dayTotalText)

describe('dayTotals', () => {
  it('adds posted income', () => expect(total(row({ transaction_type: 'credit', amount: 500 }))).toEqual(['+₱500.00']))
  it('takes off posted expenses', () => expect(total(row({ amount: 1000 }), row({ amount: 250 }))).toEqual(['−₱1,250.00']))
  it('says zero when both sides are equal', () => expect(total(row({ transaction_type: 'credit', amount: 75.5 }), row({ amount: 75.5 }))).toEqual(['₱0.00']))
  it('counts what a limited row says', () => expect(total(limited({ amount: 320 }), row({ amount: 80 }))).toEqual(['−₱400.00']))
  it('leaves transfers and their fees out', () => {
    const move = row({ transaction_type: 'transfer', amount: 10000, transfer_fee: 25 })
    expect(total(move, row({ amount: 40 }))).toEqual(['−₱40.00'])
    expect(total(move, limited({ transaction_type: 'transfer', amount: 5, transfer_fee: 1 }))).toEqual([])
  })
  it('leaves out what is not posted', () => {
    const pending = row({ is_posted: false, amount: 900 })
    expect(total(pending, row({ amount: 40 }))).toEqual(['−₱40.00'])
    expect(total(pending)).toEqual([])
  })
  it('has none for a day without rows', () => expect(total()).toEqual([]))

  it('adds centavos exactly', () => {
    // As fractions these come to 0.30000000000000004, and a thousand of 0.1 to 99.9999999999986.
    expect(dayTotals([row({ transaction_type: 'credit', amount: 0.1 }), row({ transaction_type: 'credit', amount: 0.2 })], 'PHP')).toEqual([{ currency: 'PHP', centavos: 30 }])
    expect(dayTotals(Array.from({ length: 1000 }, () => row({ amount: 0.1 })), 'PHP')).toEqual([{ currency: 'PHP', centavos: -10000 }])
    // 1.15 * 100 is 114.99999999999999.
    expect(dayTotals([row({ transaction_type: 'credit', amount: 1.15 })], 'PHP')).toEqual([{ currency: 'PHP', centavos: 115 }])
    expect(total(row({ transaction_type: 'credit', amount: 4.35 }), row({ amount: 4.34 }))).toEqual(['+₱0.01'])
  })

  it('keeps currencies apart, the default one first', () => {
    const rows = [row({ currency: 'USD', amount: 12.5 }), row({ amount: 100 }), row({ currency: 'USD', transaction_type: 'credit', amount: 20 }), row({ currency: 'GBP', amount: 3 })]
    expect(total(...rows)).toEqual(['−₱100.00', '+$7.50', '−£3.00'])
    expect(dayTotals(rows, 'GBP').map((one) => one.currency)).toEqual(['GBP', 'USD', 'PHP'])
  })
})

describe('day names', () => {
  it('names today, the days beside it and any other by its date', () => {
    expect(['2026-03-12', '2026-03-11', '2026-03-13', '2026-03-10'].map((day) => dayHeading(day, TODAY))).toEqual(['Today', 'Yesterday', 'Tomorrow', 'Mar 10'])
    expect(dayHeading('2025-12-31', '2026-01-01')).toBe('Yesterday')
  })
  it('says the year when it is another one', () => expect([dayHeading('2025-03-12', TODAY), dayText('2025-03-12', TODAY), dayText(TODAY, TODAY)]).toEqual(['Mar 12, 2025', 'Mar 12, 2025', 'Mar 12']))
})

describe('cutDays', () => {
  const days = ['2026-03-12', '2026-03-12', '2026-03-11', '2026-03-10']
  const rows = days.map((day) => row({ transaction_date: `${day}T00:00:00` }))
  const cut = (offset: number, count: number): string[] => [...cutDays(rows, { offset, total: count })]
  it('cuts none on the only page', () => expect(cut(0, 4)).toEqual([]))
  it('cuts the last day of a page that more rows follow', () => expect(cut(0, 5)).toEqual(['2026-03-10']))
  it('cuts the first day of a later page', () => expect(cut(25, 29)).toEqual(['2026-03-12']))
  it('cuts both on a page in the middle', () => expect(cut(25, 60)).toEqual(['2026-03-12', '2026-03-10']))
  it('cuts none without rows', () => expect([...cutDays([], { offset: 25, total: 25 })]).toEqual([]))
})
