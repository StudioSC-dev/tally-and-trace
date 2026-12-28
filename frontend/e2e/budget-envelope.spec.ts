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
import { budgetCard as card, budgetOpener, openBudget } from './support/budgets'
import { householdWishlistRoutes } from './support/fixtures/household'
import { dueStubs, landingStubs } from './support/landing'
import { apiRoute, mockApi, queryRoute, sequenceRoute } from './support/mockApi'
import type { ApiMock, ApiRoute } from './support/mockApi'
import { endMoves, movesOf, seekMoves, stopMoves } from './support/moves'
import { colouredTexts, contrast, fadedOver } from './support/contrast'
import { shot } from './support/shot'
import { signedIn } from './support/signedIn'
import { trackOf } from './support/switch'
import { seenLabels } from './support/select'
import { endMoves as finishMoves } from './support/add'

// STU-798 in the browser: the budget envelope form (account picker, carry-over switch, no "Amount already spent"),
// the card, the refetch on opening it or its history, and the envelope detail (period history and the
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
      ...dueStubs(),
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

const addForm = async (page: Page): Promise<Locator> => {
  await page.getByRole('button', { name: 'Add budget' }).click()
  await expect(page.getByRole('heading', { name: /^Create budget/ })).toBeVisible()
  return page.locator('form').filter({ has: page.getByRole('button', { name: /^Create / }) })
}

const editForm = async (page: Page, name = 'Groceries'): Promise<Locator> => {
  await (await openBudget(page, name)).getByTestId('budget-edit').click()
  const form = page.locator('form').filter({ has: page.getByRole('button', { name: 'Update budget' }) })
  await expect(form).toBeVisible()
  return form
}

const field = (form: Locator, key: string): Locator => form.locator(`[data-field="${key}"]`)
// A switch's track is a label with no text: its name is on the checkbox inside.
const labelsOf = seenLabels
const carrySwitch = (form: Locator): Locator => form.getByRole('switch', { name: 'Carry over to next period' })
const ACCOUNTS = 'budget_account_ids'
/** What the closed account filter says: "All accounts" or the count chosen. */
const accountsShown = (form: Locator): Locator => accountTrigger(form, ACCOUNTS).locator('[data-account-multi-value]')
/** Opens the account filter and returns the checkbox of the account named `name`. */
const accountCheck = async (form: Locator, name: string): Promise<Locator> =>
  (await openAccountList(form, ACCOUNTS)).getByRole('checkbox', { name: optionName(name) })
const pickCategory = (form: Locator): Promise<void> => form.getByRole('button', { name: /Groceries/ }).first().click()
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
      'Name', 'Description', 'Tracked categories', 'Accounts', 'Repeats', 'Period start', 'Period end (optional)', 'Spending limit (optional)',
    ])
    await expect(form.getByText('Amount already spent')).toHaveCount(0)
    await expect(field(form, 'current_amount')).toHaveCount(0)
    await expect(field(form, 'account_id')).toHaveCount(0)
    await expect(form.getByText('Select account')).toHaveCount(0)
    await field(form, 'name').fill('Dining')
    await field(form, 'target_amount').fill('3000')
    await pickCategory(form)
    await form.getByRole('button', { name: 'Create budget' }).click()
    await expect.poll(() => bodiesOf(api, 'POST', '/allocations/').length).toBe(1)
    const created = bodiesOf(api, 'POST', '/allocations/')[0]
    expect(created).not.toHaveProperty('current_amount')
    expect(created).not.toHaveProperty('account_id')
    expect(created).toHaveProperty('configuration.category_ids', [groceries.id])
    await shot(page, 'budget-form-create')

    const edit = await editForm(page)
    await expect(edit.getByText('Amount already spent')).toHaveCount(0)
    await expect(field(edit, 'account_id')).toHaveCount(0)
    await edit.getByRole('button', { name: 'Update budget' }).click()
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
    await form.getByRole('button', { name: 'Create budget' }).click()
    await expect.poll(() => bodiesOf(api, 'POST', '/allocations/').length).toBe(1)
    expect(bodiesOf(api, 'POST', '/allocations/')[0]).toHaveProperty('configuration.account_ids', [everyday.id, joint.id])

    // Edit starts from the saved accounts, and Clear empties them back to all accounts.
    const edit = await editForm(page)
    await expect(accountsShown(edit)).toHaveText('1 account')
    await expect(await accountCheck(edit, 'Joint savings')).toBeChecked()
    await expect(await accountCheck(edit, 'Everyday')).not.toBeChecked()
    await closeAccountList(edit, ACCOUNTS)
    await edit.getByRole('button', { name: 'Update budget' }).click()
    await expect(edit).toBeHidden()
    expect(bodiesOf(api, 'PUT', `/allocations/${env.id}`)[0]).toHaveProperty('configuration.account_ids', [joint.id])

    const again = await editForm(page)
    await clearAccounts(again, ACCOUNTS)
    await expect(accountsShown(again)).toHaveText('All accounts')
    await again.getByRole('button', { name: 'Update budget' }).click()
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
    await expect((await openBudget(page, carried.name)).getByTestId('card-carry-over')).toHaveText('On')

    const form = await addForm(page)
    const sw = carrySwitch(form)
    const help = 'Leftover adds to next period; overspending is taken from it. Starts this period.'
    await expect(form.getByTestId('carry-help')).toHaveText(help)
    // New envelopes start off, and with no limit the switch is off and disabled.
    await expect(sw).not.toBeChecked()
    await expect(sw).toBeDisabled()
    await field(form, 'name').fill('Dining')
    await pickCategory(form)
    await field(form, 'target_amount').fill('3000')
    await expect(sw).toBeEnabled()
    await expect(sw).not.toBeChecked()
    await trackOf(sw).click()
    await expect(sw).toBeChecked()
    // Clearing the limit turns it off and disables it again; typing a limit back restores the choice the user made.
    await field(form, 'target_amount').fill('')
    await expect(sw).not.toBeChecked()
    await expect(sw).toBeDisabled()
    await field(form, 'target_amount').fill('3000')
    await expect(sw).toBeChecked()
    await shot(page, 'budget-form-carry')
    await form.getByRole('button', { name: 'Create budget' }).click()
    await expect.poll(() => bodiesOf(api, 'POST', '/allocations/').length).toBe(1)
    // Turned on: the request asks for carry and leaves its start to the server, which starts it this period.
    expect(bodiesOf(api, 'POST', '/allocations/')[0]).toHaveProperty('carry_over', true)
    expect(bodiesOf(api, 'POST', '/allocations/')[0]).not.toHaveProperty('carry_over_from')
    await expect(form).toBeHidden()
    await expect((await openBudget(page, 'Dining')).getByTestId('card-carry-over')).toHaveText('On')
    const diningEdit = await editForm(page, 'Dining')
    await expect(carrySwitch(diningEdit)).toBeChecked()
    await diningEdit.getByRole('button', { name: 'Cancel' }).click()
    await expect(diningEdit).toBeHidden()

    // Edit shows the saved carry; saved while still on, it sends carry_over alone and the server keeps the saved
    // start though a new period has begun. The limit changes too, so the card shows the refetch has landed before
    // its carry line is read.
    const edit = await editForm(page)
    await expect(carrySwitch(edit)).toBeChecked()
    await field(edit, 'target_amount').fill('9000')
    await edit.getByRole('button', { name: 'Update budget' }).click()
    await expect(edit).toBeHidden()
    await expect.poll(() => bodiesOf(api, 'PUT', `/allocations/${carried.id}`).length).toBe(1)
    expect(bodiesOf(api, 'PUT', `/allocations/${carried.id}`)[0]).toHaveProperty('carry_over', true)
    expect(bodiesOf(api, 'PUT', `/allocations/${carried.id}`)[0]).toHaveProperty('target_amount', 9000)
    expect(bodiesOf(api, 'PUT', `/allocations/${carried.id}`)[0]).not.toHaveProperty('carry_over_from')
    await expect(card(page, carried.name).getByTestId('card-limit')).toHaveText('₱9,000.00')
    await expect((await openBudget(page, carried.name)).getByTestId('card-carry-over')).toHaveText('On')

    // Turned off: carry_over false, and after the refetch the card says so and the form reads off.
    const off = await editForm(page)
    await expect(field(off, 'target_amount')).toHaveValue('9000')
    await expect(carrySwitch(off)).toBeChecked()
    await trackOf(carrySwitch(off)).click()
    await expect(carrySwitch(off)).not.toBeChecked()
    await off.getByRole('button', { name: 'Update budget' }).click()
    await expect(off).toBeHidden()
    await expect.poll(() => bodiesOf(api, 'PUT', `/allocations/${carried.id}`).length).toBe(2)
    expect(bodiesOf(api, 'PUT', `/allocations/${carried.id}`)[1]).toHaveProperty('carry_over', false)
    expect(bodiesOf(api, 'PUT', `/allocations/${carried.id}`)[1]).not.toHaveProperty('carry_over_from')
    await expect(card(page, carried.name).getByTestId('card-carry-over')).toHaveText('Off')

    // Turned back on through an edit: carry_over true, and the server starts it this period.
    const on = await editForm(page)
    await expect(field(on, 'target_amount')).toHaveValue('9000')
    await expect(carrySwitch(on)).not.toBeChecked()
    await trackOf(carrySwitch(on)).click()
    await expect(carrySwitch(on)).toBeChecked()
    await on.getByRole('button', { name: 'Update budget' }).click()
    await expect(on).toBeHidden()
    await expect.poll(() => bodiesOf(api, 'PUT', `/allocations/${carried.id}`).length).toBe(3)
    expect(bodiesOf(api, 'PUT', `/allocations/${carried.id}`)[2]).toHaveProperty('carry_over', true)
    expect(bodiesOf(api, 'PUT', `/allocations/${carried.id}`)[2]).not.toHaveProperty('carry_over_from')
    await expect((await openBudget(page, carried.name)).getByTestId('card-carry-over')).toHaveText('On')

    // Clearing the limit while carry is on clears carry on save, and the limit goes as null.
    const cleared = await editForm(page)
    await expect(field(cleared, 'target_amount')).toHaveValue('9000')
    await expect(carrySwitch(cleared)).toBeChecked()
    await field(cleared, 'target_amount').fill('')
    await expect(carrySwitch(cleared)).not.toBeChecked()
    await expect(carrySwitch(cleared)).toBeDisabled()
    await cleared.getByRole('button', { name: 'Update budget' }).click()
    await expect(cleared).toBeHidden()
    await expect.poll(() => bodiesOf(api, 'PUT', `/allocations/${carried.id}`).length).toBe(4)
    expect(bodiesOf(api, 'PUT', `/allocations/${carried.id}`)[3]).toHaveProperty('carry_over', false)
    expect(bodiesOf(api, 'PUT', `/allocations/${carried.id}`)[3]).toHaveProperty('target_amount', null)
    expect(bodiesOf(api, 'PUT', `/allocations/${carried.id}`)[3]).not.toHaveProperty('carry_over_from')
    await expect(card(page, carried.name).getByTestId('card-carry-over')).toHaveText('Off')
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
    await expect(carrySwitch(edit)).not.toBeChecked()
    await expect(carrySwitch(edit)).toBeDisabled()
    await edit.getByRole('button', { name: 'Update budget' }).click()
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
    await trackOf(carrySwitch(again)).click()
    await again.getByRole('button', { name: 'Update budget' }).click()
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
    await trackOf(carrySwitch(edit)).click()
    await expect(carrySwitch(edit)).toBeChecked()
    await edit.getByRole('button', { name: 'Update budget' }).click()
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
    await form.getByRole('button', { name: 'Create budget' }).click()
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
    await expect((await openBudget(page, legacy.name)).getByTestId('card-limit')).toHaveText('₱6,000.00')
    const edit = await editForm(page)
    await expect(field(edit, 'target_amount')).toHaveValue('6000')
    await expect(carrySwitch(edit)).toBeEnabled()
    await field(edit, 'target_amount').fill('7500')
    await edit.getByRole('button', { name: 'Update budget' }).click()
    await expect(edit).toBeHidden()
    const first = bodiesOf(api, 'PUT', `/allocations/${legacy.id}`)[0]
    expect(first).toHaveProperty('target_amount', 7500)
    expect(first).not.toHaveProperty('monthly_target')

    // Clearing the field removes the limit: both limit fields go as null, or the old monthly target would stay in force.
    const cleared = await editForm(page)
    await field(cleared, 'target_amount').fill('')
    await expect(carrySwitch(cleared)).toBeDisabled()
    await cleared.getByRole('button', { name: 'Update budget' }).click()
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
    await edit.getByRole('button', { name: 'Update budget' }).click()
    await expect(edit).toBeHidden()
    expect(bodiesOf(api, 'PUT', `/allocations/${env.id}`)[0]).toHaveProperty('configuration.account_ids', [joint.id, 9])
    // Removing the chip drops the id.
    const again = await editForm(page)
    await again.getByTestId('budget-inactive-accounts').getByRole('button', { name: 'Inactive account 9' }).click()
    await expect(again.getByTestId('budget-inactive-accounts')).toHaveCount(0)
    await again.getByRole('button', { name: 'Update budget' }).click()
    await expect(again).toBeHidden()
    expect(bodiesOf(api, 'PUT', `/allocations/${env.id}`)[1]).toHaveProperty('configuration.account_ids', [joint.id])
  })

  test('Form explains which settings history uses', async ({ page }) => {
    await openAllocations(page, { list: [envelope()] })
    const form = await addForm(page)
    await expect(form.getByTestId('budget-history-note')).toHaveText("Period history uses this budget's current categories and accounts.")
    await expect(form.getByTestId('budget-history-note')).toHaveCount(1)
  })
})

// ─── The card ────────────────────────────────────────────────────────────────

/** Opens the Budgets tab and an envelope's card; its read answers with `fresh` (the list's own copy by default). */
async function openCard(page: Page, env: Allocation, fresh: Allocation = env): Promise<Locator> {
  await openAllocations(page, { list: [env], routes: [apiRoute<Allocation>('GET', `/allocations/${env.id}`, fresh)] })
  return openBudget(page, env.name)
}

const texts = async (scope: Locator, names: string[]): Promise<Record<string, string | null>> => {
  const out: Record<string, string | null> = {}
  for (const name of names) {
    const el = scope.getByTestId(`card-${name}`)
    out[name] = (await el.count()) === 0 ? null : ((await el.textContent()) ?? '').trim()
  }
  return out
}

test.describe('budget card (STU-798)', () => {
  test('The card agrees on spent, available and carry, open and closed', async ({ page }) => {
    const env = envelope({ carry_over_from: '2031-02-01T00:00:00', carry_in: 500, available: 8500, current_amount: 2500 })
    const own = await openCard(page, env)
    expect(await texts(own, ['limit', 'carry', 'available', 'spent', 'period-spent', 'remaining', 'usage'])).toEqual({
      limit: '₱8,000.00',
      carry: '₱500.00',
      available: '₱8,500.00',
      spent: '₱2,500.00',
      'period-spent': '₱2,500.00',
      remaining: '₱6,000.00',
      usage: '29.4% of available used',
    })
    await expect(own).toContainText('₱2,500.00 of ₱8,500.00 available')
    await shot(page, 'budget-card-carry')
    await budgetOpener(own).click()
    await expect(own.getByTestId('budget-more')).toHaveCount(0)
    await expect(own.getByTestId('card-remaining')).toHaveText('₱6,000.00')
    await expect(own).toContainText('₱2,500.00 of ₱8,500.00 available')
  })

  test('The bar fills from the left, as far as is spent', async ({ page }) => {
    const own = await openCard(page, envelope({ current_amount: 2000 }))
    const [track, fill] = [(await own.getByTestId('budget-usage-track').boundingBox())!, (await own.getByTestId('budget-usage-fill').boundingBox())!]
    expect(fill.x).toBeCloseTo(track.x, 0)
    expect(fill.width / track.width).toBeCloseTo(2000 / 8000, 2)
  })

  test('Overspent envelopes show the overage without a usage ratio', async ({ page }) => {
    const own = await openCard(page, envelope({ current_amount: 9000, available: 8000 }))
    await expect(own.getByTestId('card-over')).toHaveText('Over by ₱1,000.00')
    await expect(own.getByTestId('card-over')).toHaveClass(/text-danger/)
    // The bar is full. No figure says how full.
    await expect(own.getByTestId('budget-usage-fill')).toHaveAttribute('style', 'width: 100%;')
    await expect(own.getByTestId('card-usage')).toHaveCount(0)
    await expect(own.getByTestId('card-remaining')).toHaveCount(0)
    await expect(own.getByText(/% of (limit|available) used/)).toHaveCount(0)
    await shot(page, 'budget-over')
  })

  test('Overspending against a carried-in debt is over available, not over the limit', async ({ page }) => {
    // 6,500 spent is under the 8,000 limit but over the 6,000 available once 2,000 of debt carries in.
    const own = await openCard(page, envelope({ carry_over_from: '2031-02-01T00:00:00', carry_in: -2000, available: 6000, current_amount: 6500 }))
    await expect(own.getByTestId('card-carry')).toHaveText('−₱2,000.00')
    await expect(own.getByText('Overspending taken from last period')).toBeVisible()
    await expect(own.getByTestId('card-over')).toHaveText('Over by ₱500.00')
  })

  test('Zero spent and zero available show zero left', async ({ page }) => {
    const own = await openCard(page, envelope({ target_amount: 1000, carry_over_from: '2031-02-01T00:00:00', carry_in: -1000, available: 0, current_amount: 0 }))
    await expect(own.getByTestId('card-zero')).toHaveText('0 left')
    await expect(own.getByTestId('budget-usage-track')).toHaveCount(0)
    await expect(own.getByTestId('card-over')).toHaveCount(0)
    await expect(own.getByTestId('card-remaining')).toHaveCount(0)
  })

  test('Current and inherited missing rates mark estimates', async ({ page }) => {
    const own = envelope({ id: 41, name: 'Own gap', complete: false, missing: ['USD'] })
    const inherited = envelope({ id: 42, name: 'Upstream gap', provisional: true, inherited_missing: ['EUR'] })
    const both = envelope({ id: 43, name: 'Both gaps', complete: false, missing: ['USD'], provisional: true, inherited_missing: ['EUR', 'USD'] })
    const exact = envelope({ id: 44, name: 'Exact' })
    await openAllocations(page, {
      list: [own, inherited, both, exact],
      routes: [own, inherited, both, exact].map((e) => apiRoute<Allocation>('GET', `/allocations/${e.id}`, e)),
    })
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
      await openBudget(page, env.name)
      if (text) await expect(onCard.getByTestId('card-estimate')).toHaveText(text)
      else await expect(onCard.getByTestId('card-estimate')).toHaveCount(0)
    }
    // The figure over them all is an estimate as well.
    await expect(page.getByTestId('plan-figure-note')).toHaveText('Estimate — missing rates for USD, EUR')
    await shot(page, 'budget-estimates')
  })

  test('Unlimited envelopes show spent without limit figures', async ({ page }) => {
    const own = await openCard(page, envelope({
      target_amount: undefined,
      monthly_target: undefined,
      available: null,
      current_amount: 1200,
      complete: false,
      missing: ['USD'],
    }))
    await expect(own.getByTestId('card-spent')).toHaveText('₱1,200.00')
    await expect(own.getByText('No limit', { exact: true })).toBeVisible()
    await expect(own.getByTestId('card-estimate')).toHaveText('Estimate — missing rates for USD')
    for (const hidden of ['limit', 'remaining', 'carry', 'available', 'over', 'zero', 'usage']) {
      await expect(own.getByTestId(`card-${hidden}`)).toHaveCount(0)
    }
    await expect(own.getByTestId('budget-usage-track')).toHaveCount(0)
    // With no budget that has a limit, there is nothing to lead with.
    await expect(page.getByTestId('plan-figure')).toHaveCount(0)
    await shot(page, 'budget-unlimited')
  })

  test('Opening a card or its history refreshes the card after a period roll', async ({ page }) => {
    // The list loaded before midnight; by the time the card opens the window has rolled and 5,500 carries in.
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

    // Opening the card refetches, and the fresh copy replaces the list's.
    const own = await openBudget(page, stale.name)
    await expect(own.getByTestId('card-spent')).toHaveText('₱300.00')
    await expect(own.getByTestId('card-carry')).toHaveText('₱5,500.00')
    await expect(own.getByTestId('card-available')).toHaveText('₱13,500.00')
    await expect(own.getByTestId('card-starts-again')).toHaveText('May 1, 2031')
    await expect(page.getByTestId('plan-figure-main')).toHaveText('₱13,200.00 left of ₱13,500.00')
    expect(api.count('GET', `/allocations/${stale.id}`)).toBe(1)

    // Opening the history refetches too, and reads no history until that read is back.
    let release: () => void = () => undefined
    const held = new Promise<void>((resolve) => {
      release = resolve
    })
    await page.route(`**/api/v1/allocations/${stale.id}`, async (route: Route) => {
      await held
      await route.fallback()
    })
    await own.getByTestId('open-budget-history').click()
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
    await (await openBudget(page, env.name)).getByTestId('open-budget-history').click()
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

  test('no past periods', async ({ page }) => {
    const env = envelope({ current_amount: 0 })
    const current = period('2031-03-01', '2031-04-01', { spent: 0, remaining: 8000, is_current: true })
    // The periods are held, then fail, then come with none, then with only the current one.
    let answer: 'held' | 'failed' | 'none' | 'current' = 'held'
    let open: () => void = () => undefined
    const gate = new Promise<void>((resolve) => (open = resolve))
    await openAllocations(page, {
      list: [env],
      routes: [
        apiRoute<Allocation>('GET', `/allocations/${env.id}`, env),
        queryRoute<BudgetTransactionPage>('GET', `/allocations/${env.id}/transactions`, () => countedPage([], 0, 0)),
      ],
    })
    await page.route(`**/api/v1/allocations/${env.id}/periods`, async (route: Route) => {
      if (answer === 'held') {
        await gate
        return route.fulfill({ status: 500, json: { detail: 'boom' } })
      }
      if (answer === 'failed') return route.fulfill({ status: 500, json: { detail: 'boom' } })
      await route.fulfill({ json: answer === 'none' ? [] : [current] })
    })
    const card = await openBudget(page, env.name)
    await card.getByTestId('open-budget-history').click()
    const periods = detail(page).getByTestId('budget-periods')
    const line = periods.getByText('No past periods yet.')
    const rows = rowsOf(periods, 'budget-period')
    await expect(periods).toBeVisible()
    await expect(line, 'not while loading').toHaveCount(0)
    answer = 'failed'
    open()
    await expect(periods.getByTestId('budget-periods-error')).toBeVisible()
    await expect(line, 'not after a failed read').toHaveCount(0)

    answer = 'none'
    await periods.getByRole('button', { name: 'Retry' }).click()
    await expect(line).toBeVisible()
    await expect(rows).toHaveCount(0)
    await expect(periods.getByTestId('list-sheet')).toHaveCount(0)
    await shot(page, 'budget-detail-no-past-periods')

    answer = 'current'
    await page.getByRole('button', { name: 'Close budget history' }).click()
    await card.getByTestId('open-budget-history').click()
    await expect(rows).toHaveCount(1)
    await expect(detail(page).getByTestId('budget-counted')).toBeVisible()
    await expect(line).toHaveCount(0)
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
    await (await openBudget(page, env.name)).getByTestId('open-budget-history').click()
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
    await (await openBudget(page, env.name)).getByTestId('open-budget-history').click()
    await expect(rowsOf(detail(page), 'budget-period').nth(0)).toHaveAttribute('data-start', before[0].start)
    await expect(rowsOf(detail(page), 'counted-transaction')).toHaveCount(1)
    await page.getByRole('button', { name: 'Close budget history' }).click()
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
    await (await openBudget(page, env.name)).getByTestId('open-budget-history').click()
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
    await (await openBudget(page, env.name)).getByTestId('open-budget-history').click()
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

  test('History traps focus, closes on Escape and returns focus to Past periods', async ({ page }, testInfo) => {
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
    await (await openBudget(page, env.name)).getByTestId('open-budget-history').click()
    const close = page.getByRole('button', { name: 'Close budget history' })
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
      await finishMoves(page)
      const box = await close.boundingBox()
      expect(box?.width ?? 0).toBeGreaterThanOrEqual(44)
      expect(box?.height ?? 0).toBeGreaterThanOrEqual(44)
    }
    await page.keyboard.press('Escape')
    await expect(detail(page)).toHaveCount(0)
    await expect(card(page, env.name).getByTestId('open-budget-history')).toBeFocused()

    // The close button returns focus there too.
    await (await openBudget(page, env.name)).getByTestId('open-budget-history').click()
    await close.click()
    await expect(detail(page)).toHaveCount(0)
    await expect(card(page, env.name).getByTestId('open-budget-history')).toBeFocused()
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
    await form.getByRole('button', { name: 'Create savings goal' }).click()
    await expect.poll(() => bodiesOf(api, 'POST', '/allocations/').length).toBe(1)
    const body = bodiesOf(api, 'POST', '/allocations/')[0]
    expect(body).toHaveProperty('account_id', everyday.id)
    expect(body).not.toHaveProperty('carry_over')
    expect(body).not.toHaveProperty('carry_over_from')
    expect(body).not.toHaveProperty('configuration.account_ids')
    await page.getByRole('button', { name: savingsGoal.name, exact: true }).click()
    await expect(page.getByTestId('goal-actions')).toBeVisible()
    await expect(page.getByTestId('open-budget-history')).toHaveCount(0)
    await page.getByRole('button', { name: 'Close savings goal actions' }).click()
    expect(api.count('GET', `/allocations/${savingsGoal.id}`)).toBe(0)

    // The other tabs keep their header action. Each says what it lists.
    await mockApi(page, householdWishlistRoutes([]))
    for (const [tab, add, heading] of [
      ['Recurring', 'Add recurring entry', 'All recurring entries'],
      ['Budgets', 'Add budget', 'Budgets'],
      ['Savings', 'Add savings goal', 'Savings goals'],
      ['Wishlist', 'Add wishlist item', 'Wishlist'],
    ] as const) {
      await page.getByRole('button', { name: tab, exact: true }).click()
      await expect(page.getByTestId('page-actions').getByRole('button', { name: add, exact: true })).toBeVisible()
      await expect(page.getByRole('heading', { name: heading, exact: true })).toBeVisible()
    }
  })

  test('A failed read keeps the card and shows no stale history', async ({ page }) => {
    const env = envelope({ current_amount: 2500 })
    const windows = [
      period('2031-03-01', '2031-04-01', { spent: 2500, remaining: 5500, is_current: true }),
      period('2031-02-01', '2031-03-01', { spent: 1800, remaining: 6200 }),
    ]
    const rows = Array.from({ length: 3 }, (_, i) => countedTx(3000 + i, `Row ${i + 1}`, 100, '2031-03-05'))
    const api = await openAllocations(page, {
      list: [env],
      routes: [
        // The first envelope read fails (the card), the second succeeds (the history), the third fails.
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

    // 1. The envelope refetch fails: the open card says so and keeps its last good data.
    const own = await openBudget(page, env.name)
    const notice = own.getByTestId('refresh-notice')
    await expect(notice).toBeVisible()
    await expect(own.getByTestId('card-spent')).toHaveText('₱2,500.00')
    await expect(own.getByTestId('card-limit')).toHaveText('₱8,000.00')
    // Trying again reads it once more, and the card says that it does.
    let release: () => void = () => undefined
    const held = new Promise<void>((resolve) => {
      release = resolve
    })
    await page.route(`**/api/v1/allocations/${env.id}`, async (route: Route) => {
      await held
      await route.fallback()
    })
    await notice.getByRole('button', { name: 'Try again' }).click()
    await expect(notice.getByRole('button', { name: 'Try again' })).toBeDisabled()
    await expect(own.getByTestId('card-spent')).toHaveText('₱2,500.00')
    release()
    await expect(notice).toHaveCount(0)

    // 2. The history's own envelope read fails (the third answer): history stays hidden and reads nothing.
    await own.getByTestId('open-budget-history').click()
    await expect(page.getByTestId('budget-detail-error')).toBeVisible()
    await expect(page.getByTestId('budget-periods')).toHaveCount(0)
    await expect(page.getByTestId('budget-counted')).toHaveCount(0)
    expect(api.count('GET', `/allocations/${env.id}/periods`)).toBe(0)
    expect(api.count('GET', `/allocations/${env.id}/transactions`)).toBe(0)
    await page.getByRole('button', { name: 'Close budget history' }).click()

    // 3. Periods fail: that section shows an error and no rows; the counted section waits on a window.
    await mockApi(page, [sequenceRoute<Allocation>('GET', `/allocations/${env.id}`, [{ body: env }])])
    await (await openBudget(page, env.name)).getByTestId('open-budget-history').click()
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
    const cards = page.getByTestId('budget-card')
    await expect(card(page, env.name)).toBeVisible()
    await expect(cards).toHaveCount(1)

    // Create: a refusal keeps every value, the alert shows, and the list is as it was.
    const form = await addForm(page)
    await field(form, 'name').fill('Dining')
    await form.locator('textarea').fill('Eating out')
    await field(form, 'target_amount').fill('3000')
    await pickCategory(form)
    await chooseAccount(form, ACCOUNTS, 'Joint savings')
    await trackOf(carrySwitch(form)).click()
    await form.getByRole('button', { name: 'Create budget' }).click()
    await expect(form.getByTestId('allocation-form-error')).toHaveText('carry_over needs a target_amount or a monthly_target')
    await expect(form).toBeVisible()
    await expect(field(form, 'name')).toHaveValue('Dining')
    await expect(form.locator('textarea')).toHaveValue('Eating out')
    await expect(field(form, 'target_amount')).toHaveValue('3000')
    await expect(form.getByRole('button', { name: /Groceries/ }).first()).toHaveAttribute('aria-pressed', 'true')
    await expect(accountsShown(form)).toHaveText('1 account')
    await expect(await accountCheck(form, 'Joint savings')).toBeChecked()
    await closeAccountList(form, ACCOUNTS)
    await expect(carrySwitch(form)).toBeChecked()
    await expect(cards).toHaveCount(1)
    await expect(card(page, 'Dining')).toHaveCount(0)
    await shot(page, 'budget-form-save-error')
    // Retried unchanged, the save goes through: only now does the list gain the envelope.
    await form.getByRole('button', { name: 'Create budget' }).click()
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
    await trackOf(carrySwitch(edit)).click()
    await edit.getByRole('button', { name: 'Update budget' }).click()
    await expect(edit.getByTestId('allocation-form-error')).toHaveText('The server could not save this envelope')
    await expect(edit).toBeVisible()
    await expect(field(edit, 'name')).toHaveValue('Groceries and more')
    await expect(edit.locator('textarea')).toHaveValue('Weekly shop')
    await expect(field(edit, 'target_amount')).toHaveValue('9000')
    await expect(await accountCheck(edit, 'Everyday')).toBeChecked()
    await closeAccountList(edit, ACCOUNTS)
    await expect(carrySwitch(edit)).toBeChecked()
    await expect(cards).toHaveCount(2)
    await expect(card(page, 'Groceries and more')).toHaveCount(0)
    await expect(card(page, env.name).getByTestId('card-limit')).toHaveText('₱8,000.00')
    await shot(page, 'budget-form-edit-save-error')
    await edit.getByRole('button', { name: 'Update budget' }).click()
    await expect(edit).toBeHidden()
    await expect(card(page, 'Groceries and more').getByTestId('card-limit')).toHaveText('₱9,000.00')
    await expect(cards).toHaveCount(2)
    expect(bodiesOf(api, 'PUT', `/allocations/${env.id}`)).toHaveLength(2)
  })
})

// ─── STU-993: the card opens in place ────────────────────────────────────────

const STANDARD = 'cubic-bezier(0.3, 0, 0.2, 1)'
const diningBudget = envelope({ id: 32, name: 'Dining', configuration: { category_ids: [dining.id], account_ids: [] } })
const transport = envelope({ id: 33, name: 'Transport', target_amount: 3000, available: 3000, current_amount: 600, configuration: { category_ids: [], account_ids: [] } })
const three = [envelope(), diningBudget, transport]
const ownReads = (list: Allocation[]): ApiRoute[] => list.map((e) => apiRoute<Allocation>('GET', `/allocations/${e.id}`, e))

interface Look {
  left: number
  top: number
  width: number
  height: number
  fontSize: string
}
/** Where the parts of a card's head are on screen, and the card. */
const looks = (own: Locator): Promise<Record<string, Look>> =>
  own.evaluate((el) =>
    Object.fromEntries(
      [el, ...el.querySelectorAll<HTMLElement>('[data-part]:not([data-part="more"])')].map((part) => {
        const { left, top, width, height } = part.getBoundingClientRect()
        return [part === el ? 'card' : (part as HTMLElement).dataset.part!, { left, top, width, height, fontSize: getComputedStyle(part).fontSize }]
      }),
    ),
  )
function expectSamePlace(now: Record<string, Look>, before: Record<string, Look>, why: string): void {
  expect(Object.keys(now)).toEqual(Object.keys(before))
  for (const [part, look] of Object.entries(now)) {
    for (const side of ['left', 'top'] as const) expect(Math.abs(look[side] - before[part][side]), `${why}: ${part}, ${side}`).toBeLessThanOrEqual(1)
    expect(Math.abs(parseFloat(look.fontSize) - parseFloat(before[part].fontSize)), `${why}: ${part}, its text`).toBeLessThanOrEqual(0.5)
  }
  expect(Math.abs(now.card.height - before.card.height), `${why}: the card's height`).toBeLessThanOrEqual(1)
}

test.describe('a budget card opens in place (STU-993)', () => {
  test('a budget card opens in place with one move, and the page goes with it', async ({ page }, info) => {
    await stopMoves(page)
    await openAllocations(page, { list: three, routes: ownReads(three) })
    const [own, below] = [card(page, 'Groceries'), card(page, 'Transport')]
    await expect(budgetOpener(own)).toHaveAttribute('aria-expanded', 'false')
    const closed = await looks(own)
    const gap = (await below.boundingBox())!.y - (closed.card.top + closed.card.height)
    await budgetOpener(own).click()
    // The state is there on the press: every move still stands at its first frame.
    await expect(budgetOpener(own)).toHaveAttribute('aria-expanded', 'true')
    await expect(budgetOpener(own)).toBeFocused()
    const all = await movesOf(page)
    expect(all.map((m) => m.on).sort()).toEqual(['bar', 'budget-card', 'left', 'more', 'name', 'spent'])
    for (const { on, duration, easing } of all) expect({ duration, easing }, on).toEqual({ duration: 480, easing: STANDARD })
    expectSamePlace(await looks(own), closed, 'at the start')
    // The figure grows as text, never as a picture of it.
    const left = all.find((m) => m.on === 'left')!
    expect(left.frames.map((f) => f.fontSize)).toEqual(['14px', '21px'])
    expect(JSON.stringify(all)).not.toContain('scale')
    let last = closed.card.height
    for (const ms of [120, 240, 360, 470]) {
      await seekMoves(page, ms)
      const box = (await own.boundingBox())!
      expect(box.height, `after ${ms} ms`).toBeGreaterThan(last)
      last = box.height
      expect((await below.boundingBox())!.y - (box.y + box.height), `the card below stands clear of it after ${ms} ms`).toBeCloseTo(gap, 0)
    }
    await endMoves(page)
    await expect(own.getByTestId('budget-more')).toBeVisible()
    expect((await below.boundingBox())!.y - ((await own.boundingBox())!.y + (await own.boundingBox())!.height)).toBeCloseTo(gap, 0)
    // Two columns on a desktop, one on a phone.
    const [a, b] = [(await card(page, 'Dining').boundingBox())!, (await own.boundingBox())!]
    if (info.project.name === 'phone') expect(b.y).toBeGreaterThan(a.y + a.height)
    else expect([b.y, b.x >= a.x + a.width]).toEqual([a.y, true])
    await shot(page, 'budget-card-open')
  })

  test('a budget card pressed again midway carries on from what is on screen', async ({ page }) => {
    await stopMoves(page)
    await openAllocations(page, { list: three, routes: ownReads(three) })
    const own = card(page, 'Groceries')
    const closed = await looks(own)
    await budgetOpener(own).click()
    await seekMoves(page, 150)
    const opening = await looks(own)
    expect(opening.card.height).toBeGreaterThan(closed.card.height + 5)
    // Pressed where the pointer is, over the head of the card.
    await page.mouse.down()
    await page.mouse.up()
    await expect(budgetOpener(own)).toHaveAttribute('aria-expanded', 'false')
    expectSamePlace(await looks(own), opening, 'on its way back')
    for (const { on, duration } of await movesOf(page)) expect(duration, on).toBe(480)
    await seekMoves(page, 100)
    const closing = await looks(own)
    expect(closing.card.height).toBeLessThan(opening.card.height)
    await budgetOpener(own).click()
    await expect(budgetOpener(own)).toHaveAttribute('aria-expanded', 'true')
    expectSamePlace(await looks(own), closing, 'opening again')
    await budgetOpener(own).click()
    await endMoves(page)
    await expect(own.getByTestId('budget-more')).toHaveCount(0)
    expectSamePlace(await looks(own), closed, 'closed')
    await expect(budgetOpener(own)).toBeFocused()
  })

  for (const [why, off] of [
    ['reduced motion', (page: Page) => page.emulateMedia({ reducedMotion: 'reduce' })],
    ['animations off', (page: Page) => page.addInitScript(() => localStorage.setItem('studiosc-animations', 'off'))],
  ] as const)
    test(`a budget card opens and closes at once with ${why}`, async ({ page }) => {
      await off(page)
      await stopMoves(page)
      await openAllocations(page, { list: three, routes: ownReads(three) })
      const own = await openBudget(page, 'Groceries')
      await expect(own.getByTestId('budget-more')).toBeVisible()
      expect(await movesOf(page)).toEqual([])
      await budgetOpener(own).click()
      await expect(own.getByTestId('budget-more')).toHaveCount(0)
      expect(await movesOf(page)).toEqual([])
    })

  test('an open card has every fact and action, and several can be open', async ({ page }) => {
    const bpi = { ...everyday, bank: 'bpi' } as Account
    const full = envelope({
      description: 'Weekly shop and the market',
      carry_over_from: '2031-02-01T00:00:00',
      carry_in: 500,
      available: 8500,
      configuration: { category_ids: [groceries.id, dining.id], account_ids: [bpi.id, joint.id] },
    })
    const list = [full, diningBudget, transport]
    await openAllocations(page, { list, routes: [...ownReads(list), apiRoute<PaginatedResponse<Account>>('GET', '/accounts/', page_([bpi, joint]))] })
    const own = await openBudget(page, 'Groceries')
    await expect(own.getByTestId('card-description')).toHaveText('Weekly shop and the market')
    const facts = await own.locator('[data-fact]').evaluateAll((rows) => rows.map((row) => (row as HTMLElement).innerText.replace(/\s+/g, ' ').trim()))
    expect(facts).toEqual([
      'Limit ₱8,000.00',
      'Carried in from last period ₱500.00',
      'Available ₱8,500.00',
      'Spent this period ₱2,500.00 29.4% of available used',
      'Repeats Monthly',
      'This period Mar 1, 2031 to Mar 31, 2031',
      'Starts again Apr 1, 2031',
      'Accounts Everyday Joint savings',
      'Categories Groceries Dining',
      'Carry over On',
    ])
    await expect(own.locator('[data-bank="bpi"]')).toBeVisible()
    const actions = own.getByTestId('budget-more').getByRole('button')
    expect(await actions.evaluateAll((all) => all.map((b) => b.getAttribute('aria-label')))).toEqual(['Past periods of Groceries', 'Pause Groceries', 'Edit Groceries', 'Delete Groceries'])
    // The next one opens beside it, and neither closes the other.
    const second = await openBudget(page, 'Transport')
    await expect(second.getByTestId('budget-more')).toBeVisible()
    await expect(own.getByTestId('budget-more')).toBeVisible()
    // Open cards aren't kept.
    await page.getByRole('button', { name: 'Savings', exact: true }).click()
    await page.getByRole('button', { name: 'Budgets', exact: true }).click()
    await expect(page.getByTestId('budget-card')).toHaveCount(3)
    await expect(page.locator('[data-testid="budget-card"] button[aria-expanded="true"]')).toHaveCount(0)
    await page.goto('/allocations?tab=budgets')
    await expect(page.getByTestId('budget-card')).toHaveCount(3)
    await expect(page.locator('[data-testid="budget-card"] button[aria-expanded="true"]')).toHaveCount(0)
  })

  test('a budget is paused once, says so meanwhile, and a refusal says why', async ({ page }) => {
    const rows = new Map(three.map((e) => [e.id, e]))
    let answer: { status: number; body: unknown } = { status: 500, body: { detail: 'Not now' } }
    let release: () => void = () => undefined
    let sent = 0
    await openAllocations(page, { list: three, routes: [...ownReads(three), live<PaginatedResponse<Allocation>>('GET', '/allocations/', () => page_([...rows.values()].sort((a, b) => Number(b.is_active) - Number(a.is_active))))] })
    await page.route('**/api/v1/allocations/31', async (route: Route) => {
      if (route.request().method() !== 'PUT') return route.fallback()
      sent += 1
      expect(route.request().postDataJSON()).toEqual({ is_active: false })
      await new Promise<void>((resolve) => {
        release = resolve
      })
      await route.fulfill({ status: answer.status, contentType: 'application/json', body: JSON.stringify(answer.body) })
    })
    const own = await openBudget(page, 'Groceries')
    const toggle = own.getByTestId('budget-toggle')
    await toggle.dblclick()
    await expect(toggle).toHaveText(/Saving…$/)
    await expect(toggle).toBeFocused()
    await expect(page.getByTestId('plan-figure-main')).toHaveText('₱13,400.00 left of ₱19,000.00')
    release()
    await expect(page.getByTestId('toast-message')).toHaveText('Not now')
    await expect(toggle).toHaveText('Pause')
    expect(sent).toBe(1)
    const paused = { ...three[0], is_active: false }
    answer = { status: 200, body: paused }
    await toggle.click()
    await expect.poll(() => sent).toBe(2)
    rows.set(31, paused)
    release()
    await expect(toggle).toHaveText('Resume')
    await expect(toggle).toHaveAttribute('aria-label', 'Resume Groceries')
    await expect(own.getByTestId('card-paused')).toHaveText('Paused')
    // Last in the list now, open as it was, and out of the figure.
    await expect(page.getByTestId('budget-card').last()).toHaveAttribute('data-allocation-id', '31')
    await expect(own.getByTestId('budget-more')).toBeVisible()
    await expect(toggle).toBeFocused()
    await expect(page.getByTestId('plan-figure-main')).toHaveText('₱7,900.00 left of ₱11,000.00')
  })

  for (const scheme of ['light', 'dark'] as const)
    test(`no budget or goal is faded, and its state is a word: ${scheme}`, async ({ page }) => {
      await page.emulateMedia({ colorScheme: scheme })
      const paused = envelope({ is_active: false })
      const over = envelope({ id: 34, name: 'Overspent', current_amount: 9000 })
      const goal = { ...savingsGoal, is_active: false }
      await openAllocations(page, { list: [paused, over, goal], routes: [...ownReads([paused, over]), apiRoute<{ items: Allocation[] }>('GET', '/allocations/ranked', { items: [] })] })
      const readable = async (row: Locator, word: string): Promise<void> => {
        await expect(row.getByText(word, { exact: true })).toBeVisible()
        expect(await fadedOver(row), word).toEqual([])
        const texts = await colouredTexts(row)
        expect(texts.map((t) => t.text)).toContain(word)
        for (const { text, colour, behind } of texts) expect(contrast(colour, behind), `${text}: ${colour} on ${behind}`).toBeGreaterThanOrEqual(4.5)
      }
      await readable(card(page, 'Groceries'), 'Paused')
      await readable(await openBudget(page, 'Groceries'), 'Paused')
      await readable(await openBudget(page, 'Overspent'), 'Pause')
      // One being saved stays as readable.
      await page.route('**/api/v1/allocations/31', (route: Route) => (route.request().method() === 'PUT' ? undefined : route.fallback()))
      await card(page, 'Groceries').getByTestId('budget-toggle').click()
      await readable(card(page, 'Groceries'), 'Saving…')
      await page.getByRole('button', { name: 'Savings', exact: true }).click()
      await readable(page.getByTestId('other-goal'), 'Paused')
    })
})
