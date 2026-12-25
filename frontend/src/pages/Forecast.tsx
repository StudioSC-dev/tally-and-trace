import { LoadFailed, RefreshNotice } from '../components/Kept'
import { useKept } from '../hooks/useKept'
import { viewKey } from '../store/visitCache'
import { Link, useNavigate } from '@tanstack/react-router'
import { useAddress } from '../hooks/useAddress'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useAuth } from '../contexts/AuthContext'
import { useCurrency } from '../hooks/useCurrency'
import { useManilaDay } from '../hooks/useManilaDay'
import type { CurrencyCode } from '../utils/currency'
import { apiErrorStatus } from '../utils/apiError'
import { isLong } from '../utils/calendarDay'
import { amountSign, formatAmount, formatSigned, formatWhole } from '../utils/amount'
import { figuresIn, usualBalance, whyNone } from '../utils/estimate'
import { estimateText, estimateTitle } from '../utils/fx'
import { CurrencyControl } from '../components/CurrencyControl'
import { useSelectedCurrency } from '../hooks/useSelectedCurrency'
import { useUsualSpending } from '../hooks/useUsualSpending'
import { FxNotice } from '../components/FxNotice'
import { EmptyState } from '../components/EmptyState'
import { AccountMark } from '../components/bankLogo/BankMark'
import { useGetAccountsQuery, useGetForecastTimelineQuery } from '../store/api'
import { ChartSpace } from '../components/forecast/ChartSpace'
import { DayLine } from '../components/forecast/DayLine'
import { ForecastFigures } from '../components/forecast/ForecastFigures'
import { PanelOutline, SentenceOutline } from '../components/forecast/ForecastOutline'
import { EndsToday, ForecastSentence, OtherShortfalls } from '../components/forecast/ForecastSentence'
import { FundingShortfalls } from '../components/forecast/FundingShortfalls'
import { OverflowPulls } from '../components/forecast/OverflowPulls'
import { ScheduledItems } from '../components/forecast/ScheduledItems'
import { NotIncluded, UsualSpending } from '../components/forecast/UsualSpending'
import { UsualWindow } from '../components/forecast/UsualWindow'
import type { UsualFigures } from '../components/forecast/UsualWindow'
import type { ReadBy } from '../components/forecast/ScheduledItems'
import { useArrival } from '../components/forecast/arrival'
import { HORIZONS, periodsFrom } from '../components/forecast/periods'
import type { Period } from '../components/forecast/periods'
import { useChartFile } from '../components/forecast/chartFile'
import { TagFilter } from '../components/TagFilter'
import { PageHeader } from '../components/PageHeader'
import { SegmentedControl } from '../components/SegmentedControl'

import { overflowPullsFrom, timelineEventAmount, timelineEventName } from '@tally-trace/shared'
import type { CashflowTimelineEvent, LimitedTimelineEvent } from '@tally-trace/shared'
import { readForecast } from '../addresses/forecast'

const longDate = (iso: string | null) => {
  if (!iso) return '—'
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return iso
  return new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' }).format(d)
}

/** The chart's name for a screen reader. The period ends on the last day there is a balance for. */
const chartName = (days: readonly { date: string }[], usual: boolean) =>
  `Balance and money in and out from ${longDate(days[0]?.date ?? null)} to ${longDate(days[days.length - 1]?.date ?? null)}${usual ? ', with usual spending counted. The scheduled' : '. The same'} figures are in the Scheduled items table.`

// The id an overflow move names: a limited event's public id, else its event id.
const timelineEventId = (e: CashflowTimelineEvent | LimitedTimelineEvent) => (e.view === 'limited' ? e.public_id : e.event_id)

/** The read Home's quick balances make, so coming from there asks for nothing more. */
const ACTIVE_ACCOUNTS = { is_active: true, limit: 1000 }

// A pinned request the API refuses (the account is no longer usable) falls back to pooled.
const PIN_REFUSALS: readonly number[] = [400, 404]
const isPinRefusal = (error: unknown) => PIN_REFUSALS.includes(apiErrorStatus(error) ?? 0)

export function ForecastPage() {
  const { isAuthenticated, isLoading: authLoading, user, refreshUser } = useAuth()
  const navigate = useNavigate()
  const { currencyCode: defaultCurrency } = useCurrency()
  const [choices, choose] = useAddress('/forecast', readForecast)
  const days: Period = choices.days ?? 60
  const manilaDay = useManilaDay()
  const selectedTag = choices.tag
  // The main account opens by default.
  const scope: 'main' | 'all' = choices.scope ?? 'main'
  const setDays = (next: Period) => choose({ days: next === 60 ? undefined : next })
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
    horizon: HORIZONS[days],
    // Always asked for, so the switch works at once.
    estimate: true as const,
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

  // Only for logos and the add button: the page works without them.
  const accountsQuery = useGetAccountsQuery(ACTIVE_ACCOUNTS, { skip: !isAuthenticated })
  const accounts = useMemo(() => new Map((accountsQuery.data?.items ?? []).map((a) => [a.id, a])), [accountsQuery.data])
  const accountsSettled = accountsQuery.data !== undefined || accountsQuery.isError
  const canAdd = useMemo(() => [...accounts.values()].some((a) => a.permissions.can_add_transactions), [accounts])

  // The currency control stays while another range or tag loads.
  const currenciesRef = useRef<CurrencyCode[] | undefined>(undefined)
  if (data) currenciesRef.current = data.currencies
  const currencies = data?.currencies ?? currenciesRef.current
  const [currency, setCurrency] = useSelectedCurrency(currencies, defaultCurrency)
  const format = (amount: number) => formatSigned(amount, currency)
  const row = data?.by_currency.find((r) => r.currency === currency)
  // Usual spending, in the currencies it counts for.
  const { counts, saving, toggle } = useUsualSpending(data)
  const usualIn = useMemo(
    () =>
      new Map(
        (data?.by_currency ?? []).flatMap((r) => {
          const own = counts(r.currency) ? figuresIn(data, r.currency) : null
          return own ? [[r.currency, usualBalance(r, own.balance)] as const] : []
        }),
      ),
    [data, counts],
  )
  const usual = usualIn.get(currency)
  const estimate = data?.estimate
  const spent = figuresIn(data, currency)?.spent
  const usualNow = useMemo<UsualFigures | null>(
    () => (data && spent && estimate ? { spent, estimate, account: data.account ? scopeName ?? 'your main account' : undefined, today: data.window_start } : null),
    [data, spent, estimate, scopeName],
  )
  // When the window last saved, until the forecast read after it is in: the figures here are from before it. A read that
  // was out by then ends first, and doesn't count.
  const [savedAt, setSavedAt] = useState<number | null>(null)
  const awaited = savedAt !== null && (query.isFetching || (query.startedTimeStamp ?? 0) < savedAt)
  if (savedAt !== null && !awaited && error === undefined) setSavedAt(null)
  // The window waits for them, and then keeps the figures it has. `old`: that read failed, so they are still from before.
  const [adjusting, setAdjusting] = useState<{ figures: UsualFigures | null; old: boolean } | null>(null)
  if (adjusting && !adjusting.figures && !awaited) setAdjusting(usualNow && { figures: usualNow, old: savedAt !== null && error !== undefined })
  // Every currency has the same days.
  const long = isLong(data?.by_currency[0]?.daily_balances?.length ?? 0)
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
  // No account counts in this currency. It waits for the accounts, so the button comes with its sentence.
  const bare = data !== undefined && (!row || (row.by_account.length === 0 && row.events.length === 0))
  const loading = !failed && (!data || (bare && !accountsSettled))
  const file = useChartFile()
  const arrived = useArrival(failed ? 'failed' : loading ? 'picture' : bare ? 'none' : file.Chart ? 'chart' : file.failed ? 'failed' : 'picture')

  // The day being read. It belongs to the figures it was chosen in: other ones start with none.
  const figures = viewKey(currency, args)
  const [reading, setReading] = useState<{ figures: string; day: string; by: ReadBy } | null>(null)
  if (reading && reading.figures !== figures) setReading(null)
  // A mouse leaving the chart clears only what a mouse passing over it chose.
  const readDay = useCallback(
    (day: string | null, by: ReadBy) => setReading((now) => (day !== null ? { figures, day, by } : by === 'mouse' && now?.by !== 'mouse' ? now : null)),
    [figures],
  )

  if (!isAuthenticated) return null

  // A converted event reads "≈ PHP 4,640.00 (USD 80.00)"; a limited one has no labels to show.
  const signedEvent = (e: CashflowTimelineEvent | LimitedTimelineEvent) => {
    const amount = timelineEventAmount(e)
    return `${amountSign(amount, currency)}${e.view === 'limited' ? format(Math.abs(amount)) : estimateText(Math.abs(amount), currency, e)}`
  }

  const mainAccount = pinnedId === null ? undefined : accounts.get(pinnedId)

  const dayLine = () => {
    if (!data || !row) return null
    const chosen = reading?.figures === figures ? row.daily_balances?.find(({ date }) => date.slice(0, 10) === reading.day) : undefined
    if (!chosen) return <DayLine date={`Today, ${longDate(data.window_start)}`} balance={format(row.opening_balance)} items={null} announce={false} />
    const events = row.events.filter((e) => e.date.slice(0, 10) === reading?.day)
    const usualDay = usual?.days.find(({ date }) => date.slice(0, 10) === reading?.day)
    const lowest = Math.min(...events.map((e) => e.running_balance))
    return (
      <DayLine
        date={longDate(chosen.date)}
        balance={format(chosen.balance)}
        usual={usualDay && formatWhole(usualDay.estimated, currency)}
        asLowAs={lowest < chosen.balance ? format(lowest) : undefined}
        items={events.map((e) => ({ name: timelineEventName(e), amount: signedEvent(e), title: e.view === 'limited' ? undefined : estimateTitle(e) }))}
        announce={reading?.by !== 'mouse'}
      />
    )
  }

  return (
    <div className="page">
      <PageHeader title="Forecast" stackOnPhone>
        {/* Its width never comes from the tags' names where they could push the header onto another line. */}
        <TagFilter value={selectedTag} onChange={setSelectedTag} className="min-w-32 flex-1 sm:w-40 sm:flex-none lg:w-auto lg:max-w-72" compact />
        {pinnedId !== null && !pinLost ? (
          <SegmentedControl
            strip
            className="flex max-w-full space-x-1 p-1"
            aria-label="Accounts"
            data-testid="timeline-scope"
            options={[
              {
                value: 'main' as const,
                label: (
                  <span className="flex min-w-0 items-center justify-center gap-2">
                    {/* The name beside it says whose logo it is. */}
                    <span aria-hidden="true" className="contents"><AccountMark account={mainAccount} size="meta" /></span>
                    <span className="truncate">Main: {mainName ?? mainAccount?.name ?? 'account'}</span>
                  </span>
                ),
              },
              { value: 'all' as const, label: 'All cash accounts' },
            ]}
            value={scope}
            onChange={setScope}
            segmentClassName="min-w-0 px-2 py-1.5 text-sm last:shrink-0 sm:max-w-72 sm:px-4"
          />
        ) : (
          <Link to="/settings" className="tap-target flex items-center text-sm text-muted hover:text-ink hover:underline">
            Pin a main account in Settings
          </Link>
        )}
      </PageHeader>

      <div className="flex min-h-11 flex-wrap items-center gap-2 sm:gap-3" data-testid="forecast-period">
        <SegmentedControl
          strip
          className="flex p-1 sm:space-x-1"
          aria-label="Days ahead"
          options={periodsFrom(manilaDay).map(({ value, name, short }) => ({
            value,
            label: (
              <>
                <span aria-hidden="true" className="sm:hidden">{short}</span>
                <span className="max-sm:sr-only">{name}</span>
              </>
            ),
          }))}
          value={days}
          onChange={setDays}
          segmentClassName="min-w-11 whitespace-nowrap px-1 py-1.5 text-[0.8125rem] sm:px-4 sm:text-sm"
        />
        <CurrencyControl currencies={currencies} value={currency} onChange={setCurrency} segmentClassName="px-2 py-1.5 text-sm sm:px-4" compactOnPhone phoneSegments={1} />
      </div>

      {pinLost && (
        <p className="text-sm text-muted" role="status" data-testid="main-account-lost">
          Your main account is no longer available; showing all cash accounts.
        </p>
      )}

      <RefreshNotice of={[{ ...view, data }]} />

      {loading ? (
        <div className="space-y-8" data-testid="forecast-outline" data-outline aria-busy="true">
          <span role="status" className="sr-only">Loading the forecast</span>
          <SentenceOutline account={accountId !== undefined} />
          <PanelOutline />
        </div>
      ) : !data ? (
        <LoadFailed message="Couldn't load the forecast" onRetry={view.retry} retrying={view.retrying} className="card p-6" />
      ) : !row || bare ? (
        <>
          <OtherShortfalls rows={data.by_currency} currency={currency} usual={usualIn} />
          <EmptyState
            message="Not enough to forecast yet"
            action={canAdd ? { label: 'Add your pay or a bill', onClick: () => void navigate({ to: '/allocations', state: { addRecurring: true } }) } : undefined}
          />
          {data.ends_today && <p className="text-sm text-muted"><EndsToday /></p>}
          <NotIncluded className="text-sm text-muted" />
          <FxNotice fx={data.fx} />
          <FundingShortfalls key={`short/${figures}`} shortfalls={fundingShortfalls} accounts={accounts} date={longDate} long={long} />
        </>
      ) : (
        <>
          <ForecastSentence rows={data.by_currency} currency={currency} account={data.account ? scopeName ?? 'your main account' : undefined} endsToday={data.ends_today} usual={usualIn} />

          <div className="card p-4 sm:p-6" data-testid="forecast-panel">
            <ForecastFigures
              currency={currency}
              opening={row.opening_balance}
              closing={row.closing_balance}
              lowest={row.lowest_balance}
              lowestOn={row.trough_date}
              firstDay={row.daily_balances?.[0]?.date}
              lastDay={row.daily_balances?.[row.daily_balances.length - 1]?.date}
              usual={usual}
            />
            <div className="mt-4">{dayLine()}</div>
            <div className="mt-3">
              <ChartSpace
                file={file}
                currency={currency}
                opening={row.opening_balance}
                days={row.daily_balances ?? []}
                lowest={row.lowest_balance}
                lowestOn={row.trough_date}
                usual={usual}
                bars={{ groups: row.groups ?? [], by: data.grouping ?? 'day' }}
                reading={{ label: chartName(row.daily_balances ?? [], usual !== undefined), day: reading?.day ?? null, onDay: readDay }}
                onDrawn={arrived}
              />
            </div>
            <UsualSpending
              estimate={estimate}
              spent={spent}
              why={whyNone(estimate?.by_currency.find((r) => r.currency === currency), data.window_start)}
              usual={usual}
              onToggle={() => toggle(currency)}
              saving={saving}
              onAdjust={() => setAdjusting({ figures: null, old: false })}
            />
          </div>

          {/* The count is of scheduled items. The rates are those of everything shown. */}
          <FxNotice fx={usual && estimate ? { ...data.fx, rates: [...data.fx.rates, ...estimate.fx.rates] } : data.fx} />
          <FundingShortfalls key={`short/${figures}`} shortfalls={fundingShortfalls} accounts={accounts} date={longDate} long={long} />

          <ScheduledItems
            key={figures}
            byMonth={long}
            events={row.events}
            reading={reading}
            onDay={(day) => readDay(day, 'item')}
            date={longDate}
            amount={(e) => ({ text: signedEvent(e), title: e.view === 'limited' ? undefined : estimateTitle(e) })}
            balance={format}
            note={(e) => overflowNotes.get(timelineEventId(e))}
            counts={usual && 'Balances here count scheduled items only.'}
          >
            <OverflowPulls pulls={overflowPulls} date={longDate} amount={(n) => formatAmount('negative', n, currency)} long={long} />
          </ScheduledItems>
        </>
      )}

      {adjusting && (
        <UsualWindow
          {...adjusting}
          accounts={accounts}
          onClose={(changed) => {
            setAdjusting(null)
            if (changed) setSavedAt(Date.now())
          }}
        />
      )}
    </div>
  )
}
