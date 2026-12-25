import { describe, expect, it } from 'vitest'
import type { Allocation } from '@tally-trace/shared'
import { budgetTotals, goalTotals } from './planTotals'

const allocation = (id: number, fields: Partial<Allocation>): Allocation => ({
  id,
  household_id: 1,
  name: `Allocation ${id}`,
  allocation_type: 'budget',
  currency: 'PHP',
  current_amount: 0,
  is_active: true,
  created_at: '2026-10-01T00:00:00Z',
  ...fields,
} as Allocation)

const goal = (id: number, fields: Partial<Allocation>): Allocation => allocation(id, { allocation_type: 'goal', ...fields })
const figures = (totals: ReturnType<typeof budgetTotals>) => totals.map(({ currency, part, whole }) => [currency, part, whole])

describe('budgetTotals', () => {
  it('adds up what is left of the limits, an overspent one below zero', () => {
    const budgets = [
      allocation(1, { target_amount: 10000, current_amount: 6000.1 }),
      allocation(2, { target_amount: 5000, current_amount: 5500.2 }),
    ]
    expect(figures(budgetTotals(budgets, 'PHP'))).toEqual([['PHP', 3499.7, 15000]])
  })

  it('leaves out paused ones, ones without a limit, and goals', () => {
    const budgets = [
      allocation(1, { target_amount: 1000, current_amount: 100 }),
      allocation(2, { target_amount: 9000, is_active: false }),
      allocation(3, { current_amount: 700 }),
      goal(4, { target_amount: 50000, current_amount: 100 }),
    ]
    expect(figures(budgetTotals(budgets, 'PHP'))).toEqual([['PHP', 900, 1000]])
    expect(budgetTotals([allocation(3, { current_amount: 700 })], 'PHP')).toEqual([])
  })

  it('never adds two currencies, and leads with the main one', () => {
    const budgets = [
      allocation(1, { currency: 'USD', target_amount: 100, current_amount: 25 }),
      allocation(2, { target_amount: 1000, current_amount: 100 }),
    ]
    expect(figures(budgetTotals(budgets, 'PHP'))).toEqual([['PHP', 900, 1000], ['USD', 75, 100]])
    expect(figures(budgetTotals(budgets, 'EUR'))).toEqual([['USD', 75, 100], ['PHP', 900, 1000]])
  })
})

describe('goalTotals', () => {
  it("adds up what is saved of the active goals' targets, each currency on its own", () => {
    const goals = [
      goal(1, { target_amount: 60000, current_amount: 20000 }),
      goal(2, { target_amount: 40000, current_amount: 41000 }),
      goal(3, { current_amount: 7000 }),
      goal(4, { target_amount: 9000, current_amount: 100, is_active: false }),
      goal(5, { currency: 'USD', target_amount: 500, current_amount: 50 }),
    ]
    expect(figures(goalTotals(goals, 'PHP'))).toEqual([['PHP', 61000, 100000], ['USD', 50, 500]])
  })

  it('says what a missing exchange rate leaves out', () => {
    const goals = [goal(1, { target_amount: 100, current_amount: 10, current_amount_complete: false, current_amount_missing: ['USD'] })]
    expect(goalTotals(goals, 'PHP')[0].note).toBe('Excludes USD: no exchange rate yet')
  })
})
