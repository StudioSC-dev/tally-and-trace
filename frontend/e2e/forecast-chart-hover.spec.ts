// STU-892: Home's small forecast chart is a picture, not a chart to read days in. Forecast's own chart is in
// `forecast-chart.spec.ts` (STU-991). The API is faked in the browser with the shared household fixture.
import { expect, test } from '@playwright/test'
import { household, mockHousehold } from './support/fixtures/household'

/** How long a page may take to first render. */
const READY_MS = 15_000

test('small chart on Home has no tooltip', async ({ page }) => {
  await mockHousehold(page, household)
  await page.goto('/')
  const chart = page.getByTestId('next-days-chart')
  await expect(chart.locator('.chart-line path')).toBeAttached({ timeout: READY_MS })
  await expect(page.getByTestId('forecast-chart')).toHaveCount(0)
  const box = await chart.boundingBox()
  if (!box) throw new Error('no small chart')
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
  await expect(page.getByRole('tooltip')).toHaveCount(0)
  await expect(page.getByTestId('day-line')).toHaveCount(0)
})
