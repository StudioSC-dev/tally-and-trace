// STU-995: Accounts and Household are the two sides of one switch. Household shows what it did as a page of its own, plus
// each account's type icon and logos. The API is faked in the browser with the shared household fixture.
import { expect, test } from '@playwright/test'
import type { Locator, Page } from '@playwright/test'
import type { Account, HouseholdDashboard, HouseholdView } from '@tally-trace/shared'
import { card, cash, checking, loan, savings, seenAs, wallet } from './support/fixtures/accountPage'
import { household, householdViewRoutes, mockHousehold, tripTag } from './support/fixtures/household'
import { addRoutes, apiRoute, errorRoute } from './support/mockApi'
import type { ApiMock, ApiRoute } from './support/mockApi'
import { FIELD, chooseIn, expectRows } from './support/select'
import { shot } from './support/shot'
import { tagFilters } from './support/tagFilter'

const READY_MS = 15_000
const OWN = household.user.id
const ANA = 7
const MINE: HouseholdView = { sharer_id: OWN, sharer_name: 'Mara S.', is_self: true }
const ANAS: HouseholdView = { sharer_id: ANA, sharer_name: 'Ana', is_self: false }
const BENS: HouseholdView = { sharer_id: 8, sharer_name: 'Ben', is_self: false }

const [householdTag] = household.tags.filter((t) => t.name === 'Household').map(({ id, name, color, is_system }) => ({ id, name, color, is_system }))
const tags = [householdTag, tripTag]
/** Accounts as the server sends them for a Household: whole for the caller's own, and by role for the rest. */
const ACCOUNTS: Account[] = [
  checking({ id: 951, description: 'Salary lands here', tags }),
  wallet({ id: 952, tags: [householdTag] }),
  card({ id: 953, tags: [householdTag], description: 'For the house' }),
  { ...seenAs(card({ id: 954, name: 'HSBC paid ahead', bank: 'hsbc', card_network: 'visa', balance: 500 }), 'editor'), tags: [householdTag] },
  { ...seenAs(savings({ id: 955, name: 'Ana Savings', balance: -20.5 }), 'tag_viewer'), tags: [householdTag] },
  seenAs(loan({ id: 956, name: 'Home loan', tags: [householdTag] }), 'tag_viewer'),
  seenAs(cash({ id: 957, name: 'Cash box', tags: [householdTag] }), 'tag_viewer'),
]
/** What each row says: the name, type, role, tags and balance, in this order. */
const ROWS = [
  ['BPI Payroll account', 'Checking', 'Household', tripTag.name, '₱84,250.40'],
  ['GCash', 'E-wallet', 'Household', '₱3,415.75'],
  ['BDO Gold Mastercard', 'Credit card', 'Household', 'Owed', '₱6,261.75'],
  ['HSBC paid ahead', 'Credit card', 'Editor', 'Shared by', 'Ana L.', 'Household', 'Paid ahead', '₱500.00'],
  ['Ana Savings', 'Savings', 'Household', 'Shared by', 'Ana L.', 'Household', '−₱20.50'],
  ['Home loan', 'Loan', 'Household', 'Shared by', 'Ana L.', 'Household', 'Owed', '₱1,180,000.00'],
  ['Cash box', 'Cash', 'Household', 'Shared by', 'Ana L.', 'Household', '₱1,860.00'],
]

/** One Household's four replies, with the accounts given. */
const repliesOf = (view: HouseholdView, accounts?: Account[]): ApiRoute[] => {
  const own = householdViewRoutes(household).filter((route) => route.path !== '/household/')
  const at = (path: string) => path.replace(`/household/${OWN}/`, `/household/${view.sharer_id}/`)
  return own.map((route) => {
    const body = accounts && route.path.endsWith('/dashboard') ? { ...(route.body as HouseholdDashboard), accounts } : route.body
    return { ...route, path: at(route.path), body }
  })
}

async function open(page: Page, url: string, views: HouseholdView[], routes: ApiRoute[] = []): Promise<ApiMock> {
  await mockHousehold(page, household)
  const mock = await addRoutes(page, [apiRoute<HouseholdView[]>('GET', '/household/', views), ...views.flatMap((view) => repliesOf(view, view.is_self ? undefined : ACCOUNTS)), ...routes])
  await page.goto(url)
  await expect(page.getByRole('heading', { level: 1, name: 'Accounts' })).toBeVisible({ timeout: READY_MS })
  return mock
}

/** The words in `scope`, one for each piece of text. */
const words = (scope: Locator): Promise<string[]> =>
  scope.evaluate((root) => {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
    const out: string[] = []
    while (walker.nextNode()) {
      const text = (walker.currentNode.textContent ?? '').trim()
      if (text !== '') out.push(text)
    }
    return out
  })

const whose = (page: Page, name: 'Mine' | 'Household'): Locator => page.getByRole('group', { name: 'Whose accounts' }).getByRole('button', { name, exact: true })
const at = (page: Page): string => new URL(page.url()).pathname + new URL(page.url()).search

test('same as before', async ({ page }) => {
  const mock = await open(page, '/accounts/household', [MINE, ANAS])
  await expect(page.getByTestId('household-title')).toHaveText("Ana's household")
  const rows = page.getByTestId('household-account')
  await expect(rows).toHaveCount(ROWS.length)
  // Exactly these words at both widths: no currency, description, statement day, credit, payment or Forecast.
  for (const width of [1440, 360]) {
    await page.setViewportSize({ width, height: 900 })
    for (const [i, want] of ROWS.entries()) {
      expect(await words(rows.nth(i)), `${want[0]} at ${width}`).toEqual(want)
      await expect(rows.nth(i)).toContainText(want[0])
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), 'the page is no wider than the screen').toBe(0)
  }
  // The icon tile and the logos are what was added.
  const drawn = await rows.evaluateAll((els) =>
    els.map((el) => [
      el.querySelector('[data-testid="account-type-tile"]')?.getAttribute('data-type'),
      el.querySelector('[data-bank]')?.getAttribute('data-bank') ?? null,
      el.querySelector('[data-card-network]')?.getAttribute('data-card-network') ?? null,
    ]),
  )
  expect(drawn).toEqual([
    ['checking', 'bpi', null],
    ['e_wallet', 'gcash', null],
    ['credit', 'bdo', 'mastercard'],
    ['credit', 'hsbc', 'visa'],
    ['savings', 'metrobank', null],
    ['loan', null, null],
    ['cash', null, null],
  ])
  // Read-only: the accounts are not links, and nothing in the part can be pressed.
  await expect(page.getByTestId('household-dashboard').locator(`a, button, [role="button"], input, ${FIELD}`)).toHaveCount(0)
  await shot(page, 'household')

  // The month and what is due, then the other three parts, as their replies say.
  const dashboard = page.getByTestId('household-dashboard')
  await expect(dashboard.getByRole('heading', { level: 2 })).toHaveText(['Accounts', 'March 2026', 'Next 30 days'])
  await expect(dashboard.getByTestId('household-line-income')).toContainText('₱15,000.00')
  await expect(dashboard.getByTestId('household-line-expense')).toContainText('₱44,361.95')
  await expect(dashboard.getByTestId('household-upcoming-item')).toHaveText([/Rent.*₱22,000\.00/s])
  await page.getByTestId('household-tab-transactions').click()
  await expect(page.getByTestId('household-transaction').first()).toContainText('Puregold weekly groceries')
  await expect(page.getByTestId('household-transaction').first().getByTestId('household-transaction-amount')).toContainText('₱3,184.50')
  await page.getByTestId('household-tab-upcoming').click()
  await expect(page.getByTestId('household-upcoming-tab').getByTestId('household-upcoming-item')).toHaveText([/Rent.*₱22,000\.00/s])
  await page.getByTestId('household-tab-monthly').click()
  await expect(page.getByTestId('household-month').first()).toContainText('₱44,361.95')
  // Only what the Household itself answers was asked for, each part when it was opened. Transactions reads the accounts
  // again for their names, as it did.
  const asked = mock.requests().filter((r) => !/ \/(auth|notifications|tags|users)\b/.test(r))
  const parts = ['dashboard', 'dashboard', 'monthly', 'transactions', 'upcoming'].map((part) => `GET /household/${ANA}/${part}`)
  expect([...asked].sort()).toEqual(['GET /household/', ...parts])
})

test('switch', async ({ page }) => {
  await open(page, '/accounts', [MINE, ANAS, BENS])
  await expect(whose(page, 'Mine')).toHaveAttribute('aria-pressed', 'true')
  await expect(page.getByRole('button', { name: 'Add account', exact: true })).toBeVisible()
  await expect(tagFilters(page)).toBeVisible()
  await expect(page.locator('a[href^="/accounts/household"]'), 'the switch replaces the links').toHaveCount(0)

  await whose(page, 'Household').click()
  await expect.poll(() => at(page)).toBe('/accounts/household')
  await expect(whose(page, 'Household')).toHaveAttribute('aria-pressed', 'true')
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Accounts')
  // Someone else's comes first, as before, and the picker has them all.
  await expect(page.getByTestId('household-title')).toHaveText("Ana's household")
  await expectRows(page.getByTestId('household-switcher'), ['Your household', "Ana's household", "Ben's household"])
  await expect(page.getByRole('button', { name: 'Add account', exact: true })).toHaveCount(0)
  await expect(tagFilters(page)).toHaveCount(0)

  await page.goBack()
  await expect.poll(() => at(page)).toBe('/accounts')
  await expect(whose(page, 'Mine')).toHaveAttribute('aria-pressed', 'true')
  await expect(page.getByTestId('account-card').first()).toBeVisible()
  await page.goForward()
  await expect(page.getByTestId('household-title')).toHaveText("Ana's household")

  // The picker's choice and the part are in the address, so a reload keeps them.
  await chooseIn(page.getByTestId('household-switcher'), { label: "Ben's household" })
  await page.getByTestId('household-tab-upcoming').click()
  await expect.poll(() => at(page)).toBe('/accounts/household?sharer=8&tab=upcoming')
  await page.reload()
  await expect(page.getByTestId('household-title')).toHaveText("Ben's household")
  await expect(page.getByTestId('household-upcoming-tab')).toBeVisible()
  await expect(whose(page, 'Household')).toHaveAttribute('aria-pressed', 'true')

  // Pressing the side already shown changes nothing.
  await whose(page, 'Household').click()
  expect(at(page)).toBe('/accounts/household?sharer=8&tab=upcoming')
  await whose(page, 'Mine').click()
  await expect.poll(() => at(page)).toBe('/accounts')
  await expect(page.getByTestId('account-card').first()).toBeVisible()
})

test.describe('no household', () => {
  const TITLE = 'No one shares with you yet'
  const HINT = 'Tag an account Household, or ask for a shared one.'

  test('your own is the only one and is empty', async ({ page }) => {
    await open(page, '/accounts/household', [MINE], repliesOf(MINE, []))
    await expect(page.getByTestId('household-title')).toHaveText('Your household')
    const part = page.getByTestId('household-dashboard')
    await expect(part.getByText(TITLE)).toBeVisible()
    await expect(part.getByText(HINT)).toBeVisible()
    await expect(page.getByTestId('household-no-accounts')).toHaveCount(0)
    await expect(page.getByTestId('household-tab-monthly'), 'the other parts are there').toBeVisible()
    await expect(page.getByTestId('household-switcher')).toHaveCount(0)
  })

  test('the reply is empty', async ({ page }) => {
    await open(page, '/accounts/household', [])
    await expect(page.getByText(TITLE)).toBeVisible()
    await expect(page.getByText(HINT)).toBeVisible()
    await expect(page.getByTestId('household-title')).toHaveCount(0)
    await expect(page.getByRole('tab')).toHaveCount(0)
    await expect(whose(page, 'Mine')).toBeVisible()
  })

  for (const [name, views, title] of [
    ["someone else's is empty", [MINE, ANAS], "Ana's household"],
    ['your own is empty beside another', [MINE, ANAS], 'Your household'],
  ] as const) {
    test(name, async ({ page }) => {
      const chosen = title === 'Your household' ? MINE : ANAS
      await open(page, `/accounts/household?sharer=${chosen.sharer_id}`, [...views], repliesOf(chosen, []))
      await expect(page.getByTestId('household-title')).toHaveText(title)
      await expect(page.getByTestId('household-no-accounts')).toHaveText('No account is tagged Household yet.')
      await expect(page.getByText(TITLE)).toHaveCount(0)
    })
  }

  test('the Households failed', async ({ page }) => {
    await open(page, '/accounts/household', [MINE], [errorRoute('GET', '/household/', 500, 'Server error')])
    await expect(page.getByText('Could not load your Households.')).toBeVisible()
    await expect(page.getByText(TITLE)).toHaveCount(0)
    await addRoutes(page, [apiRoute<HouseholdView[]>('GET', '/household/', [MINE])])
    await page.getByRole('button', { name: 'Try again' }).click()
    await expect(page.getByTestId('household-title')).toHaveText('Your household')
  })
})

// ─── STU-1031: the tabs on a phone ──────────────────────────────────────────────────────────────

/** Every tab's words inside it and each 44px high; where they don't all fit the strip, the chosen one is in view. */
const tabsFit = (page: Page): Promise<string[]> =>
  page.getByRole('tablist').evaluate((strip) => {
    const wrong: string[] = []
    for (const tab of strip.querySelectorAll('[role="tab"]')) {
      const box = tab.getBoundingClientRect()
      const range = document.createRange()
      const walker = document.createTreeWalker(tab, NodeFilter.SHOW_TEXT)
      walker.nextNode()
      range.selectNodeContents(walker.currentNode)
      const words = range.getBoundingClientRect()
      if (words.left < box.left - 0.5 || words.right > box.right + 0.5) wrong.push(`${tab.textContent} is ${words.width} wide in ${box.width}`)
      if (box.height < 44) wrong.push(`${tab.textContent} is ${box.height} high`)
      const seen = strip.getBoundingClientRect()
      if (tab.getAttribute('aria-selected') === 'true' && (box.left < seen.left - 0.5 || box.right > seen.right + 0.5)) wrong.push(`${tab.textContent} is chosen and out of view`)
    }
    return wrong
  })

for (const tab of ['Dashboard', 'Transactions', 'Upcoming', 'Monthly'])
  for (const width of [360, 375, 390])
    test(`household tabs fit: ${tab} at ${width}`, async ({ page }, info) => {
      test.skip(info.project.name !== 'phone', 'on the phone')
      await page.setViewportSize({ width, height: 740 })
      await open(page, `/accounts/household${tab === 'Dashboard' ? '' : `?tab=${tab.toLowerCase()}`}`, [MINE, ANAS])
      await expect(page.getByRole('tab', { name: tab, exact: true })).toHaveAttribute('aria-selected', 'true')
      await page.evaluate(() => document.fonts.ready)
      await page.waitForLoadState('networkidle')
      expect(await tabsFit(page)).toEqual([])
      // Larger text, as a person may set it: now they can't all be in the strip at once.
      await page.addStyleTag({ content: '[role="tab"] { font-size: 1.5rem !important; }' })
      await expect.poll(() => tabsFit(page), 'with larger text').toEqual([])
      expect(await page.getByRole('tablist').evaluate((strip) => strip.scrollWidth - strip.clientWidth), 'the strip scrolls').toBeGreaterThan(0)
      expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), 'the page does not').toBe(0)
    })

