// Made-up figures for the rest of Home (STU-997): quick balances, budgets, the month end and card charges.
import type { Allocation, CurrencyCode, ForecastPeriodCurrencyRow, QuickBalanceTile } from '@tally-trace/shared'
import { acct, household, housingLoan, savedAllocation, withDollars } from './fixtures/household'
import type { HouseholdData } from './fixtures/household'

// ─── Quick balances ──────────────────────────────────────────────────────────────────────────────

const pinned = (id: number, name: string, account_type: QuickBalanceTile['account_type'], balance: number, over: Partial<QuickBalanceTile> = {}): QuickBalanceTile => ({
  account_id: id, name, account_type, currency: 'PHP', balance, slot: null, ...over,
})
const amex = acct({ id: 21, name: 'BDO Amex Platinum for family trips and everything we buy together', account_type: 'credit', balance: -70000, credit_limit: 400000, bank: 'bdo', card_network: 'amex' })
const visa = acct({ id: 22, name: 'Security Bank Visa', account_type: 'credit', balance: -900, credit_limit: null, shares_limit_with_account_id: null, bank: 'security_bank', card_network: 'visa' })
const jcb = acct({ id: 23, name: 'Jun\'s JCB', account_type: 'credit', balance: 1500.25, my_role: 'viewer', card_network: 'jcb' })
const wise = acct({ id: 24, name: 'Wise Dollars', account_type: 'savings', balance: -1250.5, currency: 'USD' })

/** Six pinned accounts, among them each kind of line a card has, and one in another currency. */
const sixTiles: QuickBalanceTile[] = [
  pinned(wise.id, wise.name, 'savings', wise.balance, { currency: 'USD' }),
  pinned(amex.id, amex.name, 'credit', amex.balance, {
    card: { amount_due: 1012340.5, due_date: '2026-03-02', overdue: true, incomplete: true, unbilled: 5678.9 },
    credit: { limit: 400000, available_now: 330000, complete: false, shared_with: [{ account_id: 25, name: 'BDO Mastercard' }, { account_id: 26, name: 'BDO ShopMore' }] },
  }),
  pinned(visa.id, visa.name, 'credit', visa.balance, { card: { amount_due: 0, due_date: '2026-03-20', overdue: false, incomplete: true, unbilled: null } }),
  pinned(jcb.id, jcb.name, 'credit', jcb.balance),
  pinned(housingLoan.id, housingLoan.name, 'loan', housingLoan.balance),
  pinned(14, 'Cash on hand', 'cash', 1860),
]
const mastercard = acct({ id: 25, name: 'BDO Mastercard', account_type: 'credit', balance: 0, credit_limit: 400000, bank: 'bdo', card_network: 'mastercard' })
const carLoan = acct({ id: 27, name: 'Car loan', account_type: 'loan', balance: 1200.5 })
const newCard = acct({ id: 28, name: 'New card', account_type: 'credit', balance: 0, credit_limit: 20000, my_role: 'viewer' })
/** The kinds the first six don't have: a debit and an e-wallet, a card that is due, one with no statement, and a loan and a card with nothing owed. */
const otherTiles: QuickBalanceTile[] = [
  pinned(11, 'BPI Payroll', 'checking', 84250.4),
  pinned(13, 'GCash', 'e_wallet', 0),
  pinned(mastercard.id, mastercard.name, 'credit', 0, { card: { amount_due: 900.1, due_date: '2026-03-28', overdue: false, incomplete: false, unbilled: 0 }, credit: { limit: 400000, available_now: 330000.05, complete: true, shared_with: [] } }),
  pinned(15, 'HSBC Red Mastercard', 'credit', -18742.3, { card: { amount_due: 0, due_date: null, overdue: false, incomplete: false, unbilled: 18742.3 } }),
  pinned(carLoan.id, carLoan.name, 'loan', carLoan.balance),
  pinned(newCard.id, newCard.name, 'credit', 0),
]
export const withTiles = (tiles: QuickBalanceTile[], data: HouseholdData, isPinned = true): HouseholdData => ({ ...data, quickBalances: { pinned: isPinned, max_tiles: 6, tiles } })
export const withSixTiles = (data: HouseholdData): HouseholdData =>
  withTiles(sixTiles, { ...data, accounts: [...data.accounts.filter(({ id }) => id !== housingLoan.id), housingLoan, amex, visa, jcb, wise] })
export const withOtherTiles = (data: HouseholdData): HouseholdData => withTiles(otherTiles, { ...data, accounts: [...data.accounts, mastercard, carLoan, newCard] })

// ─── Budgets ─────────────────────────────────────────────────────────────────────────────────────

const budget = (id: number, name: string, spent: number, limit: number | null, over: Partial<Allocation> = {}): Allocation =>
  savedAllocation({ id, name, allocation_type: 'budget', account_id: 11, current_amount: spent, target_amount: limit ?? undefined, period_frequency: 'monthly', period_start: '2026-03-01', period_end: '2026-03-31', ...over })
/** Seven with a limit: two are over, and Groceries is above its limit but within what it carried in. */
export const sevenBudgets: Allocation[] = [
  budget(801, 'Groceries', 15300, 15000, { carry_in: 2500, available: 17500, description: 'Weekly market and the big run' }),
  budget(802, 'Dining out', 5300, 5000),
  budget(803, 'Transport', 3600, 4500),
  budget(804, 'Gifts', 0, 0),
  // It took over 4,200 of overspending, so 800 is all there is.
  budget(805, 'Shopping', 1100.5, 5000, { carry_in: -4200, available: 800 }),
  budget(806, 'Books and courses abroad', 42.25, 200, { currency: 'USD', complete: false, missing: ['EUR', 'JPY'] }),
  budget(807, 'Utilities', 6000, 6000),
]
/** Two more, for what the first five on Home don't show: a limit by the month only, and spending with nothing available. */
export const otherBudgets: Allocation[] = [
  budget(811, 'Pets', 250.75, null, { monthly_target: 300, provisional: true }),
  budget(812, 'Hobbies', 10, 500, { carry_in: -600, available: -100 }),
]
/** The ones Home leaves out: no limit, and not active. */
const leftOut: Allocation[] = [budget(808, 'Pocket money', 750, null), budget(809, 'Old hobby', 900, 100, { is_active: false })]
export const withBudgets = (budgets: Allocation[], data: HouseholdData): HouseholdData => ({ ...data, allocations: [...budgets, ...data.allocations.filter((a) => a.allocation_type !== 'budget')] })
export const withSevenBudgets = (data: HouseholdData): HouseholdData => withBudgets([...sevenBudgets, ...leftOut], data)
/** Those Home shows, in order. */
export const FIRST_FIVE = ['Dining out', 'Shopping', 'Groceries', 'Transport', 'Gifts'] as const

// ─── The month end ───────────────────────────────────────────────────────────────────────────────

interface Ends {
  now: number
  income: number
  net: number
  close: number
  closings: [id: number, name: string | null, amount: number][]
  unassigned: number
}
/** Two currencies, whose figures share nothing. */
export const MONTH_ENDS = {
  PHP: { now: 343230.9, income: 82500.55, net: 66131.02, close: 409361.92, closings: [[11, 'BPI Payroll', 150381.42], [12, 'Metrobank Savings', 212600], [16, 'BDO Joint household', 46380.5]], unassigned: -1500.25 },
  USD: { now: 1250, income: 0, net: -1312.4, close: -62.4, closings: [[24, 'Wise Dollars', -62.4]], unassigned: 0 },
} satisfies Partial<Record<CurrencyCode, Ends>>

/** The snapshot's month end, the first of its three months, as `forecast_next_3_months` and `account_closings` have it. */
export function withMonthEnd(data: HouseholdData, ends: Partial<Record<CurrencyCode, Ends>> = MONTH_ENDS): HouseholdData {
  const span = { period_label: 'Mar 2026', period_start: '2026-03-12T00:00:00', period_end: '2026-04-01T00:00:00' }
  const rows = (Object.entries(ends) as [CurrencyCode, Ends][]).map(([currency, { now, income, net, close, closings, unassigned }]): ForecastPeriodCurrencyRow => ({
    currency, opening_balance: now, income, expenses: income - net, net, closing_balance: close, unposted_expenses: 0, statement_payables: 0, loan_payables: 0, moved_in: 0, moved_out: 0,
    by_account: closings.map(([account_id, account_name, closing_balance]) => ({ account_id, account_name, closing_balance, currency })), unassigned_closing: unassigned, overflow_moves: [],
  }))
  const first = rows[0]!
  const { snapshot } = 'USD' in ends ? withDollars(data) : data
  return {
    ...('USD' in ends ? withDollars(data) : data),
    snapshot: {
      ...snapshot,
      balances: { ...snapshot.balances, by_currency: snapshot.balances.by_currency.map((row) => ({ ...row, available_cash: ends[row.currency]?.now ?? row.available_cash })) },
      forecast_next_3_months: [{ ...first, ...span, by_currency: rows }],
      account_closings: [{ ...span, by_account: first.by_account, unassigned_closing: first.unassigned_closing, overflow_moves: [], by_currency: rows }],
    },
  }
}
/** Rates in use, and two items without one. */
export const withRates = (data: HouseholdData): HouseholdData => ({
  ...data,
  snapshot: { ...data.snapshot, fx: { rates: [{ base: 'USD', quote: 'PHP', rate: 58.25, as_of: '2026-03-11', source: 'currency-api', stale: false }], unconverted_count: 2 } },
})

/** All of it at once, on `data`. */
export const wholeHome = (data: HouseholdData = household): HouseholdData => withRates(withMonthEnd(withSevenBudgets(withSixTiles(data))))
