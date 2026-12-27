import { describe, it, expect } from 'vitest'
import type {
  BudgetEntry,
  DashboardDue,
  InstallmentAutoPostRow,
  CardCharges,
  CardStatementDue,
  DashboardSnapshot,
  FullBudgetEntry,
  FullCharge,
  FullTransaction,
  InstallmentPlan,
  LimitedCharge,
  LimitedEvent,
  LimitedTransaction,
  MissedCharge,
  Payable,
  RecordPermissions,
  RecurringMissed,
  SharedFullTransaction,
  UpcomingItem,
  UpcomingOccurrence,
} from '../index'
import type { CurrencyCode } from './currency'
import {
  LIMITED_ROWS,
  type DueEntryRow,
  type DueLimitedRow,
  type DueMissedRow,
  type DueRecurringRow,
  type DueRow,
  type DueSectionRow,
  type DueStatementRow,
  type LimitedRowsMode,
  DUE_PAGE_SIZE,
  dueReviewNotice,
  dueTodayLines,
  postNowCount,
  postNowText,
  postedOnOpenText,
  shouldPostOnOpen,
  statementRowText,
  duePendingRows,
  isOneOffPending,
  loggedDays,
  loggedText,
  notPostedRows,
  dueRecurringRows,
  dueStatementRows,
  effectiveDuePage,
  isOverdueRow,
  orderDueRows,
  pendingLinkIds,
  pendingPostLabel,
  freshFor,
  installmentPlanView,
  orderSubscriptionRows,
  subscriptionPastRows,
  toPayBy,
} from './dueSection'
import { homeDueRows, type HomeDueEntry, type HomeDueRow } from './homeDue'
import { RECURRING_ACTION_LABELS } from './recurringActions'
import { pageWindow } from './transactionList'

const TODAY = '2026-10-20'
const MODES: LimitedRowsMode[] = ['text', 'drop']

function snap(
  parts: Partial<Pick<DashboardSnapshot, 'payables' | 'upcoming_this_month' | 'card_charges' | 'card_statements_due' | 'missed' | 'installment_review' | 'installment_auto_post' | 'auto_post_scheduled'>>,
): DashboardSnapshot {
  return {
    balances: { total: 0, by_account: [], by_currency: [] },
    upcoming_this_month: [],
    monthly_summary: { monthly_income: 0, monthly_expenses: 0, monthly_disposable: 0, by_currency: [] },
    forecast_next_3_months: [],
    goals_progress: [],
    wishlist_next_up: [],
    available_cash: 0,
    account_closings: [],
    payables: [],
    card_charges: [],
    card_statements_due: [],
    missed: [],
    installment_review: [],
    installment_auto_post: [],
    autopay_due: [],
    auto_post_scheduled: false,
    currencies: ['PHP'],
    fx: { rates: [], unconverted_count: 0 },
    ...parts,
  }
}

const payable = (p: Partial<Payable> & Pick<Payable, 'name' | 'source_id'>): Payable => ({
  due_date: TODAY,
  amount: 1000,
  source: 'budget_entry',
  account_id: 1,
  account_name: 'Checking',
  overflow_account_id: null,
  overflow_account_name: null,
  currency: 'PHP',
  occurrence_date: TODAY,
  overdue: false,
  kind: 'cash',
  can_mark_paid: true,
  ...p,
})

const upcoming = (u: Partial<UpcomingItem> & Pick<UpcomingItem, 'name' | 'source_id' | 'entry_type'>): UpcomingItem => ({
  amount: 1000,
  due_date: TODAY,
  source: 'budget_entry',
  currency: 'PHP',
  occurrence_date: TODAY,
  overdue: false,
  kind: null,
  can_mark_paid: true,
  ...u,
})

const charge = (c: Partial<FullCharge> & Pick<FullCharge, 'name' | 'source_id'>): FullCharge => ({
  view: 'full',
  date: TODAY,
  original_date: null,
  overdue: false,
  occurrence_date: TODAY,
  kind: 'subscription',
  // Null keeps these fixtures in Due, their meaning before STU-511; Subscriptions tests set it.
  plan_kind: null,
  source: 'budget_entry',
  amount: 500,
  currency: 'PHP',
  can_mark_paid: true,
  recurring: false,
  ...c,
})

const card = (c: Partial<CardCharges>): CardCharges => ({
  account_id: 9,
  account_name: 'Visa',
  currency: 'PHP',
  statement_cycle: true,
  missed: [],
  charges: [],
  ...c,
})

const cardMissed = (m: Partial<MissedCharge> & Pick<MissedCharge, 'entry_id' | 'name'>): MissedCharge => ({
  kind: 'subscription',
  plan_kind: null,
  count: 2,
  due_count: 2,
  oldest: '2026-08-20',
  unlinked_count: 2,
  oldest_unlinked: '2026-08-20',
  pending_transaction_ids: [],
  can_mark_paid: true,
  ...m,
})

const missed = (m: Partial<RecurringMissed> & Pick<RecurringMissed, 'entry_id' | 'name'>): RecurringMissed => ({
  view: 'full',
  entry_type: 'expense',
  kind: 'cash',
  is_transfer: false,
  capped: false,
  account_name: 'Checking',
  count: 2,
  oldest: '2026-08-20',
  unlinked_count: 2,
  oldest_unlinked: '2026-08-20',
  pending_transaction_ids: [],
  can_mark_paid: true,
  auto_post: null,
  block_reason: null,
  can_review: false,
  ...m,
})

const limitedEvent = (publicId: string, overdue = false): LimitedEvent => ({
  view: 'limited',
  public_id: publicId,
  date: TODAY,
  original_date: overdue ? '2026-10-15' : null,
  overdue,
  display_name: 'Expense',
  face_amount: 100,
  cash_delta: -100,
  currency: 'PHP',
  account: { id: null, name: 'Other account' },
  kind: 'expense',
})

const limitedCharge = (publicId: string): LimitedCharge => ({
  view: 'limited',
  public_id: publicId,
  date: '2026-10-22',
  original_date: null,
  overdue: false,
  display_name: 'Card charge',
})

const canPost: RecordPermissions = { can_edit: true, can_delete: true, can_post: true, can_revert: true, can_tag: true }
const noPost: RecordPermissions = { ...canPost, can_edit: false, can_delete: false, can_post: false }

const txn = (t: Partial<FullTransaction> & Pick<FullTransaction, 'id' | 'transaction_date'>): FullTransaction => ({
  view: 'full',
  account_id: 1,
  amount: 100,
  currency: 'PHP',
  transaction_type: 'debit',
  is_posted: false,
  is_reconciled: false,
  is_recurring: false,
  transfer_fee: 0,
  tags: [],
  created_at: '2026-10-01T00:00:00Z',
  permissions: canPost,
  created_by: 'Owner O.',
  ...t,
})

const sharedTxn = (t: Partial<SharedFullTransaction> & Pick<SharedFullTransaction, 'id' | 'transaction_date'>): SharedFullTransaction => ({
  ...txn({ id: t.id, transaction_date: t.transaction_date }),
  view: 'shared_full',
  category_name: null,
  ...t,
})

const limitedTxn = (id: number, date: string): LimitedTransaction => ({
  view: 'limited',
  id,
  permissions: noPost,
  created_by: 'Owner O.',
  date,
  display_description: null,
  amount: 100,
  transfer_fee: null,
  currency: 'PHP',
  transaction_type: 'debit',
  is_posted: false,
  category_name: null,
  account: null,
  counterpart: null,
  tags: [],
})

const entries = (rows: DueRecurringRow[]): DueEntryRow[] =>
  rows.filter((r): r is DueEntryRow => r.kind === 'recurring' && r.view !== 'limited')
const missedRows = (rows: DueRecurringRow[]): DueMissedRow[] => rows.filter((r): r is DueMissedRow => r.kind === 'missed')
const limitedOf = (rows: DueRecurringRow[]): DueLimitedRow[] => rows.filter((r): r is DueLimitedRow => r.view === 'limited')

describe('LIMITED_ROWS', () => {
  it('is the owner ruling: Limited rows as text', () => {
    expect(LIMITED_ROWS).toBe('text')
  })
})

describe('dueRecurringRows: sources and merge', () => {
  it.each(MODES)('lists a card entry on a card without a statement cycle once, as a card row (%s)', (mode) => {
    const s = snap({
      payables: [payable({ name: 'Netflix', source_id: 5, kind: 'subscription', plan_kind: null, due_date: '2026-10-20', occurrence_date: '2026-10-20', account_name: 'Visa' })],
      card_charges: [card({ statement_cycle: false, charges: [charge({ name: 'Netflix', source_id: 5, date: '2026-10-20', occurrence_date: '2026-10-20' })] })],
    })
    const rows = entries(dueRecurringRows(s, TODAY, mode))
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ key: '5:2026-10-20', view: 'full', recurring_kind: 'subscription', actions: ['charged', 'posted'] })
  })

  it('lists a plain transfer from upcoming with Mark paid', () => {
    const s = snap({ upcoming_this_month: [upcoming({ name: 'Save', source_id: 7, entry_type: 'transfer', due_date: '2026-10-20', occurrence_date: '2026-10-20' })] })
    const rows = entries(dueRecurringRows(s, TODAY))
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ name: 'Save', entry_type: 'transfer', view: null, actions: ['mark_paid'] })
  })

  it('lists a loan-payment transfer in both payables and upcoming once', () => {
    const s = snap({
      payables: [payable({ name: 'Loan', source_id: 8, kind: null, due_date: '2026-10-20', occurrence_date: '2026-10-20' })],
      upcoming_this_month: [upcoming({ name: 'Loan', source_id: 8, entry_type: 'transfer', due_date: '2026-10-20', occurrence_date: '2026-10-20' })],
    })
    const rows = entries(dueRecurringRows(s, TODAY))
    expect(rows).toHaveLength(1)
    // The payable row wins (it has the account) and takes the upcoming row's entry_type.
    expect(rows[0]).toMatchObject({ accountName: 'Checking', entry_type: 'transfer', actions: ['mark_paid'] })
  })

  it('lists income with Mark received and leaves upcoming expenses to the payables', () => {
    const s = snap({
      upcoming_this_month: [
        upcoming({ name: 'Salary', source_id: 3, entry_type: 'income', due_date: '2026-10-20', occurrence_date: '2026-10-20' }),
        upcoming({ name: 'Rent', source_id: 4, entry_type: 'expense', kind: 'cash' }),
        upcoming({ name: 'Pending', source: 'transaction', source_id: 40, entry_type: 'income' }),
      ],
    })
    const rows = entries(dueRecurringRows(s, TODAY))
    expect(rows.map((r) => [r.name, r.actions])).toEqual([['Salary', ['mark_received']]])
  })

  it('takes permission from the row: no can_mark_paid, no actions', () => {
    const s = snap({ payables: [payable({ name: 'Rent', source_id: 2, can_mark_paid: false })] })
    expect(entries(dueRecurringRows(s, TODAY))[0]?.actions).toEqual([])
  })

  it('keeps a converted row\'s estimate labels with its amount', () => {
    const s = snap({
      payables: [payable({
        name: 'Hosting', source_id: 12, amount: 4640, currency: 'PHP',
        estimated: true, original_amount: 80, original_currency: 'USD', rate: 58, rate_as_of: '2026-10-19', rate_stale: false,
      })],
    })
    expect(entries(dueRecurringRows(s, TODAY))[0]).toMatchObject({
      amount: 4640,
      currency: 'PHP',
      estimate: { estimated: true, original_amount: 80, original_currency: 'USD', rate: 58, rate_as_of: '2026-10-19', rate_stale: false },
    })
  })

  it('keeps an unconverted row\'s original figure, from the winning card row', () => {
    const s = snap({
      payables: [payable({ name: 'Cloud', source_id: 13, kind: 'subscription', plan_kind: null, account_name: 'Visa' })],
      card_charges: [card({ charges: [charge({
        name: 'Cloud', source_id: 13, amount: null, unconverted: true, original_amount: 20, original_currency: 'USD',
        rate_as_of: '2026-10-19', rate_stale: false,
      })] })],
    })
    const rows = entries(dueRecurringRows(s, TODAY))
    expect(rows).toHaveLength(1)
    expect(rows[0]?.amount).toBeNull()
    expect(rows[0]?.estimate).toEqual({ unconverted: true, original_amount: 20, original_currency: 'USD', rate_as_of: '2026-10-19', rate_stale: false })
  })

  it('carries no estimate labels for a row in its own currency', () => {
    const s = snap({ payables: [payable({ name: 'Rent', source_id: 14 })] })
    expect(entries(dueRecurringRows(s, TODAY))[0]?.estimate).toEqual({})
  })

  it('skips non-entry payables (statements, loans, transactions)', () => {
    const s = snap({
      payables: [
        payable({ name: 'Statement', source: 'statement', source_id: 9 }),
        payable({ name: 'Loan', source: 'loan', source_id: 10 }),
        payable({ name: 'Debit', source: 'transaction', source_id: 11 }),
      ],
    })
    expect(entries(dueRecurringRows(s, TODAY))).toEqual([])
  })
})

describe('dueRecurringRows: missed coverage', () => {
  // Rent (cash, entry 2) has a missed row from 2026-08-20.
  const withMissed = (parts: Parameters<typeof snap>[0]) =>
    snap({ ...parts, missed: [missed({ entry_id: 2, name: 'Rent', oldest: '2026-08-20' })] })

  it('drops a payable dated before today', () => {
    const s = withMissed({ payables: [payable({ name: 'Rent', source_id: 2, occurrence_date: '2026-10-19', due_date: '2026-10-19', overdue: true })] })
    expect(entries(dueRecurringRows(s, TODAY))).toEqual([])
  })

  it('drops a card row flagged overdue', () => {
    const s = snap({
      card_charges: [card({
        missed: [cardMissed({ entry_id: 5, name: 'Spotify', oldest: '2026-08-20' })],
        charges: [charge({ name: 'Spotify', source_id: 5, date: TODAY, original_date: '2026-09-20', overdue: true, occurrence_date: '2026-09-20' })],
      })],
    })
    expect(entries(dueRecurringRows(s, TODAY))).toEqual([])
  })

  it('drops a capped upcoming row collapsed onto today with last month as its occurrence', () => {
    const s = snap({
      missed: [missed({ entry_id: 3, name: 'Salary', entry_type: 'income', kind: null, capped: true, oldest: '2026-09-25' })],
      upcoming_this_month: [upcoming({ name: 'Salary', source_id: 3, entry_type: 'income', due_date: TODAY, occurrence_date: '2026-09-25', original_date: '2026-09-25', overdue: true })],
    })
    expect(entries(dueRecurringRows(s, TODAY))).toEqual([])
  })

  it("keeps today's occurrence and drops future ones", () => {
    const s = withMissed({
      payables: [
        payable({ name: 'Rent', source_id: 2, occurrence_date: TODAY }),
        payable({ name: 'Rent', source_id: 2, occurrence_date: '2026-11-05', due_date: '2026-11-05' }),
      ],
    })
    expect(entries(dueRecurringRows(s, TODAY)).map((r) => r.occurrenceDate)).toEqual([TODAY])
  })

  it('drops a future occurrence of every source: payable, card charge, upcoming income and transfer', () => {
    const s = snap({
      payables: [payable({ name: 'Rent', source_id: 2, occurrence_date: '2026-10-21', due_date: '2026-10-21' })],
      card_charges: [card({ charges: [charge({ name: 'Netflix', source_id: 5, date: '2026-10-22', occurrence_date: '2026-10-22' })] })],
      upcoming_this_month: [
        upcoming({ name: 'Salary', source_id: 3, entry_type: 'income', due_date: '2026-10-25', occurrence_date: '2026-10-25' }),
        upcoming({ name: 'Save', source_id: 7, entry_type: 'transfer', due_date: '2026-10-24', occurrence_date: '2026-10-24' }),
      ],
    })
    expect(entries(dueRecurringRows(s, TODAY))).toEqual([])
  })

  it('places a forced occurrence by its effective date and keeps the scheduled day as its identity', () => {
    // Scheduled yesterday, forced to tomorrow: not due yet.
    const later = snap({ payables: [payable({ name: 'Rent', source_id: 2, occurrence_date: '2026-10-19', due_date: '2026-10-21' })] })
    expect(entries(dueRecurringRows(later, TODAY))).toEqual([])
    // Scheduled tomorrow, forced to yesterday: due, overdue, and Mark paid still sends the scheduled day.
    const earlier = snap({
      payables: [payable({ name: 'Rent', source_id: 2, occurrence_date: '2026-10-21', due_date: TODAY, original_date: '2026-10-19', overdue: true })],
    })
    expect(entries(dueRecurringRows(earlier, TODAY))).toMatchObject([
      { occurrenceDate: '2026-10-21', effectiveDate: '2026-10-19', overdue: true, key: '2:2026-10-21' },
    ])
  })

  it('splits on the day passed in: the same row is due on its own day and gone the day before', () => {
    const s = snap({ payables: [payable({ name: 'Rent', source_id: 2, occurrence_date: '2026-10-21', due_date: '2026-10-21' })] })
    expect(entries(dueRecurringRows(s, '2026-10-20'))).toEqual([])
    expect(entries(dueRecurringRows(s, '2026-10-21')).map((r) => r.occurrenceDate)).toEqual(['2026-10-21'])
  })

  it("keeps today's occurrence even when flagged overdue", () => {
    const s = withMissed({ payables: [payable({ name: 'Rent', source_id: 2, occurrence_date: TODAY, overdue: true })] })
    expect(entries(dueRecurringRows(s, TODAY)).map((r) => [r.occurrenceDate, r.overdue])).toEqual([[TODAY, false]])
  })

  it('keeps an overdue row of an entry with no missed row', () => {
    const s = withMissed({ payables: [payable({ name: 'Water', source_id: 6, occurrence_date: '2026-10-18', due_date: '2026-10-18', overdue: true })] })
    expect(entries(dueRecurringRows(s, TODAY))).toMatchObject([{ name: 'Water', overdue: true }])
  })

  it("keeps an overdue row dated before the missed row's oldest", () => {
    const s = withMissed({ payables: [payable({ name: 'Rent', source_id: 2, occurrence_date: '2026-08-01', due_date: '2026-08-01', overdue: true })] })
    expect(entries(dueRecurringRows(s, TODAY)).map((r) => r.occurrenceDate)).toEqual(['2026-08-01'])
  })

  it('is covered by a missed row even when every occurrence is linked (count > 0, unlinked 0)', () => {
    const s = snap({
      missed: [missed({ entry_id: 2, name: 'Rent', count: 1, unlinked_count: 0, oldest_unlinked: null, oldest: '2026-09-20' })],
      payables: [payable({ name: 'Rent', source_id: 2, occurrence_date: '2026-09-20', due_date: TODAY, original_date: '2026-09-20', overdue: true })],
    })
    expect(dueRecurringRows(s, TODAY)).toEqual([])
  })
})

describe('dueRecurringRows: a missed row carries what Change date needs', () => {
  const oneRow = (m: RecurringMissed): DueMissedRow => {
    const [row] = missedRows(dueRecurringRows(snap({ missed: [m] }), TODAY))
    if (!row) throw new Error('no missed row')
    return row
  }

  it('carries can_mark_paid as the permission for Change date, true for an owner and false for a viewer', () => {
    const rows = missedRows(dueRecurringRows(snap({
      missed: [missed({ entry_id: 2, name: 'Owner rent', can_mark_paid: true }), missed({ entry_id: 6, name: 'Viewer rent', can_mark_paid: false })],
      card_charges: [card({ missed: [cardMissed({ entry_id: 7, name: 'Spotify', can_mark_paid: false })] })],
    }), TODAY))
    expect(Object.fromEntries(rows.map((r) => [r.name, r.can_mark_paid]))).toEqual({ 'Owner rent': true, 'Viewer rent': false, Spotify: false })
  })

  it('opens on the oldest unlinked occurrence with its forced date as the effective one', () => {
    const row = oneRow(missed({ entry_id: 2, name: 'Rent', count: 2, oldest: '2026-09-20', oldest_effective: '2026-09-22', oldest_unlinked: '2026-09-20' }))
    expect(row).toMatchObject({ oldest: '2026-09-20', oldestEffective: '2026-09-22', oldestEffectiveKnown: true })
  })

  it('knows no effective date when the oldest unlinked day is not the oldest missed one, or the API gives none', () => {
    const later = oneRow(missed({ entry_id: 2, name: 'Rent', count: 2, oldest: '2026-08-20', oldest_effective: '2026-08-22', oldest_unlinked: '2026-09-20' }))
    expect(later).toMatchObject({ oldest: '2026-09-20', oldestEffective: '2026-09-20', oldestEffectiveKnown: false })
    const [spotify] = missedRows(dueRecurringRows(snap({ card_charges: [card({ missed: [cardMissed({ entry_id: 7, name: 'Spotify' })] })] }), TODAY))
    expect(spotify?.oldestEffectiveKnown).toBe(false)
    const older = oneRow({ ...missed({ entry_id: 3, name: 'Old API' }), oldest_effective: undefined })
    expect(older.oldestEffectiveKnown).toBe(false)
  })

  it('reads a card missed row "since" its forced date and hands it to Change date', () => {
    const cardRow = (m: Partial<MissedCharge>) =>
      missedRows(dueRecurringRows(snap({ card_charges: [card({ missed: [cardMissed({ entry_id: 7, name: 'Spotify', ...m })] })] }), TODAY))[0]
    const moved = cardRow({ oldest: '2026-08-20', oldest_unlinked: '2026-08-20', oldest_effective: '2026-08-23' })
    expect(moved).toMatchObject({ count: 2, oldest: '2026-08-20', oldestEffective: '2026-08-23', oldestEffectiveKnown: true, text: '2 missed since Aug 23rd, 2026' })
    const plain = cardRow({ oldest_effective: '2026-08-20' })
    expect(plain).toMatchObject({ oldestEffective: '2026-08-20', oldestEffectiveKnown: true, text: '2 missed since Aug 20th, 2026' })
    // A pending row covers the oldest day: the effective date belongs to the next, unlinked one.
    const linked = cardRow({ count: 2, oldest: '2026-08-20', unlinked_count: 1, oldest_unlinked: '2026-09-20', oldest_effective: '2026-09-22' })
    expect(linked).toMatchObject({ oldest: '2026-09-20', oldestEffective: '2026-09-22', oldestEffectiveKnown: true })
    expect(cardRow({ oldest_effective: null })).toMatchObject({ oldestEffective: '2026-08-20', oldestEffectiveKnown: false })
  })

  it('reads "since" on the effective date once the oldest is moved to another past day, count unchanged', () => {
    const before = oneRow(missed({ entry_id: 2, name: 'Rent', count: 2, oldest: '2026-09-20', oldest_effective: '2026-09-20', oldest_unlinked: '2026-09-20', unlinked_count: 2 }))
    const after = oneRow(missed({ entry_id: 2, name: 'Rent', count: 2, oldest: '2026-09-20', oldest_effective: '2026-09-23', oldest_unlinked: '2026-09-20', unlinked_count: 2 }))
    expect([before.count, before.text]).toEqual([2, '2 missed since Sep 20th, 2026'])
    expect([after.count, after.text, after.oldest]).toEqual([2, '2 missed since Sep 23rd, 2026', '2026-09-20'])
  })

  it('counts one fewer and starts at the next occurrence once the oldest is moved into the future, and no row for the last one', () => {
    const two = oneRow(missed({ entry_id: 2, name: 'Rent', count: 2, oldest: '2026-09-20', oldest_effective: '2026-09-20', oldest_unlinked: '2026-09-20', unlinked_count: 2 }))
    const one = oneRow(missed({ entry_id: 2, name: 'Rent', count: 1, oldest: '2026-10-20', oldest_effective: '2026-10-20', oldest_unlinked: '2026-10-20', unlinked_count: 1 }))
    expect([two.count, one.count, one.oldest, one.text]).toEqual([2, 1, '2026-10-20', '1 missed since Oct 20th, 2026'])
    expect(missedRows(dueRecurringRows(snap({ missed: [] }), TODAY))).toEqual([])
  })
  it('one missed date has the amount the server sent', () => {
    const sent = missed({ entry_id: 30, name: 'Rent', count: 1, unlinked_count: 1, oldest: '2026-10-05', oldest_unlinked: '2026-10-05', amount: 9000, currency: 'PHP' })
    const rowOf = (m: RecurringMissed, payables: Payable[] = []) => missedRows(dueRecurringRows(snap({ payables, missed: [m] }), TODAY))[0]
    const date = (occurrenceDate: string, effectiveDate: string, amount: number, currency = 'PHP') => [{ occurrenceDate, effectiveDate, amount, currency, estimate: {} }]
    expect(rowOf(sent)?.dates).toEqual(date('2026-10-05', '2026-10-05', 9000))
    expect(rowOf({ ...sent, oldest_effective: '2026-10-07' })?.dates).toEqual(date('2026-10-05', '2026-10-07', 9000))
    // A moved day that is the earlier date's says nothing of this one.
    const later = { ...sent, count: 2, oldest: '2026-09-05', oldest_effective: '2026-09-07' }
    expect(rowOf(later)?.dates).toEqual(date('2026-10-05', '2026-10-05', 9000))
    // The date among the payables stands.
    const listed = payable({ name: 'Rent', source_id: 30, amount: 8000, currency: 'PHP', due_date: TODAY, original_date: '2026-10-05', occurrence_date: '2026-10-05', overdue: true })
    expect(rowOf(sent, [listed])?.dates).toEqual(date('2026-10-05', '2026-10-05', 8000))
    // The row of before: two dates, null fields, and an API without them.
    const { amount: _amount, currency: _currency, ...older } = sent
    const before = rowOf(older)
    expect(before?.dates).toBeNull()
    expect(rowOf({ ...sent, amount: null, currency: null })).toEqual(before)
    const two = { ...sent, count: 2, unlinked_count: 2 }
    expect(rowOf(two)?.dates).toBeNull()
  })
})

describe('dueRecurringRows: missed rows and the pending split', () => {
  it('lists no missed row when every missed occurrence has a pending row', () => {
    const s = snap({ missed: [missed({ entry_id: 2, name: 'Rent', count: 2, unlinked_count: 0, oldest_unlinked: null, pending_transaction_ids: [31, 32] })] })
    expect(missedRows(dueRecurringRows(s, TODAY))).toEqual([])
  })

  it('shows the unlinked count and its oldest day', () => {
    const s = snap({
      missed: [missed({ entry_id: 2, name: 'Rent', count: 2, oldest: '2026-08-20', unlinked_count: 1, oldest_unlinked: '2026-09-20', pending_transaction_ids: [31] })],
    })
    const [row] = missedRows(dueRecurringRows(s, TODAY))
    expect(row).toMatchObject({ key: 'missed:2', count: 1, oldest: '2026-09-20', text: '1 missed since Sep 20th, 2026', actions: ['mark_paid'] })
  })

  it('offers the buttons of the missed row type', () => {
    const s = snap({
      missed: [
        missed({ entry_id: 2, name: 'Old Rent', kind: 'cash' }),
        missed({ entry_id: 3, name: 'Old Salary', entry_type: 'income', kind: null }),
        missed({ entry_id: 4, name: 'Old Save', entry_type: 'expense', kind: null, is_transfer: true }),
        missed({ entry_id: 5, name: 'Phone', kind: 'installment', plan_kind: null, capped: true }),
        missed({ entry_id: 6, name: 'Viewer rent', can_mark_paid: false }),
      ],
      card_charges: [card({ missed: [cardMissed({ entry_id: 7, name: 'Spotify' })] })],
    })
    const byName = Object.fromEntries(missedRows(dueRecurringRows(s, TODAY)).map((r) => [r.name, r.actions]))
    expect(byName).toEqual({
      'Old Rent': ['mark_paid'],
      'Old Salary': ['mark_received'],
      'Old Save': ['mark_paid'],
      Phone: ['charged', 'posted'],
      'Viewer rent': [],
      Spotify: ['charged', 'posted'],
    })
  })

  it('sorts missed and overdue rows first, then by day', () => {
    const s = snap({
      missed: [missed({ entry_id: 2, name: 'Old Rent', oldest_unlinked: '2026-09-01' })],
      payables: [
        payable({ name: 'Later', source_id: 10, occurrence_date: '2026-10-25', due_date: '2026-10-25' }),
        payable({ name: 'Today', source_id: 11, occurrence_date: TODAY }),
        payable({ name: 'Late', source_id: 12, occurrence_date: '2026-10-10', due_date: TODAY, original_date: '2026-10-10', overdue: true }),
      ],
    })
    // 'Later' is in Upcoming, not here.
    expect(dueRecurringRows(s, TODAY).map((r) => r.name)).toEqual(['Old Rent', 'Late', 'Today'])
  })
})

describe('dueRecurringRows: Limited rows', () => {
  const s = snap({
    payables: [limitedEvent('e1'), limitedEvent('e2', true), payable({ name: 'Rent', source_id: 2 })],
    upcoming_this_month: [limitedEvent('e1')],
    card_charges: [card({ charges: [limitedCharge('e1'), limitedCharge('e3')] })],
  })

  it("lists none under 'drop'", () => {
    const rows = dueRecurringRows(s, TODAY, 'drop')
    expect(limitedOf(rows)).toEqual([])
    expect(rows.map((r) => r.name)).toEqual(['Rent'])
  })

  it("lists Limited payable and card rows once each under 'text', with no actions", () => {
    const rows = limitedOf(dueRecurringRows(s, TODAY, 'text'))
    expect(rows.map((r) => r.publicId).sort()).toEqual(['e1', 'e2', 'e3'])
    for (const row of rows) expect('actions' in row).toBe(false)
    expect(rows.find((r) => r.publicId === 'e2')).toMatchObject({ overdue: true, date: '2026-10-15' })
  })

  it("carries a Limited payable's account name, and none for a card charge or a payable with no account", () => {
    const rows = limitedOf(
      dueRecurringRows(
        snap({
          payables: [limitedEvent('p1'), { ...limitedEvent('p2'), account: null }],
          card_charges: [card({ charges: [limitedCharge('c1')] })],
        }),
        TODAY,
        'text',
      ),
    )
    expect(rows.find((r) => r.publicId === 'p1')?.accountName).toBe('Other account')
    expect(rows.find((r) => r.publicId === 'p2')).not.toHaveProperty('accountName')
    expect(rows.find((r) => r.publicId === 'c1')).not.toHaveProperty('accountName')
  })

  it("carries what a Limited payable costs, and nothing for a card charge, which comes without", () => {
    const rows = limitedOf(dueRecurringRows(snap({ payables: [limitedEvent('p1')], card_charges: [card({ charges: [limitedCharge('c1')] })] }), TODAY, 'text'))
    expect(rows.find((r) => r.publicId === 'p1')).toMatchObject({ amount: 100, currency: 'PHP' })
    expect(rows.find((r) => r.publicId === 'c1')).not.toHaveProperty('amount')
  })

  it('defaults to LIMITED_ROWS', () => {
    expect(dueRecurringRows(s, TODAY)).toEqual(dueRecurringRows(s, TODAY, LIMITED_ROWS))
  })

  it("keeps a future-dated Limited event under 'text', on its date, while a future full row is dropped", () => {
    // The exception: a viewer's Limited text rows keep their dates; only full and shared_full rows stop at today.
    const future = snap({
      payables: [
        { ...limitedEvent('e4'), date: '2026-10-25' },
        payable({ name: 'Rent', source_id: 2, occurrence_date: '2026-10-25', due_date: '2026-10-25' }),
      ],
    })
    const rows = dueRecurringRows(future, TODAY, 'text')
    expect(limitedOf(rows).map((r) => [r.publicId, r.date])).toEqual([['e4', '2026-10-25']])
    expect(entries(rows)).toEqual([])
  })
})

describe('Group B: duePendingRows', () => {
  const s = snap({
    card_charges: [card({
      missed: [cardMissed({ entry_id: 5, name: 'Spotify', pending_transaction_ids: [60] })],
      charges: [
        charge({ name: 'Netflix', source: 'transaction', source_id: 50, kind: 'pending', occurrence_date: null, recurring: true, date: '2026-10-25' }),
        charge({ name: 'Lunch', source: 'transaction', source_id: 51, kind: 'pending', occurrence_date: null, recurring: false, date: '2026-10-25' }),
      ],
    })],
    missed: [missed({ entry_id: 2, name: 'Rent', pending_transaction_ids: [61, 60] })],
  })

  it.each(MODES)('lists a recurring card charge and linked rows; drops one-offs, posted and Limited rows (%s)', (mode) => {
    // The Limited mode never adds a pending row.
    void mode
    const window = [
      txn({ id: 40, transaction_date: '2026-10-19T00:00:00Z' }),
      txn({ id: 41, transaction_date: '2026-10-25T00:00:00Z' }),
      txn({ id: 42, transaction_date: '2026-10-18T00:00:00Z', is_posted: true }),
      txn({ id: 50, transaction_date: TODAY + 'T00:00:00Z', budget_entry_id: 7, is_recurring: true }),
      txn({ id: 51, transaction_date: '2026-10-25T00:00:00Z' }),
      txn({ id: 52, transaction_date: TODAY + 'T00:00:00Z' }),
    ]
    const linked = [
      txn({ id: 60, transaction_date: TODAY + 'T00:00:00Z', budget_entry_id: 8, is_recurring: true }),
      txn({ id: 61, transaction_date: '2026-09-20T00:00:00Z', is_posted: true }),
    ]
    const rows = duePendingRows([...window, limitedTxn(70, '2026-10-10T00:00:00Z')], linked, s, TODAY)
    expect(rows.map((r) => [r.transaction.id, r.overdue, r.action])).toEqual([
      [50, false, 'posted'],
      [60, false, 'mark_posted'],
    ])
  })

  it('drops a row dated after today even when it is a recurring card charge or a missed row links it', () => {
    const window = [
      txn({ id: 41, transaction_date: '2026-10-25T00:00:00Z' }),
      txn({ id: 50, transaction_date: '2026-10-25T00:00:00Z', budget_entry_id: 7, is_recurring: true }),
    ]
    const linked = [txn({ id: 60, transaction_date: '2026-12-04T00:00:00Z', budget_entry_id: 8, is_recurring: true })]
    expect(duePendingRows(window, linked, s, TODAY)).toEqual([])
    expect(duePendingRows(window, linked, s, '2026-12-04').map((r) => r.transaction.id)).toEqual([50, 60])
  })

  it('lists a row in both queries once', () => {
    const t = txn({ id: 40, transaction_date: '2026-10-01T00:00:00Z', budget_entry_id: 7, is_recurring: true })
    expect(duePendingRows([t], [t], s, TODAY)).toHaveLength(1)
  })

  it('reads the day from the wall-time components', () => {
    // 23:30 wall time on the 19th is still the 19th.
    const rows = duePendingRows([txn({ id: 40, transaction_date: '2026-10-19T23:30:00', budget_entry_id: 7, is_recurring: true })], [], s, TODAY)
    expect(rows[0]).toMatchObject({ date: '2026-10-19', overdue: true })
  })

  it('offers no action without can_post, and keeps a shared_full row', () => {
    const rows = duePendingRows(
      [
        txn({ id: 40, transaction_date: '2026-10-01T00:00:00Z', permissions: noPost, budget_entry_id: 7, is_recurring: true }),
        sharedTxn({ id: 50, transaction_date: TODAY + 'T00:00:00Z', is_recurring: true }),
      ],
      [],
      s,
      TODAY,
    )
    expect(rows.map((r) => [r.transaction.id, r.view, r.action])).toEqual([[40, 'full', null], [50, 'shared_full', 'posted']])
  })
})

describe('pendingLinkIds and pendingPostLabel', () => {
  const s = snap({
    card_charges: [card({
      missed: [cardMissed({ entry_id: 5, name: 'Spotify', pending_transaction_ids: [60, 12] })],
      charges: [charge({ name: 'Netflix', source: 'transaction', source_id: 50, kind: 'pending', occurrence_date: null, recurring: true })],
    })],
    missed: [missed({ entry_id: 2, name: 'Rent', pending_transaction_ids: [61, 60] })],
  })

  it('collects every linked id once, ascending', () => {
    expect(pendingLinkIds(s)).toEqual([12, 60, 61])
    expect(pendingLinkIds(snap({}))).toEqual([])
  })

  it('labels a recurring card charge Posted and anything else Mark posted', () => {
    expect(pendingPostLabel({ id: 50 }, s)).toBe('Posted')
    expect(pendingPostLabel({ id: 60 }, s)).toBe('Mark posted')
  })
})

describe('orderDueRows', () => {
  const pend = (id: number, date: string) => duePendingRows([txn({ id, transaction_date: `${date}T00:00:00Z`, budget_entry_id: 900 + id, is_recurring: true })], [], snap({}), TODAY)
  const names = (rows: ReturnType<typeof orderDueRows>) => rows.map((r) => (r.kind === 'pending' ? `p${r.transaction.id}` : r.name))

  it('puts an overdue pending row before a non-overdue recurring row', () => {
    const rec = dueRecurringRows(snap({ payables: [payable({ name: 'Rent', source_id: 1, occurrence_date: TODAY, due_date: TODAY })] }), TODAY)
    expect(names(orderDueRows(rec, pend(40, '2026-10-19')))).toEqual(['p40', 'Rent'])
  })

  it('puts missed and overdue rows ahead of due-today rows', () => {
    const rec = dueRecurringRows(
      snap({
        missed: [missed({ entry_id: 2, name: 'Old Rent', oldest_unlinked: '2026-09-01' })],
        payables: [
          payable({ name: 'Today', source_id: 11 }),
          payable({ name: 'Late', source_id: 12, occurrence_date: '2026-10-10', due_date: TODAY, original_date: '2026-10-10', overdue: true }),
        ],
      }),
      TODAY,
    )
    expect(names(orderDueRows(rec, pend(40, '2026-10-19')))).toEqual(['Old Rent', 'Late', 'p40', 'Today'])
  })

  it('puts the oldest overdue row first across kinds', () => {
    const rec = dueRecurringRows(snap({ payables: [payable({ name: 'Late', source_id: 12, occurrence_date: '2026-10-10', due_date: TODAY, original_date: '2026-10-10', overdue: true })] }), TODAY)
    expect(names(orderDueRows(rec, pend(40, '2026-10-05')))).toEqual(['p40', 'Late'])
  })

  it('orders a day tie by the recurring family order, then pending', () => {
    const rec = dueRecurringRows(
      snap({
        missed: [missed({ entry_id: 2, name: 'Zed', oldest_unlinked: '2026-10-10' })],
        payables: [payable({ name: 'Alpha', source_id: 12, occurrence_date: '2026-10-10', due_date: TODAY, original_date: '2026-10-10', overdue: true })],
      }),
      TODAY,
    )
    // dueRecurringRows' own order (name) is kept within the recurring family.
    expect(names(orderDueRows(rec, pend(40, '2026-10-10')))).toEqual(['Alpha', 'Zed', 'p40'])
  })

  it('orders two pending rows on one day by numeric id', () => {
    const rows = duePendingRows(
      [
        txn({ id: 10, transaction_date: '2026-10-19T00:00:00Z', budget_entry_id: 7, is_recurring: true }),
        txn({ id: 9, transaction_date: '2026-10-19T00:00:00Z', budget_entry_id: 7, is_recurring: true }),
      ],
      [],
      snap({}),
      TODAY,
    )
    expect(names(orderDueRows([], rows))).toEqual(['p9', 'p10'])
  })

  it("ranks a Limited overdue row as overdue under 'text'; under 'drop' it is absent", () => {
    const s = snap({
      payables: [limitedEvent('e2', true), payable({ name: 'Today', source_id: 11 })],
    })
    expect(names(orderDueRows(dueRecurringRows(s, TODAY, 'text'), []))).toEqual(['Expense', 'Today'])
    expect(names(orderDueRows(dueRecurringRows(s, TODAY, 'drop'), []))).toEqual(['Today'])
  })

  it('does not call a row due today overdue', () => {
    const [today] = dueRecurringRows(snap({ payables: [payable({ name: 'Today', source_id: 11 })] }), TODAY)
    expect(isOverdueRow(today!)).toBe(false)
    const [late] = pend(40, '2026-10-19')
    expect(isOverdueRow(late!)).toBe(true)
  })

  it('leaves the inputs alone and keeps every row', () => {
    const rec = dueRecurringRows(snap({ payables: [payable({ name: 'Today', source_id: 11 })] }), TODAY)
    const pending = pend(40, '2026-10-19')
    expect(pending).toHaveLength(1)
    const recCopy = [...rec]
    const pendCopy = [...pending]
    const out = orderDueRows(rec, pending)
    expect(out).toHaveLength(rec.length + pending.length)
    expect(rec).toEqual(recCopy)
    expect(pending).toEqual(pendCopy)
  })
})

const statementDue = (d: Partial<CardStatementDue> & Pick<CardStatementDue, 'account_id' | 'name'>): CardStatementDue => ({
  currency: 'PHP',
  close_date: '2026-10-03',
  due_date: '2026-10-24',
  clear_through: 4200,
  statement_count: 1,
  oldest_due: '2026-10-24',
  overdue: false,
  incomplete: false,
  unposted_installments: 0,
  unposted_postable: 0,
  ...d,
})

describe('dueStatementRows', () => {
  it('maps each card statement to one row, in the server order', () => {
    const s = snap({
      card_statements_due: [
        statementDue({ account_id: 9, name: 'Visa' }),
        statementDue({
          account_id: 4, name: 'Zed Card', currency: 'USD', close_date: '2026-09-28', due_date: '2026-10-19',
          clear_through: 310.5, statement_count: 2, oldest_due: '2026-09-19', overdue: true, incomplete: true,
        }),
      ],
    })
    expect(dueStatementRows(s)).toEqual<DueStatementRow[]>([
      {
        kind: 'statement', key: 'statement:9', cardId: 9, name: 'Visa', closeDate: '2026-10-03', dueDate: '2026-10-24',
        oldestDue: '2026-10-24', overdue: false, statements: 1, amount: 4200, currency: 'PHP', incomplete: false,
        unposted: 0, unpostedPostable: 0,
      },
      {
        kind: 'statement', key: 'statement:4', cardId: 4, name: 'Zed Card', closeDate: '2026-09-28', dueDate: '2026-10-19',
        oldestDue: '2026-09-19', overdue: true, statements: 2, amount: 310.5, currency: 'USD', incomplete: true,
        unposted: 0, unpostedPostable: 0,
      },
    ])
  })

  it('is empty when the snapshot lists no statement', () => {
    expect(dueStatementRows(snap({}))).toEqual([])
  })

  it('leaves a payables statement row and card charges to Group A, unchanged', () => {
    const parts = {
      payables: [payable({ name: 'Visa statement', source: 'statement', source_id: 9, statement_close: '2026-10-03' })],
      card_charges: [card({ charges: [charge({ name: 'Spotify', source_id: 5 })] })],
    }
    const without = dueRecurringRows(snap(parts), TODAY)
    const withStatement = dueRecurringRows(snap({ ...parts, card_statements_due: [statementDue({ account_id: 9, name: 'Visa' })] }), TODAY)
    expect(withStatement).toEqual(without)
  })

  it("keeps the card's missed subscription row once the statement is paid", () => {
    // After a Full Pay the card leaves card_statements_due; the unrecorded subscription
    // in the paid cycle stays in the card's missed list.
    const s = snap({
      card_statements_due: [],
      card_charges: [card({ missed: [cardMissed({ entry_id: 5, name: 'Spotify', count: 1, unlinked_count: 1, oldest: '2026-09-28', oldest_unlinked: '2026-09-28' })] })],
    })
    expect(dueStatementRows(s)).toEqual([])
    expect(missedRows(dueRecurringRows(s, TODAY))).toMatchObject([{ key: 'missed:5', name: 'Spotify', count: 1, oldest: '2026-09-28' }])
  })
})

describe('orderDueRows with statements', () => {
  const pend = (id: number, date: string) => duePendingRows([txn({ id, transaction_date: `${date}T00:00:00Z`, budget_entry_id: 900 + id, is_recurring: true })], [], snap({}), TODAY)
  const stmts = (...due: CardStatementDue[]) => dueStatementRows(snap({ card_statements_due: due }))
  const names = (rows: readonly DueSectionRow[]) =>
    rows.map((r) => (r.kind === 'pending' ? `p${r.transaction.id}` : r.kind === 'statement' ? `s${r.cardId}` : r.name))

  it('keeps the two-argument form and its return type', () => {
    const rec = dueRecurringRows(snap({ payables: [payable({ name: 'Today', source_id: 11 })] }), TODAY)
    const out: DueRow[] = orderDueRows(rec, pend(40, '2026-10-19'))
    expect(names(out)).toEqual(['p40', 'Today'])
  })

  it('puts an overdue statement ahead of a non-overdue recurring row, by its oldest owed due day', () => {
    const rec = dueRecurringRows(snap({ payables: [payable({ name: 'Today', source_id: 11 })] }), TODAY)
    const statements = stmts(statementDue({ account_id: 9, name: 'Visa', overdue: true, statement_count: 2, oldest_due: '2026-09-24' }))
    expect(names(orderDueRows(rec, pend(40, '2026-10-01'), statements))).toEqual(['s9', 'p40', 'Today'])
  })

  it('sorts a non-overdue statement after the rows due today, whatever its due day', () => {
    const rec = dueRecurringRows(snap({ payables: [payable({ name: 'Today', source_id: 11 })] }), TODAY)
    expect(names(orderDueRows(rec, [], stmts(statementDue({ account_id: 9, name: 'Visa', oldest_due: '2026-10-24' }))))).toEqual(
      ['Today', 's9'],
    )
  })

  it('orders a day tie as recurring family, then statements by name and card id, then pending', () => {
    const day = '2026-10-10'
    const rec = dueRecurringRows(
      snap({ payables: [payable({ name: 'Zulu', source_id: 12, occurrence_date: day, due_date: TODAY, original_date: day, overdue: true })] }),
      TODAY,
    )
    const statements = stmts(
      statementDue({ account_id: 8, name: 'Visa', overdue: true, oldest_due: day }),
      statementDue({ account_id: 3, name: 'Visa', overdue: true, oldest_due: day }),
      statementDue({ account_id: 1, name: 'Amex', overdue: true, oldest_due: day }),
    )
    expect(names(orderDueRows(rec, pend(40, day), statements))).toEqual(['Zulu', 's1', 's3', 's8', 'p40'])
  })

  it('calls an overdue statement row overdue and a current one not', () => {
    const [late, current] = stmts(
      statementDue({ account_id: 1, name: 'Amex', overdue: true }),
      statementDue({ account_id: 2, name: 'Visa' }),
    )
    expect(isOverdueRow(late!)).toBe(true)
    expect(isOverdueRow(current!)).toBe(false)
  })

  it('leaves the inputs alone and keeps every row', () => {
    const rec = dueRecurringRows(snap({ payables: [payable({ name: 'Today', source_id: 11 })] }), TODAY)
    const pending = pend(40, '2026-10-19')
    expect(pending).toHaveLength(1)
    const statements = stmts(
      statementDue({ account_id: 2, name: 'Visa' }),
      statementDue({ account_id: 1, name: 'Amex', overdue: true }),
    )
    const copies = [structuredClone(rec), structuredClone(pending), structuredClone(statements)]
    const out = orderDueRows(rec, pending, statements)
    expect(out).toHaveLength(rec.length + pending.length + statements.length)
    expect([rec, pending, statements]).toEqual(copies)
    expect(names(statements)).toEqual(['s2', 's1'])
  })
})

describe('effectiveDuePage', () => {
  it('keeps the chosen page on the same day', () => {
    expect(effectiveDuePage({ page: 3, day: TODAY }, TODAY)).toBe(3)
  })

  it('is page 1 on a new day, even while the list is briefly short', () => {
    const state = { page: 3, day: '2026-10-19' }
    // The new day's window has not fully arrived: 5 rows is 2 pages, so page 3 alone would clamp to page 2.
    const shown = pageWindow(5, effectiveDuePage(state, TODAY), DUE_PAGE_SIZE).page
    expect(shown).toBe(1)
    const persisted = { page: shown, day: TODAY }
    // When the rows arrive again the reader is still on page 1.
    expect(pageWindow(9, effectiveDuePage(persisted, TODAY), DUE_PAGE_SIZE).page).toBe(1)
  })
})

const apRow = (r: Partial<InstallmentAutoPostRow> & Pick<InstallmentAutoPostRow, 'entry_id' | 'name'>): InstallmentAutoPostRow => ({
  account_name: 'Visa',
  due_count: 1,
  postable_count: 1,
  due_today_count: 1,
  oldest: TODAY,
  state: 'on',
  block_reason: null,
  can_post: true,
  can_review: true,
  ...r,
})

describe('installment auto-post in the due section', () => {
  it('a missed installment row carries its state, reason and label', () => {
    const s = snap({
      auto_post_scheduled: true,
      missed: [missed({ entry_id: 5, name: 'Tablet', capped: true, plan_kind: null, auto_post: 'on', can_review: true })],
    })
    const [row] = missedRows(dueRecurringRows(s, TODAY))
    expect(row?.autoPost).toBe('on')
    expect(row?.autoPostLabel).toBe('Auto-posts each morning')
    expect(row?.review).toBe(false)
  })

  it('shows Review on an unreviewed or held row only with can_review', () => {
    const rowFor = (auto_post: 'unreviewed' | 'held', can_review: boolean) =>
      missedRows(dueRecurringRows(snap({ missed: [missed({ entry_id: 5, name: 'Tablet', plan_kind: null, auto_post, can_review })] }), TODAY))[0]
    expect(rowFor('unreviewed', true)?.review).toBe(true)
    expect(rowFor('held', true)?.review).toBe(true)
    expect(rowFor('unreviewed', false)?.review).toBe(false)
    expect(rowFor('held', false)?.review).toBe(false)
    expect(rowFor('unreviewed', false)?.autoPostLabel).toBe('Review to auto-post')
  })

  it('carries a blocked reason into the label, and no state for a plain missed row', () => {
    const blocked = missedRows(
      dueRecurringRows(snap({ missed: [missed({ entry_id: 5, name: 'T', plan_kind: null, auto_post: 'blocked', block_reason: 'foreign_currency' })] }), TODAY),
    )[0]
    expect(blocked?.blockReason).toBe('foreign_currency')
    expect(blocked?.autoPostLabel).toContain('another currency')
    const plain = missedRows(dueRecurringRows(snap({ missed: [missed({ entry_id: 6, name: 'Rent' })] }), TODAY))[0]
    expect(plain?.autoPost).toBeNull()
    expect(plain?.autoPostLabel).toBeNull()
    expect(plain?.review).toBe(false)
  })

  it('a card missed row has no auto-post state', () => {
    const s = snap({ card_charges: [card({ missed: [cardMissed({ entry_id: 3, name: 'Netflix' })] })] })
    expect(missedRows(dueRecurringRows(s, TODAY))[0]?.autoPost).toBeNull()
  })
})

describe('dueReviewNotice', () => {
  const clean = { entry_version: '2026-10-17T03:04:05.123456+00:00', review_token: 'tok' }
  it('is null with nothing to review', () => {
    expect(dueReviewNotice(snap({}))).toBeNull()
  })
  it('counts the installments and lists one entry each, with clean and reason', () => {
    const one = dueReviewNotice(
      snap({ installment_review: [{ entry_id: 1, name: 'Tablet', account_name: 'Visa', missed_count: 2, clean_review: null }] }),
    )
    expect(one?.text).toBe("1 card installment doesn't auto-post yet")
    expect(one?.entries).toEqual([
      {
        entryId: 1,
        name: 'Tablet',
        accountName: 'Visa',
        missedCount: 2,
        clean: false,
        reason: '2 missed months to record · review it on its own',
      },
    ])
    const two = dueReviewNotice(
      snap({
        installment_review: [
          { entry_id: 1, name: 'Tablet', account_name: 'Visa', missed_count: 1, clean_review: null },
          { entry_id: 2, name: 'Phone', account_name: 'Visa', missed_count: 0, clean_review: clean },
        ],
      }),
    )
    expect(two?.text).toBe("2 card installments don't auto-post yet")
    expect(two?.entries[0]?.reason).toBe('1 missed month to record · review it on its own')
    expect(two?.entries[1]).toMatchObject({ clean: true, reason: null, missedCount: 0 })
  })
  it('falls back when nothing is missed but there is no clean binding', () => {
    const n = dueReviewNotice(
      snap({ installment_review: [{ entry_id: 3, name: 'Pending', account_name: 'Visa', missed_count: 0, clean_review: null }] }),
    )
    expect(n?.entries[0]).toMatchObject({ clean: false, reason: 'Needs a review of its own' })
  })
})

describe('postNowCount', () => {
  it('sums postable_count: a held row adds its postable months, off and blocked add 0', () => {
    const s = snap({
      installment_auto_post: [
        apRow({ entry_id: 1, name: 'A', postable_count: 2 }),
        apRow({ entry_id: 2, name: 'B', state: 'held', due_count: 4, postable_count: 1 }),
        apRow({ entry_id: 3, name: 'C', state: 'off', postable_count: 0 }),
        apRow({ entry_id: 4, name: 'D', state: 'blocked', block_reason: 'ambiguous', postable_count: 0 }),
        apRow({ entry_id: 5, name: 'E', can_post: false, postable_count: 0 }),
      ],
    })
    expect(postNowCount(s)).toBe(3)
  })
  it('is 0 with no rows, and has no button text then', () => {
    expect(postNowCount(snap({}))).toBe(0)
    expect(postNowText(0)).toBeNull()
  })
  it('words the button and the quiet line by count', () => {
    expect(postNowText(1)).toBe('Post 1 due installment month now')
    expect(postNowText(3)).toBe('Post 3 due installment months now')
    expect(postedOnOpenText(0)).toBeNull()
    expect(postedOnOpenText(1)).toBe('Posted 1 due payment')
    expect(postedOnOpenText(2)).toBe('Posted 2 due payments')
  })
})

describe('shouldPostOnOpen', () => {
  it('is true exactly when postNowCount is above 0', () => {
    expect(shouldPostOnOpen(snap({}))).toBe(false)
    expect(shouldPostOnOpen(snap({ installment_auto_post: [apRow({ entry_id: 1, name: 'A', postable_count: 0, state: 'off' })] }))).toBe(false)
    expect(shouldPostOnOpen(snap({ installment_auto_post: [apRow({ entry_id: 1, name: 'A' })] }))).toBe(true)
    expect(shouldPostOnOpen(snap({ installment_auto_post: [apRow({ entry_id: 1, name: 'A', state: 'held', postable_count: 1, due_count: 3 })] }))).toBe(true)
  })

  it('is also true when an autopay payment is postable, and false when every one is held', () => {
    const due = (postable_count: number) => ({
      source: 'budget_entry' as const, source_id: 9, name: 'Rent', account_name: 'Bank', due_count: 1,
      postable_count, oldest: '2026-11-01', state: 'on' as const, block_reason: null,
    })
    expect(shouldPostOnOpen({ ...snap({}), autopay_due: [due(1)] })).toBe(true)
    expect(shouldPostOnOpen({ ...snap({}), autopay_due: [due(0)] })).toBe(false)
  })
})

describe('dueTodayLines', () => {
  it('lists an installment due today that no missed row covers, with its state label', () => {
    const s = snap({
      auto_post_scheduled: false,
      installment_auto_post: [apRow({ entry_id: 1, name: 'Phone', due_count: 1 })],
    })
    const [line] = dueTodayLines(s)
    expect(line?.text).toBe('Phone · 1 due today · Auto-posts when you open Activity')
    expect(line?.canPost).toBe(true)
  })
  it('leaves out an entry a missed row already shows', () => {
    const s = snap({
      installment_auto_post: [apRow({ entry_id: 5, name: 'Tablet', due_count: 3, due_today_count: 1 })],
      missed: [missed({ entry_id: 5, name: 'Tablet', auto_post: 'on' })],
    })
    expect(dueTodayLines(s)).toEqual([])
  })
  it('lists no line when every month due is before today and has a pending linked row', () => {
    const s = snap({
      installment_auto_post: [apRow({ entry_id: 5, name: 'Tablet', due_count: 3, postable_count: 3, due_today_count: 0, oldest: '2026-08-20' })],
      missed: [missed({ entry_id: 5, name: 'Tablet', auto_post: 'on', count: 3, unlinked_count: 0, oldest_unlinked: null, pending_transaction_ids: [41, 42, 43] })],
    })
    expect(dueTodayLines(s)).toEqual([])
  })
  it('counts only the month due today when the months before it have pending linked rows', () => {
    const s = snap({
      auto_post_scheduled: true,
      installment_auto_post: [apRow({ entry_id: 5, name: 'Tablet', due_count: 3, postable_count: 3, due_today_count: 1, oldest: '2026-08-20' })],
      missed: [missed({ entry_id: 5, name: 'Tablet', auto_post: 'on', count: 2, unlinked_count: 0, oldest_unlinked: null, pending_transaction_ids: [41, 42] })],
    })
    const [line, ...rest] = dueTodayLines(s)
    expect(rest).toEqual([])
    expect(line?.dueCount).toBe(1)
    expect(line?.text).toBe('Tablet · 1 due today · Auto-posts each morning')
    expect(line?.canPost).toBe(true)
  })
  it('lists no line for past months only when no missed row stands for the entry', () => {
    // A shared editor's view of an inactive card's installment: missed leaves it out for scope.
    const s = snap({
      installment_auto_post: [apRow({ entry_id: 5, name: 'Tablet', due_count: 3, postable_count: 0, due_today_count: 0, oldest: '2026-07-05', state: 'blocked', block_reason: 'creator_no_access' })],
    })
    expect(dueTodayLines(s)).toEqual([])
  })
  it('offers Review only for an unreviewed or held row the caller can review', () => {
    const s = snap({
      installment_auto_post: [
        apRow({ entry_id: 1, name: 'A', state: 'unreviewed', postable_count: 0 }),
        apRow({ entry_id: 2, name: 'B', state: 'held', can_review: false }),
        apRow({ entry_id: 3, name: 'C', state: 'on' }),
      ],
    })
    expect(dueTodayLines(s).map((l) => l.canReview)).toEqual([true, false, false])
  })
})

describe('statementRowText', () => {
  it('reads an unposted-only row with Review or Mark paid in Installments and no Pay', () => {
    const out = statementRowText({ amount: 0, unposted: 3, unpostedPostable: 0 })
    expect(out.unpostedOnly).toBe(true)
    expect(out.text).toBe('3 installment months not yet posted')
    expect(out.guidance).toBe('Review or Mark paid in Installments')
    expect(out.pay).toBe(false)
    expect(out.post).toBe(false)
  })
  it('offers Post now, and no guidance, when an unposted-only row has postable months', () => {
    const out = statementRowText({ amount: 0, unposted: 2, unpostedPostable: 2 })
    expect(out.post).toBe(true)
    expect(out.guidance).toBeNull()
    expect(out.pay).toBe(false)
  })
  it('keeps Pay and adds the unposted note when Full is above 0', () => {
    const out = statementRowText({ amount: 4200, unposted: 3, unpostedPostable: 1 })
    expect(out.unpostedOnly).toBe(false)
    expect(out.pay).toBe(true)
    expect(out.text).toBeNull()
    expect(out.note).toBe(
      'Full leaves out 3 installment months not yet posted. 2 of them need Review or Mark paid in Installments',
    )
  })
  it('is a plain Plan C row with no unposted months', () => {
    expect(statementRowText({ amount: 4200, unposted: 0, unpostedPostable: 0 })).toEqual({
      unpostedOnly: false, text: null, note: null, pay: true, post: false, guidance: null,
    })
  })
  it('maps the unposted counts from the snapshot onto the row', () => {
    const [row] = dueStatementRows(
      snap({ card_statements_due: [statementDue({ account_id: 9, name: 'Visa', clear_through: 0, unposted_installments: 3, unposted_postable: 1 })] }),
    )
    expect(row?.unposted).toBe(3)
    expect(row?.unpostedPostable).toBe(1)
  })
})

describe('isOneOffPending', () => {
  it.each([
    ['F1: full, linked, flag false', txn({ id: 1, transaction_date: TODAY, budget_entry_id: 7, is_recurring: false }), false],
    ['F2: full, unlinked, flag true', txn({ id: 2, transaction_date: TODAY, is_recurring: true }), true],
    ['S1: shared, flag true', sharedTxn({ id: 3, transaction_date: TODAY, is_recurring: true }), false],
    ['S2: shared, flag false', sharedTxn({ id: 4, transaction_date: TODAY, is_recurring: false }), true],
    ['F3: plain full', txn({ id: 5, transaction_date: TODAY }), true],
  ])('%s', (_name, t, oneOff) => {
    expect(isOneOffPending(t)).toBe(oneOff)
  })
})

describe('Due and Not posted yet split the pending rows', () => {
  const none = snap({})

  it('keeps a tied, unlinked row dated yesterday in Due as overdue (a paused entry)', () => {
    const rows = duePendingRows([txn({ id: 1, transaction_date: '2026-10-19T00:00:00Z', budget_entry_id: 7, is_recurring: true })], [], none, TODAY)
    expect(rows.map((r) => [r.transaction.id, r.overdue])).toEqual([[1, true]])
  })

  it('keeps a shared recurring row dated yesterday in Due as overdue', () => {
    const rows = duePendingRows([sharedTxn({ id: 3, transaction_date: '2026-10-19T00:00:00Z', is_recurring: true })], [], none, TODAY)
    expect(rows.map((r) => [r.transaction.id, r.view, r.overdue])).toEqual([[3, 'shared_full', true]])
  })

  it('lists a tied, unlinked, non-recurring row dated today in neither tab', () => {
    const t = txn({ id: 1, transaction_date: TODAY + 'T00:00:00Z', budget_entry_id: 7, is_recurring: false })
    expect(duePendingRows([t], [], none, TODAY)).toEqual([])
    expect(notPostedRows([t], TODAY)).toEqual([])
  })

  it('keeps a linked row dated yesterday in Due as overdue', () => {
    const s = snap({ missed: [missed({ entry_id: 2, name: 'Rent', pending_transaction_ids: [9] })] })
    const t = txn({ id: 9, transaction_date: '2026-10-19T00:00:00Z', budget_entry_id: 2, is_recurring: true })
    expect(duePendingRows([], [t], s, TODAY).map((r) => [r.transaction.id, r.overdue])).toEqual([[9, true]])
    expect(notPostedRows([t], TODAY)).toEqual([])
  })

  it('drops a one-off from Due, however old', () => {
    expect(duePendingRows([txn({ id: 1, transaction_date: '2026-01-01T00:00:00Z' })], [], none, TODAY)).toEqual([])
  })

  it('is disjoint, and together covers every visible unposted row dated today or earlier but a tied row dated today with no link', () => {
    const s = snap({ missed: [missed({ entry_id: 2, name: 'Rent', pending_transaction_ids: [4] })] })
    const D = (n: number) => `2026-10-${String(n).padStart(2, '0')}T00:00:00Z`
    const rows = [
      txn({ id: 1, transaction_date: D(20) }),
      txn({ id: 2, transaction_date: D(19) }),
      txn({ id: 3, transaction_date: D(20), budget_entry_id: 7, is_recurring: true }),
      txn({ id: 4, transaction_date: D(20), budget_entry_id: 2, is_recurring: true }),
      txn({ id: 5, transaction_date: D(19), budget_entry_id: 7, is_recurring: true }),
      txn({ id: 6, transaction_date: D(1), permissions: noPost }),
      txn({ id: 7, transaction_date: D(25) }),
      txn({ id: 8, transaction_date: D(25), budget_entry_id: 7, is_recurring: true }),
      txn({ id: 9, transaction_date: D(10), is_posted: true }),
      sharedTxn({ id: 10, transaction_date: D(19), is_recurring: true }),
      sharedTxn({ id: 11, transaction_date: D(19), is_recurring: false }),
      sharedTxn({ id: 12, transaction_date: D(20), is_recurring: true }),
      sharedTxn({ id: 13, transaction_date: D(20), is_recurring: false }),
      limitedTxn(14, D(5)),
    ]
    const due = new Set(duePendingRows(rows, [], s, TODAY).map((r) => r.transaction.id))
    const np = new Set(notPostedRows(rows, TODAY).map((r) => r.transaction.id))
    expect([...due].filter((id) => np.has(id))).toEqual([])
    const visible = rows
      .filter((t): t is FullTransaction | SharedFullTransaction => t.view !== 'limited' && !t.is_posted)
      .filter((t) => t.transaction_date.slice(0, 10) <= TODAY)
      .map((t) => t.id)
    const uncovered = visible.filter((id) => !due.has(id) && !np.has(id))
    expect(uncovered.sort((a, b) => a - b)).toEqual([3, 12])
    expect([...due].sort((a, b) => a - b)).toEqual([4, 5, 10])
    expect([...np].sort((a, b) => a - b)).toEqual([1, 2, 6, 11, 13])
  })
})

describe('notPostedRows', () => {
  const oneOff = (id: number, date: string, extra: Partial<FullTransaction> = {}) => txn({ id, transaction_date: `${date}T00:00:00Z`, ...extra })

  it('lists one-offs oldest first, with how long ago each was logged', () => {
    const rows = notPostedRows([oneOff(3, TODAY), oneOff(2, '2026-10-19'), oneOff(1, '2026-10-15')], TODAY)
    expect(rows.map((r) => [r.transaction.id, r.date, r.daysAgo, r.logged])).toEqual([
      [1, '2026-10-15', 5, 'logged 5 days ago'],
      [2, '2026-10-19', 1, 'logged 1 day ago'],
      [3, TODAY, 0, 'logged today'],
    ])
    expect(rows[0]).toMatchObject({ kind: 'not_posted', view: 'full', key: 'not_posted:1' })
  })

  it('orders two rows on one day by numeric id', () => {
    expect(notPostedRows([oneOff(10, '2026-10-19'), oneOff(9, '2026-10-19')], TODAY).map((r) => r.transaction.id)).toEqual([9, 10])
  })

  it('drops posted, Limited, future, tied and linked rows', () => {
    const rows = notPostedRows(
      [
        oneOff(1, '2026-10-19', { is_posted: true }),
        limitedTxn(2, '2026-10-19T00:00:00Z'),
        oneOff(3, '2026-10-21'),
        oneOff(4, '2026-10-19', { budget_entry_id: 7, is_recurring: false }),
        sharedTxn({ id: 5, transaction_date: '2026-10-19T00:00:00Z', is_recurring: true }),
        // A full row a missed row links carries its entry id.
        oneOff(6, '2026-10-19', { budget_entry_id: 2, is_recurring: true }),
        oneOff(7, '2026-10-19'),
      ],
      TODAY,
    )
    expect(rows.map((r) => r.transaction.id)).toEqual([7])
  })

  it('keeps a shared one-off, with Mark posted only when the caller can post', () => {
    const rows = notPostedRows(
      [
        sharedTxn({ id: 1, transaction_date: '2026-10-19T00:00:00Z', is_recurring: false }),
        sharedTxn({ id: 2, transaction_date: '2026-10-19T00:00:00Z', is_recurring: false, permissions: noPost }),
      ],
      TODAY,
    )
    expect(rows.map((r) => [r.transaction.id, r.view, r.action])).toEqual([[1, 'shared_full', 'mark_posted'], [2, 'shared_full', null]])
  })

  it('lists a row seen in two batches once', () => {
    const t = oneOff(1, '2026-10-19')
    expect(notPostedRows([t, { ...t }], TODAY)).toHaveLength(1)
  })

  it('includes a row dated today and reads the wall-time day', () => {
    const rows = notPostedRows([txn({ id: 1, transaction_date: '2026-10-19T23:30:00' })], TODAY)
    expect(rows[0]).toMatchObject({ date: '2026-10-19', daysAgo: 1 })
    expect(notPostedRows([oneOff(2, TODAY)], TODAY)).toHaveLength(1)
  })

  it('does not mutate its input', () => {
    const input = [oneOff(2, '2026-10-19'), oneOff(1, '2026-10-15')]
    const copy = structuredClone(input)
    notPostedRows(input, TODAY)
    expect(input).toEqual(copy)
  })
})

describe('loggedDays and loggedText', () => {
  it('counts whole calendar days', () => {
    expect(loggedDays('2026-10-19T23:30:00', '2026-10-20')).toBe(1)
    expect(loggedDays('2025-12-31', '2026-01-01')).toBe(1)
    expect(loggedDays('2028-02-28', '2028-03-01')).toBe(2)
    expect(loggedDays('2026-10-20', '2026-10-20')).toBe(0)
  })

  it('clamps a future day at 0 and gives null for an unreadable day', () => {
    expect(loggedDays('2026-10-25', '2026-10-20')).toBe(0)
    expect(loggedDays('', '2026-10-20')).toBeNull()
    expect(loggedDays('2026-10-20', '')).toBeNull()
  })

  it('words the count', () => {
    expect(loggedText(0)).toBe('logged today')
    expect(loggedText(1)).toBe('logged 1 day ago')
    expect(loggedText(2)).toBe('logged 2 days ago')
    expect(loggedText(30)).toBe('logged 30 days ago')
  })
})

describe('STU-511: Due loses subscription and installment rows', () => {
  // One snapshot holding every kind of row: which tab lists each is `plan_kind`'s call.
  const mixed = () =>
    snap({
      card_charges: [
        card({
          charges: [
            charge({ name: 'Netflix', source_id: 1, plan_kind: 'subscription' }),
            charge({ name: 'Phone', source_id: 2, kind: 'installment', plan_kind: 'installment' }),
            charge({ name: 'Meralco', source_id: 3, kind: 'bill', plan_kind: null }),
          ],
          missed: [cardMissed({ entry_id: 4, name: 'Spotify', plan_kind: 'subscription', oldest: '2026-09-20', oldest_unlinked: '2026-09-20', count: 1, unlinked_count: 1 })],
        }),
      ],
      payables: [
        payable({ name: 'Gym', source_id: 5, kind: 'cash', plan_kind: 'subscription', account_name: 'Checking' }),
        payable({ name: 'Rent', source_id: 6, kind: 'cash', plan_kind: null }),
        limitedEvent('p-1'),
      ],
      upcoming_this_month: [upcoming({ name: 'Salary', source_id: 7, entry_type: 'income', plan_kind: null })],
      missed: [
        missed({ entry_id: 8, name: 'Tablet', kind: 'installment', plan_kind: 'installment', capped: true, auto_post: 'unreviewed', can_review: true }),
        missed({ entry_id: 9, name: 'Water', kind: 'cash', plan_kind: null }),
      ],
    })

  const names = (rows: readonly { name: string }[]) => rows.map((r) => r.name).sort()

  describe('dueRecurringRows', () => {
    it('keeps rent, bills, the missed cash entry, income and Limited rows only', () => {
      const rows = dueRecurringRows(mixed(), TODAY)
      expect(names(rows)).toEqual(['Expense', 'Meralco', 'Rent', 'Salary', 'Water'])
      expect(missedRows(rows).map((r) => r.name)).toEqual(['Water'])
      expect(limitedOf(rows)).toHaveLength(1)
    })

    it('reads a missing plan_kind as null: an older API keeps every row in Due', () => {
      const s = mixed()
      const strip = <T extends object>(row: T): T => {
        const { plan_kind: _drop, ...rest } = row as T & { plan_kind?: unknown }
        return rest as T
      }
      const old: DashboardSnapshot = {
        ...s,
        card_charges: s.card_charges.map((c) => ({
          ...c,
          charges: c.charges.map((ch) => (ch.view === 'limited' ? ch : strip(ch))),
          missed: c.missed.map(strip),
        })),
        payables: s.payables.map((p) => (p.view === 'limited' ? p : strip(p))),
        upcoming_this_month: s.upcoming_this_month.map((u) => (u.view === 'limited' ? u : strip(u))),
        missed: s.missed.map(strip),
      }
      expect(JSON.stringify(old)).not.toContain('plan_kind')
      const rows = dueRecurringRows(old, TODAY)
      expect(names(rows)).toEqual(['Expense', 'Gym', 'Meralco', 'Netflix', 'Phone', 'Rent', 'Salary', 'Spotify', 'Tablet', 'Water'])
      expect(missedRows(rows).map((r) => r.name).sort()).toEqual(['Spotify', 'Tablet', 'Water'])
    })
  })

  describe('subscriptionPastRows', () => {
    it("holds the missed subscription as a missed row and today's as entry rows, nothing else", () => {
      const rows = subscriptionPastRows(mixed(), TODAY)
      expect(rows.map((r) => r.key)).toEqual(['missed:4', '5:2026-10-20', '1:2026-10-20'])
      const [spotify, gym, netflix] = rows
      expect(spotify).toMatchObject({ kind: 'missed', name: 'Spotify', text: '1 missed since Sep 20th, 2026', actions: ['charged', 'posted'] })
      expect(gym).toMatchObject({ kind: 'recurring', name: 'Gym', overdue: false, actions: ['mark_paid'] })
      expect(netflix).toMatchObject({ kind: 'recurring', name: 'Netflix', overdue: false, actions: ['charged', 'posted'] })
    })

    it('leaves installments to Installments: neither Due nor Subscriptions lists them', () => {
      const s = mixed()
      const all = [...dueRecurringRows(s, TODAY), ...subscriptionPastRows(s, TODAY)].map((r) => r.name)
      expect(all).not.toContain('Phone')
      expect(all).not.toContain('Tablet')
    })

    it('drops a past occurrence its missed row covers, keeps today and flags an uncovered one overdue', () => {
      const s = snap({
        card_charges: [
          card({
            charges: [
              // Covered: Spotify's missed row starts on 2026-09-20.
              charge({ name: 'Spotify', source_id: 4, plan_kind: 'subscription', date: '2026-10-15', occurrence_date: '2026-10-15', overdue: true }),
              charge({ name: 'Spotify', source_id: 4, plan_kind: 'subscription' }),
              // No missed row: listed, overdue.
              charge({ name: 'Cloud', source_id: 11, plan_kind: 'subscription', date: '2026-10-18', occurrence_date: '2026-10-18', overdue: true }),
            ],
            missed: [cardMissed({ entry_id: 4, name: 'Spotify', plan_kind: 'subscription', oldest: '2026-09-20', oldest_unlinked: '2026-09-20', count: 1, unlinked_count: 1 })],
          }),
        ],
      })
      const rows = subscriptionPastRows(s, TODAY)
      expect(rows.map((r) => r.key)).toEqual(['missed:4', '11:2026-10-18', '4:2026-10-20'])
      expect(rows[1]).toMatchObject({ kind: 'recurring', overdue: true })
      expect(dueRecurringRows(s, TODAY)).toEqual([])
    })
  })

  describe('orderSubscriptionRows', () => {
    const future = (name: string, entry_id: number, day: string): UpcomingOccurrence => ({
      view: 'full',
      entry_id,
      name,
      occurrence_date: day,
      entry_type: 'expense',
      is_transfer: false,
      kind: 'subscription',
      plan_kind: 'subscription',
      amount: 500,
      currency: 'PHP',
      account_name: 'Visa',
      transfer_to_account_name: null,
      capped: false,
      can_mark_paid: true,
      recordable: true,
      auto_post: null,
      block_reason: null,
      can_review: false,
    })

    it('lists missed, then overdue, then today, then the future by day', () => {
      const s = snap({
        card_charges: [
          card({
            charges: [
              charge({ name: 'Cloud', source_id: 11, plan_kind: 'subscription', date: '2026-10-18', occurrence_date: '2026-10-18', overdue: true }),
              charge({ name: 'Netflix', source_id: 1, plan_kind: 'subscription' }),
            ],
            missed: [cardMissed({ entry_id: 4, name: 'Spotify', plan_kind: 'subscription', oldest: '2026-09-20', oldest_unlinked: '2026-09-20', count: 1, unlinked_count: 1 })],
          }),
        ],
      })
      const past = subscriptionPastRows(s, TODAY)
      const later = [future('Disney', 12, '2026-10-25'), future('Apple', 13, '2026-10-22'), future('Adobe', 14, '2026-10-25')]
      const before = later.map((o) => o.name)
      const rows = orderSubscriptionRows(past, later)
      expect(rows.map((r) => r.key)).toEqual([
        'missed:4',
        '11:2026-10-18',
        '1:2026-10-20',
        'occ:13:2026-10-22',
        'occ:14:2026-10-25',
        'occ:12:2026-10-25',
      ])
      expect(rows[3]).toMatchObject({ kind: 'occurrence', day: '2026-10-22' })
      expect(later.map((o) => o.name)).toEqual(before)
    })

    it('puts a missed row first even when its day is later than an overdue row', () => {
      const missedLate = cardMissed({ entry_id: 4, name: 'Spotify', plan_kind: 'subscription', oldest: '2026-10-19', oldest_unlinked: '2026-10-19', count: 1, unlinked_count: 1 })
      const today = charge({ name: 'Netflix', source_id: 1, plan_kind: 'subscription' })
      const rows = orderSubscriptionRows(subscriptionPastRows(snap({ card_charges: [card({ charges: [today], missed: [missedLate] })] }), TODAY), [
        future('Apple', 13, '2026-10-21'),
      ])
      expect(rows.map((r) => r.key)).toEqual(['missed:4', '1:2026-10-20', 'occ:13:2026-10-21'])
    })
  })

  describe('installmentPlanView', () => {
    const plan = (over: Partial<InstallmentPlan> = {}): InstallmentPlan => ({
      view: 'full',
      entry_id: 21,
      name: 'BDO balance convert',
      account_name: 'Visa',
      amount: 2500,
      currency: 'PHP',
      next_charge: '2026-10-27',
      missed: 0,
      payments_left: 10,
      payments_total: 12,
      can_mark_paid: true,
      auto_post: 'off',
      block_reason: null,
      can_review: true,
      recordable: true,
      ...over,
    })

    it('reads "10 of 12 left" and the next charge, with Charged and Posted', () => {
      expect(installmentPlanView(plan(), TODAY, true)).toEqual({
        overdue: false,
        leftText: '10 of 12 left',
        nextText: 'Next charge Oct 27th, 2026',
        missedText: null,
        autoPostLabel: 'Auto-post off · Mark paid',
        actions: ['charged', 'posted'],
        review: false,
      })
    })

    it('reads the effective date of a moved next charge, and says where it was moved from', () => {
      const moved = installmentPlanView(plan({ next_charge: '2026-10-27', effective_date: '2026-10-30' }), TODAY, true)
      expect(moved.nextText).toBe('Next charge Oct 30th, 2026 (moved from Oct 27th, 2026)')
      expect(installmentPlanView(plan({ effective_date: '2026-10-27' }), TODAY, true).nextText).toBe('Next charge Oct 27th, 2026')
      expect(installmentPlanView(plan({ effective_date: null }), TODAY, true).nextText).toBe('Next charge Oct 27th, 2026')
    })

    it('is overdue by its effective date: a charge moved past today is not, one moved before it is', () => {
      expect(installmentPlanView(plan({ next_charge: '2026-10-19', effective_date: '2026-10-25' }), TODAY, true).overdue).toBe(false)
      expect(installmentPlanView(plan({ next_charge: '2026-10-25', effective_date: '2026-10-19' }), TODAY, true).overdue).toBe(true)
    })

    it('is overdue when the next charge is before today, not on it', () => {
      expect(installmentPlanView(plan({ next_charge: '2026-10-19' }), TODAY, true).overdue).toBe(true)
      expect(installmentPlanView(plan({ next_charge: TODAY }), TODAY, true).overdue).toBe(false)
    })

    it('says how many months are missed', () => {
      expect(installmentPlanView(plan({ next_charge: '2026-09-10', missed: 2 }), TODAY, true).missedText).toBe('2 missed')
      expect(installmentPlanView(plan({ missed: 1 }), TODAY, true).missedText).toBe('1 missed')
    })

    it('offers no button when auto-post is on, and labels it', () => {
      const view = installmentPlanView(plan({ auto_post: 'on', recordable: false }), TODAY, true)
      expect(view.actions).toEqual([])
      expect(view.review).toBe(false)
      expect(view.autoPostLabel).toBe('Auto-posts each morning')
      expect(installmentPlanView(plan({ auto_post: 'on', recordable: false }), TODAY, false).autoPostLabel).toBe(
        'Auto-posts when you open Activity',
      )
    })

    it('offers Review on an unreviewed or held plan the caller can review', () => {
      expect(installmentPlanView(plan({ auto_post: 'unreviewed' }), TODAY, true).review).toBe(true)
      expect(installmentPlanView(plan({ auto_post: 'held' }), TODAY, true).review).toBe(true)
      expect(installmentPlanView(plan({ auto_post: 'unreviewed', can_review: false }), TODAY, true).review).toBe(false)
    })

    it('offers no button when the server says the next charge is not recordable', () => {
      expect(installmentPlanView(plan({ recordable: false }), TODAY, true).actions).toEqual([])
    })

    it('reads "All charges recorded" with no next charge, and offers nothing', () => {
      const view = installmentPlanView(plan({ next_charge: null, auto_post: 'unreviewed', payments_left: 0 }), TODAY, true)
      expect(view.nextText).toBe('All charges recorded')
      expect(view.overdue).toBe(false)
      expect(view.actions).toEqual([])
      expect(view.review).toBe(false)
      expect(view.leftText).toBe('0 of 12 left')
    })
  })

  describe('freshFor', () => {
    it('is fresh for the same day, or with no day (an older API)', () => {
      expect(freshFor(undefined, TODAY)).toBe(true)
      expect(freshFor(TODAY, TODAY)).toBe(true)
    })

    it('is stale for the previous day', () => {
      expect(freshFor('2026-10-19', TODAY)).toBe(false)
    })
  })
})

describe('the due helpers read a /dashboard/due body as they read a snapshot (STU-603)', () => {
  const lists = snap({
    payables: [payable({ name: 'Rent', source_id: 7, occurrence_date: TODAY })],
    installment_auto_post: [],
    auto_post_scheduled: true,
  })
  const due: DashboardDue = {
    today: TODAY,
    payables: lists.payables,
    upcoming_this_month: lists.upcoming_this_month,
    card_charges: lists.card_charges,
    missed: lists.missed,
    card_statements_due: lists.card_statements_due,
    installment_review: lists.installment_review,
    installment_auto_post: lists.installment_auto_post,
    autopay_due: lists.autopay_due,
    auto_post_scheduled: lists.auto_post_scheduled,
    linked_pending: [],
    upcoming_occurrences: { items: [], total: 0, auto_post_scheduled: true },
    subscription_occurrences: { items: [], total: 0, auto_post_scheduled: true },
    unposted: { items: [], total: 0, page: 1, page_size: 200, has_more: false },
  }

  it('gives the same rows from either body', () => {
    expect(dueRecurringRows(due, TODAY)).toEqual(dueRecurringRows(lists, TODAY))
    expect(dueRecurringRows(due, TODAY).map((r) => r.name)).toEqual(['Rent'])
    expect(pendingLinkIds(due)).toEqual(pendingLinkIds(lists))
    expect(dueStatementRows(due)).toEqual(dueStatementRows(lists))
    expect(shouldPostOnOpen(due)).toBe(shouldPostOnOpen(lists))
  })

  it('reads its own day for freshness', () => {
    expect(freshFor(due.today, TODAY)).toBe(true)
    expect(freshFor(due.today, '2026-10-21')).toBe(false)
  })
})

describe('to pay by', () => {
  const entry = (id: number, amount: number, more: Partial<FullBudgetEntry> = {}): BudgetEntry => ({
    view: 'full',
    id,
    name: `Entry ${id}`,
    entry_type: 'expense',
    amount,
    currency: 'PHP',
    cadence: 'monthly',
    next_occurrence: '2026-10-05T00:00:00Z',
    lead_time_days: 0,
    end_mode: 'indefinite',
    is_active: true,
    tags: [],
    created_at: '2026-01-01T00:00:00Z',
    permissions: canPost,
    created_by: 'Owner O.',
    ...more,
  })
  const overdue = (day: string) => ({ due_date: TODAY, original_date: day, occurrence_date: day, overdue: true })
  const php = (amount: number) => [{ currency: 'PHP', amount }]
  const currencies: Record<number, CurrencyCode> = { 1: 'PHP', 2: 'USD' }
  const accountOf = (id: number) => (currencies[id] ? { currency: currencies[id] } : undefined)

  // One of each kind the ticket names, as the server lists them (`payables_by_currency` and `recurring_missed`).
  const due = snap({
    payables: [
      payable({ name: 'Cloud storage', source_id: 2, amount: 549, plan_kind: 'subscription' }),
      // The card owes 2,000 since Oct 15, and 5,000 on Oct 22 of which a planned transfer covers 1,200.
      payable({ name: 'Visa statement', source: 'statement', source_id: 9, amount: 2000, ...overdue('2026-10-15') }),
      payable({ name: 'Pay Visa', source: 'transaction', source_id: 71, amount: 1200, due_date: '2026-10-21' }),
      payable({ name: 'Visa statement', source: 'statement', source_id: 9, amount: 3800, due_date: '2026-10-22' }),
      payable({ name: 'Car loan', source: 'loan', source_id: 12, amount: 4100, ...overdue('2026-10-18') }),
      payable({ name: 'Dentist', source: 'transaction', source_id: 72, amount: 350, due_date: '2026-10-21' }),
      // The one missed date of Internet that a payment is held for.
      payable({ name: 'Internet', source: 'transaction', source_id: 73, amount: 950, ...overdue('2026-08-05') }),
      payable({ name: 'Water, day three', source_id: 3, amount: 1000, due_date: '2026-10-23' }),
      payable({ name: 'Tuition, day four', source_id: 4, amount: 70000, due_date: '2026-10-24' }),
      payable({ name: 'Server', source_id: 5, amount: 25.5, currency: 'USD' }),
      limitedEvent('shared'),
    ],
    missed: [
      missed({ entry_id: 1, name: 'Rent', count: 1, unlinked_count: 1 }),
      missed({ entry_id: 6, name: 'Internet', count: 3, unlinked_count: 2, pending_transaction_ids: [73] }),
      missed({ entry_id: 7, name: 'Domain', count: 1, unlinked_count: 1 }),
      missed({ entry_id: 8, name: 'Not to be seen' }),
      missed({ entry_id: 10, name: 'Payroll', entry_type: 'income', kind: null }),
      missed({ entry_id: 11, name: 'Pay the car loan', is_transfer: true, kind: null }),
      missed({ entry_id: 13, name: 'Phone in 24 parts', kind: 'installment', plan_kind: 'installment' }),
    ],
    upcoming_this_month: [upcoming({ name: 'Payroll', source_id: 10, entry_type: 'income', amount: 45000 })],
    card_charges: [card({ charges: [charge({ name: 'Video', source_id: 14, amount: 777 })], missed: [cardMissed({ entry_id: 14, name: 'Video' })] })],
  })
  const entries = [entry(1, 1500), entry(6, 900), entry(7, 10, { currency: 'USD' }), entry(10, 45000), entry(11, 4100), entry(13, 2500), entry(14, 777)]

  it('adds up what leaves cash by the third day, once each', () => {
    // 1,500 Rent + 549 + 2,000 + 1,200 + 3,800 + 4,100 + 350 + 950 held + 2 x 900 Internet + 1,000 + 100 shared.
    expect(toPayBy(due, entries, accountOf, TODAY, 'PHP')).toEqual({
      by: '2026-10-23',
      totals: [{ currency: 'PHP', amount: 17349 }, { currency: 'USD', amount: 35.5 }],
      withoutAmount: 1,
    })
  })

  it('leads with the main currency, or with the first there is', () => {
    expect(toPayBy(due, entries, accountOf, TODAY, 'USD').totals.map((t) => t.currency)).toEqual(['USD', 'PHP'])
    expect(toPayBy(due, entries, accountOf, TODAY, 'EUR').totals.map((t) => t.currency)).toEqual(['PHP', 'USD'])
  })

  it('is nothing in the main currency for an empty list', () => {
    expect(toPayBy(snap({}), entries, accountOf, TODAY, 'PHP')).toEqual({ by: '2026-10-23', totals: php(0), withoutAmount: 0 })
  })

  it("counts an entry with a last payment once: by its overdue rows, the last payment's own amount among them", () => {
    const rows = [
      payable({ name: 'Course', source_id: 20, amount: 500, ...overdue('2026-08-20') }),
      payable({ name: 'Course', source_id: 20, amount: 480, ...overdue('2026-09-20') }),
    ]
    const missedRow = missed({ entry_id: 20, name: 'Course', capped: true, unlinked_count: 2 })
    const course = [entry(20, 500, { end_mode: 'after_occurrences', max_occurrences: 2, final_amount: 480 })]
    expect(toPayBy(snap({ payables: rows, missed: [missedRow] }), course, accountOf, TODAY, 'PHP').totals).toEqual(php(980))
    // One of the rows is not there: the entry's own amount for each date takes the place of the other.
    expect(toPayBy(snap({ payables: rows.slice(0, 1), missed: [missedRow] }), course, accountOf, TODAY, 'PHP').totals).toEqual(php(1000))
  })

  it('to pay by does not read the missed amount', () => {
    const rent = missed({ entry_id: 22, name: 'Rent', count: 1, unlinked_count: 1, oldest: '2026-10-05', oldest_unlinked: '2026-10-05', to_pay_count: 1 })
    // Known to the caller, and then not.
    for (const list of [[entry(22, 9000)], []]) {
      const without = toPayBy(snap({ missed: [rent] }), list, accountOf, TODAY, 'PHP')
      expect(toPayBy(snap({ missed: [{ ...rent, amount: 1234, currency: 'USD' }] }), list, accountOf, TODAY, 'PHP')).toEqual(without)
      expect([without.totals, without.withoutAmount]).toEqual(list.length > 0 ? [php(9000), 0] : [php(0), 1])
    }
  })

  it('has what each missed date costs where all of them are payables', () => {
    const rows = [
      payable({ name: 'Course', source_id: 20, amount: 480, ...overdue('2026-09-20'), original_date: '2026-09-22' }),
      payable({ name: 'Course', source_id: 20, amount: 500, ...overdue('2026-08-20') }),
    ]
    const missedRow = missed({ entry_id: 20, name: 'Course', capped: true, unlinked_count: 2 })
    const datesOf = (payables: Payable[], m = missedRow) => missedRows(dueRecurringRows(snap({ payables, missed: [m] }), TODAY))[0]?.dates?.map((d) => [d.occurrenceDate, d.effectiveDate, d.amount])
    expect(datesOf(rows)).toEqual([['2026-08-20', '2026-08-20', 500], ['2026-09-20', '2026-09-22', 480]])
    // One is not there, there is one too many, or they aren't those of this row: nothing is known of them.
    expect(datesOf(rows.slice(0, 1))).toBeUndefined()
    expect(datesOf(rows, { ...missedRow, unlinked_count: 1 })).toBeUndefined()
    expect(datesOf(rows, { ...missedRow, oldest: '2026-07-20', oldest_unlinked: '2026-07-20' })).toBeUndefined()
    expect(datesOf([])).toBeUndefined()
  })

  it("leaves today's date of an entry with missed ones where it is", () => {
    const list = snap({ payables: [payable({ name: 'Gym', source_id: 21, amount: 700 })], missed: [missed({ entry_id: 21, name: 'Gym', unlinked_count: 2 })] })
    expect(toPayBy(list, [entry(21, 700)], accountOf, TODAY, 'PHP').totals).toEqual(php(2100))
  })

  // As `limited_event` sends them: `cash_delta` is what leaves the account, in the account's currency.
  describe("someone else's payable", () => {
    const shared = (over: Partial<LimitedEvent>): LimitedEvent => ({ ...limitedEvent('s1'), account: { id: 1, name: 'Joint' }, ...over })
    const totals = (...events: LimitedEvent[]) => toPayBy(snap({ payables: events }), [], accountOf, TODAY, 'PHP').totals

    it("counts a top-up with its fee, as the caller's own does", () => {
      expect(totals(shared({ kind: 'transfer', display_name: 'Top up', face_amount: 1000, cash_delta: -1025 }))).toEqual(php(1025))
      expect(toPayBy(snap({ payables: [payable({ name: 'Top up', source: 'transaction', source_id: 74, amount: 1025 })] }), [], accountOf, TODAY, 'PHP').totals).toEqual(php(1025))
    })

    it.each([
      ['a bill', { kind: 'expense', face_amount: 300, cash_delta: -300 }, 300],
      ['a card statement', { kind: 'card_payment', face_amount: 2900, cash_delta: -2900 }, 2900],
      ['a loan date', { kind: 'loan_payment', face_amount: 4100, cash_delta: -4100 }, 4100],
      ['a bill from no account', { kind: 'expense', face_amount: 80, cash_delta: -80, account: null }, 80],
      ['one from an account that is not shown', { kind: 'expense', face_amount: 120, cash_delta: -2.07, account: { id: null, name: 'Other account' } }, 120],
      ['one from an account that is not there', { kind: 'expense', face_amount: 130, cash_delta: -2.24, account: { id: 3, name: 'Closed' } }, 130],
      ['one that moves no cash', { kind: 'expense', face_amount: 140, cash_delta: 0 }, 140],
    ] as const)('counts %s', (_, over, amount) => {
      expect(totals(shared(over))).toEqual(php(amount))
    })

    it('counts one in another currency in that of the account it leaves', () => {
      const hosting = shared({ kind: 'expense', face_amount: 450, currency: 'PHP', cash_delta: -7.76, account: { id: 2, name: 'Dollars' } })
      expect(totals(hosting)).toEqual([{ currency: 'USD', amount: 7.76 }])
      expect(totals(hosting, shared({ public_id: 's2' }))).toEqual([{ currency: 'PHP', amount: 100 }, { currency: 'USD', amount: 7.76 }])
    })
  })

  // Water, 1,000 a month, as the server lists it for the bill's owner and for an editor of its account.
  describe('missed dates with a payment', () => {
    const water = [entry(40, 1000)]
    const held = payable({ name: 'Water', source: 'transaction', source_id: 90, amount: 1000, ...overdue('2026-10-05') })
    const heldForEditor: LimitedEvent = { ...limitedEvent('w1', true), display_name: 'Water', face_amount: 1000, cash_delta: -1000, account: { id: 1, name: 'Joint' } }
    const waterRow = (over: Partial<RecurringMissed>) =>
      missed({ entry_id: 40, name: 'Water', count: 1, oldest: '2026-10-05', unlinked_count: 1, oldest_unlinked: '2026-10-05', ...over })
    const linked = { unlinked_count: 0, oldest_unlinked: null, pending_transaction_ids: [90] }
    const totalOf = (payables: DashboardSnapshot['payables'], row: RecurringMissed, list: readonly BudgetEntry[] = water) => {
      const { totals, withoutAmount } = toPayBy(snap({ payables, missed: [row] }), list, accountOf, TODAY, 'PHP')
      return { totals, withoutAmount }
    }

    it('a missed date with a held payment counts once for everyone', () => {
      const once = { totals: php(1000), withoutAmount: 0 }
      expect(totalOf([held], waterRow({ ...linked, to_pay_count: 0 }))).toEqual(once)
      // The editor isn't told that the two belong together, only that no date is left.
      expect(totalOf([heldForEditor], waterRow({ view: 'shared_full', to_pay_count: 0 }))).toEqual(once)
      // Held on the owner's private account: theirs alone to see, so the date is still left for the editor.
      expect(totalOf([held], waterRow({ to_pay_count: 0 }))).toEqual(once)
      expect(totalOf([], waterRow({ view: 'shared_full', to_pay_count: 1 }))).toEqual(once)
      // September is missed too, with nothing held for it: one of the two dates is left, and October's payment.
      const both = { totals: php(2000), withoutAmount: 0 }
      const two = { count: 2, oldest: '2026-09-05', unlinked_count: 2, oldest_unlinked: '2026-09-05', to_pay_count: 1 }
      expect(totalOf([held], waterRow(two))).toEqual(both)
      expect(totalOf([heldForEditor], waterRow({ ...two, view: 'shared_full' }))).toEqual(both)
    })

    it('a bill with a last payment and one date held', () => {
      // 1,200 a month and 600 for the last one. August is held, and the server lists the other two as payables: only
      // those know the last payment's amount, so 3,000 is what they and the held one add up to.
      const capped = [entry(40, 1200, { end_mode: 'after_occurrences', max_occurrences: 3 })]
      const dates = [payable({ name: 'Water', source_id: 40, amount: 1200, ...overdue('2026-09-05') }), payable({ name: 'Water', source_id: 40, amount: 600, ...overdue('2026-10-05') })]
      const august = { ...held, amount: 1200, ...overdue('2026-08-05') }
      const augustForEditor = { ...heldForEditor, face_amount: 1200, cash_delta: -1200 }
      const row = { capped: true, count: 3, oldest: '2026-08-05', to_pay_count: 2 }
      const total = { totals: php(3000), withoutAmount: 0 }
      expect(totalOf([...dates, august], waterRow({ ...row, unlinked_count: 2, oldest_unlinked: '2026-09-05', pending_transaction_ids: [90] }), capped)).toEqual(total)
      expect(totalOf([...dates, augustForEditor], waterRow({ ...row, view: 'shared_full', unlinked_count: 3, oldest_unlinked: '2026-08-05' }), capped)).toEqual(total)
    })

    it('no dates left to pay', () => {
      const left = payable({ name: 'Water', source_id: 40, amount: 1000, ...overdue('2026-10-05') })
      const once = { totals: php(1000), withoutAmount: 0 }
      for (const row of [waterRow({ to_pay_count: 0 }), waterRow({ ...linked, to_pay_count: 0 })]) {
        expect(totalOf([left, held], row)).toEqual(once)
        expect(totalOf([left, held], row, [])).toEqual(once)
        expect(totalOf([left, held], row, [entry(40, 1000, { currency: 'USD' })])).toEqual(once)
      }
    })

    it('an older server without the count', () => {
      expect(totalOf([held], waterRow(linked))).toEqual({ totals: php(1000), withoutAmount: 0 })
      expect(totalOf([heldForEditor], waterRow({ view: 'shared_full' }))).toEqual({ totals: php(2000), withoutAmount: 0 })
      expect(totalOf([], waterRow({}), [])).toEqual({ totals: php(0), withoutAmount: 1 })
      // It says nothing of a payable that stays in the list with every date held.
      const left = payable({ name: 'Water', source_id: 40, amount: 1000, ...overdue('2026-10-05') })
      expect(totalOf([left, held], waterRow(linked))).toEqual({ totals: php(2000), withoutAmount: 0 })
    })
  })

  it('adds to the cent', () => {
    const list = snap({ payables: [0.1, 0.2, 1.1].map((amount, i) => payable({ name: `P${i}`, source_id: 30 + i, amount })) })
    expect(toPayBy(list, [], accountOf, TODAY, 'PHP').totals).toEqual(php(1.4))
  })
})

// ─── Home's "Due next" (STU-997) ─────────────────────────────────────────────

/** A card's row in `card_statements_due`. */
const closedCard = (c: Partial<CardStatementDue> & Pick<CardStatementDue, 'account_id' | 'name' | 'clear_through'>): CardStatementDue => ({
  currency: 'PHP',
  close_date: '2026-03-01',
  due_date: '2026-03-20',
  statement_count: 1,
  oldest_due: '2026-03-20',
  overdue: false,
  incomplete: false,
  unposted_installments: 0,
  unposted_postable: 0,
  ...c,
})

const HOME_TODAY = '2026-03-18'

const statementPayable = (cardId: number, name: string, close: string, due: string, amount: number, over: Partial<Payable> = {}): Payable => ({
  ...payable({ name, source_id: cardId, source: 'statement', amount, due_date: due, statement_close: close, ...over }),
  occurrence_date: undefined,
  kind: undefined,
  can_mark_paid: undefined,
})

/** A row of another source than an entry, without the fields that only entries have. */
const plain = <T extends Payable | UpcomingItem>(row: T): T => ({ ...row, occurrence_date: undefined, kind: undefined, can_mark_paid: undefined })

/** The upcoming item that the server sends beside a payable: the same event, in the list of every event. */
const twin = (p: Payable, entry_type: string): UpcomingItem => ({
  name: p.name,
  amount: p.amount,
  due_date: p.due_date,
  entry_type,
  source: p.source,
  source_id: p.source_id,
  currency: p.currency,
  occurrence_date: p.occurrence_date,
  loan_due_date: p.loan_due_date,
  original_date: p.original_date,
  overdue: p.overdue,
  kind: p.kind,
  plan_kind: p.plan_kind,
  can_mark_paid: p.can_mark_paid,
})

/**
 * What the server sends on Mar 18 for one of each kind of row. Written from `payables_by_currency` (only what takes cash
 * out, each currency on its own row, an overdue one listed today with its real day in `original_date`),
 * `currency_upcoming_items` (every event, the payables too, a move in two currencies once in each) and
 * `recurring_missed` (the missed dates of an open-ended entry, which neither of the other lists has, unless its
 * last payment is among them).
 */
function homeSnapshot(): DashboardSnapshot {
  const rent = payable({ name: 'Rent', source_id: 1, amount: 15000, due_date: '2026-03-20', occurrence_date: '2026-03-20' })
  const phone = payable({ name: 'Phone plan', source_id: 2, amount: 999, due_date: HOME_TODAY, original_date: '2026-03-12', occurrence_date: '2026-03-10', overdue: true, account_id: 4, account_name: 'Visa', kind: 'bill' })
  const topUp = payable({ name: 'Wallet top-up', source_id: 3, amount: 500, due_date: '2026-03-21', occurrence_date: '2026-03-21', kind: null, overflow_account_id: 7, overflow_account_name: 'Savings' })
  const loan = (day: string, scheduled: string) =>
    plain(payable({ name: 'Housing loan', source_id: 40, source: 'loan', amount: 9850, due_date: day, loan_due_date: scheduled }))
  const loans = [loan('2026-03-25', '2026-03-25'), loan('2026-04-13', '2026-04-10')]
  const hidden = [1200, 1300].map((amount) => plain(payable({ name: 'Loan payment', source_id: null, source: 'transaction', amount, due_date: '2026-03-24' })))
  const held = plain(payable({ name: 'Water', source_id: 501, source: 'transaction', amount: 640, due_date: HOME_TODAY, original_date: '2026-03-15', overdue: true }))
  const plannedCard = plain(payable({ name: 'Pay Gold card', source_id: 502, source: 'transaction', amount: 2000, due_date: '2026-03-28' }))
  const heldMissed = plain(payable({ name: 'Internet', source_id: 503, source: 'transaction', amount: 1500, due_date: HOME_TODAY, original_date: '2026-03-02', overdue: true }))
  const dollars = payable({ name: 'Cloud storage', source_id: 6, amount: 580, due_date: '2026-03-22', occurrence_date: '2026-03-22', estimated: true, original_amount: 10, original_currency: 'USD', rate: 58, rate_as_of: '2026-03-17' })
  const statements = [
    // Gold: two closed, the first overdue, and a later one. A planned payment into it is on its own row.
    statementPayable(10, 'Gold statement', '2026-02-01', HOME_TODAY, 1000.1, { original_date: '2026-02-20', overdue: true }),
    statementPayable(10, 'Gold statement', '2026-03-01', '2026-03-20', 2000.2),
    statementPayable(10, 'Gold statement', '2026-04-01', '2026-04-17', 300),
    // Not one the reader manages, so it has no row in `card_statements_due`.
    statementPayable(11, 'Family statement', '2026-03-02', '2026-03-21', 700),
    // Above what is recorded: with months not posted, and without.
    statementPayable(12, 'Red statement', '2026-03-01', '2026-03-23', 900),
    statementPayable(13, 'Blue statement', '2026-03-01', '2026-03-23', 800),
    // Above it too, but the two can't be compared.
    statementPayable(14, 'Travel statement', '2026-03-01', '2026-03-23', 5800, { estimated: true, original_amount: 100, original_currency: 'USD', rate: 58 }),
    statementPayable(15, 'Dollar statement', '2026-03-01', '2026-03-23', 850),
    // Only months that aren't posted.
    statementPayable(16, 'Gadget statement', '2026-03-01', '2026-03-23', 450),
  ]
  const out = [rent, phone, topUp, ...loans, dollars, ...statements]
  const move = (currency: CurrencyCode, amount: number) =>
    upcoming({ name: 'To dollar savings', source_id: 20, entry_type: 'transfer', amount, currency, due_date: '2026-03-26', occurrence_date: '2026-03-26' })
  return snap({
    payables: [phone, held, heldMissed, ...statements.slice(0, 1), rent, statements[1], topUp, statements[3], limitedEvent('exp-1'), dollars, ...statements.slice(4), ...hidden, loans[0], plannedCard, loans[1], statements[2]].flatMap((row) =>
      row === undefined ? [] : [row.view === 'limited' ? { ...row, date: '2026-03-19' } : row],
    ),
    upcoming_this_month: [
      ...out.map((row) => twin(row, row.source === 'budget_entry' ? (row.kind === null ? 'transfer' : 'expense') : 'debit')),
      ...[...hidden, plannedCard].map((row) => twin(row, 'transfer')),
      ...[held, heldMissed].map((row) => twin(row, 'debit')),
      { ...limitedEvent('exp-1'), date: '2026-03-19' },
      upcoming({ name: 'Salary', source_id: 21, entry_type: 'income', amount: 42000, due_date: '2026-03-20', occurrence_date: '2026-03-20' }),
      upcoming({ name: 'Rent from tenant', source_id: 22, entry_type: 'income', amount: 8000, due_date: '2026-03-29', occurrence_date: '2026-03-29', can_mark_paid: false }),
      plain(upcoming({ name: 'Refund', source_id: 504, source: 'transaction', entry_type: 'credit', amount: 250, due_date: '2026-03-30' })),
      move('PHP', 5800),
      move('USD', 100),
      plain(upcoming({ name: 'Move to savings', source_id: 505, source: 'transaction', entry_type: 'transfer', amount: 3000, due_date: '2026-03-31' })),
      upcoming({ name: 'Electricity', source_id: 23, entry_type: 'expense', kind: 'bill', amount: 2100, due_date: '2026-04-01', occurrence_date: '2026-04-01', household_occurrence: true }),
      upcoming({ name: 'Hotel', source_id: 24, entry_type: 'expense', kind: 'cash', amount: null, unconverted: true, original_amount: 90, original_currency: 'EUR', currency: 'EUR', due_date: '2026-04-02', occurrence_date: '2026-04-02' }),
      plain(upcoming({ name: 'Euro statement', source_id: 17, source: 'statement', entry_type: 'debit', amount: null, unconverted: true, original_amount: 60, original_currency: 'EUR', currency: 'EUR', due_date: '2026-04-03' })),
      // Hidden, and no cash of the reader's: left out, as ever.
      plain(upcoming({ name: 'Loan payment', source_id: null, source: 'transaction', entry_type: 'transfer', amount: 77, due_date: '2026-04-04' })),
      // Among the card charges, so only there, with no exchange rate too.
      upcoming({ name: 'Gym', source_id: 25, entry_type: 'expense', kind: 'bill', amount: null, unconverted: true, original_amount: 30, original_currency: 'USD', due_date: '2026-04-05', occurrence_date: '2026-04-05' }),
      { ...limitedEvent('in-1'), kind: 'income', display_name: 'Income', cash_delta: 100, date: '2026-04-06' },
      { ...limitedEvent('home-1'), kind: 'household', display_name: 'Household bill', cash_delta: 0, date: '2026-04-07' },
      { ...limitedEvent('exp-2'), cash_delta: 0, kind: 'transfer', date: '2026-04-08' },
    ],
    missed: [
      missed({ entry_id: 30, name: 'Internet', count: 3, oldest: '2026-03-02', oldest_effective: '2026-03-02', unlinked_count: 2, oldest_unlinked: '2026-03-09', pending_transaction_ids: [503] }),
      // Each of its missed dates has a payment waiting.
      missed({ entry_id: 31, name: 'Water', count: 1, oldest: '2026-03-15', unlinked_count: 0, oldest_unlinked: null, pending_transaction_ids: [501] }),
    ],
    card_charges: [card({ account_id: 4, charges: [charge({ name: 'Gym', source_id: 25, date: '2026-04-05', occurrence_date: '2026-04-05', amount: 1800, plan_kind: null, kind: 'bill' })] })],
    card_statements_due: [
      closedCard({ account_id: 10, name: 'Gold', clear_through: 3000.3, statement_count: 2, incomplete: true, due_marker: 'gold-1' }),
      closedCard({ account_id: 12, name: 'Red', clear_through: 500, unposted_installments: 2 }),
      closedCard({ account_id: 13, name: 'Blue', clear_through: 500 }),
      closedCard({ account_id: 14, name: 'Travel', clear_through: 5500 }),
      closedCard({ account_id: 15, name: 'Dollar', clear_through: 14, currency: 'USD' }),
      closedCard({ account_id: 16, name: 'Gadget', clear_through: 0, statement_count: 0, unposted_installments: 1 }),
      // All of it is covered by a payment into the card, so it is no payable.
      closedCard({ account_id: 18, name: 'Covered', clear_through: 400 }),
    ],
  })
}

/** A row in one line: day, name, amount, then what it notes and what can be pressed. */
function homeLine(row: HomeDueRow): string {
  if (row.kind === 'missed') return [row.day, row.name, row.missed.text, ...row.missed.actions.slice(0, 1).map((action) => RECURRING_ACTION_LABELS[action])].join(' | ')
  const sign = row.flow === 'in' ? '+' : row.flow === 'out' ? '-' : ''
  const shown = row.amount === null ? 'no rate' : `${sign}${row.amount} ${row.currency}`
  if (row.kind === 'limited') return [row.day, row.name, shown, 'shared', ...(row.household ? ['household'] : [])].join(' | ')
  const s = row.statement
  const notes = [
    row.movedFrom === null ? '' : `moved from ${row.movedFrom}`,
    row.overflowName === null ? '' : `overflow ${row.overflowName}`,
    row.household ? 'household' : '',
    row.transfer ? 'transfer' : '',
    row.status ?? '',
    s !== null && s.earlier > 0 ? `${s.earlier} earlier` : '',
    s !== null && s.unposted > 0 ? `${s.unposted} unposted` : '',
    s?.unrecorded === true ? 'unrecorded' : '',
    s?.incomplete === true ? 'may be low' : '',
  ].filter((note) => note !== '')
  const buttons = [...row.actions.slice(0, 1).map((action) => RECURRING_ACTION_LABELS[action]), ...(s?.pay === true ? ['Pay'] : [])]
  return [row.day, row.name, shown, ...notes, ...buttons].join(' | ')
}

describe('due next', () => {
  it('due next', () => {
    const { rows, subscriptions } = homeDueRows(homeSnapshot(), HOME_TODAY)
    expect(rows.map(homeLine)).toEqual([
      '2026-02-20 | Gold statement | -3000.3 PHP | 1 earlier | may be low | Pay',
      '2026-03-02 | Internet | -1500 PHP | pending',
      '2026-03-09 | Internet | 2 missed since Mar 9th, 2026 | Mark paid',
      '2026-03-12 | Phone plan | -999 PHP | moved from 2026-03-10 | Charged',
      '2026-03-15 | Water | -640 PHP | pending',
      '2026-03-19 | Expense | -100 PHP | shared',
      '2026-03-20 | Rent | -15000 PHP | Mark paid',
      '2026-03-20 | Salary | +42000 PHP | Mark received',
      '2026-03-21 | Wallet top-up | -500 PHP | overflow Savings | transfer | Mark paid',
      '2026-03-21 | Family statement | -700 PHP',
      '2026-03-22 | Cloud storage | -580 PHP | Mark paid',
      '2026-03-23 | Red statement | -900 PHP | 2 unposted | Pay',
      '2026-03-23 | Blue statement | -800 PHP | unrecorded | Pay',
      '2026-03-23 | Travel statement | -5800 PHP | Pay',
      '2026-03-23 | Dollar statement | -850 PHP | Pay',
      '2026-03-23 | Gadget statement | -450 PHP | 1 unposted',
      '2026-03-24 | Loan payment | -1200 PHP | transfer | planned',
      '2026-03-24 | Loan payment | -1300 PHP | transfer | planned',
      '2026-03-25 | Housing loan | -9850 PHP',
      '2026-03-26 | To dollar savings | 5800 PHP | transfer | Mark paid',
      '2026-03-28 | Pay Gold card | -2000 PHP | transfer | planned',
      '2026-03-29 | Rent from tenant | +8000 PHP',
      '2026-03-30 | Refund | +250 PHP | planned',
      '2026-03-31 | Move to savings | 3000 PHP | transfer | planned',
      '2026-04-01 | Electricity | 2100 PHP | household',
      '2026-04-02 | Hotel | no rate | Mark paid',
      '2026-04-03 | Euro statement | no rate',
      '2026-04-06 | Income | +100 PHP | shared',
      '2026-04-07 | Household bill | 100 PHP | shared | household',
      '2026-04-13 | Housing loan | -9850 PHP | moved from 2026-04-10',
      '2026-04-17 | Gold statement | -300 PHP',
    ])
    expect(subscriptions).toBe(false)
  })

  it('due next: a row carries what its details, its account and its payment need', () => {
    const { rows } = homeDueRows(homeSnapshot(), HOME_TODAY)
    const named = (name: string) => rows.find((row): row is HomeDueEntry => row.kind !== 'missed' && row.kind !== 'limited' && row.name === name)
    expect(named('Rent')).toMatchObject({ kind: 'budget_entry', id: 1, occurrenceDate: '2026-03-20', accountId: 1, accountName: 'Checking', overdue: false })
    expect(named('Phone plan')).toMatchObject({ occurrenceDate: '2026-03-10', accountName: 'Visa', overdue: true, recurringKind: 'bill' })
    expect(named('Cloud storage')?.estimate).toEqual({ estimated: true, original_amount: 10, original_currency: 'USD', rate: 58, rate_as_of: '2026-03-17' })
    expect(named('Hotel')).toMatchObject({ amount: null, estimate: { unconverted: true, original_amount: 90, original_currency: 'EUR' } })
    expect(named('Gold statement')).toMatchObject({ kind: 'statement', id: 10, key: 'statement:10', overdue: true, occurrenceDate: null })
    expect(named('Salary')).toMatchObject({ accountName: null, accountId: null })
  })

  it('due next: the statements of a card add up to the centavo, with one rate or none', () => {
    const dollars = (amount: number, original: number, close: string, rate = 58): Payable =>
      statementPayable(10, 'Gold statement', close, '2026-03-20', amount, { estimated: true, original_amount: original, original_currency: 'USD', rate })
    const joined = (rows: Payable[]) =>
      homeDueRows(snap({ payables: rows, card_statements_due: [closedCard({ account_id: 10, name: 'Gold', clear_through: 1, statement_count: 2 })] }), HOME_TODAY).rows
    expect(joined([dollars(5.8, 0.1, '2026-02-01'), dollars(11.6, 0.2, '2026-03-01')])).toMatchObject([
      { amount: 17.4, estimate: { estimated: true, original_amount: 0.3, original_currency: 'USD', rate: 58 } },
    ])
    expect(joined([dollars(5.8, 0.1, '2026-02-01'), dollars(11.8, 0.2, '2026-03-01', 59)])).toMatchObject([{ amount: 17.6, estimate: { estimated: true } }])
    const cents = [0.1, 0.2, 4.35].map((amount, i) => statementPayable(10, 'Gold statement', `2026-0${i + 1}-01`, '2026-03-20', amount))
    expect(joined(cents)).toMatchObject([{ amount: 4.65 }])
    const [pesos, euros] = joined([statementPayable(10, 'Gold statement', '2026-02-01', '2026-03-20', 100), statementPayable(10, 'Gold statement', '2026-03-01', '2026-03-20', 7, { currency: 'EUR' })])
    expect([pesos, euros], 'two currencies are not added up, and none is lost').toMatchObject([{ amount: 100, currency: 'PHP' }, { amount: 7, currency: 'EUR' }])
    const [mixed] = joined([dollars(5.8, 0.1, '2026-02-01'), dollars(11.8, 0.2, '2026-03-01', 59)])
    expect(mixed?.kind === 'statement' ? mixed.estimate : null, 'two rates are not one').toEqual({ estimated: true })
  })

  it('due next: missed dates stand for the rows of that entry from the oldest on, and for no others', () => {
    const late = (name: string, id: number, day: string, original = day) =>
      payable({ name, source_id: id, due_date: HOME_TODAY, original_date: original, occurrence_date: day, overdue: true })
    const names = (parts: Parameters<typeof snap>[0]) => homeDueRows(snap(parts), HOME_TODAY).rows.map((row) => `${row.day} ${row.kind}`)
    const plan = missed({ entry_id: 5, name: 'Course', capped: true, count: 2, oldest: '2026-03-03', oldest_effective: '2026-03-05', oldest_unlinked: '2026-03-03' })
    const today = payable({ name: 'Course', source_id: 5, due_date: HOME_TODAY, occurrence_date: HOME_TODAY })
    expect(names({ payables: [late('Course', 5, '2026-03-03', '2026-03-05'), late('Course', 5, '2026-03-10'), today], missed: [plan] })).toEqual(['2026-03-05 missed', '2026-03-18 budget_entry'])
    expect(names({ payables: [late('Course', 5, '2026-02-03')], missed: [plan] }), 'an earlier one is not among them').toEqual(['2026-02-03 budget_entry', '2026-03-05 missed'])
    expect(names({ payables: [late('Course', 5, '2026-03-10')], missed: [{ ...plan, unlinked_count: 0, oldest_unlinked: null }] }), 'no missed row, nothing replaced').toEqual(['2026-03-10 budget_entry'])
  })
})

describe('nothing listed twice', () => {
  it('nothing listed twice', () => {
    const snapshot = homeSnapshot()
    const { rows } = homeDueRows(snapshot, HOME_TODAY)
    const keys = rows.map((row) => row.key)
    expect(new Set(keys).size).toBe(keys.length)

    // Every amount in centavos, so that nothing hides in a rounding.
    const cents = (value: number) => Math.round(value * 100)
    const due = snapshot.payables.reduce((sum, row) => sum + cents(row.view === 'limited' ? row.face_amount : row.amount), 0)
    const own = rows.filter((row) => row.kind !== 'missed' && row.flow === 'out' && row.amount !== null)
    expect(own.reduce((sum, row) => sum + (row.kind === 'missed' ? 0 : cents(row.amount ?? 0)), 0)).toBe(due)
    // By hand: the 21 payables come to 56,319.30.
    expect(due).toBe(5631930)
  })

  it('nothing listed twice: with subscriptions and missed dates the rest still adds up', () => {
    const base = homeSnapshot()
    const late = (day: string, amount: number) => payable({ name: 'Internet', source_id: 30, amount, due_date: HOME_TODAY, original_date: day, occurrence_date: day, overdue: true })
    const snapshot: DashboardSnapshot = {
      ...base,
      payables: [...base.payables, late('2026-03-09', 1500), late('2026-03-16', 1500), payable({ name: 'Music', source_id: 60, amount: 149, due_date: '2026-03-27', occurrence_date: '2026-03-27', kind: 'subscription' })],
    }
    const { rows } = homeDueRows(snapshot, HOME_TODAY)
    const total = rows.reduce((sum, row) => sum + (row.kind === 'missed' || row.flow !== 'out' ? 0 : Math.round((row.amount ?? 0) * 100)), 0)
    expect(total, 'less 3,000.00 that the missed row replaces, and the 149.00 subscription').toBe(5631930)
  })

  it('nothing listed twice: the row in both lists is the payable', () => {
    const own = payable({ name: 'Rent', source_id: 1, amount: 15000, account_name: 'Checking' })
    const { rows } = homeDueRows(snap({ payables: [own], upcoming_this_month: [{ ...twin(own, 'income'), amount: 1, name: 'Other' }] }), TODAY)
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ name: 'Rent', amount: 15000, accountName: 'Checking' })
  })
})

describe('subscriptions stay out', () => {
  it('subscriptions stay out', () => {
    const held = plain(payable({ name: 'Held music payment', source_id: 701, source: 'transaction' }))
    const snapshot = snap({
      payables: [
        payable({ name: 'By kind, from a bank account', source_id: 1, kind: 'subscription' }),
        payable({ name: 'By plan', source_id: 2, plan_kind: 'subscription' }),
        limitedEvent('exp-1'),
        held,
      ],
      upcoming_this_month: [
        upcoming({ name: 'Unconverted, by kind', source_id: 3, entry_type: 'expense', kind: 'subscription', amount: null, unconverted: true }),
        upcoming({ name: 'Household, by plan', source_id: 4, entry_type: 'expense', kind: 'bill', plan_kind: 'subscription', household_occurrence: true }),
      ],
      missed: [
        missed({ entry_id: 5, name: 'Missed, by kind', kind: 'subscription' }),
        missed({ entry_id: 6, name: 'Missed, by plan', plan_kind: 'subscription' }),
        missed({ entry_id: 7, name: 'Laptop, 12 months', plan_kind: 'installment' }),
      ],
    })
    const due = homeDueRows(snapshot, TODAY)
    expect(due.rows.map((row) => row.name).sort()).toEqual(['Expense', 'Held music payment'])
    expect(due.subscriptions).toBe(true)
  })

  it('subscriptions stay out: any one of the three lists tells that there was one', () => {
    const one = [
      snap({ payables: [payable({ name: 'Music', source_id: 1, kind: 'subscription' })] }),
      snap({ upcoming_this_month: [upcoming({ name: 'Music', source_id: 1, entry_type: 'expense', plan_kind: 'subscription' })] }),
      snap({ missed: [missed({ entry_id: 1, name: 'Music', kind: 'subscription' })] }),
    ]
    for (const snapshot of one) expect(homeDueRows(snapshot, TODAY)).toEqual({ rows: [], subscriptions: true })
    expect(homeDueRows(snap({ missed: [missed({ entry_id: 7, name: 'Laptop', plan_kind: 'installment' })] }), TODAY)).toEqual({ rows: [], subscriptions: false })
  })

  it('subscriptions stay out: missed installments replace no row', () => {
    const month = payable({ name: 'Laptop', source_id: 7, due_date: TODAY, original_date: '2026-10-05', occurrence_date: '2026-10-05', overdue: true, plan_kind: 'installment', kind: 'installment' })
    const { rows } = homeDueRows(snap({ payables: [month], missed: [missed({ entry_id: 7, name: 'Laptop', plan_kind: 'installment', oldest: '2026-09-05', oldest_unlinked: '2026-09-05' })] }), TODAY)
    expect(rows.map((row) => row.kind)).toEqual(['budget_entry'])
  })
})
