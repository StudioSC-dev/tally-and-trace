import { describe, it, expect } from 'vitest'
import type { CurrencyCode } from './currency'
import { payFromRequestFields, payFromShown, restoreMarkPaidDraft } from './payFrom'
import type { PayFromDraftInput } from './payFrom'

const open = { linked: null } as const
const base = { view: 'full', entry_type: 'expense', transfer_to_account_id: null, capped: false, occurrence: open } as const

describe('payFromShown', () => {
  it('payFromShown only for open-ended expenses with an unlinked occurrence', () => {
    // Open-ended expenses (bill, subscription, cash expense, expense ending on a date) are all
    // the same shape here: an uncapped expense with an unlinked occurrence.
    expect(payFromShown(base)).toBe(true)
    // Income, recurring transfer, capped installment, capped bill, capped cash expense.
    expect(payFromShown({ ...base, entry_type: 'income' })).toBe(false)
    expect(payFromShown({ ...base, transfer_to_account_id: 7 })).toBe(false)
    expect(payFromShown({ ...base, capped: true })).toBe(false)
    // Linked occurrences.
    expect(payFromShown({ ...base, occurrence: { linked: 'pending' } })).toBe(false)
    expect(payFromShown({ ...base, occurrence: { linked: 'posted' } })).toBe(false)
    expect(payFromShown({ ...base, occurrence: { linked: 'ambiguous' } })).toBe(false)
    // Non-creator and not-yet-loaded.
    expect(payFromShown({ ...base, view: 'shared_full' })).toBe(false)
    expect(payFromShown({ ...base, view: 'limited' })).toBe(false)
    expect(payFromShown({ ...base, view: undefined })).toBe(false)
    expect(payFromShown({ ...base, occurrence: null })).toBe(false)
  })
})

describe('payFromRequestFields', () => {
  const entryAccountId = 1
  it('sends neither field while hidden', () => {
    expect(payFromRequestFields({ shown: false, pick: 2, entryAccountId, makeEntryAccount: true })).toEqual({})
  })
  it('sends neither field without a pick or on the entry account', () => {
    expect(payFromRequestFields({ shown: true, pick: null, entryAccountId, makeEntryAccount: true })).toEqual({})
    expect(payFromRequestFields({ shown: true, pick: 1, entryAccountId, makeEntryAccount: true })).toEqual({})
  })
  it('sends only the account for another account unticked', () => {
    expect(payFromRequestFields({ shown: true, pick: 2, entryAccountId, makeEntryAccount: false })).toEqual({ account_id: 2 })
  })
  it('sends both fields for another account ticked', () => {
    expect(payFromRequestFields({ shown: true, pick: 2, entryAccountId, makeEntryAccount: true })).toEqual({ account_id: 2, make_entry_account: true })
  })
})

describe('restoreMarkPaidDraft', () => {
  const occurrences = [
    { occurrence_date: '2026-11-05', linked: null },
    { occurrence_date: '2026-12-05', linked: 'pending' },
  ] as const
  const currencies = new Map<number, CurrencyCode>([
    [1, 'PHP'],
    [2, 'USD'],
    [3, 'PHP'],
  ])
  const draft: PayFromDraftInput = { occurrenceDate: '2026-11-05', day: '2026-11-07', amount: '12.50', account_id: 2, make_entry_account: true, charge_currency: 'USD' }
  const restore = (over: Partial<PayFromDraftInput>, offered: number[] = [1, 2, 3]) =>
    restoreMarkPaidDraft({ draft: { ...draft, ...over }, occurrences, offeredAccountIds: offered, entryAccountId: 1, currencies })

  it('restores a draft with no pick exactly as saved, even on a linked occurrence', () => {
    const plain: PayFromDraftInput = { occurrenceDate: '2026-12-05', day: '2026-12-06', amount: '9' }
    expect(restoreMarkPaidDraft({ draft: plain, occurrences, offeredAccountIds: [1], entryAccountId: 1, currencies })).toEqual({
      occurrenceDate: '2026-12-05', day: '2026-12-06', amount: '9', pick: null, makeEntryAccount: false,
    })
  })

  it('restores a draft picking the entry account as a plain one', () => {
    expect(restore({ account_id: 1, make_entry_account: undefined, charge_currency: 'PHP', amount: '9' })).toEqual({
      occurrenceDate: '2026-11-05', day: '2026-11-07', amount: '9', pick: null, makeEntryAccount: false,
    })
  })

  it('restores a legacy draft without charge_currency and keeps its amount', () => {
    const legacy: PayFromDraftInput = { occurrenceDate: '2026-12-05', day: null, amount: '450' }
    expect(restoreMarkPaidDraft({ draft: legacy, occurrences, offeredAccountIds: [1], entryAccountId: 1, currencies }).amount).toBe('450')
  })

  it('restores everything for an unlinked occurrence and an offered account', () => {
    expect(restore({})).toEqual({ occurrenceDate: '2026-11-05', day: '2026-11-07', amount: '12.50', pick: 2, makeEntryAccount: true })
  })

  it('drops the typed amount when the picked account currency differs from the charge currency', () => {
    expect(restore({ charge_currency: 'PHP' }).amount).toBeNull()
  })

  it('falls back to the entry account unticked when the account is no longer offered', () => {
    expect(restore({}, [1, 3])).toEqual({ occurrenceDate: '2026-11-05', day: '2026-11-07', amount: null, pick: null, makeEntryAccount: false })
  })

  it('keeps the typed amount on that fallback when the currency does not change', () => {
    expect(restore({ account_id: 3, charge_currency: 'PHP', amount: '800' }, [1])).toEqual({
      occurrenceDate: '2026-11-05', day: '2026-11-07', amount: '800', pick: null, makeEntryAccount: false,
    })
  })

  it('drops the pick and checkbox when the occurrence is now linked and keeps the occurrence selected', () => {
    expect(restore({ occurrenceDate: '2026-12-05', charge_currency: 'PHP', amount: '800' })).toEqual({
      occurrenceDate: '2026-12-05', day: '2026-11-07', amount: '800', pick: null, makeEntryAccount: false,
    })
  })

  it('drops the typed amount on a now linked occurrence when the entry account currency differs', () => {
    expect(restore({ occurrenceDate: '2026-12-05' }).amount).toBeNull()
  })

  it('restores nothing of the draft when the occurrence is no longer listed', () => {
    expect(restore({ occurrenceDate: '2027-01-05' })).toEqual({ occurrenceDate: null, day: null, amount: null, pick: null, makeEntryAccount: false })
  })

  it('restores a pick that is now the entry account as the entry account, unticked', () => {
    expect(restore({ account_id: 1, charge_currency: 'PHP', amount: '800' })).toEqual({
      occurrenceDate: '2026-11-05', day: '2026-11-07', amount: '800', pick: null, makeEntryAccount: false,
    })
  })

  it('restores nothing of the draft when its pick is now the entry account and the occurrence is gone', () => {
    // The entry moved to the picked account and the occurrence was recorded elsewhere, both before Edit.
    expect(restore({ occurrenceDate: '2027-01-05', account_id: 1, charge_currency: 'PHP', amount: '800' })).toEqual({
      occurrenceDate: null, day: null, amount: null, pick: null, makeEntryAccount: false,
    })
  })

  it('drops a typed USD amount restored onto a PHP bill', () => {
    expect(restore({ account_id: 9, charge_currency: 'USD', amount: '12.50' }, [1]).amount).toBeNull()
  })
})
