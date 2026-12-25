import { centavosToAmount, trySplitInstallment } from '@tally-trace/shared'
import type { WishlistCheckStatus } from '@tally-trace/shared'
import type { WishlistItem, WishlistItemPriority } from '../../store/api'
import { formatCurrency } from '../../utils/currency'
import type { CurrencyCode } from '../../utils/currency'
import type { StatusTone } from '../StatusText'

// Priority reads as a dot plus a label, never a tinted pill — the status colour
// belongs to the text, so it cannot collide with the fill behind it.
export const PRIORITY_BADGE: Record<WishlistItemPriority, string> = {
  critical: 'text-danger',
  high: 'text-warn',
  medium: 'text-body',
  low: 'text-muted',
}

export const PRIORITY_DOT: Record<WishlistItemPriority, string> = {
  critical: 'bg-danger',
  high: 'bg-warn',
  medium: 'bg-line-strong',
  low: 'bg-line',
}

export const longDate = (iso?: string | null) => {
  if (!iso) return null
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return iso
  return new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' }).format(d)
}

export const BUDGET_BADGE: Record<WishlistCheckStatus, { tone: StatusTone; text: string }> = {
  fits: { tone: 'ok', text: 'Fits your monthly budget' },
  over: { tone: 'danger', text: 'Over your monthly budget' },
  unknown: { tone: 'muted', text: 'Not enough data' },
}

export const CARD_BADGE: Record<WishlistCheckStatus, { tone: StatusTone; text: string }> = {
  fits: { tone: 'ok', text: 'Fits card limit' },
  over: { tone: 'danger', text: 'Over card limit' },
  unknown: { tone: 'muted', text: 'Card limit unknown' },
}

/**
 * An installment item's monthly payment worked out here, for an item whose outlook is not requested (a purchased one):
 * the price over the months, rounded half-up to the centavo, as the API splits it. Null when the price is too small to split.
 */
export const monthlyAmountOf = (item: WishlistItem): number | null => {
  if (item.installment_months == null) return null
  const split = trySplitInstallment(Math.round(item.estimated_cost * 100), item.installment_months)
  return split === null ? null : centavosToAmount(split.monthly)
}

/** "₱5,416.67/mo × 12 months", in the item's currency. */
export const installmentLine = (amount: number, currency: CurrencyCode, months: number) =>
  `${formatCurrency(amount, currency)}/mo \u00d7 ${months} months`
