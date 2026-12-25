import { useEffect, useState } from 'react'
import type { ReactNode } from 'react'
import { Button } from '../Button'
import { Icon } from '../Icon'
import { SlowReload } from '../Loading'
import { SegmentedControl } from '../SegmentedControl'
import type { ActivityFilterState } from './useActivityFilters'

/**
 * Tailwind's `sm` query, as the layout's `sm:` classes read it. Below `sm` is its exact complement, never a max-width
 * query: at a fractional width the two can disagree with each other.
 */
const SM = '(min-width: 640px)'

/** Whether the viewport is below `sm` now, kept current: on a phone the period switch moves to the top row (STU-825, D9). */
function useBelowSm(): boolean {
  const [below, setBelow] = useState(() => typeof window.matchMedia === 'function' && !window.matchMedia(SM).matches)
  useEffect(() => {
    if (typeof window.matchMedia !== 'function') return
    const media = window.matchMedia(SM)
    const update = () => setBelow(!media.matches)
    update()
    media.addEventListener('change', update)
    return () => media.removeEventListener('change', update)
  }, [])
  return below
}

interface Props {
  filters: ActivityFilterState
  onView: (view: 'to_date' | 'scheduled') => void
  onBreakdown: () => void
  /** The list doesn't show what is asked for yet. */
  isUpdating: boolean
  /** Rows on screen are being read again. */
  isRefreshing: boolean
  showFilters: boolean
  onShowFilters: (show: boolean) => void
  /** The open filters. */
  children: ReactNode
}

/**
 * The list's controls (STU-687): the view switch, then one toolbar row of search, the Month | Year switch and its
 * period (STU-825), and Filters. On a phone the Month | Year switch sits in the view switch's row instead (D9). The
 * other filters open under it.
 */
export function ActivityToolbar({ filters, onView, onBreakdown, isUpdating, isRefreshing, showFilters, onShowFilters, children }: Props) {
  const {
    isScheduled, searchTerm, setSearchTerm, period, currentPeriodLabel, isAtLatestPeriod, handlePeriodStep, handlePeriodSwitch,
    selectedCategoryNames, setSelectedCategoryNames, toggleCategoryFilter, filterUncategorized, setFilterUncategorized,
    isDrilledUncategorized, enteredBy, setEnteredBy, hasPanelFilters, resetFilters,
  } = filters
  // One switch, placed by width (D9): in the top row below `sm`, where the toolbar has no room for it, and between the
  // search and the stepper from `sm` up.
  const periodSwitchInTopRow = useBelowSm()

  const periodSwitch = (
    <SegmentedControl
      strip
      // In the top row it sits beside the view switch, the Spending breakdown button kept at the row's end.
      className={`flex shrink-0 sm:p-1 ${periodSwitchInTopRow ? 'mr-auto' : ''}`}
      aria-label="Period"
      data-testid="transactions-period"
      options={[
        { value: 'month', label: 'Month', testId: 'period-month' },
        { value: 'year', label: 'Year', testId: 'period-year' },
      ]}
      value={period}
      onChange={handlePeriodSwitch}
      segmentClassName="px-1.5 py-1.5 text-sm focus-ring sm:px-3"
    />
  )

  return (
    <div className="card space-y-2 p-1.5 sm:p-2" data-testid="transactions-list-card">
      {/* Always mounted at a fixed height so showing it never moves the list. */}
      <p className="flex h-4 items-center gap-2 text-xs text-muted" role="status">
        {isUpdating && (
          <>
            <span className="loading-spinner !h-3 !w-3" aria-hidden="true"></span>
            Updating...
          </>
        )}
        <SlowReload active={!isScheduled && isRefreshing} reach="up" />
      </p>
      <div className="flex flex-col gap-2 lg:flex-row lg:items-center">
        <div className="flex items-center justify-between gap-2">
          <SegmentedControl
            className="flex items-center gap-2"
            aria-label="List view"
            options={[
              { value: 'to_date', label: 'To date', testId: 'view-to-date' },
              { value: 'scheduled', label: 'Scheduled', testId: 'view-scheduled' },
            ]}
            value={isScheduled ? 'scheduled' : 'to_date'}
            onChange={onView}
            segmentClassName="min-h-11 px-4 py-2 text-sm focus-ring"
          />
          {!isScheduled && periodSwitchInTopRow && periodSwitch}
          {!isScheduled && (
          <Button
            variant="secondary"
            onClick={() => onBreakdown()}
            data-onboarding="spending-breakdown"
            className="px-2.5"
          >
            <Icon name="spending-breakdown" />
            <span className="sr-only sm:not-sr-only">Spending breakdown</span>
          </Button>
          )}
        </div>
        <div className="flex min-w-0 flex-1 items-center gap-2" data-testid="transactions-toolbar">
          <label htmlFor="transactions-search" className="sr-only">Search transactions</label>
          <div className="relative min-w-0 flex-1" data-busy-passthrough-box>
            <div className="pointer-events-none absolute inset-y-0 left-0 flex items-center pl-3 text-muted">
              <Icon name="search" />
            </div>
            <input
              id="transactions-search"
              type="text"
              data-busy-passthrough
              data-testid="transactions-search"
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              className="input-field pl-10 focus-ring"
              placeholder="Search"
            />
          </div>
          {!isScheduled && (
          <>
          {!periodSwitchInTopRow && periodSwitch}
          <div className="flex shrink-0 items-center gap-1" data-testid="transactions-month">
            <Button
              variant="secondary"
              onClick={() => handlePeriodStep('prev')}
              className="px-2 py-1"
              aria-label={period === 'year' ? 'View previous year' : 'View previous month'}
            >
              <Icon name="caret-left" />
            </Button>
            <span className="whitespace-nowrap px-1 text-sm font-semibold text-ink">{currentPeriodLabel}</span>
            <Button
              variant="secondary"
              onClick={() => handlePeriodStep('next')}
              className="px-2 py-1"
              aria-label={period === 'year' ? 'View next year' : 'View next month'}
              disabled={isAtLatestPeriod}
            >
              <Icon name="caret-right" />
            </Button>
          </div>
          </>
          )}
          <Button
            variant="secondary"
            onClick={() => onShowFilters(!showFilters)}
            aria-expanded={showFilters}
            // The panel mounts only while it is open, so the button names it only then.
            aria-controls={showFilters ? 'transactions-filters' : undefined}
            className="shrink-0 px-2.5"
            data-testid="transactions-filters-toggle"
          >
            <Icon name="filter" />
            <span className="sr-only sm:not-sr-only">Filters</span>
          </Button>
        </div>
      </div>
      {(selectedCategoryNames.length > 0 || filterUncategorized || enteredBy === 'me' || (hasPanelFilters && !showFilters)) && (
        <div className="flex flex-wrap items-center gap-2 px-1 pb-1" aria-label="Active filters">
          {!isDrilledUncategorized && selectedCategoryNames.map((name) => (
            <Button
              variant="secondary"
              key={`category:${name}`}
              onClick={() => toggleCategoryFilter(name)}
              className="min-h-7 gap-1.5 px-3 py-0.5"
              aria-label={`Remove category filter ${name}`}
            >
              Category: {name}
              <Icon name="close" />
            </Button>
          ))}
          {filterUncategorized && (
            <Button
              variant="secondary"
              onClick={() => {
                setFilterUncategorized(false)
                if (isDrilledUncategorized) setSelectedCategoryNames([])
              }}
              className="min-h-7 gap-1.5 px-3 py-0.5"
              aria-label="Remove the No category filter"
            >
              No category
              <Icon name="close" />
            </Button>
          )}
          {enteredBy === 'me' && (
            <Button
              variant="secondary"
              onClick={() => setEnteredBy('everyone')}
              className="min-h-7 gap-1.5 px-3 py-0.5"
              aria-label="Remove the Only mine filter"
            >
              Only mine
              <Icon name="close" />
            </Button>
          )}
          {hasPanelFilters && !showFilters && (
            <Button variant="secondary" onClick={resetFilters}>
              Reset filters
            </Button>
          )}
        </div>
      )}
      {children}
    </div>
  )
}
