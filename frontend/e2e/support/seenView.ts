// What is seen of the window, for a phone's keyboard over it (STU-996).
import type { Page } from '@playwright/test'

/** Puts a made-up `visualViewport` in, before the page loads, or none. `showing` then says what is seen of the window. */
export async function standInView(page: Page, view: { height: number; offsetTop: number } | null): Promise<(next: { height: number; offsetTop: number }) => Promise<void>> {
  await page.addInitScript((first) => {
    const made = first && Object.assign(new EventTarget(), { ...first, width: window.innerWidth, offsetLeft: 0, pageLeft: 0, pageTop: first.offsetTop, scale: 1 })
    Object.defineProperty(window, 'visualViewport', { configurable: true, get: () => made ?? undefined })
  }, view)
  return (next) =>
    page.evaluate((to) => {
      const seen = window.visualViewport as unknown as EventTarget & { height: number; offsetTop: number }
      const [resized, moved] = [seen.height !== to.height, seen.offsetTop !== to.offsetTop]
      Object.assign(seen, to)
      if (resized) seen.dispatchEvent(new Event('resize'))
      if (moved) seen.dispatchEvent(new Event('scroll'))
    }, next)
}
