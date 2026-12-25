// STU-687: on Transactions the list leads; the list's controls
// are one toolbar row (search, month picker, Filters) and every other filter opens in a disclosure under it. The due
// list is on Plans (STU-993): a one-line banner (count and most urgent item, with an expand control), absent only when
// all five of its tabs are empty. Activity has one line that leads there. The API is
// faked in the browser with the shared household fixture; there is no backend.
import path from 'node:path'
import { expect, test } from '@playwright/test'
import type { Locator, Page } from '@playwright/test'
import type { Transaction } from '@tally-trace/shared'
import { chooseAccount, clearAccounts } from './support/accountSelect'
import { addButton } from './support/add'
import { household, mockHousehold, withNothingDue, withOnlyInstallments, withOnlyUpcoming } from './support/fixtures/household'
import type { HouseholdData } from './support/fixtures/household'
import { shot } from './support/shot'
import { filterDue, gotoDue, onPhone } from './support/transactions'

/** The first list row's highest allowed top, per project (AC1; 882 and 614 before this change). */
const FOLD: Record<string, number> = { phone: 460, desktop: 420 }
/** The tallest the collapsed Due banner and the toolbar may be (AC2, AC4). */
const BAR_MAX = 56
/** The phone project's viewport width (playwright.config.ts). */
const PHONE_WIDTH = 390

/**
 * The filter controls the page offered on `main` (before this change), with the accessible names read there: the
 * Accounts and Categories pickers (labelled by their headings), the Transaction types and Entered by groups, the tag
 * select and the custom date range's start and end. `main` has no sort-order control, so there is none to list.
 */
const FILTERS: readonly { name: string; find: (page: Page) => Locator }[] = [
  { name: 'accounts', find: (p) => p.locator('[data-field="filter_accounts"]') },
  { name: 'transaction types', find: (p) => p.getByRole('group', { name: 'Transaction types' }) },
  { name: 'categories', find: (p) => p.locator('[data-field="filter_categories"]') },
  { name: 'entered by', find: (p) => p.getByRole('group', { name: 'Entered by' }) },
  { name: 'tag', find: (p) => p.getByTestId('tag-filter') },
  { name: 'custom start date', find: (p) => p.getByLabel('Custom start date') },
  { name: 'custom end date', find: (p) => p.getByLabel('Custom end date') },
]

/** Saves a viewport screenshot, for views with the fixed tab bar, under `shot()`'s naming. */
async function viewportShot(page: Page, name: string): Promise<void> {
  const info = test.info()
  const spec = path.basename(info.file).replace(/\.spec\.ts$/, '')
  await page.screenshot({ path: path.join(info.project.outputDir, 'screens', `${spec}-${name}-${info.project.name}.png`), animations: 'disabled' })
}

/** Opens Transactions signed in as the household's user, once its rows are listed, the data has settled and fonts are in. */
async function open(page: Page, data: HouseholdData = household): Promise<void> {
  await mockHousehold(page, data)
  await page.goto('/transactions')
  await expect(page.getByRole('heading', { level: 1, name: 'Activity' })).toBeVisible({ timeout: 15_000 })
  await expect(rows(page).first()).toBeVisible()
  await page.waitForLoadState('networkidle')
  await page.evaluate(() => document.fonts.ready)
}

/** Opens Plans on its Recurring tab, where the due list is, once its entries are listed and the data has settled. */
async function openPlans(page: Page, data: HouseholdData = household): Promise<void> {
  await mockHousehold(page, data)
  await gotoDue(page)
  await expect(page.locator('[data-testid^="kind-section-"]').first()).toBeVisible()
  await page.waitForLoadState('networkidle')
  await page.evaluate(() => document.fonts.ready)
}

const rows = (page: Page): Locator => page.locator('article[data-transaction-id]')
const dueSection = (page: Page): Locator => page.getByTestId('due-section')
const filtersButton = (page: Page): Locator => page.getByRole('button', { name: 'Filters', exact: true })

async function boxOf(el: Locator): Promise<{ x: number; y: number; width: number; height: number }> {
  const b = await el.boundingBox()
  if (!b) throw new Error('element has no box')
  return b
}

/** The listed rows' ids, top to bottom. */
const listedIds = (page: Page): Promise<number[]> =>
  rows(page).evaluateAll((els) => els.map((e) => Number(e.getAttribute('data-transaction-id'))))

// ─── The fixture's answers, as the list shows them ─────────────────────────────────────────────────────────────

const dayOf = (t: Transaction): string => (t.view === 'limited' ? t.date : t.transaction_date).slice(0, 10)
const describe = (t: Transaction): string => (t.view === 'limited' ? t.display_description : t.description) ?? ''
const categoryOf = (t: Transaction): string | undefined =>
  t.view === 'shared_full' ? (t.category_name ?? undefined) : t.view === 'full' ? household.categories.find((c) => c.id === t.category_id)?.name : undefined
const touches = (t: Transaction, id: number): boolean =>
  t.view !== 'limited' && [t.account_id, t.transfer_from_account_id, t.transfer_to_account_id].includes(id)
/** The ids of the rows dated `start` to `end` that pass `keep`, newest first (date, then id, as the API sorts). */
const expectedIds = (start: string, end: string, keep: (t: Transaction) => boolean = () => true): number[] =>
  household.transactions
    .filter((t) => dayOf(t) >= start && dayOf(t) <= end && keep(t))
    .sort((a, b) => -((a.view === 'limited' ? a.date : a.transaction_date).localeCompare(b.view === 'limited' ? b.date : b.transaction_date) || a.id - b.id))
    .map((t) => t.id)
/** The month the page opens on: the frozen clock's March 2026. */
const MARCH = ['2026-03-01', '2026-03-31'] as const
const GCASH_ID = household.accounts.find((a) => a.name === 'GCash')?.id ?? -1
const TRIP_TAG = household.tags.find((t) => t.name === 'Japan trip')

// ─── AC1 ─────────────────────────────────────────────────────────────────────────────────────────────────────

test('first transaction row is above the fold', async ({ page }, testInfo) => {
  await open(page)
  const first = await boxOf(rows(page).first())
  await viewportShot(page, 'above-the-fold')
  expect(first.y, `the first row's top (${first.y}) is at most ${FOLD[testInfo.project.name]}`).toBeLessThanOrEqual(FOLD[testInfo.project.name])
  if (testInfo.project.name === 'phone') {
    const tabBarTop = (await boxOf(page.locator('nav.fixed.bottom-0'))).y
    const inside = await rows(page).evaluateAll(
      (els, limit) => els.filter((e) => { const b = e.getBoundingClientRect(); return b.top >= 0 && b.bottom <= limit }).length,
      tabBarTop,
    )
    expect(inside, `rows fully inside the viewport above the tab bar (top ${tabBarTop})`).toBeGreaterThanOrEqual(3)
  }
})

// ─── AC2 ─────────────────────────────────────────────────────────────────────────────────────────────────────

test('the due list is always open, and leads with what is to pay', async ({ page }) => {
  await openPlans(page)
  const section = dueSection(page)
  await expect(section.getByRole('heading', { level: 2 })).toHaveText('Due list')
  await expect(section.getByRole('button', { name: /^(Show|Hide)/ })).toHaveCount(0)
  await expect(page.getByTestId('to-pay')).toHaveText(/^To pay by Mar 15/)
  const firstDue = page.getByTestId('due-panel-due').getByTestId('due-row').first()
  await expect(firstDue).toBeVisible()
  // The filters are tabs from 768 px, and one picker with the same counts on a phone.
  const names = ['Due and overdue', 'Not posted yet', 'Upcoming', 'Subscriptions', 'Installments']
  const said = onPhone(page)
    ? await section.getByTestId('due-filter').locator('option').allInnerTexts()
    : (await section.getByRole('tab').allInnerTexts()).map((text) => text.replace(/\s+(\d+)$/, ' ($1)'))
  expect(said.map((text) => text.replace(/ \(\d+\)$/, ''))).toEqual(names)
  for (const text of said) expect(text).toMatch(/ \(\d+\)$/)
  await shot(page, 'due-list')
})

test('the due list says so when nothing is left to pay', async ({ page }) => {
  const nothing = withNothingDue(household)
  expect(nothing.due.payables.length + nothing.due.card_statements_due.length + nothing.due.upcoming_this_month.length, 'nothing due').toBe(0)
  await openPlans(page, nothing)
  await expect(page.getByTestId('due-empty')).toHaveText("Nothing left to payYou're clear for now")
  await expect(page.getByTestId('to-pay-total')).toHaveText('₱0.00')
  await filterDue(page, 'installments')
  await expect(page.getByTestId('due-installments-empty')).toHaveText('No active installment plansSplit a card purchase into months and it shows here.')
  await filterDue(page, 'upcoming')
  await expect(page.getByTestId('due-upcoming-empty')).toHaveText('Nothing coming up in the next 30 days')
  await expect(page.locator('[data-testid^="kind-section-"]').first(), 'the entries are still under it').toBeVisible()
  await shot(page, 'due-list-empty')
})

// ─── STU-993 AC1 ─────────────────────────────────────────────────────────────────────────────────────────────

test('due list is in Plans', async ({ page }) => {
  const DUE_READS = ['/dashboard/due', '/budget-entries/installment-plans', '/budget-entries/post-due-installments']
  const asked: string[] = []
  page.on('request', (r) => {
    const url = new URL(r.url())
    if (url.pathname.startsWith('/api/v1/')) asked.push(url.pathname.slice('/api/v1'.length))
  })
  await open(page)
  const link = page.getByTestId('due-in-plans-link')
  await expect(link).toHaveText('Due and overdue bills are in Plans')
  await expect(link).toHaveAttribute('href', '/allocations?tab=recurring')
  await expect(dueSection(page)).toHaveCount(0)
  await page.waitForLoadState('networkidle')
  expect(asked, 'the page did ask for its own list').toContain('/transactions/')
  expect(asked.filter((path) => DUE_READS.includes(path)), 'Activity asks for nothing of the due list').toEqual([])
  await shot(page, 'due-in-plans')

  await link.click()
  await expect(page).toHaveURL(/\/allocations\?tab=recurring$/)
  await expect(dueSection(page)).toBeVisible()
  await expect.poll(() => ['/dashboard/due', '/budget-entries/installment-plans'].filter((path) => !asked.includes(path)), 'Plans asks for them').toEqual([])
})

// ─── AC4 ─────────────────────────────────────────────────────────────────────────────────────────────────────

test('filters are one toolbar row', async ({ page }) => {
  await open(page)
  const toolbar = page.getByTestId('transactions-toolbar')
  const controls = {
    search: page.getByTestId('transactions-search'),
    'month picker': page.getByTestId('transactions-month'),
    'previous month': page.getByRole('button', { name: 'View previous month' }),
    'next month': page.getByRole('button', { name: 'View next month' }),
    Filters: filtersButton(page),
  }
  const centres: Record<string, number> = {}
  for (const [name, el] of Object.entries(controls)) {
    await expect(el).toBeVisible()
    const b = await boxOf(el)
    centres[name] = b.y + b.height / 2
  }
  await shot(page, 'toolbar')
  const reference = centres.search
  for (const [name, y] of Object.entries(centres)) {
    expect(Math.abs(y - reference), `${name}'s centre y (${y}) is within 2px of the search's (${reference})`).toBeLessThanOrEqual(2)
  }
  const height = (await boxOf(toolbar)).height
  expect(height, `the toolbar's height (${height})`).toBeLessThanOrEqual(BAR_MAX)
})

// ─── AC5 ─────────────────────────────────────────────────────────────────────────────────────────────────────

test('every filter is still reachable', async ({ page }) => {
  await open(page)
  const button = filtersButton(page)
  await expect(button).toHaveAttribute('aria-expanded', 'false')
  for (const f of FILTERS) await expect(f.find(page), `${f.name} is hidden while Filters is closed`).toHaveCount(0)
  await expect(page.getByText(/^Date range:/)).toHaveCount(0)
  expect(await page.evaluate(() => document.body.textContent?.includes('→') ?? false), 'no element contains →').toBe(false)
  await shot(page, 'filters-closed')

  await button.click()
  await expect(button).toHaveAttribute('aria-expanded', 'true')
  const panel = page.locator(`#${await button.getAttribute('aria-controls')}`)
  await expect(panel).toBeVisible()
  for (const f of FILTERS) await expect(panel.locator(f.find(page)), `${f.name} shows inside the open Filters`).toBeVisible()
  await expect(page.getByText(/^Date range:/)).toHaveCount(1)
  await expect(panel.getByText(/^Date range:/)).toBeVisible()
  expect(await page.evaluate(() => document.body.textContent?.includes('→') ?? false), 'no element contains → with Filters open').toBe(false)
  await shot(page, 'filters-open')

  await button.click()
  await expect(button).toHaveAttribute('aria-expanded', 'false')
  for (const f of FILTERS) await expect(f.find(page), `${f.name} is hidden again once Filters closes`).toHaveCount(0)
  await expect(page.getByText(/^Date range:/)).toHaveCount(0)
  await shot(page, 'filters-closed-again')
})

// ─── AC6 ─────────────────────────────────────────────────────────────────────────────────────────────────────

test('the due filter is one picker at 390, as wide as the list', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'phone', 'AC6 is about the 390px phone')
  await openPlans(page)
  await expect(dueSection(page).getByRole('tab')).toHaveCount(0)
  const picker = page.getByTestId('due-filter')
  await expect(picker.locator('option')).toHaveCount(5)
  const [card, box] = [await boxOf(dueSection(page)), await boxOf(picker)]
  expect(box.height, 'a finger fits').toBeGreaterThanOrEqual(44)
  expect(box.width, 'the whole width but its margins').toBeGreaterThanOrEqual(card.width - 32)
  expect(await page.evaluate(() => document.documentElement.scrollWidth), 'the page does not scroll sideways').toBeLessThanOrEqual(PHONE_WIDTH)
  for (const name of ['upcoming', 'installments', 'due'] as const) await filterDue(page, name)
  await shot(page, 'due-picker')
})

// ─── AC7 ─────────────────────────────────────────────────────────────────────────────────────────────────────

for (const [name, only, item] of [
  ['upcoming', withOnlyUpcoming(household), (data: HouseholdData) => data.due.upcoming_occurrences.items[0].name],
  ['installments', withOnlyInstallments(household), (data: HouseholdData) => data.installmentPlans[0].name],
] as const) {
  test(`with only ${name} items the due list opens on Due and overdue, and theirs is one press away`, async ({ page }) => {
    await openPlans(page, only)
    await expect(page.getByTestId('due-panel-due').getByTestId('due-empty')).toBeVisible()
    await filterDue(page, name)
    const listed = page.getByTestId(`due-panel-${name}`).getByTestId('due-row')
    await expect(listed).toHaveCount(1)
    await expect(listed.first()).toContainText(item(only))
    await shot(page, `${name}-only`)
  })
}

// ─── AC8 ─────────────────────────────────────────────────────────────────────────────────────────────────────

interface FilterCase {
  name: string
  /** The filter's ids, newest first. */
  expected: number[]
  apply: (page: Page) => Promise<void>
  clear: (page: Page) => Promise<void>
  /** Opens Filters first. */
  panel?: boolean
}

const MARCH_IDS = expectedIds(...MARCH)
const pressIn = (page: Page, field: string, name: string | RegExp): Promise<void> =>
  page.locator(`[data-field="${field}"]`).getByRole('button', { name, exact: typeof name === 'string' }).first().click()

const CASES: readonly FilterCase[] = [
  {
    name: 'search',
    expected: expectedIds(...MARCH, (t) => describe(t).toLowerCase().includes('palengke')),
    apply: (p) => p.getByTestId('transactions-search').fill('palengke'),
    clear: (p) => p.getByTestId('transactions-search').fill(''),
  },
  {
    name: 'month navigation',
    expected: expectedIds('2026-02-01', '2026-02-28'),
    apply: (p) => p.getByRole('button', { name: 'View previous month' }).click(),
    clear: (p) => p.getByRole('button', { name: 'View next month' }).click(),
  },
  {
    name: 'accounts',
    panel: true,
    expected: expectedIds(...MARCH, (t) => touches(t, GCASH_ID)),
    apply: (p) => chooseAccount(p.locator('body'), 'filter_accounts', 'GCash'),
    clear: (p) => clearAccounts(p.locator('body'), 'filter_accounts'),
  },
  {
    name: 'transaction types',
    panel: true,
    expected: expectedIds(...MARCH, (t) => t.transaction_type === 'credit'),
    apply: (p) => p.getByRole('group', { name: 'Transaction types' }).getByRole('button', { name: 'Income', exact: true }).click(),
    clear: (p) => p.getByRole('group', { name: 'Transaction types' }).getByRole('button', { name: 'All types', exact: true }).click(),
  },
  {
    name: 'categories',
    panel: true,
    expected: expectedIds(...MARCH, (t) => categoryOf(t) === 'Groceries'),
    apply: (p) => pressIn(p, 'filter_categories', 'Groceries'),
    clear: (p) => pressIn(p, 'filter_categories', 'All categories'),
  },
  {
    name: 'entered by',
    panel: true,
    expected: expectedIds(...MARCH, (t) => t.view === 'full'),
    apply: (p) => p.getByRole('group', { name: 'Entered by' }).getByRole('button', { name: 'Only mine', exact: true }).click(),
    clear: (p) => p.getByRole('group', { name: 'Entered by' }).getByRole('button', { name: 'Everyone', exact: true }).click(),
  },
  {
    name: 'tag',
    panel: true,
    expected: expectedIds(...MARCH, (t) => t.view !== 'limited' && t.tags.some((tag) => tag.id === TRIP_TAG?.id)),
    apply: async (p) => void (await p.getByTestId('tag-filter').selectOption({ label: TRIP_TAG?.name ?? '' })),
    clear: async (p) => void (await p.getByTestId('tag-filter').selectOption({ label: 'All tags' })),
  },
  {
    name: 'custom date range',
    panel: true,
    expected: expectedIds('2026-03-05', '2026-03-07'),
    apply: async (p) => {
      await p.getByLabel('Custom start date').fill('2026-03-05')
      await p.getByLabel('Custom end date').fill('2026-03-07')
    },
    clear: (p) => p.getByRole('button', { name: 'Reset filters', exact: true }).click(),
  },
]

for (const c of CASES) {
  test(`transaction filters and add action retain their behavior: ${c.name}`, async ({ page }) => {
    await open(page)
    expect(c.expected.length, `${c.name}: the fixture tells this filter's rows apart`).toBeGreaterThan(0)
    expect(c.expected, `${c.name}: the fixture tells this filter's rows apart`).not.toEqual(MARCH_IDS)
    await expect.poll(() => listedIds(page), 'the month opens with March, newest first').toEqual(MARCH_IDS)
    if (c.panel) await filtersButton(page).click()
    await c.apply(page)
    await expect.poll(() => listedIds(page), `${c.name}: the rows it keeps, in the list's order`).toEqual(c.expected)
    await shot(page, `filter-${c.name.replace(/\s+/g, '-')}`)
    await c.clear(page)
    await expect.poll(() => listedIds(page), `${c.name}: clearing it restores the original list`).toEqual(MARCH_IDS)
  })
}

test('transaction filters and add action retain their behavior: no match', async ({ page }) => {
  await open(page)
  await page.getByTestId('transactions-search').fill('no such purchase')
  await expect(page.getByText('No transactions found')).toBeVisible()
  expect(await rows(page).count(), 'a search that matches nothing lists no rows').toBe(0)
  await shot(page, 'filter-no-match')
  await page.getByTestId('transactions-search').fill('')
  await expect.poll(() => listedIds(page), 'clearing the search restores the original list').toEqual(MARCH_IDS)
})

test('transaction filters and add action retain their behavior: add transaction', async ({ page }) => {
  await open(page)
  await expect(page.getByTestId('page-header').getByRole('button', { name: /^Add/ }), 'the header leaves adding to the bar').toHaveCount(0)
  expect(await page.locator('main [data-variant="primary"]:visible').count(), 'no primary competes with Add').toBe(0)
  await addButton(page).click()
  await expect(page.getByRole('heading', { name: 'Add transaction' })).toBeVisible()
  await expect(page.locator('#transaction-amount')).toBeVisible()
  await shot(page, 'add-transaction')
})
