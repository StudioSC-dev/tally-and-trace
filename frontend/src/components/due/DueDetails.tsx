import { useId, useRef } from 'react'
import type { ReactNode } from 'react'
import type { DueChoice } from './useDueActions'
import type { DueItem } from './dueItem'
import { overdueOnce } from './overdueOnce'
import { DueNotes } from './DueRow'
import { Button } from '../Button'
import { Dialog } from '../Dialog'
import { DialogHead } from '../DialogHead'
import { RowAccountMark } from '../bankLogo/BankMark'

interface Props {
  item: DueItem
  /** The row's main action, or undefined when there is none. */
  main: DueChoice | undefined
  /** Everything else it can do. */
  rest: readonly DueChoice[]
  onClose: () => void
  /** Where the rest of its facts has got to, when they are still to come. */
  toCome?: ReactNode
}

/** One that is at work says so and keeps the focus; the others are switched off meanwhile. */
function DetailButton({ choice, main = false }: { choice: DueChoice; main?: boolean }) {
  return (
    <Button
      variant={main ? 'primary' : 'secondary'}
      onClick={choice.run}
      disabled={choice.off && choice.busy === undefined}
      pending={choice.busy !== undefined}
      pendingLabel={choice.busy}
      data-testid={`due-details-${choice.testId}`}
    >
      {choice.label}
    </Button>
  )
}

/**
 * One due item in full (STU-993): what its row says, uncut, the rest of what is known in pairs, and everything that the
 * row, its menu and its recurring entry can do. On a phone this is where the menu's choices are.
 */
export function DueDetails({ item, main, rest, onClose, toCome }: Props) {
  const titleId = useId()
  const closeRef = useRef<HTMLButtonElement>(null)
  return (
    <Dialog values={null} onClose={onClose} closesOutside initialFocus={closeRef} aria-labelledby={titleId} overlayTestId="due-details-overlay" data-testid="due-details">
      <DialogHead>
        <div className="min-w-0 space-y-1">
          <h2 id={titleId} className="text-lg font-semibold break-words text-ink" data-testid="due-details-title">{item.name}</h2>
          {item.when && <p className="text-sm text-body">{item.when.text}</p>}
          <DueNotes item={item} notes={overdueOnce(item, true)} />
        </div>
        <Button variant="secondary" ref={closeRef} onClick={onClose}>Close</Button>
      </DialogHead>

      <dl className="divide-y divide-line border-y border-line text-sm">
        {item.facts.map(([label, value]) => (
          <div key={label} className="flex items-baseline justify-between gap-4 py-2" data-testid="due-fact" data-fact={label}>
            <dt className="shrink-0 text-muted">{label}</dt>
            <dd className="flex min-w-0 items-center justify-end gap-2 text-right break-words text-ink">
              {label === 'Account' && <RowAccountMark account={item.account} className="shrink-0" />}
              <span className="min-w-0">{value}</span>
            </dd>
          </div>
        ))}
      </dl>
      {item.amount?.tip !== undefined && <p className="text-xs text-muted">{item.amount.tip}</p>}
      {toCome}

      <div className="flex flex-wrap gap-2" data-testid="due-details-actions">
        {main && <DetailButton choice={main} main />}
        {rest.map((choice) => <DetailButton key={choice.label} choice={choice} />)}
      </div>
    </Dialog>
  )
}
