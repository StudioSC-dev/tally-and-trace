// STU-992: usual spending on Forecast: the dashed line and its range, the sentence, the figures, and the switch with its
// words. The API is faked in the browser and every figure is made up here, in the shapes of
// backend/app/schemas/forecast.py and estimate_settings.py.
import { expect, test } from '@playwright/test'
import type { Locator, Page, Route } from '@playwright/test'
import type { CashflowTimeline, CurrencyCode, CurrencyEstimate, EstimateMode, EstimateSettings, SpendingEstimate } from '@tally-trace/shared'
import { household, mockHousehold, withMainAccount } from './support/fixtures/household'
import type { HouseholdData } from './support/fixtures/household'
import { balanceWith, dayAfter, estimateOf, forecastOf, planned, spends, timelineRoute, withHorizon } from './support/forecast'
import type { Planned, PlannedLimited } from './support/forecast'
import { balancePlot, boxOf, chart, chooseCurrency, corners, dayLine, daysAcross, drawing, drawn, longDate, overlaps, period, peso, pointAt, READY_MS, scaleOf, shortDate, spoken, written } from './support/forecastChart'
import { addRoutes, apiRoute, errorRoute } from './support/mockApi'
import type { ApiMock } from './support/mockApi'
import { moved, recordMotion } from './support/pageRules'
import { labelOf } from './support/switch'
import { adjustButton, CATEGORIES, categorySwitch, CHOSEN, FULL, openUsualWindow, pressCategory, SETTINGS, settingsWith, slider, total, usualServer, usualWindow, saveButton } from './support/usualWindow'
import type { UsualServer } from './support/usualWindow'

const TODAY = household.timeline.window_start
/** The made-up day `n`: 0 is today. */
const day = (n: number): string => dayAfter(TODAY, n)
const on = (n: number): string => shortDate(day(n))
/** An estimated amount, as the page writes it. */
const whole = (n: number, sign = '₱'): string => `${n < 0 ? '−' : ''}${sign}${Math.max(Math.round(Math.abs(n)), n < 0 ? 1 : 0).toLocaleString('en-US')}`

type Estimate = (timeline: CashflowTimeline, query: URLSearchParams) => SpendingEstimate

const withItems = (opening: number, items: readonly (Planned | PlannedLimited)[], data: HouseholdData = household): HouseholdData => ({ ...data, timeline: forecastOf(data.timeline, opening, items) })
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
  await chooseCurrency(page, 'USD')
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
        await chooseCurrency(page, code)
        await isOn(page, !yes, `${what}: ${code} before`)
        const answered = page.waitForResponse((r) => r.url().includes(SETTINGS))
        await press(page)
        await answered
        await isOn(page, yes, `${what}: ${code} after`)
        expect(bodies.at(-1), `${what}: ${code}`).toEqual({ mode })
        await chooseCurrency(page, another)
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
    await chooseCurrency(page, 'USD')
    await isOn(page, false, 'another currency')
    await chooseCurrency(page, 'PHP')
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

// ─── Longer periods ─────────────────────────────────────────────────────────────────────────────

/** `data` as it would be on another day. */
const asOf = (today: string, opening: number, items: readonly (Planned | PlannedLimited)[], data: HouseholdData = household): HouseholdData =>
  withItems(opening, items, { ...data, timeline: { ...data.timeline, window_start: today } })
/** Opens Forecast on `now`, a moment in Manila, for the period `days` has in the address. */
async function openOn(page: Page, now: string, days: string, data: HouseholdData, estimate?: Estimate): Promise<void> {
  await mockHousehold(page, data)
  await addRoutes(page, [timelineRoute(data.timeline, estimate), settingsRoute])
  await page.clock.setFixedTime(new Date(now.includes('T') ? now : `${now}T10:00:00+08:00`))
  await page.goto(`/forecast?days=${days}`)
  await drawn(page)
}
const PERIODS: [short: string, name: string][] = [['30d', '30 days'], ['60d', '60 days'], ['90d', '90 days'], ['6 mo', '6 months'], ['End 2026', 'End of 2026']]
const strip = (page: Page): Locator => page.getByRole('group', { name: 'Days ahead' })
const barsTitle = (page: Page): Locator => page.getByTestId('chart-bars-title')
const readDate = (page: Page): Locator => page.getByTestId('day-line-date')
const rowsIn = (within: Locator | Page): Locator => within.getByTestId('timeline-row')
const chosenRows = (page: Page): Locator => page.locator('[data-testid="timeline-row"][data-chosen]')
const months = (page: Page): Locator => page.getByTestId('items-month')
const monthButton = (page: Page, name: string): Locator => months(page).getByRole('button', { name: new RegExp(`^\\W*${name}`) })
/** The names of the months that are open. */
const openMonths = (page: Page): Promise<string[]> => months(page).evaluateAll((all) => all.filter((m) => m.querySelector('[aria-expanded="true"]')).map((m) => m.querySelector('[data-testid="items-month-name"]')!.textContent!))
const monthName = (iso: string): string => new Intl.DateTimeFormat('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(iso))

/** The rent on the 5th, the pay on the 15th and the 30th, and a bill of its own amount on the 20th, for `count` months. */
const monthly = (first: string, count: number): Planned[] =>
  Array.from({ length: count }, (_, m) => {
    const on = (date: number): string => new Date(Date.UTC(Number(first.slice(0, 4)), Number(first.slice(5, 7)) - 1 + m, date)).toISOString().slice(0, 10)
    return [planned(on(5), 'Rent', -15_000), planned(on(15), 'Salary', 14_500.25), planned(on(20), `Card ${m + 1}`, -(9_000.5 + m * 100)), ...(on(28).slice(5, 7) === '02' ? [] : [planned(on(30), 'Salary', 14_500.25)])]
  }).flat()
/** Those of them from `first` to `last`. */
const within = (first: string, last: string, count = 13): Planned[] => monthly(first, count).filter(({ date }) => date >= first && date <= last)

test.describe('long periods', () => {
  test('are asked for by name, and kept in the address', async ({ page }) => {
    const asked: (string | null)[] = []
    page.on('request', (request) => {
      const url = new URL(request.url())
      if (url.pathname.endsWith('/forecast/timeline')) asked.push(url.searchParams.get('horizon'))
    })
    await openChart(page, asOf(TODAY, 20_000, within(TODAY, '2026-12-31')), undefined, '/forecast')
    await expect(period(page, 60), 'the usual one').toHaveAttribute('aria-pressed', 'true')
    for (const [name, value, last] of [['6 months', '6m', '2026-09-12'], ['End of 2026', 'eoy', '2026-12-31']] as const) {
      const chosen = async (what: string): Promise<void> => {
        await drawn(page)
        await expect(period(page, name), what).toHaveAttribute('aria-pressed', 'true')
        await expect(strip(page).locator('[aria-pressed="true"]')).toHaveCount(1)
        await expect(page.getByTestId('forecast-figures'), what).toContainText(`On ${shortDate(last)}`)
        await expect(page).toHaveURL(new RegExp(`\\?days=${value}$`))
      }
      asked.length = 0
      await period(page, name).click()
      await chosen(name)
      expect(asked, `${name} is asked for once`).toEqual([value])
      asked.length = 0
      await page.reload()
      await chosen(`${name}, after a reload`)
      expect(asked[0]).toBe(value)
      await page.locator('nav').getByRole('link', { name: 'Accounts', exact: true }).filter({ visible: true }).first().click()
      await expect(page.getByRole('heading', { level: 1, name: 'Accounts' })).toBeVisible()
      await page.goBack()
      await chosen(`${name}, on coming back`)
    }
    await period(page, 60).click()
    await expect(page, 'the usual one is not in the address').toHaveURL(/\/forecast$/)
  })

  test('five fit 360 px in one row', async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 800 })
    const phone = test.info().project.name === 'phone'
    const one = asOf(TODAY, 20_000, within(TODAY, '2026-12-31'))
    for (const [what, data] of [['one currency', one], ['two currencies', withDollars(one, 100, [])]] as const) {
      await openChart(page, data, undefined, '/forecast?days=eoy')
      const buttons = strip(page).getByRole('button')
      // Every one has its full name for a screen reader.
      await expect(buttons).toHaveCount(5)
      for (const [i, [short, name]] of PERIODS.entries()) {
        await expect(buttons.nth(i), what).toHaveAccessibleName(name)
        await expect(buttons.nth(i).getByText(short, { exact: true })).toBeVisible()
      }
      const row = await boxOf(page.getByTestId('forecast-period'))
      const controls = [...(await buttons.all()), ...(what === 'two currencies' ? [page.getByTestId('currency-select')] : [])]
      const boxes = await Promise.all(controls.map(boxOf))
      for (const [i, box] of boxes.entries()) {
        expect(box.x + box.width, `${what}: ${i} is inside the row`).toBeLessThanOrEqual(row.x + row.width + 0.5)
        if (i > 0) expect(box.x, `${what}: ${i} is beside the one before`).toBeGreaterThanOrEqual(boxes[i - 1].x + boxes[i - 1].width - 0.5)
        // One 44 px row, with the 4 px a strip has around its choices.
        if (phone) expect(box.height, `${what}: ${i} can be tapped`).toBeGreaterThanOrEqual(44)
      }
      expect(row.height, `${what}: one row`).toBeLessThanOrEqual(52)
      for (const button of await buttons.all()) {
        await expect(button).toHaveCSS('font-size', '13px')
        expect(await button.evaluate((el) => el.scrollWidth - el.clientWidth), 'its words fit').toBeLessThanOrEqual(0)
      }
      expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), 'nothing runs past the side').toBeLessThanOrEqual(0)
    }
    if (phone) return
    await page.setViewportSize({ width: 1440, height: 900 })
    for (const [short, name] of PERIODS) {
      await expect(strip(page).getByText(name, { exact: true })).toBeVisible()
      await expect(strip(page).getByText(short, { exact: true })).toBeHidden()
    }
  })

  test.describe('name the year in Manila', () => {
    // Half a day and more behind Manila, so its own year is not the one that counts.
    test.use({ timezoneId: 'America/Los_Angeles' })

    test('on both sides of New Year', async ({ page }) => {
      await openOn(page, '2026-12-31T23:30:00+08:00', 'eoy', asOf('2026-12-31', 20_000, []))
      expect(await page.evaluate(() => new Date().getFullYear()), 'in the browser').toBe(2026)
      await expect(period(page, 'End of 2026')).toHaveAttribute('aria-pressed', 'true')
      await expect(page.getByTestId('forecast-ends-today')).toBeVisible()
      // The page is open as the year begins in Manila: the server answers about the new year from then on.
      const january = asOf('2027-01-01', 20_000, within('2027-01-01', '2027-12-31'))
      await addRoutes(page, [timelineRoute(january.timeline)])
      // With the tags still on their way at midnight, all of it would be read twice.
      await page.waitForLoadState('networkidle')
      const timelines = await hold(page, 'GET', '/forecast/timeline')
      await page.clock.setFixedTime(new Date('2027-01-01T00:30:00+08:00'))
      await page.evaluate(() => window.dispatchEvent(new Event('focus')))
      await expect(period(page, 'End of 2027')).toHaveAttribute('aria-pressed', 'true')
      await expect(strip(page).getByRole('button')).toHaveCount(5)
      // Its figures are read again, once, with nothing pressed. The old ones stay until then.
      await expect.poll(() => timelines.sent().length, 'the figures are read again').toBe(1)
      await expect(page.getByTestId('chart-balance')).toBeVisible()
      await timelines.release()
      await expect(page.getByTestId('forecast-ends-today')).toHaveCount(0)
      await expect(page.getByTestId('forecast-figures')).toContainText(`On ${shortDate('2027-12-31')}`)
      await chart(page).focus()
      await page.keyboard.press('End')
      await expect(readDate(page)).toHaveText('Dec 31, 2027')
      // The day is the same from here on, so it isn't read once more.
      await page.evaluate(() => window.dispatchEvent(new Event('focus')))
      await expect(readDate(page)).toHaveText('Dec 31, 2027')
      expect(timelines.sent()).toHaveLength(1)

      // Opened then, the browser is still in the old year.
      await openOn(page, '2027-01-01T00:30:00+08:00', 'eoy', asOf('2027-01-01', 20_000, within('2027-01-01', '2027-12-31')))
      expect(await page.evaluate(() => new Date().getFullYear()), 'in the browser').toBe(2026)
      await expect(period(page, 'End of 2027')).toHaveAttribute('aria-pressed', 'true')
      await expect(page.getByTestId('forecast-ends-today')).toHaveCount(0)
      await expect(page.getByTestId('forecast-figures')).toContainText(`On ${shortDate('2027-12-31')}`)
      await chart(page).focus()
      await page.keyboard.press('End')
      await expect(readDate(page)).toHaveText('Dec 31, 2027')
    })
  })

  for (const [what, today, value, count, by] of [
    ['a year of days', '2026-01-01', 'eoy', 365, 'month'],
    ['six months', '2026-08-31', '6m', 182, 'week'],
    ['eleven days', '2026-12-21', 'eoy', 11, 'day'],
    ['one day', '2026-12-31', 'eoy', 1, 'day'],
  ] as const) {
    test(`${what} can be drawn and read`, async ({ page }) => {
      const long = count > 90
      const last = dayAfter(today, count - 1)
      const data = asOf(today, 20_000, count === 1 ? [planned(today, 'Rent', -15_000)] : within(today, last))
      const reply = withHorizon(data.timeline, value)
      const { groups, daily_balances: days } = reply.by_currency[0]
      if (!groups || !days) throw new Error('the fake sends no days')
      expect([days.length, reply.grouping], 'what the server sends').toEqual([count, by])
      for (const width of [360, 1440]) {
        await page.setViewportSize({ width, height: 900 })
        await openOn(page, today, value, data, FINE)
        // The line ends with the last day's balance, at the plot's right end.
        const { toY } = await scaleOf(page, 'chart-balance')
        const line = await corners(page)
        expect(Math.abs(line[line.length - 1].y - toY(days[count - 1].balance)), `${width}: the last balance`).toBeLessThan(1)
        await expect(page.locator('.chart-usual path')).toHaveCount(1)
        // A bar for each group with money in or out, none over the next.
        await expect(barsTitle(page)).toHaveText(`Money in and out, by ${by}`)
        for (const [mark, amounts] of [['chart-in', groups.map((g) => g.money_in)], ['chart-out', groups.map((g) => g.money_out)]] as const) {
          const bars = page.getByTestId(mark)
          await expect(bars).toHaveCount(amounts.filter((a) => a > 0).length)
          const boxes = (await Promise.all((await bars.all()).map(boxOf))).sort((a, b) => a.x - b.x)
          for (const [i, box] of boxes.entries()) if (i > 0) expect(box.x, `${width}: bar ${i}`).toBeGreaterThanOrEqual(boxes[i - 1].x + boxes[i - 1].width)
        }
        // The dates stand at their days: the starts of months in a long period.
        const across = await daysAcross(page, count)
        const dates = await written(page.getByTestId('chart-date'))
        expect(dates.length, `${width}: has dates`).toBeGreaterThanOrEqual(Math.min(count, 2))
        for (const { text, x, width: wide } of dates) {
          const at = days.findIndex(({ date }, i) => Math.abs(across(i) - (x + wide / 2)) < 1 && (!long || date.endsWith('-01')))
          expect(at, `${width}: "${text}" is at a day`).toBeGreaterThanOrEqual(0)
          expect(text).toBe(long ? shortDate(days[at].date).slice(0, 3) : shortDate(days[at].date))
        }
        // Each day has its turn with the keys, both ends included.
        await chart(page).focus()
        await page.keyboard.press('End')
        await expect(readDate(page)).toHaveText(longDate(last))
        await expect(page.getByTestId('day-line-balance')).toHaveText(peso(days[count - 1].balance))
        await page.keyboard.press('ArrowLeft')
        await expect(readDate(page)).toHaveText(longDate(days[Math.max(0, count - 2)].date))
        await page.keyboard.press('Home')
        await expect(readDate(page)).toHaveText(longDate(today))
        expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), 'nothing runs past the side').toBeLessThanOrEqual(0)
      }
    })
  }

  test('show the year of a date past this one', async ({ page }) => {
    const bill = planned('2027-01-20', 'Tuition', -30_000)
    const more = [planned('2026-11-05', 'Rent', -15_000), bill, planned('2027-02-15', 'Salary', 42_500)]
    const last = 'Apr 5, 2027'
    // Short on schedule, next year.
    await openOn(page, '2026-10-05', '6m', asOf('2026-10-05', 20_000, more))
    await expect(title(page)).toHaveText('Will run short on Jan 20, 2027')
    await expect(page.getByTestId('forecast-figures')).toContainText('Jan 20, 2027')
    await expect(page.getByTestId('forecast-figures')).toContainText(`On ${last}`)
    await expect(lowLabel(page)).toHaveText(`Low ${peso(-25_000)}, Jan 20, 2027`)
    await openOn(page, '2026-10-05', '6m', asOf('2026-10-05', 20_000, more.slice(0, 2)))
    await expect(text(page)).toContainText(`No income comes in before ${last}.`)
    // With usual spending, and in another currency.
    const estimate: Estimate = (t) => estimateOf([spends('PHP')], [balanceWith(t, 'PHP', (i) => 100 * (i + 1), spread)])
    await openOn(page, '2026-10-05', '6m', withDollars(asOf('2026-10-05', 50_000, more), 100, [planned('2027-03-01', 'Hosting', -220, { currency: 'USD' })]), estimate)
    await expect(title(page)).toHaveText(`Could run short: about ${whole(50_000 - 45_000 - 100 * 133)} on Feb 14, 2027`)
    await expect(text(page)).toContainText('it first dips below zero on Jan 20, 2027.')
    await expect(other(page, 'USD')).toContainText('on Mar 1, 2027.')
    await expect(words(page).filter({ hasText: '8 in 10' })).toContainText(`On ${last}, about 8 in 10 times`)
    // A date of this year stays short, in the same period.
    await openOn(page, '2026-10-05', '6m', asOf('2026-10-05', 9_000, [more[0], planned('2026-11-15', 'Salary', 42_500)]))
    await expect(title(page)).toHaveText('Will run short on Nov 5')
    await expect(lowLabel(page)).toHaveText(`Low ${peso(-6_000)}, Nov 5`)
    // Short periods cross the year too.
    await openOn(page, '2026-12-28', '30', asOf('2026-12-28', 20_000, [bill]))
    await expect(title(page)).toHaveText('Will run short on Jan 20, 2027')
  })

  test('work with no history', async ({ page }) => {
    const data = asOf(TODAY, 40_000, within(TODAY, '2026-12-31'))
    for (const value of ['6m', 'eoy']) {
      await openOn(page, TODAY, value, data)
      await counted(page, false, value)
      await expect(control(page)).toHaveCount(0)
      await expect(words(page).last()).toHaveText(NOT_INCLUDED)
      await expect(months(page).first()).toBeVisible()
    }
  })
})

test('year ends soon', async ({ page }) => {
  const line = page.getByTestId('forecast-ends-today')
  // Eleven days are like any short period.
  await openOn(page, '2026-12-21', 'eoy', asOf('2026-12-21', 20_000, [planned('2026-12-28', 'Rent', -15_000)]))
  await expect(page.getByTestId('forecast-figures')).toContainText('On Dec 31')
  await expect(line).toHaveCount(0)
  await expect(months(page)).toHaveCount(0)
  await expect(rowsIn(page)).toHaveCount(1)
  // The last day alone, with something on it and with nothing.
  const room = (await boxOf(sentence(page))).height
  for (const items of [[planned('2026-12-31', 'Rent', -15_000)], []]) {
    await openOn(page, '2026-12-31', 'eoy', asOf('2026-12-31', 20_000, items), FINE)
    await expect(line).toHaveText('The year ends today, so this shows one day.')
    await expect(rowsIn(page)).toHaveCount(items.length)
    await expect(page.getByTestId('forecast-figures')).toContainText('On Dec 31')
    expect((await boxOf(sentence(page))).height, 'the line has room in the sentence').toBe(room)
  }
  // With no account and nothing scheduled there is no forecast, and it is still one day.
  const none = asOf('2026-12-31', 0, [])
  const bare = { ...none, timeline: { ...none.timeline, by_currency: none.timeline.by_currency.map((r) => ({ ...r, by_account: [], events: [] })) } }
  await mockHousehold(page, bare)
  await addRoutes(page, [timelineRoute(bare.timeline), settingsRoute])
  await page.clock.setFixedTime(new Date('2026-12-31T10:00:00+08:00'))
  for (const [days, words] of [['30', []], ['eoy', ['The year ends today, so this shows one day.']]] as const) {
    await page.goto(`/forecast?days=${days}`)
    await expect(page.getByText('Not enough to forecast yet')).toBeVisible({ timeout: READY_MS })
    await expect(line).toHaveText([...words])
  }

  // Another period that day has more than one.
  await openOn(page, '2026-12-31', 'eoy', asOf('2026-12-31', 20_000, []), FINE)
  await expect(line).toHaveCount(1)
  await period(page, 30).click()
  await expect(page.getByTestId('forecast-figures')).toContainText('On Jan 29, 2027')
  await expect(line).toHaveCount(0)
})

/** The row of a limited item, whose cash is a part of what it is about. */
const PART: PlannedLimited = { view: 'limited', public_id: 'lim-9', date: '2026-05-08', original_date: null, overdue: false, display_name: 'Household item', face_amount: 3_000, cash_delta: -1_500.1, currency: 'PHP', account: null, kind: 'expense' }
/** Nothing in June, one item in July, and fourteen in August. */
const UNEVEN = [
  ...within(TODAY, '2026-05-31'),
  PART,
  planned('2026-07-14', 'Refund', 0.2),
  ...Array.from({ length: 14 }, (_, i) => planned(`2026-08-${String(i + 5).padStart(2, '0')}`, `Bill ${i + 1}`, -(100.1 + i))),
  ...within('2026-09-01', '2026-12-31'),
]

test('items grouped by month', async ({ page }) => {
  const data = asOf(TODAY, 20_000, UNEVEN)
  await openOn(page, TODAY, 'eoy', data)
  const { events } = withHorizon(data.timeline, 'eoy').by_currency[0]
  const own = new Map<string, number[]>()
  for (const e of events) own.set(e.date.slice(0, 7), [...(own.get(e.date.slice(0, 7)) ?? []), e.view === 'limited' ? e.cash_delta : e.amount])
  const sum = (amounts: number[]): number => Math.round(Math.abs(amounts.reduce((a, b) => a + b, 0)) * 100) / 100
  const expected = [...own].map(([key, amounts]) => [monthName(`${key}-01`), `${amounts.length} ${amounts.length === 1 ? 'item' : 'items'}`, peso(sum(amounts.filter((a) => a > 0))), peso(sum(amounts.filter((a) => a < 0)))])
  const headings = (): Promise<(string | null)[][]> => months(page).evaluateAll((all) => all.map((m) => ['name', 'count', 'in', 'out'].map((id) => m.querySelector(`[data-testid="items-month-${id}"]`)!.textContent)))
  expect(await headings(), 'a heading for each month with items').toEqual(expected)
  expect(expected.map(([name]) => name)).not.toContain('June 2026')
  expect(expected).toContainEqual(['July 2026', '1 item', '₱0.20', '₱0.00'])
  await expect(page.getByTestId('scheduled-items').getByRole('heading', { level: 2 })).toHaveText(`Scheduled items ${events.length}`)

  // All closed, and each says so.
  await expect(rowsIn(page)).toHaveCount(0)
  await expect(months(page).getByRole('heading', { level: 3 }).getByRole('button', { expanded: false })).toHaveCount(expected.length)
  for (const button of await months(page).getByRole('button').all()) expect((await boxOf(button)).height).toBeGreaterThanOrEqual(44)
  const august = monthButton(page, 'August 2026')
  await expect(august).toHaveAccessibleName(/August 2026 14 items In ₱0\.00 Out ₱1,492\.40$/)

  // Opened, a month has all of its items, and others stay as they are.
  await august.click()
  await expect(august).toHaveAttribute('aria-expanded', 'true')
  await expect(rowsIn(page)).toHaveCount(14)
  await expect(page.getByTestId('timeline-more')).toHaveCount(0)
  await monthButton(page, 'May 2026').press('Enter')
  expect(await openMonths(page)).toEqual(['May 2026', 'August 2026'])
  const read = (name: string): Promise<(string | null)[][]> =>
    rowsIn(months(page).filter({ has: page.getByText(name, { exact: true }) })).evaluateAll((rows) => rows.map((r) => ['date', 'name', 'amount', 'balance'].map((id) => r.querySelector(`[data-testid="timeline-${id}"]`)!.textContent)))
  for (const [name, key] of [['May 2026', '2026-05'], ['August 2026', '2026-08']]) {
    expect(await read(name), name).toEqual(
      events.filter((e) => e.date.startsWith(key)).map((e) => {
        const amount = e.view === 'limited' ? e.cash_delta : e.amount
        return [longDate(e.date), e.view === 'limited' ? e.display_name : e.name, `${amount > 0 ? '+' : ''}${peso(amount)}`, peso(e.running_balance)]
      }),
    )
  }
  expect(await headings(), 'the headings stay').toEqual(expected)
  await august.click()
  expect(await openMonths(page)).toEqual(['May 2026'])

  // Ninety days are a list, and one more is by month.
  for (const [today, count] of [['2026-10-03', 90], ['2026-10-02', 91]] as const) {
    await openOn(page, today, 'eoy', asOf(today, 90_000, within(today, '2026-12-31')))
    await chart(page).press('End')
    await expect(readDate(page)).toHaveText(longDate(dayAfter(today, count - 1)))
    await page.keyboard.press('Escape')
    await expect(months(page), `${count} days`).toHaveCount(count > 90 ? 3 : 0)
    await expect(page.getByTestId('timeline-more')).toHaveCount(count > 90 ? 0 : 1)
  }
  await period(page, 90).click()
  await drawn(page)
  await expect(months(page), 'ninety days ahead').toHaveCount(0)
  await expect(rowsIn(page)).toHaveCount(8)
})

test.describe('month opens with its day', () => {
  const scrolled = (page: Page): Promise<number> => page.evaluate(() => window.scrollY)
  const atOf = (iso: string): number => (Date.parse(iso) - Date.parse(TODAY)) / 86_400_000
  const DAYS = atOf('2026-12-31') + 1
  const LONG = asOf(TODAY, 90_000, UNEVEN)
  const inTheMiddle = (page: Page): Promise<void> => chart(page).evaluate((el) => el.scrollIntoView({ block: 'center', behavior: 'instant' }))

  test('by a key, once, and by an item', async ({ page }) => {
    await openOn(page, TODAY, 'eoy', LONG)
    await inTheMiddle(page)
    await chart(page).evaluate((el: HTMLElement | SVGElement) => el.focus({ preventScroll: true }))
    const at = await scrolled(page)
    await page.keyboard.press('End')
    await expect.poll(() => openMonths(page), { message: 'a day with nothing on it opens its month too' }).toEqual(['December 2026'])
    await expect(chosenRows(page)).toHaveCount(0)
    await page.keyboard.press('ArrowLeft')
    await expect(chosenRows(page)).toHaveCount(1)
    await expect(chosenRows(page)).toContainText('Dec 30, 2026')
    await page.keyboard.press('Home')
    await expect.poll(() => openMonths(page)).toEqual(['March 2026', 'December 2026'])
    expect(await scrolled(page), 'the page stays').toBe(at)

    // Closed while its day is chosen, it stays closed until a day is chosen again.
    for (let i = 0; i < 3; i += 1) await page.keyboard.press('ArrowRight')
    await expect(chosenRows(page)).toHaveCount(1)
    await monthButton(page, 'March 2026').click()
    await expect(chosenRows(page)).toHaveCount(0)
    expect(await openMonths(page)).toEqual(['December 2026'])
    await expect(readDate(page), 'the day is still read').toHaveText('Mar 15, 2026')

    // An item chooses its day, and moves nothing.
    const salary = rowsIn(page).filter({ hasText: 'Dec 15, 2026' })
    await salary.getByRole('button').scrollIntoViewIfNeeded()
    const here = await scrolled(page)
    await salary.getByRole('button').click()
    await expect(readDate(page)).toHaveText('Dec 15, 2026')
    await expect(salary).toHaveAttribute('data-chosen', '')
    expect(await openMonths(page)).toEqual(['December 2026'])
    expect(await scrolled(page), 'the page stays').toBe(here)
    await page.keyboard.press('Escape')
    await expect(chosenRows(page)).toHaveCount(0)
    expect(await openMonths(page), 'Escape closes none').toEqual(['December 2026'])
  })

  test('by a tap', async ({ page }) => {
    test.skip(test.info().project.name !== 'phone', 'a touch screen')
    await openOn(page, TODAY, 'eoy', LONG)
    await inTheMiddle(page)
    const at = await scrolled(page)
    const { events } = withHorizon(LONG.timeline, 'eoy').by_currency[0]
    const [first, , last] = [0, 1, DAYS - 1].map(await daysAcross(page, DAYS))
    const y = (await boxOf(chart(page))).y + 100
    /** Taps a whole pixel near `iso` and expects the day drawn there, and what is on it. */
    const tap = async (iso: string, open: string[]): Promise<void> => {
      const x = Math.round((await daysAcross(page, DAYS))(atOf(iso)))
      await page.touchscreen.tap(x, y)
      // Under 1 px a day, so a day either way is rounding.
      const there = Math.round(((x - first) / (last - first)) * (DAYS - 1))
      const near = [there, there - 1, there + 1].map((n) => dayAfter(TODAY, n))
      await expect.poll(async () => near.map(longDate).indexOf((await readDate(page).textContent())!), { message: `the day at ${x} px, about ${near[0]}` }).toBeGreaterThanOrEqual(0)
      const shown = await readDate(page).textContent()
      const read = near.find((d) => longDate(d) === shown)!
      await expect.poll(() => openMonths(page), { message: read }).toEqual(open)
      expect(await chosenRows(page).evaluateAll((rows) => rows.map((r) => r.querySelector('[data-testid="timeline-date"]')!.textContent)), read).toEqual(events.filter((e) => e.date === read).map(() => longDate(read)))
      expect(await scrolled(page), 'the page stays').toBe(at)
    }
    await tap('2026-08-09', ['August 2026'])
    await expect(chosenRows(page)).toHaveCount(1)
    // Two days from the end of a month and from the start of the next, on either side of it.
    await tap('2026-04-29', ['April 2026', 'August 2026'])
    await tap('2026-05-02', ['April 2026', 'May 2026', 'August 2026'])
  })

  test('not by a mouse', async ({ page }) => {
    test.skip(test.info().project.name !== 'desktop', 'a mouse')
    await openOn(page, TODAY, 'eoy', LONG)
    await pointAt(page, atOf('2026-08-06'), DAYS)
    await expect(readDate(page)).toHaveText('Aug 6, 2026')
    expect(await openMonths(page)).toEqual([])
    // It marks what is already open.
    await monthButton(page, 'August 2026').press('Enter')
    await pointAt(page, atOf('2026-08-07'), DAYS)
    await expect(readDate(page)).toHaveText('Aug 7, 2026')
    await expect(chosenRows(page)).toHaveCount(1)
    expect(await openMonths(page)).toEqual(['August 2026'])
  })

  test('and closes with other figures, not with a refresh', async ({ page }) => {
    const both = withDollars(withMainAccount(LONG), 100, [planned('2026-08-20', 'Hosting', -20, { currency: 'USD' })])
    let opening = 90_000
    const timelineOf = (q: URLSearchParams): CashflowTimeline => {
      const { timeline } = withDollars(asOf(TODAY, opening, UNEVEN), 100, [planned('2026-08-20', 'Hosting', -20, { currency: 'USD' })])
      return q.has('account_id') ? { ...timeline, account: { account_id: 11, account_name: 'BPI Payroll', currency: 'PHP' } } : timeline
    }
    await mockHousehold(page, both)
    await addRoutes(page, [timelineRoute(timelineOf, FINE), settingsRoute])
    await page.goto('/forecast?days=eoy')
    await drawn(page)
    // Back on the page its figures are the kept ones, and are read again behind it.
    await page.locator('nav').getByRole('link', { name: 'Accounts', exact: true }).filter({ visible: true }).first().click()
    await expect(page.getByRole('heading', { level: 1, name: 'Accounts' })).toBeVisible()
    await page.waitForLoadState('networkidle')
    const timelines = await hold(page, 'GET', '/forecast/timeline')
    opening = 91_000
    await page.goBack()
    await drawn(page)
    await monthButton(page, 'May 2026').click()
    await monthButton(page, 'August 2026').click()
    await expect(page.getByTestId('day-line-balance')).toHaveText(peso(90_000))
    await expect.poll(() => timelines.sent().length).toBeGreaterThan(0)
    await timelines.release()
    await expect(page.getByTestId('day-line-balance')).toHaveText(peso(91_000))
    expect(await openMonths(page), 'after a refresh').toEqual(['May 2026', 'August 2026'])

    const scope = page.getByTestId('timeline-scope')
    const changes: [string, () => Promise<unknown>][] = [
      ['the period', () => period(page, '6 months').click()],
      ['the period, back to one already here', () => period(page, 'End of 2026').click()],
      ['the account', () => scope.getByRole('button', { name: 'All cash accounts' }).click()],
      ['the currency', () => chooseCurrency(page, 'USD')],
      ['the currency, back', () => chooseCurrency(page, 'PHP')],
      ['the tag', () => page.getByTestId('tag-filter').selectOption({ index: 1 })],
    ]
    for (const [what, change] of changes) {
      if ((await openMonths(page)).length === 0) await monthButton(page, 'August 2026').click()
      expect((await openMonths(page)).length, `one is open before ${what}`).toBeGreaterThan(0)
      await change()
      await page.waitForLoadState('networkidle')
      await drawn(page)
      await expect(months(page).first()).toBeVisible()
      expect(await openMonths(page), what).toEqual([])
    }
  })
})

test('long lists', async ({ page }) => {
  const COUNT = 25
  const at = (i: number): string => dayAfter(TODAY, 3 + i * 3)
  const short = Array.from({ length: COUNT }, (_, i) => ({ date: at(i), name: `Bill ${i + 1}`, account_id: 11, account_name: 'BPI Payroll', short_amount: 100 + i, overflow_used: 0 }))
  const moves = Array.from({ length: COUNT }, (_, i) => ({ date: at(i), name: `Cover ${i + 1}`, from_account_id: 11, from_account_name: 'BPI Payroll', to_account_id: 13, to_account_name: 'GCash', amount: 50 + i, currency: 'PHP' as const }))
  const base = withMainAccount(asOf(TODAY, 90_000, within(TODAY, '2026-12-31')))
  const timeline: CashflowTimeline = { ...base.timeline, account: { account_id: 11, account_name: 'BPI Payroll', currency: 'PHP' }, by_currency: base.timeline.by_currency.map((r) => ({ ...r, account_shortfalls: short, overflow_moves: moves })) }
  const lists = [
    { list: page.getByTestId('funding-shortfall'), more: page.getByTestId('funding-more'), heading: page.getByRole('heading', { name: "Bills their account can't cover on the day" }), words: "Bills their account can't cover on the day", one: 'Bill' },
    { list: page.getByTestId('overflow-pull'), more: page.getByTestId('overflow-more'), heading: page.getByRole('heading', { name: 'Overflow pulls from this account' }), words: 'Overflow pulls from this account', one: 'Cover' },
  ]
  await openOn(page, TODAY, '6m', { ...base, timeline })
  for (const { list, more, heading, words: named, one } of lists) {
    await expect(heading, 'the total').toHaveText(`${named} ${COUNT}`)
    await expect(list).toHaveCount(8)
    await expect(more).toHaveText('Show 12 more')
    await more.click()
    await expect(list).toHaveCount(20)
    await expect(more).toHaveText('Show 5 more')
    // The button goes with the last ones, and its focus passes to the first of them.
    await more.press('Enter')
    await expect(list).toHaveCount(COUNT)
    await expect(more).toHaveCount(0)
    await expect(list.nth(20)).toBeFocused()
    for (const i of [0, 19, COUNT - 1]) await expect(list.nth(i)).toContainText(`${one} ${i + 1}`)
  }
  // Another period starts with the first again. A short one has them all, and no total.
  await period(page, 'End of 2026').click()
  await drawn(page)
  for (const { list, more } of lists) {
    await expect(list).toHaveCount(8)
    await more.click()
    await expect(list).toHaveCount(20)
  }
  // So does one that was read before, and is here at once.
  await period(page, '6 months').click()
  await drawn(page)
  for (const { list } of lists) await expect(list).toHaveCount(8)
  await period(page, 90).click()
  await drawn(page)
  for (const { list, more, heading, words: named } of lists) {
    await expect(list).toHaveCount(COUNT)
    await expect(more).toHaveCount(0)
    await expect(heading).toHaveText(named)
  }
})

// The "Usual spending" window.

/** `FINE`, with a line of every kind in the window. */
const windowed = (more: Parameters<typeof FULL>[0] = {}, others: SpendingEstimate['by_currency'] = []): Estimate => (timeline) =>
  estimateOf([FULL(more), ...others], [balanceWith(timeline, 'PHP', (i) => 200 * (i + 1) + 0.37, spread)])
/** Opens Forecast with a server that keeps the choices, and the window. */
async function openWindow(page: Page, { estimate = windowed(), settings = settingsWith(), data = DATA }: { estimate?: Estimate; settings?: EstimateSettings; data?: HouseholdData } = {}): Promise<UsualServer> {
  await openChart(page, data, estimate)
  const server = await usualServer(page, settings)
  await openUsualWindow(page)
  return server
}
const changed = (server: UsualServer): string[] => server.sent().filter((s) => !s.startsWith('GET'))
const closeWindow = async (page: Page): Promise<void> => {
  await usualWindow(page).getByRole('button', { name: 'Close', exact: true }).click()
  await expect(usualWindow(page)).toHaveCount(0)
}
const EXACT = 'The exact total shows after you press Use this.'
const unsure = (page: Page): Locator => page.getByTestId('usual-unsure')
const categoryRows = (page: Page): Locator => page.getByTestId('usual-category')
const amounts = (page: Page): Promise<string[]> => page.getByTestId('usual-category-amount').allTextContents()
const amountOf = (c: (typeof CATEGORIES)[number], adjust = 0): string => `about ${whole((c.everyday + c.one_offs) * (1 + adjust / 100))}`
/** The purchases of one list: the name, the line under it with single spaces, and the button. */
const purchases = (page: Page, list: string): Promise<string[]> =>
  page.getByTestId(list).getByTestId('row').evaluateAll((rows) => rows.map((r) => [r.querySelector('[data-row-title]'), r.querySelector('[data-testid="row-meta"]'), r.querySelector('button')].map((e) => ((e as HTMLElement | null)?.innerText ?? '').replace(/\s+/g, ' ').trim()).join(' | ')))
const pressOn = (page: Page, name: string): Promise<void> => usualWindow(page).getByRole('button', { name, exact: true }).click()

test.describe('adjust and reset', () => {
  test('the slider moves by keys, by a tap and by a drag', async ({ page }) => {
    const server = await openWindow(page)
    const behind = await page.getByTestId('forecast-figures').textContent()
    const says = async (words: string, adjust: number): Promise<void> => {
      await expect(page.getByTestId('usual-percent')).toHaveText(words)
      await expect(slider(page)).toHaveAttribute('aria-valuetext', words)
      await expect(slider(page)).toHaveValue(String(adjust))
      await expect(total(page)).toHaveText(whole(12_100 * (1 + adjust / 100)))
      expect(await amounts(page)).toEqual(CATEGORIES.map((c) => amountOf(c, adjust)))
      // One-offs are as sent, and the slider alone needs no word about the exact total.
      await expect(page.getByTestId('usual-one-offs').getByTestId('usual-note')).toHaveText('Spread over your months, about ₱900 a month')
      await expect(unsure(page)).toBeEmpty()
    }
    await says('As usual', 0)
    await slider(page).press('ArrowLeft')
    await says('5% less', -5)
    await slider(page).press('ArrowRight')
    await slider(page).press('ArrowUp')
    await says('5% more', 5)
    await slider(page).press('Home')
    await says('30% less', -30)
    await slider(page).press('ArrowLeft')
    await says('30% less', -30)
    await slider(page).press('End')
    await says('30% more', 30)

    const line = await boxOf(page.locator('.slider-track'))
    const at = (adjust: number): number => line.x + (line.width * (adjust + 30)) / 60
    const middle = line.y + line.height / 2
    // Not quite on a step: it goes to the nearest.
    if (test.info().project.name === 'phone') await page.touchscreen.tap(at(-19), middle)
    else await page.mouse.click(at(-19), middle)
    await says('20% less', -20)
    await page.mouse.move(at(-20), middle)
    await page.mouse.down()
    await page.mouse.move(at(3), middle, { steps: 4 })
    await says('5% more', 5)
    await page.mouse.move(at(14), middle, { steps: 4 })
    await page.mouse.up()
    await says('15% more', 15)
    const thumb = await boxOf(page.locator('.slider-thumb'))
    expect([thumb.width, thumb.height].every((side) => side >= 44), 'the thumb takes 44px').toBe(true)

    expect(server.sent()).toEqual(['GET'])
    expect(await page.getByTestId('forecast-figures').textContent(), 'the page behind').toBe(behind)
  })

  test('a saved value between two steps stays until the slider moves', async ({ page }) => {
    await openWindow(page, { settings: settingsWith({ adjust: 12 }) })
    const percent = page.getByTestId('usual-percent')
    for (const [key, next] of [['ArrowRight', '15% more'], ['ArrowLeft', '10% more'], ['End', '30% more']]) {
      await expect(percent).toHaveText('12% more')
      await expect(slider(page)).toHaveValue('12')
      await expect(total(page)).toHaveText(whole(12_100 * 1.12))
      await pressCategory(page, 'Groceries')
      await expect(percent).toHaveText('12% more')
      await slider(page).press(key)
      await expect(percent).toHaveText(next)
      await closeWindow(page)
      await openUsualWindow(page)
    }
    // From a step on, it goes in fives.
    await slider(page).press('ArrowRight')
    await slider(page).press('ArrowRight')
    await expect(percent).toHaveText('20% more')
  })

  test('the switches change the total, Reset puts them back, and closing drops it all', async ({ page }) => {
    const server = await openWindow(page)
    await pressCategory(page, 'Dining out')
    await expect(categorySwitch(page, 'Dining out')).not.toBeChecked()
    await expect(categoryRows(page).nth(2)).toContainText('Not counted')
    await expect(total(page)).toHaveText(whole(12_100 - 1_900.3))
    await expect(unsure(page)).toHaveText(EXACT)
    await slider(page).press('ArrowLeft')
    await expect(total(page)).toHaveText(whole((12_100 - 1_900.3) * 0.95))
    // Back on as it was opened, only the slider is moved.
    await pressCategory(page, 'Dining out')
    await expect(unsure(page)).toBeEmpty()
    await pressCategory(page, 'Travel')
    await pressOn(page, `Leave out Household supplies, ${on(-24)}`)
    await expect(total(page), 'the total does not guess what a purchase changes').toHaveText(whole((12_100 - 600) * 0.95))

    await expect(page.getByTestId('usual-reset-note')).toHaveText('Reset keeps the purchases you chose.')
    await pressOn(page, 'Reset')
    await expect(page.getByTestId('usual-percent')).toHaveText('As usual')
    await expect(categorySwitch(page, 'Travel')).toBeChecked()
    await expect(total(page)).toHaveText('₱12,100')
    expect((await purchases(page, 'usual-one-offs'))[0]).toContain('Left out')
    await expect(unsure(page), 'the purchase is still chosen').toHaveText(EXACT)

    await slider(page).press('ArrowLeft')
    await pressCategory(page, 'Travel')
    await closeWindow(page)
    await expect(words(page).first()).toContainText('About ₱12,100 a month')
    await openUsualWindow(page)
    await expect(page.getByTestId('usual-percent')).toHaveText('As usual')
    await expect(total(page)).toHaveText('₱12,100')
    await expect(categorySwitch(page, 'Travel')).toBeChecked()
    expect((await purchases(page, 'usual-one-offs'))[0]).not.toContain('Left out')
    expect(server.sent(), 'its choices are read at each opening, and nothing is saved').toEqual(['GET', 'GET'])
  })

  test('Reset turns on what was left out before', async ({ page }) => {
    const server = await openWindow(page, { settings: settingsWith({ adjust: -10, categories_left_out: [{ category_id: 109, name: 'Hobbies' }] }) })
    await expect(categorySwitch(page, 'Hobbies')).not.toBeChecked()
    await pressOn(page, 'Reset')
    await expect(categorySwitch(page, 'Hobbies')).toBeChecked()
    await saveButton(page).click()
    await expect(usualWindow(page)).toHaveCount(0)
    expect(changed(server)).toEqual(['DELETE categories/109', 'PATCH {"adjust":0}'])
  })

  test('with everything off the total is zero', async ({ page }) => {
    const own = CATEGORIES.filter((c) => c.category_id !== null)
    await openWindow(page, { estimate: windowed({ categories: own }) })
    for (const { name } of own) await pressCategory(page, name)
    await expect(total(page)).toHaveText('₱0')
    await slider(page).press('End')
    await expect(total(page)).toHaveText('₱0')
  })
})

test('category switches', async ({ page }) => {
  // Transportation was left out in another tab after these figures were made: it is there once.
  const before = [{ category_id: 109, name: 'Hobbies' }, { category_id: 102, name: 'Transportation' }]
  await openWindow(page, { settings: settingsWith({ categories_left_out: before }) })
  const listed = CATEGORIES.filter((c) => c.category_id !== 102)
  await expect(page.getByTestId('usual-category-name')).toHaveText([...listed.map((c) => c.name), 'Hobbies', 'Transportation'])
  expect(await amounts(page)).toEqual([...listed.map((c) => amountOf(c)), 'Not counted', 'Not counted'])
  // Only the person's own categories have a switch.
  await expect(usualWindow(page).getByRole('switch')).toHaveCount(5)
  for (const c of listed) await expect(categorySwitch(page, c.name)).toHaveCount(c.category_id === null ? 0 : 1)
  await expect(categorySwitch(page, 'Hobbies')).not.toBeChecked()
  await expect(unsure(page)).toBeEmpty()
  const was = await total(page).textContent()
  // One put back has no amount until it is saved, and the total doesn't guess it.
  await pressCategory(page, 'Hobbies')
  await expect(categorySwitch(page, 'Hobbies')).toBeChecked()
  expect((await amounts(page)).slice(-2)).toEqual(['', 'Not counted'])
  await expect(total(page)).toHaveText(was!)
  await expect(unsure(page)).toHaveText(EXACT)
})

test.describe('leave a purchase out', () => {
  test('a one-off, and put back in a new visit', async ({ page }) => {
    const server = await openWindow(page)
    const all = [
      'Household supplies | Feb 16 BPI Payroll ₱2,999.00 | Leave out',
      'Transportation | Jan 8 BPI Payroll ₱6,300.00 | Leave out',
      'Travel | Dec 19, 2025 HSBC Red Mastercard ₱4,100.00 | Leave out',
      // Accounts whose names aren't known leave nothing behind.
      'Dining out | Nov 21, 2025 ₱5,200.00 | Leave out',
      'Transportation | Oct 3, 2025 ₱1,750.00 | Leave out',
      'Household supplies | Sep 14, 2025 HSBC Red Mastercard ₱3,899.50 | Leave out',
      'Travel | Jul 2, 2025 BPI Payroll ₱2,450.00 | Leave out',
    ]
    expect(await purchases(page, 'usual-one-offs')).toEqual(all.slice(0, 5))
    await page.getByTestId('usual-one-offs-more').click()
    expect(await purchases(page, 'usual-one-offs')).toEqual(all)
    await expect(page.getByTestId('usual-one-offs-more')).toHaveCount(0)

    await pressOn(page, 'Leave out Travel, Dec 19, 2025')
    const pressed = 'Travel | Left out Dec 19, 2025 HSBC Red Mastercard ₱4,100.00 | Undo'
    expect(await purchases(page, 'usual-one-offs'), 'it stays in its place').toEqual([...all.slice(0, 2), pressed, ...all.slice(3)])
    await expect(unsure(page)).toHaveText(EXACT)
    await pressOn(page, 'Undo Travel, Dec 19, 2025')
    expect(await purchases(page, 'usual-one-offs')).toEqual(all)
    await expect(unsure(page)).toBeEmpty()
    await pressOn(page, 'Leave out Travel, Dec 19, 2025')
    await saveButton(page).click()
    await expect(usualWindow(page)).toHaveCount(0)
    expect(changed(server)).toEqual(['PUT entries/505 {"choice":"leave_out"}'])

    await page.reload()
    await drawn(page)
    await openUsualWindow(page)
    expect(await purchases(page, 'usual-choices')).toEqual(['Travel | Dec 19, 2025 HSBC Red Mastercard ₱4,100.00 | Put back'])
    expect(await purchases(page, 'usual-one-offs'), 'not in two lists').toEqual([...all.slice(0, 2), ...all.slice(3, 6)])
    await pressOn(page, 'Put back Travel, Dec 19, 2025')
    expect(await purchases(page, 'usual-choices')).toEqual(['Travel | Counted Dec 19, 2025 HSBC Red Mastercard ₱4,100.00 | Undo'])
    await saveButton(page).click()
    await expect(usualWindow(page)).toHaveCount(0)
    expect(changed(server).slice(1)).toEqual(['DELETE entries/505'])
    await openUsualWindow(page)
    await expect(page.getByTestId('usual-choices')).toHaveCount(0)
  })

  test('a repeat is counted, and taken back in a new visit', async ({ page }) => {
    const server = await openWindow(page)
    await expect(page.getByTestId('usual-repeats').getByTestId('usual-note')).toHaveText('Not counted, because they look like bills you schedule.')
    expect(await purchases(page, 'usual-repeats')).toHaveLength(5)
    await page.getByTestId('usual-repeats-more').click()
    expect(await purchases(page, 'usual-repeats')).toHaveLength(6)
    await pressOn(page, 'Count it Streaming, Feb 5')
    expect((await purchases(page, 'usual-repeats'))[0]).toBe('Streaming | Counted Feb 5 HSBC Red Mastercard ₱549.00 | Undo')
    await saveButton(page).click()
    await expect(usualWindow(page)).toHaveCount(0)
    await page.reload()
    await drawn(page)
    await openUsualWindow(page)
    await pressOn(page, "Don't count Streaming, Feb 5")
    expect((await purchases(page, 'usual-choices'))[0]).toMatch(/^Streaming \| Left out Feb 5 .* \| Undo$/)
    await saveButton(page).click()
    await expect(usualWindow(page)).toHaveCount(0)
    expect(changed(server)).toEqual(['PUT entries/606 {"choice":"keep"}', 'DELETE entries/606'])
  })

  test('the choices made before show five, then the rest, in their own currency', async ({ page }) => {
    const older = Array.from({ length: 5 }, (_, i): (typeof CHOSEN)[number] => ({ ...CHOSEN[0], transaction_id: 710 + i, date: `2025-04-0${i + 1}`, description: `Repair ${i + 1}` }))
    const dollars = { ...CHOSEN[0], transaction_id: 720, date: '2026-01-15', amount: 45, currency: 'USD' as const, description: null, category: null, account_name: null, account_id: null }
    await openWindow(page, { settings: settingsWith({ entries: [...older, ...CHOSEN, dollars] }) })
    const all = [
      'No category | Jan 15 $45.00 | Put back',
      "Gym | Nov 11, 2025 ₱320.25 | Don't count",
      'New phone | Aug 30, 2025 Shopping BPI Payroll ₱8,500.00 | Put back',
      ...[5, 4, 3, 2, 1].map((n) => `Repair ${n} | Apr ${n}, 2025 Shopping BPI Payroll ₱8,500.00 | Put back`),
    ]
    expect(await purchases(page, 'usual-choices')).toEqual(all.slice(0, 5))
    await page.getByTestId('usual-choices-more').click()
    expect(await purchases(page, 'usual-choices')).toEqual(all)
    await expect(usualWindow(page)).not.toContainText(/null|undefined|NaN/)
  })

  test('a rough guess says when one-off buys come in, and an empty list has no heading', async ({ page }) => {
    await openChart(page, DATA, windowed({ status: 'rough_guess', months_used: 1, one_offs: [], monthly_repeats: [], one_off_share: 0, left_out: [], categories: CATEGORIES.slice(0, 1) }))
    await usualServer(page)
    // A rough guess doesn't count until it is turned on.
    await expect(adjustButton(page)).toBeDisabled()
    await press(page)
    await openUsualWindow(page)
    await expect(page.getByTestId('usual-one-offs-later')).toHaveText('One-off buys are spread in from 3 months of history.')
    await expect(usualWindow(page).getByRole('heading', { level: 3 })).toHaveText(['A month, about', 'Categories', 'How it is counted'])
    await expect(page.getByTestId('usual-how')).toContainText('From 1 full month of history.')
  })
})

test.describe("what isn't counted", () => {
  const how = (page: Page): Locator => page.getByTestId('usual-how').locator('p')
  test('has a line for each reason, and a note only when it applies', async ({ page }) => {
    await openWindow(page)
    await expect(page.getByTestId('usual-reason')).toHaveText([
      'Income, card payments and loan payments 42 entries',
      'Linked to a recurring entry or a loan 18 entries',
      'Matches a scheduled bill 7 entries',
      'The same amount every month 6 entries',
      'Moves between your accounts, and what a wallet paid for 11 entries',
      'Left out by you 1 entry',
    ])
    await expect(how(page)).toHaveText(["From 9 full months of history. Trips count. Budgets don't."])
    await expect(page.getByTestId('usual-one-offs-later')).toHaveCount(0)
  })

  test('says each note, one main account and more than one currency', async ({ page }) => {
    const data = withMainAccount(withDollars(DATA, 100, []))
    await mockHousehold(page, data)
    const notes = [
      { kind: 'card_on_purchase_day' as const, account_id: 15, account_name: 'BDO Visa' },
      { kind: 'card_on_purchase_day' as const, account_id: 18, account_name: '' },
      { kind: 'no_planned_balance' as const, currency: 'USD' as const },
    ]
    await addRoutes(page, [timelineRoute((q) => ({ ...data.timeline, ...(q.has('account_id') ? { account: { account_id: 11, account_name: 'BPI Payroll', currency: 'PHP' as const } } : {}) }), windowed({ notes, left_out: [{ reason: 'linked', entries: 0, amount: 0 }] }, [spends('USD')]))])
    await usualServer(page)
    await page.goto('/forecast?days=30')
    await drawn(page)
    await openUsualWindow(page)
    await expect(how(page)).toHaveText([
      "From 9 full months of history. Trips count. Budgets don't.",
      'Only what is spent from BPI Payroll and the cards paid from it.',
      'The percentage applies to every currency.',
      'BDO Visa has no statement dates, so its purchases count on the day they are made.',
      'One of your cards has no statement dates, so its purchases count on the day they are made.',
      "Spending paid in US dollars isn't in the forecast, because no account in it holds US dollars.",
    ])
    await expect(page.getByTestId('usual-reasons')).toHaveCount(0)
  })
})

/** Changes one of each kind, in another order than they are saved in. */
async function changeThree(page: Page): Promise<void> {
  await slider(page).press('ArrowLeft')
  await pressCategory(page, 'Dining out')
  await pressOn(page, 'Leave out Travel, Dec 19, 2025')
}
const THREE = ['PUT entries/505 {"choice":"leave_out"}', 'PUT categories/103', 'PATCH {"adjust":-5}']

test.describe('use this', () => {
  test('saves what changed in order, and reads the timeline once after it', async ({ page }) => {
    const server = await openWindow(page)
    await changeThree(page)
    const timelines = await hold(page, 'GET', '/forecast/timeline')
    const release = server.hold()
    const button = saveButton(page)
    await button.click()
    await expect(button).toHaveAccessibleName('Saving…')
    // Neither a second press nor a change does anything, and only the first is on its way.
    await button.click({ force: true })
    await button.press('Enter')
    await expect(page.getByTestId('usual-window-body')).toHaveJSProperty('inert', true)
    await page.keyboard.press('Escape')
    await expect(usualWindow(page)).toBeVisible()
    // Each waits for the answer to the one before it, and the timeline for the last.
    for (const sent of [1, 2, 3]) {
      await expect.poll(() => changed(server)).toEqual(THREE.slice(0, sent))
      await page.waitForTimeout(300)
      expect(changed(server), `nothing goes out before answer ${sent}`).toEqual(THREE.slice(0, sent))
      expect(timelines.sent(), `the timeline waits for answer ${sent}`).toEqual([])
      release()
    }
    await expect(usualWindow(page)).toHaveCount(0)
    expect(changed(server)).toEqual(THREE)
    await expect(adjustButton(page)).toBeFocused()
    // The old figures stay while the new ones are on their way.
    await expect.poll(() => timelines.sent().length).toBe(1)
    await expect(words(page).first()).toContainText('About ₱12,100 a month')
    await expect(page.getByTestId('chart-balance')).toBeVisible()
    await addRoutes(page, [timelineRoute(DATA.timeline, windowed({ everyday_level: 8_000 }))])
    await timelines.release()
    await expect(words(page).first()).toContainText('About ₱8,900 a month')
    expect(timelines.sent()).toHaveLength(1)
    // Its choices are read again only when it opens again.
    expect(server.sent().filter((s) => s === 'GET')).toHaveLength(1)
  })

  test('sends nothing when nothing changed', async ({ page }) => {
    const server = await openWindow(page)
    const timelines = await hold(page, 'GET', '/forecast/timeline')
    // There and back again is no change either.
    await changeThree(page)
    await slider(page).press('ArrowRight')
    await pressCategory(page, 'Dining out')
    await pressOn(page, 'Undo Travel, Dec 19, 2025')
    await saveButton(page).click()
    await expect(usualWindow(page)).toHaveCount(0)
    await expect(adjustButton(page)).toBeFocused()
    await openUsualWindow(page)
    expect(server.sent()).toEqual(['GET', 'GET'])
    expect(timelines.sent()).toEqual([])
  })

  test('sends the slider alone, up to its ends', async ({ page }) => {
    const server = await openWindow(page)
    for (const [key, adjust] of [['Home', -30], ['End', 30]] as const) {
      await slider(page).press(key)
      await saveButton(page).click()
      await expect(usualWindow(page)).toHaveCount(0)
      expect(changed(server).at(-1)).toBe(`PATCH {"adjust":${adjust}}`)
      await openUsualWindow(page)
      await expect(slider(page)).toHaveValue(String(adjust))
    }
    expect(changed(server)).toHaveLength(2)
  })

  test('waits for a timeline asked for before the save, and then reads it once more', async ({ page }) => {
    await openChart(page, DATA, windowed())
    await usualServer(page)
    await period(page, '60 days').click()
    await expect(words(page).last()).toContainText(`On ${on(59)}`)
    // The first period again: its figures are kept, and read once more behind them.
    const timelines = await hold(page, 'GET', '/forecast/timeline')
    await period(page, '30 days').click()
    await expect(words(page).last()).toContainText(`On ${on(29)}`)
    await expect.poll(() => timelines.sent().length).toBe(1)
    await openUsualWindow(page)
    await slider(page).press('ArrowLeft')
    await saveButton(page).click()
    await expect(usualWindow(page)).toHaveCount(0)
    expect(timelines.sent()).toHaveLength(1)
    await timelines.release()
    await expect.poll(() => timelines.sent().length).toBe(2)
    await expect(words(page).first()).toContainText('About ₱12,100 a month')
    expect(timelines.sent()).toHaveLength(2)
  })
})

test.describe('opened again before the forecast is read', () => {
  const LEFT_OUT = settingsWith({ categories_left_out: [{ category_id: 109, name: 'Hobbies' }] })
  const HOBBIES = { kind: 'category' as const, category_id: 109, name: 'Hobbies', everyday: 900, one_offs: 0 }
  const outline = (page: Page): Locator => page.getByTestId('usual-window-outline')

  /** Puts Hobbies back, which the forecast has no amount for before it is read again, and opens the window once more. */
  async function putBackAndOpen(page: Page): Promise<Awaited<ReturnType<typeof hold>>> {
    let reads = (): number => 0
    await openWindow(page, { settings: LEFT_OUT, estimate: (t, q) => windowed(reads() > 0 ? { categories: [...CATEGORIES, HOBBIES], everyday_level: 12_100 } : {})(t, q) })
    const timelines = await hold(page, 'GET', '/forecast/timeline')
    reads = () => timelines.sent().length
    await pressCategory(page, 'Hobbies')
    await expect(unsure(page)).toHaveText(EXACT)
    await saveButton(page).click()
    await expect(usualWindow(page)).toHaveCount(0)
    await expect.poll(reads).toBe(1)
    await adjustButton(page).click()
    await expect(outline(page)).toBeVisible()
    // Its choices are read by now, and it still waits.
    await page.waitForTimeout(300)
    await expect(outline(page)).toBeVisible()
    await expect(total(page)).toHaveCount(0)
    for (const button of ['Reset', 'Use this']) await expect(usualWindow(page).getByRole('button', { name: button })).toBeDisabled()
    return timelines
  }

  test('it waits for the new figures', async ({ page }) => {
    const timelines = await putBackAndOpen(page)
    await timelines.release()
    await expect(total(page)).toHaveText('₱13,000')
    await expect(outline(page)).toHaveCount(0)
    await expect(categoryRows(page).filter({ hasText: 'Hobbies' }).getByTestId('usual-category-amount')).toHaveText('about ₱900')
    await expect(unsure(page)).toHaveText('')
    await expect(saveButton(page)).toBeEnabled()
    expect(timelines.sent()).toHaveLength(1)
  })

  test('it has the old ones when that read fails, and says so', async ({ page }) => {
    const timelines = await putBackAndOpen(page)
    await addRoutes(page, [errorRoute('GET', '/forecast/timeline', 500, 'made up')])
    await timelines.release()
    await expect(total(page)).toHaveText('₱12,100')
    await expect(unsure(page)).toHaveText(EXACT)
    await expect(saveButton(page)).toBeEnabled()
    // As the line says, the forecast is read once more, with nothing to save.
    await addRoutes(page, [timelineRoute(DATA.timeline, windowed({ everyday_level: 9_000 }))])
    await saveButton(page).click()
    await expect(usualWindow(page)).toHaveCount(0)
    await expect(words(page).first()).toContainText('About ₱9,900 a month')
    await openUsualWindow(page)
    await expect(total(page)).toHaveText('₱9,900')
    await expect(unsure(page)).toHaveText('')
  })

  test('it does not take the figures of a read from before the save', async ({ page }) => {
    let reads = (): number => 0
    await openChart(page, DATA, (t, q) => windowed(reads() > 1 ? { everyday_level: 8_000 } : {})(t, q))
    await usualServer(page)
    await period(page, '60 days').click()
    await expect(words(page).last()).toContainText(`On ${on(59)}`)
    const timelines = await hold(page, 'GET', '/forecast/timeline')
    reads = () => timelines.sent().length
    await period(page, '30 days').click()
    await expect.poll(reads).toBe(1)
    await openUsualWindow(page)
    await slider(page).press('ArrowLeft')
    await saveButton(page).click()
    await expect(usualWindow(page)).toHaveCount(0)
    await adjustButton(page).click()
    await expect(outline(page)).toBeVisible()
    await timelines.release()
    // 5% less than the 8,900 of the second read.
    await expect(total(page)).toHaveText('₱8,455')
    expect(reads()).toBe(2)
  })

  test('once they are in, it opens with the figures there are, though they are being read', async ({ page }) => {
    await openWindow(page)
    await slider(page).press('ArrowLeft')
    const after = page.waitForResponse((r) => new URL(r.url()).pathname.endsWith('/forecast/timeline'))
    await saveButton(page).click()
    await expect(usualWindow(page)).toHaveCount(0)
    await after
    await period(page, '60 days').click()
    await expect(words(page).last()).toContainText(`On ${on(59)}`)
    const timelines = await hold(page, 'GET', '/forecast/timeline')
    await period(page, '30 days').click()
    await expect.poll(() => timelines.sent().length).toBe(1)
    await openUsualWindow(page)
    await expect(total(page)).toHaveText('₱11,495')
    await expect(unsure(page)).toHaveText('')
    await timelines.release()
  })
})

test.describe('left while it saves, and back before that ends', () => {
  const WORDS = { old: 'About ₱12,100 a month', new: 'About ₱8,900 a month' }
  for (const [what, readFirst, answers] of [['the forecast is read once more', true, []], ['a forecast still being read is read again', false, []], ['a save that failed counts too', true, [500]]] as const)
    test(what, async ({ page }) => {
      let reads = (): number => 0
      // The second read after leaving is the first to have it.
      await openChart(page, DATA, (t, q) => windowed(reads() > 1 ? { everyday_level: 8_000 } : {})(t, q))
      await expect(words(page).first()).toContainText(WORDS.old)
      const server = await usualServer(page)
      // Another page is one step ahead.
      await page.locator('a[href="/transactions"]').filter({ visible: true }).first().click()
      await expect(page).toHaveURL(/\/transactions/)
      await page.goBack()
      await drawn(page)
      await openUsualWindow(page)
      await slider(page).press('ArrowLeft')
      server.answerWith(...answers)
      const answer = server.hold()
      await saveButton(page).click()
      await expect.poll(() => changed(server)).toHaveLength(1)
      await page.goForward()
      await expect(page.getByRole('heading', { level: 1, name: 'Forecast' })).toHaveCount(0)

      const timelines = await hold(page, 'GET', '/forecast/timeline')
      reads = () => timelines.sent().length
      await page.goBack()
      await expect.poll(reads).toBe(1)
      if (readFirst) await timelines.release()
      await drawn(page)
      await expect(words(page).first()).toContainText(WORDS.old)
      await expect(usualWindow(page)).toHaveCount(0)
      if (readFirst) await expect(page.locator('[aria-busy="true"]')).toHaveCount(0)
      const ended = page.waitForResponse((r) => r.request().method() === 'PATCH')
      answer()
      await ended
      // It was asked for before the save, so its answer is without it.
      if (!readFirst) await timelines.release()
      await expect.poll(reads).toBe(2)
      await expect(words(page).first()).toContainText(WORDS.new)
      expect(reads()).toBe(2)
    })
})

test.describe('partly saved', () => {
  const failed = (page: Page): Locator => usualWindow(page).getByRole('alert')
  const NOT_SAVED = "Some of this wasn't saved. Try again."

  test('trying again sends only the rest', async ({ page }) => {
    const server = await openWindow(page)
    const timelines = await hold(page, 'GET', '/forecast/timeline')
    await changeThree(page)
    server.answerWith(null, 500)
    await saveButton(page).click()
    await expect(failed(page)).toHaveText(NOT_SAVED)
    expect(changed(server), 'the third is not tried').toEqual(THREE.slice(0, 2))
    expect(timelines.sent()).toEqual([])
    // The draft is as it was, and can be changed again.
    await expect(page.getByTestId('usual-percent')).toHaveText('5% less')
    await expect(categorySwitch(page, 'Dining out')).not.toBeChecked()
    await expect(page.getByTestId('usual-window-body')).toHaveJSProperty('inert', false)
    await saveButton(page).click()
    await expect(usualWindow(page)).toHaveCount(0)
    expect(changed(server).slice(2)).toEqual(THREE.slice(1))
    await expect.poll(() => timelines.sent().length).toBe(1)
    await timelines.release()
    await expect(adjustButton(page)).toBeFocused()
    expect(timelines.sent()).toHaveLength(1)
  })

  test('what went in can be taken back before trying again', async ({ page }) => {
    const server = await openWindow(page)
    await changeThree(page)
    server.answerWith(null, 500)
    await saveButton(page).click()
    await expect(failed(page)).toBeVisible()
    await pressOn(page, 'Undo Travel, Dec 19, 2025')
    await saveButton(page).click()
    await expect(usualWindow(page)).toHaveCount(0)
    expect(changed(server).slice(2)).toEqual(['DELETE entries/505', ...THREE.slice(1)])
  })

  // The first may have gone in all the same: a failure doesn't say.
  for (const [what, ...answers] of [['one went in', null, 500], ['the first failed', 500], ['the first answer was lost', 'lost']] as const)
    test(`closing instead reads the timeline once, ${what}`, async ({ page }) => {
      const server = await openWindow(page)
      const timelines = await hold(page, 'GET', '/forecast/timeline')
      await changeThree(page)
      server.answerWith(...answers)
      await saveButton(page).click()
      await expect(failed(page)).toHaveText(NOT_SAVED)
      await closeWindow(page)
      await expect.poll(() => timelines.sent().length).toBe(1)
      await timelines.release()
      await expect(words(page).first()).toContainText('About ₱12,100 a month')
      expect(timelines.sent()).toHaveLength(1)
    })

  test('what was saved with its answer lost is sent again as it is wanted by then', async ({ page }) => {
    const server = await openWindow(page)
    const timelines = await hold(page, 'GET', '/forecast/timeline')
    await pressOn(page, 'Leave out Travel, Dec 19, 2025')
    server.answerWith('lost')
    await saveButton(page).click()
    await expect(failed(page)).toHaveText(NOT_SAVED)
    expect(server.settings().entries).toHaveLength(1)
    // Back to how it was when the window opened, which is not how the server has it.
    await pressOn(page, 'Undo Travel, Dec 19, 2025')
    await saveButton(page).click()
    await expect(usualWindow(page)).toHaveCount(0)
    expect(changed(server)).toEqual([THREE[0], 'DELETE entries/505'])
    expect(server.settings().entries).toEqual([])
    await expect.poll(() => timelines.sent().length).toBe(1)
    await timelines.release()
  })

  test('a category and the percentage are sent again too, once each', async ({ page }) => {
    const server = await openWindow(page)
    await pressCategory(page, 'Dining out')
    await slider(page).press('ArrowLeft')
    server.answerWith('lost')
    await saveButton(page).click()
    await expect(failed(page)).toHaveText(NOT_SAVED)
    await usualWindow(page).getByRole('button', { name: 'Reset' }).click()
    // The percentage was never sent, so only the category goes.
    await saveButton(page).click()
    await expect(usualWindow(page)).toHaveCount(0)
    expect(changed(server)).toEqual(['PUT categories/103', 'DELETE categories/103'])

    await openUsualWindow(page)
    server.answerWith('lost')
    await slider(page).press('ArrowLeft')
    await saveButton(page).click()
    await expect(failed(page)).toHaveText(NOT_SAVED)
    await slider(page).press('ArrowRight')
    await saveButton(page).click()
    await expect(usualWindow(page)).toHaveCount(0)
    expect(changed(server).slice(2)).toEqual(['PATCH {"adjust":-5}', 'PATCH {"adjust":0}'])
    expect(server.settings()).toMatchObject({ adjust: 0, categories_left_out: [] })
  })

  test('what is gone is passed over', async ({ page }) => {
    const server = await openWindow(page)
    await changeThree(page)
    server.answerWith(404, 404)
    await saveButton(page).click()
    await expect(usualWindow(page)).toHaveCount(0)
    expect(changed(server)).toEqual(THREE)
  })
})

test.describe('window states', () => {
  test('while its choices load, when they fail, and Try again', async ({ page }) => {
    await openChart(page, DATA, windowed())
    await usualServer(page)
    let answerIt: 'wait' | 'fail' | 'pass' = 'wait'
    const waiting: Route[] = []
    await page.route((url) => url.pathname === `/api/v1${SETTINGS}`, async (route) => {
      if (answerIt === 'wait') waiting.push(route)
      else if (answerIt === 'fail') await route.fulfill({ status: 500, json: { detail: 'made up' } })
      else await route.fallback()
    })
    expect(waiting, 'not read before it opens').toEqual([])
    await adjustButton(page).click()
    await expect(page.getByTestId('usual-window-outline')).toBeVisible()
    await expect(saveButton(page)).toBeDisabled()
    await expect(usualWindow(page).getByRole('button', { name: 'Reset' })).toBeDisabled()
    await expect.poll(() => waiting.length).toBe(1)
    answerIt = 'fail'
    await waiting[0].fulfill({ status: 500, json: { detail: 'made up' } })
    await expect(usualWindow(page)).toContainText("Couldn't load your choices", { timeout: READY_MS })
    await expect(saveButton(page)).toHaveCount(0)
    answerIt = 'pass'
    await usualWindow(page).getByRole('button', { name: 'Try again' }).click()
    await expect(total(page)).toHaveText('₱12,100')
    await expect(saveButton(page)).toBeEnabled()
  })

  for (const height of [740, 380])
    test(`its buttons stay in view at 360 px at any scroll, ${height} px high`, async ({ page }) => {
      await page.setViewportSize({ width: 360, height })
      // The longest it gets: every list opened, and the words about a failed save.
      const server = await openWindow(page, { settings: settingsWith({ entries: CHOSEN, categories_left_out: [{ category_id: 109, name: 'Hobbies' }] }) })
      for (const list of ['usual-one-offs', 'usual-repeats']) await page.getByTestId(`${list}-more`).click()
      await slider(page).press('ArrowLeft')
      server.answerWith(500)
      await saveButton(page).click()
      await expect(usualWindow(page).getByRole('alert')).toBeVisible()
      const body = page.getByTestId('usual-window-body')
      const inView = (): Promise<string[]> =>
        page.getByTestId('usual-window-foot').getByRole('button').evaluateAll((all) =>
          all.filter((b) => {
            const { left, right, top, bottom } = b.getBoundingClientRect()
            const on = (x: number, y: number) => b.contains(document.elementFromPoint(x, y))
            return left >= 0 && right <= innerWidth && top >= 0 && bottom <= innerHeight && on(left + right >> 1, top + 3) && on(left + right >> 1, bottom - 3)
          }).map((b) => b.textContent!),
        )
      const far = await body.evaluate((e) => e.scrollHeight - e.clientHeight)
      expect(far, 'there is something to scroll').toBeGreaterThan(300)
      for (const part of [0, 0.25, 0.5, 0.75, 1]) {
        await body.evaluate((e, top) => (e.scrollTop = top), far * part)
        expect(await inView(), `scrolled ${part}`).toEqual(['Reset', 'Use this'])
      }
      // The end of it can be read above them, and nothing is wider than the screen.
      const last = await boxOf(page.getByTestId('usual-how').locator('p').last())
      expect(last.y + last.height).toBeLessThanOrEqual((await boxOf(page.getByTestId('usual-window-foot'))).y)
      expect(await body.evaluate((e) => e.scrollWidth - e.clientWidth)).toBe(0)
      // The dark area around the window has nowhere to go.
      expect(await page.locator('.modal-backdrop').evaluate((e) => e.scrollHeight - e.clientHeight)).toBe(0)
      // By keys, what has the focus is never under them.
      await body.evaluate((e) => (e.scrollTop = 0))
      await slider(page).focus()
      for (let i = 0; i < 12; i++) {
        await page.keyboard.press('Tab')
        const hidden = await page.evaluate(() => {
          const box = document.activeElement!.getBoundingClientRect()
          const foot = document.querySelector('[data-testid="usual-window-foot"]')!
          return !foot.contains(document.activeElement) && box.bottom > foot.getBoundingClientRect().top + 1
        })
        expect(hidden, `stop ${i}`).toBe(false)
      }
    })

  test('an amount or a date is never broken over two lines at 360 px', async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 740 })
    await openWindow(page, { settings: settingsWith({ entries: CHOSEN }) })
    for (const list of ['usual-one-offs', 'usual-repeats']) await page.getByTestId(`${list}-more`).click()
    for (const name of [/^Leave out/, /^Count it/, /^Put back/]) await usualWindow(page).getByRole('button', { name }).first().click()
    const broken = await usualWindow(page).locator('[data-testid="row-meta"] span, [data-testid="usual-category-amount"]').evaluateAll((all) =>
      all.filter((e) => e.childElementCount === 0 && /^(about )?₱|^[A-Z][a-z]{2} \d/.test(e.textContent ?? '')).map((e) => {
        const text = document.createRange()
        text.selectNodeContents(e)
        return [e.textContent, new Set([...text.getClientRects()].map((r) => Math.round(r.top))).size] as const
      }))
    expect(broken.length).toBeGreaterThan(30)
    expect(broken.filter(([, lines]) => lines !== 1)).toEqual([])
  })

  test('nothing moves under what is pressed at 360 px', async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 740 })
    await openWindow(page)
    const places = async (): Promise<number[]> => [(await boxOf(page.locator('.slider-track'))).y, (await boxOf(categoryRows(page).nth(2))).y]
    const was = await places()
    await pressCategory(page, 'Dining out')
    await expect(unsure(page)).toHaveText(EXACT)
    expect(await places()).toEqual(was)
    await slider(page).press('Home')
    expect(await places()).toEqual(was)
  })

  test('Adjust is there with the switch, disabled while that is off, and gets the focus back', async ({ page }) => {
    await openChart(page, DATA, windowed())
    const server = await usualServer(page)
    await adjustButton(page).focus()
    await page.keyboard.press('Enter')
    await expect(total(page)).toBeVisible()
    await expect(usualWindow(page)).toContainText('What you tend to spend on top of anything scheduled.')
    await page.keyboard.press('Escape')
    await expect(usualWindow(page)).toHaveCount(0)
    await expect(adjustButton(page)).toBeFocused()
    await press(page)
    await expect(control(page)).not.toBeChecked()
    await expect(adjustButton(page)).toBeDisabled()
    await press(page)
    await expect(adjustButton(page)).toBeEnabled()
    expect(server.sent()).toEqual(['GET', 'PATCH {"mode":"off"}', 'PATCH {"mode":"default"}'])
    // Without figures there is neither.
    await addRoutes(page, [timelineRoute(DATA.timeline)])
    await page.reload()
    await drawn(page)
    await expect(control(page)).toHaveCount(0)
    await expect(adjustButton(page)).toHaveCount(0)
  })

  test('it is about the chosen currency', async ({ page }) => {
    const data = withDollars(DATA, 100, [])
    await openChart(page, data, (t) => estimateOf([FULL(), spends('USD', { everyday_level: 40, one_off_share: 5, categories: [{ kind: 'category', category_id: 101, name: 'Groceries', everyday: 40, one_offs: 5 }] })], [balanceWith(t, 'PHP', (i) => i), balanceWith(t, 'USD', (i) => i / 10)]))
    await usualServer(page)
    await chooseCurrency(page, 'USD')
    await openUsualWindow(page)
    await expect(total(page)).toHaveText('$45')
    await expect(page.getByTestId('usual-category-amount')).toHaveText(['about $45'])
  })
})
