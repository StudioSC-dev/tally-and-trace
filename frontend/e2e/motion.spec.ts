// STU-972, STU-1004: what moves and what doesn't. Tab pages are just there, an account opens out of its row and closes back
// into it, and focus follows. Lengths and directions are read from the browser's own animations. The API is faked.
import { expect, test } from '@playwright/test'
import type { Locator, Page } from '@playwright/test'
import type { Account, FullTransaction, PaginatedResponse, Tag, Transaction } from '@tally-trace/shared'
import { acct, allAccountDetailRoutes, household, HOUSEHOLD_NOW, householdViewRoutes, mockHousehold, noAccountsHousehold, withOnboarding } from './support/fixtures/household'
import type { HouseholdData } from './support/fixtures/household'
import { openAccountList } from './support/accountSelect'
import { addButton } from './support/add'
import { openAvatarMenu } from './support/avatarMenu'
import { mockEveryPage } from './support/everyPage'
import { addRoutes, apiRoute, errorRoute, loginRoute, mockApi, queryRoute } from './support/mockApi'
import { moved, recordMotion } from './support/pageRules'
import { trackOf } from './support/switch'
import { recordWords, REFUSED, saveServer, saveToast, slowReplies, stopClock, words } from './support/saves'
import type { Reply, SaveServer } from './support/saves'

const READY_MS = 15_000
const GROW_MS = 260
const TAG = household.tags[0] as Tag
const ACCOUNT_ID = 13
const ACCOUNT = household.accounts.find((a) => a.id === ACCOUNT_ID) as Account
const CLOSED = acct({ id: 18, name: 'Old passbook', account_type: 'savings', balance: 0, is_active: false })
const ACCOUNT_PATH = `/accounts/${ACCOUNT_ID}`
const DATA: HouseholdData = { ...household, accounts: [...household.accounts, CLOSED] }

interface Rect {
  left: number
  top: number
  width: number
  height: number
}
interface Move {
  on: 'page' | 'box' | 'other'
  duration: number
  /** The first and last keyframes' transforms and opacities. */
  from: { transform?: string; opacity?: string }
  to: { transform?: string; opacity?: string }
  /** The box's own size and place, before any transform. */
  box: Rect
  scrollY: number
}
interface Drawn {
  path: string
  left: number
  top: number
}
interface Recorder {
  moves: Move[]
  /** New pages first drawn with no move running, each with its left edge and the scroll place on that frame. */
  still: Drawn[]
  /** Addresses for which the page being left was scrolled, while it was still the one on screen. */
  jumped: string[]
  /** Every effect begun on the page or the box, by a script or by CSS, however short. */
  begun: string[]
}
type WithRecorder = Window & { __pages: Recorder }

/**
 * Runs in the page before its own scripts: records each script animation once, on the first frame it is drawn.
 * Forecast's chart is wiped in on a first visit, which forecast-chart.spec.ts checks, so that one move is left out.
 */
function record(): void {
  const recorder: Recorder = { moves: [], still: [], jumped: [], begun: [] }
  ;(window as unknown as WithRecorder).__pages = recorder
  const seen = new WeakSet<Animation>()
  let shown: Element | null | undefined
  let path = ''
  const scroll = window.scrollTo.bind(window)
  window.scrollTo = (...args: unknown[]) => {
    if (path && location.pathname !== path && document.querySelector('[data-route-root] > *') === shown) recorder.jumped.push(location.pathname)
    ;(scroll as (...given: unknown[]) => void)(...args)
  }
  // Told as it begins, since an effect of 1ms can be over between two frames.
  const begin = (kind: string, target: EventTarget | null): void => {
    if (target instanceof Element && target.matches('[data-route-root], [data-route-root] > *, [data-page-box]')) recorder.begun.push(`${kind} on ${target.tagName}`)
  }
  document.addEventListener('animationstart', (event) => begin(event.animationName, event.target), true)
  document.addEventListener('transitionrun', (event) => begin(event.propertyName, event.target), true)
  const animate = Element.prototype.animate
  Element.prototype.animate = function (...args) {
    begin('script', this)
    return animate.apply(this, args)
  }
  const tick = (): void => {
    const running = document.getAnimations().filter((a) => !(a instanceof CSSAnimation) && !(a instanceof CSSTransition) && !(a.effect as KeyframeEffect).target?.matches('[data-testid="forecast-chart-drawing"]'))
    for (const animation of running) {
      if (seen.has(animation)) continue
      seen.add(animation)
      const effect = animation.effect as KeyframeEffect
      const target = effect.target as HTMLElement
      const frames = effect.getKeyframes()
      const pick = (frame: ComputedKeyframe) => ({ transform: frame.transform as string | undefined, opacity: frame.opacity as string | undefined })
      recorder.moves.push({
        on: target.matches('[data-page-box]') ? 'box' : target.matches('[data-route-root]') ? 'page' : 'other',
        duration: Number(effect.getComputedTiming().duration),
        from: pick(frames[0]),
        to: pick(frames[frames.length - 1]),
        box: { left: target.offsetLeft, top: target.offsetTop, width: target.offsetWidth, height: target.offsetHeight },
        scrollY: Math.round(window.scrollY),
      })
    }
    const page = document.querySelector('[data-route-root] > *')
    if (page !== shown && location.pathname !== path) {
      if (running.length === 0) recorder.still.push({ path: location.pathname, left: page?.getBoundingClientRect().left ?? NaN, top: Math.round(window.scrollY) })
      path = location.pathname
    }
    shown = page
    requestAnimationFrame(tick)
  }
  requestAnimationFrame(tick)
}

/** The moves recorded since the last call. */
const moves = (page: Page): Promise<Recorder> =>
  page.evaluate(() => {
    const recorder = (window as unknown as WithRecorder).__pages
    return { moves: recorder.moves.splice(0), still: recorder.still.splice(0), jumped: recorder.jumped.splice(0), begun: recorder.begun.splice(0) }
  })

async function settled(page: Page): Promise<void> {
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible({ timeout: READY_MS })
  await page.waitForLoadState('networkidle')
  await expect(page.locator('main [aria-busy="true"]')).toHaveCount(0)
}

async function open(page: Page, path: string): Promise<void> {
  await page.addInitScript(record)
  await mockHousehold(page, DATA)
  await addRoutes(page, [
    ...allAccountDetailRoutes(DATA),
    ...householdViewRoutes(DATA),
    queryRoute<PaginatedResponse<Transaction>>('GET', '/transactions/', () => ({
      items: household.transactions.slice(0, 25),
      total: 60,
      has_more: true,
      skip: 0,
      limit: 25,
    })),
  ])
  await page.goto(path)
  await settled(page)
  expect((await moves(page)).moves, 'a load moves nothing').toEqual([])
}

/** Nothing of a move is left: one page, no box, no transform on it or around it, and no clipping. */
const expectSettled = (page: Page): Promise<void> =>
  expect
    .poll(() =>
      page.evaluate(() => {
        const root = document.querySelector('main [data-route-root]')
        const styled: string[] = []
        for (let el: Element | null = root?.firstElementChild ?? null; el; el = el.parentElement) {
          const s = getComputedStyle(el)
          if (s.transform !== 'none' || s.willChange !== 'auto' || s.opacity !== '1' || s.overflowX === 'clip') styled.push(el.tagName)
        }
        return {
          pages: document.querySelectorAll('main > [data-route-root]').length,
          // The sign of a slow page change is always there, empty, beside the page (STU-1003).
          inMain: document.querySelectorAll('main > :not(.page-sign)').length,
          contents: root?.children.length,
          headings: document.querySelectorAll('h1').length,
          boxes: document.querySelectorAll('[data-page-box]').length,
          running: document.getAnimations().filter((a) => !(a instanceof CSSTransition) && !(a instanceof CSSAnimation)).length,
          styled,
        }
      }),
    )
    .toEqual({ pages: 1, inMain: 1, contents: 1, headings: 1, boxes: 0, running: 0, styled: [] })

/** Waits for the navigation just asked for to have moved something. */
const started = (page: Page): Promise<void> =>
  expect.poll(() => page.evaluate(() => (window as unknown as WithRecorder).__pages.moves.length), 'a move ran').toBeGreaterThan(0)

/** Nothing moved: within a page, or once the page at `path` was drawn. */
async function expectNoMove(page: Page, path?: string): Promise<void> {
  if (path) await expect.poll(() => page.evaluate(() => (window as unknown as WithRecorder).__pages.still.map((drawn) => drawn.path))).toEqual([path])
  await settled(page)
  await expectSettled(page)
  const { moves: ran, begun } = await moves(page)
  expect(ran).toEqual([])
  expect(begun, 'nothing began on the page or a box').toEqual([])
}

/** The page at `path` was there the first time it was drawn, scrolled to `top`, and it is still there. */
async function expectThere(page: Page, path: string, top = 0): Promise<void> {
  const recorded = (): Promise<Drawn[]> => page.evaluate(() => (window as unknown as WithRecorder).__pages.still)
  await expect.poll(async () => (await recorded()).map((drawn) => drawn.path)).toEqual([path])
  const [first] = await recorded()
  const jumped = await page.evaluate(() => (window as unknown as WithRecorder).__pages.jumped)
  await expectNoMove(page)
  expect(jumped, 'the page being left stays where it was').toEqual([])
  const now = await page.evaluate(() => ({ left: document.querySelector('[data-route-root] > *')?.getBoundingClientRect().left, top: Math.round(window.scrollY) }))
  expect({ left: first.left, top: first.top }, 'in its place on its first frame').toEqual({ left: now.left, top })
  expect(now.top).toBe(top)
}

/** What the box covers at a keyframe. */
function covered(move: Move, transform: string | undefined): Rect {
  if (transform === 'none') return move.box
  const [x, y, sx, sy] = /^translate\((.+?)px, (.+?)px\) scale\((.+?), (.+?)\)$/.exec(transform ?? '')?.slice(1).map(Number) ?? []
  return { left: move.box.left + x, top: move.box.top + y, width: move.box.width * sx, height: move.box.height * sy }
}

const near = (a: Rect, b: Rect): void => {
  for (const side of ['left', 'top', 'width', 'height'] as const) expect(Math.abs(a[side] - b[side]), side).toBeLessThan(1.5)
}

async function expectBox(page: Page, direction: 'grows' | 'shrinks', row: Rect): Promise<void> {
  await started(page)
  await expectSettled(page)
  const { moves: ran, still, jumped } = await moves(page)
  const boxes = ran.filter((m) => m.on === 'box')
  expect(boxes, 'one box').toHaveLength(1)
  expect(ran.filter((m) => m.on !== 'box' && (m.from.transform ?? m.to.transform)), 'the page itself does not slide').toEqual([])
  for (const move of ran) {
    expect(move.duration).toBeGreaterThan(1)
    expect(move.duration).toBeLessThanOrEqual(GROW_MS)
  }
  const [box] = boxes
  const [small, large] = direction === 'grows' ? [box.from, box.to] : [box.to, box.from]
  expect(large.transform).toBe('none')
  near(covered(box, small.transform), row)
  expect(box.box.height, 'as tall as the window').toBe(page.viewportSize()?.height)
  expect(still, 'the page is never drawn before it moves').toEqual([])
  expect(jumped, 'the page being left stays where it was').toEqual([])
}

const navTab = (page: Page, name: string): Locator =>
  page.locator('nav').getByRole('link', { name, exact: true }).filter({ visible: true }).first()
/** How many pixels two screenshots differ in. The browser decodes them, so no PNG library is needed. */
const differs = (page: Page, one: Buffer, other: Buffer): Promise<number> =>
  page.evaluate(
    async (sources) => {
      const [a, b] = await Promise.all(
        sources.map(async (source) => {
          const bitmap = await createImageBitmap(await (await fetch(`data:image/png;base64,${source}`)).blob())
          const canvas = new OffscreenCanvas(bitmap.width, bitmap.height).getContext('2d')!
          canvas.drawImage(bitmap, 0, 0)
          return canvas.getImageData(0, 0, bitmap.width, bitmap.height).data
        }),
      )
      let count = Math.abs(a.length - b.length)
      for (let at = 0; at < a.length; at += 4) if ([0, 1, 2].some((c) => Math.abs(a[at + c] - b[at + c]) > 24)) count += 1
      return count
    },
    [one.toString('base64'), other.toString('base64')],
  )
const heading = (page: Page): Locator => page.getByRole('heading', { level: 1 })
const row = (page: Page, id = ACCOUNT_ID): Locator => page.locator(`[data-testid="account-card"][data-account-id="${id}"]`)
const rowLink = (page: Page, id = ACCOUNT_ID): Locator => page.getByTestId(`account-detail-link-${id}`)
const rowRect = (page: Page, id = ACCOUNT_ID): Promise<Rect> =>
  row(page, id).evaluate((el) => {
    const { left, top, width, height } = el.getBoundingClientRect()
    return { left, top, width, height }
  })
/** The middle of the row is what is pressed, so it is put clear of the bars first: the press then scrolls nothing. */
const rowInView = (page: Page, id = ACCOUNT_ID): Promise<void> => rowLink(page, id).evaluate((el) => el.scrollIntoView({ block: 'center', behavior: 'instant' }))
const back = (page: Page): Locator => page.getByTestId('account-detail-back')
/** An in-app move, by address. */
const go = (page: Page, path: string): Promise<void> => page.evaluate((to) => window.history.pushState({}, '', to), path)
const scrollY = (page: Page): Promise<number> => page.evaluate(() => Math.round(window.scrollY))
const scrollTo = (page: Page, top: number): Promise<void> => page.evaluate((y) => window.scrollTo({ top: y, behavior: 'instant' }), top)

async function openFromRow(page: Page): Promise<Rect> {
  await rowInView(page)
  const rect = await rowRect(page)
  await rowLink(page).click()
  await expect(page.getByTestId('account-detail-title')).toHaveText(ACCOUNT.name)
  return rect
}

// ─── AC1 ────────────────────────────────────────────────────────────────────────────────────────

test('tabs', async ({ page }, testInfo) => {
  await open(page, '/')
  // On a slow device too, the page must be in its place the first time it is drawn.
  await (await page.context().newCDPSession(page)).send('Emulation.setCPUThrottlingRate', { rate: 4 })
  const paths: Record<string, string> = { Home: '/', Accounts: '/accounts', Activity: '/transactions', Plans: '/allocations', Forecast: '/forecast' }
  const tab = async (name: string, top = 0): Promise<void> => {
    await navTab(page, name).click()
    await expectThere(page, paths[name], top)
    await expect(navTab(page, name)).toHaveAttribute('aria-current', 'page')
  }
  // One after the other, there and back, and not only neighbours.
  for (const name of ['Accounts', 'Activity', 'Plans', 'Forecast', 'Plans', 'Activity', 'Accounts', 'Home', 'Plans', 'Accounts']) await tab(name)
  // The wordmark, on the bar that has one.
  if (testInfo.project.name === 'desktop') {
    await page.locator('nav').getByRole('link', { name: 'Tally & Trace' }).click()
    await expectThere(page, '/')
  } else await tab('Home')
  // A link, Back and Forward.
  const link = page.locator('main a[href="/forecast"]').first()
  await link.evaluate((el) => el.scrollIntoView({ block: 'center', behavior: 'instant' }))
  const top = await scrollY(page)
  await link.click()
  await expectThere(page, '/forecast')
  await page.goBack()
  await expectThere(page, '/', top)
  await page.goForward()
  await expectThere(page, '/forecast')

  // A page is back at its place the first time it is drawn, and stays there.
  await tab('Activity')
  await scrollTo(page, 150)
  await tab('Plans')
  await page.goBack()
  await expectThere(page, '/transactions', 150)
  await tab('Home', top)
  await tab('Activity', 150)
})

test('same tab moves nothing', async ({ page }) => {
  await open(page, '/accounts')
  await navTab(page, 'Accounts').click()
  await expectNoMove(page)
  // Nor does a filter, or another section of the page.
  await page.getByTestId('tag-filter').selectOption(String(TAG.id))
  await expectNoMove(page)
  await go(page, '/allocations?tab=budget')
  await expectNoMove(page, '/allocations')
  await page.locator('main').getByRole('button', { name: 'Savings', exact: true }).click()
  await expectNoMove(page)
})

// ─── The fill of a choice ───────────────────────────────────────────────────────────────────────

interface Slide {
  ms: number
  easing: string
  frames: string[]
  /** The fill's left edge as it sets off, and half-way. */
  start: number
  half: number
}
type WithSlides = Window & { __slides: Slide[] }

/** Stops every fill half-way as it starts to slide, until `letGo`. */
const holdSlides = (page: Page): Promise<void> =>
  page.evaluate(() => {
    const slides: Slide[] = []
    ;(window as unknown as WithSlides).__slides = slides
    document.addEventListener('transitionrun', (event) => {
      const fill = event.target as Element
      const slide = fill.getAnimations().find((a) => a instanceof CSSTransition && a.transitionProperty === 'translate')
      if (event.propertyName !== 'translate' || !fill.matches('.seg-pill') || !slide) return
      const effect = slide.effect as KeyframeEffect
      const { duration, easing } = effect.getTiming()
      const at = (part: number): number => {
        slide.currentTime = Number(duration) * part
        return fill.getBoundingClientRect().left
      }
      slide.pause()
      slides.push({ ms: Number(duration), easing: easing ?? '', frames: effect.getKeyframes().map((frame) => String(frame.translate)), start: at(0), half: at(0.5) })
    })
  })
/** The slides since the last call, once there is one if `one` is expected. */
async function slides(page: Page, one: boolean): Promise<Slide[]> {
  if (one) await expect.poll(() => page.evaluate(() => (window as unknown as WithSlides).__slides.length)).toBeGreaterThan(0)
  return page.evaluate(() => (window as unknown as WithSlides).__slides.splice(0))
}
const letGo = (page: Page): Promise<void> => page.evaluate(() => document.getAnimations().forEach((a) => a.playState === 'paused' && a.finish()))
/** The current tab's fill, in whichever bar is on screen. */
const barFill = (page: Page): Locator => page.locator('nav .seg-pill').filter({ visible: true })
const leftOf = (box: Locator): Promise<number> => box.evaluate((el) => el.getBoundingClientRect().left)

test('choice', async ({ page }, testInfo) => {
  await open(page, '/')
  await holdSlides(page)
  // The bar. (Strips are in selection.spec.ts, "strip selection slides only with motion enabled".)
  for (const name of ['Forecast', 'Accounts', 'Home']) {
    const before = await leftOf(barFill(page))
    await navTab(page, name).click()
    const ran = await slides(page, true)
    // Held on its way: all but the picture is done.
    await expect(heading(page)).toHaveText(name)
    await expect(navTab(page, name)).toHaveAttribute('aria-current', 'page')
    await expect(page.locator('nav a[aria-current="page"]').filter({ visible: true })).toHaveCount(1)
    await expect(navTab(page, name)).toHaveCSS('font-weight', '600')
    expect(ran, 'it slides once').toHaveLength(1)
    const [slide] = ran
    expect(slide.ms).toBe(320)
    expect(slide.easing.replaceAll(' ', '')).toBe('cubic-bezier(0.3,0,0.2,1)')
    for (const frame of slide.frames) expect(frame, 'only sideways').toMatch(/^(none|-?[\d.]+(e-\d+)?px)$/)
    expect(Math.abs(slide.start - before), 'from the last tab').toBeLessThanOrEqual(1)
    await letGo(page)
    const after = await leftOf(barFill(page))
    expect(slide.half).toBeGreaterThan(Math.min(before, after) + 1)
    expect(slide.half).toBeLessThan(Math.max(before, after) - 1)
    const box = testInfo.project.name === 'phone' ? navTab(page, name).locator('.tab-mark') : navTab(page, name)
    expect(await barFill(page).boundingBox(), 'and ends under the new one').toEqual(await box.boundingBox())
    await settled(page)
  }

  // To and from Settings there is nothing to slide to, or from.
  await openSettings(page)
  await expect(barFill(page)).toHaveCount(0)
  await navTab(page, 'Forecast').click()
  await expect(heading(page)).toHaveText('Forecast')
  await expect(barFill(page)).toHaveCount(1)
  await settled(page)
  expect(await slides(page, false)).toEqual([])
  // And from there it slides again.
  await navTab(page, 'Home').click()
  expect(await slides(page, true)).toHaveLength(1)
})

test('interrupted: the fill', async ({ page }) => {
  await open(page, '/forecast')
  await holdSlides(page)
  /** Presses a choice, stops its fill half-way, presses the next, and so on: each sets off from where the last one was. */
  const chain = async (press: ((page: Page) => Locator)[], fill: (page: Page) => Locator): Promise<void> => {
    await press[0](page).click()
    let [last] = await slides(page, true)
    for (const next of press.slice(1)) {
      await next(page).click()
      const [slide, ...more] = await slides(page, true)
      expect(more, 'one fill').toEqual([])
      expect(Math.abs(slide.start - last.half), 'from what is on screen').toBeLessThanOrEqual(1)
      last = slide
    }
    await letGo(page)
    const end = press[press.length - 1](page)
    await expect(end.locator('.seg-pill')).toHaveCount(1)
    await expect(fill(page)).toHaveCount(1)
    expect(await fill(page).evaluate((el) => getComputedStyle(el).translate), 'and ends under the choice asked for last').toBe('none')
  }
  const days = (n: number) => (p: Page): Locator => daysAhead(p, n)
  await chain([days(90), days(30), days(60), days(90), days(30)], (p) => p.getByRole('group', { name: 'Days ahead' }).locator('.seg-pill'))
  const tab = (name: string) => (p: Page): Locator => navTab(p, name)
  await chain([tab('Home'), tab('Plans'), tab('Accounts'), tab('Forecast')], barFill)
  await settled(page)
  await expect(heading(page)).toHaveText('Forecast')
})

// ─── Moves by script ────────────────────────────────────────────────────────────────────────────

interface Held {
  ms: number
  easing: string
  frames: Record<string, string>[]
}
type WithHeld = Window & { __held: { animation: Animation; seen: Held }[] }

/** Stops every scripted move at its first frame, and notes it. `holdAt` and `letGo` take it from there. */
const holdMoves = (page: Page): Promise<void> =>
  page.evaluate(() => {
    const held: WithHeld['__held'] = []
    ;(window as unknown as WithHeld).__held = held
    const animate = Element.prototype.animate
    Element.prototype.animate = function (...args) {
      const animation = animate.apply(this, args)
      // Not the wipe of Forecast's chart, as in `record`.
      if (this.matches('[data-testid="forecast-chart-drawing"]')) return animation
      animation.pause()
      animation.currentTime = 0
      const effect = animation.effect as KeyframeEffect
      const { duration, easing } = effect.getTiming()
      const frames = effect.getKeyframes().map((frame) => Object.fromEntries(['opacity', 'scale', 'translate', 'filter', 'backgroundColor'].flatMap((name) => (name in frame ? [[name, String(frame[name])]] : []))))
      held.push({ animation, seen: { ms: Number(duration), easing: easing ?? '', frames } })
      return animation
    }
  })
/** Puts every held move this far along: 0 to 1. */
const holdAt = (page: Page, part: number): Promise<void> =>
  page.evaluate((at) => {
    for (const animation of document.getAnimations()) if (animation.playState === 'paused') animation.currentTime = Number(animation.effect?.getTiming().duration) * at
  }, part)
/** The moves begun since the last call. */
const begunMoves = (page: Page): Promise<Held[]> => page.evaluate(() => (window as unknown as WithHeld).__held.splice(0).map(({ seen }) => seen))

/** What is drawn of an element: its place, size and opacity. */
const drawn = (box: Locator): Promise<Rect & { opacity: number }> =>
  box.evaluate((el) => {
    const { left, top, width, height } = el.getBoundingClientRect()
    return { left, top, width, height, opacity: Number(getComputedStyle(el).opacity) }
  })
function expectSameLook(now: Rect & { opacity: number }, before: Rect & { opacity: number }): void {
  for (const side of ['left', 'top', 'width', 'height'] as const) expect(Math.abs(now[side] - before[side]), side).toBeLessThanOrEqual(1)
  expect(now.opacity).toBeCloseTo(before.opacity, 2)
}

// ─── Icons that change ──────────────────────────────────────────────────────────────────────────

/** The two password buttons on sign-up, each with the field it is for. */
const PASSWORDS = ['#password', '#confirmPassword'] as const
async function openSignUp(page: Page): Promise<void> {
  await mockApi(page, [])
  await page.goto('/register')
  await expect(page.getByRole('heading', { name: 'Create your account' })).toBeVisible({ timeout: READY_MS })
}
const eyeOf = (page: Page, field: string): Locator => page.locator(`${field} + button`)

test('icons change', async ({ page }) => {
  await openSignUp(page)
  await holdMoves(page)
  for (const field of PASSWORDS) {
    const eye = eyeOf(page, field)
    const box = await drawn(eye)
    for (const [press, name, icon] of [['Show password', 'Hide password', 'hide'], ['Hide password', 'Show password', 'show']] as const) {
      await expect(eye).toHaveAccessibleName(press)
      await eye.click()
      // Held at the first frame: the name and the field have changed already.
      await expect(eye).toHaveAccessibleName(name)
      await expect(page.locator(field)).toHaveAttribute('type', icon === 'hide' ? 'text' : 'password')
      await expect(eye.locator('svg'), 'the new icon over the old').toHaveCount(2)
      await expect(eye.locator(':not([data-leaving]) > svg')).toHaveAttribute('data-icon', icon)
      expect(await drawn(eye), 'the button keeps its place and size').toEqual(box)
      const ran = await begunMoves(page)
      expect(ran.map(({ ms, easing }) => `${ms} ${easing.replaceAll(' ', '')}`)).toEqual(Array(2).fill('360 cubic-bezier(0.3,0,0.2,1)'))
      const [out, into] = ran[0].frames[0].opacity === '1' ? ran : [ran[1], ran[0]]
      const [seen, gone] = [{ opacity: '1', scale: '1', filter: 'blur(0px)' }, { opacity: '0', scale: '0.5', filter: 'blur(4px)' }]
      expect(out.frames).toEqual([seen, gone])
      expect(into.frames).toEqual([gone, seen])
      await letGo(page)
      await expect(eye.locator('svg'), 'the old one is gone').toHaveCount(1)
      expect(await page.evaluate(() => document.getAnimations().length)).toBe(0)
    }
  }
})

test('interrupted: the icons', async ({ page }) => {
  await openSignUp(page)
  const eye = eyeOf(page, '#password')
  await holdMoves(page)
  await eye.click()
  await expect(eye.locator('svg')).toHaveCount(2)
  await holdAt(page, 0.5)
  await eye.locator('svg').first().evaluate((el) => el.parentElement?.parentElement?.childNodes.forEach((icon, i) => (icon as Element).setAttribute('data-mark', String(i))))
  const looks = (): Promise<(Rect & { opacity: number })[]> => Promise.all(['0', '1'].map((i) => drawn(eye.locator(`[data-mark="${i}"]`))))
  const before = await looks()
  expect(before[0].opacity).toBeGreaterThan(0)
  expect(before[0].opacity).toBeLessThan(1)
  await begunMoves(page)
  await eye.click()
  await expect(eye).toHaveAccessibleName('Show password')
  expect(await begunMoves(page)).toHaveLength(2)
  const now = await looks()
  for (const i of [0, 1]) expectSameLook(now[i], before[i])
  await letGo(page)
  await expect(eye.locator('svg')).toHaveCount(1)
  await expect(eye.locator('svg')).toHaveAttribute('data-icon', 'show')
  // Ten presses, each before the last has moved, end where they began, with nothing left behind.
  for (let press = 0; press < 10; press += 1) await eye.click()
  await expect(eye).toHaveAccessibleName('Show password')
  await letGo(page)
  await expect(eye.locator('svg')).toHaveCount(1)
  await expect(eye.locator('svg')).toHaveAttribute('data-icon', 'show')
})

// ─── The entry form ─────────────────────────────────────────────────────────────────────────────

const FORM_FILE = /\/assets\/NewEntryForm-[^/]+\.js$/
const EDITABLE = household.transactions.find((t) => t.view === 'full' && t.transaction_type === 'debit') as FullTransaction
const FORM_DATA: HouseholdData = {
  ...household,
  transactions: household.transactions.map((t) => (t.id === EDITABLE.id ? { ...EDITABLE, updated_at: '2026-03-01T00:00:00', permissions: { can_post: true, can_edit: true, can_delete: true, can_revert: false, can_tag: true } } : t)),
}
/** The entry form, or what holds its place. */
const entryForm = (page: Page): Locator => page.locator('.modal-backdrop').filter({ has: page.getByRole('button', { name: 'Close transaction modal' }) })
const description = (page: Page): Locator => entryForm(page).getByPlaceholder('Add notes about this transaction')
const closeForm = (page: Page): Promise<void> => page.getByRole('button', { name: 'Close transaction modal' }).click()
const picture = (page: Page): Locator => page.locator('[data-form-picture]')

async function openForForm(page: Page, path = '/transactions', data = FORM_DATA, more?: () => Promise<unknown>): Promise<void> {
  await mockEveryPage(page, data)
  await more?.()
  await addRoutes(page, [apiRoute('GET', `/transactions/${EDITABLE.id}`, data.transactions.find((t) => t.id === EDITABLE.id))])
  await page.goto(path)
  await settled(page)
}
/** What is drawn of the form, or of the picture it left: its panel's place and size, how faint it is and the dim. */
const formLook = (page: Page, of: 'form' | 'picture'): Promise<Rect & { opacity: number; dim: number }> =>
  page.evaluate((what) => {
    const dim = document.querySelector(what === 'form' ? '.modal-backdrop' : '[data-form-picture]')
    const panel = what === 'form' ? dim?.querySelector('.min-h-full > *') : dim?.firstElementChild
    if (!dim || !panel) throw new Error(`no ${what}`)
    const { left, top, width, height } = panel.getBoundingClientRect()
    const alpha = /\/ ([\d.]+)\)$|rgba\(.*, ([\d.]+)\)$/.exec(getComputedStyle(dim).backgroundColor)
    return { left, top, width, height, opacity: Number(getComputedStyle(what === 'form' ? panel.parentElement! : panel).opacity), dim: Number(alpha?.[1] ?? alpha?.[2] ?? 1) }
  }, of)

const IN_AND_OUT = 'cubic-bezier(0.4, 0, 0.2, 1)'
/** The form moved, once: its panel rose as it faded in, over a page that dimmed. */
async function expectRise(page: Page, why: string): Promise<void> {
  const ran = await begunMoves(page)
  expect(ran.map(({ ms, easing }) => [ms, easing]), why).toEqual([[400, IN_AND_OUT], [400, IN_AND_OUT], [300, IN_AND_OUT]])
  expect(ran[0].frames).toEqual([{ translate: '0px 40px' }, { translate: '0px' }])
  expect(ran[1].frames).toEqual([{ opacity: '0' }, { opacity: '1' }])
  const held = await formLook(page, 'form')
  expect({ opacity: held.opacity, dim: held.dim }, 'held at its first frame').toEqual({ opacity: 0, dim: 0 })
  await letGo(page)
  const shown = await formLook(page, 'form')
  expect(held.top - shown.top, 'it rises 40px').toBeCloseTo(40, 0)
  expect(shown, 'and moves no other way').toMatchObject({ left: held.left, width: held.width, opacity: 1, dim: 0.6 })
}
/** Has the server turn down new entries and changes, and asks for the refused one back. */
async function refuseSaves(page: Page): Promise<void> {
  await page.route(/\/api\/v1\/transactions\/(\d+)?$/, (route) =>
    ['POST', 'PUT', 'PATCH'].includes(route.request().method()) ? route.fulfill({ status: 422, json: { detail: 'Made-up refusal' } }) : route.fallback(),
  )
}
async function openChange(page: Page): Promise<void> {
  await page.locator(`article[data-transaction-id="${EDITABLE.id}"]`).first().click()
  await page.locator('.modal-backdrop').getByRole('button', { name: 'Edit transaction' }).click()
  await expect(entryForm(page).getByRole('heading', { name: 'Edit transaction' })).toHaveCount(1)
}

test('add opens', async ({ page }) => {
  await openForForm(page)
  await refuseSaves(page)
  await slowReplies(page)
  await holdMoves(page)
  await addButton(page).click()
  await expect(description(page)).toHaveCount(1)
  await expectRise(page, 'from Add')
  await closeForm(page)
  await letGo(page)
  await begunMoves(page)

  // From a row. The dialog of its actions, like every other, is just there.
  await page.locator(`article[data-transaction-id="${EDITABLE.id}"]`).first().click()
  await expect(page.locator('.modal-backdrop')).toHaveCount(1)
  expect(await begunMoves(page), 'another dialog').toEqual([])
  await page.locator('.modal-backdrop').getByRole('button', { name: 'Edit transaction' }).click()
  await expect(description(page)).toHaveCount(1)
  await expectRise(page, "from a row's Edit")

  // From a toast, on the page it was made on and from another.
  await description(page).fill('Changed')
  await entryForm(page).getByRole('button', { name: 'Save changes' }).click()
  const edit = page.getByTestId('save-toast-edit')
  await expect(edit).toBeVisible()
  await letGo(page)
  await begunMoves(page)
  await edit.click()
  await expect(description(page)).toHaveValue('Changed')
  await expectRise(page, "from a toast's Edit")
  await entryForm(page).getByRole('button', { name: 'Save changes' }).click()
  await expect(edit).toBeVisible()
  await letGo(page)
  await navTab(page, 'Forecast').click()
  await settled(page)
  await begunMoves(page)
  await edit.click()
  await expect(description(page)).toHaveValue('Changed')
  await expectRise(page, "from a toast's Edit, back on its page")
  expect(await begunMoves(page)).toEqual([])
})

for (const [what, address] of [
  ['the outline', FORM_FILE],
  ['a message', /\/api\/v1\/categories\//],
] as const) {
  test(`add opens once, with ${what} first`, async ({ page }) => {
    let answer: () => void = () => undefined
    const held = new Promise<void>((resolve) => (answer = resolve))
    let broken = what === 'a message'
    let pressed = false
    await openForForm(page, '/transactions', FORM_DATA, () =>
      page.route(address, async (route) => {
        if (pressed) await held
        return broken ? route.fulfill({ status: 500, json: { detail: 'Made-up failure' } }) : route.fallback()
      }),
    )
    pressed = true
    await holdMoves(page)
    await addButton(page).click()
    await expect(entryForm(page).getByTestId('entry-form-outline')).toHaveCount(1)
    await holdAt(page, 0.5)
    const begun = await formLook(page, 'form')
    expect(begun.opacity).toBeGreaterThan(0)
    expect(begun.opacity).toBeLessThan(1)
    expect(await begunMoves(page)).toHaveLength(3)
    answer()
    if (broken) {
      await expect(entryForm(page).getByRole('alert')).toBeVisible()
      const said = await formLook(page, 'form')
      expect(said.opacity, 'the message goes on from there').toBe(begun.opacity)
      broken = false
      await entryForm(page).getByRole('button', { name: 'Try again' }).click()
    }
    await expect(description(page)).toHaveCount(1)
    const now = await formLook(page, 'form')
    expect({ opacity: now.opacity, dim: now.dim }, 'the form goes on from there').toEqual({ opacity: begun.opacity, dim: begun.dim })
    if (what === 'the outline') expect(Math.abs(now.top - begun.top)).toBeLessThanOrEqual(1)
    expect(await begunMoves(page), 'with no move of its own').toEqual([])
    await letGo(page)
    expect(await formLook(page, 'form')).toMatchObject({ opacity: 1, dim: 0.6 })
    expect(await page.evaluate(() => document.getAnimations().filter((a) => !(a instanceof CSSTransition)).length)).toBe(0)
    await expect(picture(page), 'the outline leaves none').toHaveCount(0)
  })
}

test('a form the page loads with is just there', async ({ page }) => {
  await recordMotion(page)
  await openForForm(page, `/transactions?edit=${EDITABLE.id}`)
  await expect(entryForm(page).getByRole('heading', { name: 'Edit transaction' })).toBeVisible()
  expect((await moved(page)).filter((m) => m.what === 'move')).toEqual([])
  expect(await formLook(page, 'form')).toMatchObject({ opacity: 1, dim: 0.6 })
})

test('never blocks', async ({ page }) => {
  await openForForm(page)
  await holdMoves(page)
  await addButton(page).click()
  await expect(description(page)).toHaveCount(1)
  // Held at its first frame, unseen, it takes the focus, the typing and a press.
  expect(await formLook(page, 'form')).toMatchObject({ opacity: 0 })
  expect(await entryForm(page).evaluate((form) => form.contains(document.activeElement))).toBe(true)
  await description(page).click()
  await page.keyboard.type('Typed at once')
  await expect(description(page)).toHaveValue('Typed at once')
  // A list opens where its button will be.
  await openAccountList(entryForm(page), 'account_id')
  expect(await formLook(page, 'form'), 'in its place').toMatchObject({ opacity: 1 })
  await page.keyboard.press('Escape')
  await begunMoves(page)
  await closeForm(page)

  // The picture is held too, and nothing but the eye finds it.
  expect(await begunMoves(page)).toEqual([
    { ms: 300, easing: IN_AND_OUT, frames: [{ backgroundColor: expect.any(String) }, { backgroundColor: 'transparent' }] },
    { ms: 400, easing: IN_AND_OUT, frames: [{ opacity: '1', translate: '0px' }, { opacity: '0', translate: '0px 40px' }] },
  ])
  await expect(picture(page)).toHaveCount(1)
  await expect(entryForm(page)).toHaveCount(0)
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(addButton(page)).toBeFocused()
  await expect(picture(page)).toHaveAttribute('aria-hidden', 'true')
  await expect(picture(page)).toHaveAttribute('inert', '')
  expect(
    await picture(page).evaluate((shade) => [...shade.querySelectorAll('*')].flatMap((el) => el.getAttributeNames().filter((name) => /^(id|name|for|role|aria-label|aria-labelledby|data-testid|data-field|href)$/.test(name)))),
  ).toEqual([])

  // The page under it scrolls and takes a press.
  await page.mouse.move(180, 300)
  await page.mouse.wheel(0, 120)
  await expect.poll(() => scrollY(page)).toBeGreaterThan(0)
  const { left, top, width, height } = await formLook(page, 'picture')
  const pressed = await page.evaluate(
    ([x, right, y, bottom]) => {
      const row = [...document.querySelectorAll('article[data-transaction-id]')].find((el) => {
        const box = el.getBoundingClientRect()
        const [midX, midY] = [box.left + box.width / 2, box.top + box.height / 2]
        return midX > x && midX < right && midY > Math.max(y, 100) && midY < Math.min(bottom, window.innerHeight - 120)
      })
      if (!row) throw new Error('no row where the panel was')
      const box = row.getBoundingClientRect()
      return { x: box.left + box.width / 2, y: box.top + box.height / 2 }
    },
    [left, left + width, top, top + height],
  )
  await page.mouse.click(pressed.x, pressed.y)
  await expect(page.getByRole('dialog', { name: 'Transaction actions' })).toBeVisible()
  await expect(picture(page), 'the picture is still there').toHaveCount(1)
  await letGo(page)
  await expect(picture(page)).toHaveCount(0)
})

test('interrupted: the entry form', async ({ page }) => {
  await openForForm(page)
  await addButton(page).hover()
  await holdMoves(page)
  await addButton(page).click()
  await expect(description(page)).toHaveCount(1)
  // The tags take more room once they are in.
  await expect(entryForm(page).getByText('Loading tags')).toHaveCount(0)
  // Closed on its way in.
  await holdAt(page, 0.6)
  const rising = await formLook(page, 'form')
  expect(rising.opacity).toBeGreaterThan(0)
  expect(rising.opacity).toBeLessThan(1)
  await closeForm(page)
  await expect(entryForm(page)).toHaveCount(0)
  const left = await formLook(page, 'picture')
  expectSameLook(left, rising)
  expect(left.dim).toBeCloseTo(rising.dim, 2)
  // Opened on the picture's way out.
  await holdAt(page, 0.4)
  const sinking = await formLook(page, 'picture')
  expect(sinking.top).toBeGreaterThan(left.top)
  expect(sinking.opacity).toBeLessThan(left.opacity)
  await addButton(page).click()
  await expect(description(page)).toHaveCount(1)
  await expect(picture(page)).toHaveCount(0)
  const back = await formLook(page, 'form')
  expectSameLook(back, sinking)
  expect(back.dim).toBeCloseTo(sinking.dim, 2)
  await letGo(page)
  expect(await formLook(page, 'form')).toMatchObject({ opacity: 1, dim: 0.6 })

  // Ten presses, each before the last has moved: one form or none, and no picture.
  await closeForm(page)
  for (const forms of [1, 0]) {
    for (let press = forms; press < 10; press += 1) {
      if (press % 2 === forms % 2) await addButton(page).click()
      else await page.keyboard.press('Escape')
    }
    await expect(entryForm(page)).toHaveCount(forms)
    await letGo(page)
    await expect(entryForm(page)).toHaveCount(forms)
    await expect(picture(page)).toHaveCount(0)
    if (forms) await closeForm(page)
  }
})

test('the picture shows what was typed', async ({ page }) => {
  await openForForm(page)
  await addButton(page).click()
  const form = entryForm(page).locator('form')
  await description(page).fill('Two flat whites')
  await form.getByRole('button', { name: 'Income', exact: true }).click()
  await form.locator('input[type="number"]').first().fill('412.5')
  await form.getByTestId('repeat-toggle').check()
  await form.locator('select').first().selectOption({ index: 1 })
  // The parts a copy could lose are the ones on screen.
  await form.getByTestId('repeat-toggle').scrollIntoViewIfNeeded()
  await page.mouse.move(0, 0)
  await page.evaluate(() => (document.activeElement as HTMLElement).blur())
  await letGo(page)
  await page.evaluate(() => Promise.all(document.getAnimations().map((a) => a.finished.catch(() => undefined))))
  const { left, top, width, height } = await formLook(page, 'form')
  const clip = { x: left, y: Math.max(top, 0), width, height: Math.min(height, (page.viewportSize()?.height ?? 0) - Math.max(top, 0)) }
  const before = await page.screenshot({ clip })
  await holdMoves(page)
  await page.getByRole('button', { name: 'Close transaction modal' }).evaluate((button: HTMLElement) => button.click())
  await expect(entryForm(page)).toHaveCount(0)
  const after = await page.screenshot({ clip })
  await test.info().attach('before', { body: before, contentType: 'image/png' })
  await test.info().attach('after', { body: after, contentType: 'image/png' })
  // An edge drawn half a pixel off differs in a few. A field that lost what was typed differs in hundreds.
  expect(await differs(page, before, after), 'the pixels that differ').toBeLessThan(40)
})

test('leaving by another way than closing shows no picture', async ({ page }) => {
  await page.addInitScript(() => {
    const seen = { frames: 0 }
    Object.assign(window, { __pictures: seen })
    const look = (): void => {
      if (document.querySelector('[data-form-picture]')) seen.frames += 1
      requestAnimationFrame(look)
    }
    look()
  })
  const pictures = (): Promise<number> => page.evaluate(() => (window as unknown as { __pictures: { frames: number } }).__pictures.frames)
  await openForForm(page, '/forecast')
  await navTab(page, 'Activity').click()
  await settled(page)
  for (const show of [async () => addButton(page).click(), async () => openChange(page)]) {
    await show()
    await expect(description(page)).toHaveCount(1)
    await page.goBack()
    await expect(heading(page)).toHaveText('Forecast')
    await expect(entryForm(page)).toHaveCount(0)
    await expect(heading(page), 'the focus goes on to the new page').toBeFocused()
    await page.goForward()
    await settled(page)
  }
  // A picture that is still there goes with its page.
  await holdMoves(page)
  await addButton(page).click()
  await closeForm(page)
  await expect(picture(page)).toHaveCount(1)
  await navTab(page, 'Accounts').click()
  await expect(heading(page)).toHaveText('Accounts')
  await expect(picture(page)).toHaveCount(0)
  const seen = await pictures()

  await addButton(page).click()
  await expect(description(page)).toHaveCount(1)
  // Signed out in another tab: this one hears of it.
  await page.evaluate(() => {
    localStorage.clear()
    window.dispatchEvent(new StorageEvent('storage', { key: null }))
  })
  await expect(page).toHaveURL(/\/login/, { timeout: READY_MS })
  expect(await pictures()).toBe(seen)
})

test('leaving by the link in the form shows no picture', async ({ page }) => {
  await openForForm(page, '/transactions', noAccountsHousehold)
  await addButton(page).click()
  const link = entryForm(page).getByRole('link', { name: 'Go to Accounts' })
  await expect(link).toBeVisible()
  await holdMoves(page)
  await link.click()
  await expect(heading(page)).toHaveText('Accounts')
  await expect(entryForm(page)).toHaveCount(0)
  expect(await begunMoves(page)).toEqual([])
})

// ─── A save ─────────────────────────────────────────────────────────────────────────────────────

/** Activity, with a clock that can be stopped, a server whose reply waits, and everything said and moved on record. */
async function openToSave(page: Page): Promise<SaveServer> {
  await recordMotion(page)
  await recordWords(page)
  let server: SaveServer | undefined
  await openForForm(page, '/transactions', FORM_DATA, async () => {
    await page.clock.install({ time: HOUSEHOLD_NOW })
    server = await saveServer(page, (sent) => ({ status: 200, json: { ...EDITABLE, ...(sent.body as object | null) } }))
  })
  return server!
}
/** Changes the row's description and presses Save, with the clock stopped. What it returns lets the reply go. */
async function saveChange(page: Page, server: SaveServer, text: string, reply: Reply = 'saved'): Promise<() => Promise<void>> {
  await page.clock.resume()
  await openChange(page)
  await description(page).fill(text)
  await page.waitForLoadState('networkidle')
  await stopClock(page)
  await letGo(page)
  await words(page)
  await pulses(page)
  server.reply = reply
  const answer = server.hold()
  await entryForm(page).getByRole('button', { name: 'Save changes' }).click()
  await expect.poll(() => server.tries.at(-1)?.body).toMatchObject({ description: text })
  return answer
}
/** What pulsed since the last call. */
const pulses = async (page: Page): Promise<string[]> => (await moved(page)).filter((m) => m.what === 'move' && (m.piece === 'button' || m.piece === 'check')).map((m) => `${m.piece} ${m.ms}ms`)
/** The toast of the last save, which says `state`. */
const says = (page: Page, state: string): Promise<void> => expect(saveToast(page).last().getByTestId('save-toast-state')).toHaveText(state)

test('pulse after success only', async ({ page }) => {
  test.setTimeout(60_000)
  const server = await openToSave(page)

  // Quick: the button's, and the toast that follows has none of its own.
  let reply = await saveChange(page, server, 'Quick')
  await page.clock.runFor(399)
  expect(await pulses(page), 'not on the press').toEqual([])
  await reply()
  await expect(entryForm(page).getByText('Saved', { exact: true })).toBeVisible()
  expect(await pulses(page)).toEqual(['button 480ms'])
  await page.clock.runFor(480)
  await says(page, 'Saved')
  await page.clock.runFor(6_000)
  expect(await pulses(page)).toEqual([])

  // Slow: the check's.
  reply = await saveChange(page, server, 'Slow')
  await page.clock.runFor(400)
  await says(page, 'Saving…')
  expect(await pulses(page)).toEqual([])
  await reply()
  await says(page, 'Saved')
  expect(await pulses(page)).toEqual(['check 480ms'])
  await page.clock.runFor(6_000)
  expect(await pulses(page)).toEqual([])

  // Refused, and then not answered: none, until the same entry is saved after all.
  reply = await saveChange(page, server, 'Refused', 'refused')
  await reply()
  await expect(entryForm(page).getByText(REFUSED)).toBeVisible()
  server.reply = 'dropped'
  await entryForm(page).getByRole('button', { name: 'Save changes' }).click()
  await expect(entryForm(page).getByText(/^Couldn't confirm/)).toBeVisible()
  expect(await pulses(page)).toEqual([])
  server.reply = 'saved'
  await entryForm(page).getByRole('button', { name: 'Save changes' }).click()
  await expect(entryForm(page).getByText('Saved', { exact: true })).toBeVisible()
  expect(await pulses(page)).toEqual(['button 480ms'])
  await page.clock.runFor(480)
  await page.clock.runFor(6_000)

  // The same in a toast.
  for (const [late, state] of [['refused', 'Not saved'], ['dropped', 'Not confirmed']] as const) {
    reply = await saveChange(page, server, `Late, ${late}`, late)
    await page.clock.runFor(400)
    await reply()
    await says(page, state)
    expect(await pulses(page), late).toEqual([])
  }
  server.reply = 'saved'
  await saveToast(page).last().getByTestId('save-toast-retry').click()
  await says(page, 'Saved')
  expect(await pulses(page)).toEqual(['check 480ms'])
  await saveToast(page).first().getByTestId('save-toast-discard').click()
  await page.clock.runFor(6_000)

  // A delete is no save.
  await page.locator(`article[data-transaction-id="${EDITABLE.id}"]`).first().click()
  await page.locator('.modal-backdrop').getByRole('button', { name: 'Delete transaction' }).click()
  await page.getByTestId('confirm-dialog-confirm').click()
  await says(page, 'Deleted')
  expect(await pulses(page)).toEqual([])
})

test('other pages just appear', async ({ page }) => {
  await open(page, '/')
  for (const path of ['/settings', '/accounts', '/accounts/household', '/transactions']) {
    await go(page, path)
    await expectNoMove(page, path)
  }
  await page.goBack()
  await expectNoMove(page, '/accounts/household')
})

// ─── AC2 ────────────────────────────────────────────────────────────────────────────────────────

test('account grows from its row', async ({ page }) => {
  await open(page, '/accounts')
  await expectBox(page, 'grows', await openFromRow(page))

  // While the account is still loading too.
  await navTab(page, 'Accounts').click()
  await expectNoMove(page, '/accounts')
  let answer = (): void => undefined
  const held = new Promise<void>((resolve) => (answer = resolve))
  await page.route('**/api/v1/accounts/12', async (route) => {
    await held
    await route.fallback()
  })
  await rowInView(page, 12)
  const rect = await rowRect(page, 12)
  await rowLink(page, 12).click()
  await expect(page.getByTestId('account-loading')).toBeVisible()
  await expectNothingLeft(page)
  answer()
  await expect(page.getByTestId('account-detail-title')).toBeVisible()
  await expectBox(page, 'grows', rect)
})

/** The loading account has no heading yet, so only the move's own traces are checked. */
const expectNothingLeft = async (page: Page): Promise<void> => {
  await expect(page.locator('[data-page-box]')).toHaveCount(0)
  await expect.poll(() => page.evaluate(() => document.getAnimations().length)).toBe(0)
}

test('back link and browser back shrink it', async ({ page }) => {
  await open(page, '/accounts')
  await scrollTo(page, 200)
  for (const leave of [() => back(page).click(), () => page.goBack()]) {
    const before = await openFromRow(page)
    await expectBox(page, 'grows', before)
    const top = await page.evaluate(() => window.scrollY)
    expect(top, 'the account opens at its top').toBe(0)
    await leave()
    await expect(row(page)).toBeVisible()
    // The list is in its place again, so the box lands where it came from.
    await expectBox(page, 'shrinks', before)
    near(await rowRect(page), before)
  }

  // Another page of the account's transactions is still the same visit to it.
  const before = await openFromRow(page)
  await expectBox(page, 'grows', before)
  await page.getByTestId('account-transactions-pager').getByRole('button', { name: '2', exact: true }).click()
  await expect(page).toHaveURL(/page=2/)
  await expectNoMove(page)
  await back(page).click()
  await expectBox(page, 'shrinks', before)

  // By the tab it just appears.
  await expectBox(page, 'grows', await openFromRow(page))
  await navTab(page, 'Accounts').click()
  await expectNoMove(page, '/accounts')

  // So does a list that no longer shows the row: the closed accounts are folded away again.
  await page.getByTestId('accounts-inactive-toggle').click()
  await rowInView(page, CLOSED.id)
  const folded = await rowRect(page, CLOSED.id)
  await rowLink(page, CLOSED.id).click()
  await expectBox(page, 'grows', folded)
  await page.goBack()
  await expectNoMove(page, '/accounts')
})

test('direct link just appears', async ({ page }) => {
  await open(page, ACCOUNT_PATH)
  await back(page).click()
  await expectNoMove(page, '/accounts')
  // From the Accounts page but not from its row, and from another page.
  await go(page, ACCOUNT_PATH)
  await expectNoMove(page, ACCOUNT_PATH)
  await page.goBack()
  await expectNoMove(page, '/accounts')
  await navTab(page, 'Activity').click()
  await expectNoMove(page, '/transactions')
  await go(page, ACCOUNT_PATH)
  await expectNoMove(page, ACCOUNT_PATH)
  await back(page).click()
  await expectNoMove(page, '/accounts')
  // A reload moves nothing, even of an account that was opened from its row.
  await expectBox(page, 'grows', await openFromRow(page))
  await page.reload()
  await expectNoMove(page, ACCOUNT_PATH)
})

test('from a scrolled list it grows from where the row was', async ({ page }) => {
  await open(page, '/accounts')
  const link = rowLink(page)
  await link.evaluate((el) => el.scrollIntoView({ block: 'center', behavior: 'instant' }))
  expect(await scrollY(page)).toBeGreaterThan(100)
  const before = await rowRect(page)
  await link.click()
  await expectBox(page, 'grows', before)
  expect(await scrollY(page), 'the account opens at its top').toBe(0)
})

// ─── The Animations setting ─────────────────────────────────────────────────────────────────────

const LESS_ASKED = 'Your device asks for less motion, so nothing moves.'
const animations = (page: Page): Locator => page.getByRole('switch', { name: 'Animations', exact: true })
const daysAhead = (page: Page, days: number): Locator => page.getByRole('group', { name: 'Days ahead' }).getByRole('button', { name: `${days} days`, exact: true })

/** Anything drawn between two states since the last call. A change of 1ms has none. */
const drawnMoves = async (page: Page): Promise<string[]> => (await moved(page)).filter((m) => m.what === 'move' || m.what === 'animation:spin' || m.ms > 1).map((m) => `${m.what} ${m.ms}ms`)

/** Uses everything that can move: a tab, a strip, the entry form, and an account and back. */
async function useEverything(page: Page): Promise<void> {
  await navTab(page, 'Forecast').click()
  await expect(heading(page)).toHaveText('Forecast')
  for (const days of [90, 30]) {
    await daysAhead(page, days).click()
    await expect(daysAhead(page, days)).toHaveAttribute('aria-pressed', 'true')
  }
  await addButton(page).click()
  await expect(description(page)).toBeVisible()
  await closeForm(page)
  await expect(entryForm(page)).toHaveCount(0)
  await navTab(page, 'Accounts').click()
  await expect(heading(page)).toHaveText('Accounts')
  await openFromRow(page)
  await settled(page)
  await back(page).click()
  await expect(rowLink(page)).toBeFocused()
  await settled(page)
}

async function openSettings(page: Page): Promise<void> {
  await openAvatarMenu(page)
  await page.getByRole('menuitem', { name: 'Settings', exact: true }).click()
  await expect(heading(page)).toHaveText('Settings')
  await settled(page)
}

test('animations off', async ({ page }) => {
  await recordMotion(page)
  await page.addInitScript(() => {
    // What the setting was as the page's body began, before anything could be drawn.
    new MutationObserver((_, watcher) => {
      if (!document.body) return
      Object.assign(window, { __first: document.documentElement.dataset.animations })
      watcher.disconnect()
    }).observe(document, { childList: true, subtree: true })
  })
  const first = (): Promise<string> => page.evaluate(() => (window as unknown as { __first: string }).__first)
  await open(page, '/settings')
  await addRoutes(page, [loginRoute({ access_token: 'another-token', token_type: 'bearer', expires_in: 3600 }), apiRoute('POST', '/auth/logout', {})])
  await expect(animations(page), 'on by default').toBeChecked()
  await expect(page.getByTestId('animations-settings')).toContainText('this device only')
  await expect(page.getByText(LESS_ASKED)).toHaveCount(0)
  expect(await first()).toBe('on')
  await moved(page)
  await useEverything(page)
  expect(await drawnMoves(page), 'the record sees what moves').toEqual(expect.arrayContaining(['transition:translate 320ms', 'move 400ms', 'move 300ms', 'move 260ms']))

  await openSettings(page)
  await trackOf(animations(page)).click()
  await expect(animations(page)).not.toBeChecked()
  await moved(page)
  await useEverything(page)
  expect(await drawnMoves(page)).toEqual([])

  // Kept after a reload, and from the page's first frame.
  let release: () => void = () => undefined
  const held = new Promise<void>((resolve) => (release = resolve))
  await page.route(/\/assets\/Accounts-[^/]*\.js$/, async (route) => {
    await held
    await route.fallback()
  })
  await page.reload()
  expect(await first()).toBe('off')
  // While the page's own code is on its way.
  await expect(page.locator('.animate-spin'), 'a spinner stands still').toHaveCSS('animation-name', 'none')
  release()
  await settled(page)
  expect(await drawnMoves(page)).toEqual([])

  // And after signing out and in.
  await openAvatarMenu(page)
  await page.getByRole('menuitem', { name: 'Sign out' }).click()
  await expect(page).toHaveURL(/\/login/, { timeout: READY_MS })
  await page.locator('input[type="email"]').fill('mara@example.com')
  await page.locator('input[type="password"]').fill('made-up-password')
  await page.locator('button[type="submit"]').click()
  await expect(heading(page)).toHaveText('Home', { timeout: READY_MS })
  await useEverything(page)
  expect(await drawnMoves(page)).toEqual([])
  await openSettings(page)
  await expect(animations(page)).not.toBeChecked()
  await trackOf(animations(page)).click()
  await expect(animations(page)).toBeChecked()
  await moved(page)
  await useEverything(page)
  expect(await drawnMoves(page), 'on again').toEqual(expect.arrayContaining(['transition:translate 320ms', 'move 400ms', 'move 300ms', 'move 260ms']))
})

test('animations off, with no storage to keep it in', async ({ page }) => {
  await recordMotion(page)
  await page.addInitScript(() => {
    // Only this setting's key is refused, since the faked session is kept in the same place.
    for (const name of ['getItem', 'setItem'] as const) {
      const real = Storage.prototype[name] as (...args: string[]) => string | null
      Storage.prototype[name] = function (this: Storage, ...args: string[]) {
        if (args[0] === 'studiosc-animations') throw new DOMException('refused', 'SecurityError')
        return real.apply(this, args)
      } as never
    }
  })
  await open(page, '/settings')
  await expect(animations(page)).toBeChecked()
  await trackOf(animations(page)).click()
  await expect(animations(page)).not.toBeChecked()
  await moved(page)
  await useEverything(page)
  expect(await drawnMoves(page), 'it holds until the page closes').toEqual([])
  await openSettings(page)
  await expect(animations(page)).not.toBeChecked()
})

for (const cause of ['the setting', 'the device'] as const) {
  test(`animations off, icons, by ${cause}`, async ({ page }) => {
    await recordMotion(page)
    if (cause === 'the device') await page.emulateMedia({ reducedMotion: 'reduce' })
    else await page.addInitScript(() => localStorage.setItem('studiosc-animations', 'off'))
    await openSignUp(page)
    for (const field of PASSWORDS) {
      await eyeOf(page, field).click()
      await expect(eyeOf(page, field)).toHaveAccessibleName('Hide password')
      await expect(eyeOf(page, field).locator('svg')).toHaveCount(1)
    }
    expect(await drawnMoves(page)).toEqual([])
  })
}

for (const cause of ['nothing', 'the setting', 'the device'] as const) {
  test(`animations off, the four cases of a save, by ${cause}`, async ({ page }) => {
    // The same words in the same order, and the same requests, whether anything moves or not.
    if (cause === 'the device') await page.emulateMedia({ reducedMotion: 'reduce' })
    if (cause === 'the setting') await page.addInitScript(() => localStorage.setItem('studiosc-animations', 'off'))
    const moves = cause === 'nothing'
    const server = await openToSave(page)
    const say = async (expected: string[]): Promise<void> => {
      const said: string[] = []
      await expect.poll(async () => said.push(...(await words(page))) && said).toEqual(expected)
    }

    let reply = await saveChange(page, server, 'Quick')
    await reply()
    await say(['save: Saving…', 'reply', 'save: Saved'])
    await page.clock.runFor(moves ? 479 : 0)
    if (moves) {
      await expect(entryForm(page)).toHaveCount(1)
      await page.clock.runFor(1)
    }
    await expect(entryForm(page), 'without the 480 ms').toHaveCount(0)
    await say(['toast: Saved'])
    await page.clock.runFor(6_000)
    await expect(saveToast(page)).toHaveCount(0)

    reply = await saveChange(page, server, 'Slow')
    await page.clock.runFor(399)
    await expect(entryForm(page), 'the 400 ms are not a move').toHaveCount(1)
    await page.clock.runFor(1)
    await expect(entryForm(page)).toHaveCount(0)
    await reply()
    await say(['save: Saving…', 'toast: Saving…', 'reply', 'toast: Saved'])
    await page.clock.runFor(6_000)

    for (const [how, name] of [['refused', 'Refused'], ['dropped', 'Dropped']] as const) {
      reply = await saveChange(page, server, name, how)
      await reply()
      await say(['save: Saving…', 'reply', 'save: Save changes'])
      await page.clock.runFor(1_000)
      await closeForm(page)
      await expect(entryForm(page)).toHaveCount(0)
    }
    await say(['toast: Not confirmed'])
    expect(server.tries.map((t) => [`${t.method} ${t.path}`, (t.body as { description: string }).description])).toEqual(
      ['Quick', 'Slow', 'Refused', 'Dropped'].map((name) => [`PUT /transactions/${EDITABLE.id}`, name]),
    )
    expect(new Set(server.tries.map((t) => t.key)).size).toBe(4)
    if (!moves) expect(await drawnMoves(page)).toEqual([])
  })
}

test('animations off, with a stored value that means nothing', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('studiosc-animations', 'OFF?'))
  await open(page, '/settings')
  await expect(animations(page)).toBeChecked()
})

test('animations off, midway', async ({ page }) => {
  await open(page, '/settings')
  const state = (): Promise<{ box: string; spinner: string }> =>
    page.evaluate(() => {
      const [box, spinner] = [...document.querySelectorAll('[data-midway]')]
      return { box: `${getComputedStyle(box).opacity} ${box.getAnimations().length}`, spinner: getComputedStyle(spinner).animationName }
    })
  // Settings has nothing that moves for longer than the press, so the test brings its own.
  await page.evaluate(() => {
    const [box, spinner] = [document.createElement('div'), document.createElement('div')]
    for (const element of [box, spinner]) {
      element.dataset.midway = ''
      document.body.append(element)
    }
    box.animate({ opacity: [0, 1] }, { duration: 1_000_000 })
    spinner.className = 'animate-spin'
  })
  expect(await state()).toEqual({ box: expect.stringMatching(/^(?!1 ).* 1$/), spinner: 'spin' })
  await trackOf(animations(page)).click()
  await expect.poll(state, 'it is at its end').toEqual({ box: '1 0', spinner: 'none' })
})

test('animations off, on the tour', async ({ page }) => {
  await page.addInitScript(() => {
    const seen: string[] = []
    Object.assign(window, { __scrolls: seen })
    const scroll = Element.prototype.scrollIntoView
    Element.prototype.scrollIntoView = function (how) {
      if (typeof how === 'object' && how.block === 'center') seen.push(how.behavior ?? 'auto')
      scroll.call(this, how)
    }
  })
  // Short, so that what the tour points at is below the fold.
  await page.setViewportSize({ width: page.viewportSize()?.width ?? 0, height: 500 })
  await mockHousehold(page, withOnboarding(DATA))
  const scrolls = async (): Promise<string[]> => {
    await page.goto('/')
    const bubble = page.locator('[data-onboarding-overlay]').getByRole('dialog')
    for (let step = 1; step < 8; step += 1) {
      await expect(bubble.getByText(`Step ${step} of 8`, { exact: true })).toBeVisible({ timeout: READY_MS })
      await page.waitForLoadState('networkidle')
      await bubble.getByRole('button', { name: 'Next', exact: true }).click()
    }
    await expect(bubble.getByText('Step 8 of 8', { exact: true })).toBeVisible()
    return page.evaluate(() => [...new Set((window as unknown as { __scrolls: string[] }).__scrolls)])
  }
  expect(await scrolls()).toEqual(['smooth'])
  await page.addInitScript(() => localStorage.setItem('studiosc-animations', 'off'))
  expect(await scrolls()).toEqual(['instant'])
})

test('reduced motion', async ({ page }) => {
  await recordMotion(page)
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await open(page, '/settings')
  // The switch keeps its own value, and still works.
  await expect(page.getByText(LESS_ASKED)).toBeVisible()
  await expect(animations(page)).toBeChecked()
  await useEverything(page)
  expect(await drawnMoves(page), 'the switch is on').toEqual([])
  await openSettings(page)
  await trackOf(animations(page)).click()
  await expect(animations(page)).not.toBeChecked()
  await useEverything(page)
  expect(await drawnMoves(page), 'the switch is off').toEqual([])

  // The device stops asking: the switch counts, without a reload.
  await openSettings(page)
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  await expect(page.getByText(LESS_ASKED)).toHaveCount(0)
  await expect(animations(page)).not.toBeChecked()
  await moved(page)
  await useEverything(page)
  expect(await drawnMoves(page), 'still off by the switch').toEqual([])
  await openSettings(page)
  await trackOf(animations(page)).click()
  await expect(animations(page)).toBeChecked()
  await moved(page)
  await navTab(page, 'Forecast').click()
  await settled(page)
  // The slide is stopped as it starts. It goes to its end as soon as the device asks again.
  await page.evaluate(() => document.addEventListener('transitionrun', (event) => event.propertyName === 'translate' && (event.target as Element).getAnimations().forEach((a) => a.pause()), { once: true, capture: true }))
  const sliding = (): Promise<number> => page.evaluate(() => document.getAnimations().filter((a) => (a as CSSTransition).transitionProperty === 'translate').length)
  await daysAhead(page, 90).click()
  await expect.poll(sliding).toBe(1)
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await expect.poll(sliding).toBe(0)
  await moved(page)
  await moves(page)

  await navTab(page, 'Home').click()
  await expectNoMove(page, '/')
  await navTab(page, 'Activity').click()
  await expectNoMove(page, '/transactions')
  await expect(heading(page)).toHaveText('Activity')
  await navTab(page, 'Accounts').click()
  await expectNoMove(page, '/accounts')
  await expect(heading(page)).toHaveText('Accounts')
  await openFromRow(page)
  await expectNoMove(page, ACCOUNT_PATH)
  await back(page).click()
  await expectNoMove(page, '/accounts')
  await expect(heading(page)).toHaveText('Accounts')
  await expect(rowLink(page)).toBeFocused()
})

// ─── AC4 ────────────────────────────────────────────────────────────────────────────────────────

/** Taps a link that moves a box, then another while the box runs: whether it ran, and the boxes on the last page's first frame. */
const cutShort = (page: Page, first: string, next: string): Promise<{ ran: boolean; boxes: number }> =>
  page.evaluate(
    async ({ first, next }) => {
      const frame = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))
      const tap = (href: string, within: string): void => {
        const link = [...document.querySelectorAll<HTMLElement>(`${within} a[href="${href}"]`)].find((a) => a.getClientRects().length > 0)
        if (!link) throw new Error(`no link to ${href}`)
        link.click()
      }
      const content = () => document.querySelector('[data-route-root] > *')
      const running = () => document.querySelector('[data-page-box]')?.getAnimations().find((a) => a.playState === 'running' && Number(a.currentTime) > 0)
      tap(first, 'main')
      while (!running()) await frame()
      // Slowed down, so that it cannot be over by itself before the next page is drawn.
      const move = running()
      if (move) move.playbackRate = 0.01
      const left = content()
      const ran = running() !== undefined
      tap(next, 'nav')
      while (content() === left || location.pathname !== next) await frame()
      return { ran, boxes: document.querySelectorAll('[data-page-box]').length }
    },
    { first, next },
  )

test('fast taps settle', async ({ page }) => {
  await open(page, '/')
  const tap = (hrefs: string[], gap: number): Promise<void> =>
    page.evaluate(
      async ({ hrefs, gap }) => {
        for (const href of hrefs) {
          const link = [...document.querySelectorAll<HTMLElement>(`a[href="${href}"]`)].find((a) => a.getClientRects().length > 0)
          if (!link) throw new Error(`no link to ${href}`)
          link.click()
          await new Promise((resolve) => setTimeout(resolve, gap))
        }
      },
      { hrefs, gap },
    )
  for (const gap of [0, 40, 90]) {
    await tap(['/accounts', '/transactions', '/', '/allocations', '/transactions'], gap)
    await expect(heading(page)).toHaveText('Activity')
    expect(new URL(page.url()).pathname).toBe('/transactions')
    await expectSettled(page)
  }
  expect((await moves(page)).moves).toEqual([])

  // A box is cleared away, growing or shrinking, before the next page is first drawn.
  await navTab(page, 'Accounts').click()
  await settled(page)
  expect(await cutShort(page, ACCOUNT_PATH, '/transactions')).toEqual({ ran: true, boxes: 0 })
  await expect(heading(page)).toHaveText('Activity')
  await expectSettled(page)
  await navTab(page, 'Accounts').click()
  await openFromRow(page)
  await settled(page)
  await expectSettled(page)
  expect(await cutShort(page, '/accounts', '/')).toEqual({ ran: true, boxes: 0 })
  await expect(heading(page)).toHaveText('Home')
  await expectSettled(page)
})

test('dialog after a move', async ({ page }) => {
  await open(page, '/')
  /** The dialog fills the window and nothing of the page, the fixed bars included, is above it. */
  const onTop = (): Promise<{ rect: number[]; above: string[]; moving: number }> =>
    page.evaluate(() => {
      const overlay = document.querySelector('.modal-backdrop')
      if (!overlay) throw new Error('no dialog')
      const { left, top, width } = overlay.getBoundingClientRect()
      const above: string[] = []
      for (const y of [4, 40, window.innerHeight / 2, window.innerHeight - 40, window.innerHeight - 4]) {
        for (const x of [20, window.innerWidth / 2, window.innerWidth - 30]) {
          const hit = document.elementFromPoint(x, y)
          if (!hit || !overlay.contains(hit)) above.push(`${x},${y} ${hit?.tagName ?? ''}`)
        }
      }
      return { rect: [left, top, width], above, moving: document.querySelectorAll('[data-page-box]').length }
    })
  const width = page.viewportSize()?.width ?? 0
  await navTab(page, 'Accounts').click()
  await page.getByRole('button', { name: 'Add account', exact: true }).click()
  await expect(page.locator('.modal-backdrop')).toBeVisible()
  await expectNoMove(page, '/accounts')
  expect(await onTop()).toEqual({ rect: [0, 0, width], above: [], moving: 0 })
  await page.locator('.modal-backdrop').getByRole('button', { name: 'Cancel', exact: true }).click()

  // Opened while the box is still moving: it gives way before the dialog is drawn.
  await openFromRow(page)
  await settled(page)
  await expectSettled(page)
  const drawn = await page.evaluate(async () => {
    const frame = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))
    const box = () => document.querySelector('[data-page-box]')
    document.querySelector<HTMLElement>('[data-testid="account-detail-back"]')?.click()
    while (!box()) await frame()
    ;[...document.querySelectorAll<HTMLElement>('main button')].find((b) => b.textContent?.trim() === 'Add account')?.click()
    while (!document.querySelector('.modal-backdrop')) await frame()
    return { box: box() !== null, left: document.querySelector('.modal-backdrop')?.getBoundingClientRect().left }
  })
  expect(drawn).toEqual({ box: false, left: 0 })
  expect(await onTop()).toEqual({ rect: [0, 0, width], above: [], moving: 0 })
})

// ─── AC5 ────────────────────────────────────────────────────────────────────────────────────────

test('focus follows', async ({ page }) => {
  await open(page, '/')
  await expect(heading(page), 'a load leaves focus alone').not.toBeFocused()
  const tabs = ['Accounts', 'Activity', 'Plans', 'Home', 'Forecast']
  for (const name of tabs) {
    await navTab(page, name).click()
    await expect(heading(page)).toHaveText(name)
    await expect(heading(page)).toBeFocused()
    expect(await heading(page).evaluate((el) => getComputedStyle(el).outlineColor), 'a heading shows no ring').toBe('rgba(0, 0, 0, 0)')
  }

  // Focus does not scroll a page away from its place.
  await navTab(page, 'Activity').click()
  await settled(page)
  await scrollTo(page, 300)
  await navTab(page, 'Plans').click()
  await settled(page)
  await page.goBack()
  await expect(heading(page)).toBeFocused()
  expect(await scrollY(page)).toBe(300)

  // The account's heading takes it once the account has loaded, and its row on the way back, by either way.
  await navTab(page, 'Accounts').click()
  await settled(page)
  await scrollTo(page, 200)
  for (const leave of [() => back(page).click(), () => page.goBack()]) {
    await rowLink(page).focus()
    await page.keyboard.press('Enter')
    await expect(page.getByTestId('account-detail-title')).toBeFocused()
    // Once it has loaded and opened: the row's focus() above scrolls smoothly, and that scroll must not follow to here.
    await settled(page)
    await expectSettled(page)
    expect(await scrollY(page)).toBe(0)
    await leave()
    await expect(rowLink(page)).toBeFocused()
    await settled(page)
    await expect(rowLink(page)).toBeFocused()
  }

  // A filter leaves focus where it was.
  await page.getByTestId('tag-filter').focus()
  await page.getByTestId('tag-filter').selectOption(String(TAG.id))
  await settled(page)
  await expect(page.getByTestId('tag-filter')).toBeFocused()
  await page.getByTestId('tag-filter').selectOption('')
  await settled(page)

  // A row that is folded away again: the heading.
  await page.getByTestId('accounts-inactive-toggle').click()
  await rowLink(page, CLOSED.id).click()
  await settled(page)
  await page.goBack()
  await expect(heading(page)).toHaveText('Accounts')
  await expect(heading(page)).toBeFocused()

  // A row the refreshed list no longer has: first the row, then the heading.
  await openFromRow(page)
  await settled(page)
  const items = DATA.accounts.filter((a) => a.id !== ACCOUNT_ID)
  await addRoutes(page, [apiRoute<PaginatedResponse<Account>>('GET', '/accounts/', { items, total: items.length, has_more: false })])
  await page.goBack()
  await expect(row(page)).toHaveCount(0)
  await expect(heading(page)).toBeFocused()

  // After a reload the list has to load first, and the row still gets it.
  await rowLink(page, 12).click()
  await settled(page)
  await page.reload()
  await settled(page)
  await page.goBack()
  await expect(rowLink(page, 12)).toBeFocused()
})

test('focus waits for the account, unless the reader acts first', async ({ page }) => {
  await open(page, '/accounts')
  const cases: { id: number; acts?: () => Promise<void>; focused: Locator | null }[] = [
    { id: 11, focused: heading(page) },
    { id: 12, acts: () => page.keyboard.press('Shift'), focused: null },
    { id: 14, acts: () => navTab(page, 'Activity').focus(), focused: navTab(page, 'Activity') },
  ]
  for (const { id, acts, focused } of cases) {
    let answer = (): void => undefined
    const held = new Promise<void>((resolve) => (answer = resolve))
    await page.route(`**/api/v1/accounts/${id}`, async (route) => {
      await held
      await route.fallback()
    })
    await rowLink(page, id).click()
    await expect(page.getByTestId('account-loading')).toBeVisible()
    await acts?.()
    answer()
    await expect(page.getByTestId('account-detail-title')).toBeVisible()
    await settled(page)
    if (focused) await expect(focused).toBeFocused()
    else expect(await page.evaluate(() => document.activeElement?.tagName), 'the heading left alone').toBe('BODY')
    await navTab(page, 'Accounts').click()
    await expect(heading(page)).toHaveText('Accounts')
    await settled(page)
  }
})

for (const { name, status, detail, text } of [
  { name: 'an account that was unshared', status: 403, detail: 'Made-up refusal', text: "This account doesn't exist or isn't shared with you." },
  { name: 'an account that is gone', status: 404, detail: 'Account not found', text: "This account doesn't exist or isn't shared with you." },
  { name: 'an account that failed to load', status: 500, detail: 'Made-up failure', text: 'Made-up failure' },
]) {
  test(`focus lands on the message of ${name}`, async ({ page }) => {
    await open(page, '/accounts')
    await addRoutes(page, [errorRoute('GET', ACCOUNT_PATH, status, detail)])
    await rowLink(page).click()
    await expect(page.locator('main').getByText(text, { exact: true })).toBeVisible()
    await expect(heading(page)).toHaveText(text)
    await expect(heading(page)).toBeFocused()
    expect(await heading(page).evaluate((el) => getComputedStyle(el).outlineColor), 'the message shows no ring').toBe('rgba(0, 0, 0, 0)')
  })
}
