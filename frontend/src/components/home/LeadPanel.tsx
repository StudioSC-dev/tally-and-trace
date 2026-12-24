// Home's lead (STU-994): current liquidity and net worth on the ground of the bars, how each has moved since a date,
// and the period's money under them.
import { useRef } from 'react'
import type { ReactNode } from 'react'
import { Link } from '@tanstack/react-router'
import type { BalanceCurrencyRow, DashboardComparison } from '@tally-trace/shared'
import { useFittedText } from '../../hooks/useFittedText'
import { formatSigned } from '../../utils/amount'
import { formatCurrency } from '../../utils/currency'
import type { CurrencyCode } from '../../utils/currency'
import { changeLine } from '../../utils/figureChange'
import type { ChangeLine } from '../../utils/figureChange'
import { Icon } from '../Icon'
import { Skeleton } from '../Loading'

/** A figure's shade on the dark ground: the bar's ink, or the red that reads there when it is below zero. */
const figureColour = (amount: number): string => (amount < 0 ? 'text-on-spine-danger' : 'text-ink')

function owedText(row: BalanceCurrencyRow | undefined, currency: CurrencyCode): string {
  const owed = Math.round(((row?.liquidity ?? 0) - (row?.total ?? 0)) * 100) / 100
  if (owed > 0) return `After ${formatCurrency(owed, currency)} owed on cards and loans`
  if (owed < 0) return `With ${formatCurrency(-owed, currency)} paid ahead on cards and loans`
  return 'Nothing owed on cards and loans'
}

/** The line under a figure. Its place is kept, one line high, whether or not there is anything to say. */
function Moved({ line, arrow, testId }: { line: ChangeLine | null; arrow: boolean; testId: string }) {
  return (
    <div className="min-h-5 text-sm leading-5 text-muted">
      {line && (
        <p data-testid={testId}>
          <span className="flex items-start gap-1">
            {arrow && line.direction && <Icon name={line.direction} />}
            {/* A new node when it becomes a sentence, so a size given to the figures does not stay on it. */}
            <span key={line.blocked ? 'sentence' : 'figures'} className="tnum min-w-0 flex-1 data-fit:whitespace-nowrap" data-fit={line.blocked ? undefined : 'line'}>{line.text}</span>
          </span>
          {line.householdLeftOut && <span className="block">Household-only accounts not included</span>}
        </p>
      )}
    </div>
  )
}

interface FigureProps {
  amount: number
  currency: CurrencyCode
  pending: boolean
  /** The test names: the figure's and its placeholder's. */
  testId: string
  pendingTestId: string
  /** Read out while the figure loads. */
  loading?: string
  fitAs: 'lead' | 'under-lead'
  /** The place's height and the text's size. */
  className: string
  textClassName: string
}

/** One of the two figures, in a place of fixed height, so a figure made smaller moves nothing. */
function Figure({ amount, currency, pending, testId, pendingTestId, loading, fitAs, className, textClassName }: FigureProps) {
  return (
    <div className={`flex items-center ${className}`}>
      {pending ? (
        <div data-testid={pendingTestId} className="h-full w-full max-w-64">
          {loading && <span role="status" className="sr-only">{loading}</span>}
          <Skeleton className="h-full w-full bg-spine-mark/20!" />
        </div>
      ) : (
        <p className={`tnum w-full font-semibold leading-none tracking-tight whitespace-nowrap ${textClassName} ${figureColour(amount)}`} data-testid={testId} data-fit={fitAs}>
          {formatSigned(amount, currency)}
        </p>
      )}
    </div>
  )
}

interface LeadPanelProps {
  currency: CurrencyCode
  /** The currency's balances; a currency without a row reads as zero. */
  row: BalanceCurrencyRow | undefined
  pending: boolean
  /** Shown in place of the figures when the balances could not be read. */
  failure: ReactNode
  noAccounts: boolean
  /** The comparison, only while it agrees with the figures on screen. */
  comparison: DashboardComparison | undefined
  tagged: boolean
  /** The period's heading and totals. */
  children: ReactNode
}

export function LeadPanel({ currency, row, pending, failure, noAccounts, comparison, tagged, children }: LeadPanelProps) {
  const ref = useRef<HTMLElement>(null)
  useFittedText(ref)

  const comparedDay = comparison?.status === 'compared' ? comparison.compared_day : null
  const compared = comparison?.by_currency.find((r) => r.currency === currency)
  const headline = comparison?.headline.find((r) => r.currency === currency)
  const lineFor = (figure: 'liquidity' | 'net_worth'): ChangeLine | null =>
    comparison && comparedDay && compared && !pending
      ? changeLine(compared[figure], headline?.[figure === 'liquidity' ? 'liquidity' : 'total'] ?? 0, comparedDay, comparison.today, currency)
      : null

  return (
    <section
      ref={ref}
      // Try again and its message, drawn for a light panel, take the dark ground's shades here.
      className="spine rounded p-5 text-ink shadow-panel md:p-7 [&_.button]:border-on-spine-muted [&_.button:hover:not(:disabled)]:border-on-spine [&_.button:hover:not(:disabled)]:bg-transparent [&_[role=alert]]:text-on-spine-danger"
      aria-labelledby="leading-figure-label"
      data-testid="leading-figure"
      data-onboarding="leading-figure"
    >
      <div className="grid grid-cols-1 gap-4 md:grid-cols-2 md:items-center md:gap-6 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)] lg:gap-10">
        <div className="min-w-0" aria-busy={pending}>
          <h2 id="leading-figure-label" className="label leading-5">Current liquidity</h2>
          {failure ? (
            <div className="my-2">{failure}</div>
          ) : (
            <>
              <Figure
                amount={row?.liquidity ?? 0}
                currency={currency}
                pending={pending}
                testId="leading-figure-amount"
                pendingTestId="leading-figure-pending"
                loading="Loading current liquidity"
                fitAs="lead"
                className="mt-2 h-8.5 md:h-14"
                textClassName="text-[2.125rem] md:text-[2.75rem] lg:text-[3.5rem]"
              />
              {!noAccounts && <div className="mt-2"><Moved line={lineFor('liquidity')} arrow={false} testId="liquidity-change" /></div>}
            </>
          )}
          {noAccounts ? (
            <p className="mt-1 text-sm text-muted" data-testid="lead-no-accounts">
              Add your first account to see this. <Link to="/accounts" className="text-ink underline underline-offset-2 focus-ring">Go to Accounts</Link>
            </p>
          ) : (
            <p className="mt-1 text-sm text-muted">All the money you can use now: banks, shared accounts, e-wallets and cash</p>
          )}
        </div>
        <div className="min-w-0 border-t border-spine-mark/15 pt-4 md:border-t-0 md:border-l md:pt-0 md:pl-6 lg:pl-10" aria-busy={pending}>
          <h2 className="label leading-5">Net worth</h2>
          {!failure && (
            <>
              <Figure
                amount={row?.total ?? 0}
                currency={currency}
                pending={pending}
                testId="net-worth"
                pendingTestId="net-worth-pending"
                fitAs="under-lead"
                className="mt-1 h-6 md:h-7.5"
                textClassName="text-2xl md:text-[1.875rem]"
              />
              {!noAccounts && (
                <div className="mt-2">
                  <Moved line={lineFor('net_worth')} arrow testId="net-worth-change" />
                  <div className="min-h-5 text-sm leading-5 text-muted">
                    {!pending && <p className="tnum whitespace-nowrap" data-testid="owed" data-fit="line">{owedText(row, currency)}</p>}
                  </div>
                </div>
              )}
            </>
          )}
          <p className="mt-1 text-sm text-muted">Based on accounts in T&amp;T. Doesn&apos;t include your car, property or investments.</p>
        </div>
      </div>
      <div className="mt-5 border-t border-spine-mark/15 pt-4">
        {children}
        {tagged && <p className="mt-2 text-sm text-muted">In, Out and Net follow the tag. The two figures above are for all your accounts.</p>}
      </div>
    </section>
  )
}
