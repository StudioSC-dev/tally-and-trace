import { expect } from '@playwright/test'
import type { Locator, Page } from '@playwright/test'
import type { Account } from '@tally-trace/shared'
import { accountDetailRoutes } from './fixtures/household'
import type { HouseholdData } from './fixtures/household'
import { queryRoute } from './mockApi'
import type { ApiRoute } from './mockApi'

/** What the page of each account in `current()` reads: the account as it is now, and a card with no statement. */
export const pagesOf = (data: HouseholdData, current: () => Account[]): ApiRoute[] =>
  current().flatMap((a) => [
    ...accountDetailRoutes({ ...data, accounts: current() }, a.id),
    queryRoute<Account>('GET', `/accounts/${a.id}`, () => current().find((c) => c.id === a.id) ?? a),
  ])

/** The account page's own menu, and a choice in it. */
export const actionsButton = (page: Page): Locator => page.getByTestId('account-actions')

/** Presses a choice in the menu of `button`. */
export async function choose(page: Page, button: Locator, choice: string): Promise<void> {
  await button.click()
  await page.getByRole('menuitem', { name: choice, exact: true }).click()
}

export const chooseAction = (page: Page, choice: string): Promise<void> => choose(page, actionsButton(page), choice)

/** The choices in the menu of `button`, which is then closed. */
export async function choicesIn(page: Page, button: Locator): Promise<string[]> {
  await button.click()
  await expect(page.getByRole('menu')).toBeVisible()
  const names = await page.getByRole('menuitem').allTextContents()
  await page.keyboard.press('Escape')
  await expect(page.getByRole('menu')).toHaveCount(0)
  return names
}

/** The Accounts list's card of an account, and the press that opens its page. */
export const accountCard = (scope: Page | Locator, name: string): Locator =>
  scope.locator(`[data-testid="account-card"]:has([data-testid="account-name"]:text-is("${name}"))`)

export async function openFromList(page: Page, name: string): Promise<void> {
  await accountCard(page, name).getByTestId('account-name').click()
  await expect(page.getByTestId('account-detail-title')).toHaveText(name)
}

/** Back to the list by the page's own link. */
export async function backToList(page: Page): Promise<void> {
  await page.getByTestId('account-detail-back').click()
  await expect(page.getByRole('heading', { level: 1, name: 'Accounts' })).toBeVisible()
}

/** The line of the statement that closes on `close`. */
export const statementLine = (page: Page, close: string): Locator => page.locator(`[data-testid="card-statement"][data-close="${close}"]`)

/** Opens that line in place and returns what it holds. */
export async function openStatement(page: Page, close: string): Promise<Locator> {
  const line = statementLine(page, close)
  if ((await line.locator('details').getAttribute('open')) === null) await line.locator('summary').click()
  const detail = line.getByTestId('statement-detail')
  await expect(detail).toBeVisible()
  return detail
}
