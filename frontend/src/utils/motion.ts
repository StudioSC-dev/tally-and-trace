// Everything that moves (STU-1004): how long each move takes and how it eases, and whether it may move at all.

const STANDARD = 'cubic-bezier(.3,0,.2,1)'
const SPRING = 'cubic-bezier(.22,1,.36,1)'
const IN_AND_OUT = 'cubic-bezier(.4,0,.2,1)'

/**
 * The approved animations (docs/design-system.md, "Motion"), in full: a page that builds one takes its time from here,
 * and no other file states one. Lengths are in px, times in ms. The stylesheet can't read this list, so it repeats two:
 * `--dur-fill` is the fill's time and `--ease` its easing.
 */
export const MOTION = {
  /** Grows to `to` at `peak` of the time, then back. `check` is what a toast's check grows to. */
  pulse: { ms: 480, easing: STANDARD, to: 1.05, check: 1.3, peak: 0.4 },
  /** A card opening or closing in place. */
  card: { ms: 480, easing: STANDARD },
  /** One icon turning into another: each fades, from or to `scale` of its size and `blur`. */
  icon: { ms: 360, easing: STANDARD, scale: 0.5, blur: 4 },
  /** A pull past the end springing back, from `most` at most. */
  pull: { ms: 640, easing: SPRING, most: 44 },
  /** The other rows moving aside while one is dragged. */
  aside: { ms: 360, easing: STANDARD },
  sheetOpen: { ms: 480, easing: STANDARD },
  sheetClose: { ms: 400, easing: STANDARD },
  /** Content wiped in. */
  wipe: { ms: 400, easing: STANDARD },
  /** The fill sliding to the new choice. */
  fill: { ms: 320, easing: STANDARD },
  /**
   * An account's row turning into its page, and back. By its own part of the time, the rest of the page starts to come in
   * or is gone, and the balance changes colour in one step.
   */
  account: { ms: 520, easing: STANDARD, opening: { rest: 0.3, colour: 0.65 }, closing: { rest: 0.6, colour: 0.3 } },
  /** The entry form opening or closing: `rise`, up on a phone and from the right on desktop, and a fade. */
  form: { ms: 400, easing: IN_AND_OUT, rise: 40 },
  /** The dim behind the entry form. */
  formDim: { ms: 300, easing: IN_AND_OUT },
  /** A toast arriving: `rise` and a fade. */
  toast: { ms: 320, easing: STANDARD, rise: 12 },
} as const

export const ANIMATIONS_STORAGE_KEY = 'studiosc-animations'

/** Fired on window when the setting changes. */
const ANIMATIONS_EVENT = 'studiosc:animationschange'

/**
 * The Animations setting, for this device only. Like the theme it lives on `<html>` (`data-animations`), set by the
 * script in index.html before anything is drawn, and in local storage.
 */
export const animationsOn = (): boolean => document.documentElement.getAttribute('data-animations') !== 'off'

export function setAnimations(on: boolean): void {
  const value = on ? 'on' : 'off'
  document.documentElement.setAttribute('data-animations', value)
  try {
    localStorage.setItem(ANIMATIONS_STORAGE_KEY, value)
  } catch {
    // Private mode or storage disabled: it holds until the page closes.
  }
  window.dispatchEvent(new Event(ANIMATIONS_EVENT))
}

const lessMotion = (): MediaQueryList => window.matchMedia('(prefers-reduced-motion: reduce)')
/** Whether the device asks for less motion, which wins over the setting. */
export const deviceAsksForLess = (): boolean => lessMotion().matches

/** Told when the setting changes, or what the device asks for. */
export function subscribeToMotion(onChange: () => void): () => void {
  const query = lessMotion()
  window.addEventListener(ANIMATIONS_EVENT, onChange)
  query.addEventListener('change', onChange)
  return () => {
    window.removeEventListener(ANIMATIONS_EVENT, onChange)
    query.removeEventListener('change', onChange)
  }
}

/**
 * Whether things may move: the one answer, for everything moved from code. The stylesheet asks the same with its
 * `still` variant. Nothing moves in a tab that is out of sight either, where an animation would not end.
 */
export const mayMove = (): boolean => animationsOn() && !deviceAsksForLess() && !document.hidden

/** Moves an element for one of the times above. Ask `mayMove` first. */
export const move = (element: Element, frames: Keyframe[], { ms, easing }: { ms: number; easing: string }, fill: FillMode = 'none'): Animation =>
  element.animate(frames, { duration: ms, easing, fill })

/** How much of a pull past the end is followed at first. */
const GIVE = 0.55

/**
 * How far something follows a pull of `distance` px past its end, either way: less and less, and never more than
 * `MOTION.pull.most`. It doesn't follow at all when nothing may move.
 */
export function pullPast(distance: number): number {
  const { most } = MOTION.pull
  return mayMove() ? Math.sign(distance) * most * (1 - 1 / ((Math.abs(distance) * GIVE) / most + 1)) : 0
}

/** The pull that has something `offset` px past its end, so that one caught on its way back goes on from there. */
export function pullBehind(offset: number): number {
  const { most } = MOTION.pull
  return ((Math.sign(offset) * most) / GIVE) * (1 / (1 - Math.min(0.98, Math.abs(offset) / most)) - 1)
}

/** Wipes in what has just been put on the page, from left to right. */
export function wipeIn(element: Element): void {
  if (mayMove()) move(element, [{ clipPath: 'inset(0 100% 0 0)' }, { clipPath: 'inset(0)' }], MOTION.wipe)
}

/** Answers a save that succeeded: the element grows and goes back, once. Each way eases by itself. */
export function pulse(element: Element, to: number = MOTION.pulse.to): void {
  if (!mayMove()) return
  const { ms, easing, peak } = MOTION.pulse
  move(element, [{ scale: 1, easing }, { scale: to, offset: peak, easing }, { scale: 1 }], { ms, easing: 'linear' })
}

let pressed = false
/** Whether the reader has pressed anything yet. Until then, whatever shows is what the page loaded with. */
export const hasPressed = (): boolean => pressed

/** Puts whatever is moving at its end as soon as things may no longer move, and notes the first press. */
export function watchMotion(): void {
  for (const press of ['pointerdown', 'keydown', 'click']) window.addEventListener(press, () => (pressed = true), { capture: true, once: true })
  const settle = (): void => {
    if (mayMove()) return
    for (const animation of document.getAnimations()) {
      // One with no end is a spinner, which the stylesheet stops.
      if (animation.effect?.getComputedTiming().endTime !== Infinity) animation.finish()
    }
  }
  subscribeToMotion(settle)
  document.addEventListener('visibilitychange', settle)
}
