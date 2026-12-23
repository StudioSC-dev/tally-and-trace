// Each page's code is its own file, asked for when the page is about to be opened (STU-985). The route's `beforeLoad`
// holds the router until the file is here, so the page on screen stays and the change is reported done on the finished
// page. The router's own lazy routes are not used: they keep a failed import and never ask again.
import { useSyncExternalStore } from 'react'
import type { AnyRouter, ParsedLocation } from '@tanstack/react-router'

/** How long the page on screen stays before the page area shows a loading state. */
export const PAGE_WAIT_MS = 1000

/** A file that was not served, or HTML served in its place, as Chrome, Firefox, Safari and Vite's preload word it. */
const UNREACHABLE = /dynamically imported module|module script|MIME type|preload CSS/i

export interface PageSnapshot<T> {
  page?: T
  /** The last ask failed. Unreachable: the file did not arrive. Otherwise the page's own code threw. */
  failure?: { error: unknown; unreachable: boolean }
}

export interface PageCode<T> {
  subscribe: (listener: () => void) => () => void
  snapshot: () => PageSnapshot<T>
  /** Asks for the file unless it is here (nothing to wait for) or on its way. Never rejects. */
  ask: () => Promise<void> | undefined
  /** Drops an earlier failure, so it is not shown while the file is asked for again. */
  forget: () => void
}

export function pageCode<T>(load: () => Promise<T>): PageCode<T> {
  let snapshot: PageSnapshot<T> = {}
  let asking: Promise<void> | undefined
  const listeners = new Set<() => void>()
  const set = (next: PageSnapshot<T>) => {
    snapshot = next
    listeners.forEach((listener) => listener())
  }
  return {
    subscribe: (listener) => {
      listeners.add(listener)
      return () => void listeners.delete(listener)
    },
    snapshot: () => snapshot,
    ask: () => {
      if (snapshot.page !== undefined) return undefined
      asking ??= load()
        .then(
          (page) => set({ page }),
          (error: unknown) => set({ failure: { error, unreachable: error instanceof Error && UNREACHABLE.test(error.message) } }),
        )
        .finally(() => {
          asking = undefined
        })
      return asking
    },
    forget: () => {
      if (snapshot.failure) set({})
    },
  }
}

/** `waiting`: a page is being opened and its file is not here. `slow`: for longer than PAGE_WAIT_MS. */
export type PageWait = 'none' | 'waiting' | 'slow'

let router: AnyRouter | undefined
/** Whether a page has been put on screen since the app started. */
let shown = false
/** Counts the pages opened, and holds the newest one's file. */
let turn = 0
let latest: Promise<void> | undefined
let wait: PageWait = 'none'
let timer: ReturnType<typeof setTimeout> | undefined
const waitListeners = new Set<() => void>()

function setWait(next: PageWait): void {
  clearTimeout(timer)
  if (next === 'waiting') timer = setTimeout(() => setWait('slow'), PAGE_WAIT_MS)
  wait = next
  waitListeners.forEach((listener) => listener())
}

const subscribeWait = (listener: () => void) => {
  waitListeners.add(listener)
  return () => void waitListeners.delete(listener)
}

export const usePageWait = (): PageWait => useSyncExternalStore(subscribeWait, () => wait)

/** Call before the app renders. */
export function watchPages(watched: AnyRouter): void {
  router = watched
  watched.subscribe('onLoad', () => {
    shown = true
  })
}

async function hold(mine: number, arriving: Promise<void>): Promise<void> {
  await arriving
  if (mine === turn) {
    setWait('none')
    return
  }
  // Overtaken. The router answers an earlier change by showing the newest one, so it waits for that one's file too,
  // and until the router has put it on screen.
  for (let seen = mine; seen !== turn; ) {
    seen = turn
    await latest
  }
  await new Promise((resolve) => setTimeout(resolve, 0))
}

/** For a route's `beforeLoad`: what the router waits for before it shows the page at `at`. */
export function openPage<T>(code: PageCode<T>, at: ParsedLocation): Promise<void> | undefined {
  // Hover, focus and touch: start on the file and hold nothing up.
  if (at !== router?.latestLocation) {
    void code.ask()
    return undefined
  }
  const mine = ++turn
  code.forget()
  latest = code.ask()
  // The first page of a load has nothing to keep on screen: it shows its loading state at once.
  if (!latest || !shown) {
    setWait('none')
    return undefined
  }
  setWait('waiting')
  return hold(mine, latest)
}
