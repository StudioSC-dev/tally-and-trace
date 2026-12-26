import { useId, useLayoutEffect, useRef, useState } from 'react'
import type { ReactNode, RefObject } from 'react'
import type { TagRef } from '@tally-trace/shared'
import { TagChip } from './TagChips'

/** The title keeps at least this much of the title line (or all of itself, when shorter) before tags take the rest. */
const TITLE_MIN_PX = 96
/** `gap-1.5` between chips and `gap-2` between the title and what follows it, in px. */
const CHIP_GAP_PX = 6
const LINE_GAP_PX = 8
const MORE_CLASS = 'inline-flex items-center rounded border border-line-strong px-2 py-0.5 text-xs font-semibold text-body'
/**
 * The "+N" button's box around its chip: the chip's own size on a fine pointer, 44px on a coarse one (`.tap-target`),
 * reaching above and below the title line (`.row-more`). The ruler measures the same box, so the fit holds on both.
 */
const MORE_TARGET_CLASS = 'row-more tap-target inline-flex shrink-0 items-center'

interface RowTags {
  /** The title line: the title carries `data-row-title`, and a badge that never shrinks `data-row-badge`. */
  lineRef: RefObject<HTMLDivElement | null>
  /** On the title line, after the title: the tags that fit beside its minimum width, then a "+N" for the others. */
  chips: ReactNode
  /** What the "+N" opens, for a line of its own under the title. `className` places it. */
  rest: (className?: string) => ReactNode
}

/** A row's tags, as many as its title line has room for (docs/design-system.md, "Ledger and Row"). */
export function useRowTags(tags: TagRef[]): RowTags {
  const lineRef = useRef<HTMLDivElement>(null)
  const rulerRef = useRef<HTMLSpanElement>(null)
  const [shown, setShown] = useState(tags.length)
  const [open, setOpen] = useState(false)
  const restId = useId()
  const tagKey = tags.map((t) => `${t.id}:${t.name}`).join('|')

  // Fit the tags to the title line: measure every chip (and the widest "+N") on an invisible ruler, keep the title's
  // minimum width and any badges, and show the chips that fit. It runs before paint after every render, so a new
  // title or a badge that appears or goes (a save in flight) refits at once, and again whenever the line resizes.
  const fitRef = useRef<() => void>(() => undefined)
  fitRef.current = () => {
    const line = lineRef.current
    const ruler = rulerRef.current
    if (!line || !ruler) return
    const widths = [...ruler.children].map((c) => c.getBoundingClientRect().width)
    const more = widths.pop() ?? 0
    const titleWidth = line.querySelector<HTMLElement>('[data-row-title]')?.scrollWidth ?? 0
    const badgeWidth = [...line.querySelectorAll<HTMLElement>('[data-row-badge]')].reduce((w, e) => w + e.getBoundingClientRect().width + LINE_GAP_PX, 0)
    const room = line.clientWidth - Math.min(titleWidth, TITLE_MIN_PX) - LINE_GAP_PX - badgeWidth
    let used = 0
    let fits = 0
    for (let i = 0; i < widths.length; i++) {
      const next = used + (i > 0 ? CHIP_GAP_PX : 0) + widths[i]
      const after = i + 1 < widths.length ? CHIP_GAP_PX + more : 0
      if (next + after > room) break
      used = next
      fits = i + 1
    }
    setShown(fits)
  }
  useLayoutEffect(() => fitRef.current())
  useLayoutEffect(() => {
    const line = lineRef.current
    const ruler = rulerRef.current
    if (!line || !ruler || typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(() => fitRef.current())
    observer.observe(line)
    observer.observe(ruler)
    return () => observer.disconnect()
  }, [tagKey])

  const hidden = tags.slice(shown)
  const stop = (event: { stopPropagation: () => void }) => event.stopPropagation()
  const chips = tags.length > 0 && (
    <span data-testid="row-tags" className="row-tags relative flex max-w-full shrink-0 items-center gap-1.5 overflow-hidden whitespace-nowrap">
      {tags.slice(0, shown).map((tag) => (
        <TagChip key={tag.id} tag={tag} />
      ))}
      {hidden.length > 0 && (
        <button
          type="button"
          className={`${MORE_TARGET_CLASS} group focus-ring`}
          data-testid="row-tags-more"
          aria-expanded={open}
          aria-controls={restId}
          aria-label={`${open ? 'Hide' : 'Show'} ${hidden.length} more tag${hidden.length === 1 ? '' : 's'}: ${hidden.map((t) => t.name).join(', ')}`}
          onClick={(event) => {
            event.stopPropagation()
            setOpen((o) => !o)
          }}
          onKeyDown={stop}
        >
          <span className={`${MORE_CLASS} group-hover:border-ink`}>+{hidden.length}</span>
        </button>
      )}
      <span ref={rulerRef} aria-hidden="true" className="pointer-events-none invisible absolute left-0 top-0 flex gap-1.5 whitespace-nowrap">
        {tags.map((tag) => (
          <TagChip key={tag.id} tag={tag} measure />
        ))}
        <span className={MORE_TARGET_CLASS}>
          <span className={MORE_CLASS}>+{tags.length}</span>
        </span>
      </span>
    </span>
  )
  const rest = (className = '') =>
    open && hidden.length > 0 && (
      <div id={restId} data-testid="row-meta" data-row-tags-rest className={`mt-1 flex flex-wrap items-center gap-1.5 ${className}`}>
        {hidden.map((tag) => (
          <TagChip key={tag.id} tag={tag} />
        ))}
      </div>
    )
  return { lineRef, chips, rest }
}
