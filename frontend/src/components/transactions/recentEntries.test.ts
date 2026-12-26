import { describe, expect, it } from 'vitest'
import type { Transaction } from '../../store/api'
import { recentEntriesOf } from './recentEntries'

const usable = { accounts: new Map([[11, 'PHP'], [31, 'USD']]), categories: new Set([23]) }
const row = (over: Record<string, unknown> = {}): Transaction =>
  ({ id: 1, view: 'full', description: 'Lunch', amount: 250, currency: 'PHP', account_id: 11, category_id: 23, budget_entry_id: null, transaction_type: 'debit', is_posted: true, ...over }) as unknown as Transaction

describe('recent entries', () => {
  it('are the first three that can be entered again, as they came', () => {
    const rows = [
      row({ description: 'Lunch' }),
      row({ description: 'Grab', amount: 180, account_id: 31, currency: 'USD', category_id: null }),
      row({ description: 'Coffee', category_id: 99 }),
      row({ description: 'Bread' }),
    ]
    expect(recentEntriesOf(rows, usable)).toEqual([
      { description: 'Lunch', amount: 250, currency: 'PHP', accountId: 11, categoryId: 23 },
      { description: 'Grab', amount: 180, currency: 'USD', accountId: 31 },
      { description: 'Coffee', amount: 250, currency: 'PHP', accountId: 11 },
    ])
  })

  it.each([
    ['no description', { description: null }],
    ['a blank description', { description: '   ' }],
    ['an amount of zero', { amount: 0 }],
    ['a recurring entry', { budget_entry_id: 7 }],
    ['an account that takes no entries', { account_id: 12 }],
    ['an amount in a currency its account no longer has', { currency: 'JPY' }],
    ['only part of it to see', { view: 'limited' }],
  ])('leave out a row with %s', (_, over) => {
    expect(recentEntriesOf([row(over), row({ description: 'Kept' })], usable).map((entry) => entry.description)).toEqual(['Kept'])
  })

  it('leave out a description that a newer one has, and not one of a row left out', () => {
    const rows = [row({ description: 'LUNCH ', amount: 0 }), row({ description: ' Lunch', amount: 1 }), row({ description: 'lunch  ', amount: 2 })]
    expect(recentEntriesOf(rows, usable).map(({ description, amount }) => [description, amount])).toEqual([['Lunch', 1]])
  })
})
