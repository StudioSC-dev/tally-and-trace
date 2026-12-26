// STU-815: an account with a bank shows that bank's or e-wallet's logo on a white tile left of its name on the Accounts
// page (cards and group members), the account page header and the dashboard's quick
// balances, and in the network logo's slot on saved transaction rows and Due statement rows. A cash account shows the
// cash mark in the same places. The account form picks the bank. The API is faked in the browser: the household
// fixture plus the accounts each scenario needs, with the account list and account detail answered from one store.
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, test } from '@playwright/test'
import type { Locator, Page, Request, Route } from '@playwright/test'
import type {
  Account,
  AccountRef,
  Bank,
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
import { expandDue, expectDueLogo, filterDue, gotoDue } from './support/transactions'

// This spec lives in <repo>/frontend/e2e.
const FRONTEND = fileURLToPath(new URL('..', import.meta.url))
const MODULE = 'src/components/bankLogo'
const read = (rel: string): string => fs.readFileSync(path.join(FRONTEND, rel), 'utf8')
const digest = (algorithm: 'sha1' | 'sha256', bytes: Buffer): string => crypto.createHash(algorithm).update(bytes).digest('hex')

/** How long the first render may take: the preview server is cold on a spec's first visit. */
const READY_MS = 15_000

/** The 18 banks in the form's order, with their names, pinned here independently of the shared `BANKS`. */
const BANKS: { key: Bank; name: string; file: string }[] = [
  { key: 'bdo', name: 'BDO', file: 'bdo.svg' },
  { key: 'bpi', name: 'BPI', file: 'bpi.svg' },
  { key: 'metrobank', name: 'Metrobank', file: 'metrobank.svg' },
  { key: 'unionbank', name: 'UnionBank', file: 'unionbank.svg' },
  { key: 'security_bank', name: 'Security Bank', file: 'security_bank.svg' },
  { key: 'rcbc', name: 'RCBC', file: 'rcbc.svg' },
  { key: 'landbank', name: 'Landbank', file: 'landbank.svg' },
  { key: 'pnb', name: 'PNB', file: 'pnb.svg' },
  { key: 'chinabank', name: 'China Bank', file: 'chinabank.svg' },
  { key: 'eastwest', name: 'EastWest', file: 'eastwest.svg' },
  { key: 'aub', name: 'AUB', file: 'aub.svg' },
  { key: 'gotyme', name: 'GoTyme', file: 'gotyme.svg' },
  { key: 'gcash', name: 'GCash', file: 'gcash.svg' },
  { key: 'maya', name: 'Maya', file: 'maya.svg' },
  { key: 'hsbc', name: 'HSBC', file: 'hsbc.svg' },
  { key: 'cimb', name: 'CIMB', file: 'cimb.svg' },
  { key: 'tonik', name: 'Tonik', file: 'tonik.svg' },
  { key: 'maribank', name: 'MariBank', file: 'maribank.png' },
]
const BANK_NAME = Object.fromEntries(BANKS.map((b) => [b.key, b.name])) as Record<Bank, string>

/**
 * The digests the ticket pins for each shipped file (STU-815, Agent notes), independently of `NOTICE.md`: the Commons
 * SHA-1 of each unmodified Commons file, BPI's shipped SHA-256 (it is a derivative), and the source SHA-256 of the rest.
 */
const PINNED: Record<Bank, { algorithm: 'sha1' | 'sha256'; value: string }> = {
  bdo: { algorithm: 'sha1', value: '32ea96b2f02f2e5626c61ee6c4259fdc195a8585' },
  bpi: { algorithm: 'sha256', value: '439cad9c022bb6b166de4b5448fd19e7f8e1d2efc98a3a1442e74045f14f7a2b' },
  metrobank: { algorithm: 'sha1', value: 'bf073331cba6c059d6e8de14c67f9f66def5c857' },
  unionbank: { algorithm: 'sha1', value: '36f99c605221d5b4449ca7c28c6ca1fcdd096d80' },
  security_bank: { algorithm: 'sha1', value: '235bee235a0dc2a0830607d7a0b73f777845bd28' },
  rcbc: { algorithm: 'sha1', value: '3ce45ed628747af5e0399f7e9224c0d5040a90dc' },
  landbank: { algorithm: 'sha1', value: '25358285076371b957c007cb1254e085330cb258' },
  pnb: { algorithm: 'sha1', value: '03f1742c8473509eb0dbd27f6e15f55b5f8e3898' },
  chinabank: { algorithm: 'sha1', value: 'b1535f6d761d62c3ca294def27fc7dab337e1f52' },
  eastwest: { algorithm: 'sha1', value: 'd764309d0d09d5bfaf5e1222905460de8fd473c1' },
  aub: { algorithm: 'sha1', value: '8b37d884af8cf974de8ba97baa3b7c590fd362c5' },
  gotyme: { algorithm: 'sha1', value: 'f64b113d0827b4326bd12c51c04aa8c32b273fc3' },
  gcash: { algorithm: 'sha1', value: 'a9531faeedd048d904d9eefd6d3ea9e42656f150' },
  maya: { algorithm: 'sha1', value: 'e456b72bd52b9429bb954af7f68f03dd29fd72ec' },
  hsbc: { algorithm: 'sha256', value: 'd0c04fb9e0cba69e3ad9ac896241200aa8beb8a16f3271715860c27c558006bf' },
  cimb: { algorithm: 'sha256', value: 'ad8058967aa0f411b10b66ac701d6d3e148af0be2e6e5937d75b334f28976f2c' },
  tonik: { algorithm: 'sha256', value: 'd7cda3454b0f4ca20368180b808fb76c247d892c8eb88d07d4a43b382861a1d1' },
  maribank: { algorithm: 'sha256', value: '478202b85f8cf0ab90c28f0cce1d4a29168786be890dd75af1f23c10e814ea3a' },
}

/** Each source URL the notice must name, as the ticket pins them. */
const SOURCES: Record<Bank, string> = {
  bdo: 'https://upload.wikimedia.org/wikipedia/commons/4/49/BDO_Unibank_(logo).svg',
  bpi: 'https://upload.wikimedia.org/wikipedia/commons/1/1a/Official_BPI_Logo.svg',
  metrobank: 'https://upload.wikimedia.org/wikipedia/commons/e/e5/Metropolitan_Bank_and_Trust_Company.svg',
  unionbank: 'https://upload.wikimedia.org/wikipedia/commons/6/61/Unionbank_2018_logo.svg',
  security_bank: 'https://upload.wikimedia.org/wikipedia/commons/5/5a/Security_Bank_logo.svg',
  rcbc: 'https://upload.wikimedia.org/wikipedia/commons/f/ff/RCBC_logo.svg',
  landbank: 'https://upload.wikimedia.org/wikipedia/commons/8/83/Landbank.svg',
  pnb: 'https://upload.wikimedia.org/wikipedia/commons/b/b0/Philippine-National-Bank-logo.svg',
  chinabank: 'https://upload.wikimedia.org/wikipedia/commons/f/fb/Chinabank_2024.svg',
  eastwest: 'https://upload.wikimedia.org/wikipedia/commons/d/d8/EastWest_Bank_2011_h-pos_logo.svg',
  aub: 'https://upload.wikimedia.org/wikipedia/commons/9/9b/Asia_United_Bank_logo.svg',
  gotyme: 'https://upload.wikimedia.org/wikipedia/commons/d/d5/GoTyme_Bank_logo.svg',
  gcash: 'https://upload.wikimedia.org/wikipedia/commons/5/52/GCash_logo.svg',
  maya: 'https://upload.wikimedia.org/wikipedia/commons/e/e6/Maya_logo.svg',
  hsbc: 'https://raw.githubusercontent.com/simple-icons/simple-icons/develop/icons/hsbc.svg',
  cimb: 'https://www.cimb.com/content/dam/cimb-revamp/global/icon/header/cimb-header-logo.svg',
  tonik: 'https://tonikbank.com/sites/default/files/2024-02/toniklogo_0.svg',
  maribank:
    'https://banking-aka-storage.maribank.ph/seabank/ph/cmps-website/page-resource/live/static/20261202/14_00_00__pc1s7t/ph/favicon-ph.png',
}

/** Each entry of `NOTICE.md`, keyed by file name: the lines under its `### <file>` heading. */
function noticeEntries(): Map<string, string> {
  const entries = new Map<string, string>()
  for (const block of read(`${MODULE}/NOTICE.md`).split(/^### /m).slice(1)) {
    const file = block.split(/\s/)[0]
    entries.set(file, block)
  }
  return entries
}

/** A file's own shape: an SVG's `width` and `height` when it has both, else its `viewBox`; a PNG's header. */
function intrinsicRatio(file: string): number {
  const bytes = fs.readFileSync(path.join(FRONTEND, MODULE, 'logos', file))
  if (file.endsWith('.png')) return bytes.readUInt32BE(16) / bytes.readUInt32BE(20)
  const root = bytes.toString('utf8').match(/<svg\b[^>]*>/)?.[0] ?? ''
  const attr = (name: string): string | undefined => root.match(new RegExp(`\\s${name}="([^"]+)"`))?.[1]
  const [width, height] = [attr('width'), attr('height')].map((v) => (v === undefined ? NaN : parseFloat(v)))
  if (width > 0 && height > 0) return width / height
  const box = (attr('viewBox') ?? '').trim().split(/[\s,]+/).map(Number)
  return box[2] / box[3]
}

// ─── Fixtures ───────────────────────────────────────────────────────────────────────────────────

const fromHousehold = (id: number): Account => {
  const found = household.accounts.find((a) => a.id === id)
  if (!found) throw new Error(`no account ${id} in the household fixture`)
  return found
}
/** BPI Payroll, a checking account with no bank. */
const payroll = fromHousehold(11)
const metroSavings = fromHousehold(12)
/** The household's GCash e-wallet, with its bank set. */
const gcash: Account = { ...fromHousehold(13), bank: 'gcash' }
const cash = fromHousehold(14)
/** The household's card, at HSBC with no network. */
const hsbcCard: Account = { ...fromHousehold(15), bank: 'hsbc' }
const joint = fromHousehold(16)

const card = (a: Partial<Account> & Pick<Account, 'id' | 'name'>): Account =>
  acct({ account_type: 'credit', balance: -4200, credit_limit: 100000, billing_cycle_start: 10, days_until_due_date: 21, payment_account_id: payroll.id, ...a })

const bdoSavings = acct({ id: 41, name: 'BDO Payroll Savings', account_type: 'savings', balance: 48200, bank: 'bdo' })
/** A card with both a bank and a network. */
const metroCard = card({ id: 42, name: 'Metrobank Titanium Mastercard', bank: 'metrobank', card_network: 'mastercard' })
/** A card with a network and no bank: rows fall back to its network logo. */
const visaOnly = card({ id: 43, name: 'Old Citi Visa', card_network: 'visa' })
/** A card with neither. */
const plainCard = card({ id: 44, name: 'Plain Classic Card' })
/** A shared-limit group: the holder and a banked member that uses its limit. */
const holder = card({ id: 51, name: 'UnionBank Rewards Visa', credit_limit: 480000, bank: 'unionbank', card_network: 'visa' })
const member = card({ id: 52, name: 'RCBC Flex Mastercard', credit_limit: undefined, shares_limit_with_account_id: holder.id, bank: 'rcbc', card_network: 'mastercard' })

const base: Account[] = [payroll, metroSavings, gcash, cash, hsbcCard, joint, bdoSavings, metroCard, visaOnly, plainCard, holder, member]

const template = household.transactions.find((t): t is FullTransaction => t.view === 'full')
if (!template) throw new Error('the household fixture has no full transaction')
const TODAY = `${household.today}T00:00:00`

/** A saved expense on `accountId`, newer than every household row. */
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
  display_description: 'Shared wallet top-up',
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
  bankedCard: expense(9501, 'Shell Pasong Tamo fuel', metroCard.id),
  cash: expense(9502, 'Palengke vegetables', cash.id),
  bankToWallet: transfer(9503, 'GCash top-up', bdoSavings, gcash),
  walletToBank: transfer(9504, 'GCash cash-out', gcash, bdoSavings),
  bankToCash: transfer(9505, 'ATM withdrawal', bdoSavings, cash),
  cashToBank: transfer(9506, 'Cash deposit', cash, bdoSavings),
  networkOnly: expense(9507, 'Old Citi annual fee', visaOnly.id),
  limitedSource: limitedTransfer(9508, ref(bdoSavings), HIDDEN),
  limitedDestination: limitedTransfer(9509, HIDDEN, ref(gcash)),
  noBank: expense(9510, 'Payroll bank charge', payroll.id),
  plainCard: expense(9511, 'SM Supermarket', plainCard.id),
} as const

const statementOf = (a: Account): CardStatementDue => ({ ...household.due.card_statements_due[0], account_id: a.id, name: a.name })
const tileOf = (a: Account): QuickBalanceTile => ({ account_id: a.id, name: a.name, account_type: a.account_type, currency: a.currency, balance: a.balance, slot: null })

interface World {
  /** Every account the API knows; `GET /accounts/{id}` answers each. */
  accounts: Account[]
  /** Known to the account detail API but left out of every list. */
  unlisted?: number[]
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
  /** The account as the store now holds it. */
  stored: (id: number) => Account | undefined
  /** Replaces the stored account, as an edit elsewhere would: the list and its detail answer it from now on. */
  set: (account: Account) => void
  /** Refuses the next `PUT /accounts/{id}` with a 422, as the API refuses a bad bank. */
  refuseNextPut: (id: number) => void
}

/** The world the surface scenarios use: each kind of mark, a group, and every row and statement case. */
const surfaces: World = {
  accounts: base,
  transactions: Object.values(ROWS),
  statements: [metroCard, visaOnly, plainCard, hsbcCard].map(statementOf),
  tiles: [bdoSavings, gcash, metroCard, cash, payroll].map(tileOf),
}

/**
 * Signs in and fakes the API for `world`: the household's answers, with its accounts, rows, Due statements and quick
 * balances swapped in, and `/accounts/` and `/accounts/{id}` answered from one store that creates and updates keep.
 * An update keeps the bank off cash as the API does: on a cash result the bank is stored as null.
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
  const refused = new Set<number>()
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
        const body: PaginatedResponse<Account> = { items: listed.slice(offset, offset + limit), total: listed.length, has_more: listed.length > offset + limit }
        return json(route, 200, body)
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
        const found = store.get(key)
        return found ? json(route, 200, found) : json(route, 404, { detail: 'Account not found' })
      }
      if (method === 'PUT') {
        const sent = request.postDataJSON() as Record<string, unknown>
        puts.set(key, [...(puts.get(key) ?? []), sent])
        if (refused.delete(key)) return json(route, 422, { detail: 'The bank could not be saved.' })
        const fields: Record<string, unknown> = { ...sent }
        delete fields.tag_ids
        const existing = store.get(key)
        if (!existing) return json(route, 404, { detail: 'Account not found' })
        const updated: Account = { ...existing, ...(fields as Partial<Account>) }
        if (updated.account_type === 'cash') updated.bank = null
        store.set(key, updated)
        return json(route, 200, updated)
      }
      return route.fallback()
    },
  )
  // A card's page reads its credit detail and statements: answered for any card in the store.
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
      const body: CardStatements = { ...cardStatements, account_id: account.id, name: account.name, statements: [] }
      return json(route, 200, body)
    },
  )
  return {
    mock,
    detailGets: (id) => gets.get(id) ?? 0,
    detailIds: () => [...gets.keys()].sort((a, b) => a - b),
    posted: () => [...posted],
    createdIds: () => [...createdIds],
    put: (id) => [...(puts.get(id) ?? [])],
    stored: (id) => store.get(id),
    set: (account) => void store.set(account.id, account),
    refuseNextPut: (id) => void refused.add(id),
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

/** Every mark a surface can show: a bank's logo, the cash mark and a card network's logo, each once. */
const ANY_MARK = `img[data-bank], [data-account-mark="cash"], ${CARD_LOGO_ROOT}`
const marks = (scope: Locator): Locator => scope.locator(ANY_MARK)
/** The marks this ticket adds: bank logos and the cash mark. */
const BANK_OR_CASH = 'img[data-bank], [data-account-mark="cash"]'

/** The account card (standalone or a group member) whose name is `name`. */
const cardOf = (scope: Page | Locator, name: string): Locator =>
  scope.locator(`[data-testid="account-card"]:has([data-testid="account-name"]:text-is("${name}"))`)
const actionsModal = (page: Page): Locator => page.locator('.modal-backdrop').filter({ hasText: 'Transaction actions' })
const tileOfId = (page: Page, id: number): Locator => page.locator(`[data-testid="quick-balance-tile"][data-account-id="${id}"]`)
const statementRow = (page: Page, id: number): Locator => page.getByTestId('due-panel-due').locator(`[data-testid="due-row"][data-source="statement:${id}"]`)
const rowOf = (page: Page, id: number): Locator => page.locator(`[data-transaction-id="${id}"]`)

/** Pages the Due tab (three rows a page) to card `id`'s statement row and returns it. */
async function showStatement(page: Page, id: number): Promise<Locator> {
  const row = statementRow(page, id)
  const pages = page.getByRole('navigation', { name: 'Due and overdue pages' })
  const next = pages.getByRole('button', { name: 'Next' })
  // From the first page: an earlier call may have left the tab on a later one.
  const first = pages.getByRole('button', { name: '1', exact: true })
  if ((await row.count()) === 0 && (await first.isVisible())) {
    await first.click()
    await page.mouse.move(0, 0)
  }
  for (let turn = 0; turn < 5 && (await row.count()) === 0; turn++) {
    if (!(await next.isVisible()) || (await next.isDisabled())) break
    await next.click()
    await page.mouse.move(0, 0)
  }
  await expect(row, `card ${id}'s statement row`).toBeVisible()
  return row
}

/** The one bank logo in `scope`: an image named after the bank, with `data-bank` set to it, shown. */
async function expectBank(scope: Locator, bank: Bank): Promise<Locator> {
  const logo = scope.getByRole('img', { name: BANK_NAME[bank], exact: true })
  await expect(logo, `a ${bank} logo`).toHaveCount(1)
  await expect(logo).toHaveAttribute('data-bank', bank)
  await expect(logo).toBeVisible()
  return logo
}

/** The one cash mark in `scope`: named "Cash", the Money icon drawn through `Icon` (its `data-icon`, 20px, Phosphor grid). */
async function expectCash(scope: Locator): Promise<Locator> {
  const mark = scope.getByRole('img', { name: 'Cash', exact: true })
  await expect(mark, 'a cash mark').toHaveCount(1)
  await expect(mark).toHaveAttribute('data-account-mark', 'cash')
  const icon = mark.locator('svg[data-icon="cash"]')
  await expect(icon, 'the Money icon through Icon').toHaveCount(1)
  await expect(icon).toHaveAttribute('viewBox', '0 0 256 256')
  await expect(icon).toHaveAttribute('aria-hidden', 'true')
  await expect(mark).toBeVisible()
  return mark
}

/** The tile a mark sits on: the bank logo's tile, or the cash mark itself. */
const tileAround = (mark: Locator): Locator => mark.locator('xpath=ancestor-or-self::*[@data-account-mark][1]')

/** On Home's quick balances (STU-997): `mark` is on the line under `name`, after the type. */
async function expectUnder(mark: Locator, name: Locator, line: Locator): Promise<void> {
  const [m, n, l] = await Promise.all([mark.boundingBox(), name.boundingBox(), line.boundingBox()])
  if (!m || !n || !l) throw new Error('the mark, the name or the line is not laid out')
  expect(m.y, 'the logo starts under the name').toBeGreaterThanOrEqual(n.y + n.height - 0.5)
  expect([m.x > l.x, m.x + m.width <= l.x + l.width + 0.5, m.y >= l.y - 0.5, m.y + m.height <= l.y + l.height + 0.5], 'the logo is in the line, after the type').toEqual([true, true, true, true])
}

/** `mark` sits just before `name`, on the same line: the first one, where a name on a phone's row wraps under its logo. */
async function expectLeftOf(mark: Locator, name: Locator): Promise<void> {
  const firstLine = (el: Element): { x: number; y: number; width: number; height: number } | null => {
    const r = el.getClientRects()[0]
    return r ? { x: r.x, y: r.y, width: r.width, height: r.height } : null
  }
  const [m, n] = await Promise.all([mark.evaluate(firstLine), name.evaluate(firstLine)])
  if (!m || !n) throw new Error('the mark or the name is not laid out')
  const gap = n.x - (m.x + m.width)
  expect(gap, `the mark ends before the name starts (gap ${gap}px)`).toBeGreaterThanOrEqual(-0.5)
  expect(gap, `the mark is next to the name (gap ${gap}px)`).toBeLessThanOrEqual(16)
  expect(m.y < n.y + n.height && n.y < m.y + m.height, 'the mark and the name share a line').toBe(true)
}

/** `logo` sits after `name`, on its line, next to it. */
async function expectRightOf(logo: Locator, name: Locator): Promise<void> {
  const [l, n] = await Promise.all([logo.boundingBox(), name.boundingBox()])
  if (!l || !n) throw new Error('the logo or the name is not laid out')
  const gap = l.x - (n.x + n.width)
  expect(gap, `the network logo starts after the name ends (gap ${gap}px)`).toBeGreaterThanOrEqual(-0.5)
  expect(gap, `the network logo is next to the name (gap ${gap}px)`).toBeLessThanOrEqual(16)
  expect(l.y < n.y + n.height && n.y < l.y + l.height, 'the network logo and the name share a line').toBe(true)
}

/** `logo` sits after `name`, on its line, at the line's right edge. */
async function expectAtLineEnd(logo: Locator, name: Locator, line: Locator): Promise<void> {
  const [l, n, box] = await Promise.all([logo.boundingBox(), name.boundingBox(), line.boundingBox()])
  if (!l || !n || !box) throw new Error('the logo, the name or the line is not laid out')
  expect(l.x, 'the network logo starts after the name ends').toBeGreaterThanOrEqual(n.x + n.width - 0.5)
  expect(l.y < n.y + n.height && n.y < l.y + l.height, 'the network logo and the name share a line').toBe(true)
  expect(Math.abs(l.x + l.width - (box.x + box.width)), 'the network logo ends at the line\'s right edge').toBeLessThanOrEqual(1)
}

/** On Accounts (STU-995): `logo` ends where the balance under it does, at the right end of `row`. */
async function expectByAmount(logo: Locator, row: Locator): Promise<void> {
  const [l, b] = await Promise.all([logo.boundingBox(), row.getByTestId('account-balance').boundingBox()])
  if (!l || !b) throw new Error('the logo or the balance is not laid out')
  expect(Math.abs(l.x + l.width - (b.x + b.width)), "the network logo ends at the balance's right edge").toBeLessThanOrEqual(1)
  expect(l.y + l.height, 'the network logo is over the balance').toBeLessThanOrEqual(b.y + 1)
}

/** On Home's quick balances (STU-997): `logo` is right before the word over the balance, in its line. */
async function expectOver(logo: Locator, tile: Locator): Promise<void> {
  const balance = tile.getByTestId('quick-balance-owed')
  const [l, w, a] = await Promise.all([logo.boundingBox(), balance.getByText(/^(Owed|Paid ahead)$/).boundingBox(), balance.locator('p').last().boundingBox()])
  if (!l || !w || !a) throw new Error('the logo, the word or the balance is not laid out')
  expect([l.x + l.width <= w.x + 0.5, w.x - (l.x + l.width) <= 12, l.y < w.y + w.height && w.y < l.y + l.height], 'the network logo is right before the word').toEqual([true, true, true])
  expect(l.y + l.height, 'and over the balance').toBeLessThanOrEqual(a.y + 1)
}

/** A tile's size and background colour as drawn. */
const tileFacts = (tile: Locator): Promise<{ width: number; height: number; background: string }> =>
  tile.evaluate((el) => {
    const r = el.getBoundingClientRect()
    return { width: Math.round(r.width * 100) / 100, height: Math.round(r.height * 100) / 100, background: getComputedStyle(el).backgroundColor }
  })

/** A viewport screenshot (a full-page one draws a fixed layer at the scroll offset), saved like `shot()`. */
async function viewportShot(page: Page, name: string): Promise<string> {
  const info = test.info()
  const file = path.join(info.project.outputDir, 'screens', `bank-logos-${name}-${info.project.name}.png`)
  await page.screenshot({ path: file, animations: 'disabled' })
  return file
}

async function setTheme(page: Page, theme: 'light' | 'dark'): Promise<void> {
  await page.evaluate((t) => document.documentElement.setAttribute('data-theme', t), theme)
  await expect(page.locator('html')).toHaveAttribute('data-theme', theme)
}

/**
 * A row's account text as it reads, each mark written where it sits: `[bank]`, `[cash]` or `[network]`. It reads the
 * transfer's accounts (`data-row-accounts`) or the element holding the row's first mark, or the row's whole text.
 */
const accountLine = (row: Locator): Promise<string> =>
  row.evaluate(
    (el, { any, network }) => {
      const first = el.querySelector(any)
      const host = first?.closest('[data-row-accounts]') ?? (first?.closest('[data-account-mark]') ?? first)?.parentElement ?? el
      const read = (n: Node): string => {
        if (n instanceof Element && n.matches('[data-account-mark="bank"]')) return `[${n.querySelector('img')?.getAttribute('data-bank')}]`
        if (n instanceof Element && n.matches('[data-account-mark="cash"]')) return '[cash]'
        if (n instanceof Element && n.matches(network)) return `[${n.getAttribute('data-card-network')}]`
        if (n.nodeType === Node.TEXT_NODE) return n.textContent ?? ''
        return Array.from(n.childNodes).map(read).join('')
      }
      return read(host).replace(/\s+/g, ' ').trim()
    },
    { any: ANY_MARK, network: CARD_LOGO_ROOT },
  )
const escape = (s: string): string => s.replace(/[[\]().*+?^$|\\]/g, '\\$&')

interface VisibleBox {
  text: string
  left: number
  right: number
  full: number
  fullHeight: number
  /** The width and height of the element left in view. */
  visible: number
  visibleHeight: number
  /** Cut with an ellipsis on its own. */
  cut: boolean
}

/**
 * What each element of `scope` shows of itself in its row: its box (or, with `text`, its rendered text, through a Range
 * over its contents) cut by every box that clips it (those whose overflow clips it, as an absolutely placed element
 * escapes the ones below its containing block, and a `display: contents` element has no box to clip with) up to the
 * row's own, and by the row's amount where they share a line.
 */
const visibleBoxes = (scope: Locator, { text = false }: { text?: boolean } = {}): Promise<VisibleBox[]> =>
  scope.evaluateAll(
    (all, text) =>
      all.map((node) => {
      const row = node.closest('article, [data-testid="row"]')
      const range = document.createRange()
      range.selectNodeContents(node)
      const box = text ? range.getBoundingClientRect() : node.getBoundingClientRect()
      let [left, right, top, bottom] = [box.left, box.right, box.top, box.bottom]
      let escaping = !text && getComputedStyle(node).position === 'absolute'
      for (let up: Element | null = text ? node : node.parentElement; up; up = up.parentElement) {
        const style = getComputedStyle(up)
        const positioned = style.position !== 'static'
        if (style.display !== 'contents' && (!escaping || positioned) && (up === row || style.overflowX !== 'visible' || style.overflowY !== 'visible')) {
          const r = up.getBoundingClientRect()
          ;[left, right, top, bottom] = [Math.max(left, r.left), Math.min(right, r.right), Math.max(top, r.top), Math.min(bottom, r.bottom)]
        }
        if (positioned) escaping = style.position === 'absolute'
        if (up === row) break
      }
      const amount = row?.querySelector('[data-testid="row-amount"]')?.getBoundingClientRect()
      if (amount && amount.width > 0 && top < amount.bottom && amount.top < bottom) right = Math.min(right, amount.left)
      return {
        text: node.textContent ?? '',
        left: box.left,
        right: box.right,
        full: box.width,
        fullHeight: box.height,
        visible: bottom > top ? Math.max(0, right - left) : 0,
        visibleHeight: Math.max(0, bottom - top),
        cut: node instanceof HTMLElement && getComputedStyle(node).textOverflow === 'ellipsis' && node.scrollWidth > node.clientWidth,
      }
      }),
    text,
  )

// ─── AC1 ────────────────────────────────────────────────────────────────────────────────────────

interface Surface {
  key: string
  /** Opens the surface and returns the scope holding `account`'s marks, the element showing its name and its line. */
  show: (page: Page, account: Account) => Promise<{ scope: Locator; name: Locator; line: Locator }>
  /** The tile's size there: `card` on an account's page, `meta` on Accounts' rows and quick-balance tiles. */
  size: { width: number; height: number }
}

const CARD_TILE = { width: 72, height: 28 }
const META_TILE = { width: 44, height: 16 }

const SURFACES: Surface[] = [
  {
    key: 'accounts-card',
    size: META_TILE,
    show: async (page, account) => {
      await openAccounts(page, surfaces)
      const scope = cardOf(page, account.name)
      return { scope, name: scope.getByTestId('account-name'), line: scope.locator('[data-account-name-line]') }
    },
  },
  {
    key: 'account-detail-header',
    size: CARD_TILE,
    show: async (page, account) => {
      await openDetail(page, surfaces, account)
      const scope = page.getByTestId('account-detail')
      return { scope: scope.locator('[data-account-name-line]'), name: page.getByTestId('account-detail-title'), line: scope.locator('[data-account-name-line]') }
    },
  },
  {
    key: 'quick-balance-tile',
    size: META_TILE,
    show: async (page, account) => {
      await openDashboard(page, surfaces)
      const scope = tileOfId(page, account.id)
      return { scope, name: scope.getByTestId('quick-balance-name'), line: scope.locator('[data-account-name-line]') }
    },
  },
]

const AC1_ACCOUNTS: { key: string; account: Account; bank: Bank; network?: 'mastercard' }[] = [
  { key: 'BDO savings', account: bdoSavings, bank: 'bdo' },
  { key: 'GCash e_wallet', account: gcash, bank: 'gcash' },
  { key: 'Metrobank Mastercard', account: metroCard, bank: 'metrobank', network: 'mastercard' },
]

test.describe('Bank logo shows left of the name on cards, headers and tiles', () => {
  for (const a of AC1_ACCOUNTS) {
    // Cash has its icon in the tile of its type (STU-995, STU-997): the cases below.
    for (const surface of SURFACES) {
      test(`Bank logo shows left of the name on cards, headers and tiles: ${a.key}, ${surface.key}`, async ({ page }, testInfo) => {
        const { scope, name, line } = await surface.show(page, a.account)
        await expect(name).toContainText(a.account.name)
        for (const theme of ['light', 'dark'] as const) {
          await setTheme(page, theme)
          const mark = await expectBank(scope, a.bank)
          await expect(scope.locator(BANK_OR_CASH), 'one bank or cash mark').toHaveCount(1)
          const tile = tileAround(mark)
          if (surface.key === 'quick-balance-tile') await expectUnder(tile, name, line)
          else await expectLeftOf(tile, name)
          const facts = await tileFacts(tile)
          expect({ width: facts.width, height: facts.height }, `the ${surface.key} tile size`).toEqual(surface.size)
          expect(facts.background, `the logo tile is white in the ${theme} theme`).toBe('rgb(255, 255, 255)')
          if (a.network) {
            const network = scope.getByRole('img', { name: 'Mastercard', exact: true })
            await expect(network, 'the network logo').toHaveCount(1)
            await expect(network).toHaveAttribute('data-card-network', a.network)
            // On an account's page it follows the name where there is room (STU-995).
            if (surface.key === 'account-detail-header' && testInfo.project.name === 'desktop') await expectRightOf(network, name)
            // On Accounts it is beside the amount (STU-995).
            else if (surface.key === 'accounts-card') await expectByAmount(network, scope)
            // On Home it is before the word over the amount (STU-997).
            else if (surface.key === 'quick-balance-tile') await expectOver(network, scope)
            else await expectAtLineEnd(network, name, line)
          } else {
            await expect(scope.locator(CARD_LOGO_ROOT), 'no network logo').toHaveCount(0)
          }
          const label = `${surface.key}-${a.key.replace(/[^A-Za-z]+/g, '-')}-${theme}`
          await shot(page, label)
        }
      })
    }
  }

  test('Bank logo shows left of the name on cards, headers and tiles: cash, the tile on its page', async ({ page }) => {
    await openDetail(page, surfaces, cash)
    const detail = page.getByTestId('account-detail')
    for (const theme of ['light', 'dark'] as const) {
      await setTheme(page, theme)
      const tile = page.getByTestId('account-type-tile')
      await expect(tile.locator('svg[data-icon="cash"]'), 'the Money icon through Icon').toHaveCount(1)
      await expect(detail.locator(ANY_MARK), 'and no mark beside the name').toHaveCount(0)
      await expectLeftOf(tile, page.getByTestId('account-detail-title'))
      await shot(page, `account-detail-tile-cash-${theme}`)
    }
  })

  test('Bank logo shows left of the name on cards, headers and tiles: cash, the tile on Accounts', async ({ page }) => {
    await openAccounts(page, surfaces)
    const row = cardOf(page, cash.name)
    for (const theme of ['light', 'dark'] as const) {
      await setTheme(page, theme)
      const tile = row.getByTestId('account-type-tile')
      await expect(tile.locator('svg[data-icon="cash"]'), 'the Money icon through Icon').toHaveCount(1)
      await expect(row.locator(ANY_MARK), 'and no mark beside the name').toHaveCount(0)
      await expectLeftOf(tile, row.getByTestId('account-name'))
      await shot(page, `accounts-tile-cash-${theme}`)
    }
  })

  test('Bank logo shows left of the name on cards, headers and tiles: cash, the tile on Home', async ({ page }) => {
    await openDashboard(page, surfaces)
    const row = tileOfId(page, cash.id)
    for (const theme of ['light', 'dark'] as const) {
      await setTheme(page, theme)
      const tile = row.getByTestId('account-type-tile')
      await expect(tile.locator('svg[data-icon="cash"]'), 'the Money icon through Icon').toHaveCount(1)
      await expect(row.locator(ANY_MARK), 'and no mark under the name').toHaveCount(0)
      await expectLeftOf(tile, row.getByTestId('quick-balance-name'))
      await shot(page, `quick-balance-tile-cash-${theme}`)
    }
  })

  test('Bank logo shows left of the name on cards, headers and tiles: banked shared-limit member card', async ({ page }) => {
    await openAccounts(page, surfaces)
    const group = page.getByTestId(`shared-limit-group-${holder.id}`)
    await expect(group).toBeVisible()
    const memberCard = cardOf(group, member.name)
    const name = memberCard.getByTestId('account-name')
    for (const theme of ['light', 'dark'] as const) {
      await setTheme(page, theme)
      const logo = await expectBank(memberCard, 'rcbc')
      await expectLeftOf(tileAround(logo), name)
      expect((await tileFacts(tileAround(logo))).background, `the logo tile is white in the ${theme} theme`).toBe('rgb(255, 255, 255)')
      const network = memberCard.getByRole('img', { name: 'Mastercard', exact: true })
      await expect(network).toHaveAttribute('data-card-network', 'mastercard')
      await expectByAmount(network, memberCard)
      await expectBank(cardOf(group, holder.name), 'unionbank')
      await shot(page, `shared-limit-member-${theme}`)
    }
  })
})

// ─── AC2 ────────────────────────────────────────────────────────────────────────────────────────

const ROW_CASES: { key: string; row: Transaction; line: string; marks: string[]; hidden?: boolean }[] = [
  { key: 'card with a bank and a card network', row: ROWS.bankedCard, line: `[metrobank]${metroCard.name}`, marks: ['metrobank'] },
  { key: 'single cash account', row: ROWS.cash, line: `[cash]${cash.name}`, marks: ['cash'] },
  { key: 'transfer, bank to e-wallet', row: ROWS.bankToWallet, line: `[bdo]${bdoSavings.name} to [gcash]${gcash.name}`, marks: ['bdo', 'gcash'] },
  { key: 'transfer, e-wallet to bank', row: ROWS.walletToBank, line: `[gcash]${gcash.name} to [bdo]${bdoSavings.name}`, marks: ['gcash', 'bdo'] },
  { key: 'transfer, bank to cash', row: ROWS.bankToCash, line: `[bdo]${bdoSavings.name} to [cash]${cash.name}`, marks: ['bdo', 'cash'] },
  { key: 'transfer, cash to bank', row: ROWS.cashToBank, line: `[cash]${cash.name} to [bdo]${bdoSavings.name}`, marks: ['cash', 'bdo'] },
  { key: 'network-only fallback', row: ROWS.networkOnly, line: `[visa]${visaOnly.name}`, marks: ['visa'] },
  { key: 'redacted destination', row: ROWS.limitedSource, line: `[bdo]${bdoSavings.name} to ${HIDDEN.name}`, marks: ['bdo'], hidden: true },
  { key: 'redacted source', row: ROWS.limitedDestination, line: `${HIDDEN.name} to [gcash]${gcash.name}`, marks: ['gcash'], hidden: true },
]

/** What each mark in `scope` is, in order: its bank, `cash`, or its network. */
const markKinds = (scope: Locator): Promise<string[]> =>
  marks(scope).evaluateAll((all) =>
    all.map((m) => m.getAttribute('data-bank') ?? (m.getAttribute('data-account-mark') === 'cash' ? 'cash' : m.getAttribute('data-card-network') ?? '?')),
  )

test.describe('Rows show the bank logo only', () => {
  for (const c of ROW_CASES) {
    test(`Rows show the bank logo only: ${c.key}`, async ({ page }) => {
      const api = await openTransactions(page, surfaces)
      const row = rowOf(page, c.row.id)
      await expect(row).toBeVisible()
      expect(await markKinds(row), 'the marks in the row, in order').toEqual(c.marks)
      for (const kind of c.marks) {
        if (kind === 'cash') await expectCash(row)
        else if (kind === 'visa') await expect(row.getByRole('img', { name: 'Visa', exact: true })).toHaveAttribute('data-card-network', 'visa')
        else await expectBank(row, kind as Bank)
      }
      expect(await accountLine(row), 'each mark sits just before its account name').toMatch(new RegExp(`^${escape(c.line)}\\b`))
      for (const tile of await row.locator('[data-account-mark]').all()) {
        const facts = await tileFacts(tile)
        expect({ width: facts.width, height: facts.height }, 'the row tile size').toEqual(META_TILE)
      }
      if (c.hidden) await expect(row).toContainText(HIDDEN.name)
      expect(api.detailIds(), 'no account detail request').toEqual([])
      expect(api.mock.requests().filter((r) => /\/accounts\/(null|undefined)/.test(r)), 'no request for a hidden side').toEqual([])
      await row.scrollIntoViewIfNeeded()
      await shot(page, `row-${c.key.replace(/[^a-z]+/g, '-')}`)
    })
  }

  test('Rows show the bank logo only: Due statement with a bank and a card network', async ({ page }) => {
    await openDue(page, surfaces)
    const row = await showStatement(page, metroCard.id)
    expect(await markKinds(row), 'exactly one mark, the bank logo').toEqual(['metrobank'])
    const logo = await expectBank(row, 'metrobank')
    await expect(row.locator(CARD_LOGO_ROOT), 'no network logo beside it').toHaveCount(0)
    await expectDueLogo(row, tileAround(logo))
    expect((await tileFacts(tileAround(logo))).height, 'the row tile').toBe(META_TILE.height)
    await shot(page, 'due-statement-bank-and-network')
  })

  test('Rows show the bank logo only: Due statement, network-only fallback', async ({ page }) => {
    await openDue(page, surfaces)
    const row = await showStatement(page, visaOnly.id)
    expect(await markKinds(row), 'the network logo alone').toEqual(['visa'])
    await expectDueLogo(row, row.locator(CARD_LOGO_ROOT))
    const banked = await showStatement(page, hsbcCard.id)
    expect(await markKinds(banked), 'a banked card with no network shows its bank logo').toEqual(['hsbc'])
    await shot(page, 'due-statement-network-only')
  })
})

// ─── AC3 ────────────────────────────────────────────────────────────────────────────────────────

test.describe('No mark without bank, network or cash', () => {
  test('No mark without bank, network or cash: Accounts card and account page', async ({ page }) => {
    await openAccounts(page, surfaces)
    for (const a of [payroll, plainCard]) {
      await expect(marks(cardOf(page, a.name)), `${a.name}'s card has no mark`).toHaveCount(0)
      await openFromList(page, a.name)
      await expect(marks(page.getByTestId('account-detail')), `${a.name}'s page has no mark`).toHaveCount(0)
      await backToList(page)
    }
    await expect(marks(page.locator('main')).first(), 'the page has marks to compare').toBeVisible()
    await shot(page, 'no-mark-accounts')
  })

  test('No mark without bank, network or cash: quick balances, rows and Due statements', async ({ page }) => {
    await openDashboard(page, surfaces)
    await expect(marks(tileOfId(page, payroll.id)), 'the payroll tile has no mark').toHaveCount(0)
    await expect(marks(tileOfId(page, bdoSavings.id)), 'the page has marks to compare').toHaveCount(1)
    await openTransactions(page, surfaces)
    await expect(marks(rowOf(page, ROWS.noBank.id)), 'no mark on the payroll row').toHaveCount(0)
    await expect(marks(rowOf(page, ROWS.plainCard.id)), 'no mark on the plain card row').toHaveCount(0)
    expect(await accountLine(rowOf(page, ROWS.noBank.id))).toContain(payroll.name)
    await openDue(page, surfaces)
    await expect(marks(await showStatement(page, plainCard.id)), 'no mark on the plain card statement').toHaveCount(0)
    await shot(page, 'no-mark-rows')
  })
})

test.describe('Out-of-scope surfaces stay free of bank logos and cash icons', () => {
  test('Out-of-scope surfaces stay free of bank logos and cash icons: account page list', async ({ page }) => {
    const world: World = { ...surfaces, transactions: [expense(9601, 'BDO teller deposit', bdoSavings.id), expense(9602, 'Sari-sari store', cash.id), ...Object.values(ROWS)] }
    await fake(page, world)
    // The account's own transaction list stays free of marks.
    // The tile of a cash account is its mark, so none stands beside its name.
    for (const [account, description, onTheTitle] of [[bdoSavings, 'BDO teller deposit', 1], [cash, 'Sari-sari store', 0]] as const) {
      await page.goto(`/accounts/${account.id}`)
      const list = page.getByTestId('account-transactions')
      await expect(list).toContainText(description, { timeout: READY_MS })
      await expect(list.locator(BANK_OR_CASH), `no mark in ${account.name}'s list`).toHaveCount(0)
      await expect(page.getByTestId('account-detail').locator(BANK_OR_CASH), 'the marks on the title line').toHaveCount(onTheTitle)
      await shot(page, `out-of-scope-account-list-${account.id}`)
    }
  })

  test('Out-of-scope surfaces stay free of bank logos and cash icons: actions modal, unsaved row and Scheduled', async ({ page }) => {
    const api = await openTransactions(page, surfaces)
    const row = rowOf(page, ROWS.bankToCash.id)
    await expect(row.locator(BANK_OR_CASH)).toHaveCount(2)
    // A click on a mark opens the row's actions once; the modal shows no mark.
    await row.locator('[data-account-mark]').first().click({ force: true })
    await expect(actionsModal(page)).toHaveCount(1)
    await expect(actionsModal(page)).toContainText('ATM withdrawal')
    await expect(actionsModal(page).locator(ANY_MARK), 'no mark in the actions modal').toHaveCount(0)
    await viewportShot(page, 'out-of-scope-actions-modal')
    await page.getByRole('button', { name: 'Close actions modal' }).click()
    await expect(actionsModal(page)).toHaveCount(0)

    // An unsaved row on a banked account stays plain.
    await addRoutes(page, [errorRoute('POST', '/transactions/', 422, 'The amount is over this account’s limit')])
    // The refusal comes after the form has closed, so it leaves a failed row (STU-1004).
    await slowReplies(page)
    await addButton(page).click()
    const form = page.locator('form').filter({ has: page.getByRole('button', { name: 'Add transaction', exact: true }) })
    await expect(form).toBeVisible()
    await form.locator('input[placeholder="Add notes about this transaction"]').fill('Refused card purchase')
    await chooseAccount(form, 'account_id', hsbcCard.name)
    await form.getByRole('button', { name: 'Expense', exact: true }).click()
    await form.locator('input[type="number"][placeholder="0.00"]').first().fill('777')
    await form.getByRole('button', { name: 'Add transaction', exact: true }).click()
    await expect(form).toBeHidden()
    const pending = page.locator('[data-testid="row"][data-state]').filter({ hasText: 'Refused card purchase' })
    await expect(pending).toHaveAttribute('data-state', 'failed')
    await expect(pending).toContainText(hsbcCard.name)
    await expect(pending.locator(BANK_OR_CASH), 'no mark on an unsaved row').toHaveCount(0)
    await shot(page, 'out-of-scope-pending-row')
    expect(api.mock.count('POST', '/transactions/')).toBe(1)

    // The Scheduled view's rows stay plain.
    await page.getByRole('group', { name: 'List view' }).getByRole('button', { name: 'Scheduled' }).click()
    const scheduled = page.getByTestId('scheduled-view')
    await expect(scheduled).toContainText(hsbcCard.name)
    await expect(scheduled.locator(BANK_OR_CASH), 'no mark in the Scheduled view').toHaveCount(0)
    await shot(page, 'out-of-scope-scheduled')
  })
})

// ─── AC4 ────────────────────────────────────────────────────────────────────────────────────────

const ALL_BANKS = BANKS.map((b, i) => acct({ id: 301 + i, name: `${b.name} test account`, account_type: 'savings', balance: 1000, bank: b.key }))

test.describe('All 18 bank logos render their pinned files', () => {
  test('All 18 bank logos render their pinned files: the manifest lists the 18 files and nothing else ships', async () => {
    const shipped = fs.readdirSync(path.join(FRONTEND, MODULE, 'logos')).sort()
    expect(shipped, 'the module ships exactly the 18 files').toEqual(BANKS.map((b) => b.file).sort())
    expect([...noticeEntries().keys()].sort(), 'NOTICE.md has one entry per file').toEqual(BANKS.map((b) => b.file).sort())
  })

  for (const [i, b] of BANKS.entries()) {
    test(`All 18 bank logos render their pinned files: ${b.key}`, async ({ page }) => {
      // The module's file: the manifest's shipped SHA-256 and the pin in the ticket.
      const bytes = fs.readFileSync(path.join(FRONTEND, MODULE, 'logos', b.file))
      const entry = noticeEntries().get(b.file) ?? ''
      const manifest = entry.match(/^- Shipped SHA-256: ([0-9a-f]{64})$/m)?.[1]
      expect(manifest, 'NOTICE.md records the shipped SHA-256').toBe(digest('sha256', bytes))
      expect(digest(PINNED[b.key].algorithm, bytes), `the shipped bytes match the pinned ${PINNED[b.key].algorithm}`).toBe(PINNED[b.key].value)

      await openAccounts(page, { accounts: [payroll, ...ALL_BANKS] })
      const logo = await expectBank(cardOf(page, ALL_BANKS[i].name), b.key)
      const drawn = await logo.evaluate(async (el) => {
        const img = el as HTMLImageElement
        await img.decode()
        const tile = img.closest('[data-account-mark]')
        if (!tile) throw new Error('no tile')
        const r = img.getBoundingClientRect()
        const t = tile.getBoundingClientRect()
        const ts = getComputedStyle(tile)
        const border = parseFloat(ts.borderLeftWidth)
        return {
          src: img.currentSrc,
          complete: img.complete,
          natural: { width: img.naturalWidth, height: img.naturalHeight },
          box: { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height },
          inner: { left: t.left + border, top: t.top + border, right: t.right - border, bottom: t.bottom - border },
          fit: getComputedStyle(img).objectFit,
        }
      })
      // The source is this key's own asset, served with the pinned bytes.
      expect(path.basename(new URL(drawn.src).pathname), 'the image is the key\'s file').toMatch(new RegExp(`^${escape(b.file.replace(/\.\w+$/, ''))}-[\\w-]+\\.${b.file.split('.').pop()}$`))
      const served = await page.request.get(drawn.src)
      expect(served.status()).toBe(200)
      expect(digest('sha256', await served.body()), 'the served bytes are the shipped file').toBe(digest('sha256', bytes))
      // Decoded, with a size of its own, in the shape its file gives.
      expect(drawn.complete, 'decoded').toBe(true)
      expect(drawn.natural.width, 'a non-zero natural width').toBeGreaterThan(0)
      expect(drawn.natural.height, 'a non-zero natural height').toBeGreaterThan(0)
      // The browser rounds the natural size to whole pixels: the shape matches the file's to within that rounding.
      const ratio = intrinsicRatio(b.file)
      expect(Math.abs(drawn.natural.width - drawn.natural.height * ratio), `the natural shape is the file's (${ratio})`).toBeLessThanOrEqual(0.5 + 0.5 * ratio)
      // Contained in the tile, its shape kept: the image box lies inside the tile's border, and the artwork is fitted
      // whole into it (`contain`), so the drawn artwork keeps that shape.
      expect(drawn.fit, 'the artwork is contained, its shape kept').toBe('contain')
      expect(drawn.box.left, 'inside the tile (left)').toBeGreaterThanOrEqual(drawn.inner.left - 0.5)
      expect(drawn.box.top, 'inside the tile (top)').toBeGreaterThanOrEqual(drawn.inner.top - 0.5)
      expect(drawn.box.right, 'inside the tile (right)').toBeLessThanOrEqual(drawn.inner.right + 0.5)
      expect(drawn.box.bottom, 'inside the tile (bottom)').toBeLessThanOrEqual(drawn.inner.bottom + 0.5)
      const scale = Math.min(drawn.box.width / drawn.natural.width, drawn.box.height / drawn.natural.height)
      expect(drawn.natural.width * scale, 'the drawn artwork fits the width').toBeLessThanOrEqual(drawn.box.width + 0.01)
      expect(drawn.natural.height * scale, 'the drawn artwork fits the height').toBeLessThanOrEqual(drawn.box.height + 0.01)
      await cardOf(page, ALL_BANKS[i].name).scrollIntoViewIfNeeded()
      await viewportShot(page, `logo-${b.key}`)
    })
  }
})

// ─── AC5 ────────────────────────────────────────────────────────────────────────────────────────

const accountForm = (page: Page): Locator => page.locator('form').filter({ has: page.getByPlaceholder('Enter account name') })
const bankSelect = (page: Page): Locator => accountForm(page).getByLabel('Bank', { exact: true })
const typeSelect = (page: Page): Locator => accountForm(page).locator('#account-form-type')
const networkSelect = (page: Page): Locator => accountForm(page).getByLabel('Card network')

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
  await typeSelect(page).selectOption(type)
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

const NON_CASH = ['checking', 'savings', 'credit', 'e_wallet', 'loan'] as const
const OPTIONS = ['=None', ...BANKS.map((b) => `${b.key}=${b.name}`)]
const optionsOf = (select: Locator): Promise<string[]> =>
  select.locator('option').evaluateAll((els) => els.map((e) => `${(e as HTMLOptionElement).value}=${e.textContent}`))

test.describe('Bank form', () => {
  test('Bank options are ordered and optional for every non-cash type', async ({ page }) => {
    const api = await openAccounts(page, { accounts: base })
    // The loan, created fifth (id 705), has its schedule asked for once listed; it has none yet.
    await addRoutes(page, [errorRoute('GET', `/accounts/${700 + NON_CASH.indexOf('loan') + 1}/loan-schedule`, 404, 'No loan schedule')])
    for (const type of NON_CASH) {
      await startCreate(page, `Blank bank ${type}`, type)
      await expect(bankSelect(page), `a Bank select for ${type}`).toBeVisible()
      await expect(bankSelect(page), 'empty by default').toHaveValue('')
      expect(await optionsOf(bankSelect(page)), `the options for ${type}`).toEqual(OPTIONS)
      if (type === 'checking') await viewportShot(page, 'form-bank-options')
      await submit(page, 'Create account')
      expect(api.posted().at(-1), `the ${type} was created`).toMatchObject({ account_type: type, name: `Blank bank ${type}` })
      expect(api.posted().at(-1), 'a blank bank is not sent').not.toHaveProperty('bank')
    }
    expect(api.createdIds(), 'every type saved with the field empty').toHaveLength(NON_CASH.length)
  })

  test('Bank can be set, changed and cleared', async ({ page }) => {
    const api = await openAccounts(page, { accounts: base })
    const NAME = 'BPI Maxi-Saver'
    await startCreate(page, NAME, 'savings')
    await bankSelect(page).selectOption({ label: 'BPI' })
    await viewportShot(page, 'form-bank-picked')
    await submit(page, 'Create account')
    expect(api.posted().at(-1), 'the create sends the selected key').toMatchObject({ account_type: 'savings', bank: 'bpi' })

    await reload(page)
    await expectBank(cardOf(page, NAME), 'bpi')
    await startEdit(page, NAME)
    await expect(bankSelect(page), 'prefilled on edit').toHaveValue('bpi')
    await bankSelect(page).selectOption({ label: 'Maya' })
    await submit(page, 'Update account')
    const [id] = api.createdIds()
    expect(api.put(id).at(-1), 'the change sends the new bank').toMatchObject({ bank: 'maya' })

    await reload(page)
    await expectBank(cardOf(page, NAME), 'maya')
    await startEdit(page, NAME)
    await expect(bankSelect(page), 'the changed bank is prefilled').toHaveValue('maya')
    await bankSelect(page).selectOption({ label: 'None' })
    await submit(page, 'Update account')
    expect(api.put(id).at(-1), 'clearing sends null').toHaveProperty('bank', null)

    await reload(page)
    await expect(cardOf(page, NAME).locator(BANK_OR_CASH), 'no logo once cleared').toHaveCount(0)
    await startEdit(page, NAME)
    await expect(bankSelect(page), 'the cleared value stays cleared').toHaveValue('')
    await viewportShot(page, 'form-bank-cleared')
  })

  test('Bank is absent for cash', async ({ page }) => {
    const api = await openAccounts(page, { accounts: base })
    // A bank picked, then the type switched to cash: the field goes and the payload omits it.
    await startCreate(page, 'Wallet envelope', 'checking')
    await bankSelect(page).selectOption({ label: 'BDO' })
    await typeSelect(page).selectOption('cash')
    await expect(bankSelect(page), 'no Bank select for cash').toHaveCount(0)
    await viewportShot(page, 'form-cash-no-bank')
    await submit(page, 'Create account')
    expect(api.posted().at(-1)).toMatchObject({ account_type: 'cash' })
    expect(api.posted().at(-1), 'a cash create omits bank').not.toHaveProperty('bank')

    // An existing banked savings account changed to cash: the field goes, the update omits bank, and it saves as cash.
    await startEdit(page, bdoSavings.name)
    await expect(bankSelect(page)).toHaveValue('bdo')
    await typeSelect(page).selectOption('cash')
    await expect(bankSelect(page), 'the field hides on the switch').toHaveCount(0)
    await submit(page, 'Update account')
    expect(api.put(bdoSavings.id).at(-1)).toMatchObject({ account_type: 'cash' })
    expect(api.put(bdoSavings.id).at(-1), 'the update omits bank').not.toHaveProperty('bank')

    await reload(page)
    expect(api.stored(bdoSavings.id), 'stored as cash with no bank').toMatchObject({ account_type: 'cash', bank: null })
    await expect(cardOf(page, bdoSavings.name).getByTestId('account-type-tile').locator('svg[data-icon="cash"]'), 'the cash icon').toHaveCount(1)
    await expect(cardOf(page, bdoSavings.name).locator('img[data-bank]'), 'no bank logo after reload').toHaveCount(0)
    await startEdit(page, bdoSavings.name)
    await expect(typeSelect(page)).toHaveValue('cash')
    await expect(bankSelect(page)).toHaveCount(0)
    await shot(page, 'form-saved-as-cash')
  })

  test('Bank and card network save independently on a credit card', async ({ page }) => {
    const api = await openAccounts(page, { accounts: base })
    const id = metroCard.id
    const check = async (bank: Bank | null, network: string | null) => {
      await reload(page)
      const stored = api.stored(id)
      expect(stored?.bank ?? null, 'the stored bank').toBe(bank)
      expect(stored?.card_network ?? null, 'the stored network').toBe(network)
      await startEdit(page, metroCard.name)
      await showCreditDetails(page)
      await expect(bankSelect(page), 'the Bank after reload').toHaveValue(bank ?? '')
      await expect(networkSelect(page), 'the Card network after reload').toHaveValue(network ?? '')
    }
    // Changing, then clearing, Bank keeps Card network.
    await startEdit(page, metroCard.name)
    await bankSelect(page).selectOption({ label: 'BDO' })
    await submit(page, 'Update account')
    expect(api.put(id).at(-1), 'changing Bank sends bank only').toEqual(expect.objectContaining({ bank: 'bdo' }))
    expect(api.put(id).at(-1)).not.toHaveProperty('card_network')
    await check('bdo', 'mastercard')
    await bankSelect(page).selectOption({ label: 'None' })
    await submit(page, 'Update account')
    expect(api.put(id).at(-1), 'clearing Bank sends null').toHaveProperty('bank', null)
    expect(api.put(id).at(-1)).not.toHaveProperty('card_network')
    await check(null, 'mastercard')
    // With a bank set again, changing, then clearing, Card network keeps Bank.
    await bankSelect(page).selectOption({ label: 'Security Bank' })
    await submit(page, 'Update account')
    await check('security_bank', 'mastercard')
    await networkSelect(page).selectOption({ label: 'Visa' })
    await submit(page, 'Update account')
    expect(api.put(id).at(-1), 'changing Card network sends the network only').toHaveProperty('card_network', 'visa')
    expect(api.put(id).at(-1)).not.toHaveProperty('bank')
    await check('security_bank', 'visa')
    await networkSelect(page).selectOption({ label: 'None' })
    await submit(page, 'Update account')
    expect(api.put(id).at(-1), 'clearing Card network sends null').toHaveProperty('card_network', null)
    expect(api.put(id).at(-1)).not.toHaveProperty('bank')
    await check('security_bank', null)
    await viewportShot(page, 'form-bank-and-network')
  })

  test('A rejected Bank update keeps the draft and preserves the saved bank', async ({ page }) => {
    const api = await openAccounts(page, { accounts: base })
    await startEdit(page, bdoSavings.name)
    await bankSelect(page).selectOption({ label: 'BPI' })
    api.refuseNextPut(bdoSavings.id)
    await accountForm(page).getByRole('button', { name: 'Update account', exact: true }).click()
    await expect.poll(() => api.put(bdoSavings.id).length, { message: 'the update went out' }).toBe(1)
    expect(api.put(bdoSavings.id).at(-1), 'it sent the selected bank').toMatchObject({ bank: 'bpi' })
    await expect(accountForm(page), 'the form stays open').toBeVisible()
    await expect(page.getByTestId('account-save-error'), 'the existing save error').toHaveText('The bank could not be saved.')
    await expect(bankSelect(page), 'the selected bank is kept for a retry').toHaveValue('bpi')
    await viewportShot(page, 'form-bank-rejected')
    await reload(page)
    await expectBank(cardOf(page, bdoSavings.name), 'bdo')
    expect(api.stored(bdoSavings.id)?.bank, 'the saved bank is unchanged').toBe('bdo')
  })
})

// ─── AC6 ────────────────────────────────────────────────────────────────────────────────────────

/** A banked card the loaded lists leave out: past a page's first 100. */
const farCard = card({ id: 120, name: 'EastWest Platinum Visa', bank: 'eastwest', card_network: 'visa' })
/** A banked savings account no list holds. */
const farSavings = acct({ id: 121, name: 'Tonik Time Deposit', account_type: 'savings', balance: 50000, bank: 'tonik' })
/** A hundred savings accounts listed ahead of `farCard`. */
const fillers = Array.from({ length: 100 }, (_, i) => acct({ id: 1001 + i, name: `Envelope ${i + 1}`, account_type: 'savings', balance: 0 }))

test.describe('Unlisted accounts keep their bank logo', () => {
  test('Unlisted accounts keep their bank logo: rows beyond the first 100 share one lookup, and so does a Due row', async ({ page }) => {
    const world: World = {
      accounts: [...base, ...fillers, farCard],
      transactions: [expense(9701, 'EastWest groceries', farCard.id), expense(9702, 'EastWest pharmacy', farCard.id)],
      statements: [statementOf(farCard)],
    }
    const api = await openTransactions(page, world)
    for (const id of [9701, 9702]) {
      await expectBank(rowOf(page, id), 'eastwest')
      expect(await accountLine(rowOf(page, id))).toMatch(new RegExp(`^\\[eastwest\\]${escape(farCard.name)}\\b`))
    }
    await page.waitForLoadState('networkidle')
    expect(api.detailIds(), 'only the unlisted card is looked up').toEqual([farCard.id])
    expect(api.detailGets(farCard.id), 'the rows share one lookup').toBe(1)

    // STU-993: the Due row is on Plans, a page of its own.
    const plans = await openDue(page, world)
    const statement = await showStatement(page, farCard.id)
    expect(await markKinds(statement), 'the Due row shows the bank logo').toEqual(['eastwest'])
    await page.waitForLoadState('networkidle')
    expect(plans.detailIds(), 'only the unlisted card is looked up').toEqual([farCard.id])
    expect(plans.detailGets(farCard.id), 'looked up once').toBe(1)
    await shot(page, 'unlisted-rows-and-due')
  })

  test('Unlisted accounts keep their bank logo: a pinned savings tile outside the account list', async ({ page }) => {
    const api = await openDashboard(page, { ...surfaces, accounts: [...base, farSavings], unlisted: [farSavings.id], tiles: [...surfaces.tiles ?? [], tileOf(farSavings)] })
    const tile = tileOfId(page, farSavings.id)
    const logo = await expectBank(tile, 'tonik')
    await expectUnder(tileAround(logo), tile.getByTestId('quick-balance-name'), tile.locator('[data-account-name-line]'))
    expect(api.detailIds(), 'only the unlisted account is looked up').toEqual([farSavings.id])
    expect(api.detailGets(farSavings.id), 'looked up once').toBe(1)
    await shot(page, 'unlisted-savings-tile')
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

test.describe('Bank logos disappear when refreshed account access ends', () => {
  for (const status of [404, 403]) {
    test(`Bank logos disappear when refreshed account access ends: rows, detail answers ${status}`, async ({ page }) => {
      const groceries = 'EastWest groceries'
      const row = expense(9801, groceries, farCard.id)
      const world: World = { accounts: [...base, farCard], unlisted: [farCard.id], transactions: [row], statements: [statementOf(farCard)] }
      const api = await openTransactions(page, world)
      await expectBank(rowOf(page, row.id), 'eastwest')
      expect(api.detailGets(farCard.id)).toBe(1)

      const refused = await refuseDetail(page, farCard.id, status)
      // A save refreshes the lists.
      await addRoutes(page, [apiRoute('PUT', `/transactions/${row.id}`, { ...row, is_posted: false })])
      await rowOf(page, row.id).getByText(groceries).click()
      await actionsModal(page).getByRole('button', { name: 'Mark as not posted', exact: true }).click()
      await expect.poll(() => api.mock.count('PUT', `/transactions/${row.id}`), { message: 'the save went out' }).toBe(1)
      await expect.poll(refused, { message: 'the account is asked for again after the refresh' }).toBe(1)
      await page.getByRole('button', { name: 'Close actions modal' }).click()
      await page.waitForLoadState('networkidle')

      await expect(rowOf(page, row.id)).toContainText(groceries)
      await expect(marks(rowOf(page, row.id)), 'the row shows no mark').toHaveCount(0)
      expect(refused(), 'one lookup for the refresh').toBe(1)
      await shot(page, `access-ended-rows-${status}`)
    })

    test(`Bank logos disappear when refreshed account access ends: Due row, detail answers ${status}`, async ({ page }) => {
      const waiting: FullTransaction = { ...expense(9811, 'EastWest parking', farCard.id), is_posted: false, permissions: { ...template.permissions, can_edit: false, can_delete: false, can_post: true } }
      const api = await openDue(page, { accounts: [...base, farCard], unlisted: [farCard.id], statements: [statementOf(farCard)], unposted: [waiting] })
      await addRoutes(page, [apiRoute('PUT', `/transactions/${waiting.id}`, { ...waiting, is_posted: true })])
      await expectBank(await showStatement(page, farCard.id), 'eastwest')
      expect(api.detailGets(farCard.id)).toBe(1)

      const refused = await refuseDetail(page, farCard.id, status)
      // A save refreshes the list.
      await filterDue(page, 'not-posted')
      await page.getByTestId('due-panel-not-posted').getByTestId('due-mark-posted').click()
      await expect.poll(() => api.mock.count('PUT', '/transactions/9811'), { message: 'the save went out' }).toBe(1)
      await expect.poll(refused, { message: 'the account is asked for again after the refresh' }).toBe(1)
      await page.waitForLoadState('networkidle')
      await filterDue(page, 'due')
      await expect(marks(await showStatement(page, farCard.id)), 'the Due row shows no mark').toHaveCount(0)
      expect(refused(), 'one lookup for the refresh').toBe(1)
      await shot(page, `access-ended-due-${status}`)
    })

    test(`Bank logos disappear when refreshed account access ends: pinned savings tile, detail answers ${status}`, async ({ page }) => {
      const api = await openDashboard(page, { ...surfaces, accounts: [...base, farSavings], unlisted: [farSavings.id], tiles: [tileOf(farSavings), tileOf(payroll)] })
      const tile = tileOfId(page, farSavings.id)
      await expectBank(tile, 'tonik')
      expect(api.detailGets(farSavings.id)).toBe(1)

      const refused = await refuseDetail(page, farSavings.id, status)
      // A refetch on focus answers the tiles again: the account is asked for again, once.
      const reads = api.mock.count('GET', '/dashboard/quick-balances')
      await page.evaluate(() => window.dispatchEvent(new Event('focus')))
      await expect.poll(() => api.mock.count('GET', '/dashboard/quick-balances'), { message: 'the tiles answered again' }).toBe(reads + 1)
      await expect.poll(refused, { message: 'the account is asked for again' }).toBe(1)
      await page.waitForLoadState('networkidle')

      await expect(tile.getByTestId('quick-balance-name')).toHaveText(farSavings.name)
      await expect(marks(tile), 'the tile shows no mark').toHaveCount(0)
      expect(refused(), 'one lookup for the answer').toBe(1)
      await shot(page, `access-ended-tile-${status}`)
    })
  }
})

test.describe('Quick-balance tiles follow the refreshed tile', () => {
  test("Quick-balance tiles follow the refreshed tile: its own type decides the cash mark and the network logo", async ({ page }) => {
    const api = await openDashboard(page, { ...surfaces, tiles: [tileOf(bdoSavings), tileOf(metroCard)] })
    const savingsTile = tileOfId(page, bdoSavings.id)
    const cardTile = tileOfId(page, metroCard.id)
    await expectBank(savingsTile, 'bdo')
    await expectBank(cardTile, 'metrobank')
    await expect(cardTile.getByRole('img', { name: 'Mastercard', exact: true }), 'the card tile shows its network').toHaveCount(1)

    // The refreshed tiles carry new types; the account list still holds the old ones.
    await addRoutes(page, [
      apiRoute('GET', '/dashboard/quick-balances', {
        pinned: true,
        max_tiles: 6,
        tiles: [{ ...tileOf(bdoSavings), account_type: 'cash' }, { ...tileOf(metroCard), account_type: 'savings', balance: 2500 }],
      }),
    ])
    const reads = api.mock.count('GET', '/dashboard/quick-balances')
    await page.evaluate(() => window.dispatchEvent(new Event('focus')))
    await expect.poll(() => api.mock.count('GET', '/dashboard/quick-balances'), { message: 'the tiles answered again' }).toBe(reads + 1)
    await expect(savingsTile).toHaveAttribute('data-type', 'cash')
    await expect(cardTile).toHaveAttribute('data-type', 'savings')
    await page.waitForLoadState('networkidle')

    expect(await markKinds(savingsTile), 'a tile now cash shows no bank logo').toEqual([])
    await expect(savingsTile.getByTestId('account-type-tile').locator('svg[data-icon="cash"]'), 'and the cash icon').toHaveCount(1)
    expect(await markKinds(cardTile), 'a tile no longer credit keeps its bank logo and drops the network logo').toEqual(['metrobank'])
    await expect(cardTile.locator(CARD_LOGO_ROOT), 'no stale network logo').toHaveCount(0)
    await shot(page, 'tile-type-refresh')
  })
})

// ─── STU-816 ────────────────────────────────────────────────────────────────────────────────────

/** What a quick-balance tile shows apart from its logos: its name, its figures and where it links. */
const tileIdentity = async (tile: Locator): Promise<{ name: string; figures: string; href: string | null }> => ({
  name: await tile.getByTestId('quick-balance-name').innerText(),
  figures: await tile.getByTestId('quick-balance-figures').innerText(),
  href: await tile.getAttribute('href'),
})

/** A pinned account whose bank (and a card's network) changes or is cleared, and the marks its tile shows before and after. */
interface RefreshCase {
  key: string
  account: Account
  changed: Pick<Account, 'bank' | 'card_network'>
  before: string[]
  after: string[]
}

const LISTED_CASES: RefreshCase[] = [
  { key: 'pinned savings, changed', account: bdoSavings, changed: { bank: 'bpi' }, before: ['bdo'], after: ['bpi'] },
  { key: 'pinned savings, cleared', account: bdoSavings, changed: { bank: null }, before: ['bdo'], after: [] },
  { key: 'pinned card, changed', account: metroCard, changed: { bank: 'bpi', card_network: 'visa' }, before: ['metrobank', 'mastercard'], after: ['bpi', 'visa'] },
  { key: 'pinned card, cleared', account: metroCard, changed: { bank: null, card_network: null }, before: ['metrobank', 'mastercard'], after: [] },
]

const slug = (s: string): string => s.replace(/[^a-z0-9]+/gi, '-').toLowerCase()

test.describe('Focus refresh updates logos for listed quick-balance accounts', () => {
  for (const c of LISTED_CASES) {
    test(`Focus refresh updates logos for listed quick-balance accounts: ${c.key}`, async ({ page }) => {
      const api = await openDashboard(page, { ...surfaces, tiles: [tileOf(c.account), tileOf(payroll)] })
      const tile = tileOfId(page, c.account.id)
      expect(await markKinds(tile), 'the logos at page load').toEqual(c.before)
      const identity = await tileIdentity(tile)
      const companion = tileOfId(page, payroll.id).getByTestId('quick-balance-figures')
      await expect(companion, 'the companion tile starts at another balance').not.toContainText('73,456')

      // The account is edited elsewhere. The tiles answer again on focus: the account's tile unchanged, the companion
      // tile at a new balance, so the refreshed answer shows on the page.
      api.set({ ...c.account, ...c.changed })
      await addRoutes(page, [apiRoute('GET', '/dashboard/quick-balances', { pinned: true, max_tiles: 6, tiles: [tileOf(c.account), { ...tileOf(payroll), balance: 73456 }] })])
      const reads = api.mock.count('GET', '/dashboard/quick-balances')
      await page.evaluate(() => window.dispatchEvent(new Event('focus')))
      await expect.poll(() => api.mock.count('GET', '/dashboard/quick-balances'), { message: 'the tiles answered again' }).toBe(reads + 1)
      await expect(companion, 'the refreshed tiles are shown').toContainText('73,456')
      await expect.poll(() => markKinds(tile), { message: "the tile shows the account's current logos" }).toEqual(c.after)
      if (c.changed.bank) await expectBank(tile, c.changed.bank)
      if (c.changed.card_network) await expect(tile.locator(`${CARD_LOGO_ROOT}[data-card-network="${c.changed.card_network}"]`)).toBeVisible()

      expect(await tileIdentity(tile), 'the name, figures and link stay the same').toEqual(identity)
      expect(api.detailIds(), 'a listed account is never looked up').toEqual([])
      await shot(page, `focus-refresh-listed-${slug(c.key)}`)
    })
  }
})

/** Each `GET /accounts/{id}` held until the test releases it. */
interface HeldDetail {
  /** How many requests have arrived. */
  arrived: () => number
  /** The `n`th request to arrive, counting from 1. */
  request: (n: number) => Request
  /** Answers the `n`th request: with the account as stored when it arrived, or with `status`. */
  release: (n: number, status?: number) => void
}

/** Holds every `GET /accounts/{id}` for `id`; each answers only when released, with the account as stored on arrival. */
async function holdDetail(page: Page, api: Api, id: number): Promise<HeldDetail> {
  const held: { request: Request; release: (status: number | undefined) => void }[] = []
  await page.route(
    (url) => url.pathname === `/api/v1/accounts/${id}`,
    async (route) => {
      if (route.request().method() !== 'GET') return route.fallback()
      const snapshot = JSON.stringify(api.stored(id))
      const status = await new Promise<number | undefined>((resolve) => held.push({ request: route.request(), release: resolve }))
      if (status !== undefined) return route.fulfill({ status, contentType: 'application/json', body: JSON.stringify({ detail: 'Server error' }) })
      return route.fulfill({ status: 200, contentType: 'application/json', body: snapshot })
    },
  )
  return {
    arrived: () => held.length,
    request: (n) => held[n - 1].request,
    release: (n, status) => held[n - 1].release(status),
  }
}

/** The page-side record of a tile's `data-bank` and `data-card-network` values, kept on `window` while a test watches. */
type MarkWatch = Window & { stu816Watch?: { stop: () => string[][] } }

/** Records the tile's bank and network values on every change to the page, from now until `stopWatching`. */
async function watchMarks(page: Page, id: number): Promise<void> {
  await page.evaluate((selector) => {
    const seen: string[][] = []
    const record = (): void => {
      const tile = document.querySelector(selector)
      seen.push(
        tile === null
          ? ['(no tile)']
          : [...tile.querySelectorAll('[data-bank], [data-card-network]')].map((m) => m.getAttribute('data-bank') ?? m.getAttribute('data-card-network') ?? '?'),
      )
    }
    record()
    const observer = new MutationObserver(record)
    observer.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['data-bank', 'data-card-network'] })
    ;(window as MarkWatch).stu816Watch = {
      stop: () => {
        observer.disconnect()
        record()
        return seen
      },
    }
  }, `[data-testid="quick-balance-tile"][data-account-id="${id}"]`)
}

/** Stops `watchMarks` and returns every set of values it recorded. */
const stopWatching = (page: Page): Promise<string[][]> => page.evaluate(() => (window as MarkWatch).stu816Watch?.stop() ?? [['(not watching)']])

/** One frame after the next: the page has handled what had already arrived. */
const nextFrames = (page: Page): Promise<void> =>
  page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))

/** An unlisted pinned account whose lookup is pending at the refresh; the new lookup succeeds or fails with `status`. */
interface PendingCase extends Omit<RefreshCase, 'before'> {
  status?: number
}

const PENDING_CASES: PendingCase[] = [
  { key: 'pinned savings, success', account: farSavings, changed: { bank: 'bpi' }, after: ['bpi'] },
  { key: 'pinned savings, failure', account: farSavings, changed: { bank: 'bpi' }, status: 500, after: [] },
  { key: 'pinned card, success', account: farCard, changed: { bank: 'bpi', card_network: 'mastercard' }, after: ['bpi', 'mastercard'] },
  { key: 'pinned card, failure', account: farCard, changed: { bank: 'bpi', card_network: 'mastercard' }, status: 500, after: [] },
]

test.describe('Focus refresh supersedes a pending quick-balance account lookup', () => {
  for (const c of PENDING_CASES) {
    test(`Focus refresh supersedes a pending quick-balance account lookup: ${c.key}`, async ({ page }) => {
      const old: string[] = [c.account.bank, c.account.card_network].filter((v): v is NonNullable<typeof v> => v != null)
      const api = await fake(page, { ...surfaces, accounts: [...base, c.account], unlisted: [c.account.id], tiles: [tileOf(c.account), tileOf(payroll)] })
      const held = await holdDetail(page, api, c.account.id)
      await page.goto('/')
      const tile = tileOfId(page, c.account.id)
      await expect(tile).toBeVisible({ timeout: READY_MS })
      await expect.poll(held.arrived, { message: 'the first lookup reached the hold' }).toBe(1)

      // The account is edited elsewhere. The refreshed tiles carry a new balance, so their answer shows on the page.
      api.set({ ...c.account, ...c.changed })
      const balance = c.account.balance < 0 ? -61234 : 61234
      await addRoutes(page, [apiRoute('GET', '/dashboard/quick-balances', { pinned: true, max_tiles: 6, tiles: [{ ...tileOf(c.account), balance }, tileOf(payroll)] })])
      const reads = api.mock.count('GET', '/dashboard/quick-balances')
      await page.evaluate(() => window.dispatchEvent(new Event('focus')))
      await expect.poll(() => api.mock.count('GET', '/dashboard/quick-balances'), { message: 'the tiles answered again' }).toBe(reads + 1)
      await expect(tile.getByTestId('quick-balance-figures'), 'the refreshed tiles are shown').toContainText('61,234')

      // From here on, every logo the tile shows is recorded. The first lookup answers with the account as it was.
      await watchMarks(page, c.account.id)
      held.release(1)
      await expect.poll(held.arrived, { message: 'the account is asked for again' }).toBe(2)
      const answered = page.waitForResponse((response) => response.request() === held.request(2))
      held.release(2, c.status)
      await answered
      if (c.status === undefined) {
        await expect.poll(() => markKinds(tile), { message: "the new lookup supplies the account's current logos" }).toEqual(c.after)
      } else {
        await expect(tile, 'the tile stays after the failed lookup').toBeVisible()
        await nextFrames(page)
        await expect.poll(() => markKinds(tile), { message: 'neither logo after the failed lookup' }).toEqual([])
      }
      const seen = await stopWatching(page)
      await page.waitForLoadState('networkidle')

      expect(held.arrived(), 'exactly one new detail request').toBe(2)
      expect(seen.flat().filter((v) => old.includes(v)), 'the earlier answer never supplies a logo').toEqual([])
      expect(seen.flat(), 'the tile stays on the page throughout').not.toContain('(no tile)')
      expect(await markKinds(tile)).toEqual(c.after)
      await expect(tile.getByTestId('quick-balance-name')).toHaveText(c.account.name)
      await shot(page, `focus-refresh-pending-${slug(c.key)}`)
    })
  }
})

/** Each `GET /accounts/?is_active=true&limit=1000` held until the test releases it. */
interface HeldList {
  /** How many requests have arrived. */
  arrived: () => number
  /** Answers the `n`th request, counting from 1, with the listed accounts as stored when it arrived. */
  release: (n: number) => void
}

/** Holds every read of the active account list from now on; each answers only when released, as stored on arrival. */
async function holdList(page: Page, api: Api, ids: number[]): Promise<HeldList> {
  const held: (() => void)[] = []
  await page.route(
    (url) => url.pathname === '/api/v1/accounts/' && url.searchParams.get('is_active') === 'true' && url.searchParams.get('limit') === '1000',
    async (route) => {
      if (route.request().method() !== 'GET') return route.fallback()
      const items = ids.map((id) => api.stored(id)).filter((a): a is Account => a !== undefined && a.is_active === true)
      const body: PaginatedResponse<Account> = { items, total: items.length, has_more: false }
      await new Promise<void>((resolve) => held.push(resolve))
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) })
    },
  )
  return { arrived: () => held.length, release: (n) => held[n - 1]() }
}

test.describe('Focus refresh during a pending account list read', () => {
  test('Focus refresh during a pending account list read reads the list once more', async ({ page }) => {
    const api = await openDashboard(page, { ...surfaces, tiles: [tileOf(bdoSavings), tileOf(payroll)] })
    const tile = tileOfId(page, bdoSavings.id)
    expect(await markKinds(tile), 'the logos at page load').toEqual(['bdo'])
    const held = await holdList(page, api, base.map((a) => a.id))
    const tiles = (): number => api.mock.count('GET', '/dashboard/quick-balances')
    const reads = tiles()

    // The first focus reads the list again; that read takes the account as it was, then waits. The refreshed tiles carry
    // a new balance: once it shows, the store has their answer, and the next focus asks for them again.
    await addRoutes(page, [apiRoute('GET', '/dashboard/quick-balances', { pinned: true, max_tiles: 6, tiles: [{ ...tileOf(bdoSavings), balance: 61234 }, tileOf(payroll)] })])
    await page.evaluate(() => window.dispatchEvent(new Event('focus')))
    await expect.poll(held.arrived, { message: 'the first focus read the list' }).toBe(1)
    await expect(tile.getByTestId('quick-balance-figures'), 'the refreshed tiles are shown').toContainText('61,234')

    // The account is edited elsewhere, and a second focus arrives while the first list read is still out.
    api.set({ ...bdoSavings, bank: 'bpi' })
    await page.evaluate(() => window.dispatchEvent(new Event('focus')))
    await expect.poll(tiles, { message: 'the second focus read the tiles again' }).toBe(reads + 2)

    held.release(1)
    await expect.poll(held.arrived, { message: 'the list is read once more after the first read settles' }).toBe(2)
    held.release(2)
    await expect.poll(() => markKinds(tile), { message: "the tile shows the account's current logo" }).toEqual(['bpi'])
    await page.waitForLoadState('networkidle')
    expect(held.arrived(), 'exactly one more list read').toBe(2)
    expect(api.detailIds(), 'a listed account is never looked up').toEqual([])
  })
})

/** The page-side gate on animation frames, kept on `window`: while held, each frame's callbacks wait for `release`. */
type FrameGate = Window & { stu816Frames?: { hold: () => void; release: () => void } }

/**
 * Lets the test hold the page's animation frames. The store tells the page of an API answer on the next frame, so
 * while frames are held the store has the answer and the page has not rendered it.
 */
async function gateFrames(page: Page): Promise<{ hold: () => Promise<void>; release: () => Promise<void> }> {
  await page.addInitScript(() => {
    const native = window.requestAnimationFrame.bind(window)
    let waiting: FrameRequestCallback[] | undefined
    window.requestAnimationFrame = (callback) => {
      if (waiting === undefined) return native(callback)
      waiting.push(callback)
      return 0
    }
    ;(window as FrameGate).stu816Frames = {
      hold: () => void (waiting ??= []),
      release: () => {
        const all = waiting ?? []
        waiting = undefined
        for (const callback of all) native(callback)
      },
    }
  })
  return {
    hold: () => page.evaluate(() => (window as FrameGate).stu816Frames?.hold()),
    release: () => page.evaluate(() => (window as FrameGate).stu816Frames?.release()),
  }
}

/** Holds every `GET /dashboard/quick-balances` from now on; each answers `body` only when released. */
async function holdTiles(page: Page, body: unknown): Promise<{ arrived: () => number; request: (n: number) => Request; release: (n: number) => void }> {
  const held: { request: Request; release: () => void }[] = []
  await page.route(
    (url) => url.pathname === '/api/v1/dashboard/quick-balances',
    async (route) => {
      if (route.request().method() !== 'GET') return route.fallback()
      await new Promise<void>((resolve) => held.push({ request: route.request(), release: resolve }))
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) })
    },
  )
  return { arrived: () => held.length, request: (n) => held[n - 1].request, release: (n) => held[n - 1].release() }
}

/** Waits `ms` on the page's clock, without an animation frame. */
const settle = (page: Page, ms = 150): Promise<void> => page.evaluate((wait) => new Promise<void>((resolve) => setTimeout(resolve, wait)), ms)

/** The app's store, kept on `window` by a stand-in for the Redux devtools, which `configureStore` composes through. */
interface AppStore {
  dispatch: (action: { type: string; payload?: unknown }) => unknown
}
type StoreWatch = Window & {
  __REDUX_DEVTOOLS_EXTENSION_COMPOSE__?: (...args: unknown[]) => unknown
  stu816Store?: AppStore
}
type Enhancer = (next: unknown) => unknown

/** Keeps the app's store on `window`, and returns a way to invalidate its cache tags as a save does. */
async function watchStore(page: Page): Promise<{ invalidate: (tags: string[]) => Promise<void> }> {
  await page.addInitScript(() => {
    const capture = (enhancers: Enhancer[]): Enhancer => (createStore) => (...args: unknown[]) => {
      const enhanced = enhancers.reduceRight((next, enhancer) => enhancer(next), createStore) as (...a: unknown[]) => AppStore
      const store = enhanced(...args)
      // The app's is the first: a chart makes a store of its own later.
      ;(window as StoreWatch).stu816Store ??= store
      return store
    }
    ;(window as StoreWatch).__REDUX_DEVTOOLS_EXTENSION_COMPOSE__ = (...args: unknown[]) =>
      typeof args[0] === 'object' ? (...enhancers: Enhancer[]) => capture(enhancers) : capture(args as Enhancer[])
  })
  return {
    invalidate: (tags) =>
      page.evaluate((payload) => void (window as StoreWatch).stu816Store?.dispatch({ type: 'accountingApi/invalidateTags', payload }), tags),
  }
}

/** Whether another tiles refresh starts, from the invalidation a transaction save makes, before the first lookup settles. */
const WAITING_CASES: { key: string; refresh: boolean }[] = [
  { key: 'newest tiles stored', refresh: false },
  { key: 'a transaction save refreshes the tiles again', refresh: true },
]

test.describe('A lookup waiting on an earlier one follows the newest tiles in the store', () => {
  for (const c of WAITING_CASES) {
    test(`A lookup waiting on an earlier one follows the newest tiles in the store: ${c.key}`, async ({ page }) => {
      const account = farSavings
      const api = await fake(page, { ...surfaces, accounts: [...base, account], unlisted: [account.id], tiles: [tileOf(account), tileOf(payroll)] })
      const frames = await gateFrames(page)
      const store = await watchStore(page)
      const held = await holdDetail(page, api, account.id)
      await page.goto('/')
      const tile = tileOfId(page, account.id)
      const figures = tile.getByTestId('quick-balance-figures')
      await expect(tile).toBeVisible({ timeout: READY_MS })
      await expect.poll(held.arrived, { message: 'the first lookup reached the hold' }).toBe(1)

      // The account is edited elsewhere. The first focus's tiles answer at once and are shown; their lookup finds the
      // first one still out, so it waits for it.
      api.set({ ...account, bank: 'bpi' })
      await addRoutes(page, [apiRoute('GET', '/dashboard/quick-balances', { pinned: true, max_tiles: 6, tiles: [{ ...tileOf(account), balance: 61234 }, tileOf(payroll)] })])
      await page.evaluate(() => window.dispatchEvent(new Event('focus')))
      await expect(figures, 'the first refreshed tiles are shown').toContainText('61,234')
      await nextFrames(page)

      // The second focus's tiles are held, then answered while frames are held: the store has them, the page does not.
      const newest = await holdTiles(page, { pinned: true, max_tiles: 6, tiles: [{ ...tileOf(account), balance: 62345 }, tileOf(payroll)] })
      await page.evaluate(() => window.dispatchEvent(new Event('focus')))
      await expect.poll(newest.arrived, { message: 'the second focus read the tiles' }).toBe(1)
      await frames.hold()
      // A frame asked for before the hold still runs: let it pass, so the store holds nothing the page has not heard of.
      await settle(page)
      const tilesAnswered = page.waitForResponse((response) => response.request() === newest.request(1))
      newest.release(1)
      await tilesAnswered
      await settle(page)
      await expect(figures, 'the newest tiles are not rendered yet').toContainText('61,234')

      // A transaction save invalidates the tiles before the page renders them: the store keeps their data, and its entry
      // turns pending under the new refresh's request, which is held.
      if (c.refresh) {
        await store.invalidate(['Transaction'])
        await expect.poll(newest.arrived, { message: 'the save refreshed the tiles again' }).toBe(2)
      }

      // The first lookup settles in that gap, with the account as it was.
      const firstAnswered = page.waitForResponse((response) => response.request() === held.request(1))
      held.release(1)
      await firstAnswered
      await settle(page)
      if (!c.refresh) await expect(figures, 'the newest tiles are still not rendered').toContainText('61,234')
      expect(held.arrived(), 'no lookup for the superseded tiles once the store holds newer ones').toBe(1)

      // The page renders the newest tiles, and asks for the account once, for them.
      await frames.release()
      if (c.refresh) newest.release(2)
      await expect(figures, 'the newest tiles are shown').toContainText('62,345')
      await expect.poll(held.arrived, { message: 'the newest tiles ask for the account' }).toBe(2)
      const secondAnswered = page.waitForResponse((response) => response.request() === held.request(2))
      held.release(2)
      await secondAnswered
      await nextFrames(page)
      await settle(page, 300)
      expect(held.arrived(), 'exactly one new lookup after the newest tiles arrived').toBe(2)
      await expect.poll(() => markKinds(tile), { message: "the tile shows the account's current logo" }).toEqual(['bpi'])
    })
  }
})

// ─── AC7 ────────────────────────────────────────────────────────────────────────────────────────

test.describe('Bank logo layout, guards and axe', () => {
  /** A usual posted row, which says nothing about its state, and a pending row at the widest amount the API keeps (`Numeric(15, 2)`: 13 digits before the point). */
  // On a phone the amount is beside the accounts and is never cut, so the widest one may leave their names no room.
  const AMOUNTS: { key: string; amount: number; posted: boolean; status: 'Pending' | null; text: string; nameShows: number }[] = [
    { key: 'usual amount', amount: 1500, posted: true, status: null, text: '₱1,500.00', nameShows: 12 },
    { key: 'widest amount, pending', amount: 9_999_999_999_999.99, posted: false, status: 'Pending', text: '₱9,999,999,999,999.99', nameShows: 0 },
  ]

  /** What the row says of its state: nothing when it is posted. */
  async function expectState(row: Locator, status: 'Pending' | null): Promise<void> {
    if (status === null) await expect(row.getByTestId('transaction-status')).toHaveCount(0)
    else await expect(row.getByTestId('transaction-status')).toHaveText(status)
  }

  /** On a phone the accounts are on the line under the name, beside the amount. In the table they have a column of their own, on the date's line. */
  async function expectAccountsLine(page: Page, row: Locator, label: string): Promise<void> {
    const boxOf = async (part: Locator, what: string) => {
      const box = await part.boundingBox()
      if (!box) throw new Error(`${what} is not laid out`)
      return box
    }
    const accounts = row.locator('[data-row-accounts]')
    const [title, a, amount] = [await boxOf(row.getByTestId('row-open'), 'the name'), await boxOf(accounts, 'the accounts'), await boxOf(row.getByTestId('row-amount'), 'the amount')]
    expect(a.y, 'the accounts line sits below the name').toBeGreaterThanOrEqual(title.y + title.height - 0.5)
    expect(a.x + a.width, 'the accounts end before the amount').toBeLessThanOrEqual(amount.x + 0.5)
    await shot(page, label)
    await page.setViewportSize({ width: 1440, height: 900 })
    const date = row.locator('[data-col="date"]')
    await expect(date).toHaveText(/^[A-Z][a-z]{2} \d{1,2}$/)
    const [d, b, after] = [await boxOf(date, 'the date'), await boxOf(accounts, 'the accounts'), await boxOf(row.locator('[data-col="category"]'), 'the category')]
    expect(d.y < b.y + b.height && b.y < d.y + d.height, "in the table the accounts share the date's line").toBe(true)
    expect(b.x, 'they start after the date').toBeGreaterThanOrEqual(d.x + d.width)
    expect(b.x + b.width, 'and end before the category').toBeLessThanOrEqual(after.x + 0.5)
  }

  for (const a of AMOUNTS) {
    test(`Long transfer names fit on a phone: ${a.key}`, async ({ page }) => {
      await page.setViewportSize({ width: 390, height: 844 })
      const longFrom = acct({ id: 61, name: 'Bank of the Philippine Islands Maxi-Saver Payroll Account', account_type: 'savings', balance: 90000, bank: 'bpi' })
      const longTo = acct({ id: 62, name: 'Security Bank All Access Checking Household Fund', account_type: 'checking', balance: 30000, bank: 'security_bank' })
      const longTransfer: FullTransaction = { ...transfer(9901, 'Household fund top-up', longFrom, longTo), amount: a.amount, is_posted: a.posted }
      await openTransactions(page, { accounts: [...base, longFrom, longTo], transactions: [longTransfer] })
      const row = rowOf(page, longTransfer.id)
      await expect(row.getByTestId('row-amount')).toHaveText(a.text)
      await expectState(row, a.status)
      expect(await markKinds(row)).toEqual(['bpi', 'security_bank'])
      await row.scrollIntoViewIfNeeded()
      const tiles = await visibleBoxes(row.locator('[data-account-mark="bank"]'))
      const names = await visibleBoxes(row.locator('[data-row-account-name]'))
      expect(names.map((n) => n.text)).toEqual([longFrom.name, longTo.name])
      tiles.forEach((tile, i) => {
        expect(tile.visible, `logo ${i + 1} shows in full (${tile.visible} of ${tile.full}px)`).toBeGreaterThanOrEqual(tile.full - 0.5)
        expect(tile.visibleHeight, `logo ${i + 1} shows its full height`).toBeGreaterThanOrEqual(tile.fullHeight - 0.5)
      })
      names.forEach((name, i) => {
        expect(name.cut, `${name.text} is truncated on its own`).toBe(true)
        expect(name.visible, `${name.text} shows at least ${a.nameShows}px (${name.visible}px)`).toBeGreaterThanOrEqual(a.nameShows)
        expect(name.left, `${name.text} follows its logo`).toBeGreaterThanOrEqual(tiles[i].right - 0.5)
      })
      expect(names[0].right, 'the source name ends before the destination logo: no overlap').toBeLessThanOrEqual(tiles[1].left + 0.5)
      expect(await accountLine(row), 'both names show beside their logos').toMatch(new RegExp(`^\\[bpi\\]${escape(longFrom.name)} to \\[security_bank\\]${escape(longTo.name)}\\b`))
      await expectAccountsLine(page, row, `long-transfer-390-${a.key.replace(/ /g, '-')}`)
    })
  }

  const SINGLE_CASES: { key: string; account: Account; mark: string }[] = [
    { key: 'banked account', account: acct({ id: 63, name: 'Bank of the Philippine Islands Maxi-Saver Payroll Account', account_type: 'savings', balance: 90000, bank: 'bpi' }), mark: 'bpi' },
    { key: 'cash account', account: acct({ id: 64, name: 'Cash on hand for household groceries and errands', account_type: 'cash', balance: 4000 }), mark: 'cash' },
  ]
  for (const c of SINGLE_CASES) {
    for (const a of AMOUNTS) {
      test(`Long single-account names fit on a phone: ${c.key}, ${a.key}`, async ({ page }) => {
        await page.setViewportSize({ width: 390, height: 844 })
        const entry: FullTransaction = { ...expense(9902, 'Weekly groceries', c.account.id), amount: a.amount, is_posted: a.posted }
        await openTransactions(page, { accounts: [...base, c.account], transactions: [entry] })
        const row = rowOf(page, entry.id)
        await expect(row.getByTestId('row-amount')).toHaveText(a.text)
        await expectState(row, a.status)
        expect(await markKinds(row)).toEqual([c.mark])
        await row.scrollIntoViewIfNeeded()
        const [mark] = await visibleBoxes(row.locator('[data-account-mark]'))
        const [name] = await visibleBoxes(row.locator('[data-row-account-name]'))
        expect(name.text).toBe(c.account.name)
        expect(mark.visible, `the mark shows in full (${mark.visible} of ${mark.full}px)`).toBeGreaterThanOrEqual(mark.full - 0.5)
        expect(mark.visibleHeight, 'the mark shows its full height').toBeGreaterThanOrEqual(mark.fullHeight - 0.5)
        expect(name.visible, `the name shows at least ${a.nameShows}px (${name.visible}px)`).toBeGreaterThanOrEqual(a.nameShows)
        expect(name.left, 'the name follows its mark').toBeGreaterThanOrEqual(mark.right - 0.5)
        expect(await accountLine(row), 'the name shows beside its mark').toMatch(new RegExp(`^\\[${c.mark}\\]${escape(c.account.name)}`))
        await expectAccountsLine(page, row, `long-single-${c.mark}-390-${a.key.replace(/ /g, '-')}`)
      })
    }
  }

  // A 100-character name with no break: it wraps inside its own box, clear of the network logo at the line's end.
  const UNBROKEN = card({ id: 65, name: 'M'.repeat(100), bank: 'metrobank', card_network: 'mastercard' })
  const UNBROKEN_SURFACES: { key: string; show: (page: Page) => Promise<{ name: Locator; line: Locator }> }[] = [
    {
      key: 'accounts-card',
      show: async (page) => {
        await openAccounts(page, { ...surfaces, accounts: [...base, UNBROKEN] })
        const scope = cardOf(page, UNBROKEN.name)
        // The logo is beside the amount (STU-995).
        return { name: scope.getByTestId('account-name'), line: scope }
      },
    },
    {
      key: 'account-detail-header',
      show: async (page) => {
        await openDetail(page, { ...surfaces, accounts: [...base, UNBROKEN] }, UNBROKEN)
        const scope = page.getByTestId('account-detail')
        return { name: page.getByTestId('account-detail-title'), line: scope.locator('[data-account-name-line]') }
      },
    },
  ]
  for (const s of UNBROKEN_SURFACES) {
    test(`A long unbroken name stays clear of the network logo: ${s.key}`, async ({ page }, testInfo) => {
      test.skip(testInfo.project.name !== 'phone', 'a phone check')
      const { name, line } = await s.show(page)
      await expect(name).toHaveText(UNBROKEN.name)
      const network = line.getByRole('img', { name: 'Mastercard', exact: true })
      await expect(network).toBeVisible()
      const [n, l] = await Promise.all([name.boundingBox(), network.boundingBox()])
      if (!n || !l) throw new Error('the name or the network logo is not laid out')
      expect(n.x + n.width, 'the name box ends before the network logo starts').toBeLessThanOrEqual(l.x + 0.5)
      expect(n.x < l.x + l.width && l.x < n.x + n.width && n.y < l.y + l.height && l.y < n.y + n.height, 'the name box and the network logo box do not overlap').toBe(false)
      const ink = await name.evaluate((el) => ({ scroll: el.scrollWidth, client: el.clientWidth }))
      expect(ink.scroll, `the name's text stays inside its box (${ink.scroll} of ${ink.client}px)`).toBeLessThanOrEqual(ink.client + 1)
      await shot(page, `unbroken-${s.key}`)
    })
  }

  test('Bank logos preserve the design guards', async ({ page }) => {
    const icons = read('e2e/icons.spec.ts')
    const tokens = read('e2e/tokens-only.spec.ts')
    // The existing exemptions stand, and nothing is added for the bank logos: they are images, not svg, and the cash
    // mark is a Phosphor icon through Icon.
    expect(icons, 'the icon guard skips only the charts and the card logos').toContain('.filter((s) => !s.closest(chart) && !s.matches(logo))')
    expect(icons).toContain('{ chart: CHART, logo: CARD_LOGO_ROOT }')
    expect(icons, 'the svg-literal exemptions').toContain('f !== ICON && !CHARTS.includes(f) && f !== CARD_LOGO_SOURCE')
    expect(icons, 'no bank exemption in the icon guard').not.toMatch(/bankLogo|BankMark|data-bank|account-mark/)
    expect(tokens, 'the colour allow-list has no bank module').toContain("const COLOUR_ALLOW = ['src/assets/tokens.css', 'src/utils/palette.ts', CARD_LOGO_SOURCE]")
    expect(tokens, 'no bank exemption in the colour guard').not.toMatch(/bankLogo|BankMark|data-bank|account-mark/)
    expect(CARD_LOGO_SOURCE).toBe('src/components/cardNetwork/CardNetworkMark.tsx')
    // The module's code holds no colour literal and no svg literal; the tile colours are tokens in tokens.css.
    const hexSource = tokens.match(/const RAW_HEX = \/(.+)\/g/)?.[1]
    if (!hexSource) throw new Error('tokens-only.spec.ts has no RAW_HEX')
    const rawHex = new RegExp(hexSource, 'g')
    const code = fs.readdirSync(path.join(FRONTEND, MODULE)).filter((f) => /\.(ts|tsx|css)$/.test(f)).map((f) => `${MODULE}/${f}`)
    expect(code.sort()).toEqual([`${MODULE}/BankMark.tsx`, `${MODULE}/banks.ts`])
    for (const f of code) {
      expect(read(f).match(rawHex), `${f} holds no colour literal`).toBeNull()
      expect(read(f), `${f} holds no svg literal`).not.toMatch(/<svg\b/)
      expect(read(f), `${f} imports no icon package`).not.toMatch(/@phosphor-icons/)
    }
    const css = read('src/assets/tokens.css')
    expect(css, 'the white tile is a token').toMatch(/--logo-tile: 255 255 255;/)
    expect(css, 'the cash tile is a token').toMatch(/--cash-tile: /)
    // In the page, every svg but the charts and the card logos is a 20px Phosphor icon: the cash mark's too.
    await openAccounts(page, surfaces)
    await expect(cardOf(page, cash.name).locator('svg[data-icon="cash"]')).toHaveCount(1)
    const facts = await page.evaluate((root) => {
      const svgs = Array.from(document.querySelectorAll('svg')).filter((s) => !s.matches(root))
      return {
        offGrid: svgs.filter((s) => s.getAttribute('viewBox') !== '0 0 256 256').map((s) => s.getAttribute('data-icon') ?? s.outerHTML.slice(0, 60)),
        offSize: svgs.filter((s) => s.getAttribute('width') !== '20' || s.getAttribute('height') !== '20').map((s) => s.getAttribute('data-icon')),
        bankSvgs: document.querySelectorAll('[data-account-mark="bank"] svg').length,
      }
    }, CARD_LOGO_ROOT)
    expect(facts.offGrid, 'svgs off the Phosphor grid').toEqual([])
    expect(facts.offSize, 'svgs not sized 20').toEqual([])
    expect(facts.bankSvgs, 'no bank logo is drawn as svg').toBe(0)
    // Accounts has the icon in the type's tile, so the mark is looked for on Activity.
    await openTransactions(page, surfaces)
    const cashMarks = await page.locator('[data-account-mark="cash"] svg').evaluateAll((all) =>
      all.map((s) => `${s.getAttribute('data-icon')} ${Math.round(s.getBoundingClientRect().width)}x${Math.round(s.getBoundingClientRect().height)}`),
    )
    expect(new Set(cashMarks), 'the cash mark is the 20px Money icon').toEqual(new Set(['cash 20x20']))
    await shot(page, 'guards')
  })

  const AXE: { key: string; open: (page: Page) => Promise<unknown> }[] = [
    { key: 'accounts', open: (page) => openAccounts(page, surfaces) },
    { key: 'account detail', open: (page) => openDetail(page, surfaces, bdoSavings) },
    { key: 'account detail of a card', open: (page) => openDetail(page, surfaces, metroCard) },
    { key: 'dashboard', open: (page) => openDashboard(page, surfaces) },
    { key: 'transactions and Due', open: (page) => openDue(page, surfaces) },
    {
      key: 'account form',
      open: async (page) => {
        await openAccounts(page, surfaces)
        await startEdit(page, bdoSavings.name)
        await expect(bankSelect(page), 'the Bank select is visible before the scan').toBeVisible()
      },
    },
  ]
  for (const s of AXE) {
    test(`Bank logo surfaces and form pass axe: ${s.key}`, async ({ page }) => {
      await s.open(page)
      await expect(page.locator(BANK_OR_CASH).first()).toBeVisible()
      expect(await a11y(page), 'no critical axe finding').toEqual([])
    })
  }
})

// ─── AC8 ────────────────────────────────────────────────────────────────────────────────────────

test('Bank logo notice ships with the app', async ({ page }) => {
  const notice = fs.readFileSync(path.join(FRONTEND, MODULE, 'NOTICE.md'))
  const text = notice.toString('utf8')
  // The production build serves the notice byte for byte.
  const response = await page.request.get('/licenses/bank-logos.txt')
  expect(response.status()).toBe(200)
  expect(digest('sha256', await response.body()), 'the served file is byte-identical to NOTICE.md').toBe(digest('sha256', notice))
  expect(fs.readFileSync(path.join(FRONTEND, 'public/licenses/bank-logos.txt')).equals(notice), 'the public copy is NOTICE.md').toBe(true)
  const built = path.join(FRONTEND, 'node_modules/.e2e-dist', process.env.E2E_PORT ?? '4317', 'licenses/bank-logos.txt')
  expect(fs.existsSync(built), 'the notice is in the build output').toBe(true)
  expect(fs.readFileSync(built).equals(notice), 'the built file is NOTICE.md').toBe(true)
  // What it says.
  expect(text, 'the trademark and no-affiliation notice').toContain('Bank and e-wallet logos are trademarks of their owners. Tally & Trace is not affiliated with or endorsed by them.')
  expect(text, 'removal requests are honoured').toMatch(/A logo owner's request to remove its logo will be honoured/)
  expect(text, 'the CC BY 4.0 licence URL').toContain('https://creativecommons.org/licenses/by/4.0/')
  expect(text, 'the BPI credit').toContain('Bank of the Philippine Islands, via Wikimedia Commons')
  expect(text, 'the Maya credit').toContain('Maya Bank, Inc. and PayMaya Philippines, Inc., via Wikimedia Commons')
  expect(text, "BPI's changes").toMatch(/## BPI's changes[\s\S]*viewBox="95 170 604 272"[\s\S]*`<style>` block is removed[\s\S]*fill="#B11116"[\s\S]*fill="#DCB91C"/)
  const entries = noticeEntries()
  expect(entries.size, 'one entry per file').toBe(18)
  for (const b of BANKS) {
    const entry = entries.get(b.file) ?? ''
    expect.soft(entry, `${b.file}: key`).toContain(`- Key: \`${b.key}\``)
    expect.soft(entry, `${b.file}: source URL`).toContain(`- Source: ${SOURCES[b.key]}`)
    expect.soft(entry, `${b.file}: retrieval date`).toContain('- Retrieved: 2026-12-02')
    expect.soft(entry, `${b.file}: shipped digest`).toMatch(/^- Shipped SHA-256: [0-9a-f]{64}$/m)
    expect.soft(entry, `${b.file}: source digest`).toMatch(/^- Source SHA-(1|256)[^:]*: [0-9a-f]{40,64}$/m)
    expect.soft(entry, `${b.file}: rights basis`).toMatch(/^- Basis: \S.+$/m)
    if (PINNED[b.key].algorithm === 'sha1' || b.key === 'bpi') expect.soft(entry, `${b.file}: Commons file page`).toContain('https://commons.wikimedia.org/wiki/File:')
  }
  expect(entries.get('bpi.svg'), 'BPI keeps its upstream SHA-1').toContain('15e8050c4723f6ead50d8a25739a8224d80fa71f')
  // The rights basis the owner settled for the logos with no open licence on the mark itself.
  expect(entries.get('pnb.svg'), "PNB's basis").toContain("- Basis: Tagged on Commons as public domain (Philippine government work); a 2023 redraw of PNB's mark; shown only to identify the account's bank.")
  expect(entries.get('hsbc.svg'), "HSBC's basis").toContain("- Basis: Simple Icons' CC0 dedication covers any rights Simple Icons holds in the drawing; HSBC's trademark rights are reserved; shown only to identify the account's bank.")
  expect(entries.get('hsbc.svg'), 'the Simple Icons disclaimer').toContain('https://github.com/simple-icons/simple-icons/blob/develop/DISCLAIMER.md')
  expect(entries.get('hsbc.svg'), "HSBC's brand terms").toContain('https://www.hsbc.com/terms-and-conditions')
  for (const file of ['cimb.svg', 'tonik.svg', 'maribank.png']) {
    expect.soft(entries.get(file), `${file}: nominative basis`).toContain("- Basis: No licence; trademark shown only to identify the account's bank (nominative use).")
  }
  await page.goto('/licenses/bank-logos.txt')
  await shot(page, 'notice')
})
