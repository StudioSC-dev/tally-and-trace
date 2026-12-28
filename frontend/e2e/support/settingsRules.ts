// STU-1003: Settings' dialogs, menus and actions, listed by name for the five rules.
import type { Page } from '@playwright/test'
import type { HouseholdShares } from '@tally-trace/shared'
import { chooseAccount } from './accountSelect'
import { avatarButton } from './avatarMenu'
import { openPage } from './dialogs'
import { household } from './fixtures/household'
import { apiRoute, mockApi } from './mockApi'
import type { ActionRule, DialogRule, RuleCase } from './pageRules'
import { SAVE_ACTIONS, TRIP, OLD_TRIP } from './saveActions'
import { FIELD } from './select'
import { menuChoice, pickOnRow } from './settingsMenus'

const named = (page: Page, name: string) => page.getByRole('button', { name, exact: true })

/** Settings with a Household shared with one person, so that share can be taken back. */
async function open(page: Page): Promise<void> {
  await openPage(page, '/settings', 'Settings', { ...household, tags: [...household.tags, TRIP, OLD_TRIP] })
  await mockApi(page, [
    apiRoute<HouseholdShares>('GET', '/tags/household/shares', { tag_id: 1, shares: [{ id: 601, tag_id: 1, user_id: 2, display_name: 'Jun R.', created_at: null }] }),
  ])
  await page.reload()
  await page.getByTestId('household-share-remove').waitFor()
}

const panel = (page: Page) => page.getByRole('dialog').last()
const escape = (page: Page) => page.keyboard.press('Escape')
const cancel = (page: Page) => named(page, 'Cancel').click()

const form = (name: string, show: (page: Page) => Promise<void>, main: string): DialogRule => ({
  name,
  open,
  show,
  panel,
  close: cancel,
  form: {
    last: (page) => panel(page).locator(`form :is(input, ${FIELD}, textarea, .seg)`).last(),
    main: (page) => panel(page).getByRole('button', { name: main, exact: true }),
  },
})

const question = (name: string, show: (page: Page) => Promise<void>): DialogRule => ({
  name,
  open,
  show,
  panel: (page) => page.getByTestId('confirm-dialog'),
  close: (page) => page.getByTestId('confirm-dialog-cancel').click(),
})

const FIRST_CATEGORY = household.categories[0].name
const editCategory = (page: Page) => pickOnRow(page, FIRST_CATEGORY, 'Edit')
const deleteCategory = (page: Page) => pickOnRow(page, FIRST_CATEGORY, 'Delete')
const deleteTag = (page: Page) => pickOnRow(page, 'tag Japan trip', 'Delete')
const removeShare = (page: Page) => page.getByTestId('household-share-remove').click()

const asked = (name: string, path: RegExp, show: (page: Page) => Promise<void>): ActionRule => ({
  name,
  method: 'DELETE',
  path,
  open: async (page) => {
    await open(page)
    await show(page)
    return page.getByTestId('confirm-dialog-confirm')
  },
})

/** The saves of `SAVE_ACTIONS` that are on this page. */
const saves: ActionRule[] = [
  'add tag',
  'edit tag',
  'add category',
  'edit category',
  'look up a person for the Household',
  'share the Household',
  'archive a tag',
  'unarchive a tag',
  'export JSON',
  'export CSV',
].map((name) => {
  const action = SAVE_ACTIONS.find((a) => a.name === name)!
  const rule: ActionRule = { name, method: action.method, path: action.path, open: async (page) => (await action.open(page)).button }
  if (!action.choice) return rule
  const choice = action.choice
  return { ...rule, press: async (page) => { await page.locator('[data-under-rule]').click(); await menuChoice(page, choice).click() }, open: async (page) => { const { button } = await action.open(page); await button.evaluate((element) => element.setAttribute('data-under-rule', '')); return page.locator('[data-under-rule]') } }
})

export const SETTINGS_RULES: RuleCase = {
  name: 'settings',
  open,
  dialogs: [
    form('add category', (page) => named(page, 'Add category').click(), 'Create'),
    form('edit category', editCategory, 'Update'),
    form('add tag', (page) => named(page, 'Add tag').click(), 'Create'),
    form('edit tag', (page) => pickOnRow(page, 'tag Japan trip', 'Edit'), 'Update'),
    question('delete category', deleteCategory),
    question('delete tag', deleteTag),
    question('remove a Household share', removeShare),
    { name: 'main account sheet', open, show: (page) => page.getByTestId('main-account').click(), panel, close: escape, touchOnly: true },
  ],
  menus: [
    { name: 'User menu', button: avatarButton },
    // Each category and tag row on the page has its own More menu (STU-1032): an archived tag is shown only when asked for.
    ...[...household.categories.map(({ name }) => name), ...[...household.tags, TRIP].map(({ name }) => `tag ${name}`)].map((row) => ({ name: `More for ${row}`, button: (page: Page) => named(page, `More for ${row}`) })),
  ],
  actions: [
    ...saves,
    asked('delete a category', /\/categories\/\d+$/, deleteCategory),
    asked('delete a tag', /\/tags\/42$/, deleteTag),
    asked('remove a Household share', /\/tags\/household\/shares\/601$/, removeShare),
    {
      name: 'choose the main account',
      method: 'PUT',
      path: /\/auth\/me$/,
      open: async (page) => {
        await open(page)
        return page.getByTestId('main-account')
      },
      press: (page) => chooseAccount(page.locator('body'), 'main-account', 'BPI Payroll'),
    },
  ],
}
