// STU-895: the Accounts page moves inactive accounts out of their type groups into one closed "Inactive accounts (n)"
// drawer below the last section. The API is faked in the browser with the shared household fixture; there is no backend.
import { expect, test } from '@playwright/test'
import type { Locator, Page } from '@playwright/test'
import type { Account, CardStatements, HouseholdView, PaginatedResponse } from '@tally-trace/shared'
import { accountDetailRoutes, acct, cardStatements, editorPerms, household, housingLoan, loanScheduleRoute, mockHousehold, tripTag } from './support/fixtures/household'
import type { HouseholdData } from './support/fixtures/household'
import { addRoutes, apiRoute, errorRoute, queryRoute } from './support/mockApi'
import type { ApiMock, ApiRoute } from './support/mockApi'
import { trackOf } from './support/switch'

const READY_MS = 15_000

const payroll = acct({ id: 11, name: 'BPI Payroll', account_type: 'checking', balance: 84250.4 })
const savings = acct({ id: 12, name: 'Metrobank Savings', account_type: 'savings', balance: 212600, tags: [tripTag] })
const gcash = acct({ id: 13, name: 'GCash', account_type: 'e_wallet', balance: 3415.75 })
const hsbc = acct({ id: 15, name: 'HSBC Red Mastercard', account_type: 'credit', balance: -18742.3, credit_limit: 120000, billing_cycle_start: 20, days_until_due_date: 21 })
const joint = acct({ id: 16, name: 'BDO Joint household', account_type: 'checking', balance: 41200, my_role: 'editor', is_shared: null, owner_id: 2, owner_name: 'Jun R.', permissions: editorPerms })
const oldPassbook = acct({ id: 18, name: 'Old passbook', account_type: 'savings', balance: 0, is_active: false, tags: [tripTag] })
const oldWallet = acct({ id: 19, name: 'Old wallet', account_type: 'e_wallet', balance: 0, is_active: false })
const oldCash = acct({ id: 26, name: 'Old cash box', account_type: 'cash', balance: 0, is_active: false })
const oldLoan: Account = { ...housingLoan, name: 'Old loan', is_active: false }
const activeShared = acct({ id: 28, name: 'Active joint', account_type: 'checking', balance: 100, my_role: 'editor', is_shared: null, owner_id: 2, owner_name: 'Jun R.', permissions: editorPerms })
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
    // The API always serves the caller's own Household view, so the Household links exist with any accounts.
    apiRoute<HouseholdView[]>('GET', '/household/', [{ sharer_id: 1, sharer_name: 'Mara S.', is_self: true }]),
    ...(first.some((a) => a.account_type === 'loan') ? [loanScheduleRoute()] : []),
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
const toggle = (page: Page): Locator => page.getByRole('button', { name: /^Inactive accounts \(\d+\)$/ })
const toggleNamed = (page: Page, count: number): Locator => page.getByRole('button', { name: `Inactive accounts (${count})`, exact: true })
const drawerList = (page: Page): Locator => page.getByTestId('accounts-inactive-list')
const modalOf = (page: Page): Locator => page.locator('.modal-backdrop')

/** Flips an account's status from its open action modal. */
const flipStatus = async (modal: Locator, to: 'inactive' | 'active'): Promise<void> => {
  const control = modal.getByRole('switch', { name: 'Account active' })
  await expect(control).toBeChecked({ checked: to === 'inactive' })
  await trackOf(control).click()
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
    const list = [payroll, activeShared, oldShared, oldLoan, oldCard, oldCash, oldPassbook, oldWallet, hsbc]
    await openAccounts(page, () => list)
    // Found by role and exact name: six inactive accounts across both sections and every type.
    const button = toggleNamed(page, 6)
    await expect(button).toBeVisible()
    await expect(button).toHaveAttribute('aria-expanded', 'false')
    await expect(drawerList(page)).toHaveCount(0)
    for (const a of [oldPassbook, oldCard, oldWallet, oldCash, oldLoan, oldShared]) await expect(cardOf(page, a.name)).toHaveCount(0)
    // Below the last section, which here is the Shared one.
    await expect(page.getByTestId('accounts-section-shared')).toBeVisible()
    const last = await page.evaluate(() => {
      const drawer = document.querySelector('[data-testid="accounts-inactive"]')
      const sections = [...document.querySelectorAll('[data-testid^="accounts-section-"]')]
      return !!drawer && sections.length === 2 && sections.every((s) => !!(s.compareDocumentPosition(drawer) & Node.DOCUMENT_POSITION_FOLLOWING))
    })
    expect(last, 'the drawer follows every section').toBe(true)
    // Enter opens, Enter closes, Space opens again, with focus kept on the toggle.
    await button.focus()
    await page.keyboard.press('Enter')
    await expect(button).toHaveAttribute('aria-expanded', 'true')
    const listId = await drawerList(page).getAttribute('id')
    expect(listId).toBeTruthy()
    await expect(button).toHaveAttribute('aria-controls', listId ?? '')
    await page.keyboard.press('Enter')
    await expect(button).toHaveAttribute('aria-expanded', 'false')
    await expect(drawerList(page)).toHaveCount(0)
    await page.keyboard.press('Space')
    await expect(button).toHaveAttribute('aria-expanded', 'true')
    await expect(button).toBeFocused()
    // Debit, Credit, E-wallet, Cash, Loan, then Shared: type order, Individual before Shared.
    await expect.poll(() => cardIds(drawerList(page))).toEqual([oldPassbook.id, oldCard.id, oldWallet.id, oldCash.id, oldLoan.id, oldShared.id])
    for (const a of [oldPassbook, oldCard, oldWallet, oldCash, oldLoan, oldShared]) {
      const card = cardOf(drawerList(page), a.name)
      await expect(card, `${a.name} is visible in the drawer`).toBeVisible()
      await expect(card.getByTestId('account-status').locator('[data-status-word]')).toHaveText('Inactive')
    }
    await button.click()
    await expect(button).toHaveAttribute('aria-expanded', 'false')
    for (const a of [oldPassbook, oldShared]) await expect(cardOf(page, a.name)).toHaveCount(0)
    await button.click()
    await expect(cardOf(page, 'Old passbook')).toBeVisible()
    await page.reload()
    await expect(toggleNamed(page, 6)).toHaveAttribute('aria-expanded', 'false')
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
    // The card left for the closed drawer: focus goes to the drawer toggle.
    await expect(toggle(page)).toBeFocused()
    await toggle(page).click()
    await expect(cardOf(drawerList(page), 'Metrobank Savings')).toBeVisible()
    await cardOf(drawerList(page), 'Metrobank Savings').getByTestId('account-name').click()
    await flipStatus(modalOf(page), 'active')
    await modalOf(page).getByRole('button', { name: 'Close account actions modal' }).click()
    await expect(debit.getByRole('heading', { level: 3 })).toHaveText('Debit (2)')
    await expect(cardOf(debit, 'Metrobank Savings')).toBeVisible()
    await expect(page.getByTestId('accounts-inactive')).toHaveCount(0)
    // The card is back in its group: focus goes to its opener.
    await expect(cardOf(debit, 'Metrobank Savings').locator('[role="button"]').first()).toBeFocused()
    expect(mock.bodies('PUT', `/accounts/${savings.id}`)).toEqual([{ is_active: false }, { is_active: true }])
  })

  test('focus follows a moved card into an open drawer', async ({ page }) => {
    let active = true
    await openAccounts(page, () => [payroll, { ...savings, is_active: active }, oldPassbook], [
      { method: 'PUT', path: `/accounts/${savings.id}`, body: savings, respond: () => ({ ...savings, is_active: (active = !active) }) },
    ])
    await toggle(page).click()
    await cardOf(page.getByTestId('accounts-group-individual-debit'), 'Metrobank Savings').getByTestId('account-name').click()
    await flipStatus(modalOf(page), 'inactive')
    await modalOf(page).getByRole('button', { name: 'Close account actions modal' }).click()
    await expect(toggle(page)).toHaveText(/Inactive accounts \(2\)/)
    await expect(cardOf(drawerList(page), 'Metrobank Savings')).toBeVisible()
    await expect(cardOf(drawerList(page), 'Metrobank Savings').locator('[role="button"]').first()).toBeFocused()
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
    // The API serves the caller's own Household view even with no active account.
    await openAccounts(page, () => [oldPassbook, oldWallet, oldShared])
    await expect(toggle(page)).toHaveText(/Inactive accounts \(3\)/)
    await expect(page.getByTestId('household-links')).toBeVisible()
    await expect(page.getByTestId('household-link-1')).toHaveText('Your household')
    await expect(page.getByTestId('accounts-section-individual')).toHaveCount(0)
    await expect(page.getByTestId('accounts-section-shared')).toHaveCount(0)
    await expect(page.getByRole('heading', { level: 2, name: /^(Individual|Shared)/ })).toHaveCount(0)
    await expect(page.locator('[data-testid^="accounts-section-"]')).toHaveCount(0)
    await expect(page.locator('[data-testid^="accounts-group-"]')).toHaveCount(0)
    await expect(page.getByText('No accounts yet')).toHaveCount(0)
    await toggle(page).click()
    await expect.poll(() => cardIds(page.getByTestId('accounts-region'))).toEqual([oldPassbook.id, oldWallet.id, oldShared.id])
  })

  test('last active account deactivated leaves only the drawer', async ({ page }) => {
    let active = true
    await openAccounts(page, () => [{ ...payroll, is_active: active }, oldPassbook, oldShared], [
      { method: 'PUT', path: `/accounts/${payroll.id}`, body: payroll, respond: () => ({ ...payroll, is_active: (active = false) }) },
    ])
    await expect(page.getByTestId('accounts-section-individual')).toBeVisible()
    await expect(page.getByTestId('accounts-section-shared')).toBeVisible()
    await cardOf(page, 'BPI Payroll').getByTestId('account-name').click()
    await flipStatus(modalOf(page), 'inactive')
    await modalOf(page).getByRole('button', { name: 'Close account actions modal' }).click()
    // Same page, no reload: no section or heading is left, the drawer holds all three, the Household links stay.
    await expect(toggle(page)).toHaveText(/Inactive accounts \(3\)/)
    await expect(page.getByTestId('accounts-section-individual')).toHaveCount(0)
    await expect(page.getByTestId('accounts-section-shared')).toHaveCount(0)
    await expect(page.getByRole('heading', { level: 2, name: /^(Individual|Shared)/ })).toHaveCount(0)
    await expect(page.locator('[data-testid^="accounts-group-"]')).toHaveCount(0)
    await expect(page.getByTestId('household-links')).toBeVisible()
    await expect(page.getByTestId('household-link-1')).toHaveText('Your household')
    await toggle(page).click()
    await expect.poll(() => cardIds(drawerList(page))).toEqual([payroll.id, oldPassbook.id, oldShared.id])
  })

  test('focus is restored when the modal closes before the save settles', async ({ page }) => {
    let release: () => void = () => undefined
    const held = new Promise<void>((resolve) => {
      release = resolve
    })
    let seen = 0
    await openAccounts(page, () => [payroll, savings, oldPassbook])
    await page.route(`**/api/v1/accounts/${savings.id}`, async (route) => {
      if (route.request().method() !== 'PUT') return route.fallback()
      seen += 1
      await held
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ...savings, is_active: false }) })
    })
    await cardOf(page, 'Metrobank Savings').getByTestId('account-name').click()
    await flipStatus(modalOf(page), 'inactive')
    await expect.poll(() => seen).toBe(1)
    await modalOf(page).getByRole('button', { name: 'Close account actions modal' }).click()
    await expect(modalOf(page)).toHaveCount(0)
    release()
    // The card moved into the closed drawer after the modal had closed: focus goes to the drawer toggle.
    await expect(toggle(page)).toHaveText(/Inactive accounts \(2\)/)
    await expect(toggle(page)).toBeFocused()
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
