import { Button } from './Button'
import { Icon } from './Icon'
import type { IconName } from './Icon'

interface PanelMessageProps {
  icon: IconName
  /** What there is none of, or what went wrong. */
  title: string
  /** One line more. */
  note?: string
  /** The one next step. Its button says "Loading…" and keeps the focus while `pending`. */
  action?: { label: string; onClick: () => void; variant?: 'primary' | 'secondary'; pending?: boolean; testId?: string } | undefined
  /** Something failed: it is read out at once. */
  failed?: boolean
  testId: string
}

/** What a panel says in place of its rows: nothing yet, nothing that fits, or a read that failed (docs/design-system.md, "Empty and failed panels"). */
export function PanelMessage({ icon, title, note, action, failed = false, testId }: PanelMessageProps) {
  return (
    <div className="flex flex-col items-center gap-3 px-4 py-8 text-center" data-testid={testId}>
      <span className="flex size-10 items-center justify-center rounded bg-sunken text-body"><Icon name={icon} /></span>
      <div className="space-y-0.5" role={failed ? 'alert' : undefined}>
        <p className="text-sm font-medium text-ink">{title}</p>
        {note && <p className="text-sm text-muted">{note}</p>}
      </div>
      {action && (
        <Button variant={action.variant ?? 'primary'} onClick={action.onClick} pending={action.pending ?? false} pendingLabel="Loading…" data-testid={action.testId}>
          {action.label}
        </Button>
      )}
    </div>
  )
}

/** The line under a failed panel's title. */
export const FAILED_NOTE = 'Check your connection and try again. Nothing you entered is lost.'
