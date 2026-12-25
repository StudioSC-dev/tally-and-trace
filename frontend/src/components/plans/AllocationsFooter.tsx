import { Button } from '../Button'

/** The paged list both tabs read: every budget, and the savings goals that have no place in the order. */
export interface AllocationList {
  hasLoaded: boolean
  /** The last read from the start failed. */
  loadError: boolean
  isReloading: boolean
  reload: () => void
  shown: number
  total: number
  hasMore: boolean
  isFetchingMore: boolean
  /** The last read of a further page failed. */
  loadMoreError: boolean
  loadMore: () => void
  /** Goes on what, once in sight, asks for the next page. */
  sentinelRef: (node: HTMLDivElement | null) => void
}

/** Under the rows: what asks for the next page once it is in sight, how that goes, and how many there are. */
export function AllocationsFooter({ list }: { list: AllocationList }) {
  return (
    <>
      <div ref={list.sentinelRef} className="h-3" />
      {list.hasLoaded && list.loadMoreError && !list.isFetchingMore && (
        <div className="flex items-center justify-center gap-3 pb-2" role="alert" data-testid="allocations-more-error">
          <p className="text-sm text-danger">Could not load more envelopes.</p>
          <Button variant="secondary" data-testid="allocations-more-retry" onClick={() => list.loadMore()}>Retry</Button>
        </div>
      )}
      {list.hasLoaded && !list.loadMoreError && (list.isFetchingMore || list.hasMore) && (
        <p className="text-center text-xs text-muted pb-2">
          {list.isFetchingMore ? 'Loading more envelopes...' : 'Scroll for more envelopes'}
        </p>
      )}
      {!list.loadError && list.hasLoaded && !list.hasMore && list.total > 0 && (
        <p className="text-center text-xs text-muted pb-2">End of envelope list</p>
      )}
      {list.hasLoaded && (
        <div className="flex justify-end px-4">
          <p className="text-xs text-muted">
            Showing {list.shown} of {list.total} envelopes
          </p>
        </div>
      )}
    </>
  )
}
