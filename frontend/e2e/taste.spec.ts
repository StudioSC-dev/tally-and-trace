// STU-743: the taste fixes from the redesign's visual checks. The phone tab labels have room, small captions and
// status text are quiet (docs/design-system.md: 12-13px, 400-500, `muted`), "Mark as not posted" is not a warning, the
// Settings custom colour swatch is empty until a colour is chosen, and the dashboard tag filter exposes a long name.
// The API is faked in the browser with the shared household fixture; there is no backend.
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, test } from '@playwright/test'
import type { Locator, Page } from '@playwright/test'
import type { Transaction } from '@tally-trace/shared'
import { addButton, endMoves } from './support/add'
import { accountDetailRoutes, household, householdViewRoutes, LONG_TAG, mockHousehold, withDollars, withLongTag, withShortfalls, withUnpostedRide, wishlistRoutes } from './support/fixtures/household'
import type { HouseholdData } from './support/fixtures/household'
import { forecastOf, planned } from './support/forecast'
import { addRoutes, apiRoute } from './support/mockApi'
import { LISTS } from './support/lists'
import { FIELD, nativeSelects } from './support/select'
import { shot } from './support/shot'
import { expandDue, pressAtOnce } from './support/transactions'
import { chooseTag, closeTagFilter, openTagFilter, showsTag, tagChip, tagField, tagFilters } from './support/tagFilter'

const READY_MS = 15_000

/** The four phone tab labels at the PR base (BottomNav.tsx): exact text, in order. */
const TAB_LABELS = ['Home', 'Accounts', 'Activity', 'Plans', 'Forecast']
/** The bar's height at the PR base (`h-16`). */
const BAR_HEIGHT = 64

/** docs/design-system.md tokens, as the browser computes them. */
const MUTED = 'rgb(74, 89, 80)'
const WARN = { light: 'rgb(135, 80, 0)', dark: 'rgb(228, 176, 98)' }
const LINE_STRONG = { light: 'rgb(116, 136, 112)', dark: 'rgb(92, 117, 99)' }

type Scheme = 'light' | 'dark'

async function open(page: Page, url: string, ready: Locator | ((p: Page) => Locator), data: HouseholdData = household, scheme: Scheme = 'light'): Promise<void> {
  await page.emulateMedia({ colorScheme: scheme })
  await mockHousehold(page, data)
  await page.goto(url)
  await expect(typeof ready === 'function' ? ready(page) : ready).toBeVisible({ timeout: READY_MS })
  await page.waitForLoadState('networkidle')
  await page.evaluate(() => document.fonts.ready)
}

/** A viewport screenshot, for fixed layers (tab bar, dialogs), saved under `shot()`'s naming. */
async function viewportShot(page: Page, name: string): Promise<void> {
  const info = test.info()
  const spec = path.basename(info.file).replace(/\.spec\.ts$/, '')
  await page.screenshot({ path: path.join(info.project.outputDir, 'screens', `${spec}-${name}-${info.project.name}.png`), animations: 'disabled' })
}

async function boxOf(el: Locator): Promise<{ x: number; y: number; width: number; height: number }> {
  const b = await el.boundingBox()
  if (!b) throw new Error('element has no box')
  return b
}

const typeOf = (el: Locator): Promise<{ weight: number; size: string; color: string }> =>
  el.evaluate((e) => {
    const s = getComputedStyle(e)
    return { weight: Number(s.fontWeight), size: s.fontSize, color: s.color }
  })

const quickBalances = (page: Page): Locator => page.getByTestId('quick-balance-tile').first()
const rows = (page: Page): Locator => page.locator('[data-transaction-id]')
/** The rows that open and say nothing about their state: they are posted. */
const postedRows = (page: Page): Locator => rows(page).filter({ has: page.getByTestId('row-open'), hasNot: page.getByTestId('transaction-status') })

// ─── AC1 ────────────────────────────────────────────────────────────────────────────────────────

test('tab labels have room', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'phone', 'the tab bar is the phone layout')
  await open(page, '/', page.getByRole('heading', { level: 1, name: 'Home' }))
  const labels = page.locator('nav.safe-area-bottom span.nav-label')
  await expect(labels).toHaveCount(TAB_LABELS.length)
  expect((await labels.allInnerTexts()).map((t) => t.trim()), 'the names of the pages, in order').toEqual(TAB_LABELS)
  const boxes = []
  for (let i = 0; i < TAB_LABELS.length; i += 1) boxes.push(await boxOf(labels.nth(i)))
  testInfo.annotations.push({ type: 'boxes', description: JSON.stringify(boxes.map((b) => [Math.round(b.x), Math.round(b.width)])) })
  for (let i = 1; i < TAB_LABELS.length; i += 1) {
    const gap = boxes[i].x - (boxes[i - 1].x + boxes[i - 1].width)
    expect(gap, `labels ${TAB_LABELS[i - 1]} and ${TAB_LABELS[i]} are at least 8px apart`).toBeGreaterThanOrEqual(8)
  }
  expect(boxes[0].x, 'the first label is at least 8px from the left edge').toBeGreaterThanOrEqual(8)
  expect(390 - (boxes[4].x + boxes[4].width), 'the last label is at least 8px from the right edge').toBeGreaterThanOrEqual(8)
  const lines = await labels.evaluateAll((all) => all.map((e) => Math.round(e.getBoundingClientRect().height / parseFloat(getComputedStyle(e).lineHeight))))
  expect(lines, 'each label is one line').toEqual([1, 1, 1, 1, 1])
  const bar = await boxOf(page.locator('nav.safe-area-bottom > div'))
  expect(Math.abs(bar.height - BAR_HEIGHT), 'the bar height is unchanged from the base').toBeLessThanOrEqual(2)
  await viewportShot(page, 'tab-labels')
})

// ─── AC2 ────────────────────────────────────────────────────────────────────────────────────────

const quiet = (t: { weight: number; size: string; color: string }, colour: string = MUTED): string[] => [
  [400, 500].includes(t.weight) ? '' : `weight ${t.weight}`,
  ['12px', '13px'].includes(t.size) ? '' : `size ${t.size}`,
  t.color === colour ? '' : `colour ${t.color}`,
].filter((x) => x !== '')

test('captions are quiet: dashboard', async ({ page }) => {
  await open(page, '/', quickBalances(page), household)
  // STU-997: a row names the type of its account as Accounts does, under the name.
  const captions = page.getByTestId('quick-balance-type')
  expect(await captions.count(), 'there are kind captions').toBeGreaterThan(0)
  const kinds = new Set((await captions.allInnerTexts()).map((t) => t.trim()))
  for (const k of ['Checking', 'Credit', 'E-wallet']) expect.soft([...kinds].some((t) => t.startsWith(k)), `the fixture shows a ${k} caption`).toBe(true)
  for (let i = 0; i < (await captions.count()); i += 1) expect.soft(quiet(await typeOf(captions.nth(i))), `kind caption ${i}`).toEqual([])
  const owed = page.getByTestId('quick-balance-owed').getByText('Owed', { exact: true }).first()
  await expect(owed, 'the Owed line label').toHaveText('Owed')
  expect(quiet(await typeOf(owed)), 'the Owed line label').toEqual([])
  // STU-997: in place of the "Also coming up" heading, the line under a due row's name.
  const facts = page.getByTestId('due-facts').first()
  await expect(facts).toBeVisible()
  expect(quiet(await typeOf(facts)), "a due row's date and account").toEqual([])
  await shot(page, 'captions-dashboard')
})

test('captions are quiet: transaction row status', async ({ page }) => {
  // The fixture's list has no unposted row dated on or before today, so one is added: a posted expense, not posted.
  const source = household.transactions.find((t) => t.view !== 'limited' && t.is_posted && t.transaction_type === 'debit' && t.transaction_date <= household.today)
  if (!source) throw new Error('the fixture has no posted expense')
  const pending = { ...source, id: 9001, description: 'Pending clone', is_posted: false }
  await open(page, '/transactions', rows(page).first(), { ...household, transactions: [pending, ...household.transactions] })
  // A posted row says nothing about its state (STU-996).
  const status = rows(page).getByTestId('transaction-status')
  await expect(status, "the fixture's unposted row says so").toHaveText(['Pending'])
  expect(quiet(await typeOf(status), MUTED), 'Pending status text').toEqual([])
  await shot(page, 'captions-transactions')
})

// ─── AC3 ────────────────────────────────────────────────────────────────────────────────────────

for (const scheme of ['light', 'dark'] as const) {
  test(`undo is not a warning: ${scheme}`, async ({ page }) => {
    await open(page, '/transactions', rows(page).first(), household, scheme)
    await postedRows(page).first().click()
    const undo = page.getByRole('button', { name: 'Mark as not posted' })
    await expect(undo).toBeVisible()
    expect(['secondary', 'quiet'], 'the variant is neutral').toContain(await undo.getAttribute('data-variant'))
    const colours = await undo.evaluate((e) => {
      const s = getComputedStyle(e)
      return [s.color, s.borderTopColor, s.backgroundColor]
    })
    for (const c of colours) expect(c, 'no colour of the control is the warn token').not.toBe(WARN[scheme])
    await viewportShot(page, `undo-${scheme}`)
  })
}

// ─── AC4 ────────────────────────────────────────────────────────────────────────────────────────

for (const dialog of [
  { name: 'tag', open: 'Add tag' },
  { name: 'category', open: 'Add category' },
] as const) {
  for (const scheme of ['light', 'dark'] as const) {
    test(`custom swatch is neutral until chosen: ${dialog.name} ${scheme}`, async ({ page }) => {
      await open(page, '/settings', page.getByRole('button', { name: dialog.open, exact: true }), household, scheme)
      await page.getByRole('button', { name: dialog.open, exact: true }).click()
      const picker = page.getByLabel(/custom/i)
      await expect(picker, 'the custom swatch has an accessible name with "custom"').toHaveCount(1)
      const swatch = page.getByTestId('custom-swatch')
      const look = () => swatch.evaluate((e) => {
        const s = getComputedStyle(e)
        return { bg: s.backgroundColor, width: s.borderTopWidth, color: s.borderTopColor, style: s.borderTopStyle }
      })
      expect(await look(), 'no custom colour: transparent, a 1px line-strong border').toEqual({ bg: 'rgba(0, 0, 0, 0)', width: '1px', color: LINE_STRONG[scheme], style: 'solid' })
      await viewportShot(page, `swatch-empty-${dialog.name}-${scheme}`)
      await picker.fill('#123456')
      expect((await look()).bg, 'a chosen custom colour fills the swatch').toBe('rgb(18, 52, 86)')
      await viewportShot(page, `swatch-chosen-${dialog.name}-${scheme}`)
    })
  }
}

// ─── AC5 ────────────────────────────────────────────────────────────────────────────────────────

test('truncated tag names are exposed', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'phone', 'the clipped filter is the phone layout')
  await open(page, '/', tagFilters(page), withLongTag(household))
  await openTagFilter(page)
  const filter = tagField(page)
  await chooseTag(page, LONG_TAG.name)
  await showsTag(page, LONG_TAG.name)
  const words = filter.locator('[data-select-words]')
  expect(await words.evaluate((e) => e.scrollWidth - e.clientWidth), 'the name is cut in the closed field').toBeGreaterThan(0)
  await expect(filter, 'a screen reader has the full tag name').toHaveAccessibleDescription(LONG_TAG.name)
  await expect(words, 'the title has the full tag name').toHaveAttribute('title', LONG_TAG.name)
  await closeTagFilter(page)
  await expect(tagChip(page), 'so has the chip').toHaveAttribute('title', LONG_TAG.name)
  const widths = await page.evaluate(() => {
    const header = document.querySelector('main h1')?.parentElement?.parentElement
    return { doc: document.documentElement.scrollWidth, header: header ? header.scrollWidth - header.clientWidth : 0 }
  })
  expect(widths.doc, 'the page has no horizontal overflow').toBeLessThanOrEqual(390)
  expect(widths.header, 'the dashboard header has no horizontal overflow').toBeLessThanOrEqual(0)
  await shot(page, 'tag-filter')
})

// ─── AC6 ────────────────────────────────────────────────────────────────────────────────────────

test('taste fixes change only their targets: quick balances and the header', async ({ page }, testInfo) => {
  await open(page, '/', quickBalances(page), withDollars(household))
  const phone = testInfo.project.name === 'phone'
  const tiles = await page.getByTestId('quick-balance-tile').evaluateAll((all) =>
    all.map((t) => ({ id: t.getAttribute('data-account-id'), figures: (t.querySelector('[data-testid="quick-balance-figures"]')?.textContent ?? '').replace(/\s+/g, ' ').trim() })))
  const expected = household.accounts.filter((a) => tiles.some((t) => t.id === String(a.id)))
  expect(tiles.length, 'the fixture pins tiles').toBeGreaterThan(0)
  expect(expected.length, 'every tile is a fixture account').toBe(tiles.length)
  for (const t of tiles) {
    const account = household.accounts.find((a) => String(a.id) === t.id)
    const digits = Math.abs(account?.balance ?? 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
    expect.soft(t.figures, `account ${t.id} keeps its fixture balance ${digits}`).toContain(digits)
  }
  const title = await boxOf(page.locator('main h1'))
  const tag = await boxOf(tagFilters(page))
  const period = await boxOf(page.getByRole('group', { name: 'Period for actual totals' }))
  const centre = (b: { y: number; height: number }): number => b.y + b.height / 2
  if (phone) {
    expect(tag.y, 'Filters sits below the title').toBeGreaterThanOrEqual(title.y + title.height)
    expect(Math.abs(centre(tag) - centre(period)), 'the controls share the next row').toBeLessThanOrEqual(2)
  } else {
    expect(Math.abs(centre(tag) - centre(title)), 'Filters is on the title row').toBeLessThanOrEqual(2)
    expect(Math.abs(centre(period) - centre(title)), 'the period group is on the title row').toBeLessThanOrEqual(2)
  }
  await shot(page, 'unchanged-dashboard')
})

test('taste fixes change only their targets: transactions', async ({ page }) => {
  const api = await mockHousehold(page, household)
  await page.goto('/transactions')
  await expect(rows(page).first()).toBeVisible({ timeout: READY_MS })
  const row = postedRows(page).first()
  const id = Number(await row.getAttribute('data-transaction-id'))
  const found = household.transactions.find((t) => t.id === id)
  if (!found || found.view === 'limited') throw new Error(`fixture transaction ${id} not found`)
  const txn = found
  await addRoutes(page, [apiRoute<Transaction>('PUT', `/transactions/${id}`, { ...txn, is_posted: false })])
  const amount = Math.abs(txn.amount).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
  await expect(row, 'the row keeps its fixture figure').toContainText(amount)
  await row.click()
  await pressAtOnce(page.getByRole('button', { name: 'Mark as not posted' }))
  await expect.poll(() => api.bodies('PUT', `/transactions/${id}`).length, 'one update is sent').toBe(1)
  expect(api.bodies('PUT', `/transactions/${id}`)[0], 'the same request as at the base').toEqual({ is_posted: false, amount: txn.projected_amount ?? txn.amount, currency: txn.currency })
  await viewportShot(page, 'unchanged-transactions')
})

test('mark as not posted says it is saving and is sent once', async ({ page }) => {
  await open(page, '/transactions', rows(page).first(), household, 'light')
  const row = postedRows(page).first()
  const id = Number(await row.getAttribute('data-transaction-id'))
  const txn = household.transactions.find((t) => t.id === id)
  if (!txn || txn.view === 'limited') throw new Error(`fixture transaction ${id} not found`)
  const sent: unknown[] = []
  let letGo: () => void = () => undefined
  const held = new Promise<void>((resolve) => (letGo = resolve))
  await page.route(`**/api/v1/transactions/${id}`, async (route) => {
    if (route.request().method() !== 'PUT') return route.fallback()
    sent.push(route.request().postDataJSON())
    await held
    await route.fulfill({ json: { ...txn, is_posted: false } })
  })
  await row.click()
  const dialog = page.getByRole('dialog')
  await pressAtOnce(dialog.getByRole('button', { name: 'Mark as not posted', exact: true }))
  const saving = dialog.getByRole('button', { name: 'Saving…', exact: true })
  await expect(saving).toBeVisible()
  await saving.click({ force: true })
  await saving.press('Enter')
  expect(sent, 'what was sent').toHaveLength(1)
  letGo()
  await expect(saving).toHaveCount(0)
  await expect(dialog.getByRole('button', { name: 'Mark as not posted', exact: true })).toHaveCount(0)
  expect(sent, 'what was sent in all').toHaveLength(1)
})

// ─── STU-986: one radius, and shadows only where named (docs/design-system.md, "Radius" and "Elevation") ───────────

/** The shadows and the two colours the checks below need, as the browser computes them. */
const LOOK = {
  light: { add: 'rgb(169, 221, 188)', panel: 'rgba(12, 19, 15, 0.14) 0px 1px 2px 0px', overlay: 'rgba(12, 19, 15, 0.28) 0px 12px 40px 0px', accent: 'rgb(34, 72, 58)', surface: 'rgb(250, 252, 249)', sunken: 'rgb(217, 225, 214)', edge: 'rgb(116, 136, 112)' },
  dark: { add: 'rgb(147, 205, 169)', panel: 'rgba(0, 0, 0, 0.4) 0px 1px 2px 0px', overlay: 'rgba(0, 0, 0, 0.6) 0px 12px 40px 0px', accent: 'rgb(147, 205, 169)', surface: 'rgb(26, 38, 31)', sunken: 'rgb(36, 51, 42)', edge: 'rgb(92, 117, 99)' },
} as const
const SCHEMES = ['light', 'dark'] as const

const lookData = withUnpostedRide(household)
const cardId = household.accounts.find((a) => a.account_type === 'credit')?.id ?? 0
const PAGES: { name: string; url: string; title: string | RegExp; act?: (page: Page) => Promise<unknown> }[] = [
  { name: 'home', url: '/', title: 'Home' },
  { name: 'accounts', url: '/accounts', title: 'Accounts' },
  { name: 'one account', url: `/accounts/${cardId}`, title: /HSBC Red/ },
  { name: 'transactions', url: '/transactions', title: 'Activity' },
  { name: 'allocations', url: '/allocations?tab=recurring', title: 'Plans', act: expandDue },
  { name: 'budgets', url: '/allocations?tab=budgets', title: 'Plans' },
  { name: 'forecast', url: '/forecast', title: 'Forecast' },
  { name: 'settings', url: '/settings', title: 'Settings' },
]

async function openLook(page: Page, p: (typeof PAGES)[number], scheme: Scheme = 'light', data: HouseholdData = lookData): Promise<void> {
  await page.emulateMedia({ colorScheme: scheme })
  await mockHousehold(page, data)
  await addRoutes(page, [...householdViewRoutes(data), ...wishlistRoutes(data), ...accountDetailRoutes(data, cardId)])
  await page.goto(p.url)
  await expect(page.getByRole('heading', { level: 1, name: p.title })).toBeVisible({ timeout: READY_MS })
  await page.waitForLoadState('networkidle')
  await expect(page.locator('[data-testid$="-pending"]:visible, [data-testid$="-loading"]:visible')).toHaveCount(0)
  await p.act?.(page)
  await page.mouse.move(0, 0)
}

interface Corners {
  /** How many boxes of each kind were looked at, so a check that finds nothing shows. */
  seen: Record<string, number>
  wrong: string[]
}

/** Every visible box, sorted into its kind, with the corners that kind must have. */
const cornersOf = (page: Page): Promise<Corners> =>
  page.evaluate((field) => {
    const seen: Record<string, number> = {}
    const wrong: string[] = []
    const CLEAR = 'rgba(0, 0, 0, 0)'
    const check = (kind: string, el: Element, got: string, want: string) => {
      seen[kind] = (seen[kind] ?? 0) + 1
      if (got !== want) wrong.push(`${kind}: ${got} not ${want}: <${el.tagName.toLowerCase()} class="${el.getAttribute('class') ?? ''}">`)
    }
    for (const el of Array.from(document.querySelectorAll('#root *'))) {
      if (el.closest('svg')) continue
      const box = el.getBoundingClientRect()
      if (box.width === 0 || box.height === 0) continue
      const s = getComputedStyle(el)
      const got = [s.borderTopLeftRadius, s.borderTopRightRadius, s.borderBottomRightRadius, s.borderBottomLeftRadius].join(' ')
      const all = (r: string): string => `${r} ${r} ${r} ${r}`
      const borders = [s.borderTopWidth, s.borderRightWidth, s.borderBottomWidth, s.borderLeftWidth].map(parseFloat)
      const filled = s.backgroundColor !== CLEAR
      const boxed = borders.every((w) => w > 0)
      const is = (selector: string): boolean => el.matches(selector)

      if (is('input[type="checkbox"], input[type="radio"]')) continue
      if (is('[data-testid="row"]')) {
        // The last row follows the sheet's bottom corners. The table's head and a phone's first day are over the first.
        const last = !el.nextElementSibling && !el.closest('[data-day]')?.nextElementSibling ? '11px' : '0px'
        // A table's row can't be rounded, so the cells at its two ends are.
        const [left, right] = el instanceof HTMLTableRowElement ? [getComputedStyle(el.cells[0]), getComputedStyle(el.cells[el.cells.length - 1])] : [s, s]
        check('row', el, [left.borderTopLeftRadius, right.borderTopRightRadius, right.borderBottomRightRadius, left.borderBottomLeftRadius].join(' '), `0px 0px ${last} ${last}`)
      } else if (is('[data-testid="due-row"]')) {
        // Plans' rows are divided by rules inside their panel and have no fill, so they have no corner.
        check('row', el, got, all('0px'))
      } else if (is('.swatch, .rounded-full')) {
        check('round', el, got, all('9999px'))
        // A circle, a thin bar, or a switch: nothing else is round.
        const bar = box.height <= 12 && box.width > box.height
        if (Math.abs(box.width - box.height) > 1 && !bar && !is('.switch-track')) wrong.push(`round but not a circle or a bar: class="${el.getAttribute('class') ?? ''}"`)
      } else if (is('.account-mark')) check('tile', el, got, all('4px'))
      else if (is('.seg, .seg-pill')) check('selection rule', el, got, all('12px'))
      else if (is(`input, ${field}, textarea, .input-field, .select-field, [data-account-select-trigger]`)) check('field', el, got, all('0px'))
      else if (is('.card, .stat-card, [data-testid="list-sheet"], [data-testid="leading-figure"]')) check('panel', el, got, all('12px'))
      else if (is('.button')) check('button', el, got, all('12px'))
      else if (boxed) check('bordered box', el, got, all('12px'))
      else if (is('.rounded')) check('box', el, got, all('12px'))
      // A fill as wide as its parent is a band across it, not a box.
      else if (filled && box.height > 16 && box.width < (el.parentElement?.clientWidth ?? 0) - 1 && s.position !== 'absolute') check('filled box', el, got, all('12px'))
      // Anything else with a corner fills a bordered box to its edge, so it takes the border's width off the radius.
      else if (got !== all('0px')) check('nested in a border', el, got.split(' ').every((r) => r === '11px' || r === '0px') ? 'nested' : got, 'nested')
    }
    return { seen, wrong }
  }, FIELD)

for (const p of PAGES) {
  test(`one radius: ${p.name}`, async ({ page }) => {
    await openLook(page, p)
    const { seen, wrong } = await cornersOf(page)
    test.info().annotations.push({ type: 'boxes', description: JSON.stringify(seen) })
    if (p.name !== 'forecast') expect(seen.button ?? 0, 'the page has buttons to check').toBeGreaterThan(0)
    expect((seen.panel ?? 0) + (seen['bordered box'] ?? 0), 'the page has panels to check').toBeGreaterThan(0)
    if (['transactions', 'allocations'].includes(p.name)) expect(seen.row, 'the page has sheet rows to check').toBeGreaterThan(1)
    if (['home', 'budgets', 'transactions'].includes(p.name)) expect(seen.round, 'the page has dots or bars to check').toBeGreaterThan(0)
    expect(wrong).toEqual([])
    await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'dark'))
    expect((await cornersOf(page)).wrong, 'dark').toEqual([])
    await shot(page, `radius-${p.name.replace(' ', '-')}`)
  })
}

/**
 * Every visible shadow or glow, and every panel with or without one: what it is, less the layers a Tailwind utility
 * leaves empty. A panel is a box in the surface colour with the radius on every corner, whatever its class, so a new
 * one is checked too. On the page background it is a "panel", inside another panel or a dialog it is "nested".
 */
const shadowsOf = (page: Page): Promise<{ what: string; shadow: string }[]> =>
  page.evaluate(() => {
    const probe = document.createElement('i')
    probe.style.backgroundColor = 'rgb(var(--surface))'
    document.body.appendChild(probe)
    const surface = getComputedStyle(probe).backgroundColor
    probe.remove()
    const isPanel = (el: Element): boolean => {
      const s = getComputedStyle(el)
      // Home's lead (STU-994) and an account's balance (STU-995) are panels on the bars' dark ground, so neither their
      // class nor their colour gives them away.
      if (el.matches('.card, .stat-card, [data-testid="list-sheet"], [data-testid="leading-figure"], [data-testid="balance-panel"]')) return true
      const round = [s.borderTopLeftRadius, s.borderTopRightRadius, s.borderBottomRightRadius, s.borderBottomLeftRadius].every((r) => r === '12px')
      const floats = s.position === 'absolute' || s.position === 'fixed' || el.closest('[data-testid="toast-stack"]') !== null
      return round && s.backgroundColor === surface && !floats && !el.matches('button, a, input, .min-h-full > *')
    }
    const isNested = (el: Element): boolean => {
      for (let up = el.parentElement; up; up = up.parentElement) if (isPanel(up) || up.matches('.fixed.inset-0')) return true
      return false
    }
    return Array.from(document.querySelectorAll('body *')).flatMap((el) => {
      const box = el.getBoundingClientRect()
      const s = getComputedStyle(el)
      if (box.width === 0 || box.height === 0) return []
      const what = el.matches('[data-add-entry]')
        ? 'add'
        : isPanel(el)
        ? isNested(el) ? 'nested' : 'panel'
        : el.matches('.seg-pill:not(.nav-mark), .seg.is-selected:not(.seg-strip *)')
          ? 'selected'
          : el.matches('.switch.is-selected > .switch-track') ? 'switch' : `<${el.tagName.toLowerCase()} class="${el.getAttribute('class') ?? ''}">`
      const shadow = s.boxShadow.replace(/rgba\(0, 0, 0, 0\) 0px 0px 0px 0px(, )?/g, '')
      const glow = [s.filter, s.textShadow].filter((v) => v !== 'none').join(' ')
      const drawn = shadow === 'none' || shadow === '' ? '' : shadow
      return drawn || glow || ['add', 'panel', 'nested', 'selected', 'switch'].includes(what) ? [{ what, shadow: `${drawn}${glow}` }] : []
    })
  })

/** How many panels each page shows on its background, at the least, so a check that finds too few fails. An account's page has three: its balance, its terms and its list (STU-996). Recurring has two: what is due, and every entry. */
const PANELS: Record<string, number> = { home: 6, accounts: 5, 'one account': 3, transactions: 1, allocations: 2, budgets: 5, forecast: 3, settings: 5, household: 3 }

for (const p of [...PAGES, { name: 'household', url: '/household', title: 'Accounts' }]) {
  test(`shadows only where named: ${p.name}`, async ({ page }) => {
    await openLook(page, p)
    for (const scheme of SCHEMES) {
      await page.evaluate((t) => document.documentElement.setAttribute('data-theme', t), scheme)
      const { add, panel, edge, accent } = LOOK[scheme]
      const found = await shadowsOf(page)
      expect(found.filter((f) => f.what === 'panel').length, 'the panels on the page background').toBeGreaterThanOrEqual(PANELS[p.name])
      expect(found.filter((f) => f.what === 'add'), 'one Add, which glows').toHaveLength(1)
      const wanted: Record<string, string> = { add: `${add} 0px 0px 18px -4px`, panel, nested: '', selected: `${edge} 0px 0px 0px 1px inset`, switch: `${accent} 0px -2px 0px 0px inset` }
      // A theme change moves the edge's colour at 100ms.
      await expect.poll(async () => (await shadowsOf(page)).filter((f) => f.shadow !== wanted[f.what]), { message: `shadows in ${scheme}` }).toEqual([])
    }
  })
}

for (const scheme of SCHEMES) {
  test(`shadows only where named: dialog, account picker and menu, ${scheme}`, async ({ page }, testInfo) => {
    const { overlay } = LOOK[scheme]
    const drawn = async (el: Locator): Promise<{ shadow: string; radius: string }> =>
      el.evaluate((e) => {
        const s = getComputedStyle(e)
        return { shadow: s.boxShadow.replace(/rgba\(0, 0, 0, 0\) 0px 0px 0px 0px, /g, ''), radius: [s.borderTopLeftRadius, s.borderTopRightRadius, s.borderBottomRightRadius, s.borderBottomLeftRadius].join(' ') }
      })
    const onlyOverlays = async (count: number): Promise<void> => {
      const others = (await shadowsOf(page)).filter((f) => !['add', 'panel', 'nested', 'selected', 'switch'].includes(f.what))
      expect(others.map((f) => f.shadow), 'the open overlays, and nothing else').toEqual(new Array<string>(count).fill(overlay))
    }
    await openLook(page, PAGES[1], scheme)
    await page.getByRole('button', { name: 'Add account', exact: true }).click()
    const dialog = page.locator('.fixed.inset-0.overflow-y-auto.bg-scrim\\/60 > .min-h-full > *').last()
    await expect(dialog).toBeVisible()
    const phone = testInfo.project.name === 'phone'
    // On a phone both stand at its bottom.
    const radius = phone ? '12px 12px 0px 0px' : '12px 12px 12px 12px'
    expect(await drawn(dialog), 'the Add account dialog').toEqual({ shadow: overlay, radius })
    await onlyOverlays(1)
    await viewportShot(page, `overlay-dialog-${scheme}`)

    await openLook(page, PAGES[3], scheme)
    await addButton(page).click()
    await page.locator('[data-account-select-trigger][data-field="account_id"]').first().click()
    const picker = phone ? page.locator('[data-account-select-sheet] > [role="dialog"]') : page.locator('[data-account-select-popup]')
    await expect(picker).toBeVisible()
    expect(await drawn(picker), 'the open account picker').toEqual({ shadow: overlay, radius })
    await onlyOverlays(2)
    await viewportShot(page, `overlay-picker-${scheme}`)

    await openLook(page, PAGES[0], scheme)
    await page.getByRole('button', { name: /^MS/ }).click()
    const menu = page.getByTestId('menu-panel').filter({ hasText: 'Sign out' })
    await expect(menu).toBeVisible()
    expect(await drawn(menu), 'the user menu').toEqual({ shadow: overlay, radius: '12px 12px 12px 12px' })
    await onlyOverlays(1)

    // The day read in the forecast chart is said in a line above it (STU-991), so nothing floats.
    await openLook(page, PAGES[6], scheme)
    await page.getByTestId('forecast-chart').focus()
    await page.keyboard.press('End')
    await expect(page.locator('.chart-guide').first()).toBeAttached()
    await onlyOverlays(0)
  })

  test(`shadows only where named: a toast, ${scheme}`, async ({ page }, testInfo) => {
    // A link to a transaction that is gone says so in a toast.
    await openLook(page, PAGES[3], scheme)
    await addRoutes(page, [apiRoute('GET', '/transactions/999999', { detail: 'Transaction not found' }, 404)])
    await page.goto('/transactions?edit=999999')
    const toast = page.getByTestId('toast')
    await expect(toast).toBeVisible()
    await expect(toast).toHaveCSS('border-top-left-radius', '12px')
    expect(await toast.evaluate((e) => getComputedStyle(e).boxShadow)).toContain(LOOK[scheme].overlay)
    // It rises as it arrives.
    await endMoves(page)
    // Nothing cuts the shadow off, and the toast is 24px from the corner, or 16px from each side.
    await expect(page.getByTestId('toast-stack')).toHaveCSS('overflow', 'visible')
    const [box, size] = [await boxOf(toast), page.viewportSize()]
    const right = (size?.width ?? 0) - box.x - box.width
    if (testInfo.project.name === 'phone') expect({ left: box.x, right }).toEqual({ left: 16, right: 16 })
    else expect({ width: box.width, right, bottom: (size?.height ?? 0) - box.y - box.height }).toEqual({ width: 384, right: 24, bottom: 24 })
    await viewportShot(page, `overlay-toast-${scheme}`)
  })

  test(`shadows only where named: a selected tab and a focused control keep their marks, ${scheme}`, async ({ page }, testInfo) => {
    const { accent, edge, sunken } = LOOK[scheme]
    await openLook(page, PAGES[4], scheme)
    const tab = page.locator('main .seg.is-selected').filter({ hasText: 'Recurring' })
    await expect(tab).toHaveCSS('box-shadow', `${edge} 0px 0px 0px 1px inset`)
    await expect(tab).toHaveCSS('background-color', sunken)
    await expect(tab).toHaveCSS('font-weight', '600')
    const add = page.getByRole('button', { name: 'Add recurring entry' })
    // Reached with the keyboard, which is what shows the ring.
    await tab.focus()
    for (let i = 0; i < 40 && !(await add.evaluate((e) => e === document.activeElement)); i += 1) await page.keyboard.press('Shift+Tab')
    await expect(add).toBeFocused()
    await expect(add).toHaveCSS('outline', `2px solid ${accent}`)
    await expect(add).toHaveCSS('outline-offset', '2px')
    const avatar = page.getByRole('button', { name: /^MS/ })
    for (let i = 0; i < 40 && !(await avatar.evaluate((e) => e === document.activeElement)); i += 1) await page.keyboard.press('Shift+Tab')
    await expect(avatar).toBeFocused()
if (testInfo.project.name === 'phone') {
      // The avatar is on the page there, with the page's ring. The bar's own controls are its tabs.
      await expect(avatar).toHaveCSS('outline', `2px solid ${accent}`)
      const home = page.locator('nav.safe-area-bottom').getByRole('link', { name: 'Home', exact: true })
      await home.focus()
      await expect(home, 'the ring inside the outline on the bar').toHaveCSS('box-shadow', 'rgb(232, 239, 232) 0px 0px 0px 2px')
      return
    }
    await expect(avatar, 'the ring inside the outline on the bar').toHaveCSS('box-shadow', 'rgb(232, 239, 232) 0px 0px 0px 2px')
  })
}

test('a scrolled stack of toasts stays in its own area', async ({ page }) => {
  // Six edits, all refused once the last one is sent. The window is tall enough for four toasts of three lines (STU-1004).
  await page.setViewportSize({ width: 390, height: 1000 })
  await openLook(page, PAGES[3])
  let refuse: () => void = () => undefined
  const held = new Promise<void>((resolve) => (refuse = resolve))
  await page.route(/\/transactions\/\d+$/, async (route) => {
    if (route.request().method() !== 'PUT') return route.fallback()
    await held
    await route.fulfill({ status: 422, json: { detail: 'Made-up refusal' } })
  })
  const editor = page.locator('form').filter({ has: page.locator('#transaction-amount') })
  for (const name of ['Puregold weekly groceries', 'Lunch, Kanto Freestyle', 'Mercury Drug', 'Meralco February bill', 'Netflix Standard', 'Dinner, Manam']) {
    await rows(page).filter({ hasText: name }).first().click()
    await page.getByRole('button', { name: 'Edit transaction', exact: true }).click()
    await editor.locator('#transaction-amount').fill('1000')
    await editor.getByRole('button', { name: 'Save', exact: true }).click()
    await expect(editor).toHaveCount(0)
  }
  refuse()
  const failed = page.locator('[data-testid="save-toast"][data-state="failed"]')
  await expect(failed).toHaveCount(4)
  // On a screen where the four just fill the stack's most height, showing the rest doesn't change its size (STU-989).
  const stack = page.getByTestId('toast-stack')
  await page.setViewportSize({ width: 390, height: Math.floor((await boxOf(stack)).height / 0.7) })
  await expect(stack).toHaveCSS('overflow-y', 'visible')
  const more = page.getByTestId('toast-more')
  await page.keyboard.press('Tab')
  await more.focus()
  await expect(more).toHaveCSS('outline-style', 'solid')
  await expect(more, 'its focus outline is inside it, where a scrolling stack cannot cut it off').toHaveCSS('outline-offset', '-2px')
  await page.keyboard.press('Enter')
  await expect(failed).toHaveCount(6)
  await expect(stack, 'and it scrolls').toHaveCSS('overflow-y', 'auto')
  await page.setViewportSize({ width: 390, height: 800 })

  /** Every place a toast can be hit, against the measured room and the bottom bar. */
  const outside = (): Promise<{ hits: number; wrong: string[] }> =>
    page.evaluate(() => {
      const room = parseFloat(document.documentElement.style.getPropertyValue('--toast-room'))
      // The room holds 8px more than the stack.
      const top = window.innerHeight - room + 8
      const bar = [...document.querySelectorAll('nav')].find((n) => n.classList.contains('bottom-0'))
      if (!bar) throw new Error('no bottom bar')
      const bottom = bar.getBoundingClientRect().top
      const found = { hits: 0, wrong: [] as string[] }
      for (let y = 0; y < window.innerHeight; y += 1) {
        for (const x of [40, 195, 350]) {
          if (!document.elementFromPoint(x, y)?.closest('[data-testid="save-toast"]')) continue
          found.hits += 1
          if (y < top - 1 || y >= bottom) found.wrong.push(`${x},${y} is outside ${top} to ${bottom}`)
        }
      }
      return found
    })
  const roomOf = (): Promise<string> => page.evaluate(() => document.documentElement.style.getPropertyValue('--toast-room'))
  // 70% of the window, 96px under the stack and 8px over it.
  await expect.poll(roomOf, 'the stack is as tall as it gets').toBe('664px')
  const box = await boxOf(failed.last())
  await page.mouse.move(195, 500)
  await page.mouse.wheel(0, 90)
  // Scrolled partway: a toast crosses the top edge and another the bottom edge.
  await expect.poll(async () => (await boxOf(failed.last())).y).toBeLessThan(box.y)
  const found = await outside()
  expect(found.hits, 'toasts are on screen').toBeGreaterThan(500)
  expect(found.wrong).toEqual([])
  await page.evaluate(() => window.dispatchEvent(new Event('resize')))
  expect(await roomOf(), 'scrolling the stack keeps the room').toBe('664px')
  await viewportShot(page, 'toast-stack-scrolled')

  // The last toast's action is reached with the keyboard's scrolling and still works.
  await failed.last().getByTestId('save-toast-edit').focus()
  await failed.last().getByTestId('save-toast-edit').click()
  await expect(editor).toHaveCount(1)
})

for (const scheme of SCHEMES) {
  test(`shadows only where named: a shortfall, ${scheme}`, async ({ page }) => {
    const { panel } = LOOK[scheme]
    const sentence = page.getByTestId('forecast-sentence')
    const shadow = (of: Locator): Promise<string> => of.evaluate((e) => getComputedStyle(e).boxShadow.replace(/rgba\(0, 0, 0, 0\) 0px 0px 0px 0px(, )?/g, '').replace(/, $/, ''))
    await openLook(page, PAGES[6], scheme, { ...lookData, timeline: forecastOf(lookData.timeline, 500, [planned('2026-03-20', 'Rent', -900)]) })
    await expect(sentence).toContainText('Will run short on')
    expect(await shadow(sentence), 'a panel of its own on Forecast').toBe(panel)
    await openLook(page, PAGES[0], scheme, withShortfalls(lookData))
    await expect(sentence).toContainText('Will run short on')
    expect(['', 'none'], "flat inside Home's panel").toContain(await shadow(sentence))
  })
}

test('dark sunken states remain distinct', async ({ page }, testInfo) => {
  const fillOf = (el: Locator): Promise<string> => el.evaluate((e) => getComputedStyle(e).backgroundColor)
  await openLook(page, PAGES[3], 'dark')
  // A tab held down is filled where the current one is, more faintly. On a phone that is behind the icon.
  const phone = testInfo.project.name === 'phone'
  const bar = page.locator(phone ? 'nav.safe-area-bottom' : 'nav.safe-area-top')
  expect(await fillOf(bar), 'the bar').toBe('rgb(31, 59, 45)')
  const filled = (name: string): Locator => {
    const link = bar.getByRole('link', { name, exact: true })
    return phone ? link.locator('.tab-mark') : link
  }
  const item = filled('Accounts')
  expect(await fillOf(item), 'a resting item shows the bar').toBe('rgba(0, 0, 0, 0)')
  const box = await boxOf(item)
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
  await page.mouse.down()
  expect(await fillOf(item), 'a pressed item is filled at once').toBe('rgba(255, 255, 255, 0.08)')
  expect(await fillOf(filled('Activity').locator('.nav-mark')), 'more faintly than the current one').toBe('rgba(255, 255, 255, 0.17)')
  await viewportShot(page, 'bar-pressed')
  await page.mouse.move(0, 300)
  await page.mouse.up()
  expect(await fillOf(item), 'and let go, it shows the bar again').toBe('rgba(0, 0, 0, 0)')
})

for (const p of PAGES) {
  test(`existing pages fit at 360px: ${p.name}`, async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 800 })
    await openLook(page, p)
    const width = await page.evaluate(() => {
      const before = window.scrollX
      window.scrollTo(1000, window.scrollY)
      const moved = window.scrollX
      window.scrollTo(before, window.scrollY)
      return { page: document.documentElement.scrollWidth, moved }
    })
    expect(width).toEqual({ page: 360, moved: 0 })
    await shot(page, `narrow-${p.name.replace(' ', '-')}`)
  })
}

// ─── No native select (STU-999) ─────────────────────────────────────────────────────────────────

test('no native select: none is written, and no date part is taken from the library', () => {
  const src = fileURLToPath(new URL('../src', import.meta.url))
  const under = (dir: string): string[] => fs.readdirSync(dir, { withFileTypes: true }).flatMap((one) => (one.isDirectory() ? under(path.join(dir, one.name)) : [path.join(dir, one.name)]))
  const files = under(src).filter((file) => /\.tsx?$/.test(file) && !file.includes('.test.'))
  expect(files.length).toBeGreaterThan(50)
  const tags = new RegExp('<(select|option|optgroup)[\\s/>]')
  const dates = /import[^;]*\b(Date\w*|Calendar\w*|TimeField|RangeCalendar)\b[^;]*from 'react-aria/
  const found = files.flatMap((file) => {
    const text = fs.readFileSync(file, 'utf8')
    // A comment may name the element.
    const code = text.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '')
    return [...(tags.test(code) ? [`${path.relative(src, file)} writes one`] : []), ...(dates.test(text) ? [`${path.relative(src, file)} takes a date part`] : [])]
  })
  expect(found).toEqual([])
})

for (const p of PAGES)
  test(`no native select: ${p.name}`, async ({ page }) => {
    await openLook(page, p)
    expect(await nativeSelects(page)).toEqual([])
  })

for (const list of LISTS.filter((one) => one.in === 'form' || one.in === 'filters'))
  test(`no native select: the window with ${list.name}`, async ({ page }) => {
    await list.open(page)
    expect(await nativeSelects(page)).toEqual([])
  })
