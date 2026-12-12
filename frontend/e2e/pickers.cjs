// Browser checks for the account and category pickers (STU-573, PR 2): the transaction
// form's Account, Destination Account and Category fields. They are compact (STU-580): a
// field with a value is one line until Change opens its panel, and one with no value is
// its open panel: a search box, then rows. A list of 8 or fewer shows its rows flat; a
// longer one shows a Recent group (selected, recent, then group order) ahead of the
// grouped list.
//
// (3) flat at 8, a Recent group at 9; the panel, a pick that closes it with focus on
// Change; (4) each option once in the groups, in Recent, and while searching; (5) a failed
// save focuses the search box and keeps `aria-describedby` on the group, the search box
// and its rows; (6) a saved create or edit writes the recents, a refused save writes
// nothing; (7) at 360 x 740 with the panels open nothing scrolls sideways and every button
// is at least 44 px tall; (8) a non-recent account picked by keyboard only; (a) a recent
// account is one tap; (b) group headings, Recent first, then ACCOUNT_GROUPS order with
// Shared last; (c) "No matches" and the live count. PR 3, the transaction list's filters: (f1) the Accounts filter
// is the account filter, "All accounts" when none is chosen, and sends the picked account_ids; (f2) a
// category name used in two kinds is one choice, selected once, with "All categories" and
// "No category" ahead of the chips; (f3) a selected non-recent account heads the
// filter's Recent group; (f4) Reset filters clears both pickers; (f5) the 50-name cap and its message. Every scenario checks that
// no browser dialog fired.
//
// STU-818: Account and Destination Account are the account dropdown (`AccountSelect`), not compact pickers: a trigger
// that opens a list over the page (its search box, a Recent group of the selected, recent and pinned accounts once
// there are more than 8, then the groups). Scenarios (3) to (8) and (a) to (c) read the account from that list, and
// the Category from its compact picker as before.
//
// STU-820: the transaction list's Accounts filter and a savings tracker's Accounts to aggregate are the account filter
// (`AccountMultiSelect`): a trigger that opens the same list with a checkbox on each row, Clear and Done. Scenarios
// (f1), (f3), (f4) and (g2) read and drive it through ./_picker.cjs (`pick` ticks or clears one account, then Done).
//
// Starts its own API and web app against a throwaway database (./_local_stack.cjs) and
// seeds through the API. Not wired into CI and not part of `pnpm build`. Run steps: see
// ./README.md.
//
// Check kinds: [B] behavioural, [S] structural (a failed one makes the run invalid),
// [G] guard. The script ends with RESULT: k/m and exits 0 only when every check passed,
// 1 when any failed, 2 for setup.
//
// Usage: node frontend/e2e/pickers.cjs [scenario]
const { startLocalStack } = require('./_local_stack.cjs')
const h = require('./_smooth.cjs')
const d = require('./_dialogs.cjs')
const { pick, chipOf, openAccountList, accountShown, accountOptions, accountsShown, clearAccounts } = require('./_picker.cjs')

const playwrightPath = process.env.PLAYWRIGHT_PATH || 'playwright'
let chromium
try {
  ;({ chromium } = require(playwrightPath))
} catch {
  console.error(`Cannot load Playwright from "${playwrightPath}". Set PLAYWRIGHT_PATH (see frontend/e2e/README.md).`)
  process.exit(2)
}

const only = process.argv[2]

let stack, client, owner, ownerId, partner, small, filt, cap
/** The owner's 17 writable accounts by name. */
const acct = {}

// Owner's own accounts: every type. Partner shares two more as editor (Shared section).
const OWN = [
  ['P Bdo Savings', 'savings'], ['P Bpi Checking', 'checking'], ['P Union Checking', 'checking'], ['P Wise USD', 'savings', 'USD'],
  ['P Bpi Visa', 'credit'], ['P Metrobank MC', 'credit'], ['P Rcbc JCB', 'credit'],
  ['P GCash', 'e_wallet'], ['P Maya', 'e_wallet'], ['P Café Wallet', 'e_wallet'], ['P Coins Wallet', 'e_wallet'],
  ['P Cash', 'cash'], ['P Petty Cash', 'cash'],
  ['P Car Loan', 'loan'], ['P Home Loan', 'loan'],
]
const SHARED = [['P Joint Household', 'checking'], ['P Joint Card', 'credit']]
const WANT_HEADINGS = ['Debit', 'Credit', 'E-wallet', 'Cash', 'Loan', 'Shared', 'Debit', 'Credit']

const pathOf = (url) => new URL(url).pathname.replace(/\/$/, '')
const isCreate = (r) => r.method() === 'POST' && pathOf(r.url()).endsWith('/transactions')

const formModal = (page, heading) =>
  page.locator('div.fixed').filter({ has: page.getByRole('heading', { name: heading, exact: true }) })
const field = (form, key) => form.locator(`[data-field="${key}"]`)
const control = (modal, key) => modal.locator(`[data-field="${key}"]`)
const toggleOf = (group) => group.locator('[data-picker-toggle]')
// The dialog's pickers are compact (STU-580): a field with a value is one line until Change opens it.
const changeOf = (group) => group.locator('[data-picker-change]')
const reopen = async (group) => {
  if ((await group.locator('[data-picker-change][aria-expanded="false"]').count()) === 1) await changeOf(group).click()
}
const fieldError = (modal, key) => modal.locator(`[data-testid="field-error-${key}"]`)
const isFocused = (locator) => locator.evaluate((el) => el === document.activeElement).catch(() => false)
const activeText = (page) => page.evaluate(() => (document.activeElement?.textContent || document.activeElement?.tagName || '').trim())
/** The option ids rendered in a picker, in DOM order. */
const idsIn = (group) => group.locator('[data-picker-id]').evaluateAll((els) => els.map((el) => el.getAttribute('data-picker-id')))
const dupes = (ids) => ids.filter((id, i) => ids.indexOf(id) !== i)
// A compact panel lists a recent option twice, in Recent and in its group.
const recentOf = (group) => group.locator('[data-picker-group="recent"]')
const groupIdsIn = (group) => group.locator('[data-picker-group]:not([data-picker-group="recent"]) [data-picker-id]').evaluateAll((els) => els.map((el) => el.getAttribute('data-picker-id')))
// The account dropdown (STU-818): `list` is the listbox the trigger opens (`openAccountList`); a recent account is
// listed twice, in Recent and in its group.
const accountSearch = (page) => page.locator('[data-account-select-search]')
const accountIdsIn = (list) => list.locator('[data-account-id]').evaluateAll((els) => els.map((el) => el.getAttribute('data-account-id')))
const accountNamesIn = (list) => list.locator('[data-account-id] [data-account-option-name]').evaluateAll((els) => els.map((el) => el.textContent.trim()))
const accountRecentIdsIn = (list) => list.locator('[data-account-group="recent"] [data-account-id]').evaluateAll((els) => els.map((el) => el.getAttribute('data-account-id')))
const accountGroupIdsIn = (list) => list.locator('[data-account-group]:not([data-account-group="recent"]) [data-account-id]').evaluateAll((els) => els.map((el) => el.getAttribute('data-account-id')))
const accountGroupNamesIn = (list) => list.locator('[data-account-group]:not([data-account-group="recent"]) [data-account-id] [data-account-option-name]').evaluateAll((els) => els.map((el) => el.textContent.trim()))
const accountHeadingsIn = (list) => list.locator('[data-account-group-heading]').evaluateAll((els) => els.map((el) => el.textContent.trim()))
const accountOption = (list, name) => list.locator('[data-account-id]').filter({ has: list.page().locator('[data-account-option-name]', { hasText: new RegExp(`^${name}$`) }) })
const closeAccountList = async (page, trigger) => {
  await page.keyboard.press('Escape')
  await trigger.and(page.locator('[aria-expanded="false"]')).waitFor({ timeout: 5000 })
}

const loanBody = (name) => ({
  name, account_type: 'loan', loan_kind: 'auto', balance: -100000, currency: 'PHP',
  loan_annual_rate: 12, loan_term_months: 24, loan_payment_amount: 5000,
  loan_first_payment_date: new Date(Date.now() + 20 * 86400000).toISOString().slice(0, 10),
})
const accountBody = (name, type, currency = 'PHP') =>
  type === 'loan'
    ? loanBody(name)
    : { name, account_type: type, balance: 1000, currency, ...(type === 'credit' ? { credit_limit: 100000 } : {}) }

/** A fresh signed-in page on Transactions (optionally at a viewport), native dialogs tracked. */
async function openTransactions(browser, user = owner, contextOptions = {}) {
  const { ctx, page } = await h.newPage(browser, contextOptions)
  page.setDefaultTimeout(10000)
  const native = d.trackNativeDialogs(page)
  const creates = []
  page.on('request', (r) => {
    if (isCreate(r)) {
      try { creates.push(JSON.parse(r.postData() || 'null')) } catch { creates.push(null) }
    }
  })
  await h.uiLogin(page, stack, user)
  await page.goto(`${stack.webUrl}/transactions`)
  await page.getByRole('button', { name: 'Add transaction' }).first().waitFor()
  await h.waitQuiet(page)
  return { ctx, page, native, creates }
}

async function openAddForm(page) {
  await page.getByRole('button', { name: 'Add transaction' }).first().click()
  const modal = formModal(page, 'Add transaction')
  await modal.waitFor()
  await h.waitQuiet(page)
  await control(modal, 'account_id').waitFor()
  return modal
}

const submit = async (page, modal) => {
  await modal.getByRole('button', { name: 'Add transaction', exact: true }).click()
  await page.waitForTimeout(300)
  await h.waitQuiet(page)
}

const recentKey = (kind) => `tt:recent:${ownerId}:${kind}`
const readRecent = (page, kind) =>
  page.evaluate((key) => { try { return JSON.parse(localStorage.getItem(key) || 'null') } catch { return 'unreadable' } }, recentKey(kind))
const writeRecent = (page, kind, ids) =>
  page.evaluate(([key, value]) => localStorage.setItem(key, JSON.stringify(value)), [recentKey(kind), ids])

// (3) Flat at 8, a Recent group at 9; the panel and a pick from it.
async function scenario3(browser) {
  console.log('\n=== (3) 8 or fewer stay flat; more get a Recent group ahead of the groups')
  {
    const { ctx, page, native } = await openTransactions(browser, small.user)
    try {
      let modal = await openAddForm(page)
      let group = control(modal, 'account_id')
      // 8 accounts: no Recent group, even with one chosen; every account listed once.
      await pick(group, 'S Account 1')
      let list = await openAccountList(group)
      await h.check('3.flat.no-recent', 'B', async () => {
        const n = [await list.locator('[data-account-group="recent"]').count(), await accountSearch(page).count()]
        return (n[0] === 0 && n[1] === 1) || `recent, search ${JSON.stringify(n)}`
      })
      await h.check('3.flat.all-eight-once', 'B', async () => {
        const all = await client.get(small.user.token, '/accounts/?is_active=true&limit=100')
        const items = Array.isArray(all) ? all : all.items
        const want = items.map((a) => String(a.id)).sort()
        const got = await accountIdsIn(list)
        return (got.length === 8 && JSON.stringify([...got].sort()) === JSON.stringify(want)) || `options ${JSON.stringify(got)}, API ${JSON.stringify(want)}`
      })
      await closeAccountList(page, group)
      await h.check('3.flat.category-transfer-flat', 'B', async () => {
        await modal.getByRole('button', { name: 'Transfer', exact: true }).click()
        const cat = control(modal, 'category_id')
        await reopen(cat)
        const got = { mode: await cat.getAttribute('data-picker'), chips: (await idsIn(cat)).length, first: (await cat.locator('[data-picker-leading]').first().textContent()).trim() }
        return (got.mode === 'flat' && got.chips === 3 && got.first.startsWith('None')) || JSON.stringify(got)
      })
      await modal.getByRole('button', { name: 'Cancel', exact: true }).click()
      await client.post(small.user.token, '/accounts/', accountBody('S Ninth', 'cash'))
      await page.reload()
      await page.getByRole('button', { name: 'Add transaction' }).first().waitFor()
      await h.waitQuiet(page)
      modal = await openAddForm(page)
      group = control(modal, 'account_id')
      // 9 accounts: the chosen one heads a Recent group.
      await pick(group, 'S Account 1')
      list = await openAccountList(group)
      await h.check('3.nine.recent-group', 'B', async () => {
        const got = { recent: (await accountRecentIdsIn(list)).length, groups: (await accountGroupIdsIn(list)).length }
        return (got.recent === 1 && got.groups === 9) || JSON.stringify(got)
      })
      await closeAccountList(page, group)
    } finally {
      await d.checkNoNativeDialogs(h, '3.small', native)
      await ctx.close()
    }
  }

  const { ctx, page, native } = await openTransactions(browser)
  try {
    const modal = await openAddForm(page)
    const group = control(modal, 'account_id')
    await h.check('3.closed-without-value', 'B', async () => {
      const got = { expanded: await group.getAttribute('aria-expanded'), shown: await accountShown(group) }
      return (got.expanded === 'false' && got.shown === '') || JSON.stringify(got)
    })
    let list = await openAccountList(group)
    await h.check('3.open-without-recent', 'B', async () => {
      const got = { recent: (await accountRecentIdsIn(list)).length, groups: (await accountGroupIdsIn(list)).length, search: await accountSearch(page).count() }
      return (got.recent === 0 && got.groups === 17 && got.search === 1) || JSON.stringify(got)
    })
    await accountOption(list, 'P Home Loan').first().click()
    await h.check('3.pick-closes', 'B', async () => {
      const got = { expanded: await group.getAttribute('aria-expanded'), shown: await accountShown(group), hint: ((await group.locator('[data-account-option-currency]').textContent()) || '').trim() }
      return (got.expanded === 'false' && got.shown === 'P Home Loan' && got.hint === 'PHP') || JSON.stringify(got)
    })
    await h.check('3.focus-on-trigger', 'B', async () => (await isFocused(group)) || `active ${await activeText(page)}`)
    list = await openAccountList(group)
    await h.check('3.picked-selected-first', 'B', async () => {
      const ids = await accountIdsIn(list)
      const first = list.locator('[data-account-id]').first()
      return ((await first.getAttribute('aria-selected')) === 'true' && ids[0] === String(acct['P Home Loan'].id)) || `rows ${JSON.stringify(await accountNamesIn(list))}`
    })
    await closeAccountList(page, group)
    await h.check('3.recording-in', 'B', async () => {
      const text = await modal.getByText(/^Recording in /).textContent().catch(() => '')
      return text.includes('PHP') || `recording line ${JSON.stringify(text)}`
    })
    // The category picker: 15 expense categories, "Uncategorized" first.
    const cat = control(modal, 'category_id')
    await reopen(cat)
    await h.check('3.category-open', 'B', async () => {
      const got = {
        mode: await cat.getAttribute('data-picker'),
        first: (await cat.locator('[data-picker-leading]').first().textContent()).trim(),
        recent: await recentOf(cat).count(),
        groups: (await groupIdsIn(cat)).length,
      }
      return (got.mode === 'expanded' && got.first.startsWith('Uncategorized') && got.recent === 1 && got.groups === 15) || JSON.stringify(got)
    })
    await pick(cat, 'Travel')
    await reopen(cat)
    await h.check('3.category-picked', 'B', async () =>
      (await chipOf(cat, 'Travel').first().getAttribute('data-selected')) === 'true' && (await cat.getAttribute('data-picker')) === 'expanded' || 'Travel not selected in the open panel')
    await chipOf(cat, 'Uncategorized').click()
    await reopen(cat)
    await h.check('3.uncategorized-leading', 'B', async () =>
      (await chipOf(cat, 'Uncategorized').getAttribute('data-selected')) === 'true' || 'Uncategorized not selected')
    // The destination: tap again clears.
    await modal.getByRole('button', { name: 'Transfer', exact: true }).click()
    const dest = control(modal, 'transfer_to_account_id')
    list = await openAccountList(dest)
    await h.check('3.destination-excludes-source', 'B', async () => {
      const names = await accountGroupNamesIn(list)
      return (names.length === 16 && !names.includes('P Home Loan')) || `destination options ${names.length}: ${JSON.stringify(names)}`
    })
    await closeAccountList(page, dest)
    await pick(dest, 'P Maya')
    list = await openAccountList(dest)
    const maya = accountOption(list, 'P Maya').first()
    await h.check('3.destination-picked', 'B', async () => (await maya.getAttribute('aria-selected')) === 'true' || 'P Maya not selected')
    await maya.click()
    await h.check('3.destination-cleared-on-retap', 'B', async () => {
      const got = { expanded: await dest.getAttribute('aria-expanded'), shown: await accountShown(dest) }
      return (got.expanded === 'false' && got.shown === '') || JSON.stringify(got)
    })
  } finally {
    await d.checkNoNativeDialogs(h, '3', native)
    await ctx.close()
  }
}

// (4) Each option is once in the groups, once in Recent, and once while searching (Recent hidden).
async function scenario4(browser) {
  console.log('\n=== (4) Each option is rendered once per list')
  const { ctx, page, native } = await openTransactions(browser)
  try {
    await writeRecent(page, 'account', [acct['P Maya'].id, acct['P Cash'].id])
    await page.reload()
    await page.getByRole('button', { name: 'Add transaction' }).first().waitFor()
    await h.waitQuiet(page)
    const modal = await openAddForm(page)
    const group = control(modal, 'account_id')
    await pick(group, 'P Maya')
    const list = await openAccountList(group)
    const states = {}
    states.recent = await accountRecentIdsIn(list)
    states.expanded = await accountGroupIdsIn(list)
    await accountSearch(page).fill('p')
    states.search = await accountIdsIn(list)
    await closeAccountList(page, group)
    const cat = control(modal, 'category_id')
    await reopen(cat)
    states.categories = await groupIdsIn(cat)
    for (const [name, ids] of Object.entries(states)) {
      await h.check(`4.${name}.unique`, 'B', async () => dupes(ids).length === 0 || `duplicates ${JSON.stringify(dupes(ids))}`)
    }
    await h.check('4.expanded.complete', 'B', async () => states.expanded.length === 17 || `${states.expanded.length} chips`)
    await h.check('4.categories.complete', 'B', async () => states.categories.length === 15 || `${states.categories.length} chips`)
    await h.check('4.search.complete-without-recent', 'B', async () => states.search.length === 17 || `${states.search.length} rows while searching "p"`)
    await h.check('4.recent.selected-and-recents-once', 'B', async () => {
      const [maya, cash] = [String(acct['P Maya'].id), String(acct['P Cash'].id)]
      // STU-818: Recent is the selected, recent and pinned accounts only, with no group-order fill.
      return (states.recent[0] === maya && states.recent[1] === cash && states.recent.length === 2) || `recent ${JSON.stringify(states.recent)}`
    })
  } finally {
    await d.checkNoNativeDialogs(h, '4', native)
    await ctx.close()
  }
}

// (5) A failed save focuses the account trigger; aria-describedby on the trigger and, open, its search box.
async function scenario5(browser) {
  console.log('\n=== (5) No account: the error focuses the account trigger')
  const { ctx, page, native, creates } = await openTransactions(browser)
  try {
    const modal = await openAddForm(page)
    const group = control(modal, 'account_id')
    await control(modal, 'description').fill('Picker five')
    await control(modal, 'amount').fill('12')
    for (const state of ['first', 'again']) {
      await submit(page, modal)
      await fieldError(modal, 'account_id').waitFor({ timeout: 3000 }).catch(() => {})
      await h.check(`5.${state}.message`, 'B', async () => {
        const text = ((await fieldError(modal, 'account_id').textContent().catch(() => '')) || '').trim()
        return text === 'Please select an account for this transaction.' || `error ${JSON.stringify(text)}`
      })
      await h.check(`5.${state}.focus-trigger`, 'B', async () => (await isFocused(group)) || `active ${await activeText(page)}`)
      await h.check(`5.${state}.described`, 'B', async () => {
        const errorId = await fieldError(modal, 'account_id').getAttribute('id')
        const got = { trigger: await group.getAttribute('aria-describedby'), invalid: await group.getAttribute('aria-invalid') }
        await openAccountList(group)
        got.search = await accountSearch(page).getAttribute('aria-describedby')
        await closeAccountList(page, group)
        return (!!errorId && got.trigger === errorId && got.search === errorId && got.invalid === 'true') || `${JSON.stringify(got)}, error ${errorId}`
      })
      if (state === 'first') await control(modal, 'description').focus()
    }
    await h.check('5.no-post', 'B', async () => creates.length === 0 || `${creates.length} POST(s)`)
    // A transfer with no destination focuses the destination's trigger.
    await pick(group, 'P Bpi Checking')
    await modal.getByRole('button', { name: 'Transfer', exact: true }).click()
    await submit(page, modal)
    const dest = control(modal, 'transfer_to_account_id')
    await fieldError(modal, 'transfer_to_account_id').waitFor({ timeout: 3000 }).catch(() => {})
    await h.check('5.destination.focus-trigger', 'B', async () => (await isFocused(dest)) || `active ${await activeText(page)}`)
    await pick(dest, 'P Maya')
    await h.check('5.destination.cleared-on-pick', 'B', async () =>
      (await fieldError(modal, 'transfer_to_account_id').count()) === 0 || 'the destination error is still shown')
  } finally {
    await d.checkNoNativeDialogs(h, '5', native)
    await ctx.close()
  }
}

// (6) Recents: written after a saved create or edit, never after a refused save.
async function scenario6(browser) {
  console.log('\n=== (6) A saved create or edit writes the recents; a refused save writes nothing')
  const { ctx, page, native, creates } = await openTransactions(browser)
  try {
    await h.check('6.empty-at-start', 'S', async () => {
      const got = [await readRecent(page, 'account'), await readRecent(page, 'category')]
      return (got[0] === null && got[1] === null) || JSON.stringify(got)
    })
    // A refused save writes nothing.
    let modal = await openAddForm(page)
    await control(modal, 'description').fill('Picker refused')
    await pick(control(modal, 'account_id'), 'P Rcbc JCB')
    await pick(control(modal, 'category_id'), 'Travel')
    await control(modal, 'amount').fill('30')
    const fail = await h.failWith(page, isCreate, 500, { times: 1 })
    await submit(page, modal)
    // STU-605: the save runs in the background; the refusal comes back as a failed toast.
    const failed = page.locator('[data-testid="save-toast"][data-state="failed"]').filter({ hasText: 'Picker refused' })
    await failed.waitFor({ timeout: 10000 }).catch(() => {})
    await fail.stop()
    await h.check('6.refused.sent', 'S', async () => fail.failed === 1 || `${fail.failed} refused`)
    await h.check('6.refused.nothing-written', 'B', async () => {
      const got = [await readRecent(page, 'account'), await readRecent(page, 'category')]
      return (got[0] === null && got[1] === null) || JSON.stringify(got)
    })
    // The same save sent again (the toast's Retry): account and category written.
    await failed.locator('[data-testid="save-toast-retry"]').click()
    await page.locator('[data-testid="save-toast"][data-state="saved"]').filter({ hasText: 'Picker refused' }).waitFor({ timeout: 10000 }).catch(() => {})
    await h.waitQuiet(page)
    await h.check('6.create.written', 'B', async () => {
      const got = [await readRecent(page, 'account'), await readRecent(page, 'category')]
      const travel = (await client.get(owner.token, '/categories/')).find((c) => c.name === 'Travel')
      return (JSON.stringify(got[0]) === JSON.stringify([acct['P Rcbc JCB'].id]) && JSON.stringify(got[1]) === JSON.stringify([travel.id])) || JSON.stringify(got)
    })
    // A transfer: the source newest, then the destination.
    modal = await openAddForm(page)
    await modal.getByRole('button', { name: 'Transfer', exact: true }).click()
    await control(modal, 'description').fill('Picker transfer')
    await pick(control(modal, 'account_id'), 'P GCash')
    await pick(control(modal, 'transfer_to_account_id'), 'P Petty Cash')
    await control(modal, 'amount').fill('40')
    await submit(page, modal)
    await modal.waitFor({ state: 'detached', timeout: 6000 }).catch(() => {})
    await h.waitQuiet(page)
    await h.check('6.transfer.written', 'B', async () => {
      const got = await readRecent(page, 'account')
      const want = [acct['P GCash'].id, acct['P Petty Cash'].id, acct['P Rcbc JCB'].id]
      return JSON.stringify(got) === JSON.stringify(want) || `account recents ${JSON.stringify(got)}, want ${JSON.stringify(want)}`
    })
    await h.check('6.creates', 'S', async () => creates.length === 3 || `${creates.length} POST(s)`)
    // An edit that moves the row to another account.
    await page.locator('article[data-transaction-id]').filter({ hasText: 'Picker refused' }).first().click()
    const actions = formModal(page, 'Transaction actions')
    await actions.waitFor()
    await h.waitQuiet(page)
    await actions.getByRole('button', { name: 'Edit transaction', exact: true }).click()
    const edit = formModal(page, 'Edit transaction')
    await edit.waitFor()
    await h.waitQuiet(page)
    await pick(control(edit, 'account_id'), 'P Coins Wallet')
    await edit.getByRole('button', { name: /^(Update|Save)/ }).first().click()
    await edit.waitFor({ state: 'detached', timeout: 6000 }).catch(() => {})
    await h.waitQuiet(page)
    await h.check('6.edit.written', 'B', async () => {
      const got = await readRecent(page, 'account')
      return (Array.isArray(got) && got[0] === acct['P Coins Wallet'].id) || `account recents ${JSON.stringify(got)}`
    })
  } finally {
    await d.checkNoNativeDialogs(h, '6', native)
    await ctx.close()
  }
}

// (7) Phone: 360 x 740, the lists open, no sideways scroll, every button and row at least 44 px tall.
async function scenario7(browser) {
  console.log('\n=== (7) 360 x 740: no sideways scroll and 44 px targets with the lists open')
  const { ctx, page, native } = await openTransactions(browser, owner, { viewport: { width: 360, height: 740 }, hasTouch: true, isMobile: true })
  try {
    const modal = await openAddForm(page)
    const group = control(modal, 'account_id')
    const cat = control(modal, 'category_id')
    const measure = async () => page.evaluate(() => {
      const wide = []
      const doc = document.scrollingElement
      if (doc.scrollWidth > doc.clientWidth + 1) wide.push(`document ${doc.scrollWidth}>${doc.clientWidth}`)
      for (const el of document.querySelectorAll('div.fixed, div.fixed *')) {
        const style = getComputedStyle(el)
        if (['auto', 'scroll'].includes(style.overflowX) && el.scrollWidth > el.clientWidth + 1) wide.push(`${el.tagName}.${el.className} ${el.scrollWidth}>${el.clientWidth}`)
      }
      // The compact category picker, and the account dropdown's trigger and, open, its sheet (STU-818).
      const targets = [...document.querySelectorAll('[data-picker] button, [data-account-select-trigger], [data-account-select-sheet] [role="option"], [data-account-select-sheet] button')]
      const outside = targets.filter((b) => {
        const r = b.getBoundingClientRect()
        return r.left < -0.5 || r.right > window.innerWidth + 0.5
      }).map((b) => b.textContent.trim())
      const short = targets
        .map((b) => ({ name: b.textContent.trim(), h: b.getBoundingClientRect().height }))
        .filter((x) => x.h < 44)
      return { wide, outside, short, n: targets.length }
    })
    // The account's list is a sheet on a phone (modal: one list open at a time); the category opens with Change.
    for (const state of ['account-open', 'category-open']) {
      if (state === 'account-open') await openAccountList(group)
      else {
        await page.locator('[data-account-select-done]').click()
        await group.and(page.locator('[aria-expanded="false"]')).waitFor({ timeout: 5000 })
        await reopen(cat)
      }
      const got = await measure()
      await h.check(`7.${state}.no-sideways-scroll`, 'B', async () =>
        (got.wide.length === 0 && got.outside.length === 0) || `wide ${JSON.stringify(got.wide)}, outside ${JSON.stringify(got.outside)}`)
      await h.check(`7.${state}.buttons-44px`, 'B', async () =>
        (got.n > 0 && got.short.length === 0) || `${got.short.length} of ${got.n} below 44 px: ${JSON.stringify(got.short.slice(0, 5))}`)
      if (state === 'account-open') {
        await h.check('7.account-open.sheet-all-17', 'S', async () => {
          const n = [await page.locator('[data-account-select-sheet]').count(), (await accountGroupIdsIn(page.locator('[data-account-select-sheet] [role="listbox"]'))).length]
          return (n[0] === 1 && n[1] === 17) || `sheet, options ${JSON.stringify(n)}`
        })
      }
    }
    await pick(group, 'P Joint Card')
    await h.check('7.tap-picks', 'B', async () => (await accountShown(group)) === 'P Joint Card' || `shows ${await accountShown(group)}`)
  } finally {
    await d.checkNoNativeDialogs(h, '7', native)
    await ctx.close()
  }
}

// (8) Keyboard only: Tab to the account trigger, Enter opens it, typing filters, Escape closes, Enter picks.
async function scenario8(browser) {
  console.log('\n=== (8) Keyboard only: a non-recent account by Tab, Enter and typing')
  const { ctx, page, native, creates } = await openTransactions(browser)
  try {
    const modal = await openAddForm(page)
    const group = control(modal, 'account_id')
    const search = accountSearch(page)
    await control(modal, 'description').focus()
    await page.keyboard.type('Picker keys')
    let reached = false
    for (let i = 0; i < 12 && !reached; i++) {
      await page.keyboard.press('Tab')
      reached = await isFocused(group)
    }
    await h.check('8.tab-reaches-trigger', 'B', async () => reached || `active ${await activeText(page)}`)
    await page.keyboard.press('Enter')
    await search.waitFor({ timeout: 5000 }).catch(() => {})
    await h.check('8.enter-opens-with-focus-in-search', 'B', async () =>
      ((await group.getAttribute('aria-expanded')) === 'true' && (await isFocused(search))) || `active ${await activeText(page)}`)
    // Escape closes the list only: nothing chosen, the dialog stays, focus back on the trigger.
    await page.keyboard.type('zz')
    await page.keyboard.press('Escape')
    await h.check('8.escape-closes-list-only', 'B', async () => {
      const got = { expanded: await group.getAttribute('aria-expanded'), shown: await accountShown(group), modal: await modal.count(), focus: await isFocused(group) }
      return (got.expanded === 'false' && got.shown === '' && got.modal === 1 && got.focus) || JSON.stringify(got)
    })
    // ArrowDown opens it too; typing filters to one match and Enter picks it.
    await page.keyboard.press('ArrowDown')
    await search.waitFor({ timeout: 5000 }).catch(() => {})
    await page.keyboard.type('metro')
    await page.keyboard.press('Enter')
    await h.check('8.enter-picks', 'B', async () => {
      const got = { expanded: await group.getAttribute('aria-expanded'), shown: await accountShown(group) }
      return (got.expanded === 'false' && got.shown === 'P Metrobank MC') || JSON.stringify(got)
    })
    await h.check('8.focus-on-trigger', 'B', async () => (await isFocused(group)) || `active ${await activeText(page)}`)
    await h.check('8.no-submit', 'B', async () => creates.length === 0 || `${creates.length} POST(s) from Enter`)
  } finally {
    await d.checkNoNativeDialogs(h, '8', native)
    await ctx.close()
  }
}

// (a) A recent account is one tap, with no expansion.
async function scenarioA(browser) {
  console.log('\n=== (a) A recent account is selected with one tap and no expansion')
  const { ctx, page, native } = await openTransactions(browser)
  try {
    let modal = await openAddForm(page)
    await control(modal, 'description').fill('Picker recent')
    await pick(control(modal, 'account_id'), 'P Petty Cash')
    await control(modal, 'amount').fill('15')
    await submit(page, modal)
    await modal.waitFor({ state: 'detached', timeout: 6000 }).catch(() => {})
    await h.waitQuiet(page)
    modal = await openAddForm(page)
    const group = control(modal, 'account_id')
    const list = await openAccountList(group)
    await h.check('a.recent-first-in-recent', 'B', async () => {
      const got = { recent: await list.locator('[data-account-group="recent"] [data-account-option-name]').evaluateAll((els) => els.map((el) => el.textContent.trim())), first: (await accountNamesIn(list))[0] }
      return (JSON.stringify(got.recent) === JSON.stringify(['P Petty Cash']) && got.first === 'P Petty Cash') || JSON.stringify(got)
    })
    await list.locator('[data-account-group="recent"] [data-account-id]').first().click()
    await h.check('a.one-tap', 'B', async () => {
      const got = { shown: await accountShown(group), expanded: await group.getAttribute('aria-expanded') }
      return (got.shown === 'P Petty Cash' && got.expanded === 'false') || JSON.stringify(got)
    })
  } finally {
    await d.checkNoNativeDialogs(h, 'a', native)
    await ctx.close()
  }
}

// (b) Group headings: ACCOUNT_GROUPS order (Recent first once there is one), Shared last with its own type groups; names sorted.
async function scenarioB(browser) {
  console.log('\n=== (b) Group headings in order, Recent first, Shared last, names sorted inside a group')
  const { ctx, page, native } = await openTransactions(browser)
  try {
    const modal = await openAddForm(page)
    const group = control(modal, 'account_id')
    const list = await openAccountList(group)
    // STU-818: no account chosen, recent or pinned yet, so no Recent group.
    await h.check('b.headings', 'B', async () => {
      const got = await accountHeadingsIn(list)
      return JSON.stringify(got) === JSON.stringify(WANT_HEADINGS) || `headings ${JSON.stringify(got)}`
    })
    await h.check('b.shared-nested', 'B', async () => {
      const got = await list.locator('[data-account-group="shared"] [data-account-option-name]').evaluateAll((els) => els.map((el) => el.textContent.trim()))
      return JSON.stringify(got) === JSON.stringify(['P Joint Household', 'P Joint Card']) || `shared ${JSON.stringify(got)}`
    })
    await h.check('b.sorted-in-group', 'B', async () => {
      const got = await list.locator('[data-account-group="e_wallet"] [data-account-option-name]').evaluateAll((els) => els.map((el) => el.textContent.trim()))
      return JSON.stringify(got) === JSON.stringify(['P Café Wallet', 'P Coins Wallet', 'P GCash', 'P Maya']) || `e-wallet ${JSON.stringify(got)}`
    })
    await h.check('b.group-labelled', 'B', async () => {
      const label = await list.locator('[data-account-group="credit"] > [role="group"]').evaluate((el) =>
        document.getElementById(el.getAttribute('aria-labelledby') || '')?.textContent?.trim() ?? null)
      return label === 'Credit' || `credit group label ${label}`
    })
    await h.check('b.currency-hint', 'B', async () => {
      const text = ((await accountOption(list, 'P Wise USD').first().locator('[data-account-option-currency]').textContent()) || '').trim()
      return text === 'USD' || `currency ${JSON.stringify(text)}`
    })
    await closeAccountList(page, group)
    await h.check('b.category-no-heading', 'B', async () => {
      const cat = control(modal, 'category_id')
      await reopen(cat)
      const n = await cat.locator('[data-picker-heading]:not([data-picker-heading="recent"])').count()
      return n === 0 || `${n} headings for one kind`
    })
  } finally {
    await d.checkNoNativeDialogs(h, 'b', native)
    await ctx.close()
  }
}

// (c) Search: the live count, "No matches", accents, and empty groups hidden.
async function scenarioC(browser) {
  console.log('\n=== (c) Search: the live count and "No matches"')
  const { ctx, page, native } = await openTransactions(browser)
  try {
    const modal = await openAddForm(page)
    const group = control(modal, 'account_id')
    const list = await openAccountList(group)
    const search = accountSearch(page)
    const live = page.locator('[data-account-select-status]')
    await h.check('c.live-polite', 'B', async () => (await live.getAttribute('aria-live')) === 'polite' || 'not aria-live=polite')
    const cases = [
      ['bpi', '2 matches', ['P Bpi Checking', 'P Bpi Visa'], ['Debit', 'Credit']],
      ['cafe', '1 match', ['P Café Wallet'], ['E-wallet']],
      ['joint', '2 matches', ['P Joint Household', 'P Joint Card'], ['Shared', 'Debit', 'Credit']],
      ['zzz', 'No matches', [], []],
    ]
    for (const [q, text, names, headings] of cases) {
      await search.fill(q)
      await h.check(`c.${q}`, 'B', async () => {
        const got = {
          text: ((await live.textContent()) || '').trim(),
          names: await accountNamesIn(list),
          headings: await accountHeadingsIn(list),
        }
        const ok = got.text === text && JSON.stringify(got.names) === JSON.stringify(names) && JSON.stringify(got.headings) === JSON.stringify(headings)
        return ok || JSON.stringify(got)
      })
    }
    await search.fill('')
    await h.check('c.cleared', 'B', async () => {
      // STU-818: no account chosen, recent or pinned, so no Recent group.
      const got = { text: ((await live.textContent()) || '').trim(), n: (await accountGroupIdsIn(list)).length, recent: await list.locator('[data-account-group="recent"]').count() }
      return (got.text === '' && got.n === 17 && got.recent === 0) || JSON.stringify(got)
    })
  } finally {
    await d.checkNoNativeDialogs(h, 'c', native)
    await ctx.close()
  }
}

// ---- PR 3: the transaction list's filters (Accounts, Categories) ----------------------------

const listRequests = (page) => {
  const seen = []
  page.on('request', (r) => {
    if (r.method() === 'GET' && pathOf(r.url()).endsWith('/transactions')) {
      const u = new URL(r.url())
      seen.push({ accounts: u.searchParams.getAll('account_ids'), names: u.searchParams.getAll('category_names'), none: u.searchParams.get('uncategorized') })
    }
  })
  return seen
}
const filterGroup = (page, key) => page.locator(`[data-field="${key}"]`)
const filtersTab = async (page) => {
  await page.getByRole('button', { name: 'Filters', exact: true }).click()
  await h.waitQuiet(page)
  await filterGroup(page, 'filter_accounts').waitFor()
}
const selectedIn = (group) => group.locator('[data-picker-id][data-selected="true"]').evaluateAll((els) => els.map((el) => el.getAttribute('data-picker-id')))
const lastReq = (seen) => seen[seen.length - 1]
const sameSet = (a, b) => JSON.stringify([...a].sort()) === JSON.stringify([...b].sort())
async function openFilters(browser) {
  const t = await openTransactions(browser, filt.user)
  t.seen = listRequests(t.page)
  await filtersTab(t.page)
  return t
}

// (f1) The Accounts filter: the account filter, "All accounts" when none is chosen, and the account_ids on the wire.
async function scenarioF1(browser) {
  console.log('\n=== (f1) Accounts filter: the account filter (pick several); account_ids on the wire')
  const { ctx, page, native, seen } = await openFilters(browser)
  try {
    const group = filterGroup(page, 'filter_accounts')
    await h.check('f1.closed-reads-all-accounts', 'B', async () => {
      const got = { multi: await group.getAttribute('data-account-multi'), shown: await accountsShown(group), offered: (await accountOptions(group)).length }
      return (got.multi !== null && got.shown === 'All accounts' && got.offered === 10) || JSON.stringify(got)
    })
    await pick(group, 'F Wise USD')
    await h.waitQuiet(page)
    await pick(group, 'F Maya')
    await h.waitQuiet(page)
    await h.check('f1.two-accounts-on-the-wire', 'B', async () => {
      const want = [String(filt.acct['F Wise USD'].id), String(filt.acct['F Maya'].id)]
      const got = lastReq(seen)
      return (sameSet(got.accounts, want)) || JSON.stringify({ got, want })
    })
    await h.check('f1.trigger-counts-two', 'B', async () => {
      const got = await accountsShown(group)
      return got === '2 accounts' || JSON.stringify(got)
    })
    await pick(group, 'F Wise USD')
    await h.waitQuiet(page)
    await h.check('f1.untick-removes-one', 'B', async () => {
      const got = lastReq(seen).accounts
      return sameSet(got, [String(filt.acct['F Maya'].id)]) || JSON.stringify(got)
    })
    await clearAccounts(group)
    await h.waitQuiet(page)
    await h.check('f1.clear-means-all-accounts', 'B', async () => {
      const got = { req: lastReq(seen).accounts, shown: await accountsShown(group) }
      return (got.req.length === 0 && got.shown === 'All accounts') || JSON.stringify(got)
    })
  } finally {
    await d.checkNoNativeDialogs(h, 'f1', native)
    await ctx.close()
  }
}

// ---- PR 4: the allocation form (C6 tracked categories, C7 accounts to aggregate) ----

const isAllocationCreate = (r) => r.method() === 'POST' && pathOf(r.url()).endsWith('/allocations')
const budgetForm = (page) => page.locator('form').filter({ has: page.getByRole('button', { name: 'Create budget envelope' }) })
const savingsForm = (page) => page.locator('form').filter({ has: page.getByRole('button', { name: 'Create savings tracker' }) })
const headingsOf = (group) => group.locator('[data-picker-heading]').evaluateAll((els) => els.map((el) => el.textContent.trim()))

async function openAllocationForm(browser, tab, formOf) {
  const { ctx, page } = await h.newPage(browser)
  page.setDefaultTimeout(10000)
  const native = d.trackNativeDialogs(page)
  const creates = []
  page.on('request', (r) => {
    if (isAllocationCreate(r)) {
      try { creates.push(JSON.parse(r.postData() || 'null')) } catch { creates.push(null) }
    }
  })
  await h.uiLogin(page, stack, owner)
  await page.goto(`${stack.webUrl}/allocations`)
  await page.getByRole('button', { name: tab, exact: true }).waitFor()
  await h.waitQuiet(page)
  await page.getByRole('button', { name: tab, exact: true }).click()
  await h.waitQuiet(page)
  await page.getByRole('button', { name: tab === 'Budgets' ? 'Add budget' : 'Add savings goal' }).click()
  const form = formOf(page)
  await form.waitFor()
  await h.waitQuiet(page)
  return { ctx, page, native, creates, form }
}

// (g1) Tracked categories: grouped by kind, multi select that stays open, ids in the POST body.
async function scenarioG1(browser) {
  console.log('\n=== (g1) Tracked categories: Expense, Income and Transfer headings; the picked category_ids are sent')
  const { ctx, page, native, creates, form } = await openAllocationForm(browser, 'Budgets', budgetForm)
  try {
    const group = control(form, 'category_ids')
    const cats = await client.get(owner.token, '/categories/')
    const idOf = (name) => cats.find((c) => c.name === name).id
    await h.check('g1.collapsed-with-toggle', 'B', async () => {
      const got = { mode: await group.getAttribute('data-picker'), toggle: await toggleOf(group).textContent() }
      return (got.mode === 'collapsed' && /^All 23 categories/.test(got.toggle)) || JSON.stringify(got)
    })
    await pick(group, 'Utilities')
    await pick(group, 'Salary')
    await h.check('g1.headings', 'B', async () => {
      const got = await headingsOf(group)
      return JSON.stringify(got) === JSON.stringify(['Expense', 'Income', 'Transfer']) || `headings ${JSON.stringify(got)}`
    })
    await h.check('g1.stays-open-multi', 'B', async () => {
      const got = { mode: await group.getAttribute('data-picker'), expanded: await toggleOf(group).getAttribute('aria-expanded') }
      return (got.mode === 'expanded' && got.expanded === 'true') || JSON.stringify(got)
    })
    await chipOf(group, 'Debt Payments').click()
    await h.check('g1.selected-marked', 'B', async () => {
      const got = await group.locator('[data-selected="true"]').evaluateAll((els) => els.map((el) => el.childNodes[0].textContent.trim()).sort())
      return JSON.stringify(got) === JSON.stringify(['Debt Payments', 'Salary', 'Utilities']) || `selected ${JSON.stringify(got)}`
    })
    await chipOf(group, 'Salary').click()
    await field(form, 'account_id').selectOption(String(acct['P Bdo Savings'].id))
    await field(form, 'name').fill('Picker G1 envelope')
    await field(form, 'target_amount').fill('1000')
    await form.getByRole('button', { name: 'Create budget envelope' }).click()
    await page.getByLabel('Close allocation modal').waitFor({ state: 'detached', timeout: 6000 }).catch(() => null)
    await h.check('g1.post-body-category-ids', 'B', async () => {
      const ids = creates.length === 1 ? (creates[0]?.configuration?.category_ids ?? null) : null
      const want = [idOf('Utilities'), idOf('Debt Payments')].sort((a, b) => a - b)
      return (Array.isArray(ids) && JSON.stringify([...ids].sort((a, b) => a - b)) === JSON.stringify(want)) || `posts ${creates.length}, body ${JSON.stringify(creates[0])}`
    })
  } finally {
    await d.checkNoNativeDialogs(h, 'g1', native)
    await ctx.close()
  }
}

// (f2) The Categories filter: a name used in two kinds is one choice, selected once.
async function scenarioF2(browser) {
  console.log('\n=== (f2) Categories filter: a name shared across kinds is selected once; All categories and No category')
  const { ctx, page, native, seen } = await openFilters(browser)
  try {
    const group = filterGroup(page, 'filter_categories')
    await h.check('f2.toggle-counts-names-not-rows', 'B', async () => {
      const names = new Set((await client.get(filt.user.token, '/categories/')).filter((c) => c.is_active !== false).map((c) => c.name))
      const text = ((await toggleOf(group).textContent()) || '').trim()
      return text.startsWith(`All ${names.size} categories`) || `toggle "${text}", ${names.size} distinct names`
    })
    await toggleOf(group).click()
    const both = group.locator('[data-picker-id="F Both"]')
    await h.check('f2.listed-under-both-kinds', 'B', async () => {
      const heads = await both.evaluateAll((els) => els.map((el) => el.closest('[data-picker-group]')?.getAttribute('data-picker-group')))
      return (heads.length === 2 && heads.includes('expense') && heads.includes('income')) || JSON.stringify(heads)
    })
    await both.first().click()
    await h.waitQuiet(page)
    await h.check('f2.one-name-on-the-wire', 'B', async () => {
      const got = lastReq(seen)
      return (JSON.stringify(got.names) === JSON.stringify(['F Both'])) || JSON.stringify(got)
    })
    await h.check('f2.both-chips-selected-count-is-one', 'B', async () => {
      const marks = await both.evaluateAll((els) => els.map((el) => el.getAttribute('data-selected')))
      const count = ((await group.locator('[data-picker-count]').textContent()) || '').trim()
      return (JSON.stringify(marks) === '["true","true"]' && count === '1 selected') || JSON.stringify({ marks, count })
    })
    await h.check('f2.active-filter-pill-once', 'B', async () => {
      const n = await page.getByRole('button', { name: 'Remove category filter F Both' }).count()
      return n === 1 || `pills ${n}`
    })
    await both.last().click()
    await h.waitQuiet(page)
    await h.check('f2.second-click-deselects', 'B', async () => {
      const got = { names: lastReq(seen).names, sel: await selectedIn(group) }
      return (got.names.length === 0 && got.sel.length === 0) || JSON.stringify(got)
    })
    const none = group.locator('[data-picker-leading="none"]')
    await none.click()
    await h.waitQuiet(page)
    await h.check('f2.no-category-leading-chip', 'B', async () => {
      const got = { req: lastReq(seen).none, on: await none.getAttribute('data-selected'), all: await group.locator('[data-picker-leading="all"]').isDisabled() }
      return (got.req === 'true' && got.on === 'true' && got.all === false) || JSON.stringify(got)
    })
    await group.locator('[data-picker-leading="all"]').click()
    await h.waitQuiet(page)
    await h.check('f2.all-categories-clears-both', 'B', async () => {
      const got = { req: lastReq(seen), none: await none.getAttribute('data-selected') }
      return (got.req.none === null && got.req.names.length === 0 && got.none === null) || JSON.stringify(got)
    })
  } finally {
    await d.checkNoNativeDialogs(h, 'f2', native)
    await ctx.close()
  }
}

// (f3) A selected filter is never hidden: a non-recent account, once chosen, heads the Recent group (D4).
async function scenarioF3(browser) {
  console.log('\n=== (f3) A non-recent account, once selected, heads the Recent group of the account filter')
  const { ctx, page, native } = await openFilters(browser)
  try {
    const group = filterGroup(page, 'filter_accounts')
    const target = 'F Car Loan'
    const want = String(filt.acct[target].id)
    await h.check('f3.not-recent-at-first', 'B', async () => {
      const list = await openAccountList(group)
      const ids = await accountRecentIdsIn(list)
      await closeAccountList(page, group)
      return !ids.includes(want) || `already recent: ${JSON.stringify(ids)}`
    })
    await pick(group, target)
    await h.waitQuiet(page)
    await h.check('f3.reopened-it-heads-recent-and-is-checked', 'B', async () => {
      const list = await openAccountList(group)
      const ids = await accountRecentIdsIn(list)
      const checked = await list.locator(`[data-account-group="recent"] [data-account-id="${want}"] [data-account-check]`).isChecked()
      await closeAccountList(page, group)
      return (ids[0] === want && checked && (await accountsShown(group)) === '1 account') || JSON.stringify({ ids, checked })
    })
    await h.check('f3.recents-are-read-only', 'B', async () => {
      const got = await page.evaluate((key) => localStorage.getItem(key), `tt:recent:${filt.id}:account`)
      return got === null || `the filter wrote recents: ${JSON.stringify(got)}`
    })
  } finally {
    await d.checkNoNativeDialogs(h, 'f3', native)
    await ctx.close()
  }
}

// (f4) Reset filters clears both pickers and the Active filters pills.
async function scenarioF4(browser) {
  console.log('\n=== (f4) Reset filters clears the account and category pickers')
  const { ctx, page, native, seen } = await openFilters(browser)
  try {
    const accounts = filterGroup(page, 'filter_accounts')
    const cats = filterGroup(page, 'filter_categories')
    await pick(accounts, 'F Wise USD')
    await h.waitQuiet(page)
    await pick(cats, 'F Both')
    await h.waitQuiet(page)
    await cats.locator('[data-picker-leading="none"]').click()
    await h.waitQuiet(page)
    await h.check('f4.filters-active-first', 'B', async () => {
      const got = lastReq(seen)
      const pills = await page.locator('[aria-label="Active filters"] button').count()
      return (got.accounts.length === 1 && got.names.length === 1 && got.none === 'true' && pills >= 2) || JSON.stringify({ got, pills })
    })
    await page.getByRole('button', { name: 'Reset filters' }).click()
    await h.waitQuiet(page)
    await h.check('f4.reset-clears-both-pickers', 'B', async () => {
      const got = {
        req: lastReq(seen),
        accountsShown: await accountsShown(accounts),
        catsSel: await selectedIn(cats),
        allCat: await cats.locator('[data-picker-leading="all"]').getAttribute('data-selected'),
        none: await cats.locator('[data-picker-leading="none"]').getAttribute('data-selected'),
        pills: await page.locator('[aria-label="Active filters"]').count(),
      }
      const ok = got.req.accounts.length === 0 && got.req.names.length === 0 && got.req.none === null && got.accountsShown === 'All accounts' && got.catsSel.length === 0 && got.allCat === 'true' && got.none === null && got.pills === 0
      return ok || JSON.stringify(got)
    })
  } finally {
    await d.checkNoNativeDialogs(h, 'f4', native)
    await ctx.close()
  }
}

// (f5) The 50-name cap and its message still apply.
async function scenarioF5(browser) {
  console.log('\n=== (f5) Categories filter: at most 50 names, with the message')
  const { ctx, page, native } = await openTransactions(browser, cap.user)
  const seen = listRequests(page)
  try {
    await filtersTab(page)
    const group = filterGroup(page, 'filter_categories')
    await toggleOf(group).click()
    const ids = (await idsIn(group)).filter((id) => id.startsWith('C Cap '))
    await h.check('f5.fifty-two-offered', 'S', async () => ids.length === 52 || `chips ${ids.length}`)
    for (const id of ids.slice(0, 51)) await group.locator(`[data-picker-id="${id}"]`).first().click()
    await h.waitQuiet(page)
    await h.check('f5.capped-at-50', 'B', async () => {
      const sel = await selectedIn(group)
      const msg = await page.getByText('You can filter by up to 50 categories at once.').count()
      return (sel.length === 50 && !sel.includes(ids[50]) && msg === 1 && lastReq(seen).names.length === 50) || JSON.stringify({ sel: sel.length, msg, sent: lastReq(seen).names.length })
    })
  } finally {
    await d.checkNoNativeDialogs(h, 'f5', native)
    await ctx.close()
  }
}

// (g2) Accounts to aggregate: the caller's own accounts, grouped, the picked ids sent as account_ids.
async function scenarioG2(browser) {
  console.log('\n=== (g2) Accounts to aggregate: own accounts grouped by type; the picked account_ids are sent')
  const { ctx, page, native, creates, form } = await openAllocationForm(browser, 'Savings', savingsForm)
  try {
    await form.getByRole('button', { name: 'Combined account total' }).click()
    const group = control(form, 'savings_account_ids')
    await group.waitFor()
    await h.check('g2.own-accounts-only', 'B', async () => {
      const got = { multi: await group.getAttribute('data-account-multi'), offered: (await accountOptions(group)).length }
      return (got.multi !== null && got.offered === 15) || JSON.stringify(got)
    })
    // Picked out of fixture order, so the order sent is the order picked.
    await pick(group, 'P Cash')
    await pick(group, 'P Wise USD')
    // Reopened with a selection, the list leads with Recent (the selection at open, D4) before the type groups.
    const list = await openAccountList(group)
    await h.check('g2.recent-first', 'B', async () => {
      const got = {
        first: await list.locator('[data-account-group-heading]').first().getAttribute('data-account-group-heading'),
        lead: await list.locator('[data-account-group="recent"] [data-account-option]').evaluateAll((els) => els.slice(0, 2).map((el) => Number(el.getAttribute('data-account-id')))),
      }
      return (got.first === 'recent' && JSON.stringify(got.lead) === JSON.stringify([acct['P Cash'].id, acct['P Wise USD'].id])) || JSON.stringify(got)
    })
    await h.check('g2.headings', 'B', async () => {
      const got = await list
        .locator('[data-account-group-heading]:not([data-account-group-heading="recent"]) span[id]')
        .evaluateAll((els) => els.map((el) => el.textContent.trim()))
      return JSON.stringify(got) === JSON.stringify(['Debit', 'Credit', 'E-wallet', 'Cash', 'Loan']) || `headings ${JSON.stringify(got)}`
    })
    await closeAccountList(page, group)
    await h.check('g2.no-single-account', 'B', async () => (await field(form, 'account_id').count()) === 0 || 'a single Account select is shown for a combined total')
    await field(form, 'name').fill('Picker G2 tracker')
    await field(form, 'target_amount').fill('5000')
    await form.getByRole('button', { name: 'Create savings tracker' }).click()
    await page.getByLabel('Close allocation modal').waitFor({ state: 'detached', timeout: 6000 }).catch(() => null)
    // The POST body is captured as the request goes out: wait for it before reading it.
    for (let waited = 0; creates.length === 0 && waited < 6000; waited += 100) await page.waitForTimeout(100)
    await h.check('g2.post-body-account-ids', 'B', async () => {
      const ids = creates.length === 1 ? (creates[0]?.configuration?.account_ids ?? null) : null
      // The ids in the order picked.
      const want = [acct['P Cash'].id, acct['P Wise USD'].id]
      return JSON.stringify(ids) === JSON.stringify(want) || `posts ${creates.length}, body ${JSON.stringify(creates[0])}`
    })
  } finally {
    await d.checkNoNativeDialogs(h, 'g2', native)
    await ctx.close()
  }
}

// (g3) A refused save with the picker open focuses a chip, never the picker's toggle.
async function scenarioG3(browser) {
  console.log('\n=== (g3) Error focus with the picker open lands on a chip, not the toggle')
  const { ctx, page, native, creates, form } = await openAllocationForm(browser, 'Budgets', budgetForm)
  try {
    await field(form, 'account_id').selectOption(String(acct['P Bdo Savings'].id))
    await field(form, 'name').fill('Picker G3 envelope')
    await field(form, 'target_amount').fill('1000')
    const group = control(form, 'category_ids')
    await toggleOf(group).click()
    await form.getByRole('button', { name: 'Create budget envelope' }).click()
    const err = page.locator('[data-testid="field-error-category_ids"]')
    await err.waitFor({ timeout: 3000 }).catch(() => null)
    await h.check('g3.error-shown', 'B', async () => (await err.count()) === 1 || 'no category error')
    await h.check('g3.group-and-chips-described', 'B', async () => {
      const got = await group.evaluate((el) => ({
        role: el.getAttribute('role'),
        described: el.getAttribute('aria-describedby'),
        chips: [...el.querySelectorAll('button')].map((b) => b.getAttribute('aria-describedby')),
      }))
      return (got.role === 'group' && got.described === 'allocation-category_ids-error' &&
        got.chips.length > 0 && got.chips.every((c) => c === got.described)) || JSON.stringify(got)
    })
    await h.check('g3.focus-on-a-chip', 'B', async () => {
      const got = await page.evaluate(() => {
        const el = document.activeElement
        return { toggle: el?.hasAttribute('data-picker-toggle') ?? null, chip: el?.hasAttribute('data-picker-id') ?? null }
      })
      return (got.chip === true && got.toggle === false) || `active ${JSON.stringify(got)}`
    })
    await h.check('g3.nothing-sent', 'B', async () => creates.length === 0 || `${creates.length} POST /allocations`)
    // With a category already chosen, the failing field is elsewhere; a selected chip is what a group error would focus.
    await pick(group, 'Utilities')
    await h.check('g3.error-clears-on-pick', 'B', async () => (await err.count()) === 0 || 'the error stayed after a pick')
  } finally {
    await d.checkNoNativeDialogs(h, 'g3', native)
    await ctx.close()
  }
}

async function setup() {
  owner = await h.makeUser(stack, 'pickers')
  partner = await h.makeUser(stack, 'pickpart')
  ownerId = (await client.get(owner.token, '/auth/me')).id
  for (const [name, type, currency] of OWN) acct[name] = await client.post(owner.token, '/accounts/', accountBody(name, type, currency))
  for (const [name, type] of SHARED) {
    acct[name] = await client.post(partner.token, '/accounts/', accountBody(name, type))
    await client.post(partner.token, `/accounts/${acct[name].id}/shares`, { email: owner.email, role: 'editor' })
  }
  const list = await client.get(owner.token, '/accounts/?is_active=true&limit=100')
  const items = Array.isArray(list) ? list : list.items
  const writable = items.filter((a) => a.permissions && a.permissions.can_add_transactions)
  if (writable.length !== 17) throw new Error(`owner has ${writable.length} writable accounts, want 17`)
  const expense = (await client.get(owner.token, '/categories/')).filter((c) => c.kind === 'expense' && c.is_active !== false)
  if (expense.length !== 15) throw new Error(`owner has ${expense.length} expense categories, want 15`)
  const smallUser = await h.makeUser(stack, 'picksmall')
  for (let i = 1; i <= 8; i++) await client.post(smallUser.token, '/accounts/', accountBody(`S Account ${i}`, i % 2 ? 'checking' : 'cash'))
  small = { user: smallUser }
  // The filters' user: 10 accounts (collapsed), and a name used as both an expense and an income category.
  const filterUser = await h.makeUser(stack, 'pickfilt')
  const facct = {}
  for (const [name, type, currency] of [
    ['F Bdo Savings', 'savings'], ['F Bpi Checking', 'checking'], ['F Wise USD', 'savings', 'USD'], ['F Bpi Visa', 'credit'],
    ['F GCash', 'e_wallet'], ['F Maya', 'e_wallet'], ['F Cash', 'cash'], ['F Petty Cash', 'cash'], ['F Car Loan', 'loan'], ['F Home Loan', 'loan'],
  ]) facct[name] = await client.post(filterUser.token, '/accounts/', accountBody(name, type, currency))
  await client.post(filterUser.token, '/categories/', { name: 'F Both', color: '#16a34a', is_expense: true, kind: 'expense' })
  await client.post(filterUser.token, '/categories/', { name: 'F Both', color: '#16a34a', is_expense: false, kind: 'income' })
  const capUser = await h.makeUser(stack, 'pickcap')
  await client.post(capUser.token, '/accounts/', accountBody('C Cap Account', 'cash'))
  for (let i = 1; i <= 52; i++) await client.post(capUser.token, '/categories/', { name: `C Cap ${String(i).padStart(2, '0')}`, color: '#16a34a', is_expense: true, kind: 'expense' })
  cap = { user: capUser }
  filt = { user: filterUser, acct: facct, id: (await client.get(filterUser.token, '/auth/me')).id }
}

const SCENARIOS = [
  ['3', scenario3],
  ['4', scenario4],
  ['5', scenario5],
  ['6', scenario6],
  ['7', scenario7],
  ['8', scenario8],
  ['a', scenarioA],
  ['b', scenarioB],
  ['c', scenarioC],
  ['f1', scenarioF1],
  ['f2', scenarioF2],
  ['f3', scenarioF3],
  ['f4', scenarioF4],
  ['f5', scenarioF5],
  ['g1', scenarioG1],
  ['g2', scenarioG2],
  ['g3', scenarioG3],
]

;(async () => {
  process.on('unhandledRejection', (e) => console.log(`  NOTE unhandled rejection: ${e && e.message ? e.message.split('\n')[0] : e}`))
  stack = await startLocalStack()
  client = h.apiClient(stack)
  const browser = await chromium.launch()
  try {
    await setup()
  } catch (e) {
    console.error('SETUP FAILED', e)
    stack.stop()
    process.exit(2)
  }
  for (const [name, run] of SCENARIOS) {
    if (only && only !== name) continue
    try {
      await run(browser)
    } catch (e) {
      await h.check(`${name}.completed`, 'B', async () => `scenario threw: ${e && e.stack ? e.stack.split('\n').slice(0, 3).join(' | ') : e}`)
    }
  }
  await browser.close()
  stack.stop()
  process.exit(h.report())
})().catch((e) => { console.error(e); stack?.stop(); process.exit(2) })
