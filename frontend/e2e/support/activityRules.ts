// STU-996: Activity, for the test every page takes: its three states, and its dialogs, menus and actions, listed by
// name for the five rules. It has no leading figure. Every figure is made up.
import type { Page } from '@playwright/test'
import type { FullTransaction, Transaction } from '@tally-trace/shared'
import { addButton, endMoves } from './add'
import { avatarButton } from './avatarMenu'
import { bill, FACTS, openActivity, rowById, withBills, withRows } from './activity'
import { detailsCase, mockEntries } from './entryDetails'
import { entryForm, entryPanel, openEdit, openMore, saveButton } from './entryForm'
import { emptyHousehold, household, mockHousehold } from './fixtures/household'
import { addRoutes, apiRoute, errorRoute } from './mockApi'
import type { ActionRule, RuleCase } from './pageRules'
import type { PageCase, PageState } from './pageStates'
import { closeTransactionFilters, detailsWindow, openTransactionFilters } from './transactions'

const DATA = withBills(withRows(FACTS.map((fact) => fact.row)), [bill('Water', '2026-03-13'), bill('Internet', '2026-03-02', true)])
/** Someone with an account and nothing entered yet. */
const NOTHING = { ...emptyHousehold, accounts: household.accounts, transactions: [] }
/** What the page reads for itself: the list, the line about bills, and the names the rows are read with. */
const READS = ['/transactions/', '/dashboard/snapshot', '/accounts/', '/categories/'] as const

export const ACTIVITY_CASES: readonly PageCase[] = [
  {
    name: 'activity',
    open: async (page: Page, state: PageState) => {
      await mockHousehold(page, state === 'empty' ? NOTHING : DATA)
      for (const path of READS) {
        if (state === 'error') await addRoutes(page, [errorRoute('GET', path, 500, 'boom')])
        // Never answered, so the page stays in its loading state.
        if (state === 'loading') await page.route((url) => url.pathname === `/api/v1${path}`, () => undefined)
      }
      await openActivity(page)
    },
    proof: {
      empty: (page) => ({ 'the message': page.getByTestId('transactions-empty'), 'the way to a first entry': page.getByTestId('empty-add') }),
      loading: (page) => ({ 'the outline of the list': page.getByTestId('transactions-outline'), 'the outline of the line about bills': page.getByTestId('bills-line') }),
      error: (page) => ({ 'the message': page.getByTestId('transactions-load-error'), Retry: page.getByTestId('transactions-load-error').getByRole('button', { name: 'Retry' }) }),
    },
    figures: null,
  },
]

const open = async (page: Page): Promise<void> => {
  await mockHousehold(page, DATA)
  await openActivity(page)
  await page.waitForLoadState('networkidle')
}
const act = (name: string, path: RegExp, find: ActionRule['open'], more: Partial<ActionRule> = {}): ActionRule => ({ name, method: 'GET', path, open: async (page) => { await open(page); return find(page) }, ...more })
/** What sends nothing is watched for any request at all. */
const ANY = /\/api\/v1\//
const LIST = /\/transactions\/$/

const FORM = {
  panel: entryPanel,
  close: (page: Page) => entryPanel(page).getByRole('button', { name: 'Close', exact: true }).click(),
  form: { last: (page: Page) => entryForm(page).locator('#transaction-budget-entry'), main: (page: Page) => saveButton(entryForm(page)) },
}

async function openChange(page: Page): Promise<void> {
  const { row } = FACTS[0]
  await addRoutes(page, [apiRoute<Transaction>('GET', `/transactions/${row.id}`, row)])
  await openMore(await openEdit(page, row.id))
}

/** An entry with all there is to say and to do, one to look at, and one that isn't posted. */
const ALL = detailsCase(9601).row as FullTransaction
const LOOK = detailsCase(9621).row
const UNPOSTED = detailsCase(9604).row as FullTransaction
async function openEntries(page: Page): Promise<void> {
  await mockEntries(page, [LOOK, ALL, UNPOSTED])
  await addRoutes(page, [apiRoute<Transaction>('PUT', `/transactions/${ALL.id}`, { ...ALL, is_posted: false })])
  await openActivity(page)
  await page.waitForLoadState('networkidle')
}
const showDetails = ({ id }: Transaction) => (page: Page): Promise<void> => rowById(page, id).getByTestId('row-open').click()
const DETAILS_WINDOW = { open: openEntries, panel: (page: Page) => page.getByTestId('transaction-details'), close: (page: Page) => page.keyboard.press('Escape') }

export const ACTIVITY_RULES: readonly RuleCase[] = [
  {
    name: 'activity',
    open,
    dialogs: [
      { name: 'Filters', open, show: openTransactionFilters, panel: (page) => page.getByTestId('transactions-filters'), close: closeTransactionFilters, form: { last: (page) => page.getByTestId('tag-filter'), main: (page) => page.getByTestId('show-results') } },
      { name: 'Breakdown', open, show: (page) => page.getByRole('button', { name: 'Breakdown', exact: true }).click(), panel: (page) => page.getByRole('dialog', { name: 'Spending breakdown' }), close: (page) => page.keyboard.press('Escape') },
      // The form with everything in it, for a new entry and for a change.
      { name: 'add an entry, More options open', open, show: async (page) => { await addButton(page).click(); await openMore(entryForm(page)); await endMoves(page) }, ...FORM },
      { name: 'change an entry', open, show: openChange, ...FORM },
      { name: 'details of an entry', show: showDetails(ALL), ...DETAILS_WINDOW },
      {
        name: 'details of an entry, Mark as posted open',
        ...DETAILS_WINDOW,
        show: async (page) => {
          await showDetails(UNPOSTED)(page)
          await detailsWindow(page).getByRole('button', { name: 'Mark as posted' }).click()
        },
        form: { last: (page) => detailsWindow(page).getByTestId('posting-form-date'), main: (page) => detailsWindow(page).getByRole('button', { name: 'Save posted amount' }) },
      },
    ],
    menus: [{ name: 'User menu', button: avatarButton }],
    actions: [
      // It asks for nothing of the list: the tag filter inside it asks for the tags.
      act('open the filters', /\/transactions\//, async (page) => page.getByTestId('transactions-filters-toggle'), { sends: 0 }),
      act('Scheduled', /\/transactions\/scheduled$/, async (page) => page.getByTestId('view-scheduled')),
      act('a filter', LIST, async (page) => {
        await openTransactionFilters(page)
        return page.getByTestId('tag-filter')
      }, { press: async (page) => void (await page.getByTestId('tag-filter').selectOption('41')) }),
      // One the reader can only look at: a second press meets the window that opened, and with others what is there.
      {
        name: 'open a row',
        method: 'GET',
        path: ANY,
        sends: 0,
        open: async (page) => {
          await openEntries(page)
          return rowById(page, LOOK.id).getByTestId('row-open')
        },
      },
      {
        name: 'Mark as not posted',
        method: 'PUT',
        path: new RegExp(`/transactions/${ALL.id}$`),
        open: async (page) => {
          await openEntries(page)
          await showDetails(ALL)(page)
          return detailsWindow(page).getByRole('button', { name: /^(Mark as not posted|Saving…)$/ })
        },
      },
    ],
  },
]

