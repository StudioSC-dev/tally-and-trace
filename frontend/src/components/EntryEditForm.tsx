import { isDetailed } from '@tally-trace/shared'
import type { BudgetEntry } from '@tally-trace/shared'
import { useGetAccountsQuery, useGetAllocationsQuery, useGetBudgetEntryQuery, useGetCategoriesQuery } from '../store/api'
import { apiErrorMessage } from '../utils/apiError'
import { Button } from './Button'
import { Dialog } from './Dialog'
import { DialogHead } from './DialogHead'
import { RecurringEntryFormModal } from './RecurringEntryFormModal'

interface Props {
  entryId: number
  /** The entry as just read, for a place that has it: it isn't read again. */
  read?: BudgetEntry
  /** Where it was opened: what its window is called until the form is there, and the way back. */
  from?: { title: string; back: string; testId: string }
  onBack: () => void
  onDeleted: () => void
}

const REVIEW = { title: 'Edit installment', back: 'Back to the review', testId: 'installment-review-edit' }

/**
 * The entry's edit form on a page that has neither the entry nor the lists it chooses from. Opened from the review
 * ("Move the next date instead"), moving the next date counts the skipped months as paid outside the app and keeps the
 * final month (the B1 rule). Saving or cancelling goes back to the review, which refetches.
 */
export function EntryEditForm({ entryId, read, from = REVIEW, onBack, onDeleted }: Props) {
  const entryQuery = useGetBudgetEntryQuery(entryId, { refetchOnMountOrArgChange: true, skip: read !== undefined })
  const { data: accountsData, error: accountsError } = useGetAccountsQuery({ is_active: true, limit: 1000 })
  const { data: categoriesData, error: categoriesError } = useGetCategoriesQuery({ is_active: true })
  const { data: envelopesData, error: envelopesError } = useGetAllocationsQuery({ allocation_type: 'budget', limit: 1000 })
  const entry = read ?? entryQuery.currentData
  const failed = entryQuery.error ?? accountsError ?? categoriesError ?? envelopesError

  if (entry && isDetailed(entry) && accountsData && categoriesData && envelopesData) {
    return (
      <RecurringEntryFormModal
        key={entry.id}
        entry={entry}
        accounts={accountsData.items}
        categories={categoriesData}
        budgetEnvelopes={envelopesData.items}
        onClose={onBack}
        onSaved={onBack}
        onDeleted={onDeleted}
      />
    )
  }
  return (
    <Dialog
      values={null}
      onClose={onBack}
      aria-label={from.title}
      overlayTestId={`${from.testId}-overlay`}
    >
      <DialogHead onClose={onBack} passedOver>
        {failed || (entry && !isDetailed(entry)) ? (
          <p className="text-sm text-warn" role="alert" data-testid={`${from.testId}-error`}>
            {apiErrorMessage(failed) || "Couldn't open the edit form."}
          </p>
        ) : (
          <p className="text-sm text-muted" role="status" data-testid={`${from.testId}-loading`}>Loading…</p>
        )}
      </DialogHead>
      <Button variant="secondary" onClick={onBack}>{from.back}</Button>
    </Dialog>
  )
}
