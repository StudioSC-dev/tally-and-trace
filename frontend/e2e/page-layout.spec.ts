// STU-685: every page shares one title size and one container (docs/design-system.md, "Page"). Each route's root is
// `.page` (the --page-max width, a 12px gutter on a phone and 24px on desktop, 32px between top-level sections), and
// its first block is `PageHeader`: the title in text-2xl 600 on a 44px line, the page's controls grouped on the right.
// The dashboard's tag filter, currency control and period group sit on the title's row on desktop and take the next
// row on a phone. The API is faked in the browser with the shared household fixture; there is no backend.
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, test } from '@playwright/test'
import type { Locator, Page } from '@playwright/test'
import { accountTrigger } from './support/accountSelect'
import { HOUSEHOLD_TODAY, LONG_LIVED_TAG_FIELDS, household, householdViewRoutes, householdWishlistRoutes, mockHousehold, wishlistRoutes, withDollars, withFiveCurrencies } from './support/fixtures/household'
import type { HouseholdData } from './support/fixtures/household'
import { ITEMS, PLAN_OK } from './support/fixtures/wishlistPlan'
import { addRoutes, apiRoute, sequenceRoute } from './support/mockApi'
import type { ApiRoute } from './support/mockApi'
import { rowWords, valueOf } from './support/select'
import type { Tag, WishlistItem } from '@tally-trace/shared'
import { shot } from './support/shot'
import { discard } from './support/unsaved'
import { editWish } from './support/wishlist'
import { tagFilters } from './support/tagFilter'

// This spec lives in <repo>/frontend/e2e.
const FRONTEND = fileURLToPath(new URL('..', import.meta.url))
const DOC = fs.readFileSync(path.join(FRONTEND, '..', 'docs', 'design-system.md'), 'utf8')

/** The eight routes the ticket names. `/household` and `/wishlist` redirect; each case checks the page it lands on. */
const ROUTES = [
  { name: 'dashboard', path: '/', title: 'Home', lands: '/' },
  { name: 'transactions', path: '/transactions', title: 'Activity', lands: '/transactions' },
  { name: 'allocations', path: '/allocations', title: 'Plans', lands: '/allocations' },
  { name: 'accounts', path: '/accounts', title: 'Accounts', lands: '/accounts' },
  { name: 'settings', path: '/settings', title: 'Settings', lands: '/settings' },
  { name: 'forecast', path: '/forecast', title: 'Forecast', lands: '/forecast' },
  { name: 'household', path: '/household', title: 'Accounts', lands: '/accounts/household' },
  { name: 'wishlist', path: '/wishlist', title: 'Plans', lands: '/allocations' },
] as const
type PageCase = (typeof ROUTES)[number]

/** Page titles: text-2xl 600 (docs/design-system.md, Type: `text-2xl` 24 / 32 for page titles; weights: 600 titles). */
const TITLE_FONT = { size: '24px', lineHeight: '32px', weight: '600' }

/** The page container's max width, as docs/design-system.md sets the `--page-max` token ("`--page-max` is 1280px"). */
const PAGE_MAX_PX = /`--page-max` is (\d+)px/.exec(DOC)?.[1]
/** The page gutter (docs/design-system.md, "Page"): 12px on a phone, 24px on desktop. */
const GUTTER: Record<string, number> = { phone: 12, desktop: 24 }
/** Space between top-level sections (docs/design-system.md, Spacing: "Sections are separated by 32 of space"). */
const SECTION_GAP = 32

/**
 * Where every page's title sits. On desktop <main> starts below the 64px bar with 16px of air (`.below-nav`, 80px), the
 * page pads its top by 24px, and the title's 44px line centres the 32px h1: 80 + 24 + 6 = 110. On a phone the bar is at
 * the bottom (STU-990), so the 64px are the page's: 46. The same on every page.
 */
const TITLE_TOP: Record<string, number> = { phone: 16 + 24 + (44 - 32) / 2, desktop: 80 + 24 + (44 - 32) / 2 }
/** From the title's bottom to the next block below it: the rest of the 44px title line, then one section gap. */
const TITLE_TO_NEXT = (44 - 32) / 2 + SECTION_GAP
/** The desktop title's left edge: the 1280px page centred in the 1440px viewport, plus the 24px gutter. */
const DESKTOP_TITLE_LEFT = (1440 - 1280) / 2 + 24

/**
 * The dashboard's totals, period headings and the Transactions section order on `origin/main` a90df47 (before this
 * change), with the `household` fixture, read by this spec's own helpers. Identical in both projects.
 */
const BASE_TOTALS = {
  'period-income': '₱33,500.00',
  'period-expenses': '₱51,821.20',
  'period-net-flow': '−₱18,321.20',
  'net-worth': '₱329,764.35',
  'available-cash': '₱343,230.90',
}
// STU-1003 moved the "Updating..." status line into the list card, above the choice between the two views.
const BASE_TRANSACTIONS_SECTIONS = ['bills-line', 'transactions-list-card', 'holds:list-sheet']
/**
 * The Allocations tabs, in order, with each tab's create button (in the page header) and its `SectionIntro` heading
 * (STU-796: one layout on every tab).
 */
const ALLOCATION_TABS = [
  { label: 'Recurring', param: 'recurring', action: 'Add recurring entry', intro: null },
  { label: 'Budgets', param: 'budgets', action: 'Add budget', intro: 'Budgets' },
  { label: 'Savings', param: 'savings', action: 'Add savings goal', intro: 'Savings goals' },
  { label: 'Wishlist', param: 'wishlist', action: 'Add wishlist item', intro: 'Wishlist' },
] as const

interface Box {
  x: number
  y: number
  width: number
  height: number
}
const top = (b: Box): number => b.y
const bottom = (b: Box): number => b.y + b.height
const right = (b: Box): number => b.x + b.width
const centreY = (b: Box): number => b.y + b.height / 2

async function boxOf(el: Locator): Promise<Box> {
  const b = await el.boundingBox()
  if (!b) throw new Error('element has no box')
  return b
}

/** Opens a route signed in as the household's user, once its title is up, the data has settled and fonts are in. */
async function open(page: Page, r: Pick<PageCase, 'title' | 'lands'> & { path: string }, data: HouseholdData = household, extra: ApiRoute[] = []): Promise<void> {
  await mockHousehold(page, data)
  await addRoutes(page, [...householdViewRoutes(data), ...wishlistRoutes(data), ...extra])
  await page.goto(r.path)
  // The dev server compiles a route's chunk on its first visit; under a full parallel run that can pass 5s.
  await expect(page.getByRole('heading', { level: 1, name: r.title })).toBeVisible({ timeout: 15_000 })
  await expect(page).toHaveURL((url) => url.pathname === r.lands)
  await page.waitForLoadState('networkidle')
  await page.evaluate(() => document.fonts.ready)
}

/** The route's root: the one element <main> renders the page into. */
const pageRoot = (page: Page): Locator => page.locator('main [data-route-root] > *')

/**
 * The top of the first block under the title: the next of the header's own rows (controls that wrapped under the
 * title) or of the page's top-level sections, whichever starts first below the h1. Hidden and empty boxes are skipped.
 */
const nextBlockTop = (page: Page): Promise<number | null> =>
  page.locator('main h1').evaluate((h1) => {
    const titleBottom = h1.getBoundingClientRect().bottom
    const root = document.querySelector('main [data-route-root] > *')
    const header = root ? [...root.children].find((c) => c.contains(h1)) : undefined
    if (!root || !header) return null
    const blocks = [...[...header.children].filter((c) => !c.contains(h1)), ...[...root.children].filter((c) => c !== header)]
    const tops = blocks
      .map((c) => c.getBoundingClientRect())
      .filter((b) => b.height > 0 && b.top >= titleBottom - 0.5)
      .map((b) => b.top)
    return tops.length ? Math.min(...tops) : null
  })

/** The route root's visible top-level sections, in order, as `top bottom` pairs. */
const sectionEdges = (page: Page): Promise<{ key: string; top: number; bottom: number }[]> =>
  pageRoot(page).evaluate((root) =>
    [...root.children]
      .filter((c) => getComputedStyle(c).position !== 'fixed' && c.getBoundingClientRect().height > 0)
      .map((c) => {
        const b = c.getBoundingClientRect()
        const key = c.getAttribute('data-testid') ?? c.querySelector('h1, h2, h3')?.textContent?.trim() ?? c.tagName.toLowerCase()
        return { key, top: b.top, bottom: b.bottom }
      }),
  )

/**
 * A stable key per top-level section of the Transactions page, the header (the block holding the h1) left out: its
 * test id, else its role, else its first heading, else the first test id inside it. Read the same way on main and here.
 */
const transactionsSections = (page: Page): Promise<string[]> =>
  pageRoot(page).evaluate((root) =>
    [...root.children]
      .filter((c) => !c.querySelector('h1') && getComputedStyle(c).position !== 'fixed' && c.getBoundingClientRect().height > 0)
      .map((c) => {
        const id = c.getAttribute('data-testid')
        if (id) return id
        const role = c.getAttribute('role')
        if (role) return `role:${role}`
        return `holds:${c.querySelector('[data-testid]')?.getAttribute('data-testid') ?? c.tagName.toLowerCase()}`
      }),
  )

/** The dashboard header's controls: Filters (the tag), the currency control and the period group. */
function dashboardControls(page: Page): { title: Locator; tag: Locator; currency: Locator; period: Locator } {
  return {
    title: page.locator('main h1'),
    tag: tagFilters(page),
    // The segments, or on a phone with more than two currencies the select that replaces them: whichever shows.
    currency: page.locator('[data-testid="currency-control"]:visible, [data-testid="currency-select"]:visible'),
    period: page.getByRole('group', { name: 'Period for actual totals' }),
  }
}

// ─── AC1 ────────────────────────────────────────────────────────────────────────────────────────

for (const r of ROUTES) {
  test(`every page title is the same size: ${r.name}`, async ({ page }) => {
    await open(page, r)
    const h1 = page.locator('main h1')
    expect(await h1.count(), 'one page title').toBe(1)
    const font = await h1.evaluate((e) => {
      const s = getComputedStyle(e)
      return { size: s.fontSize, lineHeight: s.lineHeight, weight: s.fontWeight }
    })
    expect(font, `the ${r.name} title is text-2xl (24px / 32px) at 600, like every page's`).toEqual(TITLE_FONT)
    await shot(page, `title-${r.name}`)
  })
}

// ─── AC2 ────────────────────────────────────────────────────────────────────────────────────────

for (const r of ROUTES) {
  test(`page containers share one rhythm: ${r.name}`, async ({ page }, testInfo) => {
    const titleTop = TITLE_TOP[testInfo.project.name]
    await open(page, r)
    const title = await boxOf(page.locator('main h1'))
    expect(Math.abs(top(title) - titleTop), `the ${r.name} title's top y (${top(title)}) is ${titleTop}, as on every page`).toBeLessThanOrEqual(0.5)
    const next = await nextBlockTop(page)
    expect(next, `a block follows the ${r.name} title`).not.toBeNull()
    const gap = (next ?? 0) - bottom(title)
    expect(Math.abs(gap - TITLE_TO_NEXT), `the gap from the ${r.name} title to the next block (${gap}) is ${TITLE_TO_NEXT}, as on every page`).toBeLessThanOrEqual(0.5)
    await shot(page, `rhythm-${r.name}`)
  })
}

// ─── AC3 ────────────────────────────────────────────────────────────────────────────────────────

for (const r of ROUTES) {
  test(`page gutters are one token: ${r.name}`, async ({ page }, testInfo) => {
    await open(page, r)
    const title = await boxOf(page.locator('main h1'))
    if (testInfo.project.name === 'phone') {
      expect(title.x, `the ${r.name} title's left edge is the 12px phone gutter`).toBe(GUTTER.phone)
      const widths = await page.evaluate(() => ({ doc: document.documentElement.scrollWidth, root: document.querySelector('main [data-route-root] > *')?.scrollWidth ?? 0 }))
      expect(widths.doc, `the ${r.name} page never scrolls sideways (document scrollWidth)`).toBeLessThanOrEqual(390)
      expect(widths.root, `the ${r.name} page content fits the viewport (page scrollWidth)`).toBeLessThanOrEqual(390)
    } else {
      expect(title.x, `the ${r.name} title's left edge is ${DESKTOP_TITLE_LEFT}, as on every page`).toBe(DESKTOP_TITLE_LEFT)
    }
    await shot(page, `gutter-${r.name}`)
  })
}

// ─── AC4 ────────────────────────────────────────────────────────────────────────────────────────

test('dashboard header is one grouped row', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop', 'the one-row header is the desktop layout')
  // Two currencies, so the dashboard shows its currency control.
  await open(page, ROUTES[0], withDollars(household))
  const c = dashboardControls(page)
  await expect(c.currency).toBeVisible()
  const title = await boxOf(c.title)
  const controls = [
    { name: 'Filters', box: await boxOf(c.tag) },
    { name: 'currency control', box: await boxOf(c.currency) },
    { name: 'period group', box: await boxOf(c.period) },
  ]
  for (const k of controls) {
    expect(Math.abs(centreY(k.box) - centreY(title)), `the ${k.name}'s centre y is within 2px of the title's`).toBeLessThanOrEqual(2)
    expect(right(title), `the title ends left of the ${k.name}`).toBeLessThan(k.box.x)
  }
  const centres = controls.map((k) => centreY(k.box))
  expect(Math.max(...centres) - Math.min(...centres), 'the three controls share one row (centre y within 2px)').toBeLessThanOrEqual(2)
  const ordered = [...controls].sort((a, b) => a.box.x - b.box.x)
  const gaps = ordered.slice(1).map((k, i) => ({ between: `${ordered[i].name} | ${k.name}`, gap: k.box.x - right(ordered[i].box) }))
  testInfo.annotations.push({ type: 'gaps', description: gaps.map((g) => `${g.between}: ${g.gap}px`).join('; ') })
  for (const g of gaps) {
    expect(g.gap, `${g.between}: no overlap`).toBeGreaterThanOrEqual(0)
    expect(g.gap, `${g.between}: at most 16px apart`).toBeLessThanOrEqual(16)
  }
  const contentRight = await pageRoot(page).evaluate((e) => e.getBoundingClientRect().right - parseFloat(getComputedStyle(e).paddingRight))
  const periodRight = right(controls[2].box)
  expect(Math.abs(periodRight - contentRight), `the period group ends on the page content's right edge (${periodRight} vs ${contentRight})`).toBeLessThanOrEqual(1)
  await shot(page, 'dashboard-header-desktop')
})

// ─── AC5 ────────────────────────────────────────────────────────────────────────────────────────

/** The currency variants the phone header must fit: two currencies keep the segments, five turn them into a select. */
const PHONE_CURRENCY_CASES = [
  { name: 'two currencies', data: withDollars(household), control: 'currency-control', choices: ['PHP', 'USD'] },
  { name: 'five currencies', data: withFiveCurrencies(household), control: 'currency-select', choices: ['PHP', 'USD', 'EUR', 'GBP', 'JPY'] },
] as const

for (const v of PHONE_CURRENCY_CASES) {
  test(`dashboard header stacks cleanly on phone: ${v.name}`, async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== 'phone', 'the stacked header is the phone layout')
    await open(page, ROUTES[0], v.data)
    const c = dashboardControls(page)
    await expect(c.currency).toHaveCount(1)
    await expect(c.currency).toHaveAttribute('data-testid', v.control)
    const choices = v.control === 'currency-select' ? await rowWords(c.currency) : (await c.currency.locator('button').allInnerTexts()).map((t) => t.trim())
    expect(choices, `the currency control offers all ${v.choices.length} currencies`).toEqual([...v.choices])
    const title = await boxOf(c.title)
    // The page's first block, the one holding the title.
    const header = pageRoot(page).locator(':scope > *', { has: page.locator('h1') })
    // Nothing else in the header shares the title's row.
    const onTitleRow = await header.evaluate((h, titleBottom) => {
      const h1 = h.querySelector('h1')
      return [...h.querySelectorAll('*')]
        .filter((e) => e !== h1 && !e.contains(h1) && !h1?.contains(e))
        // The library's unseen select for a list (STU-999), one pixel at the top of the screen.
        .filter((e) => e.closest('[data-testid="hidden-select-container"]') === null)
        .filter((e) => {
          const b = e.getBoundingClientRect()
          return b.height > 0 && b.width > 0 && b.top < titleBottom
        })
        .map((e) => `${e.tagName.toLowerCase()} ${(e.textContent ?? '').trim().slice(0, 20)}`)
    }, bottom(title))
    expect(onTitleRow, 'the title is alone on the first header row').toEqual([])
    const controls = [
      { name: 'Filters', box: await boxOf(c.tag) },
      { name: 'currency control', box: await boxOf(c.currency) },
      { name: 'period group', box: await boxOf(c.period) },
    ]
    for (const k of controls) expect(top(k.box), `the ${k.name} sits below the title`).toBeGreaterThanOrEqual(bottom(title))
    const centres = controls.map((k) => centreY(k.box))
    expect(Math.max(...centres) - Math.min(...centres), 'the three controls share the next row (centre y within 2px)').toBeLessThanOrEqual(2)
    const segmentTops = await c.period.locator('button').evaluateAll((all) => all.map((e) => e.getBoundingClientRect().top))
    expect(segmentTops.length, 'three period segments').toBe(3)
    expect(new Set(segmentTops).size, `the period segments share one y (${segmentTops.join(', ')})`).toBe(1)
    const period = await c.period.evaluate((e) => ({ scroll: e.scrollWidth, client: e.clientWidth }))
    expect(period.scroll, 'the period group does not scroll inside').toBeLessThanOrEqual(period.client)
    const headerWidths = await header.evaluate((e) => ({ scroll: e.scrollWidth, client: e.clientWidth }))
    expect(headerWidths.scroll, 'the header does not overflow sideways').toBeLessThanOrEqual(headerWidths.client)
    expect(await page.evaluate(() => document.documentElement.scrollWidth), 'the document does not overflow sideways').toBeLessThanOrEqual(390)
    await shot(page, `dashboard-header-phone-${v.name.replace(' ', '-')}`)
  })
}

// ─── AC6 ────────────────────────────────────────────────────────────────────────────────────────

for (const r of ROUTES) {
  test(`page containers use the specified tokens: ${r.name}`, async ({ page }, testInfo) => {
    await open(page, r)
    const root = pageRoot(page)
    expect(await root.count(), 'one page root').toBe(1)
    expect(await root.evaluate((e) => e.classList.contains('page')), `the ${r.name} root is the .page container`).toBe(true)
    const style = await root.evaluate((e) => {
      const s = getComputedStyle(e)
      return { maxWidth: s.maxWidth, padding: [s.paddingLeft, s.paddingRight] }
    })
    expect(PAGE_MAX_PX, 'docs/design-system.md sets the --page-max token in px').toBeDefined()
    expect(style.maxWidth, `the ${r.name} page is at most --page-max (${PAGE_MAX_PX}px) wide`).toBe(`${PAGE_MAX_PX}px`)
    const gutter = `${GUTTER[testInfo.project.name]}px`
    expect(style.padding, `the ${r.name} page's gutter is ${gutter} on each side`).toEqual([gutter, gutter])
    const sections = await sectionEdges(page)
    expect(sections.length, `the ${r.name} page has a header and at least one section`).toBeGreaterThanOrEqual(2)
    const gaps = sections.slice(1).map((s, i) => `${sections[i].key} -> ${s.key}: ${Math.round((s.top - sections[i].bottom) * 10) / 10}`)
    expect(gaps, `every gap between the ${r.name} page's top-level sections is ${SECTION_GAP}px`).toEqual(sections.slice(1).map((s, i) => `${sections[i].key} -> ${s.key}: ${SECTION_GAP}`))
    await shot(page, `container-${r.name}`)
  })
}

// ─── AC7 ────────────────────────────────────────────────────────────────────────────────────────

test('excluded page features are unchanged: dashboard totals', async ({ page }) => {
  await open(page, ROUTES[0])
  const totals: Record<string, string> = {}
  for (const id of Object.keys(BASE_TOTALS)) totals[id] = (await page.getByTestId(id).innerText()).trim()
  expect(totals, "the dashboard's totals read as they did on main").toEqual(BASE_TOTALS)
  await shot(page, 'unchanged-dashboard')
})

test('excluded page features are unchanged: transactions order', async ({ page }) => {
  await open(page, ROUTES[1])
  await expect(page.locator('[data-transaction-id]').first()).toBeVisible()
  expect(await transactionsSections(page), "Transactions keeps main's section order").toEqual(BASE_TRANSACTIONS_SECTIONS)
  await shot(page, 'unchanged-transactions')
})

/** A wishlist item with every field set to something other than the form's default, so an edit's prefill can be read. */
const EDIT_ITEM: WishlistItem = {
  ...ITEMS[7],
  name: 'Phone on the card',
  estimated_cost: 24000,
  currency: 'USD',
  priority: 'high',
  payment_plan: 'installment',
  installment_months: 6,
  url: 'https://example.com/phone',
  notes: 'A gift for Mama',
  target_date: '2026-09-30',
}
/** The Wishlist tab with items and a purchase plan, so the filter's place ahead of both can be read. */
const WISHLIST_ITEMS: WishlistItem[] = [...ITEMS.slice(0, 7), EDIT_ITEM]
const POPULATED_WISHLIST: ApiRoute[] = [...householdWishlistRoutes(WISHLIST_ITEMS), apiRoute('GET', '/wishlist/plan', PLAN_OK)]

/** What each tab's toolbar holds: the search and tag filter on Recurring, "Show purchased" on Wishlist, nothing on the others. */
const TOOLBAR_COUNTS = {
  recurring: { search: 1, tag: 1, purchased: 0 },
  budgets: { search: 0, tag: 0, purchased: 0 },
  savings: { search: 0, tag: 0, purchased: 0 },
  wishlist: { search: 0, tag: 0, purchased: 1 },
} as const

test('excluded page features are unchanged: allocations tabs', async ({ page }, testInfo) => {
  await open(page, ROUTES[2], household, POPULATED_WISHLIST)
  const nav = page.locator('main nav').filter({ has: page.getByRole('button', { name: 'Recurring', exact: true }) })
  const tabs = nav.getByRole('button')
  const labels = (await tabs.allInnerTexts()).map((t) => t.trim())
  expect(labels, 'the Allocations tabs keep their labels and order').toEqual(ALLOCATION_TABS.map((t) => t.label))
  const header = page.getByTestId('page-header')
  const actions = header.getByTestId('page-actions')
  const phone = testInfo.project.name === 'phone'
  const layouts: { tab: string; headerHeight: number; buttonX: number; buttonY: number; buttonWidth: number; buttonHeight: number }[] = []
  for (const [i, tab] of ALLOCATION_TABS.entries()) {
    await tabs.nth(i).click()
    const pressed = await tabs.evaluateAll((all) => all.map((e) => e.getAttribute('aria-pressed')))
    expect(pressed, `${tab.label} is the one selected tab`).toEqual(ALLOCATION_TABS.map((_, j) => String(j === i)))
    await expect(page.getByTestId('section-intro')).toHaveCount(tab.intro === null ? 0 : 1)

    // Exactly one create action on the page, in the header's actions, with the tab's label: any button whose name starts
    // with Add or Create, of any variant, outside an empty state's own action. A goal's name is a button too, and one is "New laptop".
    const creates = await page.locator('main button').evaluateAll((all) =>
      all
        .filter((e) => /^(add|create|new)\b/i.test((e.textContent ?? '').trim()) && !e.closest('[data-testid="empty-state"], [data-testid="goal-name"]'))
        .map((e) => ({ text: (e.textContent ?? '').trim(), inActions: !!e.closest('[data-testid="page-actions"]') })),
    )
    expect(creates, `the ${tab.label} tab has one create action, in the header`).toEqual([{ text: tab.action, inActions: true }])
    expect((await actions.getByRole('button').allInnerTexts()).map((t) => t.trim()), `the ${tab.label} tab's header action`).toEqual([tab.action])
    // No other primary button in the tab body, apart from an empty state's action.
    const strays = await page.locator('main [data-variant="primary"]').evaluateAll((all) =>
      all.filter((e) => !e.closest('[data-testid="page-actions"]') && !e.closest('[data-testid="empty-state"]')).map((e) => (e.textContent ?? '').trim()),
    )
    expect(strays, `the ${tab.label} tab has no other primary button`).toEqual([])

    const h1 = await boxOf(page.locator('main h1'))
    const button = await boxOf(actions.getByRole('button', { name: tab.action, exact: true }))
    if (!phone) expect(Math.abs(top(button) - top(h1)), `the ${tab.label} button's top is within 4px of the title's`).toBeLessThanOrEqual(4)
    const head = await boxOf(header)
    layouts.push({ tab: tab.label, headerHeight: head.height, buttonX: button.x, buttonY: button.y - head.y, buttonWidth: button.width, buttonHeight: button.height })
    const widths = await page.evaluate(() => ({ scroll: document.documentElement.scrollWidth, client: document.documentElement.clientWidth }))
    expect(widths.scroll, `the ${tab.label} tab does not overflow sideways`).toBeLessThanOrEqual(widths.client)

    // The one SectionIntro: a text-xl heading and a description on one rendered line, the first block after the tab nav.
    // STU-993: Recurring has none, as its list is a panel with its own heading.
    if (tab.intro !== null) {
      const intro = page.getByTestId('section-intro')
      const heading = intro.getByRole('heading', { level: 2, name: tab.intro, exact: true })
      await expect(heading).toBeVisible()
      await expect(heading, `${tab.label}'s intro heading is text-xl`).toHaveClass(/(^|\s)text-xl(\s|$)/)
      const description = intro.locator('p')
      expect(((await description.innerText()) ?? '').trim().length, `${tab.label}'s intro has a description`).toBeGreaterThan(0)
      // The words of Savings are the approved drawing's (STU-993), and take two lines on a phone.
      const most = phone && tab.param === 'savings' ? 2 : 1
      const lines = await description.evaluate((e) => ({ height: e.getBoundingClientRect().height, line: parseFloat(getComputedStyle(e).lineHeight) }))
      expect(lines.height, `${tab.label}'s description is ${most} rendered line at most (${lines.height}px high, line ${lines.line}px)`).toBeLessThanOrEqual(lines.line * most + 1)
    } else {
      await expect(page.getByTestId('recurring-list').getByRole('heading', { level: 2, name: 'All recurring entries', exact: true })).toBeVisible()
    }

    const first = await nav.evaluate((n) => {
      const intro = document.querySelector('[data-testid="section-intro"], [data-testid="recurring-list"]')
      // The block right after the nav is, or opens with, the intro or the list. STU-993: on Recurring the due list comes before it.
      const due = document.querySelector('[data-testid="due-section"]')
      if (due && !(n.compareDocumentPosition(due) & Node.DOCUMENT_POSITION_FOLLOWING)) return false
      let el: Element | null = (due ?? n).nextElementSibling
      while (el && el !== intro && el.firstElementChild) el = el.firstElementChild
      return el === intro
    })
    expect(first, `the ${tab.label} ${tab.intro === null ? 'list' : 'intro'} is the first block after the nav${tab.param === 'recurring' ? ' and the due list' : ''}`).toBe(true)
    await expect(page.getByTestId('due-section'), `the due list is on Recurring only`).toHaveCount(tab.param === 'recurring' ? 1 : 0)

    // Toolbars: present exactly where the tab has one, each the next block after the one before it.
    const counts = {
      search: await page.getByTestId('recurring-search').count(),
      tag: await tagFilters(page).count(),
      purchased: await page.getByLabel('Show purchased').count(),
    }
    expect(counts, `the ${tab.label} tab's toolbars`).toEqual(TOOLBAR_COUNTS[tab.param])
    // The next block after `from` is, or holds, `to`: its next sibling, or its nearest ancestor's when it is the last child.
    const follows = (from: string, to: string): Promise<boolean> =>
      page.evaluate(
        ([fromSel, toSel]) => {
          const find = (sel: string): Element | null => (sel === 'intro' ? document.querySelector('[data-testid="section-intro"]') : document.querySelector(sel))
          const a = find(fromSel)
          const b = find(toSel)
          let n: Element | null = a
          while (n && !n.nextElementSibling) {
            n = n.parentElement
            if (n?.classList.contains('page')) return false
          }
          const next = n ? n.nextElementSibling : null
          return !!next && !!b && (next === b || next.contains(b))
        },
        [from, to] as const,
      )
    if (tab.param === 'recurring') {
      expect(await follows('[data-testid="recurring-list"] h2', '[data-testid="recurring-search"]'), "the search is the next block after the list's heading").toBe(true)
      expect(await follows('[data-testid="recurring-search"]', '[data-testid="tag-filters-toggle"]'), 'Filters is the next block after the search').toBe(true)
    } else if (tab.param === 'wishlist') {
      await expect(page.getByTestId('purchase-note')).toHaveText('Marking an item purchased does not record the payment. Its estimate moves only once you record the transaction.')
      expect(await follows('intro', '[data-testid="purchase-note"]'), 'the purchase note is the next block after the intro').toBe(true)
      expect(await follows('[data-testid="purchase-note"]', 'input[type="checkbox"]'), 'Show purchased is the next block after the note').toBe(true)
      // STU-993: the month's figures and the items share one panel.
      expect(await follows('input[type="checkbox"]', '[data-testid="wishlist-panel"]'), 'the panel is the next block after the filter').toBe(true)
      const figures = await boxOf(page.getByTestId('wishlist-figures'))
      expect(top(await boxOf(page.getByTestId(`wishlist-item-${ITEMS[0].id}`))), "the items follow the month's figures").toBeGreaterThanOrEqual(bottom(figures))
    }
    await shot(page, `allocations-tab-${tab.param}`)
  }
  // The header lays out the same on every tab: the same height, and the button in the same place at the same size.
  for (const l of layouts.slice(1)) {
    expect(l.headerHeight, `${l.tab}: header height matches ${layouts[0].tab}`).toBeCloseTo(layouts[0].headerHeight, 0)
    expect(l.buttonY, `${l.tab}: button offset in the header matches`).toBeCloseTo(layouts[0].buttonY, 0)
    // The button's label sets its width on desktop, where it hangs from the same right edge; on a phone it is a fixed 160px.
    if (phone) {
      expect(l.buttonX, `${l.tab}: button left matches`).toBeCloseTo(layouts[0].buttonX, 0)
      expect(l.buttonWidth, `${l.tab}: button width matches`).toBeCloseTo(layouts[0].buttonWidth, 0)
    } else expect(l.buttonX + l.buttonWidth, `${l.tab}: button right edge matches`).toBeCloseTo(layouts[0].buttonX + layouts[0].buttonWidth, 0)
    expect(l.buttonHeight, `${l.tab}: button height matches`).toBeCloseTo(layouts[0].buttonHeight, 0)
  }
  await shot(page, 'unchanged-allocations')
})

// ─── Allocations create flows ───────────────────────────────────────────────────────────────────

/** The Wishlist add form's fields as they read now, one explicit value each (the segmented controls included). */
interface WishlistFormState {
  name: string
  cost: string
  currency: string
  critical: boolean
  level: string | null
  targetDate: string
  payFrom: string
  payment: string
  months: string | null
  link: string
  notes: string
}

const wishlistForm = (page: Page): Locator => page.locator('form').filter({ has: page.getByPlaceholder('What are you saving for?') })

async function wishlistFormState(page: Page): Promise<WishlistFormState> {
  const form = wishlistForm(page)
  const pressed = async (group: Locator): Promise<string | null> => {
    const on = await group.getByRole('button').evaluateAll((all) => all.filter((e) => e.getAttribute('aria-pressed') === 'true').map((e) => (e.textContent ?? '').trim()))
    return on.length === 0 ? null : on.join(',')
  }
  const months = form.locator('#wishlist-months')
  return {
    name: await form.getByPlaceholder('What are you saving for?').inputValue(),
    cost: await form.getByPlaceholder('0.00').inputValue(),
    currency: await valueOf(form.locator('#wishlist-currency')),
    critical: await form.getByRole('radio', { name: /^Critical/ }).isChecked(),
    level: await pressed(form.getByRole('group', { name: 'How much you want it' })),
    targetDate: await form.locator('input[type="date"]').inputValue(),
    // The dropdown's trigger shows the account's name, or its leading text for none (STU-819).
    payFrom: await accountTrigger(form, 'wishlist-pay-from').evaluate((el) => (el.querySelector('[data-account-option-name]') ?? el).textContent?.trim() ?? ''),
    payment: (await pressed(form.getByRole('group', { name: 'Payment' }))) ?? '',
    months: (await months.count()) > 0 ? await months.inputValue() : null,
    link: await form.getByPlaceholder('https://...').inputValue(),
    notes: await form.getByPlaceholder('Any details').inputValue(),
  }
}

/** The add form as it opens: no name, a cost of 0, the default currency, a Medium want, paid in full from no account. */
const WISHLIST_DEFAULTS: WishlistFormState = {
  name: '',
  cost: '0',
  currency: 'PHP',
  critical: false,
  level: 'Medium',
  targetDate: '',
  payFrom: 'No account',
  payment: 'Full',
  months: null,
  link: '',
  notes: '',
}

/** Fills the form with values that differ from every default, including the priority and payment controls. */
async function dirtyWishlistForm(page: Page): Promise<void> {
  const form = wishlistForm(page)
  await form.getByPlaceholder('What are you saving for?').fill('Boiler')
  await form.getByPlaceholder('0.00').fill('18000')
  await form.getByRole('radio', { name: /^Critical/ }).check()
  await form.getByRole('group', { name: 'Payment' }).getByRole('button', { name: 'Installments', exact: true }).click()
  await form.locator('#wishlist-months').fill('12')
  await form.locator('input[type="date"]').fill('2026-12-01')
  await form.getByPlaceholder('https://...').fill('https://example.com/boiler')
  await form.getByPlaceholder('Any details').fill('Before winter')
}

test('STU-803: the Savings tab has one heading, its intro', async ({ page }) => {
  await open(page, ROUTES[2], household, POPULATED_WISHLIST)
  await page.getByRole('button', { name: 'Savings', exact: true }).click()
  await expect(page.getByTestId('section-intro').getByRole('heading', { level: 2, name: 'Savings goals', exact: true })).toBeVisible()
  await expect(page.locator('main').getByRole('heading', { level: 2 })).toHaveCount(1)
  await expect(page.getByTestId('ranked-goals').getByRole('heading')).toHaveCount(0)
})

test('STU-803: the ranked list keeps its name and its guidance line before the list', async ({ page }) => {
  await open(page, ROUTES[2], household, POPULATED_WISHLIST)
  await page.getByRole('button', { name: 'Savings', exact: true }).click()
  const ranked = page.getByTestId('ranked-goals')
  const guidance = page.getByTestId('section-intro').getByText('When money is short, the goal at the bottom gives way first.', { exact: true })
  const list = ranked.getByRole('list', { name: 'Savings goals, top first', exact: true })
  await expect(guidance).toBeVisible()
  await expect(list).toBeVisible()
  expect(bottom(await boxOf(guidance)), 'the guidance line comes before the list').toBeLessThanOrEqual(top(await boxOf(list)))
})

test('STU-803: the Recurring search and tag filter share one toolbar row on desktop and wrap on a phone', async ({ page }, testInfo) => {
  await open(page, ROUTES[2], household, POPULATED_WISHLIST)
  const toolbar = page.getByTestId('recurring-toolbar')
  await expect(toolbar.getByTestId('recurring-search')).toBeVisible()
  await expect(toolbar.getByTestId('tag-filters-toggle')).toBeVisible()
  const search = await boxOf(toolbar.getByTestId('recurring-search'))
  const tag = await boxOf(toolbar.getByTestId('tag-filters-toggle'))
  if (testInfo.project.name === 'phone') {
    expect(top(tag), 'on a phone Filters wraps below the search').toBeGreaterThanOrEqual(bottom(search))
  } else {
    expect(Math.abs(top(tag) + tag.height / 2 - (top(search) + search.height / 2)), 'on desktop the search and Filters share a row').toBeLessThanOrEqual(2)
    expect(tag.x, 'on desktop Filters sits right of the search').toBeGreaterThanOrEqual(search.x + search.width)
  }
})

for (const width of [900, 700]) {
  test(`STU-803: a 50-character tag leaves the Recurring search its width at ${width}px`, async ({ page }, testInfo) => {
    test.skip(testInfo.project.name === 'phone', 'desktop widths only')
    const longTag: Tag = { id: 77, name: 'W'.repeat(50), color: '#a35f2a', is_system: false, ...LONG_LIVED_TAG_FIELDS, created_at: '2025-06-01T00:00:00' }
    await page.setViewportSize({ width, height: 900 })
    await open(page, ROUTES[2], { ...household, tags: [...household.tags, longTag] }, POPULATED_WISHLIST)
    const toolbar = page.getByTestId('recurring-toolbar')
    // The tag's name is in the window and on the chip, so the toolbar is as wide with it as without.
    await expect(toolbar.getByTestId('tag-filters-toggle')).toBeVisible()
    const search = await boxOf(toolbar.getByTestId('recurring-search'))
    const tag = await boxOf(toolbar.getByTestId('tag-filters-toggle'))
    if (width >= 768) {
      expect(Math.abs(top(tag) + tag.height / 2 - (top(search) + search.height / 2)), `at ${width}px the search and Filters share a row`).toBeLessThanOrEqual(2)
      expect(tag.x, `at ${width}px Filters sits right of the search`).toBeGreaterThanOrEqual(search.x + search.width)
    } else {
      // STU-993: under 768px the search has a row of its own, and the four choices stand two by two under it.
      const list = await boxOf(page.getByTestId('recurring-list'))
      expect(top(tag), 'Filters is under the search').toBeGreaterThanOrEqual(bottom(search))
      expect(tag.x + tag.width, 'and in the left half').toBeLessThanOrEqual(list.x + list.width / 2)
      expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth), 'the page is no wider than the screen').toBeLessThanOrEqual(0)
    }
    expect(search.width, `at ${width}px the search keeps a usable width`).toBeGreaterThanOrEqual(250)
  })
}

test('allocation header actions preserve create flows', async ({ page }) => {
  const refusal = { body: { detail: 'That card cannot take this installment.' }, status: 422 }
  const created = { body: { ...ITEMS[2], id: 990, name: 'Boiler' }, status: 201 }
  await open(page, ROUTES[2], household, [...POPULATED_WISHLIST, sequenceRoute<unknown>('POST', '/wishlist/', [refusal, created])])
  const api = await addRoutes(page, [])
  const header = page.getByTestId('page-actions')
  const tab = (label: string): Locator => page.locator('main nav').getByRole('button', { name: label, exact: true })
  const overlay = page.locator('.modal-backdrop')
  const close = page.getByRole('button', { name: 'Close', exact: true })
  // The household's fixed day is 2026-03-12: a monthly period runs from the first of that month to the first of the next.
  expect(HOUSEHOLD_TODAY).toBe('2026-03-12')
  const MONTH_START = '2026-03-01'
  const MONTH_END = '2026-04-01'

  // Recurring opens its own form.
  await header.getByRole('button', { name: 'Add recurring entry', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Add recurring entry', exact: true })).toBeVisible()
  await close.click()
  await expect(overlay).toHaveCount(0)
  // Budgets opens the budget form with its preset: monthly, from the first of the month to the first of the next.
  await tab('Budgets').click()
  await header.getByRole('button', { name: 'Add budget', exact: true }).click()
  await expect(page.getByRole('heading', { name: /^Create budget/ })).toBeVisible()
  const cadence = page.getByRole('group', { name: 'Repeats' })
  await expect(cadence.getByRole('button', { name: 'Monthly', exact: true })).toHaveAttribute('aria-pressed', 'true')
  await expect(cadence.getByRole('button', { pressed: true })).toHaveCount(1)
  await expect(page.locator('[data-field="period_start"]')).toHaveValue(MONTH_START)
  await expect(page.locator('[data-field="period_end"]')).toHaveValue(MONTH_END)
  await close.click()
  await expect(overlay).toHaveCount(0)
  // Savings opens the savings form with its preset: tracking a single account's balance.
  await tab('Savings').click()
  await header.getByRole('button', { name: 'Add savings goal', exact: true }).click()
  await expect(page.getByRole('heading', { name: /^Create savings goal/ })).toBeVisible()
  const mode = page.getByRole('group', { name: 'Tracking mode' })
  await expect(mode.getByRole('button', { name: /^Target account balance/ })).toHaveAttribute('aria-pressed', 'true')
  await expect(mode.getByRole('button', { pressed: true })).toHaveCount(1)
  await close.click()
  await expect(overlay).toHaveCount(0)

  // Wishlist: the header action opens the add form with its known defaults.
  await tab('Wishlist').click()
  const add = header.getByRole('button', { name: 'Add wishlist item', exact: true })
  const cancel = page.getByRole('button', { name: 'Cancel', exact: true })
  await add.click()
  await expect(page.getByRole('heading', { name: 'Add item', exact: true })).toBeVisible()
  expect(await wishlistFormState(page), 'the add form opens with its defaults').toEqual(WISHLIST_DEFAULTS)
  // Cancel closes it, and a form changed in every control, priority and payment included, reopens from the defaults.
  await dirtyWishlistForm(page)
  await expect(page.getByTestId('wishlist-payment')).toContainText('Months')
  await cancel.click()
  await discard(page)
  await expect(overlay).toHaveCount(0)
  await add.click()
  expect(await wishlistFormState(page), 'reopening after a cancel starts from the defaults').toEqual(WISHLIST_DEFAULTS)
  // A failed save keeps the form open with the entered values and the API's reason.
  await dirtyWishlistForm(page)
  const dirty = await wishlistFormState(page)
  await wishlistForm(page).getByRole('button', { name: 'Add', exact: true }).click()
  await expect(page.getByTestId('wishlist-save-error')).toHaveText('That card cannot take this installment.')
  expect(await wishlistFormState(page), 'a failed save keeps what was entered').toEqual(dirty)
  // Closing and reopening starts fresh, with no earlier error.
  await cancel.click()
  await discard(page)
  await expect(overlay).toHaveCount(0)
  await add.click()
  await expect(page.getByTestId('wishlist-save-error')).toHaveCount(0)
  expect(await wishlistFormState(page), 'reopening after a failed save starts from the defaults').toEqual(WISHLIST_DEFAULTS)
  // A successful save closes it and sends the entered values.
  await dirtyWishlistForm(page)
  await wishlistForm(page).getByRole('button', { name: 'Add', exact: true }).click()
  await expect(overlay).toHaveCount(0)
  expect(api.bodies('POST', '/wishlist/')[1], 'the save sends the form as before').toMatchObject({
    name: 'Boiler',
    estimated_cost: 18000,
    currency: 'PHP',
    priority: 'critical',
    payment_plan: 'installment',
    installment_months: 12,
    target_date: '2026-12-01',
    url: 'https://example.com/boiler',
    notes: 'Before winter',
  })
  await add.click()
  expect(await wishlistFormState(page), 'reopening after a save starts from the defaults').toEqual(WISHLIST_DEFAULTS)
  await cancel.click()
  // Editing opens with that item's own values, none of them a default.
  await editWish(page, EDIT_ITEM.name)
  await expect(page.getByRole('heading', { name: 'Edit item', exact: true })).toBeVisible()
  const edit = await wishlistFormState(page)
  expect(edit, "an edit opens with the item's values").toEqual({
    name: 'Phone on the card',
    cost: '24000',
    currency: 'USD',
    critical: false,
    level: 'High',
    targetDate: '2026-09-30',
    payFrom: household.accounts.find((a) => a.id === EDIT_ITEM.account_id)?.name ?? '',
    payment: 'Installments',
    months: '6',
    link: 'https://example.com/phone',
    notes: 'A gift for Mama',
  })
  await cancel.click()
  await expect(overlay).toHaveCount(0)
  await add.click()
  expect(await wishlistFormState(page), 'adding after an edit starts from the defaults').toEqual(WISHLIST_DEFAULTS)
  await cancel.click()
})

test('allocation header actions preserve create flows: leaving Wishlist closes the form', async ({ page }) => {
  await open(page, { path: '/allocations?tab=wishlist', title: 'Plans', lands: '/allocations' }, household, POPULATED_WISHLIST)
  const overlay = page.locator('.modal-backdrop')
  await page.getByTestId('page-actions').getByRole('button', { name: 'Add wishlist item', exact: true }).click()
  await expect(overlay).toHaveCount(1)
  // The tabs behind the form can't be reached. Were one pressed all the same, from script here, the form would close.
  const budgets = page.locator('main nav button', { hasText: /^Budgets$/ })
  await budgets.focus()
  await expect(budgets).not.toBeFocused()
  await budgets.dispatchEvent('click')
  await expect(page.getByTestId('section-intro').getByRole('heading', { name: 'Budgets' })).toBeVisible()
  await page.locator('main nav').getByRole('button', { name: 'Wishlist', exact: true }).focus()
  await page.keyboard.press('Enter')
  await expect(page.getByTestId('section-intro').getByRole('heading', { name: 'Wishlist', exact: true })).toBeVisible()
  await expect(overlay).toHaveCount(0)
  await expect(page.getByPlaceholder('What are you saving for?')).toHaveCount(0)
})

test('allocation header actions preserve create flows: a late save does not touch a newer form', async ({ page }) => {
  // The first save is held; its form is cancelled and a new one opened and filled before the reply comes.
  let release: () => void = () => undefined
  const held = new Promise<void>((resolve) => { release = resolve })
  await open(page, { path: '/allocations?tab=wishlist', title: 'Plans', lands: '/allocations' }, household, POPULATED_WISHLIST)
  await page.route('**/api/v1/wishlist/', async (route) => {
    if (route.request().method() !== 'POST') return route.fallback()
    await held
    return route.fulfill({ status: 201, contentType: 'application/json', body: JSON.stringify({ ...ITEMS[2], id: 991, name: 'Late' }) })
  })
  const overlay = page.locator('.modal-backdrop')
  const add = page.getByTestId('page-actions').getByRole('button', { name: 'Add wishlist item', exact: true })
  await add.click()
  await wishlistForm(page).getByPlaceholder('What are you saving for?').fill('Late')
  await wishlistForm(page).getByPlaceholder('0.00').fill('100')
  await wishlistForm(page).getByRole('button', { name: 'Add', exact: true }).click()
  await page.getByRole('button', { name: 'Cancel', exact: true }).click()
  await expect(overlay).toHaveCount(0)
  await add.click()
  await wishlistForm(page).getByPlaceholder('What are you saving for?').fill('Newer draft')
  release()
  await page.waitForLoadState('networkidle')
  await expect(overlay, "the late reply leaves the newer form open").toHaveCount(1)
  await expect(wishlistForm(page).getByPlaceholder('What are you saving for?')).toHaveValue('Newer draft')
})

test('allocation header actions preserve create flows: an empty wishlist', async ({ page }) => {
  const refusal = { body: { detail: 'That card cannot take this installment.' }, status: 422 }
  await open(page, { path: '/allocations?tab=wishlist', title: 'Plans', lands: '/allocations' }, household, [
    sequenceRoute<unknown>('POST', '/wishlist/', [refusal, refusal, refusal, refusal]),
  ])
  const header = page.getByTestId('page-actions')
  const first = page.getByTestId('wishlist-empty').getByRole('button', { name: 'Add an item', exact: true })
  const overlay = page.locator('.modal-backdrop')
  await first.click()
  await expect(page.getByRole('heading', { name: 'Add item', exact: true })).toBeVisible()
  expect(await wishlistFormState(page), 'the empty state opens the same form, with its defaults').toEqual(WISHLIST_DEFAULTS)
  // Cancel, the close button and a backdrop click each close it.
  await page.getByRole('button', { name: 'Cancel', exact: true }).click()
  await expect(overlay).toHaveCount(0)
  await first.click()
  await page.getByRole('button', { name: 'Close', exact: true }).click()
  await expect(overlay).toHaveCount(0)
  await first.click()
  await overlay.click({ position: { x: 4, y: 4 } })
  await expect(overlay).toHaveCount(0)
  // After a failed save, either create action reopens a fresh form with no error.
  for (const reopen of [header.getByRole('button', { name: 'Add wishlist item', exact: true }), first]) {
    await first.click()
    await dirtyWishlistForm(page)
    await wishlistForm(page).getByRole('button', { name: 'Add', exact: true }).click()
    await expect(page.getByTestId('wishlist-save-error')).toBeVisible()
    await overlay.click({ position: { x: 4, y: 4 } })
    await discard(page)
    await expect(overlay).toHaveCount(0)
    await reopen.click()
    await expect(page.getByTestId('wishlist-save-error')).toHaveCount(0)
    expect(await wishlistFormState(page), 'reopening restores the defaults').toEqual(WISHLIST_DEFAULTS)
    await page.getByRole('button', { name: 'Cancel', exact: true }).click()
    await expect(overlay).toHaveCount(0)
  }
})

test('Page documents the main action rule for tabbed pages', () => {
  const start = DOC.indexOf('### Page')
  expect(start, 'the design system has a Page section').toBeGreaterThanOrEqual(0)
  const next = DOC.slice(start + 1).search(/\n#{2,3} /)
  const section = DOC.slice(start, next === -1 ? undefined : start + 1 + next).replace(/\s+/g, ' ')
  expect(section).toContain("a page's main action sits in `PageHeader` on every tab, and a tab never adds its own header row")
  expect(section, "the toolbar rule allows Wishlist's purchase note before its filter").toContain('purchase note')
})
