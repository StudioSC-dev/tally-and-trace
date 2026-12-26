// What Home says of the next 60 days (STU-997), made of Forecast's own parts: the sentence, a small chart, its key and
// the figures. It is loaded on demand, and asks for the chart's own file once it has figures to draw.
import { useId } from 'react'
import { Link } from '@tanstack/react-router'
import type { CashflowTimeline } from '@tally-trace/shared'
import { useUsualSpending } from '../../hooks/useUsualSpending'
import type { CurrencyCode } from '../../utils/currency'
import { figuresIn } from '../../utils/estimate'
import type { UsualBalance } from '../../utils/estimate'
import { useChartFile } from '../forecast/chartFile'
import { ChartOrWait, LineMarks } from '../forecast/ChartSpace'
import { ForecastFigures } from '../forecast/ForecastFigures'
import { ForecastSentence, OtherShortfalls } from '../forecast/ForecastSentence'
import { fundingShortfallsOf, isBare } from '../forecast/timelineParts'
import { NotIncluded, RoughGuess } from '../forecast/UsualSpending'
import { Icon } from '../Icon'
import { PanelMessage } from '../PanelMessage'
import type { NextDaysRoom } from './NextDays'

type Row = CashflowTimeline['by_currency'][number]

/** Bills whose own account can't pay them, in every currency. */
function Funding({ data, tag }: { data: CashflowTimeline; tag: number | undefined }) {
  const { length: count } = fundingShortfallsOf(data)
  if (count === 0) return null
  return (
    <div className="flex items-start gap-2 text-sm text-warn" data-testid="next-days-funding">
      <Icon name="warning" />
      <p>
        {count} funding {count === 1 ? 'shortfall' : 'shortfalls'}: a bill can&apos;t be covered from its funding account.{' '}
        <Link to="/forecast" search={{ tag }} className="tap-target underline">See details</Link>
      </p>
    </div>
  )
}

/** The chart is a picture, named by the sentence's title and the lowest point as they stand on the page. */
function SmallChart({ row, currency, usual, named, height }: { row: Row; currency: CurrencyCode; usual: UsualBalance | undefined; named: string; height: string }) {
  const file = useChartFile()
  return (
    <div className={height} data-testid="next-days-chart" {...(file.Chart && { role: 'img', 'aria-labelledby': named })}>
      <ChartOrWait
        file={file}
        small
        height={height}
        currency={currency}
        opening={row.opening_balance}
        days={row.daily_balances ?? []}
        lowest={row.lowest_balance}
        lowestOn={row.trough_date}
        usual={usual}
      />
    </div>
  )
}

interface Props {
  data: CashflowTimeline
  currency: CurrencyCode
  /** Set for the forecast of the main account alone: its name. */
  account: string | undefined
  tag: number | undefined
  /** The room its loading outline holds. */
  room: NextDaysRoom
}

export function NextDaysFigures({ data, currency, account, tag, room }: Props) {
  const titleId = useId()
  const lowestId = useId()
  const { balances } = useUsualSpending(data)
  const usual = balances.get(currency)
  const spent = figuresIn(data, currency)?.spent
  const row = data.by_currency.find((r) => r.currency === currency)

  if (!row || isBare(row)) {
    return (
      <div className="space-y-1">
        <OtherShortfalls rows={data.by_currency} currency={currency} usual={balances} />
        <PanelMessage icon="forecast" title="Not enough to forecast yet" note="Add your pay and your regular bills first." testId="next-days-none" />
        <NotIncluded className="text-center text-sm text-muted" />
        <Funding data={data} tag={tag} />
      </div>
    )
  }
  return (
    <>
      <ForecastSentence rows={data.by_currency} currency={currency} account={account} usual={balances} within={{ room: account === undefined ? room.all : room.main, titleId }}>
        {!usual && <NotIncluded className="text-sm text-muted" />}
        {usual && spent?.status === 'rough_guess' && <RoughGuess spent={spent} className="text-sm text-muted" />}
        <Funding data={data} tag={tag} />
      </ForecastSentence>
      <div className={room.frame}>
        <SmallChart row={row} currency={currency} usual={usual} named={`${titleId} ${lowestId}`} height={room.chart} />
        <div className={room.side}>
          <ul className={`flex flex-wrap content-start gap-x-5 gap-y-1 text-sm text-muted lg:order-last lg:flex-col lg:flex-nowrap ${room.key}`} data-testid="next-days-key">
            <LineMarks usual={usual !== undefined} alone="Scheduled" />
          </ul>
          <ForecastFigures
            small={{ lowestId }}
            currency={currency}
            opening={row.opening_balance}
            closing={row.closing_balance}
            lowest={row.lowest_balance}
            lowestOn={row.trough_date}
            firstDay={row.daily_balances?.[0]?.date}
            lastDay={row.daily_balances?.[row.daily_balances.length - 1]?.date}
            usual={usual}
          />
        </div>
      </div>
    </>
  )
}
