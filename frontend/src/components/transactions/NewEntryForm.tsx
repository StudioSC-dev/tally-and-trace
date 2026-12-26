// The form for a new entry as the app's frame shows it (STU-990). Loaded by components/EntryForm.tsx, and by nothing else.
import { useLayoutEffect } from 'react'
import { useManilaDay } from '../../hooks/useManilaDay'
import { useOnLeave } from '../../hooks/useOnLeave'
import { useRecentPicks } from '../../hooks/useRecentPicks'
import { useLatestRef } from '../../hooks/useRequestGeneration'
import { useToday } from '../../hooks/useToday'
import { focusOpenDialog } from '../openDialogs'
import { TransactionFormModal } from './TransactionFormModal'
import { useRecentEntries } from './useRecentEntries'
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
    categoryName: null,
    projectedLabel: null,
    budgetEntry: undefined,
  }),
  onChanged: () => undefined,
} satisfies Partial<TransactionDialogsOptions>

interface NewEntryFormProps {
  /** Add was pressed and is to be answered now, until `onOpened`. A draft is asked for through the outbox. */
  opensNew: boolean
  /** The accounts and the categories are here. */
  ready: boolean
  onOpened: () => void
  returnFocus: () => HTMLElement | null | undefined
}

export function NewEntryForm({ opensNew, ready, onOpened, returnFocus }: NewEntryFormProps) {
  const partitionDay = useManilaDay()
  const today = useToday()
  const recentAccounts = useRecentPicks('account')
  const recentCategories = useRecentPicks('category')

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

  // Before the screen is drawn again, so nothing shows between this and the dialog that held its place.
  const { openNew } = dialogs
  const { shown: recent, open: openRecent } = useRecentEntries(dialogs.recentUsable)
  useLayoutEffect(() => {
    if (!opensNew) return
    openRecent()
    openNew()
    onOpened()
  }, [opensNew, openRecent, openNew, onOpened])

  return <TransactionFormModal dialogs={dialogs} recent={recent} returnFocus={returnFocus} />
}
