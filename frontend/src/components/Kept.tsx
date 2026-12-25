// The two things a section says about its own load (STU-970): an outline while it has no figures yet, and a notice
// with Try again when a read fails.
import { Button } from './Button'
import { SkeletonRows } from './Loading'

interface OutlineProps {
  /** Read out by screen readers, for example "Loading accounts". */
  label: string
  rows?: number
  className?: string
  testId?: string
}

/** A still outline, announced as loading. */
export function Outline({ label, rows = 3, className, testId = 'outline' }: OutlineProps) {
  return (
    <div className={className} data-testid={testId} data-outline aria-busy="true">
      <span role="status" className="sr-only">{label}</span>
      <SkeletonRows rows={rows} />
    </div>
  )
}

interface LoadFailedProps {
  message: string
  onRetry: () => void
  retrying?: boolean
  /** It stays up while it retries, for a section that shows something else meanwhile: its button says so and keeps focus. */
  stays?: boolean
  className?: string
  testId?: string
}

/** A section with nothing to show because its own request failed. */
export function LoadFailed({ message, onRetry, retrying = false, stays = false, className = '', testId = 'load-failed' }: LoadFailedProps) {
  return (
    <div className={`flex flex-wrap items-center gap-3 ${className}`} data-testid={testId}>
      <p className="text-sm text-danger" role="alert">{message}</p>
      <Button variant="secondary" onClick={onRetry} disabled={retrying && !stays} pending={retrying && stays} pendingLabel="Loading…">
        Try again
      </Button>
    </div>
  )
}

interface Refreshable {
  data?: unknown
  failed: boolean
  retrying: boolean
  retry: () => void
}

/** One notice for the figures on screen that could not be refreshed. Try again asks only for what failed. */
export function RefreshNotice({ of, className = '' }: { of: readonly Refreshable[]; className?: string }) {
  const stale = of.filter((section) => section.failed && section.data !== undefined)
  if (stale.length === 0) return null
  return (
    <div
      className={`flex flex-wrap items-center gap-3 rounded border border-line bg-sunken p-3 ${className}`}
      role="status"
      data-testid="refresh-notice"
    >
      <p className="text-sm text-body">Couldn&apos;t refresh. These are the last figures.</p>
      <Button variant="secondary" onClick={() => stale.forEach((section) => section.retry())} disabled={stale.some((section) => section.retrying)}>
        Try again
      </Button>
    </div>
  )
}
