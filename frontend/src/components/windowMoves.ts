// How a window comes and goes: a phone's sheets (STU-998) and the entry form (STU-1004). The dialog itself is there and
// gone at once: only what is drawn moves, so nothing here holds up a press, the typing or the focus. A press holds up
// the move.
import { isWide } from '../hooks/useTopBar'
import { MOTION, hasPressed, mayMove, move } from '../utils/motion'

/** What moves: the panel comes from its edge, what holds it fades with the entry form, and the overlay behind is the dim. */
interface Parts {
  panel: HTMLElement
  fade: HTMLElement
  dim: HTMLElement
}
type Moves = { part: keyof Parts; animation: Animation }[]

/** Changes when the page does. */
let onPage = {}
/** The windows that have just gone: their moves, for one that takes their place before the screen is drawn again. */
let closing: { moves: Moves; replaced: boolean } | null = null

/** What only a control needs, or what finds one. A logo draws itself by the ids inside it, so it keeps those. */
const NOT_LOOKS = ['id', 'name', 'for', 'form', 'list', 'role', 'href', 'tabindex', 'aria-label', 'aria-labelledby', 'aria-describedby', 'aria-controls', 'aria-busy', 'data-testid', 'data-field', 'data-icon']

/** A copy of what is on the screen, with what is typed in it, that nothing finds by name. */
export function copyOf(panel: Element): HTMLElement {
  const copy = panel.cloneNode(true) as HTMLElement
  const fields = (of: Element) => of.querySelectorAll<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>('input, select, textarea')
  const typed = fields(panel)
  for (const el of [copy, ...copy.querySelectorAll('*')]) for (const name of NOT_LOOKS) if (name !== 'id' || !el.closest('svg')) el.removeAttribute(name)
  // A copy has what a field started with. After the names have gone, so that radio buttons don't switch each other off.
  fields(copy).forEach((field, at) => {
    const from = typed[at]
    // A copy keeps a chosen file by itself, and it can't be set.
    if (field.type !== 'file') field.value = from.value
    if ('checked' in field && 'checked' in from) field.checked = from.checked
  })
  copy.querySelector('[data-overlay-host]')?.remove()
  return copy
}

/** What windows that have closed leave on the screen until it has gone, the last one at the end. */
const pictures = () => document.querySelectorAll<HTMLElement>('[data-form-picture]')
const dropPictures = (): void => pictures().forEach((picture) => picture.remove())

/** Puts a still picture of a window where it is on the screen, over the same page and under what opened since: a dim with a card on it. */
function takePicture({ panel, fade, dim }: Parts): HTMLElement {
  const { left, top, width, height } = panel.getBoundingClientRect()
  const { borderRadius, boxShadow } = getComputedStyle(panel)
  const card = document.createElement('div')
  Object.assign(card.style, { position: 'absolute', left: `${left}px`, top: `${top}px`, width: `${width}px`, height: `${height}px`, borderRadius, boxShadow, opacity: getComputedStyle(fade).opacity })
  for (const child of panel.children) {
    const copy = copyOf(child)
    Object.assign(copy.style, { height: '100%', maxHeight: 'none' })
    card.append(copy)
  }
  const shade = document.createElement('div')
  shade.dataset.formPicture = ''
  shade.setAttribute('aria-hidden', 'true')
  shade.inert = true
  shade.className = 'pointer-events-none z-[60] overflow-hidden'
  // With the lengths that a sheet reads.
  shade.style.cssText = fade.style.cssText
  // Placed by style: the classes that place a dialog's overlay are how an open one is found (pageMoves.ts).
  Object.assign(shade.style, { position: 'fixed', inset: '0', height: 'auto', backgroundColor: getComputedStyle(dim).backgroundColor })
  shade.append(card)
  dim.after(shade)
  // A copy starts at its top. What was scrolled is as it was, and that needs its place on the page.
  const copies = card.querySelectorAll('*')
  panel.querySelectorAll('*:not([data-overlay-host], [data-overlay-host] *)').forEach((from, at) => {
    if (from.scrollTop > 0) copies[at].scrollTop = from.scrollTop
  })
  return shade
}

/** How far the panel is drawn from its place, to the right and down. */
export const awayBy = (panel: HTMLElement): [number, number] => {
  const [right, down = ''] = getComputedStyle(panel).translate.split(' ')
  return [parseFloat(right) || 0, ((parseFloat(down) || 0) * (down.endsWith('%') ? panel.offsetHeight : 100)) / 100]
}
const at = ([right, down]: readonly [number, number]): Keyframe => ({ translate: `${right}px ${down}px` })
/** Right below its place, however much it grows on its way up. */
const BELOW: Keyframe = { translate: '0 100%' }

/** For when the reader leaves the page, by any way: what a window left there goes, and one that closes now leaves nothing. */
export function leaveWindows(): void {
  onPage = {}
  dropPictures()
}

/**
 * Shows a window, whose panel is in `middle`. A sheet comes up from below the screen, and `atEdge`, the entry form, the
 * last of the way as it fades in, from the right on desktop. Either starts from where the picture of the last one is. One
 * that the page loaded with is just there, and so is one that takes another's place, which goes on with that one's moves.
 * Returns what to call as it closes, while it is still there: a picture of it goes the same way.
 */
export function showWindow(middle: HTMLElement, atEdge: boolean): () => void {
  const parts: Parts = { panel: middle.firstElementChild as HTMLElement, fade: middle, dim: middle.parentElement as HTMLElement }
  const { panel, fade, dim } = parts
  /** Another window in the middle of a wide screen neither moves nor takes the place of one that does. */
  const isMoved = () => atEdge || !isWide()
  const { rise } = MOTION.form
  const openedOn = onPage
  let moves: Moves = []
  if (isMoved()) {
    if (closing) {
      closing.replaced = true
      moves = closing.moves
      closing = null
      for (const { part, animation } of moves) (animation.effect as KeyframeEffect).target = parts[part]
    } else if (mayMove() && hasPressed()) {
      const place = panel.getBoundingClientRect()
      const last = [...pictures()].pop()
      const card = last?.firstElementChild
      const from = card?.getBoundingClientRect()
      const away = from ? at([from.left - place.left, from.top - place.top]) : !atEdge ? BELOW : at(isWide() ? [rise, 0] : [0, rise])
      const [way, dimWay] = atEdge ? [MOTION.form, MOTION.formDim] : [MOTION.sheetOpen, MOTION.sheetOpen]
      moves = [{ part: 'panel', animation: move(panel, [away, away === BELOW ? { translate: '0 0%' } : at([0, 0])], way) }]
      if (atEdge) moves.push({ part: 'fade', animation: move(fade, [{ opacity: card ? getComputedStyle(card).opacity : 0 }, { opacity: 1 }], way) })
      moves.push({ part: 'dim', animation: move(dim, [{ backgroundColor: last ? getComputedStyle(last).backgroundColor : 'transparent' }, { backgroundColor: getComputedStyle(dim).backgroundColor }], dimWay) })
    }
    dropPictures()
  }

  // A list that opens is placed by where its button is, so the panel is in its place first.
  const settle = ({ target }: Event) => {
    if (target instanceof Element && target.closest('[aria-haspopup]')) for (const { animation } of moves) animation.finish()
  }
  middle.addEventListener('click', settle, true)
  middle.addEventListener('keydown', settle, true)

  // It waits while something in it is pressed. A button that moved on under the pointer would miss the release, and with
  // it the click. Only the first finger down clicks, so the others neither hold it nor let it go.
  let letGo = (): void => undefined
  const hold = ({ isPrimary }: PointerEvent) => {
    const held = moves.filter(({ animation }) => animation.playState === 'running')
    if (!isPrimary || held.length === 0) return
    const listening = new AbortController()
    const { signal } = listening
    letGo = () => {
      if (signal.aborted) return
      listening.abort()
      for (const { animation } of held) if (animation.playState === 'paused') animation.play()
    }
    const onEnd = (event: PointerEvent) => {
      if (event.isPrimary) letGo()
    }
    for (const { animation } of held) animation.pause()
    window.addEventListener('pointerup', onEnd, { capture: true, signal })
    window.addEventListener('pointercancel', onEnd, { capture: true, signal })
    // A window that loses the focus may never hear of the release. A field's blur doesn't come here.
    window.addEventListener('blur', letGo, { signal })
  }
  middle.addEventListener('pointerdown', hold, true)

  return () => {
    letGo()
    const running = moves.filter(({ animation }) => animation.playState !== 'finished')
    if (!isMoved()) return
    const own = (closing ??= { moves: running, replaced: false })
    const left = mayMove() ? takePicture(parts) : null
    const [right, down] = awayBy(panel)
    // Dragged down, the entry form goes on like any other sheet.
    const rises = atEdge && !panel.style.translate
    const to = rises ? (isWide() ? [rise - right, 0] as const : [0, Math.max(0, rise - down)] as const) : [0, dim.clientHeight - panel.getBoundingClientRect().top] as const
    // Once the screen is about to be drawn: by then another window may have taken this one's place, or the page has changed.
    queueMicrotask(() => {
      if (closing === own) closing = null
      if (!own.replaced || own.moves !== running) for (const { animation } of running) animation.cancel()
      if (left === null) return
      const gone = () => left.remove()
      if (own.replaced || openedOn !== onPage) return gone()
      const [way, dimWay] = rises ? [MOTION.form, MOTION.formDim] : [MOTION.sheetClose, MOTION.sheetClose]
      const card = left.firstElementChild as HTMLElement
      const { opacity } = card.style
      move(left, [{ backgroundColor: left.style.backgroundColor }, { backgroundColor: 'transparent' }], dimWay, 'forwards')
      move(card, [{ ...at([0, 0]), opacity }, { ...at(to), opacity: rises ? 0 : opacity }], way, 'forwards').finished.then(gone, gone)
    })
  }
}
