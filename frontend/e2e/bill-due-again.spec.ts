// STU-1043: a payment that is deleted, or whose link to its bill is taken off, gives the bill its date back. The toast
// says so, and every page shows the new next date without a reload. The API is faked in the browser with the shared
// household fixture and two bills, paid ahead of time: Water's payment is still held, so Plans lists it, and Power's is
// posted, so Activity does. Every figure is made up.
import { expect, test } from '@playwright/test'
import type { Locator, Page } from '@playwright/test'
import type { BillDueAgainReply, BudgetEntry, CashflowTimeline, DashboardDue, DashboardSnapshot, FullBudgetEntry, FullTransaction, LimitedTransaction, PaginatedResponse, ScheduledList, SharedFullBudgetEntry, SharedFullTransaction, Transaction, UpcomingOccurrence } from '@tally-trace/shared'
import { openFromList } from './support/accountPage'
import { rowById } from './support/activity'
import { entryForm, openMore, saveButton } from './support/entryForm'
import { budgetEntriesFor, household, householdDialogRoutes, mockHousehold, ofAccount, scheduledFor, transactionsFor, withNothingDue } from './support/fixtures/household'
import type { HouseholdData } from './support/fixtures/household'
import { timelineRoute } from './support/forecast'
import { dueOnHome, payableOf } from './support/homeDue'
import { addRoutes, queryRoute } from './support/mockApi'
import { entryOf, heldOf } from './support/payments'
import { saveServer, saveToast } from './support/saves'
import type { SaveServer } from './support/saves'
import { chooseIn } from './support/select'
import { detailsWindow, entryRow, expandDue, filterDue, pastDouble, pressAtOnce } from './support/transactions'

const READY_MS = 15_000
const ACCOUNT = 'BPI Payroll'
/** The date that was paid, and the one that the bill moved on to. */
const [PAID, NEXT] = ['2026-03-20', '2026-04-20'] as const

interface Bill {
  entry: FullBudgetEntry
  /** The payment of `PAID`, and an older one that stays, whose form on the account page says the bill's next date. */
  payment: FullTransaction
  older: FullTransaction
  autopayOff: boolean
}
const billOf = (name: string, amount: number, id: number, posted: boolean, autopayOff: boolean): Bill => {
  const entry = entryOf(name, amount, NEXT)
  const linked = { budget_entry_id: entry.id, is_recurring: true }
  return {
    entry,
    // Plans lists a bill's held payment from the day after its own.
    payment: heldOf(id, '2026-03-11', `${name} for March`, amount, { ...linked, is_posted: posted }),
    older: heldOf(id + 1, '2026-02-20', `${name} for February`, amount, { ...linked, is_posted: true }),
    autopayOff,
  }
}

interface Bills {
  water: Bill
  power: Bill
}

/**
 * How the reader sees Water. `mine`: they made the bill and its payments. `theirs`: Jun made them, on an account that both
 * can edit. `unshared`: the reader made them, and the held payment is on an account that is no longer shared with them. Only
 * a payment that is `mine` names its bill.
 */
type Seen = 'mine' | 'theirs' | 'unshared'
const theirsOf = (own: FullTransaction): SharedFullTransaction => {
  const row = { ...own }
  delete row.category_id
  delete row.budget_entry_id
  return { ...row, view: 'shared_full', created_by: 'Jun R.', category_name: null }
}
const theirBill = (own: FullBudgetEntry): SharedFullBudgetEntry => {
  const entry = { ...own }
  delete entry.category_id
  return { ...entry, view: 'shared_full', created_by: 'Jun R.', category_name: null }
}
const unsharedOf = (own: FullTransaction): LimitedTransaction => ({
  view: 'limited', id: own.id, permissions: { can_edit: false, can_delete: true, can_post: false, can_revert: false, can_tag: false }, created_by: own.created_by, date: own.transaction_date,
  display_description: own.description ?? null, amount: own.amount, transfer_fee: 0, currency: 'PHP', transaction_type: own.transaction_type, is_posted: own.is_posted, category_name: null,
  account: { id: null, name: 'Other account' }, counterpart: null, tags: [], updated_at: own.updated_at,
})

interface MockedBills extends Bills {
  server: SaveServer
  /** Water's next date in the last list of bills that the page read. */
  lastRead: () => string | undefined
}

/** The household with the two bills. The server gives a bill its date back, unless `givesBack` is off. */
async function mockBills(page: Page, { givesBack = true, seen = 'mine' }: { givesBack?: boolean; seen?: Seen } = {}): Promise<MockedBills> {
  const bills: Bills = { water: billOf('Water', 720, 9801, false, true), power: billOf('Power', 4600, 9811, true, false) }
  const all = [bills.water, bills.power]
  // Few enough entries for one page of Plans' list.
  const nothingDue = withNothingDue(household)
  const base: HouseholdData = { ...nothingDue, entries: nothingDue.entries.slice(0, 4) }
  const { water } = bills
  const rowOf = (own: FullTransaction): Transaction =>
    seen === 'theirs' && (own === water.payment || own === water.older) ? theirsOf(own) : seen === 'unshared' && own === water.payment ? unsharedOf(own) : own
  const billSeen = ({ entry }: Bill): BudgetEntry => (seen === 'theirs' && entry === water.entry ? theirBill(entry) : entry)
  let rows: Transaction[] = [...all.flatMap(({ payment, older }) => [rowOf(payment), rowOf(older)]), ...base.transactions]
  const due = (): Bill[] => all.filter(({ entry }) => entry.next_occurrence.startsWith(PAID))

  const now = (): HouseholdData => ({ ...base, entries: [...all.map(billSeen), ...base.entries], transactions: rows, occurrences: due().map(occurrenceOf) })
  const occurrenceOf = ({ entry }: Bill): UpcomingOccurrence => ({
    view: 'full', entry_id: entry.id, name: entry.name, occurrence_date: PAID, effective_date: PAID, entry_type: 'expense', is_transfer: false, kind: 'cash', plan_kind: null,
    amount: entry.amount, currency: 'PHP', account_name: ACCOUNT, transfer_to_account_name: null, capped: false, can_mark_paid: true, recordable: true, auto_post: null, block_reason: null, can_review: false,
  })
  const dueList = (): DashboardDue => {
    const items = due().map(occurrenceOf)
    const held = rows.filter((t): t is FullTransaction | SharedFullTransaction => t.view !== 'limited' && !t.is_posted)
    return { ...base.due, upcoming_occurrences: { items, total: items.length, auto_post_scheduled: true }, unposted: { ...base.due.unposted, items: held, total: held.length } }
  }
  const timeline = (): CashflowTimeline => {
    let running = base.timeline.opening_balance
    const events = [...all].sort((a, b) => a.entry.next_occurrence.localeCompare(b.entry.next_occurrence)).map(({ entry }) => {
      running -= entry.amount
      const date = entry.next_occurrence.slice(0, 10)
      return {
        date, name: entry.name, amount: -entry.amount, type: 'expense' as const, source: 'budget_entry' as const, source_id: entry.id, event_id: `be-${entry.id}-${date}`, currency: 'PHP' as const,
        accounts: [{ account_id: 11, account_name: ACCOUNT, amount: -entry.amount, currency: 'PHP' as const }], running_balance: running,
      }
    })
    return { ...base.timeline, events, by_currency: base.timeline.by_currency.map((row) => ({ ...row, events })) }
  }

  let lastRead: string | undefined
  page.on('response', async (response) => {
    if (response.request().method() !== 'GET' || !new URL(response.url()).pathname.endsWith('/budget-entries/')) return
    const { items } = (await response.json()) as PaginatedResponse<BudgetEntry>
    lastRead = items.find((e) => e.id === water.entry.id)?.next_occurrence.slice(0, 10) ?? lastRead
  })
  await mockHousehold(page, now())
  await addRoutes(page, [
    ...householdDialogRoutes(now()),
    queryRoute<PaginatedResponse<BudgetEntry>>('GET', '/budget-entries/', (q) => budgetEntriesFor(now(), q)),
    queryRoute<PaginatedResponse<Transaction>>('GET', '/transactions/', (q) => transactionsFor(now(), q)),
    queryRoute<ScheduledList>('GET', '/transactions/scheduled', (q) => scheduledFor(now(), q)),
    queryRoute<DashboardDue>('GET', '/dashboard/due', dueList),
    queryRoute<DashboardSnapshot>('GET', '/dashboard/snapshot', () => dueOnHome({ payables: due().map(({ entry }) => payableOf(entry.name, entry.id, PAID, entry.amount)) }, base).snapshot),
    timelineRoute((q) => ofAccount({ ...base, timeline: timeline() }, q.get('account_id'))),
    ...all.flatMap(({ payment, older }) => [payment, older]).map((t) => queryRoute<Transaction>('GET', `/transactions/${t.id}`, () => rows.find((row) => row.id === t.id) ?? rowOf(t))),
  ])
  const server = await saveServer(page, ({ method, path, body }) => {
    const bill = all.find(({ payment }) => path === `/transactions/${payment.id}`)
    if (!bill) return { status: 404, json: { detail: 'Transaction not found' } }
    const { entry, payment, autopayOff } = bill
    const deleted = method === 'DELETE'
    if (!deleted && (body as { budget_entry_id?: number | null }).budget_entry_id !== null) return { status: 422, json: { detail: 'The link was not taken off' } }
    const saved: FullTransaction = { ...payment, budget_entry_id: undefined, is_recurring: false, updated_at: `${household.today}T11:00:00` }
    rows = deleted ? rows.filter((t) => t.id !== payment.id) : rows.map((t) => (t.id === payment.id ? saved : t))
    if (givesBack) entry.next_occurrence = `${PAID}T00:00:00`
    const back: Partial<BillDueAgainReply> = givesBack ? { bill_due_again: { entry_id: entry.id, due_date: PAID, autopay_off: autopayOff } } : {}
    return { status: 200, json: { ...(deleted ? { message: 'Transaction deleted successfully' } : saved), ...back } }
  })
  return { ...bills, server, lastRead: () => lastRead }
}

// ─── The pages ──────────────────────────────────────────────────────────────────────────────────

/** Goes to a page by its link, so that the app keeps what it has read. */
async function goTab(page: Page, name: string): Promise<void> {
  await page.locator('nav').getByRole('link', { name, exact: true }).filter({ visible: true }).first().click()
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(name, { timeout: READY_MS })
}

const DATES = { [PAID]: { short: 'Mar 20', full: 'Mar 20th, 2026' }, [NEXT]: { short: 'Apr 20', full: 'Apr 20th, 2026' } } as const

/** The bill's next date in the form of its older payment, on the account page that is open. */
async function expectOnAccount(page: Page, { entry, older }: Bill, day: keyof typeof DATES): Promise<void> {
  await page.locator(`[data-testid="account-transaction"][data-transaction-id="${older.id}"]`).getByTestId('row-open').click()
  const form = entryForm(page)
  await openMore(form)
  await expect(form.getByText('Next due:'), `${entry.name} on the account page`).toHaveText(`Next due: ${DATES[day].full}`)
  await page.keyboard.press('Escape')
  await expect(form).toHaveCount(0)
}

/** Opens Home, the account page, Forecast and Plans in turn, and reads each bill's next date on each. */
async function expectNext(page: Page, { water, power }: Bills, next: Record<keyof Bills, keyof typeof DATES>): Promise<void> {
  const each = [{ ...water, day: next.water }, { ...power, day: next.power }].map((bill) => ({ ...bill, ...DATES[bill.day] }))

  await goTab(page, 'Home')
  await expect(page.getByTestId('due-next')).toBeVisible({ timeout: READY_MS })
  for (const { entry, day, short } of each) {
    const row = page.getByTestId('due-next').getByTestId('due-row').filter({ has: page.getByText(entry.name, { exact: true }) })
    // It lists 30 days, so not the date in April.
    await expect(row, `${entry.name} on Home`).toHaveCount(day === PAID ? 1 : 0)
    if (day === PAID) await expect(row.getByTestId('due-date')).toHaveText(short)
  }

  await goTab(page, 'Accounts')
  await openFromList(page, ACCOUNT)
  for (const bill of each) await expectOnAccount(page, bill, bill.day)

  await goTab(page, 'Forecast')
  for (const { entry, short } of each)
    await expect(page.getByTestId('timeline-row').filter({ has: page.getByText(entry.name, { exact: true }) }).getByTestId('timeline-date'), `${entry.name} on Forecast`).toContainText(short, { timeout: READY_MS })

  await expandDue(page)
  for (const { entry, short } of each) await expect(entryRow(page, entry.name).getByTestId('due-date'), `${entry.name} on Plans`).toHaveText(short)
}

/** Opens the held payment of Water from Plans, or the posted one of Power from Activity. */
async function openPayment(page: Page, from: 'Plans' | 'Activity', { payment }: Bill): Promise<Locator> {
  if (from === 'Plans') {
    await expandDue(page)
    await filterDue(page, 'due')
    await page.getByTestId('due-panel-due').getByTestId('due-row').filter({ hasText: payment.description ?? '' }).getByTestId('due-name').click()
  } else {
    await goTab(page, 'Activity')
    await rowById(page, payment.id).getByTestId('row-open').click()
  }
  await expect(detailsWindow(page)).toHaveCount(1)
  return detailsWindow(page)
}

async function deletePayment(page: Page, details: Locator): Promise<void> {
  await pressAtOnce(details.getByRole('button', { name: 'Delete transaction', exact: true }))
  await pressAtOnce(page.getByTestId('confirm-dialog').getByRole('button', { name: 'Delete transaction', exact: true }))
}

async function takeLinkOff(page: Page, details: Locator): Promise<void> {
  await pressAtOnce(details.getByRole('button', { name: 'Edit transaction', exact: true }))
  const form = entryForm(page)
  await openMore(form)
  await chooseIn(form.locator('#transaction-budget-entry'), { label: 'None' })
  await pastDouble(saveButton(form))
  await saveButton(form).click()
  await expect(form).toHaveCount(0)
}

/** The toast of the one save, word for word. It is then closed, so the next save's is alone. */
async function expectToast(page: Page, state: 'Deleted' | 'Saved', message: string): Promise<void> {
  await expect(saveToast(page)).toHaveCount(1)
  await expect(saveToast(page).getByTestId('save-toast-state')).toHaveText(state)
  await expect(saveToast(page).getByTestId('save-toast-message')).toHaveText(message)
  await saveToast(page).getByRole('button', { name: 'Dismiss' }).click()
  await expect(saveToast(page)).toHaveCount(0)
}

/** Opens the app, and marks the page so that a reload would show. */
async function openApp(page: Page): Promise<() => Promise<void>> {
  await page.goto('/')
  await expect(page.getByTestId('due-next')).toBeVisible({ timeout: READY_MS })
  await page.evaluate(() => Object.assign(window, { __sameLoad: true }))
  return async () => expect(await page.evaluate(() => (window as unknown as { __sameLoad?: boolean }).__sameLoad), 'the page was never reloaded').toBe(true)
}

const CHANGES = [
  { title: 'deleting a payment says the bill is due again', state: 'Deleted', change: deletePayment },
  { title: 'taking the link off says the bill is due again', state: 'Saved', change: takeLinkOff },
] as const

for (const { title, state, change } of CHANGES) {
  test(title, async ({ page }) => {
    test.slow()
    const bills = await mockBills(page)
    const neverReloaded = await openApp(page)
    await expectNext(page, bills, { water: NEXT, power: NEXT })

    await change(page, await openPayment(page, 'Plans', bills.water))
    await expectToast(page, state, 'Water for March. The bill is due again on Mar 20, 2026. Autopay is now off.')
    // Plans is still open, and says it too.
    await expect(entryRow(page, 'Water').getByTestId('due-date')).toHaveText('Mar 20')
    await expectNext(page, bills, { water: PAID, power: NEXT })

    await change(page, await openPayment(page, 'Activity', bills.power))
    await expectToast(page, state, 'Power for March. The bill is due again on Mar 20, 2026.')
    await expectNext(page, bills, { water: PAID, power: PAID })
    await neverReloaded()
  })
}

test('no bill given back, no extra words', async ({ page }) => {
  test.slow()
  const bills = await mockBills(page, { givesBack: false })
  const neverReloaded = await openApp(page)
  await deletePayment(page, await openPayment(page, 'Plans', bills.water))
  await expectToast(page, 'Deleted', 'Water for March')
  await takeLinkOff(page, await openPayment(page, 'Activity', bills.power))
  await expectToast(page, 'Saved', 'Power for March')
  await deletePayment(page, await openPayment(page, 'Activity', bills.power))
  await expectToast(page, 'Deleted', 'Power for March')
  await expectNext(page, bills, { water: NEXT, power: NEXT })
  await neverReloaded()
})

// The answer to a repeated delete doesn't say that the bill is due again, and neither payment names its bill.
for (const [seen, whose] of [['theirs', "someone else's payment"], ['unshared', 'a payment on an account no longer shared']] as const) {
  test(`a lost reply, the bills are read again: ${whose}`, async ({ page }) => {
    test.slow()
    const { water, server, lastRead } = await mockBills(page, { seen })
    const neverReloaded = await openApp(page)
    const onAccount = async (day: keyof typeof DATES): Promise<void> => {
      await goTab(page, 'Accounts')
      await openFromList(page, ACCOUNT)
      // The form has the bill's next date only for whoever made the bill. The list it is taken from has it for both.
      if (seen === 'unshared') await expectOnAccount(page, water, day)
      else await expect(page.locator(`[data-testid="account-transaction"][data-transaction-id="${water.older.id}"]`)).toBeVisible()
      await expect.poll(lastRead).toBe(day)
    }
    await onAccount(NEXT)

    const details = await openPayment(page, 'Activity', water)
    server.reply = 'lost'
    await deletePayment(page, details)
    await expect(saveToast(page).getByTestId('save-toast-state')).toHaveText('Not confirmed')
    expect(lastRead()).toBe(NEXT)
    server.reply = 'saved'
    await saveToast(page).getByTestId('save-toast-retry').click()
    await expectToast(page, 'Deleted', 'Water for March')
    expect([server.tries.length, server.made.length], 'sent twice, deleted once').toEqual([2, 1])

    await expect.poll(lastRead, { message: 'read again without leaving the page' }).toBe(PAID)
    await onAccount(PAID)
    await neverReloaded()
  })
}
