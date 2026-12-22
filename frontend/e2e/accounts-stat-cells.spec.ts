// STU-812: the Accounts list shows each account's figures as labelled stat cells in tinted sections, and the credit
// cards that share one limit sit together in an outlined group under the shared figures. The API is faked in the
// browser with the shared household fixture plus the cards each scenario needs; there is no backend.
import AxeBuilder from '@axe-core/playwright'
import { expect, test } from '@playwright/test'
import type { Locator, Page } from '@playwright/test'
import type { Account, AccountPermissions, CardCredit, CardStatements, PaginatedResponse } from '@tally-trace/shared'
import { a11y } from './support/a11y'
import { accountDetailRoutes, acct, cardStatements, editorPerms, household, housingLoan, loanScheduleRoute, mockHousehold, ownerPerms, tripTag } from './support/fixtures/household'
import type { HouseholdData } from './support/fixtures/household'
import { addRoutes, apiRoute, errorRoute, queryRoute } from './support/mockApi'
import type { ApiMock, ApiRoute } from './support/mockApi'
import { shot } from './support/shot'

/** How long the first render may take: the preview server is cold on a spec's first visit. */
const READY_MS = 15_000

const adminPerms: AccountPermissions = { ...ownerPerms, can_delete: false }
const viewerPerms: AccountPermissions = { ...editorPerms, can_add_transactions: false }
/** Jun owns the card; Mara administers it. */
const junAdmin = { my_role: 'admin', is_shared: null, owner_id: 2, owner_name: 'Jun R.', permissions: adminPerms } as const
/** Jun owns the card; Mara can only view it, so the API redacts its limit, its link and its description. */
const junViewer = { my_role: 'viewer', is_shared: null, owner_id: 2, owner_name: 'Jun R.', permissions: viewerPerms } as const

const fromHousehold = (id: number): Account => {
  const found = household.accounts.find((a) => a.id === id)
  if (!found) throw new Error(`no account ${id} in the household fixture`)
  return found
}
const payroll = fromHousehold(11)
const savings = fromHousehold(12)
const gcash = fromHousehold(13)
const cash = fromHousehold(14)
/** HSBC Red Mastercard: its own ₱120,000 limit, closing on the 20th and due 21 days later. */
const hsbc = fromHousehold(15)
const joint = fromHousehold(16)
const oldPassbook = acct({ id: 18, name: 'Old passbook', account_type: 'savings', balance: 0, is_active: false })

/** The card that holds a ₱480,000 limit, and the card that uses it. */
const unionBank = acct({ id: 21, name: 'UnionBank Visa', account_type: 'credit', balance: -12000, credit_limit: 480000, billing_cycle_start: 5, days_until_due_date: 20 })
const amex = acct({ id: 22, name: 'Amex Platinum', account_type: 'credit', balance: -2500, shares_limit_with_account_id: unionBank.id, description: 'Groceries and fuel', tags: [tripTag] })

/** One card's credit as `GET /cards/credit` serves it. */
const creditFor = (account: Account, limit: number, available: number, extra: Partial<CardCredit> = {}): CardCredit => ({
  account_id: account.id,
  currency: 'PHP',
  limit,
  as_of: household.today,
  available_now: available,
  available_with_planned: available,
  planned_by: null,
  complete: true,
  uncounted_shared: 0,
  unknown_count: 0,
  opening: { balance_owed: Math.max(limit - available, 0), pending_total: 0, installment_hold: 0, missed_total: 0 },
  planned_charges_total: 0,
  missed: [],
  planned_payments: [],
  checks: [],
  fx: [],
  fx_buffer_pct: 0,
  ...extra,
})

/** The pooled figures the API serves for each card in a group: the same limit and availability on every member. */
const pooled = (cards: Account[], limit: number, available: number, extra: Partial<CardCredit> = {}): CardCredit[] =>
  cards.map((card) =>
    creditFor(card, limit, available, { shared_with: cards.filter((c) => c.id !== card.id).map((c) => ({ account_id: c.id, name: c.name })), ...extra }),
  )

/** Every type, one inactive account, a standalone card, a loan, a shared-limit group and a shared account. */
const everyType: Account[] = [payroll, savings, gcash, cash, hsbc, housingLoan, oldPassbook, unionBank, amex, joint]
const everyTypeCredit: CardCredit[] = [creditFor(hsbc, 120000, 90000), ...pooled([unionBank, amex], 480000, 360000)]

type Held = 'pending' | 'error'

interface World {
  accounts: Account[]
  /** `GET /cards/credit`: the cards it serves, or a request that never answers or fails. */
  credits?: CardCredit[] | Held
  /** `GET /accounts/17/loan-schedule`, when the loan is listed. */
  loan?: 'ready' | Held
  /** The list `GET /accounts/` serves now; defaults to `accounts`. */
  listed?: () => Account[]
  routes?: ApiRoute[]
}

/** The first `limit` of `items`, as `GET /accounts/` pages them. */
const pageOf = (items: Account[], limit: number): PaginatedResponse<Account> => ({ items: items.slice(0, limit), total: items.length, has_more: items.length > limit })

/** Signs in, fakes the API for `world` and opens Accounts once its cards are listed. */
async function openAccounts(page: Page, world: World): Promise<ApiMock> {
  const data: HouseholdData = { ...household, accounts: world.accounts }
  await mockHousehold(page, data)
  const listed = world.listed ?? (() => world.accounts)
  const credits = world.credits ?? []
  const loan = world.loan ?? 'ready'
  const hasLoan = world.accounts.some((a) => a.id === housingLoan.id)
  const schedulePath = `/accounts/${housingLoan.id}/loan-schedule`
  const mock = await addRoutes(page, [
    // The page lists everything, or the accounts carrying `?tag=`; payment routing reads everything. `?limit=` is
    // honoured, so a request that asks for fewer than the list holds misses the rest.
    queryRoute<PaginatedResponse<Account>>('GET', '/accounts/', (q) => {
      const tag = q.get('tag')
      const limit = Number(q.get('limit') ?? Infinity)
      return pageOf(tag === null ? listed() : listed().filter((a) => a.tags.some((t) => String(t.id) === tag)), limit)
    }),
    // A card's modal and transactions page read its credit detail and statements.
    ...world.accounts
      .filter((a) => a.account_type === 'credit')
      .flatMap((a) => [
        ...accountDetailRoutes(data, a.id),
        apiRoute<CardStatements>('GET', `/accounts/${a.id}/statements`, { ...cardStatements, account_id: a.id, name: a.name, statements: [] }),
      ]),
    ...(hasLoan && loan === 'ready' ? [loanScheduleRoute()] : []),
    ...(hasLoan && loan === 'error' ? [errorRoute('GET', schedulePath, 500, 'Loan schedule failed')] : []),
    ...(Array.isArray(credits) ? [apiRoute<{ items: CardCredit[] }>('GET', '/cards/credit', { items: credits })] : []),
    ...(credits === 'error' ? [errorRoute('GET', '/cards/credit', 500, 'Card credit failed')] : []),
    ...(world.routes ?? []),
  ])
  // A held request is never answered, so the page stays in its loading state. Routes added later win.
  if (credits === 'pending') await page.route('**/api/v1/cards/credit', () => undefined)
  if (hasLoan && loan === 'pending') await page.route(`**/api/v1${schedulePath}`, () => undefined)
  await page.goto('/accounts')
  await expect(page.getByRole('heading', { level: 1, name: 'Accounts' })).toBeVisible({ timeout: READY_MS })
  await expect(page.getByTestId('account-card').first()).toBeVisible()
  return mock
}

/** The card (standalone or a group member) whose name is `name`. */
const cardOf = (scope: Page | Locator, name: string): Locator =>
  scope.locator(`[data-testid="account-card"]:has([data-testid="account-name"]:text-is("${name}"))`)

/** The labels of a card's (or a group header's) stat cells: assert them with a retrying `toHaveText([...])`. */
const cellLabels = (scope: Locator): Locator => scope.locator('dt')

/** The figure of the cell `cell` ("balance", "available", "limit", "used", ...) in `scope`. */
const figure = (scope: Locator, cell: string): Locator => scope.locator(`[data-cell="${cell}"] dd`).first()

/** The account ids of the cards in `scope`, in page order. */
const cardIds = async (scope: Locator): Promise<number[]> =>
  (await scope.getByTestId('account-card').evaluateAll((els) => els.map((el) => el.getAttribute('data-account-id')))).map(Number)

/** The Used bar in `scope` is filled to `fill` percent of its track, within a pixel. */
async function expectFill(scope: Locator, fill: number): Promise<void> {
  const bar = scope.getByTestId('credit-used-bar')
  await expect(bar).toHaveCount(1)
  await expect.poll(async () => Number(await bar.getAttribute('data-fill')), 'its fill').toBeCloseTo(fill, 6)
  // How far the fill's width is from `fill` percent of the track's, in pixels (Infinity with no track).
  const gap = () =>
    bar.evaluate((el, f) => {
      const track = el.getBoundingClientRect().width
      const drawn = (el.firstElementChild as HTMLElement).getBoundingClientRect().width
      return track > 0 ? Math.abs(drawn - (track * f) / 100) : Infinity
    }, fill)
  await expect.poll(gap, `the fill is ${fill}% of the track`).toBeLessThanOrEqual(1)
}

/** Every element in main whose own text is drawn in the danger colour, as "test id: text". */
const redTexts = (page: Page): Promise<string[]> =>
  page.evaluate(() => {
    const probe = document.createElement('span')
    probe.className = 'text-danger'
    document.body.append(probe)
    const red = getComputedStyle(probe).color
    probe.remove()
    const out: string[] = []
    for (const el of Array.from(document.querySelectorAll('main *'))) {
      const ownText = Array.from(el.childNodes).some((n) => n.nodeType === Node.TEXT_NODE && (n.textContent ?? '').trim() !== '')
      if (ownText && getComputedStyle(el).color === red) out.push(`${el.getAttribute('data-testid') ?? el.tagName.toLowerCase()}: ${(el.textContent ?? '').trim()}`)
    }
    return out
  })

const closeModal = (page: Page): Promise<void> => page.getByRole('button', { name: 'Close account actions modal' }).click()

const modalHeading = (page: Page, name: string): Locator => page.locator('.modal-backdrop').getByRole('heading', { level: 2, name, exact: true })

/** Lists the accounts again (a tag, then All tags), as a later visit would. `GET /cards/credit` is not asked again. */
async function relist(page: Page, mock: ApiMock): Promise<void> {
  const before = mock.count('GET', '/accounts/')
  const filter = page.getByLabel('Filter by tag')
  await filter.selectOption({ label: tripTag.name })
  await expect(filter).toHaveValue(String(tripTag.id))
  await filter.selectOption({ label: 'All tags' })
  await expect.poll(() => mock.count('GET', '/accounts/'), 'the list is asked for again').toBeGreaterThanOrEqual(before + 2)
}

/** What is wrong with the stat cells in `scope`: a figure wider than its cell, two cells that overlap, a cell past `scope`. */
const cellProblems = (scope: Locator): Promise<string[]> =>
  scope.evaluate((root) => {
    const out: string[] = []
    const bounds = root.getBoundingClientRect()
    const cells = Array.from(root.querySelectorAll('[data-cell]'))
    const boxes = cells.map((c) => c.getBoundingClientRect())
    cells.forEach((cell, i) => {
      const name = cell.getAttribute('data-cell')
      for (const dd of Array.from(cell.querySelectorAll('dd'))) if (dd.scrollWidth > dd.clientWidth) out.push(`${name}: its figure overflows`)
      const box = boxes[i]
      if (box.left < bounds.left - 0.5 || box.right > bounds.right + 0.5) out.push(`${name}: past its card`)
      boxes.forEach((other, j) => {
        const overlaps = box.left < other.right - 0.5 && other.left < box.right - 0.5 && box.top < other.bottom - 0.5 && other.top < box.bottom - 0.5
        if (j > i && overlaps) out.push(`${name} overlaps ${cells[j].getAttribute('data-cell')}`)
      })
    })
    return out
  })

test.describe('Account stat cells', () => {
  const TYPES = [
    { type: 'checking', name: 'BPI Payroll', label: 'Checking', cells: { Balance: '₱84,250.40' } },
    { type: 'savings', name: 'Metrobank Savings', label: 'Savings', cells: { Balance: '₱212,600.00' } },
    { type: 'e-wallet', name: 'GCash', label: 'E-wallet', cells: { Balance: '₱3,415.75' } },
    { type: 'cash', name: 'Cash on hand', label: 'Cash', cells: { Balance: '₱1,860.00' } },
    {
      type: 'credit',
      name: 'HSBC Red Mastercard',
      label: 'Credit card',
      cells: { Balance: '−₱18,742.30', Available: '₱90,000.00', Limit: '₱120,000.00', Used: '25%' },
    },
    {
      type: 'loan',
      name: 'Pag-IBIG housing loan',
      label: 'Loan',
      cells: { Owed: '₱1,180,000.00', 'Payments left': '217', 'Next due': 'Mar 15, 2026' },
    },
  ] as const

  for (const t of TYPES) {
    test(`Account cards show labelled figures per type: ${t.type}`, async ({ page }) => {
      await openAccounts(page, { accounts: everyType, credits: everyTypeCredit })
      const card = cardOf(page, t.name)
      await expect(card).toHaveCount(1)
      await expect(card.getByTestId('account-type')).toHaveText(t.label)
      await expect(card.getByTestId('account-currency')).toHaveText('PHP')
      const status = card.getByTestId('account-status')
      await expect(status.locator('[data-status-word]')).toHaveText('Active')
      await expect(status.locator('[data-status-dot]')).toBeAttached()
      // Exactly these cells, in this order: a loan with its schedule shows Owed, Payments left and Next due only.
      await expect(cellLabels(card)).toHaveText(Object.keys(t.cells))
      for (const [label, value] of Object.entries(t.cells)) {
        await expect(card.locator('[data-cell]').filter({ has: page.locator('dt', { hasText: label }) }).locator('dd').first()).toHaveText(value)
      }
      await shot(page, `type-${t.type}`)
    })
  }

  test('Account cards show labelled figures per type: status on standalone and compact cards', async ({ page }) => {
    await openAccounts(page, { accounts: everyType, credits: everyTypeCredit })
    // Inactive accounts sit in the closed drawer (STU-895).
    await page.getByTestId('accounts-inactive-toggle').click()
    const inactive = cardOf(page, 'Old passbook').getByTestId('account-status')
    await expect(inactive.locator('[data-status-word]')).toHaveText('Inactive')
    await expect(inactive.locator('[data-status-dot]')).toBeAttached()
    await expect(inactive).toHaveAttribute('data-status', 'muted')
    await expect(cardOf(page, 'BPI Payroll').getByTestId('account-status')).toHaveAttribute('data-status', 'ok')
    // The group's compact members carry the same meta and the Active dot and word.
    const group = page.getByTestId(`shared-limit-group-${unionBank.id}`)
    for (const name of ['UnionBank Visa', 'Amex Platinum']) {
      const member = cardOf(group, name)
      await expect(member.getByTestId('account-type')).toHaveText('Credit card')
      await expect(member.getByTestId('account-currency')).toHaveText('PHP')
      await expect(member.getByTestId('account-status').locator('[data-status-word]')).toHaveText('Active')
      await expect(member.getByTestId('account-status').locator('[data-status-dot]')).toBeAttached()
      await expect(cellLabels(member), `${name} shows only its balance`).toHaveText(['Balance'])
    }
  })

  test('Credit card shows the used bar and statement days', async ({ page }) => {
    await openAccounts(page, { accounts: everyType, credits: everyTypeCredit })
    const card = cardOf(page, 'HSBC Red Mastercard')
    await expect(figure(card, 'used')).toHaveText('25%')
    await expectFill(card, 25)
    await expect(card.getByTestId('account-statement')).toHaveText('Statement closes on the 20th · due 21 days later')
    await expect(card.getByTestId('account-logo-slot')).toBeAttached()
    await shot(page, 'credit-card')
  })

  test('Used credit shows the calculated percentage and bounds the bar', async ({ page }) => {
    const card = (id: number, name: string, credit_limit: number | null) => acct({ id, name, account_type: 'credit', balance: -1000, credit_limit })
    const normal = card(61, 'Card A normal', 10000)
    const missing = card(62, 'Card B missing limit', null)
    const zero = card(63, 'Card C zero limit', 0)
    const over = card(64, 'Card D over limit', 10000)
    const above = card(65, 'Card E above limit', 10000)
    const incomplete = card(66, 'Card F incomplete', 10000)
    const noSnapshot = card(67, 'Card G no snapshot', 10000)
    const fullyUsed = card(68, 'Card H fully used', 10000)
    // Fractional shares: two thirds, and a quarter of a percent past either edge.
    const twoThirds = card(76, 'Card I two thirds', 30000)
    const twoThirdsIncomplete = card(77, 'Card J two thirds incomplete', 30000)
    const justOverpaid = card(78, 'Card K just overpaid', 10000)
    const justOver = card(79, 'Card L just over limit', 10000)
    // A snapshot whose available figure is missing (null, or left out): an older or partial API response.
    const nullAvailable = card(80, 'Card M null available', 10000)
    const absentAvailable = card(81, 'Card N absent available', 10000)
    const withoutAvailable: Partial<CardCredit> = creditFor(absentAvailable, 10000, 6000)
    delete withoutAvailable.available_now
    await openAccounts(page, {
      accounts: [normal, missing, zero, over, above, incomplete, noSnapshot, fullyUsed, twoThirds, twoThirdsIncomplete, justOverpaid, justOver, nullAvailable, absentAvailable],
      credits: [
        creditFor(normal, 10000, 6000),
        creditFor(zero, 0, 0),
        creditFor(over, 10000, -2000),
        creditFor(above, 10000, 12000),
        creditFor(incomplete, 10000, 6000, { complete: false }),
        creditFor(fullyUsed, 10000, 0),
        creditFor(twoThirds, 30000, 10000),
        creditFor(twoThirdsIncomplete, 30000, 10000, { complete: false }),
        creditFor(justOverpaid, 10000, 10025),
        creditFor(justOver, 10000, -25),
        // The type says a number; the cast stands in for a response that breaks it.
        { ...creditFor(nullAvailable, 10000, 6000), available_now: null } as unknown as CardCredit,
        withoutAvailable as CardCredit,
      ],
    })
    const cases = [
      { a: normal, labels: ['Balance', 'Available', 'Limit', 'Used'], available: '₱6,000.00', used: '40%', fill: 40 },
      { a: missing, labels: ['Balance'] },
      { a: zero, labels: ['Balance', 'Available', 'Limit'], available: '₱0.00', limit: '₱0.00' },
      { a: over, labels: ['Balance', 'Available', 'Limit', 'Used'], available: '−₱2,000.00', used: '120%', fill: 100 },
      { a: above, labels: ['Balance', 'Available', 'Limit', 'Used'], available: '₱12,000.00', used: '−20%', fill: 0 },
      { a: incomplete, labels: ['Balance', 'Available', 'Limit', 'Used'], available: 'at most ₱6,000.00', used: 'at least 40%', fill: 40 },
      { a: noSnapshot, labels: ['Balance', 'Limit'], limit: '₱10,000.00' },
      { a: fullyUsed, labels: ['Balance', 'Available', 'Limit', 'Used'], available: '₱0.00', used: '100%', fill: 100 },
      { a: twoThirds, labels: ['Balance', 'Available', 'Limit', 'Used'], available: '₱10,000.00', limit: '₱30,000.00', used: '67%', fill: 200 / 3 },
      // "at least" is a lower bound, so it rounds down.
      { a: twoThirdsIncomplete, labels: ['Balance', 'Available', 'Limit', 'Used'], available: 'at most ₱10,000.00', used: 'at least 66%', fill: 200 / 3 },
      // Neither reads as an exact 0% or 100%.
      { a: justOverpaid, labels: ['Balance', 'Available', 'Limit', 'Used'], available: '₱10,025.00', used: '−1%', fill: 0 },
      { a: justOver, labels: ['Balance', 'Available', 'Limit', 'Used'], available: '−₱25.00', used: '101%', fill: 100 },
      { a: nullAvailable, labels: ['Balance', 'Limit'], limit: '₱10,000.00' },
      { a: absentAvailable, labels: ['Balance', 'Limit'], limit: '₱10,000.00' },
    ]
    for (const c of cases) {
      const scope = cardOf(page, c.a.name)
      await expect(cellLabels(scope), `${c.a.name}: its cells`).toHaveText(c.labels)
      await expect(figure(scope, 'balance'), `${c.a.name}: Balance`).toHaveText('−₱1,000.00')
      if (c.available !== undefined) await expect(figure(scope, 'available'), `${c.a.name}: Available`).toHaveText(c.available)
      if (c.limit !== undefined) await expect(figure(scope, 'limit'), `${c.a.name}: Limit`).toHaveText(c.limit)
      if (c.used !== undefined && c.fill !== undefined) {
        await expect(figure(scope, 'used'), `${c.a.name}: Used`).toHaveText(c.used)
        await expectFill(scope, c.fill)
      } else {
        await expect(scope.getByTestId('credit-used-bar'), `${c.a.name}: no bar`).toHaveCount(0)
      }
      await expect(scope, `${c.a.name}: no NaN`).not.toContainText('NaN')
    }
    await shot(page, 'used-bounds')
  })

  test('Account cards keep large figures inside their cells', async ({ page }) => {
    const huge = 987654321098.76
    const big = acct({ id: 84, name: 'Card R large figures', account_type: 'credit', balance: -huge, credit_limit: 1975308642197.52 })
    const bigHolder = acct({ id: 85, name: 'Card S large holder', account_type: 'credit', balance: -huge, credit_limit: 1975308642197.52 })
    const bigMember = acct({ id: 86, name: 'Card T large member', account_type: 'credit', balance: -huge, shares_limit_with_account_id: bigHolder.id })
    const bigSavings = acct({ id: 87, name: 'Large savings', account_type: 'savings', balance: huge })
    await openAccounts(page, {
      accounts: [big, bigHolder, bigMember, bigSavings],
      credits: [creditFor(big, 1975308642197.52, -huge), ...pooled([bigHolder, bigMember], 1975308642197.52, -huge)],
    })
    const card = cardOf(page, 'Card R large figures')
    await expect(figure(card, 'limit')).toHaveText('₱1,975,308,642,197.52')
    await expect(figure(card, 'available')).toHaveText('−₱987,654,321,098.76')
    await expect(figure(card, 'used')).toHaveText('150%')
    for (const scope of [card, page.getByTestId(`shared-limit-group-${bigHolder.id}`), cardOf(page, 'Large savings')]) {
      await expect.poll(() => cellProblems(scope), 'every figure stays inside its own cell').toEqual([])
    }
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth), 'no sideways scroll').toBeLessThanOrEqual(0)
    await shot(page, 'large-figures')
  })

  test('Only negative balances and loan owed are red', async ({ page }) => {
    // A card over its limit (a negative Available) and a card paid past zero (a negative Used), both with a zero balance.
    const overLimit = acct({ id: 82, name: 'Card P over limit', account_type: 'credit', balance: 0, credit_limit: 10000 })
    const overpaid = acct({ id: 83, name: 'Card Q overpaid', account_type: 'credit', balance: 0, credit_limit: 10000 })
    await openAccounts(page, {
      accounts: [...everyType, overLimit, overpaid],
      credits: [...everyTypeCredit, creditFor(overLimit, 10000, -2000), creditFor(overpaid, 10000, 12000)],
    })
    await expect(figure(cardOf(page, 'HSBC Red Mastercard'), 'used')).toHaveText('25%')
    await expect(figure(cardOf(page, 'Card P over limit'), 'available')).toHaveText('−₱2,000.00')
    await expect(figure(cardOf(page, 'Card P over limit'), 'used')).toHaveText('120%')
    await expect(figure(cardOf(page, 'Card Q overpaid'), 'used')).toHaveText('−20%')
    await expect(page.getByTestId('loan-owed')).toBeVisible()
    // Neither the negative Available nor the negative Used is red: the set below holds balances and the loan only.
    await expect.poll(async () => (await redTexts(page)).sort()).toEqual(
      ['account-balance: −₱18,742.30', 'account-balance: −₱12,000.00', 'account-balance: −₱2,500.00', 'loan-owed: ₱1,180,000.00'].sort(),
    )
  })

  test('Credit cards handle missing statement settings', async ({ page }) => {
    const card = (id: number, name: string, extra: Partial<Account>) => acct({ id, name, account_type: 'credit', balance: 0, credit_limit: 10000, ...extra })
    const cases = [
      { a: card(71, 'Card A both', { billing_cycle_start: 20, days_until_due_date: 21 }), line: 'Statement closes on the 20th · due 21 days later' },
      { a: card(72, 'Card B closing day', { billing_cycle_start: 5 }), line: 'Statement closes on the 5th' },
      { a: card(73, 'Card C legacy due day', { due_date: 15 }), line: 'Statement due every 15th' },
      { a: card(74, 'Card D due offset', { days_until_due_date: 18 }), line: 'Due 18 days after statement close' },
      { a: card(75, 'Card E none', {}), line: null },
    ]
    await openAccounts(page, { accounts: cases.map((c) => c.a) })
    for (const c of cases) {
      const line = cardOf(page, c.a.name).getByTestId('account-statement')
      if (c.line === null) await expect(line, `${c.a.name}: no statement line`).toHaveCount(0)
      else await expect(line, `${c.a.name}: its statement line`).toHaveText(c.line)
      // The card keeps its balance and its own limit whatever its statement settings.
      await expect(cellLabels(cardOf(page, c.a.name)), `${c.a.name}: its cells`).toHaveText(['Balance', 'Limit'])
    }
    await shot(page, 'statement-lines')
  })
})

test.describe('Shared-limit groups', () => {
  test('Cards sharing a limit sit in one group', async ({ page }) => {
    await openAccounts(page, { accounts: everyType, credits: everyTypeCredit })
    const group = page.getByTestId(`shared-limit-group-${unionBank.id}`)
    await expect(group).toHaveCount(1)
    await expect(group.getByTestId('shared-limit-heading')).toHaveText('Shared limit · UnionBank Visa')
    // The header carries the pooled figures, under the holder's id.
    const header = group.getByTestId(`account-credit-${unionBank.id}`)
    await expect(cellLabels(header)).toHaveText(['Available', 'Limit', 'Used'])
    await expect(figure(header, 'available')).toHaveText('₱360,000.00')
    await expect(figure(header, 'limit')).toHaveText('₱480,000.00')
    await expect(figure(header, 'used')).toHaveText('25%')
    await expectFill(group, 25)
    // Its members, holder first: their line and their own balance, and no Limit cell.
    await expect.poll(() => cardIds(group)).toEqual([unionBank.id, amex.id])
    await expect(group.getByTestId(`account-holds-limit-${unionBank.id}`)).toHaveText('Holds the limit')
    await expect(group.getByTestId(`account-shares-limit-${amex.id}`)).toHaveText("Uses UnionBank Visa's limit")
    await expect(figure(cardOf(group, 'UnionBank Visa'), 'balance')).toHaveText('−₱12,000.00')
    await expect(figure(cardOf(group, 'Amex Platinum'), 'balance')).toHaveText('−₱2,500.00')
    await expect(group.getByTestId('account-card').locator('[data-cell="limit"]')).toHaveCount(0)
    await expect(page.getByText('Limit: Shared')).toHaveCount(0)
    // The group stands where its holder sorts (after HSBC), and the counts count cards.
    await expect.poll(() => cardIds(page.getByTestId('accounts-group-individual-credit'))).toEqual([hsbc.id, unionBank.id, amex.id])
    await expect(page.getByTestId('accounts-section-individual').getByRole('heading', { level: 2 })).toHaveText('Individual (8)')
    await expect(page.getByTestId('accounts-group-individual-credit').getByRole('heading', { level: 3 })).toHaveText('Credit (3)')
    // The inactive card stands in the drawer, closed here, so it is not in a group.
    await expect(page.getByTestId('accounts-inactive-toggle')).toHaveText(/Inactive accounts \(1\)/)
    await page.getByTestId('accounts-inactive-toggle').click()
    for (const a of everyType) await expect(page.locator(`[data-testid="account-card"][data-account-id="${a.id}"]`), `${a.name} appears once`).toHaveCount(1)
    await shot(page, 'group')
  })

  test('Shared-limit cards preserve section placement, order, and counts', async ({ page }) => {
    // A holder with members in both sections, and a holder whose only member is in the other section.
    const securityBank = acct({ id: 23, name: 'Security Bank Mastercard', account_type: 'credit', balance: -800, shares_limit_with_account_id: unionBank.id, is_shared: true })
    const metrobank = acct({ id: 31, name: 'Metrobank Titanium', account_type: 'credit', balance: -4000, credit_limit: 200000 })
    const rcbc = acct({ id: 32, name: 'RCBC Flex', account_type: 'credit', balance: -600, shares_limit_with_account_id: metrobank.id, is_shared: true })
    const accounts = [payroll, hsbc, unionBank, amex, securityBank, metrobank, rcbc]
    await openAccounts(page, {
      accounts,
      credits: [creditFor(hsbc, 120000, 90000), ...pooled([unionBank, amex, securityBank], 480000, 360000), ...pooled([metrobank, rcbc], 200000, 150000)],
    })
    const individual = page.getByTestId('accounts-section-individual')
    const shared = page.getByTestId('accounts-section-shared')
    // Individual: HSBC, then Metrobank alone (its member is in Shared), then the UnionBank group where UnionBank sorts.
    await expect.poll(() => cardIds(page.getByTestId('accounts-group-individual-credit'))).toEqual([hsbc.id, metrobank.id, unionBank.id, amex.id])
    await expect(page.locator('[data-testid^="shared-limit-group-"]')).toHaveCount(1)
    await expect.poll(() => cardIds(page.getByTestId(`shared-limit-group-${unionBank.id}`))).toEqual([unionBank.id, amex.id])
    const metrobankCard = cardOf(individual, 'Metrobank Titanium')
    await expect(cellLabels(metrobankCard), 'a holder with no same-section member stands alone, with its own limit').toHaveText(['Balance', 'Available', 'Limit', 'Used'])
    await expect(figure(metrobankCard, 'limit')).toHaveText('₱200,000.00')
    // Shared: each cross-section member alone, once, with its line, the API's figures and no Limit cell.
    await expect.poll(() => cardIds(page.getByTestId('accounts-group-shared-credit'))).toEqual([rcbc.id, securityBank.id])
    for (const [member, holder, available] of [[rcbc, 'Metrobank Titanium', '₱150,000.00'], [securityBank, 'UnionBank Visa', '₱360,000.00']] as const) {
      const card = cardOf(shared, member.name)
      await expect(card.getByTestId(`account-shares-limit-${member.id}`)).toHaveText(`Uses ${holder}'s limit`)
      await expect(cellLabels(card), `${member.name}: no Limit cell`).toHaveText(['Balance', 'Available', 'Used'])
      await expect(figure(card, 'available')).toHaveText(available)
      await expect(figure(card, 'used')).toHaveText('25%')
    }
    for (const a of accounts) await expect(page.locator(`[data-testid="account-card"][data-account-id="${a.id}"]`), `${a.name} appears once`).toHaveCount(1)
    await expect(individual.getByRole('heading', { level: 2 })).toHaveText('Individual (5)')
    await expect(page.getByTestId('accounts-group-individual-credit').getByRole('heading', { level: 3 })).toHaveText('Credit (4)')
    await expect(shared.getByRole('heading', { level: 2 })).toHaveText('Shared (2)')
    await expect(page.getByTestId('accounts-group-shared-credit').getByRole('heading', { level: 3 })).toHaveText('Credit (2)')
    await shot(page, 'placement')
  })

  test('Shared-limit member shows alone when its holder is filtered out', async ({ page }) => {
    const member = { ...amex, balance: -500 }
    await openAccounts(page, { accounts: [unionBank, member], credits: pooled([unionBank, member], 10000, 7500) })
    await expect(page.getByTestId(`shared-limit-group-${unionBank.id}`)).toBeVisible()
    await page.getByLabel('Filter by tag').selectOption({ label: tripTag.name })
    await expect(cardOf(page, 'UnionBank Visa')).toHaveCount(0)
    const card = cardOf(page, 'Amex Platinum')
    await expect(card).toHaveCount(1)
    await expect(page.locator('[data-testid^="shared-limit-group-"]')).toHaveCount(0)
    await expect(card.getByTestId(`account-shares-limit-${member.id}`)).toHaveText("Uses UnionBank Visa's limit")
    await expect(cellLabels(card)).toHaveText(['Balance', 'Available', 'Used'])
    await expect(figure(card, 'balance')).toHaveText('−₱500.00')
    await expect(figure(card, 'available')).toHaveText('₱7,500.00')
    await expect(figure(card, 'used')).toHaveText('25%')
    await expectFill(card, 25)
    await shot(page, 'filtered-member')
  })

  test('Shared-limit member shows alone when its holder is filtered out: a holder the caller cannot see', async ({ page }) => {
    // Mara administers the card, so its link is shown, but she cannot see the holder and the API serves no credit.
    const member = acct({ id: 52, name: 'Amex Cashback', account_type: 'credit', balance: -500, shares_limit_with_account_id: 51, ...junAdmin })
    await openAccounts(page, { accounts: [member], credits: [] })
    const card = cardOf(page, 'Amex Cashback')
    await expect(card).toHaveCount(1)
    await expect(page.locator('[data-testid^="shared-limit-group-"]')).toHaveCount(0)
    await expect(card.getByTestId(`account-shares-limit-${member.id}`)).toHaveCount(0)
    await expect(cellLabels(card)).toHaveText(['Balance'])
    await expect(figure(card, 'balance')).toHaveText('−₱500.00')
  })

  test('Shared-limit member shows alone when its holder is filtered out: a holder past the first hundred accounts', async ({ page }) => {
    // 120 wallets come before the holder in the list the API serves, so a request for 100 accounts would miss it.
    const wallets = Array.from({ length: 120 }, (_, i) => acct({ id: 1000 + i, name: `Wallet ${i + 1}`, account_type: 'cash', balance: 0 }))
    await openAccounts(page, { accounts: [...wallets, unionBank, amex], credits: [] })
    await page.getByLabel('Filter by tag').selectOption({ label: tripTag.name })
    await expect(cardOf(page, 'UnionBank Visa')).toHaveCount(0)
    const card = cardOf(page, 'Amex Platinum')
    await expect(card).toHaveCount(1)
    await expect(card.getByTestId(`account-shares-limit-${amex.id}`)).toHaveText("Uses UnionBank Visa's limit")
  })

  test('Shared-limit member shows alone when its holder is filtered out: a holder past the first page of accounts', async ({ page }) => {
    // The API serves at most 1,000 accounts a request, and 1,000 wallets come between the member and its holder.
    const wallets = Array.from({ length: 1000 }, (_, i) => acct({ id: 2000 + i, name: `Wallet ${i + 1}`, account_type: 'cash', balance: 0 }))
    const member = { ...amex, balance: -500 }
    await openAccounts(page, { accounts: [member, ...wallets, unionBank], credits: pooled([unionBank, member], 10000, 7500) })
    const expectFigures = async () => {
      const card = cardOf(page, 'Amex Platinum')
      await expect(card.getByTestId(`account-shares-limit-${member.id}`)).toHaveText("Uses UnionBank Visa's limit")
      await expect(cellLabels(card)).toHaveText(['Balance', 'Available', 'Used'])
      await expect(figure(card, 'available')).toHaveText('₱7,500.00')
      await expect(figure(card, 'used')).toHaveText('25%')
      await expectFill(card, 25)
    }
    // The list stops short of the holder, so its absence says nothing about the caller's access: the API's figures show.
    await expectFigures()
    await page.getByLabel('Filter by tag').selectOption({ label: tripTag.name })
    await expect(cardOf(page, 'Wallet 1')).toHaveCount(0)
    await expectFigures()
  })

  test('Shared-limit member shows alone when its holder is filtered out: a holder no longer shared after the credit loaded', async ({ page }) => {
    // Jun stops sharing the holder with Mara: the whole list no longer has it, so the cached pool is not shown.
    let unshared = false
    const mock = await openAccounts(page, {
      accounts: [unionBank, amex],
      credits: pooled([unionBank, amex], 10000, 7500),
      listed: () => (unshared ? [amex] : [unionBank, amex]),
    })
    await expect(figure(page.getByTestId(`account-credit-${unionBank.id}`), 'used')).toHaveText('25%')
    unshared = true
    await relist(page, mock)
    const card = cardOf(page, 'Amex Platinum')
    await expect(cardOf(page, 'UnionBank Visa')).toHaveCount(0)
    await expect(cellLabels(card)).toHaveText(['Balance'])
    await expect(page.getByTestId(`account-credit-${amex.id}`)).toHaveCount(0)
    expect(mock.count('GET', '/cards/credit'), 'the figures it hides are the cached ones').toBe(1)
  })

  test('Shared-limit group hides figures the caller cannot see', async ({ page }) => {
    // Mara administers the holder and one member and can only view the third, whose link the API redacts.
    const amore = acct({ id: 41, name: 'BPI Amore', account_type: 'credit', balance: -3000, credit_limit: 50000, ...junAdmin })
    const rewards = acct({ id: 42, name: 'BPI Rewards', account_type: 'credit', balance: -700, shares_limit_with_account_id: amore.id, ...junAdmin })
    const edge = acct({ id: 43, name: 'BPI Edge', account_type: 'credit', balance: -900, ...junViewer })
    await openAccounts(page, { accounts: [amore, rewards, edge], credits: [] })
    const group = page.getByTestId(`shared-limit-group-${amore.id}`)
    await expect.poll(() => cardIds(group)).toEqual([amore.id, rewards.id])
    const header = group.getByTestId('credit-section')
    await expect(header.getByTestId(`account-credit-unavailable-${amore.id}`)).toHaveText('Credit details unavailable')
    await expect(cellLabels(header)).toHaveText(['Limit'])
    await expect(figure(header, 'limit')).toHaveText('₱50,000.00')
    const redacted = cardOf(page, 'BPI Edge')
    await expect(group.locator(`[data-account-id="${edge.id}"]`)).toHaveCount(0)
    await expect(redacted.locator('[data-testid^="account-shares-limit-"]')).toHaveCount(0)
    await expect(cellLabels(redacted), 'the redacted card shows its balance only').toHaveText(['Balance'])
    await shot(page, 'hidden-figures')
  })

  test('Shared-limit group hides figures the caller cannot see: a viewer of the holder', async ({ page }) => {
    // Mara can view the holder (its limit is redacted) and administers a member that links to it.
    const amore = acct({ id: 41, name: 'BPI Amore', account_type: 'credit', balance: -3000, credit_limit: null, ...junViewer })
    const rewards = acct({ id: 42, name: 'BPI Rewards', account_type: 'credit', balance: -700, shares_limit_with_account_id: amore.id, ...junAdmin })
    await openAccounts(page, { accounts: [amore, rewards], credits: [] })
    const group = page.getByTestId(`shared-limit-group-${amore.id}`)
    await expect.poll(() => cardIds(group)).toEqual([amore.id, rewards.id])
    await expect(group.getByTestId(`account-credit-unavailable-${amore.id}`)).toHaveText('Credit details unavailable')
    await expect(group.locator('[data-cell="limit"], [data-cell="available"], [data-cell="used"]')).toHaveCount(0)
  })

  test('Shared-limit group hides figures the caller cannot see: made a viewer of the holder after the credit loaded', async ({ page }) => {
    const amore = acct({ id: 41, name: 'BPI Amore', account_type: 'credit', balance: -3000, credit_limit: 50000, ...junAdmin })
    const rewards = acct({ id: 42, name: 'BPI Rewards', account_type: 'credit', balance: -700, shares_limit_with_account_id: amore.id, ...junAdmin })
    // Jun makes Mara a viewer of the holder: the list now redacts its limit, and the API would serve the group nothing.
    const viewedAmore: Account = { ...amore, ...junViewer, credit_limit: null }
    let downgraded = false
    const mock = await openAccounts(page, {
      accounts: [amore, rewards],
      credits: pooled([amore, rewards], 50000, 40000),
      listed: () => (downgraded ? [viewedAmore, rewards] : [amore, rewards]),
    })
    const group = page.getByTestId(`shared-limit-group-${amore.id}`)
    await expect(figure(group.getByTestId(`account-credit-${amore.id}`), 'used')).toHaveText('20%')
    downgraded = true
    await relist(page, mock)
    await expect(group.getByTestId(`account-credit-unavailable-${amore.id}`)).toHaveText('Credit details unavailable')
    await expect(group.locator('[data-cell="limit"], [data-cell="available"], [data-cell="used"]')).toHaveCount(0)
    await expect(group.getByTestId('credit-used-bar')).toHaveCount(0)
    expect(mock.count('GET', '/cards/credit'), 'the figures it hides are the cached ones').toBe(1)
  })

  test('Shared-limit group hides figures the caller cannot see: made a viewer of the member after the credit loaded', async ({ page }) => {
    const amore = acct({ id: 41, name: 'BPI Amore', account_type: 'credit', balance: -3000, credit_limit: 50000, ...junAdmin })
    const rewards = acct({ id: 42, name: 'BPI Rewards', account_type: 'credit', balance: -700, shares_limit_with_account_id: amore.id, ...junAdmin })
    // Jun makes Mara a viewer of the member: the list redacts its link, so the holder stands alone.
    const viewedRewards: Account = { ...rewards, ...junViewer, shares_limit_with_account_id: null, description: null }
    let downgraded = false
    const mock = await openAccounts(page, {
      accounts: [amore, rewards],
      credits: pooled([amore, rewards], 50000, 40000),
      listed: () => (downgraded ? [amore, viewedRewards] : [amore, rewards]),
    })
    await expect(figure(page.getByTestId(`account-credit-${amore.id}`), 'used')).toHaveText('20%')
    downgraded = true
    await relist(page, mock)
    await expect(page.locator('[data-testid^="shared-limit-group-"]')).toHaveCount(0)
    const holder = cardOf(page, 'BPI Amore')
    // The cached pooled figures counted a card Mara no longer manages, so the holder shows its own limit only.
    await expect(cellLabels(holder)).toHaveText(['Balance', 'Limit'])
    await expect(figure(holder, 'limit')).toHaveText('₱50,000.00')
    await expect(page.getByTestId(`account-credit-${amore.id}`)).toHaveCount(0)
    await expect(cellLabels(cardOf(page, 'BPI Rewards'))).toHaveText(['Balance'])
    expect(mock.count('GET', '/cards/credit'), 'the figures it hides are the cached ones').toBe(1)
  })

  test('Shared-limit group hides figures the caller cannot see: made a viewer of the member while a tag is selected', async ({ page }) => {
    const householdTag = household.tags.find((t) => t.name === 'Household')
    if (!householdTag) throw new Error('no Household tag in the household fixture')
    const tags = [householdTag, tripTag]
    const amore = acct({ id: 41, name: 'BPI Amore', account_type: 'credit', balance: -3000, credit_limit: 50000, tags, ...junAdmin })
    const rewards = acct({ id: 42, name: 'BPI Rewards', account_type: 'credit', balance: -700, shares_limit_with_account_id: amore.id, tags, ...junAdmin })
    const viewedRewards: Account = { ...rewards, ...junViewer, shares_limit_with_account_id: null, description: null }
    let downgraded = false
    const mock = await openAccounts(page, {
      accounts: [amore, rewards],
      credits: pooled([amore, rewards], 50000, 40000),
      listed: () => (downgraded ? [amore, viewedRewards] : [amore, rewards]),
    })
    const filter = page.getByLabel('Filter by tag')
    await filter.selectOption({ label: tripTag.name })
    await expect(filter).toHaveValue(String(tripTag.id))
    await expect(figure(page.getByTestId(`account-credit-${amore.id}`), 'used')).toHaveText('20%')
    // Jun makes Mara a viewer of the member. Only the filtered list is asked again: the whole list stays cached.
    downgraded = true
    const before = mock.count('GET', '/accounts/')
    await filter.selectOption({ label: householdTag.name })
    await expect(filter).toHaveValue(String(householdTag.id))
    await expect.poll(() => mock.count('GET', '/accounts/'), 'the filtered list is asked for again').toBe(before + 1)
    await expect(page.locator('[data-testid^="shared-limit-group-"]')).toHaveCount(0)
    const holder = cardOf(page, 'BPI Amore')
    await expect(cellLabels(holder)).toHaveText(['Balance', 'Limit'])
    await expect(page.getByTestId(`account-credit-${amore.id}`)).toHaveCount(0)
    await expect(cellLabels(cardOf(page, 'BPI Rewards'))).toHaveText(['Balance'])
    expect(mock.count('GET', '/cards/credit'), 'the figures it hides are the cached ones').toBe(1)
  })

  test('Shared-limit group keeps its credit while it refreshes after a save', async ({ page }) => {
    const amore = acct({ id: 41, name: 'BPI Amore', account_type: 'credit', balance: -3000, credit_limit: 50000, ...junAdmin })
    const rewards = acct({ id: 42, name: 'BPI Rewards', account_type: 'credit', balance: -700, shares_limit_with_account_id: amore.id, ...junAdmin })
    const savedRewards: Account = { ...rewards, description: 'Online shopping' }
    let saved = false
    await openAccounts(page, {
      accounts: [amore, rewards],
      credits: pooled([amore, rewards], 50000, 40000),
      listed: () => (saved ? [amore, savedRewards] : [amore, rewards]),
      routes: [
        {
          method: 'PUT',
          path: `/accounts/${rewards.id}`,
          body: savedRewards,
          respond: () => {
            saved = true
            return savedRewards
          },
        },
      ],
    })
    const group = page.getByTestId(`shared-limit-group-${amore.id}`)
    await expect(figure(group.getByTestId(`account-credit-${amore.id}`), 'used')).toHaveText('20%')
    // STU-970: the save asks for the credit again; while that request is held, the group keeps the figures it showed.
    let asked = false
    await page.route('**/api/v1/cards/credit', () => {
      asked = true
    })
    await cardOf(group, 'BPI Rewards').getByTestId('account-name').click()
    await page.locator('.modal-backdrop').getByRole('button', { name: 'Edit account', exact: true }).click()
    const form = page.locator('form')
    await form.getByPlaceholder('Add a description for this account').fill('Online shopping')
    await form.getByRole('button', { name: 'Update account' }).click()
    await expect(cardOf(group, 'BPI Rewards').getByTestId('account-description')).toHaveText('Online shopping')
    await expect.poll(() => asked).toBe(true)
    await expect(group.getByTestId(`account-credit-pending-${amore.id}`)).toHaveCount(0)
    await expect(figure(group.getByTestId(`account-credit-${amore.id}`), 'used')).toHaveText('20%')
    await expect(figure(group.getByTestId('credit-section'), 'limit')).toHaveText('₱50,000.00')
  })

  test('Incomplete credit keeps its qualifiers', async ({ page }) => {
    await openAccounts(page, {
      accounts: everyType,
      credits: [creditFor(hsbc, 120000, 90000, { complete: false }), ...pooled([unionBank, amex], 480000, 360000, { complete: false })],
    })
    const card = cardOf(page, 'HSBC Red Mastercard')
    await expect(figure(card, 'available')).toHaveText('at most ₱90,000.00')
    await expect(figure(card, 'used')).toHaveText('at least 25%')
    const header = page.getByTestId(`account-credit-${unionBank.id}`)
    await expect(figure(header, 'available')).toHaveText('at most ₱360,000.00')
    await expect(figure(header, 'used')).toHaveText('at least 25%')
  })

  test('Credit sections show planned payments when supplied', async ({ page }) => {
    const planned = { planned_by: '2026-03-20', available_with_planned: 95000 }
    await openAccounts(page, {
      accounts: everyType,
      credits: [creditFor(hsbc, 120000, 90000, planned), ...pooled([unionBank, amex], 480000, 360000, { ...planned, available_with_planned: 365000 })],
    })
    await expect(cardOf(page, 'HSBC Red Mastercard').getByTestId('credit-with-planned')).toHaveText('₱95,000.00 with planned payment by Mar 20th, 2026')
    const group = page.getByTestId(`shared-limit-group-${unionBank.id}`)
    // Once, under the group's cells, and not on its members.
    await expect(group.getByTestId('credit-with-planned')).toHaveCount(1)
    await expect(group.getByTestId('credit-section').getByTestId('credit-with-planned')).toHaveText('₱365,000.00 with planned payment by Mar 20th, 2026')
    await expect(group.getByTestId('account-card').getByTestId('credit-with-planned')).toHaveCount(0)
    await shot(page, 'planned')
  })

  test('Credit sections show planned payments when supplied: none planned', async ({ page }) => {
    await openAccounts(page, { accounts: everyType, credits: everyTypeCredit })
    await expect(figure(cardOf(page, 'HSBC Red Mastercard'), 'available')).toHaveText('₱90,000.00')
    await expect(figure(page.getByTestId(`account-credit-${unionBank.id}`), 'available')).toHaveText('₱360,000.00')
    await expect(page.getByTestId('credit-with-planned')).toHaveCount(0)
  })

  test('Credit sections show planned payments when supplied: partial snapshots', async ({ page }) => {
    const card = (id: number, name: string) => acct({ id, name, account_type: 'credit', balance: -1000, credit_limit: 10000 })
    // Older or partial responses: a planned payment with no available figure, and one with no date.
    const noAvailable = card(82, 'Card O planned without available')
    const noDate = card(83, 'Card P planned without date')
    const withoutAvailable: Partial<CardCredit> = creditFor(noAvailable, 10000, 6000, { planned_by: '2026-03-20', available_with_planned: 6500 })
    delete withoutAvailable.available_now
    const withoutDate: Partial<CardCredit> = creditFor(noDate, 10000, 6000, { available_with_planned: 6500 })
    delete withoutDate.planned_by
    await openAccounts(page, { accounts: [noAvailable, noDate], credits: [withoutAvailable as CardCredit, withoutDate as CardCredit] })
    // The planned payment still shows without Available beside it.
    const first = cardOf(page, noAvailable.name)
    await expect(cellLabels(first)).toHaveText(['Balance', 'Limit'])
    await expect(first.getByTestId('credit-with-planned')).toHaveText('₱6,500.00 with planned payment by Mar 20th, 2026')
    // With no date there is no line, and the rest of the card still renders.
    const second = cardOf(page, noDate.name)
    await expect(cellLabels(second)).toHaveText(['Balance', 'Available', 'Limit', 'Used'])
    await expect(figure(second, 'available')).toHaveText('₱6,000.00')
    await expect(figure(second, 'used')).toHaveText('40%')
    await expect(second.getByTestId('credit-with-planned')).toHaveCount(0)
  })
})

test.describe('Account card behaviour', () => {
  test('Standalone and grouped account cards preserve modal and transaction navigation', async ({ page }) => {
    await openAccounts(page, {
      accounts: everyType,
      credits: everyTypeCredit,
      routes: [payroll, amex].flatMap((a) => accountDetailRoutes({ ...household, accounts: everyType }, a.id)),
    })
    for (const name of ['BPI Payroll', 'UnionBank Visa', 'Amex Platinum']) {
      const card = cardOf(page, name)
      const opener = card.getByRole('button').first()
      await card.getByTestId('account-name').click()
      await expect(modalHeading(page, name), `a click opens ${name}`).toBeVisible()
      await closeModal(page)
      for (const key of ['Enter', ' ']) {
        await opener.focus()
        await page.keyboard.press(key === ' ' ? 'Space' : key)
        await expect(modalHeading(page, name), `${key === ' ' ? 'Space' : key} opens ${name}`).toBeVisible()
        await closeModal(page)
        await expect(modalHeading(page, name)).toHaveCount(0)
      }
    }
    for (const a of [payroll, amex]) {
      await page.getByTestId(`account-detail-link-${a.id}`).click()
      await expect(page).toHaveURL(new RegExp(`/accounts/${a.id}$`))
      await expect(page.getByRole('heading', { level: 1, name: a.name })).toBeVisible()
      await page.goBack()
      await expect(page.getByTestId('account-card').first()).toBeVisible()
    }
  })

  test('Accounts stat cells and shared-limit groups pass axe', async ({ page }) => {
    await openAccounts(page, { accounts: everyType, credits: everyTypeCredit })
    await expect(page.getByTestId(`shared-limit-group-${unionBank.id}`)).toBeVisible()
    await a11y(page)
    // The standalone state: the holder filtered out, its member alone.
    await page.getByLabel('Filter by tag').selectOption({ label: tripTag.name })
    await expect(cardOf(page, 'UnionBank Visa')).toHaveCount(0)
    await expect(cardOf(page, 'Amex Platinum').getByTestId(`account-shares-limit-${amex.id}`)).toBeVisible()
    await a11y(page)
  })

  test('Accounts stat cells and shared-limit groups pass axe: inactive card contrast', async ({ page }) => {
    await openAccounts(page, { accounts: everyType, credits: everyTypeCredit })
    await page.getByTestId('accounts-inactive-toggle').click()
    const selector = `[data-testid="account-card"][data-account-id="${oldPassbook.id}"]`
    const inactive = page.locator(selector)
    await expect(inactive.getByTestId('account-status').locator('[data-status-word]')).toHaveText('Inactive')
    // The card is quieter through its muted name and status, not through fading the whole card.
    await expect(inactive).toHaveCSS('opacity', '1')
    const { violations } = await new AxeBuilder({ page }).include(selector).withRules(['color-contrast']).analyze()
    expect(violations.flatMap((v) => v.nodes.map((n) => `${v.id} (${v.impact ?? 'unknown'}): ${n.target.join(' ')}`)), 'no contrast issue on the inactive card').toEqual([])
  })

  test('Account cards preserve loading, failure, and restricted-detail states: credit pending', async ({ page }) => {
    await openAccounts(page, { accounts: everyType, credits: 'pending' })
    const card = cardOf(page, 'HSBC Red Mastercard')
    await expect(card.getByTestId(`account-credit-pending-${hsbc.id}`)).toBeVisible()
    await expect(cellLabels(card)).toHaveText(['Balance', 'Limit'])
    const group = page.getByTestId(`shared-limit-group-${unionBank.id}`)
    await expect(group.locator('[data-testid^="account-credit-pending-"]')).toHaveCount(1)
    await expect(group.getByTestId(`account-credit-pending-${unionBank.id}`)).toBeVisible()
    await expect(cellLabels(group.getByTestId('credit-section'))).toHaveText(['Limit'])
    await expect(figure(group.getByTestId('credit-section'), 'limit')).toHaveText('₱480,000.00')
    await expect(figure(cardOf(group, 'UnionBank Visa'), 'balance')).toHaveText('−₱12,000.00')
    await expect(figure(cardOf(group, 'Amex Platinum'), 'balance')).toHaveText('−₱2,500.00')
    await shot(page, 'credit-pending')
  })

  test('Account cards preserve loading, failure, and restricted-detail states: credit failed', async ({ page }) => {
    await openAccounts(page, { accounts: everyType, credits: 'error' })
    const card = cardOf(page, 'HSBC Red Mastercard')
    await expect(card.getByTestId(`account-credit-error-${hsbc.id}`)).toHaveText('Available credit could not be loaded')
    await expect(cellLabels(card)).toHaveText(['Balance', 'Limit'])
    const group = page.getByTestId(`shared-limit-group-${unionBank.id}`)
    await expect(group.locator('[data-testid^="account-credit-error-"]')).toHaveCount(1)
    await expect(group.getByTestId(`account-credit-error-${unionBank.id}`)).toHaveText('Available credit could not be loaded')
    await expect(cellLabels(group.getByTestId('credit-section'))).toHaveText(['Limit'])
    await expect(figure(cardOf(group, 'Amex Platinum'), 'balance')).toHaveText('−₱2,500.00')
    await shot(page, 'credit-failed')
  })

  for (const held of ['pending', 'error'] as const) {
    test(`Account cards preserve loading, failure, and restricted-detail states: redacted holder limit, credit ${held}`, async ({ page }) => {
      const amore = acct({ id: 41, name: 'BPI Amore', account_type: 'credit', balance: -3000, credit_limit: null, ...junViewer })
      const rewards = acct({ id: 42, name: 'BPI Rewards', account_type: 'credit', balance: -700, shares_limit_with_account_id: amore.id, ...junAdmin })
      await openAccounts(page, { accounts: [amore, rewards], credits: held })
      const group = page.getByTestId(`shared-limit-group-${amore.id}`)
      await expect(group.locator(`[data-testid^="account-credit-${held}-"]`)).toHaveCount(1)
      await expect(group.getByTestId(`account-credit-${held}-${amore.id}`)).toBeVisible()
      await expect(group.locator('[data-cell="limit"], [data-cell="available"], [data-cell="used"]')).toHaveCount(0)
      await expect(figure(cardOf(group, 'BPI Rewards'), 'balance')).toHaveText('−₱700.00')
    })
  }

  const ZERO_LIMIT: { state: string; credits: CardCredit[] | Held; fallback: 'unavailable' | Held }[] = [
    { state: 'omitted', credits: [], fallback: 'unavailable' },
    { state: 'pending', credits: 'pending', fallback: 'pending' },
    { state: 'failed', credits: 'error', fallback: 'error' },
  ]
  for (const z of ZERO_LIMIT) {
    test(`Account cards preserve loading, failure, and restricted-detail states: zero holder limit, credit ${z.state}`, async ({ page }) => {
      const holder = acct({ id: 91, name: 'Card U zero limit', account_type: 'credit', balance: 0, credit_limit: 0 })
      const member = acct({ id: 92, name: 'Card V zero member', account_type: 'credit', balance: 0, shares_limit_with_account_id: holder.id })
      await openAccounts(page, { accounts: [holder, member], credits: z.credits })
      const header = page.getByTestId(`shared-limit-group-${holder.id}`).getByTestId('credit-section')
      const fallbacks = '[data-testid^="account-credit-pending-"], [data-testid^="account-credit-error-"], [data-testid^="account-credit-unavailable-"]'
      await expect(header.locator(fallbacks), 'one fallback').toHaveCount(1)
      await expect(header.getByTestId(`account-credit-${z.fallback}-${holder.id}`)).toBeVisible()
      // The supplied zero limit still shows.
      await expect(cellLabels(header)).toHaveText(['Limit'])
      await expect(figure(header, 'limit')).toHaveText('₱0.00')
    })
  }

  const LOAN_STATES = [
    { state: 'loading', loan: 'pending', canView: true, message: 'Loading loan details...' },
    { state: 'failed', loan: 'error', canView: true, message: 'Loan details unavailable.' },
    { state: 'restricted', loan: 'ready', canView: false, message: null },
  ] as const
  for (const s of LOAN_STATES) {
    test(`Account cards preserve loading, failure, and restricted-detail states: loan ${s.state}`, async ({ page }) => {
      const loan = { ...housingLoan, permissions: { ...housingLoan.permissions, can_view_details: s.canView } }
      const mock = await openAccounts(page, { accounts: [payroll, loan], loan: s.loan })
      const card = cardOf(page, loan.name)
      const section = card.getByTestId('loan-section')
      await expect(figure(section, 'balance')).toHaveText('−₱1,180,000.00')
      await expect(cellLabels(card), 'Balance is the only loan figure').toHaveText(['Balance'])
      if (s.message === null) {
        await expect(section.locator('p')).toHaveCount(0)
        expect(mock.count('GET', `/accounts/${loan.id}/loan-schedule`), 'the schedule is not asked for').toBe(0)
      } else {
        await expect(section.getByText(s.message)).toBeVisible()
      }
    })
  }

  test('Accounts layout preserves card metadata and account controls', async ({ page }) => {
    const description = 'Groceries, fuel and tolls'
    let saved = false
    const savedAmex: Account = { ...amex, description }
    const mock = await openAccounts(page, {
      accounts: everyType,
      credits: everyTypeCredit,
      listed: () => (saved ? everyType.map((a) => (a.id === amex.id ? savedAmex : a)) : everyType),
      routes: [
        // The save flips the list the next GET serves.
        {
          method: 'PUT',
          path: `/accounts/${amex.id}`,
          body: savedAmex,
          respond: () => {
            saved = true
            return savedAmex
          },
        },
      ],
    })
    // Metadata on standalone cards and compact members.
    await expect(cardOf(page, 'GCash').getByText('Not counted')).toBeVisible()
    await expect(cardOf(page, 'BDO Joint household').getByTestId('account-role-badge')).toHaveText(/Editor\s*Shared by Jun R\./)
    const member = cardOf(page.getByTestId(`shared-limit-group-${unionBank.id}`), 'Amex Platinum')
    await expect(member.getByTestId('account-description')).toHaveText('Groceries and fuel')
    await expect(member.getByText(tripTag.name)).toBeVisible()

    // The member's modal keeps its contents and actions, and its edit form saves the member.
    await member.getByTestId('account-name').click()
    await expect(modalHeading(page, 'Amex Platinum')).toBeVisible()
    const modal = page.locator('.modal-backdrop')
    await expect(modal.getByRole('link', { name: 'View transactions' }), 'the modal offers View transactions').toBeVisible()
    await expect(modal.getByRole('switch', { name: 'Account active' }), 'the modal offers the status switch').toBeVisible()
    for (const action of ['Edit account', 'Share account', 'Delete account']) {
      await expect(modal.getByRole('button', { name: action, exact: true }), `the modal offers ${action}`).toBeVisible()
    }
    await modal.getByRole('button', { name: 'Edit account', exact: true }).click()
    const form = page.locator('form')
    await expect(form.locator('input[type="text"]').first()).toHaveValue('Amex Platinum')
    const field = form.getByPlaceholder('Add a description for this account')
    await expect(field).toHaveValue('Groceries and fuel')
    await field.fill(description)
    await form.getByRole('button', { name: 'Update account' }).click()
    await expect(member.getByTestId('account-description')).toHaveText(description)
    await expect.poll(() => mock.requests().filter((r) => r.startsWith('PUT ')), 'one update, to the member').toEqual([`PUT /accounts/${amex.id}`])
    await expect.poll(() => mock.bodies('PUT', `/accounts/${amex.id}`)).toEqual([expect.objectContaining({ description })])

    // A loan's modal keeps the existing loan summary, not the list's stat cells.
    await cardOf(page, 'Pag-IBIG housing loan').getByTestId('account-name').click()
    await expect(modalHeading(page, 'Pag-IBIG housing loan')).toBeVisible()
    await expect(modal.getByTestId('loan-section')).toHaveCount(0)
    await expect(modal.locator('[data-cell]')).toHaveCount(0)
    const summary = modal.locator('dl').filter({ has: page.locator('dt', { hasText: 'Owed' }) })
    await expect(summary.locator('dt')).toHaveText(['Owed', 'Payments left', 'Next due'])
    await expect(summary.locator('dd').first()).toHaveText('₱1,180,000.00')
    await expect(summary.locator('dd').first()).toHaveClass(/text-danger/)
    await shot(page, 'loan-modal')
  })

  test('Accounts layout preserves card metadata and account controls: role badges on compact members', async ({ page }) => {
    const amore = acct({ id: 41, name: 'BPI Amore', account_type: 'credit', balance: -3000, credit_limit: 50000, ...junAdmin, tags: [tripTag] })
    const rewards = acct({ id: 42, name: 'BPI Rewards', account_type: 'credit', balance: -700, shares_limit_with_account_id: amore.id, description: 'Online shopping', ...junAdmin })
    await openAccounts(page, { accounts: [amore, rewards], credits: pooled([amore, rewards], 50000, 40000) })
    const group = page.getByTestId(`shared-limit-group-${amore.id}`)
    for (const card of [cardOf(group, 'BPI Amore'), cardOf(group, 'BPI Rewards')]) {
      await expect(card.getByTestId('account-role-badge')).toHaveAttribute('data-role', 'admin')
    }
    await expect(cardOf(group, 'BPI Amore').getByText(tripTag.name)).toBeVisible()
    await expect(cardOf(group, 'BPI Rewards').getByTestId('account-description')).toHaveText('Online shopping')
  })
})
