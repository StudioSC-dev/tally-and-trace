/**
 * The shared household fixture for the web redesign specs (STU-675 onwards).
 *
 * Dense, made-up data for one Manila household: Mara Santos, who also edits a joint account
 * her partner Jun owns. Every figure, name and place here is invented. The data started in
 * the design audit's scratch spec and is the one source later specs draw from: when a spec
 * needs a state this file lacks, extend this file rather than copying data into the spec.
 *
 * Four variants:
 * - `household`: the busy month. Shared-account rows, recurring entries (two of them paused), an overdue payable,
 *   a card with a closed statement, 18 upcoming occurrences and quick balances.
 * - `calmHousehold`: the same household with nothing overdue, negative, failed or over a budget limit.
 * - `emptyHousehold`: the accounts only, with no transactions or recurring entries.
 * - `allUpcomingHousehold`: the busy month with all 18 occurrences on the Due card's Upcoming tab, so that
 *   tab's count badge reads 18 (in `household` it reads 16, with 2 more under Subscriptions).
 *
 * `householdRoutes(data)` answers every call the dashboard, Transactions and Allocations make
 * on load; `mockHousehold(page, data)` signs in, freezes the clock on `HOUSEHOLD_TODAY` and
 * installs those routes.
 *
 * `wishlistRoutes(data)` answers the Allocations Wishlist tab's calls with an empty wishlist.
 *
 * `with*` helpers derive a variant for one state (a main account, one account's balance, zero-amount rows,
 * a zero forecast event, dollars, five currencies, a long account history, long Due card lists, a funding shortfall); `cardStatements` answers the card's
 * statements; the create factories (`createdAccount`, `createAccountRoute`,
 * `householdCreateRoutes`) answer the dialogs' saves. `withUnpostedRide` leaves one row not posted yet,
 * `withLoan` adds a housing loan (its schedule answered by `loanScheduleRoute`), and `withOnboarding` makes Mara
 * a first-run user, so the onboarding tour starts. `withDueRows` builds a Due card from STU-811's named rows (`DUE_PARTS`),
 * each record behind a row it can open; `dueRowRoutes` answers what those rows open.
 */
import type { Page } from '@playwright/test'
import type {
  Account,
  AccountInput,
  AccountPermissions,
  AccountShare,
  AccountShares,
  AccountShortfall,
  Allocation,
  BudgetPeriod,
  BudgetEntry,
  BudgetEntryInput,
  CardCredit,
  CardCharges,
  CardCreditDetail,
  CardStatementDue,
  CardStatements,
  CashflowTimeline,
  CashflowShortfall,
  CashflowTimelineEvent,
  Category,
  DashboardDue,
  DashboardComparison,
  DashboardSnapshot,
  DescriptionSuggestion,
  EntryOccurrences,
  ForcedDateResult,
  FullBudgetEntry,
  FullCharge,
  ForecastPeriod,
  FullTransaction,
  HouseholdDashboard,
  HouseholdMonthly,
  HouseholdShares,
  HouseholdTransactions,
  HouseholdUpcoming,
  HouseholdView,
  InstallmentPlan,
  InstallmentPlans,
  InstallmentAutoPostRow,
  InstallmentReview,
  InstallmentReviewResult,
  InstallmentReviewRow,
  LimitedBudgetEntry,
  LimitedCharge,
  LimitedEvent,
  LimitedTransaction,
  LoanSchedule,
  MinimumDuePreset,
  PaginatedResponse,
  Payable,
  PayableOrEvent,
  PostDueInstallmentsResult,
  RecurrenceFrequency,
  QuickBalances,
  ReceivedHouseholdShare,
  ReceivedShare,
  RecordPermissions,
  RecurringMissed,
  RepeatingCreated,
  ScheduledList,
  SharedFullTransaction,
  Tag,
  Transaction,
  TransactionInput,
  TransactionSummary,
  UpcomingItem,
  UpcomingOccurrence,
  UpcomingOccurrences,
  User,
  UserMatch,
  WishlistItem,
  WishlistOutlook,
  WishlistPlan,
} from '@tally-trace/shared'
import { timelineRoute } from '../forecast'
import { apiRoute, errorRoute, mockApi, queryRoute, sequenceRoute } from '../mockApi'
import type { ApiMock, ApiRoute } from '../mockApi'
import { signedIn } from '../signedIn'

/** The Manila day every variant is computed for. */
export const HOUSEHOLD_TODAY = '2026-03-12'
/** 10:00 in Manila on `HOUSEHOLD_TODAY`: the frozen browser clock. */
export const HOUSEHOLD_NOW = new Date(`${HOUSEHOLD_TODAY}T10:00:00+08:00`)

/** Everything one variant holds, plus the API answers derived from it. */
export interface HouseholdData {
  today: string
  user: User
  accounts: Account[]
  categories: Category[]
  tags: Tag[]
  transactions: Transaction[]
  allocations: Allocation[]
  entries: BudgetEntry[]
  /** `DashboardSnapshot.upcoming_this_month`. */
  upcoming: UpcomingItem[]
  payables: Payable[]
  cardStatements: CardStatementDue[]
  /** Every unrecorded occurrence in the 30 days after `today`, subscriptions included. */
  occurrences: UpcomingOccurrence[]
  quickBalances: QuickBalances
  snapshot: DashboardSnapshot
  due: DashboardDue
  /** `GET /budget-entries/installment-plans`: none in the built variants. */
  installmentPlans: InstallmentPlan[]
  timeline: CashflowTimeline
  summary: TransactionSummary
}

export const householdUser: User = {
  id: 1,
  email: 'mara@example.com',
  first_name: 'Mara',
  last_name: 'Santos',
  default_currency: 'PHP',
  is_active: true,
  is_verified: true,
  onboarding_completed: true,
  created_at: '2025-06-01T00:00:00',
}

export const ownerPerms: AccountPermissions = {
  can_edit_settings: true,
  can_manage_shares: true,
  can_add_transactions: true,
  can_delete: true,
  can_view_details: true,
}
export const editorPerms: AccountPermissions = {
  can_edit_settings: false,
  can_manage_shares: false,
  can_add_transactions: true,
  can_delete: false,
  can_view_details: true,
}
const recPerms: RecordPermissions = { can_edit: true, can_delete: true, can_post: true, can_revert: true, can_tag: true }

/** An account in the household's shape: Mara's, active, untagged and in pesos unless `a` says otherwise. */
export const acct = (a: Partial<Account> & Pick<Account, 'id' | 'name' | 'account_type' | 'balance'>): Account => ({
  currency: 'PHP',
  is_active: true,
  tags: [],
  my_role: 'owner',
  is_shared: false,
  owner_id: 1,
  owner_name: 'Mara S.',
  permissions: ownerPerms,
  created_at: '2025-06-01T00:00:00',
  ...a,
})

const payroll = acct({ id: 11, name: 'BPI Payroll', account_type: 'checking', balance: 84250.4 })
const savings = acct({ id: 12, name: 'Metrobank Savings', account_type: 'savings', balance: 212600 })
const gcash = acct({ id: 13, name: 'GCash', account_type: 'e_wallet', balance: 3415.75, is_spending_wallet: true })
const cash = acct({ id: 14, name: 'Cash on hand', account_type: 'cash', balance: 1860, is_spending_wallet: true })
const card = acct({
  id: 15,
  name: 'HSBC Red Mastercard',
  account_type: 'credit',
  balance: -18742.3,
  credit_limit: 120000,
  billing_cycle_start: 20,
  days_until_due_date: 21,
  payment_account_id: 11,
})
/** Jun's account, shared with Mara as an editor: the household's shared-account rows land here. */
const joint = acct({
  id: 16,
  name: 'BDO Joint household',
  account_type: 'checking',
  balance: 46380.5,
  my_role: 'editor',
  is_shared: null,
  owner_id: 2,
  owner_name: 'Jun R.',
  permissions: editorPerms,
})

/** The ids of the accounts a variant shares with someone else, for the data-contract checks. */
export const SHARED_ACCOUNT_IDS: readonly number[] = [joint.id]

const cat = (id: number, name: string, kind: Category['kind']): Category => ({
  id,
  name,
  is_expense: kind === 'expense',
  kind,
  is_active: true,
  created_at: '2025-06-01T00:00:00',
})
const categories: Category[] = [
  cat(21, 'Salary', 'income'),
  cat(22, 'Groceries', 'expense'),
  cat(23, 'Dining out', 'expense'),
  cat(24, 'Utilities', 'expense'),
  cat(25, 'Transport', 'expense'),
  cat(26, 'Rent', 'expense'),
  cat(27, 'Subscriptions', 'expense'),
  cat(28, 'Health', 'expense'),
  cat(29, 'Savings transfer', 'transfer'),
  cat(30, 'Freelance', 'income'),
  cat(31, 'Household help', 'expense'),
]

/** The tag fields STU-903 added, for a long-lived tag. Spread into every typed `Tag` fixture. */
export const LONG_LIVED_TAG_FIELDS = {
  kind: 'long_lived',
  starts_on: null,
  ends_on: null,
  archive_state: null,
  archived: false,
  archived_on: null,
} as const

const householdTag: Tag = { id: 41, name: 'Household', color: '#3f6b5c', is_system: true, ...LONG_LIVED_TAG_FIELDS, created_at: '2025-06-01T00:00:00' }
export const tripTag: Tag = { id: 42, name: 'Japan trip', color: '#a35f2a', is_system: false, ...LONG_LIVED_TAG_FIELDS, created_at: '2025-06-01T00:00:00' }
const tags = [householdTag, tripTag]

let txId = 500
const tx = (
  day: string,
  description: string,
  amount: number,
  account: Account,
  categoryId: number,
  type: FullTransaction['transaction_type'] = 'debit',
  extra: Partial<FullTransaction> = {},
): FullTransaction => ({
  view: 'full',
  id: ++txId,
  account_id: account.id,
  amount,
  currency: 'PHP',
  description,
  transaction_type: type,
  transaction_date: `${day}T00:00:00`,
  is_posted: true,
  is_reconciled: false,
  is_recurring: false,
  transfer_fee: 0,
  tags: [],
  category_id: categoryId,
  created_at: `${day}T09:00:00`,
  permissions: recPerms,
  created_by: 'Mara S.',
  ...extra,
})
/** A row Jun entered on the joint account: Mara sees it as `shared_full`. */
const junTx = (
  day: string,
  description: string,
  amount: number,
  categoryName: string,
  type: SharedFullTransaction['transaction_type'] = 'debit',
): SharedFullTransaction => ({
  view: 'shared_full',
  id: ++txId,
  account_id: joint.id,
  amount,
  currency: 'PHP',
  description,
  transaction_type: type,
  transaction_date: `${day}T00:00:00`,
  is_posted: true,
  is_reconciled: false,
  is_recurring: false,
  transfer_fee: 0,
  tags: [householdTag],
  category_name: categoryName,
  created_at: `${day}T19:00:00`,
  permissions: { can_edit: true, can_delete: false, can_post: true, can_revert: false, can_tag: true },
  created_by: 'Jun R.',
})

/** Newest first, as the API returns them: 12 February to 12 March. */
const transactions: Transaction[] = [
  tx('2026-03-12', 'Puregold weekly groceries', 3184.5, card, 22, 'debit', { tags: [householdTag] }),
  tx('2026-03-11', 'Grab to Makati', 286, gcash, 25),
  tx('2026-03-11', 'Lunch, Kanto Freestyle', 420, cash, 23),
  junTx('2026-03-10', 'Palengke, Marikina market', 1385, 'Groceries'),
  tx('2026-03-10', 'Meralco February bill', 4812.65, payroll, 24, 'debit', { tags: [householdTag] }),
  tx('2026-03-10', 'Mercury Drug', 965.25, gcash, 28),
  tx('2026-03-09', 'Netflix Standard', 549, card, 27, 'debit', { is_recurring: true }),
  tx('2026-03-08', 'Move to emergency fund', 10000, payroll, 29, 'transfer', {
    transfer_from_account_id: payroll.id,
    transfer_to_account_id: savings.id,
    transfer_fee: 25,
  }),
  tx('2026-03-07', 'Logo design, Kapé Co.', 18500, payroll, 30, 'credit'),
  tx('2026-03-07', 'Dinner, Manam', 2140, card, 23, 'debit', { tags: [tripTag] }),
  tx('2026-03-06', 'PLDT Fibr', 1899, payroll, 24, 'debit', { tags: [householdTag] }),
  tx('2026-03-05', 'Shell V-Power', 2650, card, 25),
  tx('2026-03-05', 'S&R bulk run', 6420.8, card, 22, 'debit', { tags: [householdTag] }),
  junTx('2026-03-04', 'Water refill, 4 gallons', 160, 'Utilities'),
  tx('2026-03-04', 'Spotify Duo', 239, card, 27, 'debit', { is_recurring: true }),
  tx('2026-03-03', 'Coffee, Yardstick', 210, gcash, 23),
  tx('2026-03-01', 'March rent', 22000, payroll, 26, 'debit', { tags: [householdTag] }),
  junTx('2026-03-01', 'Household fund, March', 15000, 'Salary', 'credit'),
  tx('2026-03-01', 'Yaya salary, Feb 16–28', 4500, joint, 31, 'debit', { tags: [householdTag] }),
  tx('2026-02-28', 'Payroll, February 16–28', 41250, payroll, 21, 'credit'),
  tx('2026-02-27', 'Maynilad water', 712.4, payroll, 24, 'debit', { tags: [householdTag] }),
  tx('2026-02-26', 'Angkas ride', 145, gcash, 25),
  junTx('2026-02-22', 'Palengke, Marikina market', 1240, 'Groceries'),
  tx('2026-02-20', 'Globe Postpaid', 1299, payroll, 24),
  tx('2026-02-18', 'Robinsons Supermarket', 2875.3, card, 22, 'debit', { tags: [householdTag] }),
  tx('2026-02-15', 'Payroll, February 1–15', 41250, payroll, 21, 'credit'),
  tx('2026-02-15', 'Yaya salary, Feb 1–15', 4500, joint, 31, 'debit', { tags: [householdTag] }),
  tx('2026-02-12', 'Jollibee family bucket', 899, cash, 23),
]

const alloc = (a: Partial<Allocation> & Pick<Allocation, 'id' | 'name' | 'allocation_type' | 'current_amount'>): Allocation => ({
  account_id: savings.id,
  currency: 'PHP',
  is_active: true,
  created_at: '2025-06-01T00:00:00',
  current_amount_complete: true,
  current_amount_missing: [],
  current_amount_source: null,
  ...a,
})
/**
 * The one envelope over its limit (120%). The busy month has it; `calmHousehold` leaves it out, since a calm household
 * is over no limit. The other budgets sit at 50, 80, 85 and 100 percent of theirs.
 */
const OVER_BUDGET = alloc({ id: 70, name: 'Shopping', allocation_type: 'budget', account_id: payroll.id, current_amount: 6000, target_amount: 5000, period_frequency: 'monthly', period_start: '2026-03-01', period_end: '2026-03-31' })
const allocations: Allocation[] = [
  alloc({ id: 61, name: 'Emergency fund', allocation_type: 'savings', current_amount: 186400, target_amount: 300000, monthly_target: 10000 }),
  alloc({ id: 62, name: 'Japan trip, October', allocation_type: 'goal', current_amount: 42500, target_amount: 120000, target_date: '2026-10-01', monthly_target: 11000 }),
  alloc({ id: 63, name: 'New laptop', allocation_type: 'goal', current_amount: 31800, target_amount: 75000, target_date: '2026-08-15' }),
  alloc({ id: 64, name: 'Christmas gifts', allocation_type: 'savings', current_amount: 6000, target_amount: 25000, monthly_target: 2000 }),
  alloc({ id: 66, name: 'Dining out', allocation_type: 'budget', account_id: payroll.id, current_amount: 2500, target_amount: 5000, period_frequency: 'monthly', period_start: '2026-03-01', period_end: '2026-03-31' }),
  alloc({ id: 67, name: 'Transport', allocation_type: 'budget', account_id: payroll.id, current_amount: 3600, target_amount: 4500, period_frequency: 'monthly', period_start: '2026-03-01', period_end: '2026-03-31' }),
  alloc({ id: 65, name: 'Groceries', allocation_type: 'budget', account_id: payroll.id, current_amount: 15300, target_amount: 18000, period_frequency: 'monthly', period_start: '2026-03-01', period_end: '2026-03-31' }),
  alloc({ id: 69, name: 'Utilities', allocation_type: 'budget', account_id: payroll.id, current_amount: 6000, target_amount: 6000, period_frequency: 'monthly', period_start: '2026-03-01', period_end: '2026-03-31' }),
  OVER_BUDGET,
  alloc({ id: 68, name: 'Car maintenance', allocation_type: 'savings', current_amount: 14250, target_amount: 30000 }),
]

let entryId = 700
const entry = (
  name: string,
  entryType: FullBudgetEntry['entry_type'],
  amount: number,
  next: string,
  account: Account,
  extra: Partial<FullBudgetEntry> = {},
): FullBudgetEntry => ({
  view: 'full',
  id: ++entryId,
  entry_type: entryType,
  name,
  amount,
  currency: 'PHP',
  cadence: 'monthly',
  next_occurrence: next,
  lead_time_days: 0,
  end_mode: 'indefinite',
  account_id: account.id,
  is_active: true,
  tags: [],
  created_at: '2025-06-01T00:00:00',
  permissions: recPerms,
  created_by: 'Mara S.',
  ...extra,
})
const payrollEntry = entry('Payroll', 'income', 41250, '2026-03-15', payroll, { cadence: 'semi_monthly', semi_monthly_day_1: 15, semi_monthly_day_2: 30 })
const rentEntry = entry('Rent', 'expense', 22000, '2026-04-01', payroll, { anchor_day: 1, tags: [householdTag], kind: 'cash', settlement: 'manual' })
const meralcoEntry = entry('Meralco', 'expense', 4600, '2026-04-10', payroll, { anchor_day: 10, tags: [householdTag], kind: 'cash', settlement: 'manual' })
const pldtEntry = entry('PLDT Fibr', 'expense', 1899, '2026-04-06', payroll, { anchor_day: 6, kind: 'cash', settlement: 'autopay' })
const netflixEntry = entry('Netflix Standard', 'expense', 549, '2026-04-09', card, { anchor_day: 9, kind: 'subscription' })
const spotifyEntry = entry('Spotify Duo', 'expense', 239, '2026-04-04', card, { anchor_day: 4, kind: 'subscription' })
const fundEntry = entry('Emergency fund top-up', 'expense', 10000, '2026-04-08', payroll, { anchor_day: 8, kind: 'cash', settlement: 'manual' })
const hmoEntry = entry('HMO dependent add-on', 'expense', 1450, '2026-03-20', payroll, { anchor_day: 20, kind: 'cash', settlement: 'manual' })
const globeEntry = entry('Globe Postpaid', 'expense', 1299, '2026-03-18', payroll, { anchor_day: 18, kind: 'cash', settlement: 'autopay' })
const mayniladEntry = entry('Maynilad water', 'expense', 720, '2026-03-27', payroll, { anchor_day: 27, tags: [householdTag], kind: 'cash', settlement: 'manual' })
const palengkeEntry = entry('Palengke run', 'expense', 1300, '2026-03-14', joint, { cadence: 'weekly', tags: [householdTag], kind: 'cash', settlement: 'manual' })
const yayaEntry = entry('Yaya salary', 'expense', 4500, '2026-03-15', joint, {
  cadence: 'semi_monthly',
  semi_monthly_day_1: 15,
  semi_monthly_day_2: 31,
  tags: [householdTag],
  kind: 'cash',
  settlement: 'manual',
})
/**
 * Two paused entries: a paused entry offers no Mark paid, Charged or Posted, so each lists as a row with one meta line
 * and nothing under it. Paused entries are left out of the monthly figures, the upcoming list and the occurrences.
 */
const gymEntry = entry('Gym membership', 'expense', 2500, '2026-04-05', payroll, { anchor_day: 5, kind: 'cash', settlement: 'manual', is_active: false })
const disneyEntry = entry('Disney+ Premium', 'expense', 369, '2026-04-02', card, { anchor_day: 2, kind: 'subscription', is_active: false })
const entries: BudgetEntry[] = [
  payrollEntry,
  rentEntry,
  meralcoEntry,
  pldtEntry,
  netflixEntry,
  spotifyEntry,
  fundEntry,
  hmoEntry,
  globeEntry,
  mayniladEntry,
  palengkeEntry,
  yayaEntry,
  gymEntry,
  disneyEntry,
]

const upcoming: UpcomingItem[] = [
  { name: 'Payroll', amount: 41250, due_date: '2026-03-15', entry_type: 'income', source: 'budget_entry', source_id: payrollEntry.id, currency: 'PHP', occurrence_date: '2026-03-15' },
  { name: 'HMO dependent add-on', amount: 1450, due_date: '2026-03-20', entry_type: 'expense', source: 'budget_entry', source_id: hmoEntry.id, currency: 'PHP', occurrence_date: '2026-03-20', settlement: 'manual', can_mark_paid: true },
  { name: 'Payroll', amount: 41250, due_date: '2026-03-30', entry_type: 'income', source: 'budget_entry', source_id: payrollEntry.id, currency: 'PHP', occurrence_date: '2026-03-30' },
  { name: 'Rent', amount: 22000, due_date: '2026-04-01', entry_type: 'expense', source: 'budget_entry', source_id: rentEntry.id, currency: 'PHP', occurrence_date: '2026-04-01', settlement: 'manual', can_mark_paid: true },
  { name: 'Spotify Duo', amount: 239, due_date: '2026-04-04', entry_type: 'expense', source: 'budget_entry', source_id: spotifyEntry.id, currency: 'PHP', occurrence_date: '2026-04-04', kind: 'subscription' },
  { name: 'PLDT Fibr', amount: 1899, due_date: '2026-04-06', entry_type: 'expense', source: 'budget_entry', source_id: pldtEntry.id, currency: 'PHP', occurrence_date: '2026-04-06', settlement: 'autopay' },
  { name: 'Emergency fund top-up', amount: 10000, due_date: '2026-04-08', entry_type: 'expense', source: 'budget_entry', source_id: fundEntry.id, currency: 'PHP', occurrence_date: '2026-04-08' },
]

const payable = (
  p: Omit<Payable, 'account_id' | 'account_name' | 'overflow_account_id' | 'overflow_account_name' | 'currency'> & { account?: Account },
): Payable => {
  const { account = payroll, ...rest } = p
  return { account_id: account.id, account_name: account.name, overflow_account_id: null, overflow_account_name: null, currency: 'PHP', ...rest }
}
/** The one overdue payable: the emergency-fund top-up that was due on 8 March. */
const overduePayable = payable({
  due_date: HOUSEHOLD_TODAY,
  original_date: '2026-03-08',
  overdue: true,
  name: 'Emergency fund top-up',
  amount: 10000,
  source: 'budget_entry',
  source_id: fundEntry.id,
  occurrence_date: '2026-03-08',
  settlement: 'manual',
  can_mark_paid: true,
  kind: 'cash',
})
/** The closed 20 February statement's amount, due 13 March (`cardStatement` below). */
const CLOSED_STATEMENT = 12480.55
/**
 * The 20 March cycle, due 9 April: the card's balance less the closed statement it already includes, so the two
 * payments never count the same charge twice.
 */
const statementPayable = payable({
  due_date: '2026-04-09',
  name: 'HSBC Red Mastercard statement',
  amount: Math.round((-card.balance - CLOSED_STATEMENT) * 100) / 100,
  source: 'statement',
  source_id: card.id,
  statement_close: '2026-03-20',
})
const payables: Payable[] = [
  overduePayable,
  payable({ due_date: '2026-03-20', name: 'HMO dependent add-on', amount: 1450, source: 'budget_entry', source_id: hmoEntry.id, occurrence_date: '2026-03-20', settlement: 'manual', can_mark_paid: true, kind: 'cash' }),
  payable({ due_date: '2026-04-01', name: 'Rent', amount: 22000, source: 'budget_entry', source_id: rentEntry.id, occurrence_date: '2026-04-01', settlement: 'manual', can_mark_paid: true, kind: 'cash' }),
  payable({ due_date: '2026-04-06', name: 'PLDT Fibr', amount: 1899, source: 'budget_entry', source_id: pldtEntry.id, occurrence_date: '2026-04-06', settlement: 'autopay', can_mark_paid: true, kind: 'cash' }),
  statementPayable,
  payable({ due_date: '2026-04-10', name: 'Meralco', amount: 4600, source: 'budget_entry', source_id: meralcoEntry.id, occurrence_date: '2026-04-10', settlement: 'manual', can_mark_paid: true, kind: 'cash' }),
]

/** The HSBC card's closed 20 February statement, due 13 March: owed, not yet overdue. */
const cardStatement: CardStatementDue = {
  account_id: card.id,
  name: card.name,
  currency: 'PHP',
  close_date: '2026-02-20',
  due_date: '2026-03-13',
  clear_through: CLOSED_STATEMENT,
  statement_count: 1,
  oldest_due: '2026-03-13',
  overdue: false,
  incomplete: false,
  unposted_installments: 0,
  unposted_postable: 0,
}

const occurrence = (e: FullBudgetEntry, day: string, account: Account): UpcomingOccurrence => ({
  view: 'full',
  entry_id: e.id,
  name: e.name,
  occurrence_date: day,
  effective_date: day,
  entry_type: e.entry_type,
  is_transfer: false,
  kind: e.entry_type === 'income' ? null : (e.kind ?? null),
  plan_kind: e.kind === 'subscription' ? 'subscription' : null,
  amount: e.amount,
  currency: 'PHP',
  account_name: account.name,
  transfer_to_account_name: null,
  capped: false,
  can_mark_paid: true,
  recordable: true,
  auto_post: null,
  block_reason: null,
  can_review: false,
})
/** The 18 unrecorded occurrences between 13 March and 11 April, sorted by day then name. */
const occurrences: UpcomingOccurrence[] = [
  occurrence(palengkeEntry, '2026-03-14', joint),
  occurrence(payrollEntry, '2026-03-15', payroll),
  occurrence(yayaEntry, '2026-03-15', joint),
  occurrence(globeEntry, '2026-03-18', payroll),
  occurrence(hmoEntry, '2026-03-20', payroll),
  occurrence(palengkeEntry, '2026-03-21', joint),
  occurrence(mayniladEntry, '2026-03-27', payroll),
  occurrence(palengkeEntry, '2026-03-28', joint),
  occurrence(payrollEntry, '2026-03-30', payroll),
  occurrence(yayaEntry, '2026-03-31', joint),
  occurrence(rentEntry, '2026-04-01', payroll),
  occurrence(palengkeEntry, '2026-04-04', joint),
  occurrence(spotifyEntry, '2026-04-04', card),
  occurrence(pldtEntry, '2026-04-06', payroll),
  occurrence(fundEntry, '2026-04-08', payroll),
  occurrence(netflixEntry, '2026-04-09', card),
  occurrence(meralcoEntry, '2026-04-10', payroll),
  occurrence(palengkeEntry, '2026-04-11', joint),
]

/**
 * `GET /dashboard/comparison` for a household with nothing to compare with yet, so Home shows no change line. Its
 * `headline` repeats the snapshot's balances, as the API reads both from the same accounts.
 */
export const noHistoryComparison = (snapshot: DashboardSnapshot): DashboardComparison => ({
  today: HOUSEHOLD_TODAY,
  compared_day: null,
  status: 'no_history',
  by_currency: [],
  opened_later: null,
  left_out: 0,
  headline: snapshot.balances.by_currency.map(({ currency, total, liquidity }) => ({ currency, total, liquidity })),
})

const quickBalancesFor = (accounts: Account[]): QuickBalances => {
  const byId = (id: number) => accounts.find((a) => a.id === id)
  const tiles: QuickBalances['tiles'] = []
  for (const [id, slot] of [
    [payroll.id, 'debit'],
    [card.id, 'credit'],
    [gcash.id, 'e_wallet'],
  ] as const) {
    const a = byId(id)
    if (a) tiles.push({ account_id: a.id, name: a.name, account_type: a.account_type, currency: a.currency, balance: a.balance, slot })
  }
  return { pinned: false, max_tiles: 4, tiles }
}

const round2 = (n: number): number => Math.round(n * 100) / 100
const fx = { rates: [], unconverted_count: 0 }

/** `_monthly_equivalent` in the API's forecast service: any cadence as a monthly amount. */
const PER_MONTH: Partial<Record<RecurrenceFrequency, number>> = {
  weekly: 52 / 12,
  biweekly: 26 / 12,
  semi_monthly: 2,
  monthly: 1,
  quarterly: 1 / 3,
  semi_annual: 1 / 6,
  annual: 1 / 12,
}
const monthlyOf = (amount: number, cadence: RecurrenceFrequency): number => amount * (PER_MONTH[cadence] ?? 1)

/**
 * The snapshot's monthly figures, as the API's `_disposable_buckets` derives them from recurring entries: every
 * active entry the user can read counts, the joint account included (Mara holds a direct role on it). Income is
 * income; an expense counts unless it is paid from a spending wallet (that money was counted when the wallet was
 * topped up); income into a wallet is a top-up, so it is an expense as well. A transfer into a wallet from a
 * non-wallet is an expense, and one back out of a wallet is a negative one. Every account here is in PHP.
 */
function monthlyFigures(entries: BudgetEntry[], accounts: Account[]): { monthlyIncome: number; monthlyExpenses: number } {
  const wallets = new Set(accounts.filter((a) => a.is_spending_wallet).map((a) => a.id))
  const isWallet = (id: number | null | undefined): boolean => id != null && wallets.has(id)
  let income = 0
  let expenses = 0
  for (const e of entries) {
    if (e.view === 'limited' || !e.is_active || (e.end_mode === 'on_date' && e.end_date && e.end_date.slice(0, 10) < HOUSEHOLD_TODAY)) continue
    const amount = monthlyOf(e.amount, e.cadence)
    if (e.transfer_to_account_id != null) {
      if (isWallet(e.transfer_to_account_id) && !isWallet(e.account_id)) expenses += amount
      else if (isWallet(e.account_id) && !isWallet(e.transfer_to_account_id)) expenses -= amount
    } else if (e.entry_type === 'income') {
      income += amount
      if (isWallet(e.account_id)) expenses += amount
    } else if (!isWallet(e.account_id)) {
      expenses += amount
    }
  }
  return { monthlyIncome: round2(income), monthlyExpenses: round2(expenses) }
}

/**
 * The payroll account's forecast events from `HOUSEHOLD_TODAY` to 11 April, in date order, with running balances:
 * - each occurrence of an entry paid from or into the payroll account;
 * - each card statement payment, as cash leaving the card's funding account on its due day: the closed statement
 *   (`cardStatements`) and the next cycle's statement payable (`payables` with source `statement`).
 *
 * Card spending reaches cash only through a statement (`is_projection_cash`), so the card's own occurrences (the
 * subscriptions) are never cash events: the statements carry them. Nothing is counted twice.
 */
function timelineEvents(parts: Parts, accounts: Account[], opening: number): CashflowTimelineEvent[] {
  const nameOf = (id: number): string => accounts.find((a) => a.id === id)?.name ?? ''
  const leg = (accountId: number, amount: number): CashflowTimelineEvent['accounts'] => [
    { account_id: accountId, account_name: nameOf(accountId), amount, currency: 'PHP' },
  ]
  const fundedFrom = (cardId: number): number | null => accounts.find((a) => a.id === cardId)?.payment_account_id ?? null
  type Event = Omit<CashflowTimelineEvent, 'running_balance'>
  const entryEvents: Event[] = parts.occurrences
    .filter((o) => o.account_name === payroll.name)
    .map((o) => {
      const amount = o.entry_type === 'income' ? o.amount : -o.amount
      return {
        date: o.occurrence_date,
        name: o.name,
        amount,
        type: o.entry_type,
        source: 'budget_entry',
        source_id: o.entry_id,
        event_id: `be-${o.entry_id}-${o.occurrence_date}`,
        currency: 'PHP',
        accounts: leg(payroll.id, amount),
      }
    })
  const statements = [
    ...parts.cardStatements.map((st) => ({ cardId: st.account_id, date: st.due_date, name: `${st.name} statement`, amount: st.clear_through })),
    ...parts.payables
      .filter((p) => p.source === 'statement' && p.source_id != null)
      .map((p) => ({ cardId: p.source_id ?? 0, date: p.due_date, name: p.name, amount: p.amount })),
  ]
  const statementEvents: Event[] = statements.flatMap((st) => {
    const from = fundedFrom(st.cardId)
    if (from !== payroll.id) return []
    return [
      {
        date: st.date,
        name: st.name,
        amount: -st.amount,
        type: 'expense',
        source: 'statement',
        source_id: st.cardId,
        event_id: `st-${st.cardId}-${st.date}`,
        currency: 'PHP',
        accounts: leg(from, -st.amount),
      },
    ]
  })
  const unsorted = [...entryEvents, ...statementEvents]
  let running = opening
  return unsorted
    .filter((e) => e.date > HOUSEHOLD_TODAY && e.date <= '2026-04-11')
    .sort((a, b) => a.date.localeCompare(b.date))
    .map((e) => {
      running = round2(running + e.amount)
      return { ...e, running_balance: running }
    })
}

interface Parts {
  accounts: Account[]
  transactions: Transaction[]
  entries: BudgetEntry[]
  upcoming: UpcomingItem[]
  payables: Payable[]
  cardStatements: CardStatementDue[]
  occurrences: UpcomingOccurrence[]
  /** Replaces the shared categories and tags, for the variant that tests saved colours. */
  categories?: Category[]
  tags?: Tag[]
  allocations: Allocation[]
}

/**
 * `GET /transactions/summary/period` for the days `start` to `end` (inclusive, `YYYY-MM-DD`): the income, spending
 * and category breakdown of the full and shared rows dated in it. A limited row carries no amount the summary counts.
 */
function summaryOf(transactions: Transaction[], categoryList: Category[], start: string, end: string): TransactionSummary {
  const inWindow = transactions.filter((t) => t.view !== 'limited' && t.transaction_date.slice(0, 10) >= start && t.transaction_date.slice(0, 10) <= end)
  const sumOf = (type: 'credit' | 'debit') => round2(inWindow.filter((t) => t.transaction_type === type).reduce((sum, t) => sum + t.amount, 0))
  const income = sumOf('credit')
  const expenses = sumOf('debit')
  const breakdown: TransactionSummary['category_breakdown'] = {}
  for (const t of inWindow) {
    if (t.view === 'limited' || t.transaction_type === 'transfer') continue
    const name = t.view === 'shared_full' ? (t.category_name ?? 'Uncategorized') : (categoryList.find((c) => c.id === t.category_id)?.name ?? 'Uncategorized')
    const row = breakdown[name] ?? { income: 0, expenses: 0 }
    if (t.transaction_type === 'credit') row.income = round2(row.income + t.amount)
    else row.expenses = round2(row.expenses + t.amount)
    breakdown[name] = row
  }
  return {
    period: { start_date: start, end_date: end },
    summary: { total_income: income, total_expenses: expenses, net_flow: round2(income - expenses), transaction_count: inWindow.length },
    category_breakdown: breakdown,
    by_currency: [
      {
        currency: 'PHP',
        total_income: income,
        total_expenses: expenses,
        moved_in: 0,
        moved_out: 0,
        net_flow: round2(income - expenses),
        transaction_count: inWindow.length,
        category_breakdown: breakdown,
      },
    ],
    household_private: [],
  }
}

/** Builds a variant's API answers from its parts, so every variant stays self-consistent. */
function build(parts: Parts): HouseholdData {
  const { accounts } = parts
  const categoryList = parts.categories ?? categories
  const tagList = parts.tags ?? tags
  const total = round2(accounts.reduce((sum, a) => sum + a.balance, 0))
  const liquidity = round2(accounts.filter((a) => a.account_type !== 'credit' && a.account_type !== 'loan').reduce((sum, a) => sum + a.balance, 0))
  const availableCash = round2(accounts.filter((a) => a.account_type !== 'credit' && !a.is_spending_wallet).reduce((sum, a) => sum + a.balance, 0))

  // The month to date: the fixture has no rows after today, so the month and the month to date hold the same rows.
  const summary = summaryOf(parts.transactions, categoryList, '2026-03-01', '2026-03-31')

  const { monthlyIncome, monthlyExpenses } = monthlyFigures(parts.entries, accounts)
  const opening = accounts.find((a) => a.id === payroll.id)?.balance ?? 0
  const events = timelineEvents(parts, accounts, opening)
  const running = events.length ? events[events.length - 1].running_balance : opening
  const lowest = Math.min(opening, ...events.map((e) => e.running_balance))
  const trough = events.find((e) => e.running_balance === lowest)?.date ?? HOUSEHOLD_TODAY
  const byAccount: CashflowTimeline['by_account'] = [
    { account_id: payroll.id, account_name: payroll.name, opening_balance: opening, closing_balance: running, currency: 'PHP' },
  ]
  const timeline: CashflowTimeline = {
    window_start: HOUSEHOLD_TODAY,
    window_end: '2026-04-11',
    opening_balance: opening,
    lowest_balance: lowest,
    trough_date: trough,
    closing_balance: running,
    shortfall: false,
    shortfalls: [],
    account_shortfalls: [],
    by_account: byAccount,
    unassigned_closing: 0,
    overflow_moves: [],
    events,
    by_currency: [
      {
        currency: 'PHP',
        opening_balance: opening,
        lowest_balance: lowest,
        trough_date: trough,
        closing_balance: running,
        shortfall: false,
        shortfalls: [],
        account_shortfalls: [],
        by_account: byAccount,
        unassigned_closing: 0,
        overflow_moves: [],
        events,
      },
    ],
    currencies: ['PHP'],
    fx,
  }

  const snapshot: DashboardSnapshot = {
    balances: {
      total,
      by_account: accounts.map((a) => ({ id: a.id, name: a.name, balance: a.balance, currency: a.currency, is_spending_wallet: a.is_spending_wallet })),
      by_currency: [{ currency: 'PHP', total, available_cash: availableCash, liquidity }],
    },
    upcoming_this_month: parts.upcoming,
    monthly_summary: {
      monthly_income: monthlyIncome,
      monthly_expenses: monthlyExpenses,
      monthly_disposable: round2(monthlyIncome - monthlyExpenses),
      by_currency: [
        {
          currency: 'PHP',
          monthly_income: monthlyIncome,
          monthly_expenses: monthlyExpenses,
          moved_in: 0,
          moved_out: 0,
          monthly_disposable: round2(monthlyIncome - monthlyExpenses),
        },
      ],
    },
    forecast_next_3_months: [],
    goals_progress: parts.allocations
      .filter((a) => a.allocation_type !== 'budget' && a.target_amount)
      .slice(0, 3)
      .map((a) => ({
        id: a.id,
        name: a.name,
        target_amount: a.target_amount ?? 0,
        current_amount: a.current_amount,
        progress_pct: Math.round((a.current_amount / (a.target_amount ?? 1)) * 1000) / 10,
        remaining: round2((a.target_amount ?? 0) - a.current_amount),
      })),
    wishlist_next_up: [],
    available_cash: availableCash,
    account_closings: [],
    payables: parts.payables,
    card_charges: [],
    card_statements_due: parts.cardStatements,
    missed: [],
    installment_review: [],
    installment_auto_post: [],
    autopay_due: [],
    auto_post_scheduled: true,
    currencies: ['PHP'],
    fx,
    today: HOUSEHOLD_TODAY,
  }

  const listOf = (items: UpcomingOccurrence[]): UpcomingOccurrences => ({ items, total: items.length, auto_post_scheduled: true })
  const due: DashboardDue = {
    today: HOUSEHOLD_TODAY,
    payables: parts.payables,
    upcoming_this_month: parts.upcoming,
    card_charges: [],
    missed: [],
    card_statements_due: parts.cardStatements,
    installment_review: [],
    installment_auto_post: [],
    autopay_due: [],
    auto_post_scheduled: true,
    linked_pending: [],
    upcoming_occurrences: listOf(parts.occurrences.filter((o) => o.plan_kind !== 'subscription')),
    subscription_occurrences: listOf(parts.occurrences.filter((o) => o.plan_kind === 'subscription')),
    unposted: { items: [], total: 0, page: 1, page_size: 50, has_more: false },
  }

  return {
    today: HOUSEHOLD_TODAY,
    user: householdUser,
    accounts,
    categories: categoryList,
    tags: tagList,
    transactions: parts.transactions,
    allocations: parts.allocations,
    entries: parts.entries,
    upcoming: parts.upcoming,
    payables: parts.payables,
    cardStatements: parts.cardStatements,
    occurrences: parts.occurrences,
    quickBalances: quickBalancesFor(accounts),
    snapshot,
    due,
    installmentPlans: [],
    timeline,
    summary,
  }
}

const accounts = [payroll, savings, gcash, cash, card, joint]

/** The busy month: every state the redesign has to hold at once. */
export const household: HouseholdData = build({
  accounts,
  transactions,
  entries,
  upcoming,
  payables,
  cardStatements: [cardStatement],
  occurrences,
  allocations,
})

/**
 * The same household on a quiet day: nothing overdue, no negative balance or net flow, nothing failed. The card is
 * paid off, and a retainer came in, so the month's net flow is positive.
 */
export const calmHousehold: HouseholdData = build({
  accounts: accounts.map((a) => (a.id === card.id ? { ...a, balance: 0 } : a)),
  transactions: [tx('2026-03-11', 'Retainer, Kapé Co.', 25000, payroll, 30, 'credit'), ...transactions],
  entries,
  upcoming,
  payables: payables.filter((p) => !p.overdue && p !== statementPayable),
  cardStatements: [],
  occurrences,
  allocations: allocations.filter((a) => a.id !== OVER_BUDGET.id),
})

/**
 * Two recurring entries Mara sees as `limited` (another household member's, with only the allowlisted fields): one
 * expense and one income. Not part of any variant; a spec adds them to `/budget-entries/` when it needs that renderer.
 */
export const limitedRecurring: LimitedBudgetEntry[] = [
  {
    view: 'limited',
    id: 9101,
    permissions: recPerms,
    created_by: 'Jun R.',
    display_name: 'Water refill service',
    amount: 350,
    currency: 'PHP',
    entry_type: 'expense',
    cadence: 'monthly',
    next_occurrence: '2026-03-20',
    end_date: '2026-12-20',
    category_name: 'Utilities',
    account: { id: null, name: 'Other account' },
    counterpart: null,
    tags: [],
  },
  {
    view: 'limited',
    id: 9102,
    permissions: recPerms,
    created_by: 'Jun R.',
    display_name: 'Condo parking rental income',
    amount: 3500,
    currency: 'PHP',
    entry_type: 'income',
    cadence: 'monthly',
    next_occurrence: '2026-03-25',
    end_date: null,
    category_name: 'Rental',
    account: null,
    counterpart: null,
    tags: [],
  },
]

/** A household that has set up its accounts but recorded nothing yet. */
export const emptyHousehold: HouseholdData = build({
  accounts,
  transactions: [],
  entries: [],
  upcoming: [],
  payables: [],
  cardStatements: [],
  occurrences: [],
  allocations,
})

/** STU-692: the empty household before any account is added, so the Accounts page shows its empty state. */
export const noAccountsHousehold: HouseholdData = build({
  accounts: [],
  transactions: [],
  entries: [],
  upcoming: [],
  payables: [],
  cardStatements: [],
  occurrences: [],
  allocations: [],
})

/** STU-692: the empty household with its accounts but no envelopes, so Budgets and Savings show their empty states. */
export const noEnvelopesHousehold: HouseholdData = build({
  accounts,
  transactions: [],
  entries: [],
  upcoming: [],
  payables: [],
  cardStatements: [],
  occurrences: [],
  allocations: [],
})

const viewerPerms: AccountPermissions = {
  can_edit_settings: false,
  can_manage_shares: false,
  can_add_transactions: false,
  can_delete: false,
  can_view_details: true,
}

/**
 * STU-692: an empty household seen by a viewer. Every account is Jun's, shared with Mara to read only, so she owns
 * none (no envelope can be created) and can add records to none (no recurring entry can be created).
 */
export const viewerEmptyHousehold: HouseholdData = build({
  accounts: accounts.map((a) => ({ ...a, my_role: 'viewer', is_shared: null, owner_id: 2, owner_name: 'Jun R.', permissions: viewerPerms })),
  transactions: [],
  entries: [],
  upcoming: [],
  payables: [],
  cardStatements: [],
  occurrences: [],
  allocations: [],
})

/**
 * STU-687: the variant's transactions with nothing on any of the Due card's five tabs: no payable, card statement,
 * upcoming item or occurrence (subscriptions included), and no installment plan. The list is the same.
 */
export const withNothingDue = (data: HouseholdData): HouseholdData =>
  build({
    accounts: data.accounts,
    transactions: data.transactions,
    entries: data.entries,
    upcoming: [],
    payables: [],
    cardStatements: [],
    occurrences: [],
    categories: data.categories,
    tags: data.tags,
    allocations: data.allocations,
  })

/** STU-687: `withNothingDue` plus one occurrence on the Upcoming tab: the variant's first non-subscription occurrence. */
export const withOnlyUpcoming = (data: HouseholdData): HouseholdData => {
  const first = data.occurrences.find((o) => o.plan_kind !== 'subscription')
  return first === undefined ? withNothingDue(data) : build({
    accounts: data.accounts,
    transactions: data.transactions,
    entries: data.entries,
    upcoming: [],
    payables: [],
    cardStatements: [],
    occurrences: [first],
    categories: data.categories,
    tags: data.tags,
    allocations: data.allocations,
  })
}

/** STU-692: the ids `withStatusStates` adds, for the specs that find its rows. */
export const STATUS_STATE_IDS = {
  pendingTransaction: 9301,
  chargedTransaction: 9302,
  autoPostOn: 9311,
  autoPostOff: 9312,
  notReviewed: 9313,
  fullyPaid: 9314,
} as const

/**
 * STU-692: a variant that shows every status state the household lacks. A payable due today (Due today), a pending
 * Jollibee lunch dated today (Pending on the Transactions list), a Netflix charge the card took today and that is not
 * posted yet (Charged in the Due card), and four card installments: auto-post on, off after a review, not reviewed,
 * and one fully paid.
 */
export const withStatusStates = (data: HouseholdData): HouseholdData => {
  const dueToday = payable({ due_date: data.today, name: 'Maynilad water', amount: 680, source: 'budget_entry', source_id: hmoEntry.id, occurrence_date: data.today, settlement: 'manual', can_mark_paid: true, kind: 'cash' })
  const pending = tx(data.today, 'Jollibee, pending', 420, gcash, 23, 'debit', { id: STATUS_STATE_IDS.pendingTransaction, is_posted: false })
  const charged = tx(data.today, 'Netflix Standard', 549, card, 27, 'debit', {
    id: STATUS_STATE_IDS.chargedTransaction,
    is_posted: false,
    is_recurring: true,
    budget_entry_id: netflixEntry.id,
  })
  const chargedOnCard: FullCharge = {
    view: 'full',
    date: data.today,
    original_date: null,
    overdue: false,
    occurrence_date: null,
    name: 'Netflix Standard',
    kind: 'pending',
    plan_kind: null,
    source: 'transaction',
    source_id: charged.id,
    amount: 549,
    currency: 'PHP',
    can_mark_paid: false,
    recurring: true,
  }
  const cardCharges: CardCharges = { account_id: card.id, account_name: card.name, currency: 'PHP', statement_cycle: true, missed: [], charges: [chargedOnCard] }
  const installment = (id: number, name: string, extra: Partial<FullBudgetEntry>): FullBudgetEntry =>
    entry(name, 'expense', 2500, '2026-03-20', card, { id, kind: 'installment', anchor_day: 20, end_mode: 'after_occurrences', max_occurrences: 10, occurrences_paid: 2, ...extra })
  const installments = [
    installment(STATUS_STATE_IDS.autoPostOn, 'Laptop, 12 months', { auto_post_enabled: true, installment_reviewed: true }),
    installment(STATUS_STATE_IDS.autoPostOff, 'Aircon, 12 months', { auto_post_enabled: false, installment_reviewed: true }),
    installment(STATUS_STATE_IDS.notReviewed, 'Washing machine, 12 months', { auto_post_enabled: false, installment_reviewed: false }),
    installment(STATUS_STATE_IDS.fullyPaid, 'Rice cooker, 6 months', { max_occurrences: 0, occurrences_paid: 6, auto_post_enabled: true, installment_reviewed: true }),
  ]
  const unposted = [charged, ...data.due.unposted.items]
  return {
    ...data,
    transactions: [pending, charged, ...data.transactions],
    entries: [...data.entries, ...installments],
    payables: [dueToday, ...data.payables],
    snapshot: { ...data.snapshot, payables: [dueToday, ...data.snapshot.payables] },
    due: {
      ...data.due,
      payables: [dueToday, ...data.due.payables],
      card_charges: [...data.due.card_charges, cardCharges],
      unposted: { ...data.due.unposted, items: unposted, total: unposted.length },
    },
  }
}

/** The busy month with every occurrence listed as Upcoming: the Upcoming tab's count badge reads 18, a two-digit count. */
export const allUpcomingHousehold: HouseholdData = {
  ...household,
  due: {
    ...household.due,
    upcoming_occurrences: { items: household.occurrences, total: household.occurrences.length, auto_post_scheduled: true },
    subscription_occurrences: { items: [], total: 0, auto_post_scheduled: true },
  },
}

/**
 * The eight colours the tag and category picker used to offer, and the palette swatch (`--swatch-N`) each one is now
 * drawn with. Saved records keep these strings; the app only resolves them to a swatch for display.
 */
export const LEGACY_SWATCHES: readonly { color: string; swatch: number }[] = [
  { color: '#2563eb', swatch: 1 },
  { color: '#7c3aed', swatch: 2 },
  { color: '#16a34a', swatch: 3 },
  { color: '#f97316', swatch: 4 },
  { color: '#db2777', swatch: 5 },
  { color: '#0891b2', swatch: 6 },
  { color: '#ca8a04', swatch: 7 },
  { color: '#dc2626', swatch: 8 },
]

const legacyNames = ['Blue', 'Violet', 'Green', 'Orange', 'Pink', 'Cyan', 'Gold', 'Red']
/** One tag per old swatch, saved with that swatch's colour string. */
export const legacyTags: Tag[] = LEGACY_SWATCHES.map((l, i) => ({
  id: 51 + i,
  name: `${legacyNames[i]} swatch`,
  color: l.color,
  is_system: false,
  ...LONG_LIVED_TAG_FIELDS,
  created_at: '2025-06-01T00:00:00',
}))
/** The same blue as swatch 1, saved in capitals: still a legacy swatch, and it must stay as saved. */
export const upperBlueTag: Tag = { id: 59, name: 'Capital blue', color: '#2563EB', is_system: false, ...LONG_LIVED_TAG_FIELDS, created_at: '2025-06-01T00:00:00' }
/** Tags saved with a colour outside the palette (not a legacy swatch): they keep their colour as saved. */
export const customTags: Tag[] = tags.filter((t) => !LEGACY_SWATCHES.some((l) => l.color === t.color))
/** Categories saved with a legacy swatch colour (`Groceries`) and with a colour outside the palette (`Dining out`). */
export const colouredCategories: Category[] = categories.map((c) =>
  c.id === 22 ? { ...c, color: '#16a34a' } : c.id === 23 ? { ...c, color: '#E599F7' } : c,
)

/**
 * The busy month with saved colours: every old swatch on a tag, plus tags and categories with colours outside the
 * palette. One transaction, on the newest day, carries every tag so the chips can be read together.
 */
export const colouredHousehold: HouseholdData = build({
  accounts,
  transactions: [tx('2026-03-12', 'Tag colour check', 100, cash, 22, 'debit', { tags: [...legacyTags, upperBlueTag, ...tags] }), ...transactions],
  entries,
  upcoming,
  payables,
  cardStatements: [cardStatement],
  occurrences,
  allocations,
  categories: colouredCategories,
  tags: [...tags, ...legacyTags, upperBlueTag],
})

/**
 * The summary with a computed "Transfer fees" row: money spent that belongs to no category, so the spending
 * breakdown cannot filter the list by it. The fee is added to the totals, so the summary stays consistent.
 */
export function withTransferFees(data: HouseholdData, fee: number): TransactionSummary {
  const { summary } = data
  const net = (income: number, expenses: number): number => round2(income - expenses)
  return {
    ...summary,
    summary: {
      ...summary.summary,
      total_expenses: round2(summary.summary.total_expenses + fee),
      net_flow: net(summary.summary.total_income, summary.summary.total_expenses + fee),
    },
    by_currency: summary.by_currency.map((row) => ({
      ...row,
      total_expenses: round2(row.total_expenses + fee),
      net_flow: net(row.total_income, row.total_expenses + fee),
      category_breakdown: { ...row.category_breakdown, 'Transfer fees': { income: 0, expenses: fee } },
    })),
  }
}

/** The goals the ranking holds: active savings and goals, in list order, numbered from 1 (STU-786). */
export const rankedGoals = (list: Allocation[]): Allocation[] =>
  list.filter((a) => a.is_active && (a.allocation_type === 'savings' || a.allocation_type === 'goal')).map((a, index) => ({ ...a, rank: index + 1 }))

/** `GET /allocations/` with its `ranked` filter: `true` the ranked goals, `false` the rest, absent all. */
const allocationsFor = (list: Allocation[], q: URLSearchParams): PaginatedResponse<Allocation> => {
  const ranked = rankedGoals(list)
  const rankedIds = new Set(ranked.map((a) => a.id))
  const filter = q.get('ranked')
  return pageOf(filter === 'true' ? ranked : filter === 'false' ? list.filter((a) => !rankedIds.has(a.id)) : list)
}

const pageOf = <T>(items: T[]): PaginatedResponse<T> => ({ items, total: items.length, has_more: false })

/** Throws on a query parameter outside `known`, so the fake never ignores a filter a page sends. */
function only(query: URLSearchParams, known: string[]): void {
  const unknown = [...query.keys()].filter((k) => !known.includes(k))
  if (unknown.length) throw new Error(`unhandled query parameter(s): ${unknown.join(', ')}`)
}

/** One page of `items` for `limit` and `offset`; `total` counts every match, so the page's pagination agrees. */
function pageFor<T>(items: T[], query: URLSearchParams): PaginatedResponse<T> {
  const offset = Number(query.get('offset') ?? 0)
  const limit = Number(query.get('limit') ?? items.length)
  const slice = items.slice(offset, offset + limit)
  return { items: slice, total: items.length, has_more: offset + slice.length < items.length }
}

/**
 * `GET /transactions/` as the pages ask it: `start_date` and `end_date` (inclusive, by Manila day), `order`
 * (newest first unless `asc`, by date then id as the API sorts), `limit` and `offset`. Sorted before it is paged.
 * The list's filters as the API applies them: `account_ids` (any leg on one of them), `transaction_types`, and
 * `entered_by=me` (the caller's own rows, which the API sends as the `full` view), `is_posted` (true: posted only, false:
 * unposted only), `search` (the description holds
 * the text, any case) and `tag` (a row carrying that tag).
 */
export function transactionsFor(data: HouseholdData, query: URLSearchParams): PaginatedResponse<Transaction> {
  only(query, ['start_date', 'end_date', 'is_posted', 'order', 'limit', 'offset', 'account_ids', 'transaction_types', 'entered_by', 'category_names', 'search', 'tag'])
  const isPosted = query.get('is_posted')
  if (isPosted !== null && isPosted !== 'true' && isPosted !== 'false') throw new Error(`unhandled is_posted: ${isPosted}`)
  const search = query.get('search')?.toLowerCase()
  const tagId = query.get('tag') === null ? null : Number(query.get('tag'))
  const describes = (t: Transaction): boolean => !search || ((t.view === 'limited' ? t.display_description : t.description) ?? '').toLowerCase().includes(search)
  const tagged = (t: Transaction): boolean => tagId === null || (t.view !== 'limited' && t.tags.some((tag) => tag.id === tagId))
  const dayOf = (t: Transaction): string => (t.view === 'limited' ? t.date : t.transaction_date).slice(0, 10)
  const start = query.get('start_date')?.slice(0, 10)
  const end = query.get('end_date')?.slice(0, 10)
  const accountIds = query.getAll('account_ids').map(Number)
  const types = query.getAll('transaction_types')
  const enteredBy = query.get('entered_by')
  const categoryNames = query.getAll('category_names')
  const categoryOf = (t: Transaction): string | undefined =>
    t.view === 'shared_full' ? (t.category_name ?? undefined) : t.view === 'full' ? data.categories.find((c) => c.id === t.category_id)?.name : undefined
  if (enteredBy !== null && enteredBy !== 'me') throw new Error(`unhandled entered_by: ${enteredBy}`)
  const touches = (t: Transaction): boolean =>
    t.view === 'limited'
      ? accountIds.includes(t.account?.id ?? -1)
      : [t.account_id, t.transfer_from_account_id, t.transfer_to_account_id].some((id) => id != null && accountIds.includes(id))
  const matches = data.transactions.filter(
    (t) =>
      (!start || dayOf(t) >= start) &&
      (!end || dayOf(t) <= end) &&
      (isPosted === null || String(t.is_posted) === isPosted) &&
      (!accountIds.length || touches(t)) &&
      (!types.length || types.includes(t.transaction_type)) &&
      (!categoryNames.length || categoryNames.includes(categoryOf(t) ?? '')) &&
      (enteredBy === null || t.view === 'full') &&
      describes(t) &&
      tagged(t),
  )
  // The API's order: transaction_date, then id, both ascending for `asc` and both descending otherwise.
  const whenOf = (t: Transaction): string => (t.view === 'limited' ? t.date : t.transaction_date)
  const sign = query.get('order') === 'asc' ? 1 : -1
  const ordered = [...matches].sort((a, b) => sign * (whenOf(a).localeCompare(whenOf(b)) || a.id - b.id))
  return pageFor(ordered, query)
}

/**
 * `GET /transactions/scheduled` as the Scheduled view asks it: the variant's unrecorded occurrences from
 * `start_date` to `end_date` (inclusive days), in date order, as one page. The fixture has no future transactions.
 */
export function scheduledFor(data: HouseholdData, query: URLSearchParams): ScheduledList {
  only(query, ['start_date', 'end_date', 'limit', 'cursor'])
  const start = query.get('start_date')?.slice(0, 10)
  const end = query.get('end_date')?.slice(0, 10)
  const dayOf = (o: UpcomingOccurrence): string => o.effective_date ?? o.occurrence_date
  const items = data.occurrences
    .filter((o) => (!start || dayOf(o) >= start) && (!end || dayOf(o) <= end))
    .map((o) => ({ kind: 'occurrence' as const, day: dayOf(o), occurrence: o }))
  return {
    items,
    total: items.length,
    transactions_total: 0,
    occurrences_total: items.length,
    occurrences_through: end ?? '2026-04-11',
    auto_post_scheduled: true,
    next_cursor: null,
  }
}

/**
 * `GET /budget-entries/` as the pages ask it: `entry_type`, `is_active`, `limit`, `offset` and `after_id`. With
 * `after_id` the matches are the entries whose id is higher, in ascending id order, as the API answers a cursor
 * request; without it they keep the fixture's order.
 */
export function budgetEntriesFor(data: HouseholdData, query: URLSearchParams): PaginatedResponse<BudgetEntry> {
  only(query, ['entry_type', 'is_active', 'limit', 'offset', 'after_id'])
  const kind = query.get('entry_type')
  const active = query.get('is_active')
  const after = query.get('after_id')
  const matches = data.entries.filter(
    (e) =>
      (!kind || e.entry_type === kind) &&
      (active === null || (e.view === 'limited' ? true : String(e.is_active) === active)) &&
      (after === null || e.id > Number(after)),
  )
  return pageFor(after === null ? matches : [...matches].sort((a, b) => a.id - b.id), query)
}

/** The one bank preset the account form's minimum due rule offers (a card is being added or edited). */
export const minimumDuePreset: MinimumDuePreset = {
  key: 'hsbc',
  label: 'HSBC',
  effective_from: '2026-01-01',
  rule: {
    version: 1,
    preset: 'hsbc',
    base_percent: '3',
    base_excludes: [],
    installment_percent: null,
    floor: { PHP: '500' },
    floored_terms: [],
    added_terms: [],
    annual_fee: null,
    rounding: 'half_up',
  },
}

/** Every call the dashboard, Transactions, Allocations and the account form make on load, answered from `data`. */
export const householdRoutes = (data: HouseholdData = household): ApiRoute[] => [
  apiRoute<PaginatedResponse<Account>>('GET', '/accounts/', pageOf(data.accounts)),
  queryRoute<PaginatedResponse<Allocation>>('GET', '/allocations/', (q) => allocationsFor(data.allocations, q)),
  apiRoute<{ items: Allocation[] }>('GET', '/allocations/ranked', { items: rankedGoals(data.allocations) }),
  // Opening a budget's snapshot dialog refetches the envelope (STU-798).
  ...data.allocations.filter((a) => a.allocation_type === 'budget').map((a) => apiRoute<Allocation>('GET', `/allocations/${a.id}`, a)),
  // Its history dialog reads the windows; the shared household has none.
  ...data.allocations.filter((a) => a.allocation_type === 'budget').map((a) => apiRoute<BudgetPeriod[]>('GET', `/allocations/${a.id}/periods`, [])),
  apiRoute<QuickBalances>('GET', '/dashboard/quick-balances', data.quickBalances),
  apiRoute<DashboardSnapshot>('GET', '/dashboard/snapshot', data.snapshot),
  apiRoute<DashboardComparison>('GET', '/dashboard/comparison', noHistoryComparison(data.snapshot)),
  timelineRoute((q) => ofAccount(data, q.get('account_id'))),
  apiRoute<Tag[]>('GET', '/tags/', data.tags),
  apiRoute<TransactionSummary>('GET', '/transactions/summary/period', data.summary),
  apiRoute<Category[]>('GET', '/categories/', data.categories),
  queryRoute<PaginatedResponse<BudgetEntry>>('GET', '/budget-entries/', (q) => budgetEntriesFor(data, q)),
  apiRoute<InstallmentPlans>('GET', '/budget-entries/installment-plans', { items: data.installmentPlans, auto_post_scheduled: true, today: data.today }),
  apiRoute<UpcomingOccurrences>('GET', '/budget-entries/upcoming-occurrences', {
    items: data.occurrences,
    total: data.occurrences.length,
    auto_post_scheduled: true,
  }),
  queryRoute<PaginatedResponse<Transaction>>('GET', '/transactions/', (q) => transactionsFor(data, q)),
  queryRoute<ScheduledList>('GET', '/transactions/scheduled', (q) => scheduledFor(data, q)),
  apiRoute<{ items: DescriptionSuggestion[] }>('GET', '/transactions/description-suggestions', { items: [] }),
  apiRoute<DashboardDue>('GET', '/dashboard/due', data.due),
  apiRoute<{ items: CardCredit[] }>('GET', '/cards/credit', { items: [] }),
  apiRoute<MinimumDuePreset[]>('GET', '/accounts/minimum-due-presets', [minimumDuePreset]),
  apiRoute<HouseholdView[]>('GET', '/household/', []),
  apiRoute<ReceivedShare[]>('GET', '/shares/received', []),
  apiRoute<ReceivedHouseholdShare[]>('GET', '/shares/received/household', []),
  apiRoute<HouseholdShares>('GET', '/tags/household/shares', { tag_id: householdTag.id, shares: [] }),
]

/**
 * `GET /transactions/summary/period` answered for the window asked (`start_date` and `end_date`, by Manila day), from
 * the variant's rows, so the dashboard's week, month and year each read their own totals. `householdRoutes` answers
 * every window with the month's summary; a spec that switches the period adds this route after it.
 */
export const periodSummaryRoute = (data: HouseholdData = household): ApiRoute =>
  queryRoute<TransactionSummary>('GET', '/transactions/summary/period', (q) => {
    only(q, ['start_date', 'end_date'])
    // A bound left out is open on that side.
    const start = q.get('start_date')?.slice(0, 10) ?? '0000-01-01'
    const end = q.get('end_date')?.slice(0, 10) ?? '9999-12-31'
    return periodSummaryFor(data, start, end)
  })

/** The variant's period summary for the days `start` to `end` (inclusive, `YYYY-MM-DD`), as `periodSummaryRoute` answers. */
export const periodSummaryFor = (data: HouseholdData, start: string, end: string): TransactionSummary =>
  summaryOf(data.transactions, data.categories, start, end)

/** The projection `withProjection` adds: the rest of March, the two payrolls in and the HMO add-on out. */
export const PROJECTION = { income: 82500, expenses: 1450 } as const

/**
 * The variant with the snapshot's projection filled in: month 0 runs from today to 1 April, opening at available cash,
 * with `PROJECTION`'s income and spending. The built variants leave the projection empty.
 */
export const withProjection = (data: HouseholdData): HouseholdData => {
  const { snapshot } = data
  const opening = snapshot.balances.by_currency[0].available_cash
  const net = round2(PROJECTION.income - PROJECTION.expenses)
  const closing = round2(opening + net)
  const figures = {
    opening_balance: opening,
    income: PROJECTION.income,
    expenses: PROJECTION.expenses,
    unposted_expenses: 0,
    statement_payables: 0,
    net,
    closing_balance: closing,
    by_account: [],
    unassigned_closing: 0,
    overflow_moves: [],
  }
  const period: ForecastPeriod = {
    period_label: 'March 2026',
    period_start: `${data.today}T00:00:00`,
    period_end: '2026-04-01T00:00:00',
    ...figures,
    by_currency: [{ currency: 'PHP', ...figures, moved_in: 0, moved_out: 0, loan_payables: 0 }],
  }
  return { ...data, snapshot: { ...snapshot, forecast_next_3_months: [period] } }
}

/**
 * The variant whose snapshot carries exchange-rate facts, so the dashboard shows its FX notice: one row with no stored
 * rate (the unconverted banner) and the day's dollar rate (the attribution line). Only the snapshot changes.
 */
export const withFxNotice = (data: HouseholdData): HouseholdData => ({
  ...data,
  snapshot: {
    ...data.snapshot,
    fx: {
      rates: [{ base: 'USD', quote: 'PHP', rate: 58, as_of: data.today, source: 'currency-api', stale: false }],
      unconverted_count: 1,
    },
  },
})

/** The Allocations Wishlist tab's calls, for a household with nothing on its wishlist yet. */
export const wishlistRoutes = (data: HouseholdData = household): ApiRoute[] => [
  apiRoute<WishlistItem[]>('GET', '/wishlist/', []),
  apiRoute<WishlistPlan>('GET', '/wishlist/plan', { monthly_disposable: data.snapshot.monthly_summary.monthly_disposable, savings_rate: 0, items: [], installments: [] }),
]

/** A variant whose user has pinned the payroll account as their main account (the Forecast's "Main" scope). */
export const withMainAccount = (data: HouseholdData): HouseholdData => ({ ...data, user: { ...data.user, main_account_id: payroll.id } })

/** The timeline of the account asked for alone, as the server names it: in the account's own currency and no other. The figures stay the same. */
export function ofAccount({ timeline, accounts }: HouseholdData, id: string | null): CashflowTimeline {
  if (id === null) return timeline
  const account = accounts.find((a) => a.id === Number(id))
  if (!account) throw new Error(`no such account: ${id}`)
  const { currency } = account
  const row = timeline.by_currency.find((r) => r.currency === currency)
  if (!row) throw new Error(`the timeline has no figures in ${currency}`)
  const { opening_balance, lowest_balance, trough_date, closing_balance, shortfall, shortfalls, by_account, events, account_shortfalls, overflow_moves } = row
  const figures = { opening_balance, lowest_balance, trough_date, closing_balance, shortfall, shortfalls, by_account, events, account_shortfalls, overflow_moves }
  return { ...timeline, ...figures, by_currency: [row], currencies: [currency], account: { account_id: account.id, account_name: account.name, currency } }
}

/** A variant where account `accountId` holds `balance`, in the accounts list and its quick-balance tile. */
export const withBalance = (data: HouseholdData, accountId: number, balance: number): HouseholdData => {
  const accounts = data.accounts.map((a) => (a.id === accountId ? { ...a, balance } : a))
  return { ...data, accounts, quickBalances: quickBalancesFor(accounts) }
}

/**
 * Quick-balance figures that must read as an unsigned zero. A debit tile prints its balance and a card tile prints Owed,
 * the negated balance, so `input` is the number the amount formatter is given: a card at 0 owes a computed `-0`, which
 * JSON cannot carry from the API.
 */
export const ZERO_FIGURE_CASES: readonly { name: string; accountId: number; line: 'balance' | 'owed'; balance: number; input: string }[] = [
  { name: 'zero', accountId: payroll.id, line: 'balance', balance: 0, input: '0' },
  { name: 'computed negative zero', accountId: card.id, line: 'owed', balance: 0, input: '-0' },
  { name: 'under half a centavo', accountId: card.id, line: 'owed', balance: -0.004, input: '0.004' },
  { name: 'under half a centavo below zero', accountId: card.id, line: 'owed', balance: 0.004, input: '-0.004' },
]

/**
 * Two Household-tagged rows on the joint account whose amount is zero (a voided expense and a voided refund), for the
 * zero-sign specs. Defined after every other module-level row, so no other row's id moves.
 */
const zeroRows: FullTransaction[] = [
  tx('2026-03-11', 'Voided palengke run', 0, joint, 22, 'debit', { tags: [householdTag] }),
  tx('2026-03-11', 'Voided refund', 0, joint, 30, 'credit', { tags: [householdTag] }),
]
/** The zero rows `withZeroRows` adds: what each is called, its type and its account. */
export const ZERO_ROWS: readonly { description: string; type: FullTransaction['transaction_type']; accountId: number }[] = zeroRows.map((t) => ({
  description: t.description ?? '',
  type: t.transaction_type,
  accountId: t.account_id,
}))
/** A variant with the zero rows on the joint account (Transactions, the account page and the Household view list them). */
export const withZeroRows = (data: HouseholdData): HouseholdData => ({ ...data, transactions: [...zeroRows, ...data.transactions] })

/** The card's returned purchase and dollar refund on its closed statement (`cardStatements`): credits, so negative. */
export const STATEMENT_REFUNDS = { pesos: -1250, dollars: -40, dollarsInPesos: -2320 } as const
/**
 * `GET /accounts/{card}/statements` for the owner: the closed 20 February statement, whose two charges, returned
 * purchase and converted dollar refund add up to its amount due.
 */
export const cardStatements: CardStatements = {
  view: 'full',
  account_id: card.id,
  name: card.name,
  currency: 'PHP',
  statements: [
    {
      close_date: cardStatement.close_date,
      due_date: cardStatement.due_date,
      amount_due: CLOSED_STATEMENT,
      currency: 'PHP',
      status: 'open',
      statement_balance: CLOSED_STATEMENT,
      lines: [
        { date: '2026-02-03T00:00:00', display_description: "Rustan's Makati", amount: 9560.55, transaction_id: 901 },
        { date: '2026-02-07T00:00:00', display_description: 'Uniqlo Glorietta', amount: 6490, transaction_id: 902 },
        { date: '2026-02-09T00:00:00', display_description: 'Uniqlo Glorietta return', amount: STATEMENT_REFUNDS.pesos, transaction_id: 903 },
        {
          date: '2026-02-14T00:00:00',
          display_description: 'Klook refund',
          amount: STATEMENT_REFUNDS.dollarsInPesos,
          transaction_id: 904,
          estimated: true,
          original_amount: STATEMENT_REFUNDS.dollars,
          original_currency: 'USD',
          rate: 58,
          rate_as_of: '2026-02-14',
          rate_stale: false,
        },
      ],
      unconverted_lines: [],
    },
  ],
}

/** The name of the zero-amount forecast event `withZeroTimelineEvent` adds. */
export const ZERO_EVENT_NAME = 'Maynilad bill adjustment'
/**
 * A variant whose forecast has one more payroll event on 27 March whose amount is zero (a bill adjusted to nothing):
 * the running balance carries over from the event before it.
 */
export const withZeroTimelineEvent = (data: HouseholdData): HouseholdData => {
  const add = (events: CashflowTimeline['events']): CashflowTimeline['events'] => {
    const at = events.findIndex((e) => e.date > '2026-03-27')
    const before = at > 0 ? events[at - 1].running_balance : data.timeline.opening_balance
    const zero: CashflowTimelineEvent = {
      date: '2026-03-27',
      name: ZERO_EVENT_NAME,
      amount: 0,
      type: 'expense',
      source: 'budget_entry',
      source_id: mayniladEntry.id,
      event_id: `be-${mayniladEntry.id}-adjusted`,
      currency: 'PHP',
      accounts: [{ account_id: payroll.id, account_name: payroll.name, amount: 0, currency: 'PHP' }],
      running_balance: before,
    }
    return at < 0 ? [...events, zero] : [...events.slice(0, at), zero, ...events.slice(at)]
  }
  const { timeline } = data
  return {
    ...data,
    timeline: { ...timeline, events: add(timeline.events), by_currency: timeline.by_currency.map((row) => ({ ...row, events: add(row.events) })) },
  }
}

/**
 * A variant whose cash-flow timeline also holds dollars: a USD row with an opening balance and no events, so the
 * Forecast offers its currency control. Every other answer is the variant's own.
 */
export const withDollarTimeline = (data: HouseholdData): HouseholdData => {
  const { by_currency, currencies } = data.timeline
  const peso = by_currency[0]
  return {
    ...data,
    timeline: {
      ...data.timeline,
      currencies: [...currencies, 'USD'],
      by_currency: [
        ...by_currency,
        {
          ...peso,
          currency: 'USD',
          opening_balance: 1250,
          lowest_balance: 1250,
          trough_date: data.today,
          closing_balance: 1250,
          by_account: [{ account_id: 31, account_name: 'Dollar savings', opening_balance: 1250, closing_balance: 1250, currency: 'USD' }],
          events: [],
        },
      ],
    },
  }
}

/**
 * The caller's own Household view (`GET /household/` and the four tabs' calls) for `data`: the accounts and
 * transactions tagged Household, this month's recorded totals from those transactions, and the upcoming items of
 * Household-tagged recurring entries.
 */
export const householdViewRoutes = (data: HouseholdData = household): ApiRoute[] => {
  const sharer = { id: data.user.id, name: 'Mara S.' }
  const tagged = data.transactions.filter((t) => t.view !== 'limited' && t.tags.some((tag) => tag.id === householdTag.id))
  const accountIds = new Set(tagged.map((t) => (t.view === 'limited' ? -1 : t.account_id)))
  const taggedEntries = new Set(data.entries.filter((e) => e.view !== 'limited' && e.tags.some((tag) => tag.id === householdTag.id)).map((e) => e.id))
  const upcomingItems = data.upcoming.filter((u) => u.source_id !== undefined && u.source_id !== null && taggedEntries.has(u.source_id))
  const month = data.today.slice(0, 7)
  const inMonth = tagged.filter((t) => t.view !== 'limited' && t.transaction_date.slice(0, 7) === month)
  const total = (type: Transaction['transaction_type']): number => round2(inMonth.filter((t) => t.transaction_type === type).reduce((sum, t) => sum + t.amount, 0))
  const monthRow = {
    month,
    kind: 'recorded' as const,
    currencies: [{ currency: 'PHP' as const, income: total('credit'), expense: total('debit'), fees: 0, moved_in: 0, moved_out: 0, paid_from_other_accounts: 0 }],
  }
  const views: HouseholdView[] = [{ sharer_id: sharer.id, sharer_name: sharer.name, is_self: true }]
  const base = `/household/${sharer.id}`
  return [
    apiRoute<HouseholdView[]>('GET', '/household/', views),
    apiRoute<HouseholdDashboard>('GET', `${base}/dashboard`, {
      sharer,
      accounts: data.accounts.filter((a) => accountIds.has(a.id)),
      month: monthRow,
      upcoming: upcomingItems,
    }),
    queryRoute<HouseholdTransactions>('GET', `${base}/transactions`, (q) => {
      only(q, ['start_date', 'end_date', 'limit', 'offset'])
      return pageFor(tagged, q)
    }),
    queryRoute<HouseholdUpcoming>('GET', `${base}/upcoming`, (q) => {
      only(q, ['days'])
      return { sharer, items: upcomingItems, days: Number(q.get('days') ?? 30) }
    }),
    queryRoute<HouseholdMonthly>('GET', `${base}/monthly`, (q) => {
      only(q, ['from', 'to'])
      return { sharer, from: q.get('from') ?? month, to: q.get('to') ?? month, months: [monthRow] }
    }),
  ]
}

/**
 * The account Mara fills in on Add account in the selection specs: every field moved off its default (a savings
 * account in dollars, a spending wallet, one tag, a balance and a note), so a later change to one control can be
 * checked against the rest.
 */
export const newAccountInput = {
  name: 'Maya savings',
  account_type: 'savings',
  is_spending_wallet: true,
  currency: 'USD',
  balance: 1500,
  description: 'Rainy-day buffer',
  tag_ids: [tripTag.id],
} as const satisfies AccountInput

/** What `POST /accounts/` answers for `sent`: the new account, owned by the household's user, its tags resolved. */
export const createdAccount = (data: HouseholdData, id: number, sent: AccountInput): Account =>
  acct({
    id,
    name: sent.name ?? '',
    account_type: sent.account_type ?? 'checking',
    balance: sent.balance ?? 0,
    currency: sent.currency ?? 'PHP',
    is_active: sent.is_active ?? true,
    is_spending_wallet: sent.is_spending_wallet,
    description: sent.description,
    tags: data.tags.filter((t) => sent.tag_ids?.includes(t.id)),
    owner_id: data.user.id,
    created_at: `${data.today}T02:00:00`,
  })

/** `POST /accounts/` answering each create in turn with the next of `created` (201), the last one repeating. */
export const createAccountRoute = (created: Account[]): ApiRoute =>
  sequenceRoute<Account>('POST', '/accounts/', created.map((body) => ({ body, status: 201 })))

/**
 * The creates the Add transaction, Add recurring entry and allocation dialogs send, answered with a record built
 * from the variant's own accounts (201). The specs read what was sent from the mock's captured bodies.
 */
export const householdCreateRoutes = (data: HouseholdData): ApiRoute[] => {
  const account = data.accounts[0]
  const sentTransaction: TransactionInput = { description: 'New transaction', amount: 1, account_id: account.id, transaction_type: 'debit' }
  const sentEntry: BudgetEntryInput = { name: 'New recurring entry', amount: 1, account_id: account.id, entry_type: 'expense' }
  return [
    apiRoute<Transaction>('POST', '/transactions/', tx(data.today, sentTransaction.description ?? '', sentTransaction.amount ?? 0, account, 22), 201),
    apiRoute<BudgetEntry>('POST', '/budget-entries/', entry(sentEntry.name ?? '', 'expense', sentEntry.amount ?? 0, data.today, account), 201),
    apiRoute<Allocation>('POST', '/allocations/', alloc({ id: 69, name: 'New allocation', allocation_type: 'budget', current_amount: 0, account_id: account.id }), 201),
  ]
}

/**
 * A variant that also holds dollars: the snapshot lists USD with a $1,250.00 balance, and this month's summary has
 * a USD row with one $86.40 Dining out expense, so the dashboard and the spending breakdown offer a currency control.
 */
export const withDollars = (data: HouseholdData): HouseholdData => {
  const { snapshot, summary } = data
  const dining = { income: 0, expenses: 86.4 }
  return {
    ...data,
    snapshot: {
      ...snapshot,
      currencies: [...snapshot.currencies, 'USD'],
      balances: { ...snapshot.balances, by_currency: [...snapshot.balances.by_currency, { currency: 'USD', total: 1250, available_cash: 1250, liquidity: 1250 }] },
      monthly_summary: {
        ...snapshot.monthly_summary,
        by_currency: [
          ...snapshot.monthly_summary.by_currency,
          { currency: 'USD', monthly_income: 0, monthly_expenses: 0, moved_in: 0, moved_out: 0, monthly_disposable: 0 },
        ],
      },
    },
    summary: {
      ...summary,
      by_currency: [
        ...summary.by_currency,
        {
          currency: 'USD',
          total_income: 0,
          total_expenses: dining.expenses,
          moved_in: 0,
          moved_out: 0,
          net_flow: -dining.expenses,
          transaction_count: 1,
          category_breakdown: { 'Dining out': dining },
        },
      ],
    },
  }
}

/**
 * A variant in five currencies (PHP, USD, EUR, GBP, JPY): the dollar variant plus empty euro, pound and yen rows, so
 * the dashboard's currency control has five choices.
 */
export const withFiveCurrencies = (data: HouseholdData): HouseholdData => {
  const dollars = withDollars(data)
  const extra = ['EUR', 'GBP', 'JPY'] as const
  const { snapshot } = dollars
  return {
    ...dollars,
    snapshot: {
      ...snapshot,
      currencies: [...snapshot.currencies, ...extra],
      balances: { ...snapshot.balances, by_currency: [...snapshot.balances.by_currency, ...extra.map((currency) => ({ currency, total: 0, available_cash: 0, liquidity: 0 }))] },
      monthly_summary: {
        ...snapshot.monthly_summary,
        by_currency: [
          ...snapshot.monthly_summary.by_currency,
          ...extra.map((currency) => ({ currency, monthly_income: 0, monthly_expenses: 0, moved_in: 0, moved_out: 0, monthly_disposable: 0 })),
        ],
      },
    },
  }
}

/** The GCash rows the account-history variant adds: one jeepney top-up a day, 2 to 27 January. */
const GCASH_HISTORY_DAYS = 26

/**
 * A variant whose GCash account has 30 rows, two pages of the account page's 25: its four March and February rows
 * and 26 January top-ups, the oldest "GCash top-up, 2 January".
 */
export const withAccountHistory = (data: HouseholdData): HouseholdData => {
  const older = Array.from({ length: GCASH_HISTORY_DAYS }, (_, i) => {
    const day = GCASH_HISTORY_DAYS + 1 - i
    return tx(`2026-01-${String(day).padStart(2, '0')}`, `GCash top-up, ${day} January`, 500, gcash, 25)
  })
  return { ...data, transactions: [...data.transactions, ...older] }
}

/** `GET /accounts/{id}` for every account in `data`, as the account page asks it. */
export const allAccountDetailRoutes = (data: HouseholdData): ApiRoute[] => data.accounts.map((a) => apiRoute<Account>('GET', `/accounts/${a.id}`, a))

const plan = (entryId: number, name: string, nextCharge: string, paymentsLeft: number, paymentsTotal: number): InstallmentPlan => ({
  view: 'full',
  entry_id: entryId,
  name,
  account_name: card.name,
  amount: 2500,
  remaining_total: 2500 * paymentsLeft,
  currency: 'PHP',
  next_charge: nextCharge,
  effective_date: nextCharge,
  missed: 0,
  payments_left: paymentsLeft,
  payments_total: paymentsTotal,
  can_mark_paid: true,
  auto_post: null,
  block_reason: null,
  can_review: false,
  recordable: false,
})

/** STU-687: `withNothingDue` plus one installment plan, so only the Due card's Installments tab lists anything. */
export const withOnlyInstallments = (data: HouseholdData): HouseholdData => ({
  ...withNothingDue(data),
  installmentPlans: [plan(795, 'Refrigerator, 12 months', '2026-03-20', 8, 12)],
})

/**
 * A variant with more than a page (three rows) in every Due card tab: three more overdue payables, four rows not
 * posted yet, two more subscriptions and four installment plans.
 */
export const withLongDueLists = (data: HouseholdData): HouseholdData => {
  const overdue = (name: string, original: string, amount: number): Payable =>
    payable({ due_date: data.today, original_date: original, overdue: true, name, amount, source: 'budget_entry', source_id: hmoEntry.id, occurrence_date: original, settlement: 'manual', can_mark_paid: true, kind: 'cash' })
  const morePayables = [overdue('Condo dues', '2026-03-02', 3200), overdue('Pag-IBIG contribution', '2026-03-05', 200), overdue('SSS contribution', '2026-03-06', 1350)]
  const unposted = [
    tx('2026-03-12', 'Shopee order, pending', 1290, card, 22, 'debit', { is_posted: false }),
    tx('2026-03-11', 'Lazada order, pending', 845, card, 22, 'debit', { is_posted: false }),
    tx('2026-03-10', 'Foodpanda, pending', 512, card, 23, 'debit', { is_posted: false }),
    tx('2026-03-09', 'Grab Food, pending', 388, card, 23, 'debit', { is_posted: false }),
  ]
  const youtube = entry('YouTube Premium', 'expense', 189, '2026-03-16', card, { anchor_day: 16, kind: 'subscription' })
  const icloud = entry('iCloud+ 200GB', 'expense', 149, '2026-03-22', card, { anchor_day: 22, kind: 'subscription' })
  const subscriptions = [...data.due.subscription_occurrences.items, occurrence(youtube, '2026-03-16', card), occurrence(icloud, '2026-03-22', card)]
  return {
    ...data,
    due: {
      ...data.due,
      payables: [...data.due.payables, ...morePayables],
      unposted: { items: unposted, total: unposted.length, page: 1, page_size: 50, has_more: false },
      subscription_occurrences: { ...data.due.subscription_occurrences, items: subscriptions, total: subscriptions.length },
    },
    installmentPlans: [
      plan(791, 'iPhone 16, 24 months', '2026-03-15', 18, 24),
      plan(792, 'Aircon, 12 months', '2026-03-18', 7, 12),
      plan(793, 'Washing machine, 6 months', '2026-03-25', 3, 6),
      plan(794, 'Sofa, 12 months', '2026-04-02', 9, 12),
    ],
  }
}

/**
 * What the account detail page (`/accounts/:id`) asks for, answered from `data`: the account, its transactions
 * (`transactionsFor` filters them by `account_ids`) and, for a credit card, an empty credit panel.
 */
export const accountDetailRoutes = (data: HouseholdData, accountId: number): ApiRoute[] => {
  const account = data.accounts.find((a) => a.id === accountId)
  if (!account) throw new Error(`no account ${accountId} in the fixture`)
  const credit: CardCreditDetail = {
    account_id: account.id,
    name: account.name,
    currency: 'PHP',
    credit: null,
    rule: null,
    statements: [],
    open_cycle: null,
    unposted: null,
  }
  return [
    apiRoute<Account>('GET', `/accounts/${accountId}`, account),
    apiRoute<CardCreditDetail>('GET', `/cards/${accountId}/credit`, credit),
    // The page of a card lists its statements (STU-995).
    ...(account.account_type === 'credit'
      ? [apiRoute<CardStatements>('GET', `/accounts/${accountId}/statements`, { ...cardStatements, account_id: accountId, name: account.name, statements: [] })]
      : []),
  ]
}

/**
 * What the Mark paid dialog asks for when it opens on a recurring entry (`GET /budget-entries/{id}/occurrences`):
 * the entry's unrecorded occurrences from `data.occurrences`, none of them due yet.
 */
export const entryOccurrencesRoute = (data: HouseholdData, entryId: number): ApiRoute => {
  const entry = data.entries.find((e) => e.id === entryId)
  if (!entry || entry.view === 'limited') throw new Error(`no full recurring entry ${entryId} in the fixture`)
  const listed: EntryOccurrences = {
    entry_id: entryId,
    today: data.today,
    capped: false,
    kind: entry.kind ?? null,
    due_unposted: 0,
    omitted: 0,
    occurrences: data.occurrences
      .filter((o) => o.entry_id === entryId)
      .map((o) => ({ occurrence_date: o.occurrence_date, effective_date: o.effective_date, due: false, linked: null, skipped_before: 0 })),
  }
  return apiRoute<EntryOccurrences>('GET', `/budget-entries/${entryId}/occurrences`, listed)
}

/**
 * The lookups the Due card's and Recurring tab's dialogs make when they open, answered from `data`: each full
 * recurring entry (`GET /budget-entries/{id}`, for Mark paid) with the occurrence it was opened for listed as due and
 * unrecorded (`.../occurrences?include=`), each account for its page, and each credit card's detail for Pay and for its
 * page (no limit, no closed statements).
 */
export const householdDialogRoutes = (data: HouseholdData): ApiRoute[] => [
  ...data.entries
    .filter((e) => e.view !== 'limited')
    .flatMap((e) => [
      apiRoute<BudgetEntry>('GET', `/budget-entries/${e.id}`, e),
      queryRoute<EntryOccurrences>('GET', `/budget-entries/${e.id}/occurrences`, (q) => {
        only(q, ['include'])
        const day = q.get('include') ?? data.today
        return {
          entry_id: e.id,
          today: data.today,
          capped: false,
          kind: e.kind ?? null,
          due_unposted: 0,
          oldest_due: null,
          latest_due: null,
          oldest_unrecorded: day,
          omitted: 0,
          occurrences: [{ occurrence_date: day, effective_date: day, due: day <= data.today, linked: null, skipped_before: 0, omitted_before: 0 }],
        }
      }),
    ]),
  ...data.accounts.flatMap((a) => accountDetailRoutes(data, a.id).filter((r) => a.account_type === 'credit' || r.path === `/accounts/${a.id}`)),
]

/**
 * The saves the action dialogs send, each answered as the API would (200) from `data`: a transaction or account
 * update returns the record, a Mark paid or Charged (`.../materialize`) returns the recorded transaction, a forced
 * date on a payable's occurrence returns that date, and an account's shares list only its owner. Opening an account
 * (`GET /accounts/{id}`) returns it.
 */
/** The person the share dialog's lookup finds. */
export const SHARE_MATCH: UserMatch = { id: 3, display_name: 'Lia M.' }

/** The share `POST /accounts/{id}/shares` answers for Lia, the person the lookup finds. */
export const sharedWithMatch = (data: HouseholdData, account: Account): AccountShare => ({
  id: 400 + account.id,
  account_id: account.id,
  user_id: SHARE_MATCH.id,
  display_name: SHARE_MATCH.display_name,
  role: 'viewer',
  created_at: `${data.today}T09:00:00Z`,
})

/** `GET /accounts/{id}/shares`: Jun can edit, so the share dialog lists a person it can remove, then any `added`. */
export const accountSharesRoute = (data: HouseholdData, account: Account, added: AccountShare[] = []): ApiRoute =>
  apiRoute<AccountShares>('GET', `/accounts/${account.id}/shares`, {
    account_id: account.id,
    owner: { user_id: data.user.id, display_name: `${data.user.first_name} ${data.user.last_name}`, role: 'owner' },
    shares: [{ id: 300 + account.id, account_id: account.id, user_id: 2, display_name: 'Jun R.', role: 'editor', created_at: '2026-02-01T09:00:00Z' }, ...added],
  })

export const householdSaveRoutes = (data: HouseholdData): ApiRoute[] => [
  ...data.transactions.filter((t) => t.view !== 'limited').map((t) => apiRoute<Transaction>('PUT', `/transactions/${t.id}`, t)),
  ...data.accounts.flatMap((a) => [
    apiRoute<Account>('GET', `/accounts/${a.id}`, a),
    apiRoute<Account>('PUT', `/accounts/${a.id}`, a),
    accountSharesRoute(data, a),
  ]),
  ...data.accounts.map((a) => apiRoute<AccountShare>('POST', `/accounts/${a.id}/shares`, sharedWithMatch(data, a), 201)),
  // The share dialog's lookup finds one person by exact email.
  queryRoute<UserMatch>('GET', '/users/lookup', (q) => {
    only(q, ['email'])
    return SHARE_MATCH
  }),
  ...data.allocations.map((a) => apiRoute<Allocation>('PUT', `/allocations/${a.id}`, a)),
  apiRoute<QuickBalances>('PUT', '/dashboard/quick-balances', data.quickBalances),
  // Add transaction with a repeat or an installment: the first payment and its recurring entry, on the card.
  apiRoute<RepeatingCreated>('POST', '/transactions/repeating', { transaction: tx(data.today, 'New installment', 2000, card, 0), entry: entry('New installment', 'expense', 2000, data.today, card) }, 201),
  apiRoute<Category>('POST', '/categories/', { id: 90, name: 'New category', is_expense: true, kind: 'expense', is_active: true, created_at: `${data.today}T09:00:00Z` }, 201),
  apiRoute<Tag>('POST', '/tags/', { id: 90, name: 'New tag', color: '#5B7553', is_system: false, ...LONG_LIVED_TAG_FIELDS, created_at: `${data.today}T09:00:00Z` }, 201),
  // Settings' category and tag Update.
  ...data.categories.map((c) => apiRoute<Category>('PUT', `/categories/${c.id}`, c)),
  ...data.tags.map((t) => apiRoute<Tag>('PUT', `/tags/${t.id}`, t)),
  // Settings' two exports; the browser saves whatever comes back.
  apiRoute<Record<string, never>>('GET', '/data/export.json', {}),
  apiRoute<Record<string, never>>('GET', '/data/export.csv', {}),
  ...data.entries.flatMap((e) => {
    if (e.view === 'limited') return []
    const account = data.accounts.find((a) => a.id === e.account_id)
    if (!account) return []
    return [apiRoute<Transaction>('POST', `/budget-entries/${e.id}/materialize`, tx(data.today, e.name, e.amount, account, 0), 201)]
  }),
  ...data.payables.flatMap((p) =>
    p.source === 'budget_entry' && p.occurrence_date
      ? [apiRoute<ForcedDateResult>('PUT', `/budget-entries/${p.source_id}/occurrences/${p.occurrence_date}/date`, { occurrence_date: p.occurrence_date, effective_date: p.due_date })]
      : [],
  ),
]

/**
 * Signs in as the household's user, freezes the clock on `HOUSEHOLD_NOW` and fakes the API
 * with `householdRoutes(data)`.
 */
export async function mockHousehold(page: Page, data: HouseholdData = household): Promise<ApiMock> {
  await page.clock.setFixedTime(HOUSEHOLD_NOW)
  await signedIn(page, data.user)
  return mockApi(page, householdRoutes(data))
}

/** A tag whose name is too long for the phone's closed tag filter (STU-743). */
export const LONG_TAG: Tag = { id: 43, name: 'Japan trip 2027 with the whole family and cousins', color: '#a35f2a', is_system: false, ...LONG_LIVED_TAG_FIELDS, created_at: '2025-06-01T00:00:00' }

/** The household with `LONG_TAG` among its tags. */
export const withLongTag = (data: HouseholdData): HouseholdData => ({ ...data, tags: [...data.tags, LONG_TAG] })

/** STU-683: the transaction `withTagOverflow` adds, for the specs that find its row. */
export const TAG_OVERFLOW = { id: 9401, description: 'Divisoria haul for the reunion' } as const

/**
 * STU-683: the household plus one transaction on the newest day carrying more tags than a title line holds on a
 * desktop or a phone (the household's two, every old swatch tag and `LONG_TAG`), so its row draws the "+N" tag button.
 */
export const withTagOverflow = (data: HouseholdData): HouseholdData => {
  const extra = [...legacyTags, LONG_TAG].filter((t) => !data.tags.some((d) => d.id === t.id))
  const overflow = tx(data.today, TAG_OVERFLOW.description, 1850, cash, 22, 'debit', { id: TAG_OVERFLOW.id, tags: [...data.tags, ...extra] })
  return { ...data, tags: [...data.tags, ...extra], transactions: [overflow, ...data.transactions] }
}

/** Two wishlist items, neither bought: a laptop for work and a rice cooker. */
export const householdWishlist: WishlistItem[] = [
  { id: 801, user_id: householdUser.id, name: 'Work laptop', estimated_cost: 65000, currency: 'PHP', priority: 'high', notes: 'For freelance work', target_date: '2026-06-30', is_purchased: false, payment_plan: 'full', created_at: '2026-02-01T09:00:00Z' },
  { id: 802, user_id: householdUser.id, name: 'Rice cooker', estimated_cost: 3500, currency: 'PHP', priority: 'medium', is_purchased: false, payment_plan: 'full', created_at: '2026-02-10T09:00:00Z' },
]

/**
 * The "Pay from" select's option texts for the household, in the order the add dialog lists them (STU-780: the accounts
 * the caller can add records to, never a loan, grouped by type, as `Name (CUR)`). The specs that compare the page with a
 * baseline recorded before the field existed subtract exactly this text.
 */
export const WISHLIST_PAY_FROM_OPTIONS: readonly string[] = [
  'BPI Payroll (PHP)',
  'Metrobank Savings (PHP)',
  'HSBC Red Mastercard (PHP)',
  'GCash (PHP)',
  'Cash on hand (PHP)',
  // Shared with the caller as an editor, so it is offered too, after the caller's own (the "Shared" section).
  'BDO Joint household (PHP)',
]

/**
 * A full-payment item's outlook: the item's price in its first month against a monthly disposable income that
 * covers it, and a card limit that does too.
 */
export const wishlistOutlookFor = (item: WishlistItem): WishlistOutlook => ({
  item_id: item.id,
  currency: item.currency,
  payment_plan: item.payment_plan,
  estimated_cost: item.estimated_cost,
  months: [],
  disposable_check: { status: 'fits', currency: item.currency, amount: item.estimated_cost, monthly_disposable: 90000, after_purchase: 90000 - item.estimated_cost },
})

/**
 * The wishlist tab's reads and writes, answered from `items`: the list (with or without bought items), the plan,
 * and each item's update and delete.
 */
export const householdWishlistRoutes = (items: WishlistItem[] = householdWishlist): ApiRoute[] => [
  queryRoute<WishlistItem[]>('GET', '/wishlist/', (q) => {
    only(q, ['is_purchased'])
    const purchased = q.get('is_purchased')
    return purchased === null ? items : items.filter((i) => String(i.is_purchased) === purchased)
  }),
  apiRoute<WishlistPlan>('GET', '/wishlist/plan', { monthly_disposable: 0, savings_rate: 0, items: [], installments: [] }),
  apiRoute<WishlistItem>('POST', '/wishlist/', { id: 803, user_id: householdUser.id, name: 'New item', estimated_cost: 1, currency: 'PHP', priority: 'medium', is_purchased: false, payment_plan: 'full', created_at: '2026-03-12T09:00:00Z' }, 201),
  ...items.map((i) => apiRoute<WishlistOutlook>('GET', `/wishlist/${i.id}/outlook`, wishlistOutlookFor(i))),
  ...items.flatMap((i) => [apiRoute<WishlistItem>('PUT', `/wishlist/${i.id}`, { ...i, is_purchased: !i.is_purchased }), apiRoute<Record<string, never>>('DELETE', `/wishlist/${i.id}`, {})]),
]

/** The installment plan the review variant adds: a laptop on the card, ten of twelve payments left. */
export const REVIEW_PLAN_ID = 795

/** A variant whose Installments tab has one plan waiting for review, so the row offers Review. */
export const withInstallmentReview = (data: HouseholdData): HouseholdData => ({
  ...data,
  installmentPlans: [{ ...plan(REVIEW_PLAN_ID, 'Laptop, 12 months', '2026-03-20', 10, 12), auto_post: 'unreviewed', can_review: true }],
})

/** What the review dialog reads and sends for the review variant's plan: one missed month and its recording. */
export const installmentReviewRoutes = (): ApiRoute[] => [
  apiRoute<InstallmentReview>('GET', `/budget-entries/${REVIEW_PLAN_ID}/auto-post-review`, {
    entry_id: REVIEW_PLAN_ID,
    name: 'Laptop, 12 months',
    account_name: card.name,
    currency: 'PHP',
    amount: 2500,
    reviewed: false,
    auto_post_enabled: false,
    block: null,
    missed: [{ occurrence_date: '2026-02-20', linked: null }],
    candidates: [],
    remaining_after: 9,
    envelope: null,
    past_cycles: false,
    entry_version: null,
    review_token: `review-${REVIEW_PLAN_ID}`,
  }),
  apiRoute<InstallmentReviewResult>('POST', `/budget-entries/${REVIEW_PLAN_ID}/auto-post-review`, {
    replayed: false,
    reviewed: true,
    auto_post_enabled: true,
    next_occurrence: '2026-03-20',
    max_occurrences: 12,
    outcomes: [{ occurrence_date: '2026-02-20', outcome: 'recorded' }],
  }),
]

/**
 * Records as the lists return them once a save has landed, for the button spec, which reads the row a save
 * produced: a debit on `accountId` dated today, a monthly expense due today, and an allocation.
 */
export const savedTransaction = (data: HouseholdData, id: number, description: string, amount: number, accountId: number): Transaction => {
  const account = data.accounts.find((a) => a.id === accountId)
  if (!account) throw new Error(`no account ${accountId}`)
  return tx(data.today, description, amount, account, 0, 'debit', { id, category_id: undefined })
}
export const savedEntry = (data: HouseholdData, id: number, name: string, amount: number, accountId: number): BudgetEntry => {
  const account = data.accounts.find((a) => a.id === accountId)
  if (!account) throw new Error(`no account ${accountId}`)
  return entry(name, 'expense', amount, data.today, account, { id })
}
export const savedAllocation = alloc

/** The bill `withShortfalls` cannot cover: the rent on 1 April, which leaves the payroll account short. */
export const SHORTFALL_BILL = { date: '2026-04-01', name: 'Rent', short: 4200 } as const

/**
 * A variant whose cash-flow timeline dips below zero in pesos: one shortfall point on the rent's day and the payroll
 * account short for it, so Home says it will run short, with its funding-shortfall line. Only the timeline
 * changes.
 */
export const withShortfalls = (data: HouseholdData): HouseholdData => {
  const shortfall: CashflowShortfall = { date: SHORTFALL_BILL.date, name: SHORTFALL_BILL.name, balance_after: -SHORTFALL_BILL.short, currency: 'PHP' }
  const accountShortfall: AccountShortfall = {
    currency: 'PHP',
    date: SHORTFALL_BILL.date,
    name: SHORTFALL_BILL.name,
    account_id: payroll.id,
    account_name: payroll.name,
    short_amount: SHORTFALL_BILL.short,
    overflow_used: 0,
  }
  const short = { shortfall: true, lowest_balance: -SHORTFALL_BILL.short, trough_date: SHORTFALL_BILL.date, shortfalls: [shortfall], account_shortfalls: [accountShortfall] }
  const { timeline } = data
  const dips = (row: CashflowTimeline['by_currency'][number]) => row.events.map((e) => (e.date === SHORTFALL_BILL.date ? { ...e, running_balance: -SHORTFALL_BILL.short } : e))
  return {
    ...data,
    timeline: { ...timeline, ...short, by_currency: timeline.by_currency.map((row) => (row.currency === 'PHP' ? { ...row, ...short, events: dips(row) } : row)) },
  }
}

/** The wishlist with a shop link on the laptop, so its row shows the external Link. */
export const householdWishlistWithLink: WishlistItem[] = householdWishlist.map((i) => (i.id === 801 ? { ...i, url: 'https://shop.example.com/work-laptop' } : i))

/** A variant where "Grab to Makati" is not posted yet, so its action dialog offers Mark as posted. */
export const withUnpostedRide = (data: HouseholdData): HouseholdData => ({
  ...data,
  transactions: data.transactions.map((t) => (t.view !== 'limited' && t.description === 'Grab to Makati' ? { ...t, is_posted: false } : t)),
})

/**
 * STU-689: the one creator-and-sharing combination the busy month lacks. Jun's name is on a row of Mara's own,
 * unshared payroll account (a share that has since ended), in Transactions and on the Recurring tab. The other three
 * combinations are in `household`: Mara's rows on her own accounts, Mara's rows on the joint account (`Yaya salary`,
 * `Palengke run`), and Jun's rows on it (`Palengke, Marikina market`, the limited entries).
 */
export const CREATOR_COMBOS = { transaction: 'Passport renewal fee', entry: 'Storage unit rental' } as const
export const withCreatorCombos = (data: HouseholdData): HouseholdData => ({
  ...data,
  transactions: [
    tx('2026-03-11', CREATOR_COMBOS.transaction, 1200, payroll, 24, 'debit', { created_by: 'Jun R.' }),
    ...data.transactions,
  ],
  entries: [
    ...data.entries,
    entry(CREATOR_COMBOS.entry, 'expense', 2200, '2026-04-12', payroll, { anchor_day: 12, kind: 'cash', settlement: 'manual', created_by: 'Jun R.' }),
  ],
})

/**
 * STU-689: one entry of each of the two Recurring sections the busy month leaves empty: a card installment (a phone
 * paid over five months, one paid) and a card-billed bill (an internet plan whose amount varies). Made-up data. Kept
 * out of `household` so the Due card, the forecast and every other spec's counts stay as they were.
 */
export const KIND_SECTION_ENTRIES = { installment: 'Phone, 5 months', bill: 'Converge Fiber' } as const
export const withInstallmentAndBill = (data: HouseholdData): HouseholdData => ({
  ...data,
  entries: [
    ...data.entries,
    entry(KIND_SECTION_ENTRIES.installment, 'expense', 3200, '2026-03-25', card, {
      anchor_day: 25,
      kind: 'installment',
      end_mode: 'after_occurrences',
      max_occurrences: 4,
      occurrences_paid: 1,
      auto_post_enabled: true,
      installment_reviewed: true,
    }),
    entry(KIND_SECTION_ENTRIES.bill, 'expense', 1699, '2026-03-28', card, { anchor_day: 28, kind: 'bill', settlement: 'manual' }),
  ],
})

/** The loan the loan variant adds: a Pag-IBIG housing loan Mara pays from payroll. */
export const housingLoan: Account = acct({
  id: 17,
  name: 'Pag-IBIG housing loan',
  account_type: 'loan',
  balance: -1180000,
  payment_account_id: payroll.id,
  loan_kind: 'home',
  loan_annual_rate: 6.5,
  loan_term_months: 240,
  loan_payment_amount: 9850,
  loan_first_payment_date: '2024-04-15',
  loan_amortization: 'reduce_term',
})

/** A variant that also holds a housing loan, so Accounts lists a loan and its action dialog shows the loan panel. */
export const withLoan = (data: HouseholdData): HouseholdData => ({ ...data, accounts: [...data.accounts, housingLoan] })

/** `GET /accounts/17/loan-schedule` for the loan variant: 23 payments made and the next three due on the 15th. */
export const loanScheduleRoute = (): ApiRoute =>
  apiRoute<LoanSchedule>('GET', `/accounts/${housingLoan.id}/loan-schedule`, {
    view: 'full',
    account_id: housingLoan.id,
    name: housingLoan.name,
    loan_kind: 'home',
    amortization: 'reduce_term',
    owed: 1180000,
    annual_rate: 6.5,
    payment_amount: 9850,
    term_months: 240,
    first_payment_date: '2024-04-15',
    payments_made: 23,
    payments_left: 217,
    next_due_date: '2026-03-15',
    proposed_split: { principal: 3460, interest: 6390 },
    settlement: null,
    payments: [],
    upcoming: [
      { number: 24, due_date: '2026-03-15', effective_date: '2026-03-15', payment: 9850, principal: 3460, interest: 6390, balance_after: 1176540 },
      { number: 25, due_date: '2026-04-15', effective_date: '2026-04-15', payment: 9850, principal: 3479, interest: 6371, balance_after: 1173061 },
      { number: 26, due_date: '2026-05-15', effective_date: '2026-05-15', payment: 9850, principal: 3498, interest: 6352, balance_after: 1169563 },
    ],
  })

/** A variant whose user has not finished onboarding, so the app opens the onboarding tour. */
export const withOnboarding = (data: HouseholdData): HouseholdData => ({ ...data, user: { ...data.user, onboarding_completed: false } })

// ─── STU-811: Due rows that open their record ────────────────────────────────────────────────────────────────────

/**
 * The ids STU-811's records use. They are explicit, and none of these records goes through `tx()` or `entry()`, so
 * the module's id counters, which other specs' ids come from, never move.
 */
export const DUE_OPEN_IDS = {
  /** An overdue pending row tied to Meralco: the Due tab's Mark posted. */
  tied: 98101,
  /** A tied pending row the caller can neither post, edit nor delete. */
  tiedReadOnly: 98102,
  /** A Netflix charge the card took today: the Due tab's Charged row with Posted. */
  charged: 98103,
  /** Charged rows the caller can post but not edit: in the card's currency (Posted queues the update straight away) and in dollars (Posted asks for the amount). */
  chargedPostOnly: 98104,
  chargedPostOnlyForeign: 98105,
  /** One-off rows in Not posted yet. */
  oneOff: 98111,
  oneOffReadOnly: 98112,
  /** Can be edited, not posted. */
  editOnly: 98113,
  /** Can be posted, not edited, in the account's currency: Mark posted queues the update straight away. */
  postOnly: 98114,
  /** Can be posted, not edited, in dollars on a peso card: Mark posted asks for the amount. */
  postOnlyForeign: 98115,
  /** A transfer the caller can only edit, to an account missing from the list that the lookup finds. */
  transferFound: 98121,
  /** A transfer the caller can delete, to an account the lookup cannot find. */
  transferDeletable: 98122,
  /** A transfer the caller can edit and post but not delete, to an account the lookup cannot find. */
  transferLocked: 98123,
  /** An edit-only transfer to an account missing from the list, whose first lookup fails (500) and second finds it. */
  transferFlaky: 98124,
  /** The Upcoming tab's transactions: a full row and another member's Limited one. */
  upcomingFull: 98131,
  upcomingLimited: 98132,
} as const

/**
 * The transfers' destinations, none in the account list: `found` is answered by `GET /accounts/99`, `missing` is a
 * 404, and `flaky` fails once (500) before it is found.
 */
export const DUE_DESTINATIONS = { found: 99, missing: 98, flaky: 97 } as const

/** A closed account the list leaves out, found by id. */
const foundDestination = acct({ id: DUE_DESTINATIONS.found, name: 'BPI Savings (closed)', account_type: 'savings', balance: 0, is_active: false })
/** Another closed account, found by id on the second lookup. */
const flakyDestination = acct({ id: DUE_DESTINATIONS.flaky, name: 'BDO Savings (closed)', account_type: 'savings', balance: 0, is_active: false })

const perms = (granted: Partial<RecordPermissions>): RecordPermissions => ({
  can_edit: false,
  can_delete: false,
  can_post: false,
  can_revert: false,
  can_tag: false,
  ...granted,
})

/** A pending row, not posted, with an explicit id. */
const dueTx = (id: number, day: string, description: string, amount: number, account: Account, extra: Partial<FullTransaction> = {}): FullTransaction => ({
  view: 'full',
  id,
  account_id: account.id,
  amount,
  currency: 'PHP',
  description,
  transaction_type: 'debit',
  transaction_date: `${day}T00:00:00`,
  is_posted: false,
  is_reconciled: false,
  is_recurring: false,
  transfer_fee: 0,
  tags: [],
  category_id: 22,
  created_at: `${day}T09:00:00`,
  permissions: recPerms,
  created_by: 'Mara S.',
  ...extra,
})

/** A pending transfer out of payroll to `to`. */
const dueTransfer = (id: number, day: string, description: string, to: number, granted: Partial<RecordPermissions>): FullTransaction =>
  dueTx(id, day, description, 5000, payroll, {
    transaction_type: 'transfer',
    transfer_from_account_id: payroll.id,
    transfer_to_account_id: to,
    category_id: 29,
    permissions: perms(granted),
  })

/** The installment plan with Review: the entry its record buttons open (`householdDialogRoutes` answers it). */
export const reviewPlanEntry: FullBudgetEntry = {
  view: 'full',
  id: REVIEW_PLAN_ID,
  entry_type: 'expense',
  name: 'Laptop, 12 months',
  amount: 2500,
  currency: 'PHP',
  cadence: 'monthly',
  next_occurrence: '2026-03-20',
  lead_time_days: 0,
  end_mode: 'after_occurrences',
  max_occurrences: 10,
  occurrences_paid: 2,
  anchor_day: 20,
  kind: 'installment',
  account_id: card.id,
  is_active: true,
  tags: [],
  created_at: '2025-06-01T00:00:00',
  permissions: recPerms,
  created_by: 'Mara S.',
}

const missedRow = (e: FullBudgetEntry, oldest: string, count: number, canMarkPaid: boolean): RecurringMissed => ({
  view: 'full',
  entry_id: e.id,
  name: e.name,
  entry_type: e.entry_type,
  kind: e.kind ?? null,
  plan_kind: null,
  is_transfer: false,
  capped: false,
  account_name: payroll.name,
  count,
  oldest,
  oldest_effective: oldest,
  unlinked_count: count,
  oldest_unlinked: oldest,
  pending_transaction_ids: [],
  can_mark_paid: canMarkPaid,
  auto_post: null,
  block_reason: null,
  can_review: false,
})

const cardChargesOf = (charges: Array<FullCharge | LimitedCharge>): CardCharges => ({
  account_id: card.id,
  account_name: card.name,
  currency: 'PHP',
  statement_cycle: true,
  missed: [],
  charges,
})

/** A Netflix charge the card took today, on the Due tab as Charged with Posted: its pending row and the card's charge. */
const chargedPart = (id: number, description: string, amount: number, extra: Partial<FullTransaction> = {}): DuePart => ({
  unposted: [dueTx(id, HOUSEHOLD_TODAY, description, amount, card, { category_id: 27, is_recurring: true, budget_entry_id: netflixEntry.id, ...extra })],
  cardCharges: [
    cardChargesOf([
      {
        view: 'full',
        date: HOUSEHOLD_TODAY,
        original_date: null,
        overdue: false,
        occurrence_date: null,
        name: description,
        kind: 'pending',
        plan_kind: null,
        source: 'transaction',
        source_id: id,
        amount,
        currency: extra.currency ?? 'PHP',
        can_mark_paid: false,
        recurring: true,
      },
    ]),
  ],
})

/** What one named part adds to the Due card. */
interface DuePart {
  payables?: PayableOrEvent[]
  cardCharges?: CardCharges[]
  missed?: RecurringMissed[]
  statements?: CardStatementDue[]
  /** Unposted rows dated today or earlier: tied ones go to Due and overdue, one-offs to Not posted yet. */
  unposted?: Transaction[]
  /** Rows dated after today, which the Upcoming tab lists. */
  future?: Transaction[]
  /** Occurrences: Upcoming, or Subscriptions for a `subscription` plan; the Scheduled view lists them too. */
  occurrences?: UpcomingOccurrence[]
  plans?: InstallmentPlan[]
  review?: InstallmentReviewRow[]
  autoPost?: InstallmentAutoPostRow[]
  entries?: FullBudgetEntry[]
}

const reviewPlan: InstallmentPlan = { ...plan(REVIEW_PLAN_ID, 'Laptop, 12 months', '2026-03-20', 10, 12), auto_post: 'unreviewed', can_review: true, recordable: true }

/** STU-811's named Due card rows, each the smallest data that draws it. */
export const DUE_PARTS = {
  // Due and overdue: recurring and missed rows.
  /** The emergency-fund top-up, overdue since 8 March: Mark paid and Change date. */
  overduePayable: { payables: [overduePayable] },
  /** Rent due today, which the caller cannot record: no record action. */
  payableNoRecord: {
    payables: [payable({ due_date: HOUSEHOLD_TODAY, name: 'Rent', amount: 22000, source: 'budget_entry', source_id: rentEntry.id, occurrence_date: HOUSEHOLD_TODAY, settlement: 'manual', can_mark_paid: false, kind: 'cash' })],
  },
  /** Another member's payable, Limited. */
  limitedPayable: {
    payables: [
      {
        view: 'limited',
        public_id: 'stu-811-water',
        date: HOUSEHOLD_TODAY,
        original_date: '2026-03-05',
        overdue: true,
        display_name: "Jun's water refill",
        face_amount: 640,
        cash_delta: -640,
        currency: 'PHP',
        account: { id: joint.id, name: joint.name },
        kind: 'expense',
      } satisfies LimitedEvent,
    ],
  },
  /** Another member's card charge, Limited. */
  limitedCharge: {
    cardCharges: [cardChargesOf([{ view: 'limited', public_id: 'stu-811-charge', date: '2026-03-06', original_date: null, overdue: true, display_name: "Jun's streaming add-on" }])],
  },
  /** HMO, missed since 20 February: Mark paid and Change date. */
  missed: { missed: [missedRow(hmoEntry, '2026-02-20', 1, true)] },
  /** Maynilad, missed since 27 February, which the caller cannot record: no record action. */
  missedNoRecord: { missed: [missedRow(mayniladEntry, '2026-02-27', 1, false)] },
  // Due and overdue: pending rows tied to a recurring entry.
  tied: {
    unposted: [dueTx(DUE_OPEN_IDS.tied, '2026-03-10', 'Meralco February bill, pending', 4812.65, payroll, { category_id: 24, is_recurring: true, budget_entry_id: meralcoEntry.id })],
  },
  tiedReadOnly: {
    unposted: [dueTx(DUE_OPEN_IDS.tiedReadOnly, '2026-03-09', 'Globe Postpaid, pending', 1299, payroll, { category_id: 24, is_recurring: true, budget_entry_id: globeEntry.id, permissions: perms({}) })],
  },
  charged: chargedPart(DUE_OPEN_IDS.charged, 'Netflix Standard', 549),
  /** Charged, which the caller can post but not edit, in pesos: Posted queues `{ is_posted: true }`. */
  chargedPostOnly: chargedPart(DUE_OPEN_IDS.chargedPostOnly, 'Netflix Premium', 649, { permissions: perms({ can_post: true }) }),
  /** Charged, which the caller can post but not edit, in dollars on the peso card: Posted asks for the amount. */
  chargedPostOnlyForeign: chargedPart(DUE_OPEN_IDS.chargedPostOnlyForeign, 'iCloud+ storage', 2.99, { currency: 'USD', permissions: perms({ can_post: true }) }),
  // Not posted yet: one-off rows.
  oneOff: { unposted: [dueTx(DUE_OPEN_IDS.oneOff, '2026-03-11', 'Lazada order, pending', 845, card)] },
  oneOffReadOnly: { unposted: [dueTx(DUE_OPEN_IDS.oneOffReadOnly, '2026-03-11', 'Shopee order, pending', 1290, card, { permissions: perms({}) })] },
  editOnly: { unposted: [dueTx(DUE_OPEN_IDS.editOnly, '2026-03-10', 'Office supplies, pending', 560, gcash, { permissions: perms({ can_edit: true }) })] },
  postOnly: { unposted: [dueTx(DUE_OPEN_IDS.postOnly, '2026-03-10', 'Angkas ride, pending', 145, gcash, { category_id: 25, permissions: perms({ can_post: true }) })] },
  postOnlyForeign: {
    unposted: [dueTx(DUE_OPEN_IDS.postOnlyForeign, '2026-03-09', 'App Store, pending', 9.99, card, { currency: 'USD', category_id: 27, permissions: perms({ can_post: true }) })],
  },
  transferFound: { unposted: [dueTransfer(DUE_OPEN_IDS.transferFound, '2026-03-08', 'Move to old savings', DUE_DESTINATIONS.found, { can_edit: true })] },
  transferDeletable: {
    unposted: [dueTransfer(DUE_OPEN_IDS.transferDeletable, '2026-03-07', 'Move to old e-wallet', DUE_DESTINATIONS.missing, { can_edit: true, can_post: true, can_delete: true })],
  },
  transferLocked: {
    unposted: [dueTransfer(DUE_OPEN_IDS.transferLocked, '2026-03-07', 'Move to closed account', DUE_DESTINATIONS.missing, { can_edit: true, can_post: true })],
  },
  transferFlaky: { unposted: [dueTransfer(DUE_OPEN_IDS.transferFlaky, '2026-03-08', 'Move to old payroll savings', DUE_DESTINATIONS.flaky, { can_edit: true })] },
  // Due and overdue: the card's statement.
  /** The closed 20 February statement: Pay. */
  statement: { statements: [cardStatement] },
  /** Nothing recorded owed, two installment months not posted, none of them postable: no amount, no Pay. */
  statementUnpostedOnly: { statements: [{ ...cardStatement, clear_through: 0, unposted_installments: 2, unposted_postable: 0 }] },
  /** The closed statement with one installment month Post now can record: Post due installments now and Pay. */
  statementPostable: { statements: [{ ...cardStatement, unposted_installments: 1, unposted_postable: 1 }] },
  // Upcoming and Subscriptions: occurrences.
  occurrence: { occurrences: [occurrence(palengkeEntry, '2026-03-14', joint)] },
  incomeOccurrence: { occurrences: [occurrence(payrollEntry, '2026-03-15', payroll)] },
  /** The caller may change its date, but it cannot be recorded now. */
  occurrenceNotRecordable: { occurrences: [{ ...occurrence(yayaEntry, '2026-03-15', joint), recordable: false }] },
  subscription: { occurrences: [occurrence(spotifyEntry, '2026-04-04', card)] },
  subscriptionNotRecordable: { occurrences: [{ ...occurrence(netflixEntry, '2026-04-09', card), recordable: false, can_mark_paid: false }] },
  // Upcoming: transactions.
  upcomingFull: { future: [dueTx(DUE_OPEN_IDS.upcomingFull, '2026-03-20', 'Condo dues', 3200, payroll, { category_id: 26 })] },
  upcomingLimited: {
    future: [
      {
        view: 'limited',
        id: DUE_OPEN_IDS.upcomingLimited,
        permissions: perms({}),
        created_by: 'Jun R.',
        date: '2026-03-22T00:00:00',
        display_description: "Jun's dentist",
        amount: 1500,
        transfer_fee: null,
        currency: 'PHP',
        transaction_type: 'debit',
        is_posted: false,
        category_name: null,
        account: { id: joint.id, name: joint.name },
        counterpart: null,
        tags: [],
      } satisfies LimitedTransaction,
    ],
  },
  // Installments: plans.
  /** Waiting for review, and its next charge can be recorded: Review, Charged and Posted. */
  planReview: { plans: [reviewPlan], entries: [reviewPlanEntry] },
  planNoNext: { plans: [{ ...plan(796, 'Rice cooker, 6 months', '2026-03-25', 0, 6), next_charge: null, effective_date: null, auto_post: 'unreviewed', can_review: true }] },
  planNoReviewRight: { plans: [{ ...plan(797, 'Aircon, 12 months', '2026-03-18', 7, 12), auto_post: 'unreviewed', can_review: false }] },
  planIneligible: { plans: [{ ...plan(798, 'Sofa, 12 months', '2026-04-02', 9, 12), auto_post: 'on', can_review: true }] },
  // Due and overdue: the review notice and the Today status line, both for the plan waiting for review.
  reviewNotice: {
    review: [{ entry_id: REVIEW_PLAN_ID, name: reviewPlan.name, account_name: card.name, missed_count: 1, clean_review: null }],
    entries: [reviewPlanEntry],
  },
  todayLine: {
    autoPost: [
      {
        entry_id: REVIEW_PLAN_ID,
        name: reviewPlan.name,
        account_name: card.name,
        due_count: 1,
        postable_count: 0,
        due_today_count: 1,
        oldest: HOUSEHOLD_TODAY,
        state: 'unreviewed',
        block_reason: null,
        can_post: false,
        can_review: true,
      },
    ],
    entries: [reviewPlanEntry],
  },
} satisfies Record<string, DuePart>

export type DuePartName = keyof typeof DUE_PARTS

/**
 * `withNothingDue` plus the named parts, and nothing else: each tab lists only what the parts add. Their rows join
 * the transactions (so their saves are answered) and their entries the recurring entries (so their dialogs are).
 */
export const withDueRows = (data: HouseholdData, names: readonly DuePartName[]): HouseholdData => {
  const base = withNothingDue(data)
  const parts: DuePart[] = names.map((name) => DUE_PARTS[name])
  const pick = <T>(get: (part: DuePart) => T[] | undefined): T[] => parts.flatMap((part) => get(part) ?? [])
  const unposted = pick((p) => p.unposted)
  const occurrences = pick((p) => p.occurrences)
  const payables = pick((p) => p.payables)
  const entries = [...new Map(pick((p) => p.entries).map((e) => [e.id, e])).values()]
  const listOf = (items: UpcomingOccurrence[]): UpcomingOccurrences => ({ items, total: items.length, auto_post_scheduled: true })
  return {
    ...base,
    transactions: [...pick((p) => p.future), ...unposted, ...base.transactions],
    entries: [...base.entries, ...entries],
    payables: payables.filter((p): p is Payable => p.view !== 'limited'),
    occurrences,
    installmentPlans: pick((p) => p.plans),
    due: {
      ...base.due,
      payables,
      card_charges: pick((p) => p.cardCharges),
      missed: pick((p) => p.missed),
      card_statements_due: pick((p) => p.statements),
      installment_review: pick((p) => p.review),
      installment_auto_post: pick((p) => p.autoPost),
      unposted: { items: unposted, total: unposted.length, page: 1, page_size: 50, has_more: false },
      upcoming_occurrences: listOf(occurrences.filter((o) => o.plan_kind !== 'subscription')),
      subscription_occurrences: listOf(occurrences.filter((o) => o.plan_kind === 'subscription')),
    },
  }
}

/**
 * Each Due card tab with rows that open their record, at most a page (three rows) each: the Due tab's are a recurring
 * row, a tied pending row and the card's statement with Post due installments now and Pay.
 */
export const withDueRowOpeners = (data: HouseholdData): HouseholdData =>
  withDueRows(data, [
    'statementPostable',
    'overduePayable',
    'tied',
    'oneOff',
    'editOnly',
    'postOnly',
    'occurrence',
    'incomeOccurrence',
    'upcomingFull',
    'subscription',
    'planReview',
    'planNoNext',
  ])

/**
 * What STU-811's rows open, answered as the API would: the found transfer destination, a 404 for the missing one, a
 * 500 and then the account for the flaky one, Post now (one month posted), the plan's review and the card's account page.
 */
export const dueRowRoutes = (data: HouseholdData): ApiRoute[] => [
  apiRoute<Account>('GET', `/accounts/${DUE_DESTINATIONS.found}`, foundDestination),
  errorRoute('GET', `/accounts/${DUE_DESTINATIONS.missing}`, 404, 'Account not found'),
  sequenceRoute<Account | { detail: string }>('GET', `/accounts/${DUE_DESTINATIONS.flaky}`, [
    { body: { detail: 'Internal server error' }, status: 500 },
    { body: flakyDestination },
  ]),
  apiRoute<PostDueInstallmentsResult>('POST', '/budget-entries/post-due-installments', {
    trigger: 'button',
    throttled: false,
    posted: 1,
    skipped: {},
    entries: [{ entry_id: REVIEW_PLAN_ID, posted: 1, skipped_reason: null }],
  }),
  ...installmentReviewRoutes(),
  ...accountDetailRoutes(data, card.id),
]
