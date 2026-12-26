import { useId } from 'react'
import { formatCadenceLabel, formatEntryDate, manilaToday, transactionDescription, transactionStatus } from '@tally-trace/shared'
import type { TransactionStatus } from '@tally-trace/shared'
import { formatCurrency } from '../../utils/currency'
import { amountClass } from '../../utils/amount'
import { Button } from '../Button'
import { Dialog } from '../Dialog'
import { LoadFailed } from '../Kept'
import { Icon } from '../Icon'
import { OwedNow } from '../OwedNow'
import { PostingForm } from './PostingForm'
import { ReceiptPart } from './ReceiptPart'
import { DESTINATION_UNAVAILABLE, STATUS_LABELS } from './useTransactionDialogs'
import type { TransactionDialogs } from './useTransactionDialogs'

const STATUS_TEXT_CLASSES: Record<TransactionStatus, string> = { posted: 'text-ok', pending: 'text-warn', planned: 'text-muted' }

/**
 * The Transaction actions modal for the row `dialogs` has open (`openActionModal`): its dates and details, its
 * receipt, and the actions the row's permissions allow (post or revert, edit, delete), locked while a transfer's
 * destination is checked or when it can't be found. Renders nothing while no row is open.
 */
export function TransactionActionsModal({ dialogs }: { dialogs: TransactionDialogs }) {
  const titleId = useId()
  const {
    actionError,
    actionOutdated,
    actionLoadingLatest,
    postingFormState,
    actionLoanStatus,
    actionLocked,
    actionBusy,
    actionReverting,
    actionPermissions,
    heldBack,
    actionOnlyClose,
    handleRetryHeldBack,
    closeActionModal,
    handleDelete,
    handleRevertPostedFromModal,
    handleLoadLatestInModal,
    handleInitPostingForm,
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
          <ReceiptPart transaction={actionTransaction} dialogs={dialogs} />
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
          {!actionTransaction.is_posted && actionPermissions.can_post && postingFormState.visible && <PostingForm dialogs={dialogs} />}
        </div>
        )}
    </Dialog>
  )
}
