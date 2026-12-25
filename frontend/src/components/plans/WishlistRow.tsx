import type { Account, WishlistPlanItem } from '@tally-trace/shared'
import type { WishlistItem } from '../../store/api'
import { useTopBar } from '../../hooks/useTopBar'
import { formatCurrency } from '../../utils/currency'
import type { CurrencyCode } from '../../utils/currency'
import { RowAccountMark } from '../bankLogo/BankMark'
import { Icon } from '../Icon'
import { StatusText } from '../StatusText'
import { DueButton } from '../due/DueButton'
import { dueRowOpenerClass } from '../transactions/dueRowOpener'
import { DueRowTitle } from '../transactions/DueRowTitle'
import { PRIORITY_BADGE, PRIORITY_DOT, longDate, paymentText, planWhen } from './wishlistText'

/** The item's level, as a dot and a word. */
export function Priority({ item }: { item: WishlistItem }) {
  return (
    <span className={`inline-flex items-center gap-1.5 whitespace-nowrap font-medium capitalize ${PRIORITY_BADGE[item.priority]}`}>
      <span aria-hidden className={`h-1.5 w-1.5 shrink-0 rounded-full ${PRIORITY_DOT[item.priority]}`} />
      {item.priority}
    </span>
  )
}

/** When the plan says it can be bought, or why it has no date. */
export function PlanWhen({ planned }: { planned: WishlistPlanItem }) {
  const { date, note, settled } = planWhen(planned)
  return date !== null ? (
    <span className="text-muted" data-testid="plan-date">{date}</span>
  ) : (
    <span className={`break-words ${settled ? 'text-muted' : 'text-warn'}`} data-testid="plan-note">{note}</span>
  )
}

/** What it is paid with: the plan, and under it the account with its bank's logo. */
export function Payment({ item, account }: { item: WishlistItem; account: Account | undefined }) {
  return (
    <>
      <span data-testid={item.payment_plan === 'installment' ? 'installment-line' : 'payment-line'}>{paymentText(item)}</span>
      {account && (
        <span className="flex min-w-0 items-center gap-1.5 text-muted" data-testid="payment-account">
          <RowAccountMark account={account} className="shrink-0" />
          <span className="min-w-0 break-words">{account.name}</span>
        </span>
      )}
    </>
  )
}

interface Props {
  item: WishlistItem
  account: Account | undefined
  /** Its place in the save-up queue; undefined for one paid by installments or already bought. */
  planned: WishlistPlanItem | undefined
  /** It is being marked as purchased. */
  saving: boolean
  /** Why that was refused, when it was. */
  error: string | null
  onOpen: () => void
  onTogglePurchased: () => void
}

/**
 * One wishlist item as a row (STU-993), laid out as the due row is. It has one action, and the rest is in the item it
 * opens. On a phone "Mark purchased" is a check beside the amount, and "Not purchased" keeps its words.
 */
export function WishlistRow({ item, account, planned, saving, error, onOpen, onTogglePurchased }: Props) {
  const wide = useTopBar()
  const payment = <Payment item={item} account={account} />
  const button = (iconOnly: boolean) => (
    <DueButton
      label={item.is_purchased ? 'Not purchased' : 'Mark purchased'}
      testId="wishlist-purchase"
      name={item.name}
      state={saving ? { phase: 'saving' } : { phase: 'ready' }}
      disabled={false}
      iconOnly={iconOnly}
      onPress={onTogglePurchased}
    />
  )
  const notes = (
    <>
      {planned && <p className="text-xs"><PlanWhen planned={planned} /></p>}
      {error && <p role="alert" className="text-sm text-danger" data-testid="purchase-error">{error}</p>}
    </>
  )
  const underneath = !wide && item.is_purchased

  return (
    <li
      className={`grid min-h-16 max-md:not-first:min-h-[calc(4rem+1px)] grid-cols-[2.5rem_minmax(0,1fr)_auto_2.75rem] items-center gap-x-3 px-3 py-2 md:min-h-14 md:grid-cols-[2.5rem_minmax(0,1fr)_minmax(0,14rem)_minmax(6.5rem,auto)_minmax(8.5rem,auto)] md:px-4 ${dueRowOpenerClass(onOpen)}`}
      data-testid={`wishlist-item-${item.id}`}
      data-purchased={item.is_purchased || undefined}
    >
      <span className="flex size-10 shrink-0 items-center justify-center self-start rounded bg-sunken text-body md:self-center">
        <Icon name="wishlist" />
      </span>

      <div className="min-w-0">
        <DueRowTitle onOpen={onOpen} className="text-sm font-medium break-words text-ink" data-testid="wishlist-name">
          <span className="line-clamp-2">{item.name}</span>
        </DueRowTitle>
        <p className="flex min-w-0 flex-wrap items-center gap-x-3 text-xs text-muted">
          <Priority item={item} />
          {item.target_date && <span>Target {longDate(item.target_date)}</span>}
        </p>
        {item.is_purchased && (
          <StatusText tone="ok" data-testid="wishlist-purchased">{item.purchased_at ? `Purchased ${longDate(item.purchased_at)}` : 'Purchased'}</StatusText>
        )}
        {wide && notes}
      </div>

      {wide && <div className="flex min-w-0 flex-col text-sm text-body">{payment}</div>}

      <p className={`text-right text-sm font-semibold text-ink ${underneath ? 'col-span-2' : ''}`} data-testid="wishlist-cost">
        {formatCurrency(item.estimated_cost, item.currency as CurrencyCode)}
      </p>

      {!underneath && <div className="flex justify-end">{button(!wide)}</div>}

      {!wide && (
        <div className="col-start-2 -col-end-1 flex min-w-0 flex-col text-xs text-body">
          {notes}
          {payment}
          {underneath && <span className="mt-2">{button(false)}</span>}
        </div>
      )}
    </li>
  )
}
