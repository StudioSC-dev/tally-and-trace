// STU-807: the cash-flow timeline's Account column names where a payment goes when it goes into a credit card, a loan
// or a spending wallet ("BPI Payroll → HSBC Red Mastercard"), from the event's `to_account`. The API is faked in the
// browser with the shared household fixture; there is no backend.
import { expect, test } from '@playwright/test'
import type { Locator, Page } from '@playwright/test'
import type { Account, CashflowTimeline, CashflowTimelineEvent, TimelineEventDestination } from '@tally-trace/shared'
import { household, mockHousehold } from './support/fixtures/household'
import type { HouseholdData } from './support/fixtures/household'
import { shot } from './support/shot'

/** How long a page may take to first render. */
const READY_MS = 15_000

const accountOf = (id: number): Account => {
  const found = household.accounts.find((a) => a.id === id)
  if (!found) throw new Error(`no account ${id} in the household fixture`)
  return found
}
const PAYROLL = accountOf(11)
const WALLET = accountOf(13)
const CARD = accountOf(15)

/** Two accounts with long names, for a pair that takes more than one line on a phone. */
const LONG_SAVINGS: Account = {
  ...accountOf(12),
  id: 21,
  name: 'Metrobank Family Savings and Emergency Fund',
}
const LONG_LOAN: Account = {
  ...accountOf(12),
  id: 22,
  name: 'Security Bank Auto Loan for the Family Crossover',
  account_type: 'loan',
  balance: -640000,
}

const destination = (a: Account): TimelineEventDestination => ({ account_id: a.id, account_name: a.name, currency: a.currency })

type Planned = Omit<CashflowTimelineEvent, 'running_balance' | 'event_id'>

/** One negative cash leg on `from`, paying into `into`. */
const payment = (
  sourceId: number,
  name: string,
  date: string,
  from: Account,
  into: Account,
  amount: number,
  source: Planned['source'],
): Planned => ({
  date,
  name,
  amount: -amount,
  type: 'transfer',
  source,
  source_id: sourceId,
  currency: 'PHP',
  accounts: [{ account_id: from.id, account_name: from.name, amount: -amount, currency: 'PHP' }],
  to_account: destination(into),
})

const CARD_PAYMENT = payment(9701, 'Pay HSBC card early', '2026-03-14', PAYROLL, CARD, 5000, 'transaction')
const WALLET_TOP_UP = payment(9702, 'GCash monthly top-up', '2026-03-16', PAYROLL, WALLET, 2000, 'budget_entry')
const LONG_PAYMENT = payment(9703, 'Crossover amortization', '2026-03-18', LONG_SAVINGS, LONG_LOAN, 18500, 'transaction')

/**
 * The household plus a pending card payment, a recurring wallet top-up and a loan payment between two long-named
 * accounts; its statements name their card, as the API now sends them. Running balances and the row's totals are
 * walked again from the opening balance.
 */
function withDestinations(data: HouseholdData): HouseholdData {
  const walk = (events: CashflowTimeline['events'], opening: number): CashflowTimeline['events'] => {
    const planned: Planned[] = [CARD_PAYMENT, WALLET_TOP_UP, LONG_PAYMENT]
    const full = events.flatMap((e) => (e.view === 'limited' ? [] : [e]))
    if (full.length !== events.length) throw new Error('the household timeline has a limited event this walk would drop')
    const all: Planned[] = [
      ...full.map((e) => (e.source === 'statement' && e.source_id === CARD.id ? { ...e, to_account: destination(CARD) } : e)),
      ...planned,
    ]
    let running = opening
    return [...all]
      .sort((a, b) => a.date.localeCompare(b.date))
      .map((e, i) => {
        running = Math.round((running + e.amount) * 100) / 100
        return { ...e, event_id: `e${i + 1}`, running_balance: running }
      })
  }
  const totals = (events: CashflowTimeline['events'], opening: number) => {
    const balances = events.map((e) => e.running_balance)
    const lowest = Math.min(opening, ...balances)
    return {
      events,
      closing_balance: balances.length ? balances[balances.length - 1] : opening,
      lowest_balance: lowest,
      trough_date: events.find((e) => e.running_balance === lowest)?.date ?? data.today,
    }
  }
  const { timeline } = data
  const events = walk(timeline.events, timeline.opening_balance)
  return {
    ...data,
    accounts: [...data.accounts, LONG_SAVINGS, LONG_LOAN],
    timeline: {
      ...timeline,
      ...totals(events, timeline.opening_balance),
      by_currency: timeline.by_currency.map((row) =>
        row.currency === 'PHP' ? { ...row, ...totals(walk(row.events, row.opening_balance), row.opening_balance) } : row,
      ),
    },
  }
}

const DATA = withDestinations(household)

async function openTimeline(page: Page): Promise<void> {
  await mockHousehold(page, DATA)
  await page.goto('/forecast')
  await expect(page.getByRole('heading', { level: 1, name: 'Forecast' })).toBeVisible({ timeout: READY_MS })
  await expect(page.getByTestId('timeline-account').first()).toBeVisible({ timeout: READY_MS })
  // Eight items show at first.
  const more = page.getByTestId('timeline-more')
  while ((await more.count()) > 0) await more.click()
}

const accountCell = (page: Page, item: string): Locator =>
  page.getByRole('row').filter({ hasText: item }).getByTestId('timeline-account')

test('Pending card payment shows payer and card', async ({ page }) => {
  await openTimeline(page)
  const cell = accountCell(page, CARD_PAYMENT.name)
  await expect(cell).toHaveText(`${PAYROLL.name} → ${CARD.name}`)
  await cell.scrollIntoViewIfNeeded()
  await shot(page, 'timeline-card-payment')
})

test('Recurring wallet top-up shows payer and wallet', async ({ page }) => {
  await openTimeline(page)
  await expect(accountCell(page, WALLET_TOP_UP.name)).toHaveText(`${PAYROLL.name} → ${WALLET.name}`)
})

test('Statement shows payer and card', async ({ page }) => {
  const statements = DATA.timeline.events.flatMap((e) => (e.view !== 'limited' && e.source === 'statement' ? [e] : []))
  expect(statements.length, 'the household has a card statement in the window').toBeGreaterThan(0)
  await openTimeline(page)
  const cells = page.getByRole('row').filter({ hasText: 'statement' }).getByTestId('timeline-account')
  await expect(cells).toHaveCount(statements.length)
  for (const cell of await cells.all()) await expect(cell).toHaveText(`${PAYROLL.name} → ${CARD.name}`)
})

test('Long account pair wraps in the timeline table', async ({ page }, testInfo) => {
  await openTimeline(page)
  const cell = accountCell(page, LONG_PAYMENT.name)
  await expect(cell).toHaveText(`${LONG_SAVINGS.name} → ${LONG_LOAN.name}`)
  await cell.scrollIntoViewIfNeeded()
  const { sideways, left, right, viewport, lines } = await cell.evaluate((td) => {
    const range = document.createRange()
    range.selectNodeContents(td)
    const box = range.getBoundingClientRect()
    let sideways = false
    for (let up: Element | null = td; up; up = up.parentElement) sideways ||= up.scrollWidth > up.clientWidth && getComputedStyle(up).display !== 'inline'
    return { sideways, left: box.left, right: box.right, viewport: window.innerWidth, lines: new Set([...range.getClientRects()].map((r) => Math.round(r.top))).size }
  })
  expect(sideways, 'nothing scrolls sideways').toBe(false)
  expect(left, 'starts on screen').toBeGreaterThanOrEqual(-0.5)
  expect(right, 'ends on screen').toBeLessThanOrEqual(viewport + 0.5)
  if (testInfo.project.name === 'phone') expect(lines, 'on more than one line on a phone').toBeGreaterThan(1)
  await shot(page, 'timeline-long-pair')
})
