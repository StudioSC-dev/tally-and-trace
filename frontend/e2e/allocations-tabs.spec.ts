// STU-686: the Allocations tab bar (Recurring, Budgets, Savings, Wishlist) sits on one row on a phone. Below `sm` it
// is a four-column grid of equal cells, so no tab wraps, clips or scrolls at 390px or 360px; from `sm` up the tabs keep
// their desktop size. The tabs sit straight under the page header, with no bordered box and no helper line. Their
// semantics are unchanged: pressed buttons (`Segment`, `aria-pressed`) and the `?tab=` URL contract that
// `recurring-search.cjs` checks. The API is faked in the browser with the shared household fixture; there is no backend.
import { expect, test } from '@playwright/test'
import type { Locator, Page } from '@playwright/test'
import type { WishlistPlan } from '@tally-trace/shared'
import { offeredBy, pressable, showDue } from './support/dueOffers'
import { dueRowRoutes, household, householdDialogRoutes, householdViewRoutes, householdWishlist, householdWishlistRoutes, limitedRecurring, mockHousehold, reviewPlanEntry, withDueRows } from './support/fixtures/household'
import type { DuePartName, HouseholdData } from './support/fixtures/household'
import { PLAN_OK } from './support/fixtures/wishlistPlan'
import { addRoutes, apiRoute, errorRoute } from './support/mockApi'
import { shot } from './support/shot'
import { DUE_URL, expandDue, filterDue, onPhone } from './support/transactions'
import type { DueFilter } from './support/transactions'
import { openWish, wishRow } from './support/wishlist'

/** The four tabs in order, the `?tab=` value that opens each, and a line only its panel shows (fixture data). */
const TABS = [
  { key: 'recurring', label: 'Recurring', panel: (page: Page): Locator => page.getByTestId('recurring-search') },
  { key: 'budgets', label: 'Budgets', panel: (page: Page): Locator => page.locator('main').getByText('Groceries', { exact: true }) },
  { key: 'savings', label: 'Savings', panel: (page: Page): Locator => page.locator('main').getByText('Emergency fund', { exact: true }) },
  { key: 'wishlist', label: 'Wishlist', panel: (page: Page): Locator => page.locator('main').getByText('Work laptop', { exact: true }) },
] as const
type TabCase = (typeof TABS)[number]
const LABELS = TABS.map((t) => t.label)

/** Every supported `?tab=` value and the tab it selects: `subscriptions` is the older name for Recurring. */
const QUERIES: readonly { query: string; tab: TabCase }[] = [
  { query: 'recurring', tab: TABS[0] },
  { query: 'subscriptions', tab: TABS[0] },
  { query: 'budgets', tab: TABS[1] },
  { query: 'savings', tab: TABS[2] },
  { query: 'wishlist', tab: TABS[3] },
]

/** The fill of a choice on its own (`--sunken`, #D9E1D6) and its 1px edge (`--line-strong`, #748870) as computed styles. */
const SUNKEN = 'rgb(217, 225, 214)'
const EDGE = 'rgb(116, 136, 112) 0px 0px 0px 1px inset'

/** The smallest tap target on a coarse pointer (docs/design-system.md rule 9). */
const MIN_TARGET = 44
/** The tallest the desktop bar may be: one row of tabs. */
const DESKTOP_BAR_MAX = 56

const notPhone = (name: string): boolean => name !== 'phone'

async function open(page: Page, query: string | null): Promise<void> {
  await mockHousehold(page, household)
  await addRoutes(page, [...householdViewRoutes(household), ...householdWishlistRoutes()])
  await page.goto(query === null ? '/allocations' : `/allocations?tab=${query}`)
  await expect(page.getByRole('heading', { level: 1, name: 'Plans' })).toBeVisible({ timeout: 15_000 })
  await page.waitForLoadState('networkidle')
  await page.evaluate(() => document.fonts.ready)
  await page.mouse.move(0, 0)
}

const barOf = (page: Page): Locator => page.locator('main nav').filter({ has: page.getByRole('button', { name: 'Recurring', exact: true }) })
const tabsOf = (page: Page): Locator => barOf(page).getByRole('button')
const tabOf = (page: Page, label: string): Locator => barOf(page).getByRole('button', { name: label, exact: true })

/** One tab's box, its own overflow and its label's laid-out text box (a Range over its contents). */
interface TabMetrics {
  label: string
  left: number
  right: number
  top: number
  width: number
  height: number
  scrollWidth: number
  clientWidth: number
  textOverflow: string
  textLeft: number
  textRight: number
  textWidth: number
}

const measure = (page: Page): Promise<TabMetrics[]> =>
  tabsOf(page).evaluateAll((all) =>
    all.map((e) => {
      const box = e.getBoundingClientRect()
      const range = document.createRange()
      range.selectNodeContents(e)
      const text = range.getBoundingClientRect()
      return {
        label: (e.textContent ?? '').trim(),
        left: box.left,
        right: box.right,
        top: box.top,
        width: box.width,
        height: box.height,
        scrollWidth: e.scrollWidth,
        clientWidth: e.clientWidth,
        textOverflow: getComputedStyle(e).textOverflow,
        textLeft: text.left,
        textRight: text.right,
        textWidth: text.width,
      }
    }),
  )

/** The bar's own overflow and height, and the border widths of the element that holds it. */
const barMetrics = (page: Page): Promise<{ scrollWidth: number; clientWidth: number; height: number; parentBorder: string[] }> =>
  barOf(page).evaluate((bar) => {
    const parent = bar.parentElement
    const cs = parent ? getComputedStyle(parent) : null
    return {
      scrollWidth: bar.scrollWidth,
      clientWidth: bar.clientWidth,
      height: bar.getBoundingClientRect().height,
      parentBorder: cs ? [cs.borderTopWidth, cs.borderRightWidth, cs.borderBottomWidth, cs.borderLeftWidth] : [],
    }
  })

const docWidth = (page: Page): Promise<number> => page.evaluate(() => document.documentElement.scrollWidth)
const spread = (values: number[]): number => Math.max(...values) - Math.min(...values)

/** The AC1 checks: four tabs, in order, on one row, at one height and one width. */
async function expectOneRow(page: Page, view: string): Promise<void> {
  const tabs = await measure(page)
  expect(tabs.map((t) => t.label), `${view}: the four tabs, in order`).toEqual(LABELS)
  expect(spread(tabs.map((t) => t.top)), `${view}: the tabs' tops are within 1px (one row): ${tabs.map((t) => t.top).join(', ')}`).toBeLessThanOrEqual(1)
  expect(spread(tabs.map((t) => t.height)), `${view}: the tabs have one height: ${tabs.map((t) => t.height).join(', ')}`).toBeLessThanOrEqual(0.5)
  expect(spread(tabs.map((t) => t.width)), `${view}: the tabs' widths are within 1px: ${tabs.map((t) => t.width).join(', ')}`).toBeLessThanOrEqual(1)
}

/** The AC2 checks against a viewport `width` wide: every tab in view, none scrolling, every label whole. */
async function expectNoneClipped(page: Page, view: string, width: number): Promise<void> {
  const tabs = await measure(page)
  expect(tabs.length, `${view}: four tabs measured`).toBe(4)
  for (const t of tabs) {
    expect(t.left, `${view}: ${t.label} starts at or right of x 0`).toBeGreaterThanOrEqual(0)
    expect(t.right, `${view}: ${t.label} ends at or left of x ${width}`).toBeLessThanOrEqual(width)
    expect(t.scrollWidth, `${view}: ${t.label} does not overflow its own box`).toBeLessThanOrEqual(t.clientWidth)
    expect(t.textOverflow, `${view}: ${t.label} is not ellipsised`).not.toBe('ellipsis')
    expect(t.textWidth, `${view}: ${t.label}'s text (${t.textWidth}px) fits its tab (${t.width}px)`).toBeLessThanOrEqual(t.width)
    expect(t.textLeft >= t.left && t.textRight <= t.right, `${view}: ${t.label}'s text lies inside its tab (${t.textLeft}-${t.textRight} in ${t.left}-${t.right})`).toBe(true)
  }
}

/** The AC3 checks against a viewport `width` wide: the page does not scroll sideways and the bar is not a scroller. */
async function expectNoSideScroll(page: Page, view: string, width: number): Promise<void> {
  expect(await docWidth(page), `${view}: the document is at most ${width}px wide`).toBeLessThanOrEqual(width)
  const bar = await barMetrics(page)
  expect(bar.scrollWidth, `${view}: the tab bar's content fits it (${bar.scrollWidth} <= ${bar.clientWidth})`).toBeLessThanOrEqual(bar.clientWidth)
}

for (const view of TABS) {
  test(`allocations tabs sit on one row at 390: ${view.key}`, async ({ page }, testInfo) => {
    test.skip(notPhone(testInfo.project.name), 'AC1 is a phone check')
    await open(page, view.key)
    await expect(tabOf(page, view.label)).toHaveAttribute('aria-pressed', 'true')
    expect(page.viewportSize()?.width, 'the phone viewport').toBe(390)
    await expectOneRow(page, view.key)
    await shot(page, `one-row-390-${view.key}`)
  })
}

for (const view of TABS) {
  test(`no tab is clipped or truncated: ${view.key}`, async ({ page }, testInfo) => {
    test.skip(notPhone(testInfo.project.name), 'AC2 is a phone check')
    await open(page, view.key)
    await expect(tabOf(page, view.label)).toHaveAttribute('aria-pressed', 'true')
    await expectNoneClipped(page, view.key, 390)
    await shot(page, `not-clipped-390-${view.key}`)
  })
}

for (const view of TABS) {
  test(`no horizontal scroll from the tab bar: ${view.key}`, async ({ page }, testInfo) => {
    test.skip(notPhone(testInfo.project.name), 'AC3 is a phone check')
    await open(page, view.key)
    await expect(tabOf(page, view.label)).toHaveAttribute('aria-pressed', 'true')
    await expectNoSideScroll(page, view.key, 390)
    await shot(page, `no-side-scroll-390-${view.key}`)
  })
}

for (const view of TABS) {
  test(`tabs still fit at 360 wide: ${view.key}`, async ({ page }, testInfo) => {
    test.skip(notPhone(testInfo.project.name), 'AC4 is a phone check')
    await page.setViewportSize({ width: 360, height: 740 })
    await open(page, view.key)
    await expect(tabOf(page, view.label)).toHaveAttribute('aria-pressed', 'true')
    expect(page.viewportSize()?.width, 'the narrow phone viewport').toBe(360)
    await expectOneRow(page, `${view.key} at 360`)
    await expectNoneClipped(page, `${view.key} at 360`, 360)
    await expectNoSideScroll(page, `${view.key} at 360`, 360)
    await shot(page, `fit-360-${view.key}`)
  })
}

test('tabs are touch-sized and one row on desktop: phone 390', async ({ page }, testInfo) => {
  test.skip(notPhone(testInfo.project.name), 'the 44px floor applies to the phone')
  await open(page, null)
  const tabs = await measure(page)
  expect(tabs.map((t) => t.label), 'the four tabs').toEqual(LABELS)
  for (const t of tabs) {
    expect(t.height, `${t.label} is at least ${MIN_TARGET}px high`).toBeGreaterThanOrEqual(MIN_TARGET)
    expect(t.width, `${t.label} is at least ${MIN_TARGET}px wide`).toBeGreaterThanOrEqual(MIN_TARGET)
  }
  await shot(page, 'touch-sized-390')
})

test('tabs are touch-sized and one row on desktop: desktop 1440', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop', 'the desktop row is a 1440px check')
  await open(page, null)
  expect(page.viewportSize()?.width, 'the desktop viewport').toBe(1440)
  const tabs = await measure(page)
  expect(tabs.map((t) => t.label), 'the four tabs').toEqual(LABELS)
  expect(spread(tabs.map((t) => t.top)), `the tabs share one row: ${tabs.map((t) => t.top).join(', ')}`).toBeLessThanOrEqual(1)
  expect((await barMetrics(page)).height, `the bar is at most ${DESKTOP_BAR_MAX}px high`).toBeLessThanOrEqual(DESKTOP_BAR_MAX)
  await shot(page, 'one-row-1440')
})

for (const view of TABS) {
  test(`tab bar has no helper copy: ${view.key}`, async ({ page }) => {
    await open(page, view.key)
    await expect(tabOf(page, view.label)).toHaveAttribute('aria-pressed', 'true')
    await expect(page.getByText('Switch tabs to view')).toHaveCount(0)
    expect((await barMetrics(page)).parentBorder, "the tab bar's parent has no border").toEqual(['0px', '0px', '0px', '0px'])
    await shot(page, `no-helper-${view.key}`)
  })
}

/** Asserts that `selected` is the only pressed tab and that only its panel is shown. */
async function expectSelected(page: Page, selected: TabCase, how: string): Promise<void> {
  await expect(tabOf(page, selected.label)).toHaveAttribute('aria-pressed', 'true')
  expect(await tabsOf(page).evaluateAll((all) => all.map((e) => e.getAttribute('aria-pressed'))), `${how}: aria-pressed is set on ${selected.label} only`).toEqual(TABS.map((t) => String(t.key === selected.key)))
  await expect(selected.panel(page).first()).toBeVisible()
  for (const other of TABS.filter((t) => t.key !== selected.key)) {
    await expect(other.panel(page), `${how}: the ${other.label} panel is not shown`).toHaveCount(0)
  }
}

for (const q of QUERIES) {
  test(`tab switching still works: ?tab=${q.query} selects ${q.tab.label}`, async ({ page }) => {
    await open(page, q.query)
    await expectSelected(page, q.tab, `?tab=${q.query}`)
    await shot(page, `switch-query-${q.query}`)
  })
}

for (const target of TABS) {
  test(`tab switching still works: clicking ${target.label}`, async ({ page }) => {
    // Start on another tab, so the click is what selects the target.
    const start = target.key === 'wishlist' ? 'recurring' : 'wishlist'
    await open(page, start)
    await expect(tabOf(page, target.label)).toHaveAttribute('aria-pressed', 'false')
    await tabOf(page, target.label).click()
    await expectSelected(page, target, `after clicking ${target.label}`)
    await shot(page, `switch-click-${target.key}`)
  })
}

for (const view of TABS) {
  test(`selected tab uses the selection rule: ${view.key}`, async ({ page }) => {
    await open(page, view.key)
    const tab = tabOf(page, view.label)
    await expect(tab).toHaveAttribute('aria-pressed', 'true')
    await expect.poll(() => tab.evaluate((e) => getComputedStyle(e).backgroundColor), `${view.label} has the sunken fill`).toBe(SUNKEN)
    await expect.poll(() => tab.evaluate((e) => getComputedStyle(e).boxShadow), `${view.label} has the 1px edge, inset`).toBe(EDGE)
    await shot(page, `selection-rule-${view.key}`)
  })
}

// ─── The due list: what each row offers (STU-993) ───────────────────────────────────────────────

const CHANGE = ['Change amount or account', 'Change date', 'Edit recurring entry']
interface Choices {
  name: string
  part: DuePartName
  tab: DueFilter
  title: string
  /** Its buttons before the change, as that version drew them. Its opener, where it had one, isn't among them. */
  was: readonly string[]
  main: string | null
  menu: readonly string[]
  /** What a press opens: the details with these buttons beside the main one and the menu's, or a dialog of its own. */
  opens: readonly string[] | 'the transaction' | 'the review' | 'nothing'
}
const CARD_STATEMENT = 'HSBC Red Mastercard statement'
/** `was` was read off the list as a2628a1b drew it, with these same rows. */
const EACH_KIND: readonly Choices[] = [
  { name: 'an overdue entry', part: 'overduePayable', tab: 'due', title: 'Emergency fund top-up', was: ['Mark paid', 'Change date'], main: 'Mark paid', menu: CHANGE, opens: ['View account'] },
  { name: 'one the reader can not record', part: 'payableNoRecord', tab: 'due', title: 'Rent', was: [], main: null, menu: ['Edit recurring entry'], opens: ['View account'] },
  { name: "someone else's payment", part: 'limitedPayable', tab: 'due', title: "Jun's water refill", was: [], main: null, menu: [], opens: 'nothing' },
  { name: "someone else's card charge", part: 'limitedCharge', tab: 'due', title: "Jun's streaming add-on", was: [], main: null, menu: [], opens: 'nothing' },
  { name: 'a missed entry', part: 'missed', tab: 'due', title: 'HMO dependent add-on', was: ['Mark paid', 'Change date'], main: 'Mark paid', menu: CHANGE, opens: ['View account'] },
  { name: 'a missed one the reader can not record', part: 'missedNoRecord', tab: 'due', title: 'Maynilad water', was: [], main: null, menu: ['Edit recurring entry'], opens: ['View account'] },
  { name: 'a held payment', part: 'tied', tab: 'due', title: 'Meralco February bill, pending', was: ['Mark posted'], main: 'Mark posted', menu: [], opens: 'the transaction' },
  { name: 'a held payment to read', part: 'tiedReadOnly', tab: 'due', title: 'Globe Postpaid, pending', was: [], main: null, menu: [], opens: 'nothing' },
  { name: 'a charged subscription', part: 'charged', tab: 'due', title: 'Netflix Standard', was: ['Posted'], main: 'Posted', menu: [], opens: 'the transaction' },
  { name: 'a statement', part: 'statement', tab: 'due', title: CARD_STATEMENT, was: ['Pay'], main: 'Pay', menu: [], opens: ['View account'] },
  { name: 'a statement with a month to post', part: 'statementPostable', tab: 'due', title: CARD_STATEMENT, was: ['Post due installments now', 'Pay'], main: 'Pay', menu: [], opens: ['Post due installments now', 'View account'] },
  { name: 'a statement of months only', part: 'statementUnpostedOnly', tab: 'due', title: 'HSBC Red Mastercard', was: [], main: null, menu: [], opens: ['View account'] },
  { name: 'a pending purchase', part: 'oneOff', tab: 'not-posted', title: 'Lazada order, pending', was: ['Mark posted'], main: 'Mark posted', menu: [], opens: 'the transaction' },
  { name: 'a pending purchase to read', part: 'oneOffReadOnly', tab: 'not-posted', title: 'Shopee order, pending', was: [], main: null, menu: [], opens: 'nothing' },
  { name: 'a pending purchase to edit', part: 'editOnly', tab: 'not-posted', title: 'Office supplies, pending', was: [], main: null, menu: [], opens: 'the transaction' },
  { name: 'a transfer to an account that is gone', part: 'transferLocked', tab: 'not-posted', title: 'Move to closed account', was: ['Mark posted'], main: 'Mark posted', menu: [], opens: 'nothing' },
  { name: 'an upcoming bill', part: 'occurrence', tab: 'upcoming', title: 'Palengke run', was: ['Mark paid', 'Change date'], main: 'Mark paid', menu: CHANGE, opens: ['View account'] },
  { name: 'upcoming income', part: 'incomeOccurrence', tab: 'upcoming', title: 'Payroll', was: ['Mark received', 'Change date'], main: 'Mark received', menu: CHANGE, opens: ['View account'] },
  { name: 'one that can only move', part: 'occurrenceNotRecordable', tab: 'upcoming', title: 'Yaya salary', was: ['Change date'], main: null, menu: ['Change date', 'Edit recurring entry'], opens: ['View account'] },
  { name: 'an upcoming transaction', part: 'upcomingFull', tab: 'upcoming', title: 'Condo dues', was: [], main: null, menu: [], opens: 'the transaction' },
  { name: "someone else's upcoming one", part: 'upcomingLimited', tab: 'upcoming', title: "Jun's dentist", was: [], main: null, menu: [], opens: 'the transaction' },
  { name: 'a card subscription', part: 'subscription', tab: 'subscriptions', title: 'Spotify Duo', was: ['Charged', 'Posted', 'Change date'], main: 'Charged', menu: CHANGE, opens: ['Posted', 'View account'] },
  { name: 'a subscription to read', part: 'subscriptionNotRecordable', tab: 'subscriptions', title: 'Netflix Standard', was: [], main: null, menu: ['Edit recurring entry'], opens: ['View account'] },
  { name: 'an installment to review', part: 'planReview', tab: 'installments', title: 'Laptop, 12 months', was: ['Review', 'Charged', 'Posted', 'Change date'], main: 'Review', menu: CHANGE, opens: 'the review' },
  // These three have no entry of the reader's to edit, and so no account to view.
  { name: 'an installment with nothing left to charge', part: 'planNoNext', tab: 'installments', title: 'Rice cooker, 6 months', was: [], main: null, menu: [], opens: [] },
  { name: 'an installment someone else reviews', part: 'planNoReviewRight', tab: 'installments', title: 'Aircon, 12 months', was: ['Change date'], main: null, menu: ['Change date'], opens: [] },
  { name: 'an installment that posts by itself', part: 'planIneligible', tab: 'installments', title: 'Sofa, 12 months', was: ['Change date'], main: null, menu: ['Change date'], opens: [] },
]
/** What a row may offer that it didn't: the one more way into the same form, and what was one press away on the entry's own row or the account's. */
const NEW = ['Close', 'Change amount or account', 'Edit recurring entry', 'View account']

for (const kind of EACH_KIND) {
  test(`few choices: ${kind.name}`, async ({ page }) => {
    const data = withDueRows(household, [kind.part])
    await mockHousehold(page, data)
    await addRoutes(page, [...householdDialogRoutes(data), ...dueRowRoutes(data), ...householdWishlistRoutes()])
    await page.goto(DUE_URL)
    await expandDue(page)
    const rows = (await showDue(page, kind.tab)).getByTestId('due-row')
    await expect(rows).toHaveCount(1)
    await expect(rows.getByTestId('due-name')).toHaveText(kind.title)
    const offered = await offeredBy(page, rows)
    const { main, menu, opens } = kind

    // On the row: its name where a press opens something, its one button, and More where there is more. Never two buttons.
    const wide = !onPhone(page)
    expect(offered.row).toEqual([
      ...(opens === 'nothing' ? [] : [kind.title]),
      ...(main === null ? [] : [wide ? main : `${main}: ${kind.title}`]),
      ...(wide && menu.length > 0 ? [`More for ${kind.title}`] : []),
    ])
    expect(offered.menu).toEqual(wide ? menu : [])
    expect(menu.length, 'three at most, and never the first alone').toBeLessThanOrEqual(3)
    expect(menu).not.toEqual(['Change amount or account'])

    // In what it opens: a phone has no menu, so the details hold all of it.
    if (Array.isArray(opens)) {
      const [first, ...rest] = [...(main === null ? [] : [main]), ...opens]
      const inside = main === null ? ['Close', ...menu, ...opens] : ['Close', first, ...rest.filter((name) => name !== 'View account'), ...menu, 'View account']
      expect(offered.inside).toEqual(inside)
    } else if (opens === 'the review') expect(offered.inside).toEqual(expect.arrayContaining(['Charged', 'Posted', ...menu]))
    else if (opens === 'the transaction') expect(offered.inside[0]).toBe('Close actions modal')
    else expect(offered.inside).toEqual([])

    // Nothing is lost, and nothing is there that was not.
    const said = [...(main === null ? [] : [main]), ...offered.menu, ...(Array.isArray(opens) || opens === 'the review' ? offered.inside : [])]
    expect(said).toEqual(expect.arrayContaining([...kind.was]))
    if (Array.isArray(opens)) expect([...new Set(said)].filter((name) => !kind.was.includes(name) && !NEW.includes(name))).toEqual([])
  })
}

// ─── All recurring entries: what each row offers ────────────────────────────────────────────────

type Entry = HouseholdData['entries'][number]
/** One of the household's own entries, changed. */
const own = (name: string, more: object = {}): Entry => ({ ...household.entries.find((e) => e.view === 'full' && e.name === name)!, ...more }) as Entry
const months = (more: Partial<typeof reviewPlanEntry>): Entry => ({ ...reviewPlanEntry, ...more })
const PAID_OFF = { max_occurrences: 0, occurrences_paid: 12, is_active: false }
const READ_ONLY = { can_edit: false, can_delete: false, can_post: false }

/** `was` is each entry's buttons in the lists this one replaced, where the press on its name opened its form. */
const EACH_ENTRY: readonly { name: string; entry: Entry; was: readonly string[]; main: string | null; menu: readonly string[]; more: readonly string[]; opens?: false; archived?: true }[] = [
  { name: 'a bill', entry: own('Meralco'), was: ['Mark paid'], main: 'Mark paid', menu: CHANGE, more: [] },
  { name: 'income', entry: own('Payroll'), was: ['Mark received'], main: 'Mark received', menu: CHANGE, more: [] },
  { name: 'a card subscription', entry: own('Netflix Standard'), was: ['Charged', 'Posted'], main: 'Charged', menu: CHANGE, more: [] },
  { name: 'an installment not reviewed', entry: months({ auto_post_enabled: false, installment_reviewed: false }), was: ['Review', 'Charged', 'Posted'], main: 'Review', menu: CHANGE, more: [] },
  { name: 'an installment that posts by itself', entry: months({ auto_post_enabled: true, installment_reviewed: true }), was: ['Turn off', 'Charged', 'Posted'], main: 'Charged', menu: CHANGE, more: ['Turn off auto-post'] },
  { name: 'an installment turned off', entry: months({ auto_post_enabled: false, installment_reviewed: true }), was: ['Review', 'Charged', 'Posted'], main: 'Charged', menu: CHANGE, more: ['Turn on auto-post'] },
  { name: 'a paused entry', entry: own('Meralco', { is_active: false }), was: [], main: null, menu: ['Edit recurring entry'], more: [] },
  { name: 'an installment paid in full', entry: months({ ...PAID_OFF, archived: false, archive_state: null }), was: ['Archive'], main: null, menu: ['Edit recurring entry'], more: ['Archive'] },
  { name: 'an archived installment', entry: months({ ...PAID_OFF, archived: true, archive_state: 'archived' }), was: ['Unarchive'], main: null, menu: ['Edit recurring entry'], more: ['Unarchive'], archived: true },
  { name: 'one the reader can only delete', entry: own('Meralco', { permissions: { ...READ_ONLY, can_delete: true } }), was: ['Delete recurring entry'], main: 'Delete recurring entry', menu: [], more: [], opens: false },
  { name: 'one to read', entry: own('Meralco', { permissions: READ_ONLY }), was: [], main: null, menu: [], more: [], opens: false },
  { name: "someone else's", entry: { ...limitedRecurring[0], permissions: { ...limitedRecurring[0].permissions, can_delete: false } }, was: [], main: null, menu: [], more: [], opens: false },
  { name: "someone else's that the reader can delete", entry: { ...limitedRecurring[0], permissions: { ...limitedRecurring[0].permissions, can_delete: true } }, was: ['Delete recurring entry'], main: 'Delete recurring entry', menu: [], more: [], opens: false },
]
/** What an entry's menu and details have that its row had not: its date, and the ways into the forms it had. */
const NEW_ON_ENTRIES = [...NEW, 'Change date']
/** The same button by a fuller name. */
const RENAMED: Readonly<Record<string, readonly string[]>> = { 'Turn off': ['Turn off auto-post'], Review: ['Review', 'Turn on auto-post'] }

for (const { name, entry, was, main, menu, more, opens = true, archived = false } of EACH_ENTRY) {
  test(`few choices: in the list of recurring entries, ${name}`, async ({ page }) => {
    await openRecurring(page, { ...household, entries: [entry] })
    if (archived) await page.getByTestId(/-archived-toggle$/).click()
    const row = page.getByTestId('recurring-list').getByTestId('due-row')
    await expect(row).toHaveCount(1)
    const title = await row.getByTestId('due-name').innerText()
    const offered = await offeredBy(page, row)

    const wide = !onPhone(page)
    // Delete keeps its words on a phone. Every other main button is a check there.
    expect(offered.row).toEqual([
      ...(opens ? [title] : []),
      ...(main === null ? [] : [wide || !opens ? main : `${main}: ${title}`]),
      ...(wide && menu.length > 0 ? [`More for ${title}`] : []),
    ])
    expect(offered.menu).toEqual(wide ? menu : [])
    const others = was.includes('Posted') ? (main === 'Review' ? ['Charged', 'Posted'] : ['Posted']) : []
    expect(offered.inside).toEqual(opens ? ['Close', ...(main === null ? [] : [main]), ...others, ...menu, ...more, 'View account'] : [])

    // Nothing is lost, and nothing is there that was not.
    const said = [...new Set([...(main === null ? [] : [main]), ...offered.menu, ...offered.inside])]
    for (const button of was) expect(said.filter((one) => (RENAMED[button] ?? [button]).includes(one)), button).toHaveLength(1)
    const kept = was.flatMap((button) => RENAMED[button] ?? [button])
    expect(said.filter((one) => !kept.includes(one) && !NEW_ON_ENTRIES.includes(one))).toEqual([])
  })
}

// ─── The wishlist: one action on a row, the others in the item it opens ─────────────────────────

const [WISH] = householdWishlist
for (const { name, more, main, inside } of [
  { name: 'an item', more: {}, main: 'Mark purchased', inside: ['Edit', 'Create savings goal', 'Create budget', 'Delete'] },
  { name: 'an item with a link', more: { url: 'https://shop.example.com/work-laptop' }, main: 'Mark purchased', inside: ['Edit', 'Create savings goal', 'Create budget', 'Delete'] },
  { name: 'a purchased item', more: { is_purchased: true, purchased_at: '2026-03-02T09:00:00Z' }, main: 'Not purchased', inside: ['Edit', 'Delete'] },
]) {
  test(`few choices: on the wishlist, ${name}`, async ({ page }) => {
    const item = { ...WISH, ...more }
    await mockHousehold(page, household)
    await addRoutes(page, [...householdDialogRoutes(household), ...householdWishlistRoutes([item])])
    await page.goto('/allocations?tab=wishlist')
    await page.getByLabel('Show purchased').check()
    const row = wishRow(page, WISH.name)
    await expect(row).toHaveCount(1)
    // A phone has a check in place of "Mark purchased", and no other button either.
    expect(await pressable(row)).toEqual([WISH.name, onPhone(page) && !item.is_purchased ? `${main}: ${WISH.name}` : main])

    const opened = await openWish(page, WISH.name)
    expect(await pressable(opened.getByTestId('wishlist-details-actions'))).toEqual([main, ...inside])
    expect(await pressable(opened)).toEqual(['Close', ...('url' in item && item.url ? ['Link'] : []), main, ...inside])
    // One button leads.
    await expect(opened.locator('.button-primary')).toHaveText([main], { useInnerText: true })
  })
}

// ─── AC21 ───────────────────────────────────────────────────────────────────────────────────────

/** Opens Recurring with `data`; the paths in `down` answer 500 until the test takes them out. */
async function openRecurring(page: Page, data: HouseholdData, down = new Set<string>()): Promise<void> {
  await mockHousehold(page, data)
  await addRoutes(page, [...householdDialogRoutes(data), ...dueRowRoutes(data), ...householdWishlistRoutes()])
  await page.route('**/api/v1/**', (route) =>
    route.request().method() === 'GET' && down.has(new URL(route.request().url()).pathname.replace('/api/v1', '')) ? route.fulfill({ status: 500, json: { detail: 'boom' } }) : route.fallback())
  await page.goto(DUE_URL)
  await expect(page.getByTestId('due-section')).toBeVisible()
  await page.waitForLoadState('networkidle')
}
const WITH_ALL = withDueRows(household, ['overduePayable', 'statement', 'occurrence', 'planReview'])

test('two currencies give two lines and never one sum', async ({ page }) => {
  const [first] = WITH_ALL.due.payables.filter((p) => p.view !== 'limited')
  await openRecurring(page, { ...WITH_ALL, due: { ...WITH_ALL.due, payables: [first, { ...first, source_id: 9901, name: 'Server', currency: 'USD', amount: 25.5 }] } })
  const toPay = page.getByTestId('to-pay')
  await expect(toPay.getByTestId('to-pay-total')).toHaveText('₱10,000.00')
  await expect(toPay.getByTestId('to-pay-other')).toHaveText(['$25.50'])
  await expect(toPay).toContainText('To pay by Mar 15')
})

test('a failed part leaves the others working: the due list', async ({ page }) => {
  const down = new Set(['/dashboard/due'])
  await openRecurring(page, WITH_ALL, down)
  await expect(page.getByTestId('due-load-failed')).toContainText('Could not load what is due.')
  await expect(page.getByTestId('to-pay-unknown'), 'no total is said').toHaveText('—')
  await expect(page.getByTestId('to-pay-total')).toHaveCount(0)
  // The installments are read on their own, and so are the entries below.
  await filterDue(page, 'installments')
  await expect(page.getByTestId('due-panel-installments').getByTestId('due-name')).toHaveText(['Laptop, 12 months'])
  await expect(page.locator('[data-testid^="kind-section-"]').first()).toBeVisible()
  await page.getByTestId('entry-charged-button').first().click()
  await expect(page.getByTestId('mark-paid-dialog')).toBeVisible()
  await page.keyboard.press('Escape')

  down.clear()
  await page.getByTestId('due-load-failed').getByRole('button', { name: 'Try again' }).click()
  await expect(page.getByTestId('to-pay-total')).toHaveText('₱10,000.00')
  await expect(page.getByTestId('due-load-failed')).toHaveCount(0)
  await filterDue(page, 'due')
  await expect(page.getByTestId('due-panel-due').getByTestId('due-row')).toHaveCount(2)
})

test('a failed part leaves the others working: the installments', async ({ page }) => {
  const down = new Set(['/budget-entries/installment-plans'])
  await openRecurring(page, WITH_ALL, down)
  await expect(page.getByTestId('to-pay-total')).toHaveText('₱10,000.00')
  await expect(page.getByTestId('due-panel-due').getByTestId('due-row')).toHaveCount(2)
  await filterDue(page, 'installments')
  await expect(page.getByTestId('due-plans-error')).toContainText('Could not load the installment plans.')
  down.clear()
  await page.getByTestId('due-plans-retry').click()
  await expect(page.getByTestId('due-panel-installments').getByTestId('due-name')).toHaveText(['Laptop, 12 months'])
})

test('a failed part leaves the others working: the recurring entries', async ({ page }) => {
  const down = new Set(['/budget-entries/'])
  await openRecurring(page, WITH_ALL, down)
  // What a missed date of an entry adds up to can't be known without them, so no total is said. The rows are there.
  await expect(page.getByTestId('to-pay-unknown')).toBeVisible()
  await expect(page.getByTestId('due-panel-due').getByTestId('due-row')).toHaveCount(2)
  const failed = page.getByTestId('recurring-load-error')
  await expect(failed).toContainText("Couldn't load your recurring entries")
  await page.getByTestId('due-mark-paid').first().click()
  await expect(page.getByTestId('mark-paid-dialog')).toBeVisible()
  await page.keyboard.press('Escape')
  await tabOf(page, 'Budgets').click()
  await expect(TABS[1].panel(page)).toBeVisible()
  // The list below the due list has its own way back.
  await tabOf(page, 'Recurring').click()
  await expect(failed).toBeVisible()
  await expect(page.getByTestId('recurring-list').getByTestId('due-row')).toHaveCount(0)
  down.clear()
  await failed.getByRole('button', { name: 'Try again', exact: true }).click()
  await expect(page.getByTestId('recurring-list').getByTestId('due-row').first()).toBeVisible()
  await expect(failed).toHaveCount(0)
})

/** Opens the Wishlist with one of its reads failing, until `mend` is called. */
async function openWishlist(page: Page, down: string): Promise<{ mend: () => Promise<void> }> {
  await mockHousehold(page, household)
  const answers = [...householdWishlistRoutes(), apiRoute<WishlistPlan>('GET', '/wishlist/plan', PLAN_OK)]
  await addRoutes(page, [...householdDialogRoutes(household), ...answers, errorRoute('GET', down, 500, 'boom')])
  await page.goto('/allocations?tab=wishlist')
  await expect(page.getByTestId('wishlist-panel')).toBeVisible()
  return { mend: async () => void (await addRoutes(page, answers)) }
}

test('a failed part leaves the others working: the wishlist', async ({ page }) => {
  const { mend } = await openWishlist(page, '/wishlist/')
  await expect(page.getByTestId('wishlist-error')).toContainText("Couldn't load your wishlist")
  // Its figures are read on their own, and an item can still be added.
  await expect(page.getByTestId('wishlist-figures')).toBeVisible()
  await expect(page.getByTestId('wishlist-plan-failed')).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Add wishlist item', exact: true })).toBeEnabled()
  await mend()
  await page.getByTestId('wishlist-error').getByRole('button', { name: 'Try again' }).click()
  await expect(wishRow(page, WISH.name)).toBeVisible()
  await expect(page.getByTestId('wishlist-error')).toHaveCount(0)
})

test("a failed part leaves the others working: the wishlist's figures", async ({ page }) => {
  const { mend } = await openWishlist(page, '/wishlist/plan')
  await expect(page.getByTestId('wishlist-plan-failed')).toContainText("Couldn't load your wishlist plan")
  await expect(page.getByTestId('wishlist-figures')).toHaveCount(0)
  await expect((await openWish(page, WISH.name)).getByTestId('budget-badge')).toBeVisible()
  await page.keyboard.press('Escape')
  await mend()
  await page.getByTestId('wishlist-plan-failed').getByRole('button', { name: 'Try again' }).click()
  await expect(page.getByTestId('wishlist-figures')).toBeVisible()
  await expect(page.getByTestId('wishlist-plan-failed')).toHaveCount(0)
})

test('a failed part leaves the others working: what fits, in an opened item', async ({ page }) => {
  const { mend } = await openWishlist(page, `/wishlist/${WISH.id}/outlook`)
  const opened = await openWish(page, WISH.name)
  await expect(opened.getByTestId('wishlist-outlook-failed')).toContainText("Couldn't load what fits")
  await expect(opened.locator('[data-fact="Budget"] dd')).toHaveText('Not loaded')
  await expect(opened.locator('[data-fact="Cost"] dd')).toHaveText('₱65,000.00')
  for (const name of ['Mark purchased', 'Edit', 'Delete']) await expect(opened.getByRole('button', { name, exact: true })).toBeEnabled()
  await mend()
  await opened.getByTestId('wishlist-outlook-failed').getByRole('button', { name: 'Try again' }).click()
  await expect(opened.getByTestId('budget-badge')).toBeVisible()
  await expect(opened.getByTestId('wishlist-outlook-failed')).toHaveCount(0)
})

// ─── Budgets and Savings, as the other two tabs ─────────────────────────────────────────────────

/** Opens a tab with the paths in `down` answering 500 until the test takes them out. */
async function openAllocationsTab(page: Page, tab: 'budgets' | 'savings', allocations: HouseholdData['allocations'], down = new Set<string>()): Promise<void> {
  const data = { ...household, allocations }
  await mockHousehold(page, data)
  await addRoutes(page, [...householdDialogRoutes(data), ...householdWishlistRoutes()])
  await page.route('**/api/v1/**', (route) =>
    route.request().method() === 'GET' && down.has(new URL(route.request().url()).pathname.replace('/api/v1', '')) ? route.fulfill({ status: 500, json: { detail: 'boom' } }) : route.fallback())
  await page.goto(`/allocations?tab=${tab}`)
  await expect(page.getByRole('heading', { level: 1, name: 'Plans' })).toBeVisible({ timeout: 15_000 })
}
const named = (name: string) => household.allocations.find((a) => a.name === name)!

test('two currencies give two lines and never one sum: budgets', async ({ page }) => {
  const [dining, shopping] = [named('Dining out'), named('Shopping')]
  await openAllocationsTab(page, 'budgets', [
    dining,
    // Over by 1,000: it counts below zero.
    shopping,
    { ...dining, id: 9101, name: 'Hosting', currency: 'USD', current_amount: 12.5, target_amount: 40, available: 40 },
    // Neither a paused one nor one without a limit is in it.
    { ...dining, id: 9102, name: 'Hobbies', is_active: false },
    { ...dining, id: 9103, name: 'Odds and ends', target_amount: null, available: null },
  ])
  await expect(page.getByTestId('plan-figure-main')).toHaveText('₱1,500.00 left of ₱10,000.00')
  await expect(page.getByTestId('plan-figure-other')).toHaveText(['$27.50 left of $40.00'])
  await expect(page.getByTestId('budget-card')).toHaveCount(5)
})

test('two currencies give two lines and never one sum: savings', async ({ page }) => {
  const [japan, laptop] = [named('Japan trip, October'), named('New laptop')]
  await openAllocationsTab(page, 'savings', [
    japan,
    { ...laptop, id: 9104, name: 'Conference', currency: 'USD', current_amount: 300, target_amount: 900 },
    { ...laptop, id: 9105, name: 'Rainy days', target_amount: null },
    { ...laptop, id: 9106, name: 'Piano', is_active: false },
  ])
  await expect(page.getByTestId('plan-figure-main')).toHaveText('₱42,500.00 saved of ₱120,000.00')
  await expect(page.getByTestId('plan-figure-other')).toHaveText(['$300.00 saved of $900.00'])
  await expect(page.getByTestId('ranked-goal')).toHaveCount(3)
  await expect(page.getByTestId('other-goal')).toHaveCount(1)
})

test('a failed part leaves the others working: the budgets', async ({ page }) => {
  const down = new Set(['/allocations/'])
  await openAllocationsTab(page, 'budgets', household.allocations, down)
  await expect(page.getByTestId('allocations-load-error')).toContainText("Couldn't load your budgets")
  await expect(page.getByTestId('plan-figure')).toHaveCount(0)
  await expect(page.getByTestId('budgets-empty')).toHaveCount(0)
  await tabOf(page, 'Savings').click()
  await expect(page.getByTestId('ranked-goal')).toHaveCount(5)
  await tabOf(page, 'Budgets').click()
  await expect(page.getByTestId('allocations-load-error')).toBeVisible()
  down.clear()
  await page.getByTestId('allocations-retry').click()
  await expect(page.getByTestId('budget-card')).toHaveCount(5)
  await expect(page.getByTestId('plan-figure-main')).toHaveText('₱5,100.00 left of ₱38,500.00')
  await expect(page.getByTestId('allocations-load-error')).toHaveCount(0)
})

test('a failed part leaves the others working: the goals in their order', async ({ page }) => {
  const down = new Set(['/allocations/ranked'])
  await openAllocationsTab(page, 'savings', [...household.allocations, { ...named('New laptop'), id: 9107, name: 'Piano', is_active: false }], down)
  await expect(page.getByTestId('ranked-goals-error')).toContainText("Couldn't load your savings goals")
  await expect(page.getByTestId('plan-figure')).toHaveCount(0)
  // The paused ones are read on their own.
  await page.getByTestId('other-goal').getByTestId('goal-name').click()
  await expect(page.getByTestId('goal-actions')).toBeVisible()
  await page.keyboard.press('Escape')
  down.clear()
  await page.getByTestId('ranked-goals-retry').click()
  await expect(page.getByTestId('ranked-goal')).toHaveCount(5)
  await expect(page.getByTestId('plan-figure')).toBeVisible()
  await expect(page.getByTestId('ranked-goals-error')).toHaveCount(0)
})

test('a failed part leaves the others working: what the goals need a month', async ({ page }) => {
  const down = new Set(['/wishlist/free-flow'])
  await openAllocationsTab(page, 'savings', household.allocations, down)
  await expect(page.getByTestId('goals-flow-failed')).toContainText("Couldn't work out what each goal needs a month")
  await expect(page.getByTestId('ranked-goal')).toHaveCount(5)
  await expect(page.getByTestId('plan-figure')).toBeVisible()
  await expect(page.getByTestId('ranked-goal-down').first()).toBeEnabled()
  down.clear()
  await page.getByTestId('goals-flow-failed').getByRole('button', { name: 'Try again' }).click()
  await expect(page.getByTestId('goals-flow-failed')).toHaveCount(0)
})
