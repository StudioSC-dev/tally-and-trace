// The balances behind Home's lead (STU-994). They are whole under every tag, so the lead shows the newest the visit has
// received, not the copy kept for whichever tag is chosen.
import type { DashboardSnapshot } from '@tally-trace/shared'
import { recall, remember, sentOrder, viewKey } from '../store/visitCache'
import type { Kept, KeptSource } from './useKept'

interface Newest {
  balances: DashboardSnapshot['balances']
  /** Where its request stands among all of them: a later one has read later data. */
  order: number
}

const KEY = viewKey('dashboard/balances')

/**
 * The newest balances: from the latest request answered, else (nothing received yet) the view's kept copy. `view` is
 * `useKept`'s reading of `query`; a refusal forgets what was held.
 */
export function useNewestBalances(query: KeptSource<DashboardSnapshot>, view: Kept<DashboardSnapshot>): DashboardSnapshot['balances'] | undefined {
  if (view.refused) {
    remember(KEY, undefined)
    return undefined
  }
  const { currentData, requestId } = query
  if (currentData !== undefined && currentData === view.data && query.isSuccess && !query.isFetching) {
    const order = sentOrder(requestId)
    if (order >= (recall<Newest>(KEY)?.order ?? 0)) remember<Newest>(KEY, { balances: currentData.balances, order })
  }
  return recall<Newest>(KEY)?.balances ?? view.data?.balances
}
