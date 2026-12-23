// A route's page as its own file (STU-985).
import { useSyncExternalStore } from 'react'
import type { ComponentType } from 'react'
import type { ParsedLocation } from '@tanstack/react-router'
import { openPage, pageCode } from '../store/pageCode'
import { PageAbsent } from './PageAbsent'
import type { Visitors } from './PageAbsent'

/** The `component` and `beforeLoad` of a route whose page is loaded by `load`. */
export function splitPage(load: () => Promise<ComponentType>, visitors?: Visitors) {
  const code = pageCode(load)
  function PageSlot() {
    const { page: Page, failure } = useSyncExternalStore(code.subscribe, code.snapshot)
    if (Page) return <Page />
    // The page's own code threw while it loaded: the same crash screen as when it throws while it renders.
    if (failure && !failure.unreachable) throw failure.error
    return <PageAbsent failed={failure !== undefined} visitors={visitors} />
  }
  return {
    component: PageSlot,
    open: ({ location }: { location: ParsedLocation }) => openPage(code, location),
  }
}
