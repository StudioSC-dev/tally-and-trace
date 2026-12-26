// STU-998: on a phone every window but a question is a sheet, held by the bottom of the screen.
// Moves are read from the page's own list and stopped where a test looks at them, so nothing here depends on how fast the
// machine is.
import { expect, test } from '@playwright/test'
import type { Locator, Page } from '@playwright/test'
import type { FullTransaction } from '@tally-trace/shared'
import { endMoves } from './support/add'
import { DIALOGS, RIDE_ID, openCase, openPage, panelOf, pressOutside } from './support/dialogs'
import type { DialogCase } from './support/dialogs'
import { dimOf, frameOf, headOf, sheetMoves } from './support/drag'
import type { SheetMove } from './support/drag'
import { household } from './support/fixtures/household'
import { addRoutes, apiRoute } from './support/mockApi'
import { seekMoves, stopMovesNow } from './support/moves'
import { pressAt } from './support/press'
import { stopClock } from './support/saves'
import { standInView } from './support/seenView'
import { asked, discard, keepEditing } from './support/unsaved'

test.use({ locale: 'en-US', timezoneId: 'Asia/Manila' })

const HEIGHT = 740
const onPhone = (page: Page): Promise<void> => page.setViewportSize({ width: 360, height: HEIGHT })
const caseOf = (name: string): DialogCase => {
  const found = DIALOGS.find((d) => d.name === name)
  if (!found) throw new Error(`no window named ${name}`)
  return found
}
const SHEETS = DIALOGS.filter((d) => d.name !== 'question')
const TOL = 0.5

interface Box {
  left: number
  top: number
  right: number
  bottom: number
  width: number
  height: number
}
const boxOf = (of: Locator): Promise<Box> => of.evaluate((el) => el.getBoundingClientRect().toJSON() as Box)
const closeOf = (panel: Locator): Locator => headOf(panel).getByRole('button', { name: /^(Close\b|Done$)/ })
/** Waits for the file that has the rest of a sheet, which comes after the page. */
const attached = (panel: Locator): Promise<void> => expect.poll(() => panel.evaluate((el) => el.closest<HTMLElement>('.min-h-full')?.style.getPropertyValue('--view') ?? '')).not.toBe('')

/** Scrolls everything in the sheet to its start or its end. */
const scrollAll = (panel: Locator, to: 'top' | 'end'): Promise<void> =>
  panel.evaluate((el, way) => {
    for (const part of [el, ...el.querySelectorAll('*')]) if (part.tagName !== 'TEXTAREA') part.scrollTop = way === 'end' ? part.scrollHeight : 0
  }, to)

/** That `el` is what is at its middle, so nothing is over it and it can be pressed there. */
const isClear = (el: Locator): Promise<boolean> =>
  el.evaluate((one) => {
    const { left, top, width, height } = one.getBoundingClientRect()
    const there = document.elementFromPoint(left + width / 2, top + height / 2)
    return there !== null && one.contains(there)
  })

/** Waits until what was done has been drawn. */
const drawn = (page: Page): Promise<void> => page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))))

async function expectInView(el: Locator, { top, bottom }: { top: number; bottom: number }, what: string): Promise<void> {
  const box = await boxOf(el)
  expect(box.top, `${what}: its top`).toBeGreaterThanOrEqual(top - TOL)
  expect(box.bottom, `${what}: its bottom`).toBeLessThanOrEqual(bottom + TOL)
}

// ─── Place and parts ────────────────────────────────────────────────────────────────────────────

for (const d of DIALOGS) {
  test(`every window is a sheet: ${d.name}`, async ({ page }) => {
    await page.setViewportSize({ width: 360, height: HEIGHT })
    await d.ready(page)
    const panel = await openCase(page, d)
    for (const width of [360, 767]) {
      await page.setViewportSize({ width, height: HEIGHT })
      await endMoves(page)
      const box = await boxOf(frameOf(panel))
      if (d.name === 'question') {
        expect(Math.abs(box.left - (width - box.right)), 'a question is in the middle').toBeLessThanOrEqual(1)
        expect(Math.abs(box.top - (HEIGHT - box.bottom)), 'a question is in the middle').toBeLessThanOrEqual(1)
        continue
      }
      expect({ left: box.left, right: box.right, bottom: box.bottom }, `at the bottom, as wide as the screen, at ${width}px`).toEqual({ left: 0, right: width, bottom: HEIGHT })
      expect(box.height, 'at most 92% of the height').toBeLessThanOrEqual(HEIGHT * 0.92 + TOL)
      const inner = await boxOf(panel)
      expect([inner.left, inner.right, inner.top, inner.bottom], 'the panel fills it').toEqual([box.left, box.right, box.top, box.bottom])
      const handle = await boxOf(headOf(panel).locator('.sheet-handle'))
      expect(handle.height, 'the handle').toBe(44)
      expect(handle.top - box.top, 'the handle is at the top').toBeLessThanOrEqual(1)
      await expect(headOf(panel).locator('.sheet-handle')).toHaveAttribute('aria-hidden', 'true')
    }
  })
}

for (const d of SHEETS) {
  test(`close is always there: ${d.name}`, async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 560 })
    await d.ready(page)
    for (const at of ['top', 'end'] as const) {
      const panel = await openCase(page, d)
      await endMoves(page)
      await expect(closeOf(panel), 'one button closes it').toHaveCount(1)
      const box = await boxOf(frameOf(panel))
      // The last control, as far as what scrolls goes.
      const last = panel.locator('button, a[href], input, select, textarea').filter({ visible: true }).last()
      await scrollAll(panel, 'end')
      await expectInView(last, box, 'the last control')
      await scrollAll(panel, at)
      const close = await boxOf(closeOf(panel))
      await expectInView(closeOf(panel), box, `the button to close, at the ${at}`)
      expect(Math.min(close.width, close.height), 'its size').toBeGreaterThanOrEqual(44)
      expect(await isClear(closeOf(panel)), 'nothing is over it').toBe(true)
      await closeOf(panel).click()
      await expect(panel).toHaveCount(0)
      if (d.returns) await d.ready(page)
    }
  })
}

/** The windows that can't be closed while they save, and what saves each. */
const SAVES: Record<string, (panel: Locator) => Locator> = {
  'closing day': (panel) => panel.getByRole('button', { name: 'Change closing day' }),
  'statement dates': (panel) => panel.getByRole('button', { name: 'Save dates' }),
  'statement minimum': (panel) => panel.getByTestId('card-minimum-save'),
  'loan payment': (panel) => panel.getByTestId('loan-payment-save'),
  'quick balances': (panel) => panel.getByRole('button', { name: 'Save', exact: true }),
  'usual spending': (panel) => panel.getByRole('button', { name: 'Use this' }),
}

/** Opens a window and saves it, with the reply held. What it returns lets that go. */
async function openBusy(page: Page, d: DialogCase): Promise<{ panel: Locator; reply: () => void }> {
  let reply: () => void = () => undefined
  const held = new Promise<void>((resolve) => (reply = resolve))
  await d.ready(page)
  const panel = await openCase(page, d)
  await d.change?.(panel)
  await expect(SAVES[d.name](panel)).toBeEnabled()
  await page.route('**/api/v1/**', async (route) => {
    if (route.request().method() !== 'GET') await held
    return route.fallback().catch(() => undefined)
  })
  await SAVES[d.name](panel).click()
  return { panel, reply }
}

for (const name of Object.keys(SAVES)) {
  test(`close is always there: disabled while ${name} saves`, async ({ page }) => {
    await page.setViewportSize({ width: 360, height: HEIGHT })
    const { panel, reply } = await openBusy(page, caseOf(name))
    await expect(closeOf(panel)).toBeDisabled()
    await page.keyboard.press('Escape')
    await expect(panel).toBeVisible()
    reply()
    await expect(panel).toHaveCount(0)
  })
}

for (const [name, fields] of [['recurring entry form', 10], ['mark paid', 2], ['transaction form', 3]] as const) {
  test(`above the keyboard: ${name}`, async ({ page }) => {
    await page.setViewportSize({ width: 360, height: HEIGHT })
    const show = await standInView(page, { height: HEIGHT, offsetTop: 0 })
    const d = caseOf(name)
    await d.ready(page)
    const panel = await openCase(page, d)
    await attached(panel)
    await endMoves(page)
    const inputs = panel.locator('input:not([type="hidden"]), select, textarea').filter({ visible: true })
    const count = await inputs.count()
    expect(count, 'enough fields to try').toBeGreaterThanOrEqual(fields)
    for (const view of [{ height: 360, offsetTop: 0 }, { height: 360, offsetTop: 80 }]) {
      const seen = { top: view.offsetTop, bottom: view.offsetTop + view.height }
      const check = async (field: Locator, when: string): Promise<void> => {
        await expectInView(headOf(panel), seen, `the head, ${when}`)
        await expectInView(field, { top: (await boxOf(headOf(panel))).bottom, bottom: seen.bottom }, `the field, ${when}`)
        expect((await boxOf(frameOf(panel))).height, 'at most 92% of what is seen').toBeLessThanOrEqual(view.height * 0.92 + TOL)
      }
      for (let i = 0; i < count; i += 1) {
        const field = inputs.nth(i)
        await show({ height: HEIGHT, offsetTop: 0 })
        await field.focus()
        await show(view)
        await check(field, `focused before, field ${i + 1}`)
        await scrollAll(panel, i % 2 === 0 ? 'top' : 'end')
        await inputs.nth((i + 1) % count).focus()
        await check(inputs.nth((i + 1) % count), `focused after, field ${i + 1}`)
      }
    }
  })
}

/** Makes `count` changes on Activity that are refused, so that a toast of each stays. */
async function refuse(page: Page, count: number): Promise<void> {
  await openPage(page, '/transactions', 'Activity')
  let answer: () => void = () => undefined
  const held = new Promise<void>((resolve) => (answer = resolve))
  await page.route(/\/transactions\/\d+$/, async (route) => {
    if (route.request().method() !== 'PUT') return route.fallback()
    // Once the last form has closed, so that the refusals are the toasts' to tell.
    await held
    return route.fulfill({ status: 422, json: { detail: 'Made-up refusal' } })
  })
  const rows = ['Puregold weekly groceries', 'Lunch, Kanto Freestyle', 'Mercury Drug', 'Meralco February bill', 'Netflix Standard', 'Dinner, Manam'].slice(0, count)
  const editor = page.locator('.entry-overlay')
  for (const name of rows) {
    await page.locator('[data-transaction-id]').filter({ hasText: name }).first().getByTestId('row-open').click()
    await page.getByRole('button', { name: 'Edit transaction', exact: true }).click()
    await editor.locator('#transaction-amount').fill('1000')
    await editor.getByRole('button', { name: 'Save', exact: true }).click()
    await page.keyboard.press('Escape')
    await expect(editor).toHaveCount(0)
  }
  answer()
  await expect(page.locator('[data-testid="save-toast"][data-state="failed"]')).toHaveCount(Math.min(4, count))
}

/** How high the sheet stands, and how much there is to scroll in it, its empty end included. */
const sizeOf = (panel: Locator): Promise<number[]> => panel.evaluate((el) => [el.getBoundingClientRect().top, el.clientHeight, el.scrollHeight])

for (const [count, stack] of [[1, 'one toast'], [6, 'a folded stack']] as const) {
  test(`toasts over a sheet: ${stack}`, async ({ page }) => {
    test.slow()
    await onPhone(page)
    await refuse(page, count)
    const toasts = page.getByTestId('toast-stack')
    await expect(toasts.locator('[data-toast-key]')).toHaveCount(Math.min(4, count))
    await expect(page.getByTestId('toast-more')).toHaveCount(count > 4 ? 1 : 0)
    for (const name of ['tag form', 'recurring entry form', 'activity filters']) {
      const d = caseOf(name)
      // The device keeps what was refused, so the toasts are there on every page.
      await d.ready(page)
      await expect(toasts).toBeVisible()
      const panel = await openCase(page, d)
      await attached(panel)
      await endMoves(page)
      await scrollAll(panel, 'end')
      const last = panel.getByRole('button').filter({ visible: true }).last()
      await expectInView(last, { top: (await boxOf(headOf(panel))).bottom, bottom: (await boxOf(toasts)).top }, `${name}: the last button`)
      expect(await isClear(last)).toBe(true)
      if (count > 4 && name === 'tag form') {
        // The rest of them come over the sheet, whose room is that of the folded ones.
        const before = await sizeOf(panel)
        await page.getByTestId('toast-more').click()
        await expect(toasts.locator('[data-toast-key]')).toHaveCount(count)
        expect(await sizeOf(panel), 'unfolded, the sheet keeps its place and its room').toEqual(before)
        // The button that unfolds them went with the focus, which is on the first field again.
        await scrollAll(panel, 'end')
      }
      await last.click()
      await expect(panel).toHaveCount(0)
    }
    // And when they really go.
    const d = caseOf('tag form')
    await d.ready(page)
    const panel = await openCase(page, d)
    await attached(panel)
    await endMoves(page)
    const last = panel.getByRole('button').filter({ visible: true }).last()
    const before = await sizeOf(panel)
    for (let left = count; left > 0; left -= 1) await toasts.getByRole('button', { name: 'Discard' }).last().click()
    await expect(toasts).toHaveCount(0)
    expect(await sizeOf(panel), 'the room stays when they go').toEqual(before)
    await scrollAll(panel, 'end')
    await last.click()
    await expect(panel).toHaveCount(0)
  })
}

// ─── Turning the phone ──────────────────────────────────────────────────────────────────────────

/** Where a window stands when it is opened at each width, over the middle or the edge that it has there. */
async function placesOf(page: Page, d: DialogCase, widths: readonly number[]): Promise<Record<number, Box>> {
  const places: Record<number, Box> = {}
  for (const width of widths) {
    await page.setViewportSize({ width, height: HEIGHT })
    const panel = await openCase(page, d)
    if (width < 768) await attached(panel)
    await endMoves(page)
    places[width] = await boxOf(frameOf(panel))
    await page.keyboard.press('Escape')
    await expect(panel).toHaveCount(0)
    await endMoves(page)
  }
  return places
}

for (const name of ['transaction form', 'tag form', 'mark paid']) {
  test(`turning the phone: ${name}`, async ({ page }) => {
    const turn = (width: number): Promise<void> => page.setViewportSize({ width, height: HEIGHT })
    await turn(767)
    const d = caseOf(name)
    await d.ready(page)
    const places = await placesOf(page, d, [768, 767, 360])
    expect(places[767].bottom).toBe(HEIGHT)
    expect(places[768], 'no sheet from 768px').not.toMatchObject({ left: 0, right: 768 })
    await turn(767)
    const panel = await openCase(page, d)
    await attached(panel)
    await endMoves(page)
    /** On the first frame that is drawn at the new width. */
    const placed = async (width: number): Promise<void> => {
      await drawn(page)
      expect(await boxOf(frameOf(panel)), `the place it has at ${width}px`).toEqual(places[width])
      expect(await sheetMoves(page), 'at once').toEqual([])
    }
    const field = name === 'mark paid' ? panel.getByTestId('mark-paid-date') : d.form!.text(panel)
    const typed = name === 'mark paid' ? '2026-03-07' : 'Typed before'
    await field.fill(typed)
    for (const width of [768, 767]) {
      await turn(width)
      await placed(width)
      await expect(field).toHaveValue(typed)
      await expect(field).toBeFocused()
    }

    await page.keyboard.press('Escape')
    await asked(page)
    for (const width of [768, 767]) {
      await turn(width)
      await asked(page)
      await placed(width)
    }
    await keepEditing(page)
    await expect(field).toHaveValue(typed)
    await expect(field).toBeFocused()
  })
}

test('turning the phone: before the browser says what is seen', async ({ page }) => {
  // The stand-in says nothing by itself, and what it said last was for a keyboard.
  const turn = (width: number): Promise<void> => page.setViewportSize({ width, height: HEIGHT })
  await turn(768)
  const show = await standInView(page, { height: HEIGHT, offsetTop: 0 })
  const d = caseOf('tag form')
  await d.ready(page)
  const panel = await openCase(page, d)
  await endMoves(page)
  const place = await boxOf(frameOf(panel))
  await show({ height: 420, offsetTop: 40 })
  await drawn(page)
  expect(await boxOf(frameOf(panel)), 'no sheet').toEqual(place)
  await turn(767)
  await attached(panel)
  await drawn(page)
  expect((await boxOf(frameOf(panel))).bottom, 'over the keyboard').toBe(460)
  await turn(768)
  await drawn(page)
  expect(await boxOf(frameOf(panel)), 'the place it had').toEqual(place)
})

// ─── Opening and closing ────────────────────────────────────────────────────────────────────────

const STANDARD = 'cubic-bezier(0.3, 0, 0.2, 1)'
const DIM = 0.6
/** The dim of the window that the panel is in. */
const dimBehind = (panel: Locator): Locator => panel.locator('xpath=ancestor::*[contains(@class, "modal-backdrop")]')
const picture = (page: Page): Locator => page.locator('[data-form-picture]')
const kinds = (moves: SheetMove[]): [string, number, string][] => moves.map(({ on, ms, easing }) => [on, ms, easing])
const topOf = async (panel: Locator): Promise<number> => (await boxOf(frameOf(panel))).top
/** How far down a move goes, from its first frame to its last, in px. */
const downBy = ({ frames }: SheetMove): number[] => frames.map(({ translate }) => Number(/^\S+ ([-\d.]+)px$/.exec(translate)?.[1] ?? 0))

async function openStopped(page: Page, name: string): Promise<{ d: DialogCase; panel: Locator }> {
  await onPhone(page)
  const d = caseOf(name)
  await d.ready(page)
  await endMoves(page)
  await stopMovesNow(page)
  return { d, panel: await openCase(page, d) }
}

/** It is at the first frame of its way up, with its dim. Puts it in its place, and gives where that is. */
async function expectUp(page: Page, panel: Locator): Promise<number> {
  expect(kinds(await sheetMoves(page))).toEqual([['sheet', 480, STANDARD], ['dim', 480, STANDARD]])
  expect(await topOf(panel), 'from below the screen').toBeCloseTo(HEIGHT, 0)
  expect(await dimOf(dimBehind(panel))).toBe(0)
  await seekMoves(page, 200)
  const [midway, dim] = [await topOf(panel), await dimOf(dimBehind(panel))]
  await endMoves(page)
  const top = await topOf(panel)
  expect(midway).toBeGreaterThan(top)
  expect(midway).toBeLessThan(HEIGHT)
  expect(dim).toBeGreaterThan(0)
  expect(dim).toBeLessThan(DIM)
  expect((await boxOf(frameOf(panel))).bottom).toBeCloseTo(HEIGHT, 0)
  expect(await dimOf(dimBehind(panel))).toBeCloseTo(DIM, 2)
  expect(await frameOf(panel).evaluate((el) => [getComputedStyle(el).translate, getComputedStyle(el).transform]), 'at rest nothing moves it').toEqual(['none', 'none'])
  return top
}

/** A picture of it, where it was, is at the first frame of its way down. */
async function expectDown(page: Page, from: number): Promise<void> {
  await expect(picture(page)).toHaveCount(1)
  const moves = await sheetMoves(page)
  expect(kinds(moves)).toEqual([['picture dim', 400, STANDARD], ['picture', 400, STANDARD]])
  const card = picture(page).locator('> *')
  expect((await boxOf(card)).top, 'from where it was').toBeCloseTo(from, 0)
  expect(moves[1].frames.map(({ opacity }) => opacity), 'it does not fade').toEqual(['1', '1'])
  expect(downBy(moves[1])[0]).toBe(0)
  expect(from + downBy(moves[1])[1], 'until it is out of the screen').toBeCloseTo(HEIGHT, 0)
  await seekMoves(page, 200)
  expect((await boxOf(card)).top).toBeGreaterThan(from)
  expect(await dimOf(picture(page))).toBeLessThan(DIM)
  await endMoves(page)
  await expect(picture(page)).toHaveCount(0)
}

/** Every way to close a window but a change of page, and what comes before it. */
const CLOSINGS: readonly { how: string; name: string; first?: (panel: Locator) => Promise<void>; close: (page: Page, panel: Locator) => Promise<void> }[] = [
  { how: 'its button at the top', name: 'transaction actions', close: (_, panel) => closeOf(panel).click() },
  { how: 'Escape', name: 'activity filters', close: (page) => page.keyboard.press('Escape') },
  { how: 'a press outside', name: 'spending breakdown', close: (page) => pressOutside(page) },
  { how: 'Cancel', name: 'mark paid', close: (_, panel) => panel.getByRole('button', { name: 'Cancel', exact: true }).click() },
  { how: 'a save', name: 'quick balances', first: (panel) => caseOf('quick balances').change!(panel), close: (_, panel) => panel.getByRole('button', { name: 'Save', exact: true }).click() },
  { how: 'Discard changes', name: 'tag form', first: (panel) => caseOf('tag form').form!.text(panel).fill('Typed'), close: async (page, panel) => {
    await closeOf(panel).click()
    await discard(page)
  } },
]
for (const { how, name, first, close } of CLOSINGS) {
  test(`opens and closes: by ${how}`, async ({ page }) => {
    const { panel } = await openStopped(page, name)
    await expectUp(page, panel)
    await first?.(panel)
    const top = await topOf(panel)
    await close(page, panel)
    await expect(panel).toHaveCount(0)
    await expectDown(page, top)
  })
}

test('opens and closes: one that is on its way up goes down from there', async ({ page }) => {
  const { panel } = await openStopped(page, 'transaction actions')
  await seekMoves(page, 200)
  const [from, dim] = [await topOf(panel), await dimOf(dimBehind(panel))]
  await page.keyboard.press('Escape')
  await expect(panel).toHaveCount(0)
  expect(await dimOf(picture(page))).toBeCloseTo(dim, 2)
  await expectDown(page, from)
})

test('opens and closes: the entry form', async ({ page }) => {
  const IN_AND_OUT = 'cubic-bezier(0.4, 0, 0.2, 1)'
  const { panel } = await openStopped(page, 'transaction form')
  const up = await sheetMoves(page)
  expect(kinds(up)).toEqual([['sheet', 400, IN_AND_OUT], ['fade', 400, IN_AND_OUT], ['dim', 300, IN_AND_OUT]])
  expect(downBy(up[0])).toEqual([40, 0])
  await endMoves(page)
  await attached(panel)
  await closeOf(panel).click()
  await expect(panel).toHaveCount(0)
  const down = await sheetMoves(page)
  expect(kinds(down)).toEqual([['picture dim', 300, IN_AND_OUT], ['picture', 400, IN_AND_OUT]])
  expect(downBy(down[1])).toEqual([0, 40])
  expect(down[1].frames.map(({ opacity }) => opacity)).toEqual(['1', '0'])
  await endMoves(page)
  await expect(picture(page)).toHaveCount(0)
})

test('opens and closes: not yet shown', async ({ page }) => {
  // The closing-day step is open while it looks for what would change, and shows once that takes long.
  await onPhone(page)
  await page.clock.install()
  const d = caseOf('closing day')
  await d.ready(page)
  await endMoves(page)
  await stopMovesNow(page)
  await page.route(/\/closing-day$/, () => undefined)
  await stopClock(page)
  const step = page.locator(d.overlay)
  for (const shows of [false, true]) {
    await d.opener(page).click()
    await expect(step).toHaveCount(1)
    await expect(step).toHaveCSS('visibility', 'hidden')
    expect(await sheetMoves(page)).toEqual([])
    if (shows) {
      await page.clock.runFor(2000)
      await expect(step).toHaveCSS('visibility', 'visible')
      expect(kinds(await sheetMoves(page))).toEqual([['sheet', 480, STANDARD], ['dim', 480, STANDARD]])
      continue
    }
    await page.keyboard.press('Escape')
    await expect(step).toHaveCount(0)
    await expect(picture(page), 'it leaves no picture').toHaveCount(0)
    expect(await sheetMoves(page)).toEqual([])
  }
})

test('never blocks', async ({ page }) => {
  const { d, panel } = await openStopped(page, 'transaction actions')
  // On its way up it takes a press and typing.
  await seekMoves(page, 100)
  await panel.getByTestId('receipt-file').setInputFiles({ name: 'slip.png', mimeType: 'image/png', buffer: Buffer.from('made up') })
  await expect(panel.getByTestId('upload-receipt')).toBeEnabled()
  await closeOf(panel).click()
  await discard(page)
  await expect(panel).toHaveCount(0)

  // The picture is still leaving.
  await seekMoves(page, 120)
  await expect(picture(page)).toHaveCount(1)
  await expect(picture(page)).toHaveAttribute('inert', '')
  await expect(picture(page)).toHaveAttribute('aria-hidden', 'true')
  await expect(d.opener(page), 'the focus is back').toBeFocused()
  const search = page.getByRole('searchbox').or(page.getByPlaceholder(/search/i)).first()
  await search.click()
  await search.pressSequentially('Grab')
  await expect(search).toHaveValue('Grab')
  await expect(picture(page)).toHaveCount(1)

  // Another one starts from where the picture is.
  const card = picture(page).locator('> *')
  const [from, dim] = [(await boxOf(card)).top, await dimOf(picture(page))]
  await caseOf('activity filters').opener(page).click()
  const filters = panelOf(page, caseOf('activity filters'))
  await expect(filters).toBeVisible()
  await expect(picture(page)).toHaveCount(0)
  expect(Math.abs((await topOf(filters)) - from)).toBeLessThanOrEqual(1)
  expect(await dimOf(dimBehind(filters))).toBeCloseTo(dim, 2)
  await endMoves(page)
  expect((await boxOf(frameOf(filters))).bottom).toBeCloseTo(HEIGHT, 0)
  await page.keyboard.press('Escape')
  await expect(filters).toHaveCount(0)

  // Ten times in a row, none of which waits for the last.
  for (let press = 0; press < 10; press += 1) {
    await caseOf('activity filters').opener(page).evaluate((el: HTMLElement) => el.click())
    await expect(filters).toHaveCount(1)
    await page.keyboard.press('Escape')
    await expect(filters).toHaveCount(0)
    expect(await picture(page).count()).toBeLessThanOrEqual(1)
  }
  await endMoves(page)
  await expect(picture(page)).toHaveCount(0)
})

test('never blocks: typing while it comes up', async ({ page }) => {
  const { d, panel } = await openStopped(page, 'tag form')
  await seekMoves(page, 260)
  const field = d.form!.text(panel)
  await field.click()
  await page.keyboard.type('Bills')
  await expect(field).toHaveValue('Bills')
  expect(kinds(await sheetMoves(page)), 'it is still on its way').toHaveLength(2)
})

test('never blocks: a press held while it comes up', async ({ page }) => {
  const { panel } = await openStopped(page, 'transaction actions')
  await attached(panel)
  await seekMoves(page, 200)
  const close = closeOf(panel)
  const before = await boxOf(close)
  expect((await boxOf(frameOf(panel))).bottom, 'it is still on its way').toBeGreaterThan(HEIGHT + 10)
  await page.mouse.move(before.left + before.width / 2, before.top + before.height / 2)
  await page.mouse.down()
  await drawn(page)
  const after = await boxOf(close)
  expect([Math.abs(after.left - before.left), Math.abs(after.top - before.top)].every((by) => by < 1), 'it stays under the press').toBe(true)
  await page.mouse.up()
  await expect(panel, 'the press counts').toHaveCount(0)
})

test('never blocks: the second press of a double one on a sheet that is coming up', async ({ page }) => {
  await onPhone(page)
  await page.clock.install()
  const d = caseOf('activity filters')
  await d.ready(page)
  await stopMovesNow(page)
  // Its place on the page is where a choice of the sheet will be.
  const panel = await openCase(page, d)
  await attached(panel)
  await endMoves(page)
  const choice = panel.getByRole('button', { name: 'Expense', exact: true }).or(panel.getByRole('radio', { name: 'Expense', exact: true })).first()
  const { left, top, width, height } = await boxOf(choice)
  const at = { x: left + width / 2, y: top + height / 2 }
  const looks = (): Promise<string | null> => choice.getAttribute('aria-pressed')
  const before = await looks()
  await closeOf(panel).click()
  await expect(panel).toHaveCount(0)
  await endMoves(page)
  await stopClock(page)
  // The opener is brought under the finger.
  await d.opener(page).evaluate((el, { x, y }) => {
    const box = el.getBoundingClientRect()
    Object.assign((el as HTMLElement).style, { position: 'relative', zIndex: '50', left: `${x - box.left - box.width / 2}px`, top: `${y - box.top - box.height / 2}px` })
  }, at)
  await pressAt(page, 'mouse', at)
  await expect(panel).toHaveCount(1)
  await seekMoves(page, 479)
  await pressAt(page, 'mouse', at)
  expect(await looks(), 'the second does nothing').toBe(before)
  await page.clock.runFor(499)
  await pressAt(page, 'mouse', at)
  expect(await looks(), 'nor does one just within the time').toBe(before)
  // Another place is another press, however soon.
  await page.clock.runFor(1)
  await pressAt(page, 'mouse', at)
  expect(await looks(), 'and the next one counts').not.toBe(before)
})

test('one after another: in the place of another', async ({ page }) => {
  const { panel } = await openStopped(page, 'transaction actions')
  await endMoves(page)
  // Read in the same moment, before anything is drawn.
  const dims = await panel.getByRole('button', { name: 'Edit transaction' }).evaluate((button: HTMLElement) => {
    const colours: string[] = [getComputedStyle(document.querySelector('.modal-backdrop')!).backgroundColor]
    button.click()
    const over = document.querySelector('.modal-backdrop')
    colours.push(over ? getComputedStyle(over).backgroundColor : 'none')
    return colours
  })
  expect(dims[1], 'the dim stays').toBe(dims[0])
  const form = page.locator('.entry-overlay')
  await expect(form.getByRole('heading', { name: 'Edit entry' })).toBeVisible()
  expect(await sheetMoves(page)).toEqual([])
  await expect(picture(page)).toHaveCount(0)
  expect(await dimOf(form)).toBeCloseTo(DIM, 2)
  expect((await boxOf(form.locator('.sheet-frame'))).bottom).toBeCloseTo(HEIGHT, 0)
})

test('one after another: a sheet in the place of a lower or higher one', async ({ page }) => {
  // Change date takes the place of the details it is opened from.
  await onPhone(page)
  const d = caseOf('change date')
  await d.ready(page)
  await d.menu!(page).click()
  await endMoves(page)
  await stopMovesNow(page)
  const count = page.locator('.modal-backdrop')
  await expect(count).toHaveCount(1)
  await d.opener(page).click()
  const panel = panelOf(page, d)
  await expect(panel).toBeVisible()
  await expect(count, 'the details are gone').toHaveCount(1)
  expect(await sheetMoves(page)).toEqual([])
  await expect(picture(page)).toHaveCount(0)
  expect(await dimOf(dimBehind(panel))).toBeCloseTo(DIM, 2)
  expect((await boxOf(frameOf(panel))).bottom).toBeCloseTo(HEIGHT, 0)
})

test('one after another: over another', async ({ page }) => {
  const { panel } = await openStopped(page, 'closing day')
  const lower = page.locator('.modal-backdrop').first()
  const form = lower.locator('.sheet-frame').first()
  const before = await boxOf(form)
  expect(kinds(await sheetMoves(page)), 'one sheet moves').toEqual([['sheet', 480, STANDARD], ['dim', 480, STANDARD]])
  expect(await topOf(panel)).toBeCloseTo(HEIGHT, 0)
  await endMoves(page)
  expect(await boxOf(form), 'the one under it stays').toEqual(before)
  await closeOf(panel).click()
  await expect(panel).toHaveCount(0)
  await expect(picture(page)).toHaveCount(1)
  expect(await boxOf(form)).toEqual(before)
  // It can be used while the other one is still leaving.
  const name = lower.locator('input[type="text"]').first()
  await name.fill('Another name')
  await expect(name).toHaveValue('Another name')
  await endMoves(page)
  await expect(picture(page)).toHaveCount(0)
})

test('one after another: with the page, and gone with it', async ({ page }) => {
  await onPhone(page)
  await page.addInitScript(() => {
    const seen = { moves: 0, pictures: 0 }
    Object.assign(window, { __seen: seen })
    const animate = Element.prototype.animate
    Element.prototype.animate = function (...args) {
      if (this.matches('.sheet-overlay, .sheet-overlay *, [data-form-picture], [data-form-picture] *')) seen.moves += 1
      return animate.apply(this, args)
    }
    const look = (): void => {
      seen.pictures += document.querySelectorAll('[data-form-picture]').length
      requestAnimationFrame(look)
    }
    look()
  })
  const seen = (): Promise<unknown> => page.evaluate(() => (window as unknown as { __seen: unknown }).__seen)
  await openPage(page, '/', 'Home')
  // One that can't be changed opens its details.
  const ride = household.transactions.find((t) => t.id === RIDE_ID) as FullTransaction
  await addRoutes(page, [apiRoute<FullTransaction>('GET', `/transactions/${RIDE_ID}`, { ...ride, permissions: { ...ride.permissions, can_edit: false } })])
  await page.goto(`/transactions?edit=${RIDE_ID}`)
  const details = page.getByTestId('transaction-details')
  await expect(details).toBeVisible()
  expect((await boxOf(frameOf(details))).bottom).toBeCloseTo(HEIGHT, 0)
  expect(await seen(), 'it is just there').toEqual({ moves: 0, pictures: 0 })

  // Left by a change of page.
  await page.getByRole('link', { name: 'Plans', exact: true }).filter({ visible: true }).first().evaluate((el: HTMLElement) => el.click())
  await expect(page.getByRole('heading', { level: 1, name: 'Plans' })).toBeVisible()
  await expect(details).toHaveCount(0)
  await page.waitForLoadState('networkidle')
  expect(await seen(), 'it is just gone').toEqual({ moves: 0, pictures: 0 })
})

// ─── A press that is held ───────────────────────────────────────────────────────────────────────

/** What can happen by itself while a button of a sheet is held down: a toast takes room at its end, and a keyboard takes its foot. */
const MEANWHILE = ['a toast comes', 'the keyboard comes'] as const

/** Saves a change of an entry, whose answer waits, and comes back to the page. Gives what refuses it. */
async function saveWaits(page: Page): Promise<() => Promise<void>> {
  let refuseIt: () => void = () => undefined
  const held = new Promise<void>((go) => (refuseIt = go))
  await page.route(/\/transactions\/\d+$/, async (route) => {
    if (route.request().method() !== 'PUT') return route.fallback()
    await held
    return route.fulfill({ status: 422, json: { detail: 'Made-up refusal' } })
  })
  await page.getByRole('link', { name: 'Activity', exact: true }).filter({ visible: true }).click()
  await page.locator('[data-transaction-id]').filter({ hasText: 'Puregold weekly groceries' }).first().getByTestId('row-open').click()
  await page.getByRole('button', { name: 'Edit transaction', exact: true }).click()
  const editor = page.locator('.entry-overlay')
  await editor.locator('#transaction-amount').fill('1000')
  const sent = page.waitForRequest((request) => request.method() === 'PUT')
  await editor.getByRole('button', { name: 'Save', exact: true }).click()
  await sent
  await page.keyboard.press('Escape')
  await expect(editor).toHaveCount(0)
  await page.goBack()
  return async () => {
    refuseIt()
    await expect(page.locator('[data-testid="save-toast"][data-state="failed"]')).toHaveCount(1)
  }
}

for (const name of ['recurring entry form', 'mark paid']) {
  for (const what of MEANWHILE) {
    test(`a press held on a sheet: ${name}, ${what}`, async ({ page }) => {
      await onPhone(page)
      const show = await standInView(page, { height: HEIGHT, offsetTop: 0 })
      const d = caseOf(name)
      await d.ready(page)
      const late = what === 'a toast comes' ? await saveWaits(page) : (): Promise<void> => show({ height: 420, offsetTop: 0 })
      if (d.menu) await d.menu(page).click()
      await d.opener(page).click()
      const panel = panelOf(page, d)
      await attached(panel)
      await endMoves(page)
      const button = panel.getByRole('button', { name: 'Cancel', exact: true })
      await button.scrollIntoViewIfNeeded()
      const before = await boxOf(button)
      await page.mouse.move(before.left + before.width - 4, before.top + before.height - 4)
      await page.mouse.down()
      await late()
      await drawn(page)
      // What is scrolled goes by whole pixels.
      expect(Math.abs((await boxOf(button)).top - before.top), 'it stays under the press').toBeLessThan(1)
      await page.mouse.up()
      await expect(panel, 'the press counts').toHaveCount(0)
    })
  }
}
