import { useRef } from 'react'
import type { RefObject } from 'react'
import { useTopBar } from '../../hooks/useTopBar'
import { Button } from '../Button'
import { Icon } from '../Icon'
import { SlowReload } from '../Loading'
import { PageHeader } from '../PageHeader'
import { SegmentedControl } from '../SegmentedControl'
import { TagChip } from '../tagFilterParts'
import type { ActivityFilterState } from './useActivityFilters'

interface HeaderProps {
  isScheduled: boolean
  onView: (view: 'to_date' | 'scheduled') => void
  onBreakdown: () => void
}

/** The title's line: which list is shown, and the breakdown of what it spent. */
export function ActivityHeader({ isScheduled, onView, onBreakdown }: HeaderProps) {
  return (
    <PageHeader title="Activity" stackOnPhone>
      <SegmentedControl
        strip
        className="flex space-x-1 p-1 max-sm:flex-1"
        aria-label="List view"
        options={[
          { value: 'to_date', label: 'To date', testId: 'view-to-date' },
          { value: 'scheduled', label: 'Scheduled', testId: 'view-scheduled' },
        ]}
        value={isScheduled ? 'scheduled' : 'to_date'}
        onChange={onView}
        segmentClassName="px-4 py-1.5 text-sm whitespace-nowrap max-sm:flex-1"
      />
      {/* Scheduled has nothing spent to break down. Its room is kept, so the switch stays under the pointer. */}
      <Button
        variant="secondary"
        onClick={onBreakdown}
        className={isScheduled ? 'invisible' : undefined}
        data-onboarding={isScheduled ? undefined : 'spending-breakdown'}
      >
        <Icon name="spending-breakdown" />
        Breakdown
      </Button>
    </PageHeader>
  )
}

/** Month or Year (STU-825): in the toolbar from 768 px, and in the Filters window on a phone. */
export function PeriodSwitch({ filters, className }: { filters: ActivityFilterState; className?: string }) {
  return (
    <SegmentedControl
      strip
      className={`flex space-x-1 p-1 ${className ?? ''}`}
      aria-label="Period"
      data-testid="transactions-period"
      options={[
        { value: 'month', label: 'Month', testId: 'period-month' },
        { value: 'year', label: 'Year', testId: 'period-year' },
      ]}
      value={filters.period}
      onChange={filters.handlePeriodSwitch}
      segmentClassName="px-3 py-1.5 text-sm max-md:flex-1"
    />
  )
}

/** The month or year shown, and the way to the ones beside it. */
function PeriodStepper({ filters: { period, currentPeriodLabel, isAtLatestPeriod, handlePeriodStep } }: { filters: ActivityFilterState }) {
  const year = period === 'year'
  return (
    <div className="flex shrink-0 items-center gap-1 max-md:flex-1" data-testid="transactions-month">
      <Button variant="secondary" onClick={() => handlePeriodStep('prev')} className="px-2 py-1" aria-label={year ? 'View previous year' : 'View previous month'}>
        <Icon name="caret-left" />
      </Button>
      {/* As wide as the longest month, so that the arrows stay where they are from one to the next. */}
      <span className="min-w-31 text-center text-sm font-semibold whitespace-nowrap text-ink max-md:flex-1">{currentPeriodLabel}</span>
      <Button variant="secondary" onClick={() => handlePeriodStep('next')} className="px-2 py-1" aria-label={year ? 'View next year' : 'View next month'} disabled={isAtLatestPeriod}>
        <Icon name="caret-right" />
      </Button>
    </div>
  )
}

/** The filters in force that the toolbar doesn't show by itself, each with the way to drop it. */
function ActiveFilters({ filters, toggle }: { filters: ActivityFilterState; toggle: RefObject<HTMLButtonElement | null> }) {
  const {
    choices, selectedCategoryNames, setSelectedCategoryNames, toggleCategoryFilter, filterUncategorized, setFilterUncategorized,
    isDrilledUncategorized, enteredBy, setEnteredBy, selectedTag, tagName, setSelectedTag, hasPanelFilters, resetFilters,
  } = filters
  // An account or tag of the address that turns out not to exist is no filter. Its row stays, empty: the reply that
  // tells must not move the list.
  const asked = hasPanelFilters || (choices.accounts?.length ?? 0) > 0 || choices.tag !== undefined
  if (!asked) return null
  const chips = [
    ...(isDrilledUncategorized ? [] : selectedCategoryNames.map((name) => ({ words: `Category: ${name}`, label: `Remove category filter ${name}`, drop: () => toggleCategoryFilter(name) }))),
    ...(filterUncategorized
      ? [{
          words: 'No category',
          label: 'Remove the No category filter',
          drop: () => {
            setFilterUncategorized(false)
            if (isDrilledUncategorized) setSelectedCategoryNames([])
          },
        }]
      : []),
    ...(enteredBy === 'me' ? [{ words: 'Only mine', label: 'Remove the Only mine filter', drop: () => setEnteredBy('everyone') }] : []),
  ]
  return (
    <div className="flex min-h-11 flex-wrap items-center gap-2" aria-label="Active filters">
      {chips.map((chip) => (
        <Button key={chip.label} variant="secondary" onClick={chip.drop} className="min-h-7 gap-1.5 px-3 py-0.5" aria-label={chip.label}>
          {chip.words}
          <Icon name="close" />
        </Button>
      ))}
      {selectedTag !== undefined && (
        <TagChip
          name={tagName}
          onRemove={() => {
            setSelectedTag(undefined)
            toggle.current?.focus()
          }}
        />
      )}
      {hasPanelFilters && (
        <Button variant="secondary" onClick={resetFilters}>
          Reset filters
        </Button>
      )}
    </div>
  )
}

interface Props {
  filters: ActivityFilterState
  /** The list doesn't show what is asked for yet. */
  isUpdating: boolean
  /** Rows on screen are being read again. */
  isRefreshing: boolean
  filtersOpen: boolean
  onOpenFilters: () => void
}

/**
 * The list's controls: search, Month or Year with its stepper, and Filters, on one line from 768 px. On a phone the
 * search has a line of its own, and Month or Year is in the Filters window.
 */
export function ActivityToolbar({ filters, isUpdating, isRefreshing, filtersOpen, onOpenFilters }: Props) {
  const { isScheduled, searchTerm, setSearchTerm } = filters
  const wide = useTopBar()
  const toggle = useRef<HTMLButtonElement>(null)
  return (
    <div className="relative space-y-2" data-testid="transactions-list-card">
      {/* In the gap above the toolbar, so that it takes no room and showing it moves nothing. */}
      <p className="absolute bottom-full left-0 mb-1.5 flex h-4 items-center gap-2 text-xs text-muted" role="status">
        {isUpdating && (
          <>
            <span className="loading-spinner !h-3 !w-3" aria-hidden="true"></span>
            Updating...
          </>
        )}
        <SlowReload active={!isScheduled && isRefreshing} reach="up" />
      </p>
      <div className="flex flex-wrap items-center gap-2 md:gap-3" data-testid="transactions-toolbar">
        <label htmlFor="transactions-search" className="sr-only">Search transactions</label>
        <div className={`relative min-w-0 flex-1 ${isScheduled ? '' : 'max-md:basis-full'}`} data-busy-passthrough-box>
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
        {!isScheduled && wide && <PeriodSwitch filters={filters} className="shrink-0" />}
        {!isScheduled && <PeriodStepper filters={filters} />}
        <Button ref={toggle} variant="secondary" onClick={onOpenFilters} aria-haspopup="dialog" aria-expanded={filtersOpen} className="shrink-0" data-testid="transactions-filters-toggle">
          <Icon name="filter" />
          Filters
        </Button>
      </div>
      <ActiveFilters filters={filters} toggle={toggle} />
    </div>
  )
}
