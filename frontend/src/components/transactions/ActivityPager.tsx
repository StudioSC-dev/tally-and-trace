import { pageItems, pageWindow } from '@tally-trace/shared'
import { withSelection } from '../../utils/selection'
import { Button } from '../Button'
import { PAGE_SIZES } from './useActivityList'
import type { PageSize } from './useActivityList'

interface Props {
  total: number
  page: number
  pageSize: PageSize
  onPage: (page: number) => void
  onPageSize: (size: PageSize) => void
}

/** Activity's pages: the rows' numbers, the pages, and how many rows each has. */
export function ActivityPager({ total, page, pageSize, onPage, onPageSize }: Props) {
  const pageView = pageWindow(total, page, pageSize)
  return (
    <nav className="flex flex-col gap-3 px-1 sm:flex-row sm:items-center sm:justify-between" aria-label="Transactions pages" data-testid="transactions-pager">
      <p className="text-xs text-muted">
        {pageView.from}–{pageView.to} of {total}
      </p>
      <div className="flex flex-wrap items-center gap-2">
        <Button
          variant="secondary"
          onClick={() => onPage(pageView.page - 1)}
          disabled={pageView.page <= 1}
        >
          Previous
        </Button>
        {pageItems(pageView.pages, pageView.page).map((item, index) =>
          item === 0 ? (
            <span key={`gap-${index}`} className="px-1 text-muted" aria-hidden="true">…</span>
          ) : (
            <button
              type="button"
              key={item}
              onClick={() => onPage(item)}
              aria-current={item === pageView.page ? 'page' : undefined}
              className={withSelection(item === pageView.page, 'px-3 py-1.5 text-sm')}
            >
              {item}
            </button>
          )
        )}
        <Button
          variant="secondary"
          onClick={() => onPage(pageView.page + 1)}
          disabled={pageView.page >= pageView.pages}
        >
          Next
        </Button>
        <label className="flex items-center gap-2 text-xs text-muted">
          Per page
          <select
            value={pageSize}
            onChange={(event) => onPageSize(Number(event.target.value) as PageSize)}
            className="input-field focus-ring !w-auto !py-1"
          >
            {PAGE_SIZES.map((size) => (
              <option key={size} value={size}>{size}</option>
            ))}
          </select>
        </label>
      </div>
    </nav>
  )
}
