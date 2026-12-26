// STU-996: what touches one account, for its page's tests: its own rows, both sides of a transfer, a foreign row, a
// loan's payment and what a limited reply says. Every figure is made up. `amount` and `notes` are what the page said
// of the same replies before its rows took the list's look.
import type { Page } from '@playwright/test'
import type { FullTransaction, LimitedTransaction, PaginatedResponse, Transaction } from '@tally-trace/shared'
import { CARD, DOLLARS, expense, limited, LONG_NAME, move, PAYROLL, WALLET, withDollarAccount } from './activity'
import { accountDetailRoutes, household, housingLoan, mockHousehold, withLoan } from './fixtures/household'
import type { HouseholdData } from './fixtures/household'
import { addRoutes, apiRoute, errorRoute } from './mockApi'

const RENT = household.entries.find((entry) => entry.view === 'full' && entry.name === 'Rent')?.id ?? -1
const RENT_CATEGORY = household.categories.find((one) => one.name === 'Rent')?.id ?? -1
const HOUSEHOLD_TAG = household.tags.filter((tag) => tag.name === 'Household')
const own = (id: number, day: string, name: string, patch: Partial<FullTransaction> = {}): FullTransaction => expense(id, day, name, { account_id: PAYROLL, ...patch })
/** An account the reader can't see. */
const UNKNOWN = 424242
const HERE = { id: PAYROLL, name: 'BPI Payroll' }

export interface AccountRowFacts {
  row: Transaction
  /** The table's cells, lines split by " | ". */
  date: string
  what: string
  category: string
  /** The amount, whether it is money in, and the lines under it on every screen. */
  amount: string
  in?: true
  notes: string[]
  /** The original or projected amount. The table has it under the notes, a phone right under the amount. */
  under?: string
  /** The phone's lines: the name's, the second one, and under them and the amount when it was posted and that it is reconciled. */
  phone: { first: string; second: string; checked?: string }
}

export const ACCOUNT_FACTS: readonly AccountRowFacts[] = [
  {
    row: own(9701, '2026-03-12', 'March rent', { amount: 22000, category_id: RENT_CATEGORY, budget_entry_id: RENT, is_recurring: true, is_reconciled: true, posting_date: '2026-03-14T00:00:00', tags: HOUSEHOLD_TAG }),
    date: 'Mar 12 | Posted Mar 14', what: 'March rent | Household | Rent (Monthly) · Reconciled', category: 'Rent', amount: '−₱22,000.00', notes: [],
    phone: { first: 'March rent | +1', second: 'Mar 12 · Rent', checked: 'Posted Mar 14 · Reconciled' },
  },
  {
    row: own(9702, '2026-03-12', 'Salary', { transaction_type: 'credit', amount: 41250.5, category_id: undefined, posting_date: '2026-03-12T00:00:00' }),
    date: 'Mar 12', what: 'Salary', category: 'Uncategorized', amount: '+₱41,250.50', in: true, notes: [],
    phone: { first: 'Salary', second: 'Mar 12 · Uncategorized' },
  },
  {
    row: move(9703, '2026-03-11', 'Savings move', { transfer_fee: 25, is_reconciled: true, posting_date: '2026-03-13T00:00:00' }),
    date: 'Mar 11 | Posted Mar 13', what: 'Savings move | To GCash | Reconciled', category: 'Transfer', amount: '−₱10,025.00', notes: ['incl. fee ₱25.00'],
    phone: { first: 'Savings move', second: 'Mar 11 · To GCash · Transfer', checked: 'Posted Mar 13 · Reconciled' },
  },
  {
    // The other account pays the fee, so this one's amount hasn't got it.
    row: move(9704, '2026-03-11', 'Back from the wallet', { account_id: WALLET, transfer_from_account_id: WALLET, transfer_to_account_id: PAYROLL, transfer_fee: 15, amount: 500 }),
    date: 'Mar 11', what: 'Back from the wallet | From GCash', category: 'Transfer | Fee ₱15.00', amount: '+₱500.00', in: true, notes: [],
    phone: { first: 'Back from the wallet', second: 'Mar 11 · From GCash · Transfer · Fee ₱15.00' },
  },
  {
    row: move(9705, '2026-03-10', 'Dollars home', { account_id: DOLLARS, transfer_from_account_id: DOLLARS, transfer_to_account_id: PAYROLL, amount: 100, currency: 'USD', received_amount: 5650 }),
    date: 'Mar 10', what: 'Dollars home | From Dollar wallet', category: 'Transfer', amount: '+₱5,650.00', in: true, notes: [],
    phone: { first: 'Dollars home', second: 'Mar 10 · From Dollar wallet · Transfer' },
  },
  {
    row: move(9706, '2026-03-10', 'Dollars on the way', { account_id: DOLLARS, transfer_from_account_id: DOLLARS, transfer_to_account_id: PAYROLL, amount: 80, currency: 'USD', is_posted: false }),
    date: 'Mar 10', what: 'Dollars on the way | Pending | From Dollar wallet', category: 'Transfer', amount: 'Sent $80.00', notes: ["Amount sent in USD; the amount received isn't shown."],
    phone: { first: 'Dollars on the way | Pending', second: 'Mar 10 · From Dollar wallet · Transfer' },
  },
  {
    row: own(9707, '2026-03-09', 'Hotel in Osaka', { is_posted: false, projected_amount: 120, projected_currency: 'USD' }),
    date: 'Mar 9', what: 'Hotel in Osaka | Pending', category: 'Transport', amount: '≈ $120.00', notes: ["Face amount in USD; the effect on this account isn't known until it is posted."], under: 'Projected $120.00',
    phone: { first: 'Hotel in Osaka | Pending', second: 'Mar 9 · Transport' },
  },
  {
    row: own(9708, '2026-03-09', 'Airport coffee', { original_amount: 8.5, original_currency: 'USD' }),
    date: 'Mar 9', what: 'Airport coffee', category: 'Transport', amount: '−₱100.00', notes: [], under: 'Original $8.50',
    phone: { first: 'Airport coffee', second: 'Mar 9 · Transport' },
  },
  {
    row: move(9709, '2026-03-08', 'House loan payment', { transfer_to_account_id: housingLoan.id, amount: 3460, transfer_fee: 6390, loan_payment_kind: 'scheduled' }),
    date: 'Mar 8', what: 'House loan payment | To Pag-IBIG housing loan', category: 'Transfer', amount: '−₱9,850.00', notes: ['incl. fee ₱6,390.00'],
    phone: { first: 'House loan payment', second: 'Mar 8 · To Pag-IBIG housing loan · Transfer' },
  },
  {
    row: own(9710, '2025-12-30', '', { is_posted: false, amount: 1234567.89, category_id: 424242 }),
    date: 'Dec 30, 2025', what: 'Untitled transaction | Pending', category: 'Uncategorized', amount: '−₱1,234,567.89', notes: [],
    phone: { first: 'Untitled transaction | Pending', second: 'Dec 30, 2025 · Uncategorized' },
  },
  {
    // An account the reader has no part in keeps its stand-in.
    row: move(9711, '2025-12-29', LONG_NAME, { transfer_to_account_id: UNKNOWN, amount: 5000, transfer_fee: 0 }),
    date: 'Dec 29, 2025', what: `${LONG_NAME} | To Other account`, category: 'Transfer', amount: '−₱5,000.00', notes: [],
    phone: { first: LONG_NAME, second: 'Dec 29, 2025 · To Other account · Transfer' },
  },
  {
    row: move(9712, '2025-12-29', 'Card payment', { transfer_to_account_id: CARD, amount: 5000, created_by: 'Jo T.' }),
    date: 'Dec 29, 2025', what: 'Card payment | To HSBC Red Mastercard | by Jo T.', category: 'Transfer', amount: '−₱5,000.00', notes: [],
    phone: { first: 'Card payment', second: 'Dec 29, 2025 · To HSBC Red Mastercard · by Jo T. · Transfer' },
  },
  {
    row: own(9713, '2025-12-27', LONG_NAME, { amount: 458123.45, original_amount: 1234567.89, original_currency: 'USD', posting_date: '2025-12-30T00:00:00', is_reconciled: true }),
    date: 'Dec 27, 2025 | Posted Dec 30, 2025', what: `${LONG_NAME} | Reconciled`, category: 'Transport', amount: '−₱458,123.45', notes: [], under: 'Original $1,234,567.89',
    phone: { first: LONG_NAME, second: 'Dec 27, 2025 · Transport', checked: 'Posted Dec 30, 2025 · Reconciled' },
  },
  {
    row: own(9714, '2025-12-26', 'Bus fare', { is_reconciled: true }),
    date: 'Dec 26, 2025', what: 'Bus fare | Reconciled', category: 'Transport', amount: '−₱100.00', notes: [],
    phone: { first: 'Bus fare', second: 'Dec 26, 2025 · Transport', checked: 'Reconciled' },
  },
]
export const LIMITED_ACCOUNT_FACTS: readonly AccountRowFacts[] = [
  {
    row: limited(9721, '2025-12-28', 'Shared taxi', { account: HERE }),
    date: 'Dec 28, 2025', what: 'Shared taxi | by Jo T.', category: 'Transport', amount: '−₱320.00', notes: [],
    phone: { first: 'Shared taxi', second: 'Dec 28, 2025 · by Jo T. · Transport' },
  },
  {
    row: limited(9722, '2025-12-28', 'Shared dinner', { account: HERE, is_posted: false, currency: 'USD', amount: 45 }),
    date: 'Dec 28, 2025', what: 'Shared dinner | Pending | by Jo T.', category: 'Transport', amount: '≈ $45.00', notes: ["Estimated from the amount recorded in USD; the effect on this account isn't known until it is posted."],
    phone: { first: 'Shared dinner | Pending', second: 'Dec 28, 2025 · by Jo T. · Transport' },
  },
  {
    row: limited(9723, '2025-12-28', 'From Jo', { transaction_type: 'transfer', account: { id: null, name: 'Jo’s wallet' }, counterpart: HERE, currency: 'USD', amount: 60, category_name: null }),
    date: 'Dec 28, 2025', what: 'From Jo | From Jo’s wallet | by Jo T.', category: 'Transfer', amount: 'Sent $60.00', notes: ["Amount sent in USD; the amount received isn't shown."],
    phone: { first: 'From Jo', second: 'Dec 28, 2025 · From Jo’s wallet · by Jo T. · Transfer' },
  },
  {
    row: limited(9724, '2025-12-28', 'To Jo', { transaction_type: 'transfer', account: HERE, counterpart: { id: null, name: 'Jo’s bank' }, transfer_fee: 15, amount: 700, category_name: null }),
    date: 'Dec 28, 2025', what: 'To Jo | To Jo’s bank | by Jo T.', category: 'Transfer', amount: '−₱715.00', notes: ['incl. fee ₱15.00'],
    phone: { first: 'To Jo', second: 'Dec 28, 2025 · To Jo’s bank · by Jo T. · Transfer' },
  },
]
/** What a limited reply never has. A row says none of it, even if a reply came with it. */
export const NOT_THEIRS = {
  posting_date: '2026-03-14T00:00:00', is_reconciled: true, budget_entry_id: 1, is_recurring: true, original_amount: 8.5, original_currency: 'USD', projected_amount: 9, projected_currency: 'USD', description: 'Their own note',
}
const WITH_MORE: readonly AccountRowFacts[] = LIMITED_ACCOUNT_FACTS.map((fact, i) => ({ ...fact, row: { ...fact.row, ...NOT_THEIRS, id: 9731 + i } as LimitedTransaction }))
export const ALL_ACCOUNT_FACTS: readonly AccountRowFacts[] = [...ACCOUNT_FACTS, ...LIMITED_ACCOUNT_FACTS, ...WITH_MORE]
export const ACCOUNT_ROWS: readonly Transaction[] = ALL_ACCOUNT_FACTS.map((fact) => fact.row)

interface Opening {
  rows?: readonly Transaction[]
  accountId?: number
  /** Done once the replies are faked and before the page is asked for. */
  before?: () => Promise<void>
}

/** Fakes an account's page with `rows` as all that touches it, and opens it. */
export async function openAccountRows(page: Page, { rows = ACCOUNT_ROWS, accountId = PAYROLL, before }: Opening = {}): Promise<void> {
  const data: HouseholdData = { ...withLoan(withDollarAccount(household)), transactions: [...rows] }
  await mockHousehold(page, data)
  await addRoutes(page, [
    ...accountDetailRoutes(data, accountId),
    apiRoute<PaginatedResponse<Transaction>>('GET', '/transactions/', { items: [...rows], total: rows.length, has_more: false }),
    errorRoute('GET', `/accounts/${UNKNOWN}`, 404, 'Account not found'),
  ])
  await before?.()
  await page.goto(`/accounts/${accountId}`)
}
