// STU-998: a window asks before what was changed in it is lost, however it is left, and at no other time. Every
// question the page shows is noted from its first script on, so that "no question" doesn't depend on when a test looks.
import { expect, test } from '@playwright/test'
import type { Locator, Page } from '@playwright/test'
import type { FullTransaction, InstallmentReview } from '@tally-trace/shared'
import { chooseAction, openFromList } from './support/accountPage'
import { chooseAccount, openAccountList } from './support/accountSelect'
import { expense, openActivity, rowById } from './support/activity'
import { addButton, endMoves } from './support/add'
import { CARD_ID, DIALOGS, RIDE_ID, chooseReceipt, closeDayReport, datesReport, openCase, openPage, pressOutside } from './support/dialogs'
import type { DialogCase } from './support/dialogs'
import { descriptionBox, entryForm, entryPanel, moreOptions, openMore, saveAnother, saveButton } from './support/entryForm'
import { bringIntoView, mockEntries, only, scrolls } from './support/entryDetails'
import { mockEveryPage } from './support/everyPage'
import { household, HOUSEHOLD_NOW, housingLoan, installmentReviewRoutes, minimumDuePreset, withLoan, withUnpostedRide } from './support/fixtures/household'
import { LATE, ownFrames } from './support/lateReplies'
import { addRoutes, apiRoute } from './support/mockApi'
import { endDoublePress, pressAt } from './support/press'
import { REFUSED, saveServer, saveToast, stopClock } from './support/saves'
import type { SaveServer, Try } from './support/saves'
import { SAVE_ACTIONS } from './support/saveActions'
import { LISTED, openMarkPaid } from './support/lists'
import { entryOf, heldInto, payServer } from './support/payments'
import type { PayServer } from './support/payments'
import { chooseIn, closeList, expectValue, fieldAfter, openList, valueOf } from './support/select'
import { openTagFilter, tagField } from './support/tagFilter'
import { pressCategory, saveButton as saveUsual, usualServer, usualWindow } from './support/usualWindow'
import { chooseFromRow, detailsWindow, DUE_URL, editEntry, expandDue, filterDue, pastDouble, pressRowAction } from './support/transactions'
import { ASKS, asked, discard, keepEditing, question, recordQuestions, watchWrites } from './support/unsaved'

test.use({ locale: 'en-US', timezoneId: 'Asia/Manila' })

const caseOf = (name: string): DialogCase => {
  const found = DIALOGS.find((d) => d.name === name)
  if (!found) throw new Error(`no window named ${name}`)
  return found
}
const amountIn = (panel: Locator): Locator => panel.getByRole('spinbutton').first()

/** Windows of the list that hold something else when opened another way. */
const OTHERS: readonly DialogCase[] = [
  {
    ...caseOf('transaction actions'),
    name: 'transaction actions, posting',
    ready: (page) => openPage(page, '/transactions', 'Activity', withUnpostedRide(household)),
    change: async (panel) => {
      await panel.getByRole('button', { name: 'Mark as posted' }).click()
      await amountIn(panel).fill('512')
    },
  },
  {
    ...caseOf('transaction form'),
    name: 'transaction form, a change',
    label: 'Edit entry',
    overlay: '.entry-overlay',
    ready: async (page) => {
      const api = await openPage(page, '/transactions', 'Activity')
      await page.locator(`[data-transaction-id="${RIDE_ID}"]`).getByTestId('row-open').first().click()
      return api
    },
    opener: (page) => page.getByTestId('transaction-details').getByRole('button', { name: 'Edit transaction' }),
    returns: (page) => page.locator(`[data-transaction-id="${RIDE_ID}"]`).getByTestId('row-open').first(),
  },
  {
    ...caseOf('loan payment'),
    name: 'loan payment, extra principal',
    label: /./,
    overlay: '.modal-backdrop',
    ready: async (page) => {
      const api = await openPage(page, '/accounts', 'Accounts', withLoan(household))
      await openFromList(page, housingLoan.name)
      return api
    },
    opener: (page) => page.getByRole('button', { name: 'Extra principal', exact: true }),
  },
  {
    ...caseOf('statement minimum'),
    name: 'statement due date',
    label: 'Enter the due date',
    overlay: '.modal-backdrop',
    ready: (page) => openPage(page, `/accounts/${CARD_ID}`, household.accounts.find((a) => a.id === CARD_ID)!.name),
    opener: (page) => page.getByRole('menuitem', { name: 'Enter the due date', exact: true }),
    change: (panel) => panel.locator('input[type="date"]').fill('2026-03-17'),
  },
]
/** The review as the list has it leaves nothing to choose. */
const withChoice = (d: DialogCase): DialogCase =>
  d.name !== 'installment review'
    ? d
    : {
        ...d,
        ready: async (page) => {
          const api = await d.ready(page)
          const [review] = installmentReviewRoutes()
          await addRoutes(page, [{ ...review, body: { ...(review.body as InstallmentReview), candidates: [{ occurrence_date: '2026-02-20', transactions: [{ id: 41, date: '2026-02-20', amount: 2500, is_posted: true, description: 'Laptop' }] }] } }])
          return api
        },
      }
const WINDOWS = [...DIALOGS.filter((d) => d.name !== 'question').map(withChoice), ...OTHERS]

const backTo = (page: Page, d: DialogCase): Locator => (d.returns ?? d.menu ?? d.opener)(page)
/** The buttons that close a window without saving, but for one of a small form in it. */
const closers = (panel: Locator): Locator => panel.getByRole('button', { name: /^(Close\b.*|Cancel|Show results)$/ })

for (const d of WINDOWS) {
  test(`asks before losing changes: ${d.name}`, async ({ page }) => {
    const questions = await recordQuestions(page)
    await d.ready(page)
    const sent = watchWrites(page)
    let panel = await openCase(page, d)
    const names = await closers(panel).evaluateAll((all) => all.map((el) => el.getAttribute('aria-label') ?? el.textContent ?? ''))
    expect(names.length, 'it can be closed by a button').toBeGreaterThan(0)
    for (const way of [...names.keys(), 'Escape'] as const) {
      if ((await panel.count()) === 0) panel = await openCase(page, d)
      await d.change?.(panel)
      await endDoublePress(page)
      if (way === 'Escape') await page.keyboard.press('Escape')
      else await closers(panel).nth(way).click()
      if (d.change) {
        await asked(page)
        await discard(page)
      }
      await expect(page.locator(d.overlay).getByRole(d.role, { name: d.label })).toHaveCount(0)
      await expect(backTo(page, d), 'the focus goes back').toBeFocused()
      expect(await questions.titles(), `${way}`).toEqual(d.change ? [ASKS] : [])
      if (d.returns) await d.ready(page)
    }
    expect(sent, 'nothing is sent').toEqual([])
  })
}

// ─── Leaving the page ───────────────────────────────────────────────────────────────────────────

const READY_MS = 15_000
const heading = (page: Page): Locator => page.locator('h1').filter({ visible: true })
const navTab = (page: Page, name: string): Locator => page.locator('nav').getByRole('link', { name, exact: true }).filter({ visible: true }).first()
const addressOf = (page: Page): string => page.url().replace(/^https?:\/\/[^/]+/, '')
const go = (page: Page, steps: number): Promise<void> => page.evaluate((by) => window.history.go(by), steps)
/** Where the page is in the list of visited pages, and how long that is. */
const visited = (page: Page): Promise<{ at: unknown; length: number }> =>
  page.evaluate(() => ({ at: (window.history.state as { __TSR_index?: unknown } | null)?.__TSR_index, length: window.history.length }))

/** Visits Home, Accounts, Activity, Plans and Forecast, and goes back to Activity, so there is a way to go on both sides. */
async function amongPages(page: Page): Promise<void> {
  await mockEveryPage(page)
  await page.goto('/')
  await expect(heading(page)).toHaveText('Home', { timeout: READY_MS })
  for (const name of ['Accounts', 'Activity', 'Plans', 'Forecast']) {
    await navTab(page, name).click()
    await expect(heading(page)).toHaveText(name)
  }
  await go(page, -2)
  await expect(heading(page)).toHaveText('Activity')
  await page.waitForLoadState('networkidle')
}

/** Types in a new entry's form, over the page on screen. */
async function typeEntry(page: Page): Promise<Locator> {
  await addButton(page).click()
  const panel = entryPanel(page)
  await descriptionBox(panel).fill('Pet')
  return descriptionBox(page.locator('.entry-overlay'))
}

const MOVES = [
  { how: 'Back', steps: -1, to: 'Accounts', back: 1 },
  { how: 'Forward', steps: 1, to: 'Plans', back: -1 },
  { how: 'two steps back at once', steps: -2, to: 'Home', back: 2 },
  { how: 'two steps forward at once', steps: 2, to: 'Forecast', back: -2 },
] as const

for (const { how, steps, to, back } of MOVES) {
  test(`leaving the page: ${how}`, async ({ page }) => {
    const questions = await recordQuestions(page)
    await amongPages(page)
    const before = await visited(page)
    const field = await typeEntry(page)
    await page.locator('main').evaluate((el) => el.setAttribute('data-same', ''))
    for (const time of ['once', 'again']) {
      await go(page, steps)
      await asked(page)
      expect(await questions.all(), time).toEqual([{ title: ASKS, at: '/transactions' }])
      expect(addressOf(page)).toBe('/transactions')
      await keepEditing(page)
      await expect(field).toHaveValue('Pet')
      await expect(heading(page)).toHaveText('Activity')
      await expect(page.locator('main[data-same]'), 'the page was not drawn anew').toHaveCount(1)
      expect(await visited(page), 'the visited pages are as before').toEqual(before)
    }
    await go(page, steps)
    await asked(page)
    await discard(page)
    await expect(heading(page)).toHaveText(to)
    await expect(page.locator('.entry-overlay')).toHaveCount(0)
    expect(await visited(page)).toEqual({ at: Number(before.at) + steps, length: before.length })
    await go(page, back)
    await expect(heading(page), 'and from there back').toHaveText('Activity')
    expect(await visited(page)).toEqual(before)
    await page.waitForLoadState('networkidle')
    expect(await questions.titles(), 'asked once for that').toEqual([ASKS])
    await expect(page.locator('.entry-overlay')).toHaveCount(0)
  })
}

test('leaving the page: several steps back in quick succession ask once', async ({ page }) => {
  const questions = await recordQuestions(page)
  await amongPages(page)
  const before = await visited(page)
  await typeEntry(page)
  await page.evaluate(() => {
    window.history.back()
    window.history.back()
  })
  await asked(page)
  await keepEditing(page)
  await page.waitForLoadState('networkidle')
  expect(await questions.titles()).toEqual([ASKS])
  expect(await visited(page)).toEqual(before)
  await expect(heading(page)).toHaveText('Activity')
})

/** Back and Forward pressed one after the other: each comes with the event of the one before, so while that is being put back. */
const FAST: readonly (readonly number[])[] = [[-1, -1], [1, 1], [-1, 1], [1, -1], [-1, -1, 1], [2, -1], [-2, 1]]
/** Before the page loads: tells which of the visited pages the browser has been on since `fast` was called. */
async function readyFast(page: Page): Promise<(moves: readonly number[]) => Promise<void>> {
  await page.addInitScript(() => {
    const at = window as unknown as { __next: number[]; __been: number[] }
    at.__next = []
    at.__been = []
    window.addEventListener('popstate', () => {
      at.__been.push((window.history.state as { __TSR_index: number }).__TSR_index)
      const steps = at.__next.shift()
      if (steps !== undefined) window.history.go(steps)
    })
  })
  return (moves) =>
    page.evaluate(([first, ...next]) => {
      Object.assign(window, { __next: next, __been: [] })
      window.history.go(first)
    }, moves)
}
const been = (page: Page): Promise<number[]> => page.evaluate(() => (window as unknown as { __been: number[] }).__been)
/** The page farthest from `here` that these presses go to, which is where "Discard changes" goes. */
function farthest(moves: readonly number[], here: number): number {
  let [at, far] = [here, here]
  for (const steps of moves) {
    at += steps
    if (Math.abs(at - here) > Math.abs(far - here)) far = at
  }
  return far
}
const NAMES = ['Home', 'Accounts', 'Activity', 'Plans', 'Forecast']

for (const lists of [true, false])
  for (const moves of FAST) {
    const how = `${moves.join(' then ')}${lists ? '' : ', in a browser without a list of its pages'}`
    /** Moves, and is back where it was. Without the list that takes the time the moves may take. */
    const andBack = async (page: Page, fast: (moves: readonly number[]) => Promise<void>, before: unknown): Promise<void> => {
      await fast(moves)
      if (!lists) {
        await expect.poll(async () => (await been(page)).length).toBe(moves.length)
        await page.clock.runFor(100)
      }
      // Those that end where they began need no move back.
      const ends = moves.reduce((sum, one) => sum + one, 0)
      await expect.poll(async () => (await been(page)).length).toBeGreaterThanOrEqual(moves.length + (ends === 0 ? 0 : 1))
      await expect.poll(() => visited(page)).toEqual(before)
    }
    const ready = async (page: Page) => {
      const questions = await recordQuestions(page)
      const fast = await readyFast(page)
      await page.clock.install({ time: HOUSEHOLD_NOW })
      if (!lists) await page.addInitScript(() => Object.defineProperty(window, 'navigation', { value: undefined }))
      await amongPages(page)
      const field = await typeEntry(page)
      await page.locator('main').evaluate((el) => el.setAttribute('data-same', ''))
      await endMoves(page)
      // However slow the machine is, the moves come in quick succession.
      await stopClock(page)
      return { questions, fast, field, before: await visited(page) }
    }
    const asItWas = async (page: Page, field: Locator): Promise<void> => {
      expect(addressOf(page)).toBe('/transactions')
      await expect(field).toHaveValue('Pet')
      await expect(page.locator('main[data-same]'), 'the page was not drawn anew').toHaveCount(1)
    }

    test(`leaving the page: ${how} in quick succession`, async ({ page }) => {
      const { questions, fast, field, before } = await ready(page)
      const here = Number(before.at)
      await andBack(page, fast, before)
      await asked(page)
      await keepEditing(page)
      await asItWas(page, field)
      expect(await questions.titles(), 'asked once').toEqual([ASKS])
      await andBack(page, fast, before)
      await asked(page)
      const to = farthest(moves, here)
      await discard(page)
      await expect(heading(page)).toHaveText(NAMES[to])
      expect(await visited(page)).toEqual({ at: to, length: before.length })
      expect(await questions.titles()).toEqual([ASKS])
    })

    test(`back during a question: ${how} in quick succession`, async ({ page }) => {
      const { questions, fast, field, before } = await ready(page)
      await page.keyboard.press('Escape')
      await asked(page)
      await andBack(page, fast, before)
      await expect(question(page)).toHaveCount(0)
      await asItWas(page, field)
      expect(await questions.titles(), 'only the one that was open').toEqual([ASKS])
      // The next Back asks again.
      await page.clock.runFor(DOUBLE_MS)
      await fast([-1])
      if (!lists) {
        await expect.poll(async () => (await been(page)).length).toBe(1)
        await page.clock.runFor(100)
      }
      await asked(page)
      expect(await visited(page)).toEqual(before)
      expect(await questions.titles()).toEqual([ASKS])
    })
  }

for (const lists of [true, false])
  for (const [times, drops] of [['once', 1], ['every time', 99]] as const)
    test(`leaving the page: the move back is dropped ${times}${lists ? '' : ', in a browser without a list of its pages'}, and a fresh Back works`, async ({ page }) => {
      const questions = await recordQuestions(page)
      await page.clock.install({ time: HOUSEHOLD_NOW })
      await page.addInitScript((has) => {
        const at = window as unknown as { __drops: number; navigation?: { traverseTo: (key: string) => unknown } }
        at.__drops = 0
        if (!has) Object.defineProperty(window, 'navigation', { value: undefined })
        const go = window.history.go.bind(window.history)
        window.history.go = (steps) => {
          if (at.__drops > 0) at.__drops -= 1
          else go(steps)
        }
        if (!at.navigation) return
        const to = at.navigation.traverseTo.bind(at.navigation)
        at.navigation.traverseTo = (key) => {
          if (at.__drops === 0) return to(key)
          at.__drops -= 1
          // The one that is dropped is never answered, and each of the many is refused.
          const answer = at.__drops === 0 ? new Promise(() => undefined) : Promise.reject(new Error('refused'))
          return { committed: answer, finished: answer }
        }
      }, lists)
      await amongPages(page)
      const before = await visited(page)
      const field = await typeEntry(page)
      await endMoves(page)
      await stopClock(page)
      /** Lets a little time pass, again and again, so that what the browser does comes between. */
      const comes = (): Promise<void> =>
        expect
          .poll(async () => {
            await page.clock.runFor(100)
            return question(page).count()
          }, { intervals: [50], timeout: READY_MS })
          .toBe(1)
      // The person's own move, and then the drops.
      await page.evaluate((n) => {
        window.history.go(-1)
        Object.assign(window, { __drops: n })
      }, drops)
      await expect.poll(async () => (await visited(page)).at).toBe(Number(before.at) - 1)
      if (drops === 1) {
        await comes()
        await asked(page)
        expect(await visited(page)).toEqual(before)
        await keepEditing(page)
        expect(await questions.titles()).toEqual([ASKS])
      } else {
        // More than all the moves back may take together.
        await page.clock.runFor(10_000)
        await page.evaluate(() => void Object.assign(window, { __drops: 0 }))
      }
      expect(await questions.titles()).toEqual([])
      await expect(field).toHaveValue('Pet')
      await go(page, -1)
      await comes()
      await asked(page)
      expect(await visited(page)).toEqual(before)
      expect(await questions.titles()).toEqual([ASKS])
      await discard(page)
      await expect(heading(page)).toHaveText(drops === 1 ? 'Accounts' : 'Home')
    })

test('leaving the page: with nothing changed it goes at once', async ({ page }) => {
  const questions = await recordQuestions(page)
  await amongPages(page)
  await addButton(page).click()
  await expect(descriptionBox(entryPanel(page))).toBeVisible()
  await page.goBack()
  await expect(heading(page)).toHaveText('Accounts')
  await expect(page.locator('.entry-overlay')).toHaveCount(0)
  expect(await questions.titles()).toEqual([])
})

test('leaving the page: from a window opened from the dashboard', async ({ page }) => {
  const questions = await recordQuestions(page)
  await mockEveryPage(page)
  const found = household.transactions.find((t): t is FullTransaction => t.view !== 'limited' && t.id === RIDE_ID)
  await addRoutes(page, [apiRoute<FullTransaction>('GET', `/transactions/${RIDE_ID}`, found!)])
  await page.goto('/accounts')
  await expect(heading(page)).toHaveText('Accounts', { timeout: READY_MS })
  await navTab(page, 'Home').click()
  await expect(heading(page)).toHaveText('Home')
  /** Follows the link to an entry, as the old one on Home did. */
  const openRide = async (): Promise<Locator> => {
    await page.evaluate((id) => {
      const at = (window.history.state as { __TSR_index: number }).__TSR_index
      window.history.pushState({ __TSR_index: at + 1, __TSR_key: 'ride', key: 'ride' }, '', `/transactions?edit=${id}&from=dashboard`)
    }, RIDE_ID)
    const description = descriptionBox(page.locator('.entry-overlay'))
    await expect(description).toHaveValue('Grab to Makati', { timeout: READY_MS })
    await expect.poll(() => addressOf(page)).toBe('/transactions')
    return description
  }
  const ride = await openRide()
  const before = await visited(page)
  await ride.fill('Pet')
  await page.goBack()
  await asked(page)
  expect((await questions.all()).map(({ at }) => at)).toEqual([addressOf(page)])
  expect(new URL(page.url()).pathname).toBe('/transactions')
  await keepEditing(page)
  expect(await visited(page)).toEqual(before)
  await page.goBack()
  await asked(page)
  await discard(page)
  await expect(heading(page)).toHaveText('Home')
  expect(await visited(page), 'one step, not two').toEqual({ at: Number(before.at) - 1, length: before.length })
  await page.waitForLoadState('networkidle')
  await expect(heading(page)).toHaveText('Home')
  // Closed by its Close, it goes back to Home once more, as before.
  await (await openRide()).fill('Pet')
  await page.locator('.entry-overlay').getByRole('button', { name: 'Close', exact: true }).click()
  await asked(page)
  await discard(page)
  await expect(heading(page)).toHaveText('Home')
  expect(await visited(page)).toEqual({ at: Number(before.at) - 1, length: before.length })
  expect(await questions.titles()).toEqual([ASKS, ASKS])
})

// ─── Back during a question ─────────────────────────────────────────────────────────────────────

test('back during a question: over a window that is unsaved it means Keep editing', async ({ page }) => {
  const questions = await recordQuestions(page)
  await page.clock.install({ time: HOUSEHOLD_NOW })
  await amongPages(page)
  const before = await visited(page)
  const field = await typeEntry(page)
  await page.keyboard.press('Escape')
  await asked(page)
  await endMoves(page)
  await stopClock(page)
  for (const steps of [-1, 1]) {
    await go(page, steps)
    await expect(question(page)).toHaveCount(0)
    await expect(field).toHaveValue('Pet')
    await expect.poll(() => visited(page)).toEqual(before)
    await expect(heading(page)).toHaveText('Activity')
    // The next one, not in quick succession, asks again.
    await page.clock.runFor(DOUBLE_MS)
    await go(page, steps)
    await asked(page)
    await page.clock.runFor(DOUBLE_MS)
  }
  expect(await questions.titles()).toEqual([ASKS, ASKS, ASKS])
})

/** A question of another kind over a window that is unsaved: the details of an entry with a receipt chosen. */
async function deleteOverReceipt(page: Page): Promise<Locator> {
  await navTab(page, 'Activity').click()
  await page.waitForLoadState('networkidle')
  await page.locator(`[data-transaction-id="${RIDE_ID}"]`).getByTestId('row-open').first().click()
  const details = page.getByTestId('transaction-details-overlay')
  await chooseReceipt(details)
  await details.getByRole('button', { name: 'Delete transaction' }).click()
  await expect(question(page).getByRole('heading')).toHaveText(/^Delete/)
  return details
}
const chosenFile = (details: Locator): Promise<number> => details.getByTestId('receipt-file').evaluate((el) => (el as HTMLInputElement).files?.length ?? 0)

test('back during a question: over a Delete question it is that question that closes', async ({ page }) => {
  const questions = await recordQuestions(page)
  await amongPages(page)
  const sent = watchWrites(page)
  const details = await deleteOverReceipt(page)
  const before = await visited(page)
  await page.goBack()
  await expect(question(page)).toHaveCount(0)
  await expect.poll(() => visited(page)).toEqual(before)
  expect(await chosenFile(details)).toBe(1)
  expect(sent).toEqual([])
  await page.waitForLoadState('networkidle')
  expect(await questions.titles(), 'only its own').toHaveLength(1)
})

test('back during a question: nothing happens while it is at work', async ({ page }) => {
  const questions = await recordQuestions(page)
  const d = caseOf('share account')
  await d.ready(page)
  let answer: () => void = () => undefined
  const held = new Promise<void>((resolve) => (answer = resolve))
  await page.route(/\/accounts\/\d+\/shares\/\d+$/, async (route) => {
    await held
    return route.fulfill({ status: 422, json: { detail: REFUSED } })
  })
  const share = await openCase(page, d)
  await d.change?.(share)
  await share.getByRole('button', { name: 'Remove' }).first().click()
  const before = await visited(page)
  const at = addressOf(page)
  await question(page).getByTestId('confirm-dialog-confirm').click()
  const working = question(page).getByTestId('confirm-dialog-cancel')
  await expect(working).toBeDisabled()
  await page.goBack()
  await expect.poll(() => visited(page)).toEqual(before)
  await expect(working).toBeDisabled()
  expect(addressOf(page)).toBe(at)
  answer()
  await expect(question(page)).toContainText(REFUSED)
  await working.click()
  await expect(share.getByTestId('share-email')).toHaveValue('lia@example.com')
  expect(await questions.titles()).toHaveLength(1)
})

// ─── Links and View ─────────────────────────────────────────────────────────────────────────────

test('leaving the page: a link in the window', async ({ page }) => {
  const questions = await recordQuestions(page)
  await mockEveryPage(page, { ...household, tags: [] })
  await page.goto('/forecast')
  await expect(heading(page)).toHaveText('Forecast', { timeout: READY_MS })
  const before = await visited(page)
  await addButton(page).click()
  const panel = entryPanel(page)
  await descriptionBox(panel).fill('Pet')
  await openMore(panel)
  const link = panel.getByRole('link', { name: 'Settings' })
  await link.click()
  await asked(page)
  expect(await questions.all()).toEqual([{ title: ASKS, at: '/forecast' }])
  await expect(heading(page)).toHaveText('Forecast')
  await keepEditing(page)
  expect(await visited(page)).toEqual(before)
  await expect(descriptionBox(panel)).toHaveValue('Pet')
  await expect(link).toBeFocused()
  await link.click()
  await discard(page)
  await expect(heading(page)).toHaveText('Settings')
  await expect(page.locator('.entry-overlay')).toHaveCount(0)
  expect((await visited(page)).at).toBe(Number(before.at) + 1)
  await page.goBack()
  await expect(heading(page)).toHaveText('Forecast')
  await page.goForward()
  await expect(heading(page)).toHaveText('Settings')
  expect(await questions.titles()).toEqual([ASKS])
})

// ─── Saves ──────────────────────────────────────────────────────────────────────────────────────

const RIDE = household.transactions.find((t): t is FullTransaction => t.view !== 'limited' && t.id === RIDE_ID)!
/** What the server makes of each: a row that is in Activity's list, so View has something to show. */
const savedAs = ({ method }: Try): { status: number; json: unknown } => ({ status: method === 'POST' ? 201 : 200, json: RIDE })

async function withServer(page: Page, url = '/forecast'): Promise<SaveServer> {
  await mockEveryPage(page)
  await addRoutes(page, [apiRoute<FullTransaction>('GET', `/transactions/${RIDE_ID}`, RIDE)])
  const server = await saveServer(page, savedAs)
  await page.clock.install({ time: HOUSEHOLD_NOW })
  await page.goto(url)
  await expect(heading(page)).toBeVisible({ timeout: READY_MS })
  await page.waitForLoadState('networkidle')
  return server
}
const toastState = (page: Page): Locator => page.getByTestId('save-toast-state')
const overlay = (page: Page): Locator => page.locator('.entry-overlay')
async function fillEntry(page: Page, name = 'Lunch with Lia'): Promise<Locator> {
  await addButton(page).click()
  const form = entryForm(page)
  await descriptionBox(form).fill(name)
  await chooseAccount(form, 'account_id', 'GCash')
  await form.locator('#transaction-amount').fill('420.5')
  return form
}
/** An entry whose save was refused after its form had closed, so its toast has it. */
async function refusedToast(page: Page, server: SaveServer): Promise<void> {
  const form = await fillEntry(page)
  server.reply = 'refused'
  const reply = server.hold()
  await saveButton(form).click()
  await expect.poll(() => server.tries.length).toBe(1)
  await page.keyboard.press('Escape')
  await expect(overlay(page)).toHaveCount(0)
  await reply()
  await expect(toastState(page)).toHaveText('Not saved')
  server.reply = 'saved'
}
const editToast = (page: Page): Locator => saveToast(page).getByTestId('save-toast-edit')

test('leaving the page: View in a toast', async ({ page }) => {
  const questions = await recordQuestions(page)
  const server = await withServer(page)
  await saveButton(await fillEntry(page)).click()
  await expect(overlay(page)).toHaveCount(0)
  await expect(toastState(page)).toHaveText('Saved')
  const before = await visited(page)
  const field = await typeEntry(page)
  await saveToast(page).getByTestId('save-toast-view').click()
  await asked(page)
  await expect(page.locator('[data-toast-host]'), 'a toast is no way round the question').toHaveAttribute('inert', '')
  await keepEditing(page)
  await expect(field).toHaveValue('Pet')
  expect(addressOf(page)).toBe('/forecast')
  expect(await visited(page)).toEqual(before)
  await expect(saveToast(page).getByTestId('save-toast-view'), 'the toast is as it was').toBeVisible()
  await saveToast(page).getByTestId('save-toast-view').click()
  await discard(page)
  await expect(heading(page)).toHaveText('Activity')
  await expect(overlay(page)).toHaveCount(0)
  await expect(page.locator(`[data-transaction-id="${RIDE_ID}"]`).first()).toBeInViewport()
  expect(await questions.all()).toEqual([{ title: ASKS, at: '/forecast' }, { title: ASKS, at: '/forecast' }])
  expect(server.tries).toHaveLength(1)
  await page.goBack()
  await expect(heading(page)).toHaveText('Forecast')
})

test('leaving the page: View in a toast marks nothing later once editing goes on', async ({ page }) => {
  await withServer(page)
  await saveButton(await fillEntry(page)).click()
  await expect(overlay(page)).toHaveCount(0)
  await expect(toastState(page)).toHaveText('Saved')
  await typeEntry(page)
  await saveToast(page).getByTestId('save-toast-view').click()
  await keepEditing(page)
  await page.keyboard.press('Escape')
  await discard(page)
  // Every row that is ever marked from here on.
  await page.evaluate(() => {
    const marked: string[] = []
    ;(window as unknown as { __marked: string[] }).__marked = marked
    new MutationObserver(() => {
      for (const row of document.querySelectorAll('[data-highlighted]')) marked.push(row.textContent ?? '')
    }).observe(document, { childList: true, subtree: true, attributes: true, attributeFilter: ['data-highlighted'] })
  })
  const marked = (): Promise<string[]> => page.evaluate(() => (window as unknown as { __marked: string[] }).__marked)
  await page.locator('nav').getByRole('link', { name: 'Activity', exact: true }).filter({ visible: true }).first().click()
  await expect(page.locator(`[data-transaction-id="${RIDE_ID}"]`).first()).toBeVisible()
  await page.waitForLoadState('networkidle')
  expect(await marked()).toEqual([])
  // The same press with nothing to lose does mark it.
  await saveToast(page).getByTestId('save-toast-view').click()
  await expect.poll(async () => (await marked()).length).toBeGreaterThan(0)
})

// ─── A choice in a list (STU-999) ───────────────────────────────────────────────────────────────

test('a choice in a list: wishlist item', async ({ page }) => {
  const questions = await recordQuestions(page)
  const add = page.getByRole('button', { name: 'Add wishlist item', exact: true })
  await openPage(page, '/allocations?tab=wishlist', 'Plans')
  const form = page.locator('.modal-backdrop').filter({ has: page.locator('#wishlist-currency') })
  const field = form.locator('#wishlist-currency')
  const close = async (): Promise<void> => {
    await endDoublePress(page)
    await closers(form).first().click()
  }
  await add.click()
  const first = await valueOf(field)
  // Opened, gone through and closed, it is no change. Nor is its own row, or another and the first again.
  await openList(field)
  await page.keyboard.press('ArrowDown')
  await closeList(field)
  await chooseIn(field, first)
  await close()
  await expect(form).toHaveCount(0)
  await endDoublePress(page)
  await add.click()
  await chooseIn(field, 'USD')
  await chooseIn(field, first)
  await close()
  await expect(form).toHaveCount(0)
  expect(await questions.titles()).toEqual([])

  await endDoublePress(page)
  await add.click()
  await chooseIn(field, 'USD')
  await close()
  await asked(page)
  await keepEditing(page)
  await expectValue(field, 'USD')
  await close()
  await asked(page)
  await discard(page)
  await expect(form).toHaveCount(0)
  expect(await questions.titles()).toEqual([ASKS, ASKS])
})

/** Every other window that holds values and has a list, as it opens. */
const CHOICES: readonly [name: string, open: (page: Page) => Promise<Locator>, field: (form: Locator) => Locator, value: string | { index: number }][] = [
  [
    'transaction form',
    async (page) => {
      await openPage(page, '/transactions', 'Activity', LISTED)
      await addButton(page).click()
      await openMore(entryPanel(page))
      return page.locator('.entry-overlay')
    },
    (form) => form.locator('#transaction-budget-entry'),
    '990',
  ],
  [
    'recurring form',
    async (page) => {
      await openPage(page, '/allocations', 'Plans', LISTED)
      await page.getByRole('button', { name: 'Add recurring entry', exact: true }).click()
      return page.locator('.modal-backdrop').last()
    },
    (form) => form.locator('[data-field="cadence"]'),
    'weekly',
  ],
  [
    'savings goal',
    async (page) => {
      await openPage(page, '/allocations?tab=savings', 'Plans')
      await page.getByRole('button', { name: 'Add savings goal', exact: true }).click()
      return page.locator('.modal-backdrop').last()
    },
    (form) => form.locator('#allocation-currency'),
    'USD',
  ],
  ['Mark paid', openMarkPaid, (form) => form.getByTestId('mark-paid-occurrence'), '2026-04-10'],
  [
    'account form',
    async (page) => {
      await openPage(page, '/accounts', 'Accounts')
      await page.getByRole('button', { name: 'Add account', exact: true }).click()
      return page.locator('.modal-backdrop').last()
    },
    (form) => form.locator('#account-form-type'),
    'savings',
  ],
  [
    'category form',
    async (page) => {
      await openPage(page, '/settings', 'Settings')
      await page.getByRole('button', { name: 'Add category', exact: true }).click()
      return page.locator('.modal-backdrop').last()
    },
    (form) => fieldAfter(form, 'Type'),
    'income',
  ],
]

for (const [name, open, fieldIn, value] of CHOICES)
  test(`a choice in a list: ${name}`, async ({ page }) => {
    const questions = await recordQuestions(page)
    const close = async (form: Locator): Promise<void> => {
      await endDoublePress(page)
      await closers(form).first().click()
    }
    let form = await open(page)
    let field = fieldIn(form)
    const first = await valueOf(field)
    // Opened, gone through and closed, it is no change. Nor is a pick of its own row.
    await openList(field)
    await page.keyboard.press('ArrowDown')
    await closeList(field)
    if (first !== '') await chooseIn(field, first)
    await close(form)
    await expect(field).toHaveCount(0)
    expect(await questions.titles()).toEqual([])

    form = await open(page)
    field = fieldIn(form)
    await chooseIn(field, value)
    const picked = await valueOf(field)
    expect(picked).not.toBe(first)
    await close(form)
    await asked(page)
    await keepEditing(page)
    await expectValue(field, picked)
    await close(form)
    await asked(page)
    await discard(page)
    await expect(field).toHaveCount(0)
  })

for (const [path, heading] of [['/', 'Home'], ['/transactions', 'Activity']] as const)
  test(`a choice in a list: Filters, ${heading}`, async ({ page }) => {
    const questions = await recordQuestions(page)
    await openPage(page, path, heading)
    await openTagFilter(page)
    await chooseIn(tagField(page), { index: 1 })
    await endDoublePress(page)
    await page.keyboard.press('Escape')
    await expect(page.locator('.modal-backdrop')).toHaveCount(0)
    expect(await questions.titles()).toEqual([])
  })

// ─── Not a change ───────────────────────────────────────────────────────────────────────────────

/** Closes the window each way, one after the other, and none asks. */
async function neverAsks(page: Page, d: DialogCase, touch: (panel: Locator) => Promise<void>): Promise<void> {
  const questions = await recordQuestions(page)
  await d.ready(page)
  const sent = watchWrites(page)
  for (const way of ['its button', 'Escape']) {
    const panel = await openCase(page, d)
    await touch(panel)
    await endDoublePress(page)
    if (way === 'Escape') await page.keyboard.press('Escape')
    else await closers(panel).first().click()
    await expect(panel).toHaveCount(0)
    if (d.returns) await d.ready(page)
  }
  expect(await questions.titles()).toEqual([])
  expect(sent).toEqual([])
}

for (const d of WINDOWS.filter((one) => one.change))
  test(`not a change: ${d.name} opened and closed`, ({ page }) => neverAsks(page, d, () => Promise.resolve()))

/** The same amount, with its cents or without: 1500.00 and 1500. */
async function writtenAnotherWay(field: Locator): Promise<void> {
  await expect(field).toHaveValue(/\d/)
  const written = await field.inputValue()
  const other = written === String(Number(written)) ? Number(written).toFixed(2) : String(Number(written))
  expect(other).not.toBe(written)
  await field.fill(other)
  await expect(field).toHaveValue(other)
}

const UNDONE: readonly [window: string, what: string, touch: (panel: Locator) => Promise<void>][] = [
  ['transaction form', 'a list opened and left', async (panel) => {
    await openAccountList(panel, 'account_id')
    await panel.page().keyboard.press('Escape')
    await expect(panel).toBeVisible()
  }],
  ['transaction form', 'More options opened', openMore],
  ['transaction form', 'typed and taken out again', async (panel) => {
    await descriptionBox(panel).fill('Pet')
    await descriptionBox(panel).fill('')
  }],
  ['transaction form', 'another kind chosen and the first again', async (panel) => {
    await panel.getByRole('button', { name: 'Income', exact: true }).click()
    await panel.getByRole('button', { name: 'Expense', exact: true }).click()
  }],
  ['transaction form', 'a tag put on and taken off', async (panel) => {
    await openMore(panel)
    const tag = panel.getByRole('group', { name: 'Tags' }).getByRole('button').first()
    await tag.click()
    await tag.click()
  }],
  ['quick balances', 'an account moved and moved back', async (panel) => {
    await panel.locator('[data-testid^="quick-balance-move-later-"]').first().click()
    await panel.locator('[data-testid^="quick-balance-move-earlier-"]:not([disabled])').first().click()
  }],
  ['usual spending', 'the slider moved and moved back', async (panel) => {
    const slider = panel.getByRole('slider', { name: 'Compared with usual' })
    await slider.press('ArrowRight')
    await slider.press('ArrowLeft')
  }],
  ['share account', 'an email typed and taken out again', async (panel) => {
    await panel.getByTestId('share-email').fill('lia@example.com')
    await panel.getByTestId('share-email').fill('')
  }],
  ['account form', 'Loan chosen and the first type again', async (panel) => {
    const type = panel.getByLabel('Account type')
    const first = await valueOf(type)
    await chooseIn(type, 'loan')
    await expect(panel.getByText('Loan terms', { exact: true })).toBeVisible()
    await chooseIn(type, first)
  }],
  ['card payment', 'the amount written another way', (panel) => writtenAnotherWay(panel.getByTestId('card-pay-amount'))],
  ['transaction actions, posting', 'the amount written another way', async (panel) => {
    await panel.getByRole('button', { name: 'Mark as posted' }).click()
    await writtenAnotherWay(amountIn(panel))
  }],
  ['transaction actions, posting', 'the small form opened', (panel) => panel.getByRole('button', { name: 'Mark as posted' }).click()],
  ['transaction actions, posting', 'the small form changed and left by its own Cancel', async (panel) => {
    await panel.getByRole('button', { name: 'Mark as posted' }).click()
    await amountIn(panel).fill('512')
    await panel.getByRole('button', { name: 'Cancel', exact: true }).click()
    await expect(panel.getByRole('spinbutton')).toHaveCount(0)
  }],
]
for (const [name, what, touch] of UNDONE)
  test(`not a change: ${name}, ${what}`, ({ page }) => neverAsks(page, WINDOWS.find((d) => d.name === name)!, touch))

for (const { of, over, open } of [
  { of: 'mark paid', over: { kind: 'bill' }, open: (row: Locator) => pressRowAction(row, 'due-posted') },
  // On a bank account (STU-1020): the amount of a fixed bill, and of one marked as varying.
  { of: 'mark paid for a fixed bill', over: {}, open: (row: Locator) => chooseFromRow(row, 'Change amount or account') },
  { of: 'mark paid for a varying bill', over: { billing_kind: 'bill' }, open: (row: Locator) => pressRowAction(row, 'due-mark-paid') },
] as const)
  test(`not a change: ${of}, the amount written another way`, async ({ page }) => {
    const questions = await recordQuestions(page)
    await payServer(page, { held: [], debts: [], entries: [{ entry: entryOf(BILL.name, BILL.amount, BILL.day, over), days: [{ day: BILL.day }, { day: '2026-04-10' }] }] })
    await page.goto(DUE_URL)
    await expandDue(page)
    await filterDue(page, 'due')
    await open(page.getByTestId('due-panel-due').getByTestId('due-row').filter({ hasText: BILL.name }))
    await writtenAnotherWay(page.getByTestId('mark-paid-amount'))
    await page.keyboard.press('Escape')
    await expect(page.getByTestId('mark-paid-dialog')).toHaveCount(0)
    expect(await questions.titles()).toEqual([])
  })

test('not a change: recurring entry form, the last payment written another way', async ({ page }) => {
  const questions = await recordQuestions(page)
  const entries = household.entries.map((e) => (e.view === 'full' && e.name === 'Maynilad water' ? { ...e, end_mode: 'after_occurrences' as const, max_occurrences: 12, final_amount: 700 } : e))
  await openPage(page, '/allocations', 'Plans', { ...household, entries })
  await editEntry(page, 'Maynilad water')
  const panel = page.getByRole('dialog').last()
  const last = panel.locator('[data-field="final_amount"]')
  await writtenAnotherWay(last)
  await page.keyboard.press('Escape')
  await expect(panel).toHaveCount(0)
  expect(await questions.titles()).toEqual([])
})

/** The form of a card with a rule for its minimum. */
async function openCardForm(page: Page, rule = minimumDuePreset.rule): Promise<Locator> {
  const accounts = household.accounts.map((one) => (one.id === CARD_ID ? { ...one, minimum_due_rule: rule } : one))
  await openPage(page, '/accounts', 'Accounts', { ...household, accounts })
  await openFromList(page, accounts.find(({ id }) => id === CARD_ID)!.name)
  await chooseAction(page, 'Edit account')
  return page.getByRole('dialog').last()
}
test("not a change: account form, a card's least payment written another way", async ({ page }) => {
  const questions = await recordQuestions(page)
  const panel = await openCardForm(page)
  await panel.getByRole('button', { name: 'Show details' }).click()
  await writtenAnotherWay(panel.getByTestId('minimum-due-floor'))
  await page.keyboard.press('Escape')
  await expect(panel).toHaveCount(0)
  expect(await questions.titles()).toEqual([])
})
test("not a change: account form, a card's least payment changed and changed back, with one in another currency", async ({ page }) => {
  const questions = await recordQuestions(page)
  const panel = await openCardForm(page, { ...minimumDuePreset.rule, floor: { PHP: '500', USD: '10' } })
  await panel.getByRole('button', { name: 'Show details' }).click()
  const least = panel.getByTestId('minimum-due-floor')
  await expect(least).toHaveValue('500')
  await least.fill('600')
  await least.fill('500')
  await page.keyboard.press('Escape')
  await expect(panel).toHaveCount(0)
  expect(await questions.titles()).toEqual([])
})
test('not a change: account form, an account made a loan and its own type again', async ({ page }) => {
  const questions = await recordQuestions(page)
  const panel = await openCardForm(page)
  const type = panel.getByLabel('Account type')
  await chooseIn(type, 'loan')
  await expect(panel.getByText('Loan terms', { exact: true })).toBeVisible()
  await chooseIn(type, 'credit')
  await page.keyboard.press('Escape')
  await expect(panel).toHaveCount(0)
  expect(await questions.titles()).toEqual([])
})

for (const { name, tick, path, report, days } of [
  // Its dates are changed first, since nothing is confirmed before that, and changed back after.
  { name: 'statement dates', tick: 'statement-dates-ack', path: '**/statements/2026-02-20/dates', report: { ...datesReport, needs_acknowledgement: true }, days: ['2026-02-21', '2026-02-20'] },
  { name: 'closing day', tick: 'close-day-ack', path: '**/closing-day', report: { ...closeDayReport, past_statements: [{ old_close: '2026-02-20', new_close: '2026-02-24', moved_in: [31], moved_out: [] }] }, days: null },
])
  test(`not a change: ${name}, a tick that confirms`, async ({ page }) => {
    const questions = await recordQuestions(page)
    const d = caseOf(name)
    await d.ready(page)
    await page.route(path, (route) => route.fulfill({ json: report }))
    const panel = await openCase(page, d)
    const day = panel.getByTestId('statement-dates-close')
    if (days) await day.fill(days[0])
    await panel.getByTestId(tick).check()
    if (days) await day.fill(days[1])
    await closers(panel).first().click()
    await expect(panel).toHaveCount(0)
    expect(await questions.titles()).toEqual([])
  })

test('not a change: one of two tags taken off and put on again', ({ page }) => {
  const d = WINDOWS.find((one) => one.name === 'transaction form, a change')!
  const both = { ...household, transactions: household.transactions.map((t) => (t.id === RIDE_ID ? { ...t, tags: household.tags } : t)) }
  const ready: DialogCase['ready'] = async () => {
    const api = await openPage(page, '/transactions', 'Activity', both)
    await page.locator(`[data-transaction-id="${RIDE_ID}"]`).getByTestId('row-open').first().click()
    return api
  }
  return neverAsks(page, { ...d, ready }, async (panel) => {
    // On a phone it is where Edit was.
    await pastDouble(moreOptions(panel))
    await openMore(panel)
    const on = panel.getByRole('group', { name: 'Tags' }).locator('[aria-pressed="true"]')
    await expect(on).toHaveCount(2)
    const name = await on.first().innerText()
    const tag = panel.getByRole('group', { name: 'Tags' }).getByRole('button', { name })
    await tag.click()
    await expect(on).toHaveCount(1)
    await tag.click()
    await expect(on).toHaveCount(2)
  })
})

test('not a change: accounts and tags that come after it has opened', async ({ page }) => {
  const questions = await recordQuestions(page)
  await mockEveryPage(page)
  let release: () => void = () => undefined
  const held = new Promise<void>((resolve) => (release = resolve))
  let waiting = 0
  await page.route(/\/api\/v1\/(accounts|tags|categories)\/(\?|$)/, async (route) => {
    waiting += 1
    await held
    return route.fallback()
  })
  await page.goto('/forecast')
  await expect(heading(page)).toHaveText('Forecast', { timeout: READY_MS })
  await addButton(page).click()
  await expect.poll(() => waiting).toBeGreaterThan(0)
  release()
  await expect(descriptionBox(entryPanel(page))).toBeVisible()
  await page.waitForLoadState('networkidle')
  await page.keyboard.press('Escape')
  await expect(overlay(page)).toHaveCount(0)
  expect(await questions.titles()).toEqual([])
})

// ─── A reply right after or before a press (STU-1028) ───────────────────────────────────────────

/** Lets the comparison come that waited for the clock, and the clock go on. */
async function clockGoesOn(page: Page): Promise<void> {
  await page.clock.runFor(100)
  await page.clock.resume()
}

for (const form of LATE) {
  test(`not a change: a reply right after a press, ${form.name}`, async ({ page }) => {
    await ownFrames(page)
    const questions = await recordQuestions(page)
    const { panel, letGo, shows } = await form.open(page)
    await stopClock(page)
    await page.keyboard.press('Shift')
    letGo()
    await shows()
    await clockGoesOn(page)
    await page.keyboard.press('Escape')
    await expect(panel.or(question(page)).getByRole('heading', { level: 2 }), 'it closes and asks nothing').toHaveText([])
    expect(await questions.titles()).toEqual([])
  })
  test(`asks before losing changes: a reply right after a change, ${form.name}`, async ({ page }) => {
    await ownFrames(page)
    const { panel, letGo, shows } = await form.open(page)
    await stopClock(page)
    await form.change(page, panel)
    letGo()
    await shows()
    await form.changed(panel)
    await clockGoesOn(page)
    await page.keyboard.press('Escape')
    await asked(page)
  })
  // The store tells the page of a reply only with the next frame. A press before that had what the reply brought drawn
  // after it, as if it were its own.
  test(`not a change: a reply right before a press, ${form.name}`, async ({ page }) => {
    const frames = await ownFrames(page)
    const questions = await recordQuestions(page)
    const { panel, letGo, reply, shows } = await form.open(page)
    await stopClock(page)
    await frames.hold()
    letGo()
    await frames.takenIn(reply)
    await page.keyboard.press('Shift')
    await shows()
    await frames.go()
    await clockGoesOn(page)
    await page.keyboard.press('Escape')
    await expect(panel.or(question(page)).getByRole('heading', { level: 2 }), 'it closes and asks nothing').toHaveText([])
    expect(await questions.titles()).toEqual([])
  })
  test(`asks before losing changes: a reply right before a change, ${form.name}`, async ({ page }) => {
    const frames = await ownFrames(page)
    const { panel, letGo, reply, shows } = await form.open(page)
    await stopClock(page)
    await frames.hold()
    letGo()
    await frames.takenIn(reply)
    await form.change(page, panel)
    await shows()
    await form.changed(panel)
    await frames.go()
    await clockGoesOn(page)
    await page.keyboard.press('Escape')
    await asked(page)
  })
}

// The browser has the new text or tick in the page before the app hears of it. Drawing the reply then would undo it.
const late = (name: string): (typeof LATE)[number] => LATE.find((form) => form.name === name)!
for (const [name, field] of [['card payment', 'card-pay-amount'], ['mark paid', 'mark-paid-amount']] as const)
  test(`asks before losing changes: a reply right before text that no key brings, ${name}`, async ({ page }) => {
    const frames = await ownFrames(page)
    const { panel, letGo, reply, shows } = await late(name).open(page)
    const amount = panel.getByTestId(field)
    await amount.focus()
    await amount.evaluate((el: HTMLInputElement) => el.select())
    await stopClock(page)
    await frames.hold()
    letGo()
    await frames.takenIn(reply)
    await page.keyboard.insertText('7')
    await expect(amount).toHaveValue('7')
    await frames.go()
    await shows()
    await expect(amount).toHaveValue('7')
    await clockGoesOn(page)
    await page.keyboard.press('Escape')
    await asked(page)
  })
test('asks before losing changes: a reply right before a tick that no press brings', async ({ page }) => {
  const frames = await ownFrames(page)
  const { panel, letGo, reply, shows } = await late('mark paid').open(page)
  await chooseAccount(panel, 'mark-paid-pay-from', 'GCash')
  const tick = panel.getByTestId('mark-paid-make-entry-account')
  await expect(tick).not.toBeChecked()
  await stopClock(page)
  await frames.hold()
  letGo()
  await frames.takenIn(reply)
  await tick.evaluate((el: HTMLInputElement) => el.click())
  await expect(tick).toBeChecked()
  await frames.go()
  await shows()
  await expect(tick).toBeChecked()
  await clockGoesOn(page)
  await page.keyboard.press('Escape')
  await asked(page)
})
for (const [how, press] of [['Enter', (button: Locator) => button.press('Enter')], ['a press', (button: Locator) => button.click()]] as const)
  test(`saves once: a reply right before ${how} on Pay`, async ({ page }) => {
    const frames = await ownFrames(page)
    const { panel, letGo, reply } = await late('card payment').open(page)
    let sent = 0
    page.on('request', (request) => void (request.method() === 'POST' && (sent += 1)))
    await stopClock(page)
    await frames.hold()
    letGo()
    await frames.takenIn(reply)
    await press(panel.getByTestId('card-pay-submit'))
    await expect.poll(() => sent).toBe(1)
    await frames.go()
    await clockGoesOn(page)
    await expect(panel).toHaveCount(0)
    expect(sent).toBe(1)
  })

test('asks before losing changes: another reply right after a change', async ({ page }) => {
  await ownFrames(page)
  await mockEveryPage(page)
  let letGo: () => void = () => undefined
  const held = new Promise<void>((resolve) => (letGo = resolve))
  await page.route(/\/api\/v1\/forecast\/timeline/, async (route) => {
    await held
    return route.fallback()
  })
  await page.goto('/forecast')
  await expect(heading(page)).toHaveText('Forecast', { timeout: READY_MS })
  await addButton(page).click()
  const field = descriptionBox(entryPanel(page))
  await field.focus()
  await stopClock(page)
  await page.keyboard.down('P')
  await expect(field).toHaveValue('P')
  await expect(page.getByTestId('forecast-outline')).toHaveCount(1)
  letGo()
  await expect(page.getByTestId('forecast-outline')).toHaveCount(0)
  await clockGoesOn(page)
  await page.keyboard.press('Escape')
  await asked(page)
})

// ─── Keep editing ───────────────────────────────────────────────────────────────────────────────

for (const [by, answer] of [
  ['its button', keepEditing],
  ['Escape', (page: Page) => page.keyboard.press('Escape')],
  ['a press outside it', pressOutside],
] as const)
  test(`keep editing by ${by} leaves the window as it was`, async ({ page }) => {
    const questions = await recordQuestions(page)
    await page.setViewportSize({ width: page.viewportSize()!.width, height: 480 })
    await openPage(page, '/transactions', 'Activity')
    await addButton(page).click()
    const panel = entryPanel(page)
    await descriptionBox(panel).fill('Pet')
    await openMore(panel)
    const last = panel.getByRole('switch', { name: 'Posted' })
    await last.focus()
    /** How far each part of the window is scrolled. */
    const scrolled = (): Promise<number[]> => overlay(page).evaluate((el) => [el, ...el.querySelectorAll('*')].map((one) => one.scrollTop).filter((top) => top > 0))
    await expect.poll(async () => (await scrolled()).length, 'it is scrolled').toBeGreaterThan(0)
    const before = await scrolled()
    await page.keyboard.press('Escape')
    await asked(page)
    await answer(page)
    await expect(question(page)).toHaveCount(0)
    await expect(last).toBeFocused()
    expect(await scrolled()).toEqual(before)
    await expect(descriptionBox(panel)).toHaveValue('Pet')
    expect(await questions.titles()).toEqual([ASKS])
  })

test('keep editing: one question at a time', async ({ page }) => {
  const questions = await recordQuestions(page)
  await openPage(page, '/transactions', 'Activity')
  await addButton(page).click()
  const panel = entryPanel(page)
  await descriptionBox(panel).fill('Pet')
  // Twice in the same instant.
  await panel.getByRole('button', { name: 'Close', exact: true }).evaluate((el) => {
    const close = el as HTMLButtonElement
    close.click()
    close.click()
  })
  await asked(page)
  await keepEditing(page)
  await page.waitForLoadState('networkidle')
  await expect(question(page)).toHaveCount(0)
  expect(await questions.titles()).toEqual([ASKS])
})

// ─── The question over an entry's details ───────────────────────────────────────────────────────

/** The longest a double press takes (doublePress.ts). */
const DOUBLE_MS = 500
const DETAILS_ID = 9951
const button = (at: Locator, name: string): Locator => at.getByRole('button', { name, exact: true })

/** Opens the details of an entry that isn't posted, on a small phone, where all of the window scrolls. */
async function openShort(page: Page, height = 480): Promise<{ panel: Locator; sent: string[] }> {
  const permissions = only('can_edit', 'can_delete', 'can_post', 'can_revert')
  const row = expense(DETAILS_ID, '2026-03-12', 'Printer ink', { is_posted: false, permissions })
  await page.setViewportSize({ width: 320, height })
  await page.clock.install({ time: HOUSEHOLD_NOW })
  await mockEntries(page, [row, ...Array.from({ length: 12 }, (_, i) => expense(DETAILS_ID + 1 + i, '2026-03-12', 'Printer ink', { permissions }))])
  await page.route(`**/api/v1/transactions/${DETAILS_ID}*`, (route) => (route.request().method() === 'GET' ? route.fallback() : route.fulfill({ json: { ...row, is_posted: true } })))
  const sent = watchWrites(page)
  await openActivity(page)
  await page.waitForLoadState('networkidle')
  await rowById(page, DETAILS_ID).getByTestId('row-open').click()
  const panel = detailsWindow(page)
  await button(panel, 'Mark as posted').click()
  await amountIn(panel).fill('95')
  await endMoves(page)
  await expect.poll(() => scrolls(page)).toBe('all of it')
  return { panel, sent }
}
const middleOf = async (at: Locator): Promise<{ x: number; y: number }> => {
  const box = (await at.boundingBox())!
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 }
}
/** Scrolls `under` to the height of the question's `name`. Gives a place that is on both. */
async function bringUnder(page: Page, under: Locator, name: string): Promise<{ x: number; y: number }> {
  await page.keyboard.press('Escape')
  await asked(page)
  await endMoves(page)
  const over = (await button(question(page), name).boundingBox())!
  await page.keyboard.press('Escape')
  await expect(question(page)).toHaveCount(0)
  const y = over.y + over.height / 2
  await under.evaluate((el, to) => {
    let part: HTMLElement | null = el as HTMLElement
    while (part && part.scrollHeight <= part.clientHeight) part = part.parentElement
    const box = el.getBoundingClientRect()
    if (part) part.scrollTop += (box.top + box.bottom) / 2 - to
  }, y)
  const box = (await under.boundingBox())!
  const [left, right] = [Math.max(box.x, over.x), Math.min(box.x + box.width, over.x + over.width)]
  expect(right - left, 'one lies under the other').toBeGreaterThan(20)
  expect(Math.abs(box.y + box.height / 2 - y), 'at the same height').toBeLessThan(5)
  return { x: (left + right) / 2, y }
}

for (const way of ['mouse', 'finger'] as const) {
  test(`keep editing by a double press by ${way}: Save under it sends nothing, and works right after`, async ({ page }) => {
    const { panel, sent } = await openShort(page)
    const at = await bringUnder(page, button(panel, 'Save posted amount'), 'Keep editing')
    await stopClock(page)
    await page.keyboard.press('Escape')
    await asked(page)
    // The question has been read, so only its answer starts the time.
    await page.clock.runFor(DOUBLE_MS)
    await pressAt(page, way, at)
    await expect(question(page)).toHaveCount(0)
    await pressAt(page, way, at)
    await page.clock.runFor(DOUBLE_MS)
    await expect(amountIn(panel)).toHaveValue('95')
    expect(sent).toEqual([])
    await pressAt(page, way, at)
    // One alone, so the other was not sent late.
    await expect.poll(() => sent).toEqual([`PUT /transactions/${DETAILS_ID}`])
  })

  test(`asks before losing changes: by a double press by ${way}, whose second is no answer`, async ({ page }) => {
    const { panel, sent } = await openShort(page, 320)
    const at = await bringUnder(page, button(panel, 'Edit transaction'), 'Discard changes')
    await stopClock(page)
    await pressAt(page, way, at)
    await asked(page)
    await pressAt(page, way, at)
    await page.clock.runFor(DOUBLE_MS)
    await asked(page)
    await pressAt(page, way, at)
    await expect(question(page)).toHaveCount(0)
    await expect(entryForm(page)).toHaveCount(1)
    expect(sent).toEqual([])
  })
}

for (const [way, press] of [
  ['the keyboard', (at: Locator) => at.press('Enter')],
  // As a screen reader presses: a click of no place.
  ['a screen reader', (at: Locator) => at.evaluate((el) => (el as HTMLElement).click())],
] as const)
  test(`keep editing by a double press: Save by ${way} right after sends one`, async ({ page }) => {
    const { panel, sent } = await openShort(page)
    const at = await bringUnder(page, button(panel, 'Save posted amount'), 'Keep editing')
    // No time passes from here on.
    await stopClock(page)
    await page.keyboard.press('Escape')
    await asked(page)
    await pressAt(page, 'mouse', at)
    await expect(question(page)).toHaveCount(0)
    await pressAt(page, 'mouse', at)
    await expect(amountIn(panel)).toHaveValue('95')
    expect(sent).toEqual([])
    await press(button(panel, 'Save posted amount'))
    await expect.poll(() => sent).toEqual([`PUT /transactions/${DETAILS_ID}`])
    await page.waitForLoadState('networkidle')
    expect(sent).toHaveLength(1)
  })

test('asks before losing changes: a press right after counts when it is elsewhere, or after a key', async ({ page }) => {
  const { panel } = await openShort(page)
  const edit = button(panel, 'Edit transaction')
  await edit.scrollIntoViewIfNeeded()
  const from = await middleOf(edit)
  // No time passes from here on, so every press comes right after the one before.
  await stopClock(page)
  await pressAt(page, 'mouse', from)
  await asked(page)
  const keep = await middleOf(button(question(page), 'Keep editing'))
  expect(Math.hypot(keep.x - from.x, keep.y - from.y), 'they are apart').toBeGreaterThan(30)
  await pressAt(page, 'mouse', keep)
  await expect(question(page)).toHaveCount(0)
  await page.keyboard.press('Escape')
  await asked(page)
  await pressAt(page, 'mouse', keep)
  await expect(question(page)).toHaveCount(0)
  // And so do two in one place, once there was a press elsewhere.
  const said = panel.getByText('Verify the received amount', { exact: false })
  await bringIntoView(said)
  await said.evaluate((el) => el.addEventListener('click', () => el.setAttribute('data-clicks', String(Number(el.getAttribute('data-clicks') ?? 0) + 1))))
  const on = await middleOf(said)
  await pressAt(page, 'mouse', on)
  await pressAt(page, 'mouse', on)
  await expect(said).toHaveAttribute('data-clicks', '2')
  await expect(amountIn(panel)).toHaveValue('95')
})

test('leaving the page: an answer right after one, with Back between them, counts', async ({ page }) => {
  await page.clock.install({ time: HOUSEHOLD_NOW })
  await amongPages(page)
  await typeEntry(page)
  await endMoves(page)
  // No time passes from here on.
  await stopClock(page)
  for (let time = 0; time < 2; time += 1) {
    await go(page, -1)
    await asked(page)
    await pressAt(page, 'mouse', await middleOf(button(question(page), 'Keep editing')))
    await expect(question(page)).toHaveCount(0)
  }
  await expect(heading(page)).toHaveText('Activity')
})

test('keep editing on a short screen, where all of the window scrolls: it stays where it was', async ({ page }) => {
  const { panel } = await openShort(page)
  const edit = button(panel, 'Edit transaction')
  await edit.scrollIntoViewIfNeeded()
  const before = await middleOf(edit)
  await edit.click()
  await asked(page)
  await keepEditing(page)
  await expect(edit).toBeFocused()
  await endMoves(page)
  expect(await middleOf(edit)).toEqual(before)
  await expect(amountIn(panel)).toHaveValue('95')
})

test('keep editing after a press that was held: the window is let go of', async ({ page }) => {
  const { panel } = await openShort(page)
  const frame = panel.locator('[data-testid="transaction-details"]').locator('xpath=..')
  const edit = button(panel, 'Edit transaction')
  await edit.scrollIntoViewIfNeeded()
  const { x, y } = await middleOf(edit)
  await page.mouse.move(x, y)
  await page.mouse.down()
  await expect(frame).toHaveCSS('position', 'fixed')
  // The question comes while the button is down, and the press is then let go of over it.
  await page.keyboard.press('Escape')
  await asked(page)
  await page.mouse.up()
  await page.clock.runFor(DOUBLE_MS)
  await asked(page)
  await expect(frame).not.toHaveCSS('position', 'fixed')
  await page.keyboard.press('Escape')
  await expect(question(page)).toHaveCount(0)
  await expect(amountIn(panel)).toHaveValue('95')
})

// ─── A press outside ────────────────────────────────────────────────────────────────────────────

for (const d of WINDOWS.filter((one) => one.change))
  test(`press outside: ${d.name} ${d.outside ? 'asks' : 'stays'}`, async ({ page }) => {
    const questions = await recordQuestions(page)
    await d.ready(page)
    const panel = await openCase(page, d)
    await d.change?.(panel)
    const focused = await page.evaluateHandle(() => document.activeElement)
    await pressOutside(page)
    if (d.outside) {
      await asked(page)
      await keepEditing(page)
      await expect(panel).toBeVisible()
      expect(await page.evaluate((was) => was !== document.body && document.activeElement === was, focused), 'the focus is where it was').toBe(true)
      await pressOutside(page)
      await discard(page)
      await expect(panel).toHaveCount(0)
      expect(await questions.titles()).toEqual([ASKS, ASKS])
    } else {
      // By now an answer to the press would be on the page.
      await panel.getByRole('button').first().focus()
      await expect(panel).toBeVisible()
      expect(await questions.titles()).toEqual([])
    }
  })

// ─── After a refusal ────────────────────────────────────────────────────────────────────────────

test('refused entries: refused in the form, it asks', async ({ page }) => {
  const server = await withServer(page)
  const form = await fillEntry(page)
  server.reply = 'refused'
  await saveButton(form).click()
  await expect(form.getByRole('alert')).toContainText(REFUSED)
  await page.keyboard.press('Escape')
  await asked(page)
  await discard(page)
  await expect(overlay(page)).toHaveCount(0)
  await expect(saveToast(page)).toHaveCount(0)
  expect(server.tries).toHaveLength(1)
})

test('refused entries: opened from its toast it asks though nothing was touched', async ({ page }) => {
  const questions = await recordQuestions(page)
  const server = await withServer(page)
  await refusedToast(page, server)
  await editToast(page).click()
  const field = descriptionBox(overlay(page))
  await expect(field).toHaveValue('Lunch with Lia')
  await expect(saveToast(page)).toHaveCount(0)
  await page.keyboard.press('Escape')
  await asked(page)
  await keepEditing(page)
  // Whatever is changed, until it is saved.
  await field.fill('')
  await field.fill('Lunch with Lia')
  await overlay(page).getByRole('button', { name: 'Close', exact: true }).click()
  await asked(page)
  await keepEditing(page)
  await saveButton(overlay(page)).click()
  await expect(overlay(page)).toHaveCount(0)
  await expect.poll(() => server.made.length).toBe(1)
  // The next one starts anew.
  await questions.titles()
  await addButton(page).click()
  await expect(field).toHaveValue('')
  await page.keyboard.press('Escape')
  await expect(overlay(page)).toHaveCount(0)
  expect(await questions.titles()).toEqual([])
})

const HELD = { id: 9201, name: 'Card payment on hold', amount: 1500, day: '2026-03-08' }
const BILL = { name: 'Rent', amount: 1500, day: '2026-03-10' }
const PAYMENTS = [
  {
    kind: 'a held payment',
    books: () => ({ entries: [], debts: [], held: [heldInto(HELD.id, HELD.day, HELD.name, HELD.amount, CARD_ID)] }),
    open: async (page: Page) => {
      await filterDue(page, 'not-posted')
      await page.getByTestId('due-row').filter({ hasText: HELD.name }).getByTestId('due-mark-posted').click()
    },
    window: detailsWindow,
    save: (page: Page) => detailsWindow(page).getByRole('button', { name: 'Save posted amount' }),
  },
  {
    kind: 'a bill',
    books: () => ({ held: [], debts: [], entries: [{ entry: entryOf(BILL.name, BILL.amount, BILL.day), days: [{ day: BILL.day }, { day: '2026-04-10' }] }] }),
    open: async (page: Page) => {
      await filterDue(page, 'due')
      await chooseFromRow(page.getByTestId('due-panel-due').getByTestId('due-row').filter({ hasText: BILL.name }), 'Change amount or account')
      await expect(page.getByTestId('mark-paid-date')).toBeVisible()
    },
    window: (page: Page) => page.getByTestId('mark-paid-dialog'),
    save: (page: Page) => page.getByTestId('mark-paid-submit'),
  },
]
for (const { kind, books, open, window, save } of PAYMENTS)
  test(`refused entries: ${kind} opened from its toast asks though nothing was touched`, async ({ page }) => {
    const server: PayServer = await payServer(page, books())
    await page.goto(DUE_URL)
    await expandDue(page)
    await open(page)
    server.reply = 'refused'
    const reply = server.hold()
    await save(page).click()
    await expect.poll(() => server.tries.length).toBe(1)
    if ((await window(page).count()) > 0) await page.keyboard.press('Escape')
    await expect(window(page)).toHaveCount(0)
    await reply()
    await editToast(page).click()
    await expect(save(page)).toBeVisible()
    await page.keyboard.press('Escape')
    await asked(page)
    await keepEditing(page)
    await expect(window(page)).toBeVisible()
    await page.keyboard.press('Escape')
    await discard(page)
    await expect(window(page)).toHaveCount(0)
    expect(server.tries).toHaveLength(1)
    expect(server.recorded).toEqual([])
  })

/** An entry's change that was refused because the entry had been changed elsewhere, and its toast. */
async function outdatedToast(page: Page): Promise<SaveServer> {
  const server = await withServer(page, `/transactions?edit=${RIDE_ID}`)
  const amount = overlay(page).locator('#transaction-amount')
  await amount.fill('77', { timeout: READY_MS })
  server.reply = 'changed'
  const reply = server.hold()
  await saveButton(overlay(page)).click()
  await expect.poll(() => server.tries.length).toBe(1)
  await page.keyboard.press('Escape')
  await expect(overlay(page)).toHaveCount(0)
  await reply()
  await expect(saveToast(page).getByTestId('save-toast-load-latest')).toBeVisible()
  server.reply = 'saved'
  return server
}

test('refused entries: Load the latest asks only after a change', async ({ page }) => {
  const questions = await recordQuestions(page)
  await outdatedToast(page)
  await saveToast(page).getByTestId('save-toast-load-latest').click()
  const amount = overlay(page).locator('#transaction-amount')
  await expect(amount).toHaveValue(String(RIDE.amount))
  await page.keyboard.press('Escape')
  await expect(overlay(page)).toHaveCount(0)
  expect(await questions.titles()).toEqual([])
  await page.locator(`[data-transaction-id="${RIDE_ID}"]`).getByTestId('row-open').first().click()
  await page.getByTestId('transaction-details').getByRole('button', { name: 'Edit transaction' }).click()
  await amount.fill('78')
  await page.keyboard.press('Escape')
  await asked(page)
})

// ─── While and after saving ─────────────────────────────────────────────────────────────────────

for (const [when, reply, state] of [
  ['with the reply held', 'saved', 'Saved'],
  ['with the reply held, which then is a refusal', 'refused', 'Not saved'],
  ['with the reply held, and none comes', 'dropped', 'Not confirmed'],
] as const)
  test(`while and after saving: ${when}, the form closes without a question`, async ({ page }) => {
    const questions = await recordQuestions(page)
    const server = await withServer(page)
    const form = await fillEntry(page)
    await page.waitForLoadState('networkidle')
    await stopClock(page)
    server.reply = reply
    const answer = server.hold()
    await saveButton(form).click()
    await expect.poll(() => server.tries.length).toBe(1)
    await page.keyboard.press('Escape')
    await expect(overlay(page)).toHaveCount(0)
    await answer()
    await expect(toastState(page)).toHaveText(state)
    expect(await questions.titles()).toEqual([])
    expect(server.tries, 'sent once').toHaveLength(1)
  })

test('while and after saving: at Saved the form closes without a question', async ({ page }) => {
  const questions = await recordQuestions(page)
  const server = await withServer(page)
  const form = await fillEntry(page)
  await page.waitForLoadState('networkidle')
  await stopClock(page)
  await saveButton(form).click()
  await expect(form.getByRole('button', { name: /Saved$/ })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(overlay(page)).toHaveCount(0)
  await expect(toastState(page)).toHaveText('Saved')
  expect(await questions.titles()).toEqual([])
  expect(server.made).toHaveLength(1)
})

test('while and after saving: after no answer the form closes without a question', async ({ page }) => {
  const questions = await recordQuestions(page)
  const server = await withServer(page)
  const form = await fillEntry(page)
  server.reply = 'dropped'
  await saveButton(form).click()
  await expect(form.getByRole('alert')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(overlay(page)).toHaveCount(0)
  await expect(toastState(page)).toHaveText('Not confirmed')
  expect(await questions.titles()).toEqual([])
  expect(server.tries).toHaveLength(1)
})

/** Presses "Save, add another" with the clock stopped, and lets the reply come. */
async function addAnother(page: Page, meanwhile?: (form: Locator) => Promise<void>): Promise<Locator> {
  const server = await withServer(page)
  const form = await fillEntry(page)
  await page.waitForLoadState('networkidle')
  await stopClock(page)
  const answer = server.hold()
  await saveAnother(form).click()
  await expect.poll(() => server.tries.length).toBe(1)
  await meanwhile?.(form)
  await answer()
  await expect(form.getByTestId('save-and-add-another')).toHaveText(/Saved$/)
  return form
}

test('while and after saving: Save, add another leaves an empty form that asks nothing', async ({ page }) => {
  const questions = await recordQuestions(page)
  const form = await addAnother(page)
  await expect(descriptionBox(form)).toHaveValue('')
  await page.keyboard.press('Escape')
  await expect(overlay(page)).toHaveCount(0)
  expect(await questions.titles()).toEqual([])
})

test('while and after saving: a field typed for the next one asks, also while Saved shows', async ({ page }) => {
  const form = await addAnother(page, (open) => descriptionBox(open).fill('Coffee'))
  await expect(descriptionBox(form)).toHaveValue('Coffee')
  await page.keyboard.press('Escape')
  await asked(page)
  await keepEditing(page)
  await expect(form.getByTestId('save-and-add-another')).toHaveText(/Saved$/)
  await descriptionBox(form).fill('')
  await page.keyboard.press('Escape')
  await expect(overlay(page), 'taken out again, it is the empty form').toHaveCount(0)
})

test('while and after saving: a field typed once it has cleared asks, also while Saved shows', async ({ page }) => {
  const form = await addAnother(page)
  await form.locator('#transaction-amount').fill('90')
  await page.keyboard.press('Escape')
  await asked(page)
  await expect(overlay(page).getByTestId('save-and-add-another')).toHaveText(/Saved$/)
})

const FORMS = ['add account', 'edit account', 'add recurring entry', 'edit recurring entry']
/** Opens one of those, types in it, and saves it with the reply held. */
async function saveHeld(page: Page, name: string): Promise<{ panel: Locator; field: Locator; typed: string; sent: string[]; answer: (as: { status: number; json: unknown } | 'saved') => void }> {
  const action = actionOf(name)
  const { button, field, typed } = await action.open(page)
  let answer: (as: { status: number; json: unknown } | 'saved') => void = () => undefined
  const reply = new Promise<{ status: number; json: unknown } | 'saved'>((resolve) => (answer = resolve))
  await page.route((url) => action.path.test(url.pathname), async (route) => {
    if (route.request().method() !== action.method) return route.fallback()
    const as = await reply
    return as === 'saved' ? route.fallback() : route.fulfill(as)
  })
  const sent = watchWrites(page)
  await button.click()
  await expect.poll(() => sent).toHaveLength(1)
  return { panel: page.getByRole('dialog').last(), field: field!, typed: typed!, sent, answer }
}

for (const name of FORMS) {
  test(`while and after saving: ${name}, what is typed after the press asks, and all of it after a refusal`, async ({ page }) => {
    const questions = await recordQuestions(page)
    const { panel, field, typed, sent, answer } = await saveHeld(page, name)
    await field.fill('Typed since')
    await page.keyboard.press('Escape')
    await asked(page)
    await keepEditing(page)
    await expect(field).toHaveValue('Typed since')
    await field.fill(typed)
    answer({ status: 422, json: { detail: REFUSED } })
    await expect(panel).toContainText(REFUSED)
    expect(await questions.titles()).toEqual([ASKS])
    await page.keyboard.press('Escape')
    await asked(page)
    expect(sent, 'sent once').toHaveLength(1)
  })

  test(`while and after saving: ${name}, what was sent closes without a question`, async ({ page }) => {
    const questions = await recordQuestions(page)
    const { panel, field, typed, sent, answer } = await saveHeld(page, name)
    // Typed and taken out again.
    await field.fill('Typed since')
    await field.fill(typed)
    await page.keyboard.press('Escape')
    await expect(panel).toHaveCount(0)
    answer('saved')
    await page.waitForLoadState('networkidle')
    expect(await questions.titles()).toEqual([])
    expect(sent).toHaveLength(1)
  })
}

test('while and after saving: a form that closes once it is saved takes its question with it', async ({ page }) => {
  const questions = await recordQuestions(page)
  const { panel, field, answer } = await saveHeld(page, 'add account')
  await field.fill('Typed since')
  await page.keyboard.press('Escape')
  await asked(page)
  answer('saved')
  await expect(page.locator('.modal-backdrop')).toHaveCount(0)
  await expect(panel).toHaveCount(0)
  await expect(question(page)).toHaveCount(0)
  // And nothing of it is left: the next one asks for itself.
  await page.getByRole('button', { name: 'Add account', exact: true }).click()
  await field.fill('Pet')
  await page.keyboard.press('Escape')
  await asked(page)
  await discard(page)
  await expect(panel).toHaveCount(0)
  expect(await questions.titles()).toEqual([ASKS, ASKS])
})

const actionOf = (name: string): (typeof SAVE_ACTIONS)[number] => SAVE_ACTIONS.find((one) => one.name === name)!

test('while and after saving: the recurring form that stays with a note', async ({ page }) => {
  const questions = await recordQuestions(page)
  const action = actionOf('autopay follow-up')
  const { button, field } = await action.open(page)
  await page.route((url) => action.path.test(url.pathname), (route) => route.fulfill({ status: 422, json: { detail: REFUSED } }))
  const panel = page.getByRole('dialog').last()
  await button.click()
  await expect(panel.getByTestId('recurring-settlement-note')).toContainText(REFUSED)
  // Changed since: that is what can be lost.
  await field!.fill('Water, again')
  await page.keyboard.press('Escape')
  await asked(page)
  await keepEditing(page)
  expect(await questions.titles()).toEqual([ASKS])
  await field!.fill('Water')
  await page.keyboard.press('Escape')
  await expect(panel).toHaveCount(0)
  expect(await questions.titles()).toEqual([])
})

test('while and after saving: Share once an email is added', async ({ page }) => {
  const questions = await recordQuestions(page)
  const { button } = await actionOf('share an account').open(page)
  await button.click()
  const panel = page.getByTestId('share-dialog').getByRole('dialog')
  await expect(panel.getByTestId('share-email')).toHaveValue('')
  await expect(button).toHaveCount(0)
  await page.keyboard.press('Escape')
  await expect(panel).toHaveCount(0)
  expect(await questions.titles()).toEqual([])
})

test('while and after saving: a receipt that was sent', async ({ page }) => {
  const questions = await recordQuestions(page)
  const d = caseOf('transaction actions')
  await d.ready(page)
  const withReceipt: FullTransaction = { ...RIDE, receipt_url: `/api/v1/transactions/${RIDE_ID}/receipt` }
  await addRoutes(page, [
    apiRoute<FullTransaction>('GET', `/transactions/${RIDE_ID}`, withReceipt),
    apiRoute('POST', `/transactions/${RIDE_ID}/upload-receipt`, { message: 'Receipt uploaded successfully', file_url: withReceipt.receipt_url }),
  ])
  const panel = await openCase(page, d)
  await chooseReceipt(panel)
  await panel.getByTestId('upload-receipt').click()
  await expect(panel.getByTestId('receipt-upload-done')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(panel).toHaveCount(0)
  expect(await questions.titles()).toEqual([])
})

test('while and after saving: Change date once it is done', async ({ page }) => {
  const questions = await recordQuestions(page)
  const d = caseOf('change date')
  await d.ready(page)
  await page.route(/\/occurrences\/[\d-]+\/date$/, (route) =>
    route.request().method() === 'PUT' ? route.fulfill({ json: { occurrence_date: '2026-03-08', effective_date: '2026-03-27', statement_close: '2026-04-15' } }) : route.fallback(),
  )
  const panel = await openCase(page, d)
  await d.change?.(panel)
  await panel.locator('button[type="submit"]').click()
  await expect(panel).toContainText('Now on the statement closing')
  await page.keyboard.press('Escape')
  await expect(panel).toHaveCount(0)
  expect(await questions.titles()).toEqual([])
})

test('while and after saving: Usual spending of which one part failed', async ({ page }) => {
  const questions = await recordQuestions(page)
  const d = caseOf('usual spending')
  await d.ready(page)
  const server = await usualServer(page)
  const panel = await openCase(page, d)
  await pressCategory(page, 'Dining out')
  await d.change?.(panel)
  server.answerWith(null, 500)
  await saveUsual(page).click()
  await expect(panel.getByRole('alert')).toHaveText("Some of this wasn't saved. Try again.")
  await page.keyboard.press('Escape')
  await asked(page)
  await keepEditing(page)
  const before = server.sent().length
  await saveUsual(page).click()
  await expect(usualWindow(page)).toHaveCount(0)
  expect(server.sent().slice(before).filter((one) => !one.startsWith('GET')), 'only what had not gone in').toHaveLength(1)
  expect(await questions.titles()).toEqual([ASKS])
})

// ─── Another window ─────────────────────────────────────────────────────────────────────────────

test('another window: Edit in the details, with a receipt chosen', async ({ page }) => {
  const questions = await recordQuestions(page)
  const d = caseOf('transaction actions')
  await d.ready(page)
  const sent = watchWrites(page)
  const details = await openCase(page, d)
  await chooseReceipt(details)
  const edit = details.getByRole('button', { name: 'Edit transaction' })
  await edit.click()
  await asked(page)
  await keepEditing(page)
  await expect(edit).toBeFocused()
  expect(await chosenFile(details)).toBe(1)
  await edit.click()
  await asked(page)
  await discard(page)
  await expect(details).toHaveCount(0)
  await expect(descriptionBox(overlay(page))).toHaveValue('Grab to Makati')
  await page.keyboard.press('Escape')
  await expect(overlay(page)).toHaveCount(0)
  expect(await questions.titles()).toEqual([ASKS, ASKS])
  expect(sent).toEqual([])
})

test("another window: a toast's Edit over a changed form", async ({ page }) => {
  const questions = await recordQuestions(page)
  const server = await withServer(page)
  await refusedToast(page, server)
  await addButton(page).click()
  const field = descriptionBox(overlay(page))
  await field.fill('Coffee')
  await editToast(page).click()
  await asked(page)
  await keepEditing(page)
  await expect(field).toHaveValue('Coffee')
  await expect(field, 'the window has the focus').toBeFocused()
  await expect(editToast(page), 'the toast is as it was').toBeVisible()
  await expect(toastState(page)).toHaveText('Not saved')
  await editToast(page).click()
  await asked(page)
  await discard(page)
  await expect(field).toHaveValue('Lunch with Lia')
  await expect(saveToast(page)).toHaveCount(0)
  expect(await questions.titles()).toEqual([ASKS, ASKS])
  expect(server.tries).toHaveLength(1)
})

test('another window: Load the latest waits for a changed form, and never asks', async ({ page }) => {
  const questions = await recordQuestions(page)
  await outdatedToast(page)
  await addButton(page).click()
  const field = descriptionBox(overlay(page))
  await field.fill('Coffee')
  const read = page.waitForResponse((r) => r.request().method() === 'GET' && r.url().endsWith(`/transactions/${RIDE_ID}`))
  await saveToast(page).getByTestId('save-toast-load-latest').click()
  await read
  await page.waitForLoadState('networkidle')
  await expect(field).toHaveValue('Coffee')
  expect(await questions.titles()).toEqual([])
  // Emptied and closed, it lets the latest open.
  await field.fill('')
  await page.keyboard.press('Escape')
  await expect(field).toHaveValue('Grab to Makati')
  expect(await questions.titles()).toEqual([])
})

test('another window: Delete asks its own question only', async ({ page }) => {
  const questions = await recordQuestions(page)
  const d = caseOf('transaction actions')
  await d.ready(page)
  const sent = watchWrites(page)
  const details = await openCase(page, d)
  await chooseReceipt(details)
  await details.getByRole('button', { name: 'Delete transaction' }).click()
  await question(page).getByRole('button', { name: 'Delete transaction' }).click()
  await expect(details).toHaveCount(0)
  const titles = await questions.titles()
  expect(titles).toHaveLength(1)
  expect(titles[0]).toMatch(/^Delete/)
  expect(sent).toHaveLength(1)
})

test('another window: the closing-day step goes back without a question, and Back asks for the form', async ({ page }) => {
  const questions = await recordQuestions(page)
  const d = caseOf('closing day')
  await d.ready(page)
  const form = page.getByRole('dialog', { name: /account/i })
  const day = fieldAfter(page, 'Statement closes (day of month)')
  const step = page.getByTestId('close-day-overlay')
  for (const way of ['Cancel', 'Escape']) {
    await openCase(page, d)
    if (way === 'Escape') await page.keyboard.press('Escape')
    else await step.getByTestId('close-day-cancel').click()
    await expect(step).toHaveCount(0)
    await expect(form).toBeVisible()
    await expectValue(day, '24')
  }
  expect(await questions.titles()).toEqual([])
  await openCase(page, d)
  const at = addressOf(page)
  await page.goBack()
  await asked(page)
  expect(addressOf(page)).toBe(at)
  await keepEditing(page)
  await expect(step).toBeVisible()
  await step.getByTestId('close-day-cancel').click()
  await expectValue(day, '24')
  await page.keyboard.press('Escape')
  await asked(page)
  expect(await questions.titles()).toEqual([ASKS, ASKS])
})

// ─── Reload and signing out ─────────────────────────────────────────────────────────────────────

/** Whether the page asks the browser to ask before it goes. */
const holdsReload = (page: Page): Promise<boolean> =>
  page.evaluate(() => {
    const event = new Event('beforeunload', { cancelable: true })
    window.dispatchEvent(event)
    return event.defaultPrevented
  })

test('reload and signing out: the browser asks while something is unsaved, or a save is on its way', async ({ page }) => {
  const server = await withServer(page)
  expect(await holdsReload(page), 'no window').toBe(false)
  await addButton(page).click()
  const field = descriptionBox(overlay(page))
  await expect(field).toBeVisible()
  expect(await holdsReload(page), 'nothing typed').toBe(false)
  await field.fill('Pet')
  expect(await holdsReload(page), 'typed').toBe(true)
  await field.fill('')
  expect(await holdsReload(page), 'taken out again').toBe(false)
  await page.keyboard.press('Escape')
  await expect(overlay(page)).toHaveCount(0)
  const form = await fillEntry(page)
  const reply = server.hold()
  await saveButton(form).click()
  await expect.poll(() => server.tries.length).toBe(1)
  expect(await holdsReload(page), 'on its way').toBe(true)
  await reply()
  await expect(overlay(page)).toHaveCount(0)
  await expect(toastState(page)).toHaveText('Saved')
  expect(await holdsReload(page), 'saved').toBe(false)
  await field.waitFor({ state: 'detached' })
  await typeEntry(page)
  await page.keyboard.press('Escape')
  await discard(page)
  expect(await holdsReload(page), 'discarded').toBe(false)
})

test('reload and signing out: a reload that is not wanted leaves the form', async ({ page }) => {
  await withServer(page)
  const field = await typeEntry(page)
  const asks = page.waitForEvent('dialog')
  await page.evaluate(() => void setTimeout(() => window.location.reload()))
  const dialog = await asks
  expect(dialog.type()).toBe('beforeunload')
  await dialog.dismiss()
  await expect(field).toHaveValue('Pet')
})

for (const how of ['the session ends', 'signed out in another tab', 'signed out in another tab, over a window of the page'] as const)
  test(`reload and signing out: ${how}`, async ({ context, page }) => {
    const questions = await recordQuestions(page)
    const browsers: string[] = []
    page.on('dialog', (dialog) => {
      browsers.push(dialog.type())
      void dialog.accept()
    })
    const d = caseOf('tag form')
    const own = how.endsWith('of the page')
    if (own) {
      await d.ready(page)
      await d.change?.(await openCase(page, d))
    } else {
      await withServer(page)
      await typeEntry(page)
    }
    if (how === 'the session ends') {
      const over = { status: 401, json: { detail: 'Session ended' } }
      await page.route('**/api/v1/auth/refresh', (route) => route.fulfill(over))
      await page.route('**/api/v1/**', (route) => (route.request().url().includes('/auth/') ? route.fallback() : route.fulfill(over)))
      await page.evaluate(() => window.dispatchEvent(new Event('focus')))
    } else {
      const other = await context.newPage()
      await other.route('**/*', (route) => route.fulfill({ contentType: 'text/html', body: '<p>another tab</p>' }))
      await other.goto(new URL('/', page.url()).href)
      await other.evaluate(() => {
        for (const key of ['access_token', 'user']) window.localStorage.removeItem(key)
      })
    }
    await expect(page).toHaveURL(/\/login/, { timeout: READY_MS })
    await expect(page.locator('.modal-backdrop')).toHaveCount(0)
    expect(await questions.titles()).toEqual([])
    expect(browsers).toEqual([])
    expect(await holdsReload(page)).toBe(false)
  })

// ─── The app's own moves ────────────────────────────────────────────────────────────────────────

test("the app's own moves: an edit link that is done with", async ({ page }) => {
  const questions = await recordQuestions(page)
  await mockEveryPage(page)
  let release: () => void = () => undefined
  const held = new Promise<void>((resolve) => (release = resolve))
  await addRoutes(page, [apiRoute<FullTransaction>('GET', `/transactions/${RIDE_ID}`, RIDE)])
  await page.route(`**/api/v1/transactions/${RIDE_ID}`, async (route) => {
    await held
    return route.fallback()
  })
  await page.goto(`/transactions?edit=${RIDE_ID}`)
  await expect(heading(page)).toHaveText('Activity', { timeout: READY_MS })
  const field = await typeEntry(page)
  release()
  await expect.poll(() => addressOf(page)).toBe('/transactions')
  await expect(field).toHaveValue('Pet')
  await page.waitForLoadState('networkidle')
  expect(await questions.titles()).toEqual([])
})

test("the app's own moves: a search written in the address", async ({ page }) => {
  const questions = await recordQuestions(page)
  await mockEveryPage(page)
  await page.goto('/transactions')
  await expect(heading(page)).toHaveText('Activity', { timeout: READY_MS })
  // Written in the address a moment after the last key, by when the form is open.
  const search = page.getByTestId('transactions-search')
  await search.fill('a')
  const field = await typeEntry(page)
  await expect.poll(() => addressOf(page)).toBe('/transactions?q=a')
  await expect(field).toHaveValue('Pet')
  expect(await questions.titles()).toEqual([])
})
