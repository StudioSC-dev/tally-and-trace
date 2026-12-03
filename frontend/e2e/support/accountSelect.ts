import { expect } from '@playwright/test'
import type { Locator } from '@playwright/test'

const escape = (s: string): string => s.replace(/[[\]().*+?^$|\\]/g, '\\$&')

/**
 * The account dropdown's trigger (STU-818, `AccountSelect`) in `scope`, found by its `data-field` or, for a field with
 * none (the card payment's Pay from), its test id.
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
 * The open list of `trigger`, found from what its `aria-controls` names (it portals out of the field): that listbox on
 * desktop, or on a phone the sheet dialog holding it.
 */
export async function accountListOf(trigger: Locator): Promise<Locator> {
  await expect(trigger).toHaveAttribute('aria-expanded', 'true')
  const id = await trigger.getAttribute('aria-controls')
  expect(id, 'the open trigger names what it controls').toBeTruthy()
  return trigger.page().locator(`[id="${id}"][role="listbox"], [id="${id}"] [role="listbox"]`)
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
 */
export async function chooseAccount(scope: Locator, field: string, name: string | RegExp): Promise<void> {
  const trigger = await pinned(accountTrigger(scope, field))
  if ((await trigger.getAttribute('aria-expanded')) !== 'true') await trigger.click()
  const list = await accountListOf(trigger)
  const options = list.getByRole('option', { name: optionName(name) })
  await expect(options.first()).toBeVisible()
  const ids = new Set(await options.evaluateAll((all) => all.map((o) => o.getAttribute('data-account-id') ?? o.id)))
  expect(ids.size, `"${String(name)}" names one account`).toBe(1)
  await options.last().click()
  await expect(trigger).toHaveAttribute('aria-expanded', 'false')
}
