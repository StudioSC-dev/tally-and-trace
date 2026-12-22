import { createContext, useContext, useEffect } from 'react'

/** The reads this showing of a page has already made. The page provides one set for as long as it is mounted. */
export const PageReads = createContext<Set<string> | null>(null)

/**
 * For `refetchOnMountOrArgChange` on a per-row read (STU-970): true the first time the page asks for `key`, so a return
 * to the page refreshes it, and false when the row is only remounted, for example after a filter's outline.
 */
export function useFirstRead(key: string): boolean {
  const reads = useContext(PageReads)
  const first = !reads?.has(key)
  useEffect(() => {
    reads?.add(key)
  }, [reads, key])
  return first
}
