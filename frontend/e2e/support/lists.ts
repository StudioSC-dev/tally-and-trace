// STU-999: every short list of the app, with how to reach it, and what each form with one sends. `pickers.baseline.json`
// has what they held and sent while they were the browser's own.
import { expect } from '@playwright/test'
import type { Locator, Page } from '@playwright/test'
import type { FullBudgetEntry, HouseholdView, RegisterResponse } from '@tally-trace/shared'
import { chooseAction, openFromList, pagesOf } from './accountPage'
import { chooseAccount } from './accountSelect'
import { addButton } from './add'
import { openPage } from './dialogs'
import { descriptionBox, entryForm, openMore, saveButton, setPosted } from './entryForm'
import { acct, household, householdViewRoutes, housingLoan, loanScheduleRoute, withFiveCurrencies, withLoan, withLongTag } from './fixtures/household'
import type { HouseholdData } from './fixtures/household'
import { TODAY, entryOf, heldOf, payServer } from './payments'
import { addRoutes, apiRoute, mockApi } from './mockApi'
import type { ApiRoute } from './mockApi'
import { endDoublePress } from './press'
import { chooseIn, fieldAfter } from './select'
import type { Choice } from './select'
import { openTagFilter, tagField } from './tagFilter'
import { temporaryTag } from './tagsFake'
import { DUE_URL, editEntry, entryRow, expandDue, filterDue, pressRowAction } from './transactions'
import { wishRows } from './wishlist'

export interface ListCase {
  name: string
  /** The PR that replaces it. */
  pr: 'A' | 'B'
  /** Where it stands: beside other controls of a page, in a Filters window, or in a form. */
  in: 'bar' | 'filters' | 'form'
  /** Shown only on a narrow screen. */
  phoneOnly?: boolean
  /** The visible label, or null where it has none. */
  label: string | null
  /** What a screen reader calls it. */
  called: string
  /** Shows the field. */
  open: (page: Page) => Promise<Locator>
  /** A row that isn't the chosen one, but where there is only one. */
  other: Choice
}

const OLD_TRIP = temporaryTag(62, 'Cebu trip', { archive_state: 'archived', archived: true, archived_on: '2026-02-01' })
export const LONG_ENTRY = 'Association dues for the second parking slot and the storage room on the ground floor of the north tower'
/** A long tag, an archived one, and a recurring entry with a long name. */
export const LISTED: HouseholdData = (() => {
  const long = withLongTag(household)
  const first = long.entries.find((e): e is FullBudgetEntry => e.view === 'full' && e.entry_type === 'expense' && e.kind !== 'installment')!
  return { ...long, tags: [...long.tags, OLD_TRIP], entries: [...long.entries, { ...first, id: 990, name: LONG_ENTRY }] }
})()

export const LONG_SHARER = 'Bernadette Evangelista-Villanueva de la Cruz'
const VIEWS: HouseholdView[] = [
  { sharer_id: household.user.id, sharer_name: 'Mara S.', is_self: true },
  { sharer_id: 7, sharer_name: 'Ana', is_self: false },
  { sharer_id: 8, sharer_name: LONG_SHARER, is_self: false },
]
const householdRoutes = (views: HouseholdView[]): ApiRoute[] => {
  const own = householdViewRoutes(household).filter((route) => route.path !== '/household/')
  return [
    apiRoute<HouseholdView[]>('GET', '/household/', views),
    ...views.flatMap((view) => own.map((route) => ({ ...route, path: route.path.replace(`/household/${household.user.id}/`, `/household/${view.sharer_id}/`) }))),
  ]
}

/** The Household page, with those that can be chosen. */
export async function openHousehold(page: Page, views: HouseholdView[] = VIEWS): Promise<Locator> {
  await openPage(page, '/', 'Home')
  await addRoutes(page, householdRoutes(views))
  await page.goto('/accounts/household')
  await expect(page.getByTestId('household-switcher')).toBeVisible()
  await page.waitForLoadState('networkidle')
  return page.getByTestId('household-switcher')
}

const named = (scope: Locator | Page, name: string): Locator => scope.getByRole('button', { name, exact: true })
const windowOf = (page: Page): Locator => page.locator('.modal-backdrop').last()

// ─── The forms ──────────────────────────────────────────────────────────────────────────────────

const BANK = 'BPI Payroll'
const CARD = 'HSBC Red Mastercard'

/** An entry with everything it needs, and its other fields shown. */
export async function openEntry(page: Page, account = BANK, posted = true): Promise<Locator> {
  await openPage(page, '/transactions', 'Activity', LISTED)
  await addButton(page).click()
  const form = entryForm(page)
  await descriptionBox(form).fill('Electricity')
  await chooseAccount(form, 'account_id', account)
  await form.locator('#transaction-amount').fill('250')
  await setPosted(form, posted)
  return form
}
export async function openRepeat(page: Page, account = BANK): Promise<Locator> {
  const form = await openEntry(page, account)
  await form.getByTestId('repeat-toggle').check()
  await expect(form.getByTestId('repeat-fields')).toBeVisible()
  return form
}
export async function openRecurring(page: Page, account = BANK): Promise<Locator> {
  await openPage(page, '/allocations', 'Plans', LISTED)
  await named(page, 'Add recurring entry').click()
  const form = windowOf(page)
  await form.locator('[data-field="name"]').fill('Electricity')
  await chooseAccount(form, 'account_id', account)
  await form.locator('[data-field="amount"]').fill('250')
  return form
}
async function openAccount(page: Page, type: 'checking' | 'credit' | 'loan' | 'e_wallet' | 'cash' = 'checking'): Promise<Locator> {
  await openPage(page, '/accounts', 'Accounts')
  await named(page, 'Add account').click()
  const form = windowOf(page)
  await form.getByPlaceholder('Enter account name').fill('Rainy day')
  if (type !== 'checking') await chooseIn(form.locator('#account-form-type'), type)
  if (type === 'credit' && (await named(form, 'Show details').count()) > 0) await named(form, 'Show details').click()
  return form
}
export async function openWish(page: Page): Promise<Locator> {
  await openPage(page, '/allocations?tab=wishlist', 'Plans')
  await named(page, 'Add wishlist item').click()
  const form = windowOf(page)
  await form.locator('input[type="text"]').first().fill('Camera')
  await form.locator('input[type="number"]').first().fill('900')
  return form
}
export async function openGoal(page: Page): Promise<Locator> {
  await openPage(page, '/allocations?tab=savings', 'Plans')
  await named(page, 'Add savings goal').click()
  const form = windowOf(page)
  await form.locator('[data-field="name"]').fill('House fund')
  await chooseAccount(form, 'account_id', BANK)
  return form
}
export async function openCategory(page: Page): Promise<Locator> {
  await openPage(page, '/settings', 'Settings')
  await named(page, 'Add category').click()
  const form = windowOf(page)
  await form.locator('input[type="text"]').first().fill('Side work')
  return form
}
export async function openShare(page: Page): Promise<Locator> {
  await openPage(page, '/accounts', 'Accounts')
  await openFromList(page, BANK)
  await chooseAction(page, 'Share account')
  return page.getByTestId('share-dialog')
}
async function findPerson(page: Page): Promise<Locator> {
  const form = await openShare(page)
  await form.getByTestId('share-email').fill('lia@example.com')
  await named(form, 'Look up').click()
  await expect(form.getByTestId('share-role')).toBeVisible()
  return form
}
export async function openSignUp(page: Page): Promise<Locator> {
  await mockApi(page, [apiRoute<RegisterResponse>('POST', '/auth/register', { message: 'Check your email to verify your account.' }, 200)])
  await page.goto('/register')
  await expect(page.getByRole('heading', { name: 'Create your account' })).toBeVisible({ timeout: 15_000 })
  return page.locator('form')
}

const GYM = { name: 'Gym', id: 1 } as const
/** Mark paid with two dates to choose from, and more between them that aren't listed. */
export async function openMarkPaid(page: Page): Promise<Locator> {
  await payServer(page, { debts: [], held: [], entries: [{ entry: entryOf(GYM.name, 780, '2026-02-10', { id: GYM.id }), days: [{ day: '2026-02-10' }, { day: '2026-04-10', omittedBefore: 3 }] }] })
  await page.goto(DUE_URL)
  await pressRowAction(entryRow(page, GYM.name), 'entry-mark-paid-button')
  await expect(page.getByTestId('mark-paid-occurrence')).toBeVisible()
  return page.getByTestId('mark-paid-dialog')
}
/** Plans with a toast that stays: a payment was refused, because two are on one day. */
export async function refusePayment(page: Page): Promise<void> {
  await payServer(page, {
    debts: [],
    held: [heldOf(9101, '2026-03-20', 'Gym, March', 950, { budget_entry_id: GYM.id }), heldOf(9102, '2026-04-20', 'Gym, April', 1000, { budget_entry_id: GYM.id })],
    entries: [{ entry: entryOf(GYM.name, 780, '2026-03-20', { id: GYM.id }), days: [{ day: '2026-03-20', held: 9101 }, { day: '2026-04-20', due: '2026-03-20', held: 9102, omittedBefore: 3 }] }],
  })
  await page.goto(DUE_URL)
  await expandDue(page)
  await filterDue(page, 'upcoming')
  await page.waitForLoadState('networkidle')
  await page.getByTestId('due-panel-upcoming').getByTestId('due-row').filter({ hasText: GYM.name }).getByTestId('upcoming-mark-paid').first().click()
  await endDoublePress(page)
  await page.getByTestId('mark-paid-date').fill('2026-03-09')
  await page.getByTestId('mark-paid-submit').click()
  await expect(page.getByTestId('save-toast-edit')).toBeVisible()
}
/** Mark paid after that, where one of the two has to be chosen. */
export async function openMarkPaidAsking(page: Page): Promise<Locator> {
  await refusePayment(page)
  await page.getByTestId('save-toast-edit').click()
  await endDoublePress(page)
  await page.getByTestId('owed-amount').last().click()
  await expect(page.getByTestId('mark-paid-which')).toBeVisible()
  return page.getByTestId('mark-paid-dialog')
}

const part = (id: string) => (form: Locator): Locator => form.locator(id)
const inForm = (open: (page: Page) => Promise<Locator>, field: (form: Locator) => Locator) => async (page: Page): Promise<Locator> => {
  const found = field(await open(page))
  await expect(found).toBeVisible()
  return found
}

/** The schedule's own lists, in Repeat and in the recurring form. */
const schedule = (where: string, open: (page: Page, account?: string) => Promise<Locator>, prefix: 'repeat' | 'recurring'): ListCase[] => {
  const kind = (id: string) => part(`[data-testid="${prefix}-${id}"]`)
  const weekly = async (page: Page): Promise<Locator> => {
    const form = await open(page)
    // A window that changes its width scrolls to what has the focus. The boxes were recorded with it where it was
    // before the cadence was chosen.
    const had = await page.evaluateHandle(() => document.activeElement as HTMLElement)
    await chooseIn(form.locator('[data-field="cadence"]'), 'weekly')
    await had.evaluate((el) => el.focus({ preventScroll: true }))
    return form
  }
  const ending = async (page: Page): Promise<Locator> => {
    const form = await open(page)
    await named(form, 'After runs').click()
    await form.locator('[data-field="max_occurrences"]').fill('3')
    return form
  }
  const list = { pr: 'B', in: 'form' } as const
  return [
    { ...list, name: `cadence, ${where}`, label: 'Cadence', called: 'Cadence', open: inForm(open, part('[data-field="cadence"]')), other: 'quarterly' },
    { ...list, name: `day, ${where}`, label: 'Day', called: 'Day', open: inForm(open, part('[data-field="day"]')), other: { index: prefix === 'repeat' ? 0 : 2 } },
    { ...list, name: `day of week, ${where}`, label: 'Day of week', called: 'Day of week', open: inForm(weekly, part('[data-testid="weekday-select"]')), other: { index: prefix === 'repeat' ? 0 : 5 } },
    { ...list, name: `kind on a card, ${where}`, label: 'Kind', called: 'Kind', open: inForm((page) => open(page, CARD), kind('kind')), other: 'bill' },
    { ...list, name: `kind on a bank account, ${where}`, label: 'Kind', called: 'Kind', open: inForm(open, kind('bank-kind')), other: 'bill' },
    { ...list, name: `kind on a bank account with an end, ${where}`, label: 'Kind', called: 'Kind', open: inForm(ending, kind('bank-kind')), other: 'bill' },
    { ...list, name: `settlement, ${where}`, label: 'Settlement', called: 'Settlement', open: inForm(open, kind('settlement')), other: 'autopay' },
  ]
}

// ─── The lists ──────────────────────────────────────────────────────────────────────────────────

const currencyOn = (url: string, heading: string, data: HouseholdData) => async (page: Page): Promise<Locator> => {
  await openPage(page, url, heading, data)
  const field = page.getByTestId('currency-select')
  await expect(field).toBeVisible()
  return field
}
const EUROS = acct({ id: 72, name: 'Wise EUR', account_type: 'savings', balance: 700, currency: 'EUR' })
const DOLLARS = acct({ id: 71, name: 'Wise USD', account_type: 'savings', balance: 900, currency: 'USD' })
/** Accounts in so many currencies. */
export const inCurrencies = (count: 2 | 3): HouseholdData => ({ ...household, accounts: [...household.accounts, DOLLARS, EUROS].slice(0, household.accounts.length + count - 1) })
/** Home's figures in three currencies. */
export const THREE_ON_HOME: HouseholdData = (() => {
  const five = withFiveCurrencies(household)
  return { ...five, snapshot: { ...five.snapshot, currencies: five.snapshot.currencies.slice(0, 3) } }
})()
/** Forecast's in two. */
export const TWO_ON_FORECAST: HouseholdData = (() => {
  const { timeline } = household
  const [pesos] = timeline.by_currency
  return { ...household, timeline: { ...timeline, currencies: [pesos.currency, 'USD'], by_currency: [pesos, { ...pesos, currency: 'USD', by_account: [], events: [] }] } }
})()

const tagsAt = (url: string, heading: string) => async (page: Page): Promise<Locator> => {
  await openPage(page, url, heading, LISTED)
  await openTagFilter(page)
  return tagField(page)
}
const plans = async (page: Page, id: string): Promise<Locator> => {
  await openPage(page, DUE_URL, 'Plans', LISTED)
  await expect(page.getByTestId(id)).toBeVisible()
  return page.getByTestId(id)
}

const tag = { pr: 'A', in: 'filters', label: 'Tag', called: 'Filter by tag', other: { label: 'Japan trip' } } as const
const currency = { pr: 'A', in: 'bar', phoneOnly: true, label: null, called: 'Currency', other: 'USD' } as const
const bar = { pr: 'A', in: 'bar' } as const
const field = { pr: 'B', in: 'form' } as const

export const LISTS: readonly ListCase[] = [
  { ...tag, name: 'tag, Activity', open: tagsAt('/transactions', 'Activity') },
  { ...tag, name: 'tag, Home', open: tagsAt('/', 'Home') },
  { ...currency, name: 'currency, Home', open: currencyOn('/', 'Home', THREE_ON_HOME) },
  { ...currency, name: 'currency, net worth', open: currencyOn('/accounts', 'Accounts', inCurrencies(3)) },
  { ...currency, name: 'currency, Forecast', open: currencyOn('/forecast', 'Forecast', TWO_ON_FORECAST) },
  { ...bar, name: 'sort', label: null, called: 'Sort recurring entries', open: (page) => plans(page, 'recurring-sort'), other: 'amount' },
  { ...bar, name: 'status', label: null, called: 'Status', open: (page) => plans(page, 'recurring-status'), other: 'active' },
  {
    ...bar,
    name: 'due filter',
    phoneOnly: true,
    label: null,
    called: 'Show',
    open: async (page) => {
      await openPage(page, DUE_URL, 'Plans')
      await expandDue(page)
      return page.getByTestId('due-filter')
    },
    other: 'upcoming',
  },
  {
    ...bar,
    name: 'per page, entries',
    label: 'Per page',
    called: 'Per page',
    open: async (page) => {
      await openPage(page, '/transactions', 'Activity')
      return page.getByTestId('transactions-pager').getByLabel(/Per page/)
    },
    other: '50',
  },
  {
    ...bar,
    name: 'per page, scheduled',
    label: 'Per page',
    called: 'Per page',
    open: async (page) => {
      await openPage(page, '/transactions?view=scheduled', 'Activity')
      return page.getByTestId('scheduled-page-size')
    },
    other: '50',
  },
  {
    ...bar,
    name: 'household',
    label: 'Household',
    called: 'Household',
    open: openHousehold,
    other: '8',
  },
  { pr: 'A', in: 'form', name: 'currency of a wishlist item', label: 'Currency', called: 'Currency', open: inForm(openWish, part('#wishlist-currency')), other: 'USD' },

  { ...field, name: 'currency of an entry', label: 'Currency', called: 'Currency', open: inForm((page) => openEntry(page, BANK, false), part('#transaction-currency')), other: 'USD' },
  { ...field, name: 'recurring entry of an entry', label: 'Recurring entry', called: 'Recurring entry', open: inForm(openEntry, part('#transaction-budget-entry')), other: '990' },
  ...schedule('Repeat', openRepeat, 'repeat'),
  ...schedule('recurring form', openRecurring, 'recurring'),
  { ...field, name: 'category of a recurring entry', label: 'Category', called: 'Category', open: inForm(openRecurring, (form) => fieldAfter(form, 'Category')), other: { index: 3 } },
  { ...field, name: 'currency of a recurring entry', label: 'Currency', called: 'Currency', open: inForm(openRecurring, (form) => fieldAfter(form, 'Currency')), other: 'USD' },
  { ...field, name: 'budget of a recurring entry', label: 'Link to budget (optional)', called: 'Link to budget (optional)', open: inForm(openRecurring, (form) => fieldAfter(form, 'Link to budget (optional)')), other: { index: 2 } },
  { ...field, name: 'currency of a savings goal', label: 'Currency', called: 'Currency', open: inForm(openGoal, part('#allocation-currency')), other: 'USD' },
  { ...field, name: 'occurrence in Mark paid', label: 'Occurrence', called: 'Occurrence', open: inForm(openMarkPaid, part('[data-testid="mark-paid-occurrence"]')), other: '2026-04-10' },
  { ...field, name: 'occurrence in Mark paid, one to choose', label: 'Occurrence', called: 'Occurrence', open: inForm(openMarkPaidAsking, part('[data-testid="mark-paid-occurrence"]')), other: '2026-04-20' },
  { ...field, name: 'account type', label: 'Account type', called: 'Account type', open: inForm(openAccount, part('#account-form-type')), other: 'savings' },
  { ...field, name: 'bank', label: 'Bank', called: 'Bank', open: inForm(openAccount, part('#account-form-bank')), other: 'bpi' },
  { ...field, name: 'account currency', label: 'Account currency', called: 'Account currency', open: inForm(openAccount, part('#account-form-currency')), other: 'USD' },
  { ...field, name: 'card network', label: 'Card network', called: 'Card network', open: inForm((page) => openAccount(page, 'credit'), part('#account-card-network')), other: 'visa' },
  { ...field, name: 'due day', label: 'Due date (day of month)', called: 'Due date (day of month)', open: inForm((page) => openAccount(page, 'credit'), part('#account-form-due-day')), other: '15' },
  { ...field, name: 'closing day', label: 'Statement closes (day of month)', called: 'Statement closes (day of month)', open: inForm((page) => openAccount(page, 'credit'), part('#account-form-close-day')), other: '24' },
  { ...field, name: 'minimum due rule', label: 'Minimum due rule', called: 'Minimum due rule', open: inForm((page) => openAccount(page, 'credit'), part('#minimum-due-preset')), other: 'hsbc' },
  { ...field, name: 'loan kind', label: 'Kind', called: 'Kind', open: inForm((page) => openAccount(page, 'loan'), (form) => fieldAfter(form, 'Kind')), other: 'home' },
  { ...field, name: 'loan amortization', label: 'Amortization', called: 'Amortization', open: inForm((page) => openAccount(page, 'loan'), (form) => fieldAfter(form, 'Amortization')), other: 'reduce_term' },
  { ...field, name: 'role of a person', label: null, called: 'Role for Jun R.', open: inForm(openShare, part('[data-testid="share-row-role"]')), other: 'viewer' },
  { ...field, name: 'role for a new person', label: 'Role', called: 'Role', open: inForm(findPerson, part('[data-testid="share-role"]')), other: 'editor' },
  { ...field, name: 'type of a category', label: 'Type', called: 'Type', open: inForm(openCategory, (form) => fieldAfter(form, 'Type')), other: 'income' },
  { ...field, name: 'default currency at sign-up', label: 'Default currency', called: 'Default currency', open: inForm(openSignUp, part('#defaultCurrency')), other: 'USD' },
]

export const listNamed = (name: string): ListCase => {
  const found = LISTS.find((list) => list.name === name)
  if (!found) throw new Error(`no list named ${name}`)
  return found
}

// ─── What each form sends ───────────────────────────────────────────────────────────────────────

export interface FormSave {
  name: string
  pr: 'A' | 'B'
  /** Fills the form, chooses in its lists and presses save. */
  save: (page: Page) => Promise<void>
  /** How many requests that change something it makes. */
  sends?: number
}

const press = (form: Locator, name: string): Promise<void> => named(form, name).click()
const repeat = (name: string, choose: (form: Locator) => Promise<void>, account?: string): FormSave => ({
  name: `Repeat, ${name}`,
  pr: 'B',
  save: async (page) => {
    const form = await openRepeat(page, account)
    await choose(form)
    await saveButton(form).click()
  },
})
const recurring = (name: string, choose: (form: Locator) => Promise<void>, account?: string): FormSave => ({
  name: `recurring entry, ${name}`,
  pr: 'B',
  save: async (page) => {
    const form = await openRecurring(page, account)
    await choose(form)
    await press(form, 'Save recurring entry')
  },
})
/** The schedule's lists, the same in both forms, but that a Repeat's day is its date's. */
const schedules = (make: typeof repeat, prefix: 'repeat' | 'recurring'): FormSave[] => [
  make('nothing chosen', () => Promise.resolve()),
  make('quarterly', async (form) => {
    await chooseIn(form.locator('[data-field="cadence"]'), 'quarterly')
    if (prefix === 'recurring') await chooseIn(form.locator('[data-field="day"]'), { index: 2 })
  }),
  make('weekly', async (form) => {
    await chooseIn(form.locator('[data-field="cadence"]'), 'weekly')
    if (prefix === 'recurring') await chooseIn(form.getByTestId('weekday-select'), '6')
  }),
  make('a bill on a card', (form) => chooseIn(form.getByTestId(`${prefix}-kind`), 'bill'), CARD),
  make('a bill on a bank account', (form) => chooseIn(form.getByTestId(`${prefix}-bank-kind`), 'bill')),
  make('a subscription on a bank account', (form) => chooseIn(form.getByTestId(`${prefix}-bank-kind`), 'subscription')),
]

const accounts = (name: string, type: 'checking' | 'credit' | 'loan' | 'e_wallet' | 'cash', choose: (form: Locator) => Promise<void>): FormSave => ({
  name: `account, ${name}`,
  pr: 'B',
  save: async (page) => {
    const form = await openAccount(page, type)
    await choose(form)
    await press(form, 'Create account')
  },
})

/**
 * An account renamed from its own page, which is where one is changed. What the baseline has for these, for a new
 * wallet and for new cash was written by hand from what the app sent when they were added.
 */
const accountEdit = (kind: string, account: string): FormSave => ({
  name: `account edited, ${kind}`,
  pr: 'B',
  save: async (page) => {
    const data = withLoan(household)
    await openPage(page, '/accounts', 'Accounts', data)
    const id = data.accounts.find((one) => one.name === account)!.id
    await addRoutes(page, [...pagesOf(data, () => data.accounts), loanScheduleRoute(), apiRoute('PUT', `/accounts/${id}`, data.accounts.find((one) => one.id === id))])
    await openFromList(page, account)
    await chooseAction(page, 'Edit account')
    const form = windowOf(page)
    await form.getByPlaceholder('Enter account name').fill('Rainy day')
    await press(form, 'Update account')
  },
})

/** Every form with a list, saved with its first values, with others, and with a list put back to nothing chosen. */
export const FORM_SAVES: readonly FormSave[] = [
  { name: 'wishlist item, nothing chosen', pr: 'A', save: async (page) => press(await openWish(page), 'Add') },
  {
    name: 'wishlist item, another currency',
    pr: 'A',
    save: async (page) => {
      const form = await openWish(page)
      await chooseIn(form.locator('#wishlist-currency'), 'USD')
      await press(form, 'Add')
    },
  },
  {
    name: 'wishlist item, changed',
    pr: 'A',
    save: async (page) => {
      await openPage(page, '/allocations?tab=wishlist', 'Plans')
      await wishRows(page).getByTestId('wishlist-name').first().click()
      await named(page.getByTestId('wishlist-details'), 'Edit').click()
      const form = windowOf(page)
      await chooseIn(form.locator('#wishlist-currency'), 'JPY')
      await press(form, 'Update')
    },
  },
  {
    name: 'entry, planned in another currency',
    pr: 'B',
    save: async (page) => {
      const form = await openEntry(page, BANK, false)
      await chooseIn(form.locator('#transaction-currency'), 'USD')
      await saveButton(form).click()
    },
  },
  {
    name: 'entry, linked to a recurring one',
    pr: 'B',
    save: async (page) => {
      const form = await openEntry(page)
      await chooseIn(form.locator('#transaction-budget-entry'), '990')
      await saveButton(form).click()
    },
  },
  {
    name: 'entry, linked and then to none',
    pr: 'B',
    save: async (page) => {
      const form = await openEntry(page)
      await chooseIn(form.locator('#transaction-budget-entry'), '990')
      await openMore(form)
      await chooseIn(form.locator('#transaction-budget-entry'), { label: 'None' })
      await saveButton(form).click()
    },
  },
  ...schedules(repeat, 'repeat'),
  ...schedules(recurring, 'recurring'),
  {
    ...recurring('category, currency and budget', async (form) => {
      await chooseIn(fieldAfter(form, 'Category'), { index: 3 })
      await chooseIn(fieldAfter(form, 'Currency'), 'USD')
      await chooseIn(fieldAfter(form, 'Link to budget (optional)'), { index: 2 })
    }),
  },
  {
    ...recurring('a category and a budget and then none', async (form) => {
      await chooseIn(fieldAfter(form, 'Category'), { index: 3 })
      await chooseIn(fieldAfter(form, 'Link to budget (optional)'), { index: 2 })
      await chooseIn(fieldAfter(form, 'Category'), { label: 'Uncategorized' })
      await chooseIn(fieldAfter(form, 'Link to budget (optional)'), { label: 'No linked envelope' })
    }),
  },
  {
    ...recurring('autopay', async (form) => {
      // After the save the app asks what autopay would post. An answer that fails leaves it at the one request.
      await form.page().route(/\/budget-entries\/\d+\/auto-post-preview$/, (route) => route.fulfill({ status: 500, json: {} }))
      await chooseIn(form.getByTestId('recurring-settlement'), 'autopay')
    }),
  },
  {
    name: 'savings goal, another currency',
    pr: 'B',
    save: async (page) => {
      const form = await openGoal(page)
      await chooseIn(form.locator('#allocation-currency'), 'USD')
      await press(form, 'Create savings tracker')
    },
  },
  {
    name: 'Mark paid, another date',
    pr: 'B',
    save: async (page) => {
      const form = await openMarkPaid(page)
      await chooseIn(form.getByTestId('mark-paid-occurrence'), '2026-04-10')
      await form.getByTestId('mark-paid-date').fill(TODAY)
      await form.getByTestId('mark-paid-submit').click()
    },
  },
  accounts('nothing chosen', 'checking', () => Promise.resolve()),
  accounts('type, bank and currency', 'checking', async (form) => {
    await chooseIn(form.locator('#account-form-type'), 'savings')
    await chooseIn(form.locator('#account-form-bank'), 'bpi')
    await chooseIn(form.locator('#account-form-currency'), 'USD')
  }),
  accounts('a bank and then none', 'checking', async (form) => {
    await chooseIn(form.locator('#account-form-bank'), 'bpi')
    await chooseIn(form.locator('#account-form-bank'), { label: 'None' })
  }),
  accounts('a card', 'credit', async (form) => {
    await chooseIn(form.locator('#account-card-network'), 'visa')
    await chooseIn(form.locator('#account-form-due-day'), '15')
    await chooseIn(form.locator('#account-form-close-day'), '24')
    await chooseIn(form.locator('#minimum-due-preset'), 'hsbc')
  }),
  accounts('a card with all of it and then none', 'credit', async (form) => {
    for (const [id, value, nothing] of [['account-card-network', 'visa', 'None'], ['account-form-due-day', '15', 'Select day'], ['account-form-close-day', '24', 'Select day'], ['minimum-due-preset', 'hsbc', 'None']] as const) {
      await chooseIn(form.locator(`#${id}`), value)
      await chooseIn(form.locator(`#${id}`), { label: nothing })
    }
  }),
  accounts('a loan', 'loan', async (form) => {
    await chooseIn(fieldAfter(form, 'Kind'), 'home')
    await chooseIn(fieldAfter(form, 'Amortization'), 'reduce_term')
  }),
  accounts('a wallet', 'e_wallet', () => Promise.resolve()),
  accounts('cash', 'cash', () => Promise.resolve()),
  accountEdit('checking', BANK),
  accountEdit('savings', 'Metrobank Savings'),
  accountEdit('a card', CARD),
  accountEdit('a loan', housingLoan.name),
  accountEdit('a wallet', 'GCash'),
  accountEdit('cash', 'Cash on hand'),
  {
    name: 'role of a person',
    pr: 'B',
    save: async (page) => {
      const form = await openShare(page)
      await mockApi(page, [apiRoute('PATCH', '/accounts/11/shares/311', {})])
      await chooseIn(form.getByTestId('share-row-role'), 'viewer')
      await page.getByTestId('confirm-dialog-confirm').click()
    },
  },
  {
    name: 'role for a new person',
    pr: 'B',
    save: async (page) => {
      const form = await findPerson(page)
      await chooseIn(form.getByTestId('share-role'), 'editor')
      await press(form, 'Share with Lia M.')
    },
  },
  {
    name: 'category, another type',
    pr: 'B',
    save: async (page) => {
      const form = await openCategory(page)
      await chooseIn(fieldAfter(form, 'Type'), 'income')
      await press(form, 'Create')
    },
  },
  {
    name: 'sign-up, another currency',
    pr: 'B',
    save: async (page) => {
      const form = await openSignUp(page)
      for (const [id, value] of [['firstName', 'Mara'], ['lastName', 'Santos'], ['email', 'mara@example.com'], ['password', 'Made-up-1'], ['confirmPassword', 'Made-up-1']] as const) {
        const box = form.locator(`#${id}`)
        if ((await box.count()) > 0) await box.fill(value)
      }
      await chooseIn(form.locator('#defaultCurrency'), 'USD')
      await form.locator('button[type="submit"]').click()
    },
  },
]

/** A bill with an end that was stored as `kind`, in the form that changes it. */
export async function openStored(page: Page, over: Partial<FullBudgetEntry>): Promise<Locator> {
  await payServer(page, { debts: [], held: [], entries: [{ entry: entryOf('Water', 700, '2026-03-20', { end_mode: 'after_occurrences', max_occurrences: 3, occurrences_paid: 0, ...over }), days: [{ day: '2026-03-20' }] }] })
  await page.goto(DUE_URL)
  await editEntry(page, 'Water')
  const form = windowOf(page)
  await expect(form.getByTestId('recurring-bank-kind')).toBeVisible()
  return form
}
