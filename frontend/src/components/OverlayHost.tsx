import { createContext, useCallback, useContext, useMemo, useRef, useState } from 'react'

/**
 * Where a modal surface's own overlays go (STU-818): a popup portals into the host element of the surface it is
 * in, so an inert app root behind the surface never cuts it off; outside any host it portals into the body.
 */
export interface OverlayHostValue {
  /** The host element: an element inside the surface, after its content. Null until it mounts. */
  element: HTMLElement | null
  /** Suspends the surface's Tab trap while an overlay (a phone sheet) owns Tab. Returns the undo. */
  suspendTrap: () => () => void
}

export const OverlayHostContext = createContext<OverlayHostValue | null>(null)

/** The overlay host of the surface the caller is in, or null outside any. */
export function useOverlayHost(): OverlayHostValue | null {
  return useContext(OverlayHostContext)
}

/**
 * A modal surface's side of the host: `value` for `OverlayHostContext`, `hostRef` for the host element (a
 * `display: contents` div at the end of the surface, so it adds no box and no spacing), and `trapSuspended`, which
 * the surface's Tab trap reads before it acts.
 */
export function useOverlayHostSurface() {
  const [element, setElement] = useState<HTMLElement | null>(null)
  const suspensions = useRef(0)
  const value = useMemo<OverlayHostValue>(
    () => ({
      element,
      suspendTrap: () => {
        suspensions.current += 1
        let undone = false
        return () => {
          if (undone) return
          undone = true
          suspensions.current -= 1
        }
      },
    }),
    [element],
  )
  const trapSuspended = useCallback((): boolean => suspensions.current > 0, [])
  return { value, hostRef: setElement, trapSuspended }
}
