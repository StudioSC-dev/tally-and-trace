import { expect } from '@playwright/test'
import type { Locator, Page } from '@playwright/test'
import { endDoublePress } from './press'
import { chooseIn, rowsOf, valueOf, wordsOf } from './select'

/** Where the due list is (STU-993): the top of Plans' Recurring tab. */
export const DUE_URL = '/allocations?tab=recurring'

/** Goes to the due list's page and waits for its heading. */
export async function gotoDue(page: Page): Promise<void> {
  await page.goto(DUE_URL)
  await expect(page.getByRole('heading', { level: 1, name: 'Plans' })).toBeVisible({ timeout: 15_000 })
}

/** The due list's filters: tabs from 768 px, a picker on a phone. */
export type DueFilter = 'due' | 'not-posted' | 'upcoming' | 'subscriptions' | 'installments'
const FILTER_VALUES: Record<DueFilter, string> = { due: 'due', 'not-posted': 'not_posted', upcoming: 'upcoming', subscriptions: 'subscriptions', installments: 'installments' }

/** Whether the page is drawn for a phone, where the due list's filter is a picker and its rows have one icon button. */
export const onPhone = (page: Page): boolean => (page.viewportSize()?.width ?? 1280) < 768

/** Shows one filter of the due list, by its tab or, on a phone, in its picker. */
export async function filterDue(page: Page, filter: DueFilter): Promise<void> {
  if (onPhone(page)) await chooseIn(page.getByTestId('due-filter'), FILTER_VALUES[filter])
  else await page.getByTestId(`due-tab-${filter}`).click()
  await expect(page.getByTestId(`due-panel-${filter}`)).toBeVisible()
}

/** How many one filter of the due list says it has: its tab's badge, or on a phone its line in the picker. */
export async function dueCount(page: Page, filter: DueFilter): Promise<string> {
  if (!onPhone(page)) return ((await page.getByTestId(`due-tab-${filter}`).locator('.badge').textContent()) ?? '').trim()
  const field = page.getByTestId('due-filter')
  if ((await valueOf(field)) === FILTER_VALUES[filter]) return wordsOf(field)
  return (await rowsOf(field)).find((row) => row.value === FILTER_VALUES[filter])?.words ?? ''
}

/** Waits for the due list, going to Plans by its tab in the bar first when another page is open. The list is always open (STU-993). */
export async function expandDue(page: Page): Promise<void> {
  if (new URL(page.url()).pathname !== '/allocations') {
    await page.locator('nav').getByRole('link', { name: 'Plans', exact: true }).filter({ visible: true }).first().click()
    await expect(page.getByRole('heading', { level: 1, name: 'Plans' })).toBeVisible({ timeout: 15_000 })
  }
  await expect(page.getByTestId(onPhone(page) ? 'due-filter' : 'due-tabs')).toBeVisible({ timeout: 15_000 })
}

/** Opens Activity's Filters window (STU-996), which holds the filters and the Date range line. */
export async function openTransactionFilters(page: Page): Promise<void> {
  const toggle = page.getByTestId('transactions-filters-toggle')
  if ((await toggle.getAttribute('aria-expanded')) === 'false') {
    await toggle.click()
    await page.mouse.move(0, 0)
  }
  await expect(toggle).toHaveAttribute('aria-expanded', 'true')
  await expect(page.getByTestId('transactions-filters')).toBeVisible()
}

/** Closes it, which leaves the choices as they are. */
export async function closeTransactionFilters(page: Page): Promise<void> {
  await page.getByTestId('show-results').click()
  await expect(page.getByTestId('transactions-filters')).toHaveCount(0)
}

/** One of a row's other actions, once the row is open: in its details, or for an installment to review in the review. */
export const actionInside = (page: Page, testId: string): Locator => page.getByTestId(`due-details-${testId}`).or(page.getByTestId(`due-review-${testId}`))

/** Presses one of the row's actions: its main button, or for any other the one that opening the row shows. */
export async function pressRowAction(row: Locator, testId: string): Promise<void> {
  const main = row.locator('[data-due-main]')
  await expect(main).toBeVisible()
  if ((await main.getAttribute('data-testid')) === testId) await main.click()
  else {
    await row.getByTestId('due-name').click()
    await actionInside(row.page(), testId).click()
  }
  await endDoublePress(row.page())
}

/** Opens a row's details by its name. */
export async function openDetails(row: Locator): Promise<Locator> {
  await row.getByTestId('due-name').click()
  const details = row.page().getByTestId('due-details')
  await expect(details).toBeVisible()
  await endDoublePress(row.page())
  return details
}

/** The rows of "All recurring entries", under their groups (STU-993). */
export const entryRows = (page: Page): Locator => page.locator('[data-testid^="kind-section-"]').getByTestId('due-row')

/** One of them, by its entry's name. */
export const entryRow = (page: Page, name: string): Locator => entryRows(page).filter({ has: page.getByText(name, { exact: true }) })

/** Opens an entry's form from its row's details. */
export async function editEntry(page: Page, name: string): Promise<void> {
  await (await openDetails(entryRow(page, name))).getByRole('button', { name: 'Edit recurring entry', exact: true }).click()
}

/** What a row's menu can hold. On a phone, which has no menu, the same choices are inside the row. */
export type MoreChoice = 'Change amount or account' | 'Change date' | 'Edit recurring entry'
const MORE_IDS: Record<MoreChoice, string> = { 'Change amount or account': 'change-amount', 'Change date': 'change-date', 'Edit recurring entry': 'edit-entry' }

/** Picks one of the row's further choices. */
export async function chooseFromRow(row: Locator, choice: MoreChoice): Promise<void> {
  const page = row.page()
  if (onPhone(page)) {
    await row.getByTestId('due-name').click()
    await actionInside(page, MORE_IDS[choice]).click()
  } else {
    await row.getByTestId('due-more').click()
    await page.getByRole('menuitem', { name: choice, exact: true }).click()
  }
  await endDoublePress(page)
}

/** A due statement's logo (STU-993) stands after its date, on the same line. The row is named after the card, so no name follows it. */
export async function expectDueLogo(row: Locator, logo: Locator): Promise<void> {
  const [mark, date] = [await logo.boundingBox(), await row.getByTestId('due-date').boundingBox()]
  if (!mark || !date) throw new Error('the logo or the date is not laid out')
  const gap = mark.x - (date.x + date.width)
  expect(gap, 'the logo is after the date').toBeGreaterThan(0)
  expect(gap, 'and next to it').toBeLessThanOrEqual(24)
  expect(mark.y < date.y + date.height && date.y < mark.y + mark.height, 'on one line').toBe(true)
  await expect(row.getByTestId('due-account'), "the card's name is not said twice").toHaveCount(0)
}

/** An entry's details, on whichever page it was opened (STU-996). Its title is the entry's name. */
export const detailsWindow = (page: Page): Locator => page.getByTestId('transaction-details-overlay')

/**
 * Presses a button of the details that is sent at once. It takes no press by mouse or finger until a double press's time
 * after the window opened (secondPress.ts), so this waits that long first. So does any button of a phone's sheet that comes
 * up right where the press was that opened it (doublePress.ts).
 */
export async function pressAtOnce(button: Locator): Promise<void> {
  await pastDouble(button)
  await button.click()
}
/** Waits until a press on what has just come isn't the second of a double one. */
export async function pastDouble(control: Locator): Promise<void> {
  await control.waitFor()
  await control.page().evaluate(() => new Promise((done) => setTimeout(done, 510)))
}
