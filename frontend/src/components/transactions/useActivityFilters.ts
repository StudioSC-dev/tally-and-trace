import { useCallback, useMemo, useRef } from 'react'
import { scheduledRange } from '@tally-trace/shared'
import type { ListRange } from '@tally-trace/shared'
import { useGetTagsQuery } from '../../store/api'
import type { Transaction } from '../../store/api'
import { MAX_CATEGORY_NAMES, readTransactions } from '../../addresses/transactions'
import type { TransactionsSearch } from '../../addresses/transactions'
import { useAddress } from '../../hooks/useAddress'
import { useKept } from '../../hooks/useKept'
import { viewKey } from '../../store/visitCache'
import { isLatestPeriod, periodRange, shownYear, stepPeriod, switchPeriod } from '../../utils/period'
import type { Period } from '../../utils/period'
import { formatDateInput, formatDateWithOrdinal, formatMonthYear, getMonthEnd, getMonthStart, parseDateInput } from './activityDates'

// Stable empties, so an unfiltered list's query arguments keep their identity between renders.
const NO_IDS: number[] = []
const NO_NAMES: string[] = []
const NO_TYPES: Transaction['transaction_type'][] = []

export type TransactionQuery = {
  account_ids?: number[]
  category_names?: string[]
  uncategorized?: boolean
  entered_by?: 'me'
  transaction_types?: string[]
  start_date?: string
  end_date?: string
  search?: string
  tag?: number
  limit?: number
  offset?: number
}

/** A list range as the API's date filters; an open end sends nothing. */
export const rangeParams = (range: ListRange): TransactionQuery => ({
  ...(range.start !== undefined ? { start_date: range.start } : {}),
  ...(range.end !== undefined ? { end_date: range.end } : {}),
})

export type EnteredBy = 'everyone' | 'me'

/** Every filter at its default: what Reset filters writes. The list view stays. */
const NO_FILTERS: Partial<TransactionsSearch> = {
  period: undefined,
  month: undefined,
  range: undefined,
  start: undefined,
  end: undefined,
  first: undefined,
  through: undefined,
  q: undefined,
  accounts: undefined,
  categories: undefined,
  uncategorized: undefined,
  by: undefined,
  types: undefined,
  tag: undefined,
}

/** What the filters need of the page: its accounts, to leave out one the address names that isn't there, and the day lists are decided on. */
interface Sources {
  accountsData: { items: { id: number }[]; total: number } | undefined
  partitionDay: string
}

/**
 * Activity's choices, read from its address: the view, the period or dates, the search and every filter, with what each
 * control does to them. The toolbar, the filters and the list all work from this.
 */
export function useActivityFilters({ accountsData, partitionDay }: Sources) {
  // Every choice is read from the address, so a reload, a link and Back show it again (STU-971).
  const [choices, choose] = useAddress('/transactions', readTransactions)
  const searchTerm = choices.q ?? ''
  const setSearchTerm = (q: string) => choose({ q: q === '' ? undefined : q })
  const selectedCategoryNames = choices.categories ?? NO_NAMES
  const setSelectedCategoryNames = (names: string[]) => choose({ categories: names.length > 0 ? names : undefined })
  const filterUncategorized = choices.uncategorized === true
  const setFilterUncategorized = (on: boolean) => choose({ uncategorized: on ? true : undefined })
  const enteredBy: EnteredBy = choices.by ?? 'everyone'
  const setEnteredBy = (by: EnteredBy) => choose({ by: by === 'me' ? by : undefined })
  const selectedTypes = choices.types ?? NO_TYPES
  const setSelectedTypes = (types: Transaction['transaction_type'][]) => choose({ types: types.length > 0 ? types : undefined })
  const selectedAccountIds = useMemo(() => {
    const ids = choices.accounts ?? NO_IDS
    // A list cut short of the total can't say an account is unknown.
    if (accountsData === undefined || accountsData.total > accountsData.items.length) return ids
    const offered = ids.filter((id) => accountsData.items.some((account) => account.id === id))
    return offered.length === ids.length ? ids : offered
  }, [choices.accounts, accountsData])
  const setSelectedAccountIds = (ids: number[]) => choose({ accounts: ids.length > 0 ? ids : undefined })
  // A tag the address names that does not exist is not a filter; the Filters panel, which holds the control, may be shut.
  // Read only when the address names a tag: with none, the page asks for tags when a control needs them, as before.
  const tagsView = useKept(viewKey('tags'), useGetTagsQuery(undefined, { skip: choices.tag === undefined }))
  const tagName = tagsView.data?.find((tag) => tag.id === choices.tag)?.name
  // Only an answer says that a tag doesn't exist: the list kept from an earlier visit doesn't have the tags made since.
  const unknownTag = tagsView.data !== undefined && tagName === undefined && !tagsView.retrying && !tagsView.failed
  const selectedTag = unknownTag ? undefined : choices.tag
  const setSelectedTag = (tag: number | undefined) => choose({ tag })
  const isScheduled = choices.view === 'scheduled'
  // The Scheduled view's own range: empty means the default (tomorrow, through a year ahead).
  const scheduledFrom = choices.first ?? ''
  const setScheduledFrom = (day: string) => choose({ first: day === '' ? undefined : day })
  const scheduledThrough = choices.through ?? ''
  const setScheduledThrough = (day: string) => choose({ through: day === '' ? undefined : day })
  const defaultMonthStartRef = useRef(getMonthStart(new Date()))
  const defaultMonthEndRef = useRef(getMonthEnd(defaultMonthStartRef.current))
  const todayMonthStart = useMemo(() => getMonthStart(new Date()), [])
  // Month or Year (STU-825): Month until chosen and after Reset filters. `currentMonth` anchors either.
  const period: Period = choices.period ?? 'month'
  const anchorMonth = choices.month
  const defaultAnchor = defaultMonthStartRef.current
  const currentMonth = useMemo(
    () => (anchorMonth === undefined ? defaultAnchor : parseDateInput(`${anchorMonth}-01`)),
    [anchorMonth, defaultAnchor],
  )
  const isCustomRange = choices.range === 'custom'
  const automatic = periodRange(period, currentMonth, todayMonthStart)
  const startDate = isCustomRange ? (choices.start ?? '') : formatDateInput(automatic.start)
  const endDate = isCustomRange ? (choices.end ?? '') : formatDateInput(automatic.end)
  const resetFilters = useCallback(() => {
    const freshStart = getMonthStart(new Date())
    defaultMonthStartRef.current = freshStart
    defaultMonthEndRef.current = getMonthEnd(freshStart)
    // Clearing filters also goes back to the Month, but it is not a move to that section.
    choose(NO_FILTERS, { keepScroll: true })
  }, [choose])

  const defaultMonthStartString = formatDateInput(defaultMonthStartRef.current)
  const defaultMonthEndString = formatDateInput(defaultMonthEndRef.current)

  // The spending breakdown's Uncategorized row sets both, which read as one "No category" chip.
  const isDrilledUncategorized =
    filterUncategorized && selectedCategoryNames.length === 1 && selectedCategoryNames[0] === 'Uncategorized'

  const hasActiveFilters = useMemo(
    () =>
      Boolean(
        searchTerm.trim() ||
          selectedAccountIds.length ||
          selectedCategoryNames.length ||
          filterUncategorized ||
          enteredBy !== 'everyone' ||
          selectedTypes.length ||
          selectedTag !== undefined ||
          (isScheduled
            ? scheduledFrom !== '' || scheduledThrough !== ''
            : isCustomRange || startDate !== defaultMonthStartString || endDate !== defaultMonthEndString)
      ),
    [
      searchTerm,
      selectedAccountIds,
      selectedCategoryNames,
      filterUncategorized,
      enteredBy,
      selectedTypes,
      selectedTag,
      isCustomRange,
      isScheduled,
      scheduledFrom,
      scheduledThrough,
      startDate,
      endDate,
      defaultMonthStartString,
      defaultMonthEndString,
    ]
  )

  // A filter set inside the Filters panel (the search and the month show in the toolbar itself): while one is on and the
  // panel is closed, the active-filter row under the toolbar offers Reset filters. The open panel has its own.
  const hasPanelFilters =
    selectedAccountIds.length > 0 ||
    selectedCategoryNames.length > 0 ||
    filterUncategorized ||
    enteredBy !== 'everyone' ||
    selectedTypes.length > 0 ||
    selectedTag !== undefined ||
    (isScheduled ? scheduledFrom !== '' || scheduledThrough !== '' : isCustomRange)

  const dateRangeSummary = useMemo(() => {
    if (isScheduled) {
      const scheduled = scheduledRange(partitionDay, scheduledFrom, scheduledThrough)
      return `${formatDateWithOrdinal(parseDateInput(scheduled.start))} to ${formatDateWithOrdinal(parseDateInput(scheduled.end))}`
    }
    if (!startDate && !endDate) {
      return 'All dates'
    }
    const startLabel = startDate ? formatDateWithOrdinal(parseDateInput(startDate)) : 'Beginning'
    const endLabel = endDate ? formatDateWithOrdinal(parseDateInput(endDate)) : 'Present'
    return `${startLabel} to ${endLabel}`
  }, [isScheduled, partitionDay, scheduledFrom, scheduledThrough, startDate, endDate])

  // The dialog reads the same dates; an open side is "Any date".
  const breakdownRangeLabel = useMemo(() => {
    const startLabel = startDate ? formatDateWithOrdinal(parseDateInput(startDate)) : 'Any date'
    const endLabel = endDate ? formatDateWithOrdinal(parseDateInput(endDate)) : 'Any date'
    return `${startLabel} to ${endLabel}`
  }, [startDate, endDate])

  const currentPeriodLabel = useMemo(
    () => (period === 'year' ? String(shownYear(currentMonth, todayMonthStart)) : formatMonthYear(currentMonth)),
    [period, currentMonth, todayMonthStart]
  )
  const isAtLatestPeriod = useMemo(
    () => isLatestPeriod(period, currentMonth, todayMonthStart),
    [period, currentMonth, todayMonthStart]
  )

  /** A step or a switch: back to whole months or years, anchored on `anchor`. */
  const showPeriod = (next: Period, anchor: Date) => {
    const month = formatDateInput(anchor).slice(0, 7)
    choose({
      period: next === 'year' ? next : undefined,
      month: month === formatDateInput(defaultMonthStartRef.current).slice(0, 7) ? undefined : month,
      range: undefined,
      start: undefined,
      end: undefined,
    })
  }

  const handlePeriodStep = (direction: 'prev' | 'next') => showPeriod(period, stepPeriod(period, currentMonth, direction, todayMonthStart))
  // Switching snaps back to the automatic range, as a step does: Year keeps the year shown, Month goes to the current
  // month in the current year and to January in an earlier one.
  const handlePeriodSwitch = (next: Period) => {
    if (next !== period) {
      showPeriod(next, switchPeriod(next, currentMonth, todayMonthStart))
    }
  }

  const toggleCategoryFilter = (name: string) => {
    if (selectedCategoryNames.includes(name)) {
      setSelectedCategoryNames(selectedCategoryNames.filter((value) => value !== name))
    } else if (selectedCategoryNames.length < MAX_CATEGORY_NAMES) {
      setSelectedCategoryNames([...selectedCategoryNames, name])
    }
  }

  const toggleTypeFilter = (value: Transaction['transaction_type']) => {
    setSelectedTypes(
      selectedTypes.includes(value) ? selectedTypes.filter((item) => item !== value) : [...selectedTypes, value]
    )
  }

  // A date typed here makes the range custom, keeping the other end as shown.
  const handleCustomStartDateChange = (value: string) => {
    const month = value ? value.slice(0, value.lastIndexOf('-')) : formatDateInput(currentMonth).slice(0, 7)
    choose({ range: 'custom', start: value || undefined, end: endDate || undefined, month })
  }

  const handleCustomEndDateChange = (value: string) => {
    choose({ range: 'custom', start: startDate || undefined, end: value || undefined })
  }

  return {
    choices, choose, isScheduled,
    searchTerm, setSearchTerm,
    selectedAccountIds, setSelectedAccountIds,
    selectedCategoryNames, setSelectedCategoryNames, toggleCategoryFilter,
    filterUncategorized, setFilterUncategorized, isDrilledUncategorized,
    enteredBy, setEnteredBy,
    selectedTypes, setSelectedTypes, toggleTypeFilter,
    selectedTag, tagName, setSelectedTag,
    scheduledFrom, setScheduledFrom, scheduledThrough, setScheduledThrough,
    period, currentPeriodLabel, isAtLatestPeriod, handlePeriodStep, handlePeriodSwitch,
    isCustomRange, startDate, endDate, handleCustomStartDateChange, handleCustomEndDateChange,
    dateRangeSummary, breakdownRangeLabel,
    hasActiveFilters, hasPanelFilters, resetFilters,
  }
}

export type ActivityFilterState = ReturnType<typeof useActivityFilters>
