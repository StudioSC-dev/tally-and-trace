// The form for an entry, Add and Edit (STU-996): how a test finds its fields and fills them.
import { expect } from '@playwright/test'
import type { Locator, Page } from '@playwright/test'

/** The switch or the box that says the entry is posted already. */
export const postedSwitch = (form: Locator): Locator => form.getByRole('checkbox', { name: 'Mark as posted' })
/** The one box for the amount: the actual one, or the planned one while Posted is off. */
export const amountBox = (form: Locator): Locator => form.locator('#transaction-amount, #transaction-projected-amount')
/** What the planned amount is in, while Posted is off. */
export const currencySelect = (form: Locator): Locator => form.locator('select:has(option[value="USD"])')

export async function setPosted(form: Locator, on: boolean): Promise<void> {
  await postedSwitch(form).setChecked(on)
}

/** The form an Edit link opens, once it is there. */
export async function openEdit(page: Page, id: number): Promise<Locator> {
  await page.goto(`/transactions?edit=${id}`)
  const form = page.locator('.modal-backdrop form')
  await expect(form).toHaveCount(1, { timeout: 15_000 })
  await expect(amountBox(form)).toBeVisible()
  return form
}
