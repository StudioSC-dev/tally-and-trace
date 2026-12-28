import { useCallback, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { KeyboardEvent as ReactKeyboardEvent, ReactNode } from 'react'
import { createPortal, flushSync } from 'react-dom'
import {
  filterPickerGroups,
  groupCheckState,
  groupOptionIds,
  pickerOptionNames,
  recentPicks,
  sameIds,
  setIdsChecked,
} from '@tally-trace/shared'
import type { PickerGroup, PickerId, PickerOption } from '@tally-trace/shared'
import { AccountMark } from './bankLogo/BankMark'
import { AccountSheet, OptionLine } from './AccountListParts'
import {
  domSafe,
  flattenOptions,
  focusablesIn,
  isPhoneNow,
  markHolder,
  useOverlayEffects,
  usePhoneLayout,
  usePopupPlacement,
} from './accountOverlay'
import { Button } from './Button'
import { Icon } from './Icon'
import { useOverlayHost } from './OverlayHost'

/** The most logos the closed trigger stacks. */
const TRIGGER_LOGOS = 3

/** A selected id no option holds, listed anyway so it can be cleared (an envelope's saved, inactive account). */
export interface AccountMultiSelectUnlisted {
  id: PickerId
  label: string
}

export interface AccountMultiSelectProps {
  /** The options, grouped (`accountPickerGroups`); an option without a bank or network shows no mark. */
  groups: PickerGroup[]
  /** The selected ids, in the order they were picked. */
  value: readonly PickerId[]
  onChange: (ids: PickerId[]) => void
  /** The field's name: the popup's and the phone sheet's. */
  label: string
  /** The id of the field's visible label. */
  labelledBy: string
  /** The field's error, while it has one. */
  describedBy?: string
  invalid?: boolean
  /** On the trigger, so a form can find and focus the field. */
  dataField?: string
  /** The trigger's text with nothing selected ("All accounts", or what the field needs). */
  emptyText: string
  /** The empty text asks for a pick (shown muted, as a placeholder) rather than naming a state. */
  emptyIsPrompt?: boolean
  /** Selected ids no option holds that the caller lists anyway, each as a checked row that can be cleared. */
  unlisted?: readonly AccountMultiSelectUnlisted[]
  /** The user's recent picks and the pinned account, for the Recent group (D4). */
  recentIds?: readonly PickerId[]
  pinnedId?: PickerId
}

interface GroupBlock {
  key: string
  /** The heading, and the group checkbox's name ("All Shared Credit"). */
  label: string | null
  path: string
  depth: number
  /** The group's ids in scope: all of them, or those matching the search while one is typed. */
  ids: PickerId[]
  options: PickerOption[]
  children: GroupBlock[]
}

/**
 * Pick several accounts (STU-820, docs/design-system.md "Account filter"). The closed field is an underlined trigger
 * showing up to three stacked logos of the selected accounts and how many there are, or the caller's empty text.
 * Opening it shows a search box and the accounts grouped by type, each with a checkbox and an "Only" button, under a
 * group checkbox (checked, partly checked or clear) that can also collapse its group; Clear and Done close the list.
 * A long list is headed by a Recent group (the selection when it opened, recents, the pinned account). On desktop the
 * list is a non-modal popup under the trigger; on a phone a modal bottom sheet. It portals into the surrounding
 * surface's overlay host (`OverlayHost`), else the body.
 *
 * Each change applies at once, as a checkbox does. Keys: Tab moves through the controls in order; Tab past the last
 * (or Shift+Tab before the first) closes the popup and moves on as if it were not there; Escape closes (one Escape:
 * it is stopped in the capture phase), as does Done; both return focus to the trigger.
 */
export function AccountMultiSelect({
  groups,
  value,
  onChange,
  label,
  labelledBy,
  describedBy,
  invalid,
  dataField,
  emptyText,
  emptyIsPrompt = false,
  unlisted = [],
  recentIds,
  pinnedId,
}: AccountMultiSelectProps) {
  const host = useOverlayHost()
  const baseId = `account-multi-${domSafe(useId())}`
  const popupId = `${baseId}-popup`
  const listId = `${baseId}-list`
  const valueId = `${baseId}-value`
  const sheetTitleId = `${baseId}-title`
  const sheetId = `${baseId}-sheet`
  const [open, setOpen] = useState(false)
  const [mode, setMode] = useState<'popup' | 'sheet'>('popup')
  const phone = usePhoneLayout()
  const [query, setQuery] = useState('')
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(() => new Set())
  // The selection when the list opened: the Recent group is built from it, so a row does not jump in as it is ticked.
  const [openedWith, setOpenedWith] = useState<readonly PickerId[]>([])
  const triggerRef = useRef<HTMLButtonElement>(null)
  const { pos, place, clear: clearPos } = usePopupPlacement(triggerRef)
  const searchRef = useRef<HTMLInputElement>(null)
  const popupRef = useRef<HTMLDivElement>(null)
  const sheetRef = useRef<HTMLDivElement>(null)
  const doneRef = useRef<HTMLButtonElement>(null)
  const refocus = useRef(false)
  const listRef = useRef<HTMLDivElement>(null)
  // A removed unavailable-account row takes its focus with it: the row's neighbour (or the search box) gets it instead.
  const refocusAfterRemove = useRef<{ from: HTMLElement; to: HTMLElement | null } | null>(null)
  useLayoutEffect(() => {
    const pending = refocusAfterRemove.current
    if (!pending) return
    refocusAfterRemove.current = null
    if (pending.from.isConnected) return
    const to = pending.to?.isConnected ? pending.to : searchRef.current
    to?.focus()
  })

  const options = useMemo(() => flattenOptions(groups), [groups])
  const byId = useMemo(() => {
    const map = new Map<PickerId, PickerOption>()
    for (const o of options) if (!map.has(o.id)) map.set(o.id, o)
    return map
  }, [options])
  const names = useMemo(() => pickerOptionNames(groups), [groups])
  const nameOf = (o: PickerOption): string => names.get(o.id)?.name ?? o.label
  const ordinalOf = (o: PickerOption): number | null => names.get(o.id)?.ordinal ?? null
  const selected = useMemo(() => new Set(value), [value])

  const q = query.trim()
  const filtered = useMemo(() => filterPickerGroups(groups, q), [groups, q])
  const recent = useMemo(
    () =>
      q === ''
        ? recentPicks(groups, { selected: openedWith, recentIds, pinnedId })
            .map((id) => byId.get(id))
            .filter((o): o is PickerOption => o !== undefined)
        : [],
    [groups, q, openedWith, recentIds, pinnedId, byId],
  )
  const blocks = useMemo(() => {
    const build = (g: PickerGroup, depth: number, parent: string | null): GroupBlock => {
      const path = [parent, g.label].filter((part): part is string => part !== null && part !== '').join(' ')
      return {
        key: g.key,
        label: g.label,
        path,
        depth,
        ids: groupOptionIds(g),
        options: g.options,
        children: (g.children ?? []).map((c) => build(c, depth + 1, path === '' ? null : path)),
      }
    }
    return filtered.groups.map((g) => build(g, 0, null))
  }, [filtered])
  const lowered = q.toLocaleLowerCase('en')
  const unlistedShown = unlisted.filter((u) => q === '' || u.label.toLocaleLowerCase('en').includes(lowered))

  // Every change goes through here: a change that leaves the selection as it was is no change.
  const commit = (next: PickerId[]) => {
    if (!sameIds(next, value)) onChange(next)
  }

  const close = useCallback(
    (returnFocus: boolean) => {
      refocus.current = returnFocus
      setOpen(false)
      setQuery('')
      clearPos()
    },
    [clearPos],
  )

  const openList = () => {
    const sheet = isPhoneNow()
    setMode(sheet ? 'sheet' : 'popup')
    // Placed before it shows, so the search box is visible (and can take focus) on the first paint.
    if (!sheet) place()
    setOpenedWith(value)
    setQuery('')
    setOpen(true)
  }

  useOverlayEffects({ open, mode, host, triggerRef, focusRef: searchRef, popupRef, sheetRef, refocus, close, place })

  // Desktop: Tab past the last control, or Shift+Tab before the first, closes the popup with focus back on the
  // trigger, so the browser's own Tab moves on from the trigger, as if the popup were not there.
  const onPopupKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key !== 'Tab' || mode !== 'popup') return
    const items = focusablesIn(popupRef.current)
    const edge = event.shiftKey ? items[0] : items[items.length - 1]
    if (edge === undefined || document.activeElement !== edge) return
    refocus.current = true
    flushSync(() => {
      setOpen(false)
      setQuery('')
      clearPos()
    })
  }

  const toggleCollapsed = (key: string) =>
    setCollapsed((prev) => {
      const next = new Set(prev)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })

  /**
   * One account's row: its checkbox (named by the D7 name) holding the row's look, then "Only" outside the label.
   * `margin` is the scroll margin its controls keep above them, so a focused row comes out from under the sticky headings.
   */
  const renderOption = (o: PickerOption, section: string, margin: string): ReactNode => {
    const checked = selected.has(o.id)
    const isRecent = section === 'recent'
    const name = isRecent ? `${nameOf(o)}, recent` : nameOf(o)
    return (
      <div
        key={`${section}:${String(o.id)}`}
        data-account-option="option"
        data-account-id={String(o.id)}
        data-checked={checked ? 'true' : undefined}
        className="flex min-h-11 items-center pr-1"
      >
        <label className="flex min-h-11 min-w-0 flex-1 cursor-pointer items-center gap-3 py-1 pl-3 pr-2">
          <input
            type="checkbox"
            className={`focus-ring ${margin} h-5 w-5 shrink-0 border-line text-ink`}
            checked={checked}
            onChange={(event) => commit(setIdsChecked(value, [o.id], event.target.checked))}
            data-account-check=""
          />
          <OptionLine option={o} ordinal={ordinalOf(o)} label={o.label} selected={checked} check={false} decorative />
          {/* The D7 name, read in place of the visible parts; a Recent copy says so, so no two checkboxes share a name. */}
          <span className="sr-only">{name}</span>
        </label>
        <Button
          variant="quiet"
          className={`${margin} min-h-11 shrink-0 px-2 text-xs`}
          aria-label={`Only ${name}`}
          onClick={() => commit([o.id])}
          data-account-only=""
        >
          Only
        </Button>
      </div>
    )
  }

  const renderUnlisted = (u: AccountMultiSelectUnlisted): ReactNode => (
    <div key={`unlisted:${String(u.id)}`} data-account-option="unlisted" data-account-id={String(u.id)} data-checked="true" className="flex min-h-11 items-center pr-1">
      <label className="flex min-h-11 min-w-0 flex-1 cursor-pointer items-center gap-3 py-1 pl-3 pr-2">
        <input
          type="checkbox"
          className="focus-ring h-5 w-5 shrink-0 border-line text-ink"
          checked={selected.has(u.id)}
          onChange={(event) => {
            if (!event.target.checked) {
              // Account rows only (never a group checkbox), and only the ones shown (not in a collapsed group).
              const checks = Array.from(listRef.current?.querySelectorAll<HTMLInputElement>('[data-account-option] [data-account-check]') ?? []).filter(
                (el) => el === event.target || el.getClientRects().length > 0,
              )
              const at = checks.indexOf(event.target)
              refocusAfterRemove.current = { from: event.target, to: checks[at + 1] ?? checks[at - 1] ?? null }
            }
            commit(setIdsChecked(value, [u.id], event.target.checked))
          }}
          data-account-check=""
        />
        <span className="w-11 shrink-0" />
        <span className="min-w-0 flex-1 truncate text-sm font-medium text-ink">{u.label}</span>
      </label>
    </div>
  )

  // A group is a fieldset: its legend holds the group checkbox (every account in scope: checked, partly or clear) and
  // the collapse button; its rows hide while it is collapsed, and the selection stays as it is. The legend stays in view
  // while its group scrolls; a nested group's sits under its parent's.
  const renderGroup = (b: GroupBlock): ReactNode => {
    const headingId = `${baseId}-h-${domSafe(b.key)}`
    const rowsId = `${baseId}-g-${domSafe(b.key)}`
    const state = groupCheckState(b.ids, value)
    const isCollapsed = collapsed.has(b.key)
    const count = b.ids.filter((id) => selected.has(id)).length
    return (
      <fieldset key={b.key} data-account-group={b.key} aria-labelledby={headingId} className={`m-0 min-w-0 border-0 p-0${b.depth > 0 ? ' pl-3' : ''}`}>
        <legend
          className={`sticky ${b.depth > 0 ? 'top-11 z-10' : 'top-0 z-20'} flex w-full min-h-11 items-center bg-surface p-0 pr-1`}
          data-account-group-heading={b.key}
        >
          <label className="flex min-h-11 min-w-0 flex-1 cursor-pointer items-center gap-3 pl-3 pr-2">
            <input
              type="checkbox"
              className="focus-ring h-5 w-5 shrink-0 border-line text-ink"
              checked={state === 'all'}
              ref={(el) => {
                if (el) el.indeterminate = state === 'some'
              }}
              onChange={() => commit(setIdsChecked(value, b.ids, state !== 'all'))}
              aria-label={`All ${b.path}`}
              data-account-group-check=""
            />
            <span id={headingId} className="min-w-0 truncate text-xs font-semibold text-ink">
              {b.label}
            </span>
            <span className="shrink-0 text-xs text-muted" aria-hidden="true" data-account-group-count="">
              {count} of {b.ids.length}
            </span>
          </label>
          <Button
            variant="quiet"
            className="min-h-11 min-w-11 shrink-0 px-0"
            aria-label={`${b.path} group`}
            aria-expanded={!isCollapsed}
            aria-controls={rowsId}
            onClick={() => toggleCollapsed(b.key)}
            data-account-group-toggle=""
          >
            <Icon name={isCollapsed ? 'caret-down' : 'caret-up'} />
          </Button>
        </legend>
        <div id={rowsId} hidden={isCollapsed}>
          {b.options.map((o) => renderOption(o, b.key, b.depth > 0 ? 'scroll-mt-28' : 'scroll-mt-14'))}
          {b.children.map(renderGroup)}
        </div>
      </fieldset>
    )
  }

  const recentHeadingId = `${baseId}-h-recent`
  const nothing = options.length === 0 && unlisted.length === 0
  // The matches: the offered accounts and the saved ids outside them (each listed when it matches too).
  const matches = filtered.count + unlistedShown.length
  const status = q === '' ? '' : matches === 0 ? 'No matches' : `${matches} ${matches === 1 ? 'match' : 'matches'}`

  const list = (
    <>
      <div className="flex items-center gap-2 border-b border-line px-3 py-2 text-muted">
        <Icon name="search" />
        <input
          ref={searchRef}
          type="text"
          aria-label="Search accounts"
          aria-controls={listId}
          aria-describedby={describedBy}
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={(event) => {
            // Never submits a surrounding form.
            if (event.key === 'Enter') event.preventDefault()
          }}
          placeholder="Search accounts or banks"
          autoComplete="off"
          data-account-select-search=""
          className="tap-target min-w-0 flex-1 bg-transparent py-1 text-sm text-ink placeholder:text-muted focus-visible:rounded"
        />
      </div>
      <p aria-live="polite" className="sr-only" data-account-select-status="">
        {status}
      </p>
      {nothing && (
        <p className="px-4 py-3 text-sm text-muted" data-account-select-empty="">
          No accounts
        </p>
      )}
      {!nothing && q !== '' && matches === 0 && (
        <p className="px-4 py-3 text-sm text-muted" data-account-select-no-matches="">
          No matches
        </p>
      )}
      <div ref={listRef} id={listId} data-account-select-list="" data-account-multi-list="" className="min-h-0 flex-1 overflow-y-auto overscroll-contain pb-1">
        {unlistedShown.map(renderUnlisted)}
        {recent.length > 0 && (
          <fieldset data-account-group="recent" aria-labelledby={recentHeadingId} className="m-0 min-w-0 border-0 p-0">
            <legend className="sticky top-0 z-10 flex w-full min-h-8 items-center bg-surface p-0 px-3" data-account-group-heading="recent">
              <span id={recentHeadingId} className="text-xs font-semibold text-muted">
                Recent
              </span>
            </legend>
            {recent.map((o) => renderOption(o, 'recent', 'scroll-mt-11'))}
          </fieldset>
        )}
        {blocks.map(renderGroup)}
      </div>
    </>
  )

  const footer = (
    <div className="flex items-center justify-between gap-2">
      <Button
        variant="quiet"
        disabled={value.length === 0}
        onClick={() => {
          // Clear disables itself: focus moves to Done first, so it never drops out of the open list.
          doneRef.current?.focus()
          commit([])
        }}
        data-account-select-clear=""
      >
        Clear
      </Button>
      <Button ref={doneRef} variant="primary" className={mode === 'sheet' ? 'flex-1' : undefined} onClick={() => close(true)} data-account-select-done="">
        Done
      </Button>
    </div>
  )

  const portalTarget = host?.element ?? document.body
  const overlay = !open
    ? null
    : mode === 'popup'
      ? createPortal(
          <div
            ref={popupRef}
            id={popupId}
            role="dialog"
            aria-label={label}
            onKeyDown={onPopupKeyDown}
            data-account-select-popup=""
            data-account-multi=""
            className="fixed z-10 flex flex-col rounded border border-line bg-surface shadow-overlay"
            style={pos ?? { visibility: 'hidden', top: 0, left: 0 }}
          >
            {list}
            <div className="border-t border-line px-3 py-2">{footer}</div>
          </div>,
          portalTarget,
        )
      : createPortal(
          <AccountSheet
            sheetRef={sheetRef}
            sheetId={sheetId}
            titleId={sheetTitleId}
            label={label}
            onClose={() => close(true)}
            onHost={host !== null}
            footer={footer}
          >
            {list}
          </AccountSheet>,
          portalTarget,
        )

  // The selected accounts the trigger shows a logo for: the first three, in the order picked, that have one.
  const logos = value
    .map((id) => byId.get(id))
    .filter((o): o is PickerOption => o !== undefined && (o.accountType === 'cash' || o.bank != null))
    .slice(0, TRIGGER_LOGOS)
  const n = value.length
  const valueText = n === 0 ? emptyText : `${n} ${n === 1 ? 'account' : 'accounts'}`
  const sheetLayout = open ? mode === 'sheet' : phone
  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        data-field={dataField}
        data-account-select-trigger=""
        data-account-multi=""
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? (sheetLayout ? sheetId : popupId) : undefined}
        aria-labelledby={`${labelledBy} ${valueId}`}
        aria-describedby={describedBy}
        aria-invalid={invalid || undefined}
        onClick={() => (open ? close(true) : openList())}
        className="input-field focus-ring flex min-h-11 items-center gap-3 text-left"
      >
        <span className="flex min-w-0 flex-1 items-center gap-3">
          {logos.length > 0 && (
            <span className="flex shrink-0 items-center" aria-hidden="true" data-account-multi-logos="">
              {logos.map((o, i) => (
                <span key={String(o.id)} className={`flex rounded-(--tile-radius) ring-2 ring-surface ${i > 0 ? '-ml-2' : ''}`} data-account-id={String(o.id)}>
                  <AccountMark account={markHolder(o)} size="meta" />
                </span>
              ))}
            </span>
          )}
          <span
            id={valueId}
            className={`min-w-0 flex-1 truncate text-sm pointer-coarse:text-base ${n === 0 && emptyIsPrompt ? 'text-muted' : 'text-ink'}`}
            data-account-multi-value=""
          >
            {valueText}
          </span>
        </span>
        <span className="shrink-0 text-muted">
          <Icon name="caret-down" />
        </span>
      </button>
      {overlay}
    </>
  )
}
