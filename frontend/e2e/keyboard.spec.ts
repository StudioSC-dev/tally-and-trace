// STU-989: the shared controls answer the keyboard and the pointer the way they did before they came from React Aria.
// The API is faked in the browser with the shared household fixture; there is no backend.
import fs from 'node:fs'
import { fileURLToPath } from 'node:url'
import { expect, test } from '@playwright/test'
import type { Locator, Page } from '@playwright/test'
import type { DescriptionSuggestion } from '@tally-trace/shared'
import { accountTrigger, chooseAccount, openAccountList } from './support/accountSelect'
import { addButton, endMoves } from './support/add'
import { actionsButton, chooseAction, openFromList } from './support/accountPage'
import { DIALOGS, RIDE_ID, openCase, openPage, panelOf, pressOutside } from './support/dialogs'
import type { DialogCase } from './support/dialogs'
import { household, householdCreateRoutes, householdDialogRoutes, householdSaveRoutes, householdViewRoutes, mockHousehold } from './support/fixtures/household'
import { apiRoute, mockApi } from './support/mockApi'
import type { ApiMock, ApiRoute } from './support/mockApi'
import { pressAt } from './support/press'
import { shot } from './support/shot'
import { expandDue, onPhone } from './support/transactions'
import { trackOf } from './support/switch'
import { avatarButton } from './support/avatarMenu'
import { EDIT_TITLE, descriptionBox, openMore } from './support/entryForm'
import { asked, discard, keepEditing } from './support/unsaved'
import { menuChoice } from './support/settingsMenus'

/** How long a page may take to first render. */
const READY_MS = 15_000

test.use({ locale: 'en-US', timezoneId: 'Asia/Manila' })

/** Opens a page signed in as the household's user, once its heading is up and its data has settled. */
async function open(page: Page, route: string, heading: string, extra: ApiRoute[] = []): Promise<ApiMock> {
  const api = await mockHousehold(page, household)
  await mockApi(page, [...householdCreateRoutes(household), ...householdDialogRoutes(household), ...householdSaveRoutes(household), ...extra])
  await page.goto(route)
  await expect(page.getByRole('heading', { level: 1, name: heading })).toBeVisible({ timeout: READY_MS })
  await page.waitForLoadState('networkidle')
  return api
}

const categoryField = (form: Locator): Locator => form.locator('[data-field="category_id"]')

async function openForm(page: Page): Promise<{ api: ApiMock; form: Locator }> {
  const api = await open(page, '/transactions', 'Activity')
  await addButton(page).click()
  const form = page.locator('.modal-backdrop form')
  await expect(form).toBeVisible()
  await descriptionBox(form).fill('Laptop stand')
  await chooseAccount(form, 'account_id', 'HSBC Red Mastercard')
  // The field starts folded to one line, on Uncategorized; choosing a category folds it again.
  await reopenPicker(form)
  await categoryField(form).locator('[data-picker-option]').filter({ hasText: 'Dining out' }).first().click()
  await expect(categoryField(form)).toHaveAttribute('data-picker', 'line')
  return { api, form }
}

/** Opens the folded category field again. */
async function reopenPicker(form: Locator): Promise<void> {
  await categoryField(form).locator('[data-picker-change]').click()
  await expect(categoryField(form)).not.toHaveAttribute('data-picker', 'line')
}

// ─── AC1: a library button's press still reaches the two outside-press listeners ────────────────

test.describe('outside press on a button closes the picker and the tooltip', () => {
  test('outside press on a button closes the picker and the tooltip: the picker, and the form stays', async ({ page }) => {
    const { form } = await openForm(page)
    await openMore(form)
    await form.getByTestId('installment-toggle').check()
    await form.getByRole('textbox', { name: 'Purchase total' }).fill('12000')
    await form.getByTestId('installment-months-3').click()
    const change = form.getByTestId('installment-change')
    await expect(change).toBeVisible()
    await reopenPicker(form)
    await change.click()
    // The press closed the picker, and the button did its own job: the month choices are open again.
    await expect(categoryField(form)).toHaveAttribute('data-picker', 'line')
    await expect(form.getByTestId('installment-months-3')).toBeVisible()
    await shot(page, 'outside-press-picker', { fullPage: false })
  })

  test('outside press on a button closes the picker and the tooltip: a save is sent once', async ({ page }) => {
    const { api, form } = await openForm(page)
    await form.locator('input[type="number"][placeholder="0.00"]').first().fill('120')
    await reopenPicker(form)
    await form.getByRole('button', { name: 'Save', exact: true }).click()
    await expect(form).toHaveCount(0)
    await expect.poll(() => api.count('POST', '/transactions/'), { message: 'transactions saved' }).toBe(1)
    await page.waitForLoadState('networkidle')
    expect(api.count('POST', '/transactions/'), 'transactions saved once the page settles').toBe(1)
  })

  test.describe('on a touch screen', () => {
    test.use({ hasTouch: true })

    /** Forecast with a day chosen by a tap (STU-991), and the periods it asks for from then on. */
    async function openDay(page: Page): Promise<{ guide: Locator; days: Locator; asked: string[] }> {
      await open(page, '/forecast', 'Forecast')
      const guide = page.locator('.chart-guide')
      await expect(page.locator('.chart-line path')).toBeAttached()
      await page.getByTestId('forecast-chart').tap()
      await expect(guide).toHaveCount(2)
      const days = page.getByRole('button', { name: '30 days', exact: true })
      await expect(days).toHaveAttribute('aria-pressed', 'false')
      const asked: string[] = []
      page.on('request', (r) => {
        if (r.url().includes('/forecast/timeline')) asked.push(new URL(r.url()).searchParams.get('horizon') ?? '')
      })
      return { guide, days, asked }
    }

    test('outside press on a button closes the picker and the tooltip: one touch clears the day read in the chart and acts once', async ({ page }) => {
      const { guide, days, asked } = await openDay(page)
      await days.evaluate((el) => {
        const seen: string[] = []
        Object.assign(window, { __seen: seen })
        for (const type of ['pointerdown', 'pointerup', 'click']) document.addEventListener(type, (e) => el.contains(e.target as Node) && seen.push(`${type} ${(e as PointerEvent).pointerType}`), true)
      })
      await days.tap()
      await expect(guide).toHaveCount(0)
      await expect(days).toHaveAttribute('aria-pressed', 'true')
      await page.waitForLoadState('networkidle')
      expect(await page.evaluate(() => (window as unknown as { __seen: string[] }).__seen), 'one whole touch').toEqual(['pointerdown touch', 'pointerup touch', 'click touch'])
      expect(asked, 'forecasts asked for').toEqual(['30d'])
    })

    test('outside press on a button closes the picker and the tooltip: a touch that is cancelled leaves the day read in the chart and does nothing else', async ({ page }) => {
      const { guide, days, asked } = await openDay(page)
      // Nothing floats over the page, so a touch elsewhere has nothing to close.
      await days.dispatchEvent('pointerdown', { pointerId: 7, pointerType: 'touch', isPrimary: true, button: 0, buttons: 1 })
      await days.dispatchEvent('pointercancel', { pointerId: 7, pointerType: 'touch', isPrimary: true })
      await page.waitForLoadState('networkidle')
      await expect(days).toHaveAttribute('aria-pressed', 'false')
      expect(asked, 'forecasts asked for').toEqual([])
      await expect(guide).toHaveCount(2)
    })
  })
})

// ─── AC2: the user menu ─────────────────────────────────────────────────────────────────────────

const { user } = household
const menuButton = (page: Page): Locator => avatarButton(page).and(page.getByRole('button', { name: new RegExp(`^${user.first_name[0]}${user.last_name[0]}`) }))
const menuItem = (page: Page, name: string): Locator => page.getByRole('menuitem', { name, exact: true })
/** Opens the user menu with the keyboard, which starts on its first item. */
async function openMenuByKey(page: Page, key: 'Enter' | 'Space' | 'ArrowDown'): Promise<void> {
  await menuButton(page).focus()
  await page.keyboard.press(key)
  await expect(menuItem(page, 'Settings'), `${key} opens it on the first item`).toBeFocused()
}

test('user menu', async ({ page }) => {
  await open(page, '/', 'Home')
  for (const key of ['Enter', 'Space', 'ArrowDown'] as const) {
    await openMenuByKey(page, key)
    await page.keyboard.press('Escape')
    await expect(page.getByRole('menu')).toHaveCount(0)
    await expect(menuButton(page), 'Escape puts focus back').toBeFocused()
  }
  await openMenuByKey(page, 'Enter')
  await page.keyboard.press('ArrowDown')
  await expect(menuItem(page, 'Dark theme')).toBeFocused()
  await page.keyboard.press('ArrowDown')
  await expect(menuItem(page, 'Sign out')).toBeFocused()
  await page.keyboard.press('ArrowUp')
  await page.keyboard.press('ArrowUp')
  await expect(menuItem(page, 'Settings')).toBeFocused()
  await page.keyboard.press('End')
  await expect(menuItem(page, 'Sign out')).toBeFocused()
  await page.keyboard.press('Home')
  await expect(menuItem(page, 'Settings')).toBeFocused()
  await shot(page, 'user-menu')
  await page.keyboard.press('Escape')
  await expect(page.getByRole('menu')).toHaveCount(0)
  // The pointer opens it too, and a press outside closes it and stays on the page.
  await menuButton(page).click()
  await expect(menuItem(page, 'Settings')).toBeVisible()
  await page.mouse.click(20, 500)
  await expect(page.getByRole('menu')).toHaveCount(0)
  expect(new URL(page.url()).pathname).toBe('/')
  await expect(page.locator('html'), 'the page scrolls again').not.toHaveCSS('overflow-y', 'hidden')
})

test('a menu shows at once', async ({ page }) => {
  await openPage(page, '/', 'Home')
  await page.waitForLoadState('networkidle')
  // On a touch screen the library waits for two frames, and none comes here.
  await page.evaluate(() => {
    window.requestAnimationFrame = () => 0
  })
  const box = (await menuButton(page).boundingBox())!
  await pressAt(page, onPhone(page) ? 'finger' : 'mouse', { x: box.x + box.width / 2, y: box.y + box.height / 2 })
  const item = menuItem(page, 'Settings')
  await expect(item).toHaveCount(1)
  const seen = await item.evaluate((el) => {
    const at = el.getBoundingClientRect()
    return { there: el.contains(document.elementFromPoint(at.x + at.width / 2, at.y + at.height / 2)), opacity: getComputedStyle(el.closest('[data-testid="menu-panel"]')!).opacity }
  })
  expect(seen).toEqual({ there: true, opacity: '1' })
})

test('user menu keeps Settings and sign-out', async ({ page }) => {
  // One save that never gets its answer, so it is still waiting when the user signs out.
  const { form } = await openForm(page)
  await mockApi(page, [apiRoute('POST', '/auth/logout', {})])
  await page.route('**/api/v1/transactions/', (route) => (route.request().method() === 'POST' ? undefined : route.fallback()))
  await form.getByPlaceholder('0.00').first().fill('250')
  await form.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(form).toHaveCount(0)

  await menuButton(page).click()
  const panel = page.getByTestId('menu-panel')
  for (const text of [`${user.first_name} ${user.last_name}`, user.email, `Default ${user.default_currency}`]) await expect(panel.getByText(text, { exact: true })).toBeVisible()
  await expect(panel.getByRole('menuitem')).toHaveText(['Settings', 'Dark theme', 'Sign out'])
  await expect(menuItem(page, 'Settings')).toHaveAttribute('href', '/settings')
  await page.evaluate(() => Object.assign(window, { __sameDocument: true }))
  await menuItem(page, 'Settings').click()
  await expect(page.getByRole('heading', { level: 1, name: 'Settings' })).toBeVisible({ timeout: READY_MS })
  await expect(page.getByRole('menu')).toHaveCount(0)
  expect(await page.evaluate(() => '__sameDocument' in window), 'Settings opens without loading the page again').toBe(true)

  // Sign out asks about the waiting save. Cancel stays signed in.
  const question = page.getByRole('alertdialog', { name: 'Sign out with unsaved changes?' })
  await openMenuByKey(page, 'Enter')
  await page.keyboard.press('End')
  await page.keyboard.press('Enter')
  await expect(question).toContainText('One save is not confirmed yet.')
  await expect(page.getByRole('menu')).toHaveCount(0)
  await expect(question.getByRole('button', { name: 'Cancel', exact: true })).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(question).toHaveCount(0)
  await expect(menuButton(page), 'the question gives focus back to the menu button').toBeFocused()
  await expect(page.getByRole('heading', { level: 1, name: 'Settings' })).toBeVisible()
  // Accepting signs out.
  await menuButton(page).click()
  await menuItem(page, 'Sign out').click()
  await question.getByRole('button', { name: 'Sign out', exact: true }).click()
  await expect(page).toHaveURL(/\/login$/)
})

test('user menu closes when the page changes', async ({ page }) => {
  await open(page, '/transactions', 'Activity')
  await page.locator('nav').getByRole('link', { name: 'Home', exact: true }).filter({ visible: true }).click()
  await expect(page.getByRole('heading', { level: 1, name: 'Home' })).toBeVisible({ timeout: READY_MS })
  await page.waitForLoadState('networkidle')
  await openMenuByKey(page, 'Enter')
  await page.goBack()
  await expect(page.getByRole('heading', { level: 1, name: 'Activity' })).toBeVisible({ timeout: READY_MS })
  await expect(page.getByRole('menu')).toHaveCount(0)
  await expect(page.locator('[inert]')).toHaveCount(0)
  // The page can be focused and scrolled.
  const add = addButton(page)
  await add.focus()
  await expect(add).toBeFocused()
  await page.evaluate(() => window.scrollTo(0, 0))
  await page.mouse.move(200, 400)
  await page.mouse.wheel(0, 300)
  await expect.poll(() => page.evaluate(() => window.scrollY), { message: 'the page scrolls' }).toBeGreaterThan(0)
  // The menu opens again.
  await openMenuByKey(page, 'Enter')
})

test('user menu closes when only the query changes', async ({ page }) => {
  await open(page, '/transactions', 'Activity')
  await page.getByTestId('view-scheduled').click()
  await expect(page).toHaveURL(/\/transactions\?view=scheduled$/)
  await expect(page.getByTestId('scheduled-view')).toBeVisible()
  await page.waitForLoadState('networkidle')
  await openMenuByKey(page, 'Enter')
  await page.goBack()
  await expect(page).toHaveURL(/\/transactions$/)
  await expect(page.getByTestId('scheduled-view')).toHaveCount(0)
  await expect(page.getByRole('menu')).toHaveCount(0)
  await expect(page.locator('[inert]')).toHaveCount(0)
  const add = addButton(page)
  await add.focus()
  await expect(add).toBeFocused()
})

// ─── AC2: tabs ──────────────────────────────────────────────────────────────────────────────────

/** Presses `key` on the focused tab, then checks that `to` alone is chosen and focused, and that its panel shows. */
async function moveTab(page: Page, key: string, tabs: Locator, to: number, panel: Locator): Promise<void> {
  await page.keyboard.press(key)
  await expect(tabs.nth(to), `${key} focuses tab ${to + 1}`).toBeFocused()
  await expect(tabs.nth(to)).toHaveAttribute('aria-selected', 'true')
  await expect(tabs.and(page.locator('[aria-selected="true"]')), 'one tab is chosen').toHaveCount(1)
  await expect(tabs.and(page.locator('[tabindex="0"]')), 'one tab is a Tab stop').toHaveCount(1)
  await expect(panel, `${key} shows the panel of tab ${to + 1}`).toBeVisible()
}

test('Household tabs', async ({ page }) => {
  await open(page, '/accounts/household', 'Accounts', householdViewRoutes(household))
  const tabs = page.getByRole('tablist').getByRole('tab')
  const panels = ['household-dashboard', 'household-transactions', 'household-upcoming-tab', 'household-monthly'].map((id) => page.getByTestId(id))
  await expect(tabs).toHaveCount(panels.length)
  await expect(panels[0]).toBeVisible()
  await tabs.nth(0).focus()
  await moveTab(page, 'ArrowRight', tabs, 1, panels[1])
  await expect(page).toHaveURL(/tab=transactions/)
  await moveTab(page, 'ArrowLeft', tabs, 0, panels[0])
  await moveTab(page, 'End', tabs, 3, panels[3])
  await moveTab(page, 'ArrowRight', tabs, 0, panels[0])
  await moveTab(page, 'ArrowLeft', tabs, 3, panels[3])
  await moveTab(page, 'Home', tabs, 0, panels[0])
  // A press still picks one.
  await tabs.nth(2).click()
  await expect(panels[2]).toBeVisible()
  await expect(tabs.nth(2)).toHaveAttribute('aria-selected', 'true')
  await shot(page, 'household-tabs')
})

test('due tabs', async ({ page }) => {
  test.skip(onPhone(page), 'a phone has a picker')
  await open(page, '/allocations?tab=recurring', 'Plans')
  await expandDue(page)
  const list = page.getByTestId('due-tabs')
  const tabs = list.getByRole('tab')
  await expect(tabs).toHaveCount(5)
  // Each tab names its panel, and each panel names its tab.
  const panelOf = async (n: number): Promise<Locator> => page.locator(`[id="${await tabs.nth(n).getAttribute('aria-controls')}"][role="tabpanel"]`)
  const panels = await Promise.all([0, 1, 2, 3, 4].map(panelOf))
  await expect(panels[0]).toHaveAttribute('aria-labelledby', (await tabs.nth(0).getAttribute('id')) ?? 'no id')
  await expect(panels[0]).toBeVisible()
  await tabs.nth(0).focus()
  await moveTab(page, 'ArrowRight', tabs, 1, panels[1])
  await expect(panels[0]).toBeHidden()
  await moveTab(page, 'End', tabs, 4, panels[4])
  // The strip scrolls sideways on a narrow screen, so the tab reached is on screen.
  await expect(tabs.nth(4)).toBeInViewport({ ratio: 0.99 })
  await moveTab(page, 'ArrowRight', tabs, 0, panels[0])
  await moveTab(page, 'ArrowLeft', tabs, 4, panels[4])
  await moveTab(page, 'Home', tabs, 0, panels[0])
  await expect(tabs.nth(0)).toBeInViewport({ ratio: 0.99 })
  // The count badges stay beside the labels.
  await expect(page.getByTestId('due-tab-due').locator('.badge')).toHaveText(/^\d+$/)
  await shot(page, 'due-tabs')
})

// ─── AC2: segments and switches ─────────────────────────────────────────────────────────────────

test('segments and switches: Space and Enter choose a segment', async ({ page }) => {
  await open(page, '/forecast', 'Forecast')
  const group = page.getByRole('group', { name: 'Days ahead' })
  const days = (n: number): Locator => group.getByRole('button', { name: `${n} days`, exact: true })
  await expect(days(60)).toHaveAttribute('aria-pressed', 'true')
  await days(60).focus()
  // Every segment is its own Tab stop, as before.
  await page.keyboard.press('Tab')
  await expect(days(90)).toBeFocused()
  await page.keyboard.press('Space')
  await expect(days(90)).toHaveAttribute('aria-pressed', 'true')
  await expect(days(60)).toHaveAttribute('aria-pressed', 'false')
  await page.keyboard.press('Shift+Tab')
  await page.keyboard.press('Shift+Tab')
  await expect(days(30)).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(days(30)).toHaveAttribute('aria-pressed', 'true')
  await expect(days(90)).toHaveAttribute('aria-pressed', 'false')
  // Pressing the chosen one again keeps it chosen.
  await page.keyboard.press('Enter')
  await expect(days(30)).toHaveAttribute('aria-pressed', 'true')
  await expect(days(30)).toBeFocused()
})

test('segments and switches: a key on a picker row moves in it or closes it', async ({ page }) => {
  const { form } = await openForm(page)
  await reopenPicker(form)
  const rows = categoryField(form).locator('[data-picker-option]')
  await categoryField(form).locator('[data-picker-search]').focus()
  await page.keyboard.press('ArrowDown')
  await expect(rows.nth(0)).toBeFocused()
  await page.keyboard.press('ArrowDown')
  await expect(rows.nth(1)).toBeFocused()
  // Escape on a row still reaches the field around it, which closes and leaves the form open.
  await page.keyboard.press('Escape')
  await expect(categoryField(form)).toHaveAttribute('data-picker', 'line')
  await expect(categoryField(form).locator('[data-picker-change]')).toBeFocused()
  await expect(form).toBeVisible()
})

/** Moves with `key` from its neighbour `from` onto `control`, checks its focus ring, then turns it with Space and presses Enter on it. */
async function spaceTurnsEnterLeaves(page: Page, from: Locator, key: 'Tab' | 'Shift+Tab', control: Locator, on: boolean): Promise<void> {
  const track = trackOf(control)
  await from.focus()
  await page.keyboard.press(key)
  await expect(control).toBeFocused()
  await expect(track, 'the track shows the keyboard focus').toHaveCSS('outline-style', 'solid')
  await expect(control).toBeChecked({ checked: on })
  await page.keyboard.press('Space')
  await expect(control).toBeChecked({ checked: !on })
  await page.keyboard.press('Enter')
  await expect(control, 'Enter leaves it as it is').toBeChecked({ checked: !on })
  await expect(control).toBeFocused()
}

test('segments and switches: Space turns the account status and Enter leaves it', async ({ page }) => {
  const api = await open(page, '/accounts', 'Accounts')
  await page.getByRole('button', { name: 'Add account', exact: true }).click()
  const form = page.locator('.modal-backdrop form')
  await form.getByPlaceholder('Enter account name').fill('Maya savings')
  const control = form.getByRole('switch', { name: 'Account active' })
  await spaceTurnsEnterLeaves(page, form.getByRole('button', { name: 'Create account', exact: true }), 'Shift+Tab', control, true)
  await expect(form.getByTestId('account-status-label')).toHaveText('Inactive')
  await expect(form, 'Enter on the switch does not send the form').toBeVisible()
  expect(api.bodies('POST', '/accounts/')).toEqual([])
})

test('segments and switches: Space turns carry over and Enter leaves it', async ({ page }) => {
  const api = await open(page, '/allocations?tab=budgets', 'Plans')
  await page.getByRole('button', { name: 'Add budget', exact: true }).click()
  const form = page.locator('.modal-backdrop form')
  const control = form.getByRole('switch', { name: 'Carry over to next period' })
  const limit = form.locator('[data-field="target_amount"]')
  // With no limit it is disabled, and a press does nothing.
  await expect(control).toBeDisabled()
  await endMoves(page)
  await form.getByTestId('carry-over-switch').click({ force: true })
  await expect(control).not.toBeChecked()
  await limit.fill('3000')
  await spaceTurnsEnterLeaves(page, limit, 'Tab', control, false)
  await expect(form).toBeVisible()
  expect(api.bodies('POST', '/allocations/')).toEqual([])
  // A press on the track turns it as well.
  await form.getByTestId('carry-over-switch').click()
  await expect(control).not.toBeChecked()
})

// ─── AC6 to AC9: the shared dialog ──────────────────────────────────────────────────────────────

const dialogCase = (name: string): DialogCase => {
  const found = DIALOGS.find((d) => d.name === name)
  if (!found) throw new Error(`no pop-up named ${name}`)
  return found
}

/** Nothing is switched off and the page scrolls. */
async function pageIsFree(page: Page): Promise<void> {
  await expect(page.locator('[inert]'), 'nothing is switched off').toHaveCount(0)
  await expect(page.locator('html'), 'the page can scroll').not.toHaveCSS('overflow-y', 'hidden')
}

const focusIsIn = (panel: Locator): Promise<boolean> => panel.evaluate((el) => el.contains(document.activeElement))
const returned = (page: Page, d: DialogCase): Locator => (d.returns ?? d.menu ?? d.opener)(page)

/** Presses Tab, or Shift and Tab, until the focus has gone all the way round, and says how many stops it made. */
async function goRound(page: Page, panel: Locator, key: 'Tab' | 'Shift+Tab'): Promise<number> {
  await page.keyboard.press(key)
  // One stop for each control: a date field takes several presses, one for each of its parts.
  await page.evaluate(() => Object.assign(window, { __stops: [document.activeElement] }))
  for (let presses = 1; presses <= 60; presses += 1) {
    expect(await focusIsIn(panel), `${key} ${presses} stays in`).toBe(true)
    await page.keyboard.press(key)
    const round = await page.evaluate(() => {
      const stops = (window as unknown as { __stops: (Element | null)[] }).__stops
      const now = document.activeElement
      if (now === stops[stops.length - 1]) return 0
      if (now === stops[0]) return stops.length
      stops.push(now)
      return 0
    })
    if (round > 0) return round
  }
  // A pop-up with one control keeps the focus on it.
  if (await page.evaluate(() => (window as unknown as { __stops: unknown[] }).__stops.length === 1)) return 1
  throw new Error(`${key} never came back round`)
}

const SRC = fileURLToPath(new URL('../src/', import.meta.url))
/** Every source file under `src`, tests left out, by its path there. */
const sourceFiles = (from = ''): string[] =>
  fs.readdirSync(`${SRC}${from}`, { withFileTypes: true }).flatMap((entry) => {
    const name = `${from}${entry.name}`
    if (entry.isDirectory()) return sourceFiles(`${name}/`)
    return /(?<!\.test)\.tsx?$/.test(name) ? [name] : []
  })

test('dialog: the list has every pop-up that uses the shared dialog', () => {
  // Each with whether it holds something that can be lost: `values` is that, or null (STU-998).
  const using = sourceFiles().flatMap((name) =>
    fs.readFileSync(`${SRC}${name}`, 'utf8').split(/<Dialog\s/).slice(1).map((props) => `${name.replace('components/', '')} ${/\bvalues=\{(\w+)/.exec(props)?.[1] === 'null' ? 'holds nothing' : 'holds something'}`),
  )
  // The review's edit step, while it loads or has failed, has its own test below.
  // Home's due details are the ones Plans opens (STU-997), so they are in the source once.
  const sources = DIALOGS.filter((d) => d.name !== 'due details, Home').map((d) => `${d.source} ${d.change ? 'holds something' : 'holds nothing'}`)
  expect(using.sort()).toEqual([...sources, 'EntryEditForm.tsx holds nothing'].sort())
})

for (const d of DIALOGS) {
  test(`dialog: ${d.name}`, async ({ page }) => {
    await d.ready(page)
    let panel = await openCase(page, d)
    await expect(page.locator(d.overlay)).toHaveCount(1)
    await expect(d.starts === 'panel' ? panel : d.starts(panel), 'focus goes in').toBeFocused()

    // Counted once everything is in: what arrives between the two rounds would make them differ.
    await d.loaded?.(panel)
    const forward = await goRound(page, panel, 'Tab')
    expect(await goRound(page, panel, 'Shift+Tab'), 'both ways make the same stops').toBe(forward)

    await pressOutside(page)
    if (d.outside) {
      await expect(panel, 'a press outside closes it').toHaveCount(0)
      await expect(returned(page, d), 'focus goes back').toBeFocused()
      if (d.returns) await d.ready(page)
      panel = await openCase(page, d)
    } else {
      await page.waitForTimeout(300)
      await expect(panel, 'a press outside leaves it open').toBeVisible()
    }

    const under = await page.locator('.modal-backdrop').count()
    await page.keyboard.press('Escape')
    await expect(panel, 'Escape closes it').toHaveCount(0)
    await expect(page.locator('.modal-backdrop'), 'and only it').toHaveCount(under - 1)
    await expect(returned(page, d), 'focus goes back').toBeFocused()
    // Opened from another pop-up, that one still keeps the page switched off.
    if (under === 1) await pageIsFree(page)
  })
}

/** Presses Escape, which asks first, and keeps what was changed. */
async function escapeAsks(page: Page, panel: Locator): Promise<void> {
  await page.keyboard.press('Escape')
  await asked(page)
  await page.keyboard.press('Escape')
  await expect(panel, 'Escape leaves it open').toBeVisible()
}

for (const d of DIALOGS) {
  const { form } = d
  if (!form) continue
  test(`dialog: ${d.name} keeps what was changed`, async ({ page }) => {
    await d.ready(page)

    await test.step('text typed', async () => {
      const panel = await openCase(page, d)
      await form.text(panel).pressSequentially('Pet')
      await escapeAsks(page, panel)
      await expect(form.text(panel)).toHaveValue('Pet')
      await expect(form.text(panel)).toBeFocused()
      // With focus on nothing as well.
      await page.evaluate(() => (document.activeElement as HTMLElement).blur())
      await escapeAsks(page, panel)
      // The entry form has no Cancel: its Close is always in view.
      await panel.getByRole('button', { name: /^(Cancel|Close)$/ }).last().click()
      await discard(page)
      await expect(panel, 'Cancel, or Close, closes it').toHaveCount(0)
      await expect(returned(page, d), 'focus goes back').toBeFocused()
    })

    await test.step('text changed back', async () => {
      const panel = await openCase(page, d)
      await form.text(panel).pressSequentially('Pet')
      await form.text(panel).fill('')
      await page.keyboard.press('Escape')
      await expect(panel, 'there is nothing to ask about').toHaveCount(0)
      await expect(returned(page, d), 'focus goes back').toBeFocused()
    })

    await test.step('a choice changed', async () => {
      const panel = await openCase(page, d)
      await form.choose(panel)
      await escapeAsks(page, panel)
      await form.chosen(panel)
      await pressOutside(page)
      if (d.outside) await asked(page)
      else {
        await page.waitForTimeout(300)
        await expect(panel, 'a press outside leaves it open').toBeVisible()
        await panel.getByRole('button', { name: /^Close/ }).first().click()
      }
      await discard(page)
      await expect(panel, 'a press outside, or Close, closes it').toHaveCount(0)
      await expect(returned(page, d), 'focus goes back').toBeFocused()
    })

    await test.step('opened again', async () => {
      const panel = await openCase(page, d)
      await expect(form.text(panel), 'it starts afresh').toHaveValue('')
      const { list } = form
      if (list) {
        // Opening a list without choosing changes nothing: one Escape for the list, one for the form.
        const options = await openAccountList(panel, list)
        await expect(options).toBeVisible()
        await page.keyboard.press('Escape')
        await expect(options).toHaveCount(0)
        await expect(panel, 'the list alone closes').toBeVisible()
        await expect(accountTrigger(panel, list)).toBeFocused()
      }
      await page.keyboard.press('Escape')
      await expect(panel, 'Escape closes it').toHaveCount(0)
      await expect(returned(page, d), 'focus goes back').toBeFocused()
      await pageIsFree(page)
    })
  })
}

test('dialog: a change made just before Escape is kept', async ({ page }) => {
  const d = dialogCase('transaction form')
  await d.ready(page)
  const panel = await openCase(page, d)
  const field = d.form?.text(panel)
  if (!field) throw new Error('not a form')
  // Both in one turn of the page, before any timer can run.
  await field.evaluate((el: HTMLInputElement) => {
    el.focus()
    document.execCommand('insertText', false, 'x')
    el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
  })
  await asked(page)
  await keepEditing(page)
  await expect(panel).toBeVisible()
  await expect(field).toHaveValue('x')
})

test('dialog: data that loads into an open form does not stop Escape', async ({ page }) => {
  const d = dialogCase('account form')
  await d.ready(page)
  let answer = (): void => undefined
  const held = new Promise<void>((resolve) => (answer = resolve))
  await page.route((url) => url.pathname === '/api/v1/tags/', async (route) => {
    await held
    await route.fallback()
  })
  await page.reload()
  await d.opener(page).click()
  const panel = panelOf(page, d)
  await expect(panel.getByPlaceholder('Enter account name')).toBeVisible()
  const tag = panel.getByRole('button', { name: 'Household', exact: true })
  await expect(tag, 'the tags are still loading').toHaveCount(0)
  await page.keyboard.press('Tab')
  answer()
  await expect(tag).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(panel, 'Escape closes it').toHaveCount(0)
  await expect(d.opener(page)).toBeFocused()
})

test('dialog: Escape in a suggestions list closes the list alone', async ({ page }) => {
  const d = dialogCase('transaction form')
  await d.ready(page)
  const ride = { description: 'Grab to Makati', transaction_type: 'debit', account_id: null, category_id: null, tag_ids: [], transfer_from_account_id: null, transfer_to_account_id: null } satisfies DescriptionSuggestion
  await mockApi(page, [apiRoute('GET', '/transactions/description-suggestions', { items: [ride] })])
  const panel = await openCase(page, d)
  const field = descriptionBox(panel)
  await field.pressSequentially('Gra')
  const list = page.getByRole('listbox')
  await expect(list).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(list).toHaveCount(0)
  await expect(panel).toBeVisible()
  await expect(field).toHaveValue('Gra')
  await expect(field).toBeFocused()
})

for (const [actions, edit, title, close] of [
  ['transaction actions', 'Edit transaction', EDIT_TITLE, 'Close'],
  ['allocation actions', 'Edit savings goal', 'Edit savings goal', 'Cancel'],
] as const) {
  test(`dialog: ${edit.toLowerCase()} opens over the page and gives focus back to the row`, async ({ page }) => {
    const d = dialogCase(actions)
    await d.ready(page)
    for (const how of ['Escape', close] as const) {
      const panel = await openCase(page, d)
      await panel.getByRole('button', { name: edit, exact: true }).click()
      const form = page.getByRole('dialog', { name: title, exact: true })
      await expect(form).toBeVisible()
      await expect(panel, 'the actions make way').toHaveCount(0)
      await expect(form.getByRole('button', { name: /^Close/ }).first(), 'focus goes in').toBeFocused()
      await page.waitForLoadState('networkidle')
      // Its starting values are not a change.
      if (how === 'Escape') await page.keyboard.press('Escape')
      else await form.getByRole('button', { name: how, exact: true }).click()
      await expect(form).toHaveCount(0)
      await expect(returned(page, d), `${how} gives focus back`).toBeFocused()
      await pageIsFree(page)
    }
  })
}

// AC10. A source check: what the browser tests can't see is a second copy of the same work.
test('migrated dialogs use the shared dialog', () => {
  const read = (file: string): string => fs.readFileSync(`${SRC}${file}`, 'utf8').replace(/\/\*[\s\S]*?\*\/|^\s*\/\/.*$/gm, '')
  const using = (pattern: RegExp): string[] => sourceFiles().filter((f) => pattern.test(read(f))).map((f) => f.replace('components/', '')).sort()
  // A question only names its role, and the page moves look for what is open, as `Select.tsx` looks for the window it stands in (STU-1031).
  // The account lists, the short lists (STU-999), category picker, suggestions, forecast chart and its table, and tour keep their own, and dragging a goal is cancelled by Escape.
  // `TransactionFormModal.tsx` names it, and Tab, only to let them through to the dialog while a save is under way (STU-1004).
  const lists = ['AccountMultiSelect.tsx', 'AccountSelect.tsx']
  expect(using(/['"]Escape['"]/), 'handle Escape').toEqual(['Dialog.tsx', 'GroupedPicker.tsx', 'Select.tsx', 'accountOverlay.ts', 'forecast/BalanceChart.tsx', 'forecast/ScheduledItems.tsx', 'hooks/useDragOrder.ts', 'onboarding/OnboardingFlow.tsx', 'transactions/DescriptionAutofillInput.tsx', 'transactions/TransactionFormModal.tsx'])
  // `windowMoves.ts` switches off only the picture that a closed entry form or sheet leaves (STU-1004, STU-998), and `accountMove.ts`
  // the picture of an account that opens or closes (STU-995). `UsualWindow.tsx` switches off its own choices while they
  // are saved (STU-992), as the quick balances' editor does (STU-997), and `BudgetCard.tsx` and `DueNext.tsx` what is inside a card or a list that is closing (STU-993, STU-997).
  expect(using(/\binert\b/), 'switch off what is behind').toEqual(['Dialog.tsx', 'QuickBalancesEditor.tsx', 'Select.tsx', 'account/accountMove.ts', 'accountOverlay.ts', 'forecast/UsualWindow.tsx', 'home/DueNext.tsx', 'plans/BudgetCard.tsx', 'windowMoves.ts'])
  expect(using(/createPortal/), 'draw outside their page').toEqual([...lists, 'Toast.tsx'])
  expect(using(/aria-modal|role="(alert)?dialog"/), 'are a dialog of their own').toEqual(['AccountListParts.tsx', 'AccountMultiSelect.tsx', 'ConfirmDialog.tsx', 'onboarding/OnboardingFlow.tsx', 'Select.tsx', 'store/pageMoves.ts'].sort())
  expect(using(/modal-backdrop|fixed inset-0[^`'"]*bg-scrim/), 'draw the dark area').toEqual(['Dialog.tsx'])
  expect(using(/['"]Tab['"]/), 'keep Tab in').toEqual([...lists, 'Dialog.tsx', 'Select.tsx', 'accountOverlay.ts', 'onboarding/OnboardingFlow.tsx', 'transactions/TransactionFormModal.tsx'].sort())
  // The rules for pop-ups drawn inside their page are gone.
  const css = fs.readFileSync(`${SRC}assets/index.css`, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
  const overlayRules = [...css.matchAll(/([^{}]*bg-scrim[^{}]*)\{([^{}]*)\}/g)].map(([, , body]) => body)
  expect(overlayRules.length, 'the dialog rules are found').toBeGreaterThan(0)
  expect(overlayRules.filter((body) => /z-index|margin/.test(body)), 'rules that lift or pull back a pop-up').toEqual([])
})

test('dialog: Tab goes through the month, day and year of a date field', async ({ page }) => {
  const d = dialogCase('change date')
  await d.ready(page)
  const date = (await openCase(page, d)).locator('input[type="date"]')
  await expect(date).toBeFocused()
  await page.keyboard.press('Tab')
  await expect(date, 'on the day').toBeFocused()
  await page.keyboard.press('Tab')
  await expect(date, 'on the year').toBeFocused()
})

test('dialog: the closing day check shows nothing until it is slow', async ({ page }) => {
  const d = dialogCase('closing day')
  await d.ready(page)
  // The check never answers.
  await page.route((url) => /\/closing-day$/.test(url.pathname), () => undefined)
  // Read in the page, well within the time a quick check is given.
  const early = await d.opener(page).evaluate(async (button: HTMLElement, overlay) => {
    const frame = () => new Promise((resolve) => requestAnimationFrame(resolve))
    button.focus()
    button.click()
    await frame()
    await frame()
    const step = document.querySelector(overlay)
    const seen = { shown: step && getComputedStyle(step).visibility, formOff: button.closest('[inert]') !== null }
    document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    await frame()
    await frame()
    return { ...seen, cancelled: document.querySelector(overlay) === null, focusBack: document.activeElement === button }
  }, d.overlay)
  expect(early).toEqual({ shown: 'hidden', formOff: true, cancelled: true, focusBack: true })

  await d.opener(page).click()
  const panel = panelOf(page, d)
  await expect(panel, 'a slow check shows').toBeVisible()
  await expect(panel).toBeFocused()
})

test('installment edit loading and error return to review', async ({ page }) => {
  const d = dialogCase('installment review')
  await d.ready(page)
  // The first read of the plan waits, and is then refused.
  let refuse = (): void => undefined
  const held = new Promise<void>((resolve) => (refuse = resolve))
  await page.route((url) => /\/budget-entries\/795$/.test(url.pathname), async (route) => {
    await held
    await route.fulfill({ status: 500, json: { detail: 'No answer' } })
  })
  const review = await openCase(page, d)
  const edit = page.getByRole('dialog', { name: 'Edit installment' })
  const back = edit.getByRole('button', { name: 'Back to the review' })
  const openEdit = async (): Promise<void> => {
    await review.getByTestId('installment-review-move-date').click()
    await expect(edit).toBeVisible()
    await expect(review).toHaveCount(0)
    await expect(back, 'focus goes in').toBeFocused()
  }

  const backInReview = async (how: string): Promise<void> => {
    await expect(review, `${how} goes back to the review`).toBeVisible()
    await expect(edit).toHaveCount(0)
    await expect(d.starts === 'panel' ? review : d.starts(review), `${how} puts focus where the review starts`).toBeFocused()
  }
  /** In the state it is in now: Tab stays in, a press outside does nothing, and Escape goes back. */
  const holdsUntilEscape = async (): Promise<void> => {
    // A phone's sheet has a "Close" as well.
    const stops = page.viewportSize()!.width < 768 ? 2 : 1
    expect(await goRound(page, edit, 'Tab')).toBe(stops)
    expect(await goRound(page, edit, 'Shift+Tab')).toBe(stops)
    await expect(back).toBeFocused()
    await pressOutside(page)
    await page.waitForTimeout(300)
    await expect(edit, 'a press outside leaves it open').toBeVisible()
    await page.keyboard.press('Escape')
    await backInReview('Escape')
  }
  const loading = edit.getByTestId('installment-review-edit-loading')
  const failure = edit.getByTestId('installment-review-edit-error')

  await test.step('while it loads', async () => {
    await openEdit()
    await expect(loading).toBeVisible()
    await holdsUntilEscape()
    await openEdit()
    await expect(loading).toBeVisible()
    await back.click()
    await backInReview('Back')
  })

  await test.step('after the failure', async () => {
    await openEdit()
    refuse()
    await expect(failure, 'the failure is said').toBeVisible({ timeout: READY_MS })
    await expect(failure).toHaveRole('alert')
    await expect.poll(() => focusIsIn(edit), 'focus is still in it').toBe(true)
    await holdsUntilEscape()
    await openEdit()
    await expect(failure).toBeVisible({ timeout: READY_MS })
    await back.click()
    await backInReview('Back')
  })

  await page.keyboard.press('Escape')
  await expect(review).toHaveCount(0)
  await expect(d.opener(page), 'focus goes back to the row').toBeFocused()
  await pageIsFree(page)
})

test("Share closes over the account's page", async ({ page }) => {
  const d = dialogCase('share account')
  await d.ready(page)
  for (const how of ['Escape', 'Close', 'outside'] as const) {
    const share = await openCase(page, d)
    if (how === 'Escape') await page.keyboard.press('Escape')
    else if (how === 'Close') await share.getByRole('button', { name: 'Close share dialog' }).click()
    else await pressOutside(page)
    await expect(share).toHaveCount(0)
    await expect(page.getByTestId('account-detail-title'), 'the page is still there').toHaveText('BPI Payroll')
    await expect(returned(page, d), `${how} gives focus back to the actions button`).toBeFocused()
    await pageIsFree(page)
  }
})

test("dialog: edit account opens over the account's page and gives focus back to its actions", async ({ page }) => {
  await openPage(page, '/accounts', 'Accounts')
  await openFromList(page, 'BPI Payroll')
  for (const how of ['Escape', 'Cancel'] as const) {
    await chooseAction(page, 'Edit account')
    const form = page.getByRole('dialog', { name: 'Edit account', exact: true })
    await expect(form).toBeVisible()
    await expect(form.getByRole('button', { name: /^Close/ }).first(), 'focus goes in').toBeFocused()
    await page.waitForLoadState('networkidle')
    // Its starting values are not a change.
    if (how === 'Escape') await page.keyboard.press('Escape')
    else await form.getByRole('button', { name: 'Cancel', exact: true }).click()
    await expect(form).toHaveCount(0)
    await expect(actionsButton(page), `${how} gives focus back`).toBeFocused()
    await pageIsFree(page)
  }
})

test('installment edit form returns to review', async ({ page }) => {
  const d = dialogCase('installment review')
  await d.ready(page)
  const review = await openCase(page, d)
  const form = page.getByRole('dialog', { name: 'Edit recurring entry' })
  for (const how of ['Escape', 'Cancel'] as const) {
    await review.getByTestId('installment-review-move-date').click()
    await expect(form).toBeVisible()
    await expect(review).toHaveCount(0)
    await expect(form.getByRole('button', { name: /^Close/ }).first(), 'focus goes in').toBeFocused()
    if (how === 'Escape') await page.keyboard.press('Escape')
    else await form.getByRole('button', { name: 'Cancel', exact: true }).click()
    await expect(form).toHaveCount(0)
    await expect(review, `${how} goes back to the review`).toBeVisible()
  }
  await page.keyboard.press('Escape')
  await expect(review).toHaveCount(0)
  await expect(d.opener(page), 'focus goes back to the row').toBeFocused()
  await pageIsFree(page)
})

test('a question over a dialog closes on its own', async ({ page }) => {
  const d = dialogCase('share account')
  await d.ready(page)
  const share = await openCase(page, d)
  await share.getByTestId('share-email').fill('lia@example.com')
  const remove = share.getByRole('button', { name: 'Remove' }).first()
  await remove.click()
  const question = page.getByRole('alertdialog')
  await expect(question.getByTestId('confirm-dialog-cancel')).toBeFocused()
  await goRound(page, question, 'Tab')
  await page.keyboard.press('Escape')
  await expect(question).toHaveCount(0)
  await expect(share, 'the dialog under it stays').toBeVisible()
  await expect(share.getByTestId('share-email')).toHaveValue('lia@example.com')
  await expect(remove).toBeFocused()
  await page.keyboard.press('Escape')
  await discard(page)
  await expect(share).toHaveCount(0)
})

test.describe('leaving frees the page', () => {
  const d = dialogCase('card payment')

  /** Opens Card payment on a page scrolled down a little, from another page, and returns where the page was. */
  async function openScrolled(page: Page): Promise<number> {
    await openPage(page, '/', 'Home')
    await page.locator('nav').getByRole('link', { name: 'Plans', exact: true }).filter({ visible: true }).first().click()
    await expect(page.getByRole('heading', { level: 1, name: 'Plans' })).toBeVisible({ timeout: READY_MS })
    await page.waitForLoadState('networkidle')
    await expandDue(page)
    await page.evaluate(() => window.scrollTo({ top: 120, behavior: 'instant' }))
    await d.opener(page).scrollIntoViewIfNeeded()
    const top = await page.evaluate(() => window.scrollY)
    expect(top, 'the page is scrolled').toBeGreaterThan(0)
    await openCase(page, d)
    return top
  }

  /** A control away from where the pop-up was answers. */
  async function pageWorks(page: Page): Promise<void> {
    await pageIsFree(page)
    await expect(page.locator('.modal-backdrop')).toHaveCount(0)
    await page.locator('nav').getByRole('link', { name: 'Accounts', exact: true }).filter({ visible: true }).first().click()
    await expect(page.getByRole('heading', { level: 1, name: 'Accounts' })).toBeVisible({ timeout: READY_MS })
  }

  test('leaving frees the page: the page behind stays put and answers again after closing', async ({ page }, info) => {
    const top = await openScrolled(page)
    const y = (): Promise<number> => page.evaluate(() => window.scrollY)
    if (info.project.name === 'phone') {
      // A real finger over the dark area, upwards, which would scroll the page down.
      await endMoves(page)
      expect((await panelOf(page, d).boundingBox())!.y, 'the dark area is over the sheet').toBeGreaterThan(200)
      const cdp = await page.context().newCDPSession(page)
      await cdp.send('Input.synthesizeScrollGesture', { x: 6, y: 180, yDistance: -150, gestureSourceType: 'touch' })
    } else {
      await page.mouse.move(6, 450)
      await page.mouse.wheel(0, 300)
    }
    await page.waitForTimeout(300)
    expect(await y(), 'the page behind does not scroll').toBe(top)
    // A press aimed at the brand link behind the dark area closes the pop-up and doesn't follow the link. On a phone the
    // sheet is over the bar, so there it is aimed at the first button or link of the page that the dark area is over.
    const at = await page.evaluate((phone) => {
      const bottom = phone ? document.querySelector('.sheet-panel')!.getBoundingClientRect().top : window.innerHeight
      const boxes = [...document.querySelectorAll(phone ? 'main button, main a' : 'nav a')].map((el) => el.getBoundingClientRect())
      const box = boxes.find(({ top: y, bottom: end, width }) => width > 0 && y > 0 && end < bottom)
      return box ? { x: box.left + 4, y: box.top + box.height / 2 } : null
    }, info.project.name === 'phone')
    if (!at) throw new Error('nothing to press behind the dark area')
    await page.mouse.click(at.x, at.y)
    await expect(panelOf(page, d)).toHaveCount(0)
    await expect(page.locator('.modal-backdrop')).toHaveCount(0)
    expect(new URL(page.url()).pathname).toBe('/allocations')
    expect(await y(), 'the page is where it was').toBe(top)
    await page.mouse.move(200, 450)
    await page.mouse.wheel(0, 200)
    await expect.poll(y, { message: 'the page scrolls again' }).toBeGreaterThan(top)
    await pageWorks(page)
  })

  test('leaving frees the page: browser Back', async ({ page }) => {
    await openScrolled(page)
    await page.goBack()
    await expect(page.getByRole('heading', { level: 1, name: 'Home' })).toBeVisible({ timeout: READY_MS })
    await pageWorks(page)
  })

  test('leaving frees the page: signing out', async ({ page }) => {
    await openScrolled(page)
    // Signed out in another tab: this one hears of it.
    await page.evaluate(() => {
      localStorage.clear()
      window.dispatchEvent(new StorageEvent('storage', { key: null }))
    })
    await expect(page).toHaveURL(/\/login/, { timeout: READY_MS })
    await pageIsFree(page)
    await expect(page.locator('.modal-backdrop')).toHaveCount(0)
    await page.getByLabel('Email address').click()
    await expect(page.getByLabel('Email address')).toBeFocused()
  })
})

test('question while it works', async ({ page }) => {
  await openPage(page, '/settings', 'Settings')
  let sent = 0
  let refuse = (): void => undefined
  const held = new Promise<void>((resolve) => (refuse = resolve))
  await page.route((url) => /\/categories\/\d+$/.test(url.pathname), async (route) => {
    if (route.request().method() !== 'DELETE') return route.fallback()
    sent += 1
    await held
    return route.fulfill({ status: 409, json: { detail: 'It is still in use.' } })
  })
  const opener = page.getByTestId('category-more').first()
  await opener.click()
  await menuChoice(page, 'Delete').click()
  const question = page.getByRole('alertdialog', { name: 'Delete category?' })
  const accept = question.getByTestId('confirm-dialog-confirm')
  const cancel = question.getByTestId('confirm-dialog-cancel')
  await expect(cancel).toBeFocused()
  await accept.click()
  await expect(question).toHaveAttribute('aria-busy', 'true')
  await expect(accept).toBeDisabled()
  await expect(cancel).toBeDisabled()
  await page.keyboard.press('Escape')
  await pressOutside(page)
  await accept.click({ force: true })
  await page.keyboard.press('Enter')
  await page.keyboard.press('Escape')
  await page.waitForTimeout(300)
  await expect(question, 'it stays open').toBeVisible()
  expect(sent, 'one request').toBe(1)
  refuse()
  await expect(question.getByRole('alert')).toContainText('It is still in use.')
  await expect(cancel, 'its buttons work again').toBeFocused()
  await expect(accept).toBeEnabled()
  await page.keyboard.press('Escape')
  await expect(question).toHaveCount(0)
  await expect(opener).toBeFocused()
})

/** Adds an expense whose save waits, then opens `d` over the page. `refuse` has the server turn the save down. */
async function withWaitingSave(page: Page): Promise<{ refuse: () => void; form: Locator }> {
  let refuse = (): void => undefined
  const held = new Promise<void>((resolve) => (refuse = resolve))
  await page.route((url) => url.pathname.endsWith('/transactions/'), async (route) => {
    if (route.request().method() !== 'POST') return route.fallback()
    await held
    return route.fulfill({ status: 422, json: { detail: 'The account is closed.' } })
  })
  await addButton(page).click()
  const form = page.locator('.modal-backdrop form')
  await descriptionBox(form).fill('Typed before the refusal')
  await chooseAccount(form, 'account_id', 'BPI Payroll')
  await form.getByPlaceholder('0.00').first().fill('250')
  await form.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(form).toHaveCount(0)
  await expect(page.getByTestId('save-toast')).toHaveAttribute('data-state', 'pending')
  return { refuse, form }
}

const failedToast = (page: Page): Locator => page.locator('[data-testid="save-toast"][data-state="failed"]')

test('toast over a dialog', async ({ page }) => {
  const d = dialogCase('card payment')
  await d.ready(page)
  const { refuse } = await withWaitingSave(page)
  const panel = await openCase(page, d)
  // It arrives while the dialog is open, announced and in nothing that is switched off or hidden.
  refuse()
  const toast = page.getByRole('alert').and(failedToast(page))
  await expect(toast).toContainText('The account is closed.')
  expect(await toast.evaluate((el) => el.closest('[inert], [aria-hidden="true"]') === null), 'the toast is not switched off').toBe(true)
  await toast.getByTestId('save-toast-discard').click()
  await expect(toast).toHaveCount(0)
  await expect(panel, 'the dialog stays').toBeVisible()
  await expect.poll(() => focusIsIn(panel), 'focus is back in the dialog').toBe(true)
  await page.keyboard.press('Escape')
  await expect(panel, 'the next Escape closes it').toHaveCount(0)
  await expect(d.opener(page)).toBeFocused()
})

test('toast over a dialog: one that was there before it opened', async ({ page }) => {
  const d = dialogCase('card payment')
  await d.ready(page)
  const { refuse } = await withWaitingSave(page)
  refuse()
  await expect(failedToast(page)).toBeVisible()
  const panel = await openCase(page, d)
  const discard = failedToast(page).getByTestId('save-toast-discard')
  await discard.focus()
  await expect(discard, 'a toast can take the focus').toBeFocused()
  await page.waitForTimeout(100)
  await expect(discard, 'and keep it').toBeFocused()
  await page.keyboard.press('Enter')
  await expect(failedToast(page)).toHaveCount(0)
  await expect.poll(() => focusIsIn(panel), 'focus is back in the dialog').toBe(true)
  await page.keyboard.press('Escape')
  await expect(panel).toHaveCount(0)
})

test('question blocks toast actions', async ({ page }) => {
  const d = dialogCase('question')
  await openPage(page, '/transactions', 'Activity')
  const { refuse } = await withWaitingSave(page)
  await page.locator(`[data-transaction-id="${RIDE_ID}"]`).first().click()
  const question = await openCase(page, d)
  refuse()
  const toast = failedToast(page)
  await expect(toast).toBeVisible()
  const discard = toast.getByTestId('save-toast-discard')
  const box = await discard.boundingBox()
  if (!box) throw new Error('the toast has no Discard')
  await discard.evaluate((el) => (el as HTMLElement).focus())
  await expect(discard, 'it cannot take focus').not.toBeFocused()
  await expect(question.getByTestId('confirm-dialog-cancel')).toBeFocused()
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2)
  await expect(question, 'the press is one outside the question').toHaveCount(0)
  await expect(toast, 'the toast is still there').toBeVisible()
  await discard.click()
  await expect(toast, 'and works again').toHaveCount(0)
})

test('Edit on a refused save reopens the draft', async ({ page }) => {
  const d = dialogCase('question')
  await openPage(page, '/transactions', 'Activity')
  const { refuse, form } = await withWaitingSave(page)
  refuse()
  // A question was asked and answered in between.
  await page.locator(`[data-transaction-id="${RIDE_ID}"]`).first().click()
  await openCase(page, d)
  await page.keyboard.press('Escape')
  await page.locator('.modal-backdrop').getByRole('button', { name: /^Close/ }).first().click()
  // By keyboard, over another page, which stays (STU-990).
  await page.locator('nav').getByRole('link', { name: 'Accounts', exact: true }).filter({ visible: true }).first().click()
  await expect(page.getByRole('heading', { level: 1, name: 'Accounts' })).toBeVisible({ timeout: READY_MS })
  await failedToast(page).getByTestId('save-toast-edit').focus()
  await page.keyboard.press('Enter')
  await expect(form).toHaveCount(1)
  expect(new URL(page.url()).pathname).toBe('/accounts')
  await expect.poll(() => focusIsIn(page.locator('.modal-backdrop')), 'focus goes into the form').toBe(true)
  await expect(descriptionBox(form)).toHaveValue('Typed before the refusal')
  await expect(form.getByPlaceholder('0.00').first()).toHaveValue('250')
  await expect(form.locator('[data-field="account_id"]')).toContainText('BPI Payroll')
  await page.keyboard.press('Escape')
  await discard(page)
  await expect(form).toHaveCount(0)
  await pageIsFree(page)
})
