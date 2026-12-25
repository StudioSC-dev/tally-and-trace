// STU-992: usual spending on Forecast: the dashed line and its range, the sentence, the figures, and the switch with its
// words. The API is faked in the browser and every figure is made up here, in the shapes of
// backend/app/schemas/forecast.py and estimate_settings.py.
import { expect, test } from '@playwright/test'
import type { Locator, Page, Route } from '@playwright/test'
import type { CashflowTimeline, CurrencyCode, CurrencyEstimate, EstimateMode, EstimateSettings, SpendingEstimate } from '@tally-trace/shared'
import { household, mockHousehold } from './support/fixtures/household'
import type { HouseholdData } from './support/fixtures/household'
import { balanceWith, dayAfter, estimateOf, forecastOf, planned, spends, timelineRoute, withHorizon } from './support/forecast'
import type { Planned } from './support/forecast'
import { balancePlot, boxOf, chart, corners, dayLine, daysAcross, drawing, drawn, longDate, overlaps, period, peso, pointAt, READY_MS, scaleOf, shortDate, spoken } from './support/forecastChart'
import { addRoutes, apiRoute, errorRoute } from './support/mockApi'
import type { ApiMock } from './support/mockApi'
import { moved, recordMotion } from './support/pageRules'
import { labelOf } from './support/switch'

const TODAY = household.timeline.window_start
/** The made-up day `n`: 0 is today. */
const day = (n: number): string => dayAfter(TODAY, n)
const on = (n: number): string => shortDate(day(n))
/** An estimated amount, as the page writes it. */
const whole = (n: number, sign = '₱'): string => `${n < 0 ? '−' : ''}${sign}${Math.max(Math.round(Math.abs(n)), n < 0 ? 1 : 0).toLocaleString('en-US')}`

type Estimate = (timeline: CashflowTimeline, query: URLSearchParams) => SpendingEstimate

const withItems = (opening: number, items: readonly Planned[], data: HouseholdData = household): HouseholdData => ({ ...data, timeline: forecastOf(data.timeline, opening, items) })
/** `data` with dollars of its own beside the pesos. */
const withDollars = (data: HouseholdData, opening: number, items: readonly Planned[]): HouseholdData => ({ ...data, timeline: forecastOf(data.timeline, opening, items, 'USD') })
const RENT = planned(day(12), 'Rent', -15_000)
const SALARY = planned(day(16), 'Salary', 42_500)
/** On schedule it never goes below ₱5,000. */
const DATA = withItems(20_000, [RENT, SALARY])

const spread = (i: number): number => 250.25 * Math.sqrt(i + 1)
/** `perDay` is spent every day, in pesos. */
const daily = (perDay: number, more: Parameters<typeof spends>[1] = {}, extra: Parameters<typeof estimateOf>[2] = {}): Estimate => (timeline) =>
  estimateOf([spends('PHP', more)], [balanceWith(timeline, 'PHP', (i) => perDay * (i + 1) + 0.37, spread)], extra)
/** It leaves ₱2,399.63 before the salary. */
const FINE = daily(200)
/** It leaves −₱1,500.37 before the salary: below zero from the day the rent is paid. */
const SHORT = daily(406.25)

const saved = (mode: EstimateMode): EstimateSettings => ({ mode, adjust: 0, categories_left_out: [], entries: [] })
const settingsRoute = apiRoute<EstimateSettings>('PATCH', '/forecast/estimate-settings', saved('default'))

/** Answers with `data` and `estimate`, and opens Forecast. */
async function open(page: Page, data: HouseholdData, estimate?: Estimate, path = '/forecast?days=30'): Promise<ApiMock> {
  await mockHousehold(page, data)
  const mock = await addRoutes(page, [timelineRoute(data.timeline, estimate), settingsRoute])
  await page.goto(path)
  await expect(page.getByRole('heading', { level: 1, name: 'Forecast' })).toBeVisible({ timeout: READY_MS })
  return mock
}
async function openChart(...args: Parameters<typeof open>): Promise<ApiMock> {
  const mock = await open(...args)
  await drawn(args[0])
  return mock
}
/** What `open` is answered with. */
function answer(data: HouseholdData, estimate: Estimate, count = 30): { row: CashflowTimeline['by_currency'][number]; estimate: SpendingEstimate } {
  const timeline = withHorizon(data.timeline, `${count}d`)
  return { row: timeline.by_currency[0], estimate: estimate(timeline, new URLSearchParams()) }
}

const control = (page: Page): Locator => page.getByRole('switch', { name: 'Count usual spending' })
const press = (page: Page): Promise<void> => labelOf(control(page)).click()
const words = (page: Page): Locator => page.getByTestId('usual-words').locator('p')
const NOT_INCLUDED = "Everyday spending isn't included."
const sentence = (page: Page): Locator => page.getByTestId('forecast-sentence')
const title = (page: Page): Locator => page.getByTestId('forecast-sentence-title')
const text = (page: Page): Locator => page.getByTestId('forecast-sentence-text')
const lowLabel = (page: Page): Locator => page.getByTestId('chart-low-label')
const lowest = (page: Page): Locator => page.getByTestId('forecast-lowest')
const other = (page: Page, code: string): Locator => page.getByTestId(`forecast-short-${code}`)
const currency = (page: Page, code: string): Locator => page.getByTestId('currency-control').getByRole('button', { name: code, exact: true })

/** With usual spending there is the dashed line, the band and their names. Without it there is none of them. */
async function counted(page: Page, yes: boolean, why = ''): Promise<void> {
  await expect(page.locator('.chart-usual path'), `${why}: the dashed line`).toHaveCount(yes ? 1 : 0)
  await expect(page.locator('.chart-range path'), `${why}: the band`).toHaveCount(yes ? 1 : 0)
  await expect(page.getByTestId('chart-key').getByRole('listitem'), `${why}: the key`).toHaveText(yes ? ['Scheduled', 'With usual spending', 'Likely range', 'In', 'Out'] : ['Balance', 'In', 'Out'])
}

const range = (e: SpendingEstimate, sign = '₱', code: CurrencyCode = 'PHP'): string => {
  const days = e.balances.find((b) => b.currency === code)!.days
  const last = days[days.length - 1]
  return `between ${whole(last.low, sign)} and ${whole(last.high, sign)}`
}
const inTen = (e: SpendingEstimate): string => `On ${on(29)}, about 8 in 10 times the balance lands ${range(e)}`
const roughly = (e: SpendingEstimate): string => `On ${on(29)}, very roughly ${range(e)}`

test.describe('estimate on by default', () => {
  test('with three full months or more', async ({ page }) => {
    for (const [what, more, adjust, month] of [
      ['nine months', {}, 0, 'About ₱12,100 a month, from 9 months of history'],
      ['three months', { months_used: 3 }, 0, 'About ₱12,100 a month, from 3 months of history'],
      ['a saved adjustment down', {}, -10, 'About ₱10,890 a month, 10% less than usual, from 9 months of history'],
      ['a saved adjustment up', {}, 15, 'About ₱13,915 a month, 15% more than usual, from 9 months of history'],
    ] as const) {
      const estimate = daily(200, more, { adjust })
      await openChart(page, DATA, estimate)
      await expect(control(page), what).toBeChecked()
      await expect(words(page), what).toHaveText([month, inTen(answer(DATA, estimate).estimate)])
      await counted(page, true, what)
    }
  })

  test('not when it was switched off', async ({ page }) => {
    await openChart(page, DATA, daily(200, { counts_by_default: false }))
    await expect(control(page)).not.toBeChecked()
    await expect(words(page)).toHaveText([NOT_INCLUDED])
    await counted(page, false)
    // Pressing its words turns it, as pressing the track does.
    await page.getByText('Count usual spending', { exact: true }).click()
    await expect(control(page)).toBeChecked()
    await counted(page, true)
  })

  test('no switch without days, without a row, or with too little to forecast', async ({ page }) => {
    const unpaid: Estimate = () => estimateOf([spends('PHP')], [])
    const missing: Estimate = () => estimateOf([], [])
    // Dollars are spent and paid from pesos, which have nothing to say of their own.
    const paidByPesos =
      (pesos: CurrencyEstimate): Estimate =>
      (timeline) =>
        estimateOf([pesos, spends('USD')], [balanceWith(timeline, 'PHP', (i) => 100 * i, spread)])
    for (const [what, estimate, said] of [
      ['figures without days', unpaid, []],
      ['no row', missing, []],
      ['no history, and dollars paid from pesos', paidByPesos({ currency: 'PHP', status: 'not_enough_history', starts_on: day(20), counts_by_default: false }), [`Usual spending can be counted from ${on(20)}, after one full month of entries.`]],
    ] as const) {
      await openChart(page, DATA, estimate)
      await expect(words(page), what).toHaveText([...said, NOT_INCLUDED])
      await expect(control(page), what).toHaveCount(0)
      await counted(page, false, what)
      await expect(text(page), what).toHaveText(`The lowest point is ₱5,000.00 on ${on(12)}.`)
    }
    // A rough guess that doesn't count shows no days either, whatever else is paid from its balance.
    await openChart(page, DATA, paidByPesos(spends('PHP', { status: 'rough_guess' })))
    await expect(control(page)).not.toBeChecked()
    await counted(page, false, 'a rough guess, and dollars paid from pesos')

    // "Not enough to forecast yet" wins over figures and days.
    const bare = withItems(0, [])
    await open(page, { ...bare, timeline: { ...bare.timeline, by_currency: bare.timeline.by_currency.map((r) => ({ ...r, by_account: [] })) } }, FINE)
    await expect(page.getByText('Not enough to forecast yet')).toBeVisible()
    await expect(page.getByTestId('usual-not-included')).toHaveText(NOT_INCLUDED)
    await expect(control(page)).toHaveCount(0)
    await expect(page.getByText(/usual spending/i)).toHaveCount(0)
  })
})

test('rough guess', async ({ page }) => {
  for (const [count, label] of [[1, 'Rough guess: only 1 month of history'], [2, 'Rough guess: only 2 months of history']] as const) {
    const estimate = daily(200, { status: 'rough_guess', months_used: count, one_off_share: 0 })
    await openChart(page, DATA, estimate)
    await expect(control(page)).not.toBeChecked()
    await expect(words(page)).toHaveText([label, NOT_INCLUDED])
    await counted(page, false, label)
    await press(page)
    await expect(control(page)).toBeChecked()
    await expect(words(page)).toHaveText([label, 'About ₱11,200 a month', roughly(answer(DATA, estimate).estimate)])
    await counted(page, true, label)
  }
})

test('no history yet', async ({ page }) => {
  for (const [starts_on, said] of [
    [day(20), 'Usual spending can be counted from Apr 1, after one full month of entries.'],
    [null, 'Usual spending can be counted after one full month of entries.'],
    ['2027-01-01', 'Usual spending can be counted from Jan 1, 2027, after one full month of entries.'],
  ] as const) {
    await openChart(page, DATA, () => estimateOf([{ currency: 'PHP', status: 'not_enough_history', starts_on, counts_by_default: false }], []))
    await expect(control(page)).toHaveCount(0)
    await expect(words(page)).toHaveText([said, NOT_INCLUDED])
    await counted(page, false, said)
  }
})

test('tag filter', async ({ page }) => {
  await openChart(page, DATA, (timeline, q) => (q.has('tag') ? estimateOf([{ currency: 'PHP', status: 'not_available', reason: 'tag', counts_by_default: false }], []) : FINE(timeline, q)))
  await expect(control(page)).toBeChecked()
  await page.getByTestId('tag-filter').selectOption({ index: 1 })
  await expect(words(page)).toHaveText(["Usual spending isn't available while a tag is chosen.", NOT_INCLUDED])
  await expect(control(page)).toHaveCount(0)
  await counted(page, false)
  await page.getByTestId('tag-filter').selectOption({ index: 0 })
  await expect(control(page)).toBeChecked()
  await counted(page, true)
})

/** The heights at which a path is level over `x`. */
const levels = (points: readonly { x: number; y: number }[], x: number): number[] =>
  points.flatMap((p, i) => (i > 0 && Math.abs(points[i - 1].y - p.y) < 0.01 && Math.min(points[i - 1].x, p.x) < x && Math.max(points[i - 1].x, p.x) > x ? [p.y] : []))

test('plans solid, estimate dashed', async ({ page }) => {
  for (const [count, estimate] of [[30, SHORT], [90, FINE]] as const) {
    await openChart(page, DATA, estimate, `/forecast?days=${count}`)
    const { row, estimate: sent } = answer(DATA, estimate, count)
    const [solid, dashed, band] = [await corners(page), await corners(page, '.chart-usual path'), await corners(page, '.chart-range path')]
    const { toY } = await scaleOf(page, 'chart-balance')
    const at = await daysAcross(page, count)
    expect(sent.balances[0].days).toHaveLength(count)
    for (const [n, { date, estimated, low, high }] of sent.balances[0].days.entries()) {
      const near = (what: string, found: number[], amounts: number[]): void => {
        expect(found, `${date}: ${what}`).toHaveLength(amounts.length)
        const [by, wanted] = [found.sort((a, b) => a - b), amounts.map(toY).sort((a, b) => a - b)]
        by.forEach((y, i) => expect(Math.abs(y - wanted[i]), `${date}: ${what}`).toBeLessThan(1.5))
      }
      near('the solid line holds the balance', levels(solid, at(n)), [row.daily_balances![n].balance])
      near('the dashed line holds the estimate', levels(dashed, at(n)), [estimated])
      near('the band goes from low to high', levels(band, at(n)), [low, high])
    }
  }
  // Solid, dashed and shaded are told apart without their colours.
  const dashes = (mark: string): Promise<string> => page.locator(mark).first().evaluate((path) => getComputedStyle(path).strokeDasharray)
  expect(await dashes('.chart-line path')).toBe('none')
  expect(await dashes('.chart-usual path')).not.toBe('none')
  const drawnAs = (mark: string): Promise<{ fill: string; stroke: string }> => page.locator(mark).first().evaluate((path) => ({ fill: getComputedStyle(path).fill, stroke: getComputedStyle(path).stroke }))
  expect((await drawnAs('.chart-range path')).stroke).toBe('none')
  expect((await drawnAs('.chart-range path')).fill).not.toBe('none')
  expect((await drawnAs('.chart-usual path')).fill).toBe('none')
  await counted(page, true)

  // The bars are of scheduled items, on or off.
  const bars = (): Promise<string> => page.getByTestId('chart-bars').innerHTML()
  const before = await bars()
  await press(page)
  await counted(page, false)
  expect(await bars()).toBe(before)
})

test.describe('low with usual spending', () => {
  const LATE_BILLS = [planned(day(9), 'Rent', -15_000), planned(day(9), 'Salary', 42_500)]
  const CASES: { name: string; data: HouseholdData; estimate: Estimate; low: number; at: number | null; when: string }[] = [
    { name: 'the lowest day', data: DATA, estimate: FINE, low: 1_799.63, at: 15, when: `on ${on(15)}` },
    { name: 'below zero', data: DATA, estimate: SHORT, low: -1_500.37, at: 15, when: `on ${on(15)}` },
    // The dashed line comes down to its low from the left, where the solid one is far above.
    { name: 'the dashed line beside it', data: withItems(80_000, [planned(day(10), 'Salary', 60_000)]), estimate: (t) => estimateOf([spends('PHP')], [balanceWith(t, 'PHP', (i) => 6_000 * Math.min(i + 1, 10) + 0.37, spread)]), low: 19_999.63, at: 9, when: `on ${on(9)}` },
    { name: 'the last day', data: withItems(20_000, [RENT]), estimate: daily(100), low: 1_999.63, at: 29, when: `on ${on(29)}` },
    // A bill comes before the pay of its day, so the schedule dips under every day's end.
    { name: 'a dip within a day', data: withItems(16_000, LATE_BILLS), estimate: daily(20), low: 1_000, at: 9, when: `on ${on(9)}` },
    { name: 'a balance that only rises', data: withItems(9_000, [planned(day(0), 'Refund', 4_000), planned(day(5), 'Salary', 42_500)]), estimate: daily(100), low: 9_000, at: null, when: 'now' },
    { name: 'today', data: withItems(9_000, [planned(day(1), 'Salary', 42_500)]), estimate: daily(100), low: 8_899.63, at: 0, when: 'today' },
    // Nothing is spent on the first day, so the lowest estimate is the balance there is now.
    { name: 'as low on schedule', data: withItems(9_000, [planned(day(1), 'Salary', 42_500)]), estimate: (t) => estimateOf([spends('PHP')], [balanceWith(t, 'PHP', (i) => 100 * i, spread)]), low: 9_000, at: null, when: 'now' },
  ]
  for (const width of [360, 1440]) {
    test(`says one amount everywhere, at ${width} px`, async ({ page }) => {
      await page.setViewportSize({ width, height: 900 })
      for (const { name, data, estimate, low, at, when } of CASES) {
        await openChart(page, data, estimate)
        await expect(lowest(page), name).toHaveText(whole(low))
        await expect(lowLabel(page), name).toHaveText(`Low about ${whole(low)}, ${at === null ? 'now' : on(at)}`)
        await expect(low < 0 ? title(page) : text(page), name).toContainText(`about ${whole(low)}${when === 'now' ? ',' : ''} ${when}`)

        const label = await boxOf(lowLabel(page))
        const dot = await boxOf(page.locator('.chart-low circle'))
        const points = await corners(page)
        const middle = { x: dot.x + dot.width / 2, y: dot.y + dot.height / 2 }
        expect(Math.abs(middle.x - (at === null ? points[0].x : (await daysAcross(page, 30))(at))), `${name}: the day of the dot`).toBeLessThan(1)
        expect(Math.abs(middle.y - (await scaleOf(page, 'chart-balance')).toY(low)), `${name}: the amount of the dot`).toBeLessThan(1.5)
        // Points along both lines and the thin line, a pixel or less apart.
        const along = await page.locator('.chart-line path, .chart-usual path, .chart-dip line').evaluateAll((marks) =>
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
        expect(along.length).toBeGreaterThan(400)
        expect(along.filter((p) => p.x >= label.x && p.x <= label.x + label.width && p.y >= label.y && p.y <= label.y + label.height), `${name}: points of a line in the label`).toEqual([])
        expect(overlaps(label, dot), `${name}: the dot`).toBe(false)
        const edge = await boxOf(balancePlot(page))
        expect(label.x >= edge.x && label.y >= edge.y && label.x + label.width <= edge.x + edge.width && label.y + label.height <= edge.y + edge.height, `${name}: inside the edge`).toBe(true)
      }
    })
  }
})

/** The status colours, as this page draws them. */
const colours = (page: Page): Promise<Record<'ok' | 'warn' | 'danger' | 'ink', string>> =>
  page.evaluate(() => {
    const probe = document.createElement('i')
    document.body.append(probe)
    const read = (name: string): string => {
      probe.className = `text-${name}`
      return getComputedStyle(probe).color
    }
    const all = { ok: read('ok'), warn: read('warn'), danger: read('danger'), ink: read('ink') }
    probe.remove()
    return all
  })

test('will and could', async ({ page }) => {
  // On schedule the rent leaves −₱3,000 on day 12, and the salary comes on day 16.
  const short = withItems(12_000, [RENT, SALARY])
  const red = `Rent leaves it at −₱3,000.00. The next income is 4 days later. The largest bills up to then: Rent ₱15,000.00.`
  const cases: { what: string; data: HouseholdData; estimate: Estimate; look: 'danger' | 'warn' | 'ok'; title: string; text: string }[] = [
    { what: 'short now', data: withItems(-500, [SALARY]), estimate: SHORT, look: 'danger', title: 'Short now', text: 'The balance is −₱500.00. The lowest point is −₱500.00, now.' },
    {
      what: 'short now, lifted today, and below zero again with usual spending',
      data: withItems(-500, [planned(day(0), 'Refund', 3_000)]),
      estimate: daily(200),
      look: 'danger',
      title: 'Short now',
      text: 'The balance is −₱500.00. The lowest point is −₱500.00, now.',
    },
    { what: 'on schedule, and earlier with usual spending', data: short, estimate: daily(1_500), look: 'danger', title: `Will run short on ${on(12)}`, text: `${red} With your usual spending, it could be as early as ${on(7)}.` },
    { what: 'on schedule, and today with usual spending', data: short, estimate: daily(12_500), look: 'danger', title: `Will run short on ${on(12)}`, text: `${red} With your usual spending, it could be as early as today.` },
    { what: 'on schedule, and the same day with usual spending', data: short, estimate: daily(200), look: 'danger', title: `Will run short on ${on(12)}`, text: red },
    {
      // The rent goes out before the pay of its day, so no day ends below zero until the estimate does, later.
      what: 'on schedule, and later with usual spending',
      data: withItems(12_000, [RENT, { ...SALARY, date: RENT.date }, planned(day(20), 'Tuition', -36_000)]),
      estimate: daily(200),
      look: 'danger',
      title: `Will run short on ${on(12)}`,
      text: 'Rent leaves it at −₱3,000.00. Income arrives later that day. The largest bills up to then: Rent ₱15,000.00.',
    },
    { what: 'only with usual spending', data: DATA, estimate: SHORT, look: 'warn', title: `Could run short: about −₱1,500 on ${on(15)}`, text: `Scheduled items alone stay above zero. With your usual spending on top, it first dips below zero on ${on(12)}.` },
    { what: 'only with usual spending, today', data: withItems(300, [planned(day(1), 'Salary', 42_500)]), estimate: daily(400), look: 'warn', title: 'Could run short: about −₱100 today', text: 'Scheduled items alone stay above zero. With your usual spending on top, it first dips below zero today.' },
    { what: 'nothing scheduled', data: withItems(9_000, []), estimate: daily(150), look: 'ok', title: 'On track', text: `Nothing is scheduled in this period. With your usual spending, the lowest point is about ₱4,500 on ${on(29)}.` },
    { what: 'on track', data: DATA, estimate: FINE, look: 'ok', title: 'On track', text: `With your usual spending, the lowest point is about ₱1,800 on ${on(15)}.` },
    { what: 'on track from now', data: withItems(9_000, [planned(day(0), 'Salary', 42_500)]), estimate: daily(50), look: 'ok', title: 'On track', text: 'With your usual spending, the lowest point is about ₱9,000, now.' },
  ]
  const icons = { danger: 'warning', warn: 'caution', ok: 'check' }
  for (const c of cases) {
    await openChart(page, c.data, c.estimate)
    await expect(control(page), c.what).toBeChecked()
    await expect(title(page), c.what).toHaveText(c.title)
    await expect(text(page), c.what).toHaveText(c.text)
    await expect(sentence(page).locator('svg'), c.what).toHaveCount(1)
    await expect(sentence(page).locator(`svg[data-icon="${icons[c.look]}"]`), c.what).toHaveCount(1)
    await expect(title(page), c.what).toHaveCSS('color', (await colours(page))[c.look])
  }

  // The range below zero is said and drawn, and is no warning.
  const wide: Estimate = (t) => estimateOf([spends('PHP')], [balanceWith(t, 'PHP', (i) => 200 * (i + 1), () => 6_000)])
  await openChart(page, DATA, wide)
  const { low_below_zero_on, estimate_only_shortfall } = answer(DATA, wide).estimate.balances[0]
  expect([low_below_zero_on !== null, estimate_only_shortfall]).toEqual([true, false])
  await expect(title(page)).toHaveText('On track')
  await expect(sentence(page)).not.toContainText(/short/i)
  await expect(lowest(page)).toHaveCSS('color', (await colours(page)).ink)

  // "Could" is the server's word: with its field unset the page doesn't say it, whatever the line does.
  await openChart(page, DATA, (t, q) => {
    const sent = SHORT(t, q)
    return { ...sent, balances: sent.balances.map((b) => ({ ...b, estimate_only_shortfall: false })) }
  })
  await expect(title(page)).toHaveText('On track')
})

test('other currencies could', async ({ page }) => {
  const inDollars = planned(day(20), 'Hosting', -60, { currency: 'USD' })
  const both = withDollars(DATA, 100, [inDollars])
  /** Dollars go below zero with ₱2 spent a day: it is −$20.50 at the end. */
  const pair =
    (dollars: Parameters<typeof spends>[1] = {}, perDay = 2): Estimate =>
    (t, q) => {
      const pesos = FINE(t, q)
      return estimateOf([...pesos.by_currency, spends('USD', dollars)], [...pesos.balances, balanceWith(t, 'USD', (i) => perDay * (i + 1) + 0.5, () => 5)])
    }
  await openChart(page, both, pair())
  await expect(title(page)).toHaveText('On track')
  // Its lowest point is at the end, days after it first goes below zero.
  await expect(other(page, 'USD')).toHaveText(`US dollars could run short: about −$21 on ${on(29)}.`)
  await expect(other(page, 'USD')).toHaveCSS('color', (await colours(page)).warn)
  await expect(other(page, 'USD').locator('svg[data-icon="caution"]')).toHaveCount(1)
  expect(answer(both, pair()).estimate.balances[1].estimated_below_zero_on).toBe(day(20))

  // Chosen, it is the one the page is about.
  await currency(page, 'USD').click()
  await expect(title(page)).toHaveText(`Could run short: about −$21 on ${on(29)}`)
  await expect(sentence(page).locator('[data-testid^="forecast-short-"]')).toHaveCount(0)

  // Not while it doesn't count for dollars, nor when they stay above zero.
  for (const [what, estimate] of [['a rough guess', pair({ status: 'rough_guess' })], ['switched off', pair({ counts_by_default: false })], ['above zero', pair({}, 0.5)]] as const) {
    await openChart(page, both, estimate)
    await expect(title(page), what).toHaveText('On track')
    await expect(other(page, 'USD'), what).toHaveCount(0)
  }

  // Nor with no account and nothing scheduled: that balance starts from nothing.
  const none = withDollars(DATA, 0, [])
  const empty = { ...none, timeline: { ...none.timeline, by_currency: none.timeline.by_currency.map((r) => (r.currency === 'USD' ? { ...r, by_account: [] } : r)) } }
  await openChart(page, empty, pair())
  expect(answer(empty, pair()).estimate.balances[1].estimate_only_shortfall).toBe(true)
  await expect(other(page, 'USD')).toHaveCount(0)
  // With an account in it, it is named.
  await openChart(page, none, pair())
  await expect(other(page, 'USD')).toHaveText(`US dollars could run short: about −$61 on ${on(29)}.`)

  // One that dips on schedule is named as before, with its own scheduled amount.
  await openChart(page, withDollars(DATA, 10, [inDollars]), pair())
  await expect(other(page, 'USD')).toHaveText(`USD runs short. Its lowest point is −$50.00 on ${on(20)}.`)
  await expect(other(page, 'USD')).toHaveCSS('color', (await colours(page)).danger)
})

/** What each of the four says: its name, its amount and, for the lowest point, when. */
const figuresOf = (page: Page): Promise<(string | null)[][]> => page.locator('[data-testid="forecast-figures"] > div').evaluateAll((all) => all.map((f) => [...f.children].map((part) => part.textContent)))

test('figures with usual spending', async ({ page }) => {
  await openChart(page, DATA, SHORT)
  const last = 47_500 - 406.25 * 30 - 0.37
  const { ink, warn, danger, ok } = await colours(page)
  await expect.poll(() => figuresOf(page)).toEqual([['Lowest, about', '−₱1,500', on(15)], ['Now', '₱20,000.00'], [`On ${on(29)}, about`, whole(last)], ['Change, about', whole(last - 20_000)]])
  await expect(lowest(page)).toHaveCSS('color', warn)
  await expect(page.locator('.chart-low circle')).toHaveCSS('fill', warn)
  const sizes = await page.locator('[data-testid="forecast-figures"] dd').evaluateAll((all) => all.map((dd) => parseFloat(getComputedStyle(dd).fontSize)))
  expect(Math.max(...sizes.slice(1)), 'the lowest point leads').toBeLessThan(sizes[0])

  // Off, they are the scheduled ones, to the centavo.
  await press(page)
  await expect.poll(() => figuresOf(page)).toEqual([['Lowest point', '₱5,000.00', on(12)], ['Now', '₱20,000.00'], [`On ${on(29)}`, '₱47,500.00'], ['Change', '₱27,500.00']])
  await expect(lowest(page)).toHaveCSS('color', ink)

  // Red is for the schedule, which keeps its centavos in the sentence.
  await openChart(page, withItems(12_000.25, [RENT, SALARY]), FINE)
  await expect(lowest(page)).toHaveText('−₱6,200')
  await expect(lowest(page)).toHaveCSS('color', danger)
  await expect(page.locator('.chart-low circle')).toHaveCSS('fill', danger)
  await expect(text(page)).toContainText('Rent leaves it at −₱2,999.75.')
  await openChart(page, withItems(-500.25, [SALARY]), FINE)
  await expect(text(page)).toHaveText('The balance is −₱500.25. The lowest point is −₱500.25, now.')
  await expect(page.getByTestId('forecast-figure').first()).toHaveText('−₱500.25')

  // An amount below zero never reads as nothing.
  await openChart(page, withItems(6_000, []), (t) => estimateOf([spends('PHP')], [balanceWith(t, 'PHP', (i) => 200 * (i + 1) + 0.4)]))
  await expect.poll(() => figuresOf(page)).toEqual([['Lowest, about', '−₱1', on(29)], ['Now', '₱6,000.00'], [`On ${on(29)}, about`, '−₱1'], ['Change, about', '−₱6,000']])
  await expect(title(page)).toHaveText(`Could run short: about −₱1 on ${on(29)}`)
  await expect(page.getByTestId('forecast-figure').nth(1)).toHaveCSS('color', warn)
  await openChart(page, withItems(9_000, [planned(day(3), 'Salary', 42_500)]), FINE)
  await expect(page.getByTestId('forecast-figure').nth(2)).toHaveCSS('color', ok)
})

test('estimate in words', async ({ page }) => {
  // The month is the two parts together, each before rounding, and the range is that of the last day.
  const estimate = daily(200, { everyday_level: 3_333.33, one_off_share: 666.4, months_used: 5 }, { adjust: 5 })
  await openChart(page, DATA, estimate)
  await expect(words(page)).toHaveText(['About ₱4,200 a month, 5% more than usual, from 5 months of history', inTen(answer(DATA, estimate).estimate)])

  // A rough guess in any currency, counting or not, and the range is not said by how often.
  const both = withDollars(DATA, 500, [])
  const guess: Estimate = (t, q) => estimateOf([...FINE(t, q).by_currency, spends('USD', { status: 'rough_guess' })], FINE(t, q).balances)
  await openChart(page, both, guess)
  await expect(words(page)).toHaveText(['About ₱12,100 a month, from 9 months of history', roughly(answer(both, guess).estimate)])
  await expect(page.getByText('8 in 10')).toHaveCount(0)
  const counting: Estimate = (t, q) => estimateOf([...FINE(t, q).by_currency, spends('USD', { status: 'rough_guess', counts_by_default: true })], FINE(t, q).balances)
  await openChart(page, both, counting)
  await expect(page.getByTestId('usual-words')).toContainText('very roughly between')
})

test('switch off says so', async ({ page }) => {
  // Everything that can be said is there while it is on.
  const estimate = daily(406.25, { purchases: { total: 12_100, cash: 8_000, cards_in_period: 0, still_owed_on_cards: 3_200, absorbed: 0, unconverted: 40 } }, { rates: [{ base: 'USD', quote: 'PHP', rate: 57.1, as_of: '2026-03-12', source: 'currency-api', stale: false }] })
  await openChart(page, DATA, estimate)
  await expect(page.getByTestId('usual-words')).toContainText('about')
  await expect(page.getByTestId('fx-attribution')).toBeVisible()
  await press(page)
  await expect(control(page)).not.toBeChecked()
  await expect(words(page)).toHaveText([NOT_INCLUDED])
  await counted(page, false)
  await expect(page.locator('main').getByText(/about/i)).toHaveCount(0)
  await expect(drawing(page)).not.toContainText(/about/i)
  await expect(page.getByTestId('fx-attribution')).toHaveCount(0)
  await expect(page.getByTestId('scheduled-items-counts')).toHaveCount(0)
  await expect(title(page)).toHaveText('On track')
  await expect(text(page)).toHaveText(`The lowest point is ₱5,000.00 on ${on(12)}.`)
  await expect(lowLabel(page)).toHaveText(`Low ₱5,000.00, ${on(12)}`)
})

/** Holds every request to `path` with `method` until it is let go, and counts them. */
async function hold(page: Page, method: string, path: string): Promise<{ sent: () => string[]; bodies: () => unknown[]; release: () => Promise<void> }> {
  let holding = true
  const held: Route[] = []
  const sent: string[] = []
  const bodies: unknown[] = []
  await page.route((url) => url.pathname === `/api/v1${path}`, async (route) => {
    const request = route.request()
    if (request.method() !== method) return route.fallback()
    sent.push(new URL(request.url()).search)
    if (request.postData()) bodies.push(request.postDataJSON())
    if (!holding) return route.fallback()
    held.push(route)
  })
  return {
    sent: () => sent,
    bodies: () => bodies,
    release: async () => {
      holding = false
      await Promise.all(held.splice(0).map((route) => route.fallback()))
    },
  }
}
const SETTINGS = '/forecast/estimate-settings'

test.describe('switch answers at once', () => {
  test('and is saved behind', async ({ page }) => {
    await openChart(page, DATA, SHORT)
    const save = await hold(page, 'PATCH', SETTINGS)
    const timelines = await hold(page, 'GET', '/forecast/timeline')
    await press(page)
    // All of it has changed while the save is on its way.
    await expect(control(page)).not.toBeChecked()
    await counted(page, false)
    await expect(title(page)).toHaveText('On track')
    await expect(lowest(page)).toHaveText('₱5,000.00')
    await expect(words(page)).toHaveText([NOT_INCLUDED])
    // More presses do nothing meanwhile, by mouse or key.
    await press(page)
    await control(page).focus()
    await page.keyboard.press('Space')
    await expect(control(page)).not.toBeChecked()
    expect(save.bodies()).toEqual([{ mode: 'off' }])
    expect(timelines.sent(), 'no timeline before the save is answered').toEqual([])

    const answered = page.waitForResponse((r) => r.url().includes(SETTINGS))
    await save.release()
    await answered
    // It can be turned again, now by a key.
    await expect(async () => {
      if (await control(page).isChecked()) return
      await control(page).focus()
      await page.keyboard.press('Space')
      await expect(control(page)).toBeChecked({ timeout: 500 })
    }).toPass()
    await counted(page, true)
    await expect(title(page)).toHaveText(`Could run short: about −₱1,500 on ${on(15)}`)
    expect(save.bodies()).toEqual([{ mode: 'off' }, { mode: 'default' }])
    // The figures are the same either way, so they aren't read again.
    expect(timelines.sent(), 'nor after it').toEqual([])
  })

  test('and goes back when the save fails', async ({ page }) => {
    await openChart(page, DATA, SHORT)
    await addRoutes(page, [errorRoute('PATCH', SETTINGS, 500, 'boom')])
    const save = await hold(page, 'PATCH', SETTINGS)
    await press(page)
    await expect(control(page)).not.toBeChecked()
    await expect(page.getByTestId('toast')).toHaveCount(0)
    await save.release()
    await expect(page.getByTestId('toast')).toContainText("Couldn't save your choice. Try again.")
    await expect(control(page)).toBeChecked()
    await counted(page, true)
    // The next press is a new one.
    await addRoutes(page, [settingsRoute])
    await press(page)
    await expect(control(page)).not.toBeChecked()
    await expect.poll(() => save.bodies()).toEqual([{ mode: 'off' }, { mode: 'off' }])
  })
})

test.describe('switch is remembered', () => {
  /** A server that keeps the choice: what counts by default follows it. */
  async function remembering(page: Page, dollars: Parameters<typeof spends>[1], pesos: Parameters<typeof spends>[1] = {}, mode: EstimateMode = 'default'): Promise<{ bodies: unknown[]; mode: () => EstimateMode }> {
    let kept = mode
    const bodies: unknown[] = []
    const counts = (status: 'ok' | 'rough_guess' = 'ok'): boolean => kept === 'on' || (kept === 'default' && status === 'ok')
    const both = withDollars(DATA, 5_000, [])
    await mockHousehold(page, both)
    await addRoutes(page, [
      timelineRoute(both.timeline, (t) =>
        estimateOf(
          [spends('PHP', { ...pesos, counts_by_default: counts(pesos.status) }), spends('USD', { ...dollars, counts_by_default: counts(dollars?.status) })],
          [balanceWith(t, 'PHP', (i) => 200 * (i + 1), spread), balanceWith(t, 'USD', (i) => 10 * (i + 1), () => 5)],
        ),
      ),
      settingsRoute,
    ])
    await page.route((url) => url.pathname === `/api/v1${SETTINGS}`, async (route) => {
      const body = route.request().postDataJSON() as { mode: EstimateMode }
      bodies.push(body)
      kept = body.mode
      await route.fulfill({ json: saved(kept) })
    })
    return { bodies, mode: () => kept }
  }
  const go = async (page: Page, path = '/forecast?days=30'): Promise<void> => {
    await page.goto(path)
    await drawn(page)
  }
  const isOn = async (page: Page, yes: boolean, why: string): Promise<void> => {
    await expect(control(page), why).toBeChecked({ checked: yes })
    await counted(page, yes, why)
  }

  test('each press saves its choice, and other currencies follow it', async ({ page }) => {
    const rough = { status: 'rough_guess' } as const
    for (const { what, start, dollars, steps } of [
      {
        what: 'pesos by three months, dollars a rough guess',
        start: 'default',
        dollars: rough,
        // Dollars don't come on with pesos.
        steps: [['PHP', false, 'off', 'USD', false], ['PHP', true, 'default', 'USD', false], ['USD', true, 'on', 'PHP', true], ['USD', false, 'default', 'PHP', true]],
      },
      { what: 'both by three months', start: 'default', dollars: {}, steps: [['PHP', false, 'off', 'USD', false], ['USD', true, 'default', 'PHP', true]] },
      { what: 'a rough guess that was turned on', start: 'on', dollars: rough, steps: [['PHP', false, 'off', 'USD', false], ['PHP', true, 'default', 'USD', false]] },
    ] as const) {
      const { bodies } = await remembering(page, dollars, {}, start)
      await go(page)
      for (const [code, yes, mode, another, follows] of steps) {
        await currency(page, code).click()
        await isOn(page, !yes, `${what}: ${code} before`)
        const answered = page.waitForResponse((r) => r.url().includes(SETTINGS))
        await press(page)
        await answered
        await isOn(page, yes, `${what}: ${code} after`)
        expect(bodies.at(-1), `${what}: ${code}`).toEqual({ mode })
        await currency(page, another).click()
        await isOn(page, follows, `${what}: ${another} with ${code}`)
      }
      expect(bodies).toHaveLength(steps.length)
    }
  })

  test('on figures kept from before it, while newer ones are held back', async ({ page }) => {
    const server = await remembering(page, {})
    await go(page)
    // 60 and 30 days are both read before the press.
    await period(page, 60).click()
    await isOn(page, true, '60 days before')
    await page.waitForLoadState('networkidle')
    await period(page, 30).click()
    await isOn(page, true, '30 days before')
    await page.waitForLoadState('networkidle')
    const answered = page.waitForResponse((r) => r.url().includes(SETTINGS))
    await press(page)
    await answered
    expect(server.mode()).toBe('off')

    // Another period's new answer arrives, and knows the choice.
    await period(page, 90).click()
    await isOn(page, false, '90 days, asked for after')
    await page.waitForLoadState('networkidle')

    const timelines = await hold(page, 'GET', '/forecast/timeline')
    await period(page, 60).click()
    await isOn(page, false, '60 days from before, with the new ones held back')
    await currency(page, 'USD').click()
    await isOn(page, false, 'another currency')
    await currency(page, 'PHP').click()
    // Another page and back: these figures are the same kept ones.
    await page.locator('nav').getByRole('link', { name: 'Home', exact: true }).filter({ visible: true }).first().click()
    await expect(page.getByRole('heading', { level: 1, name: 'Forecast' })).toHaveCount(0)
    await page.goBack()
    await drawn(page)
    await isOn(page, false, 'back on the page')
    expect(timelines.sent().filter((q) => q.includes('horizon')).length, 'new ones were asked for').toBeGreaterThan(0)
    await timelines.release()
    await page.waitForLoadState('networkidle')
    await isOn(page, false, 'with the new ones')

    await page.reload()
    await drawn(page)
    await isOn(page, false, 'after a reload')
  })

  test('an answer from before the save that arrives after it shows the choice', async ({ page }) => {
    await remembering(page, {})
    await go(page)
    await isOn(page, true, 'before')
    // The answer for 60 days is made before the press and arrives after the save.
    let let60 = (): void => undefined
    const gate = new Promise<void>((resolve) => (let60 = resolve))
    const both = withDollars(DATA, 5_000, [])
    const old = { ...withHorizon(both.timeline, '60d') }
    const estimate = estimateOf([spends('PHP')], [balanceWith(old, 'PHP', (i) => 200 * (i + 1), spread)])
    let asked = 0
    await page.route((url) => url.pathname === '/api/v1/forecast/timeline' && url.searchParams.get('horizon') === '60d', async (route) => {
      asked += 1
      if (asked > 1) return route.fallback()
      await gate
      await route.fulfill({ json: { ...old, estimate } })
    })
    await period(page, 60).click()
    await expect.poll(() => asked).toBe(1)
    await period(page, 30).click()
    await isOn(page, true, '30 days')
    const answered = page.waitForResponse((r) => r.url().includes(SETTINGS))
    await press(page)
    await answered
    await isOn(page, false, 'pressed')
    const late = page.waitForResponse((r) => r.url().includes('horizon=60d'))
    let60()
    await late
    const timelines = await hold(page, 'GET', '/forecast/timeline')
    await period(page, 60).click()
    await isOn(page, false, 'the late answer')
    await timelines.release()
  })

  test('an answer asked for after the save has its own word', async ({ page }) => {
    const server = await remembering(page, {})
    await go(page)
    const answered = page.waitForResponse((r) => r.url().includes(SETTINGS))
    await press(page)
    await answered
    await isOn(page, false, 'pressed')
    // Turned on again on another device.
    await page.evaluate((path) => fetch(path, { method: 'PATCH', body: JSON.stringify({ mode: 'default' }) }), `/api/v1${SETTINGS}`)
    expect(server.mode()).toBe('default')
    await period(page, 60).click()
    await isOn(page, true, 'asked for after')
  })
})

test('owed at the end', async ({ page }) => {
  const parts = { total: 12_100, cash: 8_900, cards_in_period: 0, still_owed_on_cards: 3_200.4, absorbed: 0, unconverted: 0 }
  await openChart(page, DATA, daily(200, { purchases: parts }))
  await expect(words(page).nth(2)).toHaveText(`About ₱3,200 of it is still owed on cards after ${on(29)}.`)
  // Something small is still something.
  await openChart(page, DATA, daily(200, { purchases: { ...parts, still_owed_on_cards: 0.4 } }))
  await expect(words(page).nth(2)).toHaveText(`About ₱1 of it is still owed on cards after ${on(29)}.`)
  await openChart(page, DATA, daily(200, { purchases: { ...parts, still_owed_on_cards: 0 } }))
  await expect(words(page)).toHaveCount(2)
  await expect(page.getByText(/owed/)).toHaveCount(0)
})

test('no rate yet', async ({ page }) => {
  const none = spends('PHP').purchases
  const data = withDollars(DATA, 500, [])
  const with$ =
    (pesos: number, dollars: number, extra?: Parameters<typeof estimateOf>[2]): Estimate =>
    (t) =>
      estimateOf([spends('PHP', { purchases: { ...none, unconverted: pesos } }), spends('USD', { purchases: { ...none, unconverted: dollars } })], [balanceWith(t, 'PHP', (i) => 200 * i, spread)], extra)
  await openChart(page, data, with$(0, 40.2))
  await expect(words(page).nth(2)).toHaveText("About $40 isn't counted, because there is no exchange rate yet.")
  await expect(words(page)).toHaveCount(3)
  await openChart(page, data, with$(1_250, 40.2))
  await expect(words(page).nth(2)).toHaveText("About ₱1,250 isn't counted, because there is no exchange rate yet.")
  await expect(words(page).nth(3)).toHaveText("About $40 isn't counted, because there is no exchange rate yet.")
  await openChart(page, data, with$(0, 0))
  await expect(page.getByText(/exchange rate/)).toHaveCount(0)
  await expect(page.getByTestId('fx-attribution')).toHaveCount(0)

  // The estimate's rates join the line about rates, and one both used is named once. Its own count isn't added.
  const rate = { base: 'USD', quote: 'PHP', rate: 57.1, as_of: '2026-03-12', source: 'currency-api', stale: false } as const
  await openChart(page, data, with$(0, 0, { rates: [rate] }))
  await expect(page.getByTestId('fx-attribution')).toHaveText('Rates: currency-api · as of 2026-03-12')
  const used = { ...data, timeline: { ...data.timeline, fx: { rates: [rate], unconverted_count: 0 } } }
  await openChart(page, used, (t, q) => ({ ...with$(0, 0, { rates: [rate, { ...rate, base: 'EUR', source: 'another-source' }] })(t, q), fx: { rates: [rate, { ...rate, base: 'EUR', source: 'another-source' }], unconverted_count: 3 } }))
  await expect(page.getByTestId('fx-attribution')).toHaveText('Rates: currency-api, another-source · as of 2026-03-12')
  await expect(page.getByTestId('unconverted-banner')).toHaveCount(0)
  // Off, only the schedule's are named.
  await press(page)
  await expect(page.getByTestId('fx-attribution')).toHaveText('Rates: currency-api · as of 2026-03-12')
})

test.describe('detail line with usual spending', () => {
  const BUSY = withItems(20_000, [RENT, SALARY, ...['Electric bill', 'Water bill', 'Internet', 'Condo dues', 'Phone plan'].map((name, i) => planned(day(21), name, -(1_000 + i * 100))), planned(day(24), 'Tuition', -49_000), planned(day(24), 'Bonus', 60_000), planned(day(24), 'Refund', 500), planned(day(24), 'Gift', 1_000)])
  for (const width of [360, 1440]) {
    test(`both balances at one height, at ${width} px`, async ({ page }) => {
      await page.setViewportSize({ width, height: 900 })
      await openChart(page, BUSY, FINE)
      const { row, estimate } = answer(BUSY, FINE)
      const height = (await boxOf(dayLine(page))).height
      const says = page.getByTestId('day-line-usual')
      await expect(says, 'no day is chosen').toHaveCount(0)
      await expect(page.getByTestId('day-line-balance-word')).toHaveText('Balance')
      // A busy one, a quiet one, and one that dips on the way.
      for (const [n, items] of [[21, 3], [3, 0], [24, 3]] as const) {
        await pointAt(page, n, 30)
        await expect(page.getByTestId('day-line-date')).toHaveText(longDate(day(n)))
        await expect(page.getByTestId('day-line-balance-word')).toHaveText('Scheduled')
        await expect(page.getByTestId('day-line-balance')).toHaveText(peso(row.daily_balances![n].balance))
        await expect(says).toHaveText(`With usual spending about ${whole(estimate.balances[0].days[n].estimated)}`)
        await expect(page.getByTestId('day-line-item')).toHaveCount(items)
        await expect(page.getByTestId('day-line-low')).toHaveCount(n === 24 ? 1 : 0)
        expect((await boxOf(dayLine(page))).height, `day ${n}`).toBe(height)
        // Nothing in it is cut off below, or runs past its side.
        const rows = page.getByTestId('day-line-rows')
        expect(await rows.evaluate((el) => [el.scrollHeight - el.clientHeight, el.scrollWidth - el.clientWidth].map((n) => Math.max(0, n))), `day ${n}: all of it fits`).toEqual([0, 0])
      }
    })
  }

  test('is read out, and the chart and the items say what they count', async ({ page }) => {
    await openChart(page, BUSY, FINE)
    const { row, estimate } = answer(BUSY, FINE)
    const span = `Balance and money in and out from ${longDate(day(0))} to ${longDate(day(29))}`
    await expect(chart(page)).toHaveAccessibleName(`${span}, with usual spending counted. The scheduled figures are in the Scheduled items table.`)
    await expect(page.getByTestId('scheduled-items-counts')).toHaveText('Balances here count scheduled items only.')
    await chart(page).focus()
    await page.keyboard.press('Home')
    await expect(spoken(page)).toHaveText(`${longDate(day(0))}. Scheduled ${peso(row.daily_balances![0].balance)}. With usual spending about ${whole(estimate.balances[0].days[0].estimated)}. Nothing scheduled this day.`)

    await press(page)
    await expect(chart(page)).toHaveAccessibleName(`${span}. The same figures are in the Scheduled items table.`)
    await expect(page.getByTestId('scheduled-items-counts')).toHaveCount(0)
    await chart(page).focus()
    await page.keyboard.press('ArrowRight')
    await expect(spoken(page)).toHaveText(`${longDate(day(1))}. Balance ${peso(row.daily_balances![1].balance)}. Nothing scheduled this day.`)
  })
})

test('no second wipe', async ({ page }) => {
  await recordMotion(page)
  await openChart(page, DATA, SHORT)
  // It arrives with one wipe, so the record sees the chart.
  await expect.poll(async () => (await moved(page)).filter(({ piece }) => piece === 'chart').length).toBeGreaterThan(0)
  await pointAt(page, 20, 30)
  await chart(page).focus()
  await page.keyboard.press('Home')
  await page.keyboard.press('ArrowRight')
  await expect(page.getByTestId('day-line-date')).toHaveText(longDate(day(1)))
  await moved(page)
  const picture = await drawing(page).elementHandle()
  /** Where the switch is on the page, however far that is scrolled. */
  const place = (): Promise<number> => labelOf(control(page)).evaluate((el) => el.getBoundingClientRect().y + window.scrollY)
  const at = await place()
  for (const yes of [false, true]) {
    const answered = page.waitForResponse((r) => r.url().includes(SETTINGS))
    // By a key, so that no mouse leaves or crosses the chart.
    await control(page).focus()
    await page.keyboard.press('Space')
    await answered
    await counted(page, yes)
    await expect(page.getByTestId('day-line-date'), 'the day stays').toHaveText(longDate(day(1)))
    await expect(page.locator('.chart-chosen circle')).toHaveCount(1)
    // The switch's own knob and track may move, and nothing else.
    const seen = (await moved(page)).filter(({ piece }) => piece !== 'knob' && piece !== 'track')
    expect(seen, 'nothing moves').toEqual([])
    expect(await picture!.evaluate((el) => el.isConnected), 'the same drawing').toBe(true)
    expect(await place(), 'the switch stays where it was pressed').toBe(at)
  }
})
