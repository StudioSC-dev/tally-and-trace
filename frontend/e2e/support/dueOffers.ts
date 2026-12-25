// What each row of the due list offers (STU-993): on the row, in its menu, and in what a press on it opens.
import { expect } from '@playwright/test'
import type { Locator, Page } from '@playwright/test'
import { filterDue } from './transactions'
import type { DueFilter } from './transactions'

const DUE_TABS = ['due', 'not-posted', 'upcoming', 'subscriptions', 'installments'] as const

/** The names of what can be pressed inside `scope`, in reading order. */
export const pressable = (scope: Locator): Promise<string[]> =>
  scope.locator('button, a[href], [role="switch"], [role="checkbox"], [role="menuitem"]').filter({ visible: true }).evaluateAll((els) =>
    els.map((el) => (el.getAttribute('aria-label') ?? el.textContent ?? '').replace(/\s+/g, ' ').trim()))

export const showDue = async (page: Page, tab: DueFilter): Promise<Locator> => {
  await filterDue(page, tab)
  const panel = page.getByTestId(`due-panel-${tab}`)
  await expect(panel).toBeVisible()
  await page.waitForLoadState('networkidle')
  await expect(panel.getByTestId('due-rows-outline')).toHaveCount(0)
  return panel
}

export interface Offered {
  row: string[]
  menu: string[]
  inside: string[]
}

/** Everything a row of the list offers: on the row, in its menu where it has one, and in what a press on it opens. */
export async function offeredBy(page: Page, row: Locator): Promise<Offered> {
  const said: Offered = { row: await pressable(row), menu: [], inside: [] }
  const more = row.getByTestId('due-more')
  if ((await more.count()) > 0) {
    await more.click()
    said.menu = await page.getByRole('menuitem').allInnerTexts()
    await page.keyboard.press('Escape')
    await expect(page.getByRole('menu')).toHaveCount(0)
  }
  const opener = row.locator('button[data-row-title]')
  if ((await opener.count()) > 0) {
    await opener.click()
    const dialog = page.getByRole('dialog')
    await expect(dialog).toBeVisible()
    await page.waitForLoadState('networkidle')
    if ((await page.getByTestId('installment-review-title').count()) > 0) await expect(page.getByTestId('installment-review-submit')).toBeVisible()
    said.inside = await pressable(dialog)
    await page.keyboard.press('Escape')
    await expect(dialog).toHaveCount(0)
  }
  return said
}

/** The same for every row of every filter, by its name. */
export async function offeredByAll(page: Page): Promise<Record<string, Offered>> {
  const offered: Record<string, Offered> = {}
  for (const tab of DUE_TABS) {
    const rows = (await showDue(page, tab)).getByTestId('due-row')
    for (let i = 0; i < (await rows.count()); i += 1) offered[`${tab}: ${await rows.nth(i).getByTestId('due-name').innerText()}`] = await offeredBy(page, rows.nth(i))
  }
  return offered
}

/** The same for every row that "All recurring entries" shows, by its name. */
export async function offeredByEntries(page: Page): Promise<Record<string, Offered>> {
  const offered: Record<string, Offered> = {}
  const rows = page.locator('[data-testid^="kind-section-"]').getByTestId('due-row')
  await expect(rows.first()).toBeVisible()
  for (let i = 0; i < (await rows.count()); i += 1) offered[await rows.nth(i).getByTestId('due-name').innerText()] = await offeredBy(page, rows.nth(i))
  return offered
}
