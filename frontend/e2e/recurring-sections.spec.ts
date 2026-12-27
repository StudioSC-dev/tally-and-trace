// STU-799: Plans' Recurring tab loads every entry (paged by the API's `after_id` cursor, only while the tab is open).
// STU-993: they are one list with one search, sort, status and account, in groups by kind (`KIND_ORDER`) of 10 a page. The API is faked in the browser: a stateful stand-in for `GET /budget-entries/` that answers as the API does
// (a cursor request returns the ids above `after_id` in ascending id order; any other request keeps next-occurrence
// order and offset paging), and for the delete and update of one entry. It can hold or fail a request so a test acts
// while one is in flight. There is no backend.
import { expect, test } from '@playwright/test'
import type { Locator, Page, Route } from '@playwright/test'
import type { Account, Allocation, BudgetEntry, CardCredit, EntryOccurrences, FullBudgetEntry, LimitedBudgetEntry, PaginatedResponse, Payable, RecordPermissions, RecurringMissed, WishlistItem } from '@tally-trace/shared'
import { endMoves } from './support/add'
import { accountTrigger, chooseAccount, openAccountList } from './support/accountSelect'
import { dueRowRoutes, household, householdDialogRoutes, householdViewRoutes, householdWishlist, householdWishlistRoutes, housingLoan, limitedRecurring, mockHousehold, rankedGoals, savedAllocation, withDueRows, withLoan } from './support/fixtures/household'
import type { HouseholdData } from './support/fixtures/household'
import { addRoutes, apiRoute } from './support/mockApi'
import { colouredTexts, contrast, fadedOver } from './support/contrast'
import { endDoublePress } from './support/press'
import { FIELD, chooseIn, expectRows, expectValue } from './support/select'
import { chooseFromRow, dueCount, expandDue, filterDue, onPhone, openDetails } from './support/transactions'
import { purchase } from './support/wishlist'
import { hasTag, pickTag } from './support/tagFilter'

test.use({ locale: 'en-US' })

const PERMS: RecordPermissions = { can_edit: true, can_delete: true, can_post: true, can_revert: true, can_tag: true }
/** The household's accounts: BPI Payroll, Metrobank Savings, GCash, Cash on hand, the HSBC card and the joint account. */
const [PAYROLL, SAVINGS, GCASH, CASH, CARD, JOINT] = [11, 12, 13, 14, 15, 16]
const HOUSEHOLD_TAG = { id: 41, name: 'Household', color: '#3f6b5c', is_system: true }
/** The Groceries category the Budgets form offers. */
const GROCERIES_CATEGORY = household.categories.find((c) => c.name === 'Groceries')?.id
const TRIP_TAG = { id: 42, name: 'Japan trip', color: '#a35f2a', is_system: false }

const two = (n: number): string => String(n).padStart(2, '0')
/** `2026-03-12` is the fixed "today" of the household fixture; `day(0)` is today, `day(-1)` yesterday. */
const day = (offset: number): string => {
  const d = new Date(Date.UTC(2026, 2, 12 + offset))
  return `${d.getUTCFullYear()}-${two(d.getUTCMonth() + 1)}-${two(d.getUTCDate())}T00:00:00`
}

let nextId = 3000
function entry(name: string, over: Partial<FullBudgetEntry> = {}): FullBudgetEntry {
  return {
    view: 'full',
    id: ++nextId,
    entry_type: 'expense',
    name,
    amount: 100,
    currency: 'PHP',
    cadence: 'monthly',
    next_occurrence: day(30),
    lead_time_days: 0,
    end_mode: 'indefinite',
    account_id: PAYROLL,
    is_active: true,
    kind: 'cash',
    settlement: 'manual',
    tags: [],
    created_at: '2025-06-01T00:00:00',
    permissions: PERMS,
    created_by: 'Mara S.',
    ...over,
  }
}

/** `count` cash entries named `<prefix> 01`..; due dates run up with the number, ids too. */
const cashEntries = (count: number, prefix = 'Cash bill', over: Partial<FullBudgetEntry> = {}): FullBudgetEntry[] =>
  Array.from({ length: count }, (_, i) => entry(`${prefix} ${two(i + 1)}`, { next_occurrence: day(20 + i), amount: 100 + i, ...over }))

const subscriptions = (count: number, prefix = 'Sub bill', over: Partial<FullBudgetEntry> = {}): FullBudgetEntry[] =>
  Array.from({ length: count }, (_, i) =>
    entry(`${prefix} ${two(i + 1)}`, { account_id: CARD, kind: 'subscription', next_occurrence: day(20 + i), amount: 50 + i, ...over }),
  )

/** What a request answers the way the API does, from `entries` and the query. */
function answer(entries: BudgetEntry[], query: URLSearchParams): PaginatedResponse<BudgetEntry> {
  const tag = query.get('tag')
  const after = query.get('after_id')
  const offset = Number(query.get('offset') ?? 0)
  const limit = Number(query.get('limit') ?? 50)
  let matches = entries.filter((e) => tag === null || e.tags.some((t) => t.id === Number(tag)))
  if (after !== null) {
    matches = matches.filter((e) => e.id > Number(after)).sort((a, b) => a.id - b.id)
  } else {
    matches = [...matches].sort((a, b) => a.next_occurrence.localeCompare(b.next_occurrence) || a.id - b.id)
  }
  const items = matches.slice(offset, offset + limit)
  return { items, total: matches.length, has_more: offset + items.length < matches.length }
}

interface Fake {
  entries: BudgetEntry[]
  /** The query of every list request of the entries, in order. */
  gets: URLSearchParams[]
  /** The due list's reads of the entries its rows are named by (STU-993): the first 200 active ones, with no cursor. */
  named: number
  /** The ids each answered list request returned. */
  served: number[][]
  /** Runs before the nth list request (1-based) is answered; `fail` answers it with a 500. */
  hook?: (n: number, query: URLSearchParams, fake: Fake) => Promise<'fail' | undefined> | 'fail' | undefined
}

const json = (body: unknown, status = 200): { status: number; contentType: string; body: string } => ({
  status,
  contentType: 'application/json',
  body: JSON.stringify(body),
})

async function installEntries(page: Page, entries: BudgetEntry[], hook?: Fake['hook']): Promise<Fake> {
  const fake: Fake = { entries: [...entries], gets: [], named: 0, served: [], hook }
  await page.route(
    (url) => url.pathname === '/api/v1/budget-entries/',
    async (route) => {
      const request = route.request()
      if (request.method() !== 'GET') return route.fallback()
      const query = new URL(request.url()).searchParams
      if (!query.has('after_id')) {
        fake.named += 1
        return route.fulfill(json(answer(fake.entries, query)))
      }
      fake.gets.push(query)
      const verdict = await fake.hook?.(fake.gets.length, query, fake)
      if (verdict === 'fail') return route.fulfill(json({ detail: 'The page failed' }, 500))
      const body = answer(fake.entries, query)
      fake.served.push(body.items.map((e) => e.id))
      return route.fulfill(json(body))
    },
  )
  await page.route(
    (url) => /^\/api\/v1\/budget-entries\/\d+$/.test(url.pathname),
    async (route) => {
      const request = route.request()
      const id = Number(new URL(request.url()).pathname.split('/').pop())
      if (request.method() === 'DELETE') {
        fake.entries = fake.entries.filter((e) => e.id !== id)
        return route.fulfill({ status: 204 })
      }
      if (request.method() === 'PUT') {
        const found = fake.entries.find((e) => e.id === id)
        const sent = request.postDataJSON() as { is_active?: boolean }
        if (!found || found.view !== 'full') return route.fulfill(json({ detail: 'not found' }, 404))
        const updated: FullBudgetEntry = { ...found, is_active: sent.is_active ?? found.is_active }
        fake.entries = fake.entries.map((e) => (e.id === id ? updated : e))
        return route.fulfill(json(updated))
      }
      return route.fallback()
    },
  )
  return fake
}

/** A card's credit, so a section with an active entry on it shows "Available credit on <card>". */
const CARD_CREDIT: CardCredit = {
  account_id: CARD,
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

interface OpenOptions {
  query?: string
  hook?: Fake['hook']
  credit?: boolean
  /** The household has the housing loan too. */
  loan?: boolean
  /** Holds every answer about the accounts until it settles. */
  accounts?: Promise<void>
  /** Answers a read of one account by its id. */
  account?: (id: number, route: Route) => Promise<void>
}

async function open(page: Page, entries: BudgetEntry[], options: OpenOptions = {}): Promise<Fake> {
  const data: HouseholdData = { ...(options.loan ? withLoan(household) : household), entries }
  await mockHousehold(page, data)
  await addRoutes(page, [...householdViewRoutes(data), ...householdWishlistRoutes()])
  if (options.credit) await addRoutes(page, [apiRoute<{ items: CardCredit[] }>('GET', '/cards/credit', { items: [CARD_CREDIT] })])
  const fake = await installEntries(page, entries, options.hook)
  if (options.accounts) {
    await page.route(/\/api\/v1\/accounts\/\?/, async (route) => {
      await options.accounts
      return route.fallback()
    })
  }
  const { account } = options
  if (account) await page.route(/\/api\/v1\/accounts\/\d+$/, (route) => account(Number(new URL(route.request().url()).pathname.split('/').pop()), route))
  await page.goto(`/allocations${options.query ?? '?tab=recurring'}`)
  await expect(page.getByRole('heading', { level: 1, name: 'Plans' })).toBeVisible({ timeout: 15_000 })
  // The Recurring tab shows its sections once the first load has settled.
  if (options.query === undefined && options.hook === undefined && entries.length > 0) await expect(page.locator('[data-testid^="kind-section-"]').first()).toBeVisible()
  return fake
}

const section = (page: Page, key: string): Locator => page.getByTestId(`kind-section-${key}`)
const titles = (page: Page, key: string): Promise<string[]> => section(page, key).getByTestId('due-name').allInnerTexts()
const count = (page: Page, key: string): Locator => page.getByTestId(`${key}-count`)
const pager = (page: Page, key: string): Locator => page.getByTestId(`${key}-pager`)
const goToPage = (page: Page, key: string, n: number): Promise<void> =>
  pager(page, key).getByRole('button', { name: String(n), exact: true }).click()
const pickStatus = async (page: Page, label: 'All statuses' | 'Active' | 'Paused'): Promise<void> => {
  await chooseIn(page.getByTestId('recurring-status'), { label })
}
const pickSort = async (page: Page, label: 'Next due' | 'Largest first' | 'Name'): Promise<void> => {
  await chooseIn(page.getByTestId('recurring-sort'), { label })
}
const searchBox = (page: Page): Locator => page.getByTestId('recurring-search')
/** The list's Account filter (STU-820: the account dropdown), and picking `name` in it. */
const accountFilter = (page: Page): Locator => accountTrigger(page.locator('main'), 'recurring-account')
const pickAccount = (page: Page, name: string): Promise<void> => chooseAccount(page.locator('main'), 'recurring-account', name)
const rowOf = (page: Page, name: string): Locator =>
  page.getByTestId('recurring-list').getByTestId('due-row').filter({ has: page.getByTestId('due-name').getByText(name, { exact: true }) })
/** Every group shown, in order, with what its count says and the entries of its page. */
const groupsShown = (page: Page): Promise<{ group: string; count: string; rows: string[] }[]> =>
  page.locator('[data-testid^="kind-section-"]').evaluateAll((all) =>
    all.map((el) => {
      const [group, count] = [...el.querySelectorAll('h3 span')].map((span) => span.textContent ?? '')
      return { group, count, rows: [...el.querySelectorAll('[data-testid="due-name"]')].map((name) => name.textContent ?? '') }
    }),
  )
const DIALOG = '.fixed.inset-0.overflow-y-auto, [role="dialog"], [role="alertdialog"]'
const top = (page: Page): Locator => page.locator(DIALOG).last()
const tab = (page: Page, label: string): Locator => page.getByRole('button', { name: label, exact: true })

/** A gate a hook can wait on until the test opens it. */
function gate(): { wait: Promise<void>; open: () => void } {
  let release = (): void => undefined
  const wait = new Promise<void>((resolve) => {
    release = resolve
  })
  return { wait, open: release }
}

const settle = (page: Page): Promise<void> => page.waitForTimeout(400)

// STU-993: the due list leads Plans' Recurring tab, as it was on Activity.
test('due list', async ({ page }) => {
  const data = withDueRows(household, ['overduePayable', 'tied', 'statement', 'oneOff', 'postOnly', 'occurrence', 'incomeOccurrence', 'upcomingFull', 'subscription', 'planReview'])
  await mockHousehold(page, data)
  await addRoutes(page, [...householdDialogRoutes(data), ...dueRowRoutes(data), ...householdWishlistRoutes()])
  await page.goto('/allocations?tab=recurring')
  await expect(page.locator('[data-testid^="kind-section-"]').first()).toBeVisible()
  const due = page.getByTestId('due-section')
  await expect(due).toHaveCount(1)
  await expandDue(page)
  const [list, search, first] = await Promise.all([due.boundingBox(), searchBox(page).boundingBox(), page.locator('[data-testid^="kind-section-"]').first().boundingBox()])
  if (!list || !search || !first) throw new Error('nothing drawn')
  expect(list.y + list.height, 'above the search').toBeLessThanOrEqual(search.y)
  expect(search.y + search.height, 'and the entries').toBeLessThanOrEqual(first.y)

  const shown: { filter: string; count: string; rows: string[] }[] = []
  for (const filter of ['due', 'not-posted', 'upcoming', 'subscriptions', 'installments'] as const) {
    await filterDue(page, filter)
    const rows = page.getByTestId('due-list').getByTestId('due-row')
    await expect(rows.first()).toBeVisible()
    // On a phone the filter is one picker, whose choices say "Upcoming (3)".
    const said = onPhone(page) ? await dueCount(page, filter) : ((await page.getByTestId(`due-tab-${filter}`).textContent()) ?? '').trim()
    const [, label, count] = /^(.*?) ?\(?(\d+)\)?$/.exec(said) ?? []
    shown.push({ filter: label, count, rows: await rows.getByTestId('due-name').allInnerTexts() })
  }
  expect(shown).toEqual([
    { filter: 'Due and overdue', count: '3', rows: ['Emergency fund top-up', 'Meralco February bill, pending', 'HSBC Red Mastercard statement'] },
    { filter: 'Not posted yet', count: '2', rows: ['Angkas ride, pending', 'Lazada order, pending'] },
    { filter: 'Upcoming', count: '3', rows: ['Palengke run', 'Payroll', 'Condo dues'] },
    { filter: 'Subscriptions', count: '1', rows: ['Spotify Duo'] },
    { filter: 'Installments', count: '1', rows: ['Laptop, 12 months'] },
  ])

  // The other tabs have none of it.
  for (const name of ['Budgets', 'Savings', 'Wishlist']) {
    await tab(page, name).click()
    await expect(due).toHaveCount(0)
  }
})

/** One of each kind of thing that is due, today being March 12 (AC11). The figures are `dueSection.test.ts`'s. */
const oneOfEach = (): HouseholdData => {
  const base = withDueRows(household, ['incomeOccurrence', 'subscription', 'charged'])
  const RENT = entry('Rent', { amount: 1500, next_occurrence: day(-5) })
  const INTERNET = entry('Internet', { amount: 900, next_occurrence: day(-36) })
  const SALARY = entry('Salary', { amount: 45000, entry_type: 'income', next_occurrence: day(-2) })
  const LOAN = entry('Pay the car loan', { amount: 4100, transfer_to_account_id: SAVINGS, next_occurrence: day(-6) })
  const LIMITED = 'limited' as const
  const own = (id: number, name: string, amount: number, offset: number, more: Partial<Payable> = {}): Payable => ({
    account_id: PAYROLL, account_name: 'BPI Payroll', overflow_account_id: null, overflow_account_name: null, currency: 'PHP', name, amount, source: 'budget_entry', source_id: id,
    due_date: day(Math.max(offset, 0)).slice(0, 10), original_date: day(offset).slice(0, 10), occurrence_date: day(offset).slice(0, 10), overdue: offset < 0, settlement: 'manual', can_mark_paid: true, kind: 'cash', ...more,
  })
  const late = (e: FullBudgetEntry, count: number, more: Partial<RecurringMissed> = {}): RecurringMissed => ({
    view: 'full', entry_id: e.id, name: e.name, entry_type: e.entry_type, kind: 'cash', plan_kind: null, is_transfer: false, capped: false, account_name: 'BPI Payroll', count,
    oldest: e.next_occurrence.slice(0, 10), oldest_effective: e.next_occurrence.slice(0, 10), unlinked_count: count, oldest_unlinked: e.next_occurrence.slice(0, 10),
    pending_transaction_ids: [], can_mark_paid: true, auto_post: null, block_reason: null, can_review: false, ...more,
  })
  return {
    ...base,
    entries: [...base.entries, RENT, INTERNET, SALARY, LOAN],
    due: {
      ...base.due,
      payables: [
        own(9102, 'Cloud storage', 549, 0, { kind: 'subscription', plan_kind: 'subscription' }),
        // The card's two statements, the later one less what the planned transfer into it covers.
        own(CARD, 'HSBC Red Mastercard', 2000, -5, { source: 'statement', can_mark_paid: false }),
        own(9171, 'Pay HSBC Red Mastercard', 1200, 1, { source: 'transaction', can_mark_paid: false }),
        own(CARD, 'HSBC Red Mastercard', 3800, 2, { source: 'statement', can_mark_paid: false }),
        own(9112, 'Car loan', 4100, -2, { source: 'loan', can_mark_paid: false }),
        own(9172, 'Dentist', 350, 1, { source: 'transaction', can_mark_paid: false }),
        own(9173, 'Internet', 950, -36, { source: 'transaction', can_mark_paid: false }),
        own(9103, 'Water, day three', 1000, 3),
        own(9104, 'Tuition, day four', 70000, 4),
        own(9105, 'Server', 25.5, 0, { currency: 'USD' }),
        { view: LIMITED, public_id: 'made-up', date: day(0).slice(0, 10), original_date: null, overdue: false, display_name: "Jun's water refill", face_amount: 100, cash_delta: -100, currency: 'PHP', account: { id: JOINT, name: 'BDO Joint household' }, kind: 'expense' },
      ],
      missed: [
        late(RENT, 1),
        late(INTERNET, 3, { unlinked_count: 2, pending_transaction_ids: [9173] }),
        // Its entry isn't among those this person can read.
        { ...late(RENT, 2), entry_id: 9199, name: 'Not to be seen' },
        late(SALARY, 1, { kind: null }),
        late(LOAN, 1, { kind: null, is_transfer: true }),
      ],
    },
  }
}

test('to pay by', async ({ page }) => {
  const data = oneOfEach()
  await mockHousehold(page, data)
  await addRoutes(page, [...householdDialogRoutes(data), ...dueRowRoutes(data), ...householdWishlistRoutes()])
  await page.goto('/allocations?tab=recurring')
  await expandDue(page)
  const said = page.getByTestId('to-pay')
  // 549 + 2,000 + 1,200 + 3,800 + 4,100 + 350 + 950 held + 1,000 + 100 shared + 1,500 Rent + 2 x 900 Internet. Not Tuition on
  // day four, the salary, what goes into the card or loan twice, the card's own charges, or a sum of two currencies.
  const all = async (): Promise<void> => {
    await expect(said).toContainText('To pay by Mar 15')
    await expect(said.getByTestId('to-pay-total')).toHaveText('₱17,349.00')
    await expect(said.getByTestId('to-pay-other')).toHaveText(['$25.50'])
    await expect(said.getByTestId('to-pay-without')).toHaveText('and 1 without an amount')
  }
  await all()
  for (const filter of ['not-posted', 'upcoming', 'subscriptions', 'installments', 'due'] as const) {
    await filterDue(page, filter)
    await expect(page.getByTestId(`due-panel-${filter}`)).toBeVisible()
    await all()
  }
})

// Forecast's "Add your pay or a bill" asks Plans for the form (STU-991), and the due list now comes first here.
test('the notice about a form that waits for the accounts is over the due list', async ({ page }) => {
  await mockHousehold(page, household)
  await addRoutes(page, householdWishlistRoutes())
  let failing = false
  await page.route(/\/api\/v1\/accounts\/\?/, (route) => (failing ? route.fulfill({ status: 500, json: { detail: 'boom' } }) : route.fallback()))
  await page.goto('/settings')
  await expect(page.getByRole('heading', { level: 1, name: 'Settings' })).toBeVisible()
  await page.waitForLoadState('networkidle')
  failing = true
  await page.evaluate(() => window.history.pushState({ addRecurring: true }, '', '/allocations'))
  const notice = page.getByTestId('recurring-accounts-failed')
  await expect(notice.getByRole('alert')).toHaveText("Couldn't load your accounts")
  await expect(page.getByTestId('due-section')).toBeVisible()
  const [said, list] = await Promise.all([notice.boundingBox(), page.getByTestId('due-section').boundingBox()])
  if (!said || !list) throw new Error('nothing drawn')
  expect(said.y + said.height).toBeLessThanOrEqual(list.y)
  failing = false
  await notice.getByRole('button', { name: 'Try again' }).click()
  await expect(page.getByRole('dialog').getByRole('heading', { name: 'Add recurring entry' })).toBeVisible()
  await expect(notice).toHaveCount(0)
})

/** Every kind of entry, two or more of each, some of them set up as only one kind can be. */
const everyKind = (): BudgetEntry[] => [
  entry('Payroll', { entry_type: 'income', kind: null, amount: 41250, next_occurrence: day(3) }),
  entry('Condo rental', { entry_type: 'income', kind: null, account_id: GCASH, amount: 9000, next_occurrence: day(1), is_active: false }),
  entry('Water', { amount: 720, next_occurrence: day(5) }),
  entry('Charged insurance', { kind: 'bill', account_id: CARD, amount: 1699, next_occurrence: day(4) }),
  entry('To savings', { kind: null, transfer_to_account_id: SAVINGS, amount: 10000, next_occurrence: day(9) }),
  entry('Netflix', { kind: 'subscription', account_id: CARD, amount: 549, next_occurrence: day(12) }),
  // From a bank account, where a subscription is a bill with no end, charged as one.
  entry('Gym from the bank', { billing_kind: 'subscription', amount: 2500, next_occurrence: day(2) }),
  entry('Laptop, 12 months', { kind: 'installment', account_id: CARD, end_mode: 'after_occurrences', max_occurrences: 5, occurrences_paid: 7, amount: 2500, next_occurrence: day(8), auto_post_enabled: true }),
  entry('Pay the card', { kind: null, transfer_to_account_id: CARD, amount: 12000, next_occurrence: day(1) }),
  entry('Pay the housing loan', { kind: null, transfer_to_account_id: housingLoan.id, amount: 9850, next_occurrence: day(3) }),
  entry('Phone, 6 months', { kind: 'installment', account_id: CARD, end_mode: 'after_occurrences', max_occurrences: 0, occurrences_paid: 6, is_active: false, archived: true, archive_state: 'archived', amount: 1200, next_occurrence: day(-40) }),
  ...limitedRecurring,
]

test('one list: every entry is in one group, once, under one search, sort, status and account', async ({ page }) => {
  await open(page, everyKind(), { credit: true, loan: true })
  await expect(page.getByRole('heading', { level: 2, name: 'All recurring entries' })).toHaveCount(1)
  for (const control of ['search', 'sort', 'status']) await expect(page.getByTestId(`recurring-${control}`)).toHaveCount(1)
  await expect(accountFilter(page)).toHaveCount(1)
  // Nothing sorts or filters a group alone, and there is no way to turn an order round.
  await expect(page.locator(`[data-testid^="kind-section-"] ${FIELD}, main [data-testid$="-direction"]`)).toHaveCount(0)

  const all = [
    { group: 'Income', count: '2', rows: ['Condo rental', 'Payroll'] },
    { group: 'Bills', count: '3', rows: ['Charged insurance', 'Water', 'To savings'] },
    { group: 'Subscriptions', count: '2', rows: ['Gym from the bank', 'Netflix'] },
    { group: 'Cards and loans', count: '3', rows: ['Pay the card', 'Pay the housing loan', 'Laptop, 12 months'] },
    { group: 'Shared with you', count: '2', rows: ['Water refill service', 'Condo parking rental income'] },
  ]
  await expect.poll(() => groupsShown(page)).toEqual(all)
  await page.getByTestId('cards-archived-toggle').click()
  expect((await groupsShown(page))[3], 'the archive is under its group and not in its count').toEqual({ ...all[3], rows: [...all[3].rows, 'Phone, 6 months'] })
  await page.getByTestId('cards-archived-toggle').click()

  await pickSort(page, 'Largest first')
  const largest = [
    { ...all[0], rows: ['Payroll', 'Condo rental'] },
    { ...all[1], rows: ['To savings', 'Charged insurance', 'Water'] },
    { ...all[2], rows: ['Gym from the bank', 'Netflix'] },
    { ...all[3], rows: ['Pay the card', 'Pay the housing loan', 'Laptop, 12 months'] },
    { ...all[4], rows: ['Condo parking rental income', 'Water refill service'] },
  ]
  expect(await groupsShown(page)).toEqual(largest)
  await pickSort(page, 'Next due')

  await pickStatus(page, 'Paused')
  expect(await groupsShown(page)).toEqual([{ ...all[0], count: '1', rows: ['Condo rental'] }, { group: 'Cards and loans', count: '0', rows: [] }])
  await expect(page.getByTestId('cards-all-archived')).toHaveText('Every entry here is archived.')
  await pickStatus(page, 'All statuses')

  // Either end of a transfer.
  await pickAccount(page, 'HSBC Red Mastercard')
  expect(await groupsShown(page)).toEqual([
    { group: 'Bills', count: '1', rows: ['Charged insurance'] },
    { group: 'Subscriptions', count: '1', rows: ['Netflix'] },
    { group: 'Cards and loans', count: '2', rows: ['Pay the card', 'Laptop, 12 months'] },
  ])
  await pickAccount(page, 'All accounts')

  await searchBox(page).fill('water')
  expect(await groupsShown(page)).toEqual([
    { group: 'Bills', count: '1', rows: ['Water'] },
    { group: 'Shared with you', count: '1', rows: ['Water refill service'] },
  ])
  await searchBox(page).fill('')
  expect(await groupsShown(page)).toEqual(all)

  // The card's credit stands under the two groups whose entries are charged to it, and under no other.
  const credit = page.getByTestId('kind-credit-lines')
  await expect(credit).toHaveCount(2)
  for (const key of ['bills', 'subscriptions']) await expect(section(page, key).getByTestId('kind-credit-line')).toHaveText(/Available credit on HSBC Red Mastercard/)
})

test('one list: the groups wait for the accounts, which tell a payment of a card or loan from a bill', async ({ page }) => {
  const accounts = gate()
  const landed = page.waitForResponse((response) => response.url().includes('after_id='))
  await open(page, everyKind(), { loan: true, query: '?tab=recurring', accounts: accounts.wait })
  await landed
  await settle(page)
  await expect(page.getByTestId('recurring-pending')).toBeVisible()
  await expect(page.locator('[data-testid^="kind-section-"]')).toHaveCount(0)
  accounts.open()
  await expect.poll(async () => (await groupsShown(page)).map((group) => group.count)).toEqual(['2', '3', '2', '3', '2'])
})

/** Opens the list with accounts it goes into missing from the page's own (inactive, or past its first 100): `answer` gives each by its id. */
async function openWithMissing(page: Page, entries: BudgetEntry[], answer: (id: number, route: Route) => Promise<void>): Promise<{ asked: number[]; landed: Promise<unknown> }> {
  const asked: number[] = []
  // Before the page opens: the list's answer is what the groups would be drawn from.
  const landed = page.waitForResponse((response) => response.url().includes('after_id='))
  await open(page, entries, {
    query: '?tab=recurring',
    account: (id, route) => {
      asked.push(id)
      return answer(id, route)
    },
  })
  return { asked, landed }
}
const CLOSED_LOAN: Account = { ...housingLoan, id: 71, name: 'Old car loan', is_active: false }
const FAR_CARD: Account = { ...household.accounts.find((a) => a.id === CARD)!, id: 72, name: 'Travel card' }
const intoMissing = (): FullBudgetEntry[] => [
  entry('Car loan, paused', { kind: null, transfer_to_account_id: CLOSED_LOAN.id, is_active: false, next_occurrence: day(5) }),
  entry('Pay the travel card', { kind: null, transfer_to_account_id: FAR_CARD.id, next_occurrence: day(6) }),
  entry('To savings', { kind: null, transfer_to_account_id: SAVINGS, next_occurrence: day(7) }),
]

test('one list: a transfer into an inactive loan, or into a card past the first hundred accounts, is under Cards and loans', async ({ page }) => {
  const held = gate()
  const { asked, landed } = await openWithMissing(page, intoMissing(), async (id, route) => {
    await held.wait
    return route.fulfill(json(id === CLOSED_LOAN.id ? CLOSED_LOAN : FAR_CARD))
  })
  await landed
  await expect.poll(() => [...asked].sort()).toEqual([CLOSED_LOAN.id, FAR_CARD.id])
  await settle(page)
  // No group is drawn from what isn't known yet.
  await expect(page.getByTestId('recurring-pending')).toBeVisible()
  await expect(page.locator('[data-testid^="kind-section-"]')).toHaveCount(0)
  held.open()
  await expect.poll(() => groupsShown(page)).toEqual([
    { group: 'Bills', count: '1', rows: ['To savings'] },
    { group: 'Cards and loans', count: '2', rows: ['Car loan, paused', 'Pay the travel card'] },
  ])
  // The search and the details know its name.
  await searchBox(page).fill('old car')
  expect((await groupsShown(page)).flatMap((group) => group.rows)).toEqual(['Car loan, paused'])
  await expect((await openDetails(rowOf(page, 'Car loan, paused'))).locator('[data-fact="Account"]')).toContainText('BPI Payroll to Old car loan')
  expect(asked, 'each is asked for once').toHaveLength(2)
})

for (const [what, status] of [['fails', 500], ['may not be seen', 404]] as const) {
  test(`one list: a destination that ${what} holds nothing up`, async ({ page }) => {
    await openWithMissing(page, intoMissing(), (id, route) => route.fulfill(id === FAR_CARD.id ? json(FAR_CARD) : json({ detail: 'no' }, status)))
    await expect.poll(() => groupsShown(page)).toEqual([
      { group: 'Bills', count: '2', rows: ['Car loan, paused', 'To savings'] },
      { group: 'Cards and loans', count: '1', rows: ['Pay the travel card'] },
    ])
    await expect(page.getByTestId('recurring-pending')).toHaveCount(0)
  })
}

test('one list: no account is asked for by itself when the list has every one', async ({ page }) => {
  const { asked } = await openWithMissing(page, [entry('Pay the card', { kind: null, transfer_to_account_id: CARD }), entry('Water')], (_, route) => route.fulfill(json({ detail: 'no' }, 404)))
  await expect.poll(async () => (await groupsShown(page)).map((group) => group.group)).toEqual(['Bills', 'Cards and loans'])
  await settle(page)
  expect(asked).toEqual([])
})

test('one list: an address with a filter for each kind opens with none, and the new one holds one of each', async ({ page }) => {
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(error.message))
  const old = (value: unknown): string => encodeURIComponent(JSON.stringify(value))
  await open(page, everyKind(), { query: `?status=${old({ cash: 'paused', other: 'active' })}&account=${old({ cash: 14, subscription: 15 })}`, loan: true })
  await expect(page.getByTestId('kind-section-shared')).toBeVisible()
  await expectValue(page.getByTestId('recurring-status'), 'all')
  await expect(accountFilter(page)).toHaveAccessibleName(/ All accounts$/)
  expect((await groupsShown(page)).map((group) => group.count)).toEqual(['2', '3', '2', '3', '2'])
  expect(errors).toEqual([])

  await pickStatus(page, 'Active')
  await pickAccount(page, 'BPI Payroll')
  const kept = [
    { group: 'Income', count: '1', rows: ['Payroll'] },
    { group: 'Bills', count: '2', rows: ['Water', 'To savings'] },
    { group: 'Subscriptions', count: '1', rows: ['Gym from the bank'] },
    { group: 'Cards and loans', count: '2', rows: ['Pay the card', 'Pay the housing loan'] },
  ]
  expect(await groupsShown(page)).toEqual(kept)
  const { searchParams } = new URL(page.url())
  expect([searchParams.get('status'), searchParams.get('account')]).toEqual(['active', '11'])
  await page.reload()
  await expect.poll(() => groupsShown(page), 'the address opens it as it was').toEqual(kept)
})

test('one list: an entry opens the due row\'s details, and one this person cannot edit opens nothing', async ({ page }) => {
  const readOnly = { can_edit: false, can_delete: false, can_post: false, can_revert: false, can_tag: false }
  await open(page, [entry('Water', { next_occurrence: day(5), description: 'Two meters' }), entry('Internet', { next_occurrence: day(6), description: 'Fibre, second floor', permissions: readOnly }), ...limitedRecurring])
  const details = await openDetails(rowOf(page, 'Water'))
  await expect(details.locator('[data-fact="Account"]')).toContainText('BPI Payroll')
  await expect(details.locator('[data-fact="Description"]')).toContainText('Two meters')
  await expect(details.getByRole('button', { name: 'Edit recurring entry', exact: true })).toBeVisible()
  await details.getByRole('button', { name: 'Close', exact: true }).click()
  await expect(details).toHaveCount(0)
  for (const name of ['Internet', 'Water refill service', 'Condo parking rental income']) {
    const row = rowOf(page, name)
    await expect(row.locator('button[data-row-title]'), name).toHaveCount(0)
    await expect(row.getByTestId('due-more'), name).toHaveCount(0)
    await row.getByTestId('due-name').click()
    await expect(page.locator(DIALOG), name).toHaveCount(0)
  }
  // What the details would have said is under its name.
  await expect(rowOf(page, 'Internet')).toContainText('Fibre, second floor')
})

test('form heading: "Edit recurring entry" when editing, "Add recurring entry" for a new one, from every place that opens it', async ({ page }) => {
  const water = entry('Water', { amount: 720, next_occurrence: day(5) })
  const data = withDueRows({ ...household, entries: [...household.entries, water] }, ['overduePayable'])
  await mockHousehold(page, data)
  await addRoutes(page, [...householdViewRoutes(data), ...householdDialogRoutes(data), ...dueRowRoutes(data), ...householdWishlistRoutes()])
  await page.goto('/allocations?tab=recurring')
  await expect(rowOf(page, 'Water')).toBeVisible()
  await page.waitForLoadState('networkidle')
  const heading = page.getByRole('dialog').getByRole('heading', { level: 2 })
  const says = async (what: 'Add recurring entry' | 'Edit recurring entry'): Promise<void> => {
    await expect(heading).toHaveText(what)
    await expect(page.getByRole('dialog', { name: what, exact: true })).toHaveCount(1)
    await endDoublePress(page)
    await page.getByRole('dialog').getByRole('button', { name: 'Cancel', exact: true }).click()
    await expect(page.getByRole('dialog')).toHaveCount(0)
  }
  await page.getByRole('button', { name: 'Add recurring entry', exact: true }).click()
  await says('Add recurring entry')
  // From a row of each list: its menu, and its details.
  const due = page.getByTestId('due-section').getByTestId('due-row').first()
  for (const row of [rowOf(page, 'Water'), due]) {
    if (!onPhone(page)) {
      await chooseFromRow(row, 'Edit recurring entry')
      await says('Edit recurring entry')
    }
    await (await openDetails(row)).getByRole('button', { name: 'Edit recurring entry', exact: true }).click()
    await says('Edit recurring entry')
  }
  // A new one after an edited one is a new one again.
  await page.getByRole('button', { name: 'Add recurring entry', exact: true }).click()
  await says('Add recurring entry')
})

test('form heading: from the empty list and from another page', async ({ page }) => {
  await open(page, [])
  const empty = page.getByTestId('recurring-empty')
  await expect(empty).toContainText('No bills yet')
  await expect(empty).toContainText("Add rent, pay and subscriptions to see what's coming.")
  await empty.getByRole('button', { name: 'Add a recurring entry', exact: true }).click()
  await expect(page.getByRole('dialog', { name: 'Add recurring entry', exact: true })).toBeVisible()
  await page.goto('/settings')
  await expect(page.getByRole('heading', { level: 1, name: 'Settings' })).toBeVisible()
  // As Forecast's "Add your pay or a bill" asks for it.
  await page.evaluate(() => window.history.pushState({ addRecurring: true }, '', '/allocations'))
  await expect(page.getByRole('dialog', { name: 'Add recurring entry', exact: true })).toBeVisible()
})

test.describe('Recurring sections', () => {
  test('loads more than 200 entries across API pages while Recurring is open', async ({ page }) => {
    // Display order (next date) runs against id order, so only a cursor on the id returns every entry once.
    const many = Array.from({ length: 230 }, (_, i) => entry(`Bill ${String(i + 1).padStart(3, '0')}`, { next_occurrence: day(60 - (i % 28)) }))
    const fake = await open(page, many)
    await expect(count(page, 'bills')).toHaveText('230')
    expect(fake.gets).toHaveLength(2)
    const [first, second] = fake.gets
    expect(first.get('after_id'), 'the first request is a cursor request from the start').toBe('0')
    expect(first.get('limit')).toBe('200')
    expect(first.has('offset'), 'no offset beside a cursor').toBe(false)
    expect(second.get('after_id'), "the next request sends the previous page's last id").toBe(String(many[199].id))
    expect(fake.served.flat()).toEqual(many.map((e) => e.id))
    await expect(pager(page, 'bills')).toContainText('1–10 of 230')
    await goToPage(page, 'bills', 23)
    await expect(pager(page, 'bills')).toContainText('221–230 of 230')
  })

  test('stops requesting pages when Recurring closes', async ({ page }) => {
    const many = cashEntries(430)
    const held = gate()
    const fake = await open(page, many, { hook: async (n) => (n === 2 ? held.wait.then(() => undefined) : undefined) })
    await expect.poll(() => fake.gets.length, { message: 'the second page is asked for and held' }).toBe(2)
    await tab(page, 'Budgets').click()
    held.open()
    await settle(page)
    expect(fake.gets, 'no third page once the tab is closed').toHaveLength(2)
    await expect(page.getByTestId('kind-section-bills')).toHaveCount(0)
    // Opening the tab again loads the whole list again.
    await tab(page, 'Recurring').click()
    await expect(count(page, 'bills')).toHaveText('430')
    expect(fake.gets.length).toBe(5)
  })

  test('stops requesting pages when the Allocations route closes with a page held', async ({ page }) => {
    const held = gate()
    const fake = await open(page, cashEntries(430), { hook: async (n) => (n === 2 ? held.wait.then(() => undefined) : undefined) })
    await expect.poll(() => fake.gets.length, { message: 'the second page is asked for and held' }).toBe(2)
    await page.getByRole('link', { name: 'Home', exact: true }).first().click()
    await expect(page.getByRole('heading', { level: 1, name: 'Home' })).toBeVisible()
    held.open()
    await settle(page)
    expect(fake.gets, 'no third page once the route is left').toHaveLength(2)
  })

  test('does not refetch Recurring when a Wishlist purchase invalidates entries after Recurring was visited', async ({ page }) => {
    const fake = await open(page, cashEntries(3))
    await expect(count(page, 'bills')).toHaveText('3')
    expect(fake.gets).toHaveLength(1)
    await tab(page, 'Wishlist').click()
    await expect(purchase(page).first()).toBeVisible()
    await settle(page)
    await purchase(page).first().click()
    await settle(page)
    expect(fake.gets, 'a purchase invalidates budget entries but Recurring is closed').toHaveLength(1)
  })

  test('does not ask for recurring entries while another tab is open', async ({ page }) => {
    const fake = await open(page, cashEntries(3), { query: '?tab=savings' })
    await expect(page.locator('main').getByText('Emergency fund', { exact: true })).toBeVisible()
    await tab(page, 'Wishlist').click()
    await settle(page)
    expect(fake.gets).toHaveLength(0)
    expect(fake.named, 'nor the due list its names').toBe(0)
  })

  test('loads every surviving match after an earlier entry is deleted or reordered', async ({ page }) => {
    const many = Array.from({ length: 430 }, (_, i) => entry(`Bill ${String(i + 1).padStart(3, '0')}`, { next_occurrence: day(60 - (i % 28)) }))
    const gone = many[0].id
    const moved = many[1].id
    const live = await open(page, many, {
      hook: (n, _query, fake) => {
        if (n === 2) {
          // Between page one and page two: an earlier entry goes, another moves to the front of the display order,
          // and a later one moves to the back.
          fake.entries = fake.entries.filter((e) => e.id !== gone)
          fake.entries = fake.entries.map((e) =>
            e.id === moved
              ? { ...e, next_occurrence: day(400) }
              : e.id === many[250].id
              ? { ...e, next_occurrence: day(-100) }
              : e,
          )
        }
        return undefined
      },
    })
    const fake = live
    await expect(count(page, 'bills')).toHaveText('430')
    const served = fake.served.flat()
    expect(new Set(served).size, 'no entry is returned twice').toBe(served.length)
    const surviving = fake.entries.map((e) => e.id)
    expect(surviving.filter((id) => !served.includes(id)), 'every surviving entry was returned').toEqual([])
    expect(served).toContain(gone)
    expect(served.length).toBe(430)
  })

  test('discards the previous tag load when it finishes after the current load', async ({ page }) => {
    const household41 = [entry('Household one', { tags: [HOUSEHOLD_TAG] }), entry('Household two', { tags: [HOUSEHOLD_TAG] })]
    const trip42 = [entry('Trip one', { tags: [TRIP_TAG] }), entry('Trip two', { tags: [TRIP_TAG] })]
    const held = gate()
    const fake = await open(page, [...household41, ...trip42], {
      hook: async (_n, query) => (query.get('tag') === '41' ? held.wait.then(() => undefined) : undefined),
    })
    await expect(count(page, 'bills')).toHaveText('4')
    await pickTag(page, HOUSEHOLD_TAG.name)
    await expect.poll(() => fake.gets.filter((q) => q.get('tag') === '41').length).toBe(1)
    await pickTag(page, TRIP_TAG.name)
    await expect.poll(async () => (await titles(page, 'bills')).sort()).toEqual(['Trip one', 'Trip two'])
    held.open()
    await settle(page)
    expect((await titles(page, 'bills')).sort(), 'the older load does not replace the current list').toEqual(['Trip one', 'Trip two'])
    await expect(count(page, 'bills')).toHaveText('2')
  })

  test('keeps the last complete list when a later page fails and reloads on Retry', async ({ page }) => {
    const many = cashEntries(430)
    const fake = await open(page, many, { hook: (n) => (n === 5 ? 'fail' : undefined) })
    await expect(count(page, 'bills')).toHaveText('430')
    // 430 entries are three requests. Leaving and coming back reloads: the first request of the reload (the 4th) lands,
    // its second page (the 5th) fails.
    await tab(page, 'Budgets').click()
    await tab(page, 'Recurring').click()
    await expect(page.getByTestId('recurring-load-error')).toBeVisible()
    expect(fake.gets).toHaveLength(5)
    await expect(count(page, 'bills'), 'the last complete list stays').toHaveText('430')
    await expect(pager(page, 'bills')).toContainText('1–10 of 430')
    // One entry is gone by the time the user retries.
    fake.entries = fake.entries.slice(0, 429)
    await page.getByTestId('recurring-retry').click()
    await expect(page.getByTestId('recurring-load-error')).toHaveCount(0)
    await expect(count(page, 'bills')).toHaveText('429')
    expect(fake.gets).toHaveLength(8)
  })

  test('treats a page that does not advance the cursor as a failed load and keeps the last complete list', async ({ page }) => {
    const many = cashEntries(430)
    const fake = await open(page, many)
    await expect(count(page, 'bills')).toHaveText('430')
    expect(fake.gets).toHaveLength(3)
    // The API now repeats the first page whatever the cursor, and says there is more.
    await page.unroute((url) => url.pathname === '/api/v1/budget-entries/')
    const repeats: number[] = []
    await page.route(
      (url) => url.pathname === '/api/v1/budget-entries/',
      (route) => {
        if (route.request().method() !== 'GET') return route.fallback()
        repeats.push(1)
        return route.fulfill(json({ items: many.slice(0, 200), total: 430, has_more: true }))
      },
    )
    await tab(page, 'Budgets').click()
    await tab(page, 'Recurring').click()
    await expect(page.getByTestId('recurring-load-error')).toBeVisible()
    await settle(page)
    expect(repeats.length, 'it stops after the repeated page instead of looping').toBeLessThanOrEqual(3)
    await expect(count(page, 'bills'), 'the last complete list stays').toHaveText('430')
  })

  test('pages each section independently and clamps after deleting or pausing an entry', async ({ page }) => {
    const fake = await open(page, [...cashEntries(21), ...subscriptions(11)])
    await expect(pager(page, 'bills')).toContainText('1–10 of 21')
    await expect(pager(page, 'subscriptions')).toContainText('1–10 of 11')
    expect(await titles(page, 'bills')).toEqual(Array.from({ length: 10 }, (_, i) => `Cash bill ${two(i + 1)}`))
    await goToPage(page, 'bills', 3)
    await expect(pager(page, 'bills')).toContainText('21–21 of 21')
    await expect(pager(page, 'subscriptions'), 'the other section keeps its page').toContainText('1–10 of 11')
    await goToPage(page, 'subscriptions', 2)
    expect(await titles(page, 'subscriptions')).toEqual(['Sub bill 11'])

    // Delete the only entry on the last page of the bills: the page moves to the last one that exists.
    await chooseFromRow(rowOf(page, 'Cash bill 21'), 'Edit recurring entry')
    await top(page).getByRole('button', { name: 'Delete recurring entry', exact: true }).click()
    await top(page).getByRole('button', { name: 'Delete entry', exact: true }).click()
    await expect(pager(page, 'bills')).toContainText('11–20 of 20')
    expect(await titles(page, 'bills')).toEqual(Array.from({ length: 10 }, (_, i) => `Cash bill ${i + 11}`))
    await expect(pager(page, 'subscriptions')).toContainText('11–11 of 11')
    expect(fake.entries.some((e) => e.view === 'full' && e.name === 'Cash bill 21')).toBe(false)

    // Pause the last subscription while Active is on: ten remain, so there is one page.
    await pickStatus(page, 'Active')
    await expect(pager(page, 'subscriptions')).toContainText('1–10 of 11')
    await goToPage(page, 'subscriptions', 2)
    await chooseFromRow(rowOf(page, 'Sub bill 11'), 'Edit recurring entry')
    await top(page).getByRole('button', { name: 'Active', exact: true }).click()
    await top(page).getByRole('button', { name: 'Update recurring entry', exact: true }).click()
    await expect(pager(page, 'subscriptions')).toHaveCount(0)
    expect(await titles(page, 'subscriptions')).toEqual(Array.from({ length: 10 }, (_, i) => `Sub bill ${two(i + 1)}`))
  })

  test('sorts every section by next due, largest first, or name', async ({ page }) => {
    const mixed = [
      entry('Delta', { amount: 300, next_occurrence: day(8) }),
      entry('alpha', { amount: 100, next_occurrence: day(13) }),
      entry('Charlie', { amount: 500, next_occurrence: day(3) }),
      entry('bravo', { amount: 200, next_occurrence: day(6) }),
      entry('Echo', { amount: 400, next_occurrence: day(10) }),
    ]
    await open(page, [...mixed, ...subscriptions(2)])
    const both = async (): Promise<string[][]> => [await titles(page, 'bills'), await titles(page, 'subscriptions')]
    await expectRows(page.getByTestId('recurring-sort'), ['Next due', 'Largest first', 'Name'])
    expect(await both(), 'next due is the default').toEqual([['Charlie', 'bravo', 'Delta', 'Echo', 'alpha'], ['Sub bill 01', 'Sub bill 02']])
    await pickSort(page, 'Largest first')
    expect(await both()).toEqual([['Charlie', 'Echo', 'Delta', 'bravo', 'alpha'], ['Sub bill 02', 'Sub bill 01']])
    await pickSort(page, 'Name')
    expect(await both(), 'by name, ignoring case').toEqual([['alpha', 'bravo', 'Charlie', 'Delta', 'Echo'], ['Sub bill 01', 'Sub bill 02']])
    await tab(page, 'Budgets').click()
    await tab(page, 'Recurring').click()
    await expectValue(page.getByTestId('recurring-sort'), 'name', 'kept while the page is open')
    await page.reload()
    await expectValue(page.getByTestId('recurring-sort'), 'due', 'and not after')
  })

  test('filters by status, and shows Shared with you only under All', async ({ page }) => {
    const mixed = [
      entry('Active one', { next_occurrence: day(10) }),
      entry('Active two', { next_occurrence: day(11) }),
      entry('Paused one', { next_occurrence: day(12), is_active: false }),
      entry('Paused two', { next_occurrence: day(13), is_active: false }),
    ]
    await open(page, [...mixed, ...limitedRecurring])
    const shared = { group: 'Shared with you', count: '2', rows: ['Water refill service', 'Condo parking rental income'] }
    const all = [{ group: 'Bills', count: '4', rows: ['Active one', 'Active two', 'Paused one', 'Paused two'] }, shared]
    expect(await groupsShown(page)).toEqual(all)
    await pickStatus(page, 'Active')
    expect(await groupsShown(page), 'the API withholds status from a limited entry').toEqual([{ group: 'Bills', count: '2', rows: ['Active one', 'Active two'] }])
    await pickStatus(page, 'Paused')
    expect(await groupsShown(page)).toEqual([{ group: 'Bills', count: '2', rows: ['Paused one', 'Paused two'] }])
    await pickStatus(page, 'All statuses')
    expect(await groupsShown(page)).toEqual(all)
  })

  test('offers exposed accounts and matches transfers on either end', async ({ page }) => {
    const rows = [
      entry('Pay in', { entry_type: 'income', kind: null, account_id: PAYROLL, next_occurrence: day(10) }),
      entry('Top-up', { kind: null, account_id: SAVINGS, transfer_to_account_id: PAYROLL, next_occurrence: day(11) }),
      entry('Wallet fill', { kind: null, account_id: GCASH, transfer_to_account_id: CASH, next_occurrence: day(12) }),
    ]
    await open(page, rows)
    const list = await openAccountList(page.locator('main'), 'recurring-account')
    await expect(list.getByRole('option', { name: 'All accounts' })).toBeVisible()
    expect((await list.locator('[data-account-option="option"] [data-account-option-name]').allInnerTexts()).sort()).toEqual(['BPI Payroll', 'Cash on hand', 'GCash', 'Metrobank Savings'])
    const names = async (): Promise<string[]> => (await groupsShown(page)).flatMap((group) => group.rows)
    await pickAccount(page, 'BPI Payroll')
    expect(await names(), 'an income on it and a transfer into it').toEqual(['Pay in', 'Top-up'])
    await pickAccount(page, 'Metrobank Savings')
    expect(await names(), 'a transfer out of it').toEqual(['Top-up'])
    await pickAccount(page, 'Cash on hand')
    expect(await names(), "a transfer's destination").toEqual(['Wallet fill'])
    await pickAccount(page, 'All accounts')
    expect(await names()).toEqual(['Pay in', 'Top-up', 'Wallet fill'])
  })

  test('searches by name, amount, category and either end of a transfer', async ({ page }) => {
    const shared: LimitedBudgetEntry = { ...limitedRecurring[0], display_name: 'Pocket money', counterpart: { id: null, name: "Jun's wallet" } }
    await open(page, [
      entry('Wallet fill', { amount: 1234, kind: null, account_id: GCASH, transfer_to_account_id: CASH, next_occurrence: day(12) }),
      entry('Market', { amount: 900, category_id: GROCERIES_CATEGORY, next_occurrence: day(13) }),
      shared,
    ])
    for (const [typed, found] of [['wallet f', 'Wallet fill'], ['1234', 'Wallet fill'], ['gcash', 'Wallet fill'], ['cash on hand', 'Wallet fill'], ['groceries', 'Market'], ['utilities', 'Pocket money'], ['other account', 'Pocket money'], ["jun's wallet", 'Pocket money']]) {
      await searchBox(page).fill(typed)
      expect((await groupsShown(page)).flatMap((group) => group.rows), typed).toEqual([found])
    }
  })

  test('resets every section to page one when search, tag, status or account change', async ({ page }) => {
    const tagged = { tags: [HOUSEHOLD_TAG] }
    // Both on one account, so that each filter leaves every entry and only the page can change.
    await open(page, [...cashEntries(12, 'Bill cash', tagged), ...subscriptions(13, 'Bill sub', { ...tagged, account_id: PAYROLL })])
    const bothOnPageTwo = async (): Promise<void> => {
      await goToPage(page, 'bills', 2)
      await goToPage(page, 'subscriptions', 2)
      await expect(pager(page, 'bills')).toContainText('11–12 of 12')
      await expect(pager(page, 'subscriptions')).toContainText('11–13 of 13')
    }
    const changes: [string, () => Promise<unknown>][] = [
      ['status', () => pickStatus(page, 'Active')],
      ['account', () => pickAccount(page, 'BPI Payroll')],
      ['search', () => searchBox(page).fill('Bill')],
      ['tag', () => pickTag(page, HOUSEHOLD_TAG.name)],
    ]
    for (const [what, change] of changes) {
      await bothOnPageTwo()
      await change()
      await expect(pager(page, 'bills'), what).toContainText('1–10 of 12')
      await expect(pager(page, 'subscriptions'), what).toContainText('1–10 of 13')
    }
  })

  test('keeps the credit summary unchanged across status, account and pages', async ({ page }) => {
    const rows = [
      ...subscriptions(12),
      entry('Joint sub', { kind: 'subscription', account_id: JOINT, next_occurrence: day(40) }),
      entry('Old sub', { kind: 'subscription', account_id: CARD, is_active: false, next_occurrence: day(41) }),
    ]
    await open(page, rows, { credit: true })
    const lines = section(page, 'subscriptions').getByTestId('kind-credit-lines')
    await expect(lines).toContainText('Available credit on HSBC Red Mastercard')
    const before = await lines.innerText()
    const same = async (what: string): Promise<void> => expect(await lines.innerText(), what).toBe(before)
    await goToPage(page, 'subscriptions', 2)
    await same('page two')
    await pickStatus(page, 'Paused')
    expect(await titles(page, 'subscriptions')).toEqual(['Old sub'])
    await same('the Paused filter')
    await pickStatus(page, 'All statuses')
    await pickAccount(page, 'BDO Joint household')
    expect(await titles(page, 'subscriptions')).toEqual(['Joint sub'])
    await same('an account filter that leaves one entry on another account')
    // The search does change what the summary is about.
    await pickAccount(page, 'All accounts')
    await searchBox(page).fill('Joint')
    await expect(section(page, 'subscriptions').getByTestId('kind-credit-lines')).toHaveCount(0)
  })

  test('computes the credit summary from every loaded entry, not the visible page', async ({ page }) => {
    // The only credit-bearing entry sits on page two; page one has none.
    const rows = [
      ...subscriptions(11, 'Joint sub', { account_id: JOINT, tags: [HOUSEHOLD_TAG] }),
      entry('Card sub', { kind: 'subscription', account_id: CARD, next_occurrence: day(60) }),
    ]
    await open(page, rows, { credit: true })
    const lines = section(page, 'subscriptions').getByTestId('kind-credit-lines')
    await expect(pager(page, 'subscriptions')).toContainText('1–10 of 12')
    expect(await titles(page, 'subscriptions'), 'page one holds no card entry').not.toContain('Card sub')
    await expect(lines, 'the summary shows on a page without the card entry').toContainText('Available credit on HSBC Red Mastercard')
    await goToPage(page, 'subscriptions', 2)
    expect(await titles(page, 'subscriptions')).toContain('Card sub')
    await expect(lines).toContainText('Available credit on HSBC Red Mastercard')
    // A tag that excludes the card entry removes the summary on every page.
    await pickTag(page, HOUSEHOLD_TAG.name)
    await expect(pager(page, 'subscriptions')).toContainText('1–10 of 11')
    await expect(section(page, 'subscriptions').getByTestId('kind-credit-lines')).toHaveCount(0)
  })

  for (const theme of ['light', 'dark'] as const) {
    test(`paused entries say so in full strength: ${theme}`, async ({ page }) => {
      await page.addInitScript((t) => window.localStorage.setItem('studiosc-theme', t), theme)
      await open(page, [
        entry('Running', { next_occurrence: day(30) }),
        entry('On hold', { next_occurrence: day(31), is_active: false, tags: [HOUSEHOLD_TAG] }),
        entry('Card on hold', { kind: 'subscription', account_id: CARD, next_occurrence: day(32), is_active: false }),
      ])
      await expect(page.locator('html')).toHaveAttribute('data-theme', theme)
      for (const name of ['On hold', 'Card on hold']) {
        const held = rowOf(page, name)
        await expect(held.getByTestId('paused-badge')).toHaveText('Paused')
        await expect(held).toHaveAttribute('data-paused', 'true')
        expect(await fadedOver(held), 'no part of it, and nothing around it, is see-through').toEqual([])
        const texts = await colouredTexts(held)
        expect(texts.map((t) => t.text), 'its name and its state among them').toEqual(expect.arrayContaining([name, 'Paused']))
        for (const { text, colour, behind } of texts) expect(contrast(colour, behind), `"${text}", ${colour} on ${behind}`).toBeGreaterThanOrEqual(4.5)
      }
      await expect(rowOf(page, 'Running').getByTestId('paused-badge')).toHaveCount(0)
    })
  }

  test('turning auto-post off says that it is working, and sends once', async ({ page }) => {
    const laptop = entry('Laptop, 12 months', { kind: 'installment', account_id: CARD, end_mode: 'after_occurrences', max_occurrences: 5, occurrences_paid: 7, next_occurrence: day(30), auto_post_enabled: true, installment_reviewed: true })
    const { entries } = await open(page, [laptop])
    let sent = 0
    let answer = gate()
    let refuse = true
    await page.route(`**/api/v1/budget-entries/${laptop.id}/auto-post`, async (route) => {
      sent += 1
      expect(route.request().postDataJSON()).toEqual({ enabled: false })
      await answer.wait
      if (refuse) return route.fulfill({ status: 409, json: { detail: 'Refused by the test' } })
      entries[0] = { ...laptop, auto_post_enabled: false }
      return route.fulfill({ json: { entry_id: laptop.id, auto_post_enabled: false } })
    })
    const row = rowOf(page, 'Laptop, 12 months')
    const button = page.getByTestId('due-details-auto-post-off')
    await expect(row.getByTestId('installment-auto-post-state')).toHaveText('Auto-post on')

    await openDetails(row)
    await endMoves(page)
    await expect(button).toHaveText('Turn off auto-post', { useInnerText: true })
    // Twice in the same instant, before anything is drawn, and again once it is.
    await button.evaluate((el: HTMLButtonElement) => {
      el.click()
      el.click()
    })
    await expect(button).toHaveText('Saving…', { useInnerText: true })
    await button.click({ force: true })
    await button.press('Enter')
    expect(sent).toBe(1)
    answer.open()
    await expect(page.getByTestId('toast-message')).toHaveText('Refused by the test')
    await expect(row.getByTestId('installment-auto-post-state')).toHaveText('Auto-post on')

    refuse = false
    answer = gate()
    answer.open()
    await openDetails(row)
    await button.click()
    await expect(row.getByTestId('installment-auto-post-state')).toHaveText('Auto-post off')
    await expect(page.getByTestId('due-details')).toHaveCount(0)
    expect(sent).toBe(2)
  })

  test('says when an entry is due only for full active entries', async ({ page }) => {
    const rows = [
      entry('Late', { next_occurrence: day(-1) }),
      entry('Today', { next_occurrence: day(0) }),
      entry('Tomorrow', { next_occurrence: day(1) }),
      // A second section, so no row waits on a second page.
      entry('Seventh day', { account_id: CARD, kind: 'subscription', next_occurrence: day(7) }),
      entry('Eighth day', { account_id: CARD, kind: 'subscription', next_occurrence: day(8) }),
      entry('Paused late', { account_id: CARD, kind: 'subscription', next_occurrence: day(-5), is_active: false }),
      entry('Paid off', { account_id: CARD, kind: 'subscription', next_occurrence: day(-3), end_mode: 'after_occurrences', max_occurrences: 0, occurrences_paid: 3 }),
    ]
    const late: LimitedBudgetEntry = { ...limitedRecurring[0], display_name: 'Others late', next_occurrence: day(-2) }
    await open(page, [...rows, late])
    // A phone's row has the date and, for one that is late, the word under the name.
    const phone = onPhone(page)
    const says = async (name: string, when: string, tone: string, overdue = false): Promise<void> => {
      const row = rowOf(page, name)
      if (phone) await expect(row.getByTestId('due-when')).toHaveCount(0)
      else {
        await expect(row.getByTestId('due-when')).toHaveText(when)
        if (when !== '') await expect(row.getByTestId('due-when').locator('[data-status]')).toHaveAttribute('data-status', tone)
      }
      await expect(row.getByText('Overdue', { exact: true })).toHaveCount(overdue ? 1 : 0)
    }
    await says('Late', '1 day overdue', 'danger', true)
    await says('Today', 'Due today', 'warn')
    await says('Tomorrow', 'Due tomorrow', 'warn')
    await says('Seventh day', 'In 7 days', 'muted')
    await says('Eighth day', 'In 8 days', 'muted')
    // Paused, paid off, and someone else's.
    await says('Paused late', '', '')
    await says('Paid off', '', '')
    await expect(rowOf(page, 'Paid off').getByTestId('installment-paid')).toHaveText('Fully paid')
    await says('Others late', '', '')
  })

  test('an entry due twice a month shows its own next day, not a stored date that is none of its days', async ({ page }) => {
    const twice = { cadence: 'semi_monthly', semi_monthly_day_1: 1, semi_monthly_day_2: 15 } as const
    const off = entry('Allowance', { ...twice, next_occurrence: day(-6) })
    const over = entry('Old allowance', { ...twice, next_occurrence: day(-6), end_mode: 'on_date', end_date: day(-2) })
    await open(page, [entry('Tomorrow', { next_occurrence: day(1) }), off, over])
    // As the server has it: only a day of the entry's can be asked for.
    const asked: string[] = []
    const moved: string[] = []
    await page.route(/\/api\/v1\/budget-entries\/\d+\/occurrences(\/.*)?(\?.*)?$/, (route) => {
      const url = new URL(route.request().url())
      if (route.request().method() === 'PUT') {
        moved.push(url.pathname.split('/').at(-2) ?? '')
        return route.fulfill(json({}))
      }
      const include = url.searchParams.get('include') ?? ''
      asked.push(include)
      if (include !== '2026-03-15') return route.fulfill(json({ detail: 'not a scheduled day' }, 422))
      const listed = [include, '2026-04-01'].map((occurrence_date, at) => ({ occurrence_date, effective_date: occurrence_date, due: false, linked: null, skipped_before: at, omitted_before: 0 }))
      const body: EntryOccurrences = { entry_id: off.id, today: '2026-03-12', capped: false, kind: 'cash', due_unposted: 0, oldest_due: null, latest_due: null, oldest_unrecorded: include, omitted: 0, occurrences: listed }
      return route.fulfill(json(body))
    })

    expect(await titles(page, 'bills')).toEqual(['Tomorrow', 'Allowance', 'Old allowance'])
    const row = rowOf(page, 'Allowance')
    await expect(row.getByTestId('due-date')).toHaveText('Mar 15')
    await expect(row.getByText('Overdue', { exact: true })).toHaveCount(0)
    if (!onPhone(page)) await expect(row.getByTestId('due-when')).toHaveText('In 3 days')
    const details = await openDetails(row)
    await expect(details.locator('[data-fact="Due"]')).toContainText('Mar 15th, 2026')
    await expect(details).not.toContainText('Mar 6')
    await page.keyboard.press('Escape')

    await chooseFromRow(row, 'Change date')
    await expect(page.getByTestId('force-date-input')).toHaveValue('2026-03-15')
    expect(new Set(asked)).toEqual(new Set(['2026-03-15']))
    await page.getByTestId('force-date-input').fill('2026-03-17')
    await page.getByTestId('force-date-save').click()
    await expect.poll(() => moved).toEqual(['2026-03-15'])
    await expect(page.getByTestId('force-date-dialog')).toHaveCount(0)

    // Its last day has gone by: no date, and nothing that needs one.
    const ended = rowOf(page, 'Old allowance')
    await expect(ended.getByTestId('due-date')).toHaveCount(0)
    await expect(ended.getByTestId('ended-badge')).toHaveText('No date left')
    await expect(ended.getByText('Overdue', { exact: true })).toHaveCount(0)
    await expect(ended.locator('[data-due-main]')).toHaveCount(0)
    const endedDetails = await openDetails(ended)
    await expect(endedDetails.locator('[data-fact="Due"]')).toHaveCount(0)
    await expect(endedDetails.getByRole('button', { name: 'Change date' })).toHaveCount(0)
    await expect(endedDetails.getByRole('button', { name: 'Edit' })).toBeVisible()
  })

  test('says No match when nothing fits, and Clear filters clears the search, status and account, not the tag', async ({ page }) => {
    await open(page, [
      entry('Alpha active', { next_occurrence: day(10), amount: 900, tags: [TRIP_TAG] }),
      entry('Beta active', { next_occurrence: day(11), amount: 100, tags: [TRIP_TAG] }),
      ...subscriptions(3),
    ])
    const empty = page.getByTestId('recurring-no-match')
    await pickTag(page, TRIP_TAG.name)
    await expect.poll(() => groupsShown(page)).toEqual([{ group: 'Bills', count: '2', rows: ['Alpha active', 'Beta active'] }])
    await pickSort(page, 'Largest first')
    await pickAccount(page, 'BPI Payroll')
    await searchBox(page).fill('active')
    await expect(empty).toHaveCount(0)
    await pickStatus(page, 'Paused')
    await expect(section(page, 'bills')).toHaveCount(0)
    await expect(empty).toContainText('No match')
    await expect(empty).toContainText('No recurring entry fits these filters.')
    expect(new URL(page.url()).search).toMatch(/status=paused/)
    await empty.getByRole('button', { name: 'Clear filters', exact: true }).click()
    await expect(empty).toHaveCount(0)
    expect(await groupsShown(page), 'every match again, sorted as it was').toEqual([{ group: 'Bills', count: '2', rows: ['Alpha active', 'Beta active'] }])
    await expectValue(page.getByTestId('recurring-sort'), 'amount')
    await expectValue(page.getByTestId('recurring-status'), 'all')
    await expect(accountFilter(page)).toHaveAccessibleName(/ All accounts$/)
    await expect(searchBox(page)).toHaveValue('')
    await hasTag(page, TRIP_TAG.name)
    expect(Object.fromEntries(new URL(page.url()).searchParams)).toEqual({ tab: 'recurring', tag: '42' })
  })

  test('says so when a tag alone leaves nothing, with nothing to clear', async ({ page }) => {
    await open(page, [entry('Plain rent', { next_occurrence: day(10) })])
    await pickTag(page, TRIP_TAG.name)
    const empty = page.getByTestId('recurring-no-match')
    await expect(empty).toContainText('No recurring entry has this tag.')
    await expect(empty.getByRole('button')).toHaveCount(0)
    await searchBox(page).fill('rent')
    await empty.getByRole('button', { name: 'Clear filters', exact: true }).click()
    await expect(empty).toContainText('No recurring entry has this tag.')
    await pickTag(page, null)
    await expect.poll(() => titles(page, 'bills')).toEqual(['Plain rent'])
  })

  test('preserves existing Recurring entry actions and behavior in the other Allocations tabs', async ({ page }) => {
    const meralco = entry('Meralco', { amount: 4600, next_occurrence: day(5) })
    const fake = await open(page, [meralco, ...subscriptions(1)])
    await addRoutes(page, [
      apiRoute<EntryOccurrences>('GET', `/budget-entries/${meralco.id}/occurrences`, {
        entry_id: meralco.id, today: '2026-03-12', capped: false, kind: 'cash', due_unposted: 0, omitted: 0, occurrences: [],
      }),
    ])
    // Recurring: Mark paid opens its dialog, Edit the edit form, Add the empty form.
    await rowOf(page, 'Meralco').getByTestId('entry-mark-paid-button').click()
    await expect(page.getByTestId('mark-paid-dialog')).toContainText('Mark Meralco as paid')
    await page.getByTestId('mark-paid-dialog').getByRole('button', { name: 'Cancel', exact: true }).click()
    await expect(page.getByTestId('mark-paid-dialog')).toHaveCount(0)
    await chooseFromRow(rowOf(page, 'Meralco'), 'Edit recurring entry')
    await expect(top(page).getByRole('button', { name: 'Update recurring entry', exact: true })).toBeVisible()
    await top(page).getByRole('button', { name: 'Cancel', exact: true }).click()
    await page.getByRole('button', { name: 'Add recurring entry', exact: true }).first().click()
    await expect(top(page).getByRole('button', { name: 'Save recurring entry', exact: true })).toBeVisible()
    await top(page).getByRole('button', { name: 'Cancel', exact: true }).click()
    const asked = fake.gets.length

    // Each other tab does one write, and what the API then lists carries it. The calls are fakes that change state.
    const allocations: Allocation[] = [...household.allocations]
    const created: Record<string, unknown>[] = []
    await page.route(
      (url) => url.pathname === '/api/v1/allocations/',
      async (route) => {
        const request = route.request()
        if (request.method() === 'POST') {
          const sent = request.postDataJSON() as Record<string, unknown>
          created.push(sent)
          // The API refuses a type it does not know, so a missing or wrong one fails the test instead of passing as savings.
          if (sent.allocation_type !== 'budget' && sent.allocation_type !== 'savings') return route.fulfill(json({ detail: 'invalid allocation_type' }, 422))
          const saved = savedAllocation({
            id: 900 + created.length,
            name: String(sent.name),
            allocation_type: sent.allocation_type,
            current_amount: 0,
            target_amount: typeof sent.target_amount === 'number' ? sent.target_amount : undefined,
            account_id: typeof sent.account_id === 'number' ? sent.account_id : undefined,
          })
          allocations.push(saved)
          return route.fulfill(json(saved, 201))
        }
        if (request.method() !== 'GET') return route.fallback()
        const ranked = new URL(request.url()).searchParams.get('ranked')
        const rankedIds = new Set(rankedGoals(allocations).map((a) => a.id))
        const items = ranked === 'true' ? rankedGoals(allocations) : ranked === 'false' ? allocations.filter((a) => !rankedIds.has(a.id)) : allocations
        return route.fulfill(json({ items, total: items.length, has_more: false }))
      },
    )
    // The ranked Savings goals read their own endpoint, which carries the new goal too.
    await page.route(
      (url) => url.pathname === '/api/v1/allocations/ranked',
      (route) => (route.request().method() === 'GET' ? route.fulfill(json({ items: rankedGoals(allocations) })) : route.fallback()),
    )
    const wishlist: WishlistItem[] = householdWishlist.map((i) => ({ ...i }))
    const purchases: Record<string, unknown>[] = []
    await page.route(
      (url) => url.pathname === '/api/v1/wishlist/',
      async (route) => {
        const request = route.request()
        if (request.method() !== 'GET') return route.fallback()
        const onlyUnbought = new URL(request.url()).searchParams.get('is_purchased') === 'false'
        return route.fulfill(json(onlyUnbought ? wishlist.filter((i) => !i.is_purchased) : wishlist))
      },
    )
    await page.route(
      (url) => /^\/api\/v1\/wishlist\/\d+$/.test(url.pathname),
      async (route) => {
        const request = route.request()
        if (request.method() !== 'PUT') return route.fallback()
        const id = Number(new URL(request.url()).pathname.split('/').pop())
        const sent = request.postDataJSON() as Record<string, unknown>
        purchases.push(sent)
        const bought = wishlist.map((i) => (i.id === id ? { ...i, is_purchased: sent.is_purchased === true, purchased_at: '2026-03-12T10:00:00Z' } : i))
        wishlist.splice(0, wishlist.length, ...bought)
        return route.fulfill(json(bought.find((i) => i.id === id)))
      },
    )
    // Every request to the entries API from the purchase on, whatever its method or path.
    const entryCalls: string[] = []
    // Every write the page sends across the three tabs, in order.
    const writes: string[] = []
    let recording = false
    page.on('request', (request) => {
      const path = new URL(request.url()).pathname
      if (recording && path.startsWith('/api/v1/budget-entries')) entryCalls.push(`${request.method()} ${path}`)
      if (path.startsWith('/api/v1/') && request.method() !== 'GET') writes.push(`${request.method()} ${path.slice('/api/v1'.length)}`)
    })

    await tab(page, 'Budgets').click()
    await expect(page.locator('main').getByText('Groceries', { exact: true })).toBeVisible()
    await page.getByRole('button', { name: 'Add budget', exact: true }).click()
    await expect(page.getByRole('heading', { name: 'Create budget envelope', exact: true })).toBeVisible()
    await top(page).locator('[data-field="name"]').fill('Pets')
    await top(page).locator('[data-field="target_amount"]').fill('2500')
    await top(page).getByRole('button', { name: /Groceries/ }).first().click()
    await top(page).getByRole('button', { name: 'Create budget envelope', exact: true }).click()
    await expect.poll(() => created.length, { message: 'one POST for the new envelope' }).toBe(1)
    expect(created[0], 'the envelope is sent as a budget with its limit').toMatchObject({ name: 'Pets', allocation_type: 'budget', target_amount: 2500, configuration: { category_ids: [GROCERIES_CATEGORY] } })
    await expect(page.locator('main').getByText('Pets', { exact: true })).toBeVisible()

    await tab(page, 'Savings').click()
    await expect(page.locator('main').getByText('Emergency fund', { exact: true })).toBeVisible()
    await page.getByRole('button', { name: 'Add savings goal', exact: true }).click()
    await expect(page.getByRole('heading', { name: 'Create savings tracker', exact: true })).toBeVisible()
    await chooseAccount(top(page), 'account_id', 'Metrobank Savings')
    await top(page).locator('[data-field="name"]').fill('Rainy day')
    await top(page).getByRole('button', { name: 'Create savings tracker', exact: true }).click()
    await expect.poll(() => created.length, { message: 'a second POST for the new goal' }).toBe(2)
    expect(created[1], 'the goal is sent on the chosen account').toMatchObject({ name: 'Rainy day', allocation_type: 'savings', account_id: SAVINGS })
    await expect(page.locator('main').getByText('Rainy day', { exact: true })).toBeVisible()

    await tab(page, 'Wishlist').click()
    await expect(page.locator('main').getByText('Work laptop', { exact: true })).toBeVisible()
    await page.getByRole('button', { name: 'Add wishlist item', exact: true }).click()
    await expect(page.getByRole('heading', { name: 'Add item', exact: true })).toBeVisible()
    await top(page).getByRole('button', { name: 'Cancel', exact: true }).click()
    recording = true
    // The purchase refreshes the wishlist list and its plan; both answers are awaited before the checks that follow.
    const refreshedList = page.waitForResponse((r) => r.request().method() === 'GET' && new URL(r.url()).pathname === '/api/v1/wishlist/')
    const refreshedPlan = page.waitForResponse((r) => r.request().method() === 'GET' && new URL(r.url()).pathname === '/api/v1/wishlist/plan')
    await purchase(page.getByTestId('wishlist-item-801')).click()
    await expect.poll(() => purchases.length, { message: 'one PUT for the purchase' }).toBe(1)
    expect(purchases[0], 'the purchase sends only the flag').toEqual({ is_purchased: true })
    await expect(page.getByTestId('wishlist-item-801')).toHaveCount(0)
    await Promise.all([refreshedList, refreshedPlan])
    await page.getByLabel('Show purchased').check()
    await expect(page.getByTestId('wishlist-item-801')).toContainText('Purchased')
    await expect(page.getByTestId('wishlist-item-801').getByRole('button', { name: 'Not purchased' })).toBeVisible()
    await settle(page)
    expect(writes, 'one write per tab and nothing else').toEqual(['POST /allocations/', 'POST /allocations/', 'PUT /wishlist/801'])
    expect(entryCalls, 'a purchase and the refresh it causes ask for no budget entries').toEqual([])
    expect(fake.gets.length, 'the other tabs ask for no recurring entries').toBe(asked)
  })
})

// STU-1003 (AC8): a row's buttons are 44px tall on a touch screen, and "Delete recurring entry" stands right under its
// row's words.
test('at 360 px no button covers a word of its entry', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 800 })
  await open(page, [
    entry('Payroll', { entry_type: 'income', kind: null, amount: 41250, next_occurrence: day(3) }),
    entry('Condominium association dues', { amount: 112400.55, next_occurrence: day(2) }),
    entry('Laptop, 12 months', { kind: 'installment', amount: 12500, next_occurrence: day(9), max_occurrences: 12 }),
    entry('Gym membership', { amount: 1500, next_occurrence: day(20) }),
    { ...limitedRecurring[0], permissions: { can_edit: false, can_delete: true, can_post: false, can_revert: false, can_tag: false } },
  ])
  const rows = page.getByTestId('recurring-list').getByTestId('due-row')
  await expect(rows).toHaveCount(5)
  for (const name of ['Mark received: Payroll', 'Review: Laptop, 12 months', 'Delete recurring entry']) await expect(rows.getByRole('button', { name, exact: true })).toBeVisible()
  const covered = () => rows.evaluateAll((all) =>
    all.flatMap((row) => {
      const buttons = [...row.querySelectorAll('button:not([data-row-title])')].filter((b) => b.checkVisibility())
      const words = document.createTreeWalker(row, NodeFilter.SHOW_TEXT)
      const found: string[] = []
      while (words.nextNode()) {
        const node = words.currentNode
        const parent = node.parentElement!
        if (!node.textContent!.trim() || !parent.checkVisibility() || buttons.some((b) => b.contains(parent))) continue
        // What a cut line shows of its words ends at that line's own edge, and a word's box is 2 px taller than its letters at both ends.
        const line = parent.closest('.truncate, .line-clamp-2')?.getBoundingClientRect()
        const range = document.createRange()
        range.selectNodeContents(node)
        for (const t of range.getClientRects()) {
          const right = Math.min(t.right, line?.right ?? Infinity)
          const over = buttons.find((b) => ((r) => t.left < r.right - 0.5 && r.left < right - 0.5 && t.top + 2 < r.bottom && r.top < t.bottom - 2)(b.getBoundingClientRect()))
          if (over) found.push(`"${over.textContent!.trim()}" over "${node.textContent!.trim()}"`)
        }
      }
      return found
    }),
  )
  for (const width of [360, 390, 430]) {
    await page.setViewportSize({ width, height: 800 })
    await expect.poll(covered, `${width} px`).toEqual([])
  }
})

test.describe('a list row’s neighbour is not covered (AC8)', () => {
  test.skip(({ hasTouch }) => !hasTouch, 'touch only')

  const deleteOnly = { can_edit: false, can_delete: true, can_post: false, can_revert: false, can_tag: false }
  const only = (name: string, next: number): BudgetEntry => entry(name, { next_occurrence: day(next), permissions: deleteOnly })
  // Tags on more than one line, which a row that opens nothing shows in full above the button.
  const tags = Array.from({ length: 8 }, (_, n) => ({ ...TRIP_TAG, id: 500 + n, name: `Long holiday tag ${n}` }))
  const places: { place: string; entries: () => BudgetEntry[] }[] = [
    { place: 'under the facts of a limited row', entries: () => limitedRecurring.map((row) => ({ ...row, tags, permissions: deleteOnly })) },
    { place: 'on the action line', entries: () => [only('Gym membership', 1), only('Internet plan', 2)] },
  ]
  for (const { place, entries } of places) {
    test(`a delete button covers no neighbour: ${place}`, async ({ page }) => {
      // The two rows, and two ordinary ones after them with their own controls.
      await open(page, [...entries(), entry('Active one', { next_occurrence: day(10) }), entry('Active two', { next_occurrence: day(11) })])
      await expect(page.getByRole('button', { name: 'Delete recurring entry', exact: true })).toHaveCount(2)
      if (place.includes('limited')) await expect(page.getByTestId('recurring-list').getByTestId('tag-chip')).toHaveCount(16)
      // Both buttons themselves, and every other control on the list: each still gets the press at its own edges.
      const controls = page.locator(`#main-content :is(button, a[href], ${FIELD}, input, [role="button"], [role="tab"])`).filter({ visible: true })
      expect(await controls.count()).toBeGreaterThan(8)
      const covered: string[] = []
      for (const control of await controls.all()) {
        await control.evaluate((element) => element.scrollIntoView({ block: 'center', behavior: 'instant' }))
        covered.push(
          ...(await control.evaluate((element) => {
            const box = element.getBoundingClientRect()
            const points = { top: [box.left + box.width / 2, box.top + 2], bottom: [box.left + box.width / 2, box.bottom - 2], left: [box.left + 2, box.top + box.height / 2], right: [box.right - 2, box.top + box.height / 2] }
            return Object.entries(points).flatMap(([edge, [x, y]]) => {
              const hit = document.elementFromPoint(x, y)
              return element.contains(hit) ? [] : [`${element.textContent!.trim().slice(0, 30)}: ${edge} is under ${hit?.textContent?.trim().slice(0, 30)}`]
            })
          })),
        )
      }
      expect(covered).toEqual([])
    })
  }
})
