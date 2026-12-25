// How the forecast chart arrives (STU-991): wiped in once for each visit to the page, when it first takes the place of
// the loading picture.
import { useCallback, useLayoutEffect, useRef } from 'react'
import { wipeIn } from '../../utils/motion'

/** What stands where the chart goes. `failed` offers Try again, `none` is a forecast without a chart. */
export type Standing = 'picture' | 'failed' | 'none' | 'chart'

/** What to call with the chart when it is drawn. Call the hook from the page, which lasts as long as the visit. */
export function useArrival(standing: Standing): (drawing: HTMLElement) => void {
  const visit = useRef({ pictured: false, over: false })
  useLayoutEffect(() => {
    if (standing === 'picture') visit.current.pictured = true
    else if (standing === 'failed') visit.current.pictured = false
    else if (standing === 'none') visit.current.over = true
  }, [standing])
  return useCallback((drawing) => {
    const { pictured, over } = visit.current
    visit.current.over = true
    if (pictured && !over) wipeIn(drawing)
  }, [])
}
