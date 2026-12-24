// STU-819: the account dropdown (STU-818) replaces the native account selects in Settings (Main account), the loan
// panel (From account), the wishlist form (Pay from), the account form (Shares credit limit with, Paid from, Overflow
// to, a loan's Paid from) and the recurring entry form (Account, Overflow account, Transfer to). The Quick balances
// add panel shows the bank logo and bank line. The API is faked in the browser: the household fixture.
import { expect, test } from '@playwright/test'
import type { Locator, Page } from '@playwright/test'
import type { Account, CardStatements, PaginatedResponse, User, WishlistItem } from '@tally-trace/shared'
import { accountTrigger, chooseAccount, openAccountList } from './support/accountSelect'
import {
  acct,
  household,
  HOUSEHOLD_NOW,
  householdCreateRoutes,
  householdDialogRoutes,
  householdSaveRoutes,
  householdWishlistRoutes,
  housingLoan,
  loanScheduleRoute,
  mockHousehold,
  withLoan,
} from './support/fixtures/household'
import type { HouseholdData } from './support/fixtures/household'
import { addRoutes, apiRoute, errorRoute, mockApi } from './support/mockApi'
import type { ApiMock, ApiRoute } from './support/mockApi'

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
    // With a valid Amount the app's own check flags the empty Account (both empty flags the Amount first, as on main).
    await dialog.locator('input[data-field="amount"]').fill('250')
    await dialog.getByRole('button', { name: 'Save recurring entry', exact: true }).click()
    await expect(dialog.getByText('Please select an account to post this recurring entry into.')).toBeVisible()
    await expect(accountTrigger(dialog, 'account_id')).toBeFocused()
    await expect(accountTrigger(dialog, 'account_id')).toHaveAttribute('aria-describedby', 'recurring-account_id-error')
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

// ─── AC1 and AC2 gaps: the complete offered sets, disabled states and stored values ─────────────────────────────

const base = household.accounts.find((a) => a.id === 16)
if (!base) throw new Error('the household has no shared account 16')
const readOnly = { ...base.permissions, can_add_transactions: false, can_edit_settings: false }
const mixAccounts = [
  acct({ id: 601, name: 'Dormant checking', account_type: 'checking', balance: 10, is_active: false }),
  acct({ id: 602, name: 'Dollar checking', account_type: 'checking', balance: 10, currency: 'USD' }),
  acct({ id: 603, name: 'View only checking', account_type: 'checking', balance: 10, my_role: 'viewer', owner_id: 2, permissions: readOnly }),
  acct({ id: 604, name: 'Tagged checking', account_type: 'checking', balance: 10, my_role: 'tag_viewer', owner_id: 2, permissions: readOnly }),
  acct({ id: 605, name: 'Visa B', account_type: 'credit', balance: -10, credit_limit: 50000 }),
  acct({ id: 606, name: 'Linked card', account_type: 'credit', balance: -10, credit_limit: 50000, shares_limit_with_account_id: 605 }),
  acct({ id: 607, name: 'Dollar card', account_type: 'credit', balance: -10, credit_limit: 1000, currency: 'USD' }),
  acct({ id: 608, name: 'Dormant card', account_type: 'credit', balance: -10, credit_limit: 30000, is_active: false }),
  acct({ id: 610, name: 'Dollar loan', account_type: 'loan', balance: -1000, currency: 'USD' }),
]
const mix: HouseholdData = withLoan({ ...household, accounts: [...household.accounts, ...mixAccounts] })

/** The ids a dropdown offers, from its open list: each account once, in order of id. The list is closed again. */
async function offeredIds(page: Page, scope: Locator, field: string): Promise<number[]> {
  const list = await openAccountList(scope, field)
  const ids = await list.locator('[role="option"][data-account-id]').evaluateAll((all) => all.map((o) => Number(o.getAttribute('data-account-id'))))
  await page.keyboard.press('Escape')
  await expect(accountTrigger(scope, field)).toHaveAttribute('aria-expanded', 'false')
  return [...new Set(ids)].sort((a, b) => a - b)
}

/** The dollar loan's schedule: the Accounts page reads every loan's. */
const dollarLoanSchedule: ApiRoute = { ...loanScheduleRoute(), path: '/accounts/610/loan-schedule' }
const cardStatements = apiRoute<CardStatements>('GET', '/accounts/15/statements', { view: 'full', account_id: 15, name: 'HSBC Red Mastercard', currency: 'PHP', statements: [] })

async function openAccountForm(page: Page, data: HouseholdData, name: RegExp, field: string, details: boolean): Promise<{ api: ApiMock; form: Locator }> {
  await mockHousehold(page, data)
  const api = await mockApi(page, [loanScheduleRoute()], { allow: [...householdSaveRoutes(data), ...householdDialogRoutes(data), cardStatements, dollarLoanSchedule] })
  await page.goto('/accounts')
  await page.waitForLoadState('networkidle')
  await page.getByRole('button', { name }).first().click()
  await page.getByRole('button', { name: 'Edit account', exact: true }).click()
  if (details) await page.getByRole('button', { name: 'Show details' }).click()
  const form = page.locator('form').filter({ has: page.locator(`[data-field="${field}"]`) })
  await expect(form).toBeVisible()
  return { api, form }
}

const openRecurring = async (page: Page, data: HouseholdData): Promise<Locator> => {
  await mockHousehold(page, data)
  await mockApi(page, householdCreateRoutes(data), { allow: householdSaveRoutes(data) })
  await page.goto('/allocations')
  await page.getByRole('button', { name: 'Add recurring entry', exact: true }).click()
  const dialog = page.locator('.fixed.inset-0.overflow-y-auto').last()
  await expect(dialog.getByRole('heading', { name: 'Add recurring entry' })).toBeVisible()
  return dialog
}

const wishlistItem = (id: number, name: string, extra: Partial<WishlistItem>): WishlistItem => ({
  id,
  user_id: household.user.id,
  name,
  estimated_cost: 10000,
  currency: 'PHP',
  priority: 'medium',
  is_purchased: false,
  payment_plan: 'full',
  created_at: '2026-02-01T09:00:00Z',
  ...extra,
})

async function openWishlist(page: Page, items: WishlistItem[]): Promise<void> {
  await mockHousehold(page, mix)
  await mockApi(page, [], { allow: [...householdWishlistRoutes(items), ...householdSaveRoutes(mix), ...householdCreateRoutes(mix)] })
  await page.goto('/allocations?tab=wishlist')
  await page.getByLabel('Show purchased').check({ timeout: READY_MS })
  await expect(page.getByTestId(`wishlist-item-${items[0]?.id}`)).toBeVisible({ timeout: READY_MS })
}

const wishlistForm = (page: Page): Locator => page.locator('form').filter({ has: page.getByPlaceholder('What are you saving for?') })

async function editWishlistItem(page: Page, item: WishlistItem): Promise<Locator> {
  await page.getByTestId(`wishlist-item-${item.id}`).getByRole('button', { name: 'Edit', exact: true }).click()
  const form = wishlistForm(page)
  await expect(form).toBeVisible()
  return form
}

test.describe('AC1 the complete set each field offers', () => {
  test('Settings Main account offers the active cash accounts and no card, loan, wallet, inactive or tag-only account', async ({ page }) => {
    await mockHousehold(page, mix)
    await mockApi(page, [], { allow: householdSaveRoutes(mix) })
    await page.goto('/settings')
    await expect(page.getByTestId('main-account')).toBeVisible({ timeout: READY_MS })
    expect(await offeredIds(page, page.locator('main'), 'main-account')).toEqual([11, 12, 16, 602, 603])
  })

  test('Loan From account offers active same-currency accounts the caller can add to and no wallet, inactive, dollar or read-only account', async ({ page }) => {
    await mockHousehold(page, mix)
    await mockApi(page, [loanScheduleRoute()], { allow: [...householdSaveRoutes(mix), ...householdDialogRoutes(mix), dollarLoanSchedule] })
    await page.goto('/accounts')
    await page.waitForLoadState('networkidle')
    await page.getByRole('button', { name: /Pag-IBIG housing loan/ }).first().click()
    await page.getByRole('button', { name: 'Record payment' }).click()
    const form = page.locator('form').filter({ has: page.locator('[data-field="from_account_id"]') })
    await expect(form).toBeVisible()
    expect(await offeredIds(page, form, 'from_account_id')).toEqual([11, 12, 16])
  })

  test('Wishlist Pay from offers every account the caller can add to except loans, and only cards for Installments', async ({ page }) => {
    const item = wishlistItem(821, 'Standing desk', {})
    await openWishlist(page, [item])
    const form = await editWishlistItem(page, item)
    expect(await offeredIds(page, form, 'wishlist-pay-from')).toEqual([11, 12, 13, 14, 15, 16, 601, 602, 605, 606, 607, 608])
    await form.getByRole('group', { name: 'Payment' }).getByRole('button', { name: 'Installments', exact: true }).click()
    expect(await offeredIds(page, form, 'wishlist-pay-from')).toEqual([15, 605, 606, 607, 608])
  })

  test('Shares credit limit with offers only unlinked active cards with a limit in the same currency', async ({ page }) => {
    const { form } = await openAccountForm(page, mix, /HSBC Red Mastercard/, 'shares_limit_with_account_id', true)
    expect(await offeredIds(page, form, 'shares_limit_with_account_id')).toEqual([605])
  })

  test('Paid from offers the owner own active payers and no card, loan, wallet, shared, inactive or the account itself', async ({ page }) => {
    const { form } = await openAccountForm(page, mix, /HSBC Red Mastercard/, 'payment_account_id', true)
    expect(await offeredIds(page, form, 'payment_account_id')).toEqual([11, 12, 602])
  })

  test('Overflow to offers the Paid from list without the chosen Paid from account', async ({ page }) => {
    const { form } = await openAccountForm(page, mix, /HSBC Red Mastercard/, 'payment_account_id', true)
    expect(await offeredIds(page, form, 'payment_overflow_account_id')).toEqual([12, 602])
  })

  test('A loan Paid from offers own active payers in the loan currency and no dollar account', async ({ page }) => {
    const { form } = await openAccountForm(page, mix, /Pag-IBIG housing loan/, 'payment_account_id', false)
    expect(await offeredIds(page, form, 'payment_account_id')).toEqual([11, 12])
  })

  test('Recurring Account offers writable accounts except loans and read-only accounts', async ({ page }) => {
    const dialog = await openRecurring(page, mix)
    expect(await offeredIds(page, dialog, 'account_id')).toEqual([11, 12, 13, 14, 15, 16, 601, 602, 605, 606, 607, 608])
  })

  test('Recurring Overflow account offers writable accounts except the chosen account, loans and wallets', async ({ page }) => {
    const dialog = await openRecurring(page, mix)
    await chooseAccount(dialog, 'account_id', 'BPI Payroll')
    expect(await offeredIds(page, dialog, 'overflow_account_id')).toEqual([12, 15, 16, 601, 602, 605, 606, 607, 608])
  })

  test('Recurring Transfer to offers non-card accounts and only a loan in the account currency', async ({ page }) => {
    const dialog = await openRecurring(page, mix)
    await chooseAccount(dialog, 'account_id', 'BPI Payroll')
    expect(await offeredIds(page, dialog, 'transfer_to_account_id')).toEqual([12, 13, 14, 16, 17, 601, 602])
  })
})

test.describe('AC2 disabled states', () => {
  test('Settings Main account is disabled while the save is in flight', async ({ page }) => {
    await mockHousehold(page, mix)
    await mockApi(page, [], { allow: [apiRoute<User>('PUT', '/auth/me', mix.user), ...householdSaveRoutes(mix)] })
    let release: () => void = () => undefined
    const held = new Promise<void>((resolve) => {
      release = resolve
    })
    await page.route('**/api/v1/auth/me', async (route) => {
      if (route.request().method() !== 'PUT') {
        await route.fallback()
        return
      }
      await held
      await route.fulfill({ json: { ...mix.user, main_account_id: PAYROLL } })
    })
    await page.goto('/settings')
    const trigger = page.getByTestId('main-account')
    await expect(trigger).toBeEnabled({ timeout: READY_MS })
    await chooseAccount(page.locator('main'), 'main-account', 'BPI Payroll')
    await expect(trigger).toBeDisabled()
    release()
    await expect(trigger).toBeEnabled()
  })

  test('Transfer to is disabled when the Account is a credit card', async ({ page }) => {
    const dialog = await openRecurring(page, mix)
    await expect(accountTrigger(dialog, 'transfer_to_account_id')).toBeEnabled()
    await chooseAccount(dialog, 'account_id', 'HSBC Red Mastercard')
    await expect(accountTrigger(dialog, 'transfer_to_account_id')).toBeDisabled()
  })

  test('Shares credit limit with is disabled while another card is linked to this one', async ({ page }) => {
    const linked: HouseholdData = { ...mix, accounts: mix.accounts.map((a) => (a.id === 606 ? { ...a, shares_limit_with_account_id: 15 } : a)) }
    const { form } = await openAccountForm(page, linked, /HSBC Red Mastercard/, 'shares_limit_with_account_id', true)
    await expect(accountTrigger(form, 'shares_limit_with_account_id')).toBeDisabled()
  })

  test('Wishlist Pay from is disabled once the purchase created its card installment', async ({ page }) => {
    const locked = wishlistItem(822, 'Phone', { is_purchased: true, purchased_at: '2026-03-02T09:00:00Z', payment_plan: 'installment', installment_months: 12, account_id: 15, installment_entry_id: 77 })
    await openWishlist(page, [locked])
    const form = await editWishlistItem(page, locked)
    await expect(accountTrigger(form, 'wishlist-pay-from')).toBeDisabled()
  })
})

test.describe('AC2 stored values', () => {
  test('Settings shows a disabled Loading while the accounts load', async ({ page }) => {
    await mockHousehold(page, { ...mix, user: { ...mix.user, main_account_id: PAYROLL } })
    await mockApi(page, [], { allow: householdSaveRoutes(mix) })
    let release: () => void = () => undefined
    const held = new Promise<void>((resolve) => {
      release = resolve
    })
    await page.route('**/api/v1/accounts/**', async (route) => {
      if (route.request().method() === 'GET' && new URL(route.request().url()).pathname === '/api/v1/accounts/') await held
      await route.fallback()
    })
    await page.goto('/settings')
    const trigger = page.getByTestId('main-account')
    await expect(trigger).toContainText('Loading…', { timeout: READY_MS })
    await trigger.click()
    await expect(page.getByRole('option', { name: 'Loading…' })).toBeDisabled()
    release()
  })

  test('Wishlist shows an enabled stored account name for an account the choices do not offer', async ({ page }) => {
    const stored = wishlistItem(823, 'Camera', { payment_plan: 'installment', installment_months: 6, account_id: PAYROLL })
    await openWishlist(page, [stored])
    const form = await editWishlistItem(page, stored)
    await expect(accountTrigger(form, 'wishlist-pay-from')).toBeEnabled()
    await expect(accountTrigger(form, 'wishlist-pay-from')).toContainText('BPI Payroll')
  })

  test('Wishlist shows Account N when the stored account is not in the loaded list', async ({ page }) => {
    const orphan = wishlistItem(824, 'Bike', { account_id: 9999 })
    await openWishlist(page, [orphan])
    const form = await editWishlistItem(page, orphan)
    await expect(accountTrigger(form, 'wishlist-pay-from')).toBeEnabled()
    await expect(accountTrigger(form, 'wishlist-pay-from')).toContainText('Account 9999')
  })

  test('Account routing lets a shared admin clear a Current account target they cannot pick with null', async ({ page }) => {
    const adminPerms = { ...base.permissions, can_edit_settings: true }
    const shared: HouseholdData = {
      ...mix,
      accounts: mix.accounts.map((a) => (a.id === 15 ? { ...a, my_role: 'admin' as const, owner_id: 2, owner_name: 'Jun R.', permissions: adminPerms, payment_account_id: 9999 } : a)),
    }
    const { api, form } = await openAccountForm(page, shared, /HSBC Red Mastercard/, 'payment_account_id', true)
    await expect(accountTrigger(form, 'payment_account_id')).toContainText('Current account')
    expect(await offeredIds(page, form, 'payment_account_id')).toEqual([16])
    await openAccountList(form, 'payment_account_id')
    await page.getByRole('option', { name: 'Not set' }).click()
    await form.getByRole('button', { name: 'Update account', exact: true }).click()
    await expect.poll(() => api.bodies('PUT', '/accounts/15').length).toBe(1)
    expect((api.bodies('PUT', '/accounts/15')[0] as { payment_account_id?: number | null }).payment_account_id).toBeNull()
  })

  test('Account routing clears a Current account stored target with null', async ({ page }) => {
    const hidden: HouseholdData = { ...mix, accounts: mix.accounts.map((a) => (a.id === 15 ? { ...a, payment_account_id: 9999 } : a)) }
    const { api, form } = await openAccountForm(page, hidden, /HSBC Red Mastercard/, 'payment_account_id', true)
    await expect(accountTrigger(form, 'payment_account_id')).toContainText('Current account')
    await openAccountList(form, 'payment_account_id')
    await page.getByRole('option', { name: 'Not set' }).click()
    await form.getByRole('button', { name: 'Update account', exact: true }).click()
    await expect.poll(() => api.bodies('PUT', '/accounts/15').length).toBe(1)
    expect((api.bodies('PUT', '/accounts/15')[0] as { payment_account_id?: number | null }).payment_account_id).toBeNull()
  })
})

// ─── Audit fixes: each field behaves as its native select did ──────────────────────────────────────────────────

/**
 * Whether the open phone sheet's Done button is the topmost element at its centre (nothing paints over it). The open
 * sheet makes the rest of the page inert, which also takes it out of hit testing, so the probe lifts that for a moment:
 * it asks what is painted on top, not what takes the tap.
 */
const doneIsOnTop = (page: Page): Promise<boolean> =>
  page.locator('[data-account-select-done]').evaluate((el) => {
    const inert = Array.from(document.querySelectorAll('[inert]'))
    for (const n of inert) n.removeAttribute('inert')
    const box = el.getBoundingClientRect()
    const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2)
    for (const n of inert) n.setAttribute('inert', '')
    return hit !== null && el.contains(hit)
  })

test.describe('The phone sheet over app chrome', () => {
  test('Settings Main account sheet is drawn above the bottom navigation', async ({ page }, info) => {
    test.skip(info.project.name !== 'phone', 'the sheet opens on a phone')
    await openSettings(page)
    await page.getByTestId('main-account').click()
    await expect(page.locator('[data-account-select-done]')).toBeVisible()
    await page.screenshot({ path: info.outputPath('settings-sheet.png') })
    expect(await doneIsOnTop(page), 'nothing covers the Done button').toBe(true)
    await page.locator('[data-account-select-done]').click()
    await expect(page.getByTestId('main-account')).toHaveAttribute('aria-expanded', 'false')
  })

  test('a modal-hosted sheet still opens above its dialog and the navigation', async ({ page }, info) => {
    test.skip(info.project.name !== 'phone', 'the sheet opens on a phone')
    const dialog = await openRecurring(page, world)
    await openAccountList(dialog, 'account_id')
    await expect(page.locator('[data-account-select-done]')).toBeVisible()
    expect(await doneIsOnTop(page), 'nothing covers the Done button').toBe(true)
    await page.locator('[data-account-select-done]').click()
    await expect(accountTrigger(dialog, 'account_id')).toHaveAttribute('aria-expanded', 'false')
  })
})

test.describe('Picking the chosen account again changes nothing', () => {
  test('Recurring Account re-picked keeps a currency set by hand', async ({ page }) => {
    const dialog = await openRecurring(page, world)
    await chooseAccount(dialog, 'account_id', 'BPI Payroll')
    const currency = dialog.locator('select').filter({ has: page.locator('option[value="USD"]') })
    await currency.selectOption('USD')
    await chooseAccount(dialog, 'account_id', 'BPI Payroll')
    await expect(currency).toHaveValue('USD')
  })

  test('Settings Main account re-picked sends no update', async ({ page }) => {
    const api = await openSettings(page, { ...world, user: { ...world.user, main_account_id: PAYROLL } })
    const trigger = page.getByTestId('main-account')
    await expect(trigger).toContainText('BPI Payroll')
    await chooseAccount(page.locator('main'), 'main-account', 'BPI Payroll')
    await expect(trigger).toBeEnabled()
    await trigger.click()
    await page.getByRole('option', { name: /None \(all cash accounts\)/ }).click()
    await expect.poll(() => api.bodies('PUT', '/auth/me').length).toBeGreaterThan(0)
    expect(api.bodies('PUT', '/auth/me')).toEqual([{ main_account_id: null }])
  })

  test('Settings None re-picked sends no update', async ({ page }) => {
    const api = await openSettings(page)
    const trigger = page.getByTestId('main-account')
    await expect(trigger).toContainText('None (all cash accounts)')
    await trigger.click()
    await page.getByRole('option', { name: /None \(all cash accounts\)/ }).click()
    await expect(trigger).toHaveAttribute('aria-expanded', 'false')
    await expect(trigger).toBeEnabled()
    await chooseAccount(page.locator('main'), 'main-account', 'BPI Payroll')
    await expect.poll(() => api.bodies('PUT', '/auth/me').length).toBeGreaterThan(0)
    expect(api.bodies('PUT', '/auth/me')).toEqual([{ main_account_id: PAYROLL }])
  })
})

test.describe('Recurring Account validation order', () => {
  test('with Account and Amount both empty the Amount is flagged first', async ({ page }) => {
    const dialog = await openRecurring(page, world)
    await dialog.locator('input[type="text"]').first().fill('Water delivery')
    await dialog.getByRole('button', { name: 'Save recurring entry', exact: true }).click()
    await expect(dialog.getByTestId('field-error-amount')).toHaveText('Please enter an amount greater than zero.')
    await expect(dialog.locator('input[data-field="amount"]')).toBeFocused()
    await expect(dialog.getByTestId('field-error-account_id')).toHaveCount(0)
  })
})

test.describe('Loan From before the date', () => {
  const loanWorld = withLoan(world)
  const paymentRoute = apiRoute('POST', `/accounts/${housingLoan.id}/loan-payment`, { id: 990 }, 201)

  async function openLoanPayment(page: Page, mode: 'Record payment' | 'Extra principal' = 'Record payment'): Promise<{ api: ApiMock; form: Locator }> {
    await mockHousehold(page, loanWorld)
    const api = await mockApi(page, [loanScheduleRoute()], { allow: [...householdSaveRoutes(loanWorld), ...householdDialogRoutes(loanWorld), paymentRoute] })
    await page.goto('/accounts')
    await page.waitForLoadState('networkidle')
    await page.getByRole('button', { name: /Pag-IBIG housing loan/ }).first().click()
    await page.getByRole('button', { name: mode, exact: true }).click()
    const form = page.locator('form').filter({ has: page.locator('[data-field="from_account_id"]') })
    await expect(form).toBeVisible()
    return { api, form }
  }

  async function clearFrom(page: Page, form: Locator): Promise<void> {
    await openAccountList(form, 'from_account_id')
    await page.getByRole('option', { name: 'Select account' }).click()
    await expect(accountTrigger(form, 'from_account_id')).toContainText('Select account')
  }

  for (const by of ['click', 'Enter', 'Space'] as const) {
    test(`with From and Date both empty the From message shows first, by ${by}`, async ({ page }) => {
      const { api, form } = await openLoanPayment(page)
      await clearFrom(page, form)
      await form.getByTestId('loan-payment-date').fill('')
      // Every field that takes the focus, or that the browser's own check stops at, in order.
      await form.evaluate((el) => {
        const seen: string[] = []
        const note = (event: Event) => seen.push(`${event.type}: ${(event.target as Element).closest('[data-field]')?.getAttribute('data-field') ?? (event.target as Element).getAttribute('data-testid') ?? ''}`)
        Object.assign(window, { __seen: seen })
        const save = el.querySelector<HTMLElement>('button[type="submit"]')
        save?.focus()
        el.addEventListener('focusin', note)
        el.addEventListener('invalid', note, true)
      })
      const save = form.locator('button[type="submit"]')
      if (by === 'click') await save.click()
      else await page.keyboard.press(by)
      await expect(form.getByTestId('field-error-from_account_id')).toHaveText('Choose an account')
      await expect(accountTrigger(form, 'from_account_id')).toBeFocused()
      expect(await page.evaluate(() => (window as unknown as { __seen: string[] }).__seen), 'nothing else takes the focus first').toEqual(['focusin: from_account_id'])
      expect(api.count('POST', `/accounts/${housingLoan.id}/loan-payment`)).toBe(0)
    })
  }

  test('with a payer and an empty date the browser blocks the save and nothing is sent', async ({ page }) => {
    const { api, form } = await openLoanPayment(page)
    await clearFrom(page, form)
    await chooseAccount(form, 'from_account_id', 'BPI Payroll')
    const date = form.getByTestId('loan-payment-date')
    await date.fill('')
    await form.locator('button[type="submit"]').click()
    await expect(date).toBeFocused()
    expect(await date.evaluate((el) => (el as HTMLInputElement).validity.valueMissing)).toBe(true)
    await expect(form.getByTestId('field-error-from_account_id')).toHaveCount(0)
    expect(api.count('POST', `/accounts/${housingLoan.id}/loan-payment`)).toBe(0)
  })

  test('an extra principal with Amount and From empty flags the Amount first, as before', async ({ page }) => {
    const { api, form } = await openLoanPayment(page, 'Extra principal')
    await clearFrom(page, form)
    await form.locator('button[type="submit"]').click()
    await expect(form.locator('input[type="number"]').first()).toBeFocused()
    await expect(form.getByTestId('field-error-from_account_id')).toHaveCount(0)
    expect(api.count('POST', `/accounts/${housingLoan.id}/loan-prepayment`)).toBe(0)
  })
})

test.describe('Account routing stored values outside the offered list', () => {
  test('Overflow to shows an enabled Current account when Paid from takes its stored account', async ({ page }) => {
    const routed: HouseholdData = { ...mix, accounts: mix.accounts.map((a) => (a.id === 15 ? { ...a, payment_overflow_account_id: 12 } : a)) }
    const { api, form } = await openAccountForm(page, routed, /HSBC Red Mastercard/, 'payment_account_id', true)
    await expect(shown(form, 'payment_overflow_account_id')).toHaveText('Metrobank Savings')
    await chooseAccount(form, 'payment_account_id', 'Metrobank Savings')
    const overflow = accountTrigger(form, 'payment_overflow_account_id')
    await expect(overflow).toBeEnabled()
    await expect(overflow).toContainText('Current account')
    await openAccountList(form, 'payment_overflow_account_id')
    await expect(page.getByRole('option', { name: 'Current account' })).toBeEnabled()
    await page.keyboard.press('Escape')
    await form.getByRole('button', { name: 'Update account', exact: true }).click()
    await expect.poll(() => api.bodies('PUT', '/accounts/15').length).toBe(1)
    const sent = api.bodies('PUT', '/accounts/15')[0] as Record<string, unknown>
    expect(sent.payment_account_id).toBe(12)
    expect('payment_overflow_account_id' in sent).toBe(false)
  })

  test('Overflow to clears that Current account with null', async ({ page }) => {
    const routed: HouseholdData = { ...mix, accounts: mix.accounts.map((a) => (a.id === 15 ? { ...a, payment_overflow_account_id: 12 } : a)) }
    const { api, form } = await openAccountForm(page, routed, /HSBC Red Mastercard/, 'payment_account_id', true)
    await chooseAccount(form, 'payment_account_id', 'Metrobank Savings')
    await openAccountList(form, 'payment_overflow_account_id')
    await page.getByRole('option', { name: 'Not set' }).click()
    await form.getByRole('button', { name: 'Update account', exact: true }).click()
    await expect.poll(() => api.bodies('PUT', '/accounts/15').length).toBe(1)
    expect((api.bodies('PUT', '/accounts/15')[0] as Record<string, unknown>).payment_overflow_account_id).toBeNull()
  })

  test('a loan Paid from in another currency shows an enabled Current account, stays out of an unchanged save and clears with null', async ({ page }) => {
    const dollarPayer: HouseholdData = { ...mix, accounts: mix.accounts.map((a) => (a.id === housingLoan.id ? { ...a, payment_account_id: 602 } : a)) }
    const { api, form } = await openAccountForm(page, dollarPayer, /Pag-IBIG housing loan/, 'payment_account_id', false)
    const trigger = accountTrigger(form, 'payment_account_id')
    await expect(trigger).toBeEnabled()
    await expect(trigger).toContainText('Current account')
    await openAccountList(form, 'payment_account_id')
    await expect(page.getByRole('option', { name: 'Current account' })).toBeEnabled()
    await page.keyboard.press('Escape')
    await form.getByRole('button', { name: 'Update account', exact: true }).click()
    await expect.poll(() => api.bodies('PUT', `/accounts/${housingLoan.id}`).length).toBe(1)
    expect('payment_account_id' in (api.bodies('PUT', `/accounts/${housingLoan.id}`)[0] as object)).toBe(false)
  })

  test('a loan Paid from in another currency clears with null', async ({ page }) => {
    const dollarPayer: HouseholdData = { ...mix, accounts: mix.accounts.map((a) => (a.id === housingLoan.id ? { ...a, payment_account_id: 602 } : a)) }
    const { api, form } = await openAccountForm(page, dollarPayer, /Pag-IBIG housing loan/, 'payment_account_id', false)
    await openAccountList(form, 'payment_account_id')
    await page.getByRole('option', { name: 'Not set' }).click()
    await form.getByRole('button', { name: 'Update account', exact: true }).click()
    await expect.poll(() => api.bodies('PUT', `/accounts/${housingLoan.id}`).length).toBe(1)
    expect((api.bodies('PUT', `/accounts/${housingLoan.id}`)[0] as Record<string, unknown>).payment_account_id).toBeNull()
  })
})

test.describe('The saved value of each pick', () => {
  test('Loan From sends the picked account as from_account_id', async ({ page }) => {
    const loanWorld = withLoan(world)
    await mockHousehold(page, loanWorld)
    const api = await mockApi(page, [loanScheduleRoute()], {
      allow: [...householdSaveRoutes(loanWorld), ...householdDialogRoutes(loanWorld), apiRoute('POST', `/accounts/${housingLoan.id}/loan-payment`, { id: 990 }, 201)],
    })
    await page.goto('/accounts')
    await page.waitForLoadState('networkidle')
    await page.getByRole('button', { name: /Pag-IBIG housing loan/ }).first().click()
    await page.getByRole('button', { name: 'Record payment' }).click()
    const form = page.locator('form').filter({ has: page.locator('[data-field="from_account_id"]') })
    await chooseAccount(form, 'from_account_id', 'Metrobank Savings')
    await form.locator('button[type="submit"]').click()
    await expect.poll(() => api.bodies('POST', `/accounts/${housingLoan.id}/loan-payment`).length).toBe(1)
    expect(api.bodies('POST', `/accounts/${housingLoan.id}/loan-payment`)[0]).toMatchObject({ from_account_id: 12 })
  })

  test('Shares credit limit with sends the picked card', async ({ page }) => {
    const { api, form } = await openAccountForm(page, mix, /HSBC Red Mastercard/, 'shares_limit_with_account_id', true)
    await chooseAccount(form, 'shares_limit_with_account_id', 'Visa B')
    await form.getByRole('button', { name: 'Update account', exact: true }).click()
    await expect.poll(() => api.bodies('PUT', '/accounts/15').length).toBe(1)
    expect((api.bodies('PUT', '/accounts/15')[0] as Record<string, unknown>).shares_limit_with_account_id).toBe(605)
  })

  test('Account routing Overflow to sends the picked account', async ({ page }) => {
    const { api, form } = await openAccountForm(page, mix, /HSBC Red Mastercard/, 'payment_overflow_account_id', true)
    await chooseAccount(form, 'payment_overflow_account_id', 'Metrobank Savings')
    await form.getByRole('button', { name: 'Update account', exact: true }).click()
    await expect.poll(() => api.bodies('PUT', '/accounts/15').length).toBe(1)
    const sent = api.bodies('PUT', '/accounts/15')[0] as Record<string, unknown>
    expect(sent.payment_overflow_account_id).toBe(12)
    expect('payment_account_id' in sent).toBe(false)
  })

  test('Recurring Overflow account sends the picked account', async ({ page }) => {
    await mockHousehold(page, world)
    const api = await mockApi(page, householdCreateRoutes(world), { allow: householdSaveRoutes(world) })
    await page.goto('/allocations')
    await page.getByRole('button', { name: 'Add recurring entry', exact: true }).click()
    const dialog = page.locator('.fixed.inset-0.overflow-y-auto').last()
    await expect(dialog.getByRole('heading', { name: 'Add recurring entry' })).toBeVisible()
    await dialog.locator('input[type="text"]').first().fill('Water delivery')
    await chooseAccount(dialog, 'account_id', 'BPI Payroll')
    await dialog.locator('input[data-field="amount"]').fill('250')
    await chooseAccount(dialog, 'overflow_account_id', 'Metrobank Savings')
    await dialog.getByRole('button', { name: 'Save recurring entry', exact: true }).click()
    await expect.poll(() => api.bodies('POST', '/budget-entries/').length).toBe(1)
    expect(api.bodies('POST', '/budget-entries/')[0]).toMatchObject({ account_id: PAYROLL, overflow_account_id: 12 })
  })

  test('a loan Paid from sends the picked account', async ({ page }) => {
    const { api, form } = await openAccountForm(page, mix, /Pag-IBIG housing loan/, 'payment_account_id', false)
    await chooseAccount(form, 'payment_account_id', 'Metrobank Savings')
    await form.getByRole('button', { name: 'Update account', exact: true }).click()
    await expect.poll(() => api.bodies('PUT', `/accounts/${housingLoan.id}`).length).toBe(1)
    expect((api.bodies('PUT', `/accounts/${housingLoan.id}`)[0] as Record<string, unknown>).payment_account_id).toBe(12)
  })

  test('a shared admin keeps a visible but ineligible stored target out of an unrelated update', async ({ page }) => {
    const adminPerms = { ...base.permissions, can_edit_settings: true }
    // 603 is the owner's checking, shared with the caller as a viewer: listed, but not a target they can pick.
    const shared: HouseholdData = {
      ...mix,
      accounts: mix.accounts.map((a) => (a.id === 15 ? { ...a, my_role: 'admin' as const, owner_id: 2, owner_name: 'Jun R.', permissions: adminPerms, payment_account_id: 603 } : a)),
    }
    const { api, form } = await openAccountForm(page, shared, /HSBC Red Mastercard/, 'payment_account_id', true)
    await expect(accountTrigger(form, 'payment_account_id')).toContainText('Current account')
    expect(await offeredIds(page, form, 'payment_account_id')).toEqual([16])
    const name = form.getByPlaceholder('Enter account name')
    await name.fill('HSBC Red')
    await form.getByRole('button', { name: 'Update account', exact: true }).click()
    await expect.poll(() => api.bodies('PUT', '/accounts/15').length).toBe(1)
    const sent = api.bodies('PUT', '/accounts/15')[0] as Record<string, unknown>
    expect(sent.name).toBe('HSBC Red')
    expect('payment_account_id' in sent).toBe(false)
    expect('payment_overflow_account_id' in sent).toBe(false)
  })
})

test.describe('Loan From after a refresh', () => {
  test('a payer that turns inactive while the form is open blocks the save as an empty one does', async ({ page }) => {
    const loanWorld = withLoan(world)
    const paymentPath = `/accounts/${housingLoan.id}/loan-payment`
    await mockHousehold(page, loanWorld)
    const api = await mockApi(page, [loanScheduleRoute()], {
      allow: [...householdSaveRoutes(loanWorld), ...householdDialogRoutes(loanWorld), errorRoute('POST', paymentPath, 400, 'That account is inactive.')],
    })
    await page.goto('/accounts')
    await page.waitForLoadState('networkidle')
    // With a tag filter on, routing reads the whole list through a live query, which a save refreshes.
    await page.getByLabel('Filter by tag').selectOption({ label: 'Household' })
    await page.waitForLoadState('networkidle')
    await page.getByRole('button', { name: /Pag-IBIG housing loan/ }).first().click()
    await page.getByRole('button', { name: 'Record payment' }).click()
    const form = page.locator('form').filter({ has: page.locator('[data-field="from_account_id"]') })
    await chooseAccount(form, 'from_account_id', 'Metrobank Savings')
    const refreshed = loanWorld.accounts.map((a) => (a.id === 12 ? { ...a, is_active: false } : a))
    await addRoutes(page, [apiRoute<PaginatedResponse<Account>>('GET', '/accounts/', { items: refreshed, total: refreshed.length, has_more: false })])
    // The frozen clock would stamp the refresh with the list's own time: a minute on, it is the newer copy, as it is live.
    await page.clock.setFixedTime(new Date(HOUSEHOLD_NOW.getTime() + 60_000))
    await form.locator('button[type="submit"]').click()
    await expect(form.getByText('That account is inactive.')).toBeVisible()
    expect(api.count('POST', paymentPath)).toBe(1)
    // The refreshed list no longer offers the payer, so Save stops as it does on an empty From and sends nothing.
    const trigger = accountTrigger(form, 'from_account_id')
    await expect(trigger).toContainText('Select account')
    await form.locator('button[type="submit"]').click()
    await expect(form.getByTestId('field-error-from_account_id')).toHaveText('Choose an account')
    await expect(trigger).toBeFocused()
    expect(api.requests().filter((r) => r === `POST ${paymentPath}`)).toHaveLength(1)
  })
})

test.describe('Recurring fields with a value their list no longer offers', () => {
  test('Overflow shows None when the Account takes its account and the save still sends the draft value as on main', async ({ page }) => {
    await mockHousehold(page, world)
    const api = await mockApi(page, householdCreateRoutes(world), { allow: householdSaveRoutes(world) })
    await page.goto('/allocations')
    await page.getByRole('button', { name: 'Add recurring entry', exact: true }).click()
    const dialog = page.locator('.fixed.inset-0.overflow-y-auto').last()
    await expect(dialog.getByRole('heading', { name: 'Add recurring entry' })).toBeVisible()
    await dialog.locator('input[type="text"]').first().fill('Water delivery')
    await dialog.locator('input[data-field="amount"]').fill('250')
    await chooseAccount(dialog, 'account_id', 'BPI Payroll')
    await chooseAccount(dialog, 'overflow_account_id', 'Metrobank Savings')
    await chooseAccount(dialog, 'account_id', 'Metrobank Savings')
    const overflow = accountTrigger(dialog, 'overflow_account_id')
    await expect(overflow).toContainText('None')
    await expect(overflow).not.toContainText('Choose an account')
    await dialog.getByRole('button', { name: 'Save recurring entry', exact: true }).click()
    await expect.poll(() => api.bodies('POST', '/budget-entries/').length).toBe(1)
    expect(api.bodies('POST', '/budget-entries/')[0]).toMatchObject({ account_id: 12, overflow_account_id: 12 })
  })

  test('an entry whose stored Account and Transfer to are not offered shows Select account and None (a payment)', async ({ page }) => {
    const isMeralco = (e: HouseholdData['entries'][number]): boolean => e.view === 'full' && e.name === 'Meralco'
    expect(mix.entries.some(isMeralco), 'the fixture has Meralco').toBe(true)
    const stale: HouseholdData = { ...mix, entries: mix.entries.map((e) => (isMeralco(e) ? { ...e, account_id: 603, transfer_to_account_id: 604 } : e)) }
    await mockHousehold(page, stale)
    await mockApi(page, [], { allow: [...householdSaveRoutes(stale), ...householdDialogRoutes(stale)] })
    await page.goto('/allocations?tab=recurring')
    await page.waitForLoadState('networkidle')
    await page.getByLabel('Search recurring entries').fill('Meralco')
    await page.locator('[data-testid^="kind-section-"] article').filter({ has: page.getByText('Meralco', { exact: true }) }).first().getByText('Meralco', { exact: true }).click()
    const dialog = page.locator('.fixed.inset-0.overflow-y-auto').last()
    await expect(dialog.getByRole('button', { name: 'Update recurring entry', exact: true })).toBeVisible()
    await expect(accountTrigger(dialog, 'account_id')).toContainText('Select account')
    await expect(accountTrigger(dialog, 'transfer_to_account_id')).toContainText('None (a payment)')
  })
})

test.describe('Recurring Transfer to saved value', () => {
  test('Transfer to sends the picked account as transfer_to_account_id', async ({ page }) => {
    await mockHousehold(page, world)
    const api = await mockApi(page, householdCreateRoutes(world), { allow: householdSaveRoutes(world) })
    await page.goto('/allocations')
    await page.getByRole('button', { name: 'Add recurring entry', exact: true }).click()
    const dialog = page.locator('.fixed.inset-0.overflow-y-auto').last()
    await expect(dialog.getByRole('heading', { name: 'Add recurring entry' })).toBeVisible()
    await dialog.locator('input[type="text"]').first().fill('Savings sweep')
    await chooseAccount(dialog, 'account_id', 'BPI Payroll')
    await dialog.locator('input[data-field="amount"]').fill('5000')
    await chooseAccount(dialog, 'transfer_to_account_id', 'Metrobank Savings')
    await dialog.getByRole('button', { name: 'Save recurring entry', exact: true }).click()
    await expect.poll(() => api.bodies('POST', '/budget-entries/').length).toBe(1)
    expect(api.bodies('POST', '/budget-entries/')[0]).toMatchObject({ account_id: PAYROLL, transfer_to_account_id: 12 })
  })
})

test.describe('Recurring Account clears the Day errors', () => {
  test('changing the Account clears a Day of month error, as the select did', async ({ page }) => {
    const dialog = await openRecurring(page, world)
    await dialog.locator('input[type="text"]').first().fill('Water delivery')
    await chooseAccount(dialog, 'account_id', 'BPI Payroll')
    await dialog.locator('input[data-field="amount"]').fill('250')
    await dialog.locator('select[data-field="day"]').selectOption('day')
    await dialog.locator('input[data-field="day_of_month"]').evaluate((el) => {
      if (el instanceof HTMLInputElement) el.value = '45'
    })
    await dialog.getByRole('button', { name: 'Save recurring entry', exact: true }).click()
    const error = dialog.getByTestId('field-error-day_of_month')
    await expect(error).toBeVisible()
    await chooseAccount(dialog, 'account_id', 'Metrobank Savings')
    await expect(error).toHaveCount(0)
  })
})

test.describe('Recurring leading row clears a value the list no longer offers', () => {
  test('picking None on an Overflow its list no longer offers saves no overflow account', async ({ page }) => {
    await mockHousehold(page, world)
    const api = await mockApi(page, householdCreateRoutes(world), { allow: householdSaveRoutes(world) })
    await page.goto('/allocations')
    await page.getByRole('button', { name: 'Add recurring entry', exact: true }).click()
    const dialog = page.locator('.fixed.inset-0.overflow-y-auto').last()
    await expect(dialog.getByRole('heading', { name: 'Add recurring entry' })).toBeVisible()
    await dialog.locator('input[type="text"]').first().fill('Water delivery')
    await dialog.locator('input[data-field="amount"]').fill('250')
    await chooseAccount(dialog, 'account_id', 'BPI Payroll')
    await chooseAccount(dialog, 'overflow_account_id', 'Metrobank Savings')
    await chooseAccount(dialog, 'account_id', 'Metrobank Savings')
    await expect(accountTrigger(dialog, 'overflow_account_id')).toContainText('None')
    await openAccountList(dialog, 'overflow_account_id')
    await page.getByRole('option', { name: 'None', exact: true }).click()
    await dialog.getByRole('button', { name: 'Save recurring entry', exact: true }).click()
    await expect.poll(() => api.bodies('POST', '/budget-entries/').length).toBe(1)
    const sent = api.bodies('POST', '/budget-entries/')[0] as Record<string, unknown>
    expect(sent.account_id).toBe(12)
    // An add form leaves an empty overflow out of the body, as on main.
    expect('overflow_account_id' in sent).toBe(false)
  })

  test('picking None (a payment) on a stored Transfer to the list does not offer clears it with null', async ({ page }) => {
    const isMeralco = (e: HouseholdData['entries'][number]): boolean => e.view === 'full' && e.name === 'Meralco'
    const meralco = mix.entries.find(isMeralco)
    if (!meralco || meralco.view !== 'full') throw new Error('the fixture has no Meralco')
    const stale: HouseholdData = { ...mix, entries: mix.entries.map((e) => (isMeralco(e) ? { ...e, transfer_to_account_id: 604 } : e)) }
    await mockHousehold(page, stale)
    const api = await mockApi(page, [], {
      allow: [...householdSaveRoutes(stale), ...householdDialogRoutes(stale), apiRoute('PUT', `/budget-entries/${meralco.id}`, { ...meralco, transfer_to_account_id: null })],
    })
    await page.goto('/allocations?tab=recurring')
    await page.waitForLoadState('networkidle')
    await page.getByLabel('Search recurring entries').fill('Meralco')
    await page.locator('[data-testid^="kind-section-"] article').filter({ has: page.getByText('Meralco', { exact: true }) }).first().getByText('Meralco', { exact: true }).click()
    const dialog = page.locator('.fixed.inset-0.overflow-y-auto').last()
    await expect(dialog.getByRole('button', { name: 'Update recurring entry', exact: true })).toBeVisible()
    await expect(accountTrigger(dialog, 'transfer_to_account_id')).toContainText('None (a payment)')
    await openAccountList(dialog, 'transfer_to_account_id')
    await page.getByRole('option', { name: 'None (a payment)', exact: true }).click()
    await dialog.getByRole('button', { name: 'Update recurring entry', exact: true }).click()
    await expect.poll(() => api.bodies('PUT', `/budget-entries/${meralco.id}`).length).toBe(1)
    expect((api.bodies('PUT', `/budget-entries/${meralco.id}`)[0] as Record<string, unknown>).transfer_to_account_id).toBeNull()
  })

  test('picking Select account on an Account its list no longer offers empties it and the app guard stops the save', async ({ page }) => {
    const isMeralco = (e: HouseholdData['entries'][number]): boolean => e.view === 'full' && e.name === 'Meralco'
    const meralco = mix.entries.find(isMeralco)
    if (!meralco || meralco.view !== 'full') throw new Error('the fixture has no Meralco')
    const stale: HouseholdData = { ...mix, entries: mix.entries.map((e) => (isMeralco(e) ? { ...e, account_id: 603 } : e)) }
    await mockHousehold(page, stale)
    const api = await mockApi(page, [], {
      allow: [...householdSaveRoutes(stale), ...householdDialogRoutes(stale), apiRoute('PUT', `/budget-entries/${meralco.id}`, meralco)],
    })
    await page.goto('/allocations?tab=recurring')
    await page.waitForLoadState('networkidle')
    await page.getByLabel('Search recurring entries').fill('Meralco')
    await page.locator('[data-testid^="kind-section-"] article').filter({ has: page.getByText('Meralco', { exact: true }) }).first().getByText('Meralco', { exact: true }).click()
    const dialog = page.locator('.fixed.inset-0.overflow-y-auto').last()
    await expect(dialog.getByRole('button', { name: 'Update recurring entry', exact: true })).toBeVisible()
    await expect(accountTrigger(dialog, 'account_id')).toContainText('Select account')
    await openAccountList(dialog, 'account_id')
    await page.getByRole('option', { name: 'Select account', exact: true }).click()
    await dialog.getByRole('button', { name: 'Update recurring entry', exact: true }).click()
    await expect(dialog.getByTestId('field-error-account_id')).toHaveText('Please select an account to post this recurring entry into.')
    expect(api.count('PUT', `/budget-entries/${meralco.id}`)).toBe(0)
  })
})
