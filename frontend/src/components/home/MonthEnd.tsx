import { Link } from '@tanstack/react-router'
import type { ReactNode } from 'react'
import { addDays } from '@tally-trace/shared'
import type { DashboardSnapshot } from '@tally-trace/shared'
import type { Kept } from '../../hooks/useKept'
import { useListedAccount } from '../../hooks/useListedAccount'
import { formatSigned } from '../../utils/amount'
import { shortDate } from '../../utils/calendarDay'
import type { CurrencyCode } from '../../utils/currency'
import { FxNotice } from '../FxNotice'
import { Skeleton } from '../Loading'
import { PanelMessage } from '../PanelMessage'
import { HomePanel } from './HomePanel'
import { LateLogos } from './LateLogos'

interface FigureProps {
  id: string
  label: ReactNode
  value: string
  color?: string
}

const Figure = ({ id, label, value, color = 'text-ink' }: FigureProps) => (
  <div className="flex min-h-11 items-center justify-between gap-3">
    <dt className="min-w-0 text-sm text-muted">{label}</dt>
    <dd className={`tnum shrink-0 text-sm font-medium whitespace-nowrap ${color}`} data-testid={id}>{value}</dd>
  </div>
)

const OUTLINE = (
  <div className="px-3 py-1 md:px-4" data-testid="month-end-outline" data-outline aria-busy="true">
    <span role="status" className="sr-only">Loading the month-end figures</span>
    <div className="divide-y divide-line">
      {Array.from({ length: 4 }, (_, i) => (
        <div key={i} className="flex min-h-11 items-center justify-between gap-3">
          <Skeleton className="h-4 w-2/5 rounded" />
          <Skeleton className="h-4 w-24 rounded" />
        </div>
      ))}
    </div>
    <div className="flex h-16 flex-col justify-center gap-2">
      <Skeleton className="h-3 w-full rounded" />
      <Skeleton className="h-3 w-3/5 rounded" />
    </div>
  </div>
)

/** What the rest of the month does to the cash there is now (STU-997), in the currency the page reads in. */
export function MonthEnd({ view, currency, tagged }: { view: Kept<DashboardSnapshot>; currency: CurrencyCode; tagged: boolean }) {
  const snapshot = view.data
  const listed = useListedAccount()
  const format = (amount: number) => formatSigned(amount, currency)
  // The backend's projection: month 0 runs from today to the 1st of next month, opening at available cash.
  // The scalars are the default currency only, so every figure is read from the selected currency's row.
  const nextPeriod = snapshot?.forecast_next_3_months[0]
  const nextPeriodRow = nextPeriod?.by_currency.find((r) => r.currency === currency)
  const closings = snapshot?.account_closings[0]?.by_currency.find((r) => r.currency === currency)
  const balanceRow = snapshot?.balances.by_currency.find((r) => r.currency === currency)

  const body = (snapshot: DashboardSnapshot) => {
    if (snapshot.balances.by_account.length === 0) {
      return <PanelMessage icon="accounts" title="Nothing to project yet" note="Figures show once you have an account." testId="month-end-none" />
    }
    return (
      <div className="px-3 pt-1 pb-3 md:px-4 md:pb-4">
        <dl className="divide-y divide-line" data-testid="projection">
          <Figure id="available-cash" label="Bank and shared accounts now" value={format(balanceRow?.available_cash ?? 0)} />
          {nextPeriodRow && (
            <>
              <Figure id="projected-income" label="Expected income" value={format(nextPeriodRow.income)} color="text-ok" />
              <Figure id="projected-net-flow" label="Net flow to month end" value={format(nextPeriodRow.net)} color={nextPeriodRow.net >= 0 ? 'text-ok' : 'text-danger'} />
              <div className="flex min-h-13 items-center justify-between gap-3">
                <dt className="min-w-0 text-sm font-semibold text-ink">Cash at month end</dt>
                <dd className={`tnum shrink-0 text-xl font-semibold whitespace-nowrap ${nextPeriodRow.closing_balance >= 0 ? 'text-ink' : 'text-danger'}`} data-testid="projected-balance">
                  {format(nextPeriodRow.closing_balance)}
                </dd>
              </div>
            </>
          )}
        </dl>
        <p className="border-t border-line pt-3 text-xs text-muted" data-testid="month-end-note">
          Bank and shared accounts now includes shared and Household accounts you can see. Cards, loans and accounts not in Forecast are left out. Cash at month end is that plus the rest of this month&apos;s planned flows.
          {tagged ? ' With a tag filter, only tagged events move the projection; balances stay whole.' : ''}
        </p>
        {closings && (closings.by_account.length > 0 || closings.unassigned_closing !== 0) && (
          <div className="pt-4" data-testid="account-closings">
            <h3 className="text-sm font-semibold text-ink">Closing balance by account</h3>
            <dl className="divide-y divide-line">
              {closings.by_account.map((closing) => (
                <Figure
                  key={closing.account_id}
                  id={`closing-${closing.account_id}`}
                  label={
                    <Link
                      to="/accounts/$accountId"
                      params={{ accountId: String(closing.account_id) }}
                      className="focus-ring flex min-h-11 items-center gap-2 underline-offset-2 hover:text-ink hover:underline"
                      data-testid={`closing-link-${closing.account_id}`}
                    >
                      <span className="line-clamp-2 min-w-0 wrap-anywhere">{closing.account_name ?? `Account ${closing.account_id}`}</span>
                      <LateLogos account={listed(closing.account_id)} />
                    </Link>
                  }
                  value={format(closing.closing_balance)}
                />
              ))}
              {closings.unassigned_closing !== 0 && <Figure id="closing-unassigned" label="Unassigned" value={format(closings.unassigned_closing)} />}
            </dl>
          </div>
        )}
      </div>
    )
  }

  // period_end is the 1st of the next month, which isn't in the period.
  const lastDay = nextPeriod && addDays(nextPeriod.period_end.slice(0, 10), -1)
  return (
    <HomePanel
      part="month-end"
      title="Month end"
      note={lastDay === undefined ? '' : `Projected to ${shortDate(lastDay)}`}
      view={view}
      failed="Couldn't load the month-end figures"
      outline={OUTLINE}
    >
      {(data) => (
        <>
          {body(data)}
          {/* Last, since it is about these totals: here it moves nothing else. */}
          <FxNotice fx={data.fx} className="border-t border-line p-3 md:p-4" />
        </>
      )}
    </HomePanel>
  )
}
