// The Accounts list (STU-812, rows since STU-995): net worth above the groups, what each row says, and the credit cards
// that share one limit, together in an outlined group under the shared figures. The API is faked in the
// browser with the shared household fixture plus the cards each scenario needs; there is no backend.
import AxeBuilder from '@axe-core/playwright'
import { expect, test } from '@playwright/test'
import type { Locator, Page } from '@playwright/test'
import type { Account, AccountPermissions, AccountRole, CardCredit, HouseholdView, PaginatedResponse, ReceivedShare } from '@tally-trace/shared'
import { a11y } from './support/a11y'
import { actionsButton, backToList, choicesIn, chooseAction, openFromList, pagesOf } from './support/accountPage'
import * as kinds from './support/fixtures/accountPage'
import { limitedLoanSchedule, loanSchedule, seenAs } from './support/fixtures/accountPage'
import { acct, editorPerms, household, housingLoan, householdRoutes, loanScheduleRoute, mockHousehold, noHistoryComparison, ownerPerms, tripTag } from './support/fixtures/household'
import type { HouseholdData } from './support/fixtures/household'
import { addRoutes, apiRoute, errorRoute, queryRoute } from './support/mockApi'
import type { ApiMock, ApiRoute } from './support/mockApi'
import { shot } from './support/shot'
import { hasTag, pickTag } from './support/tagFilter'
import { CREDIT_LINE, NET_WORTH, sameFigures } from './support/fitted'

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
    ...pagesOf(data, listed),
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

const FIGURES = { available: 'credit-available', limit: 'credit-limit', balance: 'account-balance' } as const
/** What a row (or a group's header) says for one figure. */
const figure = (scope: Locator, cell: keyof typeof FIGURES): Locator => scope.getByTestId(FIGURES[cell])

/** The figures in `scope`, by name and in order: exactly these. A phone's row holds some of them back, unseen. */
const expectCells = (scope: Locator, names: string[], message?: string): Promise<void> =>
  expect.poll(() => scope.locator('[data-cell]').evaluateAll((els) => els.map((el) => el.getAttribute('data-cell'))), message).toEqual(names)

const isWide = (page: Page): boolean => (page.viewportSize()?.width ?? 0) >= 768

/** The account ids of the cards in `scope`, in page order. */
const cardIds = async (scope: Locator): Promise<number[]> =>
  (await scope.getByTestId('account-card').evaluateAll((els) => els.map((el) => el.getAttribute('data-account-id')))).map(Number)

/** The Used bar in `scope` is filled to `fill` percent of its track, within a pixel. */
async function expectFill(scope: Locator, fill: number): Promise<void> {
  const bar = scope.getByTestId('credit-used-bar')
  await expect(bar).toHaveCount(1)
  await expect.poll(async () => Number(await bar.getAttribute('data-fill')), 'its fill').toBeCloseTo(fill, 6)
  // A phone's row says what is available and has no bar.
  if (!isWide(bar.page()) && (await bar.evaluate((el) => el.closest('[data-testid="account-card"]') !== null))) {
    await expect(bar).toBeHidden()
    return
  }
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

/** Lists the accounts again (a tag, then All tags), as a later visit would. `GET /cards/credit` is not asked again. */
async function relist(page: Page, mock: ApiMock): Promise<void> {
  const before = mock.count('GET', '/accounts/')
  await pickTag(page, tripTag.name)
  await hasTag(page, tripTag.name)
  await pickTag(page, null)
  await expect.poll(() => mock.count('GET', '/accounts/'), 'the list is asked for again').toBeGreaterThanOrEqual(before + 2)
}

/** What is wrong with the figures in `scope`: one wider than its place, two cells that overlap, one past `scope`. */
const cellProblems = (scope: Locator): Promise<string[]> =>
  scope.evaluate((root) => {
    const out: string[] = []
    const bounds = root.getBoundingClientRect()
    const cells = Array.from(root.querySelectorAll('[data-cell]')).filter((c) => c.getClientRects().length > 0)
    const boxes = cells.map((c) => c.getBoundingClientRect())
    cells.forEach((cell, i) => {
      const name = cell.getAttribute('data-cell')
      for (const part of [cell, ...Array.from(cell.children)]) if (part.scrollWidth > part.clientWidth && part.clientWidth > 0) out.push(`${name}: its figure overflows`)
      const box = boxes[i]
      if (box.left < bounds.left - 0.5 || box.right > bounds.right + 0.5) out.push(`${name}: past its card`)
      boxes.forEach((other, j) => {
        const overlaps = box.left < other.right - 0.5 && other.left < box.right - 0.5 && box.top < other.bottom - 0.5 && other.top < box.bottom - 0.5
        if (j > i && overlaps) out.push(`${name} overlaps ${cells[j].getAttribute('data-cell')}`)
      })
    })
    return out
  })

/** Accounts of every kind that counts differently, in two currencies, and what they come to. */
const DOLLARS = [kinds.checking({ id: 910, name: 'Payoneer', bank: null, currency: 'USD', balance: 1250.3 }), kinds.card({ id: 911, name: 'Chase Visa', bank: null, currency: 'USD', balance: -20.1, credit_limit: null })]
const COUNTED: Account[] = [
  kinds.checking({ id: 901, tags: [tripTag] }),
  kinds.wallet({ id: 902 }),
  kinds.card({ id: 903 }),
  kinds.card({ id: 904, name: 'HSBC paid ahead', balance: 500.1, credit_limit: null }),
  kinds.loan(),
  kinds.checking({ id: 905, name: 'Security Bank overdrawn', balance: -150.25 }),
  kinds.savings({ id: 906, name: 'Joint savings', balance: 10000.05, is_shared: true }),
  seenAs(kinds.savings({ id: 907, name: 'Ana Household', balance: 2000.2 }), 'tag_viewer'),
  kinds.savings({ id: 908, name: 'Closed savings', balance: 999999.99, is_active: false }),
  ...DOLLARS,
]
const PESOS = { net: '−₱1,086,245.50', have: '₱99,516.15', owe: '₱1,185,761.65' }
const USD = { net: '$1,230.20', have: '$1,250.30', owe: '$20.10' }

const worth = (page: Page): Locator => page.getByTestId('net-worth-panel')
async function expectWorth(page: Page, { net, have, owe }: typeof PESOS): Promise<void> {
  await expect(page.getByTestId('accounts-net-worth')).toHaveText(net)
  await expect(page.getByTestId('accounts-have')).toHaveText(have)
  await expect(page.getByTestId('accounts-owe')).toHaveText(owe)
}
const pickCurrency = (page: Page, currency: string): Promise<void> => page.getByTestId('currency-control').getByText(currency, { exact: true }).click()
const lists = (mock: ApiMock): number => mock.count('GET', '/accounts/')

/** Answers the list without a tag as the test says; the filtered one is as served. */
async function wholeList(page: Page, how: 'hold' | 'fail'): Promise<{ answer: () => void; asked: () => number }> {
  let mode: 'hold' | 'fail' | 'serve' = how
  let asked = 0
  let open: () => void = () => undefined
  const gate = new Promise<void>((resolve) => {
    open = resolve
  })
  await page.route(/\/api\/v1\/accounts\/\?/, async (route) => {
    if (new URL(route.request().url()).searchParams.has('tag')) return route.fallback()
    asked += 1
    if (mode === 'fail') return route.fulfill({ status: 500, contentType: 'application/json', body: '{"detail":"The list failed"}' })
    if (mode === 'hold') await gate
    return route.fallback()
  })
  return {
    answer: () => {
      mode = 'serve'
      open()
    },
    asked: () => asked,
  }
}

test.describe('net worth, have and owe', () => {
  test('net worth, have and owe are the sums of the accounts', async ({ page }) => {
    const mock = await openAccounts(page, { accounts: COUNTED })
    await expect(worth(page).getByRole('heading', { level: 2, name: 'Net worth' })).toBeVisible()
    await expectWorth(page, PESOS)
    await expect(worth(page).locator('dt')).toHaveText(['Have', 'Owe'])
    await expect(page.getByTestId('net-worth-whatever-tag')).toHaveCount(0)
    expect(lists(mock), 'the sums ask for nothing of their own').toBe(1)
    // Each currency has its own, and the choice changes only these three.
    await expect(page.getByTestId('loan-next-due'), 'every row has its figures').toHaveCount(1)
    const rows = await page.getByTestId('accounts-region').innerText()
    await pickCurrency(page, 'USD')
    await expectWorth(page, USD)
    expect(await page.getByTestId('accounts-region').innerText()).toBe(rows)
    await pickCurrency(page, 'PHP')
    // A tag narrows the rows, not these.
    await pickTag(page, tripTag.name)
    await expect(page.getByTestId('account-card')).toHaveCount(1)
    await expect(page.getByTestId('net-worth-whatever-tag')).toHaveText('All your accounts, whatever the tag.')
    await expectWorth(page, PESOS)
    await expect.poll(() => lists(mock), 'the filtered list and the whole one, as before').toBe(3)
    await shot(page, 'net-worth')
  })

  test('net worth, have and owe are the figures Home shows', async ({ page }) => {
    // Home's figures as the server adds them up: every balance, and every balance but cards and loans.
    const sums = [
      { currency: 'PHP' as const, total: -1086245.5, liquidity: 99516.15, available_cash: 0 },
      { currency: 'USD' as const, total: 1230.2, liquidity: 1250.3, available_cash: 0 },
    ]
    const { snapshot } = household
    await openAccounts(page, { accounts: COUNTED })
    const served = { ...snapshot, currencies: sums.map((row) => row.currency), balances: { ...snapshot.balances, by_currency: sums } }
    await addRoutes(page, [...householdRoutes(household), apiRoute('GET', '/dashboard/snapshot', served), apiRoute('GET', '/dashboard/comparison', noHistoryComparison(served))])
    const read = async (ids: { net: string; have: string }) => ({ net: await page.getByTestId(ids.net).innerText(), have: await page.getByTestId(ids.have).innerText() })
    const here: unknown[] = []
    for (const [currency, sum] of [['PHP', PESOS], ['USD', USD]] as const) {
      await pickCurrency(page, currency)
      await expectWorth(page, sum)
      here.push(await read({ net: 'accounts-net-worth', have: 'accounts-have' }))
    }
    await page.goto('/')
    for (const [i, currency] of (['PHP', 'USD'] as const).entries()) {
      await pickCurrency(page, currency)
      await expect.poll(() => read({ net: 'net-worth', have: 'leading-figure-amount' }), `Home in ${currency}`).toEqual(here[i])
    }
  })

  test('net worth, have and owe wait for the whole list', async ({ page }) => {
    await openAccounts(page, { accounts: COUNTED })
    const whole = await wholeList(page, 'hold')
    await page.goto(`/accounts?tag=${tripTag.id}`)
    await expect(page.getByTestId('account-card')).toHaveCount(1)
    await expect(page.getByTestId('accounts-net-worth-pending')).toBeVisible()
    await expect(worth(page).locator('[data-fit]'), 'no figure').toHaveCount(0)
    await expect(worth(page)).not.toContainText('₱')
    const held = await worth(page).boundingBox()
    whole.answer()
    await expectWorth(page, PESOS)
    // The currencies come with the list, so the panel grows only by their control.
    const control = await page.getByTestId('currency-control').boundingBox()
    expect((await worth(page).boundingBox())!.height).toBeCloseTo(held!.height + control!.height + 16, 0)
  })

  test('net worth, have and owe say when the whole list failed', async ({ page }) => {
    const mock = await openAccounts(page, { accounts: COUNTED })
    const whole = await wholeList(page, 'fail')
    await page.goto(`/accounts?tag=${tripTag.id}`)
    await expect(worth(page).getByText('Could not load accounts.')).toBeVisible()
    await expect(page.getByText('Could not load accounts.')).toHaveCount(1)
    await expect(page.getByTestId('account-card'), 'the filtered rows show').toHaveCount(1)
    await expect(worth(page).locator('[data-fit]'), 'no figure').toHaveCount(0)
    const others = mock.requests().length
    const asked = whole.asked()
    whole.answer()
    await worth(page).getByRole('button', { name: 'Try again' }).click()
    await expectWorth(page, PESOS)
    expect(whole.asked(), 'the whole list is asked for once more').toBe(asked + 1)
    expect(mock.requests().slice(others), 'and nothing else').toEqual(['GET /accounts/'])
  })

  test('net worth, have and owe are left out for more accounts than were read', async ({ page }) => {
    const wallets = Array.from({ length: 1001 }, (_, i) => acct({ id: 2000 + i, name: `Wallet ${i + 1}`, account_type: 'cash', balance: 1, tags: i === 0 ? [tripTag] : [] }))
    await openAccounts(page, { accounts: wallets })
    await expect(page.getByText('Showing 1000 of 1001 accounts')).toBeVisible()
    await expect(worth(page)).toHaveCount(0)
    await pickTag(page, tripTag.name)
    await expect(page.getByTestId('account-card')).toHaveCount(1)
    await expect(worth(page)).toHaveCount(0)
  })

  test('net worth, have and owe with no accounts, and with none for the tag', async ({ page }) => {
    let accounts: Account[] = [kinds.card({ id: 904, balance: 500.1 })]
    await openAccounts(page, { accounts, listed: () => accounts })
    // Only a card paid ahead: nothing is owed.
    await expectWorth(page, { net: '₱500.10', have: '₱0.00', owe: '₱500.10' })
    await expect(worth(page).locator('dt')).toHaveText(['Have', 'Paid ahead'])
    await pickTag(page, tripTag.name)
    await expect(page.getByText('No accounts have this tag.')).toBeVisible()
    await expectWorth(page, { net: '₱500.10', have: '₱0.00', owe: '₱500.10' })
    accounts = []
    await page.goto('/accounts')
    await expect(page.getByText('No accounts yet. Start by adding your first account.')).toBeVisible()
    await expectWorth(page, { net: '₱0.00', have: '₱0.00', owe: '₱0.00' })
    await expect(page.getByTestId('currency-control')).toHaveCount(0)
    // The page's own list failed: it says so once, and no figure shows.
    const whole = await wholeList(page, 'fail')
    await page.reload()
    await expect(page.getByTestId('accounts-load-error')).toContainText('Could not load accounts.')
    await expect(page.getByText('Could not load accounts.')).toHaveCount(1)
    await expect(worth(page)).toHaveCount(0)
    whole.answer()
    await page.getByTestId('accounts-load-error').getByRole('button', { name: 'Try again' }).click()
    await expectWorth(page, { net: '₱0.00', have: '₱0.00', owe: '₱0.00' })
  })
})

test('groups and sums', async ({ page }) => {
  await openAccounts(page, { accounts: COUNTED, routes: [apiRoute<HouseholdView[]>('GET', '/household/', [{ sharer_id: 1, sharer_name: 'Mara S.', is_self: true }])] })
  /** Every group: its title, its sums and the accounts in it. */
  const groups = () =>
    page.locator('[data-testid^="accounts-group-"]:not([data-testid="accounts-group-sum"])').evaluateAll((els) =>
      els.map((el) => [
        el.querySelector('h2')?.textContent,
        [...el.querySelectorAll('[data-testid="accounts-group-sum"]')].map((sum) => sum.textContent),
        [...el.querySelectorAll('[data-testid="account-card"]')].map((row) => Number(row.getAttribute('data-account-id'))),
      ]),
    )
  await expect.poll(groups).toEqual([
    ['Bank accounts (3)', ['₱84,100.15', '$1,250.30'], [901, 910, 905]],
    // Cards by name, then loans.
    ['Cards and loans (4)', ['Owed ₱1,185,761.65', 'Owed $20.10'], [903, 911, 904, housingLoan.id]],
    ['Wallets and cash (1)', ['₱3,415.75'], [902]],
    ['Shared (2)', [], [907, 906]],
  ])
  const shared = page.getByTestId('accounts-group-shared')
  await expect(shared.getByRole('link', { name: 'Manage household sharing' })).toHaveAttribute('href', '/settings#household-sharing')
  await shot(page, 'groups')
  // The sums are of the rows shown, and a group with none is not shown.
  await pickTag(page, tripTag.name)
  await expect.poll(groups).toEqual([
    ['Bank accounts (1)', ['₱84,250.40'], [901]],
    ['Shared', [], []],
  ])
  await expect(shared.getByText('No shared accounts.')).toBeVisible()
  await expect(shared.getByRole('link', { name: 'Manage household sharing' })).toBeVisible()
})

test('groups and sums: a card paid ahead', async ({ page }) => {
  await openAccounts(page, { accounts: [kinds.card({ id: 904, balance: 500.1 })] })
  await expect(page.getByTestId('accounts-group-sum')).toHaveText('Paid ahead ₱500.10')
})

test('around the groups', async ({ page }) => {
  let left = false
  const shares: ReceivedShare[] = [{ id: 501, account_id: 906, account_name: 'Joint savings', owner_name: 'Ana L.', role: 'viewer', created_at: null }]
  const mock = await openAccounts(page, {
    accounts: COUNTED,
    listed: () => COUNTED.filter((a) => !left || a.id !== 906),
    routes: [
      queryRoute('GET', '/shares/received', () => (left ? [] : shares)),
      { method: 'DELETE', path: '/shares/received/501', body: {}, respond: () => ((left = true), {}) },
    ],
  })
  // In this order: net worth, the groups, the closed list of inactive accounts, the count, what others share.
  const parts = ['net-worth-panel', 'accounts-group-bank', 'accounts-group-owed', 'accounts-group-cash', 'accounts-group-shared', 'accounts-inactive', 'shared-with-me']
  await expect(page.getByTestId('shared-with-me')).toBeVisible()
  const order = () => page.evaluate((ids) => [...document.querySelectorAll('main [data-testid]')].map((el) => el.getAttribute('data-testid') ?? '').filter((id) => ids.includes(id)), parts)
  await expect.poll(order).toEqual(parts)
  await expect(page.getByText('Showing 11 of 11 accounts')).toBeVisible()
  await page.getByRole('button', { name: 'Inactive accounts (1)' }).click()
  await expect(page.getByTestId('accounts-inactive-list').getByTestId('account-name')).toHaveText(['Closed savings'])
  // Leaving asks first, and the list follows.
  await page.getByTestId('shared-with-me-leave').click()
  await page.getByRole('alertdialog').or(page.getByRole('dialog')).getByRole('button', { name: 'Leave', exact: true }).click()
  await expect(page.getByText('Showing 10 of 10 accounts')).toBeVisible()
  await expect(cardOf(page, 'Joint savings')).toHaveCount(0)
  await expect(page.getByTestId('shared-with-me')).toHaveCount(0)
  expect(mock.count('DELETE', '/shares/received/501')).toBe(1)
  await expectWorth(page, { net: '−₱1,096,245.55', have: '₱89,516.10', owe: PESOS.owe })
})

const ROLES: Record<AccountRole, string | null> = { owner: null, admin: 'Admin', editor: 'Editor', viewer: 'Viewer', tag_viewer: 'Household' }
const [HOUSEHOLD_TAG] = household.tags.filter((t) => t.name === 'Household').map(({ id, name, color, is_system }) => ({ id, name, color, is_system }))

test.describe('Account rows', () => {
  /** What the owner's row says for its type; `figures` are the lines at 1440 and at 360 pixels. */
  const TYPES = [
    { make: kinds.checking, label: 'Checking', balance: ['₱84,250.40'] },
    { make: kinds.savings, label: 'Savings', balance: ['₱212,600.00'] },
    {
      make: kinds.card,
      label: 'Credit card',
      balance: ['Owed', '₱6,261.75'],
      figures: { wide: ['₱43,738.25 available', 'of ₱50,000.00', '₱45,000.00 with planned payment by Mar 20th, 2026'], phone: ['₱43,738.25 available'] },
      statement: 'Statement closes on the 20th · due 21 days later',
    },
    { make: kinds.loan, label: 'Loan', balance: ['Owed', '₱1,180,000.00'], figures: { wide: ['Payments left', '217', 'Next due', 'Mar 15, 2026'], phone: ['Next due', 'Mar 15, 2026'] } },
    { make: kinds.wallet, label: 'E-wallet', balance: ['₱3,415.75'] },
    { make: kinds.cash, label: 'Cash', balance: ['₱1,860.00'] },
  ]
  /** The words in `scope` that are on screen, one for each piece of text. */
  const words = (scope: Locator): Promise<string[]> =>
    scope.evaluate((root) => {
      const out: string[] = []
      const walk = (el: Element) => {
        const texts = Array.from(el.childNodes).filter((n) => n.nodeType === Node.TEXT_NODE)
        const own = texts.map((n) => n.textContent ?? '').join('').trim()
        if (own !== '' && el.getClientRects().length > 0 && getComputedStyle(el).visibility === 'visible') out.push(own)
        for (const child of Array.from(el.children)) walk(child)
      }
      walk(root)
      return out
    })

  for (const t of TYPES) {
    const type = t.make().account_type
    test(`rows per type: ${type}`, async ({ page }) => {
      const roles = Object.keys(ROLES) as AccountRole[]
      const accounts = roles.map((role, i) => seenAs(t.make({ id: 801 + i, name: `${t.label} as ${role}`, description: 'For the house', tags: [HOUSEHOLD_TAG] }), role))
      // The API answers for the cards the caller manages, and for the loans whose details they may see.
      const managed = accounts.filter((a) => type === 'credit' && a.permissions.can_edit_settings)
      const readable = accounts.filter((a) => type === 'loan' && a.permissions.can_view_details)
      const mock = await openAccounts(page, {
        accounts,
        credits: managed.map((a) => creditFor(a, 50000, 43738.25, { planned_by: '2026-03-20', available_with_planned: 45000 })),
        routes: readable.map((a) => apiRoute('GET', `/accounts/${a.id}/loan-schedule`, a.my_role === 'viewer' ? limitedLoanSchedule : loanSchedule())),
      })
      for (const width of [1440, 360]) {
        await page.setViewportSize({ width, height: 900 })
        const wide = width === 1440
        for (const [i, role] of roles.entries()) {
          const account = accounts[i]
          const row = cardOf(page, account.name)
          const about = `${account.name} at ${width}`
          await expect(row.getByTestId('account-type-tile'), about).toHaveAttribute('data-type', type)
          await expect(row.locator('[data-account-mark="bank"]'), about).toHaveCount(account.bank ? 1 : 0)
          await expect(row.locator('[data-cell="balance"] [data-card-network]'), about).toHaveCount(account.card_network ? 1 : 0)
          const figures = t.figures && (type === 'credit' ? managed : readable).includes(account) ? t.figures[wide ? 'wide' : 'phone'] : []
          const forecast = account.is_spending_wallet ? ['Not in Forecast'] : []
          await expect.poll(() => words(row), about).toEqual([
            account.name,
            t.label,
            'PHP',
            ...(wide ? [] : forecast),
            ...(ROLES[role] === null ? [] : [ROLES[role], 'Shared by Ana L.']),
            ...(wide && account.description ? [account.description] : []),
            ...(wide && t.statement && account.billing_cycle_start ? [t.statement] : []),
            ...(wide ? [...forecast, 'Household'] : []),
            ...figures,
            ...t.balance,
          ])
          await expect(row.getByTestId('credit-used-bar').filter({ visible: true }), about).toHaveCount(wide && figures.length > 0 && type === 'credit' ? 1 : 0)
          await expect.poll(() => cellProblems(row), `${about}: every figure is in its place`).toEqual([])
        }
        await expect(page.getByText('Not counted')).toHaveCount(0)
        await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), 'the page is no wider than the screen').toBe(0)
      }
      // One read for each loan whose details the caller may see, and none for the one seen through a Household.
      expect(mock.requests().filter((r) => r.includes('loan-schedule')).sort()).toEqual(readable.map((a) => `GET /accounts/${a.id}/loan-schedule`))
      await shot(page, `type-${type}`)
    })
  }

  test('rows per type: no status word on a row', async ({ page }) => {
    await openAccounts(page, { accounts: everyType, credits: everyTypeCredit })
    await page.getByTestId('accounts-inactive-toggle').click()
    await expect(cardOf(page, 'Old passbook')).toBeVisible()
    await expect(page.getByTestId('account-card')).toHaveCount(everyType.length)
    await expect(page.getByTestId('account-card').getByText(/^(Active|Inactive)$/)).toHaveCount(0)
    // The group's members have the same line, and no figure but their balance.
    const group = page.getByTestId(`shared-limit-group-${unionBank.id}`)
    for (const name of ['UnionBank Visa', 'Amex Platinum']) {
      const member = cardOf(group, name)
      await expect(member.getByTestId('account-type')).toHaveText('Credit card')
      await expect(member.getByTestId('account-currency')).toHaveText('PHP')
      await expectCells(member, ['balance'], `${name} shows only its balance`)
    }
  })

  test('Credit card shows the used bar and statement days', async ({ page }) => {
    await openAccounts(page, { accounts: everyType, credits: everyTypeCredit })
    const card = cardOf(page, 'HSBC Red Mastercard')
    await expectFill(card, 25)
    await expectFill(card, 25)
    await expect(card.getByTestId('account-statement')).toHaveText('Statement closes on the 20th · due 21 days later')
    await shot(page, 'credit-card')
  })

  test('Used credit bounds the bar', async ({ page }) => {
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
      { a: normal, cells: ['available', 'limit', 'used', 'balance'], available: '₱6,000.00 available', fill: 40 },
      { a: missing, cells: ['balance'] },
      { a: zero, cells: ['available', 'limit', 'balance'], available: '₱0.00 available', limit: 'of ₱0.00' },
      { a: over, cells: ['available', 'limit', 'used', 'balance'], available: '−₱2,000.00 available', fill: 100 },
      { a: above, cells: ['available', 'limit', 'used', 'balance'], available: '₱12,000.00 available', fill: 0 },
      { a: incomplete, cells: ['available', 'limit', 'used', 'balance'], available: 'at most ₱6,000.00 available', fill: 40 },
      { a: noSnapshot, cells: ['limit', 'balance'], limit: 'Limit ₱10,000.00' },
      { a: fullyUsed, cells: ['available', 'limit', 'used', 'balance'], available: '₱0.00 available', fill: 100 },
      { a: twoThirds, cells: ['available', 'limit', 'used', 'balance'], available: '₱10,000.00 available', limit: 'of ₱30,000.00', fill: 200 / 3 },
      { a: twoThirdsIncomplete, cells: ['available', 'limit', 'used', 'balance'], available: 'at most ₱10,000.00 available', fill: 200 / 3 },
      // A little past either edge fills the bar as the edge does.
      { a: justOverpaid, cells: ['available', 'limit', 'used', 'balance'], available: '₱10,025.00 available', fill: 0 },
      { a: justOver, cells: ['available', 'limit', 'used', 'balance'], available: '−₱25.00 available', fill: 100 },
      { a: nullAvailable, cells: ['limit', 'balance'], limit: 'Limit ₱10,000.00' },
      { a: absentAvailable, cells: ['limit', 'balance'], limit: 'Limit ₱10,000.00' },
    ]
    for (const c of cases) {
      const scope = cardOf(page, c.a.name)
      await expectCells(scope, c.cells, `${c.a.name}: its cells`)
      await expect(figure(scope, 'balance'), `${c.a.name}: Balance`).toHaveText('₱1,000.00')
      if (c.available !== undefined) await expect(figure(scope, 'available'), `${c.a.name}: Available`).toHaveText(c.available)
      if (c.limit !== undefined) await expect(figure(scope, 'limit'), `${c.a.name}: Limit`).toHaveText(c.limit)
      if (c.fill !== undefined) await expectFill(scope, c.fill)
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
    await expect(figure(card, 'limit')).toHaveText('of ₱1,975,308,642,197.52')
    await expect(figure(card, 'available')).toHaveText('−₱987,654,321,098.76 available')
    await expectFill(card, 100)
    for (const scope of [card, page.getByTestId(`shared-limit-group-${bigHolder.id}`), cardOf(page, 'Large savings')]) {
      await expect.poll(() => cellProblems(scope), 'every figure stays inside its own cell').toEqual([])
    }
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth), 'no sideways scroll').toBeLessThanOrEqual(0)
    await shot(page, 'large-figures')
  })

  test('Only a balance below zero is red, and never what is owed', async ({ page }) => {
    // A card over its limit (a negative Available), a card paid ahead, and a checking account below zero.
    const overLimit = acct({ id: 82, name: 'Card P over limit', account_type: 'credit', balance: 0, credit_limit: 10000 })
    const paidAhead = acct({ id: 83, name: 'Card Q paid ahead', account_type: 'credit', balance: 500, credit_limit: 10000 })
    const overdrawn = acct({ id: 88, name: 'Security Bank overdrawn', account_type: 'checking', balance: -150.25 })
    await openAccounts(page, {
      accounts: [payroll, hsbc, housingLoan, unionBank, amex, overLimit, paidAhead, overdrawn],
      credits: [...everyTypeCredit, creditFor(overLimit, 10000, -2000), creditFor(paidAhead, 10000, 10500)],
    })
    const balances = [
      ['HSBC Red Mastercard', 'Owed', '₱18,742.30'],
      ['Card P over limit', 'Owed', '₱0.00'],
      ['Card Q paid ahead', 'Paid ahead', '₱500.00'],
      ['Pag-IBIG housing loan', 'Owed', '₱1,180,000.00'],
    ]
    for (const [name, label, amount] of balances) {
      await expect(cardOf(page, name).getByTestId('account-balance-label')).toHaveText(label)
      await expect(figure(cardOf(page, name), 'balance')).toHaveText(amount)
    }
    await expect(figure(cardOf(page, 'Card P over limit'), 'available')).toHaveText('−₱2,000.00 available')
    // Net worth is below zero too: 84,250.40 − 150.25 less 1,212,742.30.
    await expect.poll(async () => (await redTexts(page)).sort()).toEqual(['account-balance: −₱150.25', 'accounts-net-worth: −₱1,128,642.15'].sort())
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
      await expectCells(cardOf(page, c.a.name), ['limit', 'balance'], `${c.a.name}: its cells`)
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
    await expectCells(header, ['available', 'limit', 'used'])
    await expect(figure(header, 'available')).toHaveText('₱360,000.00 available')
    await expect(figure(header, 'limit')).toHaveText('of ₱480,000.00')
    await expectFill(header, 25)
    await expectFill(group, 25)
    // Its members, holder first: their line and their own balance, and no Limit cell.
    await expect.poll(() => cardIds(group)).toEqual([unionBank.id, amex.id])
    await expect(group.getByTestId(`account-holds-limit-${unionBank.id}`)).toHaveText('Holds the limit')
    await expect(group.getByTestId(`account-shares-limit-${amex.id}`)).toHaveText("Uses UnionBank Visa's limit")
    await expect(figure(cardOf(group, 'UnionBank Visa'), 'balance')).toHaveText('₱12,000.00')
    await expect(figure(cardOf(group, 'Amex Platinum'), 'balance')).toHaveText('₱2,500.00')
    await expect(group.getByTestId('account-card').locator('[data-cell="limit"]')).toHaveCount(0)
    await expect(page.getByText('Limit: Shared')).toHaveCount(0)
    // The group stands where its holder sorts (after HSBC), and the counts count cards.
    await expect.poll(() => cardIds(page.getByTestId('accounts-group-owed'))).toEqual([hsbc.id, unionBank.id, amex.id, housingLoan.id])
    await expect(page.getByTestId('accounts-group-owed').getByRole('heading', { level: 2 })).toHaveText('Cards and loans (4)')
    // The inactive card stands in the drawer, closed here, so it is not in a group.
    await expect(page.getByTestId('accounts-inactive-toggle')).toHaveText(/Inactive accounts \(1\)/)
    await page.getByTestId('accounts-inactive-toggle').click()
    for (const a of everyType) await expect(page.locator(`[data-testid="account-card"][data-account-id="${a.id}"]`), `${a.name} appears once`).toHaveCount(1)
    await shot(page, 'group')
  })

  test('Shared-limit cards preserve section placement, order, and counts', async ({ page }) => {
    // A holder with a member in each of two groups, and a holder whose only member is in the other group.
    const securityBank = acct({ id: 23, name: 'Security Bank Mastercard', account_type: 'credit', balance: -800, shares_limit_with_account_id: unionBank.id, is_shared: true })
    const metrobank = acct({ id: 31, name: 'Metrobank Titanium', account_type: 'credit', balance: -4000, credit_limit: 200000 })
    const rcbc = acct({ id: 32, name: 'RCBC Flex', account_type: 'credit', balance: -600, shares_limit_with_account_id: metrobank.id, is_shared: true })
    const accounts = [payroll, hsbc, unionBank, amex, securityBank, metrobank, rcbc]
    await openAccounts(page, {
      accounts,
      credits: [creditFor(hsbc, 120000, 90000), ...pooled([unionBank, amex, securityBank], 480000, 360000), ...pooled([metrobank, rcbc], 200000, 150000)],
    })
    const owed = page.getByTestId('accounts-group-owed')
    const shared = page.getByTestId('accounts-group-shared')
    // Cards and loans: HSBC, then Metrobank alone (its member is in Shared), then the UnionBank group where UnionBank sorts.
    await expect.poll(() => cardIds(page.getByTestId('accounts-group-owed'))).toEqual([hsbc.id, metrobank.id, unionBank.id, amex.id])
    await expect(page.locator('[data-testid^="shared-limit-group-"]')).toHaveCount(1)
    await expect.poll(() => cardIds(page.getByTestId(`shared-limit-group-${unionBank.id}`))).toEqual([unionBank.id, amex.id])
    const metrobankCard = cardOf(owed, 'Metrobank Titanium')
    await expectCells(metrobankCard, ['available', 'limit', 'used', 'balance'], 'a holder with no member in its group stands alone, with its own limit')
    await expect(figure(metrobankCard, 'limit')).toHaveText('of ₱200,000.00')
    // Shared: each member away from its holder alone, once, with its line, the API's figures and no Limit cell.
    await expect.poll(() => cardIds(page.getByTestId('accounts-group-shared'))).toEqual([rcbc.id, securityBank.id])
    for (const [member, holder, available] of [[rcbc, 'Metrobank Titanium', '₱150,000.00 available'], [securityBank, 'UnionBank Visa', '₱360,000.00 available']] as const) {
      const card = cardOf(shared, member.name)
      await expect(card.getByTestId(`account-shares-limit-${member.id}`)).toHaveText(`Uses ${holder}'s limit`)
      await expectCells(card, ['available', 'used', 'balance'], `${member.name}: no Limit cell`)
      await expect(figure(card, 'available')).toHaveText(available)
      await expectFill(card, 25)
    }
    for (const a of accounts) await expect(page.locator(`[data-testid="account-card"][data-account-id="${a.id}"]`), `${a.name} appears once`).toHaveCount(1)
    await expect(owed.getByRole('heading', { level: 2 })).toHaveText('Cards and loans (4)')
    await expect(shared.getByRole('heading', { level: 2 })).toHaveText('Shared (2)')
    await shot(page, 'placement')
  })

  test('Shared-limit member shows alone when its holder is filtered out', async ({ page }) => {
    const member = { ...amex, balance: -500 }
    await openAccounts(page, { accounts: [unionBank, member], credits: pooled([unionBank, member], 10000, 7500) })
    await expect(page.getByTestId(`shared-limit-group-${unionBank.id}`)).toBeVisible()
    await pickTag(page, tripTag.name)
    await expect(cardOf(page, 'UnionBank Visa')).toHaveCount(0)
    const card = cardOf(page, 'Amex Platinum')
    await expect(card).toHaveCount(1)
    await expect(page.locator('[data-testid^="shared-limit-group-"]')).toHaveCount(0)
    await expect(card.getByTestId(`account-shares-limit-${member.id}`)).toHaveText("Uses UnionBank Visa's limit")
    await expectCells(card, ['available', 'used', 'balance'])
    await expect(figure(card, 'balance')).toHaveText('₱500.00')
    await expect(figure(card, 'available')).toHaveText('₱7,500.00 available')
    await expectFill(card, 25)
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
    await expectCells(card, ['balance'])
    await expect(figure(card, 'balance')).toHaveText('₱500.00')
  })

  test('Shared-limit member shows alone when its holder is filtered out: a holder past the first hundred accounts', async ({ page }) => {
    // 120 wallets come before the holder in the list the API serves, so a request for 100 accounts would miss it.
    const wallets = Array.from({ length: 120 }, (_, i) => acct({ id: 1000 + i, name: `Wallet ${i + 1}`, account_type: 'cash', balance: 0 }))
    await openAccounts(page, { accounts: [...wallets, unionBank, amex], credits: [] })
    await pickTag(page, tripTag.name)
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
      await expectCells(card, ['available', 'used', 'balance'])
      await expect(figure(card, 'available')).toHaveText('₱7,500.00 available')
      await expectFill(card, 25)
      await expectFill(card, 25)
    }
    // The list stops short of the holder, so its absence says nothing about the caller's access: the API's figures show.
    await expectFigures()
    await pickTag(page, tripTag.name)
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
    await expectFill(page.getByTestId(`account-credit-${unionBank.id}`), 25)
    unshared = true
    await relist(page, mock)
    const card = cardOf(page, 'Amex Platinum')
    await expect(cardOf(page, 'UnionBank Visa')).toHaveCount(0)
    await expectCells(card, ['balance'])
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
    await expectCells(header, ['limit'])
    await expect(figure(header, 'limit')).toHaveText('Limit ₱50,000.00')
    const redacted = cardOf(page, 'BPI Edge')
    await expect(group.locator(`[data-account-id="${edge.id}"]`)).toHaveCount(0)
    await expect(redacted.locator('[data-testid^="account-shares-limit-"]')).toHaveCount(0)
    await expectCells(redacted, ['balance'], 'the redacted card shows its balance only')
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
    await expectFill(group.getByTestId(`account-credit-${amore.id}`), 20)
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
    await expectFill(page.getByTestId(`account-credit-${amore.id}`), 20)
    downgraded = true
    await relist(page, mock)
    await expect(page.locator('[data-testid^="shared-limit-group-"]')).toHaveCount(0)
    const holder = cardOf(page, 'BPI Amore')
    // The cached pooled figures counted a card Mara no longer manages, so the holder shows its own limit only.
    await expectCells(holder, ['limit', 'balance'])
    await expect(figure(holder, 'limit')).toHaveText('Limit ₱50,000.00')
    await expect(page.getByTestId(`account-credit-${amore.id}`)).toHaveCount(0)
    await expectCells(cardOf(page, 'BPI Rewards'), ['balance'])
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
    await pickTag(page, tripTag.name)
    await hasTag(page, tripTag.name)
    await expectFill(page.getByTestId(`account-credit-${amore.id}`), 20)
    // Jun makes Mara a viewer of the member. Only the filtered list is asked again: the whole list stays cached.
    downgraded = true
    const before = mock.count('GET', '/accounts/')
    await pickTag(page, householdTag.name)
    await hasTag(page, householdTag.name)
    await expect.poll(() => mock.count('GET', '/accounts/'), 'the filtered list is asked for again').toBe(before + 1)
    await expect(page.locator('[data-testid^="shared-limit-group-"]')).toHaveCount(0)
    const holder = cardOf(page, 'BPI Amore')
    await expectCells(holder, ['limit', 'balance'])
    await expect(page.getByTestId(`account-credit-${amore.id}`)).toHaveCount(0)
    await expectCells(cardOf(page, 'BPI Rewards'), ['balance'])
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
    await expectFill(group.getByTestId(`account-credit-${amore.id}`), 20)
    // STU-970: the save asks for the credit again; while that request is held, the group keeps the figures it showed.
    let asked = false
    await page.route('**/api/v1/cards/credit', () => {
      asked = true
    })
    await cardOf(group, 'BPI Rewards').getByTestId('account-name').click()
    await chooseAction(page, 'Edit account')
    const form = page.locator('form')
    await form.getByPlaceholder('Add a description for this account').fill('Online shopping')
    await form.getByRole('button', { name: 'Update account' }).click()
    await expect(form).toHaveCount(0)
    await backToList(page)
    await expect(cardOf(group, 'BPI Rewards').getByTestId('account-description')).toHaveText('Online shopping')
    await expect.poll(() => asked).toBe(true)
    await expect(group.getByTestId(`account-credit-pending-${amore.id}`)).toHaveCount(0)
    await expectFill(group.getByTestId(`account-credit-${amore.id}`), 20)
    await expect(figure(group.getByTestId('credit-section'), 'limit')).toHaveText('of ₱50,000.00')
  })

  test('Incomplete credit keeps its qualifiers', async ({ page }) => {
    await openAccounts(page, {
      accounts: everyType,
      credits: [creditFor(hsbc, 120000, 90000, { complete: false }), ...pooled([unionBank, amex], 480000, 360000, { complete: false })],
    })
    const card = cardOf(page, 'HSBC Red Mastercard')
    await expect(figure(card, 'available')).toHaveText('at most ₱90,000.00 available')
    await expectFill(card, 25)
    const header = page.getByTestId(`account-credit-${unionBank.id}`)
    await expect(figure(header, 'available')).toHaveText('at most ₱360,000.00 available')
    await expectFill(header, 25)
  })

  test('Credit sections show planned payments when supplied', async ({ page }) => {
    const planned = { planned_by: '2026-03-20', available_with_planned: 95000 }
    await openAccounts(page, {
      accounts: everyType,
      credits: [creditFor(hsbc, 120000, 90000, planned), ...pooled([unionBank, amex], 480000, 360000, { ...planned, available_with_planned: 365000 })],
    })
    await expect(cardOf(page, 'HSBC Red Mastercard').getByTestId('credit-with-planned')).toHaveText('₱95,000.00 with planned payment by Mar 20th, 2026')
    const group = page.getByTestId(`shared-limit-group-${unionBank.id}`)
    // Once, under the group's figures, and not on its members.
    await expect(group.getByTestId('credit-with-planned')).toHaveCount(1)
    await expect(group.getByTestId('credit-section').getByTestId('credit-with-planned')).toHaveText('₱365,000.00 with planned payment by Mar 20th, 2026')
    await expect(group.getByTestId('account-card').getByTestId('credit-with-planned')).toHaveCount(0)
    await shot(page, 'planned')
  })

  test('Credit sections show planned payments when supplied: none planned', async ({ page }) => {
    await openAccounts(page, { accounts: everyType, credits: everyTypeCredit })
    await expect(figure(cardOf(page, 'HSBC Red Mastercard'), 'available')).toHaveText('₱90,000.00 available')
    await expect(figure(page.getByTestId(`account-credit-${unionBank.id}`), 'available')).toHaveText('₱360,000.00 available')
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
    await expectCells(first, ['limit', 'balance'])
    await expect(first.getByTestId('credit-with-planned')).toHaveText('₱6,500.00 with planned payment by Mar 20th, 2026')
    // With no date there is no line, and the rest of the card still renders.
    const second = cardOf(page, noDate.name)
    await expectCells(second, ['available', 'limit', 'used', 'balance'])
    await expect(figure(second, 'available')).toHaveText('₱6,000.00 available')
    await expectFill(second, 40)
    await expect(second.getByTestId('credit-with-planned')).toHaveCount(0)
  })
})

test.describe('Account card behaviour', () => {
  test('a row opens its account: one keyboard stop each', async ({ page }) => {
    await openAccounts(page, { accounts: everyType, credits: everyTypeCredit })
    await expect(cardOf(page, 'Pag-IBIG housing loan').getByTestId('loan-payments-left')).toHaveText('217')
    const rows = await cardIds(page.getByTestId('accounts-group-owed'))
    expect(rows).toHaveLength(4)
    const focused = () => page.evaluate(() => [document.activeElement?.getAttribute('data-testid'), document.activeElement?.closest('[data-testid="account-card"]')?.getAttribute('data-account-id')])
    await page.getByTestId(`account-detail-link-${rows[0]}`).focus()
    for (const id of rows) {
      await expect.poll(focused).toEqual([`account-detail-link-${id}`, String(id)])
      await page.keyboard.press('Tab')
    }
  })

  test('a row opens its account', async ({ page }) => {
    await openAccounts(page, { accounts: everyType, credits: everyTypeCredit })
    for (const a of [payroll, housingLoan, unionBank, amex, joint]) {
      const card = cardOf(page, a.name)
      const opener = card.getByRole('link')
      await expect(opener, 'the whole card is one link').toHaveCount(1)
      await expect(card.getByRole('button')).toHaveCount(0)
      for (const by of ['name', 'corner', 'amount', 'Enter'] as const) {
        if (by === 'name') await card.getByTestId('account-name').click()
        else if (by === 'amount') await figure(card, 'balance').click()
        else if (by === 'corner') await opener.click({ position: { x: 4, y: 4 } })
        else {
          await opener.focus()
          await page.keyboard.press('Enter')
        }
        await expect(page).toHaveURL(new RegExp(`/accounts/${a.id}$`))
        await expect(page.getByRole('heading', { level: 1, name: a.name }), `${by} opens ${a.name}`).toBeVisible()
        await expect(page.getByRole('dialog')).toHaveCount(0)
        await page.goBack()
        await expect(opener, 'focus is back on the card').toBeFocused()
      }
    }
  })

  test('Account rows and shared-limit groups pass axe', async ({ page }) => {
    await openAccounts(page, { accounts: everyType, credits: everyTypeCredit })
    await expect(page.getByTestId(`shared-limit-group-${unionBank.id}`)).toBeVisible()
    await a11y(page)
    // The standalone state: the holder filtered out, its member alone.
    await pickTag(page, tripTag.name)
    await expect(cardOf(page, 'UnionBank Visa')).toHaveCount(0)
    await expect(cardOf(page, 'Amex Platinum').getByTestId(`account-shares-limit-${amex.id}`)).toBeVisible()
    await a11y(page)
  })

  test('Account rows and shared-limit groups pass axe: inactive card contrast', async ({ page }) => {
    await openAccounts(page, { accounts: everyType, credits: everyTypeCredit })
    await page.getByTestId('accounts-inactive-toggle').click()
    const selector = `[data-testid="account-card"][data-account-id="${oldPassbook.id}"]`
    const inactive = page.locator(selector)
    await expect(inactive).toBeVisible()
    // The row is quieter through its muted name, not through fading the whole row.
    await expect(inactive).toHaveCSS('opacity', '1')
    const { violations } = await new AxeBuilder({ page }).include(selector).withRules(['color-contrast']).analyze()
    expect(violations.flatMap((v) => v.nodes.map((n) => `${v.id} (${v.impact ?? 'unknown'}): ${n.target.join(' ')}`)), 'no contrast issue on the inactive card').toEqual([])
  })

  test('Account cards preserve loading, failure, and restricted-detail states: credit pending', async ({ page }) => {
    await openAccounts(page, { accounts: everyType, credits: 'pending' })
    const card = cardOf(page, 'HSBC Red Mastercard')
    await expect(card.getByTestId(`account-credit-pending-${hsbc.id}`)).toBeVisible()
    await expectCells(card, ['limit', 'balance'])
    const group = page.getByTestId(`shared-limit-group-${unionBank.id}`)
    await expect(group.locator('[data-testid^="account-credit-pending-"]')).toHaveCount(1)
    await expect(group.getByTestId(`account-credit-pending-${unionBank.id}`)).toBeVisible()
    await expectCells(group.getByTestId('credit-section'), ['limit'])
    await expect(figure(group.getByTestId('credit-section'), 'limit')).toHaveText('Limit ₱480,000.00')
    await expect(figure(cardOf(group, 'UnionBank Visa'), 'balance')).toHaveText('₱12,000.00')
    await expect(figure(cardOf(group, 'Amex Platinum'), 'balance')).toHaveText('₱2,500.00')
    await shot(page, 'credit-pending')
  })

  test('Account cards preserve loading, failure, and restricted-detail states: credit failed', async ({ page }) => {
    await openAccounts(page, { accounts: everyType, credits: 'error' })
    const card = cardOf(page, 'HSBC Red Mastercard')
    await expect(card.getByTestId(`account-credit-error-${hsbc.id}`)).toHaveText('Available credit could not be loaded')
    await expectCells(card, ['limit', 'balance'])
    const group = page.getByTestId(`shared-limit-group-${unionBank.id}`)
    await expect(group.locator('[data-testid^="account-credit-error-"]')).toHaveCount(1)
    await expect(group.getByTestId(`account-credit-error-${unionBank.id}`)).toHaveText('Available credit could not be loaded')
    await expectCells(group.getByTestId('credit-section'), ['limit'])
    await expect(figure(cardOf(group, 'Amex Platinum'), 'balance')).toHaveText('₱2,500.00')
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
      await expect(figure(cardOf(group, 'BPI Rewards'), 'balance')).toHaveText('₱700.00')
    })
  }

  for (const width of [1440, 768, 360]) {
    test(`Account cards preserve loading, failure, and restricted-detail states: rows keep their height at ${width}`, async ({ page }) => {
      await page.setViewportSize({ width, height: 900 })
      // Nothing but a short name, so the figures alone decide the row's height. Their planned payments are long.
      const bare = (id: number, name: string, over: Partial<Account> = {}) => acct({ id, name, account_type: 'credit', balance: -500, ...over })
      const atMost = bare(51, 'Visa', { credit_limit: 150000 })
      const millions = bare(52, 'Amex', { credit_limit: 1500000 })
      const holder = bare(53, 'JCB', { credit_limit: 480000 })
      const planned = { planned_by: '2026-09-20' }
      const credits = [
        creditFor(atMost, 150000, 143738.25, { ...planned, available_with_planned: 145000, complete: false }),
        creditFor(millions, 1500000, 1243738.25, { ...planned, available_with_planned: 1245000 }),
        ...pooled([holder, bare(54, 'UnionPay', { shares_limit_with_account_id: holder.id })], 480000, 343738.25, { ...planned, available_with_planned: 345000, complete: false }),
      ]
      const accounts = [payroll, atMost, millions, holder, bare(54, 'UnionPay', { shares_limit_with_account_id: holder.id }), hsbc, housingLoan]
      await openAccounts(page, { accounts, credits: [...credits, creditFor(hsbc, 120000, 90000)] })
      // The same visit again, with both replies as the test says: held, failed, or as served.
      let how: 'hold' | 'fail' | 'serve' = 'hold'
      let release: () => void = () => undefined
      let gate = Promise.resolve()
      const hold = () => {
        how = 'hold'
        gate = new Promise<void>((resolve) => {
          release = resolve
        })
      }
      const answer = (as: 'fail' | 'serve') => {
        how = as
        release()
      }
      for (const url of ['**/api/v1/cards/credit', '**/loan-schedule'])
        await page.route(url, async (route) => {
          if (how === 'hold') await gate
          return how === 'fail' ? route.fulfill({ status: 500, contentType: 'application/json', body: '{"detail":"It failed"}' }) : route.fallback()
        })
      const heights = () =>
        page.locator('[data-testid="account-card"], [data-testid^="shared-limit-group-"]').evaluateAll((els) => els.map((el) => `${el.querySelector('[data-testid="account-name"]')?.textContent}: ${Math.round(el.getBoundingClientRect().height)}`))
      const waits = async () => {
        await expect(page.getByTestId(`account-credit-pending-${atMost.id}`)).toBeVisible()
        await expect(page.getByText('Loading loan details...')).toBeVisible()
      }
      const arrived = async () => {
        await expect(figure(cardOf(page, 'Visa'), 'available')).toHaveText('at most ₱143,738.25 available')
        await expect(cardOf(page, 'Visa').getByTestId('credit-with-planned')).toHaveText('₱145,000.00 with planned payment by Sep 20th, 2026')
        await expect(page.getByTestId('loan-next-due')).toHaveText('Mar 15, 2026')
      }
      hold()
      await page.reload()
      await waits()
      const before = await heights()
      answer('serve')
      await arrived()
      expect(await heights(), 'the figures arrived').toEqual(before)
      // None of it is cut.
      expect(await page.locator('[data-testid="credit-section"] *').evaluateAll((els) => els.filter((el) => el.clientWidth > 0 && el.scrollWidth > el.clientWidth).map((el) => el.textContent))).toEqual([])

      hold()
      await page.reload()
      await waits()
      answer('fail')
      await expect(page.getByTestId(`account-credit-error-${atMost.id}`)).toBeVisible()
      await expect(page.getByText('Loan details unavailable.')).toBeVisible()
      await expect(page.getByRole('button', { name: 'Try again' })).toHaveCount(2)
      expect(await heights(), 'they failed').toEqual(before)
      hold()
      // Each button leaves while its read is under way.
      await page.getByRole('button', { name: 'Try again' }).first().click()
      await expect(page.getByRole('button', { name: 'Try again' })).toHaveCount(1)
      await page.getByRole('button', { name: 'Try again' }).click()
      await waits()
      expect(await heights(), 'they were asked for again').toEqual(before)
      answer('serve')
      await arrived()
      expect(await heights(), 'they arrived after that').toEqual(before)
    })
  }

  test('Account cards preserve loading, failure, and restricted-detail states: try again asks only for what failed', async ({ page }) => {
    const mock = await openAccounts(page, { accounts: everyType, credits: 'error', loan: 'error' })
    const since = () => mock.requests().slice(seen)
    let seen = 0
    const loanAgain = page.getByTestId('load-failed').filter({ hasText: 'Could not load the loan details for Pag-IBIG housing loan.' }).getByRole('button', { name: 'Try again' })
    await expect(loanAgain).toBeVisible()
    await expect(page.getByTestId('account-card').getByRole('button'), 'no row has a button').toHaveCount(0)
    await expect(page.getByText('Could not load card credit.')).toBeVisible()
    seen = mock.requests().length
    await addRoutes(page, [loanScheduleRoute()])
    await loanAgain.click()
    await expect(page.getByTestId('loan-payments-left')).toHaveText('217')
    expect(since()).toEqual([`GET /accounts/${housingLoan.id}/loan-schedule`])
    await expect(page, 'the press opened nothing').toHaveURL(/\/accounts$/)
    seen = mock.requests().length
    await addRoutes(page, [apiRoute<{ items: CardCredit[] }>('GET', '/cards/credit', { items: everyTypeCredit })])
    await page.getByRole('button', { name: 'Try again' }).click()
    await expect(figure(cardOf(page, 'HSBC Red Mastercard'), 'available')).toHaveText('₱90,000.00 available')
    expect(since()).toEqual(['GET /cards/credit'])
    await expect(page.getByRole('button', { name: 'Try again' })).toHaveCount(0)
  })

  for (const width of [1440, 360]) {
    test(`Account cards preserve loading, failure, and restricted-detail states: a row keeps its height when no figures are given at ${width}`, async ({ page }) => {
      await page.setViewportSize({ width, height: 900 })
      // Mara manages this card, but its limit is on one she can't see, so the reply has no figures for it.
      const linked = acct({ id: 61, name: 'Visa', account_type: 'credit', balance: -500, shares_limit_with_account_id: 9999 })
      await openAccounts(page, { accounts: [payroll, linked], credits: [] })
      let release: () => void = () => undefined
      const held = new Promise<void>((resolve) => {
        release = resolve
      })
      await page.route('**/api/v1/cards/credit', async (route) => {
        await held
        return route.fallback()
      })
      await page.reload()
      const card = cardOf(page, 'Visa')
      const placeholder = page.getByTestId(`account-credit-pending-${linked.id}`)
      await expect(placeholder).toBeVisible()
      const places = async () => {
        const [row, name] = await Promise.all([card.boundingBox(), card.getByTestId('account-meta').boundingBox()])
        return { height: row?.height, meta: name && { x: name.x - (row?.x ?? 0), y: name.y - (row?.y ?? 0) } }
      }
      const before = await places()
      release()
      await expect(placeholder).toHaveCount(0)
      expect(await places()).toEqual(before)
      await expectCells(card, ['balance'], 'the balance alone')
    })
  }

  test('Account cards preserve loading, failure, and restricted-detail states: figures that could not be refreshed', async ({ page }) => {
    const mock = await openAccounts(page, { accounts: everyType, credits: everyTypeCredit })
    const loanRow = cardOf(page, 'Pag-IBIG housing loan')
    await expect(loanRow.getByTestId('loan-next-due')).toHaveText('Mar 15, 2026')
    const before = await loanRow.boundingBox()
    await openFromList(page, payroll.name)
    await addRoutes(page, [errorRoute('GET', `/accounts/${housingLoan.id}/loan-schedule`, 500, 'Loan schedule failed')])
    await backToList(page)
    // The last figures stay, and one notice over the groups says so.
    const notice = page.getByTestId('refresh-notice')
    await expect(notice).toHaveCount(1)
    await expect(page.getByTestId('account-card').getByTestId('refresh-notice')).toHaveCount(0)
    await expect(loanRow.getByTestId('loan-next-due')).toHaveText('Mar 15, 2026')
    expect((await loanRow.boundingBox())?.height).toBe(before?.height)
    await addRoutes(page, [loanScheduleRoute()])
    const seen = mock.requests().length
    await notice.getByRole('button', { name: 'Try again' }).click()
    await expect(notice).toHaveCount(0)
    expect(mock.requests().slice(seen)).toEqual([`GET /accounts/${housingLoan.id}/loan-schedule`])
  })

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
      await expectCells(header, ['limit'])
      await expect(figure(header, 'limit')).toHaveText('Limit ₱0.00')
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
      await expect(figure(card, 'balance')).toHaveText('₱1,180,000.00')
      await expectCells(card, ['balance'], 'Balance is the only loan figure')
      if (s.message === null) {
        await expect(section).toHaveCount(0)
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
    await expect(cardOf(page, 'GCash').getByText('Not in Forecast').filter({ visible: true })).toHaveCount(1)
    await expect(cardOf(page, 'BDO Joint household').getByTestId('account-role-badge')).toHaveText(/Editor\s*Shared by Jun R\./)
    const member = cardOf(page.getByTestId(`shared-limit-group-${unionBank.id}`), 'Amex Platinum')
    await expect(member.getByTestId('account-description')).toHaveText('Groceries and fuel')
    await expect(member.getByText(tripTag.name)).toBeVisible({ visible: isWide(page) })

    // The member's page has its actions, and its edit form saves the member.
    await openFromList(page, 'Amex Platinum')
    await expect(page.getByRole('heading', { level: 2, name: 'Activity' })).toBeVisible()
    expect(await choicesIn(page, actionsButton(page))).toEqual(['Edit account', 'Share account', 'Make inactive', 'Delete account'])
    await chooseAction(page, 'Edit account')
    const form = page.locator('form')
    await expect(form.locator('input[type="text"]').first()).toHaveValue('Amex Platinum')
    const field = form.getByPlaceholder('Add a description for this account')
    await expect(field).toHaveValue('Groceries and fuel')
    await field.fill(description)
    await form.getByRole('button', { name: 'Update account' }).click()
    await expect(page.getByTestId('account-description')).toHaveText(description)
    await expect.poll(() => mock.requests().filter((r) => r.startsWith('PUT ')), 'one update, to the member').toEqual([`PUT /accounts/${amex.id}`])
    await expect.poll(() => mock.bodies('PUT', `/accounts/${amex.id}`)).toEqual([expect.objectContaining({ description })])
    await backToList(page)
    await expect(member.getByTestId('account-description')).toHaveText(description)

    // A loan's page keeps the three facts its dialog had.
    await openFromList(page, 'Pag-IBIG housing loan')
    await expect(page.locator('[data-cell]')).toHaveCount(0)
    await expect(page.getByTestId('account-balance-label')).toHaveText('Owed')
    await expect(page.getByTestId('account-detail-balance')).toHaveText('₱1,180,000.00')
    await expect(page.getByTestId('loan-facts').locator('dt')).toHaveText(['Next due', 'Payments left'])
    await shot(page, 'loan-page')
  })

  test('Accounts layout preserves card metadata and account controls: role badges on compact members', async ({ page }) => {
    const amore = acct({ id: 41, name: 'BPI Amore', account_type: 'credit', balance: -3000, credit_limit: 50000, ...junAdmin, tags: [tripTag] })
    const rewards = acct({ id: 42, name: 'BPI Rewards', account_type: 'credit', balance: -700, shares_limit_with_account_id: amore.id, description: 'Online shopping', ...junAdmin })
    await openAccounts(page, { accounts: [amore, rewards], credits: pooled([amore, rewards], 50000, 40000) })
    const group = page.getByTestId(`shared-limit-group-${amore.id}`)
    for (const card of [cardOf(group, 'BPI Amore'), cardOf(group, 'BPI Rewards')]) {
      await expect(card.getByTestId('account-role-badge')).toHaveAttribute('data-role', 'admin')
    }
    await expect(cardOf(group, 'BPI Amore').getByText(tripTag.name)).toBeVisible({ visible: isWide(page) })
    await expect(cardOf(group, 'BPI Rewards').getByTestId('account-description')).toHaveText('Online shopping')
  })
})

// STU-1031: motion off changes no figure's size, and in the billions every amount is whole.
for (const big of [false, true])
  test(`figures fit with motion off: Net worth, Have and Owe${big ? ', in the billions' : ''}`, async ({ page }, info) => {
    test.skip(info.project.name !== 'phone', 'on the phone')
    test.setTimeout(240_000)
    await sameFigures(page, NET_WORTH, big)
  })

// STU-1031: motion off changes no figure's size, and in the billions every amount is whole.
for (const big of [false, true])
  test(`figures fit with motion off: the credit line on Accounts${big ? ', in the billions' : ''}`, async ({ page }, info) => {
    test.skip(info.project.name !== 'phone', 'on the phone')
    test.setTimeout(240_000)
    await sameFigures(page, CREDIT_LINE, big)
  })
