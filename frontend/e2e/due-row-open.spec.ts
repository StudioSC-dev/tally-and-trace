// STU-811: every Due and overdue row opens the record behind it. The row's title is a button named after the row, and
// its hit area stretches over the whole row (`.row-open`, as `Row` draws it), so a click on the title, on blank space
// or on the amount opens the row's target. Since STU-993 that is the row's details for an entry, a card statement, an
// upcoming occurrence and a plan with nothing to review, the action modal for a transaction, and the review for a plan
// that has one. The row's own buttons keep doing only their own job, and a row with no usable target keeps a plain title. The API is faked in the browser with the shared household fixture (`withDueRows` draws only the named
// rows); there is no backend.
import { expect, test } from '@playwright/test'
import type { Locator, Page, Route } from '@playwright/test'
import type { PaginatedResponse, Transaction } from '@tally-trace/shared'
import {
  DUE_DESTINATIONS,
  DUE_OPEN_IDS,
  dueRowRoutes,
  household,
  householdDialogRoutes,
  householdSaveRoutes,
  mockHousehold,
  transactionsFor,
  withDueRows,
} from './support/fixtures/household'
import type { DuePartName, HouseholdData } from './support/fixtures/household'
import { addRoutes, errorRoute, queryRoute } from './support/mockApi'
import type { ApiMock } from './support/mockApi'
import { endDoublePress } from './support/press'
import { expectValue } from './support/select'
import { shot } from './support/shot'
import { actionInside, detailsWindow, expandDue, filterDue, gotoDue, onPhone } from './support/transactions'

type Tab = 'due' | 'not-posted' | 'upcoming' | 'subscriptions' | 'installments'

const CARD_NAME = 'HSBC Red Mastercard'

/** Signs in, fakes the API from `data` (plus the dialogs, the saves and what the rows open), opens Plans and the due list's `tab`. */
async function open(page: Page, data: HouseholdData, tab: Tab): Promise<ApiMock> {
  const api = await mockHousehold(page, data)
  await addRoutes(page, [...householdDialogRoutes(data), ...householdSaveRoutes(data), ...dueRowRoutes(data)])
  await gotoDue(page)
  await page.waitForLoadState('networkidle')
  await page.evaluate(() => document.fonts.ready)
  await expandDue(page)
  await showTab(page, tab)
  return api
}

/** Selects a Due card tab and waits for its panel. */
async function showTab(page: Page, tab: Tab): Promise<void> {
  await filterDue(page, tab)
  await expect(panel(page, tab)).toBeVisible()
  await page.mouse.move(0, 0)
}

const panel = (page: Page, tab: Tab): Locator => page.getByTestId(`due-panel-${tab}`)

/** The tab's one row whose text includes `name`. */
const rowNamed = (page: Page, tab: Tab, name: string): Locator => panel(page, tab).getByTestId('due-row').filter({ hasText: name })

/** A row's title button, the row's one opener. */
const opener = (row: Locator): Locator => row.locator('button[data-row-title]')

/** What a row opens. */
type Target =
  | { kind: 'details'; name: string; main?: string; rest: string[] }
  | { kind: 'modal'; description: string }
  | { kind: 'record'; title: string; day: string; primary: 'Mark paid' | 'Mark received' | 'Charged' | 'Posted' }
  | { kind: 'review'; name: string }
  | { kind: 'account'; id: number }

const actionModal = (page: Page): Locator => detailsWindow(page)
const recordDialog = (page: Page): Locator => page.getByTestId('mark-paid-dialog')
const details = (page: Page): Locator => page.getByTestId('due-details')
const reviewDialog = (page: Page): Locator => page.getByTestId('installment-review-dialog')

/** Every dialog a Due row or its buttons can open. */
const ANY_DIALOG = '.modal-backdrop'

/** The row's payment is on its way: its button says so and takes no press, and More opens nothing. */
async function expectSaving(row: Locator): Promise<void> {
  const main = row.locator('[data-due-main]')
  await expect(main).toHaveAccessibleName('Saving…')
  await expect(main).toHaveAttribute('aria-disabled', 'true')
  if (!onPhone(row.page()) && (await row.getByTestId('due-more').count()) > 0) await expect(row.getByTestId('due-more')).toBeDisabled()
}

/** While its list is read again a row still opens, and nothing can be recorded from it. */
async function expectWaits(page: Page, row: Locator): Promise<void> {
  await expect(row.locator('[data-due-main]')).toBeDisabled()
  await opener(row).click()
  await expect(details(page)).toBeVisible()
  const buttons = details(page).getByTestId('due-details-actions').getByRole('button')
  await expect(buttons).toHaveText([/^(Mark paid|Charged)$/, ...((await buttons.count()) === 6 ? ['Posted'] : []), 'Change amount or account', 'Change date', 'Edit recurring entry', 'View account'])
  for (const button of (await buttons.all()).slice(0, -2)) await expect(button).toBeDisabled()
  await dismiss(page, { kind: 'details', name: '', rest: [] }, 'due')
}

/** Waits for `target` to be open, once. */
async function expectOpened(page: Page, target: Target): Promise<void> {
  switch (target.kind) {
    case 'details': {
      await expect(details(page)).toHaveCount(1)
      await expect(details(page).getByTestId('due-details-title')).toHaveText(target.name)
      const buttons = details(page).getByTestId('due-details-actions').getByRole('button')
      await expect(buttons).toHaveText([...(target.main === undefined ? [] : [target.main]), ...target.rest])
      break
    }
    case 'modal': {
      await expect(actionModal(page)).toHaveCount(1)
      await expect(actionModal(page)).toContainText(target.description)
      break
    }
    case 'record': {
      const dialog = recordDialog(page)
      await expect(dialog).toHaveCount(1)
      await expect(dialog.getByRole('heading', { level: 2 })).toHaveText(target.title)
      // The dialog opens on the row's occurrence, with the row's action first (the primary button).
      await expectValue(dialog.getByTestId('mark-paid-occurrence'), target.day)
      await expect(dialog.locator('[data-testid="mark-paid-charged"], [data-testid="mark-paid-submit"]').first()).toHaveText(target.primary)
      break
    }
    case 'review': {
      await expect(reviewDialog(page)).toHaveCount(1)
      await expect(reviewDialog(page).getByTestId('installment-review-title')).toContainText(target.name)
      break
    }
    case 'account': {
      await expect(page).toHaveURL(new RegExp(`/accounts/${target.id}$`))
      await expect(page.getByRole('heading', { level: 1, name: CARD_NAME })).toBeVisible()
      break
    }
  }
  expect(await page.locator(ANY_DIALOG).count(), 'one dialog open').toBeLessThanOrEqual(1)
}

/** Closes `target` and comes back to the tab. */
async function dismiss(page: Page, target: Target, tab: Tab): Promise<void> {
  switch (target.kind) {
    case 'details':
      await details(page).getByRole('button', { name: 'Close', exact: true }).click()
      break
    case 'modal':
      await page.getByRole('button', { name: 'Close actions modal' }).click()
      break
    case 'record':
      await recordDialog(page).getByRole('button', { name: 'Close', exact: true }).click()
      break
    case 'review':
      await endDoublePress(page)
      await reviewDialog(page).getByRole('button', { name: 'Close', exact: true }).click()
      break
    case 'account':
      await page.goBack()
      await expect(page.getByRole('heading', { level: 1, name: 'Plans' })).toBeVisible()
      await expandDue(page)
      await showTab(page, tab)
      break
  }
  await expect(page.locator(ANY_DIALOG)).toHaveCount(0)
  await page.mouse.move(0, 0)
}

/** Clicks the middle of `el`'s box with the mouse, wherever the hit lands (a locator click would refuse a covered element). */
async function clickCentre(page: Page, el: Locator): Promise<void> {
  await el.scrollIntoViewIfNeeded()
  const box = await el.boundingBox()
  if (!box) throw new Error('element has no box')
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2)
}

/**
 * Clicks the middle of `el`'s own text: the bounds of its words, not of its box, which in a right-aligned column can
 * be wider than the text and put the middle on blank space.
 */
async function clickText(page: Page, el: Locator): Promise<void> {
  await el.scrollIntoViewIfNeeded()
  const text = await el.evaluate((node) => {
    const range = document.createRange()
    range.selectNodeContents(node)
    const box = range.getBoundingClientRect()
    return { x: box.left + box.width / 2, y: box.top + box.height / 2, width: box.width, height: box.height }
  })
  expect(text.width * text.height, 'the element has text to click').toBeGreaterThan(0)
  await page.mouse.click(text.x, text.y)
}

/** Clicks the row's blank space: the middle of its top padding, clear of every word and button. */
async function clickBlank(page: Page, row: Locator): Promise<void> {
  await row.scrollIntoViewIfNeeded()
  const box = await row.boundingBox()
  if (!box) throw new Error('row has no box')
  await page.mouse.click(box.x + box.width / 2, box.y + 4)
}

/** Plans' Recurring tab, whichever filter the due list is on. */
const ON_PLANS = /\/allocations\?tab=recurring(&due=\w+)?$/

/** Nothing opened and the page stayed at `url` (by default, Plans). */
async function expectNothingOpened(page: Page, url: string | RegExp = ON_PLANS): Promise<void> {
  // A dialog opens in the same frame as the click; the wait gives any late one time to show.
  await page.waitForTimeout(300)
  await expect(page.locator(ANY_DIALOG)).toHaveCount(0)
  await expect(page).toHaveURL(url)
}

/** A row with no opener: a plain title, no stretched area, and a body that does nothing when clicked. */
async function expectBlocked(page: Page, row: Locator, name: string): Promise<void> {
  await expect(row).toHaveCount(1)
  await expect(opener(row)).toHaveCount(0)
  await expect(row.locator('.row-open')).toHaveCount(0)
  expect(await row.evaluate((li) => li.classList.contains('row-opener')), 'the row is not an opener').toBe(false)
  await expect(row.locator('p', { hasText: name }).first()).toBeVisible()
  const url = page.url()
  await clickText(page, row.locator('p', { hasText: name }).first())
  await expectNothingOpened(page, url)
  await clickBlank(page, row)
  await expectNothingOpened(page, url)
}

/**
 * Holds every API request whose path matches `path`, from the `from`th on (0-based), until `release` is called;
 * `reached` resolves when one is held. The path is matched without the query (RTK Query may add an empty `?`).
 */
async function hold(page: Page, path: RegExp, from = 0): Promise<{ release: () => void; reached: Promise<void> }> {
  let release: () => void = () => undefined
  let reach: () => void = () => undefined
  const held = new Promise<void>((resolve) => {
    release = resolve
  })
  const reached = new Promise<void>((resolve) => {
    reach = resolve
  })
  let calls = 0
  await page.route((url) => url.pathname.startsWith('/api/v1/') && path.test(url.pathname.slice('/api/v1'.length)), async (route: Route) => {
    calls += 1
    if (calls > from) {
      reach()
      await held
    }
    await route.fallback()
  })
  return { release, reached }
}

const slug = (s: string): string => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')

// ─── AC1 ─────────────────────────────────────────────────────────────────────────────────────────────────────────

interface OpenCase {
  name: string
  parts: DuePartName[]
  tab: Tab
  /** The row's name, as its title reads. */
  title: string
  /** The amount the row shows, when it shows one. */
  amount?: (row: Locator) => Locator
  target: Target
  /** More to check once the target is open. */
  check?: (page: Page) => Promise<void>
}

const dueAmount = (row: Locator): Locator => row.getByTestId('due-amount')

const OPEN_CASES: readonly OpenCase[] = [
  {
    name: 'pending',
    parts: ['tied'],
    tab: 'due',
    title: 'Meralco February bill, pending',
    amount: dueAmount,
    target: { kind: 'modal', description: 'Meralco February bill, pending' },
  },
  {
    name: 'not posted',
    parts: ['oneOff'],
    tab: 'not-posted',
    title: 'Lazada order, pending',
    amount: dueAmount,
    target: { kind: 'modal', description: 'Lazada order, pending' },
  },
  {
    name: 'not posted: a transaction that can be edited but not posted',
    parts: ['editOnly'],
    tab: 'not-posted',
    title: 'Office supplies, pending',
    amount: dueAmount,
    target: { kind: 'modal', description: 'Office supplies, pending' },
    check: async (page) => {
      await expect(actionModal(page).getByRole('button', { name: 'Edit transaction' })).toBeEnabled()
      await expect(actionModal(page).getByRole('button', { name: 'Mark as posted' })).toHaveCount(0)
    },
  },
  {
    name: 'not posted: an edit-only transfer once its destination lookup succeeds',
    parts: ['transferFound'],
    tab: 'not-posted',
    title: 'Move to old savings',
    amount: dueAmount,
    target: { kind: 'modal', description: 'Move to old savings' },
    check: async (page) => {
      await expect(actionModal(page).getByRole('button', { name: 'Edit transaction' })).toBeEnabled()
    },
  },
  {
    name: 'not posted: a transfer to an unavailable destination, with Delete permitted',
    parts: ['transferDeletable'],
    tab: 'not-posted',
    title: 'Move to old e-wallet',
    amount: dueAmount,
    target: { kind: 'modal', description: 'Move to old e-wallet' },
    check: async (page) => {
      await expect(actionModal(page).getByRole('button', { name: 'Delete transaction' })).toBeEnabled()
      await expect(actionModal(page).getByRole('button', { name: 'Edit transaction' })).toBeDisabled()
      await expect(actionModal(page).getByRole('button', { name: 'Mark as posted' })).toBeDisabled()
    },
  },
  {
    name: 'recurring',
    parts: ['overduePayable'],
    tab: 'due',
    title: 'Emergency fund top-up',
    amount: dueAmount,
    target: { kind: 'details', name: 'Emergency fund top-up', main: 'Mark paid', rest: ['Change amount or account', 'Change date', 'Edit recurring entry', 'View account'] },
  },
  {
    name: 'missed',
    parts: ['missed'],
    tab: 'due',
    title: 'HMO dependent add-on',
    target: { kind: 'details', name: 'HMO dependent add-on', main: 'Mark paid', rest: ['Change amount or account', 'Change date', 'Edit recurring entry', 'View account'] },
  },
  {
    name: 'plan',
    parts: ['planReview'],
    tab: 'installments',
    title: 'Laptop, 12 months',
    amount: dueAmount,
    target: { kind: 'review', name: 'Laptop, 12 months' },
  },
  {
    name: 'statement',
    parts: ['statement'],
    tab: 'due',
    title: `${CARD_NAME} statement`,
    amount: dueAmount,
    target: { kind: 'details', name: `${CARD_NAME} statement`, main: 'Pay', rest: ['View account'] },
  },
  {
    name: 'statement: installment months not posted, with no amount',
    parts: ['statementUnpostedOnly'],
    tab: 'due',
    title: CARD_NAME,
    target: { kind: 'details', name: CARD_NAME, rest: ['View account'] },
  },
  {
    name: 'upcoming occurrence',
    parts: ['occurrence'],
    tab: 'upcoming',
    title: 'Palengke run',
    amount: dueAmount,
    target: { kind: 'details', name: 'Palengke run', main: 'Mark paid', rest: ['Change amount or account', 'Change date', 'Edit recurring entry', 'View account'] },
  },
  {
    name: 'upcoming occurrence: income',
    parts: ['incomeOccurrence'],
    tab: 'upcoming',
    title: 'Payroll',
    amount: dueAmount,
    target: { kind: 'details', name: 'Payroll', main: 'Mark received', rest: ['Change amount or account', 'Change date', 'Edit recurring entry', 'View account'] },
  },
  {
    name: 'subscription occurrence: Charged and Posted',
    parts: ['subscription'],
    tab: 'subscriptions',
    title: 'Spotify Duo',
    amount: dueAmount,
    target: { kind: 'details', name: 'Spotify Duo', main: 'Charged', rest: ['Posted', 'Change amount or account', 'Change date', 'Edit recurring entry', 'View account'] },
  },
]

for (const c of OPEN_CASES) {
  test(`Due row opens its record from anywhere on the row: ${c.name}`, async ({ page }) => {
    await open(page, withDueRows(household, c.parts), c.tab)
    const row = rowNamed(page, c.tab, c.title)
    await expect(row).toHaveCount(1)
    const title = opener(row)
    // One opener per row, named after it, with the row's controls beside it rather than inside it.
    await expect(title).toHaveCount(1)
    await expect(title).toHaveAccessibleName(c.title)
    expect(await title.locator('button, a').count(), 'nothing inside the title').toBe(0)
    await shot(page, `open-${slug(c.name)}`)

    await title.click()
    await expectOpened(page, c.target)
    if (c.check) await c.check(page)
    await dismiss(page, c.target, c.tab)

    await clickBlank(page, row)
    await expectOpened(page, c.target)
    await dismiss(page, c.target, c.tab)

    if (c.amount) {
      const amount = c.amount(row)
      await expect(amount).toBeVisible()
      await clickText(page, amount)
      await expectOpened(page, c.target)
      await dismiss(page, c.target, c.tab)
    }
  })
}

// ─── AC2 ─────────────────────────────────────────────────────────────────────────────────────────────────────────

const KEY_CASES: readonly OpenCase[] = OPEN_CASES.filter((c) =>
  [
    'pending',
    'not posted',
    'recurring',
    'missed',
    'plan',
    'statement',
    'upcoming occurrence',
    'upcoming occurrence: income',
    'subscription occurrence: Charged and Posted',
  ].includes(c.name),
)

for (const c of KEY_CASES) {
  for (const key of ['Enter', 'Space'] as const) {
    test(`Due row title opens with Enter and Space: ${c.name}, ${key}`, async ({ page }, testInfo) => {
      test.skip(testInfo.project.name !== 'desktop', 'AC2 is about the keyboard on the desktop')
      await open(page, withDueRows(household, c.parts), c.tab)
      const title = opener(rowNamed(page, c.tab, c.title))
      await expect(title).toHaveCount(1)
      // Tab from the selected tab reaches the row's title.
      await page.getByTestId(`due-tab-${c.tab}`).focus()
      let reached = false
      for (let i = 0; i < 20 && !reached; i += 1) {
        await page.keyboard.press('Tab')
        reached = await title.evaluate((el) => el === document.activeElement)
      }
      expect(reached, 'Tab reaches the title button').toBe(true)
      await expect(title).toBeFocused()
      await page.keyboard.press(key)
      await expectOpened(page, c.target)
      await shot(page, `keyboard-${slug(c.name)}-${key.toLowerCase()}`)
    })
  }
}

// ─── AC3 ─────────────────────────────────────────────────────────────────────────────────────────────────────────

interface ActionCase {
  name: string
  parts: DuePartName[]
  tab: Tab
  title: string
  /** The control's test id in the row. */
  control: string
  /** Waits for the control's own effect and checks nothing else happened. */
  expectEffect: (page: Page, api: ApiMock) => Promise<void>
}

/** The action modal opened by Mark posted or Posted, with the posting form that asks for the amount and date. */
const expectPostingForm = async (page: Page): Promise<void> => {
  await expect(actionModal(page)).toHaveCount(1)
  await expect(actionModal(page).locator('#posting-form-date')).toBeVisible()
  await expect(recordDialog(page)).toHaveCount(0)
}

/** The action modal's status-only form, which asks for the amount actually posted. */
const expectStatusOnlyForm = async (page: Page): Promise<void> => {
  await expect(actionModal(page)).toHaveCount(1)
  await expect(actionModal(page)).toContainText('Enter the amount actually posted in PHP')
  await expect(actionModal(page).locator('#posting-form-date')).toHaveCount(0)
}

/** Exactly one queued `{ is_posted: true }` update for transaction `id`, and the modal closed. */
const expectQueuedUpdate = (id: number) => async (page: Page, api: ApiMock): Promise<void> => {
  const path = `/transactions/${id}`
  await expect.poll(() => api.bodies('PUT', path), { message: 'one queued update' }).toEqual([{ is_posted: true }])
  await page.waitForTimeout(300)
  expect(api.count('PUT', path), 'exactly one update').toBe(1)
  await expect(actionModal(page)).toHaveCount(0)
}

/** The record dialog for `day`, with `primary` first. */
const expectRecord = (title: string, day: string, primary: 'Mark paid' | 'Charged' | 'Posted' | 'Mark received') => async (page: Page): Promise<void> => {
  await expectOpened(page, { kind: 'record', title, day, primary })
  await expect(actionModal(page)).toHaveCount(0)
}

/** One payment of the entry for `day`, sent at once, and no dialog. */
const expectPaid = (name: string, day: string) => async (page: Page, api: ApiMock): Promise<void> => {
  const path = `/budget-entries/${household.entries.find((entry) => 'name' in entry && entry.name === name)!.id}/materialize`
  await expect.poll(() => api.bodies('POST', path), { message: 'one payment' }).toMatchObject([{ occurrence_date: `${day}T00:00:00Z`, confirmed_due_date: day }])
  await expect(recordDialog(page)).toHaveCount(0)
  expect(api.count('POST', path), 'exactly one payment').toBe(1)
}

const ACTION_CASES: readonly ActionCase[] = [
  {
    name: 'Mark posted: the posting form, for a caller who can edit',
    parts: ['tied'],
    tab: 'due',
    title: 'Meralco February bill, pending',
    control: 'due-mark-posted',
    expectEffect: expectPostingForm,
  },
  {
    name: 'transaction Posted: the posting form on a Charged row',
    parts: ['charged'],
    tab: 'due',
    title: 'Netflix Standard',
    control: 'due-posted',
    expectEffect: expectPostingForm,
  },
  {
    name: 'Mark posted: the status-only form that asks for the amount',
    parts: ['postOnlyForeign'],
    tab: 'not-posted',
    title: 'App Store, pending',
    control: 'due-mark-posted',
    expectEffect: expectStatusOnlyForm,
  },
  {
    name: 'Mark posted: one queued status-only update',
    parts: ['postOnly'],
    tab: 'not-posted',
    title: 'Angkas ride, pending',
    control: 'due-mark-posted',
    expectEffect: expectQueuedUpdate(DUE_OPEN_IDS.postOnly),
  },
  {
    name: 'transaction Posted: the status-only form that asks for the amount, for a caller who can post but not edit',
    parts: ['chargedPostOnlyForeign'],
    tab: 'due',
    title: 'iCloud+ storage',
    control: 'due-posted',
    expectEffect: expectStatusOnlyForm,
  },
  {
    name: 'transaction Posted: one queued status-only update, for a caller who can post but not edit',
    parts: ['chargedPostOnly'],
    tab: 'due',
    title: 'Netflix Premium',
    control: 'due-posted',
    expectEffect: expectQueuedUpdate(DUE_OPEN_IDS.chargedPostOnly),
  },
  {
    name: 'Pay: the card payment dialog',
    parts: ['statement'],
    tab: 'due',
    title: `${CARD_NAME} statement`,
    control: 'due-pay',
    expectEffect: async (page) => {
      await expect(page.getByTestId('card-pay-dialog')).toBeVisible()
      await expect(page).toHaveURL(ON_PLANS)
    },
  },
  {
    name: 'Post due installments now: one request, and the page stays',
    parts: ['statementPostable'],
    tab: 'due',
    title: `${CARD_NAME} statement`,
    control: 'due-unposted-post',
    expectEffect: async (page, api) => {
      await expect(page.getByTestId('due-post-now-result')).toHaveText('Posted 1')
      expect(api.bodies('POST', '/budget-entries/post-due-installments'), 'one Post now request').toEqual([{ trigger: 'button' }])
      await expect(page).toHaveURL(ON_PLANS)
    },
  },
  {
    name: 'Change date on a recurring row: the date dialog',
    parts: ['overduePayable'],
    tab: 'due',
    title: 'Emergency fund top-up',
    control: 'change-date',
    expectEffect: async (page) => {
      await expect(page.getByTestId('force-date-dialog')).toBeVisible()
      await expect(recordDialog(page)).toHaveCount(0)
    },
  },
  {
    name: 'Change date on an occurrence: the date dialog',
    parts: ['occurrence'],
    tab: 'upcoming',
    title: 'Palengke run',
    control: 'change-date',
    expectEffect: async (page) => {
      await expect(page.getByTestId('force-date-dialog')).toBeVisible()
      await expect(recordDialog(page)).toHaveCount(0)
    },
  },
  {
    name: 'Review on a plan: the review',
    parts: ['planReview'],
    tab: 'installments',
    title: 'Laptop, 12 months',
    control: 'due-review',
    expectEffect: async (page) => {
      await expect(reviewDialog(page)).toHaveCount(1)
      await expect(recordDialog(page)).toHaveCount(0)
    },
  },
  {
    name: 'record Mark paid on a recurring row',
    parts: ['overduePayable'],
    tab: 'due',
    title: 'Emergency fund top-up',
    control: 'due-mark-paid',
    expectEffect: expectRecord('Mark Emergency fund top-up as paid', '2026-03-08', 'Mark paid'),
  },
  {
    name: 'record Mark paid on a missed row',
    parts: ['missed'],
    tab: 'due',
    title: 'HMO dependent add-on',
    control: 'due-mark-paid',
    expectEffect: expectRecord('Mark HMO dependent add-on as paid', '2026-02-20', 'Mark paid'),
  },
  {
    name: 'record Charged on a plan',
    parts: ['planReview'],
    tab: 'installments',
    title: 'Laptop, 12 months',
    control: 'due-charged',
    expectEffect: async (page) => {
      await expectRecord('Record Laptop, 12 months', '2026-03-20', 'Charged')(page)
      await expect(reviewDialog(page)).toHaveCount(0)
    },
  },
  {
    name: 'record Posted on a plan',
    parts: ['planReview'],
    tab: 'installments',
    title: 'Laptop, 12 months',
    control: 'due-posted',
    expectEffect: async (page) => {
      await expectRecord('Record Laptop, 12 months', '2026-03-20', 'Posted')(page)
      await expect(reviewDialog(page)).toHaveCount(0)
    },
  },
  {
    // It records the payment at once (STU-1020).
    name: 'record Mark paid on an occurrence',
    parts: ['occurrence'],
    tab: 'upcoming',
    title: 'Palengke run',
    control: 'upcoming-mark-paid',
    expectEffect: expectPaid('Palengke run', '2026-03-14'),
  },
  {
    name: 'record Mark received on an occurrence',
    parts: ['incomeOccurrence'],
    tab: 'upcoming',
    title: 'Payroll',
    control: 'upcoming-mark-received',
    expectEffect: expectRecord('Mark Payroll as received', '2026-03-15', 'Mark received'),
  },
  {
    name: 'record Charged on a subscription occurrence',
    parts: ['subscription'],
    tab: 'subscriptions',
    title: 'Spotify Duo',
    control: 'upcoming-charged',
    expectEffect: expectRecord('Record Spotify Duo', '2026-04-04', 'Charged'),
  },
  {
    name: 'record Posted on a subscription occurrence, not the row’s Charged',
    parts: ['subscription'],
    tab: 'subscriptions',
    title: 'Spotify Duo',
    control: 'upcoming-posted',
    expectEffect: expectRecord('Record Spotify Duo', '2026-04-04', 'Posted'),
  },
]

/** A click counter on `window`, so it outlives a re-render that replaces the element it counts. */
type ClickCounts = Record<string, number | undefined>

/**
 * Counts the clicks that reach `el` under `key`. A button's handler runs once per click that reaches it (a pointer
 * click, or Enter and Space, which the browser turns into one), so this counts its activations without a test hook
 * in the app.
 */
async function countClicks(el: Locator, key: string): Promise<void> {
  await el.evaluate((node, k) => {
    const counts = window as unknown as ClickCounts
    counts[k] = 0
    node.addEventListener('click', () => {
      counts[k] = (counts[k] ?? 0) + 1
    })
  }, key)
}

const clicksOf = (page: Page, key: string): Promise<number> => page.evaluate((k) => (window as unknown as ClickCounts)[k] ?? 0, key)

for (const c of ACTION_CASES) {
  test(`Due row actions do not open the row: ${c.name}`, async ({ page }) => {
    const api = await open(page, withDueRows(household, c.parts), c.tab)
    const row = rowNamed(page, c.tab, c.title)
    await expect(opener(row), 'the row has an opener of its own').toHaveCount(1)
    const main = row.locator('[data-due-main]')
    const isMain = (await main.getAttribute('data-testid')) === c.control
    const inMenu = !isMain && c.control === 'change-date' && !onPhone(page)
    // A control in the menu stands in the row too: opening it must not open the row either. Any other is in the details.
    if (inMenu) {
      await countClicks(opener(row), 'stu811Opener')
      await row.getByTestId('due-more').click()
      await expect(details(page)).toHaveCount(0)
    } else if (!isMain) {
      await row.getByTestId('due-name').click()
    }
    const control = isMain ? main : inMenu ? page.getByRole('menuitem', { name: 'Change date' }) : actionInside(page, c.control)
    await expect(control).toHaveCount(1)
    if (isMain) await countClicks(opener(row), 'stu811Opener')
    await countClicks(control, 'stu811Control')
    await control.click()
    await c.expectEffect(page, api)
    // Only the control's effect: the control ran once, the row's opener never did (even where both would open the
    // same dialog), one dialog at most, and the page did not move to the row's target.
    if (!inMenu) expect(await clicksOf(page, 'stu811Control'), 'the control ran once').toBe(1)
    if (isMain || inMenu) expect(await clicksOf(page, 'stu811Opener'), 'the row opener did not run').toBe(0)
    await expect(details(page), 'its details have closed').toHaveCount(0)
    expect(await page.locator(ANY_DIALOG).count(), 'at most one dialog').toBeLessThanOrEqual(1)
    await expect(page).toHaveURL(ON_PLANS)
    await shot(page, `action-${slug(c.name)}`)
  })
}

test('Work started in one row\'s details closes those and no others', async ({ page }) => {
  await open(page, withDueRows(household, ['statementPostable', 'payableNoRecord']), 'due')
  const held = await hold(page, /\/budget-entries\/post-due-installments$/)
  await opener(rowNamed(page, 'due', `${CARD_NAME} statement`)).click()
  await actionInside(page, 'due-unposted-post').click()
  await held.reached
  await expect(actionInside(page, 'due-unposted-post')).toHaveAttribute('data-pending', 'true')
  await details(page).getByRole('button', { name: 'Close' }).click()
  await opener(rowNamed(page, 'due', 'Rent')).click()
  held.release()
  await expect(page.getByTestId('due-post-now-result')).toHaveText('Posted 1')
  await page.waitForLoadState('networkidle')
  await expect(details(page).getByTestId('due-details-title')).toHaveText('Rent')
})

// ─── AC4 ─────────────────────────────────────────────────────────────────────────────────────────────────────────

interface BlockedCase {
  name: string
  parts: DuePartName[]
  tab: Tab
  /** The rows that must have no opener, by the name their title reads. */
  titles: string[]
}

const BLOCKED_CASES: readonly BlockedCase[] = [
  { name: 'a pending transaction whose modal would be read-only', parts: ['tiedReadOnly'], tab: 'due', titles: ['Globe Postpaid, pending'] },
  { name: 'a read-only transaction in Not posted yet', parts: ['oneOffReadOnly'], tab: 'not-posted', titles: ['Shopee order, pending'] },
  { name: 'limited payable and card-charge rows', parts: ['limitedPayable', 'limitedCharge'], tab: 'due', titles: ["Jun's water refill", "Jun's streaming add-on"] },
]

for (const c of BLOCKED_CASES) {
  test(`Due rows without a usable target have no opener: ${c.name}`, async ({ page }) => {
    await open(page, withDueRows(household, c.parts), c.tab)
    await shot(page, `blocked-${slug(c.name)}`)
    for (const title of c.titles) await expectBlocked(page, rowNamed(page, c.tab, title), title)
  })
}

const DETAILS_CASES: readonly { name: string; part: DuePartName; tab: Tab; title: string; rest: string[] }[] = [
  { name: 'a recurring row', part: 'payableNoRecord', tab: 'due', title: 'Rent', rest: ['Edit recurring entry'] },
  { name: 'a missed row', part: 'missedNoRecord', tab: 'due', title: 'Maynilad water', rest: ['Edit recurring entry'] },
  { name: 'an occurrence whose date can change', part: 'occurrenceNotRecordable', tab: 'upcoming', title: 'Yaya salary', rest: ['Change date', 'Edit recurring entry'] },
  { name: 'a subscription occurrence', part: 'subscriptionNotRecordable', tab: 'subscriptions', title: 'Netflix Standard', rest: ['Edit recurring entry'] },
  { name: 'a plan with no next charge', part: 'planNoNext', tab: 'installments', title: 'Rice cooker, 6 months', rest: [] },
  { name: 'a plan the caller cannot review', part: 'planNoReviewRight', tab: 'installments', title: 'Aircon, 12 months', rest: ['Change date'] },
  { name: 'a plan whose auto-post state needs no review', part: 'planIneligible', tab: 'installments', title: 'Sofa, 12 months', rest: ['Change date'] },
]

for (const c of DETAILS_CASES) {
  test(`A due row that cannot be recorded opens its details, which offer nothing it could not do: ${c.name}`, async ({ page }) => {
    await open(page, withDueRows(household, [c.part]), c.tab)
    const row = rowNamed(page, c.tab, c.title)
    await expect(row.locator('[data-due-main]')).toHaveCount(0)
    await opener(row).click()
    await expect(details(page).getByTestId('due-details-title')).toHaveText(c.title)
    expect((await details(page).getByTestId('due-details-actions').getByRole('button').allInnerTexts()).filter((name) => name !== 'View account')).toEqual(c.rest)
    await shot(page, `details-${slug(c.name)}`)
  })
}

test('Due rows without a usable target have no opener: a transfer whose unavailable destination disables every changing action', async ({ page }) => {
  const api = await open(page, withDueRows(household, ['transferLocked']), 'not-posted')
  // The lookup has answered (404): the row is read-only, not waiting.
  await expect.poll(() => api.count('GET', '/accounts/98'), { message: 'the destination was looked up' }).toBeGreaterThan(0)
  await page.waitForLoadState('networkidle')
  await shot(page, 'blocked-unavailable-destination')
  await expectBlocked(page, rowNamed(page, 'not-posted', 'Move to closed account'), 'Move to closed account')
})

test('Due rows without a usable target have no opener: the edit-only transfer while its destination lookup is pending', async ({ page }) => {
  const data = withDueRows(household, ['transferFound'])
  await mockHousehold(page, data)
  await addRoutes(page, [...householdDialogRoutes(data), ...householdSaveRoutes(data), ...dueRowRoutes(data)])
  const lookup = await hold(page, /^\/accounts\/99$/)
  await gotoDue(page)
  await expandDue(page)
  await showTab(page, 'not-posted')
  await lookup.reached
  const row = rowNamed(page, 'not-posted', 'Move to old savings')
  await shot(page, 'blocked-destination-pending')
  await expectBlocked(page, row, 'Move to old savings')
  // Once the lookup finds the destination, the same row opens the modal.
  lookup.release()
  await expect(opener(row)).toHaveCount(1)
  await opener(row).click()
  await expectOpened(page, { kind: 'modal', description: 'Move to old savings' })
})

test('Due rows without a usable target have no opener: a pending outbox save', async ({ page }) => {
  await open(page, withDueRows(household, ['postOnly']), 'not-posted')
  const save = await hold(page, new RegExp(`^/transactions/${DUE_OPEN_IDS.postOnly}$`))
  const row = rowNamed(page, 'not-posted', 'Angkas ride, pending')
  await expect(opener(row)).toHaveCount(1)
  await row.getByTestId('due-mark-posted').click()
  await save.reached
  await expectSaving(row)
  await shot(page, 'blocked-pending-save')
  await expectBlocked(page, row, 'Angkas ride, pending')
  save.release()
})

test('Due rows without a usable target have no opener: a missed entry with a queued save', async ({ page }) => {
  await open(page, withDueRows(household, ['missed']), 'due')
  const save = await hold(page, /^\/budget-entries\/\d+\/materialize$/)
  const row = rowNamed(page, 'due', 'HMO dependent add-on')
  await expect(opener(row)).toHaveCount(1)
  await row.getByTestId('due-mark-paid').click()
  await endDoublePress(page)
  await expectValue(recordDialog(page).getByTestId('mark-paid-occurrence'), '2026-02-20')
  await recordDialog(page).getByTestId('mark-paid-submit').click()
  await save.reached
  await expect(recordDialog(page)).toHaveCount(0)
  await expectSaving(row)
  await shot(page, 'blocked-queued-entry-save')
  await expectBlocked(page, row, 'HMO dependent add-on')
  save.release()
})

test('Due rows without a usable target have no opener: a recurring entry with a queued save', async ({ page }) => {
  await open(page, withDueRows(household, ['overduePayable']), 'due')
  const save = await hold(page, /^\/budget-entries\/\d+\/materialize$/)
  const row = rowNamed(page, 'due', 'Emergency fund top-up')
  await expect(opener(row)).toHaveCount(1)
  await row.getByTestId('due-mark-paid').click()
  await endDoublePress(page)
  await expectValue(recordDialog(page).getByTestId('mark-paid-occurrence'), '2026-03-08')
  await recordDialog(page).getByTestId('mark-paid-submit').click()
  await save.reached
  await expect(recordDialog(page)).toHaveCount(0)
  await expectSaving(row)
  await shot(page, 'blocked-queued-recurring-save')
  await expectBlocked(page, row, 'Emergency fund top-up')
  save.release()
})

test('nothing can be recorded from a due row while the Due lists refetch', async ({ page }) => {
  await open(page, withDueRows(household, ['missed', 'overduePayable', 'tied']), 'due')
  const titles = ['HMO dependent add-on', 'Emergency fund top-up', 'Meralco February bill, pending']
  for (const title of titles) await expect(opener(rowNamed(page, 'due', title))).toHaveCount(1)
  // A focus refetches `/dashboard/due`; while it is held, the lists are not settled.
  const refetch = await hold(page, /^\/dashboard\/due$/)
  await page.evaluate(() => window.dispatchEvent(new Event('focus')))
  await refetch.reached
  await shot(page, 'blocked-lists-fetching')
  await expectBlocked(page, rowNamed(page, 'due', titles[2]), titles[2])
  for (const title of titles.slice(0, 2)) await expectWaits(page, rowNamed(page, 'due', title))
  refetch.release()
  for (const title of titles) await expect(opener(rowNamed(page, 'due', title))).toHaveCount(1)
})

test('nothing can be recorded from a due row while the occurrences refetch', async ({ page }) => {
  await open(page, withDueRows(household, ['occurrence', 'subscription']), 'upcoming')
  await expect(opener(rowNamed(page, 'upcoming', 'Palengke run'))).toHaveCount(1)
  const refetch = await hold(page, /^\/dashboard\/due$/)
  await page.evaluate(() => window.dispatchEvent(new Event('focus')))
  await refetch.reached
  await shot(page, 'blocked-occurrences-fetching')
  await expectWaits(page, rowNamed(page, 'upcoming', 'Palengke run'))
  await showTab(page, 'subscriptions')
  await expectWaits(page, rowNamed(page, 'subscriptions', 'Spotify Duo'))
  refetch.release()
  await expect(rowNamed(page, 'subscriptions', 'Spotify Duo').locator('[data-due-main]')).toBeEnabled()
})

test('nothing can be recorded from a due row while the older API’s occurrence lists refetch, the Due lists settled', async ({ page }) => {
  // On an older API (`/dashboard/due` answers 404) the occurrences have their own queries, so their refetch is gated
  // on its own (`occurrenceActionsOff`), apart from the Due lists'.
  const data = withDueRows(household, ['occurrence', 'oneOff'])
  await mockHousehold(page, data)
  await addRoutes(page, [
    ...householdDialogRoutes(data),
    ...householdSaveRoutes(data),
    ...dueRowRoutes(data),
    errorRoute('GET', '/dashboard/due', 404, 'Not Found'),
    // The older API's pending window asks for `is_posted=false`.
    queryRoute<PaginatedResponse<Transaction>>('GET', '/transactions/', (q) => {
      const posted = q.get('is_posted')
      const rest = new URLSearchParams(q)
      rest.delete('is_posted')
      const kept = posted === null ? data.transactions : data.transactions.filter((t) => t.view !== 'limited' && String(t.is_posted) === posted)
      return transactionsFor({ ...data, transactions: kept }, rest)
    }),
  ])
  await gotoDue(page)
  await page.waitForLoadState('networkidle')
  await expandDue(page)
  await showTab(page, 'upcoming')
  const row = rowNamed(page, 'upcoming', 'Palengke run')
  await expect(opener(row)).toHaveCount(1)

  // Coming back to Plans refetches every list (each refetches on mount); only the occurrences are held.
  const refetch = await hold(page, /^\/budget-entries\/upcoming-occurrences$/)
  // The brand link home, in both layouts (the phone shows only its mark).
  await page.getByRole('navigation').locator('a[href="/"]').first().click()
  await expect(page).toHaveURL(/\/$/)
  // Home's code is its own file (STU-985): Plans is only left once Home is on screen.
  await expect(page.getByRole('heading', { level: 1, name: 'Home' })).toBeVisible({ timeout: 15_000 })
  await page.goBack()
  await expect(page.getByRole('heading', { level: 1, name: 'Plans' })).toBeVisible()
  await refetch.reached
  await expandDue(page)
  // The Due lists have settled: Not posted yet's row, gated on them alone, opens again.
  await showTab(page, 'not-posted')
  await expect(opener(rowNamed(page, 'not-posted', 'Lazada order, pending'))).toHaveCount(1)
  await showTab(page, 'upcoming')
  await shot(page, 'blocked-legacy-occurrences-fetching')
  await expectWaits(page, row)
  refetch.release()
  await expect(row.locator('[data-due-main]')).toBeEnabled()
})

test('A transfer whose destination lookup fails keeps a plain title, is not looked up again until the lists refresh, then opens', async ({ page }) => {
  const api = await open(page, withDueRows(household, ['transferFlaky', 'postOnly']), 'not-posted')
  const lookup = `/accounts/${DUE_DESTINATIONS.flaky}`
  const row = rowNamed(page, 'not-posted', 'Move to old payroll savings')
  // The first lookup fails (500): the row stays plain.
  await expect.poll(() => api.count('GET', lookup), { message: 'the destination was looked up' }).toBe(1)
  await page.waitForLoadState('networkidle')

  // Renders that are not a refresh of the lists ask for it no more: switching tabs and a hover. (A fresh answer of the
  // Due read asks once more: the next test.)
  for (let i = 0; i < 3; i += 1) {
    await showTab(page, 'due')
    await showTab(page, 'not-posted')
  }
  await row.hover()
  await page.waitForLoadState('networkidle')
  await shot(page, 'blocked-destination-lookup-failed')
  await expectBlocked(page, row, 'Move to old payroll savings')
  expect(api.count('GET', lookup), 'one lookup across the re-renders').toBe(1)

  // A save refreshes the lists once it drains: the destination is asked for once more, found, and the row opens.
  await rowNamed(page, 'not-posted', 'Angkas ride, pending').getByTestId('due-mark-posted').click()
  await expect.poll(() => api.count('PUT', `/transactions/${DUE_OPEN_IDS.postOnly}`), { message: 'the save went out' }).toBe(1)
  await expect(opener(row)).toHaveCount(1)
  await page.waitForLoadState('networkidle')
  expect(api.count('GET', lookup), 'one more lookup after the refresh').toBe(2)
  await opener(row).click()
  await expectOpened(page, { kind: 'modal', description: 'Move to old payroll savings' })
})

test('A transfer whose destination lookup failed is asked for once more after each fresh Due answer, then opens, with nothing saved', async ({ page }) => {
  const api = await open(page, withDueRows(household, ['transferFlaky']), 'not-posted')
  const lookup = `/accounts/${DUE_DESTINATIONS.flaky}`
  const row = rowNamed(page, 'not-posted', 'Move to old payroll savings')
  // The first lookup fails (500): the row stays plain.
  await expect.poll(() => api.count('GET', lookup), { message: 'the destination was looked up' }).toBe(1)
  await page.waitForLoadState('networkidle')
  await expectBlocked(page, row, 'Move to old payroll savings')

  // The next lookup fails too (500, answered here); the ones after it reach the fake, which finds the account.
  let failed = 0
  await page.route(
    (url) => url.pathname === `/api/v1${lookup}`,
    async (route: Route) => {
      if (failed > 0) return route.fallback()
      failed += 1
      return route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ detail: 'Internal server error' }) })
    },
  )

  // A Due refetch on focus answers: the destination is asked for once more, and fails again.
  const reads = api.count('GET', '/dashboard/due')
  await page.evaluate(() => window.dispatchEvent(new Event('focus')))
  await expect.poll(() => api.count('GET', '/dashboard/due'), { message: 'the Due read answered again' }).toBe(reads + 1)
  await expect.poll(() => failed, { message: 'one more lookup after the fresh answer' }).toBe(1)
  await page.waitForLoadState('networkidle')

  // Renders of that same answer ask no more: switching tabs and a hover.
  for (let i = 0; i < 3; i += 1) {
    await showTab(page, 'due')
    await showTab(page, 'not-posted')
  }
  await row.hover()
  await page.waitForLoadState('networkidle')
  expect(failed + api.count('GET', lookup), 'no lookup across the re-renders of one answer').toBe(2)
  await shot(page, 'blocked-destination-lookup-failed-twice')
  await expectBlocked(page, row, 'Move to old payroll savings')

  // The next fresh answer asks once more: the destination is found and the row opens, with no save to refresh the lists.
  await page.evaluate(() => window.dispatchEvent(new Event('focus')))
  await expect(opener(row)).toHaveCount(1)
  await page.waitForLoadState('networkidle')
  expect(failed + api.count('GET', lookup), 'one lookup per fresh answer').toBe(3)
  expect(api.requests().filter((r) => /^(POST|PUT|PATCH|DELETE) \/transactions/.test(r)), 'no transaction was saved').toEqual([])
  await opener(row).click()
  await expectOpened(page, { kind: 'modal', description: 'Move to old payroll savings' })
})

// ─── A figure's hover text ───────────────────────────────────────────────────────────────────────────────────────

/** The recurring row's figure as an estimate at a rate, and the statement as one that may be low. */
const withFigureTips = (data: HouseholdData): HouseholdData => {
  const base = withDueRows(data, ['overduePayable', 'statement'])
  return {
    ...base,
    due: {
      ...base.due,
      payables: base.due.payables.map((p) =>
        p.view !== 'limited' && p.name === 'Emergency fund top-up'
          ? { ...p, estimated: true as const, original_amount: 172.41, original_currency: 'USD' as const, rate: 58, rate_as_of: '2026-03-09', rate_stale: false }
          : p,
      ),
      card_statements_due: base.due.card_statements_due.map((statement) => ({ ...statement, incomplete: true })),
    },
  }
}

const TIP_CASES: readonly { name: string; title: string; tip: string; target: Target }[] = [
  {
    name: 'a recurring estimate',
    title: 'Emergency fund top-up',
    tip: 'Estimated at 58 per USD, rate for 2026-03-09',
    target: { kind: 'details', name: 'Emergency fund top-up', main: 'Mark paid', rest: ['Change amount or account', 'Change date', 'Edit recurring entry', 'View account'] },
  },
]

/** The text a figure shows under it on keyboard focus (its `::after`), or `none`. */
const focusTip = (el: Locator): Promise<string> => el.evaluate((node) => getComputedStyle(node, '::after').content)

for (const c of TIP_CASES) {
  test(`A Due row figure keeps its hover text on hover and keyboard focus, and still opens the row: ${c.name}`, async ({ page }) => {
    await open(page, withFigureTips(household), 'due')
    const row = rowNamed(page, 'due', c.title)
    const amount = row.getByTestId('due-amount')
    await expect(opener(row)).toHaveCount(1)
    await expect(amount).toHaveAttribute('title', c.tip)

    // Hover: the pointer on the figure's text reaches the figure, not the row's stretched opener, so the browser shows
    // its title there.
    await amount.scrollIntoViewIfNeeded()
    const text = await amount.evaluate((node) => {
      const range = document.createRange()
      range.selectNodeContents(node)
      const box = range.getBoundingClientRect()
      return { x: box.left + box.width / 2, y: box.top + box.height / 2 }
    })
    await page.mouse.move(text.x, text.y)
    expect(await amount.evaluate((node) => node.matches(':hover')), 'the figure is under the pointer').toBe(true)
    expect(await amount.evaluate((node, at) => document.elementFromPoint(at.x, at.y) === node, text), 'the figure takes the pointer').toBe(true)
    await page.mouse.move(0, 0)

    // Keyboard: Tab from the row's title reaches the figure, and focus shows the same text under it.
    await opener(row).focus()
    expect(await focusTip(amount), 'no text before focus').toBe('none')
    await page.keyboard.press('Tab')
    await expect(amount).toBeFocused()
    expect(await focusTip(amount), 'the hover text on keyboard focus').toBe(JSON.stringify(c.tip))
    await shot(page, `figure-tip-${slug(c.name)}`)
    await page.keyboard.press('Tab')
    await expect(amount).not.toBeFocused()
    expect(await focusTip(amount), 'gone once focus moves on').toBe('none')

    // A click on the figure still opens the row, once; so does the row's blank space.
    await clickText(page, amount)
    await expectOpened(page, c.target)
    await dismiss(page, c.target, 'due')
    await clickBlank(page, row)
    await expectOpened(page, c.target)
  })
}

// ─── AC5 ─────────────────────────────────────────────────────────────────────────────────────────────────────────

test('Scheduled occurrences still open only through their action buttons', async ({ page }) => {
  await open(page, withDueRows(household, ['occurrence']), 'upcoming')
  await page.getByTestId('see-scheduled-link').click()
  const row = page.getByTestId('scheduled-list').getByTestId('due-row').filter({ hasText: 'Palengke run' })
  await expect(row).toHaveCount(1)
  await shot(page, 'scheduled')
  await expectBlocked(page, row, 'Palengke run')
  await row.getByTestId('upcoming-mark-paid').click()
  await expectOpened(page, { kind: 'record', title: 'Mark Palengke run as paid', day: '2026-03-14', primary: 'Mark paid' })
})

for (const variant of [
  { name: 'full', part: 'upcomingFull', description: 'Condo dues' },
  { name: 'limited', part: 'upcomingLimited', description: "Jun's dentist" },
] as const) {
  test(`Upcoming transaction rows still open the transaction action modal: ${variant.name}`, async ({ page }) => {
    await open(page, withDueRows(household, [variant.part]), 'upcoming')
    const row = rowNamed(page, 'upcoming', variant.description)
    await expect(row).toHaveAttribute('data-view', variant.name)
    await expect(row.locator('[data-due-main]')).toHaveCount(0)
    await expect(row.getByTestId('due-more')).toHaveCount(0)
    await opener(row).click()
    await expectOpened(page, { kind: 'modal', description: variant.description })
    await shot(page, `upcoming-transaction-${variant.name}`)
  })
}

test('The open list, the review notice and the Today status keep their existing controls', async ({ page }) => {
  const data = withDueRows(household, ['overduePayable', 'reviewNotice', 'todayLine'])
  await mockHousehold(page, data)
  await addRoutes(page, [...householdDialogRoutes(data), ...householdSaveRoutes(data), ...dueRowRoutes(data)])
  await gotoDue(page)
  await page.waitForLoadState('networkidle')
  const section = page.getByTestId('due-section')
  const plain = (el: Locator): Promise<boolean> => el.evaluate((e) => e.closest('button, a, [role="button"], [role="link"]') === null)

  // The list is always open.
  await expect(section.getByTestId('due-list')).toBeVisible()
  await expect(section.getByRole('button', { name: /^(Show|Hide)$/ })).toHaveCount(0)

  // The review notice: its heading toggles it; the entry name is plain; its Review opens the review.
  const toggle = page.getByTestId('due-review-notice-toggle')
  await toggle.click()
  await expect(toggle).toHaveAttribute('aria-expanded', 'true')
  await expect(page.getByTestId('due-review-notice-list')).toBeVisible()
  await toggle.click()
  await expect(toggle).toHaveAttribute('aria-expanded', 'false')
  await expect(page.getByTestId('due-review-notice-list')).toHaveCount(0)
  await toggle.click()
  const entry = page.getByTestId('due-review-notice-entry')
  const name = entry.getByText('Laptop, 12 months', { exact: true })
  expect(await plain(name), 'the notice entry name is not a control').toBe(true)
  await clickCentre(page, name)
  await expectNothingOpened(page)
  await shot(page, 'review-notice')
  await entry.getByTestId('due-review-notice-review').click()
  await expectOpened(page, { kind: 'review', name: 'Laptop, 12 months' })
  await dismiss(page, { kind: 'review', name: 'Laptop, 12 months' }, 'due')

  // The Today status line: its text is plain; its Review opens the review.
  const today = page.getByTestId('due-today-text')
  await expect(today).toContainText('Laptop, 12 months · 1 due today')
  expect(await plain(today), 'the Today status text is not a control').toBe(true)
  await clickCentre(page, today)
  await expectNothingOpened(page)
  await page.getByTestId('due-today-review').click()
  await expectOpened(page, { kind: 'review', name: 'Laptop, 12 months' })
})

// ─── Account label ───────────────────────────────────────────────────────────────────────────────────────────────

const ACCOUNT_NOT_LISTED = 987_654

/** A row's date and account, and the states under them. */
const factsLine = (row: Locator): Locator => row.getByTestId('due-facts')
const notesLine = (row: Locator): Locator => row.getByTestId('due-notes')

/** `data` with every pending transaction tagged to an account the page's accounts list does not hold. */
function withUnknownAccount(data: HouseholdData): HouseholdData {
  const retag = <T extends { account_id: number }>(txn: T): T => ({ ...txn, account_id: ACCOUNT_NOT_LISTED })
  return {
    ...data,
    transactions: data.transactions.map((txn) => (txn.view === 'limited' ? txn : retag(txn))),
    due: { ...data.due, unposted: { ...data.due.unposted, items: data.due.unposted.items.map((txn) => (txn.view === 'limited' ? txn : retag(txn))) } },
  }
}

test('Due and overdue and Not posted yet rows name the account the transaction is tagged to', async ({ page }) => {
  const data = withDueRows(household, ['tied', 'oneOff'])
  await open(page, { ...data, accounts: data.accounts.map((a) => (a.name === 'HSBC Red Mastercard' ? { ...a, bank: 'hsbc' } : a)) }, 'due')
  const pending = rowNamed(page, 'due', 'Meralco February bill, pending')
  await expect(pending.getByTestId('due-date')).toHaveText('Mar 10')
  // An account with no logo is named, on a phone too.
  await expect(pending.getByTestId('due-account')).toHaveText('BPI Payroll')
  await expect(notesLine(pending)).toHaveText(/^Pending/)
  await showTab(page, 'not-posted')
  const held = rowNamed(page, 'not-posted', 'Lazada order, pending')
  await expect(held.getByTestId('due-date')).toHaveText('Mar 11')
  // On a phone the logo stands for the account.
  await expect(factsLine(held).locator('[data-account-mark]').first()).toBeVisible()
  await expect(held.getByTestId('due-account')).toHaveText(onPhone(page) ? [] : ['HSBC Red Mastercard'])
})

/** A date line with no account name, no `undefined` and no dangling separator. */
async function expectNoAccount(row: Locator, day: string): Promise<void> {
  await expect(factsLine(row)).toHaveText(day)
  await expect(factsLine(row).locator('img, svg')).toHaveCount(0)
}

test('Due and overdue and Not posted yet rows leave the account out when the page does not list it', async ({ page }) => {
  // The page looks the unlisted account up and is told it is not found.
  await addRoutes(page, [errorRoute('GET', `/accounts/${ACCOUNT_NOT_LISTED}`, 404, 'Account not found')])
  await open(page, withUnknownAccount(withDueRows(household, ['tied', 'oneOff'])), 'due')
  const pending = rowNamed(page, 'due', 'Meralco February bill, pending')
  await expectNoAccount(pending, 'Mar 10')
  await expect(notesLine(pending)).toHaveText(/^(?:\d+ days? overdue · )?Pending(?: · \d+ days? overdue)?$/)
  await showTab(page, 'not-posted')
  const held = rowNamed(page, 'not-posted', 'Lazada order, pending')
  await expectNoAccount(held, 'Mar 11')
  await expect(held.getByTestId('due-logged')).not.toHaveText('')
})

test('Limited Due rows name the payable\'s account when the API sent one, and never invent one for a card charge', async ({ page }) => {
  await open(page, withDueRows(household, ['limitedPayable', 'limitedCharge']), 'due')
  const payable = rowNamed(page, 'due', "Jun's water refill")
  await expect(factsLine(payable)).toHaveText(/^Mar 5\W*BDO Joint household$/)
  await expect(notesLine(payable)).toContainText('Shared item')
  const charge = rowNamed(page, 'due', "Jun's streaming add-on")
  await expectNoAccount(charge, 'Mar 6')
  await expect(notesLine(charge)).toContainText('Shared item')
})
