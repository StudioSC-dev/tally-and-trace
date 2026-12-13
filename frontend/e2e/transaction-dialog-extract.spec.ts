// STU-893: the Transactions page's action modal and edit form live in their own components. A dashboard link,
// `/transactions?edit=<id>&from=dashboard`, still opens what it opened before: the edit form, prefilled, for a row the
// caller may edit, and the action modal for one they may not. Closing either goes back to the dashboard. The API is
// faked in the browser with the shared household fixture; there is no backend.
import { expect, test } from '@playwright/test'
import type { Locator, Page } from '@playwright/test'
import type { FullTransaction, RecordPermissions } from '@tally-trace/shared'
import { HOUSEHOLD_TODAY, household, mockHousehold } from './support/fixtures/household'
import { addRoutes, apiRoute } from './support/mockApi'
import { shot } from './support/shot'

const PAYROLL_ID = 11
const EDITABLE: RecordPermissions = { can_edit: true, can_delete: true, can_post: true, can_revert: false, can_tag: true }
const READ_ONLY: RecordPermissions = { can_edit: false, can_delete: false, can_post: false, can_revert: false, can_tag: false }

/** A posted expense on the payroll account, dated today. */
const expense = (id: number, description: string, permissions: RecordPermissions): FullTransaction => ({
  view: 'full',
  id,
  account_id: PAYROLL_ID,
  amount: 845.5,
  transfer_fee: 0,
  currency: 'PHP',
  description,
  transaction_type: 'debit',
  transaction_date: `${HOUSEHOLD_TODAY}T00:00:00`,
  posting_date: `${HOUSEHOLD_TODAY}T00:00:00`,
  is_posted: true,
  is_reconciled: false,
  is_recurring: false,
  tags: [],
  created_at: `${HOUSEHOLD_TODAY}T09:00:00`,
  permissions,
  created_by: 'Mara S.',
})

const editForm = (page: Page): Locator =>
  page.locator('.modal-backdrop').filter({ has: page.getByRole('heading', { level: 2, name: 'Edit transaction' }) })
const actionModal = (page: Page): Locator => page.locator('.modal-backdrop').filter({ hasText: 'Transaction actions' })

async function expectDashboard(page: Page): Promise<void> {
  await expect.poll(() => new URL(page.url()).pathname, { timeout: 15_000 }).toBe('/')
  await expect(page.getByRole('heading', { level: 1, name: 'Transactions' })).toHaveCount(0)
}

test('dashboard edit link returns on close', async ({ page }) => {
  const editable = expense(98931, 'Weekly groceries', EDITABLE)
  const readOnly = expense(98932, 'Shared electricity', READ_ONLY)
  await mockHousehold(page, household)
  await addRoutes(page, [
    apiRoute<FullTransaction>('GET', `/transactions/${editable.id}`, editable),
    apiRoute<FullTransaction>('GET', `/transactions/${readOnly.id}`, readOnly),
  ])

  // A row the caller may edit opens its edit form, prefilled, and the link's search is cleared.
  await page.goto(`/transactions?edit=${editable.id}&from=dashboard`)
  await expect(editForm(page)).toHaveCount(1, { timeout: 15_000 })
  await expect(editForm(page).locator('input[value="Weekly groceries"]')).toHaveCount(1)
  await expect(actionModal(page)).toHaveCount(0)
  await expect(page).toHaveURL(/\/transactions$/)
  await shot(page, 'edit-form')
  await editForm(page).getByRole('button', { name: 'Close transaction modal' }).click()
  await expect(editForm(page)).toHaveCount(0)
  await expectDashboard(page)

  // A row the caller may not edit opens its action modal, with no Edit, and closing it goes back too.
  await page.goto(`/transactions?edit=${readOnly.id}&from=dashboard`)
  await expect(actionModal(page)).toHaveCount(1, { timeout: 15_000 })
  await expect(actionModal(page)).toContainText('Shared electricity')
  await expect(actionModal(page).getByRole('button', { name: 'Edit transaction' })).toHaveCount(0)
  await expect(editForm(page)).toHaveCount(0)
  await shot(page, 'action-modal')
  await actionModal(page).getByRole('button', { name: 'Close actions modal' }).click()
  await expect(actionModal(page)).toHaveCount(0)
  await expectDashboard(page)
})
