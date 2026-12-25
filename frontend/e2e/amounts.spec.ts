// STU-680: money out is ink, money in is green with a sign, and red only means overdue, negative or failed
// (docs/design-system.md, "Amounts"). The API is faked in the browser with the shared household fixture; there is
// no backend.
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, test } from '@playwright/test'
import type { Locator, Page } from '@playwright/test'
import { accountDetailRoutes, budgetEntriesFor, calmHousehold, household, limitedRecurring, mockHousehold } from './support/fixtures/household'
import type { HouseholdData } from './support/fixtures/household'
import { addRoutes, errorRoute, queryRoute } from './support/mockApi'
import type { BudgetEntry, PaginatedResponse } from '@tally-trace/shared'
import { shot } from './support/shot'
import { expandDue, filterDue, entryRows } from './support/transactions'
import { switchTheme } from './support/avatarMenu'

// This spec lives in <repo>/frontend/e2e.
const FRONTEND = fileURLToPath(new URL('..', import.meta.url))
const readFrontend = (rel: string): string => fs.readFileSync(path.join(FRONTEND, rel), 'utf8')
const BASELINE = fileURLToPath(new URL('./amounts-layout.baseline.json', import.meta.url))

// Design-system tokens (docs/design-system.md) as getComputedStyle reports them.
const LIGHT = { ink: 'rgb(22, 36, 28)', ok: 'rgb(42, 100, 64)', danger: 'rgb(174, 42, 32)' }
const DARK = { ink: 'rgb(229, 238, 231)', ok: 'rgb(140, 198, 160)', danger: 'rgb(240, 150, 140)' }
const THEMES = [
  ['light', LIGHT],
  ['dark', DARK],
] as const

const CARD_ID = 15
/** An account below zero. A card's balance is no longer one: its row says what is owed (STU-995). */
const BELOW = '−₱1,250.00'
/** The two places an amount is read. */
const LISTS = ['transactions', 'recurring'] as const
/** Budget envelopes in the fixture at 50, 80 (exactly), 85, 100 (exactly) and 120 percent of their limits, with the fill and track colours the design system gives each level. */
const ENVELOPES = [
  { name: 'Dining out', level: '50%', fill: ['rgb(74, 89, 80)', 'rgb(155, 174, 160)'] },
  { name: 'Transport', level: '80%', fill: ['rgb(135, 80, 0)', 'rgb(228, 176, 98)'] },
  { name: 'Groceries', level: '85%', fill: ['rgb(135, 80, 0)', 'rgb(228, 176, 98)'] },
  { name: 'Utilities', level: '100%', fill: ['rgb(135, 80, 0)', 'rgb(228, 176, 98)'] },
  { name: 'Shopping', level: '120%', fill: ['rgb(174, 42, 32)', 'rgb(240, 150, 140)'] },
] as const
const TRACK = ['rgb(217, 225, 214)', 'rgb(36, 51, 42)'] as const

const fillOf = (el: Locator): Promise<string> => el.evaluate((e) => getComputedStyle(e).backgroundColor)
const colourOf = (el: Locator): Promise<string> => el.evaluate((e) => getComputedStyle(e).color)
const coloursOf = (els: Locator): Promise<string[]> => els.evaluateAll((all) => all.map((e) => getComputedStyle(e).color))
const textsOf = (els: Locator): Promise<string[]> => els.evaluateAll((all) => all.map((e) => (e.textContent ?? '').trim()))

async function open(page: Page, url: string, data: HouseholdData = household): Promise<void> {
  await mockHousehold(page, data)
  await page.goto(url)
}

async function toggleDark(page: Page): Promise<void> {
  await switchTheme(page, 'dark')
}

/** Transactions, once its rows are listed. */
async function openTransactions(page: Page, data: HouseholdData = household): Promise<Locator> {
  await open(page, '/transactions', data)
  await expect(page.getByTestId('transactions-list-card')).toBeVisible()
  const list = page.locator('main')
  await expect(list.locator('article[data-transaction-id]').first()).toBeVisible()
  return list
}

/** Allocations on its Recurring tab, once its entries are listed. */
async function openRecurring(page: Page, data: HouseholdData = household): Promise<Locator> {
  await open(page, '/allocations?tab=recurring', data)
  await expect(entryRows(page).first()).toBeVisible()
  return page.locator('main')
}

const amountOf = (rows: Locator): Locator => rows.locator('p.text-lg.font-bold, [data-testid="due-amount"]')
// A recurring row does not say its type under a heading that does (STU-689), so its group tells the rows apart (STU-993):
// Income holds the income, the next three the expenses and the transfers, and a row of Shared with you says which it is.
const group = (...keys: string[]): string => keys.map((key) => `[data-testid="kind-section-${key}"] [data-testid="due-row"]`).join(', ')
const typed = (scope: Locator, word: RegExp): Locator => scope.locator(`article, ${group('shared')}`).filter({ hasText: word })
const expenseRows = (scope: Locator): Locator => typed(scope, /[Ee]xpense/).or(scope.locator(group('bills', 'subscriptions', 'cards')))
const incomeRows = (scope: Locator): Locator => typed(scope, /[Ii]ncome/).or(scope.locator(group('income')))

/** A viewport screenshot (for overlays), saved under `shot()`'s naming. */
async function viewportShot(page: Page, name: string): Promise<void> {
  const info = test.info()
  const spec = path.basename(info.file).replace(/\.spec\.ts$/, '')
  await page.screenshot({ path: path.join(info.project.outputDir, 'screens', `${spec}-${name}-${info.project.name}.png`), animations: 'disabled' })
}

/**
 * Every visible element inside `main` or a modal whose text or background is painted in the red pencil. A Delete button is the design
 * system's red-pencil outline variant (a destructive action, not an amount), so it is not counted.
 */
const redCount = (page: Page): Promise<number> =>
  page.evaluate(
    (red) =>
      [...document.querySelectorAll('main *, .modal-backdrop *')].filter((e) => {
        const box = e.getBoundingClientRect()
        const inDelete = (e.closest('button')?.textContent ?? '').trim().startsWith('Delete')
        const style = getComputedStyle(e)
        return (style.color === red || style.backgroundColor === red) && box.width > 0 && box.height > 0 && !inDelete
      }).length,
    LIGHT.danger,
  )

test.describe('amount colours (STU-680)', () => {
  for (const surface of LISTS) {
    test(`expenses are ink: ${surface}`, async ({ page }) => {
      const scope = surface === 'transactions' ? await openTransactions(page) : await openRecurring(page)
      const spent = amountOf(expenseRows(scope))
      const count = await spent.count()
      expect(count, `${surface} lists expense rows`).toBeGreaterThan(3)
      expect(await coloursOf(spent), `every ${surface} expense amount is ink`).toEqual(new Array<string>(count).fill(LIGHT.ink))
      await shot(page, `expenses-${surface}`)
    })

    test(`income is green with a sign: ${surface}`, async ({ page }) => {
      const scope = surface === 'transactions' ? await openTransactions(page) : await openRecurring(page)
      const earned = amountOf(incomeRows(scope))
      const count = await earned.count()
      expect(count, `${surface} lists income rows`).toBeGreaterThan(0)
      expect(await coloursOf(earned), `every ${surface} income amount is green`).toEqual(new Array<string>(count).fill(LIGHT.ok))
      expect((await textsOf(earned)).filter((t) => !t.startsWith('+')), `every ${surface} income amount starts with +`).toEqual([])
      await shot(page, `income-${surface}`)
    })
  }

  for (const [name, url] of [
    ['dashboard', '/'],
    ['Transactions', '/transactions'],
    ['Allocations', '/allocations'],
    ['Budgets', '/allocations?tab=budgets'],
  ] as const) {
    test(`red means overdue, negative or failed only: nothing red on a calm ${name}`, async ({ page }) => {
      await open(page, url, calmHousehold)
      await expect(page.locator('main')).toBeVisible()
      await page.waitForLoadState('networkidle')
      expect(await redCount(page), `elements painted in the red pencil on a calm ${name}`).toBe(0)
      await shot(page, `calm-${name.toLowerCase()}`)
    })
  }

  test('red means overdue, negative or failed only: nothing red in a calm budget modal', async ({ page }) => {
    await open(page, '/allocations?tab=budgets', calmHousehold)
    const budget = page.locator('article').filter({ hasText: 'Groceries' }).first()
    await expect(budget).toBeVisible()
    await expect(budget.getByText('Spent this period')).toBeVisible()
    expect(await colourOf(budget.getByText('Spent this period').locator('xpath=following-sibling::span')), 'Spent this period on the card').toBe(LIGHT.ink)
    await budget.click()
    const dialog = page.locator('.modal-backdrop')
    await expect(dialog.getByText(/^Spent/)).toBeVisible()
    expect(await redCount(page), 'elements painted in the red pencil in a calm budget modal').toBe(0)
    await viewportShot(page, 'calm-budget-modal')
  })

  test('red means overdue, negative or failed only: nothing red in a calm transfer with a fee', async ({ page }) => {
    const list = await openTransactions(page, calmHousehold)
    await list.locator('article[data-transaction-id]').filter({ hasText: 'Move to emergency fund' }).click()
    const fee = page.locator('.modal-backdrop').getByText('Transfer Fee')
    await expect(fee).toBeVisible()
    expect(await colourOf(fee.locator('xpath=following-sibling::dd')), 'the transfer fee amount').toBe(LIGHT.ink)
    expect(await redCount(page), 'elements painted in the red pencil in a calm transfer').toBe(0)
    await viewportShot(page, 'calm-transfer')
  })

  test('red means overdue, negative or failed only: the overdue payable is red', async ({ page }) => {
    await open(page, '/')
    const overdue = page.locator('[data-testid="payable-status"][aria-label="Overdue"]').first()
    await expect(overdue).toBeVisible()
    expect(await colourOf(overdue), 'the dashboard overdue payable badge').toBe(LIGHT.danger)
    await shot(page, 'overdue-dashboard')
  })

  test('red means overdue, negative or failed only: the overdue label on Plans is red', async ({ page }) => {
    await open(page, '/allocations?tab=recurring')
    // STU-687: the due list opens collapsed; its rows carry the overdue label.
    await expandDue(page)
    const due = page.getByTestId('due-overdue').first()
    await expect(due).toBeVisible()
    expect(await colourOf(due), 'the due list’s overdue label').toBe(LIGHT.danger)
    await shot(page, 'overdue-plans')
  })

  test('red means overdue, negative or failed only: an account balance below zero is red', async ({ page }) => {
    await open(page, '/accounts', withBalance(household, 11, -1250))
    const balance = page.locator('[data-testid="account-balance"].amount-negative')
    await expect(balance).toHaveText(BELOW)
    expect(await colourOf(balance), 'the balance on Accounts').toBe(LIGHT.danger)
    await shot(page, 'negative-accounts')
  })

  test('red means overdue, negative or failed only: a failed save is red', async ({ page }) => {
    const list = await openTransactions(page)
    const row = list.locator('article[data-transaction-id]').filter({ hasText: 'Posted' }).first()
    const id = await row.getAttribute('data-transaction-id')
    await addRoutes(page, [errorRoute('PUT', `/transactions/${id}`, 500, 'Could not save this change.')])
    await row.click()
    await page.getByRole('button', { name: 'Mark as not posted' }).click()
    const alert = page.getByTestId('transaction-action-error')
    await expect(alert).toBeVisible()
    expect(await colourOf(alert), 'the failed-save alert').toBe(LIGHT.danger)
    await viewportShot(page, 'failed-save')
  })
})

/** What the amount column does on Transactions: tops relative to the first row, the right edge relative to the page body, so what sits above the list does not matter. */
interface RowBox {
  id: number
  top: number
  height: number
  /** Right edge of the amount's rendered text (a DOM Range), not of its box. */
  textRight: number
  /** Top of the amount's rendered text inside its row. */
  textTop: number
  align: string
  /** Shows an account mark (its accounts line, `data-row-accounts`); measured now, not in the baseline. */
  marked?: boolean
}

/**
 * STU-815: on a phone, a Transactions row that shows an account mark puts the marks and names on a line of their own
 * across the row, under the date and the amount, so it is one 16px meta line taller and every row below it starts that
 * much lower. Desktop has none.
 */
const MARKED_LINE = 16
/**
 * STU-815: on a phone, a marked row's figure sits on the title line, centred on its 24px, where the other rows centre it
 * on the title and date lines together (24px + 16px): its text is (40 - 24) / 2 = 8px higher in its row. Desktop has none.
 */
const MARKED_TEXT_TOP = -8

async function rowBoxes(page: Page, list: Locator): Promise<RowBox[]> {
  await page.evaluate(() => document.fonts.ready)
  return list.evaluate((main) => {
    const rows = [...main.querySelectorAll<HTMLElement>('article[data-transaction-id]')]
    const first = rows[0].getBoundingClientRect()
    const left = main.getBoundingClientRect().left
    return rows.map((row) => {
      const r = row.getBoundingClientRect()
      const el = row.querySelector<HTMLElement>('p.text-lg.font-bold')
      const range = document.createRange()
      if (el) range.selectNodeContents(el)
      const t = range.getBoundingClientRect()
      return {
        id: Number(row.dataset.transactionId),
        top: Math.round(r.top - first.top),
        height: Math.round(r.height),
        textRight: Math.round(t.right - left),
        textTop: Math.round(t.top - r.top),
        align: el ? getComputedStyle(el).textAlign : '',
        marked: row.querySelector('[data-row-accounts]') !== null,
      }
    })
  })
}

test('amount styling preserves transaction layout', async ({ page }, testInfo) => {
  const list = await openTransactions(page)
  const boxes = await rowBoxes(page, list)
  await shot(page, 'layout')
  // `AMOUNTS_RECORD=1` rewrites the baseline: it is recorded once, on the PR base, before the amounts are restyled.
  const project = testInfo.project.name
  if (process.env.AMOUNTS_RECORD) {
    const all = fs.existsSync(BASELINE) ? (JSON.parse(fs.readFileSync(BASELINE, 'utf8')) as Record<string, RowBox[]>) : {}
    all[project] = boxes
    fs.writeFileSync(BASELINE, `${JSON.stringify(all, null, 2)}\n`)
    return
  }
  const base = (JSON.parse(fs.readFileSync(BASELINE, 'utf8')) as Record<string, RowBox[]>)[project]
  expect(base?.length, 'the baseline has rows for this project').toBeGreaterThan(5)
  expect(boxes.map((b) => b.id), 'row order').toEqual(base.map((b) => b.id))
  expect(boxes.map((b) => b.align), 'the amount keeps its text-align').toEqual(base.map((b) => b.align))
  // On a phone each marked row above a row moves it down one marked line, a marked row is that much taller, and its
  // figure sits on its title line.
  const line = project === 'phone' ? MARKED_LINE : 0
  const textTop = project === 'phone' ? MARKED_TEXT_TOP : 0
  const allowance = (key: 'top' | 'height' | 'textRight' | 'textTop', i: number): number =>
    key === 'top'
      ? line * boxes.slice(0, i).filter((b) => b.marked).length
      : key === 'height' && boxes[i].marked
        ? line
        : key === 'textTop' && boxes[i].marked
          ? textTop
          : 0
  const near = (key: 'top' | 'height' | 'textRight' | 'textTop'): number[] => boxes.map((b, i) => b[key] - base[i][key] - allowance(key, i))
  expect(Math.max(...near('top').map(Math.abs)), 'row spacing: largest shift of a row from its base position').toBeLessThanOrEqual(1)
  expect(Math.max(...near('height').map(Math.abs)), 'row height: largest change from base').toBeLessThanOrEqual(1)
  expect(Math.max(...near('textRight').map(Math.abs)), 'amount column alignment: largest shift of the text right edge').toBeLessThanOrEqual(1)
  expect(Math.max(...near('textTop').map(Math.abs)), 'amount text position inside its row: largest shift').toBeLessThanOrEqual(1)
})

for (const surface of ['transactions', 'accounts'] as const) {
  test(`amount colours hold in dark: ${surface}`, async ({ page }) => {
    if (surface === 'transactions') {
      const list = await openTransactions(page)
      await toggleDark(page)
      expect(await colourOf(amountOf(expenseRows(list)).first()), 'an expense amount in dark').toBe(DARK.ink)
      expect(await colourOf(amountOf(incomeRows(list)).first()), 'an income amount in dark').toBe(DARK.ok)
    } else {
      await open(page, '/accounts', withBalance(household, 11, -1250))
      await toggleDark(page)
      const below = page.locator('[data-testid="account-balance"].amount-negative')
      await expect(below).toHaveText(BELOW)
      expect(await colourOf(below), 'a negative balance in dark').toBe(DARK.danger)
    }
    await shot(page, `dark-${surface}`)
  })
}

test.describe('envelope bars', () => {
  for (const surface of ['dashboard', 'Allocations'] as const) {
    for (const [theme] of THEMES) {
      for (const envelope of ENVELOPES) {
        test(`envelope bars are red only over budget: ${surface}, ${envelope.name} at ${envelope.level}, ${theme}`, async ({ page }) => {
          const index = theme === 'light' ? 0 : 1
          await open(page, surface === 'dashboard' ? '/' : '/allocations?tab=budgets')
          if (theme === 'dark') await toggleDark(page)
          const row = surface === 'dashboard'
            ? page.getByTestId('envelope-row').filter({ hasText: envelope.name })
            : page.locator('article').filter({ hasText: envelope.name })
          const fill = row.getByTestId('budget-usage-fill')
          if (surface === 'Allocations' && envelope.level === '120%') {
            // An overspent envelope draws no bar on the Allocations card; it says how far over, in the danger tone (STU-798).
            await expect(fill).toHaveCount(0)
            const over = row.getByTestId('card-over')
            await expect(over).toBeVisible()
            expect(await colourOf(over), `the over line on Allocations in ${theme}`).toBe((theme === 'light' ? LIGHT : DARK).danger)
            await shot(page, `envelope-allocations-120-${theme}`)
            return
          }
          await expect(fill).toBeVisible()
          await expect.poll(() => fillOf(fill), { message: `the ${envelope.level} fill on ${surface} in ${theme}` }).toBe(envelope.fill[index])
          await expect.poll(() => fillOf(row.getByTestId('budget-usage-track')), { message: `the track at ${envelope.level} on ${surface} in ${theme}` }).toBe(TRACK[index])
          await shot(page, `envelope-${surface.toLowerCase()}-${envelope.level.replace('%', '')}-${theme}`)
        })
      }
    }
  }
})

/** `data` with one account's balance changed. */
const withBalance = (data: HouseholdData, id: number, balance: number): HouseholdData => ({
  ...data,
  accounts: data.accounts.map((a) => (a.id === id ? { ...a, balance } : a)),
})

test.describe('amount classes', () => {
  test('amount colour is a class, not a selector shim: source', async ({ page }) => {
    await page.goto('about:blank')
    const css = readFrontend('src/assets/index.css')
    expect(css.includes('article .text-lg.font-bold.text-danger'), 'the stylesheet has no render-shim selector').toBe(false)
    for (const cls of ['amount-out', 'amount-in', 'amount-negative']) {
      expect(css, `the stylesheet defines .${cls}`).toMatch(new RegExp(`\\.${cls}\\s*\\{`))
    }
    // The Transactions page's dialogs live in their own files (STU-893), and its row labels (STU-894): the colour scans
    // read them with the route; the import and count checks read the route alone, except that the row labels' module
    // (`transactionMeta.ts`) now holds the row amount's helper import and class call.
    const transactionDialogs = [
      'src/components/transactions/useTransactionDialogs.ts',
      'src/components/transactions/TransactionActionsModal.tsx',
      'src/components/transactions/TransactionFormModal.tsx',
      'src/components/transactions/transactionMeta.ts',
    ]
    const helperSource = (site: string): string =>
      readFrontend(site === 'src/pages/Transactions.tsx' ? 'src/components/transactions/transactionMeta.ts' : site)
    const colourSource = (site: string): string =>
      site === 'src/pages/Transactions.tsx' ? [site, ...transactionDialogs].map(readFrontend).join('\n') : readFrontend(site)
    const transactions = colourSource('src/pages/Transactions.tsx')
    expect(/amountClass\s*=[^;]{0,400}text-danger/.test(transactions), 'transactions.tsx has no amountClass choosing text-danger').toBe(false)
    // Every call site in the ticket's Scope renders through the shared helper, and none picks text-ok or text-danger for an amount itself.
    const sites = [
      'src/pages/Transactions.tsx',
      'src/pages/Allocations.tsx',
      'src/components/plans/recurringItem.ts',
      'src/pages/Home.tsx',
      'src/pages/Accounts.tsx',
      'src/components/AccountTransactionList.tsx',
      'src/components/transactions/UpcomingOccurrenceRow.tsx',
    ]
    const lines = (source: string, pattern: RegExp): string[] => source.split('\n').filter((l) => pattern.test(l))
    const count = (source: string, pattern: RegExp): number => (source.match(pattern) ?? []).length
    for (const site of sites) {
      expect(helperSource(site), `${site} imports the shared amount helper`).toMatch(/from '(\.\.\/)+utils\/amount'/)
      const source = colourSource(site)
      expect(lines(source, /text-danger/).filter((l) => /usedAmount|current_amount|transferFeeLabel|amountLabel|amountClass|expenses|entry_type|transaction_type|direction|formatAmount|formatBalance/.test(l)), `${site}: no amount is coloured text-danger directly`).toEqual([])
      expect(lines(source, /text-ok/).filter((l) => /amountLabel|entry_type|transaction_type|direction|formatAmount|formatBalance/.test(l) || (site !== 'src/pages/Home.tsx' && /balance/i.test(l))), `${site}: no amount or balance is coloured text-ok directly`).toEqual([])
    }
    // Per site: the amount markup takes its class from the helper, and only from the helper. Any literal colour
    // beside an amount's markup, or a lost helper call, fails here even when the rendered colour is unchanged.
    const amountMarkup = /(text-lg font-bold|text-2xl font-bold \$\{|usedAmount\)|current_amount\)|Transfer Fee|transferFeeLabel|upcoming-occurrence-amount|account-transaction-amount)/
    const sourceOf = Object.fromEntries(sites.map((site) => [site, helperSource(site)] as const))
    for (const site of sites) {
      const literal = lines(colourSource(site), /className=/).filter((l) => amountMarkup.test(l) && /\btext-(ok|ink|danger|body|muted)\b/.test(l) && !/row\.amount|format\(allocation\.current_amount\)|current_amount(, \w+\.currency)?\)\}<\/p>/.test(l))
      expect(literal, `${site}: no amount element names a literal text colour`).toEqual([])
    }
    const expectCalls = (site: string, pattern: RegExp, n: number, what: string): void => {
      expect(count(sourceOf[site], pattern), `${site}: ${what}`).toBe(n)
    }
    expectCalls('src/components/plans/recurringItem.ts', /className: amountClass\(/g, 2, 'both recurring entry amounts take amountClass(')
    expect(count(readFrontend('src/components/due/DueRow.tsx'), /<DueRowAmount [^>]*className=\{item\.amount\.className\}/g), 'the due row draws what it is given').toBe(1)
    // The budget card and snapshot dialog share one figures block (STU-798), which owns the Spent amount.
    expect(count(readFrontend('src/components/BudgetFigures.tsx'), /font-semibold \$\{amountClass\('out'\)\}`\}[^\n]*data-testid=\{hook\('spent'\)\}/g), 'the budget card and modal Spent amount is amount-out').toBe(1)
    expectCalls('src/components/plans/recurringItem.ts', /formatAmount\(/g, 3, 'both recurring entry amounts, and a next one that differs, are formatted with formatAmount(')
    expectCalls('src/pages/Transactions.tsx', /const amountClassName = amountClass\(amountKind\)/g, 1, 'the row class comes from amountClass(amountKind)')
    expect(count(readFrontend('src/components/transactions/TransactionActionsModal.tsx'), /\$\{actionMeta\?\.amountClass \?\? ''\} font-medium/g), 'the action modal Amount row uses the row class').toBe(1)
    expect(count(readFrontend('src/components/transactions/TransactionActionsModal.tsx'), /text-right \$\{amountClass\('out'\)\}`\}>\{actionTransferMeta\.transferFeeLabel/g), 'the transfer fee is amount-out').toBe(1)
    // A row of the Accounts list writes its balance from balanceWords(, and only an account below zero is red (STU-995).
    const row = readFrontend('src/components/account/AccountRow.tsx')
    expect(count(row, /balanceWords\(account\)/g), 'the row balance takes its words from balanceWords(').toBe(1)
    // An account's page writes its balance from balanceWords(, on the dark ground's own ink and red (STU-995).
    const panel = readFrontend('src/components/account/BalancePanel.tsx')
    expect(count(panel, /balanceWords\(account\)/g), 'the account page balance takes its words from balanceWords(').toBe(1)
    expect(count(panel, /\$\{negative \? 'text-on-spine-danger' : 'text-ink'\}/g), 'the account page balance is red only below zero').toBe(1)
    expectCalls('src/components/AccountTransactionList.tsx', /const amountClassName = amountClass\(leg\.effectKnown && leg\.direction === 'in' \? 'in' : 'out'\)/g, 1, 'the row amount takes amountClass(')
    expectCalls('src/components/transactions/UpcomingOccurrenceRow.tsx', /const amountClassName = amountClass\(/g, 1, 'the occurrence amount takes amountClass(')
    expectCalls('src/pages/Home.tsx', /color: amountClass\('out'\)/g, 1, 'Total expenses takes amountClass(')
    const helper = readFrontend('src/utils/amount.ts')
    expect(helper, 'the helper maps out, in and negative to the three classes').toMatch(/'amount-out'[\s\S]*'amount-in'[\s\S]*'amount-negative'/)
    await shot(page, 'classes-source')
  })

  /** The semantic class an amount carries (`amount-*`), or '' when it names none. */
  const semanticOf = (els: Locator): Promise<string[]> =>
    els.evaluateAll((all) => all.map((e) => [...e.classList].filter((c) => c.startsWith('amount-')).join(' ')))
  const same = (n: number, cls: string): string[] => new Array<string>(n).fill(cls)

  test('amount colour is a class, not a selector shim: recurring entries', async ({ page }) => {
    const main = await openRecurring(page)
    const full = main.locator('[data-testid="due-row"]:not([data-view="limited"])')
    for (const [kind, cls] of [['Income', 'amount-in'], ['Expense', 'amount-out']] as const) {
      const amounts = amountOf(kind === 'Income' ? incomeRows(main).and(full) : expenseRows(main).and(full))
      const count = await amounts.count()
      expect(count, `the full renderer lists recurring ${kind} entries`).toBeGreaterThan(0)
      expect(await semanticOf(amounts), `every full recurring ${kind} amount`).toEqual(same(count, cls))
    }
    await shot(page, 'classes-recurring')
  })

  test('amount colour is a class, not a selector shim: limited recurring entries', async ({ page }) => {
    await mockHousehold(page)
    const withLimited = { ...household, entries: [...household.entries, ...limitedRecurring] }
    await addRoutes(page, [queryRoute<PaginatedResponse<BudgetEntry>>('GET', '/budget-entries/', (q) => budgetEntriesFor(withLimited, q))])
    await page.goto('/allocations?tab=recurring')
    const limited = page.locator('[data-testid="due-row"][data-view="limited"]')
    await expect(limited.first()).toBeVisible()
    expect(await limited.count(), 'the limited renderer lists both entries').toBe(2)
    for (const [kind, cls] of [['Income', 'amount-in'], ['Expense', 'amount-out']] as const) {
      const amounts = amountOf(limited.filter({ hasText: new RegExp(`Recurring ${kind.toLowerCase()}`) }))
      expect(await semanticOf(amounts), `the limited recurring ${kind} amount`).toEqual([cls])
    }
    expect(await textsOf(amountOf(limited.filter({ hasText: /Recurring income/ }))), 'the limited income amount starts with +').toEqual(['+₱3,500.00'])
    await shot(page, 'classes-limited-recurring')
  })

  test('amount colour is a class, not a selector shim: budget card spent', async ({ page }) => {
    await open(page, '/allocations?tab=budgets')
    const spent = page.getByText('Spent this period').locator('xpath=following-sibling::span')
    await expect(spent.first()).toBeVisible()
    const count = await spent.count()
    expect(count, 'the Budgets tab lists budget cards').toBeGreaterThan(2)
    expect(await semanticOf(spent), 'every budget card Spent amount').toEqual(same(count, 'amount-out'))
    await shot(page, 'classes-budget-card')
  })

  test('amount colour is a class, not a selector shim: budget modal spent', async ({ page }) => {
    await open(page, '/allocations?tab=budgets')
    await page.locator('article').filter({ hasText: 'Groceries' }).first().click()
    const spent = page.getByTestId('snapshot-spent')
    await expect(spent).toBeVisible()
    expect(await semanticOf(spent), 'the budget modal Spent amount').toEqual(['amount-out'])
    await viewportShot(page, 'classes-budget-modal')
  })

  for (const [kind, description, cls] of [
    ['expense', 'Puregold weekly groceries', 'amount-out'],
    ['income', 'Logo design, Kapé Co.', 'amount-in'],
  ] as const) {
    test(`amount colour is a class, not a selector shim: transaction modal ${kind}`, async ({ page }) => {
      const list = await openTransactions(page)
      await list.locator('article[data-transaction-id]').filter({ hasText: description }).click()
      const amount = page.locator('.modal-backdrop').getByText('Amount', { exact: true }).locator('xpath=following-sibling::dd')
      await expect(amount).toBeVisible()
      expect(await semanticOf(amount), `the modal Amount row for an ${kind}`).toEqual([cls])
      await viewportShot(page, `classes-transaction-modal-${kind}`)
    })
  }

  test('amount colour is a class, not a selector shim: transfer fee', async ({ page }) => {
    const list = await openTransactions(page)
    await list.locator('article[data-transaction-id]').filter({ hasText: 'Move to emergency fund' }).click()
    const fee = page.locator('.modal-backdrop').getByText('Transfer Fee').locator('xpath=following-sibling::dd')
    await expect(fee).toBeVisible()
    expect(await semanticOf(fee), 'the transfer fee amount').toEqual(['amount-out'])
    await viewportShot(page, 'classes-transfer-fee')
  })

  test('amount colour is a class, not a selector shim: Accounts list balances', async ({ page }) => {
    await open(page, '/accounts', withBalance(household, 11, -1250))
    const balances = page.locator('main [data-testid="account-balance"]')
    await expect(balances.first()).toBeVisible()
    const classes = await semanticOf(balances)
    expect(classes.length, 'Accounts lists a balance per account').toBe(household.accounts.length)
    expect(classes.filter((c) => c === 'amount-negative').length, 'one balance below zero').toBe(1)
    expect(classes.filter((c) => c === 'amount-out').length, 'every other balance is amount-out').toBe(household.accounts.length - 1)
    await shot(page, 'classes-accounts-balances')
  })

  // STU-995: an account's page has its balance on the bars' dark ground, in that ground's ink. Red is for an account below
  // zero, and what a card or a loan owes isn't.
  for (const [id, label, balance, red] of [[11, 'a positive balance', undefined, false], [11, 'a balance below zero', -1250, true], [15, 'an owed card', undefined, false]] as const) {
    test(`amount colour is a class, not a selector shim: account detail, ${label}`, async ({ page }) => {
      const data = balance === undefined ? household : withBalance(household, id, balance)
      await mockHousehold(page, data)
      await addRoutes(page, accountDetailRoutes(data, id))
      await page.goto(`/accounts/${id}`)
      const detail = page.getByTestId('account-detail-balance')
      await expect(detail).toBeVisible()
      expect(await detail.evaluate((e) => e.classList.contains('text-on-spine-danger')), `the detail balance (${label})`).toBe(red)
      await shot(page, `classes-account-detail-${label.replace(/ /g, '-')}`)
    })
  }

  test('amount colour is a class, not a selector shim: card and account transactions', async ({ page }) => {
    await mockHousehold(page)
    await addRoutes(page, [...accountDetailRoutes(household, CARD_ID), ...accountDetailRoutes(household, 11)])
    await page.goto(`/accounts/${CARD_ID}`)
    const debits = page.locator('[data-testid="account-transaction"][data-direction="out"]').getByTestId('account-transaction-amount')
    await expect(debits.first()).toBeVisible()
    expect(await semanticOf(debits), 'every card debit').toEqual(same(await debits.count(), 'amount-out'))
    await shot(page, 'classes-card-debits')
    await page.goto('/accounts/11')
    const credits = page.locator('[data-testid="account-transaction"][data-direction="in"]').getByTestId('account-transaction-amount')
    await expect(credits.first()).toBeVisible()
    expect(await semanticOf(credits), 'every payroll credit').toEqual(same(await credits.count(), 'amount-in'))
    expect((await textsOf(credits)).filter((t) => !t.startsWith('+')), 'every credit starts with +').toEqual([])
    await shot(page, 'classes-account-credits')
  })

  test('amount colour is a class, not a selector shim: upcoming occurrences', async ({ page }) => {
    await open(page, '/allocations?tab=recurring')
    await expandDue(page)
    await filterDue(page, 'upcoming')
    const amounts = page.getByTestId('due-panel-upcoming').getByTestId('due-amount')
    await expect(amounts.first()).toBeVisible()
    const count = await amounts.count()
    expect(count, 'Upcoming lists occurrences').toBeGreaterThan(2)
    const texts = await textsOf(amounts)
    const classes = await semanticOf(amounts)
    expect(classes.filter((c, i) => c !== (texts[i].startsWith('+') ? 'amount-in' : 'amount-out')), 'each occurrence amount takes the class its sign says').toEqual([])
    expect(new Set(classes), 'Upcoming shows both income and expense occurrences').toEqual(new Set(['amount-in', 'amount-out']))
    await shot(page, 'classes-upcoming')
  })

  test('amount colour is a class, not a selector shim: rendered', async ({ page }) => {
    const list = await openTransactions(page)
    const classes = await amountOf(list.locator('article')).evaluateAll((all) => all.map((e) => [...e.classList].filter((c) => c.startsWith('amount-')).join(' ')))
    expect(classes.filter((c) => c === ''), 'every Transactions amount carries a semantic class').toEqual([])
    expect(new Set(classes), 'Transactions amounts use amount-out and amount-in').toEqual(new Set(['amount-out', 'amount-in']))
    await shot(page, 'classes-transactions')
  })

  for (const [theme, want] of THEMES) {
    test(`dashboard and card expenses are ink: dashboard, ${theme}`, async ({ page }) => {
      await open(page, '/')
      if (theme === 'dark') await toggleDark(page)
      const total = page.getByTestId('period-expenses')
      await expect(total).toBeVisible()
      await expect(total).toHaveClass(/amount-out/)
      // STU-994: the panel has the bars' dark ground in both themes, so its ink is `on-spine`.
      expect(await colourOf(total), `Total expenses in ${theme}`).toBe('rgb(232, 239, 232)')
      await shot(page, `expenses-dashboard-${theme}`)
    })

    test(`dashboard and card expenses are ink: card, ${theme}`, async ({ page }) => {
      await mockHousehold(page)
      await addRoutes(page, accountDetailRoutes(household, CARD_ID))
      await page.goto(`/accounts/${CARD_ID}`)
      if (theme === 'dark') await toggleDark(page)
      const debits = page.locator('[data-testid="account-transaction"][data-direction="out"]').getByTestId('account-transaction-amount')
      await expect(debits.first()).toBeVisible()
      const count = await debits.count()
      expect(count, 'the card lists debits').toBeGreaterThan(3)
      expect(await coloursOf(debits), `every card debit in ${theme}`).toEqual(new Array<string>(count).fill(want.ink))
      expect(await debits.evaluateAll((all) => all.filter((e) => !e.classList.contains('amount-out')).length), 'every card debit uses amount-out').toBe(0)
      await shot(page, `expenses-card-${theme}`)
    })

    test(`negative balances are signed danger amounts: accounts, ${theme}`, async ({ page }) => {
      await open(page, '/accounts', withBalance(household, 11, -1250))
      if (theme === 'dark') await toggleDark(page)
      const below = page.locator('[data-testid="account-balance"].amount-negative')
      await expect(below).toHaveText(BELOW)
      expect(await colourOf(below), `the balance on Accounts in ${theme}`).toBe(want.danger)
      await shot(page, `negative-accounts-${theme}`)
    })

    test(`an account below zero is a signed danger amount on its page, ${theme}`, async ({ page }) => {
      const data = withBalance(household, 11, -1250)
      await mockHousehold(page, data)
      await addRoutes(page, accountDetailRoutes(data, 11))
      await page.goto('/accounts/11')
      if (theme === 'dark') await toggleDark(page)
      const detail = page.getByTestId('account-detail-balance')
      await expect(detail).toHaveText('−₱1,250.00')
      // The panel has the bars' dark ground in both themes, and its own red.
      expect(await colourOf(detail), `the balance in ${theme}`).toBe('rgb(240, 150, 140)')
      await shot(page, `negative-account-${theme}`)
    })

    test(`non-negative balances are ink: accounts, ${theme}`, async ({ page }) => {
      await open(page, '/accounts')
      if (theme === 'dark') await toggleDark(page)
      const balances = page.locator('[data-testid="account-balance"].amount-out')
      await expect(balances.first()).toBeVisible()
      const count = await balances.count()
      expect(count, 'Accounts lists non-negative balances').toBeGreaterThan(3)
      expect(await coloursOf(balances), `every non-negative balance in ${theme}`).toEqual(new Array<string>(count).fill(want.ink))
      await shot(page, `balances-ink-${theme}`)
    })
  }
})
