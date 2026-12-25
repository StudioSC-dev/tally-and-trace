import { useId } from 'react'
import { formatCadenceLabel, formatEntryDate, isOwnerFull, manilaToday, RECORD_DATE_MIN, recordDateMax, transactionDescription, transactionStatus } from '@tally-trace/shared'
import type { TransactionStatus } from '@tally-trace/shared'
import { formatCurrency, getCurrencySymbol } from '../../utils/currency'
import { amountClass } from '../../utils/amount'
import { Button } from '../Button'
import { Dialog } from '../Dialog'
import { LoadFailed } from '../Kept'
import { Icon } from '../Icon'
import { OwedNow } from '../OwedNow'
import { DESTINATION_UNAVAILABLE, STATUS_LABELS } from './useTransactionDialogs'
import type { TransactionDialogs } from './useTransactionDialogs'

const STATUS_TEXT_CLASSES: Record<TransactionStatus, string> = { posted: 'text-ok', pending: 'text-warn', planned: 'text-muted' }

// A receipt or invoice given as an external link: an http(s) URL only, so a stored
// upload (shown as `/api/...`) or any other scheme is never rendered as a link.
const externalLink = (value: string | null | undefined): string | null => {
  if (!value) return null
  try {
    const url = new URL(value)
    return url.protocol === 'https:' || url.protocol === 'http:' ? url.href : null
  } catch {
    return null
  }
}

/**
 * The Transaction actions modal for the row `dialogs` has open (`openActionModal`): its dates and details, its
 * receipt, and the actions the row's permissions allow (post or revert, edit, delete), locked while a transfer's
 * destination is checked or when it can't be found. Renders nothing while no row is open.
 */
export function TransactionActionsModal({ dialogs }: { dialogs: TransactionDialogs }) {
  const titleId = useId()
  const {
    isReceiptLoading,
    receipt,
    receiptError,
    isReceiptUploading,
    receiptFile,
    setReceiptFile,
    receiptUploadError,
    setReceiptUploadError,
    receiptUploaded,
    setReceiptUploaded,
    receiptInputKey,
    actionError,
    actionOutdated,
    actionLoadingLatest,
    postingFormState,
    setPostingFormState,
    postingFormHint,
    actionLoanStatus,
    actionLocked,
    actionBusy,
    actionReverting,
    actionPermissions,
    heldBack,
    actionOnlyClose,
    handleRetryHeldBack,
    closeActionModal,
    handleUploadReceipt,
    handleViewReceipt,
    handleDelete,
    handleRevertPostedFromModal,
    handleLoadLatestInModal,
    handleInitPostingForm,
    handleSavePostingForm,
    handleCancelPostingForm,
    openEditFromModal,
    actionModalMeta,
    actionMeta,
    actionTransferMeta,
    actionSchedule,
    today,
  } = dialogs
  const { isActionModalOpen, actionTransaction } = dialogs
  if (!isActionModalOpen || !actionTransaction) return null
  return (
    <Dialog onClose={closeActionModal} closesOutside aria-labelledby={titleId} width="max-w-2xl" className="dialog-pad">
        <div className="flex items-start justify-between gap-4">
          <div>
            <h2 id={titleId} className="text-xl font-semibold text-ink">Transaction actions</h2>
            <p className="text-sm text-muted">
              {transactionDescription(actionTransaction) || 'No description'}
            </p>
          </div>
          {actionOnlyClose ? (
            <Button variant="secondary" onClick={closeActionModal}>
              Close
            </Button>
          ) : (
            <button
              onClick={closeActionModal}
              className="tap-target text-muted hover:text-body transition-colors duration-200"
              aria-label="Close actions modal"
            >
              <Icon name="close" />
            </button>
          )}
        </div>

        {/* A held payment that came back (STU-993): what is owed now, over the form it was sent from. */}
        {heldBack && (
          <div className="mt-4 space-y-2 empty:hidden">
            {heldBack.changed && <OwedNow changed={heldBack.changed} today={manilaToday()} />}
            {heldBack.failure !== null && heldBack.changed?.items.length !== 0 ? (
              <LoadFailed message={heldBack.failure} onRetry={handleRetryHeldBack} retrying={heldBack.retrying} stays testId="held-payment-failed" />
            ) : actionOnlyClose && !heldBack.changed ? (
              <p className="text-sm text-danger" role="alert" data-testid="held-payment-closed">
                {heldBack.error ?? 'This payment is no longer on the due list.'}
              </p>
            ) : null}
            {!actionOnlyClose && heldBack.phase !== 'ready' && (
              <p className="text-sm text-muted" role="status" data-testid="held-payment-loading">Loading…</p>
            )}
          </div>
        )}

        <div className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-2">
          <div className="rounded border border-line p-4">
            <h3 className="text-sm font-semibold text-body">Dates</h3>
            <dl className="mt-3 space-y-2 text-sm text-body">
              <div className="flex justify-between gap-3">
                <dt>Transaction</dt>
                <dd className="text-right">
                  {actionModalMeta?.transactionDate}
                  {actionModalMeta?.transactionRelative && (
                    <span className="ml-2 text-muted">({actionModalMeta.transactionRelative})</span>
                  )}
                </dd>
              </div>
              <div className="flex justify-between gap-3">
                <dt>Posting</dt>
                <dd className="text-right">
                  {actionModalMeta?.postingDate}
                  {actionModalMeta?.postingRelative && (
                    <span className="ml-2 text-muted">({actionModalMeta.postingRelative})</span>
                  )}
                </dd>
              </div>
            </dl>
          </div>

          <div className="rounded border border-line p-4">
            <h3 className="text-sm font-semibold text-body">Details</h3>
            <dl className="mt-3 space-y-2 text-sm text-body">
              <div className="flex justify-between">
                <dt>Amount</dt>
                <dd className={`${actionMeta?.amountClass ?? ''} font-medium`}>
                  {actionMeta?.amountLabel}
                </dd>
              </div>
              <div className="flex justify-between">
                <dt>Type</dt>
                <dd>{actionModalMeta?.typeLabel}</dd>
              </div>
              <div className="flex justify-between">
                <dt>Status</dt>
                <dd className={STATUS_TEXT_CLASSES[transactionStatus(actionTransaction, today)]}>
                  {STATUS_LABELS[transactionStatus(actionTransaction, today)]}
                </dd>
              </div>
              {actionTransaction.created_by && (
                <div className="flex justify-between gap-3">
                  <dt>Created by</dt>
                  <dd className="text-right">{actionTransaction.created_by}</dd>
                </div>
              )}
              {actionTransaction.transaction_type === 'transfer' && (
                <>
                  <div className="flex justify-between gap-3">
                    <dt>From</dt>
                    <dd className="text-right">
                      {actionTransferMeta?.sourceLabel || 'Source account'}
                    </dd>
                  </div>
                  <div className="flex justify-between gap-3">
                    <dt>To</dt>
                    <dd className="text-right">
                      {actionTransferMeta?.destinationLabel || 'Destination account'}
                    </dd>
                  </div>
                  {actionTransferMeta?.transferFeeLabel && (
                    <div className="flex justify-between gap-3">
                      <dt>Transfer fee</dt>
                      <dd className={`text-right ${amountClass('out')}`}>{actionTransferMeta.transferFeeLabel}</dd>
                    </div>
                  )}
                </>
              )}
              {actionSchedule && (
                <>
                  <div className="flex justify-between gap-3">
                    <dt>Recurring entry</dt>
                    <dd className="text-right text-ink font-medium">{actionSchedule.name}</dd>
                  </div>
                  <div className="flex justify-between gap-3">
                    <dt>Cadence</dt>
                    <dd>{formatCadenceLabel(actionSchedule.cadence)}</dd>
                  </div>
                  <div className="flex justify-between gap-3">
                    <dt>Scheduled Amount</dt>
                    <dd>{formatCurrency(actionSchedule.amount, actionSchedule.currency)}</dd>
                  </div>
                  <div className="flex justify-between gap-3">
                    <dt>Next occurrence</dt>
                    <dd>{formatEntryDate(actionSchedule.next_occurrence)}</dd>
                  </div>
                  {actionSchedule.lead_time_days ? (
                    <div className="flex justify-between gap-3 text-xs text-muted">
                      <dt>Reminder</dt>
                      <dd>{actionSchedule.lead_time_days} day{actionSchedule.lead_time_days === 1 ? '' : 's'} before</dd>
                    </div>
                  ) : null}
                  {actionSchedule.settlement === 'autopay' && (
                    <div className="flex justify-between gap-3 text-xs text-ink">
                      <dt>Autopay</dt>
                      <dd>Enabled</dd>
                    </div>
                  )}
                </>
              )}
            </dl>
          </div>
        </div>

        {!actionOnlyClose && (
        <div className="mt-6 space-y-4">
          {isOwnerFull(actionTransaction) && externalLink(actionTransaction.receipt_url) && (
            <a
              href={externalLink(actionTransaction.receipt_url) ?? undefined}
              target="_blank"
              rel="noopener noreferrer"
              data-testid="receipt-link"
              className="block text-sm text-ink underline break-all"
            >
              Open receipt link
            </a>
          )}
          {isOwnerFull(actionTransaction) && externalLink(actionTransaction.invoice_url) && (
            <a
              href={externalLink(actionTransaction.invoice_url) ?? undefined}
              target="_blank"
              rel="noopener noreferrer"
              data-testid="invoice-link"
              className="block text-sm text-ink underline break-all"
            >
              Open invoice link
            </a>
          )}
          {isOwnerFull(actionTransaction) && actionTransaction.receipt_url?.startsWith('/api/') && (
            <div className="space-y-2">
              <Button
                variant="secondary"
                onClick={() => handleViewReceipt(actionTransaction.id)}
                disabled={isReceiptLoading}
                data-testid="view-receipt"
              >
                {isReceiptLoading ? 'Loading receipt…' : 'View receipt'}
              </Button>
              {receiptError && <p className="text-sm text-danger">{receiptError}</p>}
              {receipt && receipt.transactionId === actionTransaction.id && (
                receipt.type.startsWith('image/') ? (
                  <img src={receipt.url} alt="Receipt" data-testid="receipt-preview" className="max-h-80 rounded border border-line" />
                ) : (
                  <a href={receipt.url} download={`receipt-${actionTransaction.id}`} data-testid="receipt-download" className="tap-target text-sm text-ink underline pointer-coarse:inline-flex pointer-coarse:items-center">
                    Download receipt
                  </a>
                )
              )}
            </div>
          )}
          {isOwnerFull(actionTransaction) && actionPermissions.can_edit && (
            <div className="space-y-2">
              <label htmlFor="receipt-file" className="block text-sm font-semibold text-body">
                {actionTransaction.receipt_url ? 'Replace receipt' : 'Add a receipt'}
              </label>
              <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
                <input
                  key={receiptInputKey}
                  id="receipt-file"
                  type="file"
                  accept=".jpg,.jpeg,.png,.pdf,.doc,.docx"
                  data-testid="receipt-file"
                  aria-invalid={receiptUploadError ? true : undefined}
                  aria-describedby={receiptUploadError ? 'receipt-upload-error' : undefined}
                  onChange={(event) => {
                    setReceiptFile(event.target.files?.[0] ?? null)
                    setReceiptUploadError(null)
                    setReceiptUploaded(false)
                  }}
                  className="min-w-0 text-sm text-body pointer-coarse:min-h-11"
                />
                <Button
                  variant="secondary"
                  onClick={() => handleUploadReceipt(actionTransaction.id)}
                  disabled={actionBusy || !receiptFile}
                  data-testid="upload-receipt"
                >
                  {isReceiptUploading ? 'Uploading…' : 'Upload receipt'}
                </Button>
              </div>
              {receiptUploadError && (
                <p id="receipt-upload-error" role="alert" data-testid="receipt-upload-error" className="text-sm text-danger">
                  {receiptUploadError}
                </p>
              )}
              {receiptUploaded && (
                <p role="status" data-testid="receipt-upload-done" className="text-sm text-ok">Receipt uploaded.</p>
              )}
            </div>
          )}
          {actionLoanStatus === 'pending' && (
            <p className="text-sm text-muted">Checking this transfer&apos;s destination account…</p>
          )}
          {actionLoanStatus === 'unavailable' && (
            <p className="text-sm text-warn">{DESTINATION_UNAVAILABLE}</p>
          )}
          {!actionPermissions.can_post &&
            !actionPermissions.can_revert &&
            !actionPermissions.can_edit &&
            !actionPermissions.can_delete && (
              <p className="text-sm text-muted" data-testid="read-only-note">
                You can view this transaction but not change it.
              </p>
            )}
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            {actionTransaction.is_posted ? (
              actionPermissions.can_revert && (
              <Button
                variant="secondary"
                onClick={() => handleRevertPostedFromModal(actionTransaction)}
                disabled={actionLocked && !actionReverting}
                pending={actionReverting}
                className="flex min-h-11 py-2.5"
              >
                <Icon name="check" />
                Mark as not posted
              </Button>
              )
            ) : (
              // What was typed is in the form below.
              actionPermissions.can_post && !(heldBack && postingFormState.visible) && (
              <Button
                variant="secondary"
                onClick={() => handleInitPostingForm(actionTransaction)}
                disabled={actionLocked}
                className="flex min-h-11 py-2.5"
              >
                <Icon name="check" />
                Mark as posted
              </Button>
              )
            )}
            {actionPermissions.can_edit && (
            <Button
              variant="primary"
              onClick={() => openEditFromModal(actionTransaction)}
              disabled={actionLocked}
              className="flex min-h-11 py-2.5"
            >
              <Icon name="edit" />
              Edit transaction
                    </Button>
            )}
            {actionPermissions.can_delete && (
                    <Button
              variant="danger"
              onClick={() => handleDelete(actionTransaction)}
              disabled={actionBusy}
              className="flex min-h-11 py-2.5"
                    >
              <Icon name="delete" />
              Delete transaction
                    </Button>
            )}
                  </div>
          {actionError && (
            <p className="text-sm text-danger" role="alert" data-testid="transaction-action-error">
              {actionError}
            </p>
          )}
          {actionOutdated && (
            <Button
              variant="secondary"
              onClick={() => void handleLoadLatestInModal(actionTransaction)}
              disabled={actionLoadingLatest}
              data-testid="transaction-load-latest"
            >
              Load the latest
            </Button>
          )}
          {!actionTransaction.is_posted && actionPermissions.can_post && postingFormState.visible && (
            <div className="rounded border border-ink p-4 space-y-3">
              <p className="text-sm font-medium text-ink">
                {postingFormState.projectedAmount
                  ? `Projected amount: ${formatCurrency(
                      postingFormState.projectedAmount,
                      postingFormState.projectedCurrency
                    )}`
                  : 'No projected amount recorded.'}
              </p>
              <p className="text-xs text-ink">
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
          )}
        </div>
        )}
    </Dialog>
  )
}
