// STU-1003: the controls of the ticket's "44 px on touch" list, each with how to reach it in its own dialog, menu or
// page. `principles.spec.ts` measures them by touch (AC8) and by mouse (AC9).
import { addButton } from './add'
import { avatarButton } from './avatarMenu'
import type { Locator, Page } from '@playwright/test'
import type { BudgetPeriod } from '@tally-trace/shared'
import { actionsButton, openFromList } from './accountPage'
import { chooseAccount } from './accountSelect'
import { CARD_ID, DIALOGS, RIDE_ID, openCase, openPage } from './dialogs'
import { HOUSEHOLD_NOW, household, householdWishlistRoutes, householdWishlistWithLink, housingLoan, limitedRecurring, reviewPlanEntry, withInstallmentReview, withLoan, withOnboarding } from './fixtures/household'
import type { HouseholdData } from './fixtures/household'
import type { DialogCase } from './dialogs'
import { apiRoute, errorRoute, mockApi, queryRoute } from './mockApi'
import { signedIn } from './signedIn'
import { expandDue, openDetails } from './transactions'
import { openWish, purchase, wishRows } from './wishlist'
import { temporaryTag } from './tagsFake'
import { descriptionBox, openMore, postedSwitch } from './entryForm'
import { chooseIn } from './select'

export interface Target {
  name: string
  /** Goes to where the control is, and returns it: every one the locator matches is measured. */
  reach: (page: Page) => Promise<Locator>
}

const named = (scope: Page | Locator, name: string | RegExp): Locator => scope.getByRole('button', { name, exact: typeof name === 'string' })

const dialogCase = (name: string): DialogCase => {
  const found = DIALOGS.find((d) => d.name === name)
  if (!found) throw new Error(`no pop-up called ${name}`)
  return found
}

/** A pop-up of the shared dialog, open. */
async function popUp(page: Page, name: string): Promise<Locator> {
  const d = dialogCase(name)
  await d.ready(page)
  return openCase(page, d)
}

const closeCross = (dialog: string, label: string): Target => ({ name: `close: ${dialog}`, reach: async (page) => named(await popUp(page, dialog), label) })

/** The card's page with a statement whose minimum and due date were both entered by hand. */
async function cardDetail(page: Page): Promise<void> {
  await openPage(page, `/accounts/${CARD_ID}`, household.accounts.find((a) => a.id === CARD_ID)!.name)
  await mockApi(page, [
    apiRoute('GET', `/cards/${CARD_ID}/credit`, {
      account_id: CARD_ID,
      name: 'Card',
      currency: 'PHP',
      credit: null,
      rule: null,
      statements: [
        {
          close_date: '2026-02-20', due_date: '2026-03-13', due_overridden: true, computed_due_date: '2026-03-12',
          period_start: '2026-01-21', usual_start: '2026-01-21', usual_close: '2026-02-20', close_overridden: false, start_overridden: false,
          status: 'open', owed: 1000, clear_through: 1000, outstanding: 1000, incomplete: false,
          minimum_due: { amount: 500, remaining: 500, source: 'statement', reason: null, complete: true, assumptions: [], inputs: null },
          unposted_installments: 0, unposted_postable: 0,
        },
      ],
      open_cycle: null,
      unposted: null,
    }),
  ])
  await page.reload()
}

const cardControl = (name: string, control: (page: Page) => Locator | Promise<Locator>): Target => ({
  name: `card: ${name}`,
  reach: async (page) => {
    await cardDetail(page)
    return control(page)
  },
})

const recurring = (entries: HouseholdData['entries']): HouseholdData => ({ ...household, entries })

/** One of the household's own entries, which the reader can delete but not edit. */
const deleteOnly = (): HouseholdData['entries'][number] => {
  const bill = household.entries.find((e) => e.view === 'full' && e.name === 'Maynilad water')!
  return { ...bill, permissions: { ...bill.permissions, can_edit: false, can_delete: true } }
}

/** The wishlist, its first item with a link. */
async function wishlist(page: Page): Promise<void> {
  await openPage(page, '/allocations?tab=wishlist', 'Plans')
  await mockApi(page, householdWishlistRoutes(householdWishlistWithLink))
  await page.reload()
  await wishRows(page).first().waitFor()
}

export const TARGETS: readonly Target[] = [
  {
    name: 'menu items',
    reach: async (page) => {
      await openPage(page, '/', 'Home')
      await avatarButton(page).click()
      return page.getByRole('menuitem')
    },
  },
  {
    name: 'Add in the bar',
    reach: async (page) => {
      await openPage(page, '/', 'Home')
      return addButton(page)
    },
  },
  closeCross('share account', 'Close share dialog'),
  closeCross('wishlist item form', 'Close wishlist modal'),
  closeCross('transaction form', 'Close'),
  {
    // The outline that holds the form's place, its file never answered.
    name: 'close: transaction form on its way',
    reach: async (page) => {
      await page.route('**/assets/NewEntryForm-*.js', () => undefined)
      await openPage(page, '/', 'Home')
      await addButton(page).click()
      await page.getByTestId('entry-form-outline').waitFor()
      return named(page, 'Close')
    },
  },
  {
    // A checkbox is its label, which is what is tapped.
    name: 'mark as posted: transaction form',
    reach: async (page) => {
      const panel = await popUp(page, 'transaction form')
      await openMore(panel)
      return postedSwitch(panel)
    },
  },
  closeCross('transaction actions', 'Close actions modal'),
  closeCross('recurring entry form', 'Close allocation modal'),
  closeCross('account form', 'Close account modal'),
  closeCross('allocation form', 'Close allocation modal'),
  closeCross('allocation actions', 'Close allocation actions modal'),
  {
    name: 'toast dismiss',
    reach: async (page) => {
      const panel = await popUp(page, 'transaction form')
      await panel.getByPlaceholder('0.00').first().fill('120')
      await descriptionBox(panel).fill('Snacks')
      await chooseAccount(panel, 'account_id', 'BPI Payroll')
      await named(panel, 'Save').click()
      return page.getByTestId('save-toast-dismiss')
    },
  },
  {
    name: 'delete recurring entry: card',
    reach: async (page) => {
      await openPage(page, '/allocations', 'Plans', recurring([deleteOnly()]))
      return named(page, 'Delete recurring entry')
    },
  },
  {
    name: 'delete recurring entry: limited',
    reach: async (page) => {
      await openPage(page, '/allocations', 'Plans', recurring([{ ...limitedRecurring[0], permissions: { ...limitedRecurring[0].permissions, can_delete: true } }]))
      const show = named(page, /details/i)
      if (await show.count()) await show.first().click()
      return named(page, 'Delete recurring entry')
    },
  },
  {
    name: 'active or paused: allocation form',
    reach: async (page) => named(await popUp(page, 'allocation form'), 'Active'),
  },
  {
    name: 'active or paused: recurring entry form',
    reach: async (page) => named(await popUp(page, 'recurring entry form'), 'Active'),
  },
  cardControl('card-statement-actions', (page) => page.getByTestId('card-statement-actions')),
  cardControl('statement summary', (page) => page.getByTestId('statement').locator('summary')),
  cardControl('statement menu items', async (page) => {
    await page.getByTestId('card-statement-actions').click()
    return page.getByRole('menuitem')
  }),
  cardControl('account-actions', actionsButton),
  cardControl('account menu items', async (page) => {
    await actionsButton(page).click()
    return page.getByRole('menuitem')
  }),
  {
    name: 'loan: controls of its payments',
    reach: async (page) => {
      await openPage(page, '/accounts', 'Accounts', withLoan(household))
      await openFromList(page, housingLoan.name)
      return page.getByTestId('account-loan-details').getByRole('button')
    },
  },
  {
    name: 'reload on a slow page',
    reach: async (page) => {
      await page.clock.install({ time: HOUSEHOLD_NOW })
      await openPage(page, '/transactions', 'Activity')
      // Away a month and back: the rows kept for it stay on screen, and their fresh read gets no reply.
      await page.getByRole('button', { name: 'View previous month' }).click()
      await page.clock.runFor(1_000)
      await page.waitForLoadState('networkidle')
      await page.route((url) => url.pathname === '/api/v1/transactions/', () => new Promise(() => undefined))
      await page.getByRole('button', { name: 'View next month' }).click()
      await page.clock.runFor(1_000)
      await page.clock.runFor(21_000)
      return page.getByTestId('slow-reload-button').first()
    },
  },
  {
    name: 'show and hide: archived tags',
    reach: async (page) => {
      await openPage(page, '/settings', 'Settings', { ...household, tags: [...household.tags, temporaryTag(62, 'Cebu trip', { archive_state: 'archived', archived: true, archived_on: '2026-02-01' })] })
      return page.getByTestId('tags-archived-toggle')
    },
  },
  {
    name: 'show and hide: archived entries',
    reach: async (page) => {
      const bill = household.entries.find((e) => e.view === 'full' && e.name === 'Maynilad water')!
      await openPage(page, '/allocations', 'Plans', recurring([{ ...bill, kind: 'installment', end_mode: 'after_occurrences', max_occurrences: 0, is_active: false, archived: true, archive_state: 'archived' } as HouseholdData['entries'][number]]))
      const toggle = page.getByTestId(/-archived-toggle$/)
      // The due list above it (STU-993) leaves it at the phone's bottom bar: scrolled clear of it, as someone would.
      await toggle.first().evaluate((el) => el.scrollIntoView({ block: 'center' }))
      return toggle
    },
  },
  {
    name: 'show and hide: inactive accounts',
    reach: async (page) => {
      await openPage(page, '/accounts', 'Accounts', { ...household, accounts: household.accounts.map((a) => (a.name === 'Cash on hand' ? { ...a, is_active: false } : a)) })
      return page.getByTestId('accounts-inactive-toggle')
    },
  },
  {
    name: 'show and hide: credit card settings',
    reach: async (page) => {
      const panel = await popUp(page, 'account form')
      await chooseIn(panel.getByLabel('Account type'), 'credit')
      return named(panel, /details$/)
    },
  },
  {
    name: 'show and hide: more of what is due',
    reach: async (page) => {
      const many = [0, 1, 2].flatMap(() => household.snapshot.payables)
      await openPage(page, '/', 'Home', { ...household, snapshot: { ...household.snapshot, payables: many } })
      return page.getByTestId('due-next-more')
    },
  },
  {
    name: 'show and hide: review notice',
    reach: async (page) => {
      const data = withInstallmentReview(household)
      const review = [{ entry_id: 795, name: 'Laptop, 12 months', account_name: 'HSBC Red Mastercard', missed_count: 1, clean_review: null }]
      await openPage(page, '/allocations?tab=recurring', 'Plans', { ...data, due: { ...data.due, installment_review: review }, snapshot: { ...data.snapshot, installment_review: review } })
      await expandDue(page)
      return page.getByTestId('due-review-notice-toggle')
    },
  },
  {
    name: 'move the next date',
    reach: async (page) => (await popUp(page, 'installment review')).getByTestId('installment-review-move-date'),
  },
  {
    name: 'switch to transfer',
    reach: async (page) => {
      const panel = await popUp(page, 'transaction form')
      await chooseAccount(panel, 'account_id', 'Metrobank Savings')
      return named(panel, 'Switch to transfer')
    },
  },
  {
    name: 'resend verification',
    reach: async (page) => {
      await mockApi(page, [errorRoute('POST', '/auth/login', 403, 'Email not verified')])
      await page.goto('/login')
      await page.locator('input[type="email"]').fill('ada@example.com')
      await page.locator('input[type="password"]').fill('password-1')
      await page.locator('form button[type="submit"]').click()
      return named(page, 'Resend verification email')
    },
  },
  {
    name: 'skip onboarding',
    reach: async (page) => {
      const data = withOnboarding(household)
      await signedIn(page, data.user)
      await openPage(page, '/', 'Home', data)
      return named(page, 'Skip')
    },
  },
  {
    name: 'spending breakdown rows',
    reach: async (page) => (await popUp(page, 'spending breakdown')).locator('li button, tbody button'),
  },
  {
    name: 'link in an envelope row',
    reach: async (page) => {
      const api = dialogCase('envelope history')
      await api.ready(page)
      const spent = household.transactions.find((t) => t.view !== 'limited' && t.description === 'Grab to Makati')!
      const window: BudgetPeriod = {
        start: '2026-03-01', end: '2026-04-01', limit: 5000, carry_in: 0, available: 5000, spent: 2500, remaining: 2500,
        complete: true, missing: [], provisional: false, inherited_missing: [], estimated: false, before_created: false, is_current: true,
      }
      await mockApi(page, [apiRoute('GET', '/allocations/66/periods', [window]), queryRoute('GET', '/allocations/66/transactions', () => ({ items: [spent, { ...spent, id: spent.id + 90_000, description: 'Lunch out' }], total: 2, page: 1, page_size: 10, has_more: false }))])
      await page.getByTestId('open-budget-history').click()
      return page.getByTestId('budget-detail').getByTestId('row').locator('a')
    },
  },
  {
    name: 'link in a question',
    reach: async (page) => {
      const items = [{ id: 801, user_id: household.user.id, name: 'Work laptop', estimated_cost: 90000, currency: 'PHP', priority: 'medium', is_purchased: true, payment_plan: 'installment', installment_entry_id: 795, installment_months: 12, created_at: '2026-01-01T00:00:00Z' }]
      await openPage(page, '/allocations?tab=wishlist', 'Plans')
      await mockApi(page, [apiRoute('GET', '/wishlist/', items)])
      await page.reload()
      await named(page, /not purchased/i).first().click()
      return page.getByTestId('confirm-dialog-link')
    },
  },
  {
    name: 'mark purchased: wishlist',
    reach: async (page) => {
      await wishlist(page)
      return purchase(page)
    },
  },
  {
    name: "link: a wishlist item's own",
    reach: async (page) => {
      await wishlist(page)
      return (await openWish(page, householdWishlistWithLink[0].name)).getByRole('link', { name: 'Link' })
    },
  },
  {
    name: 'what a wishlist item offers',
    reach: async (page) => {
      await wishlist(page)
      return (await openWish(page, householdWishlistWithLink[0].name)).getByTestId('wishlist-details-actions').getByRole('button')
    },
  },
  {
    name: 'posted: recurring entry',
    reach: async (page) => {
      await openPage(page, '/allocations', 'Plans', recurring(household.entries.filter((e) => e.view === 'full' && e.name === 'Netflix Standard')))
      await openDetails(page.getByTestId('recurring-list').getByTestId('due-row'))
      return page.getByTestId('due-details-entry-posted-button')
    },
  },
  {
    name: 'auto-post: recurring entry',
    reach: async (page) => {
      await openPage(page, '/allocations', 'Plans', recurring([{ ...reviewPlanEntry, auto_post_enabled: true, installment_reviewed: true }]))
      await openDetails(page.getByTestId('recurring-list').getByTestId('due-row'))
      return page.getByTestId('due-details-auto-post-off')
    },
  },
  {
    name: 'receipt download',
    reach: async (page) => {
      await openPage(page, '/transactions', 'Activity', {
        ...household,
        transactions: household.transactions.map((t) => (t.id === RIDE_ID ? { ...t, receipt_url: `/api/v1/transactions/${RIDE_ID}/receipt` } : t)),
      })
      await page.route(`**/api/v1/transactions/${RIDE_ID}/receipt`, (route) => route.fulfill({ contentType: 'application/pdf', body: '%PDF-1.4' }))
      await page.locator(`[data-transaction-id="${RIDE_ID}"]`).getByTestId('row-open').first().click()
      await named(page.getByRole('dialog').last(), 'View receipt').click()
      return page.getByTestId('receipt-download')
    },
  },
]

