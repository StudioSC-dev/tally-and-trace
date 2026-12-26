// Under the forecast chart (STU-992): the switch that counts usual spending, and what the estimate is, in words. It
// takes the server's figures. A page that has none to show gives it `why`, or nothing.
import type { ReactNode } from 'react'
import type { CashflowTimeline, CurrencyEstimate, CurrencyEstimateFigures, SpendingEstimate } from '@tally-trace/shared'
import { formatWhole } from '../../utils/amount'
import { dayText } from '../../utils/calendarDay'
import { adjustText, aMonth } from '../../utils/estimate'
import type { UsualBalance } from '../../utils/estimate'
import { Button } from '../Button'
import { Switch } from '../Switch'

const months = (count: number): string => `${count} ${count === 1 ? 'month' : 'months'} of history`

/** Every forecast without usual spending says so. */
export const NotIncluded = ({ className }: { className?: string }) => (
  <p className={className} data-testid="usual-not-included">Everyday spending isn't included.</p>
)

/** Said of an estimate with less than three months behind it. */
export const RoughGuess = ({ spent, className }: { spent: CurrencyEstimateFigures; className?: string }) => (
  <p className={className} data-testid="usual-rough">Rough guess: only {months(spent.months_used)}</p>
)

/** What is said while it counts, a line each. */
function linesOf(spent: CurrencyEstimateFigures, estimate: SpendingEstimate, usual: UsualBalance): string[] {
  const { currency, status, months_used, purchases } = spent
  const last = usual.days[usual.days.length - 1]
  const end = dayText(last.date, usual.days[0].date)
  const between = `between ${formatWhole(last.low, currency)} and ${formatWhole(last.high, currency)}`
  const month = [`About ${formatWhole(aMonth(spent, estimate), currency)} a month`, adjustText(estimate.adjust), status === 'ok' ? `from ${months(months_used)}` : null]
  return [
    month.filter(Boolean).join(', '),
    // The range is measured over three months or more: with less behind any currency, it can't say how often.
    estimate.by_currency.some((row) => row.status === 'rough_guess') ? `On ${end}, very roughly ${between}` : `On ${end}, about 8 in 10 times the balance lands ${between}`,
    ...(purchases.still_owed_on_cards > 0 ? [`About ${atLeastOne(purchases.still_owed_on_cards, spent)} of it is still owed on cards after ${end}.`] : []),
    ...estimate.by_currency.flatMap((row) =>
      'purchases' in row && row.purchases.unconverted > 0 ? [`About ${atLeastOne(row.purchases.unconverted, row)} isn't counted, because there is no exchange rate yet.`] : [],
    ),
  ]
}

/** Something that is there never reads as nothing. */
const atLeastOne = (amount: number, { currency }: Pick<CurrencyEstimate, 'currency'>): string => formatWhole(Math.max(1, amount), currency)

interface Props {
  estimate: CashflowTimeline['estimate']
  /** The figures of the currency on the page, when it has any to show. */
  spent: CurrencyEstimateFigures | undefined
  /** Said in place of the switch, when there are none. */
  why: string | null
  /** Set while it counts. */
  usual: UsualBalance | undefined
  onToggle: () => void
  /** The choice is being saved. */
  saving: boolean
  /** Opens the window where what it counts is changed. */
  onAdjust: () => void
}

/** Its room is that of the switch, a month and the range, so what follows stays put when it is turned on or off. */
export const UsualSpace = ({ children }: { children?: ReactNode }) => (
  <div className="mt-4 min-h-37 border-t border-line pt-3 text-sm text-muted sm:min-h-27" data-testid="usual-spending">{children}</div>
)

export function UsualSpending({ estimate, spent, why, usual, onToggle, saving, onAdjust }: Props) {
  return (
    <UsualSpace>
      {spent && (
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
          <Switch on={usual !== undefined} onToggle={onToggle} pending={saving} label="Count usual spending" data-testid="usual-switch" />
          {/* The switch starts no move but its own, so this doesn't fade as it is disabled. */}
          <Button variant="secondary" className="transition-none" disabled={usual === undefined} onClick={onAdjust} data-testid="usual-adjust">Adjust</Button>
        </div>
      )}
      <div className={`space-y-1 ${spent ? 'mt-1' : ''}`} data-testid="usual-words">
        {spent?.status === 'rough_guess' && <RoughGuess spent={spent} />}
        {spent && estimate && usual && linesOf(spent, estimate, usual).map((line) => <p key={line} className="wrap-anywhere">{line}</p>)}
        {why !== null && <p>{why}</p>}
        {!usual && <NotIncluded />}
      </div>
    </UsualSpace>
  )
}
