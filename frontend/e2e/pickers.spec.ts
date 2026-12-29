// STU-999: the app's short lists. `pickers.baseline.json` was written from the browser's own selects, before the first was
// replaced: `PICKERS_RECORD=1 pnpm exec playwright test pickers -g "same|closed fields" --workers=1` writes it again.
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import AxeBuilder from '@axe-core/playwright'
import { expect, test } from '@playwright/test'
import type { Locator, Page, Request } from '@playwright/test'
import type { FullBudgetEntry, FullTransaction, HouseholdView } from '@tally-trace/shared'
import { chooseAction, openFromList } from './support/accountPage'
import { chooseAccount } from './support/accountSelect'
import { addButton, endMoves } from './support/add'
import { DIALOGS, openCase, openPage } from './support/dialogs'
import { entryPanel, openEdit, openMore, saveButton } from './support/entryForm'
import { mockEnvelopes } from './support/envelopes'
import { FORMS, NO_FIELDS, fieldsOf } from './support/forms'
import { addRoutes, apiRoute } from './support/mockApi'
import { household, housingLoan, minimumDuePreset, mockHousehold, withDollars, withLoan } from './support/fixtures/household'
import type { HouseholdData } from './support/fixtures/household'
import { FORM_SAVES, LISTED, LISTS, LONG_ENTRY, LONG_SHARER, THREE_ON_HOME, inCurrencies, listNamed, openGoal, openHousehold, openRecurring, openRepeat, openShare, openSignUp, openStored, openWish, refusePayment } from './support/lists'
import type { ListCase } from './support/lists'
import { movesOf, seekMoves, stopMovesNow } from './support/moves'
import { moved, recordMotion } from './support/pageRules'
import { entryOf, payServer } from './support/payments'
import { endDoublePress, pressAt } from './support/press'
import { standInView } from './support/seenView'
import { FIELD, NEW_WORDS, chooseIn, closeList, expectClosed, expectValue, expectWords, fieldAfter, fillAsBrowser, hiddenValue, openList, rowOf, rowWords, rowsOf, valueOf, wordsOf } from './support/select'
import type { Row } from './support/select'
import { closeTagFilter, openTagFilter, tagChip, tagField, tagFilters, tagWindow } from './support/tagFilter'
import { temporaryTag } from './support/tagsFake'
import { ASKS, asked, discard, keepEditing, recordQuestions, watchWrites } from './support/unsaved'
import { DUE_URL, editEntry } from './support/transactions'

test.use({ locale: 'en-US', timezoneId: 'Asia/Manila' })

const MANY: HouseholdView[] = [LONG_SHARER, 'Ana', 'Ben', 'Carla', 'Dante', 'Elisa', 'Franco', 'Gina', 'Hector', 'Ines', 'Jaime', 'Karina'].map((sharer_name, at) => ({ sharer_id: 7 + at, sharer_name, is_self: false }))

interface Box {
  height: number
  width: number
  /** How far its top is from the top of the field or button beside it, or null where it stands alone. */
  beside: number | null
}
interface Sent {
  method: string
  path: string
  body: unknown
  /** It has a key, so that a repeat of it does nothing. */
  key: boolean
}
interface Baseline {
  rows: Record<string, Row[]>
  boxes: Record<string, Record<string, Box>>
  saves: Record<string, Sent[]>
  pages: Record<string, Record<string, { asks: string[]; words: string }>>
}
const BASELINE = fileURLToPath(new URL('./pickers.baseline.json', import.meta.url))
const RECORD = process.env.PICKERS_RECORD === '1'
const readBaseline = (): Baseline => {
  if (!fs.existsSync(BASELINE)) return { rows: {}, boxes: {}, saves: {}, pages: {} }
  return JSON.parse(fs.readFileSync(BASELINE, 'utf8')) as Baseline
}

const PHONE = { width: 360, height: 800 }
/** Whether this run is on a touch screen. */
const byFinger = (): boolean => test.info().project.name === 'phone'
/** Shows a list where it can be seen: some are only on a narrow screen. */
const show = async (page: Page, list: ListCase): Promise<Locator> => {
  if (list.phoneOnly) await page.setViewportSize(PHONE)
  return list.open(page)
}

// ─── What was there before ──────────────────────────────────────────────────────────────────────

for (const list of LISTS)
  test(`the same choices: ${list.name}`, async ({ page }) => {
    const field = await show(page, list)
    const rows = await rowsOf(field)
    if (RECORD) {
      const all = readBaseline()
      all.rows[list.name] = rows
      fs.writeFileSync(BASELINE, `${JSON.stringify(all, null, 1)}\n`)
      return
    }
    expect(rows).toEqual(readBaseline().rows[list.name])
    const checked = rows.filter((row) => row.checked)
    expect(checked, 'one row is checked').toHaveLength(1)
    expect(checked[0].value, 'the one the field holds').toBe(await valueOf(field))
    await expectWords(field, checked[0].words)
  })

test('the same choices: segments where a list was never shown', async ({ page }) => {
  await page.setViewportSize(PHONE)
  const dollars = withDollars(household)
  const control = page.getByTestId('currency-control')
  for (const [url, heading, data] of [['/', 'Home', dollars], ['/accounts', 'Accounts', inCurrencies(2)]] as const) {
    await openPage(page, url, heading, data)
    await expect(control.getByRole('button')).toHaveText(['PHP', 'USD'])
    await expect(control.locator(FIELD), `${heading} has no list for two`).toHaveCount(0)
  }
  // The spending window has segments for three too, however narrow.
  const [pesos, spent] = dollars.summary.by_currency
  await openPage(page, '/transactions', 'Activity', { ...dollars, summary: { ...dollars.summary, by_currency: [pesos, spent, { ...spent, currency: 'EUR' }] } })
  await page.getByRole('button', { name: 'Breakdown', exact: true }).click()
  const spending = page.getByTestId('spending-breakdown-dialog').getByTestId('currency-control')
  for (const width of [360, 1440]) {
    await page.setViewportSize({ width, height: 800 })
    await expect(spending.getByRole('button')).toHaveText(['PHP', 'USD', 'EUR'])
    await expect(spending.locator(FIELD)).toHaveCount(0)
  }
})

test('the same choices: the kind of a bill with an end that was stored as a subscription, or as one that varies', async ({ page }) => {
  const sent: unknown[] = []
  page.on('request', (request) => void (request.method() === 'PUT' && sent.push(request.postDataJSON())))
  const save = (form: Locator): Promise<void> => form.getByRole('button', { name: 'Update recurring entry', exact: true }).click()

  // It shows as Other. Picking that row again, and changing something else, says nothing of its kind.
  let form = await openStored(page, { billing_kind: 'subscription' })
  const kind = page.getByTestId('recurring-bank-kind')
  await expectWords(kind, 'Other')
  await chooseIn(kind, 'other')
  await form.locator('[data-field="amount"]').fill('750')
  await save(form)
  await expect.poll(() => sent.length).toBe(1)
  expect(sent[0]).toMatchObject({ amount: 750 })
  expect(sent[0]).not.toHaveProperty('billing_kind')

  form = await openStored(page, { billing_kind: 'bill' })
  await expectValue(kind, 'bill')
  await chooseIn(kind, 'other')
  await save(form)
  await expect.poll(() => sent.length).toBe(2)
  expect(sent[1]).toHaveProperty('billing_kind', null)
})

/** The closed field's size and place. */
const boxOf = (field: Locator): Promise<Box> =>
  field.evaluate((el, FIELD) => {
    const box = el.getBoundingClientRect()
    const round = (n: number): number => Math.round(n * 100) / 100
    // The nearest control beside it, in the same row of the page or form.
    const scope = el.closest('form, [role="dialog"], section, main') ?? document.body
    const row = [...scope.querySelectorAll(`input:not([type="checkbox"], [type="radio"], [type="hidden"]), button, ${FIELD}`)]
      .filter((other) => other !== el && !el.contains(other) && other.checkVisibility({ checkVisibilityCSS: true }) && !other.closest('[data-testid="hidden-select-container"], .sr-only'))
      .map((other) => other.getBoundingClientRect())
      .filter((other) => other.width > 1 && other.top < box.bottom && other.bottom > box.top && (other.right <= box.left + 1 || other.left >= box.right - 1))
      .sort((a, b) => Math.min(Math.abs(a.left - box.right), Math.abs(box.left - a.right)) - Math.min(Math.abs(b.left - box.right), Math.abs(box.left - b.right)))[0]
    return { height: round(box.height), width: round(box.width), beside: row ? round(box.top - row.top) : null }
  }, FIELD)

for (const list of LISTS)
  test(`closed fields: ${list.name}`, async ({ page }, info) => {
    const field = await show(page, list)
    for (const width of list.phoneOnly ? [360] : [360, 1440]) {
      await page.setViewportSize({ width, height: 800 })
      await page.evaluate(() => document.fonts.ready)
      const at = `${info.project.name} ${width}`
      if (RECORD) {
        const all = readBaseline()
        all.boxes[at] = { ...all.boxes[at], [list.name]: await boxOf(field) }
        fs.writeFileSync(BASELINE, `${JSON.stringify(all, null, 1)}\n`)
        continue
      }
      const before = readBaseline().boxes[at][list.name]
      // On a touch screen the app's own is as high as a finger needs, with words the browser doesn't zoom in on.
      const touched = byFinger() && (await field.getAttribute('data-select')) !== null
      const height = touched ? Math.max(before.height, 44) : before.height
      const near = (now: number, then: number): boolean => Math.abs(now - then) <= 1
      for (const theme of ['light', 'dark'] as const) {
        await page.emulateMedia({ colorScheme: theme })
        // Measured until it fits: after a change of width a Filters window can take a frame more to turn from a sheet into a dialog.
        await expect(async () => {
          const box = await boxOf(field)
          const says = `${at} ${theme}, ${JSON.stringify(before)} is now ${JSON.stringify(box)}`
          expect(near(box.height, height), `as high as before, ${says}`).toBe(true)
          expect(list.in === 'bar' ? box.width <= before.width + 1 : near(box.width, before.width), `as wide as before, or in a bar no wider, ${says}`).toBe(true)
          expect(before.beside === null ? box.beside === null : near(box.beside ?? NaN, before.beside), `level with the field beside it, ${says}`).toBe(true)
        }).toPass({ timeout: 5_000 })
        if (touched) expect(await field.evaluate((el) => getComputedStyle(el).fontSize)).toBe('16px')
      }
      if (list.in === 'form' || (await field.getAttribute('data-select')) === null) continue
      // A browser's own is as wide as its longest row, whichever is chosen.
      for (const { value } of await rowsOf(field)) {
        await chooseIn(field, value)
        await expectValue(field, value)
        const { width: now } = await boxOf(field)
        expect(list.in === 'bar' ? now <= before.width + 1 : near(now, before.width), `with ${value} it is ${now} wide, and was ${before.width}`).toBe(true)
      }
    }
  })

// The tag's is in taste.spec.ts, and a recurring entry's comes with the lists of the forms.
test('closed fields: a long name is cut, and whole in the title', async ({ page }) => {
  await page.setViewportSize(PHONE)
  const field = await openHousehold(page, MANY)
  await chooseIn(field, { index: 0 })
  const words = field.locator('[data-select-words]')
  const name = `${LONG_SHARER}'s household`
  await expect(words).toHaveText(name)
  await expect(words).toHaveAttribute('title', name)
  expect(await words.evaluate((el) => el.scrollWidth - el.clientWidth), 'it is cut').toBeGreaterThan(0)
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), 'the page is no wider').toBe(0)
})

// ─── What is sent ───────────────────────────────────────────────────────────────────────────────

const API = '/api/v1'
const addressOf = (request: Request): string => {
  const { pathname, searchParams } = new URL(request.url())
  searchParams.sort()
  const query = searchParams.toString()
  return `${pathname.replace(API, '')}${query && `?${query}`}`
}
/** Every request that changes something, from now on. */
const recordSaves = (page: Page): Sent[] => {
  const sent: Sent[] = []
  page.on('request', (request) => {
    if (request.method() === 'GET' || !new URL(request.url()).pathname.startsWith(`${API}/`)) return
    sent.push({ method: request.method(), path: addressOf(request), body: request.postDataJSON(), key: request.headers()['idempotency-key'] !== undefined })
  })
  return sent
}

for (const form of FORM_SAVES)
  test(`same save: ${form.name}`, async ({ page }) => {
    const sent = recordSaves(page)
    await form.save(page)
    await expect.poll(() => sent.length).toBeGreaterThan(0)
    await page.waitForLoadState('networkidle')
    if (RECORD) {
      const all = readBaseline()
      all.saves[form.name] = sent
      fs.writeFileSync(BASELINE, `${JSON.stringify(all, null, 1)}\n`)
      return
    }
    expect(sent).toEqual(readBaseline().saves[form.name])
  })

/** The words of the page, but for those of its lists. */
const wordsOn = (page: Page): Promise<string> =>
  page.locator('#main-content').evaluate((main, skipped) => {
    const walker = document.createTreeWalker(main, NodeFilter.SHOW_TEXT)
    const words: string[] = []
    while (walker.nextNode()) {
      const { parentElement: parent, textContent } = walker.currentNode
      if (parent?.closest(skipped) || !parent?.checkVisibility({ checkVisibilityCSS: true })) continue
      if (textContent?.trim()) words.push(textContent.trim())
    }
    return words.join(' ').replace(/\s+/g, ' ')
  }, `${FIELD}, ${NEW_WORDS}, [data-testid="hidden-select-container"], style, script`)

/** The lists that act at once, and one press that takes the page back where it was. */
const AT_ONCE = LISTS.filter((list) => list.pr === 'A' && list.in !== 'form')
for (const list of AT_ONCE)
  test(`same figures and requests: ${list.name}`, async ({ page }, info) => {
    const field = await show(page, list)
    await page.waitForLoadState('networkidle')
    const first = await wordsOf(field)
    const asks: string[] = []
    page.on('request', (request) => void (new URL(request.url()).pathname.startsWith(`${API}/`) && asks.push(`${request.method()} ${addressOf(request)}`)))
    await chooseIn(field, list.other)
    await expect.poll(() => wordsOf(field)).not.toBe(first)
    if (list.in === 'filters') await closeTagFilter(page)
    await page.waitForLoadState('networkidle')
    const now = async () => ({ asks: [...asks].sort(), words: await wordsOn(page) })
    await expect.poll(async () => (await now()).words, 'everything is here').not.toMatch(/Loading|Updating/)
    if (RECORD) {
      const all = readBaseline()
      all.pages[list.name] = { ...all.pages[list.name], [info.project.name]: await now() }
      fs.writeFileSync(BASELINE, `${JSON.stringify(all, null, 1)}\n`)
      return
    }
    await expect.poll(now).toEqual(readBaseline().pages[list.name][info.project.name])
  })

// ─── The open list ──────────────────────────────────────────────────────────────────────────────

/** The list that is open, and the panel around it. */
const openLists = (page: Page): Locator => page.locator('[data-select-list]')
const middleOf = async (at: Locator): Promise<{ x: number; y: number }> => {
  const box = (await at.boundingBox())!
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 }
}
/** One press in the middle of it, by mouse or finger as the screen is. */
const pressOn = async (page: Page, at: Locator): Promise<void> => pressAt(page, byFinger() ? 'finger' : 'mouse', await middleOf(at))
const isFocused = (field: Locator): Promise<void> => expect(field, 'the focus is on the field').toBeFocused()
/** What is switched off, by its place. */
const switchedOff = (page: Page): Promise<string[]> =>
  page.evaluate(() => [...document.querySelectorAll('[inert]')].map((el) => `${el.tagName} ${el.id} ${el.className} ${Object.keys((el as HTMLElement).dataset).join(' ')}`).sort())
const scrolls = (page: Page): Promise<number[]> => page.evaluate(() => [document.scrollingElement?.scrollTop ?? 0, ...[...document.querySelectorAll('.sheet-panel *, .modal-backdrop')].map((el) => el.scrollTop)])
const askedOf = (page: Page): string[] => {
  const asks: string[] = []
  page.on('request', (request) => void (new URL(request.url()).pathname.startsWith(`${API}/`) && asks.push(`${request.method()} ${addressOf(request)}`)))
  return asks
}

test('closed fields: a long name of a recurring entry is cut, and whole in the title', async ({ page }) => {
  await page.setViewportSize(PHONE)
  await openPage(page, '/transactions', 'Activity', LISTED)
  await addButton(page).click()
  await openMore(entryPanel(page))
  const field = page.locator('#transaction-budget-entry')
  await endMoves(page)
  const before = await boxOf(field)
  await chooseIn(field, '990')
  const words = field.locator('[data-select-words]')
  await expect(words).toContainText(LONG_ENTRY)
  await expect(words).toHaveAttribute('title', (await words.textContent())!)
  expect(await words.evaluate((el) => el.scrollWidth - el.clientWidth), 'it is cut').toBeGreaterThan(0)
  expect(Math.abs((await boxOf(field)).width - before.width), 'the field is as wide as before').toBeLessThanOrEqual(1)
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), 'the page is no wider').toBe(0)
})

interface Placed {
  field: { top: number; bottom: number; left: number; width: number }
  panel: { top: number; bottom: number; left: number; right: number; width: number; height: number }
  /** How high the panel would be with room for it. */
  wants: number
  seen: { top: number; bottom: number; width: number }
}
/** Where an open list is, and what it has to fit in. */
const placed = (field: Locator): Promise<Placed> =>
  field.evaluate((el) => {
    const list = document.querySelector<HTMLElement>('[data-select-list]')!
    const panel = list.parentElement!
    const [at, over] = [el.getBoundingClientRect(), panel.getBoundingClientRect()]
    const view = window.visualViewport
    const top = view?.offsetTop ?? 0
    return {
      field: { top: at.top, bottom: at.bottom, left: at.left, width: at.width },
      panel: { top: over.top, bottom: over.bottom, left: over.left, right: over.right, width: over.width, height: over.height },
      wants: Math.min(320, list.scrollHeight + 2),
      seen: { top, bottom: top + (view?.height ?? window.innerHeight), width: document.documentElement.clientWidth },
    }
  })
/** An open list is whole on the screen, on the side of its field that the rules say, and its rows can all be reached. */
async function expectWell(page: Page, field: Locator): Promise<void> {
  const list = openLists(page)
  await expect(list).toBeVisible()
  // The library scrolls to the chosen row in the next frame, before it is drawn.
  await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))))
  const at = await placed(field)
  const says = JSON.stringify(at)
  const [below, above] = [at.seen.bottom - at.field.bottom, at.field.top - at.seen.top]
  // 4 px from its field and 8 from the edge of the screen.
  const over = below < at.wants + 12 && above > below
  expect(over ? at.panel.bottom <= at.field.top : at.panel.top >= at.field.bottom, `${over ? 'over' : 'under'} the field, ${says}`).toBe(true)
  expect(at.panel.top, says).toBeGreaterThanOrEqual(at.seen.top)
  expect(at.panel.bottom, says).toBeLessThanOrEqual(at.seen.bottom)
  expect(at.panel.left, says).toBeGreaterThanOrEqual(8)
  expect(at.panel.right, says).toBeLessThanOrEqual(at.seen.width - 8)
  expect(at.panel.height, says).toBeLessThanOrEqual(320)
  expect(at.panel.height, `as high as it can be, ${says}`).toBeGreaterThanOrEqual(Math.min(at.wants, (over ? above : below) - 12) - 1)
  expect(at.panel.width, says).toBeGreaterThanOrEqual(at.field.width - 0.5)
  await endMoves(field.page())
  const rows = await list.getByRole('option').evaluateAll((all) =>
    all.map((row) => {
      const [box, inside] = [row.getBoundingClientRect(), row.closest('[data-select-list]')!.getBoundingClientRect()]
      const words = row.firstElementChild!
      const { outlineStyle, outlineWidth, outlineOffset } = getComputedStyle(row)
      return { ring: outlineStyle === 'none' ? null : `${outlineWidth} ${outlineOffset}`, height: box.height, cut: words.scrollWidth > words.clientWidth, whole: box.top >= inside.top - 1 && box.bottom <= inside.bottom + 1, checked: row.getAttribute('aria-selected') === 'true', check: row.querySelector('svg') !== null }
    }),
  )
  expect(rows.filter((row) => row.checked !== row.check), 'the check is on the chosen row').toEqual([])
  if (byFinger()) expect(Math.min(...rows.map((row) => row.height)), 'a finger can press each').toBeGreaterThanOrEqual(44)
  expect(rows.filter((row) => row.cut), 'no words are cut').toEqual([])
  expect(rows.filter((row) => row.checked).map((row) => row.whole), 'the chosen row is in view').toEqual([true])
  // Its ring is inside it: outside, the list would cut it.
  expect(rows.flatMap(({ ring }) => ring ?? []), 'the ring is inside the row it is on').toEqual(['2px -2px'])
}

/** Each pick is another row than the one before, the first too, so one that is ignored is seen. */
async function pickInTurn(page: Page, field: Locator, values: readonly string[], toBlock: () => Promise<void>): Promise<void> {
  for (const value of values) {
    await toBlock()
    await chooseIn(field, value)
    await expectValue(field, value, 'the pick is heard')
    await openList(field)
    await expectWell(page, field)
    await expect(openLists(page).locator('[role="option"][aria-selected="true"]'), 'the row picked is the checked one').toHaveAttribute('data-value', value)
    await closeList(field)
  }
}

test('long lists on a phone', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 800 })
  const field = await openHousehold(page, MANY)
  // The field is moved up and down the screen with the page.
  for (const top of [80, 380, 700]) {
    await page.locator('#main-content').evaluate((main, top) => {
      main.style.marginTop = '0'
      main.style.marginTop = `${top - document.querySelector('[data-testid="household-switcher"]')!.getBoundingClientRect().top}px`
    }, top)
    expect(Math.abs((await field.boundingBox())!.y - top)).toBeLessThan(2)
    for (const chosen of [0, MANY.length - 1]) {
      await chooseIn(field, { index: chosen })
      await openList(field)
      await expectWell(page, field)
      await closeList(field)
    }
    await chooseIn(field, { index: 0 })
    await openList(field)
    const last = openLists(page).getByRole('option').last()
    await last.scrollIntoViewIfNeeded()
    await pressOn(page, last)
    await expectClosed(field)
    await expectWords(field, `${MANY.at(-1)!.sharer_name}'s household`)
  }
})

/** Forty tags, one with a long name, and every currency. */
const FULL: HouseholdData = { ...LISTED, tags: [...LISTED.tags, ...Array.from({ length: 36 }, (_, at) => temporaryTag(100 + at, `Trip ${at + 1}`))] }
for (const seen of [null, 360])
  test(`over a sheet: ${seen === null ? 'the whole screen' : 'over a keyboard'}`, async ({ page }) => {
    const view = seen === null ? null : { height: seen, offsetTop: 0 }
    if (view) await standInView(page, view)
    await page.setViewportSize({ width: 360, height: 800 })
    await openPage(page, '/transactions', 'Activity', FULL)
    await openTagFilter(page)
    const tags = tagField(page)
    await pickInTurn(page, tags, ['135', ''], () => tags.scrollIntoViewIfNeeded())
    await closeTagFilter(page)

    const wish = await openWish(page)
    const currency = wish.locator('#wishlist-currency')
    const last = (await rowsOf(currency)).at(-1)!.value
    for (const block of ['start', 'end'] as const) await pickInTurn(page, currency, [last, 'PHP'], () => currency.evaluate((el, block) => el.scrollIntoView({ block }), block))
  })

/** Forty entries to link to. */
const MANY_ENTRIES: HouseholdData = (() => {
  const first = LISTED.entries.find((e) => e.id === 990)!
  return { ...LISTED, entries: [...LISTED.entries, ...Array.from({ length: 39 }, (_, at) => ({ ...first, id: 1000 + at, name: `Due ${at + 1}` }))] }
})()
/** The longest lists of the forms, each in its window. */
const LONG: readonly [name: string, open: (page: Page) => Promise<Locator>, rows: number][] = [
  ['31 days', (page) => listNamed('due day').open(page), 32],
  ['every currency', (page) => listNamed('account currency').open(page), 11],
  [
    '40 recurring entries',
    async (page) => {
      await openPage(page, '/transactions', 'Activity', MANY_ENTRIES)
      await addButton(page).click()
      await openMore(entryPanel(page))
      return page.locator('#transaction-budget-entry')
    },
    41,
  ],
]
for (const [name, open, atLeast] of LONG)
  for (const seen of [null, 360])
    test(`over a sheet: ${name}, ${seen === null ? 'the whole screen' : 'over a keyboard'}`, async ({ page }) => {
      const view = seen === null ? null : { height: seen, offsetTop: 0 }
      if (view) await standInView(page, view)
      await page.setViewportSize({ width: 360, height: 800 })
      const field = await open(page)
      const rows = await rowsOf(field)
      expect(rows.length).toBeGreaterThanOrEqual(atLeast)
      const [first, last] = [rows[0].value, rows.at(-1)!.value]
      const turns = (await valueOf(field)) === last ? [first, last] : [last, first]
      for (const block of ['start', 'end'] as const) await pickInTurn(page, field, turns, () => field.evaluate((el, block) => el.scrollIntoView({ block }), block))
    })

test('closing without choosing', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 640 })
  await recordMotion(page)
  const form = await openWish(page)
  const field = form.locator('#wishlist-currency')
  await chooseIn(field, 'USD')
  const leave = form.getByRole('button', { name: 'Close', exact: true })
  const asks = askedOf(page)
  const name = form.locator('input[type="text"]').first()
  const before = await scrolls(page)
  const sheet = page.locator('.sheet-frame')
  const place = await sheet.boundingBox()
  for (const how of ['Escape', 'outside', 'on a button', 'on the head', 'the chosen row'] as const) {
    await openList(field)
    if (how === 'Escape') await page.keyboard.press('Escape')
    if (how === 'outside') await pressAt(page, byFinger() ? 'finger' : 'mouse', { x: 180, y: 4 })
    if (how === 'on a button') await pressOn(page, leave)
    if (how === 'on the head') {
      const { x, y } = await middleOf(form.locator('.sheet-head').or(form.getByRole('heading').first()).first())
      await page.mouse.move(x, y)
      await page.mouse.down()
      await page.mouse.move(x, y + 200, { steps: 5 })
      expect(await sheet.boundingBox(), 'a sheet under a list stays put').toEqual(place)
      await page.mouse.up()
    }
    if (how === 'the chosen row') await pressOn(page, await rowOf(field, 'USD'))
    await expectClosed(field)
    await isFocused(field)
    await expect(form, how).toBeVisible()
    await expectValue(field, 'USD', how)
    await expect(name).toHaveValue('Camera')
    expect(await scrolls(page), how).toEqual(before)
    expect(await sheet.boundingBox(), how).toEqual(place)
    await endDoublePress(page)
  }
  expect(asks, 'nothing is sent').toEqual([])
  await openList(field)
  for (const key of ['Tab', 'Shift+Tab']) {
    await page.keyboard.press(key)
    await expect(await rowOf(field, 'USD'), `${key} moves nothing`).toBeFocused()
  }
  await closeList(field)

  // What is behind doesn't scroll, over the list or beside it.
  await openList(field)
  for (const y of [320, 4]) {
    await page.mouse.move(180, y)
    await page.mouse.wheel(0, 400)
  }
  await moved(page)
  expect(await scrolls(page)).toEqual(before)
  await closeList(field)
  await pressOn(page, leave)
  await asked(page)
})

test('over a sheet: one that is still on its way', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 800 })
  await openPage(page, '/allocations?tab=wishlist', 'Plans')
  await stopMovesNow(page)
  await page.getByRole('button', { name: 'Add wishlist item', exact: true }).click()
  const field = page.locator('.modal-backdrop #wishlist-currency')
  await expect.poll(async () => (await movesOf(page)).length, 'the sheet comes up').toBeGreaterThan(0)
  await expect(field).toBeEnabled()
  await seekMoves(page, 120)
  await endDoublePress(page)
  await pressOn(page, field)
  await expect(openLists(page)).toBeVisible()
  await expectWell(page, field)
  expect(await movesOf(page), 'the sheet is in its place').toEqual([])
  await closeList(field)
})

test('closing without choosing: a toast under the press', async ({ page }) => {
  await refusePayment(page)
  const edit = page.getByTestId('save-toast-edit')
  const host = page.locator('[data-toast-host]')
  const field = page.getByTestId('recurring-sort')
  await openList(field)
  await expect(host).toHaveAttribute('inert', '')
  await pressOn(page, edit)
  await expectClosed(field)
  await isFocused(field)
  await expect(edit, 'it was not pressed').toBeVisible()
  await expect(page.locator('.modal-backdrop')).toHaveCount(0)
  await expect(host).not.toHaveAttribute('inert')
  await endDoublePress(page)
  await pressOn(page, edit)
  await expect(page.getByTestId('mark-paid-dialog'), 'the next press answers').toBeVisible()
})

/** Goes from page to page as a person does, so that Back and Forward have somewhere to go. */
async function visit(page: Page, ...names: string[]): Promise<void> {
  for (const name of names) {
    await page.locator('nav').getByRole('link', { name, exact: true }).filter({ visible: true }).first().click()
    await expect(headingOf(page)).toHaveText(name)
  }
  await page.waitForLoadState('networkidle')
}
const headingOf = (page: Page): Locator => page.locator('h1').filter({ visible: true })
const go = (page: Page, steps: number): Promise<void> => page.evaluate((by) => window.history.go(by), steps)
/** No list is left, and what is on the screen scrolls and answers a press. */
async function expectFree(page: Page): Promise<void> {
  await expect(openLists(page)).toHaveCount(0)
  await expect.poll(() => switchedOff(page), 'nothing is switched off').toEqual([])
  expect(await page.evaluate(() => getComputedStyle(document.documentElement).overflowY)).not.toBe('hidden')
}
/** Plans' sort, among other pages. */
async function sortAmong(page: Page): Promise<Locator> {
  await openPage(page, '/', 'Home', LISTED)
  await visit(page, 'Plans', 'Forecast')
  await go(page, -1)
  await expect(headingOf(page)).toHaveText('Plans')
  await page.waitForLoadState('networkidle')
  return page.getByTestId('recurring-sort')
}

for (const [how, move, to] of [
  ['Back', (page: Page) => go(page, -1), 'Home'],
  ['Forward', (page: Page) => go(page, 1), 'Forecast'],
  ['another address', (page: Page) => page.evaluate(() => document.querySelector<HTMLElement>('nav a[href="/forecast"]')!.click()), 'Forecast'],
] as const)
  test(`the list never stays behind: ${how}`, async ({ page }) => {
    await openList(await sortAmong(page))
    await move(page)
    await expect(headingOf(page)).toHaveText(to)
    await expectFree(page)
    await visit(page, 'Plans')
    await openList(page.getByTestId('recurring-sort'))
    await closeList(page.getByTestId('recurring-sort'))
    await expectFree(page)
  })

test('the list never stays behind: another address on the same page', async ({ page }) => {
  await openPage(page, '/', 'Home', LISTED)
  await visit(page, 'Plans')
  const status = page.getByTestId('recurring-status')
  await chooseIn(status, 'active')
  await expect(page).toHaveURL(/status=active/)
  await openList(page.getByTestId('recurring-sort'))
  // The address is changed under it, as a link in the page would.
  await page.evaluate(() => window.history.pushState(null, '', '/allocations?status=paused'))
  await expectWords(status, 'Paused')
  await expectFree(page)
  await isFocused(page.getByTestId('recurring-sort'))
})

test('the list never stays behind: the question of an unsaved window', async ({ page }) => {
  const questions = await recordQuestions(page)
  await openPage(page, '/', 'Home')
  await visit(page, 'Plans')
  await page.getByRole('button', { name: 'Wishlist', exact: true }).click()
  await page.getByRole('button', { name: 'Add wishlist item', exact: true }).click()
  const form = page.locator('.modal-backdrop').last()
  const field = form.locator('#wishlist-currency')
  const toasts = page.locator('[data-toast-host]')
  await expect(field).toBeVisible()
  const under = await switchedOff(page)

  // With nothing to lose the window goes with the page, as it did.
  await openList(field)
  await closeList(field)
  await form.locator('input[type="text"]').first().fill('Camera')
  for (const time of ['once', 'again']) {
    await openList(field)
    await expect(toasts).toHaveAttribute('inert', '')
    await go(page, -1)
    await asked(page)
    await expect(openLists(page), time).toHaveCount(0)
    await expect(toasts, 'they wait for the question').toHaveAttribute('inert', '')
    await keepEditing(page)
    await isFocused(field)
    await expect(toasts, 'and answer again').not.toHaveAttribute('inert')
    expect(await switchedOff(page), 'only what the window switches off').toEqual(under)
    await expect(form.locator('input[type="text"]').first()).toHaveValue('Camera')
  }
  await openList(field)
  await go(page, -1)
  await asked(page)
  await discard(page)
  await expect(page.locator('.modal-backdrop')).toHaveCount(0)
  await expectFree(page)
  expect(await questions.titles()).toEqual([ASKS, ASKS, ASKS])
})

test('the list never stays behind: Back from a window with nothing to lose', async ({ page }) => {
  const questions = await recordQuestions(page)
  await openPage(page, '/', 'Home', LISTED)
  await visit(page, 'Activity')
  await openTagFilter(page)
  await openList(tagField(page))
  await go(page, -1)
  await expect(headingOf(page)).toHaveText('Home')
  await expect(page.locator('.modal-backdrop')).toHaveCount(0)
  await expectFree(page)
  expect(await questions.titles()).toEqual([])
})

test('the list never stays behind: another window that opens', async ({ page }) => {
  let release = (): void => undefined
  const held = new Promise<void>((resolve) => (release = resolve))
  await page.route(/\/assets\/TagFilterWindow-[^/]+\.js$/, async (route) => {
    await held
    return route.fallback()
  })
  await openPage(page, '/allocations', 'Plans', LISTED)
  await tagFilters(page).click()
  const field = page.getByTestId('recurring-sort')
  await openList(field)
  release()
  await expect(tagField(page)).toBeVisible()
  await expect(openLists(page)).toHaveCount(0)
  await isFocused(tagField(page))
  await openList(tagField(page))
  await closeList(tagField(page))
  await isFocused(tagField(page))
  const under = await switchedOff(page)
  await closeTagFilter(page)
  await isFocused(tagFilters(page))
  await expectFree(page)
  await openTagFilter(page)
  expect(await switchedOff(page), 'what the window switches off').toEqual(under)
})

test('the list never stays behind: another window that opens, over Home', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  let release = (): void => undefined
  const held = new Promise<void>((resolve) => (release = resolve))
  await page.route(/\/assets\/QuickBalancesEditor-[^/]+\.js$/, async (route) => {
    await held
    return route.fallback()
  })
  await openPage(page, '/', 'Home', THREE_ON_HOME)
  await page.getByTestId('quick-balances-edit').click()
  const field = page.getByTestId('currency-select')
  await openList(field)
  release()
  const editor = page.getByTestId('quick-balances-editor')
  await expect(editor).toBeVisible()
  await expect(openLists(page)).toHaveCount(0)
  await page.getByTestId('quick-balances-close').click()
  await expect(editor).toHaveCount(0)
  // It had the focus when the window came.
  await isFocused(field)
  await expectFree(page)
})

test('the list never stays behind: the session ends', async ({ page }) => {
  // The due list on this page is read again when its tab is looked at again.
  await openPage(page, '/allocations', 'Plans', LISTED)
  const field = page.getByTestId('recurring-sort')
  await openList(field)
  const over = { status: 401, json: { detail: 'Session ended' } }
  await page.route('**/api/v1/auth/refresh', (route) => route.fulfill(over))
  await page.route('**/api/v1/**', (route) => (route.request().url().includes('/auth/') ? route.fallback() : route.fulfill(over)))
  await page.evaluate(() => window.dispatchEvent(new Event('focus')))
  await expect(page).toHaveURL(/\/login/, { timeout: 15_000 })
  await expect(page.locator('.modal-backdrop')).toHaveCount(0)
  await expectFree(page)
})

test('the list never stays behind: another width', async ({ page }) => {
  // Home's own list gives way to segments at 640.
  await page.setViewportSize({ width: 639, height: 800 })
  await openPage(page, '/', 'Home', THREE_ON_HOME)
  const home = page.getByTestId('currency-select')
  await openList(home)
  await page.setViewportSize({ width: 640, height: 800 })
  await expectFree(page)
  await expect(home).toBeHidden()
  const euros = page.getByTestId('currency-control').getByRole('button').nth(2)
  const called = (await euros.textContent())!.trim()
  await euros.click()
  await page.setViewportSize({ width: 639, height: 800 })
  await expectWords(home, called)

  // In a window, only the list goes.
  await page.setViewportSize({ width: 390, height: 844 })
  const field = (await openWish(page)).locator('#wishlist-currency')
  const under = await switchedOff(page)
  for (const [width, height] of [[844, 390], [390, 844], [1024, 700]]) {
    await openList(field)
    await page.setViewportSize({ width, height })
    await expectClosed(field)
    await isFocused(field)
    expect(await switchedOff(page)).toEqual(under)
  }
  // A keyboard that comes or goes changes only the height.
  await openList(field)
  await page.setViewportSize({ width: 1024, height: 600 })
  await expect(openLists(page)).toBeVisible()
  await closeList(field)
})

test('keyboard', async ({ page }) => {
  const field = await openHousehold(page, [...MANY, { sharer_id: 30, sharer_name: 'Bruno', is_self: false }])
  const list = openLists(page)
  const focused = (): Promise<string> => page.evaluate(() => document.querySelector('[role="option"]:focus')?.firstElementChild?.textContent ?? '')
  const press = (key: string): Promise<void> => page.keyboard.press(key)
  /** Typed in one step inside the page: the library forgets the first letter after a second. */
  const type = (letters: string): Promise<void> =>
    page.evaluate((letters) => {
      for (const key of letters) for (const type of ['keydown', 'keyup']) document.activeElement!.dispatchEvent(new KeyboardEvent(type, { key, bubbles: true, cancelable: true }))
    }, letters)
  const names = (await rowWords(field)).map((words) => words)
  const [first, second, last] = [names[0], names[1], names.at(-1)!]
  await field.focus()

  for (const key of ['Enter', 'Space', 'ArrowUp', 'ArrowDown']) {
    await press(key)
    await expect(list, `${key} opens it`).toBeVisible()
    await expect.poll(focused, 'on the chosen row').toBe(first)
    await press('Escape')
    await expectClosed(field)
    await isFocused(field)
  }
  await press('Enter')
  await expect(list).toBeVisible()
  for (const [key, to] of [['ArrowDown', second], ['ArrowUp', first], ['End', last], ['Home', first]] as const) {
    await press(key)
    await expect.poll(focused, key).toBe(to)
  }
  for (const key of ['Tab', 'Shift+Tab']) {
    await press(key)
    await expect(list, `${key} leaves it open`).toBeVisible()
    expect(await focused(), `${key} moves nothing`).toBe(first)
  }
  // Space chooses too, but within the letters of a name.
  await press('ArrowDown')
  await press('Space')
  await expectClosed(field)
  await expectWords(field, second)
  await chooseIn(field, { label: first })
  await press('Enter')
  await expect(list).toBeVisible()
  await type('b')
  await expect.poll(focused).toBe("Ben's household")
  await expect(list.getByRole('option', { selected: true }), 'nothing is chosen yet').toContainText(first)
  await press('Enter')
  await expectClosed(field)
  await expectWords(field, "Ben's household")
  await isFocused(field)
  await press('Enter')
  await expect(list).toBeVisible()
  await press('Home')
  await type('br')
  await expect.poll(focused, 'both letters count').toBe("Bruno's household")
  await press('Enter')
  await expectClosed(field)
  await expectWords(field, "Bruno's household")

  // On the closed field, without opening.
  await press('ArrowLeft')
  await expectWords(field, names.at(-2)!)
  await press('ArrowRight')
  await expectWords(field, names.at(-1)!)
  await type('ca')
  await expectWords(field, "Carla's household")
  await expect(list).toHaveCount(0)
  await isFocused(field)
})

test('keyboard: Tab in a window that ends with a list', async ({ page }) => {
  await openPage(page, '/allocations', 'Plans', LISTED)
  await openTagFilter(page)
  const field = tagField(page)
  // No window of the app ends with one today.
  await page.getByTestId('show-results').evaluate((button: HTMLButtonElement) => {
    button.disabled = true
    button.removeAttribute('tabindex')
  })
  await isFocused(field)
  const others = ['Close']
  for (const key of ['Tab', 'Shift+Tab'])
    for (const other of [...others, null, ...others, null]) {
      await page.keyboard.press(key)
      await isFocused(other === null ? field : tagWindow(page).getByRole('button', { name: other, exact: true }))
    }
})

test('nothing chosen: All tags', async ({ page }) => {
  const field = await listNamed('tag, Activity').open(page)
  await page.waitForLoadState('networkidle')
  const asks = askedOf(page)
  await chooseIn(field, { label: 'Japan trip' })
  await expect(page).toHaveURL(/tag=\d+/)
  await expect.poll(() => asks.filter((ask) => ask.includes('tag')).length).toBeGreaterThan(0)
  await page.waitForLoadState('networkidle')
  asks.length = 0
  await chooseIn(field, { label: 'All tags' })
  await expectValue(field, '')
  await expect(page).not.toHaveURL(/tag=/)
  // It is a choice like the others, so the library doesn't take it for none.
  expect(await hiddenValue(field)).toBe('(nothing)')
  // By the keys of the closed field too.
  await page.keyboard.press('ArrowRight')
  await expect(page).toHaveURL(/tag=\d+/)
  await page.waitForLoadState('networkidle')
  asks.length = 0
  await page.keyboard.press('ArrowLeft')
  await expectValue(field, '')
  await expect(page).not.toHaveURL(/tag=/)
  await page.waitForLoadState('networkidle')
  expect(asks.filter((ask) => /tag(_id)?=/.test(ask)), 'no tag is asked for').toEqual([])
  await closeTagFilter(page)
  await expect(tagChip(page)).toHaveCount(0)
})

for (const [how, id, shown] of [['one that comes', LISTED.tags[0].id, LISTED.tags[0].name], ['one that was deleted', 9999, 'All tags']] as const)
  test(`tag filter while loading: ${how}`, async ({ page }) => {
    let release = (): void => undefined
    const held = new Promise<void>((resolve) => (release = resolve))
    await openPage(page, '/', 'Home', LISTED)
    await page.route(/\/api\/v1\/tags\/?(\?.*)?$/, async (route) => {
      await held
      return route.fallback()
    })
    await page.goto(`/transactions?tag=${id}`)
    await expect(headingOf(page)).toHaveText('Activity')
    await tagFilters(page).click()
    const field = tagField(page)
    await expectWords(field, 'All tags')
    const asks = askedOf(page)
    await openList(field)
    await expect(openLists(page).getByRole('option')).toHaveText(['All tags'])
    await closeList(field)
    await chooseIn(field, { label: 'All tags' })
    expect(asks).toEqual([])
    await expect(page).toHaveURL(new RegExp(`tag=${id}`))
    release()
    await expect.poll(async () => (await rowWords(field)).length).toBeGreaterThan(1)
    await expectWords(field, shown)
    await expect(field).toHaveAccessibleName('Filter by tag')
  })

for (const list of LISTS)
  test(`names: ${list.name}`, async ({ page }) => {
    const field = await show(page, list)
    const isTag = list.in === 'filters'
    /** No rule of axe is broken, not even a lesser one, by the field or its open list. */
    const clean = async (): Promise<void> => {
      await field.evaluate((el) => el.setAttribute('data-checked', ''))
      const scan = new AxeBuilder({ page }).include('[data-checked]')
      if ((await openLists(page).count()) > 0) scan.include('[data-select-list]')
      expect((await scan.analyze()).violations.map(({ id, nodes }) => [id, ...nodes.map((node) => node.html)])).toEqual([])
    }
    const isNamed = async (): Promise<void> => {
      await expect(field).toHaveAccessibleName(isTag ? list.called : `${list.called} ${await wordsOf(field)}`)
      if (isTag) await expect(field).toHaveAccessibleDescription(await wordsOf(field))
      await expect(page.getByLabel(list.called, { exact: true }).and(page.locator(FIELD))).toHaveCount(1)
    }
    await isNamed()
    await clean()
    // A locked one takes neither a press nor the keys.
    if (await field.isDisabled()) return
    if (list.label !== null) {
      await field.evaluate((el) => (el as HTMLElement).blur())
      await field.locator('xpath=..').getByText(list.label, { exact: true }).filter({ visible: true }).last().click()
      await isFocused(field)
      await expect(openLists(page)).toHaveCount(0)
    }
    await openList(field)
    await expect(openLists(page)).toHaveAccessibleName(list.called)
    await expect(page.getByRole('dialog', { name: list.called }), 'it is no window').toHaveCount(0)
    await clean()
    await closeList(field)
    await chooseIn(field, list.other)
    await isNamed()
  })

/** Counts, from now on, the picks the fields report: each says `change` once for a pick. */
async function countPicks(page: Page): Promise<() => Promise<number>> {
  await page.evaluate(() => {
    const seen = window as unknown as { picks: number }
    seen.picks = 0
    document.addEventListener('change', (event) => void ((event.target as Element).matches('[data-select]') && (seen.picks += 1)), true)
  })
  return () => page.evaluate(() => (window as unknown as { picks: number }).picks)
}

for (const list of AT_ONCE)
  test(`lists that act at once: ${list.name}`, async ({ page }, info) => {
    const field = await show(page, list)
    await page.waitForLoadState('networkidle')
    const [first, visits] = [await valueOf(field), await page.evaluate(() => window.history.length)]
    const asks = askedOf(page)
    const picks = await countPicks(page)
    await field.scrollIntoViewIfNeeded()
    await openList(field)
    await pressOn(page, await rowOf(field, first))
    await expectClosed(field)
    expect(await picks(), 'the chosen row is no pick').toBe(0)
    expect(asks, 'and asks for nothing').toEqual([])
    expect(await page.evaluate(() => window.history.length)).toBe(visits)
    await endDoublePress(page)
    await openList(field)
    await pressOn(page, await rowOf(field, list.other))
    await expectClosed(field)
    await isFocused(field)
    await expect.poll(() => valueOf(field)).not.toBe(first)
    expect(await picks(), 'one pick').toBe(1)
    const visitsNow = await page.evaluate(() => window.history.length)
    if (list.in === 'filters') await closeTagFilter(page)
    // The page has shown what the pick asks for before the requests are looked at.
    const expected = readBaseline().pages[list.name][info.project.name]
    await expect.poll(() => wordsOn(page)).toEqual(expected.words)
    await expect.poll(() => [...asks].sort(), 'each thing asked for as often as it was').toEqual(expected.asks)
    expect(visitsNow, 'one page more at most').toBeLessThanOrEqual(visits + 1)
    expect(await picks(), 'still one pick').toBe(1)
  })

// ─── The lists of the forms ─────────────────────────────────────────────────────────────────────

test('lists that act at once: the role of a person', async ({ page }) => {
  const form = await openShare(page)
  const field = form.getByTestId('share-row-role')
  let role = 'editor'
  let status = 422
  const sent: unknown[] = []
  await page.route(/\/api\/v1\/accounts\/11\/shares$/, (route) =>
    route.fulfill({ json: { account_id: 11, owner: { user_id: household.user.id, display_name: 'Mara S.', role: 'owner' }, shares: [{ id: 311, account_id: 11, user_id: 2, display_name: 'Jun R.', role, created_at: '2026-02-01T09:00:00Z' }] } }),
  )
  await page.route(/\/api\/v1\/accounts\/11\/shares\/311$/, (route) => {
    sent.push(route.request().postDataJSON())
    if (status === 200) role = 'viewer'
    return route.fulfill({ status, json: status === 200 ? {} : { detail: 'Made-up refusal of the role' } })
  })
  const question = page.getByTestId('confirm-dialog-confirm')
  const cancel = page.getByTestId('confirm-dialog-cancel')
  const picks = await countPicks(page)
  await chooseIn(field, 'viewer')
  await expect(question).toBeVisible()
  expect(await picks(), 'one pick').toBe(1)
  await expectValue(field, 'editor', 'while the question is open')
  await endDoublePress(page)
  await cancel.click()
  await expect(question).toHaveCount(0)
  await expectValue(field, 'editor', 'after Cancel')
  await isFocused(field)
  expect(sent).toEqual([])

  await chooseIn(field, 'viewer')
  await question.click()
  await expect(page.getByText('Made-up refusal of the role')).toBeVisible()
  await expectValue(field, 'editor', 'after a refusal')
  await endDoublePress(page)
  await cancel.click()
  await expectValue(field, 'editor')

  status = 200
  await chooseIn(field, 'viewer')
  await endDoublePress(page)
  await question.click()
  await expectValue(field, 'viewer', 'after the yes')
  await expectWords(field, 'Viewer')
  expect(sent).toEqual([{ role: 'viewer' }, { role: 'viewer' }])
  expect(await picks(), 'one pick each time').toBe(3)
})

/** A field has its message, says so, and has the focus. */
const isRefused = async (field: Locator, describedBy: string, message: Locator): Promise<void> => {
  await expect(message).toBeVisible()
  await expect(field).toHaveAttribute('aria-invalid', 'true')
  await expect(field).toHaveAttribute('aria-describedby', new RegExp(describedBy))
  await isFocused(field)
}
const isCleared = async (field: Locator, describedBy: string, message: Locator): Promise<void> => {
  await expect(message).toHaveCount(0)
  await expect(field).not.toHaveAttribute('aria-invalid')
  expect((await field.getAttribute('aria-describedby')) ?? '').not.toContain(describedBy)
}

test('errors: a refused day in the recurring form', async ({ page }) => {
  const form = await openRecurring(page)
  const field = form.locator('[data-field="day"]')
  await chooseIn(field, 'last_weekday')
  // A date that the choice of day doesn't fit.
  await form.locator('[data-field="next_occurrence"]').fill('2026-03-12T10:00')
  await form.getByRole('button', { name: 'Save recurring entry', exact: true }).click()
  const message = form.getByTestId('field-error-day')
  await isRefused(field, 'recurring-day-error', message)
  await chooseIn(field, 'same_as_date')
  await isCleared(field, 'recurring-day-error', message)
})

test('errors: a refused cadence in Repeat', async ({ page }) => {
  const form = await openRepeat(page)
  await page.route(/\/api\/v1\/transactions\/repeating$/, (route) =>
    route.fulfill({ status: 422, json: { detail: [{ loc: ['body', 'repeat', 'cadence'], msg: 'Made-up refusal of the cadence', type: 'value_error' }] } }),
  )
  await saveButton(form).click()
  const field = form.locator('[data-field="cadence"]')
  const message = form.getByTestId('repeat-error-cadence')
  await isRefused(field, 'repeat-cadence-error', message)
  await expect(message).toHaveText('Made-up refusal of the cadence')
  await chooseIn(field, 'weekly')
  await isCleared(field, 'repeat-cadence-error', message)
})

test('errors: a refused currency of a savings goal', async ({ page }) => {
  const form = await openGoal(page)
  await page.route(/\/api\/v1\/allocations\/?$/, (route) =>
    route.request().method() === 'POST'
      ? route.fulfill({ status: 422, json: { detail: [{ loc: ['body', 'currency'], msg: 'Made-up refusal of the currency', type: 'value_error' }] } })
      : route.fallback(),
  )
  const field = form.locator('#allocation-currency')
  await chooseIn(field, 'USD')
  await form.getByRole('button', { name: 'Create savings goal', exact: true }).click()
  await expect(form.getByText('Made-up refusal of the currency')).toBeVisible()
  await isFocused(field)
  await expectValue(field, 'USD')
  await chooseIn(field, 'EUR')
  await expect(form.getByText('Made-up refusal of the currency')).toHaveCount(0)
})

/** The row that has the focus in the open list. */
const rowFocused = (page: Page): Promise<string> => page.evaluate(() => document.querySelector('[role="option"]:focus')?.getAttribute('data-value') ?? '')
/** Goes down and up the whole list by the arrows, and says which rows had the focus. */
async function walk(page: Page, field: Locator): Promise<string[]> {
  await openList(field)
  const seen = new Set<string>()
  const count = await openLists(page).getByRole('option').count()
  for (const key of ['ArrowDown', 'ArrowUp'])
    for (let at = 0; at < count; at += 1) {
      seen.add(await rowFocused(page))
      await page.keyboard.press(key)
    }
  for (const key of ['Home', 'End']) {
    await page.keyboard.press(key)
    seen.add(await rowFocused(page))
  }
  await closeList(field)
  return [...seen].sort()
}

for (const [name, can] of [['occurrence in Mark paid', ['2026-02-10', '2026-04-10']], ['occurrence in Mark paid, one to choose', ['2026-04-20']]] as const)
  test(`what can't be chosen: ${name}`, async ({ page }) => {
    const field = await listNamed(name).open(page)
    const off = (await rowsOf(field)).filter((row) => row.disabled)
    expect(off.length).toBeGreaterThan(0)
    const before = await valueOf(field)
    const seen = await walk(page, field)
    expect(seen.filter((value) => value !== '')).toEqual(expect.arrayContaining([...can].slice(-1)))
    expect(seen, 'no row that is off').not.toContain('')
    await openList(field)
    await openLists(page).getByRole('option', { name: off.at(-1)!.words, exact: true }).click({ force: true })
    await expect(openLists(page), 'a press on it does nothing').toBeVisible()
    await closeList(field)
    await expectValue(field, before)
  })

/** A locked field doesn't open, by a press or by the keys. */
async function isLocked(page: Page, field: Locator, value: string): Promise<void> {
  await expect(field).toBeDisabled()
  await field.scrollIntoViewIfNeeded()
  await field.click({ force: true })
  await field.evaluate((el: HTMLElement) => el.focus())
  await page.keyboard.press('ArrowDown')
  await expect(openLists(page)).toHaveCount(0)
  await expectValue(field, value)
}

test("what can't be chosen: the day of a Repeat", async ({ page }) => {
  const form = await openRepeat(page)
  await chooseIn(form.locator('[data-field="cadence"]'), 'weekly')
  const field = form.getByTestId('weekday-select')
  await isLocked(page, field, await valueOf(field))
})

test("what can't be chosen: the currency of a transfer to a loan", async ({ page }) => {
  await openPage(page, '/allocations', 'Plans', withLoan(LISTED))
  await page.getByRole('button', { name: 'Add recurring entry', exact: true }).click()
  const form = page.locator('.modal-backdrop').last()
  await chooseAccount(form, 'account_id', 'BPI Payroll')
  await chooseAccount(form, 'transfer_to_account_id', housingLoan.name)
  await isLocked(page, fieldAfter(form, 'Currency'), 'PHP')
})

test("what can't be chosen: the settlement of a foreign entry, with its reason", async ({ page }) => {
  const form = await openRecurring(page)
  await chooseIn(fieldAfter(form, 'Currency'), 'USD')
  const field = form.getByTestId('recurring-settlement')
  await isLocked(page, field, 'manual')
  const reason = form.getByTestId('recurring-settlement-help')
  await expect(reason).toBeVisible()
  await expect(reason, 'why it is locked').not.toContainText('Autopay posts each payment')
})

test("what can't be chosen: the type of a loan", async ({ page }) => {
  await openPage(page, '/accounts', 'Accounts', withLoan(household))
  await openFromList(page, housingLoan.name)
  await chooseAction(page, 'Edit account')
  const form = page.getByRole('dialog').last()
  await isLocked(page, form.locator('#account-form-type'), 'loan')
  await expect(form.getByText('A loan account keeps its type.')).toBeVisible()
})

// Rows that are on their way, didn't come or don't have the value the form holds.
type Rows = 'held' | 'failed' | 'lacking'
/** Holds, refuses or leaves alone the request for some rows. */
async function rowsAre(page: Page, rows: Rows, address: RegExp): Promise<() => void> {
  let release = (): void => undefined
  const held = new Promise<void>((resolve) => (release = resolve))
  if (rows !== 'lacking')
    await page.route(address, async (route) => {
      if (route.request().method() !== 'GET') return route.fallback()
      if (rows === 'failed') return route.fulfill({ status: 500, json: { detail: 'Made-up failure' } })
      await held
      return route.fallback()
    })
  return release
}

interface Missing {
  name: string
  address: RegExp
  /** A value some row holds, and that row's words. */
  value: string
  words: string
  open: (page: Page, value: string, before: () => Promise<() => void>) => Promise<{ field: Locator; save: () => Promise<void>; sent: (body: unknown) => void; release: () => void }>
}

const recurringWith = (key: 'category_id' | 'allocation_id', label: string): Missing['open'] => async (page, value, before) => {
  await payServer(page, { debts: [], held: [], entries: [{ entry: entryOf('Water', 700, '2026-03-20', { [key]: Number(value) }), days: [{ day: '2026-03-20' }] }] })
  const release = await before()
  await page.goto(DUE_URL)
  await editEntry(page, 'Water')
  const form = page.locator('.modal-backdrop').last()
  return {
    field: fieldAfter(form, label),
    release,
    save: async () => {
      await form.locator('[data-field="amount"]').fill('750')
      await form.getByRole('button', { name: 'Update recurring entry', exact: true }).click()
    },
    sent: (body) => expect(body).toMatchObject({ amount: 750, [key]: Number(value) }),
  }
}

const CARD = household.accounts.find((account) => account.account_type === 'credit')!
const MISSING: readonly Missing[] = [
  { name: 'category', address: /\/api\/v1\/categories\/?(\?.*)?$/, value: String(household.categories.find((one) => one.is_expense)!.id), words: household.categories.find((one) => one.is_expense)!.name, open: recurringWith('category_id', 'Category') },
  { name: 'linked budget', address: /\/api\/v1\/allocations\/?(\?.*)?$/, value: String(household.allocations.find((one) => one.allocation_type === 'budget')!.id), words: household.allocations.find((one) => one.allocation_type === 'budget')!.name, open: recurringWith('allocation_id', 'Link to budget (optional)') },
  {
    name: 'minimum due rule',
    address: /\/api\/v1\/accounts\/minimum-due-presets$/,
    value: minimumDuePreset.key,
    words: minimumDuePreset.label,
    open: async (page, value, before) => {
      const rule = { ...minimumDuePreset.rule, preset: value as typeof minimumDuePreset.rule.preset }
      const accounts = household.accounts.map((one) => (one.id === CARD.id ? { ...one, minimum_due_rule: rule } : one))
      await openPage(page, '/accounts', 'Accounts', { ...household, accounts })
      const release = await before()
      await openFromList(page, CARD.name)
      await chooseAction(page, 'Edit account')
      const form = page.getByRole('dialog').last()
      await form.getByRole('button', { name: 'Show details' }).click()
      return {
        field: form.locator('#minimum-due-preset'),
        release,
        save: async () => {
          await form.getByPlaceholder('Enter account name').fill('Renamed card')
          await form.getByRole('button', { name: 'Update account', exact: true }).click()
        },
        // An unchanged rule isn't sent, or is sent as it was.
        sent: (body) => {
          expect(body).toMatchObject({ name: 'Renamed card' })
          const sentRule = (body as { minimum_due_rule?: unknown }).minimum_due_rule
          if (sentRule !== undefined) expect(sentRule).toMatchObject({ preset: value })
        },
      }
    },
  },
]

for (const missing of MISSING)
  for (const rows of ['held', 'failed', 'lacking'] as const)
    test(`not in the list: ${missing.name}, ${rows}`, async ({ page }) => {
      const value = rows === 'lacking' ? (missing.name === 'minimum due rule' ? 'metrobank' : '999') : missing.value
      const sent: unknown[] = []
      page.on('request', (request) => void (request.method() === 'PUT' && sent.push(request.postDataJSON())))
      const opened = await missing.open(page, value, () => rowsAre(page, rows, missing.address))
      const words = rows === 'held' ? 'Loading…' : 'Not in this list'
      await expectWords(opened.field, words)
      await expectValue(opened.field, value)
      expect((await rowsOf(opened.field)).filter((row) => row.checked), 'no row is checked').toEqual([])
      if (rows === 'held') {
        opened.release()
        await expectWords(opened.field, missing.words)
        return
      }
      await opened.save()
      await expect.poll(() => sent.length).toBeGreaterThan(0)
      opened.sent(sent[0])
    })

for (const missing of MISSING)
  test(`not in the list: ${missing.name}, held and saved`, async ({ page }) => {
    const sent: unknown[] = []
    page.on('request', (request) => void (request.method() === 'PUT' && sent.push(request.postDataJSON())))
    const opened = await missing.open(page, missing.value, () => rowsAre(page, 'held', missing.address))
    await expectWords(opened.field, 'Loading…')
    await opened.save()
    await expect.poll(() => sent.length).toBeGreaterThan(0)
    opened.sent(sent[0])
    opened.release()
  })

const RIDE = household.transactions.find((t) => t.view !== 'limited' && t.description === 'Grab to Makati')!
const LINK = household.entries.find((e) => e.view === 'full' && e.entry_type === 'expense') as FullBudgetEntry
const NO_ENTRIES = 'No recurring entries of this type yet.'
const RIDE_CATEGORY = 25
/** The reads of the recurring entries there are. */
const ENTRIES = /\/api\/v1\/budget-entries\/?(\?.*)?$/

/**
 * A spending that is linked to `linked`, open to be changed. Every page waits for the first read of the entries before a
 * row can be opened, so `held` is the second one: the page kept rows without the linked entry and is reading them again.
 * `of the type` leaves no entry that could be linked to a spending.
 */
async function openLinked(page: Page, rows: Rows | 'none of the type' | 'held, none of the type', linked: number): Promise<{ form: Locator; field: Locator; sent: unknown[]; release: () => void }> {
  const transactions = household.transactions.map((t) => (t.id === RIDE.id ? { ...t, budget_entry_id: linked } : t))
  const entries = rows.endsWith('none of the type')
    ? household.entries.filter((e) => e.entry_type !== 'expense')
    : rows === 'held' ? household.entries.filter((e) => e.id !== linked) : household.entries
  await openPage(page, '/transactions', 'Activity', { ...household, transactions, entries })
  const row = transactions.find((t) => t.id === RIDE.id)!
  await addRoutes(page, [apiRoute('GET', `/transactions/${RIDE.id}`, row), apiRoute('PUT', `/transactions/${RIDE.id}`, row)])
  const sent: unknown[] = []
  page.on('request', (request) => void (request.method() === 'PUT' && sent.push(request.postDataJSON())))
  let release = (): void => undefined
  let form: Locator
  if (rows.startsWith('held')) {
    await page.getByRole('link', { name: 'Accounts', exact: true }).filter({ visible: true }).first().click()
    await page.waitForLoadState('networkidle')
    const held = new Promise<void>((resolve) => (release = resolve))
    await page.route(ENTRIES, async (route) => {
      await held
      return route.fulfill({ json: { items: household.entries, total: household.entries.length, page: 1, page_size: 200, has_more: false } })
    })
    await page.getByRole('link', { name: 'Activity', exact: true }).filter({ visible: true }).first().click()
    await page.locator(`[data-transaction-id="${RIDE.id}"]`).getByTestId('row-open').first().click()
    await page.getByTestId('transaction-details-overlay').getByRole('button', { name: /^Edit/ }).first().click()
    form = entryPanel(page)
  } else {
    release = await rowsAre(page, rows === 'failed' ? 'failed' : 'lacking', ENTRIES)
    form = await openEdit(page, RIDE.id)
  }
  await openMore(form)
  return { form, field: form.locator('#transaction-budget-entry'), sent, release }
}

for (const rows of ['held', 'held, none of the type', 'failed', 'lacking', 'none of the type'] as const) {
  const linked = rows === 'lacking' ? 999 : LINK.id
  const words = rows.startsWith('held') ? 'Loading…' : 'Not in this list'
  test(`not in the list: recurring entry of an entry, ${rows}`, async ({ page }) => {
    const { form, field, sent, release } = await openLinked(page, rows, linked)
    await expectWords(field, words)
    await expectValue(field, String(linked))
    const offered = await rowsOf(field)
    expect(offered.filter((row) => row.checked), 'no row is checked').toEqual([])
    expect(offered[0].words).toBe('None')
    await expect(form.getByText(NO_ENTRIES)).toHaveCount(0)
    await form.locator('#transaction-description').fill('Grab home')
    await saveButton(form).click()
    await expect.poll(() => sent.length).toBeGreaterThan(0)
    expect(sent[0]).toMatchObject({ description: 'Grab home', budget_entry_id: linked })
    release()
  })

  test(`not in the list: recurring entry of an entry, ${rows}, and then None`, async ({ page }) => {
    const { form, field, sent, release } = await openLinked(page, rows, linked)
    await expectWords(field, words)
    await chooseIn(field, { label: 'None' })
    await expectWords(field, 'None')
    await saveButton(form).click()
    await expect.poll(() => sent.length).toBeGreaterThan(0)
    // A key left out would keep the link (STU-1030).
    expect(sent[0]).toHaveProperty('budget_entry_id', null)
    release()
  })
}

test('not in the list: recurring entry of an entry, held until it comes', async ({ page }) => {
  const { field, release } = await openLinked(page, 'held', LINK.id)
  await expectWords(field, 'Loading…')
  release()
  await expect.poll(() => wordsOf(field)).toContain(LINK.name)
})

test('not in the list: recurring entry of an entry, none to link and none linked', async ({ page }) => {
  await openPage(page, '/transactions', 'Activity', { ...household, entries: [] })
  await addButton(page).click()
  await openMore(entryPanel(page))
  await expect(entryPanel(page).getByText(NO_ENTRIES)).toBeVisible()
  await expect(entryPanel(page).locator('#transaction-budget-entry')).toHaveCount(0)
})

// ─── Taking a category or a link off an entry (STU-1030) ────────────────────────────────────────

const OUT = household.categories.find((one) => one.id === RIDE_CATEGORY)!
const INCOME_LINK = household.entries.find((e) => e.view === 'full' && e.entry_type === 'income') as FullBudgetEntry
const LINKED: Partial<FullTransaction> = { category_id: RIDE_CATEGORY, budget_entry_id: LINK.id }
/** A move to savings, with a contribution category. */
const SAVED_MOVE: Partial<FullTransaction> = {
  transaction_type: 'transfer',
  category_id: household.categories.find((one) => one.id === 29)!.id,
  transfer_from_account_id: (RIDE as FullTransaction).account_id,
  transfer_to_account_id: household.accounts.find((one) => one.account_type === 'savings')!.id,
}
const STORED_VERSION = '2026-03-11T09:00:00'
const UNLINKED = 'Once saved, this is no longer linked to its recurring entry.'
const UNLINK_WORDS = /^Once saved, this /

/**
 * "Grab to Makati" with `stored` on it, open to be changed, behind a stand-in that keeps what a PUT says as the API
 * does: a null takes a value off and a key left out keeps it. `refuse` answers a PUT in the stand-in's place. `open`
 * takes the form's place of being opened by its address, from the list `lists` as the page first reads them.
 */
async function openOwn(page: Page, stored: Partial<FullTransaction>, { open, lists = household }: { open?: (row: FullTransaction) => Promise<Locator>; lists?: HouseholdData } = {}): Promise<{ form: Locator; sent: Record<string, unknown>[]; row: FullTransaction; refuse: (status: number, detail: unknown) => void }> {
  const row = { ...(RIDE as FullTransaction), category_id: undefined, budget_entry_id: undefined, updated_at: STORED_VERSION, ...stored }
  const transactions = household.transactions.map((t) => (t.id === row.id ? row : t))
  await openPage(page, '/transactions', 'Activity', { ...lists, transactions })
  await addRoutes(page, [apiRoute('GET', `/transactions/${row.id}`, row), apiRoute('PUT', `/transactions/${row.id}`, row), apiRoute('POST', `/transactions/${row.id}/repeat`, { transaction: row, entry: LINK }, 201)])
  const sent: Record<string, unknown>[] = []
  let refusal: { status: number; detail: unknown } | null = null
  await page.route(new RegExp(`/api/v1/transactions/${row.id}(/repeat)?$`), async (route) => {
    const request = route.request()
    if (request.method() === 'GET') return route.fallback()
    const body = request.postDataJSON() as Record<string, unknown>
    sent.push(body)
    if (refusal) return route.fulfill({ status: refusal.status, json: { detail: refusal.detail } })
    if (request.method() !== 'PUT') return route.fallback()
    const kept = row as unknown as Record<string, unknown>
    for (const [key, value] of Object.entries(body)) {
      if (key === 'expected_updated_at') continue
      if (value === null) delete kept[key]
      else kept[key] = value
    }
    return route.fulfill({ json: row })
  })
  const form = open ? await open(row) : await openEdit(page, row.id)
  return { form, sent, row, refuse: (status, detail) => void (refusal = { status, detail }) }
}

const categoryField = (form: Locator): Locator => form.locator('[data-field="category_id"]')
const linkField = (form: Locator): Locator => form.locator('#transaction-budget-entry')
const categoryShown = (form: Locator): Locator => categoryField(form).locator('[data-picker-value]')
async function pickCategory(form: Locator, name: string): Promise<void> {
  await categoryField(form).getByRole('button', { name: /^Change/ }).click()
  await categoryField(form).getByRole('button', { name, exact: true }).last().click()
}
const typeOf = (form: Locator, name: 'Expense' | 'Income' | 'Transfer'): Locator => form.getByRole('button', { name, exact: true })
async function savedBody(form: Locator, sent: Record<string, unknown>[]): Promise<Record<string, unknown>> {
  await saveButton(form).click()
  await expect.poll(() => sent.length).toBe(1)
  await expect(form).toHaveCount(0)
  return sent[0]
}

for (const [kind, stored, none, shown] of [
  ['an expense', { category_id: RIDE_CATEGORY }, 'Uncategorized', 'Uncategorized'],
  ['a transfer', SAVED_MOVE, 'None', 'Transfer'],
] as const)
  test(`an edit removes the category of ${kind}`, async ({ page }) => {
    const { form, sent, row } = await openOwn(page, stored)
    await pickCategory(form, none)
    expect(await savedBody(form, sent)).toHaveProperty('category_id', null)
    await expect(page.locator(`[data-transaction-id="${row.id}"]`)).toContainText(shown)
    const again = await openEdit(page, row.id)
    await expect(categoryShown(again)).toHaveText(none)
  })

test('an edit removes the linked recurring entry', async ({ page }) => {
  const { form, sent, row } = await openOwn(page, LINKED)
  await openMore(form)
  await expectValue(linkField(form), String(LINK.id))
  await chooseIn(linkField(form), { label: 'None' })
  const body = await savedBody(form, sent)
  expect(body).toHaveProperty('budget_entry_id', null)
  expect(body, 'the category stays').toHaveProperty('category_id', RIDE_CATEGORY)
  const again = await openEdit(page, row.id)
  await openMore(again)
  await expectWords(linkField(again), 'None')
})

for (const [kind, stored, line] of [
  ['an expense', LINKED, `Once saved, this no longer counts as a payment for ${LINK.name}.`],
  ['an income', { transaction_type: 'credit', category_id: 21, budget_entry_id: INCOME_LINK.id }, `Once saved, this no longer counts as income from ${INCOME_LINK.name}.`],
  ['an entry that is not in the list', { budget_entry_id: 999 }, UNLINKED],
] as const)
  test(`taking the link off says what it does: ${kind}`, async ({ page }) => {
    const { form } = await openOwn(page, stored)
    await openMore(form)
    const field = linkField(form)
    await expect(form.getByText(UNLINK_WORDS)).toHaveCount(0)
    await chooseIn(field, { label: 'None' })
    await expect(form.getByText(UNLINK_WORDS)).toHaveText(line)
    await expect(field).toHaveAccessibleDescription(line)
    const [above, under] = [await field.boundingBox(), await form.getByText(UNLINK_WORDS).boundingBox()]
    expect(under!.y, 'under the field').toBeGreaterThanOrEqual(above!.y + above!.height)
    // An entry that is picked again, the stored one or another, takes the line away.
    await chooseIn(field, { index: 1 })
    await expect(form.getByText(UNLINK_WORDS)).toHaveCount(0)
    await expect(field).not.toHaveAccessibleDescription(line)
  })

/**
 * Opens a row's form while the lists at `reads` have failed, or are held: the page has kept rows of them, is reading
 * them again, and `release` answers with every row. `missing` is the rows as they are.
 */
function openWith(page: Page, rows: 'missing' | 'loading' | 'failed', reads: readonly (readonly [RegExp, unknown])[]): { open: (row: FullTransaction) => Promise<Locator>; release: () => void } {
  let release = (): void => undefined
  const open = async (row: FullTransaction): Promise<Locator> => {
    if (rows === 'failed') for (const [address] of reads) await rowsAre(page, 'failed', address)
    if (rows !== 'loading') return openEdit(page, row.id)
    await page.getByRole('link', { name: 'Accounts', exact: true }).filter({ visible: true }).first().click()
    await page.waitForLoadState('networkidle')
    const held = new Promise<void>((resolve) => (release = resolve))
    for (const [address, json] of reads)
      await page.route(address, async (route) => {
        await held
        return route.fulfill({ json })
      })
    await page.getByRole('link', { name: 'Activity', exact: true }).filter({ visible: true }).first().click()
    await page.locator(`[data-transaction-id="${row.id}"]`).getByTestId('row-open').first().click()
    await page.getByTestId('transaction-details-overlay').getByRole('button', { name: /^Edit/ }).first().click()
    return entryPanel(page)
  }
  return { open, release: () => release() }
}

for (const rows of ['missing', 'loading', 'failed'] as const)
  test(`an untouched transaction category keeps its stored ID, ${rows}`, async ({ page }) => {
    const id = rows === 'missing' ? 999 : RIDE_CATEGORY
    const lists = rows === 'loading' ? { ...household, categories: household.categories.filter((one) => one.id !== id) } : household
    const { open, release } = openWith(page, rows, [[CATEGORIES, household.categories]])
    const { form, sent } = await openOwn(page, { category_id: id }, { open, lists })
    await expect(categoryShown(form)).not.toHaveText(rows === 'missing' ? 'Uncategorized' : OUT.name)
    await form.locator('#transaction-description').fill('Grab home')
    expect(await savedBody(form, sent)).toMatchObject({ description: 'Grab home', category_id: id })
    release()
  })

test('nothing to remove sends no null', async ({ page }) => {
  const { form, sent } = await openOwn(page, {})
  await form.locator('#transaction-description').fill('Grab home')
  const edit = await savedBody(form, sent)
  expect(edit).not.toHaveProperty('category_id')
  expect(edit).not.toHaveProperty('budget_entry_id')

  const made: Record<string, unknown>[] = []
  page.on('request', (request) => void (request.method() === 'POST' && request.url().includes('/transactions') && made.push(request.postDataJSON())))
  await addRoutes(page, [apiRoute('POST', '/transactions/', RIDE, 201)])
  await addButton(page).click()
  const added = entryPanel(page)
  await added.locator('#transaction-amount').fill('120')
  await added.locator('#transaction-description').fill('Fare')
  await chooseAccount(added, 'account_id', 'GCash')
  await saveButton(added).click()
  await expect.poll(() => made.length).toBe(1)
  expect(made[0]).not.toHaveProperty('category_id')
  expect(made[0]).not.toHaveProperty('budget_entry_id')
})

test('a type change removes what no longer fits', async ({ page }) => {
  const income = await openOwn(page, LINKED)
  await typeOf(income.form, 'Income').click()
  expect(await savedBody(income.form, income.sent)).toMatchObject({ transaction_type: 'credit', category_id: null, budget_entry_id: null })

  const move = await openOwn(page, LINKED)
  await typeOf(move.form, 'Transfer').click()
  await chooseAccount(move.form, 'transfer_to_account_id', 'Metrobank Savings')
  const body = await savedBody(move.form, move.sent)
  expect(body).toMatchObject({ transaction_type: 'transfer', category_id: null })
  expect(body).not.toHaveProperty('budget_entry_id')
})

test('changing back to the original type keeps the category and recurring entry cleared', async ({ page }) => {
  const { form, sent } = await openOwn(page, LINKED)
  await typeOf(form, 'Income').click()
  await typeOf(form, 'Expense').click()
  await expect(categoryShown(form)).toHaveText('Uncategorized')
  await openMore(form)
  await expectWords(linkField(form), 'None')
  expect(await savedBody(form, sent)).toMatchObject({ transaction_type: 'debit', category_id: null, budget_entry_id: null })
})

for (const rows of ['missing', 'loading', 'failed'] as const)
  test(`pressing the selected type keeps the stored category and recurring entry, ${rows}`, async ({ page }) => {
    const [category, entry] = rows === 'missing' ? [999, 999] : [RIDE_CATEGORY, LINK.id]
    const lists = rows === 'loading'
      ? { ...household, categories: household.categories.filter((one) => one.id !== category), entries: household.entries.filter((one) => one.id !== entry) }
      : household
    const entries = { items: household.entries, total: household.entries.length, page: 1, page_size: 200, has_more: false }
    const { open, release } = openWith(page, rows, [[CATEGORIES, household.categories], [ENTRIES, entries]])
    const { form, sent } = await openOwn(page, { category_id: category, budget_entry_id: entry }, { open, lists })
    await openMore(form)
    await expectWords(linkField(form), rows === 'loading' ? 'Loading…' : 'Not in this list')
    await typeOf(form, 'Expense').click()
    await expect(typeOf(form, 'Expense')).toHaveAttribute('aria-pressed', 'true')
    await expectValue(linkField(form), String(entry))
    await expect(form.getByText(UNLINK_WORDS)).toHaveCount(0)
    expect(await savedBody(form, sent)).toMatchObject({ category_id: category, budget_entry_id: entry })
    release()
  })

test('repeat with the category removed', async ({ page }) => {
  const { form, sent } = await openOwn(page, { category_id: RIDE_CATEGORY })
  await pickCategory(form, 'Uncategorized')
  await openMore(form)
  await form.getByTestId('repeat-toggle').check()
  const asked: string[] = []
  page.on('request', (request) => void (request.method() !== 'GET' && asked.push(`${request.method()} ${new URL(request.url()).pathname}`)))
  await saveButton(form).click()
  await expect.poll(() => sent.length).toBe(1)
  expect(asked).toEqual([`POST /api/v1/transactions/${RIDE.id}/repeat`])
  expect(sent[0]).not.toHaveProperty('budget_entry_id')
  const transaction = sent[0].transaction as Record<string, unknown>
  expect(transaction).toHaveProperty('category_id', null)
  expect(transaction).not.toHaveProperty('budget_entry_id')
})

test('removing a link is refused: the entry changed', async ({ page }) => {
  const { form, sent, row, refuse } = await openOwn(page, LINKED)
  await openMore(form)
  await chooseIn(linkField(form), { label: 'None' })
  refuse(409, { code: 'stale_copy', message: 'This transaction changed since you opened it; reload it and try again' })
  await saveButton(form).click()
  // As any change made from an outdated copy (STU-973): the form goes, and the toast keeps what was chosen.
  const toast = page.locator('[data-testid="save-toast"][data-state="failed"]')
  await expect(toast).toContainText('This entry changed after you opened it.')
  await expect(toast.getByRole('button')).toHaveText(['Load the latest', 'Save mine anyway', 'Discard'])
  await expect(form).toHaveCount(0)
  expect(sent).toHaveLength(1)
  expect(sent[0]).toMatchObject({ budget_entry_id: null, expected_updated_at: STORED_VERSION })
  expect(row.budget_entry_id, 'the link stays').toBe(LINK.id)
  await toast.getByRole('button', { name: 'Load the latest' }).click()
  const latest = entryPanel(page)
  await openMore(latest)
  await expectValue(linkField(latest), String(LINK.id))
})

test('removing a link is refused: access was lost', async ({ page }) => {
  const { form, sent, row, refuse } = await openOwn(page, LINKED)
  await openMore(form)
  await chooseIn(linkField(form), { label: 'None' })
  refuse(404, 'Transaction not found')
  await saveButton(form).click()
  await expect(form.getByTestId('transaction-form-error')).toHaveText('Transaction not found')
  await expectWords(linkField(form), 'None')
  await expect(form.getByText(UNLINK_WORDS)).toHaveText(`Once saved, this no longer counts as a payment for ${LINK.name}.`)
  expect(sent).toHaveLength(1)
  expect(sent[0]).toHaveProperty('budget_entry_id', null)
  expect(row.budget_entry_id, 'the link stays').toBe(LINK.id)
})

// Rows the page has kept, read again: a value that only the new read holds is on its way, not missing.
const CATEGORIES = /\/api\/v1\/categories\/?(\?.*)?$/
const KEPT = household.categories.find((one) => one.is_expense)!
for (const [value, fails] of [['the new one', false], ['the new one', true], ['a kept one', false]] as const)
  test(`not in the list: category, ${value} while the kept rows are read again${fails ? ', and the read fails' : ''}`, async ({ page }) => {
    const id = value === 'a kept one' ? KEPT.id : 999
    await payServer(page, { debts: [], held: [], entries: [{ entry: entryOf('Water', 700, '2026-03-20', { category_id: id }), days: [{ day: '2026-03-20' }] }] })
    await page.goto(DUE_URL)
    await page.waitForLoadState('networkidle')
    await page.getByRole('link', { name: 'Activity', exact: true }).filter({ visible: true }).first().click()
    await page.waitForLoadState('networkidle')
    let release = (): void => undefined
    const held = new Promise<void>((resolve) => (release = resolve))
    await page.route(CATEGORIES, async (route) => {
      await held
      return fails ? route.fulfill({ status: 500, json: { detail: 'Made-up failure' } }) : route.fulfill({ json: [...household.categories, { ...KEPT, id: 999, name: 'Added elsewhere' }] })
    })
    await page.getByRole('link', { name: 'Plans', exact: true }).filter({ visible: true }).first().click()
    await page.getByRole('button', { name: 'Recurring', exact: true }).click()
    await editEntry(page, 'Water')
    const field = fieldAfter(page.locator('.modal-backdrop').last(), 'Category')
    await expectWords(field, value === 'a kept one' ? KEPT.name : 'Loading…')
    release()
    await expectWords(field, value === 'a kept one' ? KEPT.name : fails ? 'Not in this list' : 'Added elsewhere')
  })

for (const fails of [false, true])
  test(`not in the list: linked budget, on the next page that is on its way${fails ? ', and the read fails' : ''}`, async ({ page }) => {
    await payServer(page, { debts: [], held: [], entries: [{ entry: entryOf('Water', 700, '2026-03-20', { allocation_id: 715 }), days: [{ day: '2026-03-20' }] }] })
    const envelopes = await mockEnvelopes(page)
    let release = (): void => undefined
    const held = new Promise<void>((resolve) => (release = resolve))
    await page.route(
      (url) => url.pathname === '/api/v1/allocations/' && url.searchParams.get('offset') === '10',
      async (route) => {
        await held
        return fails ? route.fulfill({ status: 500, json: { detail: 'Made-up failure' } }) : route.fallback()
      },
    )
    await page.goto(DUE_URL)
    await page.waitForLoadState('networkidle')
    await page.getByRole('button', { name: 'Budgets', exact: true }).click()
    const second = page.waitForRequest((request) => request.url().includes('offset=10'))
    await page.evaluate(() => window.scrollTo({ top: document.documentElement.scrollHeight, behavior: 'instant' }))
    await second
    await page.getByRole('button', { name: 'Recurring', exact: true }).click()
    await editEntry(page, 'Water')
    const field = fieldAfter(page.locator('.modal-backdrop').last(), 'Link to budget (optional)')
    await expectWords(field, 'Loading…')
    release()
    await expectWords(field, fails ? 'Not in this list' : 'Envelope 16')
    expect(envelopes.asked).toContain('10 from 0')
  })

test('sign-up: a value the browser fills in is shown and sent', async ({ page }) => {
  const form = await openSignUp(page)
  for (const [id, value] of [['firstName', 'Mara'], ['lastName', 'Santos'], ['email', 'mara@example.com'], ['password', 'Made-up-1'], ['confirmPassword', 'Made-up-1']] as const) {
    const box = form.locator(`#${id}`)
    if ((await box.count()) > 0) await box.fill(value)
  }
  const field = form.locator('#defaultCurrency')
  await fillAsBrowser(field, 'JPY')
  await expectValue(field, 'JPY')
  await expectWords(field, (await rowsOf(field)).find((row) => row.value === 'JPY')!.words)
  const sent = page.waitForRequest((request) => request.url().includes('/auth/register'))
  await form.locator('button[type="submit"]').click()
  expect((await sent).postDataJSON()).toMatchObject({ default_currency: 'JPY' })
})

test('a list shows at once', async ({ page }) => {
  await openPage(page, '/allocations', 'Plans', LISTED)
  const field = page.getByTestId('recurring-sort')
  await page.waitForLoadState('networkidle')
  // On a touch screen the library waits for two frames, and none comes here.
  await page.evaluate(() => {
    window.requestAnimationFrame = () => 0
  })
  await pressOn(page, field)
  const row = page.locator('[data-select-list] [role="option"][data-value="amount"]')
  await expect(row).toHaveCount(1)
  const seen = await row.evaluate((el) => {
    const box = el.getBoundingClientRect()
    return { there: el.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2)), opacity: getComputedStyle(el.closest('.select-panel')!).opacity }
  })
  expect(seen).toEqual({ there: true, opacity: '1' })
  await pressAt(page, byFinger() ? 'finger' : 'mouse', await middleOf(row))
  await expectClosed(field)
})

test('a second press where a row was does nothing to what the list covered', async ({ page }) => {
  await recordMotion(page)
  await page.setViewportSize({ width: 360, height: 640 })
  const field = (await openWish(page)).locator('#wishlist-currency')
  const form = page.locator('.modal-backdrop').last()
  const sent = watchWrites(page)
  // The button is put where the row to pick is.
  await openList(field)
  const at = await middleOf(await rowOf(field, 'USD'))
  await form.getByRole('button', { name: 'Add', exact: true }).evaluate((el, { x, y }) => Object.assign(el.style, { position: 'fixed', left: `${x - 40}px`, top: `${y - 22}px`, zIndex: '9' }), at)
  const way = byFinger() ? 'finger' : 'mouse'
  // What is timed from here on isn't over when the second press comes, however long that takes.
  await page.evaluate(() => {
    const now = performance.now.bind(performance)
    performance.now = () => now() + 3_600_000
  })
  await pressAt(page, way, at)
  await pressAt(page, way, at)
  await expectClosed(field)
  await expectValue(field, 'USD')
  await moved(page)
  expect(sent).toEqual([])
  await endDoublePress(page)
  await pressAt(page, way, at)
  await expect.poll(() => sent).toHaveLength(1)
})

/** Home with three currencies, on the narrow screen, while a file is held. */
async function openHome(page: Page): Promise<void> {
  await mockHousehold(page, THREE_ON_HOME)
  await page.goto('/')
  await expect(headingOf(page)).toHaveText('Home', { timeout: 15_000 })
}
/** Holds or refuses the file of the list. */
async function listFile(page: Page): Promise<{ asked: () => number; answer: (fails?: boolean) => void; failed: (times: number) => Promise<void> }> {
  // The build says when a file of its own did not load. A turn of the page's loop later the app has heard it too.
  await page.addInitScript(() => {
    const seen = window as unknown as { refused: number }
    seen.refused = 0
    window.addEventListener('vite:preloadError', () => void setTimeout(() => (seen.refused += 1)))
  })
  let [asked, fails] = [0, false]
  let release = (): void => undefined
  let held = new Promise<void>((resolve) => (release = resolve))
  await page.route(/\/assets\/Select-[^/]+\.js$/, async (route) => {
    asked += 1
    await held
    return fails ? route.abort() : route.fallback()
  })
  return {
    asked: () => asked,
    failed: async (times) => {
      await page.waitForFunction((times) => (window as unknown as { refused: number }).refused >= times, times)
    },
    answer: (failing = false) => {
      fails = failing
      release()
      held = new Promise<void>((resolve) => (release = resolve))
    },
  }
}

for (const key of [false, true])
  test(`home before the list is there: ${key ? 'a key' : 'a press'}`, async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 800 })
    const file = await listFile(page)
    await openHome(page)
    const field = page.getByTestId('currency-select')
    await expect.poll(file.asked, 'asked for once Home is drawn').toBe(1)
    const first = THREE_ON_HOME.snapshot.currencies[0]
    await expectWords(field, first)
    await expect(field).toHaveAccessibleName(`Currency ${first}`)
    const before = await field.boundingBox()
    if (key) {
      await field.focus()
      await page.keyboard.press('ArrowDown')
    } else await pressOn(page, field)
    await expect(openLists(page)).toHaveCount(0)
    file.answer()
    await expect(openLists(page), 'it opens when it comes').toBeVisible()
    await expectWell(page, field)
    expect(await field.boundingBox(), 'the field is where it was').toEqual(before)
    await page.keyboard.press('ArrowDown')
    await page.keyboard.press('Enter')
    await expectClosed(field)
    await isFocused(field)
    await expect.poll(() => valueOf(field)).toBe(THREE_ON_HOME.snapshot.currencies[1])
  })

test('home before the list is there: not pressed', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 800 })
  const file = await listFile(page)
  await openHome(page)
  const field = page.getByTestId('currency-select')
  await expect.poll(file.asked).toBe(1)
  await field.focus()
  file.answer()
  // Its own closed field, which has the hidden select beside it.
  await expect(page.getByTestId('hidden-select-container')).toHaveCount(1)
  await isFocused(field)
  await expect(openLists(page)).toHaveCount(0)
})

for (const [how, change, opens] of [
  ['another width', (page: Page) => page.setViewportSize({ width: 640, height: 800 }), false],
  ['another address', (page: Page) => page.evaluate(() => window.history.pushState(null, '', '/?from=a-link')), false],
  // A keyboard that comes or goes changes only the height.
  ['another height', (page: Page) => page.setViewportSize({ width: 639, height: 600 }), true],
] as const)
  test(`home before the list is there: ${how} after the press`, async ({ page }) => {
    // From 640 there are segments in its place.
    await page.setViewportSize({ width: 639, height: 800 })
    const file = await listFile(page)
    await openHome(page)
    const field = page.getByTestId('currency-select')
    await expect.poll(file.asked).toBe(1)
    await pressOn(page, field)
    await expect(field).toHaveAttribute('aria-busy', 'true')
    await change(page)
    await expect.soft(field).toHaveAttribute('aria-busy', String(opens))
    file.answer()
    await expect(page.getByTestId('hidden-select-container')).toHaveCount(1)
    await expect(openLists(page)).toHaveCount(opens ? 1 : 0)
    if (opens) await closeList(field)
    await expectFree(page)
    // The next press opens it.
    await page.setViewportSize({ width: 639, height: 800 })
    await openList(field)
    await closeList(field)
  })

test('home before the list is there: the file does not load', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 800 })
  const file = await listFile(page)
  await openHome(page)
  const field = page.getByTestId('currency-select')
  await expect.poll(file.asked).toBe(1)
  file.answer(true)
  await file.failed(1)
  for (const times of [2, 3]) {
    const fails = times === 2
    await endDoublePress(page)
    // One press, and only the number of requests is waited for.
    await pressOn(page, field)
    await expect.poll(file.asked, 'that press asks again').toBe(times)
    file.answer(fails)
    if (!fails) continue
    await file.failed(2)
    await expect(page.getByText(/could not be loaded/).first()).toBeVisible()
    await expect(field).toHaveAttribute('aria-busy', 'false')
  }
  await expect(openLists(page)).toBeVisible()
  await closeList(field)
  await isFocused(field)
})

// ─── The suite itself ───────────────────────────────────────────────────────────────────────────

test('choices go through the helper', () => {
  const root = path.dirname(BASELINE)
  const helper = path.join(root, 'support', 'select.ts')
  const under = (dir: string): string[] => fs.readdirSync(dir, { withFileTypes: true }).flatMap((one) => (one.isDirectory() ? under(path.join(dir, one.name)) : [path.join(dir, one.name)]))
  const files = under(root).filter((file) => file.endsWith('.ts'))
  expect(files, 'the helper is one of them').toContain(helper)
  // Split, so that this test isn't one of its own finds.
  const direct = [
    new RegExp(`select${'Option'}\\(`),
    new RegExp(`HTML(Select|Option|OptGroup)${'Element'}`),
    new RegExp(`(locator|querySelector|querySelectorAll|closest|matches)\\(\\s*[\`'"][^\`'"]*(?<![\\w.#-])(select|option|optgroup)(?![\\w-])(?!${'"'}\\])`),
    new RegExp(`evaluateAll?\\([^)]*\\.(options|selectedOptions)\\b`),
  ]
  const found = files
    .filter((file) => file !== helper)
    .flatMap((file) => fs.readFileSync(file, 'utf8').split('\n').flatMap((line, at) => (direct.some((one) => one.test(line)) ? [`${path.relative(root, file)}:${at + 1} ${line.trim()}`] : [])))
  expect(found).toEqual([])
})

test('choices go through the helper: with no new package', () => {
  // What the part is built from was here already, each at one version.
  const root = path.join(path.dirname(BASELINE), '..', '..')
  const manifest = JSON.parse(fs.readFileSync(path.join(root, 'frontend', 'package.json'), 'utf8')) as { dependencies: Record<string, string>; devDependencies: Record<string, string> }
  const named = Object.keys({ ...manifest.dependencies, ...manifest.devDependencies })
  expect(named.filter((name) => /aria|stately|radix|headless|floating|select|popover|downshift|cmdk|shadcn/i.test(name)).sort()).toEqual(['react-aria-components'])
  expect(manifest.dependencies['react-aria-components']).toMatch(/^\d+\.\d+\.\d+$/)
  const lock = fs.readFileSync(path.join(root, 'pnpm-lock.yaml'), 'utf8')
  for (const name of ['react-aria-components', 'react-aria', 'react-stately']) expect(new Set(lock.match(new RegExp(`^  ${name}@[\\d.]+`, 'gm'))).size, name).toBe(1)
})

// ─── STU-1031: the side a list opens on ─────────────────────────────────────────────────────────

/**
 * Where an open list, its field and what stays at the foot of the screen are, and how many rows are whole: inside the
 * list, the panel and what is seen, and over the Save bar.
 */
const placeOf = (field: Locator): Promise<{ field: DOMRect; panel: DOMRect; bar: number | null; seen: number; tall: number; rows: number; whole: number }> =>
  field.evaluate((el) => {
    const panel = document.querySelector('.select-panel')!
    const list = panel.querySelector('[data-select-list]')!
    const boxes = [list.getBoundingClientRect(), panel.getBoundingClientRect()]
    const bar = el.closest('[role="dialog"]')?.querySelector('[data-entry-buttons]')?.getBoundingClientRect().top ?? null
    const view = window.visualViewport!
    const top = Math.max(view.offsetTop, ...boxes.map((box) => box.top))
    const bottom = Math.min(view.offsetTop + view.height, bar ?? Infinity, ...boxes.map((box) => box.bottom))
    const rows = [...list.querySelectorAll('[role="option"]')].map((row) => row.getBoundingClientRect())
    return {
      field: el.getBoundingClientRect().toJSON() as DOMRect,
      panel: panel.getBoundingClientRect().toJSON() as DOMRect,
      bar,
      seen: view.height,
      tall: list.scrollHeight + 2,
      rows: rows.length,
      whole: rows.filter((row) => row.top >= top - 0.5 && row.bottom <= bottom + 0.5).length,
    }
  })

/** Opens the list where the field now is and checks its side and size against the rule. Returns the side. */
async function opensWell(page: Page, field: Locator, why: string): Promise<{ side: 'below' | 'above'; rows: number; whole: number; onlySaveInTheWay: boolean }> {
  await endDoublePress(page)
  await openList(field)
  const at = await placeOf(field)
  const floor = Math.min(at.seen - 8, at.bar ?? Infinity)
  const below = floor - at.field.bottom - 4
  const above = at.field.top - 4 - 8
  const side = Math.min(at.tall, 320) <= below || below >= above ? 'below' : 'above'
  const says = `${why}: ${below} below, ${above} above, ${at.tall} tall; the list is from ${at.panel.top} to ${at.panel.bottom}, its field from ${at.field.top} to ${at.field.bottom}`
  if (side === 'below') expect(Math.abs(at.panel.top - (at.field.bottom + 4)), `below, ${says}`).toBeLessThanOrEqual(1)
  else expect(Math.abs(at.panel.bottom - (at.field.top - 4)), `above, ${says}`).toBeLessThanOrEqual(1)
  expect(at.panel.top, `in the screen, ${says}`).toBeGreaterThanOrEqual(7.5)
  expect(at.panel.bottom, `in the screen and over Save, ${says}`).toBeLessThanOrEqual((side === 'below' ? floor : at.seen - 8) + 0.5)
  expect(at.panel.height, says).toBeLessThanOrEqual(320.5)
  // Room for four rows is room for them whole.
  if ((side === 'below' ? below : above) >= Math.min(at.tall, 4 * 44 + 10)) expect(at.whole, `whole rows, ${says}`).toBeGreaterThanOrEqual(Math.min(4, at.rows))
  await closeList(field)
  // It would fit under the field on the screen, and not over the Save bar.
  const onlySaveInTheWay = at.tall > below && at.tall <= at.seen - 8 - at.field.bottom - 4
  return { side, rows: at.rows, whole: at.whole, onlySaveInTheWay }
}

/** Scrolls the form until the field ends just over its Save bar. */
async function overSave(field: Locator): Promise<void> {
  await field.evaluate((el) => {
    let scrolls = el.parentElement!
    while (!(scrolls.scrollHeight > scrolls.clientHeight && /auto|scroll/.test(getComputedStyle(scrolls).overflowY))) scrolls = scrolls.parentElement!
    const bar = el.closest('[role="dialog"]')!.querySelector('[data-entry-buttons]')!
    scrolls.scrollTop += el.getBoundingClientRect().bottom - (bar.getBoundingClientRect().top - 2)
  })
  const [box, bar] = [await field.boundingBox(), await field.page().locator('[data-entry-buttons]').boundingBox()]
  expect(bar!.y - (box!.y + box!.height), 'whole, just over Save').toBeGreaterThanOrEqual(0)
  expect(bar!.y - (box!.y + box!.height)).toBeLessThanOrEqual(4)
}

const PHONES = [{ width: 390, height: 844 }, { width: 360, height: 740 }] as const

for (const size of PHONES) {
  test(`a list opens where there is room: day in Repeat at ${size.width}`, async ({ page }) => {
    test.skip(!byFinger(), 'on the phone')
    await page.setViewportSize(size)
    const field = (await openRepeat(page)).locator('[data-field="day"]')
    await endMoves(page)
    await overSave(field)
    const { side, rows, whole, onlySaveInTheWay } = await opensWell(page, field, 'just over Save')
    expect(rows, 'the one choice of a monthly entry').toBe(1)
    expect(onlySaveInTheWay, 'below, it would fit only over the Save bar').toBe(true)
    expect(side).toBe('above')
    expect(whole, 'its row is whole').toBe(1)
    await field.evaluate((el) => el.scrollIntoView({ block: 'center' }))
    await opensWell(page, field, 'in the middle')
  })

  test(`a list opens where there is room: recurring entry in Add entry at ${size.width}`, async ({ page }) => {
    test.skip(!byFinger(), 'on the phone')
    await page.setViewportSize(size)
    await openPage(page, '/transactions', 'Activity', MANY_ENTRIES)
    await addButton(page).click()
    await openMore(entryPanel(page))
    const field = entryPanel(page).locator('#transaction-budget-entry')
    await expect(field).toBeEnabled()
    await endMoves(page)
    const places: [string, () => Promise<void>][] = [
      ['just over Save', () => overSave(field)],
      ['in the middle', () => field.evaluate((el) => el.scrollIntoView({ block: 'center' }))],
      ['at the top', () => field.evaluate((el) => el.scrollIntoView({ block: 'start' }))],
    ]
    for (const [why, put] of places) {
      await put()
      const { rows, whole } = await opensWell(page, field, why)
      expect(rows).toBeGreaterThanOrEqual(5)
      expect(whole, why).toBeGreaterThanOrEqual(4)
    }
  })

  test(`a list opens where there is room: Household switcher at ${size.width}`, async ({ page }) => {
    test.skip(!byFinger(), 'on the phone')
    await page.setViewportSize(size)
    const field = await openHousehold(page, MANY)
    for (const top of [null, size.height - 120]) {
      // Moved down the screen with the page.
      if (top !== null)
        await page.locator('#main-content').evaluate((main, top) => {
          main.style.marginTop = `${top - document.querySelector('[data-testid="household-switcher"]')!.getBoundingClientRect().top}px`
        }, top)
      const { side, rows, whole } = await opensWell(page, field, top === null ? 'where it is' : 'near the foot')
      expect(side).toBe(top === null ? 'below' : 'above')
      expect(rows).toBeGreaterThanOrEqual(5)
      expect(whole).toBeGreaterThanOrEqual(4)
    }
  })
}

// ─── STU-1031: a list that is already open ──────────────────────────────────────────────────────

/** Says what is seen is otherwise (or, with nothing, as it is), with the events a browser says it with. */
const see = (page: Page, as: { scale?: number; height?: number; offsetTop?: number }, events: ('resize' | 'scroll')[]): Promise<void> =>
  page.evaluate(
    async ({ as, events }) => {
      const view = window.visualViewport!
      for (const key of ['scale', 'height', 'offsetTop']) Reflect.deleteProperty(view, key)
      for (const [key, value] of Object.entries(as)) Object.defineProperty(view, key, { configurable: true, get: () => value })
      for (const event of events) view.dispatchEvent(new Event(event))
      await new Promise((drawn) => requestAnimationFrame(() => requestAnimationFrame(drawn)))
    },
    { as, events },
  )

/** How far the open panel's edge is from 4px off its field, on the side asked for. */
const offField = (field: Locator, side: 'below' | 'above'): Promise<number> =>
  field.evaluate((el, side) => {
    const [own, panel] = [el.getBoundingClientRect(), document.querySelector('.select-panel')!.getBoundingClientRect()]
    return Math.round(Math.abs(side === 'below' ? panel.top - own.bottom - 4 : own.top - 4 - panel.bottom))
  }, side)

test('an open list follows what is seen, and stays where it is while the page is zoomed', async ({ page }) => {
  test.skip(!byFinger(), 'on the phone')
  await page.setViewportSize(PHONE)
  const field = await openHousehold(page, MANY)
  await endDoublePress(page)
  await openList(field)
  await expect.poll(() => offField(field, 'below')).toBe(0)
  const short = { height: (await field.boundingBox())!.y + 100 }
  // A keyboard that moves what is seen may say so with a scroll alone.
  await see(page, short, ['scroll'])
  await expect.poll(() => offField(field, 'above'), 'placed anew on a scroll').toBe(0)
  await see(page, {}, ['scroll'])
  await expect.poll(() => offField(field, 'below'), 'and back').toBe(0)
  // Every place the panel is given from here on.
  await page.evaluate(() => {
    const panel = document.querySelector<HTMLElement>('.select-panel')!
    const places = [panel.style.cssText]
    new MutationObserver(() => places.push(panel.style.cssText)).observe(panel, { attributeFilter: ['style'] })
    Object.assign(window, { places })
  })
  await see(page, { ...short, scale: 2, offsetTop: 40 }, ['resize', 'scroll'])
  expect(await offField(field, 'below'), 'held while zoomed').toBe(0)
  await see(page, {}, ['resize', 'scroll'])
  expect(await offField(field, 'below'), 'at its own zoom again').toBe(0)
  expect(await page.evaluate(() => [...new Set((window as unknown as { places: string[] }).places)]), 'never anywhere else').toHaveLength(1)
})

test('an open list is placed anew when its rows grow', async ({ page }) => {
  test.skip(!byFinger(), 'on the phone')
  await page.setViewportSize(PHONE)
  const field = await openHousehold(page, MANY.slice(1, 4))
  // Moved down the screen with the page: the three rows still fit under it.
  await page.locator('#main-content').evaluate((main, top) => {
    main.style.marginTop = `${top - document.querySelector('[data-testid="household-switcher"]')!.getBoundingClientRect().top}px`
  }, PHONE.height - 240)
  await endDoublePress(page)
  await openList(field)
  await expect.poll(() => offField(field, 'below')).toBe(0)
  await expect(page.getByRole('option')).toHaveCount(3)
  // The same three rows, their words now over several lines.
  await page.addStyleTag({ content: '[role="option"] > span:first-child { max-width: 6ch; }' })
  await expect.poll(() => offField(field, 'above'), 'over its field, where there is room').toBe(0)
  await expect(page.getByRole('option')).toHaveCount(3)
  await closeList(field)
})

// ─── One kind of field (STU-1033) ───────────────────────────────────────────────────────────────

/** How each field on screen is drawn. The one with the focus has its line in the text colour, as a focused field does. */
const looks = (form: Locator): Promise<Array<Record<string, string>>> =>
  fieldsOf(form).evaluateAll((els) =>
    els
      .filter((el) => el.getBoundingClientRect().width > 0)
      .map((el) => {
        const s = getComputedStyle(el)
        return {
          field: el.id || el.getAttribute('data-field') || el.getAttribute('data-testid') || el.getAttribute('aria-label') || el.outerHTML.slice(0, 90),
          lines: [s.borderTopWidth, s.borderRightWidth, s.borderBottomWidth, s.borderLeftWidth].join(' '),
          line: el === document.activeElement ? 'focused' : s.borderBottomColor,
          background: s.backgroundColor,
          corners: s.borderRadius,
          off: el.matches(':disabled') ? 'off' : 'on',
        }
      }),
  )

/** A posting date that can't be changed keeps the fill that says so. */
const greyed = (f: Record<string, string>): boolean => f.field === 'posting-date' && f.off === 'off'

/** Every field is drawn as the account form's are: one line at the bottom, no background, square corners. The focused one's ring has the one radius. */
const oneKind = async (form: Locator): Promise<void> => {
  const line = await form.page().evaluate(() => {
    const probe = document.body.appendChild(document.createElement('div'))
    probe.className = 'input-field'
    const colour = getComputedStyle(probe).borderBottomColor
    probe.remove()
    return colour
  })
  await expect
    .poll(async () => {
      const all = await looks(form)
      expect(all.length, 'fields are on screen').toBeGreaterThan(0)
      return all.filter((f) => f.lines !== '0px 0px 1px 0px' || (f.line !== line && f.line !== 'focused') || (!greyed(f) && f.background !== 'rgba(0, 0, 0, 0)') || (f.line !== 'focused' && f.corners !== '0px'))
    })
    .toEqual([])
}

for (const shown of FORMS)
  test(`one kind of field: ${shown.name}`, async ({ page }) => {
    const form = await shown.open(page)
    await oneKind(form)
    if (!shown.refuse) return
    const { message, field } = await shown.refuse(page, form)
    await expect(message).toBeVisible()
    if (field) {
      await expect(field).toHaveAttribute('aria-invalid', 'true')
      const described = (await field.getAttribute('aria-describedby')) ?? ''
      await expect(page.locator(`[id="${described.split(' ').at(-1)}"]`)).toHaveText(await message.innerText())
    }
    await oneKind(form)
  })

test('one kind of field: the pop-ups left out have none', async ({ page }) => {
  test.setTimeout(150_000)
  for (const dialog of DIALOGS.filter((d) => NO_FIELDS.includes(d.name))) {
    await test.step(dialog.name, async () => {
      const own = await page.context().newPage()
      await dialog.ready(own)
      const panel = await openCase(own, dialog)
      await dialog.loaded?.(panel)
      await expect(fieldsOf(panel), dialog.name).toHaveCount(0)
      await own.close()
    })
  }
})
