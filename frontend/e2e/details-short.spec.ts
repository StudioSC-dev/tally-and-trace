// STU-996: an entry's details where the title and the buttons would leave nothing between them: a phone on its side, one
// with its keyboard up, and a small one. All of the window scrolls there, so every field and button can be reached and
// pressed. Where there is room the buttons keep their place. The API is faked in the browser; there is no backend.
import { expect, test } from '@playwright/test'
import type { Locator, Page } from '@playwright/test'
import type { FullTransaction, Transaction } from '@tally-trace/shared'
import { expense, LONG_NAME, openActivity, rowById } from './support/activity'
import { endMoves } from './support/add'
import { bringIntoView, mockEntries, only, scrolls } from './support/entryDetails'
import { addRoutes, apiRoute } from './support/mockApi'
import { standInView } from './support/seenView'
import { detailsWindow, pressAtOnce } from './support/transactions'

const LONG = `${LONG_NAME} `.repeat(6).trim()
const ALL = only('can_edit', 'can_delete', 'can_post', 'can_revert')
const UNPOSTED = expense(9901, '2026-03-12', LONG, { is_posted: false, permissions: ALL })
const POSTED = expense(9902, '2026-03-12', LONG, { permissions: ALL, updated_at: '2026-03-12T01:00:00' })
const WARNING = 'This entry changed after you opened it.'

/** A phone's keyboard over a window that keeps its size takes the rest of `height`. */
const SCREENS: readonly { screen: string; width: number; height: number; seen: number; pushed?: number }[] = [
  { screen: 'a phone on its side', width: 740, height: 360, seen: 360 },
  { screen: 'a phone with its keyboard up', width: 360, height: 740, seen: 360 },
  { screen: 'a phone with its keyboard up and the page pushed up for it', width: 360, height: 740, seen: 360, pushed: 80 },
  { screen: 'a small phone', width: 320, height: 480, seen: 480 },
]
type Screen = (typeof SCREENS)[number]

const footer = (page: Page): Locator => page.getByTestId('details-footer')
const named = (page: Page, name: string): Locator => detailsWindow(page).getByRole('button', { name, exact: true })
/** Opens `row` with the whole window seen, then lets the keyboard come. */
async function open(page: Page, { width, height, seen, pushed = 0 }: Screen, row: Transaction): Promise<(next: { height: number; offsetTop: number }) => Promise<void>> {
  await page.setViewportSize({ width, height })
  const showing = await standInView(page, { height, offsetTop: 0 })
  await mockEntries(page, [UNPOSTED, POSTED])
  await openActivity(page)
  await page.waitForLoadState('networkidle')
  await rowById(page, row.id).getByTestId('row-open').click()
  await expect(detailsWindow(page)).toHaveCount(1)
  if (row.id === UNPOSTED.id) await named(page, 'Mark as posted').click()
  if (seen < height) await showing({ height: seen, offsetTop: pushed })
  await endMoves(page)
  return showing
}

/** Scrolls each control of the window to where it is seen whole, and makes sure that a press there is its own. */
async function reachAll(page: Page, { width, seen, pushed = 0 }: Screen): Promise<string[]> {
  const controls = detailsWindow(page).locator('button, input, a[href]')
  const reached: string[] = []
  for (const control of await controls.all()) {
    const name = await control.evaluate((el) => el.getAttribute('aria-label') ?? ((el as HTMLElement).innerText.trim() || el.id || el.getAttribute('placeholder') || el.tagName))
    await bringIntoView(control)
    const at = await control.evaluate((el) => {
      const { left, top, right, bottom } = el.getBoundingClientRect()
      const hit = document.elementFromPoint((left + right) / 2, (top + bottom) / 2)
      return { left, top, right, bottom, own: hit !== null && (el.contains(hit) || (hit instanceof HTMLLabelElement && hit.control === el)) }
    })
    expect.soft(at.own, `${name}: a press on it is its own`).toBe(true)
    // A sheet ends with the screen, where a scroll stops at a whole pixel.
    expect.soft([at.left >= 0, at.top >= pushed, at.right <= width, at.bottom < pushed + seen + 1], `${name}: seen whole`).toEqual([true, true, true, true])
    reached.push(name)
  }
  return reached
}

for (const screen of SCREENS) {
  test(`details on a short screen: ${screen.screen}, the posting form open`, async ({ page }) => {
    await open(page, screen, UNPOSTED)
    const sent: { path: string; body: unknown }[] = []
    await page.route('**/api/v1/transactions/9901*', async (route) => {
      if (route.request().method() === 'GET') return route.fallback()
      sent.push({ path: `${route.request().method()} ${new URL(route.request().url()).pathname}`, body: route.request().postDataJSON() })
      return route.fulfill({ json: { ...UNPOSTED, is_posted: true } })
    })
    await expect.poll(() => scrolls(page)).toBe('all of it')
    const reached = await reachAll(page, screen)
    for (const name of ['Close actions modal', 'posting-form-date', 'Save posted amount', 'Cancel', 'Upload receipt', 'Mark as posted', 'Edit transaction', 'Delete transaction']) expect(reached).toContain(name)
    await page.getByTestId('posting-form-date').fill('2026-03-11')
    await detailsWindow(page).getByPlaceholder('0.00').fill('95')
    await named(page, 'Save posted amount').click()
    await expect.poll(() => sent.length).toBe(1)
    expect(sent[0].body).toMatchObject({ is_posted: true, amount: 95 })
  })

  test(`details on a short screen: ${screen.screen}, refused with Load the latest`, async ({ page }) => {
    await open(page, screen, POSTED)
    await page.route('**/api/v1/transactions/9902*', async (route) => {
      if (route.request().method() !== 'PUT') return route.fallback()
      return route.fulfill({ status: 409, json: { detail: { code: 'stale_copy', message: 'This transaction changed since you opened it; reload it and try again' } } })
    })
    await addRoutes(page, [apiRoute<FullTransaction>('GET', '/transactions/9902', { ...POSTED, description: 'Changed elsewhere', updated_at: '2026-03-12T02:00:00' })])
    await pressAtOnce(named(page, 'Mark as not posted'))
    const alert = detailsWindow(page).getByTestId('transaction-action-error')
    await expect(alert).toHaveText(WARNING)
    // Said where the press was, without a scroll.
    const box = await alert.boundingBox()
    expect([box!.y >= (screen.pushed ?? 0), box!.y + box!.height <= (screen.pushed ?? 0) + screen.seen], 'the warning is seen').toEqual([true, true])
    await expect.poll(() => scrolls(page)).toBe('all of it')
    const reached = await reachAll(page, screen)
    for (const name of ['Close actions modal', 'Upload receipt', 'Load the latest', 'Mark as not posted', 'Edit transaction', 'Delete transaction']) expect(reached).toContain(name)
    await named(page, 'Load the latest').click()
    await expect(detailsWindow(page).getByRole('heading', { name: 'Changed elsewhere', exact: true })).toBeVisible()
    await expect(alert).toHaveCount(0)
    await named(page, 'Delete transaction').click()
    await expect(page.getByTestId('confirm-dialog')).toBeVisible()
  })
}

test('details on a short screen: back to a longer one, the line being read and the focus stay', async ({ page }) => {
  const [, screen] = SCREENS
  const showing = await open(page, screen, UNPOSTED)
  await expect.poll(() => scrolls(page)).toBe('all of it')
  const button = named(page, 'Edit transaction')
  await button.focus()
  const line = detailsWindow(page).getByText('Verify the received amount', { exact: false })
  // The window is a sheet, whose top moves: the line keeps its place in it.
  const placeOf = async (): Promise<number> => (await line.boundingBox())!.y - (await detailsWindow(page).getByTestId('transaction-details').boundingBox())!.y
  // As a reader scrolls, with the focus on the button.
  await line.evaluate((el) => el.closest('[data-window-scrolls]')!.scrollBy(0, el.getBoundingClientRect().top - 250))
  await endMoves(page)
  await expect(line).toBeInViewport({ ratio: 1 })
  const before = await placeOf()
  await showing({ height: screen.height, offsetTop: 0 })
  await expect.poll(() => scrolls(page)).toBe('the part between')
  await endMoves(page)
  expect(Math.abs((await placeOf()) - before), 'the line is where it was').toBeLessThanOrEqual(2)
  await expect(line).toBeInViewport({ ratio: 1 })
  expect(await line.evaluate((el) => el.getBoundingClientRect().top - document.querySelector('.dialog-head')!.getBoundingClientRect().bottom), 'clear of the title').toBeGreaterThan(0)
  await expect(button).toBeFocused()
})

test('details on a short screen: with room, only the part between scrolls and the buttons are in view', async ({ page }) => {
  const [, screen] = SCREENS
  const showing = await open(page, { ...screen, seen: screen.height }, UNPOSTED)
  const { width, height, seen } = screen
  expect(await scrolls(page)).toBe('the part between')
  await expect(footer(page)).toBeInViewport({ ratio: 1 })
  // The keyboard comes over the field one types in, which is brought back into sight, and goes.
  const date = page.getByTestId('posting-form-date')
  await date.focus()
  await showing({ height: seen, offsetTop: 0 })
  await expect.poll(() => scrolls(page)).toBe('all of it')
  await expect.poll(async () => { const box = await date.boundingBox(); return box!.y >= 0 && box!.y + box!.height <= seen }, 'the field is seen').toBe(true)
  await expect(date).toBeFocused()
  const inside = await detailsWindow(page).getByTestId('transaction-details').boundingBox()
  expect([inside!.y >= 0, inside!.y + inside!.height <= seen, inside!.width <= width], 'the window is over the keyboard').toEqual([true, true, true])
  await showing({ height, offsetTop: 0 })
  await expect.poll(() => scrolls(page)).toBe('the part between')
  await expect(footer(page)).toBeInViewport({ ratio: 1 })
  await expect(date).toBeInViewport({ ratio: 1 })
})
