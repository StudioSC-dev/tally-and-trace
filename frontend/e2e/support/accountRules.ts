// STU-995: one account's page as a card, a loan and a wallet, for the test every page takes: its states, and its dialogs,
// menus and actions, listed by name for the five rules. Every figure and name is made up.
import { expect } from '@playwright/test'
import type { Locator, Page } from '@playwright/test'
import type { Account, AutoPostPreview, CardCreditDetail, CardStatementsResponse, PaginatedResponse, Transaction } from '@tally-trace/shared'
import { actionsButton, choose, chooseAction, statementLine } from './accountPage'
import { avatarButton } from './avatarMenu'
import { CARD_ID, dialogRoutes } from './dialogs'
import { card, cardCharges, creditDetail, detailRoutes, entered, estimated, loan, statement, wallet } from './fixtures/accountPage'
import { household, mockHousehold, withLoan } from './fixtures/household'
import type { HouseholdData } from './fixtures/household'
import { apiRoute, errorRoute, mockApi, queryRoute } from './mockApi'
import type { ApiRoute } from './mockApi'
import type { ActionRule, DialogRule, MenuRule, RuleCase } from './pageRules'
import type { PageCase, PageState } from './pageStates'
import { FIELD } from './select'

const CARD = card({ id: CARD_ID })
const LOAN = loan()
const WALLET = wallet()
const JAN = '2026-01-20'
const FEB = '2026-02-20'

const only = (account: Account): HouseholdData => {
  const world = withLoan(household)
  return { ...world, accounts: [...world.accounts.filter((a) => a.id !== account.id), account] }
}

/** Shows the page of `account`, with `routes` answered over everything else. */
async function show(page: Page, account: Account, routes: ApiRoute[] = [], waiting: readonly string[] = []): Promise<void> {
  const data = only(account)
  await mockHousehold(page, data)
  await mockApi(page, [...dialogRoutes(data), ...detailRoutes(account), ...routes])
  for (const path of waiting) await page.route((url) => url.pathname === `/api/v1${path}`, () => undefined)
  await page.goto(`/accounts/${account.id}`)
}

/* ── The three states ─────────────────────────────────────────────────────────────────────────────────────────────── */

const noRows = apiRoute<PaginatedResponse<Transaction>>('GET', '/transactions/', { items: [], total: 0, has_more: false })
const noStatements: ApiRoute[] = [
  apiRoute<CardCreditDetail>('GET', `/cards/${CARD_ID}/credit`, creditDetail({ account_id: CARD_ID, statements: [], open_cycle: null })),
  apiRoute<CardStatementsResponse>('GET', `/accounts/${CARD_ID}/statements`, cardCharges([])),
]

interface Shown {
  name: string
  account: Account
  /** What the page reads: held for its loading state, failed for its error state. */
  held: readonly string[]
  failed: readonly string[]
  empty?: ApiRoute[]
  proof: PageCase['proof']
}

const accountCase = ({ name, account, held, failed, empty = [], proof }: Shown): PageCase => ({
  name,
  open: async (page: Page, state: PageState) => {
    // Never answered, so those parts stay in their loading state.
    const waiting = state === 'loading' ? held : []
    await show(page, account, state === 'empty' ? [noRows, ...empty] : state === 'error' ? failed.map((path) => errorRoute('GET', path, 500, 'boom')) : [], waiting)
    await expect(page.getByTestId(waiting.includes(`/accounts/${account.id}`) ? 'account-loading' : 'account-detail-title')).toBeVisible({ timeout: 15_000 })
  },
  proof,
  figures: (page) => ({
    // Before the account itself is read, the outline holds the place of its balance.
    leading: page.locator('[data-testid="account-detail-balance"], [data-testid="account-balance-pending"]'),
    others: page.locator('[data-testid="credit-available"], [data-testid="credit-limit"], [data-testid="loan-next-due"], [data-testid="loan-payments-left"], [data-testid="card-statement-owed"], [data-testid="account-transaction"] .tnum'),
  }),
})

const CARD_READS = [`/cards/${CARD_ID}/credit`, `/accounts/${CARD_ID}/statements`, '/transactions/']
const LOAN_READS = [`/accounts/${LOAN.id}/loan-schedule`, '/transactions/']

const noActivity = (page: Page): Locator => page.getByText('No transactions on this account yet.')
const rowsWait = (page: Page): Locator => page.getByTestId('account-transactions-loading')
const rowsFailed = (page: Page): Locator => page.getByTestId('account-transactions-error')

export const ACCOUNT_CASES: readonly PageCase[] = [
  accountCase({
    name: 'account, a card',
    account: CARD,
    held: CARD_READS,
    failed: CARD_READS,
    empty: noStatements,
    proof: {
      empty: (page) => ({ 'the statements message': page.getByText('No statements yet'), 'the activity message': noActivity(page) }),
      loading: (page) => ({ 'the credit outline': page.getByTestId('account-facts-pending'), 'the statements outline': page.getByTestId('statements-loading'), 'the activity outline': rowsWait(page) }),
      error: (page) => ({ 'the credit message': page.getByTestId('account-facts-failed'), 'the statements message': page.getByText("Couldn't load the statements"), 'the activity message': rowsFailed(page) }),
    },
  }),
  accountCase({
    name: 'account, a loan',
    account: LOAN,
    held: LOAN_READS,
    failed: LOAN_READS,
    proof: {
      empty: (page) => ({ 'the activity message': noActivity(page) }),
      loading: (page) => ({ 'the loan outline': page.getByTestId('account-facts-pending'), 'the payments outline': page.getByText('Loading payments'), 'the activity outline': rowsWait(page) }),
      error: (page) => ({ 'the loan message': page.getByText('Loan details unavailable'), 'the payments message': page.getByText("Couldn't load the payments"), 'the activity message': rowsFailed(page) }),
    },
  }),
  accountCase({
    name: 'account, a wallet',
    account: WALLET,
    // The account itself, so that the page is an outline in its own shape.
    held: [`/accounts/${WALLET.id}`],
    failed: ['/transactions/'],
    proof: {
      empty: (page) => ({ 'the activity message': noActivity(page) }),
      loading: (page) => ({ 'the outline': page.getByTestId('account-loading') }),
      error: (page) => ({ 'the activity message': rowsFailed(page), 'Try again': page.getByRole('button', { name: 'Try again' }) }),
    },
  }),
]

/* ── The five rules ───────────────────────────────────────────────────────────────────────────────────────────────── */

const panel = (page: Page): Locator => page.getByRole('dialog').last()
const named = (scope: Page | Locator, name: string): Locator => scope.getByRole('button', { name, exact: true })
const escape = (page: Page): Promise<void> => page.keyboard.press('Escape')
const cancel = (page: Page): Promise<void> => named(panel(page), 'Cancel').click()
const lastField = (page: Page): Locator => panel(page).locator(`form :is(input, ${FIELD}, textarea, .seg)`).filter({ visible: true }).last()

/** What the account's page offers for every type: its menu, and what that opens and sends. */
function always(open: (page: Page) => Promise<void>, account: Account) {
  const chosen = (choice: string) => (page: Page) => chooseAction(page, choice)
  /** An action whose button is in what `choice` opens. */
  const after = (name: string, choice: string, method: string, path: RegExp, find: (page: Page) => Promise<Locator> | Locator): ActionRule => ({
    name,
    method,
    path,
    open: async (page) => {
      await open(page)
      await chooseAction(page, choice)
      return find(page)
    },
  })
  const found = async (page: Page): Promise<void> => {
    await panel(page).locator('input[type="email"]').fill('lia@example.com')
    await named(panel(page), 'Look up').click()
  }
  const dialogs: DialogRule[] = [
    { name: 'edit account', open, show: chosen('Edit account'), panel, close: cancel, form: { last: lastField, main: (page) => named(panel(page), 'Update account') } },
    { name: 'share account', open, show: chosen('Share account'), panel, close: escape },
    { name: 'delete account', open, show: chosen('Delete account'), panel: (page) => page.getByTestId('confirm-dialog'), close: (page) => page.getByTestId('confirm-dialog-cancel').click() },
  ]
  const menus: MenuRule[] = [
    { name: 'User menu', button: avatarButton },
    { name: 'Account actions', button: actionsButton },
  ]
  const own = new RegExp(`/accounts/${account.id}$`)
  const actions: ActionRule[] = [
    after('save the account', 'Edit account', 'PUT', own, (page) => named(panel(page), 'Update account')),
    after('look up a person', 'Share account', 'GET', /\/users\/lookup$/, async (page) => {
      await panel(page).locator('input[type="email"]').fill('lia@example.com')
      return named(panel(page), 'Look up')
    }),
    after('share the account', 'Share account', 'POST', /\/accounts\/\d+\/shares$/, async (page) => {
      await found(page)
      return named(panel(page), 'Share with Lia M.')
    }),
    after('delete the account', 'Delete account', 'DELETE', own, (page) => page.getByTestId('confirm-dialog-confirm')),
    {
      name: 'make inactive',
      method: 'PUT',
      path: own,
      open: async (page) => {
        await open(page)
        await actionsButton(page).click()
        return page.getByRole('menuitem', { name: 'Make inactive', exact: true })
      },
    },
  ]
  return { dialogs, menus, actions }
}

/** Opens a page and waits until all of it is there. */
const opens = (account: Account, routes: ApiRoute[], shown: (page: Page) => Locator) => async (page: Page): Promise<void> => {
  await show(page, account, routes)
  await shown(page).waitFor()
  await page.waitForLoadState('networkidle')
}

/** A card with something in every part: January's statement has all five choices, and installments wait to be posted. */
const openCard = opens(
  CARD,
  [
    apiRoute<CardCreditDetail>(
      'GET',
      `/cards/${CARD_ID}/credit`,
      creditDetail({
        account_id: CARD_ID,
        statements: [
          statement(JAN, { owed: 4120.5, due_overridden: true, due_date: '2026-02-12', minimum_due: entered(900) }),
          statement(FEB, { status: 'open', owed: 6261.75, clear_through: 6261.75, outstanding: 6261.75, minimum_due: estimated(850) }),
        ],
        unposted: { count: 2, postable: 2, oldest_close: FEB, oldest_due: '2026-03-10' },
      }),
    ),
    apiRoute<CardStatementsResponse>('GET', `/accounts/${CARD_ID}/statements`, cardCharges()),
  ],
  (page) => statementLine(page, JAN),
)
const menuOf = (close: string) => (page: Page): Locator => statementLine(page, close).getByTestId('card-statement-actions')
const onStatement = (close: string, choice: string) => (page: Page): Promise<void> => choose(page, menuOf(close)(page), choice)

const figureForm = (name: string, choice: string, kind: 'due' | 'minimum'): DialogRule => ({
  name,
  open: openCard,
  show: onStatement(FEB, choice),
  panel: (page) => page.getByTestId(`card-${kind}-dialog`),
  close: cancel,
  form: { last: (page) => page.getByTestId(`card-${kind}-input`), main: (page) => page.getByTestId(`card-${kind}-save`) },
})
const saveFigure = (name: string, choice: string, kind: 'due' | 'minimum', value: string): ActionRule => ({
  name,
  method: 'PUT',
  path: /\/statements\/2026-02-20\/(due-date|minimum-due)$/,
  open: async (page) => {
    await openCard(page)
    await onStatement(FEB, choice)(page)
    await page.getByTestId(`card-${kind}-input`).fill(value)
    return page.getByTestId(`card-${kind}-save`)
  },
})
const clearFigure = (name: string): ActionRule => ({
  name: name.toLowerCase(),
  method: 'DELETE',
  path: /\/statements\/2026-01-20\/(due-date|minimum-due)$/,
  open: async (page) => {
    await openCard(page)
    await menuOf(JAN)(page).click()
    return page.getByRole('menuitem', { name, exact: true })
  },
})

const cardParts = always(openCard, CARD)
const CARD_RULES: RuleCase = {
  name: 'account, a card',
  open: openCard,
  dialogs: [
    ...cardParts.dialogs,
    { name: 'edit dates', open: openCard, show: onStatement(FEB, 'Edit dates'), panel: (page) => page.getByTestId('statement-dates-dialog'), close: (page) => page.getByTestId('statement-dates-cancel').click() },
    figureForm('enter the due date', 'Enter the due date', 'due'),
    figureForm('enter the minimum', 'Enter the minimum', 'minimum'),
    {
      name: 'pay',
      open: openCard,
      show: (page) => page.getByTestId('card-pay-open').click(),
      panel: (page) => page.getByTestId('card-pay-dialog'),
      close: escape,
      form: { last: (page) => page.getByTestId('card-pay-date'), main: (page) => page.getByTestId('card-pay-submit') },
    },
  ],
  menus: [
    ...cardParts.menus,
    ...['2026-03-20', FEB, JAN].map((close): MenuRule => ({ name: `the statement closing ${close}`, button: menuOf(close) })),
  ],
  actions: [
    ...cardParts.actions,
    saveFigure('save the due date', 'Enter the due date', 'due', '2026-03-14'),
    saveFigure('save the minimum', 'Enter the minimum', 'minimum', '900'),
    clearFigure('Clear the due date'),
    clearFigure('Clear the minimum'),
    {
      name: 'post the due installments',
      method: 'POST',
      path: /\/budget-entries\/post-due-installments$/,
      open: async (page) => {
        await openCard(page)
        return page.getByTestId('card-unposted-post')
      },
    },
  ],
}

const openLoan = opens(
  LOAN,
  [apiRoute<AutoPostPreview>('GET', `/accounts/${LOAN.id}/auto-post-preview`, { block: null, due_count: 0, oldest: null })],
  (page) => page.getByTestId('loan-change-date').first(),
)
const loanForm = (name: string, press: (page: Page) => Promise<void>): DialogRule => ({
  name,
  open: openLoan,
  show: press,
  panel: (page) => page.getByTestId('loan-payment-dialog'),
  close: cancel,
  form: { last: lastField, main: (page) => page.getByTestId('loan-payment-save') },
})
const record = (page: Page): Promise<void> => page.getByTestId('loan-record-payment').click()
const extra = (page: Page): Promise<void> => named(page, 'Extra principal').click()
const saveLoan = (name: string, path: RegExp, press: (page: Page) => Promise<void>): ActionRule => ({
  name,
  method: 'POST',
  path,
  open: async (page) => {
    await openLoan(page)
    await press(page)
    await page.getByTestId('loan-payment-amount').fill('9850')
    return page.getByTestId('loan-payment-save')
  },
})

const loanParts = always(openLoan, LOAN)
const LOAN_RULES: RuleCase = {
  name: 'account, a loan',
  open: openLoan,
  dialogs: [
    ...loanParts.dialogs,
    loanForm('record payment', record),
    loanForm('extra principal', extra),
    {
      name: 'change date',
      open: openLoan,
      show: (page) => page.getByTestId('loan-change-date').first().click(),
      panel: (page) => page.getByTestId('force-date-dialog'),
      close: escape,
      form: { last: (page) => page.getByTestId('force-date-input'), main: (page) => page.getByTestId('force-date-save') },
    },
  ],
  menus: loanParts.menus,
  actions: [
    ...loanParts.actions,
    saveLoan('record a payment', /\/loan-payment$/, record),
    saveLoan('pay extra principal', /\/loan-prepayment$/, extra),
    {
      name: 'turn on autopay',
      method: 'POST',
      path: /\/accounts\/\d+\/auto-post$/,
      open: async (page) => {
        await openLoan(page)
        return page.getByTestId('settlement-toggle')
      },
    },
  ],
}

/** Two pages of activity on the wallet, so that the list has its pager. */
const manyRows = queryRoute<PaginatedResponse<Transaction>>('GET', '/transactions/', (query) => {
  const [row] = household.transactions.filter((t) => t.view !== 'limited')
  const offset = Number(query.get('offset') ?? 0)
  const items = Array.from({ length: 30 }, (_, at): Transaction => ({ ...row, id: 5000 + at, account_id: WALLET.id })).slice(offset, offset + Number(query.get('limit') ?? 30))
  return { items, total: 30, has_more: offset + items.length < 30 }
})
const openWallet = opens(WALLET, [manyRows], (page) => page.getByTestId('account-transaction').first())
const walletParts = always(openWallet, WALLET)
const WALLET_RULES: RuleCase = {
  name: 'account, a wallet',
  open: openWallet,
  dialogs: walletParts.dialogs,
  menus: walletParts.menus,
  actions: [
    ...walletParts.actions,
    {
      name: 'the next page of the activity',
      method: 'GET',
      path: /\/transactions\/$/,
      open: async (page) => {
        await openWallet(page)
        return page.getByTestId('account-transactions-pager').getByRole('button', { name: /next/i })
      },
    },
  ],
}

export const ACCOUNT_RULES: readonly RuleCase[] = [CARD_RULES, LOAN_RULES, WALLET_RULES]
