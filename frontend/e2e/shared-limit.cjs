// Browser check for the shared credit limit: a card linked to another card's limit in the
// card form, the "Uses <holder>'s limit" line, one shared-limit group with one available figure, and unlink.
// Starts its own API and web app against a throwaway database (./_local_stack.cjs). PHP
// only, so no exchange rate is fetched. Not wired into CI and not part of `pnpm build`.
// Run steps: see ./README.md.
//
// Every expected figure is read from the API (GET /cards/credit, /accounts/...), never
// hard-coded, apart from the owner's own setup amounts.
//
// Scenarios:
//   (a) creating a card with "Shares credit limit with: BDO Amex" hides Credit limit, sends
//       the link and no limit, and Accounts then groups the two cards under "Shared limit · BDO Amex",
//       the new card reading "Uses BDO Amex's limit" and the Amex "Holds the limit"
//   (b) the group shows one Available figure for both cards, equal to the API's and to the
//       limit less what both cards owe (needs the shared calculation: the API's PR 2)
//   (c) the select lists only eligible cards: no other currency, no linked card, not itself
//   (d) the primary's form shows "Shared with ... Change it on that card" with the select
//       disabled
//   (e) the secondary's edit form leaves the link out of an edit that doesn't change it, then
//       unlinks: None sends null, the link, the line and the group go, and
//       Credit limit comes back
//   (f) a charge on the Platinum drops the group's figure by the same amount
//   (g) Allocations shows "Available credit on BDO Platinum Mastercard" for a subscription
//       on the secondary card
//   (h) deactivating a linked card from the action modal shows the server's reason
//   (i) an editor and a viewer see no link control and no credit
//   Every scenario also checks that no native browser dialog fired. (e) runs last, because
//   it unlinks; (b), (f) and (g) need the API's shared calculation (PR 2).
//
// Usage: node frontend/e2e/shared-limit.cjs [a|b|c|d|e|f|g|h|i]   (every letter builds the
// linked card (a) first)
const { startLocalStack } = require('./_local_stack.cjs')
const dialogs = require('./_dialogs.cjs')
const { accountOptions, accountShown, pick, pickLeading } = require('./_picker.cjs')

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

/** As the app shows PHP money: "₱1,851.10". */
const peso = (n) => `₱${n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2, useGrouping: true })}`
const manilaToday = () => new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 10)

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
  const email = `e2e-shl-${tag}-${Math.random().toString(16).slice(2, 8)}@example.com`
  const password = 'E2eTest!2345'
  const reg = await api('', 'POST', '/auth/register', { email, password, first_name: `User${tag}`, last_name: 'Test', default_currency: 'PHP' })
  if (reg.status !== 200 && reg.status !== 201) throw new Error(`register ${reg.status} ${JSON.stringify(reg.json)}`)
  stack.verifyUser(email) // aborts the run unless psql reports UPDATE 1
  const login = await api('', 'POST', '/auth/login', { email, password })
  if (login.status !== 200) throw new Error(`login ${login.status}`)
  return { email, password, tag, token: login.json.access_token }
}

async function newPage(browser) {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 1000 } })
  const page = await ctx.newPage()
  const native = dialogs.trackNativeDialogs(page)
  if (process.env.DEBUG) page.on('response', (r) => { if (r.url().includes('/api/v1/')) console.log(`    [net] ${r.request().method()} ${r.url().replace(API, '')} -> ${r.status()}`) })
  return { ctx, page, native }
}

async function uiLogin(page, u) {
  await page.goto(`${stack.webUrl}/login`)
  await page.locator('#email').fill(u.email)
  await page.locator('#password').fill(u.password)
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
  await page.waitForURL((url) => url.pathname === '/')
  await page.locator('[data-testid="payables"], [data-onboarding="upcoming-expenses"]').first().waitFor()
}

const settle = async (page) => { await page.waitForLoadState('networkidle'); await page.waitForTimeout(500) }
const accountRow = (page, name) => page.locator('article').filter({ has: page.getByText(name, { exact: true }) })
// The card named `name` inside a shared-limit group.
const groupCard = (page, group, name) => group.locator('article').filter({ has: page.getByText(name, { exact: true }) })
const openAccounts = async (page) => {
  await page.goto(`${stack.webUrl}/accounts`)
  await page.locator('article').first().waitFor()
  await settle(page)
}
const typeSelect = (page) => page.locator('select').filter({ has: page.locator('option[value="credit"]') })
const linkSelect = (page) => page.locator('#account-shares-limit-with')
const limitLabel = (page) => page.locator('label.label').filter({ hasText: /^Credit limit$/ })
// The names the account dropdown offers, its leading row (no name of its own) as "None".
const optionNames = async (trigger) => (await accountOptions(trigger)).map((name) => (name === '' ? 'None' : name))
const noDialog = (scenario, native) => check(`${scenario} no native dialog fired`, native.count, 0)

const AMEX_LIMIT = 480000
const AMEX_OWED = 100000
let owner, bank, amex, usdCard, platinum

async function setup() {
  owner = await makeUser('owner')
  bank = await post(owner.token, '/accounts/', { name: 'Security Bank', account_type: 'checking', balance: 900000, currency: 'PHP' })
  amex = await post(owner.token, '/accounts/', {
    name: 'BDO Amex', account_type: 'credit', balance: 0, currency: 'PHP', credit_limit: AMEX_LIMIT,
    billing_cycle_start: 4, days_until_due_date: 25, payment_account_id: bank.id,
  })
  usdCard = await post(owner.token, '/accounts/', { name: 'Dollar Card', account_type: 'credit', balance: 0, currency: 'USD', credit_limit: 5000 })
  // The Amex owes something, so the shared available figure is not just the limit.
  await post(owner.token, '/transactions/', {
    account_id: amex.id, transaction_type: 'debit', amount: AMEX_OWED, description: 'Big purchase',
    transaction_date: `${manilaToday()}T00:00:00`, is_posted: true,
  })
}

async function fillNewCard(page, name) {
  await page.getByRole('button', { name: 'Add account', exact: true }).click()
  await page.getByPlaceholder('Enter account name').fill(name)
  await typeSelect(page).selectOption('credit')
  await page.getByRole('button', { name: 'Show details' }).click()
  await linkSelect(page).waitFor()
}

// (a) Create a card linked to the Amex's limit.
async function createLinked(browser) {
  console.log('\n=== (a) creating a card with "Shares credit limit with" hides Credit limit and links it')
  const { ctx, page, native } = await newPage(browser)
  await uiLogin(page, owner)
  await openAccounts(page)
  await fillNewCard(page, 'BDO Platinum Mastercard')
  check('(a) Credit limit shows while no card is chosen', await limitLabel(page).count(), 1)
  await pick(linkSelect(page), amex.name)
  check('(a) choosing the Amex hides Credit limit', await limitLabel(page).count(), 0)
  check('(a) and says whose limit is used',
    (await page.locator('[data-testid="account-form-uses-limit"]').textContent())?.trim(), `Uses BDO Amex's limit of ${peso(AMEX_LIMIT)}`)
  const sent = page.waitForRequest((r) => r.method() === 'POST' && new URL(r.url()).pathname.endsWith('/accounts/'))
  await page.getByRole('button', { name: 'Create account', exact: true }).click()
  const body = (await sent).postDataJSON()
  check('(a) the request carries the link and no limit', [body.shares_limit_with_account_id, 'credit_limit' in body], [amex.id, false])
  await page.getByRole('button', { name: 'Create account', exact: true }).waitFor({ state: 'detached' })
  await settle(page)
  platinum = (await get(owner.token, '/accounts/')).items.find((a) => a.name === 'BDO Platinum Mastercard')
  check('(a) the API stores the link with no limit of its own', [platinum?.shares_limit_with_account_id, platinum?.credit_limit ?? null], [amex.id, null])
  check('(a) the new card reads "Uses BDO Amex\'s limit"',
    (await page.locator(`[data-testid="account-shares-limit-${platinum.id}"]`).textContent())?.trim(), "Uses BDO Amex's limit")
  check('(a) the Amex does not', await page.locator(`[data-testid="account-shares-limit-${amex.id}"]`).count(), 0)
  check('(a) the Amex reads "Holds the limit"',
    (await page.locator(`[data-testid="account-holds-limit-${amex.id}"]`).textContent())?.trim(), 'Holds the limit')
  const group = page.locator(`[data-testid="shared-limit-group-${amex.id}"]`)
  check('(a) both cards sit in one group headed "Shared limit · BDO Amex"',
    [(await group.locator('[data-testid="shared-limit-heading"]').textContent())?.trim(), await group.locator('[data-testid="account-card"]').evaluateAll((els) => els.map((el) => Number(el.getAttribute('data-account-id'))))],
    ['Shared limit · BDO Amex', [amex.id, platinum.id]])
  noDialog('(a)', native)
  await ctx.close()
}

// (b) Both cards show the same available credit.
async function sameAvailable(browser) {
  console.log('\n=== (b) both Accounts rows show the same available credit')
  const items = (await get(owner.token, '/cards/credit')).items
  const creditAmex = items.find((c) => c.account_id === amex.id)
  const creditPlat = items.find((c) => c.account_id === platinum.id)
  console.log(`    API: Amex available ${creditAmex?.available_now}; Platinum available ${creditPlat?.available_now}`)
  check('(b) the API serves the Platinum a credit', creditPlat !== undefined, true)
  check('(b) the API gives both the same figure, the limit less what is owed',
    [creditAmex?.available_now, creditPlat?.available_now], [AMEX_LIMIT - AMEX_OWED, AMEX_LIMIT - AMEX_OWED])
  check('(b) and each names the other', [creditAmex?.shared_with, creditPlat?.shared_with],
    [[{ account_id: platinum.id, name: 'BDO Platinum Mastercard' }], [{ account_id: amex.id, name: 'BDO Amex' }]])
  const { ctx, page, native } = await newPage(browser)
  await uiLogin(page, owner)
  await openAccounts(page)
  const group = page.locator(`[data-testid="shared-limit-group-${amex.id}"]`)
  const header = group.locator(`[data-testid="account-credit-${amex.id}"]`)
  check('(b) the group reads the shared figure',
    (await header.locator('[data-testid="credit-available"]').textContent({ timeout: 5000 }).catch(() => null))?.trim(), peso(AMEX_LIMIT - AMEX_OWED))
  check('(b) and the shared limit', (await header.locator('[data-testid="credit-limit"]').textContent())?.trim(), peso(AMEX_LIMIT))
  check('(b) it holds both cards', [await groupCard(page, group, amex.name).count(), await groupCard(page, group, platinum.name).count()], [1, 1])
  check('(b) neither card shows a figure of its own', await group.locator('[data-testid="account-card"] [data-testid="credit-available"], [data-testid="account-card"] [data-testid="credit-limit"]').count(), 0)
  await page.goto(`${stack.webUrl}/accounts/${platinum.id}`)
  await page.locator('[data-testid="card-credit-panel"]').waitFor()
  await settle(page)
  check('(b) the Platinum panel names the shared limit',
    (await page.locator('[data-testid="credit-shared-limit"]').textContent({ timeout: 3000 }).catch(() => null))?.trim(), `Shared ${peso(AMEX_LIMIT)} limit with BDO Amex`)
  check('(b) and the opening line covers both cards',
    (await page.locator('[data-testid="card-credit-opening"]').textContent({ timeout: 3000 }).catch(() => null))?.startsWith('Across both cards:'), true)
  check('(b) the Platinum page says it shares the Amex\'s limit',
    (await page.locator('[data-testid="account-detail-shared-limit"]').textContent({ timeout: 3000 }).catch(() => null))?.trim(), 'Shares limit with BDO Amex')
  await page.goto(`${stack.webUrl}/accounts/${amex.id}`)
  await page.locator('[data-testid="card-credit-panel"]').waitFor()
  await settle(page)
  check('(b) the Amex page names the card sharing its limit',
    (await page.locator('[data-testid="account-detail-shared-limit"]').textContent({ timeout: 3000 }).catch(() => null))?.trim(), 'Limit shared with BDO Platinum Mastercard')
  noDialog('(b)', native)
  await ctx.close()
}

// (c) The select lists only eligible cards.
async function eligibleOnly(browser) {
  console.log('\n=== (c) the select lists only eligible cards')
  const { ctx, page, native } = await newPage(browser)
  await uiLogin(page, owner)
  await openAccounts(page)
  // A new PHP card: the Amex is the only candidate. The USD card is another currency and
  // the Platinum is itself linked.
  await fillNewCard(page, 'Another Card')
  check('(c) a new PHP card may pick the Amex only', await optionNames(linkSelect(page)), ['None', 'BDO Amex'])
  await page.getByRole('button', { name: 'Cancel', exact: true }).click()
  // The Platinum's own form: it is not offered itself, the USD card or a linked card.
  await accountRow(page, platinum.name).locator('[role="button"]').first().click()
  await page.getByRole('button', { name: 'Edit account' }).click()
  await page.getByRole('button', { name: 'Show details' }).click()
  await linkSelect(page).waitFor()
  check('(c) the Platinum may pick the Amex only', await optionNames(linkSelect(page)), ['None', 'BDO Amex'])
  check('(c) and starts on the Amex', await accountShown(linkSelect(page)), amex.name)
  noDialog('(c)', native)
  await ctx.close()
}

// (d) The primary's form names its linked cards and disables the select.
async function primaryForm(browser) {
  console.log('\n=== (d) the primary\'s form names its linked cards and disables the select')
  const { ctx, page, native } = await newPage(browser)
  await uiLogin(page, owner)
  await openAccounts(page)
  await accountRow(page, amex.name).locator('[role="button"]').first().click()
  await page.getByRole('button', { name: 'Edit account' }).click()
  await page.getByRole('button', { name: 'Show details' }).click()
  await linkSelect(page).waitFor()
  check('(d) the select is disabled', await linkSelect(page).isDisabled(), true)
  check('(d) it names the Platinum and says where to change it',
    (await page.locator('[data-testid="account-form-shared-with"]').textContent())?.trim(), 'Shared with BDO Platinum Mastercard. Change it on that card.')
  check('(d) the Amex keeps its own Credit limit field', await limitLabel(page).count(), 1)
  noDialog('(d)', native)
  await ctx.close()
}

// (e) Unlinking from the secondary's form.
async function unlink(browser) {
  console.log('\n=== (e) None unlinks the card')
  const { ctx, page, native } = await newPage(browser)
  await uiLogin(page, owner)
  await openAccounts(page)
  await accountRow(page, platinum.name).locator('[role="button"]').first().click()
  await page.getByRole('button', { name: 'Edit account' }).click()
  await page.getByRole('button', { name: 'Show details' }).click()
  await linkSelect(page).waitFor()
  check('(e) Credit limit is hidden while linked', await limitLabel(page).count(), 0)
  // An edit that leaves the link alone (only the description changes) does not send it.
  await page.locator('textarea').fill('Edited while linked')
  const kept = page.waitForRequest((r) => r.method() === 'PUT' && new URL(r.url()).pathname.endsWith(`/accounts/${platinum.id}`))
  await page.getByRole('button', { name: 'Update account', exact: true }).click()
  const keptBody = (await kept).postDataJSON()
  check('(e) a description-only edit while linked leaves the link out', ['shares_limit_with_account_id' in keptBody, 'credit_limit' in keptBody], [false, false])
  await page.getByRole('button', { name: 'Update account', exact: true }).waitFor({ state: 'detached' })
  await settle(page)
  check('(e) and the card stays linked', (await get(owner.token, `/accounts/${platinum.id}`)).shares_limit_with_account_id, amex.id)
  await accountRow(page, platinum.name).locator('[role="button"]').first().click()
  await page.getByRole('button', { name: 'Edit account' }).click()
  await page.getByRole('button', { name: 'Show details' }).click()
  await linkSelect(page).waitFor()
  await pickLeading(linkSelect(page))
  check('(e) None brings Credit limit back', await limitLabel(page).count(), 1)
  const sent = page.waitForRequest((r) => r.method() === 'PUT' && new URL(r.url()).pathname.endsWith(`/accounts/${platinum.id}`))
  await page.getByRole('button', { name: 'Update account', exact: true }).click()
  const body = (await sent).postDataJSON()
  check('(e) the request sends the link as null', body.shares_limit_with_account_id, null)
  await page.getByRole('button', { name: 'Update account', exact: true }).waitFor({ state: 'detached' })
  await settle(page)
  const stored = await get(owner.token, `/accounts/${platinum.id}`)
  check('(e) the API stores no link', stored.shares_limit_with_account_id ?? null, null)
  check('(e) the card no longer reads "Uses BDO Amex\'s limit"', await page.locator(`[data-testid="account-shares-limit-${platinum.id}"]`).count(), 0)
  check('(e) the cards are no longer grouped', await page.locator(`[data-testid="shared-limit-group-${amex.id}"]`).count(), 0)
  // An edit that changes nothing about the link leaves it out of the request.
  await accountRow(page, platinum.name).locator('[role="button"]').first().click()
  await page.getByRole('button', { name: 'Edit account' }).click()
  const second = page.waitForRequest((r) => r.method() === 'PUT' && new URL(r.url()).pathname.endsWith(`/accounts/${platinum.id}`))
  await page.getByRole('button', { name: 'Update account', exact: true }).click()
  check('(e) an unchanged link is not sent', 'shares_limit_with_account_id' in (await second).postDataJSON(), false)
  noDialog('(e)', native)
  await ctx.close()
}

// (f) A charge on the Platinum lowers the group's figure by the same amount.
async function chargeLowersBoth(browser) {
  console.log('\n=== (f) a charge on the Platinum drops the group\'s figure by the same amount')
  const CHARGE = 7000
  const { ctx, page, native } = await newPage(browser)
  await uiLogin(page, owner)
  await openAccounts(page)
  const group = page.locator(`[data-testid="shared-limit-group-${amex.id}"]`)
  const avail = async () => (await group.locator(`[data-testid="account-credit-${amex.id}"] [data-testid="credit-available"]`).textContent({ timeout: 3000 }).catch(() => null))?.trim()
  const before = await avail()
  await post(owner.token, '/transactions/', {
    account_id: platinum.id, transaction_type: 'debit', amount: CHARGE, description: 'Platinum purchase',
    transaction_date: `${manilaToday()}T00:00:00`, is_posted: true,
  })
  await openAccounts(page)
  check('(f) before the charge the group read the shared figure', before, peso(AMEX_LIMIT - AMEX_OWED))
  check('(f) after it the group dropped by the charge', await avail(), peso(AMEX_LIMIT - AMEX_OWED - CHARGE))
  check('(f) and it still holds the Platinum', await groupCard(page, group, platinum.name).count(), 1)
  noDialog('(f)', native)
  await ctx.close()
}

// (g) Allocations shows the line for a subscription on the secondary card.
async function allocationsLine(browser) {
  console.log('\n=== (g) Allocations shows "Available credit on BDO Platinum Mastercard"')
  await post(owner.token, '/budget-entries/', {
    entry_type: 'expense', currency: 'PHP', cadence: 'monthly', name: 'Platinum Sub', amount: 500,
    next_occurrence: `${manilaToday()}T00:00:00`, account_id: platinum.id,
  })
  const { ctx, page, native } = await newPage(browser)
  await uiLogin(page, owner)
  await page.goto(`${stack.webUrl}/allocations`)
  await page.locator('[data-testid="kind-section-subscription"]').waitFor()
  await settle(page)
  const line = page.locator(`[data-testid="kind-section-subscription"] [data-testid="kind-credit-line"][data-card-id="${platinum.id}"]`)
  check('(g) the line names the secondary card',
    (await line.textContent({ timeout: 3000 }).catch(() => null))?.trim().startsWith('Available credit on BDO Platinum Mastercard:'), true)
  const served = (await get(owner.token, '/cards/credit')).items.find((c) => c.account_id === platinum.id)
  check('(g) and reads the API\'s figure, which is the Amex\'s',
    (await line.locator('[data-testid="kind-credit-available"]').textContent({ timeout: 3000 }).catch(() => null))?.trim(),
    served === undefined ? null : peso(served.available_now))
  noDialog('(g)', native)
  await ctx.close()
}

// (h) Deactivating a linked card shows the server's reason.
async function deactivateRefused(browser) {
  console.log('\n=== (h) deactivating a linked card from the action modal shows the server\'s reason')
  const { ctx, page, native } = await newPage(browser)
  await uiLogin(page, owner)
  await openAccounts(page)
  for (const c of [platinum, amex]) {
    await accountRow(page, c.name).locator('[role="button"]').first().click()
    const put = page.waitForResponse((r) => r.request().method() === 'PUT' && new URL(r.url()).pathname.endsWith(`/accounts/${c.id}`))
    await page.getByRole('button', { name: 'Mark as inactive' }).click()
    check(`(h) ${c.name}: the server refuses with 409`, (await put).status(), 409)
    check(`(h) ${c.name}: the modal shows the reason`,
      (await page.locator('[data-testid="account-action-error"]').textContent())?.trim(), 'Unlink the shared credit limit first')
    check(`(h) ${c.name}: it stays active`, (await get(owner.token, `/accounts/${c.id}`)).is_active, true)
    await page.getByRole('button', { name: 'Close account actions modal' }).click()
  }
  noDialog('(h)', native)
  await ctx.close()
}

// (i) An editor and a viewer see no link control and no credit.
async function othersSeeNothing(browser) {
  console.log('\n=== (i) an editor and a viewer see no link control and no credit')
  const editor = await makeUser('editor')
  const viewer = await makeUser('viewer')
  for (const [role, u] of [['editor', editor], ['viewer', viewer]]) {
    await post(owner.token, `/accounts/${platinum.id}/shares`, { email: u.email, role })
  }
  for (const [who, u] of [['editor', editor], ['viewer', viewer]]) {
    const account = await get(u.token, `/accounts/${platinum.id}`)
    check(`(i) ${who}: the API gives the link as null`, account.shares_limit_with_account_id ?? null, null)
    check(`(i) ${who}: credit is 404`, (await api(u.token, 'GET', `/cards/${platinum.id}/credit`)).status, 404)
    check(`(i) ${who}: GET /cards/credit lists nothing`, (await get(u.token, '/cards/credit')).items, [])
    const { ctx, page, native } = await newPage(browser)
    await uiLogin(page, u)
    await openAccounts(page)
    check(`(i) ${who}: no credit figures`, await page.locator('[data-testid="credit-available"], [data-testid="credit-used"]').count(), 0)
    check(`(i) ${who}: no "Uses ...'s limit" line and no group`, await page.locator('[data-testid^="account-shares-limit-"], [data-testid^="shared-limit-group-"]').count(), 0)
    await accountRow(page, platinum.name).locator('[role="button"]').first().click()
    await page.locator('[data-testid="view-account-transactions"]').waitFor()
    check(`(i) ${who}: no Edit account button`, await page.getByRole('button', { name: 'Edit account' }).count(), 0)
    check(`(i) ${who}: no link control`, await linkSelect(page).count(), 0)
    noDialog(`(i) ${who}`, native)
    await ctx.close()
  }
}

;(async () => {
  stack = await startLocalStack()
  API = `${stack.apiUrl}/api/v1`
  const browser = await chromium.launch()
  const run = (k) => !only || only === k
  await setup()
  // Every later scenario needs the linked card (a), so it is built first.
  await createLinked(browser)
  if (run('b')) await sameAvailable(browser)
  if (run('c')) await eligibleOnly(browser)
  if (run('d')) await primaryForm(browser)
  if (run('f')) await chargeLowersBoth(browser)
  if (run('g')) await allocationsLine(browser)
  if (run('i')) await othersSeeNothing(browser)
  if (run('h')) await deactivateRefused(browser)
  if (run('e')) await unlink(browser)
  await browser.close()
  stack.stop()
  console.log(`\nRESULT: ${pass}/${total} assertions passed`)
  process.exit(pass === total ? 0 : 1)
})().catch((e) => { console.error(e); stack?.stop(); console.log(`\nRESULT (aborted): ${pass}/${total} assertions passed`); process.exit(1) })
