// STU-989: one test every page takes. A case says how to put its page in the empty, loading and error states, what
// proves each, and which figure leads. The page is checked at 1440px (desktop) and at 360px on a touch screen (phone),
// light and dark. A later page adds its own case to CASES. The API is faked in the browser; there is no backend.
// STU-1003: each listed page also passes the five rules of docs/interaction-principles.md: its case in RULE_CASES.
import fs from 'node:fs'
import AxeBuilder from '@axe-core/playwright'
import { expect, test } from '@playwright/test'
import type { Locator, Page } from '@playwright/test'
import { HOUSEHOLD_NOW, household, mockHousehold, noAccountsHousehold, withDollars } from './support/fixtures/household'
import { avatarButton } from './support/avatarMenu'
import { openPage } from './support/dialogs'
import { MOTION } from '../src/utils/motion'
import { FAR, FAST, LEAST } from '../src/utils/sheetDrag'
import { addRoutes, apiRoute, errorRoute } from './support/mockApi'
import { problemsOf, STATES } from './support/pageStates'
import type { PageCase, PageState } from './support/pageStates'
import { actionProblems, popUpProblems, recordMotion } from './support/pageRules'
import type { ActionRule, DialogRule, MenuRule, RuleCase } from './support/pageRules'
import { addButton } from './support/add'
import { withAdd } from './support/addRules'
import { ACCOUNT_LIST_CASES, ACCOUNT_LIST_RULES } from './support/accountListRules'
import { ACCOUNT_CASES, ACCOUNT_RULES } from './support/accountRules'
import { ACTIVITY_CASES, ACTIVITY_RULES } from './support/activityRules'
import { FORECAST_CASES, FORECAST_RULES } from './support/forecastRules'
import { HOME_DUE_RULES, HOME_FULL } from './support/homeRules'
import { BUDGETS_CASE, BUDGETS_FULL, PLANS_CASES, PLANS_RULES, SAVINGS_CASE, SAVINGS_FULL, WISHLIST_CASE, WISHLIST_FULL } from './support/plansRules'
import { openWish } from './support/lists'
import { closeList, openList } from './support/select'
import { SETTINGS_RULES } from './support/settingsRules'
import { shot } from './support/shot'
import { chooseTag, openTagFilter, tagField, tagFilterRule } from './support/tagFilter'

/** The lists Settings loads: its two states each. */
const SETTINGS_LISTS = ['/categories/', '/tags/'] as const

/** Everything Home's first view reads: held for its loading state, failed for its error state. */
const HOME_READS = ['/dashboard/snapshot', '/dashboard/comparison', '/dashboard/quick-balances', '/transactions/summary/period', '/allocations/', '/forecast/timeline'] as const

const openHome = async (page: Page): Promise<void> => {
  await mockHousehold(page, withDollars(household))
  // The second press on a new entry's Save comes as the form has closed, so it meets the due row behind it and opens that.
  await addRoutes(page, household.entries.map((entry) => apiRoute('GET', `/budget-entries/${entry.id}`, entry)))
  await page.goto('/')
  await page.getByTestId('leading-figure-amount').waitFor()
  await page.getByTestId('quick-balance-tile').first().waitFor()
  await page.waitForLoadState('networkidle')
}

/** A pick on Home: the reads it sends are held, and the leading panel stays still. */
const homePick = (name: string, path: RegExp, sends: number, picker: (page: Page) => Locator, press?: (page: Page) => Promise<void>, first?: (page: Page) => Promise<void>): ActionRule => ({
  name,
  method: 'GET',
  path,
  sends,
  still: (page) => page.getByTestId('leading-figure'),
  open: async (page) => {
    await openHome(page)
    await first?.(page)
    return picker(page)
  },
  press,
})

const periodPicker = (page: Page): Locator => page.getByRole('group', { name: 'Period for actual totals' }).getByRole('button', { name: 'year' })
const currencyPicker = (page: Page): Locator => page.getByRole('group', { name: 'Currency' }).getByRole('button', { name: /USD/ })

const openBalances = async (page: Page): Promise<void> => {
  await page.getByTestId('quick-balances-edit').click()
  await page.getByTestId('quick-balances-save').waitFor()
}

/** STU-994: Home, with its tag, currency and period pickers, and the window that edits the quick balances (STU-997). */
const HOME_RULES: RuleCase = {
  name: 'home',
  open: openHome,
  dialogs: [
    tagFilterRule(openHome),
    { name: 'quick balances', open: openHome, show: openBalances, panel: (page) => page.getByRole('dialog', { name: 'Quick balances', exact: true }), close: (page) => page.keyboard.press('Escape') },
  ],
  menus: [
    { name: 'User menu', button: avatarButton },
    // On a touch screen its choices are in the details.
    ...['Emergency fund top-up', 'HMO dependent add-on', 'Rent'].map((bill) => ({ name: `More on ${bill}`, button: (page: Page) => page.getByRole('button', { name: `More for ${bill}`, exact: true }), mouseOnly: true })),
  ],
  actions: [
    homePick('period', /\/transactions\/summary\/period$/, 1, periodPicker),
    // The tag's snapshot, totals and timeline.
    homePick('tag', /\/(dashboard\/snapshot|transactions\/summary\/period|forecast\/timeline)$/, 3, tagField, (page) => chooseTag(page, 'Household'), openTagFilter),
    // A currency is picked from figures already read: it sends nothing.
    homePick('currency', /\/api\/v1\//, 0, currencyPicker),
    {
      name: 'save the quick balances',
      method: 'PUT',
      path: /\/dashboard\/quick-balances$/,
      open: async (page) => {
        await openHome(page)
        await openBalances(page)
        return page.getByTestId('quick-balances-save')
      },
    },
  ],
}

/** The message of each part of Home below the lead, with nothing in it or failed. */
const homeParts = (page: Page, state: 'none' | 'failed'): Record<string, Locator> =>
  Object.fromEntries(['quick-balances', 'envelopes', 'month-end', 'card-charges'].map((part) => [`${part}, ${state}`, page.getByTestId(`${part}-${state}`)]))

const CASES: PageCase[] = [
  {
    name: 'home',
    open: async (page, state) => {
      await mockHousehold(page, state === 'empty' ? noAccountsHousehold : household)
      for (const path of HOME_READS) {
        if (state === 'error') await addRoutes(page, [errorRoute('GET', path, 500, 'boom')])
        // Never answered, so the page stays in its loading state.
        if (state === 'loading') await page.route((url) => url.pathname === `/api/v1${path}`, () => undefined)
      }
      await page.goto('/')
      await expect(page.getByRole('heading', { level: 1, name: 'Home' })).toBeVisible({ timeout: 15_000 })
    },
    proof: {
      empty: (page) => ({ 'the first account message': page.getByText('Add your first account to see this.'), 'the Accounts link': page.getByRole('link', { name: 'Go to Accounts' }), 'no bills yet': page.getByTestId('due-next-none').filter({ hasText: 'No bills yet' }), ...homeParts(page, 'none') }),
      loading: (page) => ({ 'the liquidity outline': page.getByTestId('leading-figure-pending'), 'the net worth outline': page.getByTestId('net-worth-pending'), 'the outline of the due rows': page.getByTestId('due-next-outline'), 'the outline of the forecast': page.getByTestId('next-days-outline'), 'the outline of the quick balances': page.getByTestId('quick-balances-pending'), 'the outline of the budgets': page.getByTestId('envelopes-pending'), 'the outline of month end': page.getByTestId('month-end-outline'), 'the outline of the card charges': page.getByTestId('card-charges-outline') }),
      error: (page) => ({ 'the balances message': page.getByTestId('leading-figure-failed'), 'the totals message': page.getByTestId('totals-failed'), 'the due message': page.getByTestId('due-next-failed'), 'the forecast message': page.getByTestId('next-days-failed'), ...homeParts(page, 'failed') }),
    },
    figures: (page) => ({
      leading: page.locator('[data-testid="leading-figure-amount"], [data-testid="leading-figure-pending"], [data-testid="leading-figure-failed"]'),
      others: page.locator('[data-testid="net-worth"], [data-testid="period-income"], [data-testid="period-expenses"], [data-testid="period-net-flow"], [data-testid="quick-balance-tile"] *, [data-testid="envelopes"] li *, [data-testid="projected-balance"], [data-testid="forecast-lowest"], [data-testid="forecast-figure"]'),
    }),
  },
  {
    name: 'settings',
    open: async (page, state) => {
      await mockHousehold(page, household)
      for (const path of SETTINGS_LISTS) {
        if (state === 'empty') await addRoutes(page, [apiRoute<never[]>('GET', path, [])])
        if (state === 'error') await addRoutes(page, [errorRoute('GET', path, 500, 'boom')])
        // Never answered, so the page stays in its loading state.
        if (state === 'loading') await page.route((url) => url.pathname === `/api/v1${path}`, () => undefined)
      }
      await page.goto('/settings')
      await expect(page.getByRole('heading', { level: 1, name: 'Settings' })).toBeVisible({ timeout: 15_000 })
    },
    proof: {
      empty: (page) => ({ 'the Categories message': page.getByText('No categories yet.'), 'the Tags message': page.getByText('No tags yet.') }),
      loading: (page) => ({ 'the Categories outline': page.getByTestId('categories-pending'), 'the Tags outline': page.getByTestId('tags-pending') }),
      error: (page) => ({ 'the Categories error': page.getByTestId('categories-error'), 'the Tags error': page.getByTestId('tags-error') }),
    },
    figures: null,
  },
  ...ACCOUNT_LIST_CASES,
  ...ACCOUNT_CASES,
  ...FORECAST_CASES,
  ...PLANS_CASES,
  BUDGETS_CASE,
  SAVINGS_CASE,
  WISHLIST_CASE,
  ...ACTIVITY_CASES,
]

const sizeOf = (project: string): { width: number; height: number } => (project === 'phone' ? { width: 360, height: 780 } : { width: 1440, height: 900 })

for (const c of CASES) {
  for (const state of STATES) {
    for (const theme of ['light', 'dark'] as const) {
      test(`${c.name}: ${state}, ${theme}`, async ({ page }, testInfo) => {
        const touch = testInfo.project.name === 'phone'
        await page.setViewportSize(sizeOf(testInfo.project.name))
        await page.addInitScript((t) => window.localStorage.setItem('studiosc-theme', t), theme)
        const problems = await problemsOf(page, c, state, { touch })
        await expect(page.locator('html')).toHaveAttribute('data-theme', theme)
        expect(await page.evaluate(() => matchMedia('(pointer: coarse)').matches), 'a touch screen').toBe(touch)
        await expect(addButton(page), 'Add shows in every state, and is one of the tap targets').toBeVisible()
        await shot(page, `${c.name}-${state}-${theme}`)
        expect(problems).toEqual([])
      })
    }
  }
}

for (const theme of ['light', 'dark'] as const) {
  test(`plans, wishlist: its number leads, ${theme}`, async ({ page }, testInfo) => {
    await page.setViewportSize(sizeOf(testInfo.project.name))
    await page.addInitScript((t) => window.localStorage.setItem('studiosc-theme', t), theme)
    expect(await problemsOf(page, WISHLIST_FULL, 'empty', { touch: testInfo.project.name === 'phone' })).toEqual([])
    // What it is made of stands beside it, in smaller type.
    const sizes = await page.getByTestId('wishlist-figures').getByTestId('flow-PHP').locator('dd').evaluateAll((all) => all.map((el) => parseFloat(getComputedStyle(el).fontSize)))
    expect(sizes).toHaveLength(3)
    expect(sizes[2]).toBeGreaterThan(Math.max(sizes[0], sizes[1]))
    await shot(page, `plans, wishlist-full-${theme}`)
  })

  for (const c of [HOME_FULL, BUDGETS_FULL, SAVINGS_FULL])
    test(`${c.name}: its number leads, ${theme}`, async ({ page }, testInfo) => {
      await page.setViewportSize(sizeOf(testInfo.project.name))
      await page.addInitScript((t) => window.localStorage.setItem('studiosc-theme', t), theme)
      expect(await problemsOf(page, c, 'empty', { touch: testInfo.project.name === 'phone' })).toEqual([])
      await shot(page, `${c.name}-${theme}`)
    })
}

/** Words and what is behind them, by the contrast rules of axe, on the parts of an open list. */
for (const theme of ['light', 'dark'] as const)
  test(`an open list, ${theme}`, async ({ page }, testInfo) => {
    await page.setViewportSize(sizeOf(testInfo.project.name))
    await page.addInitScript((t) => window.localStorage.setItem('studiosc-theme', t), theme)
    const form = await openWish(page)
    const field = form.locator('#wishlist-currency')
    await openList(field)
    const list = page.locator('[data-select-list]')
    expect((await new AxeBuilder({ page }).include('[data-select-list]').include('#wishlist-currency').analyze()).violations.map(({ id }) => id)).toEqual([])
    const panel = await list.evaluate((el) => {
      const { backgroundColor, borderTopColor, borderTopLeftRadius } = getComputedStyle(el.parentElement!)
      const probe = document.body.appendChild(document.createElement('span'))
      probe.className = 'rounded border border-line bg-surface'
      const wants = getComputedStyle(probe)
      const same = backgroundColor === wants.backgroundColor && borderTopColor === wants.borderTopColor && borderTopLeftRadius === wants.borderTopLeftRadius
      probe.remove()
      return same
    })
    expect(panel, 'the surface, line and radius of every panel').toBe(true)
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), 'the page is no wider').toBe(0)
    await shot(page, `list-${theme}`)
    await closeList(field)
  })

/** A made-up page that passes, in parts, so a test can swap one part for a bad one. */
const GOOD = {
  empty: '<p id="empty">Nothing yet.</p>',
  loading: '<p id="loading">Loading</p>',
  error: '<p id="error">Could not load.</p>',
  lead: '<p class="lead" style="font-size: 32px">₱500</p>',
  other: '<p class="other" style="font-size: 18px">₱20</p>',
  control: '<button style="width: 44px; height: 44px">Add</button>',
  wide: '',
}
type Parts = typeof GOOD
const madeUp = (parts: Parts, order: (keyof Parts)[] = ['lead', 'other', 'control', 'wide']): PageCase => ({
  name: 'made up',
  open: async (page: Page, state: PageState) => {
    await page.setContent(`<!doctype html><body style="margin: 0">${parts[state]}${order.map((k) => parts[k]).join('')}</body>`)
  },
  proof: {
    empty: (page) => ({ 'the message': page.locator('#empty') }),
    loading: (page) => ({ 'the outline': page.locator('#loading') }),
    error: (page) => ({ 'the error': page.locator('#error') }),
  },
  figures: (page) => ({ leading: page.locator('.lead'), others: page.locator('.other') }),
})

test('the checks catch a bad page', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 780 })
  const check = (c: PageCase, state: PageState = 'empty', touch = true): Promise<string[]> => problemsOf(page, c, state, { touch, timeout: 300 })
  for (const state of STATES) expect(await check(madeUp(GOOD), state), `a good page, ${state}`).toEqual([])

  expect(await check(madeUp({ ...GOOD, empty: '' }))).toEqual(['empty: the message does not show'])
  expect(await check(madeUp({ ...GOOD, loading: '<p id="loading" hidden>Loading</p>' }), 'loading')).toEqual(['loading: the outline does not show'])
  expect(await check(madeUp({ ...GOOD, error: '' }), 'error')).toEqual(['error: the error does not show'])

  expect(await check(madeUp({ ...GOOD, wide: '<div style="width: 400px; height: 1px"></div>' }))).toEqual(['the page is 40px wider than the screen'])

  const short = madeUp({ ...GOOD, control: '<button style="width: 60px; height: 30px">Add</button>' })
  expect(await check(short)).toEqual(['tap target "Add" is 60 by 30'])
  expect(await check(madeUp({ ...GOOD, control: '<a href="#" class="tap-target" style="display: block; width: 30px; height: 60px">Go</a>' }))).toEqual(['tap target "Go" is 30 by 60'])
  const tiny = 'position: absolute; padding: 0; border: 0; overflow: hidden; width: 1px; height: 1px'
  expect(await check(madeUp({ ...GOOD, control: `<button style="${tiny}">Add</button>` })), 'a tiny control still counts').toEqual(['tap target "Add" is 1 by 1'])
  expect(await check(madeUp({ ...GOOD, control: `<button class="sr-only" style="${tiny}">Add</button>` })), 'one hidden on purpose is exempt').toEqual([])
  expect(await check(short, 'empty', false), 'a mouse has no floor').toEqual([])
  expect(await check(madeUp({ ...GOOD, control: '<p>Read <a href="#">more</a>.</p>' })), 'a link in a sentence is exempt').toEqual([])

  const spare = '<p class="lead" hidden>₱500</p><p class="other" hidden>₱20</p>'
  expect(await check(madeUp({ ...GOOD, lead: spare + GOOD.lead })), 'hidden figures are not ordered or counted').toEqual([])

  expect(await check(madeUp(GOOD, ['other', 'lead', 'control', 'wide']))).toEqual(['the leading figure is not first'])
  expect(await check(madeUp({ ...GOOD, lead: '<p class="lead" style="font-size: 18px">₱500</p>' }))).toEqual(['the leading figure is not the largest'])
  expect(await check(madeUp({ ...GOOD, lead: '' }))).toEqual(['the page has 0 leading figures'])
  const unseen = '<p class="lead" style="font-size: 32px; visibility: hidden">₱500</p>'
  expect(await check(madeUp({ ...GOOD, lead: unseen })), 'a figure that takes room but is not drawn').toEqual(['the page has 0 leading figures'])
})

/** Every page's own list, and what Add in the bar brings to all of them. */
const RULE_CASES: readonly RuleCase[] = [SETTINGS_RULES, HOME_RULES, HOME_DUE_RULES, ...ACCOUNT_LIST_RULES, ...ACCOUNT_RULES, FORECAST_RULES, ...PLANS_RULES, ...ACTIVITY_RULES].map(withAdd)

const documentAt = (name: string): string => fs.readFileSync(`../docs/${name}`, 'utf8')
/** The reasons the document accepts for a menu of more than five. */
const accepted = (): string => documentAt('interaction-principles.md').split('### More than five choices, and why')[1].split('\n## ')[0]

for (const c of RULE_CASES) {
  for (const theme of ['light', 'dark'] as const) {
    test(`${c.name}: the five rules, ${theme}`, async ({ page, context }, testInfo) => {
      test.setTimeout(150_000)
      const touch = testInfo.project.name === 'phone'
      await page.setViewportSize(sizeOf(testInfo.project.name))
      await context.addInitScript((t) => window.localStorage.setItem('studiosc-theme', t), theme)
      await recordMotion(page)
      expect(await popUpProblems(page, c, { touch, accepted: accepted() })).toEqual([])
      await expect(page.locator('html')).toHaveAttribute('data-theme', theme)
      expect(await actionProblems(page, c, HOUSEHOLD_NOW)).toEqual([])
    })
  }
}

/** A made-up page for the rules that passes, in parts, so a test can swap one part for a bad one. */
const FINE = {
  fill: 'rgb(0 0 0 / .5)',
  press: '',
  item: 'min-height: 44px',
  main: '',
  choices: '3',
  extra: '',
  answer: "save.setAttribute('aria-disabled', 'true'); save.textContent = 'Saving…'",
  again: 'if (save.dataset.sent) return; save.dataset.sent = "1"',
  /** What the action says stays still, and how many requests it says one press sends. */
  still: '',
  sends: '1',
}
type Made = typeof FINE

const madeUpHtml = (p: Made): string => `<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1"><body style="margin: 0">
<style>button, input { min-height: 44px; min-width: 44px } #back { position: fixed; inset: 0; background: ${p.fill} } #panel { position: absolute; inset: 40px 20px auto; max-height: 300px; overflow: auto; background: white } #save { ${p.press} }</style>
<button id="open">Open</button><button id="menu" aria-haspopup="true" aria-label="Actions">Actions</button>${p.extra}<button id="save">Save</button><p role="status"></p>
<div id="back" hidden><div id="panel" role="dialog"><form><input aria-label="Name"><div style="${p.main}"></div><button type="button" id="done">Done</button></form></div></div>
<div id="items" hidden></div><div id="area"><div id="box" data-route-root>Box</div></div>
<script>
  const by = (id) => document.getElementById(id)
  const save = by('save')
  by('open').onclick = () => (by('back').hidden = false)
  by('done').onclick = () => (by('back').hidden = true)
  by('menu').onclick = () => {
    by('items').innerHTML = Array.from({ length: ${p.choices} }, (_, i) => '<div role="menuitem" style="${p.item}">Choice ' + i + '</div>').join('')
    by('items').hidden = false
  }
  addEventListener('keydown', (event) => { if (event.key === 'Escape') by('items').hidden = true })
  save.onclick = () => {
    ${p.again}
    save.style.transform = 'translateX(8px)'
    fetch('/save', { method: 'POST' })
    ${p.answer}
  }
</script>`

async function madeUpRules(page: Page, parts: Made): Promise<void> {
  await page.route('http://made.up/**', (route) => route.fulfill({ contentType: 'text/html', body: madeUpHtml(parts) }))
  await page.goto('http://made.up/')
}

function madeUpCase(parts: Made): RuleCase {
  const open = (page: Page) => madeUpRules(page, parts)
  const dialog: DialogRule = {
    name: 'form',
    open,
    show: (page) => page.locator('#open').click(),
    panel: (page) => page.locator('#panel'),
    close: (page) => page.locator('#done').click(),
    form: { last: (page) => page.getByLabel('Name'), main: (page) => page.locator('#done') },
  }
  const menu: MenuRule = { name: 'Actions', button: (page) => page.locator('#menu') }
  const action: ActionRule = {
    name: 'save',
    method: 'POST',
    path: /^\/save$/,
    sends: Number(parts.sends),
    still: parts.still ? (page) => page.locator(parts.still) : undefined,
    open: async (page) => {
      await open(page)
      return page.locator('#save')
    },
  }
  return { name: 'made up', open, dialogs: [dialog], menus: [menu], actions: [action] }
}

test('the rule checks catch a bad page', async ({ page }) => {
  test.setTimeout(150_000)
  await page.setViewportSize({ width: 360, height: 780 })
  await recordMotion(page)
  const check = async (parts: Partial<Made>): Promise<string[]> => {
    const c = madeUpCase({ ...FINE, ...parts })
    await page.unrouteAll()
    return [...(await popUpProblems(page, c, { touch: true, accepted: '' })), ...(await actionProblems(page, c, HOUSEHOLD_NOW))]
  }
  expect(await check({}), 'a good page').toEqual([])

  expect(await check({ fill: 'transparent' }), 'rule 6').toEqual(['form: nothing dims the page behind it'])
  expect(await check({ press: 'transition: transform 300ms' }), 'rule 7').toEqual(['save: transition:transform runs 300ms'])
  // What is on the list moves, each part for its own time. Nothing else does.
  const save = async (parts: Partial<Made>): Promise<string[]> => {
    await page.unrouteAll()
    return actionProblems(page, madeUpCase({ ...FINE, ...parts }), HOUSEHOLD_NOW)
  }
  const form = '<div class="entry-overlay" data-moves><button aria-label="Close"></button></div>'
  for (const [html, ms, listed] of [
    ['<div data-account-move><i data-moves></i></div>', 520, true],
    ['<div data-account-move><i data-moves></i></div>', 260, false],
    ['<div data-route-root data-moves></div>', 520, true],
    ['<div data-route-root data-moves></div>', 260, false],
    ['<div data-route-root><i data-part="name" data-moves></i></div>', 520, true],
    ['<div data-route-root><i data-moves></i></div>', 520, false],
    [form, 400, true],
    [form, 300, true],
    [form, 480, false],
    ['<div class="modal-backdrop" data-moves></div>', 400, false],
    ['<div data-form-picture><i data-moves></i></div>', 400, true],
    ['<span data-icon-swap><span data-moves><svg data-icon="show"></svg></span></span>', 360, true],
    ['<a class="seg-tab"><span class="tab-mark" data-moves><svg data-icon="home"></svg></span></a>', 360, false],
    ['<button class="button" data-saved data-moves></button>', 480, true],
    ['<button class="button" data-moves></button>', 480, false],
    ['<div data-testid="save-toast"><span data-saved-check data-moves></span></div>', 480, true],
    ['<div data-testid="save-toast" data-moves></div>', 320, true],
    ['<div data-testid="toast" data-moves></div>', 320, true],
    ['<div data-testid="save-toast" data-moves></div>', 480, false],
    ['<article data-testid="budget-card" data-moves></article>', 480, true],
    ['<article data-testid="budget-card"><span data-part="left" data-moves></span></article>', 480, true],
    ['<article data-testid="budget-card"><span data-moves></span></article>', 480, false],
    ['<article data-testid="budget-card" data-moves></article>', 360, false],
    ['<ul><li data-row-id="1" data-moves></li></ul>', 360, true],
    ['<ul><li data-row-id="1" data-moves></li></ul>', 640, true],
    ['<ul><li data-row-id="1" data-moves></li></ul>', 480, false],
    ['<section data-testid="due-next-rows" data-moves></section>', 480, true],
    ['<section data-testid="due-next-rows"><div data-testid="due-next-rest" data-moves></div></section>', 400, true],
    ['<section data-testid="due-next-rows"><i data-moves></i></section>', 480, false],
    ['<section data-testid="due-next-rows" data-moves></section>', 520, false],
    ['<i data-moves></i>', 200, false],
    ['<i data-moves></i>', 260, false],
  ] as const) {
    const answer = `${FINE.answer}; document.body.insertAdjacentHTML('beforeend', '${html}'); document.querySelector('[data-moves]').animate({ opacity: [0, 1] }, ${ms})`
    expect(await save({ answer }), `${html} for ${ms}ms`).toEqual(listed ? [] : [`save: move runs ${ms}ms`])
  }
  const slide = (what: string, ms: number): string => `${FINE.answer}; document.body.insertAdjacentHTML('beforeend', '<i class="${what}" style="transition: translate ${ms}ms"></i>'); const it = document.body.lastElementChild; it.offsetWidth; it.style.translate = '9px'`
  expect(await save({ answer: slide('seg-pill', 320) }), 'the fill').toEqual([])
  expect(await save({ answer: slide('seg-pill', 160) }), 'the fill as it was').toEqual(['save: transition:translate runs 160ms'])
  expect(await save({ answer: slide('selection-fill', 320) }), 'no part of the app').toEqual(['save: transition:translate runs 320ms'])
  expect(await check({ item: 'height: 30px; width: 200px' }), 'rule 8, a menu item').toEqual(['tap target "Choice 0" is 200 by 30', 'tap target "Choice 1" is 200 by 30', 'tap target "Choice 2" is 200 by 30'])
  expect(await check({ main: 'height: 900px' }), 'rule 8, a form').toEqual(['form: its main button is off the screen with the last field at the top'])
  expect(await check({ choices: '6' }), 'rule 9').toEqual(['menu "Actions" has 6 choices and no reason'])
  expect(await check({ extra: '<button aria-haspopup="menu">More</button>' }), 'rule 9, an unlisted menu').toEqual(['menu button "More" is not on the list'])
  expect(await check({ answer: '' }), 'rule 10').toEqual(['save: nothing shows within 400 ms'])
  expect(await check({ again: '' }), 'rule 10, sent twice').toEqual(['save: sent 3 requests'])
  const move = `${FINE.answer}; by('box').animate([{ transform: 'translateX(8px)' }, { transform: 'none' }], { duration: 520 })`
  expect(await check({ answer: move }), 'rule 7, an approved move').toEqual([])
  expect(await check({ answer: move, still: '#area' }), 'rule 7, a move where all stays still').toEqual(['save: move runs 520ms on what stays still'])
  expect(await check({ sends: '2' }), 'a press that sends fewer than it says').toEqual(['save: sent 1 requests'])
})

test('the documents hold the rules', () => {
  test.skip(test.info().project.name !== 'desktop', 'the documents do not differ by screen')
  const principles = documentAt('interaction-principles.md')
  expect(principles.match(/^\d+\. \*\*.+?\*\*/gm), 'the ten').toHaveLength(10)
  const row = (rule: number): string => principles.split('## Where the app stands')[1].split('\n').find((line) => line.startsWith(`| ${rule} |`))!
  expect(row(8)).toContain('menu items, the Close button in dialogs and the text buttons')
  expect(row(8)).toContain('Add is in the bar on every page')
  expect(row(8)).not.toMatch(/at the top of the page|not on every page/)
  expect(row(10)).toContain('"Opening…"')
  expect(row(10)).toContain('"Updating..."')
  // What the rest of Home has put right (STU-997): the tour's two, and the names in the closing balances.
  expect(row(10)).toContain('The tour\'s "Skip" and "Get started" say "Saving…" and send once.')
  expect(row(8)).toContain("The account names in Home's closing balances and the tour's buttons are at least 44 px")
  for (const rule of [8, 10]) expect(row(rule).split('|').at(-2), `rule ${rule}`).toBe(' Nothing ')
  const home = documentAt('design-system.md').split("## Home's parts")[1].split('\n## ')[0].replace(/\s+/g, ' ')
  expect(home).toContain('**Due next**, **Quick balances** and **Budgets**, **Next 60 days**, **Month end** and **Card charges**')
  for (const part of ['Due next', 'Next 60 days', 'Quick balances', 'Budgets', 'Month end', 'Card charges']) expect(home, part).toMatch(new RegExp(`\\*\\*${part}\\*\\* (is|has) `))
  // What the lists of recurring entries and of the wishlist have put right is gone from it (STU-993).
  for (const name of ['Mark as purchased', 'Archive', 'Unarchive', 'Turn off', 'Mark purchased', 'Pause', 'Resume', 'Mark as not posted']) expect(row(10).split('|').at(-2), name).not.toContain(`"${name}`)
  for (const words of ['so does "Mark purchased" on the wishlist', '"Turn off auto-post" says "Saving…"', 'say "Archiving…" and "Unarchiving…"', '"Pause" and "Resume" on a budget, "Pause savings goal" and "Resume savings goal" on a savings goal, and "Mark as not posted" say "Saving…" too']) expect(row(10)).toContain(words)
  expect(row(8)).not.toContain('"Link"')
  expect(row(9)).toContain("a wishlist row's one action")
  expect(row(9).split('|').at(-2)).toBe(' Nothing ')
  expect(principles).toContain('no set is over five')
  expect(row(8), 'Forecast has none left').not.toContain('Forecast')
  // What an account's page has put right is gone from the list (STU-995).
  for (const name of ['Account active', 'Switch to manual', 'Turn on autopay']) expect(row(10), name).not.toContain(name)
  for (const name of ['Transactions', 'Your household', 'Manage household sharing', 'Review or Mark paid them']) expect(row(8), name).not.toContain(name)
  expect(row(9)).toContain('"Account actions" has four (Edit account, Share account, Make inactive, Delete account)')
  expect(row(9)).toContain('a statement\'s has up to five (Edit dates, Enter the due date, Enter the minimum, and Clear for each one entered)')
  // The due list is Plans' (STU-993), so its link there is gone, and the documents say who sends what.
  expect(principles).not.toContain('Manage recurring entries')
  expect(documentAt('dashboard-due.md')).toContain('Plans\' "Due and overdue" list, at the top of its Recurring tab')
  const payments = documentAt('idempotency.md').split('### Payments from the due list')[1].split('\n## ')[0]
  expect(payments).toContain("and posting a held payment into a card or loan in Plans,\n  send the row's marker")
  expect(payments).toContain('never sent again without one')
  expect(principles).toContain('approved all five on 25 December 2026')
  expect(principles, 'rule 7').toContain('paging and changing tab are instant. The entry form moves as it opens and closes, and holds nothing up')
  expect(row(3)).toContain('"Show password" and "Hide password" on sign-up turn into each other')
  expect(row(7)).toContain('The entry form\'s move, an account opening and the sliding choice hold nothing up')
  const design = documentAt('design-system.md')
  // Asking before a change is lost (STU-998).
  const dialogs = design.split('- **Shared dialog (`Dialog`):**')[1].split('- **Adding an entry**')[0].replace(/\s+/g, ' ')
  for (const words of ['**`values` is what it holds that can be lost**', '`null` for a window that holds nothing', '"Close without saving?", "What you changed here isn\'t saved.", with "Keep editing", which has the focus, and "Discard changes"', 'and `onClose` is for the app alone and never asks', 'counts from the start']) expect(dialogs).toContain(words)
  expect(row(7)).toContain('A window that is closed asks only when something changed in it would be lost')
  // And the sheets.
  for (const words of ['On a phone, below 768px, every window but a question is a sheet:', 'never scrolls away, and every window has its Close there', 'It is dragged closed by its head,', 'does nothing while the window is `busy`', 'covers neither its head nor the field in use']) expect(dialogs).toContain(words)
  // The table of times says what the code has.
  const times = design.split('\n## Motion\n')[1].split('\n## ')[0]
  const easing = { standard: MOTION.fill.easing, spring: MOTION.pull.easing, 'in and out': MOTION.form.easing }
  for (const [name, move] of [
    ['The fill sliding to the new choice', MOTION.fill],
    ['The entry form opening or closing', MOTION.form],
    ['The dim behind the entry form', MOTION.formDim],
    ['One icon turning into another', MOTION.icon],
    ['The pulse of a save that worked', MOTION.pulse],
    ['A toast arriving', MOTION.toast],
    ['A card opening or closing in place', MOTION.card],
    ['A pull past the end springing back', MOTION.pull],
    ['The other rows moving aside', MOTION.aside],
    ['A sheet opening', MOTION.sheetOpen],
    ['A sheet closing', MOTION.sheetClose],
    ['Content wiped in', MOTION.wipe],
    ["An account's row turning into its page, and back", MOTION.account],
  ] as const) {
    const [, , time, ease] = times.split('\n').find((line) => line.trim().startsWith(`| ${name}`))?.split('|').map((cell) => cell.trim()) ?? []
    expect([time, easing[ease as keyof typeof easing]], name).toEqual([`${move.ms}ms`, move.easing])
  }
  expect(times).toContain('**The Animations setting,** a switch on Settings, turns every move off on this device')
  expect(times).toContain('Changing tab is instant')
  expect(times).toContain(`the button grows to ${MOTION.pulse.to}, a toast's check to ${MOTION.pulse.check}`)
  expect(times).toContain(`A toast arriving: ${MOTION.toast.rise}px up`)
  expect(times).toContain('It never answers a press, a failure or a delete')
  expect(times.replace(/\s+/g, ' ')).toContain(`more than ${FAR}px down, or more than ${LEAST}px down and faster than ${FAST}px a millisecond, it closes`)
  expect(times).not.toContain('| Later |')
  const percent = (part: number): string => `${part * 100}%`
  const { opening, closing } = MOTION.account
  for (const words of [`fades in from ${percent(opening.rest)} of the time`, `in one step at ${percent(opening.colour)}.`, `gone by ${percent(closing.rest)}`, `the colour changes at ${percent(closing.colour)}`]) expect(times.replace(/\s+/g, ' ')).toContain(words)
  // The entry form (STU-996): its order, its panel, and what stays in view.
  const form = design.split('\n## The entry form\n')[1].split('\n## ')[0].replace(/\s+/g, ' ')
  for (const words of ['1. Expense, Income, Transfer 2. Amount', '4. What was it? 5. Paid with', '7. Date and tags, side by side on desktop 8. More options', 'the number stays', 'What it doesn\'t show is never sent', '"More options, 2 set"', 'at the right edge, 480px wide', 'at most 92% as high', 'stay in view, and only the fields between them scroll', 'no field moves under a finger']) expect(form).toContain(words)
  expect(design).not.toContain('Save and add another')
  // An entry's details and an account's rows (STU-996).
  const details = design.split('\n## The details of an entry\n')[1].split('\n## ')[0].replace(/\s+/g, ' ')
  for (const words of ['the amount at 30px', 'the same rules as the row\'s facts', 'Edit transaction, which is the main one', 'Only what is between the title and the buttons scrolls', 'leave less than 200px between them', 'all of the window scrolls', 'keeps its place', 'The second press of a double one does nothing on a button that acts at once', '"This entry changed after you opened it.", with "Load the latest" and "Save mine anyway"']) expect(details).toContain(words)
  const ofAccount = design.split("\n## An account's page\n")[1].split('\n## ')[0].replace(/\s+/g, ' ')
  for (const words of ['no Account column', 'There are no days and no totals', '"incl. fee ₱25.00"', 'a row on a phone also says "Posted Mar 14" and "Reconciled"']) expect(ofAccount).toContain(words)
  expect(design).not.toContain('Transaction actions')
  expect(row(7)).toContain('no reply moves their buttons')
  expect(row(8)).toContain("An entry on an account's page is too.")
  expect(row(8)).toContain('the second press of a double one never posts an entry or takes it back')
  expect(row(9)).toContain("An entry's details have at most three actions")
  expect(row(7)).toContain('Its recent entries come in without moving a field')
  expect(row(8)).toContain("The entry form's Save is always in view")
  expect(row(9)).toContain('keeps the rest under More options, which says how many are set')
  expect(row(1)).toContain('says "Saved" and pulses once the server has the entry')
  expect(row(10)).toContain('at 400 ms it closes and a toast goes on')
  for (const words of ['**Saved within 400ms:**', '**No reply after 400ms:**', '**Refused within 400ms:**', '**No answer within 400ms**']) expect(design).toContain(words)
  expect(design).toContain('`docs/interaction-principles.md` sets rules 6 to 10')
  expect(design).toContain('**Page label:**')
  expect(design).toContain('**`pending`:**')
  expect(principles).toContain('Settings, Home, Accounts, a Household,\nActivity, Forecast, Plans\' four tabs, and one account as a card, a loan and a wallet.')
  // The due list (STU-993).
  expect(times.split('\n').find((line) => line.includes('| The pulse of a save that worked'))).toContain('the main button of a due row')
  expect(row(1)).toContain('A due row\'s button says "Paid" and pulses once')
  // Budgets and Savings (STU-993).
  expect(row(2)).toContain("A budget's card opens in place")
  expect(row(2).split('|').at(-2)).not.toContain('udget')
  expect(row(4)).toContain(`to ${MOTION.pull.most} px at most, and springs back`)
  // The windows of a phone (STU-998).
  expect(row(4)).toContain('So does a window on a phone that is pulled past its top')
  expect(row(6)).toContain('On a phone a window is a sheet, and its dim comes and goes with it')
  for (const rule of [4, 6]) expect(row(rule).split('|').at(-2), `rule ${rule}`).toBe(' Nothing ')
  expect(row(8)).toContain("A savings goal's handle and its two buttons are 44 px")
  expect(row(9)).toContain("a goal's Up and Down")
  const moves = times.split('\n')
  for (const [move, where] of [['A card opening or closing in place', "A budget's card"], ['A pull past the end springing back', 'A goal that is let go'], ['The other rows moving aside', 'The goals in their order']])
    expect(moves.find((line) => line.includes(`| ${move}`)), move).toContain(where)
  const [budgets, goals] = ['Budgets', 'Savings goals'].map((name) => design.split(`\n## ${name}\n`)[1].split('\n## ')[0].replace(/\s+/g, ' '))
  for (const words of ['"₱4,200 left of ₱15,000"', 'One that is overspent counts below zero', 'never added up', '**A press opens the card in place:**', 'Past periods, Pause, Edit and Delete']) expect(budgets).toContain(words)
  for (const words of ['"When money is short, the goal at the bottom gives way first."', '"Short by ₱800 a month"', '**The handle** at the left is at least 44 by 44px', "the page's own scrolling is never touched", '"Japan trip is now 2 of 3"', '**No card or row is faded,**']) expect(goals).toContain(words)
  // Activity (STU-996).
  expect(row(7)).toContain("So are the Filters windows, Activity's pages, and its months and years, and no reply moves the page once it has been scrolled")
  expect(row(7)).toContain('So are the short lists to choose from (currency, sort, status, tag, per page)')
  expect(row(8)).toContain('An entry on Activity is one target, its whole row')
  expect(row(9)).toContain("Activity's toolbar shows the search, the month and Filters")
  const listOf = design.split('\n## A list of entries\n')[1].split('\n## ')[0].replace(/\s+/g, ' ')
  for (const words of ['Date, What, Account, Category and Amount', 'posted income less the posted expenses of the rows under it', 'Transfers and their fees, entries that aren\'t posted, and an entry whose save is still under way are left out', 'They are never added together', 'A day that is cut by the pages has no total', "Day totals add up the posted income and expenses listed. Transfers aren't counted.", 'The amount is never cut or wrapped', '**Nothing is faded.**', 'no reply moves the page']) expect(listOf).toContain(words)
  expect(row(9)).toContain('the menu on a due row')
  expect(row(9).split('|').at(-2)).not.toContain('due row')
  expect(row(10)).toContain('a due row says "Saving…" while its payment is on its way')
  expect(design).toContain('\n## The due list\n')
  for (const words of ['"To pay by Mar 15"', 'three choices at most', 'on a phone under it', 'everything the row and its entry can do', '"Nothing left to pay"', 'a row is 56px from 768px and 64px on a phone']) expect(design.replace(/\s+/g, ' ')).toContain(words)
  // All recurring entries, and the wishlist.
  const [entries, wishes] = ['All recurring entries', 'The wishlist'].map((name) => design.split(`\n## ${name}\n`)[1].split('\n## ')[0].replace(/\s+/g, ' '))
  for (const words of ['(Next due, Largest first, Name)', '(All statuses, Active, Paused)', 'Income, Bills, Subscriptions, Cards and loans, Shared with you', 'ten entries a page', '"No match", with "Clear filters"', '**No row is faded.**', '4.5 to 1 or more, light and dark', 'a paused entry says "Paused"']) expect(entries).toContain(words)
  for (const words of ['"Free for the wishlist"', 'they are never added up', '"Mark purchased" (a check on a phone) or "Not purchased"', 'What fits is asked for as the item opens, not before.']) expect(wishes).toContain(words)
  expect(design).toContain('**Empty and failed panels (`PanelMessage`')
  expect(row(7).split('|').at(-2)).toBe(' Nothing ')
  expect(row(2)).toContain("An account's row turns into its page, and back")
  expect(design).toContain('## Home\'s lead')
  expect(design).toContain('current\n  liquidity 34px on a phone, 44px from 768px and 56px from 1024px, net worth 24px and 30px')
  expect(design).toContain('"Up ₱84,507 (32%) since Mar 12, 2025"')
  expect(design).toMatch(/`on-spine-ok`, `on-spine-danger`/)
  expect(design).toMatch(/a text button, an icon button, a menu item/)
  expect(design).toContain('\n## Accounts\n')
  expect(design).toContain('Net worth is Have less Owe')
  expect(design).toContain('"All your accounts, whatever the tag."')
  // The groups by name, in the page's order (accounts-stat-cells "groups and sums").
  const groups = design.split('**The groups**')[1].split('**A row**')[0]
  expect([...groups.matchAll(/^\| (.+?) \|/gm)].map(([, name]) => name).slice(1)).toEqual(['Bank accounts', 'Cards and loans', 'Wallets and cash', 'Shared'])
  expect(design).toContain('**A row** is one link to the account\'s page, and one stop for the keyboard')
  expect(design).toContain('it says "No one shares with you yet"')
  // Home's Due next (STU-997).
  expect(row(2)).toContain("The rest of what is due opens under Home's first five rows, which stay where they are")
  expect(row(2).split('|').at(-2)).toBe(' Nothing ')
  expect(row(5)).toContain("so are Home's other bills each time they open")
  expect(row(5).split('|').at(-2)).toBe(' Nothing ')
  for (const [move, where] of [['A card opening or closing in place', "the rest of Home's due rows"], ['Content wiped in', "Home's other due rows as they open"]])
    expect(moves.find((line) => line.includes(`| ${move}`)), move).toContain(where)
  const parts = design.split("\n## Home's parts\n")[1].split('\n## ')[0].replace(/\s+/g, ' ')
  for (const words of ['the lead, **Due next**, **Quick balances** and **Budgets**, **Next 60 days**, **Month end**', '"The next 30 days. Subscriptions are in Plans."', 'a payment sends the same request from either page', '"3 more in the next 30 days"', 'only the new rows are wiped in', 'the height of five rows', '"No bills yet" with "Add a bill"', '"Only subscriptions are due"', "A payment autopay couldn't post"]) expect(parts).toContain(words)
  // Home's next 60 days (STU-997).
  for (const words of ["what Forecast shows when it opens, smaller: the same request", '"All cash accounts" without one', 'asked for once more without it', "Usual spending** counts here when it does on Forecast", 'its key and three figures under it, and beside it from 1024px', "The chart's file is asked for after the figures", '"Not enough to forecast yet" and "Add your pay and your regular bills first."']) expect(parts).toContain(words)
  expect(design.replace(/\s+/g, ' ')).toContain('176px high with three amounts at the side, and without bars')
  expect(row(5)).toContain("Home's small chart is just there")
  const list = documentAt('dashboard-due.md').split("## Home's list")[1].split('\n## ')[0].replace(/\s+/g, ' ')
  for (const words of ['no request of its own', 'lists each of these once, by day', "so a row's form sends what Plans sends for it"]) expect(list).toContain(words)
  // Forecast's chart (STU-991).
  expect(row(5).split('|').at(-3)).toContain("Forecast's chart is wiped in, once for each visit")
  expect(row(5).split('|').at(-2)).not.toContain('Forecast')
  expect(times.split('\n').find((line) => line.includes('| Content wiped in |'))).toContain("Forecast's chart, once for each visit")
  expect(design).toContain('**Forecast chart (`BalanceChart`')
  expect(design).toContain('**The fixed line (`DayLine`')
  expect(design).toContain('**Forecast\'s sentence (`ForecastSentence`')
  expect(design).toContain('**The table that follows the chart (`ScheduledItems`')
  // Usual spending on Forecast (STU-992).
  expect(design).toContain('The balance with usual spending is a dashed line')
  expect(design).toContain('from the low to the high end of the likely range')
  expect(design).toContain('**Red and "will" are for what is scheduled. Amber (`warn`) and "could" are for when only the estimate goes below zero:**')
  expect(design).toContain('A likely range that dips below zero is no warning')
  expect(design).toContain('**Usual spending (`UsualSpending`')
  // Its window, and the slider in it.
  expect(design).toContain('**The "Usual spending" window (`UsualWindow`')
  expect(design).toContain('All of it is a draft until "Use this": nothing is sent and the page behind stays as it was.')
  expect(design).toContain('"Use this" and Reset stay in view while the rest scrolls')
  expect(design).toContain('**Slider (`Slider`):**')
  expect(design).toContain('Its thumb takes presses on 44 by 44px')
  expect(design).toContain('| `Slider` | built')
  expect(row(10).split('|').at(-3)).toContain('"Use this" in the "Usual spending" window says "Saving…" until all of it is saved')
  // The longer periods, and the items by month.
  expect(row(9).split('|').at(-3)).toContain("Forecast's strip of periods has five (30, 60 and 90 days, 6 months, the end of this year), which is within the limit")
  expect(design).toContain('**Past 90 days the items are in their months.**')
  expect(design).toContain("A mouse passing over opens none. Another period, currency, account or tag closes them, and a refresh\n    doesn't.")
  expect(design).toContain('A period longer than 90 days has its dates at the starts of months')
  expect(design).toContain("**Forecast's periods** are one strip")
  expect(design.split('\n').find((line) => line.startsWith('| `--shadow-panel`'))).not.toContain('Forecast')
  expect(design).toContain('Used by Accounts, the Budgets and Savings lists and Forecast.')
  expect(design).toContain('the charts (`BalanceChart` and the spending breakdown')
  expect(design.split('\n').find((line) => line.startsWith('| `--shadow-overlay`'))).not.toContain('chart')
  expect(design).toContain('## An account\'s page')
  expect(design).toContain('**The balance panel** is one panel on `.spine`')
  expect(design).toContain('| Card or loan | "Owed" ₱6,261.75 | "Owed" ₱0.00 | "Paid ahead" ₱500.00 |')
  expect(design).toContain('**"Not in Forecast"** marks an account')
})

// ─── STU-1033: one radius ───────────────────────────────────────────────────────────────────────

/** Puts the focus on a control as Tab does, so that it shows its ring. */
const byKeyboard = async (page: Page, control: Locator): Promise<void> => {
  await control.focus()
  await page.keyboard.press('Shift+Tab')
  await page.keyboard.press('Tab')
  await expect(control).toBeFocused()
}

const ringOf = (control: Locator): Promise<{ ring: string; corners: string; line: boolean }> =>
  control.evaluate((el) => {
    const s = getComputedStyle(el)
    return { ring: `${s.outlineStyle} ${s.outlineWidth}`, corners: s.borderRadius, line: s.borderImageSource !== 'none' }
  })

const accountWindow = async (page: Page): Promise<Locator> => {
  await openPage(page, '/accounts', 'Accounts')
  await page.getByRole('button', { name: 'Add account', exact: true }).click()
  return page.getByRole('dialog', { name: 'Create account' })
}

/** A field with the focus: the ring has the one radius, and its own line is drawn straight. At rest it is square. */
const FIELDS: ReadonlyArray<{ part: string; open: (page: Page) => Promise<Locator> }> = [
  { part: 'text field', open: async (page) => (await accountWindow(page)).getByPlaceholder('Enter account name') },
  { part: 'closed list', open: async (page) => (await accountWindow(page)).locator('#account-form-type') },
  {
    part: 'closed account list',
    open: async (page) => {
      await openPage(page, '/allocations', 'Plans')
      return page.getByTestId('recurring-account')
    },
  },
]

for (const { part, open } of FIELDS)
  test(`one radius: ${part}`, async ({ page }) => {
    const field = await open(page)
    expect((await ringOf(field)).corners, 'square at rest').toBe('0px')
    await byKeyboard(page, field)
    await expect.poll(() => ringOf(field)).toEqual({ ring: 'solid 2px', corners: '12px', line: true })
  })

test('one radius: choice in an open list', async ({ page }) => {
  const form = await accountWindow(page)
  const field = form.locator('#account-form-type')
  await byKeyboard(page, field)
  await openList(field)
  const row = page.locator('[data-select-list] [role="option"]:focus')
  await expect.poll(() => ringOf(row)).toMatchObject({ ring: 'solid 2px', corners: '12px' })
  await closeList(field)

  await openPage(page, '/allocations', 'Plans')
  const accounts = page.getByTestId('recurring-account')
  await byKeyboard(page, accounts)
  await page.keyboard.press('Enter')
  await page.keyboard.press('ArrowDown')
  await expect.poll(() => ringOf(page.locator('[data-account-option].is-active'))).toMatchObject({ ring: 'solid 2px', corners: '12px' })
})

test('one radius: menu item', async ({ page }) => {
  await openPage(page, '/', 'Home')
  await byKeyboard(page, avatarButton(page))
  await page.keyboard.press('Enter')
  const item = page.locator('[role="menuitem"]:focus')
  await expect.poll(() => ringOf(item)).toMatchObject({ ring: 'solid 2px', corners: '12px' })
})

for (const c of CASES)
  test(`one radius: loading blocks, ${c.name}`, async ({ page }, info) => {
    await page.setViewportSize(sizeOf(info.project.name))
    await c.open(page, 'loading')
    for (const [what, outline] of Object.entries(c.proof.loading(page))) await expect(outline.first(), what).toBeVisible()
    const blocks = page.locator('div[aria-hidden="true"]:is(.bg-line, .bg-line-strong, [class*="bg-spine-mark"]):empty')
    // These two say they are loading in words, with no grey block.
    if (!['accounts, one tag', 'usual spending window with every list'].includes(c.name)) await expect(blocks.first()).toBeVisible()
    // No block in these outlines is a bar or a dot that is fully round, so each has the one radius.
    const others = await blocks.evaluateAll((all) =>
      all.filter((el) => el.getBoundingClientRect().width > 0 && getComputedStyle(el).borderRadius !== '12px').map((el) => el.className),
    )
    expect(others).toEqual([])
  })
