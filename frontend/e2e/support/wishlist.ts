import { expect } from '@playwright/test'
import type { Locator, Page } from '@playwright/test'

// Plans' wishlist (STU-993): an item is a row with one action, and what else can be done is in the item it opens.

/** The rows, whichever part of the list they are in. */
export const wishRows = (page: Page): Locator => page.getByTestId('wishlist-panel').locator('[data-testid^="wishlist-item-"]')

export const wishRow = (page: Page, name: string): Locator => wishRows(page).filter({ has: page.getByText(name, { exact: true }) })

/** Opens an item by its name. */
export async function openWish(page: Page, name: string): Promise<Locator> {
  await wishRow(page, name).getByRole('button', { name, exact: true }).click()
  const item = page.getByTestId('wishlist-details')
  await expect(item).toBeVisible()
  return item
}

/** Opens an item's form. */
export async function editWish(page: Page, name: string): Promise<void> {
  await (await openWish(page, name)).getByRole('button', { name: 'Edit', exact: true }).click()
}

/** An item's one action. On a phone it is a check, named after its item too. */
export const purchase = (scope: Page | Locator): Locator => scope.getByTestId('wishlist-purchase')
