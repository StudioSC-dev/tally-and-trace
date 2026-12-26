// The parts of a phone's sheet (STU-998), and what moves them, read from the page's own list.
import type { Locator, Page } from '@playwright/test'

/** What stands at the edge: the panel with what is around it. */
export const frameOf = (panel: Locator): Locator => panel.locator('xpath=ancestor-or-self::*[parent::*[contains(@class, "min-h-full")]]')
export const headOf = (panel: Locator): Locator => panel.locator('.dialog-head')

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
