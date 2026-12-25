// How the entry form comes and goes (STU-1004). The dialog itself is there and gone at once: only what is drawn moves,
// so nothing here holds up a press, the typing or the focus.
import { MOTION, hasPressed, mayMove, move } from '../utils/motion'

/** What moves: the panel rises, what holds it fades, and the overlay behind is the dim. */
interface Parts {
  panel: HTMLElement
  fade: HTMLElement
  dim: HTMLElement
}
type Moves = { part: keyof Parts; animation: Animation }[]

/** What a form that has closed leaves on the screen, until it has faded. */
interface Picture {
  dim: HTMLElement
  card: HTMLElement
}

/** Changes when the page does. */
let onPage = {}
let picture: Picture | null = null
/** The moves of a form that has just gone, for the one that takes its place before the screen is drawn again. */
let passedOn: Moves | null = null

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
    field.value = from.value
    if (field instanceof HTMLInputElement && from instanceof HTMLInputElement) field.checked = from.checked
  })
  copy.querySelector('[data-overlay-host]')?.remove()
  return copy
}

/** Puts a still picture of the form where it is on the screen, over the same page and under what opened since. */
function takePicture({ panel, fade, dim }: Parts): Picture {
  const { left, top, width, height } = panel.getBoundingClientRect()
  const { borderRadius, boxShadow } = getComputedStyle(panel)
  const card = document.createElement('div')
  Object.assign(card.style, { position: 'absolute', left: `${left}px`, top: `${top}px`, width: `${width}px`, height: `${height}px`, borderRadius, boxShadow, opacity: getComputedStyle(fade).opacity })
  for (const child of panel.children) card.append(copyOf(child))
  const shade = document.createElement('div')
  shade.dataset.formPicture = ''
  shade.setAttribute('aria-hidden', 'true')
  shade.inert = true
  shade.className = 'pointer-events-none z-[60] overflow-hidden'
  // Placed by style: the classes that place a dialog's overlay are how an open one is found (pageMoves.ts).
  Object.assign(shade.style, { position: 'fixed', inset: '0', backgroundColor: getComputedStyle(dim).backgroundColor })
  shade.append(card)
  dim.after(shade)
  return { dim: shade, card }
}

function dropPicture(): void {
  picture?.dim.remove()
  picture = null
}

/** How far down the panel is drawn from its place. */
const sunk = (panel: HTMLElement): number => parseFloat(getComputedStyle(panel).translate.split(' ')[1]) || 0

/** For when the reader leaves the page, by any way: what a form left there goes, and one that closes now leaves nothing. */
export function leaveEntryForms(): void {
  onPage = {}
  dropPicture()
}

/**
 * Shows an entry form, whose panel is in `middle`: it rises into its place as it fades in, or from where the picture of
 * the last one is. One that the page loaded with is just there, and so is one that takes another's place, which goes on
 * with that one's moves. Returns what to call as it closes, while it is still there: a picture of it sinks and fades.
 */
export function showEntryForm(middle: HTMLElement): () => void {
  const parts: Parts = { panel: middle.firstElementChild as HTMLElement, fade: middle, dim: middle.parentElement as HTMLElement }
  const openedOn = onPage
  let moves: Moves = []
  if (passedOn) {
    moves = passedOn
    passedOn = null
    for (const { part, animation } of moves) (animation.effect as KeyframeEffect).target = parts[part]
  } else if (mayMove() && hasPressed()) {
    const from = picture && {
      rise: picture.card.getBoundingClientRect().top - parts.panel.getBoundingClientRect().top,
      opacity: getComputedStyle(picture.card).opacity,
      dim: getComputedStyle(picture.dim).backgroundColor,
    }
    moves = [
      { part: 'panel', animation: move(parts.panel, [{ translate: `0 ${from?.rise ?? MOTION.form.rise}px` }, { translate: '0 0' }], MOTION.form) },
      { part: 'fade', animation: move(parts.fade, [{ opacity: from?.opacity ?? 0 }, { opacity: 1 }], MOTION.form) },
      { part: 'dim', animation: move(parts.dim, [{ backgroundColor: from?.dim ?? 'transparent' }, { backgroundColor: getComputedStyle(parts.dim).backgroundColor }], MOTION.formDim) },
    ]
  }
  dropPicture()

  // A list that opens is placed by where its button is, so the panel is in its place first.
  const settle = ({ target }: Event) => {
    if (target instanceof Element && target.closest('[aria-haspopup]')) for (const { animation } of moves) animation.finish()
  }
  middle.addEventListener('click', settle, true)
  middle.addEventListener('keydown', settle, true)

  return () => {
    const running = moves.filter(({ animation }) => animation.playState !== 'finished')
    passedOn = running
    const left = mayMove() ? takePicture(parts) : null
    const sinks = MOTION.form.rise - sunk(parts.panel)
    // Once the screen is about to be drawn: by then another form may have taken this one's place, or the page has changed.
    queueMicrotask(() => {
      const replaced = passedOn !== running
      if (!replaced) {
        passedOn = null
        for (const { animation } of running) animation.cancel()
      }
      if (left === null) return
      if (replaced || openedOn !== onPage) return left.dim.remove()
      picture = left
      const gone = () => {
        if (picture === left) dropPicture()
      }
      move(left.dim, [{ backgroundColor: left.dim.style.backgroundColor }, { backgroundColor: 'transparent' }], MOTION.formDim, 'forwards')
      move(left.card, [{ translate: '0 0', opacity: left.card.style.opacity }, { translate: `0 ${sinks}px`, opacity: 0 }], MOTION.form, 'forwards').finished.then(gone, gone)
    })
  }
}
