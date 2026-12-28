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

interface FooterProps {
  list: AllocationList
  /** How many of the rows read so far are this tab's. The list's pages hold both tabs' rows. */
  count: number
  /** What this tab's rows are. */
  noun: 'budget' | 'savings goal'
}

/** Under the rows: what asks for the next page once it is in sight, how that goes, and how many there are. */
export function AllocationsFooter({ list, count, noun }: FooterProps) {
  const many = `${noun}s`
  const counted = list.hasLoaded && count > 0 && !list.loadError && !list.loadMoreError
  return (
    <>
      <div ref={list.sentinelRef} className="h-3" />
      {list.hasLoaded && list.loadMoreError && !list.isFetchingMore && (
        <div className="flex items-center justify-center gap-3 pb-2" role="alert" data-testid="allocations-more-error">
          <p className="text-sm text-danger">Could not load more {many}.</p>
          <Button variant="secondary" data-testid="allocations-more-retry" onClick={() => list.loadMore()}>Retry</Button>
        </div>
      )}
      {list.hasLoaded && !list.loadMoreError && (list.isFetchingMore || list.hasMore) && (
        <p className="text-center text-xs text-muted pb-2">
          {list.isFetchingMore ? `Loading more ${many}...` : `Scroll for more ${many}`}
        </p>
      )}
      {counted && (
        <div className="flex justify-end px-4">
          {/* Until the last page is read, how many there are in all isn't known. */}
          <p className="text-xs text-muted" data-testid="allocations-count">
            Showing {list.hasMore ? count : `${count} of ${count}`} {count === 1 && !list.hasMore ? noun : many}
          </p>
        </div>
      )}
    </>
  )
}
