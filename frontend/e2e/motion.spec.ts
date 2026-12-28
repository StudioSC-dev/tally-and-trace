// STU-972, STU-1004, STU-995: what moves and what doesn't. Tab pages are just there, an account's row turns into its page
// and back, and focus follows. Lengths and directions are read from the browser's own animations. The API is faked.
import { expect, test } from '@playwright/test'
import type { Locator, Page } from '@playwright/test'
import type { Account, FullTransaction, PaginatedResponse, Tag, Transaction } from '@tally-trace/shared'
import { acct, accountDetailRoutes, allAccountDetailRoutes, household, HOUSEHOLD_NOW, householdViewRoutes, mockHousehold, noAccountsHousehold, withOnboarding } from './support/fixtures/household'
import type { HouseholdData } from './support/fixtures/household'
import { openAccountList } from './support/accountSelect'
import { addButton } from './support/add'
import { openAvatarMenu } from './support/avatarMenu'
import { mockEveryPage } from './support/everyPage'
import { addRoutes, apiRoute, errorRoute, loginRoute, mockApi, queryRoute } from './support/mockApi'
import { moved, recordMotion } from './support/pageRules'
import { trackOf } from './support/switch'
import { DIALOGS, openCase, openPage } from './support/dialogs'
import { dimOf, frameOf, holdOf, pull } from './support/drag'
import { recordWords, REFUSED, saveServer, saveToast, slowReplies, stopClock, words } from './support/saves'
import type { Reply, SaveServer } from './support/saves'
import { descriptionBox, openMore } from './support/entryForm'
import { openWish } from './support/lists'
import { chooseIn, closeList, fieldsIn, openList } from './support/select'
import { discard } from './support/unsaved'
import { chooseTag, closeTagFilter, openTagFilter, pickTag, tagField, tagFilters } from './support/tagFilter'
import { onPhone } from './support/transactions'

const READY_MS = 15_000
const OPEN_MS = 520
const STANDARD = 'cubic-bezier(0.3, 0, 0.2, 1)'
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
  /** The picture of an account that opens or closes, the page it opens into, or a part of that page. */
  on: 'picture' | 'page' | 'part' | 'other'
  duration: number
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
  /** Every effect begun on the page or a picture over it, by a script or by CSS, however short. */
  begun: string[]
  /** Whether a script's animations are stopped as they start, and those that were. */
  hold: boolean
  held: Animation[]
}
type WithRecorder = Window & { __pages: Recorder }

/**
 * Runs in the page before its own scripts: records each script animation once, on the first frame it is drawn.
 * Forecast's chart is wiped in on a first visit, which forecast-chart.spec.ts checks, so that one move is left out.
 */
function record(): void {
  const recorder: Recorder = { moves: [], still: [], jumped: [], begun: [], hold: false, held: [] }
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
    if (target instanceof Element && target.matches('[data-route-root], [data-route-root] > *, [data-account-move], [data-account-move] *')) recorder.begun.push(`${kind} on ${target.tagName}`)
  }
  document.addEventListener('animationstart', (event) => begin(event.animationName, event.target), true)
  document.addEventListener('transitionrun', (event) => begin(event.propertyName, event.target), true)
  const animate = Element.prototype.animate
  Element.prototype.animate = function (...args) {
    begin('script', this)
    const made = animate.apply(this, args)
    if (recorder.hold) {
      made.pause()
      recorder.held.push(made)
    }
    return made
  }
  const tick = (): void => {
    const running = document.getAnimations().filter((a) => !(a instanceof CSSAnimation) && !(a instanceof CSSTransition) && !(a.effect as KeyframeEffect).target?.matches('[data-testid="forecast-chart-drawing"]'))
    for (const animation of running) {
      if (seen.has(animation)) continue
      seen.add(animation)
      const effect = animation.effect as KeyframeEffect
      const target = effect.target as HTMLElement
      recorder.moves.push({
        on: target.closest('[data-account-move]') ? 'picture' : target.matches('[data-route-root]') ? 'page' : target.closest('[data-route-root] :is([data-part], [data-account-mark], [data-card-network])') ? 'part' : 'other',
        duration: Number(effect.getComputedTiming().duration),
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
const moves = (page: Page): Promise<Pick<Recorder, 'moves' | 'still' | 'jumped' | 'begun'>> =>
  page.evaluate(() => {
    const recorder = (window as unknown as WithRecorder).__pages
    return { moves: recorder.moves.splice(0), still: recorder.still.splice(0), jumped: recorder.jumped.splice(0), begun: recorder.begun.splice(0) }
  })

async function settled(page: Page): Promise<void> {
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible({ timeout: READY_MS })
  await page.waitForLoadState('networkidle')
  await expect(page.locator('main [aria-busy="true"]')).toHaveCount(0)
}

async function open(page: Page, path: string, data = DATA): Promise<void> {
  await page.addInitScript(record)
  await mockHousehold(page, data)
  await addRoutes(page, [
    ...allAccountDetailRoutes(data),
    ...householdViewRoutes(data),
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

/** Nothing of a move is left: one page, no picture, no style on it, around it or on its parts, and no clipping. */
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
          pictures: document.querySelectorAll('[data-account-move]').length,
          parts: [...(root?.querySelectorAll<HTMLElement>('[data-part], [data-account-mark], [data-card-network]') ?? [])].filter((el) => el.hasAttribute('style') || getComputedStyle(el).opacity !== '1').length,
          running: document.getAnimations().filter((a) => !(a instanceof CSSTransition) && !(a instanceof CSSAnimation)).length,
          styled,
        }
      }),
    )
    .toEqual({ pages: 1, inMain: 1, contents: 1, headings: 1, pictures: 0, parts: 0, running: 0, styled: [] })

/** Waits for the press just made to have moved something. */
const started = (page: Page): Promise<void> =>
  expect.poll(() => page.evaluate(() => (window as unknown as WithRecorder).__pages.moves.length), 'a move ran').toBeGreaterThan(0)

/** Nothing moved: within a page, or once the page at `path` was drawn. */
async function expectNoMove(page: Page, path?: string): Promise<void> {
  if (path) await expect.poll(() => page.evaluate(() => (window as unknown as WithRecorder).__pages.still.map((drawn) => drawn.path))).toEqual([path])
  await settled(page)
  await expectSettled(page)
  const { moves: ran, begun } = await moves(page)
  expect(ran).toEqual([])
  expect(begun, 'nothing began on the page or over it').toEqual([])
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

const near = (a: Rect | undefined, b: Rect | undefined, about: string): void => {
  for (const side of ['left', 'top', 'width', 'height'] as const) expect(Math.abs((a?.[side] ?? NaN) - (b?.[side] ?? NaN)), `${about}, ${side}: ${a?.[side]} and ${b?.[side]}`).toBeLessThan(1)
}

/** What goes from an account's row to its page and back. The marks are the bank's and the network's logos. */
const PARTS = {
  tile: '[data-part="tile"]',
  logo: '[data-account-name-line] [data-account-mark]',
  name: '[data-part="name"]',
  network: ':is([data-account-name-line], [data-cell="balance"]) [data-card-network]',
  type: '[data-part="type"]',
  balance: '[data-part="balance"]',
}
type PartName = keyof typeof PARTS
type Places = Partial<Record<PartName, Rect & { colour: string }>>

/** Where each part is on the screen: the edges of a text's own lines, or of a picture. */
const placesIn = (within: Locator): Promise<Places> =>
  within.evaluate((root, parts) => {
    const places: Record<string, Rect & { colour: string }> = {}
    for (const [name, selector] of Object.entries(parts)) {
      // In the picture each goes by its name, whatever is left of a page under them.
      const part = root.querySelector(root.matches('[data-account-move]') ? `[data-part="${name}"]` : selector)
      if (!part) continue
      const text = document.createRange()
      text.selectNodeContents(part)
      const { left, top, width, height } = (['name', 'type', 'balance'].includes(name) ? text : part).getBoundingClientRect()
      places[name] = { left, top, width, height, colour: getComputedStyle(part).color }
    }
    return places
  }, PARTS)

const nearParts = (a: Places, b: Places, about: string): void => {
  expect(Object.keys(a), `${about}: the parts`).toEqual(Object.keys(b))
  for (const name of Object.keys(b) as PartName[]) near(a[name], b[name], `${about}: ${name}`)
}

const rowPicture = (page: Page): Locator => page.locator('[data-account-move]')
const accountPage = (page: Page): Locator => page.getByTestId('account-detail')

/** Stops every move from now on as it starts, so a test sets its time. */
const holdRow = (page: Page): Promise<void> =>
  page.evaluate(() => {
    (window as unknown as WithRecorder).__pages.hold = true
  })
/** Puts the moves that were stopped at `ms`. */
const at = (page: Page, ms: number): Promise<void> =>
  page.evaluate((time) => {
    for (const animation of (window as unknown as WithRecorder).__pages.held) if (animation.playState !== 'idle') animation.currentTime = time
  }, ms)
const finishMoves = (page: Page): Promise<void> =>
  page.evaluate(() => {
    for (const animation of (window as unknown as WithRecorder).__pages.held.splice(0)) if (animation.playState !== 'idle') animation.finish()
  })

/** What the reader sees at `ms`: the balance's colour, how much of the page around the parts shows, and the surface. */
async function seenAt(page: Page, direction: 'opens' | 'closes', ms: number): Promise<{ colour: string; rest: number; surface: Rect; cut?: Rect }> {
  await at(page, ms)
  return page.evaluate((opens) => {
    const over = document.querySelector('[data-account-move]')
    const rest = opens ? document.querySelector('[data-route-root]') : over?.querySelector('[data-account-left]')
    const { left, top, width, height } = over?.querySelector('[data-account-surface]')?.getBoundingClientRect() ?? new DOMRect(NaN)
    // What shows of the page that closes, in its ground's own cut: from the top, right, bottom and left.
    const ground = opens ? null : rest?.parentElement
    const inset = ground ? (/^inset\((.+) round/.exec(getComputedStyle(ground).clipPath)?.[1].split(' ').map(parseFloat) ?? []) : []
    const [t, r = t, b = t, l = r] = inset
    const all = ground?.getBoundingClientRect()
    const cut = all && { left: all.left + l, top: all.top + t, width: all.width - l - r, height: all.height - t - b }
    return { colour: getComputedStyle(over?.querySelector('[data-part="balance"]') as Element).color, rest: Number(getComputedStyle(rest as Element).opacity), surface: { left, top, width, height }, cut }
  }, direction === 'opens')
}

/**
 * Checks a held move against where its parts were before the press, then lets it end and checks where they are after it.
 * `to` is what it opens into or closes to.
 */
async function expectTravel(page: Page, direction: 'opens' | 'closes', from: Places, box: Rect, to: Locator): Promise<void> {
  await expect(rowPicture(page)).toHaveCount(1)
  expect(await rowPicture(page).evaluate((el: HTMLElement) => ({ hidden: el.getAttribute('aria-hidden'), inert: el.inert, presses: getComputedStyle(el).pointerEvents }))).toEqual({ hidden: 'true', inert: true, presses: 'none' })
  // Each part takes one path, for the approved time.
  const paths = await rowPicture(page).evaluate((over) =>
    [...over.querySelectorAll<HTMLElement>('[data-part]')].map((part) => {
      const path = part.getAnimations().map((a) => a.effect as KeyframeEffect).find((effect) => effect.getKeyframes().some((frame) => frame.transform))
      return { part: part.dataset.part, ms: path?.getTiming().duration, easing: path?.getTiming().easing, frames: path?.getKeyframes().map((frame) => `${frame.computedOffset} ${frame.easing}`) }
    }),
  )
  expect(paths).toEqual(Object.keys(from).map((part) => ({ part, ms: OPEN_MS, easing: STANDARD, frames: ['0 linear', '1 linear'] })))
  // Nothing else of the row goes along.
  const words = await rowPicture(page).evaluate((over) => [...over.children].filter((el) => !el.querySelector('[data-account-left]')).map((el) => el.textContent).filter(Boolean))
  expect(words).toEqual(await to.evaluate((el) => ['name', 'type', 'balance'].map((name) => el.querySelector(`[data-part="${name}"]`)?.textContent)))
  // A logo keeps what it draws itself with.
  const missing = await rowPicture(page).evaluate((over) => [...over.querySelectorAll('svg')].flatMap((svg) => [...svg.outerHTML.matchAll(/(?:url\(|href=")#([^)"]+)/g)].map(([, id]) => id).filter((id) => !svg.querySelector(`[id="${id}"]`))))
  expect(missing).toEqual([])
  // On the page itself they wait unseen, so nothing shows twice.
  if (direction === 'opens') expect(await to.evaluate((el, selectors) => selectors.map((selector) => el.querySelector(selector)).filter((part) => part && getComputedStyle(part).opacity !== '0').length, Object.values(PARTS))).toBe(0)

  const first = await seenAt(page, direction, 0)
  nearParts(await placesIn(rowPicture(page)), from, 'at its start')
  const window = { left: first.surface.left, top: 0, width: first.surface.width, height: page.viewportSize()?.height ?? 0 }
  near(first.surface, direction === 'opens' ? box : window, 'the surface at its start')
  // The balance changes colour in one step, half way through the page's fade, and the rest of the page has its own times.
  const step = (direction === 'opens' ? 0.65 : 0.3) * OPEN_MS
  const [before, after] = [await seenAt(page, direction, step - 0.5), await seenAt(page, direction, step + 0.5)]
  expect(before.colour, 'the balance before its step').toBe(from.balance?.colour)
  for (const seen of [before, after]) expect(seen.rest, 'the ground is half there').toBeCloseTo(0.5, 1)
  if (direction === 'opens') {
    expect((await seenAt(page, direction, 0.3 * OPEN_MS)).rest).toBe(0)
    expect((await seenAt(page, direction, 0.3 * OPEN_MS + 5)).rest).toBeGreaterThan(0)
  } else {
    // The list shows around it all the way.
    for (const seen of [first, before, after]) near(seen.cut, seen.surface, 'what shows of the page')
    expect(first.rest).toBe(1)
    expect((await seenAt(page, direction, 0.6 * OPEN_MS - 5)).rest).toBeGreaterThan(0)
    expect((await seenAt(page, direction, 0.6 * OPEN_MS)).rest).toBe(0)
  }
  const last = await seenAt(page, direction, OPEN_MS - 0.001)
  const arrived = await placesIn(rowPicture(page))
  await finishMoves(page)
  await expect(rowPicture(page)).toHaveCount(0)
  await settled(page)
  await expectSettled(page)
  const there = await placesIn(to)
  nearParts(arrived, there, 'at its end')
  expect(after.colour, 'the balance after its step').toBe(there.balance?.colour)
  expect(after.colour).not.toBe(before.colour)
  if (direction === 'closes') near(last.surface, box, 'the surface at its end')
  const { moves: ran, still, jumped } = await moves(page)
  expect(ran.map(({ on, duration }) => `${on} ${duration}`).filter((move) => !/^(picture|page|part) 520$/.test(move)), 'only these, for that long').toEqual([])
  expect(still, 'the page is never drawn before it moves').toEqual([])
  expect(jumped, 'the page being left stays where it was').toEqual([])
}

/** An account just opened from its row, or closed back into it, and nothing of the move is left. */
async function expectMove(page: Page): Promise<void> {
  await started(page)
  await expectSettled(page)
  const { moves: ran } = await moves(page)
  expect(ran.some(({ on }) => on === 'picture'), 'the row went along').toBe(true)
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
  // Nor does a filter, or another section of the page. The window of the filter itself does on a phone.
  const windowMoved = async (): Promise<void> => {
    if (!onPhone(page)) return expectNoMove(page)
    await expectSettled(page)
    await moves(page)
  }
  await openTagFilter(page)
  await windowMoved()
  await chooseTag(page, TAG.name)
  await expectNoMove(page)
  await closeTagFilter(page)
  await windowMoved()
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
const entryForm = (page: Page): Locator => page.locator('.entry-overlay')
const description = (page: Page): Locator => descriptionBox(entryForm(page))
const closeForm = (page: Page): Promise<void> => page.getByRole('button', { name: 'Close', exact: true }).click()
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
/** Where the form comes from and goes to: the right on desktop, and below on a phone. */
const sideways = (page: Page): boolean => (page.viewportSize()?.width ?? 0) >= 768
const awayFrame = (page: Page): string => (sideways(page) ? '40px' : '0px 40px')
/** It stands at the right edge, 480 px wide and as high as the window, or at the bottom, at most 92% as high. */
function expectAtItsEdge(page: Page, look: Rect): void {
  const window = page.viewportSize() ?? { width: 0, height: 0 }
  if (sideways(page)) expect(look).toMatchObject({ left: window.width - 480, top: 0, width: 480, height: window.height })
  else {
    expect(look).toMatchObject({ left: 0, width: window.width })
    expect(look.top + look.height, 'at the bottom').toBeCloseTo(window.height, 0)
    expect(look.height).toBeLessThanOrEqual(0.92 * window.height + 0.5)
  }
}
/** The form moved, once: its panel came from its edge as it faded in, over a page that dimmed. */
async function expectRise(page: Page, why: string): Promise<void> {
  const ran = await begunMoves(page)
  expect(ran.map(({ ms, easing }) => [ms, easing]), why).toEqual([[400, IN_AND_OUT], [400, IN_AND_OUT], [300, IN_AND_OUT]])
  expect(ran[0].frames).toEqual([{ translate: awayFrame(page) }, { translate: '0px' }])
  expect(ran[1].frames).toEqual([{ opacity: '0' }, { opacity: '1' }])
  const held = await formLook(page, 'form')
  expect({ opacity: held.opacity, dim: held.dim }, 'held at its first frame').toEqual({ opacity: 0, dim: 0 })
  await letGo(page)
  const shown = await formLook(page, 'form')
  const [along, across] = sideways(page) ? (['left', 'top'] as const) : (['top', 'left'] as const)
  expect(held[along] - shown[along], 'it comes 40px').toBeCloseTo(40, 0)
  expect(shown, 'and moves no other way').toMatchObject({ [across]: held[across], width: held.width, height: held.height, opacity: 1, dim: 0.6 })
  expectAtItsEdge(page, shown)
}
/** Has the server turn down new entries and changes, and asks for the refused one back. */
async function refuseSaves(page: Page): Promise<void> {
  await page.route(/\/api\/v1\/transactions\/(\d+)?$/, (route) =>
    ['POST', 'PUT', 'PATCH'].includes(route.request().method()) ? route.fulfill({ status: 422, json: { detail: 'Made-up refusal' } }) : route.fallback(),
  )
}
async function openChange(page: Page): Promise<void> {
  await page.locator(`[data-transaction-id="${EDITABLE.id}"]`).first().click()
  await page.locator('.modal-backdrop').getByRole('button', { name: 'Edit transaction' }).click()
  await expect(entryForm(page).getByRole('heading', { name: 'Edit entry' })).toHaveCount(1)
}

test('add opens', async ({ page }) => {
  // The narrowest phone.
  if (!sideways(page)) await page.setViewportSize({ width: 360, height: 640 })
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

  // From a row. The dialog of its actions is just there on desktop. On a phone it is a sheet, and the form takes its place.
  await page.locator(`[data-transaction-id="${EDITABLE.id}"]`).first().click()
  await expect(page.locator('.modal-backdrop')).toHaveCount(1)
  expect((await begunMoves(page)).map(({ ms }) => ms), 'another dialog').toEqual(sideways(page) ? [] : [480, 480])
  await letGo(page)
  await page.locator('.modal-backdrop').getByRole('button', { name: 'Edit transaction' }).click()
  await expect(description(page)).toHaveCount(1)
  if (sideways(page)) await expectRise(page, "from a row's Edit")
  else expect(await begunMoves(page), "from a row's Edit").toEqual([])

  // From a toast, on the page it was made on and from another.
  await description(page).fill('Changed')
  await entryForm(page).getByRole('button', { name: 'Save', exact: true }).click()
  const edit = page.getByTestId('save-toast-edit')
  await expect(edit).toBeVisible()
  await letGo(page)
  await begunMoves(page)
  await edit.click()
  await expect(description(page)).toHaveValue('Changed')
  await expectRise(page, "from a toast's Edit")
  await entryForm(page).getByRole('button', { name: 'Save', exact: true }).click()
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
    expect([now.left, now.top, now.width, now.height], 'in the same place, at the same size').toEqual([begun.left, begun.top, begun.width, begun.height])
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
  await expect(entryForm(page).getByRole('heading', { name: 'Edit entry' })).toBeVisible()
  expect((await moved(page)).filter((m) => m.what === 'move')).toEqual([])
  expect(await formLook(page, 'form')).toMatchObject({ opacity: 1, dim: 0.6 })
})

// STU-999: a list is there with the press and gone with the next, on a page and in a window.
test('lists open at once', async ({ page }) => {
  await recordMotion(page)
  await openPage(page, '/allocations', 'Plans')
  const sort = page.getByTestId('recurring-sort')
  await expect(sort).toBeVisible()
  /** Everything from before a press until the list has gone again. */
  const nothingMoves = async (field: Locator): Promise<void> => {
    await moved(page)
    for (const choice of [null, { index: 2 }]) {
      if (choice === null) {
        const list = await openList(field)
        // Unseen until it is placed, and then there whole: a fade would be among the moves below.
        await expect(list.locator('..')).toHaveCSS('opacity', '1')
        await closeList(field)
      } else await chooseIn(field, choice)
      const moving = await page.evaluate(() =>
        document.getAnimations().flatMap(({ effect }) => {
          const target = (effect as KeyframeEffect).target
          return target?.closest('[data-select], [data-select-list]') || target?.querySelector('[data-select-list]') ? [target.className] : []
        }),
      )
      expect(moving, 'the field and its list').toEqual([])
    }
    // The colour of a button under the mouse, or of the input that lost the focus, is no part of a list.
    expect((await moved(page)).filter(({ what }) => !what.endsWith('color'))).toEqual([])
  }
  await nothingMoves(sort)
  const wish = await openWish(page)
  await nothingMoves(wish.locator('#wishlist-currency'))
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
  await discard(page)

  // The picture is held too, and nothing but the eye finds it.
  expect(await begunMoves(page)).toEqual([
    { ms: 300, easing: IN_AND_OUT, frames: [{ backgroundColor: expect.any(String) }, { backgroundColor: 'transparent' }] },
    { ms: 400, easing: IN_AND_OUT, frames: [{ opacity: '1', translate: '0px' }, { opacity: '0', translate: awayFrame(page) }] },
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
      const row = [...document.querySelectorAll('[data-transaction-id]')].find((el) => {
        const box = el.getBoundingClientRect()
        const midY = box.top + box.height / 2
        return Math.min(box.right, right) - Math.max(box.left, x) > 40 && midY > Math.max(y, 100) && midY < Math.min(bottom, window.innerHeight - 120)
      })
      if (!row) throw new Error('no row where the panel was')
      const box = row.getBoundingClientRect()
      return { x: (Math.max(box.left, x) + Math.min(box.right, right)) / 2, y: box.top + box.height / 2 }
    },
    [left, left + width, top, top + height],
  )
  await page.mouse.click(pressed.x, pressed.y)
  await expect(page.getByTestId('transaction-details')).toBeVisible()
  // A phone's is a sheet, which starts from where the picture is.
  await expect(picture(page), 'the picture is still there').toHaveCount(sideways(page) ? 1 : 0)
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
  const along = sideways(page) ? 'left' : 'top'
  expect(sinking[along]).toBeGreaterThan(left[along])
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
  await openMore(form)
  await form.getByTestId('repeat-toggle').check()
  await chooseIn(fieldsIn(form).first(), { index: 1 })
  // The parts a copy could lose are the ones on screen.
  await form.getByTestId('repeat-toggle').scrollIntoViewIfNeeded()
  await page.mouse.move(0, 0)
  // A field with the focus has a darker line, which a copy has not. The window takes back a focus that is only dropped.
  await page.evaluate(() => (document.activeElement as HTMLElement).closest<HTMLElement>('[role="dialog"]')?.focus())
  await expect(fieldsIn(form).first()).not.toBeFocused()
  await letGo(page)
  await page.evaluate(() => Promise.all(document.getAnimations().map((a) => a.finished.catch(() => undefined))))
  const { left, top, width, height } = await formLook(page, 'form')
  const clip = { x: left, y: Math.max(top, 0), width, height: Math.min(height, (page.viewportSize()?.height ?? 0) - Math.max(top, 0)) }
  const before = await page.screenshot({ clip })
  await holdMoves(page)
  await page.getByRole('button', { name: 'Close', exact: true }).evaluate((button: HTMLElement) => button.click())
  await discard(page)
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
  await entryForm(page).getByRole('button', { name: 'Save', exact: true }).click()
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
  await entryForm(page).getByRole('button', { name: 'Save', exact: true }).click()
  await expect(entryForm(page).getByText(/^Couldn't confirm/)).toBeVisible()
  expect(await pulses(page)).toEqual([])
  server.reply = 'saved'
  await entryForm(page).getByRole('button', { name: 'Save', exact: true }).click()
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
  await page.locator(`[data-transaction-id="${EDITABLE.id}"]`).first().click()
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

// ─── STU-995, AC16 ──────────────────────────────────────────────────────────────────────────────

/** Two cards on one limit, and a name that takes two lines on a phone. */
const HOLDER = acct({ id: 41, name: 'BPI Gold', account_type: 'credit', balance: -18_742.3, bank: 'bpi', card_network: 'visa' })
const MEMBER = acct({ id: 42, name: 'BDO Everyday', account_type: 'credit', balance: 500, bank: 'bdo', card_network: 'mastercard', shares_limit_with_account_id: HOLDER.id })
const LONG = acct({ id: 43, name: 'Emergency fund and the money for the house', account_type: 'savings', balance: 1_212_600.25, bank: 'metrobank' })
const MOVERS: HouseholdData = { ...DATA, accounts: [...DATA.accounts, HOLDER, MEMBER, LONG] }

/** Accounts, once the code of an account's page is here: the first page to need it is another account's. */
async function openAccounts(page: Page, data = MOVERS): Promise<void> {
  await open(page, '/accounts/11', data)
  await addRoutes(page, accountDetailRoutes(data, MEMBER.id))
  await navTab(page, 'Accounts').click()
  await expectNoMove(page, '/accounts')
}
/** Presses an account's row, and says where its parts and the row itself were before that. */
async function pressRow(page: Page, id: number): Promise<{ from: Places; box: Rect }> {
  await rowInView(page, id)
  const before = { from: await placesIn(row(page, id)), box: await rowRect(page, id) }
  await rowLink(page, id).click()
  return before
}

for (const { what, id, parts } of [
  { what: 'a card in a shared limit', id: MEMBER.id, parts: 6 },
  { what: 'a long name', id: LONG.id, parts: 5 },
  { what: 'a wallet', id: ACCOUNT_ID, parts: 4 },
]) {
  test(`open an account, ${what}`, async ({ page }) => {
    await openAccounts(page)
    await holdRow(page)
    const { from, box } = await pressRow(page, id)
    expect(await scrollY(page), 'the account opens at its top').toBe(0)
    expect(Object.keys(from)).toHaveLength(parts)
    await expectTravel(page, 'opens', from, box, accountPage(page))
  })

  test(`back to the row, ${what}`, async ({ page }) => {
    await openAccounts(page)
    const { box } = await pressRow(page, id)
    await expectMove(page)
    await holdRow(page)
    for (const leave of [() => back(page).click(), () => page.goBack()]) {
      // From where its page was read to.
      await scrollTo(page, 30)
      const from = await placesIn(accountPage(page))
      await leave()
      await expect(row(page, id)).toBeVisible()
      // The list is in its place again, so the parts land where they came from.
      near(await rowRect(page, id), box, 'the row')
      await expectTravel(page, 'closes', from, box, row(page, id))
      const again = await placesIn(row(page, id))
      await page.goForward()
      if (leave.toString().includes('goBack')) await expectTravel(page, 'opens', again, box, accountPage(page))
      else {
        // The back link is a visit of its own, so there is nothing to go forward to.
        await pressRow(page, id)
        await expectTravel(page, 'opens', again, box, accountPage(page))
      }
    }
  })
}

test('open an account from a list half under the bar', async ({ page }) => {
  // One that the page can scroll that far.
  const id = (page.viewportSize()?.width ?? 0) < 768 ? MEMBER.id : LONG.id
  await openAccounts(page)
  // Half of it is out of sight, under the bar at the top, or at the bottom on a phone.
  await rowInView(page, id)
  const { top, edge } = await rowLink(page, id).evaluate((el) => {
    const bars = [...document.querySelectorAll('nav')].filter((nav) => nav.getClientRects().length > 0).map((nav) => nav.getBoundingClientRect())
    const bar = bars.find((rect) => rect.top <= 0) ?? bars.find((rect) => rect.bottom >= window.innerHeight - 1)
    if (!bar) throw new Error('no bar')
    const { top, height } = el.getBoundingClientRect()
    const edge = bar.top <= 0 ? bar.bottom : bar.top
    return { top: Math.round(window.scrollY + top + height / 2 - edge), edge: bar.top <= 0 ? edge - 4 : edge + 4 }
  })
  await scrollTo(page, top)
  const from = await placesIn(row(page, id))
  const box = await rowRect(page, id)
  await holdRow(page)
  await rowLink(page, id).evaluate((el: HTMLElement) => el.click())
  await expect(rowPicture(page)).toHaveCount(1)
  await at(page, 0)
  // The bar stays over it. For once it takes presses, so that the browser says what is on top.
  const over = await rowPicture(page).evaluate((el: HTMLElement, y) => {
    const { left, top, bottom } = el.querySelector('[data-account-surface]')?.getBoundingClientRect() ?? new DOMRect()
    el.style.pointerEvents = 'auto'
    el.inert = false
    const inBar = (at: number): boolean => document.elementFromPoint(left + 12, at)?.closest('nav') !== null
    const seen = { under: top < y && bottom > y, bar: inBar(y), beside: inBar(y < window.innerHeight / 2 ? bottom - 4 : top + 4) }
    el.style.pointerEvents = ''
    el.inert = true
    return seen
  }, edge)
  expect(over).toEqual({ under: true, bar: true, beside: false })
  await expectTravel(page, 'opens', from, box, accountPage(page))
})

test('back to the row, after more of its activity', async ({ page }) => {
  await openAccounts(page)
  await pressRow(page, ACCOUNT_ID)
  await expectMove(page)
  // Another page of the account's transactions is still the same visit to it.
  await page.getByTestId('account-transactions-pager').getByRole('button', { name: '2', exact: true }).click()
  await expect(page).toHaveURL(/page=2/)
  await expectNoMove(page)
  await back(page).click()
  await expectMove(page)

  // By the tab it just appears.
  await pressRow(page, ACCOUNT_ID)
  await expectMove(page)
  await navTab(page, 'Accounts').click()
  await expectNoMove(page, '/accounts')

  // So does a list that no longer shows the row: the closed accounts are folded away again.
  await page.getByTestId('accounts-inactive-toggle').click()
  await pressRow(page, CLOSED.id)
  await expectMove(page)
  await page.goBack()
  await expectNoMove(page, '/accounts')
  await page.goForward()
  await expectNoMove(page, `/accounts/${CLOSED.id}`)
  await page.goBack()
  await expectNoMove(page, '/accounts')
})

// ─── STU-995, AC17 ──────────────────────────────────────────────────────────────────────────────

const holdReply = async (page: Page, path: string): Promise<(answer?: { status: number; json: unknown }) => void> => {
  let answer: (reply?: { status: number; json: unknown }) => void = () => undefined
  const held = new Promise<{ status: number; json: unknown } | undefined>((resolve) => (answer = resolve))
  await page.unroute(`**/api/v1${path}`)
  await page.route(`**/api/v1${path}`, async (route) => {
    const reply = await held
    return reply ? route.fulfill(reply) : route.fallback()
  })
  return answer
}

test('opening never blocks', async ({ page }) => {
  await openAccounts(page)
  await holdRow(page)
  const answer = await holdReply(page, `/accounts/${LONG.id}`)
  const { from, box } = await pressRow(page, LONG.id)
  await expect(rowPicture(page)).toHaveCount(1)
  await at(page, 0)
  // The page is there and works, with the account as the list had it, before its reply and at the first frame.
  await expect(heading(page)).toHaveText(LONG.name)
  await expect(heading(page)).toBeFocused()
  await expect(page.getByTestId('account-detail-balance')).toHaveText('₱1,212,600.25')
  const end = await seenAt(page, 'opens', OPEN_MS - 0.001)
  await expect(page.getByTestId('account-transaction').first()).toBeVisible()
  await page.evaluate(() => window.scrollBy({ top: 40, behavior: 'instant' }))
  expect(await scrollY(page)).toBeGreaterThan(0)
  // The picture goes with the page as it is scrolled.
  const scrolled = await scrollY(page)
  const [, place] = [await at(page, OPEN_MS - 0.001), await placesIn(rowPicture(page))]
  nearParts(place, await placesIn(accountPage(page)), 'after scrolling')

  // The reply says another balance midway: it changes in place, in the picture and under it.
  await at(page, 260)
  answer({ status: 200, json: { ...LONG, balance: 9.5, name: 'Emergency fund' } })
  await expect(page.getByTestId('account-detail-balance')).toHaveText('₱9.50')
  await expect(rowPicture(page).locator('[data-part="balance"]')).toHaveText('₱9.50')
  await expect(rowPicture(page).locator('[data-part="name"]')).toHaveText('Emergency fund')
  await expect(rowPicture(page)).toHaveCount(1)
  // It still comes from where the row was on the page.
  await at(page, 0)
  const tile = (await placesIn(rowPicture(page))).tile
  near(tile, from.tile && { ...from.tile, top: from.tile.top - scrolled }, 'its start after scrolling')
  near((await seenAt(page, 'opens', 0)).surface, { ...box, top: box.top - scrolled }, 'the surface at its start after scrolling')
  near((await seenAt(page, 'opens', OPEN_MS - 0.001)).surface, end.surface, 'the surface at its end, still the window')
  await at(page, OPEN_MS - 0.001)
  const arrived = await placesIn(rowPicture(page))
  await finishMoves(page)
  await settled(page)
  await expectSettled(page)
  nearParts(arrived, await placesIn(accountPage(page)), 'at its new end')

  // A press works from the first frame too. What opens over the page ends the move, as a dialog does.
  await back(page).click()
  await expect(rowPicture(page)).toHaveCount(1)
  await finishMoves(page)
  await pressRow(page, LONG.id)
  await expect(rowPicture(page)).toHaveCount(1)
  await page.getByRole('button', { name: 'Account actions' }).click()
  await expect(page.getByRole('menuitem', { name: 'Edit account' })).toBeVisible()
  await expect(rowPicture(page)).toHaveCount(0)
  await page.keyboard.press('Escape')
  await settled(page)
  await expectSettled(page)
})

test('opening keeps the copy when the account fails to load', async ({ page }) => {
  await openAccounts(page)
  const answer = await holdReply(page, `/accounts/${LONG.id}`)
  await pressRow(page, LONG.id)
  answer({ status: 500, json: { detail: 'Made-up failure' } })
  const notice = page.getByTestId('refresh-notice')
  await expect(notice).toHaveText(/Couldn't refresh\. These are the last figures\./)
  await expect(heading(page)).toHaveText(LONG.name)
  await expect(page.getByTestId('account-detail-balance')).toHaveText('₱1,212,600.25')
  ;(await holdReply(page, `/accounts/${LONG.id}`))({ status: 200, json: { ...LONG, balance: 7 } })
  await notice.getByRole('button', { name: 'Try again' }).click()
  await expect(page.getByTestId('account-detail-balance')).toHaveText('₱7.00')
  await expect(notice).toHaveCount(0)
})

for (const status of [403, 404]) {
  test(`opening leaves nothing of an account the server refuses with ${status}`, async ({ page }) => {
    await openAccounts(page)
    await holdRow(page)
    const refuse = await holdReply(page, `/accounts/${LONG.id}`)
    await pressRow(page, LONG.id)
    await expect(heading(page)).toHaveText(LONG.name)
    await at(page, 260)
    refuse({ status, json: { detail: 'Made-up refusal' } })
    const nothingOfIt = async (): Promise<void> => {
      const shown = await page.evaluate(() => document.body.innerHTML)
      for (const trace of [LONG.name, '1,212,600.25', 'metrobank']) expect(shown).not.toContain(trace)
      await expect(rowPicture(page)).toHaveCount(0)
    }
    await expect(heading(page)).toHaveText("This account doesn't exist or isn't shared with you.")
    await nothingOfIt()
    await settled(page)
    await expectSettled(page)

    // The list still has its row. Its page shows none of it before the reply now, and opens without a move, then or later.
    await navTab(page, 'Accounts').click()
    await settled(page)
    await moves(page)
    const answer = await holdReply(page, `/accounts/${LONG.id}`)
    await pressRow(page, LONG.id)
    await expect(page).toHaveURL(new RegExp(`/accounts/${LONG.id}$`))
    await expect(page.getByTestId('account-detail-back')).toBeVisible()
    await nothingOfIt()
    answer()
    await expect(heading(page)).toHaveText(LONG.name)
    await expectNoMove(page, `/accounts/${LONG.id}`)
  })
}

test('opening without a move, when the page is not here yet', async ({ page }) => {
  let arrive = (): void => undefined
  const held = new Promise<void>((resolve) => (arrive = resolve))
  await page.route(/assets\/AccountDetail-[^/]*\.js/, async (route) => {
    await held
    await route.continue()
  })
  await open(page, '/accounts')
  await rowLink(page).click()
  await expect(page).toHaveURL(new RegExp(`${ACCOUNT_PATH}$`))
  arrive()
  await expect(heading(page)).toHaveText(ACCOUNT.name)
  await expectNoMove(page, ACCOUNT_PATH)
  // Now that it is, the way back moves.
  await back(page).click()
  await expectMove(page)
})

// ─── STU-995, AC18 ──────────────────────────────────────────────────────────────────────────────

test('opening interrupted', async ({ page }) => {
  await openAccounts(page)
  await holdRow(page)
  await pressRow(page, MEMBER.id)
  await expect(rowPicture(page)).toHaveCount(1)
  for (const [direction, leave, ms] of [
    ['closes', () => page.goBack(), 200],
    ['opens', () => page.goForward(), 120],
    ['closes', () => back(page).click(), 330],
  ] as const) {
    const midway = await seenAt(page, direction === 'closes' ? 'opens' : 'closes', ms)
    const from = await placesIn(rowPicture(page))
    await leave()
    await expect(direction === 'closes' ? row(page, MEMBER.id) : accountPage(page)).toBeVisible()
    const now = await seenAt(page, direction, 0)
    nearParts(await placesIn(rowPicture(page)), from, 'on from where it was')
    near(now.surface, midway.surface, 'the surface')
    expect(now.rest).toBeCloseTo(midway.rest, 2)
    expect(now.colour).toBe(midway.colour)
  }
  await at(page, OPEN_MS - 0.001)
  const arrived = await placesIn(rowPicture(page))
  await finishMoves(page)
  await settled(page)
  await expectSettled(page)
  nearParts(arrived, await placesIn(row(page, MEMBER.id)), 'at its end')
  await expect(page).toHaveURL(/\/accounts$/)
})

test('opening interrupted, ten quick presses', async ({ page }) => {
  await openAccounts(page)
  for (const gap of [0, 1, 3]) {
    // Five accounts opened and closed, with so many frames between two presses.
    await page.evaluate(
      async ({ ids, gap }) => {
        const frame = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))
        const find = async (selector: string): Promise<HTMLElement> => {
          for (;;) {
            const link = document.querySelector<HTMLElement>(selector)
            if (link) return link
            await frame()
          }
        }
        for (const id of ids) {
          for (const selector of [`[data-testid="account-detail-link-${id}"]`, '[data-testid="account-detail-back"]']) {
            (await find(selector)).click()
            for (let n = 0; n < gap; n += 1) await frame()
          }
        }
        (await find(`[data-testid="account-detail-link-${ids[0]}"]`)).click()
      },
      { ids: [LONG.id, MEMBER.id, LONG.id, 13, 12], gap },
    )
    await expect(heading(page)).toHaveText(LONG.name)
    expect(new URL(page.url()).pathname).toBe(`/accounts/${LONG.id}`)
    await settled(page)
    await expectSettled(page)
    await back(page).click()
    await expect(rowLink(page, LONG.id)).toBeFocused()
    await settled(page)
    await expectSettled(page)
  }
})

// ─── STU-995, AC19 ──────────────────────────────────────────────────────────────────────────────

test('direct link just appears', async ({ page }) => {
  await open(page, ACCOUNT_PATH)
  await back(page).click()
  await expectNoMove(page, '/accounts')
  // From Home.
  await navTab(page, 'Home').click()
  await expectNoMove(page, '/')
  await go(page, ACCOUNT_PATH)
  await expectNoMove(page, ACCOUNT_PATH)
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
  await openFromRow(page)
  await expectMove(page)
  await page.reload()
  await expectNoMove(page, ACCOUNT_PATH)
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
  expect(await drawnMoves(page), 'the record sees what moves').toEqual(expect.arrayContaining(['transition:translate 320ms', 'move 400ms', 'move 300ms', 'move 520ms']))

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
  expect(await drawnMoves(page), 'on again').toEqual(expect.arrayContaining(['transition:translate 320ms', 'move 400ms', 'move 300ms', 'move 520ms']))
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
      await say(['save: Saving…', 'reply', 'save: Save'])
      await page.clock.runFor(1_000)
      await closeForm(page)
      // One with no answer is kept in its toast, so closing it loses nothing.
      if (how === 'refused') await discard(page)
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

for (const cause of ['the switch', 'the device']) {
  test(`${cause === 'the switch' ? 'animations off' : 'reduced motion'}, on a sheet`, async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 740 })
    await recordMotion(page)
    if (cause === 'the switch') await page.addInitScript(() => localStorage.setItem('studiosc-animations', 'off'))
    else await page.emulateMedia({ reducedMotion: 'reduce' })
    const d = DIALOGS.find(({ name }) => name === 'transaction actions')!
    await d.ready(page)
    await moved(page)
    const nothing = async (what: string): Promise<void> => {
      await expect(page.locator('[data-form-picture]')).toHaveCount(0)
      expect(await drawnMoves(page), what).toEqual([])
    }
    let panel = await openCase(page, d)
    await nothing('opened')
    await panel.getByRole('button', { name: 'Close', exact: true }).click()
    await expect(panel).toHaveCount(0)
    await nothing('closed by its button')

    panel = await openCase(page, d)
    const topOf = (): Promise<number> => frameOf(panel).evaluate((el) => el.getBoundingClientRect().top)
    const dim = page.locator('.modal-backdrop')
    // The file that has the dragging comes after the page.
    await expect.poll(() => panel.evaluate((el) => el.closest<HTMLElement>('.min-h-full')!.style.getPropertyValue('--view'))).not.toBe('')
    const [top, dark] = [await topOf(), await dimOf(dim)]
    const y = (await holdOf(panel)).y
    for (const by of [129, 131]) {
      const finger = await pull(page, panel, by)
      // Down with the finger, up again and past the top, where it stays, and down once more.
      for (const [to, down] of [[by, by], [-120, 0], [by, by]]) {
        await finger.to({ y: y + to })
        await expect.poll(async () => Math.abs((await topOf()) - top - down), `the finger ${to}px down`).toBeLessThan(1)
        expect(await dimOf(dim)).toBeCloseTo(dark * (1 - down / (740 - top)), 2)
      }
      await finger.up()
      if (by === 131) await expect(panel).toHaveCount(0)
      else await expect.poll(topOf, 'it is back').toBe(top)
      await nothing(`let go at ${by}px`)
    }
    await expect(d.opener(page)).toBeFocused()
  })
}

// ─── AC4 ────────────────────────────────────────────────────────────────────────────────────────

/** Taps a link that moves a row, then another midway: whether it moved, and what is left of it on the last page's first frame. */
const cutShort = (page: Page, first: string, next: string): Promise<{ ran: boolean; left: number }> =>
  page.evaluate(
    async ({ first, next }) => {
      const frame = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))
      const tap = (href: string, within: string): void => {
        const link = [...document.querySelectorAll<HTMLElement>(`${within} a[href="${href}"]`)].find((a) => a.getClientRects().length > 0)
        if (!link) throw new Error(`no link to ${href}`)
        link.click()
      }
      const content = () => document.querySelector('[data-route-root] > *')
      const running = () => (document.querySelector('[data-account-move]')?.getAnimations({ subtree: true }) ?? []).filter((a) => a.playState === 'running' && Number(a.currentTime) > 0)
      tap(first, 'main')
      while (!running().length) await frame()
      // Slowed down, so that it cannot be over by itself before the next page is drawn.
      for (const move of running()) move.playbackRate = 0.01
      const from = content()
      const ran = running().length > 0
      tap(next, 'nav')
      while (content() === from || location.pathname !== next) await frame()
      return { ran, left: document.querySelectorAll('[data-account-move]').length }
    },
    { first, next },
  )

test('fast taps settle', async ({ page }) => {
  // The code of an account's page is here, so opening one moves.
  await open(page, ACCOUNT_PATH)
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

  // A row on its way is cleared away, opening or closing, before the next page is first drawn.
  await navTab(page, 'Accounts').click()
  await settled(page)
  expect(await cutShort(page, ACCOUNT_PATH, '/transactions')).toEqual({ ran: true, left: 0 })
  await expect(heading(page)).toHaveText('Activity')
  await expectSettled(page)
  await navTab(page, 'Accounts').click()
  await openFromRow(page)
  await settled(page)
  await expectSettled(page)
  expect(await cutShort(page, '/accounts', '/')).toEqual({ ran: true, left: 0 })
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
      return { rect: [left, top, width], above, moving: document.querySelectorAll('[data-account-move]').length }
    })
  const width = page.viewportSize()?.width ?? 0
  await navTab(page, 'Accounts').click()
  await page.getByRole('button', { name: 'Add account', exact: true }).click()
  await expect(page.locator('.modal-backdrop')).toBeVisible()
  // On a phone the dialog itself comes up, and nothing else moves.
  if (sideways(page)) await expectNoMove(page, '/accounts')
  else {
    await expectSettled(page)
    const sheet = { on: 'other', duration: 480 }
    expect((await moves(page)).moves).toEqual([sheet, sheet])
  }
  expect(await onTop()).toEqual({ rect: [0, 0, width], above: [], moving: 0 })
  await page.locator('.modal-backdrop').getByRole('button', { name: 'Cancel', exact: true }).click()

  // Opened while the row is on its way back: it gives way before the dialog is drawn.
  await openFromRow(page)
  await settled(page)
  await expectSettled(page)
  const drawn = await page.evaluate(async () => {
    const frame = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))
    const moving = () => document.querySelector('[data-account-move]')
    document.querySelector<HTMLElement>('[data-testid="account-detail-back"]')?.click()
    while (!moving()) await frame()
    ;[...document.querySelectorAll<HTMLElement>('main button')].find((b) => b.textContent?.trim() === 'Add account')?.click()
    while (!document.querySelector('.modal-backdrop')) await frame()
    return { moving: moving() !== null, left: document.querySelector('.modal-backdrop')?.getBoundingClientRect().left }
  })
  expect(drawn).toEqual({ moving: false, left: 0 })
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

  // A filter leaves focus where it was: on its field, and on Filters once the window is closed.
  await openTagFilter(page)
  await chooseTag(page, TAG.name)
  await settled(page)
  await expect(tagField(page)).toBeFocused()
  await closeTagFilter(page)
  await expect(tagFilters(page)).toBeFocused()
  await pickTag(page, null)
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
    // By its address: from its row it is there at once, as the list had it.
    await go(page, `/accounts/${id}`)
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
    // From its row, one that fails keeps what the list had.
    if (status === 500) await go(page, ACCOUNT_PATH)
    else await rowLink(page).click()
    await expect(page.locator('main').getByText(text, { exact: true })).toBeVisible()
    await expect(heading(page)).toHaveText(text)
    await expect(heading(page)).toBeFocused()
    expect(await heading(page).evaluate((el) => getComputedStyle(el).outlineColor), 'the message shows no ring').toBe('rgba(0, 0, 0, 0)')
  })
}
