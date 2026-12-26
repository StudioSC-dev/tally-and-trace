import { RECORD_DATE_MIN, recordDateMax } from '@tally-trace/shared'
import { formatCurrency, getCurrencySymbol } from '../../utils/currency'
import { Button } from '../Button'
import type { TransactionDialogs } from './useTransactionDialogs'

/** What Mark as posted asks for: the amount, what was received, and the day. */
export function PostingForm({ dialogs }: { dialogs: TransactionDialogs }) {
  const { postingFormState, setPostingFormState, postingFormHint, actionLocked, handleSavePostingForm, handleCancelPostingForm } = dialogs
  return (
    <div className="space-y-3 rounded border border-line p-4">
      <p className="text-sm font-medium text-ink">
        {postingFormState.projectedAmount
          ? `Projected amount: ${formatCurrency(
              postingFormState.projectedAmount,
              postingFormState.projectedCurrency
            )}`
          : 'No projected amount recorded.'}
      </p>
      <p className="text-sm text-muted">
        {postingFormState.needsConversion
          ? `Enter the amount actually posted in ${postingFormState.accountCurrency}. The projection only estimates it.`
          : postingFormState.statusOnly
          ? 'Enter the figure this transfer needs before it can be posted.'
          : 'Verify the received amount. Update it only if the actual amount differs.'}
      </p>
      <div className="flex flex-col gap-2 sm:flex-row sm:items-end">
        {(!postingFormState.statusOnly || postingFormState.needsConversion) && (
        <div className="flex-1">
          <label className="label text-ink">
            {postingFormState.needsReceived ? `Amount sent (${postingFormState.accountCurrency})` : `Amount in ${postingFormState.accountCurrency}`}
          </label>
          <div className="relative">
            <span className="absolute inset-y-0 left-0 pl-3 flex items-center text-ink text-sm">
              {getCurrencySymbol(postingFormState.accountCurrency)}
            </span>
            <input
              type="number"
              step="0.01"
              min="0"
              value={postingFormState.amount}
              onChange={(e) =>
                setPostingFormState((prev) => ({
                  ...prev,
                  amount: e.target.value,
                  error: null,
                }))
              }
              className="input-field pl-7 focus-ring"
              placeholder="0.00"
            />
          </div>
        </div>
        )}
        {!postingFormState.statusOnly &&
          !postingFormState.needsConversion &&
          postingFormState.projectedAmount &&
          postingFormState.projectedAmount > 0 && (
            <Button
              variant="secondary"
              onClick={() =>
                setPostingFormState((prev) => ({
                  ...prev,
                  amount: String(prev.projectedAmount ?? ''),
                  error: null,
                }))
              }
              className="min-h-9 px-3 py-1.5"
            >
              Use projected amount
            </Button>
          )}
      </div>
      {postingFormState.needsReceived && (
        <div>
          <label className="label text-ink" htmlFor="posting-received">
            Amount received ({postingFormState.destinationCurrency})
          </label>
          <div className="relative">
            <span className="absolute inset-y-0 left-0 pl-3 flex items-center text-ink text-sm">
              {getCurrencySymbol(postingFormState.destinationCurrency)}
            </span>
            <input
              id="posting-received"
              type="number"
              step="0.01"
              min="0"
              value={postingFormState.received}
              onChange={(e) =>
                setPostingFormState((prev) => ({ ...prev, received: e.target.value, error: null }))
              }
              className="input-field pl-7 focus-ring"
              placeholder="0.00"
            />
          </div>
        </div>
      )}
      {!postingFormState.statusOnly && (
        <div>
          <label className="label text-ink" htmlFor="posting-form-date">
            Posted on
          </label>
          <input
            id="posting-form-date"
            type="date"
            value={postingFormState.postedOn}
            onChange={(e) =>
              setPostingFormState((prev) => ({ ...prev, postedOn: e.target.value, dateError: null, error: null }))
            }
            min={RECORD_DATE_MIN}
            max={recordDateMax()}
            className="input-field focus-ring"
            aria-invalid={postingFormState.dateError ? true : undefined}
            aria-describedby={postingFormState.dateError ? 'posting-form-date-error' : undefined}
            data-testid="posting-form-date"
          />
          {postingFormState.dateError && (
            <p id="posting-form-date-error" className="mt-1 text-xs text-danger" role="alert" data-testid="posting-form-date-error">
              {postingFormState.dateError}
            </p>
          )}
          {postingFormHint && (
            <p className="mt-1 text-xs text-muted" data-testid="posting-form-hint">{postingFormHint}</p>
          )}
        </div>
      )}
      {postingFormState.error && (
        <p className="text-xs text-danger" role="alert" data-testid="posting-error">{postingFormState.error}</p>
      )}
      <div className="flex flex-wrap gap-2">
        <Button
          variant="primary"
          onClick={handleSavePostingForm}
          disabled={actionLocked}
        >
          Save posted amount
        </Button>
        <Button
          variant="quiet"
          onClick={handleCancelPostingForm}
        >
          Cancel
        </Button>
      </div>
    </div>
  )
}
