// STU-998: on a phone every window but a question is a sheet, held by the bottom of the screen.
import { expect, test } from '@playwright/test'
import type { Locator, Page } from '@playwright/test'
import { endMoves } from './support/add'
import { DIALOGS, openCase, openPage, panelOf } from './support/dialogs'
import type { DialogCase } from './support/dialogs'
import { frameOf, headOf, sheetMoves } from './support/drag'
import { standInView } from './support/seenView'
import { asked, keepEditing } from './support/unsaved'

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
