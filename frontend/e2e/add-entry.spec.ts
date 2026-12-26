// STU-990: the form for a new entry belongs to the app's frame. What it sends is compared with what it sent at aacefca3,
// before it moved there; `add-entry.baseline.json` was recorded once on that commit with `ADD_ENTRY_RECORD=1` (one
// worker, desktop), which also kept the draft that build stored for a refused save. The API is faked in the browser.
import fs from 'node:fs'
import { fileURLToPath } from 'node:url'
import { expect, test } from '@playwright/test'
import type { Locator, Page, Request } from '@playwright/test'
import type { FullTransaction, Transaction } from '@tally-trace/shared'
import { chooseAccount, openAccountList } from './support/accountSelect'
import { addButton, endMoves } from './support/add'
import { openAvatarMenu } from './support/avatarMenu'
import { dialogRoutes, openPage } from './support/dialogs'
import { amountBox, currencySelect, openEdit, setPosted } from './support/entryForm'
import { expandDue } from './support/transactions'
import { loadEnvelopes, mockEnvelopes, showsEnvelopes } from './support/envelopes'
import { changeEveryPage, EVERY_PAGE, mockEveryPage } from './support/everyPage'
import { accountDetailRoutes, acct, editorPerms, emptyHousehold, household, HOUSEHOLD_NOW, noAccountsHousehold, tripTag, viewerEmptyHousehold, withBalance, withLoan } from './support/fixtures/household'
import type { HouseholdData } from './support/fixtures/household'
import { addRoutes, apiRoute, errorRoute, loginRoute } from './support/mockApi'
import { moved, recordMotion } from './support/pageRules'
import { recordWords, REFUSED, saveServer, saveToast, slowReplies, stopClock, stored, words } from './support/saves'
import type { SaveServer, Try } from './support/saves'
import { useStrictApp } from './support/strictApp'

test.use({ timezoneId: 'Asia/Manila' })

const BASELINE = fileURLToPath(new URL('./add-entry.baseline.json', import.meta.url))
const RECORD = process.env.ADD_ENTRY_RECORD === '1'

// ─── The form ───────────────────────────────────────────────────────────────────────────────────

const DESCRIPTION = 'Add notes about this transaction'
const formOf = (page: Page): Locator => page.locator('.modal-backdrop form').filter({ has: page.getByPlaceholder(DESCRIPTION) })
const saveButton = (form: Locator): Locator => form.getByRole('button', { name: 'Add transaction', exact: true })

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

const describe = (form: Locator, text: string): Promise<void> => form.getByPlaceholder(DESCRIPTION).fill(text)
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
      await expect(form.getByPlaceholder(DESCRIPTION)).toHaveValue('Lunch with Lia')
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
      await expect(form.getByPlaceholder(DESCRIPTION)).toHaveValue('Sold the old desk')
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
      await form.locator('[data-field="transfer_fee"]').fill('15')
      await form.locator('#transaction-amount').fill('2000')
    },
    typed: async (form) => {
      await expect(form.getByPlaceholder(DESCRIPTION)).toHaveValue('Top up')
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
      await form.getByTestId('repeat-toggle').check()
    },
    typed: async (form) => {
      await expect(form.getByPlaceholder(DESCRIPTION)).toHaveValue('Gym membership')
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
      await form.getByTestId('installment-toggle').check()
      await total(form).fill('10000')
      await form.getByTestId('installment-months-6').click()
    },
    typed: async (form) => {
      await expect(form.getByPlaceholder(DESCRIPTION)).toHaveValue('Washing machine')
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
      await form.getByTestId('installment-toggle').check()
      await total(form).fill('10000')
      await form.getByTestId('installment-months-3').click()
      await form.getByTestId('installment-defer-toggle').check()
    },
    typed: async (form) => {
      await expect(form.getByPlaceholder(DESCRIPTION)).toHaveValue('Air conditioner')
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

/** One kind of entry at aacefca3: what "Save and add another" then Save sent, and what a refused save stored. */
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
    await expect(form.getByPlaceholder(DESCRIPTION), 'the form is cleared for the next one').toHaveValue('')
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
  ...(household.transactions.find((t) => t.description === 'Grab to Makati') as FullTransaction),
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
      await currencySelect(form).selectOption('USD')
      await amountBox(form).fill('25')
    },
  },
  {
    name: 'an expense planned in another currency, then posted',
    fill: async (form) => {
      await describe(form, 'Train passes')
      await chooseAccount(form, 'account_id', 'GCash')
      await setPosted(form, false)
      await currencySelect(form).selectOption('USD')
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
      await currencySelect(form).selectOption('USD')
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
      await currencySelect(form).selectOption('USD')
      await amountBox(form).fill('5.99')
      await form.getByTestId('repeat-toggle').check()
    },
  },
  {
    name: 'an installment plan in another currency',
    fill: async (form) => {
      await describe(form, 'Camera')
      await chooseAccount(form, 'account_id', 'HSBC Red Mastercard')
      await setPosted(form, false)
      await currencySelect(form).selectOption('USD')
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
  expect([...seen.reads].sort(), 'each is asked for once').toEqual([...FORM_READS].sort())
})

// ─── Drafts ─────────────────────────────────────────────────────────────────────────────────────

const failedToast = (page: Page): Locator => page.locator('[data-testid="save-toast"][data-state="failed"]')
const editToast = (page: Page): Locator => failedToast(page).getByTestId('save-toast-edit')
const navTab = (page: Page, name: string): Locator =>
  page.locator('nav').getByRole('link', { name, exact: true }).filter({ visible: true }).first()
const closeForm = (page: Page): Promise<void> => page.getByRole('button', { name: 'Close transaction modal' }).click()
/** The Add or Edit transaction form, whoever opened it. */
const anyForm = (page: Page): Locator => page.locator('.modal-backdrop').filter({ has: page.getByRole('button', { name: 'Close transaction modal' }) })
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
      await expect(page.getByRole('heading', { level: 2, name: 'Add transaction' })).toBeVisible()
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
      await closeForm(page)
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
  const editForm = (page: Page): Locator => anyForm(page).filter({ has: page.getByRole('heading', { level: 2, name: 'Edit transaction' }) })
  /** Opens the row's form from Activity's list. */
  async function openChange(page: Page): Promise<Locator> {
    await page.locator(`[data-transaction-id="${row.id}"]`).first().click()
    await page.locator('.modal-backdrop').getByRole('button', { name: 'Edit transaction' }).click()
    await expect(editForm(page)).toHaveCount(1)
    return editForm(page).getByPlaceholder(DESCRIPTION)
  }
  test('in place of what is being typed', async ({ page }) => {
    await withDraft(page)
    await page.goto('/transactions')
    const form = await openForm(page)
    await form.getByPlaceholder(DESCRIPTION).fill('Something else')
    await editToast(page).click()
    await expect(anyForm(page)).toHaveCount(1)
    await KINDS[0].typed(formOf(page))
  })

  test('in place of a change that is open, and the page stays', async ({ page }) => {
    await withDraft(page)
    // Closing what this link opens goes back to Home. Being replaced does not.
    await page.goto(`/transactions?edit=${row.id}&from=dashboard`)
    await expect(page.getByRole('heading', { level: 2, name: 'Edit transaction' })).toBeVisible({ timeout: 15_000 })
    await editToast(page).click()
    await expect(anyForm(page)).toHaveCount(1)
    await expect(page.getByRole('heading', { level: 2, name: 'Add transaction' })).toBeVisible()
    await KINDS[0].typed(formOf(page))
    await page.waitForLoadState('networkidle')
    expect(new URL(page.url()).pathname).toBe('/transactions')
    await expect(anyForm(page)).toHaveCount(1)
    await closeForm(page)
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
    const edited = page.locator('.modal-backdrop').filter({ has: page.getByRole('heading', { level: 2, name: 'Edit transaction' }) })
    await edited.locator('#transaction-amount').fill('77', { timeout: 15_000 })
    await edited.getByRole('button', { name: 'Save changes', exact: true }).click()
    await expect(edited).toHaveCount(0)
    await expect(failedToast(page)).toHaveCount(2)
    await navTab(page, 'Home').click()
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Home')
    await failedToast(page).filter({ hasText: 'Lunch with Lia' }).getByTestId('save-toast-edit').click()
    await expect(anyForm(page)).toHaveCount(1)
    await KINDS[0].typed(formOf(page))
    await editToast(page).click()
    await expect(edited).toHaveCount(1)
    await expect(anyForm(page)).toHaveCount(1)
    await expect(edited.locator('#transaction-amount')).toHaveValue('77')
    expect(new URL(page.url()).pathname).toBe('/transactions')
  })

  test('in place of a change open on an account, and the page stays', async ({ page }) => {
    await withDraft(page)
    await page.goto(`/accounts/${row.account_id}`)
    await page.getByTestId('account-transactions').locator(`[data-transaction-id="${row.id}"]`).getByTestId('account-transaction-open').click({ timeout: 15_000 })
    await expect(editForm(page)).toHaveCount(1)
    await editToast(page).click()
    await expect(anyForm(page)).toHaveCount(1)
    await KINDS[0].typed(formOf(page))
    await expect.poll(() => focusIsIn(page)).toBe(true)
    await closeForm(page)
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
    await name.fill('Holiday fund')
    await editToast(page).click()
    await KINDS[0].typed(formOf(page))
    await closeForm(page)
    await expect(anyForm(page)).toHaveCount(0)
    await expect(name).toHaveValue('Holiday fund')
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
    await closeForm(page)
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
    await editForm(page).getByRole('button', { name: 'Save changes', exact: true }).click()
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
    await closeForm(page)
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
        await expect(page.getByRole('heading', { level: 2, name: 'Add transaction' })).toBeVisible()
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
    // Leaving with it open closes it, as it did when the form belonged to a page.
    await page.goBack()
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
      const typed = (await openForm(page)).getByPlaceholder(DESCRIPTION)
      await typed.fill('Typed meanwhile')
      await answer()
      await expect(page.locator('.modal-backdrop')).toHaveCount(1)
      await expect(typed).toHaveValue('Typed meanwhile')
      await expect(typed).toBeFocused()
      await closeForm(page)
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
    await expect(page.getByRole('heading', { level: 2, name: 'Add transaction' })).toBeVisible()
  })
})

test('signing out closes the form and drops what was typed', async ({ page }) => {
  await mockEveryPage(page)
  await page.goto('/transactions')
  await (await openForm(page)).getByPlaceholder(DESCRIPTION).fill('Half typed')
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
  const box = await anyForm(page).getByRole('heading', { level: 2, name: 'Add transaction' }).boundingBox()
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
    const dialog = page.getByRole('dialog', { name: 'Add transaction' })
    await expect(dialog).toHaveCount(1)
    await expect(dialog).toHaveAttribute('aria-busy', 'true')
    await expect(dialog.getByRole('status')).toHaveText('Loading')
    await expect(dialog.getByRole('button', { name: 'Close transaction modal' })).toBeFocused()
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
  await formOf(page).getByPlaceholder(DESCRIPTION).fill('Typed once')
  await addButton(page).evaluate((button: HTMLElement) => button.click())
  await expect(page.locator('.modal-backdrop')).toHaveCount(1)
  await expect(formOf(page).getByPlaceholder(DESCRIPTION), 'a press behind it does not clear it').toHaveValue('Typed once')
  await closeForm(page)
  await expect(page.locator('.modal-backdrop')).toHaveCount(0)
})

test('offers a way on when loading fails: its file', async ({ page }) => {
  await mockEveryPage(page)
  await page.route(FORM_FILE, (route) => route.abort())
  await page.goto('/transactions')
  await addButton(page).click({ timeout: 15_000 })
  const dialog = page.getByRole('dialog', { name: 'Add transaction' })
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
    const dialog = page.getByRole('dialog', { name: 'Add transaction' })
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
    const dialog = page.getByRole('dialog', { name: 'Add transaction' })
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
    await expect(page.locator('#main-content').getByRole('button', { name: 'Add transaction' })).toHaveCount(0)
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
      ['Cancel', (p: Page) => formOf(p).getByRole('button', { name: 'Cancel', exact: true }).click()],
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
  await expect(formOf(page).getByPlaceholder(DESCRIPTION), 'it stays open, cleared').toHaveValue('')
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
      const path = new URL(input.url).pathname.replace('/api/v1', '')
      // The form's own, while a description is typed.
      if (path.endsWith('/description-suggestions')) return send(input, init)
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
        await formOf(page).getByPlaceholder(DESCRIPTION).evaluate((field: HTMLElement) => field.focus({ preventScroll: true }))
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

  for (const [first, second] of [['Add transaction', 'Save and add another'], ['Save and add another', 'Add transaction']] as const) {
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
      await anyForm(page).getByPlaceholder(DESCRIPTION).press('Enter')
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
  await form.getByRole('checkbox', { name: 'Mark as posted' }).check()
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
  await says(page, ['save: Saving…', 'reply', 'save: Add transaction'])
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
  await expect(anyForm(page).getByPlaceholder(DESCRIPTION)).toHaveValue(CHANGED_NAME, { timeout: 15_000 })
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
      const description = anyForm(page).getByPlaceholder(DESCRIPTION)
      const amount = anyForm(page).locator('#transaction-amount')
      const was = [await description.inputValue(), await amount.inputValue()]
      await description.focus()
      await page.keyboard.press('Enter')
      await reply()
      const own = entry === 'an edit' ? 'Save changes' : 'Add transaction'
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
  await formOf(page).getByPlaceholder(DESCRIPTION).fill('Dinner with Lia')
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

const CLOSINGS = [
  ['Close', closeForm],
  ['Cancel', (page: Page) => anyForm(page).getByRole('button', { name: 'Cancel', exact: true }).click()],
] as const

for (const [how, close] of CLOSINGS) {
  test(`closing while it saves: ${how}`, async ({ page }) => {
    const server = await openForSaves(page)
    await KINDS[0].fill(await openForm(page))
    await ready(page)
    const reply = server.hold()
    await mainButton(page).click()
    await says(page, ['save: Saving…'])
    await close(page)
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
    await close(page)
    await expect(anyForm(page), 'during the pulse').toHaveCount(0)
    await expect(toastState(page).last()).toHaveText('Saved')
    expect(await answered(page)).toEqual(['button 480ms', 'toast 320ms'])
    await page.clock.runFor(1_000)
    expect(server.made).toHaveLength(2)
  })
}

test('closing while it saves: Escape', async ({ page }) => {
  // As ever, it closes only a form in which nothing was changed. The others close by themselves, and nothing is lost.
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
  await mainButton(page).click()
  await page.keyboard.press('Escape')
  await says(page, ['save: Saving…', 'save: Saved'])
  await page.keyboard.press('Escape')
  await expect(anyForm(page)).toHaveCount(1)
  await page.clock.runFor(480)
  await expect(anyForm(page)).toHaveCount(0)
  await expect(toastState(page).last()).toHaveText('Saved')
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
  Promise.all([formOf(page).getByPlaceholder(DESCRIPTION).inputValue(), formOf(page).locator('#transaction-amount').inputValue()])

test('save and add another: quick, and the next one during the pulse', async ({ page }) => {
  const server = await openForSaves(page)
  await KINDS[0].fill(await openForm(page))
  await ready(page)
  const reply = server.hold()
  await anotherButton(page).click()
  await says(page, ['another: Saving…'])
  expect(await typedIn(page), 'nothing is cleared before the reply').toEqual(['Lunch with Lia', '420.5'])
  // Typed for the next one while the first is on its way.
  await formOf(page).getByPlaceholder(DESCRIPTION).fill('Coffee')
  await reply()
  await says(page, ['reply', 'another: Saved', 'toast: Saved'])
  await expect(toastMessage(page)).toHaveText('Lunch with Lia · ₱420.50')
  expect(await offers(page)).toEqual(['View', 'Undo'])
  expect((await answered(page)).sort(), 'one pulse, on the button').toEqual(['button 480ms', 'toast 320ms'])
  await expect(formOf(page).getByPlaceholder(DESCRIPTION), 'what was changed since stays').toHaveValue('Coffee')
  await expect(formOf(page).locator('#transaction-amount')).toHaveValue('')
  await expect(account(formOf(page)), 'as today').toContainText('GCash')
  await expect(formOf(page).getByPlaceholder(DESCRIPTION)).toBeFocused()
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
  await says(page, ['another: Save and add another'])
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
  await says(page, ['another: Saving…', 'another: Save and add another', 'toast: Saving…'])
  expect(await typedIn(page), 'cleared, but for what was changed since').toEqual(['', '95'])
  await expect(formOf(page).getByPlaceholder(DESCRIPTION)).toBeFocused()
  await expect(formOf(page).getByTestId('transaction-saved-notice')).toHaveText('Saving "Lunch with Lia ₱420.50"…')
  // The next goes behind it, with a key of its own.
  await formOf(page).getByPlaceholder(DESCRIPTION).fill('Coffee')
  await mainButton(page).click()
  await reply()
  await expect(toastState(page).first()).toHaveText('Not saved')
  server.reply = 'saved'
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
  await expect(formOf(page).getByPlaceholder(DESCRIPTION)).toHaveValue('')
  await formOf(page).getByPlaceholder(DESCRIPTION).fill('Coffee')
  await reply()
  await expect(toastState(page)).toHaveText('Not confirmed')
  await expect(formOf(page).getByPlaceholder(DESCRIPTION), 'the next one is left alone').toHaveValue('Coffee')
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
  await formOf(page).getByPlaceholder(DESCRIPTION).focus()
  await page.keyboard.type('x')
  await KINDS[0].typed(formOf(page))
  server.reply = 'saved'
  await anotherButton(page).click()
  await expect(formOf(page).getByPlaceholder(DESCRIPTION)).toHaveValue('')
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
  await expect(mainButton(page)).toHaveText('Add transaction')
  await expect(anotherButton(page)).toHaveText('Save and add another')
  // Edit takes nothing's place: it says what to do first.
  await editToast(page).click()
  await expect(saveToast(page).getByTestId('save-toast-note')).toHaveText('Save or close the entry in the form first, then press Edit.')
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
  await expect(failedToast(page).getByTestId('save-toast-note')).toHaveCount(0)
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
      await expect(form.getByPlaceholder(DESCRIPTION)).toHaveValue('Coffee')
      await expect(form.locator('#transaction-amount')).toHaveValue('95')
      await expect(account(form)).toContainText('GCash')
    },
    sends: (body) => expect(body).toMatchObject({ description: 'Coffee', amount: 95 }),
  },
  {
    name: 'Repeat switched on',
    first: KINDS[0],
    change: async (form) => form.getByTestId('repeat-toggle').check(),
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
      await expect(form.getByPlaceholder(DESCRIPTION)).toHaveValue('Washing machine')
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

test('save and add another: Edit waits for a next entry, and not for an empty form', async ({ page }) => {
  const server = await openForSaves(page)
  await KINDS[0].fill(await openForm(page))
  await ready(page)
  server.reply = 'refused'
  const reply = server.hold()
  await anotherButton(page).click()
  await page.clock.runFor(400)
  await expect(formOf(page).getByPlaceholder(DESCRIPTION)).toHaveValue('')
  await reply()
  await expect(toastState(page)).toHaveText('Not saved')
  await formOf(page).getByPlaceholder(DESCRIPTION).fill('Coffee')
  await editToast(page).click()
  await expect(saveToast(page).getByTestId('save-toast-note')).toBeVisible()
  await expect(formOf(page).getByPlaceholder(DESCRIPTION)).toHaveValue('Coffee')
  await formOf(page).getByPlaceholder(DESCRIPTION).fill('')
  await expect(saveToast(page).getByTestId('save-toast-note')).toHaveCount(0)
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
    await expect(form.getByPlaceholder(DESCRIPTION)).toHaveValue(CHANGED_NAME)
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
 * Makes these entries with "Save and add another", each reply held, and closes the form. What it returns lets the replies
 * go. The first one's goes after `answerAfter` of them.
 */
async function saveSeveral(page: Page, server: SaveServer, names: string[], answerAfter?: number): Promise<(() => Promise<void>)[]> {
  const form = await openForm(page)
  await KINDS[0].fill(form)
  await ready(page)
  const replies: (() => Promise<void>)[] = []
  for (const name of names) {
    await form.getByPlaceholder(DESCRIPTION).fill(name)
    await form.locator('#transaction-amount').fill('10')
    replies.push(server.hold())
    await anotherButton(page).click()
    await page.clock.runFor(400)
    await expect(form.getByPlaceholder(DESCRIPTION)).toHaveValue('')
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
  ['Mark paid', (page: Page) => page.getByTestId('due-mark-paid').first().click(), (page: Page) => page.getByTestId('mark-paid-submit').click(), 'Saving…', 'Saved'],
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
