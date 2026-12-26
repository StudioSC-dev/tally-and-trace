import { useCallback, useEffect, useState } from 'react'
import type { ReactNode } from 'react'
import { useDispatch } from 'react-redux'
import type { BudgetEntry } from '@tally-trace/shared'
import type { AppDispatch } from '../../store'
import { accountingApi, useGetCategoriesQuery } from '../../store/api'
import { LoadFailed } from '../Kept'
import type { DueItem } from './dueItem'

interface Props {
  item: DueItem
  entryId: number
  withEntry: NonNullable<DueItem['withEntry']>
  /** The details of the item as far as it is known, and what to say of the rest. */
  children: (item: DueItem, rest: ReactNode) => ReactNode
}

/**
 * Reads the recurring entry behind an item whose list doesn't have the entries (STU-997), once each time its details
 * open. Never an earlier opening's: what may be done to an entry is read off it. Until it is there, or when it fails,
 * the details show what the row knows.
 */
export function DueEntryRead({ item, entryId, withEntry, children }: Props) {
  const dispatch = useDispatch<AppDispatch>()
  const [read, setRead] = useState<{ entry?: BudgetEntry; failed: boolean; asking: boolean }>({ failed: false, asking: true })
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    let open = true
    void dispatch(accountingApi.endpoints.getBudgetEntry.initiate(entryId, { subscribe: false, forceRefetch: true })).then(({ data, isError }) => {
      if (open) setRead({ ...(data !== undefined && !isError ? { entry: data } : {}), failed: isError, asking: false })
    })
    return () => {
      open = false
    }
  }, [dispatch, entryId, attempt])

  const { entry } = read
  const categoryId = entry?.view === 'full' ? entry.category_id : null
  const categories = useGetCategoriesQuery({ is_active: true }, { skip: categoryId == null })
  const categoryOf = useCallback((id: number) => categories.data?.find((category) => category.id === id)?.name, [categories.data])
  const noCategories = categoryId != null && categories.data === undefined

  const failed = read.failed || (noCategories && categories.isError)
  const retry = () => {
    if (!read.failed) return void categories.refetch()
    setRead((last) => ({ ...last, asking: true }))
    setAttempt((n) => n + 1)
  }
  const rest = failed ? (
    <LoadFailed message="Couldn't load the rest" onRetry={retry} retrying={read.asking || categories.isFetching} stays testId="due-details-rest-failed" />
  ) : read.asking || noCategories ? (
    <p role="status" className="text-sm text-muted" data-testid="due-details-rest-loading">Loading the rest…</p>
  ) : null
  return children(entry === undefined ? item : withEntry(entry, categoryOf), rest)
}
