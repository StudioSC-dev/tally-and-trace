// STU-805 in the browser: Add Transaction's card Installment option with "Buy now, pay later". The purchase is a
// 0% monthly card installment whose first charge lands on a later statement close; with the toggle on, Save records
// the plan only (one `POST /budget-entries/`, no transaction). The API is faked in the browser and the clock is fixed,
// so every date below is deterministic. No stack is needed.
import { expect, test } from '@playwright/test'
import type { Locator, Page, Request } from '@playwright/test'
import type {
  Account,
  BudgetEntry,
  CardCredit,
  CardCreditDetail,
  CardStatementsResponse,
  Category,
  DashboardDue,
  DescriptionSuggestion,
  EntryOccurrences,
  FullBudgetEntry,
  FullTransaction,
  HouseholdShares,
  HouseholdView,
  InstallmentPlan,
  InstallmentPlans,
  MinimumDuePreset,
  PaginatedResponse,
  ReceivedHouseholdShare,
  ReceivedShare,
  RepeatingCreated,
  Tag,
  Transaction,
  UpcomingOccurrences,
  User,
} from '@tally-trace/shared'
import { accountTrigger, chooseAccount } from './support/accountSelect'
import { addButton } from './support/add'
import { LONG_LIVED_TAG_FIELDS } from './support/fixtures/household'
import { landingStubs } from './support/landing'
import { apiRoute, mockApi, queryRoute } from './support/mockApi'
import type { ApiMock, ApiRoute } from './support/mockApi'
import { signedIn } from './support/signedIn'
import { expandDue } from './support/transactions'
import { slowReplies } from './support/saves'

test.use({ locale: 'en-US', timezoneId: 'Asia/Manila' })

// The browser clock is fixed to this Manila day, so the purchase date the form opens on and "today" are known.
const NOW = new Date('2026-11-18T09:00:00+08:00')
const TODAY = '2026-11-18'

const CHECKING_ID = 1
/** Closes on the 5th: a purchase on Nov 18 is on the Dec 5 statement, so the choices are Jan 5, Feb 5 and Mar 5. */
const CARD_ID = 2
/** Closes on the 24th: a purchase on Nov 18 is on the Nov 24 statement, so the choices are Dec 24, Jan 24 and Feb 24. */
const OTHER_CARD_ID = 3
/** No statement cycle. */
const PLAIN_CARD_ID = 4
const CATEGORY_ID = 21
const TAG_ID = 41
const ALLOCATION_ID = 31
const LINKED_ENTRY_ID = 51
const PLAN_ID = 61

const STALE_CLOSE = 'This installment is charged on the statement close'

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
  id: CHECKING_ID,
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

const card = (id: number, name: string, closeDay: number | null): Account => ({
  id,
  name,
  account_type: 'credit',
  balance: 0,
  currency: 'PHP',
  credit_limit: 100000,
  ...(closeDay === null ? {} : { billing_cycle_start: closeDay, days_until_due_date: 21 }),
  payment_account_id: CHECKING_ID,
  tags: [],
  my_role: 'owner',
  owner_name: 'Ada Tester',
  permissions,
  is_active: true,
})

const category: Category = { id: CATEGORY_ID, name: 'Gadgets', is_expense: true, kind: 'expense', is_active: true, created_at: '2026-01-01T00:00:00' }
const tag: Tag = { id: TAG_ID, name: 'Work', color: '#2563eb', is_system: false, ...LONG_LIVED_TAG_FIELDS, created_at: '2026-01-01T00:00:00' }

const entryPermissions = { can_edit: true, can_delete: true, can_post: true, can_revert: true, can_tag: true }

/** A recurring entry with an allocation: linking it is how the form takes an allocation. */
const linkedEntry: FullBudgetEntry = {
  view: 'full',
  id: LINKED_ENTRY_ID,
  entry_type: 'expense',
  name: 'Gadget fund',
  amount: 500,
  currency: 'PHP',
  cadence: 'monthly',
  next_occurrence: '2026-12-01T00:00:00',
  lead_time_days: 0,
  end_mode: 'indefinite',
  account_id: CARD_ID,
  category_id: CATEGORY_ID,
  allocation_id: ALLOCATION_ID,
  is_active: true,
  tags: [],
  created_at: '2026-01-01T00:00:00',
  permissions: entryPermissions,
  created_by: 'Ada T.',
}

const savedPlan: FullBudgetEntry = {
  view: 'full',
  id: PLAN_ID,
  entry_type: 'expense',
  name: 'Laptop',
  amount: 3333.33,
  currency: 'PHP',
  cadence: 'monthly',
  next_occurrence: '2027-02-05T00:00:00',
  lead_time_days: 0,
  end_mode: 'after_occurrences',
  max_occurrences: 3,
  account_id: CARD_ID,
  is_active: true,
  tags: [],
  created_at: '2026-11-18T01:00:00',
  permissions: entryPermissions,
  created_by: 'Ada T.',
}

const savedTransaction: FullTransaction = {
  view: 'full',
  id: 71,
  account_id: CARD_ID,
  amount: 3333.33,
  currency: 'PHP',
  description: 'Laptop',
  transaction_type: 'debit',
  transaction_date: `${TODAY}T00:00:00`,
  is_posted: true,
  is_reconciled: false,
  is_recurring: false,
  transfer_fee: 0,
  tags: [],
  created_at: `${TODAY}T01:00:00`,
  permissions: entryPermissions,
  created_by: 'Ada T.',
}

/** The plan as the Installments tab lists it once saved: no payment made, the first on Feb 5. */
const planRow: InstallmentPlan = {
  view: 'full',
  entry_id: PLAN_ID,
  name: 'Laptop',
  account_name: 'Sample Visa',
  amount: 3333.33,
  remaining_total: 10000,
  currency: 'PHP',
  next_charge: '2027-02-05',
  effective_date: '2027-02-05',
  missed: 0,
  payments_left: 3,
  payments_total: 3,
  can_mark_paid: true,
  auto_post: 'on',
  block_reason: null,
  can_review: false,
  recordable: false,
}

/** A plan the card already had, so the Due card (shown only with something on it) is on the page before Save. */
const earlierPlan: InstallmentPlan = {
  ...planRow,
  entry_id: 63,
  name: 'Phone',
  amount: 1000,
  remaining_total: 2000,
  next_charge: '2026-12-05',
  effective_date: '2026-12-05',
  payments_left: 2,
  payments_total: 6,
}

/** The card's credit: the limit less the installment hold; nothing pending or posted. */
const credit = (hold: number): CardCredit => ({
  account_id: CARD_ID,
  currency: 'PHP',
  limit: 100000,
  as_of: TODAY,
  available_now: 100000 - hold,
  available_with_planned: 100000 - hold,
  planned_by: null,
  complete: true,
  uncounted_shared: 0,
  unknown_count: 0,
  opening: { balance_owed: 0, pending_total: 0, installment_hold: hold, missed_total: 0 },
  planned_charges_total: 0,
  missed: [],
  planned_payments: [],
  checks: [],
  fx: [],
  fx_buffer_pct: 0,
})

const emptyPage = <T>(): PaginatedResponse<T> => ({ items: [], total: 0, has_more: false })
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

/** How the faked `POST /budget-entries/` answers each call: saved, a dropped connection, or the stale-close 422. */
type PlanReply = 'ok' | 'drop' | 'stale'

/** What the faked API holds now: the card's close day (null: no statement cycle), and whether the plan was saved. */
interface World {
  /** The card's name: a new one in the form shows the page has applied a fresh account list. */
  cardName: string
  closeDay: number | null
  planSaved: boolean
  /** The card's earlier plan offers Charged and Posted, whose save refreshes the accounts in the background. */
  recordable: boolean
}

/** A gate a faked response waits behind until the test releases it. */
interface Gate {
  held: Promise<void> | null
}

/** Holds the responses behind `gate` from now on; the returned function releases them. */
function hold(gate: Gate): () => void {
  let release = (): void => undefined
  gate.held = new Promise<void>((resolve) => {
    release = resolve
  })
  return () => {
    gate.held = null
    release()
  }
}

/** One plan create the page sent: its body and its idempotency key. */
interface PlanCall {
  body: Record<string, unknown>
  idempotencyKey: string | undefined
}

const stubs = (world: World): ApiRoute[] => [
  ...landingStubs().filter((r) => r.path !== '/accounts/' && r.path !== '/tags/'),
  queryRoute<PaginatedResponse<Account>>('GET', '/accounts/', () => {
    const items = [checking, card(CARD_ID, world.cardName, world.closeDay), card(OTHER_CARD_ID, 'Metro Mastercard', 24), card(PLAIN_CARD_ID, 'Plain Card', null)]
    return { items, total: items.length, has_more: false }
  }),
  queryRoute<Account>('GET', `/accounts/${CARD_ID}`, () => card(CARD_ID, world.cardName, world.closeDay)),
  queryRoute<{ items: CardCredit[] }>('GET', '/cards/credit', () => ({ items: [credit(world.planSaved ? 10000 : 0)] })),
  queryRoute<CardCreditDetail>('GET', `/cards/${CARD_ID}/credit`, () => ({
    account_id: CARD_ID,
    name: 'Sample Visa',
    currency: 'PHP',
    credit: credit(world.planSaved ? 10000 : 0),
    rule: null,
    statements: [],
    open_cycle: null,
    unposted: null,
  })),
  apiRoute<CardStatementsResponse>('GET', `/accounts/${CARD_ID}/statements`, { view: 'full', account_id: CARD_ID, name: 'Sample Visa', currency: 'PHP', statements: [] }),
  apiRoute<MinimumDuePreset[]>('GET', '/accounts/minimum-due-presets', []),
  apiRoute<Category[]>('GET', '/categories/', [category]),
  apiRoute<Tag[]>('GET', '/tags/', [tag]),
  apiRoute<PaginatedResponse<BudgetEntry>>('GET', '/budget-entries/', { items: [linkedEntry], total: 1, has_more: false }),
  queryRoute<InstallmentPlans>('GET', '/budget-entries/installment-plans', () => ({
    items: [{ ...earlierPlan, recordable: world.recordable }, ...(world.planSaved ? [planRow] : [])],
    auto_post_scheduled: true,
    today: TODAY,
  })),
  // The earlier plan, as Posted reads it.
  apiRoute<FullBudgetEntry>('GET', `/budget-entries/${earlierPlan.entry_id}`, {
    ...savedPlan,
    id: earlierPlan.entry_id,
    name: earlierPlan.name,
    amount: earlierPlan.amount,
    kind: 'installment',
    anchor_day: 5,
    next_occurrence: '2026-12-05T00:00:00',
    max_occurrences: 6,
    occurrences_paid: 4,
  }),
  queryRoute<EntryOccurrences>('GET', `/budget-entries/${earlierPlan.entry_id}/occurrences`, () => ({
    entry_id: earlierPlan.entry_id,
    today: TODAY,
    capped: false,
    kind: 'installment',
    due_unposted: 0,
    omitted: 0,
    occurrences: [{ occurrence_date: '2026-12-05', effective_date: '2026-12-05', due: false, linked: null, skipped_before: 0 }],
  })),
  apiRoute<Transaction>('POST', `/budget-entries/${earlierPlan.entry_id}/materialize`, { ...savedTransaction, id: 72, description: 'Phone', amount: 1000 }, 201),
  apiRoute<DashboardDue>('GET', '/dashboard/due', emptyDue),
  apiRoute<PaginatedResponse<Transaction>>('GET', '/transactions/', emptyPage<Transaction>()),
  apiRoute<{ items: DescriptionSuggestion[] }>('GET', '/transactions/description-suggestions', { items: [] }),
  apiRoute<FullTransaction>('POST', '/transactions/', savedTransaction, 201),
  apiRoute<RepeatingCreated>('POST', '/transactions/repeating', { transaction: savedTransaction, entry: { ...savedPlan, id: 62 } }, 201),
  apiRoute<ReceivedShare[]>('GET', '/shares/received', []),
  apiRoute<ReceivedHouseholdShare[]>('GET', '/shares/received/household', []),
  apiRoute<HouseholdShares>('GET', '/tags/household/shares', { tag_id: 1, shares: [] }),
  apiRoute<HouseholdView[]>('GET', '/household/', []),
]

interface App {
  api: ApiMock
  world: World
  plans: PlanCall[]
  /** Holds the plan create's answer (it is still counted in `plans`); the returned function sends it. */
  holdPlan: () => () => void
  /** Holds the account list's answer; the returned function sends it. */
  holdAccounts: () => () => void
  /** Holds Posted's answer on the card's earlier plan; the returned function sends it. */
  holdPosted: () => () => void
}

/** Signs in, fixes the clock and fakes the API; the plan create answers with `replies` in turn (the last repeats). */
async function openApp(page: Page, replies: PlanReply[] = ['ok'], options: { now?: Date; recordable?: boolean } = {}): Promise<App> {
  const world: World = { cardName: 'Sample Visa', closeDay: 5, planSaved: false, recordable: options.recordable ?? false }
  const plans: PlanCall[] = []
  const planGate: Gate = { held: null }
  const accountsGate: Gate = { held: null }
  const postedGate: Gate = { held: null }
  await page.clock.setFixedTime(options.now ?? NOW)
  await signedIn(page, user)
  const api = await mockApi(page, [], { allow: stubs(world) })
  // Registered after the catch-all, so they are asked first; a released call falls through to it.
  await page.route(
    (url) => url.pathname === '/api/v1/accounts/',
    async (route) => {
      if (accountsGate.held) await accountsGate.held
      await route.fallback()
    },
  )
  await page.route(
    (url) => url.pathname === `/api/v1/budget-entries/${earlierPlan.entry_id}/materialize`,
    async (route) => {
      if (postedGate.held) await postedGate.held
      await route.fallback()
    },
  )
  // Registered after the catch-all, so it answers the plan create first; every other call falls through to it.
  await page.route(
    (url) => url.pathname === '/api/v1/budget-entries/',
    async (route) => {
      const request = route.request()
      if (request.method() !== 'POST') {
        await route.fallback()
        return
      }
      plans.push({ body: request.postDataJSON() as Record<string, unknown>, idempotencyKey: request.headers()['idempotency-key'] })
      const reply = replies[Math.min(plans.length - 1, replies.length - 1)]
      if (planGate.held) await planGate.held
      if (reply === 'drop') {
        await route.abort('failed')
        return
      }
      if (reply === 'stale') {
        // The card's close day was changed while the form was open: the API refuses and writes nothing.
        world.closeDay = 24
        await route.fulfill({ status: 422, json: { detail: STALE_CLOSE } })
        return
      }
      world.planSaved = true
      await route.fulfill({ status: 201, json: savedPlan })
    },
  )
  return { api, world, plans, holdPlan: () => hold(planGate), holdAccounts: () => hold(accountsGate), holdPosted: () => hold(postedGate) }
}

const dialogOf = (page: Page): Locator => page.locator('.modal-backdrop').last()

/** Opens Add Transaction on the Transactions page. */
async function openAdd(page: Page): Promise<Locator> {
  // The bar's Add opens over Activity, or over Plans where the due list is (STU-993).
  if (!/\/(transactions|allocations\?.*)$/.test(page.url())) await page.goto('/transactions')
  await addButton(page).click()
  const dialog = dialogOf(page)
  await expect(dialog.getByRole('heading', { name: 'Add transaction' })).toBeVisible()
  return dialog
}

/** Picks an account in the transaction form's account dropdown (STU-818). */
async function pickAccount(dialog: Locator, name: string): Promise<void> {
  await chooseAccount(dialog, 'account_id', name)
  await expect(accountTrigger(dialog, 'account_id').locator('[data-account-option-name]')).toHaveText(name)
}

/** Fills a card purchase as an installment: description, card, Installment on, the total and a month pick. */
async function fillInstallment(dialog: Locator, args: { description?: string; card?: string; total: string; months: number }): Promise<void> {
  await dialog.getByPlaceholder('Add notes about this transaction').fill(args.description ?? 'Laptop')
  await pickAccount(dialog, args.card ?? 'Sample Visa')
  await dialog.getByTestId('installment-toggle').check()
  await dialog.getByRole('textbox', { name: 'Purchase total' }).fill(args.total)
  if ([3, 6, 12, 24].includes(args.months)) {
    await dialog.getByTestId(`installment-months-${args.months}`).click()
  } else {
    await dialog.locator('#installment-months').fill(String(args.months))
  }
}

const deferToggle = (dialog: Locator): Locator => dialog.getByTestId('installment-defer-toggle')
const firstCharge = (dialog: Locator, day: string): Locator => dialog.getByTestId(`installment-first-charge-${day}`)

/** The First charge buttons' labels, in order. */
async function choiceLabels(dialog: Locator): Promise<string[]> {
  return dialog.getByTestId('installment-first-charge').getByRole('button').allTextContents()
}

async function setPurchaseDate(dialog: Locator, day: string): Promise<void> {
  await dialog.getByTestId('transaction-date').fill(day)
}

async function save(dialog: Locator): Promise<void> {
  await dialog.getByRole('button', { name: 'Add transaction', exact: true }).click()
}

const savedToast = (page: Page): Locator => page.locator('[data-testid="save-toast"][data-state="saved"]')

/**
 * Records Posted on the card's earlier plan from the Due card, with its answer held. When the returned function
 * releases it, the save lands and the page fetches the account list again in the background, as any Due-card save does.
 */
async function postEarlierPlanHeld(page: Page, app: App): Promise<() => void> {
  await page.goto('/transactions')
  await expandDue(page)
  await page.getByTestId('due-tab-installments').click()
  const row = page.locator(`[data-testid="due-row"][data-kind="installment"][data-source="budget_entry:${earlierPlan.entry_id}"]`)
  const release = app.holdPosted()
  await row.getByTestId('due-posted').click()
  const record = page.getByTestId('mark-paid-dialog')
  await expect(record).toBeVisible()
  const sent = page.waitForRequest((request) => request.method() === 'POST' && request.url().endsWith(`/budget-entries/${earlierPlan.entry_id}/materialize`))
  await record.locator('[data-variant="primary"]').first().click()
  await sent
  await expect(record).toBeHidden()
  return release
}

test('toggle_defaults_off_and_first_charge_lists_eligible_dates', async ({ page }) => {
  await openApp(page)
  const dialog = await openAdd(page)
  await fillInstallment(dialog, { total: '9000', months: 3 })

  // Off by default: the help line shows and the First charge choice is hidden.
  await expect(deferToggle(dialog)).toBeVisible()
  await expect(deferToggle(dialog)).not.toBeChecked()
  await expect(deferToggle(dialog)).toBeEnabled()
  await expect(dialog.getByText('Buy now, pay later', { exact: true })).toBeVisible()
  await expect(dialog.getByTestId('installment-defer-help')).toHaveText('The first charge lands on a later statement.')
  await expect(dialog.getByTestId('installment-first-charge')).toHaveCount(0)

  // On: the three closes after the purchase's own (Dec 5), the earliest selected.
  await deferToggle(dialog).check()
  await expect(dialog.getByText('First charge', { exact: true })).toBeVisible()
  expect(await choiceLabels(dialog)).toEqual(['Jan 5, 2027', 'Feb 5, 2027', 'Mar 5, 2027'])
  await expect(firstCharge(dialog, '2027-01-05')).toHaveAttribute('aria-pressed', 'true')
  await expect(firstCharge(dialog, '2027-02-05')).toHaveAttribute('aria-pressed', 'false')

  // A later purchase date drops Jan 5: the selection moves to the earliest close now offered.
  await setPurchaseDate(dialog, '2026-12-10')
  expect(await choiceLabels(dialog)).toEqual(['Feb 5, 2027', 'Mar 5, 2027', 'Apr 5, 2027'])
  await expect(firstCharge(dialog, '2027-02-05')).toHaveAttribute('aria-pressed', 'true')
  await expect(deferToggle(dialog)).toBeChecked()

  // A card with another close day: Feb 5 is not offered there, so its earliest close is selected.
  await pickAccount(dialog, 'Metro Mastercard')
  await expect(deferToggle(dialog)).toBeChecked()
  expect(await choiceLabels(dialog)).toEqual(['Jan 24, 2027', 'Feb 24, 2027', 'Mar 24, 2027'])
  await expect(firstCharge(dialog, '2027-01-24')).toHaveAttribute('aria-pressed', 'true')

  // A choice still offered is kept; a close in this year is labelled without the year.
  await setPurchaseDate(dialog, TODAY)
  expect(await choiceLabels(dialog)).toEqual(['Dec 24', 'Jan 24, 2027', 'Feb 24, 2027'])
  await expect(firstCharge(dialog, '2027-01-24')).toHaveAttribute('aria-pressed', 'true')

  // A backdated purchase leaves out the closes on or before today (Sep 24 and Oct 24 have passed; Nov 24 has not).
  await setPurchaseDate(dialog, '2026-08-20')
  expect(await choiceLabels(dialog)).toEqual(['Nov 24'])
  await expect(firstCharge(dialog, '2026-11-24')).toHaveAttribute('aria-pressed', 'true')

  // Off again: the choice is hidden.
  await deferToggle(dialog).uncheck()
  await expect(dialog.getByTestId('installment-first-charge')).toHaveCount(0)
})

test('no_eligible_close_disables_toggle_and_shows_reason', async ({ page }) => {
  const { api, plans } = await openApp(page)
  const dialog = await openAdd(page)
  await fillInstallment(dialog, { total: '9000', months: 3 })
  await deferToggle(dialog).check()
  await expect(firstCharge(dialog, '2027-01-05')).toHaveAttribute('aria-pressed', 'true')

  // Bought Aug 1: its own close is Aug 5, and Sep 5, Oct 5 and Nov 5 have all passed.
  await setPurchaseDate(dialog, '2026-08-01')
  await expect(deferToggle(dialog)).toBeVisible()
  await expect(deferToggle(dialog)).toBeDisabled()
  await expect(deferToggle(dialog)).not.toBeChecked()
  await expect(dialog.getByTestId('installment-defer-reason')).toHaveText('No first-charge dates are available for this purchase.')
  await expect(deferToggle(dialog)).toHaveAttribute('aria-describedby', 'installment-defer-help')
  await expect(dialog.getByTestId('installment-first-charge')).toHaveCount(0)
  await expect(dialog.getByTestId('installment-preview-deferred')).toHaveCount(0)

  // The cleared choice saves as today: the purchase is payment 1 of a repeating installment.
  await save(dialog)
  await expect.poll(() => api.count('POST', '/transactions/repeating')).toBe(1)
  expect(plans).toHaveLength(0)
})

test('foreign_currency_purchase_hides_toggle', async ({ page }) => {
  const { api, plans } = await openApp(page)
  const dialog = await openAdd(page)
  await fillInstallment(dialog, { total: '9000', months: 3 })
  await deferToggle(dialog).check()
  await firstCharge(dialog, '2027-02-05').click()
  await expect(firstCharge(dialog, '2027-02-05')).toHaveAttribute('aria-pressed', 'true')

  // A pending purchase in the card's currency still offers it.
  await dialog.getByText('Mark as posted', { exact: true }).click()
  await expect(deferToggle(dialog)).toBeVisible()

  // In another currency the toggle is hidden and the choice is cleared.
  const currency = dialog.locator('label:text-is("Currency") + select')
  await currency.selectOption('USD')
  await expect(dialog.getByTestId('installment-defer')).toHaveCount(0)
  await expect(deferToggle(dialog)).toHaveCount(0)
  // Today's installment: the months fold to their summary and no deferred preview stays up.
  await expect(dialog.getByTestId('installment-summary')).toBeVisible()
  await expect(dialog.getByTestId('installment-preview')).toHaveCount(0)

  // Save behaves as with the toggle off: the purchase is payment 1, and no plan alone is created.
  await save(dialog)
  await expect.poll(() => api.count('POST', '/transactions/repeating')).toBe(1)
  const body = api.bodies('POST', '/transactions/repeating')[0] as { transaction: Record<string, unknown>; repeat: Record<string, unknown> }
  expect(body.transaction).toMatchObject({ account_id: CARD_ID, projected_amount: 3000, projected_currency: 'USD', is_posted: false })
  expect(body.repeat).toMatchObject({ max_occurrences: 3, amount: 3000, final_amount: 3000 })
  expect(plans).toHaveLength(0)

  // Back in the card's currency, the toggle returns off.
  const again = await openAdd(page)
  await fillInstallment(again, { total: '9000', months: 3 })
  await again.getByText('Mark as posted', { exact: true }).click()
  await again.locator('label:text-is("Currency") + select').selectOption('USD')
  await expect(deferToggle(again)).toHaveCount(0)
  await again.locator('label:text-is("Currency") + select').selectOption('PHP')
  await expect(deferToggle(again)).toBeVisible()
  await expect(deferToggle(again)).not.toBeChecked()
})

test('toggle_off_saves_purchase_as_payment_one', async ({ page }) => {
  const { api, plans } = await openApp(page)

  // Never turned on.
  let dialog = await openAdd(page)
  await fillInstallment(dialog, { total: '10000', months: 3 })
  await expect(deferToggle(dialog)).not.toBeChecked()
  await save(dialog)
  await expect.poll(() => api.count('POST', '/transactions/repeating')).toBe(1)

  // Turned on, a close chosen, then turned off again.
  dialog = await openAdd(page)
  await fillInstallment(dialog, { total: '10000', months: 3 })
  await deferToggle(dialog).check()
  await firstCharge(dialog, '2027-03-05').click()
  await expect(dialog.getByTestId('installment-preview-first')).toContainText('on Mar 5th, 2027')
  await deferToggle(dialog).uncheck()
  await expect(dialog.getByTestId('installment-preview-deferred')).toHaveCount(0)
  await save(dialog)
  await expect.poll(() => api.count('POST', '/transactions/repeating')).toBe(2)

  // Both are today's save: this transaction is payment 1, dated the purchase day, and the entry holds the rest.
  for (const sent of api.bodies('POST', '/transactions/repeating') as Array<{ transaction: Record<string, unknown>; repeat: Record<string, unknown> }>) {
    expect(sent.transaction).toMatchObject({ account_id: CARD_ID, amount: 3333.33, description: 'Laptop', is_posted: true })
    expect(sent.transaction.transaction_date).toBe(`${TODAY}T00:00:00.000Z`)
    expect(sent.repeat).toMatchObject({ cadence: 'monthly', end_mode: 'after_occurrences', max_occurrences: 3, amount: 3333.33, final_amount: 3333.34 })
    expect(sent.repeat).not.toHaveProperty('anchor_day')
  }
  expect(plans).toHaveLength(0)
  expect(api.count('POST', '/transactions/')).toBe(0)
})

test('preview_and_save_use_selected_close_and_card_anchor', async ({ page }) => {
  const { api, plans } = await openApp(page)
  const dialog = await openAdd(page)
  await dialog.getByPlaceholder('Add notes about this transaction').fill('Laptop')
  await pickAccount(dialog, 'Sample Visa')
  // The allocation comes with a linked recurring entry (its category too); Installment then drops the link.
  await dialog.locator('label:text-is("Recurring entry (optional)") ~ select').selectOption(String(LINKED_ENTRY_ID))
  await expect(dialog.locator('[data-field="category_id"] [data-picker-value]')).toContainText('Gadgets')
  await dialog.getByTestId('tag-picker').getByRole('button', { name: 'Work', exact: true }).click()
  await dialog.getByTestId('installment-toggle').check()
  await dialog.getByRole('textbox', { name: 'Purchase total' }).fill('10000')
  await dialog.getByTestId('installment-months-3').click()
  await deferToggle(dialog).check()
  await firstCharge(dialog, '2027-02-05').click()

  // The preview, as shown before Save (the months fold to their summary, the dates stay): the chosen close first,
  // every payment date, and that nothing is charged before it.
  await expect(dialog.getByTestId('installment-summary')).toBeVisible()
  const preview = dialog.getByTestId('installment-preview')
  await expect(preview).toBeVisible()
  await expect(dialog.getByTestId('installment-preview-first')).toHaveText('First payment ₱3,333.33 on Feb 5th, 2027')
  await expect(dialog.getByTestId('installment-preview-rest')).toHaveText('Then ₱3,333.33 a month for 1 month, Mar 5th, 2027')
  await expect(dialog.getByTestId('installment-preview-last')).toHaveText('Last payment ₱3,333.34 on Apr 5th, 2027')
  await expect(dialog.getByTestId('installment-preview-dates')).toHaveText('On the statement closes: Feb 5th, 2027, Mar 5th, 2027, Apr 5th, 2027')
  await expect(dialog.getByTestId('installment-preview-deferred')).toHaveText('Nothing is charged before Feb 5th, 2027. Only the plan is saved.')
  await expect(preview).not.toContainText('this transaction')

  await save(dialog)
  await expect.poll(() => plans.length).toBe(1)
  expect(plans[0].body).toEqual({
    name: 'Laptop',
    entry_type: 'expense',
    amount: 3333.33,
    final_amount: 3333.34,
    currency: 'PHP',
    cadence: 'monthly',
    next_occurrence: '2027-02-05T00:00:00Z',
    anchor_day: 5,
    end_mode: 'after_occurrences',
    max_occurrences: 3,
    account_id: CARD_ID,
    category_id: CATEGORY_ID,
    allocation_id: ALLOCATION_ID,
    tag_ids: [TAG_ID],
  })
  expect(plans[0].idempotencyKey).toBeTruthy()
  await expect(savedToast(page)).toBeVisible()
  expect(api.count('POST', '/transactions/')).toBe(0)
  expect(api.count('POST', '/transactions/repeating')).toBe(0)
})

test('deferred_save_retry_reuses_idempotency_key', async ({ page }) => {
  // The first send loses its connection (the outcome is unknown); Retry sends it again.
  const { api, plans } = await openApp(page, ['drop', 'ok'])
  await slowReplies(page)
  const dialog = await openAdd(page)
  await fillInstallment(dialog, { total: '10000', months: 3 })
  await deferToggle(dialog).check()
  await firstCharge(dialog, '2027-02-05').click()
  await save(dialog)

  const failed = page.locator('[data-testid="save-toast"][data-state="failed"]')
  await expect(failed).toBeVisible()
  await expect(failed.getByTestId('save-toast-retry')).toBeVisible()
  await expect(failed.getByTestId('save-toast-edit')).toHaveCount(0)
  expect(plans).toHaveLength(1)
  await failed.getByTestId('save-toast-retry').click()

  await expect.poll(() => plans.length).toBe(2)
  await expect(savedToast(page)).toContainText('Installment plan saved')
  // One save identity: the same key and the same plan, and no transaction at any point.
  expect(plans[0].idempotencyKey).toBeTruthy()
  expect(plans[1].idempotencyKey).toBe(plans[0].idempotencyKey)
  expect(plans[1].body).toEqual(plans[0].body)
  expect(api.count('POST', '/transactions/')).toBe(0)
  expect(api.count('POST', '/transactions/repeating')).toBe(0)
})

test('stale_close_error_refreshes_first_charge_choices', async ({ page }) => {
  const { api, plans, holdAccounts } = await openApp(page, ['stale', 'ok'])
  await slowReplies(page)
  const dialog = await openAdd(page)
  await fillInstallment(dialog, { description: 'Laptop', total: '10000', months: 3 })
  await deferToggle(dialog).check()
  await firstCharge(dialog, '2027-02-05').click()
  await save(dialog)

  // Refused: nothing was written, and the toast offers Edit.
  const failed = page.locator('[data-testid="save-toast"][data-state="failed"]')
  await expect(failed).toContainText(STALE_CLOSE)
  expect(plans).toHaveLength(1)
  const accountReads = api.count('GET', '/accounts/')
  // The card's settings are fetched again on Edit; their answer is held for now.
  const releaseAccounts = holdAccounts()
  await failed.getByTestId('save-toast-edit').click()

  // The draft is back as typed, with the refusal shown in the Installment section.
  const reopened = dialogOf(page)
  await expect(reopened.getByPlaceholder('Add notes about this transaction')).toHaveValue('Laptop')
  await expect(reopened.locator('[data-field="account_id"] [data-account-option-name]')).toContainText('Sample Visa')
  await expect(reopened.getByRole('textbox', { name: 'Purchase total' })).toHaveValue('10000')
  await expect(reopened.getByTestId('installment-summary-months')).toHaveText('3 months')
  await expect(reopened.getByTestId('installment-error')).toHaveText(STALE_CLOSE)
  await expect(deferToggle(reopened)).toBeChecked()

  // Until the fresh settings are applied, neither button nor Enter sends the old anchor again.
  await expect(reopened.getByRole('button', { name: 'Add transaction', exact: true })).toBeDisabled()
  await expect(reopened.getByTestId('save-and-add-another')).toBeDisabled()
  await reopened.getByRole('textbox', { name: 'Purchase total' }).press('Enter')
  await page.waitForTimeout(300)
  expect(plans).toHaveLength(1)
  await expect(firstCharge(reopened, '2027-02-05')).toHaveAttribute('aria-pressed', 'true')
  releaseAccounts()

  // The card's close settings were fetched again (now the 24th): the choices are worked out anew, and Feb 5,
  // no longer a close, gives way to the earliest one.
  await expect.poll(() => api.count('GET', '/accounts/')).toBeGreaterThan(accountReads)
  await expect(reopened.getByRole('button', { name: 'Add transaction', exact: true })).toBeEnabled()
  await expect.poll(() => choiceLabels(reopened)).toEqual(['Dec 24', 'Jan 24, 2027', 'Feb 24, 2027'])
  await expect(firstCharge(reopened, '2026-12-24')).toHaveAttribute('aria-pressed', 'true')
  await expect(reopened.getByTestId('installment-preview-first')).toContainText('on Dec 24th, 2026')

  // Nothing is sent again until Save.
  await page.waitForTimeout(500)
  expect(plans).toHaveLength(1)
  await save(reopened)
  await expect.poll(() => plans.length).toBe(2)
  expect(plans[1].body).toMatchObject({ next_occurrence: '2026-12-24T00:00:00Z', anchor_day: 24, max_occurrences: 3 })
  await expect(savedToast(page)).toContainText('Installment plan saved')
})

test('background_close_day_change_keeps_choice_and_sends_original_anchor', async ({ page }) => {
  const app = await openApp(page, ['stale'], { recordable: true })
  await slowReplies(page)
  const { api, world, plans } = app
  const releasePosted = await postEarlierPlanHeld(page, app)
  const dialog = await openAdd(page)
  await fillInstallment(dialog, { total: '10000', months: 3 })
  await deferToggle(dialog).check()
  await firstCharge(dialog, '2027-02-05').click()

  // The card's close day changes while the form is open, and the page fetches the account list again.
  world.closeDay = 24
  world.cardName = 'Sample Visa Signature'
  const accountReads = api.count('GET', '/accounts/')
  releasePosted()
  await expect.poll(() => api.count('GET', '/accounts/')).toBeGreaterThan(accountReads)
  await expect(dialog.locator('[data-field="account_id"] [data-account-option-name]')).toContainText('Sample Visa Signature')

  // The choice stays as it was made: the same closes, the same selection, the same preview.
  await expect(deferToggle(dialog)).toBeChecked()
  await expect.poll(() => choiceLabels(dialog)).toEqual(['Jan 5, 2027', 'Feb 5, 2027', 'Mar 5, 2027'])
  await expect(firstCharge(dialog, '2027-02-05')).toHaveAttribute('aria-pressed', 'true')
  await expect(dialog.getByTestId('installment-preview-first')).toHaveText('First payment ₱3,333.33 on Feb 5th, 2027')

  // Save sends the close day the choice was made with, so the server refuses it (AC6) and nothing is written.
  await save(dialog)
  await expect.poll(() => plans.length).toBe(1)
  expect(plans[0].body).toMatchObject({ next_occurrence: '2027-02-05T00:00:00Z', anchor_day: 5, account_id: CARD_ID })
  await expect(page.locator('[data-testid="save-toast"][data-state="failed"]')).toContainText(STALE_CLOSE)
  expect(api.count('POST', '/transactions/')).toBe(0)
  expect(api.count('POST', '/transactions/repeating')).toBe(0)
})

test('removed_cycle_while_open_saves_deferred_plan_on_selected_close', async ({ page }) => {
  const app = await openApp(page, ['ok'], { recordable: true })
  const { api, world, plans } = app
  const releasePosted = await postEarlierPlanHeld(page, app)
  const dialog = await openAdd(page)
  await fillInstallment(dialog, { total: '10000', months: 3 })
  await deferToggle(dialog).check()
  await firstCharge(dialog, '2027-02-05').click()

  // The card's statement cycle is removed while the form is open, and the page fetches the account list again.
  world.closeDay = null
  world.cardName = 'Sample Visa Signature'
  const accountReads = api.count('GET', '/accounts/')
  releasePosted()
  await expect.poll(() => api.count('GET', '/accounts/')).toBeGreaterThan(accountReads)
  await expect(dialog.locator('[data-field="account_id"] [data-account-option-name]')).toContainText('Sample Visa Signature')

  // The toggle and the chosen close stay.
  await expect(deferToggle(dialog)).toBeChecked()
  await expect(firstCharge(dialog, '2027-02-05')).toHaveAttribute('aria-pressed', 'true')

  // Save still creates the deferred plan on the chosen close, and no transaction.
  await save(dialog)
  await expect.poll(() => plans.length).toBe(1)
  expect(plans[0].body).toMatchObject({ next_occurrence: '2027-02-05T00:00:00Z', anchor_day: 5, account_id: CARD_ID, max_occurrences: 3 })
  // The earlier plan's Posted has its own toast.
  await expect(savedToast(page).filter({ hasText: 'Installment plan saved' })).toBeVisible()
  expect(api.count('POST', '/transactions/')).toBe(0)
  expect(api.count('POST', '/transactions/repeating')).toBe(0)
})

test('deferred_plan_disables_posting_date_and_skips_its_check', async ({ page }) => {
  const { api, plans } = await openApp(page)
  const dialog = await openAdd(page)
  await fillInstallment(dialog, { total: '10000', months: 3 })
  // A future purchase marked as posted, with a posting date past the entry limit.
  await setPurchaseDate(dialog, '2026-11-25')
  await dialog.getByText('Mark as posted', { exact: true }).click()
  await expect(dialog.getByTestId('future-posted-note')).toBeVisible()
  const posting = dialog.getByTestId('posting-date')
  await posting.fill('2099-01-01')

  // Deferred, the save sends no transaction: the posting date is disabled (its value kept) and its hint is hidden.
  await deferToggle(dialog).check()
  await expect(posting).toBeDisabled()
  await expect(posting).toHaveValue('2099-01-01')
  await expect(dialog.getByTestId('future-posted-note')).toHaveCount(0)

  // Off again, both come back as they were.
  await deferToggle(dialog).uncheck()
  await expect(posting).toBeEnabled()
  await expect(posting).toHaveValue('2099-01-01')
  await expect(dialog.getByTestId('future-posted-note')).toBeVisible()

  // On again, Save is not stopped by the posting date: the plan is sent, and the future-date confirmation for a posted
  // transaction (STU-836) never opens, since a deferred plan sends no transaction.
  await deferToggle(dialog).check()
  await expect(posting).toBeDisabled()
  await save(dialog)
  await expect.poll(() => plans.length).toBe(1)
  await expect(page.getByTestId('confirm-dialog')).toHaveCount(0)
  expect(plans[0].body).toMatchObject({ next_occurrence: '2027-01-05T00:00:00Z', anchor_day: 5 })
  await expect(savedToast(page)).toContainText('Installment plan saved')
  expect(api.count('POST', '/transactions/')).toBe(0)
  expect(api.count('POST', '/transactions/repeating')).toBe(0)
})

test('plan_save_refreshes_card_data_and_shows_plan_toast_without_transaction_row_or_undo', async ({ page }) => {
  const { api, plans, holdPlan } = await openApp(page)
  // The card's credit is read first (on its page), then the app moves to Plans, where the due list is (STU-993), without
  // a reload, so a credit figure shown later comes from a refetch, not from the first read.
  await page.goto(`/accounts/${CARD_ID}`)
  await expect(page.getByTestId('credit-available')).toHaveText('₱100,000.00')
  await expandDue(page)
  await page.getByTestId('due-tab-installments').click()
  await expect(page.locator('[data-testid="due-row"][data-kind="installment"]')).toHaveCount(1)

  const dialog = await openAdd(page)
  await fillInstallment(dialog, { total: '10000', months: 3 })
  await deferToggle(dialog).check()
  await firstCharge(dialog, '2027-02-05').click()
  const requests: Request[] = []
  page.on('request', (request) => requests.push(request))
  const releasePlan = holdPlan()
  await save(dialog)

  // While the plan's answer is held (the save is in flight), no transaction placeholder or row is shown on Activity.
  const noRows = async (): Promise<void> => {
    await page.getByRole('link', { name: 'Activity', exact: true }).filter({ visible: true }).first().click()
    await expect(page).toHaveURL(/\/transactions$/)
    await expect(page.getByText('No transactions found')).toBeVisible()
    await expect(page.locator('[data-row-kind="pending-row"]')).toHaveCount(0)
    await expect(page.locator('article[data-transaction-id]')).toHaveCount(0)
    await page.goBack()
  }
  await expect.poll(() => plans.length).toBe(1)
  await expect(dialog).toBeHidden()
  await expect(savedToast(page)).toHaveCount(0)
  const reads = () => ({
    plans: api.count('GET', '/budget-entries/installment-plans'),
    credit: api.count('GET', `/cards/${CARD_ID}/credit`),
    due: api.count('GET', '/dashboard/due'),
  })
  const away = reads()
  await noRows()
  await expandDue(page)
  await expect(page.locator('[data-testid="due-row"][data-kind="installment"]')).toHaveCount(1)
  // Coming back to Plans reads its lists again: what is counted below is asked for after the save.
  await expect.poll(() => reads().plans > away.plans && reads().due > away.due).toBe(true)
  const before = reads()
  releasePlan()

  // The toast names the plan, with no View or Undo (nothing targets a transaction).
  const toast = savedToast(page)
  await expect(toast.getByTestId('save-toast-state')).toHaveText('Installment plan saved')
  await expect(toast.getByTestId('save-toast-message')).toHaveText('Laptop')
  await expect(toast.getByTestId('save-toast-undo')).toHaveCount(0)
  await expect(toast.getByTestId('save-toast-view')).toHaveCount(0)
  expect(plans).toHaveLength(1)

  // No transaction request.
  expect(requests.filter((r) => r.method() !== 'GET' && /\/api\/v1\/transactions/.test(r.url()))).toHaveLength(0)

  // The card's Installments tab, its credit figures and the Due data are fetched again.
  await expect.poll(() => api.count('GET', '/budget-entries/installment-plans')).toBeGreaterThan(before.plans)
  await expect.poll(() => api.count('GET', '/dashboard/due')).toBeGreaterThan(before.due)
  await expect(page.locator(`[data-testid="due-row"][data-kind="installment"][data-source="budget_entry:${PLAN_ID}"]`)).toBeVisible()
  // No transaction row or "Saving…" placeholder in Activity's list after the save either.
  await noRows()
  await page.goBack()
  await expect(page).toHaveURL(new RegExp(`/accounts/${CARD_ID}$`))
  await expect(page.getByTestId('credit-available')).toHaveText('₱90,000.00')
  expect(api.count('GET', `/cards/${CARD_ID}/credit`)).toBeGreaterThan(before.credit)
})

test('card_shows_full_credit_hold_all_payments_left_and_next_charge', async ({ page }) => {
  const { plans } = await openApp(page)
  const dialog = await openAdd(page)
  await fillInstallment(dialog, { total: '10000', months: 3 })
  await deferToggle(dialog).check()
  await firstCharge(dialog, '2027-02-05').click()
  await save(dialog)
  await expect.poll(() => plans.length).toBe(1)
  await expect(savedToast(page)).toBeVisible()

  // The Installments tab: all three payments left, the next charge on the chosen close.
  await expandDue(page)
  await page.getByTestId('due-tab-installments').click()
  const plan = page.locator(`[data-testid="due-row"][data-kind="installment"][data-source="budget_entry:${PLAN_ID}"]`)
  await expect(plan).toBeVisible()
  await expect(plan).toContainText('3 of 3 left')
  await expect(plan).toContainText('Next charge Feb 5th, 2027')
  await expect(plan).toHaveAttribute('data-day', '2027-02-05')

  // The card page: the full price is held at once, with nothing pending or owed for the purchase.
  await page.goto(`/accounts/${CARD_ID}`)
  await expect(page.getByTestId('credit-available')).toHaveText('₱90,000.00')
  await expect(page.getByTestId('credit-held')).toHaveText('₱10,000.00 held for installments')
  await expect(page.getByTestId('card-credit-opening')).toHaveText(
    'Owed ₱0.00 · pending counted now ₱0.00 · held for installments ₱10,000.00 · missed months ₱0.00',
  )
})

test('card_without_cycle_hides_toggle_and_preserves_save_behavior', async ({ page }) => {
  const { api, plans } = await openApp(page)
  const dialog = await openAdd(page)
  await fillInstallment(dialog, { card: 'Plain Card', total: '10000', months: 3 })
  await expect(dialog.getByTestId('installment-summary-monthly')).toHaveText('₱3,333.33 a month')
  await expect(dialog.getByTestId('installment-defer')).toHaveCount(0)
  await expect(dialog.getByText('Buy now, pay later')).toHaveCount(0)

  // Moving to a card with a cycle offers it; back to the plain card hides it again.
  await pickAccount(dialog, 'Sample Visa')
  await expect(deferToggle(dialog)).toBeVisible()
  await deferToggle(dialog).check()
  await pickAccount(dialog, 'Plain Card')
  await expect(deferToggle(dialog)).toHaveCount(0)

  await save(dialog)
  await expect.poll(() => api.count('POST', '/transactions/repeating')).toBe(1)
  const body = api.bodies('POST', '/transactions/repeating')[0] as { transaction: Record<string, unknown>; repeat: Record<string, unknown> }
  expect(body.transaction).toMatchObject({ account_id: PLAIN_CARD_ID, amount: 3333.33 })
  expect(body.repeat).toMatchObject({ max_occurrences: 3, amount: 3333.33, final_amount: 3333.34 })
  expect(plans).toHaveLength(0)
})

test('one_month_saves_a_plan_when_deferred_and_a_transaction_when_off', async ({ page }) => {
  const { api, plans } = await openApp(page)

  // Deferred: a one-payment plan on the chosen close, and no transaction.
  let dialog = await openAdd(page)
  await fillInstallment(dialog, { description: 'Headphones', total: '4500', months: 1 })
  await deferToggle(dialog).check()
  await firstCharge(dialog, '2027-01-05').click()
  await expect(dialog.getByTestId('installment-preview-first')).toHaveText('First payment ₱4,500.00 on Jan 5th, 2027')
  await save(dialog)
  await expect.poll(() => plans.length).toBe(1)
  expect(plans[0].body).toMatchObject({
    name: 'Headphones',
    amount: 4500,
    final_amount: 4500,
    next_occurrence: '2027-01-05T00:00:00Z',
    anchor_day: 5,
    end_mode: 'after_occurrences',
    max_occurrences: 1,
    account_id: CARD_ID,
  })
  await expect(savedToast(page)).toContainText('Installment plan saved')
  expect(api.count('POST', '/transactions/')).toBe(0)
  expect(api.count('POST', '/transactions/repeating')).toBe(0)

  // Off: still just the transaction, with no entry.
  dialog = await openAdd(page)
  await fillInstallment(dialog, { description: 'Headphones', total: '4500', months: 1 })
  await expect(deferToggle(dialog)).not.toBeChecked()
  await save(dialog)
  await expect.poll(() => api.count('POST', '/transactions/')).toBe(1)
  expect(api.bodies('POST', '/transactions/')[0]).toMatchObject({ account_id: CARD_ID, amount: 4500, description: 'Headphones' })
  expect(api.count('POST', '/transactions/repeating')).toBe(0)
  expect(plans).toHaveLength(1)
})

// A browser outside Manila: its own day lags Manila's, and the page's cached Manila day can lag the clock.
test.describe('outside Manila', () => {
  test.use({ timezoneId: 'America/New_York' })

  test('first_charge_that_became_manila_today_is_not_saved', async ({ page }) => {
    // Two minutes before Manila's midnight into Nov 24 (still the morning of Nov 23 in New York).
    const { api, plans } = await openApp(page, ['ok'], { now: new Date('2026-11-23T23:58:00+08:00') })
    const dialog = await openAdd(page)
    await fillInstallment(dialog, { card: 'Metro Mastercard', total: '9000', months: 3 })
    // Bought Oct 20: its own close is Oct 24, so the closes offered are Nov 24, Dec 24 and Jan 24.
    await setPurchaseDate(dialog, '2026-10-20')
    await deferToggle(dialog).check()
    expect(await choiceLabels(dialog)).toEqual(['Nov 24', 'Dec 24', 'Jan 24, 2027'])
    await expect(firstCharge(dialog, '2026-11-24')).toHaveAttribute('aria-pressed', 'true')

    // Manila's midnight passes with the form open: Nov 24 is Manila's today, so it can no longer be the first charge.
    await page.clock.setFixedTime(new Date('2026-11-24T00:01:00+08:00'))
    await save(dialog)

    // Nothing is saved: the choice is worked out again, the earliest close now offered is selected, and the error says why.
    await expect(dialog.getByTestId('installment-error')).toHaveText(
      'The first charge can no longer be on Nov 24th, 2026: that statement has closed. Dec 24th, 2026 is selected now. Save again to use it.',
    )
    await expect.poll(() => choiceLabels(dialog)).toEqual(['Dec 24', 'Jan 24, 2027'])
    await expect(firstCharge(dialog, '2026-12-24')).toHaveAttribute('aria-pressed', 'true')
    await expect(dialog.getByTestId('installment-preview-first')).toHaveText('First payment ₱3,000.00 on Dec 24th, 2026')
    await page.waitForTimeout(300)
    expect(plans).toHaveLength(0)

    // Saving again sends the plan on the close now selected.
    await save(dialog)
    await expect.poll(() => plans.length).toBe(1)
    expect(plans[0].body).toMatchObject({ next_occurrence: '2026-12-24T00:00:00Z', anchor_day: 24, account_id: OTHER_CARD_ID })
    await expect(savedToast(page)).toContainText('Installment plan saved')
    expect(api.count('POST', '/transactions/')).toBe(0)
    expect(api.count('POST', '/transactions/repeating')).toBe(0)
  })
})
