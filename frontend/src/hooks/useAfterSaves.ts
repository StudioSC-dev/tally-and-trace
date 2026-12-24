import { useEffect, useRef } from 'react'
import { useSelector } from 'react-redux'
import type { RootState } from '../store'
import { useLatestRef } from './useRequestGeneration'

/**
 * Runs `reload` each time the saves made in the background (STU-605) have all been answered: for a list a page holds
 * itself, which the tags those saves invalidate don't reach. `reload` is given the save's number, to ask under: a read
 * that was already out may have been answered before the save, and a request like it would join it.
 */
export function useAfterSaves(reload: (save: number) => void): void {
  const drainSeq = useSelector((state: RootState) => state.outbox.drainSeq)
  const seen = useRef(drainSeq)
  const latest = useLatestRef(reload)
  useEffect(() => {
    if (drainSeq === seen.current) return
    seen.current = drainSeq
    latest.current(drainSeq)
  }, [drainSeq, latest])
}
