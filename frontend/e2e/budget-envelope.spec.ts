import { expect, test } from '@playwright/test'
import type { Locator, Page, Route } from '@playwright/test'
import type {
  Account,
  Allocation,
  BudgetEntry,
  BudgetPeriod,
  BudgetTransaction,
  BudgetTransactionPage,
  FullBudgetTransaction,
  CardCredit,
  Category,
  PaginatedResponse,
  User,
} from '@tally-trace/shared'
import { accountTrigger, chooseAccount, clearAccounts, closeAccountList, openAccountList, optionName } from './support/accountSelect'
import { householdWishlistRoutes } from './support/fixtures/household'
import { landingStubs } from './support/landing'
import { apiRoute, mockApi, queryRoute, sequenceRoute } from './support/mockApi'
import type { ApiMock, ApiRoute } from './support/mockApi'
import { shot } from './support/shot'
import { signedIn } from './support/signedIn'

// STU-798 in the browser: the budget envelope form (account picker, carry-over switch, no "Amount already spent"),
// the card and snapshot figures, the refetch on opening a dialog, and the envelope detail (period history and the
// transactions each window counts). The API is faked, so no stack is needed.

test.use({ locale: 'en-US' })

const user: User = {
  id: 1,
  email: 'e2e@example.com',
  first_name: 'Ada',
  last_name: 'Tester',
  default_currency: 'PHP',
  is_active: true,
  is_verified: true,
  onboarding_completed: true,
  created_at: '2026-01-01T00:00:00',
}

const account = (id: number, name: string): Account => ({
  id,
  name,
  account_type: 'checking',
  balance: 25000,
  currency: 'PHP',
  tags: [],
  my_role: 'owner',
  owner_name: null,
  permissions: {
    can_edit_settings: true,
    can_manage_shares: true,
    can_add_transactions: true,
    can_delete: true,
    can_view_details: true,
  },
})
const everyday = account(1, 'Everyday')
const joint = account(2, 'Joint savings')

const category = (id: number, name: string): Category => ({
  id,
  name,
  is_expense: true,
  kind: 'expense',
  is_active: true,
  created_at: '2026-01-01T00:00:00',
})
const groceries = category(5, 'Groceries')
const dining = category(7, 'Dining')
const savingsCategory = category(6, 'Savings')

const PERIOD_START = '2031-03-01T00:00:00'
const PERIOD_END = '2031-04-01T00:00:00'

/** A budget as the list and detail return it: carry off, a limit of 8,000, 2,500 spent, every rate known. */
const envelope = (over: Partial<Allocation> = {}): Allocation => ({
  id: 31,
  account_id: null,
  name: 'Groceries',
  allocation_type: 'budget',
  target_amount: 8000,
  current_amount: 2500,
  current_amount_complete: true,
  current_amount_missing: [],
  current_amount_source: null,
  period_frequency: 'monthly',
  period_start: PERIOD_START,
  period_end: PERIOD_END,
  currency: 'PHP',
  is_active: true,
  created_at: '2026-01-01T00:00:00',
  configuration: { category_ids: [groceries.id], account_ids: [] },
  carry_over_from: null,
  carry_in: 0,
  available: 8000,
  complete: true,
  missing: [],
  provisional: false,
  inherited_missing: [],
  ...over,
})

const savingsGoal: Allocation = {
  id: 21,
  account_id: everyday.id,
  name: 'Trip fund',
  allocation_type: 'savings',
  target_amount: 50000,
  current_amount: 1000,
  current_amount_complete: true,
  current_amount_missing: [],
  current_amount_source: 'Balance of Everyday',
  currency: 'PHP',
  is_active: true,
  created_at: '2026-01-01T00:00:00',
  configuration: { goal_mode: 'target_balance' },
}

const page_ = <T>(items: T[]): PaginatedResponse<T> => ({ items, total: items.length, has_more: false })

interface OpenOptions {
  /** The budgets the list returns, then any other routes. */
  list: Allocation[]
  routes?: ApiRoute[]
  tab?: 'Budgets' | 'Savings'
}

async function openAllocations(page: Page, { list, routes = [], tab = 'Budgets' }: OpenOptions): Promise<ApiMock> {
  await mockApi(page, [], {
    allow: [
      ...landingStubs().filter((r) => r.path !== '/allocations/'),
      apiRoute<Category[]>('GET', '/categories/', [groceries, dining, savingsCategory]),
      apiRoute<PaginatedResponse<BudgetEntry>>('GET', '/budget-entries/', page_<BudgetEntry>([])),
      apiRoute<{ items: CardCredit[] }>('GET', '/cards/credit', { items: [] }),
      apiRoute<PaginatedResponse<Account>>('GET', '/accounts/', page_([everyday, joint])),
    ],
  })
  const api = await signedIn(page, user)
  await mockApi(page, [apiRoute<PaginatedResponse<Allocation>>('GET', '/allocations/', page_(list)), ...routes])
  await page.goto('/allocations')
  await page.getByRole('button', { name: tab, exact: true }).click()
  return api
}

const card = (page: Page, name: string): Locator =>
  page.locator('article[role="button"]').filter({ has: page.getByText(name, { exact: true }) })

const addForm = async (page: Page): Promise<Locator> => {
  await page.getByRole('button', { name: 'Add budget' }).click()
  await expect(page.getByRole('heading', { name: /^Create budget envelope/ })).toBeVisible()
  return page.locator('form').filter({ has: page.getByRole('button', { name: /^Create / }) })
}

const editForm = async (page: Page, name = 'Groceries'): Promise<Locator> => {
  await card(page, name).click()
  await page.getByRole('button', { name: 'Edit allocation' }).click()
  const form = page.locator('form').filter({ has: page.getByRole('button', { name: 'Update allocation' }) })
  await expect(form).toBeVisible()
  return form
}

const field = (form: Locator, key: string): Locator => form.locator(`[data-field="${key}"]`)
const labelsOf = (form: Locator): Promise<string[]> =>
  form.locator('label').evaluateAll((els) => els.filter((e) => e.getBoundingClientRect().width > 0).map((e) => (e as HTMLElement).innerText.trim()))
const carrySwitch = (form: Locator): Locator => form.getByRole('switch', { name: 'Carry over to next period' })
const ACCOUNTS = 'budget_account_ids'
/** What the closed account filter says: "All accounts" or the count chosen. */
const accountsShown = (form: Locator): Locator => accountTrigger(form, ACCOUNTS).locator('[data-account-multi-value]')
/** Opens the account filter and returns the checkbox of the account named `name`. */
const accountCheck = async (form: Locator, name: string): Promise<Locator> =>
  (await openAccountList(form, ACCOUNTS)).getByRole('checkbox', { name: optionName(name) })
const pickCategory = (form: Locator): Promise<void> => form.getByRole('button', { name: /Groceries/ }).first().click()
const snapshot = (page: Page): Locator => page.locator('.modal-backdrop').filter({ has: page.getByText('Budget snapshot') })
const detail = (page: Page): Locator => page.getByTestId('budget-detail')

/** A route that answers from state each time it is called, so a write changes what the next read returns. */
const live = <T>(method: ApiRoute['method'], path: string, respond: () => T, status = 200): ApiRoute => ({ method, path, status, body: {}, respond })

const bodiesOf = (api: ApiMock, method: 'POST' | 'PUT', path: string): Record<string, unknown>[] =>
  api.bodies(method, path) as Record<string, unknown>[]

// ─── Form ────────────────────────────────────────────────────────────────────

test.describe('budget form (STU-798)', () => {
  test('Budget create and edit omit legacy inputs', async ({ page }) => {
    const env = envelope()
    const api = await openAllocations(page, {
      list: [env],
      routes: [
        apiRoute<Allocation>('GET', `/allocations/${env.id}`, env),
        apiRoute<Allocation>('POST', '/allocations/', env, 201),
        apiRoute<Allocation>('PUT', `/allocations/${env.id}`, env),
      ],
    })
    const form = await addForm(page)
    expect(await labelsOf(form)).toEqual([
      'Name', 'Description', 'Tracked categories', 'Accounts', 'Budget cadence', 'Period start', 'Period end (optional)', 'Spending limit (optional)',
    ])
    await expect(form.getByText('Amount already spent')).toHaveCount(0)
    await expect(field(form, 'current_amount')).toHaveCount(0)
    await expect(field(form, 'account_id')).toHaveCount(0)
    await expect(form.getByText('Select account')).toHaveCount(0)
    await field(form, 'name').fill('Dining')
    await field(form, 'target_amount').fill('3000')
    await pickCategory(form)
    await form.getByRole('button', { name: 'Create budget envelope' }).click()
    await expect.poll(() => bodiesOf(api, 'POST', '/allocations/').length).toBe(1)
    const created = bodiesOf(api, 'POST', '/allocations/')[0]
    expect(created).not.toHaveProperty('current_amount')
    expect(created).not.toHaveProperty('account_id')
    expect(created).toHaveProperty('configuration.category_ids', [groceries.id])
    await shot(page, 'budget-form-create')

    const edit = await editForm(page)
    await expect(edit.getByText('Amount already spent')).toHaveCount(0)
    await expect(field(edit, 'account_id')).toHaveCount(0)
    await edit.getByRole('button', { name: 'Update allocation' }).click()
    await expect(edit).toBeHidden()
    const puts = bodiesOf(api, 'PUT', `/allocations/${env.id}`)
    expect(puts).toHaveLength(1)
    expect(puts[0]).not.toHaveProperty('current_amount')
    expect(puts[0]).not.toHaveProperty('account_id')
  })

  test('Budget account selections load, save and clear', async ({ page }) => {
    const env = envelope({ configuration: { category_ids: [groceries.id], account_ids: [joint.id] } })
    const api = await openAllocations(page, {
      list: [env],
      routes: [
        apiRoute<Allocation>('GET', `/allocations/${env.id}`, env),
        apiRoute<Allocation>('POST', '/allocations/', env, 201),
        apiRoute<Allocation>('PUT', `/allocations/${env.id}`, env),
      ],
    })
    // A new envelope counts every account.
    const form = await addForm(page)
    await expect(accountsShown(form)).toHaveText('All accounts')
    await openAccountList(form, ACCOUNTS)
    await expect(page.locator('[data-account-select-clear]')).toBeDisabled()
    await closeAccountList(form, ACCOUNTS)
    await field(form, 'name').fill('Dining')
    await field(form, 'target_amount').fill('3000')
    await pickCategory(form)
    await chooseAccount(form, ACCOUNTS, ['Everyday', 'Joint savings'])
    await expect(accountsShown(form)).toHaveText('2 accounts')
    await form.getByRole('button', { name: 'Create budget envelope' }).click()
    await expect.poll(() => bodiesOf(api, 'POST', '/allocations/').length).toBe(1)
    expect(bodiesOf(api, 'POST', '/allocations/')[0]).toHaveProperty('configuration.account_ids', [everyday.id, joint.id])

    // Edit starts from the saved accounts, and Clear empties them back to all accounts.
    const edit = await editForm(page)
    await expect(accountsShown(edit)).toHaveText('1 account')
    await expect(await accountCheck(edit, 'Joint savings')).toBeChecked()
    await expect(await accountCheck(edit, 'Everyday')).not.toBeChecked()
    await closeAccountList(edit, ACCOUNTS)
    await edit.getByRole('button', { name: 'Update allocation' }).click()
    await expect(edit).toBeHidden()
    expect(bodiesOf(api, 'PUT', `/allocations/${env.id}`)[0]).toHaveProperty('configuration.account_ids', [joint.id])

    const again = await editForm(page)
    await clearAccounts(again, ACCOUNTS)
    await expect(accountsShown(again)).toHaveText('All accounts')
    await again.getByRole('button', { name: 'Update allocation' }).click()
    await expect(again).toBeHidden()
    const puts = bodiesOf(api, 'PUT', `/allocations/${env.id}`)
    expect(puts).toHaveLength(2)
    expect(puts[1]).toHaveProperty('configuration.account_ids', [])
  })

  test('Carry starts this period, turns off and requires a limit', async ({ page }) => {
    // The saved carry began last period, so a period has rolled since. The fake keeps what each save leaves and
    // answers the next read from it, setting carry_over_from the way the server does: turned on, the current period's
    // start; turned off, null; saved while on, unchanged. The form sends only carry_over.
    const carried = envelope({ carry_over_from: '2031-02-01T00:00:00', carry_in: 500, available: 8500 })
    const rows = new Map<number, Allocation>([[carried.id, carried]])
    const holder: { api: ApiMock | null } = { api: null }
    const lastBody = (method: 'POST' | 'PUT', path: string): Record<string, unknown> =>
      (holder.api ? bodiesOf(holder.api, method, path) : []).at(-1) ?? {}
    const naive = (value: unknown): string | undefined => (typeof value === 'string' ? value.replace(/Z$/, '') : undefined)
    const create = (): Allocation => {
      const body = lastBody('POST', '/allocations/')
      const periodStart = naive(body.period_start) ?? PERIOD_START
      const limit = typeof body.target_amount === 'number' ? body.target_amount : null
      const row = envelope({
        id: 32,
        name: String(body.name),
        target_amount: limit,
        current_amount: 0,
        period_start: periodStart,
        period_end: naive(body.period_end) ?? PERIOD_END,
        // Tracked as Dining, not the Groceries the form picked, so the Groceries card stays the only one named so.
        configuration: { category_ids: [dining.id], account_ids: [] },
        carry_over_from: body.carry_over === true && limit !== null ? periodStart : null,
        available: limit,
      })
      rows.set(row.id, row)
      return row
    }
    const update = (): Allocation => {
      const body = lastBody('PUT', `/allocations/${carried.id}`)
      const row = rows.get(carried.id) ?? carried
      const limit = 'target_amount' in body ? (typeof body.target_amount === 'number' ? body.target_amount : null) : row.target_amount ?? null
      const on = body.carry_over === undefined ? row.carry_over_from != null : body.carry_over === true && limit !== null
      const from = !on ? null : row.carry_over_from ?? row.period_start ?? null
      const carryIn = from === null ? 0 : row.carry_in ?? 0
      const next: Allocation = { ...row, target_amount: limit, carry_over_from: from, carry_in: carryIn, available: limit === null ? null : limit + carryIn }
      rows.set(row.id, next)
      return next
    }
    const api = await openAllocations(page, {
      list: [carried],
      routes: [
        live<PaginatedResponse<Allocation>>('GET', '/allocations/', () => page_([...rows.values()])),
        live<Allocation>('GET', `/allocations/${carried.id}`, () => rows.get(carried.id) ?? carried),
        live<Allocation | null>('GET', '/allocations/32', () => rows.get(32) ?? null),
        live<Allocation>('POST', '/allocations/', create, 201),
        live<Allocation>('PUT', `/allocations/${carried.id}`, update),
      ],
    })
    holder.api = api
    await expect(card(page, carried.name).getByTestId('card-carry-chip')).toHaveText('Carry over on')

    const form = await addForm(page)
    const sw = carrySwitch(form)
    const help = 'Leftover adds to next period; overspending is taken from it. Starts this period.'
    await expect(form.getByTestId('carry-help')).toHaveText(help)
    // New envelopes start off, and with no limit the switch is off and disabled.
    await expect(sw).toHaveAttribute('aria-checked', 'false')
    await expect(sw).toBeDisabled()
    await field(form, 'name').fill('Dining')
    await pickCategory(form)
    await field(form, 'target_amount').fill('3000')
    await expect(sw).toBeEnabled()
    await expect(sw).toHaveAttribute('aria-checked', 'false')
    await sw.click()
    await expect(sw).toHaveAttribute('aria-checked', 'true')
    // Clearing the limit turns it off and disables it again; typing a limit back restores the choice the user made.
    await field(form, 'target_amount').fill('')
    await expect(sw).toHaveAttribute('aria-checked', 'false')
    await expect(sw).toBeDisabled()
    await field(form, 'target_amount').fill('3000')
    await expect(sw).toHaveAttribute('aria-checked', 'true')
    await shot(page, 'budget-form-carry')
    await form.getByRole('button', { name: 'Create budget envelope' }).click()
    await expect.poll(() => bodiesOf(api, 'POST', '/allocations/').length).toBe(1)
    // Turned on: the request asks for carry and leaves its start to the server, which starts it this period.
    expect(bodiesOf(api, 'POST', '/allocations/')[0]).toHaveProperty('carry_over', true)
    expect(bodiesOf(api, 'POST', '/allocations/')[0]).not.toHaveProperty('carry_over_from')
    await expect(form).toBeHidden()
    await expect(card(page, 'Dining').getByTestId('card-carry-chip')).toHaveText('Carry over on')
    const diningEdit = await editForm(page, 'Dining')
    await expect(carrySwitch(diningEdit)).toHaveAttribute('aria-checked', 'true')
    await diningEdit.getByRole('button', { name: 'Cancel' }).click()
    await expect(diningEdit).toBeHidden()

    // Edit shows the saved carry; saved while still on, it sends carry_over alone and the server keeps the saved
    // start though a new period has begun. The limit changes too, so the card shows the refetch has landed before
    // its carry line is read.
    const edit = await editForm(page)
    await expect(carrySwitch(edit)).toHaveAttribute('aria-checked', 'true')
    await field(edit, 'target_amount').fill('9000')
    await edit.getByRole('button', { name: 'Update allocation' }).click()
    await expect(edit).toBeHidden()
    await expect.poll(() => bodiesOf(api, 'PUT', `/allocations/${carried.id}`).length).toBe(1)
    expect(bodiesOf(api, 'PUT', `/allocations/${carried.id}`)[0]).toHaveProperty('carry_over', true)
    expect(bodiesOf(api, 'PUT', `/allocations/${carried.id}`)[0]).toHaveProperty('target_amount', 9000)
    expect(bodiesOf(api, 'PUT', `/allocations/${carried.id}`)[0]).not.toHaveProperty('carry_over_from')
    await expect(card(page, carried.name).getByTestId('card-limit')).toHaveText('₱9,000.00')
    await expect(card(page, carried.name).getByTestId('card-carry-chip')).toHaveText('Carry over on')

    // Turned off: carry_over false, and after the refetch the card drops the line and the form reads off.
    const off = await editForm(page)
    await expect(field(off, 'target_amount')).toHaveValue('9000')
    await expect(carrySwitch(off)).toHaveAttribute('aria-checked', 'true')
    await carrySwitch(off).click()
    await expect(carrySwitch(off)).toHaveAttribute('aria-checked', 'false')
    await off.getByRole('button', { name: 'Update allocation' }).click()
    await expect(off).toBeHidden()
    await expect.poll(() => bodiesOf(api, 'PUT', `/allocations/${carried.id}`).length).toBe(2)
    expect(bodiesOf(api, 'PUT', `/allocations/${carried.id}`)[1]).toHaveProperty('carry_over', false)
    expect(bodiesOf(api, 'PUT', `/allocations/${carried.id}`)[1]).not.toHaveProperty('carry_over_from')
    await expect(card(page, carried.name).getByTestId('card-carry-chip')).toHaveCount(0)

    // Turned back on through an edit: carry_over true, and the server starts it this period.
    const on = await editForm(page)
    await expect(field(on, 'target_amount')).toHaveValue('9000')
    await expect(carrySwitch(on)).toHaveAttribute('aria-checked', 'false')
    await carrySwitch(on).click()
    await expect(carrySwitch(on)).toHaveAttribute('aria-checked', 'true')
    await on.getByRole('button', { name: 'Update allocation' }).click()
    await expect(on).toBeHidden()
    await expect.poll(() => bodiesOf(api, 'PUT', `/allocations/${carried.id}`).length).toBe(3)
    expect(bodiesOf(api, 'PUT', `/allocations/${carried.id}`)[2]).toHaveProperty('carry_over', true)
    expect(bodiesOf(api, 'PUT', `/allocations/${carried.id}`)[2]).not.toHaveProperty('carry_over_from')
    await expect(card(page, carried.name).getByTestId('card-carry-chip')).toHaveText('Carry over on')

    // Clearing the limit while carry is on clears carry on save, and the limit goes as null.
    const cleared = await editForm(page)
    await expect(field(cleared, 'target_amount')).toHaveValue('9000')
    await expect(carrySwitch(cleared)).toHaveAttribute('aria-checked', 'true')
    await field(cleared, 'target_amount').fill('')
    await expect(carrySwitch(cleared)).toHaveAttribute('aria-checked', 'false')
    await expect(carrySwitch(cleared)).toBeDisabled()
    await cleared.getByRole('button', { name: 'Update allocation' }).click()
    await expect(cleared).toBeHidden()
    await expect.poll(() => bodiesOf(api, 'PUT', `/allocations/${carried.id}`).length).toBe(4)
    expect(bodiesOf(api, 'PUT', `/allocations/${carried.id}`)[3]).toHaveProperty('carry_over', false)
    expect(bodiesOf(api, 'PUT', `/allocations/${carried.id}`)[3]).toHaveProperty('target_amount', null)
    expect(bodiesOf(api, 'PUT', `/allocations/${carried.id}`)[3]).not.toHaveProperty('carry_over_from')
    await expect(card(page, carried.name).getByTestId('card-carry-chip')).toHaveCount(0)
  })

  test('An unlimited envelope reads as no limit and cannot turn carry on', async ({ page }) => {
    // The API answers an envelope with no limit as target_amount null (and no monthly_target).
    const unlimited = envelope({ target_amount: null, monthly_target: null, available: null, carry_in: 0 })
    const api = await openAllocations(page, {
      list: [unlimited],
      routes: [
        apiRoute<Allocation>('GET', `/allocations/${unlimited.id}`, unlimited),
        apiRoute<Allocation>('PUT', `/allocations/${unlimited.id}`, unlimited),
      ],
    })
    const edit = await editForm(page)
    await expect(field(edit, 'target_amount')).toHaveValue('')
    await expect(carrySwitch(edit)).toHaveAttribute('aria-checked', 'false')
    await expect(carrySwitch(edit)).toBeDisabled()
    await edit.getByRole('button', { name: 'Update allocation' }).click()
    await expect(edit).toBeHidden()
    const put = bodiesOf(api, 'PUT', `/allocations/${unlimited.id}`)[0]
    expect(put).toHaveProperty('carry_over', false)
    expect(put).not.toHaveProperty('carry_over_from')
    expect(put).toHaveProperty('target_amount', null)
    expect(put).toHaveProperty('monthly_target', null)
    // Typing a limit enables the switch; the save then sends the limit and the choice.
    const again = await editForm(page)
    await field(again, 'target_amount').fill('1200')
    await expect(carrySwitch(again)).toBeEnabled()
    await carrySwitch(again).click()
    await again.getByRole('button', { name: 'Update allocation' }).click()
    await expect(again).toBeHidden()
    const second = bodiesOf(api, 'PUT', `/allocations/${unlimited.id}`)[1]
    expect(second).toHaveProperty('target_amount', 1200)
    expect(second).toHaveProperty('carry_over', true)
    expect(second).not.toHaveProperty('monthly_target')
  })

  test('A limit of zero is kept, not read as no limit', async ({ page }) => {
    const env = envelope()
    const api = await openAllocations(page, {
      list: [env],
      routes: [
        apiRoute<Allocation>('GET', `/allocations/${env.id}`, env),
        apiRoute<Allocation>('POST', '/allocations/', env, 201),
        apiRoute<Allocation>('PUT', `/allocations/${env.id}`, env),
      ],
    })
    const edit = await editForm(page)
    await field(edit, 'target_amount').fill('0')
    await expect(field(edit, 'target_amount')).toHaveValue('0')
    await expect(carrySwitch(edit)).toBeEnabled()
    await carrySwitch(edit).click()
    await expect(carrySwitch(edit)).toHaveAttribute('aria-checked', 'true')
    await edit.getByRole('button', { name: 'Update allocation' }).click()
    await expect(edit).toBeHidden()
    const put = bodiesOf(api, 'PUT', `/allocations/${env.id}`)[0]
    expect(put).toHaveProperty('target_amount', 0)
    expect(put).toHaveProperty('carry_over', true)
    expect(put).not.toHaveProperty('monthly_target')

    const form = await addForm(page)
    await field(form, 'name').fill('Nothing to spend')
    await pickCategory(form)
    await field(form, 'target_amount').fill('0')
    await expect(field(form, 'target_amount')).toHaveValue('0')
    await expect(carrySwitch(form)).toBeEnabled()
    await form.getByRole('button', { name: 'Create budget envelope' }).click()
    await expect.poll(() => bodiesOf(api, 'POST', '/allocations/').length).toBe(1)
    expect(bodiesOf(api, 'POST', '/allocations/')[0]).toHaveProperty('target_amount', 0)
  })

  test('A legacy monthly target is the limit and can be cleared', async ({ page }) => {
    // Older envelopes hold their limit as monthly_target; the API and the card read target_amount, else monthly_target.
    const legacy = envelope({ target_amount: null, monthly_target: 6000, available: 6000, current_amount: 1500 })
    const api = await openAllocations(page, {
      list: [legacy],
      routes: [
        apiRoute<Allocation>('GET', `/allocations/${legacy.id}`, legacy),
        apiRoute<Allocation>('PUT', `/allocations/${legacy.id}`, legacy),
      ],
    })
    await expect(card(page, legacy.name).getByTestId('card-limit')).toHaveText('₱6,000.00')
    const edit = await editForm(page)
    await expect(field(edit, 'target_amount')).toHaveValue('6000')
    await expect(carrySwitch(edit)).toBeEnabled()
    await field(edit, 'target_amount').fill('7500')
    await edit.getByRole('button', { name: 'Update allocation' }).click()
    await expect(edit).toBeHidden()
    const first = bodiesOf(api, 'PUT', `/allocations/${legacy.id}`)[0]
    expect(first).toHaveProperty('target_amount', 7500)
    expect(first).not.toHaveProperty('monthly_target')

    // Clearing the field removes the limit: both limit fields go as null, or the old monthly target would stay in force.
    const cleared = await editForm(page)
    await field(cleared, 'target_amount').fill('')
    await expect(carrySwitch(cleared)).toBeDisabled()
    await cleared.getByRole('button', { name: 'Update allocation' }).click()
    await expect(cleared).toBeHidden()
    const second = bodiesOf(api, 'PUT', `/allocations/${legacy.id}`)[1]
    expect(second).toHaveProperty('target_amount', null)
    expect(second).toHaveProperty('monthly_target', null)
    expect(second).toHaveProperty('carry_over', false)
  })

  test('Archived accounts stay on the envelope as removable chips', async ({ page }) => {
    // Account 9 was archived after it was chosen: the picker lists active accounts only, but the envelope still filters on it.
    const env = envelope({ configuration: { category_ids: [groceries.id], account_ids: [joint.id, 9] } })
    const api = await openAllocations(page, {
      list: [env],
      routes: [
        apiRoute<Allocation>('GET', `/allocations/${env.id}`, env),
        apiRoute<Allocation>('PUT', `/allocations/${env.id}`, env),
      ],
    })
    const edit = await editForm(page)
    const orphans = edit.getByTestId('budget-inactive-accounts')
    await expect(orphans.getByRole('button')).toHaveCount(1)
    await expect(orphans.getByRole('button', { name: 'Inactive account 9' })).toHaveAttribute('aria-pressed', 'true')
    await expect(await accountCheck(edit, 'Joint savings')).toBeChecked()
    await closeAccountList(edit, ACCOUNTS)
    // Saved as it is, it keeps the archived id.
    await edit.getByRole('button', { name: 'Update allocation' }).click()
    await expect(edit).toBeHidden()
    expect(bodiesOf(api, 'PUT', `/allocations/${env.id}`)[0]).toHaveProperty('configuration.account_ids', [joint.id, 9])
    // Removing the chip drops the id.
    const again = await editForm(page)
    await again.getByTestId('budget-inactive-accounts').getByRole('button', { name: 'Inactive account 9' }).click()
    await expect(again.getByTestId('budget-inactive-accounts')).toHaveCount(0)
    await again.getByRole('button', { name: 'Update allocation' }).click()
    await expect(again).toBeHidden()
    expect(bodiesOf(api, 'PUT', `/allocations/${env.id}`)[1]).toHaveProperty('configuration.account_ids', [joint.id])
  })

  test('Form explains which settings history uses', async ({ page }) => {
    await openAllocations(page, { list: [envelope()] })
    const form = await addForm(page)
    await expect(form.getByTestId('budget-history-note')).toHaveText("Period history uses this envelope's current categories and accounts.")
    await expect(form.getByTestId('budget-history-note')).toHaveCount(1)
  })
})

// ─── Card and snapshot dialog ────────────────────────────────────────────────

/** Opens an envelope's snapshot dialog; the detail read answers with `fresh` (the list's own copy by default). */
async function openSnapshot(page: Page, env: Allocation, fresh: Allocation = env): Promise<{ api: ApiMock; dialog: Locator }> {
  const api = await openAllocations(page, { list: [env], routes: [apiRoute<Allocation>('GET', `/allocations/${env.id}`, fresh)] })
  await card(page, env.name).click()
  const dialog = snapshot(page)
  await expect(dialog).toBeVisible()
  return { api, dialog }
}

const texts = async (scope: Locator, prefix: 'card' | 'snapshot', names: string[]): Promise<Record<string, string | null>> => {
  const out: Record<string, string | null> = {}
  for (const name of names) {
    const el = scope.getByTestId(`${prefix}-${name}`)
    out[name] = (await el.count()) === 0 ? null : ((await el.textContent()) ?? '').trim()
  }
  return out
}

test.describe('budget card and snapshot (STU-798)', () => {
  test('Card and snapshot agree on spent, available and carry', async ({ page }) => {
    const env = envelope({ carry_over_from: '2031-02-01T00:00:00', carry_in: 500, available: 8500, current_amount: 2500 })
    const { dialog } = await openSnapshot(page, env)
    const onCard = card(page, env.name)
    await expect(onCard.getByTestId('card-carry')).toHaveText('₱500.00')
    const names = ['limit', 'carry', 'available', 'spent', 'remaining', 'usage']
    const cardFigures = await texts(onCard, 'card', names)
    const dialogFigures = await texts(dialog, 'snapshot', names)
    expect(cardFigures).toEqual({
      limit: '₱8,000.00',
      carry: '₱500.00',
      available: '₱8,500.00',
      spent: '₱2,500.00',
      remaining: '₱6,000.00',
      usage: '29.4% of available used',
    })
    expect(dialogFigures).toEqual(cardFigures)
    await shot(page, 'budget-snapshot-carry')
  })

  test('Overspent envelopes show the overage without a usage ratio', async ({ page }) => {
    const over = envelope({ current_amount: 9000, available: 8000 })
    const { dialog } = await openSnapshot(page, over)
    for (const [scope, prefix] of [[card(page, over.name), 'card'], [dialog, 'snapshot']] as const) {
      await expect(scope.getByTestId(`${prefix}-over`)).toHaveText('Over by ₱1,000.00')
      await expect(scope.getByTestId(`${prefix}-over`)).toHaveClass(/text-danger/)
      await expect(scope.getByTestId('budget-usage-track')).toHaveCount(0)
      await expect(scope.getByTestId(`${prefix}-usage`)).toHaveCount(0)
      await expect(scope.getByTestId(`${prefix}-remaining`)).toHaveCount(0)
      await expect(scope.getByText(/% of (limit|available) used/)).toHaveCount(0)
    }
    await shot(page, 'budget-over')
  })

  test('Overspending against a carried-in debt is over available, not over the limit', async ({ page }) => {
    // 6,500 spent is under the 8,000 limit but over the 6,000 available once 2,000 of debt carries in.
    const env = envelope({ carry_over_from: '2031-02-01T00:00:00', carry_in: -2000, available: 6000, current_amount: 6500 })
    const { dialog } = await openSnapshot(page, env)
    await expect(card(page, env.name).getByTestId('card-carry')).toHaveText('−₱2,000.00')
    await expect(card(page, env.name).getByTestId('card-over')).toHaveText('Over by ₱500.00')
    await expect(dialog.getByTestId('snapshot-over')).toHaveText('Over by ₱500.00')
  })

  test('Zero spent and zero available show zero left', async ({ page }) => {
    const zero = envelope({ target_amount: 1000, carry_over_from: '2031-02-01T00:00:00', carry_in: -1000, available: 0, current_amount: 0 })
    const { dialog } = await openSnapshot(page, zero)
    for (const [scope, prefix] of [[card(page, zero.name), 'card'], [dialog, 'snapshot']] as const) {
      await expect(scope.getByTestId(`${prefix}-zero`)).toHaveText('0 left')
      await expect(scope.getByTestId('budget-usage-track')).toHaveCount(0)
      await expect(scope.getByTestId(`${prefix}-over`)).toHaveCount(0)
      await expect(scope.getByTestId(`${prefix}-remaining`)).toHaveCount(0)
    }
  })

  test('Current and inherited missing rates mark estimates', async ({ page }) => {
    const own = envelope({ id: 41, name: 'Own gap', complete: false, missing: ['USD'] })
    const inherited = envelope({ id: 42, name: 'Upstream gap', provisional: true, inherited_missing: ['EUR'] })
    const both = envelope({ id: 43, name: 'Both gaps', complete: false, missing: ['USD'], provisional: true, inherited_missing: ['EUR', 'USD'] })
    const exact = envelope({ id: 44, name: 'Exact' })
    const api = await openAllocations(page, {
      list: [own, inherited, both, exact],
      routes: [own, inherited, both, exact].map((e) => apiRoute<Allocation>('GET', `/allocations/${e.id}`, e)),
    })
    void api
    const expected: Array<[Allocation, string | null]> = [
      [own, 'Estimate — missing rates for USD'],
      [inherited, 'Estimate — missing rates for EUR'],
      [both, 'Estimate — missing rates for USD, EUR'],
      [exact, null],
    ]
    for (const [env, text] of expected) {
      const onCard = card(page, env.name)
      if (text) await expect(onCard.getByTestId('card-estimate')).toHaveText(text)
      else await expect(onCard.getByTestId('card-estimate')).toHaveCount(0)
      await onCard.click()
      const dialog = snapshot(page)
      await expect(dialog).toBeVisible()
      if (text) await expect(dialog.getByTestId('snapshot-estimate')).toHaveText(text)
      else await expect(dialog.getByTestId('snapshot-estimate')).toHaveCount(0)
      await page.getByRole('button', { name: 'Close allocation actions modal' }).click()
      await expect(dialog).toBeHidden()
    }
    await shot(page, 'budget-estimates')
  })

  test('Unlimited envelopes show spent without limit figures', async ({ page }) => {
    const unlimited = envelope({
      target_amount: undefined,
      monthly_target: undefined,
      available: null,
      current_amount: 1200,
      complete: false,
      missing: ['USD'],
    })
    const { dialog } = await openSnapshot(page, unlimited)
    for (const [scope, prefix] of [[card(page, unlimited.name), 'card'], [dialog, 'snapshot']] as const) {
      await expect(scope.getByTestId(`${prefix}-spent`)).toHaveText('₱1,200.00')
      await expect(scope.getByTestId(`${prefix}-estimate`)).toHaveText('Estimate — missing rates for USD')
      for (const hidden of ['limit', 'remaining', 'carry', 'available', 'over', 'zero', 'usage']) {
        await expect(scope.getByTestId(`${prefix}-${hidden}`)).toHaveCount(0)
      }
      await expect(scope.getByTestId('budget-usage-track')).toHaveCount(0)
      await expect(scope.getByText('Spending limit')).toHaveCount(0)
    }
    await shot(page, 'budget-unlimited')
  })

  test('Opening either dialog refreshes the card and dialog after a period roll', async ({ page }) => {
    // The list loaded before midnight; by the time the dialog opens the window has rolled and 5,500 carries in.
    const stale = envelope({ carry_over_from: '2031-02-01T00:00:00', carry_in: 0, available: 8000, current_amount: 2500 })
    const rolled = envelope({
      carry_over_from: '2031-02-01T00:00:00',
      period_start: '2031-04-01T00:00:00',
      period_end: '2031-05-01T00:00:00',
      carry_in: 5500,
      available: 13500,
      current_amount: 300,
    })
    // The history's own read answers differently again: the envelope was renamed and moved to dollars meanwhile.
    const renamed: Allocation = { ...rolled, name: 'Groceries and household', currency: 'USD', current_amount: 410 }
    const periods: BudgetPeriod[] = [
      period('2031-04-01', '2031-05-01', { limit: 8000, carry_in: 5500, available: 13500, spent: 300, remaining: 13200, is_current: true }),
      period('2031-03-01', '2031-04-01', { limit: 8000, carry_in: 0, available: 8000, spent: 2500, remaining: 5500 }),
    ]
    const api = await openAllocations(page, {
      list: [stale],
      routes: [
        sequenceRoute<Allocation>('GET', `/allocations/${stale.id}`, [{ body: rolled }, { body: renamed }]),
        apiRoute<BudgetPeriod[]>('GET', `/allocations/${stale.id}/periods`, periods),
        queryRoute<BudgetTransactionPage>('GET', `/allocations/${stale.id}/transactions`, () => countedPage([], 0, 300)),
      ],
    })
    await expect(card(page, stale.name).getByTestId('card-spent')).toHaveText('₱2,500.00')
    expect(api.count('GET', `/allocations/${stale.id}`)).toBe(0)

    // Opening the snapshot dialog refetches; the fresh copy replaces the card's and the dialog's.
    await card(page, stale.name).click()
    const dialog = snapshot(page)
    await expect(dialog.getByTestId('snapshot-spent')).toHaveText('₱300.00')
    await expect(dialog.getByTestId('snapshot-carry')).toHaveText('₱5,500.00')
    await expect(dialog.getByTestId('snapshot-available')).toHaveText('₱13,500.00')
    expect(api.count('GET', `/allocations/${stale.id}`)).toBe(1)
    await expect(card(page, stale.name).getByTestId('card-spent')).toHaveText('₱300.00')
    await expect(card(page, stale.name).getByTestId('card-carry')).toHaveText('₱5,500.00')

    // Opening the history refetches too, and reads no history until that read is back.
    let release: () => void = () => undefined
    const held = new Promise<void>((resolve) => {
      release = resolve
    })
    await page.route(`**/api/v1/allocations/${stale.id}`, async (route: Route) => {
      await held
      await route.fallback()
    })
    await dialog.getByTestId('open-budget-history').click()
    await expect(page.getByTestId('budget-detail')).toBeVisible()
    await page.waitForTimeout(300)
    expect(api.requests().filter((r) => r === `GET /allocations/${stale.id}/periods`)).toHaveLength(0)
    expect(api.requests().filter((r) => r === `GET /allocations/${stale.id}/transactions`)).toHaveLength(0)
    await expect(page.getByTestId('budget-periods')).toHaveCount(0)
    release()
    await expect(page.getByTestId('budget-periods')).toBeVisible()
    await expect(detail(page).locator('[data-row-kind="budget-period"]')).toHaveCount(2)
    expect(api.count('GET', `/allocations/${stale.id}`)).toBe(2)
    // The detail is drawn from the envelope its own read returned: new title, new currency; the card behind it too.
    await expect(detail(page).getByRole('heading', { name: 'Groceries and household' })).toBeVisible()
    await expect(rowsOf(detail(page), 'budget-period').nth(0).getByTestId('period-spent')).toHaveText('Spent $300.00')
    await expect(rowsOf(detail(page), 'budget-period').nth(0).getByTestId('period-available')).toHaveText('Available $13,500.00')
    await expect(card(page, 'Groceries and household').getByTestId('card-spent')).toHaveText('$410.00')
    expect(api.count('GET', `/allocations/${stale.id}/periods`)).toBe(1)
  })
})

// ─── Envelope detail ─────────────────────────────────────────────────────────

/** A window of an envelope; the end is exclusive. */
const period = (start: string, end: string, over: Partial<BudgetPeriod> = {}): BudgetPeriod => ({
  start: `${start}T00:00:00+00:00`,
  end: `${end}T00:00:00+00:00`,
  limit: 8000,
  carry_in: 0,
  available: 8000,
  spent: 0,
  remaining: 8000,
  complete: true,
  missing: [],
  provisional: false,
  inherited_missing: [],
  estimated: false,
  before_created: false,
  is_current: false,
  ...over,
})

const countedTx = (id: number, description: string, amount: number, day: string, over: Partial<FullBudgetTransaction> = {}): FullBudgetTransaction => ({
  view: 'full',
  id,
  account_id: everyday.id,
  amount,
  currency: 'PHP',
  description,
  transaction_type: 'debit',
  transaction_date: `${day}T00:00:00`,
  is_posted: true,
  is_reconciled: false,
  is_recurring: false,
  transfer_fee: 0,
  tags: [],
  category_id: groceries.id,
  created_at: `${day}T09:00:00`,
  permissions: { can_edit: true, can_delete: true, can_post: true, can_revert: true, can_tag: true },
  created_by: 'Ada T.',
  missing_rate: false,
  ...over,
})

/** One page of a window's counted transactions; `total` is the window's row count, which an empty page (an offset past the last row) keeps. */
const countedPage = (items: BudgetTransaction[], total: number, converted = total, hasMore = false): BudgetTransactionPage => ({
  items,
  total,
  has_more: hasMore,
  currency_subtotals: { PHP: converted },
  converted_total: converted,
})

/** Twelve windows, newest first, from 2031-03 back to 2030-04, with one of each status the history marks. */
const twelveWindows = (): BudgetPeriod[] => {
  const months = ['2031-03', '2031-02', '2031-01', '2030-12', '2030-11', '2030-10', '2030-09', '2030-08', '2030-07', '2030-06', '2030-05', '2030-04']
  const next = (ym: string): string => {
    const [y, m] = ym.split('-').map(Number)
    return m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, '0')}`
  }
  return months.map((ym, i) => {
    const base = period(`${ym}-01`, `${next(ym)}-01`, { spent: 1000 + i * 100, remaining: 7000 - i * 100 })
    if (i === 0) return { ...base, is_current: true, carry_in: 250, available: 8250, remaining: 8250 - 1000 }
    if (i === 1) return { ...base, spent: 9500, remaining: -1500 }
    if (i === 2) return { ...base, complete: false, missing: ['USD'] }
    if (i === 3) return { ...base, provisional: true, inherited_missing: ['EUR'] }
    if (i === 9) return { ...base, estimated: true }
    if (i >= 10) return { ...base, estimated: true, before_created: true }
    return base
  })
}

const rowsOf = (scope: Locator, kind: string): Locator => scope.locator(`[data-row-kind="${kind}"]`)
const periodSpent = (scope: Locator): Locator => rowsOf(scope.getByTestId('budget-periods'), 'budget-period').nth(0).getByTestId('period-spent')

test.describe('budget envelope detail (STU-798)', () => {
  test('Period history shows the newest windows and their status', async ({ page }) => {
    const env = envelope({ carry_over_from: '2030-12-01T00:00:00', carry_in: 250, available: 8250, current_amount: 1000 })
    const windows = twelveWindows()
    await openAllocations(page, {
      list: [env],
      routes: [
        apiRoute<Allocation>('GET', `/allocations/${env.id}`, env),
        apiRoute<BudgetPeriod[]>('GET', `/allocations/${env.id}/periods`, windows),
        queryRoute<BudgetTransactionPage>('GET', `/allocations/${env.id}/transactions`, () => countedPage([], 0, 1000)),
      ],
    })
    await card(page, env.name).click()
    await snapshot(page).getByTestId('open-budget-history').click()
    const periods = detail(page).getByTestId('budget-periods')
    await expect(periods.getByTestId('list-sheet'), 'a list inside a dialog is flat (docs/design-system.md, Elevation)').toHaveCSS('box-shadow', 'none')
    const rows = rowsOf(periods, 'budget-period')
    await expect(rows).toHaveCount(12)
    // Newest first, as the API returned them.
    const starts = await rows.evaluateAll((els) => els.map((e) => e.getAttribute('data-start')))
    expect(starts).toEqual(windows.map((w) => w.start))
    expect([...starts].sort().reverse()).toEqual(starts)
    // Each row carries spent, available and remaining.
    await expect(rows.nth(0).getByTestId('period-spent')).toHaveText('Spent ₱1,000.00')
    await expect(rows.nth(0).getByTestId('period-available')).toHaveText('Available ₱8,250.00')
    await expect(rows.nth(0).getByTestId('period-remaining')).toHaveText('Remaining ₱7,250.00')
    await expect(rows.nth(0).getByTestId('period-current')).toHaveText('Current')
    await expect(rows.nth(1).getByTestId('period-remaining')).toHaveText('Over by ₱1,500.00')
    // Missing rates, own and inherited, before-creation and estimated windows are marked; plain ones are not.
    await expect(rows.nth(2).getByTestId('period-estimate')).toHaveText('Estimate — missing rates for USD')
    await expect(rows.nth(3).getByTestId('period-estimate')).toHaveText('Estimate — missing rates for EUR')
    await expect(rows.nth(9).getByTestId('period-estimated')).toHaveText('Estimated window')
    await expect(rows.nth(9).getByTestId('period-before-created')).toHaveCount(0)
    await expect(rows.nth(11).getByTestId('period-before-created')).toHaveText('Before created')
    await expect(rows.nth(11).getByTestId('period-estimated')).toHaveText('Estimated window')
    for (const i of [4, 5, 6, 7, 8]) {
      for (const mark of ['period-current', 'period-estimated', 'period-before-created', 'period-estimate']) {
        await expect(rows.nth(i).getByTestId(mark)).toHaveCount(0)
      }
    }
    await shot(page, 'budget-detail-periods')
  })

  test('Counted transactions follow the selected period and reconcile to spent', async ({ page }) => {
    const env = envelope({ current_amount: 2500 })
    const windows = [
      period('2031-03-01', '2031-04-01', { spent: 2500, remaining: 5500, is_current: true }),
      period('2031-02-01', '2031-03-01', { spent: 1800, remaining: 6200 }),
      period('2031-01-01', '2031-02-01', { spent: 0, remaining: 8000 }),
    ]
    const currentRows = Array.from({ length: 25 }, (_, i) =>
      countedTx(1000 + i, `Current row ${i + 1}`, 100, '2031-03-05', i === 3 ? { missing_rate: true, currency: 'USD', amount: 2 } : {}),
    )
    const febRows = Array.from({ length: 4 }, (_, i) => countedTx(2000 + i, `Feb row ${i + 1}`, 450, '2031-02-10'))
    const calls: Array<{ start: string | null; limit: string | null; offset: string | null }> = []
    const api = await openAllocations(page, {
      list: [env],
      routes: [
        apiRoute<Allocation>('GET', `/allocations/${env.id}`, env),
        apiRoute<BudgetPeriod[]>('GET', `/allocations/${env.id}/periods`, windows),
        queryRoute<BudgetTransactionPage>('GET', `/allocations/${env.id}/transactions`, (q) => {
          const start = q.get('period_start')
          // `queryRoute` also answers once with an empty query when it is registered; that is not a request.
          if (start !== null) calls.push({ start, limit: q.get('limit'), offset: q.get('offset') })
          const offset = Number(q.get('offset') ?? 0)
          const limit = Number(q.get('limit') ?? 10)
          if (start === windows[1].start) return countedPage(febRows.slice(offset, offset + limit), febRows.length, 1800)
          if (start === windows[2].start) return countedPage([], 0, 0)
          return countedPage(currentRows.slice(offset, offset + limit), currentRows.length, 2500, offset + limit < currentRows.length)
        }),
      ],
    })
    void api
    await card(page, env.name).click()
    await snapshot(page).getByTestId('open-budget-history').click()
    const counted = detail(page).getByTestId('budget-counted')
    const periodRows = rowsOf(detail(page).getByTestId('budget-periods'), 'budget-period')

    // The current window is selected on open: its rows, page one, 10 to a page.
    await expect(periodRows.nth(0)).toHaveAttribute('aria-current', 'true')
    await expect(rowsOf(counted, 'counted-transaction')).toHaveCount(10)
    expect(calls[0]).toEqual({ start: windows[0].start, limit: '10', offset: '0' })
    await expect(counted.getByTestId('counted-pager')).toContainText('1–10 of 25')
    // Every row links to its transaction; a row missing a rate is flagged, the others are not.
    const link = rowsOf(counted, 'counted-transaction').nth(0).getByRole('link', { name: 'Current row 1' })
    await expect(link).toHaveAttribute('href', /\/transactions\?edit=1000$/)
    await expect(counted.getByTestId('counted-missing-rate')).toHaveCount(1)
    await expect(rowsOf(counted, 'counted-transaction').nth(3).getByTestId('counted-missing-rate')).toHaveText('Missing rate')
    // The footer total is the window's spent.
    await expect(counted.getByTestId('counted-total')).toHaveText('₱2,500.00')
    await expect(periodRows.nth(0).getByTestId('period-spent')).toHaveText('Spent ₱2,500.00')

    // Page two of the same window.
    await counted.getByRole('button', { name: 'Next' }).click()
    await expect(counted.getByTestId('counted-pager')).toContainText('11–20 of 25')
    await expect(rowsOf(counted, 'counted-transaction').nth(0).getByRole('link')).toHaveText('Current row 11')
    expect(calls[calls.length - 1]).toEqual({ start: windows[0].start, limit: '10', offset: '10' })

    // Changing the window loads page one of that window.
    await periodRows.nth(1).getByRole('button').click()
    await expect(periodRows.nth(1)).toHaveAttribute('aria-current', 'true')
    await expect(rowsOf(counted, 'counted-transaction')).toHaveCount(4)
    await expect(rowsOf(counted, 'counted-transaction').nth(0).getByRole('link')).toHaveText('Feb row 1')
    expect(calls[calls.length - 1]).toEqual({ start: windows[1].start, limit: '10', offset: '0' })
    await expect(counted.getByTestId('counted-pager')).toContainText('1–4 of 4')
    await expect(counted.getByTestId('counted-total')).toHaveText('₱1,800.00')
    await expect(periodRows.nth(1).getByTestId('period-spent')).toHaveText('Spent ₱1,800.00')
    await shot(page, 'budget-detail-counted')

    // An empty window shows the empty state and that window's spent total.
    await periodRows.nth(2).getByRole('button').click()
    await expect(counted.getByTestId('counted-empty')).toBeVisible()
    await expect(counted.getByTestId('empty-state')).toContainText('No transactions are counted in this period.')
    await expect(rowsOf(counted, 'counted-transaction')).toHaveCount(0)
    await expect(counted.getByTestId('counted-total')).toHaveText('₱0.00')
  })

  test('A warm cache never draws the previous current window while history reloads', async ({ page }) => {
    const env = envelope()
    const before = [
      period('2031-03-01', '2031-04-01', { spent: 2500, remaining: 5500, is_current: true }),
      period('2031-02-01', '2031-03-01', { spent: 1800, remaining: 6200 }),
    ]
    // After a roll April is current.
    const after = [
      period('2031-04-01', '2031-05-01', { spent: 0, remaining: 8000, is_current: true }),
      ...before.map((w) => ({ ...w, is_current: false })),
    ]
    const calls: string[] = []
    await openAllocations(page, {
      list: [env],
      routes: [
        apiRoute<Allocation>('GET', `/allocations/${env.id}`, env),
        apiRoute<BudgetPeriod[]>('GET', `/allocations/${env.id}/periods`, before),
        queryRoute<BudgetTransactionPage>('GET', `/allocations/${env.id}/transactions`, (q) => {
          const start = q.get('period_start')
          if (start !== null) calls.push(start)
          return countedPage([countedTx(4000, start === after[0].start ? 'April row' : 'March row', 100, '2031-03-05')], 1, 100)
        }),
      ],
    })
    // First open: March is current and its rows load; then close, which leaves both answers in the cache.
    await card(page, env.name).click()
    await snapshot(page).getByTestId('open-budget-history').click()
    await expect(rowsOf(detail(page), 'budget-period').nth(0)).toHaveAttribute('data-start', before[0].start)
    await expect(rowsOf(detail(page), 'counted-transaction')).toHaveCount(1)
    await page.getByRole('button', { name: 'Close envelope history' }).click()
    await expect(detail(page)).toHaveCount(0)
    const warm = calls.length

    // Reopen with the new periods held: nothing cached is drawn and no request goes out for the old window.
    let release: () => void = () => undefined
    const held = new Promise<void>((resolve) => {
      release = resolve
    })
    await page.route(`**/api/v1/allocations/${env.id}/periods`, async (route: Route) => {
      await held
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(after) })
    })
    await card(page, env.name).click()
    await snapshot(page).getByTestId('open-budget-history').click()
    await expect(detail(page)).toBeVisible()
    await page.waitForTimeout(400)
    await expect(rowsOf(detail(page), 'budget-period')).toHaveCount(0)
    await expect(rowsOf(detail(page), 'counted-transaction')).toHaveCount(0)
    expect(calls.length, 'no counted request while the periods are pending').toBe(warm)
    release()
    await expect(rowsOf(detail(page), 'budget-period').nth(0)).toHaveAttribute('data-start', after[0].start)
    await expect(rowsOf(detail(page), 'budget-period').nth(0)).toHaveAttribute('aria-current', 'true')
    await expect(rowsOf(detail(page), 'counted-transaction').nth(0).getByRole('link')).toHaveText('April row')
    expect(calls.slice(warm)).toEqual([after[0].start])

    // Going back to a window whose rows are cached does not flash them: the held request is answered first.
    let releaseMarch: () => void = () => undefined
    const heldMarch = new Promise<void>((resolve) => {
      releaseMarch = resolve
    })
    await page.route(`**/api/v1/allocations/${env.id}/transactions*`, async (route: Route) => {
      if (new URL(route.request().url()).searchParams.get('period_start') === before[0].start) await heldMarch
      await route.fallback()
    })
    await rowsOf(detail(page), 'budget-period').nth(1).getByRole('button').click()
    await expect(rowsOf(detail(page), 'budget-period').nth(1)).toHaveAttribute('aria-current', 'true')
    await page.waitForTimeout(300)
    await expect(rowsOf(detail(page), 'counted-transaction')).toHaveCount(0)
    releaseMarch()
    await expect(rowsOf(detail(page), 'counted-transaction').nth(0).getByRole('link')).toHaveText('March row')
  })

  test('An empty page past the last row keeps the pager and the total', async ({ page }) => {
    const env = envelope()
    const windows = [period('2031-03-01', '2031-04-01', { spent: 2500, remaining: 5500, is_current: true })]
    const rows = Array.from({ length: 10 }, (_, i) => countedTx(5000 + i, `Row ${i + 1}`, 250, '2031-03-05'))
    await openAllocations(page, {
      list: [env],
      routes: [
        apiRoute<Allocation>('GET', `/allocations/${env.id}`, env),
        apiRoute<BudgetPeriod[]>('GET', `/allocations/${env.id}/periods`, windows),
        queryRoute<BudgetTransactionPage>('GET', `/allocations/${env.id}/transactions`, (q) => {
          // Rows were removed since the page was listed: 25 still counted by the total, but nothing after row 10.
          const offset = Number(q.get('offset') ?? 0)
          return countedPage(offset === 0 ? rows : [], 25, 2500, offset === 0)
        }),
      ],
    })
    await card(page, env.name).click()
    await snapshot(page).getByTestId('open-budget-history').click()
    const counted = detail(page).getByTestId('budget-counted')
    await expect(rowsOf(counted, 'counted-transaction')).toHaveCount(10)
    await counted.getByRole('button', { name: 'Next' }).click()
    await expect(counted.getByTestId('counted-page-empty')).toBeVisible()
    await expect(counted.getByTestId('counted-empty')).toHaveCount(0)
    await expect(counted.getByTestId('counted-pager')).toBeVisible()
    await expect(counted.getByTestId('counted-total')).toHaveText('₱2,500.00')
    await expect(periodSpent(detail(page))).toHaveText('Spent ₱2,500.00')
    await shot(page, 'budget-detail-empty-page')
    // The way back is still there.
    await counted.getByRole('button', { name: 'Previous' }).click()
    await expect(rowsOf(counted, 'counted-transaction')).toHaveCount(10)
    await expect(counted.getByTestId('counted-page-empty')).toHaveCount(0)
  })

  test('History traps focus, closes on Escape and returns focus to the envelope card', async ({ page }, testInfo) => {
    const env = envelope()
    const windows = [period('2031-03-01', '2031-04-01', { spent: 2500, remaining: 5500, is_current: true })]
    await openAllocations(page, {
      list: [env],
      routes: [
        apiRoute<Allocation>('GET', `/allocations/${env.id}`, env),
        apiRoute<BudgetPeriod[]>('GET', `/allocations/${env.id}/periods`, windows),
        queryRoute<BudgetTransactionPage>('GET', `/allocations/${env.id}/transactions`, () =>
          countedPage([countedTx(6000, 'Only row', 100, '2031-03-05')], 1, 100),
        ),
      ],
    })
    await card(page, env.name).click()
    await snapshot(page).getByTestId('open-budget-history').click()
    const close = page.getByRole('button', { name: 'Close envelope history' })
    await expect(close).toBeFocused()
    await expect(rowsOf(detail(page), 'counted-transaction')).toHaveCount(1)
    const inside = (): Promise<boolean> => page.evaluate(() => !!document.activeElement?.closest('[data-testid="budget-detail"]'))
    for (let i = 0; i < 10; i += 1) {
      await page.keyboard.press('Tab')
      expect(await inside(), `Tab ${i + 1} stays in the dialog`).toBe(true)
    }
    await close.focus()
    await page.keyboard.press('Shift+Tab')
    expect(await inside(), 'Shift+Tab wraps inside the dialog').toBe(true)
    // The icon-only close button is a full touch target on a phone.
    if (testInfo.project.name === 'phone') {
      const box = await close.boundingBox()
      expect(box?.width ?? 0).toBeGreaterThanOrEqual(44)
      expect(box?.height ?? 0).toBeGreaterThanOrEqual(44)
    }
    await page.keyboard.press('Escape')
    await expect(detail(page)).toHaveCount(0)
    await expect(card(page, env.name)).toBeFocused()

    // The close button returns focus to the card too.
    await card(page, env.name).click()
    await snapshot(page).getByTestId('open-budget-history').click()
    await close.click()
    await expect(detail(page)).toHaveCount(0)
    await expect(card(page, env.name)).toBeFocused()
  })

  test('Budget changes preserve other Allocations flows', async ({ page }) => {
    const env = envelope()
    const api = await openAllocations(page, {
      list: [savingsGoal, env],
      routes: [
        apiRoute<Allocation>('GET', `/allocations/${env.id}`, env),
        apiRoute<Allocation>('POST', '/allocations/', savingsGoal, 201),
        apiRoute<Allocation>('PUT', `/allocations/${savingsGoal.id}`, savingsGoal),
      ],
      tab: 'Savings',
    })
    // Savings: the same form (tracking mode, its account select), the same payload, no carry switch, and its dialog
    // reads nothing extra.
    await page.getByRole('button', { name: 'Add savings goal' }).click()
    const form = page.locator('form').filter({ has: page.getByRole('button', { name: /^Create / }) })
    expect(await labelsOf(form)).toEqual(['Tracking mode', 'Account', 'Name', 'Description', 'Currency', 'Target amount (optional)', 'Monthly target (optional)', 'Target date'])
    await expect(carrySwitch(form)).toHaveCount(0)
    await expect(field(form, 'budget_account_ids')).toHaveCount(0)
    await chooseAccount(form, 'account_id', 'Everyday')
    await field(form, 'name').fill('Rainy day')
    await form.getByRole('button', { name: 'Create savings tracker' }).click()
    await expect.poll(() => bodiesOf(api, 'POST', '/allocations/').length).toBe(1)
    const body = bodiesOf(api, 'POST', '/allocations/')[0]
    expect(body).toHaveProperty('account_id', everyday.id)
    expect(body).not.toHaveProperty('carry_over')
    expect(body).not.toHaveProperty('carry_over_from')
    expect(body).not.toHaveProperty('configuration.account_ids')
    await card(page, savingsGoal.name).click()
    await expect(page.getByTestId('open-budget-history')).toHaveCount(0)
    await expect(page.getByText('Current progress')).toBeVisible()
    await page.getByRole('button', { name: 'Close allocation actions modal' }).click()
    expect(api.count('GET', `/allocations/${savingsGoal.id}`)).toBe(0)

    // The other tabs keep their header action and intro.
    await mockApi(page, householdWishlistRoutes([]))
    for (const [tab, add, intro] of [
      ['Recurring', 'Add recurring entry', 'Recurring entries'],
      ['Budgets', 'Add budget', 'Budget envelopes'],
      ['Savings', 'Add savings goal', 'Savings & investment targets'],
      ['Wishlist', 'Add wishlist item', null],
    ] as const) {
      await page.getByRole('button', { name: tab, exact: true }).click()
      await expect(page.getByTestId('page-actions').getByRole('button', { name: add, exact: true })).toBeVisible()
      if (intro) await expect(page.getByTestId('section-intro').getByRole('heading', { name: intro })).toBeVisible()
    }
  })

  test('Dialog read failures do not show stale figures or rows', async ({ page }) => {
    const env = envelope({ current_amount: 2500 })
    const windows = [
      period('2031-03-01', '2031-04-01', { spent: 2500, remaining: 5500, is_current: true }),
      period('2031-02-01', '2031-03-01', { spent: 1800, remaining: 6200 }),
    ]
    const rows = Array.from({ length: 3 }, (_, i) => countedTx(3000 + i, `Row ${i + 1}`, 100, '2031-03-05'))
    const api = await openAllocations(page, {
      list: [env],
      routes: [
        // The first envelope read fails (the snapshot dialog), the second succeeds (the history), the third fails.
        sequenceRoute<Allocation | { detail: string }>('GET', `/allocations/${env.id}`, [
          { body: { detail: 'down' }, status: 500 },
          { body: env },
          { body: { detail: 'down' }, status: 500 },
        ]),
        sequenceRoute<BudgetPeriod[] | { detail: string }>('GET', `/allocations/${env.id}/periods`, [
          { body: { detail: 'down' }, status: 500 },
          { body: windows },
        ]),
        queryRoute<BudgetTransactionPage>('GET', `/allocations/${env.id}/transactions`, () => countedPage(rows, rows.length, 300)),
      ],
    })

    // 1. The envelope refetch fails: the dialog says so and shows no figures; the card keeps its last good data.
    await card(page, env.name).click()
    const dialog = snapshot(page)
    await expect(dialog.getByTestId('snapshot-error')).toBeVisible()
    await expect(dialog.getByTestId('snapshot-figures')).toHaveCount(0)
    await expect(card(page, env.name).getByTestId('card-spent')).toHaveText('₱2,500.00')
    // Retry reads it again. While that read is pending the dialog shows neither the error nor the list copy's figures.
    let releaseRetry: () => void = () => undefined
    const heldRetry = new Promise<void>((resolve) => {
      releaseRetry = resolve
    })
    await page.route(`**/api/v1/allocations/${env.id}`, async (route: Route) => {
      await heldRetry
      await route.fallback()
    })
    await dialog.getByTestId('snapshot-error').getByRole('button', { name: 'Retry' }).click()
    await expect(dialog.getByTestId('snapshot-loading')).toBeVisible()
    await expect(dialog.getByTestId('snapshot-error')).toHaveCount(0)
    await page.waitForTimeout(300)
    await expect(dialog.getByTestId('snapshot-figures')).toHaveCount(0)
    await expect(dialog.getByTestId('snapshot-spent')).toHaveCount(0)
    releaseRetry()
    // The second answer succeeds.
    await expect(dialog.getByTestId('snapshot-spent')).toHaveText('₱2,500.00')
    await expect(dialog.getByTestId('snapshot-loading')).toHaveCount(0)

    // 2. The history's own envelope read fails (the third answer): history stays hidden and reads nothing.
    await dialog.getByTestId('open-budget-history').click()
    await expect(page.getByTestId('budget-detail-error')).toBeVisible()
    await expect(page.getByTestId('budget-periods')).toHaveCount(0)
    await expect(page.getByTestId('budget-counted')).toHaveCount(0)
    expect(api.count('GET', `/allocations/${env.id}/periods`)).toBe(0)
    expect(api.count('GET', `/allocations/${env.id}/transactions`)).toBe(0)
    await page.getByRole('button', { name: 'Close envelope history' }).click()

    // 3. Periods fail: that section shows an error and no rows; the counted section waits on a window.
    await mockApi(page, [sequenceRoute<Allocation>('GET', `/allocations/${env.id}`, [{ body: env }])])
    await card(page, env.name).click()
    await snapshot(page).getByTestId('open-budget-history').click()
    await expect(page.getByTestId('budget-periods-error')).toBeVisible()
    await expect(rowsOf(detail(page), 'budget-period')).toHaveCount(0)
    await expect(page.getByTestId('budget-counted')).toHaveCount(0)
    await page.getByTestId('budget-periods-error').getByRole('button', { name: 'Retry' }).click()
    await expect(rowsOf(detail(page), 'budget-period')).toHaveCount(2)
    await expect(rowsOf(detail(page), 'counted-transaction')).toHaveCount(3)

    // 4. Counted transactions fail for the next window: the error shows and the previous window's rows are gone.
    await page.route(`**/api/v1/allocations/${env.id}/transactions*`, async (route: Route) => {
      if (new URL(route.request().url()).searchParams.get('period_start') === windows[1].start) {
        await route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ detail: 'down' }) })
        return
      }
      await route.fallback()
    })
    await rowsOf(detail(page), 'budget-period').nth(1).getByRole('button').click()
    await expect(page.getByTestId('budget-counted-error')).toBeVisible()
    await expect(rowsOf(detail(page), 'counted-transaction')).toHaveCount(0)
    await expect(page.getByTestId('counted-total')).toHaveCount(0)
    await shot(page, 'budget-detail-failed-counted')
  })

  test('Failed budget saves preserve form values and list data', async ({ page }) => {
    const env = envelope()
    const diningEnv = envelope({ id: 32, name: 'Dining', description: 'Eating out', target_amount: 3000, available: 3000, current_amount: 0, carry_over_from: '2031-03-01T00:00:00', configuration: { category_ids: [7], account_ids: [joint.id] } })
    const renamed = envelope({ name: 'Groceries and more', target_amount: 9000, available: 9000 })
    const holder: { api: ApiMock | null } = { api: null }
    const saves = (method: 'POST' | 'PUT', path: string): number => holder.api?.count(method, path) ?? 0
    const api = await openAllocations(page, {
      list: [env],
      routes: [
        apiRoute<Allocation>('GET', `/allocations/${env.id}`, env),
        // Each refusal is followed by a save the API accepts; the list answers from what has been saved.
        sequenceRoute<Allocation | { detail: string }>('POST', '/allocations/', [
          { body: { detail: 'carry_over needs a target_amount or a monthly_target' }, status: 422 },
          { body: diningEnv, status: 201 },
        ]),
        sequenceRoute<Allocation | { detail: string }>('PUT', `/allocations/${env.id}`, [
          { body: { detail: 'The server could not save this envelope' }, status: 500 },
          { body: renamed },
        ]),
        live<PaginatedResponse<Allocation>>('GET', '/allocations/', () =>
          page_([saves('PUT', `/allocations/${env.id}`) >= 2 ? renamed : env, ...(saves('POST', '/allocations/') >= 2 ? [diningEnv] : [])]),
        ),
      ],
    })
    holder.api = api
    const cards = page.locator('article[role="button"]')
    await expect(card(page, env.name)).toBeVisible()
    await expect(cards).toHaveCount(1)

    // Create: a refusal keeps every value, the alert shows, and the list is as it was.
    const form = await addForm(page)
    await field(form, 'name').fill('Dining')
    await form.locator('textarea').fill('Eating out')
    await field(form, 'target_amount').fill('3000')
    await pickCategory(form)
    await chooseAccount(form, ACCOUNTS, 'Joint savings')
    await carrySwitch(form).click()
    await form.getByRole('button', { name: 'Create budget envelope' }).click()
    await expect(form.getByTestId('allocation-form-error')).toHaveText('carry_over needs a target_amount or a monthly_target')
    await expect(form).toBeVisible()
    await expect(field(form, 'name')).toHaveValue('Dining')
    await expect(form.locator('textarea')).toHaveValue('Eating out')
    await expect(field(form, 'target_amount')).toHaveValue('3000')
    await expect(form.getByRole('button', { name: /Groceries/ }).first()).toHaveAttribute('aria-pressed', 'true')
    await expect(accountsShown(form)).toHaveText('1 account')
    await expect(await accountCheck(form, 'Joint savings')).toBeChecked()
    await closeAccountList(form, ACCOUNTS)
    await expect(carrySwitch(form)).toHaveAttribute('aria-checked', 'true')
    await expect(cards).toHaveCount(1)
    await expect(card(page, 'Dining')).toHaveCount(0)
    await shot(page, 'budget-form-save-error')
    // Retried unchanged, the save goes through: only now does the list gain the envelope.
    await form.getByRole('button', { name: 'Create budget envelope' }).click()
    await expect(form).toBeHidden()
    await expect(cards).toHaveCount(2)
    await expect(card(page, 'Dining')).toBeVisible()
    expect(bodiesOf(api, 'POST', '/allocations/')).toHaveLength(2)
    expect(bodiesOf(api, 'POST', '/allocations/')[1]).toHaveProperty('configuration.account_ids', [joint.id])
    expect(bodiesOf(api, 'POST', '/allocations/')[1]).toHaveProperty('carry_over', true)

    // Edit: the same, with the saved values changed.
    const edit = await editForm(page)
    await field(edit, 'name').fill('Groceries and more')
    await edit.locator('textarea').fill('Weekly shop')
    await field(edit, 'target_amount').fill('9000')
    await chooseAccount(edit, ACCOUNTS, 'Everyday')
    await carrySwitch(edit).click()
    await edit.getByRole('button', { name: 'Update allocation' }).click()
    await expect(edit.getByTestId('allocation-form-error')).toHaveText('The server could not save this envelope')
    await expect(edit).toBeVisible()
    await expect(field(edit, 'name')).toHaveValue('Groceries and more')
    await expect(edit.locator('textarea')).toHaveValue('Weekly shop')
    await expect(field(edit, 'target_amount')).toHaveValue('9000')
    await expect(await accountCheck(edit, 'Everyday')).toBeChecked()
    await closeAccountList(edit, ACCOUNTS)
    await expect(carrySwitch(edit)).toHaveAttribute('aria-checked', 'true')
    await expect(cards).toHaveCount(2)
    await expect(card(page, 'Groceries and more')).toHaveCount(0)
    await expect(card(page, env.name).getByTestId('card-limit')).toHaveText('₱8,000.00')
    await shot(page, 'budget-form-edit-save-error')
    await edit.getByRole('button', { name: 'Update allocation' }).click()
    await expect(edit).toBeHidden()
    await expect(card(page, 'Groceries and more').getByTestId('card-limit')).toHaveText('₱9,000.00')
    await expect(cards).toHaveCount(2)
    expect(bodiesOf(api, 'PUT', `/allocations/${env.id}`)).toHaveLength(2)
  })
})
