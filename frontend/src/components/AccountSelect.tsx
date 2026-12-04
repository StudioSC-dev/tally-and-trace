import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { CSSProperties, KeyboardEvent as ReactKeyboardEvent, ReactNode } from 'react'
import { createPortal, flushSync } from 'react-dom'
import { filterPickerGroups, pickerOptionNames, recentPicks } from '@tally-trace/shared'
import type { PickerGroup, PickerId, PickerOption } from '@tally-trace/shared'
import { AccountMark } from './bankLogo/BankMark'
import type { MarkHolder } from './bankLogo/banks'
import { AccountNetworkMark } from './cardNetwork/CardNetworkMark'
import { Button } from './Button'
import { Icon } from './Icon'
import { useOverlayHost } from './OverlayHost'
import { selectionClass } from '../utils/selection'

/** A phone: a coarse pointer at a narrow width. The list opens as a bottom sheet there. */
const PHONE = '(pointer: coarse) and (max-width: 639.98px)'
const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
/** Body children that are never made inert. */
const NEVER_INERT = new Set(['SCRIPT', 'STYLE', 'TEMPLATE', 'LINK'])
/** The open list's tallest height on desktop, and its gap from the trigger and the viewport's edges (px). */
const POPUP_MAX = 360
const POPUP_MIN = 160
const POPUP_WIDTH_MIN = 320
const GAP = 4
const EDGE = 8

/** The option for an empty value ("None"), listed first. Picking it clears the value. */
export interface AccountSelectLeading {
  label: string
}

/** The value as stored when it is not one of the options (an account the caller can no longer pick). */
export interface AccountSelectStored {
  label: string
  /** Shown but not pickable. */
  disabled?: boolean
}

export interface AccountSelectProps {
  /** The options, grouped (`accountPickerGroups`); an option without a bank or network shows no mark. */
  groups: PickerGroup[]
  value: PickerId | undefined
  onChange: (id: PickerId | undefined) => void
  /** The field's name: the phone sheet's title and the list's name. */
  label: string
  /** The id of the field's visible label. */
  labelledBy: string
  /** The trigger's id, for a `<label htmlFor>`. */
  id?: string
  /** The field's error, while it has one. */
  describedBy?: string
  invalid?: boolean
  /** On the trigger, so a form can find and focus the field. */
  dataField?: string
  testId?: string
  /** The form's own check: a value is needed to submit (a hidden input carries the constraint). */
  required?: boolean
  disabled?: boolean
  /** Picking the chosen option again clears the value. */
  deselectable?: boolean
  leading?: AccountSelectLeading
  /**
   * A value no option holds (and no `stored` names) shows as the leading row, as a native select shows its first
   * option; picking the leading row still clears it.
   */
  unmatchedAsLeading?: boolean
  stored?: AccountSelectStored
  /** Shown in the open list when there is nothing to pick. */
  emptyText?: string
  /** The trigger's text with no value. */
  placeholder?: string
  /** The user's recent picks and the pinned account, for the Recent group (D4). */
  recentIds?: readonly PickerId[]
  pinnedId?: PickerId
}

type RowKind = 'leading' | 'stored' | 'option'

interface Row {
  domId: string
  kind: RowKind
  option?: PickerOption
  disabled: boolean
  selected: boolean
  /** A copy in the Recent group: never the selected listing, and named apart from the account's row in its group. */
  recent?: boolean
}

interface Block {
  key: string
  label: string | null
  headingId: string
  depth: number
  rows: Row[]
  children: Block[]
}

const domSafe = (s: string): string => s.replace(/[^A-Za-z0-9_-]/g, '_')

const markHolder = (o: PickerOption | undefined): MarkHolder | null =>
  o?.accountType === undefined ? null : { account_type: o.accountType, bank: o.bank ?? null, card_network: o.cardNetwork ?? null }

function flatten(groups: readonly PickerGroup[]): PickerOption[] {
  const out: PickerOption[] = []
  for (const g of groups) {
    out.push(...g.options)
    if (g.children) out.push(...flatten(g.children))
  }
  return out
}

/** Every row of the blocks, in order. */
const rowsOf = (blocks: readonly Block[]): Row[] => blocks.flatMap((b) => [...b.rows, ...rowsOf(b.children)])

/** The logo slot, the name and its second line, the network logo, the currency and the check, as a row and the trigger show them. */
function OptionLine({
  option,
  ordinal,
  label,
  selected,
  check,
  decorative,
}: {
  option?: PickerOption
  ordinal: number | null
  label: string
  selected: boolean
  check: boolean
  /**
   * The text is hidden from assistive tech too: a row is named by its D7 name instead. The logos always are: the bank
   * is in the second line, and the trigger's name is its visible text.
   */
  decorative: boolean
}) {
  const hidden = decorative || undefined
  const holder = markHolder(option)
  const detail = option?.detail ?? ''
  const ordinalText = ordinal === null ? '' : `(${ordinal})`
  return (
    <>
      <span className="flex w-11 shrink-0 justify-center" aria-hidden="true" data-account-option-mark="">
        <AccountMark account={holder} size="meta" />
      </span>
      <span className="min-w-0 flex-1" aria-hidden={hidden}>
        <span className={`block truncate text-sm ${selected ? 'font-semibold text-ink' : 'font-medium text-ink'}`} data-account-option-name="">
          {label}
        </span>
        {(detail !== '' || ordinalText !== '') && (
          // The bank line is cut short when it is too long; the ordinal never is, so it does not shrink.
          <span className="flex min-w-0 text-xs font-normal text-muted" data-account-option-detail="">
            {detail !== '' && <span className="min-w-0 truncate">{detail}</span>}
            {detail !== '' && ordinalText !== '' && ' '}
            {ordinalText !== '' && (
              <span className={`shrink-0 whitespace-nowrap${detail !== '' ? ' ml-1' : ''}`} data-account-option-ordinal="">
                {ordinalText}
              </span>
            )}
          </span>
        )}
      </span>
      {holder !== null && (
        <span className="flex shrink-0" aria-hidden="true">
          <AccountNetworkMark account={holder} size="meta" />
        </span>
      )}
      {option?.hint !== undefined && (
        <span className="shrink-0 text-xs font-medium text-muted" aria-hidden={hidden} data-account-option-currency="">
          {option.hint}
        </span>
      )}
      {check && (
        <span className="flex w-5 shrink-0 justify-center text-accent" aria-hidden={hidden} data-account-option-check="">
          {selected && <Icon name="check" />}
        </span>
      )}
    </>
  )
}

/**
 * Pick one account (STU-818, docs/design-system.md "Account dropdown"). The closed field is an underlined trigger
 * showing the chosen account's logo, name, bank line and currency. Opening it shows a searchable list grouped by
 * account type, headed by a Recent group when the list is long: on desktop a popup under the trigger, with focus in
 * its search box (a combobox driving the listbox by `aria-activedescendant`); on a phone a modal bottom sheet with
 * a Done button. The popup portals into the surrounding surface's overlay host (`OverlayHost`), else the body.
 *
 * Keys: arrows move the active option, Enter picks it, Escape closes without change (one Escape: it is stopped in
 * the capture phase), and on desktop Tab and Shift+Tab close without change and move on as if the popup were not
 * there. A pick or Escape returns focus to the trigger.
 */
export function AccountSelect({
  groups,
  value,
  onChange,
  label,
  labelledBy,
  id,
  describedBy,
  invalid,
  dataField,
  testId,
  required = false,
  disabled = false,
  deselectable = false,
  leading,
  unmatchedAsLeading = false,
  stored,
  emptyText,
  placeholder = 'Choose an account',
  recentIds,
  pinnedId,
}: AccountSelectProps) {
  const host = useOverlayHost()
  const baseId = `account-select-${domSafe(useId())}`
  const listId = `${baseId}-list`
  const valueId = `${baseId}-value`
  const sheetTitleId = `${baseId}-title`
  const sheetId = `${baseId}-sheet`
  const [open, setOpen] = useState(false)
  const [mode, setMode] = useState<'popup' | 'sheet'>('popup')
  // Whether the next open is the phone sheet, so the closed trigger says what it opens.
  const [phone, setPhone] = useState(() => typeof window.matchMedia === 'function' && window.matchMedia(PHONE).matches)
  const [query, setQuery] = useState('')
  const [activeState, setActiveState] = useState<string | null>(null)
  const [pos, setPos] = useState<CSSProperties | null>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const searchRef = useRef<HTMLInputElement>(null)
  const popupRef = useRef<HTMLDivElement>(null)
  const sheetRef = useRef<HTMLDivElement>(null)
  // Whether closing returns focus to the trigger (a pick, Escape, Done, Tab), read as the open state is torn down.
  const refocus = useRef(false)

  const options = useMemo(() => flatten(groups), [groups])
  const byId = useMemo(() => {
    const map = new Map<PickerId, PickerOption>()
    for (const o of options) if (!map.has(o.id)) map.set(o.id, o)
    return map
  }, [options])
  const names = useMemo(() => pickerOptionNames(groups), [groups])
  const current = value === undefined ? undefined : byId.get(value)
  const showStored = stored !== undefined && value !== undefined && current === undefined
  const shownAsLeading = unmatchedAsLeading && leading !== undefined && value !== undefined && current === undefined && !showStored
  const nameOf = (o: PickerOption): string => names.get(o.id)?.name ?? o.label
  const ordinalOf = (o: PickerOption): number | null => names.get(o.id)?.ordinal ?? null

  const q = query.trim()
  const filtered = useMemo(() => filterPickerGroups(groups, q), [groups, q])
  const recent = useMemo(
    () => (q === '' ? recentPicks(groups, { selected: value === undefined ? [] : [value], recentIds, pinnedId }) : []),
    [groups, q, value, recentIds, pinnedId],
  )
  // The list: the leading and stored options, the Recent group, then the groups. A recent option is listed twice: the
  // row in its type group is the account's one selected listing, and the Recent copy is a shortcut named ", recent".
  const { lead, blocks } = useMemo(() => {
    const matchesQuery = (text: string): boolean => q === '' || text.toLocaleLowerCase('en').includes(q.toLocaleLowerCase('en'))
    const optionRow = (o: PickerOption, section: string): Row => ({
      domId: `${baseId}-o-${domSafe(section)}-${domSafe(String(o.id))}`,
      kind: 'option',
      option: o,
      disabled: false,
      selected: section !== 'recent' && value !== undefined && o.id === value,
      recent: section === 'recent',
    })
    const build = (g: PickerGroup, depth: number): Block => ({
      key: g.key,
      label: g.label,
      headingId: `${baseId}-h-${domSafe(g.key)}`,
      depth,
      rows: g.options.map((o) => optionRow(o, g.key)),
      children: (g.children ?? []).map((c) => build(c, depth + 1)),
    })
    const leadRows: Row[] = []
    if (leading && matchesQuery(leading.label)) {
      leadRows.push({ domId: `${baseId}-leading`, kind: 'leading', disabled: false, selected: value === undefined || shownAsLeading })
    }
    if (showStored && stored && matchesQuery(stored.label)) {
      leadRows.push({ domId: `${baseId}-stored`, kind: 'stored', disabled: stored.disabled === true, selected: true })
    }
    const out: Block[] = []
    const recentOptions = recent.map((rid) => byId.get(rid)).filter((o): o is PickerOption => o !== undefined)
    if (recentOptions.length > 0) {
      out.push({
        key: 'recent',
        label: 'Recent',
        headingId: `${baseId}-h-recent`,
        depth: 0,
        rows: recentOptions.map((o) => optionRow(o, 'recent')),
        children: [],
      })
    }
    out.push(...filtered.groups.map((g) => build(g, 0)))
    return { lead: leadRows, blocks: out }
  }, [baseId, byId, filtered, leading, recent, shownAsLeading, showStored, stored, value, q])

  const rows = useMemo(() => [...lead, ...rowsOf(blocks)], [lead, blocks])
  const enabledRows = useMemo(() => rows.filter((r) => !r.disabled), [rows])
  // The active option stays put while it is listed; when filtering removes it, it moves to the first match, or none.
  const active = activeState !== null && enabledRows.some((r) => r.domId === activeState) ? activeState : (enabledRows[0]?.domId ?? null)
  useEffect(() => {
    if (open && active !== activeState) setActiveState(active)
  }, [open, active, activeState])

  const close = useCallback((returnFocus: boolean) => {
    refocus.current = returnFocus
    setOpen(false)
    setQuery('')
    setPos(null)
  }, [])
  const closeRef = useRef(close)
  closeRef.current = close

  const openList = () => {
    if (disabled) return
    const sheet = typeof window.matchMedia === 'function' && window.matchMedia(PHONE).matches
    setMode(sheet ? 'sheet' : 'popup')
    // Placed before it shows, so the search box is visible (and can take focus) on the first paint.
    if (!sheet) place()
    // The chosen account is active first: its Recent copy when listed, so Recent stays in view and the arrows walk the
    // shortcuts, else its selected row; with none, the first option.
    const chosen =
      enabledRows.find((r) => r.recent === true && value !== undefined && r.option?.id === value) ??
      rows.find((r) => r.selected && !r.disabled) ??
      enabledRows[0]
    setActiveState(chosen?.domId ?? null)
    setQuery('')
    setOpen(true)
  }

  const choose = (row: Row) => {
    if (row.disabled) return
    // As a native select, picking the chosen option again changes nothing, unless the field clears that way.
    if (row.kind === 'leading') {
      if (value !== undefined) onChange(undefined)
    } else if (row.kind === 'option' && row.option) {
      if (value !== row.option.id) onChange(row.option.id)
      else if (deselectable) onChange(undefined)
    }
    close(true)
  }

  // Desktop: the popup sits under the trigger, or over it when there is more room above, inside the viewport.
  const place = useCallback(() => {
    const trigger = triggerRef.current
    if (!trigger) return
    const r = trigger.getBoundingClientRect()
    const vw = document.documentElement.clientWidth
    const vh = window.innerHeight
    const below = vh - r.bottom - GAP - EDGE
    const above = r.top - GAP - EDGE
    const up = below < Math.min(POPUP_MAX, 240) && above > below
    const maxHeight = Math.max(POPUP_MIN, Math.min(POPUP_MAX, up ? above : below))
    const width = Math.min(Math.max(r.width, POPUP_WIDTH_MIN), vw - 2 * EDGE)
    const left = Math.min(Math.max(EDGE, r.left), vw - width - EDGE)
    setPos(up ? { left, width, maxHeight, bottom: vh - r.top + GAP } : { left, width, maxHeight, top: r.bottom + GAP })
  }, [])

  // While open: focus in the search box, one Escape closes only the list, and on a phone the sheet is modal (the
  // rest is inert and the surface's Tab trap is suspended). Undone on close, and focus goes back to the trigger.
  useLayoutEffect(() => {
    if (!open) return
    const trigger = triggerRef.current
    const made: Element[] = []
    let resume: (() => void) | null = null
    if (mode === 'sheet') {
      resume = host?.suspendTrap() ?? null
      for (let el: Element | null = sheetRef.current; el && el.parentElement && el !== document.body; el = el.parentElement) {
        for (const sibling of Array.from(el.parentElement.children)) {
          if (sibling === el || NEVER_INERT.has(sibling.tagName) || sibling.hasAttribute('inert')) continue
          sibling.setAttribute('inert', '')
          made.push(sibling)
        }
      }
    } else {
      place()
    }
    searchRef.current?.focus({ preventScroll: true })
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      event.stopPropagation()
      event.preventDefault()
      closeRef.current(true)
    }
    document.addEventListener('keydown', onKey, { capture: true })
    return () => {
      document.removeEventListener('keydown', onKey, { capture: true })
      // Inert off first: an inert element can't take focus back.
      for (const el of made) el.removeAttribute('inert')
      resume?.()
      if (refocus.current && trigger?.isConnected) trigger.focus({ preventScroll: true })
      refocus.current = false
    }
  }, [open, mode, host, place])

  useEffect(() => {
    if (typeof window.matchMedia !== 'function') return
    const media = window.matchMedia(PHONE)
    const update = () => setPhone(media.matches)
    update()
    media.addEventListener('change', update)
    return () => media.removeEventListener('change', update)
  }, [])

  // Desktop: a press outside the popup and the trigger closes it, changing nothing; scrolling and resizing move it.
  useEffect(() => {
    if (!open || mode !== 'popup') return
    const onDown = (event: PointerEvent) => {
      const target = event.target
      if (!(target instanceof Node)) return
      if (popupRef.current?.contains(target) || triggerRef.current?.contains(target)) return
      closeRef.current(false)
    }
    document.addEventListener('pointerdown', onDown, { capture: true })
    window.addEventListener('scroll', place, { capture: true })
    window.addEventListener('resize', place)
    return () => {
      document.removeEventListener('pointerdown', onDown, { capture: true })
      window.removeEventListener('scroll', place, { capture: true })
      window.removeEventListener('resize', place)
    }
  }, [open, mode, place])

  // The active option scrolls into view (its scroll margin clears the sticky headings).
  useEffect(() => {
    if (!open || active === null) return
    document.getElementById(active)?.scrollIntoView({ block: 'nearest' })
  }, [open, active])

  const move = (key: 'ArrowDown' | 'ArrowUp') => {
    if (enabledRows.length === 0) return
    const at = enabledRows.findIndex((r) => r.domId === active)
    const next = at === -1 ? (key === 'ArrowDown' ? 0 : enabledRows.length - 1) : Math.min(Math.max(at + (key === 'ArrowDown' ? 1 : -1), 0), enabledRows.length - 1)
    setActiveState(enabledRows[next].domId)
  }

  const onSearchKeyDown = (event: ReactKeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      move(event.key)
    } else if (event.key === 'Enter') {
      // Never submits a surrounding form; only a listed option can be picked.
      event.preventDefault()
      const row = rows.find((r) => r.domId === active)
      if (row) choose(row)
    } else if (event.key === 'Tab' && mode === 'popup') {
      // Closed at once and focus put back on the trigger, so the browser's own Tab moves on from the trigger, as if
      // the popup were not there.
      refocus.current = true
      flushSync(() => {
        setOpen(false)
        setQuery('')
        setPos(null)
      })
    }
  }

  const onTriggerKeyDown = (event: ReactKeyboardEvent<HTMLButtonElement>) => {
    if (open || (event.key !== 'ArrowDown' && event.key !== 'ArrowUp')) return
    event.preventDefault()
    openList()
  }

  // The phone sheet owns Tab: it cycles through the sheet's own controls.
  const trapSheetTab = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key !== 'Tab') return
    const items = Array.from(sheetRef.current?.querySelectorAll<HTMLElement>(FOCUSABLE) ?? [])
    const first = items[0]
    const last = items[items.length - 1]
    if (!first || !last) {
      event.preventDefault()
      return
    }
    const focused = document.activeElement
    if (!sheetRef.current?.contains(focused)) {
      event.preventDefault()
      first.focus()
    } else if (event.shiftKey && focused === first) {
      event.preventDefault()
      last.focus()
    } else if (!event.shiftKey && focused === last) {
      event.preventDefault()
      first.focus()
    }
  }

  const rowLabel = (row: Row): string =>
    row.kind === 'leading' ? (leading?.label ?? '') : row.kind === 'stored' ? (stored?.label ?? '') : row.option ? nameOf(row.option) : ''

  const renderRow = (row: Row, scrollMargin: string): ReactNode => (
    <div
      key={row.domId}
      id={row.domId}
      role="option"
      aria-selected={row.selected}
      aria-disabled={row.disabled || undefined}
      data-account-option={row.kind}
      data-account-id={row.option ? String(row.option.id) : undefined}
      data-active={row.domId === active ? 'true' : undefined}
      onMouseDown={(event) => event.preventDefault()}
      onMouseMove={() => {
        if (!row.disabled && row.domId !== active) setActiveState(row.domId)
      }}
      onClick={() => choose(row)}
      className={`${selectionClass(row.selected)} account-option ${scrollMargin} flex min-h-11 cursor-pointer items-center gap-3 px-3 py-1${
        row.domId === active ? ' is-active' : ''
      }${row.disabled ? ' cursor-not-allowed opacity-50' : ''}`}
    >
      {row.kind === 'option' && row.option ? (
        <>
          <OptionLine option={row.option} ordinal={ordinalOf(row.option)} label={row.option.label} selected={row.selected} check decorative />
          {/* The D7 name, read in place of the visible parts; a Recent copy says so, so no two options share a name. */}
          <span className="sr-only">{row.recent ? `${rowLabel(row)}, recent` : rowLabel(row)}</span>
        </>
      ) : (
        <>
          <span className="w-11 shrink-0" />
          <span className="min-w-0 flex-1 truncate text-sm">{rowLabel(row)}</span>
          <span className="flex w-5 shrink-0 justify-center text-accent" aria-hidden="true" data-account-option-check="">
            {row.selected && <Icon name="check" />}
          </span>
        </>
      )}
    </div>
  )

  // A group's heading stays in view while its rows scroll; a nested group's heading sits under its parent's.
  const renderBlock = (b: Block): ReactNode => {
    const headingClass = `sticky ${b.depth > 0 ? 'top-8' : 'top-0'} z-10 flex h-8 items-center bg-surface px-3 text-xs font-semibold text-muted`
    const margin = b.depth > 0 ? 'scroll-mt-16' : 'scroll-mt-8'
    const heading =
      b.label === null ? null : (
        <div id={b.headingId} data-account-group-heading={b.key} className={headingClass}>
          {b.label}
        </div>
      )
    return (
      <div key={b.key} data-account-group={b.key}>
        {b.rows.length > 0 ? (
          <div role="group" aria-labelledby={b.label === null ? undefined : b.headingId}>
            {heading}
            {b.rows.map((r) => renderRow(r, b.label === null ? '' : margin))}
          </div>
        ) : (
          heading
        )}
        {b.children.map(renderBlock)}
      </div>
    )
  }

  const nothing = options.length === 0 && !leading && !showStored
  const status = q === '' ? '' : filtered.count === 0 ? 'No matches' : `${filtered.count} ${filtered.count === 1 ? 'match' : 'matches'}`

  const list = (
    <>
      <div className="flex items-center gap-2 border-b border-line px-3 py-2 text-muted">
        <Icon name="search" />
        <input
          ref={searchRef}
          type="text"
          role="combobox"
          aria-label="Search accounts"
          aria-autocomplete="list"
          aria-expanded="true"
          aria-controls={listId}
          aria-activedescendant={active ?? undefined}
          aria-describedby={describedBy}
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={onSearchKeyDown}
          placeholder="Search accounts or banks"
          autoComplete="off"
          data-account-select-search=""
          className="min-w-0 flex-1 bg-transparent py-1 text-sm text-ink placeholder:text-muted"
        />
      </div>
      <p aria-live="polite" className="sr-only" data-account-select-status="">
        {status}
      </p>
      {nothing && emptyText !== undefined && (
        <p className="px-4 py-3 text-sm text-muted" data-account-select-empty="">
          {emptyText}
        </p>
      )}
      {!nothing && q !== '' && filtered.count === 0 && lead.length === 0 && (
        <p className="px-4 py-3 text-sm text-muted" data-account-select-no-matches="">
          No matches
        </p>
      )}
      <div
        id={listId}
        role="listbox"
        aria-label={label}
        data-account-select-list=""
        className="min-h-0 flex-1 overflow-y-auto overscroll-contain pb-1"
      >
        {lead.map((r) => renderRow(r, ''))}
        {blocks.map(renderBlock)}
      </div>
    </>
  )

  const portalTarget = host?.element ?? document.body
  const overlay = !open
    ? null
    : mode === 'popup'
      ? createPortal(
          <div
            ref={popupRef}
            data-account-select-popup=""
            className="fixed z-10 flex flex-col rounded-lg border border-line bg-surface shadow-dialog"
            style={pos ?? { visibility: 'hidden', top: 0, left: 0 }}
          >
            {list}
          </div>,
          portalTarget,
        )
      : createPortal(
          // On the body (no surface's host) the sheet stacks as a page dialog does (z-50), over the app's navigation.
          <div ref={sheetRef} data-account-select-sheet="" className={`fixed inset-0 ${host ? 'z-10' : 'z-50'}`}>
            <div className="absolute inset-0 bg-scrim/60" aria-hidden="true" onClick={() => close(true)} />
            <div
              id={sheetId}
              role="dialog"
              aria-modal="true"
              aria-labelledby={sheetTitleId}
              onKeyDown={trapSheetTab}
              className="absolute inset-x-0 bottom-0 flex flex-col rounded-t-lg bg-surface shadow-dialog"
              style={{ maxHeight: '85vh' }}
            >
              <h2 id={sheetTitleId} className="px-4 pb-2 pt-4 text-lg font-semibold text-ink">
                {label}
              </h2>
              {list}
              <div className="safe-area-bottom border-t border-line px-4 py-3">
                <Button variant="primary" className="w-full" onClick={() => close(true)} data-account-select-done="">
                  Done
                </Button>
              </div>
            </div>
          </div>,
          portalTarget,
        )

  // On a phone the trigger opens the sheet, a dialog, and controls it; on desktop it opens and controls the listbox.
  const sheetLayout = open ? mode === 'sheet' : phone
  // The trigger: the chosen account as a row shows it, the stored value's or the leading option's words, or the placeholder.
  const valueText = current
    ? nameOf(current)
    : showStored && stored
      ? stored.label
      : (value === undefined || shownAsLeading) && leading
        ? leading.label
        : placeholder
  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        id={id}
        data-field={dataField}
        data-testid={testId}
        data-account-select-trigger=""
        aria-haspopup={sheetLayout ? 'dialog' : 'listbox'}
        aria-expanded={open}
        aria-controls={open ? (sheetLayout ? sheetId : listId) : undefined}
        aria-labelledby={`${labelledBy} ${valueId}`}
        aria-describedby={describedBy}
        aria-invalid={invalid || undefined}
        disabled={disabled}
        onClick={() => (open ? close(true) : openList())}
        onKeyDown={onTriggerKeyDown}
        className="input-field focus-ring flex min-h-11 items-center gap-3 text-left disabled:cursor-not-allowed disabled:opacity-50"
      >
        {/* The field's name is its label and what it shows, word for word. */}
        <span id={valueId} className="flex min-w-0 flex-1 items-center gap-3">
          {current ? (
            <OptionLine option={current} ordinal={ordinalOf(current)} label={current.label} selected={false} check={false} decorative={false} />
          ) : (
            <>
              <span className="w-11 shrink-0" />
              <span className={`min-w-0 flex-1 truncate text-sm ${valueText === placeholder ? 'text-muted' : 'text-ink'}`}>{valueText}</span>
            </>
          )}
        </span>
        <span className="shrink-0 text-muted">
          <Icon name="caret-down" />
        </span>
      </button>
      {required && (
        <input
          tabIndex={-1}
          aria-hidden="true"
          className="sr-only"
          required
          value={value === undefined ? '' : String(value)}
          onChange={() => undefined}
          onFocus={() => triggerRef.current?.focus()}
          data-field={dataField}
        />
      )}
      {overlay}
    </>
  )
}
