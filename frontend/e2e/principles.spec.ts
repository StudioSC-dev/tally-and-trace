// STU-1003: the five interaction rules (docs/interaction-principles.md, 6 to 10), on the pages they were added to. The
// API is faked in the browser with the shared household fixture; replies and page files are held where a test needs time
// to stand still.
import { expect, test } from '@playwright/test'
import type { Locator, Page } from '@playwright/test'
import type { BudgetEntry, HouseholdShares, PaginatedResponse, ReceivedHouseholdShare, ReceivedShare, ScheduledList, Transaction } from '@tally-trace/shared'
import { chooseAction, openFromList } from './support/accountPage'
import { HOUSEHOLD_NOW, household, householdRoutes, tripTag } from './support/fixtures/household'
import { apiRoute, mockApi, queryRoute } from './support/mockApi'
import { withoutAnimationsCard } from './support/animationsSetting'
import { SAVE_ACTIONS } from './support/saveActions'
import type { Opened, SaveAction } from './support/saveActions'
import { TARGETS } from './support/targets'
import { DESKTOP_BOXES } from './support/desktopBoxes'
import { signedIn } from './support/signedIn'
import { accountTrigger, chooseAccount } from './support/accountSelect'
import { openPage } from './support/dialogs'
import { openAvatarMenu } from './support/avatarMenu'
import { addButton } from './support/add'
import { EVERY_PAGE, mockEveryPage } from './support/everyPage'
import { chooseIn } from './support/select'
import { menuChoice, pickOnRow } from './support/settingsMenus'

const READY_MS = 15_000

async function signedInHousehold(page: Page): Promise<void> {
  await signedIn(page, household.user)
  await mockApi(page, [
    ...householdRoutes(household),
    queryRoute<PaginatedResponse<Transaction>>('GET', '/transactions/', () => ({ items: household.transactions, total: household.transactions.length, has_more: false, skip: 0, limit: 100 })),
    queryRoute<ScheduledList>('GET', '/transactions/scheduled', () => ({ items: [], has_more: false, next_cursor: null }) as unknown as ScheduledList),
    queryRoute<PaginatedResponse<BudgetEntry>>('GET', '/budget-entries/', () => ({ items: household.entries, total: household.entries.length, has_more: false, skip: 0, limit: 200 })),
  ])
}

const heading = (page: Page, name: string): Locator => page.getByRole('heading', { level: 1, name })
/** The link to a page in the bar on screen: the top bar on a desktop, the bottom tabs on a phone. */
const tab = (page: Page, name: string): Locator => page.locator('nav').getByRole('link', { name, exact: true }).filter({ visible: true })
const loadingState = (page: Page): Locator => page.locator('#main-content [role="status"] [data-testid="spinner"]').filter({ visible: true })
/** The region a slow page change is announced in. It is there, empty, all the time. */
const signRegion = (page: Page): Locator => page.locator('#main-content > [role="status"].page-sign')

/** Holds a page's file until it is released or refused. `asked` resolves once it has been asked for. */
async function holdFile(page: Page, name: string): Promise<{ asked: Promise<void>; release: () => void; fail: () => void }> {
  let settle: (ok: boolean) => void = () => undefined
  let seen: () => void = () => undefined
  const settled = new Promise<boolean>((resolve) => (settle = resolve))
  const asked = new Promise<void>((resolve) => (seen = resolve))
  await page.route(`**/assets/${name}-*.js`, async (route) => {
    seen()
    if (await settled) await route.continue()
    else await route.abort()
  })
  return { asked, release: () => settle(true), fail: () => settle(false) }
}

/** Home, settled, with the clock standing still from here on. */
async function onHome(page: Page): Promise<void> {
  await page.clock.install({ time: HOUSEHOLD_NOW })
  await signedInHousehold(page)
  await page.goto('/')
  await expect(heading(page, 'Home')).toBeVisible({ timeout: READY_MS })
  await expect(page.getByRole('heading', { name: 'Current liquidity' })).toBeVisible({ timeout: READY_MS })
  await page.waitForLoadState('networkidle')
  await page.clock.runFor(1000)
}

const pause = (page: Page): Promise<void> => page.clock.pauseAt(new Date(HOUSEHOLD_NOW.getTime() + 60_000))

/** Where everything on the page is. */
const layout = (page: Page): Promise<string[]> =>
  page.evaluate(() =>
    [...document.querySelectorAll('[data-route-root] *')].map((element) => {
      const box = element.getBoundingClientRect()
      return `${element.tagName} ${box.x} ${box.y} ${box.width} ${box.height}`
    }),
  )

/** What is on top at the middle of the label. */
const atLabel = (page: Page): Promise<{ inSign: boolean; inDialog: boolean; inPage: boolean }> =>
  page.evaluate(() => {
    const box = document.querySelector('.page-sign > span')!.getBoundingClientRect()
    const hit = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2)
    return { inSign: !!hit?.closest('.page-sign'), inDialog: !!hit?.closest('.modal-backdrop'), inPage: !!hit?.closest('[data-route-root], #main-content') }
  })

/** Notes, from now on, whether the label was ever shown. */
async function watchSign(page: Page): Promise<() => Promise<boolean>> {
  await page.evaluate(() => {
    const seen = window as unknown as { signed: boolean }
    seen.signed = false
    new MutationObserver(() => {
      if (document.querySelector('.page-sign')?.textContent) seen.signed = true
    }).observe(document.body, { subtree: true, childList: true, characterData: true })
  })
  return () => page.evaluate(() => (window as unknown as { signed: boolean }).signed)
}

test.describe('a slow page change says so (AC1, AC2)', () => {
  test('page change answers', async ({ page }) => {
    await onHome(page)
    const file = await holdFile(page, 'Accounts')
    await expect(signRegion(page), 'the region is there before the wait').toHaveCount(1)
    await expect(signRegion(page)).toHaveText('')
    await pause(page)
    const before = await layout(page)

    await tab(page, 'Accounts').click()
    await file.asked
    await page.clock.runFor(250)
    await expect(page.getByText('Opening…')).toHaveCount(0)
    await page.clock.runFor(150)
    await expect(signRegion(page).getByText('Opening…')).toBeVisible()
    await expect(signRegion(page)).toHaveText('Opening…')
    await expect(heading(page, 'Home'), 'the old page stays').toBeVisible()
    expect(await layout(page), 'nothing on it moves or changes size').toEqual(before)

    // From 768px below the top bar; a phone has none (STU-990), so at the top of the screen.
    const bar = await page.locator('nav.safe-area-top:visible').boundingBox({ timeout: 100 }).catch(() => null)
    const edge = bar ? bar.y + bar.height : 0
    expect(bar === null, 'a top bar only from 768px').toBe(page.viewportSize()!.width < 768)
    const label = await signRegion(page).locator('span').boundingBox()
    expect(label!.y, 'just below the top bar').toBeGreaterThanOrEqual(edge)
    expect(label!.y - edge).toBeLessThan(24)
    expect(Math.abs(label!.x + label!.width / 2 - page.viewportSize()!.width / 2), 'centred').toBeLessThan(8)
    expect(await atLabel(page), 'a press goes through to the page').toEqual({ inSign: false, inDialog: false, inPage: true })
    const animated = await page.evaluate(() => document.getAnimations().filter((a) => (a.effect as KeyframeEffect).target?.closest('.page-sign')).length)
    expect(animated, 'nothing animates for it').toBe(0)

    await page.clock.runFor(700)
    await expect(loadingState(page), 'after a second, the loading state').toBeVisible()
    await expect(page.getByText('Opening…')).toHaveCount(0)
    await expect(heading(page, 'Home')).toBeHidden()
    await page.clock.resume()
    file.release()
    await expect(heading(page, 'Accounts')).toBeVisible({ timeout: READY_MS })
  })

  test('page change answers under an open dialog', async ({ page }) => {
    await onHome(page)
    await page.getByTestId('due-next-more').click()
    await page.getByTestId('due-row').filter({ hasText: 'HSBC Red Mastercard statement' }).getByTestId('due-name').click()
    await expect(page.getByTestId('due-details')).toBeVisible()
    const file = await holdFile(page, 'Accounts')
    await pause(page)
    await page.evaluate(() => window.history.pushState({}, '', '/accounts'))
    await file.asked
    await page.clock.runFor(400)
    await expect(signRegion(page)).toHaveText('Opening…')
    expect(await atLabel(page), 'the dialog covers the label').toMatchObject({ inSign: false, inDialog: true })
    file.release()
  })

  test('a fast page change shows nothing', async ({ page }) => {
    await onHome(page)
    const file = await holdFile(page, 'Accounts')
    await pause(page)
    const shown = await watchSign(page)
    await tab(page, 'Accounts').click()
    await file.asked
    await page.clock.runFor(250)
    file.release()
    await expect(heading(page, 'Accounts')).toBeVisible({ timeout: READY_MS })
    await page.clock.runFor(1000)
    expect(await shown()).toBe(false)
  })

  test('the page sign clears', async ({ page }) => {
    await onHome(page)
    // After a failed file.
    const refused = await holdFile(page, 'Allocations')
    await pause(page)
    await tab(page, 'Plans').click()
    await refused.asked
    await page.clock.runFor(400)
    await expect(signRegion(page)).toHaveText('Opening…')
    refused.fail()
    await expect(page.getByTestId('page-unavailable')).toBeVisible({ timeout: READY_MS })
    await expect(signRegion(page)).toHaveText('')

    // After Back.
    await tab(page, 'Home').click()
    await expect(heading(page, 'Home')).toBeVisible({ timeout: READY_MS })
    const left = await holdFile(page, 'Accounts')
    await tab(page, 'Accounts').click()
    await left.asked
    await page.clock.runFor(400)
    await expect(signRegion(page)).toHaveText('Opening…')
    await page.goBack()
    await expect(signRegion(page)).toHaveText('')
    await page.clock.runFor(2000)
    await expect(signRegion(page)).toHaveText('')
    await expect(heading(page, 'Home')).toBeVisible()

    // Two picks leave one label and end on the second page.
    const second = await holdFile(page, 'Transactions')
    await tab(page, 'Accounts').click()
    await page.clock.runFor(200)
    await tab(page, 'Activity').click()
    await second.asked
    await page.clock.runFor(200)
    await expect(page.getByText('Opening…'), 'one label, counted from the first pick').toHaveCount(1)

    // It is gone by the time the new page is first there. Tabs don't move (STU-1004), so nothing slides with it either.
    await page.evaluate(() => {
      const seen = window as unknown as { arrived: string[]; moves: number }
      Object.assign(seen, { arrived: [], moves: 0 })
      const watcher = new MutationObserver(() => {
        if (document.querySelector('main h1')?.textContent !== 'Activity') return
        seen.arrived.push(`label "${document.querySelector('.page-sign')?.textContent ?? ''}"`)
        watcher.disconnect()
      })
      watcher.observe(document.body, { childList: true, subtree: true, characterData: true })
      const animate = Element.prototype.animate
      Element.prototype.animate = function (...args) {
        seen.moves += 1
        return animate.apply(this, args)
      }
    })
    second.release()
    await expect(heading(page, 'Activity')).toBeVisible({ timeout: READY_MS })
    await expect(signRegion(page)).toHaveText('')
    expect(
      await page.evaluate(() => {
        const { arrived, moves } = window as unknown as { arrived: string[]; moves: number }
        return { arrived, moves }
      }),
    ).toEqual({ arrived: ['label ""'], moves: 0 })
  })
})

/** Transactions with its rows up, the clock standing still, and every list request after that noted and held. */
async function onTransactions(page: Page, view: 'to_date' | 'scheduled') {
  await page.clock.install({ time: HOUSEHOLD_NOW })
  await signedInHousehold(page)
  await page.goto(view === 'scheduled' ? '/transactions?view=scheduled' : '/transactions')
  await expect(heading(page, 'Activity')).toBeVisible({ timeout: READY_MS })
  await page.waitForLoadState('networkidle')
  await page.clock.runFor(1000)
  const path = view === 'scheduled' ? '/api/v1/transactions/scheduled' : '/api/v1/transactions/'
  const sent: (string | null)[] = []
  const waiting: ((ok: boolean) => void)[] = []
  await page.route((url) => url.pathname === path, async (route) => {
    sent.push(new URL(route.request().url()).searchParams.get('search'))
    const ok = await new Promise<boolean>((resolve) => waiting.push(resolve))
    if (ok) await route.fallback()
    else await route.fulfill({ status: 500, json: { detail: 'boom' } })
  })
  await pause(page)
  const box = page.getByTestId('transactions-search')
  const line = page.getByTestId('transactions-list-card').locator(':scope > p[role="status"]')
  return {
    box,
    line,
    sent,
    /** Lets the oldest waiting request through, or refuses it. */
    reply: (ok = true) => waiting.shift()?.(ok),
  }
}

/** Where the list starts, under the controls. */
const listTop = (page: Page): Promise<number> => page.getByTestId('transactions-toolbar').evaluate((toolbar) => toolbar.closest('[data-testid="transactions-list-card"]')!.getBoundingClientRect().bottom)

test.describe('the search answers at the first key (AC3)', () => {
  for (const view of ['to_date', 'scheduled'] as const) {
    test(`search answers: ${view}`, async ({ page }) => {
      const { box, line, sent, reply } = await onTransactions(page, view)
      await expect(line).toHaveText('')
      const height = (await line.boundingBox())!.height
      const top = await listTop(page)

      await box.press('g')
      await expect(line, 'at the first key, with no time passed').toHaveText('Updating...')
      expect((await line.boundingBox())!.height).toBe(height)
      expect(await listTop(page), 'the list does not move').toBe(top)
      await page.clock.runFor(300)
      await box.press('r')
      await page.clock.runFor(300)
      await box.press('b')
      // The caret goes where it is put.
      await box.press('ArrowLeft')
      await box.press('a')
      expect(sent, 'no request inside the pause').toEqual([])
      await page.clock.runFor(460)
      await expect.poll(() => sent).toEqual(['grab'])
      await expect(box).toBeFocused()
      await expect(box).toHaveValue('grab')
      expect(await box.evaluate((input: HTMLInputElement) => input.selectionStart), 'the caret stays').toBe(3)

      if (view === 'to_date') {
        // The month list's own loading outline takes over for rows it has not had yet.
        await expect(page.getByTestId('transactions-outline')).toBeVisible()
      } else {
        await expect(page.getByRole('status').filter({ hasText: 'Loading scheduled transactions' })).toBeAttached()
      }
      reply()
      await expect.poll(async () => {
        await page.clock.runFor(50)
        return line.textContent()
      }, { message: 'gone once the rows arrive' }).toBe('')
      expect(sent, 'one request').toEqual(['grab'])

      // Back to a search whose rows are kept: the line stays from the key until the reply, without blinking.
      await box.fill('')
      await expect.poll(() => sent, { message: 'a cleared box asks at once' }).toEqual(['grab', null])
      reply()
      // The reply may land after a single turn of the paused clock.
      await expect.poll(async () => {
        await page.clock.runFor(50)
        return line.textContent()
      }).toBe('')
      const texts = await line.evaluate((element) => {
        const seen = window as unknown as { texts: string[] }
        seen.texts = []
        new MutationObserver(() => seen.texts.push(element.textContent ?? '')).observe(element, { subtree: true, childList: true, characterData: true })
        return seen.texts
      })
      expect(texts).toEqual([])
      await box.fill('grab')
      await expect(line).toHaveText('Updating...')
      await page.clock.runFor(460)
      await expect.poll(() => sent).toEqual(['grab', null, 'grab'])
      await page.clock.runFor(200)
      await expect(line).toHaveText('Updating...')
      expect(await page.evaluate(() => (window as unknown as { texts: string[] }).texts.filter((text) => text === '')), 'it never blinks off').toEqual([])
      // A failed reply ends it too.
      reply(false)
      await expect.poll(async () => {
        await page.clock.runFor(50)
        return line.textContent()
      }).toBe('')
    })

    test(`search undone sends nothing: ${view}`, async ({ page }) => {
      const { box, line, sent } = await onTransactions(page, view)
      await box.press('z')
      await expect(line).toHaveText('Updating...')
      await page.clock.runFor(200)
      await box.press('Backspace')
      await expect(line).toHaveText('')
      await page.clock.runFor(2000)
      expect(sent).toEqual([])
      await expect(box).toBeFocused()
    })
  }

  test('search answers with a slow list: reload counts from the request', async ({ page }) => {
    const { box, line, sent, reply } = await onTransactions(page, 'to_date')
    // Kept rows for this search, so the next fetch is a refresh of rows on screen.
    await box.fill('grab')
    await page.clock.runFor(460)
    await expect.poll(() => sent).toEqual(['grab'])
    reply()
    await page.clock.runFor(200)
    await box.fill('')
    await expect.poll(() => sent).toEqual(['grab', null])
    reply()
    await page.clock.runFor(200)
    await box.fill('grab')
    await page.clock.runFor(450)
    await expect.poll(() => sent.length).toBe(3)
    await page.clock.runFor(19_800)
    await expect(line.getByTestId('slow-reload')).toHaveCount(0)
    await page.clock.runFor(300)
    await expect(line.getByTestId('slow-reload')).toBeVisible()
    await expect(line).toHaveText('Updating...Still loading.Reload')
  })
})


const MAIN_ACCOUNT: SaveAction = { name: 'main account', method: 'PUT', path: /\/auth\/me$/, open: () => Promise.reject(new Error('not a button')) }

/** Holds the action's requests; each is answered in turn by `answer`. */
async function holdSaves(page: Page, action: SaveAction) {
  const waiting: ((how: Reply) => void)[] = []
  const counted = { sent: 0 }
  await page.route(
    (url) => action.path.test(url.pathname),
    async (route) => {
      if (route.request().method() !== action.method) return route.fallback()
      counted.sent += 1
      const how = await new Promise<Reply>((resolve) => waiting.push(resolve))
      if (how === 'ok') return route.fallback()
      if (how === 'lost') return route.abort()
      return route.fulfill({ status: how === 'refused' ? 400 : 500, json: { detail: how === 'refused' ? 'Refused by the test' : 'The server broke' } })
    },
  )
  return { counted, reply: (how: Reply = 'ok') => waiting.shift()?.(how) }
}

type Reply = 'ok' | 'refused' | 'broke' | 'lost'

/** The action at its button, its reply held. */
async function atButton(page: Page, action: SaveAction): Promise<Opened & { held: Awaited<ReturnType<typeof holdSaves>> }> {
  const opened = await action.open(page)
  const held = await holdSaves(page, action)
  await expect(opened.button).toBeVisible()
  // Its words change while it works, so it is found by a mark from here on.
  await opened.button.evaluate((element) => element.setAttribute('data-under-test', ''))
  return { ...opened, button: page.locator('[data-under-test]'), held }
}

/** Presses it. The first change of closing day asks its own question before anything saves. */
async function send(page: Page, action: SaveAction, button: Locator, first = true): Promise<void> {
  await button.click()
  if (action.choice) await menuChoice(page, action.choice).click()
  if (action.asks && first) await page.getByTestId(action.asks).click()
}

/** How far the working words run past their button, at the narrowest and the widest screen; nothing when they fit. */
async function spills(button: Locator): Promise<string[]> {
  const page = button.page()
  const was = page.viewportSize()!
  const found: string[] = []
  for (const width of [360, 1440]) {
    await page.setViewportSize({ width, height: was.height })
    found.push(
      ...(await button.evaluate((element, at) => {
        const box = element.getBoundingClientRect()
        const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT)
        const over: string[] = []
        for (let node = walker.nextNode(); node; node = walker.nextNode()) {
          // Words for a screen reader only show nothing, so nothing of theirs can run past.
          if (!node.textContent!.trim() || node.parentElement!.closest('.sr-only') || getComputedStyle(node.parentElement!).visibility === 'hidden') continue
          const range = document.createRange()
          range.selectNodeContents(node)
          const text = range.getBoundingClientRect()
          const past = Math.max(box.left - text.left, text.right - box.right, box.top - text.top, text.bottom - box.bottom)
          if (past > 0.5) over.push(`"${node.textContent}" is ${Math.round(text.width)}px in a ${Math.round(box.width)}px button at ${at}px`)
        }
        return over
      }, width)),
    )
  }
  await page.setViewportSize(was)
  return found
}

async function expectWorking(button: Locator, action: SaveAction): Promise<void> {
  await expect(button).toHaveText(action.words ?? 'Saving…', { useInnerText: true })
  // Its own words are kept unseen for their room, so they are no part of its name.
  await expect(button).toHaveAccessibleName(action.words ?? 'Saving…')
  await expect(button).toHaveAttribute('aria-disabled', 'true')
  await expect(button).not.toHaveAttribute('disabled', /.*/)
  expect(await spills(button), 'the working words stay inside the button').toEqual([])
}

const size = async (button: Locator): Promise<{ width: number; height: number }> => {
  const box = (await button.boundingBox())!
  return { width: box.width, height: box.height }
}

test.describe('saving says so (AC4)', () => {
  for (const action of SAVE_ACTIONS) {
    test(`saving says so: ${action.name}`, async ({ page }) => {
      await page.clock.install({ time: HOUSEHOLD_NOW })
      const { button, held, reopen } = await atButton(page, action)
      await page.clock.pauseAt(new Date(HOUSEHOLD_NOW.getTime() + 600_000))
      await button.scrollIntoViewIfNeeded()
      const before = await size(button)
      await button.focus()
      await send(page, action, button)
      await page.clock.runFor(400)
      await expectWorking(button, action)
      expect(await size(button), 'the same width and height').toEqual(before)
      if (!action.asks) await expect(button).toBeFocused()
      await expect.poll(() => held.counted.sent).toBe(1)
      if (reopen) {
        await page.clock.resume()
        const again = await reopen()
        await expect(again).toBeVisible()
        await expect(again).not.toHaveAttribute('aria-disabled', 'true')
        await expect(page.getByRole('dialog').last()).not.toContainText(action.words ?? 'Saving…')
      }
      held.reply()
    })
  }

  test('saving says so: main account', async ({ page }) => {
    await page.clock.install({ time: HOUSEHOLD_NOW })
    await openPage(page, '/settings', 'Settings')
    await mockApi(page, [apiRoute('PUT', '/auth/me', household.user)])
    const held = await holdSaves(page, MAIN_ACCOUNT)
    await page.clock.pauseAt(new Date(HOUSEHOLD_NOW.getTime() + 600_000))
    const status = page.getByTestId('main-account-saving')
    await expect(status).toHaveText('')
    await chooseAccount(page.locator('body'), 'main-account', 'BPI Payroll')
    await page.clock.runFor(400)
    await expect(status).toHaveText('Saving…')
    await expect(accountTrigger(page.locator('body'), 'main-account')).toBeDisabled()
    await expect.poll(() => held.counted.sent).toBe(1)
    held.reply()
    await expect(status).toHaveText('')
  })
})

test.describe('the main account picker when a save fails (AC4, AC5)', () => {
  // The words the server sent, or the page's own when nothing came back.
  const FAILURES: { how: Reply; name: string; says: string }[] = [
    { how: 'refused', name: 'a refusal', says: 'Refused by the test' },
    { how: 'broke', name: 'a server error', says: 'The server broke' },
    { how: 'lost', name: 'a lost connection', says: 'Could not save the main account.' },
  ]
  for (const failure of FAILURES) {
    test(`main account after ${failure.name}`, async ({ page }) => {
      await openPage(page, '/settings', 'Settings')
      await mockApi(page, [apiRoute('PUT', '/auth/me', household.user)])
      const held = await holdSaves(page, MAIN_ACCOUNT)
      const status = page.getByTestId('main-account-saving')
      const trigger = accountTrigger(page.locator('body'), 'main-account')
      const message = page.locator('main').getByRole('alert')

      await chooseAccount(page.locator('body'), 'main-account', 'BPI Payroll')
      await expect(status).toHaveText('Saving…')
      await expect.poll(() => held.counted.sent).toBe(1)
      // A second pick while it waits: the picker does not open, and nothing is sent.
      await expect(trigger).toBeDisabled()
      await trigger.click({ force: true })
      await trigger.press('Enter').catch(() => undefined)
      await expect(page.getByRole('listbox')).toHaveCount(0)
      expect(held.counted.sent, 'a second pick sends nothing').toBe(1)

      held.reply(failure.how)
      await expect(message).toContainText(failure.says)
      await expect(status).toHaveText('')
      await expect(trigger).toBeEnabled()

      // The choice did not stick, so the same one can be picked again.
      await chooseAccount(page.locator('body'), 'main-account', 'BPI Payroll')
      await expect.poll(() => held.counted.sent, 'the next pick sends again').toBe(2)
      await expect(status).toHaveText('Saving…')
      await expect(message).toHaveCount(0)
      held.reply()
      await expect(status).toHaveText('')
      await expect(trigger).toBeEnabled()
    })
  }
})

test.describe('a second press sends nothing (AC5)', () => {
  for (const action of SAVE_ACTIONS) {
    test(`second press sends nothing: ${action.name}`, async ({ page }) => {
      const { button, field, held } = await atButton(page, action)
      await send(page, action, button)
      await expectWorking(button, action)
      await expect.poll(() => held.counted.sent).toBe(1)
      await button.click({ force: true })
      await button.press('Enter')
      await button.press('Space')
      if (field) await field.press('Enter')
      await expectWorking(button, action)
      expect(held.counted.sent).toBe(1)
      held.reply('refused')
      // With no button left to press again there is no second round.
      if (action.note) return void (await expect(page.getByTestId(action.note)).toBeVisible())
      await expect(button).not.toHaveAttribute('aria-disabled', 'true')
      // Two presses in the same instant, before anything is drawn.
      if (action.choice) await button.click()
      await (action.choice ? menuChoice(page, action.choice) : button).evaluate((element: HTMLElement) => {
        element.click()
        element.click()
      })
      await expect.poll(() => held.counted.sent).toBe(2)
      await expectWorking(button, action)
      expect(held.counted.sent).toBe(2)
      held.reply()
    })
  }
})

test.describe('a failed save recovers (AC7)', () => {
  for (const action of SAVE_ACTIONS) {
    test(`failed save recovers: ${action.name}`, async ({ page }) => {
      const { button, field, typed, picked, held } = await atButton(page, action)
      if (action.note) {
        // The entry is already saved: the note says autopay did not change, and why.
        await send(page, action, button)
        await expectWorking(button, action)
        await expect.poll(() => held.counted.sent).toBe(1)
        held.reply('refused')
        await expect(page.getByTestId(action.note)).toContainText('Refused by the test')
        await expect(button).toHaveCount(0)
        return
      }
      const failures: [Reply, RegExp][] = [
        // The exports say the status, as before.
        ['refused', /Refused by the test|Download failed \(400\)/],
        ['broke', /The server broke|Could not|try again|failed/i],
        ['lost', /Could not|try again|failed|not saved/i],
      ]
      let sent = 0
      for (const [how, message] of failures) {
        await send(page, action, button, sent === 0)
        await expectWorking(button, action)
        sent += 1
        await expect.poll(() => held.counted.sent, { message: `the press sends again, before "${how}"` }).toBe(sent)
        await expect(page.getByText(message)).toHaveCount(0)
        held.reply(how)
        await expect(button, how).not.toHaveAttribute('aria-disabled', 'true')
        await expect(button).not.toContainText(action.words ?? 'Saving…')
        await expect(page.getByText(message).first(), `${how} says why`).toBeVisible()
        if (field) await expect(field).toHaveValue(typed!)
        await picked?.()
      }
    })
  }
})

interface Question {
  name: string
  method: 'PATCH' | 'PUT' | 'DELETE'
  path: RegExp
  /** What its confirm button says while it runs; "Saving…" when not given. */
  words?: string
  /** Where the person is asked from; returns what asks. */
  open: (page: Page) => Promise<() => Promise<unknown>>
}

const signedShares = async (page: Page): Promise<void> => {
  await openPage(page, '/accounts', 'Accounts')
  await openFromList(page, 'BPI Payroll')
  await chooseAction(page, 'Share account')
  await expect(page.getByTestId('share-row')).toBeVisible()
}

/** Accounts with a shared account and a Household to leave. */
const received = async (page: Page): Promise<void> => {
  await openPage(page, '/accounts', 'Accounts')
  await mockApi(page, [
    apiRoute<ReceivedShare[]>('GET', '/shares/received', [{ id: 501, account_id: 90, account_name: 'Ana Savings', owner_name: 'Ana', role: 'viewer', created_at: null }]),
    apiRoute<ReceivedHouseholdShare[]>('GET', '/shares/received/household', [{ id: 502, tag_id: 1, sharer_id: 7, sharer_name: 'Ben', created_at: null }]),
    apiRoute('DELETE', '/shares/received/501', {}),
    apiRoute('DELETE', '/shares/received/household/502', {}),
  ])
  await page.reload()
  await expect(page.getByTestId('shared-with-me')).toBeVisible({ timeout: READY_MS })
}

const QUESTIONS: readonly Question[] = [
  {
    name: 'mark as not purchased',
    method: 'PUT',
    path: /\/wishlist\/801$/,
    open: async (page) => {
      const items = [{ id: 801, user_id: household.user.id, name: 'Work laptop', estimated_cost: 90000, currency: 'PHP', priority: 'medium', is_purchased: true, payment_plan: 'one_time', created_at: '2026-01-01T00:00:00Z' }]
      await openPage(page, '/allocations?tab=wishlist', 'Plans')
      await mockApi(page, [apiRoute('GET', '/wishlist/', items), apiRoute('PUT', '/wishlist/801', items[0])])
      await page.reload()
      return () => page.getByRole('button', { name: 'Not purchased', exact: true }).click()
    },
  },
  {
    name: 'change a role',
    method: 'PATCH',
    path: /\/accounts\/\d+\/shares\/\d+$/,
    open: async (page) => {
      await signedShares(page)
      await mockApi(page, [apiRoute('PATCH', '/accounts/11/shares/311', {})])
      return () => chooseIn(page.getByTestId('share-row-role'), 'viewer')
    },
  },
  {
    name: 'remove a share',
    words: 'Working…',
    method: 'DELETE',
    path: /\/accounts\/\d+\/shares\/\d+$/,
    open: async (page) => {
      await signedShares(page)
      await mockApi(page, [apiRoute('DELETE', '/accounts/11/shares/311', {})])
      return () => page.getByTestId('share-remove').click()
    },
  },
  {
    name: 'remove a Household share',
    words: 'Working…',
    method: 'DELETE',
    path: /\/tags\/household\/shares\/\d+$/,
    open: async (page) => {
      await openPage(page, '/settings', 'Settings')
      await mockApi(page, [
        apiRoute<HouseholdShares>('GET', '/tags/household/shares', { tag_id: 1, shares: [{ id: 601, tag_id: 1, user_id: 2, display_name: 'Jun R.', created_at: null }] }),
        apiRoute('DELETE', '/tags/household/shares/601', {}),
      ])
      await page.reload()
      return () => page.getByTestId('household-share-remove').click()
    },
  },
  {
    name: 'leave a share',
    words: 'Working…',
    method: 'DELETE',
    path: /\/shares\/received\/501$/,
    open: async (page) => {
      await received(page)
      return () => page.getByTestId('shared-with-me-leave').click()
    },
  },
  {
    name: 'leave a Household',
    words: 'Working…',
    method: 'DELETE',
    path: /\/shares\/received\/household\/502$/,
    open: async (page) => {
      await received(page)
      return () => page.getByTestId('shared-with-me-household-leave').click()
    },
  },
  {
    name: 'delete a tag',
    words: 'Working…',
    method: 'DELETE',
    path: /\/tags\/42$/,
    open: async (page) => {
      await openPage(page, '/settings', 'Settings')
      await mockApi(page, [apiRoute('DELETE', '/tags/42', {})])
      return () => pickOnRow(page, 'tag Japan trip', 'Delete')
    },
  },
]

test.describe('questions say they are working (AC6)', () => {
  for (const question of QUESTIONS) {
    test(`questions say they are working: ${question.name}`, async ({ page }) => {
      const ask = await question.open(page)
      const held = await holdSaves(page, { ...question, open: () => Promise.reject(new Error('not a button')) })
      await ask()
      const box = page.getByTestId('confirm-dialog')
      const confirm = box.getByTestId('confirm-dialog-confirm')
      const before = await size(confirm)
      await confirm.click()
      // What saves says "Saving…", what removes says "Working…"; either way the button keeps its width.
      await expect(confirm).toHaveText(question.words ?? 'Saving…', { useInnerText: true })
      await expect(confirm).toHaveAccessibleName(question.words ?? 'Saving…')
      expect(await size(confirm), 'the same width and height').toEqual(before)
      expect(await spills(confirm), 'the working words stay inside the button').toEqual([])
      await expect(confirm).toHaveAttribute('aria-disabled', 'true')
      await expect(box.getByTestId('confirm-dialog-cancel')).toBeDisabled()
      await confirm.click({ force: true })
      await page.keyboard.press('Escape')
      await expect(box, 'the question stays until the reply').toBeVisible()
      await expect.poll(() => held.counted.sent).toBe(1)

      held.reply('refused')
      await expect(box.getByTestId('confirm-dialog-error')).toHaveText(/Refused by the test/)
      await expect(confirm).not.toHaveAttribute('aria-disabled', 'true')
      expect(held.counted.sent).toBe(1)
      // And it works when tried again.
      await confirm.click()
      await expect.poll(() => held.counted.sent).toBe(2)
      held.reply()
      await expect(box).toBeHidden()
    })
  }
})

/** The smallest side a finger can rely on. */
const TOUCH = 44

test.describe('touch targets in dialogs and menus (AC8)', () => {
  test.skip(({ hasTouch }) => !hasTouch, 'touch only')

  for (const target of TARGETS) {
    test(`touch targets in dialogs and menus: ${target.name}`, async ({ page }) => {
      const found = await target.reach(page)
      await expect(found.first()).toBeVisible()
      for (const control of await found.all()) {
        // To the middle of the screen, so neither bar lies over it.
        await control.evaluate((element) => element.scrollIntoView({ block: 'center' }))
        // Each edge's middle belongs to the control, so a press there works it; nothing lies over it.
        await expect
          .poll(() =>
            control.evaluate((element, min) => {
              const box = element.getBoundingClientRect()
              const points = [
                [box.left + 2, box.top + box.height / 2],
                [box.right - 2, box.top + box.height / 2],
                [box.left + box.width / 2, box.top + 2],
                [box.left + box.width / 2, box.bottom - 2],
              ]
              const missed = points.filter(([x, y]) => !element.contains(document.elementFromPoint(x, y)))
              return { wide: box.width >= min - 0.5, tall: box.height >= min - 0.5, missed: missed.length }
            }, TOUCH),
          )
          .toEqual({ wide: true, tall: true, missed: 0 })
      }
    })
  }
})

/** The base this ticket started from, where `DESKTOP_BOXES` was measured with a mouse. */
const BASE_COMMIT = '7108ff0f'
/**
 * Each control's size, and where it sits in its dialog, menu or page: `[left, top, width, height]`. A show and hide
 * arrow is left out of the width: its glyph is 5px or 7px wide by which fallback font the browser has at hand.
 */
function boxesOf(controls: Locator): Promise<number[][]> {
  return controls.evaluateAll((elements) =>
    elements.map((element) => {
      const box = element.getBoundingClientRect()
      const around = element.closest('[role="dialog"], [role="menu"]')?.getBoundingClientRect()
      const left = around ? box.left - around.left : box.left + window.scrollX
      const top = around ? box.top - around.top : box.top + window.scrollY
      const arrow = [...element.querySelectorAll('[aria-hidden="true"]')].find((part) => /^[▸▾]$/.test(part.textContent ?? ''))
      return [left, top, box.width - (arrow?.getBoundingClientRect().width ?? 0), box.height].map((n) => Math.round(n * 10) / 10)
    }),
  )
}

test.describe('mouse sizes unchanged (AC9)', () => {
  test.skip(({ hasTouch }) => hasTouch, 'mouse only')

  for (const target of TARGETS) {
    test(`mouse sizes unchanged: ${target.name}`, async ({ page }) => {
      const found = await target.reach(page)
      await expect(found.first()).toBeVisible()
      // The Animations setting came later (STU-1004), above what is measured on Settings.
      if (new URL(page.url()).pathname === '/settings') await withoutAnimationsCard(page)
      // Text settles in the app's own face before anything is measured.
      await page.evaluate(() => document.fonts.ready.then(() => undefined))
      const base = DESKTOP_BOXES[target.name]
      expect(base, `${target.name}: boxes recorded at ${BASE_COMMIT}`).toBeDefined()
      // The slow page's Reload moved with its line, which now sits at the head of the list's card (AC3): size only.
      const from = target.name === 'reload on a slow page' ? 2 : 0
      await expect
        .poll(async () => {
          const now = await boxesOf(found)
          const same = now.length === base.length && now.every((box, i) => box.every((n, k) => k < from || Math.abs(n - base[i][k]) <= 1))
          return same ? 'unchanged' : JSON.stringify(now)
        })
        .toBe('unchanged')
    })
  }
})

// The bar with its Add, the avatar menu and the back links came with the new navigation (STU-990); they are held to the
// same rules.
const inBars = 'nav a, nav button, [data-testid="page-avatar"] button, [data-testid$="-back"]'
/** What is under 44px in the bars, the avatar and the back link. */
const smallInBar = (page: Page): Promise<string[]> =>
  page.locator(inBars).filter({ visible: true }).evaluateAll((controls) =>
    controls.flatMap((control) => {
      const box = control.getBoundingClientRect()
      const name = (control.getAttribute('aria-label') ?? control.textContent ?? '').trim()
      return box.width < 43.5 || box.height < 43.5 ? [`tap target "${name}" is ${Math.round(box.width)} by ${Math.round(box.height)}`] : []
    }),
  )

test.describe('the bar holds the rules (STU-1003)', () => {
  test('the bar and the back links are within reach on every page', async ({ page }) => {
    test.skip(test.info().project.name !== 'phone', 'the 44px floor is for touch screens')
    await mockEveryPage(page)
    for (const width of [360, 1024]) {
      await page.setViewportSize({ width, height: 780 })
      for (const each of EVERY_PAGE) {
        await page.goto(each.url)
        await expect(page.locator('main h1'), each.name).toBeVisible({ timeout: READY_MS })
        await expect(addButton(page), `${each.name} at ${width}px has Add`).toBeVisible()
        await expect.poll(() => smallInBar(page), `${each.name} at ${width}px`).toEqual([])
      }
    }
  })

  test('the avatar menu offers three, on every page', async ({ page }) => {
    await mockEveryPage(page)
    for (const each of EVERY_PAGE) {
      await page.goto(each.url)
      await expect(page.locator('main h1'), each.name).toBeVisible({ timeout: READY_MS })
      await openAvatarMenu(page)
      await expect(page.getByRole('menuitem'), each.name).toHaveCount(3)
      // The menu's own items: what else a page draws is its own business.
      const items = await page.getByRole('menuitem').evaluateAll((all) => all.map((item) => item.getBoundingClientRect().height))
      if (test.info().project.name === 'phone') expect(Math.min(...items), each.name).toBeGreaterThanOrEqual(43.5)
      await page.keyboard.press('Escape')
      await expect(page.getByRole('menu')).toHaveCount(0)
    }
  })

  // Each press is answered within 400 ms, by the page asked for or by the sign, with its file held back.
  const MOVES: { name: string; from: string; file: string; to: string; press: (page: Page) => Promise<void> }[] = [
    { name: 'the Accounts tab', from: '/', file: 'Accounts', to: 'Accounts', press: (page) => tab(page, 'Accounts').click() },
    { name: 'the Activity tab', from: '/', file: 'Transactions', to: 'Activity', press: (page) => tab(page, 'Activity').click() },
    { name: 'the Plans tab', from: '/', file: 'Allocations', to: 'Plans', press: (page) => tab(page, 'Plans').click() },
    { name: 'the Forecast tab', from: '/', file: 'Forecast', to: 'Forecast', press: (page) => tab(page, 'Forecast').click() },
    { name: 'the Home tab', from: '/accounts', file: 'Home', to: 'Home', press: (page) => tab(page, 'Home').click() },
    {
      name: 'Settings in the avatar menu',
      from: '/',
      file: 'Settings',
      to: 'Settings',
      press: async (page) => {
        await openAvatarMenu(page)
        await page.getByRole('menuitem', { name: 'Settings', exact: true }).press('Enter')
      },
    },
    { name: 'the back link of an account', from: '/accounts/11', file: 'Accounts', to: 'Accounts', press: (page) => page.getByTestId('account-detail-back').click() },
    { name: 'the back link of a tag', from: `/tags/${tripTag.id}`, file: 'Settings', to: 'Settings', press: (page) => page.getByTestId('tag-summary-back').click() },
  ]
  for (const move of MOVES) {
    test(`the bar answers within 400 ms: ${move.name}`, async ({ page }) => {
      await page.clock.install({ time: HOUSEHOLD_NOW })
      await mockEveryPage(page)
      await page.goto(move.from)
      await expect(page.locator('main h1')).toBeVisible({ timeout: READY_MS })
      await page.waitForLoadState('networkidle')
      await page.clock.runFor(1000)
      const file = await holdFile(page, move.file)
      await pause(page)
      await move.press(page)
      await page.clock.runFor(400)
      // The page may be there already, its file fetched ahead of the press.
      await expect(page.getByText('Opening…').or(heading(page, move.to)).first()).toBeVisible({ timeout: 1_000 })
      await page.clock.resume()
      file.release()
      await expect(heading(page, move.to)).toBeVisible({ timeout: READY_MS })
    })
  }

  test('the bar answers within 400 ms: Add', async ({ page }) => {
    await page.clock.install({ time: HOUSEHOLD_NOW })
    await mockEveryPage(page)
    await page.goto('/')
    await expect(page.locator('main h1')).toBeVisible({ timeout: READY_MS })
    await page.waitForLoadState('networkidle')
    await page.clock.runFor(1000)
    const file = await holdFile(page, 'NewEntryForm')
    await pause(page)
    await addButton(page).click()
    await page.clock.runFor(400)
    const dialog = page.getByRole('dialog', { name: 'Add entry' })
    await expect(dialog.getByTestId('entry-form-outline')).toBeVisible({ timeout: 1_000 })
    await page.clock.resume()
    file.release()
    await expect(dialog.getByRole('button', { name: 'Save', exact: true })).toBeVisible({ timeout: READY_MS })
  })

  test('the theme switch and Sign out answer within 400 ms', async ({ page }) => {
    await page.clock.install({ time: HOUSEHOLD_NOW })
    await mockEveryPage(page)
    await mockApi(page, [apiRoute('POST', '/auth/logout', {})])
    await page.goto('/')
    await expect(page.locator('main h1')).toBeVisible({ timeout: READY_MS })
    await page.waitForLoadState('networkidle')
    await pause(page)
    const theme = await page.locator('html').getAttribute('data-theme')
    await openAvatarMenu(page)
    await page.getByRole('menuitem', { name: /theme$/ }).press('Enter')
    await page.clock.runFor(400)
    expect(await page.locator('html').getAttribute('data-theme')).not.toBe(theme)
    await openAvatarMenu(page)
    await page.getByRole('menuitem', { name: 'Sign out', exact: true }).press('Enter')
    await page.clock.runFor(400)
    await expect(page.getByRole('menu')).toHaveCount(0)
    await expect(page.locator('nav.safe-area-top')).toHaveCount(0, { timeout: 1_000 })
  })
})
