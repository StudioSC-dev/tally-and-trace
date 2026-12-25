// The bills whose own account can't pay them on their day (STU-991), in every currency.
import type { Account, AccountShortfall } from '@tally-trace/shared'
import { formatCurrency } from '../../utils/currency'
import type { CurrencyCode } from '../../utils/currency'
import { AccountMark } from '../bankLogo/BankMark'

interface Props {
  shortfalls: readonly (AccountShortfall & { currency: CurrencyCode })[]
  /** The accounts whose logos show. One that is not among them has none. */
  accounts: ReadonlyMap<number, Account>
  date: (iso: string) => string
}

export function FundingShortfalls({ shortfalls, accounts, date }: Props) {
  if (shortfalls.length === 0) return null
  return (
    <div className="card" data-testid="funding-shortfalls">
      <div className="border-b border-line p-4 sm:p-6">
        <h2 className="text-lg font-semibold text-ink">Bills their account can&apos;t cover on the day</h2>
        <p className="text-sm text-muted">This is after overflow. You&apos;d need to move money in first.</p>
      </div>
      <ul className="divide-y divide-line/50">
        {shortfalls.map((s, i) => (
          <li key={`${s.currency}-${s.account_id}-${i}`} className="flex items-center justify-between gap-4 p-4 sm:px-6" data-testid="funding-shortfall">
            <div className="flex min-w-0 items-center gap-3">
              <span className="flex w-11 shrink-0 justify-center"><AccountMark account={accounts.get(s.account_id)} size="meta" /></span>
              <div className="min-w-0">
                <p className="font-medium text-ink wrap-anywhere" data-testid="funding-name">{s.name || 'An item'}</p>
                <p className="text-xs text-muted wrap-anywhere" data-testid="funding-from">
                  {date(s.date)} · from {s.account_name ?? 'account'}
                  {s.overflow_used > 0 ? ` · ${formatCurrency(s.overflow_used, s.currency)} pulled from overflow` : ''}
                </p>
              </div>
            </div>
            <p className="shrink-0 text-sm font-semibold text-warn" data-testid="funding-amount">short {formatCurrency(s.short_amount, s.currency)}</p>
          </li>
        ))}
      </ul>
    </div>
  )
}
