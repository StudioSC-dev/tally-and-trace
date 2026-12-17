// STU-917: the Due card's Upcoming tab lists only what is still to come. Its transactions request (`GET /transactions/`
// for T+1 to T+30) carries `is_posted=false`, so a transaction already marked Posted leaves the tab and its badge, which
// reads the server's `total`. The Scheduled view keeps listing posted future transactions. The API is faked in the
// browser from the shared household fixture (`withDueRows` draws only the named rows), and the faked
// `GET /transactions/` filters by `is_posted` as the API does; there is no backend.
import { expect, test } from '@playwright/test'
import type { Locator, Page } from '@playwright/test'
import type { FullTransaction, PaginatedResponse, ScheduledList, Transaction } from '@tally-trace/shared'
import {
  DUE_OPEN_IDS,
  dueRowRoutes,
  household,
  householdDialogRoutes,
  householdSaveRoutes,
  mockHousehold,
  withNothingDue,
  scheduledFor,
  transactionsFor,
  withDueRows,
} from './support/fixtures/household'
import type { HouseholdData } from './support/fixtures/household'
import { addRoutes, errorRoute, queryRoute } from './support/mockApi'
import type { ApiMock } from './support/mockApi'
import { shot } from './support/shot'
import { expandDue } from './support/transactions'

type Tab = 'due' | 'not-posted' | 'upcoming' | 'subscriptions' | 'installments'

/** The household's Manila day is 2026-03-12, so the Upcoming window is 13 March to 11 April. */
const WINDOW_START = '2026-03-13T00:00:00Z'
const WINDOW_END = '2026-04-11T23:59:59.999999Z'
const POSTED_ID = 99171
const POSTED_NAME = 'Savings top-up, posted'
const UNPOSTED_NAME = 'Condo dues'

/** The unposted future transaction `withDueRows` adds, as a full row. */
function unpostedFuture(data: HouseholdData): FullTransaction {
  const row = data.transactions.find((t): t is FullTransaction => t.view === 'full' && t.id === DUE_OPEN_IDS.upcomingFull)
  if (!row) throw new Error('the fixture has no unposted Upcoming transaction')
  return row
}

/** The same row, already posted (a transfer posted ahead of its date): dated T+9 with a posting date of today. */
const postedFuture = (data: HouseholdData): FullTransaction => ({
  ...unpostedFuture(data),
  id: POSTED_ID,
  description: POSTED_NAME,
  transaction_date: '2026-03-21T00:00:00',
  is_posted: true,
  posting_date: '2026-03-12T00:00:00',
})

/** The household with the named Due parts, and `extra` rows added to its transactions. */
const withRows = (parts: Parameters<typeof withDueRows>[1], extra: readonly Transaction[] = []): HouseholdData => {
  const data = withDueRows(household, parts)
  return { ...data, transactions: [...extra, ...data.transactions] }
}

/** Signs in, fakes the API from `data` (the faked list reads `data` on each call), opens Transactions and the Due card. */
async function openDue(page: Page, data: HouseholdData, tab: Tab = 'upcoming', extraRoutes: Parameters<typeof addRoutes>[1] = []): Promise<ApiMock> {
  const api = await mockHousehold(page, data)
  await addRoutes(page, [...householdDialogRoutes(data), ...householdSaveRoutes(data), ...dueRowRoutes(data), ...extraRoutes])
  await page.goto('/transactions')
  await expect(page.getByRole('heading', { level: 1, name: 'Transactions' })).toBeVisible({ timeout: 15_000 })
  await expandDue(page)
  const button = page.getByTestId(`due-tab-${tab}`)
  await button.click()
  await expect(button).toHaveAttribute('aria-selected', 'true')
  await expect(panel(page, tab)).toBeVisible()
  return api
}

const panel = (page: Page, tab: Tab): Locator => page.getByTestId(`due-panel-${tab}`)
const rowNamed = (page: Page, tab: Tab, name: string): Locator => panel(page, tab).getByTestId('due-row').filter({ hasText: name })
const upcomingBadge = (page: Page): Locator => page.getByTestId('due-upcoming-count')

/** Every `GET /transactions/` request for the Upcoming window (T+1 to T+30), whatever its order, as its query string. */
function recordWindow(page: Page): URLSearchParams[] {
  const seen: URLSearchParams[] = []
  page.on('request', (r) => {
    const url = new URL(r.url())
    const q = url.searchParams
    if (r.method() === 'GET' && url.pathname === '/api/v1/transactions/' && q.get('start_date') === WINDOW_START && q.get('end_date') === WINDOW_END) seen.push(q)
  })
  return seen
}

test('Upcoming lists only the unposted transaction and shows a badge of one', async ({ page }) => {
  const data = withRows(['upcomingFull'], [postedFuture(withDueRows(household, ['upcomingFull']))])
  await openDue(page, data)
  await expect(rowNamed(page, 'upcoming', UNPOSTED_NAME)).toHaveCount(1)
  await expect(rowNamed(page, 'upcoming', POSTED_NAME)).toHaveCount(0)
  await expect(panel(page, 'upcoming').getByTestId('due-row')).toHaveCount(1)
  await expect(upcomingBadge(page)).toHaveText('1')
  await shot(page, 'unposted-only')
})

test('Upcoming preserves recurring occurrences and the other Due card tabs', async ({ page }) => {
  const data = withRows(['upcomingFull', 'occurrence', 'overduePayable', 'oneOff', 'subscription', 'planReview'])
  await openDue(page, data)
  // One unposted transaction and one occurrence with no transaction record.
  await expect(rowNamed(page, 'upcoming', UNPOSTED_NAME)).toHaveCount(1)
  await expect(rowNamed(page, 'upcoming', 'Palengke run')).toHaveCount(1)
  await expect(panel(page, 'upcoming').getByTestId('due-row')).toHaveCount(2)
  await expect(upcomingBadge(page)).toHaveText('2')
  // The other tabs keep their fixture rows and counts.
  const tabs: readonly { tab: Tab; badge: string; count: string; row: string }[] = [
    { tab: 'due', badge: 'due-count', count: '1', row: 'Emergency fund top-up' },
    { tab: 'not-posted', badge: 'due-not-posted-count', count: '1', row: 'Lazada order, pending' },
    { tab: 'subscriptions', badge: 'due-subscriptions-count', count: '1', row: 'Spotify Duo' },
    { tab: 'installments', badge: 'due-installments-count', count: '1', row: 'Laptop, 12 months' },
  ]
  for (const { tab, badge, count, row } of tabs) {
    await expect(page.getByTestId(badge), `${tab} badge`).toHaveText(count)
    await page.getByTestId(`due-tab-${tab}`).click()
    await expect(panel(page, tab)).toBeVisible()
    await expect(panel(page, tab).getByTestId('due-row').filter({ hasText: row }), `${tab} row`).toHaveCount(1)
  }
})

test('Posting an Upcoming transaction removes its row and decrements the badge without a reload', async ({ page }) => {
  const base = withRows(['upcomingFull', 'occurrence'])
  // The faked list answers from the rows' current state, so a saved post changes what the next read returns.
  const posted = new Set<number>()
  const state = (): HouseholdData => ({
    ...base,
    transactions: base.transactions.map((t) => (t.view === 'full' && posted.has(t.id) ? { ...t, is_posted: true } : t)),
  })
  const putPath = `/transactions/${DUE_OPEN_IDS.upcomingFull}`
  // The mock records a PUT's JSON body before `respond` runs, so the row is marked posted only for a body that posts it.
  let sent: () => unknown[] = () => []
  const api = await openDue(page, base, 'upcoming', [
    queryRoute<PaginatedResponse<Transaction>>('GET', '/transactions/', (q) => transactionsFor(state(), q)),
    // Built by hand, not with `queryRoute`, which would call `respond` once at once and post the row before the test starts.
    {
      method: 'PUT',
      path: `/transactions/${DUE_OPEN_IDS.upcomingFull}`,
      status: 200,
      body: unpostedFuture(base),
      respond: () => {
        const last = sent().at(-1)
        if (typeof last === 'object' && last !== null && (last as { is_posted?: unknown }).is_posted === true) posted.add(DUE_OPEN_IDS.upcomingFull)
        return { ...unpostedFuture(base), is_posted: posted.has(DUE_OPEN_IDS.upcomingFull) }
      },
    },
  ])
  sent = () => api.bodies('PUT', putPath)
  await expect(upcomingBadge(page)).toHaveText('2')
  const navigations: string[] = []
  page.on('framenavigated', (f) => navigations.push(f.url()))

  await rowNamed(page, 'upcoming', UNPOSTED_NAME).getByTestId('upcoming-transaction').click()
  const modal = page.locator('.modal-backdrop').filter({ hasText: 'Transaction actions' })
  await expect(modal).toHaveCount(1)
  await modal.getByRole('button', { name: 'Mark as posted' }).click()
  await modal.getByRole('button', { name: 'Save posted amount' }).click()

  await expect.poll(() => api.count('PUT', `/transactions/${DUE_OPEN_IDS.upcomingFull}`), { message: 'one save' }).toBe(1)
  expect(api.bodies('PUT', putPath), 'the save posts the row').toMatchObject([{ is_posted: true }])
  await expect(rowNamed(page, 'upcoming', UNPOSTED_NAME)).toHaveCount(0)
  await expect(upcomingBadge(page)).toHaveText('1')
  await expect(rowNamed(page, 'upcoming', 'Palengke run')).toHaveCount(1)
  expect(navigations, 'no reload or navigation').toEqual([])
  await shot(page, 'posted-leaves')
})

test('Failed posting preserves the Upcoming row and badge', async ({ page }) => {
  const base = withRows(['upcomingFull', 'occurrence'])
  const api = await openDue(page, base, 'upcoming', [errorRoute('PUT', `/transactions/${DUE_OPEN_IDS.upcomingFull}`, 500, 'Internal server error')])
  await expect(upcomingBadge(page)).toHaveText('2')

  await rowNamed(page, 'upcoming', UNPOSTED_NAME).getByTestId('upcoming-transaction').click()
  const modal = page.locator('.modal-backdrop').filter({ hasText: 'Transaction actions' })
  await modal.getByRole('button', { name: 'Mark as posted' }).click()
  await modal.getByRole('button', { name: 'Save posted amount' }).click()

  // The save is sent, fails, and the existing error handling settles; the list is unchanged.
  await expect.poll(() => api.count('PUT', `/transactions/${DUE_OPEN_IDS.upcomingFull}`), { message: 'the save is sent' }).toBeGreaterThanOrEqual(1)
  // The outbox has handled the failure once its toast offers Discard; the toast names the row.
  const failure = page.getByTestId('save-toast-discard')
  await expect(failure).toBeVisible()
  await expect(page.getByText(/Condo dues/).and(page.locator('[role="status"], [role="alert"], [data-testid^="save-toast"]')).first()).toBeVisible()
  await expect(rowNamed(page, 'upcoming', UNPOSTED_NAME)).toHaveCount(1)
  await expect(upcomingBadge(page)).toHaveText('2')
  await shot(page, 'failed-post')
})

test('A posted-only Upcoming window shows the empty state and a zero badge', async ({ page }) => {
  // One row keeps the card on the page (a card with every tab empty is not drawn); the window holds only a posted row.
  const data = withRows(['overduePayable'], [postedFuture(withDueRows(household, ['upcomingFull']))])
  await openDue(page, data)
  await expect(page.getByTestId('due-upcoming-empty')).toHaveText('Nothing coming up in the next 30 days.')
  await expect(upcomingBadge(page)).toHaveText('0')
  await expect(panel(page, 'upcoming').getByTestId('due-row')).toHaveCount(0)
  await shot(page, 'posted-only')
})

test('A posted-only window with nothing else due hides the whole card', async ({ page }) => {
  const data = { ...withNothingDue(household), transactions: [postedFuture(withDueRows(household, ['upcomingFull'])), ...withNothingDue(household).transactions] }
  await mockHousehold(page, data)
  await addRoutes(page, [...householdDialogRoutes(data), ...householdSaveRoutes(data), ...dueRowRoutes(data)])
  const answered = page.waitForResponse((r) => {
    const url = new URL(r.url())
    return url.pathname === '/api/v1/transactions/' && url.searchParams.get('start_date') === WINDOW_START && url.searchParams.get('is_posted') === 'false'
  })
  await page.goto('/transactions')
  await expect(page.getByRole('heading', { level: 1, name: 'Transactions' })).toBeVisible({ timeout: 15_000 })
  await answered
  await page.waitForLoadState('networkidle')
  await expect(page.getByTestId('due-section')).toHaveCount(0)
  await shot(page, 'card-hidden')
})

test('Scheduled still lists a posted future transaction', async ({ page }) => {
  const posted = postedFuture(withDueRows(household, ['upcomingFull']))
  const data = withRows(['occurrence'], [posted])
  await openDue(page, data, 'upcoming', [
    queryRoute<ScheduledList>('GET', '/transactions/scheduled', (q) => {
      const base = scheduledFor(data, q)
      const day = '2026-03-21'
      const start = q.get('start_date')?.slice(0, 10)
      const end = q.get('end_date')?.slice(0, 10)
      const inRange = (!start || day >= start) && (!end || day <= end)
      const items = [...(inRange ? [{ kind: 'transaction' as const, day, transaction: posted as Transaction }] : []), ...base.items]
      return { ...base, items, total: items.length, transactions_total: inRange ? 1 : 0 }
    }),
  ])
  await page.getByTestId('view-scheduled').click()
  const row = page.getByTestId('scheduled-list').getByTestId('due-row').filter({ hasText: POSTED_NAME })
  await expect(row).toHaveCount(1)
  await expect(row).toContainText('Posted')
  await shot(page, 'scheduled-posted')
})

test('Upcoming adds the unposted filter to its existing window request', async ({ page }) => {
  const seen = recordWindow(page)
  await openDue(page, withRows(['upcomingFull', 'occurrence']))
  await expect(upcomingBadge(page)).toHaveText('2')
  await page.waitForLoadState('networkidle')
  expect(seen, 'exactly one request for the Upcoming window, whatever its order').toHaveLength(1)
  const q = seen[0]
  expect(Object.fromEntries(q.entries())).toEqual({
    start_date: WINDOW_START,
    end_date: WINDOW_END,
    is_posted: 'false',
    order: 'asc',
    limit: '100',
    offset: '0',
  })
  expect([...q.keys()].sort(), 'each parameter once').toEqual(['end_date', 'is_posted', 'limit', 'offset', 'order', 'start_date'])
})
