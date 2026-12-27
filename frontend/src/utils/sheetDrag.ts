// When a sheet that is let go of closes (STU-998): how far down it is, or how fast the finger was going.

/** Further down than this it closes, in px. */
export const FAR = 130
/** Less far, but no less than this, it closes when it goes down faster than `FAST`, in px a ms. */
export const LEAST = 24
export const FAST = 0.6
/** A finger that has been still for longer than this has no speed, in ms. */
const STILL_MS = 80

/** Where the finger was, and when. */
export interface Place {
  y: number
  ms: number
}

/** How fast the last movement went down, in px a ms, for a finger that lets go at `now`. */
export const speedDown = (from: Place, to: Place, now: number): number => (now - to.ms > STILL_MS || to.ms <= from.ms ? 0 : (to.y - from.y) / (to.ms - from.ms))

/** Whether a sheet `down` px under its place closes when it is let go of at that speed. */
export const closesAt = (down: number, speed: number): boolean => down > FAR || (down > LEAST && speed > FAST)
