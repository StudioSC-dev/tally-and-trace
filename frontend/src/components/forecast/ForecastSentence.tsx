// The forecast in a sentence (STU-991): whether money runs short, when and why. It takes the server's figures and works
// nothing out: a caller gives it the rows of a timeline asked for by `horizon`. With usual spending (STU-992), "will" and
// red are for what is scheduled, "could" and amber for what only the estimate puts below zero. The server says which.
import { Fragment } from 'react'
import type { ReactNode } from 'react'
import type { CashflowTimelineCurrencyRow } from '@tally-trace/shared'
import { formatSigned, formatWhole } from '../../utils/amount'
import type { CurrencyCode } from '../../utils/currency'
import { manyOf } from '../../utils/currencyName'
import { Icon } from '../Icon'
import type { IconName } from '../Icon'
import { dayText } from '../../utils/calendarDay'
import type { UsualBalance } from '../../utils/estimate'

interface Props {
  rows: readonly CashflowTimelineCurrencyRow[]
  /** The currency it is about. Every other one that goes below zero is named too. */
  currency: CurrencyCode
  /** Set for the forecast of one account alone: its name. */
  account?: string
  /** The period is the last day of the year alone. */
  endsToday?: boolean
  /** The balances with usual spending, of the currencies it counts for. */
  usual?: ReadonlyMap<CurrencyCode, UsualBalance>
  /** Set where it stands in a panel of another page, which gives it its room, as classes, and its edge. */
  within?: { room: string; titleId: string }
  /** What else is said, last. */
  children?: ReactNode
}

/** ` on Mar 28`, or `, now` when nothing goes below the balance there is. */
const when = ({ trough_date, daily_balances }: CashflowTimelineCurrencyRow): string => (trough_date === null ? ', now' : ` on ${dayText(trough_date, daily_balances?.[0]?.date)}`)
const nameOf = (name: string | null): string => name || 'An item'

/** An amount in a sentence. It never breaks after its minus sign. */
const Money = ({ amount, currency }: { amount: number; currency: CurrencyCode }) => <span className="whitespace-nowrap">{formatSigned(amount, currency)}</span>

/** An estimated one, in whole units. */
const About = ({ amount, currency }: { amount: number; currency: CurrencyCode }) => <>about <span className="whitespace-nowrap">{formatWhole(amount, currency)}</span></>

/** A day of the estimate: `on Mar 28`, or `today`. */
const onDay = (day: string, first: string | undefined): string => (day.slice(0, 10) === first?.slice(0, 10) ? 'today' : `on ${dayText(day, first)}`)
/** The lowest point with usual spending: `about ₱4,000 on Mar 28`. */
const Lowest = ({ usual, currency }: { usual: UsualBalance; currency: CurrencyCode }) => (
  <>
    <About amount={usual.lowest} currency={currency} />
    {usual.lowestOn === null ? ', now' : ` ${onDay(usual.lowestOn, usual.days[0]?.date)}`}
  </>
)

/** What it is about: scheduled items run short, only the estimate does, or neither. Each has its colour and its icon. */
const LOOKS = {
  will: { colour: 'text-danger', icon: 'warning' },
  could: { colour: 'text-warn', icon: 'caution' },
  fine: { colour: 'text-ok', icon: 'check' },
} as const satisfies Record<string, { colour: string; icon: IconName }>

function wordsOf(row: CashflowTimelineCurrencyRow, usual: UsualBalance | undefined): { look: keyof typeof LOOKS; title: ReactNode; text: ReactNode } | null {
  const { shortfall_facts: facts, daily_balances: days = [], currency } = row
  if (!facts) return null
  const dayOf = (day: string): string => dayText(day, days[0]?.date)
  const money = (amount: number) => <Money amount={amount} currency={currency} />
  const lowest = <>The lowest point is {money(row.lowest_balance)}{when(row)}.</>
  if (row.opening_balance < 0) return { look: 'will', title: 'Short now', text: <>The balance is {money(row.opening_balance)}. {lowest}</> }
  if (facts.status === 'shortfall' && facts.first) {
    const { date, name, balance_after, days_until_income: wait, bills } = facts.first
    const income =
      wait === null ? `No income comes in before ${dayOf(days[days.length - 1]?.date ?? date)}.`
      : wait === 0 ? 'Income arrives later that day.'
      : `The next income is ${wait} ${wait === 1 ? 'day' : 'days'} later.`
    const first = usual?.belowZeroOn?.slice(0, 10)
    const earlier = first !== undefined && first < date.slice(0, 10) ? onDay(first, usual?.days[0]?.date).replace(/^on /, '') : null
    return {
      look: 'will',
      title: `Will run short on ${dayOf(date)}`,
      text: (
        <>
          {nameOf(name)} leaves it at {money(balance_after)}. {income}
          {bills.length > 0 && <> The largest bills up to then: {bills.map((bill, i) => <Fragment key={i}>{i > 0 && ', '}{nameOf(bill.name)} {money(bill.amount)}</Fragment>)}.</>}
          {earlier !== null && <> With your usual spending, it could be as early as {earlier}.</>}
        </>
      ),
    }
  }
  if (usual?.couldRunShort) {
    return {
      look: 'could',
      title: <>Could run short: <Lowest usual={usual} currency={currency} /></>,
      text: (
        <>
          Scheduled items alone stay above zero.
          {usual.belowZeroOn !== null && <> With your usual spending on top, it first dips below zero {onDay(usual.belowZeroOn, usual.days[0]?.date)}.</>}
        </>
      ),
    }
  }
  if (usual) {
    const text = <>With your usual spending, the lowest point is <Lowest usual={usual} currency={currency} />.</>
    return { look: 'fine', title: 'On track', text: facts.status === 'no_events' ? <>Nothing is scheduled in this period. {text}</> : text }
  }
  return { look: 'fine', title: 'On track', text: facts.status === 'no_events' ? <>Nothing is scheduled in this period, so the balance stays at {money(row.opening_balance)}.</> : lowest }
}

/** `manyOf` at the start of a sentence. */
function startWith(currency: CurrencyCode): string {
  const name = manyOf(currency)
  return name.charAt(0).toUpperCase() + name.slice(1)
}

/**
 * Every currency but `currency` that goes below zero, with its lowest point: on schedule, or only with usual spending
 * where that counts for it. Nothing when none does.
 */
export function OtherShortfalls({ rows, currency, usual }: Pick<Props, 'rows' | 'currency' | 'usual'>) {
  return rows.flatMap((row) => {
    if (row.currency === currency) return []
    if (row.lowest_balance >= 0) {
      const own = usual?.get(row.currency)
      // With no account and nothing scheduled its balance starts from nothing, so it says nothing.
      if (!own?.couldRunShort || (row.by_account.length === 0 && row.events.length === 0)) return []
      return (
        <p key={row.currency} className={`flex items-start gap-2 text-sm ${LOOKS.could.colour}`} data-testid={`forecast-short-${row.currency}`}>
          <Icon name={LOOKS.could.icon} />
          <span className="min-w-0 wrap-anywhere">{startWith(row.currency)} could run short: <Lowest usual={own} currency={row.currency} />.</span>
        </p>
      )
    }
    return (
      <p key={row.currency} className="flex items-start gap-2 text-sm text-danger" data-testid={`forecast-short-${row.currency}`}>
        <Icon name="warning" />
        <span className="min-w-0 wrap-anywhere">
          {row.currency} {row.opening_balance < 0 ? 'is short now' : 'runs short'}. Its lowest point is <Money amount={row.lowest_balance} currency={row.currency} />{when(row)}.
        </span>
      </p>
    )
  })
}

/** Said when the period is the last day of the year alone. */
export const EndsToday = () => <span data-testid="forecast-ends-today">The year ends today, so this shows one day.</span>

/** The room the sentence takes on a page: enough for a shortfall with three bills, so it is as tall while it loads. */
export function SentenceSpace({ account = false, room, children, ...rest }: { account?: boolean; room?: string; children: ReactNode; 'data-testid'?: string; role?: 'status' }) {
  return (
    <div className={`flex flex-col justify-center gap-1 ${room ?? `card p-4 ${account ? 'min-h-44 sm:min-h-32' : 'min-h-38 sm:min-h-26'}`}`} {...rest}>
      {children}
    </div>
  )
}

export function ForecastSentence({ rows, currency, account, endsToday = false, usual, within, children }: Props) {
  const row = rows.find((r) => r.currency === currency)
  const words = row && wordsOf(row, usual?.get(currency))
  if (!words) return null
  const { look, title, text } = words
  const Title = within ? 'h3' : 'h2'
  return (
    <SentenceSpace account={account !== undefined} room={within?.room} role="status" data-testid="forecast-sentence">
      <Title id={within?.titleId} className={`flex items-center gap-2 text-lg font-semibold ${LOOKS[look].colour}`}>
        <Icon name={LOOKS[look].icon} />
        <span data-testid="forecast-sentence-title">{title}</span>
      </Title>
      <p className="text-sm text-body wrap-anywhere" data-testid="forecast-sentence-text">
        {text}
        {endsToday && <> <EndsToday /></>}
      </p>
      {account !== undefined && <p className="text-sm text-muted wrap-anywhere" data-testid="forecast-sentence-account">This is {account} alone, before overflow.</p>}
      <OtherShortfalls rows={rows} currency={currency} usual={usual} />
      {children}
    </SentenceSpace>
  )
}
