// A route's page as its own file (STU-985).
import { useEffect, useState, useSyncExternalStore } from 'react'
import type { ComponentType } from 'react'
import { useMatch, useRouterState } from '@tanstack/react-router'
import { useAuth } from '../contexts/AuthContext'
import { openPage, pageCode, turnedAway } from '../store/pageCode'
import type { Opening, Visitors } from '../store/pageCode'
import { PageAbsent } from './PageAbsent'

/** The `component` and `beforeLoad` of a route whose page is loaded by `load`. */
export function splitPage(load: () => Promise<ComponentType>, visitors?: Visitors) {
  const code = pageCode(load)
  function PageSlot() {
    const { page: Page, failure } = useSyncExternalStore(code.subscribe, code.snapshot)
    const routeId = useMatch({ strict: false, select: (match) => match.routeId })
    // On a direct visit the route is shown before its file is here, and the reader may choose another page meanwhile.
    // A page not yet drawn stays undrawn while the router is on its way elsewhere.
    const leaving = useRouterState({ select: (s) => s.pendingMatches?.every((match) => match.routeId !== routeId) ?? false })
    const [drawn, setDrawn] = useState(false)
    const { isAuthenticated, isLoading } = useAuth()
    if (Page && !drawn && !leaving) setDrawn(true)
    const away = !isLoading && turnedAway(visitors, isAuthenticated)
    if (Page && (drawn || !leaving)) return <Page />
    // The page's own code threw while it loaded: the same crash screen as when it throws while it renders, unless the
    // reader is not one the page is for, who is sent on first, or has chosen another page, which is left to arrive.
    if (failure && !failure.unreachable && !away && !leaving) throw failure.error
    return <PageAbsent failed={failure?.unreachable === true} away={away} visitors={visitors} />
  }
  return {
    component: PageSlot,
    open: (opening: Opening) => openPage(code, opening, visitors),
  }
}

/** A page no route opens, such as the one for an unknown address: its file is asked for once it is to be shown. */
export function splitOnShow(load: () => Promise<ComponentType>) {
  const code = pageCode(load)
  return function ShownSlot() {
    const { page: Page, failure } = useSyncExternalStore(code.subscribe, code.snapshot)
    useEffect(() => void code.ask(), [])
    if (Page) return <Page />
    if (failure && !failure.unreachable) throw failure.error
    return <PageAbsent failed={failure !== undefined} away={false} />
  }
}
