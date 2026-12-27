// What Forecast and Home both say of usual spending (STU-992). Apart from its switch, which Home doesn't have.
import type { CurrencyEstimateFigures } from '@tally-trace/shared'
import { monthsText } from '../../utils/estimate'

/** Every forecast without usual spending says so. */
export const NotIncluded = ({ className }: { className?: string }) => (
  <p className={className} data-testid="usual-not-included">Everyday spending isn't included.</p>
)

/** Said of an estimate with less than three months behind it. */
export const RoughGuess = ({ spent, className }: { spent: CurrencyEstimateFigures; className?: string }) => (
  <p className={className} data-testid="usual-rough">Rough guess: only {monthsText(spent.months_used)}</p>
)
