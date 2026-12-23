import { useId } from 'react'
import { withSelection } from '../utils/selection'

interface AccountStatusSwitchProps {
  /** Whether the account is active: the visible label names this state, not the action. */
  active: boolean
  /** Flips the state. Left out, the row shows the state and its helper as text, with no switch. */
  onToggle?: () => void
  /** A save is in flight: the switch keeps showing the current state and ignores further activations. */
  pending?: boolean
  'data-testid'?: string
}

/**
 * The account status row, shared by the account action modal and the Add and Edit form (STU-896): the state as the
 * visible label, a helper line, and a `role="switch"` named "Account active" that shows the same state.
 */
export function AccountStatusSwitch({ active, onToggle, pending = false, 'data-testid': testId }: AccountStatusSwitchProps) {
  const helperId = useId()
  return (
    <div className="flex items-center justify-between gap-4 rounded border border-line bg-surface/50 px-4 py-3" data-testid={testId}>
      <div className="min-w-0">
        <p className="text-sm font-medium text-body" data-testid="account-status-label">{active ? 'Active' : 'Inactive'}</p>
        <p className="text-xs text-muted" id={helperId} data-testid="account-status-helper">
          {active ? 'Shown in lists and pickers' : 'Kept in history, hidden from most views'}
        </p>
      </div>
      {onToggle && (
        <button
          type="button"
          role="switch"
          aria-checked={active}
          aria-label="Account active"
          aria-describedby={helperId}
          aria-busy={pending || undefined}
          aria-disabled={pending || undefined}
          onClick={() => {
            if (!pending) onToggle()
          }}
          className={withSelection(active, 'relative inline-flex h-6 w-11 shrink-0 items-center rounded-full! border border-line-strong')}
          data-testid="account-active-switch"
        >
          <span
            className={`inline-block h-4 w-4 rounded-full transform transition-transform duration-fast ${active ? 'translate-x-5 bg-accent' : 'translate-x-1 bg-line-strong'}`}
          />
        </button>
      )}
    </div>
  )
}
