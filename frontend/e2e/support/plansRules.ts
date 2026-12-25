// STU-993: Plans' Recurring tab, for the test every page takes: its states, and its dialogs, menus and actions, listed by
// name for the five rules. Every figure is made up.
import { expect } from '@playwright/test'
import type { Locator, Page } from '@playwright/test'
import { avatarButton } from './avatarMenu'
import { DIALOGS, dialogRoutes, openCase, panelOf } from './dialogs'
import { dueRowRoutes, emptyHousehold, household, householdDialogRoutes, householdWishlistRoutes, mockHousehold, withDueRows } from './fixtures/household'
import { addRoutes, errorRoute } from './mockApi'
import type { ActionRule, DialogRule, RuleCase } from './pageRules'
import type { PageCase, PageState } from './pageStates'
import { chooseFromRow, DUE_URL, expandDue, filterDue, onPhone, openDetails, pressRowAction } from './transactions'

const DATA = withDueRows(household, ['overduePayable', 'statementPostable', 'oneOff', 'occurrence', 'planReview'])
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
      others: page.locator('[data-testid="to-pay-other"], [data-testid="due-amount"], [data-testid^="kind-section-"] .text-lg'),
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
const rowOf = (page: Page, name: string): Locator => page.getByTestId('due-row').filter({ hasText: name })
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
      panel: (page) => page.getByRole('dialog', { name: 'Transaction actions' }),
      close: (page) => page.keyboard.press('Escape'),
    },
  ],
  menus: [
    { name: 'User menu', button: avatarButton },
    // On a touch screen its choices are in the details.
    { name: "a due row's More", button: (page) => rowOf(page, BILL).getByTestId('due-more'), mouseOnly: true },
  ],
  actions: [
    act('filter', 'GET', ANY, async (page) => (onPhone(page) ? page.getByTestId('due-filter') : page.getByTestId('due-tab-upcoming')), {
      sends: 0,
      press: async (page) => void (onPhone(page) ? await page.getByTestId('due-filter').selectOption('upcoming') : await page.getByTestId('due-tab-upcoming').click()),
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
  ],
}

export const PLANS_RULES: readonly RuleCase[] = [RECURRING]
