// Browser checks for STU-784: saving the Edit form for a posted row with no posting date
// must not stamp one. A card statement bills a posted row on the later of its transaction
// date and its posting date, so a stamped "now" moves an already-billed row onto the next
// statement.
//
// (a) AC1: a posted card row with no posting date, saved untouched, sends no posting_date
//     and the stored row still has none;
// (b) AC2: a posted row with a posting date, saved untouched, sends that date (UTC
//     midnight) and keeps it;
// (c) AC3: a date typed into Posting date is sent as UTC midnight of that day and stored;
// (d) AC4: unticking Mark as posted clears and disables the field, sends posting_date null
//     and the stored row ends with none;
// (e) STU-836: Create with a posted row and the posting date cleared sends UTC midnight of
//     the transaction date, not the current time;
// (f) STU-836: Edit that posts a pending row with the date cleared sends UTC midnight of
//     the transaction date, and the row stores that day;
// (g) clearing a posted row's posting date on Edit sends null and the stored row has none;
// (h) STU-836 AC4: a backdated posted card entry saved from Add without touching the posting
//     date stores its transaction day as the posting date and is on the statement that day
//     closes on (GET /accounts/{id}/statements), not the open one.
// Every save checks the server answered 2xx before the stored row is read.
// Every scenario checks that no browser dialog fired.
//
// Starts its own API and web app against a throwaway database (./_local_stack.cjs) and
// seeds through the API. Not wired into CI and not part of `pnpm build`. Run steps: see
// ./README.md.
//
// Check kinds: [B] behavioural, [G] guard. The script ends with RESULT: k/m and exits 0
// only when every check passed, 1 when any failed, 2 for setup.
//
// Usage: node frontend/e2e/posting-date-edit.cjs [scenario]
const { startLocalStack } = require('./_local_stack.cjs')
const h = require('./_smooth.cjs')
const d = require('./_dialogs.cjs')
const { pick } = require('./_picker.cjs')

const playwrightPath = process.env.PLAYWRIGHT_PATH || 'playwright'
let chromium
try {
  ;({ chromium } = require(playwrightPath))
} catch {
  console.error(`Cannot load Playwright from "${playwrightPath}". Set PLAYWRIGHT_PATH (see frontend/e2e/README.md).`)
  process.exit(2)
}

const only = process.argv[2]
let stack, client, user, card

const pad = (n) => String(n).padStart(2, '0')
/** The browser's local day (the browser runs in this process's time zone), `offset` days from today. */
const day = (offset = 0) => {
  const date = new Date()
  date.setDate(date.getDate() + offset)
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}
const wire = (offset) => `${day(offset)}T00:00:00`
const utcMidnight = (offset) => `${day(offset)}T00:00:00.000Z`

const formModal = (page, heading) => page.locator('div.fixed').filter({ has: page.getByRole('heading', { name: heading, exact: true }) })
const control = (modal, key) => modal.locator(`[data-field="${key}"]`)
const postedBox = (modal) => modal.getByRole('checkbox', { name: 'Mark as posted' })
const isCreate = (r) => r.method() === 'POST' && new URL(r.url()).pathname.replace(/\/$/, '').endsWith('/transactions')
const isUpdate = (r) => r.method() === 'PUT' && /\/transactions\/\d+$/.test(new URL(r.url()).pathname)
const rowFor = (page, description) => page.locator('article[data-transaction-id]').filter({ hasText: description }).first()

const seed = (description, extra = {}) =>
  client.post(user.token, '/transactions/', {
    account_id: card.id, transaction_type: 'debit', amount: 25, currency: 'PHP', description,
    transaction_date: wire(-4), is_posted: true, ...extra,
  })
const stored = async (id) => (await client.get(user.token, `/transactions/${id}`)).posting_date

async function openPage(browser) {
  const { ctx, page } = await h.newPage(browser)
  page.setDefaultTimeout(10000)
  const native = d.trackNativeDialogs(page)
  await h.uiLogin(page, stack, user)
  await page.goto(`${stack.webUrl}/transactions`)
  await page.getByRole('button', { name: 'Add transaction' }).first().waitFor()
  await h.waitQuiet(page)
  return { ctx, page, native }
}

async function openEdit(page, description) {
  const row = rowFor(page, description)
  await row.waitFor()
  await h.waitQuiet(page)
  await row.click()
  const actions = formModal(page, 'Transaction actions')
  await actions.waitFor()
  await h.waitQuiet(page)
  await actions.getByRole('button', { name: 'Edit transaction', exact: true }).click()
  const modal = formModal(page, 'Edit transaction')
  await modal.waitFor()
  await h.waitQuiet(page)
  return modal
}

/** Saves the open form with `buttonName`, checks the server accepted it and returns the JSON it sent. */
async function save(page, modal, buttonName, matcher, tag) {
  const [request] = await Promise.all([page.waitForRequest(matcher), modal.getByRole('button', { name: buttonName, exact: true }).click()])
  await modal.waitFor({ state: 'detached' })
  await h.waitQuiet(page)
  const response = await request.response()
  await h.check(`${tag}.response-ok`, 'G', async () => (response !== null && response.ok()) || `status ${response && response.status()}`)
  return request.postDataJSON()
}

/** Runs `body` on a fresh signed-in page, then checks no browser dialog fired. */
async function withPage(browser, name, body) {
  const { ctx, page, native } = await openPage(browser)
  try {
    await body(page)
  } finally {
    await d.checkNoNativeDialogs(h, name, native)
    await ctx.close()
  }
}

// (a) AC1: a posted row with no posting date keeps none.
async function scenarioA(browser) {
  console.log('\n=== (a) a posted row with no posting date, saved untouched, keeps none')
  const row = await seed('No posting date')
  await h.check('a.seeded-without-posting-date', 'G', async () => (await stored(row.id)) === null || `seeded ${await stored(row.id)}`)
  await withPage(browser, 'a', async (page) => {
    const modal = await openEdit(page, 'No posting date')
    await h.check('a.field-empty-on-load', 'B', async () => (await control(modal, 'posting_date').inputValue()) === '' || 'field filled on load')
    const sent = await save(page, modal, 'Save changes', isUpdate, 'a')
    await h.check('a.payload-no-posting-date', 'B', async () => !('posting_date' in sent) || `posting_date ${JSON.stringify(sent.posting_date)}`)
    await h.check('a.payload-still-posted', 'B', async () => sent.is_posted === true || `is_posted ${sent.is_posted}`)
    await h.check('a.stored-keeps-none', 'B', async () => (await stored(row.id)) === null || `stored ${await stored(row.id)}`)
  })
}

// (b) AC2: a posted row with a posting date keeps it.
async function scenarioB(browser) {
  console.log('\n=== (b) a posted row with a posting date, saved untouched, keeps it')
  const row = await seed('Has posting date', { posting_date: wire(-2) })
  await withPage(browser, 'b', async (page) => {
    const modal = await openEdit(page, 'Has posting date')
    await h.check('b.field-shows-date', 'B', async () => (await control(modal, 'posting_date').inputValue()) === day(-2) || 'field not the stored day')
    const sent = await save(page, modal, 'Save changes', isUpdate, 'b')
    await h.check('b.payload-same-date', 'B', async () => sent.posting_date === utcMidnight(-2) || `posting_date ${JSON.stringify(sent.posting_date)}`)
    await h.check('b.stored-same-day', 'B', async () => String(await stored(row.id)).startsWith(day(-2)) || `stored ${await stored(row.id)}`)
  })
}

// (c) AC3: a date the user types is sent as UTC midnight of that day.
async function scenarioC(browser) {
  console.log('\n=== (c) a posting date typed on Edit is sent as UTC midnight and stored')
  const row = await seed('Gets posting date')
  await withPage(browser, 'c', async (page) => {
    const modal = await openEdit(page, 'Gets posting date')
    await control(modal, 'posting_date').fill(day(-1))
    const sent = await save(page, modal, 'Save changes', isUpdate, 'c')
    await h.check('c.payload-utc-midnight', 'B', async () => sent.posting_date === utcMidnight(-1) || `posting_date ${JSON.stringify(sent.posting_date)}`)
    await h.check('c.stored-typed-day', 'B', async () => String(await stored(row.id)).startsWith(day(-1)) || `stored ${await stored(row.id)}`)
  })
}

// (d) AC4: un-posting clears the posting date.
async function scenarioD(browser) {
  console.log('\n=== (d) unticking Mark as posted clears the posting date')
  const row = await seed('Unposts', { posting_date: wire(-2) })
  await withPage(browser, 'd', async (page) => {
    const modal = await openEdit(page, 'Unposts')
    await postedBox(modal).uncheck()
    await h.check('d.field-cleared-and-disabled', 'B', async () => {
      const value = await control(modal, 'posting_date').inputValue()
      const disabled = await control(modal, 'posting_date').isDisabled()
      return (value === '' && disabled) || `value ${JSON.stringify(value)}, disabled ${disabled}`
    })
    // The seeded row has no projected figure, and a pending row needs one.
    await control(modal, 'projected_amount').fill('25')
    const sent = await save(page, modal, 'Save changes', isUpdate, 'd')
    await h.check('d.payload-unposted', 'B', async () => sent.is_posted === false || `is_posted ${sent.is_posted}`)
    await h.check('d.payload-null', 'B', async () => ('posting_date' in sent && sent.posting_date === null) || `posting_date ${JSON.stringify(sent.posting_date)}`)
    await h.check('d.stored-cleared', 'B', async () => (await stored(row.id)) === null || `stored ${await stored(row.id)}`)
  })
}

// (f) posting a pending row on Edit with the date cleared sends its transaction day, as Create does (STU-836).
async function scenarioF(browser) {
  console.log('\n=== (f) Edit that posts a pending row with the posting date cleared sends the transaction day')
  const row = await seed('Pending to post', { is_posted: false, projected_amount: 25 })
  await withPage(browser, 'f', async (page) => {
    const modal = await openEdit(page, 'Pending to post')
    await postedBox(modal).check()
    await control(modal, 'posting_date').fill('')
    const sent = await save(page, modal, 'Save changes', isUpdate, 'f')
    await h.check('f.payload-posted', 'B', async () => sent.is_posted === true || `is_posted ${sent.is_posted}`)
    await h.check('f.payload-transaction-day', 'B', async () => sent.posting_date === utcMidnight(-4) || `posting_date ${JSON.stringify(sent.posting_date)}`)
    await h.check('f.stored-transaction-day', 'B', async () => String(await stored(row.id)).startsWith(day(-4)) || `stored ${await stored(row.id)}`)
  })
}

// (g) clearing a posted row's posting date on Edit clears the stored one.
async function scenarioG(browser) {
  console.log('\n=== (g) clearing the posting date of a posted row clears it')
  const row = await seed('Clears posting date', { posting_date: wire(-2) })
  await withPage(browser, 'g', async (page) => {
    const modal = await openEdit(page, 'Clears posting date')
    await control(modal, 'posting_date').fill('')
    const sent = await save(page, modal, 'Save changes', isUpdate, 'g')
    await h.check('g.payload-null', 'B', async () => ('posting_date' in sent && sent.posting_date === null) || `posting_date ${JSON.stringify(sent.posting_date)}`)
    await h.check('g.payload-still-posted', 'B', async () => sent.is_posted === true || `is_posted ${sent.is_posted}`)
    await h.check('g.stored-cleared', 'B', async () => (await stored(row.id)) === null || `stored ${await stored(row.id)}`)
  })
}

// (e) Create with a posted row and the posting date cleared sends the transaction day (STU-836).
async function scenarioE(browser) {
  console.log('\n=== (e) Create with a posted row and no posting date sends the transaction day')
  await withPage(browser, 'e', async (page) => {
    await page.getByRole('button', { name: 'Add transaction' }).first().click()
    const modal = formModal(page, 'Add transaction')
    await modal.waitFor()
    await h.waitQuiet(page)
    await pick(control(modal, 'account_id'), card.name)
    await control(modal, 'description').fill('Create no posting date')
    await control(modal, 'posting_date').fill('')
    await control(modal, 'amount').fill('15')
    const txDay = await control(modal, 'transaction_date').inputValue()
    const sent = await save(page, modal, 'Add transaction', isCreate, 'e')
    await h.check('e.create-sends-transaction-day', 'B', async () =>
      (txDay === day(0) && sent.posting_date === utcMidnight(0)) || `posting_date ${JSON.stringify(sent.posting_date)}, transaction date ${txDay}`)
  })
}

// (h) AC4 (STU-836): a backdated posted card entry, its posting date untouched, lands on its own statement.
async function scenarioH(browser) {
  console.log('\n=== (h) a backdated posted card entry saved from Add lands on its own statement')
  // A close a few days back (a day of the month every month has), and a purchase three days before it: the
  // purchase's statement has closed, so a posting date stamped today would put it on the open one instead.
  let back = 3
  while (Number(day(-back).slice(8)) > 28) back++
  const closeDay = day(-back)
  const purchaseDay = day(-back - 3)
  const cycleCard = await client.post(user.token, '/accounts/', {
    name: 'Cycle Card', account_type: 'credit', balance: 0, currency: 'PHP', credit_limit: 500000,
    billing_cycle_start: Number(closeDay.slice(8)), days_until_due_date: 21,
  })
  await withPage(browser, 'h', async (page) => {
    await page.getByRole('button', { name: 'Add transaction' }).first().click()
    const modal = formModal(page, 'Add transaction')
    await modal.waitFor()
    await h.waitQuiet(page)
    await pick(control(modal, 'account_id'), cycleCard.name)
    await control(modal, 'description').fill('Backdated card buy')
    await control(modal, 'transaction_date').fill(purchaseDay)
    await control(modal, 'amount').fill('42')
    await h.check('h.posting-date-follows', 'B', async () =>
      (await control(modal, 'posting_date').inputValue()) === purchaseDay || `posting date ${await control(modal, 'posting_date').inputValue()}`)
    const sent = await save(page, modal, 'Add transaction', isCreate, 'h')
    await h.check('h.payload-transaction-day', 'B', async () =>
      sent.posting_date === `${purchaseDay}T00:00:00.000Z` || `posting_date ${JSON.stringify(sent.posting_date)}`)
    const list = await client.get(user.token, '/transactions/?limit=200')
    const rows = (Array.isArray(list) ? list : list.items).filter((r) => r.description === 'Backdated card buy')
    await h.check('h.stored-transaction-day', 'B', async () =>
      (rows.length === 1 && String(rows[0].posting_date).startsWith(purchaseDay)) || `rows ${JSON.stringify(rows.map((r) => r.posting_date))}`)
    const { statements } = await client.get(user.token, `/accounts/${cycleCard.id}/statements`)
    const holding = statements.filter((st) => st.lines.some((line) => rows[0] && line.transaction_id === rows[0].id))
    await h.check('h.on-its-own-statement', 'B', async () =>
      (holding.length === 1 && String(holding[0].close_date).slice(0, 10) === closeDay) ||
      `on statements ${JSON.stringify(holding.map((st) => st.close_date))}, want ${closeDay}`)
  })
}

async function setup() {
  user = await h.makeUser(stack, 'postingedit')
  card = await client.post(user.token, '/accounts/', {
    name: 'Edit Card', account_type: 'credit', balance: 0, currency: 'PHP', credit_limit: 500000,
  })
}

const SCENARIOS = [['a', scenarioA], ['b', scenarioB], ['c', scenarioC], ['d', scenarioD], ['e', scenarioE], ['f', scenarioF], ['g', scenarioG], ['h', scenarioH]]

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
