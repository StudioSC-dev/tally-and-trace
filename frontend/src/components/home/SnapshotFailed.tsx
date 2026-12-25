import { LoadFailed } from '../Kept'

/** The snapshot's read, for a part that says it failed. */
export interface SnapshotRead {
  retry: () => void
  retrying: boolean
}

export function SnapshotFailed({ view, testId, className }: { view: SnapshotRead; testId: string; className?: string }) {
  return <LoadFailed message="Balances and projection could not be loaded." onRetry={view.retry} retrying={view.retrying} testId={testId} className={className} />
}
