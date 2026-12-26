import { describe, it, expect } from 'vitest'
import type { AccountType, BudgetEntry, FullBudgetEntry, LimitedBudgetEntry, RecordPermissions, RecurringKind } from '../index'
import {
  KIND_LABELS, KIND_ORDER, automaticOffered, billVaries, billingKindChoices, groupByKind, isCappedEnd, kindChoiceFor, offeredKindChoices,
  settleKindChoice, settlementLabel,
} from './recurringKinds'

describe('settlementLabel', () => {
  it('names autopay and manual, and reads Scheduled when the entry names no settlement', () => {
    expect(settlementLabel('autopay')).toBe('Auto-pay')
    expect(settlementLabel('manual')).toBe('Manual')
    expect(settlementLabel(null)).toBe('Scheduled')
    expect(settlementLabel(undefined)).toBe('Scheduled')
  })
})

const perms: RecordPermissions = { can_edit: true, can_delete: true, can_post: true, can_revert: true, can_tag: true }

function full(id: number, kind: RecurringKind | null): FullBudgetEntry {
  return {
    view: 'full',
    id,
    entry_type: kind === null ? 'income' : 'expense',
    name: `Entry ${id}`,
    amount: 100,
    currency: 'PHP',
    cadence: 'monthly',
    next_occurrence: '2026-10-20T00:00:00Z',
    lead_time_days: 0,
    end_mode: 'indefinite',
    is_active: true,
    kind,
    tags: [],
    created_at: '2026-01-01T00:00:00Z',
    permissions: perms,
    created_by: null,
  }
}

/** A recurring transfer: an expense with a destination and no kind. */
const transfer = (id: number, into: number): FullBudgetEntry => ({ ...full(id, null), entry_type: 'expense', account_id: 1, transfer_to_account_id: into })

function limited(id: number): LimitedBudgetEntry {
  return {
    view: 'limited',
    id,
    permissions: perms,
    created_by: null,
    display_name: null,
    amount: 1,
    currency: 'PHP',
    entry_type: 'expense',
    cadence: 'monthly',
    next_occurrence: '2026-10-20T00:00:00Z',
    end_date: null,
    category_name: null,
    account: null,
    counterpart: null,
    tags: [],
  }
}

const TYPES = new Map<number, AccountType>([[1, 'checking'], [2, 'savings'], [3, 'credit'], [4, 'loan']])
const typeOf = (id: number) => TYPES.get(id)
const groupsOf = (entries: readonly BudgetEntry[]) => groupByKind(entries, typeOf).map((g) => [g.label, g.entries.map((e) => e.id)])

describe('groupByKind', () => {
  it('puts every kind of entry in its one group, in order', () => {
    const entries: BudgetEntry[] = [
      limited(1),
      full(2, null),
      full(3, 'bill'),
      full(4, 'cash'),
      full(5, 'installment'),
      full(6, 'subscription'),
      transfer(7, 2),
      transfer(8, 3),
      transfer(9, 4),
    ]
    expect(groupsOf(entries)).toEqual([
      ['Income', [2]],
      ['Bills', [3, 4, 7]],
      ['Subscriptions', [6]],
      ['Cards and loans', [5, 8, 9]],
      ['Shared with you', [1]],
    ])
  })

  it('has a subscription paid from a bank account under Subscriptions, and not one that ends or an ordinary bill', () => {
    const marked = { account_id: 1, billing_kind: 'subscription' as const }
    expect(groupsOf([
      { ...full(1, 'cash'), ...marked },
      { ...full(2, 'cash'), ...marked, end_mode: 'after_occurrences', max_occurrences: 3 },
      { ...full(3, 'cash'), ...marked, billing_kind: null },
      { ...full(4, 'bill'), account_id: 3, billing_kind: 'bill' },
    ])).toEqual([['Bills', [2, 3, 4]], ['Subscriptions', [1]]])
  })

  it('has a transfer to an account it does not know under Bills', () => {
    expect(groupsOf([transfer(1, 99)])).toEqual([['Bills', [1]]])
  })

  it('drops empty groups and keeps order within one', () => {
    expect(groupsOf([full(2, 'cash'), full(1, 'cash')])).toEqual([['Bills', [2, 1]]])
    expect(groupsOf([])).toEqual([])
  })

  it('has a label for every group in KIND_ORDER', () => {
    for (const key of KIND_ORDER) expect(KIND_LABELS[key]).toBeTruthy()
  })
})

describe('billVaries', () => {
  it('has a bill on a card, and one on a bank account that is marked so', () => {
    expect([
      { kind: 'bill' },
      { kind: 'cash', billing_kind: 'bill' as const },
      { kind: 'cash', billing_kind: 'subscription' as const },
      { kind: 'cash', billing_kind: null },
      // The mark of an entry that was a bill before it became an income or a transfer says nothing now.
      { kind: null, billing_kind: 'bill' as const },
      { kind: 'subscription', billing_kind: 'subscription' as const },
    ].map(billVaries)).toEqual([true, true, false, false, false, false])
  })
})

describe('billingKindChoices', () => {
  it('offers Automatic, Subscription and Bill when open-ended', () => {
    const choices = billingKindChoices(false)
    expect(choices.map((c) => c.id)).toEqual(['automatic', 'subscription', 'bill'])
    expect(choices.map((c) => c.billingKind)).toEqual([undefined, 'subscription', 'bill'])
  })

  it('offers Installment (clears the override) and Bill when capped', () => {
    const choices = billingKindChoices(true)
    expect(choices.map((c) => c.id)).toEqual(['installment', 'bill'])
    expect(choices.map((c) => c.billingKind)).toEqual([null, 'bill'])
  })
})

describe('kind choice transitions', () => {
  const ids = (capped: boolean, offerAutomatic: boolean) => offeredKindChoices(capped, offerAutomatic).map((c) => c.id)

  it('capped matches the server: runs-based end with a max set', () => {
    expect(isCappedEnd('after_occurrences', 6)).toBe(true)
    expect(isCappedEnd('after_occurrences', null)).toBe(false)
    expect(isCappedEnd('after_occurrences', undefined)).toBe(false)
    expect(isCappedEnd('indefinite', 6)).toBe(false)
    expect(isCappedEnd('on_date', null)).toBe(false)
  })

  it('opens an uncapped after-runs entry with no max as open-ended, not an installment', () => {
    expect(kindChoiceFor(isCappedEnd('after_occurrences', null), null)).toBe('automatic')
    expect(kindChoiceFor(isCappedEnd('after_occurrences', 12), null)).toBe('installment')
  })

  it('offers Automatic only to an entry with no stored non-null kind', () => {
    expect(automaticOffered(undefined)).toBe(true)
    expect(automaticOffered(null)).toBe(true)
    expect(automaticOffered('subscription')).toBe(false)
    expect(automaticOffered('bill')).toBe(false)
  })

  it('a capped card expense stored null, switched to open-ended, lands on a listed Automatic', () => {
    const opening = kindChoiceFor(true, null)
    expect(opening).toBe('installment')
    const after = settleKindChoice(false, opening, automaticOffered(null))
    expect(after).toBe('automatic')
    expect(ids(false, true)).toContain(after)
  })

  it('a stored subscription on a capped entry lands on Subscription when it goes open-ended', () => {
    const after = settleKindChoice(false, kindChoiceFor(true, 'subscription'), automaticOffered('subscription'))
    expect(after).toBe('subscription')
    expect(ids(false, false)).toContain(after)
  })

  it('keeps a bill a bill and a subscription a subscription across the Ends choice', () => {
    expect(settleKindChoice(true, 'bill', true)).toBe('bill')
    expect(settleKindChoice(false, 'bill', false)).toBe('bill')
    expect(settleKindChoice(false, 'subscription', false)).toBe('subscription')
    expect(settleKindChoice(true, 'subscription', false)).toBe('installment')
  })

  it('every settled pick is an offered option for every combination', () => {
    const choices = ['automatic', 'subscription', 'bill', 'installment'] as const
    for (const capped of [true, false]) {
      for (const offerAutomatic of [true, false]) {
        for (const choice of choices) {
          expect(ids(capped, offerAutomatic)).toContain(settleKindChoice(capped, choice, offerAutomatic))
        }
      }
    }
  })
})
