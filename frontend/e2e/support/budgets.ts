import { expect } from '@playwright/test'
import type { Locator, Page } from '@playwright/test'

/** The card of the budget named `name`, on the Budgets tab of Plans. */
export const budgetCard = (page: Page, name: string): Locator =>
  page.getByTestId('budget-card').filter({ has: page.getByRole('heading', { name, exact: true }) })

/** The button that opens and closes a budget's card: its name, which lies over the head of the card. */
export const budgetOpener = (card: Locator): Locator => card.locator('button[aria-expanded]')

/** Opens a budget's card unless it is open. */
export async function openBudget(page: Page, name: string): Promise<Locator> {
  const card = budgetCard(page, name)
  await expect(card).toHaveCount(1)
  if ((await budgetOpener(card).getAttribute('aria-expanded')) !== 'true') await budgetOpener(card).click()
  await expect(budgetOpener(card)).toHaveAttribute('aria-expanded', 'true')
  return card
}

/** A savings goal's row on the Savings tab of Plans, in the order or in the list below it. */
export const goalRow = (page: Page, name: string): Locator =>
  page.locator('[data-testid="ranked-goal"], [data-testid="other-goal"]').filter({ has: page.getByTestId('goal-name').getByText(name, { exact: true }) })

/** Presses a goal's name and returns its actions. */
export async function openGoal(page: Page, name: string): Promise<Locator> {
  await goalRow(page, name).getByTestId('goal-name').click()
  const actions = page.getByTestId('goal-actions')
  await expect(actions).toBeVisible()
  return actions
}
