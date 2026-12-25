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
  /** The day's balance with usual spending, as written. Set while that counts, on a chosen day. */
  usual?: string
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

const wordFor = (usual: string | undefined): string => (usual === undefined ? 'Balance' : 'Scheduled')

function spoken({ date, balance, usual, asLowAs, items }: Props): string {
  const day = `${date}. ${wordFor(usual)} ${balance}${asLowAs === undefined ? '' : `, as low as ${asLowAs}`}.${usual === undefined ? '' : ` With usual spending about ${usual}.`}`
  if (!items) return day
  if (items.length === 0) return `${day} Nothing scheduled this day.`
  const listed = [...items.slice(0, MOST).map(({ name, amount }) => `${name} ${amount}`), more(items)].filter(Boolean)
  return `${day} ${listed.join(', ')}.`
}

const FRAME = '@container rounded bg-sunken/50 px-3 py-2 text-sm text-body'
/** Room for both balances and four lines of items, so it is as tall with usual spending as without. */
const HEIGHT = 'h-35 @xl:h-20 @4xl:h-10'

/** The same line before there are figures. */
export const DayLineOutline = ({ className }: { className?: string }) => (
  <div className={className}>
    <div className={FRAME} data-testid="day-line"><div className={HEIGHT} /></div>
  </div>
)

export function DayLine(props: Props) {
  const { date, balance, usual, asLowAs, items, announce } = props
  const rest = items && more(items)
  return (
    <div className={FRAME} data-testid="day-line">
      <p className="sr-only" aria-live="polite" data-testid="day-line-spoken">{announce ? spoken(props) : ''}</p>
      <div className={HEIGHT} data-testid="day-line-rows">
        <div className="whitespace-nowrap @xl:flex @xl:flex-wrap @xl:gap-x-4">
          <p className="flex justify-between gap-x-4">
            <span className="shrink-0 font-semibold text-ink" data-testid="day-line-date">{date}</span>
            {/* Beside a very long amount there is no room for the word: it wraps under the amount, out of sight. */}
            <span className="flex h-5 min-w-0 flex-wrap-reverse content-end justify-end gap-x-1 overflow-hidden">
              <span data-testid="day-line-balance-word">{wordFor(usual)}</span>{' '}
              <span className="font-semibold text-ink" data-testid="day-line-balance">{balance}</span>
            </span>
          </p>
          {asLowAs !== undefined && (
            <p className="text-right" data-testid="day-line-low">
              as low as <span className="font-semibold text-ink">{asLowAs}</span>
            </p>
          )}
          {usual !== undefined && (
            <p className="text-right" data-testid="day-line-usual">
              With usual spending about <span className="font-semibold text-ink">{usual}</span>
            </p>
          )}
        </div>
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
