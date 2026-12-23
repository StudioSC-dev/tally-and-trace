// STU-825: a Month | Year switch in the Transactions toolbar, between the search and the ‹ period › stepper. Month is
// selected on every load; Year shows 1 January to 31 December of a year (the main list still ends on today) and the
// same buttons step whole years, never past the current one. The API is faked in the browser with the shared household
// fixture; there is no backend.
//
// The clock is pinned mid-year, 2026-06-15 12:00 in Manila, and the browser runs in Manila's zone, so the browser's
// calendar (the stepper's) and Manila's day (the request cutoff, through `listBounds`) agree on the day and the year.
import AxeBuilder from '@axe-core/playwright'
import { expect, test } from '@playwright/test'
import type { Locator, Page } from '@playwright/test'
import { household, householdRoutes } from './support/fixtures/household'
import { mockApi } from './support/mockApi'
import { shot } from './support/shot'
import { signedIn } from './support/signedIn'
import { openTransactionFilters } from './support/transactions'

test.use({ timezoneId: 'Asia/Manila' })

/** The pinned clock: mid-June 2026 in Manila. */
const NOW = new Date('2026-06-15T12:00:00+08:00')
/** The Manila day on the pinned clock: the main list ends on it. */
const TODAY = '2026-06-15'
/** The smallest tap target on a coarse pointer, in CSS px (docs/design-system.md rule 9). */
const MIN_TARGET = 44
/** The phone project's viewport width (playwright.config.ts). */
const PHONE_WIDTH = 390
/** The tallest the toolbar may be (transactions-layout.spec.ts). */
const BAR_MAX = 56

/** The main list's `start_date` and `end_date` for a range of days, as `listBounds` sends them. */
const wire = (start: string, end: string): [string, string] => [`${start}T00:00:00Z`, `${end}T23:59:59.999999Z`]

/** Every main-list request's query, newest last. Upcoming (the Due card's) asks with `order=asc`; the main list sends no order. */
function recordMain(page: Page): URLSearchParams[] {
  const seen: URLSearchParams[] = []
  page.on('request', (r) => {
    const url = new URL(r.url())
    if (r.method() === 'GET' && url.pathname === '/api/v1/transactions/' && !url.searchParams.has('order')) seen.push(url.searchParams)
  })
  return seen
}

/** Runs `action` and waits for the main-list request it causes to carry `range`. */
async function expectMainAfter(seen: URLSearchParams[], action: () => Promise<void>, range: [string, string], what: string): Promise<void> {
  seen.length = 0
  await action()
  await expect
    .poll(() => {
      const last = seen[seen.length - 1]
      return last ? [last.get('start_date'), last.get('end_date')] : null
    }, `${what}: the main list's start_date and end_date`)
    .toEqual(range)
}

/** Transactions on the pinned clock, signed in as the household's user, once its first request has settled. */
async function open(page: Page): Promise<URLSearchParams[]> {
  const seen = recordMain(page)
  await page.clock.setFixedTime(NOW)
  await signedIn(page, household.user)
  await mockApi(page, householdRoutes(household))
  await page.goto('/transactions')
  await expect(page.getByRole('heading', { level: 1, name: 'Transactions' })).toBeVisible({ timeout: 15_000 })
  await page.waitForLoadState('networkidle')
  return seen
}

const periodGroup = (page: Page): Locator => page.getByRole('group', { name: 'Period' })
const option = (page: Page, name: 'Month' | 'Year'): Locator => periodGroup(page).getByRole('button', { name, exact: true })
const periodLabel = (page: Page): Locator => page.getByTestId('transactions-month').locator('span')
const previous = (page: Page, unit: 'month' | 'year'): Locator => page.getByRole('button', { name: `View previous ${unit}` })
const next = (page: Page, unit: 'month' | 'year'): Locator => page.getByRole('button', { name: `View next ${unit}` })
const panel = (page: Page): Locator => page.getByTestId('transactions-filters')
const HINT = 'Month and year navigation snap back to whole months or years. Use reset to return to the current month view.'

/** Asserts which option is pressed. */
async function expectPressed(page: Page, pressed: 'Month' | 'Year'): Promise<void> {
  await expect(option(page, 'Month')).toHaveAttribute('aria-pressed', String(pressed === 'Month'))
  await expect(option(page, 'Year')).toHaveAttribute('aria-pressed', String(pressed === 'Year'))
}

/** Types a custom start and end in the open Filters panel. */
async function typeCustom(page: Page, start: string, end: string): Promise<void> {
  await page.getByLabel('Custom start date').fill(start)
  await page.getByLabel('Custom end date').fill(end)
}

async function boxOf(el: Locator): Promise<{ x: number; y: number; width: number; height: number }> {
  const b = await el.boundingBox()
  if (!b) throw new Error('element has no box')
  return b
}

// ─── AC1 ─────────────────────────────────────────────────────────────────────────────────────────────────────

test('AC1 month is selected on load, and a chosen year survives a reload', async ({ page }) => {
  const seen = await open(page)
  await expectPressed(page, 'Month')
  await expect(periodLabel(page)).toHaveText('June 2026')
  await expect(previous(page, 'month')).toBeEnabled()
  await expect(next(page, 'month')).toBeDisabled()
  await expect.poll(() => seen.map((q) => [q.get('start_date'), q.get('end_date')]).pop(), 'the first main request').toEqual(wire('2026-06-01', TODAY))
  await shot(page, 'month-on-load')

  await expectMainAfter(seen, () => option(page, 'Year').click(), wire('2026-01-01', TODAY), 'Year')
  await expectPressed(page, 'Year')
  // STU-971: the address holds the choice, so a reload keeps Year. The bare address opens Month again.
  await expectMainAfter(seen, async () => void (await page.reload()), wire('2026-01-01', TODAY), 'after the reload')
  await expect(page.getByRole('heading', { level: 1, name: 'Transactions' })).toBeVisible()
  await expectPressed(page, 'Year')
  await expectMainAfter(seen, async () => void (await page.goto('/transactions')), wire('2026-06-01', TODAY), 'the bare address')
  await expectPressed(page, 'Month')
  await expect(periodLabel(page)).toHaveText('June 2026')
  await expect(next(page, 'month')).toBeDisabled()
})

// ─── AC2 ─────────────────────────────────────────────────────────────────────────────────────────────────────

test('AC2 year shows the current year from 1 January to today', async ({ page }) => {
  const seen = await open(page)
  await expectMainAfter(seen, () => option(page, 'Year').click(), wire('2026-01-01', TODAY), 'Year from June 2026')
  await expect(periodLabel(page)).toHaveText('2026')
  await openTransactionFilters(page)
  await expect(panel(page).getByText('Automatically showing whole-year activity', { exact: true })).toBeVisible()
  await expect(panel(page).getByText('Date range: Jan 1st, 2026 to Dec 31st, 2026', { exact: true })).toBeVisible()
  await expect(panel(page).getByText(HINT)).toHaveCount(0)
  await shot(page, 'year-current')
})

test('AC2 year from a past month shows that whole year', async ({ page }) => {
  const seen = await open(page)
  for (let i = 0; i < 6; i += 1) await previous(page, 'month').click()
  await expect(periodLabel(page)).toHaveText('December 2025')
  await expectMainAfter(seen, () => option(page, 'Year').click(), wire('2025-01-01', '2025-12-31'), 'Year from December 2025')
  await expect(periodLabel(page)).toHaveText('2025')
  await openTransactionFilters(page)
  await expect(panel(page).getByText('Automatically showing whole-year activity', { exact: true })).toBeVisible()
  await expect(panel(page).getByText('Date range: Jan 1st, 2025 to Dec 31st, 2025', { exact: true })).toBeVisible()
  await shot(page, 'year-past')
})

// ─── AC3 ─────────────────────────────────────────────────────────────────────────────────────────────────────

test('AC3 year steps one year at a time and stops at the current year', async ({ page }) => {
  const seen = await open(page)
  await option(page, 'Year').click()
  await expect(previous(page, 'year')).toBeEnabled()
  await expect(next(page, 'year')).toBeDisabled()
  await expect(previous(page, 'month')).toHaveCount(0)
  await expect(next(page, 'month')).toHaveCount(0)

  await expectMainAfter(seen, () => previous(page, 'year').click(), wire('2025-01-01', '2025-12-31'), 'previous to 2025')
  await expect(periodLabel(page)).toHaveText('2025')
  await expect(next(page, 'year')).toBeEnabled()
  await expectMainAfter(seen, () => previous(page, 'year').click(), wire('2024-01-01', '2024-12-31'), 'previous to 2024')
  await expect(periodLabel(page)).toHaveText('2024')
  await expectMainAfter(seen, () => next(page, 'year').click(), wire('2025-01-01', '2025-12-31'), 'next to 2025')
  await expectMainAfter(seen, () => next(page, 'year').click(), wire('2026-01-01', TODAY), 'next to 2026')
  await expect(periodLabel(page)).toHaveText('2026')
  await expect(next(page, 'year')).toBeDisabled()
})

test('AC3 a future custom start in year keeps the stepper at the current year', async ({ page }) => {
  const seen = await open(page)
  await option(page, 'Year').click()
  // Start from 2025, so a stepper left on the old anchor would show 2025, not the capped 2026.
  await expectMainAfter(seen, () => previous(page, 'year').click(), wire('2025-01-01', '2025-12-31'), 'previous to 2025')
  await expect(periodLabel(page)).toHaveText('2025')
  await openTransactionFilters(page)
  await page.getByLabel('Custom start date').fill('2028-03-01')
  await expect(panel(page).getByText('Custom range selected', { exact: true })).toBeVisible()
  await expect(panel(page).getByText(HINT)).toBeVisible()
  await expect(periodLabel(page)).toHaveText('2026')
  await expect(next(page, 'year')).toBeDisabled()
  await shot(page, 'year-future-start')

  await expectMainAfter(seen, () => previous(page, 'year').click(), wire('2025-01-01', '2025-12-31'), 'previous from the capped year')
  await expect(periodLabel(page)).toHaveText('2025')
  await expect(panel(page).getByText('Automatically showing whole-year activity', { exact: true })).toBeVisible()
})

// ─── AC4 ─────────────────────────────────────────────────────────────────────────────────────────────────────

test('AC4 year to month goes to the current month in the current year', async ({ page }) => {
  const seen = await open(page)
  await option(page, 'Year').click()
  await expect(periodLabel(page)).toHaveText('2026')
  await expectMainAfter(seen, () => option(page, 'Month').click(), wire('2026-06-01', TODAY), 'Month from 2026')
  await expectPressed(page, 'Month')
  await expect(periodLabel(page)).toHaveText('June 2026')
})

test('AC4 year to month goes to January in an earlier year', async ({ page }) => {
  const seen = await open(page)
  await option(page, 'Year').click()
  await previous(page, 'year').click()
  await expect(periodLabel(page)).toHaveText('2025')
  await expectMainAfter(seen, () => option(page, 'Month').click(), wire('2025-01-01', '2025-01-31'), 'Month from 2025')
  await expectPressed(page, 'Month')
  await expect(periodLabel(page)).toHaveText('January 2025')
})

// ─── AC5 ─────────────────────────────────────────────────────────────────────────────────────────────────────

test('AC5 custom dates filter in month and a month step exits custom mode', async ({ page }) => {
  const seen = await open(page)
  await openTransactionFilters(page)
  await expectMainAfter(seen, () => typeCustom(page, '2026-03-05', '2026-03-07'), wire('2026-03-05', '2026-03-07'), 'custom in Month')
  await expect(panel(page).getByText('Custom range selected', { exact: true })).toBeVisible()
  await expect(panel(page).getByText('Date range: Mar 5th, 2026 to Mar 7th, 2026', { exact: true })).toBeVisible()
  await expect(panel(page).getByText(HINT)).toBeVisible()
  await shot(page, 'custom-month')

  await expectMainAfter(seen, () => previous(page, 'month').click(), wire('2026-02-01', '2026-02-28'), 'previous month from the custom range')
  await expect(periodLabel(page)).toHaveText('February 2026')
  await expect(panel(page).getByText('Automatically showing whole-month activity', { exact: true })).toBeVisible()
  await expect(panel(page).getByText(HINT)).toHaveCount(0)
})

test('AC5 custom dates filter in year and a year step exits custom mode', async ({ page }) => {
  const seen = await open(page)
  await option(page, 'Year').click()
  await openTransactionFilters(page)
  await expectMainAfter(seen, () => typeCustom(page, '2025-02-01', '2025-02-10'), wire('2025-02-01', '2025-02-10'), 'custom in Year')
  await expectPressed(page, 'Year')
  await expect(periodLabel(page)).toHaveText('2025')
  await expect(panel(page).getByText('Custom range selected', { exact: true })).toBeVisible()
  await expect(panel(page).getByText('Date range: Feb 1st, 2025 to Feb 10th, 2025', { exact: true })).toBeVisible()
  await expect(panel(page).getByText(HINT)).toBeVisible()
  await shot(page, 'custom-year')

  await expectMainAfter(seen, () => previous(page, 'year').click(), wire('2024-01-01', '2024-12-31'), 'previous year from the custom range')
  await expect(periodLabel(page)).toHaveText('2024')
  await expect(panel(page).getByText('Automatically showing whole-year activity', { exact: true })).toBeVisible()
  await expect(panel(page).getByText(HINT)).toHaveCount(0)
})

test('AC5 switching to year from a custom range exits custom mode', async ({ page }) => {
  const seen = await open(page)
  await openTransactionFilters(page)
  await expectMainAfter(seen, () => typeCustom(page, '2025-02-01', '2025-02-10'), wire('2025-02-01', '2025-02-10'), 'custom in Month')
  await expect(periodLabel(page)).toHaveText('February 2025')
  await expectMainAfter(seen, () => option(page, 'Year').click(), wire('2025-01-01', '2025-12-31'), 'Year from the custom range')
  await expect(periodLabel(page)).toHaveText('2025')
  await expect(panel(page).getByText('Automatically showing whole-year activity', { exact: true })).toBeVisible()
  await expect(panel(page).getByText(HINT)).toHaveCount(0)
})

test('AC5 switching to month from a custom range exits custom mode', async ({ page }) => {
  const seen = await open(page)
  await option(page, 'Year').click()
  await openTransactionFilters(page)
  await expectMainAfter(seen, () => typeCustom(page, '2025-02-01', '2025-02-10'), wire('2025-02-01', '2025-02-10'), 'custom in Year')
  await expectMainAfter(seen, () => option(page, 'Month').click(), wire('2025-01-01', '2025-01-31'), 'Month from the custom range')
  await expect(periodLabel(page)).toHaveText('January 2025')
  await expect(panel(page).getByText('Automatically showing whole-month activity', { exact: true })).toBeVisible()
  await expect(panel(page).getByText(HINT)).toHaveCount(0)
})

test('AC5 reset filters from year returns to month and the current month', async ({ page }) => {
  const seen = await open(page)
  const reset = (): Promise<void> => panel(page).getByRole('button', { name: 'Reset filters', exact: true }).click()

  await option(page, 'Year').click()
  await previous(page, 'year').click()
  await openTransactionFilters(page)
  await expectMainAfter(seen, reset, wire('2026-06-01', TODAY), 'reset from an automatic year')
  await expectPressed(page, 'Month')
  await expect(periodLabel(page)).toHaveText('June 2026')
  await expect(panel(page).getByText('Automatically showing whole-month activity', { exact: true })).toBeVisible()

  await option(page, 'Year').click()
  await expectMainAfter(seen, () => typeCustom(page, '2025-02-01', '2025-02-10'), wire('2025-02-01', '2025-02-10'), 'custom in Year')
  await expectMainAfter(seen, reset, wire('2026-06-01', TODAY), 'reset from a custom range in Year')
  await expectPressed(page, 'Month')
  await expect(periodLabel(page)).toHaveText('June 2026')
  await expect(panel(page).getByText('Automatically showing whole-month activity', { exact: true })).toBeVisible()
})

// ─── AC6 ─────────────────────────────────────────────────────────────────────────────────────────────────────

test('AC6 the switch sits between the search and the stepper on the toolbar row', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name === 'phone', 'D9: below sm the switch sits in the top row')
  await open(page)
  const toolbar = page.getByTestId('transactions-toolbar')
  const search = page.getByTestId('transactions-search')
  const group = periodGroup(page)
  const stepper = page.getByTestId('transactions-month')
  await expect(group).toBeVisible()
  await expect(toolbar.getByRole('group', { name: 'Period' })).toHaveCount(1)
  await expectPressed(page, 'Month')
  for (const unit of ['month', 'year'] as const) {
    if (unit === 'year') await option(page, 'Year').click()
    await expect(previous(page, unit)).toBeVisible()
    const s = await boxOf(search)
    const g = await boxOf(group)
    const m = await boxOf(stepper)
    expect(s.x + s.width, `${unit}: the search ends before the switch starts`).toBeLessThanOrEqual(g.x + 0.5)
    expect(g.x + g.width, `${unit}: the switch ends before the stepper starts`).toBeLessThanOrEqual(m.x + 0.5)
    const reference = s.y + s.height / 2
    const centres: Record<string, Locator> = {
      'the switch': group,
      Month: option(page, 'Month'),
      Year: option(page, 'Year'),
      'the stepper': stepper,
      'previous': previous(page, unit),
      'next': next(page, unit),
      Filters: page.getByTestId('transactions-filters-toggle'),
    }
    for (const [name, el] of Object.entries(centres)) {
      const b = await boxOf(el)
      const y = b.y + b.height / 2
      expect(Math.abs(y - reference), `${unit}: ${name}'s centre y (${y}) is within 2px of the search's (${reference})`).toBeLessThanOrEqual(2)
    }
    const height = (await boxOf(toolbar)).height
    expect(height, `${unit}: the toolbar's height (${height})`).toBeLessThanOrEqual(BAR_MAX)
    await shot(page, `toolbar-${unit}`)
  }
  await expectPressed(page, 'Year')
})

test('AC6 on the phone the switch sits in the top row and the toolbar stays one line', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'phone', 'D9: below sm, the 390px phone')
  await open(page)
  const toolbar = page.getByTestId('transactions-toolbar')
  const search = page.getByTestId('transactions-search')
  const group = periodGroup(page)
  const view = page.getByRole('group', { name: 'List view' })
  const breakdown = page.getByRole('button', { name: 'Spending breakdown' })
  const stepper = page.getByTestId('transactions-month')
  const filters = page.getByTestId('transactions-filters-toggle')
  await expect(group).toBeVisible()
  await expect(page.getByRole('group', { name: 'Period' })).toHaveCount(1)
  await expect(toolbar.getByRole('group', { name: 'Period' })).toHaveCount(0)
  await expectPressed(page, 'Month')
  for (const unit of ['month', 'year'] as const) {
    if (unit === 'year') await option(page, 'Year').click()
    await expect(previous(page, unit)).toBeVisible()
    // The top row: To date | Scheduled, then the switch beside it, then Spending breakdown at the row's end.
    const v = await boxOf(view)
    const g = await boxOf(group)
    const b = await boxOf(breakdown)
    expect(g.x, `${unit}: the switch starts after To date | Scheduled ends (${v.x + v.width})`).toBeGreaterThanOrEqual(v.x + v.width - 0.5)
    expect(g.x - (v.x + v.width), `${unit}: the switch sits beside To date | Scheduled, one 8px gap away`).toBeLessThanOrEqual(8.5)
    expect(g.x + g.width, `${unit}: the switch ends before Spending breakdown starts (${b.x})`).toBeLessThanOrEqual(b.x + 0.5)
    expect(b.x + b.width, `${unit}: Spending breakdown ends inside the viewport`).toBeLessThanOrEqual(PHONE_WIDTH)
    const top = v.y + v.height / 2
    for (const [name, el] of Object.entries({ 'the switch': group, Month: option(page, 'Month'), Year: option(page, 'Year'), 'Spending breakdown': breakdown })) {
      const box = await boxOf(el)
      const y = box.y + box.height / 2
      expect(Math.abs(y - top), `${unit}: ${name}'s centre y (${y}) is within 2px of To date | Scheduled's (${top})`).toBeLessThanOrEqual(2)
    }
    const t = await boxOf(toolbar)
    expect(g.y + g.height, `${unit}: the switch sits above the toolbar row (top ${t.y})`).toBeLessThanOrEqual(t.y + 0.5)
    // The toolbar row: search, stepper and Filters on one line, none overlapping.
    const s = await boxOf(search)
    const m = await boxOf(stepper)
    const f = await boxOf(filters)
    expect(s.width, `${unit}: the search's width (${s.width})`).toBeGreaterThanOrEqual(MIN_TARGET)
    expect(s.x + s.width, `${unit}: the search ends before the stepper starts`).toBeLessThanOrEqual(m.x + 0.5)
    expect(m.x + m.width, `${unit}: the stepper ends before Filters starts`).toBeLessThanOrEqual(f.x + 0.5)
    const reference = s.y + s.height / 2
    for (const [name, el] of Object.entries({ 'the stepper': stepper, previous: previous(page, unit), next: next(page, unit), Filters: filters })) {
      const box = await boxOf(el)
      const y = box.y + box.height / 2
      expect(Math.abs(y - reference), `${unit}: ${name}'s centre y (${y}) is within 2px of the search's (${reference})`).toBeLessThanOrEqual(2)
    }
    expect(t.height, `${unit}: the toolbar's height (${t.height})`).toBeLessThanOrEqual(BAR_MAX)
    await shot(page, `phone-top-row-${unit}`)
  }
  await expectPressed(page, 'Year')
})

/** Where the switch sits: in the top row beside To date | Scheduled, or in the toolbar between the search and the stepper. */
async function expectSwitchIn(page: Page, place: 'top row' | 'toolbar', what: string): Promise<void> {
  const toolbar = page.getByTestId('transactions-toolbar')
  const group = periodGroup(page)
  await expect(page.getByTestId('transactions-period'), `${what}: one switch on the page`).toHaveCount(1)
  await expect(group).toBeVisible()
  await expect(toolbar.getByRole('group', { name: 'Period' }), `${what}: the switch is ${place === 'toolbar' ? '' : 'not '}in the toolbar`).toHaveCount(place === 'toolbar' ? 1 : 0)
  const g = await boxOf(group)
  const s = await boxOf(page.getByTestId('transactions-search'))
  const m = await boxOf(page.getByTestId('transactions-month'))
  if (place === 'toolbar') {
    expect(s.x + s.width, `${what}: the search ends before the switch starts`).toBeLessThanOrEqual(g.x + 0.5)
    expect(g.x + g.width, `${what}: the switch ends before the stepper starts`).toBeLessThanOrEqual(m.x + 0.5)
    const y = g.y + g.height / 2
    const reference = s.y + s.height / 2
    expect(Math.abs(y - reference), `${what}: the switch's centre y (${y}) is within 2px of the search's (${reference})`).toBeLessThanOrEqual(2)
  } else {
    const v = await boxOf(page.getByRole('group', { name: 'List view' }))
    const b = await boxOf(page.getByRole('button', { name: 'Spending breakdown' }))
    expect(g.x, `${what}: the switch starts after To date | Scheduled ends`).toBeGreaterThanOrEqual(v.x + v.width - 0.5)
    expect(g.x + g.width, `${what}: the switch ends before Spending breakdown starts`).toBeLessThanOrEqual(b.x + 0.5)
    const y = g.y + g.height / 2
    const reference = v.y + v.height / 2
    expect(Math.abs(y - reference), `${what}: the switch's centre y (${y}) is within 2px of To date | Scheduled's (${reference})`).toBeLessThanOrEqual(2)
    expect(s.x + s.width, `${what}: the search ends before the stepper starts`).toBeLessThanOrEqual(m.x + 0.5)
  }
  const { violations } = await new AxeBuilder({ page })
    .include('[data-testid="transactions-toolbar"]')
    .include('[data-testid="transactions-period"]')
    .analyze()
  expect(violations.map((v) => `${v.impact}: ${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`), `${what}: axe on the toolbar and the switch`).toEqual([])
}

// D9's breakpoint is Tailwind's `sm`, 640px: one pixel below it the switch is in the top row, at it the toolbar. Each
// test also resizes across the breakpoint and checks the switch moves with the viewport.
for (const [width, place, other] of [[639, 'top row', 'toolbar'], [640, 'toolbar', 'top row']] as const) {
  test(`AC6 at ${width} px wide the switch sits in the ${place}`, async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== 'desktop', 'the desktop project sets its own widths here')
    await page.setViewportSize({ width, height: 900 })
    await open(page)
    await expectSwitchIn(page, place, `${width}px, month`)
    await option(page, 'Year').click()
    await expectPressed(page, 'Year')
    await expectSwitchIn(page, place, `${width}px, year`)
    await shot(page, `breakpoint-${width}`)
    const across = width === 639 ? 640 : 639
    await page.setViewportSize({ width: across, height: 900 })
    await expect(page.getByTestId('transactions-toolbar').getByRole('group', { name: 'Period' })).toHaveCount(other === 'toolbar' ? 1 : 0)
    await expectSwitchIn(page, other, `resized to ${across}px`)
    await expectPressed(page, 'Year')
  })
}

// A viewport can be a fraction of a pixel wide (a zoomed page or frame), and then `(max-width: 639.98px)` and
// Tailwind's `sm`, `(min-width: 640px)`, can both match or both miss. The switch must follow `sm` there too, so it
// always sits in the same layout as the `sm:` classes. A Playwright viewport is whole pixels, so the page is loaded
// again in an iframe 639.99px wide, zoomed 100 times: Chromium then matches both queries.
test('AC6 at a fraction of a pixel below 640 px the switch follows the sm layout', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop', 'the desktop project sets its own widths here')
  await open(page)
  await page.evaluate(() => {
    const frame = document.createElement('iframe')
    frame.src = '/transactions'
    frame.title = 'Transactions at 639.99px'
    frame.style.cssText = 'width:639.99px;height:900px;border:0;zoom:100'
    document.body.replaceChildren(frame)
  })
  const inner = page.frameLocator('iframe')
  await expect(inner.getByRole('heading', { level: 1, name: 'Transactions' })).toBeAttached({ timeout: 15_000 })
  const frame = page.frames().find((f) => f !== page.mainFrame())
  if (!frame) throw new Error('the iframe has no frame')
  const media = await frame.evaluate(() => ({
    width: document.documentElement.getBoundingClientRect().width,
    sm: window.matchMedia('(min-width: 640px)').matches,
    belowByMax: window.matchMedia('(max-width: 639.98px)').matches,
  }))
  expect(media.width, 'the frame is a fraction of a pixel below 640px').toBeGreaterThan(639.98)
  expect(media.width, 'the frame is a fraction of a pixel below 640px').toBeLessThan(640)
  expect(media.belowByMax, `the frame is the edge case: a max-width query agrees with sm (${media.sm})`).toBe(media.sm)
  await expect(inner.getByTestId('transactions-period')).toHaveCount(1)
  await expect(
    inner.getByTestId('transactions-toolbar').getByRole('group', { name: 'Period' }),
    `the switch is ${media.sm ? '' : 'not '}in the toolbar, as sm ${media.sm ? 'matches' : 'does not match'}`,
  ).toHaveCount(media.sm ? 1 : 0)
})

test('AC6 axe reports no violations on the toolbar in month and year', async ({ page }) => {
  await open(page)
  for (const pressed of ['Month', 'Year'] as const) {
    if (pressed === 'Year') await option(page, 'Year').click()
    await expectPressed(page, pressed)
    // The toolbar and the switch, wherever it sits: inside the toolbar from sm up, in the top row on the phone (D9).
    await expect(page.getByTestId('transactions-period')).toHaveCount(1)
    const { violations } = await new AxeBuilder({ page })
      .include('[data-testid="transactions-toolbar"]')
      .include('[data-testid="transactions-period"]')
      .analyze()
    expect(violations.map((v) => `${v.impact}: ${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`), `${pressed}: axe on the toolbar and the switch`).toEqual([])
  }
})

test('AC6 on a touch device each option is at least 44 px each way', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'phone', 'the touch layout')
  await open(page)
  for (const name of ['Month', 'Year'] as const) {
    const b = await boxOf(option(page, name))
    expect(b.width, `${name}'s width (${b.width})`).toBeGreaterThanOrEqual(MIN_TARGET)
    expect(b.height, `${name}'s height (${b.height})`).toBeGreaterThanOrEqual(MIN_TARGET)
  }
})

test('AC6 the phone toolbar does not scroll sideways with either period label', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'phone', 'the 390px phone')
  await open(page)
  const toolbar = page.getByTestId('transactions-toolbar')
  const fits = async (label: string): Promise<void> => {
    await expect(periodLabel(page)).toHaveText(label)
    expect(await page.evaluate(() => document.documentElement.scrollWidth), `${label}: page scroll width`).toBeLessThanOrEqual(PHONE_WIDTH)
    const strip = await toolbar.evaluate((e) => ({ scroll: e.scrollWidth, client: e.clientWidth }))
    expect(strip.scroll, `${label}: the toolbar's scroll width (${strip.scroll}) is its client width (${strip.client})`).toBeLessThanOrEqual(strip.client)
    const controls: Record<string, Locator> = {
      'To date | Scheduled': page.getByRole('group', { name: 'List view' }),
      'the switch': periodGroup(page),
      'Spending breakdown': page.getByRole('button', { name: 'Spending breakdown' }),
      'the search': page.getByTestId('transactions-search'),
      'the stepper': page.getByTestId('transactions-month'),
      Filters: page.getByTestId('transactions-filters-toggle'),
    }
    for (const [name, el] of Object.entries(controls)) {
      const b = await boxOf(el)
      expect(b.x, `${label}: ${name} starts inside the viewport`).toBeGreaterThanOrEqual(0)
      expect(b.x + b.width, `${label}: ${name} ends inside the viewport`).toBeLessThanOrEqual(PHONE_WIDTH)
    }
    const s = await boxOf(controls['the search'])
    const m = await boxOf(controls['the stepper'])
    expect(s.width, `${label}: the search's width (${s.width})`).toBeGreaterThanOrEqual(MIN_TARGET)
    expect(s.x + s.width, `${label}: the search ends before the stepper starts`).toBeLessThanOrEqual(m.x + 0.5)
    await shot(page, `phone-toolbar-${label.replace(/\s+/g, '-')}`)
  }
  await fits('June 2026')
  // The longest month name the stepper shows.
  for (let i = 0; i < 9; i += 1) await previous(page, 'month').click()
  await fits('September 2025')
  await option(page, 'Year').click()
  await fits('2025')
})

// ─── AC7 ─────────────────────────────────────────────────────────────────────────────────────────────────────

test('AC7 the switch is hidden in the scheduled view entered from year', async ({ page, context }) => {
  /** The Scheduled view's request range and its Filters line, entering it from `from`. */
  const scheduledFrom = async (p: Page, from: 'Month' | 'Year'): Promise<{ range: (string | null)[]; line: string }> => {
    const asked: URLSearchParams[] = []
    p.on('request', (r) => {
      const url = new URL(r.url())
      if (r.method() === 'GET' && url.pathname === '/api/v1/transactions/scheduled') asked.push(url.searchParams)
    })
    await open(p)
    if (from === 'Year') await option(p, 'Year').click()
    await expectPressed(p, from)
    await p.getByTestId('view-scheduled').click()
    await expect(p.getByTestId('view-scheduled')).toHaveAttribute('aria-pressed', 'true')
    await expect(periodGroup(p)).toHaveCount(0)
    await expect(p.getByTestId('transactions-month')).toHaveCount(0)
    await expect.poll(() => asked.length, `${from}: the Scheduled view asks for its list`).toBeGreaterThan(0)
    await openTransactionFilters(p)
    await expect(panel(p).getByText('From tomorrow, through a year ahead', { exact: true })).toBeVisible()
    const line = (await panel(p).getByText(/^Date range:/).innerText()).trim()
    await shot(p, `scheduled-from-${from.toLowerCase()}`)
    const last = asked[asked.length - 1]
    return { range: [last.get('start_date'), last.get('end_date')], line }
  }
  const fromYear = await scheduledFrom(page, 'Year')
  const fromMonth = await scheduledFrom(await context.newPage(), 'Month')
  // scheduledRange (packages/shared): from tomorrow, 2026-06-16, through today + 365 days, 2027-06-15.
  const expected = { range: wire('2026-06-16', '2027-06-15'), line: 'Date range: Jun 16th, 2026 to Jun 15th, 2027' }
  expect(fromMonth, 'the Scheduled view entered from Month: its request and its Filters line').toEqual(expected)
  expect(fromYear, 'the Scheduled view entered from Year: its request and its Filters line').toEqual(expected)
})
