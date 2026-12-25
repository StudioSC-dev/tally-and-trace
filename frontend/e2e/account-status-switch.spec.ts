// STU-896: the Add and Edit form show an account's status as one switch row: the state as the visible label, a helper
// line and a switch named "Account active". STU-995: an account's page says the state by its title and changes it from
// its menu. The API is faked in the browser with the shared household fixture; there is no backend.
import { expect, test } from '@playwright/test'
import type { Locator, Page, Route } from '@playwright/test'
import type { Account, PaginatedResponse } from '@tally-trace/shared'
import { acct, createdAccount, household, mockHousehold, ownerPerms } from './support/fixtures/household'
import type { HouseholdData } from './support/fixtures/household'
import { addRoutes, apiRoute, errorRoute, queryRoute } from './support/mockApi'
import type { ApiMock, ApiRoute } from './support/mockApi'
import { actionsButton, backToList, choicesIn, chooseAction, openFromList, pagesOf } from './support/accountPage'
import { trackOf } from './support/switch'

const READY_MS = 15_000

const payroll = acct({ id: 11, name: 'BPI Payroll', account_type: 'checking', balance: 84250.4 })
const savings = acct({ id: 12, name: 'Metrobank Savings', account_type: 'savings', balance: 212600 })
const oldPassbook = acct({ id: 18, name: 'Old passbook', account_type: 'savings', balance: 0, is_active: false })
const hsbc = acct({ id: 15, name: 'HSBC Red Mastercard', account_type: 'credit', balance: -18742.3, credit_limit: 120000, billing_cycle_start: 20, days_until_due_date: 21 })
/** The caller administers it but cannot delete or deactivate it. */
const adminOwned = acct({ id: 25, name: 'Jun savings', account_type: 'savings', balance: 900, my_role: 'admin', is_shared: null, owner_id: 2, owner_name: 'Jun R.', permissions: { ...ownerPerms, can_delete: false } })

/** What the Add form sends for a name alone: the same payload as before STU-896. */
const CREATE_PAYLOAD = {
  name: 'New wallet',
  account_type: 'checking',
  balance: 0,
  currency: 'PHP',
  days_until_due_date: 21,
  description: '',
  is_active: true,
  is_spending_wallet: false,
  tag_ids: [],
}

/** A card the caller administers but cannot deactivate, active and inactive. */
const cardFields = { account_type: 'credit', balance: -500, credit_limit: 50000, billing_cycle_start: 20, days_until_due_date: 21, my_role: 'admin', is_shared: null, owner_id: 2, owner_name: 'Jun R.', permissions: { ...ownerPerms, can_delete: false } } as const
const adminCard = acct({ id: 29, name: 'Jun card', ...cardFields })
const adminCardOff = acct({ id: 30, name: 'Jun old card', ...cardFields, is_active: false })
const STATEMENT_LINE = 'Statement closes on the 20th · due 21 days later'

const HELPER_ACTIVE = 'Shown in lists and pickers'
const HELPER_INACTIVE = 'Kept in history, hidden from most views'

async function openAccounts(page: Page, current: () => Account[], routes: ApiRoute[] = []): Promise<ApiMock> {
  const first = current()
  const data: HouseholdData = { ...household, accounts: first }
  await mockHousehold(page, data)
  const mock = await addRoutes(page, [
    queryRoute<PaginatedResponse<Account>>('GET', '/accounts/', (q) => {
      const tag = q.get('tag')
      const items = tag === null ? current() : current().filter((a) => a.tags.some((t) => String(t.id) === tag))
      return { items, total: items.length, has_more: false }
    }),
    apiRoute<{ items: [] }>('GET', '/cards/credit', { items: [] }),
    ...pagesOf(data, current),
    ...routes,
  ])
  await page.goto('/accounts')
  await expect(page.getByRole('heading', { level: 1, name: 'Accounts' })).toBeVisible({ timeout: READY_MS })
  return mock
}

const cardOf = (scope: Page | Locator, name: string): Locator =>
  scope.locator(`[data-testid="account-card"]:has([data-testid="account-name"]:text-is("${name}"))`)
const switchOf = (scope: Locator): Locator => scope.getByRole('switch', { name: 'Account active' })
const toggle = (page: Page): Locator => page.getByTestId('accounts-inactive-toggle')
/** The state on the open account's page. */
const statusOf = (page: Page): Locator => page.getByTestId('account-detail').getByTestId('account-status')
const openForm = async (page: Page, name: string): Promise<Locator> => {
  await openFromList(page, name)
  await chooseAction(page, 'Edit account')
  return page.locator('form')
}

test.describe('Account status switch', () => {
  test('page shows the state', async ({ page }) => {
    await openAccounts(page, () => [payroll, oldPassbook, hsbc])
    await openFromList(page, 'BPI Payroll')
    await expect(statusOf(page)).toHaveText('Active')
    expect(await choicesIn(page, actionsButton(page))).toContain('Make inactive')
    // The switch is in the form alone.
    await expect(page.getByRole('switch')).toHaveCount(0)
    await backToList(page)

    await toggle(page).click()
    await openFromList(page, 'Old passbook')
    await expect(statusOf(page)).toHaveText('Inactive')
    expect(await choicesIn(page, actionsButton(page))).toContain('Make active')
    await backToList(page)

    // A credit card keeps its statement line, once, with its wording.
    await openFromList(page, 'HSBC Red Mastercard')
    await expect(page.getByText(STATEMENT_LINE, { exact: true })).toHaveCount(1)
    await expect(statusOf(page)).toHaveText('Active')

    // The form carries neither old text.
    await chooseAction(page, 'Edit account')
    await expect(switchOf(page.locator('form'))).toBeVisible()
    for (const gone of ['Mark as inactive', 'Activate account']) await expect(page.getByText(gone)).toHaveCount(0)
  })

  test('make inactive saves once and moves card', async ({ page }) => {
    let active = true
    const puts: unknown[] = []
    let release: () => void = () => undefined
    const held = new Promise<void>((resolve) => {
      release = resolve
    })
    await openAccounts(page, () => [{ ...payroll, is_active: active }, savings])
    await page.route(`**/api/v1/accounts/${payroll.id}`, async (route: Route) => {
      if (route.request().method() !== 'PUT') return route.fallback()
      puts.push(route.request().postDataJSON())
      await held
      active = !active
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ...payroll, is_active: active }) })
    })
    await openFromList(page, 'BPI Payroll')

    // Pressed again while the request is pending: one update, and the page says that it saves.
    await chooseAction(page, 'Make inactive')
    await expect.poll(() => puts.length).toBe(1)
    await expect(statusOf(page)).toHaveText('Saving…')
    await actionsButton(page).click()
    const again = page.getByRole('menuitem', { name: 'Make inactive' })
    await expect(again).toHaveAttribute('aria-disabled', 'true')
    await again.click({ force: true })
    await page.keyboard.press('Escape')
    expect(puts, 'presses while pending send nothing').toHaveLength(1)
    release()
    await expect(statusOf(page)).toHaveText('Inactive')
    expect(puts).toEqual([{ is_active: false }])

    await backToList(page)
    await expect(cardOf(page, 'BPI Payroll')).toHaveCount(0)
    await expect(toggle(page)).toHaveText(/Inactive accounts \(1\)/)
    await toggle(page).click()
    await expect(cardOf(page, 'BPI Payroll').getByTestId('account-status').locator('[data-status-word]')).toHaveText('Inactive')

    // By keyboard: one more update, back to active.
    await openFromList(page, 'BPI Payroll')
    await actionsButton(page).focus()
    await page.keyboard.press('Enter')
    await expect(page.getByRole('menuitem').first()).toBeFocused()
    while ((await page.locator(':focus').textContent()) !== 'Make active') await page.keyboard.press('ArrowDown')
    await page.keyboard.press('Enter')
    await expect(statusOf(page)).toHaveText('Active')
    expect(puts).toEqual([{ is_active: false }, { is_active: true }])
  })

  test('refused save keeps state', async ({ page }) => {
    const detail = 'Unlink the shared credit limit first'
    await openAccounts(page, () => [payroll, savings], [errorRoute('PUT', `/accounts/${payroll.id}`, 409, detail)])
    await openFromList(page, 'BPI Payroll')
    await chooseAction(page, 'Make inactive')
    await expect(page.getByTestId('account-action-error')).toHaveText(detail)
    await expect(statusOf(page)).toHaveText('Active')
    await backToList(page)
    await expect(cardOf(page, 'BPI Payroll')).toBeVisible()
    await expect(page.getByTestId('accounts-inactive')).toHaveCount(0)
  })

  test('viewer sees state without the choice', async ({ page }) => {
    await openAccounts(page, () => [payroll, adminOwned, adminCard, adminCardOff])
    for (const [name, state, statementLines] of [
      ['Jun savings', 'Active', 0],
      // A card the viewer cannot deactivate: the state as text, active and inactive, and its statement line once.
      ['Jun card', 'Active', 1],
      ['Jun old card', 'Inactive', 1],
    ] as const) {
      if (state === 'Inactive') await toggle(page).click()
      await openFromList(page, name)
      await expect(statusOf(page)).toHaveText(state)
      const choices = await choicesIn(page, actionsButton(page))
      for (const gone of ['Make inactive', 'Make active', 'Delete account']) expect(choices).not.toContain(gone)
      await expect(page.getByText(STATEMENT_LINE, { exact: true })).toHaveCount(statementLines)
      await backToList(page)
    }
  })

  test('save for an account left behind leaves the open one alone', async ({ page }) => {
    let active = true
    let savingsActive = true
    let release: () => void = () => undefined
    const held = new Promise<void>((resolve) => {
      release = resolve
    })
    const puts: unknown[] = []
    await openAccounts(page, () => [{ ...payroll, is_active: active }, { ...savings, is_active: savingsActive }, oldPassbook], [
      { method: 'PUT', path: `/accounts/${savings.id}`, body: savings, respond: () => ({ ...savings, is_active: (savingsActive = false) }) },
    ])
    await page.route(`**/api/v1/accounts/${payroll.id}`, async (route: Route) => {
      if (route.request().method() !== 'PUT') return route.fallback()
      puts.push(route.request().postDataJSON())
      await held
      active = false
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ...payroll, is_active: false }) })
    })
    // Start a save on A, leave it, open B before the save settles.
    await openFromList(page, 'BPI Payroll')
    await chooseAction(page, 'Make inactive')
    await expect.poll(() => puts.length).toBe(1)
    await backToList(page)
    await openFromList(page, 'Metrobank Savings')
    // B isn't locked by A's save.
    await expect(statusOf(page)).toHaveText('Active')
    const reread = page.waitForResponse((r) => r.request().method() === 'GET' && new URL(r.url()).pathname === '/api/v1/accounts/')
    release()
    await reread
    // A settled: the page still shows B, with B's state, and B's own choice sends its own update.
    await expect(page.getByTestId('account-detail-title')).toHaveText('Metrobank Savings')
    await expect(statusOf(page)).toHaveText('Active')
    await chooseAction(page, 'Make inactive')
    await expect(statusOf(page)).toHaveText('Inactive')
    expect(puts).toEqual([{ is_active: false }])
    await backToList(page)
    await expect(toggle(page)).toHaveText(/Inactive accounts \(3\)/)
  })

  test('refusal for an account left behind does not show on the open one', async ({ page }) => {
    let release: () => void = () => undefined
    const held = new Promise<void>((resolve) => {
      release = resolve
    })
    let seen = 0
    await openAccounts(page, () => [payroll, savings])
    await page.route(`**/api/v1/accounts/${payroll.id}`, async (route: Route) => {
      if (route.request().method() !== 'PUT') return route.fallback()
      seen += 1
      await held
      return route.fulfill({ status: 409, contentType: 'application/json', body: JSON.stringify({ detail: 'Unlink the shared credit limit first' }) })
    })
    await openFromList(page, 'BPI Payroll')
    await chooseAction(page, 'Make inactive')
    await expect.poll(() => seen).toBe(1)
    await backToList(page)
    await openFromList(page, 'Metrobank Savings')
    const refused = page.waitForResponse((r) => r.request().method() === 'PUT')
    release()
    await refused
    // The refusal settles while B is open: no alert on B, and A is back as it was.
    await expect(statusOf(page)).toHaveText('Active')
    await expect(page.getByTestId('account-detail').getByRole('alert')).toHaveCount(0)
    await backToList(page)
    await expect(cardOf(page, 'BPI Payroll')).toBeVisible()
  })

  test('edit form switch saves', async ({ page }) => {
    let active = true
    const mock = await openAccounts(page, () => [{ ...payroll, is_active: active }, savings], [
      { method: 'PUT', path: `/accounts/${payroll.id}`, body: payroll, respond: () => ({ ...payroll, is_active: (active = false) }) },
    ])
    const form = await openForm(page, 'BPI Payroll')
    const control = switchOf(form)
    await expect(control).toBeChecked()
    await expect(form.getByTestId('account-status-label')).toHaveText('Active')
    await expect(form.getByTestId('account-status-helper')).toHaveText(HELPER_ACTIVE)
    await trackOf(control).click()
    await expect(control).not.toBeChecked()
    await expect(form.getByTestId('account-status-label')).toHaveText('Inactive')
    await expect(form.getByTestId('account-status-helper')).toHaveText(HELPER_INACTIVE)
    // Saved with the form, not before it.
    expect(mock.count('PUT', `/accounts/${payroll.id}`)).toBe(0)
    await form.getByRole('button', { name: 'Update account' }).click()
    await expect.poll(() => mock.bodies('PUT', `/accounts/${payroll.id}`)).toEqual([expect.objectContaining({ is_active: false })])
    // The form closes and the saved state moves the card into the drawer.
    await expect(page.locator('form')).toHaveCount(0)
    await expect(statusOf(page)).toHaveText('Inactive')
    await backToList(page)
    await expect(toggle(page)).toHaveText(/Inactive accounts \(1\)/)
    await expect(cardOf(page, 'BPI Payroll')).toHaveCount(0)
    await toggle(page).click()
    await expect(cardOf(page, 'BPI Payroll').getByTestId('account-status').locator('[data-status-word]')).toHaveText('Inactive')
  })

  test('add form defaults active', async ({ page }) => {
    const created = createdAccount({ ...household, accounts: [payroll] }, 90, { name: 'New wallet' })
    const mock = await openAccounts(page, () => [payroll, savings], [apiRoute<Account>('POST', '/accounts/', created, 201)])
    await page.getByRole('button', { name: 'Add account', exact: true }).click()
    const form = page.locator('form')
    const control = switchOf(form)
    await expect(control).toBeChecked()
    await expect(form.getByTestId('account-status-label')).toHaveText('Active')
    await expect(form.getByTestId('account-status-helper')).toHaveText(HELPER_ACTIVE)
    for (const gone of ['Mark as inactive', 'Activate account']) await expect(page.getByText(gone)).toHaveCount(0)
    await form.getByPlaceholder('Enter account name').fill('New wallet')
    await page.getByRole('button', { name: 'Create account', exact: true }).click()
    await expect.poll(() => mock.bodies('POST', '/accounts/').length).toBe(1)
    expect(mock.bodies('POST', '/accounts/')[0]).toEqual(CREATE_PAYLOAD)
  })
})
