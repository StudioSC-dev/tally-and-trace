// STU-990: the form for a new entry belongs to the app's frame. What it sends is compared with what it sent at aacefca3,
// before it moved there; `add-entry.baseline.json` was recorded once on that commit with `ADD_ENTRY_RECORD=1` (one
// worker, desktop), which also kept the draft that build stored for a refused save. The API is faked in the browser.
import fs from 'node:fs'
import { fileURLToPath } from 'node:url'
import { expect, test } from '@playwright/test'
import type { Locator, Page, Request } from '@playwright/test'
import type { DescriptionSuggestion, FullTransaction, Transaction } from '@tally-trace/shared'
import { chooseAccount, openAccountList } from './support/accountSelect'
import { addButton, endMoves } from './support/add'
import { openAvatarMenu } from './support/avatarMenu'
import { dialogRoutes, openPage } from './support/dialogs'
import { amountBox, currencySelect, descriptionBox, entryForm, entryPanel, moreOptions, openEdit, openMore, postedSwitch, saveButton, setPosted } from './support/entryForm'
import { chooseFromRow, expandDue, pastDouble } from './support/transactions'
import { loadEnvelopes, mockEnvelopes, showsEnvelopes } from './support/envelopes'
import { changeEveryPage, EVERY_PAGE, mockEveryPage } from './support/everyPage'
import { accountDetailRoutes, acct, editorPerms, emptyHousehold, household, HOUSEHOLD_NOW, housingLoan, noAccountsHousehold, tripTag, viewerEmptyHousehold, withBalance, withLoan } from './support/fixtures/household'
import type { HouseholdData } from './support/fixtures/household'
import { addRoutes, apiRoute, errorRoute, loginRoute } from './support/mockApi'
import { moved, recordMotion } from './support/pageRules'
import { recordWords, REFUSED, saveServer, saveToast, slowReplies, stopClock, stored, words } from './support/saves'
import type { SaveServer, Try } from './support/saves'
import { standInView } from './support/seenView'
import { FIELD, chooseIn, expectValue } from './support/select'
import { useStrictApp } from './support/strictApp'
import { asked, discard, keepEditing } from './support/unsaved'

test.use({ timezoneId: 'Asia/Manila' })

const BASELINE = fileURLToPath(new URL('./add-entry.baseline.json', import.meta.url))
const RECORD = process.env.ADD_ENTRY_RECORD === '1'

// ─── The form ───────────────────────────────────────────────────────────────────────────────────

const formOf = entryForm

async function openForm(page: Page): Promise<Locator> {
  await addButton(page).click()
  const form = formOf(page)
  await expect(form).toHaveCount(1)
  return form
}

async function chooseCategory(form: Locator, name: string): Promise<void> {
  const field = form.locator('[data-field="category_id"]')
  await field.getByRole('button', { name: /^Change/ }).click()
  await field.getByRole('button', { name, exact: true }).last().click()
}

interface Kind {
  name: string
  url: string
  fill: (form: Locator) => Promise<void>
  /** What the form shows of what was typed, once a refused save is reopened. */
  typed: (form: Locator) => Promise<void>
}

const describe = (form: Locator, text: string): Promise<void> => descriptionBox(form).fill(text)
const amounts = (form: Locator): Locator => form.locator('input[type="number"][placeholder="0.00"]')
const total = (form: Locator): Locator => form.getByRole('textbox', { name: 'Purchase total' })
const account = (form: Locator, field = 'account_id'): Locator => form.locator(`[data-field="${field}"]`)

const KINDS: readonly Kind[] = [
  {
    name: 'an expense',
    url: '/transactions/',
    fill: async (form) => {
      await describe(form, 'Lunch with Lia')
      await chooseAccount(form, 'account_id', 'GCash')
      await chooseCategory(form, 'Dining out')
      await amounts(form).first().fill('420.5')
    },
    typed: async (form) => {
      await expect(descriptionBox(form)).toHaveValue('Lunch with Lia')
      await expect(account(form)).toContainText('GCash')
      await expect(form.locator('[data-field="category_id"]')).toContainText('Dining out')
      await expect(form.locator('#transaction-amount')).toHaveValue('420.5')
    },
  },
  {
    name: 'an income',
    url: '/transactions/',
    fill: async (form) => {
      await form.getByRole('button', { name: 'Income', exact: true }).click()
      await describe(form, 'Sold the old desk')
      await chooseAccount(form, 'account_id', 'BPI Payroll')
      await amounts(form).first().fill('1500')
      await form.getByTestId('transaction-date').fill('2026-03-10')
    },
    typed: async (form) => {
      await expect(form.getByRole('button', { name: 'Income', exact: true })).toHaveAttribute('aria-pressed', 'true')
      await expect(descriptionBox(form)).toHaveValue('Sold the old desk')
      await expect(form.getByTestId('transaction-date')).toHaveValue('2026-03-10')
      await expect(form.locator('#transaction-amount')).toHaveValue('1500')
    },
  },
  {
    name: 'a transfer',
    url: '/transactions/',
    fill: async (form) => {
      await form.getByRole('button', { name: 'Transfer', exact: true }).click()
      await describe(form, 'Top up')
      await chooseAccount(form, 'account_id', 'BPI Payroll')
      // Kept for the next one, and picking it again would clear it.
      if (!(await account(form, 'transfer_to_account_id').innerText()).includes('GCash')) await chooseAccount(form, 'transfer_to_account_id', 'GCash')
      await openMore(form)
      await form.locator('[data-field="transfer_fee"]').fill('15')
      await form.locator('#transaction-amount').fill('2000')
    },
    typed: async (form) => {
      await expect(descriptionBox(form)).toHaveValue('Top up')
      await expect(account(form)).toContainText('BPI Payroll')
      await expect(account(form, 'transfer_to_account_id')).toContainText('GCash')
      await expect(form.locator('[data-field="transfer_fee"]')).toHaveValue('15')
      await expect(form.locator('#transaction-amount')).toHaveValue('2000')
    },
  },
  {
    name: 'a repeating entry',
    url: '/transactions/repeating',
    fill: async (form) => {
      await describe(form, 'Gym membership')
      await chooseAccount(form, 'account_id', 'BPI Payroll')
      await amounts(form).first().fill('1800')
      await openMore(form)
      await form.getByTestId('repeat-toggle').check()
    },
    typed: async (form) => {
      await expect(descriptionBox(form)).toHaveValue('Gym membership')
      await expect(form.locator('#transaction-amount')).toHaveValue('1800')
      await expect(form.getByTestId('repeat-toggle')).toBeChecked()
    },
  },
  {
    name: 'an installment plan',
    url: '/transactions/repeating',
    fill: async (form) => {
      await describe(form, 'Washing machine')
      await chooseAccount(form, 'account_id', 'HSBC Red Mastercard')
      await openMore(form)
      await form.getByTestId('installment-toggle').check()
      await total(form).fill('10000')
      await form.getByTestId('installment-months-6').click()
    },
    typed: async (form) => {
      await expect(descriptionBox(form)).toHaveValue('Washing machine')
      await expect(total(form)).toHaveValue('10000')
      await expect(form.getByTestId('installment-summary-months')).toHaveText('6 months')
    },
  },
  {
    name: 'an installment plan that starts later',
    url: '/budget-entries/',
    fill: async (form) => {
      await describe(form, 'Air conditioner')
      await chooseAccount(form, 'account_id', 'HSBC Red Mastercard')
      await openMore(form)
      await form.getByTestId('installment-toggle').check()
      await total(form).fill('10000')
      await form.getByTestId('installment-months-3').click()
      await form.getByTestId('installment-defer-toggle').check()
    },
    typed: async (form) => {
      await expect(descriptionBox(form)).toHaveValue('Air conditioner')
      await expect(total(form)).toHaveValue('10000')
      await expect(form.getByTestId('installment-summary-months')).toHaveText('3 months')
      await expect(form.getByTestId('installment-defer-toggle')).toBeChecked()
    },
  },
]

// ─── What it sends ──────────────────────────────────────────────────────────────────────────────

interface Sent {
  method: string
  address: string
  body: unknown
  key: string | undefined
}

/** Every write the page sends, as it goes out. */
function watchWrites(page: Page): Sent[] {
  const sent: Sent[] = []
  page.on('request', (request: Request) => {
    const url = new URL(request.url())
    if (request.method() === 'GET' || !url.pathname.startsWith('/api/v1/')) return
    sent.push({
      method: request.method(),
      address: `${url.pathname}${url.search}`,
      body: request.postDataJSON() as unknown,
      key: request.headers()['idempotency-key'],
    })
  })
  return sent
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const REFUSAL = 'Made-up refusal'
const OUTBOX_KEY = 'tt.outbox.v1.1'

/** Has the server turn down every new entry sent to `path`. */
async function refuse(page: Page, path: string): Promise<void> {
  await page.route(
    (url) => url.pathname === `/api/v1${path}`,
    (route) => (route.request().method() === 'POST' ? route.fulfill({ status: 422, json: { detail: REFUSAL } }) : route.fallback()),
  )
}

/** One kind of entry at aacefca3: what "Save, add another" then Save sent, and what a refused save stored. */
interface Recorded {
  first: Omit<Sent, 'key'>
  second: Omit<Sent, 'key'>
  stored: string
}

const baseline: Record<string, Recorded> = fs.existsSync(BASELINE)
  ? (JSON.parse(fs.readFileSync(BASELINE, 'utf8')) as Record<string, Recorded>)
  : {}

/** One save of each of `ONE_SAVES`. */
const ONE_BASELINE = fileURLToPath(new URL('./add-entry-one.baseline.json', import.meta.url))
const one: Record<string, Omit<Sent, 'key'>> = fs.existsSync(ONE_BASELINE)
  ? (JSON.parse(fs.readFileSync(ONE_BASELINE, 'utf8')) as Record<string, Omit<Sent, 'key'>>)
  : {}

for (const kind of KINDS) {
  test(`sends the same as before: ${kind.name}`, async ({ page }) => {
    await openPage(page, '/transactions', 'Activity')
    const sent = watchWrites(page)
    const form = await openForm(page)
    await kind.fill(form)
    await form.getByTestId('save-and-add-another').click()
    await expect.poll(() => sent.length).toBe(1)
    await expect(descriptionBox(form), 'the form is cleared for the next one').toHaveValue('')
    await kind.fill(form)
    await saveButton(form).click()
    await expect(form).toHaveCount(0)
    await expect.poll(() => sent.length).toBe(2)
    await page.waitForLoadState('networkidle')
    expect(sent, 'nothing else is written').toHaveLength(2)
    for (const { key } of sent) expect(key).toMatch(UUID)
    expect(sent[0].key, 'each save has its own key').not.toBe(sent[1].key)
    const [first, second] = sent.map(({ method, address, body }) => ({ method, address, body }))
    if (RECORD) {
      await refuse(page, kind.url)
      await slowReplies(page)
      await kind.fill(await openForm(page))
      await saveButton(form).click()
      await expect(page.locator('[data-testid="save-toast"][data-state="failed"]')).toBeVisible()
      const stored = await page.evaluate((key) => window.localStorage.getItem(key), OUTBOX_KEY)
      if (!stored) throw new Error('nothing was stored')
      baseline[kind.name] = { first, second, stored }
      fs.writeFileSync(BASELINE, `${JSON.stringify(baseline, null, 2)}\n`)
      return
    }
    expect({ first, second }).toEqual({ first: baseline[kind.name].first, second: baseline[kind.name].second })
  })
}

// Currencies, plans, loans and changes, one save of each, as at eee18d36, before the form had one box for the amount.

const DOLLARS = acct({ id: 31, name: 'Dollar savings', account_type: 'savings', balance: 1250, currency: 'USD' })
/** A row the reader may change in full, on GCash. */
const ownRow = (id: number, description: string, extra: Partial<FullTransaction>): FullTransaction => ({
  ...(household.transactions.find((t) => t.view === 'full' && t.description === 'Grab to Makati') as FullTransaction),
  id,
  description,
  permissions: { can_post: true, can_edit: true, can_delete: true, can_revert: false, can_tag: true },
  ...extra,
})
const ROWS = {
  posted: ownRow(7001, 'Water refill', { amount: 180, projected_amount: 150, projected_currency: 'PHP', posting_date: '2026-03-11T00:00:00+08:00' }),
  postedAbroad: ownRow(7002, 'Hotel deposit', { amount: 2900, projected_amount: 50, projected_currency: 'USD', posting_date: '2026-03-11T00:00:00+08:00' }),
  planned: ownRow(7003, 'Aircon cleaning', { amount: 900, projected_amount: 900, projected_currency: 'PHP', is_posted: false }),
  plannedAbroad: ownRow(7004, 'Ferry tickets', { amount: 1740, projected_amount: 30, projected_currency: 'USD', is_posted: false }),
  moved: ownRow(7005, 'Dollars set aside', {
    account_id: 11, amount: 5800, transaction_type: 'transfer', category_id: 29, transfer_from_account_id: 11, transfer_to_account_id: DOLLARS.id, received_amount: 100, projected_amount: 5800, projected_currency: 'PHP',
  }),
  dollars: ownRow(7006, 'Domain renewal', { account_id: DOLLARS.id, currency: 'USD', amount: 12, projected_amount: 12, projected_currency: 'USD' }),
} as const
const ABROAD: HouseholdData = (() => {
  const data = withLoan(household)
  return { ...data, accounts: [...data.accounts, DOLLARS], transactions: [...Object.values(ROWS), ...data.transactions] }
})()

interface OneSave {
  name: string
  /** The row it changes. A new entry has none. */
  row?: FullTransaction
  fill: (form: Locator) => Promise<void>
}

const ONE_SAVES: readonly OneSave[] = [
  {
    name: 'a planned expense',
    fill: async (form) => {
      await describe(form, 'Birthday cake')
      await chooseAccount(form, 'account_id', 'GCash')
      await setPosted(form, false)
      await amountBox(form).fill('950')
    },
  },
  {
    name: 'a planned expense in another currency',
    fill: async (form) => {
      await describe(form, 'Museum tickets')
      await chooseAccount(form, 'account_id', 'GCash')
      await setPosted(form, false)
      await chooseIn(currencySelect(form), 'USD')
      await amountBox(form).fill('25')
    },
  },
  {
    name: 'an expense planned in another currency, then posted',
    fill: async (form) => {
      await describe(form, 'Train passes')
      await chooseAccount(form, 'account_id', 'GCash')
      await setPosted(form, false)
      await chooseIn(currencySelect(form), 'USD')
      await amountBox(form).fill('25')
      await setPosted(form, true)
      await amountBox(form).fill('1460')
    },
  },
  {
    name: 'an expense from an account in dollars',
    fill: async (form) => {
      await describe(form, 'Hosting')
      await chooseAccount(form, 'account_id', 'Dollar savings')
      await amountBox(form).fill('12.5')
    },
  },
  {
    name: 'a planned expense from an account in dollars',
    fill: async (form) => {
      await describe(form, 'Hosting next year')
      await chooseAccount(form, 'account_id', 'Dollar savings')
      await setPosted(form, false)
      await chooseIn(currencySelect(form), 'USD')
      await amountBox(form).fill('12.5')
    },
  },
  {
    name: 'a planned income',
    fill: async (form) => {
      await form.getByRole('button', { name: 'Income', exact: true }).click()
      await describe(form, 'Second-hand books')
      await chooseAccount(form, 'account_id', 'BPI Payroll')
      await setPosted(form, false)
      await amountBox(form).fill('700')
    },
  },
  {
    name: 'a transfer between currencies',
    fill: async (form) => {
      await form.getByRole('button', { name: 'Transfer', exact: true }).click()
      await describe(form, 'Buy dollars')
      await chooseAccount(form, 'account_id', 'BPI Payroll')
      await chooseAccount(form, 'transfer_to_account_id', 'Dollar savings')
      await openMore(form)
      await form.locator('[data-field="transfer_fee"]').fill('25')
      await amountBox(form).fill('5800')
      await form.locator('#transfer-received').fill('100')
    },
  },
  {
    name: 'a planned transfer between currencies',
    fill: async (form) => {
      await form.getByRole('button', { name: 'Transfer', exact: true }).click()
      await describe(form, 'Buy more dollars')
      await chooseAccount(form, 'account_id', 'BPI Payroll')
      await chooseAccount(form, 'transfer_to_account_id', 'Dollar savings')
      await setPosted(form, false)
      await amountBox(form).fill('5800')
    },
  },
  {
    name: 'a payment into a loan',
    fill: async (form) => {
      await form.getByRole('button', { name: 'Transfer', exact: true }).click()
      await describe(form, 'Loan for March')
      await chooseAccount(form, 'account_id', 'BPI Payroll')
      await chooseAccount(form, 'transfer_to_account_id', 'Pag-IBIG housing loan')
      await amountBox(form).fill('9850')
    },
  },
  {
    name: 'a payment into a loan with its interest',
    fill: async (form) => {
      await form.getByRole('button', { name: 'Transfer', exact: true }).click()
      await describe(form, 'Loan for March')
      await chooseAccount(form, 'account_id', 'BPI Payroll')
      await chooseAccount(form, 'transfer_to_account_id', 'Pag-IBIG housing loan')
      await openMore(form)
      await form.locator('[data-field="transfer_fee"]').fill('6390')
      await amountBox(form).fill('9850')
    },
  },
  {
    name: 'a repeating entry planned in another currency',
    fill: async (form) => {
      await describe(form, 'Music abroad')
      await chooseAccount(form, 'account_id', 'GCash')
      await setPosted(form, false)
      await chooseIn(currencySelect(form), 'USD')
      await amountBox(form).fill('5.99')
      await openMore(form)
      await form.getByTestId('repeat-toggle').check()
    },
  },
  {
    name: 'an installment plan in another currency',
    fill: async (form) => {
      await describe(form, 'Camera')
      await chooseAccount(form, 'account_id', 'HSBC Red Mastercard')
      await setPosted(form, false)
      await chooseIn(currencySelect(form), 'USD')
      await openMore(form)
      await form.getByTestId('installment-toggle').check()
      await total(form).fill('600')
      await form.getByTestId('installment-months-3').click()
    },
  },
  { name: 'a change of a posted entry', row: ROWS.posted, fill: (form) => amountBox(form).fill('195') },
  { name: 'a change of an entry posted from another currency', row: ROWS.postedAbroad, fill: (form) => amountBox(form).fill('2950') },
  { name: 'a change of a planned entry', row: ROWS.planned, fill: (form) => amountBox(form).fill('950') },
  { name: 'a change of an entry planned in another currency', row: ROWS.plannedAbroad, fill: (form) => amountBox(form).fill('32') },
  {
    name: 'a planned entry, posted for its own amount',
    row: ROWS.planned,
    fill: (form) => setPosted(form, true),
  },
  {
    name: 'an entry planned in another currency, posted',
    row: ROWS.plannedAbroad,
    fill: async (form) => {
      await setPosted(form, true)
      await amountBox(form).fill('1765')
    },
  },
  { name: 'a change of a transfer between currencies', row: ROWS.moved, fill: (form) => form.locator('#transfer-received').fill('101') },
  { name: 'a change on an account in dollars', row: ROWS.dollars, fill: (form) => amountBox(form).fill('13') },
]

for (const { name, row, fill } of ONE_SAVES) {
  test(`sends the same as before: ${name}`, async ({ page }) => {
    await openPage(page, '/transactions', 'Activity', ABROAD)
    if (row) await addRoutes(page, [apiRoute<FullTransaction>('GET', `/transactions/${row.id}`, row)])
    const form = row ? await openEdit(page, row.id) : await openForm(page)
    const sent = watchWrites(page)
    await fill(form)
    await form.locator(':scope > :last-child > [data-variant="primary"]').click()
    await expect(form).toHaveCount(0)
    await expect.poll(() => sent.length).toBe(1)
    await page.waitForLoadState('networkidle')
    expect(sent, 'nothing else is written').toHaveLength(1)
    const [{ method, address, body }] = sent
    if (RECORD) {
      one[name] = { method, address, body }
      fs.writeFileSync(ONE_BASELINE, `${JSON.stringify(one, null, 2)}\n`)
      return
    }
    expect({ method, address, body }).toEqual(one[name])
  })
}

// ─── What a page loads ──────────────────────────────────────────────────────────────────────────

const FORM_FILE = /\/assets\/NewEntryForm-[^/]+\.js$/
/** What the form reads, and which pages read the same for themselves (as at aacefca3). */
const FORM_READS = ['/accounts/?is_active=true&limit=100', '/categories/?is_active=true', '/budget-entries/?is_active=true&limit=200']
const OWN_READS: Record<string, string[]> = {
  Activity: FORM_READS,
  'one account': FORM_READS,
  // The due list there reads the entries its rows are named by (STU-993).
  Plans: FORM_READS,
}

/** The form's file and the form's reads, as they are asked for. */
function watchForm(page: Page): { files: string[]; reads: string[] } {
  const seen = { files: [] as string[], reads: [] as string[] }
  page.on('request', (request) => {
    const url = new URL(request.url())
    if (FORM_FILE.test(url.pathname)) seen.files.push(url.pathname)
    const read = `${url.pathname.replace('/api/v1', '')}${url.search}`
    if (request.method() === 'GET' && FORM_READS.includes(read)) seen.reads.push(read)
  })
  return seen
}

for (const { name, url } of EVERY_PAGE) {
  test(`nothing is fetched before Add: ${name}`, async ({ page }) => {
    await mockEveryPage(page)
    const seen = watchForm(page)
    await page.goto(url)
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible({ timeout: 15_000 })
    await page.waitForLoadState('networkidle')
    expect(seen.files).toEqual([])
    expect([...new Set(seen.reads)].sort()).toEqual([...(OWN_READS[name] ?? [])].sort())
  })
}

test('nothing is fetched before Add: its approach fetches the file, and Edit elsewhere the rest', async ({ page, isMobile }) => {
  await mockEveryPage(page)
  await storeDraft(page, baseline['an expense'].stored)
  const seen = watchForm(page)
  await page.goto('/transactions')
  await expect(addButton(page)).toBeVisible({ timeout: 15_000 })
  await page.waitForLoadState('networkidle')
  expect(seen.files, 'a waiting draft asks for nothing by itself').toEqual([])
  if (isMobile) await addButton(page).dispatchEvent('pointerdown', { pointerType: 'touch', isPrimary: true, button: 0 })
  else await addButton(page).hover()
  await expect.poll(() => seen.files.length, 'the file is fetched before the press').toBe(1)
  await expect(formOf(page)).toHaveCount(0)

  await page.goto('/')
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible()
  await page.waitForLoadState('networkidle')
  seen.files.length = 0
  seen.reads.length = 0
  await editToast(page).click()
  await expect(formOf(page)).toHaveCount(1)
  await page.waitForLoadState('networkidle')
  expect(seen.files).toHaveLength(1)
  // The page was idle before the press too, so the wait above can end before they are asked for.
  await expect.poll(() => [...seen.reads].sort(), 'each is asked for once').toEqual([...FORM_READS].sort())
})

// ─── Drafts ─────────────────────────────────────────────────────────────────────────────────────

const failedToast = (page: Page): Locator => page.locator('[data-testid="save-toast"][data-state="failed"]')
const editToast = (page: Page): Locator => failedToast(page).getByTestId('save-toast-edit')
const navTab = (page: Page, name: string): Locator =>
  page.locator('nav').getByRole('link', { name, exact: true }).filter({ visible: true }).first()
const closeForm = (page: Page): Promise<void> => page.locator('.entry-overlay').getByRole('button', { name: 'Close', exact: true }).click()
/** Closes a form that holds something, which asks first (STU-998). */
const dropForm = async (page: Page): Promise<void> => {
  await closeForm(page)
  await discard(page)
}
/** The Add or Edit form, whoever opened it, or its outline. */
const anyForm = (page: Page): Locator => page.locator('.entry-overlay')
/** What Add shows until its form is there. */
const outline = (page: Page): Locator => anyForm(page).getByTestId('entry-form-outline')
const focusIsIn = (page: Page): Promise<boolean> => anyForm(page).evaluate((el) => el.contains(document.activeElement))
const addressOf = (page: Page): string => page.url().replace(/^https?:\/\/[^/]+/, '')

/** Holds what the browser asks for at `address`. Returns what lets it through, once it has been answered. */
async function hold(page: Page, address: RegExp): Promise<() => Promise<void>> {
  let release: () => void = () => undefined
  const held = new Promise<void>((resolve) => (release = resolve))
  await page.route(address, async (route) => {
    await held
    await route.fallback()
  })
  return async () => {
    const answered = page.waitForResponse(address)
    release()
    await answered
    await page.waitForLoadState('networkidle')
  }
}

/** Leaves the unsent saves an earlier visit stored on this device. A reload later finds what the app stored since. */
async function storeDraft(page: Page, stored: string): Promise<void> {
  await page.addInitScript(
    ([key, value]) => {
      if (window.sessionStorage.getItem('draft-stored')) return
      window.sessionStorage.setItem('draft-stored', '1')
      window.localStorage.setItem(key, value)
    },
    [OUTBOX_KEY, stored],
  )
}

for (const kind of KINDS) {
  test(`failed save keeps input: ${kind.name}`, async ({ page }) => {
    await mockEveryPage(page)
    await refuse(page, kind.url)
    await slowReplies(page)
    await page.goto('/transactions')
    await kind.fill(await openForm(page))
    await saveButton(formOf(page)).click()
    await expect(formOf(page)).toHaveCount(0)
    await expect(failedToast(page)).toContainText(REFUSAL)

    const reopened = async (address: string) => {
      await editToast(page).click()
      await expect(anyForm(page)).toHaveCount(1)
      await expect(page.getByRole('heading', { level: 2, name: 'Add entry' })).toBeVisible()
      await kind.typed(formOf(page))
      await expect(formOf(page).getByText(REFUSAL), 'the reason is in the form').toBeVisible()
      expect(addressOf(page), 'the page stays').toBe(address)
      await expect(failedToast(page)).toHaveCount(0)
    }
    // Where it was typed, then after going elsewhere and a reload.
    await reopened('/transactions')
    await saveButton(formOf(page)).click()
    await expect(failedToast(page)).toContainText(REFUSAL)
    await navTab(page, 'Forecast').click()
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Forecast')
    await page.reload()
    await expect(failedToast(page)).toBeVisible({ timeout: 15_000 })
    await reopened('/forecast')
  })

  test(`failed save keeps input: ${kind.name} stored by the build before`, async ({ page }) => {
    await mockEveryPage(page)
    await storeDraft(page, baseline[kind.name].stored)
    const sent = watchWrites(page)
    await page.goto('/accounts')
    await editToast(page).click({ timeout: 15_000 })
    await expect(anyForm(page)).toHaveCount(1)
    await kind.typed(formOf(page))
    expect(addressOf(page)).toBe('/accounts')
    // Saved as it is, it sends what that build would have.
    await page.route(
      (url) => url.pathname === `/api/v1${kind.url}`,
      (route) => (route.request().method() === 'POST' ? route.fulfill({ status: 201, json: savedRow }) : route.fallback()),
    )
    await saveButton(formOf(page)).click()
    await expect(anyForm(page)).toHaveCount(0)
    await expect.poll(() => sent.length).toBe(1)
    await page.waitForLoadState('networkidle')
    expect(sent.map(({ method, address, body }) => ({ method, address, body }))).toEqual([baseline[kind.name].first])
    expect(sent[0].key).toMatch(UUID)
  })
}

const savedRow = household.transactions[0]

test.describe('one form answers Edit', () => {
  for (const { name, url } of EVERY_PAGE) {
    test(`over ${name}`, async ({ page }) => {
      await mockEveryPage(page)
      await storeDraft(page, baseline['an installment plan that starts later'].stored)
      await page.goto(url)
      await expect(editToast(page)).toBeVisible({ timeout: 15_000 })
      await page.waitForLoadState('networkidle')
      const address = addressOf(page)
      const entries = await page.evaluate(() => window.history.length)
      await editToast(page).click()
      await expect(anyForm(page)).toHaveCount(1)
      await KINDS[5].typed(formOf(page))
      await dropForm(page)
      await expect(anyForm(page)).toHaveCount(0)
      expect(addressOf(page)).toBe(address)
      expect(await page.evaluate(() => window.history.length), 'nothing is added to Back').toBe(entries)
    })
  }

  const EDITABLE: FullTransaction['permissions'] = { can_post: true, can_edit: true, can_delete: true, can_revert: false, can_tag: true }
  const found = household.transactions.find((t): t is FullTransaction => t.view === 'full' && t.transaction_type === 'debit')
  if (!found) throw new Error('no debit in the household fixture')
  const row: FullTransaction = { ...found, permissions: EDITABLE }

  /** Every page, a waiting refused expense, and one row that can be changed. */
  async function withDraft(page: Page): Promise<void> {
    await mockEveryPage(page, { ...household, transactions: household.transactions.map((t) => (t.id === row.id ? row : t)) })
    await addRoutes(page, [...accountDetailRoutes(household, row.account_id), apiRoute<FullTransaction>('GET', `/transactions/${row.id}`, row)])
    await storeDraft(page, baseline['an expense'].stored)
  }
  const editForm = (page: Page): Locator => anyForm(page).filter({ has: page.getByRole('heading', { level: 2, name: 'Edit entry' }) })
  /** Opens the row's form from Activity's list. */
  async function openChange(page: Page): Promise<Locator> {
    await page.locator(`[data-transaction-id="${row.id}"]`).first().click()
    await page.locator('.modal-backdrop').getByRole('button', { name: 'Edit transaction' }).click()
    await expect(editForm(page)).toHaveCount(1)
    return descriptionBox(editForm(page))
  }
  test('in place of what is being typed', async ({ page }) => {
    await withDraft(page)
    await page.goto('/transactions')
    const form = await openForm(page)
    await descriptionBox(form).fill('Something else')
    await editToast(page).click()
    await asked(page)
    await keepEditing(page)
    await expect(descriptionBox(form)).toHaveValue('Something else')
    await editToast(page).click()
    await discard(page)
    await expect(anyForm(page)).toHaveCount(1)
    await KINDS[0].typed(formOf(page))
  })

  test('in place of a change that is open, and the page stays', async ({ page }) => {
    await withDraft(page)
    // Closing what this link opens goes back to Home. Being replaced does not.
    await page.goto(`/transactions?edit=${row.id}&from=dashboard`)
    await expect(page.getByRole('heading', { level: 2, name: 'Edit entry' })).toBeVisible({ timeout: 15_000 })
    await editToast(page).click()
    await expect(anyForm(page)).toHaveCount(1)
    await expect(page.getByRole('heading', { level: 2, name: 'Add entry' })).toBeVisible()
    await KINDS[0].typed(formOf(page))
    await page.waitForLoadState('networkidle')
    expect(new URL(page.url()).pathname).toBe('/transactions')
    await expect(anyForm(page)).toHaveCount(1)
    await dropForm(page)
    await expect(anyForm(page)).toHaveCount(0)
    await page.waitForLoadState('networkidle')
    expect(new URL(page.url()).pathname, 'closing the new entry goes nowhere').toBe('/transactions')
  })

  test('of a change, over a new entry, on its own page', async ({ page }) => {
    await withDraft(page)
    await page.route(`**/api/v1/transactions/${row.id}`, (route) =>
      route.request().method() === 'PUT' ? route.fulfill({ status: 422, json: { detail: REFUSAL } }) : route.fallback(),
    )
    await slowReplies(page)
    await page.goto(`/transactions?edit=${row.id}`)
    const edited = page.locator('.modal-backdrop').filter({ has: page.getByRole('heading', { level: 2, name: 'Edit entry' }) })
    await edited.locator('#transaction-amount').fill('77', { timeout: 15_000 })
    await edited.getByRole('button', { name: 'Save', exact: true }).click()
    await expect(edited).toHaveCount(0)
    await expect(failedToast(page)).toHaveCount(2)
    await navTab(page, 'Home').click()
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Home')
    await failedToast(page).filter({ hasText: 'Lunch with Lia' }).getByTestId('save-toast-edit').click()
    await expect(anyForm(page)).toHaveCount(1)
    await KINDS[0].typed(formOf(page))
    await editToast(page).click()
    await discard(page)
    await expect(edited).toHaveCount(1)
    await expect(anyForm(page)).toHaveCount(1)
    await expect(edited.locator('#transaction-amount')).toHaveValue('77')
    expect(new URL(page.url()).pathname).toBe('/transactions')
  })

  test('in place of a change open on an account, and the page stays', async ({ page }) => {
    await withDraft(page)
    await page.goto(`/accounts/${row.account_id}`)
    await page.getByTestId('account-transactions').locator(`[data-transaction-id="${row.id}"]`).getByTestId('row-open').click({ timeout: 15_000 })
    await expect(editForm(page)).toHaveCount(1)
    await editToast(page).click()
    await expect(anyForm(page)).toHaveCount(1)
    await KINDS[0].typed(formOf(page))
    await expect.poll(() => focusIsIn(page)).toBe(true)
    await dropForm(page)
    await expect(anyForm(page), 'the row is not opened again').toHaveCount(0)
    await page.waitForLoadState('networkidle')
    expect(addressOf(page)).toBe(`/accounts/${row.account_id}`)
  })

  test('over another dialog, which is still there afterwards', async ({ page }) => {
    await withDraft(page)
    await page.goto('/accounts')
    await page.getByRole('button', { name: 'Add account', exact: true }).click({ timeout: 15_000 })
    const other = page.getByRole('dialog', { name: 'Create account' })
    const name = other.getByRole('textbox').first()
    // It asks while something there would be lost.
    await name.fill('Holiday fund')
    await editToast(page).click()
    await asked(page)
    await keepEditing(page)
    await expect(anyForm(page)).toHaveCount(0)
    await expect(name).toHaveValue('Holiday fund')
    await name.fill('')
    await editToast(page).click()
    await KINDS[0].typed(formOf(page))
    await dropForm(page)
    await expect(anyForm(page)).toHaveCount(0)
    await expect(name).toBeVisible()
    await expect.poll(() => other.evaluate((el) => el.contains(document.activeElement)), 'it has the focus').toBe(true)
  })

  test('slowly, still in place of the change that was open at the press', async ({ page }) => {
    await withDraft(page)
    const release = await hold(page, FORM_FILE)
    await page.goto('/transactions')
    await openChange(page)
    await editToast(page).click()
    await expect(editForm(page)).toHaveCount(1)
    await release()
    await expect(anyForm(page)).toHaveCount(1)
    await KINDS[0].typed(formOf(page))
  })

  test('never in place of a change opened since, while its file loads', async ({ page }) => {
    await withDraft(page)
    const release = await hold(page, FORM_FILE)
    await page.goto('/transactions')
    await editToast(page).click({ timeout: 15_000 })
    const typed = await openChange(page)
    await typed.fill('Typed meanwhile')
    await release()
    await expect(editForm(page)).toHaveCount(1)
    await expect(anyForm(page)).toHaveCount(1)
    await expect(typed).toHaveValue('Typed meanwhile')
    await expect(typed).toBeFocused()
    await dropForm(page)
    await expect(anyForm(page), 'it does not turn up later').toHaveCount(0)
    await editToast(page).click()
    await KINDS[0].typed(formOf(page))
  })

  test('never over a dialog opened since, while its lists load', async ({ page }) => {
    await withDraft(page)
    const release = await hold(page, /\/api\/v1\/categories\//)
    await page.goto('/accounts')
    await editToast(page).click({ timeout: 15_000 })
    await page.getByRole('button', { name: 'Add account', exact: true }).click()
    const name = page.getByRole('dialog', { name: 'Create account' }).getByRole('textbox').first()
    await name.fill('Holiday fund')
    await release()
    await expect(anyForm(page)).toHaveCount(0)
    await expect(name).toHaveValue('Holiday fund')
    await expect(name).toBeFocused()
    await editToast(page).click()
    await discard(page)
    await KINDS[0].typed(formOf(page))
  })

  /** Has the change refused beside the draft, then holds a list that both forms wait for. Returns its toast's Edit. */
  async function twoRefused(page: Page): Promise<{ change: Locator; release: () => Promise<void> }> {
    await withDraft(page)
    await page.route(`**/api/v1/transactions/${row.id}`, (route) =>
      route.request().method() === 'PUT' ? route.fulfill({ status: 422, json: { detail: REFUSAL } }) : route.fallback(),
    )
    await slowReplies(page)
    await page.goto(`/transactions?edit=${row.id}`)
    await editForm(page).locator('#transaction-amount').fill('77', { timeout: 15_000 })
    await editForm(page).getByRole('button', { name: 'Save', exact: true }).click()
    await expect(failedToast(page)).toHaveCount(2)
    const release = await hold(page, /\/api\/v1\/categories\//)
    await page.goto('/transactions')
    return { change: failedToast(page).filter({ hasNotText: 'Lunch with Lia' }).getByTestId('save-toast-edit'), release }
  }

  test('of a draft, whatever Add is pressed after it', async ({ page }) => {
    await withDraft(page)
    const release = await hold(page, FORM_FILE)
    await page.goto('/transactions')
    await editToast(page).click({ timeout: 15_000 })
    await addButton(page).click()
    await release()
    await expect(anyForm(page)).toHaveCount(1)
    await KINDS[0].typed(formOf(page))
    await dropForm(page)
    await expect(anyForm(page), 'Add was answered too').toHaveCount(0)
  })

  test('of a change pressed after a draft and an Add', async ({ page }) => {
    const { change, release } = await twoRefused(page)
    await failedToast(page).filter({ hasText: 'Lunch with Lia' }).getByTestId('save-toast-edit').click({ timeout: 15_000 })
    await addButton(page).click()
    await change.click()
    await release()
    await expect(anyForm(page)).toHaveCount(1)
    await expect(editForm(page).locator('#transaction-amount')).toHaveValue('77')
  })

  for (const last of ['Edit', 'Add'] as const) {
    test(`of a change and an Add, both waiting, opens the last pressed, ${last}`, async ({ page }) => {
      const { change, release } = await twoRefused(page)
      if (last === 'Edit') await addButton(page).click({ timeout: 15_000 })
      await change.click({ timeout: 15_000 })
      if (last === 'Add') await addButton(page).click()
      await expect(formOf(page)).toHaveCount(0)
      await expect(outline(page), 'only Add shows that it is waiting').toHaveCount(last === 'Add' ? 1 : 0)
      await release()
      await expect(anyForm(page)).toHaveCount(1)
      if (last === 'Add') {
        await expect(page.getByRole('heading', { level: 2, name: 'Add entry' })).toBeVisible()
        await closeForm(page)
        await expect(anyForm(page)).toHaveCount(0)
        await change.click()
      }
      await expect(editForm(page).locator('#transaction-amount')).toHaveValue('77')
    })
  }

  test('from the unsent row in the list', async ({ page }) => {
    await withDraft(page)
    await page.goto('/transactions')
    await page.locator('[data-row-kind="pending-row"]').click({ timeout: 15_000 })
    await expect(anyForm(page)).toHaveCount(1)
    await KINDS[0].typed(formOf(page))
  })

  test('after a try that could not load', async ({ page }) => {
    await withDraft(page)
    let broken = true
    await page.route(
      (url) => url.pathname === '/api/v1/categories/',
      (route) => (broken ? route.fulfill({ status: 500, json: { detail: 'Down' } }) : route.fallback()),
    )
    await page.route(FORM_FILE, (route) => (broken ? route.abort() : route.fallback()))
    await page.goto('/')
    await editToast(page).click({ timeout: 15_000 })
    await expect(page.getByText('The form could not be loaded.')).toBeVisible()
    await expect(anyForm(page)).toHaveCount(0)
    await page.unroute(FORM_FILE)
    await editToast(page).click()
    await expect(page.getByText('Your accounts and categories could not be loaded.')).toBeVisible()
    await expect(anyForm(page)).toHaveCount(0)
    broken = false
    await editToast(page).click()
    await expect(anyForm(page)).toHaveCount(1)
    await KINDS[0].typed(formOf(page))
  })

  test('not on the next page when the reader has left', async ({ page }) => {
    await withDraft(page)
    let release: () => void = () => undefined
    const held = new Promise<void>((resolve) => (release = resolve))
    await page.route(FORM_FILE, async (route) => {
      await held
      await route.fallback()
    })
    await page.goto('/')
    await editToast(page).click({ timeout: 15_000 })
    await navTab(page, 'Accounts').click()
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Accounts')
    const loaded = page.waitForResponse(FORM_FILE)
    release()
    await loaded
    await page.waitForLoadState('networkidle')
    await expect(anyForm(page)).toHaveCount(0)
    await editToast(page).click()
    await expect(anyForm(page)).toHaveCount(1)
    await KINDS[0].typed(formOf(page))
    // Leaving with it open closes it, as it did when the form belonged to a page. It asks first.
    await page.goBack()
    await discard(page)
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Home')
    await expect(anyForm(page)).toHaveCount(0)
    await expect(page.locator('html')).not.toHaveCSS('overflow', 'hidden')
  })
})

test.describe('a linked row leaves the entry form alone', () => {
  const linked = household.transactions.find((t) => t.view === 'full' && t.transaction_type === 'debit')
  if (!linked) throw new Error('no debit in the household fixture')

  /** Opens the link from Home with its row held. Returns what answers it. */
  async function openLink(page: Page, status = 200): Promise<() => Promise<void>> {
    await mockEveryPage(page)
    let answer: () => void = () => undefined
    const held = new Promise<void>((resolve) => (answer = resolve))
    await page.route(`**/api/v1/transactions/${linked?.id}`, async (route) => {
      await held
      await route.fulfill({ status, json: status === 200 ? linked : { detail: 'Transaction not found' } })
    })
    await page.goto(`/transactions?edit=${linked?.id}&from=dashboard`)
    await expect(addButton(page)).toBeVisible({ timeout: 15_000 })
    return async () => {
      const answered = page.waitForResponse(`**/api/v1/transactions/${linked?.id}`)
      answer()
      await answered
      // The link is used up: whatever it does to the page is done.
      await expect(page).toHaveURL(/\/transactions$/)
    }
  }

  for (const [when, status] of [['arrives', 200], ['is gone', 404]] as const) {
    test(`when it ${when}`, async ({ page }) => {
      const answer = await openLink(page, status)
      const typed = descriptionBox(await openForm(page))
      await typed.fill('Typed meanwhile')
      await answer()
      await expect(page.locator('.modal-backdrop')).toHaveCount(1)
      await expect(typed).toHaveValue('Typed meanwhile')
      await expect(typed).toBeFocused()
      await dropForm(page)
      await expect(page.locator('.modal-backdrop')).toHaveCount(0)
      expect(addressOf(page), 'closing it stays here').toBe('/transactions')
    })
  }

  test('when the form is still loading', async ({ page }) => {
    let release: () => void = () => undefined
    const held = new Promise<void>((resolve) => (release = resolve))
    await page.route(FORM_FILE, async (route) => {
      await held
      await route.fallback()
    })
    const answer = await openLink(page)
    await addButton(page).click()
    await answer()
    await expect(outline(page)).toBeVisible()
    await expect(page.locator('.modal-backdrop')).toHaveCount(1)
    release()
    await expect(formOf(page)).toHaveCount(1)
    await expect(page.locator('.modal-backdrop')).toHaveCount(1)
    await expect(page.getByRole('heading', { level: 2, name: 'Add entry' })).toBeVisible()
  })
})

test('signing out closes the form and drops what was typed', async ({ page }) => {
  await mockEveryPage(page)
  await page.goto('/transactions')
  await descriptionBox(await openForm(page)).fill('Half typed')
  // Signed out in another tab: this one hears of it.
  await page.evaluate(() => {
    localStorage.clear()
    window.dispatchEvent(new StorageEvent('storage', { key: null }))
  })
  await expect(page).toHaveURL(/\/login/, { timeout: 15_000 })
  await expect(anyForm(page)).toHaveCount(0)
  await expect(page.locator('html')).not.toHaveCSS('overflow', 'hidden')
  await page.getByLabel('Email address').click()
  await expect(page.getByLabel('Email address')).toBeFocused()
})

// ─── Until the form is there ────────────────────────────────────────────────────────────────────

/** What the form waits for, and where the browser asks for it. */
const NEEDS = [
  ['its file', FORM_FILE],
  ['the accounts', /\/api\/v1\/accounts\/\?is_active=true&limit=100$/],
  ['the categories', /\/api\/v1\/categories\/\?is_active=true$/],
] as const

/** How long the outline takes to show from the next press, in ms. */
const untilOutline = (page: Page): Promise<number> =>
  page.evaluate(
    () =>
      new Promise<number>((resolve) => {
        const onPress = () => {
          const at = performance.now()
          const look = () => (document.querySelector('[data-testid="entry-form-outline"]') ? resolve(performance.now() - at) : void requestAnimationFrame(look))
          look()
        }
        window.addEventListener('click', onPress, { once: true, capture: true })
      }),
  )

/** The dialog and its title, so that nothing seems to move when the form takes the outline's place. */
const titlePlace = async (page: Page) => {
  await endMoves(page)
  const box = await anyForm(page).getByRole('heading', { level: 2, name: 'Add entry' }).boundingBox()
  if (!box) throw new Error('the dialog has no title')
  return box
}

for (const [what, address] of NEEDS) {
  test(`opens at once: ${what} held back`, async ({ page }) => {
    await mockEveryPage(page)
    const seen = watchForm(page)
    const release = await hold(page, address)
    await page.goto('/transactions')
    await expect(addButton(page)).toBeVisible({ timeout: 15_000 })
    const took = untilOutline(page)
    await addButton(page).click()
    expect(await took).toBeLessThan(400)
    const dialog = page.getByRole('dialog', { name: 'Add entry' })
    await expect(dialog).toHaveCount(1)
    await expect(dialog).toHaveAttribute('aria-busy', 'true')
    await expect(dialog.getByRole('status')).toHaveText('Loading')
    await expect(dialog.getByRole('button', { name: 'Close', exact: true })).toBeFocused()
    await expect(formOf(page)).toHaveCount(0)
    const place = await titlePlace(page)
    await release()
    await expect(formOf(page)).toHaveCount(1)
    await expect(outline(page)).toHaveCount(0)
    await expect(page.locator('.modal-backdrop')).toHaveCount(1)
    expect(await titlePlace(page)).toEqual(place)
    await expect.poll(() => focusIsIn(page)).toBe(true)
    // Since the page's load, its own reads and what the approach of the pointer fetched included.
    expect(seen.files, 'the file is asked for once').toHaveLength(1)
    expect([...seen.reads].sort(), 'each list is asked for once').toEqual([...FORM_READS].sort())
  })

  for (const [how, close] of [
    ['Close', closeForm],
    ['Escape', (page: Page) => page.keyboard.press('Escape')],
  ] as const) {
    test(`closing while it loads: ${how}, ${what} held back`, async ({ page }) => {
      await mockEveryPage(page)
      const release = await hold(page, address)
      await page.goto('/transactions')
      await addButton(page).click({ timeout: 15_000 })
      await expect(outline(page)).toBeVisible()
      await close(page)
      await expect(page.locator('.modal-backdrop')).toHaveCount(0)
      await expect(addButton(page)).toBeFocused()
      await release()
      // Everything it waited for is here, and it stays closed until it is asked for again.
      await page.waitForTimeout(300)
      await expect(page.locator('.modal-backdrop')).toHaveCount(0)
      await openForm(page)
    })
  }
}

const inEmptyList = (page: Page): Locator => page.locator('#main-content').getByRole('button', { name: 'Add an entry', exact: true })
const CATEGORIES = NEEDS[2][1]
// Activity has read both lists by the time it shows that it is empty: with the file ready too, nothing is waited for.
for (const [from, url, data, add, file, waitsFor] of [
  ['the bar', '/forecast', household, addButton, 'held back', FORM_FILE],
  ['the bar', '/forecast', household, addButton, 'ready', CATEGORIES],
  ["Activity's empty list", '/transactions', emptyHousehold, inEmptyList, 'held back', FORM_FILE],
  ["Activity's empty list", '/transactions', emptyHousehold, inEmptyList, 'ready', null],
] as const) {
  test(`add opens under strict mode: from ${from}, its file ${file}`, async ({ page, baseURL }) => {
    await useStrictApp(page, baseURL)
    await mockEveryPage(page, data)
    const release = waitsFor && (await hold(page, waitsFor))
    await page.goto(url)
    await expect(add(page)).toBeVisible({ timeout: 15_000 })
    if (file === 'ready') {
      const fetched = page.waitForResponse(FORM_FILE)
      await add(page).focus()
      await (await fetched).finished()
    }
    await add(page).click()
    if (release) {
      await expect(outline(page)).toBeVisible()
      await release()
    }
    await expect(formOf(page)).toHaveCount(1)
    await expect(outline(page)).toHaveCount(0)
    await expect(page.locator('.modal-backdrop')).toHaveCount(1)
    await expect.poll(() => focusIsIn(page)).toBe(true)
    await closeForm(page)
    await expect(page.locator('.modal-backdrop')).toHaveCount(0)
    await expect(add(page)).toBeFocused()
  })
}

test('closing while it loads: pressed twice, one dialog closes', async ({ page }) => {
  await mockEveryPage(page)
  const release = await hold(page, FORM_FILE)
  await page.goto('/transactions')
  await expect(addButton(page)).toBeVisible({ timeout: 15_000 })
  // Both presses in one go, before anything is drawn over the button.
  await addButton(page).evaluate((button: HTMLElement) => {
    button.click()
    button.click()
  })
  await expect(outline(page)).toHaveCount(1)
  await addButton(page).evaluate((button: HTMLElement) => button.click())
  await release()
  await expect(formOf(page)).toHaveCount(1)
  await descriptionBox(formOf(page)).fill('Typed once')
  await addButton(page).evaluate((button: HTMLElement) => button.click())
  await expect(page.locator('.modal-backdrop')).toHaveCount(1)
  await expect(descriptionBox(formOf(page)), 'a press behind it does not clear it').toHaveValue('Typed once')
  await dropForm(page)
  await expect(page.locator('.modal-backdrop')).toHaveCount(0)
})

test('offers a way on when loading fails: its file', async ({ page }) => {
  await mockEveryPage(page)
  await page.route(FORM_FILE, (route) => route.abort())
  await page.goto('/transactions')
  await addButton(page).click({ timeout: 15_000 })
  const dialog = page.getByRole('dialog', { name: 'Add entry' })
  await expect(dialog.getByRole('alert')).toContainText('The form could not be loaded. Check your connection, then reload.')
  await expect(outline(page)).toHaveCount(0)
  await expect(formOf(page)).toHaveCount(0)
  await page.unroute(FORM_FILE)
  await page.evaluate(() => Object.assign(window, { sameLoad: true }))
  await dialog.getByRole('button', { name: 'Reload', exact: true }).click()
  await page.waitForFunction(() => !('sameLoad' in window))
  await expect(addButton(page)).toBeVisible({ timeout: 15_000 })
  await expect(page.locator('.modal-backdrop')).toHaveCount(0)
  await openForm(page)
})

for (const [what, path] of [
  ['the accounts', '/accounts/'],
  ['the categories', '/categories/'],
] as const) {
  test(`offers a way on when loading fails: ${what}`, async ({ page }) => {
    await mockEveryPage(page)
    let broken = true
    await page.route(
      (url) => url.pathname === `/api/v1${path}`,
      (route) => (broken ? route.fulfill({ status: 500, json: { detail: 'Down' } }) : route.fallback()),
    )
    await page.goto('/transactions')
    await addButton(page).click({ timeout: 15_000 })
    const dialog = page.getByRole('dialog', { name: 'Add entry' })
    const failed = dialog.getByRole('alert').filter({ hasText: 'Your accounts and categories could not be loaded. Check your connection, then try again.' })
    await expect(failed).toBeVisible()
    await expect(formOf(page)).toHaveCount(0)
    // Still down, then back.
    const again = page.waitForResponse((response) => new URL(response.url()).pathname === `/api/v1${path}`)
    await dialog.getByRole('button', { name: 'Try again', exact: true }).click()
    await again
    await expect(failed).toBeVisible()
    await expect.poll(() => focusIsIn(page), 'the focus stays in the dialog').toBe(true)
    broken = false
    await dialog.getByRole('button', { name: 'Try again', exact: true }).click()
    await expect(formOf(page)).toHaveCount(1)
    await expect(page.locator('.modal-backdrop')).toHaveCount(1)
    await expect.poll(() => focusIsIn(page)).toBe(true)
  })
}

test('offers a way on when loading fails: a draft asked for instead is not refused for it', async ({ page }) => {
  await mockEveryPage(page)
  await storeDraft(page, baseline['an expense'].stored)
  let broken = true
  await page.route(
    (url) => url.pathname === '/api/v1/categories/',
    (route) => (broken ? route.fulfill({ status: 500, json: { detail: 'Down' } }) : route.fallback()),
  )
  await page.goto('/transactions')
  await addButton(page).click({ timeout: 15_000 })
  await expect(anyForm(page).getByRole('alert')).toBeVisible()
  broken = false
  await editToast(page).click()
  await expect(formOf(page)).toHaveCount(1)
  await KINDS[0].typed(formOf(page))
  await expect(page.getByText('Your accounts and categories could not be loaded.')).toHaveCount(0)
})

// ─── Nobody to add for ──────────────────────────────────────────────────────────────────────────

const NOBODY = 'You have no account you can add to yet. You can create one in Accounts.'

for (const [who, data] of [
  ['a viewer', viewerEmptyHousehold],
  ['someone with no accounts', noAccountsHousehold],
] as const) {
  test(`no account to add to: ${who}`, async ({ page }) => {
    await mockEveryPage(page, data)
    const sent = watchWrites(page)
    const seen = watchForm(page)
    await page.goto('/forecast')
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Forecast', { timeout: 15_000 })
    await page.waitForLoadState('networkidle')
    expect(seen.reads, 'no page asks because of Add').toEqual([])
    const dialog = page.getByRole('dialog', { name: 'Add entry' })
    // Each press looks again. Closing by Escape gives the focus back.
    for (const press of [1, 2]) {
      await addButton(page).click()
      await expect(dialog.getByRole('alert')).toContainText(NOBODY)
      await expect(page.locator('.modal-backdrop'), `press ${press}`).toHaveCount(1)
      await expect(dialog.locator('form, input')).toHaveCount(0)
      await page.keyboard.press('Escape')
      await expect(dialog).toHaveCount(0)
      await expect(addButton(page)).toBeFocused()
    }
    await addButton(page).click()
    await dialog.getByRole('link', { name: 'Go to Accounts', exact: true }).click()
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Accounts')
    await expect(dialog).toHaveCount(0)
    // On Accounts itself the link just closes it.
    await addButton(page).click()
    await dialog.getByRole('link', { name: 'Go to Accounts', exact: true }).click()
    await expect(dialog).toHaveCount(0)
    await expect(page.locator('html')).not.toHaveCSS('overflow', 'hidden')
    expect(addressOf(page)).toBe('/accounts')
    expect(sent, 'nothing is sent').toEqual([])
    // The empty list says so without a button.
    await page.goto('/transactions')
    await expect(page.locator('#main-content').getByText(/^No entries in /)).toBeVisible({ timeout: 15_000 })
    await page.waitForLoadState('networkidle')
    await expect(page.locator('#main-content').getByRole('button', { name: /^Add/ })).toHaveCount(0)
  })
}

test('no account to add to: one was shared since the page was opened', async ({ page }) => {
  await mockEveryPage(page, viewerEmptyHousehold)
  await page.goto('/forecast')
  await addButton(page).click({ timeout: 15_000 })
  await expect(anyForm(page).getByRole('alert')).toContainText(NOBODY)
  await closeForm(page)
  await changeEveryPage(page, household, '1234.00')
  await addButton(page).click()
  await expect(formOf(page)).toHaveCount(1)
})

test('no account to add to: one among the viewed is the only one offered', async ({ page }) => {
  const [first, ...others] = viewerEmptyHousehold.accounts
  await mockEveryPage(page, { ...viewerEmptyHousehold, accounts: [{ ...first, permissions: editorPerms }, ...others] })
  await page.goto('/forecast')
  await addButton(page).click({ timeout: 15_000 })
  const list = await openAccountList(formOf(page), 'account_id')
  await expect(list.locator('[data-account-id]')).toHaveCount(1)
  await expect(list.locator('[data-account-id]')).toContainText(first.name)
})

// ─── Opening and closing ────────────────────────────────────────────────────────────────────────

/** Each page as someone has left it, with a choice in its address where it has one. */
const CHOSEN: Partial<Record<string, string>> = {
  Home: '/?period=year',
  Accounts: '/accounts?tag=42',
  Activity: '/transactions?q=Mercury',
  Plans: '/allocations?tab=budgets',
  Forecast: '/forecast?days=30',
}
const scrolled = (page: Page): Promise<number> => page.evaluate(() => Math.round(window.scrollY))

for (const { name, url } of EVERY_PAGE) {
  test(`add from every page: ${name}`, async ({ page }) => {
    await mockEveryPage(page)
    await page.goto(CHOSEN[name] ?? url)
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible({ timeout: 15_000 })
    await page.waitForLoadState('networkidle')
    await page.evaluate(() => window.scrollTo(0, 150))
    const before = { address: addressOf(page), scrolled: await scrolled(page), back: await page.evaluate(() => window.history.length) }
    const now = async () => ({ address: addressOf(page), scrolled: await scrolled(page), back: await page.evaluate(() => window.history.length) })
    for (const [how, close] of [
      ['Close', closeForm],
      ['Escape', (p: Page) => p.keyboard.press('Escape')],
    ] as const) {
      for (const by of ['press', 'keyboard'] as const) {
        if (by === 'press') await addButton(page).click()
        else {
          await addButton(page).focus()
          await page.keyboard.press(how === 'Escape' ? 'Space' : 'Enter')
        }
        await expect(formOf(page), `${by}, ${how}`).toHaveCount(1)
        await expect(page.locator('.modal-backdrop')).toHaveCount(1)
        await expect(account(formOf(page)), 'no account is filled in from the page').toContainText('Choose an account')
        await expect.poll(() => focusIsIn(page)).toBe(true)
        await close(page)
        await expect(page.locator('.modal-backdrop'), `${by}, ${how}`).toHaveCount(0)
        await expect(addButton(page), `${by}, ${how}`).toBeFocused()
        expect(await now(), `${by}, ${how}`).toEqual(before)
      }
    }
    await expect(page.locator('html')).not.toHaveCSS('overflow', 'hidden')
  })
}

test('closing returns you to the Add on screen after the window crosses 768px', async ({ page }) => {
  await mockEveryPage(page)
  const size = page.viewportSize()
  if (!size) throw new Error('no viewport')
  const other = { width: size.width < 768 ? 1024 : 390, height: size.height }
  const release = await hold(page, FORM_FILE)
  await page.goto('/forecast')
  await addButton(page).click({ timeout: 15_000 })
  await expect(outline(page)).toBeVisible()
  // Closed while it loads, then once the form is there.
  await page.setViewportSize(other)
  await closeForm(page)
  await expect(addButton(page)).toBeFocused()
  await expect(addButton(page)).toBeInViewport({ ratio: 1 })
  await release()
  await addButton(page).click()
  await expect(formOf(page)).toHaveCount(1)
  await page.setViewportSize(size)
  await closeForm(page)
  await expect(page.locator('.modal-backdrop')).toHaveCount(0)
  await expect(addButton(page)).toBeFocused()
  await expect(addButton(page)).toBeInViewport({ ratio: 1 })
})

test('closing returns you to the button in the empty list that opened it', async ({ page }) => {
  await mockEveryPage(page, emptyHousehold)
  await page.goto('/transactions')
  const inList = inEmptyList(page)
  await inList.last().click({ timeout: 15_000 })
  await expect(formOf(page)).toHaveCount(1)
  await closeForm(page)
  await expect(inList.last()).toBeFocused()
})

/** The page can be used: it scrolls, its links work and nothing is over it. */
async function pageIsFree(page: Page): Promise<void> {
  await expect(page.locator('.modal-backdrop')).toHaveCount(0)
  await expect(page.locator('html')).not.toHaveCSS('overflow', 'hidden')
  await expect(page.locator('[inert]')).toHaveCount(0)
}

for (const at of ['the form', 'the outline', 'the message'] as const) {
  test(`leaving closes the form: Back, with ${at} open`, async ({ page }) => {
    await mockEveryPage(page, at === 'the message' ? viewerEmptyHousehold : household)
    const release = at === 'the outline' ? await hold(page, FORM_FILE) : undefined
    await page.goto('/')
    await navTab(page, 'Forecast').click({ timeout: 15_000 })
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Forecast')
    await addButton(page).click()
    if (at === 'the form') await expect(formOf(page)).toHaveCount(1)
    if (at === 'the outline') await expect(outline(page)).toBeVisible()
    if (at === 'the message') await expect(anyForm(page).getByRole('alert')).toBeVisible()
    await page.goBack()
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Home')
    await pageIsFree(page)
    await release?.()
    await pageIsFree(page)
    await navTab(page, 'Accounts').click()
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Accounts')
  })
}

test('leaving closes the form: a save already sent goes on', async ({ page }) => {
  await mockEveryPage(page)
  let answer: () => void = () => undefined
  const held = new Promise<void>((resolve) => (answer = resolve))
  await page.route(
    (url) => url.pathname === '/api/v1/transactions/',
    async (route) => {
      if (route.request().method() !== 'POST') return route.fallback()
      await held
      await changeEveryPage(page, afterSave, '5678.00')
      await route.fulfill({ status: 201, json: savedRow })
    },
  )
  await page.goto('/')
  await navTab(page, 'Forecast').click({ timeout: 15_000 })
  await addButton(page).click()
  await KINDS[0].fill(formOf(page))
  await formOf(page).getByTestId('save-and-add-another').click()
  await expect(descriptionBox(formOf(page)), 'it stays open, cleared').toHaveValue('')
  await page.goBack()
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Home')
  await pageIsFree(page)
  await navTab(page, 'Accounts').click()
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Accounts')
  const shown = page.locator('#main-content').getByText('77,777.77').filter({ visible: true }).first()
  await expect(shown).toHaveCount(0)
  answer()
  await expect(shown).toBeVisible()
})

// ─── Behind a dialog ────────────────────────────────────────────────────────────────────────────

/** The dialog and its dimmed backdrop are drawn over Add and every tab. */
async function barIsCovered(page: Page): Promise<void> {
  const above = await page.evaluate(() => {
    // The page behind is inert, so a point on the bar would find the backdrop even if the bar were drawn over it.
    const inert = [...document.querySelectorAll('[inert]')]
    for (const el of inert) el.removeAttribute('inert')
    const controls = [...document.querySelectorAll<HTMLElement>('nav.spine a, nav.spine button')].filter((el) => el.getClientRects().length > 0)
    const found = controls.filter((el) => {
      const { left, top, width, height } = el.getBoundingClientRect()
      return !document.elementFromPoint(left + width / 2, top + height / 2)?.closest('.modal-backdrop')
    })
    for (const el of inert) el.setAttribute('inert', '')
    return found.map((el) => el.textContent)
  })
  expect(above, 'nothing in the bar is drawn over the dialog').toEqual([])
}

/** Neither a press where they are nor Tab reaches Add or a tab. `within` holds the focus. */
async function barIsOutOfReach(page: Page, within: string): Promise<void> {
  const reached = await page.evaluate(() => {
    const controls = [...document.querySelectorAll<HTMLElement>('nav.spine a, nav.spine button')].filter((el) => el.getClientRects().length > 0)
    if (controls.length < 6) throw new Error('the bar is not there')
    return controls
      .filter((el) => {
        const { left, top, width, height } = el.getBoundingClientRect()
        return el.contains(document.elementFromPoint(left + width / 2, top + height / 2))
      })
      .map((el) => el.textContent)
  })
  expect(reached, 'nothing in the bar takes a press').toEqual([])
  for (const key of ['Tab', 'Shift+Tab']) {
    for (let i = 0; i < 25; i++) {
      await page.keyboard.press(key)
      expect(await page.evaluate((inside) => document.activeElement?.closest(inside) !== null && document.activeElement?.closest('nav.spine') === null, within), `${key} ${i + 1} stays inside`).toBe(true)
    }
  }
}

test('the bar is out of reach behind a dialog: the entry form, which covers it', async ({ page }, testInfo) => {
  await mockEveryPage(page)
  const release = await hold(page, FORM_FILE)
  await page.goto('/forecast')
  await addButton(page).click({ timeout: 15_000 })
  await expect(outline(page)).toBeVisible()
  await barIsCovered(page)
  await barIsOutOfReach(page, '.modal-backdrop')
  await release()
  await expect(formOf(page)).toHaveCount(1)
  await barIsCovered(page)
  await barIsOutOfReach(page, '.modal-backdrop')
  const covered = await anyForm(page).boundingBox()
  const size = page.viewportSize()
  expect(covered, 'the whole window, both bars with it').toEqual({ x: 0, y: 0, ...size })
  await page.screenshot({ path: testInfo.outputPath('form-over-the-bar.png') })
})

test('the bar is out of reach behind a dialog: a page\'s own, and a question over it', async ({ page }) => {
  await mockEveryPage(page)
  await page.goto('/settings')
  await page.getByRole('button', { name: 'Add category', exact: true }).click({ timeout: 15_000 })
  await expect(page.locator('.modal-backdrop')).toHaveCount(1)
  await barIsCovered(page)
  await barIsOutOfReach(page, '.modal-backdrop')
  await page.keyboard.press('Escape')
  await expect(page.locator('.modal-backdrop')).toHaveCount(0)
  // Signing out with a save unsent asks first.
  await storeDraft(page, baseline['an expense'].stored)
  await page.reload()
  await expect(failedToast(page)).toBeVisible({ timeout: 15_000 })
  await openAvatarMenu(page)
  await page.getByRole('menuitem', { name: 'Sign out' }).click()
  await expect(page.getByRole('alertdialog')).toBeVisible()
  await barIsCovered(page)
  await barIsOutOfReach(page, '.modal-backdrop')
})

test('the bar is out of reach behind a dialog: the tour', async ({ page }) => {
  await mockEveryPage(page, { ...household, user: { ...household.user, onboarding_completed: false } })
  await page.goto('/')
  await expect(page.locator('[data-onboarding-controls]').getByText('Step 1 of 8', { exact: true })).toBeVisible({ timeout: 15_000 })
  await barIsOutOfReach(page, '[data-onboarding-controls]')
  await expect(page.locator('.modal-backdrop')).toHaveCount(0)
})

// ─── The page behind ────────────────────────────────────────────────────────────────────────────

/** The household once a save has landed: a figure or a row on every page that the page didn't have before. */
const NEW_BALANCE = 77_777.77
const saved = withBalance(household, 11, NEW_BALANCE)
const closing = <T extends { closing_balance: number }>(row: T): T => ({ ...row, closing_balance: 65_432.1 })
const afterSave: HouseholdData = {
  ...saved,
  transactions: saved.transactions.map((t, i) => (i === 0 && t.view !== 'limited' ? { ...t, description: 'Arrived with the save' } : t)),
  timeline: { ...closing(saved.timeline), by_currency: saved.timeline.by_currency.map(closing) },
  allocations: saved.allocations.map((a) => (a.name === 'Dining out' ? { ...a, current_amount: 2_920.5 } : a)),
  entries: saved.entries.map((e) => (e.view !== 'limited' && e.name === 'Netflix Standard' ? { ...e, name: 'Netflix for two' } : e)),
}

/** What each page shows only after the save. */
const SHOWS: readonly { name: string; url: string; text: string }[] = [
  { name: 'Home', url: '/', text: '77,777.77' },
  { name: 'Accounts', url: '/accounts', text: '77,777.77' },
  { name: 'Activity', url: '/transactions', text: 'Arrived with the save' },
  { name: 'Plans, Recurring', url: '/allocations', text: 'Netflix for two' },
  { name: 'Plans, Budgets', url: '/allocations?tab=budgets', text: '2,920.50' },
  { name: 'Forecast', url: '/forecast', text: '65,432.10' },
  { name: 'one account', url: '/accounts/11', text: '77,777.77' },
  { name: 'Household', url: '/accounts/household', text: '77,777.77' },
  { name: 'a tag', url: `/tags/${tripTag.id}`, text: '5,678.00' },
]

for (const { name, url, text } of SHOWS) {
  for (const kind of KINDS.filter((k) => ['an expense', 'a repeating entry'].includes(k.name))) {
    test(`a save updates the page behind: ${name}, ${kind.name}`, async ({ page }) => {
      await mockEveryPage(page)
      await page.route(
        (at) => at.pathname === `/api/v1${kind.url}`,
        async (route) => {
          if (route.request().method() !== 'POST') return route.fallback()
          await changeEveryPage(page, afterSave, '5678.00')
          await route.fulfill({ status: 201, json: savedRow })
        },
      )
      await page.goto(url)
      const shown = page.locator('#main-content').getByText(text).filter({ visible: true }).first()
      await addButton(page).click({ timeout: 15_000 })
      await kind.fill(formOf(page))
      await page.waitForLoadState('networkidle')
      await expect(shown, 'not there before the save').toHaveCount(0)
      await saveButton(formOf(page)).click()
      await expect(shown).toBeVisible()
      expect(addressOf(page), 'the page stays').toBe(url)
    })
  }
}

// A read that was out when a save landed may have been answered before it, so the save has a read of its own.
for (const { name, url, text, list } of [
  { ...SHOWS[1], list: '/accounts/' },
  { ...SHOWS[2], list: '/transactions/' },
  { ...SHOWS[3], list: '/budget-entries/' },
  { ...SHOWS[4], list: '/allocations/' },
]) {
  test(`a second save updates the page behind while the first is still being read for: ${name}`, async ({ page }) => {
    await mockEveryPage(page)
    await addRoutes(page, [apiRoute('POST', '/transactions/', savedRow, 201)])
    await page.goto(url)
    await addButton(page).click({ timeout: 15_000 })
    await KINDS[0].fill(formOf(page))
    await page.waitForLoadState('networkidle')
    // From the first save until the second, the page's list gets no answer.
    let saves = 0
    let waiting = 0
    const held: (() => void)[] = []
    await page.route(
      (at) => at.pathname === `/api/v1${list}`,
      async (route) => {
        if (saves === 1 && route.request().method() === 'GET') {
          waiting += 1
          await new Promise<void>((resolve) => held.push(resolve))
        }
        await route.fallback()
      },
    )
    page.on('request', (request) => {
      if (request.method() === 'POST' && request.url().endsWith('/transactions/')) saves += 1
    })
    await saveButton(formOf(page)).click()
    await expect.poll(() => waiting, 'the list is read for the first save').toBeGreaterThan(0)
    await KINDS[0].fill(await openForm(page))
    await changeEveryPage(page, afterSave, '5678.00')
    await saveButton(formOf(page)).click()
    await expect(page.locator('#main-content').getByText(text).filter({ visible: true }).first()).toBeVisible()
    held.forEach((answer) => answer())
  })
}

/** The pages that read through the store, which refuses a second read of what it is still reading, and what one save makes each read again. */
const STORE_READS = [
  { ...SHOWS[0], again: ['/accounts/', '/allocations/', '/dashboard/comparison', '/dashboard/quick-balances', '/dashboard/snapshot', '/forecast/timeline', '/transactions/summary/period'] },
  { ...SHOWS[5], again: ['/accounts/', '/forecast/timeline'] },
  { ...SHOWS[6], again: ['/accounts/', '/accounts/11', '/transactions/'] },
  { ...SHOWS[7], again: ['/household/1/dashboard'] },
  { ...SHOWS[8], again: [`/tags/${tripTag.id}/summary`] },
] as const

interface LateReads {
  on: boolean
  fails: boolean
  out: number
  asked: string[]
  waiting: (() => void)[]
}

/**
 * A page open at `url`, all read. While held, its reads are answered by the server at once and reach the page only at
 * `release`, so what they say is from before anything that was saved meanwhile.
 */
async function lateReads(page: Page, url: string) {
  await page.addInitScript(() => {
    const late: LateReads = { on: false, fails: false, out: 0, asked: [], waiting: [] }
    ;(window as unknown as { __late: LateReads }).__late = late
    const send = window.fetch
    window.fetch = async (input, init) => {
      if (!(input instanceof Request) || input.method !== 'GET') return send(input, init)
      const { pathname, searchParams } = new URL(input.url)
      const path = pathname.replace('/api/v1', '')
      // The form's own: its recent entries, and while a description is typed.
      if (path.endsWith('/description-suggestions') || (searchParams.get('entered_by') === 'me' && searchParams.get('limit') === '20')) return send(input, init)
      late.asked.push(path)
      late.out += 1
      try {
        const reply = await send(input, init)
        if (!late.on) return reply
        await new Promise<void>((go) => late.waiting.push(go))
        return late.fails ? new Response('{"detail":"Internal Server Error"}', { status: 500, headers: { 'Content-Type': 'application/json' } }) : reply
      } finally {
        late.out -= 1
      }
    }
  })
  await mockEveryPage(page)
  await addRoutes(page, [apiRoute('POST', '/transactions/', savedRow, 201)])
  await page.goto(url)
  await expect(addButton(page)).toBeVisible({ timeout: 15_000 })
  // The lists the form needs are read once, before anything is counted.
  await openForm(page)
  /** What was asked since the last call, once nothing but what is held has been out for half a second. */
  const asked = (): Promise<string[]> =>
    page.evaluate(async () => {
      const { __late: late } = window as unknown as { __late: LateReads }
      for (let quiet = 0; quiet < 10; quiet += 1) {
        await new Promise((next) => setTimeout(next, 50))
        if (late.out > late.waiting.length) quiet = -1
      }
      return late.asked.splice(0).sort()
    })
  await asked()
  return {
    asked,
    hold: (on = true) => page.evaluate((held) => void ((window as unknown as { __late: LateReads }).__late.on = held), on),
    release: (fails = false) =>
      page.evaluate((failed) => {
        const { __late: late } = window as unknown as { __late: LateReads }
        late.on = false
        late.fails = failed
        late.waiting.splice(0).forEach((go) => go())
      }, fails),
    /** Saves an entry, up to its answer: nothing is left to send. */
    save: async (): Promise<void> => {
      await KINDS[0].fill((await formOf(page).count()) === 0 ? await openForm(page) : formOf(page))
      const answered = page.waitForResponse((reply) => reply.request().method() === 'POST' && reply.url().endsWith('/transactions/'))
      await saveButton(formOf(page)).click()
      await answered
      await expect(anyForm(page)).toHaveCount(0)
      await expect.poll(() => stored(page), 'nothing is left to send').toBe(0)
    },
    shown: page.locator('#main-content').getByText(SHOWS.find((s) => s.url === url)?.text ?? '').filter({ visible: true }).first(),
  }
}

for (const { name, url, again } of STORE_READS) {
  test(`a second save is seen on every page: ${name}`, async ({ page }) => {
    const reads = await lateReads(page, url)
    await reads.hold()
    await reads.save()
    expect(await reads.asked(), 'read for the first save').toEqual(again)
    await changeEveryPage(page, afterSave, '5678.00')
    await reads.save()
    expect(await reads.asked(), 'nothing twice at once').toEqual([])
    await expect(reads.shown).toHaveCount(0)
    await reads.release()
    await expect(reads.shown).toBeVisible()
    expect(await reads.asked(), 'read for the second').toEqual(again)
    expect(addressOf(page), 'the page stays').toBe(url)
  })

  test(`one more read, not three: ${name}`, async ({ page }) => {
    const reads = await lateReads(page, url)
    await reads.save()
    expect(await reads.asked(), 'one save alone').toEqual(again)
    await reads.hold()
    for (const save of ['first', 'second', 'third']) {
      await reads.save()
      expect(await reads.asked(), `the ${save} save`).toEqual(save === 'first' ? again : [])
    }
    await reads.release()
    expect(await reads.asked(), 'once for the other two').toEqual(again)
  })

  test(`held read fails or is left: ${name}, fails`, async ({ page }) => {
    const reads = await lateReads(page, url)
    await reads.hold()
    await reads.save()
    await reads.asked()
    await changeEveryPage(page, afterSave, '5678.00')
    await reads.save()
    await reads.release(true)
    await expect(reads.shown).toBeVisible()
    expect(await reads.asked()).toEqual(again)
    await expect(page.getByTestId('refresh-notice')).toHaveCount(0)
  })

  test(`held read fails or is left: ${name}, fails twice`, async ({ page }) => {
    const reads = await lateReads(page, url)
    await reads.hold()
    await reads.save()
    await reads.asked()
    await reads.save()
    await addRoutes(page, again.map((path) => errorRoute('GET', path, 500, 'Internal Server Error')))
    await reads.release(true)
    expect(await reads.asked(), 'read again once').toEqual(again)
    await expect(page.getByTestId('refresh-notice').first(), 'the page says so, as for one save').toBeVisible()
  })

  test(`held read fails or is left: ${name}, left`, async ({ page }) => {
    const reads = await lateReads(page, url)
    await reads.hold()
    await reads.save()
    await reads.asked()
    await changeEveryPage(page, afterSave, '5678.00')
    await reads.save()
    await reads.hold(false)
    await openAvatarMenu(page)
    await page.getByRole('menuitem', { name: 'Settings', exact: true }).click()
    await expect(page.getByRole('heading', { level: 1, name: 'Settings' })).toBeVisible()
    await reads.asked()
    await reads.release()
    // Settings shows the same list of accounts as Home and Forecast, so that one is still read for.
    expect(await reads.asked(), 'nobody is there to read for').toEqual(['Home', 'Forecast'].includes(name) ? ['/accounts/'] : [])
    await page.goBack()
    await expect(reads.shown).toBeVisible()
  })
}

/** The pages that read their own list by hand, anew for each save, and what the store reads for them: on Activity, the bills that its line counts. */
const HAND_READS = [
  { ...SHOWS[1], own: ['/accounts/'], store: ['/cards/credit'] },
  { ...SHOWS[2], own: ['/transactions/'], store: ['/dashboard/snapshot'] },
  // With the due list (STU-993).
  { ...SHOWS[3], own: ['/allocations/', '/budget-entries/'], store: ['/accounts/', '/budget-entries/installment-plans', '/cards/credit', '/dashboard/due', '/transactions/'] },
  { ...SHOWS[4], own: ['/allocations/'], store: ['/accounts/', '/cards/credit'] },
] as const

for (const { name, url, own, store } of HAND_READS) {
  test(`one more read, not three: ${name}, its own list once for each save`, async ({ page }) => {
    const both = [...own, ...store].sort()
    const reads = await lateReads(page, url)
    await reads.save()
    expect(await reads.asked(), 'one save alone').toEqual(both)
    await reads.hold()
    for (const save of ['first', 'second', 'third']) {
      await reads.save()
      expect(await reads.asked(), `the ${save} save`).toEqual(save === 'first' ? both : own)
    }
    await reads.release()
    expect(await reads.asked(), 'once for the other two, and not the list').toEqual(store)
  })
}

/** How far the budgets are scrolled. */
const PLACE = 200

/** Plans' budgets, two pages of them loaded and scrolled part of the way, and what saves an entry from the bar. */
async function longBudgets(page: Page) {
  await mockEveryPage(page)
  await addRoutes(page, [apiRoute('POST', '/transactions/', savedRow, 201)])
  const list = await mockEnvelopes(page)
  await page.goto('/allocations?tab=budgets')
  await expect(page.getByRole('heading', { level: 1, name: 'Plans' })).toBeVisible({ timeout: 15_000 })
  await showsEnvelopes(page, 10)
  await loadEnvelopes(page, 20)
  const place = (): Promise<number> => page.evaluate(() => Math.round(window.scrollY))
  // Far enough from the end of the list, which asks for the next page.
  await page.evaluate((top) => window.scrollTo({ top, behavior: 'instant' }), PLACE)
  await expect.poll(place).toBe(PLACE)
  await page.waitForLoadState('networkidle')
  list.asked.length = 0
  const save = async (): Promise<void> => {
    await KINDS[0].fill(await openForm(page))
    await saveButton(formOf(page)).click()
    await expect(anyForm(page)).toHaveCount(0)
  }
  /** The rows and the place are as they were, and the next page starts where they end. */
  const kept = async (): Promise<void> => {
    await showsEnvelopes(page, 20, 'the rows stay')
    await expect.poll(place, 'and so does the place').toBe(PLACE)
    await loadEnvelopes(page, 30)
    expect(list.asked.at(-1), 'the next rows are asked for').toBe('10 from 20')
  }
  return { list, save, kept }
}

test('a long list keeps its rows and place: two saves, the first reload still out', async ({ page }) => {
  const { list, save, kept } = await longBudgets(page)
  list.hold()
  await save()
  await expect.poll(list.reloads).toEqual(['20 from 0'])
  await save()
  await expect.poll(list.reloads, 'the second save is read for too').toEqual(['20 from 0', '20 from 0'])
  list.release()
  await page.waitForLoadState('networkidle')
  await kept()
})

for (const [after, again] of [
  ['another save', (_page: Page, save: () => Promise<void>) => save()],
  ['its Retry', (page: Page) => page.getByTestId('refresh-notice').getByRole('button', { name: 'Try again' }).dispatchEvent('click')],
] as const) {
  test(`a long list keeps its rows and place: a reload that failed, then ${after}`, async ({ page }) => {
    const { list, save, kept } = await longBudgets(page)
    list.failNext()
    await save()
    await expect(page.getByTestId('refresh-notice')).toBeAttached()
    await showsEnvelopes(page, 20)
    await again(page, save)
    await expect(page.getByTestId('refresh-notice')).toHaveCount(0)
    await page.waitForLoadState('networkidle')
    expect([...new Set(list.reloads())], 'every reload asks for all the rows').toEqual(['20 from 0'])
    await kept()
  })
}

// ─── One entry for one save ─────────────────────────────────────────────────────────────────────

test.describe('saves once', () => {
  for (const [how, press] of [
    ['a double press', (_page: Page, save: Locator) => save.dblclick()],
    [
      'Enter with a click',
      async (page: Page, save: Locator) => {
        // Without bringing the field into view, so that Save stays under the pointer.
        await descriptionBox(formOf(page)).evaluate((field: HTMLElement) => field.focus({ preventScroll: true }))
        const box = await save.boundingBox()
        if (!box) throw new Error('Save is on screen')
        await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
        await Promise.all([page.keyboard.press('Enter'), page.mouse.down().then(() => page.mouse.up())])
      },
    ],
  ] as const) {
    test(how, async ({ page }) => {
      await openPage(page, '/transactions', 'Activity')
      const sent = watchWrites(page)
      await KINDS[0].fill(await openForm(page))
      await saveButton(formOf(page)).scrollIntoViewIfNeeded()
      await press(page, saveButton(formOf(page)))
      await expect(anyForm(page)).toHaveCount(0)
      await page.waitForLoadState('networkidle')
      expect(sent.map((s) => s.address)).toEqual(['/api/v1/transactions/'])
    })
  }

  for (const [first, second] of [['Save', 'Save, add another'], ['Save, add another', 'Save']] as const) {
    test(`one press on each save button, ${first} first`, async ({ page }) => {
      const server = await openForSaves(page)
      await KINDS[0].fill(await openForm(page))
      await ready(page)
      const reply = server.hold()
      // In the same instant: nothing is drawn between the two.
      await anyForm(page).evaluate((form, names) => {
        for (const name of names) [...form.querySelectorAll('button')].find((b) => b.textContent === name)?.click()
      }, [first, second])
      await reply()
      await expect.poll(() => server.made.length).toBe(1)
      await page.clock.runFor(2_000)
      await page.clock.resume()
      await page.waitForLoadState('networkidle')
      expect(server.tries).toHaveLength(1)
    })
  }

  test('presses while it says Saving and Saved', async ({ page }) => {
    const server = await openForSaves(page)
    await KINDS[0].fill(await openForm(page))
    await ready(page)
    const reply = server.hold()
    const pressAll = async (): Promise<void> => {
      await descriptionBox(anyForm(page)).press('Enter')
      // It says it is unavailable, which a reader can press all the same.
      await mainButton(page).dblclick({ force: true })
      await anotherButton(page).click({ force: true })
      await mainButton(page).press('Enter')
    }
    await mainButton(page).click()
    await pressAll()
    await page.clock.runFor(399)
    await pressAll()
    await reply()
    await expect(mainButton(page)).toHaveText(/Saved$/)
    await pressAll()
    await page.clock.runFor(479)
    await pressAll()
    await page.clock.runFor(1)
    await expect(anyForm(page)).toHaveCount(0)
    await expect(toastState(page)).toHaveText(['Saved'])
    await page.clock.resume()
    await page.waitForLoadState('networkidle')
    expect(server.tries).toHaveLength(1)
  })

  test('a retry after a lost reply', async ({ page }) => {
    await openPage(page, '/transactions', 'Activity')
    const sent = watchWrites(page)
    let lost = true
    await page.route('**/api/v1/transactions/', (route) =>
      route.request().method() === 'POST' && lost ? route.abort('connectionreset') : route.fallback(),
    )
    await slowReplies(page)
    await KINDS[0].fill(await openForm(page))
    await saveButton(formOf(page)).click()
    await expect(failedToast(page)).toBeVisible({ timeout: 30_000 })
    await expect(editToast(page), 'it may have been saved, so there is nothing to change').toHaveCount(0)
    lost = false
    await failedToast(page).getByTestId('save-toast-retry').click()
    await expect(failedToast(page)).toHaveCount(0)
    await page.waitForLoadState('networkidle')
    expect(sent.length).toBeGreaterThan(1)
    expect(new Set(sent.map((s) => s.key)).size, 'one key, so the server makes one entry').toBe(1)
    expect(new Set(sent.map((s) => JSON.stringify(s.body))).size).toBe(1)
  })
})

// ─── Recent picks ───────────────────────────────────────────────────────────────────────────────

/** Enough accounts for the lists to be headed by the recent ones. */
const manyAccounts: HouseholdData = {
  ...household,
  accounts: [...household.accounts, ...['Rainy day', 'Travel fund', 'School fees', 'House fund', 'Car fund', 'Gifts'].map((name, i) => acct({ id: 501 + i, name, account_type: 'savings', balance: 100 }))],
}
const RECENT = '[data-account-group="recent"] [data-account-id]'
const recentIn = (list: Locator): Promise<string[]> => list.locator(RECENT).evaluateAll((all) => all.map((o) => o.getAttribute('data-account-id') ?? ''))

test('recent picks after closing', async ({ page }) => {
  await mockEveryPage(page, manyAccounts)
  let answer: () => void = () => undefined
  const held = new Promise<void>((resolve) => (answer = resolve))
  await page.route('**/api/v1/transactions/', async (route) => {
    if (route.request().method() !== 'POST') return route.fallback()
    await held
    await route.fulfill({ status: 201, json: { ...savedRow, id: 98999 } satisfies Transaction })
  })
  await page.goto('/transactions')
  const form = await openForm(page)
  expect(await recentIn(await openAccountList(form, 'account_id'))).toEqual([])
  await page.keyboard.press('Escape')
  await KINDS[0].fill(form)
  await saveButton(form).click()
  await expect(anyForm(page)).toHaveCount(0)
  // Another page meanwhile, and back: the reply comes to a form that is closed and a page that was built anew.
  await navTab(page, 'Forecast').click()
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Forecast')
  await navTab(page, 'Activity').click()
  await expect(addButton(page)).toBeVisible()
  await page.getByRole('button', { name: /^Filters/ }).click()
  const filters = page.getByTestId('transactions-filters')
  expect(await recentIn(await openAccountList(filters, 'filter_accounts')), 'not until it is saved').toEqual([])
  await page.keyboard.press('Escape')
  answer()
  await expect.poll(() => page.evaluate(() => window.localStorage.getItem('tt:recent:1:account'))).toBe('[13]')
  expect(await recentIn(await openAccountList(filters, 'filter_accounts'))).toEqual(['13'])
  await page.keyboard.press('Escape')
  await page.getByTestId('show-results').click()
  expect(await recentIn(await openAccountList(await openForm(page), 'account_id'))).toEqual(['13'])
})

// ─── Between Save and the reply (STU-1004) ──────────────────────────────────────────────────────

const CHANGED_NAME = 'Water bill'
const changed: FullTransaction = (() => {
  const found = household.transactions.find((t): t is FullTransaction => t.view === 'full' && t.transaction_type === 'debit' && t.id !== savedRow.id)
  if (!found) throw new Error('no debit to change in the household fixture')
  return { ...found, updated_at: '2026-03-01T00:00:00', description: CHANGED_NAME, permissions: { can_post: true, can_edit: true, can_delete: true, can_revert: false, can_tag: true } }
})()

/** What the server makes of each kind: a row that is in Activity's list, so View has something to show. */
function savedAs({ method, path }: Try): { status: number; json: unknown } {
  if (method === 'DELETE') return { status: 200, json: { message: 'Transaction deleted successfully' } }
  if (method === 'PUT') return { status: 200, json: { ...changed, description: 'Changed' } }
  return { status: 201, json: path === '/budget-entries/' ? { ...household.entries[0], id: 7900 } : savedRow }
}

/** Opens a page whose clock can be stopped, with everything that is said and everything that moves on record. */
async function openForSaves(page: Page, url = '/forecast', refusal?: unknown, row = changed): Promise<SaveServer> {
  await recordMotion(page)
  await recordWords(page)
  await mockEveryPage(page, { ...household, transactions: household.transactions.map((t) => (t.id === row.id ? row : t)) })
  await addRoutes(page, [apiRoute<FullTransaction>('GET', `/transactions/${row.id}`, row), apiRoute('POST', '/auth/logout', {})])
  const server = await saveServer(page, savedAs, refusal)
  await page.clock.install({ time: HOUSEHOLD_NOW })
  await page.goto(url)
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible({ timeout: 15_000 })
  await page.waitForLoadState('networkidle')
  return server
}

/** The page is still but for what the test does next, and nothing before it is on record. */
async function ready(page: Page): Promise<void> {
  await page.waitForLoadState('networkidle')
  await stopClock(page)
  await endMoves(page)
  await moved(page)
  await words(page)
}

/** The button that saves and closes, by its place: its words change. */
const mainButton = (page: Page): Locator => anyForm(page).locator('form > :last-child > [data-variant="primary"]')
const anotherButton = (page: Page): Locator => anyForm(page).getByTestId('save-and-add-another')
const formError = (page: Page): Locator => anyForm(page).getByTestId('transaction-form-error')
const toastState = (page: Page): Locator => saveToast(page).getByTestId('save-toast-state')
const toastMessage = (page: Page): Locator => saveToast(page).getByTestId('save-toast-message')
/** What a toast offers, in order. */
const offers = (page: Page): Promise<string[]> => saveToast(page).locator('button.button').allInnerTexts()
/** The pulses since the last call, and how often a toast arrived. */
async function answered(page: Page): Promise<string[]> {
  return (await moved(page)).filter((m) => m.what === 'move' && ['button', 'check', 'toast'].includes(m.piece ?? '')).map((m) => `${m.piece} ${m.ms}ms`)
}
/** Waits for the page to have a reply, whose words are then all there are since the last call. */
async function says(page: Page, expected: string[]): Promise<void> {
  const said: string[] = []
  await expect.poll(async () => said.push(...(await words(page))) && said).toEqual(expected)
}

test('saved and closed', async ({ page }) => {
  const server = await openForSaves(page)
  await KINDS[0].fill(await openForm(page))
  await ready(page)
  const sizeOf = async (): Promise<(number | undefined)[]> => {
    const box = await mainButton(page).boundingBox()
    return [box?.width, box?.height]
  }
  const size = await sizeOf()
  const reply = server.hold()
  await mainButton(page).click()
  await says(page, ['save: Saving…'])
  expect(await sizeOf(), 'the button keeps its size').toEqual(size)
  await page.clock.runFor(399)
  expect(await answered(page), 'nothing before the reply').toEqual([])
  expect(await words(page)).toEqual([])
  await expect(saveToast(page)).toHaveCount(0)
  await reply()
  await says(page, ['reply', 'save: Saved'])
  expect(await answered(page)).toEqual(['button 480ms'])
  await endMoves(page)
  expect(await sizeOf()).toEqual(size)
  await expect(mainButton(page)).toHaveAccessibleName('Saved')
  await expect(mainButton(page)).toBeFocused()
  await page.clock.runFor(479)
  await expect(anyForm(page), 'long enough to be seen').toHaveCount(1)
  await expect(saveToast(page), 'the button says it').toHaveCount(0)
  await page.clock.runFor(1)
  await expect(anyForm(page)).toHaveCount(0)
  await expect(addButton(page)).toBeFocused()
  await expect(toastState(page)).toHaveText('Saved')
  await expect(toastMessage(page)).toHaveText('Lunch with Lia · ₱420.50')
  expect(await offers(page)).toEqual(['View', 'Undo'])
  expect(await answered(page), 'the check does not pulse as well').toEqual(['toast 320ms'])
  expect(server.made).toHaveLength(1)

  await page.clock.resume()
  await saveToast(page).getByTestId('save-toast-view').click()
  await expect(page.locator(`[data-transaction-id="${savedRow.id}"][data-highlighted]`).first()).toBeVisible()
  await openForm(page)
  await KINDS[0].fill(formOf(page))
  await mainButton(page).click()
  await expect(anyForm(page)).toHaveCount(0)
  await saveToast(page).last().getByTestId('save-toast-undo').click()
  await expect(toastState(page).last()).toHaveText('Deleted')
  expect(server.made.map((m) => `${m.method} ${m.path}`)).toEqual(['POST /transactions/', 'POST /transactions/', `DELETE /transactions/${savedRow.id}`])
})

/** Holds the reply until the form has closed by itself, at 400 ms and not before. */
async function closesAt400(page: Page): Promise<void> {
  await page.clock.runFor(399)
  await expect(anyForm(page), 'open at 399 ms').toHaveCount(1)
  await expect(saveToast(page)).toHaveCount(0)
  await page.clock.runFor(1)
  await expect(anyForm(page), 'closed at 400 ms').toHaveCount(0)
}

test('slow save', async ({ page }) => {
  const server = await openForSaves(page)
  await KINDS[0].fill(await openForm(page))
  await ready(page)
  const reply = server.hold()
  await mainButton(page).click()
  await says(page, ['save: Saving…'])
  await closesAt400(page)
  await says(page, ['toast: Saving…'])
  await expect(toastMessage(page)).toHaveText('Lunch with Lia · ₱420.50')
  expect(await offers(page)).toEqual([])
  await page.clock.runFor(60_000)
  expect(await words(page), 'for as long as there is no reply').toEqual([])
  expect(await answered(page)).toEqual(['toast 320ms'])
  await endMoves(page)
  const bottom = async (): Promise<number> => saveToast(page).evaluate((el) => Math.round(el.getBoundingClientRect().bottom))
  const [id, at] = [await saveToast(page).getAttribute('data-client-id'), await bottom()]
  await reply()
  await says(page, ['reply', 'toast: Saved'])
  expect([await saveToast(page).getAttribute('data-client-id'), await bottom()], 'the same toast, in its place').toEqual([id, at])
  expect(await answered(page)).toEqual(['check 480ms'])
  expect(await offers(page)).toEqual(['View', 'Undo'])
  await page.clock.runFor(5999)
  await expect(saveToast(page)).toHaveCount(1)
  await page.clock.runFor(1)
  await expect(saveToast(page)).toHaveCount(0)
  expect(await answered(page)).toEqual([])
})

test('slow save, counted from the answer when a date in the future is asked about', async ({ page }) => {
  const server = await openForSaves(page)
  const form = await openForm(page)
  await KINDS[0].fill(form)
  await form.getByTestId('transaction-date').fill('2026-03-20')
  await setPosted(form, true)
  await ready(page)
  const reply = server.hold()
  await mainButton(page).click()
  await expect(page.getByTestId('confirm-dialog-title')).toHaveText('Save with a future date?')
  await page.clock.runFor(5_000)
  expect(await words(page), 'nothing is being saved yet').toEqual([])
  expect(server.tries).toHaveLength(0)
  await page.getByTestId('confirm-dialog-confirm').click()
  await says(page, ['save: Saving…'])
  await closesAt400(page)
  await reply()
  await says(page, ['toast: Saving…', 'reply', 'toast: Saved'])
})

test('failed save', async ({ page }) => {
  const refusal = [{ loc: ['body', 'repeat', 'cadence'], msg: 'Made-up refusal of the cadence', type: 'value_error' }]
  const server = await openForSaves(page, '/forecast', refusal)
  const kind = KINDS[3]
  await kind.fill(await openForm(page))
  await ready(page)
  server.reply = 'refused'
  const reply = server.hold()
  await mainButton(page).click()
  await reply()
  await says(page, ['save: Saving…', 'reply', 'save: Save'])
  await kind.typed(formOf(page))
  await expect(anyForm(page).getByTestId('repeat-error-cadence')).toHaveText('Made-up refusal of the cadence')
  await expect.poll(() => page.evaluate(() => document.activeElement?.getAttribute('aria-describedby') ?? ''), 'the focus is on that field').toContain('repeat-cadence-error')
  await expect(saveToast(page)).toHaveCount(0)
  expect(await stored(page), 'it has left the outbox').toBe(0)
  await page.clock.runFor(1_000)
  await expect(anyForm(page), 'and nothing closes the form later').toHaveCount(1)
  await expect(saveToast(page)).toHaveCount(0)
  expect(await answered(page)).toEqual([])

  // The next is a new entry. Refused late, it is the toast's, whose Edit brings all of it back.
  const later = server.hold()
  await mainButton(page).click()
  await closesAt400(page)
  await later()
  await expect(toastState(page)).toHaveText('Not saved')
  await expect(toastMessage(page)).toContainText('Gym membership')
  expect(await offers(page)).toEqual(['Edit', 'Discard'])
  expect(await answered(page)).toEqual(['toast 320ms'])
  await editToast(page).click()
  await kind.typed(formOf(page))
  await expect(anyForm(page).getByTestId('repeat-error-cadence')).toHaveText('Made-up refusal of the cadence')
  await expect(saveToast(page)).toHaveCount(0)
  server.reply = 'saved'
  await mainButton(page).click()
  await expect(mainButton(page)).toHaveText(/Saved$/)
  expect(server.tries).toHaveLength(3)
  expect(new Set(server.tries.map((t) => t.key)).size, 'each with its own key').toBe(3)
  expect(server.made).toHaveLength(1)
})

/** Opens the form on a row, and changes its amount unless it is only opened. */
async function openChanged(page: Page, change = true): Promise<void> {
  await page.goto(`/transactions?edit=${changed.id}`)
  await expect(descriptionBox(anyForm(page))).toHaveValue(CHANGED_NAME, { timeout: 15_000 })
  if (change) await anyForm(page).locator('#transaction-amount').fill('77')
}

const NO_ANSWER = /^Couldn't confirm that ".+" was saved\. Save tries again, and can't save it twice\. To change it, save it first\.$/

for (const [what, first] of [['offline', 'offline'], ['a dropped line', 'dropped'], ['a server error', 'error'], ['a lost reply', 'lost']] as const) {
  for (const entry of ['a new entry', 'an edit'] as const) {
    test(`no answer: ${what}, ${entry}`, async ({ page }) => {
      const server = await openForSaves(page)
      if (entry === 'an edit') await openChanged(page)
      else await KINDS[0].fill(await openForm(page))
      await ready(page)
      server.reply = first
      const reply = server.hold()
      const description = descriptionBox(anyForm(page))
      const amount = anyForm(page).locator('#transaction-amount')
      const was = [await description.inputValue(), await amount.inputValue()]
      await description.focus()
      await page.keyboard.press('Enter')
      await reply()
      const own = 'Save'
      await says(page, ['save: Saving…', 'reply', `save: ${own}`])
      await expect(formError(page)).toHaveText(NO_ANSWER)
      await expect(description, 'the focus stays').toBeFocused()
      // It may have been saved, so nothing in it changes, and nothing is switched off.
      await page.keyboard.type('x')
      await expect(description).toBeEnabled()
      await amount.focus()
      await page.keyboard.type('9')
      await anyForm(page).getByRole('button', { name: 'Income', exact: true }).click({ force: true })
      expect([await description.inputValue(), await amount.inputValue()]).toEqual(was)
      await expect(anyForm(page).getByRole('button', { name: 'Expense', exact: true })).toHaveAttribute('aria-pressed', 'true')
      await page.clock.runFor(60_000)
      await expect(anyForm(page), 'nothing closes it, and nothing is sent by itself').toHaveCount(1)
      await expect(saveToast(page)).toHaveCount(0)
      expect(server.tries).toHaveLength(1)
      expect(await stored(page), 'it is kept on this device').toBe(1)

      server.reply = 'saved'
      await mainButton(page).click()
      await says(page, ['save: Saving…', 'save: Saved'])
      expect(await answered(page)).toEqual(['button 480ms'])
      await page.clock.runFor(480)
      await expect(anyForm(page)).toHaveCount(0)
      await expect(toastState(page)).toHaveText('Saved')
      expect(server.tries[1], 'the same request with the same key').toEqual(server.tries[0])
      expect(server.tries[0].key).toMatch(UUID)
      expect(server.made, 'one entry').toHaveLength(1)
    })
  }
}

test('no answer: closed instead, the toast offers to try again', async ({ page }) => {
  const server = await openForSaves(page)
  await KINDS[0].fill(await openForm(page))
  await ready(page)
  server.reply = 'lost'
  await mainButton(page).click()
  await expect(formError(page)).toHaveText(NO_ANSWER)
  await closeForm(page)
  await expect(anyForm(page)).toHaveCount(0)
  await expect(toastState(page)).toHaveText('Not confirmed')
  expect(await offers(page)).toEqual(['Retry', 'Discard'])
  server.reply = 'saved'
  await saveToast(page).getByTestId('save-toast-retry').click()
  await expect(toastState(page)).toHaveText('Saved')
  expect(server.tries).toHaveLength(2)
  expect(server.made, 'one entry').toHaveLength(1)
  expect(await answered(page)).toEqual(['toast 320ms', 'check 480ms'])
})

test('no answer: a refusal of the next try gives the form back', async ({ page }) => {
  const server = await openForSaves(page)
  await KINDS[0].fill(await openForm(page))
  await ready(page)
  server.reply = 'dropped'
  await mainButton(page).click()
  await expect(formError(page)).toHaveText(NO_ANSWER)
  server.reply = 'refused'
  await mainButton(page).click()
  await expect(formError(page)).toHaveText(REFUSED)
  await expect(saveToast(page)).toHaveCount(0)
  expect(await stored(page)).toBe(0)
  await descriptionBox(formOf(page)).fill('Dinner with Lia')
  server.reply = 'saved'
  await mainButton(page).click()
  await expect(mainButton(page)).toHaveText(/Saved$/)
  const keys = server.tries.map((t) => t.key)
  expect(keys[1]).toBe(keys[0])
  expect(keys[2], 'a new entry').not.toBe(keys[0])
  expect(server.made.map((m) => (m.body as { description: string }).description)).toEqual(['Dinner with Lia'])
})

test('no answer: closed after 400 ms, the toast offers to try again', async ({ page }) => {
  const server = await openForSaves(page)
  await KINDS[0].fill(await openForm(page))
  await ready(page)
  server.reply = 'dropped'
  const reply = server.hold()
  await mainButton(page).click()
  await closesAt400(page)
  await reply()
  await expect(toastState(page)).toHaveText('Not confirmed')
  await expect(toastMessage(page)).toHaveText(/^Couldn't save "Lunch with Lia": /)
  expect(await offers(page)).toEqual(['Retry', 'Discard'])
  expect(await answered(page), 'no pulse for a failure').toEqual(['toast 320ms'])
})

// ─── Closing while it saves ─────────────────────────────────────────────────────────────────────

test('closing while it saves: Close', async ({ page }) => {
  const server = await openForSaves(page)
  await KINDS[0].fill(await openForm(page))
  await ready(page)
  const reply = server.hold()
  await mainButton(page).click()
  await says(page, ['save: Saving…'])
  await closeForm(page)
  await expect(anyForm(page), 'at once').toHaveCount(0)
  await expect(addButton(page)).toBeFocused()
  await says(page, ['toast: Saving…'])
  await reply()
  await says(page, ['reply', 'toast: Saved'])
  expect(await answered(page)).toEqual(['toast 320ms', 'check 480ms'])
  // The same once it says "Saved", when the pulse has been seen already.
  await openForm(page)
  await KINDS[0].fill(formOf(page))
  await ready(page)
  await mainButton(page).click()
  await says(page, ['save: Saving…', 'save: Saved'])
  await closeForm(page)
  await expect(anyForm(page), 'during the pulse').toHaveCount(0)
  await expect(toastState(page).last()).toHaveText('Saved')
  expect(await answered(page)).toEqual(['button 480ms', 'toast 320ms'])
  await page.clock.runFor(1_000)
  expect(server.made).toHaveLength(2)
})

test('closing while it saves: Escape', async ({ page }) => {
  // Whatever was changed is on its way, so it closes at once, without a question (STU-998).
  const server = await openForSaves(page)
  await openChanged(page, false)
  await ready(page)
  const reply = server.hold()
  await mainButton(page).click()
  await says(page, ['save: Saving…'])
  await page.keyboard.press('Escape')
  await expect(anyForm(page), 'at once').toHaveCount(0)
  await says(page, ['toast: Saving…'])
  await reply()
  await says(page, ['reply', 'toast: Saved'])
  await page.clock.resume()
  await openForm(page)
  await KINDS[0].fill(formOf(page))
  await ready(page)
  const next = server.hold()
  await mainButton(page).click()
  await says(page, ['save: Saving…'])
  await page.keyboard.press('Escape')
  await expect(anyForm(page), 'with everything typed by hand too').toHaveCount(0)
  await says(page, ['toast: Saving…'])
  await next()
  await says(page, ['reply', 'toast: Saved'])
  expect(server.made).toHaveLength(2)
})

for (const how of ['Back', 'a link'] as const) {
  test(`closing while it saves: ${how}`, async ({ page }) => {
    const server = await openForSaves(page, '/')
    await navTab(page, 'Forecast').click()
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Forecast')
    await KINDS[0].fill(await openForm(page))
    await ready(page)
    const reply = server.hold()
    await mainButton(page).click()
    await says(page, ['save: Saving…'])
    if (how === 'Back') await page.goBack()
    // The page behind a dialog takes no press, but an address can still change under it.
    else await navTab(page, 'Accounts').evaluate((link: HTMLElement) => link.click())
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(how === 'Back' ? 'Home' : 'Accounts')
    await expect(anyForm(page)).toHaveCount(0)
    await expect(toastState(page)).toHaveText('Saving…')
    await reply()
    await expect(toastState(page)).toHaveText('Saved')
    await page.clock.runFor(5_000)
    expect(server.tries).toHaveLength(1)
    expect(server.made).toHaveLength(1)
  })
}

test('closing while it saves: an edit whose page goes', async ({ page }) => {
  // The form of a row belongs to its page, and goes with it.
  const server = await openForSaves(page)
  await openChanged(page)
  await ready(page)
  const reply = server.hold()
  await mainButton(page).click()
  await says(page, ['save: Saving…'])
  await navTab(page, 'Accounts').evaluate((link: HTMLElement) => link.click())
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Accounts')
  await expect(anyForm(page)).toHaveCount(0)
  await expect(toastState(page)).toHaveText('Saving…')
  await reply()
  await expect(toastState(page)).toHaveText('Saved')
  expect(server.tries).toHaveLength(1)
})

test('closing while it saves: a reload, and Retry makes it once', async ({ page }) => {
  const server = await openForSaves(page)
  await KINDS[0].fill(await openForm(page))
  await ready(page)
  // The server has it, and the page is gone before it hears so.
  const reply = server.hold()
  await mainButton(page).click()
  await expect.poll(() => server.tries.length).toBe(1)
  await page.reload()
  await reply()
  await expect.poll(() => server.made.length).toBe(1)
  await expect(toastState(page)).toHaveText('Not confirmed', { timeout: 15_000 })
  expect(await offers(page)).toEqual(['Retry', 'Discard'])
  await saveToast(page).getByTestId('save-toast-retry').click()
  await expect(toastState(page)).toHaveText('Saved')
  expect(server.tries[1]).toEqual(server.tries[0])
  expect(server.made, 'one entry').toHaveLength(1)
})

for (const at of ['with the form open', 'once the form has closed'] as const) {
  test(`closing while it saves: the session ends, ${at}`, async ({ page }) => {
    const server = await openForSaves(page)
    await page.route('**/api/v1/auth/refresh', (route) => route.fulfill({ status: 401, json: { detail: 'Signed out' } }))
    // The pages loaded from here on don't start signed in again.
    await page.addInitScript(() => {
      for (const key of ['access_token', 'user']) window.localStorage.removeItem(key)
    })
    await KINDS[0].fill(await openForm(page))
    await ready(page)
    server.reply = 'signed out'
    const reply = server.hold()
    await mainButton(page).click()
    if (at === 'once the form has closed') await closesAt400(page)
    await reply()
    await expect(page).toHaveURL(/\/login/, { timeout: 15_000 })
    await page.clock.resume()
    expect(await stored(page), 'it stays on this device').toBe(1)
    await expect(saveToast(page)).toHaveCount(0)
    await addRoutes(page, [loginRoute({ access_token: 'another-token', token_type: 'bearer', expires_in: 3600 })])
    await page.locator('input[type="email"]').fill('mara@example.com')
    await page.locator('input[type="password"]').fill('made-up-password')
    await page.locator('button[type="submit"]').click()
    await expect(toastState(page)).toHaveText('Not confirmed', { timeout: 15_000 })
    expect(await offers(page)).toEqual(['Retry', 'Discard'])
    server.reply = 'saved'
    await saveToast(page).getByTestId('save-toast-retry').click()
    await expect(toastState(page)).toHaveText('Saved')
    expect(server.tries.every((t) => t.key === server.tries[0].key)).toBe(true)
    expect(server.made).toHaveLength(1)
  })
}

// ─── Save and add another ───────────────────────────────────────────────────────────────────────

const typedIn = (page: Page): Promise<string[]> =>
  Promise.all([descriptionBox(formOf(page)).inputValue(), formOf(page).locator('#transaction-amount').inputValue()])

test('save and add another: quick, and the next one during the pulse', async ({ page }) => {
  const server = await openForSaves(page)
  await KINDS[0].fill(await openForm(page))
  await ready(page)
  const reply = server.hold()
  await anotherButton(page).click()
  await says(page, ['another: Saving…'])
  expect(await typedIn(page), 'nothing is cleared before the reply').toEqual(['Lunch with Lia', '420.5'])
  // Typed for the next one while the first is on its way.
  await descriptionBox(formOf(page)).fill('Coffee')
  await reply()
  await says(page, ['reply', 'another: Saved', 'toast: Saved'])
  await expect(toastMessage(page)).toHaveText('Lunch with Lia · ₱420.50')
  expect(await offers(page)).toEqual(['View', 'Undo'])
  expect((await answered(page)).sort(), 'one pulse, on the button').toEqual(['button 480ms', 'toast 320ms'])
  await expect(descriptionBox(formOf(page)), 'what was changed since stays').toHaveValue('Coffee')
  await expect(formOf(page).locator('#transaction-amount')).toHaveValue('')
  await expect(account(formOf(page)), 'as today').toContainText('GCash')
  await expect(amountBox(formOf(page))).toBeFocused()
  await expect(formOf(page).getByTestId('transaction-saved-notice')).toHaveText('Saved "Lunch with Lia ₱420.50"')
  await formOf(page).locator('#transaction-amount').fill('90')
  await anotherButton(page).click()
  await expect.poll(() => server.made.length).toBe(2)
  await expect(anotherButton(page)).toHaveText(/Saved$/)
  expect(server.made.map((m) => (m.body as { description: string; amount: number }).description)).toEqual(['Lunch with Lia', 'Coffee'])
  expect(server.made[1].key).not.toBe(server.made[0].key)
  await words(page)
  await page.clock.runFor(1_599)
  expect(await words(page)).toEqual([])
  await page.clock.runFor(1)
  await says(page, ['another: Save, add another'])
  await expect(anyForm(page), 'it stays open').toHaveCount(1)
})

test('save and add another: slow, and then refused', async ({ page }) => {
  const server = await openForSaves(page)
  await KINDS[0].fill(await openForm(page))
  await ready(page)
  server.reply = 'refused'
  const reply = server.hold()
  await anotherButton(page).click()
  await formOf(page).locator('#transaction-amount').fill('95')
  await page.clock.runFor(399)
  expect(await typedIn(page)).toEqual(['Lunch with Lia', '95'])
  await expect(saveToast(page)).toHaveCount(0)
  await page.clock.runFor(1)
  await says(page, ['another: Saving…', 'another: Save, add another', 'toast: Saving…'])
  expect(await typedIn(page), 'cleared, but for what was changed since').toEqual(['', '95'])
  await expect(amountBox(formOf(page))).toBeFocused()
  await expect(formOf(page).getByTestId('transaction-saved-notice')).toHaveText('Saving "Lunch with Lia ₱420.50"…')
  // The next goes behind it, with a key of its own.
  await descriptionBox(formOf(page)).fill('Coffee')
  await mainButton(page).click()
  // The first is refused all the same: its answer was settled as it was sent.
  server.reply = 'saved'
  await reply()
  await expect(toastState(page).first()).toHaveText('Not saved')
  await expect.poll(() => server.tries.length).toBe(2)
  expect(server.tries[1].key).not.toBe(server.tries[0].key)
  expect((server.tries[1].body as { description: string }).description).toBe('Coffee')
  await closeForm(page)
  expect(await saveToast(page).first().locator('button.button').allInnerTexts()).toEqual(['Edit', 'Discard'])
  await editToast(page).first().click()
  await KINDS[0].typed(formOf(page))
})

test('save and add another: a slow one gets no answer', async ({ page }) => {
  const server = await openForSaves(page)
  await KINDS[0].fill(await openForm(page))
  await ready(page)
  server.reply = 'lost'
  const reply = server.hold()
  await anotherButton(page).click()
  await page.clock.runFor(400)
  await expect(descriptionBox(formOf(page))).toHaveValue('')
  await descriptionBox(formOf(page)).fill('Coffee')
  await reply()
  await expect(toastState(page)).toHaveText('Not confirmed')
  await expect(descriptionBox(formOf(page)), 'the next one is left alone').toHaveValue('Coffee')
  await expect(formError(page)).toHaveCount(0)
  server.reply = 'saved'
  await saveToast(page).getByTestId('save-toast-retry').click()
  await expect(toastState(page)).toHaveText('Saved')
  expect(await answered(page), 'the pulse is the check\'s').toEqual(['toast 320ms', 'check 480ms'])
  expect(server.made).toHaveLength(1)
})

test('save and add another: a quick failure clears nothing', async ({ page }) => {
  const server = await openForSaves(page)
  await KINDS[0].fill(await openForm(page))
  await ready(page)
  server.reply = 'refused'
  await anotherButton(page).click()
  await expect(formError(page)).toHaveText(REFUSED)
  await KINDS[0].typed(formOf(page))
  await expect(saveToast(page)).toHaveCount(0)
  server.reply = 'dropped'
  await anotherButton(page).click()
  await expect(formError(page)).toHaveText(NO_ANSWER)
  await descriptionBox(formOf(page)).focus()
  await page.keyboard.type('x')
  await KINDS[0].typed(formOf(page))
  server.reply = 'saved'
  await anotherButton(page).click()
  await expect(descriptionBox(formOf(page))).toHaveValue('')
  await expect(toastState(page)).toHaveText('Saved')
  expect(server.tries[2]).toEqual(server.tries[1])
  expect(server.tries[1].key).not.toBe(server.tries[0].key)
  expect(server.made).toHaveLength(1)
})

/** What a quick refusal leaves when something of the next entry was typed meanwhile: the first in its toast, the next in the form. */
async function bothKept(page: Page, next: (form: Locator) => Promise<void>): Promise<void> {
  await expect(toastState(page)).toHaveText('Not saved')
  await expect(toastMessage(page)).toContainText(REFUSED)
  expect(await offers(page)).toEqual(['Edit', 'Discard'])
  expect(await stored(page), 'this device keeps it too').toBe(1)
  await next(formOf(page))
  await expect(formError(page), 'the form says nothing of the first').toHaveCount(0)
  await expect(formOf(page).getByTestId('transaction-saved-notice')).toHaveText('')
  await expect(mainButton(page)).toHaveText('Save')
  await expect(anotherButton(page)).toHaveText('Save, add another')
  // Edit takes nothing's place without asking.
  await editToast(page).click()
  await asked(page)
  await keepEditing(page)
  await next(formOf(page))
  await expect(toastState(page)).toHaveText('Not saved')
}

/** Saves the next entry, then the first from its toast's Edit: each is made once, with a key of its own. */
async function bothSaved(page: Page, server: SaveServer, first: Kind): Promise<Try[]> {
  const before = server.tries.length
  server.reply = 'saved'
  await mainButton(page).click()
  await expect.poll(() => server.made.length).toBe(1)
  await expect(mainButton(page)).toHaveText(/Saved$/)
  await page.clock.runFor(480)
  await expect(anyForm(page)).toHaveCount(0)
  await editToast(page).click()
  await first.typed(formOf(page))
  await expect(formError(page)).toHaveText(REFUSED)
  await mainButton(page).click()
  await expect.poll(() => server.made.length).toBe(2)
  await expect(mainButton(page)).toHaveText(/Saved$/)
  await page.clock.runFor(480)
  await expect(anyForm(page)).toHaveCount(0)
  await expect(failedToast(page)).toHaveCount(0)
  expect(await stored(page)).toBe(0)
  expect(server.tries).toHaveLength(before + 2)
  expect(new Set([server.tries[0], ...server.made].map((t) => t.key)).size, 'three requests to make an entry, three keys').toBe(3)
  expect(server.made[1].body, 'the first goes as it was').toEqual(server.tries[0].body)
  return server.made
}

const NEXT: readonly { name: string; first: Kind; change: (form: Locator) => Promise<void>; holds: (form: Locator) => Promise<void>; sends: (body: unknown) => void }[] = [
  {
    name: 'the next one typed',
    first: KINDS[0],
    change: async (form) => {
      await describe(form, 'Coffee')
      await form.locator('#transaction-amount').fill('95')
    },
    holds: async (form) => {
      await expect(descriptionBox(form)).toHaveValue('Coffee')
      await expect(form.locator('#transaction-amount')).toHaveValue('95')
      await expect(account(form)).toContainText('GCash')
    },
    sends: (body) => expect(body).toMatchObject({ description: 'Coffee', amount: 95 }),
  },
  {
    name: 'Repeat switched on',
    first: KINDS[0],
    change: async (form) => {
      await openMore(form)
      await form.getByTestId('repeat-toggle').check()
    },
    holds: async (form) => {
      await KINDS[0].typed(form)
      await expect(form.getByTestId('repeat-toggle')).toBeChecked()
    },
    sends: (body) => expect(body).toHaveProperty('repeat'),
  },
  {
    name: 'Installment switched off',
    first: KINDS[4],
    change: async (form) => {
      await form.getByTestId('installment-toggle').uncheck()
      await form.locator('#transaction-amount').fill('95')
    },
    holds: async (form) => {
      await expect(descriptionBox(form)).toHaveValue('Washing machine')
      await expect(form.getByTestId('installment-toggle')).not.toBeChecked()
      await expect(form.locator('#transaction-amount')).toHaveValue('95')
    },
    sends: (body) => expect(body).toMatchObject({ description: 'Washing machine', amount: 95 }),
  },
]
for (const { name, first, change, holds, sends } of NEXT) {
  test(`save and add another: a quick failure, with ${name} meanwhile`, async ({ page }) => {
    const server = await openForSaves(page)
    await first.fill(await openForm(page))
    await ready(page)
    server.reply = 'refused'
    const reply = server.hold()
    await anotherButton(page).click()
    await expect.poll(() => server.tries.length).toBe(1)
    await change(formOf(page))
    await reply()
    await bothKept(page, holds)
    expect(await answered(page), 'no pulse').toEqual(['toast 320ms'])
    sends((await bothSaved(page, server, first))[0].body)
  })
}

test('save and add another: a quick failure, after no answer, with the next one typed', async ({ page }) => {
  const server = await openForSaves(page)
  await KINDS[0].fill(await openForm(page))
  await ready(page)
  server.reply = 'dropped'
  const reply = server.hold()
  await anotherButton(page).click()
  await expect.poll(() => server.tries.length).toBe(1)
  await NEXT[0].change(formOf(page))
  await reply()
  await expect(formError(page)).toHaveText(NO_ANSWER)
  server.reply = 'refused'
  await mainButton(page).click()
  await expect.poll(() => server.tries.length).toBe(2)
  expect(server.tries[1], 'the same one again').toEqual(server.tries[0])
  await bothKept(page, NEXT[0].holds)
  NEXT[0].sends((await bothSaved(page, server, KINDS[0]))[0].body)
})

test('save and add another: Edit asks before it takes the place of a next entry, and not of an empty form', async ({ page }) => {
  const server = await openForSaves(page)
  await KINDS[0].fill(await openForm(page))
  await ready(page)
  server.reply = 'refused'
  const reply = server.hold()
  await anotherButton(page).click()
  await page.clock.runFor(400)
  await expect(descriptionBox(formOf(page))).toHaveValue('')
  await reply()
  await expect(toastState(page)).toHaveText('Not saved')
  await descriptionBox(formOf(page)).fill('Coffee')
  await editToast(page).click()
  await asked(page)
  await keepEditing(page)
  await expect(descriptionBox(formOf(page))).toHaveValue('Coffee')
  await descriptionBox(formOf(page)).fill('')
  await editToast(page).click()
  await KINDS[0].typed(formOf(page))
  await expect(saveToast(page)).toHaveCount(0)
})

// ─── Every kind of save, in the four cases ──────────────────────────────────────────────────────

const EDIT: Kind = {
  name: 'an edit',
  url: `/transactions/${changed.id}`,
  fill: async (form) => form.locator('#transaction-amount').fill('77'),
  typed: async (form) => {
    await expect(descriptionBox(form)).toHaveValue(CHANGED_NAME)
    await expect(form.locator('#transaction-amount')).toHaveValue('77')
  },
}
/** What the toast says and offers once each is saved. */
const SAVED: Record<string, [string, string[]]> = {
  'an expense': ['Saved', ['View', 'Undo']],
  'an income': ['Saved', ['View', 'Undo']],
  'a transfer': ['Saved', ['View', 'Undo']],
  'a repeating entry': ['Saved', ['View']],
  // It starts with its first payment, which is an entry to view.
  'an installment plan': ['Saved', ['View']],
  'an installment plan that starts later': ['Installment plan saved', []],
  'an edit': ['Saved', ['View']],
}

for (const kind of [...KINDS, EDIT]) {
  test(`every kind of save: ${kind.name}`, async ({ page }) => {
    test.setTimeout(90_000)
    const server = await openForSaves(page, '/transactions')
    const open = async (): Promise<void> => {
      await page.clock.resume()
      if (kind === EDIT) await openChanged(page)
      else await kind.fill(await openForm(page))
      await ready(page)
    }
    const [state, buttons] = SAVED[kind.name]
    // Refused, then no answer, then saved: all in the one form.
    await open()
    server.reply = 'refused'
    await mainButton(page).click()
    await expect(anyForm(page).getByText(REFUSED)).toBeVisible()
    await kind.typed(formOf(page))
    await expect(mainButton(page), 'a plan reads its card again first').toBeEnabled()
    server.reply = 'dropped'
    await mainButton(page).click()
    await expect(formError(page)).toHaveText(NO_ANSWER)
    await kind.typed(formOf(page))
    await expect(saveToast(page)).toHaveCount(0)
    server.reply = 'saved'
    await words(page)
    await mainButton(page).click()
    await says(page, ['save: Saving…', 'save: Saved'])
    await page.clock.runFor(480)
    await expect(anyForm(page)).toHaveCount(0)
    await expect(toastState(page)).toHaveText(state)
    expect(await offers(page)).toEqual(buttons)
    const keys = server.tries.map((t) => t.key)
    expect([keys[1] === keys[0], keys[2] === keys[1]]).toEqual([false, true])
    expect(server.made).toHaveLength(1)
    await page.clock.runFor(6_000)
    await expect(saveToast(page)).toHaveCount(0)

    // And slow, saved or refused.
    await open()
    let reply = server.hold()
    await mainButton(page).click()
    await closesAt400(page)
    await expect(toastState(page)).toHaveText('Saving…')
    await reply()
    await expect(toastState(page)).toHaveText(state)
    expect(await offers(page)).toEqual(buttons)
    await page.clock.runFor(6_000)
    await open()
    server.reply = 'refused'
    reply = server.hold()
    await mainButton(page).click()
    await closesAt400(page)
    await reply()
    await expect(toastState(page)).toHaveText('Not saved')
    await expect(toastMessage(page)).toContainText(REFUSED)
    expect(await offers(page)).toEqual(['Edit', 'Discard'])
    await editToast(page).click()
    await kind.typed(formOf(page))
    await expect(anyForm(page).getByText(REFUSED)).toBeVisible()
  })
}

for (const at of ['with the form open', 'once the form has closed'] as const) {
  test(`every kind of save: an edit changed by someone else, ${at}`, async ({ page }) => {
    const server = await openForSaves(page, '/transactions')
    await openChanged(page)
    await ready(page)
    server.reply = 'changed'
    const reply = server.hold()
    await mainButton(page).click()
    if (at === 'once the form has closed') await closesAt400(page)
    await reply()
    await expect(anyForm(page), 'the toast has the choices').toHaveCount(0)
    await expect(toastState(page)).toHaveText('Not saved')
    expect(await offers(page)).toEqual(['Load the latest', 'Save mine anyway', 'Discard'])
    expect(await answered(page)).toEqual(['toast 320ms'])
  })
}

// ─── Several saves, and the other dialogs ───────────────────────────────────────────────────────

/**
 * Makes these entries with "Save, add another", each reply held, and closes the form. What it returns lets the replies
 * go. The first one's goes after `answerAfter` of them.
 */
async function saveSeveral(page: Page, server: SaveServer, names: string[], answerAfter?: number): Promise<(() => Promise<void>)[]> {
  const form = await openForm(page)
  await KINDS[0].fill(form)
  await ready(page)
  const replies: (() => Promise<void>)[] = []
  for (const name of names) {
    await descriptionBox(form).fill(name)
    await form.locator('#transaction-amount').fill('10')
    replies.push(server.hold())
    await anotherButton(page).click()
    await page.clock.runFor(400)
    await expect(descriptionBox(form)).toHaveValue('')
    if (replies.length === 1) await expect.poll(() => server.tries.length).toBe(1)
    if (replies.length === answerAfter) {
      await replies[0]()
      await expect(toastState(page).first()).toHaveText('Saved')
    }
  }
  await closeForm(page)
  await endMoves(page)
  return replies
}

test('several saves', async ({ page }) => {
  const server = await openForSaves(page)
  const replies = await saveSeveral(page, server, ['First', 'Second', 'Third'])
  const seen = (): Promise<string[]> => saveToast(page).evaluateAll((all) => all.map((t) => [...t.querySelectorAll('[data-testid^="save-toast-"]:is(p)')].map((p) => (p as HTMLElement).innerText).join(', ')))
  const ids = (): Promise<(string | null)[]> => saveToast(page).evaluateAll((all) => all.map((t) => t.getAttribute('data-client-id')))
  expect(await seen()).toEqual(['Saving…, First · ₱10.00', 'Saving…, Second · ₱10.00', 'Saving…, Third · ₱10.00'])
  expect(await answered(page), 'each moves once').toEqual(['toast 320ms', 'toast 320ms', 'toast 320ms'])
  const order = await ids()
  expect(server.tries, 'one at a time').toHaveLength(1)
  // The second and third wait at the last gate, so all are let go, the last one last.
  await replies[0]()
  await expect(toastState(page).first()).toHaveText('Saved')
  expect(await answered(page)).toEqual(['check 480ms'])
  expect(await ids(), 'in their places').toEqual(order)
  await page.clock.runFor(5_999)
  await expect(saveToast(page)).toHaveCount(3)
  await page.clock.runFor(1)
  await expect(saveToast(page), 'gone 6 seconds after it could be seen').toHaveCount(2)
  await replies[2]()
  await expect(toastState(page)).toHaveText(['Saved', 'Saved'])
  expect(await ids()).toEqual(order.slice(1))
  expect(await answered(page)).toEqual(['check 480ms', 'check 480ms'])
  expect(server.made.map((m) => (m.body as { description: string }).description)).toEqual(['First', 'Second', 'Third'])
})

test('several saves: one behind the others', async ({ page }) => {
  const server = await openForSaves(page)
  const replies = await saveSeveral(page, server, ['First', 'Second', 'Third', 'Fourth', 'Fifth'])
  expect(await answered(page)).toEqual(Array(5).fill('toast 320ms'))
  await expect(saveToast(page), 'four at most').toHaveCount(4)
  // Its reply comes while it can't be seen, so its 6 seconds don't begin.
  await replies[0]()
  await expect.poll(() => server.tries.length).toBe(2)
  await page.clock.runFor(10_000)
  expect(await answered(page)).toEqual([])
  await page.getByTestId('toast-more').click()
  await expect(toastState(page)).toHaveText(['Saved', 'Saving…', 'Saving…', 'Saving…', 'Saving…'])
  expect(await answered(page), 'it came before, so only its check moves').toEqual(['check 480ms'])
  await page.clock.runFor(5_999)
  await expect(saveToast(page)).toHaveCount(5)
  await page.clock.runFor(1)
  await expect(saveToast(page)).toHaveCount(4)
})

test('several saves: one that later ones push behind', async ({ page }) => {
  const server = await openForSaves(page)
  await saveSeveral(page, server, ['First', 'Second', 'Third', 'Fourth', 'Fifth'], 4)
  await expect(toastState(page)).toHaveText(Array(4).fill('Saving…'))
  expect((await answered(page)).sort()).toEqual(['check 480ms', ...Array<string>(5).fill('toast 320ms')])
  await page.getByTestId('toast-more').click()
  await expect(toastState(page)).toHaveText(['Saved', ...Array<string>(4).fill('Saving…')])
  expect(await answered(page), 'back in sight, nothing moves again').toEqual([])
})

for (const [what, open, submit, first, last] of [
  ['Mark paid', (page: Page) => chooseFromRow(page.getByTestId('due-row').filter({ has: page.getByTestId('due-mark-paid') }).first(), 'Change amount or account'), (page: Page) => page.getByTestId('mark-paid-submit').click(), 'Saving…', 'Saved'],
  [
    'Pay card',
    async (page: Page) => {
      await page.getByTestId('due-pay').first().click()
      await page.getByTestId('card-pay-amount').fill('750')
    },
    (page: Page) => page.getByTestId('card-pay-submit').click(),
    'Saving…',
    'Saved',
  ],
  [
    'Post',
    async (page: Page) => {
      await page.locator(`[data-transaction-id="${changed.id}"]`).first().click()
      await page.locator('.modal-backdrop').getByRole('button', { name: 'Mark as posted' }).click()
    },
    (page: Page) => page.locator('.modal-backdrop').getByRole('button', { name: 'Save posted amount' }).click(),
    'Saving…',
    'Saved',
  ],
  [
    'Delete',
    async (page: Page) => {
      await page.locator(`[data-transaction-id="${changed.id}"]`).first().click()
      await page.locator('.modal-backdrop').getByRole('button', { name: 'Delete transaction' }).click()
    },
    (page: Page) => page.getByTestId('confirm-dialog-confirm').click(),
    'Deleting…',
    'Deleted',
  ],
] as const) {
  test(`several saves: ${what} closes at once, with the new toast`, async ({ page }) => {
    // The due list's payments are on Plans, and a row's own dialog on Activity.
    const due = what === 'Mark paid' || what === 'Pay card'
    await openForSaves(page, due ? '/allocations?tab=recurring' : '/transactions', undefined, what === 'Post' ? { ...changed, is_posted: false, posting_date: undefined } : changed)
    await addRoutes(page, dialogRoutes())
    if (due) await expandDue(page)
    let answer: () => void = () => undefined
    const held = new Promise<void>((resolve) => (answer = resolve))
    await page.route('**/api/v1/**', async (route) => {
      if (route.request().method() === 'GET') return route.fallback()
      await held
      return route.fulfill({ status: 200, json: changed })
    })
    await open(page)
    await ready(page)
    await submit(page)
    await expect(page.locator('.modal-backdrop'), 'at once').toHaveCount(0)
    await expect(toastState(page)).toHaveText(first)
    await page.clock.runFor(10_000)
    await expect(toastState(page)).toHaveText(first)
    answer()
    await expect(toastState(page)).toHaveText(last)
    // STU-993: a payment from the due list pulses on its row's button, and not again on the toast.
    expect(await answered(page), 'a delete does not pulse').toEqual(what === 'Delete' ? ['toast 320ms'] : ['toast 320ms', due ? 'button 480ms' : 'check 480ms'])
  })
}

// ─── The form as drawn (STU-996) ────────────────────────────────────────────────────────────────

/** Whether this is the project with the phone's screen. */
const onPhone = (page: Page): boolean => page.viewportSize()!.width < 768
/** The page the form is over, with loans, an account in dollars and rows of every kind. */
async function openOverActivity(page: Page, data = ABROAD): Promise<void> {
  await openPage(page, '/transactions', 'Activity', data)
}
async function openRow(page: Page, row: FullTransaction): Promise<Locator> {
  await addRoutes(page, [apiRoute<FullTransaction>('GET', `/transactions/${row.id}`, row), apiRoute<FullTransaction>('PUT', `/transactions/${row.id}`, row)])
  return openEdit(page, row.id)
}
const typeButton = (form: Locator, name: 'Expense' | 'Income' | 'Transfer'): Locator => form.getByRole('button', { name, exact: true })
const sign = (form: Locator): Locator => form.getByTestId('amount-sign')
const closeOptions = async (form: Locator): Promise<void> => {
  if ((await moreOptions(form).getAttribute('aria-expanded')) === 'true') await moreOptions(form).click()
  await expect(moreOptions(form)).toHaveAttribute('aria-expanded', 'false')
}

interface Part {
  name: string
  box: Rect
}
interface Rect {
  left: number
  top: number
  width: number
  height: number
}
/** What the form shows, from the top: each part by its label or its words. */
const partsOf = (form: Locator): Promise<Part[]> =>
  form.evaluate((root) =>
    [...root.querySelectorAll('[aria-label="Transaction type"], .label, [data-testid="recent-entries"], [data-testid="more-options"], [data-entry-buttons] button')]
      .filter((part) => (part as HTMLElement).checkVisibility())
      .map((part) => {
        const { left, top, width, height } = part.getBoundingClientRect()
        return { name: part.getAttribute('aria-label') ?? (part as HTMLElement).innerText.trim(), box: { left, top, width, height } }
      }),
  )
const boxOf = (part: Locator): Promise<Rect> =>
  part.evaluate((el) => {
    const { left, top, width, height } = el.getBoundingClientRect()
    return { left, top, width, height }
  })
/** The part of the form that scrolls. */
const fieldsOf = (form: Locator): Locator => form.locator('[data-entry-fields]')
/** Whether all of it shows between the title and the buttons. */
const inFields = (part: Locator): Promise<boolean> =>
  part.evaluate((el) => {
    const [box, seen] = [el.getBoundingClientRect(), el.closest('[data-entry-fields]')!.getBoundingClientRect()]
    return box.top >= seen.top && box.bottom <= seen.bottom
  })

const SHARED = household.transactions.find((t) => t.view === 'shared_full')
if (!SHARED) throw new Error('no shared row in the household fixture')

test('approved form', async ({ page }) => {
  const isPhone = onPhone(page)
  await openOverActivity(page)
  const END = ['Date', 'Tags (optional)', 'More options']
  const NEW = ['Save', 'Save, add another']
  const inOrder = async (form: Locator, names: string[], why: string): Promise<void> => {
    await expect.poll(async () => (await partsOf(form)).map((part) => part.name), why).toEqual(names)
    const parts = await partsOf(form)
    const at = (name: string): Rect => parts.find((part) => part.name === name)!.box
    // On desktop the date and the tags share a line.
    for (const [i, { name, box }] of parts.entries()) {
      if (i === 0 || name.startsWith('Save') || (name === 'Tags (optional)' && !isPhone)) continue
      expect(box.top, `${why}: ${name} is under ${parts[i - 1].name}`).toBeGreaterThan(parts[i - 1].box.top)
    }
    if (names.includes('Tags (optional)')) {
      if (isPhone) expect(at('Tags (optional)').left).toBe(at('Date').left)
      else expect(at('Tags (optional)').top).toBe(at('Date').top)
    }
  }

  const form = await openForm(page)
  await expect(entryPanel(page).getByRole('heading', { level: 2 })).toHaveText('Add entry')
  await expect(amountBox(form), 'it starts on the amount').toBeFocused()
  await expect(entryPanel(page).getByRole('button', { name: 'Cancel' })).toHaveCount(0)
  await inOrder(form, ['Transaction type', 'Amount', 'Recent', 'What was it?', 'Paid with', 'Category', ...END, ...NEW], 'a new expense')
  const types = form.getByRole('group', { name: 'Transaction type' })
  expect(await types.getByRole('button').allInnerTexts()).toEqual(['Expense', 'Income', 'Transfer'])
  const inner = await fieldsOf(form).evaluate((el) => el.clientWidth - 40)
  expect((await boxOf(types)).width, 'as wide as the form').toBeCloseTo(inner, 1)
  await expect(sign(form)).toHaveText('₱')
  /** How high the box is, and how large its digits. */
  const largeAsDrawn = (box: Locator) =>
    expect.poll(() => box.evaluate((el) => [el.parentElement!.getBoundingClientRect().height, getComputedStyle(el).fontSize])).toEqual([72, '32px'])
  await largeAsDrawn(amountBox(form))

  await typeButton(form, 'Income').click()
  await inOrder(form, ['Transaction type', 'Amount', 'What was it?', 'Into', 'Category', ...END, ...NEW], 'a new income')
  await typeButton(form, 'Transfer').click()
  await inOrder(form, ['Transaction type', 'Amount', 'What was it?', 'From', 'To', 'Contribution category', ...END, ...NEW], 'a new transfer')
  await chooseAccount(form, 'account_id', 'BPI Payroll')
  await expect(form.getByText('Recording in PHP (₱)')).toBeVisible()
  await chooseAccount(form, 'transfer_to_account_id', 'Dollar savings')
  const abroad = ['Transaction type', 'Amount sent (PHP)', 'Amount received (USD)', 'What was it?', 'From', 'To', 'Contribution category', ...END]
  await inOrder(form, [...abroad, ...NEW], 'a new transfer between currencies')
  await fieldsOf(form).evaluate((el) => (el.scrollTop = 0))
  expect(await inFields(form.locator('#transfer-received')), 'in view, not under More options').toBe(true)

  // The hint, with its way to a transfer, is under the types.
  await typeButton(form, 'Expense').click()
  await chooseAccount(form, 'account_id', 'Metrobank Savings')
  const way = form.getByRole('button', { name: 'Switch to transfer' })
  const [hint, amount, strip] = [await boxOf(way), await boxOf(amountBox(form)), await boxOf(types)]
  expect(hint.top).toBeGreaterThan(strip.top + strip.height)
  expect(hint.top + hint.height).toBeLessThan(amount.top)
  await way.click()
  await expect(typeButton(form, 'Transfer')).toHaveAttribute('aria-pressed', 'true')

  // With installments the box is the purchase total.
  await typeButton(form, 'Expense').click()
  await chooseAccount(form, 'account_id', 'HSBC Red Mastercard')
  await openMore(form)
  await form.getByTestId('installment-toggle').check()
  await expect(total(form)).toHaveAttribute('id', 'transaction-amount')
  await largeAsDrawn(total(form))
  await dropForm(page)

  // A change has the same order. The focus is where it was before: on the first thing in the panel.
  for (const [row, names, why] of [
    [ROWS.posted, ['Transaction type', 'Amount', 'What was it?', 'Paid with', 'Category', ...END, 'Save'], 'a posted expense'],
    [ownRow(7017, 'Payday', { transaction_type: 'credit', amount: 41250, category_id: 21, projected_amount: undefined, projected_currency: undefined }), ['Transaction type', 'Amount', 'What was it?', 'Into', 'Category', ...END, 'Save'], 'an income'],
    [ROWS.moved, [...abroad, 'Save'], 'a transfer between currencies'],
  ] as const) {
    const change = await openRow(page, row)
    await expect(entryPanel(page).getByRole('heading', { level: 2 })).toHaveText('Edit entry')
    await expect(entryPanel(page).getByRole('button', { name: 'Close', exact: true })).toBeFocused()
    await closeOptions(change)
    await inOrder(change, [...names], why)
    await expect(change.getByTestId('save-and-add-another')).toHaveCount(0)
  }

  // One that someone else entered: its category is theirs.
  await addRoutes(page, [apiRoute<Transaction>('GET', `/transactions/${SHARED.id}`, SHARED)])
  const theirs = await openEdit(page, SHARED.id)
  await closeOptions(theirs)
  await expect(theirs.getByTestId('shared-category')).toBeVisible()
  await expect(theirs.locator('[data-field="category_id"]')).toHaveCount(0)
  const seen = (await partsOf(theirs)).map((part) => part.name)
  expect(seen.slice(0, 5)).toEqual(['Transaction type', 'Amount', 'What was it?', 'Paid with', 'Category'])
  expect(seen.slice(-2)).toEqual(['More options', 'Save'])
})

test('a shared entry edit omits both creator fields', async ({ page }) => {
  await openOverActivity(page)
  const sent: unknown[] = []
  page.on('request', (request) => void (request.method() === 'PUT' && sent.push(request.postDataJSON())))
  await addRoutes(page, [apiRoute<Transaction>('GET', `/transactions/${SHARED.id}`, SHARED), apiRoute<Transaction>('PUT', `/transactions/${SHARED.id}`, SHARED)])
  const form = await openEdit(page, SHARED.id)
  await descriptionBox(form).fill('Water, both floors')
  await saveButton(form).click()
  await expect.poll(() => sent.length).toBe(1)
  expect(sent[0]).toMatchObject({ description: 'Water, both floors' })
  expect(sent[0]).not.toHaveProperty('category_id')
  expect(sent[0]).not.toHaveProperty('budget_entry_id')
})

test('the hint under the types: a card charge, a card payment and a savings contribution', async ({ page }) => {
  await openOverActivity(page)
  const form = await openForm(page)
  const strip = form.getByRole('group', { name: 'Transaction type' })
  const way = form.getByRole('button', { name: 'Switch to transfer' })
  /** The hint says `words` between the types and the amount. None of these offers a way to a transfer. */
  const hints = async (words: string): Promise<void> => {
    const said = form.getByText(words, { exact: true })
    await expect(said).toBeVisible()
    await expect(way).toHaveCount(0)
    await expect(async () => {
      const [hint, types, amount] = [await boxOf(said), await boxOf(strip), await boxOf(amountBox(form))]
      expect(hint.top, 'under the types').toBeGreaterThan(types.top + types.height)
      expect(hint.top + hint.height, 'above the amount').toBeLessThan(amount.top)
    }).toPass({ timeout: 5_000 })
  }

  await chooseAccount(form, 'account_id', 'HSBC Red Mastercard')
  await hints('This records a new charge on the card and increases what you owe. Paying the card off later is a Transfer from your funding account.')

  await typeButton(form, 'Transfer').click()
  await chooseAccount(form, 'account_id', 'BPI Payroll')
  await chooseAccount(form, 'transfer_to_account_id', 'HSBC Red Mastercard')
  await hints('Card payment: this reduces the balance you owe on the destination card.')

  await chooseAccount(form, 'transfer_to_account_id', 'Metrobank Savings')
  await hints('Savings contribution: the amount leaves the source account and lands in savings. Net worth is unchanged.')
})

test('more options: what is in it, and how many are set', async ({ page }) => {
  await openOverActivity(page)
  const form = await openForm(page)
  const more = moreOptions(form)
  const inside = form.locator('[data-more-options]')
  const caret = more.locator('svg')
  /** Each row there is, by its name. */
  const rows = async (): Promise<string[]> => (await inside.locator('.label:visible, [data-testid$="-toggle"]:visible [class*="font-medium"], [data-testid="posted-switch"] [class*="font-medium"]').allInnerTexts()).map((text) => text.trim())

  await expect(more).toHaveText('More options')
  await expect(more).toHaveAttribute('aria-expanded', 'false')
  await expect(inside).toBeHidden()
  const shut = await caret.getAttribute('data-icon')
  await more.click()
  await expect(inside).toBeVisible()
  expect(await caret.getAttribute('data-icon'), 'the caret turns at once').not.toBe(shut)
  await expect(inside.getByText("Turn off if it hasn't cleared yet")).toBeVisible()
  expect(await rows()).toEqual(['Posted', 'Posting date', 'Repeat', 'Recurring entry'])
  await chooseAccount(form, 'account_id', 'HSBC Red Mastercard')
  expect(await rows()).toEqual(['Posted', 'Posting date', 'Repeat', 'Pay in installments', 'Recurring entry'])
  await setPosted(form, false)
  expect(await rows(), 'a planned one has its currency').toEqual(['Posted', 'Posting date', 'Currency', 'Repeat', 'Pay in installments', 'Recurring entry'])
  await expect(form.getByTestId('posting-date')).toBeDisabled()
  await setPosted(form, true)
  await typeButton(form, 'Income').click()
  expect(await rows()).toEqual(['Posted', 'Posting date', 'Repeat', 'Recurring entry'])
  await typeButton(form, 'Transfer').click()
  expect((await rows()).slice(0, 4)).toEqual(['Posted', 'Posting date', 'Transfer fee', 'Repeat'])

  // Each thing set is one more.
  await typeButton(form, 'Expense').click()
  const says = async (set: number): Promise<void> => {
    await closeOptions(form)
    await expect(more).toHaveText(set === 0 ? 'More options' : `More options, ${set} set`)
    await openMore(form)
    await expect(more, 'open, it says no more than its name').toHaveText('More options')
  }
  await says(0)
  await form.getByTestId('posting-date').fill('2026-03-11')
  await says(1)
  await form.getByTestId('repeat-toggle').check()
  await says(2)
  await setPosted(form, false)
  await says(2)
  await setPosted(form, true)
  await says(1)
  await form.getByTestId('repeat-toggle').uncheck()
  await says(0)
  await form.getByTestId('installment-toggle').check()
  await says(1)
  await form.getByTestId('installment-toggle').uncheck()
  await chooseIn(form.locator('#transaction-budget-entry'), { index: 1 })
  await says(1)
  await chooseIn(form.locator('#transaction-budget-entry'), '')
  await typeButton(form, 'Transfer').click()
  await form.locator('#transfer-fee').fill('0')
  await says(0)
  await form.locator('#transfer-fee').fill('15')
  await says(1)
  // A day that is the date's own isn't set apart, and none is not one.
  await form.getByTestId('posting-date').fill('')
  await says(1)
})

test('more options: what opens it', async ({ page }) => {
  await openOverActivity(page)
  const opened = (form: Locator, why: string): Promise<void> => expect(moreOptions(form), why).toHaveAttribute('aria-expanded', 'true')
  const form = await openForm(page)
  // A date to come turns Posted off, in sight, and says so under the date.
  await form.getByTestId('transaction-date').fill('2026-04-20')
  await opened(form, 'a date to come')
  await expect(postedSwitch(form)).not.toBeChecked()
  await closeOptions(form)
  await form.getByTestId('transaction-date').fill('2026-04-21')
  await expect(moreOptions(form), 'it was off already').toHaveAttribute('aria-expanded', 'false')
  await setPosted(form, true)
  await closeOptions(form)
  await form.getByTestId('transaction-date').fill('2026-03-11')
  await expect(moreOptions(form), 'nothing closes it or opens it for a day gone by').toHaveAttribute('aria-expanded', 'false')

  // A transfer into a loan has its interest.
  await typeButton(form, 'Transfer').click()
  await chooseAccount(form, 'account_id', 'BPI Payroll')
  await expect(moreOptions(form)).toHaveAttribute('aria-expanded', 'false')
  await chooseAccount(form, 'transfer_to_account_id', 'Pag-IBIG housing loan')
  await opened(form, 'a payment into a loan')
  await expect(form.locator('label[for="transfer-fee"]')).toHaveText('Interest')
  await dropForm(page)

  // A form that opens with something set, and one with nothing.
  await opened(await openRow(page, ROWS.planned), 'a planned entry')
  const plain = await openRow(page, ownRow(7010, 'Rice', { amount: 60, transaction_date: '2026-03-10T00:00:00Z', posting_date: '2026-03-10T00:00:00Z', budget_entry_id: undefined }))
  await expect(moreOptions(plain), 'nothing is set in it').toHaveAttribute('aria-expanded', 'false')
})

test('more options: a refused entry opens with what was set', async ({ page }) => {
  await mockEveryPage(page)
  await storeDraft(page, baseline['a repeating entry'].stored)
  await page.goto('/transactions')
  await editToast(page).click({ timeout: 15_000 })
  await expect(moreOptions(formOf(page))).toHaveAttribute('aria-expanded', 'true')
  await expect(formOf(page).getByTestId('repeat-toggle')).toBeChecked()
  await expect(formOf(page).getByTestId('recent-entries'), 'it is not a new one').toHaveCount(0)
})

test('more options: an error inside opens it and has the focus', async ({ page }) => {
  await openOverActivity(page)
  const sent = watchWrites(page)
  const form = await openForm(page)
  await KINDS[0].fill(form)
  /** Sets it wrong, closes More options and saves. */
  const refusedAt = async (field: Locator, set: () => Promise<void>, why: string): Promise<void> => {
    await openMore(form)
    await set()
    await closeOptions(form)
    await saveButton(form).click()
    await expect(moreOptions(form), why).toHaveAttribute('aria-expanded', 'true')
    await expect(field, why).toBeFocused()
    await expect.poll(() => inFields(field), `${why}: in view`).toBe(true)
    expect(sent, why).toEqual([])
  }
  const posting = form.getByTestId('posting-date')
  await refusedAt(posting, () => posting.fill('1899-03-01'), 'a posting date too far back')
  await posting.fill('2026-03-12')
  await form.getByTestId('repeat-toggle').check()
  const runs = form.getByTestId('repeat-fields').locator('input[type="number"]')
  await form.getByTestId('repeat-fields').getByRole('button', { name: 'After runs' }).click()
  await refusedAt(runs, () => runs.fill(''), 'a repeat with no number of runs')
  await form.getByTestId('repeat-toggle').uncheck()

  await chooseAccount(form, 'account_id', 'HSBC Red Mastercard')
  await openMore(form)
  await form.getByTestId('installment-toggle').check()
  const months = form.locator('#installment-months')
  await refusedAt(months, () => months.fill(''), 'installments with no months')
  await form.getByTestId('installment-toggle').uncheck()

  await typeButton(form, 'Transfer').click()
  await chooseAccount(form, 'account_id', 'BPI Payroll')
  await chooseAccount(form, 'transfer_to_account_id', 'GCash')
  const fee = form.locator('#transfer-fee')
  await refusedAt(fee, () => fee.fill('-5'), 'a fee below zero')
})

test('approved form: the ring around the amount', async ({ page }) => {
  await openOverActivity(page)
  for (const width of [360, 1440]) {
    await page.setViewportSize({ width, height: 900 })
    const form = await openForm(page)
    await endMoves(page)
    /** The ring as it is drawn around `box`, and what it is drawn with. */
    const ringOf = (box: Locator) =>
      box.evaluate((el) => {
        const { outlineStyle, outlineWidth, outlineColor, outlineOffset } = getComputedStyle(el)
        const { left, top, right, bottom } = el.getBoundingClientRect()
        const out = parseFloat(outlineOffset) + parseFloat(outlineWidth)
        return { look: [outlineStyle, outlineWidth, outlineColor].join(' '), left: left - out, top: top - out, right: right + out, bottom: bottom + out }
      })
    await descriptionBox(form).focus()
    const { look } = await ringOf(descriptionBox(form))
    expect(look, 'a ring to compare with').toMatch(/^solid 2px /)
    const box = amountBox(form).locator('..')
    expect((await ringOf(box)).look, 'none without the focus').not.toBe(look)

    const around = async (why: string): Promise<void> => {
      await expect(amountBox(form), why).toBeFocused()
      const ring = await ringOf(box)
      expect(ring.look, `${width}, ${why}: as every field's`).toBe(look)
      expect((await ringOf(amountBox(form))).look, `${width}, ${why}: one ring`).toMatch(/^none /)
      const [label, field, mark, digits] = [await boxOf(form.locator('label[for="transaction-amount"]')), await boxOf(descriptionBox(form)), await boxOf(sign(form)), await boxOf(amountBox(form))]
      expect(ring.left, `${width}, ${why}: as wide as the fields`).toBe(field.left)
      expect(ring.right).toBe(field.left + field.width)
      expect(ring.top, `${width}, ${why}: clear of the label`).toBeGreaterThanOrEqual(label.top + label.height)
      // Room for the ring itself and some air.
      expect(mark.left - ring.left, `${width}, ${why}: the sign is inside`).toBeGreaterThanOrEqual(4)
      expect(ring.right - (digits.left + digits.width), `${width}, ${why}: and the digits`).toBeGreaterThanOrEqual(4)
    }
    await amountBox(form).focus()
    await around('empty')
    await describe(form, 'Lunch')
    await chooseAccount(form, 'account_id', 'GCash')
    await amountBox(form).fill('0')
    await saveButton(form).click()
    const reason = form.locator('#transaction-amount-error')
    await expect(reason).toBeVisible()
    await around('refused')
    expect((await boxOf(reason)).top, 'the reason is under it').toBeGreaterThanOrEqual((await ringOf(box)).bottom)
    await dropForm(page)
  }
})

for (const { what, kind, reply, focus, reason } of [
  { what: 'repeat the server does not have', kind: KINDS[3], reply: { status: 405, json: { detail: 'Method Not Allowed' } }, focus: '[data-testid="repeat-retry"]', reason: /Repeat isn't available right now/ },
  { what: 'a repeat the server refuses', kind: KINDS[3], reply: { status: 422, json: { detail: [{ loc: ['body', 'repeat', 'something_new'], msg: REFUSAL, type: 'value_error' }] } }, focus: '[data-testid="repeat-toggle"] input', reason: new RegExp(REFUSAL) },
  { what: 'installments the server does not have', kind: KINDS[4], reply: { status: 405, json: { detail: 'Method Not Allowed' } }, focus: '[data-testid="installment-toggle"] input', reason: /Installments aren't available right now/ },
  { what: 'an installment plan the server refuses', kind: KINDS[4], reply: { status: 422, json: { detail: [{ loc: ['body', 'repeat', 'end_occurrences'], msg: REFUSAL, type: 'value_error' }] } }, focus: '[data-testid="installment-toggle"] input', reason: new RegExp(REFUSAL) },
] as const) {
  test(`more options: ${what} opens it, with the reason`, async ({ page }) => {
    await openOverActivity(page)
    await page.route(
      (url) => url.pathname === '/api/v1/transactions/repeating',
      (route) => (route.request().method() === 'POST' ? route.fulfill(reply) : route.fallback()),
    )
    const form = await openForm(page)
    await kind.fill(form)
    await closeOptions(form)
    await saveButton(form).click()
    await expect(moreOptions(form)).toHaveAttribute('aria-expanded', 'true')
    await expect(form.locator('[data-more-options]').getByText(reason).first()).toBeVisible()
    await expect(form.locator(focus)).toBeFocused()
    await kind.typed(form)
  })
}

test('more options: closing it keeps what was set, which is sent', async ({ page }) => {
  await openOverActivity(page)
  const sent = watchWrites(page)
  const form = await openForm(page)
  await KINDS[2].fill(form)
  await form.getByTestId('posting-date').fill('2026-03-11')
  await closeOptions(form)
  await expect(moreOptions(form)).toHaveText('More options, 2 set')
  await saveButton(form).click()
  await expect(form).toHaveCount(0)
  await expect.poll(() => sent.length).toBe(1)
  expect(sent[0].body).toMatchObject({ transfer_fee: 15, posting_date: '2026-03-11T00:00:00.000Z', amount: 2000 })
})

// ─── One box for two amounts ────────────────────────────────────────────────────────────────────

/** What the box shows, its sign, and which of the two amounts it is. */
const boxSays = async (form: Locator, value: string, currency: '₱' | '$' | '¥', posted: boolean, why: string): Promise<void> => {
  await expect(amountBox(form), why).toHaveValue(value)
  await expect(sign(form), why).toHaveText(currency)
  await expect(amountBox(form), why).toHaveAttribute('data-field', posted ? 'amount' : 'projected_amount')
}
/** Saves the form and returns the amounts that were sent. */
async function amountsSent(page: Page, form: Locator, sent: Sent[]): Promise<Record<string, unknown>> {
  sent.length = 0
  await saveButton(form).click()
  await expect(form).toHaveCount(0)
  await expect.poll(() => sent.length).toBe(1)
  const { is_posted, amount, currency, projected_amount, projected_currency } = sent[0].body as Record<string, unknown>
  await page.waitForLoadState('networkidle')
  return { is_posted, amount, currency, projected_amount, projected_currency }
}

test('amount when posted changes: a new entry in one currency', async ({ page }) => {
  await openOverActivity(page)
  const sent = watchWrites(page)
  for (const [account, symbol, currency] of [['GCash', '₱', 'PHP'], ['Dollar savings', '$', 'USD']] as const) {
    let form = await openForm(page)
    await describe(form, 'Lunch with Lia')
    await chooseAccount(form, 'account_id', account)
    await amountBox(form).fill('500')
    await boxSays(form, '500', symbol, true, `${account}, posted`)
    await setPosted(form, false)
    await boxSays(form, '500', symbol, false, `${account}, turned off`)
    await expectValue(currencySelect(form), currency)
    await amountBox(form).fill('450')
    await setPosted(form, true)
    await boxSays(form, '450', symbol, true, `${account}, turned on again`)
    expect(await amountsSent(page, form, sent)).toEqual({ is_posted: true, amount: 450, currency, projected_amount: 450, projected_currency: currency })

    // A number typed earlier in the same currency is not what it was planned at.
    form = await openForm(page)
    await describe(form, 'Lunch with Lia')
    await chooseAccount(form, 'account_id', account)
    await setPosted(form, false)
    await amountBox(form).fill('300')
    await setPosted(form, true)
    await amountBox(form).fill('320')
    expect(await amountsSent(page, form, sent)).toEqual({ is_posted: true, amount: 320, currency, projected_amount: 320, projected_currency: currency })

    // Turned off by a date to come.
    form = await openForm(page)
    await describe(form, 'Lunch with Lia')
    await chooseAccount(form, 'account_id', account)
    await amountBox(form).fill('500')
    await form.getByTestId('transaction-date').fill('2026-04-20')
    await boxSays(form, '500', symbol, false, `${account}, a date to come`)
    await form.getByTestId('transaction-date').fill('2026-03-11')
    await expect(postedSwitch(form), 'moving it back turns nothing on').not.toBeChecked()
    expect(await amountsSent(page, form, sent)).toMatchObject({ is_posted: false, currency, projected_amount: 500, projected_currency: currency })
  }
})

test('amount when posted changes: a new entry in two currencies', async ({ page }) => {
  await openOverActivity(page)
  const sent = watchWrites(page)
  let form = await openForm(page)
  await describe(form, 'Museum tickets')
  await chooseAccount(form, 'account_id', 'GCash')
  // Planned in dollars first: turned on, there is no number in pesos to show.
  await setPosted(form, false)
  await chooseIn(currencySelect(form), 'USD')
  await amountBox(form).fill('25')
  await boxSays(form, '25', '$', false, 'planned in dollars')
  await setPosted(form, true)
  await boxSays(form, '', '₱', true, 'never typed in pesos')
  await amountBox(form).fill('1460')
  await setPosted(form, false)
  await boxSays(form, '25', '$', false, 'its own number is back')
  await setPosted(form, true)
  await boxSays(form, '1460', '₱', true, 'and the other one')
  expect(await amountsSent(page, form, sent)).toEqual({ is_posted: true, amount: 1460, currency: 'PHP', projected_amount: 25, projected_currency: 'USD' })

  // From an account in dollars, planned in pesos.
  form = await openForm(page)
  await describe(form, 'Hosting')
  await chooseAccount(form, 'account_id', 'Dollar savings')
  await amountBox(form).fill('12')
  await setPosted(form, false)
  await boxSays(form, '12', '$', false, 'the same currency')
  await chooseIn(currencySelect(form), 'PHP')
  await boxSays(form, '12', '₱', false, 'picking a currency keeps the number, and the sign says it')
  await amountBox(form).fill('700')
  await setPosted(form, true)
  await boxSays(form, '12', '$', true, 'what it had in dollars')
  await setPosted(form, false)
  await boxSays(form, '700', '₱', false, 'what it had in pesos')
  expect(await amountsSent(page, form, sent)).toMatchObject({ is_posted: false, currency: 'USD', projected_amount: 700, projected_currency: 'PHP' })
})

test('amount when posted changes: the currency follows the account until one is picked', async ({ page }) => {
  await openOverActivity(page)
  const sent = watchWrites(page)
  const form = await openForm(page)
  await describe(form, 'Hosting')
  await setPosted(form, false)
  await chooseAccount(form, 'account_id', 'GCash')
  await amountBox(form).fill('12')
  await boxSays(form, '12', '₱', false, 'pesos')
  await chooseAccount(form, 'account_id', 'Dollar savings')
  await expectValue(currencySelect(form), 'USD')
  await boxSays(form, '12', '$', false, 'the account is in dollars')
  await setPosted(form, true)
  await boxSays(form, '12', '$', true, 'one currency')
  await setPosted(form, false)
  await chooseIn(currencySelect(form), 'JPY')
  await chooseAccount(form, 'account_id', 'GCash')
  await expectValue(currencySelect(form), 'JPY', 'picked by hand')
  await boxSays(form, '12', '¥', false, 'and the sign with it')
  expect(await amountsSent(page, form, sent)).toMatchObject({ is_posted: false, currency: 'PHP', projected_amount: 12, projected_currency: 'JPY' })
})

test('amount when posted changes: the total of a purchase in installments', async ({ page }) => {
  await openOverActivity(page)
  const form = await openForm(page)
  await describe(form, 'Washing machine')
  await chooseAccount(form, 'account_id', 'HSBC Red Mastercard')
  await openMore(form)
  await amountBox(form).fill('9000')
  await form.getByTestId('installment-toggle').check()
  await expect(total(form), 'what was typed is the total').toHaveValue('9000')
  await total(form).fill('10000')
  await setPosted(form, false)
  await boxSays(form, '10000', '₱', false, 'one currency')
  await setPosted(form, true)
  await boxSays(form, '10000', '₱', true, 'and back')
  await setPosted(form, false)
  await chooseIn(currencySelect(form), 'USD')
  await total(form).fill('600')
  await setPosted(form, true)
  await boxSays(form, '10000', '₱', true, 'the total it had in pesos')
  await setPosted(form, false)
  await boxSays(form, '600', '$', false, 'and in dollars')
  await form.getByTestId('installment-toggle').uncheck()
  await boxSays(form, '600', '$', false, 'without installments the number stays')
})

test('amount when posted changes: a change of a posted entry', async ({ page }) => {
  await openOverActivity(page)
  const sent = watchWrites(page)
  let form = await openRow(page, ROWS.posted)
  await boxSays(form, '180', '₱', true, 'as posted')
  await setPosted(form, false)
  await boxSays(form, '180', '₱', false, 'one currency: it stays, and the plan of 150 goes')
  expect(await amountsSent(page, form, sent)).toMatchObject({ is_posted: false, projected_amount: 180, projected_currency: 'PHP' })

  form = await openRow(page, ROWS.posted)
  await form.getByTestId('transaction-date').fill('2026-04-20')
  await boxSays(form, '180', '₱', false, 'by a date to come')

  form = await openRow(page, ROWS.postedAbroad)
  await boxSays(form, '2900', '₱', true, 'as posted')
  await setPosted(form, false)
  await boxSays(form, '50', '$', false, 'what it was planned at')
  await amountBox(form).fill('55')
  await setPosted(form, true)
  await boxSays(form, '2900', '₱', true, 'and back')
  await setPosted(form, false)
  expect(await amountsSent(page, form, sent)).toMatchObject({ is_posted: false, projected_amount: 55, projected_currency: 'USD' })

  form = await openRow(page, ROWS.dollars)
  await setPosted(form, false)
  await boxSays(form, '12', '$', false, 'on an account in dollars')
  expect(await amountsSent(page, form, sent)).toMatchObject({ is_posted: false, currency: 'USD', projected_amount: 12, projected_currency: 'USD' })
})

test('amount when posted changes: a change of an entry that is not posted', async ({ page }) => {
  await openOverActivity(page)
  const sent = watchWrites(page)
  const RETURNED = ownRow(7011, 'Paint', { amount: 640, projected_amount: 600, projected_currency: 'PHP', is_posted: false })
  const RETURNED_ABROAD = ownRow(7012, 'Lens', { amount: 5900, projected_amount: 100, projected_currency: 'USD', is_posted: false })
  for (const [row, planned, why] of [[ROWS.planned, 900, 'never posted'], [RETURNED, 600, 'posted once']] as const) {
    const form = await openRow(page, row)
    await boxSays(form, `${planned}`, '₱', false, why)
    await setPosted(form, true)
    await boxSays(form, `${planned}`, '₱', true, `${why}: it stays`)
    await amountBox(form).fill('610')
    expect(await amountsSent(page, form, sent), why).toMatchObject({ is_posted: true, amount: 610, currency: 'PHP' })
  }
  for (const [row, planned, why] of [[ROWS.plannedAbroad, 30, 'never posted'], [RETURNED_ABROAD, 100, 'posted once']] as const) {
    const form = await openRow(page, row)
    await boxSays(form, `${planned}`, '$', false, why)
    await setPosted(form, true)
    await boxSays(form, '', '₱', true, `${why}: no number until one is typed`)
    await closeOptions(form)
    sent.length = 0
    await saveButton(form).click()
    await expect(amountBox(form)).toBeFocused()
    expect(sent, 'nothing the box does not show is sent').toEqual([])
    await amountBox(form).fill('1700')
    expect(await amountsSent(page, form, sent), why).toEqual({ is_posted: true, amount: 1700, currency: 'PHP', projected_amount: planned, projected_currency: 'USD' })
  }
})

/** Edits of posted entries whose number must not be sent as another currency's. */
test('amount when posted changes: a posted entry left without its plan in dollars', async ({ page }) => {
  await openOverActivity(page)
  const sent = watchWrites(page)
  const saved = async (form: Locator): Promise<Record<string, unknown>> => {
    const amounts = await amountsSent(page, form, sent)
    const { exchange_rate, received_amount, transfer_fee } = sent[0].body as Record<string, unknown>
    return { ...amounts, exchange_rate, received_amount, transfer_fee }
  }
  const inPesos = { is_posted: true, amount: 2900, currency: 'PHP', projected_amount: 2900, projected_currency: 'PHP', exchange_rate: 1, received_amount: undefined, transfer_fee: 0 }
  const UNPLANNED = ownRow(7013, 'Hostel deposit', { amount: 2900, projected_amount: undefined, projected_currency: 'USD', posting_date: '2026-03-11T00:00:00+08:00' })

  // Its dollars are cleared by hand.
  let form = await openRow(page, ROWS.postedAbroad)
  await setPosted(form, false)
  await boxSays(form, '50', '$', false, 'what it was planned at')
  await amountBox(form).fill('')
  await setPosted(form, true)
  await boxSays(form, '2900', '₱', true, 'and back')
  expect(await saved(form), 'its dollars cleared').toEqual(inPesos)

  // It never had a number in dollars: saved as it is, and after Posted went off and on.
  form = await openRow(page, UNPLANNED)
  await boxSays(form, '2900', '₱', true, 'a currency and no number')
  await describe(form, 'Hostel')
  expect(await saved(form), 'as it is').toEqual(inPesos)
  form = await openRow(page, UNPLANNED)
  await setPosted(form, false)
  await boxSays(form, '', '$', false, 'nothing to show in dollars')
  await setPosted(form, true)
  expect(await saved(form), 'off and on').toEqual(inPesos)

  // On another account the number is in that one's currency, and so is the plan.
  form = await openRow(page, { ...UNPLANNED, id: 7014, projected_currency: 'JPY' })
  await chooseAccount(form, 'account_id', 'Dollar savings')
  await boxSays(form, '2900', '$', true, 'on an account in dollars')
  expect(await saved(form), 'on another account').toEqual({ ...inPesos, currency: 'USD', projected_currency: 'USD' })

  // A transfer between currencies, and a payment into a loan with its interest taken out.
  form = await openRow(page, { ...ROWS.moved, id: 7015, projected_amount: undefined, projected_currency: 'USD' })
  expect(await saved(form), 'a transfer').toEqual({ ...inPesos, amount: 5800, projected_amount: 5800, received_amount: 100 })
  form = await openRow(page, { ...ROWS.moved, id: 7016, projected_amount: undefined, projected_currency: 'USD', transfer_to_account_id: housingLoan.id, received_amount: undefined, amount: 5000, transfer_fee: 800 })
  await boxSays(form, '5800', '₱', true, 'the whole payment')
  expect(await saved(form), 'a payment into a loan').toEqual({ ...inPesos, amount: 5000, projected_amount: 5800, transfer_fee: 800 })

  // One whose dollars are there keeps them.
  form = await openRow(page, ROWS.postedAbroad)
  await setPosted(form, false)
  await setPosted(form, true)
  expect(await saved(form), 'its dollars are there').toEqual({ ...inPesos, projected_amount: 50, projected_currency: 'USD', exchange_rate: 58 })
})

// ─── Recent entries ─────────────────────────────────────────────────────────────────────────────

const LAST = (household.transactions.find((t) => t.view === 'full' && t.description === 'Grab to Makati') ?? savedRow) as FullTransaction
const recentRow = (id: number, description: string, extra: Partial<FullTransaction> = {}): FullTransaction => ({ ...LAST, id, description, account_id: 13, amount: 100 + id, category_id: 22, currency: 'PHP', is_posted: true, budget_entry_id: undefined, ...extra })
/** One seen in part is left out for that alone: whatever else came with it would do. */
const LIMITED: Transaction = {
  ...recentRow(70, 'Seen in part'),
  view: 'limited',
  permissions: LAST.permissions,
  created_by: 'Mara S.',
  date: '2026-03-11T00:00:00+08:00',
  display_description: 'Seen in part',
  amount: 300,
  transfer_fee: null,
  currency: 'PHP',
  transaction_type: 'debit',
  is_posted: true,
  category_name: null,
  account: null,
  counterpart: null,
  tags: [],
}
/** Each kind that is left out stands before one that would come after it. */
const MIXED: readonly Transaction[] = [
  recentRow(1, ''),
  recentRow(2, 'Free sample', { amount: 0 }),
  recentRow(3, 'Lunch', { amount: 250, category_id: 22 }),
  recentRow(4, 'Netflix', { budget_entry_id: 5 }),
  recentRow(5, 'From an account that is gone', { account_id: 999 }),
  recentRow(6, '  LUNCH '),
  LIMITED,
  recentRow(7, 'Grab', { amount: 180, category_id: 9999, account_id: 11 }),
  recentRow(8, 'Hosting', { amount: 12.5, currency: 'USD', account_id: DOLLARS.id }),
  recentRow(9, 'One too many'),
]

const isRecent = (url: URL): boolean => url.pathname === '/api/v1/transactions/' && url.searchParams.get('entered_by') === 'me' && url.searchParams.get('limit') === '20'
interface RecentServer {
  rows: readonly Transaction[]
  fails: boolean
  /** How often it was asked, and with what. */
  asked: string[]
  hold: () => () => Promise<void>
}
/** Answers what the form asks for its recent entries. */
async function recentServer(page: Page, rows: readonly Transaction[]): Promise<RecentServer> {
  let gate: Promise<void> | null = null
  const server: RecentServer = {
    rows,
    fails: false,
    asked: [],
    hold: () => {
      let open: () => void = () => undefined
      const own = new Promise<void>((resolve) => (open = resolve))
      gate = own
      return async () => {
        gate = null
        const answer = page.waitForResponse((response) => isRecent(new URL(response.url())))
        open()
        await (await answer).finished()
      }
    },
  }
  await page.route(
    (url) => isRecent(url),
    async (route) => {
      server.asked.push(new URL(route.request().url()).search)
      const { rows: items, fails } = server
      if (gate) await gate
      if (fails) return route.fulfill({ status: 500, json: { detail: 'Made-up failure' } }).catch(() => undefined)
      return route.fulfill({ json: { items, total: items.length, limit: 20, offset: 0 } }).catch(() => undefined)
    },
  )
  return server
}
const recentButtons = (page: Page): Locator => formOf(page).getByTestId('recent-entry')
const recentNames = (page: Page): Promise<string[]> => recentButtons(page).allInnerTexts().then((all) => all.map((text) => text.replace(/\s+/g, ' ')))

test('recent entries', async ({ page }) => {
  await openOverActivity(page)
  const server = await recentServer(page, MIXED)
  const sent = watchWrites(page)
  const form = await openForm(page)
  await expect.poll(() => recentNames(page)).toEqual(['Lunch ₱250.00', 'Grab ₱180.00', 'Hosting $12.50'])
  expect([...new URLSearchParams(server.asked[0])].sort(), 'what it asks for').toEqual([['entered_by', 'me'], ['is_posted', 'true'], ['limit', '20'], ['transaction_types', 'debit']])

  // Over what was typed, a plan in another currency too. The date and the tags stay.
  await describe(form, 'Something else')
  await chooseAccount(form, 'account_id', 'BPI Payroll')
  await chooseCategory(form, 'Dining out')
  await form.getByTestId('transaction-date').fill('2026-03-10')
  await form.getByRole('button', { name: 'Household', exact: true }).click()
  await setPosted(form, false)
  await chooseIn(currencySelect(form), 'USD')
  await amountBox(form).fill('7')
  await expect(recentButtons(page), 'not while Posted is off').toHaveCount(0)
  await setPosted(form, true)
  await amountBox(form).fill('999')
  await recentButtons(page).first().click()
  const filled = async (description: string, value: string, name: string, category: string): Promise<void> => {
    await expect(descriptionBox(form)).toHaveValue(description)
    await expect(amountBox(form)).toHaveValue(value)
    await expect(account(form)).toContainText(name)
    await expect(form.locator('[data-field="category_id"] [data-picker-value]')).toHaveText(category)
    await expect(form.getByTestId('transaction-date')).toHaveValue('2026-03-10')
    await expect(form.getByRole('button', { name: 'Household', exact: true })).toHaveAttribute('aria-pressed', 'true')
  }
  await filled('Lunch', '250', 'GCash', 'Groceries')
  await recentButtons(page).nth(2).click()
  await filled('Hosting', '12.5', 'Dollar savings', 'Groceries')
  await expect(sign(form)).toHaveText('$')
  // Its category can't be chosen now.
  await recentButtons(page).nth(1).click()
  await filled('Grab', '180', 'BPI Payroll', 'Uncategorized')
  await page.waitForLoadState('networkidle')
  expect(sent, 'a press saves nothing').toEqual([])
  expect(await amountsSent(page, form, sent), 'the earlier plan is dropped').toEqual({ is_posted: true, amount: 180, currency: 'PHP', projected_amount: 180, projected_currency: 'PHP' })

  // By the first press already, on an account in another currency than the plan's.
  await openForm(page)
  await setPosted(form, false)
  await chooseIn(currencySelect(form), 'USD')
  await amountBox(form).fill('7')
  await setPosted(form, true)
  await recentButtons(page).first().click()
  expect(await amountsSent(page, form, sent), 'and by one press').toEqual({ is_posted: true, amount: 250, currency: 'PHP', projected_amount: 250, projected_currency: 'PHP' })

  // Where there are none.
  await openForm(page)
  await expect(recentButtons(page)).toHaveCount(3)
  const none = (why: string): Promise<void> => expect(form.getByTestId('recent-entries'), why).toHaveCount(0)
  await typeButton(form, 'Income').click()
  await none('income')
  await typeButton(form, 'Transfer').click()
  await none('a transfer')
  await typeButton(form, 'Expense').click()
  await expect(recentButtons(page)).toHaveCount(3)
  await chooseAccount(form, 'account_id', 'HSBC Red Mastercard')
  await openMore(form)
  await form.getByTestId('installment-toggle').check()
  await none('installments')
  await dropForm(page)
  const asked = server.asked.length
  await openRow(page, ROWS.posted)
  await page.waitForLoadState('networkidle')
  await none('a change')
  expect(server.asked.length, 'and it asks for none').toBe(asked)
})

test('recent entries: none in a refused entry opened again', async ({ page }) => {
  await mockEveryPage(page)
  const server = await recentServer(page, MIXED)
  await storeDraft(page, baseline['an expense'].stored)
  await page.goto('/transactions')
  await editToast(page).click({ timeout: 15_000 })
  await KINDS[0].typed(formOf(page))
  await page.waitForLoadState('networkidle')
  await expect(formOf(page).getByTestId('recent-entries')).toHaveCount(0)
  expect(server.asked).toEqual([])
})

/** Where every field and button of the form is. */
const places = (page: Page): Promise<string[]> =>
  formOf(page).evaluate((root, field) =>
    [...root.querySelectorAll(`.label, input, ${field}, [data-account-select-trigger], [data-testid="recent-entries"], [data-testid="more-options"], [data-entry-buttons] button`)]
      .filter((el) => (el as HTMLElement).checkVisibility())
      .map((el) => {
        const { left, top, width, height } = el.getBoundingClientRect()
        return `${el.id || el.getAttribute('data-testid') || el.textContent}: ${[left, top, width, height].join(' ')}`
      }),
    FIELD,
  )

for (const [answer, names] of [['rows', 3], ['no rows', 0], ['a failure', 0]] as const) {
  test(`recent entries keep their place: ${answer}`, async ({ page }) => {
    await openOverActivity(page)
    const server = await recentServer(page, answer === 'rows' ? MIXED : [])
    server.fails = answer === 'a failure'
    const reply = server.hold()
    const form = await openForm(page)
    await expect(form.getByText('Loading tags')).toHaveCount(0)
    await endMoves(page)
    await expect(form.getByTestId('recent-entries')).toHaveCount(1)
    await expect(recentButtons(page)).toHaveCount(0)
    const before = await places(page)
    await reply()
    await expect(form.getByTestId('recent-entries'), 'the answer is in').not.toHaveAttribute('aria-busy', 'true')
    await expect(recentButtons(page)).toHaveCount(names)
    expect(await places(page), 'nothing moved').toEqual(before)
    expect(server.asked).toHaveLength(1)
  })
}

test('recent entries keep their place: the next forms', async ({ page }) => {
  await openOverActivity(page)
  const server = await recentServer(page, MIXED)
  await openForm(page)
  await expect(recentButtons(page)).toHaveCount(3)
  const first = await recentNames(page)
  await closeForm(page)

  // The second has the last answer's at once, and keeps them when a newer one comes.
  server.rows = [recentRow(21, 'Coffee'), recentRow(22, 'Bread')]
  let reply = server.hold()
  await openForm(page)
  expect(await recentNames(page), 'with its own answer still out').toEqual(first)
  await reply()
  await page.waitForLoadState('networkidle')
  expect(await recentNames(page), 'nothing changes under a finger').toEqual(first)
  await closeForm(page)

  // The third has the newer ones. The answer it gets has none, so a fourth has no row, and doesn't get one.
  server.rows = []
  reply = server.hold()
  await openForm(page)
  expect(await recentNames(page)).toEqual(['Coffee ₱121.00', 'Bread ₱122.00'])
  await reply()
  await closeForm(page)
  server.rows = MIXED
  reply = server.hold()
  await openForm(page)
  await expect(formOf(page).getByTestId('recent-entries')).toHaveCount(0)
  await reply()
  await page.waitForLoadState('networkidle')
  await expect(formOf(page).getByTestId('recent-entries')).toHaveCount(0)
  await closeForm(page)
  expect(server.asked, 'one request for each opening').toHaveLength(4)

  // An account that takes no entries any more is left out of a kept answer too.
  await openForm(page)
  expect(await recentNames(page)).toEqual(first)
  await closeForm(page)
  const items = ABROAD.accounts.filter((a) => a.id !== 11)
  await addRoutes(page, [
    apiRoute('GET', '/accounts/', { items, total: items.length, limit: 100, offset: 0 }),
    // A payment posted as Plans opens has the accounts read again.
    apiRoute('GET', '/dashboard/due', {
      ...ABROAD.due,
      installment_auto_post: [{ entry_id: 5, name: 'Phone', account_name: 'HSBC Red Mastercard', due_count: 1, postable_count: 1, due_today_count: 1, oldest: household.today, state: 'reviewed', block_reason: null, can_post: true, can_review: false }],
    }),
    apiRoute('POST', '/budget-entries/post-due-installments', { trigger: 'page_open', throttled: false, posted: 1, skipped: {}, entries: [] }),
  ])
  const posted = page.waitForResponse((response) => response.url().endsWith('/post-due-installments'))
  await page.getByRole('link', { name: 'Plans', exact: true }).filter({ visible: true }).first().click()
  await posted
  await page.waitForLoadState('networkidle')
  reply = server.hold()
  await openForm(page)
  expect(await recentNames(page), 'BPI Payroll is gone, and the next one is in').toEqual(['Lunch ₱250.00', 'Hosting $12.50', 'One too many ₱109.00'])
  await reply()
})

// ─── Save within reach ──────────────────────────────────────────────────────────────────────────

const buttonsOf = (page: Page): Locator => anyForm(page).locator('[data-entry-buttons] button')
/** Both buttons are whole, on the screen and uncovered. */
async function withinReach(page: Page, why: string, seen?: Rect): Promise<void> {
  await endMoves(page)
  const bad = await buttonsOf(page).evaluateAll((all, view) => {
    const within = view ?? { left: 0, top: 0, width: window.innerWidth, height: window.innerHeight }
    return all.flatMap((button) => {
      const box = button.getBoundingClientRect()
      const whole = box.left >= within.left && box.top >= within.top && box.right <= within.left + within.width && box.bottom <= within.top + within.height
      const hit = [[box.left + 14, box.top + 4], [box.right - 14, box.bottom - 4], [box.left + box.width / 2, box.top + box.height / 2]].every(([x, y]) => button.contains(document.elementFromPoint(x, y)))
      return whole && hit && box.height >= 44 ? [] : [`${button.textContent}: ${JSON.stringify(box)}, ${hit ? 'uncovered' : 'covered'}`]
    })
  }, seen)
  expect(bad, why).toEqual([])
}
const scrollFields = (page: Page, part: number): Promise<void> =>
  anyForm(page).locator('[data-entry-fields]').evaluate((el, at) => {
    el.scrollTop = (el.scrollHeight - el.clientHeight) * at
  }, part)
const panelBox = (page: Page): Promise<Rect> => boxOf(entryPanel(page))

test('save within reach', async ({ page }) => {
  const isPhone = onPhone(page)
  await page.setViewportSize(isPhone ? { width: 360, height: 640 } : { width: 1440, height: 700 })
  const server = await openForSaves(page)
  const file = await hold(page, FORM_FILE)
  await addButton(page).click()
  await expect(outline(page)).toHaveCount(1)
  await endMoves(page)
  await expect(entryPanel(page).getByRole('heading', { level: 2 })).toHaveText('Add entry')
  await expect(buttonsOf(page)).toHaveText(['Save', 'Save, add another'])
  for (const at of [0, 0.5, 1]) {
    await scrollFields(page, at)
    await withinReach(page, `the outline, at ${at}`)
  }
  await scrollFields(page, 0)
  const [panel, buttons] = [await panelBox(page), await buttonsOf(page).evaluateAll((all) => all.map((b) => JSON.stringify(b.getBoundingClientRect())))]
  if (isPhone) expect(panel.height).toBeLessThanOrEqual(0.92 * 640 + 0.5)
  else expect(panel).toEqual({ left: 960, top: 0, width: 480, height: 700 })
  await file()
  await expect(formOf(page)).toHaveCount(1)
  await endMoves(page)
  expect(await panelBox(page), 'the form takes the place of the outline').toEqual(panel)
  expect(await buttonsOf(page).evaluateAll((all) => all.map((b) => JSON.stringify(b.getBoundingClientRect())))).toEqual(buttons)

  const everywhere = async (why: string): Promise<void> => {
    for (const at of [0, 0.5, 1]) {
      await scrollFields(page, at)
      await withinReach(page, `${why}, at ${at}`)
      await expect(entryPanel(page).getByRole('heading', { level: 2 })).toBeInViewport({ ratio: 1 })
    }
  }
  await everywhere('a new expense')
  await openMore(formOf(page))
  await everywhere('More options open')
  expect(await panelBox(page), 'nothing grows').toEqual(panel)
  await formOf(page).getByTestId('repeat-toggle').check()
  await everywhere('and a repeat')
  await formOf(page).getByTestId('repeat-toggle').uncheck()

  // Refused with no field to blame: the reason is by the buttons, wherever the fields are.
  await KINDS[0].fill(formOf(page))
  server.reply = 'refused'
  await saveButton(formOf(page)).click()
  await expect(formError(page)).toHaveText(REFUSED)
  await scrollFields(page, 0)
  await expect(formError(page)).toBeInViewport({ ratio: 1 })
  await everywhere('refused')
  server.reply = 'lost'
  await mainButton(page).click()
  await expect(formError(page)).toContainText("Couldn't confirm")
  await scrollFields(page, 0)
  await expect(formError(page)).toBeInViewport({ ratio: 1 })
  await everywhere('no answer')
})

/** How long a toast that says Saved stays (Toast.tsx). */
const SAVED_TOAST_MS = 6000
/** The form closes after a save, with a clock that only the test moves. */
const closesByItself = (page: Page): Promise<void> =>
  expect
    .poll(async () => {
      await page.clock.runFor(500)
      return anyForm(page).count()
    })
    .toBe(0)
/** What can happen by itself while Save is held down. Each gives what to do then, once the form is filled in. */
const HELD: readonly { what: string; open: (page: Page, server: SaveServer) => Promise<() => Promise<void>> }[] = [
  {
    what: 'the toast of the save before goes',
    open: async (page, server) => {
      await KINDS[0].fill(await openForm(page))
      await saveButton(formOf(page)).click()
      await closesByItself(page)
      await expect(toastState(page)).toHaveText('Saved')
      await KINDS[0].fill(await openForm(page))
      return async () => {
        await expect(saveToast(page), 'still there').toHaveCount(1)
        await page.clock.runFor(SAVED_TOAST_MS)
        await expect(saveToast(page)).toHaveCount(0)
        expect(server.made).toHaveLength(1)
      }
    },
  },
  {
    what: 'the save before is refused',
    open: async (page, server) => {
      const reply = server.hold()
      server.reply = 'refused'
      await KINDS[0].fill(await openForm(page))
      await saveButton(formOf(page)).click()
      await expect.poll(() => server.tries.length).toBe(1)
      await closesByItself(page)
      await KINDS[0].fill(await openForm(page))
      return async () => {
        await reply()
        await expect(toastState(page)).toHaveText('Not saved')
        server.reply = 'saved'
      }
    },
  },
  {
    what: 'the entry before is refused, over the buttons',
    open: async (page, server) => {
      const reply = server.hold()
      server.reply = 'refused'
      await KINDS[0].fill(await openForm(page))
      await anotherButton(page).click()
      await expect.poll(() => server.tries.length).toBe(1)
      await page.clock.runFor(1000)
      await expect(descriptionBox(formOf(page))).toHaveValue('')
      await KINDS[0].fill(formOf(page))
      return async () => {
        await reply()
        await expect(formOf(page).getByTestId('transaction-saved-notice')).toContainText('Not saved')
        server.reply = 'saved'
      }
    },
  },
  {
    what: 'a suggestion fills the account',
    open: async (page) => {
      const suggested = { description: 'Withdrawal', transaction_type: 'debit', account_id: 12, category_id: null, tag_ids: [], transfer_from_account_id: null, transfer_to_account_id: null } satisfies DescriptionSuggestion
      await addRoutes(page, [apiRoute('GET', '/transactions/description-suggestions', { items: [suggested] })])
      const suggestions = await hold(page, /description-suggestions/)
      const form = await openForm(page)
      await describe(form, 'Withdrawal')
      // Leaving the description asks for what it was used for before.
      await amounts(form).first().fill('420.5')
      return async () => {
        const height = (): Promise<number> => form.locator('fieldset').first().evaluate((el) => el.getBoundingClientRect().height)
        const before = await height()
        await suggestions()
        await expect(account(form)).toContainText('Metrobank Savings')
        expect(await height(), 'a hint comes in over the amount').toBeGreaterThan(before)
      }
    },
  },
]

/** A press on `button`, near the corner of what is seen of it, by mouse or finger. */
async function pressOn(page: Page, way: 'mouse' | 'finger', button: Locator): Promise<() => Promise<void>> {
  const box = await boxOf(button)
  const at = { x: box.left + box.width - 14, y: Math.min(box.top + box.height, page.viewportSize()!.height) - 6 }
  if (way === 'mouse') {
    await page.mouse.move(at.x, at.y)
    await page.mouse.down()
    return () => page.mouse.up()
  }
  const screen = await page.context().newCDPSession(page)
  await screen.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [at] })
  return async () => {
    await screen.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
  }
}

/** Holds Save down while `meanwhile` happens. It is where it was, and lets go of one save. */
async function heldPress(page: Page, server: SaveServer, way: 'mouse' | 'finger', meanwhile: () => Promise<void>): Promise<void> {
  const place = await boxOf(mainButton(page))
  const before = server.tries.length
  const letGo = await pressOn(page, way, mainButton(page))
  await meanwhile()
  const now = await boxOf(mainButton(page))
  expect(Math.max(Math.abs(now.left - place.left), Math.abs(now.top - place.top)), 'Save stays under the press').toBeLessThan(1)
  expect(server.tries, 'nothing is sent on the way down').toHaveLength(before)
  await letGo()
  await expect.poll(() => server.tries.length, 'the press counts').toBe(before + 1)
  await closesByItself(page)
  await expect(toastState(page).last()).toHaveText('Saved')
  await page.clock.runFor(1000)
  expect(server.tries, 'and only once').toHaveLength(before + 1)
}

for (const way of ['mouse', 'finger'] as const) {
  for (const { what, open } of HELD) {
    for (const more of ['closed', 'open and scrolled to the end'] as const) {
      test(`a press held on Save by ${way}: ${what}, More options ${more}`, async ({ page }) => {
        const server = await openForSaves(page)
        // The form's code is here before the clock stops.
        await openForm(page)
        await closeForm(page)
        await stopClock(page)
        const meanwhile = await open(page, server)
        if (more !== 'closed') {
          await openMore(formOf(page))
          await scrollFields(page, 1)
        }
        await endMoves(page)
        await heldPress(page, server, way, meanwhile)
      })
    }
  }

  // The form's moves take 400 ms: how far the one before had gone as this one opens.
  for (const [what, gone] of [['the form comes in', 400], ['the form comes in over the one that goes', 200]] as const) {
    test(`a press held on Save by ${way}: ${what}`, async ({ page }) => {
      const server = await openComingIn(page, gone)
      // It waits for a press on anything in it, and goes on after.
      const letGo = await pressOn(page, way, headingOf(page))
      await expect.poll(() => comingIn(page)).toEqual(['paused'])
      await letGo()
      await expect.poll(() => comingIn(page)).toEqual(['running'])
      await heldPress(page, server, way, () => comeToEnd(page))
    })
  }

  test(`a press by ${way} whose release the page never hears of: the form still comes in`, async ({ page }) => {
    await openComingIn(page, 400)
    await pressOn(page, way, headingOf(page))
    await expect.poll(() => comingIn(page)).toEqual(['paused'])
    // The browser of a test always has the focus, so this is what the page hears when a window loses it.
    await page.evaluate(() => window.dispatchEvent(new Event('blur')))
    await expect.poll(() => comingIn(page)).toEqual(['running'])
    await comeToEnd(page)
    expect(await away(page), 'it is in its place').toBe(0)
  })

  test(`a press held by ${way} on the outline: the form that takes its place comes in`, async ({ page }) => {
    await slowForms(page)
    await openForSaves(page)
    const file = await hold(page, FORM_FILE)
    await addButton(page).click()
    await expect(outline(page)).toHaveCount(1)
    const letGo = await pressOn(page, way, headingOf(page))
    await expect.poll(() => comingIn(page)).toEqual(['paused'])
    await file()
    await expect(formOf(page)).toHaveCount(1)
    await expect.poll(() => comingIn(page), 'before the release').toEqual(['running'])
    await letGo()
    // The next press is its own, once it can't be the second of a double one.
    await pastDouble(headingOf(page))
    const again = await pressOn(page, way, headingOf(page))
    await expect.poll(() => comingIn(page)).toEqual(['paused'])
    await again()
    await expect.poll(() => comingIn(page)).toEqual(['running'])
  })
}

/** Makes the form's moves take minutes, so that they are under way at a press however fast the machine is. */
const slowForms = (page: Page): Promise<unknown> =>
  page.addInitScript(() => {
    const animate = Element.prototype.animate
    Element.prototype.animate = function (...args) {
      const made = animate.apply(this, args)
      if (this.closest('.entry-overlay, [data-form-picture]')) made.playbackRate = 0.001
      return made
    }
  })

/** A refused entry that Edit opens again, on its way in. The form it was saved from had gone for `gone` ms. */
async function openComingIn(page: Page, gone: 200 | 400): Promise<SaveServer> {
  await slowForms(page)
  const server = await openForSaves(page)
  server.reply = 'refused'
  const reply = server.hold()
  await KINDS[0].fill(await openForm(page))
  await saveButton(formOf(page)).click()
  await expect(anyForm(page)).toHaveCount(0)
  await reply()
  await expect(editToast(page)).toBeVisible()
  await stopClock(page)
  server.reply = 'saved'
  await page.evaluate((ms) => {
    for (const move of document.getAnimations()) if (Number(move.effect?.getTiming().duration) <= 400 && move.playbackRate < 1) move.currentTime = ms
  }, gone)
  await expect(page.locator('[data-form-picture]')).toHaveCount(gone === 400 ? 0 : 1)
  await editToast(page).click()
  await expect(saveButton(formOf(page))).toBeEnabled()
  expect(await away(page), 'it is on its way').toBeGreaterThan(10)
  return server
}

const headingOf = (page: Page): Locator => entryPanel(page).getByRole('heading', { level: 2 })
/** How far the form's panel still is from its place. */
const away = (page: Page): Promise<number> =>
  entryPanel(page).evaluate((el) => {
    const panel = el.closest('.min-h-full')?.firstElementChild ?? el
    return Math.round(Math.max(...getComputedStyle(panel).translate.split(' ').map((part) => Math.abs(parseFloat(part) || 0))))
  })
/** The states of the moves that `slowForms` slowed. */
const comingIn = (page: Page): Promise<string[]> =>
  anyForm(page).evaluate((el) => [...new Set(el.getAnimations({ subtree: true }).filter((move) => move.playbackRate < 1).map((move) => move.playState))])
/** The time passes: whatever still moves is at its end. */
const comeToEnd = (page: Page): Promise<void> =>
  page.evaluate(() => {
    for (const move of document.getAnimations()) if (move.playState === 'running' && move.effect?.getComputedTiming().endTime !== Infinity) move.finish()
  })

interface Finger {
  down: () => Promise<unknown>
  up: () => Promise<unknown>
}
/** Two fingers for the screen: the first goes to Save, the second to the form's heading. Each comes down and goes up by itself, and `cancel` ends both. */
async function twoFingers(page: Page): Promise<{ first: Finger; second: Finger; cancel: () => Promise<unknown> }> {
  const screen = await page.context().newCDPSession(page)
  const middleOf = async (part: Locator): Promise<{ x: number; y: number }> => {
    const box = await boxOf(part)
    return { x: box.left + box.width / 2, y: Math.min(box.top + box.height / 2, page.viewportSize()!.height - 6) }
  }
  const at = [{ ...(await middleOf(mainButton(page))), id: 1 }, { ...(await middleOf(headingOf(page))), id: 2 }]
  const finger = (nth: 0 | 1): Finger => ({
    // A start names all that are down, an end the one that goes.
    down: () => screen.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: at.slice(0, nth + 1) }),
    up: () => screen.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [at[nth]] }),
  })
  return { first: finger(0), second: finger(1), cancel: () => screen.send('Input.dispatchTouchEvent', { type: 'touchCancel', touchPoints: [] }) }
}

/** Has the page hear this of a second finger. A browser under test cancels all fingers or none. */
const madeUp = (page: Page, type: 'pointerdown' | 'pointercancel'): Promise<unknown> =>
  headingOf(page).evaluate((el, what) => el.dispatchEvent(new PointerEvent(what, { bubbles: true, isPrimary: false, pointerId: 99, pointerType: 'touch' })), type)

/** Notes what the page hears of each finger, the first or another. */
const recordFingers = (page: Page): Promise<unknown> =>
  page.evaluate(() => {
    const heard: string[] = []
    for (const type of ['pointerdown', 'pointerup', 'pointercancel'] as const)
      window.addEventListener(type, (event) => heard.push(`${event.isPrimary ? 'first' : 'second'} ${type.slice(7)}`), true)
    Object.assign(window, { fingersHeard: heard })
  })
const fingersHeard = (page: Page): Promise<string[]> => page.evaluate(() => (window as unknown as { fingersHeard: string[] }).fingersHeard)

for (const ends of ['up', 'cancel'] as const) {
  test(`a second finger while the first holds Save: ${ends === 'up' ? 'it goes up first' : 'it is cancelled'}`, async ({ page }) => {
    await openComingIn(page, 400)
    await recordFingers(page)
    const place = await boxOf(mainButton(page))
    const { first, second } = await twoFingers(page)
    await first.down()
    await expect.poll(() => comingIn(page)).toEqual(['paused'])
    await second.down()
    if (ends === 'up') await second.up()
    else await madeUp(page, 'pointercancel')
    await expect.poll(() => fingersHeard(page)).toEqual(['first down', 'second down', `second ${ends}`])
    await comeToEnd(page)
    expect(await comingIn(page), 'the first still holds it').toEqual(['paused'])
    expect(await boxOf(mainButton(page)), 'Save stays under the first').toEqual(place)
    await first.up()
    await expect.poll(() => comingIn(page)).toEqual(['running'])
    await comeToEnd(page)
    expect(await away(page), 'it is in its place').toBe(0)
  })
}

test('a second finger while the first holds Save: the first goes up first', async ({ page }) => {
  await openComingIn(page, 400)
  await recordFingers(page)
  const { first, second } = await twoFingers(page)
  await first.down()
  await second.down()
  await expect.poll(() => comingIn(page)).toEqual(['paused'])
  await first.up()
  await expect.poll(() => fingersHeard(page)).toEqual(['first down', 'second down', 'first up'])
  await expect.poll(() => comingIn(page), 'nothing holds Save now').toEqual(['running'])
  await second.up()
  await expect.poll(() => fingersHeard(page)).toEqual(['first down', 'second down', 'first up', 'second up'])
  await comeToEnd(page)
  expect(await away(page), 'it is in its place').toBe(0)
})

test('a second finger alone on the form does not hold it', async ({ page }) => {
  // The first was down somewhere else before the form came, and may stay there.
  await openComingIn(page, 400)
  await madeUp(page, 'pointerdown')
  expect(await comingIn(page)).toEqual(['running'])
})

test('a finger on Save that is cancelled: the form still comes in', async ({ page }) => {
  await openComingIn(page, 400)
  const { first, cancel } = await twoFingers(page)
  await first.down()
  await expect.poll(() => comingIn(page)).toEqual(['paused'])
  await cancel()
  await expect.poll(() => comingIn(page)).toEqual(['running'])
  await comeToEnd(page)
  expect(await away(page), 'it is in its place').toBe(0)
})

test('save above the keyboard', async ({ page }) => {
  const { width, height } = page.viewportSize()!
  const showing = await standInView(page, { height, offsetTop: 0 })
  await openOverActivity(page)
  const form = await openForm(page)
  await expect(form.getByText('Loading tags')).toHaveCount(0)
  await openMore(form)
  await endMoves(page)
  for (const [seen, why] of [
    [{ height: 360, offsetTop: 0 }, 'the keyboard is up'],
    [{ height: 360, offsetTop: 80 }, 'and the page was pushed up for it'],
  ] as const) {
    for (const [name, field] of [['the amount', amountBox(form)], ['the description', descriptionBox(form)], ['the posting date', form.getByTestId('posting-date')], ['the date', form.getByTestId('transaction-date')]] as const) {
      // Reached by a script, as a tap would, with the whole window seen, and then the keyboard comes.
      await showing({ height, offsetTop: 0 })
      await field.focus()
      await showing(seen)
      const view = { left: 0, top: seen.offsetTop, width, height: seen.height }
      const inView = async (part: Locator): Promise<boolean> => {
        const box = await boxOf(part)
        return box.top >= view.top && box.top + box.height <= view.top + view.height
      }
      await withinReach(page, `${why}, on ${name}`, view)
      expect(await inView(entryPanel(page).getByRole('heading', { level: 2 })), `${why}, on ${name}: the title`).toBe(true)
      await expect(field).toBeFocused()
      expect(await inView(field), `${why}: ${name}`).toBe(true)
      expect(await inFields(field), `${why}: ${name}, between the title and the buttons`).toBe(true)
    }
    // One further down gets the focus while the keyboard is up.
    await amountBox(form).focus()
    await form.locator('#transaction-budget-entry').focus()
    expect(await inFields(form.locator('#transaction-budget-entry')), why).toBe(true)
  }
  await showing({ height, offsetTop: 0 })
  await withinReach(page, 'the keyboard is gone')
  expect((await panelBox(page)).top + (await panelBox(page)).height, 'down to the bottom again').toBe(height)
})

test('save above the keyboard: a browser that says nothing of it', async ({ page }) => {
  await standInView(page, null)
  await openOverActivity(page)
  expect(await page.evaluate(() => window.visualViewport ?? null)).toBeNull()
  await openForm(page)
  await endMoves(page)
  await withinReach(page, 'the window')
  const { height } = page.viewportSize()!
  const panel = await panelBox(page)
  expect(panel.top).toBeGreaterThanOrEqual(0)
  expect(panel.top + panel.height).toBe(height)
})

// ─── The toasts beside the form ─────────────────────────────────────────────────────────────────

for (const width of [360, 768, 1440]) {
  test(`toasts leave the buttons free: ${width}`, async ({ page }) => {
    test.skip(onPhone(page) !== width < 768, 'each width on its own kind of screen')
    await page.setViewportSize({ width, height: 800 })
    const server = await openForSaves(page)
    // One that is refused after its form closed, then one still on its way, with the form open for the next.
    await KINDS[0].fill(await openForm(page))
    await ready(page)
    server.reply = 'refused'
    let reply = server.hold()
    await mainButton(page).click()
    await page.clock.runFor(400)
    await expect(anyForm(page)).toHaveCount(0)
    await reply()
    await expect(toastState(page)).toHaveText('Not saved')
    server.reply = 'saved'
    await KINDS[1].fill(await openForm(page))
    await ready(page)
    reply = server.hold()
    await anotherButton(page).click()
    await page.clock.runFor(400)
    await expect.poll(async () => (await toastState(page).allInnerTexts()).sort()).toEqual(['Not saved', 'Saving…'])
    await endMoves(page)
    await withinReach(page, 'with both toasts up')
    const { toasts, buttons, screen } = await page.evaluate(() => {
      const rect = (el: Element): number[] => {
        const { left, top, right, bottom } = el.getBoundingClientRect()
        return [left, top, right, bottom]
      }
      return {
        toasts: [...document.querySelectorAll('[data-testid="save-toast"]')].map(rect),
        buttons: [...document.querySelectorAll('.entry-overlay [data-entry-buttons] button')].map(rect),
        screen: [window.innerWidth, window.innerHeight],
      }
    })
    expect(toasts).toHaveLength(2)
    for (const [left, top, right, bottom] of toasts) {
      expect(left).toBeGreaterThanOrEqual(0)
      expect(top).toBeGreaterThanOrEqual(0)
      expect(right).toBeLessThanOrEqual(screen[0])
      expect(bottom).toBeLessThanOrEqual(screen[1])
      for (const b of buttons) expect(left < b[2] && right > b[0] && top < b[3] && bottom > b[1], 'a toast over a button').toBe(false)
    }
    // Both can be pressed, and so can what a toast offers.
    await anotherButton(page).click({ trial: true })
    await mainButton(page).click({ trial: true })
    await editToast(page).click({ trial: true })
    // The last field too: it can be scrolled out from under them.
    await fieldsOf(anyForm(page)).evaluate((el) => (el.scrollTop = el.scrollHeight))
    const last = await boxOf(moreOptions(anyForm(page)))
    for (const [left, top, right, bottom] of toasts) expect(left < last.left + last.width && right > last.left && top < last.top + last.height && bottom > last.top, 'a toast over the last field').toBe(false)
    await reply()
    await expect.poll(async () => (await toastState(page).allInnerTexts()).sort()).toEqual(['Not saved', 'Saved'])
  })
}
