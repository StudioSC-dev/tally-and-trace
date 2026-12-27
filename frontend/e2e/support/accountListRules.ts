// STU-995: Accounts and Household, for the test every page takes: their states, and their dialogs, menus and actions,
// listed by name for the five rules. Every figure and name is made up.
import { expect } from '@playwright/test'
import type { Locator, Page } from '@playwright/test'
import type { Account, HouseholdDashboard, HouseholdView, PaginatedResponse, ReceivedHouseholdShare, ReceivedShare } from '@tally-trace/shared'
import { avatarButton } from './avatarMenu'
import { dialogRoutes } from './dialogs'
import { household, householdViewRoutes, mockHousehold, noAccountsHousehold, tripTag, withLoan } from './fixtures/household'
import type { HouseholdData } from './fixtures/household'
import { checking } from './fixtures/accountPage'
import { apiRoute, errorRoute, mockApi, queryRoute } from './mockApi'
import type { ApiRoute } from './mockApi'
import type { ActionRule, DialogRule, RuleCase } from './pageRules'
import type { PageCase, PageState } from './pageStates'
import { FIELD, chooseIn } from './select'
import { chooseTag, openTagFilter, tagField, tagFilterRule } from './tagFilter'

const OWN = household.user.id
const ANA = 7
const MINE: HouseholdView = { sharer_id: OWN, sharer_name: 'Mara S.', is_self: true }
const ANAS: HouseholdView = { sharer_id: ANA, sharer_name: 'Ana', is_self: false }
/** Accounts with a loan, dollars, one account of another person, one with the tag and one inactive. */
const FULL: HouseholdData = (() => {
  const world = withLoan(household)
  const accounts = world.accounts.map((a) => (a.name === 'Cash on hand' ? { ...a, is_active: false } : a.name === 'BPI Payroll' ? { ...a, tags: [tripTag] } : a))
  return { ...world, accounts: [...accounts, checking({ id: 18, name: 'Payoneer', bank: null, currency: 'USD', balance: 1250.3 })] }
})()

/** Both Households, the second answering as the first. */
const households: ApiRoute[] = (() => {
  const own = householdViewRoutes(household).filter((route) => route.path !== '/household/')
  return [apiRoute<HouseholdView[]>('GET', '/household/', [MINE, ANAS]), ...own, ...own.map((route) => ({ ...route, path: route.path.replace(`/household/${OWN}/`, `/household/${ANA}/`) }))]
})()
const received: ApiRoute[] = [
  apiRoute<ReceivedShare[]>('GET', '/shares/received', [{ id: 501, account_id: 90, account_name: 'Ana Savings', owner_name: 'Ana', role: 'viewer', created_at: null }]),
  apiRoute<ReceivedHouseholdShare[]>('GET', '/shares/received/household', [{ id: 502, tag_id: 1, sharer_id: ANA, sharer_name: 'Ana', created_at: null }]),
]

/** The list as the server filters it. */
const listed = (accounts: Account[]): ApiRoute =>
  queryRoute<PaginatedResponse<Account>>('GET', '/accounts/', (query) => {
    const tag = query.get('tag')
    const items = accounts.filter((a) => tag === null || a.tags.some((t) => String(t.id) === tag))
    return { items, total: items.length, has_more: false }
  })

/** Opens `url` with `routes` over everything else and the replies of `waiting` never given. */
async function show(page: Page, url: string, data: HouseholdData, routes: ApiRoute[] = [], waiting: readonly string[] = []): Promise<void> {
  await mockHousehold(page, data)
  await mockApi(page, [...(data.accounts.length > 0 ? dialogRoutes(data) : []), listed(data.accounts), ...households, ...received, ...routes])
  for (const path of waiting) await page.route((url) => url.pathname === `/api/v1${path}`, () => undefined)
  await page.goto(url)
  await expect(page.getByRole('heading', { level: 1, name: 'Accounts' })).toBeVisible({ timeout: 15_000 })
}

/* ── The three states ─────────────────────────────────────────────────────────────────────────────────────────────── */

interface Shown {
  name: string
  url: string
  /** Held for the loading state, failed for the error state. */
  reads: readonly string[]
  data?: HouseholdData
  empty: { data: HouseholdData; routes?: ApiRoute[] }
  proof: PageCase['proof']
  figures: PageCase['figures']
}
const listCase = ({ name, url, reads, data = FULL, empty, proof, figures }: Shown): PageCase => ({
  name,
  open: (page: Page, state: PageState) =>
    state === 'empty'
      ? show(page, url, empty.data, empty.routes)
      : show(page, url, data, state === 'error' ? reads.map((path) => errorRoute('GET', path, 500, 'boom')) : [], state === 'loading' ? reads : []),
  proof,
  figures,
})

/** Net worth leads, or the bar in its place while it waits, or what says that it failed. */
const accountFigures: PageCase['figures'] = (page) => ({
  leading: page.locator('[data-testid="accounts-net-worth"], [data-testid="accounts-net-worth-pending"], [data-testid="net-worth-failed"], [data-testid="accounts-load-error"]'),
  others: page.locator('[data-testid="accounts-have"], [data-testid="accounts-owe"], [data-testid="accounts-group-sum"], [data-testid="account-balance"], [data-testid="credit-available"], [data-testid="loan-next-due"]'),
})
const nobody = (page: Page): Locator => page.getByText('No one shares with you yet')
const DASHBOARD = `/household/${ANA}/dashboard`

export const ACCOUNT_LIST_CASES: readonly PageCase[] = [
  listCase({
    name: 'accounts',
    url: '/accounts',
    reads: ['/accounts/', '/cards/credit'],
    empty: { data: noAccountsHousehold },
    proof: {
      empty: (page) => ({ 'the first account message': page.getByText('No accounts yet. Start by adding your first account.'), 'its button': page.getByRole('button', { name: 'Add your first account' }), 'net worth': page.getByTestId('accounts-net-worth') }),
      loading: (page) => ({ 'the net worth bar': page.getByTestId('accounts-net-worth-pending'), 'the outline': page.getByTestId('accounts-outline') }),
      error: (page) => ({ 'the message': page.getByTestId('accounts-load-error'), 'Try again': page.getByTestId('accounts-load-error').getByRole('button', { name: 'Try again' }) }),
    },
    figures: accountFigures,
  }),
  // The rows are there; what their figures and the sums read is not.
  listCase({
    name: 'accounts, one tag',
    url: `/accounts?tag=${tripTag.id}`,
    reads: ['/cards/credit', `/accounts/17/loan-schedule`],
    empty: { data: household },
    proof: {
      empty: (page) => ({ 'the tag message': page.getByText('No accounts have this tag.'), 'net worth': page.getByTestId('accounts-net-worth') }),
      loading: (page) => ({ 'a row': page.getByTestId('account-card').first(), 'net worth': page.getByTestId('accounts-net-worth') }),
      error: (page) => ({ 'a row': page.getByTestId('account-card').first(), 'the credit message': page.getByText('Could not load card credit.') }),
    },
    figures: accountFigures,
  }),
  // A Household has no one figure that leads: it lists accounts, a month and what is due.
  listCase({
    name: 'household',
    url: '/accounts/household',
    reads: [DASHBOARD],
    empty: { data: household, routes: [apiRoute<HouseholdView[]>('GET', '/household/', [MINE]), apiRoute<HouseholdDashboard>('GET', `/household/${OWN}/dashboard`, { ...householdViewRoutes(household).find((r) => r.path === `/household/${OWN}/dashboard`)!.body as HouseholdDashboard, accounts: [] })] },
    proof: {
      empty: (page) => ({ 'the message': nobody(page), 'its parts': page.getByRole('tablist') }),
      loading: (page) => ({ 'its name': page.getByTestId('household-title'), 'the outline': page.getByText('Loading this Household') }),
      error: (page) => ({ 'its name': page.getByTestId('household-title'), 'Try again': page.getByRole('button', { name: 'Try again' }) }),
    },
    figures: null,
  }),
  listCase({
    name: 'household, which ones',
    url: '/accounts/household',
    reads: ['/household/'],
    empty: { data: household, routes: [apiRoute<HouseholdView[]>('GET', '/household/', [])] },
    proof: {
      empty: (page) => ({ 'the message': nobody(page) }),
      loading: (page) => ({ 'the name bar': page.getByTestId('household-title-pending'), 'the outline': page.getByText('Loading your Households') }),
      error: (page) => ({ 'the message': page.getByText('Could not load your Households.'), 'Try again': page.getByRole('button', { name: 'Try again' }) }),
    },
    figures: null,
  }),
]

/* ── The five rules ───────────────────────────────────────────────────────────────────────────────────────────────── */

const opens = (url: string, shown: (page: Page) => Locator) => async (page: Page): Promise<void> => {
  await show(page, url, FULL)
  await shown(page).waitFor()
  await page.waitForLoadState('networkidle')
}
const openAccounts = opens('/accounts', (page) => page.getByTestId('shared-with-me'))
const openHousehold = opens('/accounts/household', (page) => page.getByTestId('household-account').first())

const form = (page: Page): Locator => page.getByRole('dialog').last()
const named = (scope: Page | Locator, name: string): Locator => scope.getByRole('button', { name, exact: true })
const addForm = (page: Page): Promise<void> => named(page, 'Add account').click()

const leave = (name: string, testId: string): DialogRule => ({
  name,
  open: openAccounts,
  show: (page) => page.getByTestId(testId).click(),
  panel: (page) => page.getByTestId('confirm-dialog'),
  close: (page) => page.getByTestId('confirm-dialog-cancel').click(),
})
const leaves = (name: string, testId: string, path: RegExp): ActionRule => ({
  name,
  method: 'DELETE',
  path,
  open: async (page) => {
    await openAccounts(page)
    await page.getByTestId(testId).click()
    return page.getByTestId('confirm-dialog-confirm')
  },
})
/** What asks for more than one thing, or for nothing, and keeps the panel above still. */
const pick = (name: string, path: RegExp, sends: number, open: (page: Page) => Promise<void>, picker: (page: Page) => Locator, press?: (page: Page) => Promise<void>, still?: (page: Page) => Locator): ActionRule => ({
  name,
  method: 'GET',
  path,
  sends,
  still,
  open: async (page) => {
    await open(page)
    return picker(page)
  },
  press,
})
const householdPicker = (page: Page): Locator => page.getByTestId('household-switcher')
const netWorth = (page: Page): Locator => page.getByTestId('net-worth-panel')
const tab = (name: string) => (page: Page): Locator => page.getByRole('tab', { name, exact: true })

export const ACCOUNT_LIST_RULES: readonly RuleCase[] = [
  {
    name: 'accounts',
    open: openAccounts,
    dialogs: [
      tagFilterRule(openAccounts),
      { name: 'add account', open: openAccounts, show: addForm, panel: form, close: (page) => named(form(page), 'Cancel').click(), form: { last: (page) => form(page).locator(`form :is(input, ${FIELD}, textarea, .seg)`).filter({ visible: true }).last(), main: (page) => named(form(page), 'Create account') } },
      leave('leave an account', 'shared-with-me-leave'),
      leave('leave a Household', 'shared-with-me-household-leave'),
    ],
    menus: [{ name: 'User menu', button: avatarButton }],
    actions: [
      {
        name: 'save a new account',
        method: 'POST',
        path: /\/accounts\/$/,
        open: async (page) => {
          await openAccounts(page)
          await addForm(page)
          await form(page).getByPlaceholder('Enter account name').fill('Emergency fund')
          return named(form(page), 'Create account')
        },
      },
      leaves('leave an account', 'shared-with-me-leave', /\/shares\/received\/501$/),
      leaves('leave a Household', 'shared-with-me-household-leave', /\/shares\/received\/household\/502$/),
      // The rows with the tag, and the whole list that net worth and the forms need.
      pick('tag', /\/accounts\/$/, 2, async (page) => { await openAccounts(page); await openTagFilter(page) }, tagField, (page) => chooseTag(page, tripTag.name), netWorth),
      // A currency is picked from figures already read, and the inactive accounts are in the list: neither sends anything.
      pick('currency', /\/api\/v1\//, 0, openAccounts, (page) => page.getByRole('group', { name: 'Currency' }).getByRole('button', { name: /USD/ })),
      pick('inactive accounts', /\/api\/v1\//, 0, openAccounts, (page) => page.getByTestId('accounts-inactive-toggle')),
      pick('Household', new RegExp(`/household/${ANA}/dashboard$`), 1, openAccounts, (page) => page.getByTestId('whose-household')),
    ],
  },
  {
    name: 'household',
    open: openHousehold,
    dialogs: [],
    menus: [{ name: 'User menu', button: avatarButton }],
    actions: [
      pick('another Household', new RegExp(`/household/${OWN}/dashboard$`), 1, openHousehold, householdPicker, async (page) => void (await chooseIn(householdPicker(page), String(OWN)))),
      pick('Transactions', new RegExp(`/household/${ANA}/transactions$`), 1, openHousehold, tab('Transactions')),
      pick('Upcoming', new RegExp(`/household/${ANA}/upcoming$`), 1, openHousehold, tab('Upcoming')),
      pick('Monthly', new RegExp(`/household/${ANA}/monthly$`), 1, openHousehold, tab('Monthly')),
    ],
  },
]
