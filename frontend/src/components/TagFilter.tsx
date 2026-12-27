import { Select } from './Select'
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
}: {
  value: number | undefined
  onChange: (tag: number | undefined) => void
  className?: string
}) {
  const view = useKept(viewKey('tags'), useGetTagsQuery())
  const tags = view.data ?? []
  const { active, archived } = splitArchivedTags(tags)
  const known = value === undefined || tags.some((tag) => tag.id === value)
  const choiceOf = (tag: (typeof tags)[number]) => ({ value: String(tag.id), label: tag.name })
  const everyTag = { value: '', label: 'All tags' }
  return (
    <div className={`inline-grid min-w-0 max-w-full grid-cols-[auto_minmax(0,1fr)] items-center gap-x-2 text-sm text-body ${className}`}>
      <Select
        label="Filter by tag"
        shownLabel="Tag"
        data-testid="tag-filter"
        value={value !== undefined && known ? String(value) : ''}
        onChange={(picked) => onChange(parseTagFilter(picked))}
        choices={[everyTag, ...active.map(choiceOf), ...(archived.length > 0 ? [{ heading: 'Archived', choices: archived.map(choiceOf) }] : [])]}
        className="select-field focus-ring min-w-0"
      />
      {/* The field has room for the longest name where the window does, so it keeps its width whichever is chosen. */}
      <span aria-hidden="true" className="invisible col-start-2 h-0 overflow-hidden pr-11 whitespace-nowrap pointer-coarse:text-[16px]">
        {[everyTag, ...tags.map(choiceOf)].map(({ value, label }) => (
          <span key={value} data-name={label} className="block before:content-[attr(data-name)]" />
        ))}
      </span>
    </div>
  )
}
