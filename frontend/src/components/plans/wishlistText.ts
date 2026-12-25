import { centavosToAmount, trySplitInstallment } from '@tally-trace/shared'
import type { WishlistCheckStatus, WishlistFreeFlowRow, WishlistOutlook, WishlistPlanItem } from '@tally-trace/shared'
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

const centavos = (amount: number) => Math.round(amount * 100)

/**
 * Whether an outlook is about the item on screen: every term of the item that it repeats is the same. Its price is
 * rounded to the centavo and it says null where an item may leave a field out. It doesn't name the account.
 */
export const isOutlookOf = (outlook: WishlistOutlook, item: WishlistItem): boolean => {
  const { basis } = outlook.disposable_check
  return (
    outlook.item_id === item.id &&
    centavos(outlook.estimated_cost) === centavos(item.estimated_cost) &&
    outlook.currency === item.currency &&
    outlook.payment_plan === item.payment_plan &&
    (outlook.installment_months ?? null) === (item.installment_months ?? null) &&
    // An urgent need is judged by net flow, a want by free flow.
    (basis == null || (basis === 'net_flow') === (item.priority === 'critical'))
  )
}

/** "₱5,416.67/mo × 12 months", in the item's currency. */
export const installmentLine = (amount: number, currency: CurrencyCode, months: number) =>
  `${formatCurrency(amount, currency)}/mo \u00d7 ${months} months`

/** How an item is paid: "In full", or its monthly payment, worked out here so that a row needs no request. */
export const paymentText = (item: WishlistItem): string => {
  if (item.payment_plan !== 'installment') return 'In full'
  const monthly = monthlyAmountOf(item)
  return monthly !== null && item.installment_months != null ? installmentLine(monthly, item.currency as CurrencyCode, item.installment_months) : `${item.installment_months ?? ''} months`
}

/** A queued item's date, or the note that stands in for it: its own, else the queue's. */
export const planWhen = (planned: WishlistPlanItem): { date: string | null; note: string; settled: boolean } => {
  // Only a `dated` item has a date; a status the API did not send is read as the older answer, which dated by the field alone.
  const date = !planned.projection_status || planned.projection_status === 'dated' ? planned.estimated_purchase_date : null
  return {
    date: date ? `~${longDate(date)} \u00b7 ${planned.cumulative_months} mo` : null,
    note: planned.note ?? planned.projection_note ?? planned.queue_note ?? 'No date yet',
    settled: planned.projection_status === 'paid_from_savings',
  }
}

/**
 * The month's net flow if the item were bought now, and what it is without. The server says it for an urgent need; for
 * a want it is the same subtraction. Null without a net flow in the item's currency.
 */
export const netFlowAfter = (planned: WishlistPlanItem, flow: WishlistFreeFlowRow | undefined): { amount: number; before: number | null } | null => {
  const before = flow?.status === 'ok' ? flow.net_flow : null
  if (planned.net_flow_after != null) return { amount: planned.net_flow_after, before }
  if (before === null || planned.priority === 'critical') return null
  return { amount: (Math.round(before * 100) - Math.round(planned.estimated_cost * 100)) / 100, before }
}
