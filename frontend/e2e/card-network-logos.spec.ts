// STU-813: a credit card with a network shows that network's logo beside its name on the Accounts page (cards, group
// members and the account page header), the dashboard's quick balances, the Due card's statement
// rows and the Transactions list. The account form picks the network. The API is faked in the browser: the household
// fixture plus the cards each scenario needs, with the account list and account detail answered from one store.
import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { expect, test } from '@playwright/test'
import type { Locator, Page, Route } from '@playwright/test'
import type {
  Account,
  AccountRef,
  CardNetwork,
  CardStatementDue,
  CardStatements,
  FullTransaction,
  LimitedTransaction,
  PaginatedResponse,
  QuickBalanceTile,
  Transaction,
} from '@tally-trace/shared'
import { chooseAccount } from './support/accountSelect'
import { a11y } from './support/a11y'
import { backToList, chooseAction, openFromList } from './support/accountPage'
import { addButton } from './support/add'
import { CARD_LOGO_ROOT, CARD_LOGO_SOURCE } from './support/cardLogos'
import { accountDetailRoutes, acct, cardStatements, household, mockHousehold } from './support/fixtures/household'
import type { HouseholdData } from './support/fixtures/household'
import { addRoutes, apiRoute, errorRoute } from './support/mockApi'
import type { ApiMock } from './support/mockApi'
import { slowReplies } from './support/saves'
import { shot } from './support/shot'
import { detailsWindow, expandDue, expectDueLogo, filterDue, gotoDue, openDetails, pressAtOnce } from './support/transactions'
import { discard } from './support/unsaved'

// This spec lives in <repo>/frontend/e2e.
const FRONTEND = fileURLToPath(new URL('..', import.meta.url))
const MODULE = 'src/components/cardNetwork'
const read = (rel: string): string => fs.readFileSync(path.join(FRONTEND, rel), 'utf8')
/** The git blob id of a file's exact bytes, as upstream's tree records it. */
const blobOf = (rel: string): string => spawnSync('git', ['hash-object', '--no-filters', rel], { cwd: FRONTEND, encoding: 'utf8' }).stdout.trim()

/** How long the first render may take: the preview server is cold on a spec's first visit. */
const READY_MS = 15_000

/** The upstream revision the logos and the licence were taken from, and the blob ids of those files at it. */
const PINNED_COMMIT = '6dd023ae32415ed7b01bf809f15a25613a52098c'
const UPSTREAM_URL = 'https://github.com/aaronfagan/svg-credit-card-payment-icons'
const UPSTREAM_BLOBS: Record<CardNetwork | 'LICENSE', string> = {
  LICENSE: '261eeb9e9f8b2b4b0d119366dda99c6fd7d35c64',
  amex: '22dafe4e86fd1188f3652ed7cfc6f8f4c87d1ca6',
  discover: 'e6ee965659012925b8119e2e97c918983b008649',
  jcb: '5e99468ce862b6f119fe678e56351b16d6daa21f',
  mastercard: '73b6a4d6bae55baed86fd81a1cd6bb96356c88c1',
  unionpay: 'a90c176fb9122085759ad30081d453dc93560042',
  visa: 'c2e790a0d949ebd0f856900ddfaef1bd3cd99422',
}
const NETWORK_NAMES: Record<CardNetwork, string> = {
  visa: 'Visa',
  mastercard: 'Mastercard',
  amex: 'American Express',
  jcb: 'JCB',
  unionpay: 'UnionPay',
  discover: 'Discover',
}
const NETWORKS = Object.keys(NETWORK_NAMES) as CardNetwork[]

// ─── Fixtures ───────────────────────────────────────────────────────────────────────────────────

const fromHousehold = (id: number): Account => {
  const found = household.accounts.find((a) => a.id === id)
  if (!found) throw new Error(`no account ${id} in the household fixture`)
  return found
}
const payroll = fromHousehold(11)
/** A savings account carrying a network (bad data): not a card, so it shows none. */
const savings: Account = { ...fromHousehold(12), card_network: 'visa' }
const gcash = fromHousehold(13)
const cash = fromHousehold(14)
const joint = fromHousehold(16)

const card = (a: Partial<Account> & Pick<Account, 'id' | 'name'>): Account =>
  acct({ account_type: 'credit', balance: -4200, credit_limit: 100000, billing_cycle_start: 10, days_until_due_date: 21, payment_account_id: payroll.id, ...a })

/** HSBC Red Mastercard, the household's card, with its network set. */
const mastercard: Account = { ...fromHousehold(15), card_network: 'mastercard' }
const visa = card({ id: 17, name: 'BPI Visa Signature', card_network: 'visa' })
/** A card with no network. */
const plainCard = card({ id: 18, name: 'Metrobank Classic' })
/** A shared-limit group: the holder and the member that uses its limit. */
const holder = card({ id: 21, name: 'UnionBank Visa', credit_limit: 480000, card_network: 'visa' })
const member = card({ id: 22, name: 'RCBC Mastercard', credit_limit: undefined, shares_limit_with_account_id: holder.id, card_network: 'mastercard' })
/** An inactive card: the Transactions page's list (active only) leaves it out. */
const inactiveCard = card({ id: 119, name: 'Old Citi Visa', balance: 0, is_active: false, card_network: 'visa' })
/** A card the loaded lists leave out: past the Transactions page's first 100, or not listed at all. */
const farCard = card({ id: 120, name: 'EastWest Visa', card_network: 'visa' })
/** An id rows name whose account detail lookup fails. */
const MISSING_ID = 130
/** A hundred savings accounts listed ahead of `farCard`. */
const fillers = Array.from({ length: 100 }, (_, i) => acct({ id: 1001 + i, name: `Envelope ${i + 1}`, account_type: 'savings', balance: 0 }))

const base: Account[] = [payroll, savings, gcash, cash, mastercard, joint, visa, plainCard, holder, member]

const template = household.transactions.find((t): t is FullTransaction => t.view === 'full')
if (!template) throw new Error('the household fixture has no full transaction')
const TODAY = `${household.today}T00:00:00`

/** A saved expense on `account`, newer than every household row. */
const expense = (id: number, description: string, accountId: number): FullTransaction => ({
  ...template,
  id,
  description,
  account_id: accountId,
  amount: 1500,
  transaction_type: 'debit',
  transaction_date: TODAY,
  created_at: `${household.today}T09:00:00`,
  category_id: 22,
  tags: [],
})
const transfer = (id: number, description: string, from: Account, to: Account): FullTransaction => ({
  ...expense(id, description, from.id),
  transaction_type: 'transfer',
  transfer_from_account_id: from.id,
  transfer_to_account_id: to.id,
  category_id: 29,
})
/** Someone else's transfer the caller sees limited: a hidden side is a neutral name with no id. */
const limitedTransfer = (id: number, account: AccountRef, counterpart: AccountRef): LimitedTransaction => ({
  view: 'limited',
  id,
  permissions: { can_edit: false, can_delete: false, can_post: false, can_revert: false, can_tag: false },
  created_by: 'Jun R.',
  date: TODAY,
  display_description: 'Shared card settlement',
  amount: 2500,
  transfer_fee: 0,
  currency: 'PHP',
  transaction_type: 'transfer',
  is_posted: true,
  category_name: null,
  account,
  counterpart,
  tags: [],
})
const ref = (a: Account): AccountRef => ({ id: a.id, name: a.name })
const HIDDEN: AccountRef = { id: null, name: 'Other account' }

const ROWS = {
  visa: expense(9001, 'Jollibee drive-thru', visa.id),
  mastercard: expense(9002, 'Shell Pasong Tamo fuel', mastercard.id),
  plainCard: expense(9003, 'SM Supermarket', plainCard.id),
  savings: expense(9004, 'Bank service charge', savings.id),
  cardToCash: transfer(9005, 'Cash advance', visa, cash),
  cashToCard: transfer(9006, 'Card payment', payroll, mastercard),
  cardToCard: transfer(9007, 'Balance transfer', visa, mastercard),
  limitedSource: limitedTransfer(9008, ref(visa), HIDDEN),
  limitedDestination: limitedTransfer(9009, HIDDEN, ref(mastercard)),
} as const

const statementOf = (a: Account): CardStatementDue => ({ ...household.due.card_statements_due[0], account_id: a.id, name: a.name })
const tileOf = (a: Account): QuickBalanceTile => ({ account_id: a.id, name: a.name, account_type: a.account_type, currency: a.currency, balance: a.balance, slot: null })

interface World {
  /** Every account the API knows; `GET /accounts/{id}` answers each. */
  accounts: Account[]
  /** Known to the account detail API but left out of every list. */
  unlisted?: number[]
  /** `GET /accounts/{id}` answers 500. */
  failing?: number[]
  /** Listed ahead of the household's rows. */
  transactions?: Transaction[]
  statements?: CardStatementDue[]
  /** The due list's Not posted yet rows. */
  unposted?: Transaction[]
  tiles?: QuickBalanceTile[]
}

interface Api {
  mock: ApiMock
  /** How many times `GET /accounts/{id}` was asked for `id`. */
  detailGets: (id: number) => number
  /** Every id `GET /accounts/{id}` was asked for. */
  detailIds: () => number[]
  posted: () => Record<string, unknown>[]
  /** The ids the creates were given, in order. */
  createdIds: () => number[]
  put: (id: number) => Record<string, unknown>[]
}

/** The world every surface scenario uses: both networks, a card with none, a group, and `farCard` unlisted. */
const surfaces: World = {
  accounts: [...base, farCard],
  unlisted: [farCard.id],
  transactions: Object.values(ROWS),
  statements: [mastercard, visa, plainCard, farCard].map(statementOf),
  tiles: [mastercard, visa, plainCard, farCard, payroll].map(tileOf),
}

/**
 * Signs in and fakes the API for `world`: the household's answers, with its accounts, rows, Due statements and quick
 * balances swapped in, and `/accounts/` and `/accounts/{id}` answered from one store that creates and updates keep.
 * The list honours `is_active`, `tag`, `limit` and `offset`, so a page that asks for fewer misses the rest.
 */
async function fake(page: Page, world: World): Promise<Api> {
  const unlisted = new Set(world.unlisted ?? [])
  const store = new Map(world.accounts.map((a) => [a.id, a]))
  const order = world.accounts.map((a) => a.id)
  const statements = world.statements ?? household.due.card_statements_due
  const data: HouseholdData = {
    ...household,
    accounts: world.accounts.filter((a) => !unlisted.has(a.id)),
    transactions: [...(world.transactions ?? []), ...household.transactions],
    due: { ...household.due, card_statements_due: statements, unposted: { ...household.due.unposted, items: world.unposted ?? [], total: world.unposted?.length ?? 0 } },
    snapshot: { ...household.snapshot, card_statements_due: statements },
    quickBalances: world.tiles ? { pinned: true, max_tiles: 6, tiles: world.tiles } : household.quickBalances,
  }
  const mock = await mockHousehold(page, data)
  const gets = new Map<number, number>()
  const posted: Record<string, unknown>[] = []
  const createdIds: number[] = []
  const puts = new Map<number, Record<string, unknown>[]>()
  let nextId = 700
  const json = (route: Route, status: number, body: unknown): Promise<void> =>
    route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) })
  const ACCOUNTS = /^\/api\/v1\/accounts\/(\d+)?$/
  // Registered after the catch-all, so it answers first; any other path falls through to it.
  await page.route(
    (url) => ACCOUNTS.test(url.pathname),
    async (route) => {
      const request = route.request()
      const url = new URL(request.url())
      const id = url.pathname.match(ACCOUNTS)?.[1]
      const method = request.method()
      if (id === undefined && method === 'GET') {
        const q = url.searchParams
        const tag = q.get('tag')
        const listed = order
          .map((i) => store.get(i))
          .filter((a): a is Account => a !== undefined && !unlisted.has(a.id))
          .filter((a) => q.get('is_active') !== 'true' || a.is_active)
          .filter((a) => tag === null || a.tags.some((t) => String(t.id) === tag))
        const offset = Number(q.get('offset') ?? 0)
        const limit = Number(q.get('limit') ?? Infinity)
        const page: PaginatedResponse<Account> = { items: listed.slice(offset, offset + limit), total: listed.length, has_more: listed.length > offset + limit }
        return json(route, 200, page)
      }
      if (id === undefined && method === 'POST') {
        const sent = request.postDataJSON() as Record<string, unknown>
        posted.push(sent)
        const fields: Record<string, unknown> = { ...sent }
        delete fields.tag_ids
        const created = acct({ ...(fields as Partial<Account>), id: ++nextId, name: String(sent.name ?? ''), account_type: (sent.account_type as Account['account_type']) ?? 'checking', balance: Number(sent.balance ?? 0) })
        store.set(created.id, created)
        order.push(created.id)
        createdIds.push(created.id)
        return json(route, 201, created)
      }
      const key = Number(id)
      if (method === 'GET') {
        gets.set(key, (gets.get(key) ?? 0) + 1)
        if (world.failing?.includes(key)) return json(route, 500, { detail: 'Account lookup failed' })
        const found = store.get(key)
        return found ? json(route, 200, found) : json(route, 404, { detail: 'Account not found' })
      }
      if (method === 'PUT') {
        const sent = request.postDataJSON() as Record<string, unknown>
        puts.set(key, [...(puts.get(key) ?? []), sent])
        const fields: Record<string, unknown> = { ...sent }
        delete fields.tag_ids
        const existing = store.get(key)
        if (!existing) return json(route, 404, { detail: 'Account not found' })
        const updated: Account = { ...existing, ...(fields as Partial<Account>) }
        store.set(key, updated)
        return json(route, 200, updated)
      }
      return route.fallback()
    },
  )
  // A card's modal and page read its credit detail and statements: answered for any card in the store, created ones too.
  const CARD_READS = /^\/api\/v1\/(?:cards\/(\d+)\/credit|accounts\/(\d+)\/statements)$/
  await page.route(
    (url) => CARD_READS.test(url.pathname),
    async (route) => {
      const [, creditId, statementsId] = new URL(route.request().url()).pathname.match(CARD_READS) ?? []
      const account = store.get(Number(creditId ?? statementsId))
      if (route.request().method() !== 'GET' || account?.account_type !== 'credit') return route.fallback()
      if (creditId !== undefined) {
        const detail = accountDetailRoutes({ ...household, accounts: [account] }, account.id).find((r) => r.path.endsWith('/credit'))
        return json(route, 200, detail?.body)
      }
      const statements: CardStatements = { ...cardStatements, account_id: account.id, name: account.name, statements: [] }
      return json(route, 200, statements)
    },
  )
  return {
    mock,
    detailGets: (id) => gets.get(id) ?? 0,
    detailIds: () => [...gets.keys()].sort((a, b) => a - b),
    posted: () => [...posted],
    createdIds: () => [...createdIds],
    put: (id) => [...(puts.get(id) ?? [])],
  }
}

async function openAccounts(page: Page, world: World): Promise<Api> {
  const api = await fake(page, world)
  await page.goto('/accounts')
  await expect(page.getByRole('heading', { level: 1, name: 'Accounts' })).toBeVisible({ timeout: READY_MS })
  await expect(page.getByTestId('account-card').first()).toBeVisible()
  await page.waitForLoadState('networkidle')
  return api
}

async function openDetail(page: Page, world: World, account: Account): Promise<Api> {
  const api = await fake(page, world)
  await page.goto(`/accounts/${account.id}`)
  await expect(page.getByTestId('account-detail-title')).toHaveText(account.name, { timeout: READY_MS })
  await page.waitForLoadState('networkidle')
  return api
}

async function openDashboard(page: Page, world: World): Promise<Api> {
  const api = await fake(page, world)
  await page.goto('/')
  await expect(page.getByTestId('quick-balance-tile').first()).toBeVisible({ timeout: READY_MS })
  await page.waitForLoadState('networkidle')
  return api
}

async function openTransactions(page: Page, world: World): Promise<Api> {
  const api = await fake(page, world)
  await page.goto('/transactions')
  await expect(page.getByRole('heading', { level: 1, name: 'Activity' })).toBeVisible({ timeout: READY_MS })
  await expect(page.locator('[data-transaction-id]').first()).toBeVisible()
  await page.waitForLoadState('networkidle')
  return api
}

/** Plans with the due list expanded on its Due tab. */
async function openDue(page: Page, world: World): Promise<Api> {
  const api = await fake(page, world)
  await gotoDue(page)
  await page.waitForLoadState('networkidle')
  await expandDue(page)
  await filterDue(page, 'due')
  await page.mouse.move(0, 0)
  return api
}

// ─── Locators and checks ────────────────────────────────────────────────────────────────────────

/** The account card (standalone or a group member) whose name is `name`. */
const cardOf = (scope: Page | Locator, name: string): Locator =>
  scope.locator(`[data-testid="account-card"]:has([data-testid="account-name"]:text-is("${name}"))`)
const actionsModal = (page: Page): Locator => detailsWindow(page)
const tileOfId = (page: Page, id: number): Locator => page.locator(`[data-testid="quick-balance-tile"][data-account-id="${id}"]`)
const statementRow = (page: Page, id: number): Locator => page.getByTestId('due-panel-due').locator(`[data-testid="due-row"][data-source="statement:${id}"]`)

/** Pages the Due tab (three rows a page) to card `id`'s statement row and returns it. */
async function showStatement(page: Page, id: number): Promise<Locator> {
  const row = statementRow(page, id)
  const next = page.getByRole('navigation', { name: 'Due and overdue pages' }).getByRole('button', { name: 'Next' })
  for (let turn = 0; turn < 5 && (await row.count()) === 0; turn++) {
    if (!(await next.isVisible()) || (await next.isDisabled())) break
    await next.click()
    await page.mouse.move(0, 0)
  }
  await expect(row, `card ${id}'s statement row`).toBeVisible()
  return row
}
const rowOf = (page: Page, id: number): Locator => page.locator(`[data-transaction-id="${id}"]`)
const logos = (scope: Locator): Locator => scope.locator(CARD_LOGO_ROOT)

/** The one logo in `scope`: named after its network, with `data-card-network` set, shown. */
async function expectLogo(scope: Locator, network: CardNetwork): Promise<Locator> {
  const logo = scope.getByRole('img', { name: NETWORK_NAMES[network], exact: true })
  await expect(logo, `a ${network} logo`).toHaveCount(1)
  await expect(logo).toHaveAttribute('data-card-network', network)
  await expect(logo).toBeVisible()
  return logo
}

/** `logo` sits just before `name`, on the same line. */
async function expectBeside(logo: Locator, name: Locator): Promise<void> {
  const [l, n] = await Promise.all([logo.boundingBox(), name.boundingBox()])
  if (!l || !n) throw new Error('the logo or the name is not laid out')
  const gap = n.x - (l.x + l.width)
  expect(gap, `the logo ends before the name starts (gap ${gap}px)`).toBeGreaterThanOrEqual(-0.5)
  expect(gap, `the logo is next to the name (gap ${gap}px)`).toBeLessThanOrEqual(16)
  expect(l.y < n.y + n.height && n.y < l.y + l.height, 'the logo and the name share a line').toBe(true)
}

/** `logo` sits after `name`, on its line, next to it: an account's page where there is room (STU-995). */
async function expectAfter(logo: Locator, name: Locator): Promise<void> {
  const [l, n] = await Promise.all([logo.boundingBox(), name.boundingBox()])
  if (!l || !n) throw new Error('the logo or the name is not laid out')
  const gap = l.x - (n.x + n.width)
  expect(gap, `the logo starts after the name ends (gap ${gap}px)`).toBeGreaterThanOrEqual(-0.5)
  expect(gap, `the logo is next to the name (gap ${gap}px)`).toBeLessThanOrEqual(16)
  expect(l.y < n.y + n.height && n.y < l.y + l.height, 'the logo and the name share a line').toBe(true)
}

/**
 * `logo` sits after `name`, at the right edge of the name's line (`data-account-name-line`): STU-815's option A, where
 * the bank logo takes the slot left of the name.
 */
async function expectAtLineEnd(logo: Locator, name: Locator, line: Locator): Promise<void> {
  const [l, n, box] = await Promise.all([logo.boundingBox(), name.boundingBox(), line.boundingBox()])
  if (!l || !n || !box) throw new Error('the logo, the name or the line is not laid out')
  expect(l.x, 'the logo starts after the name ends').toBeGreaterThanOrEqual(n.x + n.width - 0.5)
  expect(l.y < n.y + n.height && n.y < l.y + l.height, 'the logo and the name share a line').toBe(true)
  expect(Math.abs(l.x + l.width - (box.x + box.width)), "the logo ends at the line's right edge").toBeLessThanOrEqual(1)
}

/** On Home's quick balances (STU-997): `logo` is right before the word over the balance, in its line. */
async function expectOver(logo: Locator, tile: Locator): Promise<void> {
  const balance = tile.getByTestId('quick-balance-owed')
  const [l, w, a] = await Promise.all([logo.boundingBox(), balance.getByText(/^(Owed|Paid ahead)$/).boundingBox(), balance.locator('p').last().boundingBox()])
  if (!l || !w || !a) throw new Error('the logo, the word or the balance is not laid out')
  expect([l.x + l.width <= w.x + 0.5, w.x - (l.x + l.width) <= 12, l.y < w.y + w.height && w.y < l.y + l.height], 'the network logo is right before the word').toEqual([true, true, true])
  expect(l.y + l.height, 'and over the balance').toBeLessThanOrEqual(a.y + 1)
}

/** On Accounts (STU-995): `logo` ends where the balance under it does, at the right end of `row`. */
async function expectByAmount(logo: Locator, row: Locator): Promise<void> {
  const [l, b] = await Promise.all([logo.boundingBox(), row.getByTestId('account-balance').boundingBox()])
  if (!l || !b) throw new Error('the logo or the balance is not laid out')
  expect(Math.abs(l.x + l.width - (b.x + b.width)), "the logo ends at the balance's right edge").toBeLessThanOrEqual(1)
  expect(l.y + l.height, 'the logo is over the balance').toBeLessThanOrEqual(b.y + 1)
}

/**
 * A row's account text as it reads, each logo written `[network]` where it sits: the text of a transfer's accounts
 * (`data-row-accounts`) or of the element holding the row's first logo, or the row's whole text when it has none.
 */
const accountLine = (row: Locator): Promise<string> =>
  row.evaluate((el, root) => {
    const logo = el.querySelector(root)
    const host = logo?.closest('[data-row-accounts]') ?? logo?.parentElement ?? el
    const read = (n: Node): string =>
      n instanceof Element && n.matches(root)
        ? `[${n.getAttribute('data-card-network')}]`
        : n.nodeType === Node.TEXT_NODE
          ? n.textContent ?? ''
          : Array.from(n.childNodes).map(read).join('')
    return read(host).replace(/\s+/g, ' ').trim()
  }, CARD_LOGO_ROOT)

// ─── AC1 ────────────────────────────────────────────────────────────────────────────────────────

interface Surface {
  key: string
  /** Opens the surface and returns the scope holding `account`'s logo and the element showing its name. */
  show: (page: Page, account: Account) => Promise<{ scope: Locator; name: Locator }>
  /** The card shown for each network: the standalone cards, or the group's holder and member. */
  cards?: Record<'visa' | 'mastercard', Account>
  /** Where the logo sits: at the right edge of the name's line (headers, tiles), just before the name (rows), over the balance (Accounts), or before the word over it (Home). */
  placement: 'line-end' | 'beside' | 'by-amount' | 'over'
}

const SURFACES: Surface[] = [
  {
    key: 'accounts-card',
    placement: 'by-amount',
    show: async (page, account) => {
      await openAccounts(page, surfaces)
      const scope = cardOf(page, account.name)
      return { scope, name: scope.getByTestId('account-name') }
    },
  },
  {
    key: 'shared-limit-member',
    placement: 'by-amount',
    cards: { visa: holder, mastercard: member },
    show: async (page, account) => {
      await openAccounts(page, surfaces)
      const group = page.getByTestId(`shared-limit-group-${holder.id}`)
      await expect(group).toBeVisible()
      const scope = cardOf(group, account.name)
      return { scope, name: scope.getByTestId('account-name') }
    },
  },
  {
    key: 'account-detail',
    placement: 'line-end',
    show: async (page, account) => {
      await openDetail(page, surfaces, account)
      return { scope: page.getByTestId('account-detail'), name: page.getByTestId('account-detail-title') }
    },
  },
  {
    key: 'quick-balance',
    placement: 'over',
    show: async (page, account) => {
      await openDashboard(page, surfaces)
      const scope = tileOfId(page, account.id)
      return { scope, name: scope.getByTestId('quick-balance-name') }
    },
  },
  {
    key: 'due-statement',
    placement: 'beside',
    show: async (page, account) => {
      await openDue(page, surfaces)
      const scope = await showStatement(page, account.id)
      return { scope, name: scope.locator('button[data-row-title]') }
    },
  },
]

test.describe('Card network logo shows on every surface', () => {
  for (const network of ['visa', 'mastercard'] as const) {
    for (const surface of SURFACES) {
      test(`Card network logo shows on every surface: ${network}, ${surface.key}`, async ({ page }, testInfo) => {
        const account = surface.cards?.[network] ?? (network === 'visa' ? visa : mastercard)
        const { scope, name } = await surface.show(page, account)
        const logo = await expectLogo(scope, network)
        await expect(name).toContainText(account.name)
        if (surface.key === 'account-detail' && testInfo.project.name === 'desktop') await expectAfter(logo, name)
        else if (surface.placement === 'by-amount') await expectByAmount(logo, scope)
        else if (surface.placement === 'over') await expectOver(logo, scope)
        else if (surface.placement === 'line-end') await expectAtLineEnd(logo, name, scope.locator('[data-account-name-line]'))
        else if (surface.key === 'due-statement') await expectDueLogo(scope, logo)
        else await expectBeside(logo, name)
        await shot(page, `${surface.key}-${network}`)
      })
    }
    test(`Card network logo shows on every surface: ${network}, transaction row`, async ({ page }) => {
      await openTransactions(page, surfaces)
      const account = network === 'visa' ? visa : mastercard
      const row = rowOf(page, ROWS[network].id)
      await expectLogo(row, network)
      expect(await accountLine(row)).toMatch(new RegExp(`^\\[${network}\\]${account.name}\\b`))
      await row.scrollIntoViewIfNeeded()
      await shot(page, `transaction-row-${network}`)
    })
  }

  test('Card network logo shows on every surface: Due statement row, card missing from the loaded list', async ({ page }) => {
    const api = await openDue(page, surfaces)
    const row = await showStatement(page, farCard.id)
    const logo = await expectLogo(row, 'visa')
    await expectDueLogo(row, logo)
    expect(api.detailIds(), 'only the unlisted card is looked up').toEqual([farCard.id])
    expect(api.detailGets(farCard.id), 'looked up once').toBe(1)
    await shot(page, 'due-statement-unlisted')
  })

  test('Card network logo shows on every surface: pinned quick-balance tile, card missing from the loaded list', async ({ page }) => {
    const api = await openDashboard(page, surfaces)
    const tile = tileOfId(page, farCard.id)
    const logo = await expectLogo(tile, 'visa')
    await expectOver(logo, tile)
    expect(api.detailIds(), 'only the unlisted card is looked up').toEqual([farCard.id])
    expect(api.detailGets(farCard.id), 'looked up once').toBe(1)
    await shot(page, 'quick-balance-unlisted')
  })
})

// ─── AC2 ────────────────────────────────────────────────────────────────────────────────────────

test.describe('No logo without a network', () => {
  test('No logo without a network: Accounts cards and their page', async ({ page }) => {
    await openAccounts(page, surfaces)
    for (const a of [plainCard, savings, payroll, cash]) await expect(logos(cardOf(page, a.name)), `${a.name} has no logo`).toHaveCount(0)
    for (const a of [plainCard, savings]) {
      await openFromList(page, a.name)
      await expect(logos(page.getByTestId('account-detail')), `${a.name}'s page has no logo`).toHaveCount(0)
      await backToList(page)
    }
    await shot(page, 'no-network-accounts')
  })

  for (const a of [plainCard, savings]) {
    test(`No logo without a network: account page of ${a.name}`, async ({ page }) => {
      await openDetail(page, surfaces, a)
      await expect(logos(page.getByTestId('account-detail'))).toHaveCount(0)
    })
  }

  test('No logo without a network: quick balances, Due statements and transaction rows', async ({ page }) => {
    await openDashboard(page, surfaces)
    await expect(logos(tileOfId(page, plainCard.id))).toHaveCount(0)
    await expect(logos(tileOfId(page, payroll.id))).toHaveCount(0)
    await expect(logos(tileOfId(page, visa.id)), 'the page has logos to compare').toHaveCount(1)
    await openDue(page, surfaces)
    await expect(logos(await showStatement(page, plainCard.id))).toHaveCount(0)
    await openTransactions(page, surfaces)
    for (const row of [ROWS.plainCard, ROWS.savings]) {
      await expect(logos(rowOf(page, row.id)), `${row.description} has no logo`).toHaveCount(0)
    }
    expect(await accountLine(rowOf(page, ROWS.plainCard.id))).toContain(plainCard.name)
    await shot(page, 'no-network-rows')
  })
})

// ─── AC3 ────────────────────────────────────────────────────────────────────────────────────────

/** The Transactions page lists 100 active accounts: `farCard` is the 101st and `inactiveCard` is not active. */
const historical: World = {
  accounts: [...base, ...fillers, farCard, inactiveCard],
  failing: [MISSING_ID],
  transactions: [
    expense(9101, 'Old Citi annual fee', inactiveCard.id),
    expense(9102, 'EastWest groceries', farCard.id),
    expense(9103, 'EastWest pharmacy', farCard.id),
    expense(9104, 'Lost card purchase', MISSING_ID),
    expense(9105, 'Lost card refund check', MISSING_ID),
  ],
}

test.describe('Historical card transaction keeps its logo', () => {
  test('Historical card transaction keeps its logo: inactive card', async ({ page }) => {
    const api = await openTransactions(page, historical)
    const row = rowOf(page, 9101)
    await expectLogo(row, 'visa')
    expect(await accountLine(row), 'the looked-up name shows beside the logo').toMatch(/^\[visa\]Old Citi Visa\b/)
    expect(api.detailGets(inactiveCard.id)).toBe(1)
    await row.scrollIntoViewIfNeeded()
    await shot(page, 'historical-inactive')
  })

  test('Historical card transaction keeps its logo: beyond the first 100 accounts', async ({ page }) => {
    const api = await openTransactions(page, historical)
    for (const id of [9102, 9103]) {
      await expectLogo(rowOf(page, id), 'visa')
      expect(await accountLine(rowOf(page, id))).toMatch(/^\[visa\]EastWest Visa\b/)
    }
    expect(api.detailGets(farCard.id), 'two rows share one lookup').toBe(1)
    await shot(page, 'historical-beyond-100')
  })
})

test.describe('Missing card lookup preserves the transaction row', () => {
  test('Missing card lookup preserves the transaction row: lookup failure and repeated account id', async ({ page }) => {
    const api = await openTransactions(page, historical)
    for (const id of [9104, 9105]) {
      const row = rowOf(page, id)
      await expect(logos(row)).toHaveCount(0)
      expect(await accountLine(row), 'the fallback label stays plain').toContain('Account')
    }
    expect(api.detailGets(MISSING_ID), 'two rows share one failed lookup').toBe(1)
    // The row's actions still open.
    await rowOf(page, 9104).getByText('Lost card purchase').click()
    await expect(actionsModal(page)).toHaveCount(1)
    await shot(page, 'missing-lookup-actions')
    await page.getByRole('button', { name: 'Close actions modal' }).click()
    await expect(actionsModal(page)).toHaveCount(0)
  })
})

/** Answers `GET /accounts/{id}` with `status` from now on, as once the caller may no longer read it; counts the asks. */
async function refuseDetail(page: Page, id: number, status: number): Promise<() => number> {
  let asks = 0
  await page.route(
    (url) => url.pathname === `/api/v1/accounts/${id}`,
    async (route) => {
      if (route.request().method() !== 'GET') return route.fallback()
      asks += 1
      return route.fulfill({ status, contentType: 'application/json', body: JSON.stringify({ detail: 'Account not found' }) })
    },
  )
  return () => asks
}

test.describe('A card logo does not outlive access to its card', () => {
  for (const status of [404, 403]) {
    test(`A card logo does not outlive access to its card: the lists refresh, and the card's detail answers ${status}`, async ({ page }) => {
      // `farCard` is unlisted, so its row shows its logo from a lookup.
      const groceries = 'EastWest groceries'
      const row = expense(9301, groceries, farCard.id)
      const world: World = { accounts: [...base, farCard], unlisted: [farCard.id], transactions: [row], statements: [statementOf(farCard)] }
      const api = await openTransactions(page, world)
      await expectLogo(rowOf(page, row.id), 'visa')
      expect(api.detailGets(farCard.id)).toBe(1)

      // The card is deactivated, or no longer shared: the row stays readable, but the card's detail is refused.
      const refused = await refuseDetail(page, farCard.id, status)
      // A save refreshes the lists.
      await addRoutes(page, [apiRoute('PUT', `/transactions/${row.id}`, { ...row, is_posted: false })])
      await rowOf(page, row.id).getByText(groceries).click()
      await pressAtOnce(actionsModal(page).getByRole('button', { name: 'Mark as not posted', exact: true }))
      await expect.poll(() => api.mock.count('PUT', `/transactions/${row.id}`), { message: 'the save went out' }).toBe(1)
      await expect.poll(refused, { message: 'the card is asked for again after the refresh' }).toBe(1)
      await page.getByRole('button', { name: 'Close actions modal' }).click()
      await page.waitForLoadState('networkidle')

      await expect(rowOf(page, row.id)).toContainText(groceries)
      await expect(logos(rowOf(page, row.id)), 'the row shows no logo').toHaveCount(0)
      expect(refused(), 'one lookup for the refresh').toBe(1)
      await shot(page, `access-ended-${status}`)
    })

    test(`A card logo does not outlive access to its card: the due list answers again, and the card's detail answers ${status}`, async ({ page }) => {
      const waiting: FullTransaction = { ...expense(9811, 'EastWest parking', farCard.id), is_posted: false, permissions: { ...template.permissions, can_edit: false, can_delete: false, can_post: true } }
      const api = await openDue(page, { accounts: [...base, farCard], unlisted: [farCard.id], statements: [statementOf(farCard)], unposted: [waiting] })
      await addRoutes(page, [apiRoute('PUT', `/transactions/${waiting.id}`, { ...waiting, is_posted: true })])
      await expectLogo(await showStatement(page, farCard.id), 'visa')
      expect(api.detailGets(farCard.id)).toBe(1)

      const refused = await refuseDetail(page, farCard.id, status)
      // A save refreshes the list.
      await filterDue(page, 'not-posted')
      await page.getByTestId('due-panel-not-posted').getByTestId('due-mark-posted').click()
      await expect.poll(() => api.mock.count('PUT', '/transactions/9811'), { message: 'the save went out' }).toBe(1)
      await expect.poll(refused, { message: 'the card is asked for again after the refresh' }).toBe(1)
      await page.waitForLoadState('networkidle')
      await filterDue(page, 'due')
      await expect(logos(await showStatement(page, farCard.id)), 'the statement shows no logo').toHaveCount(0)
      expect(refused(), 'one lookup for the refresh').toBe(1)
      await shot(page, `access-ended-due-${status}`)
    })

    test(`A card logo does not outlive access to its card: quick balances answer again, and the card's detail answers ${status}`, async ({ page }) => {
      const api = await openDashboard(page, surfaces)
      const tile = tileOfId(page, farCard.id)
      await expectLogo(tile, 'visa')
      expect(api.detailGets(farCard.id)).toBe(1)

      const refused = await refuseDetail(page, farCard.id, status)
      // A refetch on focus answers the tiles again: the card is asked for again, once.
      const reads = api.mock.count('GET', '/dashboard/quick-balances')
      await page.evaluate(() => window.dispatchEvent(new Event('focus')))
      await expect.poll(() => api.mock.count('GET', '/dashboard/quick-balances'), { message: 'the tiles answered again' }).toBe(reads + 1)
      await expect.poll(refused, { message: 'the card is asked for again' }).toBe(1)
      await page.waitForLoadState('networkidle')

      await expect(tile.getByTestId('quick-balance-name')).toHaveText(farCard.name)
      await expect(logos(tile), 'the tile shows no logo').toHaveCount(0)
      expect(refused(), 'one lookup for the answer').toBe(1)
      await shot(page, `access-ended-quick-balances-${status}`)
    })
  }
})

test.describe('One lookup per missing card', () => {
  test('One lookup per missing card: a row on one page and a transfer classified on the next', async ({ page }) => {
    // `farCard` is unlisted. Page one holds an expense on it (its logo), and page two a transfer into it (classified
    // by its destination): the two ask through one lookup.
    const fillers = Array.from({ length: 10 }, (_, i) => expense(9210 + i, `Payroll purchase ${i + 1}`, payroll.id))
    const intoCard: Transaction = { ...transfer(9202, 'Card payment, early March', payroll, farCard), transaction_date: `${household.today.slice(0, 8)}01T00:00:00` }
    const world: World = {
      accounts: [...base, farCard],
      unlisted: [farCard.id],
      transactions: [expense(9201, 'EastWest lunch', farCard.id), ...fillers, intoCard],
    }
    const api = await openTransactions(page, world)
    await expectLogo(rowOf(page, 9201), 'visa')
    await page.waitForLoadState('networkidle')
    expect(api.detailGets(farCard.id), 'the row asks once').toBe(1)

    // Past the detail cache's minute: only the page's own lookup still holds the card.
    await page.clock.fastForward('01:05')
    await page.getByRole('navigation', { name: 'Transactions pages' }).getByRole('button', { name: 'Next' }).click()
    const classified = rowOf(page, intoCard.id)
    await expect(classified).toBeVisible()
    await expectLogo(classified, 'visa')
    await page.waitForLoadState('networkidle')
    expect(api.detailGets(farCard.id), 'the transfer is classified from the same lookup').toBe(1)
    await classified.getByText('Card payment, early March').click()
    await expect(actionsModal(page).getByRole('button', { name: 'Edit transaction', exact: true })).toBeEnabled()
    expect(api.detailGets(farCard.id), 'opening the row asks for nothing more').toBe(1)
    await shot(page, 'one-lookup-across-pages')
  })
})

// ─── AC4 ────────────────────────────────────────────────────────────────────────────────────────

/** Every account listed, so no row needs a lookup. */
const transfers: World = { accounts: base, transactions: Object.values(ROWS) }

const TRANSFER_CASES: { key: string; row: Transaction; line: string; logos: CardNetwork[]; hidden?: boolean }[] = [
  { key: 'card to cash', row: ROWS.cardToCash, line: `[visa]${visa.name} to ${cash.name}`, logos: ['visa'] },
  { key: 'cash to card', row: ROWS.cashToCard, line: `${payroll.name} to [mastercard]${mastercard.name}`, logos: ['mastercard'] },
  { key: 'card to card', row: ROWS.cardToCard, line: `[visa]${visa.name} to [mastercard]${mastercard.name}`, logos: ['visa', 'mastercard'] },
  { key: 'limited, visible source card, redacted destination', row: ROWS.limitedSource, line: `[visa]${visa.name} to ${HIDDEN.name}`, logos: ['visa'], hidden: true },
  { key: 'limited, redacted source, visible destination card', row: ROWS.limitedDestination, line: `${HIDDEN.name} to [mastercard]${mastercard.name}`, logos: ['mastercard'], hidden: true },
]

test.describe('Transfer shows logos beside its card names', () => {
  for (const c of TRANSFER_CASES) {
    test(`Transfer shows logos beside its card names: ${c.key}`, async ({ page }) => {
      const api = await openTransactions(page, transfers)
      const row = rowOf(page, c.row.id)
      await expect(logos(row)).toHaveCount(c.logos.length)
      for (const network of c.logos) await expectLogo(row, network)
      expect(await accountLine(row)).toMatch(new RegExp(`^${c.line.replace(/[[\]]/g, '\\$&')}\\b`))
      if (c.hidden) await expect(row).toContainText(HIDDEN.name)
      expect(api.detailIds(), 'no account detail request').toEqual([])
      expect(api.mock.requests().filter((r) => /\/accounts\/(null|undefined)/.test(r)), 'no request for the hidden side').toEqual([])
      await row.scrollIntoViewIfNeeded()
      await shot(page, `transfer-${c.key.replace(/[^a-z]+/g, '-')}`)
    })
  }

  test('Transfer shows logos beside its card names: a long source name at 390 px keeps both marks and names in view', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 })
    const longCard = card({ id: 24, name: 'Bank of the Philippine Islands Visa Signature Platinum Rewards', card_network: 'visa' })
    const longTransfer = transfer(9010, 'Balance transfer', longCard, mastercard)
    await openTransactions(page, { accounts: [...base, longCard], transactions: [longTransfer] })
    const row = rowOf(page, longTransfer.id)
    await expect(logos(row)).toHaveCount(2)
    await row.scrollIntoViewIfNeeded()
    // What of each mark the row actually shows, and each name's own box (where it is cut): each box cut by every box
    // that clips it, up to the row's own. An absolutely placed box escapes the boxes below its containing block, and a
    // `display: contents` box (the phone's meta text on a marked row, STU-815) has no box to clip with.
    const shown = await row.evaluate(
      (el, { root, names }) => {
        const clipOf = (node: Element) => {
          const box = node.getBoundingClientRect()
          let [left, right, top, bottom] = [box.left, box.right, box.top, box.bottom]
          let escaping = getComputedStyle(node).position === 'absolute'
          for (let up = node.parentElement; up; up = up.parentElement) {
            const style = getComputedStyle(up)
            const positioned = style.position !== 'static'
            if (style.display !== 'contents' && (!escaping || positioned) && (up === el || style.overflowX !== 'visible' || style.overflowY !== 'visible')) {
              const r = up.getBoundingClientRect()
              ;[left, right, top, bottom] = [Math.max(left, r.left), Math.min(right, r.right), Math.max(top, r.top), Math.min(bottom, r.bottom)]
            }
            if (positioned) escaping = style.position === 'absolute'
            if (up === el) break
          }
          return { left: box.left, right: box.right, full: box.width, visible: bottom > top ? Math.max(0, right - left) : 0 }
        }
        const marks = [...el.querySelectorAll(root)].map((m) => ({ network: m.getAttribute('data-card-network'), ...clipOf(m) }))
        const holders = [...el.querySelectorAll('*')].filter((e) => e.children.length === 0)
        const named = names.map((name) => {
          const holder = holders.find((e) => e.textContent?.trim() === name)
          return { name, cut: holder !== undefined && getComputedStyle(holder).textOverflow === 'ellipsis', ...(holder ? clipOf(holder) : { left: 0, right: 0, full: 0, visible: 0 }) }
        })
        return { marks, named }
      },
      { root: CARD_LOGO_ROOT, names: [longCard.name, mastercard.name] },
    )
    expect(shown.marks.map((m) => m.network)).toEqual(['visa', 'mastercard'])
    for (const mark of shown.marks) {
      expect(mark.visible, `the ${mark.network} mark shows in full (${mark.visible} of ${mark.full}px)`).toBeGreaterThanOrEqual(mark.full - 0.5)
    }
    // Each name is cut in its own box, just after its own mark and inside what the row shows, so neither pushes the
    // other's mark or name out of view.
    shown.named.forEach((name, i) => {
      expect(name.cut, `${name.name} is cut on its own`).toBe(true)
      expect(name.visible, `${name.name}'s box is in view (${name.visible} of ${name.full}px)`).toBeGreaterThanOrEqual(name.full - 0.5)
      expect(name.left, `${name.name} follows its mark`).toBeGreaterThanOrEqual(shown.marks[i].right - 0.5)
    })
    expect(shown.named[0].right, 'the source name ends before the destination mark').toBeLessThanOrEqual(shown.marks[1].left + 0.5)
    expect(await accountLine(row), 'each name stays beside its mark').toMatch(new RegExp(`^\\[visa\\]${longCard.name} to \\[mastercard\\]${mastercard.name}\\b`))
    await shot(page, 'transfer-long-source-390')
  })
})

// ─── AC5 ────────────────────────────────────────────────────────────────────────────────────────

const accountForm = (page: Page): Locator => page.locator('form').filter({ has: page.getByPlaceholder('Enter account name') })
const networkSelect = (page: Page): Locator => accountForm(page).getByLabel('Card network')

/** Expands "Credit card settings" when it is collapsed. */
async function showCreditDetails(page: Page): Promise<void> {
  const form = accountForm(page)
  const show = form.getByRole('button', { name: 'Show details' })
  if (await show.isVisible()) await show.click()
  await expect(form.getByRole('button', { name: 'Hide details' })).toBeVisible()
}

async function startCreate(page: Page, name: string, type: Account['account_type']): Promise<void> {
  await page.getByRole('button', { name: 'Add account', exact: true }).click()
  const form = accountForm(page)
  await expect(form).toBeVisible()
  await form.getByPlaceholder('Enter account name').fill(name)
  await form.locator('select').first().selectOption(type)
}

async function startEdit(page: Page, name: string): Promise<void> {
  await openFromList(page, name)
  await chooseAction(page, 'Edit account')
  await expect(accountForm(page)).toBeVisible()
  await expect(accountForm(page).getByPlaceholder('Enter account name')).toHaveValue(name)
}

async function submit(page: Page, label: 'Create account' | 'Update account'): Promise<void> {
  await accountForm(page).getByRole('button', { name: label, exact: true }).click()
  await expect(accountForm(page)).toBeHidden()
}

/** Loads the Accounts page anew. */
async function reload(page: Page): Promise<void> {
  await page.goto('/accounts')
  await expect(page.getByTestId('account-card').first()).toBeVisible({ timeout: READY_MS })
  await page.waitForLoadState('networkidle')
}

test.describe('Card network form', () => {
  test('Card network can be set, changed and cleared', async ({ page }) => {
    const api = await openAccounts(page, { accounts: base })
    const NAME = 'Maybank Visa Platinum'
    await startCreate(page, NAME, 'credit')
    await showCreditDetails(page)
    await expect(networkSelect(page)).toHaveValue('')
    const options = await networkSelect(page).locator('option').evaluateAll((els) => els.map((e) => `${(e as HTMLOptionElement).value}=${e.textContent}`))
    expect(options).toEqual(['=None', ...NETWORKS.map((n) => `${n}=${NETWORK_NAMES[n]}`)])
    await networkSelect(page).selectOption({ label: 'Visa' })
    await shot(page, 'form-network-picked')
    await submit(page, 'Create account')
    expect(api.posted().at(-1), 'the create sends the network').toMatchObject({ account_type: 'credit', card_network: 'visa' })

    await reload(page)
    await expectLogo(cardOf(page, NAME), 'visa')
    await startEdit(page, NAME)
    await showCreditDetails(page)
    await expect(networkSelect(page), 'prefilled on edit').toHaveValue('visa')
    await networkSelect(page).selectOption({ label: 'Mastercard' })
    await submit(page, 'Update account')
    const [id] = api.createdIds()
    expect(api.put(id).at(-1), 'the change sends the new network').toMatchObject({ card_network: 'mastercard' })

    await reload(page)
    await expectLogo(cardOf(page, NAME), 'mastercard')
    await startEdit(page, NAME)
    await showCreditDetails(page)
    await expect(networkSelect(page)).toHaveValue('mastercard')
    await networkSelect(page).selectOption({ label: 'None' })
    await submit(page, 'Update account')
    expect(api.put(id).at(-1), 'clearing sends null').toHaveProperty('card_network', null)

    await reload(page)
    await expect(logos(cardOf(page, NAME))).toHaveCount(0)
    await startEdit(page, NAME)
    await showCreditDetails(page)
    await expect(networkSelect(page), 'the cleared value stays cleared').toHaveValue('')
  })

  test('Card network is optional and credit only', async ({ page }) => {
    const api = await openAccounts(page, { accounts: base })
    // A card saved with the field left blank.
    await startCreate(page, 'Blank network card', 'credit')
    await showCreditDetails(page)
    await expect(networkSelect(page)).toHaveValue('')
    await submit(page, 'Create account')
    expect(api.posted().at(-1)).toMatchObject({ account_type: 'credit' })
    expect(api.posted().at(-1), 'a blank network is not sent').not.toHaveProperty('card_network')

    // Another type has no select and sends no network.
    for (const type of ['checking', 'savings', 'cash', 'e_wallet', 'loan'] as const) {
      await page.getByRole('button', { name: 'Add account', exact: true }).click()
      await accountForm(page).locator('select').first().selectOption(type)
      await expect(networkSelect(page), `no select for ${type}`).toHaveCount(0)
      await accountForm(page).getByRole('button', { name: 'Cancel', exact: true }).click()
      // Checking is what it starts with.
      if (type !== 'checking') await discard(page)
      await expect(accountForm(page)).toBeHidden()
    }
    await startCreate(page, 'Plain checking', 'checking')
    await submit(page, 'Create account')
    expect(api.posted().at(-1)).toMatchObject({ account_type: 'checking' })
    expect(api.posted().at(-1)).not.toHaveProperty('card_network')

    // A network picked, then the type switched away from credit: the payload omits it.
    await startCreate(page, 'Switched savings', 'credit')
    await showCreditDetails(page)
    await networkSelect(page).selectOption({ label: 'JCB' })
    await accountForm(page).locator('select').first().selectOption('savings')
    await expect(networkSelect(page)).toHaveCount(0)
    await submit(page, 'Create account')
    expect(api.posted().at(-1)).toMatchObject({ account_type: 'savings' })
    expect(api.posted().at(-1), 'switching from credit drops the network').not.toHaveProperty('card_network')

    // Editing a non-credit account carrying a network (bad data) never sends one.
    await startEdit(page, savings.name)
    await expect(networkSelect(page)).toHaveCount(0)
    await submit(page, 'Update account')
    expect(api.put(savings.id).at(-1)).not.toHaveProperty('card_network')

    // Editing a card without touching its network leaves it out.
    await backToList(page)
    await startEdit(page, visa.name)
    await showCreditDetails(page)
    await expect(networkSelect(page)).toHaveValue('visa')
    await submit(page, 'Update account')
    expect(api.put(visa.id).at(-1), 'an unchanged network is not sent').not.toHaveProperty('card_network')
  })
})

// ─── AC6 ────────────────────────────────────────────────────────────────────────────────────────

const allSix = NETWORKS.map((network, i) => card({ id: 31 + i, name: `${NETWORK_NAMES[network]} test card`, card_network: network }))
const threeVisas: World = {
  accounts: [
    payroll,
    visa,
    holder,
    member,
    card({ id: 23, name: 'Security Bank Visa', card_network: 'visa' }),
  ],
}

test.describe('Card network marks', () => {
  // Each mark is compared as a canonical string: element names, every attribute sorted, internal ids renumbered in
  // document order (and `url(#id)` references with them), and of the root `<svg>` only its `viewBox` and `fill` (its
  // size, namespace and name are the wrapper's).
  test('All six marks match the pinned artwork', async ({ page }) => {
    for (const network of NETWORKS) {
      expect(blobOf(`${MODULE}/upstream/${network}.svg`), `upstream/${network}.svg is the pinned file`).toBe(UPSTREAM_BLOBS[network])
    }
    const upstream = Object.fromEntries(NETWORKS.map((n) => [n, read(`${MODULE}/upstream/${n}.svg`)]))
    await openAccounts(page, { accounts: [payroll, ...allSix] })
    for (const network of NETWORKS) await expectLogo(page.locator('main'), network)
    const compared = await page.evaluate(
      ({ files, root }) => {
        const canon = (svg: Element): string => {
          const ids = new Map<string, string>()
          for (const e of Array.from(svg.querySelectorAll('[id]'))) ids.set(e.getAttribute('id') ?? '', `id${ids.size}`)
          const refs = (v: string): string => v.replace(/url\(#([^)]+)\)/g, (_m, id: string) => `url(#${ids.get(id) ?? `unknown-${id}`})`)
          const walk = (e: Element, top: boolean): string => {
            const attrs = Array.from(e.attributes)
              .filter((a) => !top || a.name === 'viewBox' || a.name === 'fill')
              .map((a) => `${a.name}="${a.name === 'id' ? ids.get(a.value) : refs(a.value)}"`)
              .sort()
            const text = e.children.length === 0 ? (e.textContent ?? '').trim() : ''
            return `<${e.localName} ${attrs.join(' ')}>${text}${Array.from(e.children).map((c) => walk(c, false)).join('')}</${e.localName}>`
          }
          return walk(svg, true)
        }
        return Object.entries(files).map(([network, text]) => {
          const parsed = new DOMParser().parseFromString(text, 'image/svg+xml').documentElement
          const rendered = document.querySelector(`${root}[data-card-network="${network}"]`)
          return { network, upstream: canon(parsed), rendered: rendered ? canon(rendered) : 'not rendered' }
        })
      },
      { files: upstream, root: CARD_LOGO_ROOT },
    )
    expect(compared.map((c) => c.network)).toEqual(NETWORKS)
    for (const c of compared) {
      expect.soft(c.upstream.length, `${c.network}: upstream parsed`).toBeGreaterThan(200)
      expect.soft(c.rendered, `${c.network} matches upstream`).toBe(c.upstream)
    }
    await shot(page, 'all-six-marks')
  })

  test('Repeated logos render without id collisions', async ({ page }) => {
    await openAccounts(page, threeVisas)
    const found = await page.evaluate((root) => {
      const marks = Array.from(document.querySelectorAll(`${root}[data-card-network="visa"]`))
      const markIds = marks.map((m) => Array.from(m.querySelectorAll('[id]')).map((e) => e.id))
      const everyId = Array.from(document.querySelectorAll('[id]')).map((e) => e.id)
      const unresolved: string[] = []
      let references = 0
      marks.forEach((m, i) => {
        for (const e of Array.from(m.querySelectorAll('*'))) {
          for (const a of Array.from(e.attributes)) {
            for (const match of Array.from(a.value.matchAll(/url\(#([^)]+)\)/g))) {
              references++
              const target = document.getElementById(match[1])
              if (!target || !m.contains(target)) unresolved.push(`mark ${i}: ${a.name}=${a.value}`)
            }
          }
        }
      })
      const shared = markIds.flat().filter((id) => everyId.filter((other) => other === id).length > 1)
      return { marks: marks.length, markIds, references, unresolved, shared }
    }, CARD_LOGO_ROOT)
    expect(found.marks, 'three Visa marks').toBe(3)
    expect(found.markIds.every((ids) => ids.length > 0), 'each mark has internal ids').toBe(true)
    expect(found.shared, 'ids used more than once in the page').toEqual([])
    expect(found.references, 'each mark references its ids').toBeGreaterThanOrEqual(3)
    expect(found.unresolved, 'references that resolve outside their own mark').toEqual([])
    await shot(page, 'three-visa-marks')
  })
})

// ─── AC7 ────────────────────────────────────────────────────────────────────────────────────────

test.describe('Card logo guards and axe', () => {
  test('Card logo exemptions preserve the design guards', async ({ page }) => {
    expect(CARD_LOGO_ROOT).toBe('svg[data-card-network]')
    expect(CARD_LOGO_SOURCE).toBe(`${MODULE}/CardNetworkMark.tsx`)
    const icons = read('e2e/icons.spec.ts')
    const tokens = read('e2e/tokens-only.spec.ts')
    // The existing exemptions stand; the logo root and the logo source are the only additions.
    expect(icons).toContain('.filter((s) => !s.closest(chart) && !s.matches(logo))')
    expect(icons).toContain('{ chart: CHART, logo: CARD_LOGO_ROOT }')
    expect(icons).toContain('f !== ICON && !CHARTS.includes(f) && f !== CARD_LOGO_SOURCE')
    expect(tokens).toContain("const COLOUR_ALLOW = ['src/assets/tokens.css', 'src/utils/palette.ts', CARD_LOGO_SOURCE]")
    // The rest of the module holds no colour and no svg literal: the exemption is one file.
    const hexSource = tokens.match(/const RAW_HEX = \/(.+)\/g/)?.[1]
    if (!hexSource) throw new Error('tokens-only.spec.ts has no RAW_HEX')
    const rawHex = new RegExp(hexSource, 'g')
    expect("fill: '#1434CB'".match(rawHex), 'the guard still flags a raw hex').toHaveLength(1)
    const moduleFiles = fs
      .readdirSync(path.join(FRONTEND, MODULE), { withFileTypes: true })
      .filter((d) => !d.isDirectory() && /\.(ts|tsx|css)$/.test(d.name))
      .map((d) => `${MODULE}/${d.name}`)
    expect(moduleFiles).toContain(CARD_LOGO_SOURCE)
    for (const f of moduleFiles.filter((f) => f !== CARD_LOGO_SOURCE)) {
      expect(read(f).match(rawHex), `${f} holds no colour literal`).toBeNull()
      expect(read(f), `${f} holds no svg literal`).not.toMatch(/<svg\b/)
    }
    // In the page, the icon guard's filter passes over the logos and still checks any other svg, beside a logo too.
    await openAccounts(page, surfaces)
    const checked = await page.evaluate((root) => {
      const slot = document.querySelector(root)?.parentElement
      if (!slot) throw new Error('no logo on the page')
      slot.insertAdjacentHTML('beforeend', '<svg data-probe="beside" viewBox="0 0 24 24" width="24" height="24"><path d="M0 0h24v24H0z" fill="#ff0000"/></svg>')
      document.body.insertAdjacentHTML('beforeend', '<svg data-probe="loose" viewBox="0 0 24 24" width="24" height="24"></svg>')
      const svgs = Array.from(document.querySelectorAll('svg'))
      const exempt = svgs.filter((s) => s.matches(root))
      const guarded = svgs.filter((s) => !s.matches(root))
      return {
        logos: exempt.map((s) => s.getAttribute('data-card-network')),
        probes: guarded.map((s) => s.getAttribute('data-probe')).filter((p) => p !== null),
        offGrid: guarded.filter((s) => s.getAttribute('viewBox') !== '0 0 256 256').map((s) => s.getAttribute('data-probe') ?? s.getAttribute('data-icon')),
      }
    }, CARD_LOGO_ROOT)
    expect(checked.logos.length, 'the logos are exempt').toBeGreaterThan(0)
    expect(checked.logos.every((n) => n !== null)).toBe(true)
    expect(checked.probes, 'a non-Phosphor svg is still checked').toEqual(['beside', 'loose'])
    expect(checked.offGrid, 'and fails the Phosphor grid check').toEqual(['beside', 'loose'])
  })

  const AXE: { key: string; open: (page: Page) => Promise<unknown> }[] = [
    { key: 'accounts', open: (page) => openAccounts(page, surfaces) },
    { key: 'account detail', open: (page) => openDetail(page, surfaces, visa) },
    { key: 'dashboard', open: (page) => openDashboard(page, surfaces) },
    { key: 'transactions and Due', open: (page) => openDue(page, surfaces) },
    {
      key: 'account form',
      open: async (page) => {
        await openAccounts(page, surfaces)
        await startEdit(page, visa.name)
        await showCreditDetails(page)
        await expect(networkSelect(page), 'the select is visible before the scan').toBeVisible()
      },
    },
  ]
  for (const s of AXE) {
    test(`Card logo surfaces and account form pass axe: ${s.key}`, async ({ page }) => {
      await s.open(page)
      await expect(logos(page.locator('body')).first()).toBeVisible()
      await a11y(page)
    })
  }
})

// ─── AC8 ────────────────────────────────────────────────────────────────────────────────────────

test('Card logo licence and attribution ship with the app', async ({ page }) => {
  const flat = (s: string): string => s.replace(/\s+/g, ' ').trim()
  // The module: the full licence as pinned, the attribution in the source header, and no NOTICE (upstream has none).
  expect(blobOf(`${MODULE}/LICENSE`), 'LICENSE is the pinned file').toBe(UPSTREAM_BLOBS.LICENSE)
  const license = read(`${MODULE}/LICENSE`)
  expect(license).toContain('Apache License')
  expect(license).toContain('END OF TERMS AND CONDITIONS')
  expect(fs.existsSync(path.join(FRONTEND, MODULE, 'NOTICE')), 'no NOTICE: the pinned revision has none').toBe(false)
  const header = flat(read(CARD_LOGO_SOURCE).split('*/')[0])
  for (const part of [UPSTREAM_URL, PINNED_COMMIT, 'Apache License, Version 2.0', 'no NOTICE file at that commit', 'The artwork is unchanged']) {
    expect(header, `the source header names "${part}"`).toContain(part)
  }
  // The production build serves the licence with the attribution.
  const response = await page.request.get('/licenses/card-network-logos.txt')
  expect(response.status()).toBe(200)
  const served = flat(await response.text())
  expect(served, 'the full licence text').toContain(flat(license))
  for (const part of [UPSTREAM_URL, PINNED_COMMIT, 'no NOTICE file at that commit', 'The artwork is unchanged']) {
    expect(served, `the served file names "${part}"`).toContain(part)
  }
  const built = path.join(FRONTEND, 'node_modules/.e2e-dist', process.env.E2E_PORT ?? '4317', 'licenses/card-network-logos.txt')
  expect(fs.existsSync(built), 'the licence is in the build output').toBe(true)
  await page.goto('/licenses/card-network-logos.txt')
  await shot(page, 'licence')
})

// ─── AC9 ────────────────────────────────────────────────────────────────────────────────────────

test.describe('Card logos preserve existing account and row behavior', () => {
  test('Card logos preserve existing account and row behavior: Accounts stat cells, groups and the account page list', async ({ page }) => {
    await openAccounts(page, surfaces)
    const group = page.getByTestId(`shared-limit-group-${holder.id}`)
    await expect(group).toBeVisible()
    await expect(group.getByTestId('account-card')).toHaveCount(2)
    for (const a of [mastercard, visa, plainCard]) {
      await expect(cardOf(page, a.name).locator('[data-cell="balance"]'), `${a.name} keeps its stat cells`).toHaveCount(1)
    }
    // A click on the logo opens the card's page, as a click anywhere on the card does.
    await logos(cardOf(page, visa.name)).click()
    await expect(page.getByTestId('account-detail-title')).toHaveText(visa.name)
    await backToList(page)
    // The account's own transaction list stays logo-free.
    await page.getByTestId(`account-detail-link-${mastercard.id}`).click()
    await expect(page).toHaveURL(new RegExp(`/accounts/${mastercard.id}$`))
    const list = page.getByTestId('account-transactions')
    await expect(list).toContainText('Puregold weekly groceries')
    await expect(logos(list), 'no logo in the account page list').toHaveCount(0)
    await shot(page, 'account-page-list')
  })

  test('Card logos preserve existing account and row behavior: rows, actions modal, Scheduled and pending rows', async ({ page }) => {
    const api = await openTransactions(page, surfaces)
    const row = rowOf(page, ROWS.mastercard.id)
    await expectLogo(row, 'mastercard')
    // A click on the logo opens the row's actions once; the modal itself shows no logo.
    // The row's title button reaches over the whole row, so the click is sent where the logo is drawn, as a pointer's.
    await logos(row).click({ force: true })
    await expect(actionsModal(page)).toHaveCount(1)
    await expect(actionsModal(page)).toContainText('Shell Pasong Tamo fuel')
    await expect(logos(actionsModal(page)), 'no logo in the actions modal').toHaveCount(0)
    await shot(page, 'actions-modal')
    await page.getByRole('button', { name: 'Close actions modal' }).click()
    await expect(actionsModal(page)).toHaveCount(0)

    // An unsaved row on the card stays plain.
    await addRoutes(page, [errorRoute('POST', '/transactions/', 422, 'The amount is over this account’s limit')])
    // The refusal comes after the form has closed, so it leaves a failed row (STU-1004).
    await slowReplies(page)
    await addButton(page).click()
    const form = page.locator('form').filter({ has: page.getByRole('button', { name: 'Save', exact: true }) })
    await expect(form).toBeVisible()
    await form.locator('#transaction-description').fill('Refused card purchase')
    await chooseAccount(form, 'account_id', mastercard.name)
    await form.getByRole('button', { name: 'Expense', exact: true }).click()
    await form.locator('input[type="number"][placeholder="0.00"]').first().fill('777')
    await form.getByRole('button', { name: 'Save', exact: true }).click()
    await expect(form).toBeHidden()
    const pending = page.locator('[data-testid="row"][data-state]').filter({ hasText: 'Refused card purchase' })
    await expect(pending).toHaveAttribute('data-state', 'failed')
    await expect(pending).toContainText(mastercard.name)
    await expect(logos(pending), 'no logo on an unsaved row').toHaveCount(0)
    await shot(page, 'pending-row')
    expect(api.mock.count('POST', '/transactions/')).toBe(1)

    // The Scheduled view's rows on the card stay plain.
    await page.getByRole('group', { name: 'List view' }).getByRole('button', { name: 'Scheduled' }).click()
    const scheduled = page.getByTestId('scheduled-view')
    await expect(scheduled).toContainText(mastercard.name)
    await expect(logos(scheduled), 'no logo in the Scheduled view').toHaveCount(0)
    await shot(page, 'scheduled-view')
  })

  test('Card logos preserve existing account and row behavior: Due statement row opens its card', async ({ page }) => {
    await openDue(page, surfaces)
    const row = await showStatement(page, visa.id)
    await expectLogo(row, 'visa')
    // STU-993: a row opens its details, and those lead to the card.
    await (await openDetails(row)).getByRole('button', { name: 'View account' }).click()
    await expect(page).toHaveURL(new RegExp(`/accounts/${visa.id}$`))
    await expect(page.getByTestId('account-detail-title')).toHaveText(visa.name)
  })
})
