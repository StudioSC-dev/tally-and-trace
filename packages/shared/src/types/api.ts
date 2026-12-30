import type { CurrencyCode } from '../utils/currency'
import type { AccountPermissions, AccountRef, AccountRole, RecordPermissions } from './access'

// ─── Tag ─────────────────────────────────────────────────────────────────────

/** `long_lived` (the default) stays until deleted. `temporary` can be archived, by hand or after an end date. */
export type TagKind = 'long_lived' | 'temporary'
/** NULL until a person archives or unarchives the tag: `archived` by hand, `kept` after an unarchive. */
export type TagArchiveState = 'archived' | 'kept' | null

/** A tag as it appears on a record (`tags` in account, transaction and entry responses). */
export interface TagRef {
  id: number
  name: string
  /** `#RRGGBB`, or null when none is set. */
  color: string | null
  /** The Household tag: it can be recoloured but not renamed or deleted. */
  is_system: boolean
  /**
   * An archived tag stays on the records that carry it. Optional because a replayed response
   * stored before STU-903 lacks it: `undefined` means active.
   */
  archived?: boolean
}

/** A tag as the tags endpoints return it. */
export interface Tag extends TagRef {
  created_at: string
  kind: TagKind
  /** `YYYY-MM-DD`. Only a temporary tag with an end date has dates. */
  starts_on: string | null
  /** `YYYY-MM-DD`. A temporary tag with one archives itself the day after. */
  ends_on: string | null
  archive_state: TagArchiveState
  archived: boolean
  /** `YYYY-MM-DD` (Manila): the hand-archive day, or `ends_on` + 1 day. Null when active. */
  archived_on: string | null
}

/** POST /tags/. `name` is 1-50 characters, trimmed, unique per user ignoring case. */
export interface TagCreate {
  name: string
  /** `#RRGGBB`. */
  color?: string
  /** Defaults to `long_lived`. */
  kind?: TagKind
  /** Temporary tags only. `starts_on` needs `ends_on` and must not be after it. */
  starts_on?: string
  ends_on?: string
}

/**
 * PUT /tags/{id}. Omit a field to leave it unchanged. The system tag cannot be renamed and is
 * always long-lived. `null` clears a date.
 */
export interface TagUpdate {
  name?: string
  color?: string
  kind?: TagKind
  starts_on?: string | null
  ends_on?: string | null
}

/**
 * `tag_ids` on a create or update body. Create defaults to none. On update, omit it to
 * keep the record's tags, send a list to replace them, or `[]` to clear them (never
 * `null`). At most 50.
 */
export interface TagIdsInput {
  tag_ids?: number[]
}

/** The days a tag summary covers, inclusive of both ends. `YYYY-MM-DD`. */
export interface TagSummaryPeriod {
  starts_on: string
  ends_on: string
  days: number
}

/** Spent in one currency paid (the face currency: the original when shown, else the posted one). */
export interface TagSummaryCurrencyTotal {
  currency: CurrencyCode
  /** Fixed-point decimal string with two places, such as `"105.00"`. Never parse it into a number to show it. */
  spent: string
}

/** Default-currency Spent in one category. The no-category row has `uncategorized` set. */
export interface TagSummaryCategoryRow {
  name: string
  uncategorized: boolean
  /** Fixed-point decimal string with two places. */
  spent: string
}

/** Default-currency Spent on one account. `account_id` is null for an account the caller cannot see. */
export interface TagSummaryAccountRow {
  account_id: number | null
  name: string
  /** Fixed-point decimal string with two places. */
  spent: string
}

/** What to show for `items[i]`: the account and category the breakdowns used for that row. */
export interface TagSummaryRowLabel {
  id: number
  account: AccountRef
  category_name: string | null
}

/**
 * GET /tags/{id}/summary. Every money figure is a fixed-point decimal string with two places
 * (display them with `formatCurrencyExact`). `items` are the Transactions API rows, with
 * numeric amounts, in the list's default order.
 */
export interface TagSummaryReport {
  tag: Tag
  /** The caller's default currency: the currency of `spent`, `money_in`, `per_day` and the breakdowns. */
  currency: CurrencyCode
  /** Included rows: posted debits and credits. */
  transaction_count: number
  spent: string
  money_in: string
  per_day: string | null
  period: TagSummaryPeriod | null
  by_currency: TagSummaryCurrencyTotal[]
  by_category: TagSummaryCategoryRow[]
  by_account: TagSummaryAccountRow[]
  /** Matching transfers, left out of every figure. */
  transfer_count: number
  /** Matching unposted rows, left out of every figure. */
  unposted_count: number
  /** Included rows with no stored rate: in the face-currency totals, left out of the default-currency ones. */
  unconverted_count: number
  /** A converted figure used a rate more than a day old. */
  rate_stale: boolean
  items: Transaction[]
  row_labels: TagSummaryRowLabel[]
}

// ─── Account ────────────────────────────────────────────────────────────────

export type AccountType = 'cash' | 'e_wallet' | 'savings' | 'checking' | 'credit' | 'loan'
/** The network a credit card is on. */
export type CardNetwork = 'visa' | 'mastercard' | 'amex' | 'jcb' | 'unionpay' | 'discover'
/** The bank or e-wallet an account belongs to (any account but cash). */
export type Bank =
  | 'bdo' | 'bpi' | 'metrobank' | 'unionbank' | 'security_bank' | 'rcbc' | 'landbank' | 'pnb'
  | 'chinabank' | 'eastwest' | 'aub' | 'gotyme' | 'gcash' | 'maya' | 'hsbc' | 'cimb' | 'tonik'
  | 'maribank'
/** Every `Bank` once, with its display name, in display order. */
export const BANKS: readonly { key: Bank; name: string }[] = [
  { key: 'bdo', name: 'BDO' },
  { key: 'bpi', name: 'BPI' },
  { key: 'metrobank', name: 'Metrobank' },
  { key: 'unionbank', name: 'UnionBank' },
  { key: 'security_bank', name: 'Security Bank' },
  { key: 'rcbc', name: 'RCBC' },
  { key: 'landbank', name: 'Landbank' },
  { key: 'pnb', name: 'PNB' },
  { key: 'chinabank', name: 'China Bank' },
  { key: 'eastwest', name: 'EastWest' },
  { key: 'aub', name: 'AUB' },
  { key: 'gotyme', name: 'GoTyme' },
  { key: 'gcash', name: 'GCash' },
  { key: 'maya', name: 'Maya' },
  { key: 'hsbc', name: 'HSBC' },
  { key: 'cimb', name: 'CIMB' },
  { key: 'tonik', name: 'Tonik' },
  { key: 'maribank', name: 'MariBank' },
]
export type LoanKind = 'personal' | 'auto' | 'home'
/** `fixed`: the bank's schedule. `reduce_term`: a prepayment shortens the term. */
export type LoanAmortization = 'fixed' | 'reduce_term'
export type LoanPaymentKind = 'scheduled' | 'prepayment'

/**
 * An account as the API returns it. One reached only through a Household tag share
 * (`my_role: 'tag_viewer'`) carries just `id`, `name`, `account_type`, `card_network`,
 * `bank`, `currency`, `balance`, `owner_name`, `tags` and all-false `permissions`; `is_active`,
 * `is_spending_wallet` and `created_at` are absent on it, and its statements, loan
 * schedule, shares and settings answer 404.
 */
export interface Account {
  id: number
  name: string
  account_type: AccountType
  balance: number
  currency: CurrencyCode
  /**
   * Credit cards: the card network, or null when unset (always null on any other
   * account type). Every role sees it, a tag viewer included. Send null to clear it;
   * a non-null value on a non-credit account is a 422.
   */
  card_network?: CardNetwork | null
  /**
   * The bank or e-wallet the account belongs to, or null when unset (always null on
   * cash). Every role sees it, a tag viewer included. Send null to clear it; a non-null
   * value on a cash account is a 422.
   */
  bank?: Bank | null
  /**
   * `description`, `credit_limit`, the routing ids and the loan terms below come back
   * null for an editor or viewer on a shared account. Hide them; don't show empty or zero.
   */
  description?: string | null
  credit_limit?: number | null
  /**
   * Credit cards: the id of the card whose limit this one uses; its own `credit_limit` is then
   * null. Null when not linked, and null for an editor or viewer (absent for a tag viewer).
   */
  shares_limit_with_account_id?: number | null
  /**
   * Credit cards: how the minimum amount due is estimated. Owner or admin only: null for
   * an editor or viewer, absent for a tag viewer. Null also means no rule is set.
   */
  minimum_due_rule?: MinimumDueRule | null
  /** Day of month the payment is due. Legacy: prefer billing_cycle_start. */
  due_date?: number
  /** Day of month the statement closes (the usual close; a statement may close on another day, see `statement_closes`). */
  billing_cycle_start?: number
  /**
   * Credit cards: statements that closed on a day other than the usual one, as printed on
   * the bank's statement. Null or empty when none; absent for a tag viewer.
   */
  statement_closes?: StatementCloseOverride[] | null
  /** Days from statement close to payment due. Defaults to 21. */
  days_until_due_date?: number
  /** Credit cards: account the statement payment is funded from. Loans: account payments are funded from. */
  payment_account_id?: number | null
  /** Credit cards: account the statement payment spills to when the primary can't cover it. */
  payment_overflow_account_id?: number | null
  /**
   * Spending wallet (cash on hand, e-wallet): the balance is shown but not counted
   * in available cash or projections. Topping it up is the expense.
   */
  is_spending_wallet?: boolean
  /** Loans only: the settlement flag. Read-only; null for anyone but an owner or admin. */
  auto_post_enabled?: boolean | null
  /** Loans only (balance is negative while owed; owed = -balance). */
  loan_kind?: LoanKind | null
  /** Loans: nominal annual rate in percent (6.5 = 6.5%). */
  loan_annual_rate?: number | null
  loan_term_months?: number | null
  loan_payment_amount?: number | null
  /** Loans: ISO date (YYYY-MM-DD) of payment #1. */
  loan_first_payment_date?: string | null
  /** Loans: defaults to `reduce_term` for home loans, `fixed` otherwise. */
  loan_amortization?: LoanAmortization | null
  /**
   * Loans: scheduled payments made before the loan was tracked here. Later due dates
   * are settled by the posted `scheduled` payments' combined amount (principal +
   * interest), oldest first; legacy transfers (`loan_payment_kind` null) never count.
   * Lower it when a legacy transfer is moved out of the loan and back in (that stamps
   * it, so it is counted again).
   */
  loan_payments_made_offset?: number | null
  is_active?: boolean
  /** The caller's tags on the account. */
  tags: TagRef[]
  created_at?: string
  updated_at?: string
  /** The caller's role on the account. */
  my_role: AccountRole
  /**
   * Owner only: `true` when the account has an account share or carries the owner's
   * own Household tag (whether or not anyone holds that tag yet), otherwise `false`.
   * `null` for admin, editor and viewer; absent for `tag_viewer`.
   */
  is_shared?: boolean | null
  /**
   * The owner's user id, for every direct role; absent for `tag_viewer`. Match accounts
   * of one owner by this, never by `owner_name` (two owners can share a display name).
   */
  owner_id?: number
  /** Who owns the account ("First L."). */
  owner_name: string | null
  permissions: AccountPermissions
}

/** POST /accounts/ and PUT /accounts/{id}. */
export type AccountInput = Partial<
  Omit<Account, 'id' | 'tags' | 'my_role' | 'is_shared' | 'owner_id' | 'owner_name' | 'permissions' | 'created_at' | 'updated_at' | 'auto_post_enabled'>
> &
  TagIdsInput

// ─── Loan payments and schedule ──────────────────────────────────────────────

/** POST /accounts/{id}/loan-payment. Money values have at most 2 decimals. */
export interface LoanPaymentRequest {
  /** Defaults to the loan's `payment_account_id`. */
  from_account_id?: number
  /** Total payment; with one of principal/interest the other is the difference. */
  amount?: number
  principal?: number
  interest?: number
  /** ISO datetime; defaults to now. */
  transaction_date?: string
  /** Defaults to true. */
  is_posted?: boolean
  description?: string
}

/** POST /accounts/{id}/loan-prepayment (extra principal; `reduce_term` loans only). */
export interface LoanPrepaymentRequest {
  from_account_id?: number
  amount: number
  transaction_date?: string
  is_posted?: boolean
  description?: string
}

export interface LoanScheduleSplit {
  principal: number
  interest: number
}

export interface LoanSchedulePayment {
  transaction_id: number
  /** ISO datetime. */
  date: string
  kind: LoanPaymentKind | null
  principal: number
  interest: number
}

export interface LoanScheduleRow {
  /** Payment number in the loan's term. */
  number: number
  /** ISO date; the scheduled day, which identifies the due date. */
  due_date: string
  /** The forced date, else `due_date`. Absent from an older API. */
  effective_date?: string
  payment: number | null
  /** Null on a `fixed` loan: the bank's split is not known in advance. */
  principal: number | null
  interest: number | null
  balance_after: number | null
}

/**
 * GET /accounts/{id}/loan-schedule for an owner, admin or editor. Loan terms are the
 * owner's and admins' only: for an editor, `amortization`, `annual_rate`,
 * `payment_amount`, `term_months`, `first_payment_date` and `proposed_split` are null,
 * and so are each upcoming row's `principal`, `interest` and `balance_after`.
 */
export interface LoanSchedule {
  view: 'full'
  account_id: number
  name: string
  loan_kind: LoanKind | null
  amortization: LoanAmortization | null
  /** What is still owed (= -balance, never below zero). */
  owed: number
  annual_rate: number | null
  payment_amount: number | null
  term_months: number | null
  first_payment_date: string | null
  payments_made: number
  payments_left: number | null
  next_due_date: string | null
  /** `next_due_date` on its forced date. Absent from an older API. */
  next_due_effective_date?: string | null
  proposed_split: LoanScheduleSplit | null
  /** How the loan settles. Null for an editor, who cannot see the flag. */
  settlement?: Settlement | null
  payments: LoanSchedulePayment[]
  upcoming: LoanScheduleRow[]
}

export interface LimitedLoanScheduleRow {
  /** ISO date: when the payment was made (`paid`) or falls due (`open`). */
  due_date: string
  /** Principal and interest together. */
  amount: number | null
  status: 'paid' | 'open'
}

/**
 * GET /accounts/{id}/loan-schedule for a viewer. No rate, term, amortisation, first
 * payment date, balance after, principal/interest split or row ids.
 */
export interface LimitedLoanSchedule {
  view: 'limited'
  name: string
  currency: CurrencyCode
  owed: number
  next_due_date: string | null
  payments_left: number | null
  rows: LimitedLoanScheduleRow[]
}

export type LoanScheduleResponse = LoanSchedule | LimitedLoanSchedule

// ─── Card statements ─────────────────────────────────────────────────────────

export type StatementStatus = 'paid' | 'overdue' | 'open'

export interface StatementLine extends Partial<Estimate> {
  /** ISO datetime. */
  date: string
  display_description: string | null
  /** In the card's currency (signed: a credit is negative). Estimate labels appear when it was converted. */
  amount: number
  transaction_id: number
  /** `YYYY-MM-DD` (a Manila day); present only when the row was posted on a day other than its own. */
  posted_date?: string
}

/**
 * A full-view statement line left out of the totals because no rate is stored for its
 * currency. `amount` is null; `original_amount` and `original_currency` are the line's own.
 */
export interface UnconvertedStatementLine {
  /** ISO datetime. */
  date: string
  amount: null
  unconverted: true
  original_amount: number
  original_currency: CurrencyCode
  display_description: string | null
  transaction_id: number
}

export interface Statement {
  close_date: string
  due_date: string
  amount_due: number
  currency: CurrencyCode
  status: StatementStatus
  /** The statement's total before payments. */
  statement_balance: number
  lines: StatementLine[]
  /** Lines left out of the totals (no stored rate); always present, usually empty. */
  unconverted_lines: UnconvertedStatementLine[]
  /** Present (true) only when a line was left out, so the totals are incomplete. */
  incomplete?: true
}

/** GET /accounts/{id}/statements for an owner, admin or editor (credit accounts only). */
export interface CardStatements {
  view: 'full'
  account_id: number
  name: string
  currency: CurrencyCode
  statements: Statement[]
}

export interface LimitedStatementLine {
  date: string
  display_description: string | null
  amount: number
}

export interface LimitedStatement {
  close_date: string
  due_date: string
  amount_due: number
  currency: CurrencyCode
  status: StatementStatus
  lines: LimitedStatementLine[]
  /** Present (true) only when a line was left out; carries no currency or figure. */
  incomplete?: true
}

/** GET /accounts/{id}/statements for a viewer. */
export interface LimitedCardStatements {
  view: 'limited'
  name: string
  currency: CurrencyCode
  statements: LimitedStatement[]
}

export type CardStatementsResponse = CardStatements | LimitedCardStatements

// ─── Category ───────────────────────────────────────────────────────────────

export type CategoryKind = 'income' | 'expense' | 'transfer'

export interface Category {
  id: number
  name: string
  description?: string
  color?: string
  is_expense: boolean
  /**
   * Directional role. `transfer` marks movements of the user's own money
   * (savings/investment contributions, card payments) — net-worth-neutral,
   * unlike true income/expense.
   */
  kind: CategoryKind
  is_active: boolean
  created_at: string
  updated_at?: string
}

// ─── Allocation ─────────────────────────────────────────────────────────────

export type AllocationType = 'savings' | 'budget' | 'goal'
export type BudgetPeriodFrequency = 'daily' | 'weekly' | 'monthly' | 'quarterly'

export interface Allocation {
  id: number
  /** Null for a savings allocation that tracks transactions (no account). */
  account_id: number | null
  name: string
  allocation_type: AllocationType
  description?: string
  /** Null for a budget with no limit, or when no target is set. */
  target_amount?: number | null
  current_amount: number
  /** Savings only: false when a currency was left out for want of an exchange rate. */
  current_amount_complete: boolean
  /** Savings only: the currencies left out of `current_amount`. */
  current_amount_missing: string[]
  /** Savings only: what the figure is, e.g. "Balance of BPI Joint Savings"; null otherwise. */
  current_amount_source: string | null
  /** Null when no monthly target is set. */
  monthly_target?: number | null
  target_date?: string
  period_frequency?: BudgetPeriodFrequency
  period_start?: string
  period_end?: string
  currency: CurrencyCode
  is_active: boolean
  /** Place among the caller's ranked goals (active savings and goals), 1 at the top; null on any other row. */
  rank?: number | null
  created_at: string
  updated_at?: string
  /**
   * Budgets: `category_ids` and `account_ids` (the owner's own accounts; empty or absent
   * counts every account). Savings: `goal_mode` and its fields.
   */
  configuration?: Record<string, unknown>
  /**
   * Budgets only: the start of the window carry-over runs from (naive UTC, like
   * `period_start`); null when carry is off, and on every other type. Server-managed:
   * send `carry_over` instead.
   */
  carry_over_from?: string | null
  /**
   * Budgets only, the current window: what carries in from the windows before it (0 when carry
   * is off). A create or update response doesn't replay the carry chain: while carry is on,
   * there `carry_in`, `available`, `provisional` and `inherited_missing` are null; the list
   * and detail have them.
   */
  carry_in?: number | null
  /** Budgets only, the current window: limit plus carry-in; null without a limit. */
  available?: number | null
  /** Budgets only, the current window: false when a row's currency had no exchange rate. */
  complete?: boolean | null
  /** Budgets only, the current window: the currencies left out of `current_amount`. */
  missing?: string[] | null
  /** Budgets only, the current window: true when an earlier window of its carry chain was not complete. */
  provisional?: boolean | null
  /** Budgets only, the current window: the currencies missing upstream in its carry chain. */
  inherited_missing?: string[] | null
}

/**
 * `carry_over` on POST /allocations/ and PUT /allocations/{id}, budgets only: true switches
 * carry-over on from the current window (it needs `target_amount` or `monthly_target`),
 * false switches it off. Left out: off on create, unchanged on update.
 */
export interface AllocationCarryOverInput {
  carry_over?: boolean
}

/**
 * One window of a budget, GET /allocations/{id}/periods (newest, the current one, first;
 * up to 12). `start` and `end` are ISO timestamps with an explicit UTC offset; pass `start`
 * as `period_start` to GET /allocations/{id}/transactions. With no limit, `limit`,
 * `available` and `remaining` are null and `carry_in` is 0.
 */
export interface BudgetPeriod {
  start: string
  end: string
  limit: number | null
  carry_in: number
  /** `limit + carry_in`; may be negative. */
  available: number | null
  /** Debits less credits counted in the window, converted to the budget's currency, never below 0. */
  spent: number
  /** `available - spent`; may be negative. */
  remaining: number | null
  /** False when a row's currency had no exchange rate (named in `missing`). */
  complete: boolean
  missing: string[]
  /** True when an earlier window of the same carry chain was not complete. */
  provisional: boolean
  inherited_missing: string[]
  /** Generated back by the current cadence, not a stored window: it never carries. */
  estimated: boolean
  /** The window ended at or before the budget was created. */
  before_created: boolean
  is_current: boolean
}

// ─── Budget Entry ────────────────────────────────────────────────────────────

export type BudgetEntryType = 'income' | 'expense'
export type RecurrenceFrequency =
  | 'daily'
  | 'weekly'
  | 'biweekly'
  | 'semi_monthly'
  | 'monthly'
  | 'quarterly'
  | 'semi_annual'
  | 'annual'
export type EndMode = 'indefinite' | 'on_date' | 'after_occurrences'
/** What an open-ended card expense is billed as. Stored on the entry; null means "derive it". */
export type BillingKind = 'subscription' | 'bill'
/**
 * The derived kind of a recurring expense (read-only `kind`): `installment` is a
 * capped card expense, `cash` any expense off a card, `subscription` and `bill`
 * the open-ended card expenses. Income and transfers have none (null).
 */
export type RecurringKind = 'installment' | 'subscription' | 'bill' | 'cash'
/**
 * Which Transactions card tab lists a recurring entry's occurrences, decided by the server:
 * `installment` (a capped card expense that is not a bill) or `subscription` (an open-ended
 * card subscription, or an open-ended bank expense the user marked). Null: Due and Upcoming.
 */
export type PlanKind = 'subscription' | 'installment'

/** How a payment settles: the app posts it by itself, or it waits for the owner. */
export type Settlement = 'autopay' | 'manual'
/** A month-family entry's day rule: the last Monday-Friday of each month. */
export type DayRule = 'last_weekday'

/** The fields a recurring entry has in every shape except Limited. */
interface RecurringEntryDetail {
  id: number
  entry_type: BudgetEntryType
  name: string
  description?: string
  amount: number
  currency: CurrencyCode
  cadence: RecurrenceFrequency
  next_occurrence: string
  lead_time_days: number
  /** Only meaningful when cadence === 'semi_monthly' (defaults 1 & 15). */
  semi_monthly_day_1?: number
  semi_monthly_day_2?: number
  /**
   * Month-family entries (monthly, quarterly, semi-annual, annual): the intended
   * day of the month, 1-31, clamped to short months but never drifting. Used
   * when `day_rule` is null. Both null is the legacy schedule, which steps from
   * the current day.
   */
  anchor_day?: number | null
  /** Month-family entries: a day rule instead of `anchor_day` (never both). */
  day_rule?: DayRule | null
  end_mode: EndMode
  end_date?: string
  /** Installments: the "m" in "n of m". */
  max_occurrences?: number
  /**
   * The last occurrence's amount when it differs from `amount` (STU-658: a card installment
   * split from its total puts the rounding difference on the last payment). Only with
   * `end_mode` "after_occurrences"; null (or absent) bills every occurrence `amount`. On
   * PUT, `null` clears it.
   */
  final_amount?: number | null
  /**
   * Read-only (STU-660): what the entry's next occurrence bills, `final_amount` when it is the
   * last, else `amount`; null when none remains. Absent from an older API.
   */
  next_occurrence_amount?: number | null
  /**
   * Installments: the "n" in "n of m" — occurrences materialised so far, counted
   * from linked transactions. `null` for open-ended entries. Payments entered by
   * hand rather than via "Mark paid" aren't linked, so they don't count.
   */
  occurrences_paid?: number | null
  account_id?: number
  /** UC1: secondary funding source — payments draw from account_id first, overflow here. null clears it on edit. */
  overflow_account_id?: number | null
  /** Recurring transfer: occurrences move money from account_id to this non-credit account. */
  transfer_to_account_id?: number | null
  is_active: boolean
  /**
   * Card expenses: how an open-ended one is billed. null derives it (Utilities
   * categories bill, the rest subscribe); a capped card expense is an installment
   * unless this is 'bill'.
   */
  billing_kind?: BillingKind | null
  /** Read-only, derived by the server. null for income and transfers. */
  kind?: RecurringKind | null
  /** Read-only, derived from the flag by the server. null when the entry names no settlement. */
  settlement?: Settlement | null
  /**
   * Card installments: the settlement status. True once the installment was reviewed
   * (or created from today on). Read-only; the review POST sets it. Absent on Limited entries.
   */
  installment_reviewed?: boolean
  /** Whether the job, page-open and Post now record its due payments by themselves: a reviewed card installment or an autopay cash entry. Read-only. */
  auto_post_enabled?: boolean
  /** The caller's tags on the entry. */
  tags: TagRef[]
  created_at: string
  updated_at?: string
  permissions: RecordPermissions
  /** Who created the entry ("First L."). */
  created_by: string | null
  /** Whether the entry sits in the archive (read-only; absent from an older API). */
  archived?: boolean
  /** The owner's archive choice: `archived`, `kept` (unarchived on purpose) or null (automatic). Read-only. */
  archive_state?: 'archived' | 'kept' | null
}

/** `view` "full": the creator's own entry. */
export interface FullBudgetEntry extends RecurringEntryDetail {
  view: 'full'
  category_id?: number
  allocation_id?: number
}

/**
 * `view` "shared_full": an editor's or admin's view of someone else's entry. The
 * category and allocation stay the creator's, so only `category_name` (read-only) shows.
 */
export interface SharedFullBudgetEntry extends RecurringEntryDetail {
  view: 'shared_full'
  category_name: string | null
}

/** `view` "limited": the allowlist for everyone else. */
export interface LimitedBudgetEntry {
  view: 'limited'
  id: number
  permissions: RecordPermissions
  created_by: string | null
  display_name: string | null
  amount: number
  /** What the next occurrence bills (STU-660); null when none remains. Absent from an older API. */
  next_occurrence_amount?: number | null
  currency: CurrencyCode
  entry_type: BudgetEntryType
  cadence: RecurrenceFrequency
  next_occurrence: string
  end_date: string | null
  category_name: string | null
  account: AccountRef | null
  counterpart: AccountRef | null
  tags: TagRef[]
}

/** A recurring entry as the API returns it; narrow on `view` before reading a field Limited lacks. */
export type BudgetEntry = FullBudgetEntry | SharedFullBudgetEntry | LimitedBudgetEntry

/**
 * POST /budget-entries/ and PUT /budget-entries/{id}. A non-creator editing a
 * `shared_full` entry must not send `category_id` or `allocation_id`.
 */
export type BudgetEntryInput = Partial<
  Omit<
    FullBudgetEntry,
    'id' | 'view' | 'tags' | 'permissions' | 'created_by' | 'created_at' | 'updated_at' | 'occurrences_paid' | 'kind'
    | 'installment_reviewed' | 'auto_post_enabled' | 'settlement' | 'end_date' | 'next_occurrence_amount'
    | 'archived' | 'archive_state'
  >
> &
  TagIdsInput & {
    /** The end date; on PUT, `null` clears a stored one (an omitted field is kept). */
    end_date?: string | null
    /** Installments paid before import with no linked transaction. */
    occurrences_paid_offset?: number
    /**
     * PUT only: the `updated_at` of the entry the form loaded, sent back unchanged.
     * `null` is sent for an entry never updated; only an absent field skips the
     * check. The server refuses with 409 when the entry has changed since.
     */
    expected_updated_at?: string | null
  }

// ─── Transaction ─────────────────────────────────────────────────────────────

export type TransactionType = 'debit' | 'credit' | 'transfer'

/** The fields a transaction has in every shape except Limited. */
interface TransactionDetail {
  id: number
  account_id: number
  amount: number
  currency: CurrencyCode
  projected_amount?: number
  projected_currency?: CurrencyCode
  original_amount?: number
  original_currency?: CurrencyCode
  exchange_rate?: number
  /**
   * Transfers: what the destination received, in its own currency. Null (or absent)
   * means the same as `amount`; required to post a transfer between currencies.
   * Not on `LimitedTransaction`.
   */
  received_amount?: number | null
  description?: string
  transaction_type: TransactionType
  transaction_date: string
  posting_date?: string
  is_posted: boolean
  is_reconciled: boolean
  is_recurring: boolean
  recurrence_frequency?: RecurrenceFrequency
  /** Loan payments: interest (the amount is principal). */
  transfer_fee: number
  transfer_from_account_id?: number
  transfer_to_account_id?: number
  /**
   * Set on every transfer into a loan recorded through the API (the loan payment and
   * prepayment endpoints, a generic create, a materialised recurring entry, an edit
   * that retargets a row into a loan, posting a legacy planned row). Null on other
   * transactions and on legacy transfers into a loan, which an otherwise unchanged
   * edit leaves null; a posted legacy transfer into a loan cannot be unposted.
   */
  loan_payment_kind?: LoanPaymentKind | null
  /** The caller's tags on the transaction. */
  tags: TagRef[]
  created_at: string
  /** The row's version, sent back unchanged as `expected_updated_at`; null when it was never edited. */
  updated_at?: string | null
  permissions: RecordPermissions
  /** Who created the transaction ("First L."). */
  created_by: string | null
  /**
   * On a due-list row that pays a card or loan: what that account owed when the list was read, sent back
   * unchanged with the payment (`docs/idempotency.md`, "Payments from the due list").
   */
  due_marker?: string
}

/** `view` "full": the creator's own transaction. */
export interface FullTransaction extends TransactionDetail {
  view: 'full'
  category_id?: number
  allocation_id?: number
  budget_entry_id?: number
  /** An uploaded receipt is `/api/v1/transactions/{id}/receipt`, fetched with the bearer token. */
  receipt_url?: string
  invoice_url?: string
}

/**
 * `view` "shared_full": an editor's or admin's view of someone else's transaction.
 * Category, allocation, recurring-entry link and attachments stay the creator's, so
 * only `category_name` (read-only) shows and an edit must not send those fields.
 */
export interface SharedFullTransaction extends TransactionDetail {
  view: 'shared_full'
  category_name: string | null
}

/**
 * `view` "limited": the allowlist for everyone else. A payment into a loan or card the
 * caller can't view has a null `transfer_fee` and `amount` is the whole payment.
 */
export interface LimitedTransaction {
  view: 'limited'
  id: number
  permissions: RecordPermissions
  created_by: string | null
  /** ISO datetime. */
  date: string
  display_description: string | null
  amount: number
  transfer_fee: number | null
  currency: CurrencyCode
  transaction_type: TransactionType
  is_posted: boolean
  category_name: string | null
  account: AccountRef | null
  counterpart: AccountRef | null
  tags: TagRef[]
  /** The row's version (null when never edited), present only when the caller may delete, post or revert it. */
  updated_at?: string | null
}

/** A transaction as the API returns it; narrow on `view` before reading a field Limited lacks. */
export type Transaction = FullTransaction | SharedFullTransaction | LimitedTransaction

/** A full row in a budget window's drill-down: `missing_rate` is true when its currency has no rate. */
export interface FullBudgetTransaction extends FullTransaction {
  missing_rate: boolean
}

/** A row of GET /allocations/{id}/transactions, redacted as GET /transactions redacts it. */
export type BudgetTransaction = FullBudgetTransaction | SharedFullTransaction | LimitedTransaction

/**
 * POST /transactions/ and PUT /transactions/{id}. A non-creator editing a
 * `shared_full` transaction must not send `category_id`, `allocation_id`,
 * `budget_entry_id`, `receipt_url` or `invoice_url`.
 */
export type TransactionInput = Partial<
  Omit<FullTransaction, 'id' | 'view' | 'tags' | 'permissions' | 'created_by' | 'created_at' | 'updated_at' | 'due_marker'>
> &
  TagIdsInput & {
    /**
     * PUT only: the `updated_at` of the copy the change was made from, sent back unchanged (null included). The
     * server refuses with 409 `stale_copy` when the row has changed since; only an absent field skips the check.
     */
    expected_updated_at?: string | null
    /**
     * PUT only, posting a held transfer into a card or loan: the marker of the due-list row it was posted from. The
     * server refuses with 409 `due_changed` when what the account owes has changed since.
     */
    due_marker?: string
  }

/**
 * What the reply to DELETE or PUT /transactions/{id} adds when the payment came off its bill and the bill got its date back
 * (STU-1043). A repeated request with the same key is answered without it.
 */
export interface BillDueAgainReply {
  bill_due_again: {
    entry_id: number
    /** YYYY-MM-DD */
    due_date: string
    autopay_off: boolean
  }
}

/**
 * `repeat` of POST /transactions/repeating: the schedule of the entry the transaction
 * starts. Its first occurrence is the transaction's date, so no date is sent; the API
 * refuses any other field and a semi-monthly cadence.
 */
export interface RepeatScheduleInput {
  cadence: RecurrenceFrequency
  anchor_day?: number | null
  day_rule?: DayRule | null
  end_mode: EndMode
  end_date?: string
  max_occurrences?: number
  billing_kind?: BillingKind | null
  settlement: Settlement
  /**
   * The entry's amount, for the payments after the first, in the transaction's face
   * currency (STU-631: an installment split from its total). Omitted: the transaction's.
   */
  amount?: number
  /**
   * The entry's last payment when it differs from `amount` (STU-658: the bank rule puts the
   * rounding difference on the last). Needs a finite `max_occurrences`. Omitted: none.
   */
  final_amount?: number
}

/**
 * POST /transactions/repeating: add a transaction and start the recurring entry it is the
 * first occurrence of, in one commit. The transaction carries no `budget_entry_id`, and its
 * description (required) is the entry's name.
 */
export interface RepeatingTransactionInput {
  transaction: TransactionInput
  repeat: RepeatScheduleInput
}

/**
 * POST /transactions/{id}/repeat: save edits to an existing transaction and start the
 * recurring entry it becomes the first occurrence of, in one commit. `transaction` holds
 * only the fields being changed and carries no `budget_entry_id` (not even null).
 */
export interface RepeatEditInput {
  transaction: Partial<TransactionInput>
  repeat: RepeatScheduleInput
}

/** POST /transactions/repeating (201): the transaction and the entry it started. */
export interface RepeatingCreated {
  transaction: Transaction
  entry: BudgetEntry
}

/** POST /budget-entries/{id}/materialize. */
export interface BudgetEntryMaterializeInput {
  /** The occurrence being recorded. The server reads its day in UTC, so send `YYYY-MM-DDT00:00:00Z`. Defaults to `next_occurrence`. */
  occurrence_date?: string
  /** The day it was paid. Defaults to the occurrence. */
  transaction_date?: string
  /**
   * What was charged, in the account's currency. Required when the entry's currency
   * differs from its account's.
   */
  amount?: number
  /**
   * The currency `amount` is in: the held payment's (`EntryOccurrence.held_currency`), or for a new one that of the
   * account it goes on. The server answers 400 when it is another one. Without an `amount` it is not read.
   */
  amount_currency?: CurrencyCode
  /**
   * True when the person was told that they already hold a payment for the date on another account
   * (`EntryOccurrence.held_elsewhere`) and wants to record a second one. The server answers 409 without it. Without such
   * a payment it changes nothing.
   */
  second_payment?: boolean
  /** Advance `next_occurrence` to the following one. Defaults to true. */
  advance?: boolean
  /**
   * Pay from: the account this occurrence's new transaction goes on, for an open-ended expense's
   * creator. Absent, or the entry's own account, records it on the entry's account as before.
   */
  account_id?: number
  /** True also makes `account_id` the entry's account. Ignored without an `account_id` other than the entry's. */
  make_entry_account?: boolean
  /**
   * False records a card expense's occurrence as charged: one pending card debit linked
   * to it. Any other entry answers 400. Defaults to true (posted).
   */
  is_posted?: boolean
  /** Transfer entries only: the fee charged on the source. */
  transfer_fee?: number
  /**
   * Transfer entries only: what the destination received, in its own currency.
   * Required when the destination's currency differs from the source's.
   */
  received_amount?: number
  /**
   * What the person saw when they confirmed: the occurrence's effective date (`YYYY-MM-DD`) and its amount, in the
   * entry's own currency. Sent together, with `occurrence_date`; the server refuses with 409 `due_changed` when either
   * is no longer so.
   */
  confirmed_due_date?: string
  confirmed_amount?: number
  /** With the confirmed fields, for an entry that pays a card or loan: the marker of its due-list row. */
  due_marker?: string
}

/** 409 on a payment that was confirmed against something that has changed since: nothing was recorded. */
export interface DueChanged {
  code: 'due_changed'
  message: string
  /** What `items` lists: a card's statements, a loan's payments, or the recurring entry's own occurrences. */
  source: 'statement' | 'loan' | 'budget_entry'
  source_id: number
  name: string
  currency: CurrencyCode
  /** What is owed now, by date; empty when nothing is. */
  items: DueChangedItem[]
  total: number
}

export interface DueChangedItem {
  /** `YYYY-MM-DD`; null for a statement with no due day. */
  due_date: string | null
  amount: number
}

/** `X-Occurrence-Outcome`: a new row, an existing pending row posted, or a row that was already posted. */
export type OccurrenceOutcome = 'created' | 'posted_pending' | 'already_posted'

/** What the materialise mutation resolves to: the body plus the `X-Occurrence*` headers. */
export interface MaterializeOutcome {
  transaction: Transaction
  outcome: OccurrenceOutcome | null
  /** The occurrence that was recorded. */
  recorded: string | null
  /** Occurrences before it that stay unrecorded. */
  skippedCount: number
  /** The oldest of them, at most 60. */
  skipped: string[]
}

/** One occurrence in GET /budget-entries/{id}/occurrences. */
export interface EntryOccurrence {
  /** The scheduled day: the occurrence's identity, and what Mark paid sends back. */
  occurrence_date: string
  /** Its forced date, or `occurrence_date`. `due` and the default Mark paid day read it. Absent from an older API. */
  effective_date?: string
  due: boolean
  /** A pending row will be posted, a posted one only moves the schedule on, an ambiguous one blocks. */
  linked: 'pending' | 'posted' | 'ambiguous' | null
  /**
   * The currency of the one held (unposted) payment that Mark paid would post; null when there is none or more than
   * one, when this person can't edit it, and when the date is already paid. Absent from an older API.
   */
  held_currency?: CurrencyCode | null
  /**
   * This person holds an unposted payment of their own for it on another account, which the schedule doesn't count, and
   * nothing else pays it: recording it adds a second payment. Absent from an older API.
   */
  held_elsewhere?: boolean
  /** Unrecorded occurrences before this one. */
  skipped_before: number
  /**
   * Walked occurrences omitted from the list immediately before this one; 0 when adjacent.
   * Absent from an older API.
   */
  omitted_before?: number
}

/** GET /budget-entries/{id}/occurrences?include=YYYY-MM-DD */
export interface EntryOccurrences {
  entry_id: number
  /** The Manila calendar day. */
  today: string
  capped: boolean
  kind: RecurringKind | null
  due_unposted: number
  /**
   * The oldest and latest due unposted occurrence over the whole walk (YYYY-MM-DD), not just
   * the listed part; null when `due_unposted` is 0. Absent from an older API.
   */
  oldest_due?: string | null
  latest_due?: string | null
  /**
   * The first unrecorded occurrence of the complete walk (YYYY-MM-DD), whether or not it is
   * listed; null when none. Absent from an older API.
   */
  oldest_unrecorded?: string | null
  /** Walked occurrences left out of the list. */
  omitted: number
  occurrences: EntryOccurrence[]
}

/** POST /budget-entries/{id}/materialize-due */
export interface MaterializeDueResult {
  entry_id: number
  results: Array<{
    occurrence_date: string
    outcome: OccurrenceOutcome
    transaction: Transaction
  }>
  next_occurrence: string
  is_active: boolean
}

// ─── Wishlist ────────────────────────────────────────────────────────────────

export type WishlistItemPriority = 'low' | 'medium' | 'high' | 'critical'

/** How a wishlist purchase is paid: in full, or as monthly installments on a credit card. */
export type WishlistPaymentPlan = 'full' | 'installment'

export interface WishlistItem {
  id: number
  user_id: number
  name: string
  estimated_cost: number
  currency: CurrencyCode
  priority: WishlistItemPriority
  category_id?: number
  url?: string
  notes?: string
  target_date?: string
  is_purchased: boolean
  purchased_at?: string
  /** The account the purchase is paid from; installments need a credit card. Null when none is chosen. */
  account_id?: number | null
  payment_plan: WishlistPaymentPlan
  /** 2 to 60, on an installment only; null for a full payment. */
  installment_months?: number | null
  /** The card installment (a recurring entry) that marking the item purchased created. While set, the payment fields are locked (409). */
  installment_entry_id?: number | null
  created_at: string
  updated_at?: string
  /** What a write did besides saving the item, for the client to show (for example, un-marking keeps the installment); null otherwise. */
  notice?: string | null
}

/**
 * A wishlist item's projection status, first match: `paid_from_savings` (paid from one of
 * your own savings accounts), `not_estimated` (no full month of history), `incomplete`
 * (money or goals in more than one currency), `no_projection` (no income in its currency),
 * `no_room` (its rate is 0), `beyond_horizon` (more than 60 months away), `dated`.
 * Only a `dated` item has a date.
 */
export type WishlistProjectionStatus =
  | 'paid_from_savings' | 'not_estimated' | 'incomplete' | 'no_projection' | 'no_room'
  | 'beyond_horizon' | 'dated'

/** The free-flow figure an item's rate is: a critical item's net flow, a want's free flow. */
export type WishlistRateBasis = 'net_flow' | 'free_flow'

export interface WishlistReadiness {
  item_id: number
  name: string
  estimated_cost: number
  /** The item's currency: `monthly_disposable` is that currency's disposable row. */
  currency: string
  /** The recurring-entry figure, kept for compatibility. */
  monthly_disposable: number
  /** The item's rate (its `basis` figure), 0 when it has none. */
  savings_rate: number
  /** @deprecated Read `estimated_date`: 9999 unless the item is `dated`. */
  months_needed: number
  /** @deprecated Read `estimated_date`: a placeholder date unless the item is `dated`. */
  estimated_purchase_date: string
  affordable_now: boolean
  /** Why there is no date, when there isn't one (the projection note). */
  note: string | null
  /** Set only when `projection_status` is `dated`. */
  estimated_date?: string | null
  basis?: WishlistRateBasis | null
  projection_status?: WishlistProjectionStatus | null
  projection_note?: string | null
}

export interface WishlistPlanItem {
  item_id: number
  name: string
  estimated_cost: number
  /** Null unless the item is `dated` and the queue in its currency dates it. */
  estimated_purchase_date: string | null
  /** Months behind every earlier queued item in its currency; 0 outside the queue or with no rate. */
  cumulative_months: number
  /** Why there is no date, when there isn't one. */
  note?: string | null
  currency?: string | null
  priority?: WishlistItemPriority | null
  basis?: WishlistRateBasis | null
  /** The item on its own; the queue may still leave a `dated` item without a date (`queue_note`). */
  projection_status?: WishlistProjectionStatus | null
  projection_note?: string | null
  queue_note?: string | null
  /** A critical item whose currency row is `ok` only: the month's net flow if bought now. */
  net_flow_after?: number | null
  /** A critical item only: about how much of it comes out of saving; null with no net flow. */
  from_saving?: number | null
}

/** An installment item, listed apart from the save-up queue: it is paid monthly on its card. */
export interface WishlistPlanInstallment {
  item_id: number
  name: string
  estimated_cost: number
  currency: string
  account_id?: number | null
  installment_months: number
  monthly_amount: number
  final_amount: number
}

export interface WishlistPlan {
  /** The recurring-entry figure, kept for compatibility. */
  monthly_disposable: number
  /** The default currency's free flow when that row is `ok`, else 0. */
  savings_rate: number
  items: WishlistPlanItem[]
  installments: WishlistPlanInstallment[]
  /** The free-flow rows the items are dated from, per currency. */
  net_flow?: WishlistFreeFlowRow[]
}

/**
 * A free-flow row's status, first match: `not_estimated` (no full month of history),
 * `incomplete` (money or goals in more than one currency), `no_projection` (no income
 * in the currency), `ok`.
 */
export type FreeFlowStatus = 'not_estimated' | 'incomplete' | 'no_projection' | 'ok'

/** One currency's monthly free flow, averaged over the last `sample_months` full months. */
export interface WishlistFreeFlowRow {
  currency: string
  status: FreeFlowStatus
  sample_months: number
  /** Null when `not_estimated`. When `incomplete`, from the rows that could be read (partial). */
  income: number | null
  spending: number | null
  debt_paid: number | null
  saved: number | null
  /** Null unless the status is `ok`. */
  net_flow: number | null
  /** Null when `not_estimated` or `incomplete`. */
  goal_top_up: number | null
  reserved: number | null
  /** Null unless the status is `ok`. 0 in every currency when any currency has a shortfall. */
  free_flow: number | null
  shortfall: number | null
}

/** A savings goal that can reserve, in rank order, in its own currency. */
export interface WishlistFreeFlowGoal {
  allocation_id: number
  rank: number | null
  currency: string
  /** The four figures are null when the caller is `not_estimated` or `incomplete`. */
  pace: number | null
  fed: number | null
  top_up: number | null
  /** Set only in a currency whose row is `ok`: the top-up not covered, 0 when covered. */
  underfunded: number | null
  /** A top-up in a currency with no income: it cannot be placed. */
  unreserved: boolean
  /** Past its target date: it reserves all it still needs, every month. */
  overdue: boolean
}

/** `GET /wishlist/free-flow`. */
export interface WishlistFreeFlow {
  rows: WishlistFreeFlowRow[]
  goals: WishlistFreeFlowGoal[]
  /** The known limitations, for the "based on your last N full months" note. */
  limitations: string[]
}

/** `fits` and `over` are verdicts; `unknown` means there is not enough data (see `reason`). */
export type WishlistCheckStatus = 'fits' | 'over' | 'unknown'

/** One month of the outlook, in the item's currency. */
export interface WishlistOutlookMonth {
  /** YYYY-MM */
  month: string
  /** Null when a card installment that month has no stored rate into the item's currency. */
  existing_installments: number | null
  /** Null when an item whose installment is already linked has no stored rate for the month. */
  this_item: number | null
  /** Null whenever `existing_installments` or `this_item` is. */
  total: number | null
  /**
   * That month's projected net from the cash-flow forecast, in the item's currency.
   * Null when the forecast has nothing in that currency (the outlook's `note` says so).
   */
  disposable: number | null
  /**
   * `disposable` less `this_item`; `disposable` itself for an item whose installment
   * entry exists (already in the forecast). Null when either figure is null.
   */
  net_difference: number | null
}

/** This item alone (its monthly amount, or the full price) against its rate (`available`). */
export interface WishlistDisposableCheck {
  status: WishlistCheckStatus
  currency: string
  amount: number
  /** The recurring-entry figure, kept for compatibility. */
  monthly_disposable?: number | null
  /** `available` less this item. */
  after_purchase?: number | null
  reason?: string | null
  basis?: WishlistRateBasis | null
  /** The item's rate; null when it has none (`status` is then `unknown`). */
  available?: number | null
}

/** The full price against the card's available credit now, in the card's currency. */
export interface WishlistCreditCheck {
  status: WishlistCheckStatus
  currency?: string | null
  amount?: number | null
  available?: number | null
  limit?: number | null
  reason?: string | null
}

/** `GET /wishlist/{id}/outlook`. */
export interface WishlistOutlook {
  item_id: number
  currency: string
  payment_plan: WishlistPaymentPlan
  estimated_cost: number
  installment_months?: number | null
  monthly_amount?: number | null
  final_amount?: number | null
  months: WishlistOutlookMonth[]
  note?: string | null
  disposable_check: WishlistDisposableCheck
  /** Present for an item paid from a credit card account only. */
  credit_check?: WishlistCreditCheck | null
  projection_status?: WishlistProjectionStatus | null
  projection_note?: string | null
}

// ─── Shared Response Wrappers ─────────────────────────────────────────────────

export interface PaginatedResponse<T> {
  items: T[]
  total: number
  has_more: boolean
}

/**
 * GET /allocations/{id}/transactions: the rows one budget window counts, newest first
 * (date, then id), paged like GET /transactions. `currency_subtotals` is each currency's
 * signed net before conversion; `converted_total` equals the window's `spent` on every page.
 */
export interface BudgetTransactionPage extends PaginatedResponse<BudgetTransaction> {
  currency_subtotals: Record<string, number>
  converted_total: number
}

/** A balance-history row the caller sees in full (`full` or `shared_full`). */
export interface DetailedBalanceHistoryEntry {
  view: 'full' | 'shared_full'
  date: string
  /** The row's signed effect on this account. */
  amount: number
  balance_after: number
  balance: number
  transaction_id: number
  display_description: string | null
}

/** A balance-history row for a record the caller sees Limited. */
export interface LimitedBalanceHistoryEntry {
  view: 'limited'
  date: string
  amount: number
  balance_after: number
  display_description: string | null
}

export type BalanceHistoryEntry = DetailedBalanceHistoryEntry | LimitedBalanceHistoryEntry

export interface AccountBalance {
  account_id: number
  current_balance: number
  calculated_balance: number
  balance_history: BalanceHistoryEntry[]
}

export interface AllocationProgress {
  allocation_id: number
  current_amount: number
  target_amount?: number
  progress_percentage: number
  monthly_target?: number
  monthly_progress: number
  remaining_amount: number
  target_date?: string
  days_remaining?: number
}

export interface GoalsSummary {
  total_goals: number
  total_target_amount: number
  total_current_amount: number
  total_progress_percentage: number
  goals: Array<{
    id: number
    name: string
    target_amount?: number
    current_amount: number
    progress_percentage: number
    target_date?: string
  }>
}

export interface TransactionSummary {
  /** The bounds that were sent; null on a side the request left open. */
  period: {
    start_date: string | null
    end_date: string | null
  }
  summary: {
    total_income: number
    total_expenses: number
    net_flow: number
    transaction_count: number
  }
  category_breakdown: Record<string, { income: number; expenses: number }>
  /**
   * The `summary` and `category_breakdown` above are the default currency only
   * (`summary.transaction_count` stays the total). One row per currency, default first.
   */
  by_currency: TransactionSummaryCurrencyRow[]
  /**
   * The "paid from other accounts" line, one row per currency (empty when there is none).
   * Never part of `summary`, `category_breakdown` or `by_currency`.
   */
  household_private: TransactionSummaryHouseholdRow[]
}

/**
 * One currency's "paid from other accounts" line of GET /transactions/summary/period:
 * posted Household debits a member made on their own accounts the caller can't view,
 * in each record's currency. Not in `summary`, `category_breakdown` or `by_currency`.
 */
export interface TransactionSummaryHouseholdRow {
  currency: CurrencyCode
  total_expenses: number
  transaction_count: number
  category_breakdown: Record<string, number>
}

/** One currency's row of GET /transactions/summary/period; a row counts in its account's currency. */
export interface TransactionSummaryCurrencyRow {
  currency: CurrencyCode
  total_income: number
  total_expenses: number
  /** Cross-currency transfers between cash accounts: neither income nor expense. */
  moved_in: number
  moved_out: number
  /** `total_income - total_expenses + moved_in - moved_out`. */
  net_flow: number
  transaction_count: number
  category_breakdown: Record<string, { income: number; expenses: number }>
}

// ─── Forecast ────────────────────────────────────────────────────────────────

/*
 * Every projection is split by account currency (STU-236). On each response the bare
 * scalars (`total`, `monthly_income`, a period's `income` and `closing_balance`, a
 * timeline's `closing_balance`, `available_cash`, ...) mean the user's DEFAULT
 * currency only, and `by_currency` carries one row per currency, default first. Never
 * add a scalar to a figure in another currency. `currencies` lists the currencies to
 * offer (select `currencies[0]`); `fx` describes the rates the full rows used.
 */

/**
 * The labels on a full row whose figure was converted into the row's currency at a
 * stored rate (`estimated`), or could not be (`unconverted`, no stored rate). They
 * are absent from a row that needed no conversion, and from every Limited row.
 */
export interface Estimate {
  /** The figure is an estimate at `rate`, not an actual charge. */
  estimated: true
  /** Instead of `estimated`: no rate is stored, so the row's `amount` is null or left out of totals. */
  unconverted: true
  /**
   * The row's own figure, in `original_currency`. `original_amount`, `original_currency`
   * and `rate` are absent on a statement estimated from more than one currency.
   */
  original_amount?: number
  original_currency?: CurrencyCode
  /** Units of the row's `currency` per unit of `original_currency`. */
  rate?: number
  /** ISO date the rate is for. */
  rate_as_of: string
  /** The stored rate is more than 24 hours old. */
  rate_stale: boolean
}

/** One pair in `fx.rates`: only pairs used by full rows. */
export interface FxRate {
  base: CurrencyCode
  quote: CurrencyCode
  /** Units of `quote` per unit of `base`. */
  rate: number
  /** ISO date. */
  as_of: string
  /** The rate provider, e.g. `currency-api`; show it as the attribution. */
  source: string
  stale: boolean
}

/** `fx` on a projection response. */
export interface FxMeta {
  rates: FxRate[]
  /** Full rows with no stored rate; they are listed but moved no cash. */
  unconverted_count: number
}

/** The keys every projection response adds next to its scalars. */
export interface ProjectionMeta {
  /** Viewable accounts' currencies plus those of full rows; no placeholder. Select `[0]`. */
  currencies: CurrencyCode[]
  fx: FxMeta
}

/** GET /forecast/cashflow. Each period's scalars are the default currency only. */
export interface CashflowResponse extends ProjectionMeta {
  periods: ForecastPeriod[]
  months: number
}

/**
 * What a limited event is, without naming its (possibly hidden) source. `household` is
 * the sharer's Household-tagged bill on an account outside the Household view: it has
 * `cash_delta` 0 (it moves none of the viewer's cash), so list its `face_amount`, and
 * it does not say whether it is money in or out.
 */
export type LimitedEventKind = 'expense' | 'income' | 'transfer' | 'loan_payment' | 'card_payment' | 'household'

/**
 * A projected event the caller sees Limited (upcoming, payables, timeline, dashboard).
 * Full events keep their old shape and have no `view` key, so narrow with
 * `isLimitedEvent`. `public_id` is opaque and only unique within one response.
 */
export interface LimitedEvent {
  view: 'limited'
  public_id: string
  /** ISO date. */
  date: string
  original_date: string | null
  overdue: boolean
  display_name: string
  face_amount: number
  /** Signed effect on the caller's cash. */
  cash_delta: number
  currency: CurrencyCode
  account: AccountRef | null
  kind: LimitedEventKind
}

/** A limited event on the timeline, with the running balance after it. */
export interface LimitedTimelineEvent extends LimitedEvent {
  running_balance: number
}

/** GET /forecast/upcoming: a full item has no `view` key. */
export interface UpcomingItem extends Partial<Estimate> {
  view?: undefined
  name: string
  /** In `currency`. Null only when `unconverted` (no stored rate). */
  amount: number | null
  due_date: string
  entry_type: string
  source: 'budget_entry' | 'transaction' | 'statement' | 'loan'
  source_id: number | null
  /**
   * Present (true) on the caller's own Household occurrence in their own Household
   * view: a Household-tagged bill on an account outside the view. `amount` is what
   * is still unpaid by the view's accounts.
   */
  household_occurrence?: true
  /**
   * The currency of `amount`: the item's cash leg, or its in-scope account. A
   * cross-currency event is one item per currency. Present on every full item.
   */
  currency?: CurrencyCode
  /**
   * Budget-entry items: the occurrence this item stands for (`YYYY-MM-DD`). An overdue
   * capped occurrence is listed on the window start, so `due_date` differs.
   */
  occurrence_date?: string
  /** Loan items: the scheduled due date (`YYYY-MM-DD`), when the date was forced. */
  loan_due_date?: string
  /** The item's real day (`occurrence_date` for a budget entry) is before today on the Manila calendar. */
  overdue?: boolean
  /** Any item listed overdue on the window start: its real day (`YYYY-MM-DD`); `due_date` is the listing day. */
  original_date?: string
  /** Snapshot budget-entry items only: the entry's derived kind (null for income and transfers). */
  kind?: RecurringKind | null
  /** Snapshot budget-entry items only: the Transactions card tab that lists the entry (null: Due and Upcoming). */
  plan_kind?: PlanKind | null
  /** Snapshot budget-entry items only: how it settles, from the flag (null: the item names no settlement). */
  settlement?: Settlement | null
  /** Snapshot budget-entry items only: the caller can record this occurrence. */
  can_mark_paid?: boolean
  /** What the card or loan it pays owed when the list was read, sent back unchanged with the payment. */
  due_marker?: string
}

/** GET /forecast/upcoming. No `by_currency`: the list has no totals. */
export interface UpcomingResponse extends ProjectionMeta {
  items: UpcomingItemOrEvent[]
  days: number
}

export type UpcomingItemOrEvent = UpcomingItem | LimitedEvent

/** A payable (cash outflow) as GET /forecast/payables and the dashboard list it; a full one has no `view` key. */
export interface Payable extends Partial<Estimate> {
  view?: undefined
  due_date: string
  name: string
  amount: number
  source: 'budget_entry' | 'transaction' | 'statement' | 'loan'
  source_id: number | null
  account_id: number | null
  account_name: string | null
  overflow_account_id: number | null
  overflow_account_name: string | null
  /** The currency of `amount`. */
  currency?: CurrencyCode
  /** Budget-entry rows: the occurrence this payable stands for (`YYYY-MM-DD`). */
  occurrence_date?: string
  /** Loan rows: the scheduled due date (`YYYY-MM-DD`), which a forced `due_date` or `original_date` leaves as the identity. */
  loan_due_date?: string
  /** The row's real day (`occurrence_date` for a budget entry) is before today on the Manila calendar. */
  overdue?: boolean
  /** Rows listed overdue on the window start: the real day (`YYYY-MM-DD`); `due_date` is the listing day. */
  original_date?: string
  /** Snapshot budget-entry rows only: the entry's derived kind (null for income and transfers). */
  kind?: RecurringKind | null
  /** Snapshot budget-entry rows only: the Transactions card tab that lists the entry (null: Due and Upcoming). */
  plan_kind?: PlanKind | null
  /** Snapshot budget-entry rows only: how it settles, from the flag (null: the row names no settlement). */
  settlement?: Settlement | null
  /** Snapshot budget-entry rows only: the caller can record this occurrence. */
  can_mark_paid?: boolean
  /** Statement rows: the statement's close day (`YYYY-MM-DD`). */
  statement_close?: string
  /** What the card or loan it pays owed when the list was read, sent back unchanged with the payment. */
  due_marker?: string
}

export type PayableOrEvent = Payable | LimitedEvent

/** Type guard for the forecast unions: a full event has no `view`. */
export function isLimitedEvent<T extends { view?: string }>(event: T): event is Extract<T, { view: 'limited' }> {
  return event.view === 'limited'
}

/** One currency's row of GET /forecast/disposable and the snapshot's `monthly_summary`. */
export interface MonthlyDisposableCurrencyRow {
  currency: CurrencyCode
  monthly_income: number
  monthly_expenses: number
  /** Money moved across currencies between cash accounts: neither income nor expense. */
  moved_in: number
  moved_out: number
  /** `monthly_income - monthly_expenses + moved_in - moved_out`. */
  monthly_disposable: number
}

/** GET /forecast/disposable: the scalars are the default currency only. */
export interface DisposableResponse extends MonthlyDisposable, ProjectionMeta {
  by_currency: MonthlyDisposableCurrencyRow[]
}

// ─── Cash-flow timeline (pre-due-date solvency) ───────────────────────────────

/** The timeline never sends `unconverted` (STU-306), so the type cannot carry it. */
export interface CashflowTimelineEvent extends Partial<Omit<Estimate, 'unconverted'>> {
  /** A full event has no `view` key; a limited one is a `LimitedTimelineEvent`. */
  view?: undefined
  /** The currency of `amount` and `running_balance`: the currency row the event sits in. */
  currency?: CurrencyCode
  date: string
  name: string
  /** Signed: positive = inflow, negative = outflow. */
  amount: number
  type: string
  /**
   * Where the event came from. `statement` is a credit card's derived payable for
   * one billing cycle — its `source_id` is the CARD's account id, not a transaction.
   * `loan` is a loan's payable for one due date — its `source_id` is the LOAN's
   * account id, and the outflow sits on the loan's paying account. Any event paying
   * a loan the caller cannot access (`loan`, `transaction` or `budget_entry`) has a
   * null `source_id` and is a neutral "Loan payment".
   */
  source: 'budget_entry' | 'transaction' | 'statement' | 'loan'
  source_id: number | null
  /** Names this event within the response; an `OverflowMove.event_id` points at it. */
  event_id: string
  running_balance: number
  /**
   * The accounts the event moves cash on, one per cash leg, in any currency (a
   * cross-currency transfer names both sides in both rows). Read it with
   * `timelineEventAccountLabel`.
   */
  accounts?: TimelineEventAccount[]
  /**
   * The card, loan or spending wallet the event pays into, which no cash leg names:
   * a planned or recurring transfer into one, a statement (its card) or a loan payable
   * (its loan). Null for every other event, and for a destination outside the caller's
   * scope (an inactive wallet, say). The API sends it on every full event.
   */
  to_account?: TimelineEventDestination | null
}

/**
 * One cash leg of a full timeline event. `amount` is signed and in `currency`.
 * A leg with no account (an accountless entry) has null `account_id` and `account_name`.
 */
export interface TimelineEventAccount {
  account_id: number | null
  account_name: string | null
  amount: number
  currency: CurrencyCode | null
}

/** The card, loan or spending wallet a full timeline event pays into, in its own currency. */
export interface TimelineEventDestination {
  account_id: number
  account_name: string
  currency: CurrencyCode | null
}

/** The scope of a timeline projected for one account (`?account_id=`). */
export interface TimelineAccountScope {
  account_id: number
  account_name: string | null
  currency: CurrencyCode
}

export interface CashflowShortfall {
  date: string
  name: string
  balance_after: number
  /** Present on `by_currency` rows and on the default-currency scalars. */
  currency?: CurrencyCode
}

export interface AccountShortfall {
  currency?: CurrencyCode
  date: string
  name: string
  account_id: number
  account_name: string | null
  /** How much the funding account is still short after overflow. */
  short_amount: number
  overflow_used: number
}

/** What one currency's timeline holds (and, for the default currency, the response's scalars). */
export interface CashflowTimelineBody {
  opening_balance: number
  lowest_balance: number
  /** null => the opening balance is the lowest point in the window. */
  trough_date: string | null
  closing_balance: number
  shortfall: boolean
  shortfalls: CashflowShortfall[]
  account_shortfalls: AccountShortfall[]
  /** Each projection-cash account's opening and closing balance over the window. */
  by_account: TimelineAccountBalance[]
  unassigned_closing: number
  overflow_moves: OverflowMove[]
  events: Array<CashflowTimelineEvent | LimitedTimelineEvent>
}

/** One account's opening and closing balance over a timeline window. */
export interface TimelineAccountBalance {
  account_id: number
  account_name: string | null
  opening_balance: number
  closing_balance: number
  currency?: CurrencyCode
}

/** Money moved in one group of a forecast's days, `start` to `end` inclusive. Both amounts are zero or more. */
export interface CashflowGroup {
  start: string
  end: string
  money_in: number
  money_out: number
}

/** The balance after a day's last event, or the day before's when nothing happens. */
export interface CashflowDayBalance {
  date: string
  balance: number
}

/** A currency's first shortfall explained: the days until income comes and the largest bills up to it. */
export interface CashflowShortfallFacts {
  status: 'shortfall' | 'no_shortfall' | 'no_events'
  /** Only with `shortfall`. */
  first?: CashflowShortfall & {
    /** 0 => later the same day; null => none comes in the period. */
    days_until_income: number | null
    bills: { date: string; name: string | null; amount: number }[]
  }
}

/**
 * One currency's timeline: every figure and event is in `currency`. The last three are there only when the request
 * names a `horizon`.
 */
export interface CashflowTimelineCurrencyRow extends CashflowTimelineBody {
  currency: CurrencyCode
  groups?: CashflowGroup[]
  /** Every day of the period, in order. */
  daily_balances?: CashflowDayBalance[]
  shortfall_facts?: CashflowShortfallFacts
}

/** The periods a forecast can be asked for by name. */
export type ForecastHorizon = '30d' | '60d' | '90d' | '6m' | 'eoy'

/**
 * GET /forecast/timeline. The scalars (balances, shortfalls, events) are the default
 * currency's timeline only; `by_currency` has one row per currency, default first.
 * With `?account_id=` it is that one account's timeline: `by_currency`, `currencies`
 * and the scalars are the account's currency only, and `account` echoes the scope
 * (null when pooled).
 */
export interface CashflowTimeline extends CashflowTimelineBody, ProjectionMeta {
  window_start: string
  window_end: string
  by_currency: CashflowTimelineCurrencyRow[]
  account?: TimelineAccountScope | null
  /** With a `horizon` only: whether today is the period's last day. */
  ends_today?: boolean
  /** With a `horizon` only: what each of `groups` spans. */
  grouping?: 'day' | 'week' | 'month'
  /** Only with `estimate=true`, which needs a `horizon`. */
  estimate?: SpendingEstimate
}

/** A large single purchase; `amount` is what its refunds left of it. */
export interface EstimatedOneOff {
  transaction_id: number
  date: string
  amount: number
  /** null: an account the caller isn't shown. */
  account_id: number | null
  /** The caller's own category, else null. */
  category_id: number | null
  category: string
}

/** What a category adds to a usual month: a month's part of everyday spending and of the one-offs. */
export interface EstimatedCategory {
  kind: 'category' | 'no_category' | 'other_shared' | 'wallets' | 'fees'
  category_id: number | null
  name: string
  everyday: number
  one_offs: number
}

/** Past entries that don't count as everyday spending, by why. */
export interface EstimateLeftOut {
  reason: 'not_spending' | 'linked' | 'scheduled' | 'repeated' | 'own_move' | 'left_out'
  entries: number
  amount: number
}

/** Where the period's estimated purchases go, in the currency they are made in; the four parts add up to `total`. */
export interface EstimatedPurchases {
  total: number
  cash: number
  cards_in_period: number
  /** On card statements due after the period's last day. */
  still_owed_on_cards: number
  absorbed: number
  /** What no balance shows, since it is paid from another currency with no stored rate. */
  unconverted: number
}

export interface EstimateNote {
  kind: 'card_on_purchase_day' | 'no_planned_balance'
  account_id?: number
  account_name?: string | null
  currency?: CurrencyCode
}

/** The estimate of what is spent in one currency when it has figures: `rough_guess` is from one or two months. */
export interface CurrencyEstimateFigures {
  currency: CurrencyCode
  status: 'ok' | 'rough_guess'
  /** Whether it counts for this person unless they say otherwise. */
  counts_by_default: boolean
  /** Full months of history, at most 12. */
  months_used: number
  everyday_level: number
  /** A month's part of the one-offs; 0 below three months. */
  one_off_share: number
  /** Oldest first; none below three months. */
  one_offs: EstimatedOneOff[]
  /** The largest first. */
  categories: EstimatedCategory[]
  left_out: EstimateLeftOut[]
  /** Past entries taken out because the same amount comes every month, oldest first. */
  monthly_repeats: EstimatedOneOff[]
  /** `month` is `YYYY-MM`; `estimate` has the saved adjustment in it. */
  months: { month: string; estimate: number; planned: number; purchases: number }[]
  purchases: EstimatedPurchases
  notes: EstimateNote[]
}

/** The estimate of what is spent in one currency when there are no figures, and why. */
export type CurrencyEstimateMissing = {
  currency: CurrencyCode
  counts_by_default: false
} & (
  /** `starts_on` is the first day there will be one; null with no entry to count from. */
  | { status: 'not_enough_history'; starts_on: string | null }
  | { status: 'not_available'; reason: 'tag' }
)

export type CurrencyEstimate = CurrencyEstimateFigures | CurrencyEstimateMissing

/** The balance at the end of a day less the estimated spending that has reached it, and its likely range. */
export interface EstimatedDay {
  date: string
  estimated: number
  low: number
  high: number
}

/** One currency's days with the estimate, in step with its `daily_balances`. */
export interface EstimatedBalance {
  currency: CurrencyCode
  days: EstimatedDay[]
  estimated_below_zero_on: string | null
  low_below_zero_on: string | null
  /** The estimated balance goes below zero and the planned one doesn't. */
  estimate_only_shortfall: boolean
}

/** The everyday spending that isn't scheduled, estimated from past months. */
export interface SpendingEstimate {
  /** The saved adjustment, in percent. */
  adjust: number
  /** By the currency it is spent in. */
  by_currency: CurrencyEstimate[]
  /** By the currency it is paid from; a balance no estimate reaches isn't listed. */
  balances: EstimatedBalance[]
  fx: FxMeta
}

/** `on` counts every currency that has figures, `default` only those with three full months, `off` none. */
export type EstimateMode = 'on' | 'off' | 'default'

/** PATCH /forecast/estimate-settings: what is sent changes. */
export interface EstimateSettingsUpdate {
  mode?: EstimateMode
  /** From -30 to 30, whole. */
  adjust?: number
}

/** Whether a transaction chosen by hand counts. */
export type EstimateChoice = 'keep' | 'leave_out'

/** The caller's own settings of the estimate, `/forecast/estimate-settings`. */
export interface EstimateSettings {
  mode: EstimateMode
  adjust: number
  /** By name. */
  categories_left_out: { category_id: number; name: string }[]
  /** The transactions chosen by hand, oldest first. */
  entries: {
    transaction_id: number
    choice: EstimateChoice
    date: string
    amount: number
    currency: CurrencyCode
    description: string | null
    account_id: number | null
    account_name: string | null
    category_id: number | null
    category: string | null
  }[]
}

// ─── Dashboard ───────────────────────────────────────────────────────────────

/** One account in the dashboard's balances: every active account the caller can view. */
export interface DashboardAccountBalance {
  id: number
  name: string
  balance: number
  currency: CurrencyCode
  /**
   * Shown, but not counted in available cash or projections. Absent on an account
   * seen only through a Household tag share (`tag_viewer`), which shows no settings.
   */
  is_spending_wallet?: boolean
}

/** A virtual pull from an overflow account to cover a shortfall on its primary. */
export interface OverflowMove {
  date: string
  name: string
  /**
   * The id of the timeline event this move covers: that event's `event_id`, or its
   * `public_id` when limited. Only on moves served with a timeline.
   */
  event_id?: string
  from_account_id: number
  from_account_name: string | null
  to_account_id: number
  to_account_name: string | null
  amount: number
  /** On `by_currency` rows; both accounts are in this currency. */
  currency?: CurrencyCode
}

/** One projection-cash account's closing balance at the end of a forecast period. */
export interface AccountClosing {
  account_id: number
  account_name: string | null
  closing_balance: number
  /** On `by_currency` rows. */
  currency?: CurrencyCode
}

/** One period of the month-by-month cash-flow projection. */
export interface ForecastPeriod {
  period_label: string
  period_start: string
  period_end: string
  opening_balance: number
  income: number
  expenses: number
  unposted_expenses: number
  statement_payables: number
  net: number
  closing_balance: number
  by_account: AccountClosing[]
  unassigned_closing: number
  overflow_moves: OverflowMove[]
  /** The scalars above are the default currency only; one row per currency, default first. */
  by_currency: ForecastPeriodCurrencyRow[]
}

/**
 * One currency's figures for a forecast period. `net` is `income - expenses -
 * unposted_expenses - statement_payables + moved_in - moved_out + loan_payables`,
 * where `loan_payables` is the signed (zero or negative) sum of loan payments.
 */
export interface ForecastPeriodCurrencyRow extends Omit<ForecastPeriod, 'period_label' | 'period_start' | 'period_end' | 'by_currency'> {
  currency: CurrencyCode
  /** Money moved across currencies between cash accounts: neither income nor expense. */
  moved_in: number
  moved_out: number
  loan_payables: number
}

/** Monthly income and expenses, normalised from each recurring entry's cadence. */
export interface MonthlyDisposable {
  monthly_income: number
  monthly_expenses: number
  monthly_disposable: number
}

/** One currency's balances in the snapshot. */
export interface BalanceCurrencyRow {
  currency: CurrencyCode
  /** Every active account in `currency`, cards and loans included (owed is negative). */
  total: number
  /** Pooled projection cash in `currency`. */
  available_cash: number
  /** Every active account in `currency` but cards and loans, spending wallets included. */
  liquidity: number
}

/** One currency's closings in the snapshot's `account_closings`. */
export interface AccountClosingCurrencyRow {
  currency: CurrencyCode
  by_account: AccountClosing[]
  unassigned_closing: number
  overflow_moves: OverflowMove[]
}

// ─── Card charges ────────────────────────────────────────────────────────────

/** A card charge the caller sees in full. `date` is the listing day; `original_date` the real day when overdue. */
export interface FullCharge extends Partial<Estimate> {
  view: 'full' | 'shared_full'
  date: string
  original_date: string | null
  overdue: boolean
  /** Entry-sourced charges only. */
  occurrence_date: string | null
  name: string
  kind: 'installment' | 'subscription' | 'bill' | 'pending' | 'advance'
  /** The Transactions card tab that lists the entry; null for Due and Upcoming. Entry-sourced charges only; null on a transaction-sourced one. */
  plan_kind?: PlanKind | null
  source: 'budget_entry' | 'transaction'
  source_id: number
  /** Null only when unconverted. */
  amount: number | null
  currency: CurrencyCode
  /** True only for a budget-entry charge the caller can post. */
  can_mark_paid: boolean
  /** A pending debit linked to a recurring entry (it names no entry id). False on entry and advance charges. */
  recurring: boolean
  /** What the card or loan it pays owed when the list was read, sent back unchanged with the payment. */
  due_marker?: string
}

/** A card charge the caller sees Limited: no amount, no source. */
export interface LimitedCharge {
  view: 'limited'
  public_id: string
  date: string
  original_date: string | null
  overdue: boolean
  display_name: string
}

// ─── Card installment review and auto-post ───────────────────────────────────

/** Where one card installment stands (`installment_state`). */
export type InstallmentAutoPostState = 'unreviewed' | 'on' | 'held' | 'off' | 'blocked'

/** Why a reviewed, on installment does not post. */
export type InstallmentBlockReason =
  | 'foreign_currency'
  | 'no_statement_cycle'
  | 'ambiguous'
  | 'creator_no_access'
  /** A `held` one waits for a payment that the caller holds on another account; told only to its creator. */
  | 'planned_payment'

/** Why an installment cannot be turned on at all (the review GET's `block`). */
export type InstallmentAutoPostBlock = 'foreign_currency' | 'no_statement_cycle' | 'inactive' | 'not_installment'

/** One entry of `DashboardSnapshot.installment_review`. */
export interface InstallmentReviewRow {
  entry_id: number
  name: string
  account_name: string
  missed_count: number
  /** The binding a batch review must echo; null unless the review asks nothing (no month to record). */
  clean_review: InstallmentCleanReview | null
}

/** The version and token of a clean installment review, sent back unchanged by the batch review. */
export interface InstallmentCleanReview {
  /** Aware UTC with a `+00:00` suffix; echoed as received, never reformatted. */
  entry_version: string | null
  review_token: string
}

/** One installment of a batch review. */
export interface ReviewInstallmentsItem {
  entry_id: number
  entry_version: string | null
  review_token: string
}

/** The body of the batch review: 1 to 50 distinct entries. */
export interface ReviewInstallmentsInput {
  items: ReviewInstallmentsItem[]
}

/** What happened to one entry of a batch review. */
export type ReviewInstallmentsOutcome =
  | 'reviewed'
  | 'replayed'
  | 'changed'
  | 'needs_choices'
  | 'blocked'
  | 'not_found'
  | 'failed'

export interface ReviewInstallmentsEntryResult {
  entry_id: number
  outcome: ReviewInstallmentsOutcome
  detail: string | null
}

/** The batch review's response: one result per item, in ascending entry id order. */
export interface ReviewInstallmentsResult {
  results: ReviewInstallmentsEntryResult[]
  /** Count of `reviewed` and `replayed` results. */
  reviewed: number
}

/** One entry of `DashboardSnapshot.installment_auto_post`. */
export interface InstallmentAutoPostRow {
  entry_id: number
  name: string
  account_name: string
  /** Unrecorded months due on or before Manila today. */
  due_count: number
  /** Of `due_count`, the months Post now would record for the caller. */
  postable_count: number
  /** Of `due_count`, the months falling on Manila today. */
  due_today_count: number
  /** The oldest due month (`YYYY-MM-DD`). */
  oldest: string
  state: InstallmentAutoPostState
  block_reason: InstallmentBlockReason | null
  can_post: boolean
  can_review: boolean
}

/** A transaction the review offers as the charge for a missed month. Never an allocation or category. */
export interface InstallmentReviewTransaction {
  id: number
  date: string
  amount: number
  is_posted: boolean
  description: string | null
}

/** Why the review doesn't record a due month. */
export type InstallmentNotRecorded = 'paid_elsewhere' | 'planned_payment' | 'stays_due'

/** A due month with no posted row; `linked` is "pending" when a pending row is linked. */
export interface InstallmentReviewMonth {
  occurrence_date: string
  linked: 'pending' | null
  /**
   * Told only to the installment's creator: they paid the month from another account, hold a payment for it there, or it
   * is after such a held one. Null when the review records it, and for anyone else. Absent from an older API.
   */
  not_recorded?: InstallmentNotRecorded | null
}

/** GET /budget-entries/{id}/auto-post-review. */
export interface InstallmentReview {
  entry_id: number
  name: string
  account_name: string
  currency: CurrencyCode
  amount: number
  reviewed: boolean
  auto_post_enabled: boolean
  block: InstallmentAutoPostBlock | null
  missed: InstallmentReviewMonth[]
  candidates: Array<{ occurrence_date: string; transactions: InstallmentReviewTransaction[] }>
  /** Less the months the review passes, as the caller is told of them; null for an open-ended entry. */
  remaining_after: number | null
  /** The creator's allocation; null for everyone else. */
  envelope: { allocation_name: string } | null
  past_cycles: boolean
  /** The entry's `updated_at` exactly as stored; null when never updated. */
  entry_version: string | null
  review_token: string
}

/** One chosen link in the review POST. */
export interface InstallmentReviewLink {
  transaction_id: number
  occurrence_date: string
}

/** POST /budget-entries/{id}/auto-post-review. Both binding fields are required. */
export interface InstallmentReviewInput {
  entry_version: string | null
  review_token: string
  links: InstallmentReviewLink[]
}

export interface InstallmentReviewOutcome {
  occurrence_date: string
  outcome: string
}

/** The review POST's result; a replay carries `replayed` true and no outcomes. */
export interface InstallmentReviewResult {
  replayed: boolean
  reviewed: boolean
  auto_post_enabled: boolean
  next_occurrence: string
  /** Null for an open-ended entry. */
  max_occurrences: number | null
  outcomes: InstallmentReviewOutcome[]
}

/** POST /budget-entries/{id}/auto-post. Turning off only; `true` is a 400. */
export interface InstallmentAutoPostToggleInput {
  enabled: boolean
}

export type PostDueInstallmentsTrigger = 'button' | 'page_open'

/** POST /budget-entries/post-due-installments. */
export interface PostDueInstallmentsInput {
  trigger: PostDueInstallmentsTrigger
}

export type PostDueInstallmentsSkipReason =
  | 'foreign_currency'
  | 'no_statement_cycle'
  | 'no_access'
  | 'possible_duplicate'
  | 'ambiguous'
  | 'pending_not_editable'
  | 'needs_amount'
  | 'insufficient_funds'
  | 'planned_payment'

export interface PostDueInstallmentsResult {
  trigger: PostDueInstallmentsTrigger
  /** A page-open run inside the 15-minute window posts nothing. */
  throttled: boolean
  posted: number
  skipped: Partial<Record<PostDueInstallmentsSkipReason, number>>
  entries: Array<{ entry_id: number; posted: number; skipped_reason: PostDueInstallmentsSkipReason | null }>
  /** The autopay loans the run posted for. Present only when there is at least one. */
  loans?: Array<{ loan_id: number; posted: number; skipped_reason: PostDueInstallmentsSkipReason | null }>
}

// ─── Settlement (autopay or manual) ──────────────────────────────────────────

/** POST /budget-entries/{id}/auto-post and /accounts/{id}/auto-post. */
export interface AutoPostToggleInput {
  enabled: boolean
  /** Turning on: the missed count the owner confirmed (`AutoPostPreview.due_count`). */
  expected_due?: number
}

/** GET /budget-entries/{id}/auto-post-preview and /accounts/{id}/auto-post-preview. */
export interface AutoPostPreview {
  /** Why autopay cannot be turned on; null when it can. */
  block: string | null
  /** Missed payments that turning it on would post, each on its own day. */
  due_count: number
  /** The oldest of them (`YYYY-MM-DD`). */
  oldest: string | null
}

/** Whether an `autopay_due` row is a cash entry or a loan. */
export type AutopayDueSource = 'budget_entry' | 'loan'

/** One entry of `DashboardSnapshot.autopay_due`: an autopay cash entry or loan with a payment due. */
export interface AutopayDueRow {
  source: AutopayDueSource
  source_id: number
  name: string
  /** The account the payment comes from; null when the caller cannot view it. */
  account_name: string | null
  due_count: number
  /** Of `due_count`, the payments a run would post for the caller. */
  postable_count: number
  /** The first due payment's effective date (`YYYY-MM-DD`). */
  oldest: string
  /** `held` when a due payment is held back, `blocked` when it cannot post at all, `on` when it simply waits for the next run. */
  state: InstallmentAutoPostState
  /** Why the payment did not post (`insufficient_funds`, `possible_duplicate`, ...); null when nothing holds it. */
  block_reason: string | null
  /**
   * The planned payment that holds the row back, when `block_reason` is `planned_payment`. A loan's row always has the
   * key, null for any other reason or when the caller cannot see the payment. A bill's row has it only for its maker,
   * who holds that payment on another account (STU-1025).
   */
  blocking_payment?: AutopayBlockingPayment | null
  /** What the card or loan it pays owed when the list was read, sent back unchanged with the payment. */
  due_marker?: string
}

/** The planned payment that holds the autopay of a loan or a bill back (`AutopayDueRow.blocking_payment`). */
export interface AutopayBlockingPayment {
  /** The transaction's id, which Transactions opens with `?edit=<id>`. */
  id: number
  description: string
  /** What it moves (amount and fee), in `currency`. */
  amount: number
  currency: CurrencyCode
  /** Its day (`YYYY-MM-DD`). */
  date: string
  source_account_name: string
  /** How many other planned payments the caller can see hold the same due date. */
  others: number
}

/** A recurring card expense with occurrences nobody recorded. */
export interface MissedCharge {
  entry_id: number
  name: string
  kind: 'subscription' | 'bill'
  /** The Transactions card tab that lists the entry; null for Due and Upcoming. */
  plan_kind?: PlanKind | null
  /** Occurrences before today. */
  count: number
  /** Occurrences through today. */
  due_count: number
  oldest: string
  /** Of `count`, the occurrences with no pending linked row. */
  unlinked_count: number
  /** The oldest of those; null when `unlinked_count` is 0. */
  oldest_unlinked: string | null
  /** `oldest_unlinked` on its forced date (itself when none); null when it is. Absent from an older API. */
  oldest_effective?: string | null
  /** The readable pending rows linked to missed occurrences. */
  pending_transaction_ids: number[]
  can_mark_paid: boolean
}

/**
 * A recurring entry with occurrences before today that nobody recorded, in
 * `DashboardSnapshot.missed`: cash expenses, income, transfers and capped entries.
 * Open-ended card subscriptions and bills are in `CardCharges.missed` instead.
 * Limited entries are never listed.
 */
export interface RecurringMissed {
  view: 'full' | 'shared_full'
  entry_id: number
  name: string
  entry_type: BudgetEntryType
  /** Null for income and transfers. */
  kind: RecurringKind | null
  /** The Transactions card tab that lists the entry; null for Due and Upcoming. */
  plan_kind?: PlanKind | null
  is_transfer: boolean
  capped: boolean
  account_name: string | null
  /** Occurrences before today. */
  count: number
  oldest: string
  /** `oldest` on its forced date, for display. Absent from an older API. */
  oldest_effective?: string
  /** Of `count`, the occurrences with no pending linked row. */
  unlinked_count: number
  /** The oldest of those; null when `unlinked_count` is 0. */
  oldest_unlinked: string | null
  /** The readable pending rows linked to missed occurrences. */
  pending_transaction_ids: number[]
  /**
   * Of `count`, the dates left to pay: less those a held payment stands for, and for a bill those the caller paid or
   * holds a payment for on another account. Absent from an older API.
   */
  to_pay_count?: number
  /**
   * What the one date of a cash bill costs, in `currency`, never converted. Null unless one date has no payment tied to
   * it and that date is left to pay. Absent from an older API.
   */
  amount?: number | null
  /** The bill's own currency; null when `amount` is. Absent from an older API. */
  currency?: CurrencyCode | null
  can_mark_paid: boolean
  /** Card installments: the auto-post state; null for any other entry. */
  auto_post: InstallmentAutoPostState | null
  /** Why a `blocked` installment does not auto-post, or `planned_payment` on a `held` one; null otherwise. */
  block_reason: InstallmentBlockReason | null
  /** The caller can review the installment (can edit it, and it is not yet on). */
  can_review: boolean
  /** What the card or loan it pays owed when the list was read, sent back unchanged with the payment. */
  due_marker?: string
}

/**
 * One future occurrence of a recurring entry that is not recorded yet, from
 * `GET /budget-entries/upcoming-occurrences`. Face amount and currency, no FX.
 * Limited entries are never listed.
 */
export interface UpcomingOccurrence {
  view: 'full' | 'shared_full'
  entry_id: number
  name: string
  /** `YYYY-MM-DD`: the scheduled day, the occurrence's identity. */
  occurrence_date: string
  /** The forced date, or `occurrence_date`; the list is filtered and sorted on it. Absent from an older API. */
  effective_date?: string
  entry_type: BudgetEntryType
  is_transfer: boolean
  /** The entry's derived kind (a card kind, `cash`); null for income and transfers. */
  kind: RecurringKind | null
  /** The Transactions card tab that lists the entry; null for Due and Upcoming. */
  plan_kind?: PlanKind | null
  amount: number
  currency: string
  account_name: string | null
  transfer_to_account_name: string | null
  capped: boolean
  can_mark_paid: boolean
  /**
   * The server's whole decision on whether this occurrence can be recorded now: the
   * caller can post it, a capped entry's month is its first one, and a card
   * installment's auto-post is not on.
   */
  recordable: boolean
  auto_post: InstallmentAutoPostState | null
  block_reason: InstallmentBlockReason | null
  can_review: boolean
  /** What the card or loan it pays owed when the list was read, sent back unchanged with the payment. */
  due_marker?: string
}

/** `GET /budget-entries/upcoming-occurrences`: sorted by `occurrence_date`, `name`, `entry_id`. */
export interface UpcomingOccurrences {
  items: UpcomingOccurrence[]
  /** Every occurrence in range, before `limit`. */
  total: number
  auto_post_scheduled: boolean
}

/** A future transaction row of the Scheduled view; `day` is its `transaction_date`'s UTC day. */
export interface ScheduledTransactionRow {
  kind: 'transaction'
  day: string
  transaction: Transaction
}

/** An unrecorded occurrence of the Scheduled view; `day` is its `effective_date`. */
export interface ScheduledOccurrenceRow {
  kind: 'occurrence'
  day: string
  occurrence: UpcomingOccurrence
}

export type ScheduledRow = ScheduledTransactionRow | ScheduledOccurrenceRow

/**
 * `GET /transactions/scheduled`: future transactions and unrecorded occurrences merged by day on the
 * server, transactions first on a day. `total` counts the whole range, whatever the cursor.
 */
export interface ScheduledList {
  items: ScheduledRow[]
  total: number
  transactions_total: number
  occurrences_total: number
  /** The last day occurrences are listed for: the range end, at most Manila's today plus two years. */
  occurrences_through: string
  auto_post_scheduled: boolean
  /** Asks for the page after this one; null on the last page. */
  next_cursor: string | null
}

/** The query of `GET /transactions/scheduled`: the transaction list's filters, a range and a cursor page. */
export interface ScheduledQuery {
  start_date?: string
  end_date?: string
  account_ids?: number[]
  transaction_types?: string[]
  category_names?: string[]
  uncategorized?: boolean
  entered_by?: 'me'
  tag?: number
  search?: string
  /** 1 to 100. */
  limit?: number
  /** A previous page's `next_cursor`; absent for the first page. */
  cursor?: string
}

/** The query of `GET /budget-entries/upcoming-occurrences`; filter names match the transaction list. */
export interface UpcomingOccurrenceQuery {
  start_date?: string
  end_date?: string
  account_ids?: number[]
  transaction_types?: string[]
  category_names?: string[]
  uncategorized?: boolean
  entered_by?: 'me'
  tag?: number
  search?: string
  /** 1 to 500; the server default is 100. */
  limit?: number
  /** Only entries of one card tab, applied before `limit`: `none` is `plan_kind` null. Absent: every kind. */
  plan?: OccurrencePlanFilter
}

/** `GET /budget-entries/upcoming-occurrences?plan=`: Subscriptions, or Due and Upcoming. Installments are in neither. */
export type OccurrencePlanFilter = 'subscription' | 'none'

/** `GET /transactions?order=`: by date then id, newest first (`desc`, the default) or soonest first. */
export type TransactionListOrder = 'desc' | 'asc'

/** One active card installment plan, from `GET /budget-entries/installment-plans`. Limited entries are never listed. */
export interface InstallmentPlan {
  view: 'full' | 'shared_full'
  entry_id: number
  name: string
  account_name: string | null
  /** The next charge's own amount: `final_amount` when it is the last payment (STU-658). */
  amount: number
  /** What the remaining payments sum to, the last at its own amount (STU-658). Absent from an older API. */
  remaining_total?: number
  currency: string
  /** The oldest scheduled month with no recorded row (`YYYY-MM-DD`); null once every remaining month has one. */
  next_charge: string | null
  /** The day `next_charge` is due on: its forced date when it was moved, else `next_charge`; null with no next charge. Absent from an older API. */
  effective_date?: string | null
  /** Unrecorded scheduled months before today (Manila). */
  missed: number
  /** Payments remaining: the entry's `max_occurrences`. */
  payments_left: number
  /** `occurrences_paid + max_occurrences`, the same total Allocations reads. */
  payments_total: number
  can_mark_paid: boolean
  auto_post: InstallmentAutoPostState | null
  block_reason: InstallmentBlockReason | null
  can_review: boolean
  /** `next_charge` can be recorded now: the caller can post it, it is the first scheduled month, and auto-post is not on. */
  recordable: boolean
}

/** `GET /budget-entries/installment-plans`: overdue plans first, then by next charge, name and id. */
export interface InstallmentPlans {
  items: InstallmentPlan[]
  auto_post_scheduled: boolean
  /** The Manila day the response was computed for (`YYYY-MM-DD`). */
  today: string
}

/**
 * One card's owed closed statement in `DashboardSnapshot.card_statements_due`: an
 * active credit card the caller owns or administers, whose latest closed statement
 * still has money owed and whose oldest owed statement is due within 30 days or
 * overdue. Recorded figures only; the server makes every day decision (Manila).
 */
export interface CardStatementDue {
  account_id: number
  name: string
  /** The card's currency, whatever account pays it. */
  currency: CurrencyCode
  /** The latest closed statement's close and due days (`YYYY-MM-DD`). */
  close_date: string
  due_date: string
  /** What clears every closed statement through the latest one. */
  clear_through: number
  /** How many closed statements still have money owed. */
  statement_count: number
  /** The oldest owed statement's due day. */
  oldest_due: string
  /** Any owed statement is past its due day. */
  overdue: boolean
  /** Some foreign charge has no exchange rate, so `clear_through` may be low. */
  incomplete: boolean
  /**
   * Installment months on closed statements that are not posted yet. Counts of months,
   * never amounts. With `clear_through` 0 the row is listed for these alone.
   */
  unposted_installments: number
  /** Of `unposted_installments`, the months the caller's Post now would record. */
  unposted_postable: number
  /** What the card or loan it pays owed when the list was read, sent back unchanged with the payment. */
  due_marker?: string
}

/** One card's upcoming charges in `DashboardSnapshot.card_charges`. */
export interface CardCharges {
  account_id: number
  account_name: string
  currency: CurrencyCode
  /** Whether the card has a statement cycle; one without keeps its payables. */
  statement_cycle: boolean
  missed: MissedCharge[]
  charges: Array<FullCharge | LimitedCharge>
  /** Owner or admin on a card with a limit only; the key is absent for everyone else. */
  credit?: CardCredit
}

// ─── Available credit, minimum due and card payments ─────────────────────────

/**
 * How one upcoming item fares against the card's available credit. `incomplete`: something
 * at or before the item is uncounted, so an ok can't be vouched for.
 */
export type CreditStatus = 'ok' | 'ok_with_planned' | 'at_risk' | 'installment' | 'unchecked' | 'incomplete'

export type CreditCheckKind = 'installment' | 'subscription' | 'bill' | 'pending' | 'advance'

/** One item in the next 30 days that the credit walk looked at. */
export interface CreditCheck {
  source: 'budget_entry' | 'transaction'
  source_id: number
  /** The item's date (`YYYY-MM-DD`). */
  date: string
  /** Budget-entry items: the occurrence this stands for. Null for a transaction. */
  occurrence_date: string | null
  kind: CreditCheckKind
  /** In the card's currency; null when unchecked (no exchange rate). */
  amount: number | null
  available_after: number | null
  available_after_without_planned: number | null
  status: CreditStatus
  /** `ok_with_planned` only: the date of the planned payment it relies on. */
  relies_on_planned: string | null
}

export interface CreditMissedEntry {
  entry_id: number
  name: string
  kind: 'subscription' | 'bill'
  count: number
  /** Null when the amount can't be converted. */
  total: number | null
}

export interface CreditPlannedPayment {
  date: string
  amount: number
  counted: boolean
  /** Why a payment is not counted. */
  reason: 'before_today' | 'after_window' | null
}

export interface CreditFxRate {
  base: CurrencyCode
  quote: CurrencyCode
  rate: number
  /** The rate with the 3% buffer applied. */
  buffered_rate: number
  as_of: string
  stale: boolean
}

/** A card's available credit, in the card's currency. Owner and admin only. */
export interface CardCredit {
  account_id: number
  currency: CurrencyCode
  limit: number
  as_of: string
  /** The limit less everything recorded or already committed. */
  available_now: number
  /** `available_now` plus the counted planned payments. */
  available_with_planned: number
  /** The latest counted planned payment's date; null when there is none. */
  planned_by: string | null
  /** False when something is left out, so the figure is "at most". */
  complete: boolean
  uncounted_shared: number
  unknown_count: number
  opening: {
    balance_owed: number
    /**
     * Unposted charges dated today or earlier (Manila day), plus any future-dated row that
     * stands in for an installment month the hold no longer counts or for a missed month.
     */
    pending_total: number
    installment_hold: number
    missed_total: number
  }
  /**
   * Unposted charges dated after today and inside the 30-day window, with a known rate. Not in
   * `available_now`; each comes off on its own date in `checks`.
   */
  planned_charges_total: number
  missed: CreditMissedEntry[]
  planned_payments: CreditPlannedPayment[]
  checks: CreditCheck[]
  fx: CreditFxRate[]
  fx_buffer_pct: number
  /**
   * The other cards that share this card's limit, by name; empty (or absent from an older API) when it is not linked. On a
   * linked card `limit` is the shared limit and every figure but `checks` covers the whole group.
   */
  shared_with?: CreditSharedCard[]
}

export interface CreditSharedCard {
  account_id: number
  name: string
}

/** Decimal fields travel as strings so no precision is lost. */
export type MinimumDueTerm =
  | 'installments'
  | 'overdue'
  | 'overlimit'
  | 'annual_fee_twelfth'
  | 'max_overdue_overlimit'

export type MinimumDueBaseExclusion = 'installments' | 'overlimit' | 'overdue' | 'new_transactions'

export type MinimumDuePresetKey = 'bdo' | 'bdo_installment' | 'metrobank' | 'security_bank' | 'hsbc' | 'custom'

export type MinimumDueRounding = 'half_up' | 'down' | 'up'

/** How a card's bank works out the minimum amount due (`accounts.minimum_due_rule`). */
export interface MinimumDueRule {
  version: 1
  preset: MinimumDuePresetKey
  /** Percent of the base, above 0 and at most 100. */
  base_percent: string
  base_excludes: MinimumDueBaseExclusion[]
  installment_percent: string | null
  /** Minimum per card currency. */
  floor: Partial<Record<CurrencyCode, string>>
  floored_terms: MinimumDueTerm[]
  added_terms: MinimumDueTerm[]
  annual_fee: string | null
  rounding: MinimumDueRounding
}

/** GET /accounts/minimum-due-presets. */
export interface MinimumDuePreset {
  key: Exclude<MinimumDuePresetKey, 'custom'>
  label: string
  effective_from: string
  rule: MinimumDueRule
}

/** What an estimate could not account for. */
export type MinimumDueAssumption =
  | 'fees_not_itemised'
  | 'annual_fee_not_set'
  | 'floor_not_set_for_currency'
  | 'installments_linked_only'
  | 'new_transactions_excluded'
  | 'unconverted_lines_left_out'

export interface MinimumDue {
  /** Null when unavailable. */
  amount: number | null
  /** What is still to pay toward the minimum; null when unavailable. */
  remaining: number | null
  /** `statement`: entered from the bank's statement. `estimate`: from the card's rule. */
  source: 'statement' | 'estimate' | 'unavailable'
  reason: 'no_rule' | null
  /** False when the estimate leaves something out. An override is complete. */
  complete: boolean
  assumptions: MinimumDueAssumption[]
  /** Null when unavailable or entered from the statement. */
  inputs: {
    outstanding: number
    installments: number
    new_transactions: number
    overdue: number
    overlimit: number
  } | null
}

/** A statement that closed on another day than the card's usual close day. */
export interface StatementCloseOverride {
  /** The month the statement closes in (`YYYY-MM`). */
  month: string
  /** The actual close (`YYYY-MM-DD`), in the same month and within 7 days of the usual close. */
  close: string
}

/** The period and date-source fields of a statement or the open cycle. */
export interface StatementPeriodFields {
  /** The first day of the statement's period (`YYYY-MM-DD`). */
  period_start: string
  /** The period's first day when the previous close is the usual one. */
  usual_start: string
  /** The close on the card's usual close day for this statement's month. */
  usual_close: string
  /** True when `close_date` is not `usual_close`. */
  close_overridden: boolean
  /** True when `period_start` is not `usual_start`. */
  start_overridden: boolean
}

/** One closed statement of a card. */
export interface StatementDue extends StatementPeriodFields {
  close_date: string
  /** The due printed on the statement when one was entered (`due_overridden`), else `computed_due_date`. */
  due_date: string
  /** True when `due_date` was entered from the statement. */
  due_overridden: boolean
  /** The close plus the card's days until due, rolled to the next banking day. */
  computed_due_date: string
  status: 'open' | 'overdue' | 'paid'
  owed: number
  /** What clears this statement and every one before it. */
  clear_through: number
  outstanding: number
  /** True when a foreign line has no rate, so `owed` and `clear_through` may be low. */
  incomplete: boolean
  minimum_due: MinimumDue
  /** Unposted installment months whose cycle closes on or before this statement's close (cumulative). */
  unposted_installments: number
  /** Of those, the months the caller's Post now would record. */
  unposted_postable: number
  /**
   * Present (true) only on a statement listed for its moved dates alone: it closes before the
   * card's first recorded statement, so it has no total, nothing owed and no minimum, and it is
   * never the statement to pay.
   */
  dates_only?: boolean
}

/** The months of a card's reviewed installments that sit on closed cycles but are not posted. */
export interface CardUnposted {
  count: number
  /** Of `count`, the months the caller's Post now would record. */
  postable: number
  /** Close and due days (`YYYY-MM-DD`) of the oldest such month. */
  oldest_close: string
  oldest_due: string
}

/** GET /cards/{id}/credit. Owner and admin only; anyone else gets 404. */
export interface CardCreditDetail {
  account_id: number
  name: string
  currency: CurrencyCode
  /** Null when the card has no limit. */
  credit: CardCredit | null
  rule: MinimumDueRule | null
  /** The six most recent closed statements plus any older one still owed, oldest first. */
  statements: StatementDue[]
  /** The cycle open today; `due_date` and the override fields as on `StatementDue`. */
  open_cycle: ({
    close_date: string
    due_date: string
    due_overridden: boolean
    computed_due_date: string
  } & StatementPeriodFields) | null
  /** Present even when `statements` is empty; null when no installment month is unposted. */
  unposted: CardUnposted | null
}

/** POST /cards/{id}/payments. `amount` is in the payer's currency. Money has at most 2 decimals. */
export interface CardPaymentInput {
  amount: number
  from_account_id: number
  /** `YYYY-MM-DD`; a later day than today is a planned payment. */
  payment_date: string
  description?: string | null
  /** What the card receives, in its currency, when the payer is in another one. */
  received_amount?: number | null
  /** Paid from the due list: the row's marker. The server refuses with 409 `due_changed` when what is owed has changed since. */
  due_marker?: string
}

/** PUT /cards/{id}/statements/{close_date}/minimum-due. */
export interface StatementMinimumInput {
  amount: number
}

/**
 * PUT /cards/{id}/statements/{close_date}/due-date: the due printed on a closed
 * statement or one of the next two. `YYYY-MM-DD`, after the close and strictly
 * between the neighbouring statements' due dates.
 */
export interface StatementDueInput {
  due_date: string
}

/**
 * POST /cards/{id}/closing-day body (owner or admin of the card). `dry_run`
 * (default true) reports and writes nothing; `accept_history_shift` (default
 * false) lets an apply go ahead when past statements would hold other rows.
 */
export interface CloseDayChangeInput {
  /** 1 to 31. */
  close_day: number
  dry_run?: boolean
  accept_history_shift?: boolean
}

/** One linked transaction of a moved installment. Dates are `YYYY-MM-DD`. */
export interface CloseDayRow {
  transaction_id: number
  /** A row billed between the old and the new close keeps its date; only its occurrence moves. */
  date_kept: boolean
  old_date: string
  new_date: string
  old_occurrence: string | null
  new_occurrence: string | null
}

export interface CloseDayEntry {
  entry_id: number
  old_next_occurrence: string | null
  new_next_occurrence: string | null
  old_anchor_day: number | null
  new_anchor_day: number | null
  rows: CloseDayRow[]
}

/** A printed due or a minimum due moved from one statement close to another. */
export interface CloseDayDue {
  id: number
  old_close: string
  new_close: string
}

/** A closed statement whose rows would differ: the transaction ids moved in and out. */
export interface CloseDayStatement {
  old_close: string
  new_close: string
  moved_in: number[]
  moved_out: number[]
}

/**
 * POST /cards/{id}/closing-day answer: 200 for a dry run that would work or an
 * apply that was written; 409 with this same body when refused (`refused` true,
 * `reasons` listed, the report still says what would move). `changed` is true
 * only when the change was written. Ids, dates and reasons only, no amount.
 */
export interface CloseDayReport {
  card_id: number
  dry_run: boolean
  changed: boolean
  refused: boolean
  reasons: string[]
  old_close_day: number | null
  new_close_day: number
  entries: CloseDayEntry[]
  printed_dues: CloseDayDue[]
  minimum_dues: CloseDayDue[]
  past_statements: CloseDayStatement[]
  history_shift_accepted: boolean
}

/** GET /dashboard/snapshot, exactly as the backend returns it. */
export interface DashboardSnapshot {
  balances: {
    /** The default currency's total only; see `by_currency`. */
    total: number
    by_account: DashboardAccountBalance[]
    by_currency: BalanceCurrencyRow[]
  }
  /** Everything due in the next 30 days; limited events have `view: 'limited'`. */
  upcoming_this_month: UpcomingItemOrEvent[]
  monthly_summary: MonthlyDisposable & { by_currency: MonthlyDisposableCurrencyRow[] }
  forecast_next_3_months: ForecastPeriod[]
  goals_progress: Array<{
    id: number
    name: string
    target_amount: number | null
    current_amount: number
    progress_pct: number
    remaining: number
  }>
  /** The top three unpurchased wishlist items, with when they could be afforded. */
  wishlist_next_up: Array<{
    id: number
    name: string
    cost: number
    priority: WishlistItemPriority
    /** Null unless `projection_status` is `dated`; `note` says why. */
    affordable_by: string | null
    note: string | null
    projection_status?: WishlistProjectionStatus | null
    projection_note?: string | null
  }>
  /** Pooled projection cash (card balances are owed, not held). */
  /** The default currency's pooled projection cash; see `balances.by_currency`. */
  available_cash: number
  account_closings: Array<Pick<ForecastPeriod,
    'period_label' | 'period_start' | 'period_end' | 'by_account' | 'unassigned_closing'
    | 'overflow_moves'> & { by_currency: AccountClosingCurrencyRow[] }>
  /** Cash outflows due in the next 30 days; limited events have `view: 'limited'`. */
  payables: PayableOrEvent[]
  /** Upcoming charges by card, for the caller's own cards. */
  card_charges: CardCharges[]
  /** Owed closed statements of the cards the caller owns or administers. */
  card_statements_due: CardStatementDue[]
  /** Missed recurring entries outside the card lists (the dashboard does not render it). */
  missed: RecurringMissed[]
  /** Active card installments the caller can edit that are not reviewed. Empty for viewers. */
  installment_review: InstallmentReviewRow[]
  /** Reviewed card installments with a due month, for callers who see them in full. Empty for viewers. */
  installment_auto_post: InstallmentAutoPostRow[]
  /** Autopay cash entries and loans with a payment due, for what the caller can edit. A held one stays until it posts. */
  autopay_due: AutopayDueRow[]
  /** Whether the daily job is set up; otherwise installments post when Transactions opens. */
  auto_post_scheduled: boolean
  currencies: CurrencyCode[]
  fx: FxMeta
  /** The Manila day the snapshot was computed for (`YYYY-MM-DD`); absent from an older API. */
  today?: string
}

/** The lists the Due card reads, as `GET /dashboard/snapshot` and `GET /dashboard/due` both return them. */
export type DueLists = Pick<
  DashboardSnapshot,
  | 'payables'
  | 'upcoming_this_month'
  | 'card_charges'
  | 'missed'
  | 'card_statements_due'
  | 'installment_review'
  | 'installment_auto_post'
  | 'autopay_due'
  | 'auto_post_scheduled'
  | 'today'
>

/** `GET /dashboard/due`'s `unposted`: one page of unposted rows dated on or before the Manila day, newest first. */
export interface DueUnpostedPage {
  items: Transaction[]
  total: number
  /** 1-based. */
  page: number
  page_size: number
  has_more: boolean
}

/**
 * GET /dashboard/due: what the Transactions page's Due card renders, in one request
 * (`docs/dashboard-due.md`). `linked_pending` is the unposted rows a missed row links; the two
 * occurrence lists are `GET /budget-entries/upcoming-occurrences` for the 30 days after `today`
 * (`plan=none` and `plan=subscription`, limit 500).
 */
export interface DashboardDue extends DueLists {
  /** The Manila day every list was computed for (`YYYY-MM-DD`). */
  today: string
  linked_pending: Transaction[]
  upcoming_occurrences: UpcomingOccurrences
  subscription_occurrences: UpcomingOccurrences
  unposted: DueUnpostedPage
}

// ─── Forced dates ────────────────────────────────────────────────────────────

/** Body of `PUT /budget-entries/{id}/occurrences/{day}/date` and `PUT /accounts/{id}/loan-due-dates/{day}/date`. */
export interface ForcedDateInput {
  effective_date: string
  /** Absent: the strict neighbour rule. `overlap` joins the next payment; `cascade` delays this and every later one. */
  mode?: ForcedDateMode
}

/** What a refused date can become: join the next payment (`overlap`) or delay this and every later one (`cascade`). */
export type ForcedDateMode = 'overlap' | 'cascade'

/** One payment on the day Pay together lands on. `amount` is a decimal string. */
export interface ForcedDateOverlapPayment {
  occurrence_date: string
  effective_date: string
  amount: string
}

/** Pay together: the occurrence joins the next payment, on that payment's day. */
export interface ForcedDateOverlapOption {
  available: boolean
  /** The PUT's exact refusal text when unavailable. */
  reason: string | null
  /** The next payment's effective date: the day the occurrence lands on. */
  date: string
  payments: ForcedDateOverlapPayment[]
  /** Decimal string; null when unavailable. */
  total: string | null
  currency: CurrencyCode
  statement_close: string | null
}

/** One payment Delay all moves: its scheduled day, its date now, and where it lands. */
export interface ForcedDateCascadeMove {
  occurrence_date: string
  from: string
  to: string
  statement_close: string | null
}

/** Delay all: this payment and every later one move, the schedule with them. */
export interface ForcedDateCascadeOption {
  available: boolean
  reason: string | null
  rule: 'day_of_month' | 'days' | null
  /** The first three payments that move. */
  moves: ForcedDateCascadeMove[]
  /** Every payment that moves on a bounded schedule; null when open-ended. */
  remaining: number | null
}

/** `GET /budget-entries/{id}/occurrences/{day}/date-options`. */
export interface ForcedDateOptions {
  overlap: ForcedDateOverlapOption
  cascade: ForcedDateCascadeOption
}

/** The schedule before a cascade, as the server reports it. */
export interface ForcedDateCascadePrevious {
  next_occurrence: string
  anchor_day: number | null
  day_rule: string | null
  end_date: string | null
  max_occurrences: number | null
}

/** A cascade's reply: how to read what moved and the token that undoes it. */
export interface ForcedDateCascade {
  from: string
  rule: 'day_of_month' | 'days'
  remaining: number | null
  previous: ForcedDateCascadePrevious
  undo_token: string
}

/** Body of `POST /budget-entries/{id}/cascade-undo`. */
export interface CascadeUndoInput {
  undo_token: string
}

/**
 * The reply to setting a forced date. A card entry also reports the statement now billing
 * the charge (null on a card with no cycle settings).
 */
export interface ForcedDateResult {
  occurrence_date: string
  effective_date: string
  statement_close?: string | null
  statement_due?: string | null
  /** Present after `mode: "cascade"`. */
  cascade?: ForcedDateCascade
}

// ─── Quick balances ──────────────────────────────────────────────────────────

/** The default slot a tile fills; null when the tile is pinned. */
export type QuickBalanceSlot = 'debit' | 'credit' | 'e_wallet'

/** A credit card's amount due, for an owner or admin. Card currency. */
export interface QuickBalanceCard {
  /** The latest closed statement's `clear_through`; 0 with nothing owed or no closed statement. */
  amount_due: number
  /** The latest closed statement's due date (`YYYY-MM-DD`); null with no closed statement. */
  due_date: string | null
  /** An owed statement is past due. */
  overdue: boolean
  /** A foreign line with no rate may have left `amount_due` low. */
  incomplete: boolean
  /** Charges not yet on a statement, less refunds, payments not netted; null without cycle settings. */
  unbilled: number | null
}

/** The part of `CardCredit` a tile carries. Present when the caller manages every card in the limit's group. */
export interface QuickBalanceCredit {
  limit: number
  available_now: number
  /** False when something is left out, so `available_now` is "at most". */
  complete: boolean
  /** The other members of the limit; empty on an unlinked card. */
  shared_with: CreditSharedCard[]
}

/** One account tile. Every figure is in the account's own currency. */
export interface QuickBalanceTile {
  account_id: number
  name: string
  account_type: AccountType
  currency: CurrencyCode
  /** `Account.balance`, posted only. */
  balance: number
  slot: QuickBalanceSlot | null
  /** Owner or admin of a credit card only; the key is absent for everyone else. */
  card?: QuickBalanceCard
  /** A card whose limit the caller can see; the key is absent otherwise. */
  credit?: QuickBalanceCredit
}

/** GET /dashboard/quick-balances. */
export interface QuickBalances {
  /** True when a stored pin list is in effect. */
  pinned: boolean
  max_tiles: number
  tiles: QuickBalanceTile[]
}

/**
 * POST /cards/{id}/statements/{close_date}/dates: the printed start and close of a statement.
 * An omitted field is unchanged; null goes back to the usual date. `dry_run` previews
 * without saving; `accept_history_shift` lets a save move rows of reconciled or paid statements.
 */
export interface StatementDatesInput {
  start?: string | null
  close?: string | null
  dry_run: boolean
  accept_history_shift: boolean
}

/** One statement's figures before and after a dates change. */
export interface StatementDatesStatement {
  close_before: string
  close_after: string
  period_start_before: string
  period_start_after: string
  total_before: number
  total_after: number
  line_count_before: number
  line_count_after: number
  reconciled: boolean
  paid: boolean
  /** True when this statement is reconciled or paid and would hold other rows or another total. */
  needs_acknowledgement: boolean
}

/** A transaction that moves from one statement to another. */
export interface StatementDatesMovedRow {
  transaction_id: number
  /** The transaction's day (`YYYY-MM-DD`). */
  day: string
  description: string
  /** In the card's currency; null for a foreign charge with no stored rate (see `original_*`). */
  amount: number | null
  /** The charge in its own currency; set only when `amount` is null. */
  original_amount?: number | null
  original_currency?: string | null
  from_close: string
  to_close: string
}

/** An installment row whose date follows a moved close. */
export interface StatementDatesRedatedRow {
  transaction_id: number
  old_date: string
  new_date: string
}

/** Response of the statement dates endpoint (a preview or a save). */
export interface StatementDatesReport {
  card_id: number
  dry_run: boolean
  changed: boolean
  refused: boolean
  reasons: string[]
  close_date_before: string
  close_date_after: string
  period_start: string
  usual_start: string
  usual_close: string
  statements: StatementDatesStatement[]
  moved_rows: StatementDatesMovedRow[]
  redated_installment_rows: StatementDatesRedatedRow[]
  /** How many printed dues, minimum dues and reconciliations move with their statement. */
  rekeyed: { due: number; minimum: number; reconciliation: number }
  /** True when saving needs the user's acknowledgement of changes to reconciled or paid statements. */
  needs_acknowledgement: boolean
  history_shift_accepted: boolean
}

// ─── Comparison (GET /dashboard/comparison) ──────────────────────────────────

export type ComparisonBlock = 'closed_with_balance' | 'currency_changed'

/** One figure of one currency at the end of today and of the compared day. The amounts are null when `blocked_by` names a reason. */
export interface ComparedFigure {
  now: number | null
  then: number | null
  /** `now` less `then`. */
  change: number | null
  blocked_by: ComparisonBlock[]
}

export interface ComparisonCurrencyRow {
  currency: CurrencyCode
  liquidity: ComparedFigure
  net_worth: ComparedFigure
}

/** One currency's figures today as the snapshot's `balances.by_currency` gives them. */
export interface HeadlineCurrencyRow {
  currency: CurrencyCode
  total: number
  liquidity: number
}

/** GET /dashboard/comparison: liquidity and net worth, today and on one past day. */
export interface DashboardComparison {
  /** The Manila day (`YYYY-MM-DD`) the reply was worked out for. */
  today: string
  compared_day: string | null
  status: 'compared' | 'no_history' | 'first_month'
  by_currency: ComparisonCurrencyRow[]
  opened_later: number | null
  /** Accounts seen only through a Household tag, in every currency: in `headline`, in neither date. */
  left_out: number
  headline: HeadlineCurrencyRow[]
}
