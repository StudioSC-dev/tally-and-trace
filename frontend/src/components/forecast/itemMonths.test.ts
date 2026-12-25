import { describe, expect, it } from 'vitest'
import type { CashflowTimelineEvent, LimitedTimelineEvent } from '@tally-trace/shared'
import { monthsOf } from './itemMonths'

const item = (date: string, amount: number): CashflowTimelineEvent => ({ event_id: date, date, name: 'Bill', amount, type: amount < 0 ? 'expense' : 'income', source: 'budget_entry', source_id: 1, running_balance: 0, currency: 'PHP' })
const part: LimitedTimelineEvent = { view: 'limited', public_id: 'p', date: '2027-04-30', original_date: null, overdue: false, display_name: 'Household item', face_amount: 900, cash_delta: -300.3, currency: 'PHP', account: null, kind: 'expense', running_balance: 0 }

describe('the months of a list', () => {
  it('have their items and what those add up to', () => {
    const months = monthsOf([item('2026-12-31', -0.1), item('2027-04-01T00:00:00', 0.1), item('2027-04-02', 0.2), part])
    expect(months.map(({ name, events, moneyIn, moneyOut }) => [name, events.length, moneyIn, moneyOut])).toEqual([
      ['December 2026', 1, 0, 0.1],
      ['April 2027', 3, 0.3, 300.3],
    ])
  })

  it('are none without items', () => expect(monthsOf([])).toEqual([]))
})
