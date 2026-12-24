// Add in the bar (STU-990): what opens the form for a new entry, on every page.
import type { Locator, Page } from '@playwright/test'

/** The Add of the bar on screen. Both bars are always in the page, so the other's is left out. */
export const addButton = (page: Page): Locator => page.locator('[data-add-entry]').filter({ visible: true })

/** Puts what is moving at its end, so that what is measured next is in its place. A spinner has no end. */
export const endMoves = (page: Page): Promise<void> =>
  page.evaluate(() => {
    for (const animation of document.getAnimations()) if (animation.effect?.getComputedTiming().endTime !== Infinity) animation.finish()
  })
