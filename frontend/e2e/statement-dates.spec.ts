import { expect, test } from '@playwright/test'
import type { Locator, Page } from '@playwright/test'
import type {
  Account,
  BudgetEntry,
  CardCredit,
  CardCreditDetail,
  CardStatements,
  Category,
  DashboardDue,
  HouseholdShares,
  HouseholdView,
  MinimumDue,
  MinimumDuePreset,
  PaginatedResponse,
  ReceivedHouseholdShare,
  ReceivedShare,
  StatementDatesInput,
  StatementDatesReport,
  StatementDue,
  Transaction,
  UpcomingOccurrences,
  User,
} from '@tally-trace/shared'
import { landingStubs } from './support/landing'
import { apiRoute, mockApi, queryRoute } from './support/mockApi'
import type { ApiRoute } from './support/mockApi'
import { signedIn } from './support/signedIn'

// STU-827 AC21 in the browser: on the card's page, the line of each closed statement and of the current cycle
// shows its period, opened, where the dates came from, and has Edit dates in its menu. The dialog previews a change (a dry run), saves it, goes
// back to the usual dates with nulls, and shows the API's reason for a date out of range. The owner's case:
// the card closes on the 2nd; the Jul statement starts Jul 2 because June closed Jul 1, and the Oct statement
// starts Oct 4 because the Sep statement closed Oct 3. The API is faked, so no stack is needed.

test.use({ locale: 'en-US' })

// The browser clock is fixed to this Manila day, so "today" in the mocked answers matches the page's.
const NOW = new Date('2026-11-18T09:00:00+08:00')
const TODAY = '2026-11-18'
const CARD_ID = 2

const user: User = {
  id: 1,
  email: 'ada@example.com',
  first_name: 'Ada',
  last_name: 'Tester',
  default_currency: 'PHP',
  is_active: true,
  is_verified: true,
  onboarding_completed: true,
  created_at: '2026-01-01T00:00:00',
}

const permissions = {
  can_edit_settings: true,
  can_manage_shares: true,
  can_add_transactions: true,
  can_delete: true,
  can_view_details: true,
}

const checking: Account = {
  id: 1,
  name: 'Everyday Checking',
  account_type: 'checking',
  balance: 50000,
  currency: 'PHP',
  tags: [],
  my_role: 'owner',
  owner_name: 'Ada Tester',
  permissions,
  is_active: true,
}

const card: Account = {
  id: CARD_ID,
  name: 'Sample Visa',
  account_type: 'credit',
  balance: 0,
  currency: 'PHP',
  credit_limit: 100000,
  billing_cycle_start: 2,
  days_until_due_date: 21,
  payment_account_id: checking.id,
  tags: [],
  my_role: 'owner',
  owner_name: 'Ada Tester',
  permissions,
  is_active: true,
}

const minimum: MinimumDue = {
  amount: null,
  remaining: null,
  source: 'unavailable',
  reason: 'no_rule',
  complete: true,
  assumptions: [],
  inputs: null,
}

interface StatementFields {
  close: string
  start: string
  usualStart: string
  usualClose: string
  due: string
}

const statement = (f: StatementFields): StatementDue => ({
  close_date: f.close,
  due_date: f.due,
  due_overridden: false,
  computed_due_date: f.due,
  period_start: f.start,
  usual_start: f.usualStart,
  usual_close: f.usualClose,
  close_overridden: f.close !== f.usualClose,
  start_overridden: f.start !== f.usualStart,
  status: 'paid',
  owed: 1000,
  clear_through: 1000,
  outstanding: 0,
  incomplete: false,
  minimum_due: minimum,
  unposted_installments: 0,
  unposted_postable: 0,
})

/** The three closed statements of the owner's case: Jul starts Jul 2, Sep closes Oct 3, Oct starts Oct 4. */
const jul: StatementFields = { close: '2026-08-02', start: '2026-07-02', usualStart: '2026-07-03', usualClose: '2026-08-02', due: '2026-08-23' }
const sep: StatementFields = { close: '2026-10-03', start: '2026-09-03', usualStart: '2026-09-03', usualClose: '2026-10-02', due: '2026-10-23' }
const oct: StatementFields = { close: '2026-11-02', start: '2026-10-04', usualStart: '2026-10-03', usualClose: '2026-11-02', due: '2026-11-23' }
const open: StatementFields = { close: '2026-12-02', start: '2026-11-03', usualStart: '2026-11-03', usualClose: '2026-12-02', due: '2026-12-23' }

const emptyPage = <T>(): PaginatedResponse<T> => ({ items: [], total: 0, has_more: false })
const accountsPage = (items: Account[]): PaginatedResponse<Account> => ({ items, total: items.length, has_more: false })
const noOccurrences: UpcomingOccurrences = { items: [], total: 0, auto_post_scheduled: true }

const emptyDue: DashboardDue = {
  payables: [],
  upcoming_this_month: [],
  card_charges: [],
  missed: [],
  card_statements_due: [],
  installment_review: [],
  installment_auto_post: [],
  autopay_due: [],
  auto_post_scheduled: true,
  today: TODAY,
  linked_pending: [],
  upcoming_occurrences: noOccurrences,
  subscription_occurrences: noOccurrences,
  unposted: { items: [], total: 0, page: 1, page_size: 20, has_more: false },
}

/** The card's statements as the API holds them now: a save changes them. */
interface World {
  statements: StatementFields[]
}

/** One request to the dates route, as the page sent it. */
interface DatesCall {
  closeDate: string
  body: StatementDatesInput
}

const detail = (world: World): CardCreditDetail => ({
  account_id: CARD_ID,
  name: card.name,
  currency: 'PHP',
  credit: null,
  rule: null,
  statements: world.statements.map(statement),
  open_cycle: {
    close_date: open.close,
    due_date: open.due,
    due_overridden: false,
    computed_due_date: open.due,
    period_start: open.start,
    usual_start: open.usualStart,
    usual_close: open.usualClose,
    close_overridden: false,
    start_overridden: false,
  },
  unposted: null,
})

/** The same close dates with their charges, as `GET /accounts/{id}/statements` sends them: with a time. */
const charged = (world: World): CardStatements => ({
  view: 'full',
  account_id: CARD_ID,
  name: card.name,
  currency: 'PHP',
  statements: world.statements.map((s) => ({ close_date: `${s.close}T00:00:00`, due_date: `${s.due}T00:00:00`, total: 1000, currency: 'PHP' as const, amount_due: 1000, statement_balance: 1000, status: 'open' as const, lines: [], unconverted_lines: [] })),
})

const stubs = (world: World): ApiRoute[] => [
  ...landingStubs().filter((r) => r.path !== '/accounts/'),
  queryRoute<PaginatedResponse<Account>>('GET', '/accounts/', () => accountsPage([checking, card])),
  queryRoute<Account>('GET', `/accounts/${CARD_ID}`, () => card),
  apiRoute<{ items: CardCredit[] }>('GET', '/cards/credit', { items: [] }),
  queryRoute<CardCreditDetail>('GET', `/cards/${CARD_ID}/credit`, () => detail(world)),
  queryRoute<CardStatements>('GET', `/accounts/${CARD_ID}/statements`, () => charged(world)),
  apiRoute<MinimumDuePreset[]>('GET', '/accounts/minimum-due-presets', []),
  apiRoute<Category[]>('GET', '/categories/', []),
  apiRoute<PaginatedResponse<BudgetEntry>>('GET', '/budget-entries/', emptyPage<BudgetEntry>()),
  apiRoute<DashboardDue>('GET', '/dashboard/due', emptyDue),
  apiRoute<PaginatedResponse<Transaction>>('GET', '/transactions/', emptyPage<Transaction>()),
  apiRoute<ReceivedShare[]>('GET', '/shares/received', []),
  apiRoute<ReceivedHouseholdShare[]>('GET', '/shares/received/household', []),
  apiRoute<HouseholdShares>('GET', '/tags/household/shares', { tag_id: 1, shares: [] }),
  apiRoute<HouseholdView[]>('GET', '/household/', []),
]

const report = (extra: Partial<StatementDatesReport>): StatementDatesReport => ({
  card_id: CARD_ID,
  dry_run: true,
  changed: true,
  refused: false,
  reasons: [],
  close_date_before: oct.close,
  close_date_after: oct.close,
  period_start: oct.start,
  usual_start: oct.usualStart,
  usual_close: oct.usualClose,
  statements: [],
  moved_rows: [],
  redated_installment_rows: [],
  rekeyed: { due: 0, minimum: 0, reconciliation: 0 },
  needs_acknowledgement: false,
  history_shift_accepted: false,
  ...extra,
})

/** The Oct statement closing on Nov 3 instead of Nov 2: one purchase moves into it from the open cycle. */
const closeNov3 = (dryRun: boolean): StatementDatesReport =>
  report({
    dry_run: dryRun,
    close_date_after: '2026-11-03',
    statements: [
      {
        close_before: oct.close,
        close_after: '2026-11-03',
        period_start_before: oct.start,
        period_start_after: oct.start,
        total_before: 1000,
        total_after: 1250.5,
        line_count_before: 4,
        line_count_after: 5,
        reconciled: false,
        paid: false,
        needs_acknowledgement: false,
      },
    ],
    moved_rows: [
      { transaction_id: 31, day: '2026-11-03', description: 'Grocery run', amount: -250.5, from_close: open.close, to_close: '2026-11-03' },
    ],
  })

/** The Sep statement back on its usual close, Oct 2: a purchase goes to the Oct statement. */
const usualSep = (dryRun: boolean): StatementDatesReport =>
  report({
    dry_run: dryRun,
    close_date_before: sep.close,
    close_date_after: sep.usualClose,
    period_start: sep.start,
    usual_start: sep.usualStart,
    usual_close: sep.usualClose,
    statements: [
      {
        close_before: sep.close,
        close_after: sep.usualClose,
        period_start_before: sep.start,
        period_start_after: sep.start,
        total_before: 1000,
        total_after: 900,
        line_count_before: 4,
        line_count_after: 3,
        reconciled: false,
        paid: false,
        needs_acknowledgement: false,
      },
    ],
    moved_rows: [{ transaction_id: 32, day: '2026-10-03', description: 'Coffee', amount: -100, from_close: sep.close, to_close: oct.close }],
  })

type DatesAnswer = (call: DatesCall) => { status: number; body: unknown }

/** Signs in, fixes the clock and fakes the API; the dates route answers through `answer` and records each call. */
async function openApp(page: Page, answer: DatesAnswer) {
  const world: World = { statements: [jul, sep, oct] }
  const calls: DatesCall[] = []
  /** The `Idempotency-Key` header of each call, in step with `calls`. */
  const keys: (string | undefined)[] = []
  await page.clock.setFixedTime(NOW)
  await signedIn(page, user)
  const api = await mockApi(page, [], { allow: stubs(world) })
  await page.route(`**/api/v1/cards/${CARD_ID}/statements/*/dates`, async (route) => {
    const closeDate = new URL(route.request().url()).pathname.split('/').slice(-2)[0]
    const call: DatesCall = { closeDate, body: route.request().postDataJSON() as StatementDatesInput }
    calls.push(call)
    keys.push(route.request().headers()['idempotency-key'])
    const reply = answer(call)
    await route.fulfill({ status: reply.status, json: reply.body })
  })
  await page.goto(`/accounts/${CARD_ID}`)
  await expect(page.getByTestId('card-statements')).toBeVisible()
  return { api, calls, keys, world }
}

const editDates = async (page: Page, line: Locator): Promise<void> => {
  await line.getByTestId('card-statement-actions').click()
  await page.getByRole('menuitem', { name: 'Edit dates' }).click()
}

const rowFor = (page: Page, close: string): Locator => page.locator(`[data-testid="card-statement"][data-close="${close}"]`)

test.describe('per-statement dates on the card page', () => {
  test('statement rows open edit dates from Credit and statements', async ({ page }) => {
    await openApp(page, () => ({ status: 200, body: report({ changed: false }) }))

    // The current cycle, then newest first: Oct, Sep, Jul. Each line shows its period and when it is due, and opened, where
    // the dates came from.
    await expect(page.getByTestId('card-statement')).toHaveCount(4)
    const octRow = rowFor(page, oct.close)
    await expect(octRow.getByTestId('card-statement-period')).toHaveText('Oct 4 – Nov 2')
    await expect(octRow.getByTestId('card-due')).toHaveText('Due Nov 23')
    await expect(octRow.getByTestId('card-statement-dates-source')).toBeHidden()
    await octRow.locator('summary').click()
    await expect(octRow.getByTestId('card-statement-dates-source')).toBeVisible()
    await expect(octRow.getByTestId('card-statement-dates-source')).toHaveText('Started Oct 4 from your statement')
    await expect(rowFor(page, sep.close).getByTestId('card-statement-period')).toContainText('Sep 3 – Oct 3')
    await expect(rowFor(page, sep.close).getByTestId('card-statement-dates-source')).toHaveText('Closed Oct 3 from your statement')
    await expect(rowFor(page, jul.close).getByTestId('card-statement-period')).toContainText('Jul 2 – Aug 2')
    await expect(rowFor(page, jul.close).getByTestId('card-statement-dates-source')).toHaveText('Started Jul 2 from your statement')

    // The open cycle shows its period and the usual source too.
    const cycle = page.locator('[data-testid="card-statement"][data-current]')
    await expect(cycle.getByTestId('card-statement-period')).toHaveText('Nov 3 – Dec 2')
    await expect(cycle.getByTestId('card-due')).toHaveText('Due Dec 23')
    await expect(cycle.getByTestId('card-statement-dates-source')).toHaveText('Usual dates')

    // Edit dates opens the dialog for that row's statement, with its start and close.
    await editDates(page, octRow)
    const dialog = page.getByTestId('statement-dates-dialog')
    await expect(dialog).toBeVisible()
    await expect(page.getByTestId('statement-dates-start')).toHaveValue('2026-10-04')
    await expect(page.getByTestId('statement-dates-close')).toHaveValue('2026-11-02')
    await expect(page.getByTestId('statement-dates-note')).toHaveText('A start of Oct 4 means the Sep statement closed on Oct 3.')
    await page.getByTestId('statement-dates-cancel').click()
    await expect(dialog).toHaveCount(0)

    await editDates(page, rowFor(page, jul.close))
    await expect(page.getByTestId('statement-dates-start')).toHaveValue('2026-07-02')
    await expect(page.getByTestId('statement-dates-close')).toHaveValue('2026-08-02')
    await page.getByTestId('statement-dates-cancel').click()

    await editDates(page, cycle)
    await expect(page.getByTestId('statement-dates-close')).toHaveValue('2026-12-02')
    await page.getByTestId('statement-dates-cancel').click()
    await expect(dialog).toHaveCount(0)
  })

  test('edit dates previews and saves', async ({ page }) => {
    let world: World | null = null
    const { calls, world: held, api } = await openApp(page, (call) => {
      if (call.body.dry_run === false && world) world.statements = [jul, sep, { ...oct, close: '2026-11-03', usualClose: oct.usualClose }]
      return { status: 200, body: closeNov3(call.body.dry_run !== false) }
    })
    world = held

    await editDates(page, rowFor(page, oct.close))
    await page.getByTestId('statement-dates-close').fill('2026-11-03')

    // The preview lists what moves and each statement's total before and after; nothing is saved yet.
    await expect(page.getByTestId('statement-dates-moved-row')).toContainText('Grocery run')
    await expect(page.getByTestId('statement-dates-total')).toContainText('1,000.00 to ₱1,250.50')
    await expect(page.getByTestId('statement-dates-confirm')).toBeEnabled()
    expect(calls).toEqual([{ closeDate: oct.close, body: { close: '2026-11-03', dry_run: true, accept_history_shift: false } }])
    const creditReads = api.count('GET', `/cards/${CARD_ID}/credit`)

    await page.getByTestId('statement-dates-confirm').click()
    await expect(page.getByTestId('statement-dates-dialog')).toHaveCount(0)
    expect(calls).toHaveLength(2)
    expect(calls[1]).toEqual({ closeDate: oct.close, body: { close: '2026-11-03', dry_run: false, accept_history_shift: false } })

    // The card's statements are read again and the row follows the new close.
    await expect.poll(() => api.count('GET', `/cards/${CARD_ID}/credit`)).toBeGreaterThan(creditReads)
    const moved = rowFor(page, '2026-11-03')
    await expect(moved).toBeVisible()
    await expect(moved.getByTestId('card-statement-dates-source')).toHaveText('Started Oct 4 and closed Nov 3 from your statement')
    await expect(rowFor(page, oct.close)).toHaveCount(0)
  })

  // The two replies come one after the other, so for a moment they disagree on the day it closes. It moves back a day, so
  // the line of the day it had is the first of the two.
  for (const [first, late] of [
    ['dates', `/accounts/${CARD_ID}/statements`],
    ['charges', `/cards/${CARD_ID}/credit`],
  ] as const)
    test(`a moved statement stays open when its ${first} come first`, async ({ page }) => {
      let world: World | null = null
      const { world: held } = await openApp(page, (call) => {
        if (call.body.dry_run === false && world) world.statements = [jul, sep, { ...oct, close: '2026-11-01' }]
        return { status: 200, body: report({ dry_run: call.body.dry_run !== false, close_date_after: '2026-11-01' }) }
      })
      world = held
      await rowFor(page, oct.close).locator('summary').click()
      await expect(rowFor(page, oct.close).locator('details')).toHaveAttribute('open', '')

      let release = (): void => undefined
      const released = new Promise<void>((resolve) => (release = resolve))
      await page.route(
        (url) => url.pathname === `/api/v1${late}`,
        async (route) => {
          await released
          await route.fallback()
        },
      )
      await editDates(page, rowFor(page, oct.close))
      await page.getByTestId('statement-dates-close').fill('2026-11-01')
      await page.getByTestId('statement-dates-confirm').click()
      await expect(page.getByTestId('statement-dates-dialog')).toHaveCount(0)

      // Both days have a line, and only the one that was open is.
      const moved = rowFor(page, '2026-11-01')
      await expect(moved).toHaveCount(1)
      await expect(rowFor(page, oct.close)).toHaveCount(1)
      const own = first === 'dates' ? moved : rowFor(page, oct.close)
      await expect(own.locator('details')).toHaveAttribute('open', '')
      await expect(page.locator('[data-testid="card-statement"] details[open]')).toHaveCount(1)

      release()
      await expect(rowFor(page, oct.close)).toHaveCount(0)
      await expect(moved).toHaveCount(1)
      await expect(moved.locator('details')).toHaveAttribute('open', '')
      await expect(page.locator('[data-testid="card-statement"] details[open]')).toHaveCount(1)
      await expect(moved.getByTestId('card-statement-actions')).toBeFocused()
    })

  test('save retries reuse one idempotency key and a fresh save gets a new one', async ({ page }) => {
    let failSave = true
    const { calls, keys } = await openApp(page, (call) => {
      if (call.body.dry_run === false && failSave) {
        failSave = false
        return { status: 500, body: { detail: 'Server error' } }
      }
      return { status: 200, body: closeNov3(call.body.dry_run !== false) }
    })

    await editDates(page, rowFor(page, oct.close))
    await page.getByTestId('statement-dates-close').fill('2026-11-03')
    await expect(page.getByTestId('statement-dates-confirm')).toBeEnabled()
    await page.getByTestId('statement-dates-confirm').click()
    await expect(page.getByTestId('statement-dates-error')).toBeVisible()
    await page.getByTestId('statement-dates-retry').click()
    await expect(page.getByTestId('statement-dates-dialog')).toHaveCount(0)

    // The preview sends no key; the save and its retry send the same one.
    expect(calls.map((call) => call.body.dry_run)).toEqual([true, false, false])
    expect(keys[0]).toBeUndefined()
    expect(keys[1]).toMatch(/^[0-9a-f-]{36}$/)
    expect(keys[2]).toBe(keys[1])

    // A new check and save in a fresh dialog gets a new key.
    await editDates(page, rowFor(page, oct.close))
    await page.getByTestId('statement-dates-close').fill('2026-11-03')
    await expect(page.getByTestId('statement-dates-confirm')).toBeEnabled()
    await page.getByTestId('statement-dates-confirm').click()
    await expect(page.getByTestId('statement-dates-dialog')).toHaveCount(0)
    expect(keys).toHaveLength(5)
    expect(keys[4]).toMatch(/^[0-9a-f-]{36}$/)
    expect(keys[4]).not.toBe(keys[1])
  })

  for (const flag of ['reconciled', 'paid'] as const) {
    test(`confirm requires acknowledgement for history shifts (${flag})`, async ({ page }) => {
      const shifted = (dryRun: boolean): StatementDatesReport => {
        const base = closeNov3(dryRun)
        return {
          ...base,
          needs_acknowledgement: true,
          statements: base.statements.map((statement) => ({ ...statement, [flag]: true, needs_acknowledgement: true })),
        }
      }
      const { calls } = await openApp(page, (call) => ({ status: 200, body: shifted(call.body.dry_run !== false) }))

      await editDates(page, rowFor(page, oct.close))
      await page.getByTestId('statement-dates-close').fill('2026-11-03')
      await expect(page.getByTestId('statement-dates-ack')).not.toBeChecked()
      await expect(page.getByTestId('statement-dates-confirm')).toBeDisabled()

      await page.getByTestId('statement-dates-ack').check()
      await expect(page.getByTestId('statement-dates-confirm')).toBeEnabled()
      await page.getByTestId('statement-dates-confirm').click()
      await expect(page.getByTestId('statement-dates-dialog')).toHaveCount(0)

      expect(calls).toEqual([
        { closeDate: oct.close, body: { close: '2026-11-03', dry_run: true, accept_history_shift: false } },
        { closeDate: oct.close, body: { close: '2026-11-03', dry_run: false, accept_history_shift: true } },
      ])
    })
  }

  test('a moved foreign charge with no rate shows in its own currency', async ({ page }) => {
    await openApp(page, (call) => {
      const base = closeNov3(call.body.dry_run !== false)
      return {
        status: 200,
        body: {
          ...base,
          moved_rows: [{ transaction_id: 33, day: '2026-11-03', description: 'Hotel', amount: null, original_amount: 120, original_currency: 'USD', from_close: open.close, to_close: '2026-11-03' }],
        },
      }
    })
    await editDates(page, rowFor(page, oct.close))
    await page.getByTestId('statement-dates-close').fill('2026-11-03')
    await expect(page.getByTestId('statement-dates-moved-row')).toContainText('Hotel · USD 120.00 (no exchange rate yet) moves')
  })

  test('go back to the usual dates', async ({ page }) => {
    let world: World | null = null
    const { calls, world: held } = await openApp(page, (call) => {
      if (call.body.dry_run === false && world) world.statements = [jul, { ...sep, close: sep.usualClose }, oct]
      return { status: 200, body: usualSep(call.body.dry_run !== false) }
    })
    world = held

    await editDates(page, rowFor(page, sep.close))
    await expect(page.getByTestId('statement-dates-close')).toHaveValue('2026-10-03')
    await page.getByTestId('statement-dates-usual').click()

    // The preview asks for nulls, and the inputs show the usual dates.
    await expect(page.getByTestId('statement-dates-moved-row')).toContainText('Coffee')
    await expect(page.getByTestId('statement-dates-close')).toHaveValue('2026-10-02')
    expect(calls).toEqual([{ closeDate: sep.close, body: { start: null, close: null, dry_run: true, accept_history_shift: false } }])

    await page.getByTestId('statement-dates-confirm').click()
    await expect(page.getByTestId('statement-dates-dialog')).toHaveCount(0)
    expect(calls[1]).toEqual({ closeDate: sep.close, body: { start: null, close: null, dry_run: false, accept_history_shift: false } })

    const back = rowFor(page, sep.usualClose)
    await expect(back).toBeVisible()
    await expect(back.getByTestId('card-statement-dates-source')).toHaveText('Usual dates')
  })

  test('out of range date shows the error', async ({ page }) => {
    const reason = 'The close must be within 7 days of the usual close.'
    const { calls } = await openApp(page, () => ({ status: 422, body: { detail: reason } }))

    await editDates(page, rowFor(page, oct.close))
    await page.getByTestId('statement-dates-close').fill('2026-11-20')

    await expect(page.getByTestId('statement-dates-error')).toHaveText(reason)
    // Nothing can be saved from here: the dialog offers to try again, and the dates are unchanged on the card.
    await expect(page.getByTestId('statement-dates-confirm')).toHaveCount(0)
    expect(calls).toEqual([{ closeDate: oct.close, body: { close: '2026-11-20', dry_run: true, accept_history_shift: false } }])
    await page.getByTestId('statement-dates-cancel').click()
    await expect(rowFor(page, oct.close).getByTestId('card-statement-dates-source')).toHaveText('Started Oct 4 from your statement')
  })
})
