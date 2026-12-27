import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { CSSProperties, KeyboardEvent as ReactKeyboardEvent, RefObject } from 'react'
import type { PickerGroup, PickerOption } from '@tally-trace/shared'
import type { MarkHolder } from './bankLogo/banks'
import type { OverlayHostValue } from './OverlayHost'

/**
 * What the account dropdown (`AccountSelect`) and the account filter (`AccountMultiSelect`) share (STU-818, STU-820):
 * where the open list goes (a popup under the trigger on desktop, a modal bottom sheet on a phone), how it is placed,
 * and what opening it does to focus, Escape and the rest of the page.
 */

/** A phone: a coarse pointer at a narrow width. The list opens as a bottom sheet there. */
export const PHONE = '(pointer: coarse) and (max-width: 639.98px)'
/** A list's hidden select (`Select`) can't be reached. */
const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled], [tabindex="-1"]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
/** Body children that are never made inert. */
const NEVER_INERT = new Set(['SCRIPT', 'STYLE', 'TEMPLATE', 'LINK'])
/** The open list's tallest height on desktop, and its gap from the trigger and the viewport's edges (px). */
const POPUP_MAX = 360
const POPUP_MIN = 160
const POPUP_WIDTH_MIN = 320
const GAP = 4
const EDGE = 8

export type OverlayMode = 'popup' | 'sheet'

export const domSafe = (s: string): string => s.replace(/[^A-Za-z0-9_-]/g, '_')

export const markHolder = (o: PickerOption | undefined): MarkHolder | null =>
  o?.accountType === undefined ? null : { account_type: o.accountType, bank: o.bank ?? null, card_network: o.cardNetwork ?? null }

export function flattenOptions(groups: readonly PickerGroup[]): PickerOption[] {
  const out: PickerOption[] = []
  for (const g of groups) {
    out.push(...g.options)
    if (g.children) out.push(...flattenOptions(g.children))
  }
  return out
}

/** Whether the list opens as the phone sheet now. */
export const isPhoneNow = (): boolean => typeof window.matchMedia === 'function' && window.matchMedia(PHONE).matches

/** Whether the next open is the phone sheet, kept current, so the closed trigger says what it opens. */
export function usePhoneLayout(): boolean {
  const [phone, setPhone] = useState(isPhoneNow)
  useEffect(() => {
    if (typeof window.matchMedia !== 'function') return
    const media = window.matchMedia(PHONE)
    const update = () => setPhone(media.matches)
    update()
    media.addEventListener('change', update)
    return () => media.removeEventListener('change', update)
  }, [])
  return phone
}

/** Desktop: the popup sits under the trigger, or over it when there is more room above, inside the viewport. */
export function usePopupPlacement(triggerRef: RefObject<HTMLElement | null>) {
  const [pos, setPos] = useState<CSSProperties | null>(null)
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
  }, [triggerRef])
  const clear = useCallback(() => setPos(null), [])
  return { pos, place, clear }
}

interface OverlayEffects {
  open: boolean
  mode: OverlayMode
  host: OverlayHostValue | null
  triggerRef: RefObject<HTMLElement | null>
  /** Takes focus when the list opens: its search box. */
  focusRef: RefObject<HTMLElement | null>
  popupRef: RefObject<HTMLElement | null>
  sheetRef: RefObject<HTMLElement | null>
  /** Whether closing returns focus to the trigger (a pick, Escape, Done, Tab), read as the open state is torn down. */
  refocus: RefObject<boolean>
  /** Closes the list; `returnFocus` says whether focus goes back to the trigger. */
  close: (returnFocus: boolean) => void
  place: () => void
}

/**
 * While the list is open: focus in its search box, one Escape closes only the list (stopped in the capture phase),
 * and on a phone the sheet is modal (the rest is inert and the surface's Tab trap is suspended). Undone on close, and
 * focus goes back to the trigger when the close asked for it. On desktop a press outside the popup and the trigger
 * closes it, changing nothing, and scrolling and resizing move it.
 */
export function useOverlayEffects({ open, mode, host, triggerRef, focusRef, popupRef, sheetRef, refocus, close, place }: OverlayEffects): void {
  const closeRef = useRef(close)
  closeRef.current = close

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
    focusRef.current?.focus({ preventScroll: true })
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
  }, [open, mode, host, place, triggerRef, focusRef, sheetRef, refocus])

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
  }, [open, mode, place, popupRef, triggerRef])
}

/** The controls inside `container` that Tab reaches, in order. */
export const focusablesIn = (container: HTMLElement | null): HTMLElement[] =>
  Array.from(container?.querySelectorAll<HTMLElement>(FOCUSABLE) ?? [])

/** The phone sheet owns Tab: it cycles through the sheet's own controls. */
export function trapSheetTab(event: ReactKeyboardEvent<HTMLElement>, sheet: HTMLElement | null): void {
  if (event.key !== 'Tab') return
  const items = Array.from(sheet?.querySelectorAll<HTMLElement>(FOCUSABLE) ?? [])
  const first = items[0]
  const last = items[items.length - 1]
  if (!first || !last) {
    event.preventDefault()
    return
  }
  const focused = document.activeElement
  if (!sheet?.contains(focused)) {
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
