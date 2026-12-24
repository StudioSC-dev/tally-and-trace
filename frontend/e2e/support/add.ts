// Add in the bar (STU-990): what opens the form for a new entry, on every page.
import type { Locator, Page } from '@playwright/test'

/** The Add of the bar on screen. Both bars are always in the page, so the other's is left out. */
export const addButton = (page: Page): Locator => page.locator('[data-add-entry]').filter({ visible: true })
