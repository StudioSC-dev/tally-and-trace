import { useId, useRef } from 'react'
import type { Account, WishlistCheckStatus, WishlistFreeFlowRow, WishlistPlanItem } from '@tally-trace/shared'
import { useGetWishlistOutlookQuery } from '../../store/api'
import type { WishlistItem } from '../../store/api'
import { useFirstRead } from '../../hooks/useFirstRead'
import { useKept } from '../../hooks/useKept'
import type { Kept } from '../../hooks/useKept'
import { viewKey } from '../../store/visitCache'
import { formatCurrency } from '../../utils/currency'
import type { CurrencyCode } from '../../utils/currency'
import { Button } from '../Button'
import { Dialog } from '../Dialog'
import { DialogHead } from '../DialogHead'
import { Icon } from '../Icon'
import { LoadFailed, Outline, RefreshNotice } from '../Kept'
import { StatusText } from '../StatusText'
import type { StatusTone } from '../StatusText'
import { Fact } from './Fact'
import { InstallmentOutlook } from './InstallmentOutlook'
import { Payment, PlanWhen, Priority } from './WishlistRow'
import { BUDGET_BADGE, CARD_BADGE, isOutlookOf, longDate, netFlowAfter } from './wishlistText'

interface Props {
  item: WishlistItem
  /** The list the item is read from. */
  list: Kept<WishlistItem[]>
  account: Account | undefined
  planned: WishlistPlanItem | undefined
  /** The month's figures in the item's currency, when the plan has them. */
  flow: WishlistFreeFlowRow | undefined
  saving: boolean
  error: string | null
  onClose: () => void
  onTogglePurchased: () => void
  onEdit: () => void
  onDelete: () => void
  /** Left out where no allocation can be made from it. */
  onCreateAllocation: ((kind: 'budget' | 'savings') => void) | undefined
}

/** Whether it fits, in a word, and the server's reason when it gives one. */
function Check({ check, badges, testId }: { check: { status: WishlistCheckStatus; reason?: string | null }; badges: Record<WishlistCheckStatus, { tone: StatusTone; text: string }>; testId: string }) {
  return (
    <>
      <StatusText tone={badges[check.status].tone} data-testid={testId}>{badges[check.status].text}</StatusText>
      {check.reason && <span className="text-xs text-muted">{check.reason}</span>}
    </>
  )
}

/**
 * One wishlist item in full (STU-993), with everything that can be done to it. Its outlook
 * (`GET /wishlist/:id/outlook`) is asked for here, as it opens, and nowhere else. One bought in full has none.
 * An edit makes it another question (the item's `updated_at`), so the checks of the item as it was never stand beside
 * the new terms. An answer about other terms than those on screen is ahead of the list: it waits for the list too.
 */
export function WishlistDetails({ item, list, account, planned, flow, saving, error, onClose, onTogglePurchased, onEdit, onDelete, onCreateAllocation }: Props) {
  const titleId = useId()
  const outlookId = useId()
  const closeRef = useRef<HTMLButtonElement>(null)
  const isInstallment = item.payment_plan === 'installment'
  const currency = item.currency as CurrencyCode
  const asks = !item.is_purchased || isInstallment
  const firstRead = useFirstRead(`wishlist/outlook:${item.id}`)
  const args = { id: item.id, updatedAt: item.updated_at ?? null }
  const view = useKept(viewKey('wishlist/outlook', args), useGetWishlistOutlookQuery(args, { skip: !asks, refetchOnMountOrArgChange: firstRead }))
  const outlook = view.data && isOutlookOf(view.data, item) ? view.data : undefined
  const listBehind = view.data !== undefined && !outlook
  const reading = view.retrying || (listBehind && list.retrying)
  const failed = asks && !outlook && (view.failed || view.refused || (listBehind && !reading))
  const retry = () => {
    view.retry()
    if (listBehind) list.retry()
  }
  const waiting = <span className="text-muted">{failed ? 'Not loaded' : 'Checking…'}</span>
  // A purchased item's checks compare nothing more: its installment already counts.
  const checked = !item.is_purchased
  const after = checked && planned ? netFlowAfter(planned, flow) : null
  const flowCurrency = (planned?.currency ?? item.currency) as CurrencyCode

  return (
    <Dialog values={null} onClose={onClose} closesOutside initialFocus={closeRef} aria-labelledby={titleId} overlayTestId="wishlist-details-overlay" data-testid="wishlist-details">
      <DialogHead>
        <div className="min-w-0 space-y-1">
          <h2 id={titleId} className="text-lg font-semibold break-words text-ink">{item.name}</h2>
          <p className="flex flex-wrap items-center gap-x-3 text-sm">
            <Priority item={item} />
            {item.is_purchased && <StatusText tone="ok">{item.purchased_at ? `Purchased ${longDate(item.purchased_at)}` : 'Purchased'}</StatusText>}
          </p>
        </div>
        <Button variant="secondary" ref={closeRef} onClick={onClose}>Close</Button>
      </DialogHead>

      <dl className="divide-y divide-line border-y border-line text-sm">
        <Fact label="Cost">{formatCurrency(item.estimated_cost, currency)}</Fact>
        <Fact label="Target date">{item.target_date ? longDate(item.target_date) : <span className="text-muted">Not set</span>}</Fact>
        {planned && <Fact label="When it fits"><PlanWhen planned={planned} /></Fact>}
        <Fact label="Payment"><Payment item={item} account={account} /></Fact>
        {after && (
          <Fact label="Net flow if bought this month">
            <span data-testid="plan-net-flow-after">
              <span className={after.amount < 0 ? 'amount-negative' : undefined} data-testid="plan-net-flow-after-amount">{formatCurrency(after.amount, flowCurrency)}</span>
              {after.before !== null && (
                <>
                  {' '}
                  <span className="whitespace-nowrap">instead of {formatCurrency(after.before, flowCurrency)}</span>
                </>
              )}
            </span>
            {planned?.from_saving != null && (
              <span className={`text-xs ${planned.from_saving > 0 ? 'text-warn' : 'text-muted'}`} data-testid="plan-from-saving">
                {planned.from_saving > 0 ? `About ${formatCurrency(planned.from_saving, flowCurrency)} of it comes out of saving` : 'None of it comes out of saving'}
              </span>
            )}
          </Fact>
        )}
        {checked && <Fact label="Budget">{outlook ? <Check check={outlook.disposable_check} badges={BUDGET_BADGE} testId="budget-badge" /> : waiting}</Fact>}
        {checked && (outlook ? outlook.credit_check != null : account?.account_type === 'credit') && (
          <Fact label="Card limit">{outlook?.credit_check ? <Check check={outlook.credit_check} badges={CARD_BADGE} testId="card-badge" /> : waiting}</Fact>
        )}
        {item.notes && <Fact label="Notes">{item.notes}</Fact>}
      </dl>
      {item.url && (
        <p>
          <a href={item.url} target="_blank" rel="noreferrer" className="tap-target focus-ring inline-flex items-center gap-1 rounded text-sm text-ink underline">
            Link <Icon name="external-link" />
          </a>
        </p>
      )}

      <RefreshNotice of={[{ ...view, data: outlook }]} />
      {failed && <LoadFailed message="Couldn't load what fits" onRetry={retry} retrying={reading} stays testId="wishlist-outlook-failed" />}
      {isInstallment && (outlook ? <InstallmentOutlook id={outlookId} outlook={outlook} linked={item.installment_entry_id != null} /> : !failed && <Outline label="Loading the outlook" />)}

      {error && <p role="alert" className="text-sm text-danger" data-testid="purchase-error">{error}</p>}
      <div className="flex flex-wrap gap-2" data-testid="wishlist-details-actions">
        <Button variant="primary" onClick={onTogglePurchased} pending={saving}>{item.is_purchased ? 'Not purchased' : 'Mark purchased'}</Button>
        <Button variant="secondary" onClick={onEdit} disabled={saving}>Edit</Button>
        {onCreateAllocation && !item.is_purchased && (
          <>
            <Button variant="secondary" onClick={() => onCreateAllocation('savings')} disabled={saving}>Create savings goal</Button>
            <Button variant="secondary" onClick={() => onCreateAllocation('budget')} disabled={saving}>Create budget</Button>
          </>
        )}
        <Button variant="danger" onClick={onDelete} disabled={saving}>Delete</Button>
      </div>
    </Dialog>
  )
}
