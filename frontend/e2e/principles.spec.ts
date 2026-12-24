// STU-1003: the five interaction rules (docs/interaction-principles.md, 6 to 10), on the pages they were added to. The
// API is faked in the browser with the shared household fixture; replies and page files are held where a test needs time
// to stand still.
import { expect, test } from '@playwright/test'
import type { Locator, Page } from '@playwright/test'
import type { BudgetEntry, PaginatedResponse, ScheduledList, Transaction } from '@tally-trace/shared'
import { HOUSEHOLD_NOW, household, householdRoutes } from './support/fixtures/household'
import { mockApi, queryRoute } from './support/mockApi'
import { signedIn } from './support/signedIn'

const READY_MS = 15_000

async function signedInHousehold(page: Page): Promise<void> {
  await signedIn(page, household.user)
  await mockApi(page, [
    ...householdRoutes(household),
    queryRoute<PaginatedResponse<Transaction>>('GET', '/transactions/', () => ({ items: household.transactions, total: household.transactions.length, has_more: false, skip: 0, limit: 100 })),
    queryRoute<ScheduledList>('GET', '/transactions/scheduled', () => ({ items: [], has_more: false, next_cursor: null }) as unknown as ScheduledList),
    queryRoute<PaginatedResponse<BudgetEntry>>('GET', '/budget-entries/', () => ({ items: household.entries, total: household.entries.length, has_more: false, skip: 0, limit: 200 })),
  ])
}

const heading = (page: Page, name: string): Locator => page.getByRole('heading', { level: 1, name })
/** The link to a page in the bar on screen: the top bar on a desktop, the bottom tabs on a phone. */
const tab = (page: Page, name: string): Locator => page.locator('nav').getByRole('link', { name, exact: true }).filter({ visible: true })
const loadingState = (page: Page): Locator => page.locator('#main-content [role="status"] [data-testid="spinner"]').filter({ visible: true })
/** The region a slow page change is announced in. It is there, empty, all the time. */
const signRegion = (page: Page): Locator => page.locator('#main-content > [role="status"].page-sign')

/** Holds a page's file until it is released or refused. `asked` resolves once it has been asked for. */
async function holdFile(page: Page, name: string): Promise<{ asked: Promise<void>; release: () => void; fail: () => void }> {
  let settle: (ok: boolean) => void = () => undefined
  let seen: () => void = () => undefined
  const settled = new Promise<boolean>((resolve) => (settle = resolve))
  const asked = new Promise<void>((resolve) => (seen = resolve))
  await page.route(`**/assets/${name}-*.js`, async (route) => {
    seen()
    if (await settled) await route.continue()
    else await route.abort()
  })
  return { asked, release: () => settle(true), fail: () => settle(false) }
}

/** Home, settled, with the clock standing still from here on. */
async function onHome(page: Page): Promise<void> {
  await page.clock.install({ time: HOUSEHOLD_NOW })
  await signedInHousehold(page)
  await page.goto('/')
  await expect(heading(page, 'Dashboard')).toBeVisible({ timeout: READY_MS })
  await expect(page.getByRole('heading', { name: 'Available cash' })).toBeVisible({ timeout: READY_MS })
  await page.waitForLoadState('networkidle')
  await page.clock.runFor(1000)
}

const pause = (page: Page): Promise<void> => page.clock.pauseAt(new Date(HOUSEHOLD_NOW.getTime() + 60_000))

/** Where everything on the page is. */
const layout = (page: Page): Promise<string[]> =>
  page.evaluate(() =>
    [...document.querySelectorAll('[data-route-root] *')].map((element) => {
      const box = element.getBoundingClientRect()
      return `${element.tagName} ${box.x} ${box.y} ${box.width} ${box.height}`
    }),
  )

/** What is on top at the middle of the label. */
const atLabel = (page: Page): Promise<{ inSign: boolean; inDialog: boolean; inPage: boolean }> =>
  page.evaluate(() => {
    const box = document.querySelector('.page-sign > span')!.getBoundingClientRect()
    const hit = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2)
    return { inSign: !!hit?.closest('.page-sign'), inDialog: !!hit?.closest('.modal-backdrop'), inPage: !!hit?.closest('[data-route-root], #main-content') }
  })

/** Notes, from now on, whether the label was ever shown. */
async function watchSign(page: Page): Promise<() => Promise<boolean>> {
  await page.evaluate(() => {
    const seen = window as unknown as { signed: boolean }
    seen.signed = false
    new MutationObserver(() => {
      if (document.querySelector('.page-sign')?.textContent) seen.signed = true
    }).observe(document.body, { subtree: true, childList: true, characterData: true })
  })
  return () => page.evaluate(() => (window as unknown as { signed: boolean }).signed)
}

test.describe('a slow page change says so (AC1, AC2)', () => {
  test('page change answers', async ({ page }) => {
    await onHome(page)
    const file = await holdFile(page, 'Accounts')
    await expect(signRegion(page), 'the region is there before the wait').toHaveCount(1)
    await expect(signRegion(page)).toHaveText('')
    await pause(page)
    const before = await layout(page)

    await tab(page, 'Accounts').click()
    await file.asked
    await page.clock.runFor(250)
    await expect(page.getByText('Opening…')).toHaveCount(0)
    await page.clock.runFor(150)
    await expect(signRegion(page).getByText('Opening…')).toBeVisible()
    await expect(signRegion(page)).toHaveText('Opening…')
    await expect(heading(page, 'Dashboard'), 'the old page stays').toBeVisible()
    expect(await layout(page), 'nothing on it moves or changes size').toEqual(before)

    const bar = await page.locator('nav.spine').boundingBox()
    const label = await signRegion(page).locator('span').boundingBox()
    expect(label!.y, 'below the top bar').toBeGreaterThanOrEqual(bar!.y + bar!.height)
    expect(label!.y - (bar!.y + bar!.height)).toBeLessThan(24)
    expect(Math.abs(label!.x + label!.width / 2 - page.viewportSize()!.width / 2), 'centred').toBeLessThan(8)
    expect(await atLabel(page), 'a press goes through to the page').toEqual({ inSign: false, inDialog: false, inPage: true })
    const animated = await page.evaluate(() => document.getAnimations().filter((a) => (a.effect as KeyframeEffect).target?.closest('.page-sign')).length)
    expect(animated, 'nothing animates for it').toBe(0)

    await page.clock.runFor(700)
    await expect(loadingState(page), 'after a second, the loading state').toBeVisible()
    await expect(page.getByText('Opening…')).toHaveCount(0)
    await expect(heading(page, 'Dashboard')).toBeHidden()
    await page.clock.resume()
    file.release()
    await expect(heading(page, 'Accounts')).toBeVisible({ timeout: READY_MS })
  })

  test('page change answers under an open dialog', async ({ page }) => {
    await onHome(page)
    await page.getByTestId('payable-open').filter({ hasText: 'HSBC Red Mastercard statement' }).click()
    await expect(page.getByTestId('payable-dialog')).toBeVisible()
    const file = await holdFile(page, 'Accounts')
    await pause(page)
    await page.evaluate(() => window.history.pushState({}, '', '/accounts'))
    await file.asked
    await page.clock.runFor(400)
    await expect(signRegion(page)).toHaveText('Opening…')
    expect(await atLabel(page), 'the dialog covers the label').toMatchObject({ inSign: false, inDialog: true })
    file.release()
  })

  test('a fast page change shows nothing', async ({ page }) => {
    await onHome(page)
    const file = await holdFile(page, 'Accounts')
    await pause(page)
    const shown = await watchSign(page)
    await tab(page, 'Accounts').click()
    await file.asked
    await page.clock.runFor(250)
    file.release()
    await expect(heading(page, 'Accounts')).toBeVisible({ timeout: READY_MS })
    await page.clock.runFor(1000)
    expect(await shown()).toBe(false)
  })

  test('the page sign clears', async ({ page }) => {
    await onHome(page)
    // After a failed file.
    const refused = await holdFile(page, 'Allocations')
    await pause(page)
    await tab(page, 'Allocations').click()
    await refused.asked
    await page.clock.runFor(400)
    await expect(signRegion(page)).toHaveText('Opening…')
    refused.fail()
    await expect(page.getByTestId('page-unavailable')).toBeVisible({ timeout: READY_MS })
    await expect(signRegion(page)).toHaveText('')

    // After Back.
    await tab(page, 'Dashboard').click()
    await expect(heading(page, 'Dashboard')).toBeVisible({ timeout: READY_MS })
    const left = await holdFile(page, 'Accounts')
    await tab(page, 'Accounts').click()
    await left.asked
    await page.clock.runFor(400)
    await expect(signRegion(page)).toHaveText('Opening…')
    await page.goBack()
    await expect(signRegion(page)).toHaveText('')
    await page.clock.runFor(2000)
    await expect(signRegion(page)).toHaveText('')
    await expect(heading(page, 'Dashboard')).toBeVisible()

    // Two picks leave one label and end on the second page.
    const second = await holdFile(page, 'Transactions')
    await tab(page, 'Accounts').click()
    await page.clock.runFor(200)
    await tab(page, 'Transactions').click()
    await second.asked
    await page.clock.runFor(200)
    await expect(page.getByText('Opening…'), 'one label, counted from the first pick').toHaveCount(1)

    // It is gone before the new page slides in, and is never part of what slides.
    await page.evaluate(() => {
      const seen = window as unknown as { slides: string[] }
      seen.slides = []
      const animate = Element.prototype.animate
      Element.prototype.animate = function (...args) {
        seen.slides.push(`${this.querySelector('.page-sign') ? 'holds the sign' : 'no sign inside'}, label "${document.querySelector('.page-sign')?.textContent ?? ''}"`)
        return animate.apply(this, args)
      }
    })
    second.release()
    await expect(heading(page, 'Transactions')).toBeVisible({ timeout: READY_MS })
    await expect(signRegion(page)).toHaveText('')
    await expect.poll(() => page.evaluate(() => (window as unknown as { slides: string[] }).slides)).toEqual(['no sign inside, label ""'])
  })
})

