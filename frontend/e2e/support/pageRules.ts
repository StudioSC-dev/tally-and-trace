// STU-1003: the five rules of docs/interaction-principles.md ("The five rules, as checks") that the shared page test
// holds every listed page to. Each check returns plain problem lines, none for a good page.
import type { Locator, Page, Route } from '@playwright/test'
import { endMoves } from './add'
import { smallTargets } from './pageStates'

export interface DialogRule {
  name: string
  /** Goes to where it opens from. */
  open: (page: Page) => Promise<void>
  show: (page: Page) => Promise<void>
  /** Its panel, once shown. */
  panel: (page: Page) => Locator
  close: (page: Page) => Promise<void>
  /** Set for a form: its last field and its main button. */
  form?: { last: (page: Page) => Locator; main: (page: Page) => Locator }
  /** Set where it is a dialog or sheet on a touch screen only; with a mouse it is a picker list, which does not dim. */
  touchOnly?: boolean
}

export interface MenuRule {
  name: string
  button: (page: Page) => Locator
  /** Why it has more than five choices; the same words stand in the document. */
  reason?: string
  /** Set where a touch screen has another way to its choices. It must have no such button there. */
  mouseOnly?: boolean
}

export interface ActionRule {
  name: string
  method: string
  path: RegExp
  /** Goes to the action and returns what is pressed. */
  open: (page: Page) => Promise<Locator>
  /** Where picking, not pressing, runs it. */
  press?: (page: Page) => Promise<void>
  /** How many requests one press sends, when not one. With none there is nothing to wait for, so no sign of work. */
  sends?: number
  /** What must not move at all, approved moves included. */
  still?: (page: Page) => Locator
}

export interface RuleCase {
  name: string
  /** Opens the page, its data loaded. */
  open: (page: Page) => Promise<void>
  dialogs: readonly DialogRule[]
  menus: readonly MenuRule[]
  actions: readonly ActionRule[]
}

/** Something that moved: what, and for how long. */
export interface Motion {
  /** `transition:<property>`, `animation:<name>` or `move` (an `element.animate` call). */
  what: string
  ms: number
  /** The part it is on, of those that may move: a fill, a switch's knob and track, the account box and the page that comes with it, a button that says "Saved", a toast's check, a toast, the entry form, a phone's sheet, an icon that changes, Forecast's chart, a budget's card, a row that can be put in order or Home's list with the rest of its rows. */
  piece: 'fill' | 'knob' | 'track' | 'account' | 'button' | 'check' | 'toast' | 'form' | 'sheet' | 'icon' | 'chart' | 'card' | 'row' | 'list' | null
  /** Whether it is inside what the action says must stay still. */
  still: boolean
}

/** Records every animation and transition a page starts, from its first script. */
export async function recordMotion(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const seen: Motion[] = []
    ;(window as unknown as { motion: Motion[] }).motion = seen
    const parts: Record<NonNullable<Motion['piece']>, string> = {
      fill: '.seg-pill',
      // Before the account's page, which every page's parts are inside the root of.
      card: '[data-testid="budget-card"], [data-testid="budget-card"] [data-part]',
      list: '[data-testid="due-next-rows"], [data-testid="due-next-rest"]',
      knob: '.switch-track > *',
      track: '.switch-track',
      account: '[data-account-move] *, [data-route-root], [data-route-root] :is([data-part], [data-account-mark], [data-card-network])',
      // Before the form, which has two such buttons in it.
      button: '.button[data-saved]',
      check: '[data-saved-check]',
      toast: '[data-testid="save-toast"], [data-testid="toast"]',
      form: '.entry-overlay, .entry-overlay *, [data-form-picture], [data-form-picture] *',
      sheet: '.sheet-overlay, .sheet-frame',
      icon: '[data-icon-swap] > *',
      chart: '[data-testid="forecast-chart-drawing"]',
      row: '[data-row-id]',
    }
    const piece = (element: Element): Motion['piece'] => (Object.keys(parts) as (keyof typeof parts)[]).find((part) => element.matches(parts[part])) ?? null
    const still = (element: Element): boolean => element.closest('[data-still]') !== null
    const lasts = (animation: Animation | undefined): number => {
      const timing = animation?.effect?.getTiming()
      return timing ? Number(timing.duration) + (timing.delay ?? 0) : 0
    }
    document.addEventListener(
      'transitionrun',
      (event) => {
        const element = event.target as Element
        const running = element.getAnimations().find((a) => (a as CSSTransition).transitionProperty === event.propertyName)
        const style = getComputedStyle(element, event.pseudoElement || null)
        const names = style.transitionProperty.split(', ')
        const times = style.transitionDuration.split(', ')
        const at = Math.max(names.indexOf(event.propertyName), names.indexOf('all'), 0)
        seen.push({ what: `transition:${event.propertyName}`, ms: lasts(running) || parseFloat(times[at % times.length]) * 1000, piece: piece(element), still: still(element) })
      },
      true,
    )
    document.addEventListener(
      'animationstart',
      (event) => {
        const element = event.target as Element
        const style = getComputedStyle(element, event.pseudoElement || null)
        const at = Math.max(style.animationName.split(', ').indexOf(event.animationName), 0)
        const times = style.animationDuration.split(', ')
        seen.push({ what: `animation:${event.animationName}`, ms: parseFloat(times[at % times.length]) * 1000, piece: piece(element), still: still(element) })
      },
      true,
    )
    const animate = Element.prototype.animate
    Element.prototype.animate = function (...args) {
      const made = animate.apply(this, args)
      seen.push({ what: 'move', ms: lasts(made), piece: piece(this), still: still(this) })
      return made
    }
  })
}

/** `docs/design-system.md` "Motion": --dur-base, and how long each part may move by a script. */
const DUR_BASE = 160
const FILL = 320
const MOVES: Partial<Record<NonNullable<Motion['piece']>, readonly number[]>> = { account: [520], button: [480], check: [480], toast: [320], form: [400, 300], sheet: [480, 400, 640], icon: [360], chart: [400], card: [480], row: [360, 640], list: [480, 400] }
const COLOUR = /^transition:(color|background-color|border(-(top|right|bottom|left))?-color|outline-color|text-decoration-color|fill|stroke|opacity|--tw-gradient-(from|via|to))$/

/** Whether the document lets it move, for that long. */
function approved({ what, ms, piece }: Motion): boolean {
  if (COLOUR.test(what) || what === 'animation:fadeIn') return ms <= DUR_BASE
  if (piece === 'fill' && what === 'transition:translate') return ms === FILL
  if (what === 'move') return piece !== null && MOVES[piece]?.includes(ms) === true
  if (piece === 'fill' || piece === 'knob') return ms <= DUR_BASE
  // The line inside a switch that is on.
  if (piece === 'track' && what === 'transition:box-shadow') return ms <= DUR_BASE
  return what === 'animation:spin'
}

/** What has moved since the last call, of a page that `recordMotion` watches. */
export async function moved(page: Page): Promise<Motion[]> {
  // A moment of real time for what starts with the next paint: the page's own frames may be on a stopped clock.
  await page.waitForTimeout(60)
  return page.evaluate(() => (window as unknown as { motion: Motion[] }).motion.splice(0))
}

/** What has moved since the last call that is not on the list. */
async function unapproved(page: Page, name: string): Promise<string[]> {
  const seen = await moved(page)
  return [...new Set(seen.filter((m) => m.still || !approved(m)).map((m) => `${name}: ${m.what} runs ${Math.round(m.ms)}ms${m.still ? ' on what stays still' : ''}`))]
}

/** Whether a see-through dark fill covers the whole screen, behind or around what is open. */
const dimmed = (page: Page): Promise<boolean> =>
  page.evaluate(() => {
    const ctx = document.createElement('canvas').getContext('2d', { willReadFrequently: true })!
    return document.elementsFromPoint(2, 2).some((element) => {
      const box = element.getBoundingClientRect()
      if (box.left > 0 || box.top > 0 || box.right < window.innerWidth - 1 || box.bottom < window.innerHeight - 1) return false
      ctx.clearRect(0, 0, 1, 1)
      ctx.fillStyle = 'transparent'
      ctx.fillStyle = getComputedStyle(element).backgroundColor
      ctx.fillRect(0, 0, 1, 1)
      const [r, g, b, a] = ctx.getImageData(0, 0, 1, 1).data
      return a > 0 && a < 255 && (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255 < 0.35
    })
  })

const MENU_BUTTONS = '[aria-haspopup="true"], [aria-haspopup="menu"]'
const nameOf = (button: Element): string => (button.getAttribute('aria-label') ?? button.textContent ?? '').trim()

/**
 * Every dialog and menu, opened and closed: the page behind a dialog is dimmed (6), nothing unlisted moves (7), a
 * finger can hit everything and reach a form's main button (8), and no menu offers too much (9).
 */
export async function popUpProblems(page: Page, c: RuleCase, { touch, accepted }: { touch: boolean; accepted: string }): Promise<string[]> {
  const problems: string[] = []
  for (const dialog of c.dialogs) {
    if (dialog.touchOnly && !touch) continue
    await dialog.open(page)
    await unapproved(page, dialog.name)
    await dialog.show(page)
    await dialog.panel(page).waitFor()
    await page.evaluate(() => document.fonts.ready)
    problems.push(...(await unapproved(page, dialog.name)))
    // What it says of places is said of a window that has come up.
    await endMoves(page)
    if (!(await dimmed(page))) problems.push(`${dialog.name}: nothing dims the page behind it`)
    if (touch) {
      problems.push(...(await smallTargets(page)))
      if (dialog.form) {
        await dialog.form.last(page).evaluate((field) => field.scrollIntoView({ block: 'start', behavior: 'instant' }))
        const reached = await dialog.form.main(page).evaluate((button) => {
          const box = button.getBoundingClientRect()
          return box.top >= 0 && box.left >= 0 && box.bottom <= window.innerHeight && box.right <= window.innerWidth && button.contains(document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2))
        })
        if (!reached) problems.push(`${dialog.name}: its main button is off the screen with the last field at the top`)
        await unapproved(page, dialog.name)
      }
    }
    await dialog.close(page)
    await dialog.panel(page).waitFor({ state: 'hidden' })
    problems.push(...(await unapproved(page, dialog.name)))
  }

  await c.open(page)
  const menus = c.menus.filter((menu) => !(menu.mouseOnly && touch))
  for (const menu of menus) {
    await unapproved(page, menu.name)
    await menu.button(page).click()
    const items = page.getByRole('menuitem')
    await items.first().waitFor()
    problems.push(...(await unapproved(page, menu.name)))
    const count = await items.count()
    if (count > 5 && !(menu.reason && accepted.includes(menu.reason))) problems.push(`menu "${menu.name}" has ${count} choices and no reason`)
    if (touch) problems.push(...(await smallTargets(page)))
    await page.keyboard.press('Escape')
    await items.first().waitFor({ state: 'hidden' })
    problems.push(...(await unapproved(page, menu.name)))
  }
  const listed = await Promise.all(menus.map((menu) => menu.button(page).evaluate(nameOf)))
  const found = await page.locator(MENU_BUTTONS).evaluateAll((buttons) =>
    buttons.filter((b) => b.checkVisibility({ checkVisibilityCSS: true })).map((b) => (b.getAttribute('aria-label') ?? b.textContent ?? '').trim()),
  )
  problems.push(...found.filter((name) => !listed.includes(name)).map((name) => `menu button "${name}" is not on the list`))
  return [...new Set(problems)]
}

/** What says an action was taken: its button is pending, or a status has words it did not have. */
const signs = (page: Page): Promise<{ pending: number; said: string[] }> =>
  page.evaluate(() => ({
    pending: [...document.querySelectorAll('[aria-disabled="true"], [data-pending]')].filter((e) => e.matches('button, [role="button"]')).length,
    said: [...document.querySelectorAll('[role="status"]')].filter((e) => e.checkVisibility({ checkVisibilityCSS: true })).map((e) => (e.textContent ?? '').trim()).filter(Boolean),
  }))

/**
 * Every action with its reply held: within 400 ms something says it was taken (10), a second press sends nothing
 * (10), and nothing unlisted moves (7). The page's clock is Playwright's, so 400 ms is exactly that.
 */
export async function actionProblems(page: Page, c: RuleCase, now: Date): Promise<string[]> {
  const problems: string[] = []
  for (const [at, action] of c.actions.entries()) {
    // Each action has its own page, so one action's held reply and stopped clock stay with it.
    const own = await page.context().newPage()
    await own.setViewportSize(page.viewportSize()!)
    await recordMotion(own)
    await own.clock.install({ time: now })
    const button = await action.open(own)
    await button.waitFor()
    await action.still?.(own).evaluate((element) => element.setAttribute('data-still', ''))
    const sends = action.sends ?? 1
    let sent = 0
    const held: Route[] = []
    await own.route(
      (url) => action.path.test(url.pathname),
      (route) => {
        if (route.request().method() !== action.method) return route.fallback()
        sent += 1
        held.push(route)
        return undefined
      },
    )
    // The button's words may change while it works, so it is found by a mark from here on.
    await button.evaluate((element) => element.setAttribute('data-ruled', ''))
    const marked = own.locator('[data-ruled]')
    await own.clock.pauseAt(new Date(now.getTime() + 600_000 + at))
    await unapproved(own, action.name)
    const before = await signs(own)
    if (action.press) await action.press(own)
    else await button.click()
    await own.clock.runFor(400)
    const after = await signs(own)
    if (sends > 0 && after.pending <= before.pending && after.said.every((words) => before.said.includes(words))) problems.push(`${action.name}: nothing shows within 400 ms`)
    if (await marked.count()) {
      // A button that has gone or is switched off takes no press; `force` presses an `aria-disabled` one all the same.
      // It may go away after it was counted, as a dialog closes, so neither question waits for it without an end.
      if (await marked.isEnabled({ timeout: 1_000 }).catch(() => false) || (await marked.getAttribute('aria-disabled', { timeout: 1_000 }).catch(() => null)) === 'true') await marked.click({ force: true, timeout: 1_000 }).catch(() => undefined)
      if (await marked.count()) await marked.press('Enter', { timeout: 1_000 }).catch(() => undefined)
    }
    await own.clock.runFor(100)
    await own.evaluate(() => Promise.resolve())
    if (sent !== sends) problems.push(`${action.name}: sent ${sent} requests`)
    // The clock runs again for the frames the record waits on.
    await own.clock.resume()
    problems.push(...(await unapproved(own, action.name)))
    // Ended here, so no held request reaches a real server as the page closes.
    await Promise.all(held.map((route) => route.abort().catch(() => undefined)))
    await own.close()
  }
  return problems
}
