// STU-826: Archive and Unarchive on Plans' Recurring tab, which since STU-993 are in a row's details. The API is faked in the browser, as in
// `recurring-sections.spec.ts`: a stateful stand-in for `GET /budget-entries/` plus the two POSTs, which can be made
// to fail. The server computes `archived` (a manual archive or the automatic one), so the UI only reads it; a test
// that needs an automatically archived row serves `archived: true` with `archive_state: null`. There is no backend.
import { expect, test } from '@playwright/test'
import type { Locator, Page } from '@playwright/test'
import type { BudgetEntry, FullBudgetEntry, PaginatedResponse, RecordPermissions } from '@tally-trace/shared'
import { chooseAccount } from './support/accountSelect'
import { household, householdViewRoutes, householdWishlistRoutes, limitedRecurring, mockHousehold } from './support/fixtures/household'
import type { HouseholdData } from './support/fixtures/household'
import { addRoutes } from './support/mockApi'
import { chooseIn } from './support/select'
import { openDetails } from './support/transactions'
import { pickTag } from './support/tagFilter'

test.use({ locale: 'en-US' })

const PERMS: RecordPermissions = { can_edit: true, can_delete: true, can_post: true, can_revert: true, can_tag: true }
const VIEW_ONLY: RecordPermissions = { can_edit: false, can_delete: false, can_post: false, can_revert: false, can_tag: false }
/** The household's accounts: BPI Payroll, Metrobank Savings, GCash, Cash on hand, the HSBC card. */
const [PAYROLL, , GCASH, , CARD] = [11, 12, 13, 14, 15]

const HOUSEHOLD_TAG = { id: 41, name: 'Household', color: '#3f6b5c', is_system: true }

const two = (n: number): string => String(n).padStart(2, '0')
/** `2026-03-12` is the fixed "today" of the household fixture. */
const day = (offset: number): string => {
  const d = new Date(Date.UTC(2026, 2, 12 + offset))
  return `${d.getUTCFullYear()}-${two(d.getUTCMonth() + 1)}-${two(d.getUTCDate())}T00:00:00`
}

let nextId = 5000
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

/** A card installment with `left` payments to go, active unless it is finished. */
const installment = (name: string, left: number, over: Partial<FullBudgetEntry> = {}): FullBudgetEntry =>
  entry(name, {
    kind: 'installment',
    account_id: CARD,
    end_mode: 'after_occurrences',
    max_occurrences: left,
    occurrences_paid: 6,
    is_active: left > 0,
    next_occurrence: day(20),
    ...over,
  })
/** A finished plan, not archived yet. */
const finished = (name: string, over: Partial<FullBudgetEntry> = {}): FullBudgetEntry => installment(name, 0, { archived: false, archive_state: null, ...over })
/** A finished plan in the archive (`auto` is the automatic archive: no stored state). */
const archivedPlan = (name: string, over: Partial<FullBudgetEntry> = {}, auto = false): FullBudgetEntry =>
  installment(name, 0, { archived: true, archive_state: auto ? null : 'archived', ...over })

interface Failure {
  status: number
  detail: string
}
interface Fake {
  entries: BudgetEntry[]
  /** Every Archive and Unarchive POST, in order. */
  posts: string[]
  /** Answers the next POST of that action with this failure instead (it stays until cleared). */
  fail: { archive?: Failure; unarchive?: Failure }
  /** Holds the POST for an entry (by id) until its promise settles, so a request can stay in flight. */
  gates: Map<number, Promise<void>>
}

const json = (body: unknown, status = 200): { status: number; contentType: string; body: string } => ({
  status,
  contentType: 'application/json',
  body: JSON.stringify(body),
})

async function open(page: Page, entries: BudgetEntry[]): Promise<Fake> {
  const data: HouseholdData = { ...household, entries }
  await mockHousehold(page, data)
  await addRoutes(page, [...householdViewRoutes(household), ...householdWishlistRoutes()])
  const fake: Fake = { entries: [...entries], posts: [], fail: {}, gates: new Map() }
  await page.route(
    (url) => url.pathname === '/api/v1/budget-entries/',
    async (route) => {
      if (route.request().method() !== 'GET') return route.fallback()
      const query = new URL(route.request().url()).searchParams
      const after = Number(query.get('after_id') ?? 0)
      const limit = Number(query.get('limit') ?? 50)
      const tag = query.get('tag')
      const matches = fake.entries
        .filter((e) => e.id > after && (tag === null || (e.view === 'full' && e.tags.some((t) => t.id === Number(tag)))))
        .sort((a, b) => a.id - b.id)
      const items = matches.slice(0, limit)
      const body: PaginatedResponse<BudgetEntry> = { items, total: matches.length, has_more: items.length < matches.length }
      return route.fulfill(json(body))
    },
  )
  await page.route(
    (url) => /^\/api\/v1\/budget-entries\/\d+\/(archive|unarchive)$/.test(url.pathname),
    async (route) => {
      const parts = new URL(route.request().url()).pathname.split('/')
      const action = parts.pop() as 'archive' | 'unarchive'
      const id = Number(parts.pop())
      fake.posts.push(`${action}:${id}`)
      await fake.gates.get(id)
      const failure = fake.fail[action]
      if (failure) return route.fulfill(json({ detail: failure.detail }, failure.status))
      const found = fake.entries.find((e) => e.id === id)
      if (!found || found.view !== 'full') return route.fulfill(json({ detail: 'Not found' }, 404))
      const updated: FullBudgetEntry = { ...found, archived: action === 'archive', archive_state: action === 'archive' ? 'archived' : 'kept' }
      fake.entries = fake.entries.map((e) => (e.id === id ? updated : e))
      return route.fulfill(json(updated))
    },
  )
  await page.goto('/allocations?tab=recurring')
  await expect(page.getByRole('heading', { level: 1, name: 'Plans' })).toBeVisible({ timeout: 15_000 })
  await expect(page.locator('[data-testid^="kind-section-"]').first()).toBeVisible()
  return fake
}

const section = (page: Page, key: string): Locator => page.getByTestId(`kind-section-${key}`)
const headerCount = (page: Page, key: string): Locator => page.getByTestId(`${key}-count`)
const toggle = (page: Page, key: string): Locator => page.getByTestId(`${key}-archived-toggle`)
const archivedList = (page: Page, key: string): Locator => page.getByTestId(`${key}-archived-list`)
const pager = (page: Page, key: string): Locator => page.getByTestId(`${key}-pager`)
const archivedPager = (page: Page, key: string): Locator => page.getByTestId(`${key}-archived-pager`)
const rowOf = (scope: Locator, name: string): Locator => scope.getByTestId('due-row').filter({ has: scope.page().getByTestId('due-name').getByText(name, { exact: true }) })
/** The titles of a section's main list: every row not inside its Archived disclosure. */
const mainTitles = (page: Page, key: string): Promise<string[]> =>
  section(page, key)
    .getByTestId('due-name')
    .evaluateAll((els) => els.filter((el) => !el.closest('[data-testid$="-archived"]')).map((el) => (el.textContent ?? '').trim()))
const archivedTitles = (page: Page, key: string): Promise<string[]> => archivedList(page, key).getByTestId('due-name').allInnerTexts()
/** What an open row's details offer of the two. */
const archiveButton = (page: Page): Locator => page.getByTestId('due-details-archive')
const unarchiveButton = (page: Page): Locator => page.getByTestId('due-details-unarchive')
const close = async (page: Page): Promise<void> => {
  await page.getByTestId('due-details').getByRole('button', { name: 'Close', exact: true }).click()
  await expect(page.getByTestId('due-details')).toHaveCount(0)
}
/** Opens the row, checks which of the two it offers, and closes it again. */
const offers = async (row: Locator, what: 'Archive' | 'Unarchive' | null): Promise<void> => {
  const page = row.page()
  await openDetails(row)
  await expect(archiveButton(page)).toHaveCount(what === 'Archive' ? 1 : 0)
  await expect(unarchiveButton(page)).toHaveCount(what === 'Unarchive' ? 1 : 0)
  await close(page)
}
const expand = async (page: Page, key: string): Promise<void> => {
  if ((await toggle(page, key).getAttribute('aria-expanded')) !== 'true') await toggle(page, key).click()
  await expect(toggle(page, key)).toHaveAttribute('aria-expanded', 'true')
}
const pickStatus = async (page: Page, label: 'All statuses' | 'Active' | 'Paused'): Promise<void> => {
  await chooseIn(page.getByTestId('recurring-status'), { label })
}
const goToPage = (pagerLocator: Locator, n: number): Promise<void> => pagerLocator.getByRole('button', { name: String(n), exact: true }).click()

test.describe('Recurring archive', () => {
  test('archives a finished installment into the collapsed Archived list', async ({ page }) => {
    const live = installment('Laptop plan', 4)
    const done = finished('Phone plan')
    const fake = await open(page, [live, done])
    await expect(headerCount(page, 'cards')).toHaveText('2')
    expect(await mainTitles(page, 'cards')).toEqual(['Laptop plan', 'Phone plan'])
    await expect(toggle(page, 'cards'), 'no archived entries yet').toHaveCount(0)
    await offers(rowOf(section(page, 'cards'), 'Laptop plan'), null)
    const row = rowOf(section(page, 'cards'), 'Phone plan')
    await offers(row, 'Archive')
    await expect(row).not.toHaveAttribute('data-archived', 'true')
    await openDetails(row)
    await archiveButton(page).click()
    await expect(page.getByTestId('due-details'), 'closed once it is done').toHaveCount(0)
    await expect(toggle(page, 'cards')).toHaveText(/Archived \(1\)/)
    await expect(toggle(page, 'cards'), 'collapsed after the move').toHaveAttribute('aria-expanded', 'false')
    await expect(archivedList(page, 'cards')).toHaveCount(0)
    expect(fake.posts).toEqual([`archive:${done.id}`])
    expect(await mainTitles(page, 'cards')).toEqual(['Laptop plan'])
    await expect(headerCount(page, 'cards'), 'the header counts the live entries').toHaveText('1')
    await expand(page, 'cards')
    expect(await archivedTitles(page, 'cards')).toEqual(['Phone plan'])
    const archivedRow = rowOf(archivedList(page, 'cards'), 'Phone plan')
    await expect(archivedRow).toHaveAttribute('data-archived', 'true')
    await offers(archivedRow, 'Unarchive')
  })

  test('unarchives back into the main list', async ({ page }) => {
    const live = installment('Laptop plan', 4)
    const done = archivedPlan('Phone plan')
    const fake = await open(page, [live, done])
    await expect(toggle(page, 'cards')).toHaveText(/Archived \(1\)/)
    expect(await mainTitles(page, 'cards')).toEqual(['Laptop plan'])
    await expand(page, 'cards')
    await openDetails(rowOf(archivedList(page, 'cards'), 'Phone plan'))
    await unarchiveButton(page).click()
    await expect(toggle(page, 'cards'), 'the disclosure goes with its last entry').toHaveCount(0)
    expect(fake.posts).toEqual([`unarchive:${done.id}`])
    expect(await mainTitles(page, 'cards')).toEqual(['Laptop plan', 'Phone plan'])
    const row = rowOf(section(page, 'cards'), 'Phone plan')
    await expect(row).not.toHaveAttribute('data-archived', 'true')
    // A kept plan can be archived again.
    await offers(row, 'Archive')
    await expect(headerCount(page, 'cards')).toHaveText('2')
  })

  test('keeps the row in place when Archive or Unarchive fails', async ({ page }) => {
    const live = installment('Laptop plan', 4)
    const toArchive = finished('Phone plan')
    const inArchive = archivedPlan('Bike plan')
    const fake = await open(page, [live, toArchive, inArchive])
    const main = section(page, 'cards')
    // Archive refused (409): the row stays in the main list, the API's message is shown, the button works again.
    fake.fail.archive = { status: 409, detail: 'Only a finished installment can be archived' }
    const phone = rowOf(main, 'Phone plan')
    await openDetails(phone)
    await archiveButton(page).click()
    await expect(page.getByTestId('toast-message')).toHaveText('Only a finished installment can be archived')
    await expect(page.getByTestId('due-details')).toHaveCount(0)
    expect(await mainTitles(page, 'cards')).toEqual(['Laptop plan', 'Phone plan'])
    await expect(toggle(page, 'cards')).toHaveText(/Archived \(1\)/)
    delete fake.fail.archive
    await openDetails(phone)
    await archiveButton(page).click()
    await expect(toggle(page, 'cards')).toHaveText(/Archived \(2\)/)
    expect(fake.posts).toEqual([`archive:${toArchive.id}`, `archive:${toArchive.id}`])
    // Unarchive failing (500): the row stays in Archived, the message is shown, the action stays available.
    await page.getByTestId('toast-dismiss').click()
    await expand(page, 'cards')
    fake.fail.unarchive = { status: 500, detail: 'The server could not unarchive this entry' }
    const bike = rowOf(archivedList(page, 'cards'), 'Bike plan')
    await openDetails(bike)
    await unarchiveButton(page).click()
    await expect(page.getByTestId('toast-message')).toHaveText('The server could not unarchive this entry')
    expect((await archivedTitles(page, 'cards')).sort()).toEqual(['Bike plan', 'Phone plan'])
    expect(await mainTitles(page, 'cards')).toEqual(['Laptop plan'])
    await expect(bike).toHaveAttribute('data-archived', 'true')
    await expect(page.getByTestId('due-details')).toHaveCount(0)
    delete fake.fail.unarchive
    await openDetails(bike)
    await unarchiveButton(page).click()
    await expect(toggle(page, 'cards')).toHaveText(/Archived \(1\)/)
    expect((await mainTitles(page, 'cards')).sort()).toEqual(['Bike plan', 'Laptop plan'])
  })

  test('keeps each archive button busy until its own request finishes', async ({ page }) => {
    const first = finished('Phone plan')
    const second = finished('Bike plan')
    const fake = await open(page, [first, second])
    let releaseFirst = (): void => undefined
    let releaseSecond = (): void => undefined
    fake.gates.set(first.id, new Promise<void>((resolve) => (releaseFirst = resolve)))
    fake.gates.set(second.id, new Promise<void>((resolve) => (releaseSecond = resolve)))
    const main = section(page, 'cards')
    /** Its own button says that it is working, and a press on it does nothing. */
    const working = async (): Promise<void> => {
      await expect(archiveButton(page)).toHaveText('Archiving…', { useInnerText: true })
      const sent = fake.posts.length
      await archiveButton(page).click({ force: true })
      await archiveButton(page).press('Enter')
      expect(fake.posts).toHaveLength(sent)
    }
    await openDetails(rowOf(main, 'Phone plan'))
    await archiveButton(page).click()
    await working()
    await close(page)
    await openDetails(rowOf(main, 'Bike plan'))
    await expect(archiveButton(page), 'the other is free').toHaveText('Archive')
    await archiveButton(page).click()
    await expect.poll(() => fake.posts.length).toBe(2)
    await working()
    releaseSecond()
    await expect(toggle(page, 'cards')).toHaveText(/Archived \(1\)/)
    await expect(page.getByTestId('due-details')).toHaveCount(0)
    await openDetails(rowOf(main, 'Phone plan'))
    // The second finishing does not free the first.
    await working()
    releaseFirst()
    await expect(toggle(page, 'cards')).toHaveText(/Archived \(2\)/)
    expect([...fake.posts].sort()).toEqual([`archive:${first.id}`, `archive:${second.id}`].sort())
  })

  test('loads an automatically archived installment into Archived', async ({ page }) => {
    // The server archives a plan once the month of its last payment has passed, so a reload serves `archived: true`
    // with no stored state; the row goes to Archived with no click.
    const live = installment('Laptop plan', 4)
    const done = finished('Phone plan')
    const fake = await open(page, [live, done])
    expect(await mainTitles(page, 'cards')).toEqual(['Laptop plan', 'Phone plan'])
    await expect(toggle(page, 'cards')).toHaveCount(0)
    fake.entries = fake.entries.map((e) => (e.id === done.id ? { ...done, archived: true, archive_state: null } : e))
    await page.getByRole('button', { name: 'Budgets', exact: true }).click()
    await page.getByRole('button', { name: 'Recurring', exact: true }).click()
    await expect(toggle(page, 'cards')).toHaveText(/Archived \(1\)/)
    await expect(toggle(page, 'cards')).toHaveAttribute('aria-expanded', 'false')
    expect(await mainTitles(page, 'cards')).toEqual(['Laptop plan'])
    await expand(page, 'cards')
    expect(await archivedTitles(page, 'cards')).toEqual(['Phone plan'])
    const row = rowOf(archivedList(page, 'cards'), 'Phone plan')
    await expect(row).toHaveAttribute('data-archived', 'true')
    await offers(row, 'Unarchive')
    expect(fake.posts, 'nothing was posted').toEqual([])
  })

  test('hides both archive actions on ineligible recurring rows', async ({ page }) => {
    const entries = [
      installment('Active plan', 3),
      installment('Paused plan', 3, { is_active: false }),
      entry('Completed cash expense', { kind: 'cash', end_mode: 'after_occurrences', max_occurrences: 0, is_active: false, next_occurrence: day(-40) }),
      entry('Completed bill', { kind: 'bill', account_id: CARD, end_mode: 'after_occurrences', max_occurrences: 0, is_active: false, next_occurrence: day(-40) }),
    ]
    await open(page, entries)
    const rows = page.getByTestId('recurring-list').getByTestId('due-row')
    await expect(rows).toHaveCount(4)
    for (const row of await rows.all()) await offers(row, null)
    expect(await mainTitles(page, 'cards')).toEqual(['Active plan', 'Paused plan'])
    expect((await mainTitles(page, 'bills')).sort()).toEqual(['Completed bill', 'Completed cash expense'])
    for (const key of ['cards', 'bills']) {
      await expect(toggle(page, key), `${key} has no Archived disclosure`).toHaveCount(0)
      await expect(page.getByTestId(`${key}-archived`)).toHaveCount(0)
    }
    await expect(page.locator('[data-archived="true"]')).toHaveCount(0)
  })

  test('keeps limited rows in Shared with you and shows archived rows without actions to a demoted creator', async ({ page }) => {
    // A creator demoted to viewer keeps their full view; an auto-archived plan is under Archived with neither action.
    const demoted = archivedPlan('Phone plan', { permissions: VIEW_ONLY }, true)
    const finishedDemoted = finished('Bike plan', { permissions: VIEW_ONLY })
    await open(page, [installment('Laptop plan', 4), demoted, finishedDemoted, ...limitedRecurring])
    expect((await mainTitles(page, 'shared')).sort()).toEqual(['Condo parking rental income', 'Water refill service'])
    await expect(page.getByTestId('shared-archived'), 'a limited row is never archived').toHaveCount(0)
    await expect(toggle(page, 'shared')).toHaveCount(0)
    // A row this person cannot edit opens nothing, so there is nowhere to archive from.
    await expect(section(page, 'shared').locator('button[data-row-title]')).toHaveCount(0)
    await expect(toggle(page, 'cards')).toHaveText(/Archived \(1\)/)
    await expand(page, 'cards')
    expect(await archivedTitles(page, 'cards')).toEqual(['Phone plan'])
    const row = rowOf(archivedList(page, 'cards'), 'Phone plan')
    await expect(row).toHaveAttribute('data-archived', 'true')
    await expect(row.getByRole('button')).toHaveCount(0)
    await expect(rowOf(section(page, 'cards'), 'Bike plan').getByRole('button'), 'a viewer cannot archive a finished plan').toHaveCount(0)
    expect((await mainTitles(page, 'cards')).sort()).toEqual(['Bike plan', 'Laptop plan'])
  })

  test('sorts and filters both lists and resets their independent pagers', async ({ page }) => {
    const live = Array.from({ length: 11 }, (_, i) =>
      installment(`Live ${two(i + 1)}`, 3 + i, { next_occurrence: day(10 + i), amount: 100 + i, account_id: i === 10 ? GCASH : CARD }),
    )
    const paused = installment('Paused 01', 2, { is_active: false, next_occurrence: day(40) })
    const done = Array.from({ length: 12 }, (_, i) =>
      archivedPlan(`Done ${two(i + 1)}`, { next_occurrence: day(-60 + i), amount: 100 + i, account_id: i >= 10 ? GCASH : CARD }),
    )
    await open(page, [...live, paused, ...done])
    const key = 'cards'
    await expect(headerCount(page, key), 'live entries, paused included').toHaveText('12')
    await expect(toggle(page, key)).toHaveText(/Archived \(12\)/)
    await expect(toggle(page, key)).toHaveAttribute('aria-expanded', 'false')
    await expand(page, key)
    await expect(pager(page, key)).toContainText('1–10 of 12')
    await expect(archivedPager(page, key)).toContainText('1–10 of 12')
    // Each list pages on its own.
    await goToPage(archivedPager(page, key), 2)
    await expect(archivedPager(page, key)).toContainText('11–12 of 12')
    await expect(pager(page, key), 'the main pager did not move').toContainText('1–10 of 12')
    expect(await archivedTitles(page, key)).toEqual(['Done 11', 'Done 12'])
    await goToPage(pager(page, key), 2)
    await expect(pager(page, key)).toContainText('11–12 of 12')
    // Sort applies to both lists, which stay on their pages.
    await chooseIn(page.getByTestId('recurring-sort'), 'amount')
    await expect(archivedPager(page, key)).toContainText('11–12 of 12')
    expect(await archivedTitles(page, key)).toEqual(['Done 02', 'Done 01'])
    expect((await mainTitles(page, key)).sort()).toEqual(['Live 01', 'Paused 01'])
    await chooseIn(page.getByTestId('recurring-sort'), 'due')
    // Status Paused: archived entries are inactive, so they stay; the live list has only the paused plan. Both pagers reset.
    await pickStatus(page, 'Paused')
    expect(await mainTitles(page, key)).toEqual(['Paused 01'])
    await expect(pager(page, key)).toHaveCount(0)
    await expect(toggle(page, key)).toHaveText(/Archived \(12\)/)
    await expect(archivedPager(page, key), 'the archived pager reset to page 1').toContainText('1–10 of 12')
    await expect(headerCount(page, key), 'the header counts what is shown').toHaveText('1')
    // Status Active: no archived entry is active, so the disclosure goes; the paused plan leaves the live list.
    await pickStatus(page, 'Active')
    await expect(toggle(page, key)).toHaveCount(0)
    await expect(pager(page, key)).toContainText('1–10 of 11')
    await expect(headerCount(page, key)).toHaveText('11')
    // Account filter: GCASH holds one live and two archived plans.
    await pickStatus(page, 'All statuses')
    await goToPage(archivedPager(page, key), 2)
    await goToPage(pager(page, key), 2)
    await chooseAccount(page.locator('main'), 'recurring-account', 'GCash')
    expect(await mainTitles(page, key)).toEqual(['Live 11'])
    await expect(toggle(page, key)).toHaveText(/Archived \(2\)/)
    expect(await archivedTitles(page, key)).toEqual(['Done 11', 'Done 12'])
    await expect(headerCount(page, key)).toHaveText('1')
    await pickStatus(page, 'Active')
    await expect(toggle(page, key), 'Active leaves no archived GCash entry').toHaveCount(0)
    await pickStatus(page, 'All statuses')
    await chooseAccount(page.locator('main'), 'recurring-account', 'All accounts')
    // Search resets both pagers, and counts only what matches.
    await expect(toggle(page, key)).toHaveText(/Archived \(12\)/)
    await goToPage(archivedPager(page, key), 2)
    await goToPage(pager(page, key), 2)
    await page.getByTestId('recurring-search').fill('Done')
    await expect(archivedPager(page, key), 'search reset the archived pager').toContainText('1–10 of 12')
    await expect(headerCount(page, key), 'no live entry matches').toHaveText('0')
    await expect(page.getByTestId(`${key}-all-archived`)).toBeVisible()
    await page.getByTestId('recurring-search').fill('')
    await expect(pager(page, key), 'clearing the search reset the main pager').toContainText('1–10 of 12')
    await expect(headerCount(page, key)).toHaveText('12')
    // A search only the archive answers, under a status that shows no archive: nothing is left, and Clear filters brings all back.
    await goToPage(archivedPager(page, key), 2)
    await page.getByTestId('recurring-search').fill('Done')
    await pickStatus(page, 'Active')
    await expect(section(page, key)).toHaveCount(0)
    await page.getByTestId('recurring-clear-filters').click()
    await expect(archivedPager(page, key)).toContainText('1–10 of 12')
    await expect(pager(page, key)).toContainText('1–10 of 12')
  })

  test('resets both pagers when the tag or the account changes', async ({ page }) => {
    // Twenty-four live and as many archived plans: 22 carry the tag, 12 of those sit on GCash. Every filtered list still
    // spans two pages, so a pager that merely clamped would stay on page 2.
    const live = Array.from({ length: 24 }, (_, i) =>
      installment(`Live ${two(i + 1)}`, 3, {
        tags: i < 22 ? [HOUSEHOLD_TAG] : [],
        account_id: i < 12 ? GCASH : CARD,
        next_occurrence: day(10 + i),
      }),
    )
    const done = Array.from({ length: 24 }, (_, i) =>
      archivedPlan(`Done ${two(i + 1)}`, {
        tags: i < 22 ? [HOUSEHOLD_TAG] : [],
        account_id: i < 12 ? GCASH : CARD,
        next_occurrence: day(-60 + i),
      }),
    )
    await open(page, [...live, ...done])
    const key = 'cards'
    await expand(page, key)
    await expect(pager(page, key)).toContainText('1–10 of 24')
    await expect(archivedPager(page, key)).toContainText('1–10 of 24')
    await goToPage(pager(page, key), 2)
    await goToPage(archivedPager(page, key), 2)
    await expect(pager(page, key)).toContainText('11–20 of 24')
    await expect(archivedPager(page, key)).toContainText('11–20 of 24')
    await pickTag(page, 'Household')
    await expect(pager(page, key), 'the tag change reset the main pager').toContainText('1–10 of 22')
    await expect(archivedPager(page, key), 'the tag change reset the archived pager').toContainText('1–10 of 22')
    await goToPage(pager(page, key), 2)
    await goToPage(archivedPager(page, key), 2)
    await expect(pager(page, key)).toContainText('11–20 of 22')
    await expect(archivedPager(page, key)).toContainText('11–20 of 22')
    await chooseAccount(page.locator('main'), 'recurring-account', 'GCash')
    await expect(pager(page, key), 'the account change reset the main pager').toContainText('1–10 of 12')
    await expect(archivedPager(page, key), 'the account change reset the archived pager').toContainText('1–10 of 12')
  })

  test('keeps Archived collapsed with its count', async ({ page }) => {
    await open(page, [
      installment('Laptop plan', 4),
      archivedPlan('Phone plan'),
      archivedPlan('Bike plan', {}, true),
      entry('Gym', { kind: 'cash' }),
    ])
    // Collapsed by default, with the count of what matches.
    await expect(toggle(page, 'cards')).toHaveText(/Archived \(2\)/)
    await expect(toggle(page, 'cards')).toHaveAttribute('aria-expanded', 'false')
    await expect(archivedList(page, 'cards')).toHaveCount(0)
    expect(await mainTitles(page, 'cards')).toEqual(['Laptop plan'])
    await expect(page.locator('[data-archived="true"]')).toHaveCount(0)
    // Opening and closing it.
    await toggle(page, 'cards').click()
    await expect(toggle(page, 'cards')).toHaveAttribute('aria-expanded', 'true')
    expect((await archivedTitles(page, 'cards')).sort()).toEqual(['Bike plan', 'Phone plan'])
    await toggle(page, 'cards').click()
    await expect(toggle(page, 'cards')).toHaveAttribute('aria-expanded', 'false')
    await expect(archivedList(page, 'cards')).toHaveCount(0)
    // Only a finished installment is ever archived, so no other section has a disclosure.
    // No archived entries: no disclosure.
    await expect(section(page, 'bills')).toBeVisible()
    await expect(page.getByTestId('bills-archived')).toHaveCount(0)
    await expect(toggle(page, 'bills')).toHaveCount(0)
    // A search that matches no archived entry hides the disclosure; the count follows the search.
    await page.getByTestId('recurring-search').fill('Laptop')
    await expect(toggle(page, 'cards')).toHaveCount(0)
    await page.getByTestId('recurring-search').fill('Bike')
    await expect(toggle(page, 'cards')).toHaveText(/Archived \(1\)/)
    await expect(toggle(page, 'cards')).toHaveAttribute('aria-expanded', 'false')
    // A section whose only matching entries are archived still shows, with its heading and disclosure, not the generic empty text.
    expect(await mainTitles(page, 'cards')).toEqual([])
    await expect(headerCount(page, 'cards')).toHaveText('0')
    await expect(page.getByTestId('cards-all-archived')).toHaveText('Every entry here is archived.')
    await expect(page.getByTestId('recurring-no-match')).toHaveCount(0)
  })
})
