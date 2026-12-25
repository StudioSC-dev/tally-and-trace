// STU-682: every control a phone user taps is at least 44px tall and wide (docs/design-system.md rule 9), and desktop
// density does not grow. The 44px floor is one rule in `index.css`, keyed on a media condition the design system
// records; the phone project (`hasTouch`) matches it and the desktop project does not. The API is faked in the browser
// with the shared household fixture; there is no backend.
//
// The desktop sizes (`DESKTOP_BASE`) were recorded on the PR base, before any app code changed:
// `TOUCH_RECORD=<file> pnpm exec playwright test touch-targets --project=desktop -g "desktop density" --workers=1`
// writes them to <file>. A recording run asserts nothing.
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, test } from '@playwright/test'
import type { Locator, Page } from '@playwright/test'
import { dueRowRoutes, household, householdViewRoutes, mockHousehold, wishlistRoutes, withDueRowOpeners } from './support/fixtures/household'
import { addRoutes } from './support/mockApi'
import { shot } from './support/shot'
import { labelOf, trackOf } from './support/switch'
import { expandDue } from './support/transactions'

// This spec lives in <repo>/frontend/e2e.
const FRONTEND = fileURLToPath(new URL('..', import.meta.url))
const CSS = fs.readFileSync(path.join(FRONTEND, 'src', 'assets', 'index.css'), 'utf8')
const DOC = fs.readFileSync(path.join(FRONTEND, '..', 'docs', 'design-system.md'), 'utf8')
const RECORD = process.env.TOUCH_RECORD

/** The smallest tap target on a coarse pointer, in CSS px (docs/design-system.md rule 9). */
const MIN_TARGET = 44
/** The phone project's viewport width (playwright.config.ts). */
const PHONE_WIDTH = 390

const PAGES = [
  { key: 'dashboard', path: '/', title: 'Home' },
  { key: 'transactions', path: '/transactions', title: 'Activity' },
  { key: 'allocations', path: '/allocations', title: 'Plans' },
] as const
type PageKey = (typeof PAGES)[number]['key']
type PageCase = (typeof PAGES)[number]
const pageOf = (key: PageKey): PageCase => PAGES.find((p) => p.key === key) ?? PAGES[0]

/** Every element a pointer can activate: native controls, links with a target and role-based controls. */
const TARGETS = [
  'button',
  'a[href]',
  'select',
  'input:not([type="hidden"])',
  'textarea',
  'summary',
  '[role="button"]',
  '[role="link"]',
  '[role="tab"]',
  '[role="checkbox"]',
  '[role="radio"]',
  '[role="switch"]',
  '[role="menuitem"]',
  '[role="option"]',
  '[role="combobox"]',
].join(', ')

/**
 * Links inside a sentence are exempt from the floor (WCAG 2.5.8 "inline" exception): the line of text sets their
 * height. Each entry names the page, the link's text and why it is inline. Only a link that the page renders with
 * `display: inline` can match an entry.
 */
const INLINE_LINKS: readonly { page: PageKey; name: string; reason: string }[] = []

/** One tap target as measured: its identity, its clickable box and whether it sits inside a line of text. */
interface Target {
  id: string
  width: number
  height: number
  inline: boolean
  name: string
}

/** Opens a route signed in as the household's user, once its title is up, the data has settled and fonts are in. */
async function open(page: Page, p: PageCase): Promise<void> {
  await mockHousehold(page, household)
  await addRoutes(page, [...householdViewRoutes(household), ...wishlistRoutes(household)])
  await page.goto(p.path)
  await expect(page.getByRole('heading', { level: 1, name: p.title })).toBeVisible({ timeout: 15_000 })
  await page.waitForLoadState('networkidle')
  // STU-687: the Due card opens collapsed; it is expanded so its tabs and row actions are measured too.
  if (p.key === 'transactions') await expandDue(page)
  await page.evaluate(() => document.fonts.ready)
  await page.mouse.move(0, 0)
}

/** Scrolls to the foot of the page and back, so every target below the first screen has rendered and settled. */
async function scrollThrough(page: Page): Promise<void> {
  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight))
  await page.waitForLoadState('networkidle')
  await page.evaluate(() => window.scrollTo(0, 0))
}

/**
 * Every visible tap target on the page, in document order, including those below the first screen. A checkbox or
 * radio is measured by its label when the label holds it (the label is what a finger hits), and a row's title
 * (`.row-open`, STU-683), whose `::after` stretches its hit area over the row, by that area, the row it fills. An element hidden from
 * view (`display: none`, `visibility: hidden`, a screen-reader-only clip) is skipped. The identity is the element's
 * test id, or its role and accessible name, with a count for repeats. With `scope`, only the targets inside the
 * elements it selects are measured.
 */
const targetsOn = (page: Page, scope?: string): Promise<Target[]> =>
  page.evaluate(({ selector, scope }) => {
    const round = (n: number): number => Math.round(n * 100) / 100
    const nameOf = (e: Element): string =>
      (e.getAttribute('aria-label') ?? ((e instanceof HTMLElement ? e.innerText : '') || e.getAttribute('title') || e.getAttribute('placeholder') || ''))
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 48)
    const seen = new Map<string, number>()
    const found: { id: string; width: number; height: number; inline: boolean; name: string }[] = []
    const roots: ParentNode[] = scope === undefined ? [document] : Array.from(document.querySelectorAll(scope))
    for (const e of roots.flatMap((root) => Array.from(root.querySelectorAll(selector)))) {
      const toggle = e instanceof HTMLInputElement && (e.type === 'checkbox' || e.type === 'radio')
      const label = toggle ? e.closest('label') : null
      const stretched = e instanceof HTMLElement && e.matches('.row-open') ? e.offsetParent : null
      const area: Element = label ?? stretched ?? e
      if (!area.checkVisibility({ checkVisibilityCSS: true }) || area.getClientRects().length === 0) continue
      const box = area.getBoundingClientRect()
      const cs = getComputedStyle(area)
      // Screen-reader-only text (`sr-only`): a 1px clipped box no finger can reach.
      if (box.width <= 1 && box.height <= 1 && cs.position === 'absolute') continue
      const kind = e.getAttribute('role') ?? (e instanceof HTMLInputElement ? `input[${e.type}]` : e.tagName.toLowerCase())
      const testId = e.getAttribute('data-testid')
      const name = nameOf(toggle && label ? label : e)
      const base = testId ? `${kind}#${testId}` : `${kind} "${name}"`
      const n = (seen.get(base) ?? 0) + 1
      seen.set(base, n)
      found.push({
        id: n > 1 ? `${base} (${n})` : base,
        width: round(box.width),
        height: round(box.height),
        inline: e.tagName === 'A' && getComputedStyle(e).display === 'inline',
        name,
      })
    }
    return found
  }, { selector: TARGETS, scope })

const isExempt = (p: PageKey, t: Target): boolean => t.inline && INLINE_LINKS.some((l) => l.page === p && l.name === t.name)
const tooSmall = (t: Target): boolean => t.width < MIN_TARGET || t.height < MIN_TARGET

/** Saves a viewport screenshot (fixed layers such as the tab bar drawn where they are) under `shot()`'s naming. */
async function viewportShot(page: Page, name: string): Promise<string> {
  const info = test.info()
  const spec = path.basename(info.file).replace(/\.spec\.ts$/, '')
  const file = path.join(info.project.outputDir, 'screens', `${spec}-${name}-${info.project.name}.png`)
  await page.screenshot({ path: file, animations: 'disabled' })
  return file
}

/** The named phone controls (the audit's list), one entry per control. `find` returns exactly that control. */
const NAMED: readonly { key: string; page: PageKey; find: (page: Page) => Locator }[] = [
  { key: 'Due card Hide', page: 'transactions', find: (p) => p.getByTestId('due-section-toggle') },
  { key: 'Due card Mark paid', page: 'transactions', find: (p) => p.getByTestId('due-section').getByTestId('due-mark-paid').first() },
  { key: 'Due card Change date', page: 'transactions', find: (p) => p.getByTestId('due-section').getByTestId('row-change-date').first() },
  { key: 'recurring entry Charged', page: 'allocations', find: (p) => p.getByTestId('entry-charged-button').first() },
  { key: 'recurring entry Posted', page: 'allocations', find: (p) => p.getByTestId('entry-posted-button').first() },
  ...['Due and overdue', 'Not posted yet', 'Upcoming', 'Subscriptions', 'Installments'].map((tab) => ({
    key: `Due card tab ${tab}`,
    page: 'transactions' as const,
    find: (p: Page) => p.getByTestId('due-section').getByRole('tab', { name: new RegExp(`^${tab}`) }),
  })),
  ...['week', 'month', 'year'].map((period) => ({
    key: `dashboard period segment ${period}`,
    page: 'dashboard' as const,
    find: (p: Page) => p.getByRole('group', { name: 'Period for actual totals' }).getByRole('button', { name: period, exact: true }),
  })),
  { key: 'Transactions month arrow previous', page: 'transactions', find: (p) => p.getByRole('button', { name: 'View previous month' }) },
  { key: 'Transactions month arrow next', page: 'transactions', find: (p) => p.getByRole('button', { name: 'View next month' }) },
  { key: 'Cash-flow card Details link', page: 'dashboard', find: (p) => p.locator('[data-onboarding="cashflow-timeline"]').getByRole('link', { name: 'Details' }) },
]

/** The bar's own controls, the same on every page: recorded at STU-990, which drew the bar again. */
const DESKTOP_BAR: readonly (readonly [string, number, number])[] = [
  ['a "₱ Tally & Trace"', 142, 28],
  ['a "Home"', 96, 44],
  ['a "Accounts"', 117, 44],
  ['a "Activity"', 106, 44],
  ['a "Plans"', 94, 44],
  ['a "Forecast"', 115, 44],
  ['button "Add"', 85, 44],
  ['button "MS Mara Santos"', 158, 44],
]

/**
 * Every tap target's desktop size on the three pages at the PR base, `origin/main` bf2f991, before this ticket's
 * sizing changes: `[identity, width, height]` in CSS px. Recorded with `TOUCH_RECORD` (see the header).
 */
const BASE_COMMIT = 'bf2f991'
const DESKTOP_BASE: Record<PageKey, readonly (readonly [string, number, number])[]> = {
  dashboard: [
    ...DESKTOP_BAR,
    ['select#tag-filter', 113, 40],
    ['button "Week"', 69, 32],
    ['button "Month"', 72, 32],
    ['button "Year"', 61, 32],
    ['button#quick-balances-edit', 61, 44],
    ['a#quick-balance-tile', 1182, 60],
    ['a#quick-balance-tile (2)', 1182, 61],
    ['a#quick-balance-tile (3)', 1182, 61],
    ['a "Details"', 46, 20],
    ['button#payable-open', 248, 60],
    ['button#payable-open (2)', 248, 60],
    ['button#payable-open (3)', 248, 60],
    ['button#payable-open (4)', 254, 60],
    ['button#payable-open (5)', 268, 60],
    ['button#payable-open (6)', 248, 60],
  ],
  transactions: [
    ...DESKTOP_BAR,
    ['button#due-section-toggle', 47, 26],
    // STU-687 (AC6): the Due tabs share one non-wrapping row, so each grows to fill it.
    ['tab#due-tab-due', 261.59, 32],
    ['tab#due-tab-not-posted', 245.61, 32],
    ['tab#due-tab-upcoming', 224.59, 32],
    ['tab#due-tab-subscriptions', 239.61, 32],
    ['tab#due-tab-installments', 234.59, 32],
    ['button#due-mark-paid', 74, 26],
    ['button#row-change-date', 89, 26],
    ['button#due-pay', 41, 24],
    ['button#view-to-date', 79, 44],
    ['button#view-scheduled', 99, 44],
    // STU-687 (AC4): search, the month picker and Filters share one toolbar row; the search fills what is left.
    // STU-825: the Month | Year switch joins the row between the search and the month picker, so the search is 133px
    // narrower (556 before): the two segments, the switch's 4px padding on each side and an 8px gap.
    ['input[text]#transactions-search', 423, 40],
    ['button#period-month', 64, 32],
    ['button#period-year', 53, 32],
    ['button "View previous month"', 38, 30],
    ['button "View next month"', 38, 30],
    ['button "Spending breakdown"', 182, 38],
    ['button#transactions-filters-toggle', 91, 38],
    ['button#row-open', 1230, 57],
    ['button#row-open (2)', 1230, 57],
    ['button#row-open (3)', 1230, 57],
    ['button#row-open (4)', 1230, 57],
    ['button#row-open (5)', 1230, 57],
    ['button#row-open (6)', 1230, 57],
    ['button#row-open (7)', 1230, 57],
    ['button#row-open (8)', 1230, 57],
    ['button#row-open (9)', 1230, 57],
    ['button#row-open (10)', 1230, 57],
    ['button#row-open (11)', 1230, 57],
    ['button#row-open (12)', 1230, 57],
    ['button#row-open (13)', 1230, 57],
    ['button#row-open (14)', 1230, 57],
    ['button#row-open (15)', 1230, 57],
    ['button#row-open (16)', 1230, 57],
    ['button#row-open (17)', 1230, 57],
    ['button#row-open (18)', 1230, 57],
    ['button#row-open (19)', 1230, 56],
    ['button "Previous"', 89, 38],
    ['button "1"', 32, 32],
    ['button "Next"', 64, 38],
    ['select "25 50 100"', 41, 26],
  ],
  allocations: [
    ...DESKTOP_BAR,
    ['button "Add recurring entry"', 160, 38],
    ['button "Recurring"', 96, 36],
    ['button "Budgets"', 85, 36],
    ['button "Savings"', 82, 36],
    ['button "Wishlist"', 84, 36],
    // STU-803: the search shares a toolbar row with the tag filter, so it is 154px narrower than at bf2f991 (1232): the filter's label, select and 12px gap.
    ['input[search]#recurring-search', 1078, 44],
    ['select#tag-filter', 113, 40],
    ['select#subscription-sort', 101, 40],
    ['button "Ascending"', 91, 32],
    ['button "Descending"', 100, 32],
    ['button "All"', 41, 32],
    ['button "Active"', 64, 32],
    ['button "Paused"', 72, 32],
    // STU-820: the section's Account filter is the account dropdown (was a 181x40 select): a 240px trigger at the dropdown's 44px height.
    ['button#subscription-account', 240, 44],
    ['button#row-open', 1230, 57],
    ['button#row-open (2)', 1230, 57],
    ['button#entry-charged-button', 66, 24],
    ['button#entry-posted-button', 60, 24],
    ['button#row-open (3)', 1230, 56],
    ['button#entry-charged-button (2)', 66, 24],
    ['button#entry-posted-button (2)', 60, 24],
    ['select#cash-sort', 101, 40],
    ['button "Ascending" (2)', 91, 32],
    ['button "Descending" (2)', 100, 32],
    ['button "All" (2)', 41, 32],
    ['button "Active" (2)', 64, 32],
    ['button "Paused" (2)', 72, 32],
    // STU-820: the section's Account filter is the account dropdown (was a 177x40 select): a 240px trigger at the dropdown's 44px height.
    ['button#cash-account', 240, 44],
    ['button#row-open (4)', 1230, 57],
    ['button#entry-mark-paid-button', 74, 24],
    ['button#row-open (5)', 1230, 57],
    ['button#entry-mark-paid-button (2)', 74, 24],
    ['button#row-open (6)', 1230, 57],
    ['button#entry-mark-paid-button (3)', 74, 24],
    ['button#row-open (7)', 1230, 57],
    ['button#entry-mark-paid-button (4)', 74, 24],
    ['button#row-open (8)', 1230, 56],
    ['button#entry-mark-paid-button (5)', 74, 24],
    ['button "Previous"', 89, 38],
    ['button "1"', 32, 32],
    ['button "2"', 32, 32],
    ['button "Next"', 64, 38],
    ['select#other-sort', 101, 40],
    ['button "Ascending" (3)', 91, 32],
    ['button "Descending" (3)', 100, 32],
    ['button "All" (3)', 41, 32],
    ['button "Active" (3)', 64, 32],
    ['button "Paused" (3)', 72, 32],
    // STU-820: the section's Account filter is the account dropdown (was a 121x40 select): a 240px trigger at the dropdown's 44px height.
    ['button#other-account', 240, 44],
    ['button#row-open (9)', 1230, 56],
    ['button#entry-mark-received-button', 98, 24],
  ],
}

/** The 44px rule's media condition in index.css: the `@media` blocks that set both 44px minimums. */
function cssConditions(): string[] {
  const found = new Set<string>()
  const media = /@media\s+([^{]+)\{/g
  for (let m = media.exec(CSS); m; m = media.exec(CSS)) {
    // The block runs to its matching brace.
    let depth = 1
    let i = media.lastIndex
    while (depth > 0 && i < CSS.length) {
      if (CSS[i] === '{') depth += 1
      else if (CSS[i] === '}') depth -= 1
      i += 1
    }
    const block = CSS.slice(media.lastIndex, i)
    if (/min-height:\s*44px/.test(block) && /min-width:\s*44px/.test(block)) found.add(m[1].trim())
  }
  return [...found]
}

/** The media condition docs/design-system.md rule 9 records, in backticks after `@media`. */
const docCondition = (): string | undefined => /^9\. \*\*Touch targets\*\*[^\n]*\n?[^\n]*`@media ([^`]+)`/m.exec(DOC)?.[1]?.trim()

test.describe('AC1: phone targets are at least 44px', () => {
  for (const c of NAMED) {
    test(`phone targets are at least 44px: ${c.key}`, async ({ page }, testInfo) => {
      test.skip(testInfo.project.name !== 'phone', 'AC1 is about the phone')
      await open(page, pageOf(c.page))
      const control = c.find(page)
      await expect(control).toHaveCount(1)
      await control.scrollIntoViewIfNeeded()
      await expect(control).toBeVisible()
      const box = await control.boundingBox()
      await viewportShot(page, `named-${c.key.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`)
      expect(box?.height ?? 0, `${c.key}: height`).toBeGreaterThanOrEqual(MIN_TARGET)
      expect(box?.width ?? 0, `${c.key}: width`).toBeGreaterThanOrEqual(MIN_TARGET)
    })
  }
})

test.describe('AC2: all phone tap targets are at least 44px', () => {
  for (const p of PAGES) {
    test(`all phone tap targets are at least 44px: ${p.key}`, async ({ page }, testInfo) => {
      test.skip(testInfo.project.name !== 'phone', 'AC2 is about the phone')
      await open(page, p)
      await scrollThrough(page)
      const targets = await targetsOn(page)
      await shot(page, `all-${p.key}`)
      await viewportShot(page, `all-${p.key}-viewport`)
      expect(targets.length, `${p.key}: tap targets found`).toBeGreaterThan(5)
      const offenders = targets.filter((t) => tooSmall(t) && !isExempt(p.key, t)).map((t) => `${t.id}: ${t.width}x${t.height}`)
      expect(offenders, `${p.key}: tap targets under ${MIN_TARGET}px (identity: width x height)`).toEqual([])
    })
  }

  test('all phone tap targets are at least 44px: every exempt link is an inline link on its page', async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== 'phone', 'AC2 is about the phone')
    for (const l of INLINE_LINKS) expect(l.reason.length, `${l.page} "${l.name}": a reason`).toBeGreaterThan(0)
    const pages = [...new Set(INLINE_LINKS.map((l) => l.page))]
    for (const key of pages) {
      await open(page, pageOf(key))
      const targets = await targetsOn(page)
      for (const l of INLINE_LINKS.filter((x) => x.page === key)) {
        expect(targets.some((t) => t.inline && t.name === l.name), `${key} "${l.name}" is an inline link there`).toBe(true)
      }
    }
    await shot(page, 'inline-links')
  })
})

test.describe('AC3: desktop density is unchanged', () => {
  for (const p of PAGES) {
    test(`desktop density is unchanged: ${p.key}`, async ({ page }, testInfo) => {
      test.skip(testInfo.project.name !== 'desktop', 'AC3 is about the desktop')
      await open(page, p)
      await scrollThrough(page)
      const targets = await targetsOn(page)
      await shot(page, `desktop-${p.key}`)
      if (RECORD) {
        const prior = fs.existsSync(RECORD) ? (JSON.parse(fs.readFileSync(RECORD, 'utf8')) as Record<string, unknown>) : {}
        fs.writeFileSync(RECORD, `${JSON.stringify({ ...prior, [p.key]: targets.map((t) => [t.id, t.width, t.height]) }, null, 2)}\n`)
        return
      }
      const base = DESKTOP_BASE[p.key]
      expect(base.length, `${p.key}: sizes recorded at ${BASE_COMMIT}`).toBeGreaterThan(5)
      const now = new Map(targets.map((t) => [t.id, t]))
      const moved = base.flatMap(([id, width, height]) => {
        const t = now.get(id)
        if (!t) return [`${id}: missing`]
        return Math.abs(t.width - width) > 1 || Math.abs(t.height - height) > 1 ? [`${id}: ${width}x${height} at ${BASE_COMMIT}, now ${t.width}x${t.height}`] : []
      })
      expect(moved, `${p.key}: controls more than 1px off their ${BASE_COMMIT} size`).toEqual([])
    })
  }
})

test.describe('AC4: bigger targets cause no horizontal scroll', () => {
  for (const p of PAGES) {
    test(`bigger targets cause no horizontal scroll: ${p.key}`, async ({ page }, testInfo) => {
      test.skip(testInfo.project.name !== 'phone', 'AC4 is about the 390px phone')
      await open(page, p)
      await scrollThrough(page)
      await shot(page, `no-scroll-${p.key}`)
      const width = await page.evaluate(() => document.documentElement.scrollWidth)
      expect(width, `${p.key}: page scroll width`).toBeLessThanOrEqual(PHONE_WIDTH)
    })
  }
})

test.describe('AC5: the phone project meets the 44px media condition', () => {
  test('the phone project meets the 44px media condition', async ({ page }, testInfo) => {
    const conditions = cssConditions()
    expect(conditions, 'index.css has one media condition for the 44px rule').toHaveLength(1)
    const condition = conditions[0] ?? ''
    expect(docCondition(), 'docs/design-system.md rule 9 records the same condition').toBe(condition)
    await open(page, pageOf('dashboard'))
    await shot(page, 'media-condition')
    const matches = await page.evaluate((c) => window.matchMedia(c).matches, condition)
    expect(matches, `matchMedia("${condition}") in the ${testInfo.project.name} project`).toBe(testInfo.project.name === 'phone')
  })
})

// ─── STU-811 ─────────────────────────────────────────────────────────────────────────────────────

/** The Due card's tabs, by test-id slug. */
const DUE_TABS = ['due', 'not-posted', 'upcoming', 'subscriptions', 'installments'] as const
type DueTab = (typeof DUE_TABS)[number]

/** Transactions with every Due card tab holding rows that open their record, the Due card expanded on `tab`. */
async function openDueTab(page: Page, tab: DueTab): Promise<void> {
  const data = withDueRowOpeners(household)
  await mockHousehold(page, data)
  await addRoutes(page, [...householdViewRoutes(data), ...wishlistRoutes(data), ...dueRowRoutes(data)])
  await page.goto('/transactions')
  await expect(page.getByRole('heading', { level: 1, name: 'Activity' })).toBeVisible({ timeout: 15_000 })
  await page.waitForLoadState('networkidle')
  await expandDue(page)
  await page.getByTestId(`due-tab-${tab}`).click()
  await expect(page.getByTestId(`due-tab-${tab}`)).toHaveAttribute('aria-selected', 'true')
  await expect(page.getByTestId(`due-panel-${tab}`).getByTestId('due-row').first()).toBeVisible()
  if (tab === 'due') {
    // The card's statement is on the measured page, with Post due installments now and Pay.
    const statement = page.getByTestId('due-panel-due').locator('[data-testid="due-row"][data-kind="statement"]')
    await expect(statement).toHaveCount(1)
    await expect(statement.getByTestId('due-unposted-post')).toBeVisible()
    await expect(statement.getByTestId('due-pay')).toBeVisible()
  }
  await page.evaluate(() => document.fonts.ready)
  await page.mouse.move(0, 0)
}

/** The Due card's rows: the populated `due-row` lists of the shown tab. */
const DUE_ROWS = '[data-testid="due-section"] [data-testid="due-row"]'

test.describe('STU-811 AC6: Due card row openers meet the 44 px touch minimum', () => {
  for (const tab of DUE_TABS) {
    test(`Due card row openers meet the 44 px touch minimum: ${tab}`, async ({ page }, testInfo) => {
      test.skip(testInfo.project.name !== 'phone', 'AC6 is about the phone')
      await openDueTab(page, tab)
      const titles = page.getByTestId(`due-panel-${tab}`).getByTestId('due-row').locator('button[data-row-title]')
      expect(await titles.count(), `${tab}: row openers`).toBeGreaterThan(0)
      await viewportShot(page, `due-openers-${tab}`)
      for (const title of await titles.all()) {
        await title.scrollIntoViewIfNeeded()
        // The effective hit area: the points of the row a tap lands on the title, sampled just inside the row's
        // corners and edges. The title's stretched area covers its row, so every one of them hits it.
        const hit = await title.evaluate((el) => {
          const row = el.closest('[data-testid="due-row"]')
          if (!row) return null
          const box = row.getBoundingClientRect()
          const inset = 2
          const xs = [box.left + inset, box.left + box.width / 2, box.right - inset]
          const ys = [box.top + inset, box.bottom - inset]
          const points = xs.flatMap((x) => ys.map((y) => [x, y] as const))
          const hits = points.every(([x, y]) => {
            const at = document.elementFromPoint(x, y)
            return at !== null && (at === el || el.contains(at))
          })
          return { name: (el.textContent ?? '').trim(), width: box.width, height: box.height, hits }
        })
        expect(hit, 'the title sits in a Due row').not.toBeNull()
        if (!hit) continue
        expect(hit.hits, `${tab} "${hit.name}": a tap anywhere at the row's edges lands on its title`).toBe(true)
        expect(hit.width, `${tab} "${hit.name}": hit area width`).toBeGreaterThanOrEqual(MIN_TARGET)
        expect(hit.height, `${tab} "${hit.name}": hit area height`).toBeGreaterThanOrEqual(MIN_TARGET)
      }
    })
  }
})

test.describe('STU-811 AC7: Due card row lists pass the touch-target check', () => {
  for (const tab of DUE_TABS) {
    test(`Due card row lists pass the touch-target check: ${tab}`, async ({ page }, testInfo) => {
      test.skip(testInfo.project.name !== 'phone', 'the touch-target check is about the phone')
      await openDueTab(page, tab)
      const targets = await targetsOn(page, DUE_ROWS)
      await viewportShot(page, `due-rows-${tab}`)
      expect(targets.length, `${tab}: tap targets in the Due rows`).toBeGreaterThan(0)
      const offenders = targets.filter((t) => tooSmall(t)).map((t) => `${t.id}: ${t.width}x${t.height}`)
      expect(offenders, `${tab}: Due row tap targets under ${MIN_TARGET}px (identity: width x height)`).toEqual([])
    })
  }
})

test.describe('STU-1004: a switch keeps its size on touch, and only what is pressed grows', () => {
  /** The three switches there are, and how to get to each. */
  const SWITCHES: readonly { name: string; show: (page: Page) => Promise<unknown> }[] = [
    { name: 'Animations', show: (page) => page.goto('/settings') },
    {
      name: 'Account active',
      show: async (page) => {
        await page.goto('/accounts')
        await page.getByRole('button', { name: 'Add account', exact: true }).click()
      },
    },
    {
      name: 'Carry over to next period',
      show: async (page) => {
        await page.goto('/allocations?tab=budgets')
        await page.getByRole('button', { name: 'Add budget', exact: true }).click()
        await page.locator('.modal-backdrop [data-field="target_amount"]').fill('3000')
      },
    },
  ]
  for (const { name, show } of SWITCHES) {
    test(`a switch keeps its size on touch: ${name}`, async ({ page }, testInfo) => {
      await mockHousehold(page, household)
      await addRoutes(page, [...householdViewRoutes(household), ...wishlistRoutes(household)])
      await show(page)
      const control = page.getByRole('switch', { name, exact: true })
      await expect(control).toBeEnabled({ timeout: 15_000 })
      await labelOf(control).scrollIntoViewIfNeeded()
      const boxOf = async (what: Locator): Promise<{ x: number; y: number; width: number; height: number }> => {
        const box = await what.boundingBox()
        if (!box) throw new Error(`${name} has no box`)
        return box
      }
      const start = await control.isChecked()
      for (const on of [start, !start]) {
        await expect(control).toBeChecked({ checked: on })
        // At rest: the knob's slide has ended.
        await expect.poll(() => trackOf(control).evaluate((el) => el.getAnimations({ subtree: true }).length)).toBe(0)
        const [label, track, knob] = [await boxOf(labelOf(control)), await boxOf(trackOf(control)), await boxOf(trackOf(control).locator('> span'))]
        expect([track.width, track.height], 'the track').toEqual([44, 24])
        expect([knob.width, knob.height], 'the knob').toEqual([16, 16])
        expect(knob.x, 'inside the track').toBeGreaterThan(track.x)
        expect(knob.x + knob.width).toBeLessThan(track.x + track.width)
        expect(knob.y + knob.height / 2, 'halfway down it').toBeCloseTo(track.y + track.height / 2, 0)
        expect(knob.x + knob.width / 2 > track.x + track.width / 2, 'to the right when it is on').toBe(on)
        const touch = testInfo.project.name === 'phone'
        expect([label.width, label.height], 'what is pressed').toEqual([44, touch ? MIN_TARGET : 24])
        expect(label.y + label.height / 2, 'the track is in the middle of it').toBeCloseTo(track.y + track.height / 2, 0)
        // Above the track on touch, where only the label is.
        const [x, y] = [label.x + label.width / 2, label.y + 4]
        if (touch) {
          expect(y).toBeLessThan(track.y)
          await page.touchscreen.tap(x, y)
        } else await page.mouse.click(x, y)
        await expect(control, 'a press turns it').toBeChecked({ checked: !on })
      }
    })
  }
})
