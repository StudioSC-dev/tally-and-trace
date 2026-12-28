// STU-1032: what went wrong and what is being deleted, in plain words, and one word for one thing.
import { expect, test } from '@playwright/test'
import type { Locator, Page } from '@playwright/test'
import { household, mockHousehold } from './support/fixtures/household'
import { mockApi } from './support/mockApi'
import { shot } from './support/shot'

test.use({ locale: 'en-US' })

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
