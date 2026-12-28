import type { Locator, Page } from '@playwright/test'

/** A category's or a tag's "More" on Settings: a tag's is named `tag ‹name›`, a category's by its name alone. */
export const moreButton = (page: Page, row: string): Locator => page.getByRole('button', { name: `More for ${row}`, exact: true })

/** One choice of the menu that is open. */
export const menuChoice = (page: Page, choice: string): Locator => page.getByRole('menuitem', { name: choice, exact: true })

/** Opens a row's "More" and picks `choice`. */
export async function pickOnRow(page: Page, row: string, choice: string): Promise<void> {
  await moreButton(page, row).click()
  await menuChoice(page, choice).click()
}
