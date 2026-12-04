import { expect } from '@playwright/test'
import type { Locator } from '@playwright/test'

const escape = (s: string): string => s.replace(/[[\]().*+?^$|\\]/g, '\\$&')

/**
 * The account dropdown's trigger (STU-818, `AccountSelect`) or the account filter's (STU-820, `AccountMultiSelect`) in
 * `scope`, found by its `data-field` or, for a field with none (the card payment's Pay from), its test id.
 */
export const accountTrigger = (scope: Locator, field: string): Locator =>
  scope.locator(`[data-account-select-trigger][data-field="${field}"], [data-account-select-trigger][data-testid="${field}"]`).first()

/**
 * The same trigger found from the page by its own `aria-labelledby` (unique: it names the trigger's value element), so
 * it stays found when `scope` is "the last dialog" and the phone sheet, itself a dialog, opens after it.
 */
async function pinned(trigger: Locator): Promise<Locator> {
  const labelledBy = await trigger.getAttribute('aria-labelledby')
  expect(labelledBy, 'the trigger is labelled').toBeTruthy()
  return trigger.page().locator(`[data-account-select-trigger][aria-labelledby="${labelledBy}"]`)
}

/**
 * The open list of `trigger`, found from what its `aria-controls` names (it portals out of the field): the dropdown's
 * listbox on desktop, the filter's popup holding its list, or on a phone the sheet dialog holding either.
 */
export async function accountListOf(trigger: Locator): Promise<Locator> {
  await expect(trigger).toHaveAttribute('aria-expanded', 'true')
  const id = await trigger.getAttribute('aria-controls')
  expect(id, 'the open trigger names what it controls').toBeTruthy()
  return trigger.page().locator(`[id="${id}"][data-account-select-list], [id="${id}"] [data-account-select-list]`)
}

/** The open popup (desktop) or sheet (phone) of `trigger`: what its `aria-controls` names. */
async function surfaceOf(trigger: Locator): Promise<Locator> {
  await expect(trigger).toHaveAttribute('aria-expanded', 'true')
  const id = await trigger.getAttribute('aria-controls')
  expect(id, 'the open trigger names what it controls').toBeTruthy()
  return trigger.page().locator(`[id="${id}"]`)
}

/** Closes the account filter of `field` with its Done button (it returns focus to the trigger). */
export async function closeAccountList(scope: Locator, field: string): Promise<void> {
  const trigger = await pinned(accountTrigger(scope, field))
  await (await surfaceOf(trigger)).locator('[data-account-select-done]').click()
  await expect(trigger).toHaveAttribute('aria-expanded', 'false')
}

/** Empties the account filter of `field` with its Clear button, then closes it with Done. */
export async function clearAccounts(scope: Locator, field: string): Promise<void> {
  const trigger = await pinned(accountTrigger(scope, field))
  if ((await trigger.getAttribute('aria-expanded')) !== 'true') await trigger.click()
  const surface = await surfaceOf(trigger)
  await surface.locator('[data-account-select-clear]').click()
  await surface.locator('[data-account-select-done]').click()
  await expect(trigger).toHaveAttribute('aria-expanded', 'false')
}

/** Opens the dropdown of `field` (when closed) and returns its listbox. */
export async function openAccountList(scope: Locator, field: string): Promise<Locator> {
  const trigger = await pinned(accountTrigger(scope, field))
  if ((await trigger.getAttribute('aria-expanded')) !== 'true') await trigger.click()
  return accountListOf(trigger)
}

/**
 * The option names that `name` picks: a string matches an option whose accessible name (the D7 name: "name, bank,
 * type, currency") is that string or starts with it and a comma; a RegExp is used as given.
 */
export const optionName = (name: string | RegExp): RegExp => (typeof name === 'string' ? new RegExp(`^${escape(name)}(,|$)`) : name)

/**
 * Picks `name` in the account dropdown of `field` in `scope`: opens it, finds the list from the trigger's
 * `aria-controls` and clicks the option with that accessible name. A recent account is listed twice (in Recent and its
 * group), always as the same account; any other repeat is an ambiguous name and fails. Waits for the list to close.
 *
 * In an account filter (STU-820, pick several) it ticks or clears the checkbox of each name given, in order, the same
 * way (the group's listing of a recent account), then closes the list with Done.
 */
export async function chooseAccount(scope: Locator, field: string, name: string | RegExp | readonly (string | RegExp)[]): Promise<void> {
  const trigger = await pinned(accountTrigger(scope, field))
  if ((await trigger.getAttribute('aria-expanded')) !== 'true') await trigger.click()
  const list = await accountListOf(trigger)
  const names = typeof name === 'string' || name instanceof RegExp ? [name] : name
  const multi = (await trigger.getAttribute('data-account-multi')) !== null
  expect(multi || names.length === 1, 'a pick-one dropdown picks one account').toBe(true)
  for (const n of names) {
    const options = list.getByRole(multi ? 'checkbox' : 'option', { name: optionName(n) })
    await expect(options.first()).toBeVisible()
    const ids = new Set(
      await options.evaluateAll((all) => all.map((o) => o.closest('[data-account-id]')?.getAttribute('data-account-id') ?? o.id)),
    )
    expect(ids.size, `"${String(n)}" names one account`).toBe(1)
    await options.last().click()
  }
  if (multi) await (await surfaceOf(trigger)).locator('[data-account-select-done]').click()
  await expect(trigger).toHaveAttribute('aria-expanded', 'false')
}
