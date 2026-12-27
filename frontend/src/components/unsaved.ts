// Asking before what was changed in a window is lost (STU-998). Each window that holds something calls `useUnsaved`, and
// this file asks for all of them: on Close, Cancel and Escape, for another window in its place, for Back, Forward and a
// link, and for reloading. A window that holds nothing doesn't bring it, so Home's script doesn't have it.
import { useLayoutEffect, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { useRouter } from '@tanstack/react-router'
import type { RouterHistory } from '@tanstack/react-router'
import type { ConfirmRequest } from '@tally-trace/shared'
import { useConfirm } from '../hooks/useConfirm'
import type { AskConfirm } from '../hooks/useConfirm'
import { tellPage, watchReplies } from '../store/replies'
import { DOUBLE_PRESS_MS, PRESSES, awaitSecond, forgetPress } from './doublePress'
import { guardWindows, topDialog } from './openDialogs'
import { leaveWindows } from './windowMoves'

const QUESTION: ConfirmRequest = {
  title: 'Close without saving?',
  message: "What you changed here isn't saved.",
  cancelLabel: 'Keep editing',
  confirmLabel: 'Discard changes',
}

interface Options {
  /** What would be sent if it were saved now. A file by its name and size: written down, a file is empty. */
  values: unknown
  /** Closes the window. What the app itself calls, which never asks. */
  onClose: () => void
  /** Closes it for a move that was asked for, where `onClose` would make one of its own. */
  onLeave?: () => void
  /** What it starts from, for a part that opens in the window. Left out, that is what it held before the person's first change. */
  from?: unknown
  /** What was sent, while the window stays open for that: only what differs from it can be lost. */
  sent?: unknown
  /** Its own save is under way or done: what it held as that began can't be lost, only what is changed after it. */
  safe?: boolean
  /** Opened again after a refusal, so nothing else has it. */
  refused?: boolean
}

/** An amount as the number that would be sent, so that writing it another way is no change. Empty or not a number, it stays as typed. */
export const asFigure = (typed: string): string | number => (typed.trim() === '' || Number.isNaN(Number(typed)) ? typed : Number(typed))

/** Ids whose order means nothing, so that taking one out and choosing it again is no change. */
export const anyOrder = (ids: readonly number[] = []): number[] => [...ids].sort((a, b) => a - b)

/** What a window holds, as `Dialog` and the window's own buttons use it. */
export interface Unsaved {
  /** Close, Cancel, Escape, and a press outside. Asks first when something is unsaved. */
  close: () => void
  /** Does `then` in place of the window. Asks first when something is unsaved. */
  ask: (then: () => void) => void
  /** Starts again from what it holds next, or from `from`: after a save that leaves it open. */
  restart: (from?: unknown) => void
  /** `Dialog` calls this as it opens, and what it returns as it closes. */
  attach: (panel: HTMLElement) => () => void
}

interface Holding {
  confirm: AskConfirm
  history: RouterHistory | undefined
  isUnsaved: () => boolean
  /** A reply is about to be taken in. */
  onReply: () => void
  discard: () => void
  leave: () => void
  /** What had the focus last. */
  focused: () => HTMLElement | null
}

/** What a person does to a control. */
const USES = ['pointerdown', 'pointerup', 'click', 'keydown', 'keyup', 'input', 'change'] as const
/**
 * Where one begins. A reply that waits to be drawn is drawn then, and no later: at a `click` or an `input` the page has
 * the new tick or text before React knows of it, and a drawing would put the old one back. At the end of a press it
 * could take away what was pressed before that has acted.
 */
const BEGINS: ReadonlySet<string> = new Set<(typeof USES)[number]>(['pointerdown', 'keydown'])

/** The open windows that hold something, the last opened at the end. */
const holding: Holding[] = []
const unsaved = (): Holding[] => holding.filter((one) => one.isUnsaved())

/** The windows that the open question is about. */
const asking = new Set<Holding[]>()

/** Asks for `these`, then does `then`. One question at a time: while another is open, this is no answer to it. */
async function askFor(these: Holding[], then: () => void): Promise<boolean> {
  const asks = these[these.length - 1]
  const top = topDialog()
  // A press outside takes the focus away, and a toast's button has it. "Keep editing" gives it back to the window.
  if (top && !top.cancel && !top.panel.contains(document.activeElement)) {
    const last = asks.focused()
    if (last && top.panel.contains(last)) last.focus({ preventScroll: true })
    else top.focusInside()
  }
  awaitSecond()
  asking.add(these)
  const discards = await asks.confirm(QUESTION)
  asking.delete(these)
  awaitSecond()
  if (!discards) return false
  these.forEach((one) => one.discard())
  then()
  return true
}

/** Closes the windows with something unsaved once that is discarded, then does `then`, which goes elsewhere or opens something. */
async function leaveFor(then: () => void): Promise<boolean> {
  const these = unsaved()
  if (these.length > 0) {
    return askFor(these, () => {
      // They leave no picture on the page that comes.
      leaveWindows()
      flushSync(() => these.forEach((one) => one.leave()))
      then()
    })
  }
  then()
  return true
}

/** The place in the list of visited pages, which the router keeps with each. */
const placeOf = (state: unknown): number | undefined => {
  const place = typeof state === 'object' && state !== null && '__TSR_index' in state ? state.__TSR_index : undefined
  return typeof place === 'number' ? place : undefined
}

/** The router's own list of visited pages, with the page on the screen. */
let shown: RouterHistory | undefined
/** A move of the person's: how many pages from here it went. */
interface Move {
  to: number
}
let lastMove: Move = { to: 0 }
/** Until when another move is part of the last one, unless something is pressed. */
let sameUntil = 0
const onPress = (): void => {
  sameUntil = 0
}
/** The one that is being put back. */
let putBack: Move | null = null
/** Hears of the next move while one is being put back. */
let heard: () => void = () => undefined

/** How far the page on the screen is from where the browser is, in visited pages. */
const stepsBack = (): number => {
  const here = placeOf(shown?.location.state)
  const at = placeOf(window.history.state)
  return here === undefined || at === undefined ? 0 : here - at
}

/** The browser's own list of visited pages, where it has one (TypeScript doesn't know it). */
interface VisitedPages {
  currentEntry: { index: number } | null
  entries: () => { key: string }[]
  traverseTo: (key: string) => Record<'committed' | 'finished', Promise<unknown>>
}
/** For a browser without that list: how long the moves that were asked for may take to come, in ms. */
const MOVES_COME_MS = 100
/** How long one move back may take to land, in ms, and how many are made before it is left where it is. */
const LANDS_MS = 1000
const MOST_MOVES_BACK = 5
const inTime = <T>(landing: Promise<T>): Promise<T | undefined> => Promise.race([landing, new Promise<undefined>((late) => setTimeout(late, LANDS_MS))])

/**
 * One move back to the page on the screen, done once it has landed, another took its place or it is late. By its name
 * that page is the right one whatever moves came meanwhile. By a number of steps it is only once no other is on its way.
 */
async function moveBack(): Promise<void> {
  const { navigation } = window as Window & { navigation?: VisitedPages }
  const page = navigation?.entries()[(navigation.currentEntry?.index ?? NaN) + stepsBack()]
  if (navigation && page) {
    const { committed, finished } = navigation.traverseTo(page.key)
    const landed = await inTime(Promise.allSettled([committed, finished]))
    // Another took its place: that one is heard of first.
    if (landed?.[0].status === 'rejected') await new Promise((next) => setTimeout(next))
    return
  }
  await new Promise((next) => setTimeout(next, MOVES_COME_MS))
  const steps = stepsBack()
  if (steps === 0) return
  const landed = new Promise<void>((done) => (heard = done))
  window.history.go(steps)
  await inTime(landed)
}

/**
 * Back and Forward, which the browser has made by the time it tells. The router's own blocker puts a move back only
 * after the answer, and always by one step, so this one keeps the event from the router, goes back to where the page
 * is, and asks there. One move back is under way at a time, and the next starts from where that one landed. Moves in
 * quick succession are one, to the farthest page: they neither ask twice nor close the question that the first brought.
 */
function onMove(event: PopStateEvent): void {
  const steps = stepsBack()
  if (!putBack && (steps === 0 || unsaved().length === 0)) return
  event.stopImmediatePropagation()
  if (!putBack) {
    forgetPress()
    const isNew = performance.now() >= sameUntil
    const question = topDialog()?.cancel
    if (isNew) {
      question?.()
      lastMove = { to: 0 }
    }
    putBack = lastMove
    void returnAndAsk(putBack, isNew && question === undefined)
  }
  if (Math.abs(steps) > Math.abs(putBack.to)) putBack.to = -steps
  heard()
}
async function returnAndAsk(move: Move, asks: boolean): Promise<void> {
  try {
    for (let moves = 0; stepsBack() !== 0 && moves < MOST_MOVES_BACK; moves += 1) await moveBack()
  } finally {
    // Also when it never landed: the next Back is heard of as ever.
    putBack = null
    heard = () => undefined
  }
  if (stepsBack() !== 0) return
  sameUntil = performance.now() + DOUBLE_PRESS_MS
  if (asks) void leaveFor(() => window.history.go(move.to))
}

/** Links and View, which the router holds before the address changes, and reloading. In place while such a window is open. */
const guardMoves = (history: RouterHistory): (() => void) =>
  history.block({
    blockerFn: async ({ action, currentLocation, nextLocation }) => {
      if (action !== 'PUSH' && action !== 'REPLACE') return false
      if (action === 'REPLACE' && nextLocation.pathname === currentLocation.pathname) return false
      if (unsaved().length === 0) return false
      // A link in another question, which closes with it.
      if (topDialog()?.cancel) await new Promise((closed) => setTimeout(closed))
      return !(await leaveFor(() => undefined))
    },
    // Once signed out there is nothing to come back to.
    enableBeforeUnload: () => unsaved().length > 0 && localStorage.getItem('access_token') !== null,
  })

let release: (() => void) | undefined
function hold(one: Holding): () => void {
  if (holding.length === 0) {
    guardWindows((then) => void leaveFor(then), onMove)
    shown = one.history
    release = shown && guardMoves(shown)
    watchReplies(() => holding.forEach((other) => other.onReply()))
    // Kept after the last window has closed, for the second press on "Discard changes". There is only ever one of each.
    for (const press of PRESSES) window.addEventListener(press, onPress, { capture: true })
  }
  holding.push(one)
  return () => {
    holding.splice(holding.indexOf(one), 1)
    // It was saved under its question, which goes with it.
    if ([...asking].some((these) => these.includes(one))) topDialog()?.cancel?.()
    if (holding.length > 0) return
    release?.()
    watchReplies(null)
  }
}

/** `useUnsaved` without React. */
export function createUnsaved(latest: { readonly current: Options }, context: { readonly current: Pick<Holding, 'confirm' | 'history'> }): Unsaved {
  const now = () => JSON.stringify(latest.current.values)
  /** What it held before the person's first change. Null while that is what it holds. */
  let start: string | null = null
  /** What the last thing they did found, until it has been answered. */
  let before: string | null = null
  /** Whether what they did is drawn by the time no event is being handled. */
  let drawnAfter = false
  /** While its own save runs, what `start` was before that: it counts again after a refusal. */
  let sending: { start: string | null } | null = null
  let discarded = false
  let focused: HTMLElement | null = null

  /**
   * A change counts when it comes of something the person did in the window, so what a form starts with and what loads
   * later don't, nor does opening a list without choosing. Once its own save has begun, that is what it held then.
   */
  const settle = () => {
    if (before !== null && before !== now()) start ??= before
    before = null
    if (latest.current.safe && !sending) {
      sending = { start }
      start = null
    } else if (!latest.current.safe && sending) {
      start = sending.start ?? start
      sending = null
    }
    if (start === now()) start = null
  }
  const onUse = ({ type }: Event) => {
    settle()
    discarded = false
    // The store tells the page of a reply only with the next frame. One that is in already is no change of this press.
    if (BEGINS.has(type)) flushSync(tellPage)
    before = now()
    setTimeout(settle)
    // The browser sets `window.event` around each listener and the microtasks after it, in which React draws what the
    // listener changed. Where it isn't set there, as for an event that a script made, only the timer can tell.
    drawnAfter = false
    queueMicrotask(() => {
      drawnAfter = window.event !== undefined
    })
  }
  /**
   * What a reply brings is no change of the person's, so what they did is looked at before it. Not while that is still
   * being handled or drawn: then the timer's look is the one that counts.
   */
  const onReply = () => {
    if (before !== null && drawnAfter && window.event === undefined) settle()
  }
  const onFocus = (event: FocusEvent) => {
    if (event.target instanceof HTMLElement) focused = event.target
  }
  const isUnsaved = () => {
    const { from, sent, safe, refused } = latest.current
    if (discarded) return false
    if (sent !== undefined) return JSON.stringify(sent) !== now()
    settle()
    if (safe) return start !== null
    if (refused) return true
    if (from !== undefined) return JSON.stringify(from) !== now()
    return start !== null
  }
  const self: Holding = {
    get confirm() {
      return context.current.confirm
    },
    get history() {
      return context.current.history
    },
    isUnsaved,
    onReply,
    discard: () => {
      discarded = true
    },
    leave: () => (latest.current.onLeave ?? latest.current.onClose)(),
    focused: () => (focused?.isConnected ? focused : null),
  }
  const ask = (then: () => void) => {
    if (isUnsaved()) void askFor([self], then)
    else then()
  }
  const restart = (from?: unknown) => {
    start = from === undefined ? null : JSON.stringify(from)
    before = null
    if (sending) sending.start = null
    discarded = false
  }
  return {
    close: () => ask(() => latest.current.onClose()),
    ask,
    restart,
    attach: (panel) => {
      restart()
      focused = null
      for (const use of USES) panel.addEventListener(use, onUse, { capture: true })
      panel.addEventListener('focusin', onFocus)
      const letGo = hold(self)
      return () => {
        for (const use of USES) panel.removeEventListener(use, onUse, { capture: true })
        panel.removeEventListener('focusin', onFocus)
        letGo()
      }
    },
  }
}

/**
 * What a window holds that can be lost, for `Dialog`'s `values`. A window is unsaved when the person changed something
 * in it and it now holds something else than before that. Its Close and Cancel are `close`, a button that opens another
 * window in its place goes through `ask`, and what the app closes by itself is `onClose`, which never asks.
 */
export function useUnsaved(options: Options): Unsaved {
  const confirm = useConfirm()
  // None in a test that draws one window alone.
  const history = (useRouter({ warn: false }) as ReturnType<typeof useRouter> | undefined)?.history
  const latest = useRef(options)
  latest.current = options
  const context = useRef({ confirm, history })
  useLayoutEffect(() => {
    context.current = { confirm, history }
  })
  const [held] = useState(() => createUnsaved(latest, context))
  return held
}
