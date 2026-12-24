import { useId, useRef } from 'react'
import { Link } from '@tanstack/react-router'
import { payableActions, payableTarget } from '@tally-trace/shared'
import type { Payable } from '@tally-trace/shared'
import { Button, buttonClass } from '../Button'
import { Dialog } from '../Dialog'

/** What the row already shows, so the dialog reads the same. */
export interface PayableDisplay {
  name: string
  dateLabel: string
  amountText: string
  amountTitle: string | undefined
  detail: string
  statusLabel: string
  dueLabel: string
}

interface Props {
  /** A full row; a Limited row never opens. */
  payable: Payable
  display: PayableDisplay
  onClose: () => void
}

/**
 * An upcoming payable, opened from its row: what it is, and for a statement or loan a
 * link to its account. View only; recurring entries and transactions are edited on the
 * Allocations and Transactions pages.
 */
export function PayableDetailDialog({ payable, display, onClose }: Props) {
  const titleId = useId()
  const closeRef = useRef<HTMLButtonElement>(null)

  const target = payableTarget(payable)
  const actions = payableActions(target)

  return (
    <Dialog
      onClose={onClose}
      closesOutside
      initialFocus={closeRef}
      aria-labelledby={titleId}
      overlayTestId="payable-dialog-overlay"
      data-testid="payable-dialog"
    >
      <div className="flex items-start justify-between gap-4">
        <div>
          <h2 id={titleId} className="text-lg font-semibold text-ink">{display.name}</h2>
          <p className="text-sm text-muted">{display.statusLabel}</p>
        </div>
        <Button variant="secondary" ref={closeRef} onClick={onClose}>
          Close
        </Button>
      </div>

      <dl className="space-y-2 text-sm">
        <div className="flex justify-between gap-4">
          <dt className="text-muted">Due</dt>
          <dd className="text-right text-ink">
            {display.dateLabel} · {display.dueLabel}
          </dd>
        </div>
        <div className="flex justify-between gap-4">
          <dt className="text-muted">Amount</dt>
          <dd className="text-right font-medium text-ink" title={display.amountTitle}>{display.amountText}</dd>
        </div>
        <div className="flex justify-between gap-4">
          <dt className="text-muted">Details</dt>
          <dd className="text-right text-body">{display.detail}</dd>
        </div>
      </dl>

      {(target.kind === 'budget_entry' || target.kind === 'transaction') && (
        <p className="text-sm text-muted" data-testid="payable-edit-hint">
          Edit recurring entries in Allocations and transactions on the Transactions page.
        </p>
      )}

      {target.kind === 'account' && actions.accountId !== null && (
        <div className="flex flex-wrap gap-2">
          <Link
            to="/accounts/$accountId"
            params={{ accountId: String(actions.accountId) }}
            className={buttonClass('primary')}
            data-variant="primary"
            data-testid="payable-account-link"
          >
            {target.source === 'loan' ? 'View loan account' : 'View card account'}
          </Link>
        </div>
      )}
    </Dialog>
  )
}
