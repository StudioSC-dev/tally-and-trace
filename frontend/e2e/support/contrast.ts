import type { Locator } from '@playwright/test'

/** WCAG contrast of two opaque `rgb(r, g, b)` colours, as getComputedStyle reports them. */
export function contrast(a: string, b: string): number {
  const luminance = (colour: string): number => {
    const m = /^rgb\((\d+), (\d+), (\d+)\)$/.exec(colour)
    if (!m) throw new Error(`not an opaque colour: ${colour}`)
    const [r, g, b2] = m.slice(1).map((n) => {
      const c = Number(n) / 255
      return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
    })
    return 0.2126 * r + 0.7152 * g + 0.0722 * b2
  }
  const [lo, hi] = [luminance(a), luminance(b)].sort((x, y) => x - y)
  return (hi + 0.05) / (lo + 0.05)
}

/** What makes `row` see-through: its own parts and everything it lies in, but for an icon's own strokes. */
export const fadedOver = (row: Locator): Promise<string[]> =>
  row.evaluate((el) => {
    const around: Element[] = []
    for (let up: Element | null = el; up; up = up.parentElement) around.push(up)
    return [...around, ...el.querySelectorAll('*:not(svg *)')].filter((e) => getComputedStyle(e).opacity !== '1').map((e) => `${e.tagName} ${e.className}`)
  })

/** Each text of `row` that is drawn, with its colour and the one behind it, both as `rgb()`. */
export const colouredTexts = (row: Locator): Promise<{ text: string; colour: string; behind: string }[]> =>
  row.evaluate((el) => {
    const ctx = document.createElement('canvas').getContext('2d', { willReadFrequently: true })!
    // Fills are laid on each other as the page does, from the furthest one that lets nothing through.
    const paint = (colours: string[]): string => {
      ctx.clearRect(0, 0, 1, 1)
      for (const colour of colours) {
        ctx.fillStyle = colour
        ctx.fillRect(0, 0, 1, 1)
      }
      const [r, g, b] = ctx.getImageData(0, 0, 1, 1).data
      return `rgb(${r}, ${g}, ${b})`
    }
    return [...el.querySelectorAll('*')]
      .filter((e) => e.checkVisibility({ checkVisibilityCSS: true }) && [...e.childNodes].some((n) => n.nodeType === Node.TEXT_NODE && n.textContent?.trim()))
      .map((e) => {
        const fills: string[] = []
        for (let up: Element | null = e; up; up = up.parentElement) fills.unshift(getComputedStyle(up).backgroundColor)
        const behind = paint(fills)
        return { text: (e.textContent ?? '').trim(), colour: paint([behind, getComputedStyle(e).color]), behind }
      })
  })
