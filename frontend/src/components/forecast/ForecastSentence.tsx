// The forecast in a sentence (STU-991): whether money runs short, when and why. It takes the server's figures and works
// nothing out: a caller gives it the rows of a timeline asked for by `horizon`.
import { Fragment } from 'react'
import type { ReactNode } from 'react'
import type { CashflowTimelineCurrencyRow } from '@tally-trace/shared'
import { formatSigned } from '../../utils/amount'
import type { CurrencyCode } from '../../utils/currency'
import { Icon } from '../Icon'
import { shortDate } from '../../utils/calendarDay'

interface Props {
  rows: readonly CashflowTimelineCurrencyRow[]
  /** The currency it is about. Every other one that goes below zero is named too. */
  currency: CurrencyCode
  /** Set for the forecast of one account alone: its name. */
  account?: string
}

/** ` on Mar 28`, or `, now` when nothing goes below the balance there is. */
const when = ({ trough_date }: CashflowTimelineCurrencyRow): string => (trough_date === null ? ', now' : ` on ${shortDate(trough_date)}`)
const nameOf = (name: string | null): string => name || 'An item'

/** An amount in a sentence. It never breaks after its minus sign. */
const Money = ({ amount, currency }: { amount: number; currency: CurrencyCode }) => <span className="whitespace-nowrap">{formatSigned(amount, currency)}</span>

function wordsOf(row: CashflowTimelineCurrencyRow): { short: boolean; title: string; text: ReactNode } | null {
  const { shortfall_facts: facts, daily_balances: days = [], currency } = row
  if (!facts) return null
  const money = (amount: number) => <Money amount={amount} currency={currency} />
  const lowest = <>The lowest point is {money(row.lowest_balance)}{when(row)}.</>
  if (row.opening_balance < 0) return { short: true, title: 'Short now', text: <>The balance is {money(row.opening_balance)}. {lowest}</> }
  if (facts.status === 'shortfall' && facts.first) {
    const { date, name, balance_after, days_until_income: wait, bills } = facts.first
    const income =
      wait === null ? `No income comes in before ${shortDate(days[days.length - 1]?.date ?? date)}.`
      : wait === 0 ? 'Income arrives later that day.'
      : `The next income is ${wait} ${wait === 1 ? 'day' : 'days'} later.`
    return {
      short: true,
      title: `Will run short on ${shortDate(date)}`,
      text: (
        <>
          {nameOf(name)} leaves it at {money(balance_after)}. {income}
          {bills.length > 0 && <> The largest bills up to then: {bills.map((bill, i) => <Fragment key={i}>{i > 0 && ', '}{nameOf(bill.name)} {money(bill.amount)}</Fragment>)}.</>}
        </>
      ),
    }
  }
  return { short: false, title: 'On track', text: facts.status === 'no_events' ? <>Nothing is scheduled in this period, so the balance stays at {money(row.opening_balance)}.</> : lowest }
}

/** Every currency but `currency` that goes below zero, with its lowest point. Nothing when none does. */
export function OtherShortfalls({ rows, currency }: Pick<Props, 'rows' | 'currency'>) {
  return rows
    .filter((row) => row.currency !== currency && row.lowest_balance < 0)
    .map((row) => (
      <p key={row.currency} className="flex items-start gap-2 text-sm text-danger" data-testid={`forecast-short-${row.currency}`}>
        <Icon name="warning" />
        <span className="min-w-0 wrap-anywhere">
          {row.currency} {row.opening_balance < 0 ? 'is short now' : 'runs short'}. Its lowest point is <Money amount={row.lowest_balance} currency={row.currency} />{when(row)}.
        </span>
      </p>
    ))
}

/** The room the sentence takes on a page: enough for a shortfall with three bills, so it is as tall while it loads. */
export function SentenceSpace({ account = false, children, ...rest }: { account?: boolean; children: ReactNode; 'data-testid'?: string; role?: 'status' }) {
  return (
    <div className={`card flex flex-col justify-center gap-1 p-4 ${account ? 'min-h-42 sm:min-h-32' : 'min-h-36 sm:min-h-26'}`} {...rest}>
      {children}
    </div>
  )
}

export function ForecastSentence({ rows, currency, account }: Props) {
  const row = rows.find((r) => r.currency === currency)
  const words = row && wordsOf(row)
  if (!words) return null
  const { short, title, text } = words
  return (
    <SentenceSpace account={account !== undefined} role="status" data-testid="forecast-sentence">
      <h2 className={`flex items-center gap-2 text-lg font-semibold ${short ? 'text-danger' : 'text-ok'}`}>
        <Icon name={short ? 'warning' : 'check'} />
        <span data-testid="forecast-sentence-title">{title}</span>
      </h2>
      <p className="text-sm text-body wrap-anywhere" data-testid="forecast-sentence-text">{text}</p>
      {account !== undefined && <p className="text-sm text-muted wrap-anywhere" data-testid="forecast-sentence-account">This is {account} alone, before overflow.</p>}
      <OtherShortfalls rows={rows} currency={currency} />
    </SentenceSpace>
  )
}
