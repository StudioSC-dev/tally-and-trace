// A sheet follows the finger on its head and closes when it is let go of far enough down, or fast enough (STU-998). It is
// closed the way Escape closes it, so one with something unsaved asks, and one that is at work stays.
import { flushSync } from 'react-dom'
import { isWide, onWidth } from '../hooks/useTopBar'
import { MOTION, mayMove, move, pullBehind, pullPast } from '../utils/motion'
import { closesAt, speedDown } from '../utils/sheetDrag'
import type { Place } from '../utils/sheetDrag'
import { onDialogOpened, topDialog } from './openDialogs'
import { awayBy } from './windowMoves'

/** What `Dialog` has now: whether the window can't be closed, and what closes it. */
export type LatestDialog = { readonly current: { busy: boolean; dismiss: () => void } }

/** Less than this is a press and no drag, in px. */
const SLOP = 3
/** What is pressed there for itself, and a title so long that it scrolls. */
const OWN = 'button, a, [data-scrolls]'

interface Drag {
  id: number
  /** Where the finger came down. */
  y: number
  /** Its last two places. */
  before: Place
  last: Place
  /** Where the sheet was, as a pull of the finger. Null until the finger has moved. */
  from: number | null
}

/** Lets the sheet whose panel is in `middle` be dragged by its head. Returns what ends that. */
export function pullSheet(middle: HTMLElement, latest: LatestDialog): () => void {
  const frame = middle.firstElementChild as HTMLElement
  const panel = frame.firstElementChild
  const dim = middle.parentElement as HTMLElement
  const head = middle.querySelector<HTMLElement>('.dialog-head')
  if (!head) return () => undefined
  const listening = new AbortController()
  const { signal } = listening
  let drag: Drag | null = null
  let springs: Animation[] = []
  /** The dim of a sheet in its place. */
  let dark = ''

  /** Draws it `down` px under its place, and its dim lighter by the same share. */
  const draw = (down: number) => {
    const inPlace = frame.getBoundingClientRect().top - awayBy(frame)[1]
    frame.style.translate = `0 ${down}px`
    const share = Math.min(1, 1 - down / (dim.clientHeight - inPlace))
    dim.style.backgroundColor = `color-mix(in srgb, ${dark} ${share * 100}%, transparent)`
  }
  const inPlace = () => {
    frame.style.translate = ''
    dim.style.backgroundColor = ''
  }
  /** Takes it over from whatever moves it. */
  const take = (): number => {
    const [, down] = awayBy(frame)
    for (const moved of [frame, middle, dim]) for (const animation of moved.getAnimations()) animation.cancel()
    inPlace()
    dark = getComputedStyle(dim).backgroundColor
    return down < 0 ? pullBehind(down) : down
  }
  const springBack = () => {
    const [translate, backgroundColor] = [frame.style.translate, getComputedStyle(dim).backgroundColor]
    inPlace()
    if (!mayMove() || isWide()) return
    springs = [move(frame, [{ translate }, { translate: '0 0' }], MOTION.pull), move(dim, [{ backgroundColor }, { backgroundColor: dark }], MOTION.pull)]
  }
  /** Goes back, whatever ended it. */
  const letGo = () => {
    const begun = drag !== null && drag.from !== null
    drag = null
    if (begun) springBack()
  }

  const onDown = (event: PointerEvent) => {
    const { target, isPrimary, button, pointerId: id, clientY: y } = event
    if (drag || !isPrimary || button !== 0 || isWide() || topDialog()?.panel !== panel || (target instanceof Element && target.closest(OWN))) return
    const here = { y, ms: event.timeStamp }
    drag = { id, y, before: here, last: here, from: null }
    head.setPointerCapture(id)
  }
  const onMove = (event: PointerEvent) => {
    if (event.pointerId !== drag?.id) return
    const by = event.clientY - drag.y
    if (event.clientY !== drag.last.y) {
      drag.before = drag.last
      drag.last = { y: event.clientY, ms: event.timeStamp }
    }
    if (drag.from === null) {
      if (Math.abs(by) < SLOP) return
      drag.from = take()
    }
    const pull = drag.from + by
    draw(pull > 0 && !latest.current.busy ? pull : pullPast(pull))
  }
  const onUp = (event: PointerEvent) => {
    if (event.pointerId !== drag?.id) return
    const { from, y, before, last } = drag
    const [, down] = awayBy(frame)
    // One that is caught while it is still far down closes only if the finger took it further.
    const closes = from !== null && last.y > y && closesAt(down, speedDown(before, last, event.timeStamp))
    if (closes) {
      drag = null
      // At once, so that it goes on from here, or the question is there before it is back.
      flushSync(latest.current.dismiss)
      if (middle.isConnected) springBack()
    } else letGo()
  }
  const onLost = (event: PointerEvent) => {
    if (event.pointerId === drag?.id) letGo()
  }
  // A spring waits while anything in the sheet is pressed, so that a button doesn't move away before the release. One that
  // a drag took over has ended.
  const holdSpring = ({ isPrimary, button }: PointerEvent) => {
    if (isPrimary && button === 0) for (const spring of springs) if (spring.playState === 'running') spring.pause()
  }
  const goOn = (event: Event) => {
    if (event instanceof PointerEvent && !event.isPrimary) return
    for (const spring of springs) if (spring.playState === 'paused') spring.play()
  }
  middle.addEventListener('pointerdown', holdSpring, { capture: true, signal })
  for (const end of ['pointerup', 'pointercancel', 'blur']) window.addEventListener(end, goOn, { capture: end !== 'blur', signal })
  head.addEventListener('pointerdown', onDown, { signal })
  head.addEventListener('pointermove', onMove, { signal })
  head.addEventListener('pointerup', onUp, { signal })
  head.addEventListener('pointercancel', onLost, { signal })
  head.addEventListener('lostpointercapture', onLost, { signal })
  window.addEventListener('blur', letGo, { signal })
  // It would take the focus from the field in use, and with it the keyboard.
  head.addEventListener('mousedown', (event) => {
    if (!isWide() && event.target instanceof Element && !event.target.closest(OWN)) event.preventDefault()
  }, { signal })
  const stopOpenings = onDialogOpened(() => {
    if (drag) letGo()
  })
  const stopWidth = onWidth(() => {
    if (drag) letGo()
    // In its new place at once.
    for (const moved of [frame, middle, dim]) for (const animation of moved.getAnimations()) animation.finish()
  })
  return () => {
    listening.abort()
    stopOpenings()
    stopWidth()
  }
}
