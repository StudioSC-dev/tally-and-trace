// STU-993: Plans' four tabs, for the test every page takes: their states, and their dialogs, menus and
// actions, listed by name for the five rules. Every figure is made up.
import { expect } from '@playwright/test'
import type { Locator, Page } from '@playwright/test'
import { avatarButton } from './avatarMenu'
import { goalRow, openBudget, openGoal } from './budgets'
import { DIALOGS, dialogRoutes, openCase, panelOf } from './dialogs'
import { dueRowRoutes, emptyHousehold, household, householdDialogRoutes, householdWishlistRoutes, mockHousehold, reviewPlanEntry, withDueRows } from './fixtures/household'
import { IDS, ITEMS, PLAN_TWO_CURRENCIES, outlookOf } from './fixtures/wishlistPlan'
import { addRoutes, apiRoute, errorRoute } from './mockApi'
import type { ActionRule, DialogRule, RuleCase } from './pageRules'
import type { PageCase, PageState } from './pageStates'
import { FIELD, chooseIn } from './select'
import { tagFilterRule } from './tagFilter'
import { chooseFromRow, DUE_URL, entryRow, expandDue, filterDue, onPhone, openDetails, pressRowAction } from './transactions'
import { openWish, purchase, wishRow } from './wishlist'

const LISTED = withDueRows(household, ['overduePayable', 'statementPostable', 'oneOff', 'occurrence', 'planReview'])
/** An installment that posts by itself, and one paid in full. */
const POSTS = { ...reviewPlanEntry, id: 9941, name: 'Aircon, 12 months', auto_post_enabled: true, installment_reviewed: true }
const PAID_OFF = { ...reviewPlanEntry, id: 9942, name: 'Phone, 6 months', max_occurrences: 0, occurrences_paid: 6, is_active: false }
const DATA = { ...LISTED, entries: [...LISTED.entries.filter((e) => e.view !== 'limited' && ['Emergency fund top-up', 'Netflix Standard'].includes(e.name)), POSTS, PAID_OFF] }
/** What the tab reads for itself, and what the due list does. */
const READS = ['/dashboard/due', '/budget-entries/installment-plans', '/budget-entries/'] as const

export const PLANS_CASES: readonly PageCase[] = [
  {
    name: 'plans, recurring',
    open: async (page: Page, state: PageState) => {
      const data = state === 'empty' ? emptyHousehold : DATA
      await mockHousehold(page, data)
      await addRoutes(page, [...householdDialogRoutes(data), ...dueRowRoutes(data), ...householdWishlistRoutes()])
      for (const path of READS) {
        if (state === 'error') await addRoutes(page, [errorRoute('GET', path, 500, 'boom')])
        // Never answered, so the page stays in its loading state. The names the rows are read with are there.
        if (state === 'loading') await page.route((url) => url.pathname === `/api/v1${path}` && !(path === '/budget-entries/' && url.searchParams.get('is_active') === 'true'), () => undefined)
      }
      await page.goto(DUE_URL)
      await expect(page.getByRole('heading', { level: 1, name: 'Plans' })).toBeVisible({ timeout: 15_000 })
    },
    proof: {
      empty: (page) => ({
        'nothing left to pay': page.getByText('Nothing left to pay'),
        'the total of nothing': page.getByTestId('to-pay-total').filter({ hasText: '₱0.00' }),
        'the way to a first entry': page.getByRole('button', { name: 'Add a recurring entry', exact: true }),
      }),
      loading: (page) => ({ 'the outline of the total': page.getByTestId('to-pay-pending'), 'the outline of the rows': page.getByTestId('due-rows-outline') }),
      error: (page) => ({ 'the total not known': page.getByTestId('to-pay-unknown'), 'the message': page.getByText('Could not load what is due.'), 'Try again': page.getByTestId('due-load-failed').getByRole('button', { name: 'Try again' }) }),
    },
    figures: (page) => ({
      leading: page.locator('[data-testid="to-pay-total"], [data-testid="to-pay-pending"], [data-testid="to-pay-unknown"]'),
      others: page.locator('[data-testid="to-pay-other"], [data-testid="due-amount"]'),
    }),
  },
]

const openPlans = async (page: Page): Promise<void> => {
  await mockHousehold(page, DATA)
  await addRoutes(page, [...dueRowRoutes(DATA), ...dialogRoutes(DATA)])
  await page.goto(DUE_URL)
  await expandDue(page)
  await page.waitForLoadState('networkidle')
}
const rowOf = (page: Page, name: string): Locator => page.getByTestId('due-list').getByTestId('due-row').filter({ hasText: name })
const [BILL, CARD, HELD, PLAN] = ['Emergency fund top-up', 'HSBC Red Mastercard statement', 'Lazada order, pending', 'Laptop, 12 months']

/** A dialog from the list every one is on, as this page opens it. */
const listed = (name: string, form?: DialogRule['form']): DialogRule => {
  const d = DIALOGS.find((one) => one.name === name)
  if (!d) throw new Error(`no dialog ${name}`)
  return {
    name,
    open: async (page) => {
      await d.ready(page)
      await page.waitForLoadState('networkidle')
    },
    show: async (page) => void (await openCase(page, d)),
    panel: (page) => panelOf(page, d),
    close: (page) => page.keyboard.press('Escape'),
    form,
  }
}

const act = (name: string, method: string, path: RegExp, open: ActionRule['open'], more: Partial<ActionRule> = {}): ActionRule => ({ name, method, path, open: async (page) => { await openPlans(page); return open(page) }, ...more })
/** What sends nothing is watched for any request at all. */
const ANY = /\/api\/v1\//

const RECURRING: RuleCase = {
  name: 'plans, recurring',
  open: openPlans,
  dialogs: [
    tagFilterRule(openPlans),
    listed('due details'),
    listed('mark paid', { last: (page) => page.getByTestId('mark-paid-date'), main: (page) => page.getByTestId('mark-paid-submit') }),
    listed('card payment', { last: (page) => page.getByTestId('card-pay-date'), main: (page) => page.getByTestId('card-pay-submit') }),
    listed('change date', { last: (page) => page.getByTestId('force-date-input'), main: (page) => page.getByTestId('force-date-save') }),
    listed('installment review'),
    {
      name: 'a held payment',
      open: async (page) => {
        await openPlans(page)
        await filterDue(page, 'not-posted')
      },
      show: (page) => rowOf(page, HELD).locator('button[data-row-title]').click(),
      panel: (page) => page.getByTestId('transaction-details'),
      close: (page) => page.keyboard.press('Escape'),
    },
  ],
  menus: [
    { name: 'User menu', button: avatarButton },
    // On a touch screen its choices are in the details.
    { name: "a due row's More", button: (page) => rowOf(page, BILL).getByTestId('due-more'), mouseOnly: true },
    ...[BILL, 'Netflix Standard', POSTS.name, PAID_OFF.name].map((name) => ({ name: `More on the entry ${name}`, button: (page: Page) => entryRow(page, name).getByTestId('due-more'), mouseOnly: true })),
  ],
  actions: [
    act('filter', 'GET', ANY, async (page) => (onPhone(page) ? page.getByTestId('due-filter') : page.getByTestId('due-tab-upcoming')), {
      sends: 0,
      press: async (page) => void (onPhone(page) ? await chooseIn(page.getByTestId('due-filter'), 'upcoming') : await page.getByTestId('due-tab-upcoming').click()),
    }),
    act('open the details', 'GET', ANY, async (page) => rowOf(page, BILL).locator('button[data-row-title]'), { sends: 0 }),
    act('mark paid', 'POST', /\/budget-entries\/\d+\/materialize$/, async (page) => {
      await pressRowAction(rowOf(page, BILL), 'due-mark-paid')
      return page.getByTestId('mark-paid-submit')
    }),
    act('pay a card', 'POST', /\/cards\/\d+\/pay/, async (page) => {
      await pressRowAction(rowOf(page, CARD), 'due-pay')
      return page.getByTestId('card-pay-submit')
    }),
    act('post the due installments', 'POST', /\/budget-entries\/post-due-installments$/, async (page) => {
      await openDetails(rowOf(page, CARD))
      return page.getByTestId('due-details-due-unposted-post')
    }),
    act('change a date', 'PUT', /\/budget-entries\/\d+\//, async (page) => {
      await chooseFromRow(rowOf(page, BILL), 'Change date')
      await page.getByTestId('force-date-input').fill('2026-03-20')
      return page.getByTestId('force-date-save')
    }),
    act('post a held payment', 'PUT', /\/transactions\/\d+$/, async (page) => {
      await filterDue(page, 'not-posted')
      await rowOf(page, HELD).locator('[data-due-main]').click()
      return page.getByRole('button', { name: 'Save posted amount' })
    }),
    act('review an installment', 'POST', /\/budget-entries\/\d+\/auto-post/, async (page) => {
      await filterDue(page, 'installments')
      await rowOf(page, PLAN).locator('[data-due-main]').click()
      return page.getByTestId('installment-review-submit')
    }),
    // All recurring entries.
    act('filter the entries', 'GET', ANY, async (page) => {
      await entryRow(page, 'Netflix Standard').waitFor()
      const status = page.getByTestId('recurring-status')
      // Clear of a phone's tab bar, which would take the second press.
      await status.evaluate((element) => element.scrollIntoView({ block: 'center' }))
      return status
    }, { sends: 0, press: async (page) => void (await chooseIn(page.getByTestId('recurring-status'), 'paused')) }),
    act("record an entry's payment", 'POST', /\/budget-entries\/\d+\/materialize$/, async (page) => {
      await pressRowAction(entryRow(page, 'Netflix Standard'), 'entry-charged-button')
      return page.getByTestId('mark-paid-submit')
    }),
    act('turn auto-post off', 'POST', /\/budget-entries\/\d+\/auto-post$/, async (page) => {
      await openDetails(entryRow(page, POSTS.name))
      return page.getByTestId('due-details-auto-post-off')
    }),
    act('archive an installment', 'POST', /\/budget-entries\/\d+\/archive$/, async (page) => {
      await openDetails(entryRow(page, PAID_OFF.name))
      return page.getByTestId('due-details-archive')
    }),
  ],
}

// ─── The wishlist ───────────────────────────────────────────────────────────────────────────────

const WISHLIST_URL = '/allocations?tab=wishlist'
const BOUGHT = { ...ITEMS[0], id: 991, name: 'Office chair', is_purchased: true, purchased_at: '2026-03-02T09:00:00Z' }
/** The list with its figures in two currencies, each item's outlook, and one bought item. */
const wishes = [
  ...householdWishlistRoutes([...ITEMS, BOUGHT]),
  apiRoute('GET', '/wishlist/plan', PLAN_TWO_CURRENCIES),
  ...ITEMS.map((item) => apiRoute('GET', `/wishlist/${item.id}/outlook`, outlookOf(item, 18000))),
]
const openWishes = async (page: Page): Promise<void> => {
  await mockHousehold(page, household)
  await addRoutes(page, [...dialogRoutes(household), ...wishes])
  await page.goto(WISHLIST_URL)
  await wishRow(page, DESK).waitFor()
  await page.waitForLoadState('networkidle')
}
const DESK = ITEMS.find((item) => item.id === IDS.desk)!.name

export const WISHLIST_CASE: PageCase = {
  name: 'plans, wishlist',
  open: async (page, state) => {
    await mockHousehold(page, household)
    await addRoutes(page, [...householdDialogRoutes(household), ...householdWishlistRoutes([])])
    for (const path of ['/wishlist/', '/wishlist/plan']) {
      if (state === 'error') await addRoutes(page, [errorRoute('GET', path, 500, 'boom')])
      if (state === 'loading') await page.route((url) => url.pathname === `/api/v1${path}`, () => undefined)
    }
    await page.goto(WISHLIST_URL)
    await expect(page.getByRole('heading', { level: 1, name: 'Plans' })).toBeVisible({ timeout: 15_000 })
  },
  proof: {
    empty: (page) => ({ 'nothing on the list': page.getByText('Nothing on the list'), 'the way to a first item': page.getByRole('button', { name: 'Add an item', exact: true }) }),
    loading: (page) => ({ 'the outline of the list': page.getByTestId('wishlist-panel').getByTestId('outline').filter({ hasText: 'Loading your wishlist' }) }),
    error: (page) => ({ 'the message': page.getByText("Couldn't load your wishlist", { exact: true }), 'Try again': page.getByTestId('wishlist-retry'), "the figures' message": page.getByTestId('wishlist-plan-failed') }),
  },
  // None of the three has a figure. The full list does: see WISHLIST_FULL.
  figures: null,
}

/** The full list, where "Free for the wishlist" leads: one currency's own, over the other currency's and every price. */
export const WISHLIST_FULL: PageCase = {
  name: 'plans, wishlist, full',
  open: openWishes,
  proof: { empty: () => ({}), loading: () => ({}), error: () => ({}) },
  figures: (page) => {
    const figures = page.getByTestId('wishlist-figures')
    return { leading: figures.getByTestId('flow-PHP').getByTestId('flow-free').locator('dd'), others: figures.getByTestId('flow-USD').locator('dd').or(page.getByTestId('wishlist-cost')) }
  },
}

const asks = (name: string, show: (page: Page) => Promise<void>): DialogRule => ({ name, open: openWishes, show, panel: (page) => page.getByTestId('confirm-dialog'), close: (page) => page.getByTestId('confirm-dialog-cancel').click() })
const wish = (name: string, method: string, path: RegExp, open: ActionRule['open'], more: Partial<ActionRule> = {}): ActionRule => ({ name, method, path, open: async (page) => { await openWishes(page); return open(page) }, ...more })
const inItem = async (page: Page, name: string): Promise<Locator> => (await openWish(page, DESK)).getByRole('button', { name, exact: true })
const unmark = async (page: Page): Promise<void> => {
  await page.getByLabel('Show purchased').check()
  await purchase(wishRow(page, BOUGHT.name)).click()
}

const WISHLIST: RuleCase = {
  name: 'plans, wishlist',
  open: openWishes,
  dialogs: [
    { name: 'an item', open: openWishes, show: async (page) => void (await openWish(page, DESK)), panel: (page) => page.getByTestId('wishlist-details'), close: (page) => page.keyboard.press('Escape') },
    listed('wishlist item form', { last: (page) => page.getByRole('dialog').locator('textarea').last(), main: (page) => page.getByRole('dialog').getByRole('button', { name: 'Add', exact: true }) }),
    asks('delete an item', async (page) => (await inItem(page, 'Delete')).click()),
    asks('mark as not purchased', unmark),
  ],
  menus: [{ name: 'User menu', button: avatarButton }],
  actions: [
    wish('mark purchased, on the row', 'PUT', /\/wishlist\/\d+$/, async (page) => purchase(wishRow(page, DESK))),
    wish('mark purchased, in the item', 'PUT', /\/wishlist\/\d+$/, (page) => inItem(page, 'Mark purchased')),
    wish('mark as not purchased', 'PUT', /\/wishlist\/\d+$/, async (page) => {
      await unmark(page)
      return page.getByTestId('confirm-dialog-confirm')
    }),
    wish('delete an item', 'DELETE', /\/wishlist\/\d+$/, async (page) => {
      await (await inItem(page, 'Delete')).click()
      return page.getByTestId('confirm-dialog-confirm')
    }),
  ],
}

// ─── Budgets and Savings ────────────────────────────────────────────────────────────────────────

const [BUDGET, GOAL] = ['Dining out', 'Japan trip, October']
const PAUSED_GOAL = { ...household.allocations.find((a) => a.name === GOAL)!, id: 992, name: 'Piano', is_active: false }
const ALLOCATIONS = { ...household, allocations: [...household.allocations, PAUSED_GOAL] }
const openTab = async (page: Page, tab: 'budgets' | 'savings'): Promise<void> => {
  await mockHousehold(page, ALLOCATIONS)
  await addRoutes(page, dialogRoutes(ALLOCATIONS))
  await page.goto(`/allocations?tab=${tab}`)
  await page.locator('[data-testid="budget-card"], [data-testid="other-goal"]').first().waitFor()
  await page.waitForLoadState('networkidle')
}
const openBudgets = (page: Page): Promise<void> => openTab(page, 'budgets')
const openGoals = (page: Page): Promise<void> => openTab(page, 'savings')

/** The three states of a tab, with what it reads for itself failing or never answered. */
const tabState = (tab: 'budgets' | 'savings', reads: readonly string[]) => async (page: Page, state: PageState): Promise<void> => {
  const data = state === 'empty' ? { ...household, allocations: [] } : household
  await mockHousehold(page, data)
  await addRoutes(page, dialogRoutes(data))
  for (const path of reads) {
    if (state === 'error') await addRoutes(page, [errorRoute('GET', path, 500, 'boom')])
    if (state === 'loading') await page.route((url) => url.pathname === `/api/v1${path}`, () => undefined)
  }
  await page.goto(`/allocations?tab=${tab}`)
  await expect(page.getByRole('heading', { level: 1, name: 'Plans' })).toBeVisible({ timeout: 15_000 })
}

export const BUDGETS_CASE: PageCase = {
  name: 'plans, budgets',
  open: tabState('budgets', ['/allocations/']),
  proof: {
    empty: (page) => ({ 'no budgets': page.getByText('No budgets yet', { exact: true }), 'the way to a first one': page.getByRole('button', { name: 'Set a budget', exact: true }) }),
    loading: (page) => ({ 'the outline of the number': page.getByTestId('plan-figure-pending'), 'the outline of the cards': page.getByTestId('allocations-outline') }),
    error: (page) => ({ 'the message': page.getByText("Couldn't load your budgets", { exact: true }), 'Try again': page.getByTestId('allocations-retry') }),
  },
  // None of the three has a figure. The full list does: see BUDGETS_FULL.
  figures: null,
}

export const SAVINGS_CASE: PageCase = {
  name: 'plans, savings',
  open: tabState('savings', ['/allocations/', '/allocations/ranked']),
  proof: {
    empty: (page) => ({ 'no goals': page.getByText('No savings goals yet', { exact: true }), 'the way to a first one': page.getByRole('button', { name: 'Add a goal', exact: true }) }),
    loading: (page) => ({ 'the outline of the number': page.getByTestId('plan-figure-pending'), 'the outline of the goals': page.getByTestId('outline').filter({ hasText: 'Loading savings goals' }) }),
    error: (page) => ({ 'the message': page.getByText("Couldn't load your savings goals", { exact: true }), 'Try again': page.getByTestId('ranked-goals-retry') }),
  },
  figures: null,
}

const noProof: PageCase['proof'] = { empty: () => ({}), loading: () => ({}), error: () => ({}) }
/** The number each tab leads with, over every other on it, those of an open budget included. */
export const BUDGETS_FULL: PageCase = {
  name: 'plans, budgets, full',
  open: async (page) => {
    await openBudgets(page)
    await openBudget(page, BUDGET)
  },
  proof: noProof,
  figures: (page) => ({ leading: page.getByTestId('plan-figure-main').locator('span').first(), others: page.locator('[data-testid="budget-card"] :is([data-part="left"], [data-testid^="card-"])') }),
}
export const SAVINGS_FULL: PageCase = {
  name: 'plans, savings, full',
  open: openGoals,
  proof: noProof,
  figures: (page) => ({ leading: page.getByTestId('plan-figure-main').locator('span').first(), others: page.locator('[data-testid="goal-saved"], [data-testid="ranked-goal-pace"], [data-testid="ranked-goal-underfunded"]') }),
}

const onBudgets = (name: string, method: string, path: RegExp, open: ActionRule['open'], more: Partial<ActionRule> = {}): ActionRule => ({ name, method, path, open: async (page) => { await openBudgets(page); return open(page) }, ...more })
const onGoals = (name: string, method: string, path: RegExp, open: ActionRule['open'], more: Partial<ActionRule> = {}): ActionRule => ({ name, method, path, open: async (page) => { await openGoals(page); return open(page) }, ...more })
const confirming = (page: Page): Locator => page.getByTestId('confirm-dialog-confirm')
const question = (name: string, open: DialogRule['open'], show: DialogRule['show']): DialogRule => ({ name, open, show, panel: (page) => page.getByTestId('confirm-dialog'), close: (page) => page.getByTestId('confirm-dialog-cancel').click() })
const firstText: NonNullable<DialogRule['form']>['last'] = (page) => page.getByRole('dialog').locator(`input, ${FIELD}, textarea, .seg`).filter({ visible: true }).last()
const ONE = /\/allocations\/\d+$/

const BUDGETS: RuleCase = {
  name: 'plans, budgets',
  open: openBudgets,
  dialogs: [
    listed('envelope history'),
    listed('allocation form', { last: firstText, main: (page) => page.getByRole('dialog').getByRole('button', { name: 'Create budget envelope', exact: true }) }),
    question('delete a budget', openBudgets, async (page) => (await openBudget(page, BUDGET)).getByTestId('budget-delete').click()),
  ],
  menus: [{ name: 'User menu', button: avatarButton }],
  actions: [
    // It opens on the press, and only reads its own figures again.
    onBudgets('open a budget', 'PUT', ANY, async (page) => page.getByTestId('budget-card').first().locator('button[aria-expanded]'), { sends: 0 }),
    onBudgets('pause a budget', 'PUT', ONE, async (page) => (await openBudget(page, BUDGET)).getByTestId('budget-toggle')),
    onBudgets('delete a budget', 'DELETE', ONE, async (page) => {
      await (await openBudget(page, BUDGET)).getByTestId('budget-delete').click()
      return confirming(page)
    }),
  ],
}

const SAVINGS: RuleCase = {
  name: 'plans, savings',
  open: openGoals,
  dialogs: [
    listed('allocation actions'),
    {
      name: 'the form of a goal',
      open: openGoals,
      show: (page) => page.getByRole('button', { name: 'Add savings goal', exact: true }).click(),
      panel: (page) => page.getByRole('dialog', { name: 'Create savings tracker' }),
      close: (page) => page.keyboard.press('Escape'),
      form: { last: firstText, main: (page) => page.getByRole('dialog').getByRole('button', { name: 'Create savings tracker', exact: true }) },
    },
    question('delete a goal', openGoals, async (page) => (await openGoal(page, GOAL)).getByRole('button', { name: 'Delete allocation', exact: true }).click()),
  ],
  menus: [{ name: 'User menu', button: avatarButton }],
  actions: [
    onGoals('move a goal', 'PUT', /\/allocations\/ranked$/, async (page) => goalRow(page, GOAL).getByTestId('ranked-goal-down')),
    onGoals('pause a goal', 'PUT', ONE, async (page) => (await openGoal(page, GOAL)).getByTestId('goal-toggle')),
    onGoals('resume a goal', 'PUT', ONE, async (page) => (await openGoal(page, PAUSED_GOAL.name)).getByTestId('goal-toggle')),
    onGoals('delete a goal', 'DELETE', ONE, async (page) => {
      await (await openGoal(page, GOAL)).getByRole('button', { name: 'Delete allocation', exact: true }).click()
      return confirming(page)
    }),
  ],
}

export const PLANS_RULES: readonly RuleCase[] = [RECURRING, BUDGETS, SAVINGS, WISHLIST]
