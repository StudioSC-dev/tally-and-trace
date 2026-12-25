import { Link } from '@tanstack/react-router'
import { useMemo } from 'react'
import { accountPickerGroups } from '@tally-trace/shared'
import type { PickerId, ScheduledRange } from '@tally-trace/shared'
import type { Account, Category, Transaction } from '../../store/api'
import { MAX_CATEGORY_NAMES } from '../../addresses/transactions'
import { AccountMultiSelect } from '../AccountMultiSelect'
import { Button, buttonClass } from '../Button'
import { CategoryPicker } from '../GroupedPicker'
import { Segment, SegmentedControl } from '../SegmentedControl'
import { TagFilter } from '../TagFilter'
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
}

/** Every filter but the search and the period. */
export function ActivityFilters({ filters, accounts, categories, scheduled, recentAccountIds, recentCategoryIds, mainAccountId }: Props) {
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
    <div id="transactions-filters" className="space-y-6 border-t border-line px-2 pb-2 pt-4 sm:px-4" data-testid="transactions-filters">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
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
        {hasActiveFilters && (
          <Button
            variant="secondary"
            onClick={resetFilters}
            className="self-start sm:self-auto"
          >
            Reset filters
          </Button>
        )}
      </div>
      <div>
        <h3 id="filter-accounts-heading" className="text-sm font-semibold text-body">Accounts</h3>
        <div className="mt-2 sm:max-w-md">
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
        <h3 className="text-sm font-semibold text-body">Transaction types</h3>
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
        <h3 id="filter-categories-heading" className="text-sm font-semibold text-body">Categories</h3>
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
        <h3 className="text-sm font-semibold text-body">Entered by</h3>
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
      <div>
        <h3 className="text-sm font-semibold text-body">Tag</h3>
        <div className="mt-2 flex flex-wrap items-center gap-3">
          <TagFilter value={selectedTag} onChange={setSelectedTag} />
          {selectedTag !== undefined && (
            <Link
              to="/tags/$tagId"
              params={{ tagId: String(selectedTag) }}
              className={buttonClass('quiet', 'min-h-8 px-2.5 py-1')}
              data-variant="quiet"
              data-testid="tag-view-summary"
            >
              View summary
            </Link>
          )}
        </div>
      </div>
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
  )
}
