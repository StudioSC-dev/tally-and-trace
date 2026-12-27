// STU-828: a loan (or, since STU-1025, a bill) whose autopay a planned payment holds back names that payment on the dashboard and links to it.
// The link goes to `/transactions?edit=<id>` (with `view=scheduled` for a payment dated after today) and opens what
// Transactions already opens for that row: its edit form when the caller may edit it, its action dialog otherwise.
// Transactions clears `edit` once it opens the row, so the href is read before the click. The API is faked in the
// browser with the shared household fixture plus its housing loan; there is no backend.
import { expect, test } from '@playwright/test'
import type { Locator, Page } from '@playwright/test'
import type { AutopayDueRow, FullTransaction, Payable, RecordPermissions } from '@tally-trace/shared'
import { HOUSEHOLD_NOW, HOUSEHOLD_TODAY, household, housingLoan, loanScheduleRoute, mockHousehold, withLoan } from './support/fixtures/household'
import type { HouseholdData } from './support/fixtures/household'
import { endMoves } from './support/add'
import { addRoutes, apiRoute } from './support/mockApi'
import { pressAt } from './support/press'
import { stopClock } from './support/saves'
import { shot } from './support/shot'
import { detailsWindow } from './support/transactions'

const PAYROLL_ID = 11
const EDITABLE: RecordPermissions = { can_edit: true, can_delete: true, can_post: true, can_revert: false, can_tag: true }
const READ_ONLY: RecordPermissions = { can_edit: false, can_delete: false, can_post: false, can_revert: false, can_tag: false }

/** A pending transfer from payroll into the housing loan, saved as "Car Insurance" by mistake. */
const planned = (id: number, day: string, permissions: RecordPermissions): FullTransaction => ({
  view: 'full',
  id,
  account_id: PAYROLL_ID,
  amount: 32000,
  transfer_fee: 4803.29,
  currency: 'PHP',
  description: 'Car Insurance',
  transaction_type: 'transfer',
  transaction_date: `${day}T00:00:00`,
  is_posted: false,
  is_reconciled: false,
  is_recurring: false,
  transfer_from_account_id: PAYROLL_ID,
  transfer_to_account_id: housingLoan.id,
  loan_payment_kind: 'scheduled',
  tags: [],
  created_at: `${HOUSEHOLD_TODAY}T09:00:00`,
  permissions,
  created_by: 'Mara S.',
})

/** The loan's autopay row, held by `txn`. */
const heldRow = (txn: FullTransaction): AutopayDueRow => ({
  source: 'loan',
  source_id: housingLoan.id,
  name: housingLoan.name,
  account_name: 'BPI Payroll',
  due_count: 1,
  postable_count: 0,
  oldest: '2026-03-15',
  state: 'held',
  block_reason: 'planned_payment',
  blocking_payment: {
    id: txn.id,
    description: 'Car Insurance',
    amount: 36803.29,
    currency: 'PHP',
    date: txn.transaction_date.slice(0, 10),
    source_account_name: 'BPI Payroll',
    others: 0,
  },
})

/** Signs in, fakes the household with the loan held by `txn`, and opens the dashboard on its notice. */
async function open(page: Page, txn: FullTransaction): Promise<Locator> {
  const base = withLoan(household)
  const data: HouseholdData = { ...base, snapshot: { ...base.snapshot, autopay_due: [heldRow(txn)] } }
  await mockHousehold(page, data)
  await addRoutes(page, [apiRoute<FullTransaction>('GET', `/transactions/${txn.id}`, txn), loanScheduleRoute()])
  await page.goto('/')
  const notice = page.getByTestId('autopay-notice')
  await expect(notice).toHaveCount(1, { timeout: 15_000 })
  return notice
}

const DAY_TEXT: Record<string, string> = { '2026-03-20': 'Mar 20', [HOUSEHOLD_TODAY]: 'Mar 12' }

async function expectNotice(notice: Locator, day: string): Promise<Locator> {
  await expect(notice).toHaveText(
    `Pag-IBIG housing loan could not post: Car Insurance (₱36,803.29 on ${DAY_TEXT[day]}, from BPI Payroll) is planned as ` +
      "a payment into this loan. Record it, or delete it if it isn't one. Open Car Insurance",
  )
  return notice.getByRole('link', { name: 'Open Car Insurance' })
}

const actionModal = (page: Page): Locator => detailsWindow(page)

test('a future planned payment the caller can edit: the link keeps the Scheduled view and opens the edit form', async ({ page }) => {
  const txn = planned(98801, '2026-03-20', EDITABLE)
  const link = await expectNotice(await open(page, txn), '2026-03-20')
  await expect(link).toHaveAttribute('href', `/transactions?edit=${txn.id}&view=scheduled`)
  await shot(page, 'notice')

  await link.click()
  const form = page.locator('.modal-backdrop').filter({ has: page.getByRole('heading', { level: 2, name: 'Edit entry' }) })
  await expect(form).toHaveCount(1, { timeout: 15_000 })
  await expect(form.locator('input[value="Car Insurance"]')).toHaveCount(1)
  await expect(actionModal(page)).toHaveCount(0)
  await expect(page).toHaveURL(/\/transactions\?view=scheduled$/)
  await shot(page, 'edit-form')
})

test('a planned payment dated today the caller cannot edit: the link opens its action dialog', async ({ page }) => {
  const txn = planned(98802, HOUSEHOLD_TODAY, READ_ONLY)
  const link = await expectNotice(await open(page, txn), HOUSEHOLD_TODAY)
  await expect(link).toHaveAttribute('href', `/transactions?edit=${txn.id}`)

  await link.click()
  await expect(actionModal(page)).toHaveCount(1, { timeout: 15_000 })
  await expect(actionModal(page)).toContainText('Car Insurance')
  await shot(page, 'action-dialog')
  await expect(page.getByRole('heading', { level: 2, name: 'Edit entry' })).toHaveCount(0)
})

// STU-1025: autopay of a shared bill waits for a payment that its maker holds on another account.
test('a bill that waits for a held payment opens it', async ({ page }) => {
  const txn: FullTransaction = {
    ...planned(98831, '2026-03-05', EDITABLE), transaction_type: 'debit', description: 'Water from savings', amount: 1000,
    transfer_fee: 0, transfer_from_account_id: undefined, transfer_to_account_id: undefined, loan_payment_kind: undefined, budget_entry_id: 31,
  }
  const waiting: AutopayDueRow[] = [{
    source: 'budget_entry', source_id: 31, name: 'Water', account_name: 'BDO Joint household', due_count: 1, postable_count: 0,
    oldest: '2026-03-05', state: 'held', block_reason: 'planned_payment',
    blocking_payment: { id: txn.id, description: 'Water from savings', amount: 1000, currency: 'PHP', date: '2026-03-05', source_account_name: 'BPI Payroll', others: 0 },
  }]
  await mockHousehold(page, { ...household, snapshot: { ...household.snapshot, autopay_due: waiting } })
  await addRoutes(page, [apiRoute<FullTransaction>('GET', `/transactions/${txn.id}`, txn)])
  await page.goto('/')
  const notice = page.getByTestId('autopay-notice')
  await expect(notice).toHaveText(
    "Water could not post: Water from savings (₱1,000.00 on Mar 5, from BPI Payroll) is planned as its payment. Record it, or delete it if it isn't one. Open Water from savings",
    { timeout: 15_000 },
  )
  const link = notice.getByRole('link', { name: 'Open Water from savings' })
  await expect(link).toHaveAttribute('href', `/transactions?edit=${txn.id}`)
  await shot(page, 'bill-notice')

  await link.click()
  const form = page.locator('.modal-backdrop').filter({ has: page.getByRole('heading', { level: 2, name: 'Edit entry' }) })
  await expect(form.locator('input[value="Water from savings"]')).toHaveCount(1, { timeout: 15_000 })

  // Recorded or deleted, the payment holds nothing back and the server leaves the bill out.
  waiting.length = 0
  await page.goto('/')
  await expect(page.getByTestId('due-row').first()).toBeVisible({ timeout: 15_000 })
  await expect(notice).toHaveCount(0)
})

// STU-997: the payment's own row under Due next opens it in Activity too, on the same side of today as the line does.
for (const { when, day, view } of [
  { when: 'before today', day: '2026-03-02', view: '' },
  { when: 'today', day: HOUSEHOLD_TODAY, view: '' },
  { when: 'after today', day: '2026-03-20', view: '&view=scheduled' },
])
  test(`a held payment of ${when}: its row and its line open it in Activity`, async ({ page }) => {
    const txn = planned(98811, day, EDITABLE)
    const base = withLoan(household)
    const row: Payable = { name: 'Car Insurance', source: 'transaction', source_id: txn.id, due_date: day < HOUSEHOLD_TODAY ? HOUSEHOLD_TODAY : day, original_date: day, overdue: day < HOUSEHOLD_TODAY, amount: 36803.29, currency: 'PHP', account_id: PAYROLL_ID, account_name: 'BPI Payroll', overflow_account_id: null, overflow_account_name: null }
    await mockHousehold(page, { ...base, snapshot: { ...base.snapshot, payables: [row], upcoming_this_month: [], autopay_due: [heldRow(txn)] } })
    await addRoutes(page, [apiRoute<FullTransaction>('GET', `/transactions/${txn.id}`, txn), loanScheduleRoute()])
    const asked: string[] = []
    page.on('framenavigated', (frame) => void asked.push(new URL(frame.url()).pathname + new URL(frame.url()).search))
    const held = page.getByTestId('due-row').filter({ hasText: 'Car Insurance' })
    const ways: Record<string, Locator> = {
      'its line': page.getByTestId('autopay-notice').getByRole('link', { name: 'Open Car Insurance' }),
      "its row's button": held.locator('[data-due-main]'),
      "its row's name": held.getByTestId('due-name'),
    }
    for (const [way, press] of Object.entries(ways)) {
      await page.goto('/')
      await expect(held).toHaveCount(1)
      asked.length = 0
      await press.click()
      const form = page.locator('.modal-backdrop').filter({ has: page.getByRole('heading', { level: 2, name: 'Edit entry' }) })
      await expect(form.locator('input[value="Car Insurance"]'), way).toHaveCount(1, { timeout: 15_000 })
      expect(asked[0], way).toBe(`/transactions?edit=${txn.id}${view}`)
    }
  })

// STU-996: someone who may post it but not change it is asked nothing by "Mark as posted", so the second press of a
// double one on Home must not reach it. Activity's file is held, so both are on Home, and the button is then pressed as it comes.
for (const way of ['mouse', 'finger'] as const)
  for (const from of ['its line', "its row's button"] as const)
    test(`a double press by ${way} on ${from} opens a held payment and posts nothing`, async ({ page }) => {
      const txn = planned(98821, HOUSEHOLD_TODAY, { ...READ_ONLY, can_post: true })
      const base = withLoan(household)
      const row: Payable = { name: 'Car Insurance', source: 'transaction', source_id: txn.id, due_date: HOUSEHOLD_TODAY, original_date: HOUSEHOLD_TODAY, overdue: false, amount: 36803.29, currency: 'PHP', account_id: PAYROLL_ID, account_name: 'BPI Payroll', overflow_account_id: null, overflow_account_name: null }
      await page.clock.install({ time: HOUSEHOLD_NOW })
      await mockHousehold(page, { ...base, snapshot: { ...base.snapshot, payables: [row], upcoming_this_month: [], autopay_due: [heldRow(txn)] } })
      await addRoutes(page, [apiRoute<FullTransaction>('GET', `/transactions/${txn.id}`, txn), loanScheduleRoute()])
      const sent: string[] = []
      await page.route('**/api/v1/**', (route) => {
        const request = route.request()
        if (request.method() === 'GET') return route.fallback()
        sent.push(`${request.method()} ${new URL(request.url()).pathname.replace('/api/v1', '')}`)
        return route.fulfill({ json: { ...txn, is_posted: true } })
      })
      await page.goto('/')
      const press = from === 'its line' ? page.getByTestId('autopay-notice').getByRole('link', { name: 'Open Car Insurance' }) : page.getByTestId('due-row').filter({ hasText: 'Car Insurance' }).locator('[data-due-main]')
      await press.scrollIntoViewIfNeeded()
      await page.waitForLoadState('networkidle')
      const at = await press.evaluate((el) => { const box = el.getClientRects()[0]; return { x: box.left + box.width / 2, y: box.top + box.height / 2 } })
      let come: () => void = () => undefined
      const held = new Promise<void>((go) => (come = go))
      await page.route('**/assets/Transactions-*.js', async (route) => {
        await held
        await route.continue()
      })
      const asked = page.waitForRequest(/\/assets\/Transactions-.*\.js$/)
      await stopClock(page)
      await pressAt(page, way, at)
      await pressAt(page, way, at)
      await asked
      come()
      const button = detailsWindow(page).getByRole('button', { name: 'Mark as posted' })
      // The change of page needs time to go on. It opens within the last tenth of a second.
      await expect.poll(async () => { await page.clock.runFor(100); return button.count() }, { timeout: 15_000 }).toBe(1)
      // Had the second come only now, on the button itself.
      await endMoves(page)
      const over = await button.evaluate((el) => { const box = el.getBoundingClientRect(); return { x: box.left + box.width / 2, y: box.top + box.height / 2 } })
      await page.clock.runFor(300)
      await pressAt(page, way, over)
      await page.clock.runFor(200)
      expect(sent).toEqual([])
      await pressAt(page, way, over)
      await expect.poll(() => sent.length, 'one after that counts').toBe(1)
    })
