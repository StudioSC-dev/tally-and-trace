/**
 * One account, in every kind and role, for the account page's specs (STU-995). Every figure, name and date is made up.
 * The day is the household's: 2026-03-12 in Manila.
 */
import type { Page } from '@playwright/test'
import type {
  Account,
  AccountPermissions,
  AccountRole,
  AutoPostPreview,
  CardCredit,
  CardCreditDetail,
  CardStatements,
  LimitedCardStatements,
  LimitedLoanSchedule,
  LimitedStatement,
  LoanSchedule,
  MinimumDue,
  Statement,
  StatementDue,
} from '@tally-trace/shared'
import type { ApiMock, ApiRoute } from '../mockApi'
import { apiRoute, mockApi } from '../mockApi'
import { acct, editorPerms, household, housingLoan, loanScheduleRoute, mockHousehold, ownerPerms } from './household'
import type { HouseholdData } from './household'

export const NO_PERMISSIONS: AccountPermissions = {
  can_edit_settings: false,
  can_manage_shares: false,
  can_add_transactions: false,
  can_delete: false,
  can_view_details: false,
}

export const PERMISSIONS: Record<AccountRole, AccountPermissions> = {
  owner: ownerPerms,
  admin: { ...ownerPerms, can_delete: false },
  editor: editorPerms,
  viewer: { ...NO_PERMISSIONS, can_view_details: true },
  tag_viewer: NO_PERMISSIONS,
}

/** `account` as the server sends it to each role: what it holds back is null, or absent through a Household. */
export function seenAs(account: Account, role: AccountRole): Account {
  if (role === 'owner') return account
  const shared: Account = { ...account, my_role: role, is_shared: null, owner_id: 2, owner_name: 'Ana L.', permissions: PERMISSIONS[role] }
  if (role === 'admin') return shared
  if (role !== 'tag_viewer')
    return { ...shared, description: null, credit_limit: null, shares_limit_with_account_id: null, minimum_due_rule: null, payment_account_id: null, loan_annual_rate: null, loan_term_months: null, loan_payment_amount: null }
  const { id, name, account_type, card_network, bank, currency, balance, owner_name, tags, my_role, permissions } = shared
  return { id, name, account_type, card_network, bank, currency, balance, owner_name, tags, my_role, permissions }
}

export const CARD_ID = 701
export const card = (over: Partial<Account> = {}): Account =>
  acct({
    id: CARD_ID,
    name: 'BDO Gold Mastercard',
    account_type: 'credit',
    balance: -6261.75,
    bank: 'bdo',
    card_network: 'mastercard',
    credit_limit: 50000,
    billing_cycle_start: 20,
    days_until_due_date: 21,
    payment_account_id: 11,
    ...over,
  })

export const checking = (over: Partial<Account> = {}): Account => acct({ id: 702, name: 'BPI Payroll account', account_type: 'checking', balance: 84250.4, bank: 'bpi', ...over })
export const savings = (over: Partial<Account> = {}): Account => acct({ id: 703, name: 'Metrobank Savings', account_type: 'savings', balance: 212600, bank: 'metrobank', ...over })
export const wallet = (over: Partial<Account> = {}): Account =>
  acct({ id: 704, name: 'GCash', account_type: 'e_wallet', balance: 3415.75, bank: 'gcash', is_spending_wallet: true, ...over })
export const cash = (over: Partial<Account> = {}): Account => acct({ id: 705, name: 'Cash on hand', account_type: 'cash', balance: 1860, is_spending_wallet: true, ...over })
export const loan = (over: Partial<Account> = {}): Account => ({ ...housingLoan, ...over })

const NO_RULE: MinimumDue = { amount: null, remaining: null, source: 'unavailable', reason: 'no_rule', complete: false, assumptions: [], inputs: null }
export const estimated = (amount: number, over: Partial<MinimumDue> = {}): MinimumDue => ({ amount, remaining: amount, source: 'estimate', reason: null, complete: false, assumptions: ['fees_not_itemised'], inputs: null, ...over })
export const entered = (amount: number, remaining = amount): MinimumDue => ({ amount, remaining, source: 'statement', reason: null, complete: true, assumptions: [], inputs: null })

const nextMonth = (day: string, dayOfMonth: string, by: number): string => {
  const [year = 0, month = 0] = day.split('-').map(Number)
  const date = new Date(Date.UTC(year, month - 1 + by, 1))
  return `${date.toISOString().slice(0, 7)}-${dayOfMonth}`
}

/** One closed statement of the first reply: it closes on the 20th, is due on the 10th after, and is paid. */
export const statement = (close: string, over: Partial<StatementDue> = {}): StatementDue => ({
  close_date: close,
  due_date: nextMonth(close, '10', 1),
  due_overridden: false,
  computed_due_date: nextMonth(close, '10', 1),
  status: 'paid',
  owed: 0,
  clear_through: 0,
  outstanding: 0,
  incomplete: false,
  minimum_due: NO_RULE,
  unposted_installments: 0,
  unposted_postable: 0,
  period_start: nextMonth(close, '21', -1),
  usual_start: nextMonth(close, '21', -1),
  usual_close: close,
  close_overridden: false,
  start_overridden: false,
  ...over,
})

export const openCycle = (over: Partial<NonNullable<CardCreditDetail['open_cycle']>> = {}): NonNullable<CardCreditDetail['open_cycle']> => ({
  close_date: '2026-03-20',
  due_date: '2026-04-10',
  due_overridden: false,
  computed_due_date: '2026-04-10',
  period_start: '2026-02-21',
  usual_start: '2026-02-21',
  usual_close: '2026-03-20',
  close_overridden: false,
  start_overridden: false,
  ...over,
})

/** The same statement in the second reply, which writes its dates with a time. */
export const charges = (close: string, amount: number, over: Partial<Statement> = {}): Statement => ({
  close_date: `${close}T00:00:00`,
  due_date: `${nextMonth(close, '10', 1)}T00:00:00`,
  amount_due: amount,
  currency: 'PHP',
  status: 'paid',
  statement_balance: amount,
  lines: [],
  unconverted_lines: [],
  ...over,
})

export const creditFigures = (over: Partial<CardCredit> = {}): CardCredit => ({
  account_id: CARD_ID,
  currency: 'PHP',
  limit: 50000,
  as_of: '2026-03-12',
  available_now: 43738.25,
  available_with_planned: 43738.25,
  planned_by: null,
  complete: true,
  uncounted_shared: 0,
  unknown_count: 0,
  opening: { balance_owed: 6261.75, pending_total: 0, installment_hold: 0, missed_total: 0 },
  planned_charges_total: 0,
  missed: [],
  planned_payments: [],
  checks: [],
  fx: [],
  fx_buffer_pct: 3,
  shared_with: [],
  ...over,
})

export const creditDetail = (over: Partial<CardCreditDetail> = {}): CardCreditDetail => ({
  account_id: CARD_ID,
  name: 'BDO Gold Mastercard',
  currency: 'PHP',
  credit: creditFigures({ available_now: 41238.25, opening: { balance_owed: 6261.75, pending_total: 0, installment_hold: 2500, missed_total: 0 } }),
  rule: null,
  statements: [
    statement('2025-12-20'),
    statement('2026-01-20', { owed: 4120.5 }),
    statement('2026-02-20', { status: 'open', owed: 6261.75, clear_through: 6261.75, outstanding: 6261.75, minimum_due: estimated(850) }),
  ],
  open_cycle: openCycle(),
  unposted: null,
  ...over,
})

export const cardCharges = (statements: Statement[] = [
  charges('2026-02-20', 6261.75, {
    status: 'open',
    lines: [
      { date: '2026-02-03T00:00:00', display_description: 'Tindahan ni Aling Nena', amount: 4761.75, transaction_id: 901 },
      { date: '2026-02-14T00:00:00', display_description: 'Klook, Osaka tickets', amount: 1500, transaction_id: 902, posted_date: '2026-02-16' },
    ],
  }),
  charges('2026-03-20', 1290, { status: 'open', lines: [{ date: '2026-03-02T00:00:00', display_description: 'Mercury Drug', amount: 1290, transaction_id: 903 }] }),
]): CardStatements => ({ view: 'full', account_id: CARD_ID, name: 'BDO Gold Mastercard', currency: 'PHP', statements })

/** The second reply as a viewer gets it: no ids, no estimates. */
export const limitedCharges = (full: CardStatements): LimitedCardStatements => ({
  view: 'limited',
  name: full.name,
  currency: full.currency,
  statements: full.statements.map(
    (s): LimitedStatement => ({
      close_date: s.close_date,
      due_date: s.due_date,
      amount_due: s.amount_due,
      currency: s.currency,
      status: s.status,
      lines: s.lines.map(({ date, display_description, amount }) => ({ date, display_description, amount })),
      ...(s.incomplete ? { incomplete: true as const } : {}),
    }),
  ),
})

export const loanSchedule = (over: Partial<LoanSchedule> = {}): LoanSchedule => ({
  ...(loanScheduleRoute().body as LoanSchedule),
  settlement: 'manual',
  ...over,
})

export const limitedLoanSchedule: LimitedLoanSchedule = {
  view: 'limited',
  name: housingLoan.name,
  currency: 'PHP',
  owed: 1180000,
  next_due_date: '2026-03-15',
  payments_left: 217,
  rows: [
    { due_date: '2026-02-15', amount: 9850, status: 'paid' },
    { due_date: '2026-03-15', amount: 9850, status: 'open' },
    { due_date: '2026-04-15', amount: 9850, status: 'open' },
    { due_date: '2026-05-15', amount: 9850, status: 'open' },
    { due_date: '2026-06-15', amount: 9850, status: 'open' },
  ],
}

/** The household with these accounts too, each answering its own page. */
export const withAccounts = (accounts: Account[], data: HouseholdData = household): HouseholdData => ({ ...data, accounts: [...data.accounts, ...accounts] })

/** What the page of `account` reads beside the account and its rows. Register other answers after it. */
export function detailRoutes(account: Account): ApiRoute[] {
  const { can_view_details: details, can_edit_settings: manages } = account.permissions
  if (!details) return []
  if (account.account_type === 'credit') {
    const statements = account.my_role === 'viewer' ? limitedCharges(cardCharges()) : cardCharges()
    return [
      apiRoute(`GET`, `/accounts/${account.id}/statements`, statements),
      ...(manages ? [apiRoute<CardCreditDetail>('GET', `/cards/${account.id}/credit`, creditDetail())] : []),
    ]
  }
  if (account.account_type === 'loan') {
    const schedule = account.my_role === 'viewer' ? limitedLoanSchedule : loanSchedule(manages ? {} : { settlement: null, proposed_split: null, annual_rate: null, payment_amount: null, amortization: null })
    return [
      apiRoute('GET', `/accounts/${account.id}/loan-schedule`, schedule),
      ...(manages ? [apiRoute<AutoPostPreview>('GET', `/accounts/${account.id}/auto-post-preview`, { block: null, due_count: 0, oldest: null })] : []),
    ]
  }
  return []
}

export async function mockAccount(page: Page, account: Account, routes: ApiRoute[] = [], data: HouseholdData = household): Promise<ApiMock> {
  await mockHousehold(page, withAccounts([account], { ...data, accounts: data.accounts.filter((a) => a.id !== account.id) }))
  return mockApi(page, [apiRoute<Account>('GET', `/accounts/${account.id}`, account), ...detailRoutes(account), ...routes])
}

/** Opens the account's page with its own replies in, and waits for its title. */
export async function openAccount(page: Page, account: Account, routes: ApiRoute[] = [], data: HouseholdData = household): Promise<ApiMock> {
  const mock = await mockAccount(page, account, routes, data)
  await page.goto(`/accounts/${account.id}`)
  await page.getByTestId('account-detail-title').waitFor()
  return mock
}
