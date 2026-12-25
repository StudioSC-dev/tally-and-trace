// STU-993: Plans for someone who can only look, and for someone who can edit but owns nothing here. The server says who
// may do what (`backend/app/core/access.py`): a viewer gets every flag false, an editor may record, change and delete.
// Goals, budgets and wishlist items are never shared, so those tabs hold nothing of the owner's for either. Every
// figure is made up.
import { expect, test } from '@playwright/test'
import type { Locator, Page } from '@playwright/test'
import type { AccountPermissions, BudgetEntry, FullBudgetEntry, RecordPermissions, Transaction } from '@tally-trace/shared'
import { household, householdDialogRoutes, householdWishlistRoutes, mockHousehold, withDueRows } from './support/fixtures/household'
import type { HouseholdData } from './support/fixtures/household'
import { addRoutes } from './support/mockApi'
import { DUE_URL, expandDue } from './support/transactions'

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

/** The names of what can be pressed inside `scope`, in reading order. */
const pressable = (scope: Locator): Promise<string[]> =>
  scope.locator('button, a[href], [role="switch"], [role="checkbox"], [role="menuitem"]').filter({ visible: true }).evaluateAll((els) =>
    els.map((el) => (el.getAttribute('aria-label') ?? el.textContent ?? '').replace(/\s+/g, ' ').trim()))

const openPlans = async (page: Page, data: HouseholdData): Promise<void> => {
  await mockHousehold(page, data)
  await addRoutes(page, [...householdDialogRoutes(data), ...householdWishlistRoutes([])])
  await page.goto(DUE_URL)
  await expandDue(page)
}
const showDue = async (page: Page, tab: string): Promise<Locator> => {
  await page.getByTestId(`due-tab-${tab}`).click()
  const panel = page.getByTestId(`due-panel-${tab}`)
  await expect(panel).toBeVisible()
  return panel
}
const DUE_TABS = ['due', 'not-posted', 'upcoming', 'subscriptions', 'installments'] as const
/** Moving around the list: its pages, and a scheduled row whose details open. */
const WAYS_ROUND: readonly string[] = ['Previous', '1', '2', '3', 'Next', 'See everything scheduled']
const without = (names: string[], left: readonly string[]): string[] => names.filter((name) => !left.includes(name))
/** What a group of recurring entries offers whoever reads it: its order and its filters. */
const GROUP_CONTROLS: readonly string[] = ['Ascending', 'Descending', 'All', 'Active', 'Paused', 'All accounts']

const tabButton = (page: Page, name: string) => page.locator('main').getByRole('button', { name, exact: true })
const TABS: readonly string[] = ['Recurring', 'Budgets', 'Savings', 'Wishlist']

test('view only', async ({ page }) => {
  await openPlans(page, sharedAs('viewer'))
  const offered: Record<string, string[]> = {}
  for (const tab of DUE_TABS) offered[tab] = without(await pressable(await showDue(page, tab)), WAYS_ROUND)
  const dues = "Condo duesMar 20th, 2026 · Planned₱3,200.00"
  expect(offered, 'the due list offers nothing but a row to read').toEqual({ due: [], 'not-posted': [], upcoming: [dues], subscriptions: [], installments: [] })
  await expect((await showDue(page, 'due')).getByText('Emergency fund top-up'), 'and still says what is due').toBeVisible()

  // The one row that opens shows its details, with no way to change it.
  const upcoming = await showDue(page, 'upcoming')
  await upcoming.getByRole('button', { name: /Condo dues/ }).click()
  const details = page.getByRole('dialog', { name: 'Transaction actions' })
  await expect(details.getByText('Condo dues')).toBeVisible()
  expect(await pressable(details)).toEqual(['Close actions modal'])
  await details.getByRole('button', { name: 'Close actions modal' }).click()
  await expect(details).toHaveCount(0)

  await page.getByTestId('due-section-toggle').click()
  await expect(page.getByText('Netflix Standard')).toBeVisible()
  expect(without(await pressable(page.locator('main')), [...WAYS_ROUND, ...GROUP_CONTROLS, ...TABS]), 'the entries below, and no Add').toEqual(['Show due items'])

  // Goals, budgets and wishes are the reader's own: what they add there is theirs.
  await tabButton(page, 'Budgets').click()
  await expect(tabButton(page, 'Add budget')).toBeVisible()
  expect(without(await pressable(page.locator('main')), TABS)).toEqual(['Add budget'])
  await tabButton(page, 'Savings').click()
  await expect(tabButton(page, 'Add savings goal')).toBeVisible()
  expect(without(await pressable(page.locator('main')), TABS)).toEqual(['Add savings goal'])
  await tabButton(page, 'Wishlist').click()
  await expect(tabButton(page, 'Add your first item')).toBeVisible()
  expect(without(await pressable(page.locator('main')), TABS)).toEqual(['Add wishlist item', 'Add your first item'])
})

test('editor, not the owner', async ({ page }) => {
  await openPlans(page, sharedAs('editor'))
  const offered: Record<string, string[]> = {}
  for (const tab of DUE_TABS) offered[tab] = without(await pressable(await showDue(page, tab)), WAYS_ROUND)
  expect(offered).toEqual({
    due: ['HMO dependent add-on', 'Mark paid', 'Change date', 'Emergency fund top-up', 'Mark paid', 'Change date', 'Meralco February bill, pending', 'Mark posted'],
    'not-posted': ['Lazada order, pending', 'Mark posted'],
    upcoming: ['Palengke run', 'Mark paid', 'Change date', 'Payroll', 'Mark received', 'Change date', 'Condo duesMar 20th, 2026 · Planned₱3,200.00'],
    subscriptions: ['Spotify Duo', 'Charged', 'Posted', 'Change date'],
    installments: ['Laptop, 12 months', 'Review', 'Charged', 'Posted', 'Change date'],
  })

  // Mark paid opens the form with what it confirms, as it does for the owner.
  const due = await showDue(page, 'due')
  await due.getByRole('button', { name: 'Mark paid', exact: true }).first().click()
  const form = page.getByTestId('mark-paid-dialog')
  await expect(form.getByTestId('mark-paid-submit')).toBeEnabled()
  await form.getByRole('button', { name: 'Cancel', exact: true }).click()
  await expect(form).toHaveCount(0)

  await page.getByTestId('due-section-toggle').click()
  await expect(page.getByText('Netflix Standard')).toBeVisible()
  const entries = without(await pressable(page.locator('main')), [...WAYS_ROUND, ...GROUP_CONTROLS, ...TABS])
  expect(entries).toEqual(expect.arrayContaining(['Add recurring entry', 'Netflix Standard', 'Charged', 'Posted', 'Laptop, 12 months', 'Review', 'Phone, 6 months', 'Archive', 'Palengke run', 'Mark paid', 'Payroll', 'Mark received']))
})
