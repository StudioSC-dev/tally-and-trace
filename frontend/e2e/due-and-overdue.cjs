// Browser check for STU-384: the "Due and overdue" section on the Transactions
// page. Starts its own API and web app against a throwaway database
// (./_local_stack.cjs). Not wired into CI and not part of `pnpm build`.
// Run steps: see ./README.md.
//
// Scenarios (one owner is seeded with every kind of row; the steps use
// different rows, so each can also run alone):
//   (a) the dashboard is read-only: no Mark paid anywhere, a plain-text missed
//       count, view-only detail dialogs; a recurring entry is still deletable
//       from Allocations
//   (b) the section starts collapsed (STU-687) and lists recurring, missed and
//       pending rows with the right buttons; a row due today is listed once
//   (c) Mark paid on a cash expense records it and clears the row
//   (d) Charged then Posted on a card subscription: one pending debit, then
//       exactly one posted row
//   (e) Mark posted on a pending card transaction
//       (e) also sets the posting date; (e2) requires it, in range; (e3) a status-only
//       post has no date field and sends no posting date; (e5) the date defaults to the
//       Manila day at the moment the form opens, even before the day hook has polled
//   (e4) a posting date reads as its Manila day in the list and the account page,
//       in a browser in Los Angeles and in Manila
//   (e6) a posted date across a card's close shows a hint in the Mark posted form, and saving is not
//       blocked; (e7) the edit form shows the same hint, in a Manila browser at midday of the fixture's day, and
//       saving sends the PUT with no confirmation (STU-836); (e8) a statement line posted on another day
//       than its own reads "posted <day>"
//   (f) Mark received on an income: STU-540, the amount is prefilled and an edited one posts
//   (r) STU-540: a pending-linked income's amount starts blank; untouched omits it, typed is sent
//   (g) the expense category list has Gifts & Donations, the income one not
//   (h) a view-only viewer gets no buttons; Limited rows follow the
//       data-limited-rows setting
//   (i) a paused entry is not listed; resuming it skips the paused months
//   (j) missed cash, income and transfer occurrences are listed with the API's
//       counts; "Post all N due" clears a row
//   (k) Charged on a missed month leaves one fewer and a single pending row
//   (l) an ended installment is not listed and cannot be recorded
//   (m) more than 500 linked pending ids are fetched in batches of 500 and
//       merged; a failed batch shows an error in the section
//   (n) the section shows 3 rows a page, overdue first (a fresh user with
//       exactly 7 rows): the pager, the order, Next and Previous, the first page
//       on a fresh load, and the last page emptying (Mark paid) lands on the
//       new last page and stays there when the list grows again
//   (o) opening Plans in-app from the dashboard refetches the snapshot
//       (a day can turn while the dashboard is open)
//   (p) Load more batches stay live: a row posted from an earlier batch leaves,
//       a row that slides across the batch boundary stays, and a new day
//       restarts the window
//   (q) out-of-order window refetches: a row is posted from the page under test,
//       the batch responses are held and released in either order, the selected
//       page survives and a row in two batches counts once
//
// The section is paged, so a row can be on any page: every count and every
// absence check reads all pages (./_due_pages.cjs).
//
// STU-485: the card has two tabs. A one-off pending row (no recurring link) is on "Not
// posted yet", read with openDueTab(page, 'not-posted'): (b), (e), (e2), (e3), (e5), (h),
// (p) and (q) read that tab, and (n) hand-links its pending row so it stays in Due.
//
// Usage: node frontend/e2e/due-and-overdue.cjs [a|b|c|d|e|e2|e3|e4|e5|e6|e7|e8|f|g|h|i|j|k|l|m|m2|n|o|o2|p|p2|q|q2|r|s]
const { startLocalStack } = require('./_local_stack.cjs')
const { useDueCheck, dialogOpened, allDueRows, rowsOf, waitForRow, showRow, goToPage, currentPage, pagerLabel, hasPager, nextButton, previousButton, openDueTab, readTab } = require('./_due_pages.cjs')
const h = require('./_smooth.cjs')
const { waitQuiet } = h
const { pick } = require('./_picker.cjs')
const { addButton } = require('./_add.cjs')

const playwrightPath = process.env.PLAYWRIGHT_PATH || 'playwright'
let chromium
try {
  ;({ chromium } = require(playwrightPath))
} catch {
  console.error(`Cannot load Playwright from "${playwrightPath}". Set PLAYWRIGHT_PATH (see frontend/e2e/README.md).`)
  process.exit(2)
}

const only = process.argv[2]
let pass = 0, total = 0
function check(what, actual, expected) {
  total++
  const ok = JSON.stringify(actual) === JSON.stringify(expected)
  if (ok) pass++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${what}: actual=${JSON.stringify(actual)} expected=${JSON.stringify(expected)}`)
}
useDueCheck(check)

// ─── Days (YYYY-MM-DD, UTC arithmetic) ───────────────────────────────────────
const manilaToday = () => new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 10)
const addDays = (day, n) => {
  const d = new Date(`${day}T00:00:00Z`)
  d.setUTCDate(d.getUTCDate() + n)
  return d.toISOString().slice(0, 10)
}
const daysIn = (y, m) => new Date(Date.UTC(y, m, 0)).getUTCDate()
/** `day` moved by n months, on day-of-month `anchor` (clamped to the month). */
const addMonths = (day, n, anchor = Number(day.slice(8, 10))) => {
  let y = Number(day.slice(0, 4))
  let m = Number(day.slice(5, 7)) + n
  while (m > 12) { m -= 12; y += 1 }
  while (m < 1) { m += 12; y -= 1 }
  return `${y}-${String(m).padStart(2, '0')}-${String(Math.min(anchor, daysIn(y, m))).padStart(2, '0')}`
}
const suffix = (d) => (d % 100 >= 11 && d % 100 <= 13 ? 'th' : ['th', 'st', 'nd', 'rd'][d % 10] || 'th')
/** As the app shows a day: "Oct 25th, 2026". */
const fmt = (day) => {
  const d = new Date(`${day}T00:00:00Z`)
  const month = new Intl.DateTimeFormat('en-US', { month: 'short', timeZone: 'UTC' }).format(d)
  return `${month} ${d.getUTCDate()}${suffix(d.getUTCDate())}, ${d.getUTCFullYear()}`
}
const wire = (day) => `${day}T00:00:00`

let stack, API
async function api(token, method, url, body) {
  const res = await fetch(`${API}${url}`, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const text = await res.text()
  let json = null
  try { json = JSON.parse(text) } catch { json = text }
  return { status: res.status, json }
}
async function post(token, url, body) {
  const r = await api(token, 'POST', url, body)
  if (r.status >= 300) throw new Error(`POST ${url} ${r.status} ${JSON.stringify(r.json)}`)
  return r.json
}
const get = async (token, url) => {
  const r = await api(token, 'GET', url)
  if (r.status >= 300) throw new Error(`GET ${url} ${r.status} ${JSON.stringify(r.json)}`)
  return r.json
}

async function makeUser(tag) {
  const email = `e2e-due-${tag}-${Math.random().toString(16).slice(2, 8)}@example.com`
  const password = 'E2eTest!2345'
  const reg = await api('', 'POST', '/auth/register', { email, password, first_name: `User${tag}`, last_name: 'Test', default_currency: 'PHP' })
  if (reg.status !== 200 && reg.status !== 201) throw new Error(`register ${reg.status} ${JSON.stringify(reg.json)}`)
  stack.verifyUser(email) // aborts the run unless psql reports UPDATE 1
  const login = await api('', 'POST', '/auth/login', { email, password })
  if (login.status !== 200) throw new Error(`login ${login.status}`)
  return { email, password, tag, token: login.json.access_token }
}
const account = (u, name, type = 'checking', balance = 100000) =>
  post(u.token, '/accounts/', { name, account_type: type, balance, currency: 'PHP' })
/** A card closing on day `close` of each month, due 21 days later, paid from `bank`. */
const card = (u, bank, name, close = 24) => post(u.token, '/accounts/', {
  name, account_type: 'credit', balance: 0, currency: 'PHP',
  billing_cycle_start: close, days_until_due_date: 21, payment_account_id: bank.id,
})
const entry = (u, fields) => post(u.token, '/budget-entries/', { entry_type: 'expense', currency: 'PHP', cadence: 'monthly', ...fields })
const unposted = (u, acct, day, amount, description) => post(u.token, '/transactions/', {
  account_id: acct.id, transaction_type: 'debit', amount, description, transaction_date: wire(day), is_posted: false,
})
const snapshotOf = (u) => get(u.token, '/dashboard/snapshot')
const accountBalance = async (u, id) => (await get(u.token, `/accounts/${id}`)).balance
/** Every transaction the user can read (the e2e users have a handful). */
const allTransactions = async (u) => (await get(u.token, '/transactions/?limit=1000')).items

// STU-603: the card reads `GET /dashboard/due`. The steps wrapped in `olderApi` assert the request set of an
// older backend (the snapshot, linked-id batches of 500, window batches of 1000), so `/dashboard/due` answers
// 404 there and the card falls back to those queries; the steps themselves are unchanged. The new request
// set is checked in due-card-requests.cjs.
let fallbackApi = false
const olderApi = (step) => async (browser) => {
  // TT_DUE_API=real skips them: (m2), (o2), (p2) and (q2) are the same scenarios on the real route.
  if (process.env.TT_DUE_API === 'real') return undefined
  fallbackApi = true
  try {
    return await step(browser)
  } finally {
    fallbackApi = false
  }
}
async function newPage(browser, contextOptions = {}) {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 1400 }, ...contextOptions })
  const page = await ctx.newPage()
  if (fallbackApi) await h.failWith(page, (r) => r.method() === 'GET' && new URL(r.url()).pathname.endsWith('/api/v1/dashboard/due'), 404)
  if (process.env.DEBUG) page.on('response', (r) => { if (r.url().includes('/api/v1/')) console.log(`    [net] ${r.request().method()} ${r.url().replace(API, '')} -> ${r.status()}`) })
  return { ctx, page }
}
async function uiLogin(page, u) {
  await page.goto(`${stack.webUrl}/login`)
  await page.locator('#email').fill(u.email)
  await page.locator('#password').fill(u.password)
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
  await page.waitForURL((url) => url.pathname === '/')
}
/**
 * Waits until the open Mark paid dialog's field is on screen and not inside an inert host, so a
 * select or fill reaches the app. No screen loader makes anything inert since STU-605; the guard
 * stays so a regression fails here, by name. Call it before the first input on a dialog.
 */
const inputReady = async (page, ms = 10000) => {
  try {
    await page.waitForFunction(() => {
      const field = document.querySelector(
        '[data-testid="mark-paid-dialog"] [data-testid="mark-paid-occurrence"], [data-testid="mark-paid-dialog"] [data-testid="mark-paid-amount"]',
      )
      return field !== null && field.closest('[inert]') === null
    }, undefined, { timeout: ms })
  } catch (e) {
    throw new Error(`the Mark paid dialog's field was still missing or inert after ${ms} ms: ${e.message}`)
  }
}
const settle = async (page) => { await page.waitForLoadState('networkidle'); await page.waitForTimeout(500) }
/** Signs in and opens Transactions with the section loaded and expanded (`expand: false` leaves it as it opens). */
async function openDue(browser, u, { expand = true } = {}) {
  const { ctx, page } = await newPage(browser)
  await uiLogin(page, u)
  await openTransactions(page, { expand })
  return { ctx, page }
}
/** The card opens collapsed, its tabs and their counts unmounted (STU-687): it is expanded before its rows are read. */
async function openTransactions(page, { expand = true } = {}) {
  await page.goto(`${stack.webUrl}/allocations?tab=recurring`)
  await page.locator('[data-testid="due-section"]').waitFor()
  if (expand) await expandDue(page)
  else await settle(page)
}
/** Expands the card if it is collapsed, then waits for its counts. */
async function expandDue(page) {
  const collapsed = page.locator('[data-testid="due-section-toggle"][aria-expanded="false"]')
  await page.locator('[data-testid="due-section-toggle"]').waitFor()
  if (await collapsed.count()) await collapsed.click()
  await page.locator('[data-testid="due-count"]').filter({ hasNotText: '…' }).waitFor()
  await settle(page)
}

const dialog = (page) => page.locator('[data-testid="mark-paid-dialog"]')
/** A recurring or missed row by its entry name, on the page on screen: reach it with showRow, count with rowsOf. */
const recRows = (page, name, kind) =>
  page.locator(`[data-testid="due-row"]${kind ? `[data-kind="${kind}"]` : ':not([data-kind="pending"]):not([data-kind="statement"])'}`)
    .filter({ has: page.locator('p', { hasText: new RegExp(`^${name}$`) }) })
/** A pending row by its description, on the page on screen. */
const pendRows = (page, name) => page.locator('[data-testid="due-row"][data-kind="pending"]').filter({ hasText: name })
const gone = (locator) => locator.first().waitFor({ state: 'detached', timeout: 15000 }).catch(() => {})
const ACTION_BUTTONS = 'button[data-testid="due-mark-paid"], button[data-testid="due-mark-received"], button[data-testid="due-charged"], button[data-testid="due-posted"], button[data-testid="due-mark-posted"]'

/** The page's own posting form, opened from a pending row's button: save the posted amount. */
async function savePosted(page, txnId) {
  const put = page.waitForResponse((r) => r.request().method() === 'PUT' && new URL(r.url()).pathname.endsWith(`/transactions/${txnId}`))
  await page.getByRole('button', { name: 'Save posted amount' }).click()
  return put
}

/** In-flight requests while seeding filler rows. */
const FILLER_CONCURRENCY = 8
/**
 * `fillerCount` pending "Filler" debits dated today+5 (future and unlinked, so the section never
 * lists them), then the `named` rows ([description, day]) in order. Returns the named rows by description.
 */
async function seedWindow(u, acct, fillerCount, named, fillerDay) {
  const today = manilaToday()
  const fillerOn = fillerDay ?? addDays(today, 5)
  for (let start = 0; start < fillerCount; start += FILLER_CONCURRENCY) {
    const n = Math.min(FILLER_CONCURRENCY, fillerCount - start)
    await Promise.all(Array.from({ length: n }, () => unposted(u, acct, fillerOn, 10, 'Filler')))
  }
  const rows = {}
  for (const [name, day] of named) rows[name] = await unposted(u, acct, day, 100, name)
  return rows
}

// ─── Seed ────────────────────────────────────────────────────────────────────
let world
/** One owner with every kind of row the section lists. */
async function seed() {
  if (world) return world
  const u = await makeUser('main')
  const today = manilaToday()
  // Stale entries sit on a day-of-month that every month has, so each month is one occurrence.
  const anchor = Math.min(25, Math.max(5, Number(today.slice(8, 10))))
  const stale = (months) => addMonths(today, -months, anchor)
  const checking = await account(u, 'Main Checking')
  const savings = await account(u, 'Main Savings', 'savings', 5000)
  const visa = await card(u, checking, 'Main Visa')
  // The rows the steps record are due today: the section lists today and earlier, never a later day.
  const rent = await entry(u, { name: 'Rent', amount: 15000, account_id: checking.id, next_occurrence: wire(today) })
  const netflix = await entry(u, { name: 'Netflix', amount: 549, account_id: visa.id, next_occurrence: wire(today) })
  const spotify = await entry(u, { name: 'Spotify', amount: 279, account_id: visa.id, next_occurrence: wire(stale(2)), anchor_day: anchor })
  const salary = await entry(u, { name: 'Salary', entry_type: 'income', amount: 30000, account_id: checking.id, next_occurrence: wire(today) })
  const coffee = await unposted(u, visa, addDays(today, -3), 180, 'Coffee')
  const oldRent = await entry(u, { name: 'Old Rent', amount: 12000, account_id: checking.id, next_occurrence: wire(stale(2)), anchor_day: anchor })
  const oldSalary = await entry(u, { name: 'Old Salary', entry_type: 'income', amount: 25000, account_id: checking.id, next_occurrence: wire(stale(1)), anchor_day: anchor })
  const save = await entry(u, { name: 'Save', amount: 2000, account_id: checking.id, transfer_to_account_id: savings.id, next_occurrence: wire(today) })
  const oldSave = await entry(u, { name: 'Old Save', amount: 1000, account_id: checking.id, transfer_to_account_id: savings.id, next_occurrence: wire(stale(1)), anchor_day: anchor })
  const todayBill = await entry(u, { name: 'Today Bill', amount: 700, account_id: checking.id, next_occurrence: wire(today) })
  const gym = await entry(u, { name: 'Gym', amount: 800, account_id: checking.id, next_occurrence: wire(stale(2)), anchor_day: anchor, is_active: false })
  world = { u, today, anchor, checking, savings, visa, rent, netflix, spotify, salary, coffee, oldRent, oldSalary, save, oldSave, todayBill, gym }
  console.log(`    seeded one owner; stale entries on day ${anchor}`)
  return world
}
const missedFor = (snapshot, entryId) =>
  snapshot.missed.find((m) => m.entry_id === entryId) ??
  snapshot.card_charges.flatMap((c) => c.missed).find((m) => m.entry_id === entryId)

// (a) The dashboard is read-only.
async function dashboardReadOnly(browser) {
  console.log('\n=== (a) the dashboard is read-only')
  const w = await seed()
  // A future pending debit on a cash account is a "transaction" payable on the dashboard.
  await unposted(w.u, w.checking, addDays(w.today, 6), 321, 'Pending Bill')
  const { ctx, page } = await newPage(browser)
  await uiLogin(page, w.u)
  await page.locator('[data-testid="payables"]').waitFor()
  await settle(page)
  const more = page.locator('[data-testid="payables-more"]')
  if (await more.count() && (await more.getAttribute('aria-expanded')) === 'false') await more.click()
  check('(a) no payable Mark paid button', await page.locator('[data-testid="payable-mark-paid-button"]').count(), 0)
  check('(a) no card charge Mark paid button', await page.locator('[data-testid="card-charge-mark-paid"]').count(), 0)
  check('(a) no missed-count button', await page.locator('[data-testid="card-missed-button"]').count(), 0)
  const missedText = page.locator('[data-testid="card-missed-text"]')
  const missed = missedFor(await snapshotOf(w.u), w.spotify.id)
  check('(a) the missed count is plain text, with its oldest month', [await missedText.count() > 0, (await missedText.first().textContent())?.includes(`since ${fmt(missed.oldest)}`)], [true, true])

  const payableRows = page.locator('[data-testid="payable-row"]')
  // Rent is due today, so its next month can be listed too (within 30 days); open the first.
  const rentOpens = payableRows.filter({ has: page.getByText('Rent', { exact: true }) }).locator('[data-testid="payable-open"]')
  const rentOpen = rentOpens.first()
  const pendingOpen = payableRows.filter({ has: page.getByText('Pending Bill', { exact: true }) }).locator('[data-testid="payable-open"]')
  check('(a) Rent and the pending transaction are openable payables', [(await rentOpens.count()) >= 1, await pendingOpen.count()], [true, 1])
  for (const [label, opener] of [['Rent', rentOpen], ['the pending transaction', pendingOpen]]) {
    await opener.click()
    const detail = page.locator('[data-testid="payable-dialog"]')
    await detail.waitFor()
    check(`(a) ${label}: the dialog has no Mark paid, Edit or Delete`,
      await detail.locator('[data-testid="payable-mark-paid"], [data-testid="payable-edit"], [data-testid="payable-delete"]').count(), 0)
    check(`(a) ${label}: the dialog points to Allocations and Transactions`,
      (await detail.locator('[data-testid="payable-edit-hint"]').textContent())?.trim(),
      'Edit recurring entries in Allocations and transactions on the Transactions page.')
    await detail.getByRole('button', { name: 'Close' }).click()
    await detail.waitFor({ state: 'detached' })
  }

  await page.goto(`${stack.webUrl}/allocations`)
  await settle(page)
  const rentCard = page.locator('article').filter({ has: page.getByText('Rent', { exact: true }) })
  check('(a) Allocations lists Rent once', await rentCard.count(), 1)
  await rentCard.click()
  await page.getByRole('button', { name: 'Delete recurring entry' }).waitFor()
  check('(a) Rent opens its form with a delete control', await page.getByRole('button', { name: 'Delete recurring entry' }).count(), 1)
  await ctx.close()
}

// (b) The listing.
async function listing(browser) {
  console.log('\n=== (b) the section lists recurring, missed and pending rows with the right buttons')
  const w = await seed()
  const { ctx, page } = await openDue(browser, w.u, { expand: false })
  const toggle = page.locator('[data-testid="due-section-toggle"]')
  const list = page.locator('[data-testid="due-list"]')
  // STU-687: the card starts collapsed, with no tabs and no list, until it is opened.
  check('(b) the section starts collapsed', [await toggle.getAttribute('aria-expanded'), await page.locator('[data-testid="due-tabs"]').count(), await list.count()], ['false', 0, 0])
  await expandDue(page)
  check('(b) the toggle opens it', await toggle.getAttribute('aria-expanded'), 'true')
  const all = await allDueRows(page)
  check('(b) the count is the number of rows over every page', Number(await page.locator('[data-testid="due-count"]').textContent()), all.length)
  check('(b) the first page has at most 3 rows, and a pager only past 3', [await page.locator('[data-testid="due-row"]').count(), await hasPager(page)],
    [Math.min(3, all.length), all.length > 3])
  await toggle.click()
  check('(b) the toggle collapses the section', [await toggle.getAttribute('aria-expanded'), await list.count()], ['false', 0])
  await toggle.click()
  check('(b) and opens it again', [await toggle.getAttribute('aria-expanded'), await list.count()], ['true', 1])

  const rent = await rowsOf(page, 'Rent')
  check('(b) Rent: Mark paid', [rent.length, rent[0]?.buttons], [1, ['due-mark-paid']])
  // Netflix and Spotify are open-ended card subscriptions (STU-511): their rows are on Subscriptions, not Due.
  check('(b) Netflix and Spotify (card subscriptions) are not Due rows', all.filter((r) => r.kind !== 'pending' && ['Netflix', 'Spotify'].includes(r.name)).length, 0)
  await openDueTab(page, 'subscriptions')
  const netflix = await rowsOf(page, 'Netflix', 'recurring')
  check('(b) Netflix: Charged, Posted (Subscriptions)', [netflix.length, netflix[0]?.buttons], [1, ['due-charged', 'due-posted']])
  const spotify = await rowsOf(page, 'Spotify', 'missed')
  const snapshot = await snapshotOf(w.u)
  const missed = missedFor(snapshot, w.spotify.id)
  check('(b) Spotify: a missed row with the API\'s count', [spotify.length, spotify[0]?.sub],
    [1, `${missed.unlinked_count} missed since ${fmt(missed.oldest_unlinked)}`])
  check('(b) Spotify missed: Charged, Posted', spotify[0]?.buttons, ['due-charged', 'due-posted'])
  await openDueTab(page, 'due')
  const salary = await rowsOf(page, 'Salary')
  check('(b) Salary: Mark received', [salary.length, salary[0]?.buttons], [1, ['due-mark-received']])
  const save = await rowsOf(page, 'Save')
  check('(b) Save: Mark paid', [save.length, save[0]?.buttons], [1, ['due-mark-paid']])
  check('(b) Coffee, a one-off, is on no Due page', (await rowsOf(page, 'Coffee', 'pending')).length, 0)
  const todayBill = all.filter((r) => r.text.includes('Today Bill'))
  check('(b) Today Bill is listed once, as a recurring row', [todayBill.length, todayBill[0]?.kind], [1, 'recurring'])
  check('(b) the paused Gym is not listed', all.filter((r) => r.text.includes('Gym')).length, 0)
  await openDueTab(page, 'not-posted')
  const coffee = await rowsOf(page, 'Coffee', 'pending')
  check('(b) Coffee: on Not posted yet as one row, not Overdue, "logged 3 days ago", Mark posted',
    [coffee.length, coffee[0]?.overdue, coffee[0]?.logged, coffee[0]?.buttons], [1, false, 'logged 3 days ago', ['due-mark-posted']])
  check('(b) the Not posted badge is the number of rows over every page',
    Number(await page.locator('[data-testid="due-not-posted-count"]').textContent()), (await allDueRows(page)).length)
  await ctx.close()
}

// (c) Mark paid on a cash expense.
async function markPaidRent(browser) {
  console.log('\n=== (c) Mark paid on Rent records it and clears the row')
  const w = await seed()
  const { ctx, page } = await openDue(browser, w.u)
  await (await showRow(page, recRows(page, 'Rent'))).locator('[data-testid="due-mark-paid"]').click()
  if (!(await dialogOpened(dialog(page).locator('[data-testid="mark-paid-occurrence"]'), '(c) Mark paid opened the dialog'))) return ctx.close()
  const done = page.waitForResponse((r) => r.url().endsWith(`/budget-entries/${w.rent.id}/materialize`))
  await dialog(page).locator('[data-testid="mark-paid-submit"]').click()
  const res = await done
  check('(c) the dialog posts the occurrence (201)', res.status(), 201)
  await dialog(page).waitFor({ state: 'detached' })
  await gone(recRows(page, 'Rent'))
  check('(c) the Rent row is gone from every page', (await rowsOf(page, 'Rent')).length, 0)
  const posted = (await allTransactions(w.u)).filter((t) => t.budget_entry_id === w.rent.id)
  check('(c) one posted row for Rent', posted.map((t) => t.is_posted), [true])
  await ctx.close()
}

// (d) Charged, then Posted, on a card subscription.
async function chargedThenPosted(browser) {
  console.log('\n=== (d) Charged then Posted on Netflix: one pending debit, then exactly one posted row')
  const w = await seed()
  const before = await accountBalance(w.u, w.visa.id)
  const { ctx, page } = await openDue(browser, w.u)
  // Netflix is an open-ended card subscription: its row is on Subscriptions (STU-511).
  await openDueTab(page, 'subscriptions')
  await (await showRow(page, recRows(page, 'Netflix'))).locator('[data-testid="due-charged"]').click()
  if (!(await dialogOpened(dialog(page).locator('[data-testid="mark-paid-occurrence"]'), '(d) Charged opened the Mark paid dialog'))) return ctx.close()
  check('(d) the dialog is titled "Record Netflix"', (await dialog(page).getByRole('heading').first().textContent())?.trim(), 'Record Netflix')
  const done = page.waitForResponse((r) => r.url().endsWith(`/budget-entries/${w.netflix.id}/materialize`))
  await dialog(page).locator('[data-testid="mark-paid-charged"]').click()
  const res = await done
  const body = JSON.parse(res.request().postData() || '{}')
  check('(d) Charged sends is_posted false and is created (201)', [body.is_posted, res.status()], [false, 201])
  await dialog(page).waitFor({ state: 'detached' })
  check('(d) the card balance has not moved', await accountBalance(w.u, w.visa.id), before)
  const pending = (await allTransactions(w.u)).filter((t) => t.budget_entry_id === w.netflix.id)
  check('(d) one pending row linked to Netflix', pending.map((t) => t.is_posted), [false])

  // The recorded month is a pending row: it stays in Due, not Subscriptions.
  await openDueTab(page, 'due')
  await waitForRow(page, 'Netflix', 'pending')
  const listed = await rowsOf(page, 'Netflix', 'pending')
  check('(d) the charge is listed once as a pending row with Posted', [listed.length, listed[0]?.buttons], [1, ['due-posted']])
  await (await showRow(page, pendRows(page, 'Netflix'))).locator('[data-testid="due-posted"]').click()
  const put = await savePosted(page, pending[0].id)
  check('(d) Posted posts the same row (200)', put.status(), 200)
  await gone(pendRows(page, 'Netflix'))
  check('(d) the pending row leaves the section', (await rowsOf(page, 'Netflix', 'pending')).length, 0)
  const after = (await allTransactions(w.u)).filter((t) => t.budget_entry_id === w.netflix.id)
  check('(d) exactly one posted row remains', [after.length, after.map((t) => t.is_posted)], [1, [true]])
  await ctx.close()
}

// The posting form's "Posted on" input, and what to expect in it: the Manila day, read in Node
// just before and just after the form opened. The two agree except across Manila midnight.
const postedOnInput = (page) => page.locator('[data-testid="posting-form-date"]')
const expectedDefault = (shown, before, after) =>
  before === after ? before : (shown === before || shown === after ? shown : `${before} or ${after}`)
const putsFor = (page, txnId) => {
  const sent = []
  page.on('request', (r) => { if (r.method() === 'PUT' && new URL(r.url()).pathname.endsWith(`/transactions/${txnId}`)) sent.push(r) })
  return sent
}

// (e) Mark posted on a pending card transaction.
async function markPostedCoffee(browser) {
  console.log('\n=== (e) Mark posted on Coffee posts it and it leaves the section')
  const w = await seed()
  const { ctx, page } = await openDue(browser, w.u)
  await openDueTab(page, 'not-posted')
  const before = manilaToday()
  await (await showRow(page, pendRows(page, 'Coffee'))).locator('[data-testid="due-mark-posted"]').click()
  await postedOnInput(page).waitFor()
  const shown = await postedOnInput(page).inputValue()
  const after = manilaToday()
  check('(e) the "Posted on" date defaults to the Manila day', shown, expectedDefault(shown, before, after))
  const chosen = addDays(manilaToday(), -3)
  await postedOnInput(page).fill(chosen)
  const put = await savePosted(page, w.coffee.id)
  check('(e) the page\'s posting flow saves it (200)', put.status(), 200)
  check('(e) the PUT sends the chosen day as the posting date', put.request().postDataJSON().posting_date.startsWith(chosen), true)
  await gone(pendRows(page, 'Coffee'))
  check('(e) the Coffee row leaves the section', (await rowsOf(page, 'Coffee', 'pending')).length, 0)
  const txn = (await allTransactions(w.u)).find((t) => t.id === w.coffee.id)
  check('(e) Coffee is posted', txn?.is_posted, true)
  check('(e) Coffee\'s stored posting date is the chosen day', txn?.posting_date?.startsWith(chosen), true)
  await ctx.close()
}

// (e2) The date is required, and held to the record range, before any request is sent.
async function postingDateChecks(browser) {
  console.log('\n=== (e2) Mark posted needs a date in range before it sends anything')
  const u = await makeUser('e2')
  const today = manilaToday()
  const bank = await account(u, 'E2 Checking')
  const row = await unposted(u, bank, addDays(today, -3), 75, 'E2 Bill')
  const { ctx, page } = await openDue(browser, u)
  const puts = putsFor(page, row.id)
  await openDueTab(page, 'not-posted')
  await (await showRow(page, pendRows(page, 'E2 Bill'))).locator('[data-testid="due-mark-posted"]').click()
  await postedOnInput(page).waitFor()
  const error = page.locator('[data-testid="posting-form-date-error"]')
  const stillPending = async () => (await allTransactions(u)).find((t) => t.id === row.id)?.is_posted === false

  await postedOnInput(page).fill('')
  await page.getByRole('button', { name: 'Save posted amount' }).click()
  await error.waitFor()
  await waitQuiet(page)
  check('(e2) an empty date shows its message', (await error.textContent())?.trim(), 'Choose the date it posted.')
  check('(e2) the empty date marks the input invalid', await postedOnInput(page).getAttribute('aria-invalid'), 'true')
  check('(e2) an empty date sends no request, and the row stays pending', [puts.length, await stillPending()], [0, true])

  await postedOnInput(page).fill('1999-12-31')
  check('(e2) editing the date clears its message', await error.count(), 0)
  await page.getByRole('button', { name: 'Save posted amount' }).click()
  await error.waitFor()
  await waitQuiet(page)
  const [y, md] = [Number(today.slice(0, 4)), today.slice(4)]
  const max = md === '-02-29' ? `${y + 5}-02-28` : `${y + 5}${md}`
  check('(e2) 1999-12-31 shows the record-range message', (await error.textContent())?.trim(), `Choose a date from ${fmt('2000-01-01')} to ${fmt(max)}`)
  check('(e2) an out-of-range date sends no request, and the row stays pending', [puts.length, await stillPending()], [0, true])

  await postedOnInput(page).fill(addDays(today, -1))
  const put = await savePosted(page, row.id)
  check('(e2) a valid day saves it (200)', put.status(), 200)
  await ctx.close()
}

// (e3) The owner exemption (post, never edit) carries no date: the form has none, the PUT adds none.
async function statusOnlyPosting(browser) {
  console.log('\n=== (e3) a status-only post with one figure has no date field and sends no posting date')
  const owner = await makeUser('e3a')
  const creator = await makeUser('e3b')
  const today = manilaToday()
  const joint = await account(owner, 'E3 Joint')
  const share = await post(owner.token, `/accounts/${joint.id}/shares`, { email: creator.email, role: 'editor' })
  // The creator's pending foreign purchase: its amount in the account's currency is still to be asked.
  const row = await post(creator.token, '/transactions/', {
    account_id: joint.id, transaction_type: 'debit', amount: 80, currency: 'PHP',
    projected_amount: 80, projected_currency: 'USD', description: 'E3 Foreign',
    transaction_date: wire(addDays(today, -3)), is_posted: false,
  })
  const revoked = await api(owner.token, 'DELETE', `/accounts/${joint.id}/shares/${share.id}`)
  check('(e3) the creator loses access (204)', revoked.status, 204)
  const { ctx, page } = await openDue(browser, owner)
  const puts = putsFor(page, row.id)
  await openDueTab(page, 'not-posted')
  await (await showRow(page, pendRows(page, 'E3 Foreign'))).locator('[data-testid="due-mark-posted"]').click()
  const saveButton = page.getByRole('button', { name: 'Save posted amount' })
  await saveButton.waitFor()
  const figure = saveButton.locator('xpath=ancestor::div[contains(@class,"border-ink")][1]').locator('input[type="number"]')
  check('(e3) the form asks for the one figure', await figure.count(), 1)
  check('(e3) the form has no "Posted on" date', await postedOnInput(page).count(), 0)
  await figure.fill('4700')
  const put = await savePosted(page, row.id)
  check('(e3) the owner posts it (200)', put.status(), 200)
  check('(e3) the PUT carries exactly the status and the figure', Object.keys(put.request().postDataJSON()).sort(), ['amount', 'is_posted'])
  const txn = (await allTransactions(owner)).find((t) => t.id === row.id)
  check('(e3) the row is posted at the figure', [txn?.is_posted, Number(txn?.amount)], [true, 4700])
  await ctx.close()
}

// (e4) A posting date reads as its Manila day, in every browser zone: the list and the account page.
async function postingDateDisplay(browser) {
  console.log('\n=== (e4) posting dates read as their Manila day, whatever the browser zone')
  const u = await makeUser('e4')
  const bank = await account(u, 'E4 Checking')
  const D = '2026-10-20'
  for (const timezoneId of ['America/Los_Angeles', 'Asia/Manila']) {
    // Dated the browser's own day, so the list's default window (this month, up to its today) holds them.
    const rowDay = new Date().toLocaleDateString('en-CA', { timeZone: timezoneId })
    const names = { midnight: `E4 Midnight ${timezoneId}`, evening: `E4 Evening ${timezoneId}` }
    for (const [name, postedAt] of [[names.midnight, `${D}T00:00:00Z`], [names.evening, `${D}T17:00:00Z`]]) {
      const txn = await unposted(u, bank, rowDay, 50, name)
      const put = await api(u.token, 'PUT', `/transactions/${txn.id}`, { is_posted: true, posting_date: postedAt })
      if (put.status !== 200) throw new Error(`posting ${name}: ${put.status} ${JSON.stringify(put.json)}`)
    }
    const expected = { [names.midnight]: fmt(D), [names.evening]: fmt(addDays(D, 1)) }
    const { ctx, page } = await newPage(browser, { timezoneId })
    await uiLogin(page, u)
    await page.goto(`${stack.webUrl}/transactions`)
    await page.locator('article').filter({ hasText: names.midnight }).first().waitFor()
    await settle(page)
    const postedOn = async (rows, description) =>
      (await rows.filter({ hasText: description }).first().textContent())?.match(/Posted ([A-Z][a-z]{2} \d+(?:st|nd|rd|th), \d{4})/)?.[1] ?? null
    const listRows = page.locator('article')
    for (const [description, day] of Object.entries(expected)) {
      check(`(e4) ${timezoneId}: the list reads ${description} as ${day}`, await postedOn(listRows, description), day)
    }
    await page.goto(`${stack.webUrl}/accounts/${bank.id}`)
    await page.locator('[data-testid="account-transaction"]').filter({ hasText: names.midnight }).first().waitFor()
    await settle(page)
    const accountRows = page.locator('[data-testid="account-transaction"]')
    for (const [description, day] of Object.entries(expected)) {
      check(`(e4) ${timezoneId}: the account page reads ${description} as ${day}`, await postedOn(accountRows, description), day)
    }
    await ctx.close()
  }
}

// (e5) The default is the Manila day when the form opens, not the browser's day or the page's cached one.
async function postingDefaultDay(browser) {
  console.log('\n=== (e5) the posting date defaults to the Manila day at the moment the form opens')
  const u = await makeUser('e5')
  const D = manilaToday()
  const bank = await account(u, 'E5 Checking')
  // Dated yesterday (Manila): overdue there, and inside the list's default month even in Los Angeles.
  const pinned = await unposted(u, bank, addDays(D, -1), 60, 'E5 Pinned')
  const eve = await unposted(u, bank, addDays(D, -1), 61, 'E5 Eve')
  const stale = await unposted(u, bank, addDays(D, -4), 62, 'E5 Stale')

  // Step 1: Manila 00:30 on D seen from Los Angeles, where the browser's day is still D-1.
  {
    const { ctx, page } = await newPage(browser, { timezoneId: 'America/Los_Angeles' })
    await page.clock.install({ time: new Date(`${addDays(D, -1)}T16:30:00Z`) })
    await uiLogin(page, u)
    await openTransactions(page)
    check('(e5) the browser\'s day is the day before Manila\'s', await page.evaluate(() => new Date().toLocaleDateString('en-CA')), addDays(D, -1))
    await openDueTab(page, 'not-posted')
    await (await showRow(page, pendRows(page, 'E5 Pinned'))).locator('[data-testid="due-mark-posted"]').click()
    await postedOnInput(page).waitFor()
    check('(e5) the default is the Manila day, not the Los Angeles day', await postedOnInput(page).inputValue(), D)
    const put = await savePosted(page, pinned.id)
    check('(e5) saving it posts (200)', put.status(), 200)
    check('(e5) the PUT sends the Manila day', put.request().postDataJSON().posting_date.startsWith(D), true)
    const txn = (await allTransactions(u)).find((t) => t.id === pinned.id)
    check('(e5) the stored posting date is the Manila day', txn?.posting_date?.startsWith(D), true)
    await page.goto(`${stack.webUrl}/transactions`)
    const card = page.locator('article').filter({ hasText: 'E5 Pinned' }).first()
    await card.waitFor()
    await card.getByText(/^Posted /).waitFor()
    check('(e5) the list shows that day', (await card.textContent())?.includes(`Posted ${fmt(D)}`), true)
    await ctx.close()
  }

  // Step 2: the page loads at Manila 23:59:45 on D-1 with its clock paused. Controlled ticks load the
  // section, then 20 s pass in all: the day has turned, but the day hook (30 s poll) has not looked yet.
  {
    const lastDay = addDays(D, -1)
    const start = new Date(`${lastDay}T15:59:45Z`)
    const { ctx, page } = await newPage(browser, { timezoneId: 'Asia/Manila' })
    // The page's clock is a day behind the real API: `/dashboard/due` is answered dated by the page clock, as a server
    // on the page's day would (an answer dated another day is not shown, STU-603).
    if (!fallbackApi) await h.alignServerDay(page)
    await page.clock.install({ time: new Date(start.getTime() - 5000) })
    await page.clock.pauseAt(start)
    await uiLogin(page, u)
    await page.goto(`${stack.webUrl}/allocations?tab=recurring`)
    const startedAt = await page.evaluate(() => Date.now())
    // The page cannot finish loading without ticks: release it 100 ms at a time (capped at 3 s)
    // until the section has its count. No screen loader ever shields input (STU-605).
    const overlays = () => page.locator('[data-testid="busy-overlay"]').count()
    const ready = () => page.evaluate(() => (document.querySelector('[data-testid="due-count"]')?.textContent ?? '…') !== '…')
    // The card opens collapsed, its count unmounted (STU-687): it is expanded as soon as its toggle is there.
    const collapsed = page.locator('[data-testid="due-section-toggle"][aria-expanded="false"]')
    let settled = 0
    while (!(await ready()) && settled < 3000) {
      if (await collapsed.count()) await collapsed.click()
      await page.waitForTimeout(40)
      await page.clock.runFor(100)
      settled += 100
    }
    console.log(`    section loaded after ${settled} ms of virtual time`)
    check('(e5) the section loads within 3 s of virtual time and no screen loader exists', [await ready(), await overlays()], [true, 0])
    await openDueTab(page, 'not-posted')
    // The page's day is still D-1: Eve (dated D-1) is dated today, so it is listed as logged today; Stale is 3 days back.
    const listed = async (name) => (await rowsOf(page, name, 'pending')).map((r) => r.logged)
    check('(e5) the page holds D-1: E5 Eve is listed "logged today" and E5 Stale "logged 3 days ago"',
      [await listed('E5 Eve'), await listed('E5 Stale')], [['logged today'], ['logged 3 days ago']])
    await page.clock.runFor(20000 - settled)
    const virtual = (await page.evaluate(() => Date.now())) - startedAt
    check('(e5) 20 s of virtual time have passed since the page loaded', [virtual > 19000, virtual <= 20500], [true, true])
    check('(e5) the page clock reads the new Manila day', await page.evaluate(() => new Date(Date.now() + 8 * 3600e3).toISOString().slice(0, 10)), D)
    check('(e5) the day hook has not polled: E5 Eve still reads "logged today" and E5 Stale "logged 3 days ago"',
      [await listed('E5 Eve'), await listed('E5 Stale')], [['logged today'], ['logged 3 days ago']])
    const puts = putsFor(page, stale.id)
    await (await showRow(page, pendRows(page, 'E5 Stale'))).locator('[data-testid="due-mark-posted"]').click()
    await postedOnInput(page).waitFor()
    check('(e5) the default is the new Manila day', await postedOnInput(page).inputValue(), D)
    const put = await savePosted(page, stale.id)
    check('(e5) saving it posts (200)', put.status(), 200)
    check('(e5) the PUT sends the new Manila day', [puts.length, put.request().postDataJSON().posting_date.startsWith(D)], [1, true])
    const txn = (await allTransactions(u)).find((t) => t.id === stale.id)
    check('(e5) the stored posting date is the new Manila day', txn?.posting_date?.startsWith(D), true)
    await ctx.close()
  }
}

// (f) Mark received on an income.
async function markReceivedSalary(browser) {
  console.log('\n=== (f) Mark received on Salary')
  const w = await seed()
  const { ctx, page } = await openDue(browser, w.u)
  await (await showRow(page, recRows(page, 'Salary'))).locator('[data-testid="due-mark-received"]').click()
  if (!(await dialogOpened(dialog(page).locator('[data-testid="mark-paid-occurrence"]'), '(f) Mark received opened the dialog'))) return ctx.close()
  check('(f) the dialog is titled "Mark Salary as received"', (await dialog(page).getByRole('heading').first().textContent())?.trim(), 'Mark Salary as received')
  // STU-540: a same-currency income shows its amount, prefilled with the usual figure and editable.
  const amount = dialog(page).locator('[data-testid="mark-paid-amount"]')
  await amount.waitFor()
  check('(f) the amount field is prefilled with the usual amount', await amount.inputValue(), String(w.salary.amount))
  check('(f) the amount field reads "Amount received (PHP)"', ((await dialog(page).locator(`label[for="${await amount.getAttribute('id')}"]`).textContent()) ?? '').trim(), 'Amount received (PHP)')
  const balanceBefore = await accountBalance(w.u, w.checking.id)
  await inputReady(page)
  await amount.fill('31250.5')
  const done = page.waitForResponse((r) => r.url().endsWith(`/budget-entries/${w.salary.id}/materialize`))
  await dialog(page).locator('[data-testid="mark-paid-submit"]').click()
  const res = await done
  check('(f) Mark received posts the occurrence (201)', res.status(), 201)
  check('(f) the edited amount is what is sent', JSON.parse(res.request().postData() || '{}').amount, 31250.5)
  check('(f) the account balance moves by the edited amount', Math.round((await accountBalance(w.u, w.checking.id) - balanceBefore) * 100), 3125050)
  await dialog(page).waitFor({ state: 'detached' })
  await gone(recRows(page, 'Salary'))
  check('(f) the Salary row is gone from every page', (await rowsOf(page, 'Salary')).length, 0)
  await ctx.close()
}

// (r) STU-540: Mark received on an income whose missed month is linked to a pending row.
async function pendingLinkedIncome(browser) {
  console.log('\n=== (r) Mark received on a pending-linked income: blank field, untouched omits amount, typed is sent')
  const u = await makeUser('r')
  const today = manilaToday()
  const anchor = Math.min(25, Math.max(5, Number(today.slice(8, 10))))
  const bank = await account(u, 'R Checking')
  // Two missed months: the older is linked to a pending row, the newer is not, so the entry keeps a missed row
  // (a fully linked entry is listed as its pending row instead) and the dialog can select the older month.
  const start = addMonths(today, -2, anchor)
  const seedOne = async (name) => {
    const income = await entry(u, { name, entry_type: 'income', amount: 25000, account_id: bank.id, next_occurrence: wire(start), anchor_day: anchor })
    const pending = await post(u.token, '/transactions/', {
      account_id: bank.id, transaction_type: 'credit', amount: 27000, description: `${name} pending`,
      transaction_date: wire(start), is_posted: false, budget_entry_id: income.id,
    })
    return { income, pending }
  }
  const keep = await seedOne('Pend Keep')
  const typed = await seedOne('Pend Typed')
  check('(r) the API names each pending row on its missed row', [missedFor(await snapshotOf(u), keep.income.id)?.pending_transaction_ids, missedFor(await snapshotOf(u), typed.income.id)?.pending_transaction_ids], [[keep.pending.id], [typed.pending.id]])

  const { ctx, page } = await openDue(browser, u)
  for (const [label, rec, type] of [['untouched', keep, null], ['typed', typed, '26500.25']]) {
    const name = rec.income.name
    await (await showRow(page, recRows(page, name, 'missed'))).locator('[data-testid="due-mark-received"]').click()
    if (!(await dialogOpened(dialog(page).locator('[data-testid="mark-paid-occurrence"]'), `(r) ${name}: Mark received opened the dialog`))) return ctx.close()
    await inputReady(page)
    await dialog(page).locator('[data-testid="mark-paid-occurrence"]').selectOption(start)
    const amount = dialog(page).locator('[data-testid="mark-paid-amount"]')
    await amount.waitFor()
    check(`(r) ${label}: the amount field starts blank`, await amount.inputValue(), '')
    if (type !== null) await amount.fill(type)
    const done = page.waitForResponse((r) => r.url().endsWith(`/budget-entries/${rec.income.id}/materialize`))
    await dialog(page).locator('[data-testid="mark-paid-submit"]').click()
    const res = await done
    const body = JSON.parse(res.request().postData() || '{}')
    check(`(r) ${label}: posts the pending row (200) and ${type === null ? 'omits amount' : 'sends the typed amount'}`, [res.status(), body.amount], [200, type === null ? undefined : Number(type)])
    await dialog(page).waitFor({ state: 'detached' })
    await settle(page)
    const row = (await allTransactions(u)).find((t) => t.id === rec.pending.id)
    check(`(r) ${label}: the pending row is posted with ${type === null ? 'its own amount' : 'the typed amount'}`, [row?.is_posted, row?.amount], [true, type === null ? 27000 : Number(type)])
  }
  await ctx.close()
}

// (g) The Gifts category.
async function gifts(browser) {
  console.log('\n=== (g) Gifts & Donations is an expense category, not an income one')
  const w = await seed()
  const { ctx, page } = await openDue(browser, w.u)
  await addButton(page).click()
  const modal = page.locator('div.fixed').filter({ has: page.getByRole('heading', { name: 'Add transaction' }) })
  if (!(await dialogOpened(modal, '(g) Add transaction opened the Add transaction dialog'))) return ctx.close()
  const categories = modal.locator('[data-field="category_id"]')
  // The compact picker's open panel also lists a recent or chosen category under Recent; count the groups only.
  const gifts = categories.locator('[data-picker-group]:not([data-picker-group="recent"])').getByRole('button', { name: 'Gifts & Donations', exact: true })
  await modal.getByRole('button', { name: 'Expense', exact: true }).click()
  // Chips outside the quick row are only in the DOM once the picker is expanded; pick() opens it.
  await pick(categories, 'Gifts & Donations')
  await categories.locator('[data-picker-change]').click() // the compact picker collapses after a pick
  check('(g) the expense categories have Gifts & Donations', await gifts.count(), 1)
  await modal.getByRole('button', { name: 'Income', exact: true }).click()
  // Expand the income picker too, if it is collapsed, so the absence is checked against the full list.
  const change = categories.locator('[data-picker-change][aria-expanded="false"]')
  if ((await change.count()) === 1) await change.click()
  const toggle = categories.locator('[data-picker-toggle][aria-expanded="false"]')
  await categories.locator('button').first().waitFor({ timeout: 10000 })
  if ((await toggle.count()) === 1) await toggle.click()
  check('(g) the income categories do not', await gifts.count(), 0)
  await ctx.close()
}

// (h) A viewer.
async function viewer(browser) {
  console.log('\n=== (h) a view-only viewer gets no buttons; Limited rows follow data-limited-rows')
  const owner = await makeUser('h-owner')
  const view = await makeUser('h-viewer')
  const today = manilaToday()
  const bank = await account(owner, 'Joint Checking')
  const visa = await card(owner, bank, 'Joint Visa')
  const anchor = Math.min(25, Math.max(5, Number(today.slice(8, 10))))
  await entry(owner, { name: 'Netflix', amount: 549, account_id: visa.id, next_occurrence: wire(addDays(today, 2)) })
  await entry(owner, { name: 'Spotify', amount: 279, account_id: visa.id, next_occurrence: wire(addMonths(today, -2, anchor)), anchor_day: anchor })
  await unposted(owner, visa, addDays(today, -3), 180, 'Coffee')
  await post(owner.token, `/accounts/${visa.id}/shares`, { email: view.email, role: 'viewer' })

  const snapshot = await snapshotOf(view)
  const limitedItems = new Map([
    ...snapshot.payables.filter((p) => p.view === 'limited'),
    ...snapshot.card_charges.flatMap((c) => c.charges).filter((c) => c.view === 'limited'),
  ].map((item) => [item.public_id, item.display_name]))
  const limitedIds = limitedItems
  console.log(`    the viewer's snapshot has ${limitedIds.size} Limited item(s): ${[...limitedIds.values()].join(', ')}`)
  const { ctx, page } = await openDue(browser, view)
  const mode = await page.locator('[data-testid="due-section"]').getAttribute('data-limited-rows')
  console.log(`    data-limited-rows: ${mode}`)
  check('(h) the setting is text or drop', ['text', 'drop'].includes(mode), true)
  const shown = await allDueRows(page)
  check('(h) no row on any page shows a button', [await page.locator(`[data-testid="due-section"] ${ACTION_BUTTONS}`).count(), shown.flatMap((r) => r.buttons)], [0, []])
  const limited = shown.filter((r) => r.view === 'limited')
  if (mode === 'drop') {
    check('(h) drop: no Limited rows', limited.length, 0)
    check('(h) drop: no rows at all', shown.length, 0)
    check('(h) drop: no pager', await hasPager(page), false)
  } else {
    check('(h) text: each Limited item is listed once', [limitedIds.size > 0, limited.length], [true, limitedIds.size])
    check('(h) text: the rows carry the API\'s display names', limited.map((r) => r.name).sort(), [...limitedItems.values()].sort())
    check('(h) text: every row is Limited', shown.length, limited.length)
    // 3 rows or fewer fit on one page; more get a pager.
    check(`(h) text: ${limitedIds.size <= 3 ? 'no pager' : 'a pager'} for ${limitedIds.size} Limited item(s)`, await hasPager(page), limitedIds.size > 3)
  }
  // The viewer sees other people's rows as Limited, which are on neither tab as one-offs: Not posted yet is empty.
  await openDueTab(page, 'not-posted')
  check('(h) the viewer\'s Not posted badge is 0 and the tab says so',
    [(await page.locator('[data-testid="due-not-posted-count"]').textContent())?.trim(), await page.locator('[data-testid="due-not-posted-empty"]').count()], ['0', 1])
  // The dashboard keeps showing the viewer its Limited charges as text.
  await page.goto(`${stack.webUrl}/`)
  await page.locator('[data-testid="card-charges"]').waitFor()
  await settle(page)
  const dash = page.locator('[data-testid="card-charge-row"][data-view="limited"]')
  check('(h) the dashboard still shows the viewer Limited charges', (await dash.count()) > 0, true)
  await ctx.close()
}

// (i) A paused entry, then resumed.
async function pausedEntry(browser) {
  console.log('\n=== (i) a paused entry is not listed; resuming skips the paused months')
  const w = await seed()
  const { ctx, page } = await openDue(browser, w.u)
  check('(i) the paused Gym is not listed on any page', (await allDueRows(page)).filter((r) => r.text.includes('Gym')).length, 0)
  check('(i) the API lists no missed Gym', missedFor(await snapshotOf(w.u), w.gym.id), undefined)

  await page.goto(`${stack.webUrl}/allocations`)
  await page.locator('[data-testid^="kind-section-"]').first().waitFor()
  await page.locator('[data-testid="kind-section-cash"] article').filter({ has: page.getByText('Gym', { exact: true }) }).click()
  // The entry form's status toggle; the page's status filters have "Paused" buttons too.
  const pausedToggle = page.locator('form').getByRole('button', { name: 'Paused', exact: true })
  await pausedToggle.waitFor()
  check('(i) no resume note while paused', await page.locator('[data-testid="recurring-resume-note"]').count(), 0)
  await pausedToggle.click()
  check('(i) the skip note shows on resume', await page.locator('[data-testid="recurring-resume-note"]').count(), 1)
  const put = page.waitForResponse((r) => r.request().method() === 'PUT' && new URL(r.url()).pathname.endsWith(`/budget-entries/${w.gym.id}`))
  await page.getByRole('button', { name: 'Update recurring entry' }).click()
  const res = await put
  const body = JSON.parse(res.request().postData() || '{}')
  check('(i) the save is 200 and sends is_active true with no next_occurrence', [res.status(), body.is_active, 'next_occurrence' in body], [200, true, false])
  const next = (await get(w.u.token, `/budget-entries/${w.gym.id}`)).next_occurrence.slice(0, 10)
  console.log(`    next_occurrence after resume: ${next}`)
  check('(i) the API\'s next_occurrence is on or after today', next >= w.today, true)
  check('(i) the API lists no missed Gym', missedFor(await snapshotOf(w.u), w.gym.id), undefined)
  await openTransactions(page)
  check('(i) no missed Gym row appears on any page', (await rowsOf(page, 'Gym', 'missed')).length, 0)
  await ctx.close()
}

// (j) Missed cash, income and transfer.
async function missedKinds(browser) {
  console.log('\n=== (j) missed cash, income and transfer occurrences; Post all N due clears a row')
  const w = await seed()
  const snapshot = await snapshotOf(w.u)
  const { ctx, page } = await openDue(browser, w.u)
  const cases = [
    ['Old Rent', w.oldRent, 'due-mark-paid'],
    ['Old Salary', w.oldSalary, 'due-mark-received'],
    ['Old Save', w.oldSave, 'due-mark-paid'],
  ]
  for (const [name, e, button] of cases) {
    const missed = missedFor(snapshot, e.id)
    const rows = await rowsOf(page, name, 'missed')
    check(`(j) ${name}: one missed row with the API's count`, [rows.length, rows[0]?.sub],
      [1, `${missed.unlinked_count} missed since ${fmt(missed.oldest_unlinked)}`])
    check(`(j) ${name}: ${button}`, rows[0]?.buttons, [button])
  }

  const row = await showRow(page, recRows(page, 'Old Rent', 'missed'))
  const n = missedFor(snapshot, w.oldRent.id).unlinked_count
  await row.locator('[data-testid="due-mark-paid"]').click()
  if (!(await dialogOpened(dialog(page).locator('[data-testid="mark-paid-occurrence"]'), '(j) Mark paid on Old Rent opened the dialog'))) return ctx.close()
  // Post all counts every due occurrence, today's included, so N is the API's due_unposted, not the missed count.
  const listed = await get(w.u.token, `/budget-entries/${w.oldRent.id}/occurrences?include=${missedFor(snapshot, w.oldRent.id).oldest_unlinked}`)
  const due = listed.due_unposted
  console.log(`    missed ${n}; due_unposted ${due}`)
  const postAll = dialog(page).locator('[data-testid="mark-paid-post-all"]')
  check('(j) the dialog offers Post all N due with the API\'s due count', ((await postAll.textContent()) ?? '').trim().startsWith(`Post all ${due} due`), true)
  const done = page.waitForResponse((r) => r.url().endsWith(`/budget-entries/${w.oldRent.id}/materialize-due`))
  await postAll.click()
  const res = await done
  check('(j) Post all due is 200 with N created', [res.status(), (await res.json()).results.map((r) => r.outcome)], [200, Array(due).fill('created')])
  await dialog(page).waitFor({ state: 'detached' })
  await gone(recRows(page, 'Old Rent', 'missed'))
  check('(j) the Old Rent missed row is gone from every page', (await rowsOf(page, 'Old Rent', 'missed')).length, 0)
  check('(j) the API reports nothing missed for it', missedFor(await snapshotOf(w.u), w.oldRent.id), undefined)
  await ctx.close()
}

// (k) Charged on a missed month.
async function chargedMissed(browser) {
  console.log('\n=== (k) Charged on Spotify\'s oldest missed month: one fewer missed, one pending row')
  const w = await seed()
  const before = missedFor(await snapshotOf(w.u), w.spotify.id)
  console.log(`    unlinked_count ${before.unlinked_count}; oldest_unlinked ${before.oldest_unlinked}`)
  const { ctx, page } = await openDue(browser, w.u)
  // Spotify is an open-ended card subscription: its missed row is on Subscriptions (STU-511).
  await openDueTab(page, 'subscriptions')
  const row = await showRow(page, recRows(page, 'Spotify', 'missed'))
  await row.locator('[data-testid="due-charged"]').click()
  if (!(await dialogOpened(dialog(page).locator('[data-testid="mark-paid-occurrence"]'), '(k) Charged opened the Mark paid dialog'))) return ctx.close()
  check('(k) the dialog opens on the oldest missed month', await dialog(page).locator('[data-testid="mark-paid-occurrence"]').inputValue(), before.oldest_unlinked)
  const done = page.waitForResponse((r) => r.url().endsWith(`/budget-entries/${w.spotify.id}/materialize`))
  await dialog(page).locator('[data-testid="mark-paid-charged"]').click()
  const res = await done
  const body = JSON.parse(res.request().postData() || '{}')
  check('(k) Charged sends is_posted false for that month (201)', [res.status(), body.is_posted], [201, false])
  await dialog(page).waitFor({ state: 'detached' })
  const after = missedFor(await snapshotOf(w.u), w.spotify.id)
  const left = before.unlinked_count - 1
  check('(k) the API reports one fewer missed month', after?.unlinked_count ?? 0, left)
  await page.waitForFunction(
    (text) => !text || [...document.querySelectorAll('[data-testid="due-missed-text"]')].some((e) => e.textContent.startsWith(text)),
    left > 0 ? `${left} missed since` : '', { timeout: 15000 }).catch(() => {})
  await settle(page)
  const text = left > 0 ? (await rowsOf(page, 'Spotify', 'missed'))[0]?.sub : null
  check('(k) the missed row shows one fewer', text, left > 0 ? `${left} missed since ${fmt(after.oldest_unlinked)}` : null)
  // The recorded month is a pending row: it is listed in Due, not Subscriptions.
  await openDueTab(page, 'due')
  const pending = await rowsOf(page, 'Spotify', 'pending')
  check('(k) the charged month is listed once as a pending row with Posted', [pending.length, pending[0]?.buttons], [1, ['due-posted']])
  await ctx.close()
}

// (l) An ended installment.
async function endedInstallment(browser) {
  console.log('\n=== (l) an ended installment is not listed and cannot be recorded')
  const w = await seed()
  const gadget = await entry(w.u, {
    name: 'Gadget', amount: 3000, account_id: w.visa.id, next_occurrence: wire(addDays(w.today, 1)),
    end_mode: 'after_occurrences', max_occurrences: 1,
  })
  const last = await api(w.u.token, 'POST', `/budget-entries/${gadget.id}/materialize`, {})
  check('(l) the last payment is recorded (201)', last.status, 201)
  const ended = await get(w.u.token, `/budget-entries/${gadget.id}`)
  check('(l) the entry has ended', ended.is_active, false)
  const { ctx, page } = await openDue(browser, w.u)
  check('(l) the ended installment is not listed on any page', (await allDueRows(page)).filter((r) => r.text.includes('Gadget')).length, 0)
  check('(l) nor is it a plan row on Installments', (await readTab(page, 'installments')).filter((r) => r.text.includes('Gadget')).length, 0)
  const again = await api(w.u.token, 'POST', `/budget-entries/${gadget.id}/materialize`, {})
  check('(l) recording it again is refused: 409 "This entry has ended"', [again.status, again.json?.detail], [409, 'This entry has ended'])
  await ctx.close()
}

// (m) Linked pending ids past the API's 500-id limit.
async function manyLinkedIds(browser) {
  console.log('\n=== (m) 601 linked pending ids: batches of 500, merged; a failed batch shows an error')
  const u = await makeUser('m')
  const today = manilaToday()
  const anchor = Math.min(25, Math.max(5, Number(today.slice(8, 10))))
  const bank = await account(u, 'M Checking')
  const start = addMonths(today, -2, anchor)
  const water = await entry(u, { name: 'Water', amount: 900, account_id: bank.id, next_occurrence: wire(start), anchor_day: anchor })
  const linked = await post(u.token, '/transactions/', {
    account_id: bank.id, transaction_type: 'debit', amount: 900, description: 'Water bill',
    transaction_date: wire(start), is_posted: false, budget_entry_id: water.id,
  })
  const real = missedFor(await snapshotOf(u), water.id)
  check('(m) the API names the linked pending row', real?.pending_transaction_ids, [linked.id])

  const { ctx, page } = await newPage(browser)
  await uiLogin(page, u)
  // 600 more ids no one can read (they match nothing) on Water's missed row.
  const padding = Array.from({ length: 600 }, (_, i) => 900_000_000 + i)
  await page.route((url) => url.pathname.endsWith('/api/v1/dashboard/snapshot'), async (route) => {
    const res = await route.fetch()
    const body = await res.json()
    for (const m of body.missed) if (m.entry_id === water.id) m.pending_transaction_ids = [...m.pending_transaction_ids, ...padding]
    await route.fulfill({ response: res, json: body })
  })
  const batches = []
  page.on('response', (r) => {
    const url = new URL(r.url())
    if (url.pathname.endsWith('/api/v1/transactions/') && url.searchParams.getAll('ids').length > 0) {
      batches.push({ size: url.searchParams.getAll('ids').length, status: r.status() })
    }
  })
  await openTransactions(page)
  check('(m) the ids are asked for in two batches of at most 500, both 200',
    batches.map((b) => [b.size, b.status]).sort((a, b) => b[0] - a[0]), [[500, 200], [101, 200]])
  check('(m) the linked pending row is listed once', (await rowsOf(page, 'Water bill', 'pending')).length, 1)
  check('(m) no error line', await page.locator('[data-testid="due-pending-error"]').count(), 0)

  // A failed batch.
  await page.route((url) => url.pathname.endsWith('/api/v1/transactions/') && url.searchParams.getAll('ids').length > 0,
    (route) => route.fulfill({ status: 500, json: { detail: 'boom' } }))
  await openTransactions(page)
  const error = page.locator('[data-testid="due-pending-error"]')
  await error.waitFor({ timeout: 15000 }).catch(() => {})
  check('(m) a failed batch shows an error in the section', (await error.textContent().catch(() => null))?.trim(), 'Could not load some pending transactions.')
  await ctx.close()
}

// (n) Pagination and order, on a fresh user with exactly 7 rows.
async function pagination(browser) {
  console.log('\n=== (n) 3 rows a page, overdue first: a fresh user with exactly 7 rows')
  const u = await makeUser('n')
  const today = manilaToday()
  const anchor = Math.min(25, Math.max(5, Number(today.slice(8, 10))))
  const stale = (months) => addMonths(today, -months, anchor)
  const bank = await account(u, 'N Checking')
  const cash = (name, day, extra = {}) => entry(u, { name, amount: 1000, account_id: bank.id, next_occurrence: wire(day), ...extra })
  // Overdue: two entries whose occurrences passed unrecorded (the backend lists those as missed rows,
  // one per entry) and that end with the last of them, so no later occurrence adds a row; and a pending
  // transaction dated 20 days ago.
  await cash('Zulu Old', stale(3), { anchor_day: anchor, end_mode: 'after_occurrences', max_occurrences: 3 })
  await cash('Mid Fee', stale(1), { anchor_day: anchor, end_mode: 'after_occurrences', max_occurrences: 1 })
  // Coffee is hand-linked to a one-occurrence entry, so it is tied and stays in Due (a one-off is on Not posted yet).
  const coffeeDay = addDays(today, -20)
  const coffeePlan = await cash('Coffee Plan', coffeeDay, { end_mode: 'after_occurrences', max_occurrences: 1 })
  const coffee = await post(u.token, '/transactions/', {
    account_id: bank.id, transaction_type: 'debit', amount: 180, description: 'Coffee',
    transaction_date: wire(coffeeDay), is_posted: false, budget_entry_id: coffeePlan.id,
  })
  check('(n) the API names Coffee on the plan\'s missed row', missedFor(await snapshotOf(u), coffeePlan.id)?.pending_transaction_ids, [coffee.id])
  // Not overdue: due today (the section lists no later day), so by name. Zeta Bill is the last row, on page 3.
  await cash('Today Bill', today)
  await cash('Rent', today)
  await entry(u, { name: 'Salary', entry_type: 'income', amount: 30000, account_id: bank.id, next_occurrence: wire(today) })
  await cash('Zeta Bill', today)

  const { ctx, page } = await openDue(browser, u)
  const names = async () => (await page.locator('[data-testid="due-row"]').evaluateAll((els) => els.map((e) => e.querySelector('p')?.textContent.trim())))
  const badge = async () => (await page.locator('[data-testid="due-count"]').textContent())?.trim()
  const all = await allDueRows(page)
  check('(n) exactly 7 rows: the 2 overdue entries are missed rows, plus 1 pending and 4 recurring',
    [all.length, all.map((r) => r.kind).sort()], [7, ['missed', 'missed', 'pending', 'recurring', 'recurring', 'recurring', 'recurring']])
  check('(n) the badge is the total', await badge(), '7')
  check('(n) the pager reads 1–3 of 7', await pagerLabel(page), '1–3 of 7')
  check('(n) page 1 has exactly 3 rows, oldest overdue first (the overdue pending row is among them)', await names(), ['Zulu Old', 'Mid Fee', 'Coffee'])
  const first = await allDueRows(page)
  check('(n) all 3 rows on page 1 are overdue', first.slice(0, 3).map((r) => r.kind === 'missed' || r.overdue), [true, true, true])
  check('(n) the overdue pending row is ahead of every non-overdue recurring row',
    first.findIndex((r) => r.name === 'Coffee') < first.findIndex((r) => r.name === 'Today Bill'), true)
  check('(n) the order over all pages', first.map((r) => r.name), ['Zulu Old', 'Mid Fee', 'Coffee', 'Rent', 'Salary', 'Today Bill', 'Zeta Bill'])

  await nextButton(page).click()
  await page.locator('[data-testid="due-pager"] button[aria-current="page"]').filter({ hasText: /^2$/ }).waitFor()
  check('(n) Next goes to page 2: 4–6 of 7, the badge unchanged', [await pagerLabel(page), await names(), await badge()], ['4–6 of 7', ['Rent', 'Salary', 'Today Bill'], '7'])
  await previousButton(page).click()
  await page.locator('[data-testid="due-pager"] button[aria-current="page"]').filter({ hasText: /^1$/ }).waitFor()
  check('(n) Previous goes back to page 1', [await pagerLabel(page), await names()], ['1–3 of 7', ['Zulu Old', 'Mid Fee', 'Coffee']])

  await goToPage(page, 3)
  check('(n) page 3 has the last row, 7–7 of 7', [await pagerLabel(page), await names()], ['7–7 of 7', ['Zeta Bill']])
  await openTransactions(page)
  check('(n) a fresh load lands on page 1', [await currentPage(page), await pagerLabel(page)], [1, '1–3 of 7'])

  // The last page empties: the view lands on the new last page, not an empty one.
  await goToPage(page, 3)
  await page.locator('[data-testid="due-row"]').filter({ has: page.locator('p', { hasText: /^Zeta Bill$/ }) }).locator('[data-testid="due-mark-paid"]').click()
  if (!(await dialogOpened(dialog(page).locator('[data-testid="mark-paid-occurrence"]'), '(n) Mark paid on Zeta Bill opened the dialog'))) return ctx.close()
  const done = page.waitForResponse((r) => r.url().endsWith('/materialize'))
  await dialog(page).locator('[data-testid="mark-paid-submit"]').click()
  check('(n) Mark paid on the only row of page 3 is created (201)', (await done).status(), 201)
  await dialog(page).waitFor({ state: 'detached' })
  await page.locator('[data-testid="due-count"]').filter({ hasText: /^6$/ }).waitFor({ timeout: 15000 }).catch(() => {})
  await settle(page)
  check('(n) the view lands on the new last page, not an empty one', [await badge(), await currentPage(page), await pagerLabel(page), await names()],
    ['6', 2, '4–6 of 6', ['Rent', 'Salary', 'Today Bill']])

  // The clamp sticks: when the list grows back to 7 rows, page 2 stays page 2.
  await cash('Eta Bill', today)
  await cash('Theta Bill', today)
  await page.locator('[data-testid="due-row"]').filter({ has: page.locator('p', { hasText: /^Salary$/ }) }).locator('[data-testid="due-mark-received"]').click()
  if (!(await dialogOpened(dialog(page).locator('[data-testid="mark-paid-occurrence"]'), '(n) Mark received on Salary opened the dialog'))) return ctx.close()
  await dialog(page).locator('[data-testid="mark-paid-submit"]').click()
  await dialog(page).waitFor({ state: 'detached' })
  await page.locator('[data-testid="due-count"]').filter({ hasText: /^7$/ }).waitFor({ timeout: 15000 }).catch(() => {})
  await settle(page)
  check('(n) after the list grows back to 7 the view stays on page 2', [await badge(), await currentPage(page), await pagerLabel(page), await names()],
    ['7', 2, '4–6 of 7', ['Eta Bill', 'Rent', 'Theta Bill']])
  await ctx.close()
}

// (o) In-app navigation from the dashboard to Transactions.
async function inAppRefetch(browser) {
  console.log('\n=== (o) opening Plans in-app from the dashboard refetches the snapshot')
  const w = await seed()
  const { ctx, page } = await newPage(browser)
  await uiLogin(page, w.u)
  await page.locator('[data-testid="payables"]').waitFor()
  await settle(page)
  const snap = page.waitForResponse((r) => r.request().method() === 'GET' && new URL(r.url()).pathname.endsWith('/api/v1/dashboard/snapshot'), { timeout: 15000 }).catch(() => null)
  await page.locator('a[data-onboarding="nav-allocations"]:visible').first().click()
  await page.waitForURL((url) => url.pathname === '/allocations')
  check('(o) the section asks for a fresh snapshot after the in-app navigation', (await snap)?.status() ?? null, 200)
  await ctx.close()
}

/** A GET of the section's window query (no ids, no start_date), optionally at one of `offsets`. */
const isWindowUrl = (url, offsets) =>
  url.pathname.endsWith('/api/v1/transactions/') &&
  url.searchParams.get('is_posted') === 'false' && url.searchParams.get('limit') === '1000' &&
  url.searchParams.has('end_date') && !url.searchParams.has('ids') && !url.searchParams.has('start_date') &&
  (offsets === undefined || offsets.includes(url.searchParams.get('offset')))
const isWindowRequest = (request, offsets) => request.method() === 'GET' && isWindowUrl(new URL(request.url()), offsets)
/** The next response of the window query at `offset`, or null after `ms`. */
const windowResponse = (page, offset, ms = 15000) =>
  page.waitForResponse((r) => isWindowRequest(r.request(), [offset]), { timeout: ms }).catch(() => null)
/** The section's rows on the page on screen, by their first line. */
const dueNames = (page) => page.locator('[data-testid="due-row"]').evaluateAll((els) => els.map((e) => e.querySelector('p')?.textContent.trim()))
/** The Not posted yet badge: (p) and (q) work on one-off rows, which are on that tab. */
const dueBadge = async (page) => (await page.locator('[data-testid="due-not-posted-count"]').textContent())?.trim()
const waitForBadge = (page, text, ms = 15000) =>
  page.locator('[data-testid="due-not-posted-count"]').filter({ hasText: new RegExp(`^${text}$`) }).waitFor({ timeout: ms }).catch(() => {})
const loadMoreButton = (page) => page.locator('[data-testid="due-load-more"]')
/** A pending row whose description is exactly `name`, on the page on screen (pendRows matches any substring, ignoring case). */
const pendRow = (page, name) =>
  page.locator('[data-testid="due-row"][data-kind="pending"]').filter({ has: page.locator('p', { hasText: new RegExp(`^${name}$`) }) })
/** Posting closes the actions modal at once and saves in the background (STU-605): wait for it to be gone. */
async function closeActions(page) {
  await page.getByRole('button', { name: 'Close actions modal' }).waitFor({ state: 'hidden', timeout: 5000 })
}
/** Mark posted on the pending row named `name` (on the page on screen), then save: the PUT's status. */
async function postFromSection(page, name, txnId) {
  await pendRow(page, name).locator('[data-testid="due-mark-posted"]').click()
  return (await savePosted(page, txnId)).status()
}

// (p) Load-more batches stay live.
async function loadMoreLive(browser) {
  console.log('\n=== (p) Load more batches stay live: a posted row leaves, a slid row stays, a new day restarts the window')
  const u = await makeUser('p')
  const today = manilaToday()
  const bank = await account(u, 'P Checking')
  const t0 = Date.now()
  const rows = await seedWindow(u, bank, 999, [['Early', addDays(today, -3)], ['Edge', addDays(today, -4)], ['Tail', addDays(today, -6)]])
  console.log(`    seeded 1002 pending rows in ${((Date.now() - t0) / 1000).toFixed(1)} s`)
  const first = await get(u.token, '/transactions/?is_posted=false&limit=1000&offset=0')
  check('(p) API: batch 0 has more and ends with Early', [first.has_more, first.items.at(-1)?.description], [true, 'Early'])
  const second = await get(u.token, '/transactions/?is_posted=false&limit=1000&offset=1000')
  check('(p) API: batch 1 is Edge and Tail', second.items.map((t) => t.description), ['Edge', 'Tail'])

  const { ctx, page } = await openDue(browser, u)
  await openDueTab(page, 'not-posted')
  check('(p) before Load more: badge 1, Early only, Load more offered',
    [await dueBadge(page), await dueNames(page), await loadMoreButton(page).isVisible()], ['1', ['Early'], true])
  await loadMoreButton(page).click()
  await waitForBadge(page, '3')
  await settle(page)
  check('(p) after Load more: Tail, Edge, Early on one page, Load more hidden',
    [await dueNames(page), await loadMoreButton(page).isVisible()], [['Tail', 'Edge', 'Early'], false])

  // Post Early, the last row of batch 0: Edge slides from batch 1 into batch 0.
  await pendRow(page, 'Early').locator('[data-testid="due-mark-posted"]').click()
  const refetched = [windowResponse(page, '0'), windowResponse(page, '1000')]
  const early = await savePosted(page, rows.Early.id)
  check('(p) posting Early saves it (200)', early.status(), 200)
  await closeActions(page)
  await Promise.all(refetched)
  await gone(pendRow(page, 'Early'))
  await settle(page)
  const afterEarly = await dueNames(page)
  check('(p) the row posted from the earlier batch is gone', [afterEarly.includes('Early'), (await rowsOf(page, 'Early', 'pending')).length], [false, 0])
  check('(p) the row that slid across the batch boundary is still listed', await dueNames(page), ['Tail', 'Edge'])

  // A new day, in a second context whose clock is two minutes before Manila's midnight.
  const night = await newPage(browser, { timezoneId: 'Asia/Manila' })
  await night.page.clock.install({ time: new Date(`${today}T15:58:00Z`) })
  await uiLogin(night.page, u)
  await openTransactions(night.page)
  await openDueTab(night.page, 'not-posted')
  await loadMoreButton(night.page).click()
  await waitForBadge(night.page, '2')
  await settle(night.page)
  let secondBatch = 0
  night.page.on('request', (r) => { if (isWindowRequest(r, ['1000'])) secondBatch++ })
  // Playwright reads '03:00' as mm:ss: three minutes, 23:58 to 00:01 Manila.
  await night.page.clock.fastForward('03:00')
  await loadMoreButton(night.page).waitFor({ timeout: 15000 }).catch(() => {})
  await settle(night.page)
  check('(p) a new day restarts the window: one batch, Load more again',
    [await dueNames(night.page), await dueBadge(night.page), await loadMoreButton(night.page).isVisible()], [['Edge'], '1', true])
  check('(p) no request for the second batch after the day turned', secondBatch, 0)
  check('(p) Not posted yet is still the selected tab after the day changed', await night.page.locator('[data-testid="due-tab-not-posted"]').getAttribute('aria-selected'), 'true')
  await night.ctx.close()

  // Back on the first page (real clock): post Tail, the only row of the last loaded batch.
  const tail = await postFromSection(page, 'Tail', rows.Tail.id)
  if (tail !== 200) throw new Error(`(p) posting Tail returned ${tail}: the first context's session may have ended after the second login; stopping`)
  check('(p) posting Tail from the first context saves it (200)', tail, 200)
  await closeActions(page)
  await waitForBadge(page, '1')
  await settle(page)
  check('(p) the row posted from the last loaded batch is gone', (await rowsOf(page, 'Tail', 'pending')).length, 0)
  check('(p) after posting from the last batch only Edge is listed and Load more is hidden',
    [await dueNames(page), await loadMoreButton(page).isVisible()], [['Edge'], false])
  await ctx.close()
}

// (q) Out-of-order window refetches.
async function outOfOrderRefetch(browser) {
  console.log('\n=== (q) out-of-order window refetches: the selected page survives and a row in two batches counts once')
  const u = await makeUser('q')
  const today = manilaToday()
  const bank = await account(u, 'Q Checking')
  const names = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H']
  const t0 = Date.now()
  const rows = await seedWindow(u, bank, 996, names.map((name, i) => [name, addDays(today, -(i + 1))]))
  console.log(`    seeded 1004 pending rows in ${((Date.now() - t0) / 1000).toFixed(1)} s`)
  const second = await get(u.token, '/transactions/?is_posted=false&limit=1000&offset=1000')
  check('(q) API: batch 1 is E, F, G, H', second.items.map((t) => t.description), ['E', 'F', 'G', 'H'])

  const { ctx, page } = await openDue(browser, u)
  await openDueTab(page, 'not-posted')
  await loadMoreButton(page).click()
  await waitForBadge(page, '8')
  await settle(page)
  check('(q) after Load more: 8 rows, H G F on page 1', [await dueBadge(page), await dueNames(page)], ['8', ['H', 'G', 'F']])

  /**
   * Holds the next GET of each window batch (offset 0 and 1000). Returns the held routes, or null
   * (after releasing whatever was held and removing the route) unless exactly those two were held in 10 s.
   */
  const hold = async () => {
    const held = []
    const matcher = (url) => isWindowUrl(url, ['0', '1000'])
    const handler = (route) => {
      if (route.request().method() !== 'GET') return route.continue()
      held.push({ route, offset: new URL(route.request().url()).searchParams.get('offset') })
    }
    await page.route(matcher, handler)
    return {
      wait: async (round) => {
        const until = Date.now() + 10000
        while (held.length < 2 && Date.now() < until) await page.waitForTimeout(100)
        const offsets = held.map((h) => h.offset).sort()
        check(`(q) round ${round}: both window batches were requested and held`, offsets, ['0', '1000'])
        if (JSON.stringify(offsets) === JSON.stringify(['0', '1000'])) return true
        await Promise.all(held.map((h) => h.route.continue().catch(() => {})))
        await page.unroute(matcher, handler)
        return false
      },
      release: async (offset) => {
        const h = held.find((x) => x.offset === offset)
        const response = page.waitForResponse((r) => r.request() === h.route.request(), { timeout: 15000 }).catch(() => null)
        await h.route.continue()
        return (await response)?.status() ?? null
      },
      remove: () => page.unroute(matcher, handler),
    }
  }

  /**
   * Mark posted on `name`, a row of the page on screen: opens the form, waits for the page to be
   * quiet, arms the hold, then saves, so the hold catches the window refetch that this post starts.
   * Returns { held, status }.
   */
  const postHeld = async (name, txnId) => {
    await pendRow(page, name).locator('[data-testid="due-mark-posted"]').click()
    await page.getByRole('button', { name: 'Save posted amount' }).waitFor()
    await waitQuiet(page)
    const held = await hold()
    return { held, status: (await savePosted(page, txnId)).status() }
  }

  // Round 1, page 3. The section lists the oldest first, 3 a page: H G F | E D C | B A. Batch 0 holds
  // the 996 fillers (today+5, never listed) and the 4 newest named rows A B C D; batch 1 is E F G H.
  // B is on page 3 and in batch 0, so posting it frees a batch-0 slot: for a row to be pushed into
  // batch 1, two rows must move in, so the API moves H and G to yesterday (the old round moved only H,
  // because it posted G from batch 1). After the post, batch 0 = A H G C, batch 1 = D E F.
  // Batch 1 lands first: old batch 0 (A B C D) + new batch 1 (D E F) = 6 rows with D once, so the
  // badge reads 6 and the view shows page 2, 4–6 of 6 (a double count reads 7; no merge keeps 8).
  // Batch 0 then lands: A H G C D E F = 7, and the selected page 3 is back: 7–7 of 7.
  await goToPage(page, 3)
  check('(q) round 1: page 3 is on screen with B on it', [await currentPage(page), await pendRow(page, 'B').count()], [3, 1])
  const moveH = await api(u.token, 'PUT', `/transactions/${rows.H.id}`, { transaction_date: wire(addDays(today, -1)) })
  check('(q) round 1: the API moves H to yesterday (200)', moveH.status, 200)
  const moveG = await api(u.token, 'PUT', `/transactions/${rows.G.id}`, { transaction_date: wire(addDays(today, -1)) })
  check('(q) round 1: the API moves G to yesterday (200)', moveG.status, 200)
  let posted = await postHeld('B', rows.B.id)
  let held = posted.held
  check('(q) round 1: posting B from page 3 saves it (200)', posted.status, 200)
  if (await held.wait(1)) {
    const late = await held.release('1000')
    await waitForBadge(page, '6')
    check('(q) round 1: while batch 0 is held the badge reads 6 and the pager reads 4–6 of 6',
      [await dueBadge(page), await currentPage(page), await pagerLabel(page)], ['6', 2, '4–6 of 6'])
    const early = await held.release('0')
    check('(q) round 1: both held window responses completed with 200', [late, early], [200, 200])
    await held.remove()
    await waitForBadge(page, '7')
    await waitQuiet(page)
    await closeActions(page)
    await settle(page)
    check('(q) round 1: page 3 survives the out-of-order refetch',
      [await currentPage(page), await pagerLabel(page), await dueBadge(page)], [3, '7–7 of 7', '7'])
  }

  // Round 2, page 2. Now listed oldest first: F E D C, then A H G (all yesterday, in either order), so
  // C is 4th, on page 2; batch 0 = A H G C, batch 1 = D E F. The API moves F to yesterday and C is
  // posted from page 2: batch 0 = A H G F, batch 1 = D E. Batch 0 lands first: new batch 0 (A H G F) +
  // old batch 1 (D E F) = 6 rows with F once, so the badge reads 6 (a double count, or no merge, reads
  // 7) and page 2 reads 4–6 of 6. Batch 1 then lands: A H G F D E = 6, still page 2.
  const moveF = await api(u.token, 'PUT', `/transactions/${rows.F.id}`, { transaction_date: wire(addDays(today, -1)) })
  check('(q) round 2: the API moves F to yesterday (200)', moveF.status, 200)
  await goToPage(page, 2)
  check('(q) round 2: page 2 is on screen with C on it', [await currentPage(page), await pendRow(page, 'C').count()], [2, 1])
  posted = await postHeld('C', rows.C.id)
  held = posted.held
  check('(q) round 2: posting C from page 2 saves it (200)', posted.status, 200)
  if (await held.wait(2)) {
    const early = await held.release('0')
    await waitForBadge(page, '6')
    check('(q) round 2: the row in two batches counts once while batch 1 is held: badge 6, page 2, 4–6 of 6',
      [await dueBadge(page), await currentPage(page), await pagerLabel(page)], ['6', 2, '4–6 of 6'])
    const late = await held.release('1000')
    check('(q) round 2: both held window responses completed with 200', [early, late], [200, 200])
    await held.remove()
    await waitQuiet(page)
    await closeActions(page)
    await settle(page)
    // Reading other pages moves the view, so the page is read first.
    const onScreen = [await currentPage(page), await pagerLabel(page), await dueBadge(page)]
    const all = (await allDueRows(page)).map((r) => r.name)
    check('(q) round 2: page 2 survives', onScreen, [2, '4–6 of 6', '6'])
    check('(q) round 2: every row is listed once', [all.length === new Set(all).size, [...all].sort()], [true, ['A', 'D', 'E', 'F', 'G', 'H']])
  }
  await ctx.close()
}

// ─── The same steps on the real `/dashboard/due` (STU-603) ───────────────────
// (m), (o), (p) and (q) above assert the older request set, so they run with `/dashboard/due` answered 404.
// These four run the same scenarios against the real route: the rows, badges, pagers and out-of-order
// refetches must come out the same; only how the rows are fetched differs.

/** A GET of `/dashboard/due`, optionally of one of `pages` (the first page has no `unposted_page`). */
const isDueUrl = (url, pages) =>
  url.pathname.endsWith('/api/v1/dashboard/due') && (pages === undefined || pages.includes(url.searchParams.get('unposted_page') ?? '1'))
const isDueRequest = (request, pages) => request.method() === 'GET' && isDueUrl(new URL(request.url()), pages)
const dueResponse = (page, n, ms = 15000) =>
  page.waitForResponse((r) => isDueRequest(r.request(), [String(n)]), { timeout: ms }).catch(() => null)

// (m) on /due: the rows the missed rows link come with the answer, in no request of their own.
async function manyLinkedIdsDue(browser) {
  console.log('\n=== (m, /due) a linked pending row comes with /dashboard/due: no ids request, one row, an error line when /due fails')
  const u = await makeUser('mr')
  const today = manilaToday()
  const anchor = Math.min(25, Math.max(5, Number(today.slice(8, 10))))
  const bank = await account(u, 'MR Checking')
  const start = addMonths(today, -2, anchor)
  const water = await entry(u, { name: 'Water', amount: 900, account_id: bank.id, next_occurrence: wire(start), anchor_day: anchor })
  const linked = await post(u.token, '/transactions/', {
    account_id: bank.id, transaction_type: 'debit', amount: 900, description: 'Water bill',
    transaction_date: wire(start), is_posted: false, budget_entry_id: water.id,
  })
  const body = await get(u.token, '/dashboard/due')
  check('(m, /due) the API names the linked pending row', body.linked_pending.map((t) => t.id), [linked.id])

  const { ctx, page } = await newPage(browser)
  await uiLogin(page, u)
  const idReads = []
  page.on('request', (r) => {
    const url = new URL(r.url())
    if (r.method() === 'GET' && url.pathname.endsWith('/api/v1/transactions/') && url.searchParams.getAll('ids').length > 0) idReads.push(url.search)
  })
  await openTransactions(page)
  check('(m, /due) no request names transaction ids', idReads, [])
  check('(m, /due) the linked pending row is listed once', (await rowsOf(page, 'Water bill', 'pending')).length, 1)
  check('(m, /due) no error line', await page.locator('[data-testid="due-pending-error"]').count(), 0)

  // /due failing (not 404): the section says so.
  await page.route((url) => isDueUrl(url), (route) => route.fulfill({ status: 500, json: { detail: 'boom' } }))
  await page.goto(`${stack.webUrl}/allocations?tab=recurring`)
  await page.locator('[data-testid="due-section"]').waitFor()
  await page.getByText('Could not load what is due.').waitFor({ timeout: 15000 }).catch(() => {})
  check('(m, /due) a failed /due shows the section error', await page.getByText('Could not load what is due.').count() > 0, true)
  await ctx.close()
}

// (o) on /due: in-app navigation from the dashboard to Transactions.
async function inAppRefetchDue(browser) {
  console.log('\n=== (o, /due) opening Plans in-app from the dashboard reads /dashboard/due')
  const w = await seed()
  const { ctx, page } = await newPage(browser)
  await uiLogin(page, w.u)
  await page.locator('[data-testid="payables"]').waitFor()
  await settle(page)
  const due = page.waitForResponse((r) => isDueRequest(r.request()), { timeout: 15000 }).catch(() => null)
  await page.locator('a[data-onboarding="nav-allocations"]:visible').first().click()
  await page.waitForURL((url) => url.pathname === '/allocations')
  check('(o, /due) the section asks for /dashboard/due after the in-app navigation', (await due)?.status() ?? null, 200)
  await ctx.close()
}

// (p) on /due: Load more pages stay live.
async function loadMoreLiveDue(browser) {
  console.log('\n=== (p, /due) Load more pages stay live: a posted row leaves, a slid row stays, a new day restarts the window')
  const u = await makeUser('pr')
  const today = manilaToday()
  const bank = await account(u, 'PR Checking')
  // 199 overdue fillers (the newest) fill page 1 with Early; Edge and Tail are page 2. The list reads oldest first.
  const FILLERS = 199
  const rows = await seedWindow(u, bank, FILLERS, [['Early', addDays(today, -3)], ['Edge', addDays(today, -4)], ['Tail', addDays(today, -6)]], addDays(today, -1))
  const first = (await get(u.token, '/dashboard/due')).unposted
  const second = (await get(u.token, '/dashboard/due?unposted_page=2')).unposted
  check('(p, /due) API: page 1 has more and ends with Early', [first.items.length, first.has_more, first.items.at(-1)?.description], [200, true, 'Early'])
  check('(p, /due) API: page 2 is Edge and Tail', second.items.map((t) => t.description), ['Edge', 'Tail'])
  const total = FILLERS + 3

  const { ctx, page } = await openDue(browser, u)
  await openDueTab(page, 'not-posted')
  check('(p, /due) before Load more: 200 rows, Early the oldest, Load more offered',
    [await dueBadge(page), (await dueNames(page))[0], await loadMoreButton(page).isVisible()], [String(FILLERS + 1), 'Early', true])
  await loadMoreButton(page).click()
  await waitForBadge(page, String(total))
  await settle(page)
  check('(p, /due) after Load more: Tail, Edge, Early first, Load more hidden',
    [await dueNames(page), await loadMoreButton(page).isVisible()], [['Tail', 'Edge', 'Early'], false])

  // Post Early, the last row of page 1: Edge slides from page 2 into page 1.
  await pendRow(page, 'Early').locator('[data-testid="due-mark-posted"]').click()
  const refetched = [dueResponse(page, 1), dueResponse(page, 2)]
  const early = await savePosted(page, rows.Early.id)
  check('(p, /due) posting Early saves it (200)', early.status(), 200)
  await closeActions(page)
  await Promise.all(refetched)
  await gone(pendRow(page, 'Early'))
  await settle(page)
  check('(p, /due) the row posted from the earlier page is gone', [(await dueNames(page)).includes('Early'), (await rowsOf(page, 'Early', 'pending')).length], [false, 0])
  check('(p, /due) the row that slid across the page boundary is still listed', (await dueNames(page)).slice(0, 2), ['Tail', 'Edge'])

  // A new day, in a second context whose clock is two minutes before Manila's midnight.
  const night = await newPage(browser, { timezoneId: 'Asia/Manila' })
  // The API answers dated by the page clock, as a server on the page's day would (STU-603).
  await h.alignServerDay(night.page)
  await night.page.clock.install({ time: new Date(`${today}T15:58:00Z`) })
  await uiLogin(night.page, u)
  await openTransactions(night.page)
  await openDueTab(night.page, 'not-posted')
  await loadMoreButton(night.page).click()
  await waitForBadge(night.page, String(total - 1))
  await settle(night.page)
  let secondPage = 0
  night.page.on('request', (r) => { if (isDueRequest(r, ['2'])) secondPage++ })
  // Playwright reads '03:00' as mm:ss: three minutes, 23:58 to 00:01 Manila.
  await night.page.clock.fastForward('03:00')
  await loadMoreButton(night.page).waitFor({ timeout: 15000 }).catch(() => {})
  await settle(night.page)
  check('(p, /due) a new day restarts the window: one page, Load more again',
    [(await dueNames(night.page))[0], await dueBadge(night.page), await loadMoreButton(night.page).isVisible()], ['Edge', String(FILLERS + 1), true])
  check('(p, /due) no request for the second page after the day turned', secondPage, 0)
  check('(p, /due) Not posted yet is still the selected tab after the day changed', await night.page.locator('[data-testid="due-tab-not-posted"]').getAttribute('aria-selected'), 'true')
  await night.ctx.close()

  // Back on the first page (real clock): post Tail, the only row of the last loaded page.
  const tail = await postFromSection(page, 'Tail', rows.Tail.id)
  if (tail !== 200) throw new Error(`(p, /due) posting Tail returned ${tail}: the first context's session may have ended after the second login; stopping`)
  check('(p, /due) posting Tail from the first context saves it (200)', tail, 200)
  await closeActions(page)
  await waitForBadge(page, String(FILLERS + 1))
  await settle(page)
  check('(p, /due) the row posted from the last loaded page is gone', (await rowsOf(page, 'Tail', 'pending')).length, 0)
  check('(p, /due) after posting from the last page Edge is first and Load more is hidden',
    [(await dueNames(page))[0], await loadMoreButton(page).isVisible()], ['Edge', false])
  await ctx.close()
}

// (q) on /due: out-of-order refetches of two pages.
async function outOfOrderRefetchDue(browser) {
  console.log('\n=== (q, /due) out-of-order page refetches: the selected page survives and a row in two pages counts once')
  const u = await makeUser('qr')
  const today = manilaToday()
  const bank = await account(u, 'QR Checking')
  const names = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H']
  // 196 fillers dated today are the newest, so page 1 = the fillers and A B C D; page 2 = E F G H.
  const FILLERS = 196
  const rows = await seedWindow(u, bank, FILLERS, names.map((name, i) => [name, addDays(today, -(i + 1))]), today)
  const second = (await get(u.token, '/dashboard/due?unposted_page=2')).unposted
  check('(q, /due) API: page 2 is E, F, G, H', second.items.map((t) => t.description), ['E', 'F', 'G', 'H'])
  const all8 = FILLERS + 8

  const { ctx, page } = await openDue(browser, u)
  await openDueTab(page, 'not-posted')
  await loadMoreButton(page).click()
  await waitForBadge(page, String(all8))
  await settle(page)
  check('(q, /due) after Load more: every row, H G F on page 1', [await dueBadge(page), await dueNames(page)], [String(all8), ['H', 'G', 'F']])

  /** Holds the next GET of page 1 and page 2. Returns the held routes, or false (after releasing them) unless both were held in 10 s. */
  const hold = async () => {
    const held = []
    const matcher = (url) => isDueUrl(url, ['1', '2'])
    const handler = (route) => {
      if (route.request().method() !== 'GET') return route.continue()
      held.push({ route, page: new URL(route.request().url()).searchParams.get('unposted_page') ?? '1' })
    }
    await page.route(matcher, handler)
    return {
      wait: async (round) => {
        const until = Date.now() + 10000
        while (held.length < 2 && Date.now() < until) await page.waitForTimeout(100)
        const pages = held.map((x) => x.page).sort()
        check(`(q, /due) round ${round}: both pages were requested and held`, pages, ['1', '2'])
        if (JSON.stringify(pages) === JSON.stringify(['1', '2'])) return true
        await Promise.all(held.map((x) => x.route.continue().catch(() => {})))
        await page.unroute(matcher, handler)
        return false
      },
      release: async (n) => {
        const x = held.find((y) => y.page === n)
        const response = page.waitForResponse((r) => r.request() === x.route.request(), { timeout: 15000 }).catch(() => null)
        await x.route.continue()
        return (await response)?.status() ?? null
      },
      remove: () => page.unroute(matcher, handler),
    }
  }
  const postHeld = async (name, txnId) => {
    await pendRow(page, name).locator('[data-testid="due-mark-posted"]').click()
    await page.getByRole('button', { name: 'Save posted amount' }).waitFor()
    await waitQuiet(page)
    const held = await hold()
    return { held, status: (await savePosted(page, txnId)).status() }
  }
  /** The pager label of page `n` of `count` rows. */
  const labelOf = (n, count) => `${(n - 1) * 3 + 1}–${Math.min(n * 3, count)} of ${count}`

  // Round 1, page 3. Oldest first: H G F | E D C | B A Filler. Same moves as the older-API round: the API
  // moves H and G to yesterday and B is posted, so page 1 = fillers A H G C, page 2 = D E F.
  // Page 2 lands first: old page 1 (fillers A B C D) + new page 2 (D E F) = fillers + 6 rows with D once;
  // a double count reads one more, no merge keeps all 8. Page 3 stays on screen (the rows still fill it).
  // Page 1 then lands: A H G C D E F + fillers.
  await goToPage(page, 3)
  check('(q, /due) round 1: page 3 is on screen with B on it', [await currentPage(page), await pendRow(page, 'B').count()], [3, 1])
  const moveH = await api(u.token, 'PUT', `/transactions/${rows.H.id}`, { transaction_date: wire(addDays(today, -1)) })
  check('(q, /due) round 1: the API moves H to yesterday (200)', moveH.status, 200)
  const moveG = await api(u.token, 'PUT', `/transactions/${rows.G.id}`, { transaction_date: wire(addDays(today, -1)) })
  check('(q, /due) round 1: the API moves G to yesterday (200)', moveG.status, 200)
  let posted = await postHeld('B', rows.B.id)
  let held = posted.held
  check('(q, /due) round 1: posting B from page 3 saves it (200)', posted.status, 200)
  if (await held.wait(1)) {
    const late = await held.release('2')
    await waitForBadge(page, String(FILLERS + 6))
    check('(q, /due) round 1: while page 1 is held the badge counts D once and page 3 stays',
      [await dueBadge(page), await currentPage(page), await pagerLabel(page)], [String(FILLERS + 6), 3, labelOf(3, FILLERS + 6)])
    const early = await held.release('1')
    check('(q, /due) round 1: both held responses completed with 200', [late, early], [200, 200])
    await held.remove()
    await waitForBadge(page, String(FILLERS + 7))
    await waitQuiet(page)
    await closeActions(page)
    await settle(page)
    check('(q, /due) round 1: page 3 survives the out-of-order refetch',
      [await currentPage(page), await pagerLabel(page), await dueBadge(page)], [3, labelOf(3, FILLERS + 7), String(FILLERS + 7)])
  }

  // Round 2, page 2. The API moves F to yesterday and C is posted from page 2: page 1 = fillers A H G F,
  // page 2 = D E. Page 1 lands first: new page 1 + old page 2 (D E F) = fillers + 6 rows with F once.
  const moveF = await api(u.token, 'PUT', `/transactions/${rows.F.id}`, { transaction_date: wire(addDays(today, -1)) })
  check('(q, /due) round 2: the API moves F to yesterday (200)', moveF.status, 200)
  await goToPage(page, 2)
  check('(q, /due) round 2: page 2 is on screen with C on it', [await currentPage(page), await pendRow(page, 'C').count()], [2, 1])
  posted = await postHeld('C', rows.C.id)
  held = posted.held
  check('(q, /due) round 2: posting C from page 2 saves it (200)', posted.status, 200)
  if (await held.wait(2)) {
    const early = await held.release('1')
    await waitForBadge(page, String(FILLERS + 6))
    check('(q, /due) round 2: the row in two pages counts once while page 2 is held',
      [await dueBadge(page), await currentPage(page), await pagerLabel(page)], [String(FILLERS + 6), 2, labelOf(2, FILLERS + 6)])
    const late = await held.release('2')
    check('(q, /due) round 2: both held responses completed with 200', [early, late], [200, 200])
    await held.remove()
    await waitQuiet(page)
    await closeActions(page)
    await settle(page)
    const onScreen = [await currentPage(page), await pagerLabel(page), await dueBadge(page)]
    const every = (await allDueRows(page)).map((r) => r.name)
    const named = every.filter((n) => n !== 'Filler')
    check('(q, /due) round 2: page 2 survives', onScreen, [2, labelOf(2, FILLERS + 6), String(FILLERS + 6)])
    check('(q, /due) round 2: every row is listed once', [every.length === FILLERS + 6, named.length === new Set(named).size, [...named].sort()], [true, true, ['A', 'D', 'E', 'F', 'G', 'H']])
  }
  await ctx.close()
}

// (s) STU-343: an overdue loan or shared row reads "Overdue" with its real day, not "Due today".
async function overdueEverySource(browser) {
  console.log('\n=== (s) an overdue loan and a Limited row show their real day and "Overdue"')
  const owner = await makeUser('s')
  const view = await makeUser('sv')
  const today = manilaToday()
  const bank = await account(owner, 'S Checking')
  const due = addDays(today, -10)
  await post(owner.token, '/accounts/', {
    name: 'S Car loan', account_type: 'loan', loan_kind: 'auto', balance: -90000, currency: 'PHP',
    loan_annual_rate: 6, loan_term_months: 12, loan_payment_amount: 8000,
    loan_first_payment_date: due, payment_account_id: bank.id,
  })
  await unposted(owner, bank, addDays(today, -4), 640, 'S Water bill')
  await post(owner.token, `/accounts/${bank.id}/shares`, { email: view.email, role: 'viewer' })

  const rows = async (u, name) => {
    const { ctx, page } = await newPage(browser)
    await uiLogin(page, u)
    await page.locator('[data-testid="payables"]').waitFor()
    await settle(page)
    const more = page.locator('[data-testid="payables-more"]')
    if (await more.count() && (await more.getAttribute('aria-expanded')) === 'false') await more.click()
    const text = (await page.locator('[data-testid="payable-row"]').allTextContents()).map((t) => t.replace(/\s+/g, ' ').trim())
    await ctx.close()
    return text.filter((t) => t.includes(name))
  }
  const [loan] = await rows(owner, 'S Car loan')
  check('(s) the loan row reads its real day and Overdue, not Due today', [loan?.includes(fmt(due)), loan?.includes('Overdue'), loan?.includes('Due today')], [true, true, false])
  const shared = (await rows(view, 'Shared')).filter((t) => t.includes(fmt(addDays(today, -4))))
  check('(s) the shared viewer\'s Limited row reads its real day and Overdue', [shared.length, shared[0]?.includes('Overdue')], [1, true])
}

// ─── Posted date across a statement close (e6, e7, e8) ───────────────────────
/** A card closing on yesterday's day of month, so a row dated yesterday posts across the close today. */
async function crossingCard(u, bank, name) {
  const today = manilaToday()
  const own = addDays(today, -1)
  const close = Number(own.slice(8, 10))
  return {
    own,
    today,
    ownClose: own,
    postedClose: addMonths(own, 1, close),
    acct: await card(u, bank, name, close),
  }
}
const hintText = (c) => `This puts it on the statement closing ${fmt(c.postedClose)}, not the one closing ${fmt(c.ownClose)}.`

// (e6) A posted date on another statement shows a hint in the Mark posted form; saving is not blocked.
async function postedHintMarkPosted(browser) {
  console.log('\n=== (e6) posted date across a close shows the hint')
  const u = await makeUser('e6')
  const bank = await account(u, 'E6 Checking')
  const c = await crossingCard(u, bank, 'E6 Card')
  const charge = await unposted(u, c.acct, c.own, 70, 'E6 Charge')
  await unposted(u, bank, c.own, 71, 'E6 Cash')
  const { ctx, page } = await openDue(browser, u)
  const hint = page.locator('[data-testid="posting-form-hint"]')
  await openDueTab(page, 'not-posted')
  await (await showRow(page, pendRows(page, 'E6 Cash'))).locator('[data-testid="due-mark-posted"]').click()
  await postedOnInput(page).waitFor()
  check('(e6) a cash account row shows no hint', await hint.count(), 0)
  await openTransactions(page)
  await openDueTab(page, 'not-posted')
  await (await showRow(page, pendRows(page, 'E6 Charge'))).locator('[data-testid="due-mark-posted"]').click()
  await postedOnInput(page).waitFor()
  check('(e6) the default day, past the close, shows both statements', (await hint.textContent())?.trim(), hintText(c))
  await postedOnInput(page).fill(c.own)
  check('(e6) the transaction day shows no hint', await hint.count(), 0)
  await postedOnInput(page).fill(addDays(c.own, -2))
  check('(e6) a day before the transaction day shows no hint', await hint.count(), 0)
  await postedOnInput(page).fill(c.today)
  check('(e6) the later day shows it again', (await hint.textContent())?.trim(), hintText(c))
  const put = await savePosted(page, charge.id)
  check('(e6) saving is not blocked (200)', put.status(), 200)
  check('(e6) the PUT sends the posted day', put.request().postDataJSON().posting_date.startsWith(c.today), true)
  await ctx.close()
}

// (e7) The edit form shows the same hint under its posting date.
async function postedHintEditForm(browser) {
  console.log('\n=== (e7) edit form shows the same hint')
  const u = await makeUser('e7')
  const bank = await account(u, 'E7 Checking')
  const c = await crossingCard(u, bank, 'E7 Card')
  const row = await post(u.token, '/transactions/', {
    account_id: c.acct.id, transaction_type: 'debit', amount: 80, description: 'E7 Charge',
    transaction_date: wire(c.own), is_posted: true, posting_date: `${c.today}T00:00:00Z`,
  })
  // A Manila browser at midday of the fixture's Manila day, so neither date is after the page's today (STU-836). Every
  // in-app confirmation that opens is counted.
  const { ctx, page } = await newPage(browser, { timezoneId: 'Asia/Manila' })
  await page.clock.setFixedTime(new Date(`${c.today}T12:00:00+08:00`))
  await page.addInitScript(() => {
    window.__confirmsOpened = 0
    let open = false
    const probe = () => {
      const now = document.querySelector('[data-testid="confirm-dialog"]') !== null
      if (now && !open) window.__confirmsOpened += 1
      open = now
    }
    const start = () => { new MutationObserver(probe).observe(document.documentElement, { childList: true, subtree: true }); probe() }
    if (document.documentElement) start()
    else document.addEventListener('DOMContentLoaded', start, { once: true })
  })
  await uiLogin(page, u)
  // The row is dated yesterday, which on the 1st is last month and off the list's month, so its Edit form is opened by
  // its link (`?edit=`), the same form a row click opens.
  await page.goto(`${stack.webUrl}/transactions?edit=${row.id}`)
  const modal = page.locator('div.fixed').filter({ has: page.getByRole('heading', { name: 'Edit transaction', exact: true }) })
  await modal.waitFor()
  await settle(page)
  const hint = modal.locator('[data-testid="posting-date-hint"]')
  const posting = modal.locator('[data-testid="posting-date"]')
  check('(e7) the edit form shows the hint for the stored posted day', (await hint.textContent())?.trim(), hintText(c))
  await posting.fill(c.own)
  check('(e7) the transaction day shows no hint', await hint.count(), 0)
  await posting.fill(addDays(c.own, -2))
  check('(e7) a day before the transaction day shows no hint', await hint.count(), 0)
  await posting.fill(c.today)
  check('(e7) the later day shows it again', (await hint.textContent())?.trim(), hintText(c))
  const put = page.waitForResponse((r) => r.request().method() === 'PUT' && new URL(r.url()).pathname.endsWith(`/transactions/${row.id}`))
  await modal.getByRole('button', { name: 'Save changes', exact: true }).click()
  check('(e7) saving is not blocked (200)', (await put).status(), 200)
  check('(e7) saving opens no confirmation', await page.evaluate(() => window.__confirmsOpened), 0)
  await ctx.close()
}

// (e8) A statement line posted on another day than its own reads "posted <day>"; one posted on its own day does not.
async function statementLinePostedDay(browser) {
  console.log('\n=== (e8) statement line shows its posted day')
  const u = await makeUser('e8')
  const bank = await account(u, 'E8 Checking')
  const c = await crossingCard(u, bank, 'E8 Card')
  const base = { account_id: c.acct.id, transaction_type: 'debit', amount: 90, transaction_date: wire(c.own), is_posted: true }
  await post(u.token, '/transactions/', { ...base, description: 'E8 Moved', posting_date: `${c.today}T00:00:00Z` })
  await post(u.token, '/transactions/', { ...base, description: 'E8 Same', posting_date: `${c.own}T00:00:00Z` })
  const { ctx, page } = await newPage(browser)
  await uiLogin(page, u)
  await page.goto(`${stack.webUrl}/accounts`)
  await page.locator('article').first().waitFor()
  await settle(page)
  await page.locator('article').filter({ has: page.getByText('E8 Card', { exact: true }) }).locator('[role="button"]').first().click()
  await page.locator('[data-testid="statements-panel"]').waitFor()
  await settle(page)
  for (const summary of await page.locator('[data-testid="statement"] > summary').all()) await summary.click()
  const line = (name) => page.locator('[data-testid="statements-panel"] li').filter({ hasText: name })
  const short = (day) => {
    const d = new Date(`${day}T00:00:00Z`)
    return `${new Intl.DateTimeFormat('en-US', { month: 'short', timeZone: 'UTC' }).format(d)} ${d.getUTCDate()}`
  }
  check('(e8) the moved line reads its posted day', (await line('E8 Moved').locator('[data-testid="statement-posted"]').textContent())?.trim(), `· posted ${short(c.today)}`)
  check('(e8) the moved line is on the later statement', await page.locator('[data-testid="statement"]').filter({ hasText: fmtClose(c.postedClose) }).filter({ hasText: 'E8 Moved' }).count(), 1)
  check('(e8) a line posted on its own day has no posted day', await line('E8 Same').locator('[data-testid="statement-posted"]').count(), 0)
  await ctx.close()
}
/** A statement close as the panel shows it: "Nov 5, 2026". */
const fmtClose = (day) => {
  const d = new Date(`${day}T00:00:00Z`)
  return `${new Intl.DateTimeFormat('en-US', { month: 'short', timeZone: 'UTC' }).format(d)} ${d.getUTCDate()}, ${d.getUTCFullYear()}`
}

;(async () => {
  stack = await startLocalStack()
  API = `${stack.apiUrl}/api/v1`
  const browser = await chromium.launch()
  const run = (k) => !only || only === k
  const steps = { a: dashboardReadOnly, b: listing, c: markPaidRent, d: chargedThenPosted, e: markPostedCoffee, e2: postingDateChecks, e3: statusOnlyPosting, e4: postingDateDisplay, e5: postingDefaultDay, e6: postedHintMarkPosted, e7: postedHintEditForm, e8: statementLinePostedDay, f: markReceivedSalary, g: gifts, h: viewer, i: pausedEntry, j: missedKinds, k: chargedMissed, l: endedInstallment, m: olderApi(manyLinkedIds), n: pagination, o: olderApi(inAppRefetch), r: pendingLinkedIncome, p: olderApi(loadMoreLive), q: olderApi(outOfOrderRefetch), s: overdueEverySource,
    // The same four steps on the real /dashboard/due.
    m2: manyLinkedIdsDue, o2: inAppRefetchDue, p2: loadMoreLiveDue, q2: outOfOrderRefetchDue }
  for (const [k, fn] of Object.entries(steps)) if (run(k)) await fn(browser)
  await browser.close()
  stack.stop()
  console.log(`\nRESULT: ${pass}/${total} assertions passed`)
  process.exit(pass === total ? 0 : 1)
})().catch((e) => { console.error(e); stack?.stop(); console.log(`\nRESULT (aborted): ${pass}/${total} assertions passed`); process.exit(1) })
