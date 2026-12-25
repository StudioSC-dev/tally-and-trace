// STU-679: selection is not an action. Every selectable control (segments, toggle chips, tabs, the pagers' current
// page and the Add account Active switch) carries the selection rule from docs/design-system.md (option B, STU-989): a
// quiet fill with a 1px edge and ink 600 text, never the primary button's fill. In a strip the fill is a pill that
// slides to the new choice. The API is faked in the
// browser with the shared household fixture; there is no backend.
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'
import { expect, test } from '@playwright/test'
import type { Locator, Page } from '@playwright/test'
import type { Account, AccountInput, BudgetEntryInput, TransactionInput } from '@tally-trace/shared'
import { accountTrigger, chooseAccount, openAccountList } from './support/accountSelect'
import { addButton } from './support/add'
import { contrast } from './support/contrast'
import { mockApi } from './support/mockApi'
import type { ApiMock } from './support/mockApi'
import { shot } from './support/shot'
import { expandDue, filterDue, onPhone } from './support/transactions'
import type { DueFilter } from './support/transactions'
import {
  acct,
  allAccountDetailRoutes,
  createAccountRoute,
  createdAccount,
  household,
  householdCreateRoutes,
  householdViewRoutes,
  mockHousehold,
  newAccountInput,
  withAccountHistory,
  withDollarTimeline,
  withDollars,
  withLongDueLists,
  withMainAccount,
} from './support/fixtures/household'
import type { HouseholdData } from './support/fixtures/household'
import { trackOf } from './support/switch'

const FRONTEND = fileURLToPath(new URL('..', import.meta.url))

/** docs/design-system.md, light: `surface` #FAFCF9, `ink` #16241C, `body` #2D3B33, `accent` #22483A. */
const LEAF = 'rgb(250, 252, 249)'
/** The fill of a choice on its own (`sunken` #D9E1D6), and of one in a sunken strip (`pill` #FAFCF9). */
const SUNKEN = 'rgb(217, 225, 214)'
const PILL = 'rgb(250, 252, 249)'
/** A switch keeps full corners (docs/design-system.md, 'Radius'); every other selected control but an account row has 12px. */
const SWITCH_RADIUS = '9999px'
const INK = 'rgb(22, 36, 28)'
const BODY = 'rgb(45, 59, 51)'
const ACCENT = 'rgb(34, 72, 58)'
const LINE_STRONG = 'rgb(116, 136, 112)'
const TRANSPARENT = 'rgba(0, 0, 0, 0)'
/** The 1px `line-strong` edge, as getComputedStyle reports it. */
const EDGE = 'rgb(116, 136, 112) 0px 0px 0px 1px inset'
/** The accent rule under a switch that is on, its track's look since before STU-989. */
const SPINE_RULE = /rgb\(34, 72, 58\) 0px -2px 0px 0px inset/
/** Dark: the primary's fill is the dark accent #93CDA9 and `ink` is #E5EEE7. */
const DARK_PRIMARY = 'rgb(147, 205, 169)'
const DARK_INK = 'rgb(229, 238, 231)'

type Name = string | RegExp
/**
 * How a group marks its choice: `aria-pressed`, a tab's `aria-selected`, a pager's `aria-current`, a switch, or a
 * listbox option's `aria-selected` (the account dropdown, STU-818).
 */
type Kind = 'pressed' | 'tab' | 'current' | 'switch' | 'option'

/** One inventoried group: where it lives, how to show it, the choice the tests make and what that choice does. */
interface Group {
  key: string
  route: string
  /** What the group is, for the inventory. */
  what: string
  kind: Kind
  /**
   * `toggle`: a multi-select group with no "all" option. A click adds or removes one option and leaves the others as
   * they were, so the one-selected rule does not apply (the ticket's Tags exception, used for every such picker).
   */
  multi?: 'toggle'
  /**
   * The group is colour swatches: each keeps its own fill and the chosen one is ringed in the ink token, so the
   * selection fill and edge do not apply to it.
   */
  swatch?: true
  /** A phone draws something else in its place. */
  wideOnly?: true
  /** The group is inside a dialog: screenshots are of the viewport. */
  dialog?: boolean
  /** Opens the route and shows the group, with `selected` chosen. */
  open: (page: Page) => Promise<ApiMock>
  /** The group's container. */
  group: (page: Page) => Locator
  /** Every selectable control in the group. */
  items?: (page: Page) => Locator
  selected: Name
  other: Name
  disabled?: Name
  /** Shows the group again after a pick folds it (a compact picker, the installment months). */
  reopen?: (page: Page) => Promise<void>
  /** The existing effect, as recorded in the inventory. */
  effect: string
  /** Checks the state before the pick. */
  before: (page: Page, seen: URL[]) => Promise<void>
  /** Checks the existing effect after the pick, before anything is saved. */
  after: (page: Page, seen: URL[]) => Promise<void>
  /**
   * Controls outside the group that the pick is expected to take off the page (descriptors as `compareUnrelated`
   * reports them), why, and a direct check that they are gone. Any other control that leaves the page fails the case.
   */
  gone?: { controls: string[]; /** Those that are there from 768px only, before the others. */ wide?: string[]; why: string; check: (page: Page) => Promise<void> }
  /** Saves the form and checks what reaches the API, after the unrelated selections are checked. */
  submit?: (page: Page, api: ApiMock) => Promise<void>
}

const roleOf = (kind: Kind): 'button' | 'tab' | 'switch' | 'option' =>
  kind === 'tab' ? 'tab' : kind === 'switch' ? 'switch' : kind === 'option' ? 'option' : 'button'
const itemsOf = (page: Page, g: Group): Locator => (g.items ? g.items(page) : g.group(page).getByRole(roleOf(g.kind)))
const optionOf = (page: Page, g: Group, name: Name): Locator =>
  g.kind === 'switch' ? g.group(page) : itemsOf(page, g).and(page.getByRole(roleOf(g.kind), { name, exact: typeof name === 'string' }))

/** Every `/api/v1` request URL the page makes, with its query. */
function recordRequests(page: Page): URL[] {
  const seen: URL[] = []
  page.on('request', (r) => {
    if (r.url().includes('/api/v1/')) seen.push(new URL(r.url()))
  })
  return seen
}
const lastCall = (seen: URL[], apiPath: string): URL | undefined => [...seen].reverse().find((u) => u.pathname === `/api/v1${apiPath}`)

async function settle(page: Page): Promise<void> {
  await page.waitForLoadState('networkidle')
  // A pointer left on a control would show its hover colour; park it in the corner.
  await page.mouse.move(0, 0)
  // Read colours at rest: a fill sampled mid-transition is neither the old nor the new one.
  await page.evaluate(() => Promise.allSettled(document.getAnimations().filter((a) => a instanceof CSSTransition).map((a) => a.finished)))
}

async function openPage(page: Page, route: string, heading: Name, data: HouseholdData = household, extra: Parameters<typeof mockApi>[1] = []): Promise<ApiMock> {
  const api = await mockHousehold(page, data)
  if (extra.length) await mockApi(page, extra)
  await page.goto(route)
  // The dev server compiles a route's chunk on its first visit; under a full parallel run that can pass 5s.
  await expect(page.getByRole('heading', { level: 1, name: heading })).toBeVisible({ timeout: 15_000 })
  await page.waitForLoadState('networkidle')
  return api
}

async function openFilters(page: Page, data: HouseholdData = household): Promise<ApiMock> {
  const api = await openPage(page, '/transactions', 'Activity', data)
  // STU-687: one Filters button opens the filter disclosure.
  await page.getByRole('button', { name: 'Filters', exact: true }).click()
  await expect(page.getByRole('group', { name: 'Entered by' })).toBeVisible()
  return api
}

const dialogOf = (page: Page): Locator => page.locator('.fixed.inset-0.overflow-y-auto').last()

async function openTransactionDialog(page: Page, data: HouseholdData = household): Promise<ApiMock> {
  const api = await openPage(page, '/transactions', 'Activity', data, householdCreateRoutes(data))
  await addButton(page).click()
  await expect(page.getByRole('heading', { name: 'Add transaction' })).toBeVisible()
  return api
}

/** Picks an account in the transaction dialog's account dropdown (STU-818). */
async function pickAccount(page: Page, name: string): Promise<void> {
  await chooseAccount(dialogOf(page), 'account_id', name)
  await expect(accountTrigger(dialogOf(page), 'account_id').locator('[data-account-option-name]')).toHaveText(name)
}

/** The household and three more accounts: more than eight options, so the account dropdown heads its list with Recent. */
const longHousehold: HouseholdData = {
  ...household,
  accounts: [
    ...household.accounts,
    acct({ id: 401, name: 'Peso savings', account_type: 'savings', balance: 5000, bank: 'unionbank' }),
    acct({ id: 402, name: 'Maya', account_type: 'e_wallet', balance: 300, bank: 'maya' }),
    acct({ id: 403, name: 'Café fund', account_type: 'savings', balance: 900 }),
  ],
}

/** The open list of an account dropdown, by the field's name, and its options outside the Recent group. */
const accountListOf = (page: Page, name: string): Locator => page.getByRole('listbox', { name, exact: true })
const accountOptionsOf = (page: Page, name: string): Locator =>
  accountListOf(page, name).locator('[data-account-group]:not([data-account-group="recent"]) [role="option"]')
/** The name an account dropdown's trigger shows. */
const accountShownOf = (page: Page, field: string): Locator => accountTrigger(dialogOf(page), field).locator('[data-account-option-name]')

/** The compact field's "Change" button, which opens its rows again. */
const changeOf = (page: Page, field: string): Locator => dialogOf(page).locator(`[data-field="${field}"] [data-picker-change]`)
/** The compact field's folded line: the chosen option's text. */
const lineOf = (page: Page, field: string): Locator => dialogOf(page).locator(`[data-field="${field}"] [data-picker-value]`)

async function openAllocations(page: Page): Promise<ApiMock> {
  return openPage(page, '/allocations', 'Plans', household, householdCreateRoutes(household))
}

async function openRecurringDialog(page: Page): Promise<ApiMock> {
  const api = await openAllocations(page)
  await page.getByRole('button', { name: 'Add recurring entry', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Add recurring entry' })).toBeVisible()
  return api
}

async function openBudgetDialog(page: Page): Promise<ApiMock> {
  const api = await openAllocations(page)
  await page.getByRole('button', { name: 'Budgets', exact: true }).click()
  await page.getByRole('button', { name: 'Add budget', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Create budget envelope' })).toBeVisible()
  return api
}

/** The household's two creates on Add account: the first saved inactive, the second active (the default). */
const createdAccounts: Account[] = [
  createdAccount(household, 90, { ...newAccountInput, tag_ids: [...newAccountInput.tag_ids], is_active: false }),
  createdAccount(household, 91, { ...newAccountInput, tag_ids: [...newAccountInput.tag_ids], is_active: true }),
]

async function openAccountDialog(page: Page, created: Account[] = createdAccounts): Promise<ApiMock> {
  const api = await openPage(page, '/accounts', 'Accounts', household, [createAccountRoute(created)])
  await page.getByRole('button', { name: 'Add account', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Create account' })).toBeVisible()
  return api
}

const accountTypeOf = (page: Page): Locator => dialogOf(page).locator('select').filter({ has: page.locator('option[value="e_wallet"]') })
const accountCurrencyOf = (page: Page): Locator => dialogOf(page).locator('select').filter({ has: page.locator('option[value="USD"]') })
const tagOf = (page: Page, name: string): Locator => dialogOf(page).getByRole('group', { name: 'Tags' }).getByRole('button', { name, exact: true })

/** Moves every Add account field off its default, from the fixture's `newAccountInput`. */
async function seedAccount(page: Page): Promise<void> {
  const d = dialogOf(page)
  await d.getByPlaceholder('Enter account name').fill(newAccountInput.name)
  await accountTypeOf(page).selectOption(newAccountInput.account_type)
  await d.getByRole('checkbox', { name: 'Spending wallet' }).check()
  await accountCurrencyOf(page).selectOption(newAccountInput.currency)
  await d.getByPlaceholder('0.00').fill(String(newAccountInput.balance))
  await tagOf(page, 'Japan trip').click()
  await d.getByPlaceholder('Add a description for this account').fill(newAccountInput.description)
}

/** Every seeded Add account value, read back from its control. */
async function expectAccountSeeded(page: Page): Promise<void> {
  await expect(dialogOf(page).getByPlaceholder('Enter account name')).toHaveValue(newAccountInput.name)
  await expect(accountTypeOf(page)).toHaveValue(newAccountInput.account_type)
  await expect(dialogOf(page).getByRole('checkbox', { name: 'Spending wallet' })).toBeChecked()
  await expect(accountCurrencyOf(page)).toHaveValue(newAccountInput.currency)
  await expect(dialogOf(page).getByPlaceholder('0.00')).toHaveValue(String(newAccountInput.balance))
  await expect(tagOf(page, 'Japan trip')).toHaveAttribute('aria-pressed', 'true')
  await expect(tagOf(page, 'Household')).toHaveAttribute('aria-pressed', 'false')
  await expect(dialogOf(page).getByPlaceholder('Add a description for this account')).toHaveValue(newAccountInput.description)
}

/** Fills the rest of Add transaction and saves it. */
async function saveTransaction(page: Page, api: ApiMock): Promise<TransactionInput> {
  await dialogOf(page).getByPlaceholder('Add notes about this transaction').fill('Selection check')
  await pickAccount(page, 'BPI Payroll')
  await dialogOf(page).locator('input[type="number"][placeholder="0.00"]').first().fill('120')
  await dialogOf(page).getByRole('button', { name: 'Add transaction', exact: true }).click()
  await expect.poll(() => api.bodies('POST', '/transactions/').length).toBe(1)
  return api.bodies('POST', '/transactions/')[0] as TransactionInput
}

/** Fills the rest of Add recurring entry and saves it. */
async function saveRecurringEntry(page: Page, api: ApiMock): Promise<BudgetEntryInput> {
  await dialogOf(page).locator('input[type="text"]').first().fill('Water delivery')
  await chooseAccount(dialogOf(page), 'account_id', 'BPI Payroll')
  await dialogOf(page).locator('input[type="number"]').first().fill('350')
  await dialogOf(page).getByRole('button', { name: 'Save recurring entry', exact: true }).click()
  await expect.poll(() => api.bodies('POST', '/budget-entries/').length).toBe(1)
  return api.bodies('POST', '/budget-entries/')[0] as BudgetEntryInput
}

/** Fills the rest of the allocation dialog and saves it; returns the `configuration` sent. */
async function saveAllocation(page: Page, api: ApiMock, name: string): Promise<unknown> {
  await dialogOf(page).locator('input[type="text"]').first().fill(name)
  // A combined-total tracker has no single Account select (STU-778).
  // STU-820: the Account field is the account dropdown; 11 is BPI Payroll.
  if (await accountTrigger(dialogOf(page), 'account_id').count()) await chooseAccount(dialogOf(page), 'account_id', 'BPI Payroll')
  // The empty amounts: a budget's spending limit, a savings tracker's target.
  for (const amount of await dialogOf(page).locator('input[type="number"]').all()) {
    if ((await amount.inputValue()) === '') await amount.fill('3000')
  }
  await dialogOf(page).locator('button[type="submit"]').click()
  await expect.poll(() => api.bodies('POST', '/allocations/').length).toBe(1)
  return (api.bodies('POST', '/allocations/')[0] as { configuration?: unknown }).configuration
}

const visibleText = (page: Page, text: string): Locator => page.getByText(text, { exact: true }).first()
const visiblePager = (page: Page): Locator => page.getByTestId('due-pager').filter({ visible: true })
const duePanel = (page: Page, slug: string): Locator => page.getByTestId(`due-panel-${slug}`)

/** A Due card tab's pager, in the variant where every tab holds more than one page of three. */
const duePager = (slug: DueFilter, tab: string, range: string, firstOnPage2: string): Group => ({
  key: `due-${slug}-pager`,
  route: '/allocations',
  what: `Due card ${tab} pager's current page (Pager.tsx, aria-current)`,
  kind: 'current',
  open: async (page) => {
    const api = await openPage(page, '/allocations?tab=recurring', 'Plans', withLongDueLists(household))
    await expandDue(page)
    await filterDue(page, slug)
    await expect(visiblePager(page)).toBeVisible()
    return api
  },
  group: visiblePager,
  items: (page) => visiblePager(page).getByRole('button', { name: /^\d+$/ }),
  selected: '1',
  other: '2',
  effect: `Page 2 lists ${range}, starting with ${firstOnPage2}`,
  before: async (page) => {
    await expect(duePanel(page, slug).getByText(firstOnPage2, { exact: true })).toHaveCount(0)
  },
  after: async (page) => {
    await expect(duePanel(page, slug).getByText(firstOnPage2, { exact: true })).toBeVisible()
    await expect(visiblePager(page)).toContainText(range)
  },
})

/**
 * The conversion inventory: every converted group, one entry per place it is used, with its existing effect. The
 * Transactions Accounts filter and a savings tracker's Accounts to aggregate are no longer chips (STU-820): they are the
 * account filter, whose rows are native checkboxes, covered by account-filter.spec.ts.
 */
const INVENTORY: Group[] = [
  {
    key: 'transactions-list-view',
    route: '/transactions',
    what: 'List view: To date / Scheduled (SegmentedControl)',
    kind: 'pressed',
    open: (page) => openPage(page, '/transactions', 'Activity'),
    group: (page) => page.getByRole('group', { name: 'List view' }),
    selected: 'To date',
    other: 'Scheduled',
    effect: 'Scheduled sets ?view=scheduled and shows the scheduled view with the coming occurrences (Palengke run, 14 March)',
    before: async (page) => {
      await expect(page.getByTestId('scheduled-view')).toHaveCount(0)
      await expect(visibleText(page, 'Puregold weekly groceries')).toBeVisible()
    },
    after: async (page) => {
      await expect(page).toHaveURL(/view=scheduled/)
      await expect(page.getByTestId('scheduled-view')).toBeVisible()
      await expect(page.getByTestId('scheduled-view').getByText('Palengke run').first()).toBeVisible()
    },
    gone: {
      controls: ['Period › Month', 'Period › Year', 'Transactions pages › 1'],
      why: 'Scheduled replaces the month list, and the period switch and list pager go with it',
      check: async (page) => {
        await expect(page.getByRole('navigation', { name: 'Transactions pages' })).toHaveCount(0)
      },
    },
  },
  {
    key: 'transactions-entered-by',
    route: '/transactions',
    what: 'Filters: Entered by, Everyone / Only mine (SegmentedControl)',
    kind: 'pressed',
    open: (page) => openFilters(page),
    group: (page) => page.getByRole('group', { name: 'Entered by' }),
    selected: 'Everyone',
    other: 'Only mine',
    effect: "Only mine asks the list for entered_by=me: Jun's joint-account rows leave, Mara's stay",
    before: async (page) => {
      await expect(visibleText(page, 'Palengke, Marikina market')).toBeVisible()
    },
    after: async (page, seen) => {
      await expect.poll(() => lastCall(seen, '/transactions/')?.searchParams.get('entered_by')).toBe('me')
      await expect(page.getByText('Palengke, Marikina market', { exact: true })).toHaveCount(0)
      await expect(visibleText(page, 'Puregold weekly groceries')).toBeVisible()
    },
  },
  {
    key: 'transactions-types',
    route: '/transactions',
    what: 'Filters: Transaction types, All types / Income / Expense / Transfer (Segment toggles)',
    kind: 'pressed',
    open: (page) => openFilters(page),
    group: (page) => page.getByRole('group', { name: 'Transaction types' }),
    selected: 'All types',
    other: 'Income',
    disabled: 'All types',
    effect: 'Income asks for transaction_types=credit: only income rows stay; All types is disabled while chosen',
    before: async (page) => {
      await expect(visibleText(page, 'Puregold weekly groceries')).toBeVisible()
    },
    after: async (page, seen) => {
      await expect.poll(() => lastCall(seen, '/transactions/')?.searchParams.getAll('transaction_types')).toEqual(['credit'])
      await expect(visibleText(page, 'Logo design, Kapé Co.')).toBeVisible()
      await expect(page.getByText('Puregold weekly groceries', { exact: true })).toHaveCount(0)
    },
  },
  {
    key: 'transactions-categories',
    route: '/transactions',
    what: 'Filters: Categories, All categories / No category / each category (CategoryPicker chips, Segment)',
    kind: 'pressed',
    open: (page) => openFilters(page),
    group: (page) => page.locator('[data-field="filter_categories"]'),
    items: (page) => page.locator('[data-field="filter_categories"] [aria-pressed]'),
    selected: 'All categories',
    other: 'Groceries',
    disabled: 'All categories',
    effect: "Groceries asks for category_names=Groceries: the grocery rows stay (Mara's and Jun's), the rest leave; All categories is disabled while chosen",
    before: async (page) => {
      await expect(visibleText(page, 'Grab to Makati')).toBeVisible()
    },
    after: async (page, seen) => {
      await expect.poll(() => lastCall(seen, '/transactions/')?.searchParams.getAll('category_names')).toEqual(['Groceries'])
      await expect(visibleText(page, 'Puregold weekly groceries')).toBeVisible()
      await expect(visibleText(page, 'Palengke, Marikina market')).toBeVisible()
      await expect(page.getByText('Grab to Makati', { exact: true })).toHaveCount(0)
    },
  },
  {
    key: 'transactions-list-pager',
    route: '/transactions',
    what: "Month list pager's current page (aria-current, selection class)",
    kind: 'current',
    open: async (page) => {
      const api = await openFilters(page)
      // From 1 February the list holds 28 rows: two pages of 25.
      await page.locator('input[type="date"]').first().fill('2026-02-01')
      await expect(page.getByTestId('transactions-pager').getByRole('button', { name: '2', exact: true })).toBeVisible()
      return api
    },
    group: (page) => page.getByTestId('transactions-pager'),
    items: (page) => page.getByTestId('transactions-pager').getByRole('button', { name: /^\d+$/ }),
    selected: '1',
    other: '2',
    effect: 'Page 2 asks for offset=25 and lists the three oldest rows',
    before: async (page) => {
      await expect(visibleText(page, 'Puregold weekly groceries')).toBeVisible()
    },
    after: async (page, seen) => {
      await expect.poll(() => lastCall(seen, '/transactions/')?.searchParams.get('offset')).toBe('25')
      await expect(visibleText(page, 'Jollibee family bucket')).toBeVisible()
      await expect(page.getByText('Puregold weekly groceries', { exact: true })).toHaveCount(0)
    },
  },
  {
    key: 'due-tabs',
    route: '/allocations',
    what: 'Due card tabs (Tabs, role=tab)',
    kind: 'tab',
    // A phone has a picker instead (STU-993).
    wideOnly: true,
    open: async (page) => {
      const api = await openPage(page, '/allocations?tab=recurring', 'Plans')
      await expandDue(page)
      return api
    },
    group: (page) => page.getByRole('tablist').filter({ has: page.getByTestId('due-tab-due') }),
    selected: /^Due and overdue/,
    other: /^Upcoming/,
    effect: 'Upcoming shows the Upcoming panel (the 16 non-subscription occurrences) and hides Due and overdue',
    before: async (page) => {
      await expect(page.getByTestId('due-panel-upcoming')).toBeHidden()
    },
    after: async (page) => {
      await expect(page.getByTestId('due-panel-upcoming')).toBeVisible()
      await expect(page.getByTestId('due-panel-due')).toBeHidden()
      await expect(page.getByTestId('due-upcoming-count')).toHaveText('16')
    },
  },
  duePager('due', 'Due and overdue', '4–5 of 5', 'Emergency fund top-up'),
  duePager('not-posted', 'Not posted yet', '4–4 of 4', 'Shopee order, pending'),
  {
    key: 'due-pager',
    route: '/allocations',
    what: "Due card Upcoming pager's current page (Pager.tsx, aria-current)",
    kind: 'current',
    open: async (page) => {
      const api = await openPage(page, '/allocations?tab=recurring', 'Plans')
      await expandDue(page)
      await filterDue(page, 'upcoming')
      await expect(visiblePager(page)).toBeVisible()
      return api
    },
    group: visiblePager,
    items: (page) => visiblePager(page).getByRole('button', { name: /^\d+$/ }),
    selected: '1',
    other: '2',
    effect: 'Page 2 lists the 4th to 6th upcoming occurrences (Globe Postpaid, 18 March, first)',
    before: async (page) => {
      await expect(page.getByTestId('due-panel-upcoming').getByText('Globe Postpaid')).toHaveCount(0)
    },
    after: async (page) => {
      await expect(page.getByTestId('due-panel-upcoming').getByText('Globe Postpaid').first()).toBeVisible()
      await expect(visiblePager(page)).toContainText('4–6 of 16')
    },
  },
  duePager('subscriptions', 'Subscriptions', '4–4 of 4', 'Netflix Standard'),
  duePager('installments', 'Installments', '4–4 of 4', 'Sofa, 12 months'),
  {
    key: 'transaction-dialog-type',
    route: '/transactions (Add transaction)',
    what: 'Add transaction: Transaction type, Income / Expense / Transfer (SegmentedControl)',
    kind: 'pressed',
    dialog: true,
    open: openTransactionDialog,
    group: (page) => dialogOf(page).getByRole('group', { name: 'Transaction type' }),
    selected: 'Expense',
    other: 'Transfer',
    effect: 'Transfer adds the Destination account field',
    before: async (page) => {
      await expect(dialogOf(page).locator('#transaction-destination-label')).toHaveCount(0)
    },
    after: async (page) => {
      await expect(dialogOf(page).locator('#transaction-destination-label')).toHaveText('Destination account')
    },
  },
  {
    key: 'transaction-dialog-account',
    route: '/transactions (Add transaction)',
    what: 'Add transaction: Account rows (AccountSelect options, selectionClass)',
    kind: 'option',
    dialog: true,
    open: async (page) => {
      const api = await openTransactionDialog(page)
      await pickAccount(page, 'BPI Payroll')
      await openAccountList(dialogOf(page), 'account_id')
      return api
    },
    group: (page) => accountListOf(page, 'Account'),
    items: (page) => accountOptionsOf(page, 'Account'),
    selected: /^BPI Payroll,/,
    other: /^HSBC Red Mastercard,/,
    reopen: async (page) => {
      await openAccountList(dialogOf(page), 'account_id')
    },
    effect: 'An expense on the HSBC card offers the Installment section; on BPI Payroll it does not',
    before: async (page) => {
      await expect(page.getByTestId('installment-section')).toHaveCount(0)
    },
    after: async (page) => {
      await expect(page.getByTestId('installment-section')).toBeVisible()
    },
  },
  {
    key: 'transaction-dialog-account-recent',
    route: '/transactions (Add transaction, more than eight accounts)',
    what: 'Add transaction: Account rows with the Recent group listed (AccountSelect options, selectionClass)',
    kind: 'option',
    dialog: true,
    open: async (page) => {
      const api = await openTransactionDialog(page, longHousehold)
      await pickAccount(page, 'BPI Payroll')
      const list = await openAccountList(dialogOf(page), 'account_id')
      await expect(list.locator('[data-account-group="recent"] [data-account-id="11"]')).toHaveCount(1)
      return api
    },
    group: (page) => accountListOf(page, 'Account'),
    // Every option, the Recent group's included.
    items: (page) => accountListOf(page, 'Account').getByRole('option'),
    selected: /^BPI Payroll, [^,]+, PHP$/,
    other: /^HSBC Red Mastercard, [^,]+, PHP$/,
    reopen: async (page) => {
      await openAccountList(dialogOf(page), 'account_id')
    },
    effect: 'An expense on the HSBC card offers the Installment section; on BPI Payroll it does not',
    before: async (page) => {
      await expect(page.getByTestId('installment-section')).toHaveCount(0)
    },
    after: async (page) => {
      await expect(page.getByTestId('installment-section')).toBeVisible()
    },
  },
  {
    key: 'transaction-dialog-destination',
    route: '/transactions (Add transaction, Transfer)',
    what: 'Add transaction: Destination account rows (AccountSelect options, selectionClass)',
    kind: 'option',
    dialog: true,
    open: async (page) => {
      const api = await openTransactionDialog(page)
      await dialogOf(page).getByRole('group', { name: 'Transaction type' }).getByRole('button', { name: 'Transfer' }).click()
      await pickAccount(page, 'BPI Payroll')
      await chooseAccount(dialogOf(page), 'transfer_to_account_id', 'Metrobank Savings')
      await openAccountList(dialogOf(page), 'transfer_to_account_id')
      return api
    },
    group: (page) => accountListOf(page, 'Destination account'),
    items: (page) => accountOptionsOf(page, 'Destination account'),
    selected: /^Metrobank Savings,/,
    other: /^GCash,/,
    reopen: async (page) => {
      await openAccountList(dialogOf(page), 'transfer_to_account_id')
    },
    effect: 'GCash becomes the destination: the field reads GCash; the source, BPI Payroll, is never offered',
    before: async (page) => {
      await expect(accountShownOf(page, 'transfer_to_account_id')).toHaveText('Metrobank Savings')
      await expect(accountListOf(page, 'Destination account').locator('[data-account-id="11"]')).toHaveCount(0)
    },
    after: async (page) => {
      await expect(accountShownOf(page, 'transfer_to_account_id')).toHaveText('GCash')
      await expect(accountListOf(page, 'Destination account').locator('[data-account-id="11"]')).toHaveCount(0)
    },
  },
  {
    key: 'transaction-dialog-category',
    route: '/transactions (Add transaction)',
    what: 'Add transaction: Category rows, Uncategorized / each category (CategoryPicker compact rows, Segment)',
    kind: 'pressed',
    dialog: true,
    open: async (page) => {
      const api = await openTransactionDialog(page)
      await changeOf(page, 'category_id').click()
      return api
    },
    group: (page) => dialogOf(page).getByRole('group', { name: 'Category', exact: true }),
    items: (page) => dialogOf(page).locator('[data-field="category_id"] [data-picker-option]'),
    selected: 'Uncategorized',
    other: 'Groceries',
    reopen: async (page) => {
      await changeOf(page, 'category_id').click()
    },
    effect: 'Groceries becomes the category: the field reads Groceries; an expense offers expense categories only (no Salary)',
    before: async (page) => {
      await expect(lineOf(page, 'category_id')).toHaveText('Uncategorized')
      await expect(dialogOf(page).locator('[data-field="category_id"] [data-picker-option]').filter({ hasText: 'Salary' })).toHaveCount(0)
    },
    after: async (page) => {
      await expect(lineOf(page, 'category_id')).toHaveText('Groceries')
    },
    submit: async (page, api) => {
      expect((await saveTransaction(page, api)).category_id).toBe(22)
    },
  },
  {
    key: 'transaction-dialog-installment-months',
    route: '/transactions (Add transaction)',
    what: 'Add transaction: Installment months (Segment)',
    kind: 'pressed',
    dialog: true,
    open: async (page) => {
      const api = await openTransactionDialog(page)
      await pickAccount(page, 'HSBC Red Mastercard')
      await page.getByTestId('installment-toggle').check()
      await page.getByTestId('installment-months-6').click()
      await page.getByTestId('installment-change').click()
      return api
    },
    group: (page) => page.getByRole('group', { name: 'Months' }),
    selected: '6',
    other: '12',
    reopen: async (page) => {
      await page.getByTestId('installment-change').click()
    },
    effect: 'The months pick sets the plan: the months field reads 12',
    before: async (page) => {
      await expect(page.locator('#installment-months')).toHaveValue('6')
    },
    after: async (page) => {
      await expect(page.locator('#installment-months')).toHaveValue('12')
    },
  },
  {
    key: 'transaction-dialog-repeat-ends',
    route: '/transactions (Add transaction, Repeat)',
    what: 'Add transaction: Repeat, Ends, Keep running / On date / After runs (RecurringScheduleFields, SegmentedControl)',
    kind: 'pressed',
    dialog: true,
    open: async (page) => {
      const api = await openTransactionDialog(page)
      await page.getByTestId('repeat-toggle').check()
      await expect(page.getByTestId('repeat-fields')).toBeVisible()
      return api
    },
    group: (page) => page.getByTestId('repeat-fields').getByRole('group', { name: 'Ends' }),
    selected: 'Keep running',
    other: 'After runs',
    effect: 'After runs adds the number-of-runs field to the Repeat schedule, filled with 6',
    before: async (page) => {
      await expect(page.getByTestId('repeat-fields').locator('input[type="number"]')).toHaveCount(0)
    },
    after: async (page) => {
      await expect(page.getByTestId('repeat-fields').locator('input[type="number"]')).toHaveValue('6')
    },
  },
  {
    key: 'transaction-dialog-tags',
    route: '/transactions (Add transaction)',
    what: 'Add transaction: Tags (TagPicker, Segment toggles, multi-select)',
    kind: 'pressed',
    multi: 'toggle',
    dialog: true,
    open: async (page) => {
      const api = await openTransactionDialog(page)
      await tagOf(page, 'Household').click()
      return api
    },
    group: (page) => dialogOf(page).getByRole('group', { name: 'Tags' }),
    selected: 'Household',
    other: 'Japan trip',
    effect: 'Japan trip joins Household: the transaction is created with tag_ids [41, 42]',
    before: async (page) => {
      await expect(tagOf(page, 'Household')).toHaveAttribute('aria-pressed', 'true')
    },
    after: async (page) => {
      await expect(tagOf(page, 'Household')).toHaveAttribute('aria-pressed', 'true')
      await expect(tagOf(page, 'Japan trip')).toHaveAttribute('aria-pressed', 'true')
    },
    submit: async (page, api) => {
      expect([...((await saveTransaction(page, api)).tag_ids ?? [])].sort()).toEqual([41, 42])
    },
  },
  {
    key: 'dashboard-period',
    route: '/',
    what: 'Dashboard: Period for actual totals, week / month / year (SegmentedControl)',
    kind: 'pressed',
    open: (page) => openPage(page, '/', 'Home'),
    group: (page) => page.getByRole('group', { name: 'Period for actual totals' }),
    selected: 'month',
    other: 'week',
    // STU-688: the period's totals sit under the leading figure, headed by the period.
    effect: 'Week relabels the leading panel\'s totals "Week to date" and asks the period summary for the last seven days, from 6 March',
    before: async (page) => {
      await expect(page.getByTestId('leading-figure').getByRole('heading', { name: 'Month to date' })).toBeVisible()
    },
    after: async (page, seen) => {
      await expect(page.getByTestId('leading-figure').getByRole('heading', { name: 'Week to date' })).toBeVisible()
      await expect.poll(() => lastCall(seen, '/transactions/summary/period')?.searchParams.get('start_date')?.slice(0, 10)).toBe('2026-03-06')
    },
  },
  {
    key: 'dashboard-currency',
    route: '/',
    what: 'Dashboard: Currency (CurrencyControl, SegmentedControl)',
    kind: 'pressed',
    open: (page) => openPage(page, '/', 'Home', withDollars(household)),
    group: (page) => page.getByRole('group', { name: 'Currency' }),
    selected: 'PHP',
    other: 'USD',
    effect: "USD reads the snapshot's dollar row: its $1,250.00 balance shows",
    before: async (page) => {
      await expect(page.getByText('$1,250.00')).toHaveCount(0)
    },
    after: async (page) => {
      await expect(page.getByText('$1,250.00').first()).toBeVisible()
    },
  },
  {
    key: 'breakdown-currency',
    route: '/transactions (Spending breakdown)',
    what: 'Spending breakdown: Currency (CurrencyControl, SegmentedControl)',
    kind: 'pressed',
    dialog: true,
    open: async (page) => {
      const api = await openPage(page, '/transactions', 'Activity', withDollars(household))
      await page.getByRole('button', { name: /Spending breakdown/ }).click()
      await expect(page.getByRole('dialog').getByRole('group', { name: 'Currency' })).toBeVisible()
      return api
    },
    group: (page) => page.getByRole('dialog').getByRole('group', { name: 'Currency' }),
    selected: 'PHP',
    other: 'USD',
    effect: "USD reads the summary's dollar row: Dining out, $86.40, is the only category",
    before: async (page) => {
      await expect(page.getByRole('dialog').getByText('$86.40')).toHaveCount(0)
    },
    after: async (page) => {
      await expect(page.getByRole('dialog').getByText('$86.40').filter({ visible: true }).first()).toBeVisible()
      await expect(page.getByRole('dialog')).toContainText('Posted spending in USD only.')
    },
  },
  {
    key: 'allocations-tabs',
    route: '/allocations',
    what: 'Allocations tab bar: Recurring / Budgets / Savings / Wishlist (Segment, layout unchanged)',
    kind: 'pressed',
    open: openAllocations,
    group: (page) => page.getByRole('button', { name: 'Recurring', exact: true }).locator('..'),
    selected: 'Recurring',
    other: 'Budgets',
    effect: 'Budgets lists the budget envelopes (Groceries, Dining out, Transport) and the add button becomes Add budget',
    before: async (page) => {
      await expect(page.getByRole('button', { name: 'Add recurring entry', exact: true })).toBeVisible()
    },
    after: async (page) => {
      await expect(page.getByRole('button', { name: 'Add budget', exact: true })).toBeVisible()
      await expect(page.getByText('Transport', { exact: true }).first()).toBeVisible()
    },
    gone: {
      // STU-993: the due list's filters are a strip of tabs, and one picker on a phone.
      wide: ['Due list › Due and overdue2', 'Due list › Not posted yet0', 'Due list › Upcoming16', 'Due list › Subscriptions2', 'Due list › Installments0'],
      controls: [
        'Sort order for Subscriptions › Ascending',
        'Sort order for Subscriptions › Descending',
        'Status of Subscriptions › All',
        'Status of Subscriptions › Active',
        'Status of Subscriptions › Paused',
        'Sort order for Cash expenses › Ascending',
        'Sort order for Cash expenses › Descending',
        'Status of Cash expenses › All',
        'Status of Cash expenses › Active',
        'Status of Cash expenses › Paused',
        'Cash expenses pages › 1',
        'Sort order for Income & transfers › Ascending',
        'Sort order for Income & transfers › Descending',
        'Status of Income & transfers › All',
        'Status of Income & transfers › Active',
        'Status of Income & transfers › Paused',
      ],
      why: "Budgets replaces the Recurring list, and each section's sort, status and page controls go with it (STU-799)",
      check: async (page) => {
        await expect(page.getByTestId('cash-sort')).toHaveCount(0)
        await expect(page.getByTestId('cash-pager')).toHaveCount(0)
      },
    },
  },
  {
    key: 'allocations-cadence',
    route: '/allocations (Budgets, Add budget)',
    what: 'Create budget envelope: Budget cadence (Segment)',
    kind: 'pressed',
    dialog: true,
    open: openBudgetDialog,
    group: (page) => page.getByRole('group', { name: 'Budget cadence' }),
    selected: 'Monthly',
    other: 'Weekly',
    effect: 'Weekly resets the period end to a week after the start: 1 March to 8 March',
    before: async (page) => {
      await expect(dialogOf(page).locator('input[type="date"]').nth(1)).toHaveValue('2026-04-01')
    },
    after: async (page) => {
      await expect(dialogOf(page).locator('input[type="date"]').first()).toHaveValue('2026-03-01')
      await expect(dialogOf(page).locator('input[type="date"]').nth(1)).toHaveValue('2026-03-08')
    },
  },
  {
    key: 'allocations-tracked-categories',
    route: '/allocations (Budgets, Add budget)',
    what: 'Create budget envelope: Tracked Categories (CategoryPicker chips, Segment, multi-select)',
    kind: 'pressed',
    multi: 'toggle',
    dialog: true,
    open: async (page) => {
      const api = await openBudgetDialog(page)
      await dialogOf(page).locator('[data-field="category_ids"]').getByRole('button', { name: 'Groceries', exact: true }).click()
      return api
    },
    group: (page) => dialogOf(page).locator('[data-field="category_ids"]'),
    items: (page) => dialogOf(page).locator('[data-field="category_ids"] [aria-pressed]'),
    selected: 'Groceries',
    other: 'Dining out',
    effect: 'Dining out joins Groceries: the envelope is created tracking category_ids [22, 23] over every account',
    before: async (page) => {
      await expect(dialogOf(page).locator('[data-field="category_ids"]').getByRole('button', { name: 'Groceries', exact: true })).toHaveAttribute('aria-pressed', 'true')
    },
    after: async (page) => {
      await expect(dialogOf(page).locator('[data-field="category_ids"]').getByRole('button', { name: 'Dining out', exact: true })).toHaveAttribute('aria-pressed', 'true')
    },
    submit: async (page, api) => {
      expect(await saveAllocation(page, api, 'Snacks')).toEqual({ category_ids: [22, 23], account_ids: [] })
    },
  },
  {
    key: 'recurring-entry-type',
    route: '/allocations (Add recurring entry)',
    what: 'Add recurring entry: Entry type, Expense / Income (SegmentedControl)',
    kind: 'pressed',
    dialog: true,
    open: openRecurringDialog,
    group: (page) => page.getByRole('group', { name: 'Entry type' }),
    selected: 'Expense',
    other: 'Income',
    effect: 'Income hides the "Transfer to" field (only an expense can be a recurring transfer)',
    before: async (page) => {
      await expect(dialogOf(page).getByText('Transfer to (optional)')).toBeVisible()
    },
    after: async (page) => {
      await expect(dialogOf(page).getByText('Transfer to (optional)')).toHaveCount(0)
    },
  },
  {
    key: 'recurring-entry-ends',
    route: '/allocations (Add recurring entry)',
    what: 'Add recurring entry: Ends, Keep running / On date / After runs (RecurringScheduleFields, SegmentedControl)',
    kind: 'pressed',
    dialog: true,
    open: openRecurringDialog,
    group: (page) => page.getByRole('group', { name: 'Ends' }),
    selected: 'Keep running',
    other: 'After runs',
    effect: 'After runs adds the number-of-runs field, filled with 6',
    before: async (page) => {
      await expect(dialogOf(page).getByText('End after')).toHaveCount(0)
    },
    after: async (page) => {
      await expect(dialogOf(page).locator('input[type="number"][value="6"]')).toHaveCount(1)
    },
  },
  {
    key: 'recurring-entry-tags',
    route: '/allocations (Add recurring entry)',
    what: 'Add recurring entry: Tags (TagPicker, Segment toggles, multi-select)',
    kind: 'pressed',
    multi: 'toggle',
    dialog: true,
    open: async (page) => {
      const api = await openRecurringDialog(page)
      await tagOf(page, 'Household').click()
      return api
    },
    group: (page) => dialogOf(page).getByRole('group', { name: 'Tags' }),
    selected: 'Household',
    other: 'Japan trip',
    effect: 'Japan trip joins Household: the entry is created with tag_ids [41, 42]',
    before: async (page) => {
      await expect(tagOf(page, 'Household')).toHaveAttribute('aria-pressed', 'true')
    },
    after: async (page) => {
      await expect(tagOf(page, 'Household')).toHaveAttribute('aria-pressed', 'true')
      await expect(tagOf(page, 'Japan trip')).toHaveAttribute('aria-pressed', 'true')
    },
    submit: async (page, api) => {
      expect([...((await saveRecurringEntry(page, api)).tag_ids ?? [])].sort()).toEqual([41, 42])
    },
  },
  {
    key: 'account-tags',
    route: '/accounts (Add account)',
    what: 'Add account: Tags (TagPicker, Segment toggles, multi-select)',
    kind: 'pressed',
    multi: 'toggle',
    dialog: true,
    open: async (page) => {
      const api = await openAccountDialog(page, [createdAccount(household, 92, { name: newAccountInput.name, tag_ids: [41, 42] })])
      await tagOf(page, 'Household').click()
      return api
    },
    group: (page) => dialogOf(page).getByRole('group', { name: 'Tags' }),
    selected: 'Household',
    other: 'Japan trip',
    effect: 'Japan trip joins Household: the Household notice stays and the account is created with tag_ids [41, 42]',
    before: async (page) => {
      await expect(page.getByTestId('household-account-notice')).toBeVisible()
    },
    after: async (page) => {
      await expect(page.getByTestId('household-account-notice')).toBeVisible()
    },
    submit: async (page, api) => {
      await dialogOf(page).getByPlaceholder('Enter account name').fill(newAccountInput.name)
      await page.getByRole('button', { name: 'Create account', exact: true }).click()
      await expect.poll(() => api.bodies('POST', '/accounts/').length).toBe(1)
      expect([...((api.bodies('POST', '/accounts/')[0] as AccountInput).tag_ids ?? [])].sort()).toEqual([41, 42])
    },
  },
  {
    key: 'account-active-switch',
    route: '/accounts (Add account)',
    what: 'Add account: Active (role=switch, a checkbox; its track is marked when on)',
    kind: 'switch',
    dialog: true,
    open: (page) => openAccountDialog(page),
    group: (page) => page.getByRole('switch', { name: 'Account active' }),
    items: (page) => page.getByRole('switch', { name: 'Account active' }),
    selected: 'Active',
    other: 'Active',
    effect:
      'Off reads "Inactive" and the account is created with is_active false (answered inactive); on creates it with is_active true (answered active); every other field keeps its value',
    before: async (page) => {
      await expect(dialogOf(page).getByText('Active', { exact: true })).toBeVisible()
    },
    after: async (page) => {
      await expect(dialogOf(page).getByText('Inactive', { exact: true })).toBeVisible()
    },
  },
  {
    key: 'account-transactions-pager',
    route: '/accounts/13',
    what: "Account page: transactions pager's current page (Pager.tsx, aria-current)",
    kind: 'current',
    open: async (page) => {
      const data = withAccountHistory(household)
      const api = await openPage(page, '/accounts/13', 'GCash', data, allAccountDetailRoutes(data))
      await expect(page.getByTestId('account-transactions-pager').getByRole('button', { name: '2', exact: true })).toBeVisible()
      return api
    },
    group: (page) => page.getByTestId('account-transactions-pager'),
    items: (page) => page.getByTestId('account-transactions-pager').getByRole('button', { name: /^\d+$/ }),
    selected: '1',
    other: '2',
    effect: 'Page 2 asks for offset=25 and lists the five oldest GCash rows, down to "GCash top-up, 2 January"',
    before: async (page) => {
      await expect(page.getByText('GCash top-up, 2 January', { exact: true })).toHaveCount(0)
    },
    after: async (page, seen) => {
      await expect.poll(() => lastCall(seen, '/transactions/')?.searchParams.get('offset')).toBe('25')
      await expect(visibleText(page, 'GCash top-up, 2 January')).toBeVisible()
      await expect(page.getByTestId('account-transactions-pager')).toContainText('26–30 of 30')
    },
  },
  {
    key: 'forecast-scope',
    route: '/forecast',
    what: 'Forecast: Accounts, Main / All cash accounts (SegmentedControl)',
    kind: 'pressed',
    open: (page) => openPage(page, '/forecast', 'Forecast', withMainAccount(household)),
    group: (page) => page.getByRole('group', { name: 'Accounts' }),
    selected: /^Main:/,
    other: 'All cash accounts',
    effect: 'All cash accounts asks the timeline without account_id (Main asks with account_id=11)',
    before: async (_page, seen) => {
      expect(lastCall(seen, '/forecast/timeline')?.searchParams.get('account_id')).toBe('11')
    },
    after: async (_page, seen) => {
      await expect.poll(() => lastCall(seen, '/forecast/timeline')?.searchParams.has('account_id')).toBe(false)
    },
  },
  {
    key: 'forecast-days',
    route: '/forecast',
    what: 'Forecast: Days ahead, 30 / 60 / 90 days (SegmentedControl; had no aria-pressed)',
    kind: 'pressed',
    open: (page) => openPage(page, '/forecast', 'Forecast'),
    group: (page) => page.getByRole('group', { name: 'Days ahead' }),
    selected: '60 days',
    other: '30 days',
    effect: 'Thirty days asks the timeline for horizon=30d (the page opens on 60)',
    before: async (_page, seen) => {
      expect(lastCall(seen, '/forecast/timeline')?.searchParams.get('horizon')).toBe('60d')
    },
    after: async (_page, seen) => {
      await expect.poll(() => lastCall(seen, '/forecast/timeline')?.searchParams.get('horizon')).toBe('30d')
    },
  },
  {
    key: 'forecast-currency',
    route: '/forecast',
    what: 'Forecast: Currency (CurrencyControl, SegmentedControl)',
    kind: 'pressed',
    open: async (page) => {
      // Below 640px a select is in the strip's place (`forecast-estimate.spec.ts`, "five fit 360 px in one row").
      if (page.viewportSize()!.width < 640) await page.setViewportSize({ width: 640, height: 844 })
      return openPage(page, '/forecast', 'Forecast', withDollarTimeline(household))
    },
    group: (page) => page.getByRole('group', { name: 'Currency' }),
    selected: 'PHP',
    other: 'USD',
    effect: 'USD reads the dollar row: its opening balance, $1,250.00, shows',
    before: async (page) => {
      await expect(page.getByText('$1,250.00')).toHaveCount(0)
    },
    after: async (page) => {
      await expect(page.getByText('$1,250.00').first()).toBeVisible()
    },
    gone: {
      controls: ['Mar 13, 2026', 'Mar 15, 2026', 'Mar 18, 2026', 'Mar 20, 2026', 'Mar 27, 2026', 'Mar 30, 2026', 'Apr 1, 2026', 'Apr 6, 2026'].map((d) => ` › ${d}`),
      why: 'the table lists the items in the chosen currency, so the peso items and their dates go',
      check: async (page) => {
        await expect(page.getByTestId('timeline-row').filter({ hasText: '₱' })).toHaveCount(0)
      },
    },
  },
  {
    key: 'household-tabs',
    route: '/accounts/household',
    what: 'Household view tabs (Tabs, role=tab)',
    kind: 'tab',
    open: (page) => openPage(page, '/accounts/household', 'Accounts', household, householdViewRoutes(household)),
    group: (page) => page.getByRole('tablist'),
    selected: 'Dashboard',
    other: 'Transactions',
    effect: "Transactions lists the Household-tagged rows (Meralco February bill) from /household/1/transactions",
    before: async (page) => {
      await expect(page.getByTestId('household-transaction')).toHaveCount(0)
    },
    after: async (page, seen) => {
      await expect(page.getByTestId('household-transaction-description').filter({ hasText: 'Meralco February bill' })).toBeVisible()
      expect(lastCall(seen, '/household/1/transactions')).toBeDefined()
    },
  },
  {
    key: 'settings-tag-colour',
    route: '/settings (Add tag)',
    what: 'Settings, Add tag: Colour swatches (Swatch, single-select, ringed in ink)',
    kind: 'pressed',
    swatch: true,
    dialog: true,
    open: async (page) => {
      const api = await openPage(page, '/settings', 'Settings')
      await page.getByRole('button', { name: 'Add tag', exact: true }).click()
      await expect(page.getByRole('group', { name: 'Colour' })).toBeVisible()
      return api
    },
    group: (page) => page.getByRole('group', { name: 'Colour' }),
    selected: 'Colour #2563eb',
    other: 'Colour #7c3aed',
    effect: 'Violet becomes the colour: the custom colour field reads #7c3aed, the string the form saves',
    before: async (page) => {
      await expect(page.getByRole('group', { name: 'Colour' }).locator('input[type="color"]')).toHaveValue('#2563eb')
    },
    after: async (page) => {
      await expect(page.getByRole('group', { name: 'Colour' }).locator('input[type="color"]')).toHaveValue('#7c3aed')
    },
  },
  {
    key: 'settings-category-colour',
    route: '/settings (Add category)',
    what: 'Settings, Add category: Colour swatches (Swatch, single-select, ringed in ink)',
    kind: 'pressed',
    swatch: true,
    dialog: true,
    open: async (page) => {
      const api = await openPage(page, '/settings', 'Settings')
      await page.getByRole('button', { name: 'Add category', exact: true }).click()
      await expect(page.getByRole('group', { name: 'Colour' })).toBeVisible()
      return api
    },
    group: (page) => page.getByRole('group', { name: 'Colour' }),
    selected: 'Colour #2563eb',
    other: 'Colour #7c3aed',
    effect: 'Violet becomes the colour: the custom colour field reads #7c3aed, the string the form saves',
    before: async (page) => {
      await expect(page.getByRole('group', { name: 'Colour' }).locator('input[type="color"]')).toHaveValue('#2563eb')
    },
    after: async (page) => {
      await expect(page.getByRole('group', { name: 'Colour' }).locator('input[type="color"]')).toHaveValue('#7c3aed')
    },
  },
]

/** The groups that sit in a sunken strip. Every other group's choices stand on their own. */
const STRIPS = [
  'due-tabs', 'dashboard-period', 'dashboard-currency', 'breakdown-currency', 'recurring-entry-type',
  'forecast-scope', 'forecast-days', 'forecast-currency', 'household-tabs',
]
/** The sliding fill of a strip's chosen segment. */
const pillOf = (el: Locator): Locator => el.getByTestId('selection-pill')

/** Light-theme computed styles a selected control must have (supplementary to the direct checks in AC1). */
async function expectSelected(el: Locator, g: Group): Promise<void> {
  if (g.swatch) {
    await expect(el).toHaveClass(/\bis-selected\b/)
    await expect(el).toHaveCSS('border-top-width', '2px')
    await expect(el).toHaveCSS('border-top-color', INK)
    await expect(el).toHaveCSS('box-shadow', 'none')
    return
  }
  await expect(el).toHaveCSS('color', INK)
  await expect(el).toHaveCSS('font-weight', '600')
  const strip = STRIPS.includes(g.key)
  await expect(pillOf(el), strip ? 'the pill is in the chosen part' : 'no pill outside a strip').toHaveCount(strip ? 1 : 0)
  if (strip) {
    // The part itself stays clear, so the fill and edge are drawn once, by the pill that covers it.
    await expect(el).toHaveCSS('background-color', TRANSPARENT)
    await expect(el).toHaveCSS('box-shadow', 'none')
    // Once it has slid there.
    await expect.poll(async () => JSON.stringify(await pillOf(el).boundingBox()) === JSON.stringify(await el.boundingBox()), 'the pill covers the chosen part').toBe(true)
  }
  const fill = strip ? pillOf(el) : el
  await expect(fill).toHaveCSS('background-color', strip ? PILL : SUNKEN)
  await expect(fill).toHaveCSS('box-shadow', EDGE)
  for (const corner of ['top-left', 'top-right', 'bottom-right', 'bottom-left']) {
    await expect(fill).toHaveCSS(`border-${corner}-radius`, g.kind === 'option' ? '0px' : '12px')
  }
}

/** Light-theme computed styles an unselected control must have (supplementary to the direct checks in AC3). */
async function expectQuiet(el: Locator, swatch?: true): Promise<void> {
  if (swatch) {
    await expect(el).not.toHaveClass(/\bis-selected\b/)
    await expect(el).toHaveCSS('border-top-color', TRANSPARENT)
    await expect(el).toHaveCSS('box-shadow', 'none')
    return
  }
  await expect(el).toHaveCSS('background-color', TRANSPARENT)
  await expect(el).toHaveCSS('color', BODY)
  await expect(el).toHaveCSS('font-weight', /^(400|500)$/)
  await expect(el).toHaveCSS('box-shadow', 'none')
  await expect(pillOf(el), 'no pill in a part that is not chosen').toHaveCount(0)
}

/** The look of a switch's track, the label around its checkbox: marked when on, clear when off, always round. */
async function expectSwitch(el: Locator, on: boolean): Promise<void> {
  const track = trackOf(el)
  await expect(track).toHaveCSS('background-color', on ? LEAF : TRANSPARENT)
  await expect(track).toHaveCSS('box-shadow', on ? SPINE_RULE : 'none')
  await expect(track).toHaveCSS('border-top-width', '1px')
  await expect(track.locator('> span:last-child')).toHaveCSS('background-color', on ? ACCENT : LINE_STRONG)
  for (const corner of ['top-left', 'top-right', 'bottom-right', 'bottom-left']) {
    await expect(track).toHaveCSS(`border-${corner}-radius`, SWITCH_RADIUS)
  }
}

/** The ARIA state of every control in the group, in order: `true` / `false` / null. */
const ariaStates = (items: Locator, kind: Kind): Promise<(string | null)[]> =>
  items.evaluateAll(
    (els, k) =>
      els.map((e) => {
        if (k === 'pressed') return e.getAttribute('aria-pressed')
        if (k === 'tab') return e.getAttribute('role') === 'tab' ? e.getAttribute('aria-selected') : 'not a tab'
        if (k === 'option') return e.getAttribute('role') === 'option' ? e.getAttribute('aria-selected') : 'not an option'
        if (k === 'switch') return e.getAttribute('role') === 'switch' && e instanceof HTMLInputElement ? String(e.checked) : 'not a switch'
        return e.getAttribute('aria-current') === 'page' ? 'true' : e.hasAttribute('aria-current') ? 'other' : 'false'
      }),
    kind,
  )

/** Each control's text and `aria-pressed`, sorted (a collapsed picker lists its chosen chips first), for a multi-select group. */
const pressedStates = (items: Locator): Promise<string[]> =>
  items.evaluateAll((els) => els.map((e) => `${e.textContent?.trim()}=${e.getAttribute('aria-pressed')}`).sort())

/** Asserts the group's ARIA marks exactly `name` as chosen. */
async function expectAriaChoice(page: Page, g: Group, name: Name): Promise<void> {
  const items = itemsOf(page, g)
  await expect(optionOf(page, g, name)).toBeVisible()
  const states = await ariaStates(items, g.kind)
  expect(states.length, `${g.key} has controls`).toBeGreaterThan(1)
  expect(states.filter((s) => s === 'true'), `${g.key}: exactly one control is marked chosen`).toEqual(['true'])
  expect(states.every((s) => s === 'true' || s === 'false'), `${g.key}: every control carries the attribute (${JSON.stringify(states)})`).toBe(true)
  const attr = g.kind === 'pressed' ? 'aria-pressed' : g.kind === 'tab' || g.kind === 'option' ? 'aria-selected' : 'aria-current'
  await expect(optionOf(page, g, name)).toHaveAttribute(attr, g.kind === 'current' ? 'page' : 'true')
  if (g.kind === 'option') {
    // A listbox's options as assistive tech reads them: one selected, and no two with the same name.
    const read = (await g.group(page).ariaSnapshot())
      .split('\n')
      .map((line) => /^\s*- option "(.*)"( \[selected\])?/.exec(line))
      .filter((m): m is RegExpExecArray => m !== null)
    expect(read.filter((m) => m[2] !== undefined), `${g.key}: exactly one option is read as selected`).toHaveLength(1)
    const names = read.map((m) => m[1])
    expect(names.filter((n, i) => names.indexOf(n) !== i), `${g.key}: no two options share a name`).toEqual([])
  }
}

/** Saves the evidence screenshot: full page, or the viewport for a dialog (a fixed overlay). */
async function evidence(page: Page, g: Group, name: string, focus?: Locator): Promise<void> {
  if (focus) await focus.scrollIntoViewIfNeeded()
  if (!g.dialog) {
    await shot(page, name)
    return
  }
  const info = test.info()
  await page.screenshot({ path: path.join(info.project.outputDir, 'screens', `selection-${name}-${info.project.name}.png`), animations: 'disabled' })
}

/** Clicks `name` in the group, then shows the group again if the click folded it. */
async function choose(page: Page, g: Group, name: Name): Promise<void> {
  await optionOf(page, g, name).click()
  if (g.reopen) await g.reopen(page)
  await settle(page)
}

/** One selectable control outside the group (pressed, tab, switch, or a current page or route), as it was before the pick. */
interface Watched {
  id: number
  /** Group label and control text, e.g. `Entered by › Only mine`. */
  desc: string
  was: string
  shown: boolean
}

/** What happened to the watched controls: values that moved, and controls that left the page. */
interface UnrelatedChanges {
  changed: string[]
  gone: string[]
}

/**
 * Marks every selectable control outside the group and records its descriptor, value and visibility in the test,
 * so a pick can be checked against them. The record lives here, not on the element, so a control that is removed
 * or replaced cannot drop out of the comparison.
 */
const watchUnrelated = (groupItems: Locator): Promise<Watched[]> =>
  groupItems.evaluateAll((own) => {
    const mine = new Set<Element>(own)
    const describe = (e: Element): string => {
      const box = e.closest('[role="group"], [role="tablist"], nav, [data-field]')
      const labelledBy = box?.getAttribute('aria-labelledby')
      const label = box?.getAttribute('aria-label') ?? (labelledBy ? document.getElementById(labelledBy)?.textContent : null) ?? box?.getAttribute('data-field') ?? ''
      const text = e.getAttribute('aria-label') ?? e.textContent ?? ''
      return `${label.replace(/\s+/g, ' ').trim()} › ${text.replace(/\s+/g, ' ').trim().slice(0, 60)}`
    }
    const valueOf = (e: Element): string => e.getAttribute('aria-pressed') ?? e.getAttribute('aria-selected') ?? (e instanceof HTMLInputElement ? String(e.checked) : null) ?? e.getAttribute('aria-current') ?? ''
    const all = [...document.querySelectorAll('[aria-pressed], [role="tab"], [role="switch"], [aria-current]')].filter((e) => !mine.has(e))
    return all.map((e, id) => {
      e.setAttribute('data-e2e-watch', String(id))
      return { id, desc: describe(e), was: valueOf(e), shown: e.checkVisibility() }
    })
  })

/**
 * Compares the watched controls with the page now. A marked control that is still there must keep its value. One
 * that was removed or replaced counts as gone, unless a control with the same descriptor and the same value stands
 * in its place (a remount); a stand-in with a different value is a change. A control that was visible and is now
 * hidden counts as gone.
 */
const compareUnrelated = (page: Page, watched: Watched[]): Promise<UnrelatedChanges> =>
  page.evaluate((list) => {
    const describe = (e: Element): string => {
      const box = e.closest('[role="group"], [role="tablist"], nav, [data-field]')
      const labelledBy = box?.getAttribute('aria-labelledby')
      const label = box?.getAttribute('aria-label') ?? (labelledBy ? document.getElementById(labelledBy)?.textContent : null) ?? box?.getAttribute('data-field') ?? ''
      const text = e.getAttribute('aria-label') ?? e.textContent ?? ''
      return `${label.replace(/\s+/g, ' ').trim()} › ${text.replace(/\s+/g, ' ').trim().slice(0, 60)}`
    }
    const valueOf = (e: Element): string => e.getAttribute('aria-pressed') ?? e.getAttribute('aria-selected') ?? (e instanceof HTMLInputElement ? String(e.checked) : null) ?? e.getAttribute('aria-current') ?? ''
    const unmarked = [...document.querySelectorAll('[aria-pressed], [role="tab"], [role="switch"], [aria-current]')].filter((e) => !e.hasAttribute('data-e2e-watch'))
    const changed: string[] = []
    const gone: string[] = []
    for (const w of list) {
      const el = document.querySelector(`[data-e2e-watch="${w.id}"]`)
      if (el) {
        if (valueOf(el) !== w.was) changed.push(`${w.desc}: ${w.was} → ${valueOf(el)}`)
        else if (w.shown && !el.checkVisibility()) gone.push(`${w.desc} (hidden)`)
        continue
      }
      const standIns = unmarked.filter((e) => describe(e) === w.desc && (!w.shown || e.checkVisibility()))
      if (standIns.length === 0) gone.push(w.desc)
      else if (!standIns.some((e) => valueOf(e) === w.was)) changed.push(`${w.desc}: ${w.was} → ${valueOf(standIns[0])} (replaced)`)
    }
    return { changed, gone }
  }, watched)

/** Waits for the next `POST /accounts/` answer. */
const accountCreated = (page: Page) => page.waitForResponse((r) => r.request().method() === 'POST' && new URL(r.url()).pathname === '/api/v1/accounts/')

test.describe('Selection is not an action (STU-679)', () => {
  for (const g of INVENTORY) {
    test(`selected controls use the selection rule: ${g.key}`, async ({ page }) => {
      test.skip(g.wideOnly === true && onPhone(page), 'a phone has a picker')
      await g.open(page)
      await settle(page)
      const selected = optionOf(page, g, g.selected)
      await expect(selected).toBeVisible()
      if (g.kind === 'switch') {
        await expect(selected).toBeChecked()
        await expectSwitch(selected, true)
        await evidence(page, g, `selected-${g.key}`, selected)
        return
      }
      if (g.swatch) {
        await expectSelected(selected, g)
        await expect(selected).not.toHaveCSS('background-color', SUNKEN)
        await evidence(page, g, `ring-${g.key}`, selected)
        return
      }
      await expectSelected(selected, g)
      await evidence(page, g, `selected-${g.key}`, selected)
    })

    test(`unselected controls are quiet: ${g.key}`, async ({ page }) => {
      test.skip(g.wideOnly === true && onPhone(page), 'a phone has a picker')
      await g.open(page)
      if (g.kind === 'switch') await trackOf(g.group(page)).click()
      await settle(page)
      const quiet = optionOf(page, g, g.other)
      await expect(quiet).toBeVisible()
      if (g.kind === 'switch') {
        await expect(quiet).not.toBeChecked()
        await expectSwitch(quiet, false)
        await evidence(page, g, `quiet-${g.key}`, quiet)
        return
      }
      await expect(quiet).not.toHaveClass(/\bis-selected\b/)
      if (g.swatch) {
        await expectQuiet(quiet, g.swatch)
        await evidence(page, g, `quiet-${g.key}`, quiet)
        return
      }
      await expect(quiet).toHaveCSS('background-color', TRANSPARENT)
      await expect(quiet).toHaveCSS('color', BODY)
      await expect(quiet).toHaveCSS('font-weight', /^(400|500)$/)
      await expect(quiet).toHaveCSS('box-shadow', 'none')
      await evidence(page, g, `quiet-${g.key}`, quiet)
    })

    test(`selection follows the click: ${g.key}`, async ({ page }) => {
      test.skip(g.wideOnly === true && onPhone(page), 'a phone has a picker')
      await g.open(page)
      await settle(page)
      if (g.kind === 'switch') {
        const sw = g.group(page)
        await expect(sw).toHaveAttribute('role', 'switch')
        await expect(sw).toBeChecked()
        await expectSwitch(sw, true)
        await trackOf(sw).click()
        await settle(page)
        await expect(sw).not.toBeChecked()
        await expectSwitch(sw, false)
        await evidence(page, g, `follows-off-${g.key}`, sw)
        await trackOf(sw).click()
        await settle(page)
        await expect(sw).toBeChecked()
        await expectSwitch(sw, true)
        await evidence(page, g, `follows-${g.key}`, sw)
        return
      }
      const first = optionOf(page, g, g.selected)
      const second = optionOf(page, g, g.other)
      if (g.multi === 'toggle') {
        // Multi-select: every click is checked on its own, and the one-selected rule does not apply.
        const initial = await pressedStates(itemsOf(page, g))
        expect(initial.length, `${g.key} has controls`).toBeGreaterThan(1)
        expect(initial.every((s) => s.endsWith('=true') || s.endsWith('=false')), `every control carries aria-pressed (${JSON.stringify(initial)})`).toBe(true)
        await expect(first).toHaveAttribute('aria-pressed', 'true')
        await expect(second).toHaveAttribute('aria-pressed', 'false')
        const firstText = (await first.textContent())?.trim()
        const secondText = (await second.textContent())?.trim()
        // Clicking an unselected option selects it; the option already selected stays selected.
        await choose(page, g, g.other)
        await expect(second).toHaveAttribute('aria-pressed', 'true')
        await expectSelected(second, g)
        await expect(first).toHaveAttribute('aria-pressed', 'true')
        await expectSelected(first, g)
        expect(await pressedStates(itemsOf(page, g))).toEqual(initial.map((s) => (s === `${secondText}=false` ? `${secondText}=true` : s)).sort())
        await evidence(page, g, `follows-add-${g.key}`, second)
        // Clicking a selected option unselects it; the others keep their state.
        await choose(page, g, g.selected)
        await expect(first).toHaveAttribute('aria-pressed', 'false')
        await expectQuiet(first)
        await expect(second).toHaveAttribute('aria-pressed', 'true')
        await expectSelected(second, g)
        expect(await pressedStates(itemsOf(page, g))).toEqual(
          initial.map((s) => (s === `${secondText}=false` ? `${secondText}=true` : s === `${firstText}=true` ? `${firstText}=false` : s)).sort(),
        )
        await evidence(page, g, `follows-${g.key}`, second)
        return
      }
      await expectAriaChoice(page, g, g.selected)
      await expect(itemsOf(page, g).and(page.locator('.is-selected'))).toHaveCount(1)
      await choose(page, g, g.other)
      await expectAriaChoice(page, g, g.other)
      await expect(itemsOf(page, g).and(page.locator('.is-selected'))).toHaveCount(1)
      await expectSelected(second, g)
      await expectQuiet(first, g.swatch)
      await evidence(page, g, `follows-${g.key}`, second)
    })

    test(`selection preserves existing application behaviour: ${g.key}`, async ({ page }) => {
      test.skip(g.wideOnly === true && onPhone(page), 'a phone has a picker')
      const seen = recordRequests(page)
      const api = await g.open(page)
      await settle(page)
      if (g.kind === 'switch') await seedAccount(page)
      await g.before(page, seen)
      const watched = await watchUnrelated(itemsOf(page, g))
      if (g.disabled) {
        const off = optionOf(page, g, g.disabled)
        await expect(off).toBeDisabled()
        const calls = seen.length
        // A click event sent to the option itself: on the phone the filters end under the fixed bottom bar, where a
        // pointer click would land on the bar instead.
        await off.dispatchEvent('click')
        await settle(page)
        await expect(off).toHaveAttribute('aria-pressed', 'true')
        expect(seen.length, 'a disabled option asks for nothing').toBe(calls)
        await g.before(page, seen)
      }
      if (g.kind === 'switch') {
        const sw = g.group(page)
        await expectAccountSeeded(page)
        // Off: the label reads Inactive and every other field keeps its value.
        await trackOf(sw).click()
        await settle(page)
        await expect(sw).not.toBeChecked()
        await g.after(page, seen)
        await expectAccountSeeded(page)
        // On again: the same.
        await trackOf(sw).click()
        await settle(page)
        await expect(sw).toBeChecked()
        await expectAccountSeeded(page)
        // Off, then created: saved inactive with every seeded field, and answered inactive.
        await trackOf(sw).click()
        await settle(page)
        await expect(sw).not.toBeChecked()
        await expectAccountSeeded(page)
        const unrelated = await compareUnrelated(page, watched)
        expect(unrelated.changed, `other selections keep their values (${watched.length} watched)`).toEqual([])
        expect(unrelated.gone, `no other selection leaves the page (${watched.length} watched)`).toEqual([])
        const inactive = accountCreated(page)
        await page.getByRole('button', { name: 'Create account', exact: true }).click()
        expect(((await (await inactive).json()) as Account).is_active).toBe(false)
        expect(api.bodies('POST', '/accounts/')[0]).toMatchObject({ ...newAccountInput, is_active: false })
        // On (the dialog's default), then created: saved active and answered active.
        await page.getByRole('button', { name: 'Add account', exact: true }).click()
        await expect(page.getByRole('switch', { name: 'Account active' })).toBeChecked()
        await seedAccount(page)
        await expectAccountSeeded(page)
        const active = accountCreated(page)
        await page.getByRole('button', { name: 'Create account', exact: true }).click()
        expect(((await (await active).json()) as Account).is_active).toBe(true)
        expect(api.bodies('POST', '/accounts/')[1]).toMatchObject({ ...newAccountInput, is_active: true })
        await evidence(page, g, `behaviour-${g.key}`)
        return
      }
      await choose(page, g, g.other)
      await g.after(page, seen)
      const unrelated = await compareUnrelated(page, watched)
      expect(unrelated.changed, `other selections on the page keep their values (${watched.length} watched)`).toEqual([])
      // Only the controls the inventory says the pick removes may leave, and each of them must be gone.
      expect(unrelated.gone, `controls that leave the page (${watched.length} watched)${g.gone ? `: ${g.gone.why}` : ''}`).toEqual([...(onPhone(page) ? [] : (g.gone?.wide ?? [])), ...(g.gone?.controls ?? [])])
      if (g.gone) await g.gone.check(page)
      await evidence(page, g, `behaviour-${g.key}`)
      if (g.submit) await g.submit(page, api)
    })
  }

  const themes = [
    { theme: 'light', primary: ACCENT, ink: INK },
    { theme: 'dark', primary: DARK_PRIMARY, ink: DARK_INK },
  ] as const
  for (const { theme, primary, ink } of themes) {
    test(`selected never looks like the primary: transactions To date vs the form's Add transaction (${theme})`, async ({ page }) => {
      await page.addInitScript((t) => window.localStorage.setItem('studiosc-theme', t), theme)
      await openPage(page, '/transactions', 'Activity')
      await expect(page.locator('html')).toHaveAttribute('data-theme', theme)
      await settle(page)
      const bar = await addButton(page).evaluate((e) => getComputedStyle(e).backgroundColor)
      const toDate = page.getByTestId('view-to-date')
      await expect(toDate).toHaveAttribute('aria-pressed', 'true')
      const toDateBg = await toDate.evaluate((e) => getComputedStyle(e).backgroundColor)
      // The page has no primary of its own: the form for a new entry has it.
      await addButton(page).click()
      const add = dialogOf(page).getByRole('button', { name: 'Add transaction', exact: true })
      await expect(add).toHaveCSS('background-color', primary)
      expect(toDateBg, 'To date is not the primary fill').not.toBe(await add.evaluate((e) => getComputedStyle(e).backgroundColor))
      expect(toDateBg).not.toBe(primary)
      expect(toDateBg, 'nor Add in the bar').not.toBe(bar)
      await shot(page, `primary-transactions-${theme}`)
    })

    for (const g of INVENTORY) {
      test(`selected never looks like the primary: ${g.key} (${theme})`, async ({ page }) => {
        test.skip(g.wideOnly === true && onPhone(page), 'a phone has a picker')
        await page.addInitScript((t) => window.localStorage.setItem('studiosc-theme', t), theme)
        await g.open(page)
        await expect(page.locator('html')).toHaveAttribute('data-theme', theme)
        await settle(page)
        // Every chosen control on the page, and the group's own (a pager's current page is marked by aria-current).
        const chosen = page.locator('[aria-pressed="true"], [role="tab"][aria-selected="true"], label:has([role="switch"]:checked)').or(optionOf(page, g, g.selected))
        await expect(optionOf(page, g, g.selected)).toBeVisible()
        const fills = await chosen.evaluateAll((els) => els.map((e) => `${e.textContent?.trim().slice(0, 30)}: ${getComputedStyle(e.querySelector('.seg-pill, .switch-track') ?? e).backgroundColor}`))
        expect(fills.length, 'chosen controls on the page').toBeGreaterThan(0)
        expect(fills.filter((f) => f.endsWith(`: ${primary}`) || f.endsWith(`: ${ink}`)), `no chosen control is filled with the primary (${primary}) or ink (${ink})`).toEqual([])
        await evidence(page, g, `primary-${g.key}-${theme}`, optionOf(page, g, g.selected))
      })
    }
  }

  /** One of each part that marks a choice, in a strip and on its own. */
  const LOOKS = ['forecast-days', 'household-tabs', 'due-tabs', 'transactions-entered-by', 'transactions-list-pager', 'transaction-dialog-account'].map((key) => {
    const g = INVENTORY.find((x) => x.key === key)
    if (!g) throw new Error(`no group ${key}`)
    return g
  })
  const OPTION_B = {
    light: { strip: PILL, own: SUNKEN, edge: EDGE, ink: INK, track: SUNKEN },
    dark: { strip: 'rgb(59, 82, 70)', own: 'rgb(36, 51, 42)', edge: 'rgb(92, 117, 99) 0px 0px 0px 1px inset', ink: DARK_INK, track: 'rgb(36, 51, 42)' },
  } as const

  for (const theme of ['light', 'dark'] as const) {
    for (const g of LOOKS) {
      test(`option B selection in a strip and on its own: ${g.key} (${theme})`, async ({ page }) => {
        test.skip(g.wideOnly === true && onPhone(page), 'a phone has a picker')
        await page.addInitScript((t) => window.localStorage.setItem('studiosc-theme', t), theme)
        await g.open(page)
        await settle(page)
        const want = OPTION_B[theme]
        const strip = STRIPS.includes(g.key)
        const [chosen, other] = [optionOf(page, g, g.selected), optionOf(page, g, g.other)]
        const fill = strip ? pillOf(chosen) : chosen
        await expect(fill).toHaveCSS('background-color', strip ? want.strip : want.own)
        // The edge is the only thing drawn: no underline, no elevation.
        await expect(fill).toHaveCSS('box-shadow', want.edge)
        await expect(fill).toHaveCSS('border-top-width', '0px')
        await expect(chosen).toHaveCSS('color', want.ink)
        await expect(chosen).toHaveCSS('font-weight', '600')
        await expect(other).toHaveCSS('font-weight', '500')
        await expect(chosen).toHaveCSS('text-decoration-line', 'none')
        await expect(chosen).toHaveCSS('border-bottom-width', '0px')
        if (strip) {
          await expect(g.group(page)).toHaveCSS('background-color', want.track)
          // The due list's strip runs edge to edge in its card, so it is square; every other strip has the radius.
          await expect(g.group(page)).toHaveCSS('border-radius', g.key === 'due-tabs' ? '0px' : '12px')
          await expect(fill).toHaveCSS('border-radius', '12px')
          await expect(other).toHaveCSS('border-radius', '12px')
        }
        // The edge takes no room: the chosen part is as tall as one that is not chosen.
        const [a, b] = [await chosen.boundingBox(), await other.boundingBox()]
        if (g.kind !== 'option') expect(a?.height).toBe(b?.height)
        await evidence(page, g, `option-b-${g.key}-${theme}`, chosen)
      })

      test(`selected text contrast: ${g.key} (${theme})`, async ({ page }) => {
        test.skip(g.wideOnly === true && onPhone(page), 'a phone has a picker')
        await page.addInitScript((t) => window.localStorage.setItem('studiosc-theme', t), theme)
        await g.open(page)
        await settle(page)
        // Every colour text is drawn in inside the chosen part, on the nearest fill behind it.
        const texts = await optionOf(page, g, g.selected).evaluate((root) => {
          const fillBehind = (el: Element): string => {
            for (let up: Element | null = el; up; up = up.parentElement) {
              const pill = up === root ? up.querySelector('.seg-pill') : null
              const colour = getComputedStyle(pill ?? up).backgroundColor
              if (colour !== 'rgba(0, 0, 0, 0)') return colour
            }
            return 'none'
          }
          return [root, ...Array.from(root.querySelectorAll('*'))]
            .filter((el) => !el.matches('.sr-only') && Array.from(el.childNodes).some((n) => n.nodeType === Node.TEXT_NODE && n.textContent?.trim()))
            .map((el) => ({ text: el.textContent?.trim() ?? '', colour: getComputedStyle(el).color, fill: fillBehind(el) }))
        })
        expect(texts.length, 'the chosen part has text').toBeGreaterThan(0)
        for (const t of texts) expect.soft(contrast(t.colour, t.fill), `"${t.text}": ${t.colour} on ${t.fill}`).toBeGreaterThanOrEqual(4.5)
      })
    }
  }

  for (const g of LOOKS.filter((x) => STRIPS.includes(x.key))) {
    for (const motion of ['no-preference', 'reduce'] as const) {
      test(`strip selection slides only with motion enabled: ${g.key} (${motion})`, async ({ page }) => {
        test.skip(g.wideOnly === true && onPhone(page), 'a phone has a picker')
        await page.emulateMedia({ reducedMotion: motion })
        await g.open(page)
        await settle(page)
        const [from, to] = [await optionOf(page, g, g.selected).boundingBox(), await optionOf(page, g, g.other).boundingBox()]
        // Holds the slide half-way as it starts and notes where the pill is then, so no frame has to be caught in time.
        await page.evaluate(() => {
          const w = window as unknown as { __half: { left: number; ms: number; easing: string; frames: string[] }[] }
          w.__half = []
          document.addEventListener('transitionrun', (event) => {
            const pill = event.target as Element
            if (!pill.matches('.seg-pill') || event.propertyName !== 'translate') return
            const slide = pill.getAnimations().find((a) => a instanceof CSSTransition && a.transitionProperty === 'translate')
            const effect = slide?.effect as KeyframeEffect | undefined
            const timing = effect?.getTiming()
            const length = Number(timing?.duration)
            if (!slide || !effect || !timing || !(length > 1)) return
            slide.pause()
            slide.currentTime = length / 2
            w.__half.push({ left: pill.getBoundingClientRect().left, ms: length, easing: timing.easing ?? '', frames: effect.getKeyframes().map((frame) => String(frame.translate)) })
            slide.play()
          })
        })
        await optionOf(page, g, g.other).click()
        // Both read together: the part itself widens a little as its text turns bold.
        const apart = (): Promise<number> =>
          optionOf(page, g, g.other).evaluate((el) => Math.abs((el.querySelector('.seg-pill')?.getBoundingClientRect().left ?? Infinity) - el.getBoundingClientRect().left))
        await expect.poll(apart, 'the pill ends under the new choice').toBe(0)
        const half = await page.evaluate(() => (window as unknown as { __half: { left: number; ms: number; easing: string; frames: string[] }[] }).__half)
        if (motion === 'reduce') {
          expect(half, 'nothing slides').toEqual([])
          return
        }
        expect(half, 'it slides once').toHaveLength(1)
        expect(half[0].ms, 'in its time').toBe(320)
        expect(half[0].easing.replaceAll(' ', '')).toBe('cubic-bezier(0.3,0,0.2,1)')
        // One length: a second one would be a move up or down.
        for (const frame of half[0].frames) expect(frame, 'only sideways').toMatch(/^(none|-?[\d.]+(e-\d+)?px)$/)
        expect(half[0].left).toBeGreaterThan(Math.min(from?.x ?? 0, to?.x ?? 0) + 1)
        expect(half[0].left).toBeLessThan(Math.max(from?.x ?? 0, to?.x ?? 0) - 1)
      })
    }
  }

  test('a press on a choice the slide is crossing picks that choice', async ({ page }) => {
    await openPage(page, '/forecast', 'Forecast')
    const days = (n: number): Locator => page.getByRole('group', { name: 'Days ahead' }).getByRole('button', { name: `${n} days`, exact: true })
    await days(30).click()
    await expect(days(30)).toHaveAttribute('aria-pressed', 'true')
    await settle(page)
    // Stops the next slide over the middle choice and leaves it there, so the press lands under it every time. It is
    // made slow first, so that it cannot be over before it is stopped.
    await page.addStyleTag({ content: '.seg-pill { transition-duration: 20s !important; }' })
    const middle = await days(60).evaluate((el) => {
      const box = el.getBoundingClientRect()
      const at = { x: box.left + box.width / 2, y: box.top + box.height / 2 }
      const hold = (event: TransitionEvent) => {
        const pill = event.target as Element
        if (!pill.matches('.seg-pill') || event.propertyName !== 'translate') return
        document.removeEventListener('transitionrun', hold)
        const slide = pill.getAnimations().find((a) => a instanceof CSSTransition && a.transitionProperty === 'translate')
        if (!slide) return
        slide.pause()
        for (let t = 0; t <= 20_000; t += 100) {
          slide.currentTime = t
          const now = pill.getBoundingClientRect()
          if (now.left <= at.x && at.x <= now.right) return
        }
      }
      document.addEventListener('transitionrun', hold)
      return at
    })
    await days(90).click()
    await expect(days(90)).toHaveAttribute('aria-pressed', 'true')
    // The slide starts a frame after the choice is marked, so wait for it to be stopped.
    await expect.poll(async () => {
      const pill = await pillOf(days(90)).boundingBox()
      return pill !== null && pill.x <= middle.x && middle.x <= pill.x + pill.width
    }, { message: 'the pill is over the middle choice' }).toBe(true)
    await page.mouse.click(middle.x, middle.y)
    await expect(days(60)).toHaveAttribute('aria-pressed', 'true')
    await expect(days(90)).toHaveAttribute('aria-pressed', 'false')
  })

  test('due tabs keep their keyboard behaviour', async ({ page }) => {
    test.skip(onPhone(page), 'a phone has a picker')
    await openPage(page, '/allocations?tab=recurring', 'Plans')
    await expandDue(page)
    const tabs = page.getByRole('tablist').filter({ has: page.getByTestId('due-tab-due') }).getByRole('tab')
    await expect(tabs).toHaveCount(5)
    const chosen = () => tabs.evaluateAll((els) => els.map((e) => `${e.getAttribute('role')}:${e.getAttribute('aria-selected')}:${e.getAttribute('tabindex')}`))
    expect(await chosen()).toEqual(['tab:true:0', 'tab:false:-1', 'tab:false:-1', 'tab:false:-1', 'tab:false:-1'])
    await tabs.nth(0).focus()
    await page.keyboard.press('ArrowRight')
    await expect(tabs.nth(1)).toHaveAttribute('aria-selected', 'true')
    await expect(tabs.nth(1)).toBeFocused()
    expect(await chosen()).toEqual(['tab:false:-1', 'tab:true:0', 'tab:false:-1', 'tab:false:-1', 'tab:false:-1'])
    await page.keyboard.press('End')
    await expect(tabs.nth(4)).toHaveAttribute('aria-selected', 'true')
    await expect(tabs.nth(4)).toBeFocused()
    expect(await chosen()).toEqual(['tab:false:-1', 'tab:false:-1', 'tab:false:-1', 'tab:false:-1', 'tab:true:0'])
    await page.keyboard.press('Home')
    await expect(tabs.nth(0)).toHaveAttribute('aria-selected', 'true')
    await expect(tabs.nth(0)).toBeFocused()
    expect(await chosen()).toEqual(['tab:true:0', 'tab:false:-1', 'tab:false:-1', 'tab:false:-1', 'tab:false:-1'])
    await shot(page, 'due-tabs-keyboard')
  })

  test('selection is a component, not a selector shim', async ({ page }) => {
    await openPage(page, '/transactions', 'Activity')
    const selectors = await page.evaluate(() => {
      const out: string[] = []
      const walk = (list: CSSRuleList) => {
        for (const rule of Array.from(list)) {
          if (rule instanceof CSSStyleRule) out.push(rule.selectorText)
          if ('cssRules' in rule) walk((rule as CSSGroupingRule).cssRules)
        }
      }
      for (const sheet of Array.from(document.styleSheets)) {
        if (sheet.href && new URL(sheet.href).origin !== location.origin) continue
        walk(sheet.cssRules)
      }
      return out
    })
    expect(selectors.length, 'stylesheet rules were read').toBeGreaterThan(100)
    const norm = (s: string): string => s.replace(/["']/g, '').replace(/\s+/g, ' ')
    const aria = selectors.map(norm).filter((s) => /\[aria-pressed=true\]|\[role=tab\]\[aria-selected=true\]|\[aria-current=page\]/.test(s))
    expect(aria, 'no stylesheet rule keys on aria-pressed, a selected tab or aria-current').toEqual([])
    expect(selectors.some((s) => s.includes('.seg.is-selected')), 'the selection rule is a class').toBe(true)

    // Every source file under frontend/src: no `bg-ink text-paper` in a conditional, and the ARIA selection markup
    // lives in the shared components only, where React Aria writes it.
    const listed = spawnSync('git', ['ls-files', '--cached', '--others', '--exclude-standard', '--', 'src'], { cwd: FRONTEND, encoding: 'utf8' })
    expect(listed.status, listed.stderr).toBe(0)
    const files = listed.stdout.split('\n').filter((f) => /\.(tsx?|css)$/.test(f))
    const conditional = /(\?|:|&&|\|\|)\s*[`'"][^`'"]*\bbg-ink text-paper\b/
    const hits: string[] = []
    const ariaSites: string[] = []
    for (const file of files) {
      const rel = file.replace(/^src\//, '')
      fs.readFileSync(path.join(FRONTEND, file), 'utf8')
        .split('\n')
        .forEach((line, i) => {
          if (conditional.test(line)) hits.push(`${rel}:${i + 1}`)
          if (/aria-pressed=|role="tab"|react-aria-components\/(ToggleButton|Tabs)'/.test(line) && !/^\s*(\*|\/\/)/.test(line)) ariaSites.push(`${rel}:${i + 1}`)
        })
    }
    expect(files.length, 'source files were read').toBeGreaterThan(50)
    expect(hits, 'bg-ink text-paper conditionals in frontend/src').toEqual([])
    expect([...new Set(ariaSites.map((s) => s.split(':')[0]))].sort(), 'only the shared components render aria-pressed and role="tab", or import the parts that do').toEqual([
      'components/SegmentedControl.tsx',
      'components/Tabs.tsx',
    ])
    await page.setContent(`<pre style="font: 13px/1.4 monospace; padding: 16px; white-space: pre-wrap"></pre>`)
    await page.locator('pre').evaluate(
      (el, text) => (el.textContent = text),
      [
        `${selectors.length} stylesheet rules read; ARIA-keyed selection selectors: ${JSON.stringify(aria)}`,
        `${files.length} source files read; bg-ink text-paper conditionals: ${JSON.stringify(hits)}`,
        `aria-pressed / role="tab" render sites: ${JSON.stringify(ariaSites)}`,
        '',
        'Conversion inventory:',
        ...INVENTORY.map((g) => `- ${g.route} | ${g.what} | ${g.effect}`),
      ].join('\n'),
    )
    await shot(page, 'no-shim')
  })
})
