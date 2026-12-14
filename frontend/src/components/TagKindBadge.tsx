import { tagKindLabel } from '@tally-trace/shared'
import type { Tag } from '@tally-trace/shared'

/** A tag's kind as a small badge: "Long-lived", "Long-lived · system" (Household) or "Temporary". */
export function TagKindBadge({ tag }: { tag: Pick<Tag, 'kind' | 'is_system'> }) {
  return (
    <span className="badge text-muted" data-testid="tag-kind">
      {tagKindLabel(tag)}
    </span>
  )
}
