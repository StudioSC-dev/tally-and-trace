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

/** Every plotted marker of the line (the opening point first), in svg units. */
async function pointsOf(page: Page): Promise<{ x: number; y: number }[]> {
  return page.getByTestId('chart-point').evaluateAll((cs) => cs.map((c) => ({ x: Number(c.getAttribute('cx')), y: Number(c.getAttribute('cy')) })))
}

/** Where an svg point is on the page. */
async function onPage(page: Page, x: number, y: number): Promise<{ x: number; y: number }> {
  return page.getByTestId('chart-box').locator('svg[role="img"]').evaluate((svg, at) => {
    if (!(svg instanceof SVGSVGElement)) throw new Error('no svg')
    const m = svg.getScreenCTM()
    if (!m) throw new Error('no transform')
    return { x: m.a * at.x + m.e, y: m.d * at.y + m.f }
  }, { x, y })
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
  // The guide line sits at the date's x: the same x as the two events' own markers on the line.
  const guide = page.getByTestId('chart-guide')
  const guideX = await guide.locator('line').evaluate((l) => Number(l.getAttribute('x1')))
  const markers = await pointsOf(page)
  const at = DATA.timeline.events.findIndex((e) => e.date === date)
  expect(at, 'the fixture has the day').toBeGreaterThan(0)
  for (let k = 0; k < TWO_ITEMS.length; k += 1) expect(markers[at + 1 + k].x, `marker ${k} is on the guide`).toBeCloseTo(guideX, 1)
  // The last balance listed is the last event's plotted balance: its marker sits where that balance maps to.
  const lastEvent = DATA.timeline.events[at + TWO_ITEMS.length - 1]
  const scale = (markers[1].y - markers[0].y) / (DATA.timeline.events[0].running_balance - OPENING)
  const expectedY = markers[0].y + (lastEvent.running_balance - OPENING) * scale
  expect(markers[at + TWO_ITEMS.length].y, 'the last marker is at its balance').toBeCloseTo(expectedY, 1)
  expect((await tipItem(items.nth(TWO_ITEMS.length - 1))).balance).toBe((await rowText(page, TWO_ITEMS[TWO_ITEMS.length - 1].name)).balance)
  // And the ring drawn on the guide is on that marker.
  const rings = await guide.locator('circle').evaluateAll((cs) => cs.map((c) => ({ x: Number(c.getAttribute('cx')), y: Number(c.getAttribute('cy')) })))
  expect(rings).toHaveLength(TWO_ITEMS.length)
  expect(rings[TWO_ITEMS.length - 1].y).toBeCloseTo(markers[at + TWO_ITEMS.length].y, 1)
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
    // What the date holds comes from the fixture, in its order, each read against its own table row.
    const expected = DATA.timeline.events.filter((e) => e.date.slice(0, 10) === date)
    expect(expected.length, `${date} has events in the fixture`).toBeGreaterThan(0)
    const items = tooltip(page).getByTestId('chart-tooltip-item')
    await expect(items, `${date} lists every item`).toHaveCount(expected.length)
    for (const [k, e] of expected.entries()) {
      const name = e.view === 'limited' ? e.display_name : e.name
      const row = await rowText(page, name)
      await expect(page.getByTestId('chart-tooltip-date')).toHaveText(row.date)
      expect(await tipItem(items.nth(k)), `${date} item ${k}`).toEqual({ name: row.name, amount: row.amount, balance: row.balance })
      expect(row.name, 'the table row is the fixture event').toBe(name)
    }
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

/** One day of many wrapped rows, to overflow the card at any width. */
const MANY = Array.from({ length: 14 }, (_, i) => planned('2026-03-20', `Long recurring payment ${i + 1} to a vendor with a rather long name`, -(100 + i)))
const MANY_DATA = withEvents(household, [ONE_ITEM, ...MANY, LAST])

test('overflowing day scrolls to its last item', async ({ page }) => {
  await openForecast(page, MANY_DATA)
  await target(page, '2026-03-20').click()
  const tip = tooltip(page)
  await expect(tip.getByTestId('chart-tooltip-item')).toHaveCount(MANY.length)
  const room = await tip.evaluate((el) => ({ scroll: el.scrollHeight, client: el.clientHeight }))
  expect(room.scroll, 'the day does not fit the card').toBeGreaterThan(room.client)
  const inside = async (item: Locator): Promise<boolean> => {
    const t = await tip.boundingBox()
    const b = await item.boundingBox()
    if (!t || !b) throw new Error('no box')
    return b.y >= t.y - 0.5 && b.y + b.height <= t.y + t.height + 0.5
  }
  const last = tip.getByTestId('chart-tooltip-item').last()
  expect(await inside(last), 'the last item starts out of view').toBe(false)
  // By pointer: the wheel over the card scrolls it.
  const box = await tip.boundingBox()
  if (!box) throw new Error('no tooltip box')
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
  await expect(tip).toBeVisible()
  await page.mouse.wheel(0, 3000)
  await expect.poll(() => inside(last), { message: 'the wheel brings the last item into view' }).toBe(true)
  await tip.evaluate((el) => { el.scrollTop = 0 })
  // By keyboard: Arrow Down on the focused date scrolls the card.
  await target(page, '2026-03-20').focus()
  for (let i = 0; i < 60 && !(await inside(last)); i += 1) await page.keyboard.press('ArrowDown')
  expect(await inside(last), 'arrow keys bring the last item into view').toBe(true)
  await expect(target(page, '2026-03-20')).toBeFocused()
  await shot(page, 'overflow-scrolled', { fullPage: false })
})

test('opening point has no tooltip', async ({ page }) => {
  await openForecast(page)
  const opening = (await pointsOf(page))[0]
  const at = await onPage(page, opening.x, opening.y)
  await page.mouse.move(at.x, at.y)
  await expect(tooltip(page)).toHaveCount(0)
  // The first date still answers a little further along.
  const first = (await pointsOf(page))[1]
  const there = await onPage(page, first.x, first.y)
  await page.mouse.move(there.x, there.y)
  await expect(tooltip(page)).toBeVisible()
})

test('window change closes the tooltip and nothing reopens', async ({ page }) => {
  await openForecast(page)
  await target(page, LAST_DATE).hover()
  await expect(tooltip(page)).toBeVisible()
  // The next window holds no such date (the page swaps the chart for its spinner while it loads).
  const shorter = withEvents(household, [ONE_ITEM, ...TWO_ITEMS]).timeline
  await page.route(/\/api\/v1\/forecast\/timeline/, (route) => route.fulfill({ json: { ...shorter, window_end: '2026-04-05' } }))
  await page.getByRole('button', { name: '30 days' }).click()
  await expect(targets(page)).toHaveCount(2)
  await expect(tooltip(page)).toHaveCount(0)
  // Back to the first window, from the cache: nobody pointed at anything, so nothing opens.
  await page.unroute(/\/api\/v1\/forecast\/timeline/)
  await page.getByRole('button', { name: '60 days' }).click()
  await expect(targets(page)).toHaveCount(DATES.length)
  await expect(tooltip(page)).toHaveCount(0)
})

test('focus mark stays after Escape', async ({ page }) => {
  await openForecast(page)
  await page.getByRole('button', { name: '90 days' }).focus()
  for (let i = 0; i < 12; i += 1) {
    await page.keyboard.press('Tab')
    if (await targets(page).first().evaluate((el) => el === document.activeElement)) break
  }
  const first = target(page, FIRST_DATE)
  await expect(first).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(tooltip(page)).toHaveCount(0)
  await expect(first).toBeFocused()
  const mark = await first.evaluate((el) => {
    const css = getComputedStyle(el)
    const ink = getComputedStyle(document.body)
    return { stroke: css.stroke, width: css.strokeWidth, matches: el.matches(':focus-visible'), bodyColor: ink.color }
  })
  expect(mark.matches, 'the browser treats it as keyboard focus').toBe(true)
  expect(mark.stroke, 'a stroke is drawn on the focused date').not.toBe('none')
  expect(mark.stroke, 'the stroke is visible').not.toMatch(/rgba\(0, 0, 0, 0\)|transparent/)
  expect(Number.parseFloat(mark.width), 'the stroke has width').toBeGreaterThan(0)
  await shot(page, 'focus-after-escape', { fullPage: false })
})

test('neighbour date stays selectable under an open card on phone', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'phone', 'the 390 px phone project only')
  await openForecast(page, MANY_DATA)
  await target(page, '2026-03-20').tap()
  await expect(tooltip(page).getByTestId('chart-tooltip-item')).toHaveCount(MANY.length)
  // March 15's strip lies under the open card: that is the case to answer.
  const strip = await target(page, ONE_ITEM.date).boundingBox()
  if (!strip) throw new Error('no strip box')
  const at = { x: strip.x + strip.width / 2, y: strip.y + strip.height / 2 }
  const covered = await page.evaluate((p) => document.elementFromPoint(p.x, p.y)?.closest('[data-testid="chart-tooltip"]') !== null, at)
  expect(covered, 'the open card covers the neighbouring date').toBe(true)
  await page.touchscreen.tap(at.x, at.y)
  const row = await rowText(page, ONE_ITEM.name)
  await expect(page.getByTestId('chart-tooltip-date')).toHaveText(row.date)
  await expect(tooltip(page).getByTestId('chart-tooltip-item')).toHaveCount(1)
})

test('arrow keys scroll the page at the limit of the card', async ({ page }) => {
  await openForecast(page, MANY_DATA)
  await target(page, '2026-03-20').focus()
  const tip = tooltip(page)
  await expect(tip).toBeVisible()
  const atBottom = () => tip.evaluate((el) => el.scrollTop + el.clientHeight >= el.scrollHeight - 1)
  for (let i = 0; i < 80 && !(await atBottom()); i += 1) await page.keyboard.press('PageDown')
  expect(await atBottom(), 'the card is at its end').toBe(true)
  const room = await page.evaluate(() => document.documentElement.scrollHeight - window.innerHeight - window.scrollY)
  expect(room, 'the page has room to scroll').toBeGreaterThan(50)
  const before = await page.evaluate(() => window.scrollY)
  await page.keyboard.press('PageDown')
  await expect.poll(() => page.evaluate(() => window.scrollY), { message: 'the page scrolled' }).toBeGreaterThan(before)
  await expect(target(page, '2026-03-20')).toBeFocused()
})
