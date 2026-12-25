import { LoadFailed, Outline, RefreshNotice } from '../components/Kept'
import { useKept } from '../hooks/useKept'
import { viewKey } from '../store/visitCache'
import { Link, useNavigate } from '@tanstack/react-router'
import { useAddress } from '../hooks/useAddress'
import { useEffect, useRef, useState } from 'react'
import { useAuth } from '../contexts/AuthContext'
import { useCurrency } from '../hooks/useCurrency'
import { formatCurrency } from '../utils/currency'
import type { CurrencyCode } from '../utils/currency'
import { apiErrorStatus } from '../utils/apiError'
import { amountSign, formatAmount, formatSigned } from '../utils/amount'
import { estimateText, estimateTitle } from '../utils/fx'
import { CurrencyControl } from '../components/CurrencyControl'
import { useSelectedCurrency } from '../hooks/useSelectedCurrency'
import { FxNotice } from '../components/FxNotice'
import { ShortfallBanner } from '../components/ShortfallBanner'
import { useGetForecastTimelineQuery } from '../store/api'
import type { ChosenBy } from '../components/forecast/BalanceChart'
import { ChartSpace } from '../components/forecast/ChartSpace'
import { DayLine } from '../components/forecast/DayLine'
import { useArrival } from '../components/forecast/arrival'
import { useChartFile } from '../components/forecast/chartFile'
import { TagFilter } from '../components/TagFilter'
import { PageHeader } from '../components/PageHeader'
import { SegmentedControl } from '../components/SegmentedControl'

import { overflowPullsFrom, timelineEventAccountLabel, timelineEventAmount, timelineEventName } from '@tally-trace/shared'
import type { CashflowTimelineEvent, LimitedTimelineEvent } from '@tally-trace/shared'
import { readForecast } from '../addresses/forecast'

const longDate = (iso: string | null) => {
  if (!iso) return '—'
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return iso
  return new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' }).format(d)
}

/** The chart's name for a screen reader. The period ends on the last day there is a balance for. */
const chartName = (days: readonly { date: string }[]) =>
  `Balance and money in and out from ${longDate(days[0]?.date ?? null)} to ${longDate(days[days.length - 1]?.date ?? null)}. The same figures are in the Scheduled items table.`

// The id an overflow move names: a limited event's public id, else its event id.
const timelineEventId = (e: CashflowTimelineEvent | LimitedTimelineEvent) => (e.view === 'limited' ? e.public_id : e.event_id)

const DAY_OPTIONS = [30, 60, 90] as const

// A pinned request the API refuses (the account is no longer usable) falls back to pooled.
const PIN_REFUSALS: readonly number[] = [400, 404]
const isPinRefusal = (error: unknown) => PIN_REFUSALS.includes(apiErrorStatus(error) ?? 0)

export function ForecastPage() {
  const { isAuthenticated, isLoading: authLoading, user, refreshUser } = useAuth()
  const navigate = useNavigate()
  const { currencyCode: defaultCurrency } = useCurrency()
  const [choices, choose] = useAddress('/forecast', readForecast)
  const days: (typeof DAY_OPTIONS)[number] = choices.days ?? 60
  const selectedTag = choices.tag
  // The main account opens by default.
  const scope: 'main' | 'all' = choices.scope ?? 'main'
  const setDays = (next: (typeof DAY_OPTIONS)[number]) => choose({ days: next === 60 ? undefined : next })
  const setSelectedTag = (tag: number | undefined) => choose({ tag })
  const setScope = (next: 'main' | 'all') => choose({ scope: next === 'all' ? next : undefined })
  const [refusedPin, setRefusedPin] = useState<number | null>(null)
  const [mainName, setMainName] = useState<string | null>(null)
  const pinnedId = user?.main_account_id ?? null
  const accountId = pinnedId !== null && scope === 'main' && refusedPin !== pinnedId ? pinnedId : undefined
  const pinLost = refusedPin !== null && (pinnedId === null || pinnedId === refusedPin)

  useEffect(() => {
    if (!authLoading && !isAuthenticated) {
      navigate({ to: '/login', search: { message: undefined } })
    }
  }, [isAuthenticated, authLoading, navigate])

  const args = {
    horizon: `${days}d` as const,
    ...(selectedTag !== undefined ? { tag: selectedTag } : {}),
    ...(accountId !== undefined ? { account_id: accountId } : {}),
  }
  const query = useGetForecastTimelineQuery(args, { skip: !isAuthenticated, refetchOnMountOrArgChange: true })
  const { error } = query
  // A pinned account's views share a prefix, so a refusal drops every range and tag of it.
  const pinPrefix = accountId !== undefined ? `forecast/pinned:${accountId}:` : undefined
  const view = useKept(
    pinPrefix !== undefined ? `${pinPrefix}${viewKey('timeline', args)}` : viewKey('forecast/timeline', args),
    query,
    pinPrefix !== undefined ? { refusals: PIN_REFUSALS, dropPrefix: pinPrefix } : {},
  )
  const kept = view.data
  // Only a response for the scope on screen: never a stale pooled or pinned one.
  const data = kept && (kept.account?.account_id ?? undefined) === accountId ? kept : undefined
  const refused = accountId !== undefined && isPinRefusal(error)
  const scopeName = data?.account?.account_name ?? null

  useEffect(() => {
    if (!refused || accountId === undefined) return
    setRefusedPin(accountId)
    void refreshUser()
  }, [refused, accountId, refreshUser])

  useEffect(() => {
    if (scopeName) setMainName(scopeName)
  }, [scopeName])

  // The currency control stays while another range or tag loads.
  const currenciesRef = useRef<CurrencyCode[] | undefined>(undefined)
  if (data) currenciesRef.current = data.currencies
  const currencies = data?.currencies ?? currenciesRef.current
  const [currency, setCurrency] = useSelectedCurrency(currencies, defaultCurrency)
  const format = (amount: number) => formatSigned(amount, currency)
  const row = data?.by_currency.find((r) => r.currency === currency)
  // Funding shortfalls in every currency, whichever one is selected.
  const fundingShortfalls = data?.by_currency.flatMap((r) => r.account_shortfalls.map((sf) => ({ ...sf, currency: r.currency }))) ?? []
  // Pinned: a row an overflow move covers says where the money would come from. A pull
  // out of the account has no row of its own here, so those are listed above the table.
  const overflowNotes = new Map<string, string>()
  const overflowPulls = data?.account && row ? overflowPullsFrom(row.overflow_moves, data.account.account_id) : []
  if (data?.account && row) {
    for (const m of row.overflow_moves) {
      if (m.to_account_id !== data.account.account_id) continue
      const note = `covered by ${m.from_account_name ?? 'overflow'}`
      if (m.event_id === undefined) continue
      const key = m.event_id
      overflowNotes.set(key, overflowNotes.has(key) ? `${overflowNotes.get(key)}; ${note}` : note)
    }
  }

  const failed = !data && view.phase === 'error' && !refused
  const file = useChartFile()
  const arrived = useArrival(failed ? 'failed' : !data ? 'picture' : !row ? 'none' : file.Chart ? 'chart' : file.failed ? 'failed' : 'picture')

  // The day being read in the chart. It belongs to the figures it was chosen in: other ones start with none.
  const figures = viewKey(currency, args)
  const [reading, setReading] = useState<{ figures: string; day: string; by: ChosenBy } | null>(null)
  if (reading && reading.figures !== figures) setReading(null)
  const readDay = (day: string | null, by: ChosenBy) => setReading(day === null ? null : { figures, day, by })

  if (!isAuthenticated) return null

  // A converted event reads "≈ PHP 4,640.00 (USD 80.00)"; a limited one has no labels to show.
  const signedEvent = (e: CashflowTimelineEvent | LimitedTimelineEvent) => {
    const amount = timelineEventAmount(e)
    return `${amountSign(amount, currency)}${e.view === 'limited' ? format(Math.abs(amount)) : estimateText(Math.abs(amount), currency, e)}`
  }

  const dayLine = () => {
    if (!data || !row) return null
    const chosen = reading?.figures === figures ? row.daily_balances?.find(({ date }) => date.slice(0, 10) === reading.day) : undefined
    if (!chosen) return <DayLine date={`Today, ${longDate(data.window_start)}`} balance={format(row.opening_balance)} items={null} announce={false} />
    const events = row.events.filter((e) => e.date.slice(0, 10) === reading?.day)
    const lowest = Math.min(...events.map((e) => e.running_balance))
    return (
      <DayLine
        date={longDate(chosen.date)}
        balance={format(chosen.balance)}
        asLowAs={lowest < chosen.balance ? format(lowest) : undefined}
        items={events.map((e) => ({ name: timelineEventName(e), amount: signedEvent(e), title: e.view === 'limited' ? undefined : estimateTitle(e) }))}
        announce={reading?.by !== 'mouse'}
      />
    )
  }

  return (
    <div className="page">
      <PageHeader title="Forecast">
        <TagFilter value={selectedTag} onChange={setSelectedTag} />
        {pinnedId !== null && !pinLost ? (
          <SegmentedControl
            strip
            className="flex space-x-1 p-1 self-start"
            aria-label="Accounts"
            data-testid="timeline-scope"
            options={[
              { value: 'main' as const, label: `Main: ${mainName ?? 'account'}` },
              { value: 'all' as const, label: 'All cash accounts' },
            ]}
            value={scope}
            onChange={setScope}
            segmentClassName="px-4 py-1.5 text-sm"
          />
        ) : (
          <Link to="/settings" className="text-sm text-muted hover:text-ink hover:underline">
            Pin a main account in Settings
          </Link>
        )}
        <CurrencyControl currencies={currencies} value={currency} onChange={setCurrency} />
        <SegmentedControl
          strip
          className="flex space-x-1 p-1"
          aria-label="Days ahead"
          options={DAY_OPTIONS.map((d) => ({ value: d, label: `${d} days` }))}
          value={days}
          onChange={setDays}
          segmentClassName="px-4 py-1.5 text-sm"
        />
      </PageHeader>
      <p className="text-sm text-muted">
        Running balance walked in date order. It surfaces the trough before payday, not just the month-end total.
      </p>

      {pinLost && (
        <p className="text-sm text-muted" role="status" data-testid="main-account-lost">
          Your main account is no longer available; showing all cash accounts.
        </p>
      )}

      <RefreshNotice of={[{ ...view, data }]} />

      {!data && !failed ? (
        <Outline label="Loading the cash-flow timeline" rows={5} testId="forecast-outline" />
      ) : !data ? (
        <LoadFailed
          message="Could not load the cash-flow timeline."
          onRetry={view.retry}
          retrying={view.retrying}
          className="card p-6"
        />
      ) : !row ? (
        <>
          <ShortfallBanner rows={data.by_currency} selected={currency} days={days} accountName={data.account ? scopeName : undefined} />
          <FxNotice fx={data.fx} />
          <div className="card p-6 text-sm text-muted">No {currency} cash is projected in this window.</div>
        </>
      ) : (
        <>
          <ShortfallBanner rows={data.by_currency} selected={currency} days={days} accountName={data.account ? scopeName : undefined} />
          <FxNotice fx={data.fx} />

          {/* Chart */}
          <div className="card p-4 sm:p-6">
            {dayLine()}
            <div className="mt-3">
              <ChartSpace
                file={file}
                currency={currency}
                opening={row.opening_balance}
                days={row.daily_balances ?? []}
                lowest={row.lowest_balance}
                lowestOn={row.trough_date}
                bars={{ groups: row.groups ?? [], by: data.grouping ?? 'day' }}
                reading={{ label: chartName(row.daily_balances ?? []), day: reading?.day ?? null, onDay: readDay }}
                onDrawn={arrived}
              />
            </div>
            <dl className="mt-4 grid grid-cols-2 sm:grid-cols-4 gap-3">
              {[
                { label: data.account ? `Opening · ${scopeName ?? 'account'}` : 'Opening', value: row.opening_balance, color: 'text-ink' },
                { label: 'Lowest (trough)', value: row.lowest_balance, color: row.lowest_balance < 0 ? 'text-danger' : 'text-ink' },
                { label: `Close (${days}d)`, value: row.closing_balance, color: row.closing_balance < 0 ? 'text-danger' : 'text-ok' },
                { label: 'Net change', value: row.closing_balance - row.opening_balance, color: row.closing_balance - row.opening_balance >= 0 ? 'text-ok' : 'text-danger' },
              ].map(({ label, value, color }) => (
                <div key={label} className="rounded bg-sunken/50 py-3 px-3">
                  <dt className="text-xs text-muted">{label}</dt>
                  <dd className={`text-base font-semibold ${color}`}>{format(value)}</dd>
                </div>
              ))}
            </dl>
          </div>

          {/* Account funding shortfalls (UC1) */}
          {fundingShortfalls.length > 0 && (
            <div className="card">
              <div className="p-4 sm:p-6 border-b border-line">
                <h2 className="text-lg font-semibold text-ink">Funding shortfalls</h2>
                <p className="text-sm text-muted">
                  Bills where the account you pay from can't cover them (even after overflow). You'd need to move money in first.
                </p>
              </div>
              <ul className="divide-y divide-line/50">
                {fundingShortfalls.map((s, i) => (
                  <li key={`${s.currency}-${s.account_id}-${i}`} className="p-4 sm:px-6 flex items-center justify-between gap-4">
                    <div className="min-w-0">
                      <p className="font-medium text-ink truncate">{s.name}</p>
                      <p className="text-xs text-muted">
                        {longDate(s.date)} · from {s.account_name ?? 'account'}
                        {s.overflow_used > 0 ? ` · ${formatCurrency(s.overflow_used, s.currency)} pulled from overflow` : ''}
                      </p>
                    </div>
                    <p className="text-sm font-semibold text-warn shrink-0">short {formatCurrency(s.short_amount, s.currency)}</p>
                  </li>
                ))}
              </ul>
            </div>
          )}

          {/* Event table (the accessible table view of the chart) */}
          <div className="card">
            <div className="p-4 sm:p-6 border-b border-line flex items-center justify-between">
              <h2 className="text-lg font-semibold text-ink">Scheduled items</h2>
              <span className="badge badge-info">{row.events.length}</span>
            </div>
            {overflowPulls.length > 0 && (
              <section className="p-4 sm:p-6 border-b border-line" aria-labelledby="overflow-pulls-heading" data-testid="timeline-overflow-pulls">
                <h3 id="overflow-pulls-heading" className="text-sm font-semibold text-ink">Overflow pulls from this account</h3>
                <p className="text-xs text-muted mt-1">Not in the running balance below, which would be lower by each amount from its date on.</p>
                <ul className="mt-2 space-y-1 text-sm">
                  {overflowPulls.map((m, i) => (
                    <li key={`${m.date}-${m.to_account_id}-${i}`} className="flex flex-wrap gap-x-2">
                      <span className="text-muted">{longDate(m.date)}</span>
                      <span className="font-medium text-danger">{formatAmount('negative', m.amount, currency)}</span>
                      <span className="text-body">to {m.to_account_name ?? 'another account'} ({m.name})</span>
                    </li>
                  ))}
                </ul>
              </section>
            )}
            {row.events.length === 0 ? (
              <p className="p-4 sm:p-6 text-sm text-muted">No income or payables scheduled in this window.</p>
            ) : (
              <div className="overflow-x-auto rounded-b-[calc(var(--radius)_-_1px)]">
                <table className="min-w-full divide-y divide-line text-sm">
                  <thead>
                    <tr className="text-left text-xs font-semibold text-muted">
                      <th className="py-3 px-4 sm:px-6">Date</th>
                      <th className="py-3 px-4">Item</th>
                      <th className="py-3 px-4">Account</th>
                      <th className="py-3 px-4 text-right">Amount</th>
                      <th className="py-3 px-4 sm:px-6 text-right">Running balance</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-line/50">
                    {row.events.map((e, i) => (
                      <tr key={e.view === 'limited' ? e.public_id : `${e.source}-${e.source_id}-${i}`} className="hover:bg-sunken/50 transition-colors duration-150">
                        <td className="py-3 px-4 sm:px-6 whitespace-nowrap text-muted">{longDate(e.date)}</td>
                        <td className="py-3 px-4 text-ink">
                          {timelineEventName(e)}
                          {overflowNotes.has(timelineEventId(e)) && (
                            <span className="block text-xs text-muted" data-testid="timeline-overflow-note">{overflowNotes.get(timelineEventId(e))}</span>
                          )}
                        </td>
                        <td className="py-3 px-4 text-muted" data-testid="timeline-account">{timelineEventAccountLabel(e)}</td>
                        <td className={`py-3 px-4 text-right font-medium ${timelineEventAmount(e) >= 0 ? 'text-ok' : 'text-danger'}`}>
                          <span title={e.view === 'limited' ? undefined : estimateTitle(e)} data-testid="timeline-amount">{signedEvent(e)}</span>
                        </td>
                        <td className={`py-3 px-4 sm:px-6 text-right font-semibold ${e.running_balance < 0 ? 'text-danger' : 'text-ink'}`}>
                          {format(e.running_balance)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </>
      )}
    </div>
  )
}
