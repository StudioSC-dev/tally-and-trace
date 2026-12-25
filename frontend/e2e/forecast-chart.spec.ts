// STU-991: the Forecast chart, the bars under it and the fixed line above it, and the page around them: the sentence, the
// four figures, the funding shortfalls and the items. The API is faked in the browser and every figure is made up here. The chart's marks are read from the page: text boxes, the line's path and the bars' boxes.
import { expect, test } from '@playwright/test'
import type { Locator, Page, Route } from '@playwright/test'
import type { AccountShortfall, CashflowTimeline } from '@tally-trace/shared'
import { household, mockHousehold, viewerEmptyHousehold, withDollarTimeline, withMainAccount } from './support/fixtures/household'
import type { HouseholdData } from './support/fixtures/household'
import { dayAfter, forecastOf, planned, timelineRoute, withHorizon } from './support/forecast'
import type { Planned, PlannedLimited } from './support/forecast'
import { addButton } from './support/add'
import { addRoutes, errorRoute } from './support/mockApi'
import { moved, recordMotion } from './support/pageRules'
import { shot } from './support/shot'

/** How long a page may take to first render. */
const READY_MS = 15_000
const TODAY = household.timeline.window_start
/** The made-up day `n`: 0 is today. */
const day = (n: number): string => dayAfter(TODAY, n)
const daysAhead = (count: number): 30 | 60 | 90 => count as 30 | 60 | 90

const FX_NAME = 'Netflix Premium'
const FX = planned(day(13), FX_NAME, -640, { estimated: true, original_amount: 11.99, original_currency: 'USD', rate: 53.4, rate_as_of: '2026-03-24', rate_stale: false })
const LIMITED: PlannedLimited = {
  view: 'limited',
  public_id: 'lim-1',
  date: day(16),
  original_date: null,
  overdue: false,
  display_name: 'Household item',
  face_amount: 1500,
  cash_delta: -1500,
  currency: 'PHP',
  account: null,
  kind: 'expense',
}
const LONG_NAME = 'Quarterly homeowners association dues for the condominium, its two parking slots, the storage room on the third floor and the shared roof garden, with the special assessment for repainting the outside walls'
const CROWDED = [LONG_NAME, 'Meralco', 'Internet', 'Water bill', 'Condo dues', 'Phone plan', 'Gym'].map((name, i) => planned(day(21), name, -(1_000 + i * 100)))
/** A day that ends higher than it dips: a bill comes before the pay. */
const DIP = [planned(day(9), 'Rent', -15_000), planned(day(9), 'Salary', 42_500)]
/** Something of everything: a dip below zero, a foreign amount, a limited item, seven items in a day and quiet days. */
const MIXED = [planned(day(4), 'Electric bill', -3_200.5), ...DIP, FX, LIMITED, ...CROWDED, planned(day(44), 'Salary', 42_500), planned(day(75), 'Tuition', -20_000)]
const OPENING = 9_000

const withItems = (opening: number, items: readonly (Planned | PlannedLimited)[], data: HouseholdData = household): HouseholdData => ({ ...data, timeline: forecastOf(data.timeline, opening, items) })
const DATA = withItems(OPENING, MIXED)
/** What the fake server sends for the pesos of `data` over `count` days. */
const sent = (data: HouseholdData, count: number) => {
  const reply = withHorizon(data.timeline, `${count}d`)
  const row = reply.by_currency.find((r) => r.currency === 'PHP')
  if (!row?.daily_balances || !row.groups) throw new Error('the fake sends no days')
  return { grouping: reply.grouping, row, days: row.daily_balances, groups: row.groups }
}

const chart = (page: Page): Locator => page.getByTestId('forecast-chart')
const drawing = (page: Page): Locator => page.getByTestId('forecast-chart-drawing')
const balancePlot = (page: Page): Locator => page.getByTestId('chart-balance').locator('svg')
const line = (page: Page): Locator => page.locator('.chart-line path')
const dayLine = (page: Page): Locator => page.getByTestId('day-line')
const spoken = (page: Page): Locator => page.getByTestId('day-line-spoken')
const items = (page: Page): Locator => page.getByTestId('day-line-item')
const period = (page: Page, count: number): Locator => page.getByRole('button', { name: `${count} days`, exact: true })
const HINT = 'Point at the chart, or use the arrow keys, to read any day'
const TOUCH_HINT = 'Touch the chart to read any day'

async function drawn(page: Page): Promise<void> {
  // The chart's file is waited for by its mark on the page.
  await expect(line(page)).toBeAttached({ timeout: READY_MS })
  await page.evaluate(() => document.fonts.ready.then(() => undefined))
  // And until two frames in a row show the same chart.
  await page.evaluate(
    () =>
      new Promise<void>((resolve) => {
        let was = ''
        const look = (): void => {
          const now = document.querySelector('[data-testid="forecast-chart-drawing"]')?.innerHTML ?? ''
          if (now !== '' && now === was) resolve()
          else {
            was = now
            requestAnimationFrame(look)
          }
        }
        look()
      }),
  )
}

async function openForecast(page: Page, data: HouseholdData = DATA, count = 60): Promise<void> {
  await mockHousehold(page, data)
  await page.goto(count === 60 ? '/forecast' : `/forecast?days=${count}`)
  await expect(page.getByRole('heading', { level: 1, name: 'Forecast' })).toBeVisible({ timeout: READY_MS })
  await drawn(page)
}

/** `Mar 28, 2026`, as the page writes a date. */
const longDate = (iso: string): string => new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' }).format(new Date(iso))
/** `Mar 28`, as the chart and the sentence write a date. */
const shortDate = (iso: string): string => new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' }).format(new Date(iso))
const peso = (n: number): string => `${n < 0 ? '−' : ''}₱${Math.abs(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`

interface Box {
  x: number
  y: number
  width: number
  height: number
}
const boxOf = async (locator: Locator): Promise<Box> => {
  const box = await locator.boundingBox()
  if (!box) throw new Error('it has no box')
  return box
}
interface Written extends Box {
  text: string
  size: string
}
/** Every matching text with its box and its size. */
const written = (locator: Locator): Promise<Written[]> =>
  locator.evaluateAll((texts) =>
    texts.map((text) => {
      const { x, y, width, height } = text.getBoundingClientRect()
      return { x, y, width, height, text: text.textContent ?? '', size: getComputedStyle(text).fontSize }
    }),
  )
const overlaps = (a: Box, b: Box): boolean => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height

/** The amount a step's text stands for: `−₱2.5k` is −2500. */
function amountOf(text: string): number {
  const [, minus, digits, unit] = /^(−?)₱([\d.]+)([kMBT]?)$/.exec(text) ?? []
  if (digits === undefined) throw new Error(`not a step: ${text}`)
  return (minus ? -1 : 1) * Number(digits) * { '': 1, k: 1e3, M: 1e6, B: 1e9, T: 1e12 }[unit as '' | 'k']
}

/** Reads heights in one plot as amounts, from two of its steps as they are written on the page. */
async function scaleOf(page: Page, plot: 'chart-balance' | 'chart-bars'): Promise<{ toY: (amount: number) => number; steps: number[] }> {
  const steps = (await written(page.getByTestId(plot).getByTestId('chart-amount'))).map(({ text, y, height }) => ({ amount: amountOf(text), y: y + height / 2 }))
  expect(steps.length, 'at least two steps').toBeGreaterThanOrEqual(2)
  // Zero has a line of its own, which says exactly where it is.
  const zero = await boxOf(page.getByTestId(plot).locator('.recharts-reference-line line').first())
  const far = steps.reduce((a, b) => (Math.abs(b.amount) > Math.abs(a.amount) ? b : a))
  const near = steps.find(({ amount }) => amount === 0)
  if (!near) throw new Error('zero is not among the steps')
  const perAmount = (far.y - near.y) / far.amount
  return { toY: (amount) => zero.y + zero.height / 2 + amount * perAmount, steps: steps.map((s) => s.amount) }
}

/** The corners of the line's path, on the page. */
const corners = (page: Page): Promise<{ x: number; y: number }[]> =>
  // Looked up inside the page, in one step: Recharts puts each mark on the page a second time once its layers are there.
  page.evaluate(() => {
    const path = document.querySelector<SVGPathElement>('.chart-line path')
    const at = path?.getScreenCTM()
    if (!path || !at) throw new Error('the line is not drawn')
    let x = 0
    let y = 0
    return (path.getAttribute('d') ?? '').split(/(?=[MLHV])/).map((part) => {
      const [a, b] = part.slice(1).split(',').map(Number)
      if (part[0] === 'H') x = a
      else if (part[0] === 'V') y = a
      else [x, y] = [a, b]
      return { x: x + at.e, y: y + at.f }
    })
  })

/** Where day `n` of `count` is, across the page, and how wide the days are together. */
async function daysAcross(page: Page, count: number): Promise<(n: number) => number> {
  const points = await corners(page)
  const left = points[0].x
  const right = points[points.length - 1].x
  return (n) => left + ((n + 0.5) / count) * (right - left)
}

/** Scrolls to the chart, if any of it is out of sight. */
const inSight = (page: Page): Promise<void> => chart(page).evaluate((el) => el.scrollIntoView({ block: 'nearest', behavior: 'instant' }))

/** Points at day `n` of `count` with the mouse. */
async function pointAt(page: Page, n: number, count: number): Promise<void> {
  await inSight(page)
  const box = await boxOf(chart(page))
  await page.mouse.move((await daysAcross(page, count))(n), box.y + 100)
}

const tableRow = (page: Page, item: string): Locator => page.getByTestId('timeline-row').filter({ hasText: item }).first()
/** Shows every item of the table. */
async function showAll(page: Page): Promise<void> {
  const button = page.getByTestId('timeline-more')
  while ((await button.count()) > 0) await button.click()
}

test.describe('fits its panel', () => {
  const CASES = [
    { name: 'a balance of 90', data: withItems(90, [planned(day(5), 'Coffee', -40)]) },
    { name: 'a balance of 9,000', data: withItems(9_000, [planned(day(5), 'Rent', -4_000)]) },
    { name: 'a balance of 9 million', data: withItems(9_000_000, [planned(day(5), 'House', -6_000_000)]) },
    { name: 'from −4,000 to 60,000', data: withItems(11_000, [planned(day(5), 'Rent', -15_000), planned(day(9), 'Bonus', 64_000), planned(day(20), 'Rent', -15_000)]) },
  ]
  for (const width of [360, 390, 1440]) {
    test(`at ${width} px`, async ({ page }) => {
      await page.setViewportSize({ width, height: 900 })
      for (const [i, { name, data }] of CASES.entries()) {
        const count = daysAhead([30, 60, 90, 60][i])
        await openForecast(page, data, count)
        const panel = await dayLine(page).evaluate((el) => {
          const card = el.closest('.card')!
          const { paddingLeft, paddingRight } = getComputedStyle(card)
          return { x: card.getBoundingClientRect().x + card.clientLeft + parseFloat(paddingLeft), width: card.clientWidth - parseFloat(paddingLeft) - parseFloat(paddingRight) }
        })
        for (const plot of ['chart-balance', 'chart-bars']) {
          const svg = await boxOf(page.getByTestId(plot).locator('svg'))
          expect(Math.abs(svg.x - panel.x), `${name}: ${plot} starts with its panel`).toBeLessThan(1)
          expect(Math.abs(svg.width - panel.width), `${name}: ${plot} fills its panel`).toBeLessThan(1)
        }
        const points = await corners(page)
        expect(panel.x + panel.width - points[points.length - 1].x, `${name}: the line goes to the end`).toBeLessThan(12)
        expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), `${name}: sideways scroll`).toBeLessThanOrEqual(0)
        expect((await boxOf(balancePlot(page))).height).toBe(width < 768 ? 248 : 304)
        expect((await boxOf(page.getByTestId('chart-bars'))).height).toBe(144)

        const texts = await written(drawing(page).locator('[data-testid="chart-amount"], [data-testid="chart-date"]'))
        expect(texts.length, `${name}: dates and amounts`).toBeGreaterThanOrEqual(6)
        expect(new Set(texts.map((t) => t.size)), name).toEqual(new Set(['13px']))
        const frame = await boxOf(drawing(page))
        for (const [a, text] of texts.entries()) {
          expect(text.x >= frame.x - 0.5 && text.x + text.width <= frame.x + frame.width + 0.5, `${name}: "${text.text}" is whole`).toBe(true)
          for (const other of texts.slice(a + 1)) expect(overlaps(text, other), `${name}: "${text.text}" and "${other.text}"`).toBe(false)
        }
        for (const plot of ['chart-balance', 'chart-bars'] as const) {
          const { steps } = await scaleOf(page, plot)
          const step = Math.abs(steps[1] - steps[0])
          const lead = Number((step / 10 ** Math.floor(Math.log10(step) + 1e-9)).toPrecision(4))
          expect([1, 2, 2.5, 5], `${name}: ${plot} goes by ${step}`).toContain(lead)
          for (const [n, amount] of steps.entries()) if (n > 0) expect(Math.abs(amount - steps[n - 1])).toBeCloseTo(step, 3)
        }
      }
    })
  }

  test('names the line, In and Out', async ({ page }) => {
    await openForecast(page)
    await expect(page.getByTestId('chart-key').getByRole('listitem')).toHaveText(['Balance', 'In', 'Out'])
  })

  test('is drawn at once in a panel that had no width, and says nothing in the console', async ({ page }) => {
    const said: string[] = []
    page.on('console', (message) => said.push(`${message.type()}: ${message.text()}`))
    page.on('pageerror', (error) => said.push(error.message))
    await page.addInitScript(() => {
      document.addEventListener('DOMContentLoaded', () => {
        const style = document.createElement('style')
        style.id = 'narrow'
        style.textContent = '.card:has([data-testid="day-line"]) { display: none }'
        document.head.append(style)
      })
    })
    await mockHousehold(page, DATA)
    await page.goto('/forecast')
    await expect(chart(page)).toBeAttached({ timeout: READY_MS })
    await expect(line(page)).toHaveCount(0)
    await page.evaluate(() => document.getElementById('narrow')?.remove())
    await drawn(page)
    expect(said).toEqual([])
  })
})

test.describe('low label', () => {
  const steep = [planned(day(14), 'Rent', -40_000), planned(day(16), 'Salary', 45_000)]
  const CASES: { name: string; opening: number; items: Planned[]; at: number | null; low: number }[] = [
    { name: 'now', opening: 5_000, items: [planned(day(5), 'Salary', 42_500), planned(day(20), 'Rent', -15_000)], at: null, low: 5_000 },
    { name: 'at the start', opening: 20_000, items: [planned(day(0), 'Rent', -15_000), planned(day(2), 'Salary', 42_500)], at: 0, low: 5_000 },
    { name: 'in the middle', opening: 45_000, items: [planned(day(12), 'Rent', -30_000), planned(day(26), 'Salary', 20_000)], at: 12, low: 15_000 },
    { name: 'at the end', opening: 45_000, items: [planned(day(12), 'Rent', -15_000), planned(day(29), 'Tuition', -28_000)], at: 29, low: 2_000 },
    { name: 'below zero', opening: 9_000, items: [planned(day(10), 'Rent', -15_000), planned(day(20), 'Salary', 42_500)], at: 10, low: -6_000 },
    { name: 'between two steep steps', opening: 42_000, items: steep, at: 14, low: 2_000 },
    { name: 'below the end of its day', opening: 14_000, items: DIP, at: 9, low: -1_000 },
  ]
  for (const width of [360, 1440]) {
    for (const { name, opening, items: planned, at, low } of CASES) {
      test(`${name} at ${width} px`, async ({ page }) => {
        await page.setViewportSize({ width, height: 900 })
        await openForecast(page, withItems(opening, planned), 30)
        const label = page.getByTestId('chart-low-label')
        await expect(label).toHaveText(`Low ${peso(low)}, ${at === null ? 'now' : longDate(day(at)).replace(/, \d+$/, '')}`)
        const text = await boxOf(label)
        // The low point is where the server says it is.
        const dot = await boxOf(page.locator('.chart-low circle'))
        const points = await corners(page)
        const middle = { x: dot.x + dot.width / 2, y: dot.y + dot.height / 2 }
        expect(Math.abs(middle.x - (at === null ? points[0].x : (await daysAcross(page, 30))(at))), 'the day of the dot').toBeLessThan(1)
        expect(Math.abs(middle.y - (await scaleOf(page, 'chart-balance')).toY(low)), 'the amount of the dot').toBeLessThan(1.5)
        // Points along the line and the thin line, a pixel or less apart.
        const along = await page.locator('.chart-line path, .chart-dip line').evaluateAll((marks) =>
          marks.flatMap((mark) => {
            const shape = mark as SVGGeometryElement
            const matrix = shape.getScreenCTM()!
            const length = shape.getTotalLength()
            return Array.from({ length: Math.ceil(length) + 1 }, (_, i) => {
              const { x, y } = shape.getPointAtLength(Math.min(i, length))
              return { x: x + matrix.e, y: y + matrix.f }
            })
          }),
        )
        expect(along.length).toBeGreaterThan(200)
        expect(along.filter((p) => p.x >= text.x && p.x <= text.x + text.width && p.y >= text.y && p.y <= text.y + text.height), 'points of the line in the label').toEqual([])
        expect(overlaps(text, dot), 'the dot').toBe(false)
        const edge = await boxOf(balancePlot(page))
        expect(text.x >= edge.x && text.y >= edge.y && text.x + text.width <= edge.x + edge.width && text.y + text.height <= edge.y + edge.height, 'inside the edge').toBe(true)
      })
    }
  }
})

test('every day', async ({ page }) => {
  for (const count of [30, 60, 90]) {
    await openForecast(page, DATA, count)
    const { days } = sent(DATA, count)
    expect(days).toHaveLength(count)
    const points = await corners(page)
    const { toY } = await scaleOf(page, 'chart-balance')
    // It starts with the opening balance, at the left edge of the first day.
    const plot = await boxOf(page.locator('.chart-zero line'))
    expect(Math.abs(points[0].x - plot.x), 'the left edge').toBeLessThan(1)
    expect(Math.abs(points[0].y - toY(OPENING)), 'the opening balance').toBeLessThan(1.5)
    const at = await daysAcross(page, count)
    for (const [n, { date, balance }] of days.entries()) {
      const x = at(n)
      const level = points.findIndex((p, i) => i > 0 && points[i - 1].x < x && p.x > x)
      expect(points[level].y, `${date} is level`).toBeCloseTo(points[level - 1].y, 1)
      expect(Math.abs(points[level].y - toY(balance)), `${date} holds ${balance}`).toBeLessThan(1.5)
    }
  }
})

test('every day can be read with nothing scheduled', async ({ page }) => {
  await openForecast(page, withItems(OPENING, []), 30)
  const flat = (await corners(page)).map((p) => p.y)
  expect(Math.max(...flat) - Math.min(...flat), 'a flat line').toBeLessThan(0.1)
  await expect(page.getByTestId('chart-low-label')).toHaveText(`Low ${peso(OPENING)}, now`)
  for (const bar of ['chart-in', 'chart-out']) await expect(page.getByTestId(bar)).toHaveCount(0)
  for (const n of [0, 17, 29]) {
    await pointAt(page, n, 30)
    await expect(page.getByTestId('day-line-date')).toHaveText(longDate(day(n)))
    await expect(page.getByTestId('day-line-balance')).toHaveText(peso(OPENING))
    await expect(dayLine(page)).toContainText('Nothing scheduled this day.')
  }
})

test('dips within a day', async ({ page }) => {
  await openForecast(page, withItems(14_000, DIP), 30)
  const { toY } = await scaleOf(page, 'chart-balance')
  const thin = await boxOf(page.locator('.chart-dip line'))
  expect(Math.abs(thin.x + thin.width / 2 - (await daysAcross(page, 30))(9)), 'on its day').toBeLessThan(1.5)
  expect(Math.abs(thin.y - toY(41_500)), 'from where the day ends').toBeLessThan(2)
  expect(Math.abs(thin.y + thin.height - toY(-1_000)), 'to the lowest balance').toBeLessThan(2)
  await expect(page.locator('.chart-below-zero path')).toBeVisible()
  await shot(page, 'dips', { fullPage: false })
  // A lowest day that ends at its low has none, and nothing is shaded when nothing is below zero.
  await openForecast(page, withItems(20_000, [planned(day(9), 'Rent', -15_000)]), 30)
  await expect(page.locator('.chart-low')).toBeVisible()
  await expect(page.locator('.chart-dip')).toHaveCount(0)
  await expect(page.locator('.chart-below-zero')).toHaveCount(0)
})

for (const width of [360, 390, 1440]) {
  test(`in and out bars at ${width} px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 })
    for (const count of [30, 60, 90]) {
      await openForecast(page, DATA, count)
      const { grouping, groups, days } = sent(DATA, count)
      expect(grouping).toBe(count === 30 ? 'day' : 'week')
      await expect(page.getByTestId('chart-bars-title')).toHaveText(`Money in and out, by ${grouping}`)
      const { toY } = await scaleOf(page, 'chart-bars')
      const at = await daysAcross(page, count)
      const middle = (g: (typeof groups)[number]): number => (at(days.findIndex((d) => d.date === g.start)) + at(days.findIndex((d) => d.date === g.end))) / 2
      for (const [name, of] of [['chart-in', 'money_in'], ['chart-out', 'money_out']] as const) {
        const expected = groups.filter((g) => g[of] > 0)
        expect(expected.length).toBeGreaterThan(0)
        const bars = await page.getByTestId(name).evaluateAll((all) => all.map((bar) => bar.getBoundingClientRect().toJSON() as Box))
        expect(bars, `${count} days: ${name}`).toHaveLength(expected.length)
        for (const [i, group] of expected.entries()) {
          const words = `${count} days: ${name} from ${group.start}`
          expect(Math.abs(bars[i].x + bars[i].width / 2 - middle(group)), `${words}: under its days`).toBeLessThan(1)
          expect(Math.abs(bars[i].height - Math.abs(toY(group[of]) - toY(0))), `${words}: ${group[of]}`).toBeLessThan(1.5)
          // In goes up from zero, out goes down.
          expect(Math.abs((name === 'chart-in' ? bars[i].y + bars[i].height : bars[i].y) - toY(0)), `${words}: from zero`).toBeLessThan(1)
          if (i > 0) expect(bars[i].x, `${words}: clear of the one before`).toBeGreaterThan(bars[i - 1].x + bars[i - 1].width)
        }
      }
    }
  })
}

for (const [which, start] of [['last', '2026-03-11'], ['first', '2026-03-15']] as const) {
  test(`in and out bars: a ${which} week of one day at 360 px`, async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 900 })
    const from: HouseholdData = { ...household, timeline: { ...household.timeline, window_start: start } }
    const one = which === 'last' ? 89 : 0
    const beside = which === 'last' ? 86 : 3
    const both = (n: number): Planned[] => [planned(dayAfter(start, n), 'Rent', -6_000), planned(dayAfter(start, n), 'Salary', 7_000)]
    const data = withItems(OPENING, [...both(one), ...both(beside)], from)
    const { groups } = sent(data, 90)
    const [alone, next] = which === 'last' ? [groups[groups.length - 1], groups[groups.length - 2]] : [groups[0], groups[1]]
    expect(alone.start, 'a week of one day').toBe(alone.end)
    expect(next.money_in, 'beside a week with money').toBe(7_000)
    await openForecast(page, data, 90)
    const at = await daysAcross(page, 90)
    expect(at(1) - at(0), 'a day is narrower than its bar').toBeLessThan(3)
    for (const name of ['chart-in', 'chart-out']) {
      const bars = await page.getByTestId(name).evaluateAll((all) => all.map((bar) => bar.getBoundingClientRect().toJSON() as Box))
      expect(bars).toHaveLength(2)
      const thin = bars[which === 'last' ? 1 : 0]
      expect(thin.width, `${name}: wide enough to see`).toBeGreaterThanOrEqual(2.99)
      expect(Math.abs(thin.x + thin.width / 2 - at(one)), `${name}: on its day`).toBeLessThan(1)
      expect(bars[1].x - (bars[0].x + bars[0].width), `${name}: clear of the one beside it`).toBeGreaterThan(0.5)
    }
  })
}

test.describe('detail line', () => {
  for (const width of [360, 1440]) {
    test(`at ${width} px`, async ({ page }) => {
      await page.setViewportSize({ width, height: 900 })
      await openForecast(page)
      const { days, row } = sent(DATA, 60)
      const date = page.getByTestId('day-line-date')
      const balance = page.getByTestId('day-line-balance')
      const heights = new Set<number>()
      const measure = async (): Promise<void> => void heights.add((await boxOf(dayLine(page))).height)
      const inside = async (texts: Locator): Promise<void> => {
        const frame = await boxOf(dayLine(page))
        for (const text of await written(texts)) expect(text.x >= frame.x && text.x + text.width <= frame.x + frame.width && text.y + text.height <= frame.y + frame.height, `"${text.text}" is whole`).toBe(true)
      }

      // No day chosen.
      await expect(date).toHaveText(`Today, ${longDate(TODAY)}`)
      await expect(balance).toHaveText(peso(OPENING))
      await expect(page.getByTestId('day-line-hint').locator('span:visible')).toHaveText(test.info().project.name === 'phone' ? TOUCH_HINT : HINT)
      await measure()

      // A day inside a week's bar: its own item only.
      await pointAt(page, 13, 60)
      await expect(date).toHaveText(longDate(day(13)))
      await expect(items(page)).toHaveCount(1)
      await expect(balance).toHaveText(peso(days[13].balance))
      await measure()

      // A quiet day keeps the balance of the day before.
      await pointAt(page, 14, 60)
      await expect(date).toHaveText(longDate(day(14)))
      await expect(balance).toHaveText(peso(days[13].balance))
      await expect(dayLine(page)).toContainText('Nothing scheduled this day.')
      await expect(page.getByTestId('day-line-low')).toHaveCount(0)
      await measure()

      // The first day, today: what is scheduled, not the hint.
      await pointAt(page, 0, 60)
      await expect(date).toHaveText(longDate(TODAY))
      await expect(page.getByTestId('day-line-hint')).toHaveCount(0)

      // A day that dips lower than it ends.
      await pointAt(page, 9, 60)
      await expect(balance).toHaveText(peso(days[9].balance))
      const rent = row.events.find((e) => e.view !== 'limited' && e.name === 'Rent')
      expect(rent!.running_balance).toBeLessThan(0)
      await expect(page.getByTestId('day-line-low')).toHaveText(`as low as ${peso(rent!.running_balance)}`)
      await expect(items(page)).toHaveText([/^Rent−₱15,000\.00$/, /^Salary\+₱42,500\.00$/])
      await inside(page.getByTestId('day-line-low'))
      await measure()

      // Seven items: three, and how many more. The long name is cut, no amount is.
      await pointAt(page, 21, 60)
      await expect(items(page)).toHaveCount(3)
      await expect(page.getByTestId('day-line-more')).toHaveText('and 4 more')
      const cut = await page.getByTestId('day-line-name').evaluateAll((names) => names.map((n) => ({ cut: n.scrollWidth > n.clientWidth, how: getComputedStyle(n).textOverflow })))
      expect(cut).toEqual([{ cut: true, how: 'ellipsis' }, { cut: false, how: 'ellipsis' }, { cut: false, how: 'ellipsis' }])
      expect(await page.getByTestId('day-line-amount').evaluateAll((amounts) => amounts.map((a) => a.scrollWidth <= a.clientWidth || getComputedStyle(a).display === 'inline'))).toEqual([true, true, true])
      await expect(page.getByTestId('day-line-amount')).toHaveText(['−₱1,000.00', '−₱1,100.00', '−₱1,200.00'])
      await inside(page.locator('[data-testid="day-line-amount"], [data-testid="day-line-more"]'))
      await measure()
      await shot(page, `line-${width}`, { fullPage: false })

      expect([...heights], 'one height for every day').toHaveLength(1)
    })
  }

  for (const [size, times] of [['tens of millions', 1], ['billions', 100]] as const) for (const width of [360, 390, 768, 1440]) {
    test(`holds ${size} at ${width} px`, async ({ page }) => {
      await page.setViewportSize({ width, height: 900 })
      const amounts = [-98_765_432, 45_678_901, -12_345_678, -11_111_111, 10_000_000].map((amount) => amount * times)
      const opening = 12_345_678 * times
      const data = withItems(opening, amounts.map((amount, i) => planned(day(9), `Made-up item ${i + 1}`, amount)))
      await openForecast(page, data)
      const rows = page.getByTestId('day-line-rows')
      await inSight(page)
      const before = await boxOf(dayLine(page))
      await pointAt(page, 9, 60)
      await expect(page.getByTestId('day-line-balance')).toHaveText(peso(amounts.reduce((sum, a) => sum + a, opening)))
      await expect(page.getByTestId('day-line-low')).toHaveText(`as low as ${peso(opening + amounts[0])}`)
      await expect(page.getByTestId('day-line-more')).toHaveText('and 2 more')
      await expect(page.getByTestId('day-line-amount')).toHaveText([peso(amounts[0]), `+${peso(amounts[1])}`, peso(amounts[2])])
      expect(await boxOf(dayLine(page)), 'no jump').toEqual(before)
      // What is in it, not only its box.
      const frame = await boxOf(rows)
      const texts = await written(rows.locator('[data-testid]:not([data-testid="day-line-balance-word"])'))
      expect(texts.length).toBeGreaterThan(10)
      for (const text of texts) {
        expect(text.x, `"${text.text}" starts inside`).toBeGreaterThanOrEqual(frame.x)
        expect(text.x + text.width, `"${text.text}" ends inside`).toBeLessThanOrEqual(frame.x + frame.width + 0.5)
        expect(text.y + text.height, `"${text.text}" stays above the edge`).toBeLessThanOrEqual(frame.y + frame.height + 0.5)
      }
      expect(await rows.evaluate((el) => [el.scrollWidth <= el.clientWidth, el.scrollHeight <= el.clientHeight])).toEqual([true, true])
      // The date, the amount and the word are on one row. Only beside billions on the narrowest screen does the word give way, and then all of it.
      const [date, balance, word] = await Promise.all(['day-line-date', 'day-line-balance', 'day-line-balance-word'].map((id) => boxOf(page.getByTestId(id))))
      expect(Math.abs(balance.y - date.y), 'the balance is beside the date').toBeLessThan(1)
      expect(overlaps(balance, date)).toBe(false)
      const under = word.y >= balance.y + balance.height - 1
      expect(under || (Math.abs(word.y - balance.y) < 1 && word.x + word.width <= balance.x && word.x >= date.x + date.width), 'the word is whole or out of sight').toBe(true)
      expect(under, 'only where the row is full').toBe(times === 100 && width === 360)
      await shot(page, `large-${times}-${width}`, { fullPage: false })
    })
  }

  test('says what the table says for every item', async ({ page }) => {
    await openForecast(page, DATA, 30)
    const { days } = sent(DATA, 30)
    const dates = [...new Set(MIXED.map((e) => e.date))].filter((d) => d <= days[29].date)
    await showAll(page)
    for (const at of dates) {
      const n = days.findIndex((d) => d.date === at)
      await pointAt(page, n, 30)
      await expect(page.getByTestId('day-line-date')).toHaveText(longDate(at))
      const rows = page.getByTestId('timeline-row').filter({ hasText: longDate(at) })
      const lines = await rows.evaluateAll((all) => all.map((r) => [r.querySelector('[data-testid="timeline-name"]')?.textContent, r.querySelector('[data-testid="timeline-amount"]')?.textContent]))
      expect(lines.length).toBe(MIXED.filter((e) => e.date === at).length)
      expect(await items(page).evaluateAll((all) => all.map((i) => [...i.children].map((c) => c.textContent)))).toEqual(lines.slice(0, 3))
    }
  })

  test('changing the period, tag, currency or account clears the day', async ({ page }) => {
    await mockHousehold(page, withDollarTimeline(withMainAccount(DATA)))
    await addRoutes(page, [timelineRoute((q) => {
      const { timeline } = withDollarTimeline(DATA)
      return q.has('account_id') ? { ...timeline, account: { account_id: 11, account_name: 'BPI Payroll', currency: 'PHP' } as CashflowTimeline['account'] } : timeline
    })])
    await page.goto('/forecast')
    await drawn(page)
    const today = `Today, ${longDate(TODAY)}`
    const scope = page.getByTestId('timeline-scope')
    const changes: [string, () => Promise<unknown>][] = [
      ['the period', () => period(page, 90).click()],
      ['the period, back to one already here', () => period(page, 60).click()],
      ['the account', () => scope.getByRole('button', { name: 'All cash accounts' }).click()],
      ['the tag', () => page.getByTestId('tag-filter').selectOption({ index: 1 })],
      ['the currency', () => page.getByRole('button', { name: 'USD', exact: true }).click()],
    ]
    for (const [what, change] of changes) {
      await chart(page).focus()
      await page.keyboard.press('End')
      await expect(page.getByTestId('day-line-date'), `a day is chosen before ${what}`).not.toHaveText(today)
      await change()
      await expect(page.getByTestId('day-line-date'), what).toHaveText(today)
      await drawn(page)
      await expect(page.locator('.chart-guide'), what).toHaveCount(0)
    }
  })
})

test('keyboard', async ({ page }) => {
  await openForecast(page)
  const count = 60
  await period(page, 90).focus()
  await page.keyboard.press('Tab')
  await expect(chart(page), 'the next stop').toBeFocused()
  expect(await chart(page).evaluate((el) => getComputedStyle(el).outlineStyle !== 'none' || getComputedStyle(el).boxShadow !== 'none'), 'focus shows').toBe(true)
  await expect(chart(page).locator('[tabindex="0"], a, button')).toHaveCount(0)
  const { days } = sent(DATA, count)
  await expect(chart(page)).toHaveAccessibleName(`Balance and money in and out from ${longDate(days[0].date)} to ${longDate(days[count - 1].date)}. The same figures are in the Scheduled items table.`)

  const date = page.getByTestId('day-line-date')
  const at = async (key: string, n: number): Promise<void> => {
    await page.keyboard.press(key)
    await expect(date, `${key} goes to day ${n}`).toHaveText(longDate(day(n)))
    await expect(page.locator('.chart-guide')).toHaveCount(2)
  }
  // The first press starts at today, whichever way it goes.
  await at('ArrowLeft', 0)
  await page.keyboard.press('Escape')
  await expect(date).toHaveText(`Today, ${longDate(TODAY)}`)
  await expect(page.locator('.chart-guide')).toHaveCount(0)
  await expect(chart(page), 'focus stays after Escape').toBeFocused()
  await at('ArrowRight', 0)
  await at('ArrowRight', 1)
  await at('ArrowRight', 2)
  await at('ArrowLeft', 1)
  await at('End', count - 1)
  await at('ArrowRight', count - 1)
  await at('ArrowLeft', count - 2)
  await at('Home', 0)
  await at('ArrowLeft', 0)
  // The browser's own shortcuts are left alone.
  const kept = await chart(page).evaluate((el) =>
    (['altKey', 'ctrlKey', 'metaKey'] as const).map((held) => el.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true, [held]: true }))),
  )
  expect(kept, 'not taken').toEqual([true, true, true])
  await expect(date).toHaveText(longDate(day(0)))

  // Up, Down and the Page keys scroll the page and leave the day.
  await at('ArrowRight', 1)
  // Read where each scroll ended: a key pressed while the page still moves starts from halfway.
  await page.evaluate(() => {
    window.scrollTo({ top: 0, behavior: 'instant' })
    document.addEventListener('scrollend', () => { document.body.dataset.ended = String(window.scrollY) })
  })
  const ended = (): Promise<number> => page.evaluate(() => Number(document.body.dataset.ended ?? 0))
  for (const [down, up] of [['ArrowDown', 'ArrowUp'], ['PageDown', 'PageUp']]) {
    const before = await ended()
    await page.keyboard.press(down)
    await expect.poll(ended, { message: `${down} scrolls` }).toBeGreaterThan(before)
    const low = await ended()
    await page.keyboard.press(up)
    await expect.poll(ended, { message: `${up} scrolls back` }).toBeLessThan(low)
  }
  await expect(date).toHaveText(longDate(day(1)))
  await expect(chart(page)).toBeFocused()

  // One stop: the next Tab leaves the chart, and the day stays.
  await page.keyboard.press('Tab')
  await expect(chart(page)).not.toBeFocused()
  expect(await chart(page).evaluate((el) => el.contains(document.activeElement))).toBe(false)
  await expect(date).toHaveText(longDate(day(1)))
})

test('announced', async ({ page }) => {
  await openForecast(page)
  await expect(spoken(page)).toHaveAttribute('aria-live', 'polite')
  await expect(spoken(page)).toHaveText('')
  // Not as a mouse moves.
  await pointAt(page, 9, 60)
  await expect(page.getByTestId('day-line-date')).toHaveText(longDate(day(9)))
  await expect(spoken(page)).toHaveText('')
  await page.mouse.move(1, 1)
  // On a key: all the line shows.
  await chart(page).focus()
  await page.keyboard.press('Home')
  await expect(spoken(page)).toHaveText(`${longDate(TODAY)}. Balance ${peso(OPENING)}. Nothing scheduled this day.`)
  for (let i = 0; i < 9; i += 1) await page.keyboard.press('ArrowRight')
  const { row, days } = sent(DATA, 60)
  const lowest = Math.min(...row.events.filter((e) => e.date === day(9)).map((e) => e.running_balance))
  await expect(spoken(page)).toHaveText(`${longDate(day(9))}. Balance ${peso(days[9].balance)}, as low as ${peso(lowest)}. Rent −₱15,000.00, Salary +₱42,500.00.`)
  for (let i = 0; i < 12; i += 1) await page.keyboard.press('ArrowRight')
  await expect(spoken(page)).toContainText('and 4 more.')
  await page.keyboard.press('Escape')
  await expect(spoken(page)).toHaveText('')
  // On a tap.
  const box = await boxOf(chart(page))
  if (test.info().project.name === 'phone') {
    await page.touchscreen.tap((await daysAcross(page, 60))(4), box.y + 100)
    await expect(spoken(page)).toContainText(longDate(day(4)))
  }
})

test.describe('tap', () => {
  test('a mouse chooses the day under it, and leaving clears it', async ({ page }) => {
    await openForecast(page)
    const date = page.getByTestId('day-line-date')
    await pointAt(page, 4, 60)
    await expect(date).toHaveText(longDate(day(4)))
    await expect(items(page)).toHaveCount(1)
    await expect(page.locator('.chart-guide'), 'one in each plot').toHaveCount(2)
    const ring = await boxOf(page.locator('.chart-chosen circle'))
    expect(Math.abs(ring.x + ring.width / 2 - (await daysAcross(page, 60))(4))).toBeLessThan(1)
    // Over the bars too.
    await page.getByTestId('chart-bars').evaluate((el) => el.scrollIntoView({ block: 'center', behavior: 'instant' }))
    const bars = await boxOf(page.getByTestId('chart-bars'))
    await page.mouse.move((await daysAcross(page, 60))(9), bars.y + 40)
    await expect(date).toHaveText(longDate(day(9)))
    await page.getByRole('heading', { level: 1 }).hover()
    await expect(date).toHaveText(`Today, ${longDate(TODAY)}`)
    await expect(page.locator('.chart-guide')).toHaveCount(0)
  })

  test('the ring goes around the low dot, not over it', async ({ page }) => {
    const rent = planned(day(9), 'Rent', -15_000)
    // Around it, a little above it on the same day, and on the days beside it.
    for (const { width, count, items: list, days: chosen } of [
      { width: 1440, count: 30, items: [rent], days: [9] },
      { width: 1440, count: 30, items: [rent, planned(day(9), 'Refund', 200)], days: [9] },
      { width: 360, count: 30, items: [rent, planned(day(9), 'Refund', 900)], days: [9] },
      { width: 360, count: 90, items: [planned(day(8), 'Bills', -14_800), planned(day(9), 'Water bill', -200), planned(day(10), 'Refund', 300)], days: [8, 9, 10, 11] },
    ]) {
      await page.setViewportSize({ width, height: 900 })
      await openForecast(page, withItems(9_000, list), count)
      await chart(page).evaluate((el) => el.scrollIntoView({ block: 'center', behavior: 'instant' }))
      const across = await daysAcross(page, count)
      for (const n of chosen) {
        const words = `${count} days at ${width} px, day ${n}`
        await pointAt(page, n, count)
        await expect(page.getByTestId('day-line-date')).toHaveText(longDate(day(n)))
        await expect(page.locator('.chart-chosen circle'), words).toHaveCount(1)
        const { dot, ring, dotIsOver } = await page.evaluate(() => {
          const read = (circle: SVGCircleElement) => {
            const { left, top, width, height } = circle.getBoundingClientRect()
            const { strokeWidth, fillOpacity, opacity } = getComputedStyle(circle)
            return { x: left + width / 2, y: top + height / 2, r: circle.r.baseVal.value, edge: parseFloat(strokeWidth), fill: circle.getAttribute('fill'), seen: Number(fillOpacity) * Number(opacity) }
          }
          const low = document.querySelector<SVGCircleElement>('.chart-low circle')
          const mark = document.querySelector<SVGCircleElement>('.chart-chosen circle')
          if (!low || !mark) throw new Error('a mark is missing')
          // An SVG paints its parts in the order they stand in it.
          return { dot: read(low), ring: read(mark), dotIsOver: (mark.compareDocumentPosition(low) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0 }
        })
        expect(Math.abs(ring.x - across(n)), `${words}: on its own day`).toBeLessThan(1)
        expect(Math.hypot(ring.x - dot.x, ring.y - dot.y), `${words}: so near that a usual mark would touch the dot`).toBeLessThan(5 + 1 + dot.r + dot.edge / 2)
        expect({ fill: ring.fill, edge: ring.edge }, `${words}: open`).toEqual({ fill: 'none', edge: 2 })
        expect(ring.r - ring.edge / 2, `${words}: larger than the whole dot`).toBeGreaterThan(dot.r + dot.edge / 2)
        expect(dot, `${words}: the low dot is as always`).toMatchObject({ r: 5.5, edge: 2, fill: 'rgb(var(--danger))', seen: 1 })
        expect(dotIsOver, `${words}: the dot is painted over the ring`).toBe(true)
      }
      // Away from the low dot it is the usual mark.
      await pointAt(page, 25, count)
      await expect(page.locator('.chart-chosen circle')).not.toHaveAttribute('fill', 'none')
    }
  })

  /** A finger put down at `from` and drawn to `to`, in small steps, as a touch screen sends it. */
  async function drag(page: Page, from: { x: number; y: number }, to: { x: number; y: number }, between?: () => Promise<void>): Promise<void> {
    const screen = await page.context().newCDPSession(page)
    const touch = (type: 'touchStart' | 'touchMove' | 'touchEnd', at?: { x: number; y: number }) => screen.send('Input.dispatchTouchEvent', { type, touchPoints: at ? [at] : [] })
    await touch('touchStart', from)
    for (let i = 1; i <= 10; i += 1) await touch('touchMove', { x: from.x + ((to.x - from.x) * i) / 10, y: from.y + ((to.y - from.y) * i) / 10 })
    await between?.()
    await touch('touchEnd')
    await screen.detach()
  }

  test('on a phone', async ({ page }) => {
    test.skip(test.info().project.name !== 'phone', 'a touch screen')
    await openForecast(page, DATA, 30)
    const date = page.getByTestId('day-line-date')
    const at = await daysAcross(page, 30)
    /** Brings the chart to the middle of the screen, clear of the bar, and says how far down its line is. */
    const centred = async (): Promise<number> => {
      await chart(page).evaluate((el) => el.scrollIntoView({ block: 'center', behavior: 'instant' }))
      return (await boxOf(chart(page))).y + 100
    }
    let y = await centred()
    // Each day can be reached.
    for (let n = 0; n < 30; n += 1) {
      await page.touchscreen.tap(at(n), y)
      await expect(date, `a tap on day ${n}`).toHaveText(longDate(day(n)))
    }
    // It stays, also when something else is touched.
    await page.getByRole('heading', { level: 1 }).tap()
    await expect(date).toHaveText(longDate(day(29)))

    y = await centred()
    // Sideways: the days are read as the finger goes, and the page stays.
    const scrolled = (): Promise<number> => page.evaluate(() => window.scrollY)
    const before = await scrolled()
    await drag(page, { x: at(3), y }, { x: at(20), y: y + 4 }, async () => expect(date, 'while the finger is down').toHaveText(longDate(day(20))))
    await expect(date, 'after it is lifted').toHaveText(longDate(day(20)))
    expect(await scrolled()).toBe(before)

    // Up: the page scrolls, and no day is chosen. The finger goes down on the chart.
    const from = { x: at(8), y: y + 200 }
    expect(await page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.closest('[data-testid="forecast-chart"]') !== null, from), 'on the chart').toBe(true)
    await drag(page, from, { x: at(8), y: y - 100 })
    await expect.poll(scrolled, { message: 'the page scrolls' }).toBeGreaterThan(before + 100)
    await expect(date).toHaveText(longDate(day(20)))
  })

  test('a slanted swipe reads days only when it goes more across than down', async ({ page }) => {
    test.skip(test.info().project.name !== 'phone', 'a touch screen')
    await openForecast(page, DATA, 30)
    await chart(page).evaluate((el) => el.scrollIntoView({ block: 'center', behavior: 'instant' }))
    const date = page.getByTestId('day-line-date')
    const at = await daysAcross(page, 30)
    const y = (await boxOf(chart(page))).y + 200
    const today = `Today, ${longDate(TODAY)}`
    /** What the chart itself makes of a finger, before the browser may take it to scroll. */
    const swipe = (dx: number, dy: number): Promise<void> =>
      chart(page).evaluate(
        (el, { x, y: top, dx: across, dy: down }) => {
          const send = (type: string, part: number): boolean =>
            el.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerId: 7, pointerType: 'touch', isPrimary: true, clientX: x + across * part, clientY: top + down * part }))
          send('pointerdown', 0)
          for (const part of [0.25, 0.5, 0.75, 1]) send('pointermove', part)
          send('pointerup', 1)
        },
        { x: at(12), y, dx, dy },
      )
    for (const [dx, dy] of [[40, 60], [-40, 60], [40, -60], [-40, -60]]) {
      await swipe(dx, dy)
      await expect(date, `${dx} across and ${dy} down`).toHaveText(today)
    }
    for (const [dx, dy] of [[60, 40], [-60, 40], [60, -40], [-60, -40]]) {
      await swipe(dx, dy)
      const to = Math.floor((at(12) + dx - at(0)) / (at(1) - at(0)) + 0.5)
      await expect(date, `${dx} across and ${dy} down`).toHaveText(longDate(day(to)))
      await chart(page).press('Escape')
      await expect(date).toHaveText(today)
    }

    // A real finger, slanted: the page scrolls and no day is chosen.
    const scrolled = (): Promise<number> => page.evaluate(() => window.scrollY)
    const before = await scrolled()
    await drag(page, { x: at(8), y }, { x: at(8) + 90, y: y - 240 })
    await expect.poll(scrolled, { message: 'the page scrolls' }).toBeGreaterThan(before + 100)
    await expect(date).toHaveText(today)
  })
})

test('limited and foreign rows', async ({ page }) => {
  await openForecast(page)
  for (const [n, name, amount, says] of [
    [13, FX_NAME, '−≈ PHP 640.00 (USD 11.99)', 'Estimated at 53.4 per USD, rate for 2026-03-24'],
    [16, 'Household item', '−₱1,500.00', null],
  ] as const) {
    await pointAt(page, n, 60)
    await expect(page.getByTestId('day-line-date')).toHaveText(longDate(day(n)))
    await expect(items(page)).toHaveCount(1)
    await expect(page.getByTestId('day-line-name')).toHaveText(name)
    await expect(page.getByTestId('day-line-amount')).toHaveText(amount)
    await expect(tableRow(page, name).getByTestId('timeline-amount')).toHaveText(amount)
    // What the amount says when pointed at: the rate and its day, and nothing for a limited item.
    for (const shown of [page.getByTestId('day-line-amount'), tableRow(page, name).getByTestId('timeline-amount')]) {
      expect(await shown.getAttribute('title')).toBe(says)
    }
  }
})

test.describe('arrives once', () => {
  interface Wipe {
    on: string | null
    duration: number
    easing: string
    frames: string[]
  }
  /** Every animation from code is stopped at its first frame as it starts. */
  const pauseMoves = async (page: Page): Promise<void> => {
    await page.addInitScript(() => {
      const animate = Element.prototype.animate
      Element.prototype.animate = function (...args) {
        const made = animate.apply(this, args)
        made.pause()
        made.currentTime = 0
        return made
      }
    })
  }
  const wipes = (page: Page): Promise<Wipe[]> =>
    page.evaluate(() =>
      document.getAnimations().flatMap((animation) => {
        const effect = animation.effect as KeyframeEffect
        const frames = effect.getKeyframes()
        if (!frames.some((frame) => 'clipPath' in frame)) return []
        return [{ on: (effect.target as HTMLElement).dataset.testid ?? null, duration: Number(effect.getTiming().duration), easing: effect.getTiming().easing ?? '', frames: frames.map((frame) => String(frame.clipPath)) }]
      }),
    )
  /** Holds each reply until it is let go. */
  async function held(page: Page, path: RegExp): Promise<{ count: () => number; release: () => Promise<void> }> {
    const waiting: Route[] = []
    let holding = true
    let seen = 0
    await page.route(path, async (route) => {
      seen += 1
      if (holding) waiting.push(route)
      else await route.fallback()
    })
    return {
      count: () => seen,
      release: async () => {
        holding = false
        await Promise.all(waiting.splice(0).map((route) => route.fallback()))
      },
    }
  }
  const TIMELINE = /\/api\/v1\/forecast\/timeline/

  test('with one wipe of the chart alone', async ({ page }) => {
    await pauseMoves(page)
    await mockHousehold(page, DATA)
    const timeline = await held(page, TIMELINE)
    await page.goto('/forecast')
    await expect(page.getByTestId('forecast-outline')).toBeVisible({ timeout: READY_MS })
    await expect.poll(timeline.count).toBe(1)
    await timeline.release()
    await expect(line(page)).toBeAttached({ timeout: READY_MS })
    expect(await wipes(page)).toEqual([{ on: 'forecast-chart-drawing', duration: 400, easing: 'cubic-bezier(0.3, 0, 0.2, 1)', frames: ['inset(0px 100% 0px 0px)', 'inset(0px)'] }])
    // At its first frame everything else is there.
    const seen = (at: number): Promise<string> =>
      drawing(page).evaluate((el, time) => {
        const [wipe] = el.getAnimations()
        wipe.currentTime = time
        return getComputedStyle(el).clipPath
      }, at)
    expect(await seen(0)).toBe('inset(0px 100% 0px 0px)')
    await expect(page.getByTestId('forecast-lowest')).toBeVisible()
    await expect(page.getByTestId('day-line-balance')).toHaveText(peso(OPENING))
    await expect(page.getByTestId('timeline-amount').first()).toBeVisible()
    await expect(page.getByTestId('chart-key')).toBeVisible()
    for (const outside of [dayLine(page), page.locator('dl'), page.getByRole('table'), page.getByTestId('chart-key')]) {
      expect(await outside.evaluate((el) => el.closest('[data-testid="forecast-chart-drawing"]')), 'outside what is wiped').toBeNull()
    }
    // Midway part of it shows, and the chart can be read, also where it is still covered.
    expect(await seen(200)).toMatch(/^inset\(0px [\d.]+% 0px 0px\)$/)
    await pointAt(page, 44, 60)
    await expect(page.getByTestId('day-line-date')).toHaveText(longDate(day(44)))
    await drawing(page).evaluate((el) => el.getAnimations()[0].finish())
    expect(await wipes(page)).toEqual([])
    expect(await drawing(page).evaluate((el) => getComputedStyle(el).clipPath)).toBe('none')
  })

  /** What moved on the chart since the last look. */
  const chartMoves = async (page: Page) => (await moved(page)).filter((m) => m.piece === 'chart')

  test('and not again after a change, a refresh or on coming back', async ({ page }) => {
    await recordMotion(page)
    const data = withDollarTimeline(withMainAccount(DATA))
    await mockHousehold(page, data)
    let opening = OPENING
    await addRoutes(page, [timelineRoute((q) => {
      const { timeline } = withDollarTimeline(withItems(opening, MIXED))
      return q.has('account_id') ? { ...timeline, account: { account_id: 11, account_name: 'BPI Payroll', currency: 'PHP' } as CashflowTimeline['account'] } : timeline
    })])
    await page.goto('/forecast')
    await drawn(page)
    expect(await chartMoves(page), 'the first time').toEqual([{ what: 'move', ms: 400, piece: 'chart', still: false }])
    const changes: [string, () => Promise<unknown>][] = [
      ['the period', () => period(page, 90).click()],
      ['the period again', () => period(page, 30).click()],
      ['the account', () => page.getByTestId('timeline-scope').getByRole('button', { name: 'All cash accounts' }).click()],
      ['the tag', () => page.getByTestId('tag-filter').selectOption({ index: 1 })],
      ['the currency', () => page.getByRole('button', { name: 'USD', exact: true }).click()],
      ['the currency, back', () => page.getByRole('button', { name: 'PHP', exact: true }).click()],
    ]
    for (const [what, change] of changes) {
      const path = await line(page).getAttribute('d')
      await change()
      await page.waitForLoadState('networkidle')
      await drawn(page)
      if (!what.startsWith('the account') && what !== 'the tag') await expect.poll(() => line(page).getAttribute('d'), { message: `${what} draws another chart` }).not.toBe(path)
      expect(await chartMoves(page), what).toEqual([])
    }

    // Away and back: the kept chart is there at once, and then its refresh, with other figures.
    const go = (name: string) => page.locator('nav').getByRole('link', { name, exact: true }).filter({ visible: true }).first().click()
    await go('Accounts')
    await expect(page.getByRole('heading', { level: 1, name: 'Accounts' })).toBeVisible()
    await page.waitForLoadState('networkidle')
    const timeline = await held(page, TIMELINE)
    opening = OPENING + 1_000
    await go('Forecast')
    await drawn(page)
    await expect(page.getByTestId('day-line-balance')).toHaveText(peso(OPENING))
    expect(await chartMoves(page), 'on coming back').toEqual([])
    await expect.poll(timeline.count).toBeGreaterThan(0)
    await timeline.release()
    await expect(page.getByTestId('day-line-balance')).toHaveText(peso(OPENING + 1_000))
    expect(await chartMoves(page), 'after the refresh').toEqual([])
  })

  for (const [why, still] of [
    ['with animations off', (page: Page) => page.addInitScript(() => localStorage.setItem('studiosc-animations', 'off'))],
    ['with reduced motion', (page: Page) => page.emulateMedia({ reducedMotion: 'reduce' })],
  ] as const) {
    test(`${why} it is just there`, async ({ page }) => {
      await still(page)
      await recordMotion(page)
      await openForecast(page)
      expect((await moved(page)).filter((m) => m.what === 'move')).toEqual([])
      await expect(drawing(page)).toHaveCSS('clip-path', 'none')
    })
  }
})

test('chart file fails', async ({ page }) => {
  let refused = 0
  let serve = (): void => {}
  const again = new Promise<void>((resolve) => (serve = resolve))
  await page.route(/\/assets\/BalanceChart-[^/]+\.js$/, async (route) => {
    refused += 1
    if (refused === 1) await route.abort()
    else {
      await again
      await route.fallback()
    }
  })
  await mockHousehold(page, DATA)
  await page.goto('/forecast')
  const failed = page.getByTestId('chart-failed')
  await expect(failed.getByRole('alert')).toHaveText("Couldn't load the chart", { timeout: READY_MS })
  // The rest works, in the same space.
  await expect(page.getByTestId('forecast-lowest')).toBeVisible()
  await expect(page.getByTestId('timeline-amount').first()).toBeVisible()
  await expect(page.getByTestId('day-line-balance')).toHaveText(peso(OPENING))
  const table = await page.getByRole('heading', { name: 'Scheduled items' }).evaluate((h) => h.getBoundingClientRect().y + window.scrollY)
  await period(page, 30).click()
  await expect(page.getByText(`On ${shortDate(day(29))}`, { exact: true })).toBeVisible()
  await expect(failed).toBeVisible()
  expect(refused, 'it is not asked for again by itself').toBe(1)
  await failed.getByRole('button', { name: 'Try again' }).click()
  await expect(page.getByTestId('chart-picture'), 'the picture stands there meanwhile').toBeVisible()
  await expect(failed).toHaveCount(0)
  serve()
  await drawn(page)
  await expect(failed).toHaveCount(0)
  expect(refused).toBe(2)
  expect(await page.getByRole('heading', { name: 'Scheduled items' }).evaluate((h) => h.getBoundingClientRect().y + window.scrollY), 'nothing changed place').toBe(table)
})

/**
 * A made-up answer of its own for each period, account and tag: other names, accounts and amounts, and only items inside
 * the period. `days=60` and `horizon=60d` ask for the same one.
 */
function answerTo(q: URLSearchParams): CashflowTimeline {
  const count = parseInt(q.get('horizon') ?? q.get('days') ?? '60', 10)
  const own = count + (q.has('account_id') ? 1_000 : 0) + (q.has('tag') ? 200 : 0)
  const more = (amount: number): number => amount + Math.sign(amount) * own
  const items = MIXED.filter((e) => e.date < day(count)).map((e): Planned | PlannedLimited =>
    e.view === 'limited'
      ? { ...e, display_name: `${e.display_name} ${own}`, face_amount: more(e.face_amount), cash_delta: more(e.cash_delta) }
      : { ...e, name: `${e.name} ${own}`, amount: more(e.amount), accounts: [{ account_id: 11, account_name: `Wallet ${own}`, amount: more(e.amount), currency: 'PHP' }] },
  )
  const account: CashflowTimeline['account'] = q.has('account_id') ? { account_id: 11, account_name: 'BPI Payroll', currency: 'PHP' } : undefined
  return { ...forecastOf(household.timeline, OPENING + own, items), window_end: day(count - 1), ...(account && { account }) }
}

test('same request', async ({ page }) => {
  const data = withMainAccount(DATA)
  const asked: string[] = []
  page.on('request', (request) => {
    const url = new URL(request.url())
    if (url.pathname.startsWith('/api/v1/')) asked.push(`${request.method()} ${url.pathname.replace('/api/v1', '')}${url.search}`)
  })
  const timelines = (): string[] => asked.filter((a) => a.includes('/forecast/timeline'))
  await mockHousehold(page, data)
  await addRoutes(page, [timelineRoute(answerTo)])
  await page.goto('/')
  await expect(page.getByRole('img', { name: /^Projected running balance from/ })).toBeVisible({ timeout: READY_MS })
  await page.waitForLoadState('networkidle')
  expect(timelines(), "Home's card").toEqual(['GET /forecast/timeline?days=60'])

  asked.length = 0
  await page.locator('nav').getByRole('link', { name: 'Forecast', exact: true }).filter({ visible: true }).first().click()
  await drawn(page)
  await page.waitForLoadState('networkidle')
  expect(asked, 'the page asks for the forecast once, and nothing else: Home has read the accounts').toEqual(['GET /forecast/timeline?horizon=60d&account_id=11'])

  /** The four figures and every field of every item, as the page writes them, against the answer to what was asked. */
  const same = async (request: string): Promise<void> => {
    const q = new URLSearchParams(request.split('?')[1])
    const { account, by_currency } = answerTo(q)
    const row = by_currency[0]
    await expect(page.getByTestId('forecast-sentence-account')).toHaveText(account ? ['This is BPI Payroll alone, before overflow.'] : [])
    await showAll(page)
    await expect
      .poll(() => page.locator('dl > div').evaluateAll((all) => all.map((f) => [f.querySelector('dt')?.textContent, f.querySelector('dd')?.textContent])), { message: `${request}: the figures` })
      .toEqual([
        ['Lowest point', peso(row.lowest_balance)],
        ['Now', peso(row.opening_balance)],
        [`On ${shortDate(day(parseInt(q.get('horizon')!, 10) - 1))}`, peso(row.closing_balance)],
        ['Change', peso(row.closing_balance - row.opening_balance)],
      ])
    const signed = (amount: number): string => `${amount > 0 ? '+' : ''}${peso(amount)}`
    const sentRows = row.events.map((e) => {
      const estimated = e.view !== 'limited' && e.estimated
      return {
        date: longDate(e.date),
        name: e.view === 'limited' ? e.display_name : e.name,
        account: e.view === 'limited' ? '—' : e.accounts?.[0].account_name,
        amount: estimated ? `−≈ ${peso(-e.amount).replace('₱', 'PHP ')} (USD 11.99)` : signed(e.view === 'limited' ? e.cash_delta : e.amount),
        said: estimated ? 'Estimated at 53.4 per USD, rate for 2026-03-24' : null,
        balance: peso(e.running_balance),
      }
    })
    await expect
      .poll(
        () =>
          page.locator('tbody tr').evaluateAll((rows) =>
            rows.map((r) => {
              const [date, name, from, amount, balance] = ['date', 'name', 'account', 'amount', 'balance'].map((id) => r.querySelector(`[data-testid="timeline-${id}"]`)!)
              return { date: date.textContent, name: name.textContent, account: from.textContent, amount: amount.textContent, said: amount.getAttribute('title'), balance: balance.textContent }
            }),
          ),
        { message: `${request}: every item` },
      )
      .toEqual(sentRows)
  }
  await same(asked[0])
  const scope = page.getByTestId('timeline-scope')
  const steps: [string, () => Promise<unknown>][] = [
    ['horizon=30d&account_id=11', () => period(page, 30).click()],
    ['horizon=90d&account_id=11', () => period(page, 90).click()],
    ['horizon=90d', () => scope.getByRole('button', { name: 'All cash accounts' }).click()],
    ['horizon=90d&tag=', () => page.getByTestId('tag-filter').selectOption({ index: 1 })],
    ['horizon=30d&tag=', () => period(page, 30).click()],
    ['horizon=60d&tag=', () => period(page, 60).click()],
  ]
  for (const [query, change] of steps) {
    asked.length = 0
    await change()
    await expect.poll(timelines).toHaveLength(1)
    await page.waitForLoadState('networkidle')
    expect(asked, query).toHaveLength(1)
    expect(asked[0].replace(/tag=\d+/, 'tag=')).toBe(`GET /forecast/timeline?${query}`)
    await drawn(page)
    await same(asked[0])
  }
  // The address names the period as before.
  await period(page, 90).click()
  await expect(page).toHaveURL(/\/forecast\?.*days=90/)

  // Home's own answer is kept apart from Forecast's.
  asked.length = 0
  await page.locator('nav').getByRole('link', { name: 'Home', exact: true }).filter({ visible: true }).first().click()
  await expect(page.getByRole('img', { name: /^Projected running balance from/ })).toBeVisible()
  await page.waitForLoadState('networkidle')
  expect(timelines()).toEqual(['GET /forecast/timeline?days=60'])
  const home = answerTo(new URLSearchParams('days=60')).by_currency[0]
  await expect(page.locator('[data-onboarding="cashflow-timeline"] dl dd')).toHaveText([home.opening_balance, home.lowest_balance, home.closing_balance].map(peso))
})

// ─── The page around the chart ──────────────────────────────────────────────────────────────────

const sentence = (page: Page): Locator => page.getByTestId('forecast-sentence')
const title = (page: Page): Locator => page.getByTestId('forecast-sentence-title')
const text = (page: Page): Locator => page.getByTestId('forecast-sentence-text')
const rowsOf = (page: Page): Locator => page.getByTestId('timeline-row')
const marked = (page: Page): Locator => page.locator('[data-testid="timeline-row"][data-chosen]')
const dateOf = (row: Locator): Locator => row.getByRole('button')
const more = (page: Page): Locator => page.getByTestId('timeline-more')
const dollar = (n: number): string => peso(n).replace('₱', '$')

const SALARY = 42_500
const BILLS = [planned(day(4), 'Electric bill', -3_200.5), planned(day(8), 'Card', -6_000), planned(day(10), 'Rent', -15_000)]
const LARGEST = 'The largest bills up to then: Rent ₱15,000.00, Card ₱6,000.00, Electric bill ₱3,200.50.'

/** Opens each made-up forecast of 30 days and reads its sentence. */
async function eachSays(page: Page, cases: readonly { what: string; opening: number; items: readonly (Planned | PlannedLimited)[]; title: string; text: string }[]): Promise<void> {
  for (const c of cases) {
    await openForecast(page, withItems(c.opening, c.items), 30)
    await expect(title(page), c.what).toHaveText(c.title)
    await expect(text(page), c.what).toHaveText(c.text)
    // An icon and words, not only a colour.
    await expect(sentence(page).locator(`svg[data-icon="${c.title.includes('hort') ? 'warning' : 'check'}"]`), c.what).toHaveCount(1)
  }
}

test('shortfall sentence', async ({ page }) => {
  const short = `Will run short on ${shortDate(day(10))}`
  const end = shortDate(day(29))
  await eachSays(page, [
    { what: 'income 3 days later', opening: 20_000, items: [...BILLS, planned(day(13), 'Salary', SALARY)], title: short, text: `Rent leaves it at −₱4,200.50. The next income is 3 days later. ${LARGEST}` },
    { what: 'income the next day', opening: 20_000, items: [...BILLS, planned(day(11), 'Salary', SALARY)], title: short, text: `Rent leaves it at −₱4,200.50. The next income is 1 day later. ${LARGEST}` },
    { what: 'income the same day', opening: 20_000, items: [...BILLS, planned(day(10), 'Salary', SALARY)], title: short, text: `Rent leaves it at −₱4,200.50. Income arrives later that day. ${LARGEST}` },
    { what: 'no income', opening: 20_000, items: BILLS, title: short, text: `Rent leaves it at −₱4,200.50. No income comes in before ${end}. ${LARGEST}` },
    { what: 'a transfer in is not income', opening: 20_000, items: [...BILLS, planned(day(12), 'From savings', 9_000, { type: 'transfer' })], title: short, text: `Rent leaves it at −₱4,200.50. No income comes in before ${end}. ${LARGEST}` },
    { what: 'a bill and an item without a name', opening: 9_000, items: [planned(day(10), '', -15_000)], title: short, text: `An item leaves it at −₱6,000.00. No income comes in before ${end}. The largest bills up to then: An item ₱15,000.00.` },
    { what: 'a limited item without a name', opening: 1_000, items: [{ ...LIMITED, date: day(10), display_name: '' }], title: short, text: `An item leaves it at −₱500.00. No income comes in before ${end}. The largest bills up to then: An item ₱1,500.00.` },
    { what: 'no bills', opening: 9_000, items: [planned(day(10), 'To savings', -9_500, { type: 'transfer' })], title: short, text: `To savings leaves it at −₱500.00. No income comes in before ${end}.` },
  ])
})

test('short now', async ({ page }) => {
  await eachSays(page, [
    { what: 'with income coming', opening: -500, items: [planned(day(16), 'Internet', -400), planned(day(18), 'Salary', SALARY)], title: 'Short now', text: `The balance is −₱500.00. The lowest point is −₱900.00 on ${shortDate(day(16))}.` },
    { what: 'without income', opening: -500, items: [planned(day(16), 'Internet', -400)], title: 'Short now', text: `The balance is −₱500.00. The lowest point is −₱900.00 on ${shortDate(day(16))}.` },
    { what: 'and it only gets better', opening: -500, items: [planned(day(3), 'Salary', SALARY)], title: 'Short now', text: 'The balance is −₱500.00. The lowest point is −₱500.00, now.' },
    { what: 'with nothing scheduled', opening: -500, items: [], title: 'Short now', text: 'The balance is −₱500.00. The lowest point is −₱500.00, now.' },
  ])
})

test('no shortfall', async ({ page }) => {
  await eachSays(page, [
    { what: 'a low point later', opening: 9_000, items: [planned(day(16), 'Rent', -7_800), planned(day(18), 'Salary', SALARY)], title: 'On track', text: `The lowest point is ₱1,200.00 on ${shortDate(day(16))}.` },
    { what: 'the low point is now', opening: 9_000, items: [planned(day(3), 'Salary', SALARY)], title: 'On track', text: 'The lowest point is ₱9,000.00, now.' },
    { what: 'nothing scheduled', opening: 9_000, items: [], title: 'On track', text: 'Nothing is scheduled in this period, so the balance stays at ₱9,000.00.' },
  ])
})

/** `data` with dollars of its own beside the pesos. */
const withDollarItems = (data: HouseholdData, opening: number, list: readonly Planned[]): HouseholdData => ({ ...data, timeline: forecastOf(data.timeline, opening, list, 'USD') })
const inDollars = (date: string, name: string, amount: number): Planned => planned(date, name, amount, { currency: 'USD' })

test('other currencies and main account', async ({ page }) => {
  const other = (code: string): Locator => page.getByTestId(`forecast-short-${code}`)
  const currency = (code: string): Locator => page.getByTestId('currency-control').getByRole('button', { name: code, exact: true })
  const onTrack = withItems(9_000, [planned(day(16), 'Rent', -7_800)])
  // Pesos on track, dollars short: named while pesos are chosen.
  await openForecast(page, withDollarItems(onTrack, 100, [inDollars(day(20), 'Hosting', -220)]), 30)
  await expect(title(page)).toHaveText('On track')
  await expect(other('USD')).toHaveText(`USD runs short. Its lowest point is ${dollar(-120)} on ${shortDate(day(20))}.`)
  await expect(other('USD').locator('svg[data-icon="warning"]')).toHaveCount(1)
  // An amount is never split over two lines.
  for (const width of [320, 340, 360, 380, 400]) {
    await page.setViewportSize({ width, height: 900 })
    expect(await sentence(page).locator('span').filter({ hasText: /^−/ }).evaluateAll((all) => all.map((el) => el.getClientRects().length)), `at ${width} px`).toEqual([1])
  }
  // With dollars chosen the sentence is about them, and pesos have nothing to say.
  await currency('USD').click()
  await expect(title(page)).toHaveText(`Will run short on ${shortDate(day(20))}`)
  await expect(text(page)).toContainText(`Hosting leaves it at ${dollar(-120)}.`)
  await expect(sentence(page).locator('[data-testid^="forecast-short-"]')).toHaveCount(0)

  // The other way round, and already short.
  await openForecast(page, withDollarItems(withItems(-500, []), 100, []), 30)
  await expect(sentence(page).locator('[data-testid^="forecast-short-"]')).toHaveCount(0)
  await currency('USD').click()
  await expect(title(page)).toHaveText('On track')
  await expect(other('PHP')).toHaveText('PHP is short now. Its lowest point is −₱500.00, now.')

  // One main account is named, with "before overflow", short or not.
  for (const [data, says] of [[onTrack, 'On track'], [withItems(20_000, BILLS), `Will run short on ${shortDate(day(10))}`]] as const) {
    await mockHousehold(page, withMainAccount(data))
    await addRoutes(page, [timelineRoute((q) => (q.has('account_id') ? { ...data.timeline, account: { account_id: 11, account_name: 'BPI Payroll', currency: 'PHP' } } : data.timeline))])
    await page.goto('/forecast?days=30')
    await drawn(page)
    await expect(title(page)).toHaveText(says)
    await expect(page.getByTestId('forecast-sentence-account')).toHaveText('This is BPI Payroll alone, before overflow.')
    await page.getByTestId('timeline-scope').getByRole('button', { name: 'All cash accounts' }).click()
    await drawn(page)
    await expect(title(page)).toHaveText(says)
    await expect(page.getByTestId('forecast-sentence-account')).toHaveCount(0)
  }
})

/** What each of the four says: its name, its amount and, for the lowest point, when. */
const figuresOf = (page: Page): Promise<(string | undefined)[][]> =>
  page.locator('[data-testid="forecast-figures"] > div').evaluateAll((all) => all.map((f) => [...f.children].map((part) => part.textContent ?? undefined)))

test('four figures', async ({ page }) => {
  for (const [what, opening, list, when] of [
    ['rising', 5_000, [planned(day(5), 'Salary', 42_500.25), planned(day(20), 'Rent', -15_000)], 'now'],
    ['falling', 45_000, [planned(day(12), 'Rent', -30_000), planned(day(26), 'Card', -20_000.75)], shortDate(day(26))],
    ['flat', 9_000, [], 'now'],
  ] as const) {
    const data = withItems(opening, list)
    await openForecast(page, data, 30)
    const { row, days } = sent(data, 30)
    await expect
      .poll(() => figuresOf(page), { message: what })
      .toEqual([
        ['Lowest point', peso(row.lowest_balance), when],
        ['Now', peso(row.opening_balance)],
        [`On ${shortDate(days[29].date)}`, peso(row.closing_balance)],
        ['Change', peso(row.closing_balance - row.opening_balance)],
      ])
    const sizes = await page.locator('[data-testid="forecast-figures"] dd').evaluateAll((all) => all.map((dd) => parseFloat(getComputedStyle(dd).fontSize)))
    expect(Math.max(...sizes.slice(1)), `${what}: the lowest point is the largest`).toBeLessThan(sizes[0])
  }
  // Very large ones stay whole.
  for (const width of [360, 768, 1440]) {
    await page.setViewportSize({ width, height: 900 })
    await openForecast(page, withItems(98_765_432_101.25, [planned(day(9), 'House', -198_765_432_101.5)]), 30)
    expect(await page.locator('[data-testid="forecast-figures"] dd').evaluateAll((all) => all.filter((dd) => dd.scrollWidth > dd.clientWidth).map((dd) => dd.textContent)), `at ${width} px`).toEqual([])
  }
})

test.describe('detail line and table', () => {
  const scrolled = (page: Page): Promise<number> => page.evaluate(() => window.scrollY)
  const date = (page: Page): Locator => page.getByTestId('day-line-date')

  test('a key on a day marks all its items and shows the hidden ones', async ({ page }) => {
    await openForecast(page, DATA, 30)
    const { row } = sent(DATA, 30)
    await expect(rowsOf(page)).toHaveCount(8)
    await expect(marked(page)).toHaveCount(0)
    await inSight(page)
    await chart(page).evaluate((el: HTMLElement | SVGElement) => el.focus({ preventScroll: true }))
    const at = await scrolled(page)
    await page.keyboard.press('Home')
    for (let i = 0; i < 9; i += 1) await page.keyboard.press('ArrowRight')
    await expect(marked(page)).toHaveCount(2)
    await expect(marked(page).nth(0)).toContainText('Rent')
    await expect(marked(page).nth(1)).toContainText('Salary')
    await expect(rowsOf(page), 'none was hidden').toHaveCount(8)
    // Seven items, most of them further down.
    for (let i = 0; i < 12; i += 1) await page.keyboard.press('ArrowRight')
    await expect(marked(page)).toHaveCount(7)
    for (const { name } of CROWDED) await expect(marked(page).filter({ hasText: name })).toHaveCount(1)
    expect(await scrolled(page), 'the page stays').toBe(at)
    // They stay once shown.
    await page.keyboard.press('Escape')
    await expect(marked(page)).toHaveCount(0)
    await expect(rowsOf(page)).toHaveCount(row.events.length)
  })

  test('choosing an item moves nothing in the table', async ({ page }) => {
    await openForecast(page)
    const places = (): Promise<number[]> =>
      page.getByTestId('scheduled-items').evaluate((el) => [...el.querySelectorAll('th, td, [data-testid="timeline-date"]')].flatMap((c) => {
        const r = c.getBoundingClientRect()
        return [r.left, r.width, r.height]
      }))
    const before = await places()
    await page.getByTestId('timeline-date').nth(4).click()
    await expect(marked(page).first()).toBeVisible()
    expect(await places()).toEqual(before)
  })

  test('a mouse passing over marks only the items that show', async ({ page }) => {
    await openForecast(page, DATA, 30)
    await inSight(page)
    const at = await scrolled(page)
    await pointAt(page, 21, 30)
    await expect(date(page)).toHaveText(longDate(day(21)))
    const { row } = sent(DATA, 30)
    await expect(marked(page)).toHaveCount(row.events.slice(0, 8).filter((e) => e.date === day(21)).length)
    expect(await marked(page).count(), 'some show').toBeGreaterThan(0)
    await expect(rowsOf(page)).toHaveCount(8)
    expect(await scrolled(page)).toBe(at)
    await title(page).hover()
    await expect(marked(page)).toHaveCount(0)
  })

  test('a tap shows the hidden items of its day', async ({ page }) => {
    test.skip(test.info().project.name !== 'phone', 'a touch screen')
    await openForecast(page, DATA, 30)
    await chart(page).evaluate((el) => el.scrollIntoView({ block: 'center', behavior: 'instant' }))
    const at = await scrolled(page)
    await page.touchscreen.tap((await daysAcross(page, 30))(21), (await boxOf(chart(page))).y + 100)
    await expect(date(page)).toHaveText(longDate(day(21)))
    await expect(marked(page)).toHaveCount(7)
    expect(await scrolled(page)).toBe(at)
  })

  test('pressing an item chooses its day', async ({ page }) => {
    await openForecast(page, DATA, 30)
    const phone = test.info().project.name === 'phone'
    const rent = rowsOf(page).filter({ hasText: 'Rent' })
    const electric = rowsOf(page).filter({ hasText: 'Electric bill' })
    const chosen = async (n: number, count: number): Promise<void> => {
      await expect(date(page)).toHaveText(longDate(day(n)))
      await expect(marked(page)).toHaveCount(count)
      const ring = await boxOf(page.locator('.chart-chosen circle'))
      expect(Math.abs(ring.x + ring.width / 2 - (await daysAcross(page, 30))(n)), 'in the chart').toBeLessThan(1)
      await expect(spoken(page), 'read out').toContainText(longDate(day(n)))
    }
    await dateOf(rent).evaluate((el) => el.scrollIntoView({ block: 'center', behavior: 'instant' }))
    const at = await scrolled(page)
    if (phone) await dateOf(rent).tap()
    else await dateOf(rent).click()
    await chosen(9, 2)
    await expect(dateOf(rent)).toHaveAttribute('aria-pressed', 'true')
    await expect(dateOf(electric)).toHaveAttribute('aria-pressed', 'false')
    expect(await scrolled(page), 'the page stays').toBe(at)
    // Pressed again it stays, and anywhere on the item will do.
    if (phone) await dateOf(rent).tap()
    else await dateOf(rent).click()
    await chosen(9, 2)
    if (phone) await electric.getByTestId('timeline-amount').tap()
    else await electric.getByTestId('timeline-amount').click()
    await chosen(4, 1)
    // With the keyboard, and Escape clears from the table.
    await dateOf(rent).focus()
    await page.keyboard.press('Enter')
    await chosen(9, 2)
    await page.keyboard.press('Escape')
    await expect(date(page)).toHaveText(`Today, ${longDate(TODAY)}`)
    await expect(marked(page)).toHaveCount(0)
    await expect(dateOf(rent), 'focus stays').toBeFocused()
    await page.keyboard.press('Space')
    await chosen(9, 2)
    // From the chart too.
    await chart(page).press('Escape')
    await expect(marked(page)).toHaveCount(0)
  })

  test('an item stays chosen when the chart scrolls away under a still mouse', async ({ page }) => {
    test.skip(test.info().project.name !== 'desktop', 'a mouse')
    await openForecast(page, DATA, 30)
    await pointAt(page, 4, 30)
    await expect(date(page)).toHaveText(longDate(day(4)))
    const rent = dateOf(rowsOf(page).filter({ hasText: 'Rent' }))
    await rent.evaluate((el: HTMLElement) => el.focus({ preventScroll: true }))
    await page.keyboard.press('Enter')
    await expect(date(page)).toHaveText(longDate(day(9)))
    await page.evaluate(() => window.scrollTo({ top: document.documentElement.scrollHeight, behavior: 'instant' }))
    await page.mouse.move(2, 2)
    await expect(date(page)).toHaveText(longDate(day(9)))
    await expect(marked(page)).toHaveCount(2)
  })
})

/** 27 made-up items over 30 days, one with a long name, one foreign and one limited. */
const MANY = [...Array.from({ length: 22 }, (_, i) => planned(day(i), `Item ${i + 1}`, i % 5 === 0 ? 4_000.5 + i : -(700.25 + i), { accounts: [{ account_id: 11, account_name: 'BPI Payroll', amount: 1, currency: 'PHP' }] })), FX, LIMITED, planned(day(24), LONG_NAME, -1_234_567.89), planned(day(25), 'Bonus', 9_876_543.21), planned(day(26), 'Rent', -15_000)]

for (const width of [360, 1440]) {
  test(`all values in the table at ${width} px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 })
    const data = withItems(OPENING, MANY)
    await openForecast(page, data, 30)
    const { row } = sent(data, 30)
    expect(row.events).toHaveLength(27)
    await expect(page.getByRole('heading', { name: 'Scheduled items' })).toHaveText(/^Scheduled items\s*27$/)
    await expect(rowsOf(page)).toHaveCount(8)
    await expect(more(page)).toHaveText('Show 12 more')
    await more(page).click()
    await expect(rowsOf(page)).toHaveCount(20)
    await expect(more(page), 'what is left').toHaveText('Show 7 more')
    await more(page).focus()
    await page.keyboard.press('Enter')
    await expect(rowsOf(page)).toHaveCount(27)
    await expect(more(page)).toHaveCount(0)
    await expect(dateOf(rowsOf(page).nth(20)), 'focus goes on to the first of them').toBeFocused()

    const read = await rowsOf(page).evaluateAll((all) =>
      all.map((r) => {
        const part = (id: string) => r.querySelector(`[data-testid="timeline-${id}"]`)!
        const boxes = [...r.querySelectorAll('td')].map((td) => {
          const range = document.createRange()
          range.selectNodeContents(td)
          const { left, right, top, bottom } = range.getBoundingClientRect()
          return { left, right, top, bottom }
        })
        return { texts: ['date', 'name', 'account', 'amount', 'balance'].map((id) => part(id).textContent), boxes }
      }),
    )
    const signed = (amount: number): string => `${amount > 0 ? '+' : ''}${peso(amount)}`
    expect(read.map((r) => r.texts)).toEqual(
      row.events.map((e) => [
        longDate(e.date),
        e.view === 'limited' ? e.display_name : e.name,
        e.view === 'limited' || !e.accounts ? '—' : 'BPI Payroll',
        e.view !== 'limited' && e.estimated ? '−≈ PHP 640.00 (USD 11.99)' : signed(e.view === 'limited' ? e.cash_delta : e.amount),
        peso(e.running_balance),
      ]),
    )
    // All of it is on the screen, and nothing scrolls sideways.
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0)
    expect(await page.getByRole('table').evaluate((t) => { for (let el: Element | null = t; el; el = el.parentElement) if (el.scrollWidth > el.clientWidth && getComputedStyle(el).overflowX !== 'visible') return el.className; return null }), 'no scroll box').toBeNull()
    for (const { boxes, texts } of read) for (const box of boxes) expect(box.left >= 0 && box.right <= width, `${texts[1]} is on the screen`).toBe(true)
    if (width === 360) {
      // Two lines: the name and the amount, then the date, the account and the balance after it.
      for (const { boxes: [when, name, account, amount, balance], texts } of read) {
        expect(Math.abs(name.top - amount.top), `${texts[1]}: one line`).toBeLessThan(4)
        for (const second of [when, account, balance]) expect(second.top, `${texts[1]}: under it`).toBeGreaterThanOrEqual(Math.max(name.bottom, amount.bottom) - 1)
        const middle = (b: { top: number; bottom: number }): number => (b.top + b.bottom) / 2
        expect(Math.abs(middle(when) - middle(balance)), `${texts[1]}: the second line`).toBeLessThan(4)
      }
    }
    if (test.info().project.name === 'phone') for (const box of await written(rowsOf(page).getByRole('button'))) expect(box.height, `"${box.text}" can be tapped`).toBeGreaterThanOrEqual(44)
    await expect(page.getByRole('columnheader')).toHaveText(['Date', 'Item', 'Account', 'Amount', 'Running balance'])
  })
}

/** The payroll account and the wallet with their banks, whose logos show. */
const withBanks = (data: HouseholdData): HouseholdData => ({ ...data, accounts: data.accounts.map((a) => (a.id === 11 ? { ...a, bank: 'bpi' } : a.id === 13 ? { ...a, bank: 'gcash' } : a)) })
const shortOf = (name: string, account_id: number, account_name: string, short_amount: number, overflow_used = 0): AccountShortfall => ({ date: day(12), name, account_id, account_name, short_amount, overflow_used })

test('funding shortfalls', async ({ page }) => {
  const base = withDollarItems(withItems(OPENING, [planned(day(12), 'Rent', -4_000)]), 100, [inDollars(day(12), 'Hosting', -20)])
  const pesos = [shortOf('Rent', 11, 'BPI Payroll', 4_200.5), shortOf('Water bill', 13, 'GCash', 300, 150.25), shortOf('Condo dues', 11, 'BPI Payroll', 1_000), shortOf('Phone plan', 999, 'Someone else’s', 80)]
  const dollars = [shortOf('Hosting', 11, 'BPI Payroll', 12.5)]
  const data: HouseholdData = { ...withBanks(base), timeline: { ...base.timeline, by_currency: base.timeline.by_currency.map((r) => ({ ...r, account_shortfalls: r.currency === 'USD' ? dollars : pesos })) } }
  const list = page.getByTestId('funding-shortfall')
  const when = longDate(day(12))
  const all = [
    [`Rent`, `${when} · from BPI Payroll`, 'short ₱4,200.50'],
    [`Water bill`, `${when} · from GCash · ₱150.25 pulled from overflow`, 'short ₱300.00'],
    [`Condo dues`, `${when} · from BPI Payroll`, 'short ₱1,000.00'],
    [`Phone plan`, `${when} · from Someone else’s`, 'short ₱80.00'],
    [`Hosting`, `${when} · from BPI Payroll`, 'short $12.50'],
  ]
  const read = (): Promise<(string | null)[][]> => list.evaluateAll((rows) => rows.map((r) => ['name', 'from', 'amount'].map((id) => r.querySelector(`[data-testid="funding-${id}"]`)!.textContent)))
  await openForecast(page, data)
  await expect(page.getByRole('heading', { name: "Bills their account can't cover on the day" })).toBeVisible()
  await expect.poll(read, { message: 'every one, in every currency' }).toEqual(all)
  await expect.poll(() => list.evaluateAll((rows) => rows.map((r) => r.querySelector('[data-bank]')?.getAttribute('data-bank') ?? null))).toEqual(['bpi', 'gcash', 'bpi', null, 'bpi'])

  // The accounts can't be read: all of it but the logos.
  await addRoutes(page, [errorRoute('GET', '/accounts/', 500, 'boom')])
  await page.reload()
  await drawn(page)
  await page.waitForLoadState('networkidle')
  await expect.poll(read).toEqual(all)
  await expect(list.locator('[data-bank]')).toHaveCount(0)
  await expect(title(page)).toHaveText('On track')
  await expect(rowsOf(page)).toHaveCount(1)

  // None: no list.
  await openForecast(page)
  await expect(page.getByTestId('funding-shortfalls')).toHaveCount(0)
})

test.describe('empty, error and tiny', () => {
  const place = (page: Page): Promise<Record<string, number[]>> =>
    page.evaluate(() =>
      Object.fromEntries(
        ['forecast-period', 'forecast-sentence', 'forecast-panel', 'forecast-figures', 'day-line', 'chart-space', 'chart-key', 'scheduled-items'].map((id) => {
          const el = document.querySelector(`[data-testid="${id}"]`)
          if (!el) throw new Error(`no ${id}`)
          const { x, y, width, height } = el.getBoundingClientRect()
          // The list ends where its items do, so only its start is known.
          return [id, id === 'scheduled-items' ? [x, y + window.scrollY, width] : [x, y + window.scrollY, width, height]]
        }),
      ),
    )

  for (const width of [360, 390, 768, 1440]) {
    test(`nothing changes place when loading ends, at ${width} px`, async ({ page }) => {
      await page.setViewportSize({ width, height: 900 })
      const onTrack = withItems(45_000, [planned(day(12), 'Rent', -15_000), planned(day(26), 'Salary', 20_000)])
      const short = withItems(20_000, [...BILLS, planned(day(13), 'Salary', SALARY)])
      let release = (): void => undefined
      let gate = Promise.resolve()
      await mockHousehold(page, onTrack)
      await page.route(/\/api\/v1\/forecast\/timeline/, async (route) => {
        await gate
        await route.fallback()
      })
      for (const [what, data] of [
        ['on track', onTrack],
        ['runs short', short],
        ['nothing scheduled', withItems(9_000, [])],
        ['two currencies', withDollarItems(onTrack, 500, [inDollars(day(20), 'Hosting', -20)])],
        ['a main account', withMainAccount({ ...short, timeline: { ...short.timeline, account: { account_id: 11, account_name: 'BPI Payroll', currency: 'PHP' } } })],
      ] as const) {
        gate = new Promise<void>((resolve) => (release = resolve))
        await mockHousehold(page, data)
        await page.goto('/forecast')
        await expect(page.getByTestId('forecast-outline'), what).toBeVisible({ timeout: READY_MS })
        await expect(page.getByTestId('forecast-outline')).toHaveAttribute('aria-busy', 'true')
        await page.waitForFunction(() => document.fonts.status === 'loaded')
        // The chart's file comes on its own, and stands in the same space.
        const before = await place(page)
        release()
        await drawn(page)
        await expect(page.getByTestId('forecast-outline')).toHaveCount(0)
        expect(await place(page), what).toEqual(before)
      }
    })
  }

  for (const width of [320, 360, 390, 640, 768, 1024, 1440]) {
    test(`nothing changes place when the tags arrive, at ${width} px`, async ({ page }) => {
      await page.setViewportSize({ width, height: 900 })
      let release = (): void => undefined
      let gate = Promise.resolve()
      await mockHousehold(page, DATA)
      await page.route(/\/api\/v1\/tags\//, async (route) => {
        await gate
        await route.fallback()
      })
      const longest = { ...household.tags[0], name: 'Our long trip to the northern islands' }
      const pinned = withMainAccount({ ...DATA, timeline: { ...DATA.timeline, account: { account_id: 11, account_name: 'BPI Payroll', currency: 'PHP' } } })
      for (const [what, data] of [['no main account', DATA], ['a main account', pinned]] as const) {
        gate = new Promise<void>((resolve) => (release = resolve))
        await mockHousehold(page, { ...data, tags: [...data.tags, longest] })
        await page.goto('/forecast')
        await drawn(page)
        await page.waitForFunction(() => document.fonts.status === 'loaded')
        const options = page.getByTestId('tag-filter').locator('option')
        await expect(options, what).toHaveCount(1)
        const before = await place(page)
        release()
        await expect(options.filter({ hasText: longest.name })).toHaveCount(1)
        expect(await place(page), what).toEqual(before)
        expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), 'nothing runs past the side').toBeLessThanOrEqual(0)
      }
    })
  }

  test('failed, with and without kept figures', async ({ page }) => {
    await mockHousehold(page, DATA)
    await addRoutes(page, [errorRoute('GET', '/forecast/timeline', 500, 'boom')])
    await page.goto('/forecast')
    const failed = page.getByTestId('load-failed')
    await expect(failed.getByRole('alert')).toHaveText("Couldn't load the forecast", { timeout: READY_MS })
    await expect(sentence(page)).toHaveCount(0)
    await addRoutes(page, [timelineRoute(DATA.timeline)])
    await failed.getByRole('button', { name: 'Try again' }).click()
    await drawn(page)
    await expect(failed).toHaveCount(0)
    await expect(rowsOf(page)).toHaveCount(8)

    // Away and back, and the refresh fails: the kept figures and today's notice.
    const go = (name: string) => page.locator('nav').getByRole('link', { name, exact: true }).filter({ visible: true }).first().click()
    await go('Accounts')
    await expect(page.getByRole('heading', { level: 1, name: 'Accounts' })).toBeVisible()
    await addRoutes(page, [errorRoute('GET', '/forecast/timeline', 500, 'boom')])
    await go('Forecast')
    await expect(page.getByTestId('refresh-notice')).toContainText("Couldn't refresh. These are the last figures.", { timeout: READY_MS })
    await drawn(page)
    await expect(title(page)).toBeVisible()
    await expect(rowsOf(page)).toHaveCount(8)
  })

  const bare = (data: HouseholdData, by_currency: CashflowTimeline['by_currency']): HouseholdData => ({ ...data, timeline: { ...data.timeline, by_currency } })
  const none = withItems(0, [])
  const empty: CashflowTimeline['by_currency'] = [{ ...none.timeline.by_currency[0], by_account: [] }]
  const emptyState = (page: Page): Locator => page.getByTestId('empty-state')

  test('no account counts', async ({ page }) => {
    for (const [what, data] of [['no row', bare(none, [])], ['a row with no account', bare(none, empty)]] as const) {
      await mockHousehold(page, data)
      await page.goto('/forecast')
      await expect(emptyState(page), what).toBeVisible({ timeout: READY_MS })
      await expect(emptyState(page).locator('p')).toHaveText('Not enough to forecast yet')
      for (const gone of [sentence(page), chart(page), page.getByTestId('forecast-figures'), page.getByTestId('scheduled-items')]) await expect(gone, what).toHaveCount(0)
      await expect(period(page, 30), 'the pickers stay').toBeVisible()
    }
    // The button opens the recurring form in Plans, once.
    await emptyState(page).getByRole('button', { name: 'Add your pay or a bill' }).click()
    await expect(page).toHaveURL(/\/allocations$/)
    const form = page.getByRole('dialog')
    await expect(form.getByRole('heading', { name: 'Add recurring entry' })).toBeVisible({ timeout: READY_MS })
    await page.keyboard.press('Escape')
    await expect(form).toHaveCount(0)
    await page.reload()
    await expect(page.getByRole('heading', { level: 1, name: 'Plans' })).toBeVisible({ timeout: READY_MS })
    await page.waitForLoadState('networkidle')
    await expect(form, 'not again').toHaveCount(0)
    await page.goBack()
    await expect(page).toHaveURL(/\/forecast$/)
    await page.goForward()
    await expect(page.getByRole('heading', { level: 1, name: 'Plans' })).toBeVisible({ timeout: READY_MS })
    await page.waitForLoadState('networkidle')
    await expect(form).toHaveCount(0)
  })

  test('the recurring form opens after its accounts could not be read', async ({ page }) => {
    await mockHousehold(page, bare(none, empty))
    let failing = false
    await page.route(/\/api\/v1\/accounts\/\?/, (route) => (failing ? route.fulfill({ status: 500, json: { detail: 'boom' } }) : route.fallback()))
    await page.goto('/forecast')
    const add = emptyState(page).getByRole('button', { name: 'Add your pay or a bill' })
    await expect(add).toBeVisible({ timeout: READY_MS })
    failing = true
    await add.click()
    const form = page.getByRole('dialog')
    const failed = page.getByTestId('recurring-accounts-failed')
    const again = failed.getByRole('button')
    await expect(failed.getByRole('alert')).toHaveText("Couldn't load your accounts", { timeout: READY_MS })
    await expect(form).toHaveCount(0)
    // It fails once more, and the form is still asked for.
    const second = page.waitForResponse((r) => /\/api\/v1\/accounts\/\?/.test(r.url()) && r.status() === 500)
    await again.click()
    await second
    await expect(again).toHaveText('Try again')
    await expect(form).toHaveCount(0)
    failing = false
    await again.click()
    await expect(form.getByRole('heading', { name: 'Add recurring entry' })).toBeVisible()
    await expect(failed).toHaveCount(0)
    await page.keyboard.press('Escape')
    await expect(form).toHaveCount(0)
    const settled = async (): Promise<void> => {
      await expect(page.getByRole('heading', { level: 1, name: 'Plans' })).toBeVisible({ timeout: READY_MS })
      await page.waitForLoadState('networkidle')
      await expect(form, 'not again').toHaveCount(0)
    }
    await page.reload()
    await settled()
    await page.goBack()
    await expect(page).toHaveURL(/\/forecast$/)
    await page.goForward()
    await settled()
    // Plans opened by itself says nothing about accounts it could not read, as before.
    failing = true
    await page.reload()
    await settled()
    await expect(failed).toHaveCount(0)
  })

  for (const [what, act] of [
    ['a form opened by hand', async (page: Page) => {
      await page.getByTestId('page-header').getByRole('button', { name: 'Add recurring entry' }).click()
      await expect(page.getByRole('dialog').getByRole('heading', { name: 'Add recurring entry' })).toBeVisible()
      await page.keyboard.press('Escape')
    }],
    ['Add in the bar', async (page: Page) => {
      await addButton(page).click()
      await expect(page.getByRole('dialog')).toBeVisible()
      await page.keyboard.press('Escape')
    }],
    ['a change of section', async (page: Page) => {
      await page.getByRole('button', { name: 'Budgets', exact: true }).click()
      await expect(page.getByText('Budget envelopes', { exact: true })).toBeVisible()
    }],
  ] as const) {
    test(`the recurring form asked for gives way to ${what}`, async ({ page }) => {
      await mockHousehold(page, bare(none, empty))
      let holding = false
      let release = (): void => undefined
      const gate = new Promise<void>((resolve) => (release = resolve))
      await page.route(/\/api\/v1\/accounts\/\?/, async (route) => {
        if (holding) await gate
        await route.fallback()
      })
      await page.goto('/forecast')
      const add = emptyState(page).getByRole('button', { name: 'Add your pay or a bill' })
      await expect(add).toBeVisible({ timeout: READY_MS })
      holding = true
      const asked = (): Promise<unknown> => page.evaluate(() => (window.history.state as { addRecurring?: true }).addRecurring)
      const accounts = page.waitForResponse((r) => /\/api\/v1\/accounts\/\?/.test(r.url()) && r.url().includes('limit=100') && !r.url().includes('limit=1000'))
      await add.click()
      await expect(page.getByRole('heading', { level: 1, name: 'Plans' })).toBeVisible({ timeout: READY_MS })
      expect(await asked(), 'the form waits for the accounts').toBe(true)
      await expect(page.getByRole('dialog')).toHaveCount(0)
      await act(page)
      await expect(page.getByRole('dialog')).toHaveCount(0)
      await expect.poll(asked, 'the request is gone').toBeUndefined()
      release()
      await (await accounts).finished()
      await page.waitForLoadState('networkidle')
      await expect(page.getByRole('dialog'), 'it stays closed').toHaveCount(0)
    })
  }

  test('no account counts, and none can be added to', async ({ page }) => {
    // Another currency that dips is still named.
    const dollars = withDollarItems(none, 100, [inDollars(day(20), 'Hosting', -220)]).timeline.by_currency[1]
    const data = { ...bare(viewerEmptyHousehold, [...empty, dollars]), timeline: { ...none.timeline, currencies: ['PHP', 'USD'] as CashflowTimeline['currencies'], by_currency: [...empty, dollars] } }
    await mockHousehold(page, data)
    await page.goto('/forecast')
    await expect(emptyState(page).locator('p')).toHaveText('Not enough to forecast yet', { timeout: READY_MS })
    await expect(emptyState(page).getByRole('button')).toHaveCount(0)
    await expect(page.getByTestId('forecast-short-USD')).toHaveText(`USD runs short. Its lowest point is ${dollar(-120)} on ${shortDate(day(20))}.`)
    // The accounts can't be read: the same, with no button.
    await mockHousehold(page, bare(none, empty))
    await addRoutes(page, [errorRoute('GET', '/accounts/', 500, 'boom')])
    await page.goto('/forecast')
    await expect(emptyState(page).locator('p')).toHaveText('Not enough to forecast yet', { timeout: READY_MS })
    await expect(emptyState(page).getByRole('button')).toHaveCount(0)
  })

  test('no account counts, while the accounts are read', async ({ page }) => {
    await mockHousehold(page, bare(none, empty))
    let release = (): void => undefined
    const gate = new Promise<void>((resolve) => (release = resolve))
    await page.route(/\/api\/v1\/accounts\//, async (route) => {
      await gate
      await route.fallback()
    })
    const forecast = page.waitForResponse(/\/api\/v1\/forecast\/timeline/)
    await page.goto('/forecast')
    await (await forecast).finished()
    // The sentence comes with its button, so neither shows yet. The pause gives a page that would not wait time to go wrong.
    await page.evaluate(() => new Promise((resolve) => setTimeout(() => requestAnimationFrame(() => requestAnimationFrame(resolve)), 300)))
    await expect(page.getByTestId('forecast-outline')).toBeVisible()
    await expect(emptyState(page)).toHaveCount(0)
    release()
    await expect(emptyState(page).getByRole('button', { name: 'Add your pay or a bill' })).toBeVisible()
  })

  test('nothing scheduled', async ({ page }) => {
    await openForecast(page, withItems(9_000, []))
    await expect(text(page)).toHaveText('Nothing is scheduled in this period, so the balance stays at ₱9,000.00.')
    await expect.poll(() => figuresOf(page)).toEqual([['Lowest point', '₱9,000.00', 'now'], ['Now', '₱9,000.00'], [`On ${shortDate(day(59))}`, '₱9,000.00'], ['Change', '₱0.00']])
    expect(new Set((await corners(page)).map(({ y }) => Math.round(y * 10))).size, 'a flat line').toBe(1)
    await expect(page.locator('[data-testid="chart-in"], [data-testid="chart-out"]')).toHaveCount(0)
    await expect(page.getByText('No income or payables scheduled in this window.')).toBeVisible()
    await expect(page.getByRole('table')).toHaveCount(0)
    await expect(more(page)).toHaveCount(0)
  })

  test('one or two days, or a single figure', async ({ page }) => {
    for (const [what, opening, list] of [
      ['one day', 9_000, [planned(day(3), 'Rent', -4_000)]],
      ['two days', 9_000, [planned(day(3), 'Rent', -4_000), planned(day(4), 'Salary', 4_000)]],
      ['a single figure', 0, []],
    ] as const) {
      await openForecast(page, withItems(opening, list), 30)
      const { steps } = await scaleOf(page, 'chart-balance')
      expect(new Set(steps).size, `${what}: the scale has steps`).toBeGreaterThanOrEqual(2)
      expect((await corners(page)).every(({ x, y }) => Number.isFinite(x) && Number.isFinite(y)), what).toBe(true)
      await expect(rowsOf(page), what).toHaveCount(list.length)
      await expect(more(page), what).toHaveCount(0)
    }
  })
})

test('one read of the accounts', async ({ page }) => {
  const asked: string[] = []
  page.on('request', (request) => {
    const url = new URL(request.url())
    if (url.pathname.startsWith('/api/v1/')) asked.push(`${url.pathname.replace('/api/v1', '')}${url.search}`)
  })
  const reads = (): string[] => asked.filter((a) => a.startsWith('/accounts/'))
  // Opened by its address: once, whatever is changed after that.
  const pinned = withBanks(withMainAccount(DATA))
  await mockHousehold(page, pinned)
  await addRoutes(page, [timelineRoute((q) => (q.has('account_id') ? { ...DATA.timeline, account: { account_id: 11, account_name: 'BPI Payroll', currency: 'PHP' } } : DATA.timeline))])
  await page.goto('/forecast')
  await drawn(page)
  await page.waitForLoadState('networkidle')
  expect(reads()).toEqual(['/accounts/?is_active=true&limit=1000'])
  await expect(page.getByTestId('timeline-scope').locator('[data-bank="bpi"]'), 'the main account has its logo').toHaveCount(1)
  await expect(page.getByTestId('timeline-scope').getByRole('button').first()).toHaveAccessibleName('Main: BPI Payroll')
  await period(page, 30).click()
  await drawn(page)
  await page.getByTestId('timeline-scope').getByRole('button', { name: 'All cash accounts' }).click()
  await drawn(page)
  await page.waitForLoadState('networkidle')
  expect(reads()).toHaveLength(1)
})

test('the link to pin a main account can be tapped', async ({ page }) => {
  test.skip(test.info().project.name !== 'phone', 'a touch screen')
  await openForecast(page)
  const box = await boxOf(page.getByRole('link', { name: 'Pin a main account in Settings' }))
  expect(box.height).toBeGreaterThanOrEqual(44)
  expect(box.width).toBeGreaterThanOrEqual(44)
})
