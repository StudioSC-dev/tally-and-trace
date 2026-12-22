import { useEffect } from 'react'
import { useGetTagsQuery } from '../store/api'
import { useKept } from '../hooks/useKept'
import { viewKey } from '../store/visitCache'
import { splitArchivedTags } from '@tally-trace/shared'
import { parseTagFilter } from '../utils/tags'

/** A tag selector that drives a `?tag=` filter. "All tags" clears it. */
export function TagFilter({
  value,
  onChange,
  className = '',
  compact = false,
}: {
  value: number | undefined
  onChange: (tag: number | undefined) => void
  className?: string
  /** On a phone the word "Tag" is for screen readers only; the select's "All tags" still names the filter. */
  compact?: boolean
}) {
  const view = useKept(viewKey('tags'), useGetTagsQuery())
  const tags = view.data ?? []
  const isSuccess = view.data !== undefined
  // A tag deleted since it was chosen must not leave the list filtered by an id that no
  // longer shows in the selector.
  const { active, archived } = splitArchivedTags(tags)
  const known = value === undefined || tags.some((tag) => tag.id === value)
  // A long name is cut inside the closed select on a phone, so the name and the title carry the whole of it.
  const selectedName = value !== undefined ? tags.find((tag) => tag.id === value)?.name : undefined
  useEffect(() => {
    if (isSuccess && !known) onChange(undefined)
  }, [isSuccess, known, onChange])
  return (
    <label className={`inline-flex items-center gap-2 text-sm text-body ${className}`}>
      <span className={compact ? 'sr-only sm:not-sr-only' : undefined}>Tag</span>
      <select
        aria-label={selectedName !== undefined ? `Filter by tag: ${selectedName}` : 'Filter by tag'}
        title={selectedName}
        data-testid="tag-filter"
        value={value !== undefined && known ? String(value) : ''}
        onChange={(e) => onChange(parseTagFilter(e.target.value))}
        className="select-field focus-ring min-w-0"
      >
        <option value="">All tags</option>
        {active.map((tag) => (
          <option key={tag.id} value={tag.id}>
            {tag.name}
          </option>
        ))}
        {archived.length > 0 && (
          <optgroup label="Archived">
            {archived.map((tag) => (
              <option key={tag.id} value={tag.id}>
                {tag.name}
              </option>
            ))}
          </optgroup>
        )}
      </select>
    </label>
  )
}
