// The avatar menu (STU-990): one button, in the top bar from 768px and on the page's title line below that.
import { expect } from '@playwright/test'
import type { Locator, Page } from '@playwright/test'

/** The menu's button, wherever this width has it. There is never a second one. */
export const avatarButton = (page: Page): Locator => page.locator('nav.safe-area-top button:visible:not([data-add-entry]), [data-testid="page-avatar"] button')

export async function openAvatarMenu(page: Page): Promise<void> {
  await avatarButton(page).click()
  await expect(page.getByRole('menuitem', { name: 'Settings', exact: true })).toBeVisible()
}

/** Turns the theme with the menu's switch, and waits for the menu to go and for colours to finish fading. */
export async function switchTheme(page: Page, to: 'light' | 'dark'): Promise<void> {
  await openAvatarMenu(page)
  await page.getByRole('menuitem', { name: to === 'dark' ? 'Dark theme' : 'Light theme', exact: true }).click()
  await expect(page.locator('html')).toHaveAttribute('data-theme', to)
  await expect(page.getByRole('menu')).toHaveCount(0)
  await page.evaluate(() => Promise.all(document.getAnimations().filter((a) => a instanceof CSSTransition).map((a) => a.finished)))
}
