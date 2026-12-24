import { expect } from '@playwright/test'
import type { Locator, Page } from '@playwright/test'
import type { CardCreditDetail, CardStatements, CloseDayReport, DescriptionSuggestion, FullBudgetEntry, StatementDatesReport } from '@tally-trace/shared'
import {
  REVIEW_PLAN_ID,
  household,
  householdCreateRoutes,
  householdDialogRoutes,
  householdSaveRoutes,
  householdWishlistRoutes,
  installmentReviewRoutes,
  mockHousehold,
  withInstallmentReview,
} from './fixtures/household'
import type { HouseholdData } from './fixtures/household'
import { apiRoute, mockApi, queryRoute } from './mockApi'
import type { ApiMock, ApiRoute } from './mockApi'
import { expandDue } from './transactions'

/** How long a page may take to first render. */
const READY_MS = 15_000

const CARD = household.accounts.find((a) => a.account_type === 'credit')
if (!CARD) throw new Error('the fixture has no credit card')
export const CARD_ID = CARD.id
/** The posted ride whose actions dialog asks before a delete, and which is neither shared nor repeated. */
const RIDE = household.transactions.find((t) => t.view !== 'limited' && t.description === 'Grab to Makati')
if (!RIDE) throw new Error('the fixture has no Grab to Makati')
export const RIDE_ID = RIDE.id

const closeDayReport: CloseDayReport = {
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

const datesReport: StatementDatesReport = {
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
  /** Goes to where `opener` can be pressed. */
  ready: (page: Page) => Promise<ApiMock>
  /** What opens it. */
  opener: (page: Page) => Locator
  /** What has focus once it is open, or `panel` for the pop-up itself. */
  starts: ((panel: Locator) => Locator) | 'panel'
  /** What has focus once it is closed, when that isn't the opener. */
  returns?: (page: Page) => Locator
}

const byId = (id: string): string => `[data-testid="${id}"]`
const close = (panel: Locator): Locator => panel.getByRole('button', { name: /^Close/ }).first()

const transactionsPage = async (page: Page, data?: HouseholdData): Promise<ApiMock> => {
  const api = await openPage(page, '/transactions', 'Transactions', data)
  await expandDue(page)
  return api
}

/** Every pop-up that uses the shared dialog, as in the ticket's table. */
export const DIALOGS: readonly DialogCase[] = [
  {
    name: 'question',
    source: 'ConfirmDialog.tsx',
    role: 'alertdialog',
    label: /^Delete/,
    overlay: byId('confirm-dialog-overlay'),
    outside: true,
    ready: async (page) => {
      const api = await openPage(page, '/transactions', 'Transactions')
      await page.locator(`article[data-transaction-id="${RIDE_ID}"]`).first().click()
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
    ready: async (page) => {
      const api = await openPage(page, '/accounts', 'Accounts')
      await page.getByRole('button', { name: new RegExp(CARD.name) }).first().click()
      await page.getByRole('button', { name: 'Edit account' }).click()
      await page.getByRole('button', { name: 'Show details' }).click()
      await page.locator('label:text-is("Statement closes (day of month)") + select').selectOption('24')
      return api
    },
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
    ready: (page) => openPage(page, `/accounts/${CARD_ID}`, CARD.name),
    opener: (page) => page.getByTestId('card-statement-dates-edit').first(),
    starts: 'panel',
  },
  {
    name: 'card payment',
    source: 'CardPayDialog.tsx',
    role: 'dialog',
    label: /^Pay/,
    overlay: byId('card-pay-overlay'),
    outside: true,
    ready: (page) => transactionsPage(page),
    opener: (page) => page.getByTestId('due-pay').first(),
    starts: close,
  },
  {
    name: 'payable detail',
    source: 'payables/PayableDetailDialog.tsx',
    role: 'dialog',
    label: /./,
    overlay: byId('payable-dialog-overlay'),
    outside: true,
    ready: (page) => openPage(page, '/', 'Dashboard'),
    opener: (page) => page.getByTestId('payable-open').first(),
    starts: close,
  },
  {
    name: 'spending breakdown',
    source: 'SpendingBreakdownDialog.tsx',
    role: 'dialog',
    label: /^Spending/,
    overlay: byId('spending-breakdown-dialog'),
    outside: true,
    ready: (page) => openPage(page, '/transactions', 'Transactions'),
    opener: (page) => page.getByRole('button', { name: 'Spending breakdown' }),
    starts: close,
  },
  {
    name: 'mark paid',
    source: 'MarkPaidDialog.tsx',
    role: 'dialog',
    label: /./,
    overlay: byId('mark-paid-overlay'),
    outside: true,
    ready: (page) => transactionsPage(page),
    opener: (page) => page.getByTestId('due-mark-paid').first(),
    starts: close,
  },
  {
    name: 'change date',
    source: 'ForceDateDialog.tsx',
    role: 'dialog',
    label: /date/i,
    overlay: byId('force-date-overlay'),
    outside: true,
    ready: (page) => transactionsPage(page),
    opener: (page) => page.getByTestId('row-change-date').first(),
    starts: (panel) => panel.locator('input[type="date"]'),
  },
  {
    name: 'installment review',
    source: 'InstallmentReviewDialog.tsx',
    role: 'dialog',
    label: /Laptop, 12 months|review/i,
    overlay: byId('installment-review-overlay'),
    outside: true,
    ready: async (page) => {
      const api = await transactionsPage(page, withInstallmentReview(household))
      await page.getByRole('tab', { name: /^Installments/ }).click()
      return api
    },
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
    ready: async (page) => {
      const api = await openPage(page, '/allocations', 'Allocations')
      await page.getByRole('button', { name: 'Budgets', exact: true }).click()
      await page.locator('article[data-allocation-id="66"]').click()
      return api
    },
    opener: (page) => page.getByTestId('open-budget-history'),
    starts: close,
    returns: (page) => page.locator('article[data-allocation-id="66"]'),
  },
  {
    name: 'share account',
    source: 'ShareDialog.tsx',
    role: 'dialog',
    label: 'Share BPI Payroll',
    overlay: byId('share-dialog'),
    outside: true,
    ready: async (page) => {
      const api = await openPage(page, '/accounts', 'Accounts')
      await page.getByRole('button', { name: /BPI Payroll/ }).first().click()
      return api
    },
    opener: (page) => page.getByRole('button', { name: 'Share account' }),
    starts: 'panel',
  },
]

export const panelOf = (page: Page, d: DialogCase): Locator => page.locator(d.overlay).getByRole(d.role, { name: d.label })

/** Opens the pop-up from its opener and waits until it has read what it shows. */
export async function openCase(page: Page, d: DialogCase): Promise<Locator> {
  await d.opener(page).click()
  const panel = panelOf(page, d)
  await expect(panel).toBeVisible()
  expect(await panel.evaluate((el) => getComputedStyle(el.closest('.modal-backdrop') ?? el).opacity), 'it shows at once').toBe('1')
  await page.waitForLoadState('networkidle')
  return panel
}

/** Presses the dark area, off the pop-up: by its left edge, halfway down. */
export async function pressOutside(page: Page): Promise<void> {
  await page.mouse.click(5, Math.round((page.viewportSize()?.height ?? 0) / 2))
}
