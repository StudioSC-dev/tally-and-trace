import { useLayoutEffect, useRef, useState } from 'react'
import type { HTMLAttributes, ReactNode } from 'react'
import type { TagRef } from '@tally-trace/shared'
import { useRowTags } from './rowTags'

/** `gap-3` between the text, the controls and the amount, in px. */
const COLUMN_GAP_PX = 12

interface RowProps extends Omit<HTMLAttributes<HTMLElement>, 'title'> {
  /** The row's name, on its first line. */
  title: ReactNode
  /** Short marks beside the title (a saving state), on the title line. They never shrink; the title is cut instead. */
  badges?: ReactNode
  /**
   * The record's tags, on the title line after the title: as many as fit beside the title's minimum width, then a
   * "+N" that lists the rest for screen readers and opens a line under the row with their chips.
   */
  tags?: TagRef[]
  /** The one meta line under the title: short facts as sibling spans, cut to one line unless `wrap` is set. */
  meta?: ReactNode
  /**
   * The record's status (a `StatusText`, which never shrinks or wraps), first on the meta line and outside the text
   * that is cut, so the word always shows in full; the facts after it are cut instead.
   */
  status?: ReactNode
  /**
   * More meta lines, each its own `row-meta` line under the first: content that needs a line of its own
   * (a description, a warning, a decision to make). Each wraps. Falsy entries are skipped.
   */
  details?: ReactNode[]
  /** The row's own controls, in the trailing area before the amount, on the same line as the title and meta. */
  actions?: ReactNode
  /** The figure, right-aligned in its own slot so every row's amount shares one edge. */
  amount?: ReactNode
  /** What the row lists, as `data-row-kind` (for example `pending-row`); the `row` hook stays fixed. */
  kind?: string
  /** Let the meta lines wrap rather than cut, for a row with no opener: every fact it carries stays readable. */
  wrap?: boolean
  /**
   * On a phone, the meta line and every line under it take the row's full width under the title and the amount, and
   * the meta line's own parts are its flex items, so a part may take a line of its own (`basis-full`): for a row whose
   * meta must never be cut beside a wide amount (STU-815). From `sm` up the row is laid out as any other.
   * `'when-covered'`: only while a state or a button under the title, which never shrink, has no room beside the
   * row's own controls and its amount. A row where they fit keeps the usual height.
   */
  wideMeta?: boolean | 'when-covered'
  /**
   * Opens the row's record. The title becomes a button named after it, and its hit area stretches over the whole row
   * (`.row-open`), so a click anywhere but the row's own controls opens the record. The row itself is not a control,
   * so its controls (the actions, a detail's buttons, the "+N") are never inside another one.
   */
  onOpen?: () => void
  /** The record cannot be opened for now (a save of its own is in flight): the title says so and shows no pointer. */
  openDisabled?: boolean
}

/**
 * One line of a `ListSheet` (docs/design-system.md, "Ledger and Row"): square, ruled under
 * every row but the last, with the title and its meta line on the left, then the row's own
 * controls, then the amount. A row with one meta line is 56px between rules on desktop and 64px
 * on a phone. A row that opens its record takes `onOpen`; other attributes pass through to the `<article>`.
 */
export function Row({ title, badges, tags = [], meta, status, details = [], actions, amount, kind, wrap = false, wideMeta: metaWidth = false, onOpen, openDisabled = false, className = '', ...rest }: RowProps) {
  const lines = details.filter((d) => d !== undefined && d !== null && d !== false && d !== '')
  const { lineRef, chips, rest: tagsRest } = useRowTags(tags)

  // `'when-covered'`: the widths read here are the same in both layouts, so the answer never turns itself around.
  const boxRef = useRef<HTMLDivElement>(null)
  const [covered, setCovered] = useState(false)
  const roomRef = useRef<() => void>(() => undefined)
  roomRef.current = () => {
    const box = boxRef.current
    if (!box || metaWidth !== 'when-covered') return
    const widest = (of: string) => Math.max(0, ...[...box.querySelectorAll<HTMLElement>(of)].map((e) => e.getBoundingClientRect().width))
    const beside = ['[data-testid="row-actions"]', '[data-testid="row-amount"]'].map(widest).filter((width) => width > 0)
    const room = beside.reduce((left, width) => left - width - COLUMN_GAP_PX, box.clientWidth)
    setCovered(widest('[data-testid="row-meta"] :is([data-status], button)') > room)
  }
  useLayoutEffect(() => roomRef.current())
  useLayoutEffect(() => {
    const box = boxRef.current
    if (!box || metaWidth !== 'when-covered' || typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(() => roomRef.current())
    observer.observe(box)
    return () => observer.disconnect()
  }, [metaWidth])
  const wideMeta = metaWidth === 'when-covered' ? covered : metaWidth

  const cut = wrap ? 'break-words' : 'truncate'
  // `wideMeta` on a phone: a grid with the title and the amount (and any actions) on its first line, and each line under
  // the title across the whole row; the left column's box and the meta text's box drop out (`contents`). The amount's
  // figure takes the title's 24px line (rather than its own 26px), so the first line keeps the title line's height.
  const wide = {
    grid: wideMeta ? `max-sm:grid max-sm:gap-x-3 max-sm:gap-y-0 ${actions !== undefined ? 'max-sm:grid-cols-[minmax(0,1fr)_auto_auto]' : 'max-sm:grid-cols-[minmax(0,1fr)_auto]'}` : '',
    left: wideMeta ? 'max-sm:contents' : '',
    first: wideMeta ? 'max-sm:col-start-1 max-sm:row-start-1' : '',
    line: wideMeta ? 'max-sm:col-span-full' : '',
    metaLine: wideMeta ? 'max-sm:col-span-full max-sm:flex-wrap max-sm:gap-y-0' : '',
    metaText: wideMeta ? 'max-sm:contents' : '',
    trailing: wideMeta ? 'max-sm:row-start-1' : '',
    // Its buttons are taller than the title's line, and stay clear of the line under it.
    buttons: wideMeta ? 'max-sm:py-0.5' : '',
    amount: wideMeta ? 'max-sm:[&>*]:leading-6' : '',
  }
  return (
    <article
      className={`block rounded-none border-b border-line px-4 py-3 last:border-b-0 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent sm:py-2 ${onOpen ? 'row-opener relative' : ''} ${className}`}
      {...rest}
      data-testid="row"
      data-row-kind={kind}
    >
      <div ref={boxRef} className={`flex items-center gap-3 ${wide.grid}`}>
        <div className={`min-w-0 flex-1 ${wide.left}`}>
          <div ref={lineRef} className={`flex min-w-0 items-center gap-2 ${wide.first}`}>
            {onOpen ? (
              <button
                type="button"
                data-testid="row-open"
                data-row-title
                aria-disabled={openDisabled ? 'true' : undefined}
                className={`row-open min-w-0 truncate text-left text-base font-semibold text-ink ${openDisabled ? 'cursor-default' : ''}`}
                onClick={onOpen}
              >
                {title}
              </button>
            ) : (
              <p data-row-title className="min-w-0 truncate text-base font-semibold text-ink">
                {title}
              </p>
            )}
            {badges !== undefined && (
              <span data-testid="row-badges" data-row-badge className="flex shrink-0 items-center gap-1.5">
                {badges}
              </span>
            )}
            {chips}
          </div>
          {status !== undefined ? (
            <div data-testid="row-meta" className={`flex min-w-0 items-center gap-3 text-xs text-muted ${wide.metaLine}`}>
              {status}
              {meta !== undefined && <p className={`${cut} min-w-0 space-x-3 ${wide.metaText}`}>{meta}</p>}
            </div>
          ) : (
            meta !== undefined && (
              <p data-testid="row-meta" className={`${cut} space-x-3 text-xs text-muted ${wide.line}`}>
                {meta}
              </p>
            )
          )}
          {tagsRest(wide.line)}
          {lines.map((line, i) => (
            <div key={i} data-testid="row-meta" className={`mt-1 break-words text-xs text-body ${wide.line}`}>
              {line}
            </div>
          ))}
        </div>
        {actions !== undefined && (
          <div data-testid="row-actions" className={`row-actions flex shrink-0 items-center gap-2 ${wide.trailing} ${wide.buttons}`}>
            {actions}
          </div>
        )}
        {amount !== undefined && (
          <div data-testid="row-amount" className={`shrink-0 text-right ${wide.trailing} ${wide.amount}`}>
            {amount}
          </div>
        )}
      </div>
    </article>
  )
}
