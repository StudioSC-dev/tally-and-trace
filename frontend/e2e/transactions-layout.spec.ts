// STU-687: on Activity the list leads; its controls are one toolbar row and every other filter opens in a window
// (STU-996), where a phone has Month and Year too and the search a line of its own. The due
// list is on Plans (STU-993): a one-line banner (count and most urgent item, with an expand control), absent only when
// all five of its tabs are empty. Activity has one line that leads there. The API is
// faked in the browser with the shared household fixture; there is no backend.
import fs from 'node:fs'
import path from 'node:path'
import { expect, test } from '@playwright/test'
import type { Locator, Page, Route } from '@playwright/test'
import type { FullTransaction, PayableOrEvent, RecordPermissions, ScheduledList, Transaction, TransactionSummary, UpcomingOccurrence } from '@tally-trace/shared'
import { chooseAccount, clearAccounts } from './support/accountSelect'
import { bill, DOLLARS, expense, FACTS, holdReads, limited, LIMITED_FACTS, linesOf, listRows, LONG_NAME, move, openActivity, rowById, withBills, withDollarAccount, withRows } from './support/activity'
import { addButton, endMoves } from './support/add'
import { colouredTexts, contrast, fadedOver } from './support/contrast'
import { amountBox, descriptionBox, entryForm, saveButton } from './support/entryForm'
import { DETAILS, detailsCase, mockEntries, only, openDetails, READ_ONLY, readDetails } from './support/entryDetails'
import { emptyHousehold, household, HOUSEHOLD_NOW, mockHousehold, viewerEmptyHousehold, withNothingDue, withOnlyInstallments, withOnlyUpcoming } from './support/fixtures/household'
import type { HouseholdData } from './support/fixtures/household'
import { addRoutes, apiRoute, errorRoute, queryRoute } from './support/mockApi'
import { chooseIn, expectRows, rowWords } from './support/select'
import { shot } from './support/shot'
import { detailsWindow, filterDue, gotoDue, onPhone } from './support/transactions'
import { chooseTag, showsTag, tagField } from './support/tagFilter'

/** The first list row's highest allowed top, per project (AC1; 882 and 614 before this change). */
const FOLD: Record<string, number> = { phone: 460, desktop: 420 }
/** The tallest one row of the toolbar may be (AC4). */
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
  { name: 'tag', find: tagField },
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

const rows = (page: Page): Locator => page.locator('main [data-testid="row"][data-transaction-id]')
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
const MARCH_IDS = expectedIds(...MARCH)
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
  // The filter's own label on a phone is "Show", and its field opens a list.
  await expect(section.getByRole('button', { name: /^(Show|Hide)/ }).and(page.locator(':not([data-select])'))).toHaveCount(0)
  await expect(page.getByTestId('to-pay')).toHaveText(/^To pay by Mar 15/)
  const firstDue = page.getByTestId('due-panel-due').getByTestId('due-row').first()
  await expect(firstDue).toBeVisible()
  // The filters are tabs from 768 px, and one picker with the same counts on a phone.
  const names = ['Due and overdue', 'Not posted yet', 'Upcoming', 'Subscriptions', 'Installments']
  const said = onPhone(page)
    ? await rowWords(section.getByTestId('due-filter'))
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
  await expect(link).toHaveText('See due list')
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
  const [searchLine, rest] = [centres.search, Object.entries(centres).filter(([name]) => name !== 'search')]
  // On a phone the search has a line of its own (STU-996), and the rest is one row under it.
  const reference = onPhone(page) ? centres.Filters : searchLine
  for (const [name, y] of rest) expect(Math.abs(y - reference), `${name}'s centre y (${y}) is within 2px of its row's (${reference})`).toBeLessThanOrEqual(2)
  const [box, field] = [await boxOf(toolbar), await boxOf(controls.search)]
  if (onPhone(page)) {
    expect(field.width, 'the search is as wide as the toolbar').toBeCloseTo(box.width, 0)
    expect(field.y + field.height, 'and above the rest').toBeLessThanOrEqual((await boxOf(controls.Filters)).y)
  }
  expect(box.height, `the toolbar's height (${box.height})`).toBeLessThanOrEqual(onPhone(page) ? 2 * BAR_MAX : BAR_MAX)
})

// STU-1038: the month's and the year's arrows have the height of the buttons beside them.
test('arrows are as tall as Filters', async ({ page }) => {
  const phone = onPhone(page)
  if (phone) await page.setViewportSize({ width: 360, height: 740 })
  await open(page)
  const arrows = (period: 'month' | 'year'): Locator[] =>
    ['previous', 'next'].map((way) => page.getByRole('button', { name: `View ${way} ${period}` }))
  if (phone) {
    for (const arrow of arrows('month')) {
      const { width, height } = await boxOf(arrow)
      expect({ width, height }).toEqual({ width: 44, height: 44 })
    }
    return
  }
  for (const width of [768, 1440]) {
    await page.setViewportSize({ width, height: 900 })
    for (const period of ['month', 'year'] as const) {
      await page.getByTestId(`period-${period}`).click()
      await expect(arrows(period)[1], `the next ${period} is not there yet`).toBeDisabled()
      const filters = await boxOf(filtersButton(page))
      for (const [i, arrow] of arrows(period).entries()) {
        const box = await boxOf(arrow)
        const where = `${period} arrow ${i + 1} at ${width}px`
        expect(Math.abs(box.height - filters.height), `${where}: height ${box.height}, Filters ${filters.height}`).toBeLessThanOrEqual(0.5)
        expect(Math.abs(box.y - filters.y), `${where}: top ${box.y}, Filters ${filters.y}`).toBeLessThanOrEqual(0.5)
        expect(Math.abs(box.y + box.height - (filters.y + filters.height)), `${where}: bottom`).toBeLessThanOrEqual(0.5)
      }
    }
  }
})

// ─── AC5 ─────────────────────────────────────────────────────────────────────────────────────────────────────

test('every filter is still reachable', async ({ page }) => {
  await open(page)
  // A finger on a phone, as a real one has: a mouse stays where it pressed, and once Filters closes that is over a link in
  // the bar, whose page is then fetched ahead.
  const press = (el: Locator): Promise<void> => (onPhone(page) ? el.tap() : el.click())
  const button = filtersButton(page)
  await expect(button).toHaveAttribute('aria-expanded', 'false')
  for (const f of FILTERS) await expect(f.find(page), `${f.name} is hidden while Filters is closed`).toHaveCount(0)
  await expect(page.getByText(/^Date range:/)).toHaveCount(0)
  expect(await page.evaluate(() => document.body.textContent?.includes('→') ?? false), 'no element contains →').toBe(false)
  await shot(page, 'filters-closed')

  await press(button)
  await expect(button).toHaveAttribute('aria-expanded', 'true')
  const panel = page.getByRole('dialog', { name: 'Filters' })
  await expect(panel).toBeVisible()
  for (const f of FILTERS) await expect(panel.locator(f.find(page)), `${f.name} shows inside the open Filters`).toBeVisible()
  await expect(panel.getByTestId('transactions-period')).toHaveCount(onPhone(page) ? 1 : 0)
  await expect(page.getByText(/^Date range:/)).toHaveCount(1)
  await expect(panel.getByText(/^Date range:/)).toBeVisible()
  expect(await page.evaluate(() => document.body.textContent?.includes('→') ?? false), 'no element contains → with Filters open').toBe(false)
  await shot(page, 'filters-open')

  // A choice applies at once, behind the window, and is in the address.
  const asked: string[] = []
  page.on('request', (r) => asked.push(new URL(r.url()).pathname + new URL(r.url()).search))
  await press(panel.getByRole('group', { name: 'Entered by' }).getByRole('button', { name: 'Only mine', exact: true }))
  await expect.poll(() => listedIds(page)).toEqual(expectedIds(...MARCH, (t) => t.view === 'full'))
  await chooseTag(page, TRIP_TAG?.name ?? '')
  const chosen = expectedIds(...MARCH, (t) => t.view === 'full' && t.tags.some((tag) => tag.id === TRIP_TAG?.id))
  await expect.poll(() => listedIds(page)).toEqual(chosen)
  expect(chosen.length).toBeGreaterThan(0)
  expect(asked.filter((path) => path.startsWith('/api/v1/transactions/?')).map((path) => [...new URLSearchParams(path.split('?')[1])].filter(([name]) => ['entered_by', 'tag'].includes(name)).join(' '))).toEqual(['entered_by,me', `entered_by,me tag,${TRIP_TAG?.id}`])
  const address = page.url()
  expect([...new URL(address).searchParams]).toEqual([['by', 'me'], ['tag', String(TRIP_TAG?.id)]])
  await expect(panel.getByRole('link', { name: 'View summary', exact: true })).toHaveAttribute('href', `/tags/${TRIP_TAG?.id}`)

  // "Show results" only closes it.
  await page.waitForLoadState('networkidle')
  // The tag was chosen with the mouse, which would be left over a link in the bar once Filters closes. The corner has none.
  await page.mouse.move(0, 0)
  asked.length = 0
  await press(panel.getByRole('button', { name: 'Show results', exact: true }))
  await expect(button).toHaveAttribute('aria-expanded', 'false')
  await expect(button).toBeFocused()
  for (const f of FILTERS) await expect(f.find(page), `${f.name} is hidden again once Filters closes`).toHaveCount(0)
  await page.waitForLoadState('networkidle')
  expect(asked, 'and sends nothing').toEqual([])
  expect(page.url()).toBe(address)
  expect(await listedIds(page)).toEqual(chosen)

  // The choices are still there after a reload and Back.
  await page.route(`**/api/v1/tags/${TRIP_TAG?.id}/summary*`, (route) => route.fulfill({ status: 404, json: { detail: 'Not found' } }))
  const kept = async (): Promise<void> => {
    await expect.poll(() => listedIds(page)).toEqual(chosen)
    await filtersButton(page).click()
    await showsTag(page, TRIP_TAG?.name ?? '')
    await expect(panel.getByRole('button', { name: 'Only mine', exact: true })).toHaveAttribute('aria-pressed', 'true')
  }
  await page.reload()
  await kept()
  await panel.getByRole('link', { name: 'View summary', exact: true }).click()
  await expect(page).toHaveURL(new RegExp(`/tags/${TRIP_TAG?.id}$`))
  // The address changes before the next page is drawn, and until then this one is still open.
  await expect(panel).toHaveCount(0)
  await page.goBack()
  await kept()
  await panel.getByRole('button', { name: 'Show results', exact: true }).click()

  // The row of active filters keeps its buttons.
  const active = page.getByTestId('transactions-list-card').locator('[aria-label="Active filters"]')
  await active.getByRole('button', { name: 'Remove the Only mine filter', exact: true }).click()
  await expect.poll(() => new URL(page.url()).search).toBe(`?tag=${TRIP_TAG?.id}`)
  await active.getByRole('button', { name: 'Reset filters', exact: true }).click()
  await expect.poll(() => listedIds(page)).toEqual(MARCH_IDS)
  expect(new URL(page.url()).search).toBe('')
  await shot(page, 'filters-closed-again')
})

// ─── AC6 ─────────────────────────────────────────────────────────────────────────────────────────────────────

test('the due filter is one picker at 390, as wide as the list', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'phone', 'AC6 is about the 390px phone')
  await openPlans(page)
  await expect(dueSection(page).getByRole('tab')).toHaveCount(0)
  const picker = page.getByTestId('due-filter')
  await expectRows(picker, [/./, /./, /./, /./, /./])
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
    apply: (p) => chooseTag(p, TRIP_TAG?.name ?? ''),
    clear: (p) => chooseTag(p, null),
  },
  {
    name: 'custom date range',
    panel: true,
    expected: expectedIds('2026-03-05', '2026-03-07'),
    apply: async (p) => {
      await p.getByLabel('Custom start date').fill('2026-03-05')
      await p.getByLabel('Custom end date').fill('2026-03-07')
    },
    clear: (p) => p.getByTestId('transactions-filters').getByRole('button', { name: 'Reset filters', exact: true }).click(),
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
  await expect(page.getByText('No match for “no such purchase”')).toBeVisible()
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
  await expect(page.getByRole('heading', { name: 'Add entry' })).toBeVisible()
  await expect(page.locator('#transaction-amount')).toBeVisible()
  await shot(page, 'add-transaction')
})

// ─── The list (STU-996) ─────────────────────────────────────────────────────────────────────────

const ALL_FACTS = [...FACTS, ...LIMITED_FACTS]
const PAGE_ROWS = ALL_FACTS.map((fact) => fact.row)
const setWidth = (page: Page, width: number): Promise<void> => page.setViewportSize({ width, height: 900 })
/** Opens Activity on `transactions` and waits until every read has been answered. */
async function openWith(page: Page, transactions: Transaction[], address = '/transactions'): Promise<void> {
  await mockHousehold(page, withRows(transactions))
  await openActivity(page, address)
  await expect(listRows(page).first()).toBeVisible()
  await page.waitForLoadState('networkidle')
  await page.evaluate(() => document.fonts.ready)
}
/** Goes to a page of the menu, within the app. */
async function goTo(page: Page, name: string): Promise<void> {
  await page.getByRole('link', { name, exact: true }).filter({ visible: true }).first().click()
  await expect(page.getByRole('heading', { level: 1, name, exact: true })).toBeVisible()
}
/** What sticks out of the page or is cut: the page itself, and every amount. */
const cutAmounts = (page: Page): Promise<string[]> =>
  page.evaluate(() => {
    const wide = document.documentElement.clientWidth
    const problems = document.documentElement.scrollWidth > wide ? [`the page is ${document.documentElement.scrollWidth}px wide`] : []
    for (const amount of document.querySelectorAll<HTMLElement>('main [data-testid="row-amount"], main [data-fact="original"], main [data-fact="projected"]')) {
      const box = amount.getBoundingClientRect()
      const lines = new Set([...amount.getClientRects()].map((one) => Math.round(one.top))).size
      const sheet = amount.closest('[data-testid="list-sheet"]')!.getBoundingClientRect()
      if (lines !== 1 || amount.scrollWidth > Math.ceil(box.width) || box.right > sheet.right || box.left < sheet.left || box.width === 0) problems.push(amount.innerText)
      // Nothing lies over it: what is drawn at both its ends is the amount or its row's own button.
      for (const x of [box.left + 1, box.right - 1]) {
        amount.scrollIntoView({ block: 'center', behavior: 'instant' })
        const at = document.elementFromPoint(x, amount.getBoundingClientRect().top + box.height / 2)
        if (at !== amount && at?.closest('[data-testid="row"]') !== amount.closest('[data-testid="row"]')) problems.push(`${amount.innerText} is covered by ${at?.outerHTML.slice(0, 120)}`)
      }
    }
    return problems
  })

for (const width of [768, 1440]) {
  test(`table on desktop: ${width}`, async ({ page }) => {
    await setWidth(page, width)
    await openWith(page, PAGE_ROWS)
    const table = page.getByRole('table', { name: 'Transactions' })
    await expect(table.getByRole('columnheader')).toHaveText(['Date', 'What', 'Account', 'Category', 'Amount'])
    await expect(table.getByTestId('row')).toHaveCount(ALL_FACTS.length)
    await expect(page.getByTestId('day')).toHaveCount(0)
    for (const { row, date, what, account, category, amount } of ALL_FACTS) {
      const said: string[] = []
      for (const cell of await rowById(page, row.id).getByRole('cell').all()) said.push(await linesOf(cell))
      // The narrow table has no room for a tag beside these names: it is one of the "+1".
      expect.soft(said, what).toEqual([date, width === 768 ? what.replace('Household', '+1') : what, account, category, amount])
    }
    expect(await cutAmounts(page)).toEqual([])
    // Each cell stands under its heading.
    const lefts = (cells: Locator): Promise<number[]> => cells.evaluateAll((all) => all.map((cell) => Math.round(cell.getBoundingClientRect().left)))
    expect(await lefts(rowById(page, PAGE_ROWS[0].id).getByRole('cell'))).toEqual(await lefts(table.getByRole('columnheader')))
    await shot(page, `table-${width}`)
  })
}

/** How far a second line's first "·" is from what it follows, in px. */
const spaceBeforeDot = (second: Locator): Promise<number> =>
  second.evaluate((line) => {
    const accounts = line.querySelector('[data-row-accounts]')
    const words = document.createTreeWalker(accounts?.nextElementSibling ?? line, NodeFilter.SHOW_TEXT)
    for (let node = words.nextNode(); node; node = words.nextNode()) {
      const at = (node.textContent ?? '').indexOf('·')
      if (at === -1) continue
      const dot = document.createRange()
      dot.setStart(node, at)
      dot.setEnd(node, at + 1)
      return dot.getBoundingClientRect().left - (accounts?.getBoundingClientRect().right ?? 0)
    }
    return 0
  })

test('rows on a phone', async ({ page }) => {
  await setWidth(page, 360)
  await openWith(page, PAGE_ROWS)
  await expect(page.getByRole('table')).toHaveCount(0)
  for (const { row, phone, amount } of ALL_FACTS) {
    const at = rowById(page, row.id)
    const second = at.getByTestId('row-meta')
    expect.soft([await linesOf(at.locator('[data-row-title]').locator('..')), await linesOf(second), await linesOf(at.getByTestId('row-amount'))]).toEqual([phone.first, phone.second, amount.split(' | ')[0]])
    expect.soft((await second.boundingBox())?.height, `${phone.first}: the second line is one line`).toBeLessThanOrEqual(20)
    expect.soft(await spaceBeforeDot(second), `${phone.first}: the words after the account stand apart from it`).toBeGreaterThan(2)
    expect.soft(await at.evaluate((el) => el.scrollWidth <= el.clientWidth), phone.first).toBe(true)
  }
  // What only the details have.
  await expect(listRows(page).filter({ hasText: /Original|Projected|Reconciled|Posted|Monthly/ })).toHaveCount(0)
  expect(await cutAmounts(page)).toEqual([])
  await shot(page, 'rows-360')
})

test('table on desktop, rows on a phone: the pager, a row and its button', async ({ page }) => {
  const many = Array.from({ length: 60 }, (_, i) => expense(9700 + i, i < 40 ? '2026-03-11' : '2026-03-10', `Fare ${i}`))
  await openWith(page, many)
  const pager = page.getByTestId('transactions-pager')
  for (const width of [360, 1440]) {
    await setWidth(page, width)
    await expect(listRows(page)).toHaveCount(25)
    await expect(pager).toContainText('1–25 of 60')
    await pager.getByRole('button', { name: 'Next', exact: true }).click()
    await expect(pager).toContainText('26–50 of 60')
    await expect(listRows(page)).toHaveCount(25)
    await chooseIn(pager.getByLabel('Per page'), '50')
    await expect(pager).toContainText('1–50 of 60')
    await expectRows(pager.getByLabel('Per page'), ['25', '50', '100'])
    await expect(listRows(page)).toHaveCount(50)
    await chooseIn(pager.getByLabel('Per page'), '25')
    // The whole row opens it, by the one button that has its name and says its type.
    const row = listRows(page).first()
    await expect(row.getByRole('button')).toHaveCount(1)
    await expect(row.getByRole('button', { name: await row.locator('[data-row-title]').innerText(), exact: true })).toHaveAccessibleDescription('Expense')
    await row.scrollIntoViewIfNeeded()
    const box = await boxOf(row)
    await page.mouse.click(box.x + box.width - 4, box.y + box.height / 2)
    await expect(page.locator('.modal-backdrop')).toHaveCount(1)
    await page.keyboard.press('Escape')
    await expect(page.locator('.modal-backdrop')).toHaveCount(0)
  }
})

// ─── Nothing is faded ───────────────────────────────────────────────────────────────────────────

test('no faded rows', async ({ page }) => {
  await openWith(page, PAGE_ROWS)
  // The saves are never answered in this test.
  await page.route('**/api/v1/transactions/*', (route) => (route.request().method() === 'GET' ? route.fallback() : undefined))
  const [deleted, saved] = [rowById(page, FACTS[5].row.id), rowById(page, FACTS[4].row.id)]
  await deleted.getByRole('button').click()
  await page.locator('.modal-backdrop').getByRole('button', { name: 'Delete transaction' }).click()
  await page.getByRole('alertdialog').getByRole('button', { name: 'Delete transaction', exact: true }).click()
  await expect(deleted.getByTestId('row-saving')).toHaveText('Deleting…')
  await saved.getByRole('button').click()
  await page.locator('.modal-backdrop').getByRole('button', { name: 'Edit transaction' }).click()
  await page.locator('#transaction-amount').fill('101')
  await page.locator('.modal-backdrop').getByRole('button', { name: 'Save', exact: true }).click()
  await expect(saved.getByTestId('row-saving')).toHaveText('Saving…')
  await expect(page.locator('.modal-backdrop')).toHaveCount(0)

  // Neither opens anything, by a press or a key.
  for (const row of [deleted, saved]) {
    const box = await boxOf(row)
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2)
    // A press opens within its own event, so one that opened something shows here.
    expect(await page.locator('.modal-backdrop').count(), 'after a press').toBe(0)
    await expect(row.getByRole('button')).toHaveAttribute('aria-disabled', 'true')
    await row.getByRole('button').press('Enter')
    expect(await page.locator('.modal-backdrop').count(), 'after a key').toBe(0)
  }
  await rowById(page, FACTS[6].row.id).getByRole('button').click()
  await expect(page.locator('.modal-backdrop'), 'the row pressed last is the only one open').toHaveCount(1)
  await expect(page.locator('.modal-backdrop')).toContainText(LONG_NAME)
  await page.keyboard.press('Escape')
  await expect(page.locator('.modal-backdrop')).toHaveCount(0)

  // The list is read again as well: away and back, with its reply held.
  const { replies, open: letAll } = await holdReads(page, (asked) => asked === '/transactions/')
  await goTo(page, 'Accounts')
  await goTo(page, 'Activity')
  await expect.poll(() => replies.length).toBeGreaterThan(0)
  const status = page.getByTestId('transactions-list-card').getByRole('status').filter({ hasText: 'Updating...' })
  await expect(status).toBeVisible()
  await page.mouse.move(0, 0)
  for (const theme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: theme })
    await endMoves(page)
    const updating = (await colouredTexts(status.locator('..'))).filter((text) => text.text.includes('Updating...'))
    expect.soft(await fadedOver(status), theme).toEqual([])
    for (const part of await listRows(page).all()) {
      expect.soft(await fadedOver(part), theme).toEqual([])
      const texts = [...updating, ...(await colouredTexts(part))]
      expect(texts.length).toBeGreaterThan(updating.length)
      expect.soft(texts.filter((text) => contrast(text.colour, text.behind) < 4.5), `${theme}: text of low contrast`).toEqual([])
    }
    expect(updating).toHaveLength(1)
    await shot(page, `not-faded-${theme}`)
  }
  letAll()
  await expect(status).toHaveCount(0)
})

// ─── Days and their totals ──────────────────────────────────────────────────────────────────────

/** The days as they stand at one moment: the name, the total or none, and how many rows are under it. */
const daysOn = (page: Page): Promise<[string, string | null, number][]> =>
  page.getByTestId('day').evaluateAll((days) =>
    days.map((day): [string, string | null, number] => [
      day.querySelector('h2')?.innerText ?? '',
      day.querySelector<HTMLElement>('[data-testid="day-total"]')?.innerText.replace(/\s*\n\s*/g, ' ') ?? null,
      day.querySelectorAll('[data-testid="row"]').length,
    ]),
  )
const TOTALS_NOTE = 'Day totals add up the posted income and expenses listed. Transfers aren\'t counted.'

test('days on a phone', async ({ page }) => {
  await setWidth(page, 360)
  const income = { transaction_type: 'credit', category_id: undefined } as const
  const rowsByDay = [
    expense(9801, '2026-03-12', 'Coffee', { amount: 0.1 }),
    expense(9802, '2026-03-12', 'Milk', { amount: 0.2 }),
    move(9803, '2026-03-12', 'Savings move', { transfer_fee: 25 }),
    expense(9804, '2026-03-11', 'Refund', { ...income, amount: 500 }),
    expense(9805, '2026-03-11', 'Not posted', { is_posted: false, amount: 90 }),
    expense(9806, '2026-03-10', 'Sold', { ...income, amount: 75.5 }),
    expense(9807, '2026-03-10', 'Bought', { amount: 75.5 }),
    expense(9808, '2026-03-09', 'Kindle', { amount: 12.5, currency: 'USD', account_id: DOLLARS }),
    expense(9809, '2026-03-09', 'Dinner', { amount: 1250 }),
    move(9810, '2026-03-08', 'Only a move'),
    limited(9811, '2026-03-07', 'Shared taxi'),
  ]
  const last = expense(9812, '2025-12-31', 'New year fireworks', { amount: 40 })
  const data = withDollarAccount(withRows([...rowsByDay, last]))
  await mockHousehold(page, data)
  await openActivity(page)
  const expected: [string, string | null, number][] = [
    ['Today', '−₱0.30', 3],
    ['Yesterday', '+₱500.00', 2],
    ['Mar 10', '₱0.00', 2],
    ['Mar 9', '−₱1,250.00 −$12.50', 2],
    ['Mar 8', null, 1],
    ['Mar 7', '−₱320.00', 1],
  ]
  await expect.poll(() => daysOn(page)).toEqual(expected)
  await expect(page.getByText(TOTALS_NOTE, { exact: true })).toBeVisible()
  await shot(page, 'days-360')

  // A filtered list's totals are those of what it lists.
  await page.getByTestId('transactions-search').fill('Coffee')
  await expect.poll(() => daysOn(page)).toEqual([['Today', '−₱0.10', 1]])
  await page.getByTestId('transactions-search').fill('')
  await expect.poll(() => daysOn(page)).toEqual(expected)
  // Another year's day says its year.
  await openActivity(page, '/transactions?month=2025-12')
  await expect.poll(() => daysOn(page)).toEqual([['Dec 31, 2025', '−₱40.00', 1]])
  // From 768 px there are neither days nor totals.
  await setWidth(page, 768)
  await expect(page.getByRole('table', { name: 'Transactions' }).getByTestId('row')).toHaveCount(1)
  await expect(page.getByTestId('day')).toHaveCount(0)
  await expect(page.getByTestId('day-total')).toHaveCount(0)
  await expect(page.getByText(/Day totals/)).toHaveCount(0)
})

test('days on a phone: a row being saved, refused or deleted', async ({ page }) => {
  await setWidth(page, 360)
  await openWith(page, [expense(9821, '2026-03-12', 'Coffee', { amount: 60 }), expense(9822, '2026-03-12', 'Bread', { amount: 40 }), expense(9823, '2026-03-11', 'Fare', { amount: 15 })])
  // A new entry's save is held, then refused.
  let refuse: () => void = () => undefined
  const held = new Promise<void>((go) => (refuse = go))
  await page.route('**/api/v1/transactions/', async (route) => {
    if (route.request().method() !== 'POST') return route.fallback()
    await held
    await route.fulfill({ status: 400, json: { detail: 'Made-up refusal' } })
  })
  await addButton(page).click()
  const form = page.locator('form').filter({ has: page.getByRole('button', { name: 'Save', exact: true }) })
  await form.locator('#transaction-description').fill('Lunch')
  await chooseAccount(form, 'account_id', 'Cash on hand')
  await form.locator('#transaction-amount').fill('777')
  await form.getByRole('button', { name: 'Save', exact: true }).click()
  const pending = listRows(page).filter({ hasText: 'Lunch' })
  await expect(pending.getByTestId('row-saving')).toHaveText('Saving…')
  await expect(page.locator('.modal-backdrop')).toHaveCount(0)
  const days = [['Today', '−₱100.00', 3], ['Yesterday', '−₱15.00', 1]]
  expect(await daysOn(page), 'a new entry counts once it is there').toEqual(days)
  const names = (): Promise<string[]> => listRows(page).locator('[data-row-title]').allInnerTexts()
  const order = ['Bread', 'Coffee', 'Lunch', 'Fare']
  expect(await names()).toEqual(order)
  refuse()
  await expect(pending).toHaveAttribute('data-state', 'failed')
  await expect(pending.getByTestId('row-saving')).toHaveCount(0)
  await expect(pending).toContainText('Not saved, tap to edit')
  await expect(pending.getByTestId('row-amount')).toHaveText('₱777.00')
  expect(await names(), 'a refused entry stays where it stood').toEqual(order)
  expect(await daysOn(page), 'and counts for nothing').toEqual(days)

  // A delete is never answered.
  await page.route('**/api/v1/transactions/*', (route) => (route.request().method() === 'DELETE' ? undefined : route.fallback()))
  await rowById(page, 9821).getByRole('button').click()
  await page.locator('.modal-backdrop').getByRole('button', { name: 'Delete transaction' }).click()
  await page.getByRole('alertdialog').getByRole('button', { name: 'Delete transaction', exact: true }).click()
  await expect(rowById(page, 9821).getByTestId('row-saving')).toHaveText('Deleting…')
  expect(await daysOn(page), 'a row being deleted counts until it is gone').toEqual(days)
})

test('no total for part of a day', async ({ page }) => {
  await setWidth(page, 360)
  // 30 rows on the 11th, 25 on the 10th and 3 on the 9th: pages of 25 cut the 11th and the 10th.
  const at = (i: number): string => (i < 30 ? '2026-03-11' : i < 55 ? '2026-03-10' : '2026-03-09')
  await openWith(page, [expense(9999, '2026-03-12', 'Today only', { amount: 5 }), ...Array.from({ length: 58 }, (_, i) => expense(9900 - i, at(i), `Fare ${i}`, { amount: 1 }))])
  const next = page.getByTestId('transactions-pager').getByRole('button', { name: 'Next', exact: true })
  await expect.poll(() => daysOn(page)).toEqual([['Today', '−₱5.00', 1], ['Yesterday', null, 24]])
  await next.click()
  await expect.poll(() => daysOn(page)).toEqual([['Yesterday', null, 6], ['Mar 10', null, 19]])
  await next.click()
  await expect.poll(() => daysOn(page)).toEqual([['Mar 10', null, 6], ['Mar 9', '−₱3.00', 3]])
  // One page for all of them: every day is whole.
  await chooseIn(page.getByTestId('transactions-pager').getByLabel('Per page'), '100')
  await expect.poll(() => daysOn(page)).toEqual([['Today', '−₱5.00', 1], ['Yesterday', '−₱30.00', 30], ['Mar 10', '−₱25.00', 25], ['Mar 9', '−₱3.00', 3]])
  await setWidth(page, 1440)
  await expect(page.getByRole('table', { name: 'Transactions' })).toBeVisible()
  await expect(page.getByTestId('day-total')).toHaveCount(0)
  await expect(page.getByText(/Day totals/)).toHaveCount(0)
})

// ─── The line about bills ───────────────────────────────────────────────────────────────────────

const PLAIN_LINE = 'Due and overdue bills are in Plans'
const [TODAY_BILL, SOON_BILL, LATER_BILL, LATE_BILL] = [bill('Water', '2026-03-12'), bill('Power', '2026-03-15'), bill('Phone', '2026-03-16'), bill('Internet', '2026-03-02', true)]
const LIMITED_BILL: PayableOrEvent = {
  view: 'limited', public_id: 'made-up', date: '2026-03-13', original_date: null, overdue: false, display_name: 'Shared rent', face_amount: 900, cash_delta: -900, currency: 'PHP', account: null, kind: 'expense',
}
const billsLine = (page: Page): Locator => page.getByTestId('bills-line')
/** The line's words, whether it warns, and where it leads. */
const billsLineOf = async (page: Page): Promise<[string, string, string | null]> => [
  await page.getByTestId('bills-line-text').innerText(),
  (await billsLine(page).getAttribute('data-counted')) ?? '',
  await billsLine(page).getByRole('link', { name: 'See due list', exact: true }).getAttribute('href'),
]
const DUE_LINK = '/allocations?tab=recurring'
/** The boxes of what stands on the page around the line. */
const boxesOn = (page: Page): Promise<number[][]> =>
  page.locator('[data-testid="page-header"], [data-testid="bills-line"], [data-testid="due-in-plans-link"], [data-testid="transactions-toolbar"], main [data-testid="row"], [data-testid="transactions-pager"]').evaluateAll((all) =>
    all.map((one) => {
      const box = one.getBoundingClientRect()
      return [box.x, box.y + window.scrollY, box.width, box.height]
    }),
  )

const BILL_CASES: readonly [string, PayableOrEvent[], string | null][] = [
  ['both kinds', [LATE_BILL, bill('Old', '2026-02-02', true), TODAY_BILL, SOON_BILL, LATER_BILL, LIMITED_BILL], '3 due soon, 2 overdue'],
  ['due soon only', [TODAY_BILL, LATER_BILL], '1 due soon'],
  ['overdue only', [LATE_BILL, LATER_BILL], '1 overdue'],
  ['none', [], null],
  ['only later ones', [LATER_BILL], null],
]
for (const [name, payables, said] of BILL_CASES) {
  test(`due soon links to Plans: ${name}`, async ({ page }) => {
    const asked: string[] = []
    page.on('request', (request) => {
      if (request.url().includes('/dashboard/snapshot')) asked.push(new URL(request.url()).search)
    })
    await mockHousehold(page, withBills(household, payables))
    await openActivity(page, `/transactions?tag=${TRIP_TAG?.id}`)
    await expect(listRows(page).first()).toBeVisible()
    await page.waitForLoadState('networkidle')
    const expected = [said ?? PLAIN_LINE, String(said !== null), DUE_LINK]
    await expect.poll(() => billsLineOf(page)).toEqual(expected)
    expect(asked, 'asked once, without the tag').toEqual([''])
    const searched = page.waitForResponse((response) => new URL(response.url()).searchParams.get('search') === 'Ramen')
    await page.getByTestId('transactions-search').fill('Ramen')
    await searched
    await expect(page.getByTestId('transactions-empty')).toContainText('No match for “Ramen”')
    expect(await billsLineOf(page), 'a search and a tag leave it as it is').toEqual(expected)
    expect(asked).toEqual([''])
    await billsLine(page).getByRole('link').click()
    await expect(page).toHaveURL(/\/allocations\?tab=recurring$/)
  })
}

test('due soon links to Plans: its reply is held, and moves nothing', async ({ page }) => {
  await mockHousehold(page, withBills(household, [LATE_BILL, TODAY_BILL]))
  const { replies, open: letAll } = await holdReads(page, (asked) => asked === '/dashboard/snapshot')
  await openActivity(page)
  await expect(listRows(page)).toHaveCount(MARCH_IDS.length)
  await expect(billsLine(page)).toBeVisible()
  await page.evaluate(() => document.fonts.ready)
  await expect.poll(() => replies.length).toBe(1)
  expect(await billsLineOf(page)).toEqual([PLAIN_LINE, 'false', DUE_LINK])
  const before = await boxesOn(page)
  letAll()
  await expect(page.getByTestId('bills-line-text')).toHaveText('1 due soon, 1 overdue')
  expect(await boxesOn(page), 'every part stands where it stood').toEqual(before)
  await shot(page, 'bills-line')
})

test('due soon links to Plans: its read fails', async ({ page }) => {
  await mockHousehold(page, withBills(household, [LATE_BILL]))
  await addRoutes(page, [errorRoute('GET', '/dashboard/snapshot', 500, 'Internal Server Error')])
  const answered = page.waitForResponse((response) => response.url().includes('/dashboard/snapshot'))
  await openActivity(page)
  expect((await answered).status()).toBe(500)
  await expect(listRows(page)).toHaveCount(MARCH_IDS.length)
  await page.waitForLoadState('networkidle')
  expect(await billsLineOf(page)).toEqual([PLAIN_LINE, 'false', DUE_LINK])
  await expect(page.getByRole('alert')).toHaveCount(0)
})

for (const [how, answer] of [
  ['a server error', (route) => route.fulfill({ status: 500, json: { detail: 'Internal Server Error' } })],
  ['no connection', (route) => route.abort('internetdisconnected')],
  ['a refusal', (route) => route.fulfill({ status: 403, json: { detail: 'Not allowed' } })],
] satisfies [string, (route: Route) => Promise<void>][]) {
  test(`due soon links to Plans: what Home kept goes when the read fails, ${how}`, async ({ page }) => {
    await mockHousehold(page, withBills(household, [LATE_BILL, TODAY_BILL]))
    await page.goto('/')
    await expect(page.getByTestId('leading-figure-amount')).toBeVisible({ timeout: 15_000 })
    await page.waitForLoadState('networkidle')
    let reads = 0
    let letGo: () => void = () => undefined
    const held = new Promise<void>((go) => (letGo = go))
    await page.route('**/api/v1/dashboard/snapshot*', async (route) => {
      reads += 1
      await held
      await answer(route)
    })
    await goTo(page, 'Activity')
    await expect(listRows(page)).toHaveCount(MARCH_IDS.length)
    await expect.poll(() => reads).toBe(1)
    await page.evaluate(() => document.fonts.ready)
    expect(await billsLineOf(page), 'while it is read, what Home kept').toEqual(['1 due soon, 1 overdue', 'true', DUE_LINK])
    const before = await boxesOn(page)
    letGo()
    await expect.poll(() => billsLineOf(page)).toEqual([PLAIN_LINE, 'false', DUE_LINK])
    await expect(billsLine(page)).not.toHaveClass(/warn/)
    await expect(billsLine(page).locator('[data-icon]')).toHaveAttribute('data-icon', 'info')
    expect(await boxesOn(page), 'every part stands where it stood').toEqual(before)
    await expect(page.getByRole('alert')).toHaveCount(0)
    expect(reads, 'it is not asked for again').toBe(1)
  })
}

test('due soon links to Plans: soon is counted from the day of the snapshot', async ({ page }) => {
  // The server is a day ahead of the browser: its three days end on the 16th, and the browser's on the 15th.
  const last = bill('Water', '2026-03-16')
  const data = withBills(household, [LATE_BILL, last, bill('Rent', '2026-03-17')])
  await mockHousehold(page, { ...data, snapshot: { ...data.snapshot, today: '2026-03-13' } })
  await openActivity(page)
  await expect(page.getByTestId('bills-line-text')).toHaveText('1 due soon, 1 overdue')
  // On the browser's own day it isn't due soon yet.
  await mockHousehold(page, { ...data, snapshot: { ...data.snapshot, today: '2026-03-12' } })
  await openActivity(page)
  await expect(page.getByTestId('bills-line-text')).toHaveText('1 overdue')
})

test('due soon links to Plans: a good read after a failed one brings the count back, and moves nothing', async ({ page }) => {
  await mockHousehold(page, withBills(household, [LATE_BILL, TODAY_BILL]))
  let failing = true
  await page.route('**/api/v1/dashboard/snapshot*', (route) => (failing ? route.fulfill({ status: 500, json: { detail: 'Internal Server Error' } }) : route.fallback()))
  await openActivity(page)
  await expect(listRows(page)).toHaveCount(MARCH_IDS.length)
  await page.waitForLoadState('networkidle')
  expect(await billsLineOf(page)).toEqual([PLAIN_LINE, 'false', DUE_LINK])
  failing = false
  const { replies, open: letAll } = await holdReads(page, (asked) => asked === '/dashboard/snapshot')
  // Another page and back reads it again.
  await goTo(page, 'Forecast')
  await goTo(page, 'Activity')
  await expect.poll(() => replies.length).toBe(1)
  await expect(listRows(page)).toHaveCount(MARCH_IDS.length)
  await page.evaluate(() => document.fonts.ready)
  expect(await billsLineOf(page), 'until the reply').toEqual([PLAIN_LINE, 'false', DUE_LINK])
  const before = await boxesOn(page)
  letAll()
  await expect.poll(() => billsLineOf(page)).toEqual(['1 due soon, 1 overdue', 'true', DUE_LINK])
  expect(await boxesOn(page), 'every part stands where it stood').toEqual(before)
})

test('due soon links to Plans: what Home kept, and after a saved change', async ({ page }) => {
  await page.clock.install({ time: HOUSEHOLD_NOW })
  await mockHousehold(page, withBills(household, [LATE_BILL, TODAY_BILL]))
  await page.goto('/')
  await expect(page.getByTestId('leading-figure-amount')).toBeVisible({ timeout: 15_000 })
  await page.waitForLoadState('networkidle')
  // Longer ago than the store holds a reply nobody reads.
  await goTo(page, 'Accounts')
  await page.clock.fastForward('05:00')
  const { replies, open: letAll } = await holdReads(page, (asked) => asked === '/dashboard/snapshot')
  await goTo(page, 'Activity')
  await expect(page.getByTestId('bills-line-text')).toHaveText('1 due soon, 1 overdue')
  await expect.poll(() => replies.length, 'it is read again').toBe(1)
  letAll()
  await expect(listRows(page)).toHaveCount(MARCH_IDS.length)
  await page.waitForLoadState('networkidle')

  // A saved change asks once more.
  let asked = 0
  page.on('request', (request) => {
    if (request.url().includes('/dashboard/snapshot')) asked += 1
  })
  await addRoutes(page, [apiRoute('GET', '/dashboard/snapshot', { ...household.snapshot, payables: [LATE_BILL] })])
  await page.route('**/api/v1/transactions/*', (route) => (route.request().method() === 'DELETE' ? route.fulfill({ status: 204 }) : route.fallback()))
  await rows(page).first().getByRole('button').click()
  await page.locator('.modal-backdrop').getByRole('button', { name: 'Delete transaction' }).click()
  await page.getByRole('alertdialog').getByRole('button', { name: 'Delete transaction', exact: true }).click()
  await expect(page.getByTestId('bills-line-text')).toHaveText('1 overdue')
  await page.waitForLoadState('networkidle')
  expect(asked).toBe(1)
})

// ─── Breakdown ──────────────────────────────────────────────────────────────────────────────────

const [GROCERIES, FEES] = ['Groceries', 'Transfer fees']
const SPENT: TransactionSummary = {
  ...household.summary,
  by_currency: household.summary.by_currency.map((row) => ({
    ...row,
    category_breakdown: { [GROCERIES]: { income: 0, expenses: 600 }, Dining: { income: 0, expenses: 300 }, [FEES]: { income: 0, expenses: 100 }, Uncategorized: { income: 0, expenses: 1000 }, Salary: { income: 900, expenses: 0 } },
  })),
  household_private: [{ currency: 'PHP', total_expenses: 450, transaction_count: 1, category_breakdown: { [GROCERIES]: 450 } }],
}

test('breakdown filters the list', async ({ page }) => {
  await mockHousehold(page)
  await addRoutes(page, [apiRoute('GET', '/transactions/summary/period', SPENT)])
  await openActivity(page)
  await expect(listRows(page)).toHaveCount(MARCH_IDS.length)
  const breakdown = page.getByRole('dialog', { name: 'Spending breakdown' })
  const openBreakdown = async (): Promise<void> => {
    await page.getByTestId('page-header').getByRole('button', { name: 'Breakdown', exact: true }).click()
    await expect(breakdown.getByTestId('spend-row')).toHaveCount(5)
  }
  await openBreakdown()
  expect(await Promise.all((await breakdown.getByTestId('spend-row').all()).map(linesOf))).toEqual([
    'Uncategorized | 50.0% | ₱1,000.00',
    'Groceries | 30.0% | ₱600.00',
    'Dining | 15.0% | ₱300.00',
    'Transfer fees | Can\'t filter the list by this. | 5.0% | ₱100.00',
    'Groceries | ₱450.00',
  ])
  await expect(breakdown).toContainText('Total of the categories shown')
  await expect(breakdown).toContainText('₱2,000.00')
  await expect(breakdown).toContainText('Household: paid from other accounts')
  await shot(page, 'breakdown')

  // The row that can't filter is no button, and a press on it does nothing.
  const cannot = breakdown.getByTestId('spend-row').filter({ hasText: FEES })
  await expect(cannot.getByRole('button')).toHaveCount(0)
  await cannot.click()
  await expect(breakdown).toBeVisible()
  expect(new URL(page.url()).search).toBe('')

  await breakdown.getByTestId('spend-row').filter({ hasText: '₱600.00' }).getByRole('button').click()
  await expect(breakdown).toHaveCount(0)
  const groceries = expectedIds(...MARCH, (t) => categoryOf(t) === GROCERIES || (t.view === 'limited' && t.category_name === GROCERIES))
  expect(groceries.length).toBeGreaterThan(0)
  await expect.poll(() => listedIds(page)).toEqual(groceries)
  expect([...new URL(page.url()).searchParams]).toEqual([['categories', JSON.stringify([GROCERIES])]])

  // Uncategorized also takes the rows without one, and replaces the category picked before.
  const asked: URLSearchParams[] = []
  await addRoutes(page, [queryRoute('GET', '/transactions/', (query) => {
    asked.push(query)
    return { items: [household.transactions[0]], total: 1, limit: 25, offset: 0 }
  })])
  await openBreakdown()
  await breakdown.getByTestId('spend-row').filter({ hasText: 'Uncategorized' }).getByRole('button').click()
  await expect(breakdown).toHaveCount(0)
  await expect(listRows(page)).toHaveCount(1)
  expect([...new URL(page.url()).searchParams].sort()).toEqual([['categories', '["Uncategorized"]'], ['uncategorized', 'true']])
  expect([asked.at(-1)?.getAll('category_names'), asked.at(-1)?.get('uncategorized')]).toEqual([['Uncategorized'], 'true'])
})

// ─── Scheduled ──────────────────────────────────────────────────────────────────────────────────

const OCCURRENCE = household.occurrences.find((one) => !one.is_transfer && one.entry_type === 'expense') as UpcomingOccurrence
const occurrence = (entry_id: number, name: string, day: string, patch: Partial<UpcomingOccurrence> = {}): ScheduledList['items'][number] => ({
  kind: 'occurrence', day: patch.effective_date ?? day,
  occurrence: { ...OCCURRENCE, entry_id, name, occurrence_date: day, effective_date: undefined, amount: 100, account_name: 'GCash', can_mark_paid: true, recordable: true, can_review: false, auto_post: null, block_reason: null, plan_kind: null, ...patch },
})
const later = (transaction: Transaction): ScheduledList['items'][number] => ({ kind: 'transaction', day: dayOf(transaction), transaction })
const SCHEDULED_ITEMS = [
  later(expense(9851, '2026-03-13', 'Dentist', { is_posted: false, amount: 1500 })),
  later(limited(9852, '2026-03-13', 'Shared dinner', { is_posted: false })),
  occurrence(9861, 'Water', '2026-03-13'),
  occurrence(9862, 'Salary', '2026-03-15', { entry_type: 'income', amount: 41250.5 }),
  occurrence(9863, 'Rent', '2026-03-01', { effective_date: '2026-03-16', amount: 22000 }),
  occurrence(9864, 'To savings', '2026-03-16', { is_transfer: true, transfer_to_account_name: 'BPI Savings', recordable: false, can_mark_paid: false }),
]
/** Day, name, account, amount, notes and buttons, as the page said them before. */
const SCHEDULED_ROWS: readonly { day: string; date: string; name: string; account: string; amount: string; notes: string; buttons: string[] }[] = [
  { day: 'Tomorrow', date: 'Mar 13', name: 'Dentist', account: 'GCash', amount: '₱1,500.00', notes: 'Planned', buttons: [] },
  { day: 'Tomorrow', date: 'Mar 13', name: 'Shared dinner', account: '', amount: '₱320.00', notes: 'Planned', buttons: [] },
  { day: 'Tomorrow', date: 'Mar 13', name: 'Water', account: 'GCash', amount: '−₱100.00', notes: 'Not recorded', buttons: ['Mark paid', 'Change date'] },
  { day: 'Mar 15', date: 'Mar 15', name: 'Salary', account: 'GCash', amount: '+₱41,250.50', notes: 'Not recorded', buttons: ['Mark received', 'Change date'] },
  { day: 'Mar 16', date: 'Mar 16', name: 'Rent', account: 'GCash', amount: '−₱22,000.00', notes: 'Not recorded · Moved from Mar 1', buttons: ['Mark paid', 'Change date'] },
  { day: 'Mar 16', date: 'Mar 16', name: 'To savings', account: 'GCash to BPI Savings', amount: '₱100.00', notes: 'Not recorded', buttons: [] },
]
const scheduledList = (items: ScheduledList['items'], patch: Partial<ScheduledList> = {}): ScheduledList => ({
  items, total: items.length, transactions_total: 2, occurrences_total: items.length - 2, occurrences_through: '2026-04-11', auto_post_scheduled: true, next_cursor: null, ...patch,
})

for (const width of [360, 1440]) {
  test(`scheduled in the new look: ${width}`, async ({ page }) => {
    await setWidth(page, width)
    await mockHousehold(page)
    const asked: URLSearchParams[] = []
    await addRoutes(page, [queryRoute<ScheduledList>('GET', '/transactions/scheduled', (query) => {
      asked.push(query)
      return query.get('cursor') === null ? scheduledList(SCHEDULED_ITEMS.slice(0, 4), { total: 6, next_cursor: 'made-up' }) : scheduledList(SCHEDULED_ITEMS.slice(4), { total: 6 })
    })])
    await openActivity(page, '/transactions?view=scheduled')
    const list = page.getByTestId('scheduled-list')
    const due = list.getByTestId('due-row')
    // All rows at one moment.
    const read = (): Promise<(typeof SCHEDULED_ROWS)[number][]> =>
      due.evaluateAll((all) =>
        all.map((row) => {
          const textOf = (part: string): string => (row.querySelector<HTMLElement>(part)?.innerText ?? '').replace(/\s+/g, ' ').trim()
          return {
            day: row.closest('section')?.querySelector('h2')?.innerText ?? '',
            date: row.closest('section') ? '' : textOf('td'),
            name: textOf('[data-testid="upcoming-occurrence-name"], [data-testid="upcoming-transaction"]'),
            account: textOf('[data-testid="scheduled-account"]'),
            amount: textOf('[data-testid="scheduled-amount"]'),
            notes: textOf('[data-testid="due-notes"]'),
            buttons: [...row.querySelectorAll<HTMLElement>('button.button')].map((button) => button.innerText),
          }
        }),
      )
    const expected = SCHEDULED_ROWS.map((row) => ({ ...row, ...(onPhone(page) ? { date: '' } : { day: '' }) }))
    await expect.poll(read).toEqual(expected.slice(0, 4))
    await expect(page.getByRole('table', { name: 'Scheduled' })).toHaveCount(onPhone(page) ? 0 : 1)
    if (!onPhone(page)) await expect(list.getByRole('columnheader')).toHaveText(['Date', 'What', 'Account', 'Amount', 'Actions'])
    await expect(page.getByTestId('day-total')).toHaveCount(0)
    await expect(page.getByText(/Day totals/)).toHaveCount(0)
    expect(await fadedOver(list)).toEqual([])
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true)
    await shot(page, `scheduled-${width}`)
    // No Month and Year, stepper or Breakdown.
    await expect(page.getByTestId('transactions-period')).toHaveCount(0)
    await expect(page.getByTestId('page-header').getByRole('button', { name: 'Breakdown' })).toHaveCount(0)

    // A transaction opens its details, an occurrence only by its buttons.
    const dialog = page.locator('.modal-backdrop')
    await due.filter({ hasText: 'Salary' }).getByTestId('upcoming-occurrence-name').click()
    await expect(dialog).toHaveCount(0)
    await due.filter({ hasText: 'Dentist' }).getByRole('button').click()
    await expect(dialog).toContainText('Dentist')
    await page.keyboard.press('Escape')
    await expect(dialog).toHaveCount(0)
    // Both windows read the entry, which isn't there: only that they open for the row counts here.
    await page.route('**/api/v1/budget-entries/9861**', (route) => route.fulfill({ status: 404, json: { detail: 'Not found' } }))
    await page.route('**/api/v1/budget-entries/9861/**', (route) => route.fulfill({ status: 404, json: { detail: 'Not found' } }))
    for (const button of ['Mark paid', 'Change date']) {
      await due.filter({ hasText: 'Water' }).getByRole('button', { name: button, exact: true }).click()
      await expect(dialog).toContainText('Water')
      await page.keyboard.press('Escape')
      await expect(dialog).toHaveCount(0)
    }

    // The pages are the server's.
    await page.getByTestId('scheduled-next').click()
    await expect.poll(read).toEqual(expected.slice(4))
    expect(asked.at(-1)?.get('cursor')).toBe('made-up')
    await expect(page.getByTestId('scheduled-range-text')).toHaveText('Showing 26–27 of 6')
    await page.getByTestId('scheduled-previous').click()
    await expect.poll(read).toEqual(expected.slice(0, 4))
  })
}

test('scheduled in the new look: its states', async ({ page }) => {
  await mockHousehold(page, emptyHousehold)
  await openActivity(page, '/transactions?view=scheduled')
  const empty = page.getByTestId('scheduled-empty')
  await expect(empty).toContainText('Nothing scheduled')
  await expect(empty).toContainText('No transactions or recurring payments are scheduled in this range.')
  await page.getByTestId('transactions-search').fill('coffee')
  await expect(empty).toContainText('Nothing scheduled matches the current filters in this range. Try adjusting them or reset to see more.')
  await shot(page, 'scheduled-empty')

  await addRoutes(page, [errorRoute('GET', '/transactions/scheduled', 500, 'Internal Server Error')])
  await openActivity(page, '/transactions?view=scheduled')
  await expect(page.getByTestId('scheduled-error')).toContainText('Could not load the scheduled list.')
  await addRoutes(page, [apiRoute('GET', '/transactions/scheduled', scheduledList(SCHEDULED_ITEMS))])
  const { replies, open: letAll } = await holdReads(page, (asked) => asked === '/transactions/scheduled')
  await page.getByTestId('scheduled-retry').click()
  await expect.poll(() => replies.length).toBe(1)
  letAll()
  await expect(page.getByTestId('scheduled-list').getByTestId('due-row')).toHaveCount(SCHEDULED_ITEMS.length)
})

// ─── Pages of another size ──────────────────────────────────────────────────────────────────────

for (const view of ['transactions', 'scheduled'] as const)
  for (const status of [403, 404, 500])
    test(`another page size: ${view}, answered with ${status}`, async ({ page }) => {
      await mockHousehold(page, withRows(Array.from({ length: 60 }, (_, i) => expense(9700 + i, '2026-03-11', `Fare ${i}`))))
      await addRoutes(page, [apiRoute('GET', '/transactions/scheduled', scheduledList(SCHEDULED_ITEMS, { total: 60, next_cursor: 'made-up' }))])
      let answer = (): void => undefined
      const held = new Promise<void>((resolve) => (answer = resolve))
      const read = view === 'scheduled' ? '/transactions/scheduled' : '/transactions/'
      await page.route(
        (url) => url.pathname.endsWith(read) && url.searchParams.get('limit') === '50',
        async (route) => {
          await held
          await route.fulfill({ status, json: { detail: 'Made up' } })
        },
      )
      await openActivity(page, view === 'scheduled' ? '/transactions?view=scheduled' : '/transactions')
      const pager = page.getByTestId(`${view}-pager`)
      await expect(pager).toContainText('of 60')
      if (view === 'transactions') {
        // The list with its pager stays beside the error only where it has something to show: a save that waits.
        await page.route('**/api/v1/transactions/', (route) => (route.request().method() === 'POST' ? undefined : route.fallback()))
        await addButton(page).click()
        const form = entryForm(page)
        await descriptionBox(form).fill('Still on its way')
        await chooseAccount(form, 'account_id', 'Cash on hand')
        await amountBox(form).fill('250')
        await saveButton(form).click()
        await expect(form).toHaveCount(0)
        await expect(page.locator('[data-row-kind="pending-row"]')).toHaveCount(1)
      }
      await chooseIn(pager.getByLabel('Per page'), '50')
      // The count is the same whatever the size, so the pager stays meanwhile.
      await expect(page.getByTestId(view === 'scheduled' ? 'scheduled-list' : 'transactions-outline')).toHaveCount(view === 'scheduled' ? 0 : 1)
      await expect(pager).toBeVisible()
      answer()
      await expect(page.getByTestId(view === 'scheduled' ? 'scheduled-error' : 'transactions-load-error')).toBeVisible()
      // Refused rows are not counted either. After any other failure the reader can go back to the size before.
      await expect(pager).toHaveCount(status === 500 ? 1 : 0)
    })

// ─── States ─────────────────────────────────────────────────────────────────────────────────────

const emptyState = (page: Page): Locator => page.getByTestId('transactions-empty')
const asksOf = async (page: Page): Promise<{ said: string; buttons: string[] }> => ({ said: await linesOf(emptyState(page).locator('p').locator('..').first()), buttons: await emptyState(page).getByRole('button').allInnerTexts() })

test('activity states: loading', async ({ page }) => {
  await mockHousehold(page)
  const { open: letAll } = await holdReads(page, (asked) => asked === '/transactions/')
  await openActivity(page)
  const outline = page.getByTestId('transactions-outline')
  await expect(outline).toBeVisible()
  await expect(outline.locator('.space-y-2 > *')).toHaveCount(10)
  await expect(page.getByTestId('transactions-toolbar')).toBeVisible()
  await expect(emptyState(page)).toHaveCount(0)
  letAll()
  await expect(listRows(page)).toHaveCount(MARCH_IDS.length)
  await expect(outline).toHaveCount(0)
})

test('activity states: a search and filters that match nothing', async ({ page }) => {
  await openWith(page, household.transactions)
  const search = page.getByTestId('transactions-search')
  await search.fill('coffee roastery')
  await expect(emptyState(page)).toBeVisible()
  expect(await asksOf(page)).toEqual({ said: 'No match for “coffee roastery” | Search looks at descriptions.', buttons: ['Clear'] })
  await emptyState(page).getByRole('button', { name: 'Clear', exact: true }).click()
  await expect.poll(() => listedIds(page)).toEqual(MARCH_IDS)
  await expect(search).toBeFocused()

  // With a filter on too, Clear leaves the filter.
  await openActivity(page, '/transactions?by=me&q=coffee%20roastery')
  await expect(emptyState(page)).toBeVisible()
  expect(await asksOf(page)).toEqual({ said: 'No match for “coffee roastery” | Search looks at descriptions.', buttons: ['Clear', 'Reset filters'] })
  await shot(page, 'state-search-and-filter')
  await emptyState(page).getByRole('button', { name: 'Clear', exact: true }).click()
  await expect(search).toHaveValue('')
  await expect.poll(() => listedIds(page)).toEqual(expectedIds(...MARCH, (t) => t.view === 'full'))
  expect(new URL(page.url()).search).toBe('?by=me')

  // Each kind of filter by itself.
  await addRoutes(page, [queryRoute('GET', '/transactions/', () => ({ items: [], total: 0, limit: 25, offset: 0 }))])
  for (const address of [`?accounts=[${GCASH_ID}]`, '?types=["credit"]', `?categories=["${GROCERIES}"]`, '?uncategorized=true', '?by=me', `?tag=${TRIP_TAG?.id}`, '?range=custom&start=2026-02-01&end=2026-02-02']) {
    await openActivity(page, `/transactions${address}`)
    await expect(emptyState(page), address).toBeVisible()
    expect.soft(await asksOf(page), address).toEqual({ said: 'No match | No entries fit these filters.', buttons: ['Reset filters'] })
  }
  await shot(page, 'state-filter')
  await emptyState(page).getByRole('button', { name: 'Reset filters', exact: true }).click()
  await expect.poll(() => new URL(page.url()).search).toBe('')
  await expect(emptyState(page)).toContainText('No entries in March 2026')
})

test('activity states: a month or year without entries', async ({ page }) => {
  await mockHousehold(page, emptyHousehold)
  for (const [address, when] of [['', 'March 2026'], ['?month=2026-01', 'January 2026'], ['?period=year', '2026'], ['?period=year&month=2025-03', '2025']] as const) {
    await openActivity(page, `/transactions${address}`)
    await expect(emptyState(page), address).toBeVisible()
    expect.soft(await asksOf(page), address).toEqual({ said: `No entries in ${when} | Add what you spent today.`, buttons: ['Add an entry'] })
  }
  await shot(page, 'state-empty')
  await emptyState(page).getByRole('button', { name: 'Add an entry', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Add entry' })).toBeVisible()
})

test('activity states: no account to add to', async ({ page }) => {
  await mockHousehold(page, viewerEmptyHousehold)
  await openActivity(page)
  await expect(emptyState(page)).toBeVisible()
  expect(await asksOf(page)).toEqual({ said: 'No entries in March 2026', buttons: [] })
})

test('activity states: a failed read, without rows and with them', async ({ page }) => {
  await mockHousehold(page)
  let failing = true
  await page.route('**/api/v1/transactions/?*', (route) => (failing ? route.fulfill({ status: 500, json: { detail: 'Internal Server Error' } }) : route.fallback()))
  await openActivity(page)
  const alert = page.getByTestId('transactions-load-error')
  await expect(alert).toContainText('Could not load transactions.')
  await expect(emptyState(page)).toHaveCount(0)
  await shot(page, 'state-failed')
  failing = false
  await alert.getByRole('button', { name: 'Retry', exact: true }).click()
  await expect(listRows(page)).toHaveCount(MARCH_IDS.length)
  await expect(alert).toHaveCount(0)
  // The next read of the same list fails: the rows stay, under the message.
  failing = true
  await goTo(page, 'Accounts')
  await goTo(page, 'Activity')
  await expect(alert).toBeVisible()
  await expect(listRows(page)).toHaveCount(MARCH_IDS.length)
  expect((await boxOf(alert)).y).toBeLessThan((await boxOf(listRows(page).first())).y)
})

// ─── Details ────────────────────────────────────────────────────────────────────────────────────

for (const one of DETAILS)
  test(`details of an entry: ${one.kind}`, async ({ page }) => {
    await mockEntries(page, DETAILS.map((each) => each.row))
    const panel = await openDetails(page, one)
    const { title, amount, pairs, buttons, receipt } = one
    expect(await readDetails(panel)).toEqual({ title, amount, pairs, buttons, receipt, readOnly: buttons.length === 0 ? READ_ONLY : null })
    // Its name in full, its amount in the largest size and on one line.
    await expect(panel.getByRole('dialog', { name: title, exact: true })).toHaveCount(1)
    const said = await panel.locator('[data-fit="amount"]').evaluate((el) => ({ size: getComputedStyle(el).fontSize, lines: Math.round(el.getBoundingClientRect().height / parseFloat(getComputedStyle(el).lineHeight)), cut: el.scrollWidth > el.clientWidth }))
    expect(said).toEqual({ size: '30px', lines: 1, cut: false })
    // Edit is the main button, and Delete is red.
    const looks = await panel.getByTestId('details-footer').getByRole('button').evaluateAll((all) => all.map((button) => [(button as HTMLElement).innerText.trim(), button.getAttribute('data-variant')]))
    expect(looks).toEqual(buttons.map((name) => [name, name === 'Edit transaction' ? 'primary' : name === 'Delete transaction' ? 'danger' : 'secondary']))
    await shot(page, `details-${one.row.id}`)
  })

const EACH: readonly { may: (keyof RecordPermissions)[]; posted: boolean; buttons: string[]; receipt: boolean }[] = [
  { may: ['can_edit'], posted: true, buttons: ['Edit transaction'], receipt: true },
  { may: ['can_delete'], posted: true, buttons: ['Delete transaction'], receipt: false },
  { may: ['can_revert'], posted: true, buttons: ['Mark as not posted'], receipt: false },
  { may: ['can_post'], posted: false, buttons: ['Mark as posted'], receipt: false },
  // Posting is for an entry that isn't posted, and taking it back for one that is.
  { may: ['can_post'], posted: true, buttons: [], receipt: false },
  { may: ['can_revert'], posted: false, buttons: [], receipt: false },
  { may: ['can_tag'], posted: true, buttons: [], receipt: false },
  { may: [], posted: false, buttons: [], receipt: false },
]
test('details of an entry: each permission gives its own button', async ({ page }) => {
  const rows = EACH.map(({ may, posted }, i) => expense(9831 + i, '2026-03-12', `Entry ${i}`, { is_posted: posted, permissions: only(...may) }))
  await mockEntries(page, rows)
  for (const [i, { may, buttons, receipt }] of EACH.entries()) {
    const read = await readDetails(await openDetails(page, { row: rows[i], title: `Entry ${i}` }))
    expect.soft([read.buttons, read.receipt !== null], `${may.join()} ${i}`).toEqual([buttons, receipt])
    // With none of the four there is nothing to press, and it says so.
    expect.soft(read.readOnly, `${may.join()} ${i}`).toBe(may.some((one) => one !== 'can_tag') ? null : READ_ONLY)
  }
})

test('details of an entry: a very large amount is smaller, on one line', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 740 })
  const row = expense(9841, '2026-03-12', 'House', { amount: 12345678901.23 })
  await mockEntries(page, [row])
  const panel = await openDetails(page, { row, title: 'House' })
  const amount = panel.locator('[data-fit="amount"]')
  await expect(amount).toHaveText('₱12,345,678,901.23')
  const said = await amount.evaluate((el) => ({ size: parseFloat(getComputedStyle(el).fontSize), lines: Math.round(el.getBoundingClientRect().height / parseFloat(getComputedStyle(el).lineHeight)), cut: el.scrollWidth > el.clientWidth }))
  expect(said.size).toBeLessThan(30)
  expect(said).toMatchObject({ lines: 1, cut: false })
})

/** A name of any length leaves room for the rest, and can be read to its end. */
test('details of an entry: a name of many lines scrolls in its own place', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 740 })
  const row = expense(9842, '2026-03-12', `${LONG_NAME} `.repeat(12).trim())
  await mockEntries(page, [row])
  const panel = await openDetails(page, { row, title: LONG_NAME })
  await expect(panel.locator('[data-fit="amount"]')).toBeInViewport({ ratio: 1 })
  await expect(panel.getByRole('button', { name: 'Close', exact: true })).toBeInViewport({ ratio: 1 })
  const title = panel.getByRole('heading', { level: 2 })
  expect(await title.evaluate((el) => ((el.scrollTop = el.scrollHeight), el.scrollTop))).toBeGreaterThan(0)
})

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64')
const PDF = Buffer.from('%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\n\xe2\xe3\xcf\xd3\r\n%%EOF\n', 'latin1')
test('receipt upload as before: added, seen, replaced and downloaded', async ({ page }) => {
  let row = expense(9851, '2026-03-12', 'Printer ink', { permissions: only('can_edit') })
  // What the server has is what it was sent, byte for byte.
  let stored = { contentType: '', body: Buffer.from('') }
  await mockEntries(page, [row])
  const asked: string[] = []
  await page.route(/\/api\/v1\/transactions\/9851(\/.*)?$/, async (route) => {
    const request = route.request()
    const path = new URL(request.url()).pathname.replace('/api/v1', '')
    const body = request.postDataBuffer()?.toString('latin1') ?? ''
    const file = body.match(/name="([^"]*)"; filename="([^"]*)"\r\nContent-Type: ([^\r]*)\r\n\r\n([\s\S]*)\r\n--[^\r]*--\r\n$/)
    asked.push([request.method(), path, ...(file ? file.slice(1, 4) : []), request.headers().authorization ? 'signed in' : ''].filter(Boolean).join(' '))
    if (path.endsWith('/upload-receipt')) {
      stored = { contentType: file?.[3] ?? 'none', body: Buffer.from(file?.[4] ?? '', 'latin1') }
      row = { ...row, receipt_url: '/api/v1/transactions/9851/receipt' } as FullTransaction
      return route.fulfill({ json: { message: 'Receipt uploaded successfully', file_url: '/api/v1/transactions/9851/receipt' } })
    }
    return path.endsWith('/receipt') ? route.fulfill(stored) : route.fulfill({ json: row })
  })
  const panel = await openDetails(page, { row, title: 'Printer ink' })
  const upload = panel.getByTestId('upload-receipt')
  const send = async (name: string, mimeType: string, buffer: Buffer): Promise<void> => {
    await expect(upload).toBeDisabled()
    await panel.getByTestId('receipt-file').setInputFiles({ name, mimeType, buffer })
    await upload.click()
    await expect(panel.getByTestId('receipt-upload-done')).toHaveText('Receipt uploaded.')
    expect(stored, `${name} was sent, whole`).toEqual({ contentType: mimeType, body: buffer })
  }
  await expect(panel.getByText('Add a receipt')).toBeVisible()
  await expect(panel.getByTestId('view-receipt')).toHaveCount(0)
  await send('slip.png', 'image/png', PNG)
  await expect(panel.getByText('Replace receipt')).toBeVisible()
  await expect.poll(() => asked).toEqual(['POST /transactions/9851/upload-receipt file slip.png image/png signed in', 'GET /transactions/9851 signed in'])

  asked.length = 0
  await panel.getByTestId('view-receipt').click()
  const picture = panel.getByRole('img', { name: 'Receipt' })
  await expect(picture).toBeVisible()
  const shown = await picture.evaluate(async (img: HTMLImageElement) => [...new Uint8Array(await (await fetch(img.src)).arrayBuffer())])
  expect(shown, 'what was sent comes back').toEqual([...PNG])
  expect(asked).toEqual(['GET /transactions/9851/receipt signed in'])

  asked.length = 0
  await send('invoice.pdf', 'application/pdf', PDF)
  await expect(panel.getByTestId('receipt-preview'), 'the old one is gone').toHaveCount(0)
  await panel.getByTestId('view-receipt').click()
  const [file] = await Promise.all([page.waitForEvent('download'), panel.getByRole('link', { name: 'Download receipt' }).click()])
  expect(file.suggestedFilename()).toBe('receipt-9851.pdf')
  expect(fs.readFileSync(await file.path()), 'what was sent comes back').toEqual(PDF)
  expect(asked).toEqual(['POST /transactions/9851/upload-receipt file invoice.pdf application/pdf signed in', 'GET /transactions/9851 signed in', 'GET /transactions/9851/receipt signed in'])

  // The entry form has none of it.
  await panel.getByRole('button', { name: 'Edit transaction' }).click()
  const form = page.getByRole('dialog').filter({ has: page.getByRole('heading', { name: 'Edit entry' }) })
  await expect(form).toBeVisible()
  await expect(form.locator('input[type="file"]')).toHaveCount(0)
  await expect(form.getByText(/receipt/i)).toHaveCount(0)
})

test('receipt upload as before: links kept from elsewhere open there, and other addresses are not links', async ({ page }) => {
  const [kept, other] = [
    expense(9852, '2026-03-12', 'Desk', { permissions: only('can_edit'), receipt_url: 'https://files.example.com/desk.pdf', invoice_url: 'http://files.example.com/desk-invoice.pdf' }),
    expense(9853, '2026-03-12', 'Chair', { permissions: only('can_edit'), receipt_url: 'javascript:alert(1)', invoice_url: 'chair.pdf' }),
  ]
  await mockEntries(page, [kept, other])
  const linksIn = (panel: Locator): Promise<(string | null)[][]> => panel.getByRole('link').evaluateAll((all) => all.map((link) => [(link as HTMLElement).innerText, link.getAttribute('href'), link.getAttribute('target'), link.getAttribute('rel')]))
  const panel = await openDetails(page, { row: kept, title: 'Desk' })
  expect(await linksIn(panel)).toEqual([
    ['Open receipt link', 'https://files.example.com/desk.pdf', '_blank', 'noopener noreferrer'],
    ['Open invoice link', 'http://files.example.com/desk-invoice.pdf', '_blank', 'noopener noreferrer'],
  ])
  await expect(panel.getByTestId('view-receipt')).toHaveCount(0)
  expect(await linksIn(await openDetails(page, { row: other, title: 'Chair' }))).toEqual([])
})

test('receipt upload as before: refused, and a picture that comes late, move nothing', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 740 })
  const { row, title } = detailsCase(9601)
  await mockEntries(page, [row])
  await page.route('**/transactions/9601/upload-receipt', (route) => route.fulfill({ status: 413, json: { detail: 'The file is too large. Choose one under 5 MB.' } }))
  await page.route('**/transactions/9601/receipt', (route) => route.fulfill({ contentType: 'image/png', body: PNG }))
  const { replies } = await holdReads(page, (asked) => asked.endsWith('/9601/receipt'))
  const panel = await openDetails(page, { row, title })
  await panel.getByTestId('receipt-file').setInputFiles({ name: 'slip.png', mimeType: 'image/png', buffer: PNG })
  await panel.getByTestId('view-receipt').scrollIntoViewIfNeeded()
  const places = (): Promise<number[][]> =>
    panel.locator('button, input, label, [data-fact]').evaluateAll((all) => all.map((one) => { const box = one.getBoundingClientRect(); return [box.x, box.y, box.width, box.height] }))
  const before = await places()
  await panel.getByTestId('upload-receipt').click()
  await expect(panel.getByRole('alert')).toHaveText('The file is too large. Choose one under 5 MB.')
  expect(await places()).toEqual(before)
  await panel.getByTestId('view-receipt').click()
  await expect.poll(() => replies.length).toBe(1)
  await replies[0].let()
  await expect(panel.getByRole('img', { name: 'Receipt' })).toBeVisible()
  expect(await places()).toEqual(before)
  await expect(detailsWindow(page)).toHaveCount(1)
})
