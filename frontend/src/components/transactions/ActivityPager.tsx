import { pageItems, pageWindow } from '@tally-trace/shared'
import { withSelection } from '../../utils/selection'
import { Button } from '../Button'
import { Select } from '../Select'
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
        <div className="flex items-center gap-2 text-xs text-muted">
          <Select
            label="Per page"
            labelClassName=""
            value={String(pageSize)}
            onChange={(picked) => onPageSize(Number(picked) as PageSize)}
            choices={PAGE_SIZES.map((size) => ({ value: String(size), label: String(size) }))}
            className="select-field focus-ring !h-auto !w-auto !gap-0 !py-0.5"
          />
        </div>
      </div>
    </nav>
  )
}
