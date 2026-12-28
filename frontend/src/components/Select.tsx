import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import type { ReactNode, RefObject } from 'react'
import { flushSync } from 'react-dom'
import { useRouterState } from '@tanstack/react-router'
import { Button } from 'react-aria-components/Button'
import { Header } from 'react-aria-components/Header'
import { Label } from 'react-aria-components/Label'
import { ListBox, ListBoxItem, ListBoxSection } from 'react-aria-components/ListBox'
import { Popover } from 'react-aria-components/Popover'
import { Select as AriaSelect } from 'react-aria-components/Select'
import { listPlace } from '../utils/listPlace'
import type { ListPlace } from '../utils/listPlace'
import { withSelection } from '../utils/selection'
import { awaitSecond } from './doublePress'
import { Icon } from './Icon'
import { onDialogOpened, openList, topDialog } from './openDialogs'

export interface Choice {
  value: string
  label: string
  /** Shown, and can't be chosen. */
  disabled?: boolean
}

export interface ChoiceGroup {
  heading: string
  choices: readonly Choice[]
}

interface SelectProps {
  /** What the field is called. */
  label: string
  /** How the label looks. Left out, only a screen reader has it. */
  labelClassName?: string
  /** A shorter label to look at, in place of `label`, which then is the whole name: the chosen words are read after it. */
  shownLabel?: string
  /** What stands between the label and the field. */
  note?: ReactNode
  value: string
  onChange: (value: string) => void
  choices: readonly (Choice | ChoiceGroup)[]
  /** The rows are on their way: a value that none of them holds yet isn't missing. */
  loading?: boolean
  /** The closed field's edge and width: `select-field focus-ring`, or a box. */
  className: string
  disabled?: boolean
  /** Its message is `aria-describedby`'s. */
  invalid?: boolean
  'aria-describedby'?: string
  id?: string
  name?: string
  'data-testid'?: string
  'data-field'?: string
  /** The closed field. */
  fieldRef?: RefObject<HTMLButtonElement | null>
  /** It was pressed before it was there. */
  defaultOpen?: boolean
  autoFocus?: boolean
}

/** A row and its key. The library takes an empty key for "nothing chosen", and needs each to be the only one. */
interface Row extends Choice {
  key: string
}
const NOTHING = '(nothing)'

/** The rows by group, those under no heading in groups of their own. */
function keyed(choices: SelectProps['choices']): { heading?: string; rows: Row[] }[] {
  const seen = new Set<string>()
  const keyOf = ({ value }: Choice): string => {
    let key = value || NOTHING
    while (seen.has(key)) key += '+'
    seen.add(key)
    return key
  }
  return choices.map((one) => ('choices' in one ? { heading: one.heading, rows: one.choices.map((row) => ({ ...row, key: keyOf(row) })) } : { rows: [{ ...one, key: keyOf(one) }] }))
}

/**
 * What an open list does to the page around it: Escape closes only the list and Tab does nothing, the toasts wait, and
 * the list goes with the address, the width, and for a window. A change of what is seen places it anew.
 */
function WhileOpen({ close, place }: { close: () => void; place: () => void }) {
  const href = useRouterState({ select: (s) => s.location.href })
  const openedAt = useRef(href)
  useEffect(() => {
    if (href !== openedAt.current) close()
  }, [href, close])
  useLayoutEffect(() => {
    const width = window.innerWidth
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' && event.key !== 'Tab') return
      event.preventDefault()
      event.stopPropagation()
      if (event.key === 'Escape') close()
    }
    const onResize = () => {
      if (window.innerWidth !== width) close()
      else place()
    }
    // Before Back and Forward are answered, which may ask a question, the list is gone and the field has the focus.
    openList.close = () => flushSync(close)
    const forget = onDialogOpened(close)
    // They answer over everything else, and the list would stay.
    const toasts = document.querySelector('[data-toast-host]')
    toasts?.setAttribute('inert', '')
    document.addEventListener('keydown', onKey, { capture: true })
    window.addEventListener('resize', onResize)
    // A keyboard that comes up takes height from what is seen, or moves it, and says so only here.
    window.visualViewport?.addEventListener('resize', onResize)
    window.visualViewport?.addEventListener('scroll', place)
    return () => {
      openList.close = undefined
      forget()
      toasts?.removeAttribute('inert')
      document.removeEventListener('keydown', onKey, { capture: true })
      window.removeEventListener('resize', onResize)
      window.visualViewport?.removeEventListener('resize', onResize)
      window.visualViewport?.removeEventListener('scroll', place)
    }
  }, [close, place])
  return null
}

const ROW = 'account-option flex min-h-9 cursor-pointer items-center gap-3 px-3 py-1 text-sm outline-hidden'

/**
 * A short list to choose one of, on React Aria (STU-999): a closed field with the chosen words, and a panel with every row
 * under it, or over it where there is more room (`utils/listPlace`, which also keeps it off a form's Save bar). It opens
 * and closes at once, on a phone too. For an account there is
 * `AccountSelect`, which has groups, logos and a search.
 */
export function Select({
  label, labelClassName, shownLabel, note, value, onChange, choices, loading = false, className, disabled = false, invalid = false, 'aria-describedby': describedBy, id, name,
  'data-testid': testId, 'data-field': dataField, fieldRef, defaultOpen = false, autoFocus,
}: SelectProps) {
  const own = useRef<HTMLButtonElement>(null)
  const field = fieldRef ?? own
  const base = useId()
  const [nameId, wordsId] = [`${base}-name`, `${base}-words`]
  const fieldId = id ?? `${base}-field`
  const [isOpen, setOpen] = useState(defaultOpen)
  const close = useCallback(() => setOpen(false), [])
  /** The window it was opened in, while it is open. */
  const openedIn = useRef<{ top: ReturnType<typeof topDialog> } | null>(null)
  const isShown = isOpen && !disabled
  useLayoutEffect(() => {
    if (isShown) {
      openedIn.current = { top: topDialog() }
      return
    }
    setOpen(false)
    const was = openedIn.current
    openedIn.current = null
    const button = field.current
    if (!was || !button) return
    // What the list covered is under the pointer again.
    awaitSecond()
    // A window that opened meanwhile has the focus.
    if (topDialog() !== was.top) return
    // The library switches what is behind back on a moment later, and until then it can't take focus.
    for (let el = button.closest('[inert]'); el; el = el.closest('[inert]')) el.removeAttribute('inert')
    button.focus({ preventScroll: true })
  }, [isShown, field])
  const groups = keyed(choices)
  const rows = groups.flatMap((group) => group.rows)
  const list = useRef<HTMLDivElement | null>(null)
  /** The zoom the list opened at. */
  const openedScale = useRef<number | undefined>(undefined)
  const watching = useRef<(() => void) | null>(null)
  const [at, setAt] = useState<ListPlace>({ placement: 'bottom start', maxHeight: 320 })
  const place = useCallback(() => {
    const button = field.current
    // While the page is pinched to another zoom React Aria holds the list where it is, and what is seen is no measure.
    if (!button || !list.current || window.visualViewport?.scale !== openedScale.current) return
    const top = window.visualViewport?.offsetTop ?? 0
    const height = window.visualViewport?.height ?? window.innerHeight
    const bar = button.closest('[role="dialog"]')?.querySelector('[data-entry-buttons]')
    // The panel's own edge is 1px over the list and 1px under it.
    const next = listPlace(button.getBoundingClientRect(), { top, bottom: top + height }, bar?.getBoundingClientRect().top, list.current.scrollHeight + 2)
    setAt((now) => (now.placement === next.placement && now.maxHeight === next.maxHeight ? now : next))
  }, [field])
  // Placed as the list comes into the page, before it is painted, and again when its rows grow: words may wrap once a
  // font arrives or text is made larger. The rows are watched, not the list, whose own height is what is set here.
  const placeList = useCallback(
    (node: HTMLDivElement | null) => {
      watching.current?.()
      watching.current = null
      list.current = node
      if (!node) return
      openedScale.current = window.visualViewport?.scale
      const sizes = new ResizeObserver(place)
      const watch = () => {
        for (const row of node.querySelectorAll('[role="option"]')) sizes.observe(row)
      }
      const added = new MutationObserver(watch)
      added.observe(node, { childList: true, subtree: true })
      watch()
      watching.current = () => {
        added.disconnect()
        sizes.disconnect()
      }
      place()
    },
    [place],
  )
  // And again when the rows that were on their way arrive.
  useLayoutEffect(place, [place, rows.length])
  const chosen = rows.find((row) => row.value === value)
  const words = chosen?.label ?? (loading ? 'Loading…' : 'Not in this list')
  const rowOf = (row: Row) => (
    <ListBoxItem
      key={row.key}
      id={row.key}
      textValue={row.label}
      isDisabled={row.disabled}
      data-value={row.value}
      className={({ isSelected, isFocused }) => withSelection(isSelected, `${ROW} ${isFocused ? 'is-active' : ''} ${row.disabled ? 'opacity-50' : ''}`)}
    >
      <span className="min-w-0 flex-1 wrap-break-word">{row.label}</span>
      <span className="flex w-5 shrink-0 justify-center text-accent">{row === chosen && <Icon name="check" />}</span>
    </ListBoxItem>
  )
  const turn = (open: boolean) => {
    // The list is placed by where its field is, so a window on its way comes to its place first.
    if (open) for (let el: HTMLElement | null = field.current; el; el = el.parentElement) for (const move of el.getAnimations()) if (move.effect?.getComputedTiming().endTime !== Infinity) move.finish()
    setOpen(open)
  }
  const pick = (key: unknown) => {
    const picked = rows.find((row) => row.key === key)
    if (!picked) return
    // A window hears what a person changes in it from the page's own events, and the list is drawn outside of it.
    field.current?.dispatchEvent(new Event('change', { bubbles: true }))
    onChange(picked.value)
  }
  return (
    <>
      <AriaSelect className="contents" value={chosen?.key ?? null} onChange={pick} isOpen={isShown} onOpenChange={turn} isDisabled={disabled} name={name} autoFocus={autoFocus}>
        {shownLabel === undefined ? (
          <Label id={nameId} data-select-label={labelClassName === undefined ? 'unseen' : ''} className={labelClassName ?? 'sr-only'}>{label}</Label>
        ) : (
          // A label of the page's own, whose name for a button is no claim about the words in it.
          <Label id={nameId} data-select-label="unseen" className="sr-only" render={(props) => <label {...props} htmlFor={fieldId} />}>{label}</Label>
        )}
        {shownLabel !== undefined && <span aria-hidden="true" className={labelClassName} onClick={() => field.current?.focus()}>{shownLabel}</span>}
        {note}
        <Button
          ref={field}
          id={fieldId}
          className={`select-button ${className}`}
          data-select=""
          data-value={value}
          data-testid={testId}
          data-field={dataField}
          render={(props) => (
            <button
              {...props}
              aria-labelledby={shownLabel === undefined ? `${nameId} ${wordsId}` : undefined}
              aria-describedby={[shownLabel === undefined ? '' : wordsId, describedBy ?? ''].join(' ').trim() || undefined}
              aria-invalid={invalid || undefined}
            />
          )}
        >
          <span id={wordsId} data-select-words="" title={words} className="min-w-0 flex-1 truncate">{words}</span>
          <Icon name="caret-down" />
        </Button>
        <Popover
          placement={at.placement}
          maxHeight={at.maxHeight}
          shouldFlip={false}
          offset={4}
          containerPadding={8}
          className="select-panel flex w-max min-w-(--trigger-width) max-w-[min(28rem,calc(100vw-1rem))] flex-col rounded border border-line bg-surface shadow-overlay"
          // It is a list, not a window.
          render={(props) => <div {...props} role={undefined} aria-labelledby={undefined} />}
        >
          <ListBox ref={placeList} data-select-list="" className="max-h-79.5 min-h-0 overflow-y-auto overscroll-contain py-1 outline-hidden">
            {groups.map((group) =>
              group.heading === undefined ? (
                group.rows.map(rowOf)
              ) : (
                <ListBoxSection key={group.heading}>
                  <Header className="flex h-8 items-center px-3 text-xs font-semibold text-muted">{group.heading}</Header>
                  {group.rows.map(rowOf)}
                </ListBoxSection>
              ),
            )}
          </ListBox>
        </Popover>
      </AriaSelect>
      {/* Not among the library's own parts, all of which it keeps a second, unseen copy of. */}
      {isShown && <WhileOpen close={close} place={place} />}
    </>
  )
}
