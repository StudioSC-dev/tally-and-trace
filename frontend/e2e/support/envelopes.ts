// More budget envelopes than Plans asks for at once, answered a page at a time as the API does (STU-990).
import { expect } from '@playwright/test'
import type { Locator, Page } from '@playwright/test'
import type { Allocation } from '@tally-trace/shared'
import { household } from './fixtures/household'

const TOTAL = 35
/** How many Plans asks for at a time. */
const STEP = 10

const sample = household.allocations.find((a) => a.name === 'Dining out')
if (!sample) throw new Error('the fixture has no Dining out')
const envelopes: Allocation[] = Array.from({ length: TOTAL }, (_, i) => ({ ...sample, id: 700 + i, name: `Envelope ${String(i + 1).padStart(2, '0')}` }))

export interface Envelopes {
  /** What each request asked for, as `limit from offset`. The app's cache reads a page it still holds again by itself. */
  asked: string[]
  /** The ones that read the list again from its start. */
  reloads: () => string[]
  /** Holds the requests from now on until `release`. */
  hold: () => void
  release: () => void
  /** The next reload fails, for a passing reason. */
  failNext: () => void
}

/** Answers Plans' envelope list from these on. The page's other routes are the caller's. */
export async function mockEnvelopes(page: Page): Promise<Envelopes> {
  const asked: string[] = []
  let gate = Promise.resolve()
  let open: () => void = () => undefined
  let fail = false
  await page.route(
    (url) => url.pathname === '/api/v1/allocations/' && url.searchParams.get('ranked') === 'false',
    async (route) => {
      if (route.request().method() !== 'GET') return route.fallback()
      const query = new URL(route.request().url()).searchParams
      const [limit, offset] = [Number(query.get('limit')), Number(query.get('offset'))]
      asked.push(`${limit} from ${offset}`)
      const failing = fail && offset === 0
      if (failing) fail = false
      await gate
      if (failing) return route.fulfill({ status: 500, json: { detail: 'The server broke' } })
      return route.fulfill({ json: { items: envelopes.slice(offset, offset + limit), total: TOTAL, has_more: TOTAL > offset + limit } })
    },
  )
  return {
    asked,
    reloads: () => asked.filter((what) => what.endsWith(' from 0')),
    hold: () => {
      gate = new Promise((resolve) => (open = resolve))
    },
    release: () => open(),
    failNext: () => {
      fail = true
    },
  }
}

const cards = (page: Page): Locator => page.locator('#main-content article[data-allocation-id]')
/** The names on screen, sorted: each envelope once, none missing. */
const namesOf = async (page: Page): Promise<string[]> =>
  (await cards(page).evaluateAll((all) => all.map((card) => /Envelope \d\d/.exec(card.textContent ?? '')?.[0] ?? 'no name'))).sort()

/** The first `count` envelopes are listed, each once. */
export async function showsEnvelopes(page: Page, count: number, message?: string): Promise<void> {
  await expect.poll(() => namesOf(page), message).toEqual(envelopes.slice(0, count).map((a) => a.name))
}

/** Scrolls to the end of the list until `count` are listed. */
export async function loadEnvelopes(page: Page, count: number): Promise<void> {
  for (let listed = await cards(page).count(); listed < count; listed += STEP) {
    await page.evaluate(() => window.scrollTo({ top: document.documentElement.scrollHeight, behavior: 'instant' }))
    await expect(cards(page)).toHaveCount(Math.min(listed + STEP, TOTAL))
  }
  await showsEnvelopes(page, count)
}
