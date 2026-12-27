// STU-1002 in the browser, with the one amount box of STU-996: an amount typed while Posted is off stays in the box when
// it goes on, and one typed over it takes its place in the save too, so what repeats is the amount that was shown. Before
// STU-996 the first stayed behind as `projected_amount`; the server's answer to that body is still checked by
// `test_repeat_lowered_amount_sets_plan_amount` (backend/app/tests/test_repeating_transaction_integration.py). The API is
// faked in the browser with the shared household fixture.
import { expect, test } from '@playwright/test'
import type { RepeatingCreated } from '@tally-trace/shared'
import { chooseAccount } from './support/accountSelect'
import { addButton } from './support/add'
import { household, mockHousehold } from './support/fixtures/household'
import { addRoutes, apiRoute } from './support/mockApi'
import { setPosted } from './support/entryForm'
import { chooseIn } from './support/select'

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
  await addButton(page).click()
  const form = page.locator('.modal-backdrop').filter({ has: page.getByRole('heading', { level: 2, name: 'Add entry' }) })
  await form.locator('[data-field="description"]').fill('Card purchase')
  await chooseAccount(form, 'account_id', 'BPI Payroll')
  await setPosted(form, false)
  await form.locator('#transaction-amount').fill('7559.10')
  await setPosted(form, true)
  await expect(form.locator('#transaction-amount')).toHaveValue('7559.10')
  await form.locator('#transaction-amount').fill('2519.70')
  await form.getByTestId('repeat-toggle').check()
  const fields = form.getByTestId('repeat-fields')
  await chooseIn(fields.locator('[data-field="cadence"]'), 'monthly')
  await fields.getByRole('button', { name: 'After runs', exact: true }).click()
  await fields.locator('[data-field="max_occurrences"]').fill('3')

  const sent = page.waitForRequest((r) => r.method() === 'POST' && r.url().endsWith('/transactions/repeating'))
  await form.getByRole('button', { name: 'Save', exact: true }).click()
  const body = (await sent).postDataJSON()

  expect(body.transaction).toMatchObject({
    account_id: CHECKING,
    transaction_type: 'debit',
    amount: 2519.7,
    currency: 'PHP',
    is_posted: true,
    projected_amount: 2519.7,
    projected_currency: 'PHP',
    exchange_rate: 1,
  })
  expect(body.repeat).toMatchObject({ cadence: 'monthly', end_mode: 'after_occurrences', max_occurrences: 3 })
  expect(body.repeat).not.toHaveProperty('amount')
})
