// STU-1020: Mark paid in one press with Undo, and a bill on a bank account whose amount varies. The server here is the one
// of the other payment tests (`payServer`): it keeps keys, refuses and undoes as the backend does. Every figure is made up.
import { expect, test } from '@playwright/test'
import type { Locator, Page, Route } from '@playwright/test'
import type { FullBudgetEntry, SharedFullBudgetEntry } from '@tally-trace/shared'
import { chooseAccount } from './support/accountSelect'
import { addButton, endMoves } from './support/add'
import { entryForm, openMore } from './support/entryForm'
import { acct } from './support/fixtures/household'
import { homeServer } from './support/homeDue'
import { TODAY, entryOf, heldOf, payServer } from './support/payments'
import type { Books, Entry, PayServer } from './support/payments'
import { endDoublePress, pressAt } from './support/press'
import { recordWords, saveToast, stopClock, words } from './support/saves'
import type { Try } from './support/saves'
import { DUE_URL, chooseFromRow, editEntry, entryRow, expandDue, filterDue, onPhone, openDetails, pressRowAction } from './support/transactions'

test.use({ locale: 'en-US' })

const CARD = 15
/** Jun's account, on which the reader is an editor. */
const JOINT = 16
const DOLLARS = acct({ id: 71, name: 'Wise USD', account_type: 'savings', balance: 900, currency: 'USD' })

const form = (page: Page): Locator => page.getByTestId('mark-paid-dialog')
const amount = (page: Page): Locator => page.getByTestId('mark-paid-amount')
const amountLabel = (page: Page): Locator => form(page).locator('label', { hasText: 'Amount' })
const submit = (page: Page): Locator => page.getByTestId('mark-paid-submit')
/** Presses it as a person does, who takes longer to than a double press. */
const pressSubmit = async (page: Page): Promise<void> => {
  await endDoublePress(page)
  await submit(page).click()
}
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

const HELD_READ = /\/api\/v1\/transactions\/\?.*is_posted=false/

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
        await pressSubmit(page)
        await expect(form(page)).toHaveCount(0)
        expect(bodies(server)).toEqual([{ ...dated, amount: 1720.5 }])
      })
    }
  }

  /** Opens the form. `cut`: the list of held payments isn't whole. */
  const only = async (books: Partial<Books>, cut = false): Promise<PayServer> => {
    const server = await serverIn(page, 'All recurring entries', books)
    if (cut) await page.route(HELD_READ, (route) => route.fulfill({ json: { items: books.held, total: 1001, has_more: true } }))
    await goTo(page, 'All recurring entries')
    await pay(page, 'All recurring entries', POWER.name)
    await expect(page.getByTestId('mark-paid-date')).toBeVisible()
    return server
  }
  const error = page.getByTestId('mark-paid-error')

  await test.step('the last payment has its own amount', async () => {
    const server = await only({ entries: [{ entry: bankBill({ end_mode: 'after_occurrences', max_occurrences: 1, final_amount: 1433.21 }), days: [{ day: POWER.day }], last: 1433.21, capped: true }] })
    await expect(amount(page)).toHaveValue('1433.21')
    await pressSubmit(page)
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
      await pressSubmit(page)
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
    await expect(form(page).getByText(KEEPS, { exact: true })).toBeVisible()
    await amount(page).fill('0')
    await pressSubmit(page)
    await expect(error).toHaveText('Enter the amount charged in USD')
    expect(server.tries).toHaveLength(0)
    await amount(page).fill('26')
    await pressSubmit(page)
    await expect(form(page)).toHaveCount(0)
    expect(bodies(server)[0]).toMatchObject({ amount: 26, confirmed_amount: POWER.amount })
  })

  await test.step("a held payment on another account, in the bill's currency and not its account's", async () => {
    const server = await only(heldOn(bankBill({ currency: 'USD', amount: 25 }), { account_id: DOLLARS.id, amount: 24, currency: 'USD' }))
    await expect(amountLabel(page)).toHaveText('Amount (USD)')
    await expect(form(page).getByText(KEEPS, { exact: true })).toBeVisible()
    await pressSubmit(page)
    await expect(form(page)).toHaveCount(0)
    expect(bodies(server)[0]).not.toHaveProperty('amount')
    expect(server.recorded).toEqual([{ what: 'Power', amount: 24 }])
  })

  // The server knows which payment stands for the date by a day of its own, and here it is not the day of the payment.
  const early = heldOf(HELD, '2026-03-08', 'Power', 24, { account_id: DOLLARS.id, currency: 'USD' })
  const NEXT = 9602
  const inDollars = (entry: FullBudgetEntry, ...others: Books['held']): Partial<Books> => ({
    accounts: [DOLLARS],
    entries: [{ entry, days: [{ day: POWER.day, held: HELD }, { day: POWER.next, ...(others.length > 0 ? { held: NEXT } : {}) }] }],
    held: [{ ...early, budget_entry_id: entry.id }, ...others],
  })
  await test.step('a held payment in dollars, dated before its date', async () => {
    const server = await only(inDollars(bankBill()))
    await expect(amountLabel(page)).toHaveText('Amount charged (USD)')
    await amount(page).fill('26')
    await pressSubmit(page)
    await expect(form(page)).toHaveCount(0)
    expect(bodies(server)).toEqual([{ ...dated, amount: 26 }])
    expect(server.recorded).toEqual([{ what: 'Power', amount: 26 }])
  })

  await test.step("a held payment with another currency than its account's, which is the one asked for", async () => {
    // The bill's own currency isn't asked for either: the server reads the amount as the account's.
    for (const [onAccount, currency, label, others] of [
      [11, 'USD', 'Amount (PHP)', []],
      [DOLLARS.id, 'PHP', 'Amount charged (USD)', []],
      [DOLLARS.id, 'PHP', 'Amount charged (USD)', [{ account_id: DOLLARS.id, currency: 'USD' }]],
    ] as const) {
      const entry = bankBill()
      const books = (): Partial<Books> => {
        const { accounts, entries, held = [] } = inDollars(entry, ...others.map((over) => heldOf(NEXT, POWER.next, 'Power', 30, { ...over, budget_entry_id: entry.id })))
        return { accounts, entries, held: [{ ...held[0], transaction_date: `${POWER.day}T00:00:00`, amount: 80, account_id: onAccount, currency }, ...held.slice(1)] }
      }
      const confirmed = { ...dated, confirmed_amount: currency === 'PHP' ? 80 : POWER.amount }
      const server = await only(books())
      await expect(amountLabel(page)).toHaveText(label)
      await expect(amount(page)).toHaveValue('')
      await amount(page).fill('4650')
      await pressSubmit(page)
      await expect(form(page)).toHaveCount(0)
      expect(bodies(server)).toEqual([{ ...confirmed, amount: 4650 }])
      expect(server.recorded).toEqual([{ what: 'Power', amount: 4650 }])

      const refuses = await only(books())
      await pressSubmit(page)
      await expect(error).toHaveText(`Enter the amount in ${onAccount === 11 ? 'PHP' : 'USD'} to post this foreign purchase`)
      await expect(amountLabel(page)).toHaveText(label)
      expect(bodies(refuses)).toEqual([confirmed])
      expect(refuses.recorded).toEqual([])
    }
  })

  await test.step('two held payments on accounts of one currency', async () => {
    for (const typed of [null, 1410]) {
      const entry = bankBill()
      const held = [heldOf(HELD, POWER.day, 'Power', 1390, { budget_entry_id: entry.id }), heldOf(NEXT, POWER.next, 'Power', 1300, { budget_entry_id: entry.id })]
      const server = await only({ entries: [{ entry, days: [{ day: POWER.day, held: HELD }, { day: POWER.next, held: NEXT }] }], held })
      await expect(amountLabel(page)).toHaveText('Amount (PHP)')
      await expect(amount(page)).toHaveValue('')
      if (typed !== null) await amount(page).fill(String(typed))
      await pressSubmit(page)
      await expect(form(page)).toHaveCount(0)
      expect(bodies(server)).toHaveLength(1)
      expect(bodies(server)[0].amount).toBe(typed ?? undefined)
      expect(server.recorded).toEqual([{ what: 'Power', amount: typed ?? 1390 }])
    }
    // Also in another currency than the bill's: untouched, the payment keeps its own.
    const entry = bankBill()
    const server = await only(inDollars(entry, heldOf(NEXT, POWER.next, 'Power', 30, { account_id: DOLLARS.id, currency: 'USD', budget_entry_id: entry.id })))
    await expect(amountLabel(page)).toHaveText('Amount charged (USD)')
    await pressSubmit(page)
    await expect(form(page)).toHaveCount(0)
    expect(bodies(server)).toEqual([dated])
    expect(server.recorded).toEqual([{ what: 'Power', amount: 24 }])
  })

  /** Nothing is asked and nothing is sent, so that the held payment keeps its 24 dollars. */
  const keeps = async (books: Partial<Books>, cut = false): Promise<void> => {
    const server = await only(books, cut)
    await expect(submit(page)).toBeEnabled()
    await expect(amount(page)).toHaveCount(0)
    await pressSubmit(page)
    await expect(form(page)).toHaveCount(0)
    expect(bodies(server)).toEqual([dated])
    expect(server.recorded).toEqual([{ what: 'Power', amount: 24 }])
  }
  await test.step('two held payments in two currencies, and the one on the day is for another date', async () => {
    const entry = bankBill()
    await keeps(inDollars(entry, heldOf(NEXT, POWER.day, 'Power', POWER.amount, { budget_entry_id: entry.id })))
  })
  await test.step('two held payments with one label, on accounts of two currencies', async () => {
    const entry = bankBill()
    await keeps(inDollars(entry, heldOf(NEXT, POWER.next, 'Power', 30, { currency: 'USD', budget_entry_id: entry.id })))
  })
  await test.step("a held payment on an account that isn't known", async () => {
    const entry = bankBill()
    await keeps({ ...inDollars(entry), held: [{ ...early, account_id: 999, budget_entry_id: entry.id }] })
  })
  await test.step("a held payment that isn't found", async () => {
    // As a payment of someone else's is: which bill it pays isn't told.
    await keeps({ ...inDollars(bankBill()), held: [{ ...early, budget_entry_id: undefined }] })
    // One is found, and there are more held payments than were listed.
    await keeps(inDollars(bankBill()), true)
  })

  await test.step('an account in another currency is asked what it was charged', async () => {
    const server = await only({ accounts: [DOLLARS], entries: [{ entry: bankBill({ currency: 'USD', amount: 25 }), days: TWO_DAYS }] })
    await expect(amountLabel(page)).toHaveText('Amount charged (PHP)')
    await expect(amount(page)).toHaveValue('')
    await pressSubmit(page)
    await expect(error).toHaveText('Enter the amount charged in PHP')
    await amount(page).fill('1460')
    // Dollars pay it as it is, and what was typed in pesos goes.
    await chooseAccount(form(page), 'mark-paid-pay-from', DOLLARS.name)
    await expect(amountLabel(page)).toHaveText('Amount (USD)')
    await expect(amount(page)).toHaveValue('25')
    await chooseAccount(form(page), 'mark-paid-pay-from', 'BPI Payroll')
    await expect(amount(page)).toHaveValue('')
    await amount(page).fill('1455')
    await pressSubmit(page)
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

// ─── One press ──────────────────────────────────────────────────────────────────────────────────

/** The two lists of what is due, where one press can be enough. */
const DUE_PLACES = ['Home', 'Plans'] as const
const WATER = { name: 'Water', amount: 1000, day: TODAY, next: '2026-04-12' }
/** A fixed bill of the shared account, due today. */
const water = (over: Partial<FullBudgetEntry> = {}): FullBudgetEntry => entryOf(WATER.name, WATER.amount, WATER.day, { account_id: JOINT, ...over })
/** It and its two dates. A payment moves it on, as on the server. */
const waterBooks = (entry: Entry['entry'] = water(), over: Partial<Entry> = {}): Partial<Books> => ({
  entries: [{ entry, counts: true, movesOn: true, days: [{ day: WATER.day }, { day: WATER.next }], ...over }],
})
const PAID = { occurrence_date: wire(WATER.day), transaction_date: wire(WATER.day), confirmed_due_date: WATER.day, confirmed_amount: WATER.amount }
const SAID = 'Water, ₱1,000.00 from BDO Joint household, Mar 12'

const waterRow = (page: Page, place: Places): Locator => rowIn(page, place, WATER.name)
const main = (row: Locator): Locator => row.locator('[data-due-main]')
const toastState = (page: Page): Locator => page.getByTestId('save-toast-state')
const toastSays = (page: Page): Locator => page.getByTestId('save-toast-message')
const undo = (page: Page): Locator => page.getByTestId('save-toast-undo')
const said = (page: Page): Locator => page.getByTestId('toast-message')
const saves = (page: Page, what: 'retry' | 'edit' | 'discard'): Promise<void> => page.getByTestId(`save-toast-${what}`).click()
/** The longest a double press takes (doublePress.ts). */
const DOUBLE_MS = 500
const centreOf = async (at: Locator): Promise<{ x: number; y: number }> => {
  const box = (await at.boundingBox())!
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 }
}
/** Undo takes no press in the time that a double press takes after it came, so this presses until the toast has gone on. */
const pressUndo = (page: Page): Promise<void> =>
  expect(async () => {
    if ((await undo(page).count()) > 0) await undo(page).click({ timeout: 1000 })
    await expect(undo(page)).toHaveCount(0, { timeout: 200 })
  }).toPass()

/** Opens the place, with both lists read from the same books. */
async function open(page: Page, place: Places, books: Partial<Books>): Promise<PayServer> {
  const server = await homeServer(page, { entries: [], debts: [], held: [], ...books })
  await goTo(page, place)
  await expect(waterRow(page, place).first()).toBeVisible()
  return server
}
const payments = (server: PayServer): Try[] => server.tries.filter((t) => t.path.endsWith('/materialize'))
const undos = (server: PayServer): Try[] => server.tries.filter((t) => t.path.endsWith('/undo'))

for (const place of DUE_PLACES)
  test(`one press records what the form would, on ${place}`, async ({ page }) => {
    test.setTimeout(120_000)
    await recordWords(page)
    // The form first, untouched.
    const asked = await open(page, place, waterBooks())
    await chooseFromRow(waterRow(page, place), 'Change amount or account')
    await expect(amount(page)).toHaveValue('1000')
    await pressSubmit(page)
    await expect(form(page)).toHaveCount(0)
    await expect.poll(() => bodies(asked)).toEqual([PAID])

    for (const from of ['the row', 'its details'] as const) {
      await test.step(from, async () => {
        const server = await open(page, place, waterBooks())
        const button = main(waterRow(page, place))
        const reply = server.hold()
        await words(page)
        if (from === 'the row') await button.click()
        else await (await openDetails(waterRow(page, place))).getByTestId('due-details-due-mark-paid').click()
        await expect(button).toHaveAccessibleName('Saving…')
        await expect.poll(() => server.tries.length).toBe(1)
        if (from === 'the row') await expect(button).toBeFocused()
        // Nothing opened, and nothing says that it is paid before the server does.
        await expect(form(page)).toHaveCount(0)
        await expect(page.getByTestId('due-details')).toHaveCount(0)
        await expect(saveToast(page)).toHaveCount(0)
        await expect(waterRow(page, place)).toHaveAttribute('data-save', 'saving')
        expect(await words(page)).toEqual([])
        // The list as it is after the payment is held back, so what the row says of it stays.
        const list = await holdReads(page, DUE_READ)
        await reply()
        await expect(toastState(page)).toHaveText('Saved')
        await expect(toastSays(page)).toHaveText(SAID)
        await expect(undo(page)).toBeVisible()
        expect(await words(page)).toEqual(['reply', 'toast: Saved'])
        await expect.poll(list.asked).toBeGreaterThan(0)
        await expect(waterRow(page, place)).toHaveAttribute('data-save', 'said')
        await expect(rowSays(page, place)).toHaveAccessibleName('Paid')
        list.answer()
        await expect(waterRow(page, place)).toHaveCount(0)
        expect(bodies(server)).toEqual([PAID])
        expect(server.recorded).toEqual([{ what: WATER.name, amount: WATER.amount }])
        expect(server.books.entries[0].entry.next_occurrence).toBe(`${WATER.next}T00:00:00`)
      })
    }
  })

/** Goes to another page by its link, as a reader does: nothing is loaded anew. */
const goBy = (page: Page, link: 'Home' | 'Plans' | 'Accounts'): Promise<void> =>
  page.locator('nav').getByRole('link', { name: link, exact: true }).filter({ visible: true }).first().click()
async function goBack(page: Page, place: (typeof DUE_PLACES)[number]): Promise<void> {
  await goBy(page, place)
  if (place === 'Plans') {
    await expandDue(page)
    await filterDue(page, 'due')
  } else await expect(page.getByTestId('due-next')).toBeVisible()
}
const other = (place: (typeof DUE_PLACES)[number]): (typeof DUE_PLACES)[number] => (place === 'Home' ? 'Plans' : 'Home')

/** Holds the reads of the bill, its dates or its account from now on. What it returns lets them go. */
async function holdReads(page: Page, path: RegExp): Promise<{ asked: () => number; answer: () => void }> {
  let asked = 0
  let answer: () => void = () => undefined
  const gate = new Promise<void>((resolve) => (answer = resolve))
  await page.route(path, async (route) => {
    if (route.request().method() !== 'GET') return route.fallback()
    asked += 1
    await gate
    // The page may have gone meanwhile.
    return route.fallback().catch(() => undefined)
  })
  return { asked: () => asked, answer }
}
const BILL_READ = /\/api\/v1\/budget-entries\/\d+$/
const DATES_READ = /\/api\/v1\/budget-entries\/\d+\/occurrences/
const ACCOUNT_READ = /\/api\/v1\/accounts\/\d+$/
/** What Home and Plans read their due list from. */
const DUE_READ = /\/api\/v1\/dashboard\/(due|snapshot)/
/** What the row says of a payment, where its main button was. */
const rowSays = (page: Page, place: Places): Locator => main(waterRow(page, place))

for (const place of DUE_PLACES)
  test(`the form opens when something isn't certain, on ${place}`, async ({ page }) => {
    test.setTimeout(240_000)
    const HELD = 9611
    const two = { missed: true, movesOn: false, days: [{ day: '2026-02-10' }, { day: '2026-03-10' }, { day: '2026-04-10' }] }
    const cases: { what: string; books: Partial<Books>; since?: (server: PayServer) => void; fails?: RegExp }[] = [
      { what: 'a card', books: { ...waterBooks(water({ transfer_to_account_id: CARD, kind: null })), debts: [{ accountId: CARD, name: 'HSBC Red Mastercard', source: 'statement', marker: 'card-1', items: [{ due_date: WATER.day, amount: 4000 }] }] } },
      {
        what: 'a held payment, made since',
        books: waterBooks(),
        since: ({ books }) => {
          books.held.push(heldOf(HELD, WATER.day, WATER.name, WATER.amount, { account_id: JOINT, budget_entry_id: books.entries[0].entry.id }))
          books.entries[0].days[0].held = HELD
        },
      },
      { what: 'a foreign bill, which on Home is an estimate', books: waterBooks(water({ currency: 'USD', amount: 20 })) },
      { what: 'a bill on an account in another currency', books: { ...waterBooks(water({ account_id: DOLLARS.id })), accounts: [DOLLARS] } },
      { what: 'a bill marked as varying', books: waterBooks(water({ billing_kind: 'bill' })) },
      { what: 'a bill without an account', books: waterBooks(water({ account_id: undefined })) },
      { what: 'two missed dates', books: waterBooks(water({ next_occurrence: '2026-02-10T00:00:00' }), two) },
      { what: 'a moved date', books: waterBooks(water({ next_occurrence: '2026-03-10T00:00:00' }), { days: [{ day: '2026-03-10', due: WATER.day }, { day: WATER.next }] }) },
      { what: 'an amount changed since', books: waterBooks(), since: ({ books }) => void (books.entries[0].entry.amount = 1100) },
      ...([['the bill', BILL_READ], ['its dates', DATES_READ], ['its account', ACCOUNT_READ]] as const).map(([what, path]) => ({
        what: `a read of ${what} that fails`,
        books: waterBooks(),
        fails: path,
      })),
    ]
    const broken = (route: Route) => (route.request().method() === 'GET' ? route.fulfill({ status: 500, json: { detail: 'Internal Server Error' } }) : route.fallback())
    for (const { what, books, since, fails } of cases)
      await test.step(what, async () => {
        const server = await open(page, place, structuredClone(books))
        since?.(server)
        if (fails) await page.route(fails, broken)
        await main(waterRow(page, place).first()).click()
        await expect(form(page)).toBeVisible()
        await expect(saveToast(page)).toHaveCount(0)
        expect(server.tries).toHaveLength(0)
        if (what === 'a read of its dates that fails') await expect(page.getByTestId('mark-paid-load-error')).toBeVisible()
        await page.keyboard.press('Escape')
        await expect(form(page)).toHaveCount(0)
        await expect(main(waterRow(page, place).first()), 'the focus goes back').toBeFocused()
        if (fails) await page.unroute(fails, broken)
      })

    if (place !== 'Home') return
    // Money in and a move between own accounts always ask.
    for (const [what, over, name] of [
      ['income', { entry_type: 'income', kind: null, settlement: null }, 'Mark received'],
      ['a transfer', { transfer_to_account_id: 13, kind: null }, 'Mark paid'],
    ] as const)
      await test.step(what, async () => {
        const server = await open(page, 'Home', waterBooks(water({ next_occurrence: '2026-03-15T00:00:00', ...over }), { days: [{ day: '2026-03-15' }] }))
        const button = main(waterRow(page, 'Home'))
        await expect(button).toHaveAccessibleName(new RegExp(`^${name}`))
        await button.click()
        await expect(form(page)).toBeVisible()
        expect(server.tries).toHaveLength(0)
      })
  })

for (const place of DUE_PLACES)
  test(`undo puts the row back, on ${place}`, async ({ page }) => {
    test.setTimeout(180_000)
    const overdue = water({ end_mode: 'after_occurrences', max_occurrences: 2, next_occurrence: '2026-03-10T00:00:00' })
    const soon = water({ next_occurrence: '2026-03-15T00:00:00' })
    const cases: { what: string; books: Partial<Books>; day: string; words: string }[] = [
      { what: 'due today', books: waterBooks(), day: WATER.day, words: SAID },
      // It is dated the day it was due.
      { what: 'overdue', books: waterBooks(overdue, { days: [{ day: '2026-03-10' }, { day: '2026-04-20' }] }), day: '2026-03-10', words: SAID.replace('Mar 12', 'Mar 10') },
      { what: 'on another account by then', books: waterBooks(water(), { movedTo: 11 }), day: WATER.day, words: 'Water, ₱1,000.00 from BPI Payroll, Mar 12' },
      { what: 'on one that the reader sees nothing of', books: waterBooks(water(), { movedTo: null }), day: WATER.day, words: 'Water, ₱1,000.00, Mar 12' },
    ]
    for (const { what, books, day, words: expected } of cases)
      await test.step(what, async () => {
        const server = await open(page, place, structuredClone(books))
        const row = waterRow(page, place)
        await expect(row.getByTestId('due-amount')).toHaveText('₱1,000.00')
        const before = await row.innerText()
        await main(row).click()
        await expect(toastSays(page)).toHaveText(expected)
        await expect(row).toHaveCount(0)
        const [payment] = payments(server)
        expect(payment.body).toMatchObject({ occurrence_date: wire(day), transaction_date: wire(day) })
        const reply = server.hold()
        await pressUndo(page)
        await expect(toastState(page)).toHaveText('Deleting…')
        await expect.poll(() => undos(server)).toHaveLength(1)
        await expect(row).toHaveCount(0)
        await reply()
        await expect(toastState(page)).toHaveText('Deleted')
        await expect(toastSays(page)).toHaveText('Water is due again.')
        await expect(undo(page)).toHaveCount(0)
        await expect(row).toHaveCount(1)
        expect(await row.innerText()).toBe(before)
        const [sent, ...more] = undos(server)
        expect(more).toEqual([])
        expect(sent.path).toBe(`/budget-entries/${server.books.entries[0].entry.id}/materialize/undo`)
        expect(sent.body).toEqual({ payment_key: payment.key })
        expect(sent.key).not.toBe(payment.key)
        expect(server.recorded).toEqual([])
      })

    await test.step('when no more code and not the name of its account can be read after the press', async () => {
      const server = await open(page, place, waterBooks(water(), { movedTo: 11 }))
      const row = waterRow(page, place)
      const reply = server.hold()
      await main(row).click()
      await expect.poll(() => server.tries.length).toBe(1)
      const failed: string[] = []
      const fails = (route: Route): Promise<void> => {
        failed.push(new URL(route.request().url()).pathname)
        return route.abort()
      }
      await page.route(/\.js$/, fails)
      await page.route(ACCOUNT_READ, fails)
      await reply()
      await expect(toastState(page)).toHaveText('Saved')
      await expect(toastSays(page)).toHaveText('Water, ₱1,000.00, Mar 12')
      expect(failed).toEqual(['/api/v1/accounts/11'])
      await page.unroute(/\.js$/, fails)
      await page.unroute(ACCOUNT_READ, fails)
      await pressUndo(page)
      await expect(toastState(page)).toHaveText('Deleted')
      expect(server.recorded).toEqual([])
      await expect(row).toHaveCount(1)
    })

    if (place !== 'Home') return
    await test.step('one that is still to come is dated today', async () => {
      const server = await serverIn(page, 'Home', waterBooks(soon, { days: [{ day: '2026-03-15' }, { day: '2026-04-15' }] }))
      await goTo(page, 'Home')
      await main(waterRow(page, 'Home')).click()
      await expect(toastSays(page)).toHaveText(SAID)
      expect(bodies(server)).toEqual([{ ...PAID, occurrence_date: wire('2026-03-15'), confirmed_due_date: '2026-03-15' }])
      await pressUndo(page)
      await expect(waterRow(page, 'Home').getByTestId('due-date')).toHaveText('Mar 15')
    })
  })

for (const place of DUE_PLACES)
  test(`refused and lost answers, on ${place}`, async ({ page }) => {
    test.setTimeout(180_000)
    const HELD = 9612
    const NOT_YET = "Water isn't confirmed yet. Choose Retry or Discard on its message first."
    const unconfirmed = async (kinds: string[]): Promise<void> => {
      await expect(toastState(page)).toHaveText('Not confirmed')
      await expect(saveToast(page).getByRole('button')).toHaveText(kinds)
    }
    /** Presses Mark paid where the reader is, whose answer is lost in the way that `reply` says. */
    const lose = async (server: PayServer, place: (typeof DUE_PLACES)[number], reply: 'lost' | 'dropped'): Promise<void> => {
      server.reply = reply
      await main(waterRow(page, place)).click()
      await unconfirmed(['Retry', 'Discard'])
      // As before the press, and not paid.
      await expect(main(waterRow(page, place))).toHaveAccessibleName(/^Mark paid/)
    }
    /** Another press of the same date sends nothing and says why. */
    const pressesNothing = async (server: PayServer, place: (typeof DUE_PLACES)[number], sent: number): Promise<void> => {
      await expect(async () => {
        await main(waterRow(page, place)).click()
        await expect(said(page)).toHaveText(NOT_YET, { timeout: 500 })
      }).toPass()
      await expect(form(page)).toHaveCount(0)
      expect(server.tries).toHaveLength(sent)
      await page.getByTestId('toast-dismiss').click()
    }
    /** Both tries were the same to the byte. */
    const repeated = (tries: Try[]): void => {
      expect(tries).toHaveLength(2)
      expect(tries[1]).toEqual(tries[0])
      expect(tries[0].key).toBeTruthy()
    }
    const once = { recorded: [{ what: WATER.name, amount: WATER.amount }], next: `${WATER.next}T00:00:00` }
    const stands = (server: PayServer, { recorded, next }: typeof once): void => {
      expect(server.recorded).toEqual(recorded)
      expect(server.books.entries[0].entry.next_occurrence).toBe(next)
    }

    for (const reply of ['lost', 'dropped'] as const)
      await test.step(`a payment ${reply}, then Retry, then Undo ${reply}, then Retry`, async () => {
        const server = await open(page, place, waterBooks())
        await lose(server, place, reply)
        await pressesNothing(server, place, 1)
        if (reply === 'dropped') {
          // The other list has it as unpaid as well.
          await goBack(page, other(place))
          await pressesNothing(server, other(place), 1)
          await goBack(page, place)
        }
        server.reply = 'saved'
        await saves(page, 'retry')
        await expect(toastState(page)).toHaveText('Saved')
        await expect(toastSays(page)).toHaveText(SAID)
        repeated(payments(server))
        stands(server, once)

        server.reply = reply
        await pressUndo(page)
        await unconfirmed(['Retry', 'Discard'])
        expect(undos(server)).toHaveLength(1)
        // It is due again on a list read since, if the Undo arrived, and a payment now could be the one that it undoes.
        if (reply === 'lost') {
          await goBack(page, other(place))
          await pressesNothing(server, other(place), 3)
        }
        server.reply = 'saved'
        await saves(page, 'retry')
        await expect(toastState(page)).toHaveText('Deleted')
        await expect(toastSays(page)).toHaveText('Water is due again.')
        repeated(undos(server))
        stands(server, { recorded: [], next: `${WATER.day}T00:00:00` })
      })

    await test.step('Retry after a reload, when the file with its words fails, has Undo', async () => {
      const server = await open(page, place, waterBooks())
      await lose(server, place, 'dropped')
      server.reply = 'saved'
      const WORDS = /\/assets\/onePressWords-[^/]*\.js/
      let failed = 0
      await page.route(WORDS, (route) => {
        failed += 1
        return route.abort()
      })
      await page.goto('/accounts')
      await unconfirmed(['Retry', 'Discard'])
      await saves(page, 'retry')
      await expect(toastState(page)).toHaveText('Saved')
      await expect(toastSays(page)).toHaveText(WATER.name)
      expect(failed).toBeGreaterThan(0)
      repeated(payments(server))
      await pressUndo(page)
      await expect(toastState(page)).toHaveText('Deleted')
      expect(undos(server).map((t) => t.body)).toEqual([{ payment_key: payments(server)[0].key }])
      stands(server, { recorded: [], next: `${WATER.day}T00:00:00` })
      await page.unroute(WORDS)
    })

    await test.step('Discard lets the date be pressed again', async () => {
      const server = await open(page, place, waterBooks())
      await lose(server, place, 'dropped')
      await saves(page, 'discard')
      await expect(saveToast(page)).toHaveCount(0)
      expect(server.tries).toHaveLength(1)
      server.reply = 'saved'
      await expect(async () => {
        await main(waterRow(page, place)).click({ timeout: 1000 })
        await expect(toastState(page)).toHaveText('Saved', { timeout: 2000 })
      }).toPass()
      expect(server.tries).toHaveLength(2)
      expect(server.tries[1].key).not.toBe(server.tries[0].key)
      stands(server, once)
    })

    await test.step('Undo refused', async () => {
      const server = await open(page, place, waterBooks())
      await main(waterRow(page, place)).click()
      await expect(undo(page)).toBeVisible()
      // Someone else changed the payment.
      server.recorded[0] = { ...server.recorded[0] }
      await pressUndo(page)
      await expect(toastState(page)).toHaveText('Not saved')
      await expect(toastSays(page)).toContainText("This payment or its bill changed, so it can't be undone")
      await expect(saveToast(page).getByRole('button')).toHaveText(['Discard'])
      await expect(waterRow(page, place)).toHaveCount(0)
      stands(server, once)
      await saves(page, 'discard')
    })

    await test.step('a payment refused, then Edit', async () => {
      const server = await open(page, place, waterBooks())
      const reply = server.hold()
      await main(waterRow(page, place)).click()
      await expect.poll(() => server.tries.length).toBe(1)
      server.books.entries[0].entry.amount = 1100
      await reply()
      await expect(toastState(page)).toHaveText('Not saved')
      await expect(toastSays(page)).toContainText('What is owed changed since you confirmed')
      await expect(saveToast(page).getByRole('button')).toHaveText(['Edit', 'Discard'])
      await expect(main(waterRow(page, place))).toHaveAccessibleName(/^Mark paid/)
      expect(server.recorded).toEqual([])
      await saves(page, 'edit')
      await expect(page.getByTestId('owed-now-item')).toHaveText(['Mar 12₱1,100.00'])
      await pressSubmit(page)
      await expect(toastState(page)).toHaveText('Saved')
      expect(server.recorded).toEqual([{ what: WATER.name, amount: 1100 }])
    })

    // The first request never arrived, and then something else came to stand for the date.
    const held = (amount: number) => (server: PayServer): void => {
      const [entry] = server.books.entries
      server.books.held.push(heldOf(HELD, WATER.day, WATER.name, amount, { account_id: JOINT, budget_entry_id: entry.entry.id }))
      entry.days[0].held = HELD
    }
    for (const c of [
      { what: 'paid by someone else', then: (server: PayServer) => void (server.books.entries[0].days[0].paid = true), state: 'Already paid', message: 'Water', recorded: [] },
      { what: 'held at the same amount', then: held(WATER.amount), state: 'Saved', message: SAID, recorded: once.recorded },
      { what: 'held at another amount', then: held(900), state: 'Not saved', message: /What is owed changed since you confirmed/, recorded: [] },
    ])
      await test.step(`a payment that never arrived, for a date then ${c.what}`, async () => {
        const server = await open(page, place, waterBooks())
        await lose(server, place, 'dropped')
        c.then(server)
        server.reply = 'saved'
        await saves(page, 'retry')
        await expect(toastState(page)).toHaveText(c.state)
        await expect(toastSays(page)).toHaveText(c.message)
        await expect(undo(page)).toHaveCount(0)
        repeated(payments(server))
        expect(server.recorded).toEqual(c.recorded)
        if (c.state === 'Not saved') {
          expect(server.books.held[0]).toMatchObject({ is_posted: false, amount: 900 })
          stands(server, { recorded: [], next: `${WATER.day}T00:00:00` })
          await saves(page, 'discard')
        }
      })
  })

for (const place of DUE_PLACES)
  test(`pressed twice, already paid, and after the toast, on ${place}`, async ({ page }) => {
    test.setTimeout(240_000)
    const HELD = 9613
    await test.step('twice at once', async () => {
      const server = await open(page, place, waterBooks())
      await main(waterRow(page, place)).dblclick()
      await expect(toastState(page)).toHaveText('Saved')
      // Undo is there, and only a press of its own is one on it.
      await expect(undo(page)).toBeVisible()
      expect(bodies(server)).toEqual([PAID])
      expect(undos(server)).toEqual([])
      expect(server.recorded).toHaveLength(1)
    })

    // No time passes in these but what a step says, so that a press comes right after the one before.
    await test.step('twice, and Undo comes under it', async () => {
      const server = await open(page, place, waterBooks())
      await stopClock(page)
      await main(waterRow(page, place)).click()
      await expect(toastState(page)).toHaveText('Saved')
      await undo(page).click()
      await page.clock.runFor(DOUBLE_MS - 1)
      await undo(page).click()
      await expect(undo(page)).toBeVisible()
      expect(undos(server)).toEqual([])
      await page.clock.runFor(1)
      await undo(page).click()
      await expect.poll(() => undos(server)).toHaveLength(1)
      await expect(toastState(page)).toHaveText('Deleted')
      expect(server.recorded).toEqual([])
      await page.clock.resume()
    })

    for (const [way, ends] of [['mouse', false], ['finger', false], ['mouse', true], ['finger', true]] as const)
      await test.step(`twice by ${way}, and the form comes under it${ends ? ', at its two ends' : ''}`, async () => {
        const server = await open(page, place, waterBooks(water({ billing_kind: 'bill' })))
        const at = await centreOf((await openDetails(waterRow(page, place))).getByTestId('due-details-due-mark-paid'))
        await stopClock(page)
        await pressAt(page, way, at)
        // What was read shows with the next frame. A few of them are far less than a double press takes.
        await expect.poll(() => page.clock.runFor(16).then(() => submit(page).isEnabled())).toBe(true)
        await endMoves(page)
        // Its button, wherever the screen's size puts it, stands where the press was.
        const width = await submit(page).evaluate(
          (el, { x, y, ends }) => {
            const { left, top, width, height } = el.getBoundingClientRect()
            el.style.translate = `${x - left - (ends ? 4 : width / 2)}px ${y - top - height / 2}px`
            return width
          },
          { ...at, ends },
        )
        const second = ends ? { x: at.x + width - 8, y: at.y } : at
        const isOn = await submit(page).evaluate((el, { x, y }) => el.contains(document.elementFromPoint(x, y)), second)
        expect(isOn, 'the second press is on it').toBe(true)
        if (ends) expect(second.x - at.x).toBeGreaterThan(48)
        await pressAt(page, way, second)
        await page.clock.runFor(DOUBLE_MS)
        await expect(submit(page)).toBeEnabled()
        expect(server.tries).toHaveLength(0)
        // One alone, so the other was not sent late.
        await pressAt(page, way, at)
        await page.clock.resume()
        await expect(form(page)).toHaveCount(0)
        await expect(toastState(page)).toHaveText('Saved')
        expect(server.tries).toHaveLength(1)
        expect(server.recorded).toHaveLength(1)
      })

    for (const [then, where] of [['a screen reader', 'on it'], ['a key', 'beside it'], ['a screen reader', 'before it came']] as const)
      await test.step(`twice, the second ${where}, and at once by ${then}, which counts`, async () => {
        const server = await open(page, place, waterBooks(water({ billing_kind: 'bill' })))
        const at = await centreOf((await openDetails(waterRow(page, place))).getByTestId('due-details-due-mark-paid'))
        await stopClock(page)
        if (where === 'before it came') await pressAt(page, 'mouse', await centreOf(page.getByTestId('due-details-title')))
        await pressAt(page, 'mouse', at)
        await expect.poll(() => page.clock.runFor(16).then(() => submit(page).isEnabled())).toBe(true)
        await endMoves(page)
        if (where !== 'before it came') await pressAt(page, 'mouse', await centreOf(where === 'on it' ? submit(page) : form(page).getByRole('heading').first()))
        await page.clock.runFor(16)
        await expect(submit(page)).toBeEnabled()
        expect(server.tries).toHaveLength(0)
        // A screen reader presses without a pointer or a key.
        if (then === 'a key') await submit(page).press('Enter')
        else await submit(page).evaluate((el) => (el as HTMLElement).click())
        await page.clock.resume()
        await expect(toastState(page)).toHaveText('Saved')
        expect(server.recorded).toHaveLength(1)
      })

    await test.step('then in the other list while it is on its way', async () => {
      const server = await open(page, place, waterBooks())
      const reply = server.hold()
      await main(waterRow(page, place)).click()
      await expect.poll(() => server.tries.length).toBe(1)
      await goBack(page, other(place))
      const button = main(waterRow(page, other(place)))
      await expect(button).toHaveAccessibleName('Saving…')
      await button.click({ force: true })
      await expect(form(page)).toHaveCount(0)
      await reply()
      await expect(toastState(page)).toHaveText('Saved')
      await expect(undo(page)).toBeVisible()
      expect(bodies(server)).toEqual([PAID])
      expect(server.recorded).toHaveLength(1)
    })

    /** What someone else did after the bill was read for the press and before the payment was recorded. */
    const meanwhile = async (then: (server: PayServer) => void | Promise<void>): Promise<PayServer> => {
      const server = await open(page, place, waterBooks())
      const reply = server.hold()
      await main(waterRow(page, place)).click()
      await expect.poll(() => server.tries.length).toBe(1)
      await then(server)
      await reply()
      return server
    }
    await test.step('paid by someone else meanwhile', async () => {
      let list: Awaited<ReturnType<typeof holdReads>> | undefined
      const server = await meanwhile(async ({ books }) => {
        books.entries[0].days[0].paid = true
        await expect(rowSays(page, place)).toHaveAccessibleName('Saving…')
        list = await holdReads(page, DUE_READ)
      })
      await expect(toastState(page)).toHaveText('Already paid')
      await expect(toastSays(page)).toHaveText('Water')
      await expect(undo(page)).toHaveCount(0)
      await expect(waterRow(page, place)).toHaveAttribute('data-save', 'said')
      await expect(rowSays(page, place)).toHaveAccessibleName('Already paid')
      list?.answer()
      await expect(waterRow(page, place)).toHaveCount(0)
      expect(server.recorded).toEqual([])
    })
    await test.step('a held payment meanwhile', async () => {
      const server = await meanwhile(({ books }) => {
        books.held.push(heldOf(HELD, WATER.day, WATER.name, WATER.amount, { account_id: JOINT, budget_entry_id: books.entries[0].entry.id }))
        books.entries[0].days[0].held = HELD
      })
      await expect(toastState(page)).toHaveText('Saved')
      await expect(toastSays(page)).toHaveText(SAID)
      await expect(undo(page)).toHaveCount(0)
      expect(server.recorded).toHaveLength(1)
    })
    await test.step("paid from an account that the reader can't see", async () => {
      const server = await meanwhile(({ books }) => void (books.entries[0].days[0].paidUnseen = true))
      await expect(toastState(page)).toHaveText('Not saved')
      await expect(toastSays(page)).toHaveText('Couldn\'t save "Water": What is owed changed since you confirmed; check it and try again')
      expect(server.recorded).toEqual([])
      await saves(page, 'discard')
    })

    if (place !== 'Home') return
    await test.step('Undo goes with its toast', async () => {
      const server = await open(page, 'Home', waterBooks())
      await main(waterRow(page, 'Home')).click()
      await expect(undo(page)).toBeVisible()
      await expect(saveToast(page)).toHaveCount(0, { timeout: 15_000 })
      await expect(undo(page)).toHaveCount(0)
      expect(server.recorded).toHaveLength(1)
    })
    await test.step('Undo of the date before while the next is read', async () => {
      const server = await open(page, 'Home', waterBooks(water(), { days: [{ day: WATER.day }, { day: '2026-03-19' }] }))
      const dates = waterRow(page, 'Home').getByTestId('due-date')
      const button = main(waterRow(page, 'Home').filter({ has: page.getByText('Mar 19') }))
      await main(waterRow(page, 'Home').first()).click()
      await expect(dates).toHaveText(['Mar 19'])
      const reads = await holdReads(page, BILL_READ)
      await button.click()
      await expect(button).toHaveAccessibleName('Saving…')
      await expect.poll(reads.asked).toBe(1)
      const reply = server.hold()
      await pressUndo(page)
      await expect.poll(() => undos(server)).toHaveLength(1)
      reads.answer()
      await expect(said(page)).toHaveText("Water wasn't marked as paid.")
      // Undo is on its way, which is no payment of this row.
      await expect(button).toHaveAccessibleName(/^Mark paid/)
      await expect(button).toBeDisabled()
      await reply()
      await expect(toastState(page)).toHaveText('Deleted')
      await expect(dates).toHaveText(['Mar 12', 'Mar 19'])
      expect(payments(server)).toHaveLength(1)
      expect(server.recorded).toEqual([])
    })
  })

for (const place of DUE_PLACES)
  test(`leaving the page after a press, on ${place}`, async ({ page }) => {
    test.setTimeout(180_000)
    for (const [what, path] of [['the bill', BILL_READ], ['its account', ACCOUNT_READ]] as const)
      await test.step(`before ${what} is read`, async () => {
        const server = await open(page, place, waterBooks())
        const reads = await holdReads(page, path)
        await main(waterRow(page, place)).click()
        await expect.poll(reads.asked).toBeGreaterThan(0)
        await expect(main(waterRow(page, place))).toHaveAccessibleName('Saving…')
        await goBy(page, 'Accounts')
        await expect(said(page)).toHaveText("Water wasn't marked as paid.")
        reads.answer()
        await goBack(page, place)
        await expect(main(waterRow(page, place))).toHaveAccessibleName(/^Mark paid/)
        await expect(form(page)).toHaveCount(0)
        expect(server.tries).toHaveLength(0)
      })

    for (const [what, entry] of [['the form would come', water({ billing_kind: 'bill' })], ['it would be sent', water()]] as const)
      await test.step(`with another window open by the time ${what}`, async () => {
        const server = await open(page, place, waterBooks(entry))
        const reads = await holdReads(page, BILL_READ)
        await main(waterRow(page, place)).click()
        await expect.poll(reads.asked).toBeGreaterThan(0)
        await addButton(page).click()
        await expect(entryForm(page)).toBeVisible()
        reads.answer()
        await expect(said(page)).toHaveText("Water wasn't marked as paid.")
        await expect(form(page)).toHaveCount(0)
        await expect(entryForm(page)).toBeVisible()
        await expect(rowSays(page, place)).not.toHaveAccessibleName('Saving…')
        expect(server.tries).toHaveLength(0)
      })

    if (place === 'Home')
      await test.step('before its code is there', async () => {
        const server = await open(page, place, waterBooks())
        const FILE = /\/assets\/HomeDueWindows-[^/]*\.js/
        const file = await holdReads(page, FILE)
        await page.reload()
        await main(waterRow(page, place)).click()
        await expect(main(waterRow(page, place))).toHaveAccessibleName('Saving…')
        await expect.poll(file.asked).toBe(1)
        await goBy(page, 'Accounts')
        await expect(said(page)).toHaveText("Water wasn't marked as paid.")
        file.answer()
        await goBack(page, place)
        await expect(main(waterRow(page, place))).toHaveAccessibleName(/^Mark paid/)
        expect(server.tries).toHaveLength(0)
        await page.unroute(FILE)
      })

    await test.step('after it was sent', async () => {
      const server = await open(page, place, waterBooks())
      const reply = server.hold()
      await main(waterRow(page, place)).click()
      await expect.poll(() => server.tries.length).toBe(1)
      await goBy(page, 'Accounts')
      await expect(waterRow(page, place)).toHaveCount(0)
      await expect(saveToast(page)).toHaveCount(0)
      await reply()
      await expect(toastState(page)).toHaveText('Saved')
      await expect(toastSays(page)).toHaveText(SAID)
      await expect(said(page)).toHaveCount(0)
      await pressUndo(page)
      await expect(toastState(page)).toHaveText('Deleted')
      expect(server.recorded).toEqual([])
      await goBack(page, place)
      await expect(waterRow(page, place)).toHaveCount(1)
    })
  })

for (const place of DUE_PLACES)
  test(`the form is one choice away, on ${place}`, async ({ page }) => {
    test.setTimeout(180_000)
    const choose = async (books: Partial<Books>): Promise<PayServer> => {
      const server = await open(page, place, books)
      await chooseFromRow(waterRow(page, place).first(), 'Change amount or account')
      await expect(page.getByTestId('mark-paid-date')).toBeVisible()
      return server
    }
    /** Sends the form, and gives the last request. */
    const send = async (server: PayServer, button = submit(page)): Promise<Record<string, unknown>> => {
      const before = server.tries.length
      await button.click()
      await expect(form(page)).toHaveCount(0)
      await expect.poll(() => server.tries.length).toBe(before + 1)
      return bodies(server)[before]
    }

    await test.step('three choices at most', async () => {
      await open(page, place, waterBooks())
      const choices = ['Change amount or account', 'Change date', ...(place === 'Plans' ? ['Edit recurring entry'] : [])]
      if (onPhone(page)) {
        const details = await openDetails(waterRow(page, place))
        for (const choice of choices) await expect(details.getByRole('button', { name: choice, exact: true })).toHaveCount(1)
      } else {
        await waterRow(page, place).getByTestId('due-more').click()
        await expect(page.getByRole('menuitem')).toHaveText(choices)
      }
    })

    await test.step('a typed amount is recorded, and the amount owed confirmed', async () => {
      const server = await choose(waterBooks())
      await expect(amount(page)).toBeFocused()
      await expect(amount(page)).toHaveValue('1000')
      await expect(form(page).getByText(VARIES)).toHaveCount(0)
      await amount(page).fill('1250.5')
      expect(await send(server)).toEqual({ ...PAID, amount: 1250.5 })
      await expect(toastState(page)).toHaveText('Saved')
      // Undo is for the one press alone.
      await expect(undo(page)).toHaveCount(0)
      expect(server.recorded).toEqual([{ what: WATER.name, amount: 1250.5 }])
    })

    await test.step('the last payment shows its own amount, which untouched is not sent', async () => {
      const server = await choose(waterBooks(water({ end_mode: 'after_occurrences', max_occurrences: 1, final_amount: 433.21 }), { days: [{ day: WATER.day }], last: 433.21 }))
      await expect(amount(page)).toHaveValue('433.21')
      expect(await send(server)).toEqual({ ...PAID, confirmed_amount: 433.21 })
    })

    await test.step('what is owed changed since', async () => {
      const server = await choose(waterBooks())
      await amount(page).fill('1250')
      server.books.entries[0].entry.amount = 1100
      expect(await send(server)).toEqual({ ...PAID, amount: 1250 })
      await expect(toastState(page)).toHaveText('Not saved')
      await expect(toastSays(page)).toContainText('What is owed changed since you confirmed')
      expect(server.recorded).toEqual([])
      await saves(page, 'discard')
    })

    await test.step('charged to a card', async () => {
      const charge = { occurrence_date: PAID.occurrence_date, transaction_date: PAID.transaction_date, account_id: CARD, is_posted: false }
      for (const typed of [null, 1250]) {
        const server = await choose(waterBooks())
        await chooseAccount(form(page), 'mark-paid-pay-from', 'HSBC Red Mastercard')
        await expect(amount(page)).toHaveValue('1000')
        if (typed !== null) await amount(page).fill(String(typed))
        expect(await send(server, page.getByTestId('mark-paid-charged'))).toEqual({ ...charge, ...(typed === null ? {} : { amount: typed }) })
        expect(server.recorded).toEqual([{ what: 'Water, charged', amount: typed ?? WATER.amount }])
      }
    })

    const two = (): Partial<Books> => waterBooks(water({ next_occurrence: '2026-03-10T00:00:00' }), { days: [{ day: '2026-03-10' }, { day: WATER.day }, { day: WATER.next }] })
    await test.step('two dates due', async () => {
      const server = await choose(two())
      await expect(postAll(page)).toHaveText(/^Post all 2 due/)
      await amount(page).fill('1250')
      await expect(postAll(page)).toHaveCount(0)
      await amount(page).fill('1000')
      await expect(postAll(page)).toBeVisible()
      await amount(page).fill('1250')
      expect(await send(server)).toMatchObject({ occurrence_date: wire('2026-03-10'), amount: 1250, confirmed_amount: WATER.amount })
      expect(server.recorded).toEqual([{ what: WATER.name, amount: 1250 }])
      expect(server.books.entries[0].entry.next_occurrence).toBe(`${WATER.day}T00:00:00`)
      await expect(waterRow(page, place)).toHaveCount(1)
    })
    await test.step('the later of two dates passes over the earlier', async () => {
      const server = await choose(two())
      await page.getByTestId('mark-paid-occurrence').selectOption(WATER.day)
      await expect(page.getByTestId('mark-paid-skipped')).toContainText('Skipping 1 earlier occurrence')
      expect(await send(server)).toEqual(PAID)
    })

    await test.step('none has a field for the amount that had none', async () => {
      const held = { days: [{ day: '2026-03-15', held: 9614 }, { day: '2026-04-15' }] }
      const later = { next_occurrence: '2026-03-15T00:00:00' }
      if (place === 'Home') {
        await choose({ ...waterBooks(water(later), held), held: [heldOf(9614, '2026-03-15', WATER.name, WATER.amount, { account_id: JOINT })] })
        await expect(amount(page)).toHaveCount(0)
      }
      await choose(waterBooks(water({ transfer_to_account_id: 13, kind: null })))
      await expect(amount(page)).toHaveCount(0)
      // It is asked what it was charged, as before.
      await choose(waterBooks(water({ currency: 'USD', amount: 20 })))
      await expect(amountLabel(page)).toHaveText('Amount charged (PHP)')
      await expect(amount(page)).toHaveValue('')
    })
  })

test('one missed date shows its amount', async ({ page }) => {
  test.setTimeout(120_000)
  // The list has the amounts of the dates of a bill with a last payment.
  const capped = (days: string[]): Partial<Books> =>
    waterBooks(water({ end_mode: 'after_occurrences', max_occurrences: days.length, next_occurrence: `${days[0]}T00:00:00` }), { missed: true, last: WATER.amount, days: days.map((day) => ({ day })) })
  for (const place of DUE_PLACES) {
    const one = await open(page, place, capped(['2026-03-10']))
    await expect(waterRow(page, place).getByTestId('due-amount')).toHaveText('₱1,000.00')
    await main(waterRow(page, place)).click()
    await expect(toastSays(page)).toHaveText(SAID.replace('Mar 12', 'Mar 10'))
    expect(bodies(one)).toEqual([{ occurrence_date: wire('2026-03-10'), transaction_date: wire('2026-03-10'), confirmed_due_date: '2026-03-10', confirmed_amount: WATER.amount }])

    const server = await open(page, place, capped(['2026-02-10', '2026-03-10']))
    await expect(waterRow(page, place).getByTestId('due-name')).toBeVisible()
    await expect(waterRow(page, place).getByTestId('due-amount')).toHaveCount(0)
    await main(waterRow(page, place)).click()
    await expect(form(page)).toBeVisible()
    expect(server.tries).toHaveLength(0)
  }
})

/** The day that was missed, for a bill without a last payment. */
const LATE = '2026-03-10'
const LATE_PAID = { occurrence_date: wire(LATE), transaction_date: wire(LATE), confirmed_due_date: LATE, confirmed_amount: WATER.amount }
/** Water, one payment late, in one row of `missed`. */
const lateBooks = (over: Partial<FullBudgetEntry> = {}, more: Partial<Entry> = {}): Partial<Books> =>
  waterBooks(water({ next_occurrence: `${LATE}T00:00:00`, ...over }), { missed: true, days: [{ day: LATE }, { day: '2026-04-20' }], ...more })

test('a late bill without a last payment is paid in one press', async ({ page }) => {
  test.setTimeout(180_000)
  for (const place of DUE_PLACES)
    for (const [what, over] of [['never ends', {}], ['ends on a date', { end_mode: 'on_date', end_date: '2026-12-31T00:00:00' }]] as const)
      await test.step(`${place}, one that ${what}`, async () => {
        const asked = await open(page, place, lateBooks(over))
        await chooseFromRow(waterRow(page, place), 'Change amount or account')
        await expect(amount(page)).toHaveValue('1000')
        await pressSubmit(page)
        await expect(form(page)).toHaveCount(0)
        await expect.poll(() => bodies(asked)).toEqual([LATE_PAID])

        const server = await open(page, place, lateBooks(over))
        const row = waterRow(page, place)
        await expect(row.getByTestId('due-amount')).toHaveText('₱1,000.00')
        await openDetails(row)
        await expect(factOf(page, 'Amount')).toHaveText('₱1,000.00')
        await close(page)
        await main(row).click()
        await expect(toastSays(page)).toHaveText(SAID.replace('Mar 12', 'Mar 10'))
        await expect(row).toHaveCount(0)
        await expect(form(page)).toHaveCount(0)
        expect(bodies(server)).toEqual(bodies(asked))
        await pressUndo(page)
        await expect(toastState(page)).toHaveText('Deleted')
        await expect(row.getByTestId('due-amount')).toHaveText('₱1,000.00')
        expect(server.recorded).toEqual([])
      })
})

test('a late bill that needs the form', async ({ page }) => {
  test.setTimeout(240_000)
  const cases: { what: string; books: Partial<Books>; shows: string | null; date?: string; since?: (server: PayServer) => void }[] = [
    { what: 'a bill whose amount varies', books: lateBooks({ billing_kind: 'bill' }), shows: '₱1,000.00' },
    { what: 'a foreign bill', books: lateBooks({ currency: 'USD', amount: 20 }), shows: '$20.00' },
    { what: 'a moved date', books: lateBooks({}, { days: [{ day: LATE, due: '2026-03-11' }, { day: '2026-04-20' }] }), shows: '₱1,000.00', date: 'Mar 11' },
    { what: 'two dates', books: lateBooks({ next_occurrence: '2026-02-10T00:00:00' }, { days: [{ day: '2026-02-10' }, { day: LATE }, { day: '2026-04-20' }] }), shows: null },
    { what: 'an amount changed since', books: lateBooks(), shows: '₱1,000.00', since: ({ books }) => void (books.entries[0].entry.amount = 1100) },
    { what: 'a server without the fields', books: lateBooks({}, { older: true }), shows: null },
  ]
  for (const place of DUE_PLACES)
    for (const { what, books, shows, date, since } of cases)
      await test.step(`${place}, ${what}`, async () => {
        const server = await open(page, place, structuredClone(books))
        const row = waterRow(page, place)
        if (shows === null) await expect(row.getByTestId('due-amount')).toHaveCount(0)
        else {
          await expect(row.getByTestId('due-amount')).toHaveText(shows)
          await openDetails(row)
          await expect(factOf(page, 'Amount')).toHaveText(shows)
          if (date !== undefined) await expect(factOf(page, 'Due')).toContainText(date)
          await close(page)
        }
        if (date !== undefined) await expect(row.getByTestId('due-date')).toHaveText(date)
        since?.(server)
        await main(row).click()
        await expect(form(page)).toBeVisible()
        await expect(saveToast(page)).toHaveCount(0)
        expect(server.tries).toHaveLength(0)
      })
})

test('a viewer on Home has no Mark paid on the row or in its details', async ({ page }) => {
  const none = { can_edit: false, can_delete: false, can_post: false, can_revert: false, can_tag: false }
  for (const can of [true, false]) {
    await open(page, 'Home', waterBooks(joint(water(can ? {} : { permissions: none })), { readOnly: !can }))
    const row = waterRow(page, 'Home')
    await expect(main(row)).toHaveCount(can ? 1 : 0)
    await expect(row.getByTestId('due-more')).toHaveCount(can && !onPhone(page) ? 1 : 0)
    // With its entry read, nothing more is to come.
    const read = page.waitForResponse(BILL_READ)
    const details = await openDetails(row)
    await (await read).finished()
    await page.waitForLoadState('networkidle')
    await expect(factOf(page, 'Fixed or estimate')).toHaveText('Fixed')
    for (const choice of ['Mark paid', 'Change amount or account', 'Change date']) await expect(details.getByRole('button', { name: choice, exact: true })).toHaveCount(can ? 1 : 0)
  }
})

test('the other payment buttons ask and send what they did', async ({ page }) => {
  test.setTimeout(120_000)
  const soon = '2026-03-15'
  const sent = { occurrence_date: wire(soon), transaction_date: wire(TODAY), confirmed_due_date: soon, confirmed_amount: WATER.amount }
  /** The form is there before anything is read, as one press would first. */
  const opensAtOnce = async (press: () => Promise<void>): Promise<void> => {
    const reads = await holdReads(page, BILL_READ)
    await press()
    await expect(form(page)).toBeVisible()
    reads.answer()
  }
  /** Presses the row's main button, which asks, and sends the form as it is. */
  const asks = async (server: PayServer, row: Locator, button: Locator): Promise<Record<string, unknown>> => {
    await opensAtOnce(() => main(row).click())
    expect(server.tries).toHaveLength(0)
    await endDoublePress(page)
    await button.click()
    await expect(form(page)).toHaveCount(0)
    await expect.poll(() => server.tries.length).toBe(1)
    await expect(undo(page)).toHaveCount(0)
    return bodies(server)[0]
  }
  const dated = (over: Partial<FullBudgetEntry>): Partial<Books> => waterBooks(water({ next_occurrence: `${soon}T00:00:00`, ...over }), { days: [{ day: soon }, { day: '2026-04-15' }] })
  const missedSent = { occurrence_date: wire(LATE), transaction_date: wire(LATE), confirmed_due_date: LATE, confirmed_amount: WATER.amount }

  await test.step('Mark received', async () => {
    const server = await open(page, 'Home', dated({ entry_type: 'income', kind: null, settlement: null }))
    await expect(main(waterRow(page, 'Home'))).toHaveAccessibleName(/^Mark received/)
    expect(await asks(server, waterRow(page, 'Home'), submit(page))).toEqual({ ...sent, amount: WATER.amount })
  })
  await test.step('Charged', async () => {
    const server = await serverIn(page, 'Plans', dated({ account_id: CARD, kind: 'subscription', billing_kind: 'subscription' }))
    await goTo(page, 'Plans')
    await filterDue(page, 'subscriptions')
    const row = page.getByTestId('due-panel-subscriptions').getByTestId('due-row').filter({ hasText: WATER.name })
    await expect(main(row)).toHaveAccessibleName(/^Charged/)
    expect(await asks(server, row, page.getByTestId('mark-paid-charged'))).toEqual({ occurrence_date: wire(soon), transaction_date: wire(TODAY), is_posted: false })
  })
  await test.step('Pay', async () => {
    const server = await open(page, 'Home', { ...waterBooks(), debts: [{ accountId: CARD, name: 'HSBC Red Mastercard', source: 'statement', marker: 'card-1', items: [{ due_date: '2026-03-13', amount: 4000 }] }] })
    const row = page.getByTestId('due-next').getByTestId('due-row').filter({ hasText: 'HSBC Red Mastercard statement' })
    await expect(main(row)).toHaveAccessibleName(/^Pay/)
    await main(row).click()
    await expect(page.getByRole('dialog')).toBeVisible()
    expect(server.tries).toHaveLength(0)
  })
  // One missed date of what is no cash bill has no amount on its row, and asks.
  for (const [what, over, name, button, body] of [
    ['a missed income', { entry_type: 'income', kind: null, settlement: null }, /^Mark received/, 'mark-paid-submit', { ...missedSent, amount: WATER.amount }],
    ['a missed transfer', { transfer_to_account_id: 13, kind: null }, /^Mark paid/, 'mark-paid-submit', missedSent],
    ['a missed card bill', { account_id: CARD, kind: 'bill', billing_kind: 'bill' }, /^Charged/, 'mark-paid-charged', { occurrence_date: wire(LATE), transaction_date: wire(LATE), amount: WATER.amount, is_posted: false }],
  ] as const)
    await test.step(what, async () => {
      const server = await open(page, 'Home', lateBooks(over))
      const row = waterRow(page, 'Home')
      await expect(row.getByTestId('due-amount')).toHaveCount(0)
      await expect(main(row)).toHaveAccessibleName(name)
      expect(await asks(server, row, page.getByTestId(button))).toEqual(body)
    })
  await test.step('All recurring entries', async () => {
    const one = await serverIn(page, 'All recurring entries', waterBooks())
    await goTo(page, 'All recurring entries')
    await opensAtOnce(() => pay(page, 'All recurring entries', WATER.name))
    await expect(amount(page)).toHaveValue('1000')
    expect(one.tries).toHaveLength(0)
    await pressSubmit(page)
    await expect(form(page)).toHaveCount(0)
    expect(bodies(one)).toEqual([PAID])
    await expect(saveToast(page)).toHaveCount(0)

    const two = await serverIn(page, 'All recurring entries', waterBooks(water({ next_occurrence: '2026-03-10T00:00:00' }), { days: [{ day: '2026-03-10' }, { day: WATER.day }, { day: WATER.next }] }))
    await goTo(page, 'All recurring entries')
    await pay(page, 'All recurring entries', WATER.name)
    await postAll(page).click()
    await expect(form(page)).toHaveCount(0)
    expect(two.tries.map(({ method, path, body }) => [method, path, body])).toEqual([['POST', `/budget-entries/${two.books.entries[0].entry.id}/materialize-due`, null]])
    expect(two.recorded).toHaveLength(2)
  })
})
