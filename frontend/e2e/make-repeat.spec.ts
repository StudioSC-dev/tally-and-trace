// STU-1001 in the browser: lowering a posted row's amount and turning on "Make this repeat" in one save sends the new
// `amount` beside the stored `projected_amount`, which the form hides on a posted row. The body asserted here is the
// one `test_lowered_amount_sets_plan_amount` (backend/app/tests/test_make_repeat_integration.py) replays against the
// real endpoint, where the plan's amount is checked. The API is faked in the browser with the shared household fixture.
import { expect, test } from '@playwright/test'
import type { Account, FullTransaction, PaginatedResponse, RepeatingCreated, Transaction } from '@tally-trace/shared'
import { HOUSEHOLD_TODAY, household, mockHousehold, transactionsFor } from './support/fixtures/household'
import { addRoutes, apiRoute, queryRoute } from './support/mockApi'
import { moreOptions, openMore } from './support/entryForm'
import { chooseIn } from './support/select'
import { detailsWindow, pastDouble } from './support/transactions'

const ID = 98973
const NAME = 'Card purchase'
/** A card in the household fixture with a statement cycle. */
const CARD = 15

const row: FullTransaction = {
  view: 'full',
  id: ID,
  account_id: CARD,
  amount: 7559.1,
  projected_amount: 7559.1,
  projected_currency: 'PHP',
  exchange_rate: 1,
  transfer_fee: 0,
  currency: 'PHP',
  description: NAME,
  transaction_type: 'debit',
  transaction_date: `${HOUSEHOLD_TODAY}T00:00:00`,
  posting_date: `${HOUSEHOLD_TODAY}T00:00:00`,
  is_posted: true,
  is_reconciled: false,
  is_recurring: false,
  tags: [],
  created_at: `${HOUSEHOLD_TODAY}T08:00:00`,
  updated_at: '2026-03-12T09:00:07.120450+08:00',
  permissions: { can_edit: true, can_delete: true, can_post: true, can_revert: true, can_tag: true },
  created_by: 'Mara S.',
}

test('make-repeat: lowered amount', async ({ page }) => {
  const data = { ...household, transactions: [row] }
  await mockHousehold(page, data)
  const reply: RepeatingCreated = { transaction: row, entry: household.entries[0] }
  await addRoutes(page, [
    queryRoute<PaginatedResponse<Transaction>>('GET', '/transactions/', (q) => transactionsFor(data, q)),
    apiRoute<Transaction>('GET', `/transactions/${ID}`, row),
    apiRoute<RepeatingCreated>('POST', `/transactions/${ID}/repeat`, reply, 201),
    ...household.accounts.map((a) => apiRoute<Account>('GET', `/accounts/${a.id}`, a)),
  ])

  await page.goto('/transactions')
  await page.locator(`[data-transaction-id="${ID}"]`).getByRole('button', { name: NAME, exact: true }).click()
  await detailsWindow(page).getByRole('button', { name: 'Edit transaction' }).click()
  const form = page.locator('.modal-backdrop').filter({ has: page.getByRole('heading', { level: 2, name: 'Edit entry' }) })
  await form.locator('#transaction-amount').fill('2519.70')
  // On a phone it is where Edit was.
  await pastDouble(moreOptions(form))
  await openMore(form)
  await form.getByTestId('repeat-toggle').check()
  const fields = form.getByTestId('repeat-fields')
  await chooseIn(fields.locator('[data-field="cadence"]'), 'monthly')
  await fields.getByRole('button', { name: 'After runs', exact: true }).click()
  await fields.locator('[data-field="max_occurrences"]').fill('3')

  const posted = page.waitForRequest((r) => r.method() === 'POST' && r.url().endsWith(`/transactions/${ID}/repeat`))
  await form.getByRole('button', { name: 'Save', exact: true }).click()
  const body = (await posted).postDataJSON()

  expect(body.transaction).toMatchObject({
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
