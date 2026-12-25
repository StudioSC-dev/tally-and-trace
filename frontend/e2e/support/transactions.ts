import { expect } from '@playwright/test'
import type { Page } from '@playwright/test'

/** Where the due list is (STU-993): the top of Plans' Recurring tab. */
export const DUE_URL = '/allocations?tab=recurring'

/** Goes to the due list's page and waits for its heading. */
export async function gotoDue(page: Page): Promise<void> {
  await page.goto(DUE_URL)
  await expect(page.getByRole('heading', { level: 1, name: 'Plans' })).toBeVisible({ timeout: 15_000 })
}

/**
 * Expands the due list (STU-687: it opens collapsed, as a one-line banner with no tabs) and waits for its tabs, going to
 * Plans by its tab in the bar first when another page is open. Does nothing when the list is already expanded.
 */
export async function expandDue(page: Page): Promise<void> {
  if (new URL(page.url()).pathname !== '/allocations') {
    await page.locator('nav').getByRole('link', { name: 'Plans', exact: true }).filter({ visible: true }).first().click()
    await expect(page.getByRole('heading', { level: 1, name: 'Plans' })).toBeVisible({ timeout: 15_000 })
  }
  const toggle = page.getByTestId('due-section-toggle')
  await expect(toggle).toBeVisible({ timeout: 15_000 })
  if ((await toggle.getAttribute('aria-expanded')) === 'false') {
    await toggle.click()
    // The pointer leaves the toggle, so no measurement afterwards sees its hover fill.
    await page.mouse.move(0, 0)
    // The secondary button's hover fill fades out; it is clear again at rest.
    await expect(toggle).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)')
  }
  await expect(toggle).toHaveAttribute('aria-expanded', 'true')
  await expect(page.getByTestId('due-tabs')).toBeVisible()
}

/** Opens the Transactions page's Filters disclosure (STU-687: the filters and the Date range line live in it). */
export async function openTransactionFilters(page: Page): Promise<void> {
  const toggle = page.getByTestId('transactions-filters-toggle')
  if ((await toggle.getAttribute('aria-expanded')) === 'false') {
    await toggle.click()
    await page.mouse.move(0, 0)
  }
  await expect(toggle).toHaveAttribute('aria-expanded', 'true')
  await expect(page.getByTestId('transactions-filters')).toBeVisible()
}
