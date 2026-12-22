// STU-970: a covered page keeps its last figures on screen while it refreshes, shows an outline (never another
// selection's figures) before them, and never carries figures from one signed-in visit into the next. The API is faked
// in the browser with the shared household fixture; there is no backend. A held reply is an explicit gate.
import { expect, test } from '@playwright/test'
import type { Locator, Page, Request, Route } from '@playwright/test'
import type { Account, CardCreditDetail, CashflowTimeline, HouseholdView, Tag, TagSummaryReport, Transaction, User } from '@tally-trace/shared'
import {
  HOUSEHOLD_NOW,
  accountDetailRoutes,
  household,
  householdRoutes,
  householdViewRoutes,
  loanScheduleRoute,
  mockHousehold,
  periodSummaryRoute,
  withLoan,
  withMainAccount,
} from './support/fixtures/household'
import type { HouseholdData } from './support/fixtures/household'
import { addRoutes, apiRoute, meRoute, mockApi, queryRoute } from './support/mockApi'
import type { ApiRoute } from './support/mockApi'

const READY_MS = 15_000
/** Longer than RTK Query keeps an entry nothing reads, so what a return shows comes from the page's own memory. */
const CACHE_GONE_MS = 61_000

const account = (test_: (a: Account) => boolean): Account => {
  const found = household.accounts.find(test_)
  if (!found) throw new Error('no such account in the household fixture')
  return found
}
const PAYROLL = account((a) => a.id === 11)
const OTHER = account((a) => a.id !== PAYROLL.id && a.account_type !== 'credit' && a.account_type !== 'loan')
const CARD = account((a) => a.account_type === 'credit')
const SHARER = household.user.id
const OTHER_SHARER = 99
const [TAG, OTHER_TAG] = household.tags as [Tag, Tag]

const report = (tag: Tag): TagSummaryReport => ({
  tag: { ...tag, archived: false },
  currency: 'PHP',
  transaction_count: 0,
  spent: '1234.00',
  money_in: '0.00',
  per_day: null,
  period: null,
  by_currency: [],
  by_category: [],
  by_account: [],
  transfer_count: 0,
  unposted_count: 0,
  unconverted_count: 0,
  rate_stale: false,
  items: [],
  row_labels: [],
})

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

const extraRoutes = (): ApiRoute[] => [
  ...twoHouseholds(),
  ...accountDetailRoutes(household, PAYROLL.id),
  ...accountDetailRoutes(household, OTHER.id),
  apiRoute<TagSummaryReport>('GET', `/tags/${TAG.id}/summary`, report(TAG)),
  apiRoute<TagSummaryReport>('GET', `/tags/${OTHER_TAG.id}/summary`, report(OTHER_TAG)),
  periodSummaryRoute(household),
]

async function open(page: Page, data: HouseholdData = household, extra: ApiRoute[] = []): Promise<void> {
  await page.clock.install({ time: HOUSEHOLD_NOW })
  await mockHousehold(page, data)
  await addRoutes(page, [...extraRoutes(), ...extra])
}

const onPath = (path: string) => (url: URL) => url.pathname === `/api/v1${path}`

/** Holds every call to `path` until `release`, then answers it as the mocks do. */
async function hold(page: Page, path: string): Promise<{ release: () => void; calls: () => Request[] }> {
  let release: () => void = () => undefined
  const gate = new Promise<void>((resolve) => (release = resolve))
  const calls: Request[] = []
  await page.route(onPath(path), async (route: Route) => {
    calls.push(route.request())
    await gate
    await route.fallback().catch(() => undefined)
  })
  return { release, calls: () => calls }
}

/** Refuses or fails every call to `path` with `status` until `mend`. */
async function fail(page: Page, path: string, status: number): Promise<{ mend: () => void }> {
  let failing = true
  await page.route(onPath(path), async (route: Route) => {
    if (!failing) return route.fallback()
    await route.fulfill({ status, contentType: 'application/json', body: JSON.stringify({ detail: 'Made-up refusal' }) })
  })
  return { mend: () => (failing = false) }
}

/** Moves within the app, as a link does: no reload. */
const go = (page: Page, to: string): Promise<void> =>
  page.evaluate((path) => {
    window.history.pushState({}, '', path)
  }, to)

const spinners = (page: Page): Locator => page.locator('.loading-spinner, .animate-spin, [data-testid="spinner"]')
const retryButtons = (page: Page): Locator => page.getByRole('button', { name: /^(Try again|Retry)$/ })
const loadingAnnounced = (page: Page): Locator => page.getByRole('status').filter({ hasText: /^Loading/ }).first()

/** A figure or row only this view shows, once it has loaded. */
interface Covered {
  name: string
  path: string
  /** The request whose reply brings the page's figures. */
  feed: string
  figures: (page: Page) => Locator
  outline: (page: Page) => Locator
}

const PAGES: Covered[] = [
  { name: 'Home', path: '/', feed: '/dashboard/snapshot', figures: (p) => p.getByTestId('leading-figure-amount'), outline: (p) => p.getByTestId('leading-figure-pending') },
  { name: 'Accounts', path: '/accounts', feed: '/accounts/', figures: (p) => p.getByTestId('account-card').first(), outline: (p) => p.getByTestId('accounts-outline') },
  {
    name: "one account's page",
    path: `/accounts/${PAYROLL.id}`,
    feed: `/accounts/${PAYROLL.id}`,
    figures: (p) => p.getByTestId('account-detail-balance'),
    outline: (p) => p.getByTestId('account-loading'),
  },
  {
    name: 'Household',
    path: `/accounts/household?sharer=${SHARER}`,
    feed: `/household/${SHARER}/dashboard`,
    figures: (p) => p.getByTestId('household-dashboard'),
    outline: (p) => p.getByRole('status').filter({ hasText: 'Loading this Household' }),
  },
  { name: 'Transactions', path: '/transactions', feed: '/transactions/', figures: (p) => p.locator('[data-transaction-id]').first(), outline: (p) => p.getByTestId('transactions-outline') },
  { name: 'Allocations', path: '/allocations?tab=budgets', feed: '/allocations/', figures: (p) => p.getByText('Dining out').first(), outline: (p) => p.getByTestId('allocations-outline') },
  { name: 'Forecast', path: '/forecast', feed: '/forecast/timeline', figures: (p) => p.getByRole('heading', { name: 'Scheduled items' }), outline: (p) => p.getByTestId('forecast-outline') },
  { name: "a tag's page", path: `/tags/${TAG.id}`, feed: `/tags/${TAG.id}/summary`, figures: (p) => p.getByTestId('tag-summary-title'), outline: (p) => p.getByTestId('tag-summary-loading') },
]

/** Loads a page, leaves it, and lets RTK Query drop what it read. */
async function visitAndLeave(page: Page, covered: Covered): Promise<void> {
  await page.goto(covered.path)
  await expect(covered.figures(page)).toBeVisible({ timeout: READY_MS })
  await page.waitForLoadState('networkidle')
  await go(page, covered.path === '/' ? '/forecast' : '/')
  await expect(page).not.toHaveURL(new RegExp(`${covered.path.replace('?', '\\?')}$`))
  await page.waitForLoadState('networkidle')
  await page.clock.fastForward(CACHE_GONE_MS)
}

// ─── AC1 ────────────────────────────────────────────────────────────────────────────────────────

test.describe('returning shows the last content', () => {
  for (const covered of PAGES) {
    test(covered.name, async ({ page }) => {
      await open(page)
      await visitAndLeave(page, covered)
      const held = await hold(page, covered.feed)
      await go(page, covered.path)
      await expect(covered.figures(page)).toBeVisible()
      await expect.poll(() => held.calls().length, 'fresh figures are asked for').toBeGreaterThan(0)
      await expect(covered.figures(page)).toBeVisible()
      await expect(covered.outline(page)).toHaveCount(0)
      held.release()
      await expect(covered.figures(page)).toBeVisible()
    })
  }
})

test("a loan card's figures show at once on return", async ({ page }) => {
  await open(page, withLoan(household), [loanScheduleRoute()])
  const covered: Covered = { name: 'loan', path: '/accounts', feed: '/accounts/17/loan-schedule', figures: (p) => p.getByTestId('loan-owed'), outline: (p) => p.getByText('Loading loan details...') }
  await visitAndLeave(page, covered)
  const held = await hold(page, covered.feed)
  await go(page, covered.path)
  await expect(covered.figures(page)).toBeVisible()
  await expect.poll(() => held.calls().length).toBeGreaterThan(0)
  await expect(covered.outline(page)).toHaveCount(0)
  held.release()
})

test('refreshing an open page keeps its figures', async ({ page }) => {
  await open(page)
  await page.goto('/')
  const tile = page.getByTestId('quick-balance-tile').first()
  await expect(tile).toBeVisible({ timeout: READY_MS })
  await page.waitForLoadState('networkidle')
  const held = await hold(page, '/dashboard/quick-balances')
  await page.evaluate(() => window.dispatchEvent(new Event('focus')))
  await expect.poll(() => held.calls().length).toBeGreaterThan(0)
  await expect(tile).toBeVisible()
  await expect(page.getByTestId('quick-balances-pending')).toHaveCount(0)
  held.release()
})

test.describe('Manila rollover keeps prior-day figures out of the new view', () => {
  const nextDay = async (page: Page): Promise<void> => {
    await page.clock.setFixedTime(new Date('2026-03-13T00:00:30+08:00'))
    await page.evaluate(() => window.dispatchEvent(new Event('focus')))
  }

  test("Transactions' Subscriptions and Installments", async ({ page }) => {
    await open(page)
    await page.goto('/transactions')
    await expect(page.locator('[data-transaction-id]').first()).toBeVisible({ timeout: READY_MS })
    await page.getByTestId('due-section-toggle').click()
    const badge = (tab: string): Locator => page.getByTestId(`due-${tab}-count`)
    await expect(badge('subscriptions')).not.toHaveText('…')
    await expect(badge('installments')).not.toHaveText('…')
    await page.waitForLoadState('networkidle')
    await hold(page, '/dashboard/due')
    await hold(page, '/budget-entries/installment-plans')
    await hold(page, '/transactions/')
    await nextDay(page)
    await expect(badge('subscriptions')).toHaveText('…')
    await expect(badge('installments')).toHaveText('…')
  })

  test("Home's period totals", async ({ page }) => {
    await open(page)
    await page.goto('/')
    await expect(page.getByTestId('period-income')).toBeVisible({ timeout: READY_MS })
    await page.waitForLoadState('networkidle')
    const held = await hold(page, '/transactions/summary/period')
    await nextDay(page)
    await expect(page.getByTestId('period-income-pending')).toBeVisible()
    await expect(page.getByTestId('period-income')).toHaveCount(0)
    await expect(page.getByTestId('leading-figure-amount')).toBeVisible()
    held.release()
    await expect(page.getByTestId('period-income')).toBeVisible()
  })

  test('the Accounts list', async ({ page }) => {
    await open(page)
    await page.goto('/accounts')
    await expect(page.getByTestId('account-card').first()).toBeVisible({ timeout: READY_MS })
    await page.waitForLoadState('networkidle')
    const held = await hold(page, '/accounts/')
    await nextDay(page)
    await expect(page.getByTestId('accounts-outline')).toBeVisible()
    await expect(page.getByTestId('account-card')).toHaveCount(0)
    await expect(page.getByRole('heading', { level: 1, name: 'Accounts' })).toBeVisible()
    held.release()
    await expect(page.getByTestId('account-card').first()).toBeVisible()
  })
})

// ─── AC2 ────────────────────────────────────────────────────────────────────────────────────────

test.describe('first visit shows an outline', () => {
  for (const covered of PAGES) {
    test(covered.name, async ({ page }) => {
      await open(page)
      const held = await hold(page, covered.feed)
      await page.goto(covered.path)
      await expect(covered.outline(page).first()).toBeAttached({ timeout: READY_MS })
      await expect(loadingAnnounced(page)).toBeAttached()
      await expect.poll(() => held.calls().length).toBeGreaterThan(0)
      await expect(spinners(page)).toHaveCount(0)
      await expect(covered.figures(page)).toHaveCount(0)
      held.release()
      await expect(covered.figures(page)).toBeVisible()
    })
  }
})

test.describe('changing a selection loads only the affected sections', () => {
  const many: HouseholdData = {
    ...household,
    transactions: [
      ...household.transactions,
      ...Array.from({ length: 30 }, (_, i): Transaction => ({ ...household.transactions[1], id: 90_000 + i }) as Transaction),
    ],
  }

  test('a Transactions filter', async ({ page }) => {
    await open(page)
    await page.goto('/transactions')
    const rows = page.locator('[data-transaction-id]')
    await expect(rows.first()).toBeVisible({ timeout: READY_MS })
    await page.waitForLoadState('networkidle')
    const held = await hold(page, '/transactions/')
    await page.getByPlaceholder('Search', { exact: true }).fill('Grab')
    await expect(page.getByTestId('transactions-outline')).toBeVisible()
    await expect(rows).toHaveCount(0)
    await expect(page.getByTestId('due-section')).toBeVisible()
    await expect(page.getByPlaceholder('Search', { exact: true })).toBeVisible()
    held.release()
    await expect(rows.first()).toBeVisible()
  })

  test('a Transactions page number', async ({ page }) => {
    await open(page, many)
    await page.goto('/transactions')
    const rows = page.locator('[data-transaction-id]')
    await expect(rows.first()).toBeVisible({ timeout: READY_MS })
    await page.waitForLoadState('networkidle')
    const held = await hold(page, '/transactions/')
    const pager = page.getByTestId('transactions-pager')
    await pager.getByRole('button', { name: 'Next' }).click()
    await expect(page.getByTestId('transactions-outline')).toBeVisible()
    await expect(rows).toHaveCount(0)
    await expect(pager).toBeVisible()
    await expect(page.getByTestId('due-section')).toBeVisible()
    held.release()
    await expect(rows.first()).toBeVisible()
  })

  test('a Home period', async ({ page }) => {
    await open(page)
    await page.goto('/')
    await expect(page.getByTestId('period-income')).toBeVisible({ timeout: READY_MS })
    await page.waitForLoadState('networkidle')
    const held = await hold(page, '/transactions/summary/period')
    await page.getByTestId('leading-figure').page().getByText('week', { exact: true }).click()
    await expect(page.getByTestId('period-income-pending')).toBeVisible()
    await expect(page.getByTestId('period-income')).toHaveCount(0)
    await expect(page.getByTestId('leading-figure-amount')).toBeVisible()
    await expect(page.getByTestId('quick-balance-tile').first()).toBeVisible()
    held.release()
    await expect(page.getByTestId('period-income')).toBeVisible()
  })
})

test('reloading a loaded page starts with an outline', async ({ page }) => {
  await open(page)
  await page.goto('/')
  await expect(page.getByTestId('leading-figure-amount')).toBeVisible({ timeout: READY_MS })
  await page.waitForLoadState('networkidle')
  const held = await hold(page, '/dashboard/snapshot')
  await page.reload()
  await expect(page.getByTestId('leading-figure-pending')).toBeVisible({ timeout: READY_MS })
  await expect(page.getByTestId('leading-figure-amount')).toHaveCount(0)
  held.release()
})

test.describe('switching resources keeps the previous figures out', () => {
  const cases = [
    { name: 'an account', from: PAGES[2], to: `/accounts/${OTHER.id}`, feed: `/accounts/${OTHER.id}`, previous: (p: Page) => p.getByTestId('account-detail-balance'), outline: PAGES[2].outline },
    { name: 'a Household', from: PAGES[3], to: `/accounts/household?sharer=${OTHER_SHARER}`, feed: `/household/${OTHER_SHARER}/dashboard`, previous: PAGES[3].figures, outline: PAGES[3].outline },
    { name: 'a tag', from: PAGES[7], to: `/tags/${OTHER_TAG.id}`, feed: `/tags/${OTHER_TAG.id}/summary`, previous: PAGES[7].figures, outline: PAGES[7].outline },
  ]
  for (const item of cases) {
    test(item.name, async ({ page }) => {
      await open(page)
      await page.goto(item.from.path)
      await expect(item.from.figures(page)).toBeVisible({ timeout: READY_MS })
      await page.waitForLoadState('networkidle')
      const held = await hold(page, item.feed)
      await go(page, item.to)
      await expect(item.outline(page).first()).toBeAttached()
      await expect(item.previous(page)).toHaveCount(0)
      held.release()
      await expect(item.previous(page)).toBeVisible()
    })
  }
})

// ─── AC3 ────────────────────────────────────────────────────────────────────────────────────────

/** Presses every Try again on the page until none is left. */
async function tryAgain(page: Page): Promise<void> {
  await expect
    .poll(async () => {
      if ((await retryButtons(page).count()) > 0) await retryButtons(page).first().click({ timeout: 1000 }).catch(() => undefined)
      return retryButtons(page).count()
    })
    .toBe(0)
}

test.describe('failed refresh keeps figures', () => {
  for (const covered of PAGES) {
    test(covered.name, async ({ page }) => {
      await open(page)
      await visitAndLeave(page, covered)
      const failing = await fail(page, covered.feed, 500)
      await go(page, covered.path)
      await expect(retryButtons(page).first()).toBeVisible()
      await expect(covered.figures(page)).toBeVisible()
      failing.mend()
      await tryAgain(page)
      await expect(covered.figures(page)).toBeVisible()
    })
  }
})

test.describe('unavailable data clears old figures', () => {
  const gone = [
    { name: 'account', covered: PAGES[2], status: 404, message: (p: Page) => p.getByTestId('account-not-found') },
    { name: 'tag', covered: PAGES[7], status: 404, message: (p: Page) => p.getByTestId('tag-summary-not-found') },
  ]
  for (const item of gone) {
    test(item.name, async ({ page }) => {
      await open(page)
      await visitAndLeave(page, item.covered)
      const failing = await fail(page, item.covered.feed, item.status)
      await go(page, item.covered.path)
      await expect(item.message(page)).toBeVisible()
      await expect(item.covered.figures(page)).toHaveCount(0)
      failing.mend()
      await go(page, '/')
      await page.clock.fastForward(CACHE_GONE_MS)
      const held = await hold(page, item.covered.feed)
      await go(page, item.covered.path)
      await expect.poll(() => held.calls().length).toBeGreaterThan(0)
      await expect(item.covered.figures(page)).toHaveCount(0)
      held.release()
      await expect(item.covered.figures(page)).toBeVisible()
    })
  }

  for (const status of [400, 404]) {
    test(`Forecast's pinned account on ${status}`, async ({ page }) => {
      const data = withMainAccount(household)
      const timeline = queryRoute<CashflowTimeline>('GET', '/forecast/timeline', (q) =>
        q.get('account_id') === null ? data.timeline : { ...data.timeline, account: { account_id: PAYROLL.id, account_name: PAYROLL.name, currency: PAYROLL.currency } },
      )
      await open(page, data, [timeline])
      // Only the pinned account's figures are labelled with its name.
      const pinned = page.getByText(`Opening · ${PAYROLL.name}`)
      await page.goto('/forecast')
      await expect(pinned).toBeVisible({ timeout: READY_MS })
      await page.waitForLoadState('networkidle')
      await go(page, '/allocations')
      await page.waitForLoadState('networkidle')
      await page.clock.fastForward(CACHE_GONE_MS)

      // The pinned read is refused: its figures go, and all cash accounts show instead.
      let refusing = true
      await page.route(onPath('/forecast/timeline'), async (route) => {
        if (refusing && new URL(route.request().url()).searchParams.has('account_id')) {
          await route.fulfill({ status, contentType: 'application/json', body: JSON.stringify({ detail: 'Made-up refusal' }) })
          return
        }
        await route.fallback()
      })
      await go(page, '/forecast')
      await expect(page.getByTestId('main-account-lost')).toBeVisible()
      await expect(page.getByRole('heading', { name: 'Scheduled items' })).toBeVisible()
      await expect(pinned).toHaveCount(0)

      // Leaving and coming back: the refused figures stay gone while the pinned read is asked again.
      refusing = false
      await go(page, '/allocations')
      await page.clock.fastForward(CACHE_GONE_MS)
      const held = await hold(page, '/forecast/timeline')
      await go(page, '/forecast')
      await expect.poll(() => held.calls().length).toBeGreaterThan(0)
      await expect(page.getByTestId('forecast-outline')).toBeVisible()
      await expect(pinned).toHaveCount(0)
      held.release()
      await expect(pinned).toBeVisible()
    })
  }

  test('a Household whose share was withdrawn', async ({ page }) => {
    const covered = PAGES[3]
    await open(page)
    await visitAndLeave(page, covered)
    await fail(page, covered.feed, 404)
    await go(page, covered.path)
    await expect(page.getByTestId('load-failed')).toContainText('Made-up refusal')
    await expect(covered.figures(page)).toHaveCount(0)
    await go(page, '/')
    await page.clock.fastForward(CACHE_GONE_MS)
    const held = await hold(page, covered.feed)
    await go(page, covered.path)
    await expect.poll(() => held.calls().length).toBeGreaterThan(0)
    await expect(covered.figures(page)).toHaveCount(0)
  })
})

test.describe('failed first load says so', () => {
  for (const covered of PAGES) {
    test(covered.name, async ({ page }) => {
      await open(page)
      const failing = await fail(page, covered.feed, 500)
      await page.goto(covered.path)
      await expect(retryButtons(page).first()).toBeVisible({ timeout: READY_MS })
      await expect(covered.figures(page)).toHaveCount(0)
      // The rest of the page shows.
      await expect(page.locator('nav').first()).toBeVisible()
      if (covered.path === '/') await expect(page.getByTestId('period-income')).toBeVisible()
      failing.mend()
      await tryAgain(page)
      await expect(covered.figures(page)).toBeVisible()
    })
  }
})

// ─── AC4 ────────────────────────────────────────────────────────────────────────────────────────

const SECOND_TOKEN = 'e2e-second-token'
const SECOND_FIGURE = '₱111.11'
const LATE_FIGURE = '₱999,999.00'

const second: User = { ...household.user, id: household.user.id + 1, email: 'jun@example.com', first_name: 'Jun', last_name: 'Reyes' }

const snapshotWith = (available: number) => ({
  ...household.snapshot,
  balances: { ...household.snapshot.balances, by_currency: household.snapshot.balances.by_currency.map((row) => ({ ...row, available_cash: available })) },
})

interface Sessions {
  /** The first session's snapshot reads are held from now on, to answer late. */
  holdFirst: () => void
  releaseFirst: () => void
  /** The second sign-in's snapshot reads wait for this. */
  releaseSecond: () => void
  heldFirst: () => number
}

/** Mara signed in (seeded once, so a reload never signs her back in), and whoever signs in next. */
async function twoSessions(page: Page, next: User): Promise<Sessions> {
  await page.clock.install({ time: HOUSEHOLD_NOW })
  await page.addInitScript(
    ({ token, saved }: { token: string; saved: string }) => {
      if (window.sessionStorage.getItem('seeded')) return
      window.sessionStorage.setItem('seeded', '1')
      window.localStorage.setItem('access_token', token)
      window.localStorage.setItem('user', saved)
    },
    { token: 'e2e-access-token', saved: JSON.stringify(household.user) },
  )
  await mockApi(page, [
    ...householdRoutes(household),
    ...extraRoutes(),
    meRoute(household.user),
    apiRoute('POST', '/auth/logout', {}),
    apiRoute('POST', '/auth/login', { access_token: SECOND_TOKEN, token_type: 'bearer' }),
  ])
  const isSecond = (request: Request) => request.headers()['authorization'] === `Bearer ${SECOND_TOKEN}`
  await page.route(onPath('/auth/me'), (route) =>
    isSecond(route.request()) ? route.fulfill({ json: next }) : route.fallback(),
  )
  let holding = false
  let held = 0
  let releaseFirst: () => void = () => undefined
  let releaseSecond: () => void = () => undefined
  const first = new Promise<void>((resolve) => (releaseFirst = resolve))
  const later = new Promise<void>((resolve) => (releaseSecond = resolve))
  await page.route(onPath('/dashboard/snapshot'), async (route) => {
    if (isSecond(route.request())) {
      await later
      await route.fulfill({ json: snapshotWith(111.11) })
    } else if (holding) {
      held += 1
      await first
      // The page may be gone by now (an ended session reloads it).
      await route.fulfill({ json: snapshotWith(999999) }).catch(() => undefined)
    } else {
      await route.fallback()
    }
  })
  return { holdFirst: () => (holding = true), releaseFirst, releaseSecond, heldFirst: () => held }
}

async function signInAgain(page: Page): Promise<void> {
  await expect(page).toHaveURL(/\/login/, { timeout: READY_MS })
  await page.locator('input[type="email"]').fill('jun@example.com')
  await page.locator('input[type="password"]').fill('made-up-password')
  await page.locator('button[type="submit"]').click()
  await expect(page.getByTestId('leading-figure')).toBeVisible({ timeout: READY_MS })
}

async function signOut(page: Page): Promise<void> {
  await page.locator('nav').getByRole('button', { name: /MS/ }).click()
  await page.getByRole('button', { name: 'Sign out' }).click()
}

/** Mara's Home, then a return whose snapshot read stays out. */
async function leaveAReadOut(page: Page, sessions: Sessions): Promise<string> {
  await page.goto('/')
  const figure = page.getByTestId('leading-figure-amount')
  await expect(figure).toBeVisible({ timeout: READY_MS })
  const mine = (await figure.innerText()).trim()
  await page.waitForLoadState('networkidle')
  await go(page, '/forecast')
  await page.waitForLoadState('networkidle')
  await page.clock.fastForward(CACHE_GONE_MS)
  sessions.holdFirst()
  await go(page, '/')
  await expect(figure).toHaveText(mine)
  await expect.poll(sessions.heldFirst).toBeGreaterThan(0)
  return mine
}

async function expectOnlyTheSecond(page: Page, sessions: Sessions, mine: string): Promise<void> {
  const figure = page.getByTestId('leading-figure-amount')
  await expect(page.getByTestId('leading-figure-pending')).toBeVisible()
  await expect(page.getByText(mine)).toHaveCount(0)
  sessions.releaseFirst()
  await page.waitForTimeout(200)
  await expect(figure).toHaveCount(0)
  await expect(page.getByText(LATE_FIGURE)).toHaveCount(0)
  sessions.releaseSecond()
  await expect(figure).toHaveText(SECOND_FIGURE)
}

test.describe('another user sees nothing of the first', () => {
  test('after sign-out', async ({ page }) => {
    const sessions = await twoSessions(page, second)
    const mine = await leaveAReadOut(page, sessions)
    await signOut(page)
    await signInAgain(page)
    await expectOnlyTheSecond(page, sessions, mine)
  })

  test('after an ended session', async ({ page }) => {
    const sessions = await twoSessions(page, second)
    const mine = await leaveAReadOut(page, sessions)
    await page.route(onPath('/dashboard/quick-balances'), (route) =>
      route.request().headers()['authorization'] === `Bearer ${SECOND_TOKEN}`
        ? route.fallback()
        : route.fulfill({ status: 401, json: { detail: 'Session ended' } }),
    )
    await page.route(onPath('/auth/refresh'), (route) => route.fulfill({ status: 401, json: { detail: 'Session ended' } }))
    await page.evaluate(() => window.dispatchEvent(new Event('focus')))
    await signInAgain(page)
    await expectOnlyTheSecond(page, sessions, mine)
  })
})

test('signing back in starts with an outline', async ({ page }) => {
  const sessions = await twoSessions(page, household.user)
  await page.goto('/')
  const figure = page.getByTestId('leading-figure-amount')
  await expect(figure).toBeVisible({ timeout: READY_MS })
  await page.waitForLoadState('networkidle')
  await signOut(page)
  await signInAgain(page)
  await expect(page.getByTestId('leading-figure-pending')).toBeVisible()
  await expect(figure).toHaveCount(0)
  sessions.releaseSecond()
  await expect(figure).toBeVisible()
})

// ─── AC5 ────────────────────────────────────────────────────────────────────────────────────────

test('pending saves stay visible during refresh', async ({ page }) => {
  await open(page)
  const covered = PAGES[2]
  await page.goto(covered.path)
  const rows = page.getByTestId('account-transaction')
  await expect(rows.first()).toBeVisible({ timeout: READY_MS })
  await page.waitForLoadState('networkidle')
  // The save is never answered in this test.
  await page.route('**/api/v1/transactions/*', (route) => (route.request().method() === 'PUT' ? undefined : route.fallback()))
  await rows.first().getByTestId('account-transaction-open').click()
  const form = page.locator('.modal-backdrop').filter({ has: page.getByRole('heading', { level: 2, name: 'Edit transaction' }) })
  await form.locator('#transaction-amount').fill('1000')
  await form.getByRole('button', { name: 'Save changes', exact: true }).click()
  await expect(rows.first().getByTestId('row-saving')).toBeVisible()
  await go(page, '/')
  await page.clock.fastForward(CACHE_GONE_MS)
  const held = await hold(page, '/transactions/')
  await go(page, covered.path)
  await expect.poll(() => held.calls().length).toBeGreaterThan(0)
  await expect(rows.first().getByTestId('row-saving')).toHaveText('Saving…')
  held.release()
  await expect(rows.first().getByTestId('row-saving')).toBeVisible()
})

test('existing refresh triggers keep their timing', async ({ page }) => {
  await page.clock.install({ time: HOUSEHOLD_NOW })
  const api = await mockHousehold(page, household)
  await page.goto('/')
  await expect(page.getByTestId('leading-figure-amount')).toBeVisible({ timeout: READY_MS })
  await expect(page.getByTestId('quick-balance-tile').first()).toBeVisible()
  await page.waitForLoadState('networkidle')
  const paths = ['/dashboard/snapshot', '/transactions/summary/period', '/allocations/', '/forecast/timeline', '/dashboard/quick-balances']
  const counts = () => paths.map((path) => api.count('GET', path))
  const loaded = counts()
  // Nothing polls while the page stays open.
  await page.clock.fastForward(CACHE_GONE_MS)
  await page.waitForLoadState('networkidle')
  expect(counts()).toEqual(loaded)
  // Focus refetches the quick balances, as before, and nothing else.
  await page.evaluate(() => window.dispatchEvent(new Event('focus')))
  await expect.poll(() => api.count('GET', '/dashboard/quick-balances')).toBe(loaded[4] + 1)
  await page.waitForLoadState('networkidle')
  expect(counts().slice(0, 4)).toEqual(loaded.slice(0, 4))
})

test('the payment dialog waits for its fresh response', async ({ page }) => {
  const credit: CardCreditDetail = {
    account_id: CARD.id,
    name: CARD.name,
    currency: 'PHP',
    credit: null,
    rule: null,
    statements: [
      {
        close_date: '2026-02-20',
        due_date: '2026-03-13',
        due_overridden: false,
        computed_due_date: '2026-03-13',
        period_start: '2026-01-21',
        usual_start: '2026-01-21',
        usual_close: '2026-02-20',
        close_overridden: false,
        start_overridden: false,
        status: 'open',
        owed: 5000,
        clear_through: 5000,
        outstanding: 5000,
        incomplete: false,
        minimum_due: { amount: 500, remaining: 500, source: 'statement', reason: null, complete: true, assumptions: [], inputs: null },
        unposted_installments: 0,
        unposted_postable: 0,
      },
    ],
    open_cycle: null,
    unposted: null,
  }
  await open(page, household, [...accountDetailRoutes(household, CARD.id), apiRoute<CardCreditDetail>('GET', `/cards/${CARD.id}/credit`, credit)])
  const covered: Covered = { name: 'card', path: `/accounts/${CARD.id}`, feed: `/cards/${CARD.id}/credit`, figures: (p) => p.getByTestId('card-credit-panel'), outline: (p) => p.getByTestId('card-credit-panel-loading') }
  await visitAndLeave(page, covered)
  const held = await hold(page, covered.feed)
  await go(page, covered.path)
  await expect(covered.figures(page)).toBeVisible()
  await page.getByTestId('card-pay-open').click()
  await expect(page.getByTestId('card-pay-loading')).toBeVisible()
  await expect(page.getByTestId('card-pay-amount')).toHaveCount(0)
  held.release()
  await expect(page.getByTestId('card-pay-amount')).toBeVisible()
})
