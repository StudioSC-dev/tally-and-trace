// Where the reader was (STU-971): the scroll position of each history entry and of each page section, and the choices
// each navigation tab last had. Held in the visit's memory (`visitCache`), so a sign-out or an ended session drops it all and
// nothing is stored in the browser. The router's own scroll restoration is not used: it keeps positions in
// sessionStorage past a sign-out, by history entry only, and applies them before the content has rendered.
import type { AnyRouter, HistoryLocation, RouterHistory } from '@tanstack/react-router'
import { parseAllocationsTab } from '@tally-trace/shared'
import { currentSessionGeneration } from './baseQuery'
import { recall, remember, viewKey } from './visitCache'

/** How long a saved position is waited for once nothing is loading and the page is still shorter than it. */
const SETTLE_MS = 10_000
/** What counts as the reader acting. */
export const USER_INPUT = ['wheel', 'touchstart', 'pointerdown', 'keydown'] as const
/** The pages a navigation tab leads to, in the bar's order: pages slide by it (STU-972). */
export const TAB_PAGES: readonly string[] = ['/', '/accounts', '/transactions', '/allocations', '/forecast']

declare module '@tanstack/react-router' {
  interface HistoryState {
    /** Set by a navigation tab: arrive where that page was last left. */
    fromTab?: boolean
    /** Set by a change that scrolls to its own target, or that is a filter and not another section. */
    keepScroll?: boolean
  }
}

const entryKey = (location: HistoryLocation): string => viewKey('place/entry', location.state.__TSR_key ?? location.href)
const DEFAULT_SHARER = viewKey('place/default-sharer')

/** The Household shown when the address names none: it and the same one named are one section. */
export function noteDefaultSharer(sharerId: number): void {
  remember(DEFAULT_SHARER, sharerId)
}

/** Which section of its page an address shows. Each keeps its own position; filters and searches don't count. */
function sectionOf(pathname: string, choices: Record<string, unknown>): string {
  if (pathname === '/allocations') return parseAllocationsTab(choices.tab) ?? 'subscriptions'
  if (pathname === '/accounts/household') {
    const tab = ['transactions', 'upcoming', 'monthly'].find((id) => id === choices.tab) ?? 'dashboard'
    return `${String(choices.sharer ?? recall<number>(DEFAULT_SHARER))}/${tab}`
  }
  if (pathname === '/transactions') {
    if (choices.view === 'scheduled') return 'scheduled'
    return choices.period === 'year' ? 'year' : 'month'
  }
  return ''
}
const tabKey = (pathname: string): string => viewKey('place/tab', pathname)

/** The choices a navigation tab's page last had in this visit. */
export function lastChoices<T>(pathname: string): T {
  return (recall<Record<string, unknown>>(tabKey(pathname)) ?? {}) as T
}

/**
 * Scrolls to `top`, or as near as the page allows, again each time the content changes size until it has settled. A page
 * still loading is waited for however long it takes (a cold server is slow); the reader acting or leaving ends it.
 */
function scrollWhenRendered(top: number): () => void {
  const root = document.documentElement
  // Chrome holds the end of a short page in view as the page grows, which would look like the reader moving it.
  const anchor = root.style.overflowAnchor
  root.style.overflowAnchor = 'none'
  let done = false
  // Where this left the page last, to notice anything else moving it.
  let left: number | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  const stop = () => {
    // Once only: a later call would write over the next restore's own setting.
    if (done) return
    done = true
    observer.disconnect()
    mutations.disconnect()
    clearTimeout(timer)
    for (const type of USER_INPUT) window.removeEventListener(type, stop, true)
    root.style.overflowAnchor = anchor
  }
  const apply = () => {
    const limit = root.scrollHeight - window.innerHeight
    // Moved since, and not by the page getting shorter (a dragged scrollbar, say): leave it there.
    if (left !== undefined && left <= limit && Math.abs(window.scrollY - left) >= 1) return stop()
    window.scrollTo({ top, behavior: 'instant' })
    left = window.scrollY
    const busy = document.querySelector('[aria-busy="true"]') !== null
    if (Math.abs(left - top) < 1 && !busy) return stop()
    clearTimeout(timer)
    if (!busy) timer = setTimeout(stop, SETTLE_MS)
  }
  const observer = new ResizeObserver(apply)
  for (const type of USER_INPUT) window.addEventListener(type, stop, true)
  // A finished load need not change the size.
  const mutations = new MutationObserver(apply)
  observer.observe(document.body)
  mutations.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['aria-busy'] })
  apply()
  return stop
}

/**
 * Safari throws once a page changes its address too often, which a long search typed fast can do. The router would then
 * never write another address. Skipping that one change lets the next one write the whole address. Call before the
 * router is created, which holds on to the method it finds.
 */
export function tolerateAddressLimit(): void {
  const replace = window.history.replaceState.bind(window.history)
  window.history.replaceState = (...args: Parameters<History['replaceState']>) => {
    try {
      replace(...args)
    } catch (error) {
      if (!(error instanceof DOMException && error.name === 'SecurityError')) throw error
    }
  }
}

export function keepPlaces(router: AnyRouter): void {
  window.history.scrollRestoration = 'manual'
  const history: RouterHistory = router.history
  let here = history.location
  // The visit the page on screen belongs to: nothing of it is kept once that visit has ended.
  let visit = currentSessionGeneration()
  let target: number | undefined
  let cancel: () => void = () => undefined

  const viewOf = (location: HistoryLocation): string =>
    viewKey(`place/view:${location.pathname}`, sectionOf(location.pathname, router.options.parseSearch(location.search)))

  const keepChoices = () => {
    if (!TAB_PAGES.includes(here.pathname)) return
    const choices = { ...router.options.parseSearch(here.search) }
    // A link to one transaction is not a choice of the page.
    delete choices.edit
    delete choices.from
    remember(tabKey(here.pathname), choices, visit)
  }
  keepChoices()

  history.subscribe(({ location, action }) => {
    const samePage = location.pathname === here.pathname
    const view = viewOf(location)
    // Another page, or another section of this one.
    const switched = view !== viewOf(here)
    // Any other replace is a changed filter: the reader has not left.
    const left = action.type !== 'REPLACE' || switched || location.state.fromTab === true
    // While the router still waits for the last page opened (STU-985), another one is on screen: its position is not
    // this address's.
    if (left && !router.state.isLoading) {
      remember(entryKey(here), window.scrollY, visit)
      remember(viewOf(here), window.scrollY, visit)
    }
    if (switched) {
      // Ends a smooth scroll still running on the page being left, which would else carry on onto the next one.
      const step = window.scrollY > 0 ? -1 : 1
      window.scrollBy({ top: step, behavior: 'instant' })
      window.scrollBy({ top: -step, behavior: 'instant' })
    }
    const moved = location.href !== here.href
    here = location
    visit = currentSessionGeneration()
    keepChoices()
    if (action.type === 'REPLACE' && !switched) return
    cancel()
    if (action.type === 'BACK' || action.type === 'FORWARD' || action.type === 'GO') {
      target = recall<number>(entryKey(location)) ?? 0
    } else if (location.state.fromTab) {
      target = moved ? (recall<number>(view) ?? 0) : undefined
    } else if (location.state.keepScroll) {
      target = undefined
    } else if (samePage) {
      // A push within a section (the account pager) leaves the scroll to the control that made it.
      target = switched ? (recall<number>(view) ?? 0) : undefined
    } else {
      target = 0
    }
  })

  // `onLoad` comes as the new page is put on screen, before the page's own effects: the page left never jumps, and the row
  // a save message's View highlights is scrolled to after this. On a slow device `onResolved` can be a frame later, which
  // would show the page out of its place first and undo that scroll.
  router.subscribe('onLoad', () => {
    if (target === undefined) return
    cancel = scrollWhenRendered(target)
    target = undefined
  })
}
