// How pages move (STU-972): tab pages slide by their order, an account opens out of its row and closes back into it, and
// focus follows to the new page. Plain animations on the one page in <main>, never the browser's View Transitions.
import type { AnyRouter, ParsedLocation } from '@tanstack/react-router'
import { TAB_PAGES, USER_INPUT } from './places'

const SLIDE_MS = 200
const SLIDE_PX = 28
const GROW_MS = 260
const ROOT = '[data-route-root]'
/** Every dialog, sheet and backdrop: some have no dialog role. */
const OVERLAY = '[role="dialog"], [role="alertdialog"], .fixed.inset-0'
const FORM = `:is(${OVERLAY}) :is(form, input:not([type="file"]), select, textarea)`

/** Whether a form is open over the page: opening another entry, or another page, would lose what is typed in it. */
export const formIsOpen = (): boolean => document.querySelector(FORM) !== null

declare module '@tanstack/react-router' {
  interface HistoryState {
    /** On an account: it was opened from its row on the Accounts page. On the Accounts page: the account's back link was used. */
    viaRow?: true
  }
}

const accountOf = (pathname: string): string | undefined => /^\/accounts\/(\d+)$/.exec(pathname)?.[1]

/** An account's row on the Accounts page, unless it is gone or in a closed section. */
function rowOf(id: string): HTMLElement | undefined {
  const row = document.querySelector<HTMLElement>(`${ROOT} [data-testid="account-card"][data-account-id="${id}"]`)
  return row && row.getClientRects().length > 0 ? row : undefined
}

/** The account whose row this change returns to: one opened from its row, left by Back or by its own back link. */
function returnedTo(from: ParsedLocation, to: ParsedLocation): string | undefined {
  if (to.pathname !== '/accounts' || !from.state.viaRow) return undefined
  return to.state.viaRow || to.state.__TSR_index < from.state.__TSR_index ? accountOf(from.pathname) : undefined
}

const nothing = (): void => undefined

/** Runs one move and returns what ends it at once. It ends by itself too, leaving no style and no box behind. */
function play(root: HTMLElement, duration: number, page: Keyframe[] | null, box?: { rect: DOMRect; opens: boolean }): () => void {
  const main = root.parentElement
  const timing = { duration, easing: getComputedStyle(root).getPropertyValue('--ease').trim() || 'ease' }
  const running: Animation[] = []
  let sheet: HTMLElement | undefined
  const end = () => {
    watcher.disconnect()
    for (const animation of running) animation.cancel()
    sheet?.remove()
    main?.style.removeProperty('overflow-x')
  }
  // A page being moved would misplace a dialog opened inside it, so the move gives way before the dialog is painted.
  const watcher = new MutationObserver(() => {
    if (root.querySelector(OVERLAY)) end()
  })
  watcher.observe(root, { childList: true, subtree: true })
  // The few pixels past the right edge must not make the document scroll sideways.
  main?.style.setProperty('overflow-x', 'clip')
  if (page) running.push(root.animate(page, timing))
  if (box) {
    // As wide as the page and as tall as the window, under the fixed bars; scaled down to the row at the other end.
    const area = (root.firstElementChild ?? root).getBoundingClientRect()
    const row = {
      transform: `translate(${box.rect.left - area.left}px, ${box.rect.top}px) scale(${box.rect.width / area.width}, ${box.rect.height / window.innerHeight})`,
    }
    const open = { transform: 'none' }
    sheet = document.createElement('div')
    sheet.setAttribute('aria-hidden', 'true')
    sheet.dataset.pageBox = ''
    sheet.className = 'pointer-events-none fixed top-0 z-40 origin-top-left rounded-md border border-line bg-surface opacity-0'
    sheet.style.left = `${area.left}px`
    sheet.style.width = `${area.width}px`
    sheet.style.height = `${window.innerHeight}px`
    document.body.append(sheet)
    const [first, last] = box.opens ? [row, open] : [open, row]
    running.push(sheet.animate([{ ...first, opacity: 1 }, { opacity: 1, offset: 0.6 }, { ...last, opacity: 0 }], timing))
  }
  running[0].onfinish = end
  return end
}

/**
 * Focuses what `find` returns once it is there, and again if a refresh takes that away. It ends when the reader acts, or
 * when focus or a dialog has gone elsewhere.
 */
function focusWhenRendered(find: () => HTMLElement | null | undefined): () => void {
  let expected = document.activeElement
  let placed = false
  if (expected?.matches('input, select, textarea')) return nothing
  const stop = () => {
    observer.disconnect()
    for (const type of USER_INPUT) window.removeEventListener(type, stop, true)
  }
  const attempt = () => {
    const active = document.activeElement
    if ((active && active !== expected && active !== document.body) || document.querySelector(OVERLAY)) return stop()
    if (placed && expected?.isConnected) return
    const target = find()
    if (!target) return
    placed = true
    expected = target
    target.focus({ preventScroll: true })
  }
  const observer = new MutationObserver(attempt)
  observer.observe(document.body, { childList: true, subtree: true })
  for (const type of USER_INPUT) window.addEventListener(type, stop, true)
  attempt()
  return stop
}

/** Call after `keepPlaces`, so a page is back at its position before it moves. */
export function movePages(router: AnyRouter): void {
  /** The page on screen. */
  let shown: ParsedLocation | undefined
  let opened: DOMRect | undefined
  let endMove = nothing
  let endFocus = nothing

  // The Accounts page is still on screen here.
  router.subscribe('onBeforeLoad', ({ toLocation }) => {
    const id = shown?.pathname === '/accounts' && toLocation.state.viaRow ? accountOf(toLocation.pathname) : undefined
    opened = id === undefined ? undefined : rowOf(id)?.getBoundingClientRect()
  })

  router.subscribe('onLoad', ({ toLocation: to }) => {
    const from = shown
    shown = to
    // The first page of a load, and a change within a page, move nothing.
    if (!from || from.pathname === to.pathname) return
    endMove()
    endFocus()
    const root = document.querySelector<HTMLElement>(ROOT)
    if (!root) return

    const returned = returnedTo(from, to)
    if (!document.querySelector(OVERLAY) && !window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      const [was, is] = [TAB_PAGES.indexOf(from.pathname), TAB_PAGES.indexOf(to.pathname)]
      const row = returned === undefined ? undefined : rowOf(returned)
      if (was >= 0 && is >= 0) {
        const start = is > was ? SLIDE_PX : -SLIDE_PX
        endMove = play(root, SLIDE_MS, [{ transform: `translateX(${start}px)` }, { transform: 'none' }])
      } else if (opened) {
        endMove = play(root, GROW_MS, [{ opacity: 0 }, { opacity: 0, offset: 0.4 }, { opacity: 1 }], { rect: opened, opens: true })
      } else if (row) {
        endMove = play(root, GROW_MS, null, { rect: row.getBoundingClientRect(), opens: false })
      }
    }
    endFocus = focusWhenRendered(() => {
      const link = returned === undefined ? null : rowOf(returned)?.querySelector<HTMLElement>(`a[href="/accounts/${returned}"]`)
      if (link) return link
      // The list has not arrived, so the row may still come.
      if (returned !== undefined && root.querySelector('[data-outline]')) return null
      return root.querySelector<HTMLElement>('h1')
    })
  })
}
