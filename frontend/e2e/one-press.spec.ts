// STU-1020: Mark paid in one press with Undo, and a bill on a bank account whose amount varies. The server here is the one
// of the other payment tests (`payServer`): it keeps keys, refuses and undoes as the backend does. Every figure is made up.
import { expect, test } from '@playwright/test'
import type { Locator, Page } from '@playwright/test'
import type { FullBudgetEntry, SharedFullBudgetEntry } from '@tally-trace/shared'
import { chooseAccount } from './support/accountSelect'
import { addButton } from './support/add'
import { entryForm, openMore } from './support/entryForm'
import { acct } from './support/fixtures/household'
import { homeServer } from './support/homeDue'
import { entryOf, heldOf, payServer } from './support/payments'
import type { Books, PayServer } from './support/payments'
import { DUE_URL, editEntry, entryRow, expandDue, filterDue, openDetails, pressRowAction } from './support/transactions'

test.use({ locale: 'en-US' })

const CARD = 15
/** Jun's account, on which the reader is an editor. */
const JOINT = 16
const DOLLARS = acct({ id: 71, name: 'Wise USD', account_type: 'savings', balance: 900, currency: 'USD' })

const form = (page: Page): Locator => page.getByTestId('mark-paid-dialog')
const amount = (page: Page): Locator => page.getByTestId('mark-paid-amount')
const amountLabel = (page: Page): Locator => form(page).locator('label', { hasText: 'Amount' })
const submit = (page: Page): Locator => page.getByTestId('mark-paid-submit')
const postAll = (page: Page): Locator => page.getByTestId('mark-paid-post-all')
const VARIES = "Bills vary: enter this month's amount."
const KEEPS = "Leave blank to keep the pending transaction's amount"

type Places = 'Home' | 'Plans' | 'All recurring entries'
const PLACES: readonly Places[] = ['Home', 'Plans', 'All recurring entries']

/** A bill's row in one of the three places that have Mark paid. */
const rowIn = (page: Page, place: Places, name: string): Locator =>
  place === 'All recurring entries' ? entryRow(page, name) : (place === 'Home' ? page.getByTestId('due-next') : page.getByTestId('due-panel-due')).getByTestId('due-row').filter({ hasText: name })

const serverIn = (page: Page, place: Places, books: Partial<Books>): Promise<PayServer> =>
  (place === 'Home' ? homeServer : payServer)(page, { entries: [], debts: [], held: [], ...books })

async function goTo(page: Page, place: Places): Promise<void> {
  await page.goto(place === 'Home' ? '/' : DUE_URL)
  if (place === 'Plans') {
    await expandDue(page)
    await filterDue(page, 'due')
  }
  await page.waitForLoadState('networkidle')
}
const pay = (page: Page, place: Places, name: string): Promise<void> =>
  pressRowAction(rowIn(page, place, name), place === 'All recurring entries' ? 'entry-mark-paid-button' : 'due-mark-paid')

const bodies = (server: PayServer): Record<string, unknown>[] => server.tries.map((t) => t.body as Record<string, unknown>)
const wire = (day: string): string => `${day}T00:00:00Z`
const factOf = (page: Page, fact: string): Locator => page.getByTestId('due-details').locator(`[data-fact="${fact}"] dd`)
const close = (page: Page): Promise<void> => page.getByTestId('due-details').getByRole('button', { name: 'Close', exact: true }).click()

const POWER = { name: 'Power', amount: 1500, day: '2026-03-10', next: '2026-04-10' }
const bankBill = (over: Partial<FullBudgetEntry> = {}): FullBudgetEntry => entryOf(POWER.name, POWER.amount, POWER.day, { billing_kind: 'bill', ...over })
/** The same bill as an editor of its account has it. */
const joint = (entry: FullBudgetEntry): SharedFullBudgetEntry => ({ ...entry, view: 'shared_full', account_id: JOINT, created_by: 'Jun R.', category_name: null })
const TWO_DAYS = [{ day: POWER.day }, { day: POWER.next }]

// ─── A bill whose amount varies ─────────────────────────────────────────────────────────────────

const recurringForm = (page: Page): Locator => page.getByRole('dialog').filter({ has: page.getByRole('button', { name: 'Update recurring entry' }) })
const bankKind = (page: Page): Locator => page.getByTestId('recurring-bank-kind')
const cardKind = (page: Page): Locator => page.getByTestId('recurring-kind')

test('a bank bill marked as varying', async ({ page }) => {
  const open = entryOf('Water', 700, '2026-03-20')
  const capped = entryOf('Lot rental', 900, '2026-03-21', { end_mode: 'after_occurrences', max_occurrences: 3, occurrences_paid: 0 })
  const stored = entryOf('Gas', 650, '2026-03-22', { billing_kind: 'bill' })
  const onCard = entryOf('Internet', 1500, '2026-03-23', { account_id: CARD, kind: 'bill', billing_kind: 'bill' })
  const server = await payServer(page, { debts: [], held: [], entries: [open, capped, stored, onCard].map((entry) => ({ entry, days: [{ day: entry.next_occurrence.slice(0, 10) }] })) })
  await goTo(page, 'All recurring entries')
  const edit = async (name: string): Promise<void> => {
    await editEntry(page, name)
    await expect(recurringForm(page)).toBeVisible()
  }
  /** Saves, and gives what was sent. */
  const save = async (): Promise<Record<string, unknown>> => {
    const before = server.tries.length
    await recurringForm(page).getByRole('button', { name: 'Update recurring entry' }).click()
    await expect(recurringForm(page)).toHaveCount(0)
    expect(server.tries).toHaveLength(before + 1)
    return bodies(server)[before]
  }
  const says = async (name: string, fact: 'Fixed' | 'Estimate'): Promise<void> => {
    await expect(async () => {
      await openDetails(entryRow(page, name))
      const said = await factOf(page, 'Fixed or estimate').innerText()
      await close(page)
      expect(said).toBe(fact)
    }).toPass()
  }

  // One that was stored so opens so, and saving it untouched says nothing of its kind.
  await says('Gas', 'Estimate')
  await edit('Gas')
  await expect(bankKind(page)).toHaveValue('bill')
  expect(await save()).not.toHaveProperty('billing_kind')

  for (const [name, options, note] of [
    ['Water', ['Subscription', 'Bill (amount varies)', 'Other'], 'A subscription is listed under Subscriptions in Plans; anything else stays in Due and overdue. For a bill that varies, such as electricity, you enter the amount each time you mark it paid.'],
    ['Lot rental', ['Bill (amount varies)', 'Other'], 'For a bill that varies, such as electricity, you enter the amount each time you mark it paid.'],
  ] as const) {
    await says(name, 'Fixed')
    await edit(name)
    await expect(bankKind(page)).toHaveValue('other')
    expect(await bankKind(page).locator('option').allInnerTexts()).toEqual(options)
    await expect(recurringForm(page).getByText(note, { exact: true })).toBeVisible()
    await bankKind(page).selectOption('bill')
    expect(await save(), name).toHaveProperty('billing_kind', 'bill')
    await says(name, 'Estimate')
    await edit(name)
    await expect(bankKind(page)).toHaveValue('bill')

    // To a card, where it is a card's bill, and back.
    await chooseAccount(recurringForm(page), 'account_id', 'HSBC Red Mastercard')
    await expect(bankKind(page)).toHaveCount(0)
    await expect(cardKind(page)).toHaveValue('bill')
    await save()
    await says(name, 'Estimate')
    await edit(name)
    await expect(cardKind(page)).toHaveValue('bill')
    await chooseAccount(recurringForm(page), 'account_id', 'BPI Payroll')
    await expect(bankKind(page)).toHaveValue('bill')
    await save()
    await edit(name)
    await expect(bankKind(page)).toHaveValue('bill')

    await bankKind(page).selectOption('other')
    expect(await save(), name).toHaveProperty('billing_kind', null)
    await says(name, 'Fixed')
  }

  // From a card to a bank account.
  await edit('Internet')
  await expect(cardKind(page)).toHaveValue('bill')
  await chooseAccount(recurringForm(page), 'account_id', 'BPI Payroll')
  await save()
  await says('Internet', 'Estimate')
  await edit('Internet')
  await expect(bankKind(page)).toHaveValue('bill')
  await save()

  // Repeat, in the form for a new entry.
  await addButton(page).click()
  const adding = entryForm(page)
  await adding.locator('#transaction-description').fill('Electricity')
  await chooseAccount(adding, 'account_id', 'BPI Payroll')
  await adding.locator('#transaction-amount').fill('820')
  await openMore(adding)
  await adding.getByTestId('repeat-toggle').check()
  const kind = adding.getByTestId('repeat-bank-kind')
  expect(await kind.locator('option').allInnerTexts()).toEqual(['Subscription', 'Bill (amount varies)', 'Other'])
  await kind.selectOption('bill')
  server.reply = 'refused'
  const before = server.tries.length
  await adding.getByRole('button', { name: 'Save', exact: true }).click()
  await expect.poll(() => server.tries.length).toBe(before + 1)
  expect(bodies(server)[before]).toHaveProperty('repeat.billing_kind', 'bill')
})

test('a varying bill asks for the amount', async ({ page }) => {
  test.setTimeout(180_000)
  const dated = { occurrence_date: wire(POWER.day), transaction_date: wire(POWER.day), confirmed_due_date: POWER.day, confirmed_amount: POWER.amount }

  // Its owner, and an editor of its account, wherever it can be paid. With two dates due there is no paying both at once.
  for (const place of PLACES) {
    for (const [who, entry] of [['its owner', bankBill()], ['an editor', joint(bankBill())]] as const) {
      await test.step(`${place}, ${who}`, async () => {
        const server = await serverIn(page, place, { entries: [{ entry, counts: true, days: [{ day: POWER.day }, { day: '2026-03-12' }, { day: POWER.next }] }] })
        await goTo(page, place)
        await pressRowAction(rowIn(page, place, POWER.name).first(), place === 'All recurring entries' ? 'entry-mark-paid-button' : 'due-mark-paid')
        await expect(amount(page)).toHaveValue('1500')
        await expect(amountLabel(page)).toHaveText('Amount (PHP)')
        await expect(form(page).getByText(VARIES, { exact: true })).toBeVisible()
        await expect(postAll(page)).toHaveCount(0)
        await amount(page).fill('1720.5')
        await submit(page).click()
        await expect(form(page)).toHaveCount(0)
        expect(bodies(server)).toEqual([{ ...dated, amount: 1720.5 }])
      })
    }
  }

  const only = async (books: Partial<Books>): Promise<PayServer> => {
    const server = await serverIn(page, 'All recurring entries', books)
    await goTo(page, 'All recurring entries')
    await pay(page, 'All recurring entries', POWER.name)
    await expect(page.getByTestId('mark-paid-date')).toBeVisible()
    return server
  }
  const error = page.getByTestId('mark-paid-error')

  await test.step('the last payment has its own amount', async () => {
    const server = await only({ entries: [{ entry: bankBill({ end_mode: 'after_occurrences', max_occurrences: 1, final_amount: 1433.21 }), days: [{ day: POWER.day }], last: 1433.21, capped: true }] })
    await expect(amount(page)).toHaveValue('1433.21')
    await submit(page).click()
    await expect(form(page)).toHaveCount(0)
    expect(bodies(server)).toEqual([{ ...dated, confirmed_amount: 1433.21, amount: 1433.21 }])
  })

  const HELD = 9601
  const heldOn = (entry: FullBudgetEntry, over: Parameters<typeof heldOf>[4]): Partial<Books> => ({
    accounts: [DOLLARS],
    entries: [{ entry, days: [{ day: POWER.day, held: HELD }, { day: POWER.next }] }],
    held: [heldOf(HELD, POWER.day, 'Power', 1390, { budget_entry_id: entry.id, ...over })],
  })
  await test.step('a held payment keeps its amount unless one is typed', async () => {
    for (const typed of [null, 1410]) {
      const entry = bankBill()
      const server = await only(heldOn(entry, {}))
      await expect(amount(page)).toHaveValue('')
      await expect(form(page).getByText(KEEPS, { exact: true })).toBeVisible()
      if (typed !== null) await amount(page).fill(String(typed))
      await submit(page).click()
      await expect(form(page)).toHaveCount(0)
      expect(bodies(server)).toHaveLength(1)
      expect(bodies(server)[0].amount).toBe(typed ?? undefined)
      expect(server.recorded).toEqual([{ what: 'Power', amount: typed ?? 1390 }])
    }
  })

  await test.step('a held payment on another account, in another currency than the bill', async () => {
    const server = await only(heldOn(bankBill(), { account_id: DOLLARS.id, amount: 24, currency: 'USD' }))
    await expect(amountLabel(page)).toHaveText('Amount charged (USD)')
    await expect(amount(page)).toHaveValue('')
    await submit(page).click()
    await expect(error).toHaveText('Enter the amount charged in USD')
    expect(server.tries).toHaveLength(0)
    await amount(page).fill('26')
    await submit(page).click()
    await expect(form(page)).toHaveCount(0)
    expect(bodies(server)[0]).toMatchObject({ amount: 26, confirmed_amount: POWER.amount })
  })

  await test.step("a held payment on another account, in the bill's currency and not its account's", async () => {
    const server = await only(heldOn(bankBill({ currency: 'USD', amount: 25 }), { account_id: DOLLARS.id, amount: 24, currency: 'USD' }))
    await expect(amountLabel(page)).toHaveText('Amount (USD)')
    await expect(form(page).getByText(KEEPS, { exact: true })).toBeVisible()
    await submit(page).click()
    await expect(form(page)).toHaveCount(0)
    expect(bodies(server)[0]).not.toHaveProperty('amount')
    expect(server.recorded).toEqual([{ what: 'Power', amount: 24 }])
  })

  await test.step('an account in another currency is asked what it was charged', async () => {
    const server = await only({ accounts: [DOLLARS], entries: [{ entry: bankBill({ currency: 'USD', amount: 25 }), days: TWO_DAYS }] })
    await expect(amountLabel(page)).toHaveText('Amount charged (PHP)')
    await expect(amount(page)).toHaveValue('')
    await submit(page).click()
    await expect(error).toHaveText('Enter the amount charged in PHP')
    await amount(page).fill('1460')
    // Dollars pay it as it is, and what was typed in pesos goes.
    await chooseAccount(form(page), 'mark-paid-pay-from', DOLLARS.name)
    await expect(amountLabel(page)).toHaveText('Amount (USD)')
    await expect(amount(page)).toHaveValue('25')
    await chooseAccount(form(page), 'mark-paid-pay-from', 'BPI Payroll')
    await expect(amount(page)).toHaveValue('')
    await amount(page).fill('1455')
    await submit(page).click()
    await expect(form(page)).toHaveCount(0)
    expect(bodies(server)).toEqual([{ ...dated, confirmed_amount: 25, amount: 1455 }])
  })

  await test.step('the mark says nothing of an income or a transfer', async () => {
    const income = entryOf(POWER.name, POWER.amount, POWER.day, { entry_type: 'income', kind: null, billing_kind: 'bill' })
    await serverIn(page, 'All recurring entries', { entries: [{ entry: income, days: TWO_DAYS }] })
    await goTo(page, 'All recurring entries')
    await pressRowAction(entryRow(page, POWER.name), 'entry-mark-received-button')
    await expect(amountLabel(page)).toHaveText('Amount received (PHP)')
    await expect(form(page).getByText(VARIES)).toHaveCount(0)
    await only({ entries: [{ entry: entryOf(POWER.name, POWER.amount, POWER.day, { transfer_to_account_id: 13, kind: null, billing_kind: 'bill' }), days: TWO_DAYS }] })
    await expect(amount(page)).toHaveCount(0)
  })
})
