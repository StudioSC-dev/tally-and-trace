// STU-823: the New Taiwan Dollar is offered by the transaction form's foreign Currency select, and a foreign charge
// saved in it carries TWD. The API is faked in the browser with the household fixture.
import { expect, test } from '@playwright/test'
import type { Locator, Page } from '@playwright/test'
import type { TransactionInput } from '@tally-trace/shared'
import { chooseAccount } from './support/accountSelect'
import { addButton } from './support/add'
import { household, householdCreateRoutes, mockHousehold } from './support/fixtures/household'
import { mockApi } from './support/mockApi'
import type { ApiMock } from './support/mockApi'
import { currencySelect, descriptionBox, setPosted } from './support/entryForm'
import { chooseIn, expectValue, rowsOf } from './support/select'

const READY_MS = 15_000

async function openForm(page: Page): Promise<{ api: ApiMock; form: Locator }> {
  const api = await mockHousehold(page, household)
  await mockApi(page, householdCreateRoutes(household))
  await page.goto('/transactions')
  await expect(page.getByRole('heading', { level: 1, name: 'Activity' })).toBeVisible({ timeout: READY_MS })
  await page.waitForLoadState('networkidle')
  await addButton(page).click()
  await expect(page.getByRole('heading', { name: 'Add entry' })).toBeVisible()
  const form = page.locator('form').filter({ has: page.getByRole('button', { name: 'Save', exact: true }) })
  return { api, form }
}

test('the foreign Currency select offers TWD and a charge saved in it carries TWD', async ({ page }) => {
  const { api, form } = await openForm(page)
  const peso = household.accounts.find((a) => a.currency === 'PHP' && a.account_type === 'checking')
  if (!peso) throw new Error('the household has no peso checking account')
  await chooseAccount(form, 'account_id', peso.name)

  await setPosted(form, false)
  const currency = currencySelect(form)
  await expect.poll(async () => (await rowsOf(currency)).filter((row) => row.value === 'TWD')).toHaveLength(1)
  await chooseIn(currency, 'TWD')
  await expectValue(currency, 'TWD')

  await descriptionBox(form).fill('Taipei night market')
  await form.locator('input[type="number"][placeholder="0.00"]').first().fill('1000')
  await form.getByRole('button', { name: 'Save', exact: true }).click()
  await expect.poll(() => api.bodies('POST', '/transactions/').length).toBe(1)
  const sent = api.bodies('POST', '/transactions/')[0] as TransactionInput
  expect(sent.projected_currency).toBe('TWD')
  expect(sent.projected_amount).toBe(1000)
  expect(sent.currency).toBe('PHP')
  expect(sent.is_posted).toBe(false)
})
