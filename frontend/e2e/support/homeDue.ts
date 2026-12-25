// What Home's "Due next" is drawn from (STU-997): the household's snapshot with one of each kind of row, as
// `payables_by_currency`, `currency_upcoming_items` and `recurring_missed` in the backend send them. Every figure is made up.
import type { Page } from '@playwright/test'
import type { CardStatementDue, CurrencyCode, DashboardDue, DashboardSnapshot, FullBudgetEntry, LimitedEvent, Payable, RecurringMissed, UpcomingItem } from '@tally-trace/shared'
import { household, housingLoan, withLoan } from './fixtures/household'
import type { HouseholdData } from './fixtures/household'
import { queryRoute } from './mockApi'
import type { ApiRoute } from './mockApi'
import { entryOf, payServer } from './payments'
import type { PayServer } from './payments'

const TODAY = household.today

export const payableOf = (name: string, id: number | null, day: string, amount: number, over: Partial<Payable> = {}): Payable => ({
  name,
  source: 'budget_entry',
  source_id: id,
  due_date: day < TODAY ? TODAY : day,
  original_date: day,
  occurrence_date: day,
  overdue: day < TODAY,
  amount,
  currency: 'PHP',
  account_id: 11,
  account_name: 'BPI Payroll',
  overflow_account_id: null,
  overflow_account_name: null,
  kind: 'cash',
  settlement: 'manual',
  can_mark_paid: true,
  ...over,
})
/** The fields that only a repeating entry's row has. */
const NO_ENTRY = { occurrence_date: undefined, kind: undefined, settlement: undefined, can_mark_paid: undefined }
/** A held or planned payment. */
export const heldPayable = (name: string, id: number | null, day: string, amount: number, over: Partial<Payable> = {}): Payable =>
  payableOf(name, id, day, amount, { source: 'transaction', ...NO_ENTRY, ...over })
export const statementOf = (cardId: number, name: string, close: string, day: string, amount: number, over: Partial<Payable> = {}): Payable =>
  payableOf(name, cardId, day, amount, { source: 'statement', statement_close: close, ...NO_ENTRY, ...over })
export const upcomingOf = (name: string, id: number, day: string, amount: number, type: string, over: Partial<UpcomingItem> = {}): UpcomingItem => ({
  name,
  source: 'budget_entry',
  source_id: id,
  due_date: day,
  occurrence_date: day,
  overdue: false,
  amount,
  currency: 'PHP',
  entry_type: type,
  kind: null,
  can_mark_paid: true,
  ...over,
})
export const limitedOf = (id: string, name: string, day: string, amount: number, over: Partial<LimitedEvent> = {}): LimitedEvent => ({
  view: 'limited',
  public_id: id,
  date: day,
  original_date: null,
  overdue: false,
  display_name: name,
  face_amount: amount,
  cash_delta: -amount,
  currency: 'PHP',
  account: { id: null, name: 'BDO Joint household' },
  kind: 'expense',
  ...over,
})
export const missedOf = (entry: FullBudgetEntry, oldest: string, count: number, over: Partial<RecurringMissed> = {}): RecurringMissed => ({
  view: 'full',
  entry_id: entry.id,
  name: entry.name,
  entry_type: entry.entry_type,
  kind: entry.kind ?? null,
  plan_kind: null,
  is_transfer: false,
  capped: false,
  account_name: 'BPI Payroll',
  count,
  oldest,
  oldest_effective: oldest,
  unlinked_count: count,
  oldest_unlinked: oldest,
  to_pay_count: count,
  pending_transaction_ids: [],
  can_mark_paid: true,
  auto_post: null,
  block_reason: null,
  can_review: false,
  ...over,
})
export const cardDueOf = (id: number, name: string, over: Partial<CardStatementDue> = {}): CardStatementDue => ({
  account_id: id,
  name,
  currency: 'PHP',
  close_date: '2026-02-20',
  due_date: '2026-03-09',
  clear_through: 4200,
  statement_count: 1,
  oldest_due: '2026-03-09',
  overdue: true,
  incomplete: false,
  unposted_installments: 0,
  unposted_postable: 0,
  due_marker: 'card-1',
  ...over,
})

/** The parts of the snapshot that Due next is made of. */
export type DueParts = Partial<Pick<DashboardSnapshot, 'payables' | 'upcoming_this_month' | 'missed' | 'card_statements_due' | 'card_charges' | 'autopay_due'>>
const NOTHING = { payables: [], upcoming_this_month: [], missed: [], card_statements_due: [], card_charges: [], autopay_due: [] } satisfies DueParts

/** The household, with a snapshot whose due rows are these alone. */
export const dueOnHome = (parts: DueParts, base: HouseholdData = household): HouseholdData => ({ ...base, snapshot: { ...base.snapshot, ...NOTHING, ...parts } })

const entries = {
  water: entryOf('Maynilad water', 720, '2026-03-02', { cadence: 'weekly', category_id: 24, tags: [household.tags[0]] }),
  power: entryOf('Meralco', 4600, '2026-03-10', { category_id: 24, tags: [household.tags[0]], description: 'Read on the 8th' }),
  rent: entryOf('Rent', 22000, '2026-03-13', { category_id: 26, settlement: 'autopay' }),
  pay: entryOf('Payroll', 41250, '2026-03-15', { entry_type: 'income', kind: null, settlement: null, category_id: 21 }),
  wallet: entryOf('GCash top-up', 1500, '2026-03-18', { transfer_to_account_id: 13, kind: null, category_id: 29 }),
  cloud: entryOf('Cloud backup', 80, '2026-03-20', { currency: 'USD', category_id: 27 }),
}
export const HOME_ENTRIES = entries

/** One of each kind, 13 in all, in the order that the page lists them. */
export const HOME_ROWS = [
  'Maynilad water', 'HSBC Red Mastercard statement', 'Meralco', 'PLDT Fibr', 'Rent', 'Payroll', 'Pag-IBIG housing loan', 'GCash top-up', 'Expense', 'Cloud backup', 'Loan payment', 'Household bill', 'HSBC Red Mastercard statement',
] as const
const later = statementOf(15, 'HSBC Red Mastercard statement', '2026-03-20', '2026-04-10', 3184.5)
export const homeParts: Required<DueParts> = {
  ...NOTHING,
  payables: [
    statementOf(15, 'HSBC Red Mastercard statement', '2026-01-20', '2026-03-09', 1200.1),
    statementOf(15, 'HSBC Red Mastercard statement', '2026-02-20', '2026-03-13', 3000.2),
    payableOf('Meralco', entries.power.id, '2026-03-11', 4600, { occurrence_date: '2026-03-10' }),
    heldPayable('PLDT Fibr', 9501, TODAY, 1899),
    payableOf('Rent', entries.rent.id, '2026-03-13', 22000, { settlement: 'autopay' }),
    payableOf('Pag-IBIG housing loan', housingLoan.id, '2026-03-17', 9850, { source: 'loan', loan_due_date: '2026-03-17', ...NO_ENTRY, settlement: 'manual' }),
    payableOf('GCash top-up', entries.wallet.id, '2026-03-18', 1500, { kind: null, overflow_account_id: 12, overflow_account_name: 'Metrobank Savings' }),
    limitedOf('shared-1', 'Expense', '2026-03-19', 2400),
    payableOf('Cloud backup', entries.cloud.id, '2026-03-20', 4640, { estimated: true, original_amount: 80, original_currency: 'USD', rate: 58, rate_as_of: '2026-03-11' }),
    heldPayable('Loan payment', null, '2026-03-25', 3300),
    later,
  ],
  upcoming_this_month: [
    upcomingOf('Payroll', entries.pay.id, '2026-03-15', 41250, 'income'),
    limitedOf('home-1', 'Household bill', '2026-03-29', 5200, { cash_delta: 0, kind: 'household' }),
  ],
  missed: [missedOf(entries.water, '2026-03-02', 2)],
  card_statements_due: [cardDueOf(15, 'HSBC Red Mastercard', { statement_count: 2, clear_through: 4200.3, incomplete: true })],
}
export const homeDue: HouseholdData = { ...dueOnHome(homeParts, withLoan(household)), entries: [...Object.values(entries), ...household.entries] }

/** The snapshot's read, answered for each tag by `parts`. */
export const snapshotRoute = (parts: (tag: string | null) => DueParts, base: HouseholdData = homeDue): ApiRoute =>
  queryRoute<DashboardSnapshot>('GET', '/dashboard/snapshot', (query) => dueOnHome(parts(query.get('tag')), base).snapshot)

/**
 * The same rows as `due` lists on Plans, as the snapshot has them: money in and a move only among what is coming up, and
 * a bill in dollars in its account's pesos.
 */
export function partsOf(due: DashboardDue): Required<DueParts> {
  const payables: DashboardDue['payables'] = due.payables.map((row) => (row.view !== 'limited' && row.source === 'statement' ? { ...row, statement_close: '2026-02-20', name: `${row.name} statement` } : row))
  const upcoming: UpcomingItem[] = []
  for (const row of [...due.upcoming_occurrences.items, ...due.subscription_occurrences.items]) {
    const day = row.effective_date ?? row.occurrence_date
    const same = { occurrence_date: row.occurrence_date, currency: row.currency as CurrencyCode, can_mark_paid: row.can_mark_paid, ...(row.due_marker ? { due_marker: row.due_marker } : {}) }
    if (row.entry_type === 'income' || row.is_transfer) upcoming.push(upcomingOf(row.name, row.entry_id, day, row.amount, row.is_transfer ? 'transfer' : 'income', same))
    const inPesos = row.currency === 'PHP' ? {} : { currency: 'PHP' as const, estimated: true as const, original_amount: row.amount, original_currency: row.currency as CurrencyCode, rate: 58, rate_as_of: '2026-03-11' }
    if (row.entry_type !== 'income') payables.push(payableOf(row.name, row.entry_id, day, row.currency === 'PHP' ? row.amount : row.amount * 58, { ...same, ...inPesos, kind: row.kind, plan_kind: row.plan_kind ?? null, account_name: row.account_name ?? '' }))
  }
  for (const t of due.unposted.items) if (t.view !== 'limited') payables.push(heldPayable(t.description ?? '', t.id, t.transaction_date.slice(0, 10), t.amount, t.due_marker ? { due_marker: t.due_marker } : {}))
  return { ...NOTHING, payables, upcoming_this_month: upcoming, missed: due.missed, card_statements_due: due.card_statements_due }
}

export interface HomeServer extends PayServer {
  /** How often the snapshot was read. */
  snapshotReads: () => number
}

/** `payServer`, whose books Home's snapshot lists too, as they are at each read. */
export async function homeServer(page: Page, books: Parameters<typeof payServer>[1]): Promise<HomeServer> {
  const server = await payServer(page, books)
  let reads = 0
  await page.route(
    (url) => url.pathname === '/api/v1/dashboard/snapshot',
    (route) => {
      reads += 1
      return route.fulfill({ status: 200, json: dueOnHome(partsOf(server.due())).snapshot })
    },
  )
  return Object.assign(server, { snapshotReads: () => reads })
}
