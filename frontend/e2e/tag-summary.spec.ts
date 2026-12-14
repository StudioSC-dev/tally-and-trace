// STU-904: the tag summary page at /tags/$tagId. The API is faked in the browser: the tags by `support/tagsFake.ts`
// and the summary by the route below, which answers from a test-owned reply per tag. There is no backend.
import { expect, test } from '@playwright/test'
import type { Locator, Page, Route } from '@playwright/test'
import type { FullTransaction, LimitedTransaction, Tag, TagRef, TagSummaryReport, Transaction } from '@tally-trace/shared'
import { chooseAccount } from './support/accountSelect'
import { HOUSEHOLD_NOW, household, mockHousehold } from './support/fixtures/household'
import type { HouseholdData } from './support/fixtures/household'
import { openTransactionFilters } from './support/transactions'
import { fakeTags, temporaryTag } from './support/tagsFake'

test.use({ locale: 'en-US' })

const READY_MS = 15_000
const CEBU = temporaryTag(62, 'Cebu weekend')
const refOf = (t: Tag): TagRef => ({ id: t.id, name: t.name, color: t.color, is_system: t.is_system })
const TAIWAN = temporaryTag(61, 'Taiwan Trip', { archive_state: 'archived' })
const EMPTY_TAG = temporaryTag(63, 'Empty trip')
const CASH = { id: 14, name: 'Cash wallet' }

const base = household.transactions.find((t): t is FullTransaction => t.view === 'full')
if (!base) throw new Error('no full row in the household fixture')

const full = (id: number, description: string, when: string, amount: number, over: Partial<FullTransaction> = {}): FullTransaction => ({
  ...base,
  id,
  description,
  transaction_date: when,
  amount,
  currency: 'PHP',
  transaction_type: 'debit',
  is_posted: true,
  transfer_fee: 0,
  original_amount: undefined,
  original_currency: undefined,
  tags: [],
  ...over,
})

interface ReportOver extends Partial<TagSummaryReport> {
  /** The labels for `items`, by position; every row reads "Cash wallet" and "Food" when left out. */
  labels?: { account: { id: number | null; name: string }; category_name: string | null }[]
}

function report(tag: Tag, items: Transaction[], over: ReportOver = {}): TagSummaryReport {
  const { labels, ...rest } = over
  return {
    tag: { ...tag, archived: tag.archive_state === 'archived' },
    currency: 'PHP',
    transaction_count: items.length,
    spent: '0.00',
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
    items,
    row_labels: items.map((item, i) => ({ id: item.id, account: labels?.[i]?.account ?? CASH, category_name: labels ? (labels[i]?.category_name ?? null) : 'Food' })),
    ...rest,
  }
}

// ─── Tag 62: a trip with a foreign original, a fee, a debit outside the month view, and a credit ───────────────────

const FERRY = full(7001, 'Ferry tickets', '2026-03-10T09:00:00', 1000, { original_amount: 540, original_currency: 'TWD', transfer_fee: 5 })
const HOTEL = full(7002, 'Old hotel deposit', '2026-03-08T09:00:00', 2000)
const REFUND = full(7003, 'Ferry refund', '2026-03-11T09:00:00', 250, { transaction_type: 'credit' })
/** The household's Transactions data with the tagged hotel debit in it, so the tag filter lists it. */
const WITH_HOTEL: HouseholdData = { ...household, transactions: [{ ...HOTEL, tags: [refOf(CEBU)] }, ...household.transactions] }

const CEBU_REPORT = report(CEBU, [REFUND, FERRY, HOTEL], {
  spent: '3005.00',
  money_in: '250.00',
  per_day: '1502.50',
  period: { starts_on: '2026-03-10', ends_on: '2026-03-11', days: 2 },
  by_currency: [
    { currency: 'PHP', spent: '2000.00' },
    { currency: 'TWD', spent: '540.00' },
  ],
  by_category: [
    { name: 'Uncategorized', uncategorized: true, spent: '2000.00' },
    { name: 'Food', uncategorized: false, spent: '1005.00' },
  ],
  by_account: [{ account_id: CASH.id, name: CASH.name, spent: '3005.00' }],
  transfer_count: 1,
  unposted_count: 2,
  unconverted_count: 1,
  rate_stale: true,
  labels: [
    { account: CASH, category_name: 'Refunds' },
    { account: CASH, category_name: 'Food' },
    { account: CASH, category_name: null },
  ],
})

const TAIWAN_REPORT = report(TAIWAN, [full(7101, 'Night market', '2026-03-09T09:00:00', 300)], {
  spent: '300.00',
  per_day: '300.00',
  period: { starts_on: '2026-03-09', ends_on: '2026-03-09', days: 1 },
  by_currency: [{ currency: 'PHP', spent: '300.00' }],
  by_category: [{ name: 'Food', uncategorized: false, spent: '300.00' }],
  by_account: [{ account_id: CASH.id, name: CASH.name, spent: '300.00' }],
})

// ─── The faked summary endpoint ──────────────────────────────────────────────────────────────────────────────────────

interface Reply {
  status?: number
  body: unknown
}
interface World {
  /** Every summary request, as the path and query string after `/api/v1`. */
  requests: string[]
  /** Sets what the next requests for a tag answer. */
  reply: (id: number, reply: Reply) => void
  /** Holds the answers for a tag until the returned function is called. */
  hold: (id: number) => () => void
}

async function openWorld(page: Page, path: string, replies: Record<number, Reply>, data: HouseholdData = household): Promise<World> {
  await mockHousehold(page, data)
  await fakeTags(page, [...household.tags, CEBU, TAIWAN, EMPTY_TAG], HOUSEHOLD_NOW, { 61: '2026-03-01T00:00:00Z' })
  const current = new Map<number, Reply>(Object.entries(replies).map(([id, r]) => [Number(id), r]))
  const holds = new Map<number, Promise<void>>()
  const world: World = {
    requests: [],
    reply: (id, reply) => void current.set(id, reply),
    hold: (id) => {
      let release = (): void => undefined
      holds.set(id, new Promise<void>((resolve) => { release = resolve }))
      return () => {
        holds.delete(id)
        release()
      }
    },
  }
  await page.route(
    (url) => /^\/api\/v1\/tags\/\d+\/summary$/.test(url.pathname),
    async (route: Route) => {
      const url = new URL(route.request().url())
      world.requests.push(url.pathname.replace('/api/v1', '') + url.search)
      const id = Number(/\/tags\/(\d+)\//.exec(url.pathname)?.[1])
      const wait = holds.get(id)
      if (wait) await wait
      const reply = current.get(id) ?? { status: 404, body: { detail: 'Tag not found' } }
      await route.fulfill({ status: reply.status ?? 200, contentType: 'application/json', body: JSON.stringify(reply.body) })
    },
  )
  await page.goto(path)
  return world
}

/** Stubs `navigator.clipboard.writeText`: it records every text, or rejects when asked. */
async function stubClipboard(page: Page, reject = false): Promise<void> {
  await page.addInitScript((fail: boolean) => {
    const copied: string[] = []
    ;(window as unknown as { __copied: string[] }).__copied = copied
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: (text: string) => (fail ? Promise.reject(new Error('denied')) : (copied.push(text), Promise.resolve())) },
    })
  }, reject)
}
const copied = (page: Page): Promise<string[]> => page.evaluate(() => (window as unknown as { __copied: string[] }).__copied)

/** RFC 4180 text into rows. */
function parseCsv(text: string): string[][] {
  const rows: string[][] = []
  let row: string[] = []
  let field = ''
  let quoted = false
  for (let i = 0; i < text.length; i++) {
    const c = text[i]
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') { field += '"'; i++ }
      else if (c === '"') quoted = false
      else field += c
    } else if (c === '"') quoted = true
    else if (c === ',') { row.push(field); field = '' }
    else if (c === '\r' && text[i + 1] === '\n') { row.push(field); rows.push(row); row = []; field = ''; i++ }
    else field += c
  }
  row.push(field)
  rows.push(row)
  return rows
}

// ─── Locators ───────────────────────────────────────────────────────────────────────────────────────────────────────

const root = (page: Page): Locator => page.getByTestId('tag-summary-page')
const title = (page: Page): Locator => page.getByTestId('tag-summary-title')
const rowsOf = (page: Page): Locator => page.getByTestId('tag-summary-row')
const settingsLink = (page: Page, name: string): Locator => page.getByRole('link', { name: `Summary for tag ${name}`, exact: true })
const viewSummary = (page: Page): Locator => page.getByRole('link', { name: 'View summary', exact: true })
const descriptions = (page: Page): Promise<string[]> => rowsOf(page).getByTestId('tag-summary-row-description').allTextContents()

async function goSettings(page: Page): Promise<void> {
  await expect(page.getByRole('heading', { level: 1, name: 'Settings' })).toBeVisible({ timeout: READY_MS })
  await expect(page.getByTestId('tag-row').first()).toBeVisible()
}

test.describe('Tag summary', () => {
  test('opens a tag summary from Settings and from the tag filter', async ({ page }) => {
    const world = await openWorld(page, '/settings', { 62: { body: CEBU_REPORT }, 61: { body: TAIWAN_REPORT } }, WITH_HOTEL)
    await goSettings(page)

    await settingsLink(page, 'Cebu weekend').click()
    await expect(title(page)).toHaveText('Cebu weekend', { timeout: READY_MS })
    await expect(page).toHaveURL(/\/tags\/62$/)
    await expect(page.getByTestId('tag-kind')).toHaveText('Temporary')
    await expect(page.getByTestId('tag-summary-period')).toContainText('10 Mar – 11 Mar 2026')
    await expect(page.getByTestId('tag-summary-count')).toHaveText('3 transactions')
    await expect(page.getByTestId('tag-summary-spent')).toHaveText('₱3,005.00')
    await expect(page.getByTestId('tag-summary-currency')).toHaveText(['Paid in PHP₱2,000.00', 'Paid in TWDNT$540.00'])
    await expect(page.getByTestId('tag-summary-per-day')).toContainText('₱1,502.50')
    await expect(page.getByTestId('tag-summary-money-in')).toContainText('₱250.00')
    const notices = page.getByRole('note')
    await expect(notices.getByRole('listitem')).toHaveText([
      '1 transaction has no exchange rate and is left out of the PHP total',
      'Exchange rates are more than a day old',
      '2 unposted transactions are left out',
      '1 transfer is left out',
    ])

    // Bars: the largest value fills the bar, the others are drawn against it, and every row keeps its name and figure.
    const categoryRows = page.getByTestId('tag-summary-categories').getByTestId('tag-summary-bar-row')
    await expect(categoryRows).toHaveText(['Uncategorized₱2,000.00', 'Food₱1,005.00'])
    const widths = await page.getByTestId('tag-summary-categories').getByTestId('tag-summary-bar').evaluateAll((bars) => bars.map((b) => (b as HTMLElement).style.width))
    expect(widths[0]).toBe('100%')
    expect(parseFloat(widths[1])).toBeCloseTo(50.25, 1)
    await expect(page.getByTestId('tag-summary-accounts').getByTestId('tag-summary-bar-row')).toHaveText(['Cash wallet₱3,005.00'])

    // Rows: the API order, with the foreign original and the fee as separate notes, and the hidden-by-range debit shown.
    expect(await descriptions(page)).toEqual(['Ferry refund', 'Ferry tickets', 'Old hotel deposit'])
    const ferry = rowsOf(page).filter({ hasText: 'Ferry tickets' })
    await expect(ferry.getByTestId('tag-summary-row-amount')).toContainText('1,000.00')
    await expect(ferry).toContainText('Original NT$540.00')
    await expect(ferry).toContainText('Fee ₱5.00')
    await expect(ferry).toContainText('Cash wallet')
    await expect(rowsOf(page).filter({ hasText: 'Old hotel deposit' })).toContainText('Uncategorized')
    await expect(rowsOf(page).filter({ hasText: 'Ferry refund' })).toContainText('Income')
    await expect(root(page).getByRole('button', { name: /edit|delete|open/i }), 'a read-only summary').toHaveCount(0)

    // An archived tag opens from the archived list in Settings.
    await page.getByTestId('tag-summary-back').click()
    await goSettings(page)
    await page.getByTestId('tags-archived-toggle').click()
    await settingsLink(page, 'Taiwan Trip').click()
    await expect(title(page)).toHaveText('Taiwan Trip', { timeout: READY_MS })
    await expect(page.getByTestId('tag-summary-spent')).toHaveText('₱300.00')

    // From Transactions: no link until a tag is picked, and the summary ignores the page's date range and account filter.
    await page.goto('/transactions')
    await expect(page.getByRole('heading', { level: 1, name: 'Transactions' })).toBeVisible({ timeout: READY_MS })
    await openTransactionFilters(page)
    await expect(page.getByTestId('tag-filter')).toBeVisible()
    await expect(viewSummary(page)).toHaveCount(0)
    const optionGroups = await page.getByTestId('tag-filter').evaluate((el) => {
      const groupOf = (name: string): string | null =>
        [...el.querySelectorAll('option')].find((o) => o.textContent?.trim() === name)?.parentElement?.getAttribute('label') ?? null
      return { archived: groupOf('Taiwan Trip'), active: groupOf('Cebu weekend') }
    })
    expect(optionGroups, 'Taiwan Trip is in the Archived group and Cebu weekend is not').toEqual({ archived: 'Archived', active: null })
    const before = world.requests.length
    await page.getByTestId('tag-filter').selectOption({ label: 'Cebu weekend' })
    const hotelRow = page.locator('article[data-transaction-id="7002"]')
    await expect(hotelRow, 'the tag-only list holds the hotel debit').toBeVisible({ timeout: READY_MS })
    await page.getByLabel('Custom start date').fill('2026-03-09')
    await page.getByLabel('Custom end date').fill('2026-03-11')
    await chooseAccount(page.locator('body'), 'filter_accounts', 'GCash')
    await expect(hotelRow, 'the date range and account filter hide it').toHaveCount(0)
    await expect(viewSummary(page)).toBeVisible()
    await viewSummary(page).click()
    await expect(title(page)).toHaveText('Cebu weekend', { timeout: READY_MS })
    await expect(page.getByTestId('tag-summary-header').locator('span[aria-hidden="true"]').first()).toHaveCSS('background-color', 'rgb(163, 95, 42)')
    await expect(rowsOf(page).filter({ hasText: 'Old hotel deposit' })).toBeVisible()
    await expect(rowsOf(page).filter({ hasText: 'Old hotel deposit' }).getByTestId('tag-summary-row-amount')).toContainText('2,000.00')
    await expect(page.getByTestId('tag-summary-spent'), 'the hidden debit counts in Spent').toHaveText('\u20B13,005.00')
    expect(world.requests.slice(before)).toEqual(['/tags/62/summary'])

    // An archived tag opens from the filter's Archived group.
    await page.goto('/transactions')
    await openTransactionFilters(page)
    await page.getByTestId('tag-filter').selectOption({ label: 'Taiwan Trip' })
    await viewSummary(page).click()
    await expect(title(page)).toHaveText('Taiwan Trip', { timeout: READY_MS })
  })

  test('keeps the previous tag out of view while the next tag loads', async ({ page }) => {
    const world = await openWorld(page, '/tags/62', { 62: { body: CEBU_REPORT }, 61: { body: TAIWAN_REPORT } })
    await expect(title(page)).toHaveText('Cebu weekend', { timeout: READY_MS })
    const handle = await root(page).elementHandle()
    if (!handle) throw new Error('no page root')
    const release = world.hold(61)
    // Change the route's parameter without leaving the page: the same route component stays mounted.
    await page.evaluate(() => {
      history.pushState(null, '', '/tags/61')
      dispatchEvent(new PopStateEvent('popstate'))
    })
    await expect(page.getByTestId('tag-summary-loading')).toBeVisible({ timeout: READY_MS })
    expect(await handle.evaluate((el) => el.isConnected), 'the page was not remounted').toBe(true)
    await expect(page.getByText('Cebu weekend')).toHaveCount(0)
    await expect(page.getByText('Ferry tickets')).toHaveCount(0)
    await expect(page.getByTestId('tag-summary-spent')).toHaveCount(0)
    await expect(page.getByRole('button', { name: 'Copy as CSV' })).toBeDisabled()
    release()
    await expect(title(page)).toHaveText('Taiwan Trip', { timeout: READY_MS })
    await expect(page.getByTestId('tag-summary-spent')).toHaveText('₱300.00')
    await expect(page.getByRole('button', { name: 'Copy as CSV' })).toBeEnabled()
  })

  test('shows what a limited view allows after a fresh navigation', async ({ page }) => {
    await stubClipboard(page)
    const world = await openWorld(page, '/settings', { 62: { body: CEBU_REPORT } })
    await goSettings(page)
    await settingsLink(page, 'Cebu weekend').click()
    await expect(rowsOf(page).filter({ hasText: 'Ferry tickets' })).toContainText('Cash wallet')

    // Another person removed the caller's access: the same row now comes back Limited.
    const limited: LimitedTransaction = {
      view: 'limited',
      id: FERRY.id,
      permissions: FERRY.permissions,
      created_by: 'Mara S.',
      date: FERRY.transaction_date,
      display_description: 'Other transaction',
      amount: 1000,
      transfer_fee: 5,
      currency: 'PHP',
      transaction_type: 'debit',
      is_posted: true,
      category_name: null,
      account: { id: null, name: 'Other account' },
      counterpart: null,
      tags: [],
    }
    world.reply(62, {
      body: report(CEBU, [limited], {
        spent: '1005.00',
        by_category: [{ name: 'Uncategorized', uncategorized: true, spent: '1005.00' }],
        by_account: [{ account_id: null, name: 'Other account', spent: '1005.00' }],
        labels: [{ account: { id: null, name: 'Other account' }, category_name: null }],
      }),
    })
    const seen = world.requests.length
    await page.getByTestId('tag-summary-back').click()
    await goSettings(page)
    await settingsLink(page, 'Cebu weekend').click()
    await expect.poll(() => world.requests.length, 'the page asks again').toBeGreaterThan(seen)
    await expect(page.getByTestId('tag-summary-count')).toHaveText('1 transaction')
    const row = rowsOf(page)
    await expect(row).toHaveCount(1)
    await expect(row).toContainText('Other account')
    await expect(row).toContainText('Uncategorized')
    await expect(row).not.toContainText('Cash wallet')
    await expect(row).not.toContainText('Original')
    await page.getByRole('button', { name: 'Copy as CSV' }).click()
    const text = (await copied(page)).join('')
    expect(text).toContain('Other account')
    expect(text).not.toContain('Cash wallet')
    expect(text).not.toContain('Food')
    expect(text).not.toContain('TWD')
  })

  test('shows the empty tag summary', async ({ page }) => {
    await openWorld(page, '/tags/63', {
      63: { body: report(EMPTY_TAG, []) },
      62: { body: report(CEBU, [], { transfer_count: 1, unposted_count: 2 }) },
    })
    await expect(page.getByTestId('tag-summary-empty')).toHaveText('No transactions carry this tag yet', { timeout: READY_MS })
    await expect(page.getByTestId('tag-summary-count')).toHaveText('0 transactions')
    await expect(page.getByRole('note')).toHaveCount(0)
    await expect(page.getByTestId('tag-summary-spent')).toHaveCount(0)

    await page.goto('/tags/62')
    await expect(page.getByTestId('tag-summary-empty')).toHaveText('No posted debits or credits for this tag', { timeout: READY_MS })
    await expect(page.getByRole('note').getByRole('listitem')).toHaveText(['2 unposted transactions are left out', '1 transfer is left out'])
  })

  test('hides money in when there is none', async ({ page }) => {
    await openWorld(page, '/tags/61', { 61: { body: TAIWAN_REPORT } })
    await expect(page.getByTestId('tag-summary-spent')).toBeVisible({ timeout: READY_MS })
    await expect(page.getByTestId('tag-summary-money-in')).toHaveCount(0)
    await expect(page.getByRole('note')).toHaveCount(0)
  })

  test('shows tag summary load errors', async ({ page }) => {
    const world = await openWorld(page, '/tags/62', { 62: { status: 404, body: { detail: 'Tag not found' } }, 61: { status: 500, body: { detail: 'boom' } } })
    await expect(page.getByTestId('tag-summary-not-found')).toHaveText('Tag not found', { timeout: READY_MS })
    await page.goto('/tags/61')
    await expect(page.getByRole('alert')).toHaveText('Could not load this tag summary.', { timeout: READY_MS })
    await expect(page.getByTestId('tag-summary-loading')).toHaveCount(0)
    const asked = world.requests.length
    await page.goto('/tags/abc')
    await expect(page.getByTestId('tag-summary-not-found')).toHaveText('Tag not found', { timeout: READY_MS })
    expect(world.requests.length, 'a bad id asks nothing').toBe(asked)
  })

  test('fits the tag summary on a phone', async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 800 })
    const longName = 'A very long account name for the Taiwan trip that keeps going and going'
    const longTag: TagRef = { id: 99, name: 'T'.repeat(50), color: null, is_system: false }
    const zero = report(CEBU, [full(7201, 'A very long description for a small tiny foreign purchase that rounds to nothing', '2026-03-10T09:00:00', 0.004, { tags: [longTag] })], {
      spent: '0.00',
      by_currency: [{ currency: 'PHP', spent: '0.00' }],
      by_category: [{ name: 'Food', uncategorized: false, spent: '0.00' }],
      by_account: [{ account_id: 14, name: longName, spent: '0.00' }],
      labels: [{ account: { id: 14, name: longName }, category_name: 'Food' }],
    })
    await openWorld(page, '/tags/62', { 62: { body: zero } })
    await expect(title(page)).toBeVisible({ timeout: READY_MS })
    // Every figure is zero: the bars are empty and every row keeps its name and figure.
    const widths = await page.getByTestId('tag-summary-bar').evaluateAll((bars) => bars.map((b) => (b as HTMLElement).style.width))
    expect(widths).toEqual(['0%', '0%'])
    await expect(page.getByTestId('tag-summary-bar-row').first()).toContainText('₱0.00')
    await expect(page.getByTestId('tag-summary-bar-row').last()).toContainText('A very long account name')
    const fits = await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)
    expect(fits, 'nothing scrolls sideways at 360 px').toBe(true)
    const chip = page.getByTestId('tag-chip').first()
    await expect(chip).toBeVisible()
    const box = await chip.boundingBox()
    expect(box === null ? 0 : box.x + box.width, 'an unbroken tag chip stays inside the 360 px viewport').toBeLessThanOrEqual(360)
  })

  test('copies the tag summary transactions as CSV', async ({ page }) => {
    await stubClipboard(page)
    // The tag's rows as the Transactions API has them: 30 full debits in the API order (newest first, and rows 25 and 26,
    // across the page boundary, share a timestamp, id descending), then a transfer and an unposted debit that the summary
    // leaves out, and a row only a limited view of it shows.
    const tagged: FullTransaction[] = Array.from({ length: 30 }, (_, i) => {
      const n = i + 1
      const tie = n === 26 ? 25 : n
      const minute = String(59 - tie).padStart(2, '0')
      return full(8000 - n, n === 5 ? 'Dinner, "late"\nwith friends' : `Row ${String(n).padStart(2, '0')}`, `2026-03-11T10:${minute}:00`, 100 + n, {
        tags: [refOf(CEBU)],
        ...(n === 1 ? { original_amount: 540, original_currency: 'TWD' as const } : {}),
      })
    })
    const transfer = full(8501, 'Move to savings', '2026-03-10T08:00:00', 700, { transaction_type: 'transfer', tags: [refOf(CEBU)] })
    const unposted = full(8502, 'Pending card charge', '2026-03-10T07:00:00', 800, { is_posted: false, tags: [refOf(CEBU)] })
    const limited: LimitedTransaction = {
      view: 'limited',
      id: 8503,
      permissions: tagged[0].permissions,
      created_by: 'Mara S.',
      date: '2026-03-09T09:00:00',
      display_description: 'Other transaction',
      amount: 90,
      transfer_fee: null,
      currency: 'PHP',
      transaction_type: 'debit',
      is_posted: true,
      category_name: null,
      account: { id: null, name: 'Other account' },
      counterpart: null,
      tags: [refOf(CEBU)],
    }
    const everything: Transaction[] = [...tagged, transfer, unposted, limited]
    const included = everything.filter((t) => t.transaction_type !== 'transfer' && t.is_posted)
    const labelsFor = (t: Transaction): { account: { id: number | null; name: string }; category_name: string | null } =>
      t.view === 'limited' ? { account: { id: null, name: 'Other account' }, category_name: null } : { account: CASH, category_name: 'Food' }
    const big = report(CEBU, included, {
      spent: '3000.00',
      by_currency: [{ currency: 'PHP', spent: '3000.00' }],
      by_category: [{ name: 'Food', uncategorized: false, spent: '3000.00' }],
      by_account: [{ account_id: 14, name: 'Cash wallet', spent: '3000.00' }],
      transfer_count: 1,
      unposted_count: 1,
      labels: included.map(labelsFor),
    })
    await openWorld(page, '/tags/62', { 62: { body: big } }, { ...household, transactions: [...tagged, transfer, unposted, ...household.transactions] })
    await expect(rowsOf(page)).toHaveCount(25, { timeout: READY_MS })
    const first = await descriptions(page)
    await page.getByRole('button', { name: 'Next', exact: true }).click()
    await expect(rowsOf(page)).toHaveCount(6)
    const second = await descriptions(page)
    const shown = [...first, ...second]
    const nameOf = (t: Transaction): string => (t.view === 'limited' ? t.display_description : t.description) ?? ''
    const apiOrder = included.map(nameOf)
    expect(shown, 'pages are plain slices of the API order').toEqual(apiOrder)
    expect(new Set(shown).size).toBe(31)
    expect(shown).not.toContain('Move to savings')
    expect(shown).not.toContain('Pending card charge')

    // The tag-only Transactions result, complete: the fixture's own filter skips limited rows, so this answers the tag
    // filter with every row of the tag, the limited one too, in the API order.
    await page.route(
      (url) => url.pathname === '/api/v1/transactions/' && url.searchParams.get('tag') === '62',
      (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ items: everything, total: everything.length, has_more: false }) }),
    )
    const listed = await page.evaluate(async () => {
      const res = await fetch('/api/v1/transactions/?tag=62&limit=100')
      const body = (await res.json()) as { items: { id: number; transaction_type: string; is_posted: boolean; description?: string; display_description?: string }[] }
      return body.items.map((i) => ({ id: i.id, type: i.transaction_type, posted: i.is_posted, name: i.description ?? i.display_description ?? '' }))
    })
    expect(listed.map((r) => r.id), 'the tag-only result holds the excluded rows and the limited row').toEqual(expect.arrayContaining([transfer.id, unposted.id, limited.id]))
    const visible = listed.filter((r) => r.type !== 'transfer' && r.posted)
    expect(visible.length).toBe(31)

    await page.getByRole('button', { name: 'Copy as CSV' }).click()
    await expect(page.getByTestId('tag-summary-copy-status')).toHaveText('Copied 31 transactions')
    const [text] = await copied(page)
    expect(text.split('\r\n')[0]).toBe('Date,Description,Type,Account,Category,Amount,Currency')
    const parsed = parseCsv(text)
    const expectedRows = included.map((t) => {
      const label = labelsFor(t)
      return [
        (t.view === 'limited' ? t.date : t.transaction_date).slice(0, 10),
        nameOf(t),
        'Expense',
        label.account.name,
        label.category_name ?? 'Uncategorized',
        t.amount.toFixed(2),
        t.currency,
      ]
    })
    expect(parsed.slice(1).map((r) => r[1]), 'the export is the tag-only result minus transfers and unposted rows, in order').toEqual(visible.map((r) => r.name))
    expect(parsed, 'the whole export is the visible rows in order').toEqual([['Date', 'Description', 'Type', 'Account', 'Category', 'Amount', 'Currency'], ...expectedRows])
    expect(parsed[1]).toEqual(['2026-03-11', 'Row 01', 'Expense', 'Cash wallet', 'Food', '101.00', 'PHP'])
    expect(parsed[31]).toEqual(['2026-03-09', 'Other transaction', 'Expense', 'Other account', 'Uncategorized', '90.00', 'PHP'])
    expect(text).not.toContain('TWD')
    expect(text).not.toContain('Move to savings')
    expect(text).not.toContain('Pending card charge')
  })

  test('shows fractional yen the same on the page and in the CSV', async ({ page }) => {
    await stubClipboard(page)
    const yen = full(7301, 'Vending machine', '2026-03-10T09:00:00', 0.01, { currency: 'JPY', tags: [] })
    const world = report(CEBU, [yen], { spent: '0.02', by_currency: [{ currency: 'JPY', spent: '0.02' }], by_category: [{ name: 'Food', uncategorized: false, spent: '0.02' }], by_account: [{ account_id: 14, name: 'Cash wallet', spent: '0.02' }] })
    await openWorld(page, '/tags/62', { 62: { body: world } })
    await expect(rowsOf(page)).toHaveCount(1, { timeout: READY_MS })
    await expect(page.getByTestId('tag-summary-row-amount')).toHaveText('\u00A50')
    await expect(page.getByTestId('tag-summary-currency')).toContainText('\u00A50')
    await page.getByRole('button', { name: 'Copy as CSV' }).click()
    const [text] = await copied(page)
    expect(parseCsv(text)[1]).toEqual(['2026-03-10', 'Vending machine', 'Expense', 'Cash wallet', 'Food', '0', 'JPY'])
  })

  test('clamps the page when a refreshed report has fewer rows', async ({ page }) => {
    const rows = (n: number): Transaction[] => Array.from({ length: n }, (_, i) => full(9000 + i, `Item ${String(i + 1).padStart(2, '0')}`, `2026-03-11T10:${String(59 - i).padStart(2, '0')}:00`, 10 + i))
    const sized = (n: number): TagSummaryReport => report(CEBU, rows(n), { spent: '100.00' })
    const world = await openWorld(page, '/tags/62', { 62: { body: sized(26) }, 61: { body: TAIWAN_REPORT } })
    await expect(rowsOf(page)).toHaveCount(25, { timeout: READY_MS })
    await page.getByRole('button', { name: 'Next', exact: true }).click()
    await expect(rowsOf(page)).toHaveCount(1)
    // Leave for another tag and come back after the report shrank to 24 rows: page two no longer exists.
    world.reply(62, { body: sized(24) })
    await page.evaluate(() => {
      history.pushState(null, '', '/tags/61')
      dispatchEvent(new PopStateEvent('popstate'))
    })
    await expect(title(page)).toHaveText('Taiwan Trip', { timeout: READY_MS })
    await page.evaluate(() => {
      history.pushState(null, '', '/tags/62')
      dispatchEvent(new PopStateEvent('popstate'))
    })
    await expect(page.getByTestId('tag-summary-count')).toHaveText('24 transactions', { timeout: READY_MS })
    await expect(rowsOf(page), 'every remaining row is listed').toHaveCount(24)
    await expect(page.getByTestId('tag-summary-pager')).toHaveCount(0)
  })

  test('shows a tag summary clipboard error', async ({ page }) => {
    await stubClipboard(page, true)
    await openWorld(page, '/tags/62', { 62: { body: CEBU_REPORT } })
    await expect(title(page)).toBeVisible({ timeout: READY_MS })
    await page.getByRole('button', { name: 'Copy as CSV' }).click()
    await expect(page.getByRole('alert')).toHaveText('Could not copy transactions')
    await expect(page.getByTestId('tag-summary-copy-status')).toHaveCount(0)
  })
})
