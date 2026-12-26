// The form for an entry, Add and Edit (STU-996): its words, and how a test finds its fields and fills them.
import { expect } from '@playwright/test'
import type { Locator, Page } from '@playwright/test'

/** The page, or what the form is in. */
type Within = Page | Locator

export const ADD_TITLE = 'Add entry'
export const EDIT_TITLE = 'Edit entry'

/** The form that is open, Add or Edit. */
export const entryForm = (page: Page): Locator => page.locator('.entry-overlay form').filter({ has: page.locator('#transaction-description') })
/** The panel it is in, which has the title and Close too, or the outline that holds its place. */
export const entryPanel = (page: Page): Locator => page.locator('.entry-overlay').getByRole('dialog')
export const descriptionBox = (form: Within): Locator => form.locator('#transaction-description')
export const saveButton = (form: Within): Locator => form.getByRole('button', { name: 'Save', exact: true })
export const saveAnother = (form: Within): Locator => form.getByRole('button', { name: 'Save, add another', exact: true })

/** The one box for the amount: the actual one, or the planned one while Posted is off. */
export const amountBox = (form: Within): Locator => form.locator('#transaction-amount')

export const moreOptions = (form: Within): Locator => form.getByTestId('more-options')
/** Opens More options, unless it is open. */
export async function openMore(form: Within): Promise<void> {
  if ((await moreOptions(form).getAttribute('aria-expanded')) === 'false') await moreOptions(form).click()
  await expect(moreOptions(form)).toHaveAttribute('aria-expanded', 'true')
}

/** Under More options, as everything below. */
export const postedSwitch = (form: Within): Locator => form.getByTestId('posted-switch')
/** What the planned amount is in, while Posted is off. */
export const currencySelect = (form: Within): Locator => form.locator('#transaction-currency')

export async function setPosted(form: Within, on: boolean): Promise<void> {
  await openMore(form)
  await postedSwitch(form).setChecked(on)
}

/** The form an Edit link opens, once it is there. */
export async function openEdit(page: Page, id: number): Promise<Locator> {
  await page.goto(`/transactions?edit=${id}`)
  const form = entryForm(page)
  await expect(form).toHaveCount(1, { timeout: 15_000 })
  await expect(amountBox(form)).toBeVisible()
  return form
}
