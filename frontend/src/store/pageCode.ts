// Each page's code is its own file, asked for when the page is about to be opened (STU-985). The route's `beforeLoad`
// holds the router until the file is here, so the page on screen stays and the change is reported done on the finished
// page. The router's own lazy routes are not used: they keep a failed import and never ask again. Where the reader is
// going, and whether the router is still on its way, is read from the router alone.
import { useEffect, useState } from 'react'
import { useRouterState } from '@tanstack/react-router'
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

/** Who a page is for. Anyone else is sent on without waiting for its code. */
export type Visitors = 'signedIn' | 'signedOut'

let signedIn = false
const sessionChanges = new Set<() => void>()

/** AuthContext says, each time it changes who is here. */
export function noteSignedIn(value: boolean): void {
  signedIn = value
  sessionChanges.forEach((changed) => changed())
}

export const turnedAway = (visitors: Visitors | undefined, isSignedIn: boolean): boolean =>
  visitors !== undefined && (visitors === 'signedIn') !== isSignedIn

/** `waiting`: the router is on its way to a page. `signed`: long enough to say so. `slow`: longer than PAGE_WAIT_MS. */
export type PageWait = 'none' | 'waiting' | 'signed' | 'slow'

/** How long a page change runs before it says it is under way (interaction rule 10: something within 400 ms). */
export const PAGE_SIGN_MS = 300

/** Reports each stage of a wait as it is reached. Returns what ends the wait. */
export function timePageWait(reached: (stage: 'signed' | 'slow') => void): () => void {
  const sign = setTimeout(() => reached('signed'), PAGE_SIGN_MS)
  const slow = setTimeout(() => reached('slow'), PAGE_WAIT_MS)
  return () => {
    clearTimeout(sign)
    clearTimeout(slow)
  }
}

export function usePageWait(): PageWait {
  // The first page of a load has nothing on screen to wait beside.
  const going = useRouterState({ select: (s) => s.isLoading && s.matches.length > 0 })
  const [stage, setStage] = useState<'waiting' | 'signed' | 'slow'>('waiting')
  useEffect(() => {
    if (!going) return
    const end = timePageWait(setStage)
    return () => {
      end()
      setStage('waiting')
    }
  }, [going])
  return going ? stage : 'none'
}

let router: AnyRouter | undefined
let held = false
/** Whether the last page the router was sent to had to be waited for. */
export const pageWasHeld = (): boolean => held

/** The pages the router has been sent to, by route. */
const opened = new Map<string, { code: PageCode<unknown>; visitors?: Visitors }>()

/** Call before the app renders. */
export function watchPages(watched: AnyRouter): void {
  router = watched
}

/** The page the router is on its way to, while its file is neither here nor refused. */
function missingPage(): { code: PageCode<unknown>; visitors?: Visitors } | undefined {
  for (const match of router?.state.pendingMatches ?? []) {
    const page = opened.get(match.routeId)
    if (!page || turnedAway(page.visitors, signedIn)) continue
    const { page: here, failure } = page.code.snapshot()
    if (here === undefined && !failure) return page
  }
  return undefined
}

/** `arriving`, or sooner: as soon as the session changes so that the reader would be turned away from the page. */
function whileAllowed(arriving: Promise<void>, visitors?: Visitors): Promise<void> {
  return new Promise((resolve) => {
    const done = () => {
      sessionChanges.delete(look)
      resolve()
    }
    const look = () => {
      if (turnedAway(visitors, signedIn)) done()
    }
    sessionChanges.add(look)
    void arriving.then(done)
  })
}

/**
 * A load another has overtaken still goes on, and puts the router's newest destination on screen. So it waits until
 * that page's file is here too. The yield lets that page's own load finish first.
 */
async function arrive(arriving: Promise<void>, overtaken: AbortSignal, visitors?: Visitors): Promise<void> {
  await whileAllowed(arriving, visitors)
  while (overtaken.aborted) {
    await new Promise((resolve) => setTimeout(resolve, 0))
    const next = missingPage()
    if (!next) return
    const asked = next.code.ask()
    if (asked) await whileAllowed(asked, next.visitors)
  }
}

export interface Opening {
  location: ParsedLocation
  routeId: string
  /** Aborted by the router when another load overtakes this one. */
  abortController: AbortController
}

/** For a route's `beforeLoad`: what the router waits for before it shows the page. */
export function openPage<T>(code: PageCode<T>, { location, routeId, abortController }: Opening, visitors?: Visitors): Promise<void> | undefined {
  // Hover, focus and touch: start on the file and hold nothing up.
  if (location !== router?.latestLocation) {
    void code.ask()
    return undefined
  }
  opened.set(routeId, { code, visitors })
  // The first page of a load has nothing to keep on screen: it is put up at once, to show its loading state in the
  // shell. A page this reader is about to be sent away from is not waited for either.
  const showNow = !router.state.matches.length || turnedAway(visitors, signedIn)
  if (!showNow) code.forget()
  const arriving = code.ask()
  held = !showNow && arriving !== undefined
  return showNow || !arriving ? undefined : arrive(arriving, abortController.signal, visitors)
}
