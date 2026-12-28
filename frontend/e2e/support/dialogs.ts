import { expect } from '@playwright/test'
import type { Locator, Page } from '@playwright/test'
import type { Account, CardCreditDetail, CardStatements, CloseDayReport, DescriptionSuggestion, FullBudgetEntry, InstallmentReview, StatementDatesReport } from '@tally-trace/shared'
import {
  REVIEW_PLAN_ID,
  household,
  householdCreateRoutes,
  householdDialogRoutes,
  householdSaveRoutes,
  householdWishlistRoutes,
  housingLoan,
  installmentReviewRoutes,
  loanScheduleRoute,
  mockHousehold,
  withInstallmentReview,
  withLoan,
} from './fixtures/household'
import type { HouseholdData } from './fixtures/household'
import { actionsButton, chooseAction, openFromList } from './accountPage'
import { goalRow, openBudget } from './budgets'
import { apiRoute, addRoutes, mockApi, queryRoute } from './mockApi'
import type { ApiMock, ApiRoute } from './mockApi'
import { accountTrigger, chooseAccount } from './accountSelect'
import { expandDue, filterDue, onPhone } from './transactions'
import { addButton } from './add'
import { balanceWith, estimateOf, forecastOf, timelineRoute } from './forecast'
import { adjustButton, FULL, usualServer } from './usualWindow'
import { amountBox, descriptionBox } from './entryForm'
import { chooseIn, expectValue, fieldAfter, fieldsIn } from './select'
import { tagFilters } from './tagFilter'

/** How long a page may take to first render. */
const READY_MS = 15_000

const CARD = household.accounts.find((a) => a.account_type === 'credit')
if (!CARD) throw new Error('the fixture has no credit card')
export const CARD_ID = CARD.id
/** The posted ride whose actions dialog asks before a delete, and which is neither shared nor repeated. */
const RIDE = household.transactions.find((t) => t.view !== 'limited' && t.description === 'Grab to Makati')
if (!RIDE) throw new Error('the fixture has no Grab to Makati')
export const RIDE_ID = RIDE.id

export const closeDayReport: CloseDayReport = {
  card_id: CARD_ID,
  dry_run: true,
  changed: false,
  refused: false,
  reasons: [],
  old_close_day: 20,
  new_close_day: 24,
  entries: [{ entry_id: REVIEW_PLAN_ID, old_next_occurrence: '2026-03-20', new_next_occurrence: '2026-03-24', old_anchor_day: 20, new_anchor_day: 24, rows: [] }],
  printed_dues: [],
  minimum_dues: [],
  past_statements: [],
  history_shift_accepted: false,
}

export const datesReport: StatementDatesReport = {
  card_id: CARD_ID,
  dry_run: true,
  changed: true,
  refused: false,
  reasons: [],
  close_date_before: '2026-02-20',
  close_date_after: '2026-02-21',
  period_start: '2026-01-21',
  usual_start: '2026-01-21',
  usual_close: '2026-02-20',
  statements: [],
  moved_rows: [{ transaction_id: 31, day: '2026-02-21', description: 'Grocery run', amount: -250.5, from_close: '2026-03-20', to_close: '2026-02-21' }],
  redated_installment_rows: [],
  rekeyed: { due: 0, minimum: 0, reconciliation: 0 },
  needs_acknowledgement: false,
  history_shift_accepted: false,
}

/** The card with one closed statement. */
const credit: CardCreditDetail = {
  account_id: CARD_ID,
  name: CARD.name,
  currency: 'PHP',
  credit: null,
  rule: null,
  statements: [
    {
      close_date: '2026-02-20',
      due_date: '2026-03-13',
      due_overridden: false,
      computed_due_date: '2026-03-13',
      period_start: '2026-01-21',
      usual_start: '2026-01-21',
      usual_close: '2026-02-20',
      close_overridden: false,
      start_overridden: false,
      status: 'open',
      owed: 1000,
      clear_through: 1000,
      outstanding: 1000,
      incomplete: false,
      minimum_due: { amount: null, remaining: null, source: 'unavailable', reason: 'no_rule', complete: true, assumptions: [], inputs: null },
      unposted_installments: 0,
      unposted_postable: 0,
    },
  ],
  open_cycle: null,
  unposted: null,
}

/** The installment behind the review's Edit installment. */
const reviewEntry: FullBudgetEntry = {
  ...(household.entries.find((e) => e.view === 'full') as FullBudgetEntry),
  id: REVIEW_PLAN_ID,
  name: 'Laptop, 12 months',
  account_id: CARD_ID,
}

/** What recording a card payment answers: the household's created transaction stands in for the transfer. */
const paidRoutes = (data: HouseholdData): ApiRoute[] =>
  householdCreateRoutes(data)
    .filter((r) => r.method === 'POST' && r.path === '/transactions/')
    .map((r) => ({ ...r, path: `/cards/${CARD_ID}/payments` }))

/** Every read and save the pop-ups below make. */
export const dialogRoutes = (data: HouseholdData = household): ApiRoute[] => [
  ...paidRoutes(data),
  ...householdCreateRoutes(data),
  ...householdDialogRoutes(data),
  ...householdSaveRoutes(data),
  ...householdWishlistRoutes(),
  ...installmentReviewRoutes(),
  apiRoute<CardCreditDetail>('GET', `/cards/${CARD_ID}/credit`, credit),
  apiRoute<CardStatements>('GET', `/accounts/${CARD_ID}/statements`, { view: 'full', account_id: CARD_ID, name: CARD.name, currency: 'PHP', statements: [] }),
  apiRoute<CloseDayReport>('POST', `/cards/${CARD_ID}/closing-day`, closeDayReport),
  apiRoute<StatementDatesReport>('POST', `/cards/${CARD_ID}/statements/2026-02-20/dates`, datesReport),
  apiRoute<FullBudgetEntry>('GET', `/budget-entries/${REVIEW_PLAN_ID}`, reviewEntry),
  apiRoute<Record<string, never>>('DELETE', `/transactions/${RIDE_ID}`, {}),
  apiRoute<Account>('POST', '/accounts/', CARD, 201),
  loanScheduleRoute(),
  apiRoute('POST', `/accounts/${housingLoan.id}/loan-payment`, { id: 990 }, 201),
  apiRoute('PUT', `/cards/${CARD_ID}/statements/2026-02-20/minimum-due`, {}),
  apiRoute<{ items: DescriptionSuggestion[] }>('GET', '/transactions/description-suggestions', { items: [] }),
  ...data.allocations
    .filter((a) => a.allocation_type === 'budget')
    .map((a) => queryRoute('GET', `/allocations/${a.id}/transactions`, () => ({ items: [], total: 0, page: 1, page_size: 10, has_more: false }))),
]

/** Opens a page signed in as the household's user, once its heading is up and its data has settled. */
export async function openPage(page: Page, route: string, heading: string, data: HouseholdData = household): Promise<ApiMock> {
  const api = await mockHousehold(page, data)
  await mockApi(page, dialogRoutes(data))
  await page.goto(route)
  await expect(page.getByRole('heading', { level: 1, name: heading })).toBeVisible({ timeout: READY_MS })
  await page.waitForLoadState('networkidle')
  return api
}

/** What can be changed in a form. */
interface FormCase {
  /** A field to type in. */
  text: (panel: Locator) => Locator
  /** Changes a choice, with nothing typed, and leaves its list closed. */
  choose: (panel: Locator) => Promise<void>
  /** What shows that the choice was made. */
  chosen: (panel: Locator) => Promise<void>
  /** The field of an account list that can be opened without choosing. */
  list?: string
}

/** One pop-up of the shared dialog. */
export interface DialogCase {
  name: string
  /** The component it is in. */
  source: string
  role: 'dialog' | 'alertdialog'
  /** What it is called. */
  label: string | RegExp
  /** Its dark area. */
  overlay: string
  /** Whether a press on the dark area closes it. */
  outside: boolean
  /** Changes something in it, as a person does (STU-998). Null for one that holds nothing that can be lost. */
  change: ((panel: Locator) => Promise<void>) | null
  /** For one that is drawn before all it reads is in: what waits for the rest, which brings more controls. */
  loaded?: (panel: Locator) => Promise<void>
  /** Goes to where `opener` can be pressed. */
  ready: (page: Page) => Promise<ApiMock>
  /** The menu button to press first, when `opener` is a choice in a menu. */
  menu?: (page: Page) => Locator
  /** What opens it. */
  opener: (page: Page) => Locator
  /** What has focus once it is open, or `panel` for the pop-up itself. */
  starts: ((panel: Locator) => Locator) | 'panel'
  /** What has focus once it is closed, when that isn't the opener or its menu's button. */
  returns?: (page: Page) => Locator
  /** Set for a form. */
  form?: FormCase
}

const byId = (id: string): string => `[data-testid="${id}"]`
const close = (panel: Locator): Locator => panel.getByRole('button', { name: /^Close/ }).first()

/** The menu of the card's one closed statement. */
const statementActions = (page: Page): Locator => page.getByTestId('card-statement-actions').first()

/** A pop-up with no test id of its own, by the heading on it. */
const titled = (title: string): string => `.modal-backdrop:has(h2:text-is("${title}"))`
/** Where a form's account is chosen. */
const accountChoice: Pick<FormCase, 'choose' | 'chosen' | 'list'> = {
  choose: (panel) => chooseAccount(panel, 'account_id', 'BPI Payroll'),
  chosen: (panel) => expect(accountTrigger(panel, 'account_id')).toContainText('BPI Payroll'),
  list: 'account_id',
}
/** A form's select, changed to `value`. */
const selectChoice = (select: (panel: Locator) => Locator, value: string): Pick<FormCase, 'choose' | 'chosen'> => ({
  choose: async (panel) => void (await chooseIn(select(panel), value)),
  chosen: (panel) => expectValue(select(panel), value),
})
/** A form's button that is on once chosen. */
const pressChoice = (button: (panel: Locator) => Locator): Pick<FormCase, 'choose' | 'chosen'> => ({
  choose: (panel) => button(panel).click(),
  chosen: (panel) => expect(button(panel)).toHaveAttribute('aria-pressed', 'true'),
})
const firstText = (panel: Locator): Locator => panel.locator('input[type="text"]').first()

const duePage = async (page: Page, data?: HouseholdData): Promise<ApiMock> => {
  const api = await openPage(page, '/allocations?tab=recurring', 'Plans', data)
  await expandDue(page)
  return api
}

const fills = (field: (panel: Locator) => Locator, value: string) => (panel: Locator): Promise<void> => field(panel).fill(value)
/** Chooses a receipt, which is not sent before Upload. */
export const chooseReceipt = (panel: Locator): Promise<void> => panel.getByTestId('receipt-file').setInputFiles({ name: 'slip.png', mimeType: 'image/png', buffer: Buffer.from('made up') })

/** Every pop-up that uses the shared dialog, as in the ticket's table. */
export const DIALOGS: readonly DialogCase[] = [
  {
    name: 'question',
    source: 'ConfirmDialog.tsx',
    role: 'alertdialog',
    label: /^Delete/,
    overlay: byId('confirm-dialog-overlay'),
    outside: true,
    change: null,
    ready: async (page) => {
      const api = await openPage(page, '/transactions', 'Activity')
      await page.locator(`[data-transaction-id="${RIDE_ID}"]`).first().click()
      return api
    },
    opener: (page) => page.locator('.modal-backdrop').getByRole('button', { name: 'Delete transaction' }),
    starts: (panel) => panel.getByTestId('confirm-dialog-cancel'),
  },
  {
    name: 'closing day',
    source: 'CloseDayDialog.tsx',
    role: 'dialog',
    label: /closing day/i,
    overlay: byId('close-day-overlay'),
    outside: false,
    change: null,
    ready: async (page) => {
      const api = await openPage(page, '/accounts', 'Accounts')
      await openFromList(page, CARD.name)
      await chooseAction(page, 'Edit account')
      await page.getByRole('button', { name: 'Show details' }).click()
      await chooseIn(fieldAfter(page, 'Statement closes (day of month)'), '24')
      return api
    },
    loaded: (panel) => expect(panel.getByTestId('close-day-confirm')).toBeVisible(),
    opener: (page) => page.getByRole('button', { name: 'Update account', exact: true }),
    starts: 'panel',
  },
  {
    name: 'statement dates',
    source: 'StatementDatesDialog.tsx',
    role: 'dialog',
    label: /dates/i,
    overlay: byId('statement-dates-overlay'),
    outside: false,
    change: fills((panel) => panel.getByTestId('statement-dates-close'), '2026-02-21'),
    ready: (page) => openPage(page, `/accounts/${CARD_ID}`, CARD.name),
    menu: statementActions,
    opener: (page) => page.getByRole('menuitem', { name: 'Edit dates', exact: true }),
    starts: 'panel',
  },
  {
    name: 'statement minimum',
    source: 'account/StatementFigureDialog.tsx',
    role: 'dialog',
    label: 'Enter the minimum',
    overlay: titled('Enter the minimum'),
    outside: false,
    change: fills((panel) => panel.getByTestId('card-minimum-input'), '512'),
    ready: (page) => openPage(page, `/accounts/${CARD_ID}`, CARD.name),
    menu: statementActions,
    opener: (page) => page.getByRole('menuitem', { name: 'Enter the minimum', exact: true }),
    starts: (panel) => panel.getByTestId('card-minimum-input'),
  },
  {
    name: 'loan payment',
    source: 'account/LoanPaymentDialog.tsx',
    role: 'dialog',
    label: 'Record payment',
    overlay: titled('Record payment'),
    outside: false,
    change: fills((panel) => panel.getByTestId('loan-payment-amount'), '512'),
    ready: async (page) => {
      const api = await openPage(page, '/accounts', 'Accounts', withLoan(household))
      await openFromList(page, housingLoan.name)
      return api
    },
    opener: (page) => page.getByTestId('loan-record-payment'),
    starts: (panel) => panel.getByTestId('loan-payment-amount'),
  },
  {
    name: 'card payment',
    source: 'CardPayDialog.tsx',
    role: 'dialog',
    label: /^Pay/,
    overlay: byId('card-pay-overlay'),
    outside: true,
    change: fills((panel) => panel.getByTestId('card-pay-amount'), '512'),
    ready: (page) => duePage(page),
    loaded: (panel) => expect(panel.getByTestId('card-pay-amount')).toBeVisible(),
    opener: (page) => page.getByTestId('due-pay').first(),
    starts: close,
  },
  {
    name: 'due details, Home',
    source: 'due/DueDetails.tsx',
    role: 'dialog',
    label: /./,
    overlay: byId('due-details-overlay'),
    outside: true,
    change: null,
    ready: (page) => openPage(page, '/', 'Home'),
    loaded: (panel) => expect(panel.getByTestId('due-details-edit-entry')).toBeVisible(),
    opener: (page) => page.getByTestId('due-row').locator('button[data-row-title]').first(),
    starts: close,
  },
  {
    name: 'quick balances',
    source: 'QuickBalancesEditor.tsx',
    role: 'dialog',
    label: 'Quick balances',
    overlay: '.modal-backdrop:has([data-testid="quick-balances-editor"])',
    outside: false,
    change: (panel) => panel.locator('[data-testid^="quick-balance-remove-"]').first().click(),
    ready: (page) => openPage(page, '/', 'Home'),
    opener: (page) => page.getByTestId('quick-balances-edit'),
    starts: close,
  },
  {
    name: 'spending breakdown',
    source: 'SpendingBreakdownDialog.tsx',
    role: 'dialog',
    label: /^Spending/,
    overlay: byId('spending-breakdown-dialog'),
    outside: true,
    change: null,
    ready: (page) => openPage(page, '/transactions', 'Activity'),
    loaded: (panel) => expect(panel.getByRole('button', { name: /^Rent/ })).toBeVisible(),
    opener: (page) => page.getByRole('button', { name: 'Breakdown', exact: true }),
    starts: close,
  },
  {
    name: 'activity filters',
    source: 'transactions/ActivityFilters.tsx',
    role: 'dialog',
    label: 'Filters',
    overlay: '.modal-backdrop:has([data-testid="transactions-filters"])',
    outside: true,
    change: null,
    ready: (page) => openPage(page, '/transactions', 'Activity'),
    opener: (page) => page.getByTestId('transactions-filters-toggle'),
    starts: (panel) => panel.locator('button:not([disabled], [data-sheet-close])').first(),
  },
  {
    // Home's, which Accounts, Forecast and Plans have too.
    name: 'tag filter',
    source: 'TagFilterWindow.tsx',
    role: 'dialog',
    label: 'Filters',
    overlay: '.modal-backdrop:has([data-testid="tag-filter-window"])',
    outside: true,
    change: null,
    ready: (page) => openPage(page, '/', 'Home'),
    opener: tagFilters,
    starts: (panel) => fieldsIn(panel),
  },
  {
    name: 'mark paid',
    source: 'MarkPaidDialog.tsx',
    role: 'dialog',
    label: /./,
    overlay: byId('mark-paid-overlay'),
    outside: true,
    change: fills((panel) => panel.getByTestId('mark-paid-date'), '2026-03-07'),
    ready: (page) => duePage(page),
    opener: (page) => page.getByTestId('due-mark-paid').first(),
    starts: close,
  },
  {
    name: 'due details',
    source: 'due/DueDetails.tsx',
    role: 'dialog',
    label: /^Emergency fund top-up$/,
    overlay: byId('due-details-overlay'),
    outside: true,
    change: null,
    ready: (page) => duePage(page),
    opener: (page) => page.getByTestId('due-row').locator('button[data-row-title]').first(),
    starts: close,
  },
  {
    name: 'change date',
    source: 'ForceDateDialog.tsx',
    role: 'dialog',
    label: /date/i,
    overlay: byId('force-date-overlay'),
    outside: true,
    change: fills((panel) => panel.getByTestId('force-date-input'), '2026-03-27'),
    ready: (page) => duePage(page),
    // In the row's menu, or on a phone, which has none, in its details.
    menu: (page) => {
      const row = page.getByTestId('due-row').filter({ has: page.getByTestId('due-mark-paid') }).first()
      return onPhone(page) ? row.locator('button[data-row-title]') : row.getByTestId('due-more')
    },
    opener: (page) => (onPhone(page) ? page.getByTestId('due-details-change-date') : page.getByRole('menuitem', { name: 'Change date' })),
    starts: (panel) => panel.locator('input[type="date"]'),
  },
  {
    name: 'installment review',
    source: 'InstallmentReviewDialog.tsx',
    role: 'dialog',
    label: /Laptop, 12 months|review/i,
    overlay: byId('installment-review-overlay'),
    outside: true,
    change: (panel) => panel.getByTestId('installment-review-link').first().click(),
    ready: async (page) => {
      const api = await duePage(page, withInstallmentReview(household))
      await filterDue(page, 'installments')
      return api
    },
    loaded: (panel) => expect(panel.getByTestId('installment-review-submit')).toBeVisible(),
    opener: (page) => page.getByTestId('due-review').first(),
    starts: close,
  },
  {
    name: 'envelope history',
    source: 'BudgetEnvelopeDetail.tsx',
    role: 'dialog',
    label: 'Dining out',
    overlay: `.modal-backdrop:has(${byId('budget-detail')})`,
    outside: true,
    change: null,
    ready: async (page) => {
      const api = await openPage(page, '/allocations', 'Plans')
      await page.getByRole('button', { name: 'Budgets', exact: true }).click()
      await openBudget(page, 'Dining out')
      return api
    },
    opener: (page) => page.getByTestId('open-budget-history'),
    starts: close,
  },
  {
    name: 'share account',
    source: 'ShareDialog.tsx',
    role: 'dialog',
    label: 'Share BPI Payroll',
    overlay: byId('share-dialog'),
    outside: true,
    change: fills((panel) => panel.getByTestId('share-email'), 'lia@example.com'),
    ready: async (page) => {
      const api = await openPage(page, '/accounts', 'Accounts')
      await openFromList(page, 'BPI Payroll')
      return api
    },
    menu: actionsButton,
    loaded: (panel) => expect(panel.getByTestId('share-email')).toBeVisible(),
    opener: (page) => page.getByRole('menuitem', { name: 'Share account', exact: true }),
    starts: 'panel',
  },
  {
    name: 'transaction form',
    // The form and the outline that holds its place are in the same panel.
    source: 'EntryPanel.tsx',
    role: 'dialog',
    label: 'Add entry',
    overlay: titled('Add entry'),
    outside: false,
    change: fills((panel) => descriptionBox(panel), 'Pet'),
    ready: (page) => openPage(page, '/transactions', 'Activity'),
    loaded: async (panel) => {
      await expect(panel.getByTestId('recent-entry')).toHaveCount(3)
      await expect(panel.getByRole('button', { name: 'Household', exact: true })).toBeVisible()
    },
    opener: (page) => addButton(page),
    starts: (panel) => amountBox(panel),
    form: { text: (panel) => descriptionBox(panel), ...accountChoice },
  },
  {
    name: 'recurring entry form',
    source: 'RecurringEntryFormModal.tsx',
    role: 'dialog',
    label: 'Add recurring entry',
    overlay: titled('Add recurring entry'),
    outside: false,
    change: fills(firstText, 'Pet'),
    ready: (page) => openPage(page, '/allocations', 'Plans'),
    opener: (page) => page.getByRole('button', { name: 'Add recurring entry', exact: true }),
    starts: close,
    form: { text: firstText, ...accountChoice },
  },
  {
    name: 'account form',
    source: 'accountForm/AccountForm.tsx',
    role: 'dialog',
    label: 'Create account',
    overlay: titled('Create account'),
    outside: false,
    change: fills((panel) => panel.getByPlaceholder('Enter account name'), 'Pet'),
    ready: (page) => openPage(page, '/accounts', 'Accounts'),
    opener: (page) => page.getByRole('button', { name: 'Add account', exact: true }),
    starts: close,
    form: { text: (panel) => panel.getByPlaceholder('Enter account name'), ...selectChoice((panel) => panel.getByLabel('Account type'), 'savings') },
  },
  {
    name: 'allocation form',
    source: 'pages/Allocations.tsx',
    role: 'dialog',
    label: 'Create budget',
    overlay: titled('Create budget'),
    outside: false,
    change: fills(firstText, 'Pet'),
    ready: (page) => openPage(page, '/allocations?tab=budgets', 'Plans'),
    opener: (page) => page.getByRole('button', { name: 'Add budget', exact: true }),
    starts: close,
    form: { text: firstText, ...pressChoice((panel) => panel.getByRole('button', { name: 'Dining out', exact: true })) },
  },
  {
    name: 'tag form',
    source: 'pages/Settings.tsx',
    role: 'dialog',
    label: 'Add tag',
    overlay: titled('Add tag'),
    outside: true,
    change: fills(firstText, 'Pet'),
    ready: (page) => openPage(page, '/settings', 'Settings'),
    opener: (page) => page.getByRole('button', { name: 'Add tag', exact: true }),
    starts: firstText,
    form: { text: firstText, ...pressChoice((panel) => panel.getByRole('button', { name: 'Temporary', exact: true })) },
  },
  {
    name: 'category form',
    source: 'pages/Settings.tsx',
    role: 'dialog',
    label: 'Add category',
    overlay: titled('Add category'),
    outside: true,
    change: fills(firstText, 'Pet'),
    ready: (page) => openPage(page, '/settings', 'Settings'),
    opener: (page) => page.getByRole('button', { name: 'Add category', exact: true }),
    starts: firstText,
    form: { text: firstText, ...selectChoice((panel) => fieldsIn(panel), 'income') },
  },
  {
    name: 'wishlist item form',
    source: 'plans/WishlistTab.tsx',
    role: 'dialog',
    label: 'Add item',
    overlay: titled('Add item'),
    outside: true,
    change: fills(firstText, 'Pet'),
    ready: (page) => openPage(page, '/allocations?tab=wishlist', 'Plans'),
    opener: (page) => page.getByRole('button', { name: 'Add wishlist item', exact: true }),
    starts: close,
    form: { text: firstText, ...selectChoice((panel) => panel.getByLabel('Currency'), 'USD') },
  },
  {
    name: 'wishlist item',
    source: 'plans/WishlistDetails.tsx',
    role: 'dialog',
    label: 'Work laptop',
    overlay: byId('wishlist-details-overlay'),
    outside: true,
    change: null,
    ready: (page) => openPage(page, '/allocations?tab=wishlist', 'Plans'),
    opener: (page) => page.getByTestId('wishlist-name').getByRole('button', { name: 'Work laptop', exact: true }),
    starts: close,
  },
  {
    name: 'transaction actions',
    source: 'transactions/TransactionActionsModal.tsx',
    role: 'dialog',
    label: 'Grab to Makati',
    overlay: byId('transaction-details-overlay'),
    outside: true,
    change: chooseReceipt,
    ready: (page) => openPage(page, '/transactions', 'Activity'),
    opener: (page) => page.locator(`[data-transaction-id="${RIDE_ID}"]`).getByTestId('row-open').first(),
    starts: close,
  },
  {
    name: 'allocation actions',
    source: 'plans/GoalActions.tsx',
    role: 'dialog',
    label: 'Emergency fund',
    overlay: titled('Emergency fund'),
    outside: true,
    change: null,
    ready: (page) => openPage(page, '/allocations?tab=savings', 'Plans'),
    opener: (page) => goalRow(page, 'Emergency fund').getByTestId('goal-name').getByRole('button'),
    starts: close,
  },
  {
    name: 'usual spending',
    source: 'forecast/UsualWindow.tsx',
    role: 'dialog',
    label: 'Usual spending',
    overlay: titled('Usual spending'),
    outside: false,
    change: (panel) => panel.getByRole('slider', { name: 'Compared with usual' }).press('ArrowRight'),
    ready: async (page) => {
      const api = await mockHousehold(page, household)
      await addRoutes(page, [timelineRoute(forecastOf(household.timeline, 20_000, []), (t) => estimateOf([FULL()], [balanceWith(t, 'PHP', (i) => 200 * (i + 1))]))])
      await usualServer(page)
      await page.goto('/forecast')
      await expect(page.getByTestId('chart-balance')).toBeVisible({ timeout: READY_MS })
      await page.waitForLoadState('networkidle')
      return api
    },
    loaded: (panel) => expect(panel.getByTestId('usual-one-offs-more')).toBeVisible(),
    opener: adjustButton,
    starts: close,
  },
]

/** The review as the list has it leaves nothing to choose. */
export const withChoice = (d: DialogCase): DialogCase =>
  d.name !== 'installment review'
    ? d
    : {
        ...d,
        ready: async (page) => {
          const api = await d.ready(page)
          const [review] = installmentReviewRoutes()
          await addRoutes(page, [{ ...review, body: { ...(review.body as InstallmentReview), candidates: [{ occurrence_date: '2026-02-20', transactions: [{ id: 41, date: '2026-02-20', amount: 2500, is_posted: true, description: 'Laptop' }] }] } }])
          return api
        },
      }
export const panelOf = (page: Page, d: DialogCase): Locator => page.locator(d.overlay).getByRole(d.role, { name: d.label })

/** Opens the pop-up from its opener and waits until it has read what it shows. */
export async function openCase(page: Page, d: DialogCase): Promise<Locator> {
  if (d.menu) await d.menu(page).click()
  await d.opener(page).click()
  const panel = panelOf(page, d)
  await expect(panel).toBeVisible()
  const opacity = (): Promise<string> => panel.evaluate((el) => getComputedStyle(el.closest('.modal-backdrop') ?? el).opacity)
  // The entry form's outline has none once the form has taken its place, which may be between finding it and reading it.
  expect((await opacity()) || (await opacity()), 'it shows at once').toBe('1')
  await page.waitForLoadState('networkidle')
  return panel
}

/** Presses the dark area, off the pop-up: by its left edge, halfway down, or on a phone over the sheet, which is as wide as the screen. */
export async function pressOutside(page: Page): Promise<void> {
  await page.mouse.click(5, onPhone(page) ? 5 : Math.round((page.viewportSize()?.height ?? 0) / 2))
}
