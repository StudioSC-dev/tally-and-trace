// STU-688 and STU-994: Home leads with one dark panel. Current liquidity is the largest text on the page, net worth
// sits beside it (under it on a phone), each with how it has moved since a date, and the selected period's In, Out and
// Net under them. The quick balances come second and the Next 60 days third (docs/design-system.md, "Layout
// concept"). The API is faked in the browser with the shared household fixture; there is no backend.
import path from 'node:path'
import { expect, test } from '@playwright/test'
import type { Locator, Page, Route } from '@playwright/test'
import type { ComparedFigure, DashboardComparison, DashboardSnapshot, HeadlineCurrencyRow } from '@tally-trace/shared'
import { HOUSEHOLD_NOW, PROJECTION, household, noAccountsHousehold, householdSaveRoutes, householdCreateRoutes, householdDialogRoutes, mockHousehold, noHistoryComparison, periodSummaryFor, periodSummaryRoute, withDollars, withFxNotice, withProjection } from './support/fixtures/household'
import type { HouseholdData } from './support/fixtures/household'
import { addRoutes, mockApi } from './support/mockApi'
import type { ApiMock } from './support/mockApi'
import { chooseAccount } from './support/accountSelect'
import { addButton } from './support/add'
import { contrast as contrastOf } from './support/contrast'
import { shot } from './support/shot'
import { descriptionBox } from './support/entryForm'
import { dueOnHome, payableOf } from './support/homeDue'
import { pickTag } from './support/tagFilter'
import fs from 'node:fs'
import { fileURLToPath } from 'node:url'
import { BALANCE, CREDIT_LINE, DETAILS, FORECAST, HOME, MODES, NET_WORTH, WIDTHS, expectMode, figuresIn, setMode } from './support/fitted'
import type { Figure as Fitted, Panel } from './support/fitted'
import { LAYOUT_PARTS, layoutOf } from './support/layoutParts'

/** How long a page may take to first render: the dev server compiles each route on its first visit. */
const READY_MS = 15_000

/** The first viewport's height in each project (playwright.config.ts). */
const VIEWPORT_HEIGHT: Record<string, number> = { desktop: 900, phone: 844 }

/** The two figures' type (docs/design-system.md, Type): the leading figure and net worth, by project. */
const FIGURE_FONT: Record<string, { lead: string; net: string }> = { desktop: { lead: '56px', net: '30px' }, phone: { lead: '34px', net: '24px' } }

/** The fixture's peso balances today. */
const BALANCES = household.snapshot.balances.by_currency[0]

/**
 * The dashboard's period windows on the fixture's Manila day (2026-03-12), by day: a week is the last 7 days including
 * today, a month and a year run from their first day to today.
 */
const WINDOWS = {
  week: { start: '2026-03-06', end: '2026-03-12' },
  month: { start: '2026-03-01', end: '2026-03-12' },
  year: { start: '2026-01-01', end: '2026-03-12' },
} as const
type Period = keyof typeof WINDOWS

/** A peso amount as the app writes it: a minus sign (U+2212) before a negative, grouped digits, two decimals. */
const peso = (amount: number): string =>
  `${amount < 0 ? '−' : ''}₱${Math.abs(amount).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`

/** The In, Out and Net texts the fixture gives for a period. */
function expectedTotals(period: Period): string[] {
  const row = periodSummaryFor(household, WINDOWS[period].start, WINDOWS[period].end).by_currency[0]
  return [peso(row.total_income), peso(row.total_expenses), peso(row.net_flow)]
}

const leading = (page: Page): Locator => page.getByTestId('leading-figure')
const netWorth = (page: Page): Locator => page.getByTestId('net-worth')
const liquidityLine = (page: Page): Locator => page.getByTestId('liquidity-change')
const netLine = (page: Page): Locator => page.getByTestId('net-worth-change')
const figure = (page: Page): Locator => page.getByTestId('leading-figure-amount')
const quickBalances = (page: Page): Locator => page.getByTestId('quick-balances')
const timeline = (page: Page): Locator => page.getByTestId('next-days')
/** The In, Out and Net values, in that order. */
const totals = (page: Page): Locator[] => ['period-income', 'period-expenses', 'period-net-flow'].map((id) => leading(page).getByTestId(id))
const totalsText = async (page: Page): Promise<string[]> => Promise.all(totals(page).map(async (t) => (await t.innerText()).trim()))

/** Opens the dashboard signed in, once the leading figure, the quick balances and the fonts are in. */
async function open(page: Page, data: HouseholdData = household, extra: () => Promise<unknown> = async () => undefined): Promise<ApiMock> {
  const api = await mockHousehold(page, data)
  await extra()
  await page.goto('/')
  await expect(figure(page)).toBeVisible({ timeout: READY_MS })
  await expect(page.getByTestId('quick-balance-tile').first()).toBeVisible({ timeout: READY_MS })
  await page.waitForLoadState('networkidle')
  await page.evaluate(() => document.fonts.ready)
  return api
}

/** A screenshot of the first viewport only, saved under `shot()`'s naming. */
async function viewportShot(page: Page, name: string): Promise<void> {
  const info = test.info()
  const spec = path.basename(info.file).replace(/\.spec\.ts$/, '')
  await page.screenshot({ path: path.join(info.project.outputDir, 'screens', `${spec}-${name}-${info.project.name}.png`), animations: 'disabled' })
}

async function boxOf(el: Locator): Promise<{ x: number; y: number; width: number; height: number }> {
  const b = await el.boundingBox()
  if (!b) throw new Error('element has no box')
  return b
}

// ─── AC1 ────────────────────────────────────────────────────────────────────────────────────────

test('leading figure is in the first viewport', async ({ page }, testInfo) => {
  await open(page)
  const box = await boxOf(leading(page))
  const height = VIEWPORT_HEIGHT[testInfo.project.name]
  expect(box.y, 'the leading panel starts inside the first viewport').toBeGreaterThanOrEqual(0)
  expect(box.y + box.height, `the leading panel's bottom is at most ${height}, inside the first viewport`).toBeLessThanOrEqual(height)
  await expect(leading(page), 'the panel names its figure').toContainText('Current liquidity')
  await expect(figure(page), "the figure is the fixture's liquidity").toHaveText(peso(BALANCES.liquidity))
  await viewportShot(page, 'first-viewport')
})

/** docs/design-system.md, Spacing: the leading panel's inner space, and the period's rows on a phone. */
const PANEL_PADDING: Record<string, string> = { desktop: '28px', phone: '20px' }

test('the leading panel uses the documented spacing', async ({ page }, testInfo) => {
  await open(page)
  const padding = await leading(page).evaluate((e) => {
    const s = getComputedStyle(e)
    return [s.paddingTop, s.paddingRight, s.paddingBottom, s.paddingLeft]
  })
  expect(padding, 'the leading panel pads the same on every side').toEqual(new Array(4).fill(PANEL_PADDING[testInfo.project.name]))
  const boxes = await leading(page).getByTestId('period-row').evaluateAll((rows) => rows.map((r) => ({ y: r.getBoundingClientRect().y, height: r.getBoundingClientRect().height })))
  if (testInfo.project.name === 'phone') expect(boxes.map((b) => b.height), 'In, Out and Net are 64px rows').toEqual([64, 64, 64])
  else expect(new Set(boxes.map((b) => b.y)).size, 'In, Out and Net share one line').toBe(1)
  await shot(page, 'spacing')
})

// ─── AC2 ────────────────────────────────────────────────────────────────────────────────────────

test('the leading figure is the largest text', async ({ page }, testInfo) => {
  await open(page)
  const font = await figure(page).evaluate((e) => {
    const s = getComputedStyle(e)
    return { size: s.fontSize, lineHeight: s.lineHeight, weight: s.fontWeight }
  })
  const want = FIGURE_FONT[testInfo.project.name]
  expect(font, 'the leading figure has the documented size at 600').toMatchObject({ size: want.lead, weight: '600' })
  await expect(netWorth(page), 'net worth is the smaller figure').toHaveCSS('font-size', want.net)
  // Every visible element that draws text of its own, other than the figure, with its computed font size.
  const large = await page.evaluate(() => {
    const own = (e: Element): string => [...e.childNodes].filter((n) => n.nodeType === Node.TEXT_NODE).map((n) => n.textContent ?? '').join('').trim()
    return [...document.body.querySelectorAll('*')]
      .filter((e) => e.getAttribute('data-testid') !== 'leading-figure-amount' && own(e) !== '')
      .filter((e) => {
        const r = e.getBoundingClientRect()
        const s = getComputedStyle(e)
        return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none'
      })
      .filter((e) => parseFloat(getComputedStyle(e).fontSize) >= 32)
      .map((e) => `${e.tagName.toLowerCase()} "${own(e).slice(0, 30)}" ${getComputedStyle(e).fontSize}`)
  })
  expect(large, 'no other visible text on the dashboard is 32px or larger').toEqual([])
  await shot(page, 'largest-text')
})

// ─── AC3 ────────────────────────────────────────────────────────────────────────────────────────

/** Each period, reached by the toggle from another one: the default month, or the week for the month itself. */
const PERIOD_CASES: readonly { period: Period; from: Period }[] = [
  { period: 'week', from: 'month' },
  { period: 'month', from: 'week' },
  { period: 'year', from: 'month' },
]

for (const c of PERIOD_CASES) {
  test(`period totals sit with the leading figure: ${c.period}`, async ({ page }, testInfo) => {
    await open(page, household, () => addRoutes(page, [periodSummaryRoute(household)]))
    const group = page.getByRole('group', { name: 'Period for actual totals' })
    const want = expectedTotals(c.period)
    const before = expectedTotals(c.from)
    expect(want, `the fixture's ${c.period} totals differ from its ${c.from} totals`).not.toEqual(before)
    if (c.from !== 'month') await group.getByRole('button', { name: c.from }).click()
    await expect.poll(() => totalsText(page), { message: `the panel starts on the ${c.from} totals` }).toEqual(before)
    await group.getByRole('button', { name: c.period }).click()
    await expect.poll(() => totalsText(page), { message: `the toggle changes In, Out and Net to the ${c.period} totals` }).toEqual(want)
    for (const t of totals(page)) await expect(t, 'each period value is inside the leading panel').toHaveCount(1)
    const boxes = await Promise.all(totals(page).map(boxOf))
    if (testInfo.project.name === 'phone') {
      const rights = boxes.map((b) => b.x + b.width)
      expect(Math.max(...rights) - Math.min(...rights), `In, Out and Net share one right edge (${rights.join(', ')})`).toBeLessThanOrEqual(1)
    } else {
      // One line at 1440 and at 768, three rows at 360.
      expect(new Set(boxes.map((b) => Math.round(b.y))).size, 'one line').toBe(1)
      await page.setViewportSize({ width: 768, height: 900 })
      await expect.poll(async () => new Set((await Promise.all(totals(page).map(boxOf))).map((b) => Math.round(b.y))).size, { message: 'one line at 768' }).toBe(1)
      await page.setViewportSize({ width: 360, height: 780 })
      await expect.poll(async () => new Set((await Promise.all(totals(page).map(boxOf))).map((b) => Math.round(b.y))).size, { message: 'three rows at 360' }).toBe(3)
    }
    await shot(page, `period-${c.period}`)
  })
}

// ─── AC4 ────────────────────────────────────────────────────────────────────────────────────────

test('dashboard order is figure, due next, accounts, chart', async ({ page }) => {
  await open(page)
  await expect(timeline(page)).toBeVisible()
  const sections = [leading(page), page.getByTestId('due-next'), quickBalances(page), timeline(page)]
  const handles = await Promise.all(sections.map((s) => s.elementHandle()))
  const following = await page.evaluate(([a, b, c, d]) => {
    const follows = (x: Node | null, y: Node | null): boolean => !!x && !!y && (x.compareDocumentPosition(y) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0
    return [follows(a, b), follows(b, c), follows(c, d)]
  }, handles)
  expect(following, 'in the document: the leading figure, Due next, the quick balances, then the next 60 days').toEqual([true, true, true])
  const ys = await Promise.all(sections.map(async (s) => (await boxOf(s)).y))
  expect(ys, 'each below the one before').toEqual([...ys].sort((a, b) => a - b))
  await shot(page, 'order')
})

// ─── AC5 ────────────────────────────────────────────────────────────────────────────────────────

/**
 * The snapshot held on the busy month, and on the same month with exchange-rate facts, whose FX notice only appears once
 * the snapshot lands: neither may move the quick balances.
 */
/** Due next waits at the height of five rows (STU-997), so with five of them nothing below moves. A sixth brings the "more" button. */
const fiveDue = (data: HouseholdData): HouseholdData =>
  dueOnHome({ payables: [1, 2, 3, 4, 5].map((n) => payableOf(`Bill ${n}`, 8000 + n, `2026-03-${12 + n}`, 100 * n)) }, data)
const HELD_CASES: readonly { name: string; data: HouseholdData; fx: boolean }[] = [
  { name: 'busy month', data: fiveDue(household), fx: false },
  { name: 'with an FX notice', data: fiveDue(withFxNotice(household)), fx: true },
]

for (const c of HELD_CASES) {
  test(`leading figure waits for the snapshot: ${c.name}`, async ({ page }) => {
    // Every text the figure ever shows, from the first document on.
    await page.addInitScript(() => {
      const seen: string[] = []
      ;(window as unknown as { __leadingTexts: string[] }).__leadingTexts = seen
      new MutationObserver(() => {
        const text = document.querySelector('[data-testid="leading-figure-amount"]')?.textContent?.trim()
        if (text !== undefined && seen[seen.length - 1] !== text) seen.push(text)
      }).observe(document, { subtree: true, childList: true, characterData: true })
    })
    await mockHousehold(page, c.data)
    let release = (): void => undefined
    const held = new Promise<void>((resolve) => {
      release = resolve
    })
    await page.route((url) => url.pathname.endsWith('/api/v1/dashboard/snapshot'), async (route) => {
      await held
      await route.fallback()
    })
    await page.goto('/')
    const panel = leading(page)
    const pending = panel.getByTestId('leading-figure-pending')
    await expect(pending).toBeVisible({ timeout: READY_MS })
    await expect(page.getByTestId('quick-balance-tile').first()).toBeVisible({ timeout: READY_MS })
    await page.evaluate(() => document.fonts.ready)
    await expect(pending.getByRole('status'), 'the placeholder is announced as a status').toHaveText('Loading current liquidity')
    const heldText = await panel.innerText()
    expect(heldText, 'no zero figure while the snapshot is held').not.toContain('0.00')
    expect(heldText, 'no peso zero while the snapshot is held').not.toContain('₱0')
    expect(heldText, 'no figure at all while the snapshot is held').not.toMatch(/\d/)
    await expect(figure(page)).toHaveCount(0)
    await shot(page, `snapshot-held-${c.fx ? 'fx' : 'plain'}`)
    const heldY = (await boxOf(quickBalances(page))).y
    release()
    await expect(figure(page), "the figure lands as the fixture's liquidity").toHaveText(peso(BALANCES.liquidity))
    await expect(pending).toHaveCount(0)
    if (c.fx) await expect(page.getByTestId('fx-notice'), 'the snapshot brings its FX notice').toBeVisible()
    await page.waitForLoadState('networkidle')
    const landedY = (await boxOf(quickBalances(page))).y
    expect(Math.abs(landedY - heldY), `the quick balances move ${landedY - heldY}px when the snapshot lands`).toBeLessThanOrEqual(1)
    const history = await page.evaluate(() => (window as unknown as { __leadingTexts: string[] }).__leadingTexts)
    expect(history, 'the figure only ever shows the fixture value, never a zero first').toEqual([peso(BALANCES.liquidity)])
    await shot(page, `snapshot-released-${c.fx ? 'fx' : 'plain'}`)
  })
}

// ─── AC6 ────────────────────────────────────────────────────────────────────────────────────────

test('totals appear once', async ({ page }) => {
  const data = withProjection(household)
  await open(page, data)
  const labels = (await leading(page).locator('dt').allInnerTexts()).map((t) => t.trim())
  expect(labels, 'the leading panel has one In, one Out and one Net row').toEqual(['In', 'Out', 'Net'])
  // Month end has a "Net flow to month end" of its own (STU-997).
  for (const old of ['Total income', 'Total expenses', 'Net flow']) {
    await expect(page.locator('main').getByText(old, { exact: true }), `"${old}" appears nowhere on the dashboard`).toHaveCount(0)
  }
  // Month end has its own words and the fixture's figures, below the next 60 days.
  const projection = page.getByTestId('projection')
  const projected = data.snapshot.forecast_next_3_months[0].by_currency[0]
  const rows = await projection.locator(':scope > div').evaluateAll((all) =>
    all.map((row) => [row.querySelector('dt')?.textContent?.trim() ?? '', row.querySelector('dd')?.textContent?.trim() ?? '']),
  )
  expect(rows, 'month end has its labels and fixture-driven values').toEqual([
    ['Bank and shared accounts now', peso(BALANCES.available_cash)],
    ['Expected income', peso(PROJECTION.income)],
    ['Net flow to month end', peso(projected.net)],
    ['Cash at month end', peso(projected.closing_balance)],
  ])
  const timelineBottom = await boxOf(timeline(page)).then((b) => b.y + b.height)
  expect((await boxOf(projection)).y, 'the projection sits below the next 60 days').toBeGreaterThan(timelineBottom)
  await shot(page, 'totals-once')
})


// ─── STU-994: the figures, the change lines and the two requests behind them ─────────────────────

type Balances = DashboardSnapshot['balances']['by_currency']
type Blocked = ComparedFigure['blocked_by']

const round2 = (n: number): number => Math.round(n * 100) / 100
/** The household with its peso balances changed. */
const withPesos = (change: Partial<HeadlineCurrencyRow>, data: HouseholdData = household): HouseholdData => ({
  ...data,
  snapshot: {
    ...data.snapshot,
    balances: { ...data.snapshot.balances, by_currency: data.snapshot.balances.by_currency.map((row) => (row.currency === 'PHP' ? { ...row, ...change } : row)) },
  },
})

/** A figure as the server sends it. */
const compared = (now: number, then: number, blocked_by: Blocked = []): ComparedFigure =>
  blocked_by.length > 0 ? { now: null, then: null, change: null, blocked_by } : { now, then, change: round2(now - then), blocked_by }

interface ReplyOptions {
  comparedDay?: string
  /** What liquidity and net worth have gained since the compared day, in every currency. */
  gained?: { liquidity?: number; net?: number }
  rows?: (row: Balances[number]) => { liquidity: ComparedFigure; net_worth: ComparedFigure }
}

/** `GET /dashboard/comparison` for a full year of history, its headline agreeing with `data`'s balances. */
const reply = (data: HouseholdData, { comparedDay = '2025-03-12', gained = {}, rows }: ReplyOptions = {}): DashboardComparison => ({
  ...noHistoryComparison(data.snapshot),
  compared_day: comparedDay,
  status: 'compared',
  opened_later: 0,
  by_currency: data.snapshot.balances.by_currency.map((row) => ({
    currency: row.currency,
    ...(rows?.(row) ?? {
      liquidity: compared(row.liquidity, row.liquidity - (gained.liquidity ?? 1000)),
      net_worth: compared(row.total, row.total - (gained.net ?? 2000)),
    }),
  })),
})

/** Replies by request: the `n`th gets the `n`th body, later ones the last. */
type Bodies = readonly unknown[]

/** One dashboard read whose replies the test makes up and holds. */
interface Served {
  /** The reply for the next requests, and their status. */
  set: (body: unknown, status?: number) => void
  /** Holds the requests from the `from`th on (by default, the next one); the returned function lets them go. */
  hold: (from?: number) => () => void
  /** The URLs asked for, in order. */
  urls: string[]
  /** How many replies have reached the page. */
  answered: () => number
}

async function serve(page: Page, path: 'snapshot' | 'comparison', first: Bodies): Promise<Served> {
  let bodies = first
  let status = 200
  let gate: Promise<void> | undefined
  let gated = 0
  let answered = 0
  const urls: string[] = []
  await page.route((url) => url.pathname.endsWith(`/api/v1/dashboard/${path}`), async (route: Route) => {
    const n = urls.push(route.request().url())
    const mine = { json: bodies[Math.min(n, bodies.length) - 1], status }
    if (n >= gated) await gate
    await route.fulfill(mine)
    answered += 1
  })
  return {
    set: (next, nextStatus = 200) => {
      bodies = [next]
      status = nextStatus
    },
    hold: (from = urls.length + 1) => {
      gated = from
      let release = (): void => undefined
      gate = new Promise<void>((resolve) => {
        release = resolve
      })
      return () => {
        gate = undefined
        release()
      }
    },
    urls,
    answered: () => answered,
  }
}

/** Opens Home with both reads in the test's hands; the clock can be stepped. */
async function openServed(
  page: Page,
  data: HouseholdData,
  comparison: Bodies,
  { status = 200, before }: { status?: number; before?: (served: { snapshot: Served; comparison: Served }) => void } = {},
): Promise<{ snapshot: Served; comparison: Served }> {
  await page.clock.install({ time: HOUSEHOLD_NOW })
  await mockHousehold(page, data)
  const served = { snapshot: await serve(page, 'snapshot', [data.snapshot]), comparison: await serve(page, 'comparison', comparison) }
  if (status !== 200) served.comparison.set(comparison[0], status)
  before?.(served)
  await page.goto('/')
  await expect(figure(page)).toBeVisible({ timeout: READY_MS })
  await expect(page.getByTestId('quick-balance-tile').first()).toBeVisible({ timeout: READY_MS })
  await page.evaluate(() => document.fonts.ready)
  return served
}

/** Everything in flight has landed and every timer for the next two minutes has run. */
async function settle(page: Page): Promise<void> {
  await page.waitForLoadState('networkidle')
  await page.clock.runFor(120_000)
  await page.waitForLoadState('networkidle')
}

const barLink = (page: Page, name: string): Locator => page.locator('nav.safe-area-top, nav.safe-area-bottom').getByRole('link', { name, exact: true }).filter({ visible: true })
/** Leaves Home and comes back. Accounts has to be up first: a click back before that never left, so nothing is read again. */
async function leaveAndReturn(page: Page): Promise<void> {
  await barLink(page, 'Accounts').click()
  await expect(page.getByRole('heading', { level: 1, name: 'Accounts' })).toBeVisible()
  await barLink(page, 'Home').click()
}

const comparisonText = async (line: Locator): Promise<string> => (await line.innerText()).trim().replace(/\s+/g, ' ')

const noLines = async (page: Page): Promise<void> => {
  await expect(liquidityLine(page)).toHaveCount(0)
  await expect(netLine(page)).toHaveCount(0)
}

const chooseCurrency = (page: Page, code: string): Promise<void> => page.getByRole('group', { name: 'Currency' }).getByRole('button', { name: new RegExp(code) }).click()

test('liquidity leads', async ({ page }) => {
  const data = withDollars(household)
  const dollars = { ...data, snapshot: { ...data.snapshot, balances: { ...data.snapshot.balances, by_currency: data.snapshot.balances.by_currency.map((r) => (r.currency === 'USD' ? { ...r, liquidity: 1500, total: 1250 } : r)) } } }
  await open(page, dollars)
  await expect(figure(page)).toHaveText(peso(BALANCES.liquidity))
  await expect(netWorth(page)).toHaveText(peso(BALANCES.total))
  await expect(leading(page)).toContainText('All the money you can use now: banks, shared accounts, e-wallets and cash')
  const headings = await leading(page).getByRole('heading').allInnerTexts()
  expect(headings, 'liquidity, then net worth, then the period').toEqual(['Current liquidity', 'Net worth', 'Month to date'])
  await chooseCurrency(page, 'USD')
  await expect(figure(page)).toHaveText('$1,500.00')
  await expect(netWorth(page)).toHaveText('$1,250.00')
  await shot(page, 'liquidity-leads')
})

test('long figures fit', async ({ page }) => {
  const LONG = -123456789.01
  const data = withPesos({ liquidity: LONG, total: LONG })
  await page.setViewportSize({ width: 360, height: 780 })
  await open(page, data, () => serve(page, 'comparison', [reply(data, { gained: { liquidity: -987654321, net: -987654321 } })]))
  const panel = await boxOf(leading(page))
  for (const amount of [figure(page), netWorth(page)]) {
    await expect(amount).toHaveText(peso(LONG))
    const fit = await amount.evaluate((e) => ({ over: e.scrollWidth - e.clientWidth, lines: e.getClientRects().length, height: e.getBoundingClientRect().height, size: parseFloat(getComputedStyle(e).fontSize) }))
    expect(fit.over, 'nothing of the figure is cut').toBeLessThanOrEqual(0)
    expect(fit.height, 'the figure is on one line').toBeLessThan(fit.size * 1.5)
    const box = await boxOf(amount)
    expect(box.x + box.width).toBeLessThanOrEqual(panel.x + panel.width)
  }
  const size = (amount: Locator): Promise<number> => amount.evaluate((e) => parseFloat(getComputedStyle(e).fontSize))
  expect(await size(figure(page)), 'liquidity stays the larger').toBeGreaterThan(await size(netWorth(page)))
  expect(await page.evaluate(() => document.documentElement.scrollWidth), 'no sideways scroll').toBeLessThanOrEqual(360)
  await shot(page, 'long-figures')
})

test('long figures fit: a figure too long for its place gets smaller', async ({ page }) => {
  const LONGER = -123456789012345.67
  await page.setViewportSize({ width: 360, height: 780 })
  await open(page, withPesos({ liquidity: LONGER, total: LONGER }))
  const read = (amount: Locator) => amount.evaluate((e) => ({ over: e.scrollWidth - e.clientWidth, height: e.getBoundingClientRect().height, size: parseFloat(getComputedStyle(e).fontSize) }))
  for (const [amount, usual] of [[figure(page), 34], [netWorth(page), 24]] as const) {
    await expect(amount).toHaveText(peso(LONGER))
    await expect.poll(async () => (await read(amount)).size, 'the figure gets smaller').toBeLessThan(usual)
    const fit = await read(amount)
    expect(fit.over, 'nothing of the figure is cut').toBeLessThanOrEqual(0)
    expect(fit.height, 'the figure is on one line').toBeLessThan(fit.size * 1.5)
  }
  expect((await read(figure(page))).size, 'liquidity stays the larger').toBeGreaterThan((await read(netWorth(page))).size)
  await shot(page, 'longer-figures')
})

/** A sentence's own size, and whether any of it sticks out of its place. */
const sentence = (text: Locator): Promise<{ size: number; over: number; height: number }> =>
  text.evaluate((e) => ({ size: parseFloat(getComputedStyle(e).fontSize), over: e.scrollWidth - e.clientWidth, height: e.getBoundingClientRect().height }))
/** The words of a change line, without its arrow. */
const words = (line: Locator): Locator => line.locator('.tnum')

for (const width of [360, 768, 1024]) {
  test(`sentences keep their size beside each other: ${width}px`, async ({ page }) => {
    // The fixture's liquidity with the ticket's sentences.
    const data = withPesos({ total: round2(BALANCES.liquidity - 231142.3) })
    await page.setViewportSize({ width, height: 900 })
    await open(page, data, () => serve(page, 'comparison', [reply(data, { gained: { liquidity: 84507, net: 84507 } })]))
    await expect(page.getByTestId('owed')).toHaveText('After ₱231,142.30 owed on cards and loans')
    await expect(liquidityLine(page)).toContainText('Up ₱84,507')
    for (const text of [words(liquidityLine(page)), words(netLine(page)), page.getByTestId('owed')]) {
      const read = await sentence(text)
      expect(read.size, `${await text.innerText()} stays 14px`).toBe(14)
      expect(read.over, 'nothing of it is cut').toBeLessThanOrEqual(0)
    }
    const size = async (amount: Locator): Promise<number> => (await sentence(amount)).size
    expect(await size(figure(page)), 'liquidity is still the larger').toBeGreaterThan(await size(netWorth(page)))
    const boxes = [await boxOf(figure(page)), await boxOf(netWorth(page))]
    if (width >= 768) expect(boxes[1].x, 'net worth is beside liquidity').toBeGreaterThan(boxes[0].x + boxes[0].width - 1)
    else expect(boxes[1].y, 'net worth is under liquidity').toBeGreaterThan(boxes[0].y)
    for (const theme of ['light', 'dark']) {
      await page.evaluate((t) => document.documentElement.setAttribute('data-theme', t), theme)
      await shot(page, `sentences-${width}-${theme}`)
    }
  })
}

for (const width of [360, 768]) {
  test(`a sentence wraps rather than go under 12px: ${width}px`, async ({ page }) => {
    const data = withPesos({ total: -9_000_000_000_000_000 })
    await page.setViewportSize({ width, height: 900 })
    await open(page, data)
    const owed = page.getByTestId('owed')
    await expect(owed).toContainText('owed on cards and loans')
    await expect.poll(async () => (await sentence(owed)).size).toBe(12)
    const read = await sentence(owed)
    expect(read.over, 'nothing of it is cut').toBeLessThanOrEqual(0)
    expect(read.height, 'it takes a second line').toBeGreaterThan(20)
  })
}

for (const width of [360, 768]) {
  test(`an amount is never cut or wrapped: ${width}px`, async ({ page }) => {
    const huge = 9_000_000_000_000_000
    await page.setViewportSize({ width, height: 900 })
    await mockHousehold(page, household)
    const summary = periodSummaryFor(household, '2000-01-01', '2100-01-01')
    const by_currency = summary.by_currency.map((row) => ({ ...row, total_income: huge, total_expenses: huge, net_flow: -huge }))
    await page.route((url) => url.pathname.endsWith('/api/v1/transactions/summary/period'), (route) => route.fulfill({ json: { ...summary, by_currency } }))
    await page.goto('/')
    for (const id of ['income', 'expenses', 'net-flow']) {
      const amount = page.getByTestId(`period-${id}`)
      await expect(amount).toContainText('9,000,000', { timeout: READY_MS })
      await expect.poll(async () => (await sentence(amount)).over, `${id} is whole`).toBeLessThanOrEqual(0)
      const lines = await amount.evaluate((e) => {
        const text = document.createRange()
        text.selectNodeContents(e)
        return new Set([...text.getClientRects()].map((r) => Math.round(r.y))).size
      })
      expect(lines, `${id} is on one line`).toBe(1)
      const [box, panel] = [await boxOf(amount), await boxOf(leading(page))]
      expect(box.x + box.width, `${id} stays in the panel`).toBeLessThanOrEqual(panel.x + panel.width)
    }
    await shot(page, `amounts-${width}`)
  })
}

test('a shrunk change line takes its size back as a sentence', async ({ page }) => {
  const data = withDollars(household)
  const rows = (row: Balances[number]) =>
    row.currency === 'PHP'
      ? { liquidity: compared(row.liquidity, row.liquidity + 9_000_000_000_000), net_worth: compared(row.total, row.total - 1) }
      : { liquidity: compared(row.liquidity, row.liquidity - 1, ['currency_changed']), net_worth: compared(row.total, row.total - 1, ['currency_changed']) }
  await page.setViewportSize({ width: 360, height: 900 })
  await open(page, data, () => serve(page, 'comparison', [reply(data, { rows })]))
  const text = words(liquidityLine(page))
  await expect(text).toContainText('Down ₱9,000,000,000,000')
  await expect.poll(async () => (await sentence(text)).size, 'the long line is made smaller').toBeLessThan(14)
  await chooseCurrency(page, 'USD')
  await expect(text).toContainText("Can't compare with")
  expect((await sentence(text)).size).toBe(14)
})

test('comparison names its date', async ({ page }) => {
  const served = await openServed(page, household, [reply(household)])
  await expect.poll(() => comparisonText(liquidityLine(page))).toMatch(/ since Mar 12, 2025$/)
  await expect.poll(() => comparisonText(netLine(page))).toMatch(/ since Mar 12, 2025$/)
  served.comparison.set(reply(household, { comparedDay: '2025-10-31' }))
  await leaveAndReturn(page)
  await expect.poll(() => comparisonText(liquidityLine(page))).toMatch(/ since Oct 2025$/)
  await expect.poll(() => comparisonText(netLine(page))).toMatch(/ since Oct 2025$/)
})

test('percentage only above zero', async ({ page }) => {
  const rows = (row: Balances[number]) => ({ liquidity: compared(row.liquidity, row.liquidity - 84507), net_worth: compared(row.total, row.total + 0.49) })
  const served = await openServed(page, household, [reply(household, { rows })])
  const percent = Math.round((84507 / (BALANCES.liquidity - 84507)) * 100)
  const liquidityWant = BALANCES.liquidity - 84507 > 0 ? `Up ₱84,507 (${percent}%) since Mar 12, 2025` : 'Up ₱84,507 since Mar 12, 2025'
  await expect.poll(() => comparisonText(liquidityLine(page))).toBe(liquidityWant)
  await expect.poll(() => comparisonText(netLine(page))).toBe('No change since Mar 12, 2025')
  await expect(netLine(page).locator('[data-icon]'), 'no arrow for no change').toHaveCount(0)
  await expect(liquidityLine(page).locator('[data-icon]'), 'liquidity has no arrow').toHaveCount(0)
  for (const [then, text, icon] of [
    [BALANCES.total - 0.5, 'Up ₱1 (under 1%) since Mar 12, 2025', 'up'],
    [BALANCES.total + 1000, `Down ₱1,000 (under 1%) since Mar 12, 2025`, 'down'],
    [-500, `Up ₱${Math.round(BALANCES.total + 500).toLocaleString('en-US')} since Mar 12, 2025`, 'up'],
  ] as const) {
    const share = (Math.abs(BALANCES.total - then) / then) * 100
    const want = then > 0 && share >= 1 ? text.replace('under 1%', `${Math.round(share)}%`) : text
    served.comparison.set(reply(household, { rows: (row) => ({ liquidity: compared(row.liquidity, row.liquidity - 1), net_worth: compared(row.total, then) }) }))
    await leaveAndReturn(page)
    await expect.poll(() => comparisonText(netLine(page))).toBe(want)
    await expect(netLine(page).locator(`[data-icon="${icon}"]`)).toHaveCount(1)
  }
})

test('household accounts in the headline', async ({ page }) => {
  // The headline holds an account seen only through a Household tag: liquidity's `now` is 500 short of it.
  const rows = (row: Balances[number]) => ({ liquidity: compared(row.liquidity - 500, row.liquidity - 700), net_worth: compared(row.total, row.total - 100) })
  await openServed(page, household, [{ ...reply(household, { rows }), left_out: 1 }])
  await expect.poll(() => comparisonText(liquidityLine(page)), "the change is the server's").toMatch(/^Up ₱200 .*since Mar 12, 2025 Household-only accounts not included$/)
  await expect(netLine(page)).not.toContainText('Household-only')
})

test('says what prevents it', async ({ page }) => {
  const data = withDollars(household)
  const text = {
    closed_with_balance: 'An account was closed with a balance left.',
    currency_changed: "An account's currency was changed.",
    both: 'An account was closed with a balance left, and a currency was changed.',
  }
  const blocking = (liquidity: Blocked, net: Blocked, pesoNet: Blocked) => (row: Balances[number]) =>
    row.currency === 'USD'
      ? { liquidity: compared(row.liquidity, 0, liquidity), net_worth: compared(row.total, 0, net) }
      : { liquidity: compared(row.liquidity, row.liquidity - 1000), net_worth: compared(row.total, 0, pesoNet) }
  const served = await openServed(page, data, [reply(data, { rows: blocking(['closed_with_balance'], ['currency_changed'], ['closed_with_balance', 'currency_changed']) })])
  await expect.poll(() => comparisonText(netLine(page))).toBe(`Can't compare with Mar 12, 2025. ${text.both}`)
  await expect(liquidityLine(page), 'liquidity keeps its line').toContainText('since Mar 12, 2025')
  await expect(netLine(page).locator('[data-icon]')).toHaveCount(0)
  await chooseCurrency(page, 'USD')
  await expect.poll(() => comparisonText(liquidityLine(page))).toBe(`Can't compare with Mar 12, 2025. ${text.closed_with_balance}`)
  await expect.poll(() => comparisonText(netLine(page))).toBe(`Can't compare with Mar 12, 2025. ${text.currency_changed}`)
  served.comparison.set(reply(data, { comparedDay: '2025-10-31', rows: blocking(['currency_changed'], ['closed_with_balance', 'currency_changed'], ['closed_with_balance']) }))
  await leaveAndReturn(page)
  await expect.poll(() => comparisonText(netLine(page))).toBe(`Can't compare with Oct 2025. ${text.closed_with_balance}`)
  await chooseCurrency(page, 'USD')
  await expect.poll(() => comparisonText(liquidityLine(page))).toBe(`Can't compare with Oct 2025. ${text.currency_changed}`)
  await expect.poll(() => comparisonText(netLine(page))).toBe(`Can't compare with Oct 2025. ${text.both}`)
  await shot(page, 'blocked')
})

const MISSING: readonly { name: string; body: DashboardComparison | { detail: string }; status: number }[] = [
  { name: 'a failed read', body: { detail: 'no' }, status: 500 },
  { name: 'no history', body: noHistoryComparison(household.snapshot), status: 200 },
  { name: 'the first month', body: { ...reply(household), status: 'first_month', compared_day: null, by_currency: [] }, status: 200 },
  { name: 'no row for the currency', body: { ...reply(household), by_currency: [] }, status: 200 },
]

test('comparison missing', async ({ page }) => {
  const served = await openServed(page, household, [MISSING[0].body], { status: MISSING[0].status })
  for (const [i, c] of MISSING.entries()) {
    if (i > 0) {
      served.comparison.set(c.body, c.status)
      await leaveAndReturn(page)
    }
    await settle(page)
    await expect(figure(page), c.name).toHaveText(peso(BALANCES.liquidity))
    await noLines(page)
    await expect(leading(page).getByRole('button'), `${c.name}: no button`).toHaveCount(0)
    await expect(page.getByTestId('refresh-notice'), `${c.name}: no notice`).toHaveCount(0)
  }
  // A line, then a read that fails with the same figures on screen: the line stays.
  served.comparison.set(reply(household))
  await leaveAndReturn(page)
  await expect(netLine(page)).toBeVisible()
  const before = await comparisonText(netLine(page))
  served.comparison.set({ detail: 'no' }, 500)
  const asked = served.comparison.urls.length
  await leaveAndReturn(page)
  await settle(page)
  expect(served.comparison.urls.length).toBeGreaterThan(asked)
  await expect.poll(() => comparisonText(netLine(page))).toBe(before)
  await expect(page.getByTestId('refresh-notice')).toHaveCount(0)
})

test('home does not wait for the comparison', async ({ page }) => {
  await page.clock.install({ time: HOUSEHOLD_NOW })
  await mockHousehold(page, household)
  const comparison = await serve(page, 'comparison', [reply(household)])
  const release = comparison.hold()
  await page.goto('/')
  await expect(figure(page)).toHaveText(peso(BALANCES.liquidity), { timeout: READY_MS })
  await expect(netWorth(page)).toBeVisible()
  await expect(page.getByTestId('period-income')).toBeVisible()
  await expect(page.getByTestId('quick-balance-tile').first()).toBeVisible()
  await page.evaluate(() => document.fonts.ready)
  await noLines(page)
  const parts = [leading(page), figure(page), netWorth(page), page.getByTestId('owed'), page.getByTestId('actual-totals'), quickBalances(page)]
  const before = await Promise.all(parts.map(boxOf))
  release()
  await expect(liquidityLine(page)).toBeVisible()
  await expect(netLine(page)).toBeVisible()
  const after = await Promise.all(parts.map(boxOf))
  for (const [i, box] of after.entries()) {
    for (const side of ['x', 'y', 'width', 'height'] as const) expect(Math.abs(box[side] - before[i][side]), `part ${i} ${side}`).toBeLessThanOrEqual(1)
  }
})

/** The snapshot's figures with 100 more in pesos, which a comparison read earlier can't agree with. */
const MOVED = withPesos({ liquidity: round2(BALANCES.liquidity + 100), total: round2(BALANCES.total + 100) })

test('comparison from other figures', async ({ page }) => {
  // The first comparison is from other figures; the second agrees.
  let release = (): void => undefined
  const served = await openServed(page, household, [reply(MOVED), reply(household)], {
    before: ({ comparison }) => {
      release = comparison.hold(2)
    },
  })
  await expect.poll(() => served.comparison.urls.length, { message: 'one more comparison request' }).toBe(2)
  await expect(figure(page)).toHaveText(peso(BALANCES.liquidity))
  await expect(netWorth(page)).toHaveText(peso(BALANCES.total))
  await noLines(page)
  release()
  await expect(liquidityLine(page)).toBeVisible()
  await settle(page)
  expect([served.snapshot.urls.length, served.comparison.urls.length]).toEqual([2, 2])

  // Both stay apart: one more request each, then nothing.
  served.comparison.set(reply(MOVED))
  await leaveAndReturn(page)
  await expect.poll(() => served.comparison.urls.length).toBe(4)
  await expect.poll(() => served.comparison.answered()).toBe(4)
  await expect.poll(() => served.snapshot.answered()).toBe(4)
  await settle(page)
  expect([served.snapshot.urls.length, served.comparison.urls.length]).toEqual([4, 4])
  await expect(figure(page)).toHaveText(peso(BALANCES.liquidity))
  await noLines(page)
})

test('one extra read per refresh', async ({ page }) => {
  const data = withDollars(household)
  const apart = { ...reply(data), headline: reply(data).headline.map((r) => ({ ...r, liquidity: r.liquidity + 1 })) }
  const served = await openServed(page, data, [apart])
  const asked = (): number[] => [served.snapshot.urls.length, served.comparison.urls.length]
  await expect.poll(asked).toEqual([2, 2])
  await expect.poll(() => served.comparison.answered()).toBe(2)
  await settle(page)
  expect(asked()).toEqual([2, 2])

  await page.getByRole('group', { name: 'Period for actual totals' }).getByRole('button', { name: 'year' }).click()
  await chooseCurrency(page, 'USD')
  await settle(page)
  expect(asked(), 'a period or currency change sends neither').toEqual([2, 2])
  await pickTag(page, 'Household')
  await expect.poll(asked, { message: 'a tag reads its own snapshot' }).toEqual([3, 2])
  await settle(page)
  expect(asked(), 'a tag reads its own snapshot and no comparison').toEqual([3, 2])

  await leaveAndReturn(page)
  await expect.poll(() => served.comparison.urls.length, { message: 'the return and its one extra read' }).toBe(4)
  await expect.poll(() => served.comparison.answered()).toBe(4)
  await settle(page)
  expect(served.comparison.urls.length).toBe(4)
  await noLines(page)
})

/** Opens Add from the bar, fills the form and submits it. */
async function submitEntry(page: Page): Promise<void> {
  await addButton(page).click()
  const form = page.locator('.modal-backdrop form')
  await descriptionBox(form).fill('Laptop stand')
  await form.locator('input[type="number"][placeholder="0.00"]').first().fill('100')
  await chooseAccount(form, 'account_id', 'HSBC Red Mastercard')
  await form.getByRole('button', { name: 'Save', exact: true }).click()
}

/** Starts a save on Activity, held on its way, and comes to Home; the returned function lets the save through. */
async function saveFromActivity(page: Page, comparisons: Bodies = [reply(household)]): Promise<{ finish: () => void; served: { snapshot: Served; comparison: Served } }> {
  await page.clock.install({ time: HOUSEHOLD_NOW })
  await mockHousehold(page, household)
  await mockApi(page, [...householdCreateRoutes(household), ...householdDialogRoutes(household), ...householdSaveRoutes(household)])
  const served = { snapshot: await serve(page, 'snapshot', [household.snapshot]), comparison: await serve(page, 'comparison', comparisons) }
  let release = (): void => undefined
  const held = new Promise<void>((resolve) => {
    release = resolve
  })
  let saves = 0
  await page.route((url) => url.pathname.endsWith('/api/v1/transactions/'), async (route) => {
    if (route.request().method() !== 'POST') return route.fallback()
    saves += 1
    await held
    await route.fallback()
  })
  await page.goto('/transactions')
  await submitEntry(page)
  await expect.poll(() => saves).toBe(1)
  // Activity reads the bills itself, for its line about them (STU-996).
  await expect.poll(served.snapshot.answered).toBe(1)
  await barLink(page, 'Home').click()
  await expect(figure(page)).toBeVisible({ timeout: READY_MS })
  await expect.poll(() => served.snapshot.answered() === served.snapshot.urls.length && served.comparison.answered() === served.comparison.urls.length).toBe(true)
  // No stepping here: the held save would reach its time limit and fail.
  return { served, finish: release }
}

test('one extra read per refresh: after a save from Home', async ({ page }) => {
  // The pair stays apart throughout.
  const { served, finish } = await saveFromActivity(page, [reply(MOVED)])
  // Home's reads: the first one of the snapshot was Activity's.
  const asked = (): number[] => [served.snapshot.urls.length - 1, served.comparison.urls.length]
  const answered = (): number[] => [served.snapshot.answered() - 1, served.comparison.answered()]
  await expect.poll(asked, { message: 'the visit and its one extra read' }).toEqual([2, 2])
  await expect.poll(answered).toEqual([2, 2])
  await noLines(page)
  // The save lands while Home is up.
  finish()
  await expect.poll(asked, { message: 'the save and exactly one more extra read' }).toEqual([4, 4])
  await expect.poll(answered).toEqual([4, 4])
  await settle(page)
  expect(asked()).toEqual([4, 4])
  await noLines(page)
})

for (const outcome of ['held', 'failed'] as const) {
  test(`a kept copy never replaces newer balances: ${outcome}`, async ({ page }) => {
    await page.clock.install({ time: HOUSEHOLD_NOW })
    await mockHousehold(page, household)
    await mockApi(page, [...householdCreateRoutes(household), ...householdDialogRoutes(household), ...householdSaveRoutes(household)])
    const served = { snapshot: await serve(page, 'snapshot', [household.snapshot]), comparison: await serve(page, 'comparison', [reply(household)]) }
    const landed = (): Promise<void> => expect.poll(() => served.snapshot.answered()).toBe(served.snapshot.urls.length)
    const newest = async (): Promise<void> => {
      await expect(figure(page)).toHaveText(peso(BALANCES.liquidity + 100))
      await expect(netWorth(page)).toHaveText(peso(BALANCES.total + 100))
    }
    await page.goto('/')
    await expect(liquidityLine(page)).toBeVisible({ timeout: READY_MS })
    // The tag is viewed once, then cleared, so the visit keeps a copy of it from before the save.
    await pickTag(page, 'Household')
    await expect.poll(() => served.snapshot.urls.length).toBe(2)
    await landed()
    // A copy is kept once the page has drawn the answer, which is later than the answer was sent.
    await expect(page.getByTestId('projection')).toBeVisible()
    await pickTag(page, null)
    await expect.poll(() => served.snapshot.urls.length).toBe(3)
    await landed()

    await barLink(page, 'Activity').click()
    served.snapshot.set(MOVED.snapshot)
    served.comparison.set(reply(MOVED))
    await submitEntry(page)
    await expect(page.locator('.modal-backdrop')).toHaveCount(0)
    await barLink(page, 'Home').click()
    await newest()
    await expect(liquidityLine(page)).toBeVisible()
    await landed()
    await settle(page)
    const before = [served.snapshot.urls.length, served.comparison.urls.length]

    let release = (): void => undefined
    if (outcome === 'held') release = served.snapshot.hold()
    else served.snapshot.set({ detail: 'boom' }, 500)
    await pickTag(page, 'Household')
    await expect.poll(() => served.snapshot.urls.length).toBe(before[0] + 1)
    if (outcome === 'failed') await landed()
    await page.clock.runFor(1_000)
    await newest()
    await expect(liquidityLine(page)).toBeVisible()
    await expect(netLine(page)).toBeVisible()
    expect([served.snapshot.urls.length, served.comparison.urls.length], 'the tag reads its snapshot and nothing extra').toEqual([before[0] + 1, before[1]])
    release()
    if (outcome === 'held') await landed()

    // A return shows the kept balances at once, with its own read still out.
    const again = served.snapshot.hold()
    await barLink(page, 'Accounts').click()
    await expect(page.getByRole('heading', { level: 1, name: 'Accounts' })).toBeVisible()
    await barLink(page, 'Home').click()
    await newest()
    again()
  })
}

test('a kept copy never replaces newer balances: a cached tag picked again', async ({ page }) => {
  await page.clock.install({ time: HOUSEHOLD_NOW })
  await mockHousehold(page, household)
  const served = { snapshot: await serve(page, 'snapshot', [household.snapshot]), comparison: await serve(page, 'comparison', [reply(household)]) }
  const landed = (): Promise<void> => expect.poll(() => served.snapshot.answered()).toBe(served.snapshot.urls.length)
  await page.goto('/')
  await expect(liquidityLine(page)).toBeVisible({ timeout: READY_MS })
  await pickTag(page, 'Household')
  await expect.poll(() => served.snapshot.urls.length).toBe(2)
  await landed()
  // Newer balances land under all tags, while the tag's older reply is still cached.
  served.snapshot.set(MOVED.snapshot)
  served.comparison.set(reply(MOVED))
  await pickTag(page, null)
  // The read of all tags, and the one extra it causes against the older comparison.
  await expect.poll(() => served.snapshot.urls.length).toBe(4)
  await landed()
  await expect(figure(page)).toHaveText(peso(BALANCES.liquidity + 100))
  const release = served.snapshot.hold()
  await pickTag(page, 'Household')
  await expect.poll(() => served.snapshot.urls.length).toBe(5)
  await page.clock.runFor(1_000)
  await expect(figure(page)).toHaveText(peso(BALANCES.liquidity + 100))
  await expect(netWorth(page)).toHaveText(peso(BALANCES.total + 100))
  release()
})

test('no old line beside a new figure', async ({ page }) => {
  const { served, finish } = await saveFromActivity(page)
  await expect(liquidityLine(page)).toBeVisible()
  await expect(netLine(page)).toBeVisible()
  const before = [served.snapshot.urls.length, served.comparison.urls.length]
  const old = [await comparisonText(liquidityLine(page)), await comparisonText(netLine(page))]
  // Every state Home passes through from here: the two figures and the two lines.
  await page.evaluate(() => {
    const seen: (string | null)[][] = []
    ;(window as unknown as { __states: (string | null)[][] }).__states = seen
    const read = () => seen.push(['leading-figure-amount', 'net-worth', 'liquidity-change', 'net-worth-change'].map((id) => document.querySelector(`[data-testid="${id}"]`)?.textContent ?? null))
    new MutationObserver(read).observe(document.body, { subtree: true, childList: true, characterData: true })
  })
  served.snapshot.set(MOVED.snapshot)
  served.comparison.set(reply(MOVED, { gained: { liquidity: 3000, net: 4000 } }))
  const release = served.comparison.hold()
  finish()
  await expect(figure(page)).toHaveText(peso(BALANCES.liquidity + 100))
  await expect.poll(() => served.snapshot.answered()).toBe(before[0] + 1)
  await page.clock.runFor(1_000)
  await noLines(page)
  expect([served.snapshot.urls.length, served.comparison.urls.length], 'one read of each for the save, no extra').toEqual(before.map((n) => n + 1))
  release()
  await expect(liquidityLine(page)).toContainText('₱3,000')
  await expect(netLine(page)).toContainText('₱4,000')
  await settle(page)
  expect([served.snapshot.urls.length, served.comparison.urls.length]).toEqual(before.map((n) => n + 1))
  const states = await page.evaluate(() => (window as unknown as { __states: (string | null)[][] }).__states)
  const newFigures = states.filter(([liquidity]) => liquidity === peso(BALANCES.liquidity + 100))
  expect(newFigures.length).toBeGreaterThan(0)
  for (const [, , liquidity, net] of newFigures) {
    expect(liquidity, 'no old line beside the new figure').not.toBe(old[0])
    expect(net).not.toBe(old[1])
  }
  for (const [figureText, , liquidity] of states) {
    if (figureText === peso(BALANCES.liquidity)) expect(liquidity ?? '', 'no new line beside the old figure').not.toContain('₱3,000')
  }
})

test('comparison is asked for once', async ({ page }) => {
  const data = withDollars(household)
  const served = await openServed(page, data, [reply(data)])
  await expect(liquidityLine(page)).toBeVisible()
  await settle(page)
  expect(served.comparison.urls.length).toBe(1)
  expect(new URL(served.comparison.urls[0]).search, 'no parameter').toBe('')
  await page.getByRole('group', { name: 'Period for actual totals' }).getByRole('button', { name: 'week' }).click()
  await chooseCurrency(page, 'USD')
  await pickTag(page, 'Household')
  await settle(page)
  expect(served.comparison.urls.length, 'period, currency and tag ask nothing').toBe(1)
  await leaveAndReturn(page)
  await expect.poll(() => served.comparison.urls.length).toBe(2)
  await settle(page)
  expect(served.comparison.urls.length, 'one more on a return').toBe(2)
})

test('comparison is asked for once: after a saved entry', async ({ page }) => {
  const { served, finish } = await saveFromActivity(page)
  const before = served.comparison.urls.length
  finish()
  await expect.poll(() => served.comparison.urls.length).toBe(before + 1)
  await settle(page)
  expect(served.comparison.urls.length).toBe(before + 1)
})

test('tag filter leaves the lead', async ({ page }) => {
  const served = await openServed(page, household, [reply(household)])
  await expect(liquidityLine(page)).toBeVisible()
  const note = 'In, Out and Net follow the tag. The two figures above are for all your accounts.'
  await expect(leading(page)).not.toContainText(note)
  const lead = async (): Promise<string[]> => Promise.all([figure(page), netWorth(page), liquidityLine(page), netLine(page)].map((l) => l.innerText()))
  const before = await lead()
  const release = served.snapshot.hold()
  await pickTag(page, 'Household')
  await expect(page.getByTestId('month-end-outline')).toBeVisible()
  expect(await lead(), 'the lead stays while the tagged snapshot loads').toEqual(before)
  await expect(leading(page)).toContainText(note)
  release()
  await expect(page.getByTestId('available-cash')).toBeVisible()
  expect(await lead()).toEqual(before)
  await shot(page, 'tag-chosen')
})

test('wallets left out of Forecast', async ({ page }) => {
  const wallet = withPesos({ liquidity: round2(BALANCES.liquidity + 1000), total: round2(BALANCES.total + 1000) }, withProjection(household))
  await open(page, wallet)
  await expect(figure(page)).toHaveText(peso(BALANCES.liquidity + 1000))
  await expect(page.getByTestId('available-cash')).toHaveText(peso(BALANCES.available_cash))
  await expect(page.getByTestId('projected-balance')).toHaveText(peso(wallet.snapshot.forecast_next_3_months[0].by_currency[0].closing_balance))
  await expect(page.locator('main')).toContainText('Bank and shared accounts now includes shared and Household accounts you can see. Cards, loans and accounts not in Forecast are left out. Cash at month end is that plus the rest of this month\'s planned flows.')
})

test('net worth says what it covers', async ({ page }) => {
  await open(page)
  await expect(leading(page)).toContainText("Based on accounts in T&T. Doesn't include your car, property or investments.")
  await expect(page.locator('main').getByText('Net worth', { exact: true })).toHaveCount(1)
  await expect(page.getByTestId('net-worth')).toHaveCount(1)
  await expect(page.getByTestId('month-end-failed')).toHaveCount(0)
})

test('owed on cards and loans', async ({ page }) => {
  const served = await openServed(page, household, [noHistoryComparison(household.snapshot)])
  const owed = page.getByTestId('owed')
  await expect(owed).toHaveText(`After ${peso(round2(BALANCES.liquidity - BALANCES.total))} owed on cards and loans`)
  for (const [total, want] of [
    [BALANCES.liquidity, 'Nothing owed on cards and loans'],
    [round2(BALANCES.liquidity + 500), 'With ₱500.00 paid ahead on cards and loans'],
  ] as const) {
    const data = withPesos({ total })
    served.snapshot.set(data.snapshot)
    served.comparison.set(noHistoryComparison(data.snapshot))
    await leaveAndReturn(page)
    await expect(owed).toHaveText(want)
  }
})

test.describe('lead states', () => {
  test('lead states: loading says nothing about what is owed', async ({ page }) => {
    await mockHousehold(page, household)
    const snapshot = await serve(page, 'snapshot', [household.snapshot])
    const release = snapshot.hold()
    await page.goto('/')
    await expect(page.getByTestId('leading-figure-pending')).toBeVisible({ timeout: READY_MS })
    await expect(page.getByTestId('net-worth-pending')).toBeVisible()
    await expect(leading(page)).not.toContainText('owed')
    await noLines(page)
    release()
  })

  test('lead states: a failed snapshot leaves In, Out and Net', async ({ page }) => {
    await mockHousehold(page, household)
    const snapshot = await serve(page, 'snapshot', [{ detail: 'no' }])
    snapshot.set({ detail: 'no' }, 500)
    await page.goto('/')
    const failed = page.getByTestId('leading-figure-failed')
    await expect(failed).toContainText('Balances and projection could not be loaded.', { timeout: READY_MS })
    await expect(page.getByTestId('period-income')).toBeVisible()
    await expect(figure(page)).toHaveCount(0)
    await expect(netWorth(page)).toHaveCount(0)
    await expect(leading(page)).not.toContainText('owed')
    await noLines(page)
    await shot(page, 'lead-failed')
    snapshot.set(household.snapshot)
    await failed.getByRole('button', { name: 'Try again' }).click()
    await expect(figure(page)).toHaveText(peso(BALANCES.liquidity))
  })

  test('lead states: a retry of a failed tag shows no figures', async ({ page }) => {
    await page.clock.install({ time: HOUSEHOLD_NOW })
    await mockHousehold(page, household)
    const served = { snapshot: await serve(page, 'snapshot', [household.snapshot]), comparison: await serve(page, 'comparison', [reply(household)]) }
    await page.goto('/')
    await expect(liquidityLine(page)).toBeVisible({ timeout: READY_MS })
    const failed = page.getByTestId('leading-figure-failed')
    const button = failed.getByRole('button', { name: 'Try again' })
    const message = async (): Promise<void> => {
      await expect(failed).toContainText('Balances and projection could not be loaded.')
      await expect(figure(page)).toHaveCount(0)
      await expect(netWorth(page)).toHaveCount(0)
      await expect(page.getByTestId('leading-figure-pending')).toHaveCount(0)
      await expect(leading(page)).not.toContainText('owed')
      await noLines(page)
    }
    const retry = async (): Promise<() => void> => {
      const release = served.snapshot.hold()
      const asked = served.snapshot.urls.length
      await button.click()
      await expect.poll(() => served.snapshot.urls.length).toBe(asked + 1)
      await page.clock.runFor(1_000)
      await message()
      await expect(button).toBeDisabled()
      return release
    }
    served.snapshot.set({ detail: 'no' }, 500)
    await pickTag(page, 'Household')
    await message()
    ;(await retry())()
    await expect(button).toBeEnabled()
    await message()
    served.snapshot.set(household.snapshot)
    ;(await retry())()
    await expect(figure(page)).toHaveText(peso(BALANCES.liquidity))
    await expect(liquidityLine(page)).toBeVisible()
  })

  test('lead states: failed period totals keep the figures', async ({ page }) => {
    await mockHousehold(page, household)
    await page.route((url) => url.pathname.endsWith('/api/v1/transactions/summary/period'), (route) => route.fulfill({ status: 500, json: { detail: 'no' } }))
    await page.goto('/')
    await expect(page.getByTestId('totals-failed')).toContainText('Period totals could not be loaded.', { timeout: READY_MS })
    await expect(figure(page)).toHaveText(peso(BALANCES.liquidity))
    await expect(netWorth(page)).toHaveText(peso(BALANCES.total))
    await expect(page.getByTestId('period-income')).toHaveCount(0)
  })

  test('lead states: kept figures stay through a failed refresh', async ({ page }) => {
    const served = await openServed(page, household, [reply(household)])
    await expect(netLine(page)).toBeVisible()
    served.snapshot.set({ detail: 'no' }, 500)
    await leaveAndReturn(page)
    await expect(page.getByTestId('refresh-notice')).toBeVisible()
    await expect(figure(page)).toHaveText(peso(BALANCES.liquidity))
    await expect(netLine(page)).toBeVisible()
  })

  test('lead states: no active account', async ({ page }) => {
    const data: HouseholdData = { ...noAccountsHousehold }
    await mockHousehold(page, data)
    await serve(page, 'comparison', [reply(data)])
    await page.goto('/')
    await expect(figure(page)).toHaveText('₱0.00', { timeout: READY_MS })
    await expect(netWorth(page)).toHaveText('₱0.00')
    await expect(leading(page)).toContainText('Add your first account to see this.')
    await expect(leading(page).getByRole('link', { name: 'Go to Accounts' })).toHaveAttribute('href', '/accounts')
    await expect(leading(page)).not.toContainText('All the money you can use now')
    await expect(leading(page)).not.toContainText('owed')
    await page.waitForLoadState('networkidle')
    await noLines(page)
    await shot(page, 'lead-no-account')
  })
})

/** Every element of the lead that draws text of its own, with its contrast on the panel's ground. */
const contrasts = async (page: Page): Promise<{ text: string; ratio: number }[]> => {
  const drawn = await leading(page).evaluate((panel) => {
    const ground = getComputedStyle(panel).backgroundColor
    return [...panel.querySelectorAll('*')]
      .filter((e) => !e.closest('.sr-only') && [...e.childNodes].some((n) => n.nodeType === Node.TEXT_NODE && (n.textContent ?? '').trim() !== ''))
      .map((e) => ({ text: (e.textContent ?? '').trim().slice(0, 40), colour: getComputedStyle(e).color, ground }))
  })
  return drawn.map((d) => ({ text: d.text, ratio: contrastOf(d.colour, d.ground) }))
}

for (const theme of ['light', 'dark'] as const) {
  test(`lead contrast: ${theme}`, async ({ page }) => {
    await page.addInitScript((t) => window.localStorage.setItem('studiosc-theme', t), theme)
    const below = withPesos({ liquidity: -4200.5, total: -9000 })
    const rows = (row: Balances[number]) => ({ liquidity: compared(row.liquidity - 5, row.liquidity + 100), net_worth: compared(row.total, 0, ['currency_changed']) })
    const served = await openServed(page, below, [reply(below, { rows })])
    await expect(netLine(page)).toBeVisible()
    await pickTag(page, 'Household')
    await expect(leading(page)).toContainText('follow the tag')
    const check = async (at: string): Promise<void> => {
      const all = await contrasts(page)
      expect(all.length, at).toBeGreaterThan(5)
      expect(all.filter((c) => c.ratio < 4.5), `${at}, ${theme}`).toEqual([])
    }
    await check('figures below zero')
    await shot(page, `lead-negative-${theme}`)
    served.snapshot.set(household.snapshot)
    served.comparison.set(reply(household))
    await leaveAndReturn(page)
    await expect(figure(page)).toHaveText(peso(BALANCES.liquidity))
    await expect(netLine(page)).toBeVisible()
    await check('figures above zero')
    await shot(page, `lead-${theme}`)
    await mockHousehold(page, household)
    served.snapshot.set({ detail: 'no' }, 500)
    await page.reload()
    await expect(page.getByTestId('leading-figure-failed')).toBeVisible({ timeout: READY_MS })
    await check('failed')
    await shot(page, `lead-failed-${theme}`)
  })
}

test('the tour names the new lead', async ({ page }) => {
  await mockHousehold(page, { ...household, user: { ...household.user, onboarding_completed: false } })
  await page.goto('/')
  const bubble = page.locator('[data-onboarding-overlay]').getByRole('dialog')
  for (let step = 1; step < 5; step++) {
    await expect(bubble.getByText(`Step ${step} of 8`, { exact: true })).toBeVisible({ timeout: READY_MS })
    await bubble.getByRole('button', { name: 'Next', exact: true }).click()
  }
  await expect(bubble.getByText('Step 5 of 8', { exact: true })).toBeVisible()
  await expect(bubble.getByRole('heading', { name: 'Current liquidity', exact: true })).toBeVisible()
  await expect(bubble).toContainText('See the money you can use now and your net worth, with the money in, money out and net for the selected period.')
})

// ─── STU-1031 ───────────────────────────────────────────────────────────────────────────────────

/** Holds the period's totals back from here on, so that their places are drawn waiting first. `release` lets them in. */
async function holdTotals(page: Page): Promise<() => Promise<void>> {
  let let_go: () => void = () => undefined
  const held = new Promise<void>((resolve) => (let_go = resolve))
  const isTotals = (url: URL): boolean => url.pathname.startsWith('/api/v1/transactions/summary')
  const handler = async (route: Route): Promise<void> => {
    await held
    await route.fallback()
  }
  await page.route(isTotals, handler)
  return async () => {
    await expect(page.getByTestId('period-income-pending')).toBeVisible({ timeout: READY_MS })
    let_go()
    await expect(page.getByTestId('period-net-flow')).toBeVisible()
    await page.unroute(isTotals, handler)
  }
}

test('amounts keep their size with motion off', async ({ page }, info) => {
  test.skip(info.project.name !== 'phone', 'on the phone')
  test.setTimeout(240_000)
  await HOME.prepare(page, false)
  /** The totals as they land in their places, which is when they were measured mid-change. */
  const arrive = async (how: 'on a load' | 'from Accounts'): Promise<Fitted[]> => {
    if (how === 'from Accounts') {
      await page.goto('/accounts')
      await expect(page.getByRole('heading', { level: 1, name: 'Accounts' })).toBeVisible({ timeout: READY_MS })
      await page.waitForLoadState('networkidle')
    }
    const release = await holdTotals(page)
    if (how === 'on a load') await page.goto('/')
    else await page.getByRole('link', { name: 'Home', exact: true }).filter({ visible: true }).click()
    await release()
    await page.waitForLoadState('networkidle')
    return figuresIn(page, HOME.scope)
  }
  await page.goto('/')
  for (const size of WIDTHS) {
    await page.setViewportSize(size)
    let moving: Fitted[] | undefined
    for (const mode of MODES) {
      await setMode(page, mode)
      for (const how of ['on a load', 'from Accounts'] as const)
        for (let time = 1; time <= 10; time++) {
          const figures = await arrive(how)
          await expectMode(page, mode)
          expect(figures).toHaveLength(3)
          moving ??= figures
          expect(figures, `${mode} at ${size.width}, ${how}, time ${time}`).toEqual(moving)
        }
    }
  }
})

/** Sizes and places measured before STU-1031's fix. `FIT_RECORD=1` with `-g "motion-on|layout stays"` writes them again. */
const BEFORE = fileURLToPath(new URL('./dashboard-leading.baseline.json', import.meta.url))
const RECORD = process.env.FIT_RECORD === '1'
function sameAsBefore(key: string, now: unknown): void {
  const all = (fs.existsSync(BEFORE) ? JSON.parse(fs.readFileSync(BEFORE, 'utf8')) : {}) as Record<string, unknown>
  if (RECORD) fs.writeFileSync(BEFORE, `${JSON.stringify({ ...all, [key]: now }, null, 1)}\n`)
  else expect(now, key).toEqual(all[key])
}

const PANELS: Panel[] = [HOME, NET_WORTH, CREDIT_LINE, BALANCE, FORECAST, DETAILS]
for (const panel of PANELS)
  test(`motion-on sizes stay the same: ${panel.name}`, async ({ page }, info) => {
    test.skip(info.project.name !== 'phone', 'on the phone')
    test.setTimeout(90_000)
    for (const big of panel === HOME ? [false] : [false, true]) {
      const open = await panel.prepare(page, big)
      for (const size of WIDTHS) {
        await page.setViewportSize(size)
        await open()
        sameAsBefore(`${panel.name} at ${size.width}${big ? ', in the billions' : ''}`, await figuresIn(page, panel.scope))
      }
    }
  })

for (const part of LAYOUT_PARTS)
  for (const width of [768, 1440]) {
    test(`layout stays the same: ${part.name} at ${width}`, async ({ page }, info) => {
      test.skip(info.project.name !== 'desktop', 'each width once')
      await page.setViewportSize({ width, height: 900 })
      sameAsBefore(`layout of ${part.name} at ${width}`, await layoutOf(page, part))
    })
  }
