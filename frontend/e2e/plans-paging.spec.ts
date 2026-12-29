// STU-1039: the pages of the list Budgets and Savings read, asked for when the end of it comes into sight. The page's
// own IntersectionObserver is replaced, so each test decides what is reported and when. Every figure is made up.
import { expect, test } from '@playwright/test'
import type { Locator, Page } from '@playwright/test'
import type { Allocation } from '@tally-trace/shared'
import { chooseAccount } from './support/accountSelect'
import { addButton } from './support/add'
import { amountBox, descriptionBox, entryForm, saveButton } from './support/entryForm'
import { household, householdDialogRoutes, mockHousehold } from './support/fixtures/household'
import { addRoutes, apiRoute } from './support/mockApi'

test.use({ locale: 'en-US' })

const READY_MS = 15_000

const TABS = [
  { title: 'Budgets', tab: 'budgets', noun: 'budgets', own: 'Dining out', other: 'Emergency fund' },
  { title: 'Savings', tab: 'savings', noun: 'savings goals', own: 'Emergency fund', other: 'Dining out' },
] as const
type Tab = (typeof TABS)[number]

const sample = (name: string): Allocation => {
  const found = household.allocations.find((a) => a.name === name)
  if (!found) throw new Error(`the fixture has no ${name}`)
  return found
}
const named = (i: number): string => `Row ${String(i).padStart(2, '0')}`

/**
 * Three pages: 3 rows of the other tab's, then 25 of this tab's, sent last name first. The first one sent is paused,
 * so it is listed after the others.
 */
function pagedRows({ own, other }: Tab): Allocation[] {
  const others = Array.from({ length: 3 }, (_, i): Allocation => ({ ...sample(other), id: 900 + i, name: `Other ${i + 1}` }))
  const owns = Array.from({ length: 25 }, (_, i): Allocation => ({ ...sample(own), id: 700 + i, name: named(25 - i), is_active: i > 0 }))
  return [...others, ...owns]
}

/** The names listed once rows `from` to 25 are read: by name, the paused one last. */
const listed = (from: number): string[] => Array.from({ length: 26 - from }, (_, i) => named(from + i))
const FIRST_PAGE = listed(19)
const TWO_PAGES = listed(9)
const ALL_PAGES = listed(1)

interface Watched {
  observer: IntersectionObserver
  callback: IntersectionObserverCallback
  targets: Set<Element>
}
type Reporting = Window & {
  reportEnd: (inSight: boolean[]) => number
  /** Keeps an "in sight" report for the observers of now. Returns how many there are. */
  queueEnd: () => number
  /** Delivers what was kept, as a browser may after `disconnect()`. */
  deliverQueued: () => void
}

/** An observer that reports only what the test tells it to. */
async function ownObserver(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const live = new Set<Watched>()
    window.IntersectionObserver = class implements IntersectionObserver {
      readonly root = null
      readonly rootMargin = '0px'
      readonly thresholds = [0]
      private readonly watched: Watched
      constructor(callback: IntersectionObserverCallback) {
        this.watched = { observer: this, callback, targets: new Set() }
      }
      observe(target: Element) {
        this.watched.targets.add(target)
        live.add(this.watched)
      }
      unobserve(target: Element) {
        this.watched.targets.delete(target)
      }
      disconnect() {
        this.watched.targets.clear()
        live.delete(this.watched)
      }
      takeRecords(): IntersectionObserverEntry[] {
        return []
      }
    }
    /** One call for each observer of the end of the list now, holding one report for each of `inSight`, oldest first. */
    const calls = (inSight: boolean[]): (() => void)[] =>
      [...live].flatMap(({ observer, callback, targets }) =>
        [...targets]
          .filter((target) => target.matches('div.h-3'))
          .map((target) => {
            const entries = inSight.map((isIntersecting, i) => ({ isIntersecting, target, time: i }) as unknown as IntersectionObserverEntry)
            return () => callback(entries, observer)
          }),
      )
    let queued: (() => void)[] = []
    const reporting = window as unknown as Reporting
    reporting.reportEnd = (inSight) => {
      const now = calls(inSight)
      now.forEach((call) => call())
      return now.length
    }
    reporting.queueEnd = () => {
      queued = calls([true])
      return queued.length
    }
    reporting.deliverQueued = () => {
      queued.forEach((call) => call())
      queued = []
    }
  })
}

/** Two frames: the page has drawn what the last report set off. */
const drawn = (page: Page): Promise<void> =>
  page.evaluate(() => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))))

async function report(page: Page, ...inSight: boolean[]): Promise<void> {
  expect(await page.evaluate((reports) => (window as unknown as Reporting).reportEnd(reports), inSight), 'observers of the end of the list').toBe(1)
  await drawn(page)
}

interface Reads {
  /** What each request asked for, in order. */
  asked: string[]
  /** Holds the answers to the requests made from now on. Calling what it returns, or `release`, lets them go. */
  hold: () => () => void
  release: () => void
  /** The next further page fails. */
  failNext: () => void
  /** Answers from now on name one row differently, so a read that has landed can be seen. */
  rename: (from: string, to: string) => void
}

/** Two calls, each reporting the end in sight, with no chance for the page to redraw between them. */
async function reportTwiceAtOnce(page: Page): Promise<void> {
  const reached = await page.evaluate(() => {
    const { reportEnd } = window as unknown as Reporting
    return [reportEnd([true]), reportEnd([true])]
  })
  expect(reached, 'observers of the end of the list').toEqual([1, 1])
  await drawn(page)
}

/** Saves an entry from the bar, after which the list is read again from its start. */
async function saveEntry(page: Page): Promise<void> {
  await addButton(page).click()
  const form = entryForm(page)
  await amountBox(form).fill('350')
  await chooseAccount(form, 'account_id', 'BPI Payroll')
  await descriptionBox(form).fill('Water delivery')
  await saveButton(form).click()
  await expect(form).toHaveCount(0)
}

/** Opens the tab with its first page read. */
async function openTab(page: Page, of: Tab): Promise<Reads> {
  let all = pagedRows(of)
  const asked: string[] = []
  let gate = Promise.resolve()
  let open: () => void = () => undefined
  let fail = false
  await ownObserver(page)
  await mockHousehold(page, household)
  await addRoutes(page, [...householdDialogRoutes(household), apiRoute('POST', '/transactions/', household.transactions[0], 201)])
  await page.route((url) => url.pathname === '/api/v1/allocations/' && url.searchParams.get('ranked') === 'false', async (route) => {
    const url = new URL(route.request().url())
    const [limit, offset] = [Number(url.searchParams.get('limit')), Number(url.searchParams.get('offset'))]
    asked.push(url.search)
    const failing = fail && offset > 0
    if (failing) fail = false
    await gate
    if (failing) return route.fulfill({ status: 500, json: { detail: 'boom' } })
    await route.fulfill({ json: { items: all.slice(offset, offset + limit), total: all.length, has_more: all.length > offset + limit } })
  })
  await page.goto(`/allocations?tab=${of.tab}`)
  await expect(page.getByTestId('allocations-count')).toHaveText(`Showing 7 ${of.noun}`, { timeout: READY_MS })
  return {
    asked,
    hold: () => {
      gate = new Promise((resolve) => (open = resolve))
      return open
    },
    release: () => open(),
    failNext: () => {
      fail = true
    },
    rename: (from, to) => {
      all = all.map((row) => (row.name === from ? { ...row, name: to } : row))
    },
  }
}

const query = (limit: number, offset: number): string => `?ranked=false&limit=${limit}&offset=${offset}`
const FIRST = query(10, 0)
const SECOND = query(10, 10)
const THIRD = query(10, 20)

const rowNames = (page: Page, { tab }: Tab): Locator =>
  tab === 'budgets' ? page.getByTestId('budget-card').locator('[data-part="name"]') : page.getByTestId('other-goals').getByTestId('goal-name')
const scrollFor = (page: Page, { noun }: Tab): Locator => page.getByText(`Scroll for more ${noun}`, { exact: true })
const loading = (page: Page, { noun }: Tab): Locator => page.getByText(`Loading more ${noun}...`, { exact: true })
const count = (page: Page): Locator => page.getByTestId('allocations-count')

for (const of of TABS) {
  test.describe(of.title, () => {
    test('out then in reported together reads the next page once', async ({ page }) => {
      const reads = await openTab(page, of)
      await report(page, false, true)
      await expect(count(page)).toHaveText(`Showing 17 ${of.noun}`)
      await expect(rowNames(page, of)).toHaveText(TWO_PAGES)
      expect(reads.asked).toEqual([FIRST, SECOND])
    })

    test('in then out reported together reads nothing', async ({ page }) => {
      const reads = await openTab(page, of)
      reads.hold()
      await report(page, true, false)
      // A read would have changed the words by now.
      await expect(scrollFor(page, of)).toBeVisible()
      await expect(loading(page, of)).toHaveCount(0)
      expect(reads.asked).toEqual([FIRST])
      // The same observer is heard when it does report the end in sight.
      await report(page, true)
      await expect(loading(page, of)).toBeVisible()
      reads.release()
      await expect(rowNames(page, of)).toHaveText(TWO_PAGES)
      expect(reads.asked).toEqual([FIRST, SECOND])
    })

    test('repeated reports read each page once', async ({ page }) => {
      const reads = await openTab(page, of)
      for (const [shown, after] of [[17, TWO_PAGES], [25, ALL_PAGES]] as const) {
        reads.hold()
        await report(page, true)
        await report(page, true)
        await report(page, true, true)
        await report(page, false, true)
        reads.release()
        await expect(rowNames(page, of)).toHaveText(after)
        await expect(count(page)).toContainText(String(shown))
      }
      await report(page, true)
      await report(page, false, true)
      await expect(count(page)).toHaveText(`Showing 25 of 25 ${of.noun}`)
      await expect(rowNames(page, of)).toHaveText(ALL_PAGES)
      expect(reads.asked).toEqual([FIRST, SECOND, THIRD])
    })

    test('reports while a page is being read are ignored', async ({ page }) => {
      const reads = await openTab(page, of)
      reads.hold()
      await report(page, true)
      await expect(loading(page, of)).toBeVisible()
      await report(page, true)
      await report(page, false, true)
      await expect(loading(page, of)).toBeVisible()
      reads.release()
      await expect(count(page)).toHaveText(`Showing 17 ${of.noun}`)
      // Each row once: a second read of the page would list its rows twice.
      await expect(rowNames(page, of)).toHaveText(TWO_PAGES)
      expect(reads.asked).toEqual([FIRST, SECOND])
    })

    test('two reports in one task read the page once', async ({ page }) => {
      const reads = await openTab(page, of)
      reads.hold()
      await reportTwiceAtOnce(page)
      await expect(loading(page, of)).toBeVisible()
      reads.release()
      await expect(count(page)).toHaveText(`Showing 17 ${of.noun}`)
      // Each row once: two reads of one page share a request, and both would list its rows.
      await expect(rowNames(page, of)).toHaveText(TWO_PAGES)
      expect(reads.asked).toEqual([FIRST, SECOND])
    })

    test('a page dropped by a reset can be read again', async ({ page }) => {
      const reads = await openTab(page, of)
      const releaseDropped = reads.hold()
      await report(page, true)
      await expect(loading(page, of)).toBeVisible()
      const releaseReset = reads.hold()
      await saveEntry(page)
      await expect.poll(() => reads.asked).toEqual([FIRST, SECOND, FIRST])
      // The reset lands while the page it dropped is still out.
      reads.rename(named(19), `${named(19)} again`)
      releaseReset()
      await expect(rowNames(page, of).first()).toHaveText(`${named(19)} again`)
      const releaseNext = reads.hold()
      await report(page, true)
      await expect.poll(() => reads.asked).toEqual([FIRST, SECOND, FIRST, SECOND])
      // The dropped page arriving late changes nothing, and the newer read goes on.
      releaseDropped()
      await report(page, true)
      releaseNext()
      await expect(count(page)).toHaveText(`Showing 17 ${of.noun}`)
      await expect(rowNames(page, of)).toHaveText(TWO_PAGES.map((name) => (name === named(19) ? `${name} again` : name)))
      expect(reads.asked).toEqual([FIRST, SECOND, FIRST, SECOND])
    })

    test('a report queued before a reset asks for nothing', async ({ page }) => {
      const reads = await openTab(page, of)
      expect(await page.evaluate(() => (window as unknown as Reporting).queueEnd()), 'observers of the end of the list').toBe(1)
      reads.hold()
      await saveEntry(page)
      await expect.poll(() => reads.asked).toEqual([FIRST, FIRST])
      await page.evaluate(() => (window as unknown as Reporting).deliverQueued())
      await drawn(page)
      await expect(loading(page, of)).toHaveCount(0)
      expect(reads.asked).toEqual([FIRST, FIRST])
      reads.rename(named(19), `${named(19)} again`)
      reads.release()
      await expect(rowNames(page, of).first()).toHaveText(`${named(19)} again`)
      await report(page, true)
      await expect(count(page)).toHaveText(`Showing 17 ${of.noun}`)
      await expect(rowNames(page, of)).toHaveText(TWO_PAGES.map((name) => (name === named(19) ? `${name} again` : name)))
      expect(reads.asked).toEqual([FIRST, FIRST, SECOND])
    })

    test('reports while the list is read again are ignored', async ({ page }) => {
      const reads = await openTab(page, of)
      await report(page, true)
      await expect(rowNames(page, of)).toHaveText(TWO_PAGES)
      // Leaving and coming back keeps the rows on screen while the list is read again from its start.
      await page.getByRole('link', { name: 'Home', exact: true }).first().click()
      await expect(rowNames(page, of)).toHaveCount(0)
      reads.hold()
      await page.goBack()
      await expect.poll(() => reads.asked.length).toBe(3)
      await expect(rowNames(page, of)).toHaveText(TWO_PAGES)
      await report(page, true)
      await report(page, false, true)
      await expect(loading(page, of)).toHaveCount(0)
      expect(reads.asked).toEqual([FIRST, SECOND, query(20, 0)])
      reads.rename(named(9), `${named(9)} again`)
      reads.release()
      await expect(rowNames(page, of).first()).toHaveText(`${named(9)} again`)
      // Once it is in, the end asks for the next page again.
      await report(page, true)
      await expect(count(page)).toHaveText(`Showing 25 of 25 ${of.noun}`)
      expect(reads.asked).toEqual([FIRST, SECOND, query(20, 0), THIRD])
    })

    test('reports after a failed page are ignored until Retry', async ({ page }) => {
      const reads = await openTab(page, of)
      reads.failNext()
      await report(page, true)
      const failed = page.getByTestId('allocations-more-error')
      await expect(failed).toContainText(`Could not load more ${of.noun}.`)
      await report(page, true)
      await report(page, false, true)
      await expect(failed).toBeVisible()
      await expect(loading(page, of)).toHaveCount(0)
      expect(reads.asked).toEqual([FIRST, SECOND])
      await page.getByTestId('allocations-more-retry').click()
      await expect(rowNames(page, of)).toHaveText(TWO_PAGES)
      await report(page, true)
      await expect(rowNames(page, of)).toHaveText(ALL_PAGES)
      expect(reads.asked).toEqual([FIRST, SECOND, SECOND, THIRD])
    })

    test('paging keeps the requests, the words and the order of rows', async ({ page }) => {
      const reads = await openTab(page, of)
      await expect(rowNames(page, of)).toHaveText(FIRST_PAGE)
      await expect(scrollFor(page, of)).toBeVisible()
      reads.hold()
      await report(page, true)
      await expect(loading(page, of)).toBeVisible()
      await expect(scrollFor(page, of)).toHaveCount(0)
      reads.release()
      await expect(rowNames(page, of)).toHaveText(TWO_PAGES)
      await expect(count(page)).toHaveText(`Showing 17 ${of.noun}`)
      await expect(scrollFor(page, of)).toBeVisible()
      await report(page, true)
      await expect(rowNames(page, of)).toHaveText(ALL_PAGES)
      await expect(count(page)).toHaveText(`Showing 25 of 25 ${of.noun}`)
      await expect(page.getByText(/End of|Scroll for more|Loading more/)).toHaveCount(0)
      expect(reads.asked).toEqual([FIRST, SECOND, THIRD])
    })
  })
}
