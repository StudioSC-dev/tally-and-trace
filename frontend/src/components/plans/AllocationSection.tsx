import type { ReactNode } from 'react'
import type { Allocation } from '../../store/api'
import { Button } from '../Button'
import { EmptyState } from '../EmptyState'
import { Outline } from '../Kept'

/** The paged list both tabs read: every budget, and the savings goals that have no place in the order. */
export interface AllocationList {
  hasLoaded: boolean
  /** The last read from the start failed. */
  loadError: boolean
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

interface AllocationSectionProps {
  /** The rows of this tab. */
  allocations: Allocation[]
  emptyMessage: string
  emptyAction: string
  list: AllocationList
  accountsSettled: boolean
  /** Left out for someone who can't add one. */
  onCreate: (() => void) | undefined
  renderCard: (allocation: Allocation) => ReactNode
}

export function AllocationSection({ allocations, emptyMessage, emptyAction, list, accountsSettled, onCreate, renderCard }: AllocationSectionProps) {
  return (
    <>
      <section className="space-y-3">
        {list.loadError && (
          <div className="card p-4 space-y-3" role="alert" data-testid="allocations-load-error">
            <p className="text-sm text-danger">Could not load allocations.</p>
            <Button
              variant="secondary"
              data-testid="allocations-retry"
              onClick={() => list.reload()}
            >
              Retry
            </Button>
          </div>
        )}
        {!list.hasLoaded ? (
          <Outline label="Loading allocations" testId="allocations-outline" />
        ) : allocations.length === 0 ? (
          list.loadError || !accountsSettled ? null : (
            <EmptyState
              message={emptyMessage}
              action={onCreate && { label: emptyAction, onClick: onCreate }}
            />
          )
        ) : (
          <div className="grid grid-cols-1 gap-3">{allocations.map(renderCard)}</div>
        )}
      </section>
      <div ref={list.sentinelRef} className="h-3" />
      {list.hasLoaded && list.loadMoreError && !list.isFetchingMore && (
        <div className="flex items-center justify-center gap-3 pb-2" role="alert" data-testid="allocations-more-error">
          <p className="text-sm text-danger">Could not load more envelopes.</p>
          <Button
            variant="secondary"
            data-testid="allocations-more-retry"
            onClick={() => list.loadMore()}
          >
            Retry
          </Button>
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
