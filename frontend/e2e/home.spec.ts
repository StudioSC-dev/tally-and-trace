// STU-997: Home's "Due next", from the snapshot alone. Its rows, forms and details are Plans', so what they say and send
// is held against Plans itself with the same made-up books. What makes the list is in dueSection.test.ts. Its "Next 60
// days" is held against Forecast itself, with the same made-up answers.
import { expect, test } from '@playwright/test'
import type { Locator, Page } from '@playwright/test'
import type { AccountShortfall, CardCharges, CashflowTimeline, CurrencyCode, EstimateSettings, FullBudgetEntry, FullCharge } from '@tally-trace/shared'
import { acct, HOUSEHOLD_NOW, household, householdDialogRoutes, housingLoan, installmentReviewRoutes, loanScheduleRoute, mockHousehold, noAccountsHousehold, ofAccount, reviewPlanEntry, viewerEmptyHousehold, withDollars, withMainAccount, withOnboarding } from './support/fixtures/household'
import type { HouseholdData } from './support/fixtures/household'
import { balanceWith, estimateOf, planned, spends, timelineRoute } from './support/forecast'
import { drawn, READY_MS } from './support/forecastChart'
import { FIRST_FIVE, MONTH_ENDS, otherBudgets, sevenBudgets, wholeHome, withBudgets, withMonthEnd, withOtherTiles, withRates, withSevenBudgets, withSixTiles, withTiles } from './support/homeParts'
import { addRoutes, apiRoute, errorRoute, queryRoute } from './support/mockApi'
import type { ApiMock } from './support/mockApi'
import { dueOnHome, HOME_ROWS, homeDue, homeParts, homeServer, limitedOf, missedOf, payableOf, snapshotRoute, upcomingOf } from './support/homeDue'
import type { DueParts, HomeServer } from './support/homeDue'
import { endMoves as finishMoves } from './support/add'
import { endMoves, movesOf, seekMoves, stopMoves } from './support/moves'
import { moved, recordMotion } from './support/pageRules'
import { smallTargets } from './support/pageStates'
import { DUE_CHANGED, entryOf, payServer, TODAY } from './support/payments'
import type { Debt, Entry, PayServer } from './support/payments'
import { endDoublePress } from './support/press'
import { recordWords, saveToast, stopClock, words } from './support/saves'
import { FIELD, chooseIn } from './support/select'
import { labelOf } from './support/switch'
import { actionInside, chooseFromRow, DUE_URL, expandDue, filterDue, onPhone, openDetails, pressRowAction } from './support/transactions'
import type { DueFilter } from './support/transactions'
import { discard } from './support/unsaved'
import { both, daily, DATA, day, FINE, inDollars, on, pair, SENTENCES, SHORT, withDollars as dollarsBeside, withItems } from './support/usualCases'
import type { Estimate } from './support/usualCases'
import { chooseTag, closeTagFilter, openTagFilter, pickTag, tagChip } from './support/tagFilter'

test.use({ locale: 'en-US' })

const panel = (page: Page): Locator => page.getByTestId('due-next')
const rows = (page: Page): Locator => panel(page).getByTestId('due-row')
const row = (page: Page, name: string): Locator => rows(page).filter({ has: page.getByTestId('due-name').getByText(name, { exact: true }) })
const names = (page: Page): Promise<string[]> => rows(page).getByTestId('due-name').allInnerTexts()
const more = (page: Page): Locator => page.getByTestId('due-next-more')
const details = (page: Page): Locator => page.getByTestId('due-details')
/** On a phone the main button is an icon, named with its row. */
const said = (page: Page, label: string, name: string): string => (onPhone(page) ? `${label}: ${name}` : label)

/** Opens Home on `data` with every read in. */
async function openHome(page: Page, data: HouseholdData = homeDue, path = '/'): Promise<ApiMock> {
  const api = await mockHousehold(page, data)
  await addRoutes(page, householdDialogRoutes(data))
  await page.goto(path)
  await expect(rows(page).or(page.getByTestId('due-next-none')).first()).toBeVisible({ timeout: 15_000 })
  await page.waitForLoadState('networkidle')
  return api
}
const homeWith = (parts: DueParts, base: HouseholdData = homeDue): HouseholdData => dueOnHome(parts, base)

/** `count` bills, one a day from tomorrow, "Bill 01" first. */
const bills = (count: number, from = 1): DueParts => ({
  payables: Array.from({ length: count }, (_, i) => {
    const n = from + i
    return payableOf(`Bill ${String(n).padStart(2, '0')}`, 8000 + n, `2026-03-${12 + n}`, 100 + n)
  }),
})
const billNames = (count: number, from = 1): string[] => Array.from({ length: count }, (_, i) => `Bill ${String(from + i).padStart(2, '0')}`)
const MORE_7 = '7 more in the next 30 days'

// ─── AC4 to AC6: "more" ──────────────────────────────────────────────────────────────────────────

test('show more: five rows, then the rest', async ({ page }) => {
  await openHome(page, homeWith(bills(12)))
  await expect(panel(page).getByRole('heading', { level: 2 })).toHaveText('Due next')
  await expect(panel(page)).toContainText('The next 30 days. Subscriptions are in Plans.')
  expect(await names(page)).toEqual(billNames(5))
  await expect(more(page)).toHaveText(MORE_7)
  await more(page).click()
  expect(await names(page)).toEqual(billNames(12))
  await expect(more(page)).toHaveText('Show fewer')
  await more(page).click()
  await expect(rows(page)).toHaveCount(5)
  await expect(more(page)).toHaveText(MORE_7)

  const all = page.getByTestId('due-next-all')
  await expect(all).toHaveText('All due')
  await all.click()
  await expect(page).toHaveURL(/\/allocations\?tab=recurring$/)
  await expect(page.getByRole('heading', { level: 1, name: 'Plans' })).toBeVisible()
})

test('show more: five have no button', async ({ page }) => {
  await openHome(page, homeWith(bills(5)))
  expect(await names(page)).toEqual(billNames(5))
  await expect(more(page)).toHaveCount(0)
})

test('show more: every kind is there once, in order', async ({ page }) => {
  await openHome(page)
  expect(await names(page)).toEqual(HOME_ROWS.slice(0, 5))
  await expect(more(page)).toHaveText('8 more in the next 30 days')
  await more(page).click()
  expect(await names(page)).toEqual([...HOME_ROWS])
})

const EASING = 'cubic-bezier(0.3, 0, 0.2, 1)'
const HEIGHT = { on: 'due-next-rows', duration: 480, easing: EASING }
const WIPE = { on: 'more', duration: 400, easing: EASING }
const underWay = async (page: Page) => (await movesOf(page)).map(({ on, duration, easing }) => ({ on, duration, easing }))
const heightOf = (page: Page): Promise<number> => page.getByTestId('due-next-rows').evaluate((el) => el.getBoundingClientRect().height)
const nextPart = (page: Page): Promise<number> => page.getByTestId('due-next').evaluate((el) => el.nextElementSibling!.getBoundingClientRect().top - el.getBoundingClientRect().bottom)

test('more opens in place: one move, one wipe, and the page goes with it', async ({ page }) => {
  await stopMoves(page)
  await openHome(page, homeWith(bills(12)))
  expect(await movesOf(page), 'nothing moves as the page loads').toEqual([])
  const closed = await heightOf(page)
  const gap = await nextPart(page)
  await more(page).click()
  // Every move still stands at its first frame: the words are new on the press.
  await expect(more(page)).toHaveText('Show fewer')
  await expect(more(page)).toHaveAttribute('aria-expanded', 'true')
  await expect(more(page)).toBeFocused()
  expect(await underWay(page)).toEqual([WIPE, HEIGHT])
  const [wipe] = await movesOf(page)
  expect(wipe.frames.map((frame) => Object.keys(frame)), 'it is uncovered where it stands').toEqual([['clipPath'], ['clipPath']])
  expect(await heightOf(page)).toBeCloseTo(closed, 0)
  let last = closed
  for (const ms of [120, 240, 360, 470]) {
    await seekMoves(page, ms)
    const height = await heightOf(page)
    expect(height, `after ${ms} ms`).toBeGreaterThan(last)
    last = height
    expect(await nextPart(page), `what is below goes with it, after ${ms} ms`).toBeCloseTo(gap, 0)
  }
  await endMoves(page)
  await expect(rows(page)).toHaveCount(12)
  const open = await heightOf(page)
  expect(open).toBeGreaterThan(last)

  // Closing has no wipe. From below the rest, so that the button would end above the window.
  await more(page).evaluate((el) => el.scrollIntoView({ block: 'start', behavior: 'instant' }))
  await more(page).press('Enter')
  await expect(more(page)).toHaveText(MORE_7)
  await expect(more(page)).toHaveAttribute('aria-expanded', 'false')
  expect(await underWay(page)).toEqual([HEIGHT])
  expect(await heightOf(page)).toBeCloseTo(open, 0)
  await endMoves(page)
  await expect(rows(page)).toHaveCount(5)
  expect(await heightOf(page)).toBeCloseTo(closed, 0)
  await expect(more(page)).toBeFocused()
  await expect(more(page), 'the button is in the window').toBeInViewport({ ratio: 1 })
})

test('more opens in place: pressed midway it goes on from the height on screen', async ({ page }) => {
  await stopMoves(page)
  await openHome(page, homeWith(bills(12)))
  const closed = await heightOf(page)
  const near = async (height: number, why: string) => expect(Math.abs((await heightOf(page)) - height), why).toBeLessThanOrEqual(1)
  const wipedTo = () => page.evaluate(() => Number(document.querySelector('[data-testid="due-next-rest"]')!.getAnimations()[0].currentTime))
  const takesFocus = () =>
    page.getByTestId('due-next-rest').locator('[data-due-main]').first().evaluate((el: HTMLElement) => {
      const before = document.activeElement as HTMLElement
      el.focus()
      const took = document.activeElement === el
      before.focus()
      return took
    })
  await more(page).press('Enter')
  await seekMoves(page, 200)
  const opening = await heightOf(page)
  expect(opening).toBeGreaterThan(closed + 20)
  await more(page).press('Enter')
  await expect(more(page)).toHaveText(MORE_7)
  // The rows go on being uncovered while the box closes over them, and are not wiped in again below.
  expect(await underWay(page)).toEqual([WIPE, HEIGHT])
  expect(await wipedTo(), 'the same wipe').toBe(200)
  expect(await takesFocus(), 'a row that is going takes no press').toBe(false)
  await near(opening, 'closing')
  await seekMoves(page, 120)
  const closing = await heightOf(page)
  expect(closing).toBeLessThan(opening - 5)
  await more(page).press('Enter')
  await expect(more(page)).toHaveText('Show fewer')
  expect(await underWay(page)).toEqual([WIPE, HEIGHT])
  expect(await wipedTo(), 'still that one').toBe(120)
  expect(await takesFocus(), 'one that is back does').toBe(true)
  await near(closing, 'opening again')
  await endMoves(page)
  await expect(rows(page)).toHaveCount(12)
})

test('more opens in place: a refresh, a tag and a currency move nothing and leave it open', async ({ page }) => {
  await stopMoves(page)
  const data = homeWith(bills(12), withDollars(household))
  await mockHousehold(page, data)
  let count = 12
  await addRoutes(page, [...householdDialogRoutes(data), snapshotRoute((tag) => (tag === null ? bills(count) : bills(8, 11)), data)])
  await page.goto('/')
  await expect(rows(page)).toHaveCount(5)
  await more(page).click()
  await endMoves(page)
  await expect(rows(page)).toHaveCount(12)
  /** On a phone the window comes up, which here is only when it is told to. */
  const pick = async (name: string | null): Promise<void> => {
    await openTagFilter(page)
    await endMoves(page)
    await chooseTag(page, name)
    await closeTagFilter(page)
    await endMoves(page)
  }
  await pick('Household')
  await expect(row(page, 'Bill 18')).toHaveCount(1)
  await expect(rows(page)).toHaveCount(8)
  // Back to all of them: the kept twelve, and then the nine there are by now.
  count = 9
  await pick(null)
  await expect(row(page, 'Bill 09')).toHaveCount(1)
  await expect(rows(page)).toHaveCount(9)
  await page.getByRole('group', { name: 'Currency' }).getByRole('button', { name: /USD/ }).click()
  await expect(rows(page)).toHaveCount(9)
  await expect(more(page)).toHaveText('Show fewer')
  expect((await movesOf(page)).filter(({ on }) => on.startsWith('due-next') || on === 'more')).toEqual([])

  // Closed on a new visit.
  await page.locator('nav').getByRole('link', { name: 'Plans', exact: true }).filter({ visible: true }).first().click()
  await expect(page.getByRole('heading', { level: 1, name: 'Plans' })).toBeVisible()
  await page.locator('nav').getByRole('link', { name: 'Home', exact: true }).filter({ visible: true }).first().click()
  await expect(more(page)).toHaveText('4 more in the next 30 days')
  await expect(rows(page)).toHaveCount(5)
})

for (const [why, off] of [
  ['animations off', (page: Page) => page.addInitScript(() => localStorage.setItem('studiosc-animations', 'off'))],
  ['reduced motion', (page: Page) => page.emulateMedia({ reducedMotion: 'reduce' })],
] as const) {
  test(`more without a move: ${why}`, async ({ page }) => {
    await off(page)
    await openHome(page, homeWith(bills(12)))
    /** The rows and what is moving, straight after the press. */
    const press = () =>
      more(page).evaluate(async (button) => {
        const pressed = button as HTMLElement
        pressed.click()
        await new Promise((done) => requestAnimationFrame(done))
        return { rows: document.querySelectorAll('[data-testid="due-next"] [data-testid="due-row"]').length, moving: document.getAnimations().length }
      })
    expect(await press()).toEqual({ rows: 12, moving: 0 })
    expect(await press()).toEqual({ rows: 5, moving: 0 })
  })
}

// ─── AC12: nothing to show ───────────────────────────────────────────────────────────────────────

const NOTHING: { name: string; data: HouseholdData; tag?: boolean; title: string; note?: string }[] = [
  { name: 'no accounts yet', data: noAccountsHousehold, title: 'No bills yet', note: 'Add rent, subscriptions or a card and they line up here.' },
  { name: 'a tag', data: homeWith({}), tag: true, title: 'Nothing due with this tag in the next 30 days.' },
  { name: 'only a subscription', data: homeWith({ payables: [payableOf('Netflix', 8101, '2026-03-20', 549, { kind: 'subscription' })] }), title: 'Only subscriptions are due', note: 'They are in Plans.' },
  { name: 'nothing at all', data: homeWith({}), title: 'Nothing left to pay', note: "You're clear for the next 30 days." },
]
const heldLine: NonNullable<DueParts['autopay_due']>[number] = {
  source: 'loan', source_id: housingLoan.id, name: housingLoan.name, account_name: 'BPI Payroll', due_count: 1, postable_count: 0, oldest: '2026-03-10', state: 'held', block_reason: 'planned_payment',
  blocking_payment: { id: 98801, description: 'Car insurance', amount: 3200, currency: 'PHP', date: '2026-03-20', source_account_name: 'BPI Payroll', others: 0 },
}
for (const c of NOTHING)
  for (const held of [false, true])
    test(`nothing due: ${c.name}${held ? ', with a held payment' : ''}`, async ({ page }) => {
      await openHome(page, { ...c.data, snapshot: { ...c.data.snapshot, autopay_due: held ? [heldLine] : [] } })
      if (c.tag) await pickTag(page, 'Household')
      const none = page.getByTestId('due-next-none')
      await expect(none).toContainText(c.title)
      if (c.note !== undefined) await expect(none).toContainText(c.note)
      await expect(rows(page)).toHaveCount(0)
      await expect(more(page)).toHaveCount(0)
      const line = page.getByTestId('autopay-notice')
      await expect(line).toHaveCount(held ? 1 : 0)
      if (held) expect((await line.boundingBox())!.y, 'above it').toBeLessThan((await none.boundingBox())!.y)
      const add = page.getByTestId('due-next-add')
      if (c.title !== 'No bills yet') return expect(add).toHaveCount(0)
      await expect(add).toHaveText('Add a bill')
      await add.click()
      await expect(page).toHaveURL(/\/allocations\?tab=recurring$/)
    })

// ─── AC7: a row ──────────────────────────────────────────────────────────────────────────────────

/** Name, day, account, how soon, amount, what stands under the name, main button, and whether there is a More. */
type Row = [name: string, date: string, account: string | null, when: string, amount: string | null, notes: string | null, main: string | null, more: boolean]
const PAYROLL = 'BPI Payroll'
const SHARED = 'BDO Joint household'
const STATEMENT = 'HSBC Red Mastercard statement'
const LOW = 'May be low: some foreign charges have no exchange rate'
const ROWS: Row[] = [
  ['Maynilad water', 'Mar 2', PAYROLL, '10 days overdue', null, '2 missed since Mar 2nd, 2026', 'Mark paid', true],
  [STATEMENT, 'Mar 9', PAYROLL, '3 days overdue', '₱4,200.30', `includes 1 earlier statement · ${LOW}`, 'Pay', false],
  ['Meralco', 'Mar 11', PAYROLL, '1 day overdue', '₱4,600.00', 'moved from Mar 10', 'Mark paid', true],
  ['PLDT Fibr', 'Mar 12', PAYROLL, 'Due today', '₱1,899.00', 'Pending', 'Open', false],
  ['Rent', 'Mar 13', PAYROLL, 'Due tomorrow', '₱22,000.00', null, 'Mark paid', true],
  ['Payroll', 'Mar 15', null, 'In 3 days', '+₱41,250.00', null, 'Mark received', true],
  ['Pag-IBIG housing loan', 'Mar 17', PAYROLL, 'In 5 days', '₱9,850.00', null, null, false],
  ['GCash top-up', 'Mar 18', PAYROLL, 'In 6 days', '₱1,500.00', 'Overflow: Metrobank Savings', 'Mark paid', true],
  ['Expense', 'Mar 19', SHARED, 'In 7 days', '₱2,400.00', 'Shared item', null, false],
  ['Cloud backup', 'Mar 20', PAYROLL, 'In 8 days', '≈ PHP 4,640.00 (USD 80.00)', null, 'Mark paid', true],
  ['Loan payment', 'Mar 25', PAYROLL, 'In 13 days', '₱3,300.00', 'Planned', null, false],
  ['Household bill', 'Mar 29', SHARED, 'In 17 days', '₱5,200.00', 'Household bill, not paid from your cash', null, false],
  [STATEMENT, 'Apr 10', PAYROLL, 'In 29 days', '₱3,184.50', null, null, false],
]
const TILES = ['receipt', 'card', 'receipt', 'transactions', 'receipt', 'down', 'loan', 'transactions', 'info', 'receipt', 'loan', 'info', 'card']

/** What each row shows, in the same form. */
const shownRows = (page: Page): Promise<(Row | string)[][]> =>
  rows(page).evaluateAll((all) =>
    all.map((el) => {
      const text = (id: string): string | null => el.querySelector<HTMLElement>(`[data-testid="${id}"]`)?.innerText.replace(/\s+/g, ' ').trim() ?? null
      const main = el.querySelector<HTMLElement>('[data-due-main]')
      return [
        text('due-name'), text('due-date'), text('due-account'), text('due-when'), text('due-amount'), text('due-notes'),
        main === null ? null : (main.getAttribute('aria-label') ?? main.innerText.trim()), el.querySelector('[data-testid="due-more"]') !== null,
      ] as never
    }),
  )
/** The parts of a row that are cut short. */
const cutTexts = (one: Locator): Promise<string[]> =>
  one.evaluate((el) =>
    [...el.querySelectorAll<HTMLElement>('*')]
      .filter((e) => e.checkVisibility() && [...e.childNodes].some((n) => n.nodeType === Node.TEXT_NODE && n.textContent?.trim()))
      .filter((e) => {
        const box = e.closest<HTMLElement>('.truncate, .line-clamp-2')
        return e.scrollWidth > e.clientWidth + 1 || (box !== null && (box.scrollWidth > box.clientWidth || box.scrollHeight > box.clientHeight + 1))
      })
      .map((e) => e.innerText.trim()),
  )
const WIDTHS = [1440, 768, 360] as const
/** Opens every row of `data` at `width`, which one of the two screens has. */
async function openAt(page: Page, width: number, project: string, data: HouseholdData, count: number): Promise<void> {
  test.skip((project === 'phone') !== (width === 360), 'each screen has its own size')
  await page.setViewportSize({ width, height: 900 })
  await openHome(page, data)
  await more(page).click()
  await expect(rows(page)).toHaveCount(count)
}

for (const width of WIDTHS) {
  test(`row on Home: every fact, ${width} px`, async ({ page }, info) => {
    await openAt(page, width, info.project.name, homeDue, ROWS.length)
    const wide = width !== 360
    expect(await shownRows(page)).toEqual(ROWS.map(([name, date, account, when, amount, notes, main, has]) => (wide ? [name, date, account, when, amount, notes, main, has] : [name, date, account, null, amount, when.endsWith('overdue') ? [when, notes].filter(Boolean).join(' · ') : notes, main && `${main}: ${name}`, false])))
    expect(await rows(page).locator('[data-testid="due-tile"] [data-icon]').evaluateAll((all) => all.map((el) => (el as HTMLElement).dataset.icon))).toEqual(TILES)
    await expect(row(page, 'Rent').getByTestId('due-autopay')).toHaveCount(wide ? 1 : 0)
    await expect(row(page, 'Meralco').getByTestId('due-autopay')).toHaveCount(0)
    await expect(row(page, 'Cloud backup').getByTestId('due-amount').locator('xpath=descendant-or-self::*[@title]').first()).toHaveAttribute('title', 'Estimated at 58 per USD, rate for 2026-03-11')
    // What stands under the name is under it, and nothing lies outside its row.
    for (const [i, [name, , , , , notes]] of ROWS.entries()) {
      const one = rows(page).nth(i)
      const own = (await one.boundingBox())!
      if (notes !== null) {
        const [over, under] = [(await one.getByTestId('due-facts').boundingBox())!, (await one.getByTestId('due-notes').boundingBox())!]
        expect(under.y, `${name}: its notes`).toBeGreaterThanOrEqual(over.y + over.height - 1)
      }
      const out = await one.evaluate((el) => [...el.querySelectorAll('*')].filter((e) => e.checkVisibility() && !e.closest('.sr-only, svg')).map((e) => e.getBoundingClientRect()).filter((r) => r.width > 0 && (r.left < el.getBoundingClientRect().left - 1 || r.right > el.getBoundingClientRect().right + 1)).length)
      expect(out, `${name}: outside its row of ${own.width}`).toBe(0)
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0)
    if (!wide) {
      for (const button of [...(await panel(page).locator('[data-due-main]').all()), more(page), page.getByTestId('due-next-all')]) {
        const box = (await button.boundingBox())!
        expect(box.width, 'wide enough to touch').toBeGreaterThanOrEqual(44)
        expect(box.height, 'high enough to touch').toBeGreaterThanOrEqual(44)
      }
    }
  })

  test(`row on Home: what is cut short is whole in the details, ${width} px`, async ({ page }, info) => {
    const long = 'Homeowners association dues for the corner lot, garden, clubhouse and the parking in between, with the share of the wall along the creek, the guards at both gates and the lights of the basketball court, and what the board still owes the contractor for the new roof of the chapel'
    const [entry, account] = [entryOf(long, 1234567.89, '2026-03-15'), 'Joint current account for the household and everything that goes with it']
    const parts: DueParts = {
      payables: [
        payableOf(long, entry.id, '2026-03-15', 1234567.89, { account_id: 12, account_name: account }),
        payableOf(long, 9701, '2026-03-16', 1234567.89, { source: 'transaction', account_id: 12, account_name: account, occurrence_date: undefined }),
        limitedOf('shared-2', long, '2026-03-17', 1234567.89, { account: { id: null, name: account } }),
        ...(bills(4).payables ?? []),
      ],
    }
    await openAt(page, width, info.project.name, { ...homeWith(parts), entries: [entry, ...homeDue.entries] }, 7)
    let cuts = 0
    for (const one of await rows(page).all()) {
      const cut = await cutTexts(one)
      // One that opens no details has every word on the row.
      const kind = [await one.getAttribute('data-kind'), await one.getAttribute('data-view')].join()
      if (kind !== 'recurring,full') {
        expect(cut, kind).toEqual([])
        continue
      }
      if (cut.length === 0) continue
      cuts += cut.length
      const shown = await openDetails(one)
      for (const text of cut) await expect(shown).toContainText(text)
      await page.keyboard.press('Escape')
      await expect(shown).toHaveCount(0)
    }
    expect(cuts, 'something was cut').toBeGreaterThan(0)
  })
}

test('row on Home: the bank logo stands for the account on a phone, and its name is in the details', async ({ page }) => {
  const data = { ...homeDue, accounts: homeDue.accounts.map((a) => (a.id === 11 ? { ...a, bank: 'bpi' as const } : a)) }
  await openHome(page, data)
  await expect(row(page, 'Rent').getByTestId('due-facts').locator('[data-bank="bpi"]')).toBeVisible()
  await expect(row(page, 'Rent').getByTestId('due-account')).toHaveCount(onPhone(page) ? 0 : 1)
  // Missed dates come with a name and no account, so there is no logo to stand for it.
  await expect(row(page, 'Maynilad water').getByTestId('due-account')).toHaveText(PAYROLL)
  await expect((await openDetails(row(page, 'Rent'))).locator('[data-fact="Account"] dd')).toHaveText(PAYROLL)
})

test('row on Home: More has only what the row allows', async ({ page }) => {
  test.skip(onPhone(page), 'a phone has no More')
  await openHome(page)
  await more(page).click()
  for (const [name, , , , , , , has] of ROWS.filter(([name]) => name !== STATEMENT)) {
    if (!has) continue
    await row(page, name).getByTestId('due-more').click()
    await expect(page.getByRole('menuitem')).toHaveText(['Change amount or account', 'Change date'])
    await page.keyboard.press('Escape')
    await expect(page.getByRole('menuitem')).toHaveCount(0)
  }
  await chooseFromRow(row(page, 'Meralco'), 'Change date')
  const dialog = page.getByRole('dialog')
  await expect(dialog).toContainText('Meralco')
  await expect(dialog.getByTestId('due-date-input').or(dialog.locator('input[type="date"]')).first()).toBeVisible()
  expect(new URL(page.url()).pathname, 'on Home').toBe('/')
})

// ─── AC8: paying ─────────────────────────────────────────────────────────────────────────────────

const CARD = 15
const CARD_NAME = 'HSBC Red Mastercard'
const LOAN = housingLoan.id
const DAY = '2026-03-10'
const statement = (over: Partial<Debt> = {}): Debt => ({ accountId: CARD, name: CARD_NAME, source: 'statement', marker: 'card-1', items: [{ due_date: '2026-03-13', amount: 4200 }], ...over })
const loan = (over: Partial<Debt> = {}): Debt => ({ accountId: LOAN, name: housingLoan.name, source: 'loan', marker: 'loan-1', items: [{ due_date: '2026-03-15', amount: 9850 }], ...over })
type Books = Parameters<typeof payServer>[1]
/** An entry due on `day`, and once more after the list ends. */
const due = (entry: FullBudgetEntry, day = DAY, over: Partial<Entry> = {}): Entry => ({ entry: { ...entry, next_occurrence: `${day}T00:00:00` }, days: [{ day }, { day: '2026-04-20' }], ...over })
const books = (entries: Entry[], debts: Debt[] = []): Books => ({ held: [], debts, entries, ...(debts.some((d) => d.source === 'loan') ? { accounts: [housingLoan] } : {}) })
const rent = (): Entry => due(entryOf('Rent', 1500, DAY))
const internet = (over: Partial<FullBudgetEntry> = {}) => entryOf('Internet', 1500, DAY, { kind: 'bill', account_id: CARD, ...over })
const submit = (page: Page): Locator => page.getByTestId('mark-paid-submit')
const paySubmit = (page: Page): Locator => page.getByTestId('card-pay-submit')

interface Payment {
  name: string
  books: () => Books
  row: string
  /** Where Plans lists it, and its button there and on Home. */
  tab?: DueFilter
  plans?: string
  home?: string
  /** A fixed bill, whose Mark paid records it at once: this opens its form (STU-1020). */
  choice?: 'Change amount or account'
  /** What is typed in the form first. */
  fill?: (page: Page) => Promise<void>
  press?: (page: Page) => Locator
  body: Record<string, unknown>
}
const wire = (day: string): string => `${day}T00:00:00Z`
const CHANGE = 'Change amount or account'
const upcoming = { tab: 'upcoming', plans: 'upcoming-mark-paid' } as const
const PAYMENTS: Payment[] = [
  { name: 'Mark paid', books: () => books([rent()]), row: 'Rent', choice: CHANGE, body: { occurrence_date: wire(DAY), confirmed_due_date: DAY, confirmed_amount: 1500 } },
  { name: 'Mark paid with a moved date', books: () => books([due(entryOf('Gym', 800, '2026-03-20'), '2026-03-20', { days: [{ day: '2026-03-20', due: '2026-03-25' }] })]), row: 'Gym', ...upcoming, body: { occurrence_date: wire('2026-03-20'), confirmed_due_date: '2026-03-25', confirmed_amount: 800 } },
  { name: 'Mark paid in dollars', books: () => books([due(entryOf('Domain', 25, '2026-03-20', { currency: 'USD' }), '2026-03-20')]), row: 'Domain', ...upcoming, fill: (page) => page.getByTestId('mark-paid-amount').fill('1450'), body: { amount: 1450, confirmed_amount: 25 } },
  { name: 'Mark paid of missed dates', books: () => books([{ ...rent(), days: [{ day: '2026-02-10' }, { day: DAY }], missed: true }]), row: 'Rent', body: { occurrence_date: wire('2026-02-10'), confirmed_due_date: '2026-02-10', confirmed_amount: 1500 } },
  { name: 'Mark received', books: () => books([due(entryOf('Side gig', 5000, '2026-03-20', { entry_type: 'income', kind: null }), '2026-03-20')]), row: 'Side gig', tab: 'upcoming', plans: 'upcoming-mark-received', home: 'due-mark-received', body: { amount: 5000, confirmed_due_date: '2026-03-20', confirmed_amount: 5000 } },
  { name: 'Charged', books: () => books([due(internet())]), row: 'Internet', plans: 'due-charged', home: 'due-charged', press: (page) => page.getByTestId('mark-paid-charged'), body: { occurrence_date: wire(DAY), is_posted: false } },
  { name: 'Posted', books: () => books([due(internet())]), row: 'Internet', plans: 'due-posted', home: 'due-posted', body: { occurrence_date: wire(DAY), amount: 1500, confirmed_due_date: DAY, confirmed_amount: 1500 } },
  { name: 'Posted at another amount', books: () => books([due(internet())]), row: 'Internet', plans: 'due-posted', home: 'due-posted', fill: (page) => page.getByTestId('mark-paid-amount').fill('1622.40'), body: { amount: 1622.4, confirmed_amount: 1500 } },
  { name: 'Mark paid into a loan', books: () => books([due(entryOf('Home loan payment', 9850, DAY, { transfer_to_account_id: LOAN, kind: null }))], [loan()]), row: 'Home loan payment', body: { confirmed_amount: 9850, due_marker: 'loan-1' } },
  { name: 'Mark paid into a card', books: () => books([due(entryOf('Card autopay', 2000, '2026-03-20', { transfer_to_account_id: CARD, kind: null }), '2026-03-20')], [statement()]), row: 'Card autopay', ...upcoming, body: { confirmed_amount: 2000, due_marker: 'card-1' } },
  { name: 'Pay', books: () => books([], [statement()]), row: STATEMENT, plans: 'due-pay', home: 'due-pay', press: paySubmit, body: { amount: 4200, from_account_id: 11, payment_date: TODAY, due_marker: 'card-1' } },
]
const [PLANS, HOME] = ['Plans', 'Home'] as const
const PLACES = [PLANS, HOME] as const

/** Opens the payment's form from its row on Plans, or on Home, over books of its own. */
async function openPayment(page: Page, where: (typeof PLACES)[number], c: Payment, made: Books): Promise<PayServer | HomeServer> {
  const own = structuredClone(made)
  const server = where === PLANS ? await payServer(page, own) : await homeServer(page, own)
  if (where === PLANS) {
    await page.goto(DUE_URL)
    await expandDue(page)
    await filterDue(page, c.tab ?? 'due')
  } else await page.goto('/')
  await page.waitForLoadState('networkidle')
  const list = where === PLANS ? page.getByTestId(`due-panel-${c.tab ?? 'due'}`) : panel(page)
  const pressed = list.getByTestId('due-row').filter({ has: page.getByTestId('due-name').getByText(c.row, { exact: true }) })
  await (c.choice ? chooseFromRow(pressed, c.choice) : pressRowAction(pressed, (where === PLANS ? c.plans : c.home) ?? 'due-mark-paid'))
  await expect((c.press ?? submit)(page)).toBeEnabled()
  await page.waitForLoadState('networkidle')
  return server
}
const formText = async (page: Page): Promise<string> => (await page.getByRole('dialog').innerText()).replace(/\s+/g, ' ')
const formValues = (page: Page): Promise<string[]> => page.getByRole('dialog').locator(`input, ${FIELD}`).evaluateAll((all) => all.map((el) => el.getAttribute('data-value') ?? (el as HTMLInputElement).value))

for (const c of PAYMENTS)
  test(`pays from Home: ${c.name} asks and sends what it does on Plans`, async ({ page }) => {
    const made = c.books()
    const seen: unknown[] = []
    for (const where of PLACES) {
      const server = await openPayment(page, where, c, made)
      const form = [await formText(page), await formValues(page)]
      await c.fill?.(page)
      expect(server.tries, `${where}: nothing is sent before the form's own button`).toEqual([])
      await (c.press ?? submit)(page).click()
      await expect.poll(() => server.tries.length).toBe(1)
      await expect(page.getByRole('dialog')).toHaveCount(0)
      await expect(saveToast(page)).toContainText('Saved')
      const { method, path, body, key } = server.tries[0]
      expect(key, `${where}: a key to tell a second try by`).toBeTruthy()
      expect(body).toMatchObject(c.body)
      expect(server.recorded).toHaveLength(1)
      seen.push({ form, method, path, body, recorded: server.recorded, toast: await saveToast(page).innerText() })
    }
    expect(seen[1]).toEqual(seen[0])
  })

const REFUSALS: { name: string; of: Payment; change: (server: PayServer) => void; says: string }[] = [
  { name: 'a changed marker', of: PAYMENTS[8], change: ({ books: b }) => void (b.debts[0].marker = 'loan-2'), says: DUE_CHANGED },
  { name: 'a changed amount', of: PAYMENTS[0], change: ({ books: b }) => void (b.entries[0].entry.amount = 1700), says: DUE_CHANGED },
  { name: 'a card that owes less', of: PAYMENTS[10], change: ({ books: b }) => Object.assign(b.debts[0], { marker: 'card-2', items: [{ due_date: '2026-03-13', amount: 900 }] }), says: DUE_CHANGED },
  { name: 'a refusal', of: PAYMENTS[0], change: (server) => void (server.reply = 'refused'), says: 'Made-up refusal' },
]
for (const c of REFUSALS)
  test(`pays from Home: ${c.name} reads as on Plans, and Edit opens it there`, async ({ page }) => {
    const made = c.of.books()
    const seen: string[][] = []
    for (const where of PLACES) {
      const server = await openPayment(page, where, c.of, made)
      c.change(server)
      await (c.of.press ?? submit)(page).click()
      const failed = saveToast(page).filter({ hasText: 'Not saved' })
      await expect(failed).toContainText(c.says)
      expect(server.recorded).toEqual([])
      const toast = await failed.innerText()
      await failed.getByTestId('save-toast-edit').click()
      await expect(page.getByRole('dialog')).toBeVisible()
      await expect(page).toHaveURL(/\/allocations\?tab=recurring$/)
      await expect(page.getByRole('dialog').getByText('Loading')).toHaveCount(0)
      await expect(page.getByTestId('mark-paid-date').or(page.getByTestId('card-pay-amount'))).toBeVisible()
      seen.push([toast, await formText(page)])
    }
    expect(seen[1]).toEqual(seen[0])
  })

// ─── AC9: the word and the pulse ─────────────────────────────────────────────────────────────────

const mainOf = (page: Page, name: string): Locator => row(page, name).locator('[data-due-main]')
const pulses = async (page: Page): Promise<string[]> => (await moved(page)).flatMap((m) => (m.what === 'move' && (m.piece === 'check' || m.piece === 'button') ? [`${m.piece} ${m.ms}ms`] : []))
/** The next frame, by the page's clock: what was read is drawn with it. */
const FRAME = 20

/** Opens Home with a clock to stop, everything that is said and moves on record, and the snapshot's reads counted. */
async function openToPay(page: Page, made: Books): Promise<HomeServer> {
  await recordMotion(page)
  await recordWords(page)
  await page.addInitScript(() => {
    const counted = window as unknown as { __read: number }
    counted.__read = 0
    const { fetch } = window
    window.fetch = async (...asked) => {
      const answer = await fetch(...asked)
      if (new URL(answer.url).pathname.endsWith('/dashboard/snapshot')) void answer.clone().text().then(() => (counted.__read += 1))
      return answer
    }
  })
  const server = await homeServer(page, made)
  await page.clock.install({ time: HOUSEHOLD_NOW })
  await page.goto('/')
  await expect(rows(page).first()).toBeVisible()
  await page.waitForLoadState('networkidle')
  return server
}
/** Stops the clock and presses `button` in the open form, the reply held. What it returns lets that go. */
async function pressHeld(page: Page, server: HomeServer, button: Locator, reply: PayServer['reply'] = 'saved'): Promise<() => Promise<void>> {
  await expect(button).toBeEnabled()
  await page.waitForLoadState('networkidle')
  await stopClock(page)
  await words(page)
  await pulses(page)
  server.reply = reply
  const answer = server.hold()
  const tries = server.tries.length
  await button.click()
  await expect.poll(() => server.tries.length).toBe(tries + 1)
  await expect(page.getByRole('dialog')).toHaveCount(0)
  return answer
}
/** Waits until the snapshot has been read again and is on the page, but for what waits longer than that frame. */
async function snapshotRead(page: Page, server: HomeServer, before: number): Promise<void> {
  await expect.poll(server.snapshotReads).toBeGreaterThan(before)
  await expect.poll(async () => server.snapshotReads() - (await page.evaluate(() => (window as unknown as { __read: number }).__read))).toBe(0)
  await page.clock.runFor(FRAME)
}
/** Up to a millisecond before the pulse's 480 are over, after `snapshotRead`. */
const almost = (page: Page): Promise<void> => page.clock.runFor(479 - FRAME)
const toastState = (page: Page): Locator => saveToast(page).getByTestId('save-toast-state')

/** Each button, and what the row says once it has recorded something. */
const SAID: { of: Payment; says: string }[] = [
  { of: PAYMENTS[0], says: 'Paid' },
  { of: PAYMENTS[4], says: 'Received' },
  { of: PAYMENTS[5], says: 'Charged' },
  { of: PAYMENTS[6], says: 'Posted' },
  { of: PAYMENTS[10], says: 'Paid' },
]
for (const { of, says } of SAID)
  test(`paid pulse on Home: ${of.name} says ${says}`, async ({ page }) => {
    const server = await openToPay(page, books([...of.books().entries, due(entryOf('Water', 700, '2026-03-18'), '2026-03-18')], of.books().debts))
    const button = mainOf(page, of.row)
    await (of.choice ? chooseFromRow(row(page, of.row), of.choice) : pressRowAction(row(page, of.row), of.home ?? 'due-mark-paid'))
    const answer = await pressHeld(page, server, (of.press ?? submit)(page))
    await expect(button).toHaveAccessibleName('Saving…')
    // From the details it is the name that was pressed, which takes no press now, and from the menu it is More.
    if (says !== 'Posted' && of.choice === undefined) await expect(button).toBeFocused()
    await page.clock.runFor(5_000)
    expect(await pulses(page), 'nothing before the reply').toEqual([])
    await expect(page.locator('body')).not.toContainText(new RegExp(`\\b(${says}|Saved)\\b`))
    await expect(row(page, of.row).locator('button[data-row-title]'), 'the row takes no press').toHaveCount(0)

    const reads = server.snapshotReads()
    // A charge that waits for its card is off the list as well.
    if (says === 'Charged') server.books.entries[0].days[0].paid = true
    await answer()
    await expect(button).toHaveAccessibleName(says)
    await expect(button.locator('[data-icon="check"]')).toBeVisible()
    await snapshotRead(page, server, reads)
    expect(await pulses(page), 'one, on the row').toEqual(['button 480ms'])
    await almost(page)
    await expect(button).toHaveAccessibleName(says)
    await page.clock.runFor(1)
    await expect(row(page, of.row)).toHaveCount(0)
    await expect(row(page, 'Water')).toHaveCount(1)
    await page.clock.runFor(10_000)
    expect(await pulses(page)).toEqual([])
    expect(server.recorded).toHaveLength(1)
  })

/** Seven bills, so that the last two stand under "more". */
const seven = (over: Partial<FullBudgetEntry> = {}): Books => books(Array.from({ length: 7 }, (_, i) => due(entryOf(`Bill ${i + 1}`, 100 + i, `2026-03-${13 + i}`, over), `2026-03-${13 + i}`)))
/** The same, but for their amounts, which vary: Mark paid opens the form (STU-1020). */
const sevenVarying = (): Books => seven({ billing_kind: 'bill' })

/** What takes the row off the screen while its payment is on its way. */
const AWAY: { name: string; leave: (page: Page) => Promise<void> }[] = [
  { name: 'a row that Show fewer has put away', leave: (page) => more(page).click() },
  { name: 'from another page', leave: (page) => page.locator('nav').getByRole('link', { name: 'Accounts', exact: true }).filter({ visible: true }).first().click() },
]
for (const c of AWAY)
  test(`paid pulse on Home: ${c.name}`, async ({ page }) => {
    const server = await openToPay(page, seven())
    await more(page).click()
    await chooseFromRow(row(page, 'Bill 7'), CHANGE)
    const answer = await pressHeld(page, server, submit(page))
    await expect(mainOf(page, 'Bill 7')).toHaveAccessibleName('Saving…')
    await c.leave(page)
    await page.clock.runFor(1_000)
    await expect(row(page, 'Bill 7')).toHaveCount(0)
    await pulses(page)
    await answer()
    await expect(toastState(page)).toHaveText('Saved')
    expect(await pulses(page), 'one, on the toast').toEqual(['check 480ms'])
  })

test('paid pulse on Home: the word stays, and nothing else is paid, until the list has been read again', async ({ page }) => {
  const server = await openToPay(page, seven())
  await chooseFromRow(row(page, 'Bill 2'), CHANGE)
  const answer = await pressHeld(page, server, submit(page))
  let [asked, release] = [0, (): void => undefined]
  const held = new Promise<void>((resolve) => (release = resolve))
  await page.route(isRead('/dashboard/snapshot'), async (route) => {
    asked += 1
    await held
    return route.fallback()
  })
  await answer()
  await expect.poll(() => asked).toBe(1)
  await page.clock.runFor(5_000)
  await expect(mainOf(page, 'Bill 2')).toHaveAccessibleName('Paid')
  for (const other of ['Bill 1', 'Bill 3', 'Bill 5']) await expect(mainOf(page, other), other).toBeDisabled()
  const reads = server.snapshotReads()
  release()
  await snapshotRead(page, server, reads)
  await expect(row(page, 'Bill 2')).toHaveCount(0)
  await expect(mainOf(page, 'Bill 3')).toBeEnabled()
})

test('paid pulse on Home: another date than the row stands for is said on the message', async ({ page }) => {
  // A later date than the one its row is for, while an older one is missed.
  const server = await openToPay(page, books([{ ...rent(), days: [{ day: '2026-02-10' }, { day: '2026-04-20' }], missed: true }]))
  await pressRowAction(row(page, 'Rent'), 'due-mark-paid')
  await chooseIn(page.getByTestId('mark-paid-occurrence'), '2026-04-20')
  const answer = await pressHeld(page, server, submit(page))
  const reads = server.snapshotReads()
  await answer()
  await expect(toastState(page)).toHaveText('Saved')
  await snapshotRead(page, server, reads)
  await expect(row(page, 'Rent').getByTestId('due-missed-text')).toHaveText('1 missed since Feb 10th, 2026')
  await expect(mainOf(page, 'Rent')).toHaveAccessibleName(said(page, 'Mark paid', 'Rent'))
  expect(await pulses(page)).toEqual(['check 480ms'])
})

for (const [how, reply, state] of [['a refusal', 'refused', 'Not saved'], ['no answer', 'dropped', 'Not confirmed']] as const)
  test(`paid pulse on Home: ${how} has none`, async ({ page }) => {
    const server = await openToPay(page, books([rent()]))
    await chooseFromRow(row(page, 'Rent'), CHANGE)
    const answer = await pressHeld(page, server, submit(page), reply)
    await answer()
    await expect(toastState(page)).toHaveText(state)
    await expect(mainOf(page, 'Rent')).toHaveAccessibleName(said(page, 'Mark paid', 'Rent'))
    await page.clock.runFor(2_000)
    expect(await pulses(page)).toEqual([])
    expect(server.recorded).toEqual([])
  })

test('paid pulse on Home: Already paid is said in the same place for as long, without one', async ({ page }) => {
  const server = await openToPay(page, books([rent()]))
  await chooseFromRow(row(page, 'Rent'), CHANGE)
  await expect(submit(page)).toBeEnabled()
  await page.waitForLoadState('networkidle')
  server.books.entries[0].days[0].paid = true
  const answer = await pressHeld(page, server, submit(page))
  const reads = server.snapshotReads()
  await answer()
  await expect(mainOf(page, 'Rent')).toHaveAccessibleName('Already paid')
  await snapshotRead(page, server, reads)
  await almost(page)
  await expect(mainOf(page, 'Rent')).toHaveAccessibleName('Already paid')
  await page.clock.runFor(1)
  await expect(mainOf(page, 'Rent')).toHaveCount(0)
  expect(await pulses(page)).toEqual([])
  expect(server.recorded).toEqual([])
})

test('paid pulse on Home: animations off keep the words and move nothing', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('studiosc-animations', 'off'))
  const server = await openToPay(page, books([rent()]))
  await chooseFromRow(row(page, 'Rent'), CHANGE)
  const answer = await pressHeld(page, server, submit(page))
  const reads = server.snapshotReads()
  await answer()
  await snapshotRead(page, server, reads)
  await expect(row(page, 'Rent')).toHaveCount(0)
  await expect(toastState(page)).toHaveText('Saved')
  expect((await moved(page)).filter((m) => m.what === 'move' || m.ms > 1)).toEqual([])
})

test('paid pulse on Home: a press waits for the forms, says so once, and a file that fails says that', async ({ page }) => {
  await homeServer(page, sevenVarying())
  await page.goto('/')
  await expect(rows(page)).toHaveCount(5)
  await page.waitForLoadState('networkidle')
  // The forms are a file of their own, asked for when the list is touched. Nothing has asked for it yet.
  let release = (): void => undefined
  const held = new Promise<void>((resolve) => (release = resolve))
  let asked = 0
  let fails = true
  await page.route(/\/assets\/HomeDueWindows-[^/]*\.js/, async (route) => {
    asked += 1
    if (fails) return route.abort('connectionreset')
    await held
    return route.fallback()
  })
  const button = mainOf(page, 'Bill 2')
  await button.click()
  await expect(page.getByTestId('toast')).toContainText('Check your connection')
  await expect(button).toHaveAccessibleName(said(page, 'Mark paid', 'Bill 2'))
  fails = false
  await button.click()
  await expect(button).toHaveAccessibleName('Saving…')
  const once = asked
  await button.click({ force: true })
  expect(asked).toBe(once)
  release()
  await expect(page.getByRole('dialog')).toHaveCount(1)
  await expect(page.getByRole('dialog')).toContainText('Bill 2')
  await expect(button).toHaveAccessibleName(said(page, 'Mark paid', 'Bill 2'))
})

/** Holds the snapshot's reads from now on. What it returns answers them, with the books as they are by then. */
async function holdSnapshot(page: Page): Promise<() => void> {
  let release = (): void => undefined
  const held = new Promise<void>((resolve) => (release = resolve))
  await page.route(isRead('/dashboard/snapshot'), async (route) => {
    await held
    return route.fallback()
  })
  return release
}
/** Someone else pays the first date of the `n`th entry that is still to be paid. */
const paidElsewhere = (server: HomeServer, n: number): void => void (server.books.entries[n - 1].days.find((day) => !day.paid)!.paid = true)
/** Rent with two missed dates in one row, which is for the first of them. */
const missedTwice = (): Books => books([{ ...rent(), days: [{ day: '2026-02-10' }, { day: '2026-02-20' }, { day: '2026-04-20' }], missed: true }])

test('pays from Home: nothing is paid from a list that is being read again', async ({ page }) => {
  const server = await homeServer(page, seven())
  await page.goto('/')
  await expect(mainOf(page, 'Bill 2')).toBeEnabled()
  await page.locator('nav').getByRole('link', { name: 'Accounts', exact: true }).filter({ visible: true }).first().click()
  await expect(panel(page)).toHaveCount(0)
  const answer = await holdSnapshot(page)
  paidElsewhere(server, 2)
  await page.locator('nav').getByRole('link', { name: 'Home', exact: true }).filter({ visible: true }).first().click()
  for (const n of [1, 2, 3, 4, 5]) await expect(mainOf(page, `Bill ${n}`)).toBeDisabled()
  answer()
  await expect(row(page, 'Bill 2')).toHaveCount(0)
  for (const n of [1, 3, 4, 5, 6]) await expect(mainOf(page, `Bill ${n}`)).toBeEnabled()
})

/** Presses on a row that wait for the forms and for the list, which has changed by the time that both are there. */
const WAITING: { name: string; made?: () => Books; row?: string; choice?: 'Change amount or account' | 'Change date'; change: (server: HomeServer) => void; opens?: string; offers: string | null }[] = [
  { name: 'opens when both are there', made: sevenVarying, change: (server) => paidElsewhere(server, 3), opens: 'Mark Bill 2 as paid', offers: 'Mark paid' },
  { name: 'opens nothing once its row has gone', change: (server) => paidElsewhere(server, 2), offers: null },
  { name: 'opens nothing once its row may not be paid', change: ({ books: b }) => void (b.entries[1].readOnly = true), offers: null },
  { name: 'opens nothing once its row is for another date', made: missedTwice, row: 'Rent', change: (server) => paidElsewhere(server, 1), offers: 'Mark paid' },
  { name: 'opens nothing once the card has nothing to clear', made: () => books([], [statement()]), row: STATEMENT, change: ({ books: b }) => void (b.debts[0].cleared = true), offers: null },
  { name: 'Change amount or account opens when both are there', choice: 'Change amount or account', change: (server) => paidElsewhere(server, 3), opens: 'Mark Bill 2 as paid', offers: 'Mark paid' },
  { name: 'Change amount or account opens nothing once its row may not be paid', choice: 'Change amount or account', change: ({ books: b }) => void (b.entries[1].readOnly = true), offers: null },
  { name: 'Change amount or account opens nothing once its row is for another date', made: missedTwice, row: 'Rent', choice: 'Change amount or account', change: (server) => paidElsewhere(server, 1), offers: 'Mark paid' },
  { name: 'Change date opens when both are there', choice: 'Change date', change: (server) => paidElsewhere(server, 3), opens: 'Change date', offers: 'Mark paid' },
  { name: 'Change date opens nothing once its row may not be paid', choice: 'Change date', change: ({ books: b }) => void (b.entries[1].readOnly = true), offers: null },
  { name: 'Change date opens nothing once its row is for another date', made: missedTwice, row: 'Rent', choice: 'Change date', change: (server) => paidElsewhere(server, 1), offers: 'Mark paid' },
]
for (const c of WAITING)
  test(`pays from Home: a press that waits for its form and the list ${c.name}`, async ({ page }) => {
    test.skip(c.choice !== undefined && onPhone(page), 'a phone has these in the details')
    const server = await homeServer(page, (c.made ?? seven)())
    let release = (): void => undefined
    const file = new Promise<void>((resolve) => (release = resolve))
    let url = ''
    await page.route(/\/assets\/HomeDueWindows-[^/]*\.js/, async (route) => {
      url = route.request().url()
      await file
      return route.fallback()
    })
    await page.goto('/')
    // The rows of all tags have been here before, so they show again at once while they are read.
    const pressed = row(page, c.row ?? 'Bill 2')
    const button = pressed.locator('[data-due-main]')
    await expect(button).toBeEnabled()
    await pickTag(page, 'Household')
    await expect(button).toBeEnabled()
    await (c.choice ? chooseFromRow(pressed, c.choice) : button.click())
    // Mark paid may record the payment without a form.
    const waits = c.choice === undefined && c.row !== STATEMENT ? 'Saving…' : 'Opening…'
    await expect(button).toHaveAccessibleName(waits)
    const answer = await holdSnapshot(page)
    const reads = server.snapshotReads()
    // By the chip: a window that opens would end the wait.
    await tagChip(page).click()
    if (c.row === undefined) await expect(mainOf(page, 'Bill 3')).toBeDisabled()
    // The form is there now, and the list is not.
    release()
    await page.evaluate(async (from) => {
      await import(from)
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))
    }, url)
    await expect(button).toHaveAccessibleName(waits)
    await expect(page.getByRole('dialog')).toHaveCount(0)
    c.change(server)
    answer()
    await expect.poll(server.snapshotReads).toBeGreaterThan(reads)
    // The row, if it is still there, shows what it can do now.
    if (c.offers === null) await expect(button).toHaveCount(0)
    else if (c.opens === undefined) await expect(button).toBeEnabled()
    await expect(panel(page)).toBeVisible()
    expect(server.tries, 'nothing is recorded').toEqual([])
    if (c.opens === undefined) return expect(page.getByRole('dialog')).toHaveCount(0)
    await expect(page.getByRole('dialog', { name: c.opens })).toBeVisible()
    await expect(button).toHaveAccessibleName(said(page, c.offers!, c.row ?? 'Bill 2'))
  })

test('pays from Home: no answer, and Retry sends the same once more', async ({ page }) => {
  const c = PAYMENTS.find(({ name }) => name === 'Posted at another amount')!
  const server = await openPayment(page, HOME, c, c.books())
  await c.fill!(page)
  server.reply = 'dropped'
  await submit(page).click()
  await expect(saveToast(page)).toContainText('Not confirmed')
  expect(server.recorded).toEqual([])
  server.reply = 'saved'
  await saveToast(page).getByTestId('save-toast-retry').click()
  await expect(saveToast(page)).toContainText('Saved')
  await expect(row(page, c.row)).toHaveCount(0)
  const sent = server.tries.map(({ method, path, body, key }) => ({ method, path, body, key }))
  expect(sent).toHaveLength(2)
  expect(sent[0].key).toBeTruthy()
  expect(sent[0].body).toMatchObject(c.body)
  expect(sent[1]).toEqual(sent[0])
  expect(server.recorded).toEqual([{ what: c.row, amount: 1622.4 }])
})

// ─── AC10: the details, and who may do what ──────────────────────────────────────────────────────

const factsIn = (page: Page): Promise<Record<string, string>> =>
  details(page).locator('[data-fact]').evaluateAll((all) => Object.fromEntries(all.map((el) => [(el as HTMLElement).dataset.fact!, el.querySelector('dd')!.innerText.replace(/\s+/g, ' ').trim()])))
const buttonsIn = (page: Page): Promise<string[]> => details(page).getByTestId('due-details-actions').getByRole('button').allInnerTexts()
const BPI = { Account: PAYROLL }

/** Every choice in the open details, and whether it can be pressed. */
const choicesIn = (page: Page): Promise<Record<string, boolean>> =>
  details(page).getByTestId('due-details-actions').getByRole('button').evaluateAll((all) => Object.fromEntries(all.map((el) => [(el as HTMLElement).innerText, !(el as HTMLButtonElement).disabled])))
const [ON, OFF] = [true, false] as const
const PAYS = { 'Mark paid': ON, 'Change amount or account': ON, 'Change date': ON }
const EDITS = { 'Edit recurring entry': ON }

/** What comes with the next read of the list while a row's details are open. */
const WHILE_OPEN: { name: string; made: () => Books; row: string; change: (server: HomeServer) => void; gone?: true; due: string; choices: Record<string, boolean> }[] = [
  { name: 'another row has gone', made: seven, row: 'Bill 2', change: (server) => paidElsewhere(server, 3), due: 'Mar 14th, 2026', choices: { ...PAYS, ...EDITS } },
  { name: 'the row has gone', made: seven, row: 'Bill 2', change: (server) => paidElsewhere(server, 2), gone: true, due: 'Mar 14th, 2026', choices: { 'Mark paid': OFF, 'Change amount or account': OFF, 'Change date': OFF, ...EDITS } },
  { name: 'the row may not be paid', made: seven, row: 'Bill 2', change: ({ books: b }) => void (b.entries[1].readOnly = true), due: 'Mar 14th, 2026', choices: EDITS },
  { name: 'the row is for another date', made: missedTwice, row: 'Rent', change: (server) => paidElsewhere(server, 1), due: 'Feb 20th, 2026', choices: { ...PAYS, ...EDITS } },
  { name: 'the card has been paid', made: () => books([rent()], [statement()]), row: STATEMENT, change: ({ books: b }) => void (b.debts[0].items = []), gone: true, due: 'Mar 13th, 2026', choices: { Pay: OFF, 'View account': ON } },
  { name: 'the card has nothing to clear', made: () => books([rent()], [statement()]), row: STATEMENT, change: ({ books: b }) => void (b.debts[0].cleared = true), due: 'Mar 13th, 2026', choices: { 'View account': ON } },
]
for (const c of WHILE_OPEN)
  test(`details on Home: open while the list is read again, and ${c.name}`, async ({ page }) => {
    const server = await homeServer(page, c.made())
    await page.goto('/')
    await expect(row(page, c.row).locator('[data-due-main]')).toBeEnabled()
    await page.locator('nav').getByRole('link', { name: 'Accounts', exact: true }).filter({ visible: true }).first().click()
    await expect(panel(page)).toHaveCount(0)
    const answer = await holdSnapshot(page)
    await page.locator('nav').getByRole('link', { name: 'Home', exact: true }).filter({ visible: true }).first().click()
    await openDetails(row(page, c.row))
    await expect(page.getByTestId('due-details-rest-loading')).toHaveCount(0)
    const before = await choicesIn(page)
    for (const name of ['Mark paid', 'Change amount or account', 'Change date', 'Pay']) expect(before[name] ?? OFF, `${name}, while it is read`).toBe(OFF)
    c.change(server)
    answer()
    await expect(row(page, c.row)).toHaveCount(c.gone ? 0 : 1)
    // Another row can be paid again, so the list is there.
    await expect(mainOf(page, c.made === seven ? 'Bill 1' : 'Rent')).toBeEnabled()
    expect(await choicesIn(page)).toEqual(c.choices)
    // What it says stays to be read, and is the row's as it is now.
    await expect(details(page).getByTestId('due-details-title')).toHaveText(c.row)
    expect((await factsIn(page)).Due).toBe(c.due)
    if (c.due === 'Feb 20th, 2026') {
      await actionInside(page, 'due-mark-paid').click()
      await endDoublePress(page)
      await submit(page).click()
      await expect.poll(() => server.tries.map((t) => t.body)).toMatchObject([{ occurrence_date: wire('2026-02-20'), confirmed_due_date: '2026-02-20' }])
      return
    }
    await page.keyboard.press('Escape')
    await expect(details(page)).toHaveCount(0)
    expect(server.tries).toEqual([])
  })

for (const gone of [true, false])
  test(`details on Home: a review that is open while the list is read again ${gone ? 'pays nothing once its row has gone' : 'pays its row that is still there'}`, async ({ page }) => {
    const plan = reviewPlanEntry
    const [listed, other] = [missedOf(plan, '2026-02-20', 1, { auto_post: 'unreviewed', can_review: true }), entryOf('Rent', 1500, '2026-03-13')]
    const parts: DueParts = { payables: [payableOf('Rent', other.id, '2026-03-13', 1500)], missed: [listed] }
    const data = { ...homeWith(parts, household), entries: [plan, other] }
    await openHome(page, data)
    await addRoutes(page, [...installmentReviewRoutes(), snapshotRoute(() => parts, data)])
    await page.locator('nav').getByRole('link', { name: 'Accounts', exact: true }).filter({ visible: true }).first().click()
    await expect(panel(page)).toHaveCount(0)
    const answer = await holdSnapshot(page)
    await page.locator('nav').getByRole('link', { name: 'Home', exact: true }).filter({ visible: true }).first().click()
    await openDetails(row(page, plan.name))
    await actionInside(page, 'edit-entry').waitFor()
    await actionInside(page, 'due-review').click()
    await expect(page.getByTestId('installment-review-submit')).toBeVisible()
    const pays = ['due-charged', 'due-posted', 'change-amount', 'change-date']
    for (const id of pays) await expect(actionInside(page, id), `${id}, while the list is read`).toBeDisabled()
    if (gone) parts.missed = []
    answer()
    await expect(row(page, plan.name)).toHaveCount(gone ? 0 : 1)
    await expect(mainOf(page, 'Rent')).toBeEnabled()
    for (const id of pays) await expect(actionInside(page, id), id).toBeEnabled({ enabled: !gone })
    await expect(actionInside(page, 'edit-entry')).toBeEnabled()
  })

/** Every row whose details open: what they say, and offer, once the recurring entry has been read. */
const DETAILS: { row: string; when: string; notes?: string; tip?: string; facts: Record<string, string>; buttons: string[] }[] = [
  { row: 'Maynilad water', when: '10 days overdue', notes: '2 missed since Mar 2nd, 2026', facts: { Amount: '₱720.00 for each date', Due: 'Mar 2nd, 2026', Kind: 'Bill', Repeats: 'Weekly · Monday', ...BPI, Category: 'Utilities', 'Settled by': 'Manual', 'Fixed or estimate': 'Fixed', Tags: 'Household' }, buttons: ['Mark paid', 'Change amount or account', 'Change date', 'Edit recurring entry'] },
  { row: 'Meralco', when: '1 day overdue', notes: 'moved from Mar 10', facts: { Amount: '₱4,600.00', Due: 'Mar 11th, 2026 (moved from Mar 10th, 2026)', Kind: 'Bill', Repeats: 'Monthly', ...BPI, Category: 'Utilities', 'Settled by': 'Manual', 'Fixed or estimate': 'Fixed', Tags: 'Household' }, buttons: ['Mark paid', 'Change amount or account', 'Change date', 'Edit recurring entry'] },
  { row: 'Rent', when: 'Due tomorrow', facts: { Amount: '₱22,000.00', Due: 'Mar 13th, 2026', 'Settled by': 'Auto-pay' }, buttons: ['Mark paid', 'Change amount or account', 'Change date', 'Edit recurring entry'] },
  { row: 'Payroll', when: 'In 3 days', facts: { Amount: '+₱41,250.00', Due: 'Mar 15th, 2026', Kind: 'Income', Repeats: 'Monthly', ...BPI }, buttons: ['Mark received', 'Change amount or account', 'Change date', 'Edit recurring entry'] },
  { row: 'Pag-IBIG housing loan', when: 'In 5 days', facts: { Amount: '₱9,850.00', Due: 'Mar 17th, 2026', Kind: 'Loan payment', ...BPI, 'Settled by': 'Manual' }, buttons: ['View account'] },
  { row: 'GCash top-up', when: 'In 6 days', notes: 'Overflow: Metrobank Savings', facts: { Amount: '₱1,500.00', Kind: 'Transfer', Overflow: 'Metrobank Savings' }, buttons: ['Mark paid', 'Change amount or account', 'Change date', 'Edit recurring entry'] },
  { row: 'Cloud backup', when: 'In 8 days', tip: 'Estimated at 58 per USD, rate for 2026-03-11', facts: { Amount: '≈ PHP 4,640.00 (USD 80.00)', Due: 'Mar 20th, 2026' }, buttons: ['Mark paid', 'Change amount or account', 'Change date', 'Edit recurring entry'] },
]

test('details on Home: every kind says all that is known, and offers what may be done', async ({ page }) => {
  const api = await openHome(page)
  await more(page).click()
  for (const c of DETAILS) {
    const entry = homeDue.entries.find((e) => e.view !== 'limited' && e.name === c.row)
    const path = `/budget-entries/${entry?.id}`
    // One read for each opening.
    for (const opening of entry === undefined ? [1] : [1, 2]) {
      const before = api.count('GET', path)
      const shown = await openDetails(row(page, c.row))
      await expect(page.getByTestId('due-details-rest-loading')).toHaveCount(0)
      await expect(shown.getByTestId('due-details-title')).toHaveText(c.row)
      await expect(shown).toContainText(c.when)
      if (c.notes) expect((await shown.getByTestId('due-notes').innerText()).replace(/\s+/g, ' ')).toBe(c.notes)
      if (c.tip) await expect(shown).toContainText(c.tip)
      expect(await factsIn(page), c.row).toMatchObject(c.facts)
      expect(await buttonsIn(page), c.row).toEqual(c.buttons)
      await page.keyboard.press('Escape')
      await expect(details(page)).toHaveCount(0)
      expect(api.count('GET', path) - before, `${c.row}, opening ${opening}`).toBe(entry === undefined ? 0 : 1)
    }
  }
  // Two statements of one card: the one that is due now can be paid, the later one can't.
  for (const [nth, buttons, notes] of [[0, ['Pay', 'View account'], 'includes 1 earlier statement'], [1, ['View account'], '']] as const) {
    await row(page, STATEMENT).nth(nth).getByTestId('due-name').click()
    expect(await factsIn(page)).toEqual({ Amount: nth === 0 ? '₱4,200.30' : '₱3,184.50', Due: nth === 0 ? 'Mar 9th, 2026' : 'Apr 10th, 2026', Kind: 'Card statement', ...BPI })
    await expect(details(page)).toContainText(notes)
    expect(await buttonsIn(page)).toEqual(buttons)
    await page.keyboard.press('Escape')
    await expect(details(page)).toHaveCount(0)
  }
})

for (const [name, id] of [['Pag-IBIG housing loan', LOAN], [STATEMENT, CARD]] as const)
  test(`details on Home: View account opens ${name}`, async ({ page }) => {
    await openHome(page)
    await more(page).click()
    await row(page, name).first().getByTestId('due-name').click()
    await details(page).getByRole('button', { name: 'View account' }).click()
    await expect(page).toHaveURL(new RegExp(`/accounts/${id}$`))
  })

test('details on Home: with the entry on its way or failed they say what the row knows', async ({ page }) => {
  await openHome(page)
  const entry = homeDue.entries.find((e) => e.view !== 'limited' && e.name === 'Meralco')!
  let reads = 0
  let [fails, let_go] = [false, (): void => undefined]
  let held = new Promise<void>((resolve) => (let_go = resolve))
  await page.route((url) => url.pathname === `/api/v1/budget-entries/${entry.id}`, async (route) => {
    reads += 1
    const failed = fails
    await held
    return failed ? route.fulfill({ status: 500, json: { detail: 'Made-up failure' } }) : route.fallback()
  })
  const known = { Amount: '₱4,600.00', Due: 'Mar 11th, 2026 (moved from Mar 10th, 2026)', Kind: 'Bill', Account: PAYROLL, 'Settled by': 'Manual', 'Fixed or estimate': 'Fixed' }
  const may = ['Mark paid', 'Change amount or account', 'Change date']
  await openDetails(row(page, 'Meralco'))
  await expect(page.getByTestId('due-details-rest-loading')).toHaveText('Loading the rest…')
  expect(await factsIn(page)).toEqual(known)
  expect(await buttonsIn(page), 'nothing that needs the entry').toEqual(may)
  let_go()
  await expect(details(page).locator('[data-fact="Category"]')).toContainText('Utilities')
  await expect(page.getByTestId('due-details-rest-loading')).toHaveCount(0)
  await page.keyboard.press('Escape')

  fails = true
  await openDetails(row(page, 'Meralco'))
  const failed = page.getByTestId('due-details-rest-failed')
  await expect(failed).toContainText("Couldn't load the rest")
  expect(await factsIn(page), 'never an earlier opening’s').toEqual(known)
  expect(await buttonsIn(page)).toEqual(may)
  // Pressed twice, it asks once, and stands where it was meanwhile.
  fails = false
  held = new Promise<void>((resolve) => (let_go = resolve))
  const before = reads
  await failed.getByRole('button').click()
  await failed.getByRole('button').click({ force: true })
  await expect.poll(() => reads).toBe(before + 1)
  await expect(failed).toBeVisible()
  let_go()
  await expect(failed).toHaveCount(0)
  expect(await buttonsIn(page)).toEqual([...may, 'Edit recurring entry'])
  expect(reads).toBe(before + 1)
})

test('details on Home: missed dates whose amount only the entry has say none until it is read', async ({ page }) => {
  await openHome(page)
  const water = homeDue.entries.find((e) => e.view !== 'limited' && e.name === 'Maynilad water')!
  let fails = true
  await page.route((url) => url.pathname === `/api/v1/budget-entries/${water.id}`, (route) => (fails ? route.fulfill({ status: 500, json: { detail: 'Made-up failure' } }) : route.fallback()))
  await openDetails(row(page, 'Maynilad water'))
  const failed = page.getByTestId('due-details-rest-failed')
  await expect(failed).toBeVisible()
  expect(Object.keys(await factsIn(page))).toEqual(['Due', 'Kind', 'Account', 'Fixed or estimate'])
  fails = false
  await failed.getByRole('button').click()
  await expect(details(page).locator('[data-fact="Amount"]')).toContainText('₱720.00 for each date')
})

test('details on Home: Edit opens the form here and leaves the address alone', async ({ page }) => {
  await openHome(page)
  await openDetails(row(page, 'Rent'))
  await details(page).getByRole('button', { name: 'Edit recurring entry' }).click()
  const form = page.getByRole('dialog', { name: 'Edit recurring entry' })
  await expect(form.getByRole('textbox').first()).toHaveValue('Rent')
  await expect(details(page)).toHaveCount(0)
  expect(new URL(page.url()).pathname + new URL(page.url()).search).toBe('/')
  await page.keyboard.press('Escape')
  await expect(form).toHaveCount(0)
  await expect(rows(page)).toHaveCount(5)
})

const phonePlan = (over: Partial<FullBudgetEntry> = {}): FullBudgetEntry =>
  entryOf('Phone, 12 months', 1200, '2026-03-14', { kind: 'installment', end_mode: 'after_occurrences', max_occurrences: 10, occurrences_paid: 2, installment_reviewed: true, auto_post_enabled: true, ...over })
const planRow = (entry: FullBudgetEntry, can: boolean) => payableOf(entry.name, entry.id, '2026-03-14', 1200, { kind: 'installment', can_mark_paid: can })
const NOBODY = { can_edit: false, can_delete: false, can_post: false, can_revert: false, can_tag: false }

for (const may of [true, false])
  test(`roles on Home: ${may ? 'whoever may' : 'whoever may not'} edit an entry`, async ({ page }) => {
    const permissions = may ? {} : { permissions: NOBODY }
    const [plan, over, bill] = [phonePlan(permissions), phonePlan({ name: 'Old phone', max_occurrences: 0, occurrences_paid: 12, is_active: false, archived: false, ...permissions }), entryOf('Rent', 22000, '2026-03-13', permissions)]
    const pay = entryOf('Payroll', 41250, '2026-03-15', { entry_type: 'income', kind: null, ...permissions })
    const wallet = entryOf('GCash top-up', 1500, '2026-03-18', { transfer_to_account_id: 13, kind: null, ...permissions })
    const water = entryOf('Maynilad water', 720, '2026-03-02', { cadence: 'weekly', ...permissions })
    const can = { can_mark_paid: may }
    const parts: DueParts = {
      payables: [payableOf('Rent', bill.id, '2026-03-13', 22000, can), planRow(plan, may), planRow(over, may)],
      upcoming_this_month: [upcomingOf('Payroll', pay.id, '2026-03-15', 41250, 'income', can), upcomingOf('GCash top-up', wallet.id, '2026-03-18', 1500, 'transfer', can)],
      missed: [missedOf(water, '2026-03-02', 2, can)],
    }
    await openHome(page, { ...homeWith(parts), entries: [plan, over, bill, pay, wallet, water] })
    await more(page).click()
    await expect(rows(page)).toHaveCount(6)
    const record = ['Change amount or account', 'Change date', 'Edit recurring entry']
    const offers: Record<string, string[]> = { 'Maynilad water': ['Mark paid', ...record], Rent: ['Mark paid', ...record], [plan.name]: ['Charged', 'Posted', ...record, 'Turn off auto-post'], [over.name]: ['Charged', 'Posted', ...record, 'Archive'], Payroll: ['Mark received', ...record], 'GCash top-up': ['Mark paid', ...record] }
    for (const [name, buttons] of Object.entries(offers)) {
      const one = row(page, name)
      await expect(one.locator('[data-due-main]'), name).toHaveCount(may ? 1 : 0)
      await expect(one.getByTestId('due-more'), name).toHaveCount(may && !onPhone(page) ? 1 : 0)
      await openDetails(one)
      await expect(details(page).locator('[data-fact="Repeats"]')).toHaveCount(1)
      expect(await buttonsIn(page), name).toEqual(may ? buttons : [])
      await page.keyboard.press('Escape')
      await expect(details(page)).toHaveCount(0)
    }
  })

test('roles on Home: auto-post off and Archive say so once, and the details go when it is done', async ({ page }) => {
  const [plan, over] = [phonePlan(), phonePlan({ name: 'Old phone', max_occurrences: 0, occurrences_paid: 12, is_active: false, archived: false })]
  await openHome(page, { ...homeWith({ payables: [planRow(plan, true), planRow(over, true)] }), entries: [plan, over] })
  const sent: string[] = []
  let release = (): void => undefined
  await page.route((url) => /\/budget-entries\/\d+\/(auto-post|installment-auto-post|archive)$/.test(url.pathname), async (route) => {
    sent.push(new URL(route.request().url()).pathname.replace('/api/v1', ''))
    await new Promise<void>((resolve) => (release = resolve))
    const entry = sent.length === 1 ? { ...plan, auto_post_enabled: false } : { ...over, archived: true }
    return route.fulfill({ status: 200, json: entry })
  })
  for (const [entry, press, busy] of [[plan, 'Turn off auto-post', 'Saving…'], [over, 'Archive', 'Archiving…']] as const) {
    const before = sent.length
    await openDetails(row(page, entry.name))
    await finishMoves(page)
    // Twice at once, before the button can say anything.
    await details(page).getByRole('button', { name: press }).evaluate((button: HTMLElement) => [button.click(), button.click()])
    const working = details(page).getByRole('button', { name: busy })
    await expect(working).toBeVisible()
    await working.click({ force: true })
    await expect.poll(() => sent.length).toBe(before + 1)
    release()
    await expect(details(page)).toHaveCount(0)
    expect(sent[before]).toContain(`/budget-entries/${entry.id}/`)
  }
  expect(sent).toHaveLength(2)
})

test('roles on Home: what opens nothing takes no press', async ({ page }) => {
  // The household's own bill, seen in full by someone whose cash doesn't pay it.
  const joint = upcomingOf('Joint internet', 8795, '2026-03-14', 1700, 'expense', { household_occurrence: true })
  await openHome(page, dueOnHome({ ...homeParts, upcoming_this_month: [...(homeParts.upcoming_this_month ?? []), joint] }, homeDue))
  await more(page).click()
  await expect(row(page, joint.name).getByTestId('due-notes')).toHaveText('Household bill, not paid from your cash')
  for (const name of ['Expense', 'Loan payment', 'Household bill', joint.name]) {
    const one = row(page, name)
    await expect(one).toHaveCount(1)
    await expect(one.getByRole('button'), name).toHaveCount(0)
    await one.click()
  }
  await expect(page.getByRole('dialog')).toHaveCount(0)
  expect(new URL(page.url()).pathname).toBe('/')
})

// ─── AC21: card charges ──────────────────────────────────────────────────────────────────────────

const charge = (name: string, day: string, amount: number, over: Partial<FullCharge> = {}): FullCharge => ({
  view: 'full', date: day, original_date: null, overdue: false, occurrence_date: day, name, kind: 'bill', plan_kind: null, source: 'budget_entry', source_id: 8800 + name.length, amount, currency: 'PHP', can_mark_paid: true, recurring: false, ...over,
})
const CHARGES: CardCharges[] = [
  {
    account_id: CARD, account_name: CARD_NAME, currency: 'PHP', statement_cycle: true,
    missed: [{ entry_id: 8701, name: 'Netflix Standard', kind: 'subscription', count: 3, due_count: 3, oldest: '2026-01-05', unlinked_count: 2, oldest_unlinked: '2026-02-05', pending_transaction_ids: [], can_mark_paid: true }],
    charges: [
      charge('Globe Postpaid', TODAY, 1499, { overdue: true, original_date: '2026-03-08', occurrence_date: '2026-03-08' }),
      charge('Spotify Duo', '2026-03-20', 239, { kind: 'subscription', occurrence_date: '2026-03-18' }),
      charge('iCloud', '2026-03-22', 580, { kind: 'subscription', estimated: true, original_amount: 10, original_currency: 'USD', rate: 58, rate_as_of: '2026-03-11' }),
      { ...limitedOf('shared-9', 'Expense', '2026-03-25', 900) },
    ],
    credit: {
      account_id: CARD, currency: 'PHP', limit: 60000, as_of: TODAY, available_now: 100, available_with_planned: 100, planned_by: null, complete: false, uncounted_shared: 0, unknown_count: 1,
      opening: { balance_owed: 59900, pending_total: 0, installment_hold: 2500, missed_total: 0 }, planned_charges_total: 0, missed: [], planned_payments: [], fx: [], fx_buffer_pct: 0,
      checks: [{ source: 'budget_entry', source_id: 8811, date: '2026-03-18', occurrence_date: '2026-03-18', kind: 'subscription', amount: 239, available_after: -139, available_after_without_planned: -139, status: 'at_risk', relies_on_planned: null }],
    },
  },
  { account_id: 16, account_name: 'BDO ShopMore', currency: 'PHP', statement_cycle: false, missed: [], charges: [charge('Converge', '2026-03-19', 1500)] },
]

test('card charges: every card, fact and warning, and where a card without a cycle has its bills', async ({ page }) => {
  const parts: DueParts = { payables: [payableOf('Converge', 8808, '2026-03-19', 1500, { account_id: 16, account_name: 'BDO ShopMore', kind: 'bill' })], card_charges: CHARGES }
  await openHome(page, homeWith(parts))
  const cards = page.getByTestId('card-charges-card')
  expect((await cards.allInnerTexts()).map((text) => text.replace(/\s+/g, ' ').trim())).toEqual([
    [
      CARD_NAME, 'PHP', 'Available at most ₱100.00', 'Includes ₱2,500.00 held for installments', 'Some items could not be counted, so the figure is a ceiling.', 'Netflix Standard', '2 missed since Feb 5th, 2026',
      'Globe Postpaid', 'Mar 12th, 2026 · was due Mar 8th, 2026 · Bill · Overdue', '₱1,499.00',
      'Spotify Duo', 'Mar 20th, 2026 (moved from Mar 18th, 2026) · Subscription', 'Would exceed available credit', '₱239.00',
      'iCloud', 'Mar 22nd, 2026 · Subscription', '≈ PHP 580.00 (USD 10.00)', 'Expense', 'Mar 25th, 2026 · Shared item',
    ].join(' '),
    ['BDO ShopMore', 'PHP · no statement cycle, so its bills are also in Due next', 'Converge', 'Mar 19th, 2026 · Bill', '₱1,500.00'].join(' '),
  ])
  await expect(row(page, 'Converge')).toHaveCount(1)
  // A card with a cycle has its charges there alone.
  expect(await names(page)).toEqual(['Converge'])
})

test('card charges: none yet', async ({ page }) => {
  await openHome(page, noAccountsHousehold)
  await expect(page.getByTestId('card-charges').getByRole('heading')).toHaveText('Card charges')
  await expect(page.getByTestId('card-charges-none')).toHaveText('No card charges yetInstallments and subscriptions on a card show here.')
})

// ─── AC13 to AC16: the next 60 days ──────────────────────────────────────────────────────────────

const next = (page: Page): Locator => page.getByTestId('next-days')
const go = (page: Page, name: 'Home' | 'Forecast'): Promise<void> => page.locator('nav').getByRole('link', { name, exact: true }).filter({ visible: true }).first().click()
/** Answers Home's reads, and the forecast with `data` and `estimate`. */
async function answerWith(page: Page, data: HouseholdData, estimate?: Estimate): Promise<ApiMock> {
  await mockHousehold(page, data)
  return addRoutes(page, [timelineRoute((q) => ofAccount(data, q.get('account_id')), estimate)])
}
const openNext = async (page: Page, path = '/'): Promise<void> => {
  await page.goto(path)
  await expect(next(page).locator('.chart-line path')).toBeAttached({ timeout: READY_MS })
}

interface Said {
  sentence: Record<'title' | 'text' | 'account' | 'icon' | 'colour', string | null>
  others: (string | null)[]
  /** The first three: the name, the amount, when, and the colour. */
  figures: (string | null)[][]
  /** The dashed line and the range are drawn. */
  counts: boolean
  notIncluded: boolean
  rough: string | null
}
/** What a page says of the forecast, read at one moment. */
const saidIn = (within: Locator): Promise<Said> =>
  within.evaluate((root) => {
    const find = (id: string): Element | null => root.querySelector(`[data-testid="${id}"]`)
    const colour = (el: Element | null): string | null => el && getComputedStyle(el).color
    const sentence = find('forecast-sentence')
    const title = find('forecast-sentence-title')
    return {
      sentence: {
        title: title?.textContent ?? null,
        text: find('forecast-sentence-text')?.textContent ?? null,
        account: find('forecast-sentence-account')?.textContent ?? null,
        icon: sentence?.querySelector('svg')?.getAttribute('data-icon') ?? null,
        colour: colour(title),
      },
      others: [...root.querySelectorAll('[data-testid^="forecast-short-"]')].map((el) => el.textContent),
      figures: [...(find('forecast-figures')?.children ?? [])].slice(0, 3).map((figure) => [...[...figure.children].map((part) => part.textContent), colour(figure.querySelector('dd'))]),
      counts: root.querySelectorAll('.chart-usual path, .chart-range path').length === 2,
      notIncluded: find('usual-not-included') !== null,
      rough: find('usual-rough')?.textContent ?? null,
    }
  })

/** Nothing counts in it: no account, and nothing scheduled. */
const uncounted = (data: HouseholdData, currency: CurrencyCode = 'PHP'): HouseholdData => ({ ...data, timeline: { ...data.timeline, by_currency: data.timeline.by_currency.map((r) => (r.currency === currency ? { ...r, by_account: [] } : r)) } })
const BARE = uncounted(withItems(0, []))
const LATE_BILLS = withItems(16_000, [planned(day(9), 'Rent', -15_000), planned(day(9), 'Salary', 42_500)])

/** The main account holds dollars, while Home reads in pesos. */
const WISE = acct({ id: 19, name: 'Wise Dollars', account_type: 'savings', balance: 100, currency: 'USD' })
const mainInDollars = (data: HouseholdData): HouseholdData => ({ ...data, accounts: [...data.accounts, WISE], user: { ...data.user, main_account_id: WISE.id } })
/** $2 is spent of it every day: it is −$20.50 at the end. */
const dollarsSpent: Estimate = (t) => estimateOf([spends('USD')], [balanceWith(t, 'USD', (i) => 2 * (i + 1) + 0.5, () => 5)])

const FORECASTS: { what: string; data: HouseholdData; estimate?: Estimate; tag?: number; counts: boolean; rough?: string; dollars?: string }[] = [
  ...SENTENCES.map(({ what, data, estimate }) => ({ what, data, estimate, counts: true })),
  { what: 'a dip within a day', data: LATE_BILLS, estimate: daily(20), counts: true },
  { what: 'one that only rises', data: withItems(9_000, [planned(day(0), 'Refund', 4_000), planned(day(5), 'Salary', 42_500)]), estimate: daily(100), counts: true },
  { what: 'the main account alone', data: withMainAccount(DATA), estimate: SHORT, counts: true },
  { what: 'usual spending off', data: DATA, estimate: daily(406.25, { counts_by_default: false }), counts: false },
  { what: 'usual spending off, and short', data: withItems(12_000.25, DATA.timeline.by_currency[0]!.events.map(({ date, ...e }) => planned(date, e.view === 'limited' ? 'Shared' : (e.name ?? ''), e.view === 'limited' ? e.cash_delta : e.amount))), estimate: daily(200, { counts_by_default: false }), counts: false },
  { what: 'nothing scheduled, and usual spending off', data: withItems(9_000, []), estimate: daily(150, { counts_by_default: false }), counts: false },
  { what: 'a rough guess that counts', data: DATA, estimate: daily(200, { status: 'rough_guess', counts_by_default: true }), counts: true, rough: 'Rough guess: only 2 months of history' },
  { what: 'a rough guess that does not count', data: DATA, estimate: daily(200, { status: 'rough_guess' }), counts: false },
  { what: 'not enough history', data: DATA, counts: false },
  { what: 'figures without days', data: DATA, estimate: () => estimateOf([spends('PHP')], []), counts: false },
  { what: 'with a tag', data: DATA, estimate: (t, q) => (q.has('tag') ? estimateOf([{ currency: 'PHP', status: 'not_available', reason: 'tag', counts_by_default: false }], []) : FINE(t, q)), tag: 41, counts: false },
  { what: 'dollars that could run short', data: both, estimate: pair(), counts: true },
  { what: 'a main account in dollars that could run short', data: mainInDollars(both), estimate: dollarsSpent, counts: true, dollars: 'Could run short' },
  { what: 'a main account in dollars that will run short', data: mainInDollars(dollarsBeside(DATA, 10, [inDollars])), estimate: dollarsSpent, counts: true, dollars: 'Will run short' },
  { what: 'a main account in dollars with nothing scheduled', data: mainInDollars(dollarsBeside(DATA, 1_250, [])), counts: false, dollars: 'On track' },
  { what: 'dollars that will run short', data: dollarsBeside(DATA, 10, [inDollars]), estimate: pair(), counts: true },
]

for (const { what, data, estimate, tag, counts, rough, dollars } of FORECASTS) {
  test(`small forecast matches Forecast: ${what}`, async ({ page }) => {
    await answerWith(page, data, estimate)
    const query = tag === undefined ? '' : `?tag=${tag}`
    await openNext(page, `/${query}`)
    // Three, whatever they are.
    await expect(next(page).getByTestId('chart-amount')).toHaveCount(3)
    const home = await saidIn(next(page))
    const steps = await next(page).getByTestId('chart-amount').allTextContents()
    if (dollars !== undefined) await expect(page.getByTestId('leading-figure-amount')).toContainText('₱')
    await page.goto(`/forecast${query}`)
    await drawn(page)
    const forecast = await saidIn(page.locator('main'))
    expect(forecast.figures).toHaveLength(3)
    expect(forecast.sentence.title).not.toBeNull()
    expect(home.sentence, 'the sentence').toEqual(forecast.sentence)
    expect(home.others, 'the other currencies').toEqual(forecast.others)
    expect(home.figures, 'the figures').toEqual(forecast.figures)
    expect(home.counts, 'what counts').toBe(forecast.counts)
    // The case is the one it says it is.
    expect(home.counts).toBe(counts)
    expect(home.notIncluded, 'said when it does not count').toBe(!counts)
    expect(forecast.notIncluded).toBe(!counts)
    // Forecast says so while it doesn't count too, beside its switch.
    expect(home.rough).toBe(counts ? forecast.rough : null)
    expect(home.rough).toBe(rough ?? null)
    const inOthers = [...steps, ...home.figures.map(([, amount]) => amount ?? '')].filter((amount) => !amount.includes(dollars === undefined ? '₱' : '$'))
    expect(inOthers, 'every amount is in the currency of what it is of').toEqual([])
    if (dollars === undefined) return
    expect(home.sentence.title).toContain(dollars)
    expect(home.sentence.account).toBe('This is Wise Dollars alone, before overflow.')
  })
}

test('small forecast matches Forecast: not enough to go on', async ({ page }) => {
  const words = 'Not enough to forecast yet'
  for (const data of [BARE, dollarsBeside(BARE, 10, [inDollars])]) {
    await answerWith(page, data, FINE)
    await page.goto('/')
    const none = page.getByTestId('next-days-none')
    await expect(none).toContainText(words, { timeout: READY_MS })
    await expect(none).toContainText('Add your pay and your regular bills first.')
    await expect(next(page).locator('[data-testid="forecast-figures"], [data-testid="next-days-chart"], [data-testid="next-days-key"]')).toHaveCount(0)
    const home = await saidIn(next(page))
    await page.goto('/forecast')
    await expect(page.getByText(words)).toBeVisible({ timeout: READY_MS })
    expect(home).toEqual(await saidIn(page.locator('main')))
    expect(home.others).toHaveLength(data === BARE ? 0 : 1)
  }

  // A bill in dollars that its account can't cover is still counted, and its link keeps the tag.
  const beside = withFunding(dollarsBeside(BARE, 1_250, [inDollars]), { USD: [fundingIn('USD', 'Hosting')] })
  await answerWith(page, beside, FINE)
  await page.goto('/?tag=41')
  await expect(page.getByTestId('next-days-none')).toContainText(words, { timeout: READY_MS })
  await expect(page.getByTestId('next-days-funding')).toHaveText("1 funding shortfall: a bill can't be covered from its funding account. See details")
  await next(page).getByRole('link', { name: 'See details' }).click()
  await expect(page).toHaveURL(/\/forecast\?tag=41$/)
})

test('small forecast matches Forecast: turned off there, it is off here on return', async ({ page }) => {
  let mode = 'default'
  const estimate: Estimate = (t, q) => daily(200, { counts_by_default: mode !== 'off' })(t, q)
  await answerWith(page, DATA, estimate)
  await addRoutes(page, [apiRoute<EstimateSettings>('PATCH', '/forecast/estimate-settings', { mode: 'off', adjust: 0, categories_left_out: [], entries: [] })])
  page.on('request', (request) => {
    if (request.method() === 'PATCH') mode = 'off'
  })
  await openNext(page)
  await expect(page.getByTestId('next-days-key').getByRole('listitem')).toHaveCount(3)
  await go(page, 'Forecast')
  await drawn(page)
  await labelOf(page.getByRole('switch', { name: 'Count usual spending' })).click()
  await expect(page.getByRole('switch', { name: 'Count usual spending' })).not.toBeChecked()
  await page.waitForLoadState('networkidle')
  expect(mode).toBe('off')
  // What was kept says so before any new answer.
  const hold = await holdRead(page, '/forecast/timeline')
  await go(page, 'Home')
  await expect(next(page).locator('.chart-line path')).toBeAttached()
  for (const held of [true, false]) {
    if (!held) {
      await hold.release()
      await page.waitForLoadState('networkidle')
    }
    const said = await saidIn(next(page))
    expect([said.counts, said.notIncluded], held ? 'kept' : 'answered').toEqual([false, true])
    expect(said.figures.map(([name]) => name)).toEqual(['Lowest point', 'Now', `On ${on(59)}`])
    await expect(page.getByTestId('next-days-key').getByRole('listitem')).toHaveText(['Scheduled'])
  }
})

/** Holds each `GET` of `path` until it is let go. */
async function holdRead(page: Page, path: string): Promise<{ sent: () => string[]; release: () => Promise<void> }> {
  const sent: string[] = []
  let release = (): void => undefined
  const held = new Promise<void>((resolve) => (release = resolve))
  await page.route((url) => url.pathname === `/api/v1${path}`, async (route) => {
    if (route.request().method() !== 'GET') return route.fallback()
    sent.push(new URL(route.request().url()).search)
    await held
    return route.fallback()
  })
  return { sent: () => sent, release: async () => release() }
}

const recordTimelines = (page: Page): string[] => {
  const asked: string[] = []
  page.on('request', (request) => {
    const url = new URL(request.url())
    if (url.pathname === '/api/v1/forecast/timeline') asked.push(url.search)
  })
  return asked
}

for (const [what, main, tag] of [['every cash account', false, false], ['the main account', true, false], ['a tag', false, true], ['the main account and a tag', true, true]] as const) {
  test(`same request as Forecast: ${what}`, async ({ page }) => {
    const data = main ? withMainAccount(DATA) : DATA
    await answerWith(page, data, FINE)
    const asked = recordTimelines(page)
    const query = tag ? '?tag=41' : ''
    await openNext(page, `/${query}`)
    await page.waitForLoadState('networkidle')
    const [request] = asked
    expect(asked, 'one, on opening').toEqual([`?horizon=60d&estimate=true${tag ? '&tag=41' : ''}${main ? '&account_id=11' : ''}`])
    await expect(page.getByTestId('next-days-account')).toHaveText(main ? 'BPI Payroll' : 'All cash accounts')
    const home = await saidIn(next(page))

    // The link has the tag. Forecast shows the kept figures while its own answer is held.
    const { sent, release } = await holdRead(page, '/forecast/timeline')
    await page.getByTestId('next-days-forecast').click()
    await drawn(page)
    await expect.poll(() => sent().length).toBe(1)
    const forecast = await saidIn(page.locator('main'))
    expect([forecast.sentence, forecast.figures]).toEqual([home.sentence, home.figures])
    await release()
    await page.waitForLoadState('networkidle')
    expect(asked, 'Forecast asks for the same').toEqual([request, request])

    // The other way round, with nothing read on Home before.
    await answerWith(page, data, FINE)
    await page.goto(`/forecast${query}`)
    await drawn(page)
    const back = await holdRead(page, '/forecast/timeline')
    // The address of Home has its own tag, so it is given by the way back in the same visit.
    if (!tag) {
      await go(page, 'Home')
      await expect(next(page).locator('.chart-line path')).toBeAttached()
      await expect.poll(() => back.sent().length).toBe(1)
      expect((await saidIn(next(page))).figures).toEqual(home.figures)
    }
    await back.release()
  })
}

test('same request as Forecast: a refused main account is asked for once more without it', async ({ page }) => {
  for (const status of [404, 400]) {
    const data = withMainAccount(DATA)
    await answerWith(page, data, FINE)
    const asked = recordTimelines(page)
    await page.route((url) => url.pathname === '/api/v1/forecast/timeline' && url.searchParams.has('account_id'), (route) => route.fulfill({ status, json: { detail: 'Made-up refusal' } }))
    await openNext(page)
    await page.waitForLoadState('networkidle')
    expect(asked, String(status)).toEqual(['?horizon=60d&estimate=true&account_id=11', '?horizon=60d&estimate=true'])
    await expect(page.getByTestId('next-days-account')).toHaveText('All cash accounts')
    await expect(next(page).getByTestId('forecast-sentence-account')).toHaveCount(0)
    await expect(page.getByTestId('next-days-failed')).toHaveCount(0)
    page.removeAllListeners('request')
  }
})

test('same request as Forecast: a main account that fails is not left for another', async ({ page }) => {
  await answerWith(page, withMainAccount(DATA), FINE)
  const asked = recordTimelines(page)
  let fails = true
  await page.route(isRead('/forecast/timeline'), (route) => (fails ? route.fulfill({ status: 500, json: { detail: 'Made-up failure' } }) : route.fallback()))
  await page.goto('/')
  const failed = page.getByTestId('next-days-failed')
  await expect(failed).toContainText("Couldn't load the forecast", { timeout: READY_MS })
  await expect(failed).toContainText('Check your connection and try again. Nothing you entered is lost.')
  await expect(page.getByTestId('next-days-account')).toHaveText('BPI Payroll')
  await page.waitForLoadState('networkidle')
  expect(asked).toEqual(['?horizon=60d&estimate=true&account_id=11'])
  fails = false
  await failed.getByRole('button', { name: 'Try again' }).click()
  await expect(next(page).locator('.chart-line path')).toBeAttached()
  expect(asked).toEqual(Array(2).fill('?horizon=60d&estimate=true&account_id=11'))
})

const fundingIn = (currency: CurrencyCode, name: string): AccountShortfall => ({ currency, date: day(12), name, account_id: 11, account_name: 'BPI Payroll', short_amount: 500, overflow_used: 0 })
const withFunding = (data: HouseholdData, short: Partial<Record<CurrencyCode, AccountShortfall[]>>): HouseholdData => ({
  ...data,
  timeline: { ...data.timeline, by_currency: data.timeline.by_currency.map((r): CashflowTimeline['by_currency'][number] => ({ ...r, account_shortfalls: short[r.currency] ?? [] })) },
})

test('small chart', async ({ page }) => {
  await recordMotion(page)
  await answerWith(page, withFunding(both, { PHP: [fundingIn('PHP', 'Rent')], USD: [fundingIn('USD', 'Hosting')] }), pair())
  await openNext(page, '/?tag=41')
  const chart = page.getByTestId('next-days-chart')
  expect((await chart.boundingBox())!.height).toBe(176)
  expect((await chart.locator('svg').first().boundingBox())!.height).toBe(176)
  // Named by the sentence's first words and the lowest point, as they stand on the page.
  const lowest = await next(page).locator('[data-testid="forecast-figures"] > div').first().locator('> *').allTextContents()
  const title = await next(page).getByTestId('forecast-sentence-title').textContent()
  await expect(chart).toHaveRole('img')
  await expect(chart).toHaveAccessibleName([title, ...lowest].join(' '))
  // Three amounts, its lines and its band. No bars, no low label.
  await expect(chart.getByTestId('chart-amount')).toHaveCount(3)
  await expect(chart.locator('.chart-line path, .chart-usual path, .chart-range path')).toHaveCount(3)
  await expect(chart.locator('.chart-low circle')).toHaveCount(1)
  expect(await chart.getByTestId('chart-date').count()).toBeGreaterThan(2)
  await expect(next(page).locator('[data-testid="chart-bars"], [data-testid="chart-low-label"], [data-testid="day-line"], [data-testid="forecast-chart"], [role="switch"]')).toHaveCount(0)
  await expect(page.getByTestId('next-days-key').getByRole('listitem')).toHaveText(['Scheduled', 'With usual spending', 'Likely range'])
  // The links are all that Tab stops at.
  const stops = await next(page).evaluate((section) => [...section.querySelectorAll<HTMLElement | SVGElement>('*')].filter((el) => el.tabIndex >= 0).map((el) => el.textContent?.trim()))
  expect(stops).toEqual(['Forecast', 'See details'])
  // It is there at once: nothing of this panel is wiped or faded in.
  expect((await moved(page)).filter(({ what, piece }) => what === 'move' || piece === 'chart')).toEqual([])

  await expect(page.getByTestId('next-days-funding')).toHaveText("2 funding shortfalls: a bill can't be covered from its funding account. See details")
  for (const link of ['Forecast', 'See details']) {
    await next(page).getByRole('link', { name: link }).click()
    await expect(page).toHaveURL(/\/forecast\?tag=41$/)
    await page.goBack()
    await expect(next(page).locator('.chart-line path')).toBeAttached()
  }

  // The scheduled line alone, one shortfall, and no tag.
  await answerWith(page, withFunding(DATA, { PHP: [fundingIn('PHP', 'Rent')] }))
  await openNext(page)
  await expect(page.getByTestId('next-days-key').getByRole('listitem')).toHaveText(['Scheduled'])
  await expect(chart.locator('.chart-usual path, .chart-range path')).toHaveCount(0)
  await expect(page.getByTestId('next-days-funding')).toHaveText("1 funding shortfall: a bill can't be covered from its funding account. See details")
  await next(page).getByRole('link', { name: 'See details' }).click()
  await expect(page).toHaveURL(/\/forecast$/)
  // The same record sees the wipe Forecast opens with.
  await page.goto('/forecast')
  await drawn(page)
  await expect.poll(async () => (await moved(page)).filter(({ piece }) => piece === 'chart').length).toBeGreaterThan(0)

  await answerWith(page, DATA)
  await openNext(page)
  await expect(page.getByTestId('next-days-funding')).toHaveCount(0)
})

test('small chart: under or beside its figures', async ({ page }) => {
  await answerWith(page, DATA, FINE)
  for (const width of [360, 768, 1023, 1024, 1440]) {
    await page.setViewportSize({ width, height: 900 })
    await openNext(page)
    const box = async (id: string) => (await next(page).getByTestId(id).boundingBox())!
    const [chart, key, figures] = [await box('next-days-chart'), await box('next-days-key'), await box('forecast-figures')]
    if (width < 1024) expect([key.y >= chart.y + chart.height, figures.y >= key.y + key.height], `${width}: under it, the key first`).toEqual([true, true])
    else expect([key.x >= chart.x + chart.width, figures.x >= chart.x + chart.width, figures.y < chart.y + chart.height], `${width}: beside it`).toEqual([true, true, true])
    const sizes = await next(page).locator('dd').evaluateAll((all) => all.map((dd) => parseFloat(getComputedStyle(dd).fontSize)))
    expect(Math.max(...sizes.slice(1)), `${width}: the lowest is the largest`).toBeLessThan(sizes[0]!)
    expect(await next(page).evaluate((el) => el.scrollWidth <= el.clientWidth), `${width}: nothing sticks out`).toBe(true)
  }
})

test('small chart: the main account has its logo and its name', async ({ page }) => {
  const data = withMainAccount(DATA)
  await answerWith(page, { ...data, accounts: data.accounts.map((a) => (a.id === 11 ? { ...a, bank: 'bpi' as const } : a)) }, FINE)
  const line = page.getByTestId('next-days-account')
  const logo = line.locator('img[data-bank="bpi"]')

  // The accounts have it before the forecast does.
  const timeline = await holdRead(page, '/forecast/timeline')
  await page.goto('/')
  await expect(line).toHaveText('BPI Payroll', { timeout: READY_MS })
  await expect(logo).toBeVisible()
  await expect(page.getByTestId('next-days-outline')).toBeVisible()
  await timeline.release()
  await expect(next(page).getByTestId('forecast-sentence-account')).toHaveText('This is BPI Payroll alone, before overflow.')
})

test('late replies move nothing in the next 60 days: the logo beside the name', async ({ page }) => {
  for (const name of ['BPI Payroll', 'BPI Payroll and savings for the trip to Japan next spring, with Lia']) {
    for (const width of [360, 768, 1440]) {
      await page.setViewportSize({ width, height: 900 })
      const data = withMainAccount(DATA)
      await answerWith(page, { ...data, accounts: data.accounts.map((a) => (a.id === 11 ? { ...a, name, bank: 'bpi' as const } : a)) }, FINE)
      const accounts = await holdRead(page, '/accounts/')
      await openNext(page)
      const line = page.getByTestId('next-days-account')
      // The forecast has the name before the accounts do.
      await expect(line).toHaveText(name)
      await expect(line.locator('img')).toHaveCount(0)
      const places = (): Promise<number[][]> =>
        next(page).evaluate((section) =>
          [section, ...section.querySelectorAll('h2, [data-testid="next-days-account"], [data-testid="next-days-account"] > span:first-child, a, [data-testid="forecast-sentence"], [data-testid="next-days-chart"]')].map((el) => {
            const { x, y, width: w, height: h } = el.getBoundingClientRect()
            return [x, y - section.getBoundingClientRect().y, w, h]
          }),
        )
      const before = await places()
      await accounts.release()
      const logo = line.locator('img[data-bank="bpi"]')
      await expect(logo).toBeVisible()
      expect(await places(), `${name}, ${width} px`).toEqual(before)
      const [named, mark] = [(await line.locator('> span').first().boundingBox())!, (await logo.boundingBox())!]
      expect(mark.x, 'beside the name').toBeGreaterThan(named.x + named.width)
    }
  }
})

test('late replies move nothing in the next 60 days', async ({ page }) => {
  for (const [what, data, name, estimate] of [
    ['main account', withMainAccount(DATA), 'BPI Payroll', daily(200, { status: 'rough_guess', counts_by_default: true })],
    ['main account in dollars', mainInDollars(both), 'Wise Dollars', dollarsSpent],
    ['every account', DATA, 'All cash accounts', daily(200, { status: 'rough_guess', counts_by_default: true })],
  ] as const) {
    const main = name !== 'All cash accounts'
    for (const width of [360, 768, 1440]) {
      await page.setViewportSize({ width, height: 900 })
      await answerWith(page, data, estimate)
      const holdFile = async (file: RegExp): Promise<() => void> => {
        let release = (): void => undefined
        const held = new Promise<void>((resolve) => (release = resolve))
        await page.route(file, async (route) => {
          await held
          await route.fallback()
        })
        return () => release()
      }
      const [timeline, accounts, snapshot] = [await holdRead(page, '/forecast/timeline'), await holdRead(page, '/accounts/'), await holdRead(page, '/dashboard/snapshot')]
      const [figures, chart] = [await holdFile(/\/assets\/NextDaysFigures-[^/]+\.js$/), await holdFile(/\/assets\/BalanceChart-[^/]+\.js$/)]
      await page.goto('/')
      const outline = page.getByTestId('next-days-outline')
      await expect(outline).toBeVisible({ timeout: READY_MS })
      await expect(next(page).getByRole('heading', { level: 2 })).toHaveText('Next 60 days')
      const height = async () => (await next(page).boundingBox())!.height
      const before = await height()
      const steps: [what: string, release: () => unknown, there: Locator][] = [
        ['the accounts', accounts.release, page.getByTestId('next-days-account').getByText(name)],
        ['the forecast', timeline.release, outline],
        // One account's are in its own currency. Every account's wait for the page's, which the snapshot has.
        ['the file of the figures', figures, main ? next(page).getByTestId('forecast-lowest') : outline],
        ['the currency', snapshot.release, next(page).getByTestId('forecast-lowest')],
        ['the chart', chart, next(page).locator('.chart-line path')],
      ]
      for (const [late, release, there] of steps) {
        await release()
        await expect(there).toBeAttached()
        expect(await height(), `${late}, ${what}, ${width} px`).toBe(before)
      }
    }
  }
})

test('chart file fails on Home', async ({ page }) => {
  const files: string[] = []
  await page.route(/\/assets\/BalanceChart-[^/]+\.js$/, (route) => {
    files.push(route.request().url())
    return files.length === 1 ? route.abort() : route.fallback()
  })
  await answerWith(page, DATA, FINE)
  const timeline = await holdRead(page, '/forecast/timeline')
  const figures = page.waitForResponse(/\/assets\/NextDaysFigures-[^/]+\.js$/)
  await page.goto('/')
  await (await figures).finished()
  await expectShown(page, ['/dashboard/snapshot', '/forecast/timeline'])
  await expect(page.getByTestId('next-days-outline')).toBeVisible()
  expect(files, 'not before there are figures').toEqual([])
  await timeline.release()
  const failed = page.getByTestId('chart-failed')
  await expect(failed.getByRole('alert')).toHaveText("Couldn't load the chart")
  await expect(next(page).getByTestId('forecast-lowest')).toBeVisible()
  await expect(next(page).getByTestId('forecast-sentence-title')).toHaveText('On track')
  await expect(page.getByTestId('next-days-key')).toBeVisible()
  await expect(page.getByTestId('next-days-chart')).not.toHaveRole('img')
  const height = (await next(page).boundingBox())!.height
  expect(files, 'it is not asked for again by itself').toHaveLength(1)
  await failed.getByRole('button', { name: 'Try again' }).click()
  await expect(next(page).locator('.chart-line path')).toBeAttached()
  await expect(failed).toHaveCount(0)
  await expect(page.getByTestId('next-days-chart')).toHaveRole('img')
  expect(files).toHaveLength(2)
  expect((await next(page).boundingBox())!.height, 'nothing changed place').toBe(height)
})

test('chart file fails on Home: the file of the figures too', async ({ page }) => {
  let refused = 0
  await page.route(/\/assets\/NextDaysFigures-[^/]+\.js$/, (route) => {
    refused += 1
    return refused === 1 ? route.abort() : route.fallback()
  })
  await answerWith(page, DATA, FINE)
  const asked = recordTimelines(page)
  await page.goto('/')
  const failed = page.getByTestId('next-days-failed')
  await expect(failed).toContainText("Couldn't load the forecast", { timeout: READY_MS })
  await failed.getByRole('button', { name: 'Try again' }).click()
  await expect(next(page).locator('.chart-line path')).toBeAttached()
  expect([refused, asked.length], 'only the file is asked for again').toEqual([2, 1])
})

// ─── AC22: each part on its own ──────────────────────────────────────────────────────────────────

const PARTS = {
  '/dashboard/snapshot': ['leading-figure-failed', 'due-next-failed', 'month-end-failed', 'card-charges-failed'],
  '/dashboard/quick-balances': ['quick-balances-failed'],
  '/allocations/': ['envelopes-failed'],
  '/forecast/timeline': ['next-days-failed'],
  '/transactions/summary/period': ['totals-failed'],
  '/dashboard/comparison': [],
  '/accounts/': [],
} as const
type Read = keyof typeof PARTS
const ALL_FAILED = Object.values(PARTS).flat()
/** What the parts below the lead say. */
const CHECK = 'Check your connection and try again. Nothing you entered is lost.'
const SAYS: Partial<Record<(typeof ALL_FAILED)[number], string>> = {
  'due-next-failed': "Couldn't load what's due",
  'month-end-failed': "Couldn't load the month-end figures",
  'card-charges-failed': "Couldn't load card charges",
  'quick-balances-failed': "Couldn't load balances",
  'envelopes-failed': "Couldn't load budgets",
  'next-days-failed': "Couldn't load the forecast",
}
/** What each read shows once it is there. */
const SHOWN: Partial<Record<Read, readonly string[]>> = {
  '/dashboard/snapshot': ['leading-figure-amount', 'due-next-first', 'available-cash', 'card-charges-none'],
  '/dashboard/quick-balances': ['quick-balance-tile'],
  '/allocations/': ['envelope-row'],
  '/forecast/timeline': ['next-days-chart'],
  '/transactions/summary/period': ['actual-totals'],
}
const isRead = (read: Read) => (url: URL): boolean => url.pathname === `/api/v1${read}`
const expectShown = async (page: Page, but: readonly Read[]): Promise<void> => {
  for (const [read, ids] of Object.entries(SHOWN)) if (!but.includes(read as Read)) for (const id of ids) await expect(page.getByTestId(id).first(), id).toBeVisible()
}

for (const read of Object.keys(PARTS) as Read[]) {
  // The snapshot's are several buttons for one read.
  const own = PARTS[read].filter((id) => id !== 'leading-figure-failed')
  for (const part of own.length > 0 ? own : [undefined]) test(`one section fails: ${read}${own.length > 1 ? `, tried again from ${part}` : ''}`, async ({ page }) => {
    const api = await mockHousehold(page, homeDue)
    await addRoutes(page, householdDialogRoutes(homeDue))
    let [fails, reads] = [true, 0]
    await page.route(isRead(read), (route) => {
      reads += 1
      return fails ? route.fulfill({ status: 500, json: { detail: 'Made-up failure' } }) : route.fallback()
    })
    await page.goto('/')
    await expectShown(page, [read])
    await page.waitForLoadState('networkidle')
    const said = PARTS[read]
    for (const id of ALL_FAILED) await expect(page.getByTestId(id), id).toHaveCount(said.some((own) => own === id) ? 1 : 0)
    for (const id of said) if (SAYS[id] !== undefined) await expect(page.getByTestId(id)).toContainText(`${SAYS[id]}${CHECK}`)
    // The others work.
    if (read !== '/dashboard/snapshot') {
      await openDetails(row(page, 'Rent'))
      // What the details read themselves is not the retry's.
      await expect.poll(() => api.count('GET', '/categories/')).toBe(1)
      await expect(page.getByTestId('due-details-rest-loading')).toHaveCount(0)
      await page.keyboard.press('Escape')
    }
    if (part === undefined) return
    fails = false
    const [before, others] = [reads, api.requests().length]
    await page.getByTestId(part).getByRole('button', { name: /^(Try again|Retry)$/ }).click()
    for (const id of ALL_FAILED) await expect(page.getByTestId(id), id).toHaveCount(0)
    await expectShown(page, [])
    await page.waitForLoadState('networkidle')
    expect(reads - before, 'one request').toBe(1)
    expect(new Set(api.requests().slice(others)), 'and no other').toEqual(new Set([`GET ${read}`]))
  })

  test(`no part waits: ${read}`, async ({ page }) => {
    const data = withMainAccount(homeDue)
    await mockHousehold(page, data)
    await addRoutes(page, householdDialogRoutes(data))
    let release = (): void => undefined
    const held = new Promise<void>((resolve) => (release = resolve))
    await page.route(isRead(read), async (route) => {
      await held
      return route.fallback()
    })
    await page.goto('/')
    await expectShown(page, [read])
    // The forecast and the accounts both have the name.
    await expect(page.getByTestId('next-days-account')).toHaveText('BPI Payroll')
    for (const id of ALL_FAILED) await expect(page.getByTestId(id), id).toHaveCount(0)
    if (read === '/dashboard/snapshot') {
      // As high as five rows, so nothing below moves when they come.
      const outline = page.getByTestId('due-next-outline')
      await expect(outline).toBeVisible()
      await expect(panel(page).getByRole('heading')).toHaveText('Due next')
      const height = (await panel(page).boundingBox())!.height
      release()
      await expect(rows(page)).toHaveCount(5)
      expect((await page.getByTestId('due-next-rows').boundingBox())!.height, 'the rows').toBeGreaterThan(200)
      expect((await panel(page).boundingBox())!.height).toBeGreaterThanOrEqual(height - 1)
    } else {
      await openDetails(row(page, 'Rent'))
      release()
    }
    await expectShown(page, [])
  })
}

test('one section fails: a refresh that fails leaves the rows and says so once', async ({ page }) => {
  let fails = false
  await mockHousehold(page, homeWith(bills(7), household))
  await page.route(isRead('/dashboard/snapshot'), (route) => (fails ? route.fulfill({ status: 500, json: { detail: 'Made-up failure' } }) : route.fallback()))
  await page.goto('/')
  await expect(rows(page)).toHaveCount(5)
  const before = await names(page)
  await page.locator('nav').getByRole('link', { name: 'Accounts', exact: true }).filter({ visible: true }).first().click()
  await expect(panel(page)).toHaveCount(0)
  fails = true
  await page.locator('nav').getByRole('link', { name: 'Home', exact: true }).filter({ visible: true }).first().click()
  await expect(page.getByTestId('refresh-notice')).toHaveCount(1)
  expect(await names(page)).toEqual(before)
  await expect(page.getByTestId('due-next-failed')).toHaveCount(0)
})

// ─── AC17: quick balances ────────────────────────────────────────────────────────────────────────

const quick = (page: Page): Locator => page.getByTestId('quick-balances')
const tiles = (page: Page): Locator => page.getByTestId('quick-balance-tile')
/** What stands on one place's right or left edge, and how high: for what a late reply must not move. */
const boxesIn = (within: Locator, of: string): Promise<number[][]> =>
  within.evaluate((el, selector) => {
    const from = el.getBoundingClientRect()
    return [el, ...el.querySelectorAll(selector)].map((part) => {
      const { x, y, width, height } = part.getBoundingClientRect()
      return [x, y - from.y, width, height]
    })
  }, of)

type Shown = [id: number, icon: string, name: string, type: string, currency: string | null, ...lines: string[]]
const shownTiles = (page: Page): Promise<Shown[]> =>
  tiles(page).evaluateAll((all) =>
    all.map((el) => {
      const text = (id: string): string | null => el.querySelector(`[data-testid="${id}"]`)?.textContent ?? null
      return [
        Number((el as HTMLElement).dataset.accountId), el.querySelector('[data-icon]')?.getAttribute('data-icon'), text('quick-balance-name'), text('quick-balance-type'), text('quick-balance-currency'),
        ...[...el.querySelectorAll('[data-testid="quick-balance-figures"] p')].map((p) => (p.textContent ?? '').trim()).filter(Boolean),
      ] as never
    }),
  )
const TILE_CASES: { what: string; data: HouseholdData; shown: Shown[]; opens: number }[] = [
  {
    what: 'savings in dollars, three cards, a loan and cash',
    data: withSixTiles(household),
    shown: [
      [24, 'savings', 'Wise Dollars', 'Savings', 'USD', '−$1,250.50'],
      [21, 'card', 'BDO Amex Platinum for family trips and everything we buy together', 'Credit card', null, 'Overdue', '₱1,012,340.50 · Mar 2 (may be low)', 'Unbilled ₱5,678.90', 'Available at most ₱330,000.00', 'shared with BDO Mastercard and BDO ShopMore'],
      [22, 'card', 'Security Bank Visa', 'Credit card', null, 'Nothing due (may be low)', 'No limit set'],
      [23, 'card', "Jun's JCB", 'Credit card', null, 'Paid ahead', '₱1,500.25'],
      [17, 'loan', 'Pag-IBIG housing loan', 'Loan', null, 'Owed', '₱1,180,000.00'],
      [14, 'cash', 'Cash on hand', 'Cash', null, '₱1,860.00'],
    ],
    opens: 21,
  },
  {
    what: 'checking, an e-wallet, a due card, one without a statement, and nothing owed',
    data: withOtherTiles(household),
    shown: [
      [11, 'accounts', 'BPI Payroll', 'Checking', null, '₱84,250.40'],
      [13, 'e-wallet', 'GCash', 'E-wallet', null, '₱0.00'],
      [25, 'card', 'BDO Mastercard', 'Credit card', null, 'Due', '₱900.10 · Mar 28', 'Available ₱330,000.05'],
      [15, 'card', 'HSBC Red Mastercard', 'Credit card', null, 'No statement yet', 'Unbilled ₱18,742.30'],
      [27, 'loan', 'Car loan', 'Loan', null, 'Paid ahead', '₱1,200.50'],
      [28, 'card', 'New card', 'Credit card', null, 'Owed', '₱0.00'],
    ],
    opens: 27,
  },
]
for (const c of TILE_CASES)
  test(`quick balances: every line of ${c.what}`, async ({ page }) => {
    await openHome(page, c.data)
    // The page of a loan asks for its schedule.
    await addRoutes(page, [errorRoute('GET', `/accounts/${c.opens}/loan-schedule`, 404, 'No loan schedule')])
    expect(await shownTiles(page)).toEqual(c.shown)
    // Red says overdue, and nothing else does.
    const red = await page.evaluate(() => {
      const probe = document.body.appendChild(Object.assign(document.createElement('i'), { className: 'text-danger' }))
      const colour = getComputedStyle(probe).color
      probe.remove()
      return [...document.querySelectorAll<HTMLElement>('[data-testid="quick-balance-figures"] *')].filter((el) => el.childElementCount === 0 && el.textContent?.trim() && getComputedStyle(el).color === colour).map((el) => el.closest<HTMLElement>('[data-account-id]')?.dataset.accountId)
    })
    expect([...new Set(red)]).toEqual(c.opens === 21 ? ['21'] : [])
    await tiles(page).filter({ has: page.locator(`[data-account-id="${c.opens}"]`) }).or(page.locator(`[data-testid="quick-balance-tile"][data-account-id="${c.opens}"]`)).click()
    await expect(page).toHaveURL(new RegExp(`/accounts/${c.opens}$`))
  })

test('quick balances: nothing moves as the logos come, and an amount never wraps', async ({ page }) => {
  // At 320 px a card's amount and date no longer fit on one line together.
  for (const width of [320, 360, 1024, 1440]) {
    await page.setViewportSize({ width, height: 900 })
    const data = withSixTiles(household)
    await mockHousehold(page, data)
    const accounts = await holdRead(page, '/accounts/')
    await page.goto('/')
    await expect(tiles(page)).toHaveCount(6)
    await page.evaluate(() => document.fonts.ready)
    const logos = quick(page).locator('img[data-bank], [data-card-network]')
    await expect(logos).toHaveCount(0)
    const parts = '[data-testid="quick-balance-tile"], [data-testid="quick-balance-name"], [data-testid="quick-balance-type"], [data-testid="quick-balance-figures"], [data-testid="quick-balance-figures"] > *'
    // The accounts say that the Visa has no limit, which is a line of its own.
    const visa = '[data-account-id="22"]'
    const before = await boxesIn(quick(page), parts)
    await accounts.release()
    await expect(quick(page).locator('img[data-bank]')).toHaveCount(2)
    await expect(tiles(page).and(page.locator(visa))).toContainText('No limit set')
    const after = await boxesIn(quick(page), parts)
    expect(after.slice(0, 1 + 5 + 7), `${width} px, down to the Visa`).toEqual(before.slice(0, 1 + 5 + 7).map((box, i) => (i === 0 ? after[0] : box)))
    // Each amount and date is on one line, and none is wider than the part.
    const facts = await quick(page).evaluate((el) =>
      [...el.querySelectorAll<HTMLElement>('[data-testid="quick-balance-figures"] span')]
        .filter((span) => span.children.length === 0 && /\d/.test(span.textContent ?? ''))
        .map((span) => ({ text: span.textContent, whole: span.getClientRects().length === 1 && span.getBoundingClientRect().right <= el.getBoundingClientRect().right })),
    )
    expect(facts.length, `${width} px: the amounts and dates`).toBeGreaterThanOrEqual(8)
    const wrapped = facts.filter((fact) => !fact.whole).map((fact) => fact.text)
    expect(wrapped, `${width} px`).toEqual([])
  }
})

// ─── AC18: the window that chooses them ──────────────────────────────────────────────────────────

const PINS = '/dashboard/quick-balances'
const editor = (page: Page): Locator => page.getByTestId('quick-balances-editor')
const inEditor = (page: Page, id: string): Locator => editor(page).getByTestId(`quick-balances-${id}`)
const draft = (page: Page): Promise<number[]> => editor(page).getByTestId('quick-balance-edit-row').evaluateAll((all) => all.map((el) => Number((el as HTMLElement).dataset.accountId)))
const openEditor = async (page: Page): Promise<void> => {
  await page.getByTestId('quick-balances-edit').click()
  await expect(editor(page)).toBeVisible()
}
interface Pins {
  /** Every request that isn't a read: its method and its whole body. */
  sent: { method: string; body: unknown }[]
  /** What the server says to the next save: it keeps it, or refuses it with these words. */
  refuse: string | null
  hold: () => () => void
}
/** The one way to save them: the whole list, in order. */
const pinned = (...account_ids: number[]) => ({ method: 'PUT', body: { account_ids } })
/** Keeps what is sent and answers with it from then on. */
async function pinServer(page: Page, data: HouseholdData): Promise<Pins> {
  let now = data.quickBalances
  let gate = Promise.resolve()
  const pins: Pins = {
    sent: [],
    refuse: null,
    hold: () => {
      let open = (): void => undefined
      gate = new Promise<void>((resolve) => (open = resolve))
      return () => open()
    },
  }
  await page.route((url) => url.pathname === `/api/v1${PINS}`, async (route) => {
    const request = route.request()
    if (request.method() === 'GET') return route.fulfill({ json: now })
    const body = request.postDataJSON() as { account_ids: number[] }
    const { account_ids } = body
    pins.sent.push({ method: request.method(), body })
    await gate
    if (pins.refuse !== null) return route.fulfill({ status: 422, json: { detail: pins.refuse } })
    const tileOf = (id: number) => {
      const account = data.accounts.find((a) => a.id === id)!
      return data.quickBalances.tiles.find((t) => t.account_id === id) ?? { account_id: id, name: account.name, account_type: account.account_type, currency: account.currency, balance: account.balance, slot: null }
    }
    now = { ...now, pinned: account_ids.length > 0, tiles: (account_ids.length > 0 ? account_ids : [11, 13]).map(tileOf) }
    return route.fulfill({ json: now })
  })
  return pins
}

test('edit quick balances: order, remove, add and save, which is sent once', async ({ page }) => {
  const data = withSixTiles(household)
  await openHome(page, data)
  const pins = await pinServer(page, data)
  await openEditor(page)
  await expect(editor(page).getByRole('heading', { level: 2 })).toHaveText('Quick balances')
  await expect(editor(page)).toContainText('Choose up to 6 accounts and put them in order.')
  expect(await draft(page)).toEqual([24, 21, 22, 23, 17, 14])
  // Six is the most.
  await expect(inEditor(page, 'count')).toHaveText('6 of 6 (the most you can pin)')
  await expect(inEditor(page, 'add')).toBeDisabled()
  await expect(editor(page).getByRole('button', { name: 'Move Wise Dollars earlier' })).toBeDisabled()
  await expect(editor(page).getByRole('button', { name: 'Move Cash on hand later' })).toBeDisabled()
  const later = editor(page).getByRole('button', { name: 'Move Wise Dollars later' })
  await later.click()
  await expect(later).toBeFocused()
  await editor(page).getByRole('button', { name: 'Move Cash on hand earlier' }).click()
  expect(await draft(page)).toEqual([21, 24, 22, 23, 14, 17])
  await editor(page).getByRole('button', { name: 'Remove Security Bank Visa' }).click()
  await expect(inEditor(page, 'count')).toHaveText('5 of 6')
  await inEditor(page, 'add').click()
  // Those it doesn't have, in their groups.
  const groups = editor(page).getByTestId('quick-balance-add-group')
  await expect(groups.first()).toHaveAccessibleName('Debit')
  expect(await editor(page).getByTestId('quick-balance-add-option').evaluateAll((all) => all.map((el) => Number((el as HTMLElement).dataset.accountId)).sort())).toEqual([11, 12, 13, 15, 16, 22])
  await editor(page).getByTestId('quick-balance-add-option').and(page.locator('[data-account-id="12"]')).click()
  const chosen = [21, 24, 23, 14, 17, 12]
  expect(await draft(page)).toEqual(chosen)
  if (onPhone(page)) expect(await smallTargets(page)).toEqual([])

  const release = pins.hold()
  const save = inEditor(page, 'save')
  await save.evaluate((button) => {
    (button as HTMLElement).click()
    ;(button as HTMLElement).click()
  })
  await expect(save).toHaveText(/Saving…/)
  await expect(inEditor(page, 'reset')).toBeDisabled()
  await expect(inEditor(page, 'close')).toBeDisabled()
  await save.click({ force: true })
  await page.keyboard.press('Escape')
  await page.keyboard.press('Enter')
  await expect(editor(page)).toBeVisible()
  release()
  await expect(editor(page)).toHaveCount(0)
  await expect.poll(async () => (await shownTiles(page)).map(([id]) => id)).toEqual(chosen)
  expect(pins.sent).toEqual([pinned(...chosen)])
  await expect(page.getByTestId('quick-balances-edit')).toBeFocused()
})

test('edit quick balances: a refusal is said in the window and keeps the changes, closing drops them', async ({ page }) => {
  const data = withSixTiles(household)
  await openHome(page, data)
  const pins = await pinServer(page, data)
  await openEditor(page)
  await editor(page).getByRole('button', { name: 'Remove Cash on hand' }).click()
  pins.refuse = 'Made-up refusal'
  await inEditor(page, 'save').click()
  await expect(inEditor(page, 'save-error')).toHaveText('Made-up refusal')
  expect(await draft(page)).toEqual([24, 21, 22, 23, 17])
  await inEditor(page, 'close').click()
  await discard(page)
  await expect(editor(page)).toHaveCount(0)
  expect((await shownTiles(page)).map(([id]) => id)).toEqual([24, 21, 22, 23, 17, 14])
  await openEditor(page)
  expect(await draft(page), 'from the start').toEqual([24, 21, 22, 23, 17, 14])
  await expect(inEditor(page, 'save-error')).toHaveCount(0)

  // Reset sends an empty list, and has nothing to reset after it.
  pins.refuse = null
  await inEditor(page, 'reset').click()
  await expect(editor(page)).toHaveCount(0)
  await expect.poll(async () => (await shownTiles(page)).map(([id]) => id)).toEqual([11, 13])
  expect(pins.sent).toEqual([pinned(24, 21, 22, 23, 17), pinned()])
  await openEditor(page)
  await expect(inEditor(page, 'reset')).toHaveCount(0)
  await page.keyboard.press('Escape')
  await expect(editor(page)).toHaveCount(0)
})

test('edit quick balances: the window says when the accounts are still to come or failed', async ({ page }) => {
  const data = withTiles([], household)
  await mockHousehold(page, { ...data, quickBalances: { ...data.quickBalances, tiles: withSixTiles(household).quickBalances.tiles.slice(5) } })
  let fails = true
  const accounts = await holdRead(page, '/accounts/')
  await page.goto('/')
  await expect(tiles(page)).toHaveCount(1)
  await openEditor(page)
  await inEditor(page, 'add').click()
  await expect(inEditor(page, 'accounts-pending')).toBeVisible()
  await page.route((url) => url.pathname === '/api/v1/accounts/', (route) => (fails ? route.fulfill({ status: 500, json: { detail: 'Made-up failure' } }) : route.fallback()))
  await accounts.release()
  await page.reload()
  await openEditor(page)
  await inEditor(page, 'add').click()
  await expect(inEditor(page, 'accounts-failed')).toContainText("Couldn't load accounts")
  await expect(inEditor(page, 'accounts-failed')).toContainText(CHECK)
  expect(await draft(page)).toEqual([14])
  fails = false
  await inEditor(page, 'accounts-failed').getByRole('button', { name: 'Try again' }).click()
  await expect(editor(page).getByTestId('quick-balance-add-option').first()).toBeVisible()
})

/** Holds every read of the accounts until it is told how it ends, and comes back once the page has that answer. */
async function answerAccounts(page: Page): Promise<(ends: 'fails' | 'works') => Promise<void>> {
  const held: ((ends: 'fails' | 'works') => void)[] = []
  const isAccounts = (url: URL): boolean => url.pathname === '/api/v1/accounts/'
  await page.route(isAccounts, async (route) => {
    const ends = await new Promise<'fails' | 'works'>((resolve) => held.push(resolve))
    return ends === 'fails' ? route.fulfill({ status: 500, json: { detail: 'Made-up failure' } }) : route.fallback()
  })
  return async (ends) => {
    await expect.poll(() => held.length, 'the accounts are asked for once').toBe(1)
    const answered = page.waitForResponse((response) => isAccounts(new URL(response.url())))
    held.pop()!(ends)
    await (await answered).finished()
  }
}

for (const when of ['before the window opens', 'while the window is open'] as const)
  test(`edit quick balances: the last accounts stay to choose from when a newer read fails ${when}`, async ({ page }) => {
    await openHome(page, withSixTiles(household))
    await go(page, 'Forecast')
    await expect(page.getByRole('heading', { level: 1, name: 'Forecast' })).toBeVisible()
    await page.waitForLoadState('networkidle')
    const answer = await answerAccounts(page)
    await go(page, 'Home')
    if (when === 'before the window opens') await answer('fails')
    await openEditor(page)
    await editor(page).getByRole('button', { name: 'Remove Wise Dollars' }).click()
    await inEditor(page, 'add').click()
    const [notice, options] = [editor(page).getByTestId('refresh-notice'), editor(page).getByTestId('quick-balance-add-option')]
    /** What can be chosen and what is: neither may change with a reply. */
    const chosen = async (): Promise<unknown> => ({
      draft: await draft(page),
      choices: await options.evaluateAll((all) => all.map((el) => (el as HTMLElement).dataset.accountId)),
    })
    const start = await chosen()
    expect(start).toEqual({ draft: [21, 22, 23, 17, 14], choices: expect.arrayContaining(['24', '11']) })
    if (when === 'while the window is open') {
      await expect(notice).toHaveCount(0)
      await answer('fails')
    }
    await expect(notice).toContainText("Couldn't refresh. These are the last figures.")
    expect(await chosen(), 'after the failure').toEqual(start)
    expect((await notice.boundingBox())!.y).toBeLessThan((await options.first().boundingBox())!.y)
    const again = notice.getByRole('button', { name: 'Try again' })
    await finishMoves(page)
    if (onPhone(page)) expect((await again.boundingBox())!.height).toBeGreaterThanOrEqual(44)

    // It fails once more, then works.
    await again.click()
    await expect(again).toBeDisabled()
    expect(await chosen(), 'while it is asked for again').toEqual(start)
    await answer('fails')
    await expect(again).toBeEnabled()
    expect(await chosen(), 'after the second failure').toEqual(start)
    await again.click()
    await expect(again).toBeDisabled()
    await answer('works')
    await expect(notice).toHaveCount(0)
    expect(await chosen(), 'after it worked').toEqual(start)
    // The notice took its button along, and the keyboard is still in the window.
    await page.keyboard.press('Tab')
    expect(await editor(page).evaluate((el) => el.contains(document.activeElement))).toBe(true)
  })

test('edit quick balances: a press waits for the file of the window, and one that fails says that', async ({ page }) => {
  let release = (): void => undefined
  let [held, asked] = [new Promise<void>((resolve) => (release = resolve)), 0]
  let fails = true
  await page.route(/\/assets\/QuickBalancesEditor-[^/]+\.js$/, async (route) => {
    asked += 1
    await held
    return fails ? route.abort() : route.fallback()
  })
  await openHome(page, withSixTiles(household))
  expect(asked, 'not before it is needed').toBe(0)
  const edit = page.getByTestId('quick-balances-edit')
  await edit.click()
  await expect(edit).toHaveText(/Opening…/)
  release()
  await expect(saveToast(page).or(page.getByRole('status').filter({ hasText: 'The form could not be loaded' })).or(page.getByText('The form could not be loaded.', { exact: false })).first()).toBeVisible()
  await expect(edit).toHaveText('Edit')
  await expect(editor(page)).toHaveCount(0)
  fails = false
  held = new Promise<void>((resolve) => (release = resolve))
  await edit.click()
  await expect(edit).toHaveText(/Opening…/)
  // Whoever leaves meanwhile doesn't meet it later.
  await go(page, 'Forecast')
  release()
  await expect(page.getByRole('heading', { level: 1, name: 'Forecast' })).toBeVisible()
  await go(page, 'Home')
  await expect(edit).toHaveText('Edit')
  await expect(editor(page)).toHaveCount(0)
  await openEditor(page)
})

for (const c of [
  { what: 'and no account', data: noAccountsHousehold, start: true },
  { what: 'with accounts', data: withTiles([], household, false), start: false },
  { what: 'and accounts that fail', data: noAccountsHousehold, fails: true, start: false },
])
  test(`no tiles ${c.what}`, async ({ page }) => {
    await mockHousehold(page, c.data)
    if (c.fails) await addRoutes(page, [errorRoute('GET', '/accounts/', 500, 'Made-up failure')])
    const accounts = await holdRead(page, '/accounts/')
    const answered = page.waitForResponse((response) => new URL(response.url()).pathname === '/api/v1/accounts/')
    await page.goto('/')
    const none = page.getByTestId('quick-balances-none')
    // Nobody knows yet whether there is one.
    await expect(none).toHaveText('No accounts chosen')
    await expect(page.getByTestId('quick-balances-edit')).toBeVisible()
    const before = await boxesIn(quick(page), 'h2, [data-icon="accounts"]')
    await accounts.release()
    await answered
    if (c.start) {
      await expect(none).toContainText('Start with one account')
      await expect(none).toContainText('Add the account you use most and its balance shows here.')
      await expect(page.getByTestId('quick-balances-edit')).toHaveCount(0)
      expect(await boxesIn(quick(page), 'h2, [data-icon="accounts"]'), 'nothing moved').toEqual(before)
      await none.getByRole('button', { name: 'Add an account' }).click()
      return expect(page).toHaveURL(/\/accounts$/)
    }
    await page.waitForLoadState('networkidle')
    await expect(none).toHaveText('No accounts chosen')
    await openEditor(page)
    await expect(inEditor(page, 'count')).toHaveText('0 of 6')
  })

// ─── AC19: budgets ───────────────────────────────────────────────────────────────────────────────

const budgets = (page: Page): Locator => page.getByTestId('envelope-row')

test('budgets link: five of seven, those that are over first', async ({ page }) => {
  await openHome(page, withSevenBudgets(household))
  await expect(page.getByTestId('envelopes').getByRole('heading')).toHaveText('Budgets')
  expect(await budgets(page).getByTestId('envelope-name').allTextContents()).toEqual(FIRST_FIVE)
  expect(await budgets(page).getByTestId('envelope-left').allTextContents()).toEqual(['Over by ₱300.00', 'Over by ₱300.50', '₱2,200.00 left', '₱900.00 left', '₱0.00 left'])
  await expect(page.getByTestId('envelopes')).not.toContainText('Weekly market')
  await page.getByRole('link', { name: '7 budgets' }).click()
  await expect(page).toHaveURL(/\/allocations\?tab=budgets$/)
})

test('budgets link: one is "1 budget", and none leads to Plans', async ({ page }) => {
  await openHome(page, withBudgets(sevenBudgets.slice(0, 1), household))
  await expect(page.getByTestId('envelopes-all')).toHaveText('1 budget')
  await mockHousehold(page, withBudgets([], household))
  await page.reload()
  const none = page.getByTestId('envelopes-none')
  await expect(none).toContainText('No budgets yet')
  await expect(none).toContainText("Set one for groceries or eating out to see what's left.")
  await expect(page.getByTestId('envelopes-all')).toHaveCount(0)
  await none.getByRole('button', { name: 'Set a budget' }).click()
  await expect(page).toHaveURL(/\/allocations\?tab=budgets$/)
})

// Plans lets only someone with an account of their own set a budget (`canAllocate`).
for (const c of [
  { who: 'has no account', data: noAccountsHousehold, offered: false },
  { who: "only sees another person's accounts", data: viewerEmptyHousehold, offered: false },
  { who: 'has an account', data: withBudgets([], household), offered: true },
  { who: 'has an account that could not be read', data: withBudgets([], household), status: 500, offered: false },
  { who: 'may not read the accounts', data: withBudgets([], household), status: 403, offered: false },
])
  test(`budgets link: the first one is offered as Plans does, for someone who ${c.who}`, async ({ page }) => {
    await mockHousehold(page, c.data)
    await addRoutes(page, householdDialogRoutes(c.data))
    if (c.status) await addRoutes(page, [errorRoute('GET', '/accounts/', c.status, 'Made-up failure')])
    const accounts = await holdRead(page, '/accounts/')
    const answered = page.waitForResponse((response) => new URL(response.url()).pathname === '/api/v1/accounts/')
    await page.goto('/')
    // Not offered before the accounts are known, so nobody sees it go.
    await expect(page.getByTestId('envelopes-none')).toContainText('No budgets yet')
    await expect.poll(() => accounts.sent().length).toBeGreaterThan(0)
    await expect(page.getByTestId('envelopes-add')).toHaveCount(0)
    await page.evaluate(() => document.fonts.ready)
    const parts = 'h2, [data-icon="budget"]'
    const part = page.getByTestId('envelopes')
    const [before, height] = [await boxesIn(part, parts), (await part.boundingBox())!.height]
    await accounts.release()
    await (await answered).finished()
    await page.waitForLoadState('networkidle')
    await expect(page.getByTestId('envelopes-none')).toContainText('No budgets yet')
    await expect(page.getByTestId('envelopes-add')).toHaveCount(c.offered ? 1 : 0)
    expect([await boxesIn(part, parts), (await part.boundingBox())!.height], 'nothing moved').toEqual([before, height])
    await page.goto('/allocations?tab=budgets')
    await expect(page.getByTestId('budgets-empty')).toBeVisible()
    await expect(page.getByTestId('budgets-empty').getByRole('button', { name: 'Set a budget' })).toHaveCount(c.offered ? 1 : 0)
  })

/** What a budget says and draws, on either page. */
const budgetsOn = (page: Page, card: string): Promise<Record<string, unknown>> =>
  page.getByTestId(card).evaluateAll((all) =>
    Object.fromEntries(
      all.map((el) => {
        const text = (...ids: string[]): string | null => ids.map((id) => el.querySelector(id)?.textContent ?? null).find((t) => t !== null) ?? null
        const fill = el.querySelector<HTMLElement>('[data-testid="budget-usage-fill"]')
        const left = text('[data-testid="envelope-left"]', '[data-part="left"]')
        return [
          (el as HTMLElement).dataset.allocationId,
          {
            state: (el as HTMLElement).dataset.state,
            name: text('[data-testid="envelope-name"]', '[data-part="name"]'),
            // With nothing to spend Plans says "0 left" and Home "₱0.00 left", which the ticket gives it.
            left: el.querySelector('[data-testid="card-zero"]') ? 'zero' : left,
            colour: getComputedStyle(el.querySelector('[data-testid^="card-"]')!).color,
            spent: text('[data-testid="envelope-spent"]', '[data-part="spent"]'),
            estimate: text('[data-testid="envelope-estimate"]', '[data-testid="card-estimate"]'),
            bar: fill && [fill.style.width, getComputedStyle(fill).backgroundColor],
          },
        ]
      }),
    ),
  )

test('budgets match Plans', async ({ page }) => {
  let compared = 0
  for (const list of [sevenBudgets, [...sevenBudgets.slice(5), ...otherBudgets]]) {
    await openHome(page, withBudgets(list, household))
    await expect(budgets(page)).toHaveCount(Math.min(list.length, 5))
    const home = await budgetsOn(page, 'envelope-row')
    await page.goto('/allocations?tab=budgets')
    await expect(page.getByTestId('budget-card')).toHaveCount(list.length)
    const plans = await budgetsOn(page, 'budget-card')
    for (const [id, said] of Object.entries(home)) expect(said, `budget ${id}`).toEqual(plans[id])
    compared += Object.keys(home).length
  }
  expect(compared, 'each of the nine').toBe(9)
})

// ─── AC20: the month end ─────────────────────────────────────────────────────────────────────────

const monthEnd = (page: Page): Locator => page.getByTestId('month-end')
const factsOf = (page: Page): Promise<string[][]> => monthEnd(page).evaluate((el) => [...el.querySelectorAll('dl > div')].map((line) => [...line.children].map((part) => (part.textContent ?? '').trim())))
const END_NOTE = "Bank and shared accounts now includes shared and Household accounts you can see. Cards, loans and accounts not in Forecast are left out. Cash at month end is that plus the rest of this month's planned flows."
const TAG_NOTE = 'With a tag filter, only tagged events move the projection; balances stay whole.'
const PESOS = [
  ['Bank and shared accounts now', '₱343,230.90'], ['Expected income', '₱82,500.55'], ['Net flow to month end', '₱66,131.02'], ['Cash at month end', '₱409,361.92'],
  ['BPI Payroll', '₱150,381.42'], ['Metrobank Savings', '₱212,600.00'], ['BDO Joint household', '₱46,380.50'], ['Unassigned', '−₱1,500.25'],
]
const DOLLARS = [['Bank and shared accounts now', '$1,250.00'], ['Expected income', '$0.00'], ['Net flow to month end', '−$1,312.40'], ['Cash at month end', '−$62.40'], ['Wise Dollars', '−$62.40']]

// Under tag 41 only its own flows move the projection. What there is now stays whole.
const TAG_ENDS = {
  PHP: { ...MONTH_ENDS.PHP, income: 2500, net: -1000.1, close: 342230.8, closings: [[11, 'BPI Payroll', 83250.3], [12, 'Metrobank Savings', 212600], [16, 'BDO Joint household', 46380.5]], unassigned: 0 },
  USD: { ...MONTH_ENDS.USD, income: 300.4, net: 285.15, close: 1535.15, closings: [[24, 'Wise Dollars', 1535.15]] },
} satisfies typeof MONTH_ENDS
const TAG_PESOS = [
  ['Bank and shared accounts now', '₱343,230.90'], ['Expected income', '₱2,500.00'], ['Net flow to month end', '−₱1,000.10'], ['Cash at month end', '₱342,230.80'],
  ['BPI Payroll', '₱83,250.30'], ['Metrobank Savings', '₱212,600.00'], ['BDO Joint household', '₱46,380.50'],
]
const TAG_DOLLARS = [['Bank and shared accounts now', '$1,250.00'], ['Expected income', '$300.40'], ['Net flow to month end', '$285.15'], ['Cash at month end', '$1,535.15'], ['Wise Dollars', '$1,535.15']]

test('month end: the four figures, the closings, the notes and the rates, in two currencies and with a tag', async ({ page }) => {
  const data = withSixTiles(household)
  await openHome(page, withRates(withMonthEnd(data)))
  const [whole, tagged] = [withRates(withMonthEnd(data)).snapshot, withRates(withMonthEnd(data, TAG_ENDS)).snapshot]
  await addRoutes(page, [queryRoute('GET', '/dashboard/snapshot', (query) => (query.get('tag') === '41' ? tagged : whole))])
  await expect(monthEnd(page).getByRole('heading', { level: 2 })).toHaveText('Month end')
  await expect(monthEnd(page)).toContainText('Projected to Mar 31')
  expect(await factsOf(page)).toEqual(PESOS)
  await expect(page.getByTestId('month-end-note')).toHaveText(END_NOTE)
  const sizes = await monthEnd(page).locator('dd').evaluateAll((all) => all.map((el) => parseFloat(getComputedStyle(el).fontSize)))
  expect(sizes.filter((size) => size >= Math.max(...sizes)), 'one is the largest').toHaveLength(1)
  await expect(page.getByTestId('projected-balance')).toHaveCSS('font-size', `${Math.max(...sizes)}px`)
  // The rates are its last part, once on the page.
  await expect(page.getByTestId('fx-notice')).toHaveCount(1)
  expect(await monthEnd(page).evaluate((el) => el.lastElementChild?.getAttribute('data-testid'))).toBe('fx-notice')
  await expect(page.getByTestId('fx-notice')).toContainText('2 items could not be converted')
  await expect(page.getByTestId('fx-notice')).toContainText('2026-03-11')

  await page.getByRole('group', { name: 'Currency' }).getByRole('button', { name: /USD/ }).click()
  expect(await factsOf(page)).toEqual(DOLLARS)
  await pickTag(page, 'Household')
  await expect(page.getByTestId('month-end-note')).toHaveText(`${END_NOTE} ${TAG_NOTE}`)
  await expect.poll(() => factsOf(page)).toEqual(TAG_DOLLARS)
  await page.getByRole('group', { name: 'Currency' }).getByRole('button', { name: /PHP/ }).click()
  expect(await factsOf(page)).toEqual(TAG_PESOS)

  await page.getByRole('group', { name: 'Currency' }).getByRole('button', { name: /USD/ }).click()
  const link = monthEnd(page).getByRole('link', { name: 'Wise Dollars' })
  if (onPhone(page)) expect((await link.boundingBox())!.height).toBeGreaterThanOrEqual(44)
  await link.click()
  await expect(page).toHaveURL(/\/accounts\/24$/)
})

test('month end: no projection for the currency, no account, and a late logo', async ({ page }) => {
  const { PHP } = MONTH_ENDS
  const data = withMonthEnd(withSixTiles(household), { PHP: { ...PHP, closings: [[21, 'BDO Amex Platinum for family trips and everything we buy together', 5], [11, 'BPI Payroll', 7]] } })
  const { forecast_next_3_months: months } = data.snapshot
  await mockHousehold(page, data)
  const accounts = await holdRead(page, '/accounts/')
  await page.goto('/')
  await expect(page.getByTestId('closing-21')).toHaveText('₱5.00')
  await page.evaluate(() => document.fonts.ready)
  const before = await boxesIn(monthEnd(page), 'dt, dd, [data-testid^="closing-link"] > span:first-child')
  await accounts.release()
  await expect(monthEnd(page).locator('img[data-bank="bdo"]')).toBeVisible()
  expect(await boxesIn(monthEnd(page), 'dt, dd, [data-testid^="closing-link"] > span:first-child'), 'nothing moved').toEqual(before)

  await mockHousehold(page, { ...data, snapshot: { ...data.snapshot, forecast_next_3_months: months.map((m) => ({ ...m, by_currency: [] })), account_closings: [] } })
  await page.reload()
  await expect(page.getByTestId('available-cash')).toBeVisible()
  expect(await factsOf(page)).toEqual([PESOS[0]])

  await mockHousehold(page, noAccountsHousehold)
  await page.reload()
  await expect(page.getByTestId('month-end-none')).toHaveText('Nothing to project yetFigures show once you have an account.')
  expect(await factsOf(page)).toEqual([])
})

// ─── AC23: the order ─────────────────────────────────────────────────────────────────────────────

const ORDER = ['leading-figure', 'due-next', 'quick-balances', 'envelopes', 'next-days', 'month-end', 'card-charges'] as const
const PAIRS: readonly string[][] = [['quick-balances', 'envelopes'], ['month-end', 'card-charges']]
for (const [what, data] of [['full', wholeHome(homeWith({ card_charges: CHARGES }))], ['with nothing in it', noAccountsHousehold]] as const)
  test(`order and columns: Home ${what}`, async ({ page }) => {
    await openHome(page, data)
    for (const width of [360, 768, 1023, 1024, 1440]) {
      await page.setViewportSize({ width, height: 900 })
      // The chart draws itself again for the new width.
      await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth), `${width} px`).toBeLessThanOrEqual(width)
      const at = await page.evaluate((ids) => {
        const all = [...document.querySelectorAll<HTMLElement>('[data-testid]')].map((el) => el.dataset.testid!).filter((id) => ids.includes(id))
        return { all, boxes: Object.fromEntries(ids.map((id) => { const { left, right, top, bottom } = document.querySelector(`[data-testid="${id}"]`)!.getBoundingClientRect(); return [id, { left, right, top, bottom }] })) }
      }, ORDER as readonly string[])
      expect(at.all, 'each once, and read in this order').toEqual(ORDER)
      const { left, right } = at.boxes['due-next']
      for (const [i, id] of ORDER.entries()) {
        const box = at.boxes[id]
        const pair = width >= 1024 ? PAIRS.find((two) => two.includes(id)) : undefined
        const what = `${id}, ${width} px`
        if (pair?.[1] === id) {
          const beside = at.boxes[pair[0]]
          expect([box.top, box.bottom, box.right], what).toEqual([beside.top, beside.bottom, right])
          expect(box.left, what).toBeGreaterThan(beside.right)
          expect(box.right - box.left, what).toBeCloseTo(beside.right - beside.left, 1)
          continue
        }
        expect(box.left, what).toBe(left)
        if (pair === undefined) expect(box.right, what).toBe(right)
        if (i > 0) expect(box.top, what).toBeGreaterThan(Math.max(...ORDER.slice(0, i).map((above) => at.boxes[above].bottom)))
      }
    }
  })

// ─── AC24: the tour ──────────────────────────────────────────────────────────────────────────────

const tour = (page: Page): Locator => page.locator('[data-onboarding-overlay]')
const ENDED = '/auth/complete-onboarding'
const step = (page: Page, n: number): Promise<void> => expect(tour(page).getByText(`Step ${n} of 8`, { exact: true })).toBeVisible()
const nextStep = (page: Page): Promise<void> => tour(page).getByRole('button', { name: 'Next', exact: true }).click()

for (const c of [
  { what: 'load', data: homeDue, hold: true },
  { what: 'are empty', data: noAccountsHousehold },
  { what: 'have failed', data: homeDue, fails: true },
])
  test(`tour on Home: steps 6 and 7 find their parts while they ${c.what}`, async ({ page }) => {
    await mockHousehold(page, withOnboarding(c.data))
    await addRoutes(page, [loanScheduleRoute()])
    if (c.fails) await addRoutes(page, [errorRoute('GET', '/allocations/', 500, 'Made-up failure'), errorRoute('GET', '/dashboard/snapshot', 500, 'Made-up failure')])
    if (c.hold) for (const path of ['/allocations/', '/dashboard/snapshot']) await holdRead(page, path)
    await page.goto('/')
    for (const [n, title, part, says] of [
      [6, 'Budgets', 'envelopes', 'Monitor your spending against budget limits to stay on track with your financial goals.'],
      [7, 'Due next', 'due-next', 'See the bills and income of the next 30 days, and mark them paid.'],
    ] as const) {
      for (let at = n === 6 ? 1 : 6; at < n; at += 1) {
        await step(page, at)
        await nextStep(page)
      }
      await step(page, n)
      await expect(tour(page).getByRole('heading')).toHaveText(title)
      await expect(tour(page)).toContainText(says)
      await expect(page.getByTestId(part).getByTestId(c.hold ? /-(pending|outline)$/ : c.fails ? /-failed$/ : /-none$/)).toBeVisible()
      // 12px round the part, on every side the window has room for.
      await expect
        .poll(async () => {
          const [light, box] = [await page.locator('[data-onboarding-highlight]').boundingBox(), await page.getByTestId(part).boundingBox()]
          return light && box && Math.round(box.y - light.y)
        })
        .toBe(12)
    }
  })

for (const fails of [false, true])
  for (const [how, first, name] of [['Skip', 1, 'Skip'], ['Escape', 1, 'Skip'], ['Get started', 8, 'Get started']] as const)
    test(`tour on Home: ${how} answers the press and is sent once${fails ? ', and the tour closes when it fails' : ''}`, async ({ page }) => {
      const api = await mockHousehold(page, withOnboarding(homeDue))
      await addRoutes(page, [loanScheduleRoute(), fails ? errorRoute('PATCH', ENDED, 500, 'Made-up failure') : apiRoute('PATCH', ENDED, homeDue.user)])
      let release = (): void => undefined
      const held = new Promise<void>((resolve) => (release = resolve))
      await page.route((url) => url.pathname === `/api/v1${ENDED}`, async (route) => {
        sent += 1
        await held
        return route.fallback()
      })
      let sent = 0
      await page.goto('/')
      for (let at = 1; at < first; at += 1) {
        await step(page, at)
        await nextStep(page)
      }
      await step(page, first)
      const button = (label: string | RegExp): Locator => tour(page).getByRole('button', { name: label, exact: true })
      const pressed = button(name)
      await finishMoves(page)
      if (onPhone(page))
        for (const label of ['Skip', 'Previous', first === 8 ? 'Get started' : 'Next']) {
          const { width, height } = (await button(label).boundingBox())!
          expect([width >= 44, height >= 44], `${label}, ${width} by ${height}`).toEqual([true, true])
        }
      if (how === 'Escape') {
        await page.keyboard.press('Escape')
        await page.keyboard.press('Escape')
      } else
        await pressed.evaluate((el) => {
          (el as HTMLElement).click()
          ;(el as HTMLElement).click()
        })
      const saving = tour(page).getByRole('button', { name: 'Saving…' })
      await expect(saving).toHaveCount(1)
      await expect(saving).toBeFocused()
      // The other one, and Previous, are off.
      for (const other of ['Skip', 'Previous', 'Next', 'Get started']) if (await button(other).count()) await expect(button(other), other).toBeDisabled()
      await page.keyboard.press('Escape')
      await page.keyboard.press('Enter')
      await saving.click({ force: true })
      await expect(tour(page)).toBeVisible()
      await expect.poll(() => sent).toBe(1)
      release()
      await expect(tour(page)).toHaveCount(0)
      await page.waitForLoadState('networkidle')
      expect([sent, api.count('PATCH', ENDED)]).toEqual([1, 1])
    })

// ─── AC27: what Home asks for ────────────────────────────────────────────────────────────────────

const MONTH = 'start_date=2026-03-01T00%3A00%3A00Z&end_date=2026-03-12T23%3A59%3A59.999999Z'
for (const [what, main, tag] of [['nothing chosen', false, false], ['a main account', true, false], ['a tag', false, true], ['a main account and a tag', true, true]] as const) {
  test(`same requests: opening Home asks for what it did before, once each, with ${what}`, async ({ page }) => {
    const asked: string[] = []
    page.on('request', (request) => {
      const url = new URL(request.url())
      if (url.pathname.startsWith('/api/v1/')) asked.push(`${request.method()} ${url.pathname.replace('/api/v1', '')}${url.search}`)
    })
    await openHome(page, main ? withMainAccount(homeDue) : homeDue, tag ? '/?tag=41' : '/')
    await more(page).click()
    await page.waitForLoadState('networkidle')
    expect(asked.sort()).toEqual([
      'GET /accounts/?is_active=true&limit=1000',
      'GET /allocations/?limit=1000&offset=0',
      'GET /auth/me',
      'GET /dashboard/comparison',
      'GET /dashboard/quick-balances',
      `GET /dashboard/snapshot${tag ? '?tag=41' : ''}`,
      `GET /forecast/timeline?horizon=60d&estimate=true${tag ? '&tag=41' : ''}${main ? '&account_id=11' : ''}`,
      'GET /tags/',
      `GET /transactions/summary/period?${MONTH}${tag ? '&tag=41' : ''}`,
    ])
  })
}
