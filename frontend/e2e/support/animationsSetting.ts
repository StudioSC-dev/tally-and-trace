import type { Page } from '@playwright/test'

/**
 * Takes the Animations card (STU-1004) off Settings, for a comparison with a record of the page from before it had one:
 * the rest must be as recorded, in the same place.
 */
export const withoutAnimationsCard = (page: Page): Promise<void> => page.getByTestId('animations-settings').evaluate((card) => card.remove())
