// A finger on a phone's sheet (STU-998), through the browser's own input, so that what the page does with it is what it
// does on a phone. Moves are read from the page's own list. `stopMoves` (moves.ts) keeps each at its first frame.
import type { Locator, Page } from '@playwright/test'

export interface Point {
  x: number
  y: number
}
/** Longer than a last movement counts for (src/utils/sheetDrag.ts), so that what is let go of has no speed. */
const PAUSE_MS = 120

/** Fingers on the screen, the first of them first. */
export async function fingers(page: Page) {
  const cdp = await page.context().newCDPSession(page)
  const send = (type: 'touchStart' | 'touchMove' | 'touchEnd' | 'touchCancel', points: Point[], first = 0) =>
    cdp.send('Input.dispatchTouchEvent', { type, touchPoints: points.map((point, i) => ({ ...point, id: first + i })) })
  let on: Point[] = []
  return {
    /** Another finger comes down. */
    down: async (at: Point): Promise<void> => {
      on = [...on, at]
      await send('touchStart', on)
    },
    /** One of them goes to a place, in steps. */
    to: async (at: Partial<Point>, nth = 0, steps = 5): Promise<void> => {
      const from = on[nth]
      const end = { ...from, ...at }
      for (let i = 1; i <= steps; i += 1) {
        on = on.map((point, n) => (n === nth ? { x: from.x + ((end.x - from.x) * i) / steps, y: from.y + ((end.y - from.y) * i) / steps } : point))
        await send('touchMove', on)
      }
    },
    /** Rests, and the last finger lets go. */
    up: async (): Promise<void> => {
      await page.waitForTimeout(PAUSE_MS)
      // The end names the finger that goes.
      const last = on.length - 1
      await send('touchEnd', on.slice(last), last)
      on = on.slice(0, last)
    },
    /** The phone takes the screen from them. */
    lost: async (): Promise<void> => {
      on = []
      await send('touchCancel', [])
    },
  }
}
export type Fingers = Awaited<ReturnType<typeof fingers>>

/** What stands at the edge: the panel with what is around it. */
export const frameOf = (panel: Locator): Locator => panel.locator('xpath=ancestor-or-self::*[parent::*[contains(@class, "min-h-full")]]')
export const headOf = (panel: Locator): Locator => panel.locator('.dialog-head')

/** Where a finger takes hold of the sheet: the middle of its handle. */
export const holdOf = (panel: Locator): Promise<Point> =>
  headOf(panel).locator('.sheet-handle').evaluate((el) => {
    const { left, top, width, height } = el.getBoundingClientRect()
    return { x: Math.round(left + width / 2), y: Math.round(top + height / 2) }
  })

/** Takes hold of the sheet and brings it `by` px down, or up. */
export async function pull(page: Page, panel: Locator, by: number): Promise<Fingers> {
  const finger = await fingers(page)
  const at = await holdOf(panel)
  await finger.down(at)
  await finger.to({ y: at.y + by })
  return finger
}

export interface SheetMove {
  /** The sheet, its dim or what fades with the entry form, or the same of the picture that a closed one leaves. */
  on: 'sheet' | 'dim' | 'fade' | 'picture' | 'picture dim' | 'other'
  ms: number
  easing: string
  frames: Record<string, string>[]
}

/** What a script moves now, in the order it began, the stopped ones included. */
export const sheetMoves = (page: Page): Promise<SheetMove[]> =>
  page.evaluate(() =>
    document
      .getAnimations()
      .filter((a) => !(a instanceof CSSAnimation) && !(a instanceof CSSTransition))
      .map((a) => {
        const effect = a.effect as KeyframeEffect
        const target = effect.target as HTMLElement
        return {
          on: target.matches('.sheet-frame') ? 'sheet' : target.matches('.sheet-overlay') ? 'dim' : target.matches('.sheet-overlay > .min-h-full') ? 'fade' : target.matches('[data-form-picture]') ? 'picture dim' : target.matches('[data-form-picture] > *') ? 'picture' : 'other',
          ms: Number(effect.getTiming().duration),
          easing: String(effect.getTiming().easing),
          frames: effect.getKeyframes().map((frame) => Object.fromEntries(Object.entries(frame).filter(([name]) => ['translate', 'opacity', 'backgroundColor'].includes(name)).map(([name, value]) => [name, String(value)]))),
        }
      }),
  )

/** How dark a dim is, of 1: the open window's, or the picture's. */
export const dimOf = (dim: Locator): Promise<number> =>
  dim.evaluate((el) => {
    const drawn = getComputedStyle(el).backgroundColor
    const alpha = /\/ ([\d.e-]+)\)$|rgba\(.*, ([\d.]+)\)$/.exec(drawn)
    return Number(alpha?.[1] ?? alpha?.[2] ?? 1)
  })
