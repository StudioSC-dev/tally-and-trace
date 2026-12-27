import { entryAmountOn } from '@tally-trace/shared'
import type { Account, EntryOccurrence, EntryOccurrences, FullBudgetEntry, LimitedBudgetEntry, SharedFullBudgetEntry } from '@tally-trace/shared'
import { describe, expect, it } from 'vitest'
import { onePressPayment } from './onePress'
import type { FreshBill, RowShows } from './onePress'

const DAY = '2026-03-10'
const TODAY = '2026-03-11'
const YES = { can_edit: true, can_delete: true, can_post: true, can_revert: true, can_tag: true }
const NO = { can_edit: false, can_delete: false, can_post: false, can_revert: false, can_tag: false }

const bill: FullBudgetEntry = {
  view: 'full', id: 5, entry_type: 'expense', name: 'Water', amount: 1000, currency: 'PHP', cadence: 'monthly', next_occurrence: `${DAY}T00:00:00`,
  lead_time_days: 0, end_mode: 'indefinite', account_id: 16, is_active: true, kind: 'cash', settlement: 'manual', tags: [], created_at: '2025-06-01T00:00:00',
  permissions: YES, created_by: 'Mara S.',
}
const account = { id: 16, name: 'Joint account', account_type: 'savings', currency: 'PHP', permissions: { can_edit: true, can_add_transactions: true } } as unknown as Account
const occurrence: EntryOccurrence = { occurrence_date: DAY, effective_date: DAY, due: true, linked: null, skipped_before: 0, omitted_before: 0 }
const later: EntryOccurrence = { ...occurrence, occurrence_date: '2026-04-10', effective_date: '2026-04-10', due: false, skipped_before: 1 }
const listing: EntryOccurrences = {
  entry_id: 5, today: TODAY, capped: false, kind: 'cash', due_unposted: 1, oldest_due: DAY, latest_due: DAY, oldest_unrecorded: DAY, omitted: 0, occurrences: [occurrence, later],
}
const shown: RowShows = { day: DAY, amount: 1000, currency: 'PHP' }

interface Read {
  entry?: Partial<FullBudgetEntry>
  listing?: Partial<EntryOccurrences>
  occurrence?: Partial<EntryOccurrence>
  account?: Partial<Account> | null
}
const read = (over: Read = {}): FreshBill => ({
  entry: { ...bill, ...over.entry },
  listing: { ...listing, occurrences: [{ ...occurrence, ...over.occurrence }, later], ...over.listing },
  account: over.account === null ? null : ({ ...account, ...over.account } as Account),
})
const pressed = (over: Read = {}, row: RowShows | undefined = shown) => onePressPayment(DAY, row, read(over))
const PAID = { occurrence_date: `${DAY}T00:00:00Z`, transaction_date: `${DAY}T00:00:00Z`, confirmed_due_date: DAY, confirmed_amount: 1000 }

describe('one press', () => {
  it('each condition that fails opens the form', () => {
    expect(pressed()).toEqual(PAID)
    const joint: SharedFullBudgetEntry = { ...bill, view: 'shared_full', category_name: null }
    expect(onePressPayment(DAY, shown, { ...read(), entry: joint })).toEqual(PAID)

    const limited = { view: 'limited', id: 5, permissions: YES } as LimitedBudgetEntry
    expect(onePressPayment(DAY, shown, { ...read(), entry: limited }), 'a bill shown in part').toBeNull()
    expect(onePressPayment(DAY, undefined, read()), 'a row without a date and an amount').toBeNull()

    const fails: Record<string, Read> = {
      income: { entry: { entry_type: 'income', kind: null } },
      'a transfer': { entry: { transfer_to_account_id: 13, kind: null } },
      // Each by itself, whatever kind it comes with.
      'income called cash': { entry: { entry_type: 'income' } },
      'a transfer called cash': { entry: { transfer_to_account_id: 13 } },
      "a card's subscription": { entry: { kind: 'subscription' } },
      "a card's bill": { entry: { kind: 'bill' } },
      'an installment': { entry: { kind: 'installment' } },
      'a bill that varies': { entry: { billing_kind: 'bill' } },
      'a role taken away on the bill': { entry: { permissions: NO } },
      'a role taken away on its account': { account: { permissions: { ...account.permissions, can_add_transactions: false } } },
      'no account': { entry: { account_id: undefined }, account: null },
      'an account that moved on since it was read': { entry: { account_id: 17 } },
      'a bill in another currency than its account': { account: { currency: 'USD' } },
      'an amount changed since': { entry: { amount: 1000.01 } },
      'a currency changed since': { entry: { currency: 'USD' }, account: { currency: 'USD' } },
      'a date that is not the next one': { entry: { next_occurrence: '2026-02-10T00:00:00' } },
      'an earlier date unpaid': { listing: { oldest_unrecorded: '2026-02-10' } },
      'an earlier date before it': { occurrence: { skipped_before: 1 } },
      'an earlier date left out of the list': { occurrence: { omitted_before: 1 } },
      'another date missed': { listing: { due_unposted: 2 } },
      'a date that is not the first listed': { listing: { occurrences: [later, occurrence] } },
      'a date no longer on the schedule': { listing: { occurrences: [] } },
      'a date moved earlier': { occurrence: { effective_date: '2026-03-08' } },
      'a date moved later': { occurrence: { effective_date: '2026-03-14', due: false }, listing: { due_unposted: 0 } },
      'a held payment': { occurrence: { linked: 'pending' } },
      'a payment held on another account': { occurrence: { held_elsewhere: true } },
      'a posted payment': { occurrence: { linked: 'posted' } },
      'more than one payment': { occurrence: { linked: 'ambiguous' } },
    }
    for (const [what, over] of Object.entries(fails)) expect(pressed(over), what).toBeNull()

    expect(pressed({}, { ...shown, day: '2026-03-09' }), 'another day shown').toBeNull()
    expect(pressed({}, { ...shown, amount: 999 }), 'another amount shown').toBeNull()
    expect(pressed({}, { ...shown, currency: 'USD' }), 'another currency shown').toBeNull()
    // A day that both moved to is still one that was moved by hand.
    expect(pressed({ occurrence: { effective_date: '2026-03-08' } }, { ...shown, day: '2026-03-08' }), 'moved, and shown so').toBeNull()
  })

  it('the date and amount of an untouched form', () => {
    const on = (day: string, due: boolean) =>
      onePressPayment(day, { ...shown, day }, read({ entry: { next_occurrence: `${day}T00:00:00` }, listing: { due_unposted: due ? 1 : 0, oldest_unrecorded: day }, occurrence: { occurrence_date: day, effective_date: day, due } }))
    // Overdue and today by the due date, one that is still to come by today.
    expect(on('2026-02-10', true)).toEqual({ ...PAID, occurrence_date: '2026-02-10T00:00:00Z', transaction_date: '2026-02-10T00:00:00Z', confirmed_due_date: '2026-02-10' })
    expect(on(TODAY, true)).toMatchObject({ transaction_date: `${TODAY}T00:00:00Z`, confirmed_due_date: TODAY })
    expect(on('2026-03-20', false)).toMatchObject({ transaction_date: `${TODAY}T00:00:00Z`, confirmed_due_date: '2026-03-20', occurrence_date: '2026-03-20T00:00:00Z' })

    // The last payment's own amount, which is the one that the row shows.
    const last = { end_mode: 'after_occurrences', max_occurrences: 1, final_amount: 433.21 } as const
    expect(entryAmountOn({ ...bill, ...last }, DAY)).toBe(433.21)
    expect(pressed({ entry: last }, { ...shown, amount: 433.21 })).toEqual({ ...PAID, confirmed_amount: 433.21 })
    expect(pressed({ entry: last })).toBeNull()
  })

  it('what varies', () => {
    const varies = { billing_kind: 'bill' } as const
    expect(pressed({ entry: varies })).toBeNull()
    expect(pressed({ entry: { ...varies, kind: 'bill' } })).toBeNull()
    expect(pressed({ entry: { billing_kind: null } })).toEqual(PAID)
    // A stored subscription with an end is a fixed bill.
    expect(pressed({ entry: { billing_kind: 'subscription', end_mode: 'after_occurrences', max_occurrences: 3 } })).toEqual(PAID)
  })
})
