// STU-1032: what went wrong and what is being deleted, in plain words, and one word for one thing.
import { expect, test } from '@playwright/test'
import type { Locator, Page } from '@playwright/test'
import { accountDetailRoutes, household, householdViewRoutes, mockHousehold } from './support/fixtures/household'
import { addRoutes, mockApi } from './support/mockApi'
import { shot } from './support/shot'

test.use({ locale: 'en-US' })

const PAYROLL = household.accounts.find((account) => account.name === 'BPI Payroll')!
const SHARER = household.user.id

const READY_MS = 15_000

/** Presses Tab until `target` has the focus, as a keyboard reader would. */
async function tabTo(page: Page, target: Locator): Promise<void> {
  await expect(async () => {
    await page.keyboard.press('Tab')
    await expect(target).toBeFocused({ timeout: 100 })
  }).toPass({ timeout: READY_MS, intervals: [0] })
}

test('page not found: signed in', async ({ page }) => {
  await mockHousehold(page, household)
  await page.goto('/no-such-page')
  await expect(page.getByRole('heading', { level: 1, name: 'Page not found' })).toBeVisible({ timeout: READY_MS })
  await expect(page.getByText('There is nothing at this address.')).toBeVisible()
  await expect(page.locator('main').getByRole('button')).toHaveText(['Go to Home'])
  await shot(page, 'not-found-signed-in')
  const home = page.getByRole('button', { name: 'Go to Home' })
  await tabTo(page, home)
  await page.keyboard.press('Enter')
  await expect(page).toHaveURL(/\/$/)
  await expect(page.getByTestId('due-next')).toBeVisible({ timeout: READY_MS })
})

test('page not found: signed out', async ({ page }) => {
  await mockApi(page, [])
  await page.goto('/no-such-page')
  await expect(page.getByRole('heading', { level: 1, name: 'Page not found' })).toBeVisible({ timeout: READY_MS })
  await expect(page.getByText('There is nothing at this address.')).toBeVisible()
  await expect(page.getByRole('button')).toHaveText(['Go to sign in'])
  await shot(page, 'not-found-signed-out')
  const signIn = page.getByRole('button', { name: 'Go to sign in' })
  await tabTo(page, signIn)
  await page.keyboard.press('Enter')
  await expect(page).toHaveURL(/\/login$/)
  await expect(page.getByRole('heading', { level: 1, name: 'Sign in' })).toBeVisible()
})

test('verify email without a token', async ({ page }) => {
  const api = await mockApi(page, [])
  await page.goto('/verify-email')
  await expect(page.getByRole('heading', { name: 'Verification failed' })).toBeVisible({ timeout: READY_MS })
  await expect(page.getByText('No verification token provided.')).toBeVisible()
  await shot(page, 'verify-without-token')
  await page.getByRole('button', { name: 'Go to login' }).click()
  await expect(page).toHaveURL(/\/login$/)
  expect(api.requests()).toEqual([])
})

// ─── A first load that fails ──────────────────────────────────────────────────────────────────────

/** A read that answers as the server does when it breaks, then as a lost connection, then as it should. */
async function breaking(page: Page, path: string): Promise<(now: 'offline' | 'mended') => void> {
  let state: 'broken' | 'offline' | 'mended' = 'broken'
  await page.route((url) => url.pathname === `/api/v1${path}`, async (route) => {
    if (state === 'mended') return route.fallback()
    if (state === 'offline') return route.abort('internetdisconnected')
    await route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ detail: 'boom' }) })
  })
  return (now) => (state = now)
}

interface Read {
  /** The page and the section. */
  name: string
  path: string
  feed: string
  message: string
  testId: string
  /** Gets to the section, from the page as it opens. */
  open?: (page: Page) => Promise<void>
  content: (page: Page) => Locator
}

const tab = (name: string) => (page: Page) => page.getByTestId(`household-tab-${name}`).click()
const HOUSEHOLD = `/accounts/household?sharer=${SHARER}`

const READS: readonly Read[] = [
  { name: 'an account, Activity', path: `/accounts/${PAYROLL.id}`, feed: '/transactions/', message: 'Could not load the transactions.', testId: 'account-transactions-error', content: (p) => p.getByTestId('account-transactions').getByRole('button', { name: 'Meralco February bill' }) },
  { name: 'Household, Dashboard', path: HOUSEHOLD, feed: `/household/${SHARER}/dashboard`, message: 'Could not load this Household.', testId: 'load-failed', content: (p) => p.getByTestId('household-dashboard') },
  { name: 'Household, Transactions', path: HOUSEHOLD, feed: `/household/${SHARER}/transactions`, message: 'Could not load transactions.', testId: 'load-failed', open: tab('transactions'), content: (p) => p.getByTestId('household-transactions') },
  { name: 'Household, Upcoming', path: HOUSEHOLD, feed: `/household/${SHARER}/upcoming`, message: 'Could not load what is due.', testId: 'load-failed', open: tab('upcoming'), content: (p) => p.getByTestId('household-upcoming-tab') },
  { name: 'Household, Monthly', path: HOUSEHOLD, feed: `/household/${SHARER}/monthly`, message: 'Could not load the monthly totals.', testId: 'load-failed', open: tab('monthly'), content: (p) => p.getByTestId('household-month').first() },
  { name: 'Settings, categories', path: '/settings', feed: '/categories/', message: 'Could not load categories.', testId: 'categories-error', content: (p) => p.getByText(household.categories[0]!.name, { exact: true }) },
  { name: 'Settings, tags', path: '/settings', feed: '/tags/', message: 'Could not load tags.', testId: 'tags-error', content: (p) => p.getByTestId('tags-list') },
]

for (const read of READS) {
  test(`could not load: ${read.name}`, async ({ page }) => {
    await mockHousehold(page, household)
    await addRoutes(page, [...householdViewRoutes(household), ...accountDetailRoutes(household, PAYROLL.id)])
    const next = await breaking(page, read.feed)
    await page.goto(read.path)
    await read.open?.(page)
    const failed = page.getByTestId(read.testId)
    const again = failed.getByRole('button', { name: 'Try again' })
    await expect(failed).toContainText(read.message, { timeout: READY_MS })
    await expect(again).toBeVisible()
    await expect(page.getByText('boom')).toHaveCount(0)
    await shot(page, `could-not-load-${read.name.replace(/\W+/g, '-')}`)

    next('offline')
    const lost = page.waitForEvent('requestfailed')
    await again.click()
    await lost
    await expect(again).toBeEnabled()
    await expect(failed).toContainText(read.message)
    await expect(read.content(page)).toHaveCount(0)

    next('mended')
    await again.click()
    await expect(read.content(page)).toBeVisible()
    await expect(failed).toHaveCount(0)
  })
}
