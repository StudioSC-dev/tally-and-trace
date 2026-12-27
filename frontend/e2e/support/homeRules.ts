// STU-997: Home's "Due next" for the test every page takes: its windows, menus and actions, listed by name for the five
// rules, over made-up books of its own.
import type { Locator, Page } from '@playwright/test'
import { avatarButton } from './avatarMenu'
import { homeDue, homeServer } from './homeDue'
import { mockHousehold } from './fixtures/household'
import type { ActionRule, DialogRule, RuleCase } from './pageRules'
import type { PageCase } from './pageStates'
import { entryOf } from './payments'
import { FIELD } from './select'
import { chooseFromRow, openDetails, pressRowAction } from './transactions'

const DAY = '2026-03-10'
const NAMES = ['Rent', 'Internet', 'Water', 'Power', 'Gym', 'School fees']
const CARD = 'HSBC Red Mastercard statement'

/** Six bills and a card, so there is a "more". */
async function openDue(page: Page): Promise<void> {
  await homeServer(page, {
    held: [],
    entries: NAMES.map((name, at) => ({ entry: entryOf(name, 1500 + at, DAY), days: [{ day: DAY }, { day: '2026-04-20' }] })),
    debts: [{ accountId: 15, name: 'HSBC Red Mastercard', source: 'statement', marker: 'card-1', items: [{ due_date: '2026-03-09', amount: 4200 }] }],
  })
  await page.goto('/')
  await page.getByTestId('leading-figure-amount').waitFor()
  await rowOf(page, CARD).waitFor()
  await page.waitForLoadState('networkidle')
}
const rowOf = (page: Page, name: string): Locator => page.getByTestId('due-next').getByTestId('due-row').filter({ has: page.getByTestId('due-name').getByText(name, { exact: true }) })
const moreButton = (page: Page): Locator => page.getByTestId('due-next-more')

const opened = (name: string, show: DialogRule['show'], form?: DialogRule['form']): DialogRule => ({ name, open: openDue, show, panel: (page) => page.getByRole('dialog'), close: (page) => page.keyboard.press('Escape'), form })
const act = (name: string, method: string, path: RegExp, open: ActionRule['open'], sends?: number): ActionRule => ({ name, method, path, sends, open: async (page) => { await openDue(page); return open(page) } })
/** What sends nothing is watched for any request at all. */
const ANY = /\/api\/v1\//

export const HOME_DUE_RULES: RuleCase = {
  name: 'home, due next',
  open: async (page) => {
    await openDue(page)
    await moreButton(page).click()
  },
  dialogs: [
    opened('due details', async (page) => void (await openDetails(rowOf(page, 'Rent')))),
    opened('mark paid', (page) => chooseFromRow(rowOf(page, 'Rent'), 'Change amount or account'), { last: (page) => page.getByTestId('mark-paid-date'), main: (page) => page.getByTestId('mark-paid-submit') }),
    opened('card payment', (page) => pressRowAction(rowOf(page, CARD), 'due-pay'), { last: (page) => page.getByTestId('card-pay-date'), main: (page) => page.getByTestId('card-pay-submit') }),
    opened('change date', (page) => chooseFromRow(rowOf(page, 'Rent'), 'Change date'), { last: (page) => page.getByTestId('force-date-input'), main: (page) => page.getByTestId('force-date-save') }),
    opened('edit the entry', async (page) => (await openDetails(rowOf(page, 'Rent'))).getByRole('button', { name: 'Edit recurring entry', exact: true }).click(), {
      last: (page) => page.getByRole('dialog').locator(`input, ${FIELD}, textarea, .seg`).filter({ visible: true }).last(),
      main: (page) => page.getByRole('dialog').locator('button[type="submit"]'),
    }),
  ],
  menus: [
    { name: 'User menu', button: avatarButton },
    // On a touch screen its choices are in the details.
    ...NAMES.map((name) => ({ name: `More on ${name}`, button: (page: Page) => rowOf(page, name).getByTestId('due-more'), mouseOnly: true })),
  ],
  actions: [
    act('open the rest', 'GET', ANY, async (page) => moreButton(page), 0),
    // Its entry is read for what the row does not know.
    act('open the details', 'GET', ANY, async (page) => rowOf(page, 'Rent').locator('button[data-row-title]'), 1),
    act('mark paid', 'POST', /\/budget-entries\/\d+\/materialize$/, async (page) => {
      await chooseFromRow(rowOf(page, 'Rent'), 'Change amount or account')
      return page.getByTestId('mark-paid-submit')
    }),
    act('pay a card', 'POST', /\/cards\/\d+\/pay/, async (page) => {
      await pressRowAction(rowOf(page, CARD), 'due-pay')
      return page.getByTestId('card-pay-submit')
    }),
    act('change a date', 'PUT', /\/budget-entries\/\d+\//, async (page) => {
      await chooseFromRow(rowOf(page, 'Rent'), 'Change date')
      await page.getByTestId('force-date-input').fill('2026-03-20')
      return page.getByTestId('force-date-save')
    }),
  ],
}

/** The number Home leads with, over every amount in the list, all of it open. Net worth stands beside it (dashboard-leading.spec.ts). */
export const HOME_FULL: PageCase = {
  name: 'home, full',
  open: async (page) => {
    await mockHousehold(page, homeDue)
    await page.goto('/')
    await moreButton(page).click()
    await rowOf(page, 'Household bill').waitFor()
    await page.waitForLoadState('networkidle')
  },
  proof: { empty: () => ({}), loading: () => ({}), error: () => ({}) },
  figures: (page) => ({ leading: page.getByTestId('leading-figure-amount'), others: page.getByTestId('due-amount') }),
}
