// STU-843: Mark paid's "Pay from" records one occurrence of an open-ended expense on another account, optionally making
// that account the entry's own. The API is faked in the browser with the shared household fixture plus a few made-up
// accounts and entries, and every request body Mark paid sends is captured, so each test asserts what was sent. The
// database effects (the balances, the entry's account) are proven by the API's own tests, not here. Dialogs are opened
// from Allocations > Recurring (a direct save) or, for the refused-draft tests, from the due list in Plans,
// whose Mark paid saves in the background and reopens a refused save on Edit.
import { expect, test } from '@playwright/test'
import type { Locator, Page, Route } from '@playwright/test'
import type {
  Account,
  BudgetEntry,
  EntryOccurrence,
  EntryOccurrences,
  FullBudgetEntry,
  PaginatedResponse,
  SharedFullBudgetEntry,
  Transaction,
  UpcomingOccurrence,
} from '@tally-trace/shared'
import { accountTrigger, chooseAccount, openAccountList, optionName } from './support/accountSelect'
import {
  acct,
  budgetEntriesFor,
  dueRowRoutes,
  household,
  householdDialogRoutes,
  householdSaveRoutes,
  householdViewRoutes,
  householdWishlistRoutes,
  housingLoan,
  mockHousehold,
  ownerPerms,
  savedTransaction,
  withNothingDue,
} from './support/fixtures/household'
import type { HouseholdData } from './support/fixtures/household'
import { addRoutes, apiRoute, errorRoute, queryRoute } from './support/mockApi'
import { shot } from './support/shot'
import type { ApiMock, ApiRoute } from './support/mockApi'
import { endDoublePress } from './support/press'
import { chooseIn, expectRows, expectValue } from './support/select'
import { expandDue, filterDue, gotoDue, pressRowAction, entryRow, openDetails } from './support/transactions'
import { discard } from './support/unsaved'

test.use({ locale: 'en-US' })

const TODAY = '2026-03-12'
const FIELD = 'mark-paid-pay-from'

// The household's accounts used here: BPI Payroll (a checking account), HSBC Red Mastercard (a card, the entries' own
// account) and the joint account Jun shares as an editor. The rest are made up for this spec.
const PAYROLL = 11
const CARD_A = 15
const JOINT = 16
const CARD_B = 21
const USD_BANK = 22
const USD_CARD = 23
const CLOSED = 24
const READ_ONLY = 25

const CARD_A_NAME = 'HSBC Red Mastercard'
const CARD_B_NAME = 'Metrobank World Mastercard'

const cardB = acct({
  id: CARD_B,
  name: CARD_B_NAME,
  account_type: 'credit',
  balance: -5200,
  credit_limit: 150000,
  billing_cycle_start: 5,
  days_until_due_date: 21,
  payment_account_id: PAYROLL,
})
const usdBank = acct({ id: USD_BANK, name: 'Wise USD', account_type: 'checking', balance: 900, currency: 'USD' })
const usdCard = acct({ id: USD_CARD, name: 'Chase USD Visa', account_type: 'credit', balance: -120, currency: 'USD', credit_limit: 5000 })
const closedAccount = acct({ id: CLOSED, name: 'Old BPI Savings', account_type: 'savings', balance: 0, is_active: false })
const readOnlyAccount = acct({
  id: READ_ONLY,
  name: 'Family trust fund',
  account_type: 'savings',
  balance: 5000,
  my_role: 'viewer',
  permissions: { ...ownerPerms, can_edit_settings: false, can_manage_shares: false, can_add_transactions: false, can_delete: false },
})

const ACCOUNTS: Account[] = [...household.accounts, housingLoan, cardB, usdBank, usdCard, closedAccount, readOnlyAccount]

/** The accounts Pay from offers, and the ones it leaves out. */
const OFFERED = ['BPI Payroll', 'Metrobank Savings', 'GCash', 'Cash on hand', CARD_A_NAME, 'BDO Joint household', CARD_B_NAME, 'Wise USD', 'Chase USD Visa']
const NOT_OFFERED = ['Old BPI Savings', 'Family trust fund', housingLoan.name]

const PERMS = { can_edit: true, can_delete: true, can_post: true, can_revert: true, can_tag: true }

let nextId = 9000
function entry(name: string, over: Partial<FullBudgetEntry> = {}): FullBudgetEntry {
  return {
    view: 'full',
    id: ++nextId,
    entry_type: 'expense',
    name,
    amount: 1299,
    currency: 'PHP',
    cadence: 'monthly',
    next_occurrence: '2026-03-18T00:00:00',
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

const bill = (name: string, over: Partial<FullBudgetEntry> = {}): FullBudgetEntry => entry(name, { account_id: CARD_A, kind: 'bill', ...over })

const GLOBE = bill('Globe at Home')
const WATER = entry('Water refill', { amount: 300 })
const TRUST = entry('Trust levy', { amount: 800, account_id: READ_ONLY })
const GYM = entry('Gym locker', { amount: 150, end_mode: 'on_date', end_date: '2026-12-31T00:00:00' })
const CLOUD = entry('Cloud storage', { amount: 129, account_id: CARD_A, kind: 'subscription' })
const INCOME = entry('Side gig', { entry_type: 'income', amount: 5000, kind: undefined })
const TRANSFER = entry('Move to savings', { amount: 2000, transfer_to_account_id: 12, kind: undefined })
const PHONE = entry('Phone plan', { amount: 3200, account_id: CARD_A, kind: 'installment', end_mode: 'after_occurrences', max_occurrences: 4, occurrences_paid: 1 })
const CAPPED_BILL = bill('Capped bill', { end_mode: 'after_occurrences', max_occurrences: 3 })
const CAPPED_CASH = entry('Capped cash expense', { amount: 250, end_mode: 'after_occurrences', max_occurrences: 3 })
const LINKED_PENDING = bill('Linked pending bill')
const LINKED_POSTED = bill('Linked posted bill')
const AMBIGUOUS = bill('Ambiguous bill')
const SHARED: SharedFullBudgetEntry = {
  view: 'shared_full',
  id: ++nextId,
  entry_type: 'expense',
  name: 'Condo association dues',
  amount: 2200,
  currency: 'PHP',
  cadence: 'monthly',
  next_occurrence: '2026-03-18T00:00:00',
  lead_time_days: 0,
  end_mode: 'indefinite',
  account_id: JOINT,
  is_active: true,
  kind: 'cash',
  settlement: 'manual',
  tags: [],
  created_at: '2025-06-01T00:00:00',
  permissions: PERMS,
  created_by: 'Jun R.',
  category_name: null,
}

const ENTRIES: BudgetEntry[] = [GLOBE, WATER, TRUST, GYM, CLOUD, INCOME, TRANSFER, PHONE, CAPPED_BILL, CAPPED_CASH, LINKED_PENDING, LINKED_POSTED, AMBIGUOUS, SHARED]

interface Listed {
  day: string
  linked?: EntryOccurrence['linked']
  due?: boolean
}

/** What `GET /budget-entries/{id}/occurrences` answers for `e`. */
function listing(e: BudgetEntry, listed: readonly Listed[], extra: Partial<EntryOccurrences> = {}): EntryOccurrences {
  if (e.view === 'limited') throw new Error('a limited entry has no occurrences')
  return {
    entry_id: e.id,
    today: TODAY,
    capped: false,
    kind: e.kind ?? null,
    due_unposted: 0,
    oldest_due: null,
    latest_due: null,
    oldest_unrecorded: listed[0]?.day ?? null,
    omitted: 0,
    occurrences: listed.map((o) => ({
      occurrence_date: o.day,
      effective_date: o.day,
      due: o.due ?? false,
      linked: o.linked ?? null,
      skipped_before: 0,
      omitted_before: 0,
    })),
    ...extra,
  }
}

const OPEN_DAYS: Listed[] = [{ day: '2026-03-18' }, { day: '2026-04-18' }]

/** Each entry's occurrences: two open months unless the entry says otherwise. */
const OCCURRENCES: Record<number, EntryOccurrences> = Object.fromEntries(
  ENTRIES.map((e): [number, EntryOccurrences] => {
    const capped = e.view !== 'limited' && e.end_mode === 'after_occurrences'
    if (e.id === LINKED_PENDING.id) return [e.id, listing(e, [{ day: '2026-03-18', linked: 'pending' }])]
    if (e.id === LINKED_POSTED.id) return [e.id, listing(e, [{ day: '2026-03-18', linked: 'posted' }])]
    if (e.id === AMBIGUOUS.id) return [e.id, listing(e, [{ day: '2026-03-18', linked: 'ambiguous' }])]
    if (capped) return [e.id, listing(e, [{ day: '2026-03-18' }], { capped: true })]
    if (e.id === GLOBE.id) return [e.id, listing(e, [{ day: '2026-03-18' }, { day: '2026-04-18', linked: 'pending' }])]
    return [e.id, listing(e, OPEN_DAYS)]
  }),
)

const page_ = <T>(items: T[]): PaginatedResponse<T> => ({ items, total: items.length, has_more: false })

const materializePath = (e: { id: number }): string => `/budget-entries/${e.id}/materialize`

/** The saved transaction a Mark paid answers with (201), on `accountId`. */
const saved = (data: HouseholdData, e: BudgetEntry, accountId: number, amount = 1299): ApiRoute =>
  apiRoute<Transaction>('POST', materializePath(e), savedTransaction(data, 9500 + e.id, e.view === 'limited' ? '' : e.name, amount, accountId), 201)

/** Opens Allocations > Recurring with the made-up entries, answering each entry's occurrences and Mark paid. */
async function openAllocations(page: Page, extra: (data: HouseholdData) => ApiRoute[] = () => []): Promise<{ api: ApiMock; data: HouseholdData }> {
  const data: HouseholdData = { ...household, accounts: ACCOUNTS, entries: ENTRIES }
  const api = await mockHousehold(page, data)
  await addRoutes(page, [
    ...householdViewRoutes(household),
    ...householdWishlistRoutes(),
    ...ENTRIES.flatMap((e) => (e.view === 'limited' ? [] : [apiRoute<EntryOccurrences>('GET', `/budget-entries/${e.id}/occurrences`, OCCURRENCES[e.id])])),
    ...ENTRIES.map((e) => saved(data, e, e.view === 'limited' ? PAYROLL : (e.account_id ?? PAYROLL))),
    ...extra(data),
  ])
  await page.goto('/allocations?tab=recurring')
  await expect(page.getByRole('heading', { level: 1, name: 'Plans' })).toBeVisible({ timeout: 15_000 })
  await expect(page.locator('[data-testid^="kind-section-"]').first()).toBeVisible()
  return { api, data }
}

const rowOf = entryRow
const dialogOf = (page: Page): Locator => page.getByTestId('mark-paid-dialog')

/** Presses the action, on the row or in its details, and waits for the dialog to finish loading. */
async function openMarkPaid(page: Page, name: string, button: string): Promise<Locator> {
  await pressRowAction(rowOf(page, name), button)
  const dialog = dialogOf(page)
  await expect(dialog.getByTestId('mark-paid-date')).toBeVisible()
  return dialog
}

/** The account the entry is on, as its details say once the list is read again. */
async function paidFrom(page: Page, name: string, account: string): Promise<void> {
  await expect(async () => {
    const details = await openDetails(rowOf(page, name))
    const said = await details.locator('[data-fact="Account"] dd').innerText()
    await details.getByRole('button', { name: 'Close', exact: true }).click()
    expect(said.trim()).toBe(account)
  }).toPass()
}

const payFrom = (dialog: Locator): Locator => accountTrigger(dialog, FIELD)
const note = (dialog: Locator): Locator => dialog.getByTestId('mark-paid-pay-from-note')
const tick = (dialog: Locator): Locator => dialog.getByTestId('mark-paid-make-entry-account')
const amountField = (dialog: Locator): Locator => dialog.getByTestId('mark-paid-amount')
const pickAccount = (dialog: Locator, name: string): Promise<void> => chooseAccount(dialog, FIELD, name)

const ENTRY_NOTE = "The entry's account. Pick another for this payment only."

type Body = Record<string, unknown>
const sent = (api: ApiMock, e: { id: number }): Body[] => api.bodies('POST', materializePath(e)) as Body[]

async function closeDialog(dialog: Locator): Promise<void> {
  await dialog.getByRole('button', { name: 'Cancel', exact: true }).click()
  await expect(dialog).toHaveCount(0)
}
/** Closes one that a refused payment was opened in again, which asks first (STU-998). */
async function dropDialog(dialog: Locator): Promise<void> {
  await dialog.getByRole('button', { name: 'Cancel', exact: true }).click()
  await discard(dialog.page())
  await expect(dialog).toHaveCount(0)
}

test.describe('Mark paid: Pay from', () => {
  test("shows Pay from on a bill's Mark paid, set to the entry's account", async ({ page }) => {
    await openAllocations(page)
    const dialog = await openMarkPaid(page, GLOBE.name, 'entry-posted-button')

    // Between Occurrence and the date, on the entry's account, with the note and no checkbox.
    await expect(payFrom(dialog)).toBeVisible()
    await expect(payFrom(dialog)).toContainText(CARD_A_NAME)
    await expect(note(dialog)).toHaveText(ENTRY_NOTE)
    await expect(tick(dialog)).toHaveCount(0)
    const [occurrence, from, date] = await Promise.all([
      dialog.getByTestId('mark-paid-occurrence').boundingBox(),
      payFrom(dialog).boundingBox(),
      dialog.getByTestId('mark-paid-date').boundingBox(),
    ])
    expect(occurrence && from && date, 'the three fields are laid out').toBeTruthy()
    expect(from!.y, 'Pay from is below Occurrence').toBeGreaterThan(occurrence!.y)
    expect(from!.y, 'Pay from is above the date').toBeLessThan(date!.y)

    // The options: active, non-loan accounts the caller can add transactions to, grouped.
    const list = await openAccountList(dialog, FIELD)
    for (const name of OFFERED) await expect(list.getByRole('option', { name: optionName(name) }).first(), name).toBeVisible()
    for (const name of NOT_OFFERED) await expect(list.getByRole('option', { name: optionName(name) }), name).toHaveCount(0)
    expect(await list.locator('[data-account-group], [role="group"]').count(), 'the list is grouped').toBeGreaterThan(1)
    await page.keyboard.press('Escape')
    await expect(payFrom(dialog)).toHaveAttribute('aria-expanded', 'false')
    await closeDialog(dialog)

    // A cash expense, a subscription and an expense that ends on a date offer it too.
    for (const [name, button] of [
      [WATER.name, 'entry-mark-paid-button'],
      [CLOUD.name, 'entry-posted-button'],
      [GYM.name, 'entry-mark-paid-button'],
    ] as const) {
      const other = await openMarkPaid(page, name, button)
      await expect(payFrom(other), name).toBeVisible()
      await expect(note(other), name).toHaveText(ENTRY_NOTE)
      await closeDialog(other)
    }

    // The entry's own account is always listed, though the caller cannot add transactions to it.
    const trust = await openMarkPaid(page, TRUST.name, 'entry-mark-paid-button')
    await expect(payFrom(trust)).toContainText('Family trust fund')
    await closeDialog(trust)
  })

  test('hides Pay from on income, transfers, capped entries and linked occurrences', async ({ page }) => {
    await openAllocations(page)
    const cases: readonly (readonly [string, string])[] = [
      [INCOME.name, 'entry-mark-received-button'],
      [TRANSFER.name, 'entry-mark-paid-button'],
      [PHONE.name, 'entry-posted-button'],
      [CAPPED_BILL.name, 'entry-posted-button'],
      [CAPPED_CASH.name, 'entry-mark-paid-button'],
      [LINKED_PENDING.name, 'entry-posted-button'],
      [LINKED_POSTED.name, 'entry-posted-button'],
    ]
    for (const [name, button] of cases) {
      const dialog = await openMarkPaid(page, name, button)
      await expect(dialog.getByTestId('mark-paid-date'), name).toBeVisible()
      await expect(payFrom(dialog), name).toHaveCount(0)
      await expect(note(dialog), name).toHaveCount(0)
      await closeDialog(dialog)
    }
    // More than one linked transaction blocks the occurrence: no Pay from either.
    await pressRowAction(rowOf(page, AMBIGUOUS.name), 'entry-posted-button')
    await expect(dialogOf(page).getByTestId('mark-paid-linked')).toHaveText(
      'More than one transaction is linked to this occurrence. Resolve them on the Activity page.',
    )
    await expect(payFrom(dialogOf(page))).toHaveCount(0)
  })

  test('switching to a linked occurrence drops the Pay from pick', async ({ page }) => {
    const { api } = await openAllocations(page)
    const dialog = await openMarkPaid(page, GLOBE.name, 'entry-posted-button')
    const occurrence = dialog.getByTestId('mark-paid-occurrence')

    await pickAccount(dialog, CARD_B_NAME)
    await tick(dialog).check()
    await expect(note(dialog)).toHaveText(`${GLOBE.name} pays from ${CARD_B_NAME} from now on.`)

    // The second month has a pending row linked to it: Pay from goes, pick and checkbox with it.
    await chooseIn(occurrence, '2026-04-18')
    await expect(payFrom(dialog)).toHaveCount(0)
    await expect(tick(dialog)).toHaveCount(0)

    // Back on the first month Pay from starts again on the entry's account, unticked.
    await chooseIn(occurrence, '2026-03-18')
    await expect(payFrom(dialog)).toContainText(CARD_A_NAME)
    await expect(note(dialog)).toHaveText(ENTRY_NOTE)
    await expect(tick(dialog)).toHaveCount(0)
    await pickAccount(dialog, CARD_B_NAME)
    await expect(tick(dialog)).not.toBeChecked()
    await tick(dialog).check()

    // Saving from the linked month, after picking and ticking again, sends neither field.
    await chooseIn(occurrence, '2026-04-18')
    await dialog.getByTestId('mark-paid-submit').click()
    await expect(dialog).toHaveCount(0)
    const bodies = sent(api, GLOBE)
    expect(bodies).toHaveLength(1)
    expect(bodies[0]).toMatchObject({ occurrence_date: expect.stringContaining('2026-04-18') as unknown })
    expect(bodies[0]).not.toHaveProperty('account_id')
    expect(bodies[0]).not.toHaveProperty('make_entry_account')
  })

  test("pays one occurrence from another card and leaves the entry's account", async ({ page }) => {
    const { api } = await openAllocations(page, (d) => [saved(d, GLOBE, CARD_B, 1450)])
    const dialog = await openMarkPaid(page, GLOBE.name, 'entry-posted-button')

    await pickAccount(dialog, CARD_B_NAME)
    await expect(payFrom(dialog)).toContainText(CARD_B_NAME)
    await expect(note(dialog)).toHaveText(`This payment only: ${GLOBE.name} stays on ${CARD_A_NAME}.`)
    await expect(tick(dialog)).toBeVisible()
    await expect(tick(dialog)).not.toBeChecked()
    await expect(dialog.getByText('Also pay future occurrences from this account')).toBeVisible()
    await amountField(dialog).fill('1450')

    const accountsBefore = api.count('GET', '/accounts/')
    const entriesBefore = api.count('GET', '/budget-entries/')
    await dialog.getByTestId('mark-paid-submit').click()
    await expect(dialog).toHaveCount(0)

    const bodies = sent(api, GLOBE)
    expect(bodies).toHaveLength(1)
    expect(bodies[0]).toMatchObject({ account_id: CARD_B, amount: 1450 })
    expect(String(bodies[0]?.occurrence_date)).toContain('2026-03-18')
    expect(bodies[0]).not.toHaveProperty('make_entry_account')
    expect(bodies[0]).not.toHaveProperty('is_posted')

    // The save refreshes the entries and the balances (accounts A and B), and the entry is still on card A.
    await expect.poll(() => api.count('GET', '/budget-entries/')).toBeGreaterThan(entriesBefore)
    await expect.poll(() => api.count('GET', '/accounts/')).toBeGreaterThan(accountsBefore)
    await paidFrom(page, GLOBE.name, CARD_A_NAME)
  })

  test('Pay from in another currency asks for the amount charged, and Charged needs a card', async ({ page }) => {
    const { api } = await openAllocations(page, (d) => [saved(d, GLOBE, USD_BANK, 25)])

    // A dollar bank account: the amount charged in dollars, and Posted only.
    const bank = await openMarkPaid(page, GLOBE.name, 'entry-posted-button')
    await expect(bank.getByText('Amount (PHP)')).toBeVisible()
    await pickAccount(bank, 'Wise USD')
    await expect(bank.getByText('Amount charged (USD)')).toBeVisible()
    await expect(amountField(bank)).toHaveValue('')
    await expect(bank.getByTestId('mark-paid-charged')).toHaveCount(0)
    await expect(bank.getByTestId('mark-paid-submit')).toHaveText('Posted')
    // Nothing is sent without the figure.
    await bank.getByTestId('mark-paid-submit').click()
    await expect(bank.getByTestId('mark-paid-error')).toHaveText('Enter the amount charged in USD')
    expect(sent(api, GLOBE)).toHaveLength(0)
    await amountField(bank).fill('25')
    await bank.getByTestId('mark-paid-submit').click()
    await expect(bank).toHaveCount(0)
    expect(sent(api, GLOBE)).toHaveLength(1)
    expect(sent(api, GLOBE)[0]).toMatchObject({ account_id: USD_BANK, amount: 25 })
    expect(sent(api, GLOBE)[0]).not.toHaveProperty('is_posted')

    // A dollar card offers Charged next to Posted, and Charged sends is_posted false.
    const card = await openMarkPaid(page, GLOBE.name, 'entry-posted-button')
    await pickAccount(card, 'Chase USD Visa')
    await expect(card.getByText('Amount charged (USD)')).toBeVisible()
    await expect(card.getByTestId('mark-paid-charged')).toHaveText('Charged')
    await expect(card.getByTestId('mark-paid-submit')).toHaveText('Posted')
    await amountField(card).fill('30')
    await card.getByTestId('mark-paid-charged').click()
    await expect(card).toHaveCount(0)
    expect(sent(api, GLOBE)).toHaveLength(2)
    expect(sent(api, GLOBE)[1]).toMatchObject({ account_id: USD_CARD, amount: 30, is_posted: false })
  })

  test('a card bill paid from a bank keeps its editable amount and offers Posted only', async ({ page }) => {
    const { api } = await openAllocations(page, (d) => [saved(d, GLOBE, PAYROLL, 1350)])
    const dialog = await openMarkPaid(page, GLOBE.name, 'entry-posted-button')
    const title = await dialog.getByRole('heading', { level: 2 }).textContent()
    const day = await dialog.getByTestId('mark-paid-date').inputValue()
    // The entry's own account is a card: Charged and Posted.
    await expect(dialog.getByTestId('mark-paid-charged')).toBeVisible()

    await pickAccount(dialog, 'BPI Payroll')
    await expect(dialog.getByText('Amount (PHP)')).toBeVisible()
    await expect(dialog.getByText('Amount charged', { exact: false })).toHaveCount(0)
    await expect(amountField(dialog)).toHaveValue('1299')
    await expect(dialog.getByText("Bills vary: enter this month's amount.")).toBeVisible()
    await expect(dialog.getByTestId('mark-paid-charged')).toHaveCount(0)
    await expect(dialog.getByTestId('mark-paid-submit')).toHaveText('Posted')
    // The title and the default date still read the entry.
    await expect(dialog.getByRole('heading', { level: 2 })).toHaveText(title ?? '')
    await expect(dialog.getByTestId('mark-paid-date')).toHaveValue(day)

    await amountField(dialog).fill('1350')
    await dialog.getByTestId('mark-paid-submit').click()
    await expect(dialog).toHaveCount(0)
    expect(sent(api, GLOBE)[0]).toMatchObject({ account_id: PAYROLL, amount: 1350 })
  })

  test('a cash expense paid from a card offers Charged', async ({ page }) => {
    const { api } = await openAllocations(page, (d) => [saved(d, WATER, CARD_A, 300)])
    const dialog = await openMarkPaid(page, WATER.name, 'entry-mark-paid-button')
    await expect(dialog.getByTestId('mark-paid-submit')).toHaveText('Mark paid')
    await expect(dialog.getByTestId('mark-paid-charged')).toHaveCount(0)

    await pickAccount(dialog, CARD_A_NAME)
    await expect(dialog.getByTestId('mark-paid-submit')).toHaveText('Mark paid')
    await expect(dialog.getByTestId('mark-paid-charged')).toHaveText('Charged')
    // The entry's own rules still apply: a fixed amount is filled in, and sent only when another one is typed.
    await expect(amountField(dialog)).toHaveValue('300')
    await dialog.getByTestId('mark-paid-charged').click()
    await expect(dialog).toHaveCount(0)
    expect(sent(api, WATER)).toHaveLength(1)
    expect(sent(api, WATER)[0]).toMatchObject({ account_id: CARD_A, is_posted: false })
    expect(sent(api, WATER)[0]).not.toHaveProperty('amount')
  })

  test('an empty amount: Mark paid', async ({ page }) => {
    const { api } = await openAllocations(page)
    const dialog = await openMarkPaid(page, GLOBE.name, 'entry-posted-button')
    await amountField(dialog).fill('')
    await dialog.getByTestId('mark-paid-submit').click()
    await expect(dialog.getByTestId('mark-paid-error')).toHaveText('Enter an amount greater than zero.')
    await shot(page, 'empty-amount-mark-paid')
    expect(sent(api, GLOBE)).toHaveLength(0)
  })

  test('a waiting payment keeps its recorded amount', async ({ page }) => {
    const { api } = await openAllocations(page)
    const dialog = await openMarkPaid(page, LINKED_PENDING.name, 'entry-posted-button')
    await expect(amountField(dialog)).toHaveValue('')
    await dialog.getByTestId('mark-paid-submit').click()
    await expect(dialog).toHaveCount(0)
    expect(sent(api, LINKED_PENDING)).toHaveLength(1)
    expect(sent(api, LINKED_PENDING)[0]).not.toHaveProperty('amount')
  })

  test('switching Pay from to another currency clears the typed amount', async ({ page }) => {
    await openAllocations(page)
    const dialog = await openMarkPaid(page, GLOBE.name, 'entry-posted-button')
    const amount = amountField(dialog)
    await expect(amount).toHaveValue('1299')

    // Another peso account keeps what was typed.
    await amount.fill('777')
    await pickAccount(dialog, 'BPI Payroll')
    await expect(amount).toHaveValue('777')

    // Dollars clear it, and a figure typed in dollars does not come back as pesos.
    await pickAccount(dialog, 'Wise USD')
    await expect(dialog.getByText('Amount charged (USD)')).toBeVisible()
    await expect(amount).toHaveValue('')
    await amount.fill('30')
    await pickAccount(dialog, CARD_A_NAME)
    await expect(dialog.getByText('Amount (PHP)')).toBeVisible()
    await expect(amount).toHaveValue('1299')
  })

  test('Also pay future occurrences moves the entry to the chosen account', async ({ page }) => {
    let moved = false
    const { api } = await openAllocations(page, (d) => [
      saved(d, GLOBE, CARD_B, 1450),
      queryRoute<PaginatedResponse<BudgetEntry>>('GET', '/budget-entries/', (q) =>
        budgetEntriesFor(
          { ...d, entries: ENTRIES.map((e) => (moved && e.id === GLOBE.id ? { ...GLOBE, account_id: CARD_B } : e)) },
          q,
        ),
      ),
    ])
    await paidFrom(page, GLOBE.name, CARD_A_NAME)
    const dialog = await openMarkPaid(page, GLOBE.name, 'entry-posted-button')

    // The checkbox shows only while the pick differs, starts unticked, and resets when the pick goes back.
    await expect(tick(dialog)).toHaveCount(0)
    await pickAccount(dialog, CARD_B_NAME)
    await expect(tick(dialog)).not.toBeChecked()
    await tick(dialog).check()
    await pickAccount(dialog, CARD_A_NAME)
    await expect(tick(dialog)).toHaveCount(0)
    await pickAccount(dialog, CARD_B_NAME)
    await expect(tick(dialog)).not.toBeChecked()

    await tick(dialog).check()
    await expect(note(dialog)).toHaveText(`${GLOBE.name} pays from ${CARD_B_NAME} from now on.`)
    await tick(dialog).uncheck()
    await expect(note(dialog)).toHaveText(`This payment only: ${GLOBE.name} stays on ${CARD_A_NAME}.`)
    await tick(dialog).check()
    await amountField(dialog).fill('1450')

    moved = true
    await dialog.getByTestId('mark-paid-submit').click()
    await expect(dialog).toHaveCount(0)
    expect(sent(api, GLOBE)).toHaveLength(1)
    expect(sent(api, GLOBE)[0]).toMatchObject({ account_id: CARD_B, make_entry_account: true, amount: 1450 })
    // Allocations > Recurring now shows the new account.
    await paidFrom(page, GLOBE.name, CARD_B_NAME)
  })

  test('hides Post all while Pay from is another account', async ({ page }) => {
    const twoDue = listing(CLOUD, [{ day: '2026-03-04', due: true }, { day: '2026-03-08', due: true }], {
      due_unposted: 2,
      oldest_due: '2026-03-04',
      latest_due: '2026-03-08',
    })
    await openAllocations(page, () => [apiRoute<EntryOccurrences>('GET', `/budget-entries/${CLOUD.id}/occurrences`, twoDue)])
    const dialog = await openMarkPaid(page, CLOUD.name, 'entry-posted-button')
    const postAll = dialog.getByTestId('mark-paid-post-all')
    await expect(postAll).toBeVisible()
    await expect(postAll).toContainText('Post all 2 due')

    await pickAccount(dialog, CARD_B_NAME)
    await expect(postAll).toHaveCount(0)
    await pickAccount(dialog, CARD_A_NAME)
    await expect(postAll).toBeVisible()
  })

  test('an editor who is not the creator sees plain Mark paid', async ({ page }) => {
    const { api } = await openAllocations(page, (d) => [saved(d, SHARED, JOINT, 2200)])
    // The bills are more than a page, and it is on the second.
    await page.getByTestId('recurring-search').fill(SHARED.name)
    const dialog = await openMarkPaid(page, SHARED.name, 'entry-mark-paid-button')
    await expect(dialog.getByRole('heading', { level: 2 })).toHaveText(`Mark ${SHARED.name} as paid`)
    await expect(payFrom(dialog)).toHaveCount(0)
    await expect(note(dialog)).toHaveCount(0)
    await dialog.getByTestId('mark-paid-submit').click()
    await expect(dialog).toHaveCount(0)
    expect(sent(api, SHARED)).toHaveLength(1)
    expect(sent(api, SHARED)[0]).not.toHaveProperty('account_id')
    expect(sent(api, SHARED)[0]).not.toHaveProperty('make_entry_account')
  })
})

// ─── A refused background save (the Due card) ───────────────────────────────────────────────────────────────────

/** The Due card's Upcoming tab with one open occurrence of a card-billed bill. */
const DUE_BILL = bill('Converge Fiber', { amount: 1699 })
const DUE_DAY = '2026-03-18'

const dueOccurrence: UpcomingOccurrence = {
  view: 'full',
  entry_id: DUE_BILL.id,
  name: DUE_BILL.name,
  occurrence_date: DUE_DAY,
  effective_date: DUE_DAY,
  entry_type: 'expense',
  is_transfer: false,
  kind: 'bill',
  plan_kind: null,
  amount: 1699,
  currency: 'PHP',
  account_name: CARD_A_NAME,
  transfer_to_account_name: null,
  capped: false,
  can_mark_paid: true,
  recordable: true,
  auto_post: null,
  block_reason: null,
  can_review: false,
}

/** What the server answers now: the tests change it between a refusal and Edit. */
interface Server {
  occurrences: Listed[]
  inactive: Set<number>
  /** Whether the entry is now capped by a count. */
  capped?: boolean
}

function dueData(): HouseholdData {
  const base = withNothingDue(household)
  return {
    ...base,
    accounts: ACCOUNTS,
    entries: [...base.entries, DUE_BILL],
    occurrences: [dueOccurrence],
    due: { ...base.due, upcoming_occurrences: { items: [dueOccurrence], total: 1, auto_post_scheduled: true } },
  }
}

async function openDue(page: Page, server: Server, refuse: ApiRoute): Promise<{ api: ApiMock; data: HouseholdData }> {
  const data = dueData()
  const api = await mockHousehold(page, data)
  await addRoutes(page, [
    ...householdDialogRoutes(data),
    ...householdSaveRoutes(data),
    ...dueRowRoutes(data),
    queryRoute<EntryOccurrences>('GET', `/budget-entries/${DUE_BILL.id}/occurrences`, () => listing(DUE_BILL, server.occurrences, { capped: server.capped === true })),
    queryRoute<PaginatedResponse<Account>>('GET', '/accounts/', () =>
      page_(ACCOUNTS.map((a) => (server.inactive.has(a.id) ? { ...a, is_active: false } : a))),
    ),
    refuse,
  ])
  await gotoDue(page)
  await page.waitForLoadState('networkidle')
  await expandDue(page)
  await filterDue(page, 'upcoming')
  await expect(rowNamed(page, DUE_BILL.name)).toBeVisible()
  return { api, data }
}

const rowNamed = (page: Page, name: string): Locator => page.getByTestId('due-panel-upcoming').getByTestId('due-row').filter({ hasText: name })

const refusal = (reason: string): ApiRoute => errorRoute('POST', materializePath(DUE_BILL), 400, reason)

/** Opens Mark paid on the Due card's bill, from its Posted button. */
async function openDueDialog(page: Page): Promise<Locator> {
  await pressRowAction(rowNamed(page, DUE_BILL.name), 'upcoming-posted')
  const dialog = dialogOf(page)
  await expect(dialog.getByTestId('mark-paid-date')).toBeVisible()
  return dialog
}

/** Saves in the background, waits for the refusal's toast and clicks its Edit; the dialog reopens. */
async function refuseAndEdit(page: Page, dialog: Locator, reason: string): Promise<Locator> {
  await dialog.getByTestId('mark-paid-submit').click()
  await expect(dialog).toHaveCount(0)
  const toast = page.getByTestId('save-toast').filter({ hasText: DUE_BILL.name }).filter({ hasText: reason })
  await expect(toast).toBeVisible()
  await toast.getByTestId('save-toast-edit').click()
  await endDoublePress(page)
  const reopened = dialogOf(page)
  await expect(reopened.getByTestId('mark-paid-date')).toBeVisible()
  return reopened
}

test.describe('Mark paid: a refused background save', () => {
  test('a refused background Mark paid reopens with Pay from restored', async ({ page }) => {
    const server: Server = { occurrences: [{ day: DUE_DAY }], inactive: new Set() }
    const reason = 'This account is inactive'
    const { api } = await openDue(page, server, refusal(reason))
    const dialog = await openDueDialog(page)

    await pickAccount(dialog, CARD_B_NAME)
    await tick(dialog).check()
    await amountField(dialog).fill('1750')
    const entryBefore = api.count('GET', `/budget-entries/${DUE_BILL.id}`)
    const accountsBefore = api.count('GET', '/accounts/')
    const occurrencesBefore = api.count('GET', `/budget-entries/${DUE_BILL.id}/occurrences`)

    const reopened = await refuseAndEdit(page, dialog, reason)
    // The request that was refused carried both fields.
    const bodies = sent(api, DUE_BILL)
    expect(bodies).toHaveLength(1)
    expect(bodies[0]).toMatchObject({ account_id: CARD_B, make_entry_account: true, amount: 1750 })

    // The dialog came back as it was sent, with the server's reason, after reading everything again.
    await expect(payFrom(reopened)).toContainText(CARD_B_NAME)
    await expect(tick(reopened)).toBeChecked()
    await expect(note(reopened)).toHaveText(`${DUE_BILL.name} pays from ${CARD_B_NAME} from now on.`)
    await expect(amountField(reopened)).toHaveValue('1750')
    await expect(reopened.getByTestId('mark-paid-error')).toHaveText(reason)
    expect(api.count('GET', `/budget-entries/${DUE_BILL.id}`)).toBeGreaterThan(entryBefore)
    expect(api.count('GET', '/accounts/')).toBeGreaterThan(accountsBefore)
    expect(api.count('GET', `/budget-entries/${DUE_BILL.id}/occurrences`)).toBeGreaterThan(occurrencesBefore)
  })

  /** The form asks which occurrence is being paid, and a press before that sends nothing. */
  async function expectAsked(dialog: Locator, api: ApiMock): Promise<void> {
    const before = sent(api, DUE_BILL).length
    await expectValue(dialog.getByTestId('mark-paid-occurrence'), '')
    await dialog.getByTestId('mark-paid-submit').click()
    await expect(dialog.getByTestId('mark-paid-error')).toHaveText('Choose the occurrence you are paying')
    expect(sent(api, DUE_BILL)).toHaveLength(before)
  }

  test("a stale refused draft reopens on the entry's account", async ({ page }) => {
    const server: Server = { occurrences: [{ day: DUE_DAY }], inactive: new Set() }
    const reason = 'This account is inactive'
    const { api } = await openDue(page, server, refusal(reason))

    await test.step('the occurrence is gone', async () => {
      const dialog = await openDueDialog(page)
      await pickAccount(dialog, CARD_B_NAME)
      await tick(dialog).check()
      await dialog.getByTestId('mark-paid-date').fill('2026-03-05')
      await amountField(dialog).fill('1750')
      // By the time Edit is clicked the month was recorded elsewhere and only the next one is listed.
      server.occurrences = [{ day: '2026-04-18' }]
      const reopened = await refuseAndEdit(page, dialog, reason)
      // Nothing carries to the next one by itself: what was typed stays, and nothing is sent until one is chosen.
      await expectAsked(reopened, api)
      await expect(payFrom(reopened)).toContainText(CARD_B_NAME)
      await expect(tick(reopened)).toBeChecked()
      await expect(reopened.getByTestId('mark-paid-date')).toHaveValue('2026-03-05')
      await expect(amountField(reopened)).toHaveValue('1750')
      await dropDialog(reopened)
    })

    await test.step('the occurrence is now linked', async () => {
      server.occurrences = [{ day: DUE_DAY }, { day: '2026-04-18' }]
      const dialog = await openDueDialog(page)
      await pickAccount(dialog, CARD_B_NAME)
      await tick(dialog).check()
      server.occurrences = [{ day: DUE_DAY, linked: 'pending' }, { day: '2026-04-18' }]
      const reopened = await refuseAndEdit(page, dialog, reason)
      // The linked occurrence stays selected, with no Pay from.
      await expectValue(reopened.getByTestId('mark-paid-occurrence'), DUE_DAY)
      await expect(payFrom(reopened)).toHaveCount(0)
      // On an unlinked one Pay from starts on the entry's account, unticked.
      await chooseIn(reopened.getByTestId('mark-paid-occurrence'), '2026-04-18')
      await expect(payFrom(reopened)).toContainText(CARD_A_NAME)
      await expect(tick(reopened)).toHaveCount(0)
      await expect(note(reopened)).toHaveText(ENTRY_NOTE)
      await dropDialog(reopened)
    })

    await test.step('the account is no longer offered', async () => {
      server.occurrences = [{ day: DUE_DAY }]
      const dialog = await openDueDialog(page)
      await pickAccount(dialog, CARD_B_NAME)
      await tick(dialog).check()
      await dialog.getByTestId('mark-paid-date').fill('2026-03-05')
      await amountField(dialog).fill('1750')
      server.inactive.add(CARD_B)
      const reopened = await refuseAndEdit(page, dialog, reason)
      // The occurrence, date and amount stay (the same currency); Pay from is on the entry's account.
      await expectValue(reopened.getByTestId('mark-paid-occurrence'), DUE_DAY)
      await expect(reopened.getByTestId('mark-paid-date')).toHaveValue('2026-03-05')
      await expect(amountField(reopened)).toHaveValue('1750')
      await expect(payFrom(reopened)).toContainText(CARD_A_NAME)
      await expect(tick(reopened)).toHaveCount(0)
      await dropDialog(reopened)
      server.inactive.delete(CARD_B)
    })

    await test.step('the occurrence is gone, and the asked-for month is refused for a cached plain listing', async () => {
      // The asked-for month answers 422, so the dialog reads the plain listing; it is slow, so a cached copy is seen first.
      const occurrencesPath = `/api/v1/budget-entries/${DUE_BILL.id}/occurrences`
      const isOccurrences = (url: URL): boolean => url.pathname === occurrencesPath
      const refuseInclude = async (route: Route): Promise<void> => {
        if (new URL(route.request().url()).searchParams.has('include')) {
          await route.fulfill({ status: 422, contentType: 'application/json', body: JSON.stringify({ detail: 'Not an occurrence' }) })
          return
        }
        await new Promise((resolve) => setTimeout(resolve, 600))
        await route.fallback()
      }
      await page.route(isOccurrences, refuseInclude)
      server.occurrences = [{ day: DUE_DAY }, { day: '2026-04-18' }]
      const isPlainListing = (response: { url: () => string }): boolean => {
        const url = new URL(response.url())
        return isOccurrences(url) && !url.searchParams.has('include')
      }
      const plainRead = page.waitForResponse(isPlainListing)
      const dialog = await openDueDialog(page)
      await plainRead
      await expectValue(dialog.getByTestId('mark-paid-occurrence'), DUE_DAY)
      // The draft is for April, a month the reopened dialog has not asked for yet, so that request really runs.
      await chooseIn(dialog.getByTestId('mark-paid-occurrence'), '2026-04-18')
      // The open dialog still holds the accounts list read while card B was inactive: another peso account is picked.
      await pickAccount(dialog, 'BDO Joint household')
      await tick(dialog).check()
      await amountField(dialog).fill('1750')
      // By Edit, March and April were recorded elsewhere: only May is listed, and April is refused with a 422.
      server.occurrences = [{ day: '2026-05-18' }]
      const reopened = await refuseAndEdit(page, dialog, reason)
      // The fresh plain listing decides, not the cached one, which still has April: only May can be chosen.
      await expectAsked(reopened, api)
      await expectRows(reopened.getByTestId('mark-paid-occurrence'), [/./])
      await expect(payFrom(reopened)).toContainText('BDO Joint household')
      await expect(tick(reopened)).toBeChecked()
      await expect(amountField(reopened)).toHaveValue('1750')
      await dropDialog(reopened)
      await page.unroute(isOccurrences, refuseInclude)
    })

    await test.step('a dollar draft restored onto a bill now capped sends the peso prefill', async () => {
      server.occurrences = [{ day: DUE_DAY }]
      const dialog = await openDueDialog(page)
      await pickAccount(dialog, 'Wise USD')
      await amountField(dialog).fill('30')
      // Before Edit the bill is capped by a count: Pay from is hidden and the payment falls back to the peso card.
      server.capped = true
      const reopened = await refuseAndEdit(page, dialog, reason)
      await expect(payFrom(reopened)).toHaveCount(0)
      await expect(reopened.getByText('Amount (PHP)')).toBeVisible()
      await expect(amountField(reopened)).toHaveValue('1699')
      const before = sent(api, DUE_BILL).length
      await reopened.getByTestId('mark-paid-submit').click()
      await expect(reopened).toHaveCount(0)
      await expect.poll(() => sent(api, DUE_BILL).length).toBe(before + 1)
      const last = sent(api, DUE_BILL)[before]
      expect(last).toMatchObject({ amount: 1699 })
      expect(last).not.toHaveProperty('account_id')
      expect(last).not.toHaveProperty('make_entry_account')
      // That save is refused too; its toast is discarded so the next step finds only its own.
      const toast = page.getByTestId('save-toast').filter({ hasText: DUE_BILL.name }).filter({ hasText: reason })
      await toast.getByTestId('save-toast-discard').click()
      await expect(toast).toHaveCount(0)
      server.capped = false
    })

    await test.step('a dollar draft restored onto a peso bill sends the peso prefill', async () => {
      server.occurrences = [{ day: DUE_DAY }]
      const dialog = await openDueDialog(page)
      await pickAccount(dialog, 'Wise USD')
      await amountField(dialog).fill('30')
      server.inactive.add(USD_BANK)
      const reopened = await refuseAndEdit(page, dialog, reason)
      await expect(payFrom(reopened)).toContainText(CARD_A_NAME)
      await expect(reopened.getByText('Amount (PHP)')).toBeVisible()
      await expect(amountField(reopened)).toHaveValue('1699')
      // The next save is a plain Mark paid of the usual peso amount.
      const before = sent(api, DUE_BILL).length
      await reopened.getByTestId('mark-paid-submit').click()
      await expect(reopened).toHaveCount(0)
      await expect.poll(() => sent(api, DUE_BILL).length).toBe(before + 1)
      const last = sent(api, DUE_BILL)[before]
      expect(last).toMatchObject({ amount: 1699 })
      expect(last).not.toHaveProperty('account_id')
      expect(last).not.toHaveProperty('make_entry_account')
    })
  })
})
