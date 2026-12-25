// The forecast chart's file, asked for when the page opens (STU-991). It holds all of Recharts, so nothing else may
// import `BalanceChart` straight away: types only.
import { useCallback, useLayoutEffect, useSyncExternalStore } from 'react'
import { pageCode } from '../../store/pageCode'

const file = pageCode(() => import('./BalanceChart').then(({ BalanceChart }) => BalanceChart))

/** The chart once its file is here. `failed`: it could not be loaded, until `again` asks once more. */
export function useChartFile() {
  const { page: Chart, failure } = useSyncExternalStore(file.subscribe, file.snapshot)
  const again = useCallback(() => {
    file.forget()
    void file.ask()
  }, [])
  // An earlier visit's failure is not this one's.
  useLayoutEffect(again, [again])
  return { Chart, failed: failure !== undefined, again }
}
