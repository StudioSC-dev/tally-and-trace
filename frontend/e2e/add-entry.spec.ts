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
import { openPage } from './support/dialogs'
import { loadEnvelopes, mockEnvelopes, showsEnvelopes } from './support/envelopes'
import { changeEveryPage, EVERY_PAGE, mockEveryPage } from './support/everyPage'
import { accountDetailRoutes, acct, editorPerms, emptyHousehold, household, noAccountsHousehold, tripTag, viewerEmptyHousehold, withBalance } from './support/fixtures/household'
import type { HouseholdData } from './support/fixtures/household'
import { addRoutes, apiRoute } from './support/mockApi'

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

// ─── What a page loads ──────────────────────────────────────────────────────────────────────────

const FORM_FILE = /\/assets\/NewEntryForm-[^/]+\.js$/
/** What the form reads, and which pages read the same for themselves (as at aacefca3). */
const FORM_READS = ['/accounts/?is_active=true&limit=100', '/categories/?is_active=true', '/budget-entries/?is_active=true&limit=200']
const OWN_READS: Record<string, string[]> = {
  Activity: FORM_READS,
  'one account': FORM_READS,
  Plans: FORM_READS.slice(0, 2),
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
    await page.locator(`article[data-transaction-id="${row.id}"]`).first().click()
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
    await expect(page.locator('#main-content').getByText('No transactions found', { exact: true })).toBeVisible({ timeout: 15_000 })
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
  const inList = page.locator('#main-content').getByRole('button', { name: 'Add transaction', exact: true })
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
  await page.evaluate(() => window.scrollTo({ top: 600, behavior: 'instant' }))
  await expect.poll(place).toBe(600)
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
    await expect.poll(place, 'and so does the place').toBe(600)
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
  ['its Retry', (page: Page) => page.getByTestId('allocations-retry').dispatchEvent('click')],
] as const) {
  test(`a long list keeps its rows and place: a reload that failed, then ${after}`, async ({ page }) => {
    const { list, save, kept } = await longBudgets(page)
    list.failNext()
    await save()
    await expect(page.getByTestId('allocations-load-error')).toBeAttached()
    await showsEnvelopes(page, 20)
    await again(page, save)
    await expect(page.getByTestId('allocations-load-error')).toHaveCount(0)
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

  test('a retry after a lost reply', async ({ page }) => {
    await openPage(page, '/transactions', 'Activity')
    const sent = watchWrites(page)
    let lost = true
    await page.route('**/api/v1/transactions/', (route) =>
      route.request().method() === 'POST' && lost ? route.abort('connectionreset') : route.fallback(),
    )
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
  const card = page.getByTestId('transactions-list-card')
  expect(await recentIn(await openAccountList(card, 'filter_accounts')), 'not until it is saved').toEqual([])
  await page.keyboard.press('Escape')
  answer()
  await expect.poll(() => page.evaluate(() => window.localStorage.getItem('tt:recent:1:account'))).toBe('[13]')
  expect(await recentIn(await openAccountList(card, 'filter_accounts'))).toEqual(['13'])
  await page.keyboard.press('Escape')
  expect(await recentIn(await openAccountList(await openForm(page), 'account_id'))).toEqual(['13'])
})
