// STU-993: paying from Plans. The due list leads the Recurring tab; its payments say what the person was looking at, a
// refused one shows what is owed now, and Edit in its message opens the form there from any page. The server here keeps
// keys as `backend/app/core/idempotency.py` does and refuses as `backend/app/services/due_confirmation.py` does. Every
// figure is made up.
import { expect, test } from '@playwright/test'
import type { Locator, Page } from '@playwright/test'
import type { DashboardDue, PostDueInstallmentsResult } from '@tally-trace/shared'
import { dueRowRoutes, household, HOUSEHOLD_NOW, housingLoan, householdDialogRoutes, householdSaveRoutes, mockHousehold, withDueRows, withInstallmentReview, withNothingDue } from './support/fixtures/household'
import type { HouseholdData } from './support/fixtures/household'
import { chooseAccount } from './support/accountSelect'
import { endMoves } from './support/add'
import { addRoutes, apiRoute } from './support/mockApi'
import type { ApiMock } from './support/mockApi'
import { moved, recordMotion } from './support/pageRules'
import { DUE_CHANGED, entryOf, heldInto, heldOf, payServer, TODAY } from './support/payments'
import type { Debt, PayServer } from './support/payments'
import { endDoublePress } from './support/press'
import { recordWords, REFUSED, saveToast, stopClock, words } from './support/saves'
import type { Try } from './support/saves'
import { FIELD, chooseIn, expectRows, expectValue, expectWords, rowsOf } from './support/select'
import { actionInside, chooseFromRow, detailsWindow, DUE_URL, dueCount, entryRow, expandDue, filterDue, onPhone, openDetails, pressAtOnce, pressRowAction } from './support/transactions'
import { discard } from './support/unsaved'

test.use({ locale: 'en-US' })

const tabButton = (page: Page, name: string) => page.locator('main').getByRole('button', { name, exact: true })
const bar = (page: Page, name: string) => page.locator('nav').getByRole('link', { name, exact: true }).filter({ visible: true }).first()

// ─── AC2 ────────────────────────────────────────────────────────────────────────────────────────

test('due installments', async ({ page }) => {
  const POST_ON_OPEN = '/budget-entries/post-due-installments'
  const base = withInstallmentReview(withNothingDue(household))
  const postable: NonNullable<DashboardDue['installment_auto_post']>[number] = {
    entry_id: 795,
    name: 'Laptop, 12 months',
    account_name: 'HSBC Gold',
    due_count: 1,
    postable_count: 1,
    due_today_count: 0,
    oldest: '2026-03-10',
    state: 'on',
    block_reason: null,
    can_post: true,
    can_review: true,
  }
  const data: HouseholdData = { ...base, due: { ...base.due, installment_auto_post: [postable] } }
  const api: ApiMock = await mockHousehold(page, data)
  await addRoutes(page, [
    ...householdDialogRoutes(data),
    ...householdSaveRoutes(data),
    apiRoute<PostDueInstallmentsResult>('POST', POST_ON_OPEN, { trigger: 'page_open', throttled: false, posted: 1, skipped: {}, entries: [] }),
  ])
  const posts = (): number => api.count('POST', POST_ON_OPEN)
  const quiet = () => page.waitForLoadState('networkidle')

  await page.goto('/transactions')
  await expect(page.getByTestId('due-in-plans-link')).toBeVisible()
  await quiet()
  expect(posts(), 'Activity posts nothing').toBe(0)
  await page.goto('/allocations?tab=budgets')
  await expect(tabButton(page, 'Budgets')).toHaveAttribute('aria-pressed', 'true')
  await quiet()
  expect(posts(), 'nor does another tab').toBe(0)

  const entries = api.count('GET', '/budget-entries/')
  await tabButton(page, 'Recurring').click()
  await expect.poll(posts).toBe(1)
  await expandDue(page)
  await filterDue(page, 'due')
  await expect(page.getByTestId('due-page-open-result')).toBeVisible()
  await expect.poll(() => api.count('GET', '/budget-entries/'), 'the entries are read again after the posting').toBeGreaterThan(entries + 1)
  for (const name of ['upcoming', 'subscriptions', 'installments', 'not-posted', 'due'] as const) await filterDue(page, name)
  await page.getByTestId('recurring-search').fill('rent')
  await expect(page).toHaveURL(/q=rent/)
  await quiet()
  expect(posts(), 'a filter or a search is the same visit').toBe(1)

  await tabButton(page, 'Budgets').click()
  await tabButton(page, 'Recurring').click()
  await expect.poll(posts, 'coming back is another').toBe(2)
  await bar(page, 'Activity').click()
  await expect(page.getByTestId('due-in-plans-link')).toBeVisible()
  await page.goto(DUE_URL)
  await expect.poll(posts).toBe(3)
  await quiet()
  expect(posts()).toBe(3)
})

// ─── The forms ──────────────────────────────────────────────────────────────────────────────────

const CARD = 15
const CARD_NAME = 'HSBC Red Mastercard'
const LOAN = housingLoan.id
type DueTabName = 'due' | 'not-posted' | 'upcoming' | 'subscriptions' | 'installments'

const markPaid = (page: Page): Locator => page.getByTestId('mark-paid-dialog')
const cardPay = (page: Page): Locator => page.getByTestId('card-pay-dialog')
const confirmed = (page: Page): Locator => page.getByTestId('mark-paid-confirms')
const owedNow = (page: Page): Locator => page.getByTestId('owed-now')
const owedItems = (page: Page): Locator => page.getByTestId('owed-now-item')
const submit = (page: Page): Locator => page.getByTestId('mark-paid-submit')
const dueRow = (page: Page, tab: DueTabName, name: string): Locator => page.getByTestId(`due-panel-${tab}`).getByTestId('due-row').filter({ hasText: name })

/** Opens Plans with the due list on `tab`, once its reads are in. */
async function openDue(page: Page, tab: DueTabName = 'due'): Promise<void> {
  await page.goto(DUE_URL)
  await expandDue(page)
  await filterDue(page, tab)
  await expect(page.getByTestId(`due-panel-${tab}`)).toBeVisible()
  await page.waitForLoadState('networkidle')
}
/** Presses a row's record button; its form is there and read. */
async function openRecord(page: Page, tab: DueTabName, name: string, button = 'due-mark-paid'): Promise<void> {
  await pressRowAction(dueRow(page, tab, name), button)
  await expect(page.getByTestId('mark-paid-date')).toBeVisible()
}
/** The form of a fixed bill, whose Mark paid records it at once (STU-1020). */
async function openChange(page: Page, tab: DueTabName, name: string): Promise<void> {
  await chooseFromRow(dueRow(page, tab, name).first(), 'Change amount or account')
  await expect(page.getByTestId('mark-paid-date')).toBeVisible()
}
async function openPay(page: Page): Promise<void> {
  await dueRow(page, 'due', CARD_NAME).getByTestId('due-pay').click()
  await expect(page.getByTestId('card-pay-amount')).toBeVisible()
}
const actions = (page: Page): Locator => detailsWindow(page)
const postingAmount = (page: Page): Locator => actions(page).getByRole('spinbutton').first()
const postingDate = (page: Page): Locator => page.getByTestId('posting-form-date')
const savePosted = (page: Page): Promise<void> => actions(page).getByRole('button', { name: 'Save posted amount' }).click()
/** Opens a held payment's posting form with its row's button. */
async function openPosting(page: Page, name: string): Promise<void> {
  await openDue(page, 'not-posted')
  await dueRow(page, 'not-posted', name).getByTestId('due-mark-posted').click()
  await expect(postingAmount(page)).toBeVisible()
}
/** The same from the action dialog, which a press on the row opens. */
async function openPostingInDialog(page: Page, name: string, tab: DueTabName = 'not-posted'): Promise<void> {
  await openDue(page, tab)
  await dueRow(page, tab, name).getByRole('button', { name: new RegExp(name) }).first().click()
  await actions(page).getByRole('button', { name: 'Mark as posted' }).click()
  await expect(postingAmount(page)).toBeVisible()
}
const failed = (page: Page): Locator => saveToast(page).filter({ hasText: 'Not saved' })
/** Presses Edit in the failed payment's message. */
const editFailed = async (page: Page): Promise<void> => {
  await failed(page).getByTestId('save-toast-edit').click()
  await endDoublePress(page)
}

/** Every try's body, and that its key is there and new. */
const bodies = (server: PayServer): Record<string, unknown>[] => server.tries.map((t: Try) => t.body as Record<string, unknown>)
const keys = (server: PayServer): (string | undefined)[] => server.tries.map((t) => t.key)

const statement = (over: Partial<Debt> = {}): Debt => ({
  accountId: CARD,
  name: CARD_NAME,
  source: 'statement',
  marker: 'card-1',
  items: [{ due_date: '2026-03-13', amount: 4200 }],
  ...over,
})
const loan = (over: Partial<Debt> = {}): Debt => ({
  accountId: LOAN,
  name: housingLoan.name,
  source: 'loan',
  marker: 'loan-1',
  items: [{ due_date: '2026-03-15', amount: 9850 }],
  ...over,
})
// ─── AC4 ────────────────────────────────────────────────────────────────────────────────────────

const BILL = { name: 'Internet', amount: 1500, day: '2026-03-10' }
const SHOWN = 'Due Mar 10, ₱1,500.00'
const bill = (over = {}) => entryOf(BILL.name, BILL.amount, BILL.day, { kind: 'bill', account_id: CARD, ...over })
const wire = (day: string): string => `${day}T00:00:00Z`

/** One payment: how its form is opened, what it shows, and the exact body it sends. */
interface Payment {
  name: string
  books: () => Parameters<typeof payServer>[1]
  open: (page: Page) => Promise<void>
  /** The line the form shows for what it confirms; null when it shows none. */
  line: string | null
  press: (page: Page) => Promise<void>
  body: Record<string, unknown>
  recorded: { what: string; amount: number }[]
  /** The form waits for its answer instead of closing at once. */
  stays?: boolean
}

const pressSubmit = (page: Page): Promise<void> => submit(page).click()
const loanEntry = (day = BILL.day) => entryOf('Home loan payment', 9850, day, { transfer_to_account_id: LOAN, kind: null })
const cardEntry = () => entryOf('Card autopay', 2000, BILL.day, { transfer_to_account_id: CARD, kind: null })
const loanBooks = (debt = loan()) => () => ({ accounts: [housingLoan], held: [], debts: [debt], entries: [{ entry: loanEntry(), days: [{ day: BILL.day }, { day: '2026-04-10' }] }] })
const billBooks = (over = {}) => () => ({ held: [], debts: [], entries: [{ entry: bill(over), days: [{ day: BILL.day }, { day: '2026-04-10' }] }] })
/** Opens the entry's own row under "All recurring entries". */
const openEntry = async (page: Page, name: string, button = 'entry-mark-paid-button'): Promise<void> => {
  await page.goto(DUE_URL)
  await pressRowAction(entryRow(page, name), button)
  await expect(page.getByTestId('mark-paid-date')).toBeVisible()
}
const openScheduled = async (page: Page, name: string, button = 'Mark paid'): Promise<void> => {
  await page.goto('/transactions?view=scheduled')
  await page.getByTestId('due-row').filter({ hasText: name }).getByRole('button', { name: button, exact: true }).click()
  await endDoublePress(page)
  await expect(page.getByTestId('mark-paid-date')).toBeVisible()
}
const later = (e: ReturnType<typeof entryOf>, day = '2026-03-20') => ({ entry: { ...e, next_occurrence: `${day}T00:00:00` }, days: [{ day }] })

const HELD = { id: 9201, name: 'Card payment on hold', amount: 1500, day: '2026-03-08' }
const heldCard = (over = {}) => heldInto(HELD.id, HELD.day, HELD.name, HELD.amount, CARD, over)
const heldBooks = (over = {}, debt = statement()) => () => ({ entries: [], debts: [debt], held: [heldCard(over)] })
/** What posting `HELD` sends, but for its marker. */
const HELD_BODY = { is_posted: true, posting_date: `${TODAY}T00:00:00.000Z`, amount: HELD.amount, currency: 'PHP', exchange_rate: 1, expected_updated_at: `${HELD.day}T09:00:00` }
const STATUS_ONLY = { can_edit: false, can_delete: false, can_post: true, can_revert: true, can_tag: false }

const PAYMENTS: Payment[] = [
  {
    name: 'a bill',
    books: billBooks(),
    open: async (page) => (await openDue(page), await openRecord(page, 'due', BILL.name, 'due-posted')),
    line: SHOWN,
    press: pressSubmit,
    body: { occurrence_date: wire(BILL.day), transaction_date: wire(BILL.day), amount: 1500, amount_currency: 'PHP', confirmed_due_date: BILL.day, confirmed_amount: 1500 },
    recorded: [{ what: BILL.name, amount: 1500 }],
  },
  {
    name: 'a bill typed at another amount',
    books: billBooks(),
    open: async (page) => (await openDue(page), await openRecord(page, 'due', BILL.name, 'due-posted'), await page.getByTestId('mark-paid-amount').fill('1622.40')),
    line: SHOWN,
    press: pressSubmit,
    body: { occurrence_date: wire(BILL.day), transaction_date: wire(BILL.day), amount: 1622.4, amount_currency: 'PHP', confirmed_due_date: BILL.day, confirmed_amount: 1500 },
    recorded: [{ what: BILL.name, amount: 1622.4 }],
  },
  {
    name: 'a bill in another currency',
    books: billBooks({ currency: 'USD', amount: 25 }),
    open: async (page) => (await openDue(page), await openRecord(page, 'due', BILL.name, 'due-posted'), await page.getByTestId('mark-paid-amount').fill('1450')),
    line: 'Due Mar 10, $25.00',
    press: pressSubmit,
    body: { occurrence_date: wire(BILL.day), transaction_date: wire(BILL.day), amount: 1450, amount_currency: 'PHP', confirmed_due_date: BILL.day, confirmed_amount: 25 },
    recorded: [{ what: BILL.name, amount: 1450 }],
  },
  {
    name: 'an occurrence with a moved date',
    books: () => ({ held: [], debts: [], entries: [{ entry: entryOf('Gym', 800, '2026-03-20'), days: [{ day: '2026-03-20', due: '2026-03-25' }] }] }),
    open: async (page) => (await openDue(page, 'upcoming'), await openRecord(page, 'upcoming', 'Gym', 'upcoming-mark-paid')),
    line: 'Due Mar 25, ₱800.00',
    press: pressSubmit,
    body: { occurrence_date: wire('2026-03-20'), transaction_date: wire('2026-03-25'), confirmed_due_date: '2026-03-25', confirmed_amount: 800 },
    recorded: [{ what: 'Gym', amount: 800 }],
  },
  {
    name: 'income',
    books: () => ({ held: [], debts: [], entries: [later(entryOf('Side gig', 5000, '2026-03-20', { entry_type: 'income', kind: null }))] }),
    open: async (page) => (await openDue(page, 'upcoming'), await openRecord(page, 'upcoming', 'Side gig', 'upcoming-mark-received')),
    line: 'Due Mar 20, ₱5,000.00',
    press: pressSubmit,
    body: { occurrence_date: wire('2026-03-20'), transaction_date: wire(TODAY), amount: 5000, amount_currency: 'PHP', confirmed_due_date: '2026-03-20', confirmed_amount: 5000 },
    recorded: [{ what: 'Side gig', amount: 5000 }],
  },
  {
    name: 'Posted on a card',
    books: () => ({ held: [], debts: [], entries: [later(entryOf('Music', 239, '2026-03-20', { account_id: CARD, kind: 'subscription' }))] }),
    open: async (page) => (await openDue(page, 'subscriptions'), await openRecord(page, 'subscriptions', 'Music', 'upcoming-posted')),
    line: 'Due Mar 20, ₱239.00',
    press: pressSubmit,
    body: { occurrence_date: wire('2026-03-20'), transaction_date: wire(TODAY), confirmed_due_date: '2026-03-20', confirmed_amount: 239 },
    recorded: [{ what: 'Music', amount: 239 }],
  },
  {
    name: 'Charged on a card, nothing new',
    books: () => ({ held: [], debts: [], entries: [later(entryOf('Music', 239, '2026-03-20', { account_id: CARD, kind: 'subscription' }))] }),
    open: async (page) => (await openDue(page, 'subscriptions'), await openRecord(page, 'subscriptions', 'Music', 'upcoming-charged')),
    line: 'Due Mar 20, ₱239.00',
    press: (page) => page.getByTestId('mark-paid-charged').click(),
    body: { occurrence_date: wire('2026-03-20'), transaction_date: wire(TODAY), is_posted: false },
    recorded: [{ what: 'Music, charged', amount: 239 }],
  },
  {
    name: 'an entry that pays a loan',
    books: loanBooks(),
    open: async (page) => (await openDue(page), await openRecord(page, 'due', 'Home loan payment')),
    line: 'Due Mar 10, ₱9,850.00',
    press: pressSubmit,
    body: { occurrence_date: wire(BILL.day), transaction_date: wire(BILL.day), confirmed_due_date: BILL.day, confirmed_amount: 9850, due_marker: 'loan-1' },
    recorded: [{ what: 'Home loan payment', amount: 9850 }],
  },
  {
    name: 'an entry that pays a card',
    books: () => ({ held: [], debts: [statement()], entries: [{ entry: cardEntry(), days: [{ day: BILL.day }] }] }),
    open: async (page) => (await openDue(page), await openRecord(page, 'due', 'Card autopay')),
    line: 'Due Mar 10, ₱2,000.00',
    press: pressSubmit,
    body: { occurrence_date: wire(BILL.day), transaction_date: wire(BILL.day), confirmed_due_date: BILL.day, confirmed_amount: 2000, due_marker: 'card-1' },
    recorded: [{ what: 'Card autopay', amount: 2000 }],
  },
  {
    name: 'an entry that pays a loan the list has no marker for',
    books: loanBooks(loan({ marker: null })),
    open: async (page) => (await openDue(page), await openRecord(page, 'due', 'Home loan payment')),
    line: null,
    press: pressSubmit,
    body: { occurrence_date: wire(BILL.day), transaction_date: wire(BILL.day) },
    recorded: [{ what: 'Home loan payment', amount: 9850 }],
  },
  {
    name: 'an occurrence recorded already',
    books: () => ({ held: [], debts: [], entries: [{ entry: entryOf('Gym', 800, BILL.day), days: [{ day: BILL.day, paid: true }, { day: '2026-04-10' }] }] }),
    open: (page) => openEntry(page, 'Gym'),
    line: null,
    press: pressSubmit,
    body: { occurrence_date: wire(BILL.day), transaction_date: wire(BILL.day) },
    recorded: [],
    stays: true,
  },
  {
    name: 'a card statement',
    books: () => ({ entries: [], held: [], debts: [statement()] }),
    open: async (page) => (await openDue(page), await openPay(page)),
    line: null,
    press: (page) => page.getByTestId('card-pay-submit').click(),
    body: { amount: 4200, from_account_id: 11, payment_date: TODAY, due_marker: 'card-1' },
    recorded: [{ what: CARD_NAME, amount: 4200 }],
  },
  {
    name: 'a card from its account page, nothing new',
    books: () => ({ entries: [], held: [], debts: [statement()] }),
    open: async (page) => {
      await page.goto(`/accounts/${CARD}`)
      await page.getByTestId('card-pay-open').click()
      await expect(page.getByTestId('card-pay-amount')).toBeVisible()
    },
    line: null,
    press: (page) => page.getByTestId('card-pay-submit').click(),
    body: { amount: 4200, from_account_id: 11, payment_date: TODAY },
    recorded: [{ what: CARD_NAME, amount: 4200 }],
    stays: true,
  },
  {
    name: 'a held payment into a card',
    books: heldBooks(),
    open: (page) => openPosting(page, HELD.name),
    line: null,
    press: savePosted,
    body: { ...HELD_BODY, due_marker: 'card-1' },
    recorded: [{ what: HELD.name, amount: HELD.amount }],
  },
  {
    name: 'a held payment into a card, from its action dialog',
    books: heldBooks(),
    open: (page) => openPostingInDialog(page, HELD.name),
    line: null,
    press: savePosted,
    body: { ...HELD_BODY, due_marker: 'card-1' },
    recorded: [{ what: HELD.name, amount: HELD.amount }],
  },
  {
    name: 'a held payment into a card, with one press',
    books: heldBooks({ permissions: STATUS_ONLY }),
    open: (page) => openDue(page, 'not-posted'),
    line: null,
    press: (page) => dueRow(page, 'not-posted', HELD.name).getByTestId('due-mark-posted').click(),
    body: { is_posted: true, expected_updated_at: `${HELD.day}T09:00:00`, due_marker: 'card-1' },
    recorded: [{ what: HELD.name, amount: HELD.amount }],
  },
  {
    name: 'a held payment into a loan',
    books: () => ({ accounts: [housingLoan], entries: [], debts: [loan()], held: [heldInto(9202, HELD.day, 'Loan payment on hold', 9000, LOAN, { transfer_fee: 850, loan_payment_kind: 'scheduled' })] }),
    open: (page) => openPosting(page, 'Loan payment on hold'),
    line: null,
    press: savePosted,
    // The form asks for the whole payment, 9,850, and sends its principal, as before.
    body: { ...HELD_BODY, amount: 9000, due_marker: 'loan-1' },
    recorded: [{ what: 'Loan payment on hold', amount: 9000 }],
  },
  {
    name: 'any other held row, nothing new',
    books: () => ({ entries: [], debts: [statement()], held: [heldOf(9203, HELD.day, 'Dinner on hold', HELD.amount)] }),
    open: (page) => openPosting(page, 'Dinner on hold'),
    line: null,
    press: savePosted,
    body: HELD_BODY,
    recorded: [{ what: 'Dinner on hold', amount: HELD.amount }],
  },
  {
    name: 'a held payment on Activity, nothing new',
    books: heldBooks(),
    open: async (page) => {
      await page.goto('/transactions')
      await page.getByRole('button', { name: new RegExp(HELD.name) }).filter({ visible: true }).first().click()
      await actions(page).getByRole('button', { name: 'Mark as posted' }).click()
      await expect(postingAmount(page)).toBeVisible()
    },
    line: null,
    press: savePosted,
    body: HELD_BODY,
    recorded: [{ what: HELD.name, amount: HELD.amount }],
  },
  {
    name: 'a bill from All recurring entries',
    books: billBooks(),
    open: (page) => openEntry(page, BILL.name, 'entry-posted-button'),
    line: SHOWN,
    press: pressSubmit,
    body: { occurrence_date: wire(BILL.day), transaction_date: wire(BILL.day), amount: 1500, amount_currency: 'PHP', confirmed_due_date: BILL.day, confirmed_amount: 1500 },
    recorded: [{ what: BILL.name, amount: 1500 }],
    stays: true,
  },
  {
    name: 'an entry that pays a loan from All recurring entries',
    books: loanBooks(),
    open: (page) => openEntry(page, 'Home loan payment'),
    line: 'Due Mar 10, ₱9,850.00',
    press: pressSubmit,
    body: { occurrence_date: wire(BILL.day), transaction_date: wire(BILL.day), confirmed_due_date: BILL.day, confirmed_amount: 9850, due_marker: 'loan-1' },
    recorded: [{ what: 'Home loan payment', amount: 9850 }],
    stays: true,
  },
  {
    name: 'a bill from the Scheduled view',
    books: () => ({ held: [], debts: [], entries: [later(bill())] }),
    open: (page) => openScheduled(page, BILL.name, 'Posted'),
    line: 'Due Mar 20, ₱1,500.00',
    press: pressSubmit,
    body: { occurrence_date: wire('2026-03-20'), transaction_date: wire(TODAY), amount: 1500, amount_currency: 'PHP', confirmed_due_date: '2026-03-20', confirmed_amount: 1500 },
    recorded: [{ what: BILL.name, amount: 1500 }],
    stays: true,
  },
  {
    name: 'an entry that pays a loan from the Scheduled view, neither field',
    books: () => ({ accounts: [housingLoan], held: [], debts: [loan()], entries: [later(loanEntry())] }),
    open: (page) => openScheduled(page, 'Home loan payment'),
    line: null,
    press: pressSubmit,
    body: { occurrence_date: wire('2026-03-20'), transaction_date: wire(TODAY) },
    recorded: [{ what: 'Home loan payment', amount: 9850 }],
    stays: true,
  },
]

for (const payment of PAYMENTS) {
  test(`sends what was shown: ${payment.name}`, async ({ page }) => {
    const server = await payServer(page, payment.books())
    await payment.open(page)
    if (payment.line === null) await expect(confirmed(page)).toHaveCount(0)
    else await expect(confirmed(page)).toHaveText(payment.line)
    await payment.press(page)
    await expect.poll(() => bodies(server)).toEqual([payment.body])
    await expect(page.getByRole('dialog')).toHaveCount(0)
    if (!payment.stays) await expect(saveToast(page)).toContainText('Saved')
    expect(server.recorded, 'one payment').toEqual(payment.recorded)
    // The queue's saves carry a key, and the forms that wait for their answer none, as before.
    expect(typeof keys(server)[0]).toBe(payment.stays ? 'undefined' : 'string')
  })
}

test('sends what was shown: the list refreshed under the open form', async ({ page }) => {
  const debt = statement()
  const owed = loan()
  await countDueAnswers(page)
  const server = await payServer(page, { ...loanBooks(owed)(), debts: [owed, debt] })
  /** Someone else pays part of it, and the page reads the list again. */
  const refreshed = async (change: () => void): Promise<void> => {
    const reads = server.dueReads()
    change()
    await page.evaluate(() => {
      window.dispatchEvent(new Event('blur'))
      window.dispatchEvent(new Event('focus'))
      document.dispatchEvent(new Event('visibilitychange'))
    })
    await dueAnswered(page, server, reads)
    // Two frames, so that what the answer changes is drawn.
    await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))))
  }
  await openDue(page)
  await openRecord(page, 'due', 'Home loan payment')
  await refreshed(() => (owed.marker = 'loan-2'))
  await submit(page).click()
  await expect(failed(page)).toContainText(DUE_CHANGED)
  expect(bodies(server)[0]).toMatchObject({ due_marker: 'loan-1' })

  await openPay(page)
  await refreshed(() => (debt.marker = 'card-2'))
  await page.getByTestId('card-pay-submit').click()
  await expect(failed(page)).toHaveCount(2)
  expect(bodies(server)[1]).toMatchObject({ due_marker: 'card-1' })
  expect(server.recorded).toEqual([])
})

// ─── AC5 ────────────────────────────────────────────────────────────────────────────────────────

test('held payment', async ({ page }) => {
  const server = await payServer(page, heldBooks()())
  await openPosting(page, HELD.name)
  await postingAmount(page).fill('1200')
  await savePosted(page)
  await expect(saveToast(page)).toContainText('Saved')
  await expect(dueRow(page, 'not-posted', HELD.name)).toHaveCount(0)
  expect(server.recorded).toEqual([{ what: HELD.name, amount: 1200 }])
  expect(bodies(server)).toEqual([{ ...HELD_BODY, amount: 1200, exchange_rate: 0.8, due_marker: 'card-1' }])
  await filterDue(page, 'due')
  await expect(dueRow(page, 'due', CARD_NAME).getByTestId('due-amount'), 'the list shows what is left').toHaveText('₱3,000.00')
})

test('part payment: a card', async ({ page }) => {
  const server = await payServer(page, { entries: [], held: [], debts: [statement()] })
  await openDue(page)
  const row = dueRow(page, 'due', CARD_NAME)
  await expect(row.getByTestId('due-amount')).toHaveText('₱4,200.00')
  await openPay(page)
  await page.getByTestId('card-pay-amount').fill('1200')
  await page.getByTestId('card-pay-submit').click()
  await expect(saveToast(page)).toContainText('Saved')
  await expect(row.getByTestId('due-amount'), 'the list shows what is left').toHaveText('₱3,000.00')
  expect(server.recorded).toEqual([{ what: CARD_NAME, amount: 1200 }])
  expect(bodies(server)).toEqual([{ amount: 1200, from_account_id: 11, payment_date: TODAY, due_marker: 'card-1' }])

  // The rest is another payment, with the marker its row has now.
  await openPay(page)
  await expect(page.getByTestId('card-pay-amount')).toHaveValue('3000.00')
  await page.getByTestId('card-pay-submit').click()
  await expect(row).toHaveCount(0)
  expect(server.recorded).toHaveLength(2)
  expect(bodies(server)[1]).toMatchObject({ amount: 3000, due_marker: 'card-1+' })
})

test('part payment: the marker follows installments posted from the form', async ({ page }) => {
  const server = await payServer(page, { entries: [], held: [], debts: [statement({ postable: 800 })] })
  await openDue(page)
  await openPay(page)
  await expect(page.getByTestId('card-pay-amount')).toHaveValue('4200.00')
  await page.getByTestId('card-pay-unposted-post').click()
  await expect(page.getByTestId('card-pay-amount')).toHaveValue('5000.00')
  await page.getByTestId('card-pay-submit').click()
  await expect(saveToast(page)).toContainText('Saved')
  expect(bodies(server).at(-1)).toMatchObject({ amount: 5000, due_marker: 'card-1p' })
  expect(server.recorded).toEqual([{ what: CARD_NAME, amount: 5000 }])
})

for (const [what, runPosts, says] of [
  ['nothing', 'nothing', 'Posted 0'],
  ["another card's installment", 'another', 'Posted 1'],
] as const) {
  test(`part payment: someone else's, when the form's run posts ${what}`, async ({ page }) => {
    const debt = statement({ postable: 800, runPosts })
    const server = await payServer(page, { entries: [], held: [], debts: [debt] })
    await openDue(page)
    await openPay(page)
    await page.getByTestId('card-pay-amount').fill('1200')
    debt.items = [{ due_date: '2026-03-13', amount: 3000 }]
    debt.marker = 'card-2'
    await page.getByTestId('card-pay-unposted-post').click()
    await expect(page.getByTestId('card-pay-unposted-result')).toContainText(says)
    await expect(page.getByTestId('card-pay-submit')).toBeEnabled()
    await page.getByTestId('card-pay-submit').click()
    await expect(failed(page)).toContainText(DUE_CHANGED)
    expect(bodies(server).at(-1), 'the marker is the one the form opened with').toMatchObject({ amount: 1200, due_marker: 'card-1' })
    expect(server.recorded).toEqual([])

    await editFailed(page)
    await expectOwed(page, ['Mar 13 ₱3,000.00'], '₱3,000.00')
    await expect(page.getByTestId('card-pay-amount')).toHaveValue('1200')
    await page.getByTestId('card-pay-submit').click()
    await expect(saveToast(page)).toContainText('Saved')
    expect(bodies(server).at(-1)).toMatchObject({ amount: 1200, due_marker: 'card-2' })
    expect(server.recorded).toEqual([{ what: CARD_NAME, amount: 1200 }])
  })
}

// ─── AC6 ────────────────────────────────────────────────────────────────────────────────────────

/** The refusal's list: each date and amount, and the total. */
async function expectOwed(page: Page, items: string[], total: string): Promise<void> {
  await expect(owedNow(page).getByRole('heading', { name: 'What is owed now' })).toBeVisible()
  await expect.poll(() => owedItems(page).evaluateAll((rows) => rows.map((r) => [...r.children].map((c) => c.textContent).join(' ')))).toEqual(items)
  await expect(page.getByTestId('owed-now-total')).toHaveText(`Total${total}`)
}
/** Only Close is left, and it closes the form with nothing sent. */
async function expectOnlyClose(page: Page, form: Locator, server: PayServer, from: 'the toast' | 'the form' = 'the toast'): Promise<void> {
  const tries = server.tries.length
  await expect(form.getByRole('button')).toHaveCount(1)
  await expect(form.getByRole('button')).toHaveAccessibleName('Close')
  await expect(form.locator(`input, ${FIELD}`)).toHaveCount(0)
  await form.getByRole('button', { name: 'Close' }).click()
  if (from === 'the toast') await discard(page)
  await expect(form).toHaveCount(0)
  await page.waitForLoadState('networkidle')
  expect(server.tries).toHaveLength(tries)
}
/** Presses Try again in a form's notice: once while the read still fails, which it says, and once after `mend`. */
async function tryAgain(notice: Locator, mend: () => void): Promise<void> {
  const again = notice.getByRole('button', { name: 'Try again' })
  await again.click()
  await expect(again).toBeEnabled()
  await expect(again).toBeFocused()
  mend()
  await again.click()
  await expect(notice).toHaveCount(0)
}
/** The two tries of one payment had different keys. */
const expectNewKeys = (server: PayServer): void => {
  expect(new Set(keys(server)).size, 'each press has a key of its own').toBe(server.tries.length)
}

test('changed since: a bill', async ({ page }) => {
  const server = await payServer(page, billBooks()())
  const [row] = server.books.entries
  await openDue(page)
  await openRecord(page, 'due', BILL.name, 'due-posted')
  row.entry.amount = 1650
  await page.getByTestId('mark-paid-amount').fill('1622.40')
  await page.getByTestId('mark-paid-date').fill('2026-03-11')
  await submit(page).click()
  await expect(markPaid(page)).toHaveCount(0)
  await expect(failed(page)).toContainText(DUE_CHANGED)
  expect(server.recorded).toEqual([])

  await editFailed(page)
  await expectOwed(page, ['Mar 10 ₱1,650.00', 'Apr 10 ₱1,650.00'], '₱3,300.00')
  await expect(confirmed(page)).toHaveText('Due Mar 10, ₱1,650.00')
  await expect(page.getByTestId('mark-paid-amount'), 'what was typed stays').toHaveValue('1622.40')
  await expect(page.getByTestId('mark-paid-date')).toHaveValue('2026-03-11')
  await expect(page.getByTestId('mark-paid-error')).toHaveText(DUE_CHANGED)

  // It changes once more: the second press is refused like the first.
  row.days[0].due = '2026-03-12'
  await submit(page).click()
  await expect(failed(page)).toContainText(DUE_CHANGED)
  await editFailed(page)
  await expectOwed(page, ['Mar 12 ₱1,650.00', 'Apr 10 ₱1,650.00'], '₱3,300.00')
  await expect(confirmed(page)).toHaveText('Due Mar 12, ₱1,650.00')
  await submit(page).click()
  await expect(saveToast(page)).toContainText('Saved')
  expect(server.recorded).toEqual([{ what: BILL.name, amount: 1622.4 }])
  expect(bodies(server).map((b) => [b.confirmed_due_date, b.confirmed_amount, b.amount])).toEqual([
    ['2026-03-10', 1500, 1622.4],
    ['2026-03-10', 1650, 1622.4],
    ['2026-03-12', 1650, 1622.4],
  ])
  expectNewKeys(server)
})

/** The form asks which payment is meant: it says so, shows what was typed, and a press sends nothing. */
async function expectAsks(page: Page, server: PayServer, why = 'The payment you were making is no longer listed'): Promise<void> {
  const tries = server.tries.length
  await expect(page.getByTestId('mark-paid-which')).toHaveText(`${why}. Choose the one you are paying.`)
  await expectValue(occurrenceList(page), '')
  await expect(confirmed(page)).toHaveCount(0)
  await submit(page).click()
  await expect(page.getByTestId('mark-paid-error')).toHaveText('Choose the occurrence you are paying')
  await page.waitForLoadState('networkidle')
  expect(server.tries).toHaveLength(tries)
  expect(server.recorded).toEqual([])
}

test('changed since: a bill whose schedule moved', async ({ page }) => {
  const server = await payServer(page, billBooks()())
  await openDue(page)
  await openRecord(page, 'due', BILL.name, 'due-posted')
  server.books.entries[0].days = [{ day: '2026-03-11' }, { day: '2026-04-11' }]
  await page.getByTestId('mark-paid-amount').fill('1622.40')
  await submit(page).click()
  await editFailed(page)
  await expectOwed(page, ['Mar 11 ₱1,500.00', 'Apr 11 ₱1,500.00'], '₱3,000.00')
  await expectAsks(page, server)
  await expect(page.getByTestId('mark-paid-amount')).toHaveValue('1622.40')
  await chooseIn(occurrenceList(page), '2026-03-11')
  await expect(confirmed(page)).toHaveText('Due Mar 11, ₱1,500.00')
  await expect(page.getByTestId('mark-paid-amount')).toHaveValue('1622.40')
  await submit(page).click()
  await expect(saveToast(page)).toContainText('Saved')
  expect(server.recorded).toEqual([{ what: BILL.name, amount: 1622.4 }])
  expect(bodies(server).map((b) => [b.confirmed_due_date, b.amount])).toEqual([[BILL.day, 1622.4], ['2026-03-11', 1622.4]])
})

test('changed since: a bill due two days running, the first paid by someone else', async ({ page }) => {
  const entry = bill({ cadence: 'semi_monthly' })
  const server = await payServer(page, { held: [], debts: [], entries: [{ entry, days: [{ day: BILL.day }, { day: '2026-03-11' }, { day: '2026-04-10' }] }] })
  await openDue(page)
  await pressRowAction(dueRow(page, 'due', BILL.name).first(), 'due-posted')
  await expect(page.getByTestId('mark-paid-date')).toBeVisible()
  await page.getByTestId('mark-paid-amount').fill('1622.40')
  server.books.entries[0].days = [{ day: '2026-03-11' }, { day: '2026-04-10' }, { day: '2026-04-11' }]
  await submit(page).click()
  await expect(failed(page)).toContainText(DUE_CHANGED)
  await editFailed(page)
  await expectAsks(page, server)
  await expect(page.getByTestId('mark-paid-amount')).toHaveValue('1622.40')
  await chooseIn(occurrenceList(page), '2026-04-10')
  await expect(confirmed(page)).toHaveText('Due Apr 10, ₱1,500.00')
  await submit(page).click()
  await expect(saveToast(page)).toContainText('Saved')
  expect(server.recorded).toEqual([{ what: BILL.name, amount: 1622.4 }])
  expect(bodies(server).map((b) => [b.occurrence_date, b.amount])).toEqual([[wire(BILL.day), 1622.4], [wire('2026-04-10'), 1622.4]])
})

test('changed since: a bill someone else paid before Edit', async ({ page }) => {
  const server = await payServer(page, billBooks()())
  const [row] = server.books.entries
  await openDue(page)
  await openRecord(page, 'due', BILL.name, 'due-posted')
  row.entry.amount = 1650
  await page.getByTestId('mark-paid-amount').fill('1622.40')
  await page.getByTestId('mark-paid-date').fill('2026-03-11')
  await chooseAccount(markPaid(page), 'mark-paid-pay-from', 'BPI Payroll')
  await submit(page).click()
  await expect(failed(page)).toContainText(DUE_CHANGED)
  // March is paid and the schedule is a month on.
  row.days = [{ day: '2026-04-10' }, { day: '2026-05-10' }]

  await editFailed(page)
  await expectOwed(page, ['Mar 10 ₱1,650.00', 'Apr 10 ₱1,650.00'], '₱3,300.00')
  await expectAsks(page, server)
  await expect(page.getByTestId('mark-paid-amount'), 'what was typed stays').toHaveValue('1622.40')
  await expect(page.getByTestId('mark-paid-date')).toHaveValue('2026-03-11')

  await chooseIn(occurrenceList(page), '2026-04-10')
  await expect(page.getByTestId('mark-paid-which')).toHaveCount(0)
  await expect(page.getByTestId('mark-paid-error')).toHaveCount(0)
  await expect(confirmed(page)).toHaveText('Due Apr 10, ₱1,650.00')
  await expect(page.getByTestId('mark-paid-amount')).toHaveValue('1622.40')
  await submit(page).click()
  await expect(saveToast(page)).toContainText('Saved')
  expect(server.recorded).toEqual([{ what: BILL.name, amount: 1622.4 }])
  expect(bodies(server)).toHaveLength(2)
  expect(bodies(server)[1]).toEqual({
    ...bodies(server)[0],
    occurrence_date: wire('2026-04-10'),
    confirmed_due_date: '2026-04-10',
    confirmed_amount: 1650,
  })
  expect(bodies(server)[1]).toMatchObject({ account_id: 11, amount: 1622.4, transaction_date: wire('2026-03-11') })
  expectNewKeys(server)
})

test('changed since: a bill already paid when it was refused, in the open form', async ({ page }) => {
  const server = await payServer(page, { held: [], debts: [], entries: [{ entry: bill(), days: [{ day: BILL.day }, { day: '2026-04-10' }] }] })
  await openEntry(page, BILL.name, 'entry-posted-button')
  await page.getByTestId('mark-paid-amount').fill('1622.40')
  server.books.entries[0].days = [{ day: '2026-04-10' }, { day: '2026-05-10' }]
  await submit(page).click()
  // The answer owes April alone, as it would had March moved there.
  await expectOwed(page, ['Apr 10 ₱1,500.00'], '₱1,500.00')
  await expectAsks(page, server)
  await expect(page.getByTestId('mark-paid-amount')).toHaveValue('1622.40')
  await chooseIn(occurrenceList(page), '2026-04-10')
  await submit(page).click()
  await expect(markPaid(page)).toHaveCount(0)
  expect(server.recorded).toEqual([{ what: BILL.name, amount: 1622.4 }])
  expect(bodies(server).map((b) => [b.confirmed_due_date, b.amount])).toEqual([[BILL.day, 1622.4], ['2026-04-10', 1622.4]])
})

test('changed since: an installment lists one month, which is asked about too', async ({ page }) => {
  const entry = bill({ kind: 'installment', end_mode: 'after_occurrences', max_occurrences: 6 })
  const server = await payServer(page, { held: [], debts: [], entries: [{ entry, capped: true, days: [{ day: BILL.day }, { day: '2026-04-10' }] }] })
  const [row] = server.books.entries
  await openDue(page)
  await openRecord(page, 'due', BILL.name, 'due-posted')
  row.entry.amount = 1650
  await submit(page).click()
  await expect(failed(page)).toContainText(DUE_CHANGED)
  row.days = [{ day: '2026-04-10' }, { day: '2026-05-10' }]
  await editFailed(page)
  await expectAsks(page, server)
  await chooseIn(occurrenceList(page), '2026-04-10')
  await expect(confirmed(page)).toHaveText('Due Apr 10, ₱1,650.00')
  await submit(page).click()
  await expect(saveToast(page)).toContainText('Saved')
  expect(server.recorded).toEqual([{ what: BILL.name, amount: 1650 }])
  expect(bodies(server).map((b) => b.occurrence_date)).toEqual([wire(BILL.day), wire('2026-04-10')])
})

test('changed since: a card', async ({ page }) => {
  const debt = statement()
  const server = await payServer(page, { entries: [], held: [], debts: [debt] })
  const change = (marker: string, amounts: [string, number][]): void => {
    debt.marker = marker
    debt.items = amounts.map(([due_date, amount]) => ({ due_date, amount }))
  }
  await openDue(page)
  await openPay(page)
  change('card-2', [['2026-02-13', 700], ['2026-03-13', 4200]])
  await page.getByTestId('card-pay-date').fill('2026-03-11')
  await page.getByTestId('card-pay-submit').click()
  await expect(failed(page)).toContainText(DUE_CHANGED)
  expect(server.recorded).toEqual([])

  await editFailed(page)
  await expectOwed(page, ['Feb 13 ₱700.00', 'Mar 13 ₱4,200.00'], '₱4,900.00')
  await expect(page.getByTestId('card-pay-amount'), 'Full follows what is owed').toHaveValue('4900.00')
  await expect(page.getByTestId('card-pay-date')).toHaveValue('2026-03-11')

  // A typed amount stays through the next change.
  await page.getByTestId('card-pay-amount').fill('2500')
  change('card-3', [['2026-03-13', 4300]])
  await page.getByTestId('card-pay-submit').click()
  await expect(failed(page)).toContainText(DUE_CHANGED)
  await editFailed(page)
  await expectOwed(page, ['Mar 13 ₱4,300.00'], '₱4,300.00')
  await expect(page.getByTestId('card-pay-amount')).toHaveValue('2500')
  await page.getByTestId('card-pay-submit').click()
  await expect(saveToast(page)).toContainText('Saved')
  expect(server.recorded).toEqual([{ what: CARD_NAME, amount: 2500 }])
  expect(bodies(server).map((b) => [b.amount, b.due_marker])).toEqual([[4200, 'card-1'], [2500, 'card-2'], [2500, 'card-3']])
  expectNewKeys(server)
})

test('changed since: Full pressed by hand follows what is owed', async ({ page }) => {
  const debt = statement()
  const server = await payServer(page, { entries: [], held: [], debts: [debt] })
  await openDue(page)
  await openPay(page)
  await page.getByTestId('card-pay-minimum').click()
  await page.getByTestId('card-pay-full').click()
  debt.marker = 'card-2'
  debt.items = [{ due_date: '2026-03-13', amount: 3100 }]
  await page.getByTestId('card-pay-submit').click()
  await editFailed(page)
  await expect(page.getByTestId('card-pay-amount')).toHaveValue('3100.00')
  await page.getByTestId('card-pay-submit').click()
  await expect(saveToast(page)).toContainText('Saved')
  expect(server.recorded).toEqual([{ what: CARD_NAME, amount: 3100 }])
})

for (const [from, open] of [
  ['its row', openPosting],
  ['the action dialog', openPostingInDialog],
] as const) {
  test(`changed since: a held payment into a card, from ${from}`, async ({ page }) => {
    const debt = statement()
    const server = await payServer(page, heldBooks({}, debt)())
    await open(page, HELD.name)
    debt.marker = 'card-2'
    debt.items = [{ due_date: '2026-02-13', amount: 700 }, { due_date: '2026-03-13', amount: 4200 }]
    await postingAmount(page).fill('1622.40')
    await postingDate(page).fill('2026-03-11')
    await savePosted(page)
    await expect(actions(page)).toHaveCount(0)
    await expect(failed(page)).toContainText(DUE_CHANGED)
    expect(server.recorded).toEqual([])

    await editFailed(page)
    await expectOwed(page, ['Feb 13 ₱700.00', 'Mar 13 ₱4,200.00'], '₱4,900.00')
    await expect(postingAmount(page), 'what was typed stays').toHaveValue('1622.40')
    await expect(postingDate(page)).toHaveValue('2026-03-11')
    await expect(page.getByTestId('posting-error')).toHaveText(DUE_CHANGED)

    // It changes once more: the second press is refused like the first.
    debt.marker = 'card-3'
    debt.items = [{ due_date: '2026-03-13', amount: 4300 }]
    await savePosted(page)
    await expect(failed(page)).toContainText(DUE_CHANGED)
    await editFailed(page)
    await expectOwed(page, ['Mar 13 ₱4,300.00'], '₱4,300.00')
    await expect(postingAmount(page)).toHaveValue('1622.40')
    await savePosted(page)
    await expect(saveToast(page)).toContainText('Saved')
    expect(server.recorded).toEqual([{ what: HELD.name, amount: 1622.4 }])
    expect(bodies(server).map((b) => [b.amount, b.posting_date, b.due_marker])).toEqual(
      ['card-1', 'card-2', 'card-3'].map((marker) => [1622.4, '2026-03-11T00:00:00.000Z', marker]),
    )
    expectNewKeys(server)
  })
}

test('changed since: a held payment that takes one press', async ({ page }) => {
  const debt = statement()
  const server = await payServer(page, heldBooks({ permissions: STATUS_ONLY }, debt)())
  await openDue(page, 'not-posted')
  debt.marker = 'card-2'
  await dueRow(page, 'not-posted', HELD.name).getByTestId('due-mark-posted').click()
  await expect(failed(page)).toContainText(DUE_CHANGED)
  await editFailed(page)
  await expectOwed(page, ['Mar 13 ₱4,200.00'], '₱4,200.00')
  await expect(page.getByTestId('transaction-action-error')).toHaveText(DUE_CHANGED)
  await pressAtOnce(actions(page).getByRole('button', { name: 'Mark as posted' }))
  await expect(saveToast(page)).toContainText('Saved')
  expect(bodies(server).map((b) => b.due_marker)).toEqual(['card-1', 'card-2'])
  expect(server.recorded).toHaveLength(1)
  expectNewKeys(server)
})

test('changed since: a held payment waits for its row and marker', async ({ page }) => {
  const debt = statement()
  const server = await payServer(page, heldBooks({}, debt)())
  await openPosting(page, HELD.name)
  debt.marker = 'card-2'
  await savePosted(page)
  await expect(failed(page)).toContainText(DUE_CHANGED)
  let release = (): void => {}
  const held = new Promise<void>((resolve) => (release = resolve))
  await page.route('**/api/v1/dashboard/due*', async (route) => {
    await held
    await route.fallback()
  })
  await editFailed(page)
  await expect(page.getByTestId('held-payment-loading')).toBeVisible()
  await expect(actions(page).getByRole('button', { name: 'Mark as posted' }), 'nothing can be sent yet').toBeDisabled()
  await expect(postingAmount(page)).toHaveCount(0)
  release()
  await expect(postingAmount(page)).toBeVisible()
  await savePosted(page)
  await expect(saveToast(page)).toContainText('Saved')
  expect(bodies(server).at(-1)).toMatchObject({ due_marker: 'card-2' })
})

test('changed since: a held payment with nothing to check it against', async ({ page }) => {
  const debt = statement()
  const server = await payServer(page, heldBooks({}, debt)())
  await openPosting(page, HELD.name)
  debt.marker = null
  await savePosted(page)
  await expect(failed(page)).toContainText(DUE_CHANGED)
  await editFailed(page)
  await expectOwed(page, ['Mar 13 ₱4,200.00'], '₱4,200.00')
  await expectOnlyClose(page, actions(page), server)

  // And when nothing is owed.
  debt.marker = 'card-1'
  await openPosting(page, HELD.name)
  Object.assign(debt, { marker: null, items: [] })
  await savePosted(page)
  await expect(failed(page)).toContainText(DUE_CHANGED)
  await editFailed(page)
  await expect(page.getByTestId('owed-nothing')).toHaveText('Nothing is owed here any more')
  await expectOnlyClose(page, actions(page), server)
  expect(server.recorded).toEqual([])
})

test('changed since: a held payment on the second page of its list', async ({ page }) => {
  const debt = statement()
  const server = await payServer(page, heldBooks({}, debt)())
  await openPosting(page, HELD.name)
  debt.marker = 'card-2'
  await savePosted(page)
  await expect(failed(page)).toContainText(DUE_CHANGED)
  // Others come before it now, and fill the first page.
  server.books.held.unshift(...[1, 2].map((n) => heldOf(9300 + n, HELD.day, `Dinner ${n}`, 100)))
  server.heldPerPage(2)
  await editFailed(page)
  await expect(postingAmount(page)).toBeVisible()
  await savePosted(page)
  await expect(saveToast(page)).toContainText('Saved')
  expect(bodies(server).at(-1)).toMatchObject({ due_marker: 'card-2' })
})

test('changed since: a held payment whose list could not be read', async ({ page }) => {
  const debt = statement()
  const server = await payServer(page, heldBooks({}, debt)())
  await openPosting(page, HELD.name)
  debt.marker = 'card-2'
  await savePosted(page)
  await expect(failed(page)).toContainText(DUE_CHANGED)
  server.dueDown(true)
  await editFailed(page)
  const notice = page.getByTestId('held-payment-failed')
  await expect(notice).toContainText('Internal Server Error')
  await expect(actions(page).getByRole('button'), 'nothing can be sent without the check').toHaveText(['', 'Try again'])
  await expect(actions(page).getByRole('button').first()).toHaveAccessibleName('Close')
  await expect(actions(page).locator(`input, ${FIELD}`)).toHaveCount(0)
  await tryAgain(notice, () => server.dueDown(false))
  await expect(postingAmount(page)).toHaveValue('1500')
  await savePosted(page)
  await expect(saveToast(page)).toContainText('Saved')
  expect(bodies(server).map((b) => b.due_marker)).toEqual(['card-1', 'card-2'])
  expect(server.recorded).toEqual([{ what: HELD.name, amount: HELD.amount }])
})

test('changed since: an entry that pays a loan', async ({ page }) => {
  const debt = loan()
  const server = await payServer(page, loanBooks(debt)())
  await openDue(page)
  await openRecord(page, 'due', 'Home loan payment')
  debt.marker = 'loan-2'
  debt.items = [{ due_date: null, amount: 12000 }]
  await submit(page).click()
  await expect(failed(page)).toContainText(DUE_CHANGED)
  await editFailed(page)
  await expectOwed(page, ['No due date ₱12,000.00'], '₱12,000.00')
  await expect(confirmed(page), "the entry's own day and amount").toHaveText('Due Mar 10, ₱9,850.00')
  await submit(page).click()
  await expect(saveToast(page)).toContainText('Saved')
  expect(bodies(server).map((b) => b.due_marker)).toEqual(['loan-1', 'loan-2'])
  expect(server.recorded).toEqual([{ what: 'Home loan payment', amount: 9850 }])
  expectNewKeys(server)
})

test('changed since: a later occurrence whose held payment has another amount', async ({ page }) => {
  const held = heldOf(9101, '2026-04-20', 'Gym, April', 950, { budget_entry_id: 1 })
  const server = await payServer(page, { held: [held], debts: [], entries: [{ entry: entryOf('Gym', 800, '2026-03-20'), days: [{ day: '2026-03-20' }, { day: '2026-04-20', held: 9101 }] }] })
  await openDue(page, 'upcoming')
  await openChange(page, 'upcoming', 'Gym')
  await chooseIn(page.getByTestId('mark-paid-occurrence'), '2026-04-20')
  await expect(confirmed(page), 'the list has no such payment').toHaveText('Due Apr 20, ₱800.00')
  await submit(page).click()
  await editFailed(page)
  await expectOwed(page, ['Mar 20 ₱800.00', 'Apr 20 ₱950.00'], '₱1,750.00')
  await expect(confirmed(page)).toHaveText('Due Apr 20, ₱950.00')
  await submit(page).click()
  await expect(saveToast(page)).toContainText('Saved')
  expect(bodies(server).at(-1)).toMatchObject({ confirmed_due_date: '2026-04-20', confirmed_amount: 950 })
  expect(server.recorded).toEqual([{ what: 'Gym, April', amount: 950 }])
})

for (const [pick, day, what] of [
  ['₱950.00', '2026-04-20', 'Gym, April'],
  ['₱800.00', '2026-03-20', 'Gym'],
] as const) {
  test(`changed since: two on one date, the one of ${pick}`, async ({ page }) => {
    const held = heldOf(9101, '2026-04-20', 'Gym, April', 950, { budget_entry_id: 1 })
    const server = await payServer(page, { held: [held], debts: [], entries: [{ entry: entryOf('Gym', 780, '2026-03-20'), days: [{ day: '2026-03-20' }, { day: '2026-04-20', due: '2026-03-20', held: 9101 }] }] })
    await openDue(page, 'upcoming')
    await openChange(page, 'upcoming', 'Gym')
    server.books.entries[0].entry.amount = 800
    await submit(page).click()
    await editFailed(page)
    await expectOwed(page, ['Mar 20 ₱800.00', 'Mar 20 ₱950.00'], '₱1,750.00')
    await expect(confirmed(page), 'nothing is confirmed until one is picked').toHaveCount(0)
    const choices = page.getByTestId('owed-amount')
    await expect(choices).toHaveText(['₱800.00', '₱950.00'])
    for (const choice of await choices.all()) await expect(choice).toHaveAttribute('aria-pressed', 'false')
    await submit(page).click()
    await expect(page.getByTestId('mark-paid-error')).toHaveText('Choose the amount you are paying')
    expect(server.tries).toHaveLength(1)
    await choices.filter({ hasText: pick }).click()
    await expect(confirmed(page)).toHaveText(`Due Mar 20, ${pick}`)
    await submit(page).click()
    await expect(saveToast(page)).toContainText('Saved')
    expect(bodies(server)[1]).toMatchObject({ occurrence_date: wire(day), confirmed_due_date: '2026-03-20' })
    expect(server.recorded).toEqual([{ what, amount: Number(pick.slice(1)) }])
  })
}

// Two held payments on one date, whose rows on the due list say which is which.
const TWO_HELD = (amounts: [number, number]) => ({
  debts: [],
  held: [
    heldOf(9101, '2026-02-10', 'Gym, February', amounts[0], { budget_entry_id: 1 }),
    heldOf(9102, '2026-03-10', 'Gym, March', amounts[1], { budget_entry_id: 1 }),
  ],
  entries: [{ entry: entryOf('Gym', 780, '2026-02-10', { id: 1 }), days: [{ day: '2026-02-10', due: '2026-03-10', held: 9101 }, { day: '2026-03-10', held: 9102 }] }],
})
for (const [pick, day, what] of [
  ['₱950.00', '2026-02-10', 'Gym, February'],
  ['₱1,000.00', '2026-03-10', 'Gym, March'],
] as const) {
  test(`changed since: two held on one date, the one of ${pick}`, async ({ page }) => {
    const server = await payServer(page, TWO_HELD([900, 1000]))
    await openEntry(page, 'Gym')
    await expect(confirmed(page)).toHaveText('Due Mar 10, ₱900.00')
    server.books.held[0].amount = 950
    await submit(page).click()
    await expectOwed(page, ['Mar 10 ₱950.00', 'Mar 10 ₱1,000.00'], '₱1,950.00')
    await page.getByTestId('owed-amount').filter({ hasText: pick }).click()
    await expectValue(page.getByTestId('mark-paid-occurrence'), day, 'the list shows whose amount it is')
    await expect(confirmed(page)).toHaveText(`Due Mar 10, ${pick}`)
    await submit(page).click()
    await expect(markPaid(page)).toHaveCount(0)
    expect(bodies(server)).toHaveLength(2)
    expect(bodies(server)[1]).toMatchObject({ occurrence_date: wire(day), confirmed_due_date: '2026-03-10' })
    expect(server.recorded).toEqual([{ what, amount: Number(pick.replace(/[₱,]/g, '')) }])
  })
}

// The due list has neither of these rows, so the form can't know and asks.
const TWO_AHEAD = () => ({
  debts: [],
  held: [
    heldOf(9101, '2026-03-20', 'Gym, March', 950, { budget_entry_id: 1 }),
    heldOf(9102, '2026-04-20', 'Gym, April', 1000, { budget_entry_id: 1 }),
  ],
  entries: [{ entry: entryOf('Gym', 780, '2026-03-20', { id: 1 }), days: [{ day: '2026-03-20', held: 9101 }, { day: '2026-04-20', due: '2026-03-20', held: 9102 }] }],
})
/** Opens the first of the two, sends it, and reopens it once it is refused. */
async function reopenTwoAhead(page: Page): Promise<PayServer> {
  const server = await payServer(page, TWO_AHEAD())
  await openDue(page, 'upcoming')
  await dueRow(page, 'upcoming', 'Gym').getByTestId('upcoming-mark-paid').first().click()
  await endDoublePress(page)
  await page.getByTestId('mark-paid-date').fill('2026-03-09')
  await submit(page).click()
  await editFailed(page)
  await expectOwed(page, ['Mar 20 ₱950.00', 'Mar 20 ₱1,000.00'], '₱1,950.00')
  return server
}
const occurrenceList = (page: Page): Locator => page.getByTestId('mark-paid-occurrence')
const owedChoice = (page: Page, pick: string): Locator => page.getByTestId('owed-amount').filter({ hasText: pick })

for (const [pick, day, what] of [
  ['₱950.00', '2026-03-20', 'Gym, March'],
  ['₱1,000.00', '2026-04-20', 'Gym, April'],
] as const) {
  test(`changed since: two held on one date the list says nothing of, the one of ${pick}`, async ({ page }) => {
    const server = await reopenTwoAhead(page)
    await owedChoice(page, pick).click()
    await expect(page.getByTestId('mark-paid-which')).toHaveText('More than one payment is due Mar 20. Choose the one you are paying.')
    await expect(confirmed(page), 'nothing is confirmed until the person says').toHaveCount(0)
    await expectWords(occurrenceList(page), 'Choose the one you are paying')
    const choices = (await rowsOf(occurrenceList(page))).filter((row) => !row.disabled).map((row) => row.words)
    expect(choices).toEqual([expect.stringMatching(/^Mar 20th, 2026 · /), expect.stringMatching(/^Mar 20th, 2026 \(moved from Apr 20th, 2026\)/)])
    await submit(page).click()
    await expect(page.getByTestId('mark-paid-error')).toHaveText('Choose the occurrence you are paying')
    expect(server.tries).toHaveLength(1)
    await chooseIn(occurrenceList(page), day)
    await expect(confirmed(page)).toHaveText(`Due Mar 20, ${pick}`)
    await expect(page.getByTestId('mark-paid-date'), 'what was typed stays').toHaveValue('2026-03-09')
    await submit(page).click()
    await expect(saveToast(page)).toContainText('Saved')
    expect(bodies(server)).toHaveLength(2)
    expect(bodies(server)[1]).toMatchObject({ occurrence_date: wire(day), transaction_date: wire('2026-03-09'), confirmed_due_date: '2026-03-20' })
    expect(server.recorded).toEqual([{ what, amount: Number(pick.replace(/[₱,]/g, '')) }])
  })
}

test('changed since: two held on one date, the wrong one chosen first', async ({ page }) => {
  const server = await reopenTwoAhead(page)
  // Chosen in the list first, it stays the one paid whatever amount is picked.
  await chooseIn(occurrenceList(page), '2026-04-20')
  await owedChoice(page, '₱950.00').click()
  await expect(page.getByTestId('mark-paid-which')).toHaveCount(0)
  await expectValue(occurrenceList(page), '2026-04-20')
  await submit(page).click()
  await editFailed(page)
  expect(server.recorded, 'a wrong pair records nothing').toEqual([])
  await owedChoice(page, '₱1,000.00').click()
  await chooseIn(occurrenceList(page), '2026-04-20')
  await submit(page).click()
  await expect(saveToast(page)).toContainText('Saved')
  expect(bodies(server).map((b) => [b.occurrence_date, b.confirmed_amount])).toEqual([[wire('2026-03-20'), 780], [wire('2026-04-20'), 950], [wire('2026-04-20'), 1000]])
  expect(server.recorded).toEqual([{ what: 'Gym, April', amount: 1000 }])
})

test('changed since: nothing is owed any more', async ({ page }) => {
  const debt = statement()
  const server = await payServer(page, { ...billBooks()(), debts: [debt] })
  await openDue(page)
  await openRecord(page, 'due', BILL.name, 'due-posted')
  server.books.entries[0].entry.is_active = false
  await submit(page).click()
  await expect(failed(page)).toContainText(DUE_CHANGED)
  await editFailed(page)
  await expect(page.getByTestId('owed-nothing')).toHaveText('Nothing is owed here any more')
  await expectOnlyClose(page, markPaid(page), server)

  await openPay(page)
  debt.items = []
  debt.marker = null
  await page.getByTestId('card-pay-submit').click()
  await expect(failed(page)).toContainText(DUE_CHANGED)
  await editFailed(page)
  await expect(page.getByTestId('owed-nothing')).toBeVisible()
  await expectOnlyClose(page, cardPay(page), server)
  expect(server.recorded).toEqual([])
})

test('changed since: no row has a marker any more', async ({ page }) => {
  const debt = statement()
  const owed = loan()
  const server = await payServer(page, { ...loanBooks(owed)(), debts: [owed, debt] })
  await openDue(page)
  await openRecord(page, 'due', 'Home loan payment')
  // The marker the server would take now, on no row of the list.
  owed.marker = null
  await submit(page).click()
  await expect(failed(page)).toContainText(DUE_CHANGED)
  await editFailed(page)
  await expectOwed(page, ['Mar 15 ₱9,850.00'], '₱9,850.00')
  await expectOnlyClose(page, markPaid(page), server)

  await openPay(page)
  debt.marker = null
  await page.getByTestId('card-pay-submit').click()
  await expect(failed(page)).toContainText(DUE_CHANGED)
  await editFailed(page)
  await expectOwed(page, ['Mar 13 ₱4,200.00'], '₱4,200.00')
  await expectOnlyClose(page, cardPay(page), server)
  expect(server.recorded).toEqual([])
})

test('changed since: the list could not be read again', async ({ page }) => {
  const debt = statement()
  const server = await payServer(page, { entries: [], held: [], debts: [debt] })
  await openDue(page)
  await openPay(page)
  debt.marker = 'card-2'
  await page.getByTestId('card-pay-submit').click()
  await expect(failed(page)).toContainText(DUE_CHANGED)
  server.dueDown(true)
  await editFailed(page)
  const notice = page.getByTestId('card-pay-load-error')
  await expect(notice).toContainText('Internal Server Error')
  await expect(page.getByTestId('card-pay-submit'), 'nothing is sent without the check').toBeDisabled()
  await tryAgain(notice, () => server.dueDown(false))
  await page.getByTestId('card-pay-submit').click()
  await expect(saveToast(page)).toContainText('Saved')
  expect(bodies(server).map((b) => b.due_marker)).toEqual(['card-1', 'card-2'])
  expect(server.recorded).toEqual([{ what: CARD_NAME, amount: 4200 }])
})

/** What a reopened payment reads, and answers with a 500 while `down.is`. */
async function failReads(page: Page, path: RegExp): Promise<{ is: boolean }> {
  const down = { is: true }
  await page.route((url) => path.test(url.pathname), (route) =>
    down.is && route.request().method() === 'GET' ? route.fulfill({ status: 500, json: { detail: 'The database is resting' } }) : route.fallback(),
  )
  return down
}

for (const [what, path] of [
  ['accounts', /\/api\/v1\/accounts\/?$/],
  ['entry', /\/budget-entries\/\d+$/],
  ['occurrences', /\/budget-entries\/\d+\/occurrences$/],
] as const) {
  test(`changed since: the ${what} could not be read again`, async ({ page }) => {
    const server = await payServer(page, billBooks()())
    await openDue(page)
    await openRecord(page, 'due', BILL.name, 'due-posted')
    await page.getByTestId('mark-paid-amount').fill('1622.40')
    server.books.entries[0].entry.amount = 1650
    await submit(page).click()
    await expect(failed(page)).toContainText(DUE_CHANGED)
    const down = await failReads(page, path)
    await editFailed(page)
    const notice = page.getByTestId('mark-paid-load-error')
    await expect(notice).toContainText('The database is resting')
    await expect(page.getByTestId('mark-paid-loading')).toHaveCount(0)
    await expect(submit(page)).toBeDisabled()
    await tryAgain(notice, () => (down.is = false))
    await expect(confirmed(page)).toHaveText('Due Mar 10, ₱1,650.00')
    await expect(page.getByTestId('mark-paid-amount')).toHaveValue('1622.40')
    await submit(page).click()
    await expect(saveToast(page)).toContainText('Saved')
    expect(server.recorded).toEqual([{ what: BILL.name, amount: 1622.4 }])
  })
}

test('changed since: the accounts could not be read again, in the open form', async ({ page }) => {
  const server = await payServer(page, { held: [], debts: [], entries: [later(bill())] })
  await openEntry(page, BILL.name, 'entry-posted-button')
  server.books.entries[0].entry.amount = 1650
  const down = await failReads(page, /\/api\/v1\/accounts\/?$/)
  await submit(page).click()
  const notice = page.getByTestId('mark-paid-load-error')
  await expect(notice).toContainText('The database is resting')
  await tryAgain(notice, () => (down.is = false))
  await expect(confirmed(page)).toHaveText('Due Mar 20, ₱1,650.00')
  await submit(page).click()
  await expect(markPaid(page)).toHaveCount(0)
  expect(server.recorded).toEqual([{ what: BILL.name, amount: 1650 }])
})

test('changed since: the list could not be read again, for an entry that pays a loan', async ({ page }) => {
  const debt = loan()
  const server = await payServer(page, loanBooks(debt)())
  await openDue(page)
  await openRecord(page, 'due', 'Home loan payment')
  debt.marker = 'loan-2'
  await submit(page).click()
  await expect(failed(page)).toContainText(DUE_CHANGED)
  server.dueDown(true)
  await editFailed(page)
  const notice = page.getByTestId('mark-paid-load-error')
  await expect(notice).toContainText('Internal Server Error')
  await expect(submit(page)).toBeDisabled()
  await tryAgain(notice, () => server.dueDown(false))
  await submit(page).click()
  await expect(saveToast(page)).toContainText('Saved')
  expect(bodies(server).map((b) => b.due_marker)).toEqual(['loan-1', 'loan-2'])
  expect(server.recorded).toEqual([{ what: 'Home loan payment', amount: 9850 }])
})

test('changed since: the card could not be read again', async ({ page }) => {
  const debt = statement()
  const server = await payServer(page, { entries: [], held: [], debts: [debt] })
  await openDue(page)
  await openPay(page)
  debt.marker = 'card-2'
  await page.getByTestId('card-pay-submit').click()
  await expect(failed(page)).toContainText(DUE_CHANGED)
  const down = await failReads(page, /\/cards\/\d+\/credit$/)
  await editFailed(page)
  const notice = page.getByTestId('card-pay-load-error')
  await expect(notice).toContainText('The database is resting')
  await expect(page.getByTestId('card-pay-loading')).toHaveCount(0)
  await expect(page.getByTestId('card-pay-submit')).toBeDisabled()
  await tryAgain(notice, () => (down.is = false))
  await page.getByTestId('card-pay-submit').click()
  await expect(saveToast(page)).toContainText('Saved')
  expect(server.recorded).toEqual([{ what: CARD_NAME, amount: 4200 }])
})

test('changed since: another refusal keeps its sentence', async ({ page }) => {
  const server = await payServer(page, billBooks()())
  await openDue(page)
  await openRecord(page, 'due', BILL.name, 'due-posted')
  server.reply = 'refused'
  await submit(page).click()
  await expect(failed(page)).toContainText(REFUSED)
  await editFailed(page)
  await expect(page.getByTestId('mark-paid-error')).toHaveText(REFUSED)
  await expect(owedNow(page)).toHaveCount(0)
  await expect(page.getByTestId('owed-nothing')).toHaveCount(0)
  server.reply = 'saved'
  await submit(page).click()
  await expect(saveToast(page)).toContainText('Saved')
  expect(bodies(server)[1]).toEqual(bodies(server)[0])
})

for (const [where, open] of [
  ['All recurring entries', (page: Page) => openEntry(page, BILL.name, 'entry-posted-button')],
  ['the Scheduled view', (page: Page) => openScheduled(page, BILL.name, 'Posted')],
] as const) {
  test(`changed since: in the open form, from ${where}`, async ({ page }) => {
    const server = await payServer(page, { held: [], debts: [], entries: [later(bill())] })
    const [row] = server.books.entries
    await open(page)
    await page.getByTestId('mark-paid-amount').fill('1622.40')
    row.entry.amount = 1650
    await submit(page).click()
    await expectOwed(page, ['Mar 20 ₱1,650.00'], '₱1,650.00')
    await expect(markPaid(page)).toHaveCount(1)
    await expect(page.getByTestId('mark-paid-error')).toHaveText(DUE_CHANGED)
    await expect(owedNow(page).getByRole('heading')).toBeFocused()
    await expect(confirmed(page)).toHaveText('Due Mar 20, ₱1,650.00')
    await expect(page.getByTestId('mark-paid-amount')).toHaveValue('1622.40')
    await expect(saveToast(page)).toHaveCount(0)

    row.entry.amount = 1700
    await submit(page).click()
    await expectOwed(page, ['Mar 20 ₱1,700.00'], '₱1,700.00')
    await expect(confirmed(page)).toHaveText('Due Mar 20, ₱1,700.00')
    await submit(page).click()
    await expect(markPaid(page)).toHaveCount(0)
    expect(bodies(server).map((b) => [b.confirmed_amount, b.amount])).toEqual([[1500, 1622.4], [1650, 1622.4], [1700, 1622.4]])
    expect(server.recorded).toEqual([{ what: BILL.name, amount: 1622.4 }])
  })
}

test('changed since: nothing is owed, in the open form', async ({ page }) => {
  const server = await payServer(page, { held: [], debts: [], entries: [later(bill())] })
  await openEntry(page, BILL.name, 'entry-posted-button')
  server.books.entries[0].entry.is_active = false
  await submit(page).click()
  await expect(page.getByTestId('owed-nothing')).toBeVisible()
  await expectOnlyClose(page, markPaid(page), server, 'the form')
  expect(server.recorded).toEqual([])
})

test('already paid', async ({ page }) => {
  await recordMotion(page)
  const server = await payServer(page, { ...billBooks()(), debts: [statement()] })
  const [row] = server.books.entries
  const pulses = async (): Promise<string[]> => (await moved(page)).flatMap((m) => (m.what === 'move' && (m.piece === 'check' || m.piece === 'button') ? [m.piece] : []))
  await openDue(page)
  await openRecord(page, 'due', BILL.name, 'due-posted')
  await page.getByTestId('mark-paid-amount').fill('1622.40')
  row.days[0].paid = true
  await pulses()
  await submit(page).click()
  await expect(saveToast(page).getByTestId('save-toast-state')).toHaveText('Already paid')
  await endMoves(page)
  expect(await pulses(), 'nothing pulses').toEqual([])
  expect(server.recorded).toEqual([])

  // A payment that was recorded does.
  await openPay(page)
  await page.getByTestId('card-pay-submit').click()
  await expect(saveToast(page).filter({ hasText: 'Saved' })).toHaveCount(1)
  await endMoves(page)
  expect(await pulses(), 'once, on its row').toEqual(['button'])
})

test('already paid: found on the second press', async ({ page }) => {
  const server = await payServer(page, billBooks()())
  const [row] = server.books.entries
  await openDue(page)
  await openRecord(page, 'due', BILL.name, 'due-posted')
  row.entry.amount = 1650
  await submit(page).click()
  await expect(failed(page)).toContainText(DUE_CHANGED)
  row.days[0].paid = true
  await editFailed(page)
  await expect(page.getByTestId('mark-paid-date')).toBeVisible()
  await submit(page).click()
  await expect(saveToast(page).getByTestId('save-toast-state')).toHaveText('Already paid')
  expect(bodies(server)[1], 'the check goes with it').toMatchObject({ confirmed_due_date: BILL.day })
  expect(server.recorded).toEqual([])
})

test('already paid: in the open form', async ({ page }) => {
  const server = await payServer(page, { held: [], debts: [], entries: [later(bill())] })
  await openEntry(page, BILL.name, 'entry-posted-button')
  server.books.entries[0].days[0].paid = true
  await submit(page).click()
  await expect(page.getByTestId('mark-paid-already')).toHaveText('Already paid')
  await expect(markPaid(page).getByRole('button', { name: 'Close' })).toBeFocused()
  await expectOnlyClose(page, markPaid(page), server, 'the form')
  expect(server.recorded).toEqual([])
})

// ─── AC7 ────────────────────────────────────────────────────────────────────────────────────────

test('failed payment', async ({ page }) => {
  const server = await payServer(page, { ...billBooks()(), debts: [statement()] })
  await openDue(page)
  const row = dueRow(page, 'due', BILL.name)
  await openRecord(page, 'due', BILL.name, 'due-posted')
  await page.getByTestId('mark-paid-amount').fill('1622.40')
  server.reply = 'refused'
  const release = server.hold()
  await submit(page).click()
  await expect(markPaid(page)).toHaveCount(0)
  const button = row.locator('[data-due-main]')
  await expect(button).toHaveAccessibleName('Saving…')
  await expect(button, 'no press while it is on its way').toHaveAttribute('aria-disabled', 'true')
  await expect(row.locator('button[data-row-title]')).toHaveCount(0)
  await release()
  await expect(failed(page)).toContainText(REFUSED)
  await expect(button, 'the row is back').toBeEnabled()
  await expect(row.locator('button[data-row-title]')).toHaveCount(1)
  expect(await page.getByTestId('due-panel-due').getByTestId('due-row').first().textContent()).toContain(BILL.name)
  await editFailed(page)
  await expect(page.getByTestId('mark-paid-amount')).toHaveValue('1622.40')
  await markPaid(page).getByRole('button', { name: 'Cancel' }).click()
  await discard(page)
  await expect(saveToast(page)).toHaveCount(0)

  // No answer: Retry sends the same body with the same key, and one payment is written down.
  await openPay(page)
  server.reply = 'dropped'
  await page.getByTestId('card-pay-submit').click()
  await expect(saveToast(page)).toContainText('Not confirmed')
  server.reply = 'saved'
  await saveToast(page).getByTestId('save-toast-retry').click()
  await expect(saveToast(page)).toContainText('Saved')
  const [first, second] = server.tries.slice(-2)
  expect(second.key).toBe(first.key)
  expect(second.body).toEqual(first.body)
  expect(server.recorded).toEqual([{ what: CARD_NAME, amount: 4200 }])
})

for (const [what, payFrom] of [
  ["the entry's account", null],
  ['another account', 'BPI Payroll'],
] as const) {
  test(`failed payment: paid by someone else before Edit, from ${what}`, async ({ page }) => {
    const server = await payServer(page, billBooks()())
    await openDue(page)
    await openRecord(page, 'due', BILL.name, 'due-posted')
    await page.getByTestId('mark-paid-amount').fill('1622.40')
    await page.getByTestId('mark-paid-date').fill('2026-03-11')
    if (payFrom) await chooseAccount(markPaid(page), 'mark-paid-pay-from', payFrom)
    server.reply = 'refused'
    await submit(page).click()
    await expect(failed(page)).toContainText(REFUSED)
    server.reply = 'saved'
    server.books.entries[0].days = [{ day: '2026-04-10' }, { day: '2026-05-10' }]

    await editFailed(page)
    await expectAsks(page, server)
    await expect(page.getByTestId('mark-paid-amount'), 'what was typed stays').toHaveValue('1622.40')
    await expect(page.getByTestId('mark-paid-date')).toHaveValue('2026-03-11')
    await chooseIn(occurrenceList(page), '2026-04-10')
    await expect(confirmed(page)).toHaveText('Due Apr 10, ₱1,500.00')
    await submit(page).click()
    await expect(saveToast(page)).toContainText('Saved')
    expect(server.recorded).toEqual([{ what: BILL.name, amount: 1622.4 }])
    expect(bodies(server)).toHaveLength(2)
    expect(bodies(server)[1]).toEqual({ ...bodies(server)[0], occurrence_date: wire('2026-04-10'), confirmed_due_date: '2026-04-10' })
    expect(bodies(server)[1]).toMatchObject({ amount: 1622.4, transaction_date: wire('2026-03-11') })
    expect(bodies(server)[1].account_id).toBe(payFrom ? 11 : undefined)
    expectNewKeys(server)
  })
}

// The due list's button waits for the save, but the entry's own row below it opens the form again.
for (const [what, first, next, day, shows] of [
  ['the one it opened on', null, '2026-04-10', BILL.day, 'Due Apr 10, ₱1,500.00'],
  ['one picked by hand', '2026-04-10', '2026-05-10', '2026-04-10', 'Due May 10, ₱1,500.00'],
] as const) {
  test(`open form: another save lands and takes ${what} off the list`, async ({ page }) => {
    const server = await payServer(page, { held: [], debts: [], entries: [{ entry: bill(), movesOn: true, days: [{ day: BILL.day }, { day: '2026-04-10' }, { day: '2026-05-10' }] }] })
    await openDue(page)
    await openRecord(page, 'due', BILL.name, 'due-posted')
    if (first) await chooseIn(occurrenceList(page), first)
    const release = server.hold()
    await submit(page).click()
    await expect(markPaid(page)).toHaveCount(0)

    await pressRowAction(entryRow(page, BILL.name), 'entry-posted-button')
    await expectValue(occurrenceList(page), BILL.day)
    if (first) await chooseIn(occurrenceList(page), first)
    await page.getByTestId('mark-paid-amount').fill('1622.40')
    await page.getByTestId('mark-paid-date').fill('2026-03-11')
    await chooseAccount(markPaid(page), 'mark-paid-pay-from', 'BPI Payroll')
    await release()
    await expect(saveToast(page)).toContainText('Saved')
    expect(server.recorded).toEqual([{ what: BILL.name, amount: 1500 }])

    await expect(page.getByTestId('mark-paid-which')).toHaveText('The payment you were making is no longer listed. Choose the one you are paying.')
    await expectValue(occurrenceList(page), '')
    await submit(page).click()
    await expect(page.getByTestId('mark-paid-error')).toHaveText('Choose the occurrence you are paying')
    await page.waitForLoadState('networkidle')
    expect(server.tries, 'nothing is sent before a pick').toHaveLength(1)
    await expect(page.getByTestId('mark-paid-amount'), 'what was typed stays').toHaveValue('1622.40')
    await expect(page.getByTestId('mark-paid-date')).toHaveValue('2026-03-11')

    await chooseIn(occurrenceList(page), next)
    await expect(confirmed(page)).toHaveText(shows)
    await submit(page).click()
    await expect(markPaid(page)).toHaveCount(0)
    expect(server.recorded).toEqual([{ what: BILL.name, amount: 1500 }, { what: BILL.name, amount: 1622.4 }])
    expect(bodies(server).map((b) => b.occurrence_date)).toEqual([wire(day), wire(next)])
    expect(bodies(server)[1]).toMatchObject({ amount: 1622.4, account_id: 11, transaction_date: wire('2026-03-11'), confirmed_due_date: next })
  })
}

test('open form: the list is cut before the one picked by hand', async ({ page }) => {
  const server = await payServer(page, { held: [], debts: [], entries: [{ entry: bill(), movesOn: true, days: [{ day: BILL.day }, { day: '2026-04-10' }, { day: '2026-05-10' }] }] })
  await openDue(page)
  await openRecord(page, 'due', BILL.name, 'due-posted')
  const release = server.hold()
  await submit(page).click()
  await expect(markPaid(page)).toHaveCount(0)
  await pressRowAction(entryRow(page, BILL.name), 'entry-posted-button')
  await chooseIn(occurrenceList(page), '2026-05-10')
  await page.getByTestId('mark-paid-amount').fill('1622.40')
  server.books.entries[0].listed = 1
  // The list without the picked day has the form ask for that day too, and it has another field once that is read. The
  // words are the same before and after. The request goes out with the form already saying that it is reading.
  const readAgain = page.waitForRequest(/\/occurrences\?include=2026-05-10/)
  await release()
  await expect(saveToast(page)).toContainText('Saved')
  await readAgain
  await expect(page.getByTestId('mark-paid-loading')).toHaveCount(0)
  await expectRows(occurrenceList(page), [/Apr/, /May/])
  await expectValue(occurrenceList(page), '2026-05-10')
  await expect(page.getByTestId('mark-paid-which')).toHaveCount(0)
  await expect(page.getByTestId('mark-paid-amount')).toHaveValue('1622.40')
  await submit(page).click()
  await expect(markPaid(page)).toHaveCount(0)
  expect(bodies(server).map((b) => b.occurrence_date)).toEqual([wire(BILL.day), wire('2026-05-10')])
  expect(server.recorded).toHaveLength(2)
})

test('open form: another save lands while its own is on its way', async ({ page }) => {
  const server = await payServer(page, { held: [], debts: [], entries: [{ entry: bill(), movesOn: true, days: [{ day: BILL.day }, { day: '2026-04-10' }] }] })
  await openDue(page)
  await openRecord(page, 'due', BILL.name, 'due-posted')
  const releaseFirst = server.hold()
  await submit(page).click()
  await expect(markPaid(page)).toHaveCount(0)
  await pressRowAction(entryRow(page, BILL.name), 'entry-posted-button')
  await page.getByTestId('mark-paid-amount').fill('1622.40')
  const releaseOwn = server.hold()
  await submit(page).click()
  await expect.poll(() => server.tries.length).toBe(2)
  await releaseFirst()
  // The new read is in before the list is opened: it puts a new field in the old one's place.
  await expectWords(occurrenceList(page), 'Not in this list', 'the list was read again')
  await expectRows(occurrenceList(page), [/Apr/])
  await expect(page.getByTestId('mark-paid-which'), 'nothing is asked while it is on its way').toHaveCount(0)
  await releaseOwn()
  await expect(page.getByTestId('mark-paid-already')).toHaveText('Already paid')
  await expectOnlyClose(page, markPaid(page), server, 'the form')
  expect(server.recorded).toEqual([{ what: BILL.name, amount: 1500 }])
})

test('failed payment: an older installment month is open before Edit', async ({ page }) => {
  const entry = bill({ kind: 'installment', end_mode: 'after_occurrences', max_occurrences: 6 })
  const server = await payServer(page, { held: [], debts: [], entries: [{ entry, capped: true, days: [{ day: BILL.day }, { day: '2026-04-10' }] }] })
  await openDue(page)
  await openRecord(page, 'due', BILL.name, 'due-posted')
  server.reply = 'refused'
  await submit(page).click()
  await expect(failed(page)).toContainText(REFUSED)
  server.reply = 'saved'
  server.books.entries[0].days.unshift({ day: '2026-02-10' })
  await editFailed(page)
  await expectAsks(page, server, 'An older payment has to be recorded before the one you were making')
  await chooseIn(occurrenceList(page), '2026-02-10')
  await submit(page).click()
  await expect(saveToast(page)).toContainText('Saved')
  expect(server.recorded).toHaveLength(1)
  expect(bodies(server).map((b) => b.occurrence_date)).toEqual([wire(BILL.day), wire('2026-02-10')])
})

test('changed since: one the list is now cut before stays chosen, in the open form', async ({ page }) => {
  const server = await payServer(page, { held: [], debts: [], entries: [{ entry: bill(), days: [{ day: BILL.day }, { day: '2026-04-10' }] }] })
  await openEntry(page, BILL.name, 'entry-posted-button')
  await chooseIn(occurrenceList(page), '2026-04-10')
  await page.getByTestId('mark-paid-amount').fill('1622.40')
  const [row] = server.books.entries
  row.listed = 1
  row.entry.amount = 1650
  await submit(page).click()
  await expect(confirmed(page)).toHaveText('Due Apr 10, ₱1,650.00')
  await expect(page.getByTestId('mark-paid-which')).toHaveCount(0)
  await expect(page.getByTestId('mark-paid-amount')).toHaveValue('1622.40')
  await submit(page).click()
  await expect(markPaid(page)).toHaveCount(0)
  expect(server.recorded).toEqual([{ what: BILL.name, amount: 1622.4 }])
  expect(bodies(server).at(-1)).toMatchObject({ occurrence_date: wire('2026-04-10') })
})

test('failed payment: a held payment', async ({ page }) => {
  const server = await payServer(page, heldBooks()())
  await openPosting(page, HELD.name)
  const button = dueRow(page, 'not-posted', HELD.name).getByTestId('due-mark-posted')
  await postingAmount(page).fill('1622.40')
  await postingDate(page).fill('2026-03-11')
  server.reply = 'refused'
  const release = server.hold()
  await savePosted(page)
  await expect(actions(page)).toHaveCount(0)
  await expect(button, 'no press while it is on its way').toBeDisabled()
  await release()
  await expect(failed(page)).toContainText(REFUSED)
  await expect(button, 'the row is back').toBeEnabled()
  await editFailed(page)
  await expect(postingAmount(page)).toHaveValue('1622.40')
  await expect(postingDate(page)).toHaveValue('2026-03-11')
  await expect(page.getByTestId('posting-error')).toHaveText(REFUSED)
  await expect(owedNow(page)).toHaveCount(0)

  // No answer: Retry sends the same body with the same key, and one payment is written down.
  server.reply = 'dropped'
  await savePosted(page)
  await expect(saveToast(page)).toContainText('Not confirmed')
  server.reply = 'saved'
  await saveToast(page).getByTestId('save-toast-retry').click()
  await expect(saveToast(page)).toContainText('Saved')
  const [first, second] = server.tries.slice(-2)
  expect(second.key).toBe(first.key)
  expect(second.body).toEqual(first.body)
  expect(server.recorded).toEqual([{ what: HELD.name, amount: 1622.4 }])
})

test('failed payment: a held payment that was changed elsewhere', async ({ page }) => {
  const server = await payServer(page, heldBooks()())
  await openPosting(page, HELD.name)
  Object.assign(server.books.held[0], { amount: 1700, updated_at: `${TODAY}T08:00:00` })
  await savePosted(page)
  await saveToast(page).getByTestId('save-toast-load-latest').click()
  await expect(postingAmount(page), 'as it is now').toHaveValue('1700')
  expect(new URL(page.url()).pathname).toBe('/allocations')
  await savePosted(page)
  await expect(saveToast(page)).toContainText('Saved')
  expect(bodies(server).at(-1)).toMatchObject({ amount: 1700, due_marker: 'card-1', expected_updated_at: `${TODAY}T08:00:00` })
  expect(server.recorded).toEqual([{ what: HELD.name, amount: 1700 }])
})

test('failed payment: the first did arrive', async ({ page }) => {
  const server = await payServer(page, billBooks()())
  await openDue(page)
  await openRecord(page, 'due', BILL.name, 'due-posted')
  server.reply = 'lost'
  await submit(page).click()
  await expect(saveToast(page)).toContainText('Not confirmed')
  server.reply = 'saved'
  await saveToast(page).getByTestId('save-toast-retry').click()
  await expect(saveToast(page).getByTestId('save-toast-state'), 'not Already paid').toHaveText('Saved')
  expect(server.recorded).toHaveLength(1)
  expect(server.tries[1].key).toBe(server.tries[0].key)
})

// ─── AC8 ────────────────────────────────────────────────────────────────────────────────────────

const PLACES: Record<string, string> = { Home: '/', Activity: '/transactions', 'an account page': '/accounts/11', Settings: '/settings', Plans: DUE_URL }

for (const [place, address] of Object.entries(PLACES)) {
  test(`edit from another page: Mark paid and Pay, from ${place}`, async ({ page }) => {
    const debt = statement()
    const server = await payServer(page, { ...billBooks()(), debts: [debt] })
    await openDue(page)
    await openRecord(page, 'due', BILL.name, 'due-posted')
    await page.getByTestId('mark-paid-amount').fill('1622.40')
    server.reply = 'refused'
    await submit(page).click()
    await expect(failed(page)).toHaveCount(1)
    await openPay(page)
    await page.getByTestId('card-pay-amount').fill('2500')
    await page.getByTestId('card-pay-submit').click()
    await expect(failed(page)).toHaveCount(2)

    for (const [name, form, field, typed] of [
      [BILL.name, markPaid(page), 'mark-paid-amount', '1622.40'],
      [CARD_NAME, cardPay(page), 'card-pay-amount', '2500'],
    ] as const) {
      await page.goto(address)
      await expect(page.getByRole('heading', { level: 1 })).toBeVisible()
      await page.waitForLoadState('networkidle')
      await failed(page).filter({ hasText: name }).getByTestId('save-toast-edit').click()
      await expect(form.getByTestId(field)).toHaveValue(typed)
      expect(new URL(page.url()).pathname).toBe('/allocations')
      await form.getByRole('button', { name: 'Cancel' }).click()
      await discard(page)
      await expect(form).toHaveCount(0)
    }
    expect(server.recorded).toEqual([])
  })
}

for (const [place, address] of Object.entries(PLACES)) {
  test(`edit from another page: a held payment, from ${place}`, async ({ page }) => {
    const server = await payServer(page, heldBooks()())
    await openPosting(page, HELD.name)
    await postingAmount(page).fill('1622.40')
    await postingDate(page).fill('2026-03-11')
    server.reply = 'refused'
    await savePosted(page)
    await expect(failed(page)).toHaveCount(1)
    await page.goto(address)
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible()
    await page.waitForLoadState('networkidle')
    await editFailed(page)
    await expect(actions(page)).toHaveCount(1)
    await expect(postingAmount(page)).toHaveValue('1622.40')
    await expect(postingDate(page)).toHaveValue('2026-03-11')
    expect(new URL(page.url()).pathname).toBe('/allocations')
    server.reply = 'saved'
    await savePosted(page)
    await expect(saveToast(page)).toContainText('Saved')
    expect(bodies(server).at(-1)).toMatchObject({ amount: 1622.4, due_marker: 'card-1' })
    expect(server.recorded).toHaveLength(1)
  })
}

test('edit from another page: Plans on another tab goes to Recurring', async ({ page }) => {
  const server = await payServer(page, billBooks()())
  await openDue(page)
  await openRecord(page, 'due', BILL.name, 'due-posted')
  server.reply = 'refused'
  await submit(page).click()
  await expect(failed(page)).toHaveCount(1)
  await tabButton(page, 'Budgets').click()
  await editFailed(page)
  await expect(markPaid(page)).toHaveCount(1)
  await expect(tabButton(page, 'Recurring')).toHaveAttribute('aria-pressed', 'true')
})

test('edit from another page: one saved by the version before', async ({ page }) => {
  const server = await payServer(page, { ...billBooks()(), debts: [statement()] })
  await openDue(page)
  await openRecord(page, 'due', BILL.name, 'due-posted')
  await page.getByTestId('mark-paid-amount').fill('1622.40')
  server.reply = 'refused'
  await submit(page).click()
  await expect(failed(page)).toHaveCount(1)
  // As that version wrote it: no confirmation in the request or the draft.
  await page.evaluate(() => {
    const key = 'tt.outbox.v1.1'
    const kept = JSON.parse(window.localStorage.getItem(key) ?? '{}') as { entries: { request: { body: Record<string, unknown> }; draft: Record<string, unknown> }[] }
    for (const entry of kept.entries) {
      delete entry.request.body.confirmed_due_date
      delete entry.request.body.confirmed_amount
      delete entry.draft.checked
    }
    window.localStorage.setItem(key, JSON.stringify(kept))
  })
  await page.goto('/')
  await editFailed(page)
  await expect(page.getByTestId('mark-paid-amount')).toHaveValue('1622.40')
  await expect(confirmed(page)).toHaveText(SHOWN)
  server.reply = 'saved'
  await submit(page).click()
  await expect(saveToast(page)).toContainText('Saved')
  expect(bodies(server).at(-1)).toMatchObject({ confirmed_due_date: BILL.day, confirmed_amount: 1500, amount: 1622.4 })
  expect(server.recorded).toHaveLength(1)
})

// ─── AC9 ────────────────────────────────────────────────────────────────────────────────────────

const LONG = 'Homeowners association dues, two parking slots and garbage collection for the second quarter, block 12'
/** The list with every state and warning a row can have, and names too long for a row. */
const everyState = (): HouseholdData => {
  const data = withDueRows(household, ['missed', 'overduePayable', 'charged', 'statementPostable', 'limitedPayable', 'oneOff', 'occurrence', 'incomeOccurrence', 'subscription', 'planReview'])
  const { due } = data
  const [spotify] = data.occurrences.filter((o) => o.plan_kind === 'subscription')
  const [charges] = due.card_charges
  const occurrences = data.occurrences.map((o) => (o.name === 'Palengke run' ? { ...o, name: `${LONG}, market`, effective_date: '2026-03-16' } : o))
  return {
    ...data,
    accounts: data.accounts.map((a) => (a.id === CARD ? { ...a, bank: 'hsbc' } : a)),
    entries: data.entries.map((e) => (e.view !== 'limited' && e.name === 'Palengke run' ? { ...e, settlement: 'autopay' } : e)),
    occurrences,
    installmentPlans: data.installmentPlans.map((p) => ({ ...p, missed: 2 })),
    due: {
      ...due,
      missed: due.missed?.map((m) => ({ ...m, count: 3, unlinked_count: 3, kind: 'installment', auto_post: 'unreviewed', can_review: true })),
      payables: due.payables.map((p) => (p.view === 'limited' ? { ...p, display_name: `${LONG}, shared` } : { ...p, name: LONG, account_name: 'Joint household account for the condo and the car' })),
      card_statements_due: due.card_statements_due?.map((c) => ({ ...c, statement_count: 3, oldest_due: '2026-02-13', overdue: true, incomplete: true })),
      card_charges: [
        {
          ...charges,
          credit: {
            account_id: CARD, currency: 'PHP', limit: 60000, as_of: TODAY, available_now: 100, available_with_planned: 100, planned_by: null, complete: true, uncounted_shared: 0, unknown_count: 0,
            opening: { balance_owed: 59900, pending_total: 0, installment_hold: 0, missed_total: 0 },
            planned_charges_total: 0, missed: [], planned_payments: [], fx: [], fx_buffer_pct: 0,
            checks: [{ source: 'budget_entry', source_id: spotify.entry_id, date: spotify.occurrence_date, occurrence_date: spotify.occurrence_date, kind: 'subscription', amount: spotify.amount, available_after: -139, available_after_without_planned: -139, status: 'at_risk', relies_on_planned: null }],
          },
        },
      ],
      upcoming_occurrences: { ...due.upcoming_occurrences!, items: occurrences.filter((o) => o.plan_kind !== 'subscription') },
    },
  }
}

/**
 * Each filter's rows. `facts`: its date, its account and Autopay. On a phone the account is its logo alone, where it has
 * one, and Autopay and the tag are in the details. Then what stands under the name, when it is due, its amount, its main
 * button and what a press opens.
 */
const EVERY_ROW: readonly { tab: DueTabName; name: string; facts: readonly string[]; logo: boolean; tag: string; amount: string; notes: string; when: string; main: string | null; opens: 'details' | 'actions' | 'review' | 'nothing' }[] = [
  {
    tab: 'due',
    name: 'HSBC Red Mastercard statement',
    facts: ['Feb 13'],
    logo: true,
    tag: '',
    amount: '₱12,480.55',
    notes: 'includes 2 earlier statements · Full leaves out 1 installment month not yet posted · May be low: some foreign charges have no exchange rate',
    when: '27 days overdue',
    main: 'Pay',
    opens: 'details',
  },
  { tab: 'due', name: 'HMO dependent add-on', facts: ['Feb 20', 'BPI Payroll'], logo: false, tag: '', amount: '', notes: '3 missed since Feb 20th, 2026 · Review to auto-post', when: '20 days overdue', main: 'Review', opens: 'details' },
  { tab: 'due', name: `${LONG}, shared`, facts: ['Mar 5', 'BDO Joint household'], logo: false, tag: '', amount: '₱640.00', notes: 'Shared item', when: '7 days overdue', main: null, opens: 'nothing' },
  { tab: 'due', name: LONG, facts: ['Mar 8', 'Joint household account for the condo and the car'], logo: false, tag: '', amount: '₱10,000.00', notes: '', when: '4 days overdue', main: 'Mark paid', opens: 'details' },
  { tab: 'due', name: 'Netflix Standard', facts: ['Mar 12', 'HSBC Red Mastercard'], logo: true, tag: '', amount: '₱549.00', notes: 'Charged', when: 'Due today', main: 'Posted', opens: 'actions' },
  { tab: 'not-posted', name: 'Lazada order, pending', facts: ['Mar 11', 'HSBC Red Mastercard'], logo: true, tag: '', amount: '₱845.00', notes: 'logged 1 day ago', when: '', main: 'Mark posted', opens: 'actions' },
  { tab: 'upcoming', name: `${LONG}, market`, facts: ['Mar 16', 'BDO Joint household', 'Autopay'], logo: false, tag: 'Household', amount: '₱1,300.00', notes: 'Not recorded · Moved from Mar 14', when: 'In 4 days', main: 'Mark paid', opens: 'details' },
  { tab: 'upcoming', name: 'Payroll', facts: ['Mar 15', 'BPI Payroll'], logo: false, tag: '', amount: '+₱41,250.00', notes: 'Not recorded', when: 'In 3 days', main: 'Mark received', opens: 'details' },
  { tab: 'subscriptions', name: 'Spotify Duo', facts: ['Apr 4', 'HSBC Red Mastercard'], logo: true, tag: '', amount: '₱239.00', notes: 'Not recorded Would exceed available credit', when: 'In 23 days', main: 'Charged', opens: 'details' },
  { tab: 'installments', name: 'Laptop, 12 months', facts: ['Mar 20', 'HSBC Red Mastercard'], logo: true, tag: '', amount: '₱2,500.00', notes: '10 of 12 left · 2 missed · Review to auto-post', when: 'In 8 days', main: 'Review', opens: 'review' },
]

/** Goes over every page of the filter on screen. */
async function eachRow(page: Page, tab: DueTabName, visit: (row: Locator) => Promise<void>): Promise<void> {
  const panel = page.getByTestId(`due-panel-${tab}`)
  const next = panel.getByRole('button', { name: 'Next', exact: true })
  for (;;) {
    const rows = panel.getByTestId('due-row')
    for (let i = 0; i < (await rows.count()); i += 1) await visit(rows.nth(i))
    if ((await next.count()) === 0 || (await next.isDisabled())) return
    await next.click()
  }
}

/** The texts of a row that its box cuts off, on either axis. */
const cutTexts = (row: Locator): Promise<string[]> =>
  row.evaluate((el) =>
    [...el.querySelectorAll<HTMLElement>('*')]
      .filter((e) => e.checkVisibility() && [...e.childNodes].some((n) => n.nodeType === Node.TEXT_NODE && n.textContent?.trim()))
      .filter((e) => {
        const box = e.closest<HTMLElement>('.truncate, .line-clamp-2')
        return box !== null && (box.scrollWidth > box.clientWidth || box.scrollHeight > box.clientHeight + 1)
      })
      .map((e) => e.innerText.trim()))

for (const width of [1440, 360] as const) {
  test(`row and details: ${width} px`, async ({ page }, testInfo) => {
    test.skip((testInfo.project.name === 'phone') !== (width === 360), 'each screen has its own size')
    await page.setViewportSize({ width, height: 900 })
    const wide = width === 1440
    const data = everyState()
    await mockHousehold(page, data)
    await addRoutes(page, [...householdDialogRoutes(data), ...dueRowRoutes(data)])
    await page.goto(DUE_URL)
    // No press opens the list.
    await expect(page.getByTestId('due-panel-due').getByTestId('due-row').first()).toBeVisible()
    await expect(page.getByTestId('due-section').locator('[aria-expanded]:not([aria-haspopup])')).toHaveCount(0)
    await page.waitForLoadState('networkidle')
    await page.evaluate(() => document.fonts.ready)

    const seen: unknown[] = []
    let cuts = 0
    for (const tab of ['due', 'not-posted', 'upcoming', 'subscriptions', 'installments'] as const) {
      await filterDue(page, tab)
      await eachRow(page, tab, async (row) => {
        const name = await row.getByTestId('due-name').innerText()
        const main = row.locator('[data-due-main]')
        const has = (await main.count()) > 0
        const label = has ? ((await main.getAttribute('aria-label')) ?? (await main.innerText())).replace(`: ${name}`, '') : null
        const notes = (await row.getByTestId('due-notes').allInnerTexts()).join('').replace(/\s+/g, ' ')
        expect(await overlaps(row), `${name}: nothing lies over anything else, or sticks out`).toEqual([])
        if (!wide && has) {
          const box = (await main.boundingBox())!
          expect(Math.min(box.width, box.height), `${name}: its button`).toBeGreaterThanOrEqual(44)
          await expect(row.getByTestId('due-more')).toHaveCount(0)
        }
        const cut = await cutTexts(row)
        cuts += cut.length
        const opener = row.locator('button[data-row-title]')
        let opens = 'nothing'
        if ((await opener.count()) > 0) {
          await opener.click()
          const dialog = page.getByRole('dialog')
          await expect(dialog).toBeVisible()
          opens = (await page.getByTestId('due-details').count()) > 0 ? 'details' : (await page.getByTestId('installment-review-title').count()) > 0 ? 'review' : 'actions'
          for (const text of cut) await expect(dialog, `${text} in full`).toContainText(text)
          // It says what the row says of its state.
          if (opens === 'details') {
            // The details say how soon on a line of their own, so their notes leave the count of days out.
            expect((await dialog.getByTestId('due-notes').allInnerTexts()).join('').replace(/\s+/g, ' ')).toBe(notes.replace(/^\d+ days? overdue(?: · )?/, ''))
            // What a phone's row leaves to them.
            const { facts, tag } = EVERY_ROW.find((of) => of.tab === tab && of.name === name)!
            if (facts[1]) await expect(dialog.locator('[data-fact="Account"]')).toContainText(facts[1])
            if (tag) await expect(dialog.locator('[data-fact="Tags"]')).toContainText(tag)
            if (facts.includes('Autopay')) await expect(dialog.locator('[data-fact="Settled by"]')).toContainText(/auto-?pay/i)
          }
          await page.keyboard.press('Escape')
          await expect(dialog).toHaveCount(0)
        } else expect(cut, `${name}: nothing opens, so nothing is cut`).toEqual([])
        const facts = (await row.getByTestId('due-facts').innerText()).split('·').map((text) => text.trim()).filter((text) => text !== '')
        const read = async (id: string) => ((await row.getByTestId(id).count()) > 0 ? (await row.getByTestId(id).innerText()).trim() : '')
        await expect(row.getByTestId('due-tile').locator('svg'), `${name}: its tile`).toHaveCount(1)
        seen.push({ tab, name, facts, logo: (await row.getByTestId('due-facts').locator('svg, img').count()) > 0, tag: await read('due-tag'), amount: await read('due-amount'), notes, when: wide ? await row.getByTestId('due-when').innerText() : null, main: label, opens })
      })
    }
    // An overdue row says it once: by its count, which a phone has in the notes (STU-1032).
    const counted = (row: (typeof EVERY_ROW)[number]): string => (row.when.endsWith('overdue') ? [row.when, row.notes].filter(Boolean).join(' · ') : row.notes)
    const onPhone = (row: (typeof EVERY_ROW)[number]) => ({ ...row, notes: counted(row), facts: row.facts.filter((text, i) => text !== 'Autopay' && !(row.logo && i === 1)), tag: '', when: null })
    expect(seen).toEqual(wide ? EVERY_ROW : EVERY_ROW.map(onPhone))
    // A wide row has room for two lines of the longest name here.
    if (!wide) expect(cuts, 'a long name was cut').toBeGreaterThan(0)
  })
}

/** The household's due list with only `parts`, each held payment of which has a name of three lines or more at 360 px. */
const longHeld = (parts: Parameters<typeof withDueRows>[1]): HouseholdData => {
  const data = withDueRows(household, parts)
  const { unposted } = data.due
  if (!unposted) throw new Error('no held payments')
  const ids = new Set(unposted.items.map((t) => t.id))
  const named = (t: (typeof data.transactions)[number]) => (ids.has(t.id) ? { ...t, description: `${LONG}, ${t.id}` } : t)
  return { ...data, transactions: data.transactions.map(named), due: { ...data.due, unposted: { ...unposted, items: unposted.items.map(named) } } }
}

async function openLongHeld(page: Page, data: HouseholdData): Promise<ApiMock> {
  const api = await mockHousehold(page, data)
  await addRoutes(page, [...householdDialogRoutes(data), ...householdSaveRoutes(data), ...dueRowRoutes(data)])
  await page.setViewportSize({ width: 360, height: 900 })
  await page.goto(DUE_URL)
  await expect(page.getByTestId('due-panel-due')).toBeVisible()
  await page.waitForLoadState('networkidle')
  await page.evaluate(() => document.fonts.ready)
  return api
}
const lines = (name: Locator): Promise<number> => name.evaluate((el) => Math.round(el.getBoundingClientRect().height / parseFloat(getComputedStyle(el).lineHeight)))

test('row and details: a held payment that opens nothing is shown in full', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'phone', 'a wide row has room for its name')
  const api = await openLongHeld(page, longHeld(['tiedReadOnly', 'oneOffReadOnly', 'transferLocked', 'oneOff']))
  const seen: { tab: string; id: string; opens: boolean; cut: boolean; long: boolean }[] = []
  for (const tab of ['due', 'not-posted'] as const) {
    await filterDue(page, tab)
    // Its row can say whether it opens once the account has been looked for.
    if (tab === 'not-posted') await expect.poll(() => api.count('GET', '/accounts/98')).toBeGreaterThan(0)
    await page.waitForLoadState('networkidle')
    await eachRow(page, tab, async (row) => {
      const name = row.getByTestId('due-name')
      seen.push({ tab, id: (await name.innerText()).replace(`${LONG}, `, ''), opens: (await row.locator('button[data-row-title]').count()) > 0, cut: (await cutTexts(row)).length > 0, long: (await lines(name)) > 2 })
    })
  }
  expect(seen).toEqual([
    { tab: 'due', id: '98102', opens: false, cut: false, long: true },
    { tab: 'not-posted', id: '98123', opens: false, cut: false, long: true },
    { tab: 'not-posted', id: '98111', opens: true, cut: true, long: false },
    { tab: 'not-posted', id: '98112', opens: false, cut: false, long: true },
  ])
})

test('row and details: a cut name stays as it is while its payment is on its way', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'phone', 'a wide row has room for its name')
  await openLongHeld(page, longHeld(['oneOff', 'postOnly']))
  await filterDue(page, 'not-posted')
  const rows = page.getByTestId('due-panel-not-posted').getByTestId('due-row')
  await expect(rows).toHaveCount(2)
  const paid = rows.filter({ hasText: '98114' })
  for (const row of await rows.all()) expect(await cutTexts(row)).toHaveLength(1)
  // Every height either row has from here on.
  await rows.evaluateAll((all) => {
    const heights: Record<string, number[]> = {}
    Object.assign(window, { __heights: heights })
    const observer = new ResizeObserver((changes) => {
      for (const { target } of changes) (heights[target.textContent!.match(/981\d\d/)![0]] ??= []).push(target.getBoundingClientRect().height)
    })
    for (const row of all) observer.observe(row)
  })
  let release = (): void => undefined
  const held = new Promise<void>((resolve) => { release = resolve })
  await page.route(/\/api\/v1\/transactions\/98114/, async (route) => {
    await held
    await route.fallback()
  })
  await paid.getByTestId('due-mark-posted').click()
  await expect(paid).toHaveAttribute('data-save', 'saving')
  await expect(paid.locator('button[data-row-title]')).toHaveCount(0)
  expect(await cutTexts(paid)).toHaveLength(1)
  // Saved, and the list read again: each opens as before.
  release()
  await expect(paid).not.toHaveAttribute('data-save')
  await expect(rows.locator('button[data-row-title]')).toHaveCount(2)
  const heights = await page.evaluate(() => (window as unknown as { __heights: Record<string, number[]> }).__heights)
  expect(Object.keys(heights)).toHaveLength(2)
  for (const [id, seen] of Object.entries(heights)) expect(new Set(seen).size, `${id}: ${seen.join(', ')}`).toBe(1)
})

/** The parts of a row that lie over another or stick out of it. */
const overlaps = (row: Locator): Promise<string[]> =>
  row.evaluate((el) => {
    const parts = [...el.querySelectorAll<HTMLElement>('[data-testid="due-tile"], [data-testid="due-name"], [data-testid="due-facts"], [data-testid="due-notes"], [data-testid="due-tag"], [data-testid="due-when"], [data-testid="due-amount"], [data-due-main], [data-testid="due-more"]')]
      .filter((e) => e.checkVisibility() && (e.innerText.trim() || e.querySelector('svg')))
      .map((e) => ({ name: e.dataset.testid ?? '', box: e.getBoundingClientRect() }))
    const own = el.getBoundingClientRect()
    const out = parts.filter(({ box }) => box.left < own.left - 0.5 || box.right > own.right + 0.5 || box.top < own.top - 0.5 || box.bottom > own.bottom + 0.5).map((p) => `${p.name} sticks out`)
    const over = parts.flatMap((a, i) => parts.slice(i + 1).filter((b) => a.box.left < b.box.right - 0.5 && b.box.left < a.box.right - 0.5 && a.box.top < b.box.bottom - 0.5 && b.box.top < a.box.bottom - 0.5).map((b) => `${a.name} over ${b.name}`))
    return [...out, ...over]
  })

// ─── AC12 ───────────────────────────────────────────────────────────────────────────────────────

/** Notes what each row's main button and each toast says, as it changes. Before the page loads. */
async function recordDue(page: Page): Promise<void> {
  await recordMotion(page)
  await recordWords(page)
  await page.addInitScript(() => {
    const { __said: said } = window as unknown as { __said: string[] }
    const last = new WeakMap<Element, string>()
    new MutationObserver(() => {
      for (const button of document.querySelectorAll<HTMLElement>('[data-due-main]')) {
        const words = button.getAttribute('aria-label') ?? button.innerText.trim()
        const before = last.get(button)
        last.set(button, words)
        if (words !== before && before !== undefined) said.push(`row: ${words}`)
      }
    }).observe(document, { childList: true, subtree: true, characterData: true, attributes: true })
  })
}
const pulses = async (page: Page): Promise<string[]> =>
  (await moved(page)).flatMap((m) => (m.what === 'move' && (m.piece === 'check' || m.piece === 'button') ? [`${m.piece} ${m.ms}ms`] : []))
/** What was said until it has said `until`, by who said it. */
async function saidBy(page: Page, until: string): Promise<Record<string, string[]>> {
  const said: string[] = []
  await expect.poll(async () => said.push(...(await words(page))) && said).toContain(until)
  const by: Record<string, string[]> = {}
  for (const line of said) {
    const [who, what] = line.split(': ')
    if (what !== undefined) (by[who] ??= []).push(what)
  }
  return by
}

/** Opens the list on `tab` with a clock to stop, and everything said and moved on record. */
async function openToPay(page: Page, books: Parameters<typeof payServer>[1], tab: DueTabName = 'due'): Promise<PayServer> {
  await recordDue(page)
  await countDueAnswers(page)
  const server = await payServer(page, books)
  await page.clock.install({ time: HOUSEHOLD_NOW })
  await openDue(page, tab)
  return server
}
/** Call it before the page opens: it counts the answers with the due list that the page has read to their end. */
async function countDueAnswers(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const counted = window as unknown as { __dueRead: number }
    counted.__dueRead = 0
    const { fetch } = window
    window.fetch = async (...asked) => {
      const answer = await fetch(...asked)
      if (new URL(answer.url).pathname.endsWith('/dashboard/due')) void answer.clone().text().then(() => (counted.__dueRead += 1))
      return answer
    }
  })
}
/** Waits until the page has every answer with the due list that was asked for, one after `before` at least. */
async function dueAnswered(page: Page, server: PayServer, before: number): Promise<void> {
  await expect.poll(server.dueReads, 'the list was read again').toBeGreaterThan(before)
  await expect.poll(async () => server.dueReads() - (await page.evaluate(() => (window as unknown as { __dueRead: number }).__dueRead))).toBe(0)
}
/** Stops the clock and presses `button` in the open form, the reply held. What it returns lets that go. */
async function pressHeld(page: Page, server: PayServer, button: Locator, reply: PayServer['reply'] = 'saved'): Promise<() => Promise<void>> {
  await page.waitForLoadState('networkidle')
  await stopClock(page)
  await endMoves(page)
  await words(page)
  await pulses(page)
  server.reply = reply
  const answer = server.hold()
  const tries = server.tries.length
  await button.click()
  await expect.poll(() => server.tries.length).toBe(tries + 1)
  await expect(page.getByRole('dialog')).toHaveCount(0)
  return answer
}
/** The next frame, by the page's clock: what was read is drawn with it. */
const FRAME = 20
/** Waits until the list has been read again and is on the page, but for what waits longer than that frame. */
async function listRead(page: Page, server: PayServer, before: number): Promise<void> {
  // The page has it, not only the server's side: an answer on its way when the frame is drawn would wait for ever.
  await dueAnswered(page, server, before)
  await page.clock.runFor(FRAME)
}
/** Up to a millisecond before the pulse's 480 are over, after `listRead`. */
const almost = (page: Page): Promise<void> => page.clock.runFor(479 - FRAME)

const RENT = { name: 'Rent', amount: 1500 }
const rent = (days = [{ day: BILL.day }, { day: '2026-04-10' }]) => ({ entry: entryOf(RENT.name, RENT.amount, BILL.day), days })

test('paid pulse: from the press to the row that goes', async ({ page }) => {
  const server = await openToPay(page, { held: [], debts: [statement()], entries: [rent()] })
  const row = dueRow(page, 'due', RENT.name)
  const button = row.locator('[data-due-main]')
  const phone = onPhone(page)
  await expect(button).toHaveAccessibleName(phone ? 'Mark paid: Rent' : 'Mark paid')
  await expect.poll(() => dueCount(page, 'due')).toContain('2')
  await expect(page.getByTestId('to-pay-total')).toHaveText('₱5,700.00')
  await openChange(page, 'due', RENT.name)
  const answer = await pressHeld(page, server, submit(page))

  await expect(button).toHaveAccessibleName('Saving…')
  await expect(button.getByTestId('spinner')).toHaveCount(phone ? 1 : 0)
  await page.clock.runFor(5_000)
  expect(await pulses(page), 'nothing before the reply').toEqual([])
  expect((await words(page)).filter((said) => /Paid|Saved/.test(said)), 'nor a word of it').toEqual([])
  await expect(page.locator('body')).not.toContainText(/\bPaid\b/)
  await expect(row.locator('button[data-row-title]'), 'the row takes no press').toHaveCount(0)
  await button.click({ force: true })
  await expect(page.getByRole('dialog')).toHaveCount(0)

  const reads = server.dueReads()
  await answer()
  await expect(button).toHaveAccessibleName('Paid')
  await expect(button.locator('[data-icon="check"]')).toBeVisible()
  await listRead(page, server, reads)
  expect(await saidBy(page, 'toast: Saved')).toEqual({ row: ['Paid'], toast: ['Saved'] })
  expect(await pulses(page), 'one, on the row').toEqual(['button 480ms'])
  // What the list adds up to is new already.
  await expect.poll(() => dueCount(page, 'due')).toContain('1')
  await expect(page.getByTestId('to-pay-total')).toHaveText('₱4,200.00')
  await almost(page)
  await expect(row).toHaveCount(1)
  await expect(button).toHaveAccessibleName('Paid')
  await page.clock.runFor(1)
  await expect(row).toHaveCount(0)
  await expect(dueRow(page, 'due', CARD_NAME)).toHaveCount(1)
  await page.clock.runFor(10_000)
  expect(await pulses(page)).toEqual([])
  expect(server.recorded).toEqual([{ what: RENT.name, amount: RENT.amount }])
})

const music = () => later(entryOf('Music', 239, '2026-03-20', { account_id: CARD, kind: 'subscription' }))
/** Each button of a row, and what the row says once it has recorded something. */
const SAID: readonly { button: string; books: Parameters<typeof payServer>[1]; tab: DueTabName; name: string; open: string; press: (page: Page) => Locator; says: string }[] = [
  { button: 'Mark received', books: { held: [], debts: [], entries: [later(entryOf('Side gig', 5000, '2026-03-20', { entry_type: 'income', kind: null }))] }, tab: 'upcoming', name: 'Side gig', open: 'upcoming-mark-received', press: submit, says: 'Received' },
  { button: 'Posted', books: { held: [], debts: [], entries: [music()] }, tab: 'subscriptions', name: 'Music', open: 'upcoming-posted', press: submit, says: 'Posted' },
  { button: 'Charged', books: { held: [], debts: [], entries: [music()] }, tab: 'subscriptions', name: 'Music', open: 'upcoming-charged', press: (page) => page.getByTestId('mark-paid-charged'), says: 'Charged' },
]
for (const c of SAID) {
  test(`paid pulse: ${c.button} says ${c.says}`, async ({ page }) => {
    const server = await openToPay(page, c.books, c.tab)
    await openRecord(page, c.tab, c.name, c.open)
    const answer = await pressHeld(page, server, c.press(page))
    await expect(dueRow(page, c.tab, c.name).locator('[data-due-main]')).toHaveAccessibleName('Saving…')
    await answer()
    await expect(dueRow(page, c.tab, c.name).locator('[data-due-main]')).toHaveAccessibleName(c.says)
    expect(await pulses(page)).toEqual(['button 480ms'])
  })
}

test('paid pulse: a held payment says Posted', async ({ page }) => {
  const server = await openToPay(page, { entries: [], debts: [], held: [heldOf(9301, '2026-03-08', 'Dentist', 1500)] }, 'not-posted')
  const button = dueRow(page, 'not-posted', 'Dentist').locator('[data-due-main]')
  await button.click()
  await expect(postingAmount(page)).toBeVisible()
  const answer = await pressHeld(page, server, actions(page).getByRole('button', { name: 'Save posted amount' }))
  await expect(button).toHaveAccessibleName('Saving…')
  const reads = server.dueReads()
  await answer()
  await expect(button).toHaveAccessibleName('Posted')
  await listRead(page, server, reads)
  expect(await pulses(page)).toEqual(['button 480ms'])
  await almost(page)
  await expect(button).toHaveCount(1)
  await page.clock.runFor(1)
  await expect(button).toHaveCount(0)
})

test('paid pulse: part of a card leaves what is still owed', async ({ page }) => {
  const server = await openToPay(page, { held: [], debts: [statement()], entries: [] })
  const row = dueRow(page, 'due', CARD_NAME)
  const button = row.locator('[data-due-main]')
  await openPay(page)
  await page.getByTestId('card-pay-amount').fill('1000')
  const answer = await pressHeld(page, server, page.getByTestId('card-pay-submit'))
  const reads = server.dueReads()
  await answer()
  await expect(button).toHaveAccessibleName('Paid')
  await listRead(page, server, reads)
  await expect(page.getByTestId('to-pay-total'), 'the total does not wait').toHaveText('₱3,200.00')
  await almost(page)
  await expect(row.getByTestId('due-amount')).toHaveText('₱4,200.00')
  await expect(button).toHaveAccessibleName('Paid')
  await page.clock.runFor(1)
  await expect(row.getByTestId('due-amount')).toHaveText('₱3,200.00')
  await expect(button).toHaveAccessibleName(onPhone(page) ? `Pay: ${CARD_NAME} statement` : 'Pay')
  await expect(button).toBeEnabled()
  expect(await pulses(page)).toEqual(['button 480ms'])
})

test('paid pulse: one of two missed dates leaves the other', async ({ page }) => {
  const server = await openToPay(page, { held: [], debts: [], entries: [{ ...rent([{ day: '2026-02-10' }, { day: BILL.day }]), missed: true }] })
  const row = dueRow(page, 'due', RENT.name)
  const button = row.locator('[data-due-main]')
  await expect(row.getByTestId('due-missed-text')).toHaveText('2 missed since Feb 10th, 2026')
  await openRecord(page, 'due', RENT.name)
  const answer = await pressHeld(page, server, submit(page))
  const reads = server.dueReads()
  await answer()
  await expect(button).toHaveAccessibleName('Paid')
  await listRead(page, server, reads)
  await almost(page)
  await expect(row.getByTestId('due-missed-text')).toHaveText('2 missed since Feb 10th, 2026')
  await page.clock.runFor(1)
  await expect(row.getByTestId('due-missed-text')).toHaveText('1 missed since Mar 10th, 2026')
  await expect(button).toHaveAccessibleName(onPhone(page) ? 'Mark paid: Rent' : 'Mark paid')
  await expect(button).toBeEnabled()
  expect(await pulses(page)).toEqual(['button 480ms'])
})

/** Rent with missed dates; with `last`, the row's data has each of them. */
const missedRent = (days: string[], last?: number) => ({ ...rent([...days, '2026-04-10'].map((day) => ({ day }))), missed: true, ...(last === undefined ? {} : { last }) })

for (const [which, days, picked, left] of [
  ['a later date while an older one is missed', ['2026-02-10'], '2026-04-10', '1 missed since Feb 10th, 2026'],
  ['the newer of two missed dates', ['2026-02-10', BILL.day], BILL.day, '1 missed since Feb 10th, 2026'],
] as const) {
  test(`paid pulse: ${which} is said on the message, never on the row still owed`, async ({ page }) => {
    const server = await openToPay(page, { held: [], debts: [], entries: [missedRent([...days])] })
    const row = dueRow(page, 'due', RENT.name)
    await openRecord(page, 'due', RENT.name)
    await chooseIn(occurrenceList(page), picked)
    const answer = await pressHeld(page, server, submit(page))
    await expect(saveToast(page).getByTestId('save-toast-state')).toHaveText('Saving…')
    const reads = server.dueReads()
    await answer()
    await expect(saveToast(page).getByTestId('save-toast-state')).toHaveText('Saved')
    await listRead(page, server, reads)
    // Nothing waits for a word on the row: the new list is there with the next frame.
    await expect(row.getByTestId('due-missed-text')).toHaveText(left)
    const said = await saidBy(page, 'toast: Saved')
    expect((said.row ?? []).filter((what) => !/^Mark paid/.test(what)), 'the row says nothing of it').toEqual([])
    expect(await pulses(page)).toEqual(['check 480ms'])
    expect(server.recorded).toEqual([{ what: RENT.name, amount: RENT.amount }])
  })
}

test('paid pulse: the newer of two missed dates is on the row that is known to have it', async ({ page }) => {
  const server = await openToPay(page, { held: [], debts: [], entries: [missedRent(['2026-02-10', BILL.day], 480)] })
  const row = dueRow(page, 'due', RENT.name)
  await openRecord(page, 'due', RENT.name)
  await chooseIn(occurrenceList(page), BILL.day)
  const answer = await pressHeld(page, server, submit(page))
  const reads = server.dueReads()
  await answer()
  await expect(row.locator('[data-due-main]')).toHaveAccessibleName('Paid')
  await listRead(page, server, reads)
  await almost(page)
  await page.clock.runFor(1)
  await expect(row.getByTestId('due-missed-text')).toHaveText('1 missed since Feb 10th, 2026')
  expect(await pulses(page)).toEqual(['button 480ms'])
})

test('paid pulse: two answers 400 ms apart, each with its word and one pulse', async ({ page }) => {
  const water = { entry: entryOf('Water', 700, BILL.day), days: [{ day: BILL.day }] }
  const server = await openToPay(page, { held: [], debts: [], entries: [rent(), water] })
  const button = (name: string) => dueRow(page, 'due', name).locator('[data-due-main]')
  await openChange(page, 'due', RENT.name)
  const first = server.hold()
  await submit(page).click()
  await expect.poll(() => server.tries.length).toBe(1)
  await openChange(page, 'due', 'Water')
  await stopClock(page)
  await endMoves(page)
  await words(page)
  await pulses(page)
  const second = server.hold()
  await submit(page).click()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(button('Water')).toHaveAccessibleName('Saving…')
  const reads = server.dueReads()
  await first()
  await expect(button(RENT.name)).toHaveAccessibleName('Paid')
  await expect.poll(() => server.tries.length).toBe(2)
  await page.clock.runFor(400)
  await expect(button('Water')).toHaveAccessibleName('Saving…')
  await second()
  await expect(button('Water')).toHaveAccessibleName('Paid')
  await listRead(page, server, reads)
  // 480 ms after the first answer, and up to the last millisecond of the second one's.
  await almost(page)
  await expect(button(RENT.name)).toHaveAccessibleName('Paid')
  await expect(button('Water')).toHaveAccessibleName('Paid')
  await page.clock.runFor(1)
  await expect(button(RENT.name)).toHaveCount(0)
  await expect(button('Water')).toHaveCount(0)
  await page.clock.runFor(5_000)
  expect(await pulses(page), 'one for each').toEqual(['button 480ms', 'button 480ms'])
})

test('row and details: what each missed date costs', async ({ page }) => {
  const books = { held: [], debts: [], entries: [missedRent(['2026-02-10', BILL.day])] }
  const course = { ...rent([{ day: '2026-02-05' }, { day: '2026-03-05' }]), entry: entryOf('Course', 500, '2026-02-05', { end_mode: 'after_occurrences', max_occurrences: 2, final_amount: 480 }), missed: true, last: 480 }
  await payServer(page, { ...books, entries: [...books.entries, course] })
  await openDue(page, 'due')
  const amount = async (name: string): Promise<string> => {
    await dueRow(page, 'due', name).locator('button[data-row-title]').click()
    const dialog = page.getByTestId('due-details')
    const text = await dialog.locator('[data-fact="Amount"] dd').innerText()
    await page.keyboard.press('Escape')
    await expect(dialog).toHaveCount(0)
    return text
  }
  expect(await amount('Course')).toBe('₱500.00 for Feb 5, ₱480.00 for Mar 5')
  // The server doesn't list the missed dates of an entry with no last payment: the entry's own amount.
  expect(await amount(RENT.name)).toBe('₱1,500.00 for each date')
  // 500 + 480 + 2 x 1,500.
  await expect(page.getByTestId('to-pay-total')).toHaveText('₱3,980.00')
})

/** Every choice in the open details, and whether it can be pressed. */
const choicesIn = (page: Page): Promise<Record<string, boolean>> =>
  page.getByTestId('due-details-actions').getByRole('button').evaluateAll((all) => Object.fromEntries(all.map((el) => [(el as HTMLElement).innerText, !(el as HTMLButtonElement).disabled])))
const dueIn = (page: Page): Promise<string> => page.getByTestId('due-details').locator('[data-fact="Due"] dd').innerText()
/** The page takes the focus, which has the due list read again. */
const comeBack = (page: Page): Promise<void> => page.evaluate(() => void window.dispatchEvent(new Event('focus')))
const [ON, OFF] = [true, false] as const
const PAYS = { 'Mark paid': ON, 'Change amount or account': ON, 'Change date': ON }
const PAYS_NO_MORE = { 'Mark paid': OFF, 'Change amount or account': OFF, 'Change date': OFF }
const REST = { 'Edit recurring entry': ON, 'View account': ON }
const GYM = { name: 'Gym', day: '2026-03-20' }
const listedBooks = () => ({ held: [], debts: [statement()], entries: [rent(), { entry: entryOf(GYM.name, 800, GYM.day), days: [{ day: GYM.day }, { day: '2026-04-20' }] }, { ...missedRent(['2026-02-10', '2026-02-20']), entry: entryOf('Water', 700, '2026-02-10') }] })
type Row = 'Rent' | 'Gym' | 'Water' | typeof CARD_NAME

/** What comes with the next read of the list while a row's details are open. */
const WHILE_OPEN: { name: string; row: Row; beside: string; tab?: DueTabName; change: (books: PayServer['books']) => void; away?: true; /** What shows that the page has the new list, for a row that stays. */ shows?: (row: Locator) => Promise<void>; due: string; choices: Record<string, boolean> }[] = [
  { name: 'the row has gone', row: 'Rent', beside: 'Water', change: ({ entries }) => void (entries[0].days[0].paid = true), away: true, due: 'Mar 10th, 2026', choices: { ...PAYS_NO_MORE, ...REST } },
  { name: 'the row may not be paid', row: 'Rent', beside: 'Water', change: ({ entries }) => void (entries[0].readOnly = true), shows: (row) => expect(row.locator('[data-due-main]')).toHaveCount(0), due: 'Mar 10th, 2026', choices: REST },
  { name: 'the row is for another date', row: 'Water', beside: 'Rent', change: ({ entries }) => void (entries[2].days[0].paid = true), shows: (row) => expect(row.getByTestId('due-missed-text')).toHaveText('1 missed since Feb 20th, 2026'), due: 'Feb 20th, 2026', choices: { ...PAYS, ...REST } },
  {
    name: 'the row is on another page',
    row: 'Rent',
    beside: 'Aa',
    change: ({ entries }) => void entries.push(...['Aa', 'Bb', 'Cc'].map((name) => ({ entry: entryOf(name, 100, '2026-03-01'), days: [{ day: '2026-03-01' }] }))),
    away: true,
    due: 'Mar 10th, 2026',
    choices: { ...PAYS, ...REST },
  },
  { name: 'the upcoming row has gone', row: 'Gym', beside: 'Rent', tab: 'upcoming', change: ({ entries }) => void (entries[1].days[0].paid = true), away: true, due: 'Mar 20th, 2026', choices: { ...PAYS_NO_MORE, ...REST } },
  { name: 'the card has been paid', row: CARD_NAME, beside: 'Rent', change: ({ debts }) => void (debts[0].items = []), away: true, due: 'Mar 13th, 2026', choices: { Pay: OFF, 'View account': ON } },
]
for (const c of WHILE_OPEN)
  test(`row and details: open while the list is read again, and ${c.name}`, async ({ page }) => {
    const server = await payServer(page, listedBooks())
    const tab = c.tab ?? 'due'
    await openDue(page, tab)
    const row = dueRow(page, tab, c.row)
    await openDetails(row)
    c.change(server.books)
    const reads = server.dueReads()
    await comeBack(page)
    await expect.poll(server.dueReads).toBeGreaterThan(reads)
    // The request is counted before the page has the answer, or even shows that it is reading.
    await expect(row).toHaveCount(c.away ? 0 : 1)
    await c.shows?.(row)
    // Another row can be paid again, so the list is there.
    await expect(dueRow(page, tab, c.beside).locator('[data-due-main]')).toBeEnabled()
    expect(await choicesIn(page)).toEqual(c.choices)
    expect(await dueIn(page), 'what it says stays to be read').toBe(c.due)
    if (c.choices['Mark paid'] ?? false) {
      await page.getByTestId('due-details').getByRole('button', { name: 'Change amount or account', exact: true }).click()
      await endDoublePress(page)
      const day = c.row === 'Water' ? '2026-02-20' : BILL.day
      await submit(page).click()
      await expect.poll(() => bodies(server)).toMatchObject([{ occurrence_date: wire(day), confirmed_due_date: day }])
      return
    }
    await page.keyboard.press('Escape')
    await expect(page.getByTestId('due-details')).toHaveCount(0)
    expect(server.tries).toEqual([])
  })

test('row and details: open while the list is read again, and its own work is under way', async ({ page }) => {
  const server = await payServer(page, { held: [], entries: [], debts: [statement({ postable: 300 })] })
  await openDue(page)
  await openDetails(dueRow(page, 'due', CARD_NAME))
  const release = server.hold()
  const post = actionInside(page, 'due-unposted-post')
  await post.click()
  await expect(post).toHaveText('Posting…', { useInnerText: true })
  // The months are posted by someone else meanwhile, so the row has nothing left to post.
  delete server.books.debts[0].postable
  const reads = server.dueReads()
  await comeBack(page)
  await expect.poll(server.dueReads).toBeGreaterThan(reads)
  await expect(dueRow(page, 'due', CARD_NAME).getByTestId('due-unposted-note')).toHaveCount(0)
  await expect(post, 'it still says what it is doing').toHaveText('Posting…', { useInnerText: true })
  await release()
  await expect(page.getByTestId('due-details')).toHaveCount(0)
})

test('row and details: an entry in the list below that is paused while its details are open', async ({ page }) => {
  const server = await payServer(page, listedBooks())
  await openDue(page)
  await openChange(page, 'due', RENT.name)
  const release = server.hold()
  await submit(page).click()
  await expect.poll(() => server.tries.length).toBe(1)
  await openDetails(entryRow(page, GYM.name))
  await expect.poll(async () => (await choicesIn(page))['Mark paid']).toBe(ON)
  // The entries are read again once the payment is recorded.
  server.books.entries[1].entry.is_active = false
  await release()
  await expect.poll(async () => Object.keys(await choicesIn(page))).toEqual(['Edit recurring entry', 'View account'])
  expect(server.tries).toHaveLength(1)
})

test('paid pulse: from another tab it is on the message', async ({ page }) => {
  const server = await openToPay(page, { held: [], debts: [], entries: [rent()] })
  await openChange(page, 'due', RENT.name)
  const answer = await pressHeld(page, server, submit(page))
  await tabButton(page, 'Budgets').click()
  await expect(page.getByTestId('due-section')).toHaveCount(0)
  await answer()
  await expect(saveToast(page).getByTestId('save-toast-state')).toHaveText('Saved')
  expect(await pulses(page)).toEqual(['check 480ms'])
  // Back on the list there is no row of it, and no second pulse.
  await tabButton(page, 'Recurring').click()
  await expect(page.getByTestId('due-panel-due')).toBeVisible()
  await page.waitForLoadState('networkidle')
  await expect(dueRow(page, 'due', RENT.name)).toHaveCount(0)
  expect(await pulses(page)).toEqual([])
})

for (const [how, reply, state] of [
  ['a refusal', 'refused', 'Not saved'],
  ['no answer', 'dropped', 'Not confirmed'],
] as const) {
  test(`paid pulse: ${how} has none`, async ({ page }) => {
    const server = await openToPay(page, { held: [], debts: [], entries: [rent()] })
    const button = dueRow(page, 'due', RENT.name).locator('[data-due-main]')
    await openChange(page, 'due', RENT.name)
    const answer = await pressHeld(page, server, submit(page), reply)
    await answer()
    await expect(saveToast(page).getByTestId('save-toast-state')).toHaveText(state)
    await expect(button).toHaveAccessibleName(onPhone(page) ? 'Mark paid: Rent' : 'Mark paid')
    await page.clock.runFor(2_000)
    expect(await pulses(page)).toEqual([])
    expect((await words(page)).filter((said) => /Paid/.test(said))).toEqual([])
    expect(server.recorded).toEqual([])
  })
}

test('paid pulse: Already paid says so in the same place for the same time, without one', async ({ page }) => {
  const server = await openToPay(page, { held: [], debts: [], entries: [rent()] })
  const button = dueRow(page, 'due', RENT.name).locator('[data-due-main]')
  await openChange(page, 'due', RENT.name)
  server.books.entries[0].days[0].paid = true
  const answer = await pressHeld(page, server, submit(page))
  const reads = server.dueReads()
  await answer()
  await expect(button).toHaveAccessibleName('Already paid')
  await listRead(page, server, reads)
  await almost(page)
  await expect(button).toHaveAccessibleName('Already paid')
  await page.clock.runFor(1)
  await expect(button).toHaveCount(0)
  expect(await pulses(page)).toEqual([])
  expect(server.recorded).toEqual([])
})

for (const cause of ['the setting', 'the device'] as const) {
  test(`paid pulse: animations off by ${cause}`, async ({ page }) => {
    if (cause === 'the device') await page.emulateMedia({ reducedMotion: 'reduce' })
    else await page.addInitScript(() => localStorage.setItem('studiosc-animations', 'off'))
    const server = await openToPay(page, { held: [], debts: [], entries: [rent()] })
    await openChange(page, 'due', RENT.name)
    const answer = await pressHeld(page, server, submit(page))
    const reads = server.dueReads()
    await answer()
    // Nothing but the frame the list is drawn in, and the row has gone.
    await listRead(page, server, reads)
    await expect(dueRow(page, 'due', RENT.name)).toHaveCount(0)
    expect(await saidBy(page, 'toast: Saved'), 'the same words').toEqual({ row: ['Saving…', 'Paid'], toast: ['Saving…', 'Saved'] })
    expect((await moved(page)).filter((m) => m.what === 'move' || m.ms > 1)).toEqual([])
  })
}
