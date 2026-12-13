// STU-895: the Accounts page moves inactive accounts out of their type groups into one closed "Inactive accounts (n)"
// drawer below the last section. The API is faked in the browser with the shared household fixture; there is no backend.
import { expect, test } from '@playwright/test'
import type { Locator, Page } from '@playwright/test'
import type { Account, CardStatements, PaginatedResponse } from '@tally-trace/shared'
import { accountDetailRoutes, acct, cardStatements, editorPerms, household, mockHousehold, tripTag } from './support/fixtures/household'
import type { HouseholdData } from './support/fixtures/household'
import { addRoutes, apiRoute, errorRoute, queryRoute } from './support/mockApi'
import type { ApiMock, ApiRoute } from './support/mockApi'

const READY_MS = 15_000

const payroll = acct({ id: 11, name: 'BPI Payroll', account_type: 'checking', balance: 84250.4 })
const savings = acct({ id: 12, name: 'Metrobank Savings', account_type: 'savings', balance: 212600, tags: [tripTag] })
const gcash = acct({ id: 13, name: 'GCash', account_type: 'e_wallet', balance: 3415.75 })
const hsbc = acct({ id: 15, name: 'HSBC Red Mastercard', account_type: 'credit', balance: -18742.3, credit_limit: 120000, billing_cycle_start: 20, days_until_due_date: 21 })
const joint = acct({ id: 16, name: 'BDO Joint household', account_type: 'checking', balance: 41200, my_role: 'editor', is_shared: null, owner_id: 2, owner_name: 'Jun R.', permissions: editorPerms })
const oldPassbook = acct({ id: 18, name: 'Old passbook', account_type: 'savings', balance: 0, is_active: false, tags: [tripTag] })
const oldWallet = acct({ id: 19, name: 'Old wallet', account_type: 'e_wallet', balance: 0, is_active: false })
const oldCard = acct({ id: 20, name: 'Old card', account_type: 'credit', balance: 0, credit_limit: 50000, is_active: false })
const oldShared = acct({ id: 24, name: 'Old joint', account_type: 'checking', balance: 0, is_active: false, my_role: 'editor', is_shared: null, owner_id: 2, owner_name: 'Jun R.', permissions: editorPerms })
/** A card whose limit another card uses: the API refuses to deactivate it. */
const holder = acct({ id: 21, name: 'UnionBank Visa', account_type: 'credit', balance: -12000, credit_limit: 480000, billing_cycle_start: 5, days_until_due_date: 20 })
const member = acct({ id: 22, name: 'Amex Platinum', account_type: 'credit', balance: -2500, shares_limit_with_account_id: holder.id })

/** Signs in, fakes the API for the list `current()` returns and opens Accounts. */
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
    // A card's modal reads its credit detail and statements.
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

const cardIds = (scope: Locator): Promise<number[]> =>
  scope.locator('[data-testid="account-card"]').evaluateAll((els) => els.map((el) => Number(el.getAttribute('data-account-id'))))
const cardOf = (scope: Page | Locator, name: string): Locator =>
  scope.locator(`[data-testid="account-card"]:has([data-testid="account-name"]:text-is("${name}"))`)
const toggle = (page: Page): Locator => page.getByTestId('accounts-inactive-toggle')
const drawerList = (page: Page): Locator => page.getByTestId('accounts-inactive-list')
const modalOf = (page: Page): Locator => page.locator('.modal-backdrop')

/** Flips an account's status from its open action modal. */
const flipStatus = async (modal: Locator, to: 'inactive' | 'active'): Promise<void> => {
  await modal.getByRole('button', { name: to === 'inactive' ? 'Mark as inactive' : 'Activate account', exact: true }).click()
}

test.describe('Accounts inactive drawer', () => {
  test('inactive account leaves its group', async ({ page }) => {
    await openAccounts(page, () => [payroll, savings, oldPassbook, hsbc, joint])
    const individual = page.getByTestId('accounts-section-individual')
    await expect(page.getByTestId('accounts-group-individual-debit').getByRole('heading', { level: 3 })).toHaveText('Debit (2)')
    await expect(individual.getByRole('heading', { level: 2 })).toHaveText('Individual (3)')
    await expect(cardOf(page.getByTestId('accounts-group-individual-debit'), 'Old passbook')).toHaveCount(0)
    await expect(cardOf(page, 'Old passbook')).toHaveCount(0)
    await expect(page.getByTestId('accounts-section-shared').getByRole('heading', { level: 2 })).toHaveText('Shared (1)')
  })

  test('drawer opens and closes in page order', async ({ page }) => {
    await openAccounts(page, () => [payroll, oldShared, oldCard, oldPassbook, oldWallet, hsbc])
    await expect(toggle(page)).toHaveText(/Inactive accounts \(4\)/)
    await expect(toggle(page)).toHaveAttribute('aria-expanded', 'false')
    await expect(drawerList(page)).toHaveCount(0)
    await expect(cardOf(page, 'Old passbook')).toHaveCount(0)
    // Below the last section.
    const last = await page.evaluate(() => {
      const region = document.querySelector('[data-testid="accounts-region"]')
      const drawer = document.querySelector('[data-testid="accounts-inactive"]')
      const sections = [...document.querySelectorAll('[data-testid^="accounts-section-"]')]
      return !!region && !!drawer && sections.every((s) => !!(s.compareDocumentPosition(drawer) & Node.DOCUMENT_POSITION_FOLLOWING))
    })
    expect(last, 'the drawer follows every section').toBe(true)
    await toggle(page).click()
    await expect(toggle(page)).toHaveAttribute('aria-expanded', 'true')
    await expect(toggle(page)).toHaveAttribute('aria-controls', 'accounts-inactive-list')
    // Debit, Credit, E-wallet in type order, Individual before Shared.
    await expect.poll(() => cardIds(drawerList(page))).toEqual([oldPassbook.id, oldCard.id, oldWallet.id, oldShared.id])
    await expect(cardOf(drawerList(page), 'Old passbook').getByTestId('account-status').locator('[data-status-word]')).toHaveText('Inactive')
    await toggle(page).click()
    await expect(toggle(page)).toHaveAttribute('aria-expanded', 'false')
    await expect(cardOf(page, 'Old passbook')).toHaveCount(0)
    await toggle(page).click()
    await expect(cardOf(page, 'Old passbook')).toBeVisible()
    await page.reload()
    await expect(toggle(page)).toHaveAttribute('aria-expanded', 'false')
    await expect(cardOf(page, 'Old passbook')).toHaveCount(0)
  })

  test('no drawer without inactive accounts', async ({ page }) => {
    await openAccounts(page, () => [payroll, hsbc])
    await expect(page.getByTestId('account-card').first()).toBeVisible()
    await expect(page.getByTestId('accounts-inactive')).toHaveCount(0)
    await expect(page.getByText(/Inactive accounts/)).toHaveCount(0)
  })

  test('deactivate and activate move the card', async ({ page }) => {
    let active = true
    const mock = await openAccounts(page, () => [payroll, { ...savings, is_active: active }, hsbc], [
      { method: 'PUT', path: `/accounts/${savings.id}`, body: savings, respond: () => ({ ...savings, is_active: (active = !active) }) },
    ])
    const debit = page.getByTestId('accounts-group-individual-debit')
    await expect(debit.getByRole('heading', { level: 3 })).toHaveText('Debit (2)')
    await expect(page.getByTestId('accounts-inactive')).toHaveCount(0)
    await cardOf(debit, 'Metrobank Savings').getByTestId('account-name').click()
    await flipStatus(modalOf(page), 'inactive')
    await modalOf(page).getByRole('button', { name: 'Close account actions modal' }).click()
    await expect(debit.getByRole('heading', { level: 3 })).toHaveText('Debit (1)')
    await expect(page.getByTestId('accounts-section-individual').getByRole('heading', { level: 2 })).toHaveText('Individual (2)')
    await expect(toggle(page)).toHaveText(/Inactive accounts \(1\)/)
    await expect(cardOf(debit, 'Metrobank Savings')).toHaveCount(0)
    await toggle(page).click()
    await expect(cardOf(drawerList(page), 'Metrobank Savings')).toBeVisible()
    await cardOf(drawerList(page), 'Metrobank Savings').getByTestId('account-name').click()
    await flipStatus(modalOf(page), 'active')
    await modalOf(page).getByRole('button', { name: 'Close account actions modal' }).click()
    await expect(debit.getByRole('heading', { level: 3 })).toHaveText('Debit (2)')
    await expect(cardOf(debit, 'Metrobank Savings')).toBeVisible()
    await expect(page.getByTestId('accounts-inactive')).toHaveCount(0)
    expect(mock.bodies('PUT', `/accounts/${savings.id}`)).toEqual([{ is_active: false }, { is_active: true }])
  })

  test('last card of a group moves to drawer', async ({ page }) => {
    let active = true
    await openAccounts(page, () => [payroll, { ...gcash, is_active: active }], [
      { method: 'PUT', path: `/accounts/${gcash.id}`, body: gcash, respond: () => ({ ...gcash, is_active: (active = !active) }) },
    ])
    await expect(page.getByTestId('accounts-group-individual-e_wallet')).toBeVisible()
    await cardOf(page, 'GCash').getByTestId('account-name').click()
    await flipStatus(modalOf(page), 'inactive')
    await modalOf(page).getByRole('button', { name: 'Close account actions modal' }).click()
    await expect(page.getByTestId('accounts-group-individual-e_wallet')).toHaveCount(0)
    await expect(toggle(page)).toHaveText(/Inactive accounts \(1\)/)
    await toggle(page).click()
    await expect(cardOf(drawerList(page), 'GCash')).toBeVisible()
  })

  test('all inactive shows only the drawer', async ({ page }) => {
    await openAccounts(page, () => [oldPassbook, oldWallet])
    await expect(toggle(page)).toHaveText(/Inactive accounts \(2\)/)
    await expect(page.locator('[data-testid^="accounts-section-"]')).toHaveCount(0)
    await expect(page.locator('[data-testid^="accounts-group-"]')).toHaveCount(0)
    await expect(page.getByText('No accounts yet')).toHaveCount(0)
    await toggle(page).click()
    await expect.poll(() => cardIds(page.getByTestId('accounts-region'))).toEqual([oldPassbook.id, oldWallet.id])
  })

  test('tag filter narrows the drawer', async ({ page }) => {
    await openAccounts(page, () => [payroll, savings, oldPassbook, oldWallet])
    await expect(toggle(page)).toHaveText(/Inactive accounts \(2\)/)
    await page.getByLabel('Filter by tag').selectOption({ label: tripTag.name })
    await expect(toggle(page)).toHaveText(/Inactive accounts \(1\)/)
    await toggle(page).click()
    await expect.poll(() => cardIds(drawerList(page))).toEqual([oldPassbook.id])
    await expect(cardOf(page, 'Old wallet')).toHaveCount(0)
  })

  test('linked card refusal leaves it in credit', async ({ page }) => {
    const detail = 'Unlink the shared credit limit first'
    await openAccounts(page, () => [payroll, oldPassbook, holder, member], [errorRoute('PUT', `/accounts/${member.id}`, 409, detail)])
    const credit = page.getByTestId('accounts-group-individual-credit')
    await expect(toggle(page)).toHaveText(/Inactive accounts \(1\)/)
    await cardOf(credit, 'Amex Platinum').getByTestId('account-name').click()
    await flipStatus(modalOf(page), 'inactive')
    await expect(modalOf(page).getByRole('alert')).toHaveText(detail)
    await modalOf(page).getByRole('button', { name: 'Close account actions modal' }).click()
    await expect(cardOf(credit, 'Amex Platinum')).toBeVisible()
    await expect(credit.getByRole('heading', { level: 3 })).toHaveText('Credit (2)')
    await expect(toggle(page)).toHaveText(/Inactive accounts \(1\)/)
  })
})
