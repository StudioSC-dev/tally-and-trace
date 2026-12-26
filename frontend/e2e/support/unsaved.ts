// STU-998: the question that comes before what was changed in a window is lost, and a list of every question the page
// has shown, so that "no question" is said of the whole time and not of the moment a test looks.
import { expect } from '@playwright/test'
import type { Locator, Page } from '@playwright/test'

export const ASKS = 'Close without saving?'

/** The question that is open, whichever it is. */
export const question = (page: Page): Locator => page.getByRole('alertdialog')

/** Waits for the question, which has its words, its two buttons and the focus on the one that changes nothing. */
export async function asked(page: Page): Promise<void> {
  await expect(question(page)).toHaveCount(1)
  await expect(question(page).getByRole('heading')).toHaveText(ASKS)
  await expect(question(page).getByText("What you changed here isn't saved.", { exact: true })).toBeVisible()
  await expect(question(page).getByRole('button')).toHaveText(['Keep editing', 'Discard changes'])
  await expect(question(page).getByRole('button', { name: 'Keep editing' })).toBeFocused()
}

/** Answers it: the window and what was changed stay. */
export async function keepEditing(page: Page): Promise<void> {
  await question(page).getByRole('button', { name: 'Keep editing' }).click()
  await expect(question(page)).toHaveCount(0)
}

/** Answers it: what was changed goes, and what was asked for happens. */
export async function discard(page: Page): Promise<void> {
  await expect(question(page).getByRole('heading')).toHaveText(ASKS)
  await question(page).getByRole('button', { name: 'Discard changes' }).click()
  await expect(question(page)).toHaveCount(0)
}

interface Shown {
  title: string
  /** The address as it came up. */
  at: string
}

/** Notes every question the page shows, and where the page was. Before the page loads. What it returns gives those since the last call. */
export async function recordQuestions(page: Page): Promise<{ titles: () => Promise<string[]>; all: () => Promise<Shown[]> }> {
  await page.addInitScript(() => {
    const shown: Shown[] = []
    ;(window as unknown as { __questions: Shown[] }).__questions = shown
    const seen = new WeakSet<Element>()
    new MutationObserver(() => {
      for (const one of document.querySelectorAll('[role="alertdialog"]')) {
        if (seen.has(one)) continue
        seen.add(one)
        shown.push({ title: one.querySelector('h2')?.textContent ?? '', at: window.location.pathname + window.location.search })
      }
    }).observe(document, { childList: true, subtree: true })
  })
  const all = (): Promise<Shown[]> => page.evaluate(() => (window as unknown as { __questions: Shown[] }).__questions.splice(0))
  return { all, titles: async () => (await all()).map(({ title }) => title) }
}

/** What is sent that changes something, as `METHOD /path`: not what only asks what a change would do. */
export function watchWrites(page: Page): string[] {
  const sent: string[] = []
  page.on('request', (request) => {
    const { pathname } = new URL(request.url())
    if (request.postData()?.includes('"dry_run":true')) return
    if (request.method() !== 'GET' && pathname.startsWith('/api/v1/')) sent.push(`${request.method()} ${pathname.replace('/api/v1', '')}`)
  })
  return sent
}
