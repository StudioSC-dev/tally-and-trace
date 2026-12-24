import { useEffect, useRef } from 'react'
import { useSelector } from 'react-redux'
import type { RootState } from '../store'
import { useLatestRef } from './useRequestGeneration'

/**
 * Runs `reload` each time the saves made in the background (STU-605) have all been answered: for a list a page holds
 * itself, which the tags those saves invalidate don't reach.
 */
export function useAfterSaves(reload: () => void): void {
  const drainSeq = useSelector((state: RootState) => state.outbox.drainSeq)
  const seen = useRef(drainSeq)
  const latest = useLatestRef(reload)
  useEffect(() => {
    if (drainSeq === seen.current) return
    seen.current = drainSeq
    latest.current()
  }, [drainSeq, latest])
}
