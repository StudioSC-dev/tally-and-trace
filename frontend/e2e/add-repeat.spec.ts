// STU-1002 in the browser: in Add transaction, an amount typed while "Mark as posted" is off is copied into the posted
// amount field when it is ticked, and stays behind as `projected_amount` when the amount is then changed. The body
// asserted here carries the amounts, currencies, exchange rate and repeat settings that
// `test_repeat_lowered_amount_sets_plan_amount` (backend/app/tests/test_repeating_transaction_integration.py) sends
// to the real endpoint, where the plan's amount is checked. The API is faked in the browser with the shared household
// fixture.
import { expect, test } from '@playwright/test'
import type { RepeatingCreated } from '@tally-trace/shared'
import { chooseAccount } from './support/accountSelect'
import { household, mockHousehold } from './support/fixtures/household'
import { addRoutes, apiRoute } from './support/mockApi'

/** The household fixture's peso checking account. */
const CHECKING = 11

test('add-repeat: amount changed after posting', async ({ page }) => {
  await mockHousehold(page, household)
  await addRoutes(page, [
    apiRoute<RepeatingCreated>(
      'POST',
      '/transactions/repeating',
      { transaction: household.transactions[0], entry: household.entries[0] },
      201,
    ),
  ])

  await page.goto('/transactions')
  await page.getByRole('button', { name: 'Add transaction', exact: true }).first().click()
  const form = page.locator('.modal-backdrop').filter({ has: page.getByRole('heading', { level: 2, name: 'Add transaction' }) })
  await form.locator('[data-field="description"]').fill('Card purchase')
  await chooseAccount(form, 'account_id', 'BPI Payroll')
  const posted = form.getByRole('checkbox', { name: 'Mark as posted' })
  await posted.uncheck()
  await form.locator('#transaction-projected-amount').fill('7559.10')
  await posted.check()
  await expect(form.locator('#transaction-amount')).toHaveValue('7559.1')
  await form.locator('#transaction-amount').fill('2519.70')
  await form.getByTestId('repeat-toggle').check()
  const fields = form.getByTestId('repeat-fields')
  await fields.locator('select[data-field="cadence"]').selectOption('monthly')
  await fields.getByRole('button', { name: 'After runs', exact: true }).click()
  await fields.locator('[data-field="max_occurrences"]').fill('3')

  const sent = page.waitForRequest((r) => r.method() === 'POST' && r.url().endsWith('/transactions/repeating'))
  await form.getByRole('button', { name: 'Add transaction', exact: true }).click()
  const body = (await sent).postDataJSON()

  expect(body.transaction).toMatchObject({
    account_id: CHECKING,
    transaction_type: 'debit',
    amount: 2519.7,
    currency: 'PHP',
    is_posted: true,
    projected_amount: 7559.1,
    projected_currency: 'PHP',
    exchange_rate: 0.3333333333333333,
  })
  expect(body.repeat).toMatchObject({ cadence: 'monthly', end_mode: 'after_occurrences', max_occurrences: 3 })
  expect(body.repeat).not.toHaveProperty('amount')
})
