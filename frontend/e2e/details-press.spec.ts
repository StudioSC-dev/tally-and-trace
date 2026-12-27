// STU-996: a button of an entry's details stays under a held press, whatever goes on around the window: it is centred
// over the toasts and grows with what it says, so it has another place when either changes. And a button that acts at
// once does nothing for the second press of a double one, whose first opened the window. By mouse and by finger, with a
// clock that only the test moves. The API is faked in the browser; there is no backend.
import { expect, test } from '@playwright/test'
import type { Locator, Page } from '@playwright/test'
import type { FullTransaction } from '@tally-trace/shared'
import { expense, holdReads, openActivity, rowById } from './support/activity'
import { endMoves } from './support/add'
import { pressAt } from './support/press'
import { bringIntoView, mockEntries, only, scrolls } from './support/entryDetails'
import { HOUSEHOLD_NOW } from './support/fixtures/household'
import { stopClock } from './support/saves'
import { standInView } from './support/seenView'
import { detailsWindow } from './support/transactions'

const ALL = only('can_edit', 'can_delete', 'can_post', 'can_revert')
const [OLD, SHORT, LONG] = [
  expense(9861, '2026-03-12', 'Old one', { permissions: ALL }),
  expense(9862, '2026-03-12', 'Printer ink', { permissions: ALL }),
  expense(9863, '2026-03-12', 'Printer', { permissions: ALL, receipt_url: '/api/v1/transactions/9863/receipt' }),
]
/** How long a toast that says it is done stays, and how long a finger's click may take (Toast.tsx, heldPress.ts). */
const [TOAST_MS, CLICK_MS] = [6000, 500]
/** The longest a double press takes (doublePress.ts). */
const DOUBLE_MS = 500
const PICTURE = '<svg xmlns="http://www.w3.org/2000/svg" width="300" height="500"/>'

const toast = (page: Page): Locator => page.getByTestId('save-toast')
const named = (page: Page, name: string): Locator => detailsWindow(page).getByRole('button', { name, exact: true })
const placeOf = (el: Locator): Promise<number[]> => el.evaluate((one) => { const box = one.getBoundingClientRect(); return [box.left, box.top, box.width, box.height] })

/** Deletes the old entry, whose toast is what comes and goes. Gives what lets the server answer. */
async function deleteOld(page: Page, answer: 'done' | 'refused'): Promise<() => void> {
  let reply: () => void = () => undefined
  const held = new Promise<void>((go) => (reply = go))
  await page.route('**/api/v1/transactions/9861*', async (route) => {
    if (route.request().method() !== 'DELETE') return route.fallback()
    await held
    return answer === 'done' ? route.fulfill({ json: { message: 'Transaction deleted successfully' } }) : route.fulfill({ status: 400, json: { detail: 'This entry is reconciled.' } })
  })
  await rowById(page, OLD.id).getByTestId('row-open').click()
  await named(page, 'Delete transaction').click()
  const asked = page.waitForRequest((request) => request.method() === 'DELETE')
  await page.getByTestId('confirm-dialog').getByRole('button', { name: 'Delete transaction' }).click()
  await asked
  await expect(detailsWindow(page)).toHaveCount(0)
  return reply
}
async function openRow(page: Page, id: number): Promise<void> {
  await rowById(page, id).getByTestId('row-open').click()
  await expect(detailsWindow(page)).toHaveCount(1)
}

/** What can happen by itself while a button is held down. Each opens the details, and gives what happens then. */
const HELD: readonly { what: string; open: (page: Page) => Promise<() => Promise<void>> }[] = [
  {
    what: 'the toast of a save goes',
    open: async (page) => {
      const reply = await deleteOld(page, 'done')
      reply()
      await expect(toast(page)).toHaveCount(1)
      await expect(toast(page).getByTestId('save-toast-state')).toHaveText('Deleted')
      await openRow(page, SHORT.id)
      return async () => {
        await expect(toast(page), 'still there').toHaveCount(1)
        await page.clock.runFor(TOAST_MS)
        await expect(toast(page)).toHaveCount(0)
      }
    },
  },
  {
    what: 'a save is refused',
    open: async (page) => {
      const reply = await deleteOld(page, 'refused')
      await openRow(page, SHORT.id)
      return async () => {
        reply()
        await expect(toast(page).getByRole('button', { name: 'Discard' })).toHaveCount(1)
      }
    },
  },
  {
    what: "the receipt's picture comes",
    open: async (page) => {
      await page.route('**/api/v1/transactions/9863/receipt', (route) => route.fulfill({ contentType: 'image/svg+xml', body: PICTURE }))
      const { replies } = await holdReads(page, (path) => path.endsWith('/receipt'))
      await openRow(page, LONG.id)
      await named(page, 'View receipt').click()
      await expect.poll(() => replies.length).toBe(1)
      return async () => {
        await replies[0].let()
        await expect.poll(() => detailsWindow(page).getByTestId('receipt-preview').evaluate((img) => img.getBoundingClientRect().height)).toBeGreaterThan(100)
      }
    },
  },
]
/** What each button does once let go of. */
const DOES: Readonly<Record<string, (page: Page) => Locator>> = {
  'Edit transaction': (page) => page.getByRole('heading', { name: 'Edit entry' }),
  'Delete transaction': (page) => page.getByTestId('confirm-dialog'),
  'Close actions modal': (page) => page.locator('body:not(:has([data-testid="transaction-details"]))'),
}

/** A press on `button`, near its corner, by mouse or finger. */
async function pressOn(page: Page, way: 'mouse' | 'finger', button: Locator): Promise<(at?: { x: number; y: number }) => Promise<void>> {
  const [left, top, width, height] = await placeOf(button)
  const at = { x: left + width - 4, y: top + height - 4 }
  if (way === 'mouse') {
    await page.mouse.move(at.x, at.y)
    await page.mouse.down()
    return async (away) => {
      if (away) await page.mouse.move(away.x, away.y)
      await page.mouse.up()
    }
  }
  const screen = await page.context().newCDPSession(page)
  await screen.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [at] })
  return async (away) => {
    if (away) await screen.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [away] })
    await screen.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
  }
}

async function openPage(page: Page): Promise<void> {
  await page.clock.install({ time: HOUSEHOLD_NOW })
  await mockEntries(page, [OLD, SHORT, LONG])
  await openActivity(page)
  await page.waitForLoadState('networkidle')
  // The entry form's code is here before the clock stops.
  await openRow(page, SHORT.id)
  await named(page, 'Edit transaction').click()
  await expect(DOES['Edit transaction'](page)).toBeVisible()
  await page.getByRole('dialog').getByRole('button', { name: 'Close', exact: true }).click()
  await expect(DOES['Edit transaction'](page)).toHaveCount(0)
  await stopClock(page)
}

for (const way of ['mouse', 'finger'] as const) {
  for (const { what, open } of HELD)
    for (const name of Object.keys(DOES))
      test(`a press held on the details by ${way}: ${what}, on ${name}`, async ({ page }) => {
        await openPage(page)
        const meanwhile = await open(page)
        await endMoves(page)
        const button = named(page, name)
        const before = await placeOf(button)
        const letGo = await pressOn(page, way, button)
        await meanwhile()
        expect(await placeOf(button), 'it stays under the press').toEqual(before)
        await expect(DOES[name](page), 'nothing is done on the way down').toHaveCount(0)
        await letGo()
        await expect(DOES[name](page), 'the press counts').toHaveCount(1)
      })

  // Then the page's own rule gives every change of size one frame of its own, and the press froze the window mid-change.
  for (const name of Object.keys(DOES))
    test(`a press held on the details by ${way}: with animations off, on ${name}`, async ({ page }) => {
      await page.emulateMedia({ reducedMotion: 'reduce' })
      await openPage(page)
      await openRow(page, SHORT.id)
      const button = named(page, name)
      const before = await placeOf(button)
      const letGo = await pressOn(page, way, button)
      expect(await placeOf(button), 'it stays under the press').toEqual(before)
      await letGo()
      await expect(DOES[name](page), 'the press counts').toHaveCount(1)
    })

  // On a short screen all of the window scrolls. Which part does is never changed under a press.
  for (const { what, open } of HELD)
    for (const name of ['Edit transaction', 'Delete transaction'])
      test(`a press held on the details by ${way}: on a short screen, ${what}, on ${name}`, async ({ page }) => {
        await page.setViewportSize({ width: 740, height: 360 })
        await openPage(page)
        const meanwhile = await open(page)
        expect(await scrolls(page)).toBe('all of it')
        const button = named(page, name)
        await bringIntoView(button)
        await endMoves(page)
        const before = await placeOf(button)
        const letGo = await pressOn(page, way, button)
        await meanwhile()
        // What grows over it is made up for in the scroll as the next frame is drawn, and the reading can come before that.
        await expect.poll(() => placeOf(button), 'it stays under the press').toEqual(before)
        await letGo()
        await expect(DOES[name](page), 'the press counts').toHaveCount(1)
      })

  for (const [what, from, to] of [['comes', 740, 360], ['goes', 360, 740]] as const)
    test(`a press held on the details by ${way}: the keyboard ${what}`, async ({ page }) => {
      await page.setViewportSize({ width: 360, height: 740 })
      const showing = await standInView(page, { height: 740, offsetTop: 0 })
      await openPage(page)
      await openRow(page, SHORT.id)
      await showing({ height: from, offsetTop: 0 })
      const [first, then] = from === 740 ? ['the part between', 'all of it'] : ['all of it', 'the part between']
      await expect.poll(() => scrolls(page)).toBe(first)
      const button = named(page, 'Edit transaction')
      await bringIntoView(button)
      await endMoves(page)
      const before = await placeOf(button)
      const letGo = await pressOn(page, way, button)
      await showing({ height: to, offsetTop: 0 })
      // The library says so to the window a moment later.
      await expect.poll(() => detailsWindow(page).evaluate((el) => [el, ...el.querySelectorAll<HTMLElement>('*')].map((one) => (one as HTMLElement).style.getPropertyValue('--visual-viewport-height')).find(Boolean))).toBe(`${to}px`)
      expect(await placeOf(button), 'it stays under the press').toEqual(before)
      expect(await scrolls(page), 'nothing changes in the middle of it').toBe(first)
      const [left, top] = await placeOf(detailsWindow(page).getByRole('heading', { level: 2 }))
      if (to === 740) {
        await letGo()
        await expect(DOES['Edit transaction'](page), 'the press counts').toHaveCount(1)
        return
      }
      await letGo({ x: left + 8, y: top + 8 })
      await page.clock.runFor(CLICK_MS)
      await expect(DOES['Edit transaction'](page)).toHaveCount(0)
      expect(await scrolls(page), 'and it does once let go of').toBe(then)
    })

  test(`a press held on the details by ${way}: a refusal takes the room there was`, async ({ page }) => {
    // As high as leaves a little more than the least room before the refusal, and less after it.
    await page.setViewportSize({ width: 360, height: 600 })
    await openPage(page)
    let answer: () => void = () => undefined
    const held = new Promise<void>((go) => (answer = go))
    await page.route('**/api/v1/transactions/9862*', async (route) => {
      if (route.request().method() !== 'PUT') return route.fallback()
      await held
      return route.fulfill({ status: 409, json: { detail: { code: 'stale_copy', message: 'This transaction changed since you opened it; reload it and try again' } } })
    })
    await openRow(page, SHORT.id)
    await page.clock.runFor(DOUBLE_MS)
    await named(page, 'Mark as not posted').click()
    await expect(named(page, 'Saving…')).toHaveCount(1)
    expect(await scrolls(page)).toBe('the part between')
    await endMoves(page)
    const button = named(page, 'Close actions modal')
    const before = await placeOf(button)
    const letGo = await pressOn(page, way, button)
    answer()
    await expect(named(page, 'Load the latest')).toHaveCount(1)
    // All that it draws of the refusal is drawn while the press is held.
    await page.clock.runFor(1000)
    expect(await placeOf(button), 'it stays under the press').toEqual(before)
    expect(await scrolls(page), 'nothing changes in the middle of it').toBe('the part between')
    const [left, top] = await placeOf(detailsWindow(page).getByRole('heading', { level: 2 }))
    await letGo({ x: left + 8, y: top + 8 })
    await page.clock.runFor(CLICK_MS)
    expect(await scrolls(page), 'and it does once let go of').toBe('all of it')
    await expect(named(page, 'Load the latest'), 'the refusal is in view').toBeInViewport({ ratio: 1 })
  })

  test(`a press held on the details by ${way}: let go of over the name, the window takes its new place`, async ({ page }) => {
    await openPage(page)
    // A sheet keeps a toast's room until it closes, so on a phone it is one more that comes.
    const meanwhile = await HELD[page.viewportSize()!.width < 768 ? 1 : 0].open(page)
    await endMoves(page)
    const button = named(page, 'Edit transaction')
    const before = await placeOf(button)
    const letGo = await pressOn(page, way, button)
    await meanwhile()
    const [left, top] = await placeOf(detailsWindow(page).getByRole('heading', { level: 2 }))
    await letGo({ x: left + 8, y: top + 8 })
    await page.clock.runFor(CLICK_MS)
    await expect(detailsWindow(page)).toHaveCount(1)
    await expect(DOES['Edit transaction'](page)).toHaveCount(0)
    expect(await placeOf(button), 'there is more room without the toast, or less with it').not.toEqual(before)
    // The place it has when it is opened anew.
    const after = await placeOf(button)
    await named(page, 'Close actions modal').click()
    await openRow(page, SHORT.id)
    await endMoves(page)
    expect(await placeOf(button)).toEqual(after)
  })
}

// ─── The second press of a double one ───────────────────────────────────────────────────────────

const REVERT = 'Mark as not posted'
const POST = 'Mark as posted'

/** Fills Activity with entries alike, and opens the first to learn where its button stands. Gives that place, on a row. */
async function rowUnder(page: Page, name: string, patch: Partial<FullTransaction>): Promise<{ at: { x: number; y: number }; id: number; sent: string[] }> {
  // At the bottom of a phone the tab bar would be under the last button of a sheet, so there it has one more.
  const more = page.viewportSize()!.width < 768 && patch.permissions ? { permissions: { ...patch.permissions, can_delete: true } } : {}
  const rows = Array.from({ length: 24 }, (_, i) => expense(9870 + i, '2026-03-12', 'Printer ink', { ...patch, ...more }))
  await page.clock.install({ time: HOUSEHOLD_NOW })
  await mockEntries(page, rows)
  const sent: string[] = []
  await page.route('**/api/v1/**', async (route) => {
    const request = route.request()
    if (request.method() === 'GET') return route.fallback()
    const path = new URL(request.url()).pathname.replace('/api/v1', '')
    sent.push(`${request.method()} ${path}`)
    const row = rows.find((one) => path.includes(String(one.id))) ?? rows[0]
    return route.fulfill({ json: { ...row, is_posted: !row.is_posted } })
  })
  await openActivity(page)
  await page.waitForLoadState('networkidle')
  await openRow(page, rows[0].id)
  await endMoves(page)
  const [left, top, width, height] = await placeOf(named(page, name))
  const at = { x: left + width / 2, y: top + height / 2 }
  await page.keyboard.press('Escape')
  await expect(detailsWindow(page)).toHaveCount(0)
  await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }))
  const id = await page.evaluate(({ x, y }) => Number(document.elementFromPoint(x, y)?.closest('[data-testid="row"]')?.getAttribute('data-transaction-id')), at)
  expect(id, 'a row lies where the button will be').toBeGreaterThan(0)
  await stopClock(page)
  return { at, id, sent }
}
const nameAt = (page: Page, at: { x: number; y: number }): Promise<string | undefined> =>
  page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.closest('button')?.innerText.trim(), at)
/** What would tell that a button is off or at work. Its hover and pressed looks are every button's. */
const looksOf = (page: Page, name: string): Promise<unknown> =>
  named(page, name).evaluate((el: HTMLButtonElement) => { const { color, opacity, cursor } = getComputedStyle(el); return [el.innerText, el.disabled, el.getAttribute('aria-disabled'), color, opacity, cursor] })

const AT_ONCE: readonly { name: string; patch: Partial<FullTransaction>; what: string }[] = [
  { name: REVERT, patch: { permissions: only('can_edit', 'can_delete', 'can_revert') }, what: 'PUT' },
  // Someone who may post but not edit is asked nothing, so this one is sent at once too.
  { name: POST, patch: { is_posted: false, permissions: only('can_post') }, what: 'PUT' },
]
for (const { name, patch, what } of AT_ONCE) {
  for (const way of ['mouse', 'finger'] as const)
    test(`a double press on a row by ${way}: ${name} under it does nothing, and works right after`, async ({ page }) => {
      const { at, id, sent } = await rowUnder(page, name, patch)
      await pressAt(page, way, at)
      await expect(detailsWindow(page)).toHaveCount(1)
      await endMoves(page)
      expect(await nameAt(page, at), 'the button is where the row was').toBe(name)
      const looks = await looksOf(page, name)
      await pressAt(page, way, at)
      await page.clock.runFor(DOUBLE_MS - 1)
      await pressAt(page, way, at)
      expect(await looksOf(page, name), 'it looks as before').toEqual(looks)
      await expect(named(page, name), 'nor has it the focus').not.toBeFocused()
      expect(sent).toEqual([])
      await page.clock.runFor(1)
      await pressAt(page, way, at)
      // One alone, so neither of the others was sent late.
      await expect.poll(() => sent.map((one) => one.replace(/^(\w+) .*?(\d+).*$/, '$1 $2'))).toEqual([`${what} ${id}`])
    })

  for (const key of ['Enter', 'Space', 'a screen reader'] as const)
    test(`a press on ${name} as the window opens: by ${key} it counts`, async ({ page }) => {
      const { at, sent } = await rowUnder(page, name, patch)
      await pressAt(page, 'mouse', at)
      const button = named(page, name)
      if (key === 'a screen reader') await button.evaluate((el: HTMLElement) => el.click())
      else {
        await button.focus()
        await page.keyboard.press(key)
      }
      await expect.poll(() => sent.length).toBe(1)
    })
}

// "Load the latest" goes once it is done, and the button that acts at once comes, changes or moves.
const STALE = { status: 409, json: { detail: { code: 'stale_copy', message: 'This transaction changed since you opened it; reload it and try again' } } }
const LATEST: readonly { what: string; to: string; first: Partial<FullTransaction>; latest: Partial<FullTransaction> }[] = [
  { what: 'posted, and not any more', to: POST, first: { permissions: only('can_revert') }, latest: { is_posted: false, permissions: only('can_post') } },
  { what: 'posted, and still so', to: REVERT, first: { permissions: ALL }, latest: { permissions: ALL } },
]
for (const { what, to, first, latest } of LATEST)
  for (const way of ['mouse', 'finger'] as const)
    test(`a double press on Load the latest by ${way}: ${what}`, async ({ page }) => {
      const row = expense(9871, '2026-03-12', 'Printer ink', { ...first, updated_at: '2026-03-12T01:00:00' })
      const now = expense(9871, '2026-03-12', 'Changed elsewhere', { ...latest, updated_at: '2026-03-12T02:00:00' })
      await page.clock.install({ time: HOUSEHOLD_NOW })
      await mockEntries(page, [row])
      let stale = true
      const sent: string[] = []
      await page.route('**/api/v1/transactions/9871*', async (route) => {
        const method = route.request().method()
        if (method === 'GET') return route.fulfill({ json: now })
        sent.push(method)
        return route.fulfill(stale ? STALE : { json: { ...now, is_posted: !now.is_posted } })
      })
      await openActivity(page)
      await page.waitForLoadState('networkidle')
      await openRow(page, row.id)
      await stopClock(page)
      await named(page, REVERT).click()
      const load = named(page, 'Load the latest')
      await expect(load).toHaveCount(1)
      expect(sent).toEqual(['PUT'])
      stale = false
      // Whatever was drawn of the refusal is long over.
      await page.clock.runFor(DOUBLE_MS * 4)
      await endMoves(page)
      const middleOf = async (button: Locator): Promise<{ x: number; y: number }> => {
        const [left, top, width, height] = await placeOf(button)
        return { x: left + width / 2, y: top + height / 2 }
      }
      await pressAt(page, way, await middleOf(load))
      await expect(detailsWindow(page).getByRole('heading', { name: 'Changed elsewhere', exact: true })).toHaveCount(1)
      await expect(load).toHaveCount(0)
      await endMoves(page)
      const at = await middleOf(named(page, to))
      await pressAt(page, way, at)
      await page.clock.runFor(DOUBLE_MS - 1)
      await pressAt(page, way, at)
      await expect(named(page, to)).not.toBeFocused()
      expect(sent, 'nothing more is sent').toEqual(['PUT'])
      await page.clock.runFor(1)
      await pressAt(page, way, at)
      await expect.poll(() => sent, 'one after that counts').toEqual(['PUT', 'PUT'])
    })

// Once it is taken back the other button stands in its place.
for (const way of ['mouse', 'finger'] as const)
  test(`a double press on Mark as not posted by ${way} is not a press on Mark as posted`, async ({ page }) => {
    const { at, sent } = await rowUnder(page, REVERT, { permissions: only('can_revert', 'can_post') })
    await pressAt(page, way, at)
    await expect(detailsWindow(page)).toHaveCount(1)
    await endMoves(page)
    await page.clock.runFor(DOUBLE_MS)
    await pressAt(page, way, at)
    await expect(named(page, POST)).toHaveCount(1)
    expect(await nameAt(page, at), 'the button is where the other was').toBe(POST)
    await pressAt(page, way, at)
    await page.clock.runFor(DOUBLE_MS - 1)
    await pressAt(page, way, at)
    expect(sent).toHaveLength(1)
    await page.clock.runFor(1)
    await pressAt(page, way, at)
    await expect.poll(() => sent.length, 'one after that counts').toBe(2)
  })
