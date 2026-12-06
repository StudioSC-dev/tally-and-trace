import { describe, expect, it } from 'vitest'
import { restoreMarkPaidDraft } from '@tally-trace/shared'
import type { CurrencyCode } from '@tally-trace/shared'
import { buildMarkPaidDraft } from './markPaidDraft'
import type { MarkPaidDraftInput } from './markPaidDraft'

const base: MarkPaidDraftInput = {
  entryId: 9,
  name: 'Globe at Home',
  occurrenceDate: '2026-03-18',
  action: 'posted',
  day: '2026-03-18',
  amount: '1299',
  received: '',
  chargeCurrency: 'PHP',
  payFrom: { shown: true, pick: 2, makeEntryAccount: false, entryAccountId: 1 },
}

const occurrences = [{ occurrence_date: '2026-03-18', linked: null }]
const currencies = new Map<number, CurrencyCode>([[1, 'PHP'], [2, 'PHP']])

describe('mark paid draft', () => {
  it('mark paid draft keeps Pay from and the default checkbox', () => {
    // The default: another account picked, checkbox unticked.
    const unticked = buildMarkPaidDraft(base)
    expect(unticked.account_id).toBe(2)
    expect(unticked.make_entry_account).toBe(false)
    expect(unticked.charge_currency).toBe('PHP')

    const ticked = buildMarkPaidDraft({ ...base, payFrom: { ...base.payFrom, makeEntryAccount: true } })
    expect(ticked.account_id).toBe(2)
    expect(ticked.make_entry_account).toBe(true)

    // Restoring on unchanged data gives back the same pick and checkbox.
    for (const draft of [unticked, ticked]) {
      const restored = restoreMarkPaidDraft({ draft, occurrences, offeredAccountIds: [1, 2], entryAccountId: 1, currencies })
      expect(restored.pick).toBe(2)
      expect(restored.makeEntryAccount).toBe(draft.make_entry_account)
      expect(restored.occurrenceDate).toBe('2026-03-18')
      expect(restored.amount).toBe('1299')
    }

    // Hidden or on the entry's own account: neither field is kept, only the currency.
    for (const payFrom of [
      { ...base.payFrom, shown: false },
      { ...base.payFrom, pick: null },
      { ...base.payFrom, pick: 1, makeEntryAccount: true },
    ]) {
      const plain = buildMarkPaidDraft({ ...base, payFrom })
      expect(plain).not.toHaveProperty('account_id')
      expect(plain).not.toHaveProperty('make_entry_account')
      expect(plain.charge_currency).toBe('PHP')
    }
  })
})
