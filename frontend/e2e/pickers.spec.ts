// STU-999: the app's short lists. `pickers.baseline.json` was written from the browser's own selects, before the first was
// replaced: `PICKERS_RECORD=1 pnpm exec playwright test pickers -g "same|closed fields" --workers=1` writes it again.
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, test } from '@playwright/test'
import type { Locator, Page, Request } from '@playwright/test'
import { openPage } from './support/dialogs'
import { household, withDollars } from './support/fixtures/household'
import { FORM_SAVES, LISTS, inCurrencies, openStored } from './support/lists'
import type { ListCase } from './support/lists'
import { FIELD, chooseIn, expectValue, expectWords, rowsOf, valueOf, wordsOf } from './support/select'
import type { Row } from './support/select'
import { closeTagFilter } from './support/tagFilter'

test.use({ locale: 'en-US', timezoneId: 'Asia/Manila' })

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
        const box = await boxOf(field)
        const says = `${at} ${theme}, ${JSON.stringify(before)} is now ${JSON.stringify(box)}`
        expect(near(box.height, height), `as high as before, ${says}`).toBe(true)
        expect(list.in === 'form' ? near(box.width, before.width) : box.width <= before.width + 1, `as wide as before, or in a bar no wider, ${says}`).toBe(true)
        expect(before.beside === null ? box.beside === null : near(box.beside ?? NaN, before.beside), `level with the field beside it, ${says}`).toBe(true)
        if (touched) expect(await field.evaluate((el) => getComputedStyle(el).fontSize)).toBe('16px')
      }
    }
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
  page.locator('#main-content').evaluate((main, FIELD) => {
    const walker = document.createTreeWalker(main, NodeFilter.SHOW_TEXT)
    const words: string[] = []
    while (walker.nextNode()) {
      const { parentElement: parent, textContent } = walker.currentNode
      if (parent?.closest(`${FIELD}, [data-testid="hidden-select-container"], style, script`) || !parent?.checkVisibility({ checkVisibilityCSS: true })) continue
      if (textContent?.trim()) words.push(textContent.trim())
    }
    return words.join(' ').replace(/\s+/g, ' ')
  }, FIELD)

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
