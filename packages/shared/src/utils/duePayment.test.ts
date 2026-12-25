import { describe, it, expect } from 'vitest'
import type { CardStatementDue, DashboardDue, DueChanged, EntryOccurrence, FullTransaction, Payable, RecurringMissed, UpcomingOccurrence } from '../types/api'
import { amountsOwedOn, cardDueMarker, confirmationFields, confirmedOccurrence, confirmLine, entryAmountOn, entryDue, heldDueMarker, movedOccurrence, occurrenceForAmount, readDueChanged, shortDay } from './duePayment'

const NO_OCCURRENCES = { items: [], total: 0, auto_post_scheduled: false }
const due = (over: Partial<DashboardDue> = {}): DashboardDue => ({
  payables: [],
  upcoming_this_month: [],
  card_charges: [],
  missed: [],
  card_statements_due: [],
  installment_review: [],
  installment_auto_post: [],
  autopay_due: [],
  auto_post_scheduled: false,
  today: '2027-03-15',
  linked_pending: [],
  upcoming_occurrences: NO_OCCURRENCES,
  subscription_occurrences: NO_OCCURRENCES,
  unposted: { items: [], total: 0, page: 1, page_size: 25, has_more: false },
  ...over,
})

const held = (over: Partial<FullTransaction> = {}): FullTransaction => ({
  view: 'full',
  id: 40,
  account_id: 1,
  budget_entry_id: 7,
  amount: 1500,
  currency: 'PHP',
  description: 'Rent',
  transaction_type: 'debit',
  transaction_date: '2027-03-15T00:00:00',
  is_posted: false,
  is_reconciled: false,
  is_recurring: true,
  transfer_fee: 0,
  tags: [],
  created_at: '2027-03-01T00:00:00Z',
  permissions: { can_edit: true, can_delete: true, can_post: true, can_revert: false, can_tag: true },
  created_by: 'Test U.',
  ...over,
})

const missedRow = (over: Partial<RecurringMissed>): RecurringMissed =>
  ({ view: 'full', entry_id: 7, name: 'Loan', is_transfer: true, pending_transaction_ids: [], count: 1, unlinked_count: 1, ...over }) as RecurringMissed
const payableRow = (over: Partial<Payable>): Payable => ({ name: 'Row', due_date: '2027-03-15', amount: 1, source: 'budget_entry', source_id: 7, ...over }) as Payable
const occurrenceRow = (over: Partial<UpcomingOccurrence>): UpcomingOccurrence => ({ view: 'full', entry_id: 7, name: 'Row', occurrence_date: '2027-03-20', ...over }) as UpcomingOccurrence

const monthly = { amount: 1500, currency: 'PHP' as const, cadence: 'monthly' as const, next_occurrence: '2027-03-15T00:00:00Z', end_mode: 'indefinite' as const }
const occ = (occurrence_date: string, over: Partial<EntryOccurrence> = {}): EntryOccurrence => ({ occurrence_date, due: true, linked: null, skipped_before: 0, ...over })

describe('entryDue', () => {
  it('reads the marker from any row of the entry, and only from its rows', () => {
    expect(entryDue(due({ missed: [missedRow({ due_marker: 'm' })] }), 7).dueMarker).toBe('m')
    expect(entryDue(due({ payables: [payableRow({ source_id: 8, due_marker: 'other' }), payableRow({ due_marker: 'p' })] }), 7).dueMarker).toBe('p')
    expect(entryDue(due({ upcoming_occurrences: { ...NO_OCCURRENCES, items: [occurrenceRow({ due_marker: 'u' })] } }), 7).dueMarker).toBe('u')
    expect(entryDue(due({ subscription_occurrences: { ...NO_OCCURRENCES, items: [occurrenceRow({ due_marker: 's' })] } }), 7).dueMarker).toBe('s')
    // A loan or a transaction of the same id is not the entry.
    expect(entryDue(due({ payables: [payableRow({ source: 'loan', due_marker: 'loan' }), payableRow({ source: 'transaction', due_marker: 'txn' })] }), 7).dueMarker).toBeNull()
  })

  it('passes over a row of the entry that has none', () => {
    expect(entryDue(due({ missed: [missedRow({})], payables: [payableRow({ due_marker: 'p' })] }), 7).dueMarker).toBe('p')
  })

  it('lists its held transactions once each, by their link or by the missed row that names them', () => {
    const shared = { ...held({ id: 41 }), view: 'shared_full' as const, category_name: null }
    const list = due({
      missed: [missedRow({ pending_transaction_ids: [41] })],
      linked_pending: [held(), shared, held({ id: 50, budget_entry_id: 8 })],
      unposted: { items: [held(), held({ id: 51, is_posted: true })], total: 2, page: 1, page_size: 25, has_more: false },
    })
    expect(entryDue(list, 7).held.map((t) => t.id)).toEqual([40, 41])
  })

  it('reads a list from an API without the newer parts', () => {
    const { linked_pending: _l, unposted: _u, upcoming_occurrences: _o, subscription_occurrences: _s, ...older } = due({ payables: [payableRow({ due_marker: 'p' })] })
    expect(entryDue(older, 7)).toEqual({ dueMarker: 'p', held: [] })
  })
})

describe('the markers of the other rows', () => {
  it('finds a card statement’s by its card', () => {
    const list = due({ card_statements_due: [{ account_id: 5, due_marker: 'c' } as CardStatementDue, { account_id: 6 } as CardStatementDue] })
    expect([cardDueMarker(list, 5), cardDueMarker(list, 6), cardDueMarker(list, 7)]).toEqual(['c', null, null])
  })

  it('finds a held payment’s in the held transactions or in the rows made from it', () => {
    expect(heldDueMarker(due({ linked_pending: [held({ due_marker: 'h' })] }), 40)).toBe('h')
    expect(heldDueMarker(due({ linked_pending: [held()], payables: [payableRow({ source: 'transaction', source_id: 40, due_marker: 'p' })] }), 40)).toBe('p')
    expect(heldDueMarker(due({ payables: [payableRow({ source_id: 40, due_marker: 'entry' })] }), 40)).toBeNull()
  })
})

describe('confirmedOccurrence', () => {
  const confirm = (occurrence: EntryOccurrence, rows: FullTransaction[] = [], occurrences = [occurrence], entry: Parameters<typeof confirmedOccurrence>[0]['entry'] = monthly) =>
    confirmedOccurrence({ entry, occurrence, occurrences, held: rows })

  it('is the entry’s amount on the effective date', () => {
    expect(confirm(occ('2027-03-15'))).toEqual({ dueDate: '2027-03-15', amount: 1500 })
    expect(confirm(occ('2027-03-15', { effective_date: '2027-03-18' }))).toEqual({ dueDate: '2027-03-18', amount: 1500 })
  })

  it('is the held transaction’s amount, whatever its date', () => {
    const pending = occ('2027-03-15', { linked: 'pending' })
    expect(confirm(pending, [held({ amount: 1650 })]).amount).toBe(1650)
    expect(confirm(pending, [held({ amount: 1650, transaction_date: '2027-03-28T00:00:00' })]).amount).toBe(1650)
    // Planned at another figure: the projection is what the server reads.
    expect(confirm(pending, [held({ amount: 1500, projected_amount: 1700 })]).amount).toBe(1700)
  })

  it('takes the entry’s amount when nothing held stands for the occurrence for certain', () => {
    const pending = occ('2027-03-15', { linked: 'pending' })
    const next = occ('2027-04-15', { linked: 'pending' })
    const moved = held({ amount: 1650, transaction_date: '2027-03-28T00:00:00' })
    expect(confirm(occ('2027-03-15'), [moved]).amount).toBe(1500)
    expect(confirm(pending).amount).toBe(1500)
    expect(confirm(pending, [moved], [pending, next]).amount).toBe(1500)
    expect(confirm(pending, [moved], [occ('2027-02-15'), { ...pending, omitted_before: 2 }]).amount).toBe(1500)
    expect(confirm(pending, [held({ amount: 1650 }), held({ id: 41, amount: 1700 })]).amount).toBe(1500)
    // Each on its own day.
    const both = [held({ amount: 1650 }), held({ id: 41, amount: 1700, transaction_date: '2027-04-15T00:00:00' })]
    expect([confirm(pending, both, [pending, next]).amount, confirm(next, both, [pending, next]).amount]).toEqual([1650, 1700])
  })

  it('adds the interest of a loan payment, and no fee to any other transfer', () => {
    const pending = occ('2027-03-15', { linked: 'pending' })
    const transfer = { transaction_type: 'transfer' as const, amount: 1000.1, transfer_fee: 200.2 }
    expect(confirm(pending, [held({ ...transfer, loan_payment_kind: 'scheduled' })]).amount).toBe(1200.3)
    expect(confirm(pending, [held(transfer)]).amount).toBe(1000.1)
  })

  it('never converts: a held transaction in another currency leaves the entry’s amount', () => {
    const pending = occ('2027-03-15', { linked: 'pending' })
    expect(confirm(pending, [held({ amount: 900, currency: 'USD' })]).amount).toBe(1500)
    expect(confirm(pending, [held({ amount: 900, currency: 'USD', projected_amount: 1600, projected_currency: 'PHP' })]).amount).toBe(1600)
  })

  it('is the last payment’s own amount on the last one', () => {
    const plan = { ...monthly, end_mode: 'after_occurrences' as const, max_occurrences: 3, final_amount: 1499.5 }
    expect(['2027-03-15', '2027-04-15', '2027-05-15'].map((d) => entryAmountOn(plan, d))).toEqual([1500, 1500, 1499.5])
    expect(entryAmountOn({ ...plan, end_mode: 'indefinite' }, '2027-05-15')).toBe(1500)
    expect(entryAmountOn({ ...plan, max_occurrences: 0 }, '2027-03-15')).toBe(1500)
    expect(entryAmountOn({ ...plan, max_occurrences: 120 }, '2037-02-15')).toBe(1499.5)
  })

  // The server counts calendar days (`capped_distinct_days`): the 30th and the 31st are one payment in February.
  it('counts two days a short month merges as one payment', () => {
    const plan = {
      ...monthly, cadence: 'semi_monthly' as const, semi_monthly_day_1: 30, semi_monthly_day_2: 31,
      next_occurrence: '2027-01-30T00:00:00Z', end_mode: 'after_occurrences' as const, final_amount: 900,
    }
    const amounts = (count: number, days: string[]) => days.map((d) => entryAmountOn({ ...plan, max_occurrences: count }, d))
    expect(amounts(3, ['2027-01-30', '2027-01-31', '2027-02-28', '2027-03-30'])).toEqual([1500, 1500, 900, 1500])
    expect(amounts(4, ['2027-01-31', '2027-02-28', '2027-03-30', '2027-03-31'])).toEqual([1500, 1500, 900, 1500])
    // Jan 30 and 31, Feb 28, Mar 30 and 31, and Apr 30, which the 31st falls on too.
    expect(amounts(6, ['2027-03-31', '2027-04-30', '2027-05-30'])).toEqual([1500, 900, 1500])
    // Five more months merge the two before this one ends.
    expect(amounts(24, ['2028-02-29', '2028-03-30', '2028-03-31'])).toEqual([1500, 1500, 900])
  })

  it('starts the count at the next date only when the schedule falls on it', () => {
    const plan = { ...monthly, cadence: 'semi_monthly' as const, end_mode: 'after_occurrences' as const, max_occurrences: 2, final_amount: 900 }
    const amounts = (next: string, days: string[]) => days.map((d) => entryAmountOn({ ...plan, next_occurrence: next }, d))
    // Days 1 and 15: a next date between them is no payment, and one on them is the first.
    expect(amounts('2027-03-10T00:00:00Z', ['2027-03-10', '2027-03-15', '2027-04-01'])).toEqual([1500, 1500, 900])
    expect(amounts('2027-03-15T00:00:00Z', ['2027-03-15', '2027-04-01', '2027-04-15'])).toEqual([1500, 900, 1500])
    // A monthly entry's next date is always its first, whatever its day of the month.
    expect(entryAmountOn({ ...plan, cadence: 'monthly', anchor_day: 20, next_occurrence: '2027-03-10T00:00:00Z' }, '2027-04-20')).toBe(900)
    // An end date the entry still has stops the count sooner, as it does on the server.
    expect(entryAmountOn({ ...plan, cadence: 'monthly', max_occurrences: 6, end_date: '2027-05-20T00:00:00Z', next_occurrence: '2027-03-15T00:00:00Z' }, '2027-05-15')).toBe(900)
  })
})

describe('what the form shows and sends', () => {
  it('writes the date and amount, with a year when it is another one', () => {
    expect(confirmLine({ dueDate: '2027-03-15', amount: 1500 }, 'PHP', '2027-03-20')).toBe('Due Mar 15, ₱1,500.00')
    expect(shortDay('2026-12-15', '2027-01-02')).toBe('Dec 15, 2026')
  })

  it('sends the marker only when there is one', () => {
    expect(confirmationFields({ dueDate: '2027-03-15', amount: 1500 }, null)).toEqual({ confirmed_due_date: '2027-03-15', confirmed_amount: 1500 })
    expect(confirmationFields({ dueDate: '2027-03-15', amount: 1500 }, 'm')).toEqual({ confirmed_due_date: '2027-03-15', confirmed_amount: 1500, due_marker: 'm' })
  })
})

describe('the refusal', () => {
  const changed: DueChanged = {
    code: 'due_changed',
    message: 'What is owed changed since you confirmed; check it and try again',
    source: 'budget_entry',
    source_id: 7,
    name: 'Rent',
    currency: 'PHP',
    items: [
      { due_date: '2027-03-15', amount: 1650 },
      { due_date: '2027-04-15', amount: 1500 },
    ],
    total: 3150,
  }

  it('is read from the answer, and nothing else is', () => {
    expect(readDueChanged({ status: 409, data: { detail: changed } })).toEqual(changed)
    expect(readDueChanged({ status: 409, data: { detail: { ...changed, items: [{ due_date: null, amount: 5 }] } } })?.items).toEqual([{ due_date: null, amount: 5 }])
    expect(readDueChanged({ status: 400, data: { detail: changed } })).toBeNull()
    expect(readDueChanged({ status: 409, data: { detail: { code: 'stale_copy', message: 'x' } } })).toBeNull()
    expect(readDueChanged({ status: 409, data: { detail: 'Locked' } })).toBeNull()
    expect(readDueChanged({ status: 409, data: { detail: { ...changed, items: [{ due_date: '2027-03-15' }] } } })).toBeNull()
    expect(readDueChanged(undefined)).toBeNull()
  })

  it('gives each amount owed on a date once', () => {
    const two = { items: [{ due_date: '2027-03-15', amount: 1650 }, { due_date: '2027-03-15', amount: 1500 }, { due_date: '2027-03-15', amount: 1500 }] }
    expect(amountsOwedOn(changed, '2027-03-15')).toEqual([1650])
    expect(amountsOwedOn(two, '2027-03-15')).toEqual([1500, 1650])
    expect(amountsOwedOn(changed, '2027-05-15')).toEqual([])
  })

  describe('the occurrence a picked amount belongs to', () => {
    const pick = (chosen: EntryOccurrence, occurrences: EntryOccurrence[], amount: number, rows: FullTransaction[] = []) =>
      occurrenceForAmount({ entry: monthly, occurrences, held: rows, chosen, amount })?.occurrence_date ?? null
    const moved = occ('2027-02-15', { effective_date: '2027-03-15', linked: 'pending' })
    const own = occ('2027-03-15', { linked: 'pending' })
    const ofFebruary = held({ amount: 1650, transaction_date: '2027-02-15T00:00:00' })
    const ofMarch = held({ id: 41, amount: 1700, transaction_date: '2027-03-15T00:00:00' })

    it('is known when nothing is held for one of them', () => {
      const plain = occ('2027-03-15')
      const all = [moved, plain, occ('2027-04-15')]
      // 1500 is what the entry bills, so the one with nothing held costs it, and 1650 is the held one's.
      expect([pick(plain, all, 1500), pick(moved, all, 1500), pick(plain, all, 1650), pick(moved, all, 1650)]).toEqual(['2027-03-15', '2027-03-15', '2027-02-15', '2027-02-15'])
    })

    it('is known for two held ones by the held rows, each on its own day', () => {
      for (const chosen of [moved, own]) {
        expect([pick(chosen, [moved, own], 1650, [ofFebruary, ofMarch]), pick(chosen, [moved, own], 1700, [ofFebruary, ofMarch])]).toEqual(['2027-02-15', '2027-03-15'])
      }
    })

    it('is known for two held ones by what is left, when one of them is', () => {
      const elsewhere = { ...ofMarch, transaction_date: '2027-03-22T00:00:00' }
      expect([pick(moved, [moved, own], 1650, [ofFebruary, elsewhere]), pick(moved, [moved, own], 1700, [ofFebruary, elsewhere])]).toEqual(['2027-02-15', '2027-03-15'])
      // The list has only one of the rows: the other amount can only be the other one's.
      expect([pick(own, [moved, own], 1650, [ofFebruary]), pick(moved, [moved, own], 1700, [ofFebruary])]).toEqual(['2027-02-15', '2027-03-15'])
    })

    it('is not guessed when the held rows do not say', () => {
      const none = [null, null, null, null]
      const picks = (rows: FullTransaction[]) => [moved, own].flatMap((chosen) => [1650, 1700].map((amount) => pick(chosen, [moved, own], amount, rows)))
      expect(picks([])).toEqual(none)
      // Both on the shared date, or one that either could be.
      expect(picks([{ ...ofFebruary, transaction_date: '2027-03-15T00:00:00' }, ofMarch])).toEqual(none)
      expect(picks([ofMarch])).toEqual(none)
      // Neither amount is what the rows say, so the rows are not trusted.
      expect(pick(own, [moved, own], 1800, [ofFebruary, ofMarch])).toBeNull()
    })

    it('is the chosen one when the list has no other on the date', () => {
      // An installment lists its oldest month alone, so there is nothing to choose from.
      expect(pick(occ('2027-03-15'), [occ('2027-03-15')], 1650)).toBe('2027-03-15')
      expect(pick(own, [own, occ('2027-04-15')], 1650, [ofMarch])).toBe('2027-03-15')
    })

    it('leaves out one that is recorded already', () => {
      expect(pick(own, [{ ...moved, linked: 'posted' }, own], 1700)).toBe('2027-03-15')
    })
  })

  describe('where a refused occurrence went', () => {
    const answer = (...days: string[]) => ({ source: 'budget_entry' as const, items: days.map((due_date) => ({ due_date, amount: 1500 })) })
    const went = (from: string, days: string[], items = days, over: Partial<EntryOccurrence> = {}) =>
      movedOccurrence(answer(...items), days.map((day, i) => occ(day, i === 0 ? over : {})), from)?.occurrence_date ?? null

    it('is told when its day moved', () => {
      expect(went('2027-03-15', ['2027-03-16', '2027-04-16', '2027-05-16'], ['2027-03-16', '2027-04-16'])).toBe('2027-03-16')
      expect(went('2027-03-15', ['2027-03-12', '2027-04-12'])).toBe('2027-03-12')
      // An older one is unpaid too, and stays itself.
      expect(went('2027-03-15', ['2027-02-16', '2027-03-16', '2027-04-16'])).toBe('2027-03-16')
    })

    it('is not the next one when this one was paid', () => {
      // Before the refusal, by someone whose payment can't be read, and after it.
      expect(went('2027-03-15', ['2027-04-15', '2027-05-15'], ['2027-04-15'])).toBeNull()
      expect(went('2027-03-15', ['2027-04-15', '2027-05-15'], ['2027-03-15', '2027-04-15'])).toBeNull()
      // It moved, and was paid on its new day: the next one is near the old day, but the answer owed the paid one too.
      expect(went('2027-03-10', ['2027-03-13', '2027-03-20'], ['2027-03-06', '2027-03-13'])).toBeNull()
      expect(went('2027-03-15', ['2027-03-16', '2027-04-16'], ['2027-03-16', '2027-04-16'], { linked: 'posted' })).toBeNull()
    })

    it('is not guessed', () => {
      // As near to one as to the other, one day alone, no day at all, a day the answer doesn't owe, and a loan's answer.
      expect(went('2027-03-15', ['2027-03-10', '2027-03-20'])).toBeNull()
      expect(went('2027-03-15', ['2027-03-16'])).toBeNull()
      expect(went('2027-03-15', [])).toBeNull()
      expect(went('2027-03-15', ['2027-03-16', '2027-04-16'], ['2027-04-16'])).toBeNull()
      expect(movedOccurrence({ ...answer('2027-03-16', '2027-04-16'), source: 'loan' }, [occ('2027-03-16'), occ('2027-04-16')], '2027-03-15')).toBeNull()
    })

    it('goes by the scheduled days, and by the day due for what is owed', () => {
      const forced = occ('2027-03-16', { effective_date: '2027-03-29' })
      expect(movedOccurrence(answer('2027-03-29', '2027-04-16'), [forced, occ('2027-04-16')], '2027-03-15')).toBe(forced)
    })
  })

  it('gives a held row that two occurrences could claim to neither', () => {
    const moved = occ('2027-02-15', { effective_date: '2027-03-15', linked: 'pending' })
    const own = occ('2027-03-15', { linked: 'pending' })
    const row = held({ amount: 1650 })
    const amounts = [moved, own].map((occurrence) => confirmedOccurrence({ entry: monthly, occurrence, occurrences: [moved, own], held: [row] }).amount)
    expect(amounts).toEqual([1500, 1500])
  })
})
