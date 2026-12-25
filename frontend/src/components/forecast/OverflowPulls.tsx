// The money an account would give others that run short (STU-991). It is no item of the account's own forecast.
import type { overflowPullsFrom } from '@tally-trace/shared'
import { useShowMore } from '../../hooks/useShowMore'
import { ShowMore } from './ShowMore'

interface Props {
  pulls: ReturnType<typeof overflowPullsFrom>
  date: (iso: string) => string
  amount: (amount: number) => string
  /** The period is long: the list starts with its first ones, and its title counts them all. */
  long: boolean
}

/** Give it a `key` of the figures it shows, so other ones start with the first again. */
export function OverflowPulls({ pulls, date, amount, long }: Props) {
  const { shown, next, showMore, list } = useShowMore<HTMLUListElement>(pulls.length)
  if (pulls.length === 0) return null
  return (
    <section className="border-b border-line" aria-labelledby="overflow-pulls-heading" data-testid="timeline-overflow-pulls">
      <div className="p-4 sm:p-6">
        <h3 id="overflow-pulls-heading" className="flex items-center justify-between gap-4 text-sm font-semibold text-ink">
          Overflow pulls from this account {long && <span className="badge badge-info">{pulls.length}</span>}
        </h3>
        <p className="text-xs text-muted mt-1">Not in the running balance below, which would be lower by each amount from its date on.</p>
        <ul ref={list} className="mt-2 space-y-1 text-sm">
          {pulls.slice(0, long ? shown : undefined).map((m, i) => (
            <li key={`${m.date}-${m.to_account_id}-${i}`} tabIndex={long ? -1 : undefined} className="focus-ring flex flex-wrap gap-x-2" data-testid="overflow-pull">
              <span className="text-muted">{date(m.date)}</span>
              <span className="font-medium text-danger">{amount(m.amount)}</span>
              <span className="text-body">to {m.to_account_name ?? 'another account'} ({m.name})</span>
            </li>
          ))}
        </ul>
      </div>
      {long && <ShowMore next={next} onPress={showMore} data-testid="overflow-more" />}
    </section>
  )
}
