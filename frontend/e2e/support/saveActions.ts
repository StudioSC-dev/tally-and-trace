// STU-1003: the saves, shares and changes of the ticket's table, each with how to reach its button.
import { expect } from '@playwright/test'
import type { Locator, Page } from '@playwright/test'
import { openBudget, openGoal } from './budgets'
import { chooseAction, openFromList } from './accountPage'
import { chooseAccount, accountTrigger } from './accountSelect'
import { CARD_ID, openPage } from './dialogs'
import { household } from './fixtures/household'
import type { HouseholdData } from './fixtures/household'
import { apiRoute, mockApi } from './mockApi'
import { endDoublePress } from './press'
import { chooseIn, expectValue, fieldAfter, fieldsIn } from './select'
import { temporaryTag } from './tagsFake'
import { editEntry } from './transactions'
import { moreButton, pickOnRow } from './settingsMenus'
import { wishRows } from './wishlist'

export const TRIP = temporaryTag(61, 'Palawan trip')
export const OLD_TRIP = temporaryTag(62, 'Cebu trip', { archive_state: 'archived', archived: true, archived_on: '2026-02-01' })
const withTripTags: HouseholdData = { ...household, tags: [...household.tags, TRIP, OLD_TRIP] }

export interface Opened {
  /** What is pressed. */
  button: Locator
  /** A field of the same form: it is typed in, sends the form on Enter, and keeps its value. */
  field?: Locator
  /** What the field holds. */
  typed?: string
  /** What shows that the other picks are still made. */
  picked?: () => Promise<void>
  /** Closes the form while it saves and opens it again; returns the new button. */
  reopen?: () => Promise<Locator>
}

export interface SaveAction {
  name: string
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'
  path: RegExp
  /** What the button reads while it works. */
  words?: string
  /** Set where a failure leaves no button to press again: the entry is saved and a note says what did not happen. */
  note?: string
  /** A question the save asks first, confirmed once. */
  asks?: string
  /** Where the button opens a menu, the choice in it that saves. */
  choice?: string
  open: (page: Page) => Promise<Opened>
}

const FIRST_CATEGORY = household.categories[0].name

const dialog = (page: Page): Locator => page.getByRole('dialog').last()
const named = (scope: Locator | Page, name: string): Locator => scope.getByRole('button', { name, exact: true })

/** A form opened by `open`, closed with `close` and opened again. */
const reopening = (page: Page, open: () => Promise<void>, button: () => Locator, close = () => named(dialog(page), 'Cancel').click()) => async () => {
  await close()
  await open()
  return button()
}

async function typed(field: Locator, value: string): Promise<{ field: Locator; typed: string }> {
  await field.fill(value)
  return { field, typed: value }
}

export const SAVE_ACTIONS: readonly SaveAction[] = [
  {
    name: 'add account',
    method: 'POST',
    path: /\/accounts\/$/,
    open: async (page) => {
      await openPage(page, '/accounts', 'Accounts')
      const open = () => named(page, 'Add account').click()
      await open()
      const button = () => named(dialog(page), 'Create account')
      return { button: button(), ...(await typed(page.getByPlaceholder('Enter account name'), 'Rainy day')), reopen: reopening(page, open, button) }
    },
  },
  {
    name: 'edit account',
    method: 'PUT',
    path: /\/accounts\/\d+$/,
    open: async (page) => {
      await openPage(page, '/accounts', 'Accounts')
      await openFromList(page, 'BPI Payroll')
      const open = () => chooseAction(page, 'Edit account')
      await open()
      const button = () => named(dialog(page), 'Update account')
      return { button: button(), ...(await typed(page.getByPlaceholder('Enter account name'), 'BPI Salary')), reopen: reopening(page, open, button) }
    },
  },
  {
    name: 'edit account after the closing day step',
    asks: 'close-day-confirm',
    method: 'PUT',
    path: new RegExp(`/accounts/${CARD_ID}$`),
    open: async (page) => {
      await openPage(page, '/accounts', 'Accounts')
      const card = household.accounts.find((a) => a.id === CARD_ID)!
      await openFromList(page, card.name)
      await chooseAction(page, 'Edit account')
      await named(page, 'Show details').click()
      await chooseIn(fieldAfter(page, 'Statement closes (day of month)'), '24')
      const field = await typed(page.getByPlaceholder('Enter account name'), 'Everyday card')
      const button = named(dialog(page), 'Update account')
      await button.evaluate((element) => element.setAttribute('data-under-test', ''))
      return {
        button: page.locator('[data-under-test]'),
        ...field,
        // The step comes first; its Confirm sends the change, then the form saves.
        picked: () => expectValue(fieldAfter(page, 'Statement closes (day of month)'), '24'),
      }
    },
  },
  {
    name: 'add budget',
    method: 'POST',
    path: /\/allocations\/$/,
    open: async (page) => {
      await openPage(page, '/allocations?tab=budgets', 'Plans')
      const open = async () => {
        await named(page, 'Add budget').click()
        await named(dialog(page), 'Dining out').click()
      }
      await open()
      const button = () => named(dialog(page), 'Create budget')
      return {
        button: button(),
        ...(await typed(dialog(page).locator('[data-field="name"]'), 'Coffee')),
        picked: () => expect(named(dialog(page), 'Dining out')).toHaveAttribute('aria-pressed', 'true'),
        reopen: reopening(page, () => named(page, 'Add budget').click(), button),
      }
    },
  },
  {
    name: 'edit budget',
    method: 'PUT',
    path: /\/allocations\/66$/,
    open: async (page) => {
      // A budget needs a category before it can be saved.
      await openPage(page, '/allocations?tab=budgets', 'Plans', { ...household, allocations: household.allocations.map((a) => (a.id === 66 ? { ...a, configuration: { category_ids: [household.categories.find((c) => c.name === 'Dining out')!.id] } } : a)) })
      const open = async () => {
        await (await openBudget(page, 'Dining out')).getByTestId('budget-edit').click()
      }
      await open()
      const button = () => named(dialog(page), 'Update budget')
      return { button: button(), ...(await typed(dialog(page).locator('[data-field="name"]'), 'Eating out')), reopen: reopening(page, open, button) }
    },
  },
  {
    name: 'add savings goal',
    method: 'POST',
    path: /\/allocations\/$/,
    open: async (page) => {
      await openPage(page, '/allocations?tab=savings', 'Plans')
      const open = () => named(page, 'Add savings goal').click()
      await open()
      await chooseAccount(dialog(page), 'account_id', 'BPI Payroll')
      const button = () => named(dialog(page), 'Create savings goal')
      return {
        button: button(),
        ...(await typed(dialog(page).locator('[data-field="name"]'), 'House fund')),
        picked: () => expect(accountTrigger(dialog(page), 'account_id')).toContainText('BPI Payroll'),
        reopen: reopening(page, open, button),
      }
    },
  },
  {
    name: 'edit savings goal',
    method: 'PUT',
    path: /\/allocations\/61$/,
    open: async (page) => {
      await openPage(page, '/allocations?tab=savings', 'Plans', { ...household, allocations: household.allocations.map((a) => (a.id === 61 ? { ...a, account_id: household.accounts[0].id } : a)) })
      const open = async () => {
        await named(await openGoal(page, 'Emergency fund'), 'Edit savings goal').click()
        // On a phone the form's button comes to where that one was.
        await endDoublePress(page)
      }
      await open()
      const button = () => named(dialog(page), 'Update savings goal')
      return { button: button(), ...(await typed(dialog(page).locator('[data-field="name"]'), 'Rainy day fund')), reopen: reopening(page, open, button) }
    },
  },
  {
    name: 'add recurring entry',
    method: 'POST',
    path: /\/budget-entries\/$/,
    open: async (page) => {
      await openPage(page, '/allocations', 'Plans')
      const open = () => named(page, 'Add recurring entry').click()
      await open()
      await chooseAccount(dialog(page), 'account_id', 'BPI Payroll')
      await dialog(page).locator('[data-field="amount"]').fill('250')
      const button = () => named(dialog(page), 'Save recurring entry')
      return {
        button: button(),
        ...(await typed(dialog(page).locator('[data-field="name"]'), 'Water')),
        picked: () => expect(dialog(page).locator('[data-field="amount"]')).toHaveValue(/250/),
        reopen: reopening(page, open, button),
      }
    },
  },
  {
    name: 'edit recurring entry',
    method: 'PUT',
    path: /\/budget-entries\/\d+$/,
    open: async (page) => {
      const open = await openEntryEdit(page)
      const button = () => named(dialog(page), 'Update recurring entry')
      return { button: button(), ...(await typed(dialog(page).locator('[data-field="name"]'), 'Water and dues')), reopen: reopening(page, open, button) }
    },
  },
  {
    name: 'autopay follow-up',
    note: 'recurring-settlement-note',
    method: 'POST',
    path: /\/budget-entries\/\d+\/auto-post$/,
    open: async (page) => {
      await openEntryEdit(page)
      await chooseIn(dialog(page).getByTestId(/settlement$/), 'autopay')
      const button = named(dialog(page), 'Update recurring entry')
      return { button, ...(await typed(dialog(page).locator('[data-field="name"]'), 'Water')) }
    },
  },
  {
    name: 'add wishlist item',
    method: 'POST',
    path: /\/wishlist\/$/,
    open: async (page) => {
      await openPage(page, '/allocations?tab=wishlist', 'Plans')
      const open = () => named(page, 'Add wishlist item').click()
      await open()
      await dialog(page).locator('input[type="number"], input[inputmode="decimal"]').first().fill('900')
      const button = () => named(dialog(page), 'Add')
      return { button: button(), ...(await typed(dialog(page).locator('input[type="text"]').first(), 'Camera')), reopen: reopening(page, open, button) }
    },
  },
  {
    name: 'edit wishlist item',
    method: 'PUT',
    path: /\/wishlist\/\d+$/,
    open: async (page) => {
      await openPage(page, '/allocations?tab=wishlist', 'Plans')
      const open = async () => {
        await wishRows(page).getByTestId('wishlist-name').first().click()
        await named(page.getByTestId('wishlist-details'), 'Edit').click()
      }
      await open()
      const button = () => named(dialog(page), 'Update')
      return { button: button(), ...(await typed(dialog(page).locator('input[type="text"]').first(), 'Work laptop')), reopen: reopening(page, open, button) }
    },
  },
  {
    name: 'mark a wishlist item purchased',
    method: 'PUT',
    path: /\/wishlist\/\d+$/,
    open: async (page) => {
      await openPage(page, '/allocations?tab=wishlist', 'Plans')
      const open = () => wishRows(page).getByTestId('wishlist-name').first().click()
      await open()
      return { button: page.getByTestId('wishlist-details-actions').locator('.button-primary') }
    },
  },
  {
    name: 'add tag',
    method: 'POST',
    path: /\/tags\/$/,
    open: async (page) => {
      await openPage(page, '/settings', 'Settings')
      const open = () => named(page, 'Add tag').click()
      await open()
      const button = () => named(dialog(page), 'Create')
      return { button: button(), ...(await typed(dialog(page).locator('input[type="text"]').first(), 'Boracay')), reopen: reopening(page, open, button) }
    },
  },
  {
    name: 'edit tag',
    method: 'PUT',
    path: /\/tags\/42$/,
    open: async (page) => {
      await openPage(page, '/settings', 'Settings')
      const open = () => pickOnRow(page, 'tag Japan trip', 'Edit')
      await open()
      const button = () => named(dialog(page), 'Update')
      return { button: button(), ...(await typed(dialog(page).locator('input[type="text"]').first(), 'Japan in autumn')), reopen: reopening(page, open, button) }
    },
  },
  {
    name: 'add category',
    method: 'POST',
    path: /\/categories\/$/,
    open: async (page) => {
      await openPage(page, '/settings', 'Settings')
      const open = () => named(page, 'Add category').click()
      await open()
      await chooseIn(fieldsIn(dialog(page)), 'income')
      const button = () => named(dialog(page), 'Create')
      return {
        button: button(),
        ...(await typed(dialog(page).locator('input[type="text"]').first(), 'Side work')),
        picked: () => expectValue(fieldsIn(dialog(page)), 'income'),
        reopen: reopening(page, open, button),
      }
    },
  },
  {
    name: 'edit category',
    method: 'PUT',
    path: /\/categories\/\d+$/,
    open: async (page) => {
      await openPage(page, '/settings', 'Settings')
      const open = () => pickOnRow(page, FIRST_CATEGORY, 'Edit')
      await open()
      const button = () => named(dialog(page), 'Update')
      return { button: button(), ...(await typed(dialog(page).locator('input[type="text"]').first(), 'Meals')), reopen: reopening(page, open, button) }
    },
  },
  {
    name: 'look up a person for an account',
    method: 'GET',
    path: /\/users\/lookup$/,
    words: 'Looking…',
    open: async (page) => {
      await openShare(page)
      const button = () => named(dialog(page), 'Look up')
      const field = await typed(dialog(page).locator('input[type="email"]'), 'lia@example.com')
      return { button: button(), ...field }
    },
  },
  {
    name: 'look up a person for the Household',
    method: 'GET',
    path: /\/users\/lookup$/,
    words: 'Looking…',
    open: async (page) => {
      await openHousehold(page)
      const section = page.getByTestId('household-shares')
      return { button: named(section, 'Look up'), ...(await typed(section.locator('input[type="email"]'), 'lia@example.com')) }
    },
  },
  {
    name: 'share an account',
    method: 'POST',
    path: /\/accounts\/\d+\/shares$/,
    words: 'Sharing...',
    open: async (page) => {
      await openShare(page)
      await dialog(page).locator('input[type="email"]').fill('lia@example.com')
      await named(dialog(page), 'Look up').click()
      await chooseIn(dialog(page).getByTestId('share-role'), 'editor')
      const button = named(dialog(page), 'Share with Lia M.')
      return { button, picked: () => expectValue(dialog(page).getByTestId('share-role'), 'editor') }
    },
  },
  {
    name: 'share the Household',
    method: 'POST',
    path: /\/tags\/household\/shares$/,
    words: 'Sharing...',
    open: async (page) => {
      await openHousehold(page)
      const section = page.getByTestId('household-shares')
      await section.locator('input[type="email"]').fill('lia@example.com')
      await named(section, 'Look up').click()
      const button = named(section, 'Share Household with Lia M.')
      await expect(button).toBeVisible()
      return { button }
    },
  },
  {
    name: 'archive a tag',
    method: 'POST',
    path: /\/tags\/61\/archive$/,
    choice: 'Archive now',
    open: async (page) => {
      await openPage(page, '/settings', 'Settings', withTripTags)
      await mockApi(page, [apiRoute('POST', `/tags/${TRIP.id}/archive`, TRIP)])
      return { button: moreButton(page, `tag ${TRIP.name}`) }
    },
  },
  {
    name: 'unarchive a tag',
    method: 'POST',
    path: /\/tags\/62\/unarchive$/,
    choice: 'Unarchive',
    open: async (page) => {
      await openPage(page, '/settings', 'Settings', withTripTags)
      await mockApi(page, [apiRoute('POST', `/tags/${OLD_TRIP.id}/unarchive`, OLD_TRIP)])
      await page.getByTestId('tags-archived-toggle').click()
      return { button: moreButton(page, `tag ${OLD_TRIP.name}`) }
    },
  },
  {
    name: 'export JSON',
    method: 'GET',
    path: /\/data\/export\.json$/,
    open: async (page) => {
      await openPage(page, '/settings', 'Settings')
      return { button: named(page, 'JSON') }
    },
  },
  {
    name: 'export CSV',
    method: 'GET',
    path: /\/data\/export\.csv$/,
    open: async (page) => {
      await openPage(page, '/settings', 'Settings')
      return { button: named(page, 'CSV (ZIP)') }
    },
  },
]

async function openShare(page: Page): Promise<void> {
  await openPage(page, '/accounts', 'Accounts')
  await openFromList(page, 'BPI Payroll')
  await chooseAction(page, 'Share account')
}

async function openHousehold(page: Page): Promise<void> {
  await openPage(page, '/settings', 'Settings')
  await mockApi(page, [apiRoute('POST', '/tags/household/shares', { id: 1, user_id: 3, display_name: 'Lia M.', created_at: '2026-03-12T09:00:00Z' }, 201)])
}

/** A cash bill's edit form. Returns what opens it again. */
async function openEntryEdit(page: Page): Promise<() => Promise<void>> {
  await openPage(page, '/allocations', 'Plans')
  const bill = household.entries.find((e) => e.view === 'full' && e.name === 'Maynilad water')!
  await mockApi(page, [
    apiRoute('PUT', `/budget-entries/${bill.id}`, bill),
    apiRoute('GET', `/budget-entries/${bill.id}/auto-post-preview`, { block: null, due_count: 0, due: [] }),
    apiRoute('POST', `/budget-entries/${bill.id}/auto-post`, bill),
  ])
  const open = () => editEntry(page, 'Maynilad water')
  await open()
  return open
}
