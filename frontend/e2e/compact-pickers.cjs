// Browser checks for the compact pickers in the Add transaction dialog (STU-580): an
// Account, Destination Account or Category with a value is one line (the choice and a
// Change button); without a value the field is its open panel. Change opens a panel under
// the line: a search box, any leading option ("Uncategorized"), a Recent group, then the
// grouped list, every option a full-width row. A pick, Escape or a click outside closes
// it. Other pickers (the transaction filters) are unchanged.
//
// STU-818: Account and Destination are no longer compact pickers but the account dropdown
// (`AccountSelect`), a trigger whose list opens over the page; its own checks are
// e2e/account-select.spec.ts. Here the account is set through it, the checks below that
// name the account read the trigger, and the compact-panel checks are the category's.
//
// (1) a field with a value is one line of at most 56 px: its text, no row, no panel;
// (4) a field with no value starts open, Escape there only clears the search and a click
// outside leaves it open, and an empty required account shows its error, described by it,
// with focus in the account search box; (2) Change opens an inline panel under the line,
// focus in its search box: leading rows, Recent first, then the groups, every row full
// width and stacked, a check mark on the current value, a max height that scrolls
// vertically, and nothing scrolls sideways at 390 px; (3) a pick sets the value, closes
// the panel and returns focus to Change without reopening, Escape clears the search then
// closes, and a click outside closes, both changing nothing; (5) searching hides Recent
// and filters the groups, Enter on one match picks it and never submits; (k) the keyboard
// path: Enter on Change, ArrowDown into the rows, ArrowUp back to the search box; (6) at
// 390 px the line and every row are at least 44 px and nothing scrolls sideways; (7) the
// transaction filters have no Change button and no rows; (8) the form is shorter with the
// fields collapsed than with either open, by at least a row; (9) a short list
// (transfer categories) shows rows with no Recent group. Every scenario checks that no
// browser dialog fired. Waits are on conditions, never fixed sleeps.
//
// Starts its own API and web app against a throwaway database (./_local_stack.cjs) and
// seeds through the API. Not wired into CI and not part of `pnpm build`. Run steps: see
// ./README.md.
//
// Check kinds: [B] behavioural, [S] structural, [G] guard. The script ends with RESULT: k/m
// and exits 0 only when every check passed, 1 when any failed, 2 for setup.
//
// Usage: node frontend/e2e/compact-pickers.cjs [scenario]
const { startLocalStack } = require('./_local_stack.cjs')
const h = require('./_smooth.cjs')
const d = require('./_dialogs.cjs')
const { pick, openAccountList, accountShown } = require('./_picker.cjs')

const playwrightPath = process.env.PLAYWRIGHT_PATH || 'playwright'
let chromium
try {
  ;({ chromium } = require(playwrightPath))
} catch {
  console.error(`Cannot load Playwright from "${playwrightPath}". Set PLAYWRIGHT_PATH (see frontend/e2e/README.md).`)
  process.exit(2)
}

const only = process.argv[2]
const PHONE = { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true }

let stack, client, user
/** Nine accounts (more than the flat limit of 8, so the panel has a Recent group), one with a long name. */
const LONG = 'Cpk Very Long Account Name That Cannot Possibly Fit On One Line Of A Phone Screen'
const NAMES = ['Cpk Alpha Savings Account', 'Cpk Bravo Checking Account', 'Cpk Charlie Cash Wallet', 'Cpk Delta Checking Account', 'Cpk Echo Savings Account', 'Cpk Foxtrot Cash Wallet', 'Cpk Golf Savings Account', 'Cpk Hotel Checking Account']

const formModal = (page) => page.locator('div.fixed').filter({ has: page.getByRole('heading', { name: 'Add transaction', exact: true }) })
const control = (modal, key) => modal.locator(`[data-field="${key}"]`)
const changeOf = (group) => group.locator('[data-picker-change]')
const panelOf = (group) => group.locator('[data-picker-panel]')
const searchOf = (group) => group.locator('input[data-picker-search]')
const rowsOf = (group) => group.locator('[data-picker-list] button[data-picker-option]')
const isFocused = (locator) => locator.evaluate((el) => el === document.activeElement).catch(() => false)
const activeText = (page) => page.evaluate(() => (document.activeElement?.textContent || document.activeElement?.tagName || '').trim())
const boxHeight = async (locator) => (await locator.boundingBox()).height
const lineText = async (group) => (await group.innerText()).replace(/\s+/g, ' ').trim()

/** Waits (bounded) until `locator` holds the focus. */
async function waitFocus(page, locator, timeout = 5000) {
  const el = await locator.elementHandle()
  await page.waitForFunction((target) => document.activeElement === target, el, { timeout }).catch(() => {})
}
/** Waits (bounded) until the field is its collapsed line with focus on Change. */
async function waitClosed(page, group) {
  await group.locator('[data-picker-change][aria-expanded="false"]').waitFor({ timeout: 5000 }).catch(() => {})
  await waitFocus(page, changeOf(group))
}
/** Opens a collapsed field with Change and waits for focus in its search box. */
async function openField(page, group) {
  await changeOf(group).click()
  await searchOf(group).waitFor()
  await waitFocus(page, searchOf(group))
}

/** Everything inside the dialog (and the page) that scrolls sideways. */
const sidewaysScrollers = (page) => page.evaluate(() => {
  const out = []
  const doc = document.scrollingElement
  if (doc.scrollWidth > doc.clientWidth + 1) out.push(`document ${doc.scrollWidth}>${doc.clientWidth}`)
  for (const el of document.querySelectorAll('div.fixed, div.fixed *')) {
    if (['auto', 'scroll'].includes(getComputedStyle(el).overflowX) && el.scrollWidth > el.clientWidth + 1) out.push(`${el.tagName}.${el.className} ${el.scrollWidth}>${el.clientWidth}`)
  }
  return out
})

async function openAddForm(browser, contextOptions = {}) {
  const { ctx, page } = await h.newPage(browser, contextOptions)
  page.setDefaultTimeout(10000)
  const native = d.trackNativeDialogs(page)
  const posts = []
  page.on('request', (r) => {
    if (r.method() === 'POST' && new URL(r.url()).pathname.replace(/\/$/, '').endsWith('/transactions')) posts.push(r.url())
  })
  await h.uiLogin(page, stack, user)
  await page.goto(`${stack.webUrl}/transactions`)
  await page.getByRole('button', { name: 'Add transaction' }).first().waitFor()
  await h.waitQuiet(page)
  await page.getByRole('button', { name: 'Add transaction' }).first().click()
  const modal = formModal(page)
  await modal.waitFor()
  await h.waitQuiet(page)
  await control(modal, 'account_id').waitFor()
  return { ctx, page, native, modal, posts }
}

/** The account dropdown is closed with focus on its trigger (STU-818). */
async function waitTriggerClosed(page, trigger) {
  await trigger.and(page.locator('[aria-expanded="false"]')).waitFor({ timeout: 5000 }).catch(() => {})
  await waitFocus(page, trigger)
}

/** Chooses an account and a category, both by pick, leaving both fields closed. */
async function chooseBoth(page, modal) {
  await pick(control(modal, 'account_id'), NAMES[0])
  await waitTriggerClosed(page, control(modal, 'account_id'))
  await pick(control(modal, 'category_id'), /^Groceries/)
  await waitClosed(page, control(modal, 'category_id'))
}

// (1) and (4): collapsed lines; a field with no value is its open panel.
async function scenario1(browser) {
  console.log('\n=== (1)(4) a field with a value is one line; one without is its open panel')
  const { ctx, page, native, modal, posts } = await openAddForm(browser)
  try {
    const acct = control(modal, 'account_id')
    const cat = control(modal, 'category_id')
    await h.check('4.account-starts-closed', 'B', async () =>
      ((await acct.getAttribute('aria-expanded')) === 'false' && (await accountShown(acct)) === '') || 'the account dropdown is open or has a value')
    await h.check('1.category-starts-as-line', 'B', async () => {
      const text = await lineText(cat)
      return (text === 'Uncategorized Change' && (await cat.locator('[data-picker-id]').count()) === 0) || `text ${JSON.stringify(text)}`
    })
    // AC10: an empty required account.
    await control(modal, 'description').fill('Compact required')
    await control(modal, 'amount').fill('12')
    await modal.getByRole('button', { name: 'Add transaction', exact: true }).click()
    const error = modal.locator('[data-testid="field-error-account_id"]')
    await error.waitFor({ timeout: 5000 })
    await waitFocus(page, acct)
    await h.check('4.required-account-error-shown', 'B', async () =>
      ((await error.textContent()) || '').trim() === 'Please select an account for this transaction.' || `error ${JSON.stringify(await error.textContent())}`)
    await h.check('4.required-account-error-described', 'B', async () => {
      const id = await error.getAttribute('id')
      const got = { trigger: await acct.getAttribute('aria-describedby'), invalid: await acct.getAttribute('aria-invalid') }
      return (!!id && got.trigger === id && got.invalid === 'true') || `error ${id}, ${JSON.stringify(got)}`
    })
    await h.check('4.required-account-focus-on-trigger', 'B', async () => (await isFocused(acct)) || `active ${await activeText(page)}`)
    await h.check('4.required-account-no-post', 'B', async () => posts.length === 0 || `${posts.length} POST(s)`)
    await pick(acct, NAMES[1])
    await waitTriggerClosed(page, acct)
    await pick(cat, /^Groceries/)
    await waitClosed(page, cat)
    await h.check('1.account-trigger-shows-value', 'B', async () => {
      const got = { name: await accountShown(acct), expanded: await acct.getAttribute('aria-expanded') }
      return (got.name === NAMES[1] && got.expanded === 'false') || JSON.stringify(got)
    })
    await h.check('1.category-line-text', 'B', async () => {
      const text = await lineText(cat)
      return text === 'Groceries Change' || `text ${JSON.stringify(text)}`
    })
    for (const [key, group] of [['category', cat]]) {
      await h.check(`1.${key}-no-row-no-panel`, 'B', async () => {
        const n = [await group.locator('[data-picker-id]').count(), await group.locator('[data-picker-toggle]').count(), await group.locator('input[type="search"]').count(), await panelOf(group).count()]
        return n.every((x) => x === 0) || `rows, toggle, search, panel ${JSON.stringify(n)}`
      })
      await h.check(`1.${key}-line-max-56px`, 'B', async () => {
        const hgt = await boxHeight(group)
        return hgt <= 56 || `${hgt}px`
      })
    }
  } finally {
    await d.checkNoNativeDialogs(h, '1', native)
    await ctx.close()
  }
}

// (2)(5): Change opens an inline panel of rows; accessibility.
async function scenario2(browser) {
  console.log('\n=== (2)(5) Change opens an inline panel: search, leading, Recent, groups, as rows')
  const { ctx, page, native, modal } = await openAddForm(browser, PHONE)
  try {
    const cat = control(modal, 'category_id')
    await chooseBoth(page, modal)
    // The account's own list is the account dropdown's (STU-818, e2e/account-select.spec.ts); the panel checks that
    // were the account's are the category's, the compact picker that remains.
    const change = changeOf(cat)
    await h.check('5.collapsed-aria-expanded-false', 'B', async () => (await change.getAttribute('aria-expanded')) === 'false' || 'not false')
    await openField(page, cat)
    await h.check('5.expanded-aria-expanded-true', 'B', async () => {
      const got = { expanded: await change.getAttribute('aria-expanded'), controls: await change.getAttribute('aria-controls'), panel: await panelOf(cat).getAttribute('id') }
      return (got.expanded === 'true' && !!got.panel && got.controls === got.panel) || JSON.stringify(got)
    })
    await h.check('2.focus-in-search-on-open', 'B', async () => (await isFocused(searchOf(cat))) || `active ${await activeText(page)}`)
    await h.check('2.panel-inline-under-line', 'B', async () => {
      const got = await cat.evaluate((el) => {
        const line = el.querySelector('[data-picker-line]').getBoundingClientRect()
        const panel = el.querySelector('[data-picker-panel]')
        const r = panel.getBoundingClientRect()
        return { position: getComputedStyle(panel).position, gap: Math.round(r.top - line.bottom), inRoot: el.contains(panel) }
      })
      return (got.position === 'static' && got.gap >= 0 && got.gap <= 16 && got.inRoot) || JSON.stringify(got)
    })
    await h.check('2.recent-holds-the-current-value', 'B', async () =>
      ((await cat.locator('[data-picker-group="recent"] [data-picker-id][data-selected="true"]').count()) === 1) || 'the chosen category is not in Recent')
    await h.check('2.check-mark-on-current-value-only', 'B', async () => {
      const got = await cat.evaluate((el) => {
        const rows = [...el.querySelectorAll('[data-picker-option]')]
        return {
          selectedWithMark: rows.filter((b) => b.dataset.selected === 'true' && b.querySelector('[data-picker-check] svg[viewBox="0 0 256 256"]') !== null).length,
          selected: rows.filter((b) => b.dataset.selected === 'true').length,
          markOnOthers: rows.filter((b) => b.dataset.selected !== 'true' && b.querySelector('[data-picker-check]')).length,
        }
      })
      return (got.selected >= 1 && got.selectedWithMark === got.selected && got.markOnOthers === 0) || JSON.stringify(got)
    })
    await h.check('2.no-sideways-scroll-at-390', 'B', async () => {
      const wide = await sidewaysScrollers(page)
      return wide.length === 0 || JSON.stringify(wide)
    })
    await h.check('2.category-leading-row-then-recent', 'B', async () => {
      const got = await cat.evaluate((el) => {
        const rows = [...el.querySelectorAll('[data-picker-list] [data-picker-option]')]
        return { first: rows[0]?.getAttribute('data-picker-leading') ?? null, second: rows[1]?.closest('[data-picker-group]')?.getAttribute('data-picker-group') ?? null }
      })
      return (got.first === 'none' && got.second === 'recent') || JSON.stringify(got)
    })
  } finally {
    await d.checkNoNativeDialogs(h, '2', native)
    await ctx.close()
  }
}

// (3): a pick, Escape and a click outside close the panel; focus on Change does not reopen.
async function scenario3(browser) {
  console.log('\n=== (3) a pick, Escape or a click outside closes; focus on Change does not reopen')
  const { ctx, page, native, modal } = await openAddForm(browser)
  try {
    // The account is the account dropdown (STU-818): a pick, Escape and a press outside close its list.
    const acct = control(modal, 'account_id')
    const popup = page.locator('[data-account-select-popup]')
    const openAccount = async () => {
      await acct.click()
      await page.locator('[data-account-select-search]').waitFor()
    }
    await pick(acct, NAMES[0])
    await waitTriggerClosed(page, acct)
    await h.check('3.row-pick-closed-with-value', 'B', async () => {
      const got = { name: await accountShown(acct), expanded: await acct.getAttribute('aria-expanded') }
      return (got.name === NAMES[0] && got.expanded === 'false') || JSON.stringify(got)
    })
    await h.check('3.focus-on-trigger-after-pick', 'B', async () => (await isFocused(acct)) || `active ${await activeText(page)}`)
    await h.check('3.focus-did-not-open', 'B', async () =>
      ((await acct.getAttribute('aria-expanded')) === 'false' && (await popup.count()) === 0) || 'the list reopened')
    // Escape changes nothing.
    await openAccount()
    await page.keyboard.press('Escape')
    await waitTriggerClosed(page, acct)
    await h.check('3.escape-closes-keeps-value', 'B', async () => {
      const got = { name: await accountShown(acct), expanded: await acct.getAttribute('aria-expanded'), modal: await modal.count() }
      return (got.name === NAMES[0] && got.expanded === 'false' && got.modal === 1) || JSON.stringify(got)
    })
    await h.check('3.escape-focus-on-trigger-stays-closed', 'B', async () =>
      ((await isFocused(acct)) && (await acct.getAttribute('aria-expanded')) === 'false' && (await popup.count()) === 0) || `active ${await activeText(page)}`)
    // A press outside the list closes it and changes nothing.
    await openAccount()
    await modal.getByRole('heading', { name: 'Add transaction', exact: true }).click()
    await acct.and(page.locator('[aria-expanded="false"]')).waitFor({ timeout: 5000 }).catch(() => {})
    await h.check('3.outside-click-closes-keeps-value', 'B', async () => {
      const got = { name: await accountShown(acct), popup: await popup.count(), modal: await modal.count() }
      return (got.name === NAMES[0] && got.popup === 0 && got.modal === 1) || JSON.stringify(got)
    })
    // A pick from the grouped list (a category found by search).
    const cat = control(modal, 'category_id')
    await openField(page, cat)
    const search = searchOf(cat)
    await search.fill('Transport')
    const option = cat.locator('[data-picker-group] [data-picker-id]').first()
    const optionName = (await option.innerText()).trim()
    await option.click()
    await waitClosed(page, cat)
    await h.check('3.list-pick-sets-value-and-closes', 'B', async () => {
      const text = await lineText(cat)
      return (text === `${optionName} Change` && (await cat.locator('input[type="search"]').count()) === 0) || `text ${JSON.stringify(text)}`
    })
    await h.check('3.list-pick-focus-on-change', 'B', async () => (await isFocused(changeOf(cat))) || `active ${await activeText(page)}`)
    // Escape from the search box: the first clears the query, the next closes the field.
    await openField(page, cat)
    await search.fill('Trans')
    await page.keyboard.press('Escape')
    await h.check('3.search-escape-clears-query-only', 'B', async () =>
      ((await search.inputValue()) === '' && (await changeOf(cat).getAttribute('aria-expanded')) === 'true' && (await isFocused(search))) || `query ${JSON.stringify(await search.inputValue())}, expanded ${await changeOf(cat).getAttribute('aria-expanded')}`)
    await page.keyboard.press('Escape')
    await waitClosed(page, cat)
    await h.check('3.search-escape-empty-closes-field', 'B', async () => {
      const got = { expanded: await changeOf(cat).getAttribute('aria-expanded'), search: await cat.locator('input[type="search"]').count(), focus: await isFocused(changeOf(cat)), modal: await modal.count(), text: await lineText(cat) }
      return (got.expanded === 'false' && got.search === 0 && got.focus && got.modal === 1 && got.text === `${optionName} Change`) || JSON.stringify(got)
    })
  } finally {
    await d.checkNoNativeDialogs(h, '3', native)
    await ctx.close()
  }
}

// (5): search hides Recent and filters the groups; Enter picks the active match and never submits.
async function scenario5(browser) {
  console.log('\n=== (5) search hides Recent and filters; Enter picks the active match, never submits')
  const { ctx, page, native, modal, posts } = await openAddForm(browser)
  try {
    // The account dropdown (STU-818): its search box is in the list it opens, which Enter picks from.
    const acct = control(modal, 'account_id')
    await chooseBoth(page, modal)
    const list = await openAccountList(acct)
    const search = page.locator('[data-account-select-search]')
    await search.fill('Checking')
    await h.check('5.search-hides-recent', 'B', async () => {
      const got = { recent: await list.locator('[data-account-group="recent"]').count(), headings: await list.locator('[data-account-group-heading]').evaluateAll((els) => els.map((el) => el.getAttribute('data-account-group-heading'))) }
      return (got.recent === 0 && !got.headings.includes('recent')) || JSON.stringify(got)
    })
    await h.check('5.search-filters-groups-no-duplicates', 'B', async () => {
      const names = await list.locator('[data-account-option-name]').evaluateAll((els) => els.map((el) => el.textContent.trim()))
      const want = NAMES.filter((n) => n.includes('Checking')).sort()
      return (JSON.stringify([...names].sort()) === JSON.stringify(want) && new Set(names).size === names.length) || `rows ${JSON.stringify(names)}`
    })
    await search.fill('Delta')
    await page.keyboard.press('Enter')
    await waitTriggerClosed(page, acct)
    await h.check('5.enter-one-match-picks', 'B', async () => {
      const got = { name: await accountShown(acct), expanded: await acct.getAttribute('aria-expanded') }
      return (got.name === NAMES[3] && got.expanded === 'false') || JSON.stringify(got)
    })
    await h.check('5.enter-never-submits', 'B', async () => (posts.length === 0 && (await modal.count()) === 1) || `${posts.length} POST(s)`)
  } finally {
    await d.checkNoNativeDialogs(h, '5', native)
    await ctx.close()
  }
}

// (k): the keyboard path.
async function scenarioK(browser) {
  console.log('\n=== (k) keyboard: Enter on Change, ArrowDown into the rows, ArrowUp back to search')
  const { ctx, page, native, modal } = await openAddForm(browser)
  try {
    // The account's keyboard path is the account dropdown's (STU-818, e2e/account-select.spec.ts); this is the
    // category's, the compact picker that remains.
    const group = control(modal, 'category_id')
    await chooseBoth(page, modal)
    await changeOf(group).focus()
    await page.keyboard.press('Enter')
    await searchOf(group).waitFor()
    await waitFocus(page, searchOf(group))
    await h.check('k.enter-on-change-opens-with-focus-in-search', 'B', async () =>
      ((await changeOf(group).getAttribute('aria-expanded')) === 'true' && (await isFocused(searchOf(group)))) || `active ${await activeText(page)}`)
    const rows = rowsOf(group)
    await page.keyboard.press('ArrowDown')
    await h.check('k.arrow-down-from-search-to-first-row', 'B', async () => (await isFocused(rows.nth(0))) || `active ${await activeText(page)}`)
    await page.keyboard.press('ArrowDown')
    await h.check('k.arrow-down-to-second-row', 'B', async () => (await isFocused(rows.nth(1))) || `active ${await activeText(page)}`)
    await page.keyboard.press('ArrowUp')
    await h.check('k.arrow-up-to-first-row', 'B', async () => (await isFocused(rows.nth(0))) || `active ${await activeText(page)}`)
    await page.keyboard.press('ArrowUp')
    await h.check('k.arrow-up-from-first-row-to-search', 'B', async () => (await isFocused(searchOf(group))) || `active ${await activeText(page)}`)
    await h.check('k.window-did-not-scroll-sideways', 'B', async () => (await page.evaluate(() => window.scrollX)) === 0 || 'window.scrollX moved')
    // Down to a row that is not the current value, and Enter picks it.
    await page.keyboard.press('ArrowDown')
    let target = ''
    for (let i = 0; i < 12; i++) {
      const got = await page.evaluate(() => ({ selected: document.activeElement?.getAttribute('data-selected'), name: document.activeElement?.childNodes[0]?.textContent?.trim() ?? '' }))
      if (got.selected !== 'true') { target = got.name; break }
      await page.keyboard.press('ArrowDown')
    }
    await h.check('k.reached-another-row', 'S', async () => target !== '' || 'no other row reached')
    await page.keyboard.press('Enter')
    await waitClosed(page, group)
    await h.check('k.enter-on-row-picks-and-focuses-change', 'B', async () => {
      const text = await lineText(group)
      return (text === `${target} Change` && (await isFocused(changeOf(group)))) || `text ${JSON.stringify(text)}, active ${await activeText(page)}`
    })
    await h.check('k.rows-keep-data-attributes', 'B', async () => {
      await openField(page, group)
      const got = await group.locator('[data-picker-list] [data-picker-id]').evaluateAll((els) => els.map((el) => ({ tag: el.tagName, sel: el.getAttribute('data-selected') })))
      return (got.length > 0 && got.every((x) => x.tag === 'BUTTON') && got.some((x) => x.sel === 'true')) || JSON.stringify(got.slice(0, 3))
    })
  } finally {
    await d.checkNoNativeDialogs(h, 'k', native)
    await ctx.close()
  }
}

// (6): phone sizes.
async function scenario6(browser) {
  console.log('\n=== (6) 390 px: 44 px targets, and nothing scrolls sideways')
  const { ctx, page, native, modal } = await openAddForm(browser, PHONE)
  try {
    await chooseBoth(page, modal)
    // The account is the dropdown's trigger (STU-818) and, open, its sheet's rows and Done.
    const small = () => page.evaluate(() => [...document.querySelectorAll('button[data-field="account_id"], [data-field="category_id"] button, [data-account-select-sheet] [role="option"], [data-account-select-sheet] button')]
      .map((b) => ({ name: b.textContent.trim(), h: Math.round(b.getBoundingClientRect().height), w: Math.round(b.getBoundingClientRect().width) }))
      .filter((x) => x.h < 44 || x.w < 44))
    await h.check('6.collapsed-targets-44px', 'B', async () => {
      const s = await small()
      return s.length === 0 || JSON.stringify(s)
    })
    await h.check('6.collapsed-no-sideways-scroll', 'B', async () => {
      const w = await sidewaysScrollers(page)
      return w.length === 0 || JSON.stringify(w)
    })
    await h.check('6.long-name-stays-one-line', 'B', async () => {
      await pick(control(modal, 'account_id'), LONG)
      await waitTriggerClosed(page, control(modal, 'account_id'))
      const got = await control(modal, 'account_id').evaluate((el) => {
        const v = el.querySelector('[data-account-option-name]')
        const cs = getComputedStyle(v)
        const doc = document.scrollingElement
        return { text: v.textContent, lines: Math.round(v.getBoundingClientRect().height / parseFloat(cs.lineHeight)), truncated: v.scrollWidth > v.clientWidth, doc: doc.scrollWidth <= doc.clientWidth + 1 }
      })
      return (got.text === LONG && got.lines === 1 && got.truncated && got.doc) || JSON.stringify(got)
    })
    await h.check('6.long-name-in-trigger-accessible-name', 'B', async () =>
      (await modal.getByRole('button', { name: new RegExp(`^Account ${LONG}`) }).count()) === 1 || 'the trigger name lacks the full value')
    // Open, the account's list is a sheet over the page (a coarse pointer at 390 px); Done closes it.
    const acct = control(modal, 'account_id')
    await openAccountList(acct)
    await page.locator('[data-account-select-sheet]').waitFor()
    await h.check('6.open-account_id-rows-44px', 'B', async () => {
      const s = await small()
      const n = await page.locator('[data-account-select-sheet] [role="option"]').count()
      return (n > 0 && s.length === 0) || `${n} rows, small ${JSON.stringify(s)}`
    })
    await h.check('6.open-account_id-nothing-scrolls-sideways', 'B', async () => {
      const w = await sidewaysScrollers(page)
      return w.length === 0 || JSON.stringify(w)
    })
    await page.locator('[data-account-select-done]').click()
    await waitTriggerClosed(page, acct)
    await openField(page, control(modal, 'category_id'))
    await h.check('6.open-category_id-rows-44px', 'B', async () => {
      const s = await small()
      const n = await control(modal, 'category_id').locator('[data-picker-option]').count()
      return (n > 0 && s.length === 0) || `${n} rows, small ${JSON.stringify(s)}`
    })
    await h.check('6.open-category_id-nothing-scrolls-sideways', 'B', async () => {
      const w = await sidewaysScrollers(page)
      return w.length === 0 || JSON.stringify(w)
    })
    await h.check('6.account-closed-while-category-open', 'B', async () =>
      ((await page.locator('[data-account-select-sheet]').count()) === 0 && (await acct.getAttribute('aria-expanded')) === 'false') || 'the account sheet is still open')
  } finally {
    await d.checkNoNativeDialogs(h, '6', native)
    await ctx.close()
  }
}

// (7): other pickers are unchanged.
async function scenario7(browser) {
  console.log('\n=== (7) the transaction filters keep the old pickers')
  const { ctx, page, native } = await h.newPage(browser).then(async ({ ctx, page }) => {
    page.setDefaultTimeout(10000)
    const native = d.trackNativeDialogs(page)
    await h.uiLogin(page, stack, user)
    await page.goto(`${stack.webUrl}/transactions`)
    await page.getByRole('button', { name: 'Add transaction' }).first().waitFor()
    await h.waitQuiet(page)
    return { ctx, page, native }
  })
  try {
    await page.getByRole('button', { name: 'Filters', exact: true }).click()
    await page.locator('[data-field="filter_accounts"]').waitFor()
    await h.check('7.filters-have-no-change-button', 'B', async () => {
      const n = await page.locator('[data-field="filter_accounts"] [data-picker-change], [data-field="filter_categories"] [data-picker-change]').count()
      const modes = await page.locator('[data-field="filter_accounts"], [data-field="filter_categories"]').evaluateAll((els) => els.map((e) => e.getAttribute('data-picker')))
      return (n === 0 && modes.every((m) => m !== 'line')) || `change ${n}, modes ${JSON.stringify(modes)}`
    })
    await h.check('7.filters-keep-chips-not-rows', 'B', async () => {
      const got = await page.locator('[data-field="filter_accounts"]').evaluate((el) => ({
        rows: el.querySelectorAll('[data-picker-option], [data-picker-panel], [data-picker-list]').length,
        chips: [...el.querySelectorAll('[data-picker-id]')].filter((b) => b.classList.contains('inline-flex')).length,
        ids: el.querySelectorAll('[data-picker-id]').length,
      }))
      return (got.rows === 0 && got.ids > 0 && got.chips === got.ids) || JSON.stringify(got)
    })
  } finally {
    await d.checkNoNativeDialogs(h, '7', native)
    await ctx.close()
  }
}

// (8): the form is shorter with the category collapsed than open, same run, same data.
async function scenario8(browser) {
  console.log('\n=== (8) the category collapsed is shorter than open')
  const { ctx, page, native, modal } = await openAddForm(browser, PHONE)
  try {
    await chooseBoth(page, modal)
    const cat = control(modal, 'category_id')
    const formHeight = () => modal.locator('form').evaluate((el) => el.scrollHeight)
    const collapsed = await formHeight()
    // The account's list opens over the page (STU-818), so only the category's panel adds height to the form.
    for (const [key, group] of [['category', cat]]) {
      await openField(page, group)
      const open = await formHeight()
      const row = await rowsOf(group).first().evaluate((el) => el.getBoundingClientRect().height)
      console.log(`  form height collapsed ${collapsed}px, ${key} open ${open}px, row ${row}px`)
      await h.check(`8.collapsed-shorter-than-${key}-open-by-a-row`, 'B', async () =>
        open - collapsed >= row || `open ${open} - collapsed ${collapsed} < ${row}`)
      await page.keyboard.press('Escape')
      await waitClosed(page, group)
    }
    await h.check('8.back-to-collapsed-height', 'B', async () => {
      const now = await formHeight()
      return now === collapsed || `now ${now}, collapsed ${collapsed}`
    })
  } finally {
    await d.checkNoNativeDialogs(h, '8', native)
    await ctx.close()
  }
}

// (9): a short list shows rows with no Recent group.
async function scenario9(browser) {
  console.log('\n=== (9) a short list (transfer categories) shows rows, no Recent group')
  const { ctx, page, native, modal } = await openAddForm(browser)
  try {
    await modal.getByRole('button', { name: 'Transfer', exact: true }).click()
    const cat = control(modal, 'category_id')
    await changeOf(cat).waitFor()
    await openField(page, cat)
    await h.check('9.flat-rows-no-recent', 'B', async () => {
      const got = {
        mode: await cat.getAttribute('data-picker'),
        rows: await rowsOf(cat).count(),
        recent: await cat.locator('[data-picker-group="recent"]').count(),
        first: await rowsOf(cat).first().getAttribute('data-picker-leading'),
        search: await searchOf(cat).count(),
      }
      return (got.mode === 'flat' && got.rows >= 2 && got.recent === 0 && got.first === 'none' && got.search === 1) || JSON.stringify(got)
    })
    const second = rowsOf(cat).nth(1)
    const name = ((await second.textContent()) || '').trim()
    await second.click()
    await waitClosed(page, cat)
    await h.check('9.flat-row-picks', 'B', async () => {
      const text = await lineText(cat)
      return text === `${name} Change` || `text ${JSON.stringify(text)}, want ${name}`
    })
  } finally {
    await d.checkNoNativeDialogs(h, '9', native)
    await ctx.close()
  }
}

async function setup() {
  user = await h.makeUser(stack, 'compactpick')
  for (const name of [...NAMES, LONG]) await client.post(user.token, '/accounts/', { name, account_type: 'checking', balance: 1000, currency: 'PHP' })
  const cats = (await client.get(user.token, '/categories/')).filter((c) => c.kind === 'expense' && c.is_active !== false)
  if (cats.length < 6) throw new Error(`user has ${cats.length} expense categories, want at least 6`)
  if (!cats.some((c) => c.name === 'Groceries')) throw new Error('no Groceries category')
}

const SCENARIOS = [['1', scenario1], ['2', scenario2], ['3', scenario3], ['5', scenario5], ['k', scenarioK], ['6', scenario6], ['7', scenario7], ['8', scenario8], ['9', scenario9]]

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
