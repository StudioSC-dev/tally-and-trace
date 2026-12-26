// What the account form holds and compares, apart from what it draws.
import type { Bank, CardNetwork, MinimumDueRule } from '@tally-trace/shared'
import type { Account } from '../../store/api'
import type { CurrencyCode } from '../../utils/currency'
import { asFigure } from '../unsaved'

/** A copy of a preset's rule, so editing the form never touches the cached preset. */
export const copyRule = (rule: MinimumDueRule): MinimumDueRule => ({
  ...rule,
  base_excludes: [...rule.base_excludes],
  floored_terms: [...rule.floored_terms],
  added_terms: [...rule.added_terms],
  floor: { ...rule.floor },
})

/** Two rules are the same when they serialise the same; the key order never changes. */
export const sameRule = (a: MinimumDueRule | null, b: MinimumDueRule | null): boolean =>
  JSON.stringify(a) === JSON.stringify(b)

/** A rule with its amounts as numbers and its currencies in order, to tell a change from another way to write one. */
export const ruleFigures = (rule: MinimumDueRule) => ({
  ...rule,
  floor: Object.fromEntries(Object.entries(rule.floor).map(([currency, least]) => [currency, asFigure(least)] as const).sort(([a], [b]) => (a < b ? -1 : 1))),
  annual_fee: rule.annual_fee === null ? null : asFigure(rule.annual_fee),
})

export type LoanKind = NonNullable<Account['loan_kind']>
export type LoanAmortization = NonNullable<Account['loan_amortization']>

/** Home loans shorten their term on extra principal; the others follow the bank's schedule. */
export const defaultAmortization = (kind: LoanKind): LoanAmortization => (kind === 'home' ? 'reduce_term' : 'fixed')

/** Today as YYYY-MM-DD in local time, to compare with a date input's value. */
export const todayInput = (): string => {
  const now = new Date()
  const month = String(now.getMonth() + 1).padStart(2, '0')
  const day = String(now.getDate()).padStart(2, '0')
  return `${now.getFullYear()}-${month}-${day}`
}

export const blankForm = (currency: CurrencyCode) => ({
  name: '',
  account_type: 'checking' as Account['account_type'],
  balance: 0,
  description: '',
  credit_limit: undefined as number | undefined,
  shares_limit_with_account_id: undefined as number | undefined,
  // A credit card's network; null is none. Sent for credit cards only (STU-813).
  card_network: null as CardNetwork | null,
  // The account's bank or e-wallet; null is none. Never sent for cash, which has none (STU-815).
  bank: null as Bank | null,
  due_date: undefined as number | undefined,
  billing_cycle_start: undefined as number | undefined,
  currency,
  days_until_due_date: 21,
  payment_account_id: undefined as number | undefined,
  payment_overflow_account_id: undefined as number | undefined,
  is_spending_wallet: false,
  loan_kind: undefined as LoanKind | undefined,
  loan_annual_rate: undefined as number | undefined,
  loan_term_months: undefined as number | undefined,
  loan_payment_amount: undefined as number | undefined,
  loan_first_payment_date: undefined as string | undefined,
  loan_amortization: undefined as LoanAmortization | undefined,
  loan_payments_made_offset: undefined as number | undefined,
  is_active: true,
  // The tags picked in the form; an edit sends them only when they changed.
  tag_ids: [] as number[],
})

export const LOAN_FIELDS = [
  'loan_kind',
  'loan_annual_rate',
  'loan_term_months',
  'loan_payment_amount',
  'loan_first_payment_date',
  'loan_amortization',
  'loan_payments_made_offset',
] as const
