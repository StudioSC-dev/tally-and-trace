import { Link } from '@tanstack/react-router'
import { useId, useMemo } from 'react'
import { accountPickerGroups } from '@tally-trace/shared'
import type { PickerId, ScheduledRange } from '@tally-trace/shared'
import type { Account, Category, Transaction } from '../../store/api'
import { MAX_CATEGORY_NAMES } from '../../addresses/transactions'
import { AccountMultiSelect } from '../AccountMultiSelect'
import { Button, buttonClass } from '../Button'
import { Dialog } from '../Dialog'
import { DialogHead } from '../DialogHead'
import { CategoryPicker } from '../GroupedPicker'
import { Segment, SegmentedControl } from '../SegmentedControl'
import { TagFilter } from '../TagFilter'
import { useTopBar } from '../../hooks/useTopBar'
import { PeriodSwitch } from './ActivityToolbar'
import type { ActivityFilterState } from './useActivityFilters'

const TRANSACTION_TYPE_OPTIONS: { value: Transaction['transaction_type']; label: string }[] = [
  { value: 'credit', label: 'Income' },
  { value: 'debit', label: 'Expense' },
  { value: 'transfer', label: 'Transfer' },
]

interface Props {
  filters: ActivityFilterState
  accounts: Account[]
  categories: Category[]
  /** The Scheduled view's range as it is asked for. */
  scheduled: ScheduledRange
  recentAccountIds: PickerId[]
  recentCategoryIds: PickerId[]
  mainAccountId: number | undefined
  onClose: () => void
}

const HEADING = 'text-sm font-semibold text-body'

/** One tag to list by. It is here and nowhere else, so that it can move out of the window in one piece. */
function TagChoice({ value, onChange }: { value: number | undefined; onChange: (tag: number | undefined) => void }) {
  return (
    <div>
      <h3 className={HEADING}>Tag</h3>
      <div className="mt-2 flex flex-wrap items-center gap-3">
        <TagFilter value={value} onChange={onChange} />
        {value !== undefined && (
          <Link
            to="/tags/$tagId"
            params={{ tagId: String(value) }}
            className={buttonClass('quiet', 'min-h-8 px-2.5 py-1')}
            data-variant="quiet"
            data-testid="tag-view-summary"
          >
            View summary
          </Link>
        )}
      </div>
    </div>
  )
}

/**
 * The Filters window: every filter but the search, and on a phone Month or Year too. Each choice applies at once to the
 * list behind, so "Show results" only closes it.
 */
export function ActivityFilters({ filters, accounts, categories, scheduled, recentAccountIds, recentCategoryIds, mainAccountId, onClose }: Props) {
  const titleId = useId()
  const wide = useTopBar()
  const {
    isScheduled, selectedAccountIds, setSelectedAccountIds, selectedCategoryNames, setSelectedCategoryNames,
    filterUncategorized, setFilterUncategorized, enteredBy, setEnteredBy, selectedTypes, setSelectedTypes, toggleTypeFilter,
    selectedTag, setSelectedTag, scheduledFrom, setScheduledFrom, scheduledThrough, setScheduledThrough,
    period, isCustomRange, startDate, endDate, handleCustomStartDateChange, handleCustomEndDateChange,
    dateRangeSummary, hasActiveFilters, resetFilters,
  } = filters
  // The Accounts filter offers every account the caller can see.
  const filterAccountGroups = useMemo(() => accountPickerGroups(accounts), [accounts])
  // The category picker's recents (ids) as the names the filter works in.
  const recentCategoryNames = useMemo(() => {
    const names = new Map(categories.map((category) => [category.id, category.name]))
    return recentCategoryIds.flatMap((id) => {
      const name = typeof id === 'number' ? names.get(id) : undefined
      return name === undefined ? [] : [name]
    })
  }, [categories, recentCategoryIds])

  return (
    <Dialog values={null} onClose={onClose} closesOutside aria-labelledby={titleId} width="max-w-xl" className="dialog-fit flex flex-col" data-testid="transactions-filters">
      <DialogHead className="flex items-start justify-between gap-4 px-5 sm:px-6 md:pt-6" onClose={onClose} passedOver>
        <h2 id={titleId} className="text-lg font-semibold text-ink">Filters</h2>
      </DialogHead>
      <div className="px-5 pt-2 pb-4 sm:px-6">
        <div>
          <p className="text-sm font-medium text-body">Date range: {dateRangeSummary}</p>
          <p className="text-xs text-muted">
            {isScheduled
              ? scheduledFrom !== '' || scheduledThrough !== ''
                ? 'Custom range selected'
                : 'From tomorrow, through a year ahead'
              : isCustomRange
                ? 'Custom range selected'
                : period === 'year'
                  ? 'Automatically showing whole-year activity'
                  : 'Automatically showing whole-month activity'}
          </p>
        </div>
      </div>
      <div className="min-h-0 flex-1 space-y-6 overflow-y-auto overscroll-contain px-5 pt-1 pb-5 sm:px-6">
        {!isScheduled && !wide && (
          <div>
            <h3 className={HEADING}>Period</h3>
            <PeriodSwitch filters={filters} className="mt-2" />
          </div>
        )}
        <div>
          <h3 id="filter-accounts-heading" className={HEADING}>Accounts</h3>
          <div className="mt-2">
            <AccountMultiSelect
              groups={filterAccountGroups}
              value={selectedAccountIds}
              onChange={(ids) => setSelectedAccountIds(ids.filter((id): id is number => typeof id === 'number'))}
              recentIds={recentAccountIds}
              pinnedId={mainAccountId}
              dataField="filter_accounts"
              label="Accounts"
              labelledBy="filter-accounts-heading"
              emptyText="All accounts"
            />
          </div>
        </div>
        <div>
          <h3 className={HEADING}>Transaction types</h3>
          <div className="mt-2 flex flex-wrap gap-2" role="group" aria-label="Transaction types">
            <Segment
              selected={selectedTypes.length === 0}
              onClick={() => setSelectedTypes([])}
              className="px-3 py-1.5 text-sm"
              disabled={selectedTypes.length === 0}
            >
              All types
            </Segment>
            {TRANSACTION_TYPE_OPTIONS.map((option) => (
              <Segment
                key={option.value}
                selected={selectedTypes.includes(option.value)}
                onClick={() => toggleTypeFilter(option.value)}
                className="px-3 py-1.5 text-sm capitalize"
              >
                {option.label}
              </Segment>
            ))}
          </div>
        </div>
        <div>
          <h3 id="filter-categories-heading" className={HEADING}>Categories</h3>
          <div className="mt-2">
            <CategoryPicker
              mode="multi"
              byName
              categories={categories}
              value={selectedCategoryNames}
              onChange={(ids) => setSelectedCategoryNames(ids.filter((id): id is string => typeof id === 'string'))}
              maxSelected={MAX_CATEGORY_NAMES}
              recentIds={recentCategoryNames}
              dataField="filter_categories"
              labelledBy="filter-categories-heading"
              leading={[
                {
                  key: 'all',
                  label: 'All categories',
                  selected: selectedCategoryNames.length === 0 && !filterUncategorized,
                  onClick: () => {
                    setSelectedCategoryNames([])
                    setFilterUncategorized(false)
                  },
                  disabled: selectedCategoryNames.length === 0 && !filterUncategorized,
                },
                {
                  key: 'none',
                  label: 'No category',
                  selected: filterUncategorized,
                  onClick: () => setFilterUncategorized(!filterUncategorized),
                  italic: true,
                },
              ]}
            />
          </div>
          {selectedCategoryNames.length >= MAX_CATEGORY_NAMES && (
            <p className="mt-2 text-xs text-muted">
              You can filter by up to {MAX_CATEGORY_NAMES} categories at once.
            </p>
          )}
        </div>
        <div>
          <h3 className={HEADING}>Entered by</h3>
          <SegmentedControl
            className="mt-2 flex flex-wrap gap-2"
            aria-label="Entered by"
            options={[
              { value: 'everyone', label: 'Everyone' },
              { value: 'me', label: 'Only mine' },
            ]}
            value={enteredBy}
            onChange={setEnteredBy}
            segmentClassName="px-3 py-1.5 text-sm"
          />
          <p className="mt-2 text-xs text-muted">
            Only mine keeps the rows you own, including ones someone else recorded for you from your recurring entries.
          </p>
        </div>
        <TagChoice value={selectedTag} onChange={setSelectedTag} />
        {isScheduled ? (
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <div>
            <label className="label" htmlFor="scheduled-from">From</label>
            <input
              id="scheduled-from"
              type="date"
              data-testid="scheduled-from"
              value={scheduled.start}
              onChange={(e) => setScheduledFrom(e.target.value)}
              className="input-field focus-ring"
              min={scheduled.min}
              max={scheduled.end}
            />
          </div>
          <div>
            <label className="label" htmlFor="scheduled-through">Through</label>
            <input
              id="scheduled-through"
              type="date"
              data-testid="scheduled-through"
              value={scheduled.end}
              onChange={(e) => setScheduledThrough(e.target.value)}
              className="input-field focus-ring"
              min={scheduled.start}
              max={scheduled.max}
            />
          </div>
        </div>
        ) : (
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <div>
            <label className="label" htmlFor="transactions-custom-start">Custom start date</label>
            <input
              id="transactions-custom-start"
              type="date"
              value={startDate}
              onChange={(e) => handleCustomStartDateChange(e.target.value)}
              className="input-field focus-ring"
              max={endDate || undefined}
            />
          </div>
          <div>
            <label className="label" htmlFor="transactions-custom-end">Custom end date</label>
            <input
              id="transactions-custom-end"
              type="date"
              value={endDate}
              onChange={(e) => handleCustomEndDateChange(e.target.value)}
              className="input-field focus-ring"
              min={startDate || undefined}
            />
          </div>
        </div>
        )}
        {!isScheduled && isCustomRange && (
          <p className="text-xs text-muted">
            Month and year navigation snap back to whole months or years. Use reset to return to the current month view.
          </p>
        )}
      </div>
      <div className="flex shrink-0 flex-wrap justify-end gap-2 border-t border-line px-5 py-4 sm:px-6">
        {hasActiveFilters && (
          <Button variant="secondary" onClick={resetFilters}>
            Reset filters
          </Button>
        )}
        <Button variant="primary" onClick={onClose} data-testid="show-results">
          Show results
        </Button>
      </div>
    </Dialog>
  )
}
