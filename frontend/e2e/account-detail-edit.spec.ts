// STU-894: on the account page (`/accounts/<id>`) each transaction row is a button that opens, over the page, what the
// Transactions page's `?edit=<id>` link opens: the edit form, prefilled, for a row the caller may edit, else the
// Transaction actions modal with the same gating. Saves go through the save outbox; the list and the header balance
// follow once it drains, with no reload, and a refused save's Edit reopens the form on the same account page. The API is
// faked in the browser with the shared household fixture plus a small ledger that applies each PUT and DELETE to its
// rows and to the account balances; there is no backend.
import { expect, test } from '@playwright/test'
import type { Locator, Page } from '@playwright/test'
import type { Account, FullTransaction, LimitedTransaction, PaginatedResponse, RecordPermissions, Transaction } from '@tally-trace/shared'
import { HOUSEHOLD_TODAY, accountSharesRoute, household, mockHousehold, transactionsFor } from './support/fixtures/household'
import { addRoutes, errorRoute, queryRoute } from './support/mockApi'
import { shot } from './support/shot'
import { expandDue } from './support/transactions'
import { slowReplies } from './support/saves'

const PAYROLL = 11
const SAVINGS = 12
/** An account no list or lookup finds: a transfer into it is locked. */
const MISSING = 99

const EDITABLE: RecordPermissions = { can_edit: true, can_delete: true, can_post: true, can_revert: true, can_tag: true }
const READ_ONLY: RecordPermissions = { can_edit: false, can_delete: false, can_post: false, can_revert: false, can_tag: false }
/** The account owner resolving someone else's record: may post or delete it, not edit it. */
const POST_DELETE: RecordPermissions = { can_edit: false, can_delete: true, can_post: true, can_revert: false, can_tag: false }

/** A posted expense on the payroll account (dated today unless `extra` says otherwise). */
const row = (id: number, description: string, amount: number, extra: Partial<FullTransaction> = {}): FullTransaction => ({
  view: 'full',
  id,
  account_id: PAYROLL,
  amount,
  transfer_fee: 0,
  currency: 'PHP',
  description,
  transaction_type: 'debit',
  transaction_date: `${HOUSEHOLD_TODAY}T00:00:00`,
  posting_date: `${HOUSEHOLD_TODAY}T00:00:00`,
  is_posted: true,
  is_reconciled: false,
  is_recurring: false,
  tags: [],
  created_at: `${HOUSEHOLD_TODAY}T09:00:00`,
  permissions: EDITABLE,
  created_by: 'Mara S.',
  ...extra,
})

/** `count` older posted expenses on payroll, one a day from 27 February back, so the list runs past one page of 25. */
const olderRows = (count: number): FullTransaction[] =>
  Array.from({ length: count }, (_, i) => {
    const day = String(27 - i).padStart(2, '0')
    return row(98800 + i, `Jeepney fare, ${day} February`, 20 + i, { transaction_date: `2026-02-${day}T00:00:00`, posting_date: `2026-02-${day}T00:00:00` })
  })

/** A row dated in January, older than every `olderRows` row, so it lands on page 2. */
const januaryRow = (id: number, description: string, day: string, permissions: RecordPermissions): FullTransaction =>
  row(id, description, 150, { transaction_date: `2026-01-${day}T00:00:00`, posting_date: `2026-01-${day}T00:00:00`, permissions })

interface Ledger {
  rows: Transaction[]
  balances: Map<number, number>
  puts: { path: string; body: Record<string, unknown> }[]
  deletes: string[]
  /** Answers the next PUT with `reply` (a refusal or a server error), held until `release` when `hold` is set. */
  replyNextPut: (reply: { status: number; body: unknown }, hold?: boolean) => void
  release: () => void
  /** Answers `GET /accounts/<id>` with `status` (404: access lost, 500: a server error) until set back to null. */
  failAccount: (accountId: number, status: number | null) => void
}

const cents = (n: number): number => Math.round(n * 100) / 100

/** What a stored row adds to each account's balance: nothing until it is posted. */
function effect(t: Transaction): Map<number, number> {
  const out = new Map<number, number>()
  if (t.view === 'limited' || !t.is_posted) return out
  if (t.transaction_type === 'debit') out.set(t.account_id, -t.amount)
  else if (t.transaction_type === 'credit') out.set(t.account_id, t.amount)
  else {
    out.set(t.transfer_from_account_id ?? t.account_id, -(t.amount + (t.transfer_fee ?? 0)))
    if (t.transfer_to_account_id != null) out.set(t.transfer_to_account_id, t.received_amount ?? t.amount)
  }
  return out
}

/**
 * Signs in, fakes the household with `rows` as its only transactions, and answers the account page's reads from a
 * ledger: the list (`GET /transactions/`) and each account (`GET /accounts/<id>`) read its current rows and balances,
 * and a PUT or DELETE of a row changes them.
 */
async function openLedger(page: Page, rows: Transaction[], due: Transaction[] = []): Promise<Ledger> {
  const data = {
    ...household,
    transactions: rows,
    // The Transactions page's Due card lists `due` under Not posted yet.
    due: due.length > 0 ? { ...household.due, unposted: { ...household.due.unposted, items: due, total: due.length } } : household.due,
  }
  await mockHousehold(page, data)
  let next: { reply: { status: number; body: unknown }; hold: boolean } | null = null
  let releaseHeld: () => void = () => undefined
  const failing = new Map<number, number>()
  const ledger: Ledger = {
    rows: [...rows],
    balances: new Map(household.accounts.map((a) => [a.id, a.balance])),
    puts: [],
    deletes: [],
    replyNextPut: (reply, hold = false) => {
      next = { reply, hold }
    },
    release: () => releaseHeld(),
    failAccount: (accountId, status) => {
      if (status === null) failing.delete(accountId)
      else failing.set(accountId, status)
    },
  }
  const apply = (t: Transaction, sign: 1 | -1): void => {
    for (const [id, delta] of effect(t)) ledger.balances.set(id, cents((ledger.balances.get(id) ?? 0) + sign * delta))
  }
  const accountNow = (a: Account): Account => ({ ...a, balance: ledger.balances.get(a.id) ?? a.balance })
  await addRoutes(page, [
    queryRoute<PaginatedResponse<Transaction>>('GET', '/transactions/', (q) => transactionsFor({ ...data, transactions: ledger.rows }, q)),
    ...household.accounts.map((a) => queryRoute<Account>('GET', `/accounts/${a.id}`, () => accountNow(a))),
    errorRoute('GET', `/accounts/${MISSING}`, 404, 'Account not found'),
  ])
  await page.route('**/api/v1/accounts/*', async (route) => {
    const match = /\/accounts\/(\d+)$/.exec(new URL(route.request().url()).pathname)
    const status = match ? failing.get(Number(match[1])) : undefined
    if (route.request().method() !== 'GET' || status === undefined) return route.fallback()
    const detail = status === 404 ? 'Account not found' : 'The server had a problem'
    return route.fulfill({ status, contentType: 'application/json', body: JSON.stringify({ detail }) })
  })
  // Registered after the mock's catch-all, so it is asked first; anything but a row's PUT or DELETE falls back to it.
  await page.route('**/api/v1/transactions/*', async (route) => {
    const request = route.request()
    const path = new URL(request.url()).pathname.replace('/api/v1', '')
    const match = /^\/transactions\/(\d+)$/.exec(path)
    if (!match || (request.method() !== 'PUT' && request.method() !== 'DELETE')) return route.fallback()
    const index = ledger.rows.findIndex((t) => t.id === Number(match[1]))
    const stored = ledger.rows[index]
    if (!stored) return route.fulfill({ status: 404, contentType: 'application/json', body: JSON.stringify({ detail: 'Transaction not found' }) })
    if (request.method() === 'DELETE') {
      ledger.deletes.push(path)
      apply(stored, -1)
      ledger.rows.splice(index, 1)
      return route.fulfill({ status: 204, body: '' })
    }
    const body = JSON.parse(request.postData() ?? '{}') as Record<string, unknown>
    ledger.puts.push({ path, body })
    if (next !== null) {
      const { reply, hold } = next
      next = null
      if (hold) {
        await new Promise<void>((resolve) => {
          releaseHeld = resolve
        })
      }
      return route.fulfill({ status: reply.status, contentType: 'application/json', body: JSON.stringify(reply.body) })
    }
    const updated = { ...stored, ...body } as Transaction
    apply(stored, -1)
    apply(updated, 1)
    ledger.rows[index] = updated
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(updated) })
  })
  return ledger
}

/** Opens an account page and waits for its list. */
async function openAccount(page: Page, accountId: number, search = ''): Promise<void> {
  await page.goto(`/accounts/${accountId}${search}`)
  await expect(page.getByTestId('account-transaction-list')).toBeVisible({ timeout: 15_000 })
  // Nothing on the page reloads it from here: a reload would drop this mark.
  await page.evaluate(() => {
    const marked = window as unknown as { __stayed?: boolean }
    marked.__stayed = true
  })
}

const stayed = (page: Page): Promise<boolean> =>
  page.evaluate(() => (window as unknown as { __stayed?: boolean }).__stayed === true)

const list = (page: Page): Locator => page.getByTestId('account-transactions')
const opener = (page: Page, description: string): Locator => list(page).getByRole('button', { name: description, exact: true })
const rowOf = (page: Page, description: string): Locator =>
  page.getByTestId('account-transaction').filter({ has: page.getByRole('button', { name: description, exact: true }) })
const editForm = (page: Page): Locator =>
  page.locator('.modal-backdrop').filter({ has: page.getByRole('heading', { level: 2, name: 'Edit transaction' }) })
const actionModal = (page: Page): Locator => page.locator('.modal-backdrop').filter({ hasText: 'Transaction actions' })
const balance = (page: Page): Locator => page.getByTestId('account-detail-balance')
const heading = (page: Page): Locator => list(page).getByRole('heading', { level: 2, name: 'Activity' })

async function expectOnAccount(page: Page, accountId: number): Promise<void> {
  await expect.poll(() => new URL(page.url()).pathname).toBe(`/accounts/${accountId}`)
  expect(await stayed(page), 'the page was not reloaded').toBe(true)
}

/** A link of the app's own navigation (the top bar on desktop, the tab bar on a phone): an in-app move, no reload. */
const navLink = (page: Page, name: 'Accounts' | 'Activity'): Locator =>
  page.getByRole('link', { name, exact: true }).filter({ visible: true }).first()

/** Moves in-app to Transactions. */
async function goToTransactions(page: Page): Promise<void> {
  await navLink(page, 'Activity').click()
  await expect(page.getByRole('heading', { level: 1, name: 'Activity' })).toBeVisible({ timeout: 15_000 })
}

/** Moves in-app to an account's page, through Accounts and the account's card. */
async function goToAccount(page: Page, accountId: number): Promise<void> {
  await navLink(page, 'Accounts').click()
  await page.getByTestId(`account-detail-link-${accountId}`).click()
  await expect.poll(() => new URL(page.url()).pathname).toBe(`/accounts/${accountId}`)
  await expect(page.getByTestId('account-transaction-list')).toBeVisible({ timeout: 15_000 })
}

/** The save toast whose text includes `text`. */
const toastWith = (page: Page, text: string): Locator => page.getByTestId('save-toast').filter({ hasText: text })

/** Whether focus is inside `dialog`. */
const focusInside = (dialog: Locator): Promise<boolean> => dialog.evaluate((d) => d.contains(document.activeElement))

/** Focus is in the open dialog, and Tab and Shift+Tab keep it there (nothing behind the overlay takes it). */
async function expectFocusKept(page: Page, dialog: Locator): Promise<void> {
  await expect.poll(() => focusInside(dialog), { message: 'focus moved into the dialog' }).toBe(true)
  await page.keyboard.press('Shift+Tab')
  expect(await focusInside(dialog), 'Shift+Tab from the first control stays in the dialog').toBe(true)
  for (let i = 0; i < 30; i += 1) {
    await page.keyboard.press('Tab')
    expect(await focusInside(dialog), `Tab ${i + 1} stays in the dialog`).toBe(true)
  }
}

/** Every URL the page's main frame shows, in-app moves included. */
function urlsSeen(page: Page): string[] {
  const seen: string[] = []
  page.on('framenavigated', (frame) => {
    if (frame === page.mainFrame()) seen.push(frame.url())
  })
  return seen
}

test('click enter and space open the form', async ({ page }) => {
  await openLedger(page, [row(98941, 'Weekly groceries', 845.5)])
  await openAccount(page, PAYROLL)
  const open = opener(page, 'Weekly groceries')
  const expectForm = async (): Promise<void> => {
    await expect(editForm(page)).toHaveCount(1)
    await expect(editForm(page).locator('input[value="Weekly groceries"]')).toHaveCount(1)
    await expect(editForm(page).locator('#transaction-amount')).toHaveValue('845.5')
    await expect(actionModal(page)).toHaveCount(0)
    await expectOnAccount(page, PAYROLL)
  }
  const cancel = async (): Promise<void> => {
    await editForm(page).getByRole('button', { name: 'Cancel', exact: true }).click()
    await expect(editForm(page)).toHaveCount(0)
    await expect(open).toBeFocused()
  }

  // A click anywhere on the row (here its top-left corner, away from the title) opens the form.
  await rowOf(page, 'Weekly groceries').click({ position: { x: 6, y: 6 } })
  await expectForm()
  await shot(page, 'account-edit-form')
  await cancel()

  // From the keyboard: focus moves into the form and Tab stays there, so no row behind it can be reached or opened.
  await open.focus()
  await page.keyboard.press('Enter')
  await expectForm()
  await expectFocusKept(page, editForm(page))
  await cancel()

  await open.focus()
  await page.keyboard.press(' ')
  await expectForm()
  await expectFocusKept(page, editForm(page))
  await cancel()
})

test('account actions', async ({ page }) => {
  await openLedger(page, [row(98941, 'Weekly groceries', 845.5)])
  let account = household.accounts.find((a) => a.id === PAYROLL)!
  const puts: unknown[] = []
  await addRoutes(page, [accountSharesRoute(household, account), queryRoute<Account>('GET', `/accounts/${PAYROLL}`, () => account)])
  await page.route(`**/api/v1/accounts/${PAYROLL}`, async (route) => {
    if (route.request().method() !== 'PUT') return route.fallback()
    const body = route.request().postDataJSON() as Partial<Account>
    puts.push(body)
    account = { ...account, ...body }
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(account) })
  })
  await openAccount(page, PAYROLL)
  const button = page.getByRole('button', { name: 'Account actions', exact: true })
  const item = (name: string): Locator => page.getByRole('menuitem', { name, exact: true })
  const dialog = page.getByRole('dialog')

  // From the keyboard, over the page: the address stays, the activity stays, and focus comes back to the button.
  await button.focus()
  await page.keyboard.press('Enter')
  await expect(item('Edit account')).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(dialog.getByRole('heading', { name: 'Edit Account' })).toBeVisible()
  await expectFocusKept(page, dialog)
  await dialog.locator('input[type="text"]').first().fill('Payroll and rent')
  await dialog.getByRole('button', { name: 'Update account' }).click()
  await expect(dialog).toHaveCount(0)
  await expect(page.getByTestId('account-detail-title')).toHaveText('Payroll and rent')
  await expect(opener(page, 'Weekly groceries')).toBeVisible()
  await expect(button).toBeFocused()
  await expectOnAccount(page, PAYROLL)
  expect(puts).toHaveLength(1)

  await page.keyboard.press('Enter')
  await expect(item('Edit account')).toBeFocused()
  await page.keyboard.press('ArrowDown')
  await expect(item('Share account')).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(dialog).toBeVisible()
  await expectFocusKept(page, dialog)
  await page.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)
  await expect(button).toBeFocused()

  // The menu itself closes on Escape with nothing opened.
  await page.keyboard.press('Enter')
  await expect(item('Edit account')).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(page.getByRole('menu')).toHaveCount(0)
  await expect(button).toBeFocused()
  await expectOnAccount(page, PAYROLL)
  expect(puts).toHaveLength(1)
})

test('edit amount updates row and balance', async ({ page }) => {
  const groceries = row(98941, 'Weekly groceries', 845.5)
  const ledger = await openLedger(page, [groceries])
  await openAccount(page, PAYROLL)
  await expect(balance(page)).toHaveText('₱84,250.40')
  await expect(rowOf(page, 'Weekly groceries').getByTestId('account-transaction-amount')).toHaveText('−₱845.50')

  await opener(page, 'Weekly groceries').click()
  await editForm(page).locator('#transaction-amount').fill('1000')
  await editForm(page).getByRole('button', { name: 'Save changes', exact: true }).click()
  await expect(editForm(page)).toHaveCount(0)

  // One PUT to the row's update URL, carrying the new amount, as the Transactions page sends it.
  await expect.poll(() => ledger.puts.length).toBe(1)
  expect(ledger.puts[0].path).toBe(`/transactions/${groceries.id}`)
  expect(ledger.puts[0].body.amount).toBe(1000)
  // The row and the header follow: the balance moves by the difference (845.50 to 1,000.00, 154.50 more out).
  await expect(rowOf(page, 'Weekly groceries').getByTestId('account-transaction-amount')).toHaveText('−₱1,000.00')
  await expect(balance(page)).toHaveText('₱84,095.90')
  await expectOnAccount(page, PAYROLL)
  await shot(page, 'account-edit-saved')
})

test('pending save locks row and refusal returns to form', async ({ page }) => {
  const seen = urlsSeen(page)
  const ledger = await openLedger(page, [row(98941, 'Weekly groceries', 845.5)])
  await openAccount(page, PAYROLL)
  ledger.replyNextPut({ status: 422, body: { detail: 'Amount is over this account’s daily limit' } }, true)

  await opener(page, 'Weekly groceries').click()
  await editForm(page).locator('#transaction-amount').fill('999')
  await editForm(page).getByRole('button', { name: 'Save changes', exact: true }).click()
  await expect(editForm(page)).toHaveCount(0)
  await expect.poll(() => ledger.puts.length).toBe(1)

  // Held: the row reads "Saving…", says it is disabled, and neither a click nor Enter opens it again.
  const saving = rowOf(page, 'Weekly groceries')
  await expect(saving).toHaveAttribute('data-pending', 'update')
  await expect(saving.getByTestId('row-saving')).toHaveText('Saving…')
  await expect(opener(page, 'Weekly groceries')).toHaveAttribute('aria-disabled', 'true')
  await shot(page, 'account-edit-pending')
  await opener(page, 'Weekly groceries').click({ force: true })
  await opener(page, 'Weekly groceries').focus()
  await page.keyboard.press('Enter')
  await page.waitForTimeout(400)
  await expect(editForm(page)).toHaveCount(0)
  await expect(actionModal(page)).toHaveCount(0)

  // Refused: the toast's Edit reopens the form here, with the draft and the server's reason.
  ledger.release()
  const edit = page.getByTestId('save-toast-edit')
  await expect(edit).toBeVisible()
  await edit.click()
  await expect(editForm(page)).toHaveCount(1)
  await expect(editForm(page).locator('#transaction-amount')).toHaveValue('999')
  await expect(editForm(page)).toContainText('Amount is over this account’s daily limit')
  await expectOnAccount(page, PAYROLL)
  expect(seen.filter((url) => new URL(url).pathname.startsWith('/transactions')), 'no move to /transactions').toEqual([])
  await shot(page, 'account-edit-refused')
})

test('transfer edit shows on both accounts', async ({ page }) => {
  const transfer = row(98951, 'Move to savings', 5000, {
    transaction_type: 'transfer',
    transfer_from_account_id: PAYROLL,
    transfer_to_account_id: SAVINGS,
  })
  const ledger = await openLedger(page, [transfer])

  // The sending account's page is read first, so its list and balance are already in the app's cache.
  await openAccount(page, PAYROLL)
  await expect(rowOf(page, 'Move to savings').getByTestId('account-transaction-amount')).toHaveText('−₱5,000.00')
  await expect(balance(page)).toHaveText('₱84,250.40')

  // The receiving account's page: its row comes in, and editing it there changes that row and that balance.
  await goToAccount(page, SAVINGS)
  await expect(balance(page)).toHaveText('₱212,600.00')
  await expect(rowOf(page, 'Move to savings').getByTestId('account-transaction-amount')).toHaveText('+₱5,000.00')
  await expect(rowOf(page, 'Move to savings').getByTestId('account-transaction-counterpart')).toHaveText('From BPI Payroll')
  await opener(page, 'Move to savings').click()
  await editForm(page).locator('#transaction-amount').fill('6000')
  await editForm(page).getByRole('button', { name: 'Save changes', exact: true }).click()
  await expect(editForm(page)).toHaveCount(0)
  await expect.poll(() => ledger.puts.map((p) => p.path)).toEqual([`/transactions/${transfer.id}`])
  expect(ledger.puts[0].body.amount).toBe(6000)
  await expect(rowOf(page, 'Move to savings').getByTestId('account-transaction-amount')).toHaveText('+₱6,000.00')
  await expect(balance(page)).toHaveText('₱213,600.00')
  await expectOnAccount(page, SAVINGS)

  // Back on the sending account's page, with no reload: it shows the same change.
  await goToAccount(page, PAYROLL)
  await expect(rowOf(page, 'Move to savings').getByTestId('account-transaction-amount')).toHaveText('−₱6,000.00')
  await expect(balance(page)).toHaveText('₱83,250.40')
  await expectOnAccount(page, PAYROLL)
  await shot(page, 'account-transfer-sender')
})

test('limited and read-only rows have no edit', async ({ page }) => {
  const limited: LimitedTransaction = {
    view: 'limited',
    id: 98961,
    permissions: READ_ONLY,
    created_by: 'Jun R.',
    date: `${HOUSEHOLD_TODAY}T00:00:00`,
    display_description: 'Household water refill',
    amount: 350,
    transfer_fee: null,
    currency: 'PHP',
    transaction_type: 'debit',
    is_posted: true,
    category_name: 'Utilities',
    account: { id: PAYROLL, name: 'BPI Payroll' },
    counterpart: null,
    tags: [],
  }
  await openLedger(page, [limited, row(98962, 'Shared electricity', 2400, { permissions: READ_ONLY })])
  await openAccount(page, PAYROLL)

  for (const description of ['Household water refill', 'Shared electricity']) {
    await opener(page, description).click()
    await expect(actionModal(page)).toHaveCount(1)
    await expect(actionModal(page)).toContainText(description)
    await expect(actionModal(page).getByRole('button', { name: 'Edit transaction' })).toHaveCount(0)
    await expect(actionModal(page).getByRole('button', { name: 'Delete transaction' })).toHaveCount(0)
    await expect(actionModal(page).getByTestId('read-only-note')).toBeVisible()
    await expect(editForm(page)).toHaveCount(0)
    await shot(page, `account-no-edit-${description === 'Shared electricity' ? 'read-only' : 'limited'}`)
    await actionModal(page).getByRole('button', { name: 'Close actions modal' }).click()
    await expect(actionModal(page)).toHaveCount(0)
    await expect(opener(page, description)).toBeFocused()
  }
})

test('destination lock disables edit', async ({ page }) => {
  const locked = (id: number, description: string, permissions: RecordPermissions): FullTransaction =>
    row(id, description, 3000, {
      transaction_type: 'transfer',
      transfer_from_account_id: PAYROLL,
      transfer_to_account_id: MISSING,
      is_posted: false,
      posting_date: undefined,
      permissions,
    })
  await openLedger(page, [locked(98971, 'Transfer to old account', EDITABLE), locked(98972, 'Transfer to closed account', { ...EDITABLE, can_delete: false })])
  await openAccount(page, PAYROLL)

  // The destination can't be found: Edit and Mark as posted are disabled; Delete follows `can_delete` alone.
  await opener(page, 'Transfer to old account').click()
  await expect(actionModal(page)).toHaveCount(1)
  await expect(actionModal(page)).toContainText("This transfer's destination account can't be found, so it is read-only here.")
  await expect(actionModal(page).getByRole('button', { name: 'Edit transaction' })).toBeDisabled()
  await expect(actionModal(page).getByRole('button', { name: 'Mark as posted' })).toBeDisabled()
  await expect(actionModal(page).getByRole('button', { name: 'Delete transaction' })).toBeEnabled()
  await expect(editForm(page)).toHaveCount(0)
  await shot(page, 'account-destination-lock')
  await actionModal(page).getByRole('button', { name: 'Close actions modal' }).click()
  await expect(actionModal(page)).toHaveCount(0)

  await opener(page, 'Transfer to closed account').click()
  await expect(actionModal(page)).toContainText("This transfer's destination account can't be found, so it is read-only here.")
  await expect(actionModal(page).getByRole('button', { name: 'Edit transaction' })).toBeDisabled()
  await expect(actionModal(page).getByRole('button', { name: 'Mark as posted' })).toBeDisabled()
  await expect(actionModal(page).getByRole('button', { name: 'Delete transaction' })).toHaveCount(0)
})

test('post and delete from actions update list and balance', async ({ page }) => {
  const toll = row(98981, 'Expressway toll', 320, { is_posted: false, posting_date: undefined, permissions: POST_DELETE })
  const parking = row(98982, 'Mall parking', 80, { permissions: POST_DELETE })
  const ledger = await openLedger(page, [toll, parking])
  await openAccount(page, PAYROLL)
  await expect(balance(page)).toHaveText('₱84,250.40')
  await expect(rowOf(page, 'Expressway toll')).toContainText('Pending')

  // Post: the row turns Posted and the balance takes its 320.00.
  await opener(page, 'Expressway toll').click()
  await expect(actionModal(page)).toHaveCount(1)
  // The caller may post but not edit: the status alone is sent, with no posting form.
  await actionModal(page).getByRole('button', { name: 'Mark as posted' }).click()
  await expect(actionModal(page)).toHaveCount(0)
  await expect.poll(() => ledger.puts.map((p) => p.path)).toEqual([`/transactions/${toll.id}`])
  expect(ledger.puts[0].body.is_posted).toBe(true)
  await expect(rowOf(page, 'Expressway toll')).toContainText('Posted')
  await expect(balance(page)).toHaveText('₱83,930.40')

  // Delete: the row leaves the list and its 80.00 comes back.
  await opener(page, 'Mall parking').click()
  await actionModal(page).getByRole('button', { name: 'Delete transaction' }).click()
  await page.getByRole('alertdialog').getByRole('button', { name: 'Delete transaction' }).click()
  await expect(actionModal(page)).toHaveCount(0)
  await expect.poll(() => ledger.deletes).toEqual([`/transactions/${parking.id}`])
  await expect(rowOf(page, 'Mall parking')).toHaveCount(0)
  await expect(balance(page)).toHaveText('₱84,010.40')
  await expectOnAccount(page, PAYROLL)
  await shot(page, 'account-post-delete')
})

test('close returns focus and keeps page', async ({ page }) => {
  await openLedger(page, [
    ...olderRows(25),
    januaryRow(98991, 'Old groceries', '20', EDITABLE),
    januaryRow(98992, 'Old electricity', '10', READ_ONLY),
  ])
  await openAccount(page, PAYROLL, '?page=2')
  await expect(page.getByTestId('account-transactions-pager')).toContainText('26–27 of 27')

  await opener(page, 'Old groceries').click()
  await expect(editForm(page)).toHaveCount(1)
  await expectFocusKept(page, editForm(page))
  await editForm(page).getByRole('button', { name: 'Cancel', exact: true }).click()
  await expect(editForm(page)).toHaveCount(0)
  await expect(opener(page, 'Old groceries')).toBeFocused()
  expect(new URL(page.url()).searchParams.get('page')).toBe('2')

  await opener(page, 'Old electricity').focus()
  await page.keyboard.press('Enter')
  await expect(actionModal(page)).toHaveCount(1)
  await expectFocusKept(page, actionModal(page))
  await actionModal(page).getByRole('button', { name: 'Close actions modal' }).click()
  await expect(actionModal(page)).toHaveCount(0)
  await expect(opener(page, 'Old electricity')).toBeFocused()
  expect(new URL(page.url()).searchParams.get('page')).toBe('2')
  await expect(page.getByTestId('account-transactions-pager')).toContainText('26–27 of 27')
})

test('removed row sends focus to heading', async ({ page }) => {
  await openLedger(page, [
    ...olderRows(25),
    januaryRow(98993, 'Old parking', '20', POST_DELETE),
    januaryRow(98994, 'Old toll', '10', POST_DELETE),
  ])
  await openAccount(page, PAYROLL, '?page=2')
  const remove = async (description: string): Promise<void> => {
    await opener(page, description).click()
    await actionModal(page).getByRole('button', { name: 'Delete transaction' }).click()
    await page.getByRole('alertdialog').getByRole('button', { name: 'Delete transaction' }).click()
    await expect(actionModal(page)).toHaveCount(0)
  }

  // The row goes and page 2 still has one: focus is on the list heading, on page 2.
  await remove('Old toll')
  await expect(rowOf(page, 'Old toll')).toHaveCount(0)
  await expect(heading(page)).toBeFocused()
  expect(new URL(page.url()).searchParams.get('page')).toBe('2')
  await expect(page.getByTestId('account-transactions-pager')).toContainText('26–26 of 26')

  // The last row of page 2 goes: the list moves back to page 1, and focus is on the heading.
  await remove('Old parking')
  await expect.poll(() => new URL(page.url()).searchParams.get('page')).toBeNull()
  await expect(opener(page, 'Jeepney fare, 27 February')).toBeVisible()
  await expect(heading(page)).toBeFocused()
  await expectOnAccount(page, PAYROLL)
  await shot(page, 'account-removed-focus')
})

test('refused transfer edit reopens on the receiving account', async ({ page }) => {
  const transfer = row(98952, 'Move to savings', 5000, {
    transaction_type: 'transfer',
    transfer_from_account_id: PAYROLL,
    transfer_to_account_id: SAVINGS,
  })
  const ledger = await openLedger(page, [transfer])
  await slowReplies(page)
  const refusal = 'Savings accepts transfers of up to ₱5,500.00'
  const refuseFromSavings = async (amount: string): Promise<void> => {
    ledger.replyNextPut({ status: 422, body: { detail: refusal } })
    await opener(page, 'Move to savings').click()
    await editForm(page).locator('#transaction-amount').fill(amount)
    await editForm(page).getByRole('button', { name: 'Save changes', exact: true }).click()
    await expect(editForm(page)).toHaveCount(0)
    await expect(page.getByTestId('save-toast-edit')).toBeVisible()
  }
  const expectReopened = async (amount: string): Promise<void> => {
    await expect.poll(() => new URL(page.url()).pathname).toBe(`/accounts/${SAVINGS}`)
    await expect(editForm(page)).toHaveCount(1)
    await expect(editForm(page).locator('#transaction-amount')).toHaveValue(amount)
    await expect(editForm(page)).toContainText(refusal)
    expect(await stayed(page), 'the page was not reloaded').toBe(true)
  }

  // Refused on the receiving account's page, Edit clicked on the sending account's page: back to the receiver.
  await openAccount(page, SAVINGS)
  await refuseFromSavings('6000')
  await goToAccount(page, PAYROLL)
  await page.getByTestId('save-toast-edit').click()
  await expectReopened('6000')
  await shot(page, 'account-transfer-refused-from-sender')
  await editForm(page).getByRole('button', { name: 'Cancel', exact: true }).click()

  // Refused again, Edit clicked on Transactions: back to the receiver too.
  await refuseFromSavings('7000')
  await goToTransactions(page)
  await page.getByTestId('save-toast-edit').click()
  await expectReopened('7000')
  expect(ledger.puts.map((p) => p.body.amount)).toEqual([6000, 7000])
})

test('retry never overwrites a newer edit from the other page', async ({ page }) => {
  const groceries = row(98943, 'Weekly groceries', 845.5)
  const ledger = await openLedger(page, [groceries])
  await slowReplies(page)
  const serverError = { status: 503, body: { detail: 'The server is busy' } }
  const superseded = 'A newer change to it was made since'
  const editOnTransactions = async (amount: string): Promise<void> => {
    await page.getByRole('button', { name: 'Weekly groceries', exact: true }).first().click()
    await actionModal(page).getByRole('button', { name: 'Edit transaction' }).click()
    await editForm(page).locator('#transaction-amount').fill(amount)
    await editForm(page).getByRole('button', { name: 'Save changes', exact: true }).click()
    await expect(editForm(page)).toHaveCount(0)
  }
  const editOnAccount = async (amount: string): Promise<void> => {
    await opener(page, 'Weekly groceries').click()
    await editForm(page).locator('#transaction-amount').fill(amount)
    await editForm(page).getByRole('button', { name: 'Save changes', exact: true }).click()
    await expect(editForm(page)).toHaveCount(0)
  }
  const toast = toastWith(page, 'Weekly groceries')

  // The account page's edit fails with a server error (Retry offered); a newer edit on Transactions then saves. The
  // older one is superseded: no Retry, so it can never land after the newer amount.
  await openAccount(page, PAYROLL)
  ledger.replyNextPut(serverError)
  await editOnAccount('1000')
  await expect(toast.getByTestId('save-toast-retry')).toBeVisible()
  await goToTransactions(page)
  await editOnTransactions('1200')
  await expect.poll(() => ledger.rows.find((t) => t.id === groceries.id)?.amount).toBe(1200)
  await expect(toastWith(page, superseded)).toHaveCount(1)
  await expect(page.getByTestId('save-toast-retry')).toHaveCount(0)
  await shot(page, 'account-superseded-by-transactions')
  await toastWith(page, superseded).getByTestId('save-toast-discard').click()

  // The other order: the Transactions edit fails, a newer edit on the account page saves, and the older is superseded.
  ledger.replyNextPut(serverError)
  await editOnTransactions('1300')
  await expect(toast.getByTestId('save-toast-retry')).toBeVisible()
  await goToAccount(page, PAYROLL)
  await editOnAccount('1400')
  await expect.poll(() => ledger.rows.find((t) => t.id === groceries.id)?.amount).toBe(1400)
  await expect(toastWith(page, superseded)).toHaveCount(1)
  await expect(page.getByTestId('save-toast-retry')).toHaveCount(0)
  expect(ledger.puts.map((p) => p.body.amount)).toEqual([1000, 1200, 1300, 1400])
})

test('pending account save locks the due row', async ({ page }) => {
  const ride = row(98944, 'Angkas ride, pending', 180, { is_posted: false, posting_date: undefined })
  const ledger = await openLedger(page, [ride], [ride])
  await openAccount(page, PAYROLL)
  ledger.replyNextPut({ status: 200, body: { ...ride, amount: 190 } }, true)

  await opener(page, 'Angkas ride, pending').click()
  await editForm(page).locator('#transaction-projected-amount').fill('190')
  await editForm(page).getByRole('button', { name: 'Save changes', exact: true }).click()
  await expect(editForm(page)).toHaveCount(0)
  await expect.poll(() => ledger.puts.length).toBe(1)
  await expect(rowOf(page, 'Angkas ride, pending')).toHaveAttribute('data-pending', 'update')

  // While it is held, the same row on Transactions' Due card can be neither opened nor posted.
  await goToTransactions(page)
  await expandDue(page)
  await page.getByTestId('due-tab-not-posted').click()
  const dueRow = page.getByTestId('due-panel-not-posted').getByTestId('due-row').filter({ hasText: 'Angkas ride, pending' })
  await expect(dueRow).toHaveCount(1)
  await expect(dueRow.getByTestId('due-mark-posted')).toBeDisabled()
  await expect(dueRow.locator('button[data-row-title]')).toHaveCount(0)
  await shot(page, 'account-pending-due-row')
  ledger.release()
  await expect(dueRow.locator('button[data-row-title]')).toHaveCount(1)
})

test('refused save survives an account that fails to load', async ({ page }) => {
  const ledger = await openLedger(page, [row(98945, 'Weekly groceries', 845.5)])
  await slowReplies(page)
  const refusal = 'Amount is over this account’s daily limit'
  await openAccount(page, PAYROLL)
  ledger.replyNextPut({ status: 422, body: { detail: refusal } })
  await opener(page, 'Weekly groceries').click()
  await editForm(page).locator('#transaction-amount').fill('999')
  await editForm(page).getByRole('button', { name: 'Save changes', exact: true }).click()
  await expect(page.getByTestId('save-toast-edit')).toBeVisible()

  // A fresh load elsewhere (the refused save is kept on the device), then the account can no longer be read: Edit goes
  // to its page, which cannot show the form, and the save stays, with its Edit.
  await page.goto('/transactions')
  await expect(page.getByTestId('save-toast-edit')).toBeVisible({ timeout: 15_000 })
  ledger.failAccount(PAYROLL, 404)
  await page.getByTestId('save-toast-edit').click()
  await expect.poll(() => new URL(page.url()).pathname).toBe(`/accounts/${PAYROLL}`)
  await expect(page.getByTestId('account-not-found')).toBeVisible()
  await page.waitForTimeout(1000)
  await expect(page.getByTestId('save-toast-edit')).toBeVisible()
  await expect(editForm(page)).toHaveCount(0)
  await shot(page, 'account-refused-no-access')

  // Readable again: Edit on its page reopens the form with the draft and the reason.
  ledger.failAccount(PAYROLL, null)
  await page.goto(`/accounts/${PAYROLL}`)
  await page.getByTestId('save-toast-edit').click()
  await expect(editForm(page)).toHaveCount(1)
  await expect(editForm(page).locator('#transaction-amount')).toHaveValue('999')
  await expect(editForm(page)).toContainText(refusal)
})

test('focus stays in the form after the account reloads', async ({ page }) => {
  const ledger = await openLedger(page, [row(98946, 'Weekly groceries', 845.5), row(98947, 'Electric bill', 2310)])
  await openAccount(page, PAYROLL)

  // A save of one row is held while another row's form is open.
  ledger.replyNextPut({ status: 200, body: { ...row(98946, 'Weekly groceries', 900) } }, true)
  await opener(page, 'Weekly groceries').click()
  await editForm(page).locator('#transaction-amount').fill('900')
  await editForm(page).getByRole('button', { name: 'Save changes', exact: true }).click()
  await expect(editForm(page)).toHaveCount(0)
  await expect.poll(() => ledger.puts.length).toBe(1)
  await opener(page, 'Electric bill').click()
  await expect(editForm(page)).toHaveCount(1)
  await expectFocusKept(page, editForm(page))

  // The save lands and the account is read again, but that read fails: since STU-970 the page keeps its figures and the
  // form, and says the read failed.
  ledger.failAccount(PAYROLL, 500)
  ledger.release()
  const notice = page.getByTestId('refresh-notice')
  await expect(notice).toBeVisible()
  await expect(page.getByTestId('account-error')).toHaveCount(0)
  await expect(editForm(page)).toHaveCount(1)
  await expectFocusKept(page, editForm(page))

  // Try again reads it: the notice clears, and the form and its focus are as they were.
  ledger.failAccount(PAYROLL, null)
  // The page behind the dialog is inert, so Try again is pressed after closing it, as a person would.
  await expect(editForm(page).locator('#transaction-amount')).toHaveValue('2310')
  await editForm(page).getByRole('button', { name: 'Cancel', exact: true }).click()
  await expect(editForm(page)).toHaveCount(0)
  await notice.getByRole('button', { name: 'Try again' }).click()
  await expect(notice).toHaveCount(0)
})
