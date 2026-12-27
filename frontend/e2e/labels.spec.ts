// STU-677: sentence-case labels, plain counts and no template chrome. The API is faked in the browser with the shared
// household fixture (`allUpcomingHousehold` where a count has to reach two digits); there is no backend.
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, test } from '@playwright/test'
import type { Locator, Page } from '@playwright/test'
import { chooseAccount } from './support/accountSelect'
import { addButton } from './support/add'
import { mockApi } from './support/mockApi'
import { shot } from './support/shot'
import { entryRow, expandDue, onPhone, openDetails, openTransactionFilters } from './support/transactions'
import { allUpcomingHousehold, household, mockHousehold } from './support/fixtures/household'
import type { HouseholdData } from './support/fixtures/household'
import { openMore } from './support/entryForm'
import { openWish } from './support/lists'
import { chooseIn, rowWords } from './support/select'

// This spec lives in <repo>/frontend/e2e.
const FRONTEND = fileURLToPath(new URL('..', import.meta.url))
const SRC = path.join(FRONTEND, 'src')

/** `muted` in the light theme (docs/design-system.md, Palette): #4A5950 as getComputedStyle reports it. */
const MUTED = 'rgb(74, 89, 80)'
const INK = 'rgb(22, 36, 28)'
/** The one date form the lists print, e.g. "Mar 12th, 2026". */
/** A date of this year as a row says it. */
const DATE = /\b[A-Z][a-z]{2} \d{1,2}\b/g

async function open(page: Page, route: string, data: HouseholdData = household): Promise<void> {
  await mockHousehold(page, data)
  await page.goto(route)
  await expect(page.locator('main h1').first()).toBeVisible()
  await page.waitForLoadState('networkidle')
}

/** A viewport screenshot saved under shot()'s naming, for the dialogs (`position: fixed`). */
async function viewportShot(page: Page, name: string): Promise<void> {
  const info = test.info()
  const file = path.join(info.project.outputDir, 'screens', `labels-${name}-${info.project.name}.png`)
  await page.screenshot({ path: file, animations: 'disabled' })
}

/** The overlay of the open dialog (the shared `fixed inset-0` scrim around it). */
const overlay = (page: Page): Locator => page.locator('.modal-backdrop').last()
async function openAddTransaction(page: Page): Promise<Locator> {
  await open(page, '/transactions')
  await addButton(page).click()
  await expect(overlay(page).getByRole('group', { name: 'Transaction type' })).toBeVisible()
  return overlay(page)
}

async function openRecurringEntry(page: Page): Promise<Locator> {
  await open(page, '/allocations?tab=recurring')
  await page.getByRole('button', { name: 'Add recurring entry' }).click()
  await expect(overlay(page).getByRole('heading', { name: 'Add recurring entry' })).toBeVisible()
  return overlay(page)
}

interface LabelStyle {
  text: string
  transform: string
  spacing: string
  size: string
  weight: string
  family: string
  color: string
}

/** The visible `.label` elements under `scope`, with the computed style AC1 names. */
const labelsIn = (scope: Locator): Promise<LabelStyle[]> =>
  scope.evaluate((root) => {
    const visible = (e: Element): boolean => {
      const b = e.getBoundingClientRect()
      const s = getComputedStyle(e)
      return b.width > 0 && b.height > 0 && s.visibility !== 'hidden' && s.display !== 'none'
    }
    return [...root.querySelectorAll('.label')].filter(visible).map((e) => {
      const s = getComputedStyle(e)
      return {
        text: (e as HTMLElement).innerText.trim(),
        transform: s.textTransform,
        spacing: s.letterSpacing,
        size: s.fontSize,
        weight: s.fontWeight,
        family: s.fontFamily,
        color: s.color,
      }
    })
  })

/** Every visible element under `scope` (and `scope` itself) whose text is transformed to capitals, as "tag:text". */
const uppercaseIn = (scope: Locator): Promise<{ scanned: number; found: string[] }> =>
  scope.evaluate((root) => {
    const all = [root, ...root.querySelectorAll('*')].filter((e) => {
      const b = e.getBoundingClientRect()
      return b.width > 0 && b.height > 0 && getComputedStyle(e).visibility !== 'hidden'
    })
    const found = all.filter((e) => getComputedStyle(e).textTransform === 'uppercase').map((e) => `${e.tagName}:${(e as HTMLElement).innerText.slice(0, 40)}`)
    return { scanned: all.length, found }
  })

/** The small headings and term labels that used to be tracked capitals, in document order. Hidden ones are skipped. */
const captionsIn = (scope: Locator): Promise<string[]> =>
  scope.evaluate((root) =>
    [...root.querySelectorAll('h3, h4, dt, th, .label')]
      .filter((e) => e.getBoundingClientRect().width > 0)
      .map((e) => (e as HTMLElement).innerText.trim()),
  )

interface Surface {
  name: string
  route: string
  /** The `.label` texts the surface shows, held here as the sentence-case expectation. */
  labels: string[]
  /** The captions (`h3`, `h4`, `dt`, `th`, `.label`, `label`) it shows. */
  captions: string[]
  /** What a phone shows instead, where that differs. */
  phoneCaptions?: string[]
  /** The labels' colour where the surface draws them on another ground than the page. */
  muted?: string
}

const DASHBOARD: Surface = {
  name: 'dashboard',
  route: '/',
  // STU-688: the leading panel's figure label and period heading, then its In, Out and Net rows.
  labels: ['Current liquidity', 'Net worth', 'Month to date'],
  // STU-994: they are all in the lead, on the bars' dark ground, where muted is `on-spine-muted`.
  muted: 'rgb(181, 203, 190)',
  captions: [
    'Current liquidity',
    'Net worth',
    'Month to date',
    'In',
    'Out',
    'Net',
    'On track',
    'Lowest point',
    'Now',
    'On May 10',
    'Bank and shared accounts now',
  ],
}
const TRANSACTIONS: Surface = {
  name: 'transactions',
  route: '/transactions',
  // STU-687: the search sits in the one-row toolbar with a visually hidden label, so no .label shows until Filters opens.
  labels: [],
  // From 768 px the list is a table, with a name over each column (STU-996).
  captions: ['Date', 'What', 'Account', 'Category', 'Amount'],
  phoneCaptions: [],
}
// STU-993: the recurring list's groups are headed by a kind and how many of it there are.
const ALLOCATIONS: Surface = { name: 'allocations', route: '/allocations?tab=recurring', labels: [], captions: ['Income\n1', 'Bills\n10', 'Subscriptions\n3'] }

const RECURRING_LABELS = [
  'Name',
  'Entry type',
  'Account',
  'Category',
  'Overflow account (optional)',
  'Transfer to (optional)',
  'Currency',
  'Amount (PHP)',
  'Cadence',
  'Next occurrence',
  'Day',
  'Lead time (days)',
  'Link to budget (optional)',
  'Ends',
  'Tags (optional)',
  'Notes',
]
const SIGN_UP_LABELS = ['First name', 'Last name', 'Email address', 'Default currency', 'Password', 'Confirm password']

// Those under More options are read too: they are in the form while it is closed.
const ADD_ENTRY_LABELS = [
  'Amount',
  'What was it?',
  'Paid with',
  'Category',
  'Date',
  'Tags (optional)',
  'Posting date',
  'Recurring entry',
]

test.describe('Labels, counts and chrome (STU-677)', () => {
  for (const surface of [DASHBOARD, TRANSACTIONS, ALLOCATIONS]) {
    test(`labels are sentence case: ${surface.name}`, async ({ page }) => {
      await open(page, surface.route)
      const main = page.locator('main')
      const labels = await labelsIn(main)
      expect.soft(labels.map((l) => l.text), `${surface.name} .label texts`).toEqual(surface.labels)
      for (const l of labels) {
        expect.soft(l.transform, `"${l.text}" text-transform`).toBe('none')
        expect.soft(['normal', '0px'], `"${l.text}" letter-spacing ${l.spacing}`).toContain(l.spacing)
        expect.soft(l.size, `"${l.text}" font-size`).toBe('13px')
        expect.soft(l.weight, `"${l.text}" font-weight`).toBe('500')
        expect.soft(l.family.startsWith('"IBM Plex Sans"'), `"${l.text}" font-family ${l.family}`).toBe(true)
        expect.soft(l.color, `"${l.text}" colour is muted`).toBe(surface.muted ?? MUTED)
      }
      expect.soft(await captionsIn(main), `${surface.name} captions read in sentence case`).toEqual((onPhone(page) && surface.phoneCaptions) || surface.captions)
      const caps = await uppercaseIn(main)
      expect.soft(caps.scanned, 'the scan saw the page').toBeGreaterThan(50)
      expect.soft(caps.found, `${surface.name}: nothing in main is uppercase`).toEqual([])
      await shot(page, `labels-${surface.name}`)
    })
  }

  test('labels are sentence case: add transaction dialog', async ({ page }) => {
    const dialog = await openAddTransaction(page)
    await openMore(dialog)
    const labels = await labelsIn(dialog)
    expect.soft(labels.map((l) => l.text), 'the dialog .label texts').toEqual(ADD_ENTRY_LABELS)
    for (const l of labels) {
      expect.soft(l.transform, `"${l.text}" text-transform`).toBe('none')
      expect.soft(['normal', '0px'], `"${l.text}" letter-spacing ${l.spacing}`).toContain(l.spacing)
      expect.soft(l.size, `"${l.text}" font-size`).toBe('13px')
      expect.soft(l.weight, `"${l.text}" font-weight`).toBe('500')
      expect.soft(l.family.startsWith('"IBM Plex Sans"'), `"${l.text}" font-family ${l.family}`).toBe(true)
      expect.soft(l.color, `"${l.text}" colour is muted`).toBe(MUTED)
    }
    const caps = await uppercaseIn(dialog)
    expect.soft(caps.scanned, 'the scan saw the dialog').toBeGreaterThan(20)
    expect.soft(caps.found, 'nothing in the dialog is uppercase').toEqual([])
    await viewportShot(page, 'labels-add-transaction')
  })

  // The budget and savings forms of Allocations: every `<label>` reads in sentence case, as held here.
  const ALLOCATION_FORMS: { name: string; tab: string; mode?: string; labels: string[] }[] = [
    { name: 'budget form', tab: 'budgets', labels: ['Name', 'Description', 'Tracked categories', 'Accounts', 'Budget cadence', 'Period start', 'Period end (optional)', 'Spending limit (optional)'] },
    { name: 'savings form', tab: 'savings', labels: ['Tracking mode', 'Account', 'Name', 'Description', 'Currency', 'Target amount (optional)', 'Monthly target (optional)', 'Target date'] },
    { name: 'savings form, combined account total', tab: 'savings', mode: 'Combined account total', labels: ['Tracking mode', 'Accounts to aggregate', 'Name', 'Description', 'Currency', 'Target amount (optional)', 'Monthly target (optional)', 'Target date'] },
    { name: 'savings form, savings transactions total', tab: 'savings', mode: 'Savings transactions total', labels: ['Tracking mode', 'Name', 'Description', 'Currency', 'Target amount (optional)', 'Monthly target (optional)', 'Target date'] },
  ]
  for (const form of ALLOCATION_FORMS) {
    test(`labels are sentence case: allocations ${form.name}`, async ({ page }) => {
      await open(page, `/allocations?tab=${form.tab}`)
      await page.getByRole('button', { name: form.tab === 'budgets' ? 'Add budget' : 'Add savings goal' }).click()
      const dialog = overlay(page)
      await expect(dialog.getByRole('heading', { name: /^Create / })).toBeVisible()
      if (form.mode) await dialog.getByRole('button', { name: form.mode }).click()
      const labels = await dialog.locator('label').evaluateAll((els) => els.filter((e) => !e.matches('.switch') && e.getBoundingClientRect().width > 0).map((e) => (e as HTMLElement).innerText.trim()))
      expect.soft(labels, `the ${form.name} label texts`).toEqual(form.labels)
      const caps = await uppercaseIn(dialog)
      expect.soft(caps.scanned, 'the scan saw the form').toBeGreaterThan(20)
      expect.soft(caps.found, 'nothing in the form is uppercase').toEqual([])
      await viewportShot(page, `labels-allocations-${form.name.replace(/[ ,]+/g, '-')}`)
    })
  }

  // Forms outside the four AC1 surfaces: every visible `<label>` reads in sentence case, as held here.
  const visibleLabels = (scope: Locator): Promise<string[]> =>
    scope.locator('label').evaluateAll((els) => els.filter((e) => !e.matches('.switch') && e.getBoundingClientRect().width > 0).map((e) => (e as HTMLElement).innerText.trim()))

  test('labels are sentence case: sign-up form', async ({ page }) => {
    await mockApi(page, [])
    await page.goto('/register')
    await expect(page.getByLabel('First name')).toBeVisible()
    expect.soft(await visibleLabels(page.locator('main, form').first()), 'the sign-up label texts').toEqual(SIGN_UP_LABELS)
    await shot(page, 'labels-sign-up')
  })

  test('labels are sentence case: sign-in form', async ({ page }) => {
    await mockApi(page, [])
    await page.goto('/login')
    await expect(page.getByLabel('Email address')).toBeVisible()
    expect.soft(await visibleLabels(page.locator('form').first()), 'the sign-in label texts').toEqual(['Email address', 'Password', 'Remember me'])
    await shot(page, 'labels-sign-in')
  })

  const ACCOUNT_FORMS: { name: string; type: string | null; labels: string[] }[] = [
    { name: 'default', type: null, labels: ['Account name', 'Account type', 'Bank', 'Spending wallet', 'Account currency', 'Initial balance', 'Tags (optional)', 'Description (optional)'] },
    { name: 'credit card', type: 'credit', labels: ['Account name', 'Account type', 'Bank', 'Account currency', 'Initial balance', 'Tags (optional)', 'Description (optional)', 'Card network', 'Credit limit', 'Shares credit limit with', 'Due date (day of month)', 'Statement closes (day of month)', 'Days until due date', 'Paid from', 'Overflow to', 'Minimum due rule'] },
    { name: 'loan', type: 'loan', labels: ['Account name', 'Account type', 'Bank', 'Account currency', 'Initial balance', 'Tags (optional)', 'Description (optional)', 'Kind', 'Annual rate (%)', 'Term (months)', 'Payment amount', 'First payment date', 'Amortization', 'Payments already made', 'Paid from'] },
  ]
  for (const form of ACCOUNT_FORMS) {
    test(`labels are sentence case: add account form (${form.name})`, async ({ page }) => {
      await open(page, '/accounts')
      await page.getByRole('button', { name: 'Add account', exact: true }).click()
      const dialog = overlay(page)
      await expect(dialog.getByText('Account name')).toBeVisible()
      if (form.type) await chooseIn(dialog.locator('#account-form-type'), form.type)
      if (form.type === 'credit') await dialog.getByRole('button', { name: 'Show details' }).click()
      expect.soft(await visibleLabels(dialog), `the ${form.name} account form label texts`).toEqual(form.labels)
      const caps = await uppercaseIn(dialog)
      expect.soft(caps.found, 'nothing in the form is uppercase').toEqual([])
      await viewportShot(page, `labels-account-${form.name.replace(/ /g, '-')}`)
    })
  }

  test('labels are sentence case: recurring entry form', async ({ page }) => {
    const dialog = await openRecurringEntry(page)
    expect.soft(await visibleLabels(dialog), 'the recurring entry label texts').toEqual(RECURRING_LABELS)
    await viewportShot(page, 'labels-recurring-entry')
  })

  test('the target date of a wishlist item has its label for a name', async ({ page }) => {
    const form = await openWish(page)
    const date = form.locator('input[type="date"]')
    await expect(date).toHaveAccessibleName('Target date (optional)')
    await form.getByText('Target date (optional)', { exact: true }).click()
    await expect(date).toBeFocused()
  })

  test('counts read as numbers', async ({ page }) => {
    await open(page, '/allocations?tab=recurring', allUpcomingHousehold)
    test.skip(onPhone(page), 'on a phone the counts are words in the picker')
    await expandDue(page)
    const ids = ['due-count', 'due-not-posted-count', 'due-upcoming-count', 'due-subscriptions-count', 'due-installments-count']
    for (const id of ids) {
      const badge = page.getByTestId(id)
      await expect.soft(badge, `${id} is on the page`).toBeVisible()
      expect.soft(['normal', '0px'], `${id} letter-spacing ${await badge.evaluate((e) => getComputedStyle(e).letterSpacing)}`).toContain(await badge.evaluate((e) => getComputedStyle(e).letterSpacing))
      expect.soft(await badge.evaluate((e) => getComputedStyle(e).backgroundColor), `${id} has no fill`).toBe('rgba(0, 0, 0, 0)')
      expect.soft(await badge.evaluate((e) => getComputedStyle(e).fontVariantNumeric), `${id} figures`).toContain('tabular-nums')
      expect.soft(await badge.evaluate((e) => getComputedStyle(e).fontSize), `${id} font-size`).toBe('12px')
      // The chosen tab's count takes the tab's ink: muted text is too faint on the dark pill.
      expect.soft(await badge.evaluate((e) => getComputedStyle(e).color), `${id} colour`).toBe(id === 'due-count' ? INK : MUTED)
    }
    const textWidth = (badge: Locator): Promise<number> =>
      badge.evaluate((e) => {
        const range = document.createRange()
        range.selectNodeContents(e)
        return range.getBoundingClientRect().width
      })
    const two = page.getByTestId('due-upcoming-count')
    await expect.soft(two, 'the upcoming count is 18').toHaveText('18')
    const one = page.getByTestId('due-count')
    await expect.soft(one, 'the due count is one digit').toHaveText('2')
    const ratio = (await textWidth(two)) / (await textWidth(one))
    expect.soft(ratio, `18 is ${ratio.toFixed(2)} times as wide as 2`).toBeGreaterThan(1.8)
    expect.soft(ratio, `18 is ${ratio.toFixed(2)} times as wide as 2`).toBeLessThan(2.2)
    await shot(page, 'counts')
  })

  test('period label is plain', async ({ page }) => {
    await open(page, '/')
    // STU-688: the period's totals moved to the leading panel, headed by the period itself.
    const heading = page.getByTestId('leading-figure').getByRole('heading', { name: /^Month to date$/i })
    await expect.soft(heading, 'one period heading').toHaveCount(1)
    expect.soft(await heading.innerText(), 'the period heading reads Month to date').toBe('Month to date')
    expect.soft(['normal', '0px'], 'heading letter-spacing').toContain(await heading.evaluate((e) => getComputedStyle(e).letterSpacing))
    expect.soft(await heading.evaluate((e) => getComputedStyle(e).textTransform), 'heading text-transform').toBe('none')
    await shot(page, 'period-label')
  })

  const chrome = /•|→| — /
  const chromeSurfaces: { name: string; text: (page: Page) => Promise<string>; anchor: string }[] = [
    { name: 'dashboard', anchor: 'Next 60 days', text: async (p) => (await open(p, '/'), p.locator('main').innerText()) },
    // STU-687: the Date range line lives only inside the open Filters window.
    { name: 'transactions', anchor: 'Date range:', text: async (p) => (await open(p, '/transactions'), await openTransactionFilters(p), `${await p.locator('main').innerText()}\n${await p.getByTestId('transactions-filters').innerText()}`) },
    { name: 'allocations', anchor: 'All recurring entries', text: async (p) => (await open(p, '/allocations?tab=recurring'), p.locator('main').innerText()) },
    { name: 'add transaction dialog', anchor: 'What was it?', text: async (p) => { const dialog = await openAddTransaction(p); await openMore(dialog); return dialog.innerText() } },
    { name: 'recurring entry dialog', anchor: 'Add recurring entry', text: async (p) => (await openRecurringEntry(p)).innerText() },
    {
      // A credit-card account adds the Kind select, whose choices read "Automatic (Utilities to bill)".
      name: 'recurring entry dialog with a credit card selected',
      anchor: 'Automatic (Utilities to bill)',
      text: async (p) => {
        const dialog = await openRecurringEntry(p)
        await chooseAccount(dialog, 'account_id', 'HSBC Red Mastercard')
        await expect(dialog.getByTestId('recurring-kind')).toBeVisible()
        return dialog.innerText()
      },
    },
  ]
  for (const surface of chromeSurfaces) {
    test(`no bullet, arrow or em-dash chrome: ${surface.name}`, async ({ page }) => {
      const text = await surface.text(page)
      expect.soft(text, `${surface.name} text was read`).toContain(surface.anchor)
      expect.soft(text.length, `${surface.name} text is not empty`).toBeGreaterThan(200)
      expect.soft(text.match(chrome)?.[0] ?? null, `${surface.name} has no bullet, arrow or em dash`).toBeNull()
      if (surface.name.includes('dialog')) await viewportShot(page, `chrome-${surface.name.replace(/ /g, '-')}`)
      else await shot(page, `chrome-${surface.name}`)
    })
  }

  test('date facts are preserved and links carry no arrow', async ({ page }) => {
    await open(page, '/transactions')
    const rows = page.locator('[data-transaction-id]')
    expect.soft(await rows.count(), 'the page lists its transactions').toBe(19)
    // STU-996: the table has a date in each row, and a phone's list has it over the rows of its day. Only a heading says Today.
    const dated = await rows.evaluateAll((all) =>
      all.map((row) => ({
        name: row.querySelector('[data-row-title]')?.textContent ?? '',
        // Less the name, which may have a date in it.
        text: (row as HTMLElement).innerText.replace(row.querySelector('[data-row-title]')?.textContent ?? '', ''),
        day: row.closest('section')?.querySelector('h2')?.innerText ?? null,
      })),
    )
    for (const { name, text, day } of dated) {
      expect.soft(text.match(DATE)?.length ?? 0, `"${name}" shows its date once`).toBe(onPhone(page) ? 0 : 1)
      expect.soft(day === null, `"${name}" is under a day on a phone only`).toBe(!onPhone(page))
      if (day !== null) expect.soft(day, `"${name}": its day`).toMatch(/^(Today|Yesterday|[A-Z][a-z]{2} \d{1,2})$/)
      expect.soft(/\b(Today|Yesterday|Tomorrow)\b/i.test(text), `"${name}" has no relative-day label`).toBe(false)
    }
    expect.soft(dated.find(({ name }) => name === 'Puregold weekly groceries'), 'the row dated today').toMatchObject(
      onPhone(page) ? { day: 'Today' } : { text: expect.stringMatching(/^Mar 12\b/) },
    )
    await openTransactionFilters(page)
    const range = page.getByText(/^Date range:/)
    expect.soft((await range.innerText()).replace(/\s+/g, ' '), 'the range keeps both endpoints').toBe('Date range: Mar 1st, 2026 to Mar 31st, 2026')
    await shot(page, 'date-facts')

    await open(page, '/')
    const details = page.getByTestId('next-days-forecast')
    await expect.soft(details, 'the next 60 days have one Forecast link').toHaveCount(1)
    expect.soft((await details.innerText()).trim(), 'the link reads Forecast').toBe('Forecast')
    expect.soft(await details.getAttribute('href'), 'the link goes to the forecast').toBe('/forecast')
    await shot(page, 'details-link')
  })

  test('no tracked-capital utilities remain in source', async ({ page }) => {
    const files: string[] = []
    const walk = (dir: string): void => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name)
        if (entry.isDirectory()) walk(full)
        else if (entry.name.endsWith('.tsx')) files.push(full)
      }
    }
    walk(SRC)
    expect.soft(files.length, 'the source tree was read').toBeGreaterThan(40)
    const found: string[] = []
    for (const file of files) {
      fs.readFileSync(file, 'utf8')
        .split('\n')
        .forEach((line, i) => {
          // "One uppercase letter" is the password rule's wording in SignupForm, not a class.
          if (line.trim() === 'One uppercase letter') return
          if (/(?<![\w-])(uppercase|tracking-wide)(?![\w-])/.test(line)) found.push(`${path.relative(SRC, file)}:${i + 1}`)
        })
    }
    expect.soft(found, 'no uppercase or tracking-wide class token in any .tsx').toEqual([])
    const css = fs.readFileSync(path.join(SRC, 'assets', 'index.css'), 'utf8')
    expect.soft(css.match(/\.(uppercase|tracking-wide)\b/)?.[0] ?? null, 'no shim restyles those utilities in the CSS').toBeNull()
    await open(page, '/transactions')
    await shot(page, 'source-scan')
  })

  test('meta strings use layout', async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== 'phone', 'the 390px layout')
    await open(page, '/allocations?tab=recurring')
    const facts = entryRow(page, 'Netflix Standard').getByTestId('due-facts')
    await expect.soft(facts, 'the line under the name').toBeVisible()
    expect.soft(await facts.innerText(), 'the line has no bullet').not.toContain('•')
    // STU-993: the row says its date and its account. On a phone a bank's logo stands for the account's name, and an account without one is named.
    expect.soft((await facts.innerText()).replace(/\s+/g, ' ').trim(), 'the date and the account make the line').toBe('Apr 9 · HSBC Red Mastercard')
    const boxes = await facts.locator(':scope > :not([aria-hidden])').evaluateAll((els) => els.map((e) => e.getBoundingClientRect()).map((r) => ({ x: r.x, y: r.y, right: r.right, bottom: r.bottom })))
    expect.soft(boxes.length, 'two items: the date and the account').toBe(2)
    // Each fact sits on its own box: a gap of 8px or more beside the one before it, or on the line below it.
    boxes.slice(1).forEach((b, i) => {
      const before = boxes[i]
      const sameLine = b.y < before.bottom
      expect.soft(sameLine ? b.x - before.right : b.y - before.bottom, `fact ${i + 2} is set apart from fact ${i + 1}`).toBeGreaterThanOrEqual(sameLine ? 8 : 0)
    })
    await shot(page, 'meta-layout')
  })

  test('chrome cleanup preserves facts and actions', async ({ page }) => {
    // Allocations: each recurring entry keeps its cadence and settlement, in its details (STU-993).
    await open(page, '/allocations?tab=recurring')
    const entries: [string, string, string][] = [
      ['Netflix Standard', 'Monthly · day 9', 'Scheduled'],
      ['Rent', 'Monthly · day 1', 'Manual'],
      ['PLDT Fibr', 'Monthly · day 6', 'Auto-pay'],
    ]
    const search = page.getByLabel('Search recurring entries')
    for (const [name, repeats, settled] of entries) {
      // A group lists 10 entries a page, so each entry is reached through the page search.
      await search.fill(name)
      const details = await openDetails(entryRow(page, name))
      await expect.soft(details.locator('[data-fact="Repeats"] dd'), `${name} keeps "${repeats}"`).toHaveText(repeats)
      await expect.soft(details.locator('[data-fact="Settled by"] dd'), `${name} keeps "${settled}"`).toHaveText(settled)
      await page.keyboard.press('Escape')
      await expect(details).toBeHidden()
    }
    await search.fill('')
    await expect.soft(page.getByTestId('kind-section-income').getByText('Payroll', { exact: true }), 'an income entry keeps its place under Income').toBeVisible()
    await shot(page, 'facts-allocations')

    // Transactions: a transfer row keeps both accounts and its category (STU-689: not who entered it, on Mara's own accounts); the range keeps both ends.
    await open(page, '/transactions')
    const transfer = await page.locator('[data-transaction-id]', { hasText: 'Move to emergency fund' }).innerText()
    for (const fact of ['BPI Payroll', 'to', 'Metrobank Savings', 'Savings transfer', ...(onPhone(page) ? [] : ['Mar 8'])]) {
      expect.soft(transfer, `the transfer row keeps "${fact}"`).toContain(fact)
    }
    const dinner = await page.locator('[data-transaction-id]', { hasText: 'Dinner, Manam' }).innerText()
    for (const fact of ['HSBC Red Mastercard', 'Dining out', 'Japan trip', ...(onPhone(page) ? [] : ['Mar 7'])]) {
      expect.soft(dinner, `the tagged row keeps "${fact}"`).toContain(fact)
    }
    await shot(page, 'facts-transactions')

    // The row action still opens the action dialog and then the edit form for the same transaction.
    await page.getByText('Grab to Makati').click()
    await expect.soft(overlay(page).getByRole('heading', { name: 'Grab to Makati' }), 'a row opens its details').toBeVisible()
    await overlay(page).getByRole('button', { name: 'Edit transaction' }).click()
    await expect.soft(overlay(page).getByRole('heading', { name: 'Edit entry' }), 'Edit opens the edit form').toBeVisible()
    await expect.soft(overlay(page).getByTestId('transaction-date'), 'the form holds that row date').toHaveValue('2026-03-11')
    expect.soft(await overlay(page).locator('input').evaluateAll((els) => els.map((e) => (e as HTMLInputElement).value)), 'the form holds that row description').toContain('Grab to Makati')
    await viewportShot(page, 'facts-row-action')

    // The Add transaction dialog's recurring-entry choices keep each entry's name, cadence and amount.
    const dialog = await openAddTransaction(page)
    const options = await rowWords(dialog.locator('#transaction-budget-entry'))
    for (const [name, cadence, amount] of [['Rent', 'Monthly', '₱22,000.00'], ['Palengke run', 'Weekly', '₱1,300.00'], ['Yaya salary', 'Twice a month', '₱4,500.00']]) {
      const option = options.find((o) => o.startsWith(name)) ?? ''
      expect.soft(option, `${name}'s choice keeps its cadence and amount`).toContain(`${cadence}, ${amount}`)
    }
    await viewportShot(page, 'facts-add-transaction')

    // The recurring-entry dialog keeps its fields under their sentence-case names.
    const recurring = await openRecurringEntry(page)
    for (const label of ['Name', 'Entry type', 'Account', 'Next occurrence', 'Lead time (days)']) {
      await expect.soft(recurring.locator('label', { hasText: new RegExp(`^${label.replace(/[()]/g, '\\$&')}$`) }), `the dialog has "${label}"`).toHaveCount(1)
    }
    await viewportShot(page, 'facts-recurring')

    // The link in the next 60 days goes to the forecast page.
    await open(page, '/')
    await page.getByTestId('next-days-forecast').click()
    await expect.soft(page, 'its link opens the forecast').toHaveURL(/\/forecast$/)
    await expect.soft(page.getByRole('heading', { level: 1, name: 'Forecast' }), 'the forecast page shows').toBeVisible()
    await shot(page, 'facts-details')
  })

  test('chrome cleanup preserves facts and actions: dashboard', async ({ page }) => {
    // Every dashboard meta line, with the fixture-backed facts it showed at the PR base (c1910fd).
    await open(page, '/')
    const cashflow = page.getByTestId('next-days')
    const snapshot = page.getByTestId('month-end')
    const leading = page.getByTestId('leading-figure')
    const tile = (name: string): Locator => page.getByTestId('quick-balance-tile').filter({ has: page.getByTestId('quick-balance-name').getByText(name, { exact: true }) })
    // STU-997: one list, in the order of its days, with how a payment is settled in its details.
    const wide = page.viewportSize()!.width >= 768
    await page.getByTestId('due-next-more').click()
    const due = (name: string, nth = 0): Locator => page.getByTestId('due-row').filter({ has: page.getByTestId('due-name').getByText(name, { exact: true }) }).nth(nth)
    const soon = (text: string): string[] => (wide ? [text] : [])
    const lines: [string, Locator, string[]][] = [
      ['the forecast it is of', cashflow, ['Next 60 days', 'All cash accounts', 'On track', "Everyday spending isn't included.", 'Scheduled']],
      ['its figures', cashflow, ['Lowest point', '₱71,769.85', 'Mar 13', 'Now', '₱84,250.40', 'On May 10', '₱106,040.10']],
      ['the BPI Payroll quick balance', tile('BPI Payroll'), ['Checking', 'BPI Payroll', '₱84,250.40']],
      ['the HSBC quick balance', tile('HSBC Red Mastercard'), ['Credit', 'HSBC Red Mastercard', 'Owed', '₱18,742.30']],
      ['the GCash quick balance', tile('GCash'), ['E-wallet', 'GCash', '₱3,415.75']],
      // STU-688: the period totals sit under the leading figure as In, Out and Net.
      ['the period totals', leading, ['Current liquidity', '₱348,506.65', 'Net worth', '₱329,764.35', 'Month to date', 'In', '₱33,500.00', 'Out', '₱51,821.20', 'Net', '−₱18,321.20']],
      ['the month end', snapshot, ['Bank and shared accounts now', '₱343,230.90']],
      ['the Emergency fund top-up', due('Emergency fund top-up'), ['Mar 8', '₱10,000.00', 'BPI Payroll', 'Overdue', ...soon('4 days overdue')]],
      ['the first Payroll', due('Payroll'), ['Mar 15', '+₱41,250.00', ...soon('In 3 days')]],
      ['the HMO dependent add-on', due('HMO dependent add-on'), ['Mar 20', '₱1,450.00', 'BPI Payroll', ...soon('In 8 days')]],
      ['the second Payroll', due('Payroll', 1), ['Mar 30', '+₱41,250.00', ...soon('In 18 days')]],
      ['the Rent', due('Rent'), ['Apr 1', '₱22,000.00', 'BPI Payroll', ...soon('In 20 days')]],
      ['the PLDT Fibr', due('PLDT Fibr'), ['Apr 6', '₱1,899.00', 'BPI Payroll', ...soon('Autopay'), ...soon('In 25 days')]],
      ['the HSBC statement', due('HSBC Red Mastercard statement'), ['Apr 9', '₱6,261.75', 'BPI Payroll', ...soon('In 28 days')]],
      ['the Meralco', due('Meralco'), ['Apr 10', '₱4,600.00', 'BPI Payroll', ...soon('In 29 days')]],
    ]
    for (const [what, scope, facts] of lines) {
      for (const fact of facts) await expect.soft(scope, `${what} keeps "${fact}"`).toContainText(fact)
    }
    await expect.soft(leading.getByRole('heading', { name: 'Month to date' }), 'the period heading keeps its period').toHaveText('Month to date')
    await expect.soft(page.getByTestId('due-row'), 'six payables and two payrolls are still listed').toHaveCount(8)
    await shot(page, 'facts-dashboard')
  })
})
