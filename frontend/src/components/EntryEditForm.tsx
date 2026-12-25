import { isDetailed } from '@tally-trace/shared'
import { useGetAccountsQuery, useGetAllocationsQuery, useGetBudgetEntryQuery, useGetCategoriesQuery } from '../store/api'
import { apiErrorMessage } from '../utils/apiError'
import { Button } from './Button'
import { Dialog } from './Dialog'
import { RecurringEntryFormModal } from './RecurringEntryFormModal'

/**
 * The entry's edit form, opened from the review ("Move the next date instead"): moving
 * the next date counts the skipped months as paid outside the app and keeps the final
 * month (the B1 rule). Saving or cancelling goes back to the review, which refetches.
 */
export function EntryEditForm({ entryId, onBack, onDeleted }: { entryId: number; onBack: () => void; onDeleted: () => void }) {
  const entryQuery = useGetBudgetEntryQuery(entryId, { refetchOnMountOrArgChange: true })
  const { data: accountsData, error: accountsError } = useGetAccountsQuery({ is_active: true, limit: 1000 })
  const { data: categoriesData, error: categoriesError } = useGetCategoriesQuery({ is_active: true })
  const { data: envelopesData, error: envelopesError } = useGetAllocationsQuery({ allocation_type: 'budget', limit: 1000 })
  const entry = entryQuery.currentData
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
      onClose={onBack}
      aria-label="Edit installment"
      overlayTestId="installment-review-edit-overlay"
    >
      {failed || (entry && !isDetailed(entry)) ? (
        <p className="text-sm text-warn" role="alert" data-testid="installment-review-edit-error">
          {apiErrorMessage(failed) || "Couldn't open this installment's edit form."}
        </p>
      ) : (
        <p className="text-sm text-muted" role="status" data-testid="installment-review-edit-loading">Loading…</p>
      )}
      <Button variant="secondary" onClick={onBack}>Back to the review</Button>
    </Dialog>
  )
}
