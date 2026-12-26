import type { AccountLeg, Transaction } from '@tally-trace/shared'
import { amountClass, amountSign } from '../../utils/amount'
import { formatCurrency } from '../../utils/currency'

/** What an entry's row says of one account it touches: its amount there, and the notes under it. */
export function accountAmount(row: Transaction, leg: AccountLeg) {
  // Unknown effect: a transfer in shows what was sent; anything else shows its face (or a
  // Limited row's recorded amount) as "≈", an estimate.
  const isTransferIn = row.transaction_type === 'transfer' && leg.direction === 'in'
  const amountText = !leg.effectKnown
    ? `${isTransferIn ? 'Sent' : '≈'} ${formatCurrency(Math.abs(leg.signed), leg.currency)}`
    : `${amountSign(leg.signed, leg.currency)}${formatCurrency(Math.abs(leg.signed), leg.currency)}`
  // Shown, not hovered, so keyboard, touch and screen-reader users all get it.
  const effectNote = leg.effectKnown
    ? null
    : isTransferIn
      ? `Amount sent in ${leg.currency}; the amount received isn't shown.`
      : row.view === 'limited'
        ? `Estimated from the amount recorded in ${leg.currency}; the effect on this account isn't known until it is posted.`
        : `Face amount in ${leg.currency}; the effect on this account isn't known until it is posted.`
  const amountClassName = amountClass(leg.effectKnown && leg.direction === 'in' ? 'in' : 'out')
  const fee = leg.direction === 'out' && leg.fee !== null ? `incl. fee ${formatCurrency(leg.fee, leg.currency)}` : null
  return { amountText, effectNote, amountClassName, fee }
}
