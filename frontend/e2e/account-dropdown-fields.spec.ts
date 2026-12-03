// STU-819: the account dropdown (STU-818) replaces the native account selects in Settings (Main account), the loan
// panel (From account), the wishlist form (Pay from), the account form (Shares credit limit with, Paid from, Overflow
// to, a loan's Paid from) and the recurring entry form (Account, Overflow account, Transfer to). The Quick balances
// add panel shows the bank logo and bank line. The API is faked in the browser: the household fixture.
import { expect, test } from '@playwright/test'
import type { Locator, Page } from '@playwright/test'
import type { CardStatements, User } from '@tally-trace/shared'
import { accountTrigger, chooseAccount, openAccountList } from './support/accountSelect'
import {
  acct,
  household,
  householdCreateRoutes,
  householdDialogRoutes,
  householdSaveRoutes,
  householdWishlistRoutes,
  loanScheduleRoute,
  mockHousehold,
  withLoan,
} from './support/fixtures/household'
import type { HouseholdData } from './support/fixtures/household'
import { apiRoute, mockApi } from './support/mockApi'
import type { ApiMock } from './support/mockApi'

const READY_MS = 15_000

const bdoPlatinum = acct({ id: 401, name: 'Platinum', account_type: 'credit', balance: -1200, credit_limit: 50000, bank: 'bdo', card_network: 'visa' })
const pesoSavings = acct({ id: 403, name: 'Peso savings', account_type: 'savings', balance: 5000, bank: 'unionbank' })
const world: HouseholdData = { ...household, accounts: [...household.accounts, bdoPlatinum, pesoSavings] }
const PAYROLL = 11

/** The account names a dropdown offers (every option row, once each), read from its open list, then closes it. */
async function offered(page: Page, scope: Locator, field: string): Promise<string[]> {
  const list = await openAccountList(scope, field)
  const names = await list.locator('[role="option"][data-account-id] [data-account-option-name]').allTextContents()
  await page.keyboard.press('Escape')
  await expect(accountTrigger(scope, field)).toHaveAttribute('aria-expanded', 'false')
  return [...new Set(names)]
}

/** The name an account dropdown's trigger shows. */
const shown = (scope: Locator, field: string): Locator => accountTrigger(scope, field).locator('[data-account-option-name]')

/** Opens `field`'s list, checks it is drawn above its dialog, then one Escape closes the list and keeps the dialog. */
async function listIsAboveAndEscapeClosesOnlyIt(page: Page, dialog: Locator, field: string): Promise<void> {
  const list = await openAccountList(dialog, field)
  await expect(list).toBeVisible()
  const covered = await list.evaluate((el) => {
    const box = el.getBoundingClientRect()
    const hit = document.elementFromPoint(box.left + box.width / 2, box.top + Math.min(box.height / 2, 40))
    return hit === null || !el.contains(hit)
  })
  expect(covered, `the ${field} list is drawn above its dialog`).toBe(false)
  await page.keyboard.press('Escape')
  await expect(accountTrigger(dialog, field)).toHaveAttribute('aria-expanded', 'false')
  await expect(dialog, 'one Escape closes only the list').toBeVisible()
}

async function openSettings(page: Page, data: HouseholdData = world): Promise<ApiMock> {
  await mockHousehold(page, data)
  const api = await mockApi(page, [], { allow: [apiRoute<User>('PUT', '/auth/me', data.user), ...householdSaveRoutes(data)] })
  await page.goto('/settings')
  await expect(page.getByTestId('main-account')).toBeVisible({ timeout: READY_MS })
  return api
}

test.describe('Settings Main account', () => {
  test('AC1 offers the household accounts and saves the pick as main_account_id', async ({ page }) => {
    const api = await openSettings(page)
    const trigger = page.getByTestId('main-account')
    await expect(trigger).toBeEnabled()
    await trigger.click()
    await expect(page.getByRole('option', { name: /^BPI Payroll(,|$)/ }).first()).toBeVisible()
    await page.getByRole('option', { name: /^BPI Payroll(,|$)/ }).last().click()
    await expect.poll(() => api.bodies('PUT', '/auth/me').length).toBe(1)
    expect(api.bodies('PUT', '/auth/me')[0]).toEqual({ main_account_id: PAYROLL })
  })

  test('AC2 keeps the leading None row and clears with an empty main_account_id of null', async ({ page }) => {
    const api = await openSettings(page, { ...world, user: { ...world.user, main_account_id: PAYROLL } })
    const trigger = page.getByTestId('main-account')
    await expect(trigger).toContainText('BPI Payroll')
    await trigger.click()
    await page.getByRole('option', { name: /None \(all cash accounts\)/ }).click()
    await expect.poll(() => api.bodies('PUT', '/auth/me').length).toBe(1)
    expect(api.bodies('PUT', '/auth/me')[0]).toEqual({ main_account_id: null })
  })

  test('AC2 shows a disabled Unavailable account for a main account that is not offered', async ({ page }) => {
    await openSettings(page, { ...world, user: { ...world.user, main_account_id: 9999 } })
    const trigger = page.getByTestId('main-account')
    await expect(trigger).toContainText('Unavailable account')
    await trigger.click()
    await expect(page.getByRole('option', { name: /Unavailable account/ })).toBeDisabled()
  })
})

test.describe('Loan From account', () => {
  const loanWorld = withLoan(world)

  async function openLoanForm(page: Page): Promise<Locator> {
    await mockHousehold(page, loanWorld)
    await mockApi(page, [loanScheduleRoute()], { allow: [...householdSaveRoutes(loanWorld), ...householdDialogRoutes(loanWorld)] })
    await page.goto('/accounts')
    await page.waitForLoadState('networkidle')
    await page.getByRole('button', { name: /Pag-IBIG housing loan/ }).first().click()
    await page.getByRole('button', { name: 'Record payment' }).click()
    const form = page.locator('form').filter({ has: page.locator('[data-field="from_account_id"]') })
    await expect(form).toBeVisible()
    return form
  }

  test('AC3 an empty From account shows Choose an account with focus and aria-describedby, and a pick clears it', async ({ page }) => {
    const form = await openLoanForm(page)
    const trigger = accountTrigger(form, 'from_account_id')
    // AC4: the eligible default is already chosen, so clear it to exercise the guard.
    if ((await trigger.locator('[data-account-option-name]').textContent()) !== 'Select account') {
      await trigger.click()
      await page.getByRole('option', { name: 'Select account' }).click()
    }
    await form.locator('button[type="submit"]').click()
    const error = form.getByTestId('field-error-from_account_id')
    await expect(error).toHaveText('Choose an account')
    await expect(trigger).toBeFocused()
    await expect(trigger).toHaveAttribute('aria-describedby', 'loan-from-error')
    await chooseAccount(form, 'from_account_id', 'BPI Payroll')
    await expect(error).toHaveCount(0)
    await listIsAboveAndEscapeClosesOnlyIt(page, page.locator('.modal-backdrop').last(), 'from_account_id')
  })

  test('AC4 opens with the loan payer as the default', async ({ page }) => {
    const form = await openLoanForm(page)
    await expect(shown(form, 'from_account_id')).toHaveText('BPI Payroll')
  })
})

test.describe('Wishlist Pay from', () => {
  test('AC1 AC2 uses the dropdown with its No account leading row, enabled', async ({ page }) => {
    await mockHousehold(page, world)
    await mockApi(page, [], { allow: [...householdWishlistRoutes(), ...householdSaveRoutes(world), ...householdCreateRoutes(world)] })
    await page.goto('/allocations?tab=wishlist')
    await page.getByRole('button', { name: 'Add wishlist item', exact: true }).click()
    const form = page.locator('form').filter({ has: page.getByPlaceholder('What are you saving for?') })
    await expect(form).toBeVisible()
    const trigger = accountTrigger(form, 'wishlist-pay-from')
    await expect(trigger).toBeEnabled()
    await expect(trigger).toContainText('No account')
    expect(await offered(page, form, 'wishlist-pay-from')).toContain('BPI Payroll')
    await listIsAboveAndEscapeClosesOnlyIt(page, form, 'wishlist-pay-from')
    // AC3: Pay from is optional, so no client check blocks saving.
    await expect(trigger).not.toHaveAttribute('aria-required', 'true')
  })
})

test.describe('Recurring entry Account', () => {
  test('AC3 an empty Account keeps the app guard and message, and a pick clears it', async ({ page }) => {
    await mockHousehold(page, world)
    await mockApi(page, householdCreateRoutes(world), { allow: householdSaveRoutes(world) })
    await page.goto('/allocations')
    await page.getByRole('button', { name: 'Add recurring entry', exact: true }).click()
    const dialog = page.locator('.fixed.inset-0.overflow-y-auto').last()
    await expect(dialog.getByRole('heading', { name: 'Add recurring entry' })).toBeVisible()
    await dialog.locator('input[type="text"]').first().fill('Water delivery')
    await dialog.getByRole('button', { name: 'Save recurring entry', exact: true }).click()
    await expect(dialog.getByText('Please select an account to post this recurring entry into.')).toBeVisible()
    await chooseAccount(dialog, 'account_id', 'BPI Payroll')
    await expect(dialog.getByText('Please select an account to post this recurring entry into.')).toHaveCount(0)
    await listIsAboveAndEscapeClosesOnlyIt(page, dialog, 'account_id')
    // AC1: the same accounts are offered for the other two fields.
    expect(await offered(page, dialog, 'overflow_account_id')).toContain('Metrobank Savings')
    expect(await offered(page, dialog, 'transfer_to_account_id')).toContain('Metrobank Savings')
  })
})

test.describe('Quick balances add panel', () => {
  test('AC5 each option shows the bank logo and the bank line', async ({ page }) => {
    await mockHousehold(page, world)
    await mockApi(page, [], { allow: householdSaveRoutes(world) })
    await page.goto('/')
    await expect(page.getByTestId('quick-balance-tile').first()).toBeVisible({ timeout: READY_MS })
    await page.getByTestId('quick-balances-edit').click()
    await page.getByTestId('quick-balances-add').click()
    const panel = page.getByTestId('quick-balances-add-panel')
    await expect(panel).toBeVisible()
    const option = panel.locator('[data-testid="quick-balance-add-option"][data-account-id="401"]')
    await expect(option.locator('img[data-bank="bdo"]')).toBeVisible()
    await expect(option.getByTestId('quick-balance-add-detail')).toContainText(/BDO/i)
  })
})

test.describe('Account form routing', () => {
  async function openCardForm(page: Page, data: HouseholdData = world): Promise<{ api: ApiMock; form: Locator }> {
    await mockHousehold(page, data)
    const api = await mockApi(page, [], {
      allow: [
        ...householdSaveRoutes(data),
        ...householdDialogRoutes(data),
        apiRoute<CardStatements>('GET', '/accounts/15/statements', { view: 'full', account_id: 15, name: 'HSBC Red Mastercard', currency: 'PHP', statements: [] }),
      ],
    })
    await page.goto('/accounts')
    await page.waitForLoadState('networkidle')
    await page.getByRole('button', { name: /HSBC Red Mastercard/ }).first().click()
    await page.getByRole('button', { name: 'Edit account', exact: true }).click()
    await page.getByRole('button', { name: 'Show details' }).click()
    const form = page.locator('form').filter({ has: page.locator('[data-field="payment_account_id"]') })
    await expect(form).toBeVisible()
    return { api, form }
  }

  test('AC1 AC2 Paid from and Overflow to use the dropdown with Not set leading rows and one Escape', async ({ page }) => {
    const { form } = await openCardForm(page)
    await expect(accountTrigger(form, 'payment_overflow_account_id')).toBeEnabled()
    await openAccountList(form, 'payment_account_id')
    await page.getByRole('option', { name: 'Not set' }).click()
    await expect(accountTrigger(form, 'payment_account_id')).toContainText('Not set')
    await expect(accountTrigger(form, 'payment_overflow_account_id')).toBeDisabled()
    expect(await offered(page, form, 'payment_account_id')).toContain('BPI Payroll')
    await listIsAboveAndEscapeClosesOnlyIt(page, page.locator('.modal-backdrop').last(), 'payment_account_id')
  })

  test('AC2 unchanged Paid from stays out of the update and a different pick sends its id', async ({ page }) => {
    const { api, form } = await openCardForm(page)
    await expect(accountTrigger(form, 'payment_account_id')).toContainText('BPI Payroll')
    await form.getByRole('button', { name: 'Update account', exact: true }).click()
    await expect.poll(() => api.bodies('PUT', '/accounts/15').length).toBe(1)
    expect('payment_account_id' in (api.bodies('PUT', '/accounts/15')[0] as object)).toBe(false)
  })

  test('AC2 a payer the editor cannot pick shows an enabled Current account and stays out of the update', async ({ page }) => {
    const hidden: HouseholdData = { ...world, accounts: world.accounts.map((a) => (a.id === 15 ? { ...a, payment_account_id: 9999 } : a)) }
    const { api, form } = await openCardForm(page, hidden)
    await expect(accountTrigger(form, 'payment_account_id')).toContainText('Current account')
    await form.getByRole('button', { name: 'Update account', exact: true }).click()
    await expect.poll(() => api.bodies('PUT', '/accounts/15').length).toBe(1)
    expect('payment_account_id' in (api.bodies('PUT', '/accounts/15')[0] as object)).toBe(false)
  })

  test('AC1 AC2 picking another Paid from sends that account id', async ({ page }) => {
    const { api, form } = await openCardForm(page)
    const other = world.accounts.find((a) => a.name === 'Metrobank Savings')
    expect(other, 'the fixture has a second payer').toBeDefined()
    await chooseAccount(form, 'payment_account_id', 'Metrobank Savings')
    await form.getByRole('button', { name: 'Update account', exact: true }).click()
    await expect.poll(() => api.bodies('PUT', '/accounts/15').length).toBe(1)
    expect((api.bodies('PUT', '/accounts/15')[0] as { payment_account_id?: number | null }).payment_account_id).toBe(other?.id)
  })

  test('AC2 clearing Paid from sends null in the update', async ({ page }) => {
    const { api, form } = await openCardForm(page)
    await openAccountList(form, 'payment_account_id')
    await page.getByRole('option', { name: 'Not set' }).click()
    await form.getByRole('button', { name: 'Update account', exact: true }).click()
    await expect.poll(() => api.bodies('PUT', '/accounts/15').length).toBe(1)
    expect((api.bodies('PUT', '/accounts/15')[0] as { payment_account_id?: number | null }).payment_account_id).toBeNull()
  })
})
