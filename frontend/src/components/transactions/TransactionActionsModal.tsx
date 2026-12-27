import { useId, useLayoutEffect, useRef } from 'react'
import { manilaToday } from '@tally-trace/shared'
import { useFittedText } from '../../hooks/useFittedText'
import type { Transaction } from '../../store/api'
import { Button } from '../Button'
import { Dialog } from '../Dialog'
import { DialogHead } from '../DialogHead'
import { holdForPress } from '../heldPress'
import { LoadFailed } from '../Kept'
import { Icon } from '../Icon'
import { OwedNow } from '../OwedNow'
import { useSecondPress } from '../secondPress'
import { fitParts, WINDOW_BETWEEN, WINDOW_PARTS } from '../windowParts'
import { entryName } from './entryFacts'
import { EntryPairs } from './EntryPairs'
import { PostingForm } from './PostingForm'
import { ReceiptPart } from './ReceiptPart'
import { DESTINATION_UNAVAILABLE } from './useTransactionDialogs'
import type { TransactionDialogs } from './useTransactionDialogs'

const BUTTON = 'flex min-h-11 py-2.5'

/** The amount in large digits, on one line whatever its length. */
function LargeAmount({ text, className }: { text: string; className: string }) {
  const ref = useRef<HTMLParagraphElement>(null)
  useFittedText(ref)
  return (
    <p ref={ref} data-testid="details-amount">
      <span className="sr-only">Amount </span>
      <span data-fit="amount" className={`tnum block text-[1.875rem] leading-10 font-semibold whitespace-nowrap ${className}`}>{text}</span>
    </p>
  )
}

/** Whether a transfer's destination is still looked for, or can't be found. The answer moves nothing: the words keep their room. */
function DestinationNote({ status }: { status: TransactionDialogs['actionLoanStatus'] }) {
  const waited = useRef(false)
  if (status === 'pending') waited.current = true
  if (status === 'unavailable') return <p className="text-sm text-warn">{DESTINATION_UNAVAILABLE}</p>
  if (!waited.current) return null
  return (
    <p className={`text-sm text-muted ${status === 'pending' ? '' : 'invisible'}`}>Checking this transfer&apos;s destination account…</p>
  )
}

/** What stands in the way, over the actions the row's permissions allow. They keep their place while the rest scrolls. */
function DetailsFooter({ transaction, dialogs }: { transaction: Transaction; dialogs: TransactionDialogs }) {
  const {
    actionError,
    actionOutdated,
    actionLoadingLatest,
    postingFormState,
    actionLoanStatus,
    actionLocked,
    actionBusy,
    actionReverting,
    actionPermissions: { can_edit, can_delete, can_post, can_revert },
    heldBack,
    handleDelete,
    handleRevertPostedFromModal,
    handleLoadLatestInModal,
    handleInitPostingForm,
    openEditFromModal,
  } = dialogs
  // What is sent at once, over what may have been the row that opened the window. Who may edit is asked for the amount first.
  // "Load the latest" goes when it is done, which moves the buttons, and may bring another of the two.
  const atOnce = transaction.is_posted ? can_revert && 'revert' : can_post && 'post'
  const { around, onPressStart, isSecond } = useSecondPress(`${atOnce} ${actionOutdated}`)
  return (
    <div className="shrink-0 space-y-3 border-t border-line px-5 py-4 sm:px-6" data-testid="details-footer" {...around}>
      <DestinationNote status={actionLoanStatus} />
      {!can_post && !can_revert && !can_edit && !can_delete && (
        <p className="text-sm text-muted" data-testid="read-only-note">You can view this transaction but not change it.</p>
      )}
      {(actionError || actionOutdated) && (
        <div className="flex flex-wrap items-center justify-between gap-3">
          {actionError && <p className="text-sm text-danger" role="alert" data-testid="transaction-action-error">{actionError}</p>}
          {actionOutdated && (
            <Button variant="secondary" onClick={() => void handleLoadLatestInModal(transaction)} disabled={actionLoadingLatest} data-testid="transaction-load-latest">
              Load the latest
            </Button>
          )}
        </div>
      )}
      <div className="grid grid-cols-1 gap-3 empty:hidden sm:grid-cols-2 sm:[&>:last-child:nth-child(odd)]:col-span-2">
        {transaction.is_posted
          ? can_revert && (
            <Button
              variant="secondary"
              onPressStart={onPressStart}
              onClick={() => {
                if (!isSecond()) void handleRevertPostedFromModal(transaction)
              }}
              disabled={actionLocked && !actionReverting}
              pending={actionReverting}
              className={BUTTON}
            >
              <Icon name="check" />
              Mark as not posted
            </Button>
          )
          : // What was typed is in the form above.
          can_post && !(heldBack && postingFormState.visible) && (
            <Button
              variant="secondary"
              onPressStart={onPressStart}
              onClick={() => {
                if (can_edit || !isSecond()) handleInitPostingForm(transaction)
              }}
              disabled={actionLocked}
              className={BUTTON}
            >
              <Icon name="check" />
              Mark as posted
            </Button>
          )}
        {can_edit && (
          <Button variant="primary" onClick={() => openEditFromModal(transaction)} disabled={actionLocked} className={BUTTON}>
            <Icon name="edit" />
            Edit transaction
          </Button>
        )}
        {can_delete && (
          <Button variant="danger" onClick={() => handleDelete(transaction)} disabled={actionBusy} className={BUTTON}>
            <Icon name="delete" />
            Delete transaction
          </Button>
        )}
      </div>
    </div>
  )
}

function DetailsWindow({ transaction, dialogs }: { transaction: Transaction; dialogs: TransactionDialogs }) {
  const titleId = useId()
  const formRef = useRef<HTMLDivElement>(null)
  const partsRef = useRef<HTMLDivElement>(null)
  const fit = useRef<() => void>(undefined)
  const { postingFormState, actionPermissions, heldBack, actionOnlyClose, handleRetryHeldBack, heldDetails, actionMeta } = dialogs
  const moves = (middle: HTMLElement) => {
    if (!partsRef.current) return () => undefined
    const parts = fitParts(middle, partsRef.current)
    fit.current = parts.fit
    const letGo = holdForPress(middle, parts.fit)
    return () => {
      letGo()
      parts.end()
    }
  }
  // What the title and the buttons say may have changed.
  useLayoutEffect(() => fit.current?.())
  const asksPosting = !actionOnlyClose && !transaction.is_posted && actionPermissions.can_post && postingFormState.visible
  // The form comes in among what scrolls, so a press on Mark as posted shows it. One that the window opened with is
  // under what it was refused over, which is read first.
  const asked = useRef(asksPosting)
  useLayoutEffect(() => {
    if (asksPosting && !asked.current) formRef.current?.scrollIntoView({ block: 'start' })
    asked.current = asksPosting
  }, [asksPosting])
  return (
    <Dialog
      values={heldDetails}
      closesOutside
      aria-labelledby={titleId}
      width="max-w-lg"
      className="dialog-fit flex flex-col"
      moves={moves}
      overlayTestId="transaction-details-overlay"
      data-testid="transaction-details"
    >
      <div ref={partsRef} className={WINDOW_PARTS}>
        <DialogHead className="flex shrink-0 items-start justify-between gap-4 px-5 pb-3 sm:px-6 md:pt-5">
          {/* A name of any length: a very long one scrolls in its own place. */}
          <h2 id={titleId} className="max-h-35 min-w-0 overflow-y-auto text-xl font-semibold wrap-anywhere text-ink">{entryName(transaction)}</h2>
          {actionOnlyClose ? (
            <Button variant="secondary" onClick={heldDetails.close}>Close</Button>
          ) : (
            <button type="button" onClick={heldDetails.close} className="tap-target text-muted transition-colors duration-fast hover:text-body" aria-label="Close actions modal">
              <Icon name="close" />
            </button>
          )}
        </DialogHead>

        <div className={`${WINDOW_BETWEEN} px-5 pb-5 sm:px-6`} data-window-scrolls>
          <div className="space-y-4">
            {/* A held payment that came back (STU-993): what is owed now, over the form it was sent from. */}
            {heldBack && (
              <div className="space-y-2 empty:hidden">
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
            {actionMeta && <LargeAmount key={actionMeta.amountLabel} text={actionMeta.amountLabel} className={actionMeta.amountClass} />}
            <EntryPairs transaction={transaction} dialogs={dialogs} />
            {asksPosting && (
              <div ref={formRef}>
                <PostingForm dialogs={dialogs} />
              </div>
            )}
            {!actionOnlyClose && <ReceiptPart transaction={transaction} dialogs={dialogs} />}
          </div>
        </div>

        {!actionOnlyClose && <DetailsFooter key={transaction.id} transaction={transaction} dialogs={dialogs} />}
      </div>
    </Dialog>
  )
}

/**
 * The details of the row `dialogs` has open (`openActionModal`): its name, its amount, all that is known of it, its
 * receipt, and the actions the row's permissions allow (post or revert, edit, delete), locked while a transfer's
 * destination is checked or when it can't be found. Renders nothing while no row is open.
 */
export function TransactionActionsModal({ dialogs }: { dialogs: TransactionDialogs }) {
  const { isActionModalOpen, actionTransaction } = dialogs
  if (!isActionModalOpen || !actionTransaction) return null
  return <DetailsWindow transaction={actionTransaction} dialogs={dialogs} />
}
