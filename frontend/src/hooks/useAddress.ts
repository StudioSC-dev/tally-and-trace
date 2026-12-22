import { useRouter } from '@tanstack/react-router'
import { useCallback, useMemo, useRef, useSyncExternalStore } from 'react'

const trimmed = (pathname: string): string => pathname.replace(/(.)\/+$/, '$1')

/**
 * A page's choices, held in its address (STU-971). Read from the history itself, which changes at once, so a text input
 * bound to a choice keeps its cursor. A change replaces the current entry; `keepScroll` marks one that moves to another
 * section's choices without going to it (`keepPlaces` otherwise restores that section's position).
 * `read` must be a stable function: the route's own `validateSearch`.
 */
export function useAddress<S extends object>(path: string, read: (raw: Record<string, unknown>) => S): [S, (patch: Partial<S>, state?: { keepScroll: true }) => void] {
  const router = useRouter()
  const subscribe = useCallback((changed: () => void) => router.history.subscribe(changed), [router])
  const current = useSyncExternalStore(subscribe, () =>
    trimmed(router.history.location.pathname) === path ? router.history.location.search : null,
  )
  // While the app is moving to another page, this one keeps its own choices.
  const held = useRef('')
  if (current !== null) held.current = current
  const search = held.current
  const values = useMemo(() => read(router.options.parseSearch(search)), [router, read, search])
  const write = useCallback(
    (patch: Partial<S>, state?: { keepScroll: true }) => {
      const { location } = router.history
      if (trimmed(location.pathname) !== path) return
      const next = { ...read(router.options.parseSearch(location.search)), ...patch }
      void router.navigate({ to: path, search: next as never, replace: true, resetScroll: false, state })
    },
    [router, path, read],
  )
  return [values, write]
}
