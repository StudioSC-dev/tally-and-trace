import { useEffect, useId, useRef } from 'react'
import { formatCurrency, shortDay } from '@tally-trace/shared'
import type { DueChanged } from '@tally-trace/shared'
import { SegmentedControl } from './SegmentedControl'

interface Props {
  changed: DueChanged
  /** The Manila day, for the year of a date in another one. */
  today: string
  /** Takes the focus as it appears, in a form that was open when the payment was refused. */
  takesFocus?: boolean
}

/** What a payment was refused over (409 `due_changed`): each date and amount owed now, and their total. */
export function OwedNow({ changed, today, takesFocus = false }: Props) {
  const titleId = useId()
  const titleRef = useRef<HTMLHeadingElement>(null)
  useEffect(() => {
    if (takesFocus) titleRef.current?.focus()
  }, [takesFocus])
  const money = (amount: number) => formatCurrency(amount, changed.currency)

  if (changed.items.length === 0) {
    return (
      <h3 ref={titleRef} tabIndex={-1} className="text-sm font-semibold text-ink focus:outline-none" data-testid="owed-nothing">
        Nothing is owed here any more
      </h3>
    )
  }
  return (
    <section aria-labelledby={titleId} className="space-y-2 rounded border border-line p-3 text-sm" data-testid="owed-now">
      <h3 id={titleId} ref={titleRef} tabIndex={-1} className="font-semibold text-ink focus:outline-none">
        What is owed now
      </h3>
      <ul className="space-y-1">
        {changed.items.map((item, index) => (
          <li key={index} className="flex items-baseline justify-between gap-4" data-testid="owed-now-item">
            <span className="text-body">{item.due_date === null ? 'No due date' : shortDay(item.due_date, today)}</span>
            <span className="tabular-nums text-ink">{money(item.amount)}</span>
          </li>
        ))}
      </ul>
      <p className="flex items-baseline justify-between gap-4 border-t border-line pt-2 font-semibold text-ink" data-testid="owed-now-total">
        <span>Total</span>
        <span className="tabular-nums">{money(changed.total)}</span>
      </p>
    </section>
  )
}

interface PickProps {
  amounts: readonly number[]
  /** The one being paid; null until the person says. */
  value: number | null
  onChange: (amount: number) => void
  currency: DueChanged['currency']
}

/** Which one is being paid, when what is owed has several amounts on one date. */
export function OwedAmountPick({ amounts, value, onChange, currency }: PickProps) {
  const labelId = useId()
  return (
    <div>
      <p id={labelId} className="label">Which one are you paying?</p>
      <SegmentedControl
        options={amounts.map((amount) => ({ value: String(amount), label: formatCurrency(amount, currency), testId: 'owed-amount' }))}
        value={value === null ? '' : String(value)}
        onChange={(chosen) => onChange(Number(chosen))}
        className="flex flex-wrap gap-2"
        segmentClassName="px-3 py-1.5 text-sm tabular-nums"
        aria-labelledby={labelId}
        data-testid="owed-amount-pick"
      />
    </div>
  )
}
