import type { Page } from '@playwright/test'

/** A move begun by a script and stopped at its first frame, so that a test can look at it, however fast the machine is. */
export interface Move {
  /** What it is on: a goal's row by its name, a budget's card or a part of it, or the element's tag. */
  on: string
  duration: number
  easing: string
  frames: Record<string, string>[]
}
type WithMoves = Window & { __moves: Animation[] }

/** Runs in the page: every move a script begins from then on stays at its first frame. */
function stopEach(): void {
  const all: Animation[] = []
  ;(window as unknown as WithMoves).__moves = all
  const animate = Element.prototype.animate
  Element.prototype.animate = function (...args) {
    const made = animate.apply(this, args)
    made.pause()
    all.push(made)
    return made
  }
}

/** Call it before the page opens: every move a script begins from then on stays at its first frame. */
export const stopMoves = async (page: Page): Promise<void> => void (await page.addInitScript(stopEach))
/** The same from now on, for a page that is open. */
export const stopMovesNow = (page: Page): Promise<void> => page.evaluate(stopEach)

/** The moves under way, those stopped included. One that was cancelled or finished is gone. */
export const movesOf = (page: Page): Promise<Move[]> =>
  page.evaluate(() =>
    (window as unknown as WithMoves).__moves
      .filter((move) => move.playState === 'paused')
      .map((move) => {
        const effect = move.effect as KeyframeEffect
        const target = effect.target as HTMLElement
        const row = target.matches('[data-goal-id]') ? target.querySelector('[data-testid="goal-name"]')?.textContent : null
        return {
          on: row ?? target.dataset.part ?? target.dataset.testid ?? target.tagName.toLowerCase(),
          duration: Number(effect.getTiming().duration),
          easing: String(effect.getTiming().easing),
          frames: effect.getKeyframes().map((frame) => Object.fromEntries(Object.entries(frame).filter(([name]) => !['offset', 'computedOffset', 'easing', 'composite'].includes(name)).map(([name, value]) => [name, String(value)]))),
        }
      }),
  )

/** Puts every move under way `ms` into its time. */
export const seekMoves = (page: Page, ms: number): Promise<void> =>
  page.evaluate((at) => {
    for (const move of (window as unknown as WithMoves).__moves) if (move.playState === 'paused') move.currentTime = at
  }, ms)

/** Ends every move under way. */
export const endMoves = (page: Page): Promise<void> =>
  page.evaluate(() => {
    for (const move of (window as unknown as WithMoves).__moves) if (move.playState === 'paused') move.finish()
  })
