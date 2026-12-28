// STU-970: a covered page keeps its last figures on screen while it refreshes, shows an outline (never another
// selection's figures) before them, and never carries figures from one signed-in visit into the next. The API is faked
// in the browser with the shared household fixture; there is no backend. A held reply is an explicit gate.
import { expect, test } from '@playwright/test'
import type { BrowserContext, Locator, Page, Request, Route } from '@playwright/test'
import type { Account, CardCredit, CardCreditDetail, HouseholdView, Tag, TagSummaryReport, Transaction, User } from '@tally-trace/shared'
import {
  HOUSEHOLD_NOW,
  accountDetailRoutes,
  household,
  householdRoutes,
  householdViewRoutes,
  loanScheduleRoute,
  mockHousehold,
  periodSummaryRoute,
  wishlistRoutes,
  withLoan,
  withMainAccount,
} from './support/fixtures/household'
import type { HouseholdData } from './support/fixtures/household'
import { addRoutes, apiRoute, meRoute, mockApi } from './support/mockApi'
import type { ApiRoute } from './support/mockApi'
import { timelineRoute } from './support/forecast'
import { avatarButton } from './support/avatarMenu'
import { dueCount } from './support/transactions'
import type { DueFilter } from './support/transactions'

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
/** A figure no first answer holds. */
const SECOND_FIGURE = '₱111.11'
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

const creditDetail: CardCreditDetail = {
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

const cardCredit: CardCredit = {
  account_id: CARD.id,
  currency: 'PHP',
  limit: 120000,
  as_of: '2026-03-12',
  available_now: 98000,
  available_with_planned: 96000,
  planned_by: '2026-04-01',
  complete: true,
  uncounted_shared: 0,
  unknown_count: 0,
  opening: { balance_owed: 22000, pending_total: 0, installment_hold: 0, missed_total: 0 },
  planned_charges_total: 0,
  missed: [],
  planned_payments: [],
  checks: [],
  fx: [],
  fx_buffer_pct: 0,
}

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

const TITLES: Record<string, string> = { '/': 'Home', '/forecast': 'Forecast', '/allocations': 'Plans' }

/**
 * Moves within the app, as a link does: no reload. A page's code is its own file (STU-985), so the page being left
 * stays until the next one has arrived: going to one of TITLES waits for its title.
 */
async function go(page: Page, to: string): Promise<void> {
  await page.evaluate((path) => {
    window.history.pushState({}, '', path)
  }, to)
  const title = TITLES[to]
  if (title) await expect(page.getByRole('heading', { level: 1, name: title })).toBeVisible({ timeout: READY_MS })
}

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

test("a loan's figures show at once on return", async ({ page }) => {
  await open(page, withLoan(household), [loanScheduleRoute()])
  const covered: Covered = { name: 'loan', path: '/accounts', feed: '/accounts/17/loan-schedule', figures: (p) => p.getByTestId('loan-next-due'), outline: (p) => p.getByText('Loading loan details...') }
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

  test("Plans' Subscriptions and Installments", async ({ page }) => {
    await open(page)
    await page.goto('/allocations?tab=recurring')
    await expect(page.getByTestId('due-section')).toBeVisible({ timeout: READY_MS })
    const badge = (tab: DueFilter) => expect.poll(() => dueCount(page, tab))
    await badge('subscriptions').not.toContain('…')
    await badge('installments').not.toContain('…')
    await page.waitForLoadState('networkidle')
    await hold(page, '/dashboard/due')
    await hold(page, '/budget-entries/installment-plans')
    await hold(page, '/transactions/')
    await nextDay(page)
    await badge('subscriptions').toContain('…')
    await badge('installments').toContain('…')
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

test('an Accounts read still out at Manila midnight is not the new day\'s list', async ({ page }) => {
  await open(page)
  let release: () => void = () => undefined
  const gate = new Promise<void>((resolve) => (release = resolve))
  const reads: string[] = []
  const stale = household.accounts.map((a) => (a.id === PAYROLL.id ? { ...a, name: 'Yesterday payroll' } : a))
  await page.route(
    (url) => url.pathname === '/api/v1/accounts/' && !url.searchParams.has('is_active'),
    async (route) => {
      reads.push(route.request().url())
      if (reads.length > 1) return route.fallback()
      await gate
      await route.fulfill({ json: { items: stale, total: stale.length, limit: 1000, offset: 0 } })
    },
  )
  await page.goto('/accounts')
  await expect.poll(() => reads.length).toBe(1)
  await go(page, '/forecast')
  await page.clock.setFixedTime(new Date('2026-03-13T00:00:30+08:00'))
  await go(page, '/accounts')
  await expect.poll(() => reads.length, 'the new day asks for itself').toBe(2)
  await expect(page.getByTestId('account-card').first()).toBeVisible()
  release()
  await page.waitForLoadState('networkidle')
  await expect(page.getByText('Yesterday payroll')).toHaveCount(0)
  expect(reads.join(' ')).not.toContain('manilaDay')
})

test.describe('a new Manila day outlines the card credit', () => {
  const nextDay = async (page: Page): Promise<void> => {
    await page.clock.setFixedTime(new Date('2026-03-13T00:00:30+08:00'))
    await page.evaluate(() => window.dispatchEvent(new Event('focus')))
  }
  const creditList = apiRoute<{ items: CardCredit[] }>('GET', '/cards/credit', { items: [cardCredit] })

  test("on a card's page, keeping an open payment", async ({ page }) => {
    await open(page, household, [...accountDetailRoutes(household, CARD.id), apiRoute<CardCreditDetail>('GET', `/cards/${CARD.id}/credit`, { ...creditDetail, credit: cardCredit })])
    await page.goto(`/accounts/${CARD.id}`)
    const panel = page.getByTestId('credit-facts')
    await expect(panel).toBeVisible({ timeout: READY_MS })
    await page.waitForLoadState('networkidle')
    await page.getByTestId('card-pay-open').click()
    const amount = page.getByTestId('card-pay-amount')
    await amount.fill('123')
    const held = await hold(page, `/cards/${CARD.id}/credit`)
    await nextDay(page)
    await expect(page.getByTestId('account-facts-pending')).toBeVisible()
    await expect(panel).toHaveCount(0)
    await expect(page.getByTestId('account-detail-balance')).toBeVisible()
    await expect(amount).toHaveValue('123')
    held.release()
    await expect(panel).toBeVisible()
    await expect(amount).toHaveValue('123')
  })

  test('on Accounts', async ({ page }) => {
    await open(page, household, [creditList])
    await page.goto('/accounts')
    const figures = page.getByTestId(`account-credit-${CARD.id}`)
    await expect(figures).toBeVisible({ timeout: READY_MS })
    await page.waitForLoadState('networkidle')
    const held = await hold(page, '/cards/credit')
    await nextDay(page)
    await expect(page.getByTestId(`account-credit-pending-${CARD.id}`)).toBeVisible()
    await expect(figures).toHaveCount(0)
    held.release()
    await expect(figures).toBeVisible()
  })

  test('on Allocations', async ({ page }) => {
    await open(page, household, [creditList])
    await page.goto('/allocations?tab=recurring')
    const line = page.getByTestId('kind-credit-line').first()
    await expect(line).toBeVisible({ timeout: READY_MS })
    await page.waitForLoadState('networkidle')
    const held = await hold(page, '/cards/credit')
    await nextDay(page)
    await expect(page.getByTestId('kind-credit-loading').first()).toBeVisible()
    await expect(page.getByTestId('kind-credit-line')).toHaveCount(0)
    await expect(page.locator('[data-testid^="kind-section-"]').first()).toBeVisible()
    held.release()
    await expect(line).toBeVisible()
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
    await expect(page.getByTestId('due-in-plans-link')).toBeVisible()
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
    await expect(page.getByTestId('due-in-plans-link')).toBeVisible()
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

/**
 * Refuses or fails every call to `path` with `status` until a retry button is pressed (`pressRetry`). The app also
 * reads again by itself (a section mounting on a failed read, a focus), and none of those reads may end the failure.
 */
async function failUntilPressed(page: Page, path: string, status: number): Promise<void> {
  await page.route(onPath(path), async (route: Route) => {
    if (await page.evaluate(() => document.documentElement.dataset.retryPressed === 'true')) return route.fallback()
    await route.fulfill({ status, contentType: 'application/json', body: JSON.stringify({ detail: 'Made-up refusal' }) })
  })
}

/** Presses a retry button, noting the press in the page before the app's own handler runs. */
async function pressRetry(button: Locator, options?: { timeout: number }): Promise<void> {
  const page = button.page()
  // Lets the page's own reads finish first. It has no effect on a page that has already been quiet once.
  await page.waitForLoadState('networkidle')
  await page.evaluate(() =>
    document.addEventListener(
      'click',
      (event) => {
        const pressed = event.target instanceof Element ? event.target.closest('button') : null
        if (/^(Try again|Retry)$/.test(pressed?.textContent?.trim() ?? '')) document.documentElement.dataset.retryPressed = 'true'
      },
      { capture: true },
    ),
  )
  await button.click(options)
}

/**
 * Changes the store without touching any read, so every query is rendered a second time while a retry is out.
 * RTK Query's flags differ between a refetch's first render and the next one. The render is done on return.
 */
async function renderAgain(page: Page): Promise<void> {
  await page.evaluate(() => {
    window.dispatchEvent(new Event('offline'))
    window.dispatchEvent(new Event('online'))
  })
}

/** Presses every Try again on the page until none is left. */
async function tryAgain(page: Page): Promise<void> {
  await expect
    .poll(async () => {
      if ((await retryButtons(page).count()) > 0) await pressRetry(retryButtons(page).first(), { timeout: 1000 }).catch(() => undefined)
      return retryButtons(page).count()
    })
    .toBe(0)
}

/** The same answer with `from` renamed to `to`, so a reply that replaced the figures can be told apart. */
function changed(route: string, from: string, to: string): ApiRoute {
  const found = [...householdRoutes(household), ...extraRoutes()].filter((r) => r.method === 'GET' && r.path === route).pop()
  if (!found) throw new Error(`no mock for ${route}`)
  const rename = <T,>(body: T): T => JSON.parse(JSON.stringify(body).split(from).join(to)) as T
  const { respond } = found
  return { ...found, body: rename(found.body), ...(respond ? { respond: (query: URLSearchParams) => rename(respond(query)) } : {}) }
}

const NEW_VALUES: Record<string, { from: string; to: string; shows?: string }> = {
  Home: { from: `"liquidity":${household.snapshot.balances.by_currency[0]?.liquidity}`, to: '"liquidity":111.11', shows: SECOND_FIGURE },
  Accounts: { from: PAYROLL.name, to: 'Renamed payroll' },
  "one account's page": { from: PAYROLL.name, to: 'Renamed payroll' },
  Household: { from: PAYROLL.name, to: 'Renamed payroll' },
  Transactions: { from: '"description":"', to: '"description":"Renamed record ', shows: 'Renamed record' },
  Allocations: { from: 'Dining out', to: 'Renamed envelope' },
  Forecast: { from: '"name":"', to: '"name":"Renamed event ', shows: 'Renamed event' },
  "a tag's page": { from: TAG.name, to: 'Renamed tag' },
}

for (const status of [403, 404]) {
  test(`an account refused with ${status} is not started from the list again`, async ({ page }) => {
    await open(page)
    const refusal = await fail(page, `/accounts/${PAYROLL.id}`, status)
    await page.goto('/accounts')
    const link = page.getByTestId(`account-detail-link-${PAYROLL.id}`)
    await link.click({ timeout: READY_MS })
    const title = page.getByRole('heading', { level: 1 })
    await expect(title).toHaveText("This account doesn't exist or isn't shared with you.")
    await page.waitForLoadState('networkidle')
    await page.getByTestId('account-detail-back').click()
    await expect(link).toBeVisible()
    // The failed read itself is gone too, so only what the visit remembers keeps the row's copy off the page.
    await page.clock.fastForward(CACHE_GONE_MS)
    refusal.mend()
    const held = await hold(page, `/accounts/${PAYROLL.id}`)
    await link.click()
    await expect.poll(() => held.calls().length).toBeGreaterThan(0)
    await expect(page.getByTestId('account-loading')).toBeVisible()
    await expect(page.locator('main')).not.toContainText(PAYROLL.name)
    held.release()
    await expect(title).toHaveText(PAYROLL.name)
  })
}

test.describe('failed refresh keeps figures', () => {
  for (const covered of PAGES) {
    test(covered.name, async ({ page }) => {
      await open(page)
      await visitAndLeave(page, covered)
      const held = await hold(page, covered.feed)
      await failUntilPressed(page, covered.feed, 500)
      await go(page, covered.path)
      const retry = retryButtons(page).first()
      await expect(retry).toBeVisible()
      await expect(covered.figures(page)).toBeVisible()

      const value = NEW_VALUES[covered.name]!
      const replaced = page.getByText(value.shows ?? value.to).filter({ visible: true }).first()
      await addRoutes(page, [changed(covered.feed, value.from, value.to)])
      // Two sections can share the feed (Transactions' list and its Due rows), each with its own button.
      await page.waitForLoadState('networkidle')
      const buttons = await retryButtons(page).count()
      expect(held.calls(), 'nothing gets past the failure before the press').toHaveLength(0)
      for (let i = 0; i < buttons; i++) await pressRetry(retryButtons(page).nth(i))
      await expect.poll(() => held.calls().length, 'Try again asks the server').toBeGreaterThan(0)
      // Still on screen with the notice while the reply is out, however often the page renders meanwhile.
      // Try again shows busy while its read is out. The lists' own Retry alerts have no busy state.
      for (const button of await page.getByRole('button', { name: 'Try again', exact: true }).all()) await expect(button).toBeDisabled()
      await renderAgain(page)
      // Accounts' own says "Loading…" while it asks (STU-995).
      await expect(page.getByRole('button', { name: /^(Try again|Retry|Loading…)$/ })).toHaveCount(buttons)
      await expect(covered.figures(page)).toBeVisible()
      await expect(replaced).toHaveCount(0)
      held.release()
      await expect(replaced).toBeVisible()
      await expect(retryButtons(page)).toHaveCount(0)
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
      const timeline = timelineRoute((q) =>
        q.get('account_id') === null ? data.timeline : { ...data.timeline, account: { account_id: PAYROLL.id, account_name: PAYROLL.name, currency: PAYROLL.currency } },
      )
      await open(page, data, [timeline])
      // Only the pinned account's figures are labelled with its name.
      const pinned = page.getByText(`This is ${PAYROLL.name} alone, before overflow.`)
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

  /** Another person's Household with its Dashboard, Upcoming and Monthly tabs read and still in RTK Query's cache. */
  async function sharedHousehold(page: Page): Promise<(tab: 'dashboard' | 'upcoming' | 'monthly') => Promise<void>> {
    await open(page)
    await page.goto(`/accounts/household?sharer=${OTHER_SHARER}`)
    const show = (tab: string) => page.getByTestId(`household-tab-${tab}`).click()
    await expect(page.getByTestId('household-dashboard')).toBeVisible({ timeout: READY_MS })
    await show('upcoming')
    await expect(page.getByTestId('household-upcoming-tab')).toBeVisible()
    await show('monthly')
    await expect(page.getByTestId('household-month').first()).toBeVisible()
    await show('dashboard')
    await page.waitForLoadState('networkidle')
    return show
  }

  test('a Household whose share was withdrawn', async ({ page }) => {
    const show = await sharedHousehold(page)
    await fail(page, `/household/${OTHER_SHARER}/upcoming`, 404)
    const dashboard = await hold(page, `/household/${OTHER_SHARER}/dashboard`)
    const monthly = await hold(page, `/household/${OTHER_SHARER}/monthly`)
    await show('upcoming')
    await expect(page.getByTestId('load-failed')).toContainText('Could not load what is due.')
    await expect(page.getByTestId('load-failed')).not.toContainText('Made-up refusal')
    await expect(page.getByTestId('household-upcoming-tab')).toHaveCount(0)

    await show('dashboard')
    await expect.poll(() => dashboard.calls().length).toBeGreaterThan(0)
    await expect(page.getByRole('status').filter({ hasText: 'Loading this Household' })).toBeAttached()
    await expect(page.getByTestId('household-dashboard')).toHaveCount(0)
    await show('monthly')
    await expect.poll(() => monthly.calls().length).toBeGreaterThan(0)
    await expect(page.getByTestId('household-month')).toHaveCount(0)
    // A fresh read that works unblocks its own section.
    monthly.release()
    await expect(page.getByTestId('household-month').first()).toBeVisible()
    dashboard.release()
    await show('dashboard')
    await expect(page.getByTestId('household-dashboard')).toBeVisible()
  })

  test('a Household reply asked for before the share was withdrawn', async ({ page }) => {
    const show = await sharedHousehold(page)
    const gates: Array<() => void> = []
    await page.route(onPath(`/household/${OTHER_SHARER}/monthly`), async (route) => {
      await new Promise<void>((resolve) => gates.push(resolve))
      await route.fallback()
    })
    await show('monthly')
    await expect.poll(() => gates.length).toBe(1)
    await fail(page, `/household/${OTHER_SHARER}/upcoming`, 404)
    await show('upcoming')
    await expect(page.getByTestId('load-failed')).toContainText('Could not load what is due.')
    await expect(page.getByTestId('load-failed')).not.toContainText('Made-up refusal')
    await show('monthly')
    await expect(page.getByTestId('household-month')).toHaveCount(0)
    gates[0]!()
    await expect.poll(() => gates.length, 'the late reply does not count, so it asks again').toBe(2)
    await expect(page.getByTestId('household-month')).toHaveCount(0)
    gates[1]!()
    await expect(page.getByTestId('household-month').first()).toBeVisible()
  })
})

test.describe('failed first load says so', () => {
  for (const covered of PAGES) {
    test(covered.name, async ({ page }) => {
      await open(page)
      await failUntilPressed(page, covered.feed, 500)
      await page.goto(covered.path)
      await expect(retryButtons(page).first()).toBeVisible({ timeout: READY_MS })
      await expect(covered.figures(page)).toHaveCount(0)
      // The rest of the page shows.
      await expect(avatarButton(page)).toBeVisible()
      if (covered.path === '/') await expect(page.getByTestId('period-income')).toBeVisible()
      await tryAgain(page)
      await expect(covered.figures(page)).toBeVisible()
    })
  }
})

test('the Due section whose first load fails offers its own retry', async ({ page }) => {
  await open(page)
  await failUntilPressed(page, '/dashboard/due', 500)
  await page.goto('/allocations?tab=recurring')
  await expect(page.locator('[data-testid^="kind-section-"]').first()).toBeVisible({ timeout: READY_MS })
  const failed = page.getByTestId('due-load-failed')
  await expect(failed.getByRole('button', { name: 'Try again' })).toBeVisible()
  await expect(failed).toContainText('Could not load what is due.')
  await pressRetry(failed.getByRole('button', { name: 'Try again' }))
  await expect(failed).toHaveCount(0)
  await expect.poll(() => dueCount(page, 'subscriptions')).not.toContain('…')
})

test('the Due section keeps its notice until a retry works', async ({ page }) => {
  await open(page)
  const due: Covered = { name: 'the due list', path: '/allocations?tab=recurring', feed: '/dashboard/due', figures: (p) => p.getByTestId('due-list'), outline: (p) => p.getByTestId('due-outline') }
  await visitAndLeave(page, due)
  const held = await hold(page, '/dashboard/due')
  await failUntilPressed(page, '/dashboard/due', 500)
  await go(page, due.path)
  const notice = page.getByTestId('refresh-notice')
  const retry = notice.getByRole('button', { name: 'Try again' })
  await expect(retry).toBeEnabled()
  await pressRetry(retry)
  await expect.poll(() => held.calls().length).toBeGreaterThan(0)
  await expect(retry).toBeDisabled()
  await renderAgain(page)
  await expect(notice).toBeVisible()
  held.release()
  await expect(notice).toHaveCount(0)
})

test('Household views that fail on Accounts offer their own retry', async ({ page }) => {
  await open(page)
  await failUntilPressed(page, '/household/', 500)
  await page.goto('/accounts')
  await expect(page.getByTestId('account-card').first()).toBeVisible({ timeout: READY_MS })
  const failed = page.getByTestId('household-views-failed')
  await expect(failed).toContainText('Could not load your Households.')
  await pressRetry(failed.getByRole('button', { name: 'Try again' }))
  await expect(page.getByTestId('household-manage-link')).toBeVisible()
  await expect(failed).toHaveCount(0)
  await expect(page.getByTestId('account-card').first()).toBeVisible()
})

// ─── AC4 ────────────────────────────────────────────────────────────────────────────────────────

const SECOND_TOKEN = 'e2e-second-token'
const LATE_FIGURE = '₱999,999.00'

const second: User = { ...household.user, id: household.user.id + 1, email: 'jun@example.com', first_name: 'Jun', last_name: 'Reyes' }

const snapshotWith = (liquidity: number) => ({
  ...household.snapshot,
  balances: { ...household.snapshot.balances, by_currency: household.snapshot.balances.by_currency.map((row) => ({ ...row, liquidity })) },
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
  await avatarButton(page).click()
  await page.getByRole('menuitem', { name: 'Sign out' }).click()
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
    // A focus while the last read of the balances is still out joins it, so focus until the refused one goes.
    await expect
      .poll(async () => {
        await page.evaluate(() => window.dispatchEvent(new Event('focus'))).catch(() => undefined)
        return page.url()
      })
      .toMatch(/\/login/)
    await signInAgain(page)
    await expectOnlyTheSecond(page, sessions, mine)
  })
})

test.describe('a session change in another tab ends this tab\'s visit', () => {
  const MINE = PAYROLL.name
  const THEIRS = 'Jun payroll'

  /** Two tabs of one browser, sharing storage. Each answers by the token sent: Mara's figures, or Jun's. */
  async function twoTabs(context: BrowserContext, page: Page, signedInMara: boolean) {
    const other = await context.newPage()
    let release: () => void = () => undefined
    const gate = new Promise<void>((resolve) => (release = resolve))
    let holding = false
    let held = 0
    const theirs = household.accounts.map((a) => (a.id === PAYROLL.id ? { ...a, name: THEIRS } : a))
    for (const tab of [page, other]) {
      await tab.clock.install({ time: HOUSEHOLD_NOW })
      await mockApi(tab, [...householdRoutes(household), ...extraRoutes(), meRoute(household.user), apiRoute('POST', '/auth/logout', {})])
      const isJun = (request: Request) => request.headers()['authorization'] === `Bearer ${SECOND_TOKEN}`
      await tab.route(onPath('/auth/login'), (route) => {
        const jun = (route.request().postData() ?? '').includes('jun')
        return route.fulfill({ json: { access_token: jun ? SECOND_TOKEN : 'e2e-access-token', token_type: 'bearer' } })
      })
      await tab.route(onPath('/auth/me'), (route) => (isJun(route.request()) ? route.fulfill({ json: second }) : route.fallback()))
      await tab.route(onPath('/accounts/'), async (route) => {
        if (isJun(route.request())) return route.fulfill({ json: { items: theirs, total: theirs.length, limit: 1000, offset: 0 } })
        if (holding) {
          held += 1
          await gate
        }
        await route.fallback()
      })
    }
    if (signedInMara) {
      // Seeded once per browser, before either tab's app runs.
      await context.addInitScript(
        ({ token, saved }: { token: string; saved: string }) => {
          if (window.localStorage.getItem('seeded')) return
          window.localStorage.setItem('seeded', '1')
          window.localStorage.setItem('access_token', token)
          window.localStorage.setItem('user', saved)
        },
        { token: 'e2e-access-token', saved: JSON.stringify(household.user) },
      )
    }
    return { other, holdMara: () => (holding = true), release, heldMara: () => held }
  }

  async function signIn(tab: Page, email: string): Promise<void> {
    await tab.locator('input[type="email"]').fill(email)
    await tab.locator('input[type="password"]').fill('made-up-password')
    await tab.locator('button[type="submit"]').click()
    await expect(tab.getByTestId('leading-figure')).toBeVisible({ timeout: READY_MS })
  }

  /** Mara's Accounts, then a return whose list read stays out. */
  async function leaveMaraReadOut(tab: Page, holdMara: () => void, heldMara: () => number): Promise<void> {
    await go(tab, '/accounts')
    await expect(tab.getByText(MINE).first()).toBeVisible({ timeout: READY_MS })
    await tab.waitForLoadState('networkidle')
    await go(tab, '/forecast')
    await tab.waitForLoadState('networkidle')
    holdMara()
    await go(tab, '/accounts')
    await expect(tab.getByText(MINE).first()).toBeVisible()
    await expect.poll(heldMara).toBeGreaterThan(0)
  }

  /** This tab has ended Mara's visit; signing in here again shows Jun's figures only. */
  async function expectEnded(tab: Page, release: () => void): Promise<void> {
    await expect(tab).toHaveURL(/\/login/)
    await expect(tab.getByText(MINE)).toHaveCount(0)
    release()
    await tab.waitForTimeout(200)
    await expect(tab.getByText(MINE)).toHaveCount(0)
  }

  test('after a sign-out and another sign-in there', async ({ context, page }) => {
    const tabs = await twoTabs(context, page, true)
    await page.goto('/')
    await tabs.other.goto('/')
    await leaveMaraReadOut(page, tabs.holdMara, tabs.heldMara)
    await signOut(tabs.other)
    await expect(page).toHaveURL(/\/login/)
    await signIn(tabs.other, 'jun@example.com')
    await expectEnded(page, tabs.release)
    // The other tab's session is left alone.
    expect(await tabs.other.evaluate(() => window.localStorage.getItem('access_token'))).toBe(SECOND_TOKEN)
    await go(tabs.other, '/accounts')
    await expect(tabs.other.getByText(THEIRS).first()).toBeVisible()
    await page.reload()
    // Sign-in sends a signed-in tab home. React 19 does it a moment after drawing sign-in, not in the same step (STU-984).
    await expect(page).toHaveURL(/:\d+\/$/)
    await go(page, '/accounts')
    await expect(page.getByText(THEIRS).first()).toBeVisible({ timeout: READY_MS })
    await expect(page.getByText(MINE)).toHaveCount(0)
    await expect(tabs.other.getByText(THEIRS).first()).toBeVisible()
  })

  test('after someone else signs in over it', async ({ context, page }) => {
    const tabs = await twoTabs(context, page, false)
    // This tab waits at sign-in while Mara signs in on the first.
    await tabs.other.goto('/login')
    await page.goto('/login')
    await signIn(page, household.user.email)
    await expect(tabs.other.locator('input[type="email"]')).toBeVisible()
    await leaveMaraReadOut(page, tabs.holdMara, tabs.heldMara)
    await signIn(tabs.other, 'jun@example.com')
    await expectEnded(page, tabs.release)
    expect(await tabs.other.evaluate(() => window.localStorage.getItem('access_token'))).toBe(SECOND_TOKEN)
    await go(tabs.other, '/accounts')
    await expect(tabs.other.getByText(THEIRS).first()).toBeVisible()
  })

  test('a refreshed token for the same person does not', async ({ context, page }) => {
    const tabs = await twoTabs(context, page, true)
    await page.goto('/accounts')
    await tabs.other.goto('/')
    await expect(page.getByText(MINE).first()).toBeVisible({ timeout: READY_MS })
    await tabs.other.evaluate(() => {
      window.localStorage.setItem('access_token', 'e2e-refreshed-token')
      window.localStorage.setItem('user', window.localStorage.getItem('user') ?? '')
    })
    await page.waitForTimeout(200)
    await expect(page).toHaveURL(/\/accounts/)
    await expect(page.getByText(MINE).first()).toBeVisible()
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
  await rows.first().getByTestId('row-open').click()
  const form = page.locator('.modal-backdrop').filter({ has: page.getByRole('heading', { level: 2, name: 'Edit entry' }) })
  await form.locator('#transaction-amount').fill('1000')
  await form.getByRole('button', { name: 'Save', exact: true }).click()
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
  await addRoutes(page, wishlistRoutes(household))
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

  // Switching tabs within Allocations reads nothing again; only a return to the page does.
  const tabbed = ['/allocations/ranked', '/wishlist/free-flow', '/wishlist', '/wishlist/plan']
  const reads = () => tabbed.map((path) => api.count('GET', path))
  const open_ = async (name: string) => {
    await page.getByRole('button', { name, exact: true }).click()
    await page.waitForLoadState('networkidle')
  }
  await go(page, '/allocations?tab=savings')
  await expect.poll(() => api.count('GET', '/allocations/ranked')).toBeGreaterThan(0)
  await open_('Wishlist')
  await open_('Savings')
  const once = reads()
  await open_('Budgets')
  await open_('Savings')
  await open_('Wishlist')
  await open_('Savings')
  expect(reads()).toEqual(once)
  await go(page, '/')
  await page.waitForLoadState('networkidle')
  await go(page, '/allocations?tab=savings')
  await expect.poll(() => api.count('GET', '/allocations/ranked')).toBe(once[0]! + 1)
  await expect.poll(() => api.count('GET', '/wishlist/free-flow')).toBe(once[1]! + 1)
})

// The return read through the real route asks exactly as the first one did: address, cache mode and headers.
test.describe('a return read is an ordinary read', () => {
  for (const covered of PAGES) {
    test(covered.name, async ({ page }) => {
      await open(page)
      await page.addInitScript(() => {
        const send = window.fetch.bind(window)
        const log: string[] = []
        Object.assign(window, { sent: log })
        window.fetch = (input, init) => {
          const request = new Request(input, init)
          log.push(JSON.stringify({ method: request.method, url: request.url, cache: request.cache, headers: [...request.headers].sort() }))
          return send(input, init)
        }
      })
      const sent = async (): Promise<string[]> => {
        const all = await page.evaluate(() => (window as unknown as { sent: string[] }).sent)
        const feed = new RegExp(`/api/v1${covered.feed}(\\?|")`)
        return all.filter((line) => line.startsWith('{"method":"GET"') && feed.test(line))
      }
      await page.goto(covered.path)
      await expect(covered.figures(page)).toBeVisible({ timeout: READY_MS })
      await page.waitForLoadState('networkidle')
      const first = await sent()
      await go(page, covered.path === '/' ? '/forecast' : '/')
      await page.waitForLoadState('networkidle')
      await page.clock.fastForward(CACHE_GONE_MS)
      const before = (await sent()).length
      await go(page, covered.path)
      await expect.poll(async () => (await sent()).length).toBeGreaterThan(before)
      await page.waitForLoadState('networkidle')
      const again = (await sent()).slice(before)
      for (const line of again) expect(first).toContain(line)
    })
  }
})

test('the payment dialog waits for its fresh response', async ({ page }) => {
  await open(page, household, [...accountDetailRoutes(household, CARD.id), apiRoute<CardCreditDetail>('GET', `/cards/${CARD.id}/credit`, { ...creditDetail, credit: cardCredit })])
  const covered: Covered = { name: 'card', path: `/accounts/${CARD.id}`, feed: `/cards/${CARD.id}/credit`, figures: (p) => p.getByTestId('credit-facts'), outline: (p) => p.getByTestId('account-facts-pending') }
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
