// STU-1042: the welcome tour's bubble goes straight to where it will end up, so a press on its buttons is not lost while
// the page scrolls behind it. Times are measured in the page: a slow machine makes a press late, never wrong.
import { expect, test } from '@playwright/test'
import type { Locator, Page, Request } from '@playwright/test'
import { placeBubble } from '../src/components/onboarding/placeBubble'
import { mockHousehold, withOnboarding, loanScheduleRoute } from './support/fixtures/household'
import { homeDue } from './support/homeDue'
import { addRoutes, apiRoute } from './support/mockApi'
import type { ApiMock } from './support/mockApi'
import { onPhone } from './support/transactions'

const ENDED = '/auth/complete-onboarding'
const PADDING = 12

/** The eight steps: title, words, and the mark of the part each points at. */
const STEPS = [
  ['Welcome to Home', 'This is your overview, where you can see all your financial information at a glance.', 'nav-home'],
  ['Manage your accounts', 'Track all your accounts - cash, savings, checking, and credit cards - in one place.', 'nav-accounts'],
  ['Record transactions', 'Add and categorize your income and expenses to keep track of your spending.', 'nav-transactions'],
  ['Set financial goals', 'Create budgets, savings goals, and track your progress toward financial milestones.', 'nav-allocations'],
  ['Current liquidity', 'See the money you can use now and your net worth, with the money in, money out and net for the selected period.', 'leading-figure'],
  ['Budgets', 'Monitor your spending against budget limits to stay on track with your financial goals.', 'budget-envelopes'],
  ['Due next', 'See the bills and income of the next 30 days, and mark them paid.', 'upcoming-expenses'],
  ['Spending breakdown', 'Open a breakdown of your posted spending by category for the dates shown, then pick a category to filter the list.', 'spending-breakdown'],
] as const

/** A box on the screen: top, left, width, height. */
type Box = [number, number, number, number]

/** What the page looked like on one frame. */
interface Frame {
  t: number
  y: number
  left: number
  top: number
  part: Box | null
  light: Box | null
}

interface Seen {
  step: number
  /** When the step's text appeared. */
  at: number
  /** Every frame since then, the first taken as the text appeared. */
  frames: Frame[]
  /** A finger stayed down long enough to be a long press. */
  long: boolean
}

/** When a press really happened: how long after the step's text it began, how long it was held, and whether it was a long press. */
interface Press {
  since: number
  held: number | null
  long: boolean
}

type Recording = Window & { __tour: Seen }

const tour = (page: Page): Locator => page.locator('[data-onboarding-overlay]')
const button = (page: Page, name: string): Locator => tour(page).getByRole('button', { name, exact: true })
const shows = (page: Page, n: number, timeout = 15_000): Promise<void> => expect(tour(page).getByText(`Step ${n} of 8`, { exact: true })).toBeVisible({ timeout })

/** The API requests each page has under way. */
const underWay = new WeakMap<Page, Set<Request>>()
/** The presses each page has seen, kept here as ending the tour loads the page again. */
const presses = new WeakMap<Page, Press[]>()

function watchReads(page: Page): void {
  const pending = new Set<Request>()
  underWay.set(page, pending)
  page.on('request', (request) => void (request.url().includes('/api/v1/') && pending.add(request)))
  page.on('requestfinished', (request) => void pending.delete(request))
  page.on('requestfailed', (request) => void pending.delete(request))
}

/** Home is shown, each of its reads for this visit has been answered, and no request is under way. */
async function loaded(page: Page): Promise<void> {
  await expect(page).toHaveURL(/\/$/)
  for (const part of ['envelopes', 'due-next']) await expect(page.getByTestId(part)).toBeVisible()
  await expect(page.getByTestId(/-(pending|outline)$/), 'Home has loaded').toHaveCount(0)
  await expect.poll(() => underWay.get(page)!.size, 'no request under way').toBe(0)
}

/** Notes, in the page, when each step's text appears and where everything is on every frame after. */
async function record(page: Page): Promise<void> {
  watchReads(page)
  const made: Press[] = []
  presses.set(page, made)
  await page.exposeFunction('__pressed', (press: Press) => made.push(press))
  await page.addInitScript((marks: string[]) => {
    const seen: Seen = { step: 0, at: 0, frames: [], long: false }
    Object.assign(window, { __tour: seen })
    // A load made again would put the page back where it was scrolled to, and the tour would have nowhere to go.
    history.scrollRestoration = 'manual'
    const look = (): void => {
      const bubble = document.querySelector('[data-onboarding-controls]')
      if (!bubble) return
      const box = bubble.getBoundingClientRect()
      const sides = (r?: DOMRect): Box | null => (r ? [r.top, r.left, r.width, r.height] : null)
      const part = [...document.querySelectorAll(`[data-onboarding="${marks[seen.step - 1]}"]`)].map((el) => el.getBoundingClientRect()).find((r) => r.width > 0)
      const light = document.querySelector('[data-onboarding-highlight]')?.getBoundingClientRect()
      seen.frames.push({ t: performance.now(), y: window.scrollY, left: box.left, top: box.top, part: sides(part), light: sides(light) })
    }
    new MutationObserver(() => {
      const step = Number(/Step (\d) of 8/.exec(document.querySelector('[data-onboarding-controls]')?.textContent ?? '')?.[1] ?? 0)
      if (!step || step === seen.step) return
      Object.assign(seen, { step, at: performance.now(), frames: [] })
      look()
    }).observe(document, { subtree: true, childList: true, characterData: true })
    const tick = (): void => {
      if (seen.step) look()
      requestAnimationFrame(tick)
    }
    requestAnimationFrame(tick)
    window.addEventListener('contextmenu', () => (seen.long = true), true)
    let down = 0
    let since = 0
    window.addEventListener('pointerdown', () => {
      down = performance.now()
      since = down - seen.at
      seen.long = false
    }, true)
    const ended = (held: number | null): void => void (window as unknown as { __pressed: (press: Press) => void }).__pressed({ since, held, long: seen.long })
    window.addEventListener('pointerup', () => ended(performance.now() - down), true)
    window.addEventListener('pointercancel', () => ended(null), true)
  }, STEPS.map(([, , mark]) => mark))
}

const recorded = (page: Page): Promise<Seen> => page.evaluate(() => (window as unknown as Recording).__tour)

async function open(page: Page): Promise<ApiMock> {
  const api = await mockHousehold(page, withOnboarding(homeDue))
  await addRoutes(page, [loanScheduleRoute(), apiRoute('PATCH', ENDED, homeDue.user)])
  await record(page)
  return api
}

/** Until the page's scroll, the part and the bubble have all stood still for a second. */
async function rest(page: Page): Promise<void> {
  await page.waitForFunction(() => {
    const { frames } = (window as unknown as Recording).__tour
    const last = frames[frames.length - 1]
    if (!last || last.light === null) return false
    const still = (f: Frame): boolean =>
      f.light !== null && [f.y - last.y, f.left - last.left, f.top - last.top, (f.part?.[0] ?? 0) - (last.part?.[0] ?? 0)].every((d) => Math.abs(d) <= 0.5)
    let i = frames.length - 1
    while (i > 0 && still(frames[i - 1])) i -= 1
    return performance.now() - frames[i].t >= 1000
  })
}

/** Goes from step `from` to step `to`, each press made at once. */
async function walk(page: Page, from: number, to: number): Promise<void> {
  for (let n = from; n < to; n += 1) {
    await shows(page, n)
    // Home's reads are all in before step 6.
    if (n === 5) await loaded(page)
    await button(page, 'Next').click()
  }
  await shows(page, to)
}

/** A press of 100 ms at the middle of where the button is as it starts, by mouse on desktop and by finger on the phone. */
async function press(page: Page, name: string, again = true): Promise<void> {
  const box = (await button(page, name).boundingBox())!
  const [x, y] = [box.x + box.width / 2, box.y + box.height / 2]
  if (!onPhone(page)) {
    await page.mouse.move(x, y)
    await page.mouse.down()
    await page.waitForTimeout(100)
    await page.mouse.up()
    return
  }
  const screen = await page.context().newCDPSession(page)
  for (;;) {
    await screen.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] })
    await page.waitForTimeout(100)
    await screen.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    // Held so long by a busy machine that it was a long press, which presses nothing: that was not a press of 100 ms.
    const long = await page.evaluate(() => {
      const seen = (window as unknown as Recording | { __tour?: undefined }).__tour
      const was = seen?.long ?? false
      if (seen) seen.long = false
      return was
    })
    if (!long || !again) break
  }
  await screen.detach()
}

/** Presses once `ms` have gone by since the step's text appeared, and the bubble is beside its part for that step. */
async function pressAfter(page: Page, n: number, ms: number, name: string, again = true): Promise<void> {
  await page.waitForFunction(
    ([step, after]) => {
      const seen = (window as unknown as Recording).__tour
      return seen.step === step && performance.now() - seen.at >= after && document.querySelector('[data-onboarding-highlight]') !== null
    },
    [n, ms] as const,
  )
  await press(page, name, again)
}

/** Waits for rest, then holds the bubble to `placeBubble` for the part as it is, and the highlight to the part. */
async function beside(page: Page, n: number): Promise<void> {
  await shows(page, n)
  await rest(page)
  const at = await page.evaluate((mark) => {
    const box = (el: Element) => {
      const { top, left, width, height } = el.getBoundingClientRect()
      return { top, left, width, height }
    }
    const bubble = document.querySelector<HTMLElement>('[data-onboarding-controls]')!
    return {
      part: [...document.querySelectorAll(`[data-onboarding="${mark}"]`)].map(box).find((r) => r.width > 0)!,
      light: box(document.querySelector('[data-onboarding-highlight]')!),
      bubble: box(bubble),
      size: { width: bubble.offsetWidth, height: bubble.offsetHeight },
      viewport: { width: window.innerWidth, height: window.innerHeight },
    }
  }, STEPS[n - 1][2])
  const around = { top: at.part.top - PADDING, left: at.part.left - PADDING, width: at.part.width + PADDING * 2, height: at.part.height + PADDING * 2 }
  const place = placeBubble(around, at.size, at.viewport)
  for (const side of ['top', 'left'] as const) expect(Math.abs(at.bubble[side] - place[side]), `step ${n}: bubble ${side}`).toBeLessThanOrEqual(1)
  for (const side of ['top', 'left', 'width', 'height'] as const) expect(Math.abs(at.light[side] - around[side]), `step ${n}: highlight ${side}`).toBeLessThanOrEqual(1)
}

/** Whether `done` comes about. */
const happens = (done: Promise<unknown>): Promise<boolean> => done.then(() => true, () => false)

/**
 * Ending the tour hides it and loads the page again, where the mocked household is shown the tour anew. So the load is
 * what shows that the press counted: the gap with no tour in it is too short to be sure of seeing. Ask before pressing.
 */
const reload = (page: Page): Promise<unknown> => page.waitForEvent('load', { timeout: 15_000 })

// Each test walks the tour with animations on: long enough for a busy machine.
test.beforeEach(() => test.setTimeout(120_000))

test('a held press on Next counts at every step', async ({ page }) => {
  const api = await open(page)
  await page.goto('/')
  for (let n = 1; n < 8; n += 1) {
    await shows(page, n)
    if (n === 5) await loaded(page)
    await pressAfter(page, n, 200, 'Next')
    await shows(page, n + 1)
  }
  const ended = reload(page)
  await pressAfter(page, 8, 200, 'Get started')
  await ended
  expect(api.count('PATCH', ENDED)).toBe(1)
})

/** Why a press missed its moment, if it did: it was to start `ms` after the step's text and be held 100 ms. */
function missed(press: Press, ms: number): string | null {
  if (press.long || press.held === null) return 'it was a long press'
  if (press.since - ms > 100) return `it began ${Math.round(press.since - ms)} ms late`
  if (press.held > 200) return `it was held ${Math.round(press.held)} ms`
  return null
}

test('a held press counts at any moment of steps 6 and 7', async ({ page }) => {
  test.setTimeout(600_000)
  const api = await open(page)
  const lost: string[] = []
  let skipped = 0
  for (const n of [6, 7])
    for (const name of ['Next', 'Previous', 'Skip'])
      for (const ms of [100, 200, 300, 400, 500]) {
        const which = `${name} at step ${n} after ${ms} ms`
        // A busy machine can miss the moment: then the whole case is done again.
        for (let tries = 1; ; tries += 1) {
          await page.goto('/')
          await walk(page, 1, n - 1)
          if (n === 7) await rest(page)
          else await loaded(page)
          await button(page, 'Next').click()
          await shows(page, n)
          const made = presses.get(page)!
          made.length = 0
          const ended = name === 'Skip' ? happens(reload(page)) : null
          await pressAfter(page, n, ms, name, false)
          await expect.poll(() => made.length, 'the press was seen').toBeGreaterThan(0)
          const why = missed(made[0], ms)
          const did = ended ? await ended : await happens(shows(page, name === 'Next' ? n + 1 : n - 1, why ? 1_000 : 15_000))
          if (ended && did) skipped += 1
          if (why && tries < 5) continue
          if (why) lost.push(`${which}: missed its moment 5 times, the last because ${why}`)
          else if (!did) lost.push(which)
          break
        }
      }
  expect(lost).toEqual([])
  expect(api.count('PATCH', ENDED)).toBe(skipped)
})

test('the bubble goes straight to its place at steps 6 and 7', async ({ page }) => {
  await open(page)
  await page.goto('/')
  await walk(page, 1, 5)
  await loaded(page)
  await rest(page)
  for (const n of [6, 7]) {
    await button(page, 'Next').click()
    await shows(page, n)
    await rest(page)
    const { at, frames } = await recorded(page)
    const last = frames[frames.length - 1]
    const near = (a: Frame, b: Frame): boolean => Math.abs(a.left - b.left) <= 1 && Math.abs(a.top - b.top) <= 1
    // From the first frame at the final place on, every one is there, and every one before it is where the step began.
    const there = frames.findIndex((f) => near(f, last))
    const astray = frames.flatMap((f, i) => (near(f, i < there ? frames[0] : last) ? [] : [{ frame: i, ms: Math.round(f.t - at), to: [Math.round(f.left), Math.round(f.top)] }]))
    expect(astray, `step ${n}: off both the first and the final place`).toEqual([])
    // Six frames are 100 ms: a machine that draws them more slowly is not held to the clock.
    expect(there <= 6 || frames[there].t - at <= 100, `step ${n}: there on frame ${there}, after ${Math.round(frames[there].t - at)} ms`).toBe(true)
  }
})

test('at rest the bubble is beside its part at every step', async ({ page }) => {
  await open(page)
  await page.goto('/')
  for (let n = 1; n <= 8; n += 1) {
    await beside(page, n)
    if (n < 8) await button(page, 'Next').click()
  }
})

/** Where the part of the step shown is on the page, however far the page is scrolled. */
const partOnPage = (page: Page, n: number): Promise<number> =>
  page.evaluate(
    (mark) => [...document.querySelectorAll(`[data-onboarding="${mark}"]`)].map((el) => el.getBoundingClientRect()).find((r) => r.width > 0)!.top + window.scrollY,
    STEPS[n - 1][2],
  )

/**
 * Presses a button of the tour in the page, on the first frame of step `step` at which the page is on its way to `end`
 * and not there yet, and the part marked `mark` is whole on the screen, or is not. The place it was pressed at, or null
 * when the scroll was over before such a frame came.
 */
const pressAsItScrolls = (page: Page, when: { step: number; name: string; end: number; mark: string; whole: boolean | null; past?: number }): Promise<number | null> =>
  page.evaluate(
    ({ step, name, end, mark, whole, past }) =>
      new Promise<number | null>((done) => {
        const started = performance.now()
        const look = (): void => {
          const seen = (window as unknown as Recording).__tour
          const y = window.scrollY
          if (performance.now() - started > 5_000) return done(null)
          if (seen.step !== step) return void requestAnimationFrame(look)
          // Towards this step's own end, from where the step began: what is left of an earlier scroll does not count.
          const moved = (y - seen.frames[0].y) * Math.sign(end - seen.frames[0].y) > 1
          if (moved && Math.abs(y - end) <= 1) return done(null)
          const part = [...document.querySelectorAll(`[data-onboarding="${mark}"]`)].map((el) => el.getBoundingClientRect()).find((r) => r.width > 0)
          const isWhole = !!part && part.top >= 72 && part.bottom <= window.innerHeight - 72
          if (!moved || y <= (past ?? -1) || (whole !== null && whole !== isWhole)) return void requestAnimationFrame(look)
          ;[...document.querySelectorAll<HTMLButtonElement>('[data-onboarding-controls] button')].find((b) => b.textContent === name)!.click()
          done(y)
        }
        look()
      }),
    when,
  )

/** Where the page comes to rest at steps 5, 6 and 7, gone to one after the other. Ends at step 7. */
async function places(page: Page): Promise<{ five: number; six: number; seven: number }> {
  await page.goto('/')
  await walk(page, 1, 5)
  await loaded(page)
  await rest(page)
  const five = await scrolled(page)
  await button(page, 'Next').click()
  await shows(page, 6)
  await rest(page)
  const six = await scrolled(page)
  await button(page, 'Next').click()
  await shows(page, 7)
  await rest(page)
  return { five, six, seven: await scrolled(page) }
}

/** From step `from` back to step `to`, then on to it again, each at rest. */
async function back(page: Page, from: number, to: number): Promise<void> {
  for (let n = from; n > to; n -= 1) {
    await button(page, 'Previous').click()
    await shows(page, n - 1)
    await rest(page)
  }
}

/** At rest beside its part, and a press of 100 ms on Next moves on by exactly one step. */
async function ends(page: Page, n: number): Promise<void> {
  await beside(page, n)
  await press(page, 'Next')
  await shows(page, n + 1)
}

const scrolled = (page: Page): Promise<number> => page.evaluate(() => window.scrollY)

test('the bubble ends beside its part when the page changes on the way', async ({ page }) => {
  await open(page)

  await test.step('late answers', async () => {
    let release = (): void => undefined
    const held = new Promise<void>((resolve) => (release = resolve))
    await page.route(
      (url) => ['/api/v1/allocations/', '/api/v1/dashboard/snapshot'].includes(url.pathname),
      async (route) => {
        await held
        return route.fallback()
      },
    )
    await page.goto('/')
    for (let n = 1; n < 6; n += 1) {
      await shows(page, n)
      await button(page, 'Next').click()
    }
    await shows(page, 6)
    await page.waitForFunction(() => window.scrollY > 0)
    const before = await partOnPage(page, 6)
    release()
    await loaded(page)
    await beside(page, 6)
    expect(Math.abs((await partOnPage(page, 6)) - before), 'the answers moved the part').toBeGreaterThan(2)
    await ends(page, 6)
  })

  await test.step('a resize', async () => {
    const size = page.viewportSize()!
    const narrower = { width: size.width - (onPhone(page) ? 70 : 440), height: size.height }
    const partTop = (): Promise<number> => page.getByTestId('envelopes').evaluate((el) => el.closest('[data-onboarding]')!.getBoundingClientRect().top)
    await page.goto('/')
    await walk(page, 1, 6)
    await rest(page)
    const unresized = await partTop()
    const end = await scrolled(page)
    // A busy machine can let the scroll end before the window has changed: then it is done again.
    let resizedAt = end
    for (let tries = 0; tries < 5 && resizedAt >= end - 1; tries += 1) {
      await page.setViewportSize(size)
      await button(page, 'Previous').click()
      await shows(page, 5)
      await rest(page)
      await page.evaluate(() => window.addEventListener('resize', () => Object.assign(window, { __resizedAt: window.scrollY }), { once: true }))
      await button(page, 'Next').click()
      await page.waitForFunction(() => window.scrollY > 0)
      await page.setViewportSize(narrower)
      await shows(page, 6)
      await rest(page)
      resizedAt = await page.evaluate(() => (window as unknown as { __resizedAt: number }).__resizedAt)
    }
    expect(resizedAt, 'resized during the scroll').toBeLessThan(end - 1)
    expect(Math.abs((await partTop()) - unresized), 'the part came to rest elsewhere').toBeGreaterThan(2)
    await ends(page, 6)
    await page.setViewportSize(size)
  })

  await test.step('Next, then Previous', async () => {
    const { six, seven } = await places(page)
    await back(page, 7, 5)
    // A busy machine can let a scroll end before its press: then both are done again.
    let next: number | null = null
    let previous: number | null = null
    for (let tries = 0; tries < 5 && previous === null; tries += 1) {
      await button(page, 'Next').click()
      // Late enough in the scroll of step 6 that step 7 has to scroll, and the other way.
      next = await pressAsItScrolls(page, { step: 6, name: 'Next', end: six, mark: 'upcoming-expenses', whole: false, past: seven + 1 })
      if (next !== null) previous = await pressAsItScrolls(page, { step: 7, name: 'Previous', end: seven, mark: 'budget-envelopes', whole: null })
      if (previous === null) {
        await page.goto('/')
        await walk(page, 1, 5)
        await loaded(page)
        await rest(page)
      }
    }
    expect(next, 'Next during the scroll of step 6').not.toBeNull()
    expect(previous, 'Previous during the scroll of step 7, on its own way').not.toBeNull()
    expect(previous!).toBeLessThan(next!)
    await ends(page, 6)
  })
})

test('a step changed during a scroll stops the page when its part is in view', async ({ page }) => {
  test.setTimeout(180_000)
  // Taller on a phone: at 844 px step 7's part is whole on the screen for only 130 px of the scroll, about one frame.
  if (onPhone(page)) await page.setViewportSize({ width: 390, height: 1000 })
  await open(page)
  const { five, six, seven } = await places(page)

  for (const way of [
    { name: 'Next', from: 5, step: 6, to: 7, end: six, mark: 'upcoming-expenses', on: 8 },
    { name: 'Previous', from: 6, step: 7, to: 6, end: seven, mark: 'budget-envelopes', on: 7 },
  ] as const)
    await test.step(way.name, async () => {
      /** Changes the step during the scroll. A busy machine can draw no frame in the moment: then it is done again. */
      const change = async (): Promise<void> => {
        let at: number | null = null
        for (let tries = 0; tries < 5 && at === null; tries += 1) {
          await page.goto('/')
          await walk(page, 1, way.from === 5 ? 5 : 6)
          await loaded(page)
          await rest(page)
          expect(await scrolled(page), `at rest at step ${way.from}`).toBeCloseTo(way.from === 5 ? five : six, 0)
          await button(page, 'Next').click()
          at = await pressAsItScrolls(page, { step: way.step, name: way.name, end: way.end, mark: way.mark, whole: true })
        }
        expect(at, `${way.name} during the scroll of step ${way.step}, with the next part whole on the screen`).not.toBeNull()
      }

      // Left alone: from the new step's first highlight through to rest, the page stands where it is.
      await change()
      await shows(page, way.to)
      await rest(page)
      const { frames } = await recorded(page)
      const lit = frames.slice(frames.findIndex((f) => f.light !== null))
      expect(Math.max(...lit.map((f) => Math.abs(f.y - lit[0].y))), `how far the page moved on at step ${way.to}`).toBeLessThanOrEqual(1)

      await change()
      await pressAfter(page, way.to, 0, 'Next')
      await shows(page, way.on)
    })
})

test('a scroll that never happens is given up on once', async ({ page }) => {
  // Taller than usual: ahead or not, the bubble is in the same place at 844 px on a phone, and 4 px apart at 900.
  await page.setViewportSize({ width: page.viewportSize()!.width, height: 1000 })
  await open(page)
  await page.goto('/')
  await walk(page, 1, 5)
  await loaded(page)
  await rest(page)
  await page.evaluate(() => {
    Element.prototype.scrollIntoView = () => undefined
  })
  const from = await scrolled(page)
  await button(page, 'Next').click()
  await shows(page, 6)
  // Watched for three seconds, from well after the first give-up, which comes 700 ms after the step.
  await page.waitForFunction(() => performance.now() - (window as unknown as Recording).__tour.at >= 5_000)
  const { at, frames } = await recorded(page)
  const after = frames.filter((f) => f.t - at >= 2_000)
  expect(after[after.length - 1].t - after[0].t, 'watched for long enough').toBeGreaterThan(2_500)
  expect(await scrolled(page), 'the page never moved').toBe(from)
  expect(after[0].part![0], 'the part is off the screen').toBeGreaterThanOrEqual((await page.evaluate(() => window.innerHeight)) - 72)
  const places = new Set(after.map((f) => `${Math.round(f.left)},${Math.round(f.top)}`))
  expect([...places], 'the bubble stays where it is').toHaveLength(1)
})

test('the scroll stays smooth, and instant without motion', async ({ page }) => {
  await open(page)
  /**
   * At steps 6 and 7: the places the page passed through, the frames from the step's first highlight on with the page
   * anywhere but at its end, and, when it moves, by how much the highlight was ever off its part.
   */
  const scrolls = async (smooth: boolean): Promise<{ between: number; late: number; off: number }[]> => {
    await page.goto('/')
    await walk(page, 1, 5)
    await loaded(page)
    const found: { between: number; late: number; off: number }[] = []
    for (const n of [6, 7]) {
      await rest(page)
      // Read before the press: without motion the page is there before the step's first frame.
      const from = await scrolled(page)
      await button(page, 'Next').click()
      await shows(page, n)
      await rest(page)
      const { frames } = await recorded(page)
      const to = frames[frames.length - 1].y
      expect(Math.abs(to - from), `step ${n} scrolls`).toBeGreaterThan(20)
      const [low, high] = [Math.min(from, to), Math.max(from, to)]
      const between = new Set(frames.map((f) => f.y).filter((y) => y > low + 1 && y < high - 1)).size
      const lit = frames.findIndex((f) => f.light !== null)
      const late = frames.slice(lit).filter((f) => Math.abs(f.y - to) > 1).length
      let off = 0
      if (smooth) {
        const first = frames.findIndex((f) => Math.abs(f.y - from) > 0.5)
        expect(frames.slice(first).filter((f) => f.light === null || f.part === null).length, `step ${n}: frames with no highlight, once the page moves`).toBe(0)
        // The highlight is drawn from the part as it was on this frame, the one before, or the one before that.
        const apart = (light: Box, part: Box): number =>
          Math.max(...[part[0] - PADDING, part[1] - PADDING, part[2] + PADDING * 2, part[3] + PADDING * 2].map((side, i) => Math.abs(light[i] - side)))
        off = Math.max(...frames.flatMap((f, i) => (i < first ? [] : [Math.min(...frames.slice(Math.max(0, i - 2), i + 1).map((g) => (g.part ? apart(f.light!, g.part) : Infinity)))])))
      }
      found.push({ between, late, off })
      await beside(page, n)
    }
    return found
  }
  for (const { between, off } of await scrolls(true)) {
    expect(between, 'places in between').toBeGreaterThan(0)
    expect(off, 'the highlight stays with the part').toBeLessThanOrEqual(1)
  }
  await page.emulateMedia({ reducedMotion: 'reduce' })
  const atOnce = { between: 0, late: 0, off: 0 }
  expect(await scrolls(false), 'reduced motion').toEqual([atOnce, atOnce])
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  await page.addInitScript(() => localStorage.setItem('studiosc-animations', 'off'))
  expect(await scrolls(false), 'animations off').toEqual([atOnce, atOnce])
})

test('the words, the order, the focus and the keys are as they were', async ({ page }) => {
  const api = await open(page)
  await page.goto('/')
  const bubble = tour(page).getByRole('dialog')
  const primary = (n: number): Locator => button(page, n === 8 ? 'Get started' : 'Next')
  for (const [i, [title, says]] of STEPS.entries()) {
    const n = i + 1
    await shows(page, n)
    await expect(bubble.getByRole('heading')).toHaveText(title)
    await expect(bubble.locator('p')).toHaveText(says)
    await expect(primary(n)).toBeFocused()
    // Tab goes round the bubble's controls and no further.
    const controls = ['Skip', ...(n > 1 ? ['Previous'] : []), n === 8 ? 'Get started' : 'Next']
    for (const name of controls) {
      await page.keyboard.press('Tab')
      await expect(button(page, name)).toBeFocused()
    }
    for (const name of [...controls].reverse().slice(1).concat(controls[controls.length - 1])) {
      await page.keyboard.press('Shift+Tab')
      await expect(button(page, name)).toBeFocused()
    }
    if (n === 2) {
      // Space on Previous, then Enter to come back.
      await page.keyboard.press('Shift+Tab')
      await page.keyboard.press(' ')
      await shows(page, 1)
      await page.keyboard.press('Enter')
      await shows(page, 2)
    }
    if (n < 8) await page.keyboard.press(n % 2 ? 'Enter' : ' ')
  }
  const ended = reload(page)
  await page.keyboard.press('Escape')
  await ended
  expect(api.count('PATCH', ENDED)).toBe(1)
})
