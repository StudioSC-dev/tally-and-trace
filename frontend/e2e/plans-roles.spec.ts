// STU-993: Plans for someone who can only look, and for someone who can edit but owns nothing here. The server says who
// may do what (`backend/app/core/access.py`): a viewer gets every flag false, an editor may record, change and delete.
// Goals, budgets and wishlist items are never shared, so those tabs hold nothing of the owner's for either. Every
// figure is made up.
import { expect, test } from '@playwright/test'
import type { Page } from '@playwright/test'
import type { AccountPermissions, BudgetEntry, FullBudgetEntry, RecordPermissions, Transaction } from '@tally-trace/shared'
import { household, householdDialogRoutes, householdWishlistRoutes, installmentReviewRoutes, mockHousehold, withDueRows } from './support/fixtures/household'
import type { HouseholdData } from './support/fixtures/household'
import { addRoutes } from './support/mockApi'
import { offeredByAll, offeredByEntries, pressable, showDue } from './support/dueOffers'
import { DUE_URL, expandDue, onPhone } from './support/transactions'

test.use({ locale: 'en-US' })

const NONE: RecordPermissions = { can_edit: false, can_delete: false, can_post: false, can_revert: false, can_tag: false }

/** An installment with its last payment made: whoever can edit it can archive it. */
const FINISHED: FullBudgetEntry = {
  view: 'full', id: 9930, entry_type: 'expense', name: 'Phone, 6 months', amount: 1200, currency: 'PHP', cadence: 'monthly', next_occurrence: '2026-04-05',
  lead_time_days: 0, end_mode: 'after_occurrences', max_occurrences: 0, occurrences_paid: 6, anchor_day: 5, kind: 'installment', account_id: 15,
  is_active: false, archived: false, archive_state: null, tags: [], created_at: '2025-08-01T00:00:00',
  permissions: { can_edit: true, can_delete: true, can_post: true, can_revert: false, can_tag: true }, created_by: 'Mara S.',
}

const PARTS = [
  'overduePayable', 'missed', 'tied', 'charged', 'oneOff', 'occurrence', 'incomeOccurrence', 'subscription', 'upcomingFull', 'planReview',
] as const

/** The household as Jun's, shared with Mara as `role`. The card's statement is only sent to those who manage the card. */
const sharedAs = (role: 'viewer' | 'editor'): HouseholdData => {
  const can = role === 'editor'
  const data = withDueRows(household, PARTS)
  const account: AccountPermissions = { can_edit_settings: false, can_manage_shares: false, can_add_transactions: can, can_delete: false, can_view_details: true }
  const records = <T extends Transaction | BudgetEntry>(rows: T[]): T[] => rows.map((row) => (can ? row : { ...row, permissions: NONE }))
  const unposted = data.due.unposted
  const occurrences = <T extends { can_mark_paid: boolean; recordable: boolean; can_review: boolean }>(rows: T[]): T[] =>
    rows.map((row) => (can ? row : { ...row, can_mark_paid: false, recordable: false, can_review: false }))
  return {
    ...data,
    accounts: data.accounts.map((a) => ({ ...a, my_role: role, is_shared: null, owner_id: 2, owner_name: 'Jun R.', permissions: account })),
    transactions: records(data.transactions),
    // One finished installment, which an editor can archive.
    entries: records([...data.entries, FINISHED]),
    occurrences: occurrences(data.occurrences),
    installmentPlans: occurrences(data.installmentPlans),
    allocations: [],
    due: {
      ...data.due,
      payables: data.due.payables.map((p) => (can || p.view === 'limited' ? p : { ...p, can_mark_paid: false })),
      missed: data.due.missed?.map((m) => (can ? m : { ...m, can_mark_paid: false })),
      unposted: unposted && { ...unposted, items: records(unposted.items) },
      upcoming_occurrences: data.due.upcoming_occurrences && { ...data.due.upcoming_occurrences, items: occurrences(data.due.upcoming_occurrences.items) },
      subscription_occurrences: data.due.subscription_occurrences && { ...data.due.subscription_occurrences, items: occurrences(data.due.subscription_occurrences.items) },
    },
  }
}

const openPlans = async (page: Page, data: HouseholdData): Promise<void> => {
  await mockHousehold(page, data)
  await addRoutes(page, [...householdDialogRoutes(data), ...householdWishlistRoutes([]), ...installmentReviewRoutes()])
  await page.goto(DUE_URL)
  await expandDue(page)
}
const without = (names: string[], left: readonly string[]): string[] => names.filter((name) => !left.includes(name))
/** What the list of recurring entries offers whoever reads it, beside its search: the choice of a tag, its order, its status, and the choice of accounts. */
const LIST_CONTROLS: readonly string[] = ['Filters', 'Next due', 'All statuses', 'All accounts']

const tabButton = (page: Page, name: string) => page.locator('main').getByRole('button', { name, exact: true })
const TABS: readonly string[] = ['Recurring', 'Budgets', 'Savings', 'Wishlist']

test('view only', async ({ page }) => {
  await openPlans(page, sharedAs('viewer'))
  // Nothing to press but the rows themselves, which open to be read. A held payment opens nothing: its dialog would offer nothing.
  const reads = (name: string) => ({ row: [name], menu: [], inside: ['Close', 'View account'] })
  const plain = { row: [], menu: [], inside: [] }
  expect(await offeredByAll(page)).toEqual({
    'due: HMO dependent add-on': reads('HMO dependent add-on'),
    'due: Emergency fund top-up': reads('Emergency fund top-up'),
    'due: Meralco February bill, pending': plain,
    'not-posted: Lazada order, pending': plain,
    'upcoming: Palengke run': reads('Palengke run'),
    'upcoming: Payroll': reads('Payroll'),
    'upcoming: Condo dues': { row: ['Condo dues'], menu: [], inside: ['Close actions modal'] },
    'subscriptions: Spotify Duo': reads('Spotify Duo'),
    'installments: Laptop, 12 months': reads('Laptop, 12 months'),
  })

  // An entry below that the reader can't edit opens nothing, and there is no Add.
  const entries = await offeredByEntries(page)
  expect(Object.keys(entries)).toHaveLength(16)
  for (const [name, offered] of Object.entries(entries)) expect(offered, name).toEqual(plain)
  expect(without(await pressable(page.getByTestId('recurring-list')), LIST_CONTROLS)).toEqual([])
  await expect(page.getByTestId('recurring-list').getByTestId('due-notes').first()).toBeVisible()
  await expect(tabButton(page, 'Add recurring entry')).toHaveCount(0)

  // Goals, budgets and wishes are the reader's own: what they add there is theirs.
  await tabButton(page, 'Budgets').click()
  await expect(page.getByTestId('budgets-empty')).toBeVisible()
  expect(without(await pressable(page.locator('main')), TABS)).toEqual(['Add budget'])
  await tabButton(page, 'Savings').click()
  await expect(page.getByTestId('ranked-goals-empty')).toBeVisible()
  expect(without(await pressable(page.locator('main')), TABS)).toEqual(['Add savings goal'])
  await tabButton(page, 'Wishlist').click()
  await expect(tabButton(page, 'Add an item')).toBeVisible()
  expect(without(await pressable(page.locator('main')), TABS)).toEqual(['Add wishlist item', 'Add an item'])
})

test('editor, not the owner', async ({ page }) => {
  await openPlans(page, sharedAs('editor'))
  const wide = !onPhone(page)
  /** An entry's row: its main button, the menu on a wide screen, and all of it in the details. */
  const entry = (name: string, main: string, second: string[] = []) => {
    const more = ['Change amount or account', 'Change date', 'Edit recurring entry']
    return { row: wide ? [name, main, `More for ${name}`] : [name, `${main}: ${name}`], menu: wide ? more : [], inside: ['Close', main, ...second, ...more, 'View account'] }
  }
  const held = (name: string) => ({ row: [name, wide ? 'Mark posted' : `Mark posted: ${name}`], menu: [], inside: ['Close actions modal', 'Upload receipt', 'Mark as posted', 'Edit transaction', 'Delete transaction'] })
  const laptop = entry('Laptop, 12 months', 'Review', ['Charged', 'Posted'])
  expect(await offeredByAll(page)).toEqual({
    'due: HMO dependent add-on': entry('HMO dependent add-on', 'Mark paid'),
    'due: Emergency fund top-up': entry('Emergency fund top-up', 'Mark paid'),
    'due: Meralco February bill, pending': held('Meralco February bill, pending'),
    'not-posted: Lazada order, pending': held('Lazada order, pending'),
    'upcoming: Palengke run': entry('Palengke run', 'Mark paid'),
    'upcoming: Payroll': entry('Payroll', 'Mark received'),
    'upcoming: Condo dues': { ...held('Condo dues'), row: ['Condo dues'] },
    'subscriptions: Spotify Duo': entry('Spotify Duo', 'Charged', ['Posted']),
    // Its press opens the review itself, with everything else its row could do.
    'installments: Laptop, 12 months': { ...laptop, inside: ['Close', 'Move the next date instead', 'Record 1 month and turn on auto-post', ...laptop.inside.filter((name) => name !== 'Close' && name !== 'Review'), 'Cancel'] },
  })

  // Mark paid opens the form with what it confirms, as it does for the owner.
  const due = await showDue(page, 'due')
  await due.getByTestId('due-mark-paid').first().click()
  const form = page.getByTestId('mark-paid-dialog')
  await expect(form.getByTestId('mark-paid-submit')).toBeEnabled()
  await form.getByRole('button', { name: 'Cancel', exact: true }).click()
  await expect(form).toHaveCount(0)

  // Each entry below has its one button at most, and the rest in its menu or its details.
  await expect(tabButton(page, 'Add recurring entry')).toBeVisible()
  /** One with nothing to record now. */
  const kept = (name: string, more: string[] = []) => ({
    row: wide ? [name, `More for ${name}`] : [name],
    menu: wide ? ['Edit recurring entry'] : [],
    inside: ['Close', 'Edit recurring entry', ...more, 'View account'],
  })
  const bills = ['Palengke run', 'Yaya salary', 'Globe Postpaid', 'HMO dependent add-on', 'Maynilad water', 'Rent', 'PLDT Fibr', 'Emergency fund top-up', 'Meralco']
  expect(await offeredByEntries(page)).toEqual({
    Payroll: entry('Payroll', 'Mark received'),
    ...Object.fromEntries(bills.map((name) => [name, entry(name, 'Mark paid')])),
    'Gym membership': kept('Gym membership'),
    'Disney+ Premium': kept('Disney+ Premium'),
    'Spotify Duo': entry('Spotify Duo', 'Charged', ['Posted']),
    'Netflix Standard': entry('Netflix Standard', 'Charged', ['Posted']),
    'Laptop, 12 months': laptop,
    'Phone, 6 months': kept('Phone, 6 months', ['Archive']),
  })
})
