// STU-892: Home's forecast card is a picture, not a chart to read days in. Forecast's own chart is in
// `forecast-chart.spec.ts` (STU-991). The API is faked in the browser with the shared household fixture.
import { expect, test } from '@playwright/test'
import { household, mockHousehold } from './support/fixtures/household'

/** How long a page may take to first render. */
const READY_MS = 15_000

test('dashboard card has no tooltip', async ({ page }) => {
  await mockHousehold(page, household)
  await page.goto('/')
  const svg = page.locator('svg[role="img"][aria-label^="Projected running balance"]')
  await expect(svg).toBeVisible({ timeout: READY_MS })
  await expect(svg.locator('[tabindex]')).toHaveCount(0)
  await expect(page.getByTestId('forecast-chart')).toHaveCount(0)
  const box = await svg.boundingBox()
  if (!box) throw new Error('no compact chart')
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
  await expect(page.getByRole('tooltip')).toHaveCount(0)
  await expect(page.getByTestId('day-line')).toHaveCount(0)
})
