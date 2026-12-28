// STU-998: on a phone every window but a question is a sheet, held by the bottom of the screen and pulled down to close.
// Moves are read from the page's own list and stopped where a test looks at them, so nothing here depends on how fast the
// machine is. The rule for how far and how fast is in src/utils/sheetDrag.test.ts.
import { expect, test } from '@playwright/test'
import type { Locator, Page } from '@playwright/test'
import type { FullTransaction } from '@tally-trace/shared'
import { accountListOf, accountTrigger } from './support/accountSelect'
import { endMoves } from './support/add'
import { DIALOGS, RIDE_ID, openCase, openPage, panelOf, pressOutside, withChoice } from './support/dialogs'
import type { DialogCase } from './support/dialogs'
import { dimOf, fingers, frameOf, headOf, holdOf, pull, sheetMoves } from './support/drag'
import type { SheetMove } from './support/drag'
import { household } from './support/fixtures/household'
import { addRoutes, apiRoute } from './support/mockApi'
import { seekMoves, stopMovesNow } from './support/moves'
import { endDoublePress, pressAt } from './support/press'
import { stopClock } from './support/saves'
import { standInView } from './support/seenView'
import { FIELD } from './support/select'
import { asked, discard, keepEditing, question } from './support/unsaved'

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

/**
 * Waits until a window that was a sheet stands where it does from 768px. The browser says that the width has changed a moment
 * after it has, and until then the window keeps the height it was held at as a sheet.
 */
const letGo = async (page: Page, panel: Locator): Promise<void> => {
  await expect.poll(() => panel.evaluate((el) => el.closest<HTMLElement>('.min-h-full')?.style.height)).toBe('')
  await drawn(page)
}

/** Waits for what the window reads as it opens: until it is here the window is lower. */
const loaded = (panel: Locator): Promise<void> => expect(panel.locator('[role="status"][aria-label^="Loading"], [role="status"]:has-text("Loading")')).toHaveCount(0)

/** Loses that file as the page asks for it, and keeps it from a window that asks again until it is let go of. Call it before the page opens. */
async function holdFile(page: Page): Promise<{ asked: () => number; letCome: () => void }> {
  let [asked, letCome] = [0, (): void => undefined]
  const held = new Promise<void>((go) => (letCome = go))
  await page.route(/\/assets\/sheet-[^/]+\.js$/, async (route) => {
    asked += 1
    if (asked === 1) return route.abort()
    await held
    return route.fallback()
  })
  return { asked: () => asked, letCome }
}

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
    await loaded(panel)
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
      await loaded(panel)
      await endMoves(page)
      await expect(closeOf(panel), 'one button closes it').toHaveCount(1)
      const box = await boxOf(frameOf(panel))
      // The last control, as far as what scrolls goes.
      const last = panel.locator(`button, a[href], input, ${FIELD}, textarea`).filter({ visible: true }).last()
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

for (const [name, fields] of [['recurring entry form', 10], ['mark paid', 3], ['transaction form', 3]] as const) {
  test(`above the keyboard: ${name}`, async ({ page }) => {
    await page.setViewportSize({ width: 360, height: HEIGHT })
    const show = await standInView(page, { height: HEIGHT, offsetTop: 0 })
    const d = caseOf(name)
    await d.ready(page)
    const panel = await openCase(page, d)
    await attached(panel)
    await endMoves(page)
    const inputs = panel.locator(`input:not([type="hidden"]), ${FIELD}, textarea`).filter({ visible: true })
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

    // In the middle of a drag, far enough to close.
    const finger = await pull(page, panel, 160)
    await expect.poll(async () => (await boxOf(frameOf(panel))).top - places[767].top).toBeGreaterThan(150)
    await turn(768)
    await placed(768)
    await finger.up()
    await expect(question(page)).toHaveCount(0)
    await expect(panel).toBeVisible()
    await turn(767)
    await placed(767)
    await expect(field).toHaveValue(typed)
    await expect(field).toBeFocused()
  })
}

for (const d of SHEETS) {
  test(`turning the phone: Close keeps focus, ${d.name}`, async ({ page }) => {
    const turn = (width: number): Promise<void> => page.setViewportSize({ width, height: HEIGHT })
    await turn(767)
    await d.ready(page)
    const panel = await openCase(page, d)
    await loaded(panel)
    await attached(panel)
    await endMoves(page)
    const x = xOf(panel)
    await x.focus()
    for (const width of [768, 767]) {
      await turn(width)
      await drawn(page)
      await expect(x, `at ${width}px`).toBeFocused()
      for (const key of ['Shift+Tab', 'Tab', 'Tab']) {
        await page.keyboard.press(key)
        expect(await panel.evaluate((el) => el.contains(document.activeElement)), `${key} stays in it at ${width}px`).toBe(true)
      }
      await x.focus()
    }
  })
}

// ─── One way to close (STU-1033) ────────────────────────────────────────────────────────────────

/** The X of a window or of a list's sheet: the one button of that name. */
const xOf = (panel: Locator): Locator => panel.getByRole('button', { name: 'Close', exact: true })

/** That the window has its one "Close", an X at the end of its head, over the first line of its title. */
async function expectX(panel: Locator): Promise<void> {
  const x = xOf(panel)
  await expect(x, 'one button named Close').toHaveCount(1)
  await expect(headOf(panel).getByRole('button', { name: /^(Close\b|Done$)/ }), 'and it is in the head').toHaveCount(1)
  await expect(x.locator('svg')).toHaveCount(1)
  await expect(x).toHaveText('')
  await endMoves(panel.page())
  // All three at one moment: a centred window still grows while its rows load.
  const [box, frame, title] = await x.evaluate((el) => {
    const panel = el.closest('[role="dialog"], [role="alertdialog"]')!
    return [el, panel, el.closest('.dialog-head, [data-testid="account-list-head"]')?.querySelector('h2, p') ?? panel.querySelector('h2, p')!].map((one) => one.getBoundingClientRect())
  })
  expect(frame.right - box.right, 'at the end of the head').toBeGreaterThanOrEqual(7)
  expect(frame.right - box.right, 'at the end of the head').toBeLessThanOrEqual(26)
  expect(box.top, 'over the first line of the title').toBeLessThanOrEqual(title.top + TOL)
  expect(box.bottom, 'over the first line of the title').toBeGreaterThanOrEqual(title.top + 20)
}

/** Closes by the X, then opens again and closes by Escape. */
async function closesBothWays(page: Page, d: DialogCase): Promise<void> {
  for (const way of ['X', 'Escape'] as const) {
    const panel = await openCase(page, d)
    await loaded(panel)
    await expectX(panel)
    // Not the second press of a double one, where the X stands over what opened the window.
    await endDoublePress(page)
    if (way === 'X') await xOf(panel).click()
    else await page.keyboard.press('Escape')
    await expect(panel, `${way} closes it`).toHaveCount(0)
    await expect(question(page), `${way} asks nothing`).toHaveCount(0)
    if (d.returns) await d.ready(page)
  }
}

for (const d of SHEETS) {
  test(`one way to close: ${d.name}`, async ({ page }) => {
    const changed = withChoice(d)
    await changed.ready(page)
    await closesBothWays(page, changed)
    if (!d.change) return
    const panel = await openCase(page, d)
    await loaded(panel)
    await d.loaded?.(panel)
    await d.change(panel)
    await xOf(panel).click()
    await asked(page)
    await keepEditing(page)
    await page.keyboard.press('Escape')
    await asked(page)
    await discard(page)
    await expect(panel).toHaveCount(0)
  })
}

test('one way to close: question', async ({ page }) => {
  const d = caseOf('question')
  await d.ready(page)
  const panel = await openCase(page, d)
  await expect(panel.getByRole('button'), 'its own two buttons').toHaveCount(2)
  await expect(xOf(panel), 'and no X').toHaveCount(0)
})

/** The installment review's edit form while its plan is read, and once that read is refused. */
async function openEditState(page: Page): Promise<{ edit: Locator; open: () => Promise<void>; review: Locator; refuse: () => void }> {
  const d = caseOf('installment review')
  await d.ready(page)
  let refuse = (): void => undefined
  const held = new Promise<void>((resolve) => (refuse = resolve))
  await page.route((url) => /\/budget-entries\/795$/.test(url.pathname), async (route) => {
    await held
    await route.fulfill({ status: 500, json: { detail: 'No answer' } })
  })
  const review = await openCase(page, d)
  const edit = page.getByRole('dialog', { name: 'Edit installment' })
  const open = async (): Promise<void> => {
    await review.getByTestId('installment-review-move-date').click()
    await expect(edit).toBeVisible()
    await expect(review).toHaveCount(0)
  }
  return { edit, open, review, refuse }
}

test('one way to close: installment edit, loading and failed', async ({ page }) => {
  const { edit, open, review, refuse } = await openEditState(page)
  for (const state of ['loading', 'error'] as const) {
    for (const way of ['X', 'Escape'] as const) {
      await open()
      if (state === 'error') refuse()
      await expect(edit.getByTestId(`installment-review-edit-${state}`)).toBeVisible()
      await expectX(edit)
      if (way === 'X') await xOf(edit).click()
      else await page.keyboard.press('Escape')
      await expect(review, `${way} goes back`).toBeVisible()
      await expect(edit).toHaveCount(0)
    }
  }
})

const CARD_STATEMENT = '2026-04-12'
const NEW_DAY = '2026-03-27'

/** Change date after a save that names the statement, or after a Delay all, which leaves Undo. */
async function changedDate(page: Page, how: 'confirmed' | 'delayed'): Promise<Locator> {
  const d = caseOf('change date')
  await d.ready(page)
  await page.route(/\/date-options(\?|$)/, (route) =>
    route.fulfill({
      json: {
        overlap: { available: false, reason: 'No later payment', date: NEW_DAY, payments: [], total: null, currency: 'PHP', statement_close: null },
        cascade: { available: true, reason: null, rule: 'day_of_month', moves: [{ occurrence_date: '2026-03-15', from: '2026-03-15', to: NEW_DAY, statement_close: null }], remaining: null },
      },
    }),
  )
  await page.route(/\/occurrences\/[\d-]+\/date$/, (route) => {
    const mode = (route.request().postDataJSON() as { mode?: string }).mode
    const moved = { occurrence_date: '2026-03-15', effective_date: NEW_DAY }
    if (how === 'confirmed') return route.fulfill({ json: { ...moved, statement_close: CARD_STATEMENT } })
    if (mode !== 'cascade') return route.fulfill({ status: 422, json: { detail: 'That statement is closed' } })
    const previous = { next_occurrence: '2026-03-15', anchor_day: 15, day_rule: null, end_date: null, max_occurrences: null }
    return route.fulfill({ json: { ...moved, cascade: { from: '2026-03-15', rule: 'day_of_month', remaining: null, previous, undo_token: 'made-up' } } })
  })
  const panel = await openCase(page, d)
  await panel.getByTestId('force-date-input').fill(NEW_DAY)
  await panel.getByTestId('force-date-save').click()
  if (how === 'delayed') await panel.getByTestId('date-choice-cascade-button').click()
  await expect(panel.getByTestId(how === 'delayed' ? 'force-date-cascade-confirmation' : 'force-date-confirmation')).toBeVisible()
  return panel
}

for (const how of ['confirmed', 'delayed'] as const) {
  test(`one way to close: change date, ${how}`, async ({ page }) => {
    for (const way of ['X', 'Escape'] as const) {
      const panel = await changedDate(page, how)
      await expectX(panel)
      if (how === 'delayed') {
        await expect(panel.getByTestId('force-date-undo')).toBeVisible()
        await expect(panel.getByTestId('force-date-done'), 'the Done beside Undo stays').toHaveText('Done')
      }
      if (way === 'X') await xOf(panel).click()
      else await page.keyboard.press('Escape')
      await expect(panel).toHaveCount(0)
      await expect(question(page)).toHaveCount(0)
    }
  })
}

/** Each kind of account list, whose phone sheet has an X beside its Done. */
const ACCOUNT_LISTS = [
  { name: 'account list', window: 'recurring entry form', field: 'account_id' },
  { name: 'account list of several', window: 'allocation form', field: 'budget_account_ids' },
]

async function openSheetOf(page: Page, list: (typeof ACCOUNT_LISTS)[number]): Promise<{ trigger: Locator; sheet: Locator }> {
  const d = caseOf(list.window)
  await d.ready(page)
  const panel = await openCase(page, d)
  const trigger = accountTrigger(panel, list.field)
  await trigger.click()
  const sheet = page.locator('[data-account-select-sheet] > [role="dialog"]')
  await expect(sheet).toBeVisible()
  return { trigger, sheet }
}

for (const list of ACCOUNT_LISTS) {
  test(`one way to close: ${list.name}`, async ({ page, hasTouch, viewport }) => {
    test.skip(!hasTouch || (viewport?.width ?? 0) >= 640, 'an account list is a sheet on touch below 640px only')
    const { trigger, sheet } = await openSheetOf(page, list)
    for (const way of ['X', 'Escape'] as const) {
      if (way === 'Escape') await trigger.click()
      await expect(xOf(sheet)).toHaveCount(1)
      await expect(xOf(sheet)).toHaveText('')
      await expect(sheet.locator('[data-account-select-done]'), 'Done stays').toHaveCount(1)
      await endMoves(page)
      const [box, frame, title] = [await boxOf(xOf(sheet)), await boxOf(sheet), await boxOf(sheet.locator('h2'))]
      expect(frame.right - box.right, 'at the end of the head').toBeLessThanOrEqual(26)
      expect(box.top).toBeLessThanOrEqual(title.top + TOL)
      if (way === 'X') await xOf(sheet).click()
      else await page.keyboard.press('Escape')
      await expect(sheet).toHaveCount(0)
      await expect(trigger, `${way} gives the focus back`).toBeFocused()
    }
  })
}

// ─── The X on touch ─────────────────────────────────────────────────────────────────────────────

async function expectTouchX(panel: Locator): Promise<void> {
  const box = await boxOf(xOf(panel))
  expect(Math.min(box.width, box.height), 'at least 44 by 44').toBeGreaterThanOrEqual(44 - TOL)
}

for (const d of SHEETS) {
  test(`touch Close: ${d.name}`, async ({ page, hasTouch }) => {
    test.skip(!hasTouch, 'sizes for a finger')
    await d.ready(page)
    const panel = await openCase(page, d)
    await loaded(panel)
    await endMoves(page)
    await expectTouchX(panel)
  })
}

test('touch Close: installment edit, loading and failed', async ({ page, hasTouch }) => {
  test.skip(!hasTouch, 'sizes for a finger')
  const { edit, open, refuse } = await openEditState(page)
  await open()
  await expectTouchX(edit)
  refuse()
  await expect(edit.getByTestId('installment-review-edit-error')).toBeVisible()
  await expectTouchX(edit)
})

for (const list of ACCOUNT_LISTS) {
  test(`touch Close: ${list.name}`, async ({ page, hasTouch, viewport }) => {
    test.skip(!hasTouch || (viewport?.width ?? 0) >= 640, 'an account list is a sheet on touch below 640px only')
    const { sheet } = await openSheetOf(page, list)
    await expectTouchX(sheet)
  })
}

test('the first focus is not on the Close, nor when what has the focus goes', async ({ page }) => {
  await onPhone(page)
  const d = caseOf('activity filters')
  await d.ready(page)
  const panel = await openCase(page, d)
  await attached(panel)
  const first = panel.locator('button:not([disabled], [data-sheet-close])').first()
  await expect(first).toBeFocused()
  await panel.getByRole('button', { name: 'Income', exact: true }).click()
  const reset = panel.getByRole('button', { name: 'Reset filters', exact: true })
  await reset.click()
  await expect(reset).toHaveCount(0)
  await expect(first).toBeFocused()
})

// An envelope's history has no control there, and the first one of Usual spending is a slider, whose ring is on its knob.
for (const d of SHEETS.filter(({ name }) => name !== 'envelope history' && name !== 'usual spending'))
  test(`the ring of the first control under the head is seen whole: ${d.name}`, async ({ page }) => {
    await onPhone(page)
    await d.ready(page)
    const panel = await openCase(page, d)
    await attached(panel)
    await scrollAll(panel, 'top')
    // A key was the last thing pressed, so whatever gets the focus shows its ring.
    await page.keyboard.press('Shift')
    const { covered, ring } = await panel.evaluate((el, field) => {
      const head = el.querySelector('.dialog-head')!
      const controls = [...el.querySelectorAll<HTMLElement>(`button, a[href], input, ${field}, textarea, [tabindex="0"]`)]
      const first = controls.find((one) => !head.contains(one) && one.checkVisibility({ visibilityProperty: true }) && one.tabIndex >= 0 && !one.matches(':disabled'))
      if (!first) throw new Error('no control under the head')
      first.focus({ preventScroll: true })
      const its = getComputedStyle(first)
      const edge = getComputedStyle(head)
      // The head's colour goes on under it, over what scrolls there.
      const under = edge.borderImageSource === 'none' ? 0 : parseFloat(edge.borderImageOutset.split(' ').at(2) ?? edge.borderImageOutset)
      const clips = [head.getBoundingClientRect().bottom + under]
      for (let up = first.parentElement; up && up !== el; up = up.parentElement) if (getComputedStyle(up).overflowY !== 'visible') clips.push(up.getBoundingClientRect().top + up.clientTop)
      return { covered: Math.max(...clips), ring: first.getBoundingClientRect().top - (its.outlineStyle === 'none' ? 0 : parseFloat(its.outlineWidth) + parseFloat(its.outlineOffset)) }
    }, FIELD)
    expect(ring).toBeGreaterThanOrEqual(covered - TOL)
  })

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
/** Waits until the sheet is back at `top`. The page can hear that the finger has gone after the call that sent it returns. */
const backAt = (page: Page, panel: Locator, top: number): Promise<void> => expect.poll(async () => { await endMoves(page); return topOf(panel) }, 'it is back in its place').toBe(top)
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
  const { d, panel } = await openStopped(page, 'transaction form')
  const up = await sheetMoves(page)
  expect(kinds(up)).toEqual([['sheet', 400, IN_AND_OUT], ['fade', 400, IN_AND_OUT], ['dim', 300, IN_AND_OUT]])
  expect(downBy(up[0])).toEqual([40, 0])
  await endMoves(page)
  await attached(panel)
  const top = await topOf(panel)
  await closeOf(panel).click()
  await expect(panel).toHaveCount(0)
  const down = await sheetMoves(page)
  expect(kinds(down)).toEqual([['picture dim', 300, IN_AND_OUT], ['picture', 400, IN_AND_OUT]])
  expect(downBy(down[1])).toEqual([0, 40])
  expect(down[1].frames.map(({ opacity }) => opacity)).toEqual(['1', '0'])
  await endMoves(page)
  await expect(picture(page)).toHaveCount(0)

  // Dragged, it goes down like the others, from wherever it is let go.
  await openCase(page, d)
  await endMoves(page)
  await attached(panel)
  const finger = await pull(page, panel, 150)
  await finger.up()
  await expect(panel).toHaveCount(0)
  await expectDown(page, top + 150)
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

test('never blocks: a press held while a question opens, and another finger beside it', async ({ page }) => {
  await page.clock.install()
  const { d, panel } = await openStopped(page, 'tag form')
  await attached(panel)
  await seekMoves(page, 260)
  const field = d.form!.text(panel)
  await field.fill('Bills')
  // It goes on its way, too slowly to get anywhere before it is told to.
  const goes = (rate: number): Promise<void> => frameOf(panel).evaluate((el, by) => el.getAnimations().forEach((move) => { move.updatePlaybackRate(by); if (by < 1) move.play() }), rate)
  const state = (): Promise<string[]> => frameOf(panel).evaluate((el) => el.getAnimations().map((move) => move.playState))
  await goes(0.0001)
  await expect.poll(state).toEqual(['running'])
  await stopClock(page)
  const { left, top, height } = await boxOf(field)
  const at = { x: left + 60, y: top + height / 2 }
  const hand = await fingers(page)
  await hand.down(at)
  await expect.poll(state, 'it waits for the release').toEqual(['paused'])
  // Closed by a screen reader, which presses nothing.
  await closeOf(panel).evaluate((el) => (el as HTMLElement).click())
  await asked(page)
  await hand.down({ x: at.x + 15, y: at.y })
  await hand.up()
  await hand.up()
  await expect.poll(state, 'it goes on').toEqual(['running'])
  await page.clock.runFor(500)
  expect(await frameOf(panel).evaluate((el) => (el as HTMLElement).style.position), 'nothing holds its place').toBe('')
  await goes(1)
  await expect.poll(state).toEqual([])
  expect((await boxOf(frameOf(panel))).bottom, 'it is in its place').toBeCloseTo(HEIGHT, 0)
  await page.clock.resume()
  await keepEditing(page)
  await endDoublePress(page)
  await closeOf(panel).click()
  await asked(page)
  await discard(page)
  await expect(panel).toHaveCount(0)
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

test('never blocks: two presses of their own while the rest of a sheet comes', async ({ page }) => {
  await onPhone(page)
  const file = await holdFile(page)
  const d = caseOf('tag form')
  await d.ready(page)
  const panel = await openCase(page, d)
  await expect.poll(file.asked).toBe(2)
  await endMoves(page)
  const { left, top, width, height } = await boxOf(d.form!.text(panel))
  const at = { x: left + width / 2, y: top + height / 2 }
  await page.evaluate(() => {
    const count = { clicks: 0 }
    Object.assign(window, { __count: count })
    document.addEventListener('click', () => (count.clicks += 1), true)
    // Whatever is timed from here on isn't over when the second press comes, however long that takes.
    const now = performance.now.bind(performance)
    performance.now = () => now() + 3_600_000
  })
  await pressAt(page, 'mouse', at)
  file.letCome()
  await attached(panel)
  await pressAt(page, 'mouse', at)
  expect(await page.evaluate(() => (window as unknown as { __count: { clicks: number } }).__count.clicks), 'both count').toBe(2)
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

// ─── Dragging ───────────────────────────────────────────────────────────────────────────────────

const SPRING = 'cubic-bezier(0.22, 1, 0.36, 1)'

test('drag to close: 131px, and not 129px', async ({ page }) => {
  const { d, panel } = await openStopped(page, 'transaction actions')
  await endMoves(page)
  await attached(panel)
  const top = await topOf(panel)
  const near = await pull(page, panel, 129)
  await near.up()
  await expect.poll(async () => kinds(await sheetMoves(page)), 'it springs back').toEqual([['sheet', 640, SPRING], ['dim', 640, SPRING]])
  expect(await topOf(panel)).toBeCloseTo(top + 129, 0)
  await endMoves(page)
  expect(await topOf(panel)).toBe(top)
  expect(await dimOf(dimBehind(panel))).toBeCloseTo(DIM, 2)
  await expect(panel).toBeVisible()

  const far = await pull(page, panel, 131)
  await far.up()
  await expect(panel).toHaveCount(0)
  await expect(d.opener(page)).toBeFocused()
  await expectDown(page, top + 131)
})

test('drag to close: it follows the finger, and its dim with it', async ({ page }) => {
  const { panel } = await openStopped(page, 'transaction actions')
  await endMoves(page)
  await attached(panel)
  const top = await topOf(panel)
  const at = await holdOf(panel)
  const finger = await fingers(page)
  await finger.down(at)
  for (const by of [40, 100, 200, 60]) {
    // Sideways does nothing.
    await finger.to({ x: at.x + by / 2, y: at.y + by })
    await expect.poll(async () => Math.abs((await topOf(panel)) - top - by)).toBeLessThanOrEqual(1)
    expect((await boxOf(frameOf(panel))).left).toBe(0)
    expect(await dimOf(dimBehind(panel))).toBeCloseTo(DIM * (1 - by / (HEIGHT - top)), 2)
  }
  // Past its top it gives way less and less, and shows no gap under it.
  let last = 0
  for (const by of [-40, -120, -300]) {
    await finger.to({ y: at.y + by })
    await expect.poll(async () => top - (await topOf(panel))).toBeGreaterThan(last)
    last = top - (await topOf(panel))
    expect(last).toBeLessThanOrEqual(44)
    expect(last).toBeLessThan(-by)
    const under = await frameOf(panel).evaluate((el) => {
      const hit = document.elementFromPoint(180, window.innerHeight - 2)
      return { inside: hit !== null && el.contains(hit), look: getComputedStyle(el, '::after').backgroundColor === getComputedStyle(el).backgroundColor, bottom: el.getBoundingClientRect().bottom + parseFloat(getComputedStyle(el, '::after').height) }
    })
    expect(under).toMatchObject({ inside: true, look: true })
    expect(under.bottom).toBeGreaterThanOrEqual(HEIGHT)
    expect(await dimOf(dimBehind(panel)), 'no darker than ever').toBeCloseTo(DIM, 2)
  }
  await finger.up()
  await expect.poll(async () => kinds(await sheetMoves(page))).toEqual([['sheet', 640, SPRING], ['dim', 640, SPRING]])
  await endMoves(page)
  expect(await topOf(panel)).toBe(top)
})

test('drag to close: the dim over a keyboard', async ({ page }) => {
  await onPhone(page)
  const show = await standInView(page, { height: HEIGHT, offsetTop: 0 })
  const d = caseOf('transaction actions')
  await d.ready(page)
  const panel = await openCase(page, d)
  await attached(panel)
  await endMoves(page)
  for (const view of [{ height: 420, offsetTop: 0 }, { height: 420, offsetTop: 80 }]) {
    await show(view)
    await drawn(page)
    const { top, height, bottom } = await boxOf(frameOf(panel))
    expect(bottom, 'it stands on the keyboard').toBeCloseTo(view.offsetTop + view.height, 0)
    const by = Math.round(height / 2)
    const finger = await pull(page, panel, by)
    await expect.poll(async () => Math.abs((await topOf(panel)) - top - by)).toBeLessThanOrEqual(1)
    expect(await dimOf(dimBehind(panel)), 'half way down, half as dark').toBeCloseTo(DIM / 2, 2)
    await finger.lost()
    await backAt(page, panel, top)
  }
})

test('drag to close: not while it is busy', async ({ page }) => {
  await onPhone(page)
  const { panel, reply } = await openBusy(page, caseOf('statement dates'))
  await endMoves(page)
  await attached(panel)
  const top = await topOf(panel)
  for (const by of [300, -300]) {
    const finger = await pull(page, panel, by)
    await expect.poll(async () => Math.sign(by) * ((await topOf(panel)) - top)).toBeGreaterThan(10)
    expect(Math.abs((await topOf(panel)) - top)).toBeLessThanOrEqual(44)
    await finger.up()
    await endMoves(page)
    await expect(panel).toBeVisible()
    await expect.poll(() => topOf(panel)).toBe(top)
  }
  reply()
  await expect(panel).toHaveCount(0)
})

/** Drags on what is in a sheet, or on its button: each leaves it where it is. */
const INSIDE: readonly { on: string; name: string; at: 'top' | 'end'; find: (panel: Locator) => Locator }[] = [
  { on: 'the content at its top', name: 'transaction actions', at: 'top', find: (panel) => panel.locator('.dialog-head + *') },
  { on: 'the content at its end', name: 'transaction actions', at: 'end', find: (panel) => panel.getByRole('button', { name: 'Edit transaction' }) },
  { on: 'a list', name: 'quick balances', at: 'top', find: (panel) => panel.locator('li').first() },
  { on: "the breakdown's chart", name: 'spending breakdown', at: 'top', find: (panel) => panel.locator('svg').last() },
  { on: 'the slider', name: 'usual spending', at: 'top', find: (panel) => panel.getByRole('slider', { name: 'Compared with usual' }) },
  { on: 'a text', name: 'usual spending', at: 'top', find: (panel) => panel.locator('p').first() },
  { on: 'the button to close', name: 'spending breakdown', at: 'top', find: (panel) => closeOf(panel) },
]
for (const { on, name, at, find } of INSIDE) {
  test(`scroll does not close: ${on}`, async ({ page }) => {
    const { panel } = await openStopped(page, name)
    await endMoves(page)
    await attached(panel)
    const top = await topOf(panel)
    await scrollAll(panel, at)
    await find(panel).scrollIntoViewIfNeeded()
    const finger = await fingers(page)
    for (const by of [200, -200]) {
      const box = await boxOf(find(panel))
      const start = { x: box.left + box.width / 2, y: box.top + box.height / 2 }
      await finger.down(start)
      await finger.to({ y: start.y + by }, 0, 10)
      await drawn(page)
      expect(await topOf(panel), 'it stays in place').toBe(top)
      await finger.up()
      await expect(panel).toBeVisible()
      expect(await topOf(panel)).toBe(top)
      expect(await sheetMoves(page)).toEqual([])
      await find(panel).scrollIntoViewIfNeeded()
    }
  })
}

test('scroll does not close: scrolling inside works', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 480 })
  const d = caseOf('activity filters')
  await d.ready(page)
  const panel = await openCase(page, d)
  await endMoves(page)
  await attached(panel)
  const top = await topOf(panel)
  const scrolled = (): Promise<number> => panel.evaluate((el) => Math.max(...[el, ...el.querySelectorAll('*')].map((part) => part.scrollTop)))
  expect(await scrolled()).toBe(0)
  const finger = await fingers(page)
  await finger.down({ x: 180, y: 300 })
  await finger.to({ y: 160 }, 0, 10)
  await expect.poll(scrolled).toBeGreaterThan(50)
  await finger.up()
  expect(await topOf(panel)).toBe(top)
})

/** Pulls at the middle of the title. Gives how far that scrolled it, and how far it moved the sheet. */
async function pullTitle(page: Page, panel: Locator, by: number): Promise<{ scrolled: number; moved: number }> {
  const title = headOf(panel).locator('h2')
  const [{ left, top, width, height }, from, sheet] = [await boxOf(title), await title.evaluate((el) => el.scrollTop), await topOf(panel)]
  const at = { x: left + width / 2, y: top + height / 2 }
  const finger = await fingers(page)
  await finger.down(at)
  await finger.to({ y: at.y + by }, 0, 10)
  await drawn(page)
  const moved = (await topOf(panel)) - sheet
  await finger.up()
  await backAt(page, panel, sheet)
  return { scrolled: (await title.evaluate((el) => el.scrollTop)) - from, moved }
}
/** The one window that is open, by whatever name: a title is what names it. */
const onlyPanel = (page: Page): Locator => page.locator('.modal-backdrop').getByRole('dialog')
const say = (panel: Locator, words: number): Promise<void> =>
  headOf(panel).locator('h2').evaluate((el, n) => {
    const text = document.createTreeWalker(el, NodeFilter.SHOW_TEXT).nextNode() as Text
    text.data = Array.from({ length: n }, () => 'groceries').join(' ')
  }, words)

test('scroll does not close: a title that gets too long', async ({ page }) => {
  await onPhone(page)
  const d = caseOf('transaction actions')
  await d.ready(page)
  await openCase(page, d)
  const panel = onlyPanel(page)
  await attached(panel)
  await endMoves(page)
  const title = headOf(panel).locator('h2')
  const over = (): Promise<number> => title.evaluate((el) => el.scrollHeight - el.clientHeight)
  await say(panel, 1)
  await drawn(page)
  expect((await pullTitle(page, panel, 60)).moved, 'the sheet is dragged by a short one').toBeGreaterThan(50)

  // As high as it gets, and no higher with more in it: the head keeps its size.
  let words = 1
  while ((await over()) <= 0) await say(panel, (words += 1))
  await say(panel, words - 1)
  const tall = await title.evaluate((el) => {
    // To the pixel, so that only what it says changes.
    el.style.height = getComputedStyle(el).maxHeight
    return el.clientHeight
  })
  await drawn(page)
  const head = (await boxOf(headOf(panel))).height
  expect(await over()).toBeLessThanOrEqual(0)
  await say(panel, words + 30)
  expect(await title.evaluate((el) => el.clientHeight)).toBe(tall)
  expect((await boxOf(headOf(panel))).height).toBe(head)
  await drawn(page)
  const long = await pullTitle(page, panel, -60)
  expect(long.scrolled, 'a long one scrolls').toBeGreaterThan(20)
  expect(long.moved).toBe(0)
  await expect(panel).toBeVisible()
  // And is a place to drag by again once it fits.
  await say(panel, 1)
  await drawn(page)
  expect((await pullTitle(page, panel, 60)).moved).toBeGreaterThan(50)
})

test('scroll does not close: a long title without the rest of a sheet', async ({ page }) => {
  await onPhone(page)
  const file = await holdFile(page)
  const d = caseOf('transaction actions')
  await d.ready(page)
  await openCase(page, d)
  const panel = onlyPanel(page)
  await expect.poll(file.asked).toBe(2)
  await endMoves(page)
  await say(panel, 60)
  await drawn(page)
  expect((await pullTitle(page, panel, -60)).scrolled).toBeGreaterThan(20)
})

test('one finger: a second one, a lost one and a question', async ({ page }) => {
  await onPhone(page)
  const d = caseOf('tag form')
  await d.ready(page)
  const panel = await openCase(page, d)
  await endMoves(page)
  await attached(panel)
  const top = await topOf(panel)
  const at = await holdOf(panel)
  const down = async (): Promise<number> => (await topOf(panel)) - top

  // The second one comes down on the head too, goes far down, and lets go first.
  const two = await fingers(page)
  await two.down(at)
  await two.to({ y: at.y + 60 })
  await expect.poll(down).toBeCloseTo(60, 0)
  await two.down({ x: at.x + 80, y: at.y + 60 })
  await two.to({ y: at.y + 300 }, 1)
  await drawn(page)
  expect(await down()).toBeCloseTo(60, 0)
  await two.up()
  await drawn(page)
  expect(await down()).toBeCloseTo(60, 0)
  await two.to({ y: at.y + 90 })
  await expect.poll(down, 'the first one still leads').toBeCloseTo(90, 0)
  await two.up()
  await backAt(page, panel, top)
  await expect(panel).toBeVisible()

  // The phone takes it, far down.
  const lost = await pull(page, panel, 250)
  await expect.poll(down).toBeGreaterThan(200)
  await lost.lost()
  await expect.poll(async () => { await endMoves(page); return down() }).toBe(0)
  await expect(panel).toBeVisible()

  // A window comes over it.
  await d.form!.text(panel).fill('Typed')
  const over = await pull(page, panel, 250)
  await expect.poll(down).toBeGreaterThan(200)
  await page.keyboard.press('Escape')
  await asked(page)
  await endMoves(page)
  expect(await down()).toBe(0)
  await over.to({ y: at.y + 400 })
  await drawn(page)
  expect(await down(), 'it follows no longer').toBe(0)
  await over.up()
  await expect(question(page)).toHaveCount(1)
  // Under the question it can't be dragged.
  const under = await pull(page, panel, 200)
  await drawn(page)
  expect(await down()).toBe(0)
  await under.up()
  await keepEditing(page)
  await expect(d.form!.text(panel)).toHaveValue('Typed')
})

test('one finger: caught on its way', async ({ page }) => {
  const { panel } = await openStopped(page, 'transaction actions')
  await attached(panel)
  await seekMoves(page, 260)
  const top = HEIGHT - (await boxOf(frameOf(panel))).height
  const from = (await topOf(panel)) - top
  expect(from).toBeGreaterThan(20)
  const at = await holdOf(panel)
  const finger = await fingers(page)
  await finger.down(at)
  await finger.to({ y: at.y + 30 })
  await expect.poll(async () => Math.abs((await topOf(panel)) - top - from - 30)).toBeLessThanOrEqual(1)
  expect(await sheetMoves(page), 'the finger has it').toEqual([])
  await finger.to({ y: at.y - from })
  await expect.poll(async () => Math.abs((await topOf(panel)) - top)).toBeLessThanOrEqual(1)
  await finger.to({ y: at.y + 60 - from })
  await finger.up()

  // And on its way back.
  await expect.poll(async () => kinds(await sheetMoves(page))).toEqual([['sheet', 640, SPRING], ['dim', 640, SPRING]])
  await seekMoves(page, 40)
  const back = (await topOf(panel)) - top
  expect(back).toBeGreaterThan(5)
  const again = await pull(page, panel, 25)
  await expect.poll(async () => Math.abs((await topOf(panel)) - top - back - 25)).toBeLessThanOrEqual(1)
  await again.up()
  await expect.poll(async () => { await endMoves(page); return topOf(panel) }, 'it is back in its place').toBeCloseTo(top, 0)
  await expect(panel).toBeVisible()
})

test('one finger: a mouse, and none from 768px', async ({ page }) => {
  const { d, panel } = await openStopped(page, 'transaction actions')
  await endMoves(page)
  await attached(panel)
  const drag = async (by: number, before?: () => Promise<void>): Promise<void> => {
    const { left, top, width } = await boxOf(headOf(panel))
    await page.mouse.move(left + width / 2, top + 8)
    await page.mouse.down()
    await page.mouse.move(left + width / 2, top + 8 + by, { steps: 5 })
    await drawn(page)
    await before?.()
    await page.waitForTimeout(120)
    await page.mouse.up()
  }
  const top = await topOf(panel)
  await drag(100, async () => expect(await topOf(panel)).toBeCloseTo(top + 100, 0))
  await backAt(page, panel, top)
  await drag(140)
  await expect(panel).toHaveCount(0)
  await endMoves(page)

  await openCase(page, d)
  await endMoves(page)
  await page.setViewportSize({ width: 768, height: HEIGHT })
  await expect(headOf(panel).locator('.sheet-handle')).toBeHidden()
  await letGo(page, panel)
  const place = await boxOf(frameOf(panel))
  await drag(140, async () => expect(await boxOf(frameOf(panel))).toEqual(place))
  await expect(panel).toBeVisible()
  expect(await boxOf(frameOf(panel))).toEqual(place)
  expect(await sheetMoves(page)).toEqual([])
})

test('drag asks first', async ({ page }) => {
  for (const name of ['tag form', 'transaction form']) {
    const d = caseOf(name)
    const { panel } = name === 'tag form' ? await openStopped(page, name) : { panel: await (async () => { await d.ready(page); return openCase(page, d) })() }
    await endMoves(page)
    await attached(panel)
    const top = await topOf(panel)
    await d.form!.text(panel).fill('Typed')
    const finger = await pull(page, panel, 131)
    await finger.up()
    await asked(page)
    expect(kinds(await sheetMoves(page)), 'the question does not wait for the spring').toEqual([['sheet', 640, SPRING], ['dim', 640, SPRING]])
    await endMoves(page)
    expect(await topOf(panel)).toBe(top)
    await keepEditing(page)
    await expect(d.form!.text(panel)).toHaveValue('Typed')

    const again = await pull(page, panel, 131)
    await again.up()
    await endMoves(page)
    await discard(page)
    await expect(panel).toHaveCount(0)
    await endMoves(page)
    await expect(picture(page)).toHaveCount(0)
  }
})

test('drag and focus', async ({ page }) => {
  const { d, panel } = await openStopped(page, 'tag form')
  await endMoves(page)
  await attached(panel)
  const field = d.form!.text(panel)
  await field.focus()
  await page.evaluate(() => {
    const lost: string[] = []
    Object.assign(window, { __lost: lost })
    document.addEventListener('focusout', (event) => lost.push((event.target as Element).tagName), true)
  })
  const top = await topOf(panel)
  const finger = await pull(page, panel, 100)
  await finger.up()
  await backAt(page, panel, top)
  // A mouse, and a tap on the handle, which is no drag.
  const at = await holdOf(panel)
  await page.mouse.move(at.x, at.y)
  await page.mouse.down()
  await page.mouse.move(at.x, at.y + 60, { steps: 3 })
  await page.waitForTimeout(120)
  await page.mouse.up()
  await backAt(page, panel, top)
  const tap = await fingers(page)
  await tap.down(at)
  await tap.up()
  await drawn(page)
  await expect(field).toBeFocused()
  expect(await page.evaluate(() => (window as unknown as { __lost: string[] }).__lost), 'it had it all the time').toEqual([])

  // The handle is for a finger only.
  const handle = headOf(panel).locator('.sheet-handle')
  await expect(handle).toHaveAttribute('aria-hidden', 'true')
  expect(await handle.evaluate((el) => [(el as HTMLElement).tabIndex, el.querySelectorAll('*').length])).toEqual([-1, 0])
  const stops = await panel.locator(`button, input, ${FIELD}, textarea, a[href]`).filter({ visible: true }).count()
  for (let i = 0; i <= stops; i += 1) {
    await page.keyboard.press('Tab')
    expect(await page.evaluate(() => document.activeElement?.closest('.sheet-handle') === null)).toBe(true)
  }

  const far = await pull(page, panel, 140)
  await far.up()
  await expect(panel).toHaveCount(0)
  await expect(d.opener(page), 'where Close puts it').toBeFocused()
})

test('page behind stays', async ({ page }) => {
  await onPhone(page)
  const d = caseOf('transaction actions')
  await d.ready(page)
  await page.evaluate(() => window.scrollTo({ top: 120, behavior: 'instant' }))
  const scrollY = (): Promise<number> => page.evaluate(() => window.scrollY)
  const rootKeeps = (): Promise<string> => page.evaluate(() => getComputedStyle(document.documentElement).overscrollBehaviorY)
  expect(await rootKeeps()).toBe('auto')
  await d.opener(page).scrollIntoViewIfNeeded()
  const before = await scrollY()
  expect(before).toBeGreaterThan(0)
  const panel = await openCase(page, d)
  await endMoves(page)
  await attached(panel)
  expect(await rootKeeps()).toBe('none')
  const touches = (of: Locator): Promise<string> => of.evaluate((el) => getComputedStyle(el).touchAction)
  expect(await touches(headOf(panel))).toBe('none')
  expect(await touches(dimBehind(panel).locator('> .sheet-dim'))).toBe('none')
  expect(
    await panel.evaluate((el) => [el, ...el.querySelectorAll('*')].filter((part) => /auto|scroll/.test(getComputedStyle(part).overflowY) && part.tagName !== 'TEXTAREA').map((part) => getComputedStyle(part).overscrollBehaviorY)),
    'what scrolls in it keeps that to itself',
  ).not.toContain('auto')

  const finger = await fingers(page)
  const sheet = await boxOf(frameOf(panel))
  for (const [where, y] of [['the dim', sheet.top / 2], ['the content', (sheet.top + sheet.bottom) / 2 + 40], ['the head', (await holdOf(panel)).y]] as const) {
    for (const at of ['top', 'end'] as const) {
      await scrollAll(panel, at)
      for (const by of [90, -200]) {
        await finger.down({ x: 180, y })
        await finger.to({ y: y + by }, 0, 10)
        await finger.up()
        await endMoves(page)
        await expect(panel).toBeVisible()
        expect(await scrollY(), `${where}, by ${by}px`).toBe(before)
      }
    }
  }
  await page.keyboard.press('Escape')
  await expect(panel).toHaveCount(0)
  expect(await rootKeeps()).toBe('auto')
  expect(await scrollY()).toBe(before)
})

test('a press held on a sheet that springs back', async ({ page }) => {
  await onPhone(page)
  const d = caseOf('transaction actions')
  await d.ready(page)
  const panel = await openCase(page, d)
  await attached(panel)
  await endMoves(page)
  // So slow that it is on its way for as long as the test takes.
  await page.evaluate(() => {
    const animate = Element.prototype.animate
    Element.prototype.animate = function (...args) {
      const made = animate.apply(this, args)
      made.playbackRate = 0.001
      return made
    }
  })
  const finger = await pull(page, panel, 129)
  await finger.up()
  const states = (): Promise<string[]> => page.evaluate(() => document.getAnimations().filter((a) => !(a instanceof CSSAnimation) && !(a instanceof CSSTransition)).map((a) => a.playState))
  await expect.poll(states).toEqual(['running', 'running'])
  const close = closeOf(panel)
  const { left, top, width, height } = await boxOf(close)
  const at = { x: left + width / 2, y: top + height / 2 }
  await page.mouse.move(at.x, at.y)
  await page.mouse.down()
  expect(await states(), 'it waits').toEqual(['paused', 'paused'])
  // A window that loses the focus may never hear of the release.
  await page.evaluate(() => window.dispatchEvent(new Event('blur')))
  expect(await states(), 'and goes on').toEqual(['running', 'running'])
  await page.mouse.move(at.x - 150, at.y)
  await page.mouse.up()
  await expect(panel).toBeVisible()

  // One on what isn't a button, too.
  await page.mouse.down()
  expect(await states()).toEqual(['paused', 'paused'])
  await page.mouse.up()
  expect(await states()).toEqual(['running', 'running'])
  await page.mouse.move(at.x, at.y)
  await page.mouse.down()
  expect(await states()).toEqual(['paused', 'paused'])
  await page.mouse.up()
  await expect(panel, 'the press counts').toHaveCount(0)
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
      // Where the room for the toasts is, so that none is over it.
      await scrollAll(panel, 'end')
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

test('a press from 768px leaves a long window where it is scrolled', async ({ page }) => {
  await page.setViewportSize({ width: 1024, height: 420 })
  const d = caseOf('recurring entry form')
  await d.ready(page)
  const panel = await openCase(page, d)
  const around = dimBehind(panel)
  // The file that has the rest of a sheet, and which a press is held by, is here.
  await expect.poll(() => around.locator('> .min-h-full').evaluate((el) => (el as HTMLElement).style.getPropertyValue('--head'))).not.toBe('')
  const button = accountTrigger(panel, 'account_id')
  await button.evaluate((el) => el.scrollIntoView({ block: 'center' }))
  const [scrolled, place] = [await around.evaluate((el) => el.scrollTop), await boxOf(button)]
  expect(scrolled, 'there is something to scroll back to').toBeGreaterThan(100)
  await page.mouse.move(place.left + 20, place.top + place.height / 2)
  await page.mouse.down()
  await drawn(page)
  expect([await around.evaluate((el) => el.scrollTop), await boxOf(button)], 'while it is held').toEqual([scrolled, place])
  await page.mouse.up()
  const list = await accountListOf(button)
  await drawn(page)
  expect([await around.evaluate((el) => el.scrollTop), await boxOf(button)], 'and after').toEqual([scrolled, place])
  const at = await boxOf(list)
  expect(Math.min(at.bottom, 420) - Math.max(at.top, 0), 'its list is in view').toBeGreaterThan(100)
})
