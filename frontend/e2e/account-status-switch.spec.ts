// STU-896: the account action modal and the Add and Edit form show an account's status as one switch row: the state
// as the visible label, a helper line and a switch named "Account active". The API is faked in the browser with the
// shared household fixture; there is no backend.
import { expect, test } from '@playwright/test'
import type { Locator, Page, Route } from '@playwright/test'
import type { Account, CardStatements, PaginatedResponse } from '@tally-trace/shared'
import { accountDetailRoutes, acct, cardStatements, createdAccount, household, mockHousehold, ownerPerms } from './support/fixtures/household'
import type { HouseholdData } from './support/fixtures/household'
import { addRoutes, apiRoute, errorRoute, queryRoute } from './support/mockApi'
import type { ApiMock, ApiRoute } from './support/mockApi'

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
    ...first
      .filter((a) => a.account_type === 'credit')
      .flatMap((a) => [
        ...accountDetailRoutes(data, a.id),
        apiRoute<CardStatements>('GET', `/accounts/${a.id}/statements`, { ...cardStatements, account_id: a.id, name: a.name, statements: [] }),
      ]),
    ...routes,
  ])
  await page.goto('/accounts')
  await expect(page.getByRole('heading', { level: 1, name: 'Accounts' })).toBeVisible({ timeout: READY_MS })
  return mock
}

const cardOf = (scope: Page | Locator, name: string): Locator =>
  scope.locator(`[data-testid="account-card"]:has([data-testid="account-name"]:text-is("${name}"))`)
const modalOf = (page: Page): Locator => page.locator('.modal-backdrop')
const switchOf = (scope: Locator): Locator => scope.getByRole('switch', { name: 'Account active' })
const toggle = (page: Page): Locator => page.getByTestId('accounts-inactive-toggle')
const openModal = async (page: Page, name: string): Promise<Locator> => {
  await cardOf(page, name).getByTestId('account-name').click()
  const modal = modalOf(page)
  await expect(modal.getByRole('heading', { level: 2, name, exact: true })).toBeVisible()
  return modal
}
const closeModal = (page: Page): Promise<void> => modalOf(page).getByRole('button', { name: 'Close account actions modal' }).click()

test.describe('Account status switch', () => {
  test('modal label shows the state', async ({ page }) => {
    await openAccounts(page, () => [payroll, oldPassbook, hsbc])
    let modal = await openModal(page, 'BPI Payroll')
    await expect(switchOf(modal)).toHaveAttribute('aria-checked', 'true')
    await expect(modal.getByTestId('account-status-label')).toHaveText('Active')
    await expect(modal.getByTestId('account-status-helper')).toHaveText(HELPER_ACTIVE)
    await expect(modal.getByRole('switch')).toHaveCount(1)
    for (const gone of ['Mark as inactive', 'Activate account']) await expect(modal.getByText(gone)).toHaveCount(0)
    await closeModal(page)

    await toggle(page).click()
    modal = await openModal(page, 'Old passbook')
    await expect(switchOf(modal)).toHaveAttribute('aria-checked', 'false')
    await expect(modal.getByTestId('account-status-label')).toHaveText('Inactive')
    await expect(modal.getByTestId('account-status-helper')).toHaveText(HELPER_INACTIVE)
    for (const gone of ['Mark as inactive', 'Activate account']) await expect(modal.getByText(gone)).toHaveCount(0)
    await closeModal(page)

    // A credit card keeps its statement line, once, with its wording.
    modal = await openModal(page, 'HSBC Red Mastercard')
    await expect(modal.getByText(STATEMENT_LINE, { exact: true })).toHaveCount(1)
    const statusBox = modal.getByRole('heading', { name: 'Status', exact: true }).locator('..')
    await expect(statusBox.getByText(/^(Active|Inactive)$/)).toHaveCount(0)
    await expect(statusBox.getByText(STATEMENT_LINE, { exact: true })).toHaveCount(1)
    await expect(switchOf(modal)).toHaveAttribute('aria-checked', 'true')

    // The form carries neither old text.
    await modal.getByRole('button', { name: 'Edit account', exact: true }).click()
    const form = page.locator('form')
    await expect(switchOf(form)).toBeVisible()
    for (const gone of ['Mark as inactive', 'Activate account']) await expect(page.getByText(gone)).toHaveCount(0)
  })

  test('flip saves once and moves card', async ({ page }) => {
    let active = true
    const puts: unknown[] = []
    let release: () => void = () => undefined
    let held: Promise<void> = Promise.resolve()
    await openAccounts(page, () => [{ ...payroll, is_active: active }, savings])
    await page.route(`**/api/v1/accounts/${payroll.id}`, async (route: Route) => {
      if (route.request().method() !== 'PUT') return route.fallback()
      puts.push(route.request().postDataJSON())
      await held
      active = !active
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ...payroll, is_active: active }) })
    })
    const modal = await openModal(page, 'BPI Payroll')
    const control = switchOf(modal)

    // Click, activated again (click, then Space) while the request is pending: one update, the old state shown.
    held = new Promise<void>((resolve) => {
      release = resolve
    })
    await control.click()
    await expect.poll(() => puts.length).toBe(1)
    await expect(control).toHaveAttribute('aria-disabled', 'true')
    // Playwright waits on a disabled control, so the second activation is forced through.
    await control.click({ force: true })
    await page.keyboard.press('Space')
    await expect(control).toHaveAttribute('aria-checked', 'true')
    await expect(modal.getByTestId('account-status-label')).toHaveText('Active')
    expect(puts, 'activations while pending send nothing').toHaveLength(1)
    release()
    await expect(control).toHaveAttribute('aria-checked', 'false')
    await expect(control).not.toHaveAttribute('aria-disabled', 'true')
    await expect(modal.getByTestId('account-status-label')).toHaveText('Inactive')
    await expect(modal.getByTestId('account-status-helper')).toHaveText(HELPER_INACTIVE)
    expect(puts).toEqual([{ is_active: false }])

    await closeModal(page)
    await expect(cardOf(page, 'BPI Payroll')).toHaveCount(0)
    await expect(toggle(page)).toHaveText(/Inactive accounts \(1\)/)
    await toggle(page).click()
    await expect(cardOf(page, 'BPI Payroll').getByTestId('account-status').locator('[data-status-word]')).toHaveText('Inactive')

    // Space, separately: one more update, back to active.
    held = Promise.resolve()
    await cardOf(page, 'BPI Payroll').getByTestId('account-name').click()
    // Tab from the link before the switch, so focus reaches it by keyboard.
    await modal.getByTestId('view-account-transactions').focus()
    await page.keyboard.press('Tab')
    await expect(switchOf(modal)).toBeFocused()
    await page.keyboard.press('Space')
    await expect(switchOf(modal)).toHaveAttribute('aria-checked', 'true')
    await expect(modal.getByTestId('account-status-label')).toHaveText('Active')
    expect(puts).toEqual([{ is_active: false }, { is_active: true }])
  })

  test('refused save keeps state', async ({ page }) => {
    const detail = 'Unlink the shared credit limit first'
    await openAccounts(page, () => [payroll, savings], [errorRoute('PUT', `/accounts/${payroll.id}`, 409, detail)])
    const modal = await openModal(page, 'BPI Payroll')
    await switchOf(modal).click()
    await expect(modal.getByRole('alert')).toHaveText(detail)
    await expect(switchOf(modal)).toHaveAttribute('aria-checked', 'true')
    await expect(modal.getByTestId('account-status-label')).toHaveText('Active')
    await closeModal(page)
    await expect(cardOf(page, 'BPI Payroll')).toBeVisible()
    await expect(page.getByTestId('accounts-inactive')).toHaveCount(0)
  })

  test('viewer sees state without switch', async ({ page }) => {
    await openAccounts(page, () => [payroll, adminOwned, adminCard, adminCardOff])
    let modal = await openModal(page, 'Jun savings')
    await expect(modal.getByTestId('account-status-label')).toHaveText('Active')
    await expect(modal.getByTestId('account-status-helper')).toHaveText(HELPER_ACTIVE)
    await expect(modal.getByRole('switch')).toHaveCount(0)
    await expect(modal.getByRole('button', { name: /Mark as inactive|Activate account/ })).toHaveCount(0)
    await closeModal(page)
    // A card the viewer cannot deactivate: the state as text, active and inactive, and its statement line once.
    modal = await openModal(page, 'Jun card')
    await expect(modal.getByTestId('account-status-label')).toHaveText('Active')
    await expect(modal.getByTestId('account-status-helper')).toHaveText(HELPER_ACTIVE)
    await expect(modal.getByRole('switch')).toHaveCount(0)
    await expect(modal.getByText(STATEMENT_LINE, { exact: true })).toHaveCount(1)
    await expect(modal.getByRole('heading', { name: 'Status', exact: true }).locator('..').getByText(/^(Active|Inactive)$/)).toHaveCount(0)
    await closeModal(page)
    await toggle(page).click()
    modal = await openModal(page, 'Jun old card')
    await expect(modal.getByTestId('account-status-label')).toHaveText('Inactive')
    await expect(modal.getByTestId('account-status-helper')).toHaveText(HELPER_INACTIVE)
    await expect(modal.getByRole('switch')).toHaveCount(0)
    await expect(modal.getByText(STATEMENT_LINE, { exact: true })).toHaveCount(1)
    await expect(modal.getByRole('heading', { name: 'Status', exact: true }).locator('..').getByText(/^(Active|Inactive)$/)).toHaveCount(0)
  })

  test('save for a closed modal leaves the open one alone', async ({ page }) => {
    let active = true
    let release: () => void = () => undefined
    const held = new Promise<void>((resolve) => {
      release = resolve
    })
    const puts: Record<number, unknown[]> = { [payroll.id]: [], [savings.id]: [] }
    await openAccounts(page, () => [{ ...payroll, is_active: active }, savings, oldPassbook], [
      { method: 'PUT', path: `/accounts/${savings.id}`, body: savings, respond: () => ({ ...savings, is_active: false }) },
    ])
    await page.route(`**/api/v1/accounts/${payroll.id}`, async (route: Route) => {
      if (route.request().method() !== 'PUT') return route.fallback()
      puts[payroll.id].push(route.request().postDataJSON())
      await held
      active = false
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ...payroll, is_active: false }) })
    })
    // Start a save on A, close its modal, open B before the save settles.
    const first = await openModal(page, 'BPI Payroll')
    await switchOf(first).click()
    await expect.poll(() => puts[payroll.id].length).toBe(1)
    await closeModal(page)
    const modal = await openModal(page, 'Metrobank Savings')
    // B's switch is not locked by A's save.
    await expect(switchOf(modal)).not.toHaveAttribute('aria-disabled', 'true')
    release()
    await expect(toggle(page)).toHaveText(/Inactive accounts \(2\)/)
    // A settled: B's modal still shows B, with B's state.
    await expect(modal.getByRole('heading', { level: 2, name: 'Metrobank Savings', exact: true })).toBeVisible()
    await expect(modal.getByRole('heading', { level: 2, name: 'BPI Payroll', exact: true })).toHaveCount(0)
    await expect(switchOf(modal)).toHaveAttribute('aria-checked', 'true')
    await expect(modal.getByTestId('account-status-label')).toHaveText('Active')
    // B's own switch works and sends its own update.
    await switchOf(modal).click()
    await expect(switchOf(modal)).toHaveAttribute('aria-checked', 'false')
    expect(puts[payroll.id]).toEqual([{ is_active: false }])
  })

  test('focus returns when the modal closes before the save settles', async ({ page }) => {
    let release: () => void = () => undefined
    const held = new Promise<void>((resolve) => {
      release = resolve
    })
    let seen = 0
    await openAccounts(page, () => [payroll, savings, oldPassbook])
    await page.route(`**/api/v1/accounts/${savings.id}`, async (route: Route) => {
      if (route.request().method() !== 'PUT') return route.fallback()
      seen += 1
      await held
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ...savings, is_active: false }) })
    })
    const modal = await openModal(page, 'Metrobank Savings')
    await switchOf(modal).click()
    await expect.poll(() => seen).toBe(1)
    await closeModal(page)
    release()
    await expect(toggle(page)).toHaveText(/Inactive accounts \(2\)/)
    await expect(toggle(page)).toBeFocused()
  })

  test('refusal for a closed modal does not show in the open one', async ({ page }) => {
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
    const first = await openModal(page, 'BPI Payroll')
    await switchOf(first).click()
    await expect.poll(() => seen).toBe(1)
    await closeModal(page)
    const modal = await openModal(page, 'Metrobank Savings')
    release()
    // The refusal settles while B is open: no alert in B, and A is back as it was.
    await expect.poll(() => page.evaluate(() => document.querySelectorAll('[data-testid="account-action-error"]').length)).toBe(0)
    await page.waitForTimeout(300)
    await expect(modal.getByRole('alert')).toHaveCount(0)
    await expect(modal.getByRole('heading', { level: 2, name: 'Metrobank Savings', exact: true })).toBeVisible()
    await expect(switchOf(modal)).not.toHaveAttribute('aria-disabled', 'true')
    await closeModal(page)
    await expect(cardOf(page, 'BPI Payroll')).toBeVisible()
  })

  test('edit form switch saves', async ({ page }) => {
    let active = true
    const mock = await openAccounts(page, () => [{ ...payroll, is_active: active }, savings], [
      { method: 'PUT', path: `/accounts/${payroll.id}`, body: payroll, respond: () => ({ ...payroll, is_active: (active = false) }) },
    ])
    const modal = await openModal(page, 'BPI Payroll')
    await modal.getByRole('button', { name: 'Edit account', exact: true }).click()
    const form = page.locator('form')
    const control = switchOf(form)
    await expect(control).toHaveAttribute('aria-checked', 'true')
    await expect(form.getByTestId('account-status-label')).toHaveText('Active')
    await expect(form.getByTestId('account-status-helper')).toHaveText(HELPER_ACTIVE)
    await control.click()
    await expect(control).toHaveAttribute('aria-checked', 'false')
    await expect(form.getByTestId('account-status-label')).toHaveText('Inactive')
    await expect(form.getByTestId('account-status-helper')).toHaveText(HELPER_INACTIVE)
    // Saved with the form, not before it.
    expect(mock.count('PUT', `/accounts/${payroll.id}`)).toBe(0)
    await form.getByRole('button', { name: 'Update account' }).click()
    await expect.poll(() => mock.bodies('PUT', `/accounts/${payroll.id}`)).toEqual([expect.objectContaining({ is_active: false })])
    // The form closes and the saved state moves the card into the drawer.
    await expect(page.locator('form')).toHaveCount(0)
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
    await expect(control).toHaveAttribute('aria-checked', 'true')
    await expect(form.getByTestId('account-status-label')).toHaveText('Active')
    await expect(form.getByTestId('account-status-helper')).toHaveText(HELPER_ACTIVE)
    for (const gone of ['Mark as inactive', 'Activate account']) await expect(page.getByText(gone)).toHaveCount(0)
    await form.getByPlaceholder('Enter account name').fill('New wallet')
    await page.getByRole('button', { name: 'Create account', exact: true }).click()
    await expect.poll(() => mock.bodies('POST', '/accounts/').length).toBe(1)
    expect(mock.bodies('POST', '/accounts/')[0]).toEqual(CREATE_PAYLOAD)
  })
})
