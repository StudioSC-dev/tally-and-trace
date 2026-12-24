import { useCallback, useEffect, useRef } from 'react'
import { useSelector } from 'react-redux'
import type { RootState } from '../store'
import { useLatestRef } from './useRequestGeneration'

/**
 * Runs `reload` each time the saves made in the background (STU-605) have all been answered: for a list a page holds
 * itself, which the tags those saves invalidate don't reach. `reload` is given the save's number, for `usePageReads`.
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

/**
 * Runs a page's own reads of a list, each under a key that is not sent. A reload after a save can't join a read that was
 * out before it, which may have been answered without that save: it gets a new key, the save's number. With no read out
 * the key stays, so the reload shares the request the save's tags have just started.
 */
export function usePageReads(): <T>(read: (afterSave: number | undefined) => Promise<T>, save?: number) => Promise<T> {
  const out = useRef(0)
  const key = useRef<number | undefined>(undefined)
  return useCallback(async (read, save) => {
    if (save !== undefined && out.current > 0) key.current = save
    out.current += 1
    try {
      return await read(key.current)
    } finally {
      out.current -= 1
    }
  }, [])
}
