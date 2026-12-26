import { useId, useLayoutEffect, useState, useSyncExternalStore } from 'react'
import { Link } from '@tanstack/react-router'
import { useGetAccountsQuery } from '../../store/api'
import { pageCode } from '../../store/pageCode'
import { viewKey } from '../../store/visitCache'
import { ACTIVE_ACCOUNTS, useForecastTimeline } from '../../hooks/useForecastTimeline'
import { useCurrency } from '../../hooks/useCurrency'
import { useKept } from '../../hooks/useKept'
import { currencyIn } from '../../hooks/useSelectedCurrency'
import type { CurrencyCode } from '../../utils/currency'
import { AccountMark } from '../bankLogo/BankMark'
import { buttonClass } from '../Button'
import { Icon } from '../Icon'
import { RefreshNotice } from '../Kept'
import { Skeleton } from '../Loading'
import { FAILED_NOTE, PanelMessage } from '../PanelMessage'

const figuresCode = pageCode(() => import('./NextDaysFigures').then(({ NextDaysFigures }) => NextDaysFigures))

/** The room each part takes, so that it is as tall while it loads. */
const ROOM = {
  /** The sentence with what is said under it. For the main account alone there is one line more. */
  main: 'min-h-44 sm:min-h-32',
  all: 'min-h-36 sm:min-h-26',
  /** 176px. */
  chart: 'h-44',
  /** The names of the lines are in rows, and under one another where they stand beside the chart. */
  key: 'min-h-11 sm:min-h-5 lg:min-h-17',
  /** The chart, then the key and the figures: under it, or beside it from 1024px. */
  frame: 'grid gap-4 lg:grid-cols-[minmax(0,1fr)_18rem] lg:items-center lg:gap-6',
  side: 'flex min-w-0 flex-col gap-4 lg:border-l lg:border-line lg:pl-6',
} as const
export type NextDaysRoom = typeof ROOM

/** As tall as what takes its place. */
const NextDaysOutline = ({ main }: { main: boolean }) => (
  <div className="space-y-4" data-testid="next-days-outline" data-outline aria-busy="true">
    <div className={`flex flex-col justify-center gap-2 ${main ? ROOM.main : ROOM.all}`}>
      <span role="status" className="sr-only">Loading the forecast</span>
      <Skeleton className="h-5 w-40 rounded" />
      <Skeleton className="h-4 w-full max-w-md rounded" />
    </div>
    <div className={ROOM.frame}>
      <Skeleton className={`${ROOM.chart} rounded`} />
      <div className={ROOM.side}>
        <div className={`lg:order-last ${ROOM.key}`}><Skeleton className="h-4 w-32 rounded" /></div>
        <div className="flex h-37 flex-col justify-between py-1 sm:max-lg:h-19">
          <Skeleton className="h-3 w-24 rounded" />
          <Skeleton className="h-7 w-40 rounded" />
          <Skeleton className="h-3 w-12 rounded" />
          <Skeleton className="h-4 w-full rounded sm:max-lg:hidden" />
          <Skeleton className="h-4 w-full rounded sm:max-lg:hidden" />
        </div>
      </div>
    </div>
  </div>
)

/**
 * What Forecast shows when it opens, smaller (STU-997): the same request, kept under the same key. Its sentence, figures
 * and chart are Forecast's own and come in a file of their own. `currency` is the page's, and null until the page knows
 * it. One account's forecast is in the account's own, as on Forecast, whichever one the page reads in.
 */
export function NextDays({ tag, currency }: { tag: number | undefined; currency: CurrencyCode | null }) {
  const titleId = useId()
  const { view, data, accountName, accountId, refused } = useForecastTimeline({ days: 60, tag, scope: 'main' })
  const { currencyCode } = useCurrency()
  const readIn = data?.account ? currencyIn(null, data.currencies, currencyCode) : currency
  // Quick balances reads them and decides when they are read again.
  const accounts = useKept(viewKey('accounts', ACTIVE_ACCOUNTS), useGetAccountsQuery(ACTIVE_ACCOUNTS))
  const account = accountId === undefined ? undefined : accounts.data?.items.find(({ id }) => id === accountId)

  const { page: Figures, failure } = useSyncExternalStore(figuresCode.subscribe, figuresCode.snapshot)
  const [asking, setAsking] = useState(false)
  useLayoutEffect(() => {
    // An earlier visit's failure is not this one's.
    figuresCode.forget()
    void figuresCode.ask()
  }, [])
  // A refused main account is not a failure: the forecast without it is on its way. A failed first read stays failed
  // through its retry, until that answers.
  const readFailed = !data && !refused && (view.failed || view.refused)
  const codeFailed = Figures === undefined && failure !== undefined
  const retry = () => {
    if (readFailed) view.retry()
    if (!codeFailed) return
    setAsking(true)
    void Promise.resolve(figuresCode.ask()).then(() => setAsking(false))
  }
  const failed = readFailed || codeFailed
  // From whichever read comes first. Without one from either it still says whose the forecast is.
  const settled = (accounts.data !== undefined || accounts.failed || accounts.refused) && (data !== undefined || failed)
  const name = data?.account?.account_name ?? account?.name ?? (settled ? 'Your main account' : undefined)

  return (
    <section className="card" aria-labelledby={titleId} data-testid="next-days">
      <div className="flex items-start justify-between gap-3 border-b border-line py-3 pr-1 pl-3 md:pr-2 md:pl-4">
        <div className="min-w-0">
          <h2 id={titleId} className="text-lg font-semibold text-ink">Next 60 days</h2>
          <p className="flex min-h-5 items-center gap-2 text-sm text-muted" data-testid="next-days-account">
            {accountId === undefined ? 'All cash accounts' : name === undefined ? <Skeleton className="h-3 w-32 rounded" /> : (
              <>
                <span className="min-w-0 wrap-anywhere">{name}</span>
                {/* Its room is there before it is, so it moves nothing when it comes. The name says whose logo it is. */}
                <span aria-hidden="true" className="flex w-11 shrink-0"><AccountMark account={account} size="meta" /></span>
              </>
            )}
          </p>
        </div>
        <Link to="/forecast" search={{ tag }} className={buttonClass('quiet', 'min-h-11 shrink-0')} data-variant="quiet" data-testid="next-days-forecast">
          Forecast
          <Icon name="caret-right" />
        </Link>
      </div>
      {failed ? (
        <PanelMessage
          failed
          icon="warning"
          title="Couldn't load the forecast"
          note={FAILED_NOTE}
          action={{ label: 'Try again', variant: 'secondary', onClick: retry, pending: asking || (readFailed && view.retrying), testId: 'next-days-retry' }}
          testId="next-days-failed"
        />
      ) : (
        <div className="space-y-4 p-3 md:p-4">
          <RefreshNotice of={[{ ...view, data }]} />
          {data && Figures && readIn !== null ? <Figures data={data} currency={readIn} account={accountName} tag={tag} room={ROOM} /> : <NextDaysOutline main={accountId !== undefined} />}
        </div>
      )}
    </section>
  )
}
