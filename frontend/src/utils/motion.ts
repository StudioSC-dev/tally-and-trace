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
  /** An account opening into its page. */
  account: { ms: 520, easing: STANDARD },
  /** The entry form opening or closing: `rise` and a fade. */
  form: { ms: 400, easing: IN_AND_OUT, rise: 40 },
  /** The dim behind the entry form. */
  formDim: { ms: 300, easing: IN_AND_OUT },
  /** A toast arriving: `rise` and a fade. */
  toast: { ms: 320, easing: STANDARD, rise: 12 },
} as const
