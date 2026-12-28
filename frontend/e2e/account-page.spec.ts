// STU-995 PR A: one account's page. Its title line, balance panel, actions, a card's statements and a loan's payments.
// The API is faked in the browser; every figure and name is made up.
import { expect, test } from '@playwright/test'
import type { Locator, Page, Route } from '@playwright/test'
import type { Account, AccountRole, AutoPostPreview, CardCreditDetail, CardStatementsResponse, LoanScheduleResponse, PaginatedResponse, TagRef, Transaction } from '@tally-trace/shared'
import {
  card,
  CARD_ID,
  cardCharges,
  cash,
  charges,
  checking,
  creditDetail,
  creditFigures,
  entered,
  estimated,
  limitedCharges,
  loan,
  loanSchedule,
  mockAccount,
  NO_PERMISSIONS,
  openAccount,
  openCycle,
  savings,
  seenAs,
  statement,
  wallet,
} from './support/fixtures/accountPage'
import { accountSharesRoute, household } from './support/fixtures/household'
import { actionsButton, accountCard, choicesIn, choose, chooseAction, openStatement, statementLine } from './support/accountPage'
import { endMoves } from './support/add'
import { apiRoute, errorRoute, queryRoute, sequenceRoute } from './support/mockApi'
import type { ApiMock } from './support/mockApi'
import { expandDue } from './support/transactions'
import { BALANCE, sameFigures } from './support/fitted'

const HOUSEHOLD_TAG: TagRef = { id: 41, name: 'Household', color: '#5B7553', is_system: true }
const TYPES = { checking: 'Checking', savings: 'Savings', credit: 'Credit card', loan: 'Loan', e_wallet: 'E-wallet', cash: 'Cash' } as const
const ICONS = { checking: 'accounts', savings: 'savings', credit: 'card', loan: 'loan', e_wallet: 'e-wallet', cash: 'cash' } as const
const ROLES: Record<AccountRole, string | null> = { owner: null, admin: 'Admin', editor: 'Editor', viewer: 'Viewer', tag_viewer: 'Household' }
const DESCRIPTION = 'For the house and the trips'
const WALLET_SENTENCE = "Its balance isn't counted in Forecast or in the month-end figures."
const LOAN_ID = loan().id
const CREDIT = `/cards/${CARD_ID}/credit`
const STATEMENTS = `/accounts/${CARD_ID}/statements`
const SCHEDULE = `/accounts/${LOAN_ID}/loan-schedule`
const creditRoute = (over: Partial<CardCreditDetail> = {}) => apiRoute<CardCreditDetail>('GET', CREDIT, creditDetail(over))
const statementsRoute = (body: CardStatementsResponse) => apiRoute<CardStatementsResponse>('GET', STATEMENTS, body)
const scheduleRoute = (body: LoanScheduleResponse) => apiRoute<LoanScheduleResponse>('GET', SCHEDULE, body)

const panel = (page: Page): Locator => page.getByTestId('balance-panel')
const statements = (page: Page): Locator => page.getByTestId('account-statements')
const lines = (page: Page): Locator => page.getByTestId('card-statement')
const closes = (page: Page): Promise<(string | null)[]> => lines(page).evaluateAll((els) => els.map((e) => e.getAttribute('data-close')))
const sizeOf = (l: Locator): Promise<number> => l.evaluate((e) => parseFloat(getComputedStyle(e).fontSize))

/** Holds every matching request until `release`, which lets it go on to the faked API. */
async function hold(page: Page, method: string, path: string): Promise<{ seen: () => number; bodies: () => unknown[]; release: () => void }> {
  const bodies: unknown[] = []
  let release: () => void = () => undefined
  const held = new Promise<void>((resolve) => (release = resolve))
  await page.route(
    (url) => url.pathname === `/api/v1${path}`,
    async (route: Route) => {
      if (route.request().method() !== method) return route.fallback()
      bodies.push(route.request().postDataJSON())
      await held
      return route.fallback()
    },
  )
  return { seen: () => bodies.length, bodies: () => bodies, release }
}

/** Boxes of what a person reads on the title line, none over another and none past the screen. */
async function expectClear(page: Page, parts: Locator[]): Promise<void> {
  const boxes = await Promise.all(parts.map(async (part) => (await part.boundingBox())!))
  const width = page.viewportSize()!.width
  for (const [i, a] of boxes.entries()) {
    expect(a.x, `part ${i} starts on the screen`).toBeGreaterThanOrEqual(0)
    expect(a.x + a.width, `part ${i} ends on the screen`).toBeLessThanOrEqual(width + 0.5)
    for (const [j, b] of boxes.entries())
      if (j > i) expect(a.x + a.width <= b.x + 0.5 || b.x + b.width <= a.x + 0.5 || a.y + a.height <= b.y + 0.5 || b.y + b.height <= a.y + 0.5, `parts ${i} and ${j} don't overlap`).toBe(true)
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), 'the page is no wider than the screen').toBe(0)
}

test.describe('title line', () => {
  for (const make of [checking, savings, card, loan, wallet, cash]) {
    const kind = make().account_type
    test(kind, async ({ page }) => {
      for (const role of Object.keys(ROLES) as AccountRole[]) {
        const account = seenAs(make({ description: DESCRIPTION, tags: [HOUSEHOLD_TAG], is_active: role !== 'editor' }), role)
        await test.step(role, async () => {
          await openAccount(page, account)
          await expect(page.getByTestId('account-type-tile')).toHaveAttribute('data-type', kind)
          await expect(page.getByTestId('account-type')).toHaveText(TYPES[kind])
          await expect(page.getByTestId('account-currency')).toHaveText('PHP')
          // Cash's own icon is on the tile, so no mark repeats it by the name. Anything else has its bank's, or none.
          await expect(page.getByTestId('account-type-tile').locator('svg')).toHaveAttribute('data-icon', ICONS[kind])
          await expect(page.locator('[data-account-name-line] [data-account-mark="cash"]')).toHaveCount(0)
          await expect(page.locator('[data-account-name-line] [data-account-mark="bank"]')).toHaveCount(account.bank ? 1 : 0)
          await expect(page.locator('[data-account-name-line] [data-card-network]')).toHaveCount(account.card_network ? 1 : 0)
          const badge = page.getByTestId('account-role-badge')
          if (ROLES[role] === null) await expect(badge).toHaveCount(0)
          else await expect(badge).toHaveText(`${ROLES[role]}Shared by Ana L.`)
          await expect(page.getByTestId('account-description')).toHaveCount(account.description ? 1 : 0)
          await expect(page.getByTestId('account-detail').getByText('Household', { exact: true })).toHaveCount(role === 'tag_viewer' ? 2 : 1)
          await expect(page.getByTestId('not-in-forecast')).toHaveCount(account.is_spending_wallet ? 1 : 0)
          await expect(page.getByTestId('account-forecast-note')).toHaveCount(account.is_spending_wallet ? 1 : 0)
          if (account.is_spending_wallet) await expect(page.getByTestId('account-forecast-note')).toHaveText(WALLET_SENTENCE)
          // Through a Household the server doesn't say whether it is active.
          if (account.is_active === undefined) await expect(page.getByTestId('account-status')).toHaveCount(0)
          else await expect(page.getByTestId('account-status')).toHaveText(account.is_active ? 'Active' : 'Inactive')
          await expect(page.getByText('Not counted')).toHaveCount(0)
        })
      }
    })
  }

  test('a long name wraps at 360 px', async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 780 })
    for (const name of ['Everyday card for the groceries, the pets and all of the family trips', 'Supercalifragilisticexpialidocious-card-number-two']) {
      await openAccount(page, card({ name, description: DESCRIPTION, tags: [HOUSEHOLD_TAG] }))
      const title = page.getByTestId('account-detail-title')
      expect(await title.evaluate((e) => e.getClientRects().length > 0 && e.scrollWidth <= e.clientWidth && getComputedStyle(e).textOverflow !== 'ellipsis' && getComputedStyle(e).webkitLineClamp === 'none')).toBe(true)
      expect((await title.boundingBox())!.height, 'more than one line').toBeGreaterThan(40)
      await expectClear(page, [
        page.getByTestId('account-type-tile'),
        page.locator('[data-account-name-line] [data-account-mark="bank"]'),
        title,
        page.locator('[data-account-name-line] [data-card-network]'),
        page.getByTestId('account-meta'),
        page.getByTestId('account-description'),
        page.getByTestId('account-status'),
        actionsButton(page),
        page.getByTestId('account-detail-back'),
        panel(page),
      ])
    }
  })
})

test.describe('balance panel', () => {
  test('below zero, zero and above', async ({ page }) => {
    const cases = [
      [card, -6261.75, 'Owed', '₱6,261.75'],
      [card, 0, 'Owed', '₱0.00'],
      [card, 500, 'Paid ahead', '₱500.00'],
      [loan, -1180000, 'Owed', '₱1,180,000.00'],
      [loan, 0, 'Owed', '₱0.00'],
      [loan, 500, 'Paid ahead', '₱500.00'],
      [checking, -1250.5, 'Balance', '−₱1,250.50'],
      [checking, 0, 'Balance', '₱0.00'],
      [checking, 84250.4, 'Balance', '₱84,250.40'],
    ] as const
    for (const [make, balance, label, text] of cases) {
      await openAccount(page, make({ balance }))
      await expect(page.getByTestId('account-balance-label')).toHaveText(label)
      const figure = page.getByTestId('account-detail-balance')
      await expect(figure).toHaveText(text)
      // Red is for an account below zero, never for an amount owed.
      const colour = (l: Locator) => l.evaluate((e) => getComputedStyle(e).color)
      const same = (await colour(figure)) === (await colour(panel(page)))
      expect(same, `${label} ${text} is in the normal colour`).toBe(!text.startsWith('−'))
      const largest = await page.getByTestId('account-detail').evaluate((root) =>
        Math.max(...[...root.querySelectorAll('*')].filter((e) => e.checkVisibility() && [...e.childNodes].some((n) => n.nodeType === 3 && n.textContent?.trim()) && !(e as HTMLElement).closest('[data-testid="account-detail-balance"]')).map((e) => parseFloat(getComputedStyle(e).fontSize))),
      )
      expect(await sizeOf(figure), 'the largest text on the page').toBeGreaterThan(largest)
    }
  })

  test('card facts', async ({ page }) => {
    const held = { balance_owed: 6261.75, pending_total: 0, installment_hold: 2500, missed_total: 0 }
    await openAccount(page, card(), [creditRoute({ credit: creditFigures({ available_now: 43738.25, opening: held }) })])
    await expect(page.getByTestId('credit-available')).toHaveText('₱43,738.25')
    await expect(page.getByTestId('credit-limit')).toHaveText('₱50,000.00')
    await expect(page.getByTestId('credit-used')).toHaveText('13% used')
    await expect(page.getByTestId('credit-held')).toHaveText('₱2,500.00 held for installments')
    const bar = (await page.getByTestId('credit-used-bar').boundingBox())!
    const fill = (await page.getByTestId('credit-used-fill').boundingBox())!
    expect(fill.width / bar.width).toBeCloseTo(0.125, 2)
    await expect(page.getByTestId('account-detail-shared-limit')).toHaveCount(0)

    // Something couldn't be counted: a ceiling, and at least so much used.
    await openAccount(page, card(), [creditRoute({ credit: creditFigures({ complete: false, unknown_count: 1 }) })])
    await expect(page.getByTestId('credit-available')).toHaveText('at most ₱43,738.25')
    await expect(page.getByTestId('credit-used')).toHaveText('at least 12% used')
    await expect(page.getByTestId('credit-held')).toHaveCount(0)

    // Over the limit: the bar is full and no longer.
    await openAccount(page, card({ balance: -51000 }), [creditRoute({ credit: creditFigures({ available_now: -1000 }) })])
    await expect(page.getByTestId('credit-available')).toHaveText('−₱1,000.00')
    await expect(page.getByTestId('credit-used')).toHaveText('102% used')
    await expect(page.getByTestId('credit-used-bar')).toHaveAttribute('data-fill', '100')

    // A shared limit says whose it is, from the side that holds it and the side that uses it.
    const shared = { credit: creditFigures({ shared_with: [{ account_id: 55, name: 'BDO Visa' }] }) }
    await openAccount(page, card(), [creditRoute(shared)])
    await expect(page.getByTestId('account-detail-shared-limit')).toHaveText('Limit shared with BDO Visa')
    await openAccount(page, card({ credit_limit: null, shares_limit_with_account_id: 55 }), [creditRoute(shared)])
    await expect(page.getByTestId('account-detail-shared-limit')).toHaveText('Shares limit with BDO Visa')
  })

  test('card without credit figures', async ({ page }) => {
    const none = creditRoute({ credit: null })
    const said = page.getByTestId('account-facts-said')
    await openAccount(page, card({ credit_limit: null }), [none])
    await expect(said).toHaveText('No limit set')
    for (const over of [{}, { credit_limit: null, shares_limit_with_account_id: 55 }]) {
      await openAccount(page, card(over), [none])
      await expect(said).toHaveText('Credit details unavailable')
      await expect(panel(page).getByRole('button')).toHaveCount(0)
    }
    // An editor is told nothing about the limit, and it isn't asked for.
    for (const role of ['editor', 'viewer'] as const) {
      const before = (await mockAccount(page, seenAs(card(), role))).count('GET', CREDIT)
      const mock = await openAccount(page, seenAs(card(), role))
      await expect(lines(page).first()).toBeVisible()
      await expect(panel(page)).toHaveText('Owed₱6,261.75')
      expect(mock.count('GET', CREDIT)).toBe(before)
    }
  })

  test('loan facts', async ({ page }) => {
    await openAccount(page, loan())
    await expect(page.getByTestId('loan-next-due')).toHaveText('Mar 15, 2026')
    await expect(page.getByTestId('loan-payments-left')).toHaveText('217')
    await openAccount(page, seenAs(loan(), 'viewer'))
    await expect(page.getByTestId('loan-next-due')).toHaveText('Mar 15, 2026')
    await expect(page.getByTestId('loan-payments-left')).toHaveText('217')
    await openAccount(page, loan(), [scheduleRoute(loanSchedule({ next_due_date: null, payments_left: null, upcoming: [] }))])
    await expect(page.getByTestId('loan-next-due')).toHaveText('Not set')
    await expect(page.getByTestId('loan-payments-left')).toHaveText('Open-ended')
    await expect(page.getByTestId('loan-due-dates')).toContainText('Nothing due yet.')

    // Through a Household: the balance and the sentence. The schedule isn't asked for.
    const before = (await mockAccount(page, seenAs(loan(), 'tag_viewer'))).count('GET', SCHEDULE)
    const mock = await openAccount(page, seenAs(loan(), 'tag_viewer'))
    await expect(page.getByTestId('tag-viewer-note')).toHaveText('Ana L. shares this account through their Household. You can see its balance and the Household-tagged records on it, read-only.')
    await expect(page.getByTestId('loan-facts')).toHaveCount(0)
    await expect(page.getByTestId('account-facts-pending')).toHaveCount(0)
    await expect(page.getByTestId('account-loan-details')).toHaveCount(0)
    await page.waitForLoadState('networkidle')
    expect(mock.count('GET', SCHEDULE)).toBe(before)
  })

  for (const [name, account, path] of [
    ['card', card(), CREDIT],
    ['loan', loan(), SCHEDULE],
  ] as const)
    test(`${name} facts hold their place while they load`, async ({ page }) => {
      await mockAccount(page, account)
      const reply = await hold(page, 'GET', path)
      await page.goto(`/accounts/${account.id}`)
      await expect(page.getByTestId('account-facts-pending')).toBeVisible()
      await expect(page.getByTestId('account-detail-balance')).toBeVisible()
      const before = (await panel(page).boundingBox())!.height
      reply.release()
      await expect(page.getByTestId('account-facts-pending')).toHaveCount(0)
      expect(Math.abs((await panel(page).boundingBox())!.height - before), 'the panel keeps its height').toBeLessThanOrEqual(1)
    })

  test('facts that fail', async ({ page }) => {
    for (const [account, path, body, message, fact] of [
      [card(), CREDIT, creditDetail(), 'Credit details unavailable', 'credit-available'],
      [loan(), SCHEDULE, loanSchedule(), 'Loan details unavailable', 'loan-next-due'],
    ] as const) {
      await openAccount(page, account, [sequenceRoute<unknown>('GET', path, [{ body: { detail: 'boom' }, status: 500 }, { body }])])
      const failed = page.getByTestId('account-facts-failed')
      await expect(failed).toContainText(message)
      await expect(page.getByTestId('account-detail-balance')).toBeVisible()
      await failed.getByRole('button', { name: 'Try again' }).click()
      await expect(page.getByTestId(fact)).toBeVisible()
      await expect(failed).toHaveCount(0)
    }
  })
})

test.describe('actions by role', () => {
  const CHOICES = {
    can_edit_settings: ['Edit account'],
    can_manage_shares: ['Share account'],
    can_delete: ['Make inactive', 'Delete account'],
    can_add_transactions: [],
  } as const
  type Permission = keyof typeof CHOICES

  test('exactly what the permissions allow', async ({ page }) => {
    test.setTimeout(90_000)
    const all = Object.keys(CHOICES) as Permission[]
    for (let on = 0; on < 2 ** all.length; on++) {
      const allowed = all.filter((_, bit) => on & (2 ** bit))
      const account = checking({ permissions: { ...NO_PERMISSIONS, can_view_details: true, ...Object.fromEntries(allowed.map((p) => [p, true])) } })
      await openAccount(page, account)
      const expected: string[] = allowed.flatMap((p) => CHOICES[p])
      if (expected.length === 0) await expect(actionsButton(page)).toHaveCount(0)
      else expect(await choicesIn(page, actionsButton(page)), allowed.join(', ')).toEqual(expected)
    }
  })

  test('each opens what it says, and focus comes back', async ({ page }) => {
    const account = checking()
    await openAccount(page, account, [accountSharesRoute(household, account)])
    const button = actionsButton(page)
    await expect(button).toHaveAccessibleName('Account actions')
    for (const [choice, title] of [
      ['Edit account', 'Edit Account'],
      ['Share account', /Share/],
      ['Delete account', 'Delete BPI Payroll account?'],
    ] as const) {
      await chooseAction(page, choice)
      const dialog = page.getByRole(choice === 'Delete account' ? 'alertdialog' : 'dialog')
      await expect(dialog.getByRole('heading', { name: title }).first()).toBeVisible()
      await page.keyboard.press('Escape')
      await expect(dialog).toHaveCount(0)
      await expect(button, `after ${choice}`).toBeFocused()
    }
  })

  test('the button is on the line of the back link on a phone', async ({ page }, info) => {
    await openAccount(page, checking())
    const middle = async (l: Locator) => l.boundingBox().then((b) => b!.y + b!.height / 2)
    const [button, back, title] = await Promise.all([actionsButton(page), page.getByTestId('account-detail-back'), page.getByTestId('account-detail-title')].map(middle))
    expect(Math.abs(button - (info.project.name === 'phone' ? back : title))).toBeLessThanOrEqual(3)
  })
})

/** The account list answering with the account as it is now, and by tag as the server does. */
const listOf = (current: () => Account[]) =>
  queryRoute<PaginatedResponse<Account>>('GET', '/accounts/', () => ({ items: current(), total: current().length, has_more: false }))
const now = (path: string, current: () => Account) => ({ method: 'GET' as const, path, body: current(), respond: current })

test.describe('make inactive', () => {
  test('sends once, and the page and the list follow', async ({ page }) => {
    let account = checking()
    const mock = await mockAccount(page, account, [
      now(`/accounts/${account.id}`, () => account),
      listOf(() => [account, savings()]),
      { method: 'PUT', path: `/accounts/${account.id}`, body: account, respond: () => (account = { ...account, is_active: !account.is_active }) },
    ])
    await page.goto(`/accounts/${account.id}`)
    const status = page.getByTestId('account-status')
    await expect(status).toHaveText('Active')
    const save = await hold(page, 'PUT', `/accounts/${account.id}`)
    await chooseAction(page, 'Make inactive')
    await expect(status).toHaveText('Saving…')
    // Pressed again while it saves: the choice is there, and does nothing.
    await actionsButton(page).click()
    const again = page.getByRole('menuitem', { name: 'Make inactive' })
    await expect(again).toHaveAttribute('aria-disabled', 'true')
    await again.click({ force: true })
    await page.keyboard.press('Escape')
    save.release()
    await expect(status).toHaveText('Inactive')
    expect(save.bodies()).toEqual([{ is_active: false }])
    await expect(actionsButton(page)).toBeFocused()
    await chooseAction(page, 'Make active')
    await expect(status).toHaveText('Active')
    await chooseAction(page, 'Make inactive')
    await expect(status).toHaveText('Inactive')
    expect(mock.bodies('PUT', `/accounts/${account.id}`)).toEqual([{ is_active: false }, { is_active: true }, { is_active: false }])

    await page.getByTestId('account-detail-back').click()
    await expect(page.getByTestId('accounts-inactive-toggle')).toHaveText(/Inactive accounts \(1\)/)
    await page.getByTestId('accounts-inactive-toggle').click()
    await expect(accountCard(page.getByTestId('accounts-inactive'), account.name)).toBeVisible()
  })

  test('the list follows a change that settles after the page was left', async ({ page }) => {
    let account = checking()
    await mockAccount(page, account, [
      now(`/accounts/${account.id}`, () => account),
      listOf(() => [account, savings()]),
      { method: 'PUT', path: `/accounts/${account.id}`, body: account, respond: () => (account = { ...account, is_active: !account.is_active }) },
    ])
    await page.goto(`/accounts/${account.id}`)
    const save = await hold(page, 'PUT', `/accounts/${account.id}`)
    await chooseAction(page, 'Make inactive')
    await expect(page.getByTestId('account-status')).toHaveText('Saving…')
    await page.getByTestId('account-detail-back').click()
    // The list has read the account as it was, and nobody presses anything from here on.
    await expect(accountCard(page, account.name)).toBeVisible()
    await expect(page.getByTestId('accounts-inactive-toggle')).toHaveCount(0)
    save.release()
    await expect(page.getByTestId('accounts-inactive-toggle')).toHaveText(/Inactive accounts \(1\)/)
  })

  test('refused', async ({ page }) => {
    const account = checking()
    await openAccount(page, account, [
      sequenceRoute<unknown>('PUT', `/accounts/${account.id}`, [
        { body: { detail: 'Unlink the shared credit limit first' }, status: 409 },
        { body: 'down', status: 502 },
      ]),
    ])
    const error = page.getByTestId('account-action-error')
    for (const reason of ['Unlink the shared credit limit first', 'Could not update the account. Please try again.']) {
      await chooseAction(page, 'Make inactive')
      await expect(error).toHaveText(reason)
      await expect(page.getByTestId('account-status')).toHaveText('Active')
      const [title, said, balance] = await Promise.all([page.getByTestId('account-meta'), error, panel(page)].map((l) => l.boundingBox()))
      expect(said!.y, 'under the title line').toBeGreaterThanOrEqual(title!.y + title!.height)
      expect(said!.y + said!.height, 'and over the balance').toBeLessThanOrEqual(balance!.y)
    }
    expect(await choicesIn(page, actionsButton(page))).toContain('Make inactive')
  })
})

test('delete goes to the list', async ({ page }) => {
  let account = checking()
  let refused = true
  const mock = await mockAccount(page, account, [
    now(`/accounts/${account.id}`, () => account),
    listOf(() => [account, savings()]),
  ])
  await page.route(`**/api/v1/accounts/${account.id}`, (route) => {
    if (route.request().method() !== 'DELETE') return route.fallback()
    if (refused) return route.fulfill({ status: 409, contentType: 'application/json', body: JSON.stringify({ detail: 'A card is paid from this account' }) })
    account = { ...account, is_active: false }
    return route.fulfill({ status: 204 })
  })
  await page.goto(`/accounts/${account.id}`)
  await chooseAction(page, 'Delete account')
  const question = page.getByTestId('confirm-dialog')
  await expect(question).toContainText('Are you sure you want to delete BPI Payroll account?')
  await question.getByTestId('confirm-dialog-confirm').click()
  await expect(question.getByTestId('confirm-dialog-error')).toHaveText('A card is paid from this account')
  await expect(page).toHaveURL(new RegExp(`/accounts/${account.id}$`))

  refused = false
  await question.getByTestId('confirm-dialog-confirm').click()
  await expect(page).toHaveURL(/\/accounts$/)
  await expect(page.getByRole('heading', { level: 1, name: 'Accounts' })).toBeFocused()
  await expect(accountCard(page, account.name)).toHaveCount(0)
  await page.getByTestId('accounts-inactive-toggle').click()
  await expect(accountCard(page.getByTestId('accounts-inactive'), account.name)).toBeVisible()
  expect(mock.count('PUT', `/accounts/${account.id}`)).toBe(0)
})

/** A card with everything a statement can say. The months are closes on the 20th; today is Mar 12, 2026. */
const FULL_CREDIT = creditDetail({
  statements: [
    statement('2024-11-20', { dates_only: true, start_overridden: true, period_start: '2024-10-22' }),
    statement('2025-05-20', { status: 'overdue', owed: 310.25, outstanding: 310.25 }),
    // Closed on the 18th, as its bank printed it.
    statement('2025-06-18', { owed: 90, usual_close: '2025-06-20', close_overridden: true }),
    statement('2025-10-20', { owed: 700 }),
    statement('2025-11-20', { owed: 800, due_date: '2025-12-15', due_overridden: true }),
    statement('2025-12-20', { owed: 900, incomplete: true, minimum_due: estimated(300, { assumptions: ['fees_not_itemised', 'unconverted_lines_left_out'] }) }),
    statement('2026-01-20', { owed: 4120.5, minimum_due: entered(850, 350) }),
    statement('2026-02-20', { status: 'open', owed: 6261.75, clear_through: 6261.75, outstanding: 6261.75, minimum_due: estimated(850) }),
  ],
})
const FULL_CHARGES = cardCharges([
  charges('2025-03-20', 55, { lines: [{ date: '2025-03-02T00:00:00', display_description: 'Old bookshop', amount: 55, transaction_id: 800 }] }),
  charges('2025-04-20', 60),
  // Its own words and figure differ: the first reply counts.
  charges('2026-02-20', 1, {
    status: 'paid',
    due_date: '2026-03-01T00:00:00',
    lines: [{ date: '2026-02-14T00:00:00', display_description: 'Klook, Osaka tickets', amount: 6261.75, transaction_id: 902, posted_date: '2026-02-16' }],
  }),
  charges('2025-12-20', 900, {
    incomplete: true,
    lines: [{ date: '2025-12-02T00:00:00', display_description: 'Mercury Drug', amount: 900, transaction_id: 903 }],
    unconverted_lines: [{ date: '2025-12-05T00:00:00', amount: null, unconverted: true, original_amount: 120, original_currency: 'USD', display_description: 'Hotel in Kyoto', transaction_id: 904 }],
  }),
  charges('2026-03-20', 1290, { status: 'open', lines: [{ date: '2026-03-02T00:00:00', display_description: 'Puregold', amount: 1290, transaction_id: 905 }] }),
  charges('2026-04-20', 450, { status: 'open', lines: [{ date: '2026-04-02T00:00:00', display_description: 'Prepaid tour', amount: 450, transaction_id: 906 }] }),
  charges('2026-05-20', 460, { status: 'open' }),
])

test.describe('one list of statements', () => {
  test('owner', async ({ page }) => {
    await openAccount(page, card(), [apiRoute<CardCreditDetail>('GET', CREDIT, FULL_CREDIT), statementsRoute(FULL_CHARGES)])
    await expect(page.getByRole('heading', { name: 'Statements', exact: true })).toHaveCount(1)
    await expect(page.getByTestId('account-statement-line')).toHaveText('Statement closes on the 20th · due 21 days later')
    // The current cycle, the ones after it, the six latest, then the old ones that stay: owed, moved, and dates alone.
    const shown = ['2026-03-20', '2026-04-20', '2026-05-20', '2026-02-20', '2026-01-20', '2025-12-20', '2025-11-20', '2025-10-20', '2025-06-18', '2025-05-20', '2024-11-20']
    await expect(lines(page)).toHaveCount(shown.length)
    expect(await closes(page)).toEqual(shown)
    await expect(page.locator('[data-testid="card-statement"][data-current]')).toHaveCount(1)
    await expect(statementLine(page, '2026-03-20').getByTestId('statement-current')).toHaveText('Current cycle')

    const cells = (close: string) => ({
      period: statementLine(page, close).getByTestId('card-statement-period'),
      due: statementLine(page, close).getByTestId('card-due'),
      owed: statementLine(page, close).getByTestId('card-statement-owed'),
      status: statementLine(page, close).getByTestId('card-statement-status'),
    })
    // Both replies have Feb 20: the first counts.
    const february = cells('2026-02-20')
    await expect(february.period).toHaveText('Jan 21 – Feb 20')
    await expect(february.due).toHaveText('Due Mar 10')
    await expect(february.owed).toHaveText('Owed ₱6,261.75')
    await expect(february.status).toHaveText('Open')
    // Only the second reply has the cycle's total.
    await expect(cells('2026-03-20').period).toHaveText('Feb 21 – Mar 20')
    await expect(cells('2026-03-20').owed).toHaveText('Owed ₱1,290.00')
    // Only the second reply has it: as an editor reads it, with no menu.
    const april = statementLine(page, '2026-04-20')
    await expect(cells('2026-04-20').period).toHaveText('Closes Apr 20')
    await expect(cells('2026-04-20').due).toHaveText('Due May 10')
    await expect(april.getByTestId('card-statement-actions')).toHaveCount(0)
    await expect(cells('2024-11-20').owed).toHaveText('No total')
    await expect(cells('2024-11-20').status).toHaveText('')

    // Inside each line.
    const open = await openStatement(page, '2026-02-20')
    await expect(open.getByTestId('card-statement-dates-source')).toHaveText('Usual dates')
    await expect(open.getByTestId('card-statement-minimum')).toHaveText('Minimum ₱850.00 (estimate)')
    await expect(open.getByTestId('card-statement-fee-hint')).toBeVisible()
    await expect(open.getByTestId('statement-charges')).toHaveText('Feb 14, 2026 · Klook, Osaka tickets · posted Feb 16₱6,261.75')
    const january = await openStatement(page, '2026-01-20')
    await expect(january.getByTestId('card-statement-minimum')).toHaveText('Minimum ₱850.00 (from your statement) · ₱350.00 left to pay')
    await expect(january.getByText('No charges in this statement.')).toBeVisible()
    const december = await openStatement(page, '2025-12-20')
    await expect(december.getByTestId('statement-unconverted')).toContainText('no exchange rate yet')
    await expect(december.getByTestId('statement-unconverted')).toContainText('Hotel in KyotoUSD 120.00')
    await expect(december.getByTestId('statement-incomplete')).toBeVisible()
    await expect(december.getByTestId('card-statement-assumptions').getByRole('listitem')).toHaveText(['Foreign charges with no exchange rate are left out.'])
    const november = await openStatement(page, '2025-11-20')
    await expect(november.getByTestId('card-due-source')).toContainText('Due date from your statement, usually Dec 10, 2025')
    await expect(november.getByTestId('card-statement-minimum')).toHaveText('No minimum due rule set for this card')
    await expect((await openStatement(page, '2025-06-18')).getByTestId('card-statement-dates-source')).toHaveText('Closed Jun 18 from your statement')
    const dates = await openStatement(page, '2024-11-20')
    await expect(dates.getByTestId('card-statement-dates-source')).toHaveText('Started Oct 22 from your statement')
    await expect(dates.getByTestId('card-statement-minimum')).toHaveCount(0)
    await expect((await openStatement(page, '2026-03-20')).getByTestId('card-statement-minimum')).toHaveCount(0)

    // The rest on request.
    await page.getByTestId('card-statements-older').click()
    expect(await closes(page)).toEqual([...shown.slice(0, -1), '2025-04-20', '2025-03-20', '2024-11-20'])
  })

  test('the older ones are counted', async ({ page }) => {
    const months = Array.from({ length: 14 }, (_, i) => new Date(Date.UTC(2025, i, 20)).toISOString().slice(0, 10))
    await openAccount(page, seenAs(card(), 'editor'), [statementsRoute(cardCharges(months.map((m) => charges(m, 100))))])
    await expect(lines(page)).toHaveCount(6)
    await expect(page.getByTestId('card-statements-older')).toHaveText('Show 8 older')
    await page.getByTestId('card-statements-older').click()
    await expect(lines(page)).toHaveCount(14)
    expect(await closes(page)).toEqual([...months].reverse())
  })

  for (const role of ['editor', 'viewer'] as const) {
    test(role, async ({ page }) => {
      await openAccount(page, seenAs(card(), role), [statementsRoute(role === 'viewer' ? limitedCharges(FULL_CHARGES) : FULL_CHARGES)])
      await expect(lines(page).first()).toBeVisible()
      expect(await closes(page)).toEqual(['2026-03-20', '2026-04-20', '2026-05-20', '2026-02-20', '2025-12-20', '2025-04-20', '2025-03-20'])
      const february = statementLine(page, '2026-02-20')
      await expect(february.getByTestId('card-statement-period')).toHaveText('Closes Feb 20')
      await expect(february.getByTestId('card-due')).toHaveText('Due Mar 1')
      await expect(february.getByTestId('card-statement-owed')).toHaveText('Owed ₱1.00')
      await expect(february.getByTestId('card-statement-status')).toHaveText('Paid')
      await expect(statementLine(page, '2026-03-20').getByTestId('statement-current')).toBeVisible()
      await expect(statements(page).getByText('Minimum', { exact: false })).toHaveCount(0)
      await expect((await openStatement(page, '2025-12-20')).getByTestId('statement-incomplete')).toBeVisible()
      // A viewer isn't given the day a charge was posted.
      const charge = (await openStatement(page, '2026-02-20')).getByTestId('statement-charges')
      await expect(charge).toHaveText(`Feb 14, 2026 · Klook, Osaka tickets${role === 'editor' ? ' · posted Feb 16' : ''}₱6,261.75`)
    })
  }

  test('a cycle only the first reply has, and none at all', async ({ page }) => {
    await openAccount(page, card(), [creditRoute({ statements: [] }), statementsRoute(cardCharges([]))])
    await expect(lines(page)).toHaveCount(1)
    const cycle = statementLine(page, '2026-03-20')
    await expect(cycle).toContainText('Current cycle')
    await expect(cycle.getByTestId('card-statement-period')).toHaveText('Feb 21 – Mar 20')
    await expect(cycle.getByTestId('card-statement-owed')).toHaveText('No charges yet')
    await expect(page.getByTestId('card-statements-empty')).toHaveCount(0)

    await openAccount(page, card(), [creditRoute({ statements: [], open_cycle: null }), statementsRoute(cardCharges([]))])
    await expect(page.getByTestId('card-statements-empty')).toHaveText('No statements yet')
    await expect(lines(page)).toHaveCount(0)
  })

  test('the day is Manila\'s', async ({ page }) => {
    // Its cycle closes today, so it is still the current one.
    await openAccount(page, card(), [creditRoute({ open_cycle: openCycle({ close_date: '2026-03-12', usual_close: '2026-03-12' }) }), statementsRoute(cardCharges([]))])
    await expect(statementLine(page, '2026-03-12')).toHaveAttribute('data-current', 'true')
  })
})

test.describe('statement actions', () => {
  const menuOf = (page: Page, close: string): Locator => statementLine(page, close).getByTestId('card-statement-actions')
  const at = (close: string, what: string) => `/cards/${CARD_ID}/statements/${close}/${what}`

  test('each line offers what there is to do', async ({ page }) => {
    await openAccount(page, card(), [apiRoute<CardCreditDetail>('GET', CREDIT, FULL_CREDIT), statementsRoute(FULL_CHARGES)])
    const offered = {
      '2026-03-20': ['Edit dates', 'Enter the due date'],
      '2026-02-20': ['Edit dates', 'Enter the due date', 'Enter the minimum'],
      '2026-01-20': ['Edit dates', 'Enter the due date', 'Enter the minimum', 'Clear the minimum'],
      '2025-11-20': ['Edit dates', 'Enter the due date', 'Enter the minimum', 'Clear the due date'],
      '2024-11-20': ['Edit dates'],
    }
    for (const [close, choices] of Object.entries(offered)) expect(await choicesIn(page, menuOf(page, close)), close).toEqual(choices)
    await expect(menuOf(page, '2026-02-20')).toHaveAccessibleName('Actions for the statement closing Feb 20')
    await choose(page, menuOf(page, '2026-02-20'), 'Edit dates')
    await expect(page.getByTestId('statement-dates-start')).toHaveValue('2026-01-21')
    await expect(page.getByTestId('statement-dates-close')).toHaveValue('2026-02-20')
    await page.getByTestId('statement-dates-cancel').click()
    await expect(menuOf(page, '2026-02-20')).toBeFocused()
  })

  test('entering and clearing the due date and the minimum', async ({ page }) => {
    let detail = FULL_CREDIT
    const change = (close: string, over: Partial<(typeof detail.statements)[number]>) => {
      detail = { ...detail, statements: detail.statements.map((s) => (s.close_date === close ? { ...s, ...over } : s)) }
      return {}
    }
    const JAN = '2026-01-20'
    const mock = await openAccount(page, card(), [
      { method: 'GET', path: CREDIT, body: detail, respond: () => detail },
      statementsRoute(FULL_CHARGES),
      { method: 'PUT', path: at(JAN, 'due-date'), body: {}, respond: () => change(JAN, { due_date: '2026-02-16', due_overridden: true }) },
      { method: 'DELETE', path: at(JAN, 'due-date'), body: {}, respond: () => change(JAN, { due_date: '2026-02-10', due_overridden: false }) },
      sequenceRoute<unknown>('PUT', at(JAN, 'minimum-due'), [{ body: { detail: 'Too high for this statement' }, status: 422 }, { body: {} }]),
      { method: 'DELETE', path: at(JAN, 'minimum-due'), body: {}, respond: () => change(JAN, { minimum_due: estimated(500) }) },
    ])
    const menu = menuOf(page, JAN)
    await choose(page, menu, 'Enter the due date')
    await expect(page.getByTestId('card-due-input')).toHaveValue('2026-02-10')
    await page.getByTestId('card-due-input').fill('2026-02-16')
    await page.getByTestId('card-due-save').click()
    await expect(page.getByTestId('card-due-dialog')).toHaveCount(0)
    await expect(menu).toBeFocused()
    await expect(statementLine(page, JAN).getByTestId('card-due')).toHaveText('Due Feb 16')
    expect(mock.bodies('PUT', at(JAN, 'due-date'))).toEqual([{ due_date: '2026-02-16' }])

    await choose(page, menu, 'Clear the due date')
    await expect(statementLine(page, JAN).getByTestId('card-due')).toHaveText('Due Feb 10')
    expect(mock.count('DELETE', at(JAN, 'due-date'))).toBe(1)
    expect(await choicesIn(page, menu)).not.toContain('Clear the due date')

    await choose(page, menu, 'Enter the minimum')
    await page.getByTestId('card-minimum-save').click()
    await expect(page.getByTestId('card-minimum-error')).toHaveText('Enter the minimum in PHP')
    await page.getByTestId('card-minimum-input').fill('912.5')
    await page.getByTestId('card-minimum-save').click()
    await expect(page.getByTestId('card-minimum-error')).toHaveText('Too high for this statement')
    await expect(page.getByTestId('card-minimum-input')).toHaveValue('912.5')
    await page.getByTestId('card-minimum-save').click()
    await expect(page.getByTestId('card-minimum-dialog')).toHaveCount(0)
    expect(mock.bodies('PUT', at(JAN, 'minimum-due'))).toEqual([{ amount: 912.5 }, { amount: 912.5 }])

    await choose(page, menu, 'Clear the minimum')
    await expect((await openStatement(page, JAN)).getByTestId('card-statement-minimum')).toHaveText('Minimum ₱500.00 (estimate)')
    expect(mock.count('DELETE', at(JAN, 'minimum-due'))).toBe(1)
  })

  test('a refused clear says why on its line', async ({ page }) => {
    await openAccount(page, card(), [apiRoute<CardCreditDetail>('GET', CREDIT, FULL_CREDIT), errorRoute('DELETE', at('2026-01-20', 'minimum-due'), 409, 'The statement is being changed')])
    await choose(page, menuOf(page, '2026-01-20'), 'Clear the minimum')
    await expect(statementLine(page, '2026-01-20').getByTestId('card-statement-error')).toHaveText('The statement is being changed')
    await expect(page.getByTestId('card-statement-error')).toHaveCount(1)
  })

  test('pay, its reason and the unposted installments', async ({ page }) => {
    const unposted = { count: 2, postable: 2, oldest_close: '2026-02-20', oldest_due: '2026-03-10' }
    const posted = { posted: 2, by_entry: [], refused_days: [], failed: 0 }
    let detail = creditDetail({ unposted })
    const mock = await openAccount(page, card(), [
      { method: 'GET', path: CREDIT, body: detail, respond: () => detail },
      {
        method: 'POST',
        path: '/budget-entries/post-due-installments',
        body: posted,
        respond: () => {
          detail = creditDetail()
          return posted
        },
      },
    ])
    await expect(page.getByTestId('card-pay-open')).toBeEnabled()
    await page.getByTestId('card-pay-open').click()
    await expect(page.getByTestId('card-pay-dialog')).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(page.getByTestId('card-pay-open')).toBeFocused()
    await page.getByTestId('card-unposted-post').click()
    await expect(page.getByTestId('card-unposted-result')).toBeVisible()
    await expect(page.getByTestId('card-unposted')).toHaveCount(0)
    expect(mock.bodies('POST', '/budget-entries/post-due-installments')).toEqual([{ trigger: 'button' }])

    // Months somebody has to review have no button.
    await openAccount(page, card({ is_active: false }), [creditRoute({ unposted: { ...unposted, postable: 0 } })])
    await expect(page.getByTestId('card-unposted-review')).toBeVisible()
    await expect(page.getByTestId('card-unposted-post')).toHaveCount(0)
    await expect(page.getByTestId('card-pay-open')).toBeDisabled()
    const reason = page.getByTestId('card-pay-disabled-reason')
    await expect(reason).not.toBeEmpty()
    expect((await reason.boundingBox())!.y).toBeGreaterThan((await page.getByTestId('card-pay-open').boundingBox())!.y)
    // They are reviewed in the due list, which is on Plans.
    await page.getByTestId('card-unposted-review').getByRole('link').click()
    await expect(page).toHaveURL(/\/allocations\?tab=recurring&due=installments$/)
    await expandDue(page)
    await expect(page.getByTestId('due-panel-installments')).toBeVisible()
  })

  test('the credit lines stay over the list', async ({ page }) => {
    const credit = creditFigures({
      complete: false,
      unknown_count: 1,
      available_with_planned: 47738.25,
      planned_by: '2026-03-28',
      planned_charges_total: 1200,
      missed: [{ entry_id: 9, name: 'Phone plan', count: 2, dates: [], amount: 500, currency: 'PHP' } as never],
      opening: { balance_owed: 6261.75, pending_total: 120, installment_hold: 2500, missed_total: 1000 },
    })
    await openAccount(page, card(), [creditRoute({ credit })])
    await expect(page.getByTestId('credit-with-planned')).toContainText('₱47,738.25')
    await expect(page.getByTestId('credit-missed')).toHaveText('2 missed months')
    await expect(page.getByTestId('credit-planned')).toContainText('₱1,200.00')
    await expect(page.getByTestId('credit-incomplete')).toHaveText('Some items could not be counted, so the figure is a ceiling.')
    await expect(page.getByTestId('card-credit-opening')).toHaveText('Owed ₱6,261.75 · pending counted now ₱120.00 · held for installments ₱2,500.00 · missed months ₱1,000.00')
  })

  for (const role of ['editor', 'viewer'] as const)
    test(`${role} has none of these`, async ({ page }) => {
      await openAccount(page, seenAs(card(), role))
      await expect(lines(page).first()).toBeVisible()
      for (const id of ['card-pay-open', 'card-statement-actions', 'card-unposted', 'credit-summary', 'account-actions']) await expect(page.getByTestId(id), id).toHaveCount(0)
    })
})

test.describe('half of the statements', () => {
  test('the charges failed', async ({ page }) => {
    await openAccount(page, card(), [sequenceRoute<unknown>('GET', STATEMENTS, [{ body: { detail: 'boom' }, status: 500 }, { body: cardCharges() }])])
    const missing = page.getByTestId('statements-missing')
    await expect(missing).toContainText("Couldn't load the charges")
    expect(await closes(page)).toEqual(['2026-03-20', '2026-02-20', '2026-01-20', '2025-12-20'])
    await expect(page.getByTestId('card-pay-open')).toBeEnabled()
    const detail = await openStatement(page, '2026-02-20')
    await expect(detail.getByText('No charges in this statement.'), 'nothing is claimed about the charges').toHaveCount(0)
    await missing.getByRole('button', { name: 'Try again' }).click()
    await expect(detail.getByTestId('statement-charges')).toContainText('Tindahan ni Aling Nena')
    await expect(missing).toHaveCount(0)
  })

  test('the minimums failed', async ({ page }) => {
    await openAccount(page, card(), [sequenceRoute<unknown>('GET', CREDIT, [{ body: { detail: 'boom' }, status: 500 }, { body: creditDetail() }])])
    const missing = page.getByTestId('statements-missing')
    await expect(missing).toContainText("Couldn't load the minimums and Pay")
    await expect(statementLine(page, '2026-02-20').getByTestId('card-statement-period')).toHaveText('Closes Feb 20')
    await expect(page.getByTestId('card-pay-open')).toHaveCount(0)
    await missing.getByRole('button', { name: 'Try again' }).click()
    await expect(statementLine(page, '2026-02-20').getByTestId('card-statement-period')).toHaveText('Jan 21 – Feb 20')
    await expect(page.getByTestId('card-pay-open')).toBeVisible()
    await expect(missing).toHaveCount(0)
  })

  // One that its bank closed two days early, so that its line is known by another day once the first reply is there.
  const MOVED_CHARGES = cardCharges().statements.map((s) => (s.close_date.startsWith('2026-02-20') ? { ...s, close_date: '2026-02-18T00:00:00' } : s))
  const MOVED_CREDIT = creditDetail({
    statements: creditDetail().statements.map((s) => (s.close_date === '2026-02-20' ? { ...s, close_date: '2026-02-18', close_overridden: true } : s)),
  })
  // Each retry's answer is held, so what shows while it is awaited is looked at for as long as it takes.
  for (const [reply, path, message, body] of [
    ['charges', STATEMENTS, "Couldn't load the charges", cardCharges(MOVED_CHARGES)],
    ['minimums', CREDIT, "Couldn't load the minimums and Pay", MOVED_CREDIT],
  ] as const)
    test(`the other lines stay while the ${reply} are asked for again`, async ({ page }) => {
      const boom = { body: { detail: 'boom' }, status: 500 }
      await openAccount(page, card(), [creditRoute(MOVED_CREDIT), statementsRoute(cardCharges(MOVED_CHARGES)), sequenceRoute<unknown>('GET', path, [boom, boom, { body }])])
      const missing = page.getByTestId('statements-missing')
      const button = missing.getByRole('button')
      await expect(missing).toContainText(message)
      const before = await closes(page)
      expect(before).toContain('2026-02-18')
      await openStatement(page, '2026-02-18')
      const opened = statementLine(page, '2026-02-18').locator('details')

      const stays = async () => {
        await expect(statements(page)).toHaveAttribute('aria-busy', 'false')
        await expect(page.getByTestId('statements-loading')).toHaveCount(0)
        expect(await closes(page)).toEqual(before)
        await expect(opened).toHaveAttribute('open', '')
        await expect(missing).toContainText(message)
        await expect(button).toBeFocused()
      }
      const retry = async () => {
        const held = await hold(page, 'GET', path)
        await button.click()
        await expect.poll(held.seen).toBe(1)
        await expect(button).toHaveText(/Loading…/)
        await expect(button).toHaveAttribute('aria-disabled', 'true')
        await stays()
        // Pressed again while it waits: nothing more is sent.
        await button.press('Enter')
        await stays()
        expect(held.seen()).toBe(1)
        held.release()
      }

      await retry()
      await expect(button, 'it failed again').toHaveText('Try again')
      await stays()
      await retry()
      await expect(missing, 'it worked').toHaveCount(0)
      await expect(opened).toHaveAttribute('open', '')
      await expect(page.getByRole('heading', { name: 'Statements', exact: true })).toBeFocused()
      await expect(page.getByTestId('card-pay-open')).toBeVisible()
      await expect(statementLine(page, '2026-02-18').getByTestId('statement-charges')).toContainText('Tindahan ni Aling Nena')
    })

  test('both failed', async ({ page }) => {
    await openAccount(page, card(), [errorRoute('GET', CREDIT, 500, 'boom'), errorRoute('GET', STATEMENTS, 500, 'boom')])
    await expect(page.getByTestId('statements-missing')).toContainText("Couldn't load the statements")
    await expect(page.getByTestId('card-statements-empty')).toHaveCount(0)
    await expect(lines(page)).toHaveCount(0)
  })

  test('the first refused', async ({ page }) => {
    await openAccount(page, card(), [errorRoute('GET', CREDIT, 404, 'Account not found')])
    await expect(statementLine(page, '2026-02-20').getByTestId('card-statement-period')).toHaveText('Closes Feb 20')
    await expect(panel(page)).toHaveText('Owed₱6,261.75')
    for (const id of ['statements-missing', 'account-facts-failed', 'card-pay-open', 'card-statement-actions']) await expect(page.getByTestId(id), id).toHaveCount(0)
    await expect(page.getByTestId('account-detail').getByRole('alert')).toHaveCount(0)
  })
})

test.describe('loan payments', () => {
  const dates = (page: Page) => page.getByTestId('loan-due-date-text')
  const PAYMENT = `/accounts/${LOAN_ID}/loan-payment`
  const EXTRA = `/accounts/${LOAN_ID}/loan-prepayment`

  test('each role sees what it saw', async ({ page }) => {
    const sees = {
      owner: { autopay: 1, change: 3, record: 1, extra: 1 },
      admin: { autopay: 1, change: 3, record: 1, extra: 1 },
      editor: { autopay: 0, change: 3, record: 1, extra: 1 },
      viewer: { autopay: 0, change: 0, record: 0, extra: 0 },
    } as const
    for (const [role, counts] of Object.entries(sees)) {
      await openAccount(page, seenAs(loan(), role as AccountRole))
      await expect(page.getByRole('heading', { name: 'Payments', exact: true })).toBeVisible()
      await expect(dates(page)).toHaveText(['Mar 15th, 2026', 'Apr 15th, 2026', 'May 15th, 2026'])
      await expect(page.getByTestId('loan-due-date').first()).toContainText('₱9,850.00')
      await expect(page.getByRole('switch', { name: 'Autopay' }), role).toHaveCount(counts.autopay)
      await expect(page.getByTestId('loan-change-date'), role).toHaveCount(counts.change)
      await expect(page.getByTestId('loan-record-payment'), role).toHaveCount(counts.record)
      await expect(page.getByTestId('loan-extra-principal'), role).toHaveCount(counts.extra)
    }
  })

  test('autopay asks, and says why it can\'t be on', async ({ page }) => {
    const path = `/accounts/${LOAN_ID}/auto-post`
    const mock = await openAccount(page, loan(), [
      apiRoute<AutoPostPreview>('GET', `${path}-preview`, { block: null, due_count: 2, oldest: '2026-01-15' }),
      apiRoute<Account>('POST', path, loan({ auto_post_enabled: true })),
    ])
    const control = page.getByTestId('settlement-toggle')
    await expect(page.getByTestId('settlement-state')).toHaveText('Waits for you to record each payment.')
    await control.click()
    const question = page.getByTestId('confirm-dialog')
    await expect(question).toContainText('2')
    await question.getByTestId('confirm-dialog-cancel').click()
    expect(mock.count('POST', path)).toBe(0)
    await control.click()
    await question.getByTestId('confirm-dialog-confirm').click()
    await expect(page.getByRole('switch', { name: 'Autopay' })).toBeChecked()
    await expect(page.getByTestId('settlement-state')).toHaveText('Posts by itself on each due date.')
    expect(mock.bodies('POST', path)).toEqual([{ enabled: true, expected_due: 2 }])

    await openAccount(page, loan(), [apiRoute<AutoPostPreview>('GET', `${path}-preview`, { block: 'no_payment_account', due_count: 0, oldest: null })])
    await expect(page.getByTestId('settlement-block')).not.toBeEmpty()
    await expect(page.getByRole('switch', { name: 'Autopay' })).toBeDisabled()
  })

  test('a moved date, and moving one', async ({ page }) => {
    const [first, ...rest] = loanSchedule().upcoming
    await openAccount(page, loan(), [scheduleRoute(loanSchedule({ upcoming: [{ ...first, effective_date: '2026-03-17' }, ...rest], next_due_effective_date: '2026-03-17' }))])
    await expect(dates(page).first()).toHaveText(/Mar 17th, 2026 \(moved from Mar 15/)
    await expect(page.getByTestId('loan-next-due')).toHaveText('Mar 17, 2026')
    await page.getByTestId('loan-change-date').nth(1).click()
    await expect(page.getByTestId('force-date-dialog')).toBeVisible()
    await expect(page.getByTestId('force-date-input')).toHaveValue('2026-04-15')
    await page.keyboard.press('Escape')
    await expect(page.getByTestId('loan-change-date').nth(1)).toBeFocused()
  })

  test('recording one', async ({ page }) => {
    let account = loan()
    let schedule = loanSchedule()
    const saved = { id: 990 } as Transaction
    const mock: ApiMock = await openAccount(page, account, [
      now(`/accounts/${LOAN_ID}`, () => account),
      { method: 'GET', path: SCHEDULE, body: schedule, respond: () => schedule },
      sequenceRoute<unknown>('POST', PAYMENT, [{ body: { detail: 'The payer has no such balance' }, status: 422 }, { body: saved, status: 201 }]),
    ])
    await page.getByTestId('loan-record-payment').click()
    const dialog = page.getByTestId('loan-payment-dialog')
    await expect(dialog.getByRole('heading', { name: 'Record payment' })).toBeVisible()
    await dialog.getByTestId('loan-payment-amount').fill('9850')
    await dialog.getByTestId('loan-payment-principal').fill('3460')
    await dialog.getByTestId('loan-payment-save').click()
    await expect(dialog.getByTestId('loan-payment-error')).toHaveText('The payer has no such balance')
    await expect(dialog.getByTestId('loan-payment-amount')).toHaveValue('9850')
    await expect(dialog.getByTestId('loan-payment-principal')).toHaveValue('3460')

    const reply = await hold(page, 'POST', PAYMENT)
    const save = dialog.getByTestId('loan-payment-save')
    await save.click()
    await expect(save).toHaveAttribute('aria-disabled', 'true')
    await save.click({ force: true })
    account = { ...account, balance: -1176540 }
    schedule = loanSchedule({ payments_left: 216, next_due_date: '2026-04-15', upcoming: loanSchedule().upcoming.slice(1) })
    reply.release()
    await expect(dialog).toHaveCount(0)
    await expect(page.getByTestId('loan-record-payment')).toBeFocused()
    const sent = { from_account_id: 11, transaction_date: '2026-03-12T00:00:00', is_posted: true, amount: 9850, principal: 3460 }
    expect(mock.bodies('POST', PAYMENT)).toEqual([sent, sent])
    await expect(page.getByTestId('account-detail-balance')).toHaveText('₱1,176,540.00')
    await expect(page.getByTestId('loan-payments-left')).toHaveText('216')
    await expect(dates(page)).toHaveText(['Apr 15th, 2026', 'May 15th, 2026'])
  })

  test('extra principal, and not on a fixed loan', async ({ page }) => {
    const mock = await openAccount(page, loan({ payment_account_id: null }), [apiRoute<Transaction>('POST', EXTRA, { id: 991 } as Transaction, 201)])
    const button = page.getByRole('button', { name: 'Extra principal' })
    await button.click()
    const dialog = page.getByTestId('loan-payment-dialog')
    await dialog.getByTestId('loan-payment-amount').fill('5000')
    await dialog.getByTestId('loan-payment-save').click()
    await expect(dialog.getByTestId('field-error-from_account_id')).toHaveText('Choose an account')
    expect(mock.count('POST', EXTRA)).toBe(0)
    await page.keyboard.press('Escape')

    await openAccount(page, loan(), [scheduleRoute(loanSchedule({ amortization: 'fixed' }))])
    await expect(button).toBeDisabled()
    await expect(page.getByTestId('loan-extra-reason')).toHaveText('Extra principal is not available on a fixed loan.')
  })
})

// STU-1031: motion off changes no figure's size, and in the billions every amount is whole.
for (const big of [false, true])
  test(`figures fit with motion off: an account's balance${big ? ', in the billions' : ''}`, async ({ page }, info) => {
    test.skip(info.project.name !== 'phone', 'on the phone')
    test.setTimeout(240_000)
    await sameFigures(page, BALANCE, big)
  })

// ─── STU-1031: Edit account on a phone ──────────────────────────────────────────────────────────

/** What is past the sheet's sides, scrolls sideways, or is cut though it would fit. */
const misfits = (sheet: Locator): Promise<string[]> =>
  sheet.evaluate((root) => {
    const wrong: string[] = []
    const own = root.getBoundingClientRect()
    const nameOf = (el: Element): string => `${el.tagName.toLowerCase()} "${(el.getAttribute('aria-label') ?? el.textContent ?? '').trim().slice(0, 40)}"`
    const shown = [...root.querySelectorAll<HTMLElement>('*')].filter((el) => el.checkVisibility({ checkVisibilityCSS: true }) && !el.closest('.sr-only, [data-testid="hidden-select-container"], svg'))
    for (const el of shown.filter((e) => e.matches('h2, h3, p, label, legend, fieldset, input:not([type="hidden"]), textarea, button'))) {
      const box = el.getBoundingClientRect()
      if (box.width > 1 && (box.left < own.left - 0.5 || box.right > own.right + 0.5)) wrong.push(`${nameOf(el)} is from ${box.left} to ${box.right}, past the sheet (${own.left} to ${own.right})`)
    }
    for (const el of [root as HTMLElement, ...shown]) {
      const overflow = getComputedStyle(el).overflowX
      if ((overflow === 'auto' || overflow === 'scroll') && !el.matches('input, textarea') && el.scrollWidth > el.clientWidth) wrong.push(`${nameOf(el)} scrolls sideways`)
    }
    for (const words of shown.filter((e) => e.matches('[data-select-words]'))) {
      const field = words.closest('button')!
      const style = getComputedStyle(field)
      const caret = field.querySelector('svg')!.getBoundingClientRect().width
      const room = field.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight) - caret - (parseFloat(style.columnGap) || 0)
      if (words.scrollWidth > words.clientWidth && words.scrollWidth <= room) wrong.push(`${words.textContent} is cut at ${words.clientWidth}, with room for ${room}`)
    }
    return wrong
  })

const EDITED: [type: string, account: () => Account][] = [
  ['checking', () => checking()],
  ['savings', () => savings()],
  ['e-wallet', () => wallet()],
  ['cash', () => cash()],
  ['credit card', () => card()],
  ['loan', () => loan({ loan_payment_amount: 9850, loan_first_payment_date: '2024-04-15', loan_amortization: 'reduce_term', loan_payments_made_offset: undefined })],
]
for (const [type, account] of EDITED)
  test(`the form fits its sheet: ${type}`, async ({ page }, info) => {
    test.skip(info.project.name !== 'phone', 'on the phone')
    await openAccount(page, account())
    for (const width of [360, 390]) {
      await page.setViewportSize({ width, height: width === 360 ? 740 : 844 })
      await chooseAction(page, 'Edit account')
      const sheet = page.getByRole('dialog')
      await expect(sheet.getByPlaceholder('Enter account name')).toBeVisible()
      if (type === 'credit card') await sheet.getByRole('button', { name: 'Show details' }).click()
      await page.waitForLoadState('networkidle')
      await page.evaluate(() => document.fonts.ready)
      await endMoves(page)
      expect(await misfits(sheet), `at ${width}`).toEqual([])
      expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBe(0)
      await sheet.getByRole('button', { name: 'Close account modal' }).click()
      await expect(sheet).toHaveCount(0)
    }
  })

