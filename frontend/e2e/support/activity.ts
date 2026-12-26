// STU-996: Activity's rows for its tests, one for each fact a row can say, and what holds the API's replies.
import { expect } from '@playwright/test'
import type { Locator, Page } from '@playwright/test'
import type { FullTransaction, LimitedTransaction, Payable, PayableOrEvent, Transaction } from '@tally-trace/shared'
import { household } from './fixtures/household'
import type { HouseholdData } from './fixtures/household'

const account = (name: string): number => {
  const found = household.accounts.find((one) => one.name === name)
  if (!found) throw new Error(`no account ${name}`)
  return found.id
}
const category = (name: string): number => household.categories.find((one) => one.name === name)?.id ?? -1
export const [PAYROLL, WALLET, CARD, JOINT] = [account('BPI Payroll'), account('GCash'), account('HSBC Red Mastercard'), account('BDO Joint household')]
const RENT = household.entries.find((entry) => entry.view === 'full' && entry.name === 'Rent')?.id ?? -1
const HOUSEHOLD_TAG = household.tags.filter((tag) => tag.name === 'Household')
const PLAIN = household.transactions.find((t) => t.view === 'full' && t.description === 'Grab to Makati') as FullTransaction

/** One posted expense of 100 pesos on the wallet, changed by `patch`. */
export const expense = (id: number, day: string, description: string, patch: Partial<FullTransaction> = {}): FullTransaction => ({
  ...PLAIN, id, description, amount: 100, transaction_date: `${day}T00:00:00`, created_at: `${day}T09:00:00`, account_id: WALLET, category_id: category('Transport'), ...patch,
})
export const move = (id: number, day: string, description: string, patch: Partial<FullTransaction> = {}): FullTransaction =>
  expense(id, day, description, { transaction_type: 'transfer', account_id: PAYROLL, transfer_from_account_id: PAYROLL, transfer_to_account_id: WALLET, category_id: undefined, amount: 10000, ...patch })

/** Someone else's entry that the reader may only partly see. */
export const limited = (id: number, day: string, description: string, patch: Partial<LimitedTransaction> = {}): LimitedTransaction => ({
  view: 'limited', id, permissions: { can_post: false, can_edit: false, can_delete: false, can_revert: false, can_tag: false }, created_by: 'Jo T.',
  date: `${day}T00:00:00`, display_description: description, amount: 320, transfer_fee: null, currency: 'PHP', transaction_type: 'debit', is_posted: true,
  category_name: 'Transport', account: { id: null, name: 'Jo’s wallet' }, counterpart: null, tags: [], ...patch,
})

/** Where one row says each of its facts: the table's cells and the phone's second line, lines split by " | ". */
export interface RowFacts {
  row: Transaction
  date: string
  what: string
  account: string
  category: string
  amount: string
  /** The phone's lines: the name's, and the second one. */
  phone: { first: string; second: string }
}

export const LONG_NAME = 'A very long name for a purchase that would never fit on one line of any screen this app is opened on'
export const FACTS: readonly RowFacts[] = [
  {
    row: expense(9601, '2026-03-12', 'March rent', { amount: 22000, account_id: PAYROLL, category_id: category('Rent'), budget_entry_id: RENT, is_recurring: true, is_reconciled: true, posting_date: '2026-03-14T00:00:00', tags: HOUSEHOLD_TAG }),
    date: 'Mar 12 | Posted Mar 14', what: 'March rent | Household | Rent (Monthly) · Reconciled', account: 'BPI Payroll', category: 'Rent', amount: '₱22,000.00',
    phone: { first: 'March rent | +1', second: 'BPI Payroll · Rent' },
  },
  {
    row: move(9602, '2026-03-12', 'Savings move', { transfer_fee: 25 }),
    date: 'Mar 12', what: 'Savings move', account: 'BPI Payroll | to GCash', category: 'Transfer | Fee ₱25.00', amount: '₱10,000.00',
    phone: { first: 'Savings move', second: 'BPI Payroll to GCash · Transfer · Fee ₱25.00' },
  },
  {
    row: move(9603, '2026-03-12', 'Free move', { transfer_fee: 0, amount: 50 }),
    date: 'Mar 12', what: 'Free move', account: 'BPI Payroll | to GCash', category: 'Transfer', amount: '₱50.00',
    phone: { first: 'Free move', second: 'BPI Payroll to GCash · Transfer' },
  },
  {
    row: expense(9604, '2026-03-11', 'Hotel in Osaka', { is_posted: false, projected_amount: 120, projected_currency: 'USD' }),
    date: 'Mar 11', what: 'Hotel in Osaka | Pending', account: 'GCash', category: 'Transport', amount: '$120.00 | Projected $120.00',
    phone: { first: 'Hotel in Osaka | Pending', second: 'GCash · Transport' },
  },
  {
    row: expense(9605, '2026-03-11', 'Airport coffee', { original_amount: 8.5, original_currency: 'USD' }),
    date: 'Mar 11', what: 'Airport coffee', account: 'GCash', category: 'Transport', amount: '₱100.00 | Original $8.50',
    phone: { first: 'Airport coffee', second: 'GCash · Transport' },
  },
  {
    // An amount with no currency says nothing, nor does what was planned for a row that is posted.
    row: expense(9606, '2026-03-11', '', { transaction_type: 'credit', amount: 41250.5, category_id: undefined, original_amount: 8.5, original_currency: undefined, projected_amount: 9, projected_currency: 'USD', posting_date: '2026-03-11T00:00:00' }),
    date: 'Mar 11', what: 'Untitled transaction', account: 'GCash', category: 'Uncategorized', amount: '+₱41,250.50',
    phone: { first: 'Untitled transaction', second: 'GCash · Uncategorized' },
  },
  {
    row: expense(9607, '2026-03-10', LONG_NAME, { amount: 1234567.89, account_id: JOINT, category_id: 424242 }),
    date: 'Mar 10', what: LONG_NAME, account: 'BDO Joint household | by Mara S.', category: 'Uncategorized', amount: '₱1,234,567.89',
    phone: { first: LONG_NAME, second: 'BDO Joint household · by Mara S. · Uncategorized' },
  },
]
/** With every field a limited reply can have, and none of those it lacks. */
export const LIMITED_FACTS: readonly RowFacts[] = [
  {
    row: limited(9621, '2026-03-12', 'Shared taxi'),
    date: 'Mar 12', what: 'Shared taxi', account: 'Jo’s wallet | by Jo T.', category: 'Transport', amount: '₱320.00',
    phone: { first: 'Shared taxi', second: 'Jo’s wallet · by Jo T. · Transport' },
  },
  {
    row: limited(9622, '2026-03-11', 'Sent', { transaction_type: 'transfer', transfer_fee: 15, is_posted: false, category_name: null, counterpart: { id: null, name: 'Jo’s bank' }, tags: HOUSEHOLD_TAG }),
    date: 'Mar 11', what: 'Sent | Pending | Household', account: 'Jo’s wallet | to Jo’s bank | by Jo T.', category: 'Transfer | Fee ₱15.00', amount: '₱320.00',
    phone: { first: 'Sent | Pending | +1', second: 'Jo’s wallet to Jo’s bank · by Jo T. · Transfer · Fee ₱15.00' },
  },
]

export const withRows = (transactions: Transaction[]): HouseholdData => ({ ...household, transactions })
/** An account in dollars, for a day with two currencies. */
export const DOLLARS = 990
export const withDollarAccount = (data: HouseholdData): HouseholdData => ({ ...data, accounts: [...data.accounts, { ...data.accounts.find((one) => one.id === WALLET)!, id: DOLLARS, name: 'Dollar wallet', currency: 'USD' }] })

/** A bill of Plans' "To pay by", for the line about bills. */
export const bill = (name: string, due_date: string, overdue = false): Payable => ({ ...(household.payables[1] as Payable), name, due_date, original_date: undefined, overdue })
export const withBills = (data: HouseholdData, payables: PayableOrEvent[]): HouseholdData => ({ ...data, snapshot: { ...data.snapshot, payables } })

export const listRows = (page: Page): Locator => page.locator('main').getByTestId('row')
export const rowById = (page: Page, id: number): Locator => page.locator(`[data-testid="row"][data-transaction-id="${id}"]`)
/** An element's text with its lines split by " | ". A row's second line is one, though its parts are laid out side by side. */
export const linesOf = async (element: Locator): Promise<string> =>
  (await element.evaluate((node) => {
    const text = (node as HTMLElement).innerText
    const line = 'p[data-testid="row-meta"]'
    if (node.matches(line)) return node.textContent ?? ''
    const second = node.querySelector<HTMLElement>(line)
    return second ? text.replace(second.innerText, second.textContent ?? '') : text
  }))
    .split(/[\n\t]+/).map((line) => line.trim()).filter(Boolean).join(' | ')

export interface HeldReply {
  /** What was asked for: the path after `/api/v1`, with its query. */
  asked: string
  /** Lets it go, and waits until the page has it. */
  let: () => Promise<void>
}

/** Holds the replies to reads until each is let go, in any order. What is asked after `open()` is answered at once. */
export async function holdReads(page: Page, held: (path: string) => boolean = () => true): Promise<{ replies: HeldReply[]; open: () => void }> {
  const replies: HeldReply[] = []
  let opened = false
  await page.route('**/api/v1/**', async (route) => {
    const url = new URL(route.request().url())
    const path = url.pathname.replace(/^\/api\/v1/, '')
    const request = route.request()
    if (request.method() === 'GET' && !opened && held(path))
      await new Promise<void>((go) =>
        replies.push({
          asked: path + url.search,
          let: async () => {
            go()
            await (await request.response())?.finished()
          },
        }),
      )
    await route.fallback()
  })
  return {
    replies,
    open: () => {
      opened = true
      for (const reply of replies) void reply.let().catch(() => undefined)
    },
  }
}

export async function openActivity(page: Page, address = '/transactions'): Promise<void> {
  await page.goto(address)
  await expect(page.getByRole('heading', { level: 1, name: 'Activity' })).toBeVisible({ timeout: 15_000 })
}
