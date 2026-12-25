// How pages move: an account opens out of its row and closes back into it (STU-972), any other page is just there
// (STU-1004), and focus follows to the new page. Plain animations, never the browser's View Transitions.
import type { AnyRouter, ParsedLocation } from '@tanstack/react-router'
import { mayMove } from '../utils/motion'
import { USER_INPUT } from './places'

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
    /** On Plans: open the form for a new recurring entry, once. */
    addRecurring?: true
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

/**
 * Grows a plain box from an account's row to the page, or shrinks one back into it, and returns what ends that at once.
 * It ends by itself too, leaving no box behind.
 */
function moveBox(root: HTMLElement, row: DOMRect, opens: boolean): () => void {
  const timing = { duration: GROW_MS, easing: getComputedStyle(root).getPropertyValue('--ease').trim() || 'ease' }
  const running: Animation[] = []
  const sheet = document.createElement('div')
  const end = () => {
    watcher.disconnect()
    for (const animation of running) animation.cancel()
    sheet.remove()
  }
  // A move gives way to a dialog, before the dialog is painted.
  const watcher = new MutationObserver(() => {
    if (document.querySelector(OVERLAY)) end()
  })
  watcher.observe(document.body, { childList: true, subtree: true })
  if (opens) running.push(root.animate([{ opacity: 0 }, { opacity: 0, offset: 0.4 }, { opacity: 1 }], timing))
  // As wide as the page and as tall as the window, under the fixed bars; scaled down to the row at the other end.
  const area = (root.firstElementChild ?? root).getBoundingClientRect()
  const small = { transform: `translate(${row.left - area.left}px, ${row.top}px) scale(${row.width / area.width}, ${row.height / window.innerHeight})` }
  const large = { transform: 'none' }
  sheet.setAttribute('aria-hidden', 'true')
  sheet.dataset.pageBox = ''
  sheet.className = 'pointer-events-none fixed top-0 z-40 origin-top-left rounded border border-line bg-surface opacity-0'
  sheet.style.left = `${area.left}px`
  sheet.style.width = `${area.width}px`
  sheet.style.height = `${window.innerHeight}px`
  document.body.append(sheet)
  const [first, last] = opens ? [small, large] : [large, small]
  running.push(sheet.animate([{ ...first, opacity: 1 }, { opacity: 1, offset: 0.6 }, { ...last, opacity: 0 }], timing))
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
    if (!document.querySelector(OVERLAY) && mayMove()) {
      const row = returned === undefined ? undefined : rowOf(returned)
      if (opened) endMove = moveBox(root, opened, true)
      else if (row) endMove = moveBox(root, row.getBoundingClientRect(), false)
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
