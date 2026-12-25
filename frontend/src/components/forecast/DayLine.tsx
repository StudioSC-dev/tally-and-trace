// The fixed line above the forecast chart (STU-991): the day being read, in place of a card floating over the chart.
// It keeps one height whatever the day holds, so the chart never moves under the pointer.

export interface DayItem {
  name: string
  amount: string
  /** Said when the amount is pointed at. */
  title?: string
}

interface Props {
  date: string
  balance: string
  /** The day's lowest balance, when it is below the one the day ends with. */
  asLowAs?: string
  /** What is scheduled on the chosen day. Null: no day is chosen. */
  items: readonly DayItem[] | null
  /** Read it out: a day chosen with a key or a touch. */
  announce: boolean
}

const MOST = 3
/** On one row a long name is cut before it pushes at the others. */
const SHARE = ['', '@4xl:max-w-1/2', '@4xl:max-w-[30%]']

const more = (items: readonly DayItem[]): string | null => (items.length > MOST ? `and ${items.length - MOST} more` : null)

function spoken({ date, balance, asLowAs, items }: Props): string {
  const day = `${date}. Balance ${balance}${asLowAs === undefined ? '' : `, as low as ${asLowAs}`}.`
  if (!items) return day
  if (items.length === 0) return `${day} Nothing scheduled this day.`
  const listed = [...items.slice(0, MOST).map(({ name, amount }) => `${name} ${amount}`), more(items)].filter(Boolean)
  return `${day} ${listed.join(', ')}.`
}

export function DayLine(props: Props) {
  const { date, balance, asLowAs, items, announce } = props
  const rest = items && more(items)
  return (
    <div className="@container rounded bg-sunken/50 px-3 py-2 text-sm text-body" data-testid="day-line">
      <p className="sr-only" aria-live="polite" data-testid="day-line-spoken">{announce ? spoken(props) : ''}</p>
      <div className="h-30 @xl:h-15 @4xl:h-10">
        <p className="flex flex-wrap justify-between gap-x-4 whitespace-nowrap @xl:flex-nowrap @xl:justify-start">
          <span className="font-semibold text-ink" data-testid="day-line-date">{date}</span>
          <span>
            Balance <span className="font-semibold text-ink" data-testid="day-line-balance">{balance}</span>
          </span>
          {asLowAs !== undefined && (
            <span className="w-full text-right @xl:w-auto" data-testid="day-line-low">
              as low as <span className="font-semibold text-ink">{asLowAs}</span>
            </span>
          )}
        </p>
        {items === null ? (
          <p className="text-muted" data-testid="day-line-hint">
            <span className="pointer-coarse:hidden">Point at the chart, or use the arrow keys, to read any day</span>
            <span className="hidden pointer-coarse:inline">Touch the chart to read any day</span>
          </p>
        ) : items.length === 0 ? (
          <p className="text-muted">Nothing scheduled this day.</p>
        ) : (
          <ul className="@xl:grid @xl:grid-cols-2 @xl:gap-x-8 @4xl:flex @4xl:gap-x-6">
            {items.slice(0, MOST).map(({ name, amount, title }, i) => (
              <li key={i} className={`flex h-5 min-w-0 justify-between gap-3 @4xl:justify-start @4xl:gap-2 ${SHARE[Math.min(items.length, MOST) - 1]}`} data-testid="day-line-item">
                <span className="truncate" title={name} data-testid="day-line-name">{name}</span>
                <span className="shrink-0 whitespace-nowrap font-medium text-ink" title={title} data-testid="day-line-amount">{amount}</span>
              </li>
            ))}
            {rest && <li className="h-5 shrink-0 text-muted" data-testid="day-line-more">{rest}</li>}
          </ul>
        )}
      </div>
    </div>
  )
}
