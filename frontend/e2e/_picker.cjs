// Shared helper for the account and category chip pickers (GroupedPicker). A picker with
// more than 8 options shows a quick row and a toggle; the rest of its chips are only in
// the DOM once the toggle has opened the full list. A compact field (the Add transaction
// dialog) with a value is one line until its Change button opens its panel of rows (each
// row a button; a recent option is listed twice, in Recent and in its group, and `pick`
// clicks the first). `pick` hides both.
//
// The account dropdown (STU-818, `AccountSelect`: the Add transaction dialog's Account and
// Destination, and the card payment's Pay from) is a trigger button that opens a listbox
// elsewhere in the page. When `scope` is that trigger, or holds exactly one and no matching
// chip, `pick` opens it, finds the list from the trigger's `aria-controls` (the listbox, or on a
// phone the sheet dialog holding it) and clicks the option whose shown name is `name` (or,
// failing that, starts with it, as a chip's would).
// `accountShown`, `accountOptions` and `openAccountList` read a dropdown for the checks; `pickLeading` picks its leading
// option (the "None" or "Not set" row that clears it).
//
// The account filter (STU-820, `AccountMultiSelect`: the Transactions Accounts filter, a savings tracker's Accounts to
// aggregate and a budget's Accounts) is the same kind of trigger, marked `data-account-multi`, whose rows are
// checkboxes. `pick` on it ticks or clears the named account's checkbox, as a chip click did, then closes it with Done;
// `clearAccounts` empties it with Clear; `accountsShown` reads what its closed trigger says ("All accounts", "2 accounts").
//
// Usage:
//   const { pick, chipOf } = require('./_picker.cjs')
//   await pick(modal.locator('[data-field="account_id"]'), 'Dlg Checking')
//   await pick(page, /^G Bank B$/)

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** The chip whose accessible name starts with `name` (a string), or matches `name` (a RegExp). */
function chipOf(scope, name) {
  const re = name instanceof RegExp ? name : new RegExp(`^${escapeRe(name)}`)
  return scope.getByRole('button', { name: re })
}

/** The account dropdown trigger `scope` is, or the one it holds when it holds no chip named `name`; else null. */
async function accountTriggerOf(scope, name) {
  const page = typeof scope.page === 'function' ? scope.page() : scope
  if (typeof scope.and === 'function') {
    const self = scope.and(page.locator('[data-account-select-trigger]'))
    if ((await self.count()) === 1) return self
  }
  const inner = scope.locator('[data-account-select-trigger]')
  if ((await inner.count()) === 1 && (await chipOf(scope, name).count()) === 0) return inner
  return null
}

/**
 * Picks `name` in an account dropdown: opens it, finds its list from `aria-controls`, and clicks the option whose
 * shown name (`[data-account-option-name]`) is `name`, or, when none is, starts with it (a string), or matches it (a
 * RegExp). The match must be one account: a recent account is listed twice, in Recent and its group, and the group's
 * listing (the last) is clicked; two different accounts throw. Returns that option.
 */
async function pickAccountOption(trigger, name, timeout) {
  const list = await openAccountList(trigger, timeout)
  const multi = (await trigger.getAttribute('data-account-multi')) !== null
  const options = multi ? list.locator('[data-account-option]') : list.getByRole('option')
  await options.first().waitFor({ timeout })
  const rows = await options.evaluateAll((all) =>
    all.map((o) => ({ id: o.getAttribute('data-account-id'), name: (o.querySelector('[data-account-option-name]')?.textContent ?? '').trim() })))
  const re = name instanceof RegExp ? name : null
  const exact = re ? [] : rows.flatMap((r, i) => (r.name === name ? [i] : []))
  const hits = exact.length > 0 ? exact : rows.flatMap((r, i) => ((re ? re.test(r.name) : r.name.startsWith(name)) ? [i] : []))
  const ids = new Set(hits.map((i) => rows[i].id))
  if (ids.size !== 1) throw new Error(`pick: ${String(name)} names ${ids.size} accounts in the dropdown (${rows.map((r) => r.name).join(', ')})`)
  const target = options.nth(hits[hits.length - 1])
  if (multi) {
    await target.locator('[data-account-check]').click()
    await closeWithDone(trigger, timeout)
  } else {
    await target.click()
  }
  return target
}

/** The open popup (desktop) or sheet dialog (phone) of the account filter `given`: what its `aria-controls` names. */
async function surfaceOf(given) {
  const trigger = await pinned(given)
  const id = await trigger.getAttribute('aria-controls')
  if (!id) throw new Error('the account filter is not open')
  return trigger.page().locator(`[id="${id}"]`)
}

/** Closes the account filter `given` with its Done button and waits for it to close. */
async function closeWithDone(given, timeout = 10000) {
  const trigger = await pinned(given)
  await (await surfaceOf(trigger)).locator('[data-account-select-done]').click()
  await trigger.and(trigger.page().locator('[aria-expanded="false"]')).waitFor({ timeout })
}

/** Empties the account filter `given` with its Clear button (opening it first), then closes it with Done. */
async function clearAccounts(given, timeout = 10000) {
  await openAccountList(given, timeout)
  const surface = await surfaceOf(given)
  await surface.locator('[data-account-select-clear]').click()
  await closeWithDone(given, timeout)
}

/** What the closed account filter `trigger` says: its empty text ("All accounts") or the count chosen ("2 accounts"). */
async function accountsShown(trigger) {
  return ((await trigger.locator('[data-account-multi-value]').textContent()) || '').trim()
}

/**
 * The same trigger found from the page by its own `aria-labelledby` (unique: it names the trigger's value element), so
 * it stays found when it was found inside "the last dialog" and the phone sheet, itself a dialog, opens after it.
 */
async function pinned(trigger) {
  const labelledBy = await trigger.getAttribute('aria-labelledby')
  if (!labelledBy) throw new Error('the account dropdown trigger is not labelled')
  return trigger.page().locator(`[data-account-select-trigger][aria-labelledby="${labelledBy}"]`)
}

/**
 * Opens the account dropdown or filter `trigger` (when closed) and returns its list: the listbox (or the filter's popup
 * holding its list) that its `aria-controls` names on desktop, or the one inside the sheet dialog it names on a phone.
 */
async function openAccountList(given, timeout = 10000) {
  const trigger = await pinned(given)
  if ((await trigger.getAttribute('aria-expanded')) !== 'true') await trigger.click()
  await trigger.and(trigger.page().locator('[aria-expanded="true"]')).waitFor({ timeout })
  const id = await trigger.getAttribute('aria-controls')
  if (!id) throw new Error('the account dropdown did not open')
  return trigger.page().locator(`[id="${id}"][data-account-select-list], [id="${id}"] [data-account-select-list]`)
}

/** Picks the dropdown `trigger`'s leading option (its "None" or "Not set": clears the value), opening it first. */
async function pickLeading(trigger, timeout = 10000) {
  const list = await openAccountList(trigger, timeout)
  const lead = list.locator('[data-account-option="leading"]')
  await lead.waitFor({ timeout })
  await lead.click()
  return lead
}

/** The account name the dropdown `trigger` shows, or '' when it shows its placeholder or empty text. */
async function accountShown(trigger) {
  const name = trigger.locator('[data-account-option-name]')
  return (await name.count()) === 1 ? ((await name.textContent()) || '').trim() : ''
}

/** The names of the accounts the dropdown or filter `trigger` offers, each once, in list order; closes the list again. */
async function accountOptions(given) {
  const trigger = await pinned(given)
  const list = await openAccountList(trigger)
  const multi = (await trigger.getAttribute('data-account-multi')) !== null
  const options = multi ? list.locator('[data-account-option]') : list.getByRole('option')
  await options.first().waitFor({ timeout: 10000 })
  const rows = await options.evaluateAll((all) =>
    all.map((o) => ({ id: o.getAttribute('data-account-id'), name: (o.querySelector('[data-account-option-name]')?.textContent ?? '').trim() })))
  await trigger.page().keyboard.press('Escape')
  await trigger.and(trigger.page().locator('[aria-expanded="false"]')).waitFor({ timeout: 5000 })
  const seen = new Set()
  return rows.filter((r) => !seen.has(r.id) && seen.add(r.id)).map((r) => r.name)
}

/**
 * Clicks the chip named `name` inside `scope` (a picker group, or any locator or page that
 * holds one picker with that chip). When the chip is not rendered and a collapsed picker's
 * toggle is, the toggle is clicked first. Waits (bounded) for the chip or the toggle to
 * appear. Returns the chip's locator.
 */
async function pick(scope, name, { timeout = 10000 } = {}) {
  const chip = chipOf(scope, name)
  const toggle = scope.locator('[data-picker-toggle][aria-expanded="false"]')
  const change = scope.locator('[data-picker-change][aria-expanded="false"]')
  const page = typeof scope.page === 'function' ? scope.page() : scope
  const triggers =
    typeof scope.and === 'function'
      ? scope.and(page.locator('[data-account-select-trigger]')).or(scope.locator('[data-account-select-trigger]'))
      : scope.locator('[data-account-select-trigger]')
  await chip.or(toggle).or(change).or(triggers).first().waitFor({ timeout })
  const trigger = await accountTriggerOf(scope, name)
  if (trigger) return pickAccountOption(trigger, name, timeout)
  // A compact field with a value is one line; its Change button opens the panel of rows.
  if ((await chip.count()) === 0 && (await change.count()) === 1) {
    await change.click()
    await chip.or(toggle).first().waitFor({ timeout })
  }
  if ((await chip.count()) === 0) {
    if ((await toggle.count()) !== 1) throw new Error(`pick: no chip ${name} and ${await toggle.count()} collapsed toggles`)
    await toggle.click()
    await chip.first().waitFor({ timeout })
  }
  await chip.first().click()
  return chip.first()
}

module.exports = { pick, chipOf, pickAccountOption, pickLeading, openAccountList, accountShown, accountOptions, clearAccounts, accountsShown }
