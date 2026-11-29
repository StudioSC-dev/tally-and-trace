// Browser checks for STU-335 on the Allocations page (plan 3.2, allocations scenarios in
// 5.2): the envelope grid and the recurring sections stay on screen while they reload, a
// stale load-more page never lands on a newer list, and a failed load shows an alert with
// Retry instead of an empty list. Starts its own API and web app against a throwaway
// database (./_local_stack.cjs) and seeds through the API; every expected figure is read
// from the API. Not wired into CI and not part of `pnpm build`. Run steps: see ./README.md.
//
// Check kinds: [B] behavioural, [S] structural (a failed one makes the run invalid),
// [G] guard (holds at base and must keep holding). The script ends with RESULT: k/m and
// exits 0 only when every check passed, 1 when any failed, 2 for setup.
//
// Usage: node frontend/e2e/smooth-allocations.cjs [scenario]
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

// ─── Days (YYYY-MM-DD, UTC arithmetic) ───────────────────────────────────────
const manilaToday = () => new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 10)
const addDays = (day, n) => {
  const d = new Date(`${day}T00:00:00Z`)
  d.setUTCDate(d.getUTCDate() + n)
  return d.toISOString().slice(0, 10)
}
const wire = (day) => `${day}T00:00:00`

let stack, client

// ─── Seeding ─────────────────────────────────────────────────────────────────

/** A user with one checking account and the id of their Utilities category. */
async function seedUser(tag) {
  const u = await h.makeUser(stack, tag)
  u.bank = await client.post(u.token, '/accounts/', {
    name: `${tag} Checking`, account_type: 'checking', balance: 100000, currency: 'PHP',
  })
  const categories = await client.get(u.token, '/categories/?limit=200')
  const utilities = (categories.items ?? categories).find((c) => c.name.toLowerCase() === 'utilities')
  if (!utilities) throw new Error('no Utilities category on a new account')
  u.categoryId = utilities.id
  return u
}

/** `n` monthly budget envelopes named `<prefix> 01`..`<prefix> nn`, created oldest first. */
async function envelopes(u, prefix, n) {
  const today = manilaToday()
  for (let i = 1; i <= n; i++) {
    await client.post(u.token, '/allocations/', {
      account_id: u.bank.id, name: `${prefix} ${String(i).padStart(2, '0')}`, allocation_type: 'budget',
      target_amount: 1000, period_frequency: 'monthly', period_start: wire(today.slice(0, 8) + '01'),
      configuration: { category_ids: [u.categoryId] },
    })
  }
}

const entry = (u, fields) => client.post(u.token, '/budget-entries/', {
  entry_type: 'expense', currency: 'PHP', cadence: 'monthly', amount: 500,
  account_id: u.bank.id, next_occurrence: wire(addDays(manilaToday(), 5)), ...fields,
})

/** Every allocation name the API serves, newest first. */
async function apiNames(u) {
  const res = await client.get(u.token, '/allocations/?limit=1000&offset=0')
  return { names: res.items.map((a) => a.name), total: res.total }
}

// ─── Page helpers ────────────────────────────────────────────────────────────

const tid = (id) => `[data-testid="${id}"]`
const isAllocationsList = (r) => r.method() === 'GET' && new URL(r.url()).pathname.endsWith('/allocations/')
const isEntriesList = (r) => r.method() === 'GET' && new URL(r.url()).pathname.endsWith('/budget-entries/')
const offsetOf = (url) => Number(new URL(url).searchParams.get('offset') ?? '0')
/** A response wait that never rejects: null at its bound. */
const waitResponse = (page, pred, timeout = 10000) => page.waitForResponse(pred, { timeout }).catch(() => null)

async function openPage(browser) {
  const { ctx, page } = await h.newPage(browser)
  page.setDefaultTimeout(10000)
  // No browser alert, confirm or prompt may fire (STU-410); the tracker dismisses and counts them.
  const native = d.trackNativeDialogs(page)
  return { ctx, page, native }
}

/** The names on the envelope cards, in screen order. */
const cardNames = (page) =>
  page.locator('article[role="button"]').evaluateAll((rows) =>
    rows.map((r) => (r.querySelector('p.text-base.font-semibold')?.textContent || '').trim()))
const showingText = async (page) =>
  ((await page.getByText(/^Showing \d+ of \d+ envelopes$/).textContent().catch(() => '')) || '').trim()

async function openAllocations(page) {
  await page.goto(`${stack.webUrl}/allocations`)
  await page.getByRole('button', { name: 'Budgets', exact: true }).waitFor()
  await h.waitQuiet(page)
}
async function openBudgets(page) {
  await openAllocations(page)
  await page.getByRole('button', { name: 'Budgets', exact: true }).click()
  await page.getByText(/^Showing \d+ of \d+ envelopes$/).waitFor()
  await h.waitQuiet(page)
}

/** Opens Add budget on the Budgets tab and fills a monthly envelope; returns the submit button. */
async function fillEnvelope(page, u, name) {
  await page.getByRole('button', { name: 'Add budget' }).click()
  const form = page.locator('form').filter({ has: page.getByRole('button', { name: 'Create budget envelope' }) })
  await form.waitFor()
  await h.waitQuiet(page)
  // A budget has no account select (STU-798): it counts every account until some are picked.
  await form.locator('input[type="text"]').first().fill(name)
  await pick(form.locator('[data-field="category_ids"]'), 'Utilities')
  // The spending limit is the form's last number input.
  await form.locator('input[type="number"]').last().fill('1000')
  return form.getByRole('button', { name: 'Create budget envelope' })
}

/** Shown names equal the API's first `n` names (as a set). */
async function namesMatchApi(page, u, n = 10) {
  const { names } = await apiNames(u)
  const expected = names.slice(0, n).sort()
  const shown = (await cardNames(page)).sort()
  return JSON.stringify(shown) === JSON.stringify(expected) || `shown ${JSON.stringify(shown)} api ${JSON.stringify(expected)}`
}

// ─── Scenarios ───────────────────────────────────────────────────────────────

// (a) A create's reset keeps the existing envelope cards; no full-page "Loading...".
async function scenarioA(browser) {
  console.log('\n=== (a) a create keeps the envelope cards on screen while the list reloads')
  const u = await seedUser('a')
  await envelopes(u, 'A Env', 3)
  const { ctx, page, native } = await openPage(browser)
  let g = null
  try {
    await h.uiLogin(page, stack, u)
    await openBudgets(page)
    const before = await cardNames(page)
    await h.check('a.seeded', 'S', () => before.length === 3 || `cards ${JSON.stringify(before)}`)
    const submit = await fillEnvelope(page, u, 'A Env new')
    g = await h.gate(page, isAllocationsList)
    await submit.click()
    await h.check('a.reset-held', 'S', async () => (await g.waitHits(1)) || 'no reset request')
    await h.check('a.no-loading', 'B', async () =>
      (await h.expectAbsentFor(page, page.getByText('Loading...', { exact: true }))) || '"Loading..." shown during the reset')
    await h.check('a.cards-stay', 'B', async () => {
      const shown = await cardNames(page)
      return before.every((n) => shown.includes(n)) || `held cards ${JSON.stringify(shown)}`
    })
    const landed = waitResponse(page, (r) => isAllocationsList(r.request()))
    g.release({ disarm: true })
    await landed
    await h.waitQuiet(page)
    await h.check('a.equals-api', 'B', () => namesMatchApi(page, u))
  } finally {
    g?.release({ disarm: true })
    await d.checkNoNativeDialogs(h, 'a', native)
    await ctx.close()
  }
}

// (b) A load-more that starts before a reset lands is dropped, never appended to the new list.
async function scenarioB(browser) {
  console.log('\n=== (b) a stale load-more page is dropped when a reset lands first')
  const u = await seedUser('b')
  await envelopes(u, 'B Env', 25)
  const { ctx, page, native } = await openPage(browser)
  const log = []
  page.on('request', (r) => { if (isAllocationsList(r)) log.push({ offset: offsetOf(r.url()), at: Date.now() }) })
  let post = null, stale = null
  try {
    await h.uiLogin(page, stack, u)
    await openBudgets(page)
    await h.check('b.first-page', 'S', async () => (await cardNames(page)).length === 10 || `cards ${(await cardNames(page)).length}`)
    const submit = await fillEnvelope(page, u, 'B Env new')
    post = await h.gate(page, (r) => r.method() === 'POST' && new URL(r.url()).pathname.endsWith('/allocations/'))
    // Only the first offset=10 request is held: that is the stale page.
    let claimed = false
    stale = await h.holdResponse(page, (r) => {
      if (claimed || !isAllocationsList(r) || offsetOf(r.url()) !== 10) return false
      claimed = true
      return true
    })
    let staleDelivered = false
    page.on('response', (r) => { if (isAllocationsList(r.request()) && offsetOf(r.url()) === 10) staleDelivered = true })
    await submit.click()
    await h.check('b.post-held', 'S', async () => (await post.waitHits(1)) || 'no POST')
    // The overlay blocks clicks and the backdrop does not chain wheel scrolls to the page
    // (overscroll-behavior: contain), so scroll the page itself to the end of the list:
    // the sentinel comes into view and fires a load-more under the dialog.
    await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight))
    await h.check('b.page2-held', 'S', async () => (await stale.waitHits(1)) || 'no offset=10 request')
    // Back to the top, so the reset's landing re-arms the sentinel out of view.
    await page.evaluate(() => window.scrollTo(0, 0))
    await page.waitForFunction(() => window.scrollY === 0, null, { timeout: 3000 }).catch(() => null)
    const resetDone = waitResponse(page, (r) => isAllocationsList(r.request()) && offsetOf(r.url()) === 0)
    const releasedAt = Date.now()
    post.release({ disarm: true })
    const resetResponse = await resetDone
    const resetLandedAt = Date.now()
    await h.check('b.reset-landed', 'S', () => resetResponse !== null || 'no reset response')
    await h.check('b.page2-still-held', 'S', () => (!staleDelivered && stale.hits === 1) || `delivered ${staleDelivered} hits ${stale.hits}`)
    await h.sleep(500)
    const ids = await cardNames(page)
    const showing = await showingText(page)
    const delivered = waitResponse(page, (r) => isAllocationsList(r.request()) && offsetOf(r.url()) === 10)
    stale.release({ disarm: true })
    await delivered
    await h.waitQuiet(page)
    await h.sleep(300)
    await h.check('b.ids-unchanged', 'B', async () => {
      const after = await cardNames(page)
      return JSON.stringify(after) === JSON.stringify(ids) || `before ${JSON.stringify(ids)} after ${JSON.stringify(after)}`
    })
    await h.check('b.showing-unchanged', 'B', async () => (await showingText(page)) === showing || `before "${showing}" after "${await showingText(page)}"`)
    await h.check('b.no-sentinel-during-reset', 'B', () => {
      const during = log.filter((e) => e.offset !== 0 && e.at > releasedAt && e.at <= resetLandedAt)
      return during.length === 0 || `load-more during the reset: ${JSON.stringify(during)}`
    })
    const rows = (await cardNames(page)).length
    const next = page.waitForRequest((r) => isAllocationsList(r) && offsetOf(r.url()) > 0, { timeout: 5000 }).catch(() => null)
    await page.mouse.wheel(0, 20000)
    const nextRequest = await next
    await h.check('b.next-offset', 'B', () =>
      (nextRequest !== null && offsetOf(nextRequest.url()) === rows) || `rows ${rows} next offset ${nextRequest && offsetOf(nextRequest.url())}`)
    // Load the rest: keep scrolling until the end of the list.
    const { total } = await apiNames(u)
    for (let i = 0; i < 10; i++) {
      await h.waitQuiet(page)
      if (await page.getByText('End of envelope list').count()) break
      await page.mouse.wheel(0, 20000)
      await h.sleep(300)
    }
    await h.waitQuiet(page)
    await h.check('b.all-unique', 'B', async () => {
      const all = await cardNames(page)
      return (new Set(all).size === all.length && all.length === total) || `rows ${all.length} unique ${new Set(all).size} total ${total}`
    })
  } finally {
    post?.release({ disarm: true })
    stale?.release({ disarm: true })
    await d.checkNoNativeDialogs(h, 'b', native)
    await ctx.close()
  }
}

// (e) The first allocations load does not blank the Subscriptions tab.
async function scenarioE(browser) {
  console.log('\n=== (e) Subscriptions renders while the first allocations load is held')
  const u = await seedUser('e')
  await envelopes(u, 'E Env', 1)
  await entry(u, { name: 'E Streaming' })
  const { ctx, page, native } = await openPage(browser)
  let g = null
  try {
    await h.uiLogin(page, stack, u)
    await h.waitQuiet(page)
    g = await h.gate(page, isAllocationsList)
    await page.goto(`${stack.webUrl}/allocations`)
    await h.check('e.held', 'S', async () => (await g.waitHits(1)) || 'no allocations request')
    await h.check('e.sections-while-held', 'B', async () => {
      try {
        await page.locator('[data-testid^="kind-section-"]').first().waitFor({ timeout: 3000 })
      } catch { return 'no recurring section while allocations are held' }
      return g.hits >= 1 && (await page.getByText('E Streaming').count()) > 0 || 'entry not shown'
    })
    g.release({ disarm: true })
    await h.waitQuiet(page)
    await h.check('e.budgets-after', 'B', async () => {
      await page.getByRole('button', { name: 'Budgets', exact: true }).click()
      await page.getByText(/^Showing \d+ of \d+ envelopes$/).waitFor({ timeout: 3000 }).catch(() => null)
      return namesMatchApi(page, u)
    })
  } finally {
    g?.release({ disarm: true })
    await d.checkNoNativeDialogs(h, 'e', native)
    await ctx.close()
  }
}

// (c) A tag change keeps the recurring sections on screen while the entries reload.
async function scenarioC(browser) {
  console.log('\n=== (c) a tag change keeps the recurring sections while the entries reload')
  const u = await seedUser('c')
  const tag = await client.post(u.token, '/tags/', { name: 'C Household' })
  await entry(u, { name: 'C Tagged', tag_ids: [tag.id] })
  await entry(u, { name: 'C Untagged' })
  const { ctx, page, native } = await openPage(browser)
  let g = null
  try {
    await h.uiLogin(page, stack, u)
    await openAllocations(page)
    await page.locator('[data-testid^="kind-section-"]').first().waitFor()
    await h.waitQuiet(page)
    g = await h.gate(page, isEntriesList)
    await page.locator(tid('tag-filter')).selectOption(String(tag.id))
    await h.check('c.held', 'S', async () => (await g.waitHits(1)) || 'no budget-entries request')
    await h.check('c.no-loading-text', 'B', async () =>
      (await h.expectAbsentFor(page, page.getByText('Loading recurring entries…'))) || '"Loading recurring entries…" shown on a reload')
    await h.check('c.sections-stay', 'B', async () => {
      const sections = await page.locator('[data-testid^="kind-section-"]').count()
      const both = (await page.getByText('C Tagged').count()) > 0 && (await page.getByText('C Untagged').count()) > 0
      return (sections > 0 && both) || `sections ${sections} both entries ${both}`
    })
    g.release({ disarm: true })
    await h.waitQuiet(page)
    await h.check('c.equals-api', 'B', async () => {
      const [income, expense] = await Promise.all(['income', 'expense'].map((t) =>
        client.get(u.token, `/budget-entries/?entry_type=${t}&limit=100&tag=${tag.id}`)))
      const expected = [...income.items, ...expense.items].map((e) => e.name).sort()
      const shown = []
      for (const name of ['C Tagged', 'C Untagged']) if ((await page.getByText(name, { exact: true }).count()) > 0) shown.push(name)
      return JSON.stringify(shown.sort()) === JSON.stringify(expected) || `shown ${JSON.stringify(shown)} api ${JSON.stringify(expected)}`
    })
  } finally {
    g?.release({ disarm: true })
    await d.checkNoNativeDialogs(h, 'c', native)
    await ctx.close()
  }
}

/** Waits (bounded) until `fail.failed >= n`. */
async function waitFailed(fail, n, ms = 5000) {
  const until = Date.now() + ms
  while (fail.failed < n) {
    if (Date.now() > until) return false
    await h.sleep(25)
  }
  return true
}

// (d) A failed first load shows an alert, never the empty texts.
async function scenarioD(browser) {
  console.log('\n=== (d) a failed first load shows an alert instead of empty allocations')
  const u = await seedUser('d')
  await envelopes(u, 'D Env', 1)
  await entry(u, { name: 'D Streaming' })
  const { ctx, page, native } = await openPage(browser)
  let allocFail = null, entriesFail = null
  try {
    await h.uiLogin(page, stack, u)
    await h.waitQuiet(page)
    allocFail = await h.failWith(page, isAllocationsList, 500, { times: 1 })
    entriesFail = await h.failWith(page, isEntriesList, 500, { times: 1 })
    await page.goto(`${stack.webUrl}/allocations`)
    await h.check('d.failed', 'S', async () =>
      ((await waitFailed(allocFail, 1)) && (await waitFailed(entriesFail, 1))) || `failed allocations ${allocFail.failed} entries ${entriesFail.failed}`)
    await h.waitQuiet(page)
    await h.check('d.recurring-alert', 'B', async () => {
      try { await page.locator(tid('recurring-load-error')).waitFor({ timeout: 3000 }) } catch { return 'no recurring-load-error' }
      return (await page.locator(tid('recurring-retry')).count()) === 1 || 'no recurring-retry'
    })
    await h.check('d.recurring-no-empty', 'B', async () =>
      (await h.expectAbsentFor(page, page.getByText('No recurring entries yet', { exact: false }), 1500)) || '"No recurring entries yet" shown')
    await page.getByRole('button', { name: 'Budgets', exact: true }).click()
    await h.check('d.alert', 'B', async () => {
      try { await page.locator(tid('allocations-load-error')).waitFor({ timeout: 3000 }) } catch { return 'no allocations-load-error' }
      return (await page.locator(tid('allocations-retry')).count()) === 1 || 'no allocations-retry'
    })
    await h.check('d.no-empty', 'B', async () =>
      (await h.expectAbsentFor(page, page.getByText('No budget envelopes yet', { exact: false }), 1500)) || '"No budget envelopes yet" shown')
    await page.getByRole('button', { name: 'Recurring', exact: true }).click()
    await page.locator(tid('recurring-retry')).click()
    await h.waitQuiet(page)
    await h.check('d.recurring-retry-lists', 'B', async () =>
      ((await page.getByText('D Streaming', { exact: true }).count()) > 0 && (await page.locator(tid('recurring-load-error')).count()) === 0) || 'entry not listed after Retry')
  } finally {
    await allocFail?.stop()
    await entriesFail?.stop()
    await d.checkNoNativeDialogs(h, 'd', native)
    await ctx.close()
  }
}

// (f) A failed reset after a create keeps the cards, with the alert and Retry above them.
async function scenarioF(browser) {
  console.log('\n=== (f) a failed reload keeps the cards with an alert and Retry above')
  const u = await seedUser('f')
  await envelopes(u, 'F Env', 2)
  const { ctx, page, native } = await openPage(browser)
  let fail = null
  try {
    await h.uiLogin(page, stack, u)
    await openBudgets(page)
    const before = await cardNames(page)
    await h.check('f.seeded', 'S', () => before.length === 2 || `cards ${JSON.stringify(before)}`)
    const submit = await fillEnvelope(page, u, 'F Env new')
    fail = await h.failWith(page, isAllocationsList, 500, { times: 1 })
    await submit.click()
    await h.check('f.failed', 'S', async () => (await waitFailed(fail, 1)) || 'the reset did not fail')
    await h.waitQuiet(page)
    await h.check('f.cards-stay', 'B', async () => {
      const shown = await cardNames(page)
      return (shown.length === before.length && before.every((n) => shown.includes(n))) || `cards ${JSON.stringify(shown)}`
    })
    await h.check('f.alert-above', 'B', async () => {
      const alert = page.locator(tid('allocations-load-error'))
      try { await alert.waitFor({ timeout: 3000 }) } catch { return 'no allocations-load-error' }
      const alertBox = await alert.boundingBox()
      const cardBox = await page.locator('article[role="button"]').first().boundingBox()
      const retry = await page.locator(tid('allocations-retry')).count()
      return (retry === 1 && alertBox && cardBox && alertBox.y + alertBox.height <= cardBox.y) || `retry ${retry} alert ${JSON.stringify(alertBox)} card ${JSON.stringify(cardBox)}`
    })
    await h.check('f.no-end-footer', 'B', async () => {
      const alerts = await page.locator(tid('allocations-load-error')).count()
      const footer = await page.getByText('End of envelope list', { exact: true }).count()
      return (alerts === 1 && footer === 0) || `alerts ${alerts} footer ${footer}`
    })
    await h.check('f.no-empty', 'B', async () =>
      (await h.expectAbsentFor(page, page.getByText('No budget envelopes yet', { exact: false }), 1500)) || '"No budget envelopes yet" shown')
    await page.locator(tid('allocations-retry')).click()
    await h.waitQuiet(page)
    await h.check('f.retry-restores', 'B', async () => {
      if ((await page.locator(tid('allocations-load-error')).count()) > 0) return 'alert still shown after Retry'
      const shown = await cardNames(page)
      if (!shown.includes('F Env new')) return `new envelope missing: ${JSON.stringify(shown)}`
      return namesMatchApi(page, u)
    })
  } finally {
    await fail?.stop()
    await d.checkNoNativeDialogs(h, 'f', native)
    await ctx.close()
  }
}

// (g) A failed wishlist load shows an alert with Retry, never "Nothing on your wishlist yet."
const WISHLIST_EMPTY = 'Nothing on your wishlist yet.'
const isWishlistList = (r) => r.method() === 'GET' && new URL(r.url()).pathname.endsWith('/wishlist/')
async function scenarioG(browser) {
  console.log('\n=== (g) a failed wishlist load shows an error with Retry, not an empty wishlist')
  const u = await seedUser('g')
  const item = await client.post(u.token, '/wishlist/', { name: 'G Standing Desk', estimated_cost: 12000, currency: 'PHP', priority: 'high' })
  const { ctx, page, native } = await openPage(browser)
  let fail = null
  try {
    // Keeps, from the first document, whether the empty text ever appeared in the body
    // (a MutationObserver, so a one-frame flash counts).
    await page.addInitScript((phrase) => {
      window.__wishSeen = false
      const scan = () => { if ((document.body ? document.body.textContent || '' : '').includes(phrase)) window.__wishSeen = true }
      const start = () => { new MutationObserver(scan).observe(document.documentElement, { childList: true, subtree: true, characterData: true }); scan() }
      if (document.documentElement) start()
      else document.addEventListener('DOMContentLoaded', start, { once: true })
    }, WISHLIST_EMPTY)
    await h.uiLogin(page, stack, u)
    await openAllocations(page)
    fail = await h.failWith(page, isWishlistList, 500, { times: 1 })
    await page.getByRole('button', { name: 'Wishlist', exact: true }).click()
    await h.check('g.failed', 'S', async () => (await waitFailed(fail, 1)) || `failures delivered: ${fail.failed}`)
    await h.check('g.alert', 'B', async () => {
      try { await page.locator(tid('wishlist-error')).waitFor({ timeout: 3000 }) } catch { return 'no wishlist-error' }
      return (await page.locator(tid('wishlist-retry')).count()) === 1 || 'no wishlist-retry'
    })
    await h.check('g.no-empty', 'B', async () => {
      const absent = await h.expectAbsentFor(page, page.getByText(WISHLIST_EMPTY), 1500)
      const seen = await page.evaluate(() => window.__wishSeen === true)
      return (absent && !seen) || `"${WISHLIST_EMPTY}" shown (absent for 1.5 s: ${absent}, seen at any time: ${seen})`
    })
    await page.locator(tid('wishlist-retry')).click({ timeout: 3000 }).catch(() => null)
    await page.locator(tid(`wishlist-item-${item.id}`)).getByText(item.name, { exact: true }).waitFor({ timeout: 5000 }).catch(() => null)
    await h.waitQuiet(page)
    await h.check('g.retry-lists', 'B', async () => {
      const shown = (await page.locator(tid(`wishlist-item-${item.id}`)).getByText(item.name, { exact: true }).count()) === 1
      const alert = await page.locator(tid('wishlist-error')).count()
      return (shown && alert === 0) || `item shown ${shown}, alerts ${alert}`
    })
  } finally {
    await fail?.stop()
    await d.checkNoNativeDialogs(h, 'g', native)
    await ctx.close()
  }
}

// (h) A failed load-more stops at one request, shows "Could not load more" with Retry, and
// Retry loads the next page.
async function scenarioH(browser) {
  console.log('\n=== (h) a failed load-more does not retry in a loop; Retry loads the next page')
  const u = await seedUser('h')
  await envelopes(u, 'H Env', 25)
  const { ctx, page, native } = await openPage(browser)
  const log = []
  page.on('request', (r) => { if (isAllocationsList(r) && offsetOf(r.url()) === 10) log.push(Date.now()) })
  let fail = null
  try {
    await h.uiLogin(page, stack, u)
    await openBudgets(page)
    fail = await h.failWith(page, (r) => isAllocationsList(r) && offsetOf(r.url()) === 10, 500)
    await page.mouse.move(640, 500)
    await page.mouse.wheel(0, 20000)
    await h.check('h.failed', 'S', async () => (await waitFailed(fail, 1)) || `failures delivered: ${fail.failed}`)
    await h.sleep(2000)
    await h.check('h.no-loop', 'B', () => log.length === 1 || `offset=10 requests in 2 s: ${log.length}`)
    await h.check('h.retry-shown', 'B', async () => {
      try { await page.locator(tid('allocations-more-retry')).waitFor({ timeout: 3000 }) } catch { return 'no allocations-more-retry' }
      if (!(await page.locator('[role="alert"][data-testid="allocations-more-error"]').isVisible())) return 'allocations-more-error is not a visible role=alert'
      const cards = (await cardNames(page)).length
      return cards === 10 || `cards ${cards}`
    })
    await fail.stop()
    fail = null
    await page.locator(tid('allocations-more-retry')).click({ timeout: 3000 }).catch(() => null)
    await h.waitQuiet(page)
    await h.check('h.retry-loads', 'B', async () => {
      const cards = (await cardNames(page)).length
      const alert = await page.locator(tid('allocations-more-error')).count()
      return (cards >= 20 && alert === 0) || `cards ${cards} alerts ${alert}`
    })
  } finally {
    await fail?.stop()
    await d.checkNoNativeDialogs(h, 'h', native)
    await ctx.close()
  }
}

const SCENARIOS = [
  ['a', scenarioA],
  ['b', scenarioB],
  ['e', scenarioE],
  ['c', scenarioC],
  ['d', scenarioD],
  ['f', scenarioF],
  ['g', scenarioG],
  ['h', scenarioH],
]

;(async () => {
  // A stray rejection from a failed scenario is reported, never a crash without RESULT.
  process.on('unhandledRejection', (e) => console.log(`  NOTE unhandled rejection: ${e && e.message ? e.message.split('\n')[0] : e}`))
  stack = await startLocalStack()
  client = h.apiClient(stack)
  const browser = await chromium.launch()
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
