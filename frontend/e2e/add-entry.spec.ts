// STU-990: the form for a new entry belongs to the app's frame. What it sends is compared with what it sent at aacefca3,
// before it moved there; `add-entry.baseline.json` was recorded once on that commit with `ADD_ENTRY_RECORD=1` (one
// worker, desktop), which also kept the draft that build stored for a refused save. The API is faked in the browser.
import fs from 'node:fs'
import { fileURLToPath } from 'node:url'
import { expect, test } from '@playwright/test'
import type { Locator, Page, Request } from '@playwright/test'
import { chooseAccount } from './support/accountSelect'
import { openPage } from './support/dialogs'

test.use({ timezoneId: 'Asia/Manila' })

const BASELINE = fileURLToPath(new URL('./add-entry.baseline.json', import.meta.url))
const RECORD = process.env.ADD_ENTRY_RECORD === '1'

// ─── The form ───────────────────────────────────────────────────────────────────────────────────

const DESCRIPTION = 'Add notes about this transaction'
const formOf = (page: Page): Locator => page.locator('.modal-backdrop form').filter({ has: page.getByPlaceholder(DESCRIPTION) })
const saveButton = (form: Locator): Locator => form.getByRole('button', { name: 'Add transaction', exact: true })
const addButton = (page: Page): Locator => page.getByTestId('page-header').getByRole('button', { name: 'Add transaction', exact: true })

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
