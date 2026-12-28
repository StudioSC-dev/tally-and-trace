// STU-818: the account dropdown (pick one). Each row shows the bank logo, the name, a "bank · type" line, the currency
// and a credit card's network logo; rows are grouped by account type under sticky headings and headed by a Recent
// group when the list is long; search matches the name or the bank. On desktop the list is a popup driven from a
// combobox; on a phone it is a modal bottom sheet. It replaces the transaction form's Account and Destination and the
// card payment's Pay from. The API is faked in the browser: the household fixture plus a few accounts with banks.
import AxeBuilder from '@axe-core/playwright'
import { expect, test } from '@playwright/test'
import type { Locator, Page } from '@playwright/test'
import type { Account, CardCreditDetail, CardPaymentInput, TransactionInput } from '@tally-trace/shared'
import { accountListOf, accountTrigger, chooseAccount, openAccountList } from './support/accountSelect'
import { addButton } from './support/add'
import { openPage } from './support/dialogs'
import { acct, household, householdCreateRoutes, mockHousehold } from './support/fixtures/household'
import type { HouseholdData } from './support/fixtures/household'
import { apiRoute, mockApi } from './support/mockApi'
import type { ApiMock } from './support/mockApi'
import { shot } from './support/shot'
import { expandDue } from './support/transactions'
import { descriptionBox } from './support/entryForm'
import { discard } from './support/unsaved'

/** How long the first render may take: the preview server is cold on a spec's first visit. */
const READY_MS = 15_000

const bdoPlatinum = acct({ id: 401, name: 'Platinum', account_type: 'credit', balance: -1200, credit_limit: 50000, bank: 'bdo', card_network: 'visa' })
const bpiPlatinum = acct({ id: 402, name: 'Platinum', account_type: 'credit', balance: -800, credit_limit: 50000, bank: 'bpi', card_network: 'mastercard' })
const pesoSavings = acct({ id: 403, name: 'Peso savings', account_type: 'savings', balance: 5000, bank: 'unionbank' })
const cafeFund = acct({ id: 404, name: 'Café fund', account_type: 'savings', balance: 900 })
const pagibig = acct({ id: 405, name: 'Pag-IBIG loan', account_type: 'loan', balance: -100000, bank: 'landbank' })
const maya = acct({ id: 406, name: 'Maya', account_type: 'e_wallet', balance: 300, bank: 'maya' })
const BANKED: Account[] = [bdoPlatinum, bpiPlatinum, pesoSavings, cafeFund, pagibig, maya]

/** The household's six accounts and six more with banks: twelve options, so the list is long enough for Recent. */
const world: HouseholdData = { ...household, accounts: [...household.accounts, ...BANKED] }
const byId = (id: number): Account => {
  const found = world.accounts.find((a) => a.id === id)
  if (!found) throw new Error(`no account ${id}`)
  return found
}
const CASH = byId(14)
const PAYROLL = byId(11)
const CARD = byId(15)

/** The household card's credit detail with one closed, open statement, so the card payment shows its Pay from. */
const cardCredit: CardCreditDetail = {
  account_id: CARD.id,
  name: CARD.name,
  currency: 'PHP',
  credit: null,
  rule: null,
  statements: [
    {
      close_date: '2026-02-20',
      due_date: '2026-03-13',
      due_overridden: false,
      computed_due_date: '2026-03-13',
      period_start: '2026-01-21',
      usual_start: '2026-01-21',
      usual_close: '2026-02-20',
      close_overridden: false,
      start_overridden: false,
      status: 'open',
      owed: 5000,
      clear_through: 5000,
      outstanding: 5000,
      incomplete: false,
      minimum_due: { amount: 500, remaining: 500, source: 'statement', reason: null, complete: true, assumptions: [], inputs: null },
      unposted_installments: 0,
      unposted_postable: 0,
    },
  ],
  open_cycle: null,
  unposted: null,
}

// ─── Opening the surfaces ───────────────────────────────────────────────────────────────────────

async function openTransactions(page: Page, data: HouseholdData = world): Promise<ApiMock> {
  const api = await mockHousehold(page, data)
  await mockApi(page, [...householdCreateRoutes(data), apiRoute<CardCreditDetail>('GET', `/cards/${CARD.id}/credit`, cardCredit)])
  await page.goto('/transactions')
  await expect(page.getByRole('heading', { level: 1, name: 'Activity' })).toBeVisible({ timeout: READY_MS })
  await page.waitForLoadState('networkidle')
  return api
}

const formOf = (page: Page): Locator => page.locator('form').filter({ has: page.getByRole('button', { name: 'Save', exact: true }) })

async function openForm(page: Page, data: HouseholdData = world): Promise<{ api: ApiMock; form: Locator }> {
  const api = await openTransactions(page, data)
  await addButton(page).click()
  await expect(page.getByRole('heading', { name: 'Add entry' })).toBeVisible()
  return { api, form: formOf(page) }
}

async function openCardPay(page: Page): Promise<Locator> {
  await openTransactions(page)
  await expandDue(page)
  await page.getByTestId('due-pay').first().click()
  const dialog = page.getByTestId('card-pay-dialog')
  await expect(dialog).toBeVisible()
  await expect(accountTrigger(dialog, 'card-pay-from')).toBeVisible()
  return dialog
}

/** Fills the rest of Add transaction, saves it and returns what was sent. */
async function save(form: Locator, api: ApiMock, description: string): Promise<TransactionInput> {
  const before = api.bodies('POST', '/transactions/').length
  await descriptionBox(form).fill(description)
  await form.locator('input[type="number"][placeholder="0.00"]').first().fill('120')
  await form.getByRole('button', { name: 'Save', exact: true }).click()
  await expect.poll(() => api.bodies('POST', '/transactions/').length).toBe(before + 1)
  await expect(form).toBeHidden()
  return api.bodies('POST', '/transactions/')[before] as TransactionInput
}

// ─── Locators ───────────────────────────────────────────────────────────────────────────────────

/** The open list's rows of one type group (never the Recent group's copies). */
const groupRows = (list: Locator): Locator => list.locator('[data-account-group]:not([data-account-group="recent"]) [role="option"]')
const rowOf = (list: Locator, id: number): Locator => groupRows(list).and(list.locator(`[data-account-id="${id}"]`))
const isPhone = (page: Page): boolean => (page.viewportSize()?.width ?? 0) < 640
/** The open popup (desktop) or sheet (phone) of a list. */
const surfaceOf = (list: Locator): Locator => list.locator('xpath=ancestor::*[@data-account-select-popup or @data-account-select-sheet][1]')
const searchOf = (page: Page): Locator => page.getByRole('combobox', { name: 'Search accounts' })
const focusedId = (page: Page): Promise<string> => page.evaluate(() => document.activeElement?.id ?? '')
const focusedIn = (scope: Locator): Promise<boolean> => scope.evaluate((el) => el.contains(document.activeElement))

// ─── AC1, AC2: rows and groups ──────────────────────────────────────────────────────────────────

test.describe('Each row shows the logo, name, bank line, currency and network', () => {
  test('rows: a bank logo, the cash mark or none, the bank and type line, the currency and a card network logo', async ({ page }) => {
    const { form } = await openForm(page)
    const list = await openAccountList(form, 'account_id')
    await expect(list.getByRole('option')).toHaveCount(12)

    const bdo = rowOf(list, bdoPlatinum.id)
    await expect(bdo.locator('img[data-bank="bdo"]')).toHaveCount(1)
    await expect(bdo.locator('[data-account-option-name]')).toHaveText('Platinum')
    await expect(bdo.locator('[data-account-option-detail]')).toHaveText('BDO · Credit card')
    await expect(bdo.locator('[data-account-option-currency]')).toHaveText('PHP')
    await expect(bdo.locator('[data-card-network="visa"]')).toHaveCount(1)
    await expect(bdo).toHaveAccessibleName('Platinum, BDO, credit card, PHP')

    const bpi = rowOf(list, bpiPlatinum.id)
    await expect(bpi.locator('img[data-bank="bpi"]')).toHaveCount(1)
    await expect(bpi.locator('[data-account-option-detail]')).toHaveText('BPI · Credit card')
    await expect(bpi.locator('[data-card-network="mastercard"]')).toHaveCount(1)
    await expect(bpi).toHaveAccessibleName('Platinum, BPI, credit card, PHP')

    const cash = rowOf(list, CASH.id)
    await expect(cash.locator('[data-account-mark="cash"]')).toHaveCount(1)
    await expect(cash.locator('img[data-bank]')).toHaveCount(0)
    await expect(cash.locator('[data-account-option-detail]')).toHaveText('Cash')
    await expect(cash).toHaveAccessibleName('Cash on hand, cash, PHP')

    // No bank: no mark, and the type alone on the second line.
    const plain = rowOf(list, cafeFund.id)
    await expect(plain.locator('[data-account-option-mark] > *')).toHaveCount(0)
    await expect(plain.locator('[data-account-option-detail]')).toHaveText('Savings')
    await expect(plain).toHaveAccessibleName('Café fund, savings, PHP')
    // Only a credit card has a network logo.
    await expect(rowOf(list, pesoSavings.id).locator('[data-card-network]')).toHaveCount(0)
    await shot(page, 'rows')
  })

  test('two Platinum cards at different banks each save their own id', async ({ page }) => {
    for (const card of [bdoPlatinum, bpiPlatinum]) {
      const { api, form } = await openForm(page)
      const bank = card.bank === 'bdo' ? 'BDO' : 'BPI'
      await chooseAccount(form, 'account_id', `Platinum, ${bank}`)
      await expect(accountTrigger(form, 'account_id').locator('[data-account-option-detail]')).toHaveText(`${bank} · Credit card`)
      const sent = await save(form, api, `Platinum ${bank}`)
      expect(sent.account_id, `${bank} Platinum saves its own id`).toBe(card.id)
    }
  })

  test('options with the same name, bank, type and currency get a visible ordinal by id order', async ({ page }) => {
    const twin = acct({ ...bdoPlatinum, id: 407 })
    const { form } = await openForm(page, { ...world, accounts: [...world.accounts, twin] })
    const list = await openAccountList(form, 'account_id')
    await expect(rowOf(list, bdoPlatinum.id)).toHaveAccessibleName('Platinum, BDO, credit card, PHP (1)')
    await expect(rowOf(list, twin.id)).toHaveAccessibleName('Platinum, BDO, credit card, PHP (2)')
    await expect(rowOf(list, bdoPlatinum.id).locator('[data-account-option-detail]')).toHaveText('BDO · Credit card (1)')
    await expect(rowOf(list, twin.id).locator('[data-account-option-detail]')).toHaveText('BDO · Credit card (2)')
    // The BPI card's name differs, so it has no ordinal.
    await expect(rowOf(list, bpiPlatinum.id)).toHaveAccessibleName('Platinum, BPI, credit card, PHP')
  })

  test('the ordinal stays in view when a long bank line is cut short in a narrow row', async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 720 })
    const long = { name: 'Security Platinum', account_type: 'credit', balance: -50, credit_limit: 9000, bank: 'security_bank', card_network: 'visa' } as const
    const first = acct({ id: 408, ...long })
    const second = acct({ id: 409, ...long })
    const { form } = await openForm(page, { ...world, accounts: [...world.accounts, first, second] })
    await chooseAccount(form, 'account_id', 'Security Platinum, Security Bank, credit card, PHP (2)')
    const list = await openAccountList(form, 'account_id')
    /** Where "(n)" is drawn in a second line: inside every box that clips it, or the first box that cuts it off. */
    const ordinalSeen = (detail: Locator, want: string): Promise<string> =>
      detail.evaluate((root, text) => {
        const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
        for (let n = walker.nextNode(); n; n = walker.nextNode()) {
          const at = n.textContent?.indexOf(text) ?? -1
          if (at === -1) continue
          const range = document.createRange()
          range.setStart(n, at)
          range.setEnd(n, at + text.length)
          const r = range.getBoundingClientRect()
          if (r.width === 0) return `${text} has no width`
          for (let el = n.parentElement; el; el = el.parentElement) {
            const cs = getComputedStyle(el)
            if (cs.overflowX === 'visible' && cs.overflowY === 'visible') continue
            const c = el.getBoundingClientRect()
            if (r.left < c.left - 0.5 || r.right > c.right + 0.5 || r.top < c.top - 0.5 || r.bottom > c.bottom + 0.5) {
              return `${text} at ${Math.round(r.left)}–${Math.round(r.right)}px is cut off by ${el.tagName.toLowerCase()} ${el.getAttribute('data-account-option-detail') !== null ? '[data-account-option-detail]' : ''} at ${Math.round(c.left)}–${Math.round(c.right)}px`
            }
          }
          return 'shown'
        }
        return `no ${text}`
      }, want)
    for (const [account, ordinal] of [[first, '(1)'], [second, '(2)']] as const) {
      const row = rowOf(list, account.id)
      await row.scrollIntoViewIfNeeded()
      const detail = row.locator('[data-account-option-detail]')
      // The bank line really is cut short: it is wider than its box.
      expect(await detail.evaluate((el) => el.scrollWidth > el.clientWidth || (el.firstElementChild instanceof HTMLElement && el.firstElementChild.scrollWidth > el.firstElementChild.clientWidth)), 'the bank line is cut short').toBe(true)
      expect(await ordinalSeen(detail, ordinal), `the row's ${ordinal} is drawn in full`).toBe('shown')
    }
    await shot(page, 'ordinal-narrow')
    await page.keyboard.press('Escape')
    const shown = accountTrigger(form, 'account_id').locator('[data-account-option-detail]')
    expect(await ordinalSeen(shown, '(2)'), 'the trigger’s (2) is drawn in full').toBe('shown')
    await expect(accountTrigger(form, 'account_id')).toHaveAccessibleName(/Security Bank · Credit card \(2\)/)
  })

  test('rows are grouped Debit, Credit, E-wallet, Cash, Loan, then Shared, under headings that stay in view', async ({ page }) => {
    const { form } = await openForm(page)
    const list = await openAccountList(form, 'account_id')
    const headings = list.locator('[data-account-group]:not([data-account-group="recent"]) [data-account-group-heading]')
    await expect(headings).toHaveText(['Debit', 'Credit', 'E-wallet', 'Cash', 'Loan', 'Shared', 'Debit'])
    const group = (key: string): Promise<string[]> =>
      list.locator(`[data-account-group="${key}"] > [role="group"] > [role="option"]`).evaluateAll((all) => all.map((o) => o.getAttribute('data-account-id') ?? ''))
    // Sorted by name inside each group.
    expect(await group('debit')).toEqual([PAYROLL, cafeFund, byId(12), pesoSavings].map((a) => String(a.id)))
    expect(await group('credit')).toEqual([CARD, bdoPlatinum, bpiPlatinum].map((a) => String(a.id)))
    expect(await group('e_wallet')).toEqual([byId(13), maya].map((a) => String(a.id)))
    expect(await group('cash')).toEqual([String(CASH.id)])
    expect(await group('loan')).toEqual([String(pagibig.id)])
    expect(await group('shared:debit')).toEqual(['16'])

    // Scrolled to the Debit group's second row: its heading stays pinned at the top of the list, over its rows.
    const debit = list.locator('[data-account-group-heading="debit"]')
    await expect(debit).toHaveCSS('position', 'sticky')
    await list.evaluate((el, id) => {
      if (!(el instanceof HTMLElement)) return
      const row = el.querySelector<HTMLElement>(`[data-account-group="debit"] [data-account-id="${id}"]`)
      if (row) el.scrollTop = row.offsetTop - el.offsetTop
    }, cafeFund.id)
    await expect.poll(() => list.evaluate((el) => el.scrollTop)).toBeGreaterThan(0)
    const listTop = await list.evaluate((el) => el.getBoundingClientRect().top)
    await expect.poll(() => debit.evaluate((el) => Math.round(el.getBoundingClientRect().top))).toBe(Math.round(listTop))
    // The group's first row has scrolled up out of view, under the heading.
    const first = await rowOf(list, PAYROLL.id).evaluate((el) => el.getBoundingClientRect().top)
    expect(first, 'the first Debit row is scrolled past').toBeLessThan(listTop)
    await expect(list.locator('[data-account-group-heading="credit"]')).toHaveCSS('position', 'sticky')
    // The nested Shared group's heading sits under the Shared heading.
    await expect(list.locator('[data-account-group-heading="shared:debit"]')).toHaveClass(/top-8/)
    await shot(page, 'sticky-heading')
  })
})

// ─── AC3: search ────────────────────────────────────────────────────────────────────────────────

test('typing filters by account name or bank name, ignoring case and accents, and says when nothing fits', async ({ page }) => {
  const { form } = await openForm(page)
  const list = await openAccountList(form, 'account_id')
  const search = searchOf(page)
  await expect(search).toBeFocused()
  const shown = (): Promise<string[]> => list.getByRole('option').evaluateAll((all) => all.map((o) => o.getAttribute('data-account-id') ?? ''))

  // A bank's display name, in any case.
  await search.fill('union')
  await expect.poll(shown).toEqual([String(pesoSavings.id)])
  await search.fill('bdo')
  // The BDO card by its bank, and "BDO Joint household" by its name.
  await expect.poll(shown).toEqual([String(bdoPlatinum.id), '16'])
  // Without the accent.
  await search.fill('CAFE')
  await expect.poll(shown).toEqual([String(cafeFund.id)])
  // The Recent group is hidden while searching.
  await expect(list.locator('[data-account-group="recent"]')).toHaveCount(0)

  await search.fill('zzz')
  await expect(list.getByRole('option')).toHaveCount(0)
  await expect(surfaceOf(list).getByText('No matches', { exact: true }).first()).toBeVisible()
  await expect(search).not.toHaveAttribute('aria-activedescendant', /./)
  await shot(page, 'no-matches')
})

// ─── AC4: keyboard and axe (desktop) ────────────────────────────────────────────────────────────

test.describe('The desktop keyboard sequence', () => {
  test.skip(({ viewport }) => (viewport?.width ?? 0) < 640, 'the popup and its keys are the desktop layout')

  test('open, arrows with the active row in view, filtering moves the active row, Enter picks', async ({ page }) => {
    const { form } = await openForm(page)
    const trigger = accountTrigger(form, 'account_id')
    await expect(trigger).toHaveAttribute('aria-haspopup', 'listbox')
    await expect(trigger).toHaveAttribute('aria-expanded', 'false')
    await expect(trigger).not.toHaveAttribute('aria-controls', /./)
    await trigger.focus()
    await page.keyboard.press('Enter')
    const list = await accountListOf(trigger)
    const search = searchOf(page)
    await expect(search).toBeFocused()
    await expect(search).toHaveAttribute('aria-expanded', 'true')
    await expect(search).toHaveAttribute('aria-controls', (await list.getAttribute('id')) ?? 'missing')
    await expect(list).toHaveRole('listbox')

    // No value: the first row is active. Each arrow moves it, and it stays in view.
    const options = list.getByRole('option')
    const ids = await options.evaluateAll((all) => all.map((o) => o.id))
    await expect(search).toHaveAttribute('aria-activedescendant', ids[0])
    await page.keyboard.press('ArrowDown')
    await expect(search).toHaveAttribute('aria-activedescendant', ids[1])
    await page.keyboard.press('ArrowUp')
    await expect(search).toHaveAttribute('aria-activedescendant', ids[0])
    for (let i = 1; i < ids.length; i++) await page.keyboard.press('ArrowDown')
    const last = ids[ids.length - 1]
    await expect(search).toHaveAttribute('aria-activedescendant', last)
    await expect(list.locator(`[id="${last}"]`)).toBeInViewport({ ratio: 1 })
    await expect(list.locator(`[id="${last}"]`)).toHaveClass(/is-active/)

    // Filtering away the active row moves it to the first match; no match clears it.
    await search.fill('maya')
    const mayaRow = list.getByRole('option').first()
    await expect(search).toHaveAttribute('aria-activedescendant', (await mayaRow.getAttribute('id')) ?? 'missing')
    await search.fill('zzz')
    await expect(search).not.toHaveAttribute('aria-activedescendant', /./)
    // Enter with nothing listed picks nothing and keeps the list open.
    await page.keyboard.press('Enter')
    await expect(trigger).toHaveAttribute('aria-expanded', 'true')
    await search.fill('maya')
    await page.keyboard.press('Enter')
    await expect(trigger).toHaveAttribute('aria-expanded', 'false')
    await expect(trigger).toBeFocused()
    await expect(trigger).toHaveAccessibleName('Paid with Maya Maya · E-wallet PHP')
  })

  test('Escape closes without change; Tab and Shift+Tab close without change and move on as if the list were not there', async ({ page }) => {
    const { form } = await openForm(page)
    const trigger = accountTrigger(form, 'account_id')
    await chooseAccount(form, 'account_id', 'GCash')
    const name = 'Paid with GCash E-wallet PHP'
    await expect(trigger).toHaveAccessibleName(name)

    // Where Tab and Shift+Tab go from the closed trigger.
    await trigger.focus()
    await page.keyboard.press('Tab')
    const after = await focusedId(page)
    const afterHtml = await page.evaluate(() => document.activeElement?.outerHTML.slice(0, 120) ?? '')
    await trigger.focus()
    await page.keyboard.press('Shift+Tab')
    const beforeHtml = await page.evaluate(() => document.activeElement?.outerHTML.slice(0, 120) ?? '')

    for (const [key, landing] of [['Escape', null], ['Tab', afterHtml], ['Shift+Tab', beforeHtml]] as const) {
      await trigger.focus()
      await page.keyboard.press('Enter')
      await expect(searchOf(page)).toBeFocused()
      // The active row moves, but nothing is picked.
      await page.keyboard.press('ArrowDown')
      await page.keyboard.press('ArrowDown')
      await page.keyboard.press(key)
      await expect(trigger, `${key} closes the list`).toHaveAttribute('aria-expanded', 'false')
      await expect(page.locator('[data-account-select-popup]')).toHaveCount(0)
      await expect(trigger, `${key} changes nothing`).toHaveAccessibleName(name)
      if (landing === null) await expect(trigger, 'Escape returns focus to the trigger').toBeFocused()
      else expect(await page.evaluate(() => document.activeElement?.outerHTML.slice(0, 120) ?? ''), `${key} moves on`).toBe(landing)
    }
    expect(after, 'Tab left the trigger').not.toBe(await trigger.getAttribute('id'))
    // The form is still open: one Escape closed only the list.
    await expect(page.getByRole('heading', { name: 'Add entry' })).toBeVisible()
  })

  test('axe reports no violations with the list open', async ({ page }) => {
    const { form } = await openForm(page)
    await chooseAccount(form, 'account_id', 'Peso savings')
    const list = await openAccountList(form, 'account_id')
    await expect(list.getByRole('option').first()).toBeVisible()
    const { violations } = await new AxeBuilder({ page }).include('[data-account-select-popup]').include('[data-account-select-trigger]').analyze()
    expect(violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`)).toEqual([])
  })
})

// ─── AC5: inside the card payment dialog and the transaction form ───────────────────────────────

test.describe('Nested in a dialog', () => {
  test('card payment: the list opens over the dialog, one Escape closes only the list, and the draft and the default Pay from survive', async ({ page }) => {
    const dialog = await openCardPay(page)
    const trigger = accountTrigger(dialog, 'card-pay-from')
    // The default payer: the card's own payment account.
    await expect(trigger).toHaveAccessibleName('Pay from BPI Payroll Checking PHP')
    const amount = dialog.locator('input[type="number"]').first()
    await amount.fill('1234.5')

    await trigger.click()
    const list = await accountListOf(trigger)
    // It portals into the dialog's overlay host, so the inert app root behind it never cuts it off.
    await expect(dialog.locator('[data-overlay-host]').locator(isPhone(page) ? '[data-account-select-sheet]' : '[data-account-select-popup]')).toHaveCount(1)
    await expect(list.getByRole('option').first()).toBeVisible()
    await expect(searchOf(page)).toBeFocused()
    await shot(page, 'card-pay-open')
    await page.keyboard.press('Escape')
    await expect(trigger).toHaveAttribute('aria-expanded', 'false')
    await expect(dialog, 'one Escape closes only the list').toBeVisible()
    await expect(trigger).toBeFocused()
    await expect(amount).toHaveValue('1234.5')
    await expect(trigger).toHaveAccessibleName('Pay from BPI Payroll Checking PHP')

    // A pick changes the payer and keeps the draft; the next Escape closes the dialog, once it has asked.
    await chooseAccount(dialog, 'card-pay-from', 'GCash')
    await expect(trigger).toHaveAccessibleName('Pay from GCash E-wallet PHP')
    await expect(amount).toHaveValue('1234.5')
    await page.keyboard.press('Escape')
    await discard(page)
    await expect(dialog).toBeHidden()
  })

  test('card payment: Pay from offers exactly the card’s payers, and the payment saves the payer picked', async ({ page }) => {
    const dialog = await openCardPay(page)
    // The payment's answer: the household's created transaction stands in for the transfer into the card.
    const created = householdCreateRoutes(world).find((r) => r.method === 'POST' && r.path === '/transactions/')
    if (!created) throw new Error('no created transaction route')
    const api = await mockApi(page, [{ ...created, path: `/cards/${CARD.id}/payments` }])
    const trigger = accountTrigger(dialog, 'card-pay-from')
    await trigger.click()
    const list = await accountListOf(trigger)
    await expect(list.getByRole('option').first()).toBeVisible()
    const offered = await list.getByRole('option').evaluateAll((all) => all.map((o) => Number(o.getAttribute('data-account-id'))))
    // The base's payer set (`cardPayers` in @tally-trace/shared, which e2e cannot import at run time): every account the
    // user can add to, active, not a credit card or a loan and not the card. Left out: the card (15), the two
    // Platinum cards (401, 402) and the loan (405).
    const expected = [PAYROLL.id, 12, 13, CASH.id, 16, pesoSavings.id, cafeFund.id, maya.id]
    expect([...new Set(offered)].sort((a, b) => a - b), 'Pay from offers the base payer set, each once').toEqual([...expected].sort((a, b) => a - b))
    expect(offered, 'no payer is listed twice').toHaveLength(expected.length)
    await page.keyboard.press('Escape')
    await expect(trigger).toHaveAccessibleName(/^Pay from BPI Payroll/)

    // A payer other than the default one is the one the payment is sent from.
    expect(pesoSavings.id, 'the pick is not the default payer').not.toBe(PAYROLL.id)
    await chooseAccount(dialog, 'card-pay-from', 'Peso savings')
    await expect(trigger).toHaveAccessibleName(/^Pay from Peso savings/)
    await dialog.getByTestId('card-pay-submit').click()
    await expect.poll(() => api.bodies('POST', `/cards/${CARD.id}/payments`).length).toBe(1)
    const sent = api.bodies('POST', `/cards/${CARD.id}/payments`)[0] as CardPaymentInput
    expect(sent.from_account_id, 'the payment is from the payer picked').toBe(pesoSavings.id)
  })

  test('card payment on desktop: Tab from the search box closes the list and moves on inside the dialog', async ({ page }) => {
    test.skip(isPhone(page), 'the phone sheet owns Tab; covered below')
    const dialog = await openCardPay(page)
    const trigger = accountTrigger(dialog, 'card-pay-from')
    await trigger.focus()
    await page.keyboard.press('Tab')
    const next = await page.evaluate(() => document.activeElement?.outerHTML.slice(0, 120) ?? '')
    await trigger.click()
    await expect(searchOf(page)).toBeFocused()
    await page.keyboard.press('Tab')
    await expect(trigger).toHaveAttribute('aria-expanded', 'false')
    expect(await page.evaluate(() => document.activeElement?.outerHTML.slice(0, 120) ?? '')).toBe(next)
    expect(await focusedIn(dialog), 'focus stays in the dialog').toBe(true)
  })

  test('on a phone the sheet owns Tab and the dialog behind it is inert until it closes', async ({ page }) => {
    test.skip(!isPhone(page), 'the bottom sheet is the phone layout')
    const dialog = await openCardPay(page)
    const trigger = accountTrigger(dialog, 'card-pay-from')
    const amount = dialog.locator('input[type="number"]').first()
    await amount.fill('99')
    await trigger.click()
    const sheet = page.getByRole('dialog', { name: 'Pay from' })
    await expect(sheet).toHaveAttribute('aria-modal', 'true')
    await expect(searchOf(page)).toBeFocused()
    const inert = (l: Locator): Promise<boolean> => l.evaluate((el) => el.closest('[inert]') !== null)
    expect(await inert(dialog.getByTestId('card-pay-submit')), 'the dialog behind the sheet is inert').toBe(true)
    expect(await inert(searchOf(page)), 'the sheet is not').toBe(false)
    for (let i = 0; i < 6; i++) {
      await page.keyboard.press(i % 2 === 0 ? 'Tab' : 'Shift+Tab')
      await page.keyboard.press('Tab')
      expect(await focusedIn(sheet), 'Tab stays in the sheet').toBe(true)
    }
    await sheet.getByRole('button', { name: 'Done', exact: true }).click()
    await expect(sheet).toHaveCount(0)
    await expect(trigger).toBeFocused()
    expect(await inert(dialog.getByTestId('card-pay-submit')), 'inert is lifted').toBe(false)
    await expect(amount).toHaveValue('99')
    await expect(trigger).toHaveAccessibleName(/^Pay from BPI Payroll/)
    // The dialog's own Tab trap is back.
    await dialog.getByRole('button', { name: 'Cancel', exact: true }).focus()
    await page.keyboard.press('Tab')
    expect(await focusedIn(dialog)).toBe(true)
    // Escape on the sheet closes only the sheet.
    await trigger.click()
    await expect(sheet).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(sheet).toHaveCount(0)
    await expect(dialog).toBeVisible()
    await expect(trigger).toBeFocused()
  })

  test('transaction form: the list opens over the form, Escape closes only the list, and the draft survives', async ({ page }) => {
    const { form } = await openForm(page)
    await descriptionBox(form).fill('Draft survives')
    const trigger = accountTrigger(form, 'account_id')
    await trigger.click()
    const list = await accountListOf(trigger)
    await expect(page.locator('[data-overlay-host]').locator(isPhone(page) ? '[data-account-select-sheet]' : '[data-account-select-popup]')).toHaveCount(1)
    await expect(list.getByRole('option').first()).toBeVisible()
    if (isPhone(page)) {
      const sheet = page.getByRole('dialog', { name: 'Paid with' })
      await expect(sheet).toBeVisible()
      expect(await form.evaluate((el) => el.closest('[inert]') !== null), 'the form behind the sheet is inert').toBe(true)
      await page.keyboard.press('Shift+Tab')
      expect(await focusedIn(sheet)).toBe(true)
    } else {
      // The popup sits over the form, below the trigger.
      const t = await trigger.boundingBox()
      const p = await surfaceOf(list).boundingBox()
      expect(t && p && p.y >= t.y + t.height, 'the popup opens under the trigger').toBe(true)
    }
    await shot(page, 'form-open')
    await page.keyboard.press('Escape')
    await expect(trigger).toHaveAttribute('aria-expanded', 'false')
    await expect(trigger).toBeFocused()
    await expect(page.getByRole('heading', { name: 'Add entry' })).toBeVisible()
    await expect(descriptionBox(form)).toHaveValue('Draft survives')
    expect(await form.evaluate((el) => el.closest('[inert]') !== null), 'inert is lifted').toBe(false)
  })
})

// ─── AC6, AC7: the trigger, the popup and the phone sheet ───────────────────────────────────────

test('the closed trigger is an underlined field showing the logo, name, bank line and currency; the list has the overlay shadow and the radius', async ({ page }) => {
  const { form } = await openForm(page)
  await chooseAccount(form, 'account_id', 'Platinum, BDO')
  const trigger = accountTrigger(form, 'account_id')
  await expect(trigger.locator('img[data-bank="bdo"]')).toBeVisible()
  await expect(trigger.locator('[data-account-option-name]')).toHaveText('Platinum')
  await expect(trigger.locator('[data-account-option-detail]')).toHaveText('BDO · Credit card')
  await expect(trigger.locator('[data-account-option-currency]')).toHaveText('PHP')
  await expect(trigger.locator('[data-card-network="visa"]')).toBeVisible()
  // An underline and no box.
  const box = await trigger.evaluate((el) => {
    const s = getComputedStyle(el)
    return { top: s.borderTopWidth, left: s.borderLeftWidth, right: s.borderRightWidth, bottom: s.borderBottomWidth, radius: s.borderTopLeftRadius, bg: s.backgroundColor }
  })
  expect(box).toEqual({ top: '0px', left: '0px', right: '0px', bottom: '1px', radius: '0px', bg: 'rgba(0, 0, 0, 0)' })
  await shot(page, 'trigger')

  if (isPhone(page)) return
  await trigger.click()
  const popup = page.locator('[data-account-select-popup]')
  const panel = page.locator('.fixed.inset-0.overflow-y-auto.bg-scrim\\/60 > .min-h-full > *').last()
  // Tailwind's shadow utility puts empty ring layers before the shadow itself; they draw nothing.
  const style = (l: Locator) =>
    l.evaluate((el) => ({
      shadow: getComputedStyle(el).boxShadow.replace(/rgba\(0, 0, 0, 0\) 0px 0px 0px 0px, /g, ''),
      radius: getComputedStyle(el).borderTopLeftRadius,
    }))
  const [p, d] = [await style(popup), await style(panel)]
  expect(p.shadow, 'the overlay shadow, as the dialog has').toBe(d.shadow)
  // The form's panel is at the window's edge, where it has no corners to round (STU-996).
  expect(p.radius, 'the radius of what opens over the page').toBe('12px')
  expect(p.shadow).not.toBe('none')
})

test('the trigger says what it opens and controls it: the listbox popup on desktop, the sheet dialog on a phone', async ({ page }) => {
  const phone = isPhone(page)
  const { form } = await openForm(page)
  const trigger = accountTrigger(form, 'account_id')
  await expect(trigger, 'closed, it says what opens').toHaveAttribute('aria-haspopup', phone ? 'dialog' : 'listbox')
  await expect(trigger).not.toHaveAttribute('aria-controls', /./)
  await trigger.click()
  await expect(trigger).toHaveAttribute('aria-expanded', 'true')
  await expect(trigger).toHaveAttribute('aria-haspopup', phone ? 'dialog' : 'listbox')
  const controls = await trigger.getAttribute('aria-controls')
  expect(controls, 'the open trigger names what it controls').toBeTruthy()
  const controlled = page.locator(`[id="${controls}"]`)
  const listbox = page.getByRole('listbox', { name: 'Paid with', exact: true })
  if (phone) {
    // The sheet: a modal dialog named for the field, holding the list.
    await expect(controlled).toHaveRole('dialog')
    await expect(controlled).toHaveAttribute('aria-modal', 'true')
    await expect(controlled).toHaveAccessibleName('Paid with')
    await expect(controlled.getByRole('listbox', { name: 'Paid with', exact: true })).toHaveCount(1)
  } else {
    await expect(controlled).toHaveRole('listbox')
    await expect(controlled).toHaveAccessibleName('Paid with')
  }
  // Either way the search box drives the listbox.
  await expect(searchOf(page)).toHaveAttribute('aria-controls', (await listbox.getAttribute('id')) ?? 'missing')
  await page.keyboard.press('Escape')
  await expect(trigger).not.toHaveAttribute('aria-controls', /./)
  await expect(trigger).toHaveAttribute('aria-haspopup', phone ? 'dialog' : 'listbox')
})

test('at 390 px on a touch device the list is a bottom sheet whose trigger, rows and Done are at least 44 px', async ({ page }) => {
  test.skip(!isPhone(page), 'the phone layout')
  const { form } = await openForm(page)
  const trigger = accountTrigger(form, 'account_id')
  // A browser can give a side of 44 px as 43.99997.
  const hundredths = (px: number) => Math.round(px * 100) / 100
  const big = async (l: Locator, what: string) => {
    const b = await l.boundingBox()
    expect(b && hundredths(b.width) >= 44 && hundredths(b.height) >= 44, `${what} is at least 44 px each way (${JSON.stringify(b)})`).toBe(true)
  }
  await big(trigger, 'the trigger')
  await trigger.click()
  const sheet = page.getByRole('dialog', { name: 'Paid with' })
  await expect(sheet).toHaveAttribute('aria-modal', 'true')
  // At the bottom of the viewport.
  const s = await sheet.boundingBox()
  expect(s && Math.round(s.y + s.height), 'the sheet sits on the bottom edge').toBe(844)
  for (const row of await sheet.getByRole('option').all()) {
    await row.scrollIntoViewIfNeeded()
    await big(row, `row ${await row.getAttribute('aria-label')}`)
  }
  await big(sheet.getByRole('button', { name: 'Done', exact: true }), 'Done')
  await shot(page, 'sheet')
  // A pick closes the sheet.
  await sheet.getByRole('option', { name: /^Maya,/ }).last().click()
  await expect(sheet).toHaveCount(0)
  await expect(trigger).toHaveAccessibleName('Paid with Maya Maya · E-wallet PHP')
})

// ─── AC8: saved values and validation ───────────────────────────────────────────────────────────

test.describe('The transaction form keeps its values and validation', () => {
  test('Account: an error with focus and describe, cleared by a valid pick, and the same value saved', async ({ page }) => {
    const { api, form } = await openForm(page)
    const trigger = accountTrigger(form, 'account_id')
    await descriptionBox(form).fill('No account yet')
    await form.locator('input[type="number"][placeholder="0.00"]').first().fill('50')
    await form.getByRole('button', { name: 'Save', exact: true }).click()
    const error = form.getByText('Please select an account for this transaction.')
    await expect(error).toBeVisible()
    await expect(trigger).toBeFocused()
    await expect(trigger).toHaveAttribute('aria-invalid', 'true')
    const errorId = await error.getAttribute('id')
    await expect(trigger).toHaveAttribute('aria-describedby', errorId ?? 'missing')
    expect(api.count('POST', '/transactions/')).toBe(0)
    await chooseAccount(form, 'account_id', 'Peso savings')
    await expect(error).toHaveCount(0)
    await expect(trigger).not.toHaveAttribute('aria-invalid', /./)
    const sent = await save(form, api, 'Account saved')
    expect(sent.account_id).toBe(pesoSavings.id)
  })

  test('Destination: no account equal to the source, can be cleared, keeps its error, and saves both ids', async ({ page }) => {
    const { api, form } = await openForm(page)
    await form.getByRole('button', { name: 'Transfer', exact: true }).click()
    await chooseAccount(form, 'account_id', 'BPI Payroll')
    const destination = accountTrigger(form, 'transfer_to_account_id')
    const list = await openAccountList(form, 'transfer_to_account_id')
    await expect(list.locator(`[data-account-id="${PAYROLL.id}"]`), 'the source is not offered').toHaveCount(0)
    await page.keyboard.press('Escape')

    // Saved with no destination: the error, focus and describe; a pick clears it.
    await descriptionBox(form).fill('Transfer')
    for (const input of await form.locator('input[data-field="amount"]:visible, input[data-field="projected_amount"]:visible').all()) await input.fill('500')
    await form.getByRole('button', { name: 'Save', exact: true }).click()
    const error = form.getByText('Please select a destination account for this transfer.')
    await expect(error).toBeVisible()
    await expect(destination).toBeFocused()
    await expect(destination).toHaveAttribute('aria-describedby', (await error.getAttribute('id')) ?? 'missing')
    await chooseAccount(form, 'transfer_to_account_id', 'Maya')
    await expect(error).toHaveCount(0)
    await expect(destination).toHaveAccessibleName('To Maya Maya · E-wallet PHP')

    // Picking the chosen account again clears it.
    await chooseAccount(form, 'transfer_to_account_id', 'Maya')
    await expect(destination).toHaveAccessibleName('To Choose an account')
    await chooseAccount(form, 'transfer_to_account_id', 'Peso savings')
    const sent = await save(form, api, 'Transfer saved')
    expect([sent.account_id, sent.transfer_to_account_id]).toEqual([PAYROLL.id, pesoSavings.id])
  })

  test('Destination keeps its empty text when the source is the only account', async ({ page }) => {
    const only: HouseholdData = { ...household, accounts: household.accounts.map((a) => (a.id === PAYROLL.id ? a : { ...a, permissions: { ...a.permissions, can_add_transactions: false } })) }
    const { form } = await openForm(page, only)
    await form.getByRole('button', { name: 'Transfer', exact: true }).click()
    await chooseAccount(form, 'account_id', 'BPI Payroll')
    const list = await openAccountList(form, 'transfer_to_account_id')
    await expect(list.getByRole('option')).toHaveCount(0)
    await expect(surfaceOf(list).getByText('Select a different source account to see destinations.')).toBeVisible()
  })
})

// ─── AC9: the Recent group ──────────────────────────────────────────────────────────────────────

test.describe('The Recent group', () => {
  const recentIds = async (list: Locator): Promise<number[]> =>
    (await list.locator('[data-account-group="recent"] [role="option"]').evaluateAll((all) => all.map((o) => o.getAttribute('data-account-id') ?? ''))).map(Number)

  test('selected, then recents, then the eligible pinned main account; recents are written only after a save', async ({ page }) => {
    const pinned: HouseholdData = { ...world, user: { ...world.user, main_account_id: maya.id } }
    const { api, form } = await openForm(page, pinned)
    let list = await openAccountList(form, 'account_id')
    await expect(list.locator('[data-account-group-heading="recent"]')).toHaveText('Recent')
    // Nothing picked or saved yet: the pin alone.
    expect(await recentIds(list)).toEqual([maya.id])
    // A pick is selected but not yet recent; a search hides the group.
    await chooseAccount(form, 'account_id', 'Peso savings')
    list = await openAccountList(form, 'account_id')
    expect(await recentIds(list)).toEqual([pesoSavings.id, maya.id])
    await searchOf(page).fill('a')
    await expect(list.locator('[data-account-group="recent"]')).toHaveCount(0)
    await page.keyboard.press('Escape')
    // Closing the form without a save writes no recent.
    await page.getByRole('button', { name: 'Close', exact: true }).click()
    await discard(page)
    await addButton(page).click()
    list = await openAccountList(formOf(page), 'account_id')
    expect(await recentIds(list)).toEqual([maya.id])
    await page.keyboard.press('Escape')

    // After a save it is recent, for this user only.
    await chooseAccount(formOf(page), 'account_id', 'Platinum, BPI')
    await save(formOf(page), api, 'Recent')
    const stored = await page.evaluate((id) => window.localStorage.getItem(`tt:recent:${id}:account`), pinned.user.id)
    expect(JSON.parse(stored ?? '[]')).toEqual([bpiPlatinum.id])
    await addButton(page).click()
    list = await openAccountList(formOf(page), 'account_id')
    expect(await recentIds(list)).toEqual([bpiPlatinum.id, maya.id])
  })

  test('an ineligible pin is left out, another user’s recents are not shown, and a short list has no Recent group', async ({ page }) => {
    // The pin is an account the user cannot add transactions to.
    const data: HouseholdData = {
      ...world,
      user: { ...world.user, main_account_id: pagibig.id },
      accounts: world.accounts.map((a) => (a.id === pagibig.id ? { ...a, permissions: { ...a.permissions, can_add_transactions: false } } : a)),
    }
    await page.addInitScript(
      ({ other, mine }: { other: string; mine: string }) => {
        window.localStorage.setItem(other, JSON.stringify([401]))
        window.localStorage.setItem(mine, JSON.stringify([406]))
      },
      { other: `tt:recent:${data.user.id + 1}:account`, mine: `tt:recent:${data.user.id}:account` },
    )
    const { form } = await openForm(page, data)
    const list = await openAccountList(form, 'account_id')
    expect(await recentIds(list), 'my recent only, and no ineligible pin').toEqual([maya.id])
    await expect(list.locator(`[data-account-id="${pagibig.id}"]`)).toHaveCount(0)
  })

  test('with the Recent group listed, exactly one option is selected and no two options share a name', async ({ page }) => {
    const pinned: HouseholdData = { ...world, user: { ...world.user, main_account_id: maya.id } }
    const { form } = await openForm(page, pinned)
    await chooseAccount(form, 'account_id', 'Peso savings')
    const list = await openAccountList(form, 'account_id')
    // D4 is unchanged: the pick heads Recent, then the pin, and the groups follow in their order.
    expect(await recentIds(list)).toEqual([pesoSavings.id, maya.id])
    await expect(list.locator('[data-account-group-heading]')).toHaveText(['Recent', 'Debit', 'Credit', 'E-wallet', 'Cash', 'Loan', 'Shared', 'Debit'])
    // Every option as assistive tech reads it: its accessible name and whether it is selected.
    const read = (await list.ariaSnapshot())
      .split('\n')
      .map((line) => /^\s*- option "(.*)"( \[selected\])?/.exec(line))
      .filter((m): m is RegExpExecArray => m !== null)
      .map((m) => ({ name: m[1], selected: m[2] !== undefined }))
    expect(read, 'twelve accounts and two Recent copies').toHaveLength(14)
    expect(read.filter((o) => o.selected), 'exactly one option is selected').toHaveLength(1)
    const names = read.map((o) => o.name)
    expect(names.filter((n, i) => names.indexOf(n) !== i), 'no two options share a name').toEqual([])
    await expect(list.locator('[role="option"][aria-selected="true"]')).toHaveCount(1)
    // The selected option is the account's row in its type group.
    await expect(rowOf(list, pesoSavings.id)).toHaveAttribute('aria-selected', 'true')
  })

  test('reopened with an account late in the list, its Recent copy is active, Recent is in view and ArrowDown reaches the next shortcut', async ({ page }) => {
    const pinned: HouseholdData = { ...world, user: { ...world.user, main_account_id: maya.id } }
    const { form } = await openForm(page, pinned)
    // The shared account is the last row of the list.
    const late = byId(16)
    await chooseAccount(form, 'account_id', late.name)
    const list = await openAccountList(form, 'account_id')
    expect(await recentIds(list)).toEqual([late.id, maya.id])
    const recentRow = (id: number): Locator => list.locator(`[data-account-group="recent"] [role="option"][data-account-id="${id}"]`)
    const activeId = (): Promise<string | null> => searchOf(page).getAttribute('aria-activedescendant')
    // The selection stays on the account's row in its group.
    await expect(rowOf(list, late.id)).toHaveAttribute('aria-selected', 'true')
    await expect(recentRow(late.id)).toHaveAttribute('aria-selected', 'false')
    await expect(list.locator('[role="option"][aria-selected="true"]')).toHaveCount(1)
    // Active on open: the chosen account's Recent copy, with the Recent group in view.
    expect.soft(await activeId(), 'the Recent copy is active on open').toBe(await recentRow(late.id).getAttribute('id'))
    await expect.soft(list.locator('[data-account-group-heading="recent"]'), 'the Recent heading is in view').toBeInViewport()
    await expect.soft(recentRow(late.id), 'the Recent copy is in view').toBeInViewport()
    // ArrowDown moves to the next Recent shortcut, the pin.
    await page.keyboard.press('ArrowDown')
    expect.soft(await activeId(), 'ArrowDown reaches the next Recent row').toBe(await recentRow(maya.id).getAttribute('id'))
    await expect.soft(recentRow(maya.id), 'the next Recent row is in view').toBeInViewport()
  })

  test('eight options or fewer show no Recent group', async ({ page }) => {
    const { form } = await openForm(page, { ...household, user: { ...household.user, main_account_id: PAYROLL.id } })
    const list = await openAccountList(form, 'account_id')
    await expect(list.getByRole('option')).toHaveCount(6)
    await expect(list.locator('[data-account-group="recent"]')).toHaveCount(0)
  })
})

// ─── STU-1033: no room is kept for a logo that isn't there ──────────────────────────────────────

/** How far the first words of a closed field start from its left edge. */
const wordsAt = (trigger: Locator): Promise<number> =>
  trigger.evaluate((field) => {
    const walker = document.createTreeWalker(field, NodeFilter.SHOW_TEXT)
    let text = walker.nextNode()
    while (text && text.textContent?.trim() === '') text = walker.nextNode()
    const range = document.createRange()
    range.selectNodeContents(text!)
    return Math.round(range.getBoundingClientRect().x - field.getBoundingClientRect().x)
  })

/** Whether nothing of a closed field's words is cut off. */
const whole = (trigger: Locator, words: string): Promise<boolean> =>
  trigger.getByText(words, { exact: true }).evaluate((el) => el.scrollWidth <= el.clientWidth)

/** In an open list, the names of each group start in one place. */
async function inLine(trigger: Locator): Promise<void> {
  const list = await accountListOf(trigger)
  const groups = await list.locator('[data-account-group]').evaluateAll((all) =>
    all.map((group) => [...new Set([...group.querySelectorAll('[data-account-option-name]')].map((name) => Math.round(name.getBoundingClientRect().x)))]),
  )
  expect(groups.length).toBeGreaterThan(1)
  for (const places of groups) expect(places.length).toBeLessThanOrEqual(1)
}

/** Ticks accounts in a list of several, then closes it. */
async function tick(trigger: Locator, ids: number[]): Promise<void> {
  await trigger.click()
  const list = await accountListOf(trigger)
  for (const id of ids) await list.locator(`[data-account-option][data-account-id="${id}"] [data-account-check]`).first().check()
  await trigger.page().keyboard.press('Escape')
  await expect(trigger).toHaveAttribute('aria-expanded', 'false')
}

const noBank = [cafeFund.id, byId(12).id]

test('no gap without a logo', async ({ page }) => {
  await openPage(page, '/allocations', 'Plans', world)
  const filter = page.getByTestId('recurring-account')
  await expect(filter).toContainText('All accounts')
  expect(await wordsAt(filter), 'a leading choice').toBe(0)
  await filter.click()
  await inLine(filter)
  await page.keyboard.press('Escape')

  await openPage(page, '/allocations?tab=budgets', 'Plans', world)
  await page.getByRole('button', { name: 'Add budget', exact: true }).click()
  const budget = page.getByRole('dialog', { name: 'Create budget' })
  const several = accountTrigger(budget, 'budget_account_ids')
  await expect(several).toContainText('All accounts')
  expect(await wordsAt(several), 'all of a list of several').toBe(0)
  await tick(several, noBank)
  await expect(several).toContainText('2 accounts')
  expect(await wordsAt(several), 'several with no logo').toBe(0)

  await openPage(page, '/allocations?tab=savings', 'Plans', world)
  await page.getByRole('button', { name: 'Add savings goal', exact: true }).click()
  const goal = page.getByRole('dialog', { name: 'Create savings goal' })
  const one = accountTrigger(goal, 'account_id')
  await expect(one).toContainText('Select account')
  expect(await wordsAt(one), 'nothing chosen').toBe(0)
  await chooseAccount(goal, 'account_id', cafeFund.name)
  expect(await wordsAt(one), 'an account with no logo').toBe(0)
  await chooseAccount(goal, 'account_id', 'Platinum, BDO')
  await expect(one.locator('img[data-bank="bdo"]')).toBeVisible()
  expect(await wordsAt(one), 'a logo keeps its room: 44 and the space after it').toBe(56)
  expect(await one.locator('img[data-bank="bdo"]').evaluate((img) => Math.round(img.closest('[data-account-option-mark]')!.getBoundingClientRect().x - img.closest('button')!.getBoundingClientRect().x))).toBe(0)

  await openPage(page, '/settings', 'Settings', { ...world, user: { ...world.user, main_account_id: 999 } })
  const stored = page.getByTestId('main-account')
  await expect(stored).toContainText('Unavailable account')
  expect(await wordsAt(stored), 'a stored name').toBe(0)
})

test('all accounts is whole', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 800 })
  await openPage(page, '/allocations', 'Plans', world)
  const filter = page.getByTestId('recurring-account')
  await expect(filter).toContainText('All accounts')
  await page.evaluate(() => document.fonts.ready)
  expect(await whole(filter, 'All accounts')).toBe(true)
  await openPage(page, '/allocations?tab=budgets', 'Plans', world)
  await page.getByRole('button', { name: 'Add budget', exact: true }).click()
  const several = accountTrigger(page.getByRole('dialog', { name: 'Create budget' }), 'budget_account_ids')
  expect(await whole(several, 'All accounts')).toBe(true)
})
