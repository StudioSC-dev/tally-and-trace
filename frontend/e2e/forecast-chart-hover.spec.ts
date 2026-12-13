// STU-892: the forecast chart shows a tooltip for a date: its items and the running balance after each, read with
// the mouse, the keyboard or a tap. The API is faked in the browser with the shared household fixture; there is no
// backend. Item, amount and balance text are compared with the Scheduled items table's own row text.
import { expect, test } from '@playwright/test'
import type { Locator, Page } from '@playwright/test'
import type { CashflowTimeline, CashflowTimelineEvent, LimitedTimelineEvent } from '@tally-trace/shared'
import { household, mockHousehold } from './support/fixtures/household'
import type { HouseholdData } from './support/fixtures/household'
import { shot } from './support/shot'

/** How long a page may take to first render. */
const READY_MS = 15_000
const OPENING = 5_000

type Planned = Omit<CashflowTimelineEvent, 'running_balance' | 'event_id'>

const planned = (date: string, name: string, amount: number, extra: Partial<Planned> = {}): Planned => ({
  date,
  name,
  amount,
  type: amount < 0 ? 'expense' : 'income',
  source: 'budget_entry',
  source_id: 9000,
  currency: 'PHP',
  ...extra,
})

const FX_NAME = 'Netflix Premium'
const LIMITED_NAME = 'Household item'
const FX = planned('2026-03-25', FX_NAME, -640, {
  estimated: true,
  original_amount: 11.99,
  original_currency: 'USD',
  rate: 53.4,
  rate_as_of: '2026-03-24',
  rate_stale: false,
})
const LIMITED = {
  view: 'limited',
  public_id: 'lim-1',
  date: '2026-03-28',
  original_date: null,
  overdue: false,
  display_name: LIMITED_NAME,
  face_amount: 1500,
  cash_delta: -1500,
  currency: 'PHP',
  account: null,
  kind: 'expense',
} as const

const CROWDED_DATE = '2026-04-02'
const CROWDED = ['Rent', 'Meralco', 'Internet', 'Water bill', 'Condo dues'].map((name, i) => planned(CROWDED_DATE, name, -(1000 + i * 100)))
const ONE_ITEM = planned('2026-03-15', 'Salary', 30_000)
const TWO_ITEMS = [planned('2026-03-20', 'Tuition', -40_000), planned('2026-03-20', 'Electric bill', -3_000)]
const LAST = planned('2026-04-10', 'Phone plan', -999)
const FIRST_DATE = ONE_ITEM.date
const LAST_DATE = LAST.date
/** Six dates carry events: the order Tab must walk them in. */
const DATES = [FIRST_DATE, '2026-03-20', '2026-03-25', '2026-03-28', CROWDED_DATE, LAST_DATE]

type Mixed = CashflowTimelineEvent | LimitedTimelineEvent

/** The household with its forecast replaced by `items` (date order), walked from the opening balance. */
function withEvents(data: HouseholdData, items: readonly (Planned | typeof LIMITED)[]): HouseholdData {
  let running = OPENING
  const events: Mixed[] = items.map((item, i) => {
    const delta = item.view === 'limited' ? item.cash_delta : item.amount
    running = Math.round((running + delta) * 100) / 100
    return item.view === 'limited' ? { ...item, running_balance: running } : { ...item, event_id: `h${i}`, running_balance: running }
  })
  const balances = events.map((e) => e.running_balance)
  const lowest = Math.min(OPENING, ...balances)
  const body = {
    opening_balance: OPENING,
    lowest_balance: lowest,
    trough_date: events.find((e) => e.running_balance === lowest)?.date ?? data.today,
    closing_balance: balances.length ? balances[balances.length - 1] : OPENING,
    events,
  }
  const timeline: CashflowTimeline = {
    ...data.timeline,
    ...body,
    by_currency: data.timeline.by_currency.map((row) => (row.currency === 'PHP' ? { ...row, ...body } : row)),
  }
  return { ...data, timeline }
}

const DATA = withEvents(household, [ONE_ITEM, ...TWO_ITEMS, FX, LIMITED, ...CROWDED, LAST])
const EMPTY = withEvents(household, [])

async function openForecast(page: Page, data: HouseholdData = DATA): Promise<void> {
  await mockHousehold(page, data)
  await page.goto('/forecast')
  await expect(page.getByRole('heading', { level: 1, name: 'Cash-flow timeline' })).toBeVisible({ timeout: READY_MS })
  await expect(page.getByTestId('chart-box')).toBeVisible({ timeout: READY_MS })
}

const targets = (page: Page): Locator => page.getByTestId('chart-box').getByTestId('chart-target')
const target = (page: Page, date: string): Locator => page.locator(`[data-testid="chart-target"][data-date="${date}"]`)
const tooltip = (page: Page): Locator => page.getByTestId('chart-tooltip')
const tableRow = (page: Page, item: string): Locator => page.getByRole('row').filter({ hasText: item })

interface RowText {
  date: string
  name: string
  amount: string
  balance: string
}

/** What the table prints for `item`'s row: the text the tooltip must repeat. */
async function rowText(page: Page, item: string): Promise<RowText> {
  const row = tableRow(page, item).first()
  const cells = row.getByRole('cell')
  return {
    date: ((await cells.nth(0).textContent()) ?? '').trim(),
    name: ((await cells.nth(1).textContent()) ?? '').trim(),
    amount: ((await row.getByTestId('timeline-amount').textContent()) ?? '').trim(),
    balance: ((await cells.nth(4).textContent()) ?? '').trim(),
  }
}

/** What one tooltip item shows. */
async function tipItem(item: Locator): Promise<Omit<RowText, 'date'>> {
  return {
    name: ((await item.getByTestId('chart-tooltip-name').textContent()) ?? '').trim(),
    amount: ((await item.getByTestId('chart-tooltip-amount').textContent()) ?? '').trim(),
    balance: ((await item.getByTestId('chart-tooltip-balance').textContent()) ?? '').trim(),
  }
}

/** Fails unless the tooltip box lies fully inside the chart box. */
async function expectInside(page: Page, label: string): Promise<void> {
  await expect(tooltip(page), `${label}: the tooltip shows`).toBeVisible()
  const box = await page.getByTestId('chart-box').boundingBox()
  const tip = await tooltip(page).boundingBox()
  if (!box || !tip) throw new Error('no chart or tooltip box')
  expect.soft(tip.x, `${label}: left edge`).toBeGreaterThanOrEqual(box.x - 0.5)
  expect.soft(tip.y, `${label}: top edge`).toBeGreaterThanOrEqual(box.y - 0.5)
  expect.soft(tip.x + tip.width, `${label}: right edge`).toBeLessThanOrEqual(box.x + box.width + 0.5)
  expect.soft(tip.y + tip.height, `${label}: bottom edge`).toBeLessThanOrEqual(box.y + box.height + 0.5)
}

test('hover one item shows name amount and balance', async ({ page }) => {
  await openForecast(page)
  await expect(tooltip(page)).toHaveCount(0)
  await target(page, ONE_ITEM.date).hover()
  await expect(tooltip(page)).toBeVisible()
  const row = await rowText(page, ONE_ITEM.name)
  await expect(page.getByTestId('chart-tooltip-date')).toHaveText(row.date)
  const items = tooltip(page).getByTestId('chart-tooltip-item')
  await expect(items).toHaveCount(1)
  expect(await tipItem(items.first())).toEqual({ name: row.name, amount: row.amount, balance: row.balance })
  await expect(page.getByTestId('chart-guide')).toHaveCount(1)
  await shot(page, 'hover-one-item', { fullPage: false })
  await page.getByRole('heading', { level: 1, name: 'Cash-flow timeline' }).hover()
  await expect(tooltip(page)).toHaveCount(0)
  await expect(page.getByTestId('chart-guide')).toHaveCount(0)
})

test('same day items listed in table order', async ({ page }) => {
  await openForecast(page)
  const date = TWO_ITEMS[0].date
  await target(page, date).hover()
  const items = tooltip(page).getByTestId('chart-tooltip-item')
  await expect(items).toHaveCount(TWO_ITEMS.length)
  for (const [i, planned] of TWO_ITEMS.entries()) {
    const row = await rowText(page, planned.name)
    expect(await tipItem(items.nth(i)), `item ${i} matches its row`).toEqual({ name: row.name, amount: row.amount, balance: row.balance })
  }
  // The table lists them in the same order.
  const names = await page.getByRole('row').filter({ hasText: /Tuition|Electric bill/ }).evaluateAll((rows) => rows.map((r) => r.textContent ?? ''))
  expect(names[0]).toContain('Tuition')
  expect(names[1]).toContain('Electric bill')
  // The guide line sits at the date's x, and the last balance listed is the last event's plotted balance.
  const guideX = await page.getByTestId('chart-guide').locator('line').evaluate((l) => Number(l.getAttribute('x1')))
  const dots = await page.getByTestId('chart-guide').locator('circle').evaluateAll((cs) => cs.map((c) => ({ x: Number(c.getAttribute('cx')), y: Number(c.getAttribute('cy')) })))
  expect(dots).toHaveLength(TWO_ITEMS.length)
  for (const d of dots) expect(d.x).toBeCloseTo(guideX, 1)
  expect((await tipItem(items.nth(1))).balance).toBe((await rowText(page, 'Electric bill')).balance)
  // The plotted point of the last event is the lowest dot of the day: the balance falls through the day.
  expect(dots[1].y).toBeGreaterThan(dots[0].y)
})

test('keyboard focus shows tooltip', async ({ page }) => {
  await openForecast(page)
  await expect(targets(page)).toHaveCount(DATES.length)
  await page.getByRole('button', { name: '90 days' }).focus()
  for (let i = 0; i < 12; i += 1) {
    await page.keyboard.press('Tab')
    if (await targets(page).first().evaluate((el) => el === document.activeElement)) break
  }
  for (const [i, date] of DATES.entries()) {
    if (i > 0) await page.keyboard.press('Tab')
    await expect(target(page, date), `Tab ${i + 1} reaches ${date}`).toBeFocused()
    await expect(tooltip(page)).toBeVisible()
    const first = tooltip(page).getByTestId('chart-tooltip-item').first()
    const row = await rowText(page, await first.getByTestId('chart-tooltip-name').innerText())
    await expect(page.getByTestId('chart-tooltip-date')).toHaveText(row.date)
    expect(await tipItem(first)).toEqual({ name: row.name, amount: row.amount, balance: row.balance })
  }
  await shot(page, 'keyboard-last-target')
  await page.keyboard.press('Escape')
  await expect(tooltip(page)).toHaveCount(0)
  await page.keyboard.press('Tab')
  expect(await page.evaluate(() => document.activeElement?.closest('[data-testid="chart-box"]') ?? null), 'focus left the chart').toBeNull()
  await expect(tooltip(page)).toHaveCount(0)
})

test('tap shows tooltip on phone', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'phone', 'the 390 px phone project only')
  await openForecast(page)
  await target(page, ONE_ITEM.date).tap()
  await expect(tooltip(page)).toBeVisible()
  const row = await rowText(page, ONE_ITEM.name)
  expect(await tipItem(tooltip(page).getByTestId('chart-tooltip-item').first())).toEqual({ name: row.name, amount: row.amount, balance: row.balance })
  await shot(page, 'tap-shows-tooltip', { fullPage: false })
  await page.getByRole('heading', { name: 'Scheduled items' }).tap()
  await expect(tooltip(page)).toHaveCount(0)
})

test('tooltip stays inside at both edges', async ({ page }) => {
  await openForecast(page)
  for (const date of [FIRST_DATE, LAST_DATE]) {
    await target(page, date).hover()
    await expectInside(page, date)
    await shot(page, `edge-${date}`, { fullPage: false })
  }
})

test('crowded day fits on phone', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'phone', 'the 390 px phone project only')
  await openForecast(page)
  await target(page, CROWDED_DATE).tap()
  await expect(tooltip(page).getByTestId('chart-tooltip-item')).toHaveCount(CROWDED.length)
  await expectInside(page, 'crowded day')
  await shot(page, 'crowded-day', { fullPage: false })
})

test('fx and limited rows use table text', async ({ page }) => {
  await openForecast(page)
  for (const [date, name] of [['2026-03-25', FX_NAME], ['2026-03-28', LIMITED_NAME]] as const) {
    await target(page, date).hover()
    const row = await rowText(page, name)
    const item = tooltip(page).getByTestId('chart-tooltip-item').first()
    expect(await tipItem(item), name).toEqual({ name: row.name, amount: row.amount, balance: row.balance })
  }
  // The FX row really is the converted text, so the comparison above is not between two plain figures.
  expect((await rowText(page, FX_NAME)).amount).toMatch(/^−?≈ PHP .*\(USD 11\.99\)$/)
})

test('no targets without events', async ({ page }) => {
  await openForecast(page, EMPTY)
  await expect(targets(page)).toHaveCount(0)
  const box = await page.getByTestId('chart-box').boundingBox()
  if (!box) throw new Error('no chart box')
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
  await expect(tooltip(page)).toHaveCount(0)
  await page.getByRole('button', { name: '90 days' }).focus()
  await page.keyboard.press('Tab')
  await page.keyboard.press('Tab')
  await expect(tooltip(page)).toHaveCount(0)
})

test('chart marks unchanged', async ({ page }) => {
  await openForecast(page)
  const svg = page.getByTestId('chart-box').locator('svg[role="img"]')
  await expect(svg).toHaveAttribute('aria-label', /^Projected running balance from /)
  await expect(svg.locator('line[stroke-dasharray="4 4"]'), 'the zero line').toHaveCount(1)
  await expect(svg.locator('text', { hasText: /^0$/ }), 'its label').toHaveCount(1)
  const lowest = DATA.timeline.lowest_balance
  expect(lowest, 'the fixture dips below zero').toBeLessThan(0)
  await expect(svg.locator('text', { hasText: /^Low −₱[0-9,]+\.[0-9]{2} · [A-Z][a-z]{2} [0-9]{1,2}$/ }), 'the trough label').toHaveCount(1)
  await expect(svg.locator('text', { hasText: /^Low / })).toHaveText('Low −₱17,139.00 · Apr 10')
  await expect(svg.locator('rect[fill="rgb(var(--danger))"]'), 'the danger zone').toHaveCount(1)
  const below = DATA.timeline.events.filter((e) => e.running_balance < 0).length
  await expect(svg.locator('circle[fill="rgb(var(--danger))"]'), 'one danger point per negative balance').toHaveCount(below)
  await expect(svg.locator('circle[fill="none"][stroke="rgb(var(--danger))"]'), 'the trough ring').toHaveCount(1)
})

test('dashboard card has no tooltip', async ({ page }) => {
  await mockHousehold(page, DATA)
  await page.goto('/')
  const svg = page.locator('svg[role="img"][aria-label^="Projected running balance"]')
  await expect(svg).toBeVisible({ timeout: READY_MS })
  await expect(svg.locator('[tabindex]')).toHaveCount(0)
  await expect(page.getByTestId('chart-target')).toHaveCount(0)
  const box = await svg.boundingBox()
  if (!box) throw new Error('no compact chart')
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
  await expect(page.getByTestId('chart-tooltip')).toHaveCount(0)
  await expect(page.getByRole('tooltip')).toHaveCount(0)
})
