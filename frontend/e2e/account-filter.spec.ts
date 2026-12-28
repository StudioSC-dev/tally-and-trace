// STU-820: the account filter (pick several). A trigger showing up to three stacked logos of the chosen accounts and
// their count, or the caller's empty text, opens STU-818's rows with a checkbox each: a search box, a Recent group,
// type groups as fieldsets with a group checkbox (partly checked when some are) and a collapse button, an "Only" button
// per row, and Clear and Done. On desktop it is a popup that is not modal; on a phone the modal bottom sheet. It is
// the Transactions Accounts filter, a savings tracker's Accounts to aggregate and a budget envelope's Accounts. The
// allocation form's Account and the Recurring section filters move to the account dropdown (`AccountSelect`). The API
// is faked in the browser: the household fixture plus a few accounts with banks.
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import AxeBuilder from '@axe-core/playwright'
import { expect, test } from '@playwright/test'
import type { Locator, Page } from '@playwright/test'
import type { Account, Allocation, BudgetEntry, FullBudgetEntry, RecordPermissions } from '@tally-trace/shared'
import { openBudget } from './support/budgets'
import { accountTrigger, chooseAccount, closeAccountList, openAccountList, optionName } from './support/accountSelect'
import {
  acct,
  editorPerms,
  household,
  householdCreateRoutes,
  householdSaveRoutes,
  householdViewRoutes,
  householdWishlistRoutes,
  mockHousehold,
  savedAllocation,
} from './support/fixtures/household'
import type { HouseholdData } from './support/fixtures/household'
import { addRoutes, errorRoute } from './support/mockApi'
import type { ApiMock, ApiRoute } from './support/mockApi'
import { chooseIn, expectValue } from './support/select'
import { shot } from './support/shot'
import { entryRows } from './support/transactions'
import { endMoves } from './support/add'

/** How long the first render may take: the preview server is cold on a spec's first visit. */
const READY_MS = 15_000
const FRONTEND = fileURLToPath(new URL('..', import.meta.url))

const bdoPlatinum = acct({ id: 401, name: 'BDO Platinum', account_type: 'credit', balance: -1200, credit_limit: 50000, bank: 'bdo', card_network: 'visa' })
const pesoSavings = acct({ id: 403, name: 'Peso savings', account_type: 'savings', balance: 5000, bank: 'unionbank' })
const pagibig = acct({ id: 405, name: 'Pag-IBIG loan', account_type: 'loan', balance: -100000, bank: 'landbank' })
const maya = acct({ id: 406, name: 'Maya', account_type: 'e_wallet', balance: 300, bank: 'maya' })
const dollarReserve = acct({ id: 407, name: 'Dollar reserve', account_type: 'savings', balance: 2000, currency: 'USD', bank: 'bpi' })
const BANKED: Account[] = [bdoPlatinum, pesoSavings, pagibig, maya, dollarReserve]

/** The household's six accounts and five more with banks: eleven options, so the Recent group can show. */
const world: HouseholdData = { ...household, accounts: [...household.accounts, ...BANKED] }
const PAYROLL = 11
const GCASH = 13

// ─── Opening the surfaces ───────────────────────────────────────────────────────────────────────

/** Every GET /transactions/ the page asks for, newest last, as its account_ids. */
function recordFilters(page: Page): string[][] {
  const seen: string[][] = []
  page.on('request', (r) => {
    const url = new URL(r.url())
    if (r.method() === 'GET' && url.pathname === '/api/v1/transactions/') seen.push(url.searchParams.getAll('account_ids'))
  })
  return seen
}

/** Transactions with Filters open; returns the account_ids each list request carried. */
async function openFilter(page: Page, data: HouseholdData = world): Promise<{ api: ApiMock; seen: string[][] }> {
  const seen = recordFilters(page)
  const api = await mockHousehold(page, data)
  await page.goto('/transactions')
  await expect(page.getByRole('heading', { level: 1, name: 'Activity' })).toBeVisible({ timeout: READY_MS })
  await page.waitForLoadState('networkidle')
  await page.getByRole('button', { name: 'Filters', exact: true }).click()
  await expect(filterTrigger(page)).toBeVisible()
  return { api, seen }
}

const body = (page: Page): Locator => page.locator('body')
const filterTrigger = (page: Page): Locator => accountTrigger(body(page), 'filter_accounts')
const lastFilter = (seen: string[][]): string[] => seen[seen.length - 1] ?? []

async function openAllocations(page: Page, tab: 'savings' | 'budgets' | 'recurring', data: HouseholdData = world, more: ApiRoute[] = []): Promise<ApiMock> {
  const api = await mockHousehold(page, data)
  await addRoutes(page, [...householdViewRoutes(data), ...householdWishlistRoutes(), ...householdCreateRoutes(data), ...householdSaveRoutes(data), ...more])
  await page.goto(`/allocations?tab=${tab}`)
  await expect(page.getByRole('heading', { level: 1, name: 'Plans' })).toBeVisible({ timeout: READY_MS })
  await page.waitForLoadState('networkidle')
  return api
}

const savingsForm = (page: Page): Locator => page.locator('form').filter({ has: page.getByRole('button', { name: 'Create savings tracker' }) })
const budgetForm = (page: Page): Locator => page.locator('form').filter({ has: page.getByRole('button', { name: 'Create budget envelope' }) })
const field = (form: Locator, key: string): Locator => form.locator(`[data-field="${key}"]`)

/** The savings form, in Combined account total when `combined`. */
async function openSavingsForm(page: Page, combined: boolean, data: HouseholdData = world): Promise<{ api: ApiMock; form: Locator }> {
  const api = await openAllocations(page, 'savings', data)
  await page.getByRole('button', { name: 'Add savings goal', exact: true }).click()
  const form = savingsForm(page)
  await expect(form).toBeVisible()
  if (combined) await form.getByRole('button', { name: /^Combined account total/ }).click()
  return { api, form }
}

async function openBudgetForm(page: Page, data: HouseholdData = world): Promise<{ api: ApiMock; form: Locator }> {
  const api = await openAllocations(page, 'budgets', data)
  await page.getByRole('button', { name: 'Add budget', exact: true }).click()
  const form = budgetForm(page)
  await expect(form).toBeVisible()
  return { api, form }
}

const posts = (api: ApiMock): Record<string, unknown>[] => api.bodies('POST', '/allocations/') as Record<string, unknown>[]

/** The open filter's checkbox for the account named `name` (in its type group, not a Recent copy). */
const checkOf = (list: Locator, name: string): Locator =>
  list.locator('[data-account-group]:not([data-account-group="recent"])').getByRole('checkbox', { name: optionName(name) })
const groupCheck = (list: Locator, path: string): Locator => list.getByRole('checkbox', { name: `All ${path}`, exact: true })
const groupCount = (list: Locator, path: string): Locator =>
  list
    .locator('[data-account-group-heading]')
    .filter({ has: list.page().getByRole('checkbox', { name: `All ${path}`, exact: true }) })
    .locator('[data-account-group-count]')
const recentIds = async (list: Locator): Promise<number[]> =>
  (await list.locator('[data-account-group="recent"] [data-account-option]').evaluateAll((all) => all.map((o) => o.getAttribute('data-account-id') ?? ''))).map(Number)
const isPhone = (page: Page): boolean => (page.viewportSize()?.width ?? 0) < 640
/** The open popup (desktop) or sheet dialog (phone) of the filter whose trigger is `trigger`. */
const surfaceOf = async (trigger: Locator): Promise<Locator> => trigger.page().locator(`[id="${await trigger.getAttribute('aria-controls')}"]`)

// ─── AC1: rows, the saved ids, empty text and validation ────────────────────────────────────────

test.describe('AC1 each field shows the account rows with a checkbox and saves the same ids', () => {
  test('AC1 the transactions filter reads All accounts, lists each account as a checkbox row and sends the picked ids in order', async ({ page }) => {
    const { seen } = await openFilter(page)
    await expect(filterTrigger(page).locator('[data-account-multi-value]')).toHaveText('All accounts')
    const list = await openAccountList(body(page), 'filter_accounts')
    // STU-818's row: the logo slot, the name, the bank and type line, the currency, and a checkbox named by the D7 name.
    const row = list.locator('[data-account-group]:not([data-account-group="recent"]) [data-account-option][data-account-id="403"]')
    await expect(row.locator('[data-account-option-mark] svg, [data-account-option-mark] img').first()).toBeVisible()
    await expect(row.locator('[data-account-option-name]')).toHaveText('Peso savings')
    await expect(row.locator('[data-account-option-detail]')).toContainText('Savings')
    await expect(row.locator('[data-account-option-currency]')).toHaveText('PHP')
    await expect(row.getByRole('checkbox')).toHaveAccessibleName(/^Peso savings, [^,]+, [^,]+, PHP$/)
    expect(await list.locator('[data-account-group]:not([data-account-group="recent"]) [data-account-option]').count(), 'one row per account').toBe(world.accounts.length)
    await shot(page, 'filter-open')
    await closeAccountList(body(page), 'filter_accounts')
    await chooseAccount(body(page), 'filter_accounts', ['Peso savings', 'Maya'])
    await expect.poll(() => lastFilter(seen)).toEqual(['403', '406'])
    await expect(filterTrigger(page).locator('[data-account-multi-value]')).toHaveText('2 accounts')
  })

  test('AC1 Done with an unchanged selection and Only on the only account refetch nothing', async ({ page }) => {
    const { api } = await openFilter(page)
    await chooseAccount(body(page), 'filter_accounts', 'Maya')
    await page.waitForLoadState('networkidle')
    const before = api.count('GET', '/transactions/')
    const list = await openAccountList(body(page), 'filter_accounts')
    await list.getByRole('button', { name: /^Only Maya, / }).last().click()
    await closeAccountList(body(page), 'filter_accounts')
    await openAccountList(body(page), 'filter_accounts')
    await closeAccountList(body(page), 'filter_accounts')
    await page.waitForLoadState('networkidle')
    expect(api.count('GET', '/transactions/'), 'no list request for a selection that did not change').toBe(before)
  })

  test('AC1 the budget envelope reads All accounts when none is chosen and saves the picked ids in the order picked', async ({ page }) => {
    const { api, form } = await openBudgetForm(page)
    const trigger = accountTrigger(form, 'budget_account_ids')
    await expect(trigger.locator('[data-account-multi-value]')).toHaveText('All accounts')
    await field(form, 'name').fill('Wallets')
    await field(form, 'target_amount').fill('3000')
    await form.getByRole('button', { name: /Groceries/ }).first().click()
    await chooseAccount(form, 'budget_account_ids', ['Maya', 'Peso savings'])
    await expect(trigger.locator('[data-account-multi-value]')).toHaveText('2 accounts')
    await form.getByRole('button', { name: 'Create budget envelope' }).click()
    await expect.poll(() => posts(api).length).toBe(1)
    expect(posts(api)[0]).toHaveProperty('configuration.account_ids', [maya.id, pesoSavings.id])
  })

  test('AC1 the savings goal asks for an account, blocks the save, focuses and describes the field, and a valid pick clears the error', async ({ page }) => {
    const { api, form } = await openSavingsForm(page, true)
    const trigger = accountTrigger(form, 'savings_account_ids')
    await expect(trigger.locator('[data-account-multi-value]')).toHaveText('Choose at least one account')
    await expect(trigger.locator('[data-account-multi-value]')).toHaveClass(/text-muted/)
    await field(form, 'name').fill('Reserve')
    await form.getByRole('button', { name: 'Create savings tracker' }).click()
    const message = 'Choose at least one account to aggregate for this savings tracker.'
    await expect(page.getByTestId('field-error-savings_account_ids')).toHaveText(message)
    await expect(trigger).toBeFocused()
    await expect(trigger).toHaveAttribute('aria-invalid', 'true')
    await expect(trigger).toHaveAccessibleDescription(message)
    await shot(page, 'savings-error')
    expect(posts(api), 'nothing is sent').toHaveLength(0)
    await chooseAccount(form, 'savings_account_ids', 'Maya')
    await expect(page.getByTestId('field-error-savings_account_ids')).toHaveCount(0)
    await expect(trigger).not.toHaveAttribute('aria-invalid', 'true')
  })

  test('AC1 the savings goal takes its primary account and currency from the first account selected', async ({ page }) => {
    const { api, form } = await openSavingsForm(page, true)
    const currency = form.getByLabel('Currency', { exact: true })
    await expectValue(currency, 'PHP')
    await chooseAccount(form, 'savings_account_ids', ['Dollar reserve', 'Maya'])
    await expectValue(currency, 'USD')
    await field(form, 'name').fill('Mixed reserve')
    await form.getByRole('button', { name: 'Create savings tracker' }).click()
    await expect.poll(() => posts(api).length).toBe(1)
    expect(posts(api)[0]).toMatchObject({ account_id: dollarReserve.id, currency: 'USD', configuration: { account_ids: [dollarReserve.id, maya.id] } })
  })

  test('AC1 a currency the user chose wins over the first account selected', async ({ page }) => {
    const { form } = await openSavingsForm(page, true)
    const currency = form.getByLabel('Currency', { exact: true })
    await chooseIn(currency, 'EUR')
    await chooseAccount(form, 'savings_account_ids', 'Dollar reserve')
    await expectValue(currency, 'EUR')
  })
})

// ─── AC2: saved ids outside the options ─────────────────────────────────────────────────────────

/** The Dining out envelope saved with `accountIds`: by default Maya and account 9, which the household no longer has. */
async function openDiningBudgets(
  page: Page,
  accountIds: number[] = [maya.id, 9],
): Promise<{ api: ApiMock; dining: Allocation; editDining: () => Promise<Locator> }> {
  const dining = savedAllocation({
    id: 66,
    name: 'Dining out',
    allocation_type: 'budget',
    account_id: null,
    current_amount: 2500,
    target_amount: 5000,
    period_frequency: 'monthly',
    period_start: '2026-03-01',
    period_end: '2026-03-31',
    configuration: { category_ids: [23], account_ids: accountIds },
  })
  const data: HouseholdData = { ...world, allocations: world.allocations.map((a): Allocation => (a.id === dining.id ? dining : a)) }
  const api = await openAllocations(page, 'budgets', data)
  const editDining = async (): Promise<Locator> => {
    await (await openBudget(page, 'Dining out')).getByTestId('budget-edit').click()
    const form = page.locator('form').filter({ has: page.getByRole('button', { name: 'Update allocation' }) })
    await expect(form).toBeVisible()
    return form
  }
  return { api, dining, editDining }
}

test('AC2 budget envelope ids saved outside the options stay selected as removable rows and are saved unless removed', async ({ page }) => {
  const { api, dining, editDining } = await openDiningBudgets(page)
  const puts = (): Record<string, unknown>[] => api.bodies('PUT', `/allocations/${dining.id}`) as Record<string, unknown>[]

  let form = await editDining()
  await expect(accountTrigger(form, 'budget_account_ids').locator('[data-account-multi-value]')).toHaveText('2 accounts')
  let list = await openAccountList(form, 'budget_account_ids')
  const orphan = list.locator('[data-account-option="unlisted"]').getByRole('checkbox', { name: 'Inactive account 9' })
  await expect(orphan).toBeChecked()
  await expect(checkOf(list, 'Maya')).toBeChecked()
  await shot(page, 'budget-unlisted')
  await closeAccountList(form, 'budget_account_ids')
  await form.getByRole('button', { name: 'Update allocation' }).click()
  await expect.poll(() => puts().length).toBe(1)
  expect(puts()[0]).toHaveProperty('configuration.account_ids', [maya.id, 9])

  form = await editDining()
  list = await openAccountList(form, 'budget_account_ids')
  await list.locator('[data-account-option="unlisted"]').getByRole('checkbox', { name: 'Inactive account 9' }).click()
  await closeAccountList(form, 'budget_account_ids')
  await form.getByRole('button', { name: 'Update allocation' }).click()
  await expect.poll(() => puts().length).toBe(2)
  expect(puts()[1]).toHaveProperty('configuration.account_ids', [maya.id])
})

test('AC2 on a phone removing an unavailable account with Space keeps focus in the sheet and Tab still cycles in it', async ({ page }) => {
  test.skip(!isPhone(page), 'the phone sheet')
  const { editDining } = await openDiningBudgets(page)
  const form = await editDining()
  const trigger = accountTrigger(form, 'budget_account_ids')
  await openAccountList(form, 'budget_account_ids')
  const sheet = await surfaceOf(trigger)
  const orphan = sheet.locator('[data-account-option="unlisted"]').getByRole('checkbox', { name: 'Inactive account 9' })
  await orphan.focus()
  await page.keyboard.press('Space')
  await expect(sheet.locator('[data-account-option="unlisted"]')).toHaveCount(0)
  await expect(sheet.locator(':focus')).toHaveCount(1)
  const stops = await sheet.locator('input:not([disabled]), button:not([disabled])').count()
  for (let i = 0; i <= stops; i++) {
    await page.keyboard.press('Tab')
    await expect(sheet.locator(':focus')).toHaveCount(1)
  }
})

test('AC2 on a phone removing the only unavailable account with Space focuses the first account row, not a group checkbox', async ({ page }) => {
  test.skip(!isPhone(page), 'the phone sheet')
  // Only account 9 saved, no recents and no main account: the list has no Recent group, so a group heading comes next.
  const { editDining } = await openDiningBudgets(page, [9])
  const form = await editDining()
  const trigger = accountTrigger(form, 'budget_account_ids')
  const list = await openAccountList(form, 'budget_account_ids')
  const sheet = await surfaceOf(trigger)
  await expect(list.locator('[data-account-group="recent"]')).toHaveCount(0)
  const firstRow = list.locator('[data-account-option="option"]').first()
  const firstName = await firstRow.locator('[data-account-option-name]').textContent()
  await sheet.locator('[data-account-option="unlisted"]').getByRole('checkbox', { name: 'Inactive account 9' }).focus()
  await page.keyboard.press('Space')
  await expect(sheet.locator('[data-account-option="unlisted"]')).toHaveCount(0)
  await expect(checkOf(list, firstName ?? '')).toBeFocused()
  const stops = await sheet.locator('input:not([disabled]), button:not([disabled])').count()
  for (let i = 0; i <= stops; i++) {
    await page.keyboard.press('Tab')
    await expect(sheet.locator(':focus')).toHaveCount(1)
  }
})

test('AC2 a search that matches only an unavailable saved account shows its row and announces 1 match', async ({ page }) => {
  const { editDining } = await openDiningBudgets(page)
  const form = await editDining()
  const trigger = accountTrigger(form, 'budget_account_ids')
  const list = await openAccountList(form, 'budget_account_ids')
  const surface = await surfaceOf(trigger)
  await surface.locator('[data-account-select-search]').fill('Inactive account')
  await expect(list.locator('[data-account-option="unlisted"]').getByRole('checkbox', { name: 'Inactive account 9' })).toBeVisible()
  await expect(list.locator('[data-account-option="option"]')).toHaveCount(0)
  await expect(surface.locator('[data-account-select-status]')).toHaveText('1 match')
  await expect(surface.locator('[data-account-select-no-matches]')).toHaveCount(0)
})

// ─── AC3: group checkboxes, search scope and collapsing ─────────────────────────────────────────

test.describe('AC3 group checkboxes', () => {
  test('AC3 a group checkbox checks or clears its whole group and shows partly checked when some are', async ({ page }) => {
    const { seen } = await openFilter(page)
    await chooseAccount(body(page), 'filter_accounts', 'Peso savings')
    const list = await openAccountList(body(page), 'filter_accounts')
    const debit = groupCheck(list, 'Debit')
    await expect(groupCount(list, 'Debit')).toHaveText('1 of 4')
    expect(await debit.evaluate((el) => (el as HTMLInputElement).indeterminate), 'partly checked').toBe(true)
    await shot(page, 'group-partial')
    await debit.click()
    await expect(debit).toBeChecked()
    await expect(groupCount(list, 'Debit')).toHaveText('4 of 4')
    // The rest of the group joins after the selection, in the group's (name) order.
    await expect.poll(() => lastFilter(seen)).toEqual(['403', String(PAYROLL), '407', '12'])
    await debit.click()
    await expect(debit).not.toBeChecked()
    await expect(groupCount(list, 'Debit')).toHaveText('0 of 4')
    await expect.poll(() => lastFilter(seen)).toEqual([])
  })

  test('AC3 while a search is typed the group checkbox covers only the matching rows', async ({ page }) => {
    const { seen } = await openFilter(page)
    const list = await openAccountList(body(page), 'filter_accounts')
    await list.page().locator('[data-account-select-search]').fill('savings')
    await expect(groupCount(list, 'Debit')).toHaveText('0 of 2')
    await groupCheck(list, 'Debit').click()
    await expect.poll(() => lastFilter(seen)).toEqual(['12', '403'])
    await list.page().locator('[data-account-select-search]').fill('')
    await expect(groupCount(list, 'Debit')).toHaveText('2 of 4')
    expect(await groupCheck(list, 'Debit').evaluate((el) => (el as HTMLInputElement).indeterminate), 'partly checked').toBe(true)
  })

  test('AC3 collapsing a group hides its rows and keeps the selection', async ({ page }) => {
    const { seen } = await openFilter(page)
    await chooseAccount(body(page), 'filter_accounts', 'Maya')
    await expect.poll(() => lastFilter(seen)).toEqual(['406'])
    const list = await openAccountList(body(page), 'filter_accounts')
    const toggle = list.getByRole('button', { name: 'E-wallet group', exact: true })
    await expect(toggle).toHaveAttribute('aria-expanded', 'true')
    await toggle.click()
    await expect(toggle).toHaveAttribute('aria-expanded', 'false')
    await expect(checkOf(list, 'Maya')).toBeHidden()
    await expect(groupCount(list, 'E-wallet')).toHaveText('1 of 2')
    await shot(page, 'group-collapsed')
    await toggle.click()
    await expect(checkOf(list, 'Maya')).toBeChecked()
    await closeAccountList(body(page), 'filter_accounts')
    expect(lastFilter(seen), 'collapsing changed nothing').toEqual(['406'])
  })
})

test.describe('AC3 group headings stay in view', () => {
  /** Fourteen more debit accounts of Mara's and fourteen of Jun's shared with her: both groups outgrow the list. */
  const spare = (i: number, shared: boolean): Account =>
    acct({
      id: (shared ? 700 : 600) + i,
      name: `${shared ? 'Joint' : 'Spare'} account ${String(i).padStart(2, '0')}`,
      account_type: 'checking',
      balance: 100,
      ...(shared ? { my_role: 'editor' as const, is_shared: null, owner_id: 2, owner_name: 'Jun R.', permissions: editorPerms } : {}),
    })
  const tall: HouseholdData = {
    ...world,
    accounts: [...world.accounts, ...Array.from({ length: 14 }, (_, i) => spare(i + 1, false)), ...Array.from({ length: 14 }, (_, i) => spare(i + 1, true))],
  }

  /** The list scrolled so that `row` sits on its bottom edge (`end`) or its top edge (`start`). */
  const scrollRowTo = (row: Locator, edge: 'start' | 'end'): Promise<void> =>
    row.evaluate((el, at) => {
      const box = el.closest('[data-account-select-list]')
      if (!(box instanceof HTMLElement)) return
      const r = el.getBoundingClientRect()
      const b = box.getBoundingClientRect()
      box.scrollTop += at === 'start' ? r.top - b.top : r.bottom - b.bottom
    }, edge)

  /** `el`'s box, and whether it lies inside the list's visible box with nothing drawn over its centre. */
  const seenIn = (el: Locator): Promise<{ inside: boolean; onTop: boolean; top: number; bottom: number }> =>
    el.evaluate((node) => {
      const box = node.closest('[data-account-select-list]')
      const r = node.getBoundingClientRect()
      const b = box?.getBoundingClientRect()
      const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)
      return {
        inside: b !== undefined && r.top >= b.top - 0.5 && r.bottom <= b.bottom + 0.5,
        onTop: hit !== null && (hit === node || node.contains(hit) || node.closest('label')?.contains(hit) === true),
        top: r.top,
        bottom: r.bottom,
      }
    })
  const rowsOf = (list: Locator, key: string): Locator => list.locator(`[data-account-group="${key}"] > div > [data-account-option]`)
  const headingOf = (list: Locator, key: string): Locator => list.locator(`[data-account-group-heading="${key}"]`)

  test('AC3 a group heading stays over its last rows, a nested Shared heading under its parent, and a focused row is not hidden under them', async ({ page }) => {
    await openFilter(page, tall)
    const list = await openAccountList(body(page), 'filter_accounts')
    const debitRows = rowsOf(list, 'debit')
    const sharedRows = rowsOf(list, 'shared:debit')
    expect(await debitRows.count()).toBeGreaterThan(14)
    expect(await sharedRows.count()).toBeGreaterThan(14)
    // The groups are taller than the list, so their last rows scroll their headings' natural places out of view.
    expect(await list.evaluate((el) => el.clientHeight)).toBeLessThan((await debitRows.count()) * 44)

    await scrollRowTo(debitRows.last(), 'end')
    const debitCheck = await seenIn(groupCheck(list, 'Debit'))
    expect(debitCheck, 'the Debit group checkbox is in view and uncovered over its last row').toMatchObject({ inside: true, onTop: true })
    expect((await seenIn(debitRows.last())).inside, 'the last Debit row is in view').toBe(true)

    await scrollRowTo(sharedRows.last(), 'end')
    const shared = await seenIn(groupCheck(list, 'Shared'))
    const sharedDebit = await seenIn(groupCheck(list, 'Shared Debit'))
    expect(shared, 'the Shared group checkbox is in view and uncovered').toMatchObject({ inside: true, onTop: true })
    expect(sharedDebit, 'the Shared Debit group checkbox is in view and uncovered').toMatchObject({ inside: true, onTop: true })
    const parentHeading = await seenIn(headingOf(list, 'shared'))
    const childHeading = await seenIn(headingOf(list, 'shared:debit'))
    expect(childHeading.top, 'the nested heading sits under its parent').toBeGreaterThanOrEqual(parentHeading.bottom - 0.5)
    await shot(page, 'group-heading-sticky')

    // A row scrolled up under the headings comes out from under them when it takes focus.
    for (const [rows, key] of [
      [debitRows, 'debit'],
      [sharedRows, 'shared:debit'],
    ] as const) {
      const row = rows.nth(6)
      await scrollRowTo(row, 'start')
      await row.getByRole('checkbox').focus()
      await expect(row.getByRole('checkbox')).toBeFocused()
      const heading = await seenIn(headingOf(list, key))
      await expect.poll(async () => (await seenIn(row)).top, `a focused ${key} row is below its heading`).toBeGreaterThanOrEqual(heading.bottom - 0.5)
    }
  })

  test('AC3 the Shared heading controls stay tappable while a Shared subgroup heading scrolls out under it', async ({ page }) => {
    const credit = (i: number): Account =>
      acct({
        id: 800 + i,
        name: `Joint card ${i}`,
        account_type: 'credit',
        balance: -100,
        credit_limit: 5000,
        my_role: 'editor' as const,
        is_shared: null,
        owner_id: 2,
        owner_name: 'Jun R.',
        permissions: editorPerms,
      })
    await openFilter(page, { ...tall, accounts: [...tall.accounts, ...Array.from({ length: 14 }, (_, i) => credit(i + 1))] })
    const list = await openAccountList(body(page), 'filter_accounts')
    const subgroup = list.locator('[data-account-group="shared:debit"]')
    expect(await list.locator('[data-account-group^="shared:"]').count(), 'Shared has more than one subgroup').toBeGreaterThan(1)
    expect(await list.evaluate((el) => el.clientHeight), 'the first Shared subgroup is taller than the list').toBeLessThan(await subgroup.evaluate((el) => el.getBoundingClientRect().height))
    // Scroll so the first subgroup's bottom sits 50px under the list's top: its outgoing heading is pushed across the Shared heading.
    await subgroup.evaluate((el) => {
      const box = el.closest('[data-account-select-list]')
      if (!(box instanceof HTMLElement)) return
      box.scrollTop += el.getBoundingClientRect().bottom - (box.getBoundingClientRect().top + 50)
    })
    const parent = headingOf(list, 'shared')
    const child = await headingOf(list, 'shared:debit').boundingBox()
    const top = (await parent.boundingBox())?.y ?? 0
    expect(child?.y ?? 0, 'the outgoing subgroup heading is crossing the Shared heading').toBeLessThan(top + 44)
    const hits = await parent.evaluate((legend) => {
      const check = legend.querySelector('input[type="checkbox"]')
      const toggle = legend.querySelector('[data-account-group-toggle]')
      const at = (el: Element | null): boolean => {
        if (el === null) return false
        const r = el.getBoundingClientRect()
        const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)
        return hit !== null && (hit === el || el.contains(hit) || el.closest('label')?.contains(hit) === true)
      }
      return { check: at(check), toggle: at(toggle) }
    })
    expect(hits.check, 'the All Shared checkbox takes the tap').toBe(true)
    expect(hits.toggle, 'the Shared collapse button takes the tap').toBe(true)
  })
})

// ─── AC4: Only and Clear ────────────────────────────────────────────────────────────────────────

test('AC4 Only keeps that account alone and Clear empties the selection, each named for what it does', async ({ page }) => {
  const { seen } = await openFilter(page)
  await chooseAccount(body(page), 'filter_accounts', ['Maya', 'GCash'])
  await expect.poll(() => lastFilter(seen)).toEqual(['406', String(GCASH)])
  const list = await openAccountList(body(page), 'filter_accounts')
  const checkName = await checkOf(list, 'Peso savings').evaluate((el) => el.closest('label')?.querySelector('.sr-only')?.textContent ?? '')
  const only = list.getByRole('button', { name: `Only ${checkName}`, exact: true })
  await expect(only).toHaveCount(1)
  await only.click()
  await expect.poll(() => lastFilter(seen)).toEqual(['403'])
  const surface = await surfaceOf(filterTrigger(page))
  const clear = surface.getByRole('button', { name: 'Clear', exact: true })
  await clear.click()
  await expect.poll(() => lastFilter(seen)).toEqual([])
  await expect(clear).toBeDisabled()
  await closeAccountList(body(page), 'filter_accounts')
  await expect(filterTrigger(page).locator('[data-account-multi-value]')).toHaveText('All accounts')
})

test('AC4 Clear pressed with Enter or Space moves focus to Done and focus stays in the open filter', async ({ page }) => {
  await openFilter(page)
  const trigger = filterTrigger(page)
  for (const key of ['Enter', 'Space'] as const) {
    await chooseAccount(body(page), 'filter_accounts', ['Maya', 'GCash'])
    await trigger.click()
    const surface = await surfaceOf(trigger)
    const clear = surface.getByRole('button', { name: 'Clear', exact: true })
    await clear.focus()
    await page.keyboard.press(key)
    await expect(clear).toBeDisabled()
    await expect(trigger).toHaveAttribute('aria-expanded', 'true')
    await expect(surface.getByRole('button', { name: 'Done', exact: true }), `Done has focus after ${key}`).toBeFocused()
    if (isPhone(page)) {
      // The sheet still sees Tab: it cycles inside the sheet both ways.
      const stops = await surface.locator('input:not([disabled]), button:not([disabled])').count()
      for (const step of ['Tab', 'Shift+Tab'] as const) {
        for (let i = 0; i <= stops; i++) {
          await page.keyboard.press(step)
          await expect(surface.locator(':focus'), `${step} ${i} stays in the sheet`).toHaveCount(1)
        }
      }
    } else {
      await page.keyboard.press('Shift+Tab')
      await expect(surface.locator(':focus'), 'Shift+Tab stays in the popup').toHaveCount(1)
    }
    await closeAccountList(body(page), 'filter_accounts')
  }
})

// ─── AC5: the closed trigger ────────────────────────────────────────────────────────────────────

test('AC5 the closed trigger shows up to three logos of the selected accounts in the order picked and their count', async ({ page }) => {
  await openFilter(page)
  const trigger = filterTrigger(page)
  await expect(trigger.locator('[data-account-multi-logos]')).toHaveCount(0)
  await expect(trigger.locator('[data-account-multi-value]')).toHaveText('All accounts')
  // BPI Payroll has no bank, so no logo: the three logos are the next three picked with one.
  await chooseAccount(body(page), 'filter_accounts', ['BPI Payroll', 'Maya', 'Peso savings', 'Pag-IBIG loan', 'Dollar reserve'])
  const logos = await trigger.locator('[data-account-multi-logos] [data-account-id]').evaluateAll((all) => all.map((el) => el.getAttribute('data-account-id')))
  expect(logos).toEqual(['406', '403', '405'])
  await expect(trigger.locator('[data-account-multi-value]')).toHaveText('5 accounts')
  await expect(trigger).toHaveAccessibleName('Accounts 5 accounts')
  await shot(page, 'trigger-logos')
})

// ─── AC6: the D6 sequences, axe and touch targets ───────────────────────────────────────────────

test.describe('AC6 pick-several sequences', () => {
  test('AC6 desktop the popup is not modal, a checkbox toggles with Space, Escape closes it, and Tab past Done moves on', async ({ page }) => {
    test.skip(isPhone(page), 'the desktop popup')
    const { seen } = await openFilter(page)
    const trigger = filterTrigger(page)
    await trigger.click()
    const popup = await surfaceOf(trigger)
    await expect(popup).toHaveAttribute('role', 'dialog')
    await expect(popup).not.toHaveAttribute('aria-modal', 'true')
    await expect(page.locator('[data-account-select-search]')).toBeFocused()
    // The Filters window keeps the page behind it switched off; the popup leaves the window itself on (STU-996).
    await expect(page.getByTestId('transactions-filters').locator('xpath=ancestor-or-self::*[@inert]')).toHaveCount(0)
    await checkOf(await openAccountList(body(page), 'filter_accounts'), 'Maya').focus()
    await page.keyboard.press('Space')
    await expect.poll(() => lastFilter(seen)).toEqual(['406'])
    await page.keyboard.press('Escape')
    await expect(trigger).toHaveAttribute('aria-expanded', 'false')
    await expect(trigger).toBeFocused()
    await expect(page.getByTestId('transactions-filters')).toBeVisible()
    await trigger.click()
    await (await surfaceOf(trigger)).getByRole('button', { name: 'Done', exact: true }).focus()
    await page.keyboard.press('Tab')
    await expect(trigger).toHaveAttribute('aria-expanded', 'false')
    await expect(page.getByRole('group', { name: 'Transaction types' }).locator('button:not([disabled])').first()).toBeFocused()
  })

  test('AC6 on a phone the list is a modal bottom sheet with Clear and Done, and the page behind is inert until Done', async ({ page }) => {
    test.skip(!isPhone(page), 'the phone layout')
    const { seen } = await openFilter(page)
    const trigger = filterTrigger(page)
    await trigger.click()
    const sheet = page.getByRole('dialog', { name: 'Accounts' })
    await expect(sheet).toHaveAttribute('aria-modal', 'true')
    const box = await sheet.boundingBox()
    expect(box && Math.round(box.y + box.height), 'the sheet sits on the bottom edge').toBe(844)
    await expect(page.locator('#root')).toHaveAttribute('inert', '')
    await expect(sheet.getByRole('button', { name: 'Clear', exact: true })).toBeDisabled()
    await sheet.locator('[data-account-group]:not([data-account-group="recent"])').getByRole('checkbox', { name: optionName('Maya') }).click()
    await expect.poll(() => lastFilter(seen)).toEqual(['406'])
    await shot(page, 'sheet')
    await sheet.getByRole('button', { name: 'Done', exact: true }).click()
    await expect(sheet).toHaveCount(0)
    await expect(trigger).toBeFocused()
    // Back in the Filters window, which keeps the page behind it switched off (STU-996).
    await expect(page.getByTestId('transactions-filters').locator('xpath=ancestor-or-self::*[@inert]')).toHaveCount(0)
    await expect(trigger.locator('[data-account-multi-value]')).toHaveText('1 account')
  })

  test('AC6 inside the allocation form the list opens in the form overlay host and one Escape closes only the list', async ({ page }) => {
    const { form } = await openSavingsForm(page, true)
    const trigger = accountTrigger(form, 'savings_account_ids')
    await trigger.click()
    const surface = await surfaceOf(trigger)
    await expect(page.locator('[data-overlay-host]').locator('[data-account-select-popup], [data-account-select-sheet]')).toHaveCount(1)
    await expect(surface).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(trigger).toHaveAttribute('aria-expanded', 'false')
    await expect(form).toBeVisible()
  })

  test('AC6 axe reports no violations with the filter open', async ({ page }) => {
    await openFilter(page)
    await chooseAccount(body(page), 'filter_accounts', 'Maya')
    await openAccountList(body(page), 'filter_accounts')
    const { violations } = await new AxeBuilder({ page })
      .include('[data-account-select-popup]')
      .include('[data-account-select-sheet]')
      .include('[data-account-select-trigger]')
      .analyze()
    expect(violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`)).toEqual([])
  })

  test('AC6 on a touch device every control of the filter is at least 44 px each way', async ({ page }) => {
    test.skip(!isPhone(page), 'the touch layout')
    await openFilter(page)
    await chooseAccount(body(page), 'filter_accounts', 'Maya')
    const trigger = filterTrigger(page)
    const small: string[] = []
    const measure = async (l: Locator, what: string): Promise<void> => {
      await l.scrollIntoViewIfNeeded()
      // A box measured on the way has sides that are fractions, and 44 px can read 43.99994: the move is finished first.
      await endMoves(l.page())
      const b = await l.boundingBox()
      if (!b || b.width < 44 || b.height < 44) small.push(`${what} ${JSON.stringify(b)}`)
    }
    await measure(trigger, 'the trigger')
    await trigger.click()
    const sheet = page.getByRole('dialog', { name: 'Accounts' })
    await measure(sheet.locator('[data-account-select-search]'), 'the search box')
    // A checkbox is measured by its label, the area a tap toggles it.
    for (const box of await sheet.getByRole('checkbox').all()) await measure(box.locator('xpath=ancestor::label[1]'), `checkbox ${await box.getAttribute('aria-label') ?? ''}`)
    for (const button of await sheet.getByRole('button').all()) await measure(button, `button ${await button.textContent()}`)
    expect(small, 'controls under 44 px').toEqual([])
  })
})

// ─── AC7: Recent and the pin ────────────────────────────────────────────────────────────────────

test.describe('AC7 the Recent group in the three filters', () => {
  /** The household with Maya pinned as the main account and two recent picks stored for this user. */
  const pinned: HouseholdData = { ...world, user: { ...world.user, main_account_id: maya.id } }
  const seedRecents = async (page: Page): Promise<void> => {
    await page.addInitScript((key: string) => window.localStorage.setItem(key, JSON.stringify([403, 405])), `tt:recent:${pinned.user.id}:account`)
  }

  test('AC7 the transactions filter lists the selection when it opened, then recents, then the pin, and writes no recents', async ({ page }) => {
    await seedRecents(page)
    await openFilter(page, pinned)
    let list = await openAccountList(body(page), 'filter_accounts')
    expect(await recentIds(list)).toEqual([pesoSavings.id, pagibig.id, maya.id])
    await expect(list.locator('[data-account-group-heading="recent"]')).toHaveText('Recent')
    await closeAccountList(body(page), 'filter_accounts')
    await chooseAccount(body(page), 'filter_accounts', 'BPI Payroll')
    list = await openAccountList(body(page), 'filter_accounts')
    expect(await recentIds(list)).toEqual([PAYROLL, pesoSavings.id, pagibig.id, maya.id])
    await page.locator('[data-account-select-search]').fill('a')
    await expect(list.locator('[data-account-group="recent"]')).toHaveCount(0)
    const stored = await page.evaluate((key) => window.localStorage.getItem(key), `tt:recent:${pinned.user.id}:account`)
    expect(JSON.parse(stored ?? '[]'), 'the filter writes no recents').toEqual([403, 405])
  })

  test('AC7 the savings goal lists the selection, then recents, then the pin', async ({ page }) => {
    await seedRecents(page)
    const { form } = await openSavingsForm(page, true, pinned)
    let list = await openAccountList(form, 'savings_account_ids')
    expect(await recentIds(list)).toEqual([pesoSavings.id, pagibig.id, maya.id])
    await closeAccountList(form, 'savings_account_ids')
    await chooseAccount(form, 'savings_account_ids', 'Dollar reserve')
    list = await openAccountList(form, 'savings_account_ids')
    expect(await recentIds(list)).toEqual([dollarReserve.id, pesoSavings.id, pagibig.id, maya.id])
  })

  test('AC7 the budget envelope lists the selection, then recents, then the pin', async ({ page }) => {
    await seedRecents(page)
    const { form } = await openBudgetForm(page, pinned)
    let list = await openAccountList(form, 'budget_account_ids')
    expect(await recentIds(list)).toEqual([pesoSavings.id, pagibig.id, maya.id])
    await closeAccountList(form, 'budget_account_ids')
    await chooseAccount(form, 'budget_account_ids', 'Dollar reserve')
    list = await openAccountList(form, 'budget_account_ids')
    expect(await recentIds(list)).toEqual([dollarReserve.id, pesoSavings.id, pagibig.id, maya.id])
  })
})

// ─── AC8: the allocation Account and the Recurring section filters ──────────────────────────────

test('AC8 the allocation Account keeps its required guard and message, focuses the field and clears the error on a valid pick', async ({ page }) => {
  const { api, form } = await openSavingsForm(page, false)
  const trigger = accountTrigger(form, 'account_id')
  await field(form, 'name').fill('Rainy day')
  await form.getByRole('button', { name: 'Create savings tracker' }).click()
  await expect(page.getByTestId('field-error-account_id')).toHaveText('Please choose a primary account.')
  await expect(trigger).toBeFocused()
  await expect(trigger).toHaveAttribute('aria-invalid', 'true')
  await expect(trigger).toHaveAccessibleDescription('Please choose a primary account.')
  expect(posts(api), 'nothing is sent').toHaveLength(0)
  await chooseAccount(form, 'account_id', 'Maya')
  await expect(page.getByTestId('field-error-account_id')).toHaveCount(0)
  await form.getByRole('button', { name: 'Create savings tracker' }).click()
  await expect.poll(() => posts(api).length).toBe(1)
  expect(posts(api)[0]).toHaveProperty('account_id', maya.id)
})

test('AC8 on a touch device the allocation Account search box is at least 44 px tall', async ({ page }) => {
  test.skip(!isPhone(page), 'the touch layout')
  const { form } = await openSavingsForm(page, false)
  const trigger = accountTrigger(form, 'account_id')
  await trigger.click()
  const search = (await surfaceOf(trigger)).locator('[data-account-select-search]')
  await expect(search).toBeVisible()
  await endMoves(page)
  const box = await search.boundingBox()
  expect(box?.height ?? 0, 'the search box height').toBeGreaterThanOrEqual(44)
})

const PERMS: RecordPermissions ={ can_edit: true, can_delete: true, can_post: true, can_revert: true, can_tag: true }
const transferEntry = (over: Partial<FullBudgetEntry>): FullBudgetEntry => ({
  view: 'full',
  id: 3901,
  entry_type: 'expense',
  name: 'Wallet top-up',
  amount: 500,
  currency: 'PHP',
  cadence: 'monthly',
  next_occurrence: '2026-03-20',
  lead_time_days: 0,
  end_mode: 'indefinite',
  account_id: maya.id,
  is_active: true,
  kind: null,
  settlement: 'manual',
  tags: [],
  created_at: '2025-06-01T00:00:00',
  permissions: PERMS,
  created_by: 'Mara S.',
  ...over,
})

test('AC8 the recurring list’s filter enriches a loaded account and keeps an unresolved reference as a name-only row, held across a search', async ({ page }) => {
  const entries: BudgetEntry[] = [transferEntry({ transfer_to_account_id: 999 }), transferEntry({ id: 3902, name: 'Card pay-down', account_id: PAYROLL, transfer_to_account_id: 15 })]
  await openAllocations(page, 'recurring', { ...world, entries }, [errorRoute('GET', '/accounts/999', 404, 'Account not found')])
  const main = page.locator('main')
  const list = await openAccountList(main, 'recurring-account')
  // Maya is loaded: its row has the logo slot, the bank and type line, and sits in the E-wallet group.
  const known = list.locator('[data-account-group] [data-account-id="406"]')
  await expect(known.locator('[data-account-option-detail]')).toContainText('E-wallet')
  await expect(known.locator('[data-account-option-mark] svg, [data-account-option-mark] img').first()).toBeVisible()
  await expect(list.locator('[data-account-group]').filter({ has: page.locator('[data-account-id="406"]') }).locator('[data-account-group-heading]').first()).toHaveText('E-wallet')
  // Account 999 is not loaded: a name-only row, in its own group after the type groups.
  const unresolved = list.locator('[data-account-group="unresolved"] [data-account-id="999"]')
  await expect(unresolved.locator('[data-account-option-name]')).toHaveText('Account 999')
  await expect(unresolved.locator('[data-account-option-detail]')).toHaveCount(0)
  await shot(page, 'section-filter')
  await chooseAccount(main, 'recurring-account', 'Account 999')
  await expect(entryRows(page).getByTestId('due-name')).toHaveText(['Wallet top-up'])
  // A page search that hides the entry keeps the filter's choice.
  await page.getByTestId('recurring-search').fill('Card pay-down')
  await expect(accountTrigger(main, 'recurring-account')).toHaveAccessibleName(/Account 999$/)
  const again = await openAccountList(main, 'recurring-account')
  await expect(again.locator('[data-account-id="999"][aria-selected="true"]')).toHaveCount(1)
})

// ─── AC9: no chip account picker left ───────────────────────────────────────────────────────────

test('AC9 no AccountPicker remains in the app source', async () => {
  const hits: string[] = []
  const walk = (dir: string): void => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) walk(full)
      // App code only: the unit test that asserts the export is gone names it.
      else if (/\.(tsx?|css)$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name) && /\bAccountPicker\b/.test(fs.readFileSync(full, 'utf8'))) hits.push(path.relative(FRONTEND, full))
    }
  }
  walk(path.join(FRONTEND, 'src'))
  expect(hits).toEqual([])
})

test('AC9 the category pickers still pick by chip in the budget envelope and the transactions filter', async ({ page }) => {
  const { form } = await openBudgetForm(page)
  const groceries = form.locator('[data-field="category_ids"]').getByRole('button', { name: /^Groceries/ }).first()
  await groceries.click()
  await expect(groceries).toHaveAttribute('aria-pressed', 'true')
  const names: string[][] = []
  page.on('request', (r) => {
    const url = new URL(r.url())
    if (r.method() === 'GET' && url.pathname === '/api/v1/transactions/') names.push(url.searchParams.getAll('category_names'))
  })
  await page.goto('/transactions')
  await expect(page.getByRole('heading', { level: 1, name: 'Activity' })).toBeVisible({ timeout: READY_MS })
  await page.getByRole('button', { name: 'Filters', exact: true }).click()
  await page.locator('[data-field="filter_categories"]').getByRole('button', { name: 'Groceries', exact: true }).first().click()
  await expect.poll(() => names[names.length - 1] ?? []).toEqual(['Groceries'])
})
