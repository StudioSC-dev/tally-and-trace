import { Icon } from '../Icon'

/** A due list with nothing in it: what there is none of and, where it helps, one line more. */
export function DueEmpty({ message, note, testId }: { message: string; note?: string; testId: string }) {
  return (
    <div className="flex items-start gap-3 px-4 py-5" data-testid={testId}>
      <span className="flex text-lg text-ok"><Icon name="success" /></span>
      <div className="space-y-0.5">
        <p className="text-sm font-medium text-ink">{message}</p>
        {note && <p className="text-xs text-muted">{note}</p>}
      </div>
    </div>
  )
}
