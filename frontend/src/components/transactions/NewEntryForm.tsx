// The Add transaction form as the app's frame shows it (STU-990). Loaded by components/EntryForm.tsx, and by nothing else.
import { useEffect } from 'react'
import { useGetAccountsQuery, useGetCategoriesQuery } from '../../store/api'
import { useManilaDay } from '../../hooks/useManilaDay'
import { useOnLeave } from '../../hooks/useOnLeave'
import { useRecentPicks } from '../../hooks/useRecentPicks'
import { useLatestRef } from '../../hooks/useRequestGeneration'
import { useToday } from '../../hooks/useToday'
import type { EntryFormRequest } from '../EntryForm'
import { focusOpenDialog, topDialog } from '../openDialogs'
import { TransactionFormModal } from './TransactionFormModal'
import { useTransactionDialogs } from './useTransactionDialogs'
import type { TransactionDialogsOptions } from './useTransactionDialogs'

/** What the dialogs ask of a page about its rows. No row is ever opened here. */
const NO_ROWS = {
  loanPaymentStatus: () => 'not_loan',
  lookUpDestination: () => undefined,
  resolvedDestinations: {},
  getTransactionMeta: () => ({
    amountLabel: '',
    amountClass: '',
    sourceLabel: '',
    destinationLabel: '',
    transferFeeLabel: null,
    budgetEntry: undefined,
  }),
  onChanged: () => undefined,
} satisfies Partial<TransactionDialogsOptions>

interface NewEntryFormProps {
  /** What to open with, until it is answered by `onOpened` (or, for a draft, by the outbox) or `onFailed`. */
  request: EntryFormRequest | null
  onOpened: () => void
  /** The accounts or the categories could not be read. */
  onFailed: () => void
}

export function NewEntryForm({ request, onOpened, onFailed }: NewEntryFormProps) {
  const partitionDay = useManilaDay()
  const today = useToday()
  const recentAccounts = useRecentPicks('account')
  const recentCategories = useRecentPicks('category')
  // The same reads as the form's own, so they are asked for once.
  const accounts = useGetAccountsQuery({ is_active: true, limit: 100, forSelector: true })
  const categories = useGetCategoriesQuery({ is_active: true })
  const ready = accounts.data !== undefined && categories.data !== undefined

  // Before the dialogs' own effects: a draft they reopen on the page arrived at is kept.
  useOnLeave(() => leave.current())
  const dialogs = useTransactionDialogs({
    ...NO_ROWS,
    partitionDay,
    today,
    recentAccounts,
    recentCategories,
    newEntries: true,
    formShown: ready,
    // Opened from a toast that is gone since, over a dialog of the page: that one has the focus again.
    onClose: focusOpenDialog,
  })
  const leave = useLatestRef(dialogs.closeForm)

  const reads = useLatestRef([accounts, categories])
  const failed = useLatestRef(onFailed)
  const waiting = request !== null && !ready
  useEffect(() => {
    if (!waiting) return
    let current = true
    // Joins a read on its way, and asks again for one that failed before.
    void Promise.all(reads.current.map((read) => (read.data === undefined ? read.refetch() : read))).then((answers) => {
      if (current && answers.some((answer) => answer.isError)) failed.current()
    })
    return () => {
      current = false
    }
  }, [waiting, reads, failed])

  const openNew = useLatestRef(dialogs.openNew)
  useEffect(() => {
    if (request !== 'new' || !ready) return
    // Whoever has opened something else meanwhile, this form included, is left to it.
    if (topDialog() === undefined) openNew.current()
    onOpened()
  }, [request, ready, openNew, onOpened])

  return <TransactionFormModal dialogs={dialogs} />
}
