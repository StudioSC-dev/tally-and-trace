// STU-1033: every form, opened so that each of its fields and closed lists is on screen. For the checks of the one kind
// of field: the look of each (`pickers.spec.ts`) and its size on a touch screen (`touch-targets.spec.ts`).
import { expect } from '@playwright/test'
import type { Locator, Page } from '@playwright/test'
import { DIALOGS, openCase } from './dialogs'
import { openMore, saveButton, setPosted } from './entryForm'
import { openEntry, openGoal, openRecurring, openRepeat, openSignUp } from './lists'
import { mockApi } from './mockApi'
import { chooseIn } from './select'

const BANK = 'BPI Payroll'
const CARD = 'HSBC Red Mastercard'

export interface FormShown {
  name: string
  /** Opens it, and gives what the fields are in. */
  open: (page: Page) => Promise<Locator>
  /** Has a save refused, so that a message stands under a field. Gives the message, and the field it is tied to. */
  refuse?: (page: Page, form: Locator) => Promise<{ message: Locator; field: Locator | null }>
}

/** The pop-ups of the shared dialog that hold no field and no closed list. */
export const NO_FIELDS: readonly string[] = [
  'question',
  'closing day',
  'due details, Home',
  'quick balances',
  'spending breakdown',
  'due details',
  'installment review',
  'envelope history',
  'transaction actions',
  'wishlist item',
  'allocation actions',
  'usual spending',
]

const refuses = async (page: Page, path: RegExp, field: string, words: string): Promise<void> => void (await
  page.route(path, (route) =>
    route.request().method() === 'POST'
      ? route.fulfill({ status: 422, json: { detail: [{ loc: field.split('.'), msg: words, type: 'value_error' }] } })
      : route.fallback(),
  ))

const budgetForm = async (page: Page): Promise<Locator> => {
  const dialog = DIALOGS.find((d) => d.name === 'allocation form')!
  await dialog.ready(page)
  return openCase(page, dialog)
}

// A schedule ends on "Keep running" until picked, so each other end's field needs its own case.
const ending = async (form: Locator, choice: 'On date' | 'After runs'): Promise<Locator> => {
  await form.getByRole('button', { name: choice, exact: true }).click()
  const input = choice === 'On date' ? form.locator('label:text-is("End after") + input') : form.locator('[data-field="max_occurrences"]')
  await expect(input).toBeVisible()
  return form
}

export const MORE_FORMS: readonly FormShown[] = [
  {
    name: 'entry, more options and not posted',
    open: async (page) => {
      const form = await openEntry(page, BANK, false)
      await openMore(form)
      return form
    },
  },
  {
    name: 'entry, transfer',
    open: async (page) => {
      const form = await openEntry(page, BANK)
      await form.getByRole('button', { name: 'Transfer', exact: true }).click()
      await openMore(form)
      return form
    },
  },
  {
    name: 'entry, repeat',
    open: (page) => openRepeat(page),
    refuse: async (page, form) => {
      await page.route(/\/api\/v1\/transactions\/repeating$/, (route) =>
        route.fulfill({ status: 422, json: { detail: [{ loc: ['body', 'repeat', 'cadence'], msg: 'Made-up refusal of the cadence', type: 'value_error' }] } }),
      )
      await saveButton(form).click()
      return { message: form.getByTestId('repeat-error-cadence'), field: form.locator('[data-field="cadence"]') }
    },
  },
  { name: 'entry, repeat to a date', open: async (page) => ending(await openRepeat(page), 'On date') },
  { name: 'entry, repeat a number of times', open: async (page) => ending(await openRepeat(page), 'After runs') },
  {
    name: 'entry, installment',
    open: async (page) => {
      const form = await openEntry(page, CARD)
      await setPosted(form, true)
      await form.getByTestId('installment-toggle').check()
      await expect(form.getByTestId('installment-fields')).toBeVisible()
      await form.getByTestId('installment-change').or(form.getByTestId('installment-months-12')).first().click()
      return form
    },
  },
  {
    name: 'recurring entry, weekly',
    open: async (page) => {
      const form = await openRecurring(page)
      await chooseIn(form.locator('[data-field="cadence"]'), 'weekly')
      return form
    },
  },
  {
    name: 'recurring entry, on a card',
    open: (page) => openRecurring(page, CARD),
  },
  {
    name: 'recurring entry, a day refused',
    open: async (page) => {
      const form = await openRecurring(page)
      await chooseIn(form.locator('[data-field="day"]'), 'last_weekday')
      await form.locator('[data-field="next_occurrence"]').fill('2026-03-12T10:00')
      return form
    },
    refuse: async (_page, form) => {
      await form.getByRole('button', { name: 'Save recurring entry', exact: true }).click()
      return { message: form.getByTestId('field-error-day'), field: form.locator('[data-field="day"]') }
    },
  },
  { name: 'recurring entry, ends on a date', open: async (page) => ending(await openRecurring(page), 'On date') },
  { name: 'recurring entry, ends after runs', open: async (page) => ending(await openRecurring(page), 'After runs') },
  { name: 'budget', open: budgetForm },
  {
    name: 'savings goal, one account',
    open: (page) => openGoal(page),
    refuse: async (page, form) => {
      await refuses(page, /\/api\/v1\/allocations\/?$/, 'body.currency', 'Made-up refusal of the currency')
      await form.getByRole('button', { name: 'Create savings goal', exact: true }).click()
      return { message: form.getByText('Made-up refusal of the currency'), field: null }
    },
  },
  {
    name: 'savings goal, many accounts',
    open: async (page) => {
      const form = await openGoal(page)
      await form.getByRole('button', { name: /^Combined account total/ }).click()
      return form
    },
  },
  {
    name: 'sign in',
    open: async (page) => {
      await mockApi(page, [])
      await page.goto('/login')
      const form = page.locator('form')
      await expect(form.locator('input[type="password"]')).toBeVisible()
      return form
    },
  },
  {
    name: 'sign up',
    open: (page) => openSignUp(page),
    refuse: async (_page, form) => {
      await form.locator('#firstName').fill('Mara')
      await form.locator('#lastName').fill('Santos')
      await form.locator('#email').fill('mara@example.com')
      await form.locator('#password').fill('Made-up-1')
      await form.locator('#confirmPassword').fill('Made-up-2')
      await form.locator('button[type="submit"]').click()
      return { message: form.getByText('Passwords do not match').first(), field: null }
    },
  },
]

export const DIALOG_FORMS: readonly FormShown[] = DIALOGS.filter((d) => !NO_FIELDS.includes(d.name)).map((d) => ({
  name: d.name,
  open: async (page) => {
    await d.ready(page)
    const panel = await openCase(page, d)
    await d.loaded?.(panel)
    return panel
  },
}))

export const FORMS: readonly FormShown[] = [...DIALOG_FORMS, ...MORE_FORMS]

/**
 * What counts as a field or a closed list. Left out, each with its own look: the big amount box, colour pickers,
 * switches, checkboxes, choice strips, the file chooser and the hidden fields a list keeps for the browser.
 */
export const fieldsOf = (scope: Locator): Locator =>
  scope.locator(
    ':is(input:not([type="checkbox"], [type="radio"], [type="color"], [type="range"], [type="file"], [type="hidden"], .sr-only), textarea, [data-select], [data-account-select-trigger])' +
      ':not(.amount-box *, [data-testid="hidden-select-container"] *)',
  )
