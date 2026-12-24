// The comparison behind Home's two change lines (STU-994). It and the snapshot are two requests, and an entry can be
// saved between them, so a line shows only while both give the same figures.
import { useEffect, useRef } from 'react'
import { useStore } from 'react-redux'
import type { BalanceCurrencyRow, DashboardComparison } from '@tally-trace/shared'
import { accountingApi, useGetDashboardComparisonQuery } from '../store/api'
import type { RootState } from '../store'
import { viewKey } from '../store/visitCache'
import { sameCents } from '../utils/figureChange'
import { useKept } from './useKept'

/** Whether the reply's `headline` and the snapshot's `balances.by_currency` give the same figures. */
function agrees(headline: DashboardComparison['headline'], rows: readonly BalanceCurrencyRow[]): boolean {
  return (
    headline.length === rows.length &&
    rows.every((row) => {
      const other = headline.find((h) => h.currency === row.currency)
      return other !== undefined && sameCents(other.total, row.total) && sameCents(other.liquidity, row.liquidity)
    })
  )
}

/** The snapshot's read, as this needs to know it. */
interface SnapshotRead {
  /** The current snapshot's rows; `undefined` while there is none to judge by. */
  rows: readonly BalanceCurrencyRow[] | undefined
  isFetching: boolean
  args: { tag?: number }
  refetch: () => unknown
}

/**
 * The comparison, if it agrees with `shown` (the rows behind the figures on screen); else `undefined`. When the two
 * replies disagree and neither is being read, both are read once more. Only an ordinary refresh, which gives the
 * comparison a request of its own, allows that again.
 */
export function useHomeComparison(shown: readonly BalanceCurrencyRow[] | undefined, snapshot: SnapshotRead, skip: boolean): DashboardComparison | undefined {
  const query = useGetDashboardComparisonQuery(undefined, { skip, refetchOnMountOrArgChange: true })
  const reply = useKept(viewKey('dashboard/comparison'), query).data
  const store = useStore<RootState>()
  const used = useRef(false)
  /** The extra read's own request, which allows nothing further. */
  const extra = useRef<string | undefined>(undefined)
  const seen = useRef<string | undefined>(undefined)

  useEffect(() => {
    if (query.requestId !== seen.current) {
      seen.current = query.requestId
      if (query.requestId !== extra.current) used.current = false
    }
    const { rows } = snapshot
    if (used.current || !reply || !rows || agrees(reply.headline, rows)) return
    if (query.isFetching || snapshot.isFetching) return
    // On the first pass of a return the hooks still report the kept replies as settled, after the new requests have left.
    const state = store.getState()
    const reading = [accountingApi.endpoints.getDashboardComparison.select()(state), accountingApi.endpoints.getDashboardSnapshot.select(snapshot.args)(state)]
    if (reading.some((read) => read.status === 'pending')) return
    used.current = true
    snapshot.refetch()
    extra.current = query.refetch().requestId
  })

  return reply && shown && agrees(reply.headline, shown) ? reply : undefined
}
