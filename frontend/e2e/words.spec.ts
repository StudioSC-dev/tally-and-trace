// STU-1032: what went wrong and what is being deleted, in plain words, and one word for one thing.
import { expect, test } from '@playwright/test'
import type { Locator, Page } from '@playwright/test'
import type { Allocation, FullBudgetEntry } from '@tally-trace/shared'
import { chooseAction } from './support/accountPage'
import { chooseAccount } from './support/accountSelect'
import { addButton } from './support/add'
import { openBudget, openGoal } from './support/budgets'
import { accountDetailRoutes, dueRowRoutes, household, householdDialogRoutes, householdViewRoutes, householdWishlistRoutes, mockHousehold, noEnvelopesHousehold, rankedGoals, withDueRows, withUnpostedRide, withZeroTimelineEvent, ZERO_EVENT_NAME } from './support/fixtures/household'
import type { HouseholdData } from './support/fixtures/household'
import { addRoutes, apiRoute, errorRoute, mockApi, sequenceRoute } from './support/mockApi'
import type { ApiMock } from './support/mockApi'
import { amountBox, descriptionBox, entryForm, openMore, saveButton, setPosted } from './support/entryForm'
import { dueOnHome, homeDue, upcomingOf } from './support/homeDue'
import { shot } from './support/shot'
import { DUE_URL, entryRow, expandDue, filterDue } from './support/transactions'
import { menuChoice, moreButton } from './support/settingsMenus'
import { temporaryTag } from './support/tagsFake'

test.use({ locale: 'en-US' })

const PAYROLL = household.accounts.find((account) => account.name === 'BPI Payroll')!
const SHARER = household.user.id

const READY_MS = 15_000

/** Presses Tab until `target` has the focus, as a keyboard reader would. */
async function tabTo(page: Page, target: Locator): Promise<void> {
  await expect(async () => {
    await page.keyboard.press('Tab')
    await expect(target).toBeFocused({ timeout: 100 })
  }).toPass({ timeout: READY_MS, intervals: [0] })
}

test('page not found: signed in', async ({ page }) => {
  await mockHousehold(page, household)
  await page.goto('/no-such-page')
  await expect(page.getByRole('heading', { level: 1, name: 'Page not found' })).toBeVisible({ timeout: READY_MS })
  await expect(page.getByText('There is nothing at this address.')).toBeVisible()
  await expect(page.locator('main').getByRole('button')).toHaveText(['Go to Home'])
  await shot(page, 'not-found-signed-in')
  const home = page.getByRole('button', { name: 'Go to Home' })
  await tabTo(page, home)
  await page.keyboard.press('Enter')
  await expect(page).toHaveURL(/\/$/)
  await expect(page.getByTestId('due-next')).toBeVisible({ timeout: READY_MS })
})

test('page not found: signed out', async ({ page }) => {
  await mockApi(page, [])
  await page.goto('/no-such-page')
  await expect(page.getByRole('heading', { level: 1, name: 'Page not found' })).toBeVisible({ timeout: READY_MS })
  await expect(page.getByText('There is nothing at this address.')).toBeVisible()
  await expect(page.getByRole('button')).toHaveText(['Go to sign in'])
  await shot(page, 'not-found-signed-out')
  const signIn = page.getByRole('button', { name: 'Go to sign in' })
  await tabTo(page, signIn)
  await page.keyboard.press('Enter')
  await expect(page).toHaveURL(/\/login$/)
  await expect(page.getByRole('heading', { level: 1, name: 'Sign in' })).toBeVisible()
})

test('verify email without a token', async ({ page }) => {
  const api = await mockApi(page, [])
  await page.goto('/verify-email')
  await expect(page.getByRole('heading', { name: 'Verification failed' })).toBeVisible({ timeout: READY_MS })
  await expect(page.getByText('No verification token provided.')).toBeVisible()
  await shot(page, 'verify-without-token')
  await page.getByRole('button', { name: 'Go to login' }).click()
  await expect(page).toHaveURL(/\/login$/)
  expect(api.requests()).toEqual([])
})

// ─── A first load that fails ──────────────────────────────────────────────────────────────────────

/** A read that answers as the server does when it breaks, then as a lost connection, then as it should. */
async function breaking(page: Page, path: string): Promise<(now: 'offline' | 'mended') => void> {
  let state: 'broken' | 'offline' | 'mended' = 'broken'
  await page.route((url) => url.pathname === `/api/v1${path}`, async (route) => {
    if (state === 'mended') return route.fallback()
    if (state === 'offline') return route.abort('internetdisconnected')
    await route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ detail: 'boom' }) })
  })
  return (now) => (state = now)
}

interface Read {
  /** The page and the section. */
  name: string
  path: string
  feed: string
  message: string
  testId: string
  /** Gets to the section, from the page as it opens. */
  open?: (page: Page) => Promise<void>
  content: (page: Page) => Locator
}

const tab = (name: string) => (page: Page) => page.getByTestId(`household-tab-${name}`).click()
const HOUSEHOLD = `/accounts/household?sharer=${SHARER}`

const READS: readonly Read[] = [
  { name: 'an account, Activity', path: `/accounts/${PAYROLL.id}`, feed: '/transactions/', message: 'Could not load the transactions.', testId: 'account-transactions-error', content: (p) => p.getByTestId('account-transactions').getByRole('button', { name: 'Meralco February bill' }) },
  { name: 'Household, Dashboard', path: HOUSEHOLD, feed: `/household/${SHARER}/dashboard`, message: 'Could not load this Household.', testId: 'load-failed', content: (p) => p.getByTestId('household-dashboard') },
  { name: 'Household, Transactions', path: HOUSEHOLD, feed: `/household/${SHARER}/transactions`, message: 'Could not load transactions.', testId: 'load-failed', open: tab('transactions'), content: (p) => p.getByTestId('household-transactions') },
  { name: 'Household, Upcoming', path: HOUSEHOLD, feed: `/household/${SHARER}/upcoming`, message: 'Could not load what is due.', testId: 'load-failed', open: tab('upcoming'), content: (p) => p.getByTestId('household-upcoming-tab') },
  { name: 'Household, Monthly', path: HOUSEHOLD, feed: `/household/${SHARER}/monthly`, message: 'Could not load the monthly totals.', testId: 'load-failed', open: tab('monthly'), content: (p) => p.getByTestId('household-month').first() },
  { name: 'Settings, categories', path: '/settings', feed: '/categories/', message: 'Could not load categories.', testId: 'categories-error', content: (p) => p.getByText(household.categories[0]!.name, { exact: true }) },
  { name: 'Settings, tags', path: '/settings', feed: '/tags/', message: 'Could not load tags.', testId: 'tags-error', content: (p) => p.getByTestId('tags-list') },
]

for (const read of READS) {
  test(`could not load: ${read.name}`, async ({ page }) => {
    await mockHousehold(page, household)
    await addRoutes(page, [...householdViewRoutes(household), ...accountDetailRoutes(household, PAYROLL.id)])
    const next = await breaking(page, read.feed)
    await page.goto(read.path)
    await read.open?.(page)
    const failed = page.getByTestId(read.testId)
    const again = failed.getByRole('button', { name: 'Try again' })
    await expect(failed).toContainText(read.message, { timeout: READY_MS })
    await expect(again).toBeVisible()
    await expect(page.getByText('boom')).toHaveCount(0)
    await shot(page, `could-not-load-${read.name.replace(/\W+/g, '-')}`)

    next('offline')
    const lost = page.waitForEvent('requestfailed')
    await again.click()
    await lost
    await expect(again).toBeEnabled()
    await expect(failed).toContainText(read.message)
    await expect(read.content(page)).toHaveCount(0)

    next('mended')
    await again.click()
    await expect(read.content(page)).toBeVisible()
    await expect(failed).toHaveCount(0)
  })
}

// ─── What is being deleted ────────────────────────────────────────────────────────────────────────

const LONG = 'Emergency money for the whole family and every cousin in Cebu, Davao and Baguio'

interface Deleting {
  thing: 'account' | 'budget' | 'savings goal'
  /** The one that is deleted, with its name as the fixtures have it. */
  id: number
  name: string
  url: string
  path: string
  /** Gets to the press that asks. */
  ask: (page: Page, name: string) => Promise<void>
}

const CHECKING = household.accounts.find((account) => account.name === 'BPI Payroll')!
const BUDGET = household.allocations.find((one) => one.allocation_type === 'budget' && one.is_active)!
const GOAL = rankedGoals(household.allocations)[0]!

const DELETING: readonly Deleting[] = [
  { thing: 'account', id: CHECKING.id, name: CHECKING.name, url: `/accounts/${CHECKING.id}`, path: `/accounts/${CHECKING.id}`, ask: (page) => chooseAction(page, 'Delete account') },
  {
    thing: 'budget', id: BUDGET.id, name: BUDGET.name, url: '/allocations?tab=budgets', path: `/allocations/${BUDGET.id}`,
    ask: async (page, name) => (await openBudget(page, name)).getByTestId('budget-delete').click(),
  },
  {
    thing: 'savings goal', id: GOAL.id, name: GOAL.name, url: '/allocations?tab=savings', path: `/allocations/${GOAL.id}`,
    // Its actions stay open behind the question.
    ask: async (page, name) => {
      const actions = page.getByTestId('goal-actions')
      if ((await actions.count()) === 0) await openGoal(page, name)
      await actions.getByRole('button', { name: 'Delete savings goal' }).click()
    },
  },
]

/** The household with the one that is deleted under `name`. */
function renamed(one: Deleting, name: string): HouseholdData {
  const rename = <T extends { id: number; name: string }>(rows: T[]): T[] => rows.map((row) => (row.id === one.id ? { ...row, name } : row))
  return one.thing === 'account' ? { ...household, accounts: rename(household.accounts) } : { ...household, allocations: rename(household.allocations) }
}

for (const one of DELETING) {
  for (const [kind, name] of [['', one.name], [', a long name', LONG]] as const) {
    test(`the question names it: ${one.thing}${kind}`, async ({ page }) => {
      const data = renamed(one, name)
      const api = await mockHousehold(page, data)
      await addRoutes(page, [
        ...accountDetailRoutes(data, CHECKING.id),
        sequenceRoute<{ detail?: string }>('DELETE', one.path, [{ status: 409, body: { detail: 'Still in use by a made-up rule' } }, { body: {} }]),
      ])
      await page.goto(one.url)
      await one.ask(page, name)
      const question = page.getByTestId('confirm-dialog')
      await expect(question.getByTestId('confirm-dialog-title')).toHaveText(`Delete ${name}?`)
      await expect(question.getByTestId('confirm-dialog-message')).toHaveText(`Are you sure you want to delete ${name}?`)
      await expect(question.getByTestId('confirm-dialog-confirm')).toHaveText(`Delete ${one.thing}`)
      await expect(question).not.toContainText(/allocation|envelope/i)
      expect(await question.evaluate((box) => [box, ...box.querySelectorAll('h2, p')].filter((el) => el.scrollWidth > el.clientWidth + 1).length), 'nothing is cut').toBe(0)
      await shot(page, `delete-${one.thing.replace(' ', '-')}${kind ? '-long' : ''}`)

      await question.getByTestId('confirm-dialog-cancel').click()
      await expect(question).toHaveCount(0)
      expect(api.count('DELETE', one.path)).toBe(0)

      await one.ask(page, name)
      await question.getByTestId('confirm-dialog-confirm').click()
      await expect(question.getByTestId('confirm-dialog-error')).toHaveText('Still in use by a made-up rule')
      await expect(question.getByTestId('confirm-dialog-title')).toHaveText(`Delete ${name}?`)
      expect(api.count('DELETE', one.path)).toBe(1)

      await question.getByTestId('confirm-dialog-confirm').click()
      await expect(question).toHaveCount(0)
      expect(api.requests().filter((request) => request.startsWith('DELETE'))).toEqual([`DELETE ${one.path}`, `DELETE ${one.path}`])
    })
  }
}

// ─── One word for one thing ───────────────────────────────────────────────────────────────────────

const OLD_WORDS = /envelope|tracker|allocation|cadence/i

/** Every line the page says: what shows, what a screen reader hears, and the choices of its fields. */
const saidOn = (page: Page): Promise<string[]> =>
  page.evaluate(() => {
    const ATTRIBUTES = ['aria-label', 'aria-description', 'aria-valuetext', 'placeholder', 'title', 'alt']
    // Every text in the page as well: a list's choices are in it before the list is opened.
    const texts: string[] = []
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT)
    while (walker.nextNode()) texts.push(walker.currentNode.textContent ?? '')
    const said = [
      document.body.innerText,
      ...texts,
      ...Array.from(document.querySelectorAll(ATTRIBUTES.map((name) => `[${name}]`).join(',')), (el) => ATTRIBUTES.map((name) => el.getAttribute(name) ?? '').join('\n')),
    ]
    return said.join('\n').split('\n').filter((line) => line.trim() !== '')
  })

async function noOldWords(page: Page, where: string): Promise<void> {
  expect((await saidOn(page)).filter((line) => OLD_WORDS.test(line)), where).toEqual([])
}

const top = (page: Page): Locator => page.getByRole('dialog').last()
const press = (page: Page, name: string | RegExp): Promise<void> => page.getByRole('button', { name, exact: true }).first().click()

async function closeTop(page: Page): Promise<void> {
  const before = await page.getByRole('dialog').count()
  await page.keyboard.press('Escape')
  await expect(page.getByRole('dialog')).toHaveCount(before - 1)
}

/** The first save of `path` is refused with a reason and the second with none. */
const refusedTwice = (path: string) =>
  sequenceRoute<{ detail?: string }>('POST', path, [{ status: 422, body: { detail: 'Made-up refusal' } }, { status: 422, body: {} }])

/** Saves a filled form twice and reads the words of each refusal once it shows: the server's, then ours. */
async function refusedSaves(page: Page, api: ApiMock, path: string, save: () => Promise<void>, error: Locator, ours: string): Promise<void> {
  for (const [sent, message] of [[1, 'Made-up refusal'], [2, ours]] as const) {
    await save()
    await expect.poll(() => api.count('POST', path)).toBe(sent)
    await expect(error).toHaveText(message)
    await noOldWords(page, `a refused save that says: ${message}`)
  }
}

interface PlansForm {
  tab: 'budgets' | 'savings'
  noun: string
  add: string
  addFirst: string
  submit: string
}

for (const { tab, noun, add, addFirst, submit } of [
  { tab: 'budgets', noun: 'budget', add: 'Add budget', addFirst: 'Set a budget', submit: 'Create budget' },
  { tab: 'savings', noun: 'savings goal', add: 'Add savings goal', addFirst: 'Add a goal', submit: 'Create savings goal' },
] satisfies PlansForm[]) {
  const title = tab === 'budgets' ? 'Budgets' : 'Savings'

  test(`one word for one thing: Plans ${title}`, async ({ page }) => {
    const api = await mockHousehold(page, household)
    await addRoutes(page, [refusedTwice('/allocations/')])
    await page.goto(`/allocations?tab=${tab}`)
    if (tab === 'budgets') {
      await openBudget(page, 'Dining out')
      await noOldWords(page, 'a card, open')
      await page.getByTestId('open-budget-history').click()
      await expect(top(page)).toBeVisible()
      await noOldWords(page, 'its past periods')
      await closeTop(page)
      await page.getByTestId('budget-edit').click()
    } else {
      await openGoal(page, 'Emergency fund')
      await noOldWords(page, 'what a goal offers')
      await press(page, 'Edit savings goal')
    }
    await expect(page.getByRole('heading', { name: `Edit ${noun}` })).toBeVisible()
    await noOldWords(page, 'the form for one that is there')
    await page.goto(`/allocations?tab=${tab}`)
    await press(page, add)
    await expect(page.getByRole('heading', { name: `Create ${noun}` })).toBeVisible()
    await noOldWords(page, 'the empty form')
    await press(page, submit)
    await noOldWords(page, 'a form that is not valid')
    await top(page).locator('[data-field="name"]').fill('House fund')
    if (tab === 'budgets') await top(page).getByRole('button', { name: 'Dining out', exact: true }).click()
    else await chooseAccount(top(page), 'account_id', 'BPI Payroll')
    for (const amount of await top(page).locator('input[type="number"]').all()) {
      if ((await amount.inputValue()) === '') await amount.fill('3000')
    }
    await refusedSaves(page, api, '/allocations/', () => press(page, submit), page.getByTestId('allocation-form-error'), `Could not save this ${noun}. Please try again.`)
  })

  test(`one word for one thing: Plans ${title}, with none`, async ({ page }) => {
    await mockHousehold(page, noEnvelopesHousehold)
    await page.goto(`/allocations?tab=${tab}`)
    await expect(page.getByRole('button', { name: addFirst, exact: true })).toBeVisible({ timeout: READY_MS })
    await noOldWords(page, 'no records')
    await press(page, addFirst)
    await expect(page.getByRole('heading', { name: `Create ${noun}` })).toBeVisible()
    await noOldWords(page, 'the first one')
  })

  test(`one word for one thing: Plans ${title}, not loaded`, async ({ page }) => {
    await mockHousehold(page, household)
    await addRoutes(page, [errorRoute('GET', '/allocations/', 500, 'boom'), errorRoute('GET', '/allocations/ranked', 500, 'boom')])
    await page.goto(`/allocations?tab=${tab}`)
    await expect(page.getByRole('button', { name: /^(Try again|Retry)$/ }).first()).toBeVisible({ timeout: READY_MS })
    await noOldWords(page, 'a failed load')
  })
}

test('one word for one thing: Plans Recurring', async ({ page }) => {
  const api = await mockHousehold(page, household)
  await addRoutes(page, [...householdDialogRoutes(household), ...dueRowRoutes(household), refusedTwice('/budget-entries/')])
  await page.goto('/allocations?tab=recurring')
  await expect(page.getByTestId('to-pay-total')).toBeVisible({ timeout: READY_MS })
  await noOldWords(page, 'the list')
  await page.getByRole('button', { name: /^Netflix Standard/ }).first().click()
  await expect(top(page)).toBeVisible()
  await noOldWords(page, 'the details of an entry')
  await closeTop(page)
  await press(page, 'Add recurring entry')
  await expect(page.getByRole('heading', { name: 'Add recurring entry' })).toBeVisible()
  await noOldWords(page, 'the empty form')
  const submit = top(page).locator('button[type="submit"]')
  await submit.click()
  await noOldWords(page, 'a form that is not valid')
  await top(page).locator('input[type="text"]').first().fill('Rent')
  await top(page).locator('[data-field="amount"] input, input[data-field="amount"], input[type="number"]').first().fill('100')
  await chooseAccount(top(page), 'account_id', 'BPI Payroll')
  await refusedSaves(page, api, '/budget-entries/', () => submit.click(), page.getByTestId('recurring-save-error'), 'Could not save the recurring entry. Please try again.')
})

test('one word for one thing: Plans Wishlist', async ({ page }) => {
  const api = await mockHousehold(page, household)
  await addRoutes(page, [...householdWishlistRoutes(), refusedTwice('/wishlist/')])
  await page.goto('/allocations?tab=wishlist')
  await expect(page.getByTestId('wishlist-panel')).toBeVisible({ timeout: READY_MS })
  await expect(page.getByText('Work laptop').first()).toBeVisible()
  await noOldWords(page, 'the list')
  await press(page, 'Add wishlist item')
  await expect(top(page)).toBeVisible()
  await noOldWords(page, 'the form')
  const submit = top(page).locator('button[type="submit"]')
  await submit.click()
  await noOldWords(page, 'a form that is not valid')
  await top(page).locator('input[type="text"]').first().fill('New monitor')
  await top(page).locator('input[type="number"]').first().fill('9000')
  await refusedSaves(page, api, '/wishlist/', () => submit.click(), page.getByTestId('wishlist-save-error'), 'Could not save the wishlist item.')
})

test('one word for one thing: Home', async ({ page }) => {
  await mockHousehold(page, household)
  await page.goto('/')
  await expect(page.getByTestId('envelopes')).toBeVisible({ timeout: READY_MS })
  await expect(page.getByTestId('due-next')).toBeVisible()
  await noOldWords(page, 'with records')
})

test('one word for one thing: Home, with none and not loaded', async ({ page }) => {
  await mockHousehold(page, noEnvelopesHousehold)
  await page.goto('/')
  await expect(page.getByTestId('envelopes-none')).toBeVisible({ timeout: READY_MS })
  await noOldWords(page, 'no records')
  await addRoutes(page, [errorRoute('GET', '/allocations/', 500, 'boom')])
  await page.reload()
  await expect(page.getByTestId('envelopes-failed')).toBeVisible({ timeout: READY_MS })
  await noOldWords(page, 'a failed load')
})

test('one word for one thing: Activity', async ({ page }) => {
  const api = await mockHousehold(page, household)
  await addRoutes(page, [...householdDialogRoutes(household), refusedTwice('/transactions/repeating')])
  await page.goto('/transactions')
  await page.getByText('Meralco February bill').first().click()
  await expect(top(page)).toBeVisible({ timeout: READY_MS })
  await noOldWords(page, 'the details of an entry')
  await closeTop(page)
  await addButton(page).click()
  const form = entryForm(page)
  await expect(form).toBeVisible()
  await noOldWords(page, 'the empty form')
  await openMore(form)
  await form.getByTestId('repeat-toggle').check()
  await expect(form.getByText('Repeats', { exact: true })).toBeVisible()
  await noOldWords(page, 'an entry that repeats')
  await saveButton(form).click()
  await noOldWords(page, 'a form that is not valid')
  // The form moves to what is missing a moment after the press, and typing waits for that.
  await expect(amountBox(form)).toBeFocused()
  await amountBox(form).fill('350')
  await chooseAccount(form, 'account_id', 'BPI Payroll')
  await descriptionBox(form).fill('Water delivery')
  await expect(descriptionBox(form)).toHaveValue('Water delivery')
  await expect(amountBox(form)).toHaveValue('350')
  await refusedSaves(page, api, '/transactions/repeating', () => saveButton(form).click(), form.getByTestId('transaction-form-error'), 'Could not save the transaction. Please try again.')
})

test('one word for one thing: a recurring entry from an account', async ({ page }) => {
  await mockHousehold(page, household)
  await addRoutes(page, [...accountDetailRoutes(household, PAYROLL.id), ...householdDialogRoutes(household)])
  await page.goto(`/accounts/${PAYROLL.id}`)
  await expect(page.getByTestId('account-transactions')).toBeVisible({ timeout: READY_MS })
  await noOldWords(page, 'the account')
  await addButton(page).click()
  const form = entryForm(page)
  await openMore(form)
  await form.getByTestId('repeat-toggle').check()
  await expect(form.getByText('Repeats', { exact: true })).toBeVisible()
  await noOldWords(page, 'an entry that repeats')
})

// ─── Under the rows of Budgets and Savings ────────────────────────────────────────────────────────

const PAGED_GOAL = household.allocations.find((a) => a.name === 'Emergency fund')!
const PAGED_BUDGET = household.allocations.find((a) => a.name === 'Dining out')!
/** Three pages of the list both tabs read: 25 rows of the tab's own, and 3 of the other's on the first page. */
function pagedRows(tab: 'budgets' | 'savings'): Allocation[] {
  const [own, other] = tab === 'budgets' ? [PAGED_BUDGET, PAGED_GOAL] : [PAGED_GOAL, PAGED_BUDGET]
  const rows = (sample: Allocation, from: number, count: number) => Array.from({ length: count }, (_, i): Allocation => ({ ...sample, id: from + i, name: `${sample.name} ${i + 1}` }))
  return [...rows(other, 900, 3), ...rows(own, 700, 25)]
}

for (const [title, tab, noun] of [['Budgets', 'budgets', 'budgets'], ['Savings', 'savings', 'savings goals']] as const) {
  test(`list footer: ${title}`, async ({ page }) => {
    const all = pagedRows(tab)
    let failsNext = true
    await mockHousehold(page, household)
    await page.route((url) => url.pathname === '/api/v1/allocations/' && url.searchParams.get('ranked') === 'false', async (route) => {
      const query = new URL(route.request().url()).searchParams
      const [limit, offset] = [Number(query.get('limit')), Number(query.get('offset'))]
      if (offset > 0 && failsNext) return route.fulfill({ status: 500, json: { detail: 'boom' } })
      await route.fulfill({ json: { items: all.slice(offset, offset + limit), total: all.length, has_more: all.length > offset + limit } })
    })
    await page.goto(`/allocations?tab=${tab}`)
    const count = page.getByTestId('allocations-count')
    const toEnd = () => page.evaluate(() => window.scrollTo({ top: document.documentElement.scrollHeight, behavior: 'instant' }))
    // A further page that fails: what was read stays, and no count is given of a read that went wrong.
    await expect(async () => {
      await toEnd()
      await expect(page.getByTestId('allocations-more-error')).toBeVisible({ timeout: 500 })
    }).toPass({ timeout: READY_MS })
    await expect(page.getByTestId('allocations-more-error')).toContainText(`Could not load more ${noun}.`)
    await expect(count).toHaveCount(0)
    failsNext = false
    await page.getByTestId('allocations-more-retry').click()
    await expect(async () => {
      await toEnd()
      await expect(count).toHaveText(`Showing 25 of 25 ${noun}`, { timeout: 500 })
    }).toPass({ timeout: READY_MS })
    await expect(page.getByText(/End of|Scroll for more|Loading more/)).toHaveCount(0)
    await noOldWords(page, 'the whole list')
    await shot(page, `list-footer-${tab}`)
  })

  test(`list footer: ${title}, more to read`, async ({ page }) => {
    const all = pagedRows(tab)
    await mockHousehold(page, household)
    await page.route((url) => url.pathname === '/api/v1/allocations/' && url.searchParams.get('ranked') === 'false', async (route) => {
      const offset = Number(new URL(route.request().url()).searchParams.get('offset'))
      // The next page never comes, so the list stays at its first.
      if (offset > 0) return
      await route.fulfill({ json: { items: all.slice(0, 10), total: all.length, has_more: true } })
    })
    await page.goto(`/allocations?tab=${tab}`)
    // 10 rows are read, 3 of them the other tab's.
    await expect(page.getByTestId('allocations-count')).toHaveText(`Showing 7 ${noun}`, { timeout: READY_MS })
  })

  test(`list footer: ${title}, none and not loaded`, async ({ page }) => {
    await mockHousehold(page, noEnvelopesHousehold)
    await page.goto(`/allocations?tab=${tab}`)
    await expect(page.getByRole('button', { name: tab === 'budgets' ? 'Set a budget' : 'Add a goal', exact: true })).toBeVisible({ timeout: READY_MS })
    await expect(page.getByTestId('allocations-count')).toHaveCount(0)
    await addRoutes(page, [errorRoute('GET', '/allocations/', 500, 'boom')])
    await page.reload()
    await expect(page.getByRole('button', { name: /^(Try again|Retry)$/ }).first()).toBeVisible({ timeout: READY_MS })
    await expect(page.getByTestId('allocations-count')).toHaveCount(0)
  })
}

// ─── A required amount left empty ─────────────────────────────────────────────────────────────────

const NO_AMOUNT = 'Enter an amount greater than zero.'
/** Every request that writes. */
const written = (api: ApiMock): string[] => api.requests().filter((request) => !request.startsWith('GET '))

for (const [title, posted] of [['Add entry, posted', true], ['Add entry, planned', false]] as const) {
  test(`an empty amount: ${title}`, async ({ page }) => {
    const api = await mockHousehold(page, household)
    await addRoutes(page, householdDialogRoutes(household))
    await page.goto('/transactions')
    await addButton(page).click()
    const form = entryForm(page)
    await setPosted(form, posted)
    await descriptionBox(form).fill('Groceries')
    await expect(amountBox(form)).toHaveValue('')
    await saveButton(form).click()
    await expect(form.getByTestId(`field-error-${posted ? 'amount' : 'projected_amount'}`)).toHaveText(NO_AMOUNT)
    await shot(page, `empty-amount-${posted ? 'posted' : 'planned'}`)
    expect(written(api)).toEqual([])
  })
}

test('an empty amount: Add entry, installments', async ({ page }) => {
  const api = await mockHousehold(page, household)
  await addRoutes(page, householdDialogRoutes(household))
  await page.goto('/transactions')
  await addButton(page).click()
  const form = entryForm(page)
  await chooseAccount(form, 'account_id', 'HSBC Red Mastercard')
  await openMore(form)
  await form.getByTestId('installment-toggle').check()
  await descriptionBox(form).fill('Washing machine')
  await expect(amountBox(form)).toHaveValue('')
  await saveButton(form).click()
  await expect(form.getByTestId('field-error-installment_total')).toHaveText(NO_AMOUNT)
  await shot(page, 'empty-amount-installments')
  // A total that is there and wrong keeps its own message.
  await amountBox(form).fill('0')
  await saveButton(form).click()
  await expect(form.getByTestId('field-error-installment_total')).toHaveText('The purchase total must be more than zero.')
  expect(written(api)).toEqual([])
})

test('an empty amount: posting a planned payment', async ({ page }) => {
  const data = withUnpostedRide(household)
  const api = await mockHousehold(page, data)
  await addRoutes(page, householdDialogRoutes(data))
  await page.goto('/transactions')
  await page.getByText('Grab to Makati').first().click()
  await page.getByRole('button', { name: 'Mark as posted' }).click()
  const amount = page.locator('#posting-form-date').locator('xpath=ancestor::*[.//input[@type="number"]][1]').locator('input[type="number"]').first()
  await amount.fill('')
  await page.getByRole('button', { name: 'Save posted amount' }).click()
  await expect(page.getByTestId('posting-error')).toHaveText(NO_AMOUNT)
  await shot(page, 'empty-amount-posting')
  expect(written(api)).toEqual([])
})

// ─── An overdue row says it once ──────────────────────────────────────────────────────────────────

/** The row says `count` once, in red, to the eye and to a screen reader, and says "overdue" nowhere else. */
async function overdueOnce(row: Locator, count: string): Promise<void> {
  await expect(row).toContainText(count, { timeout: READY_MS })
  await expect(row.getByText(count, { exact: true })).toHaveCount(1)
  await expect(row.locator('.text-danger').filter({ hasText: count }), 'in red').toBeVisible()
  expect((await row.innerText()).match(/overdue/gi), 'on the row').toHaveLength(1)
  expect((await row.ariaSnapshot()).match(/overdue/gi), 'to a screen reader').toHaveLength(1)
}

test('overdue is said once: Home', async ({ page }) => {
  await mockHousehold(page, homeDue)
  await page.goto('/')
  const meralco = page.getByTestId('due-next').getByTestId('due-row').filter({ hasText: 'Meralco' })
  await overdueOnce(meralco, '1 day overdue')
  await expect(meralco).toContainText(/moved from Mar 10/i)
  // A row of missed dates, which has the count and no note of being overdue.
  await overdueOnce(page.getByTestId('due-next').getByTestId('due-row').filter({ hasText: 'Maynilad water' }), '10 days overdue')
  await shot(page, 'overdue-once-home')
})

test('overdue is said once: the due list', async ({ page }) => {
  const made = withDueRows(household, ['overduePayable', 'missed', 'tied'])
  // The top-up, moved from the 5th to the 8th.
  const data: HouseholdData = {
    ...made,
    due: { ...made.due, payables: made.due.payables?.map((p) => (p.view === 'limited' ? p : { ...p, original_date: '2026-03-08', occurrence_date: '2026-03-05' })) },
  }
  await mockHousehold(page, data)
  await addRoutes(page, dueRowRoutes(data))
  await page.goto(DUE_URL)
  await expandDue(page)
  const rowOf = (name: string): Locator => page.getByTestId('due-row').filter({ has: page.getByTestId('due-name').getByText(name, { exact: true }) })
  const topUp = rowOf('Emergency fund top-up').filter({ hasText: 'overdue' })
  await overdueOnce(topUp, '4 days overdue')
  await expect(topUp.getByTestId('due-moved')).toHaveText('Moved from Mar 5')
  // Rows that have the count and no note of being overdue, and one with another note.
  await overdueOnce(rowOf('HMO dependent add-on').filter({ hasText: 'overdue' }), '20 days overdue')
  const pending = rowOf('Meralco February bill, pending')
  await overdueOnce(pending, '2 days overdue')
  await expect(pending.getByTestId('due-pending-state')).toHaveText('Pending')
  await shot(page, 'overdue-once-due-list')
})

// ─── Which amounts have a sign ────────────────────────────────────────────────────────────────────

/** The amount of the row named `name` on a tab of the due list. */
async function dueAmount(page: Page, tab: 'upcoming' | 'subscriptions', name: string): Promise<Locator> {
  await filterDue(page, tab)
  const row = page.getByTestId(`due-panel-${tab}`).getByTestId('due-row').filter({ has: page.getByTestId('due-name').getByText(name, { exact: true }) })
  return row.getByTestId('due-amount').first()
}
const listedAmount = (page: Page, name: string): Locator => entryRow(page, name).getByTestId('due-amount')

async function openRecurringTab(page: Page, data: HouseholdData): Promise<void> {
  await mockHousehold(page, data)
  await addRoutes(page, dueRowRoutes(data))
  await page.goto(DUE_URL)
  await expandDue(page)
}

/** `data` with every event of its forecast passed through `change`. */
function withEvents(data: HouseholdData, change: (event: Event, index: number) => Event): HouseholdData {
  const { timeline } = data
  const rows = timeline.by_currency.map((row) => ({ ...row, events: row.events.map(change) }))
  return { ...data, timeline: { ...timeline, events: timeline.events.map(change), by_currency: rows } }
}
type Event = HouseholdData['timeline']['events'][number]

test('money out is ink', async ({ page }) => {
  // One balance below zero, and one event of nothing.
  const data = withEvents(withZeroTimelineEvent(household), (event, i) => (i === 2 ? { ...event, running_balance: -500 } : event))
  await mockHousehold(page, data)
  await page.goto('/forecast')
  const rows = page.locator('tr').filter({ has: page.getByTestId('timeline-amount') })
  const cellOf = (name: string): Locator => rows.filter({ has: page.getByTestId('timeline-name').getByText(name, { exact: true }) }).first().getByTestId('timeline-amount').locator('..')
  await expect(cellOf('Rent')).toHaveText('−₱22,000.00', { timeout: READY_MS })
  await expect(cellOf('Rent')).toHaveClass(/text-ink/)
  await expect(cellOf('Payroll')).toHaveText('+₱41,250.00')
  await expect(cellOf('Payroll')).toHaveClass(/text-ok/)
  await expect(cellOf(ZERO_EVENT_NAME)).toHaveText('₱0.00')
  await expect(cellOf(ZERO_EVENT_NAME)).toHaveClass(/text-ink/)
  await expect(page.getByTestId('timeline-balance').filter({ hasText: '−₱500.00' })).toHaveClass(/text-danger/)
  await expect(rows.locator('td.text-danger').filter({ has: page.getByTestId('timeline-amount') })).toHaveCount(0)
  await shot(page, 'forecast-money-out')
})

test('the same bill, the same sign', async ({ page }) => {
  await openRecurringTab(page, household)
  await expect(await dueAmount(page, 'upcoming', 'Palengke run')).toHaveText('₱1,300.00')
  await expect(await dueAmount(page, 'upcoming', 'Payroll')).toHaveText('+₱41,250.00')
  await shot(page, 'signs-upcoming')
  for (const [name, figure] of [['Spotify Duo', '₱239.00'], ['Netflix Standard', '₱549.00']] as const) await expect(await dueAmount(page, 'subscriptions', name)).toHaveText(figure)
  for (const [name, figure] of [['Palengke run', '₱1,300.00'], ['Spotify Duo', '₱239.00'], ['Netflix Standard', '₱549.00'], ['Payroll', '+₱41,250.00']] as const) {
    await expect(listedAmount(page, name), name).toHaveText(figure)
  }
  await shot(page, 'signs-all-recurring')
})

test('income, transfers and totals keep their meaning', async ({ page }) => {
  // The salary paid to the yaya as a move between accounts, and the market run for nothing.
  const changed = <T extends { name: string }>(o: T): T =>
    o.name === 'Yaya salary' ? { ...o, is_transfer: true, transfer_to_account_name: 'BPI Payroll' } : o.name === 'Palengke run' ? { ...o, amount: 0 } : o
  const upcoming = household.due.upcoming_occurrences!
  const data: HouseholdData = {
    ...household,
    occurrences: household.occurrences.map(changed),
    due: { ...household.due, upcoming_occurrences: { ...upcoming, items: upcoming.items.map(changed) } },
  }
  await openRecurringTab(page, data)
  await expect(page.getByTestId('to-pay-total')).toHaveText('₱10,000.00')
  await expect(await dueAmount(page, 'upcoming', 'Yaya salary')).toHaveText('₱4,500.00')
  await expect(await dueAmount(page, 'upcoming', 'Palengke run')).toHaveText('₱0.00')
  await expect(await dueAmount(page, 'upcoming', 'Payroll')).toHaveText('+₱41,250.00')

  // Forecast's list: a move between accounts keeps its minus going out and its plus coming in.
  await mockHousehold(page, household)
  await page.goto('/forecast')
  await expect(page.getByTestId('timeline-balance').first()).toHaveText('₱71,769.85', { timeout: READY_MS })
  await expect(page.getByTestId('timeline-amount').first()).toHaveText('−₱12,480.55')
})

test('income of nothing has no sign', async ({ page }) => {
  const usd = { estimated: true, original_amount: 0, original_currency: 'USD', rate: 58, rate_as_of: '2026-03-11' } as const
  const salary = household.occurrences.find((o) => o.name === 'Payroll')!
  const pay = household.entries.find((entry): entry is FullBudgetEntry => entry.view !== 'limited' && entry.name === 'Payroll')!
  const swapped = (items: typeof household.occurrences) => items.map((o) => (o === salary ? { ...o, name: 'Volunteer day', amount: 0 } : o))
  const upcoming = household.due.upcoming_occurrences!
  const data: HouseholdData = {
    ...household,
    entries: [...household.entries, { ...pay, id: 990, name: 'Volunteer day', amount: 0 }],
    occurrences: swapped(household.occurrences),
    due: { ...household.due, upcoming_occurrences: { ...upcoming, items: swapped(upcoming.items) } },
  }
  await openRecurringTab(page, data)
  await expect(await dueAmount(page, 'upcoming', 'Volunteer day')).toHaveText('₱0.00')
  await expect(listedAmount(page, 'Volunteer day')).toHaveText('₱0.00')

  // Home also estimates money that comes in another currency.
  const onHome = [
    upcomingOf('Volunteer day', pay.id, '2026-03-15', 0, 'income'),
    upcomingOf('Overseas favour', pay.id, '2026-03-16', 0, 'income', usd),
  ]
  await mockHousehold(page, dueOnHome({ upcoming_this_month: onHome }))
  await page.goto('/')
  const figure = (name: string): Locator =>
    page.getByTestId('due-next').getByTestId('due-row').filter({ has: page.getByTestId('due-name').getByText(name, { exact: true }) }).getByTestId('due-amount').first()
  await expect(figure('Volunteer day')).toHaveText('₱0.00', { timeout: READY_MS })
  await expect(figure('Overseas favour')).toHaveText('≈ PHP 0.00 (USD 0.00)')
  await shot(page, 'zero-income-home')
})

test('a move between accounts keeps its sign in Forecast', async ({ page }) => {
  const data = withEvents(household, (event) => ('name' in event && ['Rent', 'Payroll'].includes(event.name) ? { ...event, type: 'transfer', name: `Move: ${event.name}` } : event))
  await mockHousehold(page, data)
  await page.goto('/forecast')
  const amountOf = (name: string): Locator => page.locator('tr').filter({ hasText: name }).first().getByTestId('timeline-amount')
  await expect(amountOf('Move: Rent')).toHaveText('−₱22,000.00', { timeout: READY_MS })
  await expect(amountOf('Move: Payroll')).toHaveText('+₱41,250.00')
})

// ─── A category's and a tag's row in Settings ─────────────────────────────────────────────────────

const LONG_CATEGORY = 'Household help and weekend market errand'
const LONG_TAG = 'Palawan trip with the cousins next April'
const [firstCategory] = household.categories
const TRIP = temporaryTag(61, LONG_TAG)
const OLD = temporaryTag(62, 'Cebu trip', { archive_state: 'archived', archived: true, archived_on: '2026-02-01' })
const ROWS_HOUSEHOLD: HouseholdData = {
  ...household,
  categories: [{ ...firstCategory, name: LONG_CATEGORY }, ...household.categories.slice(1)],
  tags: [...household.tags, TRIP, OLD],
}

async function openSettingsRows(page: Page): Promise<ApiMock> {
  const api = await mockHousehold(page, ROWS_HOUSEHOLD)
  // The summary page is the tag summary spec's. Here its read only has to be answered.
  const summaries = ROWS_HOUSEHOLD.tags.map((tag) => errorRoute('GET', `/tags/${tag.id}/summary`, 404, 'Not here'))
  await addRoutes(page, [apiRoute('POST', `/tags/${TRIP.id}/archive`, TRIP), apiRoute('POST', `/tags/${OLD.id}/unarchive`, OLD), ...summaries])
  await page.goto('/settings')
  await expect(page.getByTestId('category-name').first()).toBeVisible({ timeout: READY_MS })
  await expect(page.getByTestId('tag-name').first()).toBeVisible()
  await page.getByTestId('tags-archived-toggle').click()
  return api
}

for (const width of [360, 390, 1440]) {
  test(`every name is whole at ${width}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 })
    await openSettingsRows(page)
    const names = page.locator('[data-testid="category-name"], [data-testid="tag-name"]')
    await expect(names).toHaveCount(ROWS_HOUSEHOLD.categories.length + ROWS_HOUSEHOLD.tags.length)
    await expect(page.getByTestId('category-name').first()).toHaveText(LONG_CATEGORY)
    await expect(page.getByTestId('tag-name').filter({ hasText: LONG_TAG })).toHaveText(LONG_TAG)
    const cut = await names.evaluateAll((all) =>
      all.filter((name) => {
        const row = name.closest('li')!.getBoundingClientRect()
        const box = name.getBoundingClientRect()
        const more = name.closest('li')!.querySelector('button')!.getBoundingClientRect()
        return name.scrollWidth > name.clientWidth + 1 || getComputedStyle(name).textOverflow === 'ellipsis' || box.right > more.left || box.right > row.right || more.right > row.right
      }).map((name) => name.textContent),
    )
    expect(cut, 'names cut or under More').toEqual([])
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0)
    // The kind is a plain muted word, with no dot.
    const kinds = page.getByTestId('category-kind')
    expect([...new Set(await kinds.allTextContents())].sort()).toEqual(['Expense', 'Income', 'Transfer'])
    for (const kind of await kinds.all()) {
      await expect(kind).toHaveClass(/text-muted/)
      await expect(kind.locator('*')).toHaveCount(0)
    }
    await shot(page, `settings-rows-${width}`)
  })
}

const ROW_MENUS: { row: string; choices: string[] }[] = [
  { row: LONG_CATEGORY, choices: ['Edit', 'Delete'] },
  { row: household.categories[1]!.name, choices: ['Edit', 'Delete'] },
  { row: 'tag Japan trip', choices: ['Summary', 'Edit', 'Delete'] },
  { row: `tag ${LONG_TAG}`, choices: ['Summary', 'Archive now', 'Edit', 'Delete'] },
  { row: 'tag Cebu trip', choices: ['Summary', 'Unarchive', 'Edit', 'Delete'] },
  { row: 'tag Household', choices: ['Summary', 'Recolour', 'Delete'] },
]

/** What each choice leads to is about its own row: by the name on it, or the id in what is asked and sent. */
async function ledTo(page: Page, api: ApiMock, row: string, choice: string): Promise<void> {
  const tag = ROWS_HOUSEHOLD.tags.find((t) => row === `tag ${t.name}`)
  const name = tag?.name ?? row
  if (choice === 'Summary') await expect(page).toHaveURL(new RegExp(`/tags/${tag!.id}$`))
  else if (choice === 'Archive now') await expect.poll(() => written(api)).toEqual([`POST /tags/${tag!.id}/archive`])
  else if (choice === 'Unarchive') await expect.poll(() => written(api)).toEqual([`POST /tags/${tag!.id}/unarchive`])
  else if (choice === 'Delete') await expect(page.getByTestId('confirm-dialog-message')).toContainText(`"${name}"`)
  else await expect(page.getByRole('dialog').locator('#tag-name, input[type="text"]').first()).toHaveValue(name)
}

for (const choice of ['Summary', 'Archive now', 'Unarchive', 'Edit', 'Recolour', 'Delete']) {
  test(`the row's menu: ${choice}`, async ({ page }) => {
    // Delete stays off for the system's own tag, so it is not one of the rows to choose it on.
    const offering = ROW_MENUS.filter((menu) => menu.choices.includes(choice) && !(choice === 'Delete' && menu.row === 'tag Household'))
    expect(offering.length).toBeGreaterThan(0)
    for (const { row, choices } of offering) {
      // Each row starts from a page of its own, with nothing sent yet.
      const api = await openSettingsRows(page)
      await moreButton(page, row).click()
      await expect(page.getByRole('menuitem'), row).toHaveText(choices)
      if (row === 'tag Household') await expect(menuChoice(page, 'Delete')).toHaveAttribute('aria-disabled', 'true')
      else if (choices.includes('Delete')) await expect(menuChoice(page, 'Delete')).not.toHaveAttribute('aria-disabled', 'true')
      await page.keyboard.press('Escape')
      await expect(moreButton(page, row), `${row}: Escape puts the focus back`).toBeFocused()
      // By keyboard: open, walk down to the choice and pick it.
      await page.keyboard.press('Enter')
      for (let at = 0; at < choices.indexOf(choice); at += 1) await page.keyboard.press('ArrowDown')
      await expect(menuChoice(page, choice), row).toBeFocused()
      await page.keyboard.press('Enter')
      await ledTo(page, api, row, choice)
    }
  })
}
