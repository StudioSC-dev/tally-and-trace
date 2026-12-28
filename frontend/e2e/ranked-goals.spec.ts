import { expect, test } from '@playwright/test'
import type { Locator, Page, Route } from '@playwright/test'
import type { Allocation } from '@tally-trace/shared'
import { chooseAccount } from './support/accountSelect'
import { household, householdViewRoutes, householdWishlistRoutes, mockHousehold, rankedGoals } from './support/fixtures/household'
import { addRoutes } from './support/mockApi'
import { endMoves, movesOf, seekMoves, stopMoves } from './support/moves'
import type { Move } from './support/moves'
import { stopClock } from './support/saves'
import { shot } from './support/shot'

// STU-787: the Savings tab's "Savings goals" section. The user's ranked goals sit in rank order above the paged list;
// a goal moves by its handle or by its move-up and move-down buttons, and each move sends the complete order.
// The API is faked in the browser, with a small stateful stand-in for the ranking routes (GET and PUT
// /allocations/ranked, the paged GET, and the create, pause and delete calls that change who is ranked); there is no
// backend. The stand-in can hold a reorder or a ranked read until the test releases it, so a test can act while a
// request is still in flight.

test.use({ locale: 'en-US' })

const [EMERGENCY, JAPAN, LAPTOP, GIFTS, CAR] = rankedGoals(household.allocations)
const START = [EMERGENCY, JAPAN, LAPTOP, GIFTS, CAR]
const START_NAMES = START.map((g) => g.name)
const START_IDS = START.map((g) => g.id)
const NEW_GOAL_ID = 90
/** A refusal as the API words one: a 422 with a string `detail`. */
const REFUSAL = 'ids must list every ranked goal exactly once'

/** A request the fake is holding until the test lets it answer. */
interface Held {
  release: () => void
}

interface Fake {
  /** The PUT /allocations/ranked bodies, in order. */
  puts: unknown[]
  /** The query strings of every paged GET /allocations/, in order. */
  pagedQueries: string[]
  /** How many GET /allocations/ranked calls were made. */
  rankedGets: () => number
  /**
   * Holds the next PUT /allocations/ranked. `commit` applies the order when the request arrives and answers 200 with
   * the list as it was then; `refuse` answers 422 and applies nothing. The answer goes out on `release()`.
   */
  holdNextReorder: (kind: 'commit' | 'refuse') => Held
  /** Holds the next GET /allocations/ranked: it reads the list when it arrives and answers on `release()`. */
  holdNextRankedGet: () => Held
}

const hold = (): { held: Held; wait: Promise<void> } => {
  let release = (): void => undefined
  const wait = new Promise<void>((resolve) => {
    release = resolve
  })
  return { held: { release }, wait }
}

/** Paused savings goals added to the fake's list, so the paged list runs past one page. */
const pausedGoals = (count: number): Allocation[] =>
  Array.from({ length: count }, (_, i) => ({ ...START[0], id: 200 + i, name: `Paused goal ${i + 1}`, is_active: false, rank: null }))

/** The ranking routes, answering from one list so a reorder, create, pause or delete shows on the next GET. */
async function fakeRanking(page: Page, extra: Allocation[] = []): Promise<Fake> {
  const all: Allocation[] = [...household.allocations.map((a) => ({ ...a })), ...extra]
  let order: number[] = [...START_IDS]
  let rankedGets = 0
  const reorderQueue: { kind: 'commit' | 'refuse'; wait: Promise<void> }[] = []
  const rankedQueue: Promise<void>[] = []
  const fake: Fake = {
    puts: [],
    pagedQueries: [],
    rankedGets: () => rankedGets,
    holdNextReorder: (kind) => {
      const { held, wait } = hold()
      reorderQueue.push({ kind, wait })
      return held
    },
    holdNextRankedGet: () => {
      const { held, wait } = hold()
      rankedQueue.push(wait)
      return held
    },
  }

  const ranked = (): Allocation[] =>
    order.flatMap((id, index) => {
      const goal = all.find((a) => a.id === id)
      return goal ? [{ ...goal, rank: index + 1 }] : []
    })
  const json = (route: Route, status: number, body: unknown) =>
    route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) })

  await page.route('**/api/v1/allocations/**', async (route) => {
    const request = route.request()
    const url = new URL(request.url())
    const path = url.pathname.replace('/api/v1', '')
    const method = request.method()
    const idMatch = /^\/allocations\/(\d+)$/.exec(path)
    if (path === '/allocations/ranked' && method === 'GET') {
      rankedGets += 1
      const snapshot = ranked()
      const wait = rankedQueue.shift()
      if (wait) await wait
      return json(route, 200, { items: snapshot })
    }
    if (path === '/allocations/ranked' && method === 'PUT') {
      const body = request.postDataJSON() as { ids: number[] }
      fake.puts.push(body)
      const held = reorderQueue.shift()
      if (!held) {
        order = [...body.ids]
        return json(route, 200, { items: ranked() })
      }
      if (held.kind === 'commit') order = [...body.ids]
      const snapshot = ranked()
      await held.wait
      if (held.kind === 'refuse') return json(route, 422, { detail: REFUSAL })
      return json(route, 200, { items: snapshot })
    }
    if (path === '/allocations/' && method === 'GET') {
      fake.pagedQueries.push(url.search)
      const rest = url.searchParams.get('ranked') === 'false' ? all.filter((a) => !order.includes(a.id)) : all
      const limit = Number(url.searchParams.get('limit') ?? rest.length)
      const offset = Number(url.searchParams.get('offset') ?? 0)
      const items = rest.slice(offset, offset + limit)
      return json(route, 200, { items, total: rest.length, has_more: offset + items.length < rest.length })
    }
    if (path === '/allocations/' && method === 'POST') {
      const body = request.postDataJSON() as Partial<Allocation>
      const created = { ...START[0], ...body, id: NEW_GOAL_ID, is_active: true } as Allocation
      all.push(created)
      order = [...order, created.id]
      return json(route, 201, created)
    }
    if (idMatch && method === 'PUT') {
      const id = Number(idMatch[1])
      const body = request.postDataJSON() as Partial<Allocation>
      const goal = all.find((a) => a.id === id)
      if (!goal) return json(route, 404, { detail: 'Allocation not found' })
      Object.assign(goal, body)
      order = goal.is_active ? (order.includes(id) ? order : [...order, id]) : order.filter((x) => x !== id)
      return json(route, 200, goal)
    }
    if (idMatch && method === 'DELETE') {
      const id = Number(idMatch[1])
      const goal = all.find((a) => a.id === id)
      if (goal) goal.is_active = false
      order = order.filter((x) => x !== id)
      return json(route, 200, { message: 'Allocation deleted successfully' })
    }
    return route.fallback()
  })
  return fake
}

async function open(page: Page, extra: Allocation[] = [], stopped = false): Promise<Fake> {
  if (stopped) await stopMoves(page)
  await mockHousehold(page, household)
  await addRoutes(page, [...householdViewRoutes(household), ...householdWishlistRoutes()])
  const fake = await fakeRanking(page, extra)
  await page.goto('/allocations?tab=savings')
  await expect(page.getByRole('heading', { level: 1, name: 'Plans' })).toBeVisible({ timeout: 15_000 })
  await expect(page.getByTestId('ranked-goals')).toBeVisible()
  await expect(page.getByTestId('ranked-goal')).toHaveCount(START.length)
  await page.waitForLoadState('networkidle')
  return fake
}

const rows = (page: Page): Locator => page.getByTestId('ranked-goal')
const namesOf = (page: Page): Promise<string[]> =>
  page.getByTestId('ranked-goal').getByTestId('goal-name').allTextContents()
const rowOf = (page: Page, name: string): Locator => rows(page).filter({ has: page.getByText(name, { exact: true }) })
const handleOf = (page: Page, name: string): Locator => rowOf(page, name).getByTestId('ranked-goal-handle')
const upOf = (page: Page, name: string): Locator => page.getByRole('button', { name: `Move ${name} up`, exact: true })
const downOf = (page: Page, name: string): Locator => page.getByRole('button', { name: `Move ${name} down`, exact: true })
/** Waits until every row is in its place: a press aims at what is under it then. */
const atRest = (page: Page): Promise<void> => page.evaluate(() => Promise.allSettled(document.getAnimations().map((move) => move.finished)).then(() => undefined))
const tab = (page: Page, name: 'Budgets' | 'Savings'): Locator => page.getByRole('button', { name, exact: true })

/**
 * Drags a goal's handle with real pointer events, until the pointer is in the top half of the goal's row `onto` (to go
 * above it) or in the bottom half (to go below it). The two rows are adjacent, so both fit on a phone's screen.
 */
async function drag(page: Page, from: string, onto: string, half: 'top' | 'bottom' = 'top'): Promise<void> {
  // The intro above the list pushes the rows down, so centre the handle: its neighbour is then on screen too.
  await handleOf(page, from).evaluate((e) => e.scrollIntoView({ block: 'center', behavior: 'instant' }))
  const start = await handleOf(page, from).boundingBox()
  const target = await rowOf(page, onto).boundingBox()
  if (!start || !target) throw new Error('no box to drag between')
  const x = start.x + start.width / 2
  await page.mouse.move(x, start.y + start.height / 2)
  await page.mouse.down()
  await page.mouse.move(x, half === 'top' ? target.y + 4 : target.y + target.height - 4, { steps: 12 })
  await page.mouse.up()
}

/** Adds a savings goal through the create form. */
async function createGoal(page: Page, name: string): Promise<void> {
  await page.getByRole('button', { name: 'Add savings goal' }).click()
  const form = page.locator('form').filter({ has: page.getByRole('button', { name: 'Create savings goal' }) })
  await form.locator('[data-field="name"]').fill(name)
  const savingsAccount = household.accounts.find((a) => a.account_type === 'savings' && a.my_role === 'owner')
  if (!savingsAccount) throw new Error('the household has no savings account of its own')
  await chooseAccount(form, 'account_id', savingsAccount.name)
  await form.getByRole('button', { name: 'Create savings goal' }).click()
}

test.describe('ranked savings goals (STU-787)', () => {
  test('AC1: the Savings goals section lists every ranked goal in rank order from GET /allocations/ranked', async ({ page }) => {
    const fake = await open(page)
    await expect(page.getByTestId('ranked-goals').getByRole('heading')).toHaveCount(0)
    await expect(page.getByRole('list', { name: 'Savings goals, top first' })).toBeVisible()
    expect(fake.rankedGets()).toBeGreaterThan(0)
    expect(await namesOf(page)).toEqual(START_NAMES)
    await expect(rows(page).first()).toHaveAttribute('data-rank', '1')
    await expect(rows(page).last()).toHaveAttribute('data-rank', String(START.length))
    // The tab's intro comes first, then the ranked section, then the paged list.
    const intro = await page.getByTestId('section-intro').boundingBox()
    const section = await page.getByTestId('ranked-goals').boundingBox()
    const list = await page.getByText('No paused or other savings goals.').boundingBox()
    expect(intro && section && list && intro.y < section.y && section.y < list.y, 'the intro, the ranked section and the paged list are in that order').toBe(true)
    await shot(page, 'section')
  })

  test('AC2: the paged list asks for ranked=false and does not repeat a ranked goal', async ({ page }) => {
    const fake = await open(page)
    expect(fake.pagedQueries.length).toBeGreaterThan(0)
    for (const query of fake.pagedQueries) expect(new URLSearchParams(query).get('ranked')).toBe('false')
    // Each ranked goal shows once on the page: in the section, not again in the paged list.
    for (const name of START_NAMES) await expect(page.locator('main').getByText(name, { exact: true })).toHaveCount(1)
    await expect(page.getByTestId('ranked-goals').getByText(EMERGENCY.name, { exact: true })).toHaveCount(1)
  })

  test('AC2: beside a full ranked section the lower list says what it holds and its footer counts one scope', async ({ page }) => {
    await open(page)
    await expect(page.getByText('No savings or goal envelopes yet', { exact: false })).toHaveCount(0)
    await expect(page.getByText('No paused or other savings goals. Your active goals are in the ranked list above.')).toBeVisible()
    // The footer counts this tab's rows of the paged list: none here, the five budgets and the ranked five aside.
    await expect(page.getByTestId('allocations-count')).toHaveCount(0)
  })

  test('AC2: the paged list pages on with ranked=false, and the footer counts the same rows it shows', async ({ page }) => {
    const fake = await open(page, pausedGoals(8))
    // 5 budgets and 8 paused goals are not ranked: 13 rows, 10 to a page.
    await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight))
    await expect.poll(() => fake.pagedQueries.map((q) => new URLSearchParams(q).get('offset'))).toEqual(['0', '10'])
    for (const query of fake.pagedQueries) {
      const q = new URLSearchParams(query)
      expect(q.get('ranked')).toBe('false')
      expect(q.get('limit')).toBe('10')
    }
    // The 5 budgets on the same pages are not this tab's rows.
    await expect(page.getByTestId('allocations-count')).toHaveText('Showing 8 of 8 savings goals')
    for (let i = 1; i <= 8; i += 1) await expect(page.locator('main').getByText(`Paused goal ${i}`, { exact: true })).toHaveCount(1)
  })

  test('AC3: a goal moves with the move-up and move-down buttons', async ({ page }) => {
    const fake = await open(page)
    await upOf(page, LAPTOP.name).click()
    await expect.poll(() => namesOf(page)).toEqual([EMERGENCY.name, LAPTOP.name, JAPAN.name, GIFTS.name, CAR.name])
    await downOf(page, EMERGENCY.name).click()
    await expect.poll(() => namesOf(page)).toEqual([LAPTOP.name, EMERGENCY.name, JAPAN.name, GIFTS.name, CAR.name])
    expect(fake.puts).toEqual([
      { ids: [EMERGENCY.id, LAPTOP.id, JAPAN.id, GIFTS.id, CAR.id] },
      { ids: [LAPTOP.id, EMERGENCY.id, JAPAN.id, GIFTS.id, CAR.id] },
    ])
  })

  test('AC3: the move buttons are reachable and work from the keyboard, and the ends do not move', async ({ page }) => {
    const fake = await open(page)
    // Reached by Tab from the page: the first row's down button comes after its up button.
    await upOf(page, EMERGENCY.name).focus()
    await page.keyboard.press('Tab')
    await expect(downOf(page, EMERGENCY.name)).toBeFocused()
    // Enter moves the goal; focus stays on the same button, so a second press moves it again.
    await page.keyboard.press('Enter')
    await expect.poll(() => namesOf(page)).toEqual([JAPAN.name, EMERGENCY.name, LAPTOP.name, GIFTS.name, CAR.name])
    await expect(downOf(page, EMERGENCY.name)).toBeFocused()
    await page.keyboard.press('Space')
    await expect.poll(() => namesOf(page)).toEqual([JAPAN.name, LAPTOP.name, EMERGENCY.name, GIFTS.name, CAR.name])
    await expect(downOf(page, EMERGENCY.name)).toBeFocused()
    expect(fake.puts).toHaveLength(2)
    await atRest(page)
    // The top goal cannot go up and the bottom goal cannot go down: nothing is sent.
    await expect(upOf(page, JAPAN.name)).toHaveAttribute('aria-disabled', 'true')
    await upOf(page, JAPAN.name).click({ force: true })
    await expect(downOf(page, CAR.name)).toHaveAttribute('aria-disabled', 'true')
    await downOf(page, CAR.name).click({ force: true })
    expect(fake.puts).toHaveLength(2)
  })

  test('AC3: a goal moves by native pointer drag', async ({ page }) => {
    const fake = await open(page)
    // Up: the second goal onto the top half of the first.
    await drag(page, JAPAN.name, EMERGENCY.name)
    await expect.poll(() => namesOf(page)).toEqual([JAPAN.name, EMERGENCY.name, LAPTOP.name, GIFTS.name, CAR.name])
    expect(fake.puts).toEqual([{ ids: [JAPAN.id, EMERGENCY.id, LAPTOP.id, GIFTS.id, CAR.id] }])
    // Down: the first goal onto the bottom half of the second.
    await drag(page, JAPAN.name, EMERGENCY.name, 'bottom')
    await expect.poll(() => namesOf(page)).toEqual(START_NAMES)
    expect(fake.puts).toHaveLength(2)
    expect(fake.puts[1]).toEqual({ ids: START_IDS })
    await shot(page, 'after-drag')
  })

  test('AC3: a drag dropped where it started, or cancelled with Escape, sends nothing', async ({ page }) => {
    const fake = await open(page)
    await drag(page, JAPAN.name, JAPAN.name)
    await handleOf(page, GIFTS.name).scrollIntoViewIfNeeded()
    const start = await handleOf(page, GIFTS.name).boundingBox()
    const above = await rowOf(page, LAPTOP.name).boundingBox()
    if (!start || !above) throw new Error('no handle')
    await page.mouse.move(start.x + start.width / 2, start.y + start.height / 2)
    await page.mouse.down()
    await page.mouse.move(start.x + start.width / 2, above.y + 4, { steps: 8 })
    await expect(page.locator('[data-dragging="true"]')).toHaveCount(1)
    await page.keyboard.press('Escape')
    await expect(page.locator('[data-dragging="true"]')).toHaveCount(0)
    await page.mouse.up()
    expect(fake.puts).toHaveLength(0)
    expect(await namesOf(page)).toEqual(START_NAMES)
  })

  test('AC3: while a reorder is in flight no second one starts, also after a tab switch, and the saving state shows', async ({ page }) => {
    const fake = await open(page)
    const first = fake.holdNextReorder('commit')
    await downOf(page, EMERGENCY.name).click()
    await expect.poll(() => fake.puts.length).toBe(1)
    await expect(downOf(page, EMERGENCY.name)).toHaveAttribute('aria-disabled', 'true')
    await expect(handleOf(page, EMERGENCY.name)).toHaveAttribute('aria-disabled', 'true')
    // Leave the Savings tab and come back: a new section is mounted over the same request.
    await tab(page, 'Budgets').click()
    await tab(page, 'Savings').click()
    await expect(rows(page)).toHaveCount(START.length)
    await expect(downOf(page, EMERGENCY.name)).toHaveAttribute('aria-disabled', 'true')
    await expect(upOf(page, EMERGENCY.name)).toHaveAttribute('aria-disabled', 'true')
    await expect(handleOf(page, EMERGENCY.name)).toHaveAttribute('aria-disabled', 'true')
    await downOf(page, EMERGENCY.name).dispatchEvent('click')
    await drag(page, JAPAN.name, EMERGENCY.name)
    expect(fake.puts, 'no second PUT while the first is in flight').toHaveLength(1)
    first.release()
    await expect(downOf(page, EMERGENCY.name)).not.toHaveAttribute('aria-disabled', 'true')
    expect(await namesOf(page)).toEqual([JAPAN.name, EMERGENCY.name, LAPTOP.name, GIFTS.name, CAR.name])
    expect(fake.puts).toHaveLength(1)
  })

  test('AC3: a drag keeps hold of its goal when the ranked list refreshes under it', async ({ page }) => {
    const fake = await open(page)
    // Pausing Emergency fund drops it from the ranked list; the refresh is held while Japan trip is picked up.
    const refresh = fake.holdNextRankedGet()
    await rowOf(page, EMERGENCY.name).getByTestId('goal-name').click()
    await page.getByRole('button', { name: 'Pause savings goal' }).click()
    await expect.poll(() => fake.rankedGets()).toBeGreaterThan(1)
    await page.getByRole('button', { name: 'Close savings goal actions' }).click()
    await expect(rows(page)).toHaveCount(START.length)
    await handleOf(page, JAPAN.name).evaluate((e) => e.scrollIntoView({ block: 'center', behavior: 'instant' }))
    const start = await handleOf(page, JAPAN.name).boundingBox()
    if (!start) throw new Error('no handle')
    const x = start.x + start.width / 2
    await page.mouse.move(x, start.y + start.height / 2)
    await page.mouse.down()
    refresh.release()
    await expect(rows(page)).toHaveCount(START.length - 1)
    // Japan trip is first now. Drop it on the lower half of the second goal.
    const target = await rowOf(page, LAPTOP.name).boundingBox()
    if (!target) throw new Error('no target')
    await page.mouse.move(x, target.y + target.height - 4, { steps: 10 })
    await page.mouse.up()
    await expect.poll(() => fake.puts.length).toBe(1)
    expect(fake.puts[0]).toEqual({ ids: [LAPTOP.id, JAPAN.id, GIFTS.id, CAR.id] })
    await expect.poll(() => namesOf(page)).toEqual([LAPTOP.name, JAPAN.name, GIFTS.name, CAR.name])
  })

  test('AC4: a reorder sends the complete ordered list', async ({ page }) => {
    const fake = await open(page)
    await downOf(page, EMERGENCY.name).click()
    await expect.poll(() => fake.puts.length).toBe(1)
    const sent = fake.puts[0] as { ids: number[] }
    expect(Object.keys(fake.puts[0] as object)).toEqual(['ids'])
    expect(sent.ids).toHaveLength(START.length)
    expect([...sent.ids].sort()).toEqual([...START_IDS].sort())
    expect(sent.ids).toEqual([JAPAN.id, EMERGENCY.id, LAPTOP.id, GIFTS.id, CAR.id])
  })

  test('AC4: a refused reorder shows the attempted order while pending, then restores the previous order and shows the error', async ({ page }) => {
    const fake = await open(page)
    const refusal = fake.holdNextReorder('refuse')
    await downOf(page, EMERGENCY.name).click()
    await expect.poll(() => fake.puts.length).toBe(1)
    // Pending: the screen already shows the attempted order, and the request carries the complete list.
    expect(fake.puts[0]).toEqual({ ids: [JAPAN.id, EMERGENCY.id, LAPTOP.id, GIFTS.id, CAR.id] })
    await expect.poll(() => namesOf(page)).toEqual([JAPAN.name, EMERGENCY.name, LAPTOP.name, GIFTS.name, CAR.name])
    await expect(page.getByTestId('toast-message')).toHaveCount(0)
    refusal.release()
    await expect(page.getByTestId('toast-message')).toHaveText(REFUSAL)
    await expect.poll(() => namesOf(page)).toEqual(START_NAMES)
    await shot(page, 'refused')
  })

  test('AC4: a reorder answer that arrives after a new goal was added does not take the goal away', async ({ page }) => {
    const fake = await open(page)
    const pending = fake.holdNextReorder('commit')
    await downOf(page, EMERGENCY.name).click()
    await expect.poll(() => fake.puts.length).toBe(1)
    await createGoal(page, 'Wedding fund')
    await expect(rows(page)).toHaveCount(START.length + 1)
    pending.release()
    await expect(downOf(page, EMERGENCY.name)).not.toHaveAttribute('aria-disabled', 'true')
    await expect(rows(page)).toHaveCount(START.length + 1)
    expect(await namesOf(page)).toEqual([JAPAN.name, EMERGENCY.name, LAPTOP.name, GIFTS.name, CAR.name, 'Wedding fund'])
  })

  test('AC5: a new goal appears at the bottom of the section', async ({ page }) => {
    await open(page)
    await createGoal(page, 'Wedding fund')
    await expect(rows(page)).toHaveCount(START.length + 1)
    expect((await namesOf(page)).at(-1)).toBe('Wedding fund')
    expect((await namesOf(page)).slice(0, START.length)).toEqual(START_NAMES)
    await expect(rows(page).last()).toHaveAttribute('data-goal-id', String(NEW_GOAL_ID))
  })

  test('AC5: a deactivated goal leaves the section and joins the paged list', async ({ page }) => {
    await open(page)
    await rowOf(page, JAPAN.name).getByTestId('goal-name').click()
    await page.getByRole('button', { name: 'Pause savings goal' }).click()
    await expect(rows(page)).toHaveCount(START.length - 1)
    expect(await namesOf(page)).toEqual(START_NAMES.filter((n) => n !== JAPAN.name))
    await page.getByRole('button', { name: 'Close savings goal actions' }).click()
    // Paused, it is in the paged list below, no longer ranked.
    await expect(page.getByTestId('ranked-goals').getByText(JAPAN.name, { exact: true })).toHaveCount(0)
    await expect(page.locator('main').getByText(JAPAN.name, { exact: true })).toHaveCount(1)
  })

  test('AC5: a deleted goal leaves the section', async ({ page }) => {
    await open(page)
    await rowOf(page, GIFTS.name).getByTestId('goal-name').click()
    await page.getByRole('button', { name: 'Delete savings goal' }).click()
    await page.getByTestId('confirm-dialog-confirm').click()
    await expect(rows(page)).toHaveCount(START.length - 1)
    expect(await namesOf(page)).toEqual(START_NAMES.filter((n) => n !== GIFTS.name))
  })
})

// ─── STU-993: the drag ───────────────────────────────────────────────────────

/** Puts a goal's handle in the middle of the screen and returns the middle of it, there. */
async function gripOf(page: Page, name: string): Promise<{ x: number; y: number }> {
  await handleOf(page, name).evaluate((e) => e.scrollIntoView({ block: 'center', behavior: 'instant' }))
  const box = await handleOf(page, name).boundingBox()
  if (!box) throw new Error(`no handle for ${name}`)
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 }
}
const topOf = async (page: Page, name: string): Promise<number> => (await rowOf(page, name).boundingBox())!.y
const heightOf = async (page: Page, name: string): Promise<number> => (await rowOf(page, name).boundingBox())!.height
/** Takes hold of a goal with the mouse, and moves it by `dy`. Leaves it held. */
async function takeHold(page: Page, name: string, dy: number): Promise<{ x: number; y: number }> {
  const grip = await gripOf(page, name)
  await page.mouse.move(grip.x, grip.y)
  await page.mouse.down()
  await page.mouse.move(grip.x, grip.y + dy, { steps: 6 })
  return grip
}
const STANDARD = 'cubic-bezier(0.3, 0, 0.2, 1)'
const SPRING = 'cubic-bezier(0.22, 1, 0.36, 1)'
const kinds = (all: Move[]) => all.map(({ on, duration, easing }) => ({ on, duration, easing }))
const said = (page: Page): Locator => page.getByTestId('ranked-goals-said')

/** A finger, through the browser's own input, so the page scrolls as it does on a phone. */
async function finger(page: Page) {
  const cdp = await page.context().newCDPSession(page)
  const send = (type: 'touchStart' | 'touchMove' | 'touchEnd' | 'touchCancel', at?: { x: number; y: number }) =>
    cdp.send('Input.dispatchTouchEvent', { type, touchPoints: at ? [at] : [] })
  return {
    down: (at: { x: number; y: number }) => send('touchStart', at),
    move: async (from: { x: number; y: number }, dy: number, steps = 8) => {
      for (let i = 1; i <= steps; i += 1) await send('touchMove', { x: from.x, y: from.y + (dy * i) / steps })
    },
    up: () => send('touchEnd'),
    lost: () => send('touchCancel'),
  }
}

test.describe('moving a goal (STU-993)', () => {
  test('the order changes and is sent on release, before the row has settled', async ({ page }) => {
    await page.clock.install()
    const fake = await open(page, [], true)
    const height = await heightOf(page, JAPAN.name)
    await takeHold(page, JAPAN.name, height + 20)
    await expect(rowOf(page, JAPAN.name)).toHaveAttribute('data-dragging', 'true')
    expect(fake.puts, 'nothing is sent while it is held').toHaveLength(0)
    expect(await namesOf(page)).toEqual(START_NAMES)
    // With the clock stopped, what waits for a timer never comes.
    await stopClock(page)
    await page.mouse.up()
    await expect.poll(() => fake.puts).toEqual([{ ids: [EMERGENCY.id, LAPTOP.id, JAPAN.id, GIFTS.id, CAR.id] }])
    await expect.poll(() => namesOf(page)).toEqual([EMERGENCY.name, LAPTOP.name, JAPAN.name, GIFTS.name, CAR.name])
    // Every move stands at its first frame: the row itself has not begun to settle.
    expect(kinds(await movesOf(page))).toContainEqual({ on: JAPAN.name, duration: 640, easing: SPRING })
    await expect(rowOf(page, JAPAN.name).getByTestId('ranked-goal-position')).toHaveText('3.')
    await expect(said(page)).toHaveText(`${JAPAN.name} is now 3 of 5`)
  })

  test('the buttons say where the goal is, and focus goes on to the other one at the end', async ({ page }) => {
    const fake = await open(page)
    await downOf(page, GIFTS.name).focus()
    await page.keyboard.press('Enter')
    await expect.poll(() => namesOf(page)).toEqual([EMERGENCY.name, JAPAN.name, LAPTOP.name, CAR.name, GIFTS.name])
    await expect(said(page)).toHaveText(`${GIFTS.name} is now 5 of 5`)
    await expect(upOf(page, GIFTS.name)).toBeFocused()
    await expect(upOf(page, GIFTS.name)).not.toHaveAttribute('aria-disabled', 'true')
    await upOf(page, JAPAN.name).click()
    await expect(said(page)).toHaveText(`${JAPAN.name} is now 1 of 5`)
    await expect(downOf(page, JAPAN.name)).toBeFocused()
    await expect.poll(() => fake.puts).toEqual([
      { ids: [EMERGENCY.id, JAPAN.id, LAPTOP.id, CAR.id, GIFTS.id] },
      { ids: [JAPAN.id, EMERGENCY.id, LAPTOP.id, CAR.id, GIFTS.id] },
    ])
  })

  test('a refused order goes back, and the button keeps the focus', async ({ page }) => {
    const fake = await open(page)
    const refusal = fake.holdNextReorder('refuse')
    await downOf(page, JAPAN.name).focus()
    await page.keyboard.press('Enter')
    await expect.poll(() => namesOf(page)).toEqual([EMERGENCY.name, LAPTOP.name, JAPAN.name, GIFTS.name, CAR.name])
    refusal.release()
    await expect(page.getByTestId('toast-message')).toHaveText(REFUSAL)
    expect(await namesOf(page)).toEqual(START_NAMES)
    await expect(downOf(page, JAPAN.name)).toBeFocused()
    await expect(said(page)).toHaveText('')
  })

  for (const [how, lose] of [
    ['Escape', (page: Page) => page.keyboard.press('Escape')],
    ['a lost pointer', (page: Page) => page.evaluate((name) => {
      const handle = [...document.querySelectorAll('[data-goal-id]')].find((row) => row.querySelector('[data-testid="goal-name"]')?.textContent === name)!.querySelector('[data-testid="ranked-goal-handle"]')!
      // The mouse is always pointer 1 in this browser.
      handle.releasePointerCapture(1)
    }, JAPAN.name)],
    ['a call coming in', (page: Page) => page.evaluate(() => void window.dispatchEvent(new Event('blur')))],
  ] as const)
    test(`${how} puts the row back and sends nothing`, async ({ page }) => {
      const fake = await open(page, [], true)
      const grip = await gripOf(page, JAPAN.name)
      const before = await topOf(page, JAPAN.name)
      const height = await heightOf(page, JAPAN.name)
      await page.mouse.move(grip.x, grip.y)
      await page.mouse.down()
      await page.mouse.move(grip.x, grip.y + height, { steps: 6 })
      await expect(rowOf(page, JAPAN.name)).toHaveAttribute('data-dragging', 'true')
      await lose(page)
      // A lost pointer is told of with the pointer's next event.
      await page.mouse.move(grip.x, grip.y + height + 2)
      await expect(page.locator('[data-dragging]')).toHaveCount(0)
      await expect.poll(async () => kinds(await movesOf(page)), 'it springs back').toContainEqual({ on: JAPAN.name, duration: 640, easing: SPRING })
      await endMoves(page)
      expect(await topOf(page, JAPAN.name)).toBeCloseTo(before, 0)
      await page.mouse.up()
      expect(await namesOf(page)).toEqual(START_NAMES)
      // A move that does send comes next, and is the only one the server has seen.
      await downOf(page, CAR.name).click({ force: true })
      await upOf(page, CAR.name).click()
      await expect.poll(() => fake.puts).toEqual([{ ids: [EMERGENCY.id, JAPAN.id, LAPTOP.id, CAR.id, GIFTS.id] }])
    })

  test("the drag's moves: the row follows, the others move aside, and it settles", async ({ page }) => {
    await open(page, [], true)
    const height = await heightOf(page, JAPAN.name)
    const grip = await gripOf(page, JAPAN.name)
    const [own, next] = [await topOf(page, JAPAN.name), await topOf(page, LAPTOP.name)]
    await page.mouse.move(grip.x, grip.y)
    await page.mouse.down()
    await page.mouse.move(grip.x, grip.y + 20, { steps: 3 })
    expect(await topOf(page, JAPAN.name), 'right under the pointer').toBeCloseTo(own + 20, 0)
    expect(await movesOf(page), 'nothing else moves yet').toEqual([])
    await page.mouse.move(grip.x, grip.y + height, { steps: 4 })
    expect(await topOf(page, JAPAN.name)).toBeCloseTo(own + height, 0)
    const aside = await movesOf(page)
    expect(kinds(aside)).toEqual([{ on: LAPTOP.name, duration: 360, easing: STANDARD }])
    expect(aside[0].frames).toEqual([{ transform: 'translateY(0px)' }, { transform: `translateY(-${height}px)` }])
    expect(await topOf(page, LAPTOP.name), 'from where it was').toBeCloseTo(next, 0)
    await endMoves(page)
    expect(await topOf(page, LAPTOP.name)).toBeCloseTo(own, 0)
    // Let go 12 px past its place, it settles from there on the spring. The one it passed is where it should be.
    await page.mouse.move(grip.x, grip.y + height + 12)
    await page.mouse.up()
    await expect(page.locator('[data-dragging]')).toHaveCount(0)
    await expect.poll(async () => kinds(await movesOf(page))).toEqual([{ on: JAPAN.name, duration: 640, easing: SPRING }])
    expect(await topOf(page, JAPAN.name), 'from where it was let go').toBeCloseTo(next + 12, 0)
    await endMoves(page)
    // The two rows need not be equally tall.
    expect(await topOf(page, JAPAN.name)).toBeCloseTo(own + (await heightOf(page, LAPTOP.name)), 0)
  })

  for (const [end, name, way] of [['first', EMERGENCY.name, -1], ['last', CAR.name, 1]] as const)
  test(`the drag's moves: past the ${end} place the row gives way less and less, 44 px at most`, async ({ page }) => {
    const fake = await open(page, [], true)
    const grip = await gripOf(page, name)
    const top = await topOf(page, name)
    await page.mouse.move(grip.x, grip.y)
    await page.mouse.down()
    const outs: number[] = []
    // Up to the edge of the screen, and out of it.
    for (const dy of [10, 40, 100, 300, 900]) {
      await page.mouse.move(grip.x, grip.y + way * dy)
      outs.push(way * ((await topOf(page, name)) - top))
    }
    const pulls = [10, 40, 100, 300, 900]
    expect(outs[0]).toBeGreaterThan(3)
    for (let i = 1; i < outs.length; i += 1) {
      expect(outs[i], `${pulls[i]} px out`).toBeGreaterThan(outs[i - 1])
      expect(outs[i] / pulls[i], `${pulls[i]} px out, less than before`).toBeLessThan(outs[i - 1] / pulls[i - 1])
    }
    expect(outs[outs.length - 1]).toBeLessThanOrEqual(44)
    // Let go, it springs back. Caught on its way, it goes on from there.
    await page.mouse.move(grip.x, grip.y + way * 40)
    await page.mouse.up()
    await expect.poll(async () => kinds(await movesOf(page))).toEqual([{ on: name, duration: 640, easing: SPRING }])
    await seekMoves(page, 60)
    const midway = await topOf(page, name)
    expect(way * (midway - top)).toBeGreaterThan(1)
    await page.mouse.move(grip.x, grip.y)
    await page.mouse.down()
    expect(await topOf(page, name), 'caught where it is').toBeCloseTo(midway, 0)
    await page.mouse.move(grip.x, grip.y + way)
    expect(Math.abs((await topOf(page, name)) - midway), 'and goes on from there').toBeLessThanOrEqual(1.5)
    await page.mouse.up()
    await endMoves(page)
    expect(fake.puts).toHaveLength(0)
  })

  test("the drag's moves: a goal moved by its button changes places with its neighbour", async ({ page }) => {
    await open(page, [], true)
    const [own, next] = [await topOf(page, JAPAN.name), await topOf(page, LAPTOP.name)]
    await downOf(page, JAPAN.name).focus()
    const scrolled = await page.evaluate(() => window.scrollY)
    await page.keyboard.press('Enter')
    await expect.poll(() => namesOf(page)).toEqual([EMERGENCY.name, LAPTOP.name, JAPAN.name, GIFTS.name, CAR.name])
    await expect.poll(async () => (await movesOf(page)).length).toBe(2)
    const both = kinds(await movesOf(page))
    for (const on of [JAPAN.name, LAPTOP.name]) expect(both).toContainEqual({ on, duration: 360, easing: STANDARD })
    const by = (await page.evaluate(() => window.scrollY)) - scrolled
    expect(await topOf(page, JAPAN.name)).toBeCloseTo(own - by, 0)
    expect(await topOf(page, LAPTOP.name)).toBeCloseTo(next - by, 0)
    await endMoves(page)
    expect(await topOf(page, JAPAN.name)).toBeCloseTo(own + (await heightOf(page, LAPTOP.name)) - by, 0)
  })

  for (const [why, off] of [
    ['reduced motion', (page: Page) => page.emulateMedia({ reducedMotion: 'reduce' })],
    ['animations off', (page: Page) => page.addInitScript(() => localStorage.setItem('studiosc-animations', 'off'))],
  ] as const)
    test(`the drag's moves: with ${why} only the held row moves`, async ({ page }) => {
      await off(page)
      const fake = await open(page, [], true)
      const height = await heightOf(page, JAPAN.name)
      const grip = await gripOf(page, JAPAN.name)
      const own = await topOf(page, JAPAN.name)
      await page.mouse.move(grip.x, grip.y)
      await page.mouse.down()
      await page.mouse.move(grip.x, grip.y + height + 8, { steps: 4 })
      expect(await topOf(page, JAPAN.name), 'under the pointer').toBeCloseTo(own + height + 8, 0)
      expect(await topOf(page, LAPTOP.name), 'in its place at once').toBeCloseTo(own, 0)
      await page.mouse.up()
      await expect.poll(() => fake.puts.length).toBe(1)
      await expect.poll(() => namesOf(page)).toEqual([EMERGENCY.name, LAPTOP.name, JAPAN.name, GIFTS.name, CAR.name])
      expect(await topOf(page, JAPAN.name)).toBeCloseTo(own + (await heightOf(page, LAPTOP.name)), 0)
      expect(await movesOf(page)).toEqual([])
    })

  test('touch: the handle moves the goal at once, and the page stays where it is', async ({ page }, info) => {
    test.skip(info.project.name !== 'phone', 'a finger needs a touch screen')
    const fake = await open(page)
    const grip = await gripOf(page, JAPAN.name)
    const scrolled = await page.evaluate(() => window.scrollY)
    const height = await heightOf(page, JAPAN.name)
    const touch = await finger(page)
    await touch.down(grip)
    await touch.move(grip, height)
    await expect(rowOf(page, JAPAN.name)).toHaveAttribute('data-dragging', 'true')
    expect(await page.evaluate(() => window.scrollY)).toBe(scrolled)
    await touch.up()
    await expect.poll(() => fake.puts).toEqual([{ ids: [EMERGENCY.id, LAPTOP.id, JAPAN.id, GIFTS.id, CAR.id] }])
    await expect.poll(() => namesOf(page)).toEqual([EMERGENCY.name, LAPTOP.name, JAPAN.name, GIFTS.name, CAR.name])
  })

  test('touch: a call coming in puts the row back and sends nothing', async ({ page }, info) => {
    test.skip(info.project.name !== 'phone', 'a finger needs a touch screen')
    const fake = await open(page)
    const grip = await gripOf(page, JAPAN.name)
    const touch = await finger(page)
    await touch.down(grip)
    await touch.move(grip, await heightOf(page, JAPAN.name))
    await expect(rowOf(page, JAPAN.name)).toHaveAttribute('data-dragging', 'true')
    await touch.lost()
    await expect(page.locator('[data-dragging]')).toHaveCount(0)
    expect(await namesOf(page)).toEqual(START_NAMES)
    await upOf(page, CAR.name).click()
    await expect.poll(() => fake.puts).toEqual([{ ids: [EMERGENCY.id, JAPAN.id, LAPTOP.id, CAR.id, GIFTS.id] }])
  })

  test('touch: a drag begun beside the handle scrolls the page and moves no goal', async ({ page }, info) => {
    test.skip(info.project.name !== 'phone', 'a finger needs a touch screen')
    const fake = await open(page)
    await page.evaluate(() => window.scrollTo(0, 0))
    const box = (await rowOf(page, JAPAN.name).getByTestId('goal-saved').boundingBox())!
    const at = { x: box.x + box.width / 2, y: box.y + box.height / 2 }
    const touch = await finger(page)
    await touch.down(at)
    await touch.move(at, -150, 10)
    await expect.poll(() => page.evaluate(() => window.scrollY), 'the page scrolls').toBeGreaterThan(50)
    await expect(page.locator('[data-dragging]')).toHaveCount(0)
    await touch.up()
    expect(await namesOf(page)).toEqual(START_NAMES)
    await expect(page.getByTestId('goal-actions')).toHaveCount(0)
    await upOf(page, CAR.name).click()
    await expect.poll(() => fake.puts).toEqual([{ ids: [EMERGENCY.id, JAPAN.id, LAPTOP.id, CAR.id, GIFTS.id] }])
  })
})
