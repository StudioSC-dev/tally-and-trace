// STU-971: going back returns you to where you were. The address holds each page's choices, and positions and last
// views are remembered for the signed-in visit. The API is faked in the browser with the shared household fixture.
import { expect, test } from '@playwright/test'
import type { Locator, Page } from '@playwright/test'
import type { BudgetEntry, CashflowTimeline, FullBudgetEntry, FullTransaction, HouseholdView, PaginatedResponse, ScheduledList, Tag, Transaction, WishlistItem } from '@tally-trace/shared'
import { accountTrigger, chooseAccount } from './support/accountSelect'
import { bill, expense, holdReads, rowById, withBills, withRows } from './support/activity'
import { addButton } from './support/add'
import { loadEnvelopes, mockEnvelopes, showsEnvelopes } from './support/envelopes'
import {
  HOUSEHOLD_NOW,
  household,
  householdRoutes,
  householdViewRoutes,
  householdWishlist,
  householdWishlistRoutes,
  mockHousehold,
  withMainAccount,
  withOnlyUpcoming,
} from './support/fixtures/household'
import { addRoutes, apiRoute, errorRoute, meRoute, mockApi, queryRoute } from './support/mockApi'
import type { ApiRoute } from './support/mockApi'
import { timelineRoute } from './support/forecast'
import { closeTransactionFilters, expandDue, filterDue, onPhone, openTransactionFilters } from './support/transactions'
import type { DueFilter } from './support/transactions'
import { avatarButton } from './support/avatarMenu'
import { slowReplies } from './support/saves'
import { descriptionBox } from './support/entryForm'
import { discard } from './support/unsaved'

const READY_MS = 15_000
const SHARER = household.user.id
const OTHER_SHARER = 99
const TAG = household.tags[0] as Tag
const ACCOUNT_ID = 11
const EDITABLE: FullTransaction['permissions'] = { can_post: true, can_edit: true, can_delete: true, can_revert: false, can_tag: true }

const twoHouseholds = (): ApiRoute[] => {
  const views: HouseholdView[] = [
    { sharer_id: SHARER, sharer_name: 'Mara S.', is_self: true },
    { sharer_id: OTHER_SHARER, sharer_name: 'Jun R.', is_self: false },
  ]
  const own = householdViewRoutes(household)
  const theirs = own
    .filter((route) => route.path.startsWith(`/household/${SHARER}/`))
    .map((route) => ({ ...route, path: route.path.replace(`/household/${SHARER}/`, `/household/${OTHER_SHARER}/`) }))
  return [...own, apiRoute<HouseholdView[]>('GET', '/household/', views), ...theirs]
}

// The shared fakes refuse queries they do not model; these pages send search and filter ones, checked on the request.
const listRoutes = (): ApiRoute[] => [
  queryRoute<PaginatedResponse<Transaction>>('GET', '/transactions/', () => ({
    items: household.transactions,
    total: household.transactions.length,
    has_more: false,
    skip: 0,
    limit: 100,
  })),
  queryRoute<ScheduledList>('GET', '/transactions/scheduled', () => ({ items: [], has_more: false, next_cursor: null }) as unknown as ScheduledList),
  queryRoute<PaginatedResponse<BudgetEntry>>('GET', '/budget-entries/', () => ({
    items: household.entries,
    total: household.entries.length,
    has_more: false,
    skip: 0,
    limit: 200,
  })),
]

const extraRoutes = (): ApiRoute[] => [...twoHouseholds(), ...householdWishlistRoutes(), ...listRoutes()]

/** Recurring entries that differ by search text, account, status and tag, so each filter leaves its own set of rows. */
function filteredRecurring(): { entries: BudgetEntry[]; route: ApiRoute } {
  const named = (name: string) => household.entries.find((e) => e.view === 'full' && e.name === name) as FullBudgetEntry
  const rent = named('Rent')
  const stream = named('Netflix Standard')
  const joint = named('Palengke run')
  const entries = [
    { ...rent, id: 9201, name: 'Studio rent' },
    { ...rent, id: 9202, name: 'Garage rent', tags: [] },
    { ...rent, id: 9203, name: 'Storage rent', is_active: false },
    { ...rent, id: 9204, name: 'Parking rent', account_id: joint.account_id },
    { ...rent, id: 9205, name: 'Water bill' },
    { ...stream, id: 9206, name: 'Music plan', is_active: false },
    { ...stream, id: 9207, name: 'Video plan' },
    { ...stream, id: 9208, name: 'News plan', is_active: false, account_id: rent.account_id },
  ] as BudgetEntry[]
  const route = queryRoute<PaginatedResponse<BudgetEntry>>('GET', '/budget-entries/', (q) => {
    const tag = q.get('tag')
    const items = entries.filter((e) => tag === null || (e.tags ?? []).some((t) => String(t.id) === tag))
    return { items, total: items.length, has_more: false, skip: 0, limit: 200 }
  })
  return { entries, route }
}

const EVERY_BILL = ['Studio rent', 'Garage rent', 'Storage rent', 'Parking rent', 'Water bill']
const EVERY_SUBSCRIPTION = ['Music plan', 'Video plan', 'News plan']

/** The group lists exactly these entries; none means no group. */
async function showsRows(page: Page, group: 'bills' | 'subscriptions', names: string[]): Promise<void> {
  const rows = page.getByTestId(`kind-section-${group}`).getByTestId('due-row')
  await expect(rows).toHaveCount(names.length)
  for (const name of names) await expect(rows.filter({ has: page.getByText(name, { exact: true }) })).toHaveCount(1)
}

/** A household with a main account, whose Forecast is that account's when asked for. */
async function withPinnedForecast(page: Page): Promise<void> {
  await mockHousehold(page, withMainAccount(household))
  await addRoutes(page, [
    timelineRoute((q) =>
      q.has('account_id')
        ? { ...household.timeline, account: { account_id: ACCOUNT_ID, account_name: 'BPI Payroll' } as CashflowTimeline['account'] }
        : household.timeline,
    ),
  ])
}

async function open(page: Page, path: string, extra: ApiRoute[] = []): Promise<void> {
  await mockHousehold(page, household)
  await addRoutes(page, [...extraRoutes(), ...extra])
  await page.goto(path)
  await settled(page)
}

async function settled(page: Page): Promise<void> {
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible({ timeout: READY_MS })
  await page.waitForLoadState('networkidle')
  await expect(page.locator('main [aria-busy="true"]')).toHaveCount(0)
}

/** A navigation tab, in the top bar or the phone's bottom bar. */
const navTab = (page: Page, name: string): Locator =>
  page.locator('nav').getByRole('link', { name, exact: true }).filter({ visible: true }).first()

async function goTab(page: Page, name: string): Promise<void> {
  await navTab(page, name).click()
  // The page being left is settled too: wait for the chosen page's own heading.
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(name, { timeout: READY_MS })
  await settled(page)
}

const scrollY = (page: Page): Promise<number> => page.evaluate(() => Math.round(window.scrollY))
const scrollTo = async (page: Page, top: number): Promise<void> => {
  // Asked again until it takes: a section just chosen may not be tall enough yet.
  await expect
    .poll(() =>
      page.evaluate((y) => {
        window.scrollTo({ top: y, behavior: 'instant' })
        return Math.round(window.scrollY)
      }, top),
    )
    .toBe(top)
}
const expectTop = (page: Page, top: number): Promise<void> => expect.poll(() => scrollY(page), `scrolled to ${top}`).toBe(top)
/** The position once neither it nor the page's height has changed for half a second. */
const restingScroll = (page: Page): Promise<number> =>
  page.evaluate(
    () =>
      new Promise<number>((resolve) => {
        let last = ''
        let since = performance.now()
        const look = () => {
          const now = `${window.scrollY}/${document.documentElement.scrollHeight}`
          if (now !== last) {
            last = now
            since = performance.now()
          }
          if (performance.now() - since >= 500) resolve(Math.round(window.scrollY))
          else requestAnimationFrame(look)
        }
        look()
      }),
  )
/** How far the top of `target` is below what stays at the top (the bar, or nothing on a phone): negative when it is covered. */
const belowTopBar = async (page: Page, target: Locator): Promise<number> => {
  const [bar, box] = await Promise.all([page.locator('nav.safe-area-top').boundingBox(), target.boundingBox()])
  if (!box) throw new Error('the target has no box')
  return Math.round(box.y - (bar ? bar.y + bar.height : 0))
}
const maxScroll = (page: Page): Promise<number> =>
  page.evaluate(() => Math.round(document.documentElement.scrollHeight - window.innerHeight))

const query = (page: Page): URLSearchParams => new URL(page.url()).searchParams
const path = (page: Page): string => new URL(page.url()).pathname

/** A short window, so every page under test can scroll. */
const shortWindow = async (page: Page): Promise<void> => {
  const size = page.viewportSize()
  await page.setViewportSize({ width: size?.width ?? 390, height: 420 })
}

const button = (scope: Page | Locator, name: string): Locator => scope.getByRole('button', { name, exact: true })
const pressed = (locator: Locator): Promise<void> => expect(locator).toHaveAttribute('aria-pressed', 'true')
const tagFilter = (page: Page): Locator => page.getByTestId('tag-filter')
const periodToggle = (page: Page, name: string): Locator =>
  page.getByRole('group', { name: 'Period for actual totals' }).getByRole('button', { name, exact: true })
/** Month or Year on Activity: in the toolbar, and on a phone in the Filters window, which is closed again (STU-996). */
async function atPeriod(page: Page, name: string, act: (option: Locator) => Promise<void>): Promise<void> {
  if (onPhone(page)) await openTransactionFilters(page)
  await act(page.getByRole('group', { name: 'Period' }).getByRole('button', { name, exact: true }))
  if (onPhone(page)) await closeTransactionFilters(page)
}
const choosePeriod = (page: Page, name: string): Promise<void> => atPeriod(page, name, (option) => option.click())
const showsPeriod = (page: Page, name: string): Promise<void> => atPeriod(page, name, pressed)
const periodLabel = (page: Page): Locator => page.getByTestId('transactions-month').locator('span')
const search = (page: Page): Locator => page.getByTestId('transactions-search')

/** Reloads, then checks the page reads and shows what it did before. */
async function survivesReload(page: Page, controls: () => Promise<void>): Promise<void> {
  await settled(page)
  await controls()
  // A list a control just changed may still be on its way.
  // Activity says "Updating..." from the first key of a search until the rows are in, or its outline takes over (STU-1003),
  // so neither may be up: read before then, the page compared after the reload, with nothing on its way, can never match.
  await expect(page.locator('main').getByText(/Loading transactions|Updating\.\.\./)).toHaveCount(0)
  // Forecast learns the main account's name from its own figures, so under "All cash accounts" a fresh load has none.
  const shown = async () => (await page.locator('main').innerText()).replace(/^Main: .*$/m, '')
  const before = await shown()
  const url = page.url()
  await page.reload()
  await settled(page)
  await controls()
  await expect(page).toHaveURL(url)
  await expect.poll(shown).toBe(before)
}

// ─── AC1 ────────────────────────────────────────────────────────────────────────────────────────

test('back restores the previous entry', async ({ page }) => {
  await shortWindow(page)
  await open(page, '/')
  await scrollTo(page, 300)
  await goTab(page, 'Activity')
  await expectTop(page, 0)
  await scrollTo(page, 150)
  await goTab(page, 'Plans')
  await scrollTo(page, 80)
  await page.goBack()
  await settled(page)
  await expectTop(page, 150)
  await page.goBack()
  await settled(page)
  await expectTop(page, 300)
  await page.goForward()
  await settled(page)
  await expectTop(page, 150)
})

test('returning to a navigation tab restores its last view', async ({ page }) => {
  await shortWindow(page)
  await open(page, '/transactions')
  await search(page).fill('a')
  await choosePeriod(page, 'Year')
  await settled(page)
  await scrollTo(page, 200)
  await goTab(page, 'Plans')
  await button(page.locator('main'), 'Budgets').click()
  await pressed(button(page.locator('main'), 'Budgets'))
  await settled(page)
  await scrollTo(page, 60)
  await goTab(page, 'Activity')
  await expect(search(page)).toHaveValue('a')
  await showsPeriod(page, 'Year')
  await expectTop(page, 200)
  await goTab(page, 'Plans')
  await pressed(button(page.locator('main'), 'Budgets'))
  await expectTop(page, 60)
  // The Accounts tab returns to the Accounts list and its tag, not to the account that was opened from it.
  await goTab(page, 'Accounts')
  await tagFilter(page).selectOption(String(TAG.id))
  await addRoutes(page, [apiRoute('GET', `/accounts/${ACCOUNT_ID}`, household.accounts.find((a) => a.id === ACCOUNT_ID))])
  await page.evaluate((to) => window.history.pushState({}, '', to), `/accounts/${ACCOUNT_ID}`)
  await expect(page.getByTestId('account-detail-title')).toBeVisible()
  await goTab(page, 'Accounts')
  expect(path(page)).toBe('/accounts')
  await expect(tagFilter(page)).toHaveValue(String(TAG.id))
})

test('two visits to one view each keep their own position', async ({ page }) => {
  await shortWindow(page)
  await open(page, '/transactions')
  await scrollTo(page, 150)
  await goTab(page, 'Home')
  await goTab(page, 'Activity')
  await expectTop(page, 150)
  await scrollTo(page, 300)
  await goTab(page, 'Home')
  await page.goBack()
  await settled(page)
  await expectTop(page, 300)
  await page.goBack()
  await settled(page)
  await page.goBack()
  await settled(page)
  expect(path(page)).toBe('/transactions')
  await expectTop(page, 150)
})

test('two accounts each keep their own position', async ({ page }) => {
  await shortWindow(page)
  const rows = household.transactions.slice(0, 25)
  await open(page, '/accounts', [
    accountRoute(11),
    accountRoute(12),
    queryRoute<PaginatedResponse<Transaction>>('GET', '/transactions/', () => ({ items: rows, total: 25, has_more: false, skip: 0, limit: 25 })),
  ])
  const openAccount = async (id: number) => {
    await page.getByTestId(`account-detail-link-${id}`).click()
    await expect(page.getByTestId('account-detail-title')).toBeVisible()
    await settled(page)
  }
  await openAccount(11)
  await scrollTo(page, 150)
  await goTab(page, 'Accounts')
  await openAccount(12)
  await expectTop(page, 0)
  await scrollTo(page, 250)
  await goTab(page, 'Accounts')
  await page.goBack()
  await settled(page)
  expect(path(page)).toBe('/accounts/12')
  await expectTop(page, 250)
  await page.goBack()
  await settled(page)
  await page.goBack()
  await settled(page)
  expect(path(page)).toBe('/accounts/11')
  await expectTop(page, 150)
})

test('a position is waited for however long the page takes to load', async ({ page }) => {
  await page.clock.install({ time: HOUSEHOLD_NOW })
  await shortWindow(page)
  await mockHousehold(page, household)
  // After `mockHousehold`, which pins the date: this clock has to run.
  await addRoutes(page, extraRoutes())
  await page.goto('/transactions')
  await settled(page)
  const bottom = await maxScroll(page)
  await scrollTo(page, bottom)
  await goTab(page, 'Home')
  // The next day the list is another request, so Back has to load it, and it is slow to answer.
  await page.clock.setSystemTime(new Date(HOUSEHOLD_NOW.getTime() + 24 * 60 * 60 * 1000))
  let answer: () => void = () => undefined
  const held = new Promise<void>((resolve) => (answer = resolve))
  await page.route('**/api/v1/transactions/?*', async (route) => {
    await held
    await route.fallback()
  })
  await page.goBack()
  await expect(page.locator('main [aria-busy="true"]').first()).toBeVisible()
  expect(await maxScroll(page), 'too short to restore yet').toBeLessThan(bottom)
  await page.clock.fastForward(60_000)
  answer()
  await settled(page)
  await expectTop(page, bottom)
})

// STU-996: once the reader has scrolled, no reply moves Activity.
const ARRIVALS = ['a first visit', 'Back to a place further down', 'Back on another day', 'an address whose account and tag are gone'] as const
type Way = 'down' | 'up' | 'to the end'
const SCROLLS: Record<string, (page: Page, way: Way) => Promise<void>> = {
  wheel: async (page, way) => {
    await page.mouse.move(200, 300)
    await page.mouse.wheel(0, { down: 60, up: -60, 'to the end': 9000 }[way])
  },
  key: (page, way) => page.keyboard.press({ down: 'ArrowDown', up: 'ArrowUp', 'to the end': 'End' }[way]),
}
/**
 * Back is halfway down, or on a page still short of its place, which is at its end already. A new page is taken to its
 * end, past everything above the list, where a browser would follow what changes there.
 */
const WAYS: Record<(typeof ARRIVALS)[number], Way> = {
  'a first visit': 'to the end', 'Back to a place further down': 'down', 'Back on another day': 'up', 'an address whose account and tag are gone': 'to the end',
}
/** Every reply Activity waits for, but for who is signed in, which decides whether there is a page at all. */
const activityReads = (asked: string): boolean => !asked.startsWith('/auth/')
/** Notes every place the page is at from now on. */
const watchPlaces = (page: Page): Promise<void> =>
  page.evaluate(() => {
    const places = ((window as unknown as { __places: number[] }).__places = [window.scrollY])
    window.addEventListener('scroll', () => places.push(window.scrollY))
  })
const placesSeen = (page: Page): Promise<number[]> => page.evaluate(() => (window as unknown as { __places: number[] }).__places)
const twoFrames = (page: Page): Promise<void> => page.evaluate(() => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))))
/** The place once it has left `from` and two looks in a row agree. */
async function scrolledFrom(page: Page, from: number): Promise<number> {
  let last = from
  await expect
    .poll(async () => {
      const now = await page.evaluate(() => window.scrollY)
      const same = now === last
      last = now
      return same && now !== from
    })
    .toBe(true)
  return last
}

for (const arrival of ARRIVALS)
  for (const by of Object.keys(SCROLLS))
    for (const order of ['first', 'last'] as const)
      test(`scrolling while it loads: ${arrival}, by ${by}, the ${order} reply first`, async ({ page }) => {
        await shortWindow(page)
        const days = Array.from({ length: 60 }, (_, i) => expense(9700 - i, `2026-03-${String(12 - Math.floor(i / 6)).padStart(2, '0')}`, `Fare ${i + 1}`))
        await page.clock.install({ time: HOUSEHOLD_NOW })
        await mockHousehold(page, withBills(withRows(days), [bill('Water', '2026-03-13'), bill('Internet', '2026-03-02', true)]))
        const back = arrival.startsWith('Back')
        await page.goto(back ? '/transactions' : '/')
        await settled(page)
        if (back) {
          await scrollTo(page, 700)
          await goTab(page, 'Home')
          // Another day's list isn't kept: it is asked for with nothing to show meanwhile.
          if (arrival === 'Back on another day') await page.clock.setSystemTime(new Date(HOUSEHOLD_NOW.getTime() + 24 * 60 * 60 * 1000))
        }
        const { replies, open: letAll } = await holdReads(page, activityReads)
        if (back) await page.goBack()
        else if (arrival === 'a first visit') await navTab(page, 'Activity').click()
        // The replies that tell come one by one: until then the filters stand above the list.
        else await page.goto('/transactions?accounts=[77771]&tag=77772')
        await expect(page.getByTestId('transactions-toolbar')).toBeVisible()
        await expect.poll(() => replies.some((reply) => reply.asked.startsWith('/transactions/?'))).toBe(true)
        const from = arrival === 'Back to a place further down' ? 700 : await restingScroll(page)
        await expectTop(page, from)

        await SCROLLS[by](page, WAYS[arrival])
        const place = await scrolledFrom(page, from)
        await watchPlaces(page)
        // One at a time, those that are only asked for meanwhile included.
        const waiting = [...replies]
        let seen = replies.length
        while (waiting.length > 0) {
          const reply = order === 'first' ? waiting.shift() : waiting.pop()
          await reply?.let()
          await twoFrames(page)
          waiting.push(...replies.slice(seen))
          seen = replies.length
        }
        letAll()
        await expect(rowById(page, 9700)).toHaveCount(1)
        await expect(page.getByTestId('bills-line-text')).toHaveText(/due soon, 1 overdue/)
        await settled(page)
        await twoFrames(page)
        const moved = (await placesSeen(page)).filter((y) => Math.abs(y - place) > 1)
        expect(moved, `the page left ${place}`).toEqual([])
      })

test('scrolling while it loads: a shorter list keeps the place, and leaves no room once scrolled back or paged', async ({ page }) => {
  await shortWindow(page)
  const days = Array.from({ length: 60 }, (_, i) => expense(9700 - i, '2026-03-12', `Fare ${i + 1}`))
  let left = days.length
  await mockHousehold(page, household)
  await addRoutes(page, [
    queryRoute<PaginatedResponse<Transaction>>('GET', '/transactions/', (q) => {
      const skip = Number(q.get('offset') ?? 0)
      const items = days.slice(0, left).slice(skip, skip + Number(q.get('limit')))
      return { items, total: left, has_more: false, skip, limit: Number(q.get('limit')) }
    }),
  ])
  await page.goto('/transactions')
  await settled(page)
  await scrollTo(page, 700)
  await goTab(page, 'Home')
  left = 3
  const { open: letAll } = await holdReads(page, activityReads)
  await page.goBack()
  await expectTop(page, 700)
  await SCROLLS.wheel(page, 'down')
  const place = await scrolledFrom(page, 700)
  letAll()
  await expect(page.locator('main').getByTestId('row')).toHaveCount(3)
  await settled(page)
  await twoFrames(page)
  expect(await page.evaluate(() => window.scrollY), 'the place').toBeCloseTo(place, 0)
  await page.mouse.wheel(0, -place - 200)
  await expectTop(page, 0)
  const listEnds = () => page.evaluate(() => Math.round(document.documentElement.scrollHeight - (document.querySelector('[data-testid="transactions-pager"]')?.getBoundingClientRect().bottom ?? 0) - window.scrollY))
  const under = await listEnds()

  // The last page is short: its rows are there to see, with nothing held under them.
  left = 53
  await page.reload()
  await settled(page)
  await page.getByTestId('transactions-pager').getByLabel(/Per page/).selectOption('50')
  await expect(page.locator('main').getByTestId('row')).toHaveCount(50)
  await page.mouse.wheel(0, 9000)
  await expect.poll(async () => (await maxScroll(page)) - (await scrollY(page))).toBe(0)
  await page.getByTestId('transactions-pager').getByRole('button', { name: 'Next' }).click()
  await expect(page.locator('main').getByTestId('row')).toHaveCount(3)
  await expect(page.locator('main').getByTestId('row').last()).toBeInViewport()
  expect(await listEnds(), 'no room under the pager').toBe(under)
})

test('new and shorter views use the available position', async ({ page }) => {
  await shortWindow(page)
  await open(page, '/transactions')
  await scrollTo(page, await maxScroll(page))
  const bottom = await scrollY(page)
  expect(bottom).toBeGreaterThan(200)
  // A view with no saved position starts at the top.
  await goTab(page, 'Home')
  await expectTop(page, 0)
  // The list is shorter on the way back: the nearest position once it has rendered.
  await page.route('**/api/v1/transactions/?*', (route) =>
    route.fulfill({
      json: { items: household.transactions.slice(0, 8), total: 8, has_more: false, skip: 0, limit: 100 },
    }),
  )
  await page.goBack()
  await settled(page)
  await expect.poll(() => maxScroll(page), 'the content is shorter than it was').toBeLessThan(bottom)
  await expect.poll(async () => (await maxScroll(page)) - (await scrollY(page)), 'at the nearest position').toBe(0)
})

test('existing actions still scroll to their targets', async ({ page }) => {
  await shortWindow(page)
  await open(page, '/allocations?tab=recurring')
  await expandDue(page)
  await filterDue(page, 'upcoming')
  await page.getByTestId('see-scheduled-link').click()
  // The scheduled list is on another page (STU-993), which opens from its top.
  await expect(page).toHaveURL(/\/transactions\?view=scheduled$/)
  await settled(page)
  await expect(page.getByTestId('transactions-search')).toBeInViewport()
  expect(await restingScroll(page)).toBe(0)

  // The account pager still brings the account's Transactions heading into view.
  const first = household.transactions.slice(0, 25)
  const second = first.map((row) => ({ ...row, id: row.id + 100_000 }))
  await addRoutes(page, [
    apiRoute('GET', `/accounts/${ACCOUNT_ID}`, household.accounts.find((a) => a.id === ACCOUNT_ID)),
    queryRoute<PaginatedResponse<Transaction>>('GET', '/transactions/', (q) => {
      const skip = Number(q.get('offset') ?? 0)
      return { items: skip === 25 ? second : first, total: 60, has_more: true, skip, limit: 25 }
    }),
  ])
  // A page 2 answer slower than a smooth scroll (about 200 ms) must end there too, once the rows are back.
  let answerMs = 0
  await page.route('**/api/v1/transactions/*', async (route) => {
    const forSecond = new URL(route.request().url()).searchParams.get('offset') === '25'
    if (forSecond) await new Promise((resolve) => setTimeout(resolve, answerMs))
    await route.fallback()
  })
  const list = page.getByTestId('account-transactions')
  /** The page lists exactly these rows. */
  const lists = async (rows: Transaction[]): Promise<void> => {
    const shown = () => list.getByTestId('account-transaction').evaluateAll((els) => els.map((el) => el.getAttribute('data-transaction-id')).sort())
    await expect.poll(shown).toEqual(rows.map((row) => String(row.id)).sort())
  }
  const pager = page.getByTestId('account-transactions-pager')
  for (const wait of [0, 400]) {
    await test.step(`page 2 answered after ${wait} ms`, async () => {
      answerMs = wait
      await page.goto(`/accounts/${ACCOUNT_ID}`)
      await settled(page)
      await lists(first)
      await pager.scrollIntoViewIfNeeded()
      const before = await restingScroll(page)
      await pager.getByRole('button', { name: '2', exact: true }).click()
      await expect.poll(() => query(page).get('page')).toBe('2')
      await expect(pager.getByRole('button', { name: '2', exact: true })).toHaveAttribute('aria-current', 'page')
      await lists(second)
      expect(await restingScroll(page)).toBeLessThan(before)
      const heading = list.getByRole('heading', { level: 2 })
      await expect(heading).toBeInViewport()
      expect(await belowTopBar(page, heading), 'the heading is clear of the top bar').toBeGreaterThanOrEqual(0)
    })
  }
})

test('see everything scheduled opens Activity from its top with the list in view', async ({ page }) => {
  const rows = household.transactions.slice(0, 25)
  const scheduled: ScheduledList = {
    items: rows.map((transaction) => ({ kind: 'transaction', day: '2027-01-01', transaction })),
    total: rows.length,
    transactions_total: rows.length,
    occurrences_total: 0,
    occurrences_through: '2027-01-01',
    auto_post_scheduled: true,
    next_cursor: null,
  }
  let answerMs = 0
  await open(page, '/transactions', [queryRoute<ScheduledList>('GET', '/transactions/scheduled', () => scheduled)])
  await page.route('**/api/v1/transactions/scheduled*', async (route) => {
    await new Promise((resolve) => setTimeout(resolve, answerMs))
    await route.fallback()
  })
  for (const wait of [0, 400]) {
    await test.step(`the list answered after ${wait} ms`, async () => {
      answerMs = wait
      await page.goto('/allocations?tab=recurring')
      await settled(page)
      await expandDue(page)
      await filterDue(page, 'upcoming')
      await page.getByTestId('see-scheduled-link').click()
      await expect(page).toHaveURL(/view=scheduled/)
      await settled(page)
      await expect(page.getByTestId('scheduled-list').getByTestId('due-row')).toHaveCount(rows.length)
      expect(await restingScroll(page)).toBe(0)
      expect(await belowTopBar(page, page.getByTestId('transactions-list-card')), 'the list is clear of the top bar').toBeGreaterThanOrEqual(0)
      await expect(page.getByTestId('scheduled-list').getByTestId('due-row').first()).toBeInViewport()
    })
  }
})

// ─── AC2 ────────────────────────────────────────────────────────────────────────────────────────

test.describe('address keeps search, filters and section', () => {
  test('Home', async ({ page }) => {
    await open(page, '/')
    await periodToggle(page, 'year').click()
    await tagFilter(page).selectOption(String(TAG.id))
    await survivesReload(page, async () => {
      await pressed(periodToggle(page, 'year'))
      await expect(tagFilter(page)).toHaveValue(String(TAG.id))
    })
    await periodToggle(page, 'month').click()
    await tagFilter(page).selectOption('')
    await page.reload()
    await pressed(periodToggle(page, 'month'))
    await expect(tagFilter(page)).toHaveValue('')
    expect([...query(page).keys()]).toEqual([])
  })

  test('Accounts', async ({ page }) => {
    await open(page, '/accounts')
    await tagFilter(page).selectOption(String(TAG.id))
    await survivesReload(page, () => expect(tagFilter(page)).toHaveValue(String(TAG.id)))
    await tagFilter(page).selectOption('')
    await page.reload()
    await expect(tagFilter(page)).toHaveValue('')
  })

  test('Household', async ({ page }) => {
    await open(page, '/accounts/household')
    await page.getByTestId('household-switcher').selectOption(String(OTHER_SHARER))
    await page.getByTestId('household-tab-monthly').click()
    await page.getByTestId('household-monthly-from').fill('2025-11')
    await page.getByTestId('household-monthly-to').fill('2026-02')
    await survivesReload(page, async () => {
      await expect(page.getByTestId('household-switcher')).toHaveValue(String(OTHER_SHARER))
      await expect(page.getByTestId('household-monthly-from')).toHaveValue('2025-11')
      await expect(page.getByTestId('household-monthly-to')).toHaveValue('2026-02')
    })
    // A cleared month goes back to its default on reload.
    await page.getByTestId('household-monthly-from').fill('')
    await expect(page.getByTestId('household-monthly-from')).toHaveValue('')
    await page.reload()
    await expect(page.getByTestId('household-monthly-from')).toHaveValue('2026-01')
    await expect(page.getByTestId('household-monthly-to')).toHaveValue('2026-02')
  })

  test('Transactions', async ({ page }) => {
    await open(page, '/transactions')
    await search(page).fill('a')
    await openTransactionFilters(page)
    const panel = page.getByTestId('transactions-filters')
    await chooseAccount(page.locator('body'), 'filter_accounts', 'BPI Payroll')
    const types = page.getByRole('group', { name: 'Transaction types' })
    await types.getByRole('button', { name: 'Expense', exact: true }).click()
    await button(page.getByRole('group', { name: 'Entered by' }), 'Only mine').click()
    await panel.getByTestId('tag-filter').selectOption(String(TAG.id))
    await survivesReload(page, async () => {
      await openTransactionFilters(page)
      await expect(search(page)).toHaveValue('a')
      await expect(accountTrigger(page.locator('body'), 'filter_accounts')).toContainText('1 account')
      expect(query(page).get('accounts')).toBe(`[${ACCOUNT_ID}]`)
      await pressed(types.getByRole('button', { name: 'Expense', exact: true }))
      await pressed(button(page.getByRole('group', { name: 'Entered by' }), 'Only mine'))
      await expect(panel.getByTestId('tag-filter')).toHaveValue(String(TAG.id))
    })
    await closeTransactionFilters(page)
    await search(page).fill('')
    await openTransactionFilters(page)
    await types.getByRole('button', { name: 'All types' }).click()
    await button(page.getByRole('group', { name: 'Entered by' }), 'Everyone').click()
    await panel.getByTestId('tag-filter').selectOption('')
    await page.reload()
    await openTransactionFilters(page)
    await expect(search(page)).toHaveValue('')
    await pressed(types.getByRole('button', { name: 'All types' }))
    await pressed(button(page.getByRole('group', { name: 'Entered by' }), 'Everyone'))
    await expect(panel.getByTestId('tag-filter')).toHaveValue('')
  })

  test('Transactions categories', async ({ page }) => {
    await open(page, '/transactions?categories=%5B%22Subscriptions%22%5D&uncategorized=true')
    await openTransactionFilters(page)
    await survivesReload(page, async () => {
      await openTransactionFilters(page)
      await expect(page.getByTestId('transactions-filters')).toContainText('Subscriptions')
      expect(query(page).get('uncategorized')).toBe('true')
    })
  })

  test('Allocations', async ({ page }) => {
    const laptop = householdWishlist[0] as WishlistItem
    const bought: WishlistItem = { ...laptop, id: 804, name: 'Standing desk', is_purchased: true }
    await open(page, '/allocations', [filteredRecurring().route, ...householdWishlistRoutes([...householdWishlist, bought])])
    const box = page.getByTestId('recurring-search')
    await box.fill('rent')
    await tagFilter(page).selectOption(String(TAG.id))
    await tagFilter(page).selectOption('')
    const status = page.getByTestId('recurring-status')
    await status.selectOption('active')
    await chooseAccount(page.locator('main'), 'recurring-account', 'BPI Payroll')
    await survivesReload(page, async () => {
      await expect(box).toHaveValue('rent')
      await expect(status).toHaveValue('active')
      await expect(accountTrigger(page.locator('main'), 'recurring-account')).toContainText('BPI Payroll')
      await showsRows(page, 'bills', ['Studio rent', 'Garage rent'])
      await showsRows(page, 'subscriptions', [])
    })
    await box.fill('')
    await status.selectOption('all')
    await chooseAccount(page.locator('main'), 'recurring-account', 'All accounts')
    await tagFilter(page).selectOption(String(TAG.id))
    await survivesReload(page, async () => {
      await expect(tagFilter(page)).toHaveValue(String(TAG.id))
      await showsRows(page, 'bills', EVERY_BILL.filter((name) => name !== 'Garage rent'))
    })
    expect(query(page).has('q')).toBe(false)
    await tagFilter(page).selectOption('')
    await page.reload()
    await showsRows(page, 'bills', EVERY_BILL)
    await showsRows(page, 'subscriptions', EVERY_SUBSCRIPTION)

    await button(page.locator('main'), 'Wishlist').click()
    const purchased = page.getByRole('checkbox', { name: 'Show purchased' })
    await purchased.check()
    const desk = page.getByText(bought.name, { exact: true })
    await survivesReload(page, async () => {
      await pressed(button(page.locator('main'), 'Wishlist'))
      await expect(purchased).toBeChecked()
      await expect(desk.first()).toBeVisible()
      // Show purchased lists the unpurchased items too.
      await expect(page.getByText(laptop.name, { exact: true }).first()).toBeVisible()
    })
    await purchased.uncheck()
    await page.reload()
    await expect(purchased).not.toBeChecked()
    await expect(page.getByText(laptop.name, { exact: true }).first()).toBeVisible()
    await expect(desk).toHaveCount(0)
  })

  test('the due list on Plans', async ({ page }) => {
    await open(page, '/allocations?tab=recurring', [filteredRecurring().route])
    const shown = (name: DueFilter) => expect(page.getByTestId(`due-panel-${name}`)).toBeVisible()
    await expandDue(page)
    await shown('due')
    const before = await page.evaluate(() => window.history.length)
    for (const name of ['upcoming', 'subscriptions', 'installments', 'not-posted'] as const) {
      await filterDue(page, name)
      await expect.poll(() => query(page).get('due')).toBe(name.replace('-', '_'))
    }
    expect(await page.evaluate(() => window.history.length), 'choosing a filter adds no step to Back').toBe(before)
    await filterDue(page, 'upcoming')
    // The entries' own search keeps the filter, and the filter keeps the search.
    await page.getByTestId('recurring-search').fill('rent')
    await expect.poll(() => query(page).get('q')).toBe('rent')
    const chosen = async (): Promise<void> => {
      await expandDue(page)
      await shown('upcoming')
      await expect(page.getByTestId('recurring-search')).toHaveValue('rent')
    }
    await survivesReload(page, chosen)
    // Another page and Back.
    await page.getByTestId('see-scheduled-link').click()
    await expect(page).toHaveURL(/\/transactions\?view=scheduled$/)
    await page.goBack()
    await expect.poll(() => query(page).get('due')).toBe('upcoming')
    await chosen()
    // The address alone, as a copied link.
    const link = page.url()
    await page.goto('/')
    await page.goto(link)
    await chosen()
    // The first filter leaves the address.
    await filterDue(page, 'due')
    await expect.poll(() => query(page).has('due')).toBe(false)
  })

  test('Allocations filters of the recurring list', async ({ page }) => {
    await open(page, '/allocations', [filteredRecurring().route])
    const status = page.getByTestId('recurring-status')
    const main = page.locator('main')
    await status.selectOption('paused')
    await chooseAccount(main, 'recurring-account', 'HSBC Red Mastercard')
    const kept = async () => {
      await expect(status).toHaveValue('paused')
      await expect(accountTrigger(main, 'recurring-account')).toContainText('HSBC Red Mastercard')
      await showsRows(page, 'bills', [])
      await showsRows(page, 'subscriptions', ['Music plan'])
    }
    await survivesReload(page, kept)
    await goTab(page, 'Home')
    await goTab(page, 'Plans')
    await kept()

    // Clearing one leaves the other, and clearing the last leaves nothing behind in the address.
    await status.selectOption('all')
    await expect.poll(() => [...query(page).keys()]).toEqual(['account'])
    await showsRows(page, 'subscriptions', ['Music plan', 'Video plan'])
    await chooseAccount(main, 'recurring-account', 'All accounts')
    await expect.poll(() => [...query(page).keys()]).toEqual([])
    await page.reload()
    await showsRows(page, 'bills', EVERY_BILL)
    await showsRows(page, 'subscriptions', EVERY_SUBSCRIPTION)
  })

  test('a filter that leaves nothing under the tag stays after a reload', async ({ page }) => {
    await open(page, `/allocations?tag=${TAG.id}&status=active`, [
      queryRoute<PaginatedResponse<BudgetEntry>>('GET', '/budget-entries/', (q) => {
        const items = q.has('tag') ? [] : household.entries
        return { items, total: items.length, has_more: false, skip: 0, limit: 200 }
      }),
    ])
    const status = page.getByTestId('recurring-status')
    await expect(status).toHaveValue('active')
    await expect(page.getByTestId('recurring-no-match')).toBeVisible()
    await page.getByTestId('recurring-clear-filters').click()
    await expect.poll(() => [...query(page).keys()], 'the tag stays').toEqual(['tag'])
    await expect(status).toHaveValue('all')
  })

  test('Forecast', async ({ page }) => {
    await withPinnedForecast(page)
    await page.goto('/forecast')
    await settled(page)
    const days = page.getByRole('group', { name: 'Days ahead' })
    const scope = page.getByTestId('timeline-scope')
    await button(days, '90 days').click()
    await button(scope, 'All cash accounts').click()
    await tagFilter(page).selectOption(String(TAG.id))
    await survivesReload(page, async () => {
      await pressed(button(days, '90 days'))
      await pressed(button(scope, 'All cash accounts'))
      await expect(tagFilter(page)).toHaveValue(String(TAG.id))
    })
    // The longer periods too, through a reload, and through another page and Back.
    for (const [name, value] of [['6 months', '6m'], ['End of 2026', 'eoy']] as const) {
      await button(days, name).click()
      await survivesReload(page, () => pressed(button(days, name)))
      expect(query(page).get('days')).toBe(value)
      await goTab(page, 'Home')
      await page.goBack()
      await settled(page)
      await pressed(button(days, name))
      await expect(tagFilter(page)).toHaveValue(String(TAG.id))
    }
  })
})

test('transaction date ranges survive a round trip', async ({ page }) => {
  await open(page, '/transactions')
  await page.getByRole('button', { name: 'View previous month' }).click()
  await survivesReload(page, () => expect(periodLabel(page)).toContainText('February 2026'))

  await openTransactionFilters(page)
  const start = page.getByLabel('Custom start date')
  const end = page.getByLabel('Custom end date')
  await end.fill('')
  const openEnd = async () => {
    await openTransactionFilters(page)
    await expect(start).toHaveValue('2026-02-01')
    await expect(end).toHaveValue('')
  }
  await survivesReload(page, openEnd)
  await start.fill('')
  await survivesReload(page, async () => {
    await openTransactionFilters(page)
    await expect(start).toHaveValue('')
    await expect(end).toHaveValue('')
  })

  await closeTransactionFilters(page)
  await button(page.locator('main'), 'Scheduled').click()
  await openTransactionFilters(page)
  const from = page.getByTestId('scheduled-from')
  const through = page.getByTestId('scheduled-through')
  const defaultThrough = await through.inputValue()
  await from.fill('2026-03-20')
  await through.fill('2026-05-01')
  await survivesReload(page, async () => {
    await openTransactionFilters(page)
    await expect(from).toHaveValue('2026-03-20')
    await expect(through).toHaveValue('2026-05-01')
  })
  await through.fill('')
  await page.reload()
  await openTransactionFilters(page)
  await expect(through).toHaveValue(defaultThrough)

  // Reset filters in the To date view goes back to the current month.
  await page.goto('/transactions?month=2025-12&range=custom&start=2025-12-03')
  await openTransactionFilters(page)
  await page.getByTestId('transactions-filters').getByRole('button', { name: /Reset/ }).click()
  await expect(periodLabel(page)).toContainText('March 2026')
  await expect(start).toHaveValue('2026-03-01')
  expect([...query(page).keys()]).toEqual([])
  // A bare address is the current month.
  await page.goto('/transactions')
  await expect(periodLabel(page)).toContainText('March 2026')
})

// Restored choices drive the results, not only the controls: the request made after a reload is the chosen one.

/** The query of every request made to one path, in order. */
function requestsTo(page: Page, pathname: string): string[] {
  const sent: string[] = []
  page.on('request', (request) => {
    const url = new URL(request.url())
    // The Due card asks the same path for what is unposted; that is not the list.
    if (url.pathname !== pathname || url.searchParams.has('is_posted')) return
    url.searchParams.sort()
    sent.push(url.searchParams.toString())
  })
  return sent
}

/** The last query sent once a reload has settled. */
async function sentOnReload(page: Page, sent: string[]): Promise<URLSearchParams> {
  sent.length = 0
  await page.reload()
  await settled(page)
  await expect.poll(() => sent.length).toBeGreaterThan(0)
  return new URLSearchParams(sent[sent.length - 1])
}

test.describe('restored choices drive the requests', () => {
  test('Transactions', async ({ page }) => {
    const sent = requestsTo(page, '/api/v1/transactions/')
    await open(page, '/transactions')
    const plain = String(await sentOnReload(page, sent))
    await search(page).fill('a')
    await openTransactionFilters(page)
    await chooseAccount(page.locator('body'), 'filter_accounts', 'BPI Payroll')
    await page.getByRole('group', { name: 'Transaction types' }).getByRole('button', { name: 'Expense', exact: true }).click()
    await page.getByTestId('transactions-filters').getByTestId('tag-filter').selectOption(String(TAG.id))
    await settled(page)
    const chosen = await sentOnReload(page, sent)
    expect(chosen.get('search')).toBe('a')
    expect(chosen.getAll('account_ids')).toEqual([String(ACCOUNT_ID)])
    expect(chosen.getAll('transaction_types')).toEqual(['debit'])
    expect(chosen.get('tag')).toBe(String(TAG.id))
    await search(page).fill('')
    await openTransactionFilters(page)
    await page.getByTestId('transactions-filters').getByRole('button', { name: /Reset/ }).click()
    await settled(page)
    expect(String(await sentOnReload(page, sent))).toBe(plain)
  })

  test('Transactions categories, entries of mine and custom dates', async ({ page }) => {
    const sent = requestsTo(page, '/api/v1/transactions/')
    await open(page, '/transactions')
    const plain = String(await sentOnReload(page, sent))
    await page.goto('/transactions?categories=%5B%22Subscriptions%22%5D&uncategorized=true&by=me&range=custom&start=2026-02-03&end=2026-03-10')
    await settled(page)
    const chosen = await sentOnReload(page, sent)
    expect(chosen.getAll('category_names')).toEqual(['Subscriptions'])
    expect(chosen.get('uncategorized')).toBe('true')
    expect(chosen.get('entered_by')).toBe('me')
    expect(chosen.get('start_date')).toContain('2026-02-03')
    expect(chosen.get('end_date')).toContain('2026-03-10')
    await openTransactionFilters(page)
    await page.getByLabel('Custom start date').fill('')
    await settled(page)
    const openEnded = await sentOnReload(page, sent)
    expect(openEnded.has('start_date')).toBe(false)
    expect(openEnded.get('end_date')).toContain('2026-03-10')
    await openTransactionFilters(page)
    await page.getByTestId('transactions-filters').getByRole('button', { name: /Reset/ }).click()
    await settled(page)
    const cleared = await sentOnReload(page, sent)
    for (const name of ['category_names', 'uncategorized', 'entered_by']) expect(cleared.has(name), name).toBe(false)
    expect(String(cleared)).toBe(plain)
  })

  test('Home', async ({ page }) => {
    const summary = requestsTo(page, '/api/v1/transactions/summary/period')
    const snapshot = requestsTo(page, '/api/v1/dashboard/snapshot')
    await open(page, '/')
    await periodToggle(page, 'year').click()
    await tagFilter(page).selectOption(String(TAG.id))
    await settled(page)
    snapshot.length = 0
    const chosen = await sentOnReload(page, summary)
    expect(chosen.get('start_date')).toContain('2026-01-01')
    // Every period ends today.
    expect(chosen.get('end_date')).toContain('2026-03-12')
    expect(chosen.get('tag')).toBe(String(TAG.id))
    expect(snapshot).toEqual([`tag=${TAG.id}`])
    await periodToggle(page, 'month').click()
    await tagFilter(page).selectOption('')
    await settled(page)
    snapshot.length = 0
    const cleared = await sentOnReload(page, summary)
    expect(cleared.get('start_date')).toContain('2026-03-01')
    expect(cleared.get('end_date')).toContain('2026-03-12')
    expect(cleared.has('tag')).toBe(false)
    expect(snapshot).toEqual([''])
  })

  test('Accounts', async ({ page }) => {
    const sent = requestsTo(page, '/api/v1/accounts/')
    await open(page, '/accounts')
    await tagFilter(page).selectOption(String(TAG.id))
    await settled(page)
    await sentOnReload(page, sent)
    // Beside the tagged list, the page reads every account for the payment pickers.
    expect(sent.map((q) => new URLSearchParams(q).get('tag'))).toContain(String(TAG.id))
    await tagFilter(page).selectOption('')
    await settled(page)
    await sentOnReload(page, sent)
    expect(sent.filter((q) => new URLSearchParams(q).has('tag'))).toEqual([])
  })

  test('Forecast', async ({ page }) => {
    const sent = requestsTo(page, '/api/v1/forecast/timeline')
    await withPinnedForecast(page)
    await page.goto('/forecast')
    await settled(page)
    const plain = String(await sentOnReload(page, sent))
    expect(new URLSearchParams(plain).get('account_id')).toBe(String(ACCOUNT_ID))
    const days = page.getByRole('group', { name: 'Days ahead' })
    const scope = page.getByTestId('timeline-scope')
    await button(days, '90 days').click()
    await button(scope, 'All cash accounts').click()
    await tagFilter(page).selectOption(String(TAG.id))
    await settled(page)
    const chosen = await sentOnReload(page, sent)
    expect(chosen.get('horizon')).toBe('90d')
    expect(chosen.get('tag')).toBe(String(TAG.id))
    expect(chosen.has('account_id')).toBe(false)
    await button(days, '60 days').click()
    await tagFilter(page).selectOption('')
    // The main account is the control's first option.
    await scope.getByRole('button').first().click()
    await settled(page)
    expect(String(await sentOnReload(page, sent))).toBe(plain)
  })

  test('Scheduled', async ({ page }) => {
    const sent = requestsTo(page, '/api/v1/transactions/scheduled')
    await open(page, '/transactions?view=scheduled')
    const plain = String(await sentOnReload(page, sent))
    await openTransactionFilters(page)
    await page.getByTestId('scheduled-from').fill('2026-03-20')
    await page.getByTestId('scheduled-through').fill('2026-05-01')
    await settled(page)
    const chosen = await sentOnReload(page, sent)
    expect(chosen.get('start_date')).toContain('2026-03-20')
    expect(chosen.get('end_date')).toContain('2026-05-01')
    await openTransactionFilters(page)
    await page.getByTestId('scheduled-from').fill('')
    await page.getByTestId('scheduled-through').fill('')
    await settled(page)
    expect(String(await sentOnReload(page, sent))).toBe(plain)
  })

  test('Household Monthly', async ({ page }) => {
    const sent = requestsTo(page, `/api/v1/household/${OTHER_SHARER}/monthly`)
    await open(page, `/accounts/household?sharer=${OTHER_SHARER}&tab=monthly`)
    const plain = String(await sentOnReload(page, sent))
    await page.getByTestId('household-monthly-from').fill('2025-11')
    await page.getByTestId('household-monthly-to').fill('2026-02')
    await settled(page)
    const chosen = await sentOnReload(page, sent)
    expect([chosen.get('from'), chosen.get('to')]).toEqual(['2025-11', '2026-02'])
    await page.getByTestId('household-monthly-from').fill('2026-01')
    await page.getByTestId('household-monthly-to').fill(new URLSearchParams(plain).get('to') ?? '')
    await settled(page)
    expect(String(await sentOnReload(page, sent))).toBe(plain)
  })
})

test.describe('a date in the address the server would refuse falls back to its default, each on its own', () => {
  test('Household Monthly', async ({ page }) => {
    const sent = requestsTo(page, `/api/v1/household/${OTHER_SHARER}/monthly`)
    const at = `/accounts/household?sharer=${OTHER_SHARER}&tab=monthly`
    const from = page.getByTestId('household-monthly-from')
    const to = page.getByTestId('household-monthly-to')
    await open(page, `${at}&from=1899-11&to=2026-02`)
    await expect(from).toHaveValue('2026-01')
    await expect(to).toHaveValue('2026-02')
    expect(query(page).has('from')).toBe(false)
    expect(sent.filter((q) => q.includes('1899'))).toEqual([])
    await page.goto(`${at}&from=2025-11&to=3000-01`)
    await settled(page)
    await expect(from).toHaveValue('2025-11')
    expect(query(page).has('to')).toBe(false)
    expect(sent.filter((q) => q.includes('3000'))).toEqual([])
    await page.goto(`${at}&from=1899-11&to=1899-12`)
    await settled(page)
    await expect(from).toHaveValue('2026-01')
    expect(sent.filter((q) => q.includes('1899'))).toEqual([])
    // A year still being typed stays in its box.
    await from.fill('0202-03')
    await expect(from).toHaveValue('0202-03')
  })

  test('a custom range keeps its blank ends', async ({ page }) => {
    const listed = requestsTo(page, '/api/v1/transactions/')
    await open(page, '/transactions?range=custom&start=10000-01-01&end=10000-01-01')
    await openTransactionFilters(page)
    await expect(page.getByLabel('Custom start date')).toHaveValue('')
    await expect(page.getByLabel('Custom end date')).toHaveValue('')
    expect([...query(page).keys()]).toEqual(['range'])
    const sent = new URLSearchParams(listed[listed.length - 1])
    expect(sent.has('start_date')).toBe(false)
    // The To date view still ends today.
    expect(sent.get('end_date')).toContain('2026-03-12')
  })

  test('a year of other than four digits', async ({ page }) => {
    const monthly = requestsTo(page, `/api/v1/household/${OTHER_SHARER}/monthly`)
    const listed = requestsTo(page, '/api/v1/transactions/')
    await open(page, `/accounts/household?sharer=${OTHER_SHARER}&tab=monthly&from=02026-03&to=2026-04`)
    await expect(page.getByTestId('household-monthly-from')).toHaveValue('2026-01')
    await expect(page.getByTestId('household-monthly-to')).toHaveValue('2026-04')
    expect(query(page).has('from')).toBe(false)
    expect(monthly.length).toBeGreaterThan(0)
    expect(monthly.filter((q) => q.includes('02026'))).toEqual([])
    await page.goto('/transactions?range=custom&start=02026-03-01&end=2026-03-10')
    await openTransactionFilters(page)
    await expect(page.getByLabel('Custom start date')).toHaveValue('')
    await expect(page.getByLabel('Custom end date')).toHaveValue('2026-03-10')
    expect(query(page).has('start')).toBe(false)
    await settled(page)
    const sent = new URLSearchParams(listed[listed.length - 1])
    expect(sent.has('start_date')).toBe(false)
    expect(sent.get('end_date')).toContain('2026-03-10')
    expect(listed.filter((q) => q.includes('02026'))).toEqual([])
  })

  test('Transactions', async ({ page }) => {
    const listed = requestsTo(page, '/api/v1/transactions/')
    const scheduled = requestsTo(page, '/api/v1/transactions/scheduled')
    await open(page, '/transactions?month=10000-01&range=custom&start=10000-01-01&end=2026-03-10')
    expect(query(page).has('month')).toBe(false)
    expect(query(page).has('start')).toBe(false)
    expect(query(page).get('end')).toBe('2026-03-10')
    await page.goto('/transactions?range=custom&start=0000-01-01&end=10000-01-01')
    await settled(page)
    expect([...query(page).keys()]).toEqual(['range'])
    await page.goto('/transactions?view=scheduled&first=2026-03-20&through=10000-01-01')
    await openTransactionFilters(page)
    await expect(page.getByTestId('scheduled-from')).toHaveValue('2026-03-20')
    expect(query(page).has('through')).toBe(false)
    expect([...listed, ...scheduled].filter((q) => q.includes('10000') || q.includes('0000-01'))).toEqual([])
    // A year still being typed stays in its box.
    await page.goto('/transactions')
    await openTransactionFilters(page)
    const start = page.getByLabel('Custom start date')
    await start.fill('0002-05-01')
    await expect(start).toHaveValue('0002-05-01')
  })
})

// ─── AC3 ────────────────────────────────────────────────────────────────────────────────────────

test('wishlist opens its section', async ({ page }) => {
  await open(page, '/wishlist')
  await expect(page).toHaveURL(/\/allocations\?tab=wishlist$/)
  await pressed(button(page.locator('main'), 'Wishlist'))
  await expect(page.getByText(householdWishlist[0]?.name ?? '').first()).toBeVisible()
})

test.describe('legacy links still open their views', () => {
  for (const tab of ['recurring', 'subscriptions']) {
    test(`Allocations tab ${tab}`, async ({ page }) => {
      await open(page, `/allocations?tab=${tab}`)
      await pressed(button(page.locator('main'), 'Recurring'))
    })
  }
  for (const link of [`/household?sharer=${OTHER_SHARER}`, `/accounts/household?sharer=${OTHER_SHARER}`]) {
    test(link, async ({ page }) => {
      await open(page, link)
      expect(path(page)).toBe('/accounts/household')
      await expect(page.getByTestId('household-switcher')).toHaveValue(String(OTHER_SHARER))
    })
  }
  test('an account page number', async ({ page }) => {
    await mockHousehold(page, household)
    const sample = household.transactions[0] as Transaction
    const rows = Array.from({ length: 30 }, (_, i) => ({ ...sample, id: 9000 + i }))
    await addRoutes(page, [
      accountRoute(ACCOUNT_ID),
      queryRoute<PaginatedResponse<Transaction>>('GET', '/transactions/', (q) => {
        const offset = Number(q.get('offset') ?? 0)
        const limit = Number(q.get('limit') ?? 25)
        return { items: rows.slice(offset, offset + limit), total: rows.length, has_more: offset + limit < rows.length, skip: offset, limit }
      }),
    ])
    await page.goto(`/accounts/${ACCOUNT_ID}?page=2`)
    await expect(page.getByTestId('account-detail-title')).toBeVisible({ timeout: READY_MS })
    const list = page.getByTestId('account-transactions')
    await expect(list.locator('[data-transaction-id="9025"]')).toBeVisible()
    await expect(list.locator('[data-transaction-id="9000"]')).toHaveCount(0)
    expect(query(page).get('page')).toBe('2')
  })
  test('the Scheduled view', async ({ page }) => {
    await open(page, '/transactions?view=scheduled')
    await openTransactionFilters(page)
    await expect(page.getByTestId('scheduled-from')).toBeVisible()
  })
  const row = editable()
  for (const suffix of ['', '&view=scheduled', '&from=dashboard']) {
    test(`edit link${suffix}`, async ({ page }) => {
      await open(page, `/transactions?edit=${row.id}${suffix}&q=a`, [apiRoute<FullTransaction>('GET', `/transactions/${row.id}`, row)])
      await expect(editForm(page)).toHaveCount(1, { timeout: READY_MS })
      await expect.poll(() => query(page).has('edit')).toBe(false)
      if (suffix === '&from=dashboard') expect(query(page).has('from')).toBe(false)
      expect(query(page).get('q')).toBe('a')
      expect(query(page).get('view')).toBe(suffix === '&view=scheduled' ? 'scheduled' : null)
      await editForm(page).getByRole('button', { name: 'Close', exact: true }).click()
      await expect(editForm(page)).toHaveCount(0)
      // Opened from the Dashboard, closing goes back there; otherwise the list stays, as the address had it.
      if (suffix === '&from=dashboard') {
        await expect.poll(() => path(page)).toBe('/')
      } else {
        await expect(search(page)).toHaveValue('a')
        expect(path(page)).toBe('/transactions')
      }
    })
  }
})

const accountRoute = (id: number): ApiRoute => apiRoute('GET', `/accounts/${id}`, household.accounts.find((a) => a.id === id))

function editable(): FullTransaction {
  const found = household.transactions.find((t): t is FullTransaction => t.view === 'full' && t.transaction_type === 'debit')
  if (!found) throw new Error('no debit in the household fixture')
  return { ...found, permissions: EDITABLE }
}

const editForm = (page: Page): Locator =>
  page.locator('.modal-backdrop').filter({ has: page.getByRole('heading', { level: 2, name: 'Edit entry' }) })

test('unavailable edit links keep their existing fallback', async ({ page }) => {
  await open(page, '/', [errorRoute('GET', '/transactions/999999', 404, 'Transaction not found')])
  await page.goto('/transactions?edit=999999&q=a&view=scheduled')
  await expect(page.getByText('This transaction is no longer available.').first()).toBeVisible({ timeout: READY_MS })
  await expect(editForm(page)).toHaveCount(0)
  await expect.poll(() => query(page).has('edit')).toBe(false)
  expect(query(page).get('q')).toBe('a')
  expect(query(page).get('view')).toBe('scheduled')
  await goTab(page, 'Home')
  await page.goto('/transactions?edit=999999&from=dashboard')
  await expect.poll(() => path(page)).toBe('/')
  await expect(page.getByText('This transaction is no longer available.').first()).toBeVisible({ timeout: READY_MS })
  await expect(editForm(page)).toHaveCount(0)
})

test('unknown value falls back', async ({ page }) => {
  await open(page, `/?period=decade&tag=${TAG.id}`)
  await pressed(periodToggle(page, 'month'))
  await expect(tagFilter(page)).toHaveValue(String(TAG.id))
  for (const days of ['7m', 'eoy2027', '60d', '45']) {
    await page.goto(`/forecast?days=${days}&scope=nope&tag=9999`)
    await settled(page)
    await pressed(button(page.getByRole('group', { name: 'Days ahead' }), '60 days'))
  }
  await expect(tagFilter(page)).toHaveValue('')
  // The default view is someone else's Household.
  await page.goto('/accounts/household?sharer=abc&tab=nope&from=2026-99')
  await settled(page)
  await expect(page.getByTestId('household-switcher')).toHaveValue(String(OTHER_SHARER))
  await expect(page.getByTestId('household-dashboard')).toBeVisible()
  await page.goto('/transactions?period=week&month=soon&types=%5B%22gift%22%5D&accounts=%5B424242%5D&q=a')
  await showsPeriod(page, 'Month')
  await openTransactionFilters(page)
  await expect(periodLabel(page)).toContainText('March 2026')
  await expect(search(page)).toHaveValue('a')
  await pressed(button(page.getByRole('group', { name: 'Transaction types' }), 'All types'))
  await expect(accountTrigger(page.locator('body'), 'filter_accounts')).toContainText('All accounts')
  await page.goto('/allocations?tab=nope&tag=9999&q=a')
  await settled(page)
  await pressed(button(page.locator('main'), 'Recurring'))
  await expect(page.getByTestId('recurring-search')).toHaveValue('a')
  await expect(tagFilter(page)).toHaveValue('')
})

test('an unknown filter of the due list shows Due and overdue, also when only a later one has something', async ({ page }) => {
  await mockHousehold(page, withOnlyUpcoming(household))
  await page.goto('/allocations?tab=recurring&due=someday')
  await expandDue(page)
  await settled(page)
  await expect(page.getByTestId('due-panel-due').getByTestId('due-empty')).toHaveText("Nothing left to payYou're clear for now")
  await expect(page.getByTestId('due-panel-upcoming')).toBeHidden()
  await filterDue(page, 'upcoming')
  await expect(page.getByTestId('due-panel-upcoming').getByTestId('due-row')).toHaveCount(1)
})

// ─── AC4 ────────────────────────────────────────────────────────────────────────────────────────

/** Signed in once: a reload after signing out stays signed out. */
async function session(page: Page): Promise<void> {
  await page.clock.setFixedTime(HOUSEHOLD_NOW)
  await page.addInitScript((saved) => {
    if (window.sessionStorage.getItem('seeded')) return
    window.sessionStorage.setItem('seeded', '1')
    window.localStorage.setItem('access_token', 'e2e-access-token')
    window.localStorage.setItem('user', saved)
  }, JSON.stringify(household.user))
  await mockApi(page, [
    ...householdRoutes(household),
    ...extraRoutes(),
    meRoute(household.user),
    apiRoute('POST', '/auth/logout', {}),
    apiRoute('POST', '/auth/login', { access_token: 'e2e-second-token', token_type: 'bearer' }),
  ])
}

/** A chosen view and a scrolled position on two tabs. */
async function leavePlaces(page: Page): Promise<void> {
  await shortWindow(page)
  await page.goto('/transactions')
  await settled(page)
  await choosePeriod(page, 'Year')
  await search(page).fill('a')
  await settled(page)
  await scrollTo(page, 120)
  await goTab(page, 'Plans')
  await button(page.locator('main'), 'Budgets').click()
  await settled(page)
  await goTab(page, 'Home')
  await scrollTo(page, 200)
}

async function signOut(page: Page): Promise<void> {
  await avatarButton(page).click()
  await page.getByRole('menuitem', { name: 'Sign out' }).click()
}

async function signIn(page: Page): Promise<void> {
  await expect(page).toHaveURL(/\/login/, { timeout: READY_MS })
  await page.locator('input[type="email"]').fill('jun@example.com')
  await page.locator('input[type="password"]').fill('made-up-password')
  await page.locator('button[type="submit"]').click()
  await expect(page.getByTestId('leading-figure')).toBeVisible({ timeout: READY_MS })
  await settled(page)
}

async function expectDefaults(page: Page): Promise<void> {
  await goTab(page, 'Activity')
  await expectTop(page, 0)
  await expect(search(page)).toHaveValue('')
  await showsPeriod(page, 'Month')
  await goTab(page, 'Plans')
  await pressed(button(page.locator('main'), 'Recurring'))
  await goTab(page, 'Home')
  await expectTop(page, 0)
}

test.describe('sign-out clears places', () => {
  for (const [who, id] of [['the same person', SHARER], ['another person', 2]] as const) {
    test(who, async ({ page }) => {
      await session(page)
      await leavePlaces(page)
      await signOut(page)
      await addRoutes(page, [meRoute({ ...household.user, id })])
      await signIn(page)
      await expectDefaults(page)
    })
  }
})

test('an old history entry gives its choices but not its position after signing in again', async ({ page }) => {
  await session(page)
  await shortWindow(page)
  await page.goto('/transactions?q=a&period=year')
  await settled(page)
  await scrollTo(page, 120)
  const index = () => page.evaluate(() => (window.history.state as { __TSR_index: number }).__TSR_index)
  const old = await index()
  await goTab(page, 'Home')
  await page.evaluate(() => Object.assign(window, { sameDocument: true }))
  await signOut(page)
  await signIn(page)
  await scrollTo(page, 200)
  await page.evaluate((delta) => window.history.go(delta), old - (await index()))
  await expect.poll(() => path(page)).toBe('/transactions')
  await settled(page)
  expect(await page.evaluate(() => 'sameDocument' in window)).toBe(true)
  await expect(search(page)).toHaveValue('a')
  await expectTop(page, 0)
  await showsPeriod(page, 'Year')
})

test('session expiry clears places', async ({ page }) => {
  await session(page)
  await leavePlaces(page)
  // Home's first read of its balances is in: the focus below then makes a second one.
  await expect(page.getByTestId('quick-balance-tile').first()).toBeVisible({ timeout: READY_MS })
  const expired = { status: 401, json: { detail: 'Session ended' } }
  await page.route('**/api/v1/dashboard/quick-balances', (route) =>
    route.request().headers()['authorization'] === 'Bearer e2e-second-token' ? route.fallback() : route.fulfill(expired),
  )
  await page.route('**/api/v1/auth/refresh', (route) => route.fulfill(expired))
  await page.evaluate(() => window.dispatchEvent(new Event('focus')))
  await signIn(page)
  await expectDefaults(page)
})

test('a sign-out in another tab clears places', async ({ context, page }) => {
  // Two tabs of one browser, seeded once: the storage they share is what tells this one the visit is over.
  await context.addInitScript((saved) => {
    if (window.localStorage.getItem('seeded')) return
    window.localStorage.setItem('seeded', '1')
    window.localStorage.setItem('access_token', 'e2e-access-token')
    window.localStorage.setItem('user', saved)
  }, JSON.stringify(household.user))
  const other = await context.newPage()
  for (const tab of [page, other]) {
    await tab.clock.setFixedTime(HOUSEHOLD_NOW)
    await mockApi(tab, [
      ...householdRoutes(household),
      ...extraRoutes(),
      meRoute(household.user),
      apiRoute('POST', '/auth/logout', {}),
      apiRoute('POST', '/auth/login', { access_token: 'e2e-second-token', token_type: 'bearer' }),
    ])
  }
  await leavePlaces(page)
  await other.goto('/')
  await settled(other)
  await page.evaluate(() => Object.assign(window, { sameDocument: true }))
  await signOut(other)
  await signIn(page)
  // This tab was never reloaded, so what it remembered had to be dropped.
  expect(await page.evaluate(() => 'sameDocument' in window)).toBe(true)
  await expectDefaults(page)
})

test('an explicit link still works after sign-out', async ({ page }) => {
  await session(page)
  await leavePlaces(page)
  await signOut(page)
  await signIn(page)
  await page.goto('/transactions?q=a&period=year')
  await settled(page)
  await expect(search(page)).toHaveValue('a')
  await showsPeriod(page, 'Year')
})

test('a browser that limits address changes keeps typing and catches up', async ({ page }) => {
  // Safari throws once a page has changed its address too often; `__allowed` is how many changes are left.
  await page.addInitScript(() => {
    const replace = window.history.replaceState.bind(window.history)
    const held = window as unknown as { __allowed?: number }
    window.history.replaceState = (...args: Parameters<History['replaceState']>) => {
      if (held.__allowed !== undefined && held.__allowed-- <= 0) throw new DOMException('Too many calls', 'SecurityError')
      replace(...args)
    }
  })
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(error.message))
  const searched: (string | null)[] = []
  page.on('request', (request) => {
    const url = new URL(request.url())
    if (url.pathname === '/api/v1/transactions/') searched.push(url.searchParams.get('search'))
  })
  await open(page, '/transactions')
  const allow = (count: number | undefined) =>
    page.evaluate((left) => void ((window as unknown as { __allowed?: number }).__allowed = left), count)
  await allow(5)
  const typed = 'weekly groceries for the whole house'
  await search(page).pressSequentially(typed)
  await expect(search(page)).toHaveValue(typed)
  await expect.poll(() => searched[searched.length - 1]).toBe(typed)
  // Allowed again, the next change writes the whole address.
  await allow(undefined)
  await search(page).pressSequentially('!')
  await expect.poll(() => query(page).get('q')).toBe(`${typed}!`)
  expect(errors).toEqual([])
})

// ─── AC1: each section keeps its own position ───────────────────────────────────────────────────

/** A section control's click that does not first scroll the control into view, so the position left is the one set. */
const choose = async (page: Page, control: Locator): Promise<void> => {
  await control.dispatchEvent('click')
  await settled(page)
}

test('Allocations sections keep their own positions', async ({ page }) => {
  await shortWindow(page)
  await open(page, '/allocations')
  const tab = (name: string) => button(page.locator('main'), name)
  await scrollTo(page, 250)
  // A section not yet opened in this visit starts at the top.
  await choose(page, tab('Wishlist'))
  await expectTop(page, 0)
  await scrollTo(page, 120)
  await choose(page, tab('Recurring'))
  await expectTop(page, 250)
  await choose(page, tab('Wishlist'))
  await expectTop(page, 120)
  // The navigation tab and Back land on the last section at its position.
  await goTab(page, 'Home')
  await goTab(page, 'Plans')
  await pressed(tab('Wishlist'))
  await expectTop(page, 120)
  await page.goBack()
  await settled(page)
  await page.goBack()
  await settled(page)
  await pressed(tab('Wishlist'))
  await expectTop(page, 120)
})

test('a longer list of envelopes keeps its rows and position', async ({ page }) => {
  await shortWindow(page)
  await mockHousehold(page, household)
  await addRoutes(page, extraRoutes())
  const list = await mockEnvelopes(page)
  await page.goto('/allocations?tab=budgets')
  await settled(page)
  await loadEnvelopes(page, 20)
  await scrollTo(page, 600)
  await goTab(page, 'Home')
  list.asked.length = 0
  list.hold()
  await navTab(page, 'Plans').click()
  await showsEnvelopes(page, 20, 'the rows are there before the reload lands')
  await expectTop(page, 600)
  await expect.poll(list.reloads).toEqual(['20 from 0'])
  list.release()
  await settled(page)
  await showsEnvelopes(page, 20, 'and after it')
  await expectTop(page, 600)
  await loadEnvelopes(page, 30)
  expect(list.asked.at(-1), 'the next rows are asked for').toBe('10 from 20')
})

test('Household tabs and sharers keep their own positions', async ({ page }) => {
  await shortWindow(page)
  await open(page, '/accounts/household')
  const tab = (id: string) => page.getByTestId(`household-tab-${id}`)
  const sharer = async (id: number) => {
    await page.getByTestId('household-switcher').evaluate((select: HTMLSelectElement, value) => {
      // What a choice in the list does, without scrolling the list into view first.
      Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')?.set?.call(select, value)
      select.dispatchEvent(new Event('change', { bubbles: true }))
    }, String(id))
    await settled(page)
  }
  await scrollTo(page, 200)
  await choose(page, tab('upcoming'))
  await expectTop(page, 0)
  await scrollTo(page, 40)
  await choose(page, tab('dashboard'))
  await expectTop(page, 200)
  await choose(page, tab('upcoming'))
  await expectTop(page, 40)
  await choose(page, tab('dashboard'))
  // Another sharer is another view, and naming the one shown by default is not.
  await sharer(SHARER)
  await expectTop(page, 0)
  await scrollTo(page, 60)
  await sharer(OTHER_SHARER)
  await expectTop(page, 200)
  await sharer(SHARER)
  await expectTop(page, 60)
})

test('Transactions list views keep their own positions', async ({ page }) => {
  await shortWindow(page)
  await open(page, '/transactions')
  const view = (name: string) => button(page.locator('main'), name)
  await scrollTo(page, 220)
  await atPeriod(page, 'Year', (option) => choose(page, option))
  await expectTop(page, 0)
  await scrollTo(page, 140)
  await atPeriod(page, 'Month', (option) => choose(page, option))
  await expectTop(page, 220)
  await choose(page, view('Scheduled'))
  await expectTop(page, 0)
  await scrollTo(page, 30)
  await choose(page, view('To date'))
  await expectTop(page, 220)
  await choose(page, view('Scheduled'))
  await expectTop(page, 30)
})

const anchoring = (page: Page): Promise<string> => page.evaluate(() => document.documentElement.style.overflowAnchor)

test('a short page that grows while it loads returns to its place', async ({ page }) => {
  await shortWindow(page)
  await open(page, '/transactions')
  // A value of the page's own, to be put back.
  await page.evaluate(() => (document.documentElement.style.overflowAnchor = 'auto'))
  const view = (name: string) => button(page.locator('main'), name)
  await choose(page, view('Scheduled'))
  // Further down than the page goes without its list, and short of its end, where the browser's anchoring would put it.
  const top = await page.evaluate(() => Math.round((document.documentElement.scrollHeight - window.innerHeight) / 2))
  await scrollTo(page, top)
  await choose(page, view('To date'))
  // The browser takes the short page's end as what to hold in view when it had to cut the last position down to it.
  await scrollTo(page, 220)

  let release: () => void = () => undefined
  let held = Promise.resolve()
  const hold = (): void => {
    held = new Promise<void>((resolve) => (release = resolve))
  }
  await page.route('**/api/v1/transactions/scheduled*', async (route) => {
    await held
    await route.fallback()
  })
  hold()
  await view('Scheduled').dispatchEvent('click')
  await expect.poll(() => scrollY(page), 'the page is too short for its place while the list loads').toBeLessThan(top)
  expect.soft(await anchoring(page), 'only the app moves the page meanwhile').toBe('none')
  release()
  await settled(page)
  await expectTop(page, top)
  expect(await anchoring(page), 'the value is put back').toBe('auto')

  // Left for another section while still waiting, and come back to: one restore ends another.
  await choose(page, view('To date'))
  hold()
  await view('Scheduled').dispatchEvent('click')
  await expect.poll(() => anchoring(page)).toBe('none')
  await view('To date').dispatchEvent('click')
  await expect.poll(() => anchoring(page), 'put back by the restore that was cut short').toBe('auto')
  await view('Scheduled').dispatchEvent('click')
  await expect.poll(() => anchoring(page)).toBe('none')
  release()
  await settled(page)
  await expect.poll(() => anchoring(page), 'and by the last one').toBe('auto')
})

test('coming back to Plans shows the due list and entries it had, in their place', async ({ page }) => {
  await shortWindow(page)
  await open(page, '/allocations?tab=recurring&due=upcoming', [filteredRecurring().route])
  const list = page.getByTestId('due-panel-upcoming').getByTestId('due-list')
  await expect(list.getByTestId('due-row')).toHaveCount(3)
  const due = await list.textContent()
  const toPay = await page.getByTestId('to-pay').textContent()
  await showsRows(page, 'bills', EVERY_BILL)
  await scrollTo(page, 200)
  await goTab(page, 'Activity')
  await expect(page.getByTestId('due-section')).toHaveCount(0)
  // Everything the list reads is held: what is on screen is what was kept.
  let release: () => void = () => undefined
  const held = new Promise<void>((resolve) => (release = resolve))
  const reads = ['/dashboard/due', '/budget-entries/installment-plans', '/budget-entries/', '/transactions/', '/accounts/', '/categories/']
  await page.route(
    (url) => reads.includes(url.pathname.replace('/api/v1', '')),
    async (route) => {
      await held
      await route.fallback()
    },
  )
  await page.goBack()
  await expect(list).toHaveText(due ?? '')
  await expect(page.getByTestId('to-pay')).toHaveText(toPay ?? '')
  await showsRows(page, 'bills', EVERY_BILL)
  expect(query(page).get('due')).toBe('upcoming')
  await expectTop(page, 200)
  release()
  await settled(page)
  await expectTop(page, 200)
})

test('a filter or search change leaves the scroll where it is', async ({ page }) => {
  await shortWindow(page)
  await open(page, '/allocations')
  await scrollTo(page, 100)
  await search(page).or(page.getByTestId('recurring-search')).evaluate((input: HTMLInputElement) => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(input, 'a')
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
  await expect.poll(() => query(page).get('q')).toBe('a')
  await settled(page)
  await expectTop(page, 100)
})

// ─── Messages ───────────────────────────────────────────────────────────────────────────────────

/** Saves a change to the first listed transaction, answered with `status`, while Transactions has filters set. */
async function saveFromFiltered(page: Page, status: number): Promise<void> {
  const row = editable()
  await open(page, '/transactions?q=a&period=year')
  await page.route('**/api/v1/transactions/*', (route) =>
    route.request().method() === 'PUT'
      ? route.fulfill({ status, json: status === 200 ? row : { detail: 'Made-up refusal' } })
      : route.request().method() === 'GET' && /\/transactions\/\d+$/.test(new URL(route.request().url()).pathname)
        ? route.fulfill({ json: row })
        : route.fallback(),
  )
  await slowReplies(page)
  await page.goto(`/transactions?q=a&period=year&edit=${row.id}`)
  await expect(editForm(page)).toHaveCount(1, { timeout: READY_MS })
  await editForm(page).locator('#transaction-amount').fill('1000')
  await editForm(page).getByRole('button', { name: 'Save', exact: true }).click()
  await expect(editForm(page)).toHaveCount(0)
}

async function expectFiltersKept(page: Page): Promise<void> {
  await expect(search(page)).toHaveValue('a')
  await showsPeriod(page, 'Year')
  expect(query(page).get('q')).toBe('a')
  expect(query(page).get('period')).toBe('year')
}

test.describe('a message pressed on the Dashboard opens its page from the top', () => {
  /** Saves a change and answers it only once the reader is on a scrolled Dashboard. */
  async function saveThenScrollTheDashboard(page: Page, status: number): Promise<FullTransaction> {
    const row = editable()
    let answer: () => void = () => undefined
    const held = new Promise<void>((resolve) => (answer = resolve))
    await shortWindow(page)
    await open(page, '/transactions', [apiRoute<FullTransaction>('GET', `/transactions/${row.id}`, row)])
    await page.route(`**/api/v1/transactions/${row.id}`, async (route) => {
      if (route.request().method() !== 'PUT') return route.fallback()
      await held
      await route.fulfill({ status, json: status === 200 ? row : { detail: 'Made-up refusal' } })
    })
    await page.goto(`/transactions?edit=${row.id}`)
    await settled(page)
    await editForm(page).locator('#transaction-amount').fill('1000')
    await editForm(page).getByRole('button', { name: 'Save', exact: true }).click()
    await expect(editForm(page)).toHaveCount(0)
    await goTab(page, 'Home')
    await scrollTo(page, 300)
    answer()
    return row
  }

  test('Edit', async ({ page }) => {
    await saveThenScrollTheDashboard(page, 422)
    await page.getByTestId('save-toast-edit').click()
    await expect(editForm(page)).toHaveCount(1)
    await settled(page)
    expect(path(page)).toBe('/transactions')
    await expectTop(page, 0)
  })

  test('Edit of a new entry opens over the Dashboard, which stays where it was', async ({ page }) => {
    await shortWindow(page)
    await open(page, '/transactions')
    await page.route('**/api/v1/transactions/', (route) =>
      route.request().method() === 'POST' ? route.fulfill({ status: 422, json: { detail: 'Made-up refusal' } }) : route.fallback(),
    )
    await slowReplies(page)
    await addButton(page).click()
    const form = page.locator('.modal-backdrop form')
    await descriptionBox(form).fill('Typed before the refusal')
    await chooseAccount(form, 'account_id', 'BPI Payroll')
    await form.getByPlaceholder('0.00').first().fill('250')
    await form.getByRole('button', { name: 'Save', exact: true }).click()
    await expect(form).toHaveCount(0)
    await goTab(page, 'Home')
    await scrollTo(page, 300)
    await page.getByTestId('save-toast-edit').click()
    await expect(form).toHaveCount(1)
    await expect(descriptionBox(form)).toHaveValue('Typed before the refusal')
    expect(path(page)).toBe('/')
    await page.getByRole('button', { name: 'Close', exact: true }).click()
    await discard(page)
    await expect(form).toHaveCount(0)
    await settled(page)
    expect(path(page)).toBe('/')
    await expectTop(page, 300)
  })

  test('View', async ({ page }) => {
    const row = await saveThenScrollTheDashboard(page, 200)
    await page.getByTestId('save-toast-view').click()
    await expect(page).toHaveURL(/\/transactions$/)
    await settled(page)
    await expect(page.locator(`[data-transaction-id="${row.id}"]`).first()).toBeInViewport()
  })

  test('View of a row the list does not hold', async ({ page }) => {
    const row = await saveThenScrollTheDashboard(page, 200)
    const others = household.transactions.filter((t) => t.id !== row.id)
    await page.route('**/api/v1/transactions/?*', (route) =>
      route.fulfill({ json: { items: others, total: others.length, has_more: false, skip: 0, limit: 100 } }),
    )
    await page.getByTestId('save-toast-view').click()
    await expect(page).toHaveURL(/\/transactions$/)
    await settled(page)
    await expectTop(page, 0)
  })
})

test.describe('a message about a save keeps the Transactions filters', () => {
  test('Edit', async ({ page }) => {
    await saveFromFiltered(page, 422)
    await page.getByTestId('save-toast-edit').click()
    await expect(editForm(page)).toHaveCount(1)
    // The filters are read once the form is out of the way.
    await editForm(page).getByRole('button', { name: 'Close', exact: true }).click()
    await discard(page)
    await expectFiltersKept(page)
  })

  test('View', async ({ page }) => {
    await saveFromFiltered(page, 200)
    await page.getByTestId('save-toast-view').click()
    await expectFiltersKept(page)
  })
})
