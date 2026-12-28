// STU-996: an entry's details, for each kind of entry and each permission: what the window says and what it offers.
import { expect } from '@playwright/test'
import type { Locator, Page } from '@playwright/test'
import type { FullTransaction, RecordPermissions, ScheduledList, Transaction } from '@tally-trace/shared'
import { CARD, expense, FACTS, limited, LIMITED_FACTS, LONG_NAME, move, openActivity, PAYROLL, rowById } from './activity'
import { housingLoan, mockHousehold, withLoan, household } from './fixtures/household'
import { addRoutes, apiRoute } from './mockApi'
import { detailsWindow } from './transactions'

const ALLOWED: RecordPermissions = { can_edit: true, can_delete: true, can_post: true, can_revert: true, can_tag: true }
/** What the reader may do with an entry, all else refused. */
export const only = (...allowed: (keyof RecordPermissions)[]): RecordPermissions => ({
  can_edit: allowed.includes('can_edit'), can_delete: allowed.includes('can_delete'), can_post: allowed.includes('can_post'), can_revert: allowed.includes('can_revert'), can_tag: allowed.includes('can_tag'),
})
const factOf = (id: number): Transaction => {
  const found = [...FACTS, ...LIMITED_FACTS].find((one) => one.row.id === id)
  if (!found) throw new Error(`no row ${id}`)
  return found.row
}
const full = (id: number, patch: Partial<FullTransaction> = {}): FullTransaction => ({ ...(factOf(id) as FullTransaction), permissions: ALLOWED, ...patch })
/** Someone else's entry on an account shared in full: its category comes by name, and it has no receipt. */
const sharedFull = (entry: FullTransaction, category_name: string | null): Transaction => {
  const shared: Partial<FullTransaction> = { ...entry }
  delete shared.category_id
  delete shared.allocation_id
  delete shared.receipt_url
  delete shared.invoice_url
  return { ...shared, view: 'shared_full', category_name } as Transaction
}

export interface DetailsCase {
  kind: string
  row: Transaction
  title: string
  amount: string
  pairs: [string, string][]
  /** In their order, under the pairs. */
  buttons: string[]
  /** What it says of a receipt: the label over the file, and whether there is one to see. */
  receipt: { label: 'Add a receipt' | 'Replace receipt'; seen: boolean } | null
}

const POSTED_ALL = ['Mark as not posted', 'Edit transaction', 'Delete transaction']
const UNPOSTED_ALL = ['Mark as posted', 'Edit transaction', 'Delete transaction']
export const READ_ONLY = 'You can view this transaction but not change it.'
const RECEIPT = '/api/v1/transactions/9601/receipt'

export const DETAILS: readonly DetailsCase[] = [
  {
    kind: 'an expense with all there is to say', row: full(9601, { receipt_url: RECEIPT }), title: 'March rent', amount: '₱22,000.00',
    pairs: [
      ['Date', 'Mar 12th, 2026 (Today)'], ['Posting date', 'Mar 14th, 2026 (In 2 days)'], ['Type', 'Expense'], ['Status', 'Posted'], ['Reconciled', 'Yes'], ['Category', 'Rent'], ['Tags', 'Household'], ['Created by', 'Mara S.'],
      ['Recurring entry', 'Rent'], ['Repeats', 'Monthly'], ['Scheduled amount', '₱22,000.00'], ['Next occurrence', 'Apr 1st, 2026'],
    ],
    buttons: POSTED_ALL, receipt: { label: 'Replace receipt', seen: true },
  },
  {
    kind: 'a transfer', row: full(9602), title: 'Savings move', amount: '₱10,000.00',
    pairs: [['Date', 'Mar 12th, 2026 (Today)'], ['Posting date', 'Not posted'], ['Type', 'Transfer'], ['Status', 'Posted'], ['Category', 'Transfer'], ['From', 'BPI Payroll'], ['To', 'GCash'], ['Transfer fee', '₱25.00'], ['Created by', 'Mara S.']],
    buttons: POSTED_ALL, receipt: { label: 'Add a receipt', seen: false },
  },
  {
    kind: 'a foreign one, not posted', row: full(9604), title: 'Hotel in Osaka', amount: '$120.00',
    pairs: [['Date', 'Mar 11th, 2026 (Yesterday)'], ['Posting date', 'Not posted'], ['Type', 'Expense'], ['Status', 'Pending'], ['Category', 'Transport'], ['Projected', '$120.00'], ['Created by', 'Mara S.']],
    buttons: UNPOSTED_ALL, receipt: { label: 'Add a receipt', seen: false },
  },
  {
    kind: 'a foreign one, posted', row: full(9605), title: 'Airport coffee', amount: '₱100.00',
    pairs: [['Date', 'Mar 11th, 2026 (Yesterday)'], ['Posting date', 'Not posted'], ['Type', 'Expense'], ['Status', 'Posted'], ['Category', 'Transport'], ['Original', '$8.50'], ['Created by', 'Mara S.']],
    buttons: POSTED_ALL, receipt: { label: 'Add a receipt', seen: false },
  },
  {
    // An amount with no currency says nothing, nor does what was planned for an entry that is posted.
    kind: 'an income without name or category', row: full(9606), title: 'Untitled transaction', amount: '+₱41,250.50',
    pairs: [['Date', 'Mar 11th, 2026 (Yesterday)'], ['Posting date', 'Mar 11th, 2026 (Yesterday)'], ['Type', 'Income'], ['Status', 'Posted'], ['Category', 'Uncategorized'], ['Created by', 'Mara S.']],
    buttons: POSTED_ALL, receipt: { label: 'Add a receipt', seen: false },
  },
  {
    kind: 'a long name', row: full(9607), title: LONG_NAME, amount: '₱1,234,567.89',
    pairs: [['Date', 'Mar 10th, 2026 (2 days ago)'], ['Posting date', 'Not posted'], ['Type', 'Expense'], ['Status', 'Posted'], ['Category', 'Uncategorized'], ['Created by', 'Mara S.']],
    buttons: POSTED_ALL, receipt: { label: 'Add a receipt', seen: false },
  },
  {
    kind: 'a loan payment', row: move(9709, '2026-03-08', 'House loan payment', { transfer_to_account_id: housingLoan.id, amount: 3460, transfer_fee: 6390, loan_payment_kind: 'scheduled', permissions: ALLOWED }), title: 'House loan payment', amount: '₱3,460.00',
    pairs: [['Date', 'Mar 8th, 2026 (4 days ago)'], ['Posting date', 'Not posted'], ['Type', 'Transfer'], ['Status', 'Posted'], ['Category', 'Transfer'], ['From', 'BPI Payroll'], ['To', 'Pag-IBIG housing loan'], ['Transfer fee', '₱6,390.00'], ['Created by', 'Mara S.']],
    buttons: POSTED_ALL, receipt: { label: 'Add a receipt', seen: false },
  },
  {
    kind: 'a planned one', row: expense(9801, '2026-03-20', 'School fees', { is_posted: false, account_id: PAYROLL, amount: 18000, projected_amount: 18000, projected_currency: 'PHP', permissions: ALLOWED }), title: 'School fees', amount: '₱18,000.00',
    pairs: [['Date', 'Mar 20th, 2026 (In 8 days)'], ['Posting date', 'Not posted'], ['Type', 'Expense'], ['Status', 'Planned'], ['Category', 'Transport'], ['Projected', '₱18,000.00'], ['Created by', 'Mara S.']],
    buttons: UNPOSTED_ALL, receipt: { label: 'Add a receipt', seen: false },
  },
  {
    kind: "someone else's, to change", row: sharedFull(full(9605, { id: 9811, created_by: 'Jo T.', account_id: CARD, is_reconciled: true, permissions: only('can_edit', 'can_delete', 'can_revert') }), 'Meals'), title: 'Airport coffee', amount: '₱100.00',
    pairs: [['Date', 'Mar 11th, 2026 (Yesterday)'], ['Posting date', 'Not posted'], ['Type', 'Expense'], ['Status', 'Posted'], ['Reconciled', 'Yes'], ['Category', 'Meals'], ['Original', '$8.50'], ['Created by', 'Jo T.']],
    buttons: POSTED_ALL, receipt: null,
  },
  {
    kind: "someone else's, to look at", row: sharedFull(full(9604, { id: 9812, created_by: 'Jo T.', account_id: CARD, permissions: only() }), null), title: 'Hotel in Osaka', amount: '$120.00',
    pairs: [['Date', 'Mar 11th, 2026 (Yesterday)'], ['Posting date', 'Not posted'], ['Type', 'Expense'], ['Status', 'Pending'], ['Category', 'Uncategorized'], ['Projected', '$120.00'], ['Created by', 'Jo T.']],
    buttons: [], receipt: null,
  },
  {
    kind: 'a limited one', row: limited(9621, '2026-03-12', 'Shared taxi'), title: 'Shared taxi', amount: '₱320.00',
    pairs: [['Date', 'Mar 12th, 2026 (Today)'], ['Posting date', 'Posted'], ['Type', 'Expense'], ['Status', 'Posted'], ['Category', 'Transport'], ['Created by', 'Jo T.']],
    buttons: [], receipt: null,
  },
  {
    // What the server never sends for one is not said either.
    kind: 'a limited transfer', title: 'Sent', amount: '₱320.00',
    row: { ...factOf(9622), original_amount: 8.5, original_currency: 'USD', projected_amount: 9, projected_currency: 'USD', is_reconciled: true, receipt_url: RECEIPT } as Transaction,
    pairs: [['Date', 'Mar 11th, 2026 (Yesterday)'], ['Posting date', 'Not posted'], ['Type', 'Transfer'], ['Status', 'Pending'], ['Category', 'Transfer'], ['Tags', 'Household'], ['From', 'Jo’s wallet'], ['To', 'Jo’s bank'], ['Transfer fee', '₱15.00'], ['Created by', 'Jo T.']],
    buttons: [], receipt: null,
  },
]
export const detailsCase = (id: number): DetailsCase => {
  const found = DETAILS.find((one) => one.row.id === id)
  if (!found) throw new Error(`no details of ${id}`)
  return found
}

/** Fakes the household with `rows`, those after today on Scheduled. */
export async function mockEntries(page: Page, rows: readonly Transaction[]): Promise<void> {
  await mockHousehold(page, { ...withLoan(household), transactions: [...rows] })
  const items: ScheduledList['items'] = rows.filter((row) => row.id === 9801).map((transaction) => ({ kind: 'transaction', day: '2026-03-20', transaction }))
  await addRoutes(page, [apiRoute<ScheduledList>('GET', '/transactions/scheduled', { items, total: items.length, transactions_total: items.length, occurrences_total: 0, occurrences_through: '2026-04-11', auto_post_scheduled: true, next_cursor: null })])
}

/** Opens a row's details on Activity, as `mockEntries` faked it. */
export async function openDetails(page: Page, { row, title }: Pick<DetailsCase, 'row' | 'title'>): Promise<Locator> {
  const scheduled = row.id === 9801
  await openActivity(page, scheduled ? '/transactions?view=scheduled' : '/transactions')
  await (scheduled ? page.getByRole('button', { name: title, exact: true }) : rowById(page, row.id).getByTestId('row-open')).click()
  await expect(detailsWindow(page)).toHaveCount(1)
  await page.waitForLoadState('networkidle')
  return detailsWindow(page)
}

/** Everything an open window says and offers, read at one moment. */
export const readDetails = (panel: Locator): Promise<Omit<DetailsCase, 'kind' | 'row'> & { readOnly: string | null }> =>
  panel.evaluate((root) => {
    const text = (from: ParentNode, part: string): string | null => from.querySelector<HTMLElement>(part)?.innerText.replace(/\s+/g, ' ').trim() ?? null
    const label = text(root, 'label[for="receipt-file"]') as 'Add a receipt' | 'Replace receipt' | null
    return {
      title: text(root, 'h2') ?? '',
      amount: text(root, '[data-fit="amount"]') ?? '',
      pairs: [...root.querySelectorAll('[data-fact]')].map((pair): [string, string] => [text(pair, 'dt') ?? '', text(pair, 'dd') ?? '']),
      buttons: [...root.querySelectorAll<HTMLElement>('[data-testid="details-footer"] button')].map((button) => button.innerText.trim()),
      receipt: label === null ? null : { label, seen: root.querySelector('[data-testid="view-receipt"]') !== null },
      readOnly: text(root, '[data-testid="read-only-note"]'),
    }
  })

/** Scrolls a control to where it is seen, and clear of a sheet's title, which stays over what scrolls on a short phone. */
export async function bringIntoView(control: Locator): Promise<void> {
  await control.scrollIntoViewIfNeeded()
  await control.evaluate((el) => el.scrollIntoView({ block: 'nearest', behavior: 'instant' }))
}

/** Which part of an open window scrolls: all of it on a short screen, or what is between its title and its buttons. */
export const scrolls = (page: Page): Promise<string> =>
  detailsWindow(page).locator('[data-window-scrolls]').evaluateAll((all) => all.map((one) => (one.querySelector('[data-testid="details-footer"]') ? 'all of it' : 'the part between')).join())
