import { expect, test } from '@playwright/test'
import type { Locator, Page, Route } from '@playwright/test'
import type { Allocation, DashboardComparison, DashboardSnapshot, WishlistFreeFlow, WishlistItem, WishlistOutlook, WishlistPlan } from '@tally-trace/shared'
import { addButton, endMoves } from './support/add'
import {
  createAccountRoute,
  createdAccount,
  household,
  householdCreateRoutes,
  householdViewRoutes,
  noHistoryComparison,
  mockHousehold,
  newAccountInput,
  rankedGoals,
} from './support/fixtures/household'
import { chooseAccount } from './support/accountSelect'
import { colouredTexts, contrast, fadedOver } from './support/contrast'
import { COVERED, SHORT_BY_500 } from './support/fixtures/freeFlow'
import {
  IDS,
  INCOMPLETE_NOTE,
  ITEMS,
  ITEM_BY_ID,
  NOT_ESTIMATED_NOTE,
  NO_PROJECTION_NOTE,
  PAID_FROM_SAVINGS_NOTE,
  PLAN_AFTER_WRITE,
  PLAN_INCOMPLETE,
  PLAN_INSTALLMENTS_ONLY,
  PLAN_INSTALLMENTS_ONLY_NOT_ESTIMATED,
  PLAN_NOT_ESTIMATED,
  PLAN_NO_PROJECTION,
  PLAN_OVERSPENT,
  PLAN_OK,
  PLAN_SHORT,
  PLAN_TWO_CURRENCIES,
  PLAN_TWO_URGENT,
  PLAN_WITH_INSTALLMENT,
  PLAN_YEAR,
  outlookOf,
  repairItem,
} from './support/fixtures/wishlistPlan'
import { addRoutes, apiRoute, errorRoute, queryRoute, sequenceRoute } from './support/mockApi'
import type { ApiMock, ApiRoute } from './support/mockApi'
import { shot } from './support/shot'
import { purchase } from './support/wishlist'
import { descriptionBox } from './support/entryForm'

// STU-791: the wishlist panel shows where its dates come from. The "Assuming..." sentence is three monthly figures per
// currency (net flow, for saving, free for the wishlist) and, when the history is under 12 months, "based on your
// last N full months"; the row-status and shortfall messages show when they apply. Urgent needs are listed first and
// wants follow. STU-993: each item is one row with one action, and opening it says its net flow after the purchase, what
// comes out of saving and what fits, which is asked for only then. An item with no date shows its
// note in place of one, and a paid-from-savings item shows its note and no date. Amounts read in each item's own
// currency. The item form describes Critical as an urgent need and the rest as wants. Marking an item purchased says the
// estimate moves only once the transaction is recorded. Writes refresh the plan, outlook and dashboard reads. The API is
// faked in the browser; there is no backend.

test.use({ locale: 'en-US' })

const SHORTFALL_TEXT = 'Net flow is ₱3,000.00 a month short of what you keep for saving, so nothing is free for the wishlist.'
const PLAN_PATH = '/wishlist/plan'
const SNAPSHOT_PATH = '/dashboard/snapshot'
const outlookPath = (id: number): string => `/wishlist/${id}/outlook`

const planRoute = (plan: WishlistPlan): ApiRoute => apiRoute<WishlistPlan>('GET', PLAN_PATH, plan)

/** The wishlist's reads for `items`, and a reply for each item's update and for a create. */
function wishlistRoutes(plan: ApiRoute, items: WishlistItem[] = ITEMS, outlooks: ApiRoute[] = []): ApiRoute[] {
  const outlookIds = new Set(outlooks.map((o) => o.path))
  return [
    queryRoute<WishlistItem[]>('GET', '/wishlist/', (q) => (q.get('is_purchased') === 'false' ? items.filter((i) => !i.is_purchased) : items)),
    plan,
    apiRoute<WishlistItem>('POST', '/wishlist/', { ...ITEM_BY_ID(IDS.desk), id: 990, name: 'Added item' }, 201),
    ...items.filter((i) => !outlookIds.has(outlookPath(i.id))).map((i) => apiRoute<WishlistOutlook>('GET', outlookPath(i.id), outlookOf(i, 18000))),
    ...outlooks,
    ...items.map((i) => apiRoute<WishlistItem>('PUT', `/wishlist/${i.id}`, { ...i, is_purchased: true })),
  ]
}

/** Opens the Wishlist tab with `plan` answering the plan, once the Purchase plan has settled. */
async function open(page: Page, plan: WishlistPlan | ApiRoute, extra: ApiRoute[] = [], outlooks: ApiRoute[] = []): Promise<ApiMock> {
  await mockHousehold(page, household)
  const planAnswer = 'method' in plan ? plan : planRoute(plan)
  const api = await addRoutes(page, [...householdViewRoutes(household), ...wishlistRoutes(planAnswer, ITEMS, outlooks), ...extra])
  await page.goto('/allocations?tab=wishlist')
  await expect(page.getByTestId(`wishlist-item-${IDS.desk}`)).toBeVisible({ timeout: 15_000 })
  await page.waitForLoadState('networkidle')
  return api
}

const panel = (page: Page): Locator => page.getByTestId('wishlist-panel')
const figure = (page: Page, which: 'net' | 'kept' | 'free'): Locator => panel(page).getByTestId(`flow-${which}`)
const figureValue = (page: Page, which: 'net' | 'kept' | 'free'): Locator => figure(page, which).locator('dd')
const rowOf = (page: Page, id: number): Locator => panel(page).getByTestId(`wishlist-item-${id}`)
const details = (page: Page): Locator => page.getByTestId('wishlist-details')

/** Presses the item's row and gives what opens. */
async function openItem(page: Page, id: number): Promise<Locator> {
  await rowOf(page, id).locator('[data-row-title]').click()
  await expect(details(page).getByRole('heading', { level: 2, name: ITEM_BY_ID(id).name, exact: true })).toBeVisible()
  return details(page)
}

async function closeItem(page: Page): Promise<void> {
  await details(page).getByRole('button', { name: 'Close', exact: true }).click()
  await expect(details(page)).toHaveCount(0)
}

/** What the opened desk says of the month's budget, and closes it again. */
async function deskSays(page: Page, words: string): Promise<void> {
  await expect((await openItem(page, IDS.desk)).getByTestId('budget-badge')).toHaveText(words)
  await closeItem(page)
}

test.describe('wishlist plan and priority wording (STU-791)', () => {
  test('AC1: three monthly figures replace the "Assuming" sentence, with the sample size under 12 months', async ({ page }) => {
    const api = await open(page, PLAN_OK)
    expect(api.count('GET', PLAN_PATH)).toBeGreaterThan(0)
    await expect(panel(page).getByText(/Assuming/)).toHaveCount(0)
    for (const which of ['net', 'kept', 'free'] as const) await expect(figure(page, which)).toBeVisible()
    await expect(figure(page, 'net').locator('dt')).toHaveText('Net flow')
    await expect(figureValue(page, 'net')).toHaveText('₱60,000.00')
    await expect(figure(page, 'kept').locator('dt')).toHaveText('For saving')
    await expect(figureValue(page, 'kept')).toHaveText('₱42,000.00')
    await expect(figure(page, 'free').locator('dt')).toHaveText('Free for the wishlist')
    await expect(figureValue(page, 'free')).toHaveText('₱18,000.00')
    const sample = panel(page).getByTestId('flow-sample')
    await expect(sample).toBeVisible()
    await expect(sample).toHaveText('Based on your last 4 full months')
    await shot(page, 'figures')
  })

  test('Free for the wishlist shows with nothing on the list, and stays once the last item is bought', async ({ page }) => {
    const [last] = ITEMS.filter((item) => item.id === IDS.desk)
    const none: WishlistPlan = { ...PLAN_OK, items: [], installments: [] }
    let bought = false
    await open(page, PLAN_OK, [
      queryRoute<WishlistItem[]>('GET', '/wishlist/', () => (bought ? [] : [last])),
      queryRoute<WishlistPlan>('GET', PLAN_PATH, () => (bought ? none : { ...PLAN_OK, items: PLAN_OK.items.filter((item) => item.item_id === last.id) })),
    ])
    await page.route(`**/api/v1/wishlist/${last.id}`, (route) => { bought = true; return route.fallback() })
    await expect(figureValue(page, 'free')).toHaveText('₱18,000.00')
    const planRead = page.waitForResponse((response) => response.url().endsWith(PLAN_PATH))
    await purchase(rowOf(page, last.id)).click()
    await planRead
    await expect(page.getByTestId('wishlist-empty')).toBeVisible()
    for (const which of ['net', 'kept', 'free'] as const) await expect(figure(page, which)).toBeVisible()
    await expect(figureValue(page, 'free')).toHaveText('₱18,000.00')
    // The same on opening the page with an empty list.
    await page.reload()
    await expect(page.getByTestId('wishlist-empty')).toBeVisible()
    await expect(figureValue(page, 'free')).toHaveText('₱18,000.00')
  })

  test('AC1: no sample note once the figures rest on a full 12 months', async ({ page }) => {
    await open(page, PLAN_YEAR)
    await expect(figureValue(page, 'net')).toBeVisible()
    await expect(panel(page).getByTestId('flow-sample')).toHaveCount(0)
  })

  test('AC1: each currency gets its own three figures, in its own currency', async ({ page }) => {
    await open(page, PLAN_TWO_CURRENCIES)
    const php = panel(page).getByTestId('flow-PHP')
    const usd = panel(page).getByTestId('flow-USD')
    await expect(php).toBeVisible()
    await expect(usd).toBeVisible()
    await expect(php.getByTestId('flow-net').locator('dd')).toHaveText('₱60,000.00')
    await expect(php.getByTestId('flow-free').locator('dd')).toHaveText('₱18,000.00')
    await expect(usd.getByTestId('flow-net').locator('dd')).toHaveText('$900.00')
    await expect(usd.getByTestId('flow-kept').locator('dd')).toHaveText('$300.00')
    await expect(usd.getByTestId('flow-free').locator('dd')).toHaveText('$600.00')
    await shot(page, 'two-currencies')
  })

  test('Free for the wishlist leads: the largest figure, with the main currency before any other, whatever the order sent', async ({ page }) => {
    const [php, usd] = PLAN_TWO_CURRENCIES.net_flow ?? []
    await open(page, { ...PLAN_TWO_CURRENCIES, net_flow: [usd, php] })
    await expect(panel(page).locator('[data-testid^="flow-"] [data-testid="flow-free"] dd')).toHaveText(['₱18,000.00', '$600.00'])
    const sizes = await panel(page).locator('[data-testid="flow-PHP"] dd, [data-testid="flow-USD"] dd').evaluateAll((all) =>
      all.map((dd) => ({ text: dd.textContent, size: parseFloat(getComputedStyle(dd).fontSize) })))
    const size = (text: string): number => sizes.find((one) => one.text === text)?.size ?? 0
    for (const { text, size: other } of sizes) if (text !== '₱18,000.00') expect(size('₱18,000.00'), `larger than ${text}`).toBeGreaterThan(other)
    for (const text of ['$900.00', '$300.00']) expect(size('$600.00'), `larger than ${text}`).toBeGreaterThan(size(text))
  })

  test('AC2: a user with no full month of history is told what is needed, and sees no figures', async ({ page }) => {
    await open(page, PLAN_NOT_ESTIMATED)
    const status = panel(page).getByTestId('flow-status')
    await expect(status).toBeVisible()
    await expect(status).toHaveText(NOT_ESTIMATED_NOTE)
    await expect(panel(page).getByTestId('flow-net')).toHaveCount(0)
    await expect(panel(page).getByTestId('flow-sample')).toHaveCount(0)
    await shot(page, 'not-estimated')
  })

  test('AC2: money in more than one currency says it cannot be estimated yet, and sees no figures', async ({ page }) => {
    await open(page, PLAN_INCOMPLETE)
    const status = panel(page).getByTestId('flow-status')
    await expect(status).toBeVisible()
    await expect(status).toHaveText(INCOMPLETE_NOTE)
    await expect(panel(page).getByTestId('flow-net')).toHaveCount(0)
    await expect(panel(page).getByTestId('flow-free')).toHaveCount(0)
    await shot(page, 'incomplete')
  })

  test('AC2: a currency with no income says there is no projection, and sees no figures', async ({ page }) => {
    await open(page, PLAN_NO_PROJECTION)
    const status = panel(page).getByTestId('flow-status')
    await expect(status).toBeVisible()
    await expect(status).toHaveText(NO_PROJECTION_NOTE)
    await expect(panel(page).getByTestId('flow-net')).toHaveCount(0)
    await shot(page, 'no-projection')
  })

  test('AC2: a shortfall is named beside the figures, and no message shows when goals are covered', async ({ page }) => {
    await open(page, PLAN_SHORT)
    const shortfall = panel(page).getByTestId('flow-shortfall')
    await expect(shortfall).toBeVisible()
    await expect(shortfall).toHaveText(SHORTFALL_TEXT)
    await expect(figureValue(page, 'free')).toHaveText('₱0.00')
    await shot(page, 'shortfall')
  })

  test('AC2: covered goals show no status or shortfall message', async ({ page }) => {
    await open(page, PLAN_OK)
    await expect(figureValue(page, 'free')).toBeVisible()
    await expect(panel(page).getByTestId('flow-shortfall')).toHaveCount(0)
    await expect(panel(page).getByTestId('flow-status')).toHaveCount(0)
  })

  test('AC2: outgoings above income with nothing kept for saving is a shortfall that does not blame goals', async ({ page }) => {
    await open(page, PLAN_OVERSPENT)
    const shortfall = panel(page).getByTestId('flow-shortfall')
    await expect(shortfall).toBeVisible()
    await expect(shortfall).toHaveText(SHORTFALL_TEXT)
    await expect(shortfall).not.toContainText('goals')
    await expect(figureValue(page, 'net')).toHaveText('₱-3,000.00')
    await expect(figureValue(page, 'kept')).toHaveText('₱0.00')
    await shot(page, 'overspent')
  })

  test('AC1: a plan with only installment items still shows the three figures and the note', async ({ page }) => {
    await mockHousehold(page, household)
    await addRoutes(page, [...householdViewRoutes(household), ...wishlistRoutes(planRoute(PLAN_INSTALLMENTS_ONLY), ITEMS.filter((i) => i.id === IDS.phone))])
    await page.goto('/allocations?tab=wishlist')
    await expect(panel(page)).toBeVisible({ timeout: 15_000 })
    await expect(panel(page).getByTestId('plan-installments')).toBeVisible()
    await expect(panel(page).getByTestId('plan-wants')).toHaveCount(0)
    for (const which of ['net', 'kept', 'free'] as const) await expect(figure(page, which)).toBeVisible()
    await expect(figureValue(page, 'net')).toHaveText('₱60,000.00')
    await expect(panel(page).getByTestId('flow-sample')).toHaveText('Based on your last 4 full months')
  })

  test('AC2: a plan with only installment items still says when there is no estimate', async ({ page }) => {
    await mockHousehold(page, household)
    await addRoutes(page, [...householdViewRoutes(household), ...wishlistRoutes(planRoute(PLAN_INSTALLMENTS_ONLY_NOT_ESTIMATED), ITEMS.filter((i) => i.id === IDS.phone))])
    await page.goto('/allocations?tab=wishlist')
    await expect(panel(page).getByTestId('plan-installments')).toBeVisible({ timeout: 15_000 })
    await expect(panel(page).getByTestId('flow-status')).toBeVisible()
    await expect(panel(page).getByTestId('flow-status')).toHaveText(NOT_ESTIMATED_NOTE)
  })

  test('AC4: a long projection note fits its row, beside the name and below it, on every viewport', async ({ page }) => {
    await open(page, PLAN_INCOMPLETE)
    const viewport = page.viewportSize()
    for (const id of [IDS.repair, IDS.desk]) {
      const item = rowOf(page, id)
      const note = item.getByTestId('plan-note')
      await expect(note).toBeVisible()
      await expect(note).toHaveText(INCOMPLETE_NOTE)
      const [itemBox, noteBox, scroll] = await Promise.all([
        item.boundingBox(),
        note.boundingBox(),
        item.evaluate((el) => ({ scroll: el.scrollWidth, client: el.clientWidth })),
      ])
      expect(itemBox && noteBox && noteBox.x >= itemBox.x - 0.5 && noteBox.x + noteBox.width <= itemBox.x + itemBox.width + 0.5, `the note sits inside item ${id}`).toBe(true)
      expect(scroll.scroll, `item ${id} does not scroll sideways`).toBeLessThanOrEqual(scroll.client)
    }
    const page_ = await page.evaluate(() => ({ scroll: document.documentElement.scrollWidth, client: document.documentElement.clientWidth }))
    expect(page_.scroll, `the page does not scroll sideways at ${viewport?.width}px`).toBeLessThanOrEqual(page_.client)
    await shot(page, 'long-note')
  })

  test('AC3: Urgent needs lists each critical item with its net flow after the purchase and what comes out of saving', async ({ page }) => {
    await open(page, PLAN_TWO_URGENT)
    const urgent = panel(page).getByTestId('plan-urgent')
    await expect(urgent).toBeVisible()
    await expect(urgent.getByRole('heading', { name: 'Urgent needs' })).toBeVisible()
    await expect(urgent.getByTestId(`wishlist-item-${IDS.repair}`)).toBeVisible()
    await expect(urgent.getByTestId(`wishlist-item-${IDS.boiler}`)).toBeVisible()
    await expect(urgent.getByTestId(`wishlist-item-${IDS.desk}`)).toHaveCount(0)

    const repair = await openItem(page, IDS.repair)
    await expect(repair.locator('[data-fact="Net flow if bought this month"]').getByTestId('plan-net-flow-after')).toHaveText('₱36,000.00 instead of ₱60,000.00')
    await expect(repair.getByTestId('plan-from-saving')).toBeVisible()
    await expect(repair.getByTestId('plan-from-saving')).toHaveText('About ₱6,000.00 of it comes out of saving')
    // The second need takes nothing out of saving.
    await shot(page, 'urgent')
    await closeItem(page)
    const boiler = await openItem(page, IDS.boiler)
    await expect(boiler.getByTestId('plan-net-flow-after')).toHaveText('₱42,000.00 instead of ₱60,000.00')
    await expect(boiler.getByTestId('plan-from-saving')).toHaveText('None of it comes out of saving')
  })

  test('AC3: a negative net flow after the purchase reads red, and a positive one does not', async ({ page }) => {
    const plan: WishlistPlan = { ...PLAN_OK, items: [repairItem({ net_flow_after: -6000, from_saving: 24000 }), ...PLAN_OK.items.slice(1)] }
    await open(page, plan)
    const repair = await openItem(page, IDS.repair)
    const amount = repair.getByTestId('plan-net-flow-after-amount')
    await expect(amount).toBeVisible()
    await expect(amount).toHaveText('₱-6,000.00')
    await expect(amount).toHaveClass(/amount-negative/)
    await expect(repair.getByTestId('plan-from-saving')).toHaveClass(/text-warn/)
    await expect(repair.getByTestId('plan-from-saving')).not.toHaveClass(/text-danger/)
  })

  test('AC3: a positive net flow after the purchase is not red, and nothing out of saving is muted', async ({ page }) => {
    await open(page, PLAN_TWO_URGENT)
    const amount = (await openItem(page, IDS.repair)).getByTestId('plan-net-flow-after-amount')
    await expect(amount).toBeVisible()
    await expect(amount).not.toHaveClass(/amount-negative/)
    await closeItem(page)
    await expect((await openItem(page, IDS.boiler)).getByTestId('plan-from-saving')).toHaveClass(/text-muted/)
  })

  test('AC4: shortfall, status and no-date notes are warnings, and a paid-from-savings note is plain', async ({ page }) => {
    await open(page, PLAN_SHORT)
    await expect(panel(page).getByTestId('flow-shortfall')).toHaveClass(/text-warn/)
    await expect(panel(page).getByTestId('flow-shortfall')).not.toHaveClass(/text-danger/)
    await expect(rowOf(page, IDS.desk).getByTestId('plan-note')).toHaveClass(/text-warn/)
    await expect(rowOf(page, IDS.desk).getByTestId('plan-note')).not.toHaveClass(/text-danger/)
  })

  test('AC4: a paid-from-savings note is muted, not a warning', async ({ page }) => {
    await open(page, PLAN_OK)
    await expect(rowOf(page, IDS.vault).getByTestId('plan-note')).toHaveClass(/text-muted/)
  })

  test('AC2: a status with no figures is a warning, not red', async ({ page }) => {
    await open(page, PLAN_NOT_ESTIMATED)
    await expect(panel(page).getByTestId('flow-status')).toHaveClass(/text-warn/)
    await expect(panel(page).getByTestId('flow-status')).not.toHaveClass(/text-danger/)
  })

  test('AC3: Wants follows Urgent needs, in the API order, and holds no critical item', async ({ page }) => {
    await open(page, PLAN_OK)
    const urgent = panel(page).getByTestId('plan-urgent')
    const wants = panel(page).getByTestId('plan-wants')
    await expect(wants.getByRole('heading', { name: 'Wants' })).toBeVisible()
    const urgentBox = await urgent.boundingBox()
    const wantsBox = await wants.boundingBox()
    expect(urgentBox && wantsBox && urgentBox.y < wantsBox.y, 'Urgent needs sits above Wants').toBe(true)
    await expect(wants.getByTestId(`wishlist-item-${IDS.repair}`)).toHaveCount(0)
    expect(await wants.getByTestId('wishlist-name').allTextContents()).toEqual(['Standing desk', 'Camera lens', 'Espresso machine', 'Piano', 'Reading chair'])
    // Each currency has its own queue and a paid-from-savings item is outside it, so no row carries a shared position.
    for (const row of await wants.getByRole('listitem').all()) await expect(row).not.toHaveText(/^\d/)
  })

  test('AC3: with no critical item there is no Urgent needs section', async ({ page }) => {
    await mockHousehold(page, household)
    const plan: WishlistPlan = { ...PLAN_OK, items: PLAN_OK.items.filter((i) => i.priority !== 'critical') }
    await addRoutes(page, [...householdViewRoutes(household), ...wishlistRoutes(planRoute(plan), ITEMS.filter((i) => i.priority !== 'critical'))])
    await page.goto('/allocations?tab=wishlist')
    await expect(panel(page).getByTestId('plan-wants')).toBeVisible()
    await expect(panel(page).getByTestId('plan-urgent')).toHaveCount(0)
    await expect(panel(page).getByRole('heading', { name: 'Urgent needs' })).toHaveCount(0)
  })

  test('AC4: a dated item shows its date, and an item the queue leaves undated shows the queue note in its place', async ({ page }) => {
    await open(page, PLAN_OK)
    const desk = rowOf(page, IDS.desk)
    await expect(desk.getByTestId('plan-date')).toBeVisible()
    await expect(desk.getByTestId('plan-date')).toHaveText('~Jun 25, 2026 · 4 mo')
    await expect(desk.getByTestId('plan-note')).toHaveCount(0)
    const espresso = rowOf(page, IDS.espresso)
    await expect(espresso.getByTestId('plan-note')).toBeVisible()
    await expect(espresso.getByTestId('plan-note')).toHaveText('More than 5 years away behind earlier items')
    await expect(espresso.getByTestId('plan-date')).toHaveCount(0)
    await shot(page, 'dates-and-notes')
  })

  test('AC4: a paid-from-savings item shows its note and no date', async ({ page }) => {
    await open(page, PLAN_OK)
    const piano = rowOf(page, IDS.vault)
    await expect(piano.getByTestId('plan-note')).toBeVisible()
    await expect(piano.getByTestId('plan-note')).toHaveText(PAID_FROM_SAVINGS_NOTE)
    await expect(piano.getByTestId('plan-date')).toHaveCount(0)
  })

  test('AC4: an item with no estimate shows its projection note in place of a date', async ({ page }) => {
    await open(page, PLAN_NOT_ESTIMATED)
    await expect(rowOf(page, IDS.repair).getByTestId('plan-note')).toHaveText(NOT_ESTIMATED_NOTE)
    await expect(rowOf(page, IDS.desk).getByTestId('plan-note')).toHaveText(NOT_ESTIMATED_NOTE)
    await expect(panel(page).getByTestId('plan-date')).toHaveCount(0)
  })

  test('AC4: a projection note shows when the API sends it without the combined note', async ({ page }) => {
    // The API fills `note` from the projection note or the queue note; this reads the two from their own fields,
    // so an answer that carries only those still shows why there is no date (cautious reading of "projection_note or queue_note").
    const bare: WishlistPlan = {
      ...PLAN_OK,
      items: [
        { ...PLAN_OK.items[1], estimated_purchase_date: null, note: null, projection_status: 'no_room', projection_note: 'Nothing is left after your savings goals' },
        { ...PLAN_OK.items[2], estimated_purchase_date: null, note: null, queue_note: 'More than 5 years away behind earlier items' },
      ],
    }
    await open(page, bare)
    await expect(rowOf(page, IDS.desk).getByTestId('plan-note')).toHaveText('Nothing is left after your savings goals')
    await expect(rowOf(page, IDS.lens).getByTestId('plan-note')).toHaveText('More than 5 years away behind earlier items')
  })

  test('AC5: readiness is never read, and a legacy placeholder date is never shown for an item that is not dated', async ({ page }) => {
    // The web app has no readiness query; this pins it, and pins that the plan's date shows only for a `dated` item.
    const legacy: WishlistPlan = {
      ...PLAN_OK,
      items: [
        // The API's compatibility sentinel for a paid-from-savings item, sent in the plan's date field by mistake.
        { ...PLAN_OK.items[4], estimated_purchase_date: '2054-04-12', cumulative_months: 9999 },
        { ...PLAN_OK.items[1], projection_status: 'no_room', estimated_purchase_date: '2054-04-12', projection_note: 'Nothing is left after your savings goals', note: 'Nothing is left after your savings goals' },
      ],
    }
    const api = await open(page, legacy)
    await expect(rowOf(page, IDS.vault).getByTestId('plan-note')).toBeVisible()
    await expect(rowOf(page, IDS.desk).getByTestId('plan-note')).toBeVisible()
    await expect(panel(page).getByTestId('plan-date')).toHaveCount(0)
    await expect(page.getByText(/2054/)).toHaveCount(0)
    expect(api.requests().filter((r) => r.includes('/readiness'))).toEqual([])
  })

  test("an item's outlook is asked for once, as it opens, and none before", async ({ page }) => {
    const api = await open(page, PLAN_OK)
    const asked = (): string[] => api.requests().filter((request) => request.endsWith('/outlook'))
    expect(asked(), 'with the list alone').toEqual([])
    await expect((await openItem(page, IDS.desk)).getByTestId('budget-badge')).toBeVisible()
    await page.waitForLoadState('networkidle')
    expect(asked()).toEqual([`GET ${outlookPath(IDS.desk)}`])
  })

  test('AC6: the outlook table\'s last column is the API\'s net difference for the month', async ({ page }) => {
    const phone = ITEM_BY_ID(IDS.phone)
    await open(page, PLAN_WITH_INSTALLMENT, [], [apiRoute<WishlistOutlook>('GET', outlookPath(phone.id), outlookOf(phone, 20000))])
    await openItem(page, phone.id)
    const month = page.getByTestId('outlook-month-2026-04')
    await expect(month).toBeVisible()
    // STU-808: the month's net difference (20,000 disposable less the item's 4,000), never the recurring-entry figure
    // (90,000) the answer still carries.
    await expect(month.locator('td').last()).toHaveText('₱16,000.00')
    await expect(page.getByTestId('outlook-month-2026-09').locator('td').last()).toHaveText('₱16,000.00')
    await shot(page, 'outlook-available')
  })

  test('AC6: the net difference is a dash when the outlook has no figure for the month', async ({ page }) => {
    const phone = ITEM_BY_ID(IDS.phone)
    await open(page, PLAN_WITH_INSTALLMENT, [], [apiRoute<WishlistOutlook>('GET', outlookPath(phone.id), outlookOf(phone, null))])
    await openItem(page, phone.id)
    const month = page.getByTestId('outlook-month-2026-04')
    await expect(month).toBeVisible()
    // The other columns still show; disposable income and the net difference are dashes (STU-808).
    await expect(month.locator('td').nth(1)).toHaveText('₱4,000.00')
    await expect(month.locator('td').nth(2)).toHaveText('—')
    await expect(month.locator('td').last()).toHaveText('—')
  })

  test("AC7: each amount reads in its item's own currency", async ({ page }) => {
    await open(page, PLAN_TWO_CURRENCIES)
    await expect(rowOf(page, IDS.desk).getByTestId('wishlist-cost')).toHaveText('₱27,000.00')
    const chair = rowOf(page, IDS.chair)
    await expect(chair.getByTestId('wishlist-cost')).toBeVisible()
    await expect(chair.getByTestId('wishlist-cost')).toHaveText('$800.00')
    await expect(rowOf(page, IDS.chair)).toContainText('$800.00')
    // An urgent need in a currency other than the default reads in it too.
    await shot(page, 'own-currency')
  })

  test("AC7: an urgent need's net flow lines read in its own currency", async ({ page }) => {
    const dollarRepair = repairItem({ currency: 'USD', estimated_cost: 800, net_flow_after: 100, from_saving: 50 })
    const plan: WishlistPlan = { ...PLAN_TWO_CURRENCIES, items: [dollarRepair, ...PLAN_TWO_CURRENCIES.items] }
    // The list has the same price as the plan, as the server sends them: a plan about another price says nothing of the item.
    const items = ITEMS.map((item): WishlistItem => (item.id === IDS.repair ? { ...item, currency: 'USD', estimated_cost: 800 } : item))
    await open(page, plan, [queryRoute<WishlistItem[]>('GET', '/wishlist/', () => items)])
    const repair = await openItem(page, IDS.repair)
    await expect(repair.getByTestId('plan-net-flow-after')).toHaveText('$100.00 instead of $900.00')
    await expect(repair.getByTestId('plan-from-saving')).toHaveText('About $50.00 of it comes out of saving')
  })

  test('AC8: the form describes Critical as an urgent need that comes before saving, and the rest as wants', async ({ page }) => {
    const api = await open(page, PLAN_OK)
    await page.getByRole('button', { name: 'Add wishlist item', exact: true }).click()
    const form = page.locator('form').filter({ has: page.getByPlaceholder('What are you saving for?') })
    const priority = form.getByTestId('wishlist-priority')
    await expect(priority).toBeVisible()
    const critical = priority.getByRole('radio', { name: /^Critical/ })
    const want = priority.getByRole('radio', { name: /^A want/ })
    await expect(critical).toBeVisible()
    await expect(priority.getByText('An urgent need. It comes before your savings.')).toBeVisible()
    await expect(want).toBeVisible()
    await expect(priority.getByText('Saved for after your savings, in this order.')).toBeVisible()
    const levels = priority.getByRole('group', { name: 'How much you want it' })
    for (const level of ['High', 'Medium', 'Low']) await expect(levels.getByRole('button', { name: level, exact: true })).toBeVisible()
    // The first priority is a want, Medium.
    await expect(want).toBeChecked()
    await expect(levels.getByRole('button', { name: 'Medium', exact: true })).toHaveAttribute('aria-pressed', 'true')
    await shot(page, 'priority-want')

    await critical.check()
    await expect(critical).toBeChecked()
    for (const level of ['High', 'Medium', 'Low']) await expect(levels.getByRole('button', { name: level, exact: true })).toHaveAttribute('aria-pressed', 'false')
    await form.getByPlaceholder('What are you saving for?').fill('Boiler')
    await form.getByPlaceholder('0.00').first().fill('18000')
    await shot(page, 'priority-critical')
    await form.getByRole('button', { name: 'Add', exact: true }).click()
    await expect.poll(() => api.bodies('POST', '/wishlist/').length).toBe(1)
    expect(api.bodies('POST', '/wishlist/')[0]).toHaveProperty('priority', 'critical')
  })

  test('AC8: picking a level makes the item a want at that level, and an edit opens on the item\'s own level', async ({ page }) => {
    const api = await open(page, PLAN_OK)
    await (await openItem(page, IDS.desk)).getByRole('button', { name: 'Edit', exact: true }).click()
    const form = page.locator('form').filter({ has: page.getByPlaceholder('What are you saving for?') })
    const priority = form.getByTestId('wishlist-priority')
    const levels = priority.getByRole('group', { name: 'How much you want it' })
    // The standing desk is High.
    await expect(priority.getByRole('radio', { name: /^A want/ })).toBeChecked()
    await expect(levels.getByRole('button', { name: 'High', exact: true })).toHaveAttribute('aria-pressed', 'true')
    await levels.getByRole('button', { name: 'Low', exact: true }).click()
    await expect(levels.getByRole('button', { name: 'Low', exact: true })).toHaveAttribute('aria-pressed', 'true')
    await form.getByRole('button', { name: 'Update', exact: true }).click()
    await expect.poll(() => api.bodies('PUT', `/wishlist/${IDS.desk}`).length).toBe(1)
    expect(api.bodies('PUT', `/wishlist/${IDS.desk}`)[0]).toHaveProperty('priority', 'low')

    // An urgent need opens with Critical chosen.
    await (await openItem(page, IDS.repair)).getByRole('button', { name: 'Edit', exact: true }).click()
    await expect(page.getByTestId('wishlist-priority').getByRole('radio', { name: /^Critical/ })).toBeChecked()
  })

  test('AC9: the panel says marking an item purchased moves the estimate only once the transaction is recorded', async ({ page }) => {
    const api = await open(page, PLAN_OK)
    const note = page.getByTestId('purchase-note')
    await expect(note).toBeVisible()
    await expect(note).toHaveText('Marking an item purchased does not record the payment. Its estimate moves only once you record the transaction.')
    await rowOf(page, IDS.desk).getByRole('button', { name: /^Mark purchased/ }).click()
    await expect.poll(() => api.bodies('PUT', `/wishlist/${IDS.desk}`).length).toBe(1)
    expect(api.bodies('PUT', `/wishlist/${IDS.desk}`)[0]).toEqual({ is_purchased: true })
    await expect(note).toBeVisible()
    await shot(page, 'purchase-note')
  })

  /** Holds the desk's purchase, and every read of the list after it, until each is let go. */
  async function holdPurchase(page: Page, listAfter: 'bought' | 'failed'): Promise<{ answer: () => void; read: () => void; reads: () => number; sent: () => number }> {
    let answer = (): void => undefined
    let read = (): void => undefined
    const answered = new Promise<void>((resolve) => { answer = resolve })
    const listed = new Promise<void>((resolve) => { read = resolve })
    let bought = false
    let reads = 0
    let sent = 0
    await page.route(`**/api/v1/wishlist/${IDS.desk}`, async (route) => {
      sent += 1
      await answered
      bought = true
      return route.fallback()
    })
    await page.route((url) => url.pathname === '/api/v1/wishlist/', async (route) => {
      if (!bought || route.request().method() !== 'GET') return route.fallback()
      reads += 1
      await listed
      if (listAfter === 'failed') return route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ detail: 'boom' }) })
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(ITEMS.filter((item) => item.id !== IDS.desk)) })
    })
    return { answer, read, reads: () => reads, sent: () => sent }
  }

  for (const from of ['its row', 'the opened item'] as const) {
    test(`marking an item purchased says that it is working until the list is read, and sends once: from ${from}`, async ({ page }) => {
      const api = await open(page, PLAN_OK)
      const held = await holdPurchase(page, 'bought')
      const row = purchase(rowOf(page, IDS.desk))
      const button = from === 'its row' ? row : (await openItem(page, IDS.desk)).locator('.button-primary')
      // Everything the row's action says from here on, however briefly.
      await row.evaluate((el: HTMLElement) => {
        const said: string[] = []
        const note = (): void => { said.push(el.innerText.trim()) }
        new MutationObserver(note).observe(el, { subtree: true, childList: true, characterData: true, attributes: true })
        Object.assign(window, { said })
      })
      await endMoves(page)
      // Twice in the same instant, before anything is drawn, and again once it is.
      await button.evaluate((el: HTMLButtonElement) => {
        el.click()
        el.click()
      })
      await expect(button).toHaveText('Saving…', { useInnerText: true })
      await button.click({ force: true })
      await button.press('Enter')
      expect(held.sent()).toBe(1)

      held.answer()
      await expect.poll(held.reads).toBe(1)
      await expect(details(page)).toHaveCount(0)
      // Saved, and the list still has the old row.
      await expect(row).toHaveText('Saving…', { useInnerText: true })
      await row.click({ force: true })
      await row.press('Enter')
      held.read()
      await expect(rowOf(page, IDS.desk)).toHaveCount(0)
      const said = await page.evaluate(() => (window as unknown as { said: string[] }).said)
      expect(new Set(said), 'it never offered the purchase again').toEqual(new Set(['Saving…']))
      expect(api.bodies('PUT', `/wishlist/${IDS.desk}`)).toEqual([{ is_purchased: true }])
      expect(held.sent()).toBe(1)
    })
  }

  test('a second item marked during the read of the first waits for a read of its own', async ({ page }) => {
    await open(page, PLAN_OK)
    const gone = new Set<number>()
    const reads: { gone: number[]; answer: () => void }[] = []
    for (const id of [IDS.desk, IDS.lens]) await page.route(`**/api/v1/wishlist/${id}`, async (route) => { gone.add(id); return route.fallback() })
    await page.route((url) => url.pathname === '/api/v1/wishlist/', async (route) => {
      // What the server knew as the read reached it.
      const without = [...gone]
      await new Promise<void>((resolve) => reads.push({ gone: without, answer: resolve }))
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(ITEMS.filter((item) => !without.includes(item.id))) })
    })
    await purchase(rowOf(page, IDS.desk)).click()
    await expect.poll(() => reads.length).toBe(1)
    const saved = page.waitForResponse((response) => response.url().endsWith(`/wishlist/${IDS.lens}`))
    await purchase(rowOf(page, IDS.lens)).click()
    await saved
    reads[0].answer()
    await expect(rowOf(page, IDS.desk)).toHaveCount(0)
    await expect.poll(() => reads.length).toBe(2)
    expect(reads.map((read) => read.gone)).toEqual([[IDS.desk], [IDS.desk, IDS.lens]])
    await expect(purchase(rowOf(page, IDS.lens))).toHaveText('Saving…', { useInnerText: true })
    reads[1].answer()
    await expect(rowOf(page, IDS.lens)).toHaveCount(0)
  })

  test('marking an item purchased stops saying that it is working when the list could not be read', async ({ page }) => {
    await open(page, PLAN_OK)
    const held = await holdPurchase(page, 'failed')
    const row = purchase(rowOf(page, IDS.desk))
    const before = await row.innerText()
    await row.click()
    held.answer()
    await expect.poll(held.reads).toBe(1)
    await expect(row).toHaveText('Saving…', { useInnerText: true })
    held.read()
    await expect(row).toHaveText(before, { useInnerText: true })
    await expect(row).toBeEnabled()
  })

  test('each item keeps its own reason for a refused purchase, until that item is tried again, bought or deleted', async ({ page }) => {
    const refusals: Record<number, string> = { [IDS.desk]: 'No exchange rate for the desk.', [IDS.lens]: 'The card for the lens is closed.', [IDS.espresso]: 'The machine has no price.' }
    const gone = new Set<number>()
    const accepts = new Set<number>()
    await open(page, PLAN_OK, [queryRoute<WishlistItem[]>('GET', '/wishlist/', () => ITEMS.filter((item) => !gone.has(item.id)))])
    let hold: Promise<void> = Promise.resolve()
    await page.route(/\/api\/v1\/wishlist\/\d+$/, async (route) => {
      const id = Number(new URL(route.request().url()).pathname.split('/').pop())
      const method = route.request().method()
      await hold
      if (method === 'PUT' && !accepts.has(id)) return route.fulfill({ status: 400, contentType: 'application/json', body: JSON.stringify({ detail: refusals[id] }) })
      gone.add(id)
      if (method === 'DELETE') return route.fulfill({ status: 204 })
      return route.fallback()
    })
    const reason = (id: number): Locator => rowOf(page, id).getByTestId('purchase-error')
    const ids = [IDS.desk, IDS.lens, IDS.espresso]
    for (const id of ids) {
      await purchase(rowOf(page, id)).click()
      await expect(reason(id)).toHaveText(refusals[id])
    }
    for (const id of ids) await expect(reason(id)).toHaveText(refusals[id])

    // A new try takes its own away and no other.
    let release = (): void => undefined
    hold = new Promise<void>((resolve) => { release = resolve })
    accepts.add(IDS.desk)
    await purchase(rowOf(page, IDS.desk)).click()
    await expect(reason(IDS.desk)).toHaveCount(0)
    await expect(purchase(rowOf(page, IDS.desk))).toHaveText('Saving…', { useInnerText: true })
    for (const id of [IDS.lens, IDS.espresso]) await expect(reason(id)).toHaveText(refusals[id])
    release()
    await expect(rowOf(page, IDS.desk)).toHaveCount(0)
    for (const id of [IDS.lens, IDS.espresso]) await expect(reason(id)).toHaveText(refusals[id])

    // So does deleting one, which the opened item says too until then.
    const lens = await openItem(page, IDS.lens)
    await expect(lens.getByTestId('purchase-error')).toHaveText(refusals[IDS.lens])
    await lens.getByRole('button', { name: 'Delete', exact: true }).click()
    await page.getByTestId('confirm-dialog').getByRole('button', { name: 'Delete item', exact: true }).click()
    await expect(rowOf(page, IDS.lens)).toHaveCount(0)
    await expect(reason(IDS.espresso)).toHaveText(refusals[IDS.espresso])
    // Back on the list, it starts with no reason.
    gone.clear()
    await page.getByLabel('Show purchased').check()
    await expect(rowOf(page, IDS.desk)).toBeVisible()
    await expect(rowOf(page, IDS.lens)).toBeVisible()
    for (const id of [IDS.desk, IDS.lens]) await expect(reason(id)).toHaveCount(0)
    await expect(reason(IDS.espresso)).toHaveText(refusals[IDS.espresso])
  })

  for (const theme of ['light', 'dark'] as const) {
    test(`a purchased item says so in full strength: ${theme}`, async ({ page }) => {
      await page.addInitScript((t) => window.localStorage.setItem('studiosc-theme', t), theme)
      const bought: WishlistItem = { ...ITEM_BY_ID(IDS.desk), id: 991, name: 'Office chair', is_purchased: true, purchased_at: '2026-03-02T09:00:00Z' }
      await open(page, PLAN_OK, [queryRoute<WishlistItem[]>('GET', '/wishlist/', (q) => (q.get('is_purchased') === 'false' ? ITEMS : [...ITEMS, bought]))])
      await expect(page.locator('html')).toHaveAttribute('data-theme', theme)
      await page.getByLabel('Show purchased').check()
      const row = rowOf(page, bought.id)
      await expect(row.getByTestId('wishlist-purchased')).toHaveText('Purchased Mar 2, 2026')
      await expect(page.getByTestId('plan-purchased').locator('[data-testid^="wishlist-item-"]')).toHaveCount(1)
      expect(await fadedOver(row), 'no part of it, and nothing around it, is see-through').toEqual([])
      const texts = await colouredTexts(row)
      expect(texts.map((t) => t.text), 'its name and its state among them').toEqual(expect.arrayContaining([bought.name, 'Purchased Mar 2, 2026']))
      for (const { text, colour, behind } of texts) expect(contrast(colour, behind), `"${text}", ${colour} on ${behind}`).toBeGreaterThanOrEqual(4.5)
      // The word is what tells it apart: one still wanted has none.
      await expect(rowOf(page, IDS.desk).getByTestId('wishlist-purchased')).toHaveCount(0)
    })
  }

  test('AC10: an allocation write refreshes the plan, outlook, free flow and dashboard reads', async ({ page }) => {
    const created: Allocation = { ...household.allocations[0], id: 99, name: 'Standing desk' }
    const api = await openEverything(page, [apiRoute<Allocation>('POST', '/allocations/', created, 201)])
    await (await openItem(page, IDS.desk)).getByRole('button', { name: 'Create savings goal', exact: true }).click()
    const form = page.locator('form').filter({ has: page.getByRole('button', { name: /^Create / }) })
    await chooseAccount(form, 'account_id', 'Metrobank Savings')
    await form.getByRole('button', { name: 'Create savings tracker' }).click()
    await expect.poll(() => api.count('POST', '/allocations/')).toBe(1)
    // Every read the page can have cached is read again (at the write, and on a return since STU-970), and its new
    // answer is on screen. The web has no
    // readiness query, so there is nothing to refresh or assert for readiness.
    await goTo(page, 'nav-home', 'Home')
    await expect.poll(() => api.count('GET', SNAPSHOT_PATH)).toBeGreaterThanOrEqual(2)
    await expect(leadingFigure(page)).toHaveText('₱73,210.50')
    await visitWishlistTab(page)
    await expect.poll(() => api.count('GET', PLAN_PATH)).toBeGreaterThanOrEqual(2)
    await expect(figureValue(page, 'net')).toHaveText('₱64,000.00')
    await deskSays(page, 'Over your monthly budget')
    expect(api.count('GET', outlookPath(IDS.desk))).toBeGreaterThanOrEqual(2)
    await page.getByRole('button', { name: 'Savings', exact: true }).click()
    await expect.poll(() => api.count('GET', FLOW_PATH)).toBeGreaterThanOrEqual(2)
    await expect(page.getByTestId('ranked-goal-underfunded')).toBeVisible()
    await expect(page.getByTestId('ranked-goal-underfunded')).toHaveText('Short by ₱500.00 a month')
  })

  test('AC10: an account write refreshes the plan, outlook, free flow and dashboard reads', async ({ page }) => {
    const created = createdAccount(household, 90, { ...newAccountInput, tag_ids: [...newAccountInput.tag_ids] })
    const api = await openEverything(page, [createAccountRoute([created])])
    await goTo(page, 'nav-accounts', 'Accounts')
    await page.getByRole('button', { name: 'Add account', exact: true }).click()
    const dialog = page.locator('.fixed.inset-0.overflow-y-auto').last()
    await dialog.getByPlaceholder('Enter account name').fill(newAccountInput.name)
    await dialog.getByRole('button', { name: 'Create account', exact: true }).click()
    await expect.poll(() => api.count('POST', '/accounts/')).toBe(1)
    // Every read the page can have cached is read again (at the write, and on a return since STU-970), and its new
    // answer is on screen. The web has no
    // readiness query, so there is nothing to refresh or assert for readiness.
    await goTo(page, 'nav-home', 'Home')
    await expect.poll(() => api.count('GET', SNAPSHOT_PATH)).toBeGreaterThanOrEqual(2)
    await expect(leadingFigure(page)).toHaveText('₱73,210.50')
    await visitWishlistTab(page)
    await expect.poll(() => api.count('GET', PLAN_PATH)).toBeGreaterThanOrEqual(2)
    await expect(figureValue(page, 'net')).toHaveText('₱64,000.00')
    await deskSays(page, 'Over your monthly budget')
    expect(api.count('GET', outlookPath(IDS.desk))).toBeGreaterThanOrEqual(2)
    await page.getByRole('button', { name: 'Savings', exact: true }).click()
    await expect.poll(() => api.count('GET', FLOW_PATH)).toBeGreaterThanOrEqual(2)
    await expect(page.getByTestId('ranked-goal-underfunded')).toBeVisible()
    await expect(page.getByTestId('ranked-goal-underfunded')).toHaveText('Short by ₱500.00 a month')
  })

  test('AC10: a transaction write refreshes the plan, outlook, free flow and dashboard reads', async ({ page }) => {
    const api = await openEverything(page, householdCreateRoutes(household).filter((r) => r.path === '/transactions/'))
    await goTo(page, 'nav-transactions', 'Activity')
    await addButton(page).click()
    const dialog = page.locator('.fixed.inset-0.overflow-y-auto').last()
    await expect(dialog.getByRole('heading', { name: 'Add entry' })).toBeVisible()
    await descriptionBox(dialog).fill('Desk deposit')
    await chooseAccount(dialog, 'account_id', 'BPI Payroll')
    await dialog.locator('input[type="number"][placeholder="0.00"]').first().fill('120')
    await dialog.getByRole('button', { name: 'Save', exact: true }).click()
    await expect.poll(() => api.count('POST', '/transactions/')).toBe(1)
    // Every read the page can have cached is read again (at the write, and on a return since STU-970), and its new
    // answer is on screen. The web has no
    // readiness query, so there is nothing to refresh or assert for readiness.
    await goTo(page, 'nav-home', 'Home')
    await expect.poll(() => api.count('GET', SNAPSHOT_PATH)).toBeGreaterThanOrEqual(2)
    await expect(leadingFigure(page)).toHaveText('₱73,210.50')
    await visitWishlistTab(page)
    await expect.poll(() => api.count('GET', PLAN_PATH)).toBeGreaterThanOrEqual(2)
    await expect(figureValue(page, 'net')).toHaveText('₱64,000.00')
    await deskSays(page, 'Over your monthly budget')
    expect(api.count('GET', outlookPath(IDS.desk))).toBeGreaterThanOrEqual(2)
    await page.getByRole('button', { name: 'Savings', exact: true }).click()
    await expect.poll(() => api.count('GET', FLOW_PATH)).toBeGreaterThanOrEqual(2)
    await expect(page.getByTestId('ranked-goal-underfunded')).toBeVisible()
    await expect(page.getByTestId('ranked-goal-underfunded')).toHaveText('Short by ₱500.00 a month')
  })

  test('AC10: reordering savings goals refreshes the plan, outlook, free flow and dashboard reads', async ({ page }) => {
    const goals = rankedGoals(household.allocations)
    const order = goals.map((g) => g.id)
    const last = goals[goals.length - 1]
    ;[order[order.length - 2], order[order.length - 1]] = [order[order.length - 1], order[order.length - 2]]
    const api = await openEverything(page, [
      apiRoute<{ items: Allocation[] }>('PUT', '/allocations/ranked', { items: order.flatMap((id, index) => goals.filter((g) => g.id === id).map((g) => ({ ...g, rank: index + 1 }))) }),
    ])
    await page.getByRole('button', { name: 'Savings', exact: true }).click()
    await page.getByRole('button', { name: `Move ${last.name} up`, exact: true }).click()
    await expect.poll(() => api.bodies('PUT', '/allocations/ranked').length).toBe(1)
    // Every read the page can have cached is read again (at the write, and on a return since STU-970), and its new
    // answer is on screen. The web has no
    // readiness query, so there is nothing to refresh or assert for readiness.
    await goTo(page, 'nav-home', 'Home')
    await expect.poll(() => api.count('GET', SNAPSHOT_PATH)).toBeGreaterThanOrEqual(2)
    await expect(leadingFigure(page)).toHaveText('₱73,210.50')
    await visitWishlistTab(page)
    await expect.poll(() => api.count('GET', PLAN_PATH)).toBeGreaterThanOrEqual(2)
    await expect(figureValue(page, 'net')).toHaveText('₱64,000.00')
    await deskSays(page, 'Over your monthly budget')
    expect(api.count('GET', outlookPath(IDS.desk))).toBeGreaterThanOrEqual(2)
    await page.getByRole('button', { name: 'Savings', exact: true }).click()
    await expect.poll(() => api.count('GET', FLOW_PATH)).toBeGreaterThanOrEqual(2)
    await expect(page.getByTestId('ranked-goal-underfunded')).toBeVisible()
    await expect(page.getByTestId('ranked-goal-underfunded')).toHaveText('Short by ₱500.00 a month')
  })

  test('AC10: adding a wishlist item refreshes the plan, outlook, free flow and dashboard reads', async ({ page }) => {
    const api = await openEverything(page)
    await page.getByRole('button', { name: 'Add wishlist item', exact: true }).click()
    const form = page.locator('form').filter({ has: page.getByPlaceholder('What are you saving for?') })
    await form.getByPlaceholder('What are you saving for?').fill('Added item')
    await form.getByPlaceholder('0.00').first().fill('9000')
    await form.getByRole('button', { name: 'Add', exact: true }).click()
    await expect.poll(() => api.bodies('POST', '/wishlist/').length).toBe(1)
    // Every read the page can have cached is read again (at the write, and on a return since STU-970), and its new
    // answer is on screen. The web has no
    // readiness query, so there is nothing to refresh or assert for readiness.
    await goTo(page, 'nav-home', 'Home')
    await expect.poll(() => api.count('GET', SNAPSHOT_PATH)).toBeGreaterThanOrEqual(2)
    await expect(leadingFigure(page)).toHaveText('₱73,210.50')
    await visitWishlistTab(page)
    await expect.poll(() => api.count('GET', PLAN_PATH)).toBeGreaterThanOrEqual(2)
    await expect(figureValue(page, 'net')).toHaveText('₱64,000.00')
    await deskSays(page, 'Over your monthly budget')
    expect(api.count('GET', outlookPath(IDS.desk))).toBeGreaterThanOrEqual(2)
    await page.getByRole('button', { name: 'Savings', exact: true }).click()
    await expect.poll(() => api.count('GET', FLOW_PATH)).toBeGreaterThanOrEqual(2)
    await expect(page.getByTestId('ranked-goal-underfunded')).toBeVisible()
    await expect(page.getByTestId('ranked-goal-underfunded')).toHaveText('Short by ₱500.00 a month')
  })

  test('AC10: deleting a wishlist item refreshes the plan, outlook, free flow and dashboard reads', async ({ page }) => {
    const api = await openEverything(page, [apiRoute<Record<string, never>>('DELETE', `/wishlist/${IDS.desk}`, {})])
    await (await openItem(page, IDS.desk)).getByRole('button', { name: 'Delete', exact: true }).click()
    await page.getByRole('button', { name: 'Delete item', exact: true }).click()
    await expect.poll(() => api.count('DELETE', `/wishlist/${IDS.desk}`)).toBe(1)
    // Every read the page can have cached is read again (at the write, and on a return since STU-970), and its new
    // answer is on screen. The web has no
    // readiness query, so there is nothing to refresh or assert for readiness.
    await goTo(page, 'nav-home', 'Home')
    await expect.poll(() => api.count('GET', SNAPSHOT_PATH)).toBeGreaterThanOrEqual(2)
    await expect(leadingFigure(page)).toHaveText('₱73,210.50')
    await visitWishlistTab(page)
    await expect.poll(() => api.count('GET', PLAN_PATH)).toBeGreaterThanOrEqual(2)
    await expect(figureValue(page, 'net')).toHaveText('₱64,000.00')
    await deskSays(page, 'Over your monthly budget')
    expect(api.count('GET', outlookPath(IDS.desk))).toBeGreaterThanOrEqual(2)
    await page.getByRole('button', { name: 'Savings', exact: true }).click()
    await expect.poll(() => api.count('GET', FLOW_PATH)).toBeGreaterThanOrEqual(2)
    await expect(page.getByTestId('ranked-goal-underfunded')).toBeVisible()
    await expect(page.getByTestId('ranked-goal-underfunded')).toHaveText('Short by ₱500.00 a month')
  })

  test('AC10: editing a wishlist item refreshes the plan, outlook, free flow and dashboard reads', async ({ page }) => {
    const api = await openEverything(page)
    await (await openItem(page, IDS.desk)).getByRole('button', { name: 'Edit', exact: true }).click()
    const form = page.locator('form').filter({ has: page.getByPlaceholder('What are you saving for?') })
    await form.getByPlaceholder('What are you saving for?').fill('Standing desk, oak')
    await form.getByRole('button', { name: 'Update', exact: true }).click()
    await expect.poll(() => api.bodies('PUT', `/wishlist/${IDS.desk}`).length).toBe(1)
    // Every read the page can have cached is read again (at the write, and on a return since STU-970), and its new
    // answer is on screen. The web has no
    // readiness query, so there is nothing to refresh or assert for readiness.
    await goTo(page, 'nav-home', 'Home')
    await expect.poll(() => api.count('GET', SNAPSHOT_PATH)).toBeGreaterThanOrEqual(2)
    await expect(leadingFigure(page)).toHaveText('₱73,210.50')
    await visitWishlistTab(page)
    await expect.poll(() => api.count('GET', PLAN_PATH)).toBeGreaterThanOrEqual(2)
    await expect(figureValue(page, 'net')).toHaveText('₱64,000.00')
    await deskSays(page, 'Over your monthly budget')
    expect(api.count('GET', outlookPath(IDS.desk))).toBeGreaterThanOrEqual(2)
    await page.getByRole('button', { name: 'Savings', exact: true }).click()
    await expect.poll(() => api.count('GET', FLOW_PATH)).toBeGreaterThanOrEqual(2)
    await expect(page.getByTestId('ranked-goal-underfunded')).toBeVisible()
    await expect(page.getByTestId('ranked-goal-underfunded')).toHaveText('Short by ₱500.00 a month')
  })

  for (const [what, change, says] of [
    ['its price', { estimated_cost: 61000 }, /₱61,000\.00/],
    ['its currency', { currency: 'USD' }, /\$27,000\.00/],
    ['how it is paid', { payment_plan: 'installment', installment_months: 6 }, /6 months/],
  ] as const) {
    test(`an edit of ${what} takes away what the plan said of the item, until the plan is read again`, async ({ page }) => {
      await open(page, PLAN_OK)
      const row = rowOf(page, IDS.desk)
      const outlookIn = (scope: Locator): Locator => scope.locator('[data-testid="plan-date"], [data-testid="plan-note"]')
      const outlook = outlookIn(row)
      await expect(outlook).toBeVisible()
      const edited = { ...ITEM_BY_ID(IDS.desk), ...change } as WishlistItem
      // The plan's next read fails, so what the page has of it stays the old one.
      await addRoutes(page, [
        apiRoute<WishlistItem>('PUT', `/wishlist/${IDS.desk}`, edited),
        queryRoute<WishlistItem[]>('GET', '/wishlist/', () => ITEMS.map((item) => (item.id === IDS.desk ? edited : item))),
        errorRoute('GET', PLAN_PATH, 500, 'boom'),
      ])
      await (await openItem(page, IDS.desk)).getByRole('button', { name: 'Edit', exact: true }).click()
      await page.locator('form').getByRole('button', { name: 'Update', exact: true }).click()
      await expect(row).toContainText(says)
      await expect(outlook).toHaveCount(0)
      await expect(outlookIn(rowOf(page, IDS.lens)), 'an item that did not change keeps its own').toBeVisible()
      const opened = await openItem(page, IDS.desk)
      await expect(opened).not.toContainText('When it fits')
      await expect(outlookIn(opened)).toHaveCount(0)
    })
  }

  const accountId = (name: string): number | undefined => household.accounts.find((a) => a.name === name)?.id
  /** What only an outlook says: whether the item fits, and its months. */
  const checksIn = (opened: Locator): Locator =>
    opened.locator('[data-testid="budget-badge"], [data-testid="card-badge"], [data-testid="installment-outlook"]')

  /** Opens the item, then its form, and saves it. The faked answer is the edited item, with `updated_at` moved as the server does. */
  async function saveEdit(page: Page, id: number): Promise<void> {
    await (await openItem(page, id)).getByRole('button', { name: 'Edit', exact: true }).click()
    await page.locator('form').getByRole('button', { name: 'Update', exact: true }).click()
    await expect(page.locator('form')).toHaveCount(0)
  }

  const bought = { is_purchased: true, purchased_at: '2026-03-01T09:00:00Z' }
  for (const { what, id, was = {}, change, says } of [
    { what: 'its price', id: IDS.desk, change: { estimated_cost: 61000 }, says: /₱61,000\.00/ },
    { what: 'its currency', id: IDS.desk, change: { currency: 'USD' }, says: /\$27,000\.00/ },
    { what: 'how it is paid', id: IDS.phone, change: { payment_plan: 'full', installment_months: null }, says: /In full/ },
    { what: 'its months', id: IDS.phone, change: { installment_months: 12 }, says: /× 12 months/ },
    { what: 'its priority', id: IDS.desk, change: { priority: 'critical' }, says: /critical/i },
    { what: 'its account, which the outlook does not name', id: IDS.desk, change: { account_id: accountId('BPI Payroll') }, says: /BPI Payroll/ },
    { what: 'the months of one already bought', id: IDS.phone, was: bought, change: { installment_months: 12 }, says: /× 12 months/ },
  ] as { what: string; id: number; was?: Partial<WishlistItem>; change: Partial<WishlistItem>; says: RegExp }[]) {
    test(`an edit of ${what} takes away the item's checks, until they come for it as it is now`, async ({ page }) => {
      const before: WishlistItem = { ...ITEM_BY_ID(id), ...was }
      const edited: WishlistItem = { ...before, ...change, updated_at: '2026-03-12T09:00:00Z' }
      let now = before
      const card = { status: 'fits' as const, currency: 'PHP' as const, amount: 24000, available: 80000, limit: 120000, reason: null }
      const itsCard = (item: WishlistItem) => (item.account_id === accountId('HSBC Red Mastercard') ? card : null)
      const list = (): WishlistItem[] => ITEMS.map((item) => (item.id === id ? now : item))
      await open(page, PLAN_WITH_INSTALLMENT, [queryRoute<WishlistItem[]>('GET', '/wishlist/', list)], [
        apiRoute<WishlistOutlook>('GET', outlookPath(id), outlookOf(before, 18000, { credit_check: itsCard(before) })),
      ])
      if (before.is_purchased) await page.getByLabel('Show purchased').check()
      const checks = checksIn(await openItem(page, id))
      const shown = before.is_purchased ? 1 : before.payment_plan === 'installment' ? 3 : 1
      await expect(checks).toHaveCount(shown)
      await closeItem(page)

      // From here each outlook waits for the test, which then answers it.
      const waiting: Route[] = []
      await page.route(`**/api/v1${outlookPath(id)}`, (route) => { waiting.push(route) })
      const next = async (): Promise<Route> => {
        await expect.poll(() => waiting.length).toBeGreaterThan(0)
        return waiting.shift() as Route
      }
      await page.route(`**/api/v1/wishlist/${id}`, (route) => {
        now = edited
        return route.fulfill({ json: edited })
      })
      await saveEdit(page, id)
      await expect(rowOf(page, id)).toContainText(what === 'its priority' ? 'Standing desk' : says)
      const opened = await openItem(page, id)
      await expect(opened).toContainText(says)
      const held = await next()
      await expect(checks, 'while its outlook is out').toHaveCount(0)
      if (!before.is_purchased) await expect(opened.locator('[data-fact="Budget"] dd')).toHaveText('Checking…')

      await held.fulfill({ status: 500, json: { detail: 'boom' } })
      const failed = opened.getByTestId('wishlist-outlook-failed')
      await expect(failed).toContainText("Couldn't load what fits")
      await expect(checks, 'once it was refused').toHaveCount(0)

      await failed.getByRole('button', { name: 'Try again' }).click()
      const answer = outlookOf(edited, 18000, { credit_check: itsCard(edited) })
      await (await next()).fulfill({ json: { ...answer, disposable_check: { ...answer.disposable_check, status: 'over' } } })
      await expect(failed).toHaveCount(0)
      if (edited.payment_plan === 'installment') await expect(opened.getByTestId('installment-outlook')).toBeVisible()
      if (!edited.is_purchased) await expect(opened.getByTestId('budget-badge')).toHaveText('Over your monthly budget')
    })
  }

  test('checks of a new price wait for the list to say it too, and Try again reads both', async ({ page }) => {
    const desk = ITEM_BY_ID(IDS.desk)
    const edited: WishlistItem = { ...desk, estimated_cost: 61000, updated_at: '2026-03-12T09:00:00Z' }
    const api = await open(page, PLAN_OK)
    await openItem(page, IDS.desk)
    await closeItem(page)
    const lists: Route[] = []
    await page.route(/\/api\/v1\/wishlist\/\?/, (route) => { lists.push(route) })
    await addRoutes(page, [apiRoute<WishlistItem>('PUT', `/wishlist/${IDS.desk}`, edited), apiRoute<WishlistOutlook>('GET', outlookPath(IDS.desk), outlookOf(edited, 18000))])
    const asked = api.count('GET', outlookPath(IDS.desk))
    const answered = page.waitForResponse((r) => r.url().endsWith(outlookPath(IDS.desk)))
    await saveEdit(page, IDS.desk)
    const opened = await openItem(page, IDS.desk)
    await answered
    expect(api.count('GET', outlookPath(IDS.desk))).toBeGreaterThan(asked)
    const cost = opened.locator('[data-fact="Cost"] dd')
    await expect(cost).toHaveText('₱27,000.00')
    await expect(opened.locator('[data-fact="Budget"] dd')).toHaveText('Checking…')
    await expect.poll(() => lists.length).toBe(1)
    await lists[0].fulfill({ status: 500, json: { detail: 'boom' } })
    const failed = opened.getByTestId('wishlist-outlook-failed')
    await expect(failed).toBeVisible()
    await expect(checksIn(opened)).toHaveCount(0)
    await failed.getByRole('button', { name: 'Try again' }).click()
    await expect.poll(() => lists.length).toBe(2)
    await lists[1].fulfill({ json: ITEMS.map((item) => (item.id === IDS.desk ? edited : item)) })
    await expect(cost).toHaveText('₱61,000.00')
    await expect(opened.getByTestId('budget-badge')).toBeVisible()
    await expect(failed).toHaveCount(0)
  })

  test('AC10: marking a wishlist item purchased refreshes the plan, outlook, free flow and dashboard reads', async ({ page }) => {
    const api = await openEverything(page)
    await rowOf(page, IDS.desk).getByRole('button', { name: /^Mark purchased/ }).click()
    await expect.poll(() => api.bodies('PUT', `/wishlist/${IDS.desk}`).length).toBe(1)
    // Every read the page can have cached is read again (at the write, and on a return since STU-970), and its new
    // answer is on screen. The web has no
    // readiness query, so there is nothing to refresh or assert for readiness.
    await goTo(page, 'nav-home', 'Home')
    await expect.poll(() => api.count('GET', SNAPSHOT_PATH)).toBeGreaterThanOrEqual(2)
    await expect(leadingFigure(page)).toHaveText('₱73,210.50')
    await visitWishlistTab(page)
    await expect.poll(() => api.count('GET', PLAN_PATH)).toBeGreaterThanOrEqual(2)
    await expect(figureValue(page, 'net')).toHaveText('₱64,000.00')
    await deskSays(page, 'Over your monthly budget')
    expect(api.count('GET', outlookPath(IDS.desk))).toBeGreaterThanOrEqual(2)
    await page.getByRole('button', { name: 'Savings', exact: true }).click()
    await expect.poll(() => api.count('GET', FLOW_PATH)).toBeGreaterThanOrEqual(2)
    await expect(page.getByTestId('ranked-goal-underfunded')).toBeVisible()
    await expect(page.getByTestId('ranked-goal-underfunded')).toHaveText('Short by ₱500.00 a month')
  })
})

const FLOW_PATH = '/wishlist/free-flow'

/** The household's snapshot with its current liquidity and next-up list changed: what the API answers after a write. */
function snapshotWith(liquidity: number, nextUp: DashboardSnapshot['wishlist_next_up']): DashboardSnapshot {
  const { snapshot } = household
  return {
    ...snapshot,
    wishlist_next_up: nextUp,
    balances: { ...snapshot.balances, by_currency: snapshot.balances.by_currency.map((r) => (r.currency === 'PHP' ? { ...r, liquidity } : r)) },
  }
}
const NEXT_UP_BEFORE: DashboardSnapshot['wishlist_next_up'] = [
  { id: IDS.desk, name: 'Standing desk', cost: 27000, priority: 'high', affordable_by: '2026-06-25', note: null, projection_status: 'dated', projection_note: null },
]
const NEXT_UP_AFTER: DashboardSnapshot['wishlist_next_up'] = [
  { id: IDS.lens, name: 'Camera lens', cost: 45000, priority: 'medium', affordable_by: '2026-09-25', note: null, projection_status: 'dated', projection_note: null },
]
const SNAPSHOT_BEFORE = snapshotWith(48200, NEXT_UP_BEFORE)
const SNAPSHOT_AFTER = snapshotWith(73210.5, NEXT_UP_AFTER)

const leadingFigure = (page: Page): Locator => page.getByTestId('leading-figure-amount')

/**
 * Opens the dashboard, then the Savings tab, then the Wishlist tab, each by following a link so the store keeps what
 * it holds. Every read the page can have cached is then cached with its first answer: the dashboard snapshot, the
 * free flow and ranked goals, the plan and the desk's outlook. Each is registered to answer differently the second time.
 */
async function openEverything(page: Page, extra: ApiRoute[] = []): Promise<ApiMock> {
  await mockHousehold(page, household)
  const api = await addRoutes(page, [
    ...householdViewRoutes(household),
    ...wishlistRoutes(
      sequenceRoute<WishlistPlan>('GET', PLAN_PATH, [{ body: PLAN_OK }, { body: PLAN_AFTER_WRITE }]),
      ITEMS,
      [sequenceRoute<WishlistOutlook>('GET', outlookPath(IDS.desk), [{ body: outlookOf(ITEM_BY_ID(IDS.desk), 18000) }, { body: overBudget() }])],
    ),
    sequenceRoute<DashboardSnapshot>('GET', SNAPSHOT_PATH, [{ body: SNAPSHOT_BEFORE }, { body: SNAPSHOT_AFTER }]),
    // STU-994: Home's comparison is read from the same accounts, so it agrees with each snapshot and asks for no more.
    sequenceRoute<DashboardComparison>('GET', '/dashboard/comparison', [{ body: noHistoryComparison(SNAPSHOT_BEFORE) }, { body: noHistoryComparison(SNAPSHOT_AFTER) }]),
    sequenceRoute<WishlistFreeFlow>('GET', FLOW_PATH, [{ body: COVERED }, { body: SHORT_BY_500 }]),
    ...extra,
  ])
  await page.goto('/')
  await expect(leadingFigure(page)).toHaveText('₱48,200.00', { timeout: 15_000 })
  await goTo(page, 'nav-allocations', 'Plans')
  await page.getByRole('button', { name: 'Savings', exact: true }).click()
  await expect(page.getByTestId('ranked-goal-pace').first()).toBeVisible()
  await page.getByRole('button', { name: 'Wishlist', exact: true }).click()
  await expect(figureValue(page, 'net')).toHaveText('₱60,000.00')
  await deskSays(page, 'Fits your monthly budget')
  await page.waitForLoadState('networkidle')
  for (const path of [SNAPSHOT_PATH, PLAN_PATH, FLOW_PATH, outlookPath(IDS.desk)]) {
    expect(api.count('GET', path), `${path} is read once before the write`).toBe(1)
  }
  return api
}

/** Back on the Wishlist tab by following links, so what the store holds is kept. */
async function visitWishlistTab(page: Page): Promise<void> {
  await goTo(page, 'nav-allocations', 'Plans')
  await page.getByRole('button', { name: 'Wishlist', exact: true }).click()
}

/** The desk's outlook after a write: its price no longer fits the month. */
function overBudget(): WishlistOutlook {
  const desk = ITEM_BY_ID(IDS.desk)
  const fits = outlookOf(desk, 18000)
  return { ...fits, disposable_check: { ...fits.disposable_check, status: 'over', available: 5000 } }
}

/** Follows a nav link without reloading the page, so the store keeps what it holds. */
async function goTo(page: Page, marker: string, title: string): Promise<void> {
  await page.locator(`[data-onboarding="${marker}"]:visible`).first().click()
  await expect(page.locator('main h1').first()).toHaveText(title)
}
