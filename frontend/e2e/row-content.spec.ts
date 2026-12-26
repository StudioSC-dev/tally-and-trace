// STU-689: each fact once per row. A row on Transactions or the Allocations Recurring tab says each thing one time:
// the entry's type is left out under a heading that already says it, the cadence is one item, "by <name>" appears
// only when the creator is not the viewer or the account is shared, and a row's meta is plain text (tags are the only
// chips) in at most three items to a line. The API is faked in the browser with the shared household fixture;
// there is no backend.
import fs from 'node:fs'
import { fileURLToPath } from 'node:url'
import { expect, test } from '@playwright/test'
import type { Locator, Page } from '@playwright/test'
import type { BudgetEntry, LimitedTransaction, PaginatedResponse } from '@tally-trace/shared'
import { ACCOUNT_ROWS, ALL_ACCOUNT_FACTS, NOT_THEIRS, openAccountRows } from './support/accountRows'
import type { AccountRowFacts } from './support/accountRows'
import { holdReads, LIMITED_FACTS, linesOf, move, openActivity, rowById, WALLET, withRows } from './support/activity'
import {
  budgetEntriesFor,
  CREATOR_COMBOS,
  household,
  limitedRecurring,
  mockHousehold,
  SHARED_ACCOUNT_IDS,
  withCreatorCombos,
  withInstallmentAndBill,
  withStatusStates,
  withTagOverflow,
} from './support/fixtures/household'
import { colouredTexts, contrast, fadedOver } from './support/contrast'
import { addRoutes, queryRoute } from './support/mockApi'
import { only } from './support/entryDetails'
import { shot } from './support/shot'
import { detailsWindow, entryRow, entryRows, openDetails } from './support/transactions'

// Design-system tokens (docs/design-system.md, light theme) as getComputedStyle reports them.
const SUNKEN = 'rgb(217, 225, 214)'
const RADIUS = '12px'
const TRANSPARENT = 'rgba(0, 0, 0, 0)'
/** A row with one meta line, between rules: 56px on desktop and 64px on a phone. */
const PITCH: Record<string, number> = { desktop: 56, phone: 64 }

/** The busy month plus the one creator-and-sharing combination it lacks, and another member's limited entries. */
const data = withInstallmentAndBill(withCreatorCombos({ ...household, entries: [...household.entries, ...limitedRecurring] }))
const VIEWER = 'Mara S.'

/** The word a cadence reads as on a row, written here so the test does not borrow the app's formatter. */
const CADENCE_WORD: Record<string, string> = {
  weekly: 'Weekly',
  biweekly: 'Every 2 weeks',
  semi_monthly: 'Twice a month',
  monthly: 'Monthly',
  quarterly: 'Quarterly',
  annual: 'Annual',
  yearly: 'Annual',
}

/** Transactions, once its rows are listed. */
async function openTransactions(page: Page): Promise<void> {
  await mockHousehold(page, data)
  await page.goto('/transactions')
  await expect(page.locator('[data-transaction-id]').first()).toBeVisible()
  await page.waitForLoadState('networkidle')
  await page.evaluate(() => document.fonts.ready)
}

async function openRecurring(page: Page): Promise<void> {
  await mockHousehold(page, data)
  await addRoutes(page, [queryRoute<PaginatedResponse<BudgetEntry>>('GET', '/budget-entries/', (q) => budgetEntriesFor(data, q))])
  await page.goto('/allocations?tab=recurring')
  await expect(entryRows(page).first()).toBeVisible()
  for (const e of limitedRecurring) await expect(page.getByText(e.display_name ?? '', { exact: true })).toBeVisible()
  await page.waitForLoadState('networkidle')
  await page.evaluate(() => document.fonts.ready)
}

/** A Recurring group lists 10 entries a page, so a row past page 1 is reached through the page search. */
async function searchRecurring(page: Page, name: string): Promise<void> {
  await page.getByLabel('Search recurring entries').fill(name)
}

const rowNamed = (page: Page, name: string): Locator =>
  page.locator('[data-testid="row"]').filter({ has: page.locator('[data-row-title]', { hasText: name }) }).first()

/** Every `by <name>` on the Transactions rows, as a count of the attribution hook. */
const attributions = (page: Page): Locator => page.locator('[data-testid="row"] [data-testid="created-by"]')

// ─── AC1 ────────────────────────────────────────────────────────────────────────────────────────

const TYPE_UNDER_HEADING = /Recurring (expense|income)/i
const GROUPS_THAT_SAY_THE_TYPE = ['income', 'subscriptions', 'cards', 'bills'] as const

for (const key of GROUPS_THAT_SAY_THE_TYPE) {
  test(`kind is not repeated under its heading: ${key}`, async ({ page }) => {
    await openRecurring(page)
    const section = page.getByTestId(`kind-section-${key}`)
    const rows = section.getByTestId('due-row')
    const texts = await rows.evaluateAll((all) => all.map((r) => (r as HTMLElement).innerText))
    expect(texts.length, `rows under ${key}`).toBeGreaterThan(0)
    for (const text of texts) expect.soft(text, 'no row repeats its heading as a type').not.toMatch(TYPE_UNDER_HEADING)
    await section.scrollIntoViewIfNeeded()
    await shot(page, `kind-once-${key}`)
  })
}

test('kind is not repeated under its heading: a row whose kind differs from its group still shows it', async ({ page }) => {
  await openRecurring(page)
  const shared = page.getByTestId('kind-section-shared')
  for (const e of limitedRecurring) {
    const label = e.entry_type === 'income' ? 'Recurring income' : 'Recurring expense'
    const row = shared.getByTestId('due-row').filter({ has: page.getByText(e.display_name ?? '', { exact: true }) })
    expect.soft(await row.innerText(), `${e.display_name} keeps its kind`).toContain(label)
  }
  expect(await shared.getByText(TYPE_UNDER_HEADING).count(), 'every row in the shared section names its kind').toBe(limitedRecurring.length)
  await shared.scrollIntoViewIfNeeded()
  await shot(page, 'kind-differs-keeps-kind')
})

// ─── AC2 ────────────────────────────────────────────────────────────────────────────────────────

for (const e of data.entries) {
  const name = e.view === 'limited' ? e.display_name ?? '' : e.name
  test(`cadence appears once per entry: ${name}`, async ({ page }) => {
    await openRecurring(page)
    await searchRecurring(page, name)
    const word = CADENCE_WORD[e.cadence]
    expect(word, `a cadence word for ${e.cadence}`).toBeTruthy()
    const row = entryRow(page, name)
    await expect(row).toBeVisible()
    const times = (text: string): number => text.match(new RegExp(word, 'gi'))?.length ?? 0
    const onRow = times(await row.innerText())
    // STU-993: a row that opens leaves its cadence to its details. One that opens nothing says it itself.
    if (e.view === 'limited' || !e.permissions.can_edit) return expect(onRow, `${name}: "${word}" on its row`).toBe(1)
    expect(onRow, `${name}: "${word}" isn't on its row`).toBe(0)
    const details = await openDetails(row)
    await expect(details.locator('[data-fact="Repeats"] dd'), `${name} says how often it comes`).toContainText(word)
    expect(times(await details.innerText()), `${name}: "${word}" in its details`).toBe(1)
  })
}

// ─── AC3 ────────────────────────────────────────────────────────────────────────────────────────

/** Whether a record shows "by": the creator is not the viewer, or the account is shared (from the fixture, not the app). */
const showsBy = (createdBy: string | null, accountIds: (number | null | undefined)[]): boolean =>
  createdBy !== null && (createdBy !== VIEWER || accountIds.some((id) => id != null && SHARED_ACCOUNT_IDS.includes(id)))

const TX_COMBOS = [
  { combo: 'same creator, personal account', description: 'Grab to Makati', by: null },
  { combo: 'same creator, shared account', description: 'Yaya salary, Feb 16–28', by: 'by Mara S.' },
  { combo: 'different creator, shared account', description: 'Palengke, Marikina market', by: 'by Jun R.' },
  { combo: 'different creator, personal account', description: CREATOR_COMBOS.transaction, by: 'by Jun R.' },
] as const

const ENTRY_COMBOS = [
  { combo: 'same creator, personal account', name: 'Rent', by: null },
  { combo: 'same creator, shared account', name: 'Palengke run', by: 'by Mara S.' },
  { combo: 'different creator, shared account', name: limitedRecurring[0].display_name ?? '', by: 'by Jun R.' },
  { combo: 'different creator, personal account', name: CREATOR_COMBOS.entry, by: 'by Jun R.' },
] as const

for (const c of TX_COMBOS) {
  test(`by follows creator and sharing rules: Transactions, ${c.combo}`, async ({ page }) => {
    await openTransactions(page)
    const row = rowNamed(page, c.description)
    await expect(row).toBeVisible()
    const by = row.getByTestId('created-by')
    if (c.by) await expect(by, `${c.description} names its creator`).toHaveText(c.by)
    else await expect(by, `${c.description} has no attribution`).toHaveCount(0)
    expect.soft(await row.innerText(), `${c.description}: attribution text`).toMatch(c.by ? new RegExp(c.by) : /^(?![\s\S]*\bby [A-Z])/)
    await row.scrollIntoViewIfNeeded()
    await shot(page, `by-transactions-${c.by ? 'shown' : 'none'}-${TX_COMBOS.indexOf(c)}`)
  })
}

for (const c of ENTRY_COMBOS) {
  test(`by follows creator and sharing rules: Allocations, ${c.combo}`, async ({ page }) => {
    await openRecurring(page)
    await searchRecurring(page, c.name)
    const row = entryRow(page, c.name)
    await expect(row).toBeVisible()
    const by = row.getByTestId('created-by')
    if (c.by) await expect(by, `${c.name} names its creator`).toHaveText(c.by)
    else await expect(by, `${c.name} has no attribution`).toHaveCount(0)
    expect.soft(await row.innerText(), `${c.name}: attribution text`).toMatch(c.by ? new RegExp(c.by) : /^(?![\s\S]*\bby [A-Z])/)
    await row.scrollIntoViewIfNeeded()
    await shot(page, `by-allocations-${c.by ? 'shown' : 'none'}-${ENTRY_COMBOS.indexOf(c)}`)
  })
}

test('by follows creator and sharing rules: every Transactions row', async ({ page }) => {
  await openTransactions(page)
  const month = data.today.slice(0, 7)
  const want = data.transactions.filter((t) => t.view !== 'limited' && t.transaction_date.slice(0, 7) === month)
  const expected = want.filter(
    (t) => t.view !== 'limited' && showsBy(t.created_by, [t.account_id, t.transfer_from_account_id, t.transfer_to_account_id]),
  ).length
  expect(await attributions(page).count(), 'rows that name their creator, from the fixture').toBe(expected)
  expect(expected, 'the fixture has rows with and without attribution').toBeGreaterThan(0)
  expect(expected, 'and rows without').toBeLessThan(want.length)
  await shot(page, 'by-transactions-all')
})

test('by follows creator and sharing rules: every Recurring row', async ({ page }) => {
  await openRecurring(page)
  const wantsBy = (e: (typeof data.entries)[number]): boolean =>
    e.view === 'limited' ? e.created_by !== null : showsBy(e.created_by, [e.account_id, e.transfer_to_account_id])
  // A group lists 10 entries a page, so the rows on the page are checked against the fixture one by one.
  const seen = await entryRows(page).evaluateAll((all) =>
    all.map((r) => ({ name: (r.querySelector('[data-testid="due-name"]')?.textContent ?? '').trim(), by: r.querySelectorAll('[data-testid="created-by"]').length })),
  )
  expect(seen.length, 'rows on the first pages').toBeGreaterThan(5)
  for (const r of seen) {
    const e = data.entries.find((x) => (x.view === 'limited' ? x.display_name : x.name) === r.name)
    expect.soft(e, `${r.name} is in the fixture`).toBeDefined()
    if (e) expect.soft(r.by, `${r.name} names its creator only when the fixture says so`).toBe(wantsBy(e) ? 1 : 0)
  }
  expect(data.entries.filter(wantsBy).length, 'the fixture has rows with attribution').toBeGreaterThan(0)
  expect(data.entries.filter((e) => !wantsBy(e)).length, 'and rows without').toBeGreaterThan(0)
  await shot(page, 'by-allocations-all')
})

// ─── AC4 ────────────────────────────────────────────────────────────────────────────────────────

interface MetaItem {
  text: string
  background: string
  radius: string
  tag: boolean
}
interface RowMeta {
  name: string
  lines: MetaItem[][]
}

/**
 * Each row's meta items, line by line. A line's items are the facts in it: its own spans, or the spans of the one
 * paragraph that holds them. The row's status word (`data-status`) is the row's state, not a fact, and a tag chip is a tag.
 */
const metaOf = (rows: Locator): Promise<RowMeta[]> =>
  rows.evaluateAll((all) =>
    all.map((row) => ({
      name: (row.querySelector('[data-row-title]')?.textContent ?? '').trim(),
      lines: [...row.querySelectorAll('[data-testid="row-meta"]')].map((line) =>
        [...line.children]
          .flatMap((c) => (c.tagName === 'P' ? [...c.children] : [c]))
          .filter((c) => !c.matches('[data-status]'))
          .map((c) => {
            const s = getComputedStyle(c)
            return { text: (c as HTMLElement).innerText.trim(), background: s.backgroundColor, radius: s.borderTopLeftRadius, tag: c.matches('[data-testid="tag-chip"]') }
          }),
      ),
    })),
  )

/** A recurring row's facts line, and its states and warnings, as the same items. The dots between them are not items. */
const dueMetaOf = (rows: Locator): Promise<RowMeta[]> =>
  rows.evaluateAll((all) =>
    all.map((row) => {
      const read = (c: Element): MetaItem => {
        const s = getComputedStyle(c)
        return { text: (c as HTMLElement).innerText.trim(), background: s.backgroundColor, radius: s.borderTopLeftRadius, tag: false }
      }
      return {
        name: (row.querySelector('[data-testid="due-name"]')?.textContent ?? '').trim(),
        lines: [
          [...row.querySelectorAll('[data-testid="due-facts"] > [data-testid]')].filter((c) => (c as HTMLElement).innerText.trim() !== '').map(read),
          ...[...row.querySelectorAll('[data-testid="due-notes"] > span > *')].map((c) => [read(c)]),
        ],
      }
    }),
  )

for (const surface of ['transactions', 'recurring'] as const) {
  test(`meta is plain text and tags are chips: ${surface}`, async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== 'desktop', 'the desktop layout')
    if (surface === 'transactions') await openTransactions(page)
    else await openRecurring(page)
    const rows =
      surface === 'transactions'
        ? await metaOf(page.locator('main').getByTestId('list-sheet').locator('[data-testid="row"]'))
        : await dueMetaOf(entryRows(page))
    expect(rows.length, `${surface} rows`).toBeGreaterThan(5)
    for (const r of rows) {
      for (const [i, all] of r.lines.entries()) {
        const line = all.filter((item) => !item.tag)
        expect.soft(line.length, `${r.name}: meta line ${i + 1} holds at most 3 items`).toBeLessThanOrEqual(3)
        for (const item of line) {
          expect.soft([item.background, item.radius], `${r.name}: "${item.text}" is plain text`).toEqual([TRANSPARENT, '0px'])
        }
      }
    }
    const chips = await (surface === 'transactions' ? page.locator('main') : entryRows(page)).getByTestId('tag-chip').evaluateAll((all) =>
      all.map((c) => ({ background: getComputedStyle(c).backgroundColor, radius: getComputedStyle(c).borderTopLeftRadius, plain: c.classList.contains('bg-sunken') })),
    )
    expect(chips.length, `${surface} rows carry tag chips`).toBeGreaterThan(0)
    for (const chip of chips) expect.soft(chip.radius, 'a tag chip has the one radius').toBe(RADIUS)
    for (const chip of chips.filter((c) => c.plain)) expect.soft(chip.background, 'a tag chip without a swatch has the chip background').toBe(SUNKEN)
    await shot(page, `plain-meta-${surface}`)
  })
}

// ─── Someone else's entry, partly seen (STU-996) ────────────────────────────────────────────────

for (const [size, width] of [['table', 1440], ['phone', 360]] as const) {
  test(`limited rows show nothing more: ${size}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 })
    const extra = LIMITED_FACTS.map((fact, i) => ({ ...fact, row: { ...fact.row, ...NOT_THEIRS, id: 9631 + i } as LimitedTransaction }))
    const all = [...LIMITED_FACTS, ...extra]
    await mockHousehold(page, withRows(all.map((fact) => fact.row)))
    await openActivity(page)
    await expect(page.locator('main').getByTestId('row')).toHaveCount(all.length)
    await page.evaluate(() => document.fonts.ready)
    for (const { row, date, what, account, category, amount, phone } of all) {
      const parts = width === 1440 ? [date, what, account, category, amount] : [phone.first, phone.second, amount]
      expect.soft(await linesOf(rowById(page, row.id)), what).toBe(parts.join(' | '))
    }
  })
}

// ─── An account's page (STU-996) ───────────────────────────────────────────────────────────────

const accountRow = (page: Page, id: number): Locator => page.locator(`[data-testid="account-transaction"][data-transaction-id="${id}"]`)
const accountRows = (page: Page): Locator => page.getByTestId('account-transaction')
const phoneLines = ({ phone, amount, under, notes }: AccountRowFacts): string[] => [phone.first, phone.second, amount, under, phone.checked, ...notes].filter((line) => line !== undefined)

for (const [size, width] of [['table', 1440], ['narrow table', 768], ['phone', 360]] as const) {
  test(`rows on an account: ${size}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 })
    await openAccountRows(page)
    await expect(accountRows(page)).toHaveCount(ACCOUNT_ROWS.length)
    await page.evaluate(() => document.fonts.ready)
    const phone = width === 360
    // No day has a heading or a total, and there is no Account column.
    await expect(page.getByTestId('day').or(page.getByTestId('day-name')).or(page.getByTestId('day-total'))).toHaveCount(0)
    if (!phone) await expect(page.getByTestId('account-transactions').getByRole('columnheader')).toHaveText(['Date', 'What', 'Category', 'Amount'])
    for (const fact of ALL_ACCOUNT_FACTS) {
      const row = accountRow(page, fact.row.id)
      const parts = phone ? phoneLines(fact) : [fact.date, fact.what, fact.category, fact.amount, ...fact.notes, ...(fact.under ? [fact.under] : [])]
      expect.soft(await linesOf(row), `${fact.row.id}`).toBe(parts.join(' | '))
      const amount = row.getByTestId('account-transaction-amount')
      await expect.soft(amount).toHaveText(fact.amount)
      await expect.soft(amount, `${fact.row.id}: money in`).toHaveClass(fact.in ? /(^| )amount-in( |$)/ : /(^| )amount-out( |$)/)
      // Its notes are said with it, and it is never cut or wrapped.
      await expect.soft(amount).toHaveAccessibleDescription(fact.notes.join(' '))
      const drawn = await amount.evaluate((el) => ({ lines: el.getClientRects().length, cut: el.scrollWidth > el.clientWidth && el.clientWidth > 0, inside: el.getBoundingClientRect().right <= document.documentElement.clientWidth }))
      expect.soft(drawn, `${fact.row.id}: its amount`).toEqual({ lines: 1, cut: false, inside: true })
      // Nor are the facts that only the details had once: they take a line of their own or wrap.
      const cut = await row.locator('[data-fact="posted"], [data-fact="reconciled"], [data-fact="original"], [data-fact="projected"]').evaluateAll((all) =>
        all.filter((one) => {
          const said = document.createRange()
          said.selectNodeContents(one)
          const words = said.getBoundingClientRect()
          for (let box = one.parentElement; box; box = box.parentElement)
            if (getComputedStyle(box).overflowX !== 'visible' && (words.right > box.getBoundingClientRect().right + 0.5 || words.left < box.getBoundingClientRect().left)) return true
          return words.right > document.documentElement.clientWidth || words.width === 0
        }).map((one) => one.textContent))
      if (phone) expect.soft(cut, `${fact.row.id}: facts cut off`).toEqual([])
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true)
    await shot(page, `account-rows-${width}`)
  })
}

test('rows on an account: a transfer as its other account has it', async ({ page }, info) => {
  await openAccountRows(page, { rows: [move(9741, '2026-03-11', 'Savings move', { transfer_fee: 25 })], accountId: WALLET })
  await expect(accountRows(page)).toHaveCount(1)
  expect(await linesOf(accountRow(page, 9741))).toBe(info.project.name === 'phone' ? 'Savings move | Mar 11 · From BPI Payroll · Transfer · Fee ₱25.00 | +₱10,000.00' : 'Mar 11 | Savings move | From BPI Payroll | Transfer | Fee ₱25.00 | +₱10,000.00')
})

test('rows on an account: a row opens the details of the same entry by the same rules', async ({ page }) => {
  test.slow()
  // One the reader can't change opens its details, one they can its form, as before.
  await openAccountRows(page, { rows: ACCOUNT_ROWS.map((row) => (row.view === 'limited' ? row : { ...row, permissions: only('can_delete') })) })
  await expect(accountRows(page)).toHaveCount(ACCOUNT_ROWS.length)
  await page.waitForLoadState('networkidle')
  for (const { row, category, phone } of ALL_ACCOUNT_FACTS) {
    const name = phone.first.split(' | ')[0]
    // Anywhere on the row, which has one control, named after it.
    await expect(accountRow(page, row.id).getByRole('button', { name, exact: true })).toHaveCount(1)
    await accountRow(page, row.id).click()
    await expect(detailsWindow(page).getByRole('heading', { name, exact: true })).toBeVisible()
    await expect.soft(detailsWindow(page).locator('[data-fact="Category"] dd'), name).toHaveText(category.split(' | ')[0])
    const more = await detailsWindow(page).locator('[data-fact="Original"], [data-fact="Projected"], [data-fact="Reconciled"]').count()
    if (row.view === 'limited') expect.soft(more, `${name}: a limited one says no more`).toBe(0)
    await page.keyboard.press('Escape')
    await expect(detailsWindow(page)).toHaveCount(0)
    await expect(accountRow(page, row.id).getByRole('button', { name, exact: true }), 'the focus is back on its row').toBeFocused()
  }
})

const NAMES = ['/categories/', '/budget-entries/', '/accounts/']
for (const late of NAMES)
  test(`rows on an account: nothing comes into a row later when ${late} is late`, async ({ page }, info) => {
    if (info.project.name === 'phone') await page.setViewportSize({ width: 360, height: 800 })
    let held: Awaited<ReturnType<typeof holdReads>> | undefined
    await openAccountRows(page, { before: async () => { held = await holdReads(page, (asked) => asked === '/transactions/' || NAMES.includes(asked)) } })
    const { replies, open } = held ?? { replies: [], open: () => undefined }
    const of = (path: string): typeof replies => replies.filter(({ asked }) => asked.split('?')[0] === path)
    for (const path of ['/transactions/', ...NAMES]) await expect.poll(() => of(path).length, path).toBeGreaterThan(0)
    // The entries come last of all but the late one, so what stands for them shows that the page has the others as well.
    for (const path of [...NAMES.filter((name) => name !== late), '/transactions/']) for (const reply of of(path)) await reply.let()
    await expect(page.getByTestId('account-transactions-names-pending')).toHaveCount(1)
    await expect(accountRows(page)).toHaveCount(0)
    const first = await page.evaluateHandle(() => {
      const texts = (): (string | null)[] => [...document.querySelectorAll('[data-testid="account-transaction"]')].map((row) => row.textContent)
      const seen = { rows: texts() }
      new MutationObserver((_, observer) => {
        seen.rows = texts()
        if (seen.rows.length > 0) observer.disconnect()
      }).observe(document.body, { childList: true, subtree: true })
      return seen
    })
    open()
    for (const reply of of(late)) await reply.let()
    await expect(accountRows(page)).toHaveCount(ACCOUNT_ROWS.length)
    await page.waitForLoadState('networkidle')
    const fact = ALL_ACCOUNT_FACTS[0]
    expect(await linesOf(accountRow(page, 9701))).toBe((info.project.name === 'phone' ? phoneLines(fact) : [fact.date, fact.what, fact.category, fact.amount]).join(' | '))
    expect((await first.jsonValue()).rows, 'the first rows drawn have every fact').toEqual(await accountRows(page).evaluateAll((all) => all.map((row) => row.textContent)))
  })

for (const theme of ['light', 'dark'] as const)
  test(`rows on an account: a save of its own and a list read again are said in words, ${theme}`, async ({ page }) => {
    await page.emulateMedia({ colorScheme: theme })
    await openAccountRows(page, { rows: ACCOUNT_ROWS.map((row) => (row.view === 'limited' ? row : { ...row, permissions: only('can_delete') })) })
    await expect(accountRows(page)).toHaveCount(ACCOUNT_ROWS.length)
    await page.waitForLoadState('networkidle')
    let answer: () => void = () => undefined
    const held = new Promise<void>((go) => (answer = go))
    await page.route('**/api/v1/transactions/9702*', async (route) => {
      if (route.request().method() !== 'DELETE') return route.fallback()
      await held
      return route.fulfill({ json: { message: 'Transaction deleted successfully' } })
    })
    const boxes = (): Promise<number[][]> => accountRows(page).evaluateAll((all) => all.map((row) => { const box = row.getBoundingClientRect(); return [box.x, box.y + window.scrollY, box.width, box.height] }))
    const before = await boxes()
    await accountRow(page, 9702).getByTestId('row-open').click()
    await detailsWindow(page).getByRole('button', { name: 'Delete transaction' }).click()
    await page.getByRole('alertdialog').getByRole('button', { name: 'Delete transaction' }).click()
    const deleted = accountRow(page, 9702)
    await expect(deleted.getByTestId('row-saving')).toHaveText('Deleting…')
    const plain = async (): Promise<void> => {
      expect(await boxes(), 'no row moves').toEqual(before)
      for (const row of await accountRows(page).all()) {
        expect.soft(await fadedOver(row)).toEqual([])
        expect.soft((await colouredTexts(row)).filter((text) => contrast(text.colour, text.behind) < 4.5), 'text of low contrast').toEqual([])
      }
    }
    await plain()
    // It opens nothing while it is saved.
    await deleted.click()
    await expect(detailsWindow(page)).toHaveCount(0)
    await expect(deleted.getByTestId('row-open')).toHaveAttribute('aria-disabled', 'true')

    // The save is done, and the list is read again.
    const { replies } = await holdReads(page, (asked) => asked === '/transactions/')
    answer()
    await expect.poll(() => replies.length).toBe(1)
    await expect(page.getByTestId('account-transactions-updating')).toHaveText('· Updating...')
    await plain()
    const other = accountRow(page, 9703)
    await other.click()
    await expect(detailsWindow(page), 'no row opens until it is read').toHaveCount(0)
    await replies[0].let()
    await expect(page.getByTestId('account-transactions-updating')).toHaveText('')
    await other.click()
    await expect(detailsWindow(page)).toHaveCount(1)
  })

// ─── AC5 ────────────────────────────────────────────────────────────────────────────────────────

for (const e of data.entries) {
  const name = e.view === 'limited' ? e.display_name ?? '' : e.name
  test(`rows do not wrap their amount at 390: ${name}`, async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== 'phone', 'the 390px layout')
    await openRecurring(page)
    await searchRecurring(page, name)
    const row = entryRow(page, name)
    await expect(row).toBeVisible()
    // An entry that opens nothing says every fact on its row, so its facts wrap (STU-681: every fact stays readable).
    const cut = e.view !== 'limited' && e.permissions.can_edit
    const m = await row.evaluate((r) => ({
      amount: r.querySelector('.text-right .font-semibold')?.getBoundingClientRect().height ?? 0,
      facts: r.querySelector('[data-testid="due-facts"]')?.getBoundingClientRect().height ?? 0,
      scroll: r.scrollWidth,
      client: r.clientWidth,
    }))
    expect.soft(m.amount, `${name}: its amount is drawn`).toBeGreaterThan(0)
    expect.soft(m.amount, `${name}: the amount is one line`).toBeLessThanOrEqual(28)
    if (cut) expect.soft(m.facts, `${name}: its date and account are one line`).toBeLessThanOrEqual(20)
    expect.soft(m.scroll, `${name}: no horizontal overflow`).toBeLessThanOrEqual(m.client)
    await row.scrollIntoViewIfNeeded()
    await shot(page, `rows-390-${e.id}`)
  })
}

// ─── AC6 ────────────────────────────────────────────────────────────────────────────────────────

const median = (xs: number[]): number => {
  const s = [...xs].sort((a, b) => a - b)
  return s[Math.floor(s.length / 2)]
}

for (const surface of ['transactions', 'recurring'] as const) {
  test(`trimmed rows reach the ruled pitch: ${surface}`, async ({ page }, testInfo) => {
    if (surface === 'transactions') await openTransactions(page)
    else await openRecurring(page)
    const rows = surface === 'transactions' ? page.locator('main').getByTestId('list-sheet').locator('[data-testid="row"]') : entryRows(page)
    const heights = await rows.evaluateAll((all) =>
      all.map((r) => r.getBoundingClientRect().height - parseFloat(getComputedStyle(r).borderTopWidth) - parseFloat(getComputedStyle(r).borderBottomWidth)),
    )
    expect(heights.length, `${surface} rows`).toBeGreaterThan(5)
    expect(median(heights), `median ${surface} row height`).toBeCloseTo(PITCH[testInfo.project.name], 0)
    await shot(page, `pitch-${surface}`)
  })
}


// ─── No row is taller than it was before this change ────────────────────────────────────────────

/** Each row's height (px, box) at `0f24527`, as the AC6 appearance baseline recorded it: by project key, then title, in list order. */
const BEFORE = JSON.parse(fs.readFileSync(fileURLToPath(new URL('./row-content.heights.json', import.meta.url)), 'utf8')) as Record<string, Record<string, number[]>>

/**
 * The one allowance (STU-815): on a phone, a Transactions row that shows an account mark puts the marks and names on
 * their own line under the date, so it may be one 16px meta line taller than recorded. Desktop has none.
 */
const MARKED_ROW_LINE = 16

/**
 * Recurring's allowance (STU-993): a row with a state, a warning or a fact under its date has a line of its own for it, and a
 * long name takes two lines on a phone, so either may be one 16px line taller than recorded.
 */
const OWN_LINE = 16

/** The datasets the baseline was recorded on. */
const recordedRecurring = { ...withStatusStates(household), entries: [...withStatusStates(household).entries, ...limitedRecurring] }
const recordedTransactions = withTagOverflow(withStatusStates(household))

for (const surface of ['recurring', 'transactions'] as const) {
  test(`trimmed rows reach the ruled pitch: no ${surface} row is taller than before`, async ({ page }, testInfo) => {
    const set = surface === 'recurring' ? recordedRecurring : recordedTransactions
    await mockHousehold(page, set)
    await addRoutes(page, [queryRoute<PaginatedResponse<BudgetEntry>>('GET', '/budget-entries/', (q) => budgetEntriesFor(set, q))])
    await page.goto(surface === 'recurring' ? '/allocations?tab=recurring' : '/transactions')
    const rows = surface === 'recurring' ? entryRows(page) : page.locator('[data-transaction-id]')
    await expect(rows.first()).toBeVisible()
    await page.waitForLoadState('networkidle')
    await page.evaluate(() => document.fonts.ready)
    const now = await rows.evaluateAll((all) =>
      all.map((r) => ({
        name: (r.querySelector('[data-row-title], [data-testid="due-name"]')?.textContent ?? '').trim(),
        h: r.getBoundingClientRect().height,
        marked: r.querySelector('[data-row-accounts]') !== null,
        ownLine: r.querySelector('[data-testid="due-notes"]') !== null || (r.querySelector('[data-testid="due-name"]')?.getBoundingClientRect().height ?? 0) > 30,
      })),
    )
    const before = BEFORE[surface === 'recurring' ? testInfo.project.name : `transactions:${testInfo.project.name}`]
    const seen: Record<string, number> = {}
    const taller: string[] = []
    for (const r of now) {
      const i = (seen[r.name] = (seen[r.name] ?? -1) + 1)
      const was = before[r.name]?.[i]
      expect.soft(was, `${r.name} is in the recorded heights`).toBeDefined()
      const allowance = surface === 'transactions' ? (testInfo.project.name === 'phone' && r.marked ? MARKED_ROW_LINE : 0) : r.ownLine ? OWN_LINE : 0
      if (was !== undefined && r.h > was + allowance + 1) taller.push(`${r.name}: ${was}px -> ${r.h}px`)
    }
    // Recurring's groups list 10 entries a page, so their first pages hold some of the recorded rows.
    if (surface === 'recurring') expect(now.length, `${surface} rows`).toBeGreaterThan(5)
    else expect(now.length, `${surface} rows`).toBe(Object.values(before).flat().length)
    expect(taller, `${surface} rows taller than at 0f24527`).toEqual([])
    await shot(page, `no-taller-${surface}`)
  })
}
