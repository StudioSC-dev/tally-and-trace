// STU-903: archived tags on the pickers, the chips and the tag filter. The API is faked in the browser: the tags by
// `support/tagsFake.ts`, and here the records that carry them, whose `tags[].archived` follows the same test-owned clock
// and whose saves are refused for an archived tag as the server refuses them. There is no backend.
import { expect, test } from '@playwright/test'
import type { Locator, Page, Route } from '@playwright/test'
import type { Account, BudgetEntry, DescriptionSuggestion, FullBudgetEntry, FullTransaction, PaginatedResponse, Tag, TagRef, Transaction } from '@tally-trace/shared'
import { chooseAction, openFromList } from './support/accountPage'
import { chooseAccount } from './support/accountSelect'
import { addButton } from './support/add'
import { budgetEntriesFor, household, householdViewRoutes, householdWishlistRoutes, mockHousehold, transactionsFor } from './support/fixtures/household'
import type { HouseholdData } from './support/fixtures/household'
import { addRoutes, apiRoute, queryRoute } from './support/mockApi'
import { fakeTags, temporaryTag } from './support/tagsFake'
import type { TagsFake } from './support/tagsFake'
import { avatarButton } from './support/avatarMenu'
import { slowReplies } from './support/saves'
import { closeTransactionFilters, editEntry, entryRow, onPhone, openDetails, openTransactionFilters } from './support/transactions'

test.use({ locale: 'en-US' })

const READY_MS = 15_000
const PAYROLL = household.accounts[0]
const CASH = 14

const TAIWAN = temporaryTag(61, 'Taiwan Trip')
const CEBU = temporaryTag(62, 'Cebu weekend')
const OLD = temporaryTag(63, 'Old trip')
const refOf = (t: Tag): TagRef => ({ id: t.id, name: t.name, color: t.color, is_system: t.is_system })

const firstFull = <T extends { view: string }>(items: T[], view: string): T => {
  const found = items.find((i) => i.view === view)
  if (!found) throw new Error(`no ${view} row in the household fixture`)
  return found
}
const BASE_TX = firstFull(household.transactions, 'full') as FullTransaction
const BASE_ENTRY = firstFull(household.entries, 'full') as FullBudgetEntry
const taiwanLunch: FullTransaction = { ...BASE_TX, id: 9101, description: 'Taiwan lunch', account_id: CASH, transaction_date: '2026-03-11T00:00:00', tags: [refOf(TAIWAN)] }
const cebuCoffee: FullTransaction = { ...BASE_TX, id: 9102, description: 'Cebu coffee', account_id: CASH, transaction_date: '2026-03-10T00:00:00', tags: [refOf(CEBU)] }
const taiwanEntry: FullBudgetEntry = { ...BASE_ENTRY, id: 9201, name: 'Taiwan fund', tags: [refOf(TAIWAN)] }

interface Write {
  method: string
  path: string
  body: Record<string, unknown>
}
interface World {
  fake: TagsFake
  transactions: Transaction[]
  accounts: Account[]
  entries: BudgetEntry[]
  /** Every POST and PUT the records endpoints received, in order. */
  writes: Write[]
  /** The tag filter and list reads of `GET /transactions/`, as the query string. */
  transactionReads: string[]
}
interface Seed {
  tags?: Tag[]
  now?: Date
  archivedAt?: Record<number, string>
  transactions?: Transaction[]
  /** Accounts, Meralco and the like: the household's own, plus these. */
  accountTags?: TagRef[]
  entries?: BudgetEntry[]
  clock?: Date
}

const json = (body: unknown, status = 200): { status: number; contentType: string; body: string } => ({
  status,
  contentType: 'application/json',
  body: JSON.stringify(body),
})
const page_ = <T>(items: T[]): PaginatedResponse<T> => ({ items, total: items.length, has_more: false })

/** Opens the app on `path` with the tags and the records that carry them faked and stateful. */
async function openWorld(page: Page, path: string, seed: Seed = {}): Promise<World> {
  const transactions: Transaction[] = [...(seed.transactions ?? [taiwanLunch, cebuCoffee]), ...household.transactions]
  const accounts: Account[] = household.accounts.map((a) => (a.id === PAYROLL.id ? { ...a, tags: seed.accountTags ?? [refOf(TAIWAN)] } : a))
  const entries: BudgetEntry[] = [...(seed.entries ?? [taiwanEntry]), ...household.entries]
  await mockHousehold(page, household)
  if (seed.clock) await page.clock.setFixedTime(seed.clock)
  const fake = await fakeTags(page, [...household.tags, ...(seed.tags ?? [TAIWAN, CEBU, OLD])], seed.now ?? seed.clock ?? new Date('2026-03-12T02:00:00Z'), seed.archivedAt)
  const world: World = { fake, transactions, accounts, entries, writes: [], transactionReads: [] }
  const flagged = <T extends { tags?: TagRef[] }>(record: T): T => {
    if (!record.tags) return record
    return { ...record, tags: record.tags.map((t) => ({ ...t, archived: fake.view(fake.tags.find((x) => x.id === t.id) ?? TAIWAN).archived })) }
  }
  const data = (): HouseholdData => ({
    ...household,
    transactions: world.transactions.map(flagged),
    accounts: world.accounts.map(flagged),
    entries: world.entries.map(flagged),
  })
  await addRoutes(page, [
    queryRoute<PaginatedResponse<Transaction>>('GET', '/transactions/', (q) => {
      world.transactionReads.push(q.toString())
      return transactionsFor(data(), q)
    }),
    queryRoute<PaginatedResponse<BudgetEntry>>('GET', '/budget-entries/', (q) => budgetEntriesFor(data(), q)),
    queryRoute<PaginatedResponse<Account>>('GET', '/accounts/', (q) => {
      const tag = q.get('tag')
      const items = data().accounts.filter((a) => tag === null || a.tags.some((t) => String(t.id) === tag))
      return page_(items)
    }),
    // One account's own page.
    queryRoute<Account>('GET', `/accounts/${PAYROLL.id}`, () => data().accounts.find((a) => a.id === PAYROLL.id)!),
    apiRoute<{ items: [] }>('GET', '/cards/credit', { items: [] }),
    ...householdViewRoutes(household),
    ...householdWishlistRoutes(),
  ])
  let nextId = 9500
  const refsOf = (ids: number[]): TagRef[] => ids.flatMap((id) => fake.tags.filter((t) => t.id === id).map(refOf))
  await page.route(
    (url) => /^\/api\/v1\/(transactions|accounts|budget-entries)\/(\d+)?$/.test(url.pathname),
    async (route: Route) => {
      const request = route.request()
      const method = request.method()
      if (method !== 'POST' && method !== 'PUT') return route.fallback()
      const url = new URL(request.url())
      const match = /^\/api\/v1\/(transactions|accounts|budget-entries)\/(\d+)?$/.exec(url.pathname)
      const kind = match?.[1] ?? ''
      const id = match?.[2] ? Number(match[2]) : null
      const body = request.postDataJSON() as Record<string, unknown>
      world.writes.push({ method, path: url.pathname.replace('/api/v1', ''), body })
      const store: { id: number; tags?: TagRef[] }[] = kind === 'accounts' ? world.accounts : kind === 'transactions' ? world.transactions : world.entries
      const existing = id === null ? undefined : store.find((r) => r.id === id)
      const linked = new Set((existing?.tags ?? []).map((t) => t.id))
      const submitted = Array.isArray(body.tag_ids) ? (body.tag_ids as number[]) : null
      const refused = (submitted ?? []).map((tid) => fake.tags.find((t) => t.id === tid)).find((t) => t && fake.view(t).archived && !linked.has(t.id))
      if (refused) return route.fulfill(json({ detail: `Tag "${refused.name}" is archived` }, 400))
      const tags = submitted === null ? (existing?.tags ?? []) : refsOf(submitted)
      const base = kind === 'accounts' ? PAYROLL : kind === 'transactions' ? BASE_TX : BASE_ENTRY
      const nameKey = kind === 'transactions' ? 'description' : 'name'
      const saved = { ...(existing ?? base), ...(id === null ? { id: nextId++ } : {}), ...(typeof body[nameKey] === 'string' ? { [nameKey]: body[nameKey] } : {}), tags }
      if (existing) Object.assign(existing, saved)
      else store.unshift(saved)
      return route.fulfill(json(saved, id === null ? 201 : 200))
    },
  )
  await page.goto(path)
  return world
}

// ─── Locators ───────────────────────────────────────────────────────────────────────────────────

const navLink = (page: Page, name: 'Accounts' | 'Activity' | 'Plans'): Locator =>
  page.getByRole('link', { name, exact: true }).filter({ visible: true }).first()
const goTransactions = async (page: Page): Promise<void> => {
  await navLink(page, 'Activity').click()
  await expect(page.getByRole('heading', { level: 1, name: 'Activity' })).toBeVisible({ timeout: READY_MS })
}
const goSettings = async (page: Page): Promise<void> => {
  await avatarButton(page).click()
  await page.getByRole('menuitem', { name: 'Settings', exact: true }).click()
  await expect(page.getByRole('heading', { level: 1, name: 'Settings' })).toBeVisible({ timeout: READY_MS })
}
const txRow = (page: Page, description: string): Locator =>
  page.locator('[data-transaction-id]').filter({ has: page.getByText(description, { exact: true }) })
const picker = (scope: Locator | Page): Locator => scope.getByTestId('tag-picker')
const option = (scope: Locator | Page, name: string, archived = false): Locator =>
  picker(scope).getByRole('button', { name: archived ? `${name} archived` : name, exact: true })
const filter = (page: Page): Locator => page.getByTestId('tag-filter')
/** What the tag filter offers, read in the Filters window, which is closed again. */
const filterOptions = async (page: Page): Promise<{ active: string[]; archived: string[] }> => {
  await openTransactionFilters(page)
  const offered = await offeredTags(page)
  await closeTransactionFilters(page)
  return offered
}
const offeredTags = (page: Page): Promise<{ active: string[]; archived: string[] }> =>
  filter(page).evaluate((el) => {
    const select = el as HTMLSelectElement
    const names = (nodes: Iterable<Element>): string[] => [...nodes].map((o) => (o.textContent ?? '').trim())
    return {
      active: names(select.querySelectorAll(':scope > option')),
      archived: names(select.querySelectorAll(':scope > optgroup[label="Archived"] > option')),
    }
  })
const addTransactionForm = (page: Page): Locator => page.locator('form').filter({ has: page.getByRole('button', { name: 'Add transaction', exact: true }) })
const openAddTransaction = async (page: Page): Promise<Locator> => {
  await addButton(page).click()
  const form = addTransactionForm(page)
  await expect(form).toBeVisible()
  return form
}
const closeForm = (form: Locator): Promise<void> => form.getByRole('button', { name: 'Cancel', exact: true }).click()
/** Transactions with its rows listed and its Filters panel open, so the tag filter is mounted and subscribed. */
const transactionsReady = async (page: Page): Promise<void> => {
  await expect(page.getByRole('heading', { level: 1, name: 'Activity' })).toBeVisible({ timeout: READY_MS })
  await expect(page.locator('[data-transaction-id]').first()).toBeVisible()
}
const archiveHere = (world: World, tag: Tag): void => world.fake.set(tag.id, { archive_state: 'archived' })
const chipOf = (scope: Locator | Page, name: string): Locator => scope.getByTestId('tag-chip').filter({ hasText: name })
const reads = (world: World): number => world.fake.requests.filter((r) => r === 'GET /tags/').length

test.describe('Archived tags on records', () => {
  test('refreshes cached tag controls after archive and unarchive', async ({ page }) => {
    const world = await openWorld(page, '/transactions')
    await transactionsReady(page)
    // Prime the caches: the filter, the row chip and a create picker, all showing an active tag.
    await expect(chipOf(txRow(page, 'Taiwan lunch'), 'Taiwan Trip')).not.toHaveAttribute('data-archived', 'true')
    await expect.poll(async () => (await filterOptions(page)).active, 'the filter has its tags').toContain('Taiwan Trip')
    let form = await openAddTransaction(page)
    await expect(option(form, 'Taiwan Trip')).toBeVisible()
    await closeForm(form)

    await goSettings(page)
    await page.getByTestId('tag-row').filter({ has: page.getByText('Taiwan Trip', { exact: true }) }).getByTestId('tag-archive').click()
    await expect(page.getByTestId('tags-archived-toggle')).toHaveText(/Archived \(1\)/)
    await goTransactions(page)
    await transactionsReady(page)
    await expect.poll(async () => (await filterOptions(page)).archived, 'the filter group follows the archive').toEqual(['Taiwan Trip'])
    expect((await filterOptions(page)).active).not.toContain('Taiwan Trip')
    await expect(txRow(page, 'Taiwan lunch').getByRole('group', { name: 'Taiwan Trip (archived)' }), 'the chip follows the archive').toBeVisible()
    form = await openAddTransaction(page)
    await expect(option(form, 'Taiwan Trip'), 'the create picker omits it').toHaveCount(0)
    await expect(option(form, 'Taiwan Trip', true)).toHaveCount(0)
    await closeForm(form)

    await goSettings(page)
    await page.getByTestId('tags-archived-toggle').click()
    await page.getByTestId('tags-archived-list').getByTestId('tag-unarchive').click()
    await expect(page.getByTestId('tags-archived-toggle')).toHaveCount(0)
    await goTransactions(page)
    await transactionsReady(page)
    await expect.poll(async () => (await filterOptions(page)).active, 'the filter group follows the unarchive').toContain('Taiwan Trip')
    expect((await filterOptions(page)).archived).toEqual([])
    await expect(chipOf(txRow(page, 'Taiwan lunch'), 'Taiwan Trip'), 'the chip is active again').not.toHaveAttribute('data-archived', 'true')
    form = await openAddTransaction(page)
    await expect(option(form, 'Taiwan Trip')).toBeVisible()
    expect(world.writes).toEqual([])
  })

  test('shows an automatically archived tag under Archived', async ({ page }) => {
    // 23:59:50 in Manila on the tag's last day: the test moves the clock, so nothing can race it.
    const before = new Date('2026-03-12T15:59:50Z')
    const after = new Date('2026-03-12T16:00:10Z')
    const dated = temporaryTag(64, 'Taiwan Trip', { ends_on: '2026-03-12' })
    const lunch: FullTransaction = { ...taiwanLunch, tags: [refOf(dated)] }
    const world = await openWorld(page, '/settings', { tags: [dated], clock: before, transactions: [lunch], accountTags: [] , entries: [] })
    await expect(page.getByRole('heading', { level: 1, name: 'Settings' })).toBeVisible({ timeout: READY_MS })
    const taiwanRow = page.getByTestId('tag-row').filter({ has: page.getByText('Taiwan Trip', { exact: true }) })
    await expect(taiwanRow, 'before midnight the row is in the main list').toBeVisible()
    await expect(page.getByTestId('tags-archived-toggle')).toHaveCount(0)
    // Prime a create picker, Transactions and its filter; finish on Transactions, which stays mounted.
    await goTransactions(page)
    await transactionsReady(page)
    expect((await filterOptions(page)).active).toContain('Taiwan Trip')
    const form = await openAddTransaction(page)
    await expect(option(form, 'Taiwan Trip')).toBeVisible()
    await closeForm(form)
    await expect(chipOf(txRow(page, 'Taiwan lunch'), 'Taiwan Trip')).not.toHaveAttribute('data-archived', 'true')

    // The Filters window stays open over the change of day, since the page reads tags for it.
    await openTransactionFilters(page)
    await page.waitForLoadState('networkidle')
    const url = page.url()
    const readsBefore = reads(world)
    // The refresh must come from the day change: the request wait is set before the clock moves.
    const refresh = page.waitForRequest((r) => r.method() === 'GET' && new URL(r.url()).pathname === '/api/v1/tags/')
    world.fake.now = after
    await page.clock.setFixedTime(after)
    await page.evaluate(() => window.dispatchEvent(new Event('focus')))
    await refresh
    await expect.poll(() => reads(world) - readsBefore, 'one tags read after the day changed, none before').toBe(1)
    expect(page.url(), 'nothing navigated').toBe(url)

    await expect.poll(async () => (await offeredTags(page)).archived, 'the filter offers the tag under Archived').toEqual(['Taiwan Trip'])
    await closeTransactionFilters(page)
    await expect(txRow(page, 'Taiwan lunch').getByRole('group', { name: 'Taiwan Trip (archived)' }), 'the linked transaction shows an archived chip').toBeVisible()
    await goSettings(page)
    await page.getByTestId('tags-archived-toggle').click()
    await expect(page.getByTestId('tags-archived-list').getByTestId('tag-row').filter({ has: page.getByText('Taiwan Trip', { exact: true }) })).toBeVisible()
    await expect(page.getByTestId('tags-archived-list').getByTestId('tag-archived-on')).toHaveText('archived Mar 13, 2026')
    await goTransactions(page)
    await transactionsReady(page)
    const createForm = await openAddTransaction(page)
    await expect(option(createForm, 'Taiwan Trip'), 'the create picker omits it').toHaveCount(0)
    expect(world.writes).toEqual([])
  })

  test('reloads the accounts and recurring lists when the Manila day changes', async ({ page }) => {
    const before = new Date('2026-03-12T15:59:50Z')
    const after = new Date('2026-03-12T16:00:10Z')
    const dated = temporaryTag(64, 'Taiwan Trip', { ends_on: '2026-03-12' })
    const fund: FullBudgetEntry = { ...taiwanEntry, tags: [refOf(dated)] }
    const world = await openWorld(page, '/accounts', { tags: [dated], clock: before, transactions: [], accountTags: [refOf(dated)], entries: [fund] })
    await expect(page.getByRole('heading', { level: 1, name: 'Accounts' })).toBeVisible({ timeout: READY_MS })
    const accountChip = page.getByTestId('account-card').filter({ has: page.getByTestId('account-name').filter({ hasText: PAYROLL.name }) }).getByTestId('tag-chip')
    await expect(accountChip).toHaveText('Taiwan Trip')
    await expect(accountChip).not.toHaveAttribute('data-archived', 'true')
    world.fake.now = after
    await page.clock.setFixedTime(after)
    await page.evaluate(() => window.dispatchEvent(new Event('focus')))
    // On a phone a row leaves its tags to the account's page (STU-995), but it has them.
    await expect(page.getByTestId('account-card').getByRole('group', { name: 'Taiwan Trip (archived)', includeHidden: true }), 'the open accounts list reloaded').toHaveCount(1)

    // Back to before midnight, on a fresh load of the Recurring tab, then across midnight again.
    world.fake.now = before
    await page.clock.setFixedTime(before)
    await page.goto('/allocations?tab=recurring')
    const row = entryRow(page, 'Taiwan fund')
    // On a phone a row leaves its tags to the details it opens (STU-993).
    const tagSays = async (): Promise<string> => {
      if (!onPhone(page)) return (await row.getByTestId('due-tag').getByTestId('tag-chip').getAttribute('aria-label')) ?? row.getByTestId('due-tag').innerText()
      const details = await openDetails(row)
      const said = await details.locator('[data-fact="Tags"] dd').innerText()
      await details.getByRole('button', { name: 'Close', exact: true }).click()
      return said
    }
    await expect(row).toBeVisible()
    expect(await tagSays()).toBe('Taiwan Trip')
    world.fake.now = after
    await page.clock.setFixedTime(after)
    await page.evaluate(() => window.dispatchEvent(new Event('focus')))
    await expect.poll(tagSays, 'the open recurring list reloaded').toBe('Taiwan Trip (archived)')
  })

  test('draws archived tags on transactions as archived chips', async ({ page }) => {
    const world = await openWorld(page, '/transactions')
    archiveHere(world, TAIWAN)
    await page.reload()
    await transactionsReady(page)
    const archived = txRow(page, 'Taiwan lunch').getByRole('group', { name: 'Taiwan Trip (archived)' })
    await expect(archived).toBeVisible()
    await expect(archived.locator('svg[data-icon="archived"]'), 'an archive icon').toBeVisible()
    const look = await archived.evaluate((el) => {
      const s = getComputedStyle(el)
      return { border: s.borderTopStyle, color: s.color }
    })
    expect(look.border, 'a dashed border').toBe('dashed')
    const active = chipOf(txRow(page, 'Cebu coffee'), 'Cebu weekend')
    await expect(active, 'an active tag keeps its plain chip').toBeVisible()
    await expect(active.locator('svg[data-icon="archived"]')).toHaveCount(0)
    expect(await active.getAttribute('role')).toBeNull()
    const activeColor = await active.evaluate((el) => getComputedStyle(el).color)
    expect(look.color, 'muted, not the active chip text colour').not.toBe(activeColor)
    // A Household tag shared with the caller is never archived.
    const householdChip = page.getByTestId('tag-chip').filter({ hasText: 'Household' }).first()
    await expect(householdChip).not.toHaveAttribute('data-archived', 'true')
  })

  test('filters transactions by an archived tag', async ({ page }) => {
    const world = await openWorld(page, '/transactions')
    archiveHere(world, TAIWAN)
    await page.reload()
    await transactionsReady(page)
    // The tags arrive after the rows.
    await expect.poll(async () => (await filterOptions(page)).archived, 'the filter has its tags').toEqual(['Taiwan Trip'])
    const options = await filterOptions(page)
    expect(options.active, 'active options come first').toEqual(['All tags', 'Household', 'Japan trip', 'Cebu weekend', 'Old trip'])
    expect(options.archived).toEqual(['Taiwan Trip'])
    await openTransactionFilters(page)
    const order = await filter(page).evaluate((el) => [...el.children].map((c) => c.tagName))
    expect(order[order.length - 1], 'the Archived group comes last').toBe('OPTGROUP')
    await filter(page).selectOption({ label: 'Taiwan Trip' })
    await expect(txRow(page, 'Taiwan lunch')).toBeVisible()
    await expect(page.locator('[data-transaction-id]')).toHaveCount(1)
    await expect(txRow(page, 'Cebu coffee')).toHaveCount(0)
    expect(world.transactionReads.some((q) => q.includes(`tag=${TAIWAN.id}`)), 'the list was asked for the archived tag').toBe(true)
  })

  test('does not offer an archived tag and keeps one already on the record', async ({ page }) => {
    const world = await openWorld(page, '/transactions')
    archiveHere(world, TAIWAN)
    archiveHere(world, OLD)
    await page.reload()
    await transactionsReady(page)

    // Transaction: the linked archived tag starts selected and marked, can be removed and picked again.
    await txRow(page, 'Taiwan lunch').click()
    await page.locator('.modal-backdrop').filter({ hasText: 'Transaction actions' }).getByRole('button', { name: 'Edit transaction' }).click()
    const editForm = page.locator('form').filter({ has: page.getByRole('button', { name: 'Save changes', exact: true }) })
    await expect(editForm).toBeVisible()
    await expect(option(editForm, 'Taiwan Trip', true)).toHaveAttribute('aria-pressed', 'true')
    await expect(option(editForm, 'Old trip', true), 'an archived tag the record lacks is not offered').toHaveCount(0)
    await expect(option(editForm, 'Cebu weekend')).toHaveAttribute('aria-pressed', 'false')
    await option(editForm, 'Taiwan Trip', true).click()
    await expect(option(editForm, 'Taiwan Trip', true), 'still offered while the form is open').toHaveAttribute('aria-pressed', 'false')
    await option(editForm, 'Taiwan Trip', true).click()
    await expect(option(editForm, 'Taiwan Trip', true)).toHaveAttribute('aria-pressed', 'true')
    await option(editForm, 'Taiwan Trip', true).click()
    await editForm.getByRole('button', { name: 'Save changes', exact: true }).click()
    await expect.poll(() => world.writes.length).toBe(1)
    expect(world.writes[0]).toMatchObject({ method: 'PUT', path: `/transactions/${taiwanLunch.id}`, body: { tag_ids: [] } })
    await expect(txRow(page, 'Taiwan lunch').getByTestId('tag-chip')).toHaveCount(0)
    await txRow(page, 'Taiwan lunch').click()
    await page.locator('.modal-backdrop').filter({ hasText: 'Transaction actions' }).getByRole('button', { name: 'Edit transaction' }).click()
    await expect(editForm).toBeVisible()
    await expect(option(editForm, 'Taiwan Trip', true), 'absent after its removal was saved').toHaveCount(0)
    await expect(option(editForm, 'Taiwan Trip'), 'and not offered as active either').toHaveCount(0)
    await expect(picker(editForm).locator('[aria-pressed="true"]'), 'the record has no tags left').toHaveCount(0)
    await expect(option(editForm, 'Cebu weekend'), 'the active tags are still offered').toHaveAttribute('aria-pressed', 'false')
    await closeForm(editForm)

    // Account: the same on its edit form.
    await navLink(page, 'Accounts').click()
    await expect(page.getByRole('heading', { level: 1, name: 'Accounts' })).toBeVisible({ timeout: READY_MS })
    await openFromList(page, PAYROLL.name)
    await chooseAction(page, 'Edit account')
    const accountForm = page.locator('form').filter({ has: page.getByRole('button', { name: 'Update account', exact: true }) })
    await expect(accountForm).toBeVisible()
    await expect(option(accountForm, 'Taiwan Trip', true)).toHaveAttribute('aria-pressed', 'true')
    await expect(option(accountForm, 'Old trip', true)).toHaveCount(0)
    await option(accountForm, 'Taiwan Trip', true).click()
    await option(accountForm, 'Taiwan Trip', true).click()
    await expect(option(accountForm, 'Taiwan Trip', true)).toHaveAttribute('aria-pressed', 'true')
    await option(accountForm, 'Taiwan Trip', true).click()
    await accountForm.getByRole('button', { name: 'Update account', exact: true }).click()
    await expect.poll(() => world.writes.length).toBe(2)
    expect(world.writes[1]).toMatchObject({ method: 'PUT', path: `/accounts/${PAYROLL.id}`, body: { tag_ids: [] } })
    await expect(accountForm).toBeHidden()
    await chooseAction(page, 'Edit account')
    await expect(accountForm).toBeVisible()
    await expect(option(accountForm, 'Taiwan Trip', true), 'absent after its removal was saved').toHaveCount(0)
    await expect(option(accountForm, 'Taiwan Trip'), 'and not offered as active either').toHaveCount(0)
    await expect(picker(accountForm).locator('[aria-pressed="true"]'), 'the account has no tags left').toHaveCount(0)
    await expect(option(accountForm, 'Cebu weekend'), 'the active tags are still offered').toHaveAttribute('aria-pressed', 'false')
    await closeForm(accountForm)

    // Recurring entry: the same on its edit form.
    await navLink(page, 'Plans').click()
    await expect(page.getByRole('heading', { level: 1, name: 'Plans' })).toBeVisible({ timeout: READY_MS })
    await page.goto('/allocations?tab=recurring')
    await editEntry(page, 'Taiwan fund')
    const entryForm = page.locator('form').filter({ has: page.getByRole('button', { name: 'Update recurring entry' }) })
    await expect(entryForm).toBeVisible()
    await expect(option(entryForm, 'Taiwan Trip', true)).toHaveAttribute('aria-pressed', 'true')
    await expect(option(entryForm, 'Old trip', true)).toHaveCount(0)
    await option(entryForm, 'Taiwan Trip', true).click()
    await option(entryForm, 'Taiwan Trip', true).click()
    await expect(option(entryForm, 'Taiwan Trip', true)).toHaveAttribute('aria-pressed', 'true')
    await option(entryForm, 'Taiwan Trip', true).click()
    await entryForm.getByRole('button', { name: 'Update recurring entry' }).click()
    await expect.poll(() => world.writes.length).toBe(3)
    expect(world.writes[2]).toMatchObject({ method: 'PUT', path: `/budget-entries/${taiwanEntry.id}`, body: { tag_ids: [] } })
    await expect(entryForm).toBeHidden()
    await editEntry(page, 'Taiwan fund')
    await expect(entryForm).toBeVisible()
    await expect(option(entryForm, 'Taiwan Trip', true), 'absent after its removal was saved').toHaveCount(0)
    await expect(option(entryForm, 'Taiwan Trip'), 'and not offered as active either').toHaveCount(0)
    await expect(picker(entryForm).locator('[aria-pressed="true"]'), 'the entry has no tags left').toHaveCount(0)
    await expect(option(entryForm, 'Cebu weekend'), 'the active tags are still offered').toHaveAttribute('aria-pressed', 'false')
  })

  test('skips archived tags in transaction description autofill', async ({ page }) => {
    const world = await openWorld(page, '/transactions')
    archiveHere(world, TAIWAN)
    const suggestion: DescriptionSuggestion = {
      description: 'Airport transfer',
      transaction_type: 'debit',
      account_id: CASH,
      category_id: null,
      tag_ids: [CEBU.id, TAIWAN.id],
      transfer_from_account_id: null,
      transfer_to_account_id: null,
    }
    await addRoutes(page, [
      queryRoute<{ items: DescriptionSuggestion[] }>('GET', '/transactions/description-suggestions', () => ({ items: [suggestion] })),
    ])
    await page.reload()
    await transactionsReady(page)
    const form = await openAddTransaction(page)
    await form.getByPlaceholder('Add notes about this transaction').fill('Airport transfer')
    await form.getByPlaceholder('Add notes about this transaction').blur()
    await expect(option(form, 'Cebu weekend'), 'the suggestion fills its active tag').toHaveAttribute('aria-pressed', 'true')
    await expect(option(form, 'Taiwan Trip', true), 'and its archived tag is not selected or offered').toHaveCount(0)
    await expect(option(form, 'Taiwan Trip')).toHaveCount(0)
    await form.locator('input[type="number"][placeholder="0.00"]').first().fill('120')
    await form.getByRole('button', { name: 'Add transaction', exact: true }).click()
    await expect(form).toBeHidden()
    await expect.poll(() => world.writes.length).toBe(1)
    expect(world.writes[0]).toMatchObject({ method: 'POST', path: '/transactions/', body: { description: 'Airport transfer', tag_ids: [CEBU.id] } })
  })

  test('does not select a tag archived while a blur suggestion was in flight', async ({ page }) => {
    const before = new Date('2026-03-12T15:59:50Z')
    const after = new Date('2026-03-12T16:00:10Z')
    const dated = temporaryTag(64, 'Cebu weekend', { ends_on: '2026-03-12' })
    const world = await openWorld(page, '/transactions', { tags: [dated], clock: before, transactions: [], accountTags: [], entries: [] })
    await transactionsReady(page)
    const form = await openAddTransaction(page)
    await expect(option(form, 'Cebu weekend')).toBeVisible()
    let release: () => void = () => undefined
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    let asked = 0
    const suggestion: DescriptionSuggestion = {
      description: 'Airport transfer',
      transaction_type: 'debit',
      account_id: CASH,
      category_id: null,
      tag_ids: [dated.id],
      transfer_from_account_id: null,
      transfer_to_account_id: null,
    }
    await page.route(
      (url) => url.pathname === '/api/v1/transactions/description-suggestions',
      async (route) => {
        asked++
        await gate
        await route.fulfill(json({ items: [suggestion] }))
      },
    )
    const input = form.getByPlaceholder('Add notes about this transaction')
    await input.fill('Airport transfer')
    await input.blur()
    await expect.poll(() => asked, 'the suggestion is in flight').toBeGreaterThan(0)
    // Midnight passes while it is out: the tag is archived and the form's tags are read again.
    // The refreshed tags are held back, so the suggestion is answered while the cached ones are still the old day's.
    let releaseTags: () => void = () => undefined
    world.fake.hold = new Promise<void>((resolve) => {
      releaseTags = resolve
    })
    world.fake.now = after
    await page.clock.setFixedTime(after)
    await page.evaluate(() => window.dispatchEvent(new Event('focus')))
    const answered = page.waitForResponse((r) => new URL(r.url()).pathname === '/api/v1/transactions/description-suggestions')
    release()
    await answered
    await page.waitForTimeout(300)
    world.fake.hold = undefined
    releaseTags()
    await expect(option(form, 'Cebu weekend'), 'the picker no longer offers the archived tag').toHaveCount(0)
    await expect(option(form, 'Cebu weekend', true), 'the late answer did not select it').toHaveCount(0)
    await expect(picker(form).locator('[aria-pressed="true"]')).toHaveCount(0)
  })

  test('recovers an open form refused for an archived tag', async ({ page }) => {
    const world = await openWorld(page, '/accounts')
    await expect(page.getByRole('heading', { level: 1, name: 'Accounts' })).toBeVisible({ timeout: READY_MS })
    // Account form: select an active tag, archive it before the save, and recover from the refusal.
    await page.getByRole('button', { name: 'Add account', exact: true }).click()
    const accountForm = page.locator('form').filter({ has: page.getByRole('button', { name: 'Create account', exact: true }) })
    await expect(accountForm).toBeVisible()
    await accountForm.getByPlaceholder('Enter account name').fill('Trip wallet')
    await option(accountForm, 'Cebu weekend').click()
    await expect(option(accountForm, 'Cebu weekend')).toHaveAttribute('aria-pressed', 'true')
    archiveHere(world, CEBU)
    const readsBefore = reads(world)
    await accountForm.getByRole('button', { name: 'Create account', exact: true }).click()
    await expect(page.getByText('Tag "Cebu weekend" is archived')).toBeVisible()
    await expect(accountForm, 'the draft stays open').toBeVisible()
    await expect(accountForm.getByPlaceholder('Enter account name')).toHaveValue('Trip wallet')
    await expect.poll(() => reads(world), 'the refusal refreshes the tags').toBeGreaterThan(readsBefore)
    await expect(option(accountForm, 'Cebu weekend', true), 'the selection shows as archived').toHaveAttribute('aria-pressed', 'true')
    await option(accountForm, 'Cebu weekend', true).click()
    await expect(option(accountForm, 'Cebu weekend', true), 'once removed, the picker omits it').toHaveCount(0)
    await accountForm.getByRole('button', { name: 'Create account', exact: true }).click()
    await expect(accountForm).toBeHidden()
    expect(world.writes.map((w) => `${w.method} ${w.path}`)).toEqual(['POST /accounts/', 'POST /accounts/'])
    expect(world.writes[1].body).toMatchObject({ name: 'Trip wallet', tag_ids: [] })
    // Once the form reopens, the archived tag is no longer offered.
    await page.getByRole('button', { name: 'Add account', exact: true }).click()
    await expect(accountForm).toBeVisible()
    await expect(option(accountForm, 'Cebu weekend', true)).toHaveCount(0)
    await expect(option(accountForm, 'Cebu weekend')).toHaveCount(0)
    await closeForm(accountForm)

    // Recurring entry form: the same.
    await navLink(page, 'Plans').click()
    await expect(page.getByRole('heading', { level: 1, name: 'Plans' })).toBeVisible({ timeout: READY_MS })
    await page.goto('/allocations?tab=recurring')
    await page.getByRole('button', { name: 'Add recurring entry', exact: true }).click()
    const entryForm = page.locator('form').filter({ has: page.getByRole('button', { name: 'Save recurring entry' }) })
    await expect(entryForm).toBeVisible()
    await entryForm.locator('input[type="text"]').first().fill('Water delivery')
    await chooseAccount(entryForm, 'account_id', 'BPI Payroll')
    await entryForm.locator('input[type="number"]').first().fill('350')
    await option(entryForm, 'Old trip').click()
    await expect(option(entryForm, 'Old trip')).toHaveAttribute('aria-pressed', 'true')
    world.fake.set(OLD.id, { archive_state: 'archived' })
    await entryForm.getByRole('button', { name: 'Save recurring entry' }).click()
    await expect(page.getByText('Tag "Old trip" is archived')).toBeVisible()
    await expect(entryForm.locator('input[type="text"]').first()).toHaveValue('Water delivery')
    await expect(option(entryForm, 'Old trip', true)).toHaveAttribute('aria-pressed', 'true')
    await option(entryForm, 'Old trip', true).click()
    await entryForm.getByRole('button', { name: 'Save recurring entry' }).click()
    await expect(entryForm).toBeHidden()
    expect(world.writes.slice(2).map((w) => `${w.method} ${w.path}`)).toEqual(['POST /budget-entries/', 'POST /budget-entries/'])
    expect(world.writes[3].body).toMatchObject({ name: 'Water delivery', amount: 350, tag_ids: [] })
  })

  test('recovers a queued transaction save refused for an archived tag', async ({ page }) => {
    const world = await openWorld(page, '/transactions')
    await slowReplies(page)
    await transactionsReady(page)
    const form = await openAddTransaction(page)
    await form.getByPlaceholder('Add notes about this transaction').fill('Night market')
    await chooseAccount(form, 'account_id', 'Cash on hand')
    await form.locator('input[type="number"][placeholder="0.00"]').first().fill('450')
    await option(form, 'Cebu weekend').click()
    await expect(option(form, 'Cebu weekend')).toHaveAttribute('aria-pressed', 'true')
    // The tag is archived while the save waits in the queue, so the create reaches the API after that.
    archiveHere(world, CEBU)
    await form.getByRole('button', { name: 'Add transaction', exact: true }).click()
    await expect(form).toBeHidden()
    const toast = page.getByTestId('save-toast').filter({ hasText: 'archived' })
    await expect(toast).toBeVisible()
    await expect(toast).toContainText('Tag "Cebu weekend" is archived')
    expect(world.writes.map((w) => `${w.method} ${w.path}`)).toEqual(['POST /transactions/'])
    await toast.getByTestId('save-toast-edit').click()
    await expect(form, 'Edit reopens the draft').toBeVisible()
    await expect(form.getByPlaceholder('Add notes about this transaction')).toHaveValue('Night market')
    await expect(form.locator('input[type="number"][placeholder="0.00"]').first()).toHaveValue('450')
    await expect(page.getByText('Tag "Cebu weekend" is archived').first(), 'the refusal is shown').toBeVisible()
    await expect(option(form, 'Cebu weekend', true), 'the selection shows as archived').toHaveAttribute('aria-pressed', 'true')
    await option(form, 'Cebu weekend', true).click()
    await form.getByRole('button', { name: 'Add transaction', exact: true }).click()
    await expect(form).toBeHidden()
    await expect.poll(() => world.writes.length).toBe(2)
    expect(world.writes[1]).toMatchObject({ method: 'POST', path: '/transactions/', body: { description: 'Night market', amount: 450, account_id: CASH, tag_ids: [] } })
    await expect(txRow(page, 'Night market')).toBeVisible()
  })
})
