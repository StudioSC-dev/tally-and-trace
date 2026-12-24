// Add is in the bar on every page (STU-990), so every page on the shared list takes these with its own: the form for a
// new entry, opened from that page, and its save.
import { expect } from '@playwright/test'
import type { Page } from '@playwright/test'
import { chooseAccount } from './accountSelect'
import { addButton } from './add'
import type { ActionRule, DialogRule, RuleCase } from './pageRules'

const form = (page: Page) => page.getByRole('dialog', { name: 'Add transaction' })
const save = (page: Page) => form(page).getByRole('button', { name: 'Add transaction', exact: true })

/** The page's case, with Add's. */
export function withAdd(c: RuleCase): RuleCase {
  const dialog: DialogRule = {
    name: 'add an entry',
    open: c.open,
    show: async (page) => {
      await addButton(page).click()
      // The form itself, not the outline that holds its place.
      await save(page).waitFor()
    },
    panel: form,
    close: (page) => form(page).getByRole('button', { name: 'Cancel', exact: true }).click(),
    form: {
      last: (page) => form(page).locator('form input, form select, form textarea, form .seg').filter({ visible: true }).last(),
      main: save,
    },
  }
  // Its save closes the form at once and is sent behind the page, where a toast says "Saving…". So it is checked here,
  // and is not one of `SAVE_ACTIONS`, whose buttons stay and say so themselves.
  const action: ActionRule = {
    name: 'save a new entry',
    method: 'POST',
    path: /\/transactions\/$/,
    open: async (page) => {
      await c.open(page)
      await addButton(page).click()
      await chooseAccount(form(page), 'account_id', 'BPI Payroll')
      await form(page).getByPlaceholder('Add notes about this transaction').fill('Snacks')
      await form(page).locator('#transaction-amount').fill('120')
      await expect(save(page)).toBeEnabled()
      return save(page)
    },
  }
  return { ...c, dialogs: [...c.dialogs, dialog], actions: [...c.actions, action] }
}
