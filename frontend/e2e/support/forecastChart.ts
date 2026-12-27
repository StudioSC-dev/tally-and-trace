// What the Forecast specs read from the chart and the parts around it (STU-991): text boxes, the lines' paths, the days.
import { expect } from '@playwright/test'
import type { Locator, Page } from '@playwright/test'
import { chooseIn } from './select'

/** How long a page may take to first render. */
export const READY_MS = 15_000

export const chart = (page: Page): Locator => page.getByTestId('forecast-chart')
export const drawing = (page: Page): Locator => page.getByTestId('forecast-chart-drawing')
export const balancePlot = (page: Page): Locator => page.getByTestId('chart-balance').locator('svg')
export const line = (page: Page): Locator => page.locator('.chart-line path')
export const dayLine = (page: Page): Locator => page.getByTestId('day-line')
export const spoken = (page: Page): Locator => page.getByTestId('day-line-spoken')
export const items = (page: Page): Locator => page.getByTestId('day-line-item')
/** The button of a period: so many days, or its name. */
export const period = (page: Page, which: number | string): Locator => page.getByRole('button', { name: typeof which === 'number' ? `${which} days` : which, exact: true })
/** Chooses a currency: in its strip, or in the select a phone has in its place. */
export async function chooseCurrency(page: Page, code: string): Promise<void> {
  await page.getByTestId('currency-control').waitFor({ state: 'attached' })
  const select = page.getByTestId('currency-select')
  if (await select.isVisible()) await chooseIn(select, code)
  else await page.getByTestId('currency-control').getByRole('button', { name: code, exact: true }).click()
}
export const HINT = 'Point at the chart, or use the arrow keys, to read any day'
export const TOUCH_HINT = 'Touch the chart to read any day'

export async function drawn(page: Page): Promise<void> {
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

/** `Mar 28, 2026`, as the page writes a date. */
export const longDate = (iso: string): string => new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' }).format(new Date(iso))
/** `Mar 28`, as the chart and the sentence write a date. */
export const shortDate = (iso: string): string => new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' }).format(new Date(iso))
export const peso = (n: number): string => `${n < 0 ? '−' : ''}₱${Math.abs(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`

export interface Box {
  x: number
  y: number
  width: number
  height: number
}
export const boxOf = async (locator: Locator): Promise<Box> => {
  const box = await locator.boundingBox()
  if (!box) throw new Error('it has no box')
  return box
}
export interface Written extends Box {
  text: string
  size: string
}
/** Every matching text with its box and its size. */
export const written = (locator: Locator): Promise<Written[]> =>
  locator.evaluateAll((texts) =>
    texts.map((text) => {
      const { x, y, width, height } = text.getBoundingClientRect()
      return { x, y, width, height, text: text.textContent ?? '', size: getComputedStyle(text).fontSize }
    }),
  )
export const overlaps = (a: Box, b: Box): boolean => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height

/** The amount a step's text stands for: `−₱2.5k` is −2500. */
export function amountOf(text: string): number {
  const [, minus, digits, unit] = /^(−?)₱([\d.]+)([kMBT]?)$/.exec(text) ?? []
  if (digits === undefined) throw new Error(`not a step: ${text}`)
  return (minus ? -1 : 1) * Number(digits) * { '': 1, k: 1e3, M: 1e6, B: 1e9, T: 1e12 }[unit as '' | 'k']
}

/** Reads heights in one plot as amounts, from two of its steps as they are written on the page. */
export async function scaleOf(page: Page, plot: 'chart-balance' | 'chart-bars'): Promise<{ toY: (amount: number) => number; steps: number[] }> {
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

/** The corners of a path, on the page: the scheduled balance's, or another mark's. */
export const corners = (page: Page, mark = '.chart-line path'): Promise<{ x: number; y: number }[]> =>
  // Looked up inside the page, in one step: Recharts puts each mark on the page a second time once its layers are there.
  page.evaluate((selector) => {
    const path = document.querySelector<SVGPathElement>(selector)
    const at = path?.getScreenCTM()
    if (!path || !at) throw new Error('the line is not drawn')
    let x = 0
    let y = 0
    return (path.getAttribute('d') ?? '').split(/(?=[MLHV])/).map((part) => {
      const [a, b] = part.slice(1).replace('Z', '').split(',').map(Number)
      if (part[0] === 'H') x = a
      else if (part[0] === 'V') y = a
      else [x, y] = [a, b]
      return { x: x + at.e, y: y + at.f }
    })
  }, mark)

/** Where day `n` of `count` is, across the page, and how wide the days are together. */
export async function daysAcross(page: Page, count: number): Promise<(n: number) => number> {
  const points = await corners(page)
  const left = points[0].x
  const right = points[points.length - 1].x
  return (n) => left + ((n + 0.5) / count) * (right - left)
}

/** Scrolls to the chart, if any of it is out of sight. */
export const inSight = (page: Page): Promise<void> => chart(page).evaluate((el) => el.scrollIntoView({ block: 'nearest', behavior: 'instant' }))

/** Points at day `n` of `count` with the mouse. */
export async function pointAt(page: Page, n: number, count: number): Promise<void> {
  await inSight(page)
  const box = await boxOf(chart(page))
  await page.mouse.move((await daysAcross(page, count))(n), box.y + 100)
}
