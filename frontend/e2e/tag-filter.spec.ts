// STU-1019: the tag filter of Home, Accounts, Forecast and Plans' recurring list is in a Filters window, and a chip on
// all five pages says which tag is on. At 360 px on the phone project and 1440 px on the desktop one.
import AxeBuilder from '@axe-core/playwright'
import { expect, test } from '@playwright/test'
import type { Locator, Page } from '@playwright/test'
import type { Account, BudgetEntry, FullBudgetEntry, PaginatedResponse, Tag } from '@tally-trace/shared'
import { a11y } from './support/a11y'
import { accountTrigger, chooseAccount } from './support/accountSelect'
import { addRoutes, apiRoute, errorRoute, queryRoute } from './support/mockApi'
import { forecastOf, planned, timelineRoute } from './support/forecast'
import { HOUSEHOLD_NOW, household, tripTag } from './support/fixtures/household'
import type { HouseholdData } from './support/fixtures/household'
import { mockEveryPage } from './support/everyPage'
import { FIELD, chooseIn, expectRow, expectValue } from './support/select'
import { chooseTag, closeTagFilter, hasTag, openTagFilter, pickTag, showsTag, tagChip, tagField, tagFilters, tagWindow } from './support/tagFilter'
import { onPhone, openTransactionFilters } from './support/transactions'

const READY_MS = 15_000
const HOME_TAG = household.tags[0] as Tag
/** 60 characters. */
const LONG: Tag = { ...tripTag, id: 43, name: 'Our long trip to the northern islands with the whole family!' }
const GONE = 9999

// ─── The household: one account, one entry and a few bills have the tag ──────────────────────────────────────────

const rent = household.entries.find((e) => e.view === 'full' && e.name === 'Rent') as FullBudgetEntry
const pad = (n: number): string => String(n).padStart(2, '0')
/** 24 bills, and every second one has the tag. */
const BILLS: BudgetEntry[] = Array.from({ length: 24 }, (_, i) => ({ ...rent, id: 9300 + i, name: `Bill ${pad(i + 1)}`, amount: 1000 + i, account_id: 11, next_occurrence: `2026-05-${pad(i + 1)}`, tags: i % 2 === 0 ? [HOME_TAG] : [] }))
const ACCOUNTS: Account[] = household.accounts.map((a) => ({ ...a, tags: a.id === 11 ? [HOME_TAG] : [] }))
const DATA: HouseholdData = { ...household, accounts: ACCOUNTS, tags: [HOME_TAG, tripTag, LONG] }
const TAGGED_FORECAST = forecastOf(household.timeline, 50_000, [planned('2026-03-20', 'Ferry tickets', -900)])

const listOf = <T,>(items: T[]): PaginatedResponse<T> => ({ items, total: items.length, has_more: false })
const having = <T extends { tags?: { id: number }[] }>(items: readonly T[], q: URLSearchParams): T[] =>
  q.has('tag') ? items.filter((item) => (item.tags ?? []).some((tag) => String(tag.id) === q.get('tag'))) : [...items]

interface Place {
  name: string
  path: string
  title: string
  /** The requests that a change of the tag sends, and no other. */
  sends: readonly RegExp[]
  /** What the page shows with the tag, and without it. */
  shows: (page: Page, on: boolean) => Promise<void>
  /** The controls beside the button. */
  beside: (page: Page) => Locator
}

const names = (page: Page): Promise<string[]> => page.getByTestId('recurring-list').getByTestId('due-row').locator('button[data-row-title]').allInnerTexts()
const HOME: Place = {
  name: 'Home', path: '/', title: 'Home',
  sends: [/^\/dashboard\/snapshot/, /^\/forecast\/timeline/, /^\/transactions\/summary\/period/],
  shows: async (page, on) => {
    const note = page.getByText('In, Out and Net follow the tag.', { exact: false })
    await (on ? expect(note).toBeVisible() : expect(note).toHaveCount(0))
  },
  beside: (page) => page.getByRole('group', { name: 'Period for actual totals' }),
}
const ACCOUNTS_PAGE: Place = {
  name: 'Accounts', path: '/accounts', title: 'Accounts',
  sends: [/^\/accounts\//],
  shows: (page, on) => expect(page.getByTestId('account-card')).toHaveCount(on ? 1 : ACCOUNTS.filter((a) => a.is_active).length),
  beside: (page) => page.getByRole('button', { name: 'Add account', exact: true }),
}
const FORECAST: Place = {
  name: 'Forecast', path: '/forecast', title: 'Forecast',
  sends: [/^\/forecast\/timeline/],
  shows: (page, on) => expect(page.getByTestId('scheduled-items').getByText('Ferry tickets')).toHaveCount(on ? 1 : 0),
  beside: (page) => page.getByText('Pin a main account in Settings'),
}
const PLANS: Place = {
  name: 'Plans', path: '/allocations', title: 'Plans',
  sends: [/^\/budget-entries\//],
  shows: (page, on) => expect(page.getByTestId('kind-section-bills')).toContainText(`1–10 of ${on ? 12 : 24}`),
  beside: (page) => page.getByTestId('recurring-sort'),
}
const PLACES: readonly Place[] = [HOME, ACCOUNTS_PAGE, FORECAST, PLANS]
const ACTIVITY: Pick<Place, 'name' | 'path' | 'title'> = { name: 'Activity', path: '/transactions', title: 'Activity' }

/** Every request to the server from now on, as its path and query. */
function requestsOf(page: Page): string[] {
  const asked: string[] = []
  page.on('request', (request) => {
    const url = new URL(request.url())
    if (url.pathname.startsWith('/api/v1/')) asked.push(`${url.pathname.replace('/api/v1', '')}${url.search}`)
  })
  return asked
}

const settled = async (page: Page, title: string): Promise<void> => {
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(title, { timeout: READY_MS })
  await page.waitForLoadState('networkidle')
  await expect(page.locator('main [aria-busy="true"]')).toHaveCount(0)
}

/** Signs in, with lists that follow the tag as the server's do. */
async function start(page: Page, data: HouseholdData = DATA): Promise<void> {
  if (onPhone(page)) await page.setViewportSize({ width: 360, height: 800 })
  await mockEveryPage(page, data)
  await addRoutes(page, [
    queryRoute<PaginatedResponse<Account>>('GET', '/accounts/', (q) => listOf(having(ACCOUNTS, q))),
    queryRoute<PaginatedResponse<BudgetEntry>>('GET', '/budget-entries/', (q) => listOf(having(BILLS, q))),
    timelineRoute((q) => (q.has('tag') ? TAGGED_FORECAST : household.timeline)),
  ])
}
async function open(page: Page, at: Pick<Place, 'path' | 'title'>, data?: HouseholdData): Promise<void> {
  await start(page, data)
  await page.goto(at.path)
  await settled(page, at.title)
}
/** Holds the reply with the tags until `release`. */
async function holdTags(page: Page): Promise<() => void> {
  let release = (): void => undefined
  const held = new Promise<void>((resolve) => (release = resolve))
  await page.route(/\/api\/v1\/tags\/$/, async (route) => {
    await held
    return route.fallback()
  })
  return release
}

const navTab = (page: Page, name: string): Locator => page.locator('nav').getByRole('link', { name, exact: true }).filter({ visible: true }).first()
async function goTab(page: Page, name: string): Promise<void> {
  await navTab(page, name).click()
  await settled(page, name)
}
const tagIn = (page: Page): string | null => new URL(page.url()).searchParams.get('tag')
const boxOf = async (locator: Locator): Promise<{ x: number; y: number; width: number; height: number }> => {
  const box = await locator.boundingBox()
  if (!box) throw new Error(`${locator} has no box`)
  return box
}
const sideways = (page: Page): Promise<number> => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
const heading = (page: Page): Locator => page.getByRole('heading', { level: 1 })
const listHeading = (page: Page): Locator => page.getByRole('heading', { name: 'All recurring entries' })
/** What has the focus where there is no button to give it to. */
const elsewhere = (page: Page, at: Place): Locator => (at === PLANS ? listHeading(page) : heading(page))

// ─── AC1 ─────────────────────────────────────────────────────────────────────────────────────────────────────

for (const at of PLACES)
  test(`the button on each page: ${at.name}`, async ({ page }) => {
    await open(page, at)
    const button = page.getByRole('button', { name: 'Filters', exact: true })
    await expect(button).toHaveCount(1)
    await expect(button.locator('svg[data-icon="filter"]')).toBeVisible()
    await expect(page.getByTestId('tag-filter'), 'no dropdown on the page').toHaveCount(0)
    const [box, title, beside] = [await boxOf(button), await boxOf(heading(page)), await boxOf(at.beside(page))]
    if (onPhone(page)) {
      expect([box.width, box.height], 'the icon alone, 44 px').toEqual([44, 44])
      expect(await button.locator('span').evaluate((el) => el.getBoundingClientRect().width), 'its name is not drawn').toBeLessThanOrEqual(1)
    } else await expect(button.getByText('Filters')).toBeVisible()
    if (at === PLANS) {
      const [toolbar, search] = [page.getByTestId('recurring-toolbar'), await boxOf(page.getByTestId('recurring-search'))]
      await expect(toolbar.getByTestId('tag-filters-toggle')).toBeVisible()
      if (onPhone(page)) expect(box.y, 'under the search').toBeGreaterThanOrEqual(search.y + search.height)
      else expect(box.x, 'after the search').toBeGreaterThanOrEqual(search.x + search.width)
    } else if (!onPhone(page)) expect(Math.abs(box.y + box.height / 2 - title.y - title.height / 2), "in the title's line").toBeLessThanOrEqual(2)
    // In one row with the tool after it, and before it.
    expect(Math.abs(box.y + box.height / 2 - beside.y - beside.height / 2)).toBeLessThanOrEqual(2)
    expect(box.x + box.width).toBeLessThanOrEqual(beside.x)
    if (at === ACCOUNTS_PAGE) {
      const room = await page.getByTestId('whose-household').evaluate((el) => {
        const words = document.createRange()
        words.selectNodeContents(el)
        return Math.min(words.getBoundingClientRect().left - el.getBoundingClientRect().left, el.getBoundingClientRect().right - words.getBoundingClientRect().right)
      })
      expect(room, 'the switch beside it still has room for its words').toBeGreaterThanOrEqual(8)
    }
    expect(await sideways(page)).toBeLessThanOrEqual(0)
  })

test("the button on each page: none on someone else's Household", async ({ page }) => {
  await open(page, { path: '/accounts/household', title: 'Accounts' })
  await expect(tagFilters(page)).toHaveCount(0)
  await expect(tagChip(page)).toHaveCount(0)
})

// ─── AC2 ─────────────────────────────────────────────────────────────────────────────────────────────────────

for (const at of PLACES)
  test(`a tag picked on each page: ${at.name}`, async ({ page }) => {
    await open(page, at)
    await at.shows(page, false)
    const asked = requestsOf(page)
    /** One of each request with the tag, or without it, since the last look. */
    const sent = async (tag: Tag | null): Promise<void> => {
      await page.waitForLoadState('networkidle')
      const own = asked.splice(0).filter((path) => !path.startsWith('/tags/') && (tag ? new URLSearchParams(path.split('?')[1]).get('tag') === String(tag.id) : true))
      if (tag) expect(own, 'once each').toHaveLength(at.sends.length)
      for (const wanted of at.sends) expect(own.filter((path) => wanted.test(path)).length).toBeGreaterThan(0)
    }

    await openTagFilter(page)
    await expect(tagWindow(page).getByRole('button', { name: 'Reset filters' }), 'nothing to reset').toHaveCount(0)
    await chooseTag(page, HOME_TAG.name)
    // Behind the window, at once.
    await at.shows(page, true)
    await expect(tagWindow(page)).toBeVisible()
    await sent(HOME_TAG)
    expect(tagIn(page)).toBe(String(HOME_TAG.id))

    // Each way out only closes it.
    const address = page.url()
    for (const leave of [
      () => tagWindow(page).getByRole('button', { name: 'Show results', exact: true }).click(),
      () => page.keyboard.press('Escape'),
      () => page.mouse.click(5, 5),
    ]) {
      if ((await tagWindow(page).count()) === 0) await openTagFilter(page)
      await showsTag(page, HOME_TAG.name)
      await leave()
      await expect(tagWindow(page)).toHaveCount(0)
      expect(page.url()).toBe(address)
      await at.shows(page, true)
    }
    await page.waitForLoadState('networkidle')
    expect(asked.splice(0), 'and sends nothing').toEqual([])

    // Two ways to take it off.
    await openTagFilter(page)
    await chooseTag(page, null)
    await at.shows(page, false)
    expect(tagIn(page)).toBeNull()
    await chooseTag(page, HOME_TAG.name)
    await at.shows(page, true)
    await tagWindow(page).getByRole('button', { name: 'Reset filters', exact: true }).click()
    await at.shows(page, false)
    expect(tagIn(page)).toBeNull()
    await showsTag(page, null)
    await expect(tagWindow(page).getByRole('button', { name: 'Reset filters' })).toHaveCount(0)
    await expect(tagField(page), 'the focus stays in the window').toBeFocused()
    await closeTagFilter(page)
  })

test('a tag picked on each page: every page keeps its own', async ({ page }) => {
  await open(page, HOME)
  await pickTag(page, HOME_TAG.name)
  for (const at of [ACCOUNTS_PAGE, PLANS, FORECAST]) {
    await goTab(page, at.name)
    await hasTag(page, null)
    await pickTag(page, tripTag.name)
    await hasTag(page, tripTag.name)
  }
  await goTab(page, 'Activity')
  await hasTag(page, null)
  await goTab(page, 'Home')
  await hasTag(page, HOME_TAG.name)
})

// ─── AC3 ─────────────────────────────────────────────────────────────────────────────────────────────────────

for (const at of PLACES)
  test(`the chip on each page: ${at.name}`, async ({ page }) => {
    await open(page, at)
    await pickTag(page, HOME_TAG.name)
    const chip = tagChip(page)
    await expect(chip).toHaveText(HOME_TAG.name)
    await expect(chip.locator('svg[data-icon="close"]')).toBeVisible()
    const box = await boxOf(chip)
    if (at === PLANS) {
      const [toolbar, first] = [await boxOf(page.getByTestId('recurring-toolbar')), await boxOf(page.getByTestId('kind-section-bills'))]
      expect(box.y, "under the list's toolbar").toBeGreaterThanOrEqual(toolbar.y + toolbar.height)
      expect(box.y + box.height, 'and above its rows').toBeLessThanOrEqual(first.y)
    } else {
      const title = await boxOf(heading(page))
      expect(box.y, 'under the title').toBeGreaterThanOrEqual(title.y + title.height)
      expect(Math.abs(box.x - title.x), 'and in line with it').toBeLessThanOrEqual(1)
      // On a line of its own.
      const sharing = await page.locator(`main button, main h2, main ${FIELD}`).evaluateAll((all, { top, bottom }) => all.filter((el) => {
        const r = el.getBoundingClientRect()
        return el.getAttribute('data-testid') !== 'tag-filter-chip' && r.height > 0 && r.top < bottom && r.bottom > top
      }).map((el) => el.textContent), { top: box.y, bottom: box.y + box.height })
      expect(sharing).toEqual([])
    }
    if (onPhone(page)) expect(box.height).toBeGreaterThanOrEqual(44)

    // A long name is cut, and whole in the title.
    expect(LONG.name).toHaveLength(60)
    await pickTag(page, LONG.name)
    await expect(chip).toHaveAttribute('title', LONG.name)
    const cut = await chip.locator('span').first().evaluate((el) => el.scrollWidth > el.clientWidth)
    if (onPhone(page)) expect(cut, 'cut on a phone').toBe(true)
    await expect(chip.locator('span').first()).toHaveCSS('text-overflow', 'ellipsis')
    expect(await sideways(page)).toBeLessThanOrEqual(0)

    const asked = requestsOf(page)
    await chip.click()
    await expect(chip).toHaveCount(0)
    await at.shows(page, false)
    expect(tagIn(page)).toBeNull()
    await expect(tagFilters(page)).toBeFocused()
    await page.waitForLoadState('networkidle')
    expect(asked.filter((path) => path.includes('tag=')), 'none with a tag').toEqual([])
  })

test('the chip on each page: Activity, beside its other chips', async ({ page }) => {
  await open(page, { path: `/transactions?categories=%5B%22Subscriptions%22%5D&tag=${HOME_TAG.id}`, title: 'Activity' })
  const chip = tagChip(page)
  await expect(chip).toHaveText(HOME_TAG.name)
  const category = page.getByRole('button', { name: /Subscriptions/ }).filter({ visible: true }).first()
  const reset = page.getByRole('button', { name: 'Reset filters', exact: true }).filter({ visible: true }).first()
  const parents = await Promise.all([chip, category, reset].map((l) => l.evaluate((el) => el.parentElement?.innerText)))
  expect(new Set(parents).size, 'in one row of chips').toBe(1)
  await chip.click()
  await expect(chip).toHaveCount(0)
  await expect(category).toBeVisible()
  expect(tagIn(page)).toBeNull()
  await expect(tagFilters(page)).toBeFocused()
  await pickTag(page, LONG.name)
  await expect(chip).toHaveAttribute('title', LONG.name)
  expect(await sideways(page)).toBeLessThanOrEqual(0)
})

// ─── AC4 ─────────────────────────────────────────────────────────────────────────────────────────────────────

test('a tag on the recurring list', async ({ page }) => {
  await open(page, PLANS)
  const due = page.getByTestId('due-section')
  const before = await due.innerText()
  const bills = page.getByTestId('kind-section-bills')
  const toSecond = async (of: number): Promise<void> => {
    await bills.getByRole('button', { name: '2', exact: true }).click()
    await expect(bills).toContainText(`of ${of}`)
    await expect(bills).toContainText('11–')
  }
  await page.getByTestId('recurring-search').fill('Bill')
  await chooseIn(page.getByTestId('recurring-status'), 'active')
  await chooseIn(page.getByTestId('recurring-sort'), 'amount')
  await chooseAccount(page.locator('main'), 'recurring-account', 'BPI Payroll')
  const kept = async (): Promise<void> => {
    await expect(page.getByTestId('recurring-search')).toHaveValue('Bill')
    await expectValue(page.getByTestId('recurring-status'), 'active')
    await expectValue(page.getByTestId('recurring-sort'), 'amount')
    await expect(accountTrigger(page.locator('main'), 'recurring-account')).toContainText('BPI Payroll')
    expect(new URL(page.url()).searchParams.get('account')).toBe('11')
    expect(await due.innerText(), 'the due list above').toBe(before)
  }
  await toSecond(24)
  await pickTag(page, HOME_TAG.name)
  await expect(bills).toContainText('1–10 of 12')
  expect((await names(page))[0], 'the largest with the tag').toBe('Bill 23')
  await kept()
  await toSecond(12)
  await tagChip(page).click()
  await expect(bills).toContainText('1–10 of 24')
  expect((await names(page))[0]).toBe('Bill 24')
  await kept()
})

// ─── AC5 ─────────────────────────────────────────────────────────────────────────────────────────────────────

/** Where everything drawn on the page is, the Filters button left out. */
const placesOf = (page: Page): Promise<string[]> =>
  page.locator('main').evaluate((main, field) =>
    [...main.querySelectorAll<HTMLElement>(`h1, h2, button, a, input, ${field}, [data-testid]`)]
      .filter((el) => el.closest('[data-testid="tag-filters-toggle"]') === null)
      .map((el) => {
        const { x, y, width, height } = el.getBoundingClientRect()
        return `${el.tagName} ${el.dataset.testid ?? el.innerText.slice(0, 20)} ${[x, y + scrollY, width, height].map(Math.round).join(' ')}`
      }),
    FIELD,
  )

for (const at of PLACES)
  test(`no tags, archived tags, and tags on their way: ${at.name}`, async ({ page }) => {
    // On their way: the button's room is kept, and nothing moves when they come.
    await start(page)
    const release = await holdTags(page)
    await page.goto(at.path)
    await expect(heading(page)).toHaveText(at.title)
    await at.shows(page, false)
    await expect(at.beside(page)).toBeVisible()
    await page.waitForFunction(() => document.fonts.status === 'loaded')
    await expect(page.locator('main [aria-busy="true"]')).toHaveCount(0)
    await expect(page.getByRole('button', { name: 'Filters' })).toHaveCount(0)
    const before = await placesOf(page)
    release()
    await expect(page.getByRole('button', { name: 'Filters' })).toBeVisible()
    expect(await placesOf(page)).toEqual(before)

    // None: no button, and no room for one.
    await addRoutes(page, [apiRoute<Tag[]>('GET', '/tags/', [])])
    await page.goto(at.path)
    await settled(page, at.title)
    await expect(tagFilters(page)).toHaveCount(0)
    await expect(tagChip(page)).toHaveCount(0)
    const [beside, title] = [await boxOf(at.beside(page)), await boxOf(heading(page))]
    if (at === ACCOUNTS_PAGE) {
      const whose = await boxOf(page.getByTestId('whose-household'))
      if (Math.abs(whose.y - beside.y) < 20) expect(beside.x - whose.x - whose.width, 'only the gap between two tools').toBeLessThanOrEqual(24)
    } else if (at === PLANS) {
      const search = await boxOf(page.getByTestId('recurring-search'))
      expect(onPhone(page) ? beside.x - search.x : beside.x - search.x - search.width, 'straight after the search').toBeLessThanOrEqual(16)
    } else if (onPhone(page)) expect(Math.abs(beside.x - title.x), 'the first tool in its row').toBeLessThanOrEqual(1)

    // Only archived ones: there is a button, and they are in the field.
    await addRoutes(page, [apiRoute<Tag[]>('GET', '/tags/', [{ ...tripTag, kind: 'temporary', archived: true, archived_on: '2026-02-01', archive_state: 'archived' }])])
    await page.goto(at.path)
    await settled(page, at.title)
    await pickTag(page, tripTag.name)
    await hasTag(page, tripTag.name)

    // They couldn't be read: no button.
    await addRoutes(page, [errorRoute('GET', '/tags/', 500, 'Made-up failure')])
    await page.goto(at.path)
    await settled(page, at.title)
    await expect(tagFilters(page)).toHaveCount(0)
  })

// ─── AC6 ─────────────────────────────────────────────────────────────────────────────────────────────────────

const withTag = (at: Pick<Place, 'path'>, id: number): string => `${at.path}?tag=${id}`

for (const at of PLACES) {
  test(`a tag in the address: ${at.name}, asked for at once`, async ({ page }) => {
    await start(page)
    const release = await holdTags(page)
    const asked = requestsOf(page)
    await page.goto(withTag(at, HOME_TAG.id))
    await at.shows(page, true)
    await expect.poll(() => asked.filter((path) => at.sends.some((wanted) => wanted.test(path)) && path.includes(`tag=${HOME_TAG.id}`)).length, 'before the tags are there').toBe(at.sends.length)
    await expect(tagChip(page)).toHaveText('Tag')
    await expect(tagChip(page)).toHaveAccessibleName('Remove the tag filter')
    release()
    await hasTag(page, HOME_TAG.name)
  })

  test(`a tag in the address: ${at.name}, one that was deleted`, async ({ page }) => {
    await open(page, { path: withTag(at, GONE), title: at.title })
    await expect.poll(() => tagIn(page)).toBeNull()
    await expect(tagChip(page)).toHaveCount(0)
    await at.shows(page, false)
    await expect(tagWindow(page)).toHaveCount(0)
  })

  for (const why of ['on their way', 'failing'] as const)
    test(`a tag in the address: ${at.name}, tags ${why}`, async ({ page }) => {
      await start(page)
      if (why === 'failing') await addRoutes(page, [errorRoute('GET', '/tags/', 500, 'Made-up failure')])
      const release = why === 'failing' ? () => undefined : await holdTags(page)
      await page.goto(withTag(at, HOME_TAG.id))
      await at.shows(page, true)
      const chip = tagChip(page)
      await expect(chip).toHaveText('Tag')
      await expect(chip).toBeEnabled()
      await chip.click()
      await expect(chip).toHaveCount(0)
      expect(tagIn(page)).toBeNull()
      await at.shows(page, false)
      await expect(elsewhere(page, at)).toBeFocused()
      release()
    })
}

test('a tag in the address: Activity', async ({ page }) => {
  // On their way.
  await start(page)
  const release = await holdTags(page)
  await page.goto(withTag(ACTIVITY, HOME_TAG.id))
  await expect(tagChip(page)).toHaveText('Tag')
  await tagChip(page).click()
  await expect(tagChip(page)).toHaveCount(0)
  await expect(tagFilters(page)).toBeFocused()
  expect(tagIn(page)).toBeNull()
  release()
  // Deleted: ignored, and left in the address.
  const asked = requestsOf(page)
  await page.goto(withTag(ACTIVITY, GONE))
  await settled(page, 'Activity')
  await expect(tagChip(page)).toHaveCount(0)
  expect(tagIn(page)).toBe(String(GONE))
  expect(asked.filter((path) => path.startsWith('/transactions/?')).pop(), 'the list is not filtered').not.toContain('tag=')
})

/** A page that reads no tags, and long enough there for the last list of them to be dropped. */
const AWAY = '/accounts/household'
const CACHE_GONE_MS = 61_000
const goTo = (page: Page, path: string): Promise<void> => page.evaluate((to) => window.history.pushState({}, '', to), path)

const SINCE = { made: 'one made since the last visit', deleted: 'one deleted since the last visit', unread: 'one made since, and the tags fail' } as const
for (const at of [...PLACES, ACTIVITY])
  for (const how of ['made', 'deleted', 'unread'] as const)
    test(`a tag in the address: ${at.name}, ${SINCE[how]}`, async ({ page }) => {
      const list = (tags: Tag[]): Promise<unknown> => addRoutes(page, [apiRoute<Tag[]>('GET', '/tags/', tags)])
      const feed = PLACES.find(({ name }) => name === at.name)?.sends[0] ?? /^\/transactions\/\?/
      await page.clock.install({ time: HOUSEHOLD_NOW })
      await start(page)
      await list([tripTag])
      await page.goto(at.path)
      await settled(page, at.title)
      if (at.name === 'Activity') {
        // It reads the tags only when its window or its address asks for them.
        await openTransactionFilters(page)
        await expectRow(tagField(page), tripTag.name)
        await page.keyboard.press('Escape')
      }
      await goTo(page, AWAY)
      await expect(tagFilters(page)).toHaveCount(0)
      await page.waitForLoadState('networkidle')
      await page.clock.fastForward(CACHE_GONE_MS)

      if (how === 'made') await list([HOME_TAG, tripTag])
      if (how === 'unread') await addRoutes(page, [errorRoute('GET', '/tags/', 500, 'Made-up failure')])
      const release = await holdTags(page)
      const asked = requestsOf(page)
      const last = (): string | undefined => asked.filter((path) => feed.test(path)).pop()
      const has = `tag=${HOME_TAG.id}`
      await goTo(page, withTag(at, HOME_TAG.id))
      await expect(heading(page)).toHaveText(at.title)
      await expect(tagChip(page), 'nobody has said that there is no such tag').toHaveText('Tag')
      await expect(page.getByRole('button', { name: 'Filters', exact: true }), 'the list of the earlier visit is here').toBeVisible()
      await expect.poll(() => asked.filter((path) => path.startsWith('/tags/')).length, 'and read again').toBe(1)
      expect(page.url()).toContain(has)
      await expect.poll(last, 'the page has the tag').toContain(has)
      const answered = page.waitForResponse(/\/tags\/$/)
      release()
      await (await answered).finished()
      if (how === 'deleted') {
        await expect(tagChip(page)).toHaveCount(0)
        if (at.name !== 'Activity') await expect.poll(() => tagIn(page)).toBeNull()
        await expect.poll(last, 'the page is whole again').not.toContain('tag=')
        return
      }
      // Long enough for a wrong page to have dropped the tag.
      await page.waitForTimeout(500)
      await page.waitForLoadState('networkidle')
      await expect(tagChip(page)).toHaveText(how === 'made' ? HOME_TAG.name : 'Tag')
      expect(page.url()).toContain(has)
      expect(last()).toContain(has)
    })

// ─── AC8 ─────────────────────────────────────────────────────────────────────────────────────────────────────

/** Holds the window's file, which `answer` lets through or fails. */
async function windowFile(page: Page): Promise<{ asked: () => number; answer: (fails?: boolean) => void }> {
  let [asked, fails] = [0, false]
  let release = (): void => undefined
  let held = new Promise<void>((resolve) => (release = resolve))
  await page.route(/\/assets\/TagFilterWindow-[^/]+\.js$/, async (route) => {
    asked += 1
    await held
    return fails ? route.abort() : route.fallback()
  })
  return {
    asked: () => asked,
    answer: (failing = false) => {
      fails = failing
      release()
      held = new Promise<void>((resolve) => (release = resolve))
    },
  }
}

for (const at of PLACES)
  test(`the window's file is slow or fails: ${at.name}`, async ({ page }) => {
    await start(page)
    const file = await windowFile(page)
    const next = at === ACCOUNTS_PAGE ? 'Home' : 'Accounts'
    let reach = (): void => undefined
    const reached = new Promise<void>((resolve) => (reach = resolve))
    await page.route(`**/assets/${next}-*.js`, async (route) => {
      await reached
      return route.fallback()
    })
    await page.goto(withTag(at, HOME_TAG.id))
    await settled(page, at.title)
    await hasTag(page, HOME_TAG.name)
    expect(file.asked(), 'not before it is needed').toBe(0)

    // Focusing it, or pointing at it, fetches the file and opens nothing.
    const button = tagFilters(page)
    if (onPhone(page)) await button.focus()
    else await button.hover()
    await expect.poll(file.asked).toBe(1)
    await expect(button).toHaveAccessibleName('Filters')
    // A press joins that fetch.
    await button.click()
    await expect(button).toHaveAccessibleName('Opening…')
    expect(file.asked()).toBe(1)
    const address = page.url()
    file.answer(true)
    await expect(page.getByText('could not be loaded', { exact: false }).first()).toBeVisible()
    await expect(button).toHaveAccessibleName('Filters')
    await expect(tagWindow(page)).toHaveCount(0)
    expect(page.url()).toBe(address)
    await hasTag(page, HOME_TAG.name)
    await at.shows(page, true)

    // Whoever leaves before it comes doesn't meet it later, nor over the page they leave while the next one is on its way.
    await button.click()
    await expect(button).toHaveAccessibleName('Opening…')
    const came = page.waitForResponse(/TagFilterWindow-[^/]+\.js$/)
    await navTab(page, next).click()
    await expect(button).toHaveAccessibleName('Filters')
    file.answer()
    await (await came).finished()
    await page.evaluate(() => new Promise((done) => setTimeout(done, 300)))
    await expect(heading(page)).toHaveText(at.title)
    await expect(page.getByRole('dialog')).toHaveCount(0)
    reach()
    await settled(page, next)
    await expect(page.getByRole('dialog')).toHaveCount(0)
    await goTab(page, at.name)
    await expect(button).toHaveAccessibleName('Filters')
    await expect(page.getByRole('dialog')).toHaveCount(0)
    await openTagFilter(page)
    await expect(tagWindow(page)).toHaveCount(1)
    await showsTag(page, HOME_TAG.name)
  })

for (const at of PLACES)
  test(`the window's file is slow or fails: ${at.name}, it comes before a press`, async ({ page }) => {
    await start(page)
    const file = await windowFile(page)
    await page.goto(at.path)
    await settled(page, at.title)
    const button = tagFilters(page)
    const came = page.waitForResponse(/TagFilterWindow-[^/]+\.js$/)
    if (onPhone(page)) await button.focus()
    else await button.hover()
    await expect.poll(file.asked).toBe(1)
    file.answer()
    await (await came).finished()
    await page.evaluate(() => new Promise((done) => setTimeout(done, 300)))
    await expect(page.getByRole('dialog')).toHaveCount(0)
    await expect(button).toHaveAttribute('aria-expanded', 'false')
    await expect(button).toHaveAccessibleName('Filters')
    // And a press opens it, with nothing left to fetch.
    await openTagFilter(page)
    await expect(button).toHaveAttribute('aria-expanded', 'true')
    expect(file.asked()).toBe(1)
  })

test("the window's file is slow or fails: the focus comes back to the button from wherever it was", async ({ page }) => {
  await start(page)
  const file = await windowFile(page)
  await page.goto(HOME.path)
  await settled(page, HOME.title)
  await tagFilters(page).click()
  await expect(tagFilters(page)).toHaveAccessibleName('Opening…')
  await HOME.beside(page).getByRole('button', { name: 'Week' }).focus()
  file.answer()
  await expect(tagField(page)).toBeFocused()
  await closeTagFilter(page)
  await expect(tagFilters(page)).toBeFocused()
})

// ─── AC9 ─────────────────────────────────────────────────────────────────────────────────────────────────────

for (const theme of ['light', 'dark'] as const)
  for (const at of PLACES)
    test(`names and focus: ${at.name}, ${theme}`, async ({ page }) => {
      await page.addInitScript((t) => localStorage.setItem('studiosc-theme', t), theme)
      await open(page, at)
      const check = async (parts: string[]): Promise<void> => {
        expect(await a11y(page)).toEqual([])
        const scan = new AxeBuilder({ page })
        for (const part of parts) scan.include(`[data-testid="${part}"]`)
        expect((await scan.analyze()).violations.map(({ id }) => id), 'nor a lesser one on the new parts').toEqual([])
      }
      const button = page.getByRole('button', { name: 'Filters', exact: true })
      await expect(button).toHaveAttribute('aria-haspopup', 'dialog')
      await expect(button).toHaveAttribute('aria-expanded', 'false')
      await button.focus()
      await page.keyboard.press('Enter')
      const dialog = page.getByRole('dialog', { name: 'Filters', exact: true })
      await expect(dialog.getByRole('button', { name: 'Filter by tag', exact: true })).toBeFocused()
      await expect(page.getByTestId('tag-filters-toggle')).toHaveAttribute('aria-expanded', 'true')
      await chooseTag(page, HOME_TAG.name)
      await expect(tagField(page), 'a choice leaves the focus on the field').toBeFocused()
      await expect(dialog.getByRole('button', { name: 'Filter by tag', exact: true }), 'its name stays, and the choice is read after it').toHaveAccessibleDescription(HOME_TAG.name)
      await at.shows(page, true)
      await check(['tag-filter-window'])
      await page.keyboard.press('Escape')
      await expect(tagWindow(page)).toHaveCount(0)
      await expect(button).toBeFocused()
      await expect(page.getByRole('button', { name: `Remove the tag filter: ${HOME_TAG.name}`, exact: true })).toBeVisible()
      await check(['tag-filters-toggle', 'tag-filter-chip'])
    })

// ─── AC10 ────────────────────────────────────────────────────────────────────────────────────────────────────

const MONTH = 'start_date=2026-03-01T00%3A00%3A00Z&end_date=2026-03-12T23%3A59%3A59.999999Z'
/** What opening each page asked for before the filter moved into a window, without a tag and with one (`&tag=41`). */
const REQUESTS: Record<string, (tag: string) => string[]> = {
  Home: (tag) => [
    '/accounts/?is_active=true&limit=1000', '/allocations/?limit=1000&offset=0', '/auth/me', '/dashboard/comparison', '/dashboard/quick-balances', `/dashboard/snapshot${tag.replace('&', '?')}`,
    `/forecast/timeline?horizon=60d&estimate=true${tag}`, '/tags/', `/transactions/summary/period?${MONTH}${tag}`,
  ],
  Accounts: (tag) => ['/accounts/?limit=1000', ...(tag ? [`/accounts/?limit=1000${tag}`] : []), '/auth/me', '/cards/credit', '/household/', '/shares/received', '/shares/received/household', '/tags/'],
  Forecast: (tag) => ['/accounts/?is_active=true&limit=1000', '/auth/me', `/forecast/timeline?horizon=60d&estimate=true${tag}`, '/tags/'],
  Plans: (tag) => [
    '/accounts/?is_active=true&limit=100', '/accounts/?is_active=true&limit=100', '/allocations/?ranked=false&limit=10&offset=0', '/auth/me', '/budget-entries/?is_active=true&limit=200', `/budget-entries/?limit=200&after_id=0${tag}`,
    '/budget-entries/installment-plans', '/cards/credit', '/categories/?is_active=true', '/dashboard/due', '/tags/',
    '/transactions/?start_date=2026-03-13T00%3A00%3A00Z&end_date=2026-04-11T23%3A59%3A59.999999Z&is_posted=false&limit=100&offset=0&order=asc',
  ],
  Activity: (tag) => [
    '/accounts/?is_active=true&limit=100', '/auth/me', '/budget-entries/?is_active=true&limit=200', '/categories/?is_active=true', '/dashboard/snapshot', ...(tag ? ['/tags/'] : []),
    `/transactions/?${MONTH}${tag}&limit=25&offset=0`,
  ],
}

for (const at of [...PLACES, ACTIVITY])
  test(`opening each page sends the same requests: ${at.name}`, async ({ page }) => {
    await start(page)
    const asked = requestsOf(page)
    await page.goto(at.path)
    await settled(page, at.title)
    const every = asked.splice(0).sort()
    expect(every).toEqual(REQUESTS[at.name](''))
    await page.goto(withTag(at, HOME_TAG.id))
    await settled(page, at.title)
    expect(asked.sort()).toEqual(REQUESTS[at.name](`&tag=${HOME_TAG.id}`).sort())
  })

for (const at of [...PLACES, ACTIVITY])
  test(`Back and a kept page restore the tag: ${at.name}`, async ({ page }) => {
    await open(page, at)
    await pickTag(page, HOME_TAG.name)
    await hasTag(page, HOME_TAG.name)
    const other = at.name === 'Accounts' ? 'Home' : 'Accounts'
    await goTab(page, other)
    await page.goBack()
    await settled(page, at.title)
    await hasTag(page, HOME_TAG.name)
    await goTab(page, other)
    await goTab(page, at.name)
    await hasTag(page, HOME_TAG.name)
    await page.reload()
    await settled(page, at.title)
    await hasTag(page, HOME_TAG.name)
    await tagChip(page).click()
    await page.reload()
    await settled(page, at.title)
    await hasTag(page, null)
    if (at.name !== 'Activity') return
    // Its own window is as it was.
    await openTransactionFilters(page)
    await chooseTag(page, HOME_TAG.name)
    await expect(tagWindow(page).getByRole('link', { name: 'View summary', exact: true })).toHaveAttribute('href', `/tags/${HOME_TAG.id}`)
  })
