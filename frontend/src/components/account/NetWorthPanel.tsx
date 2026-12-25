// What all the accounts come to (STU-995), above the list on Accounts.
import { useMemo, useRef } from 'react'
import type { ReactNode } from 'react'
import { accountTotals } from '@tally-trace/shared'
import type { Account } from '../../store/api'
import { useCurrency } from '../../hooks/useCurrency'
import { useFittedText } from '../../hooks/useFittedText'
import { useSelectedCurrency } from '../../hooks/useSelectedCurrency'
import { balanceWords } from '../../utils/accountBalance'
import { balanceClass, formatBalance } from '../../utils/amount'
import { CurrencyControl } from '../CurrencyControl'
import { Skeleton } from '../Loading'

/** One of the two smaller figures. */
function Part({ label, testId, className = 'text-ink', children }: { label: string; testId: string; className?: string; children: string | undefined }) {
  return (
    <div className="min-w-0">
      <dt className="text-sm text-muted">{label}</dt>
      {children === undefined ? (
        <dd className="flex h-6.5 items-center"><Skeleton className="h-5 w-28 max-w-full" /></dd>
      ) : (
        <dd className={`tnum text-lg font-semibold whitespace-nowrap ${className}`} data-testid={testId} data-fit="amount">{children}</dd>
      )}
    </div>
  )
}

interface NetWorthPanelProps {
  /** Every active account, whatever the tag filter; undefined until they have been read. */
  accounts: readonly Account[] | undefined
  /** Shown in place of the figures when the accounts could not be read. */
  failure?: ReactNode
  tagged: boolean
}

export function NetWorthPanel({ accounts, failure, tagged }: NetWorthPanelProps) {
  const ref = useRef<HTMLElement>(null)
  useFittedText(ref)
  const { currencyCode: defaultCurrency } = useCurrency()
  const totals = useMemo(() => accounts && accountTotals(accounts, defaultCurrency), [accounts, defaultCurrency])
  const currencies = useMemo(() => totals?.map((row) => row.currency), [totals])
  const [currency, setCurrency] = useSelectedCurrency(currencies, defaultCurrency)
  // No account at all is nothing had and nothing owed. Accounts not read yet are not zero.
  const row = totals && (totals.find((r) => r.currency === currency) ?? { have: 0, owe: 0, net: 0 })
  const owe = row && balanceWords({ account_type: 'credit', balance: -row.owe, currency })
  return (
    <section ref={ref} className="card flex flex-col gap-4 p-4 md:p-5" aria-labelledby="net-worth-label" aria-busy={!row && !failure} data-testid="net-worth-panel">
      {failure ? (
        <>
          <h2 id="net-worth-label" className="text-sm text-muted">Net worth</h2>
          {failure}
        </>
      ) : (
        <div className="grid grid-cols-2 gap-x-5 gap-y-4 md:grid-cols-4 md:items-end">
          <div className="col-span-2 min-w-0">
            <h2 id="net-worth-label" className="text-sm text-muted">Net worth</h2>
            <div className="flex h-11 items-center">
              {row ? (
                <p className={`tnum w-full text-4xl leading-none font-semibold tracking-tight whitespace-nowrap ${balanceClass(row.net)}`} data-testid="accounts-net-worth" data-fit="lead">
                  {formatBalance(row.net, currency)}
                </p>
              ) : (
                <div className="w-full max-w-64" data-testid="accounts-net-worth-pending">
                  <span role="status" className="sr-only">Loading net worth</span>
                  <Skeleton className="h-9 w-full" />
                </div>
              )}
            </div>
          </div>
          <dl className="contents">
            <Part label="Have" testId="accounts-have" className={row && balanceClass(row.have)}>{row && formatBalance(row.have, currency)}</Part>
            <Part label={owe?.label === 'Paid ahead' ? 'Paid ahead' : 'Owe'} testId="accounts-owe">{owe?.text}</Part>
          </dl>
        </div>
      )}
      <CurrencyControl currencies={failure ? undefined : currencies} value={currency} onChange={setCurrency} compactOnPhone />
      {tagged && <p className="text-sm text-muted" data-testid="net-worth-whatever-tag">All your accounts, whatever the tag.</p>}
    </section>
  )
}
