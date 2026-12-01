import { describe, it, expect } from 'vitest'
import type {
  BudgetEntry, FullTransaction, LimitedEvent, LimitedTransaction, RecordPermissions, SharedFullTransaction,
} from '../index'
import { isDetailed, isLimited, isLimitedEvent, isOwnerFull, isSharedFull } from '../index'
import type {
  Account, CashflowTimelineEvent, LimitedTimelineEvent, OverflowMove, TimelineEventAccount, TimelineEventDestination,
} from '../index'
import {
  entryName, isPinnableAccount, overflowPullsFrom, timelineEventAccountLabel, timelineEventAmount, timelineEventName, transactionDate,
  transactionDescription, upcomingItemAmount,
} from './records'

const none: RecordPermissions = { can_edit: false, can_delete: false, can_post: false, can_revert: false, can_tag: false }

const full: FullTransaction = {
  view: 'full',
  id: 1,
  account_id: 10,
  category_id: 5,
  amount: 100,
  currency: 'PHP',
  description: 'Groceries',
  transaction_type: 'debit',
  transaction_date: '2026-10-01T00:00:00',
  is_posted: true,
  is_reconciled: false,
  is_recurring: false,
  transfer_fee: 0,
  tags: [],
  created_at: '2026-10-01T00:00:00',
  permissions: { ...none, can_edit: true },
  created_by: 'Seth P.',
}

const sharedFull: SharedFullTransaction = {
  ...(({ category_id: _c, ...rest }) => rest)(full),
  view: 'shared_full',
  category_name: 'Food',
}

const limited: LimitedTransaction = {
  view: 'limited',
  id: 2,
  permissions: none,
  created_by: 'Demo P.',
  date: '2026-10-02T00:00:00',
  display_description: 'Expense',
  amount: 50,
  transfer_fee: null,
  currency: 'PHP',
  transaction_type: 'debit',
  is_posted: true,
  category_name: null,
  account: { id: null, name: 'Other account' },
  counterpart: null,
  tags: [],
}

describe('view guards', () => {
  it('tell the three shapes apart', () => {
    expect(isOwnerFull(full)).toBe(true)
    expect(isSharedFull(sharedFull)).toBe(true)
    expect(isLimited(limited)).toBe(true)
    expect(isLimited(full)).toBe(false)
    expect(isDetailed(full)).toBe(true)
    expect(isDetailed(sharedFull)).toBe(true)
    expect(isDetailed(limited)).toBe(false)
  })

  it('narrow the union so Full-only fields are readable', () => {
    const rows = [full, sharedFull, limited]
    const ids = rows.filter(isOwnerFull).map((t) => t.category_id)
    expect(ids).toEqual([5])
  })
})

describe('record readers', () => {
  it('read the date and description from any shape', () => {
    expect(transactionDate(full)).toBe('2026-10-01T00:00:00')
    expect(transactionDate(limited)).toBe('2026-10-02T00:00:00')
    expect(transactionDescription(full)).toBe('Groceries')
    expect(transactionDescription(limited)).toBe('Expense')
  })

  it('give null for a missing description', () => {
    expect(transactionDescription({ ...full, description: undefined })).toBeNull()
  })

  it('read the entry name from Full and Limited entries', () => {
    const entry = {
      view: 'limited', id: 3, permissions: none, created_by: null, display_name: 'Expense', amount: 1,
      currency: 'PHP', entry_type: 'expense', cadence: 'monthly', next_occurrence: '2026-11-01T00:00:00',
      end_date: null, category_name: null, account: null, counterpart: null, tags: [],
    } satisfies BudgetEntry
    expect(entryName(entry)).toBe('Expense')
  })
})

describe('isLimitedEvent', () => {
  it('is true only for events with view "limited"', () => {
    expect(isLimitedEvent({ view: 'limited' as const })).toBe(true)
    expect(isLimitedEvent({ view: undefined })).toBe(false)
  })
})

describe('timeline event readers', () => {
  const fullEvent = {
    date: '2026-10-05', name: 'Rent', amount: -500, type: 'expense', source: 'budget_entry' as const,
    source_id: 7, event_id: 'e1', running_balance: 100,
  }
  const limitedEvent = {
    view: 'limited' as const, public_id: 'e1', date: '2026-10-06', original_date: null, overdue: false,
    display_name: 'Loan payment', face_amount: 300, cash_delta: -300, currency: 'PHP' as const,
    account: { id: null, name: 'Other account' }, kind: 'loan_payment' as const, running_balance: 50,
  }

  it('read the name and cash effect from either shape', () => {
    expect(timelineEventName(fullEvent)).toBe('Rent')
    expect(timelineEventAmount(fullEvent)).toBe(-500)
    expect(timelineEventName(limitedEvent)).toBe('Loan payment')
    expect(timelineEventAmount(limitedEvent)).toBe(-300)
  })
})

describe('upcoming item amounts', () => {
  const limited: LimitedEvent = {
    view: 'limited', public_id: 'e1', date: '2026-10-20', original_date: null, overdue: false,
    display_name: 'Expense', face_amount: 300, cash_delta: 0, currency: 'PHP',
    account: { id: 5, name: 'Shared card' }, kind: 'expense',
  }

  it('lists a limited card charge billed later at its face amount, as money out', () => {
    expect(upcomingItemAmount(limited)).toEqual({ amount: 300, direction: 'out' })
  })

  it('reads income and transfers by their kind and cash side', () => {
    expect(upcomingItemAmount({ ...limited, kind: 'income' as const, cash_delta: 300 })).toEqual({ amount: 300, direction: 'in' })
    expect(upcomingItemAmount({ ...limited, kind: 'transfer' as const, cash_delta: 250 })).toEqual({ amount: 300, direction: 'in' })
    expect(upcomingItemAmount({ ...limited, kind: 'transfer' as const, cash_delta: -300 })).toEqual({ amount: 300, direction: 'out' })
    expect(upcomingItemAmount({ ...limited, kind: 'card_payment' as const, cash_delta: -300 })).toEqual({ amount: 300, direction: 'out' })
  })

  it('lists a Household occurrence at its face amount, not its zero cash effect, with no direction', () => {
    const occurrence: LimitedEvent = { ...limited, kind: 'household', face_amount: 1200, cash_delta: 0, account: { id: null, name: 'Card payment' } }
    expect(upcomingItemAmount(occurrence)).toEqual({ amount: 1200, direction: null })
  })

  it('keeps a full item as before', () => {
    const full = { name: 'Rent', amount: 500, due_date: '2026-11-01', entry_type: 'expense', source: 'budget_entry' as const, source_id: 7 }
    expect(upcomingItemAmount(full)).toEqual({ amount: 500, direction: 'out' })
    expect(upcomingItemAmount({ ...full, entry_type: 'income' })).toEqual({ amount: 500, direction: 'in' })
  })
})

describe('timelineEventAccountLabel', () => {
  const event: CashflowTimelineEvent = {
    date: '2026-11-05', name: 'Rent', amount: -500, type: 'expense', source: 'budget_entry',
    source_id: 7, event_id: 'e1', running_balance: 100, currency: 'PHP',
  }
  const leg = (account_name: string | null, amount: number, currency: 'PHP' | 'USD' = 'PHP'): TimelineEventAccount => ({
    account_id: account_name === null ? null : 1, account_name, amount, currency,
  })
  const limited: LimitedTimelineEvent = {
    view: 'limited', public_id: 'e1', date: '2026-11-06', original_date: null, overdue: false,
    display_name: 'Loan payment', face_amount: 300, cash_delta: -300, currency: 'PHP',
    account: { id: 4, name: 'Joint account' }, kind: 'loan_payment', running_balance: 50,
  }

  it('names a limited event by its account, or a dash without one', () => {
    expect(timelineEventAccountLabel(limited)).toBe('Joint account')
    expect(timelineEventAccountLabel({ ...limited, account: null })).toBe('—')
  })

  it('shows a dash for a full event with no legs', () => {
    expect(timelineEventAccountLabel(event)).toBe('—')
    expect(timelineEventAccountLabel({ ...event, accounts: [] })).toBe('—')
  })

  it('names one leg, or Unassigned for an accountless one', () => {
    expect(timelineEventAccountLabel({ ...event, accounts: [leg('Checking', -500)] })).toBe('Checking')
    expect(timelineEventAccountLabel({ ...event, accounts: [leg(null, -500)] })).toBe('Unassigned')
  })

  it('reads a same-currency transfer as from → to, whatever the leg order', () => {
    const accounts = [leg('Savings', -2025), leg('Checking', 2000)]
    expect(timelineEventAccountLabel({ ...event, accounts })).toBe('Savings → Checking')
    expect(timelineEventAccountLabel({ ...event, accounts: [...accounts].reverse() })).toBe('Savings → Checking')
  })

  it('adds currency codes to a cross-currency transfer', () => {
    const accounts = [leg('PHP Checking', -5800, 'PHP'), leg('USD Savings', 100, 'USD')]
    expect(timelineEventAccountLabel({ ...event, accounts })).toBe('PHP Checking (PHP) → USD Savings (USD)')
  })

  it('joins legs of the same sign, or more than two, with commas', () => {
    expect(timelineEventAccountLabel({ ...event, accounts: [leg('A', -1), leg('B', -2)] })).toBe('A, B')
    expect(timelineEventAccountLabel({ ...event, accounts: [leg('A', -1), leg('B', 2), leg(null, 3)] }))
      .toBe('A, B, Unassigned')
    expect(timelineEventAccountLabel({ ...event, accounts: [leg('A', 0), leg('B', 2)] })).toBe('A, B')
  })

  // STU-807: a payment into a card, loan or spending wallet names where the money goes.
  const dest = (account_name: string, currency: 'PHP' | 'USD' = 'PHP'): TimelineEventDestination => ({
    account_id: 9, account_name, currency,
  })

  it.each([
    { kind: 'loan (recurring transfer)', source: 'budget_entry', to: 'Car Loan' },
    { kind: 'wallet (pending transfer)', source: 'transaction', to: 'GCash' },
    { kind: 'loan (pending transfer)', source: 'transaction', to: 'Car Loan' },
    { kind: 'loan payable', source: 'loan', to: 'Car Loan' },
    { kind: 'card statement', source: 'statement', to: 'BDO Amex' },
  ] as const)('shows payer and destination for a single cash outflow: $kind', ({ source, to }) => {
    const paid: CashflowTimelineEvent = { ...event, source, accounts: [leg('Security Bank', -3000)], to_account: dest(to) }
    expect(timelineEventAccountLabel(paid)).toBe(`Security Bank → ${to}`)
  })

  it('keeps the label of a payable with no single negative cash leg', () => {
    const payable: CashflowTimelineEvent = { ...event, source: 'loan', to_account: dest('Car Loan') }
    expect(timelineEventAccountLabel({ ...payable, accounts: [] })).toBe('—')
    expect(timelineEventAccountLabel({ ...payable, accounts: [leg('Security Bank', 0)] })).toBe('Security Bank')
    expect(timelineEventAccountLabel({ ...payable, accounts: [leg('A', -1), leg('B', -2)] })).toBe('A, B')
    const statement: CashflowTimelineEvent = { ...payable, source: 'statement', to_account: dest('BDO Amex') }
    expect(timelineEventAccountLabel({ ...statement, accounts: [leg('A', -1), leg('B', -2)] })).toBe('A, B')
  })

  it.each([
    { kind: 'card', to: 'Card' },
    { kind: 'wallet', to: 'Wallet' },
  ] as const)('formats payer and destination currencies: $kind', ({ to }) => {
    const paid: CashflowTimelineEvent = { ...event, accounts: [leg('Checking', -5800, 'PHP')], to_account: dest(to, 'USD') }
    expect(timelineEventAccountLabel(paid)).toBe(`Checking (PHP) → ${to} (USD)`)
  })

  it('shows only the payer when the destination is null', () => {
    expect(timelineEventAccountLabel({ ...event, accounts: [leg('Checking', -400)], to_account: null })).toBe('Checking')
    expect(timelineEventAccountLabel({ ...event, accounts: [leg('Checking', -400)] })).toBe('Checking')
  })

  it('shows the destination in a pinned outflow and keeps the pinned two-leg label', () => {
    const outflow: CashflowTimelineEvent = { ...event, accounts: [leg('Checking', -1500)], to_account: dest('PHP Card') }
    expect(timelineEventAccountLabel(outflow)).toBe('Checking → PHP Card')
    const move: CashflowTimelineEvent = {
      ...event, type: 'transfer', amount: -2025, accounts: [leg('Checking', -2025), leg('Savings', 2000)], to_account: null,
    }
    expect(timelineEventAccountLabel(move)).toBe('Checking → Savings')
  })

  it('keeps limited-event rendering', () => {
    expect(timelineEventAccountLabel(limited)).toBe('Joint account')
    expect(timelineEventAccountLabel({ ...limited, account: null })).toBe('—')
    const cardPayment: LimitedTimelineEvent = { ...limited, kind: 'card_payment' }
    expect(timelineEventAccountLabel(cardPayment)).toBe('Joint account')
  })

  it('keeps account labels outside the new single-outflow case', () => {
    // An ordinary cash-to-cash transfer, with or without a null destination.
    const move = [leg('Savings', -2025), leg('Checking', 2000)]
    expect(timelineEventAccountLabel({ ...event, accounts: move, to_account: null })).toBe('Savings → Checking')
    expect(timelineEventAccountLabel({ ...event, accounts: move, to_account: dest('Card') })).toBe('Savings → Checking')
    // Single-leg inflows name their account only.
    expect(timelineEventAccountLabel({ ...event, amount: 500, accounts: [leg('Checking', 500)], to_account: null })).toBe('Checking')
    expect(timelineEventAccountLabel({ ...event, amount: 500, accounts: [leg('Checking', 500)], to_account: dest('Card') }))
      .toBe('Checking')
    // A single outflow with no destination (an expense) names its account only.
    expect(timelineEventAccountLabel({ ...event, accounts: [leg('Checking', -500)], to_account: null })).toBe('Checking')
    expect(timelineEventAccountLabel({ ...event, accounts: [leg(null, -50)], to_account: null })).toBe('Unassigned')
  })
})

describe('isPinnableAccount', () => {
  const base: Pick<Account, 'account_type' | 'is_active' | 'is_spending_wallet' | 'my_role'> = {
    account_type: 'checking', is_active: true, is_spending_wallet: false, my_role: 'owner',
  }

  it('accepts an active cash account held directly', () => {
    expect(isPinnableAccount(base)).toBe(true)
    for (const my_role of ['admin', 'editor', 'viewer'] as const) {
      expect(isPinnableAccount({ ...base, my_role })).toBe(true)
    }
    for (const account_type of ['cash', 'e_wallet', 'savings'] as const) {
      expect(isPinnableAccount({ ...base, account_type })).toBe(true)
    }
    expect(isPinnableAccount({ account_type: 'savings', my_role: 'owner' })).toBe(true)
  })

  it('rejects a Household tag viewer, an inactive account, a card, a loan and a wallet', () => {
    expect(isPinnableAccount({ ...base, my_role: 'tag_viewer' })).toBe(false)
    expect(isPinnableAccount({ ...base, is_active: false })).toBe(false)
    expect(isPinnableAccount({ ...base, account_type: 'credit' })).toBe(false)
    expect(isPinnableAccount({ ...base, account_type: 'loan' })).toBe(false)
    expect(isPinnableAccount({ ...base, is_spending_wallet: true })).toBe(false)
  })
})

describe('overflowPullsFrom', () => {
  const move = (date: string, from: number, to: number, amount: number): OverflowMove => ({
    date, name: `Bill ${date}`, from_account_id: from, from_account_name: `Acct ${from}`,
    to_account_id: to, to_account_name: `Acct ${to}`, amount,
  })

  it('keeps only the moves out of the account, in date order', () => {
    const moves = [move('2026-11-20', 7, 3, 500), move('2026-11-05', 3, 7, 200), move('2026-11-02', 7, 4, 100)]
    expect(overflowPullsFrom(moves, 7).map((m) => [m.date, m.to_account_id, m.amount])).toEqual([
      ['2026-11-02', 4, 100],
      ['2026-11-20', 3, 500],
    ])
  })

  it('is empty when the account covers nothing, and leaves the input alone', () => {
    const moves = [move('2026-11-05', 3, 7, 200)]
    expect(overflowPullsFrom(moves, 7)).toEqual([])
    expect(overflowPullsFrom([], 7)).toEqual([])
    expect(moves).toHaveLength(1)
  })
})
