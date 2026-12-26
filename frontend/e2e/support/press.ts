// A press at a place of the screen, whatever is there when it comes (STU-996).
import type { Page } from '@playwright/test'

/** One whole press at a place, by mouse or finger. */
export async function pressAt(page: Page, way: 'mouse' | 'finger', { x, y }: { x: number; y: number }): Promise<void> {
  if (way === 'mouse') return page.mouse.click(x, y)
  const screen = await page.context().newCDPSession(page)
  await screen.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] })
  await screen.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
}

/**
 * Ends the time in which the next press counts as the second of a double one: after a form opened, a person's own press on
 * it comes later than a test's. A press of a key ends it. This one goes to no window, so none takes it for something done in it.
 */
export const endDoublePress = async (page: Page): Promise<void> => {
  await page.evaluate(() => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Shift' })))
}
