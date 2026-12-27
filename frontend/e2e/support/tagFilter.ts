// The tag filter (STU-1019) is in a Filters window: Activity's own, and one that Home, Accounts, Forecast and Plans'
// recurring list share. Tests choose a tag and read the chosen one here, so a new field changes only this file.
import { expect } from '@playwright/test'
import type { Locator, Page } from '@playwright/test'
import type { DialogRule } from './pageRules'

/** The page's Filters button, and its window. */
export const tagFilters = (page: Page): Locator => page.getByTestId('tag-filters-toggle').or(page.getByTestId('transactions-filters-toggle'))
export const tagWindow = (page: Page): Locator => page.getByTestId('tag-filter-window').or(page.getByTestId('transactions-filters'))
/** The field, which only an open window has. */
export const tagField = (page: Page): Locator => page.getByTestId('tag-filter')
/** The chip that says which tag is on. */
export const tagChip = (page: Page): Locator => page.getByTestId('tag-filter-chip')

export async function openTagFilter(page: Page): Promise<void> {
  await tagFilters(page).click()
  await expect(tagField(page)).toBeVisible()
}

export async function closeTagFilter(page: Page): Promise<void> {
  await tagWindow(page).getByRole('button', { name: 'Show results', exact: true }).click()
  await expect(tagWindow(page)).toHaveCount(0)
}

/** Chooses in the open window: a tag by its name, or null for all of them. */
export async function chooseTag(page: Page, name: string | null): Promise<void> {
  await tagField(page).selectOption({ label: name ?? 'All tags' })
}

/** The open field shows this tag, or all of them. */
export const showsTag = (page: Page, name: string | null): Promise<void> =>
  expect.poll(() => tagField(page).evaluate((field) => (field as HTMLSelectElement).selectedOptions[0]?.textContent ?? '')).toBe(name ?? 'All tags')

/** Opens Filters, chooses, and closes it. */
export async function pickTag(page: Page, name: string | null): Promise<void> {
  await openTagFilter(page)
  await chooseTag(page, name)
  await closeTagFilter(page)
}

/** The page is filtered by this tag, or by none, as its chip says. */
export const hasTag = (page: Page, name: string | null): Promise<void> => (name === null ? expect(tagChip(page)).toHaveCount(0) : expect(tagChip(page)).toHaveText(name))

/** What the open field offers: "All tags" and the tags in use, and the archived ones after them. */
export const offeredTags = (page: Page): Promise<{ active: string[]; archived: string[]; archivedLast: boolean }> =>
  tagField(page).evaluate((field) => {
    const names = (options: Iterable<Element>): string[] => [...options].map((o) => (o.textContent ?? '').trim())
    return {
      active: names(field.querySelectorAll(':scope > option')),
      archived: names(field.querySelectorAll(':scope > optgroup[label="Archived"] > option')),
      archivedLast: field.lastElementChild?.tagName === 'OPTGROUP',
    }
  })

/** The window of the four pages that share one, for the page rules. */
export const tagFilterRule = (open: (page: Page) => Promise<void>): DialogRule => ({
  name: 'Filters',
  open,
  show: openTagFilter,
  panel: tagWindow,
  close: closeTagFilter,
  form: { last: tagField, main: (page) => tagWindow(page).getByTestId('show-results') },
})
