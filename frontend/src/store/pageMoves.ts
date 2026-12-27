// How pages move: an account's row turns into its page and back (STU-972, STU-995), any other page is just there
// (STU-1004), and focus follows to the new page. Plain animations, never the browser's View Transitions.
import type { AnyRouter, ParsedLocation } from '@tanstack/react-router'
import { moveAccount, pictureOfPage, seenOnPage, seenOnRow } from '../components/account/accountMove'
import type { AccountMove, Seen } from '../components/account/accountMove'
import { mayMove } from '../utils/motion'
import { pageWasHeld } from './pageCode'
import { USER_INPUT } from './places'

const ROOT = '[data-route-root]'
/** Every dialog, sheet and backdrop: some have no dialog role. */
const OVERLAY = '[role="dialog"], [role="alertdialog"], .fixed.inset-0'
const FORM = `:is(${OVERLAY}) :is(form, input:not([type="file"]), [data-select], textarea)`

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
 * Focuses what `find` returns once it is there, and again if a refresh takes that away. It ends when the reader acts, or
 * when focus or a dialog has gone elsewhere.
 */
function focusWhenRendered(find: () => HTMLElement | null | undefined): () => void {
  let expected = document.activeElement
  let placed = false
  if (expected?.matches('input, textarea, [data-select]')) return nothing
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

/** An account that is about to open from its row, or to close back into it. */
interface Leaving {
  id: string
  from: Seen
  /** The page that closes. */
  left?: HTMLElement
}

/** Call after `keepPlaces`, so a page is back at its position before it moves. */
export function movePages(router: AnyRouter): void {
  /** The page on screen. */
  let shown: ParsedLocation | undefined
  let leaving: Leaving | undefined
  /** The account on its way, and its move. */
  let going: { id: string; move: AccountMove } | undefined
  let endFocus = nothing
  const overlaid = (): boolean => document.querySelector(OVERLAY) !== null

  /** What to move, from the page that is still on screen. */
  const leave = (from: ParsedLocation, to: ParsedLocation): Leaving | undefined => {
    if (!mayMove()) return undefined
    const opened = from.pathname === '/accounts' && to.state.viaRow ? accountOf(to.pathname) : undefined
    const row = opened === undefined ? undefined : rowOf(opened)
    if (opened !== undefined && row) return { id: opened, from: seenOnRow(row) }
    const closed = returnedTo(from, to)
    const root = document.querySelector(ROOT)
    return closed === undefined || !root ? undefined : { id: closed, from: seenOnPage(root), left: pictureOfPage(root) }
  }
  router.subscribe('onBeforeLoad', ({ toLocation }) => {
    leaving = shown && leave(shown, toLocation)
    // Pressed again midway: it goes on from what is on screen. Read here, before the next page takes its scroll position.
    if (leaving && going?.id === leaving.id) leaving.from = going.move.seen() ?? leaving.from
  })

  router.subscribe('onLoad', ({ toLocation: to }) => {
    const from = shown
    shown = to
    // The first page of a load, and a change within a page, move nothing.
    if (!from || from.pathname === to.pathname) return
    going?.move.end()
    going = undefined
    endFocus()
    const root = document.querySelector<HTMLElement>(ROOT)
    if (!root) return

    const returned = returnedTo(from, to)
    // A page that had to be waited for is just there: a move so long after the press would be late.
    if (leaving && !pageWasHeld() && !overlaid()) {
      const { id, from, left } = leaving
      const move = moveAccount({ from, find: () => (left ? rowOf(id) : root), root, left, over: overlaid })
      if (move) going = { id, move }
    }
    leaving = undefined
    endFocus = focusWhenRendered(() => {
      const link = returned === undefined ? null : rowOf(returned)?.querySelector<HTMLElement>(`a[href="/accounts/${returned}"]`)
      if (link) return link
      // The list has not arrived, so the row may still come.
      if (returned !== undefined && root.querySelector('[data-outline]')) return null
      return root.querySelector<HTMLElement>('h1')
    })
  })
}
