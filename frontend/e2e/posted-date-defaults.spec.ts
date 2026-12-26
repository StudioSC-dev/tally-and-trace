// STU-836 in the browser: the transaction dialog's posting date defaults to the transaction date, and saving a posted
// transaction dated after today asks first ("Save with a future date?"). The API is faked in the browser and the clock
// is fixed to a Manila morning, so "today" and every date below are known. No stack is needed. Where the statement a
// row lands on matters (AC4), the outgoing request is checked here; `posting-date-edit.cjs` scenario `h` checks the
// placement against a real API.
import { expect, test } from '@playwright/test'
import type { Locator, Page } from '@playwright/test'
import type {
  Account,
  BudgetEntry,
  CardCredit,
  Category,
  DashboardDue,
  DescriptionSuggestion,
  FullBudgetEntry,
  FullTransaction,
  HouseholdShares,
  HouseholdView,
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
import { addButton as addInBar } from './support/add'
import { landingStubs } from './support/landing'
import { apiRoute, mockApi, queryRoute } from './support/mockApi'
import type { ApiMock, ApiRoute } from './support/mockApi'
import { signedIn } from './support/signedIn'
import { slowReplies } from './support/saves'
import { descriptionBox, moreOptions, openMore } from './support/entryForm'
import { pastDouble } from './support/transactions'
import { discard } from './support/unsaved'

test.use({ locale: 'en-US', timezoneId: 'Asia/Manila' })

/** 09:00 in Manila on `TODAY`: the frozen browser clock. */
const NOW = new Date('2026-11-18T09:00:00+08:00')
const TODAY = '2026-11-18'

const CHECKING_ID = 1
/** Closes on the 5th, and its January 2027 statement closed on the 7th instead (a recorded override). */
const CARD_ID = 2
/** No statement cycle. */
const PLAIN_CARD_ID = 4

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

const card: Account = {
  id: CARD_ID,
  name: 'Sample Visa',
  account_type: 'credit',
  balance: 0,
  currency: 'PHP',
  credit_limit: 100000,
  billing_cycle_start: 5,
  days_until_due_date: 21,
  statement_closes: [{ month: '2027-01', close: '2027-01-07' }],
  payment_account_id: CHECKING_ID,
  tags: [],
  my_role: 'owner',
  owner_name: 'Ada Tester',
  permissions,
  is_active: true,
}

const plainCard: Account = { ...card, id: PLAIN_CARD_ID, name: 'Plain Card', billing_cycle_start: undefined, days_until_due_date: undefined, statement_closes: undefined }

const category: Category = { id: 21, name: 'Food', is_expense: true, kind: 'expense', is_active: true, created_at: '2026-01-01T00:00:00' }

const rowPermissions = { can_edit: true, can_delete: true, can_post: true, can_revert: true, can_tag: true }

const row = (id: number, description: string, extra: Partial<FullTransaction>): FullTransaction => ({
  view: 'full',
  id,
  account_id: CHECKING_ID,
  amount: 250,
  currency: 'PHP',
  description,
  transaction_type: 'debit',
  transaction_date: `${TODAY}T00:00:00`,
  is_posted: true,
  is_reconciled: false,
  is_recurring: false,
  transfer_fee: 0,
  tags: [],
  created_at: '2026-11-01T01:00:00',
  permissions: rowPermissions,
  created_by: 'Ada T.',
  ...extra,
})

/** A posted card row whose stored posting day differs from its transaction day. */
const STORED = row(101, 'Stored posting', { account_id: CARD_ID, transaction_date: '2026-11-10T00:00:00', posting_date: '2026-11-12T00:00:00' })
/** A posted row with no posting date. */
const MISSING = row(102, 'No posting', { transaction_date: '2026-11-11T00:00:00' })
/** A pending row. */
const PENDING = row(103, 'Pending buy', { transaction_date: '2026-11-09T00:00:00', is_posted: false, projected_amount: 250, projected_currency: 'PHP' })
const ROWS: FullTransaction[] = [STORED, MISSING, PENDING]

const savedTransaction = row(201, 'Saved', {})
const savedEntry: FullBudgetEntry = {
  view: 'full',
  id: 301,
  entry_type: 'expense',
  name: 'Saved',
  amount: 250,
  currency: 'PHP',
  cadence: 'monthly',
  next_occurrence: '2026-12-18T00:00:00',
  lead_time_days: 0,
  end_mode: 'indefinite',
  account_id: CHECKING_ID,
  is_active: true,
  tags: [],
  created_at: '2026-11-18T01:00:00',
  permissions: rowPermissions,
  created_by: 'Ada T.',
}

const credit: CardCredit = {
  account_id: CARD_ID,
  currency: 'PHP',
  limit: 100000,
  as_of: TODAY,
  available_now: 100000,
  available_with_planned: 100000,
  planned_by: null,
  complete: true,
  uncounted_shared: 0,
  unknown_count: 0,
  opening: { balance_owed: 0, pending_total: 0, installment_hold: 0, missed_total: 0 },
  planned_charges_total: 0,
  missed: [],
  planned_payments: [],
  checks: [],
  fx: [],
  fx_buffer_pct: 0,
}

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

/** `GET /transactions/` as the page asks it: the rows between `start_date` and `end_date`. */
const transactionsFor = (query: URLSearchParams): PaginatedResponse<Transaction> => {
  const start = query.get('start_date')?.slice(0, 10)
  const end = query.get('end_date')?.slice(0, 10)
  const items = ROWS.filter((t) => (!start || t.transaction_date.slice(0, 10) >= start) && (!end || t.transaction_date.slice(0, 10) <= end))
  return { items, total: items.length, has_more: false }
}

const stubs = (): ApiRoute[] => [
  ...landingStubs().filter((r) => r.path !== '/accounts/' && r.path !== '/tags/'),
  apiRoute<PaginatedResponse<Account>>('GET', '/accounts/', { items: [checking, card, plainCard], total: 3, has_more: false }),
  ...[checking, card, plainCard].map((a) => apiRoute<Account>('GET', `/accounts/${a.id}`, a)),
  apiRoute<{ items: CardCredit[] }>('GET', '/cards/credit', { items: [credit] }),
  apiRoute<MinimumDuePreset[]>('GET', '/accounts/minimum-due-presets', []),
  apiRoute<Category[]>('GET', '/categories/', [category]),
  apiRoute<Tag[]>('GET', '/tags/', []),
  apiRoute<PaginatedResponse<BudgetEntry>>('GET', '/budget-entries/', { items: [], total: 0, has_more: false }),
  apiRoute<InstallmentPlans>('GET', '/budget-entries/installment-plans', { items: [], auto_post_scheduled: true, today: TODAY }),
  apiRoute<DashboardDue>('GET', '/dashboard/due', emptyDue),
  queryRoute<PaginatedResponse<Transaction>>('GET', '/transactions/', transactionsFor),
  apiRoute<{ items: DescriptionSuggestion[] }>('GET', '/transactions/description-suggestions', { items: [] }),
  apiRoute<FullTransaction>('POST', '/transactions/', savedTransaction, 201),
  apiRoute<RepeatingCreated>('POST', '/transactions/repeating', { transaction: savedTransaction, entry: savedEntry }, 201),
  ...ROWS.flatMap((t) => [
    apiRoute<FullTransaction>('GET', `/transactions/${t.id}`, t),
    apiRoute<FullTransaction>('PUT', `/transactions/${t.id}`, t),
    apiRoute<RepeatingCreated>('POST', `/transactions/${t.id}/repeat`, { transaction: t, entry: savedEntry }, 201),
  ]),
  apiRoute<ReceivedShare[]>('GET', '/shares/received', []),
  apiRoute<ReceivedHouseholdShare[]>('GET', '/shares/received/household', []),
  apiRoute<HouseholdShares>('GET', '/tags/household/shares', { tag_id: 1, shares: [] }),
  apiRoute<HouseholdView[]>('GET', '/household/', []),
]

/** Every write this dialog can send. */
const WRITES: [ 'POST' | 'PUT', string][] = [
  ['POST', '/transactions/'],
  ['POST', '/transactions/repeating'],
  ['POST', '/budget-entries/'],
  ...ROWS.flatMap((t): ['POST' | 'PUT', string][] => [
    ['PUT', `/transactions/${t.id}`],
    ['POST', `/transactions/${t.id}/repeat`],
  ]),
]
const writesSent = (api: ApiMock): number => WRITES.reduce((sum, [method, path]) => sum + api.count(method, path), 0)

/** Signs in, fixes the clock and fakes the API. `refuseCreate`: `POST /transactions/` answers 422. */
async function openApp(page: Page, options: { refuseCreate?: boolean } = {}): Promise<ApiMock> {
  await page.clock.setFixedTime(NOW)
  await signedIn(page, user)
  const api = await mockApi(page, [], { allow: stubs() })
  if (options.refuseCreate) {
    // Registered after the catch-all, so it is asked first and answers the create itself.
    await page.route(
      (url) => url.pathname === '/api/v1/transactions/',
      async (route) => {
        if (route.request().method() !== 'POST') {
          await route.fallback()
          return
        }
        await route.fulfill({ status: 422, json: { detail: 'Refused for the test' } })
      },
    )
  }
  await page.goto('/transactions')
  await page.waitForLoadState('networkidle')
  return api
}

const dialogNamed = (page: Page, heading: string): Locator =>
  page.locator('.modal-backdrop').filter({ has: page.getByRole('heading', { name: heading, exact: true }) }).last()

async function openAdd(page: Page): Promise<Locator> {
  await addInBar(page).click()
  const dialog = dialogNamed(page, 'Add entry')
  await expect(dialog).toBeVisible()
  await openMore(dialog)
  return dialog
}

async function openEdit(page: Page, description: string): Promise<Locator> {
  await page.locator('[data-transaction-id]').filter({ hasText: description }).first().click()
  const actions = dialogNamed(page, description)
  await expect(actions).toBeVisible()
  await actions.getByRole('button', { name: 'Edit transaction', exact: true }).click()
  const dialog = dialogNamed(page, 'Edit entry')
  await expect(dialog).toBeVisible()
  // On a phone it is where Edit was.
  await pastDouble(moreOptions(dialog))
  await openMore(dialog)
  return dialog
}

const txDate = (dialog: Locator): Locator => dialog.getByTestId('transaction-date')
const postingDate = (dialog: Locator): Locator => dialog.getByTestId('posting-date')
const postedBox = (dialog: Locator): Locator => dialog.getByTestId('posted-switch')
const amountOf = (dialog: Locator): Locator => dialog.locator('#transaction-amount')
const descriptionOf = (dialog: Locator): Locator => descriptionBox(dialog)
const confirmOf = (page: Page): Locator => page.getByTestId('confirm-dialog')
const toasts = (page: Page): Locator => page.getByTestId('save-toast')
/** The save outbox's unsettled entries, from its localStorage mirror (`outboxStorageKey`, STU-605): queued but unsent saves count. */
const queuedSaves = (page: Page): Promise<number> =>
  page.evaluate((key) => {
    const raw = window.localStorage.getItem(key)
    return raw ? (JSON.parse(raw) as { entries: unknown[] }).entries.length : 0
  }, `tt.outbox.v1.${user.id}`)

async function pickAccount(dialog: Locator, name: string): Promise<void> {
  await chooseAccount(dialog, 'account_id', name)
  await expect(accountTrigger(dialog, 'account_id').locator('[data-account-option-name]')).toHaveText(name)
}

/** A posted entry: description, account, transaction date (a future one unticks the box, so it is ticked again) and amount. */
async function fillPosted(dialog: Locator, args: { description: string; account?: string; date: string; posting?: string; amount?: string }): Promise<void> {
  await descriptionOf(dialog).fill(args.description)
  await pickAccount(dialog, args.account ?? 'Everyday Checking')
  await txDate(dialog).fill(args.date)
  if (!(await postedBox(dialog).isChecked())) await postedBox(dialog).check()
  await expect(postedBox(dialog)).toBeChecked()
  if (args.posting !== undefined) await postingDate(dialog).fill(args.posting)
  await amountOf(dialog).fill(args.amount ?? '180')
}

const addButton = (dialog: Locator): Locator => dialog.getByRole('button', { name: 'Save', exact: true })
const saveChanges = (dialog: Locator): Locator => dialog.getByRole('button', { name: 'Save', exact: true })

/** Clicks a save and expects the future-date confirmation, with nothing queued or sent. */
async function expectConfirm(page: Page, api: ApiMock, submit: Locator): Promise<Locator> {
  await submit.click()
  const confirm = confirmOf(page)
  await expect(confirm).toBeVisible()
  await expect(confirm.getByTestId('confirm-dialog-title')).toHaveText('Save with a future date?')
  expect(writesSent(api), 'no write sent before confirming').toBe(0)
  await expect(toasts(page), 'no write queued before confirming').toHaveCount(0)
  return confirm
}

test('posting date follows the transaction date in Add', async ({ page }) => {
  await openApp(page)
  const dialog = await openAdd(page)
  await expect(postedBox(dialog)).toBeChecked()
  await expect(postingDate(dialog)).toHaveValue(TODAY)
  await txDate(dialog).fill('2026-11-10')
  await expect(postingDate(dialog)).toHaveValue('2026-11-10')
  await txDate(dialog).fill('2026-11-03')
  await expect(postingDate(dialog)).toHaveValue('2026-11-03')
  await expect(postedBox(dialog)).toBeChecked()
})

test('an edited posting date stops following', async ({ page }) => {
  await openApp(page)
  const dialog = await openAdd(page)
  await postingDate(dialog).fill('2026-11-12')
  await txDate(dialog).fill('2026-11-08')
  await expect(postingDate(dialog)).toHaveValue('2026-11-12')
  await txDate(dialog).fill('2026-11-15')
  await expect(postingDate(dialog)).toHaveValue('2026-11-12')
  await expect(postedBox(dialog)).toBeChecked()
})

test('a cleared posting date stays blank', async ({ page }) => {
  await openApp(page)
  const dialog = await openAdd(page)
  await postingDate(dialog).fill('')
  await txDate(dialog).fill('2026-11-08')
  await expect(postingDate(dialog)).toHaveValue('')
  await expect(postedBox(dialog)).toBeChecked()
})

test('re-ticking posted resets the posting date', async ({ page }) => {
  await openApp(page)
  const retick = async (dialog: Locator, txDay: string, next: string): Promise<void> => {
    expect(txDay < TODAY, 'the transaction date is backdated').toBe(true)
    await postedBox(dialog).uncheck()
    await expect(postingDate(dialog)).toHaveValue('')
    await expect(postingDate(dialog)).toBeDisabled()
    await postedBox(dialog).check()
    await expect(postingDate(dialog)).toHaveValue(txDay)
    // Untouched since, it follows the next transaction date.
    await txDate(dialog).fill(next)
    await expect(postedBox(dialog)).toBeChecked()
    await expect(postingDate(dialog)).toHaveValue(next)
  }

  await test.step('Add', async () => {
    const dialog = await openAdd(page)
    await txDate(dialog).fill('2026-11-10')
    await postingDate(dialog).fill('2026-11-14')
    await retick(dialog, '2026-11-10', '2026-11-09')
    await dialog.getByRole('button', { name: 'Close', exact: true }).click()
    await discard(page)
    await expect(dialog).toBeHidden()
  })

  await test.step('Edit of a pending entry', async () => {
    const dialog = await openEdit(page, 'Pending buy')
    await expect(postedBox(dialog)).not.toBeChecked()
    await postedBox(dialog).check()
    await expect(postingDate(dialog)).toHaveValue('2026-11-09')
    await retick(dialog, '2026-11-09', '2026-11-07')
    await dialog.getByRole('button', { name: 'Close', exact: true }).click()
    await discard(page)
    await expect(dialog).toBeHidden()
  })

  await test.step('Edit of an already-posted entry with a stored posting day', async () => {
    const dialog = await openEdit(page, 'Stored posting')
    await expect(postingDate(dialog)).toHaveValue('2026-11-12')
    await expect(txDate(dialog)).toHaveValue('2026-11-10')
    await retick(dialog, '2026-11-10', '2026-11-08')
  })
})

test('a backdated posted card entry lands on its own statement', async ({ page }) => {
  const api = await openApp(page)
  const dialog = await openAdd(page)
  // Nov 3 is on the statement closing Nov 5, which has closed; the open one closes Dec 5.
  await fillPosted(dialog, { description: 'Grabfood', account: 'Sample Visa', date: '2026-11-03' })
  await expect(postingDate(dialog)).toHaveValue('2026-11-03')
  await expect(dialog.getByTestId('posting-date-hint')).toHaveCount(0)
  await addButton(dialog).click()
  await expect.poll(() => api.bodies('POST', '/transactions/').length).toBe(1)
  await expect(confirmOf(page)).toHaveCount(0)
  expect(api.bodies('POST', '/transactions/')[0]).toMatchObject({
    account_id: CARD_ID,
    is_posted: true,
    transaction_date: '2026-11-03T00:00:00.000Z',
    posting_date: '2026-11-03T00:00:00.000Z',
  })
})

test('edit keeps a stored posting date', async ({ page }) => {
  const api = await openApp(page)
  const dialog = await openEdit(page, 'Stored posting')
  await expect(postingDate(dialog)).toHaveValue('2026-11-12')
  await txDate(dialog).fill('2026-11-08')
  await expect(postingDate(dialog)).toHaveValue('2026-11-12')
  await expect(postedBox(dialog)).toBeChecked()
  await saveChanges(dialog).click()
  await expect.poll(() => api.bodies('PUT', `/transactions/${STORED.id}`).length).toBe(1)
  expect(api.bodies('PUT', `/transactions/${STORED.id}`)[0]).toMatchObject({
    is_posted: true,
    transaction_date: '2026-11-08T00:00:00.000Z',
    posting_date: '2026-11-12T00:00:00.000Z',
  })
})

test('edit keeps a missing posting date', async ({ page }) => {
  const api = await openApp(page)
  const dialog = await openEdit(page, 'No posting')
  await expect(postingDate(dialog)).toHaveValue('')
  await txDate(dialog).fill('2026-11-08')
  await expect(postingDate(dialog)).toHaveValue('')
  await expect(postedBox(dialog)).toBeChecked()
  await saveChanges(dialog).click()
  await expect.poll(() => api.bodies('PUT', `/transactions/${MISSING.id}`).length).toBe(1)
  const body = api.bodies('PUT', `/transactions/${MISSING.id}`)[0] as Record<string, unknown>
  expect(body).toMatchObject({ is_posted: true, transaction_date: '2026-11-08T00:00:00.000Z' })
  expect('posting_date' in body, 'an untouched blank posting date is left out').toBe(false)
})

test('a posted future date asks before saving', async ({ page }) => {
  const api = await openApp(page)

  await test.step('a regular posted entry on a card without cycle settings', async () => {
    const dialog = await openAdd(page)
    await fillPosted(dialog, { description: 'Snacks', account: 'Plain Card', date: '2026-11-25' })
    const confirm = await expectConfirm(page, api, addButton(dialog))
    await expect(confirm.getByTestId('confirm-dialog-message')).toHaveText('The transaction date of "Snacks" is Nov 25th, 2026, after today.')
    await expect(confirm.getByTestId('confirm-dialog-cancel')).toHaveText('Fix the date')
    await expect(confirm.getByTestId('confirm-dialog-cancel')).toBeFocused()
    await expect(confirm.getByTestId('confirm-dialog-confirm')).toHaveText('Save anyway')
    await expect(confirm.getByTestId('confirm-dialog-confirm')).toHaveAttribute('data-variant', 'primary')
    await confirm.getByTestId('confirm-dialog-confirm').click()
    await expect.poll(() => api.count('POST', '/transactions/')).toBe(1)
    await expect(dialog).toBeHidden()
  })

  await test.step('a card with cycle settings: both dates on one statement', async () => {
    const dialog = await openAdd(page)
    await fillPosted(dialog, { description: 'Same statement', account: 'Sample Visa', date: '2026-11-25', posting: '2026-11-28' })
    await addButton(dialog).click()
    const confirm = confirmOf(page)
    await expect(confirm.getByTestId('confirm-dialog-message')).toHaveText(
      'The posting date of "Same statement" is Nov 28th, 2026, after today. It goes on the statement closing Dec 5th, 2026.',
    )
    await confirm.getByTestId('confirm-dialog-cancel').click()
    await dialog.getByRole('button', { name: 'Close', exact: true }).click()
    await discard(page)
    await expect(dialog).toBeHidden()
  })

  await test.step('a card with a close override: two future dates on different statements', async () => {
    const dialog = await openAdd(page)
    // Nov 25 is on the Dec 5 statement; Dec 20 is on January's, which closed on the 7th, not the usual 5th.
    await fillPosted(dialog, { description: 'Across a close', account: 'Sample Visa', date: '2026-11-25', posting: '2026-12-20' })
    await addButton(dialog).click()
    const confirm = confirmOf(page)
    await expect(confirm.getByTestId('confirm-dialog-message')).toHaveText(
      'The posting date of "Across a close" is Dec 20th, 2026, after today. It goes on the statement closing Jan 7th, 2027.',
    )
    await confirm.getByTestId('confirm-dialog-cancel').click()
    await dialog.getByRole('button', { name: 'Close', exact: true }).click()
    await discard(page)
    await expect(dialog).toBeHidden()
  })

  await test.step('a posted multi-payment installment whose first charge is immediate', async () => {
    const before = api.count('POST', '/transactions/')
    const dialog = await openAdd(page)
    await descriptionOf(dialog).fill('Laptop')
    await pickAccount(dialog, 'Sample Visa')
    await openMore(dialog)
    await dialog.getByTestId('installment-toggle').check()
    await dialog.getByRole('textbox', { name: 'Purchase total' }).fill('9000')
    await dialog.getByTestId('installment-months-3').click()
    await txDate(dialog).fill('2026-11-25')
    await postedBox(dialog).check()
    await expect(dialog.getByTestId('installment-defer-toggle')).not.toBeChecked()
    await addButton(dialog).click()
    const confirm = confirmOf(page)
    await expect(confirm).toBeVisible()
    await expect(confirm.getByTestId('confirm-dialog-message')).toHaveText(
      'The transaction date of "Laptop" is Nov 25th, 2026, after today. It goes on the statement closing Dec 5th, 2026.',
    )
    expect(api.count('POST', '/transactions/repeating'), 'nothing sent before confirming').toBe(0)
    // The regular entry's save, from the first step, is the only toast: this one queued nothing.
    expect(api.count('POST', '/transactions/')).toBe(before)
    await expect(page.locator('[data-testid="save-toast"]').filter({ hasText: 'Laptop' })).toHaveCount(0)
    await confirm.getByTestId('confirm-dialog-confirm').click()
    await expect.poll(() => api.count('POST', '/transactions/repeating')).toBe(1)
    expect(api.count('POST', '/transactions/')).toBe(before)
    expect(api.bodies('POST', '/transactions/repeating')[0]).toMatchObject({
      transaction: { is_posted: true, transaction_date: '2026-11-25T00:00:00.000Z', posting_date: '2026-11-25T00:00:00.000Z' },
    })
  })
})

test('fix the date returns to the form', async ({ page }) => {
  const api = await openApp(page)
  const cases: { name: string; date: string; posting: string; focus: 'transaction-date' | 'posting-date'; escape?: boolean }[] = [
    { name: 'a future transaction date', date: '2026-11-25', posting: '2026-11-17', focus: 'transaction-date' },
    { name: 'a future posting date', date: '2026-11-15', posting: '2026-11-26', focus: 'posting-date' },
    { name: 'equal future dates', date: '2026-11-27', posting: '2026-11-27', focus: 'transaction-date' },
    { name: 'Escape on a future posting date', date: '2026-11-15', posting: '2026-11-26', focus: 'posting-date', escape: true },
  ]
  for (const c of cases) {
    await test.step(c.name, async () => {
      const dialog = await openAdd(page)
      await fillPosted(dialog, { description: `Fix ${c.name}`, date: c.date, posting: c.posting, amount: '75' })
      const confirm = await expectConfirm(page, api, addButton(dialog))
      if (c.escape) await page.keyboard.press('Escape')
      else await confirm.getByTestId('confirm-dialog-cancel').click()
      await expect(confirm).toBeHidden()
      await expect(dialog).toBeVisible()
      await expect(dialog.getByTestId(c.focus)).toBeFocused()
      await expect(descriptionOf(dialog)).toHaveValue(`Fix ${c.name}`)
      await expect(amountOf(dialog)).toHaveValue('75')
      await expect(txDate(dialog)).toHaveValue(c.date)
      await expect(postingDate(dialog)).toHaveValue(c.posting)
      await expect(postedBox(dialog)).toBeChecked()
      await expect(accountTrigger(dialog, 'account_id').locator('[data-account-option-name]')).toHaveText('Everyday Checking')
      expect(writesSent(api), 'nothing saved').toBe(0)
      await expect(toasts(page)).toHaveCount(0)
      await dialog.getByRole('button', { name: 'Close', exact: true }).click()
      await discard(page)
      await expect(dialog).toBeHidden()
    })
  }
})

test('save anyway saves as entered', async ({ page }) => {
  const api = await openApp(page)

  await test.step('two different entered dates', async () => {
    const dialog = await openAdd(page)
    await fillPosted(dialog, { description: 'Two dates', date: '2026-11-20', posting: '2026-11-25' })
    const confirm = await expectConfirm(page, api, addButton(dialog))
    await confirm.getByTestId('confirm-dialog-confirm').click()
    await expect.poll(() => api.bodies('POST', '/transactions/').length).toBe(1)
    expect(api.bodies('POST', '/transactions/')[0]).toMatchObject({
      description: 'Two dates',
      is_posted: true,
      transaction_date: '2026-11-20T00:00:00.000Z',
      posting_date: '2026-11-25T00:00:00.000Z',
    })
  })

  await test.step('a future transaction date with the posting date cleared', async () => {
    const dialog = await openAdd(page)
    await fillPosted(dialog, { description: 'Cleared', date: '2026-11-25', posting: '' })
    await expect(postingDate(dialog)).toHaveValue('')
    const confirm = await expectConfirmAfter(page, api, addButton(dialog), 1)
    await confirm.getByTestId('confirm-dialog-confirm').click()
    await expect.poll(() => api.bodies('POST', '/transactions/').length).toBe(2)
    expect(api.bodies('POST', '/transactions/')[1]).toMatchObject({
      description: 'Cleared',
      is_posted: true,
      transaction_date: '2026-11-25T00:00:00.000Z',
      posting_date: '2026-11-25T00:00:00.000Z',
    })
  })
})

/** As `expectConfirm`, after `sent` writes already went. */
async function expectConfirmAfter(page: Page, api: ApiMock, submit: Locator, sent: number): Promise<Locator> {
  await submit.click()
  const confirm = confirmOf(page)
  await expect(confirm).toBeVisible()
  await expect(confirm.getByTestId('confirm-dialog-title')).toHaveText('Save with a future date?')
  expect(writesSent(api), 'no further write sent before confirming').toBe(sent)
  return confirm
}

test('a future posting date asks too', async ({ page }) => {
  const api = await openApp(page)

  await test.step('Add', async () => {
    const dialog = await openAdd(page)
    await fillPosted(dialog, { description: 'Posts later', date: TODAY, posting: '2026-11-25' })
    const confirm = await expectConfirm(page, api, addButton(dialog))
    await expect(confirm.getByTestId('confirm-dialog-message')).toHaveText('The posting date of "Posts later" is Nov 25th, 2026, after today.')
    await confirm.getByTestId('confirm-dialog-cancel').click()
    await dialog.getByRole('button', { name: 'Close', exact: true }).click()
    await discard(page)
    await expect(dialog).toBeHidden()
  })

  await test.step('Edit', async () => {
    const dialog = await openEdit(page, 'No posting')
    await postingDate(dialog).fill('2026-11-25')
    const confirm = await expectConfirm(page, api, saveChanges(dialog))
    await expect(confirm.getByTestId('confirm-dialog-message')).toHaveText('The posting date of "No posting" is Nov 25th, 2026, after today.')
    await confirm.getByTestId('confirm-dialog-confirm').click()
    await expect.poll(() => api.count('PUT', `/transactions/${MISSING.id}`)).toBe(1)
    expect(api.bodies('PUT', `/transactions/${MISSING.id}`)[0]).toMatchObject({ posting_date: '2026-11-25T00:00:00.000Z', is_posted: true })
  })

  await test.step('Repeat in Add', async () => {
    const before = writesSent(api)
    const dialog = await openAdd(page)
    await fillPosted(dialog, { description: 'Monthly thing', date: TODAY, posting: '2026-11-25' })
    await openMore(dialog)
    await dialog.getByTestId('repeat-toggle').check()
    await expect.poll(() => queuedSaves(page), 'the earlier save has settled').toBe(0)
    const confirm = await expectConfirmAfter(page, api, addButton(dialog), before)
    await expect(page.locator('[data-testid="save-toast"]').filter({ hasText: 'Monthly thing' })).toHaveCount(0)
    expect(await queuedSaves(page), 'nothing queued before Save anyway').toBe(0)
    await confirm.getByTestId('confirm-dialog-confirm').click()
    await expect.poll(() => api.count('POST', '/transactions/repeating')).toBe(1)
    expect(writesSent(api), 'exactly one write').toBe(before + 1)
    expect(api.bodies('POST', '/transactions/repeating')[0]).toMatchObject({ transaction: { posting_date: '2026-11-25T00:00:00.000Z' } })
  })

  await test.step('Make this repeat in Edit', async () => {
    const before = writesSent(api)
    const dialog = await openEdit(page, 'Stored posting')
    await postingDate(dialog).fill('2026-11-25')
    await openMore(dialog)
    await dialog.getByTestId('repeat-toggle').check()
    await expect.poll(() => queuedSaves(page), 'the earlier save has settled').toBe(0)
    const confirm = await expectConfirmAfter(page, api, saveChanges(dialog), before)
    expect(await queuedSaves(page), 'nothing queued before Save anyway').toBe(0)
    await confirm.getByTestId('confirm-dialog-confirm').click()
    await expect.poll(() => api.count('POST', `/transactions/${STORED.id}/repeat`)).toBe(1)
    expect(writesSent(api), 'exactly one write').toBe(before + 1)
    expect(api.count('PUT', `/transactions/${STORED.id}`)).toBe(0)
    expect(api.bodies('POST', `/transactions/${STORED.id}/repeat`)[0]).toMatchObject({ transaction: { posting_date: '2026-11-25T00:00:00.000Z' } })
  })
})

test('a late description autofill leaves the confirmed form alone', async ({ page }) => {
  const api = await openApp(page)
  // Every suggestion answer is held until released: an exact match for the typed description, with a category the
  // user never picked. Registered after the catch-all, so it answers first.
  let held = 0
  let release: () => void = () => undefined
  let gate: Promise<void> = Promise.resolve()
  const hold = (): void => {
    gate = new Promise<void>((resolve) => {
      release = resolve
    })
  }
  const SUGGESTIONS = '/api/v1/transactions/description-suggestions'
  await page.route(
    (url) => url.pathname === SUGGESTIONS,
    async (route) => {
      held++
      await gate
      const description = new URL(route.request().url()).searchParams.get('q') ?? ''
      const suggestion: DescriptionSuggestion = {
        description,
        transaction_type: 'debit',
        account_id: CHECKING_ID,
        category_id: category.id,
        tag_ids: [],
        transfer_from_account_id: null,
        transfer_to_account_id: null,
      }
      await route.fulfill({ json: { items: [suggestion] } })
    },
  )
  const categoryShown = (dialog: Locator): Locator => dialog.locator('[data-field="category_id"] [data-picker-value]')

  /** Fills a future posted entry while its suggestion answer is held, submits, and releases the answer while the confirmation is open. */
  const submitWithLateAnswer = async (dialog: Locator, description: string): Promise<Locator> => {
    hold()
    const asked = held
    await fillPosted(dialog, { description, date: '2026-11-25' })
    await expect(categoryShown(dialog)).toContainText('Uncategorized')
    await expect.poll(() => held, 'the suggestion request is held').toBeGreaterThan(asked)
    const confirm = await expectConfirm(page, api, addButton(dialog))
    const answered = page.waitForResponse((r) => new URL(r.url()).pathname === SUGGESTIONS)
    release()
    await answered
    // The answer's autofill would land within a render; give it time to (wrongly) do so.
    await page.waitForTimeout(300)
    await expect(confirm).toBeVisible()
    await expect(categoryShown(dialog), 'the form behind the confirmation is unchanged').toContainText('Uncategorized')
    return confirm
  }

  await test.step('Fix the date', async () => {
    const dialog = await openAdd(page)
    const confirm = await submitWithLateAnswer(dialog, 'Weekly groceries')
    await confirm.getByTestId('confirm-dialog-cancel').click()
    await expect(confirm).toBeHidden()
    await expect(txDate(dialog)).toBeFocused()
    await expect(descriptionOf(dialog)).toHaveValue('Weekly groceries')
    await expect(accountTrigger(dialog, 'account_id').locator('[data-account-option-name]')).toHaveText('Everyday Checking')
    await expect(categoryShown(dialog)).toContainText('Uncategorized')
    await expect(txDate(dialog)).toHaveValue('2026-11-25')
    await expect(postingDate(dialog)).toHaveValue('2026-11-25')
    await expect(postedBox(dialog)).toBeChecked()
    await expect(amountOf(dialog)).toHaveValue('180')
    expect(writesSent(api)).toBe(0)
    await dialog.getByRole('button', { name: 'Close', exact: true }).click()
    await discard(page)
    await expect(dialog).toBeHidden()
  })

  await test.step('Save anyway', async () => {
    const dialog = await openAdd(page)
    const confirm = await submitWithLateAnswer(dialog, 'Market run')
    await confirm.getByTestId('confirm-dialog-confirm').click()
    await expect.poll(() => api.bodies('POST', '/transactions/').length).toBe(1)
    const body = api.bodies('POST', '/transactions/')[0] as Record<string, unknown>
    expect(body).toMatchObject({
      description: 'Market run',
      account_id: CHECKING_ID,
      is_posted: true,
      transaction_date: '2026-11-25T00:00:00.000Z',
      posting_date: '2026-11-25T00:00:00.000Z',
    })
    expect(body.category_id ?? null, 'the payload has the category the form showed').toBeNull()
  })
})

test('planned and past entries save without asking', async ({ page }) => {
  const api = await openApp(page)

  await test.step('a planned future entry', async () => {
    const dialog = await openAdd(page)
    await descriptionOf(dialog).fill('Planned')
    await pickAccount(dialog, 'Everyday Checking')
    await txDate(dialog).fill('2026-11-25')
    await expect(postedBox(dialog)).not.toBeChecked()
    await dialog.locator('[data-field="projected_amount"]').fill('90')
    await addButton(dialog).click()
    await expect.poll(() => api.bodies('POST', '/transactions/').length).toBe(1)
    expect(api.bodies('POST', '/transactions/')[0]).toMatchObject({ is_posted: false, transaction_date: '2026-11-25T00:00:00.000Z' })
  })

  await test.step('a posted backdated entry', async () => {
    const dialog = await openAdd(page)
    await fillPosted(dialog, { description: 'Past', date: '2026-11-10' })
    await addButton(dialog).click()
    await expect.poll(() => api.bodies('POST', '/transactions/').length).toBe(2)
  })

  await test.step('a posted entry dated today', async () => {
    const dialog = await openAdd(page)
    await fillPosted(dialog, { description: 'Today', date: TODAY })
    await addButton(dialog).click()
    await expect.poll(() => api.bodies('POST', '/transactions/').length).toBe(3)
    expect(api.bodies('POST', '/transactions/')[2]).toMatchObject({ is_posted: true, posting_date: `${TODAY}T00:00:00.000Z` })
  })

  await expect(confirmOf(page)).toHaveCount(0)
})

test('save and add another confirms before resetting', async ({ page }) => {
  const api = await openApp(page)
  const dialog = await openAdd(page)
  // A manual posting date, the later of the two, so it is the one shown.
  await fillPosted(dialog, { description: 'First', date: '2026-11-25', posting: '2026-11-27' })
  const another = dialog.getByTestId('save-and-add-another')

  // Fix the date: the current entry stays as it was.
  let confirm = await expectConfirm(page, api, another)
  await expect(confirm.getByTestId('confirm-dialog-message')).toHaveText('The posting date of "First" is Nov 27th, 2026, after today.')
  await confirm.getByTestId('confirm-dialog-cancel').click()
  await expect(confirm).toBeHidden()
  await expect(descriptionOf(dialog)).toHaveValue('First')
  await expect(amountOf(dialog)).toHaveValue('180')
  await expect(postingDate(dialog)).toHaveValue('2026-11-27')
  expect(writesSent(api)).toBe(0)

  // Save anyway: one save is queued and the next entry starts.
  confirm = await expectConfirm(page, api, another)
  await confirm.getByTestId('confirm-dialog-confirm').click()
  await expect(dialog.getByTestId('transaction-saved-notice')).toBeVisible()
  await expect.poll(() => api.count('POST', '/transactions/')).toBe(1)
  expect(api.bodies('POST', '/transactions/')[0]).toMatchObject({ description: 'First', posting_date: '2026-11-27T00:00:00.000Z' })
  await expect(descriptionOf(dialog)).toHaveValue('')
  await expect(txDate(dialog)).toHaveValue('2026-11-25')
  await expect(postedBox(dialog)).toBeChecked()
  // The manual posting date is gone: the next one is the kept transaction date, and follows it.
  await expect(postingDate(dialog)).toHaveValue('2026-11-25')
  await txDate(dialog).fill('2026-11-10')
  await expect(postedBox(dialog)).toBeChecked()
  await expect(postingDate(dialog)).toHaveValue('2026-11-10')
  expect(api.count('POST', '/transactions/')).toBe(1)
})

test('validation runs before future-date confirmation', async ({ page }) => {
  const api = await openApp(page)
  const dialog = await openAdd(page)
  // A posted entry with a valid future date and no account, which the submit handler checks.
  await descriptionOf(dialog).fill('No account')
  await txDate(dialog).fill('2026-11-25')
  await postedBox(dialog).check()
  await amountOf(dialog).fill('60')
  await addButton(dialog).click()
  await expect(dialog.getByTestId('field-error-account_id')).toHaveText('Please select an account for this transaction.')
  await expect(confirmOf(page)).toHaveCount(0)
  expect(writesSent(api)).toBe(0)
  await expect(toasts(page)).toHaveCount(0)
})

test('a confirmed save failure preserves the draft', async ({ page }) => {
  await openApp(page, { refuseCreate: true })
  await slowReplies(page)
  const creates: string[] = []
  page.on('request', (request) => {
    if (request.method() === 'POST' && new URL(request.url()).pathname === '/api/v1/transactions/') creates.push(request.url())
  })
  const cases = [
    { name: 'following', description: 'Refused follows', posting: undefined, after: '2026-11-15', want: '2026-11-15' },
    { name: 'edited by hand', description: 'Refused edited', posting: '2026-11-30', after: '2026-11-15', want: '2026-11-30' },
  ]
  for (const c of cases) {
    await test.step(c.name, async () => {
      const dialog = await openAdd(page)
      await fillPosted(dialog, { description: c.description, date: '2026-11-25', ...(c.posting ? { posting: c.posting } : {}) })
      const shownPosting = c.posting ?? '2026-11-25'
      await addButton(dialog).click()
      const confirm = confirmOf(page)
      await expect(confirm).toBeVisible()
      await confirm.getByTestId('confirm-dialog-confirm').click()
      await expect(dialog).toBeHidden()
      const toast = page.locator('[data-testid="save-toast"]').filter({ hasText: c.description })
      await expect(toast).toHaveAttribute('data-state', 'failed')
      await toast.getByTestId('save-toast-edit').click()
      const reopened = dialogNamed(page, 'Add entry')
      await expect(reopened).toBeVisible()
      await expect(descriptionOf(reopened)).toHaveValue(c.description)
      await expect(txDate(reopened)).toHaveValue('2026-11-25')
      await expect(postingDate(reopened)).toHaveValue(shownPosting)
      await expect(postedBox(reopened)).toBeChecked()
      // The draft keeps whether its posting date followed the transaction date.
      await txDate(reopened).fill(c.after)
      await expect(postedBox(reopened)).toBeChecked()
      await expect(postingDate(reopened)).toHaveValue(c.want)
      await reopened.getByRole('button', { name: 'Close', exact: true }).click()
      await discard(page)
      await expect(reopened).toBeHidden()
    })
  }
  expect(creates, 'one refused create per confirmed save').toHaveLength(2)
})
