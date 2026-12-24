import { useEffect, useRef } from 'react'
import { useRouterState } from '@tanstack/react-router'
import { useLatestRef } from './useRequestGeneration'

/** Runs `onLeave` when the reader sets out for another page. A change of filter or section on this one is not leaving. */
export function useOnLeave(onLeave: () => void): void {
  const pathname = useRouterState({ select: (s) => s.location.pathname })
  const shown = useRef(pathname)
  const latest = useLatestRef(onLeave)
  useEffect(() => {
    if (shown.current === pathname) return
    shown.current = pathname
    latest.current()
  }, [pathname, latest])
}
