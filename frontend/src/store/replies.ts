// Tells an open form of each reply before the store takes it in, and again before the page is told of it (STU-1028), so
// it can tell what the person changed from what the reply brings. The store knows of no form: `unsaved.ts`, which Home
// doesn't load, asks to be told.
import { isAction } from '@reduxjs/toolkit'
import type { Middleware } from '@reduxjs/toolkit'

/** How a request of any API of RTK Query ends. By name, so that who asks to be told doesn't load the APIs. */
const REPLY = /\/execute(Query|Mutation)\/(fulfilled|rejected)$/
/** A read that was never sent ends as `rejected` too, for its `condition`. */
const neverSent = (action: object): boolean => 'meta' in action && (action.meta as { condition?: boolean }).condition === true

/** Null while no form that holds something is open. */
let onReply: (() => void) | null = null
export function watchReplies(then: typeof onReply): void {
  onReply = then
}

/** What the store waits for by itself: a frame, or without frames about as long. */
const nextFrame: (then: () => void) => void = typeof window !== 'undefined' && window.requestAnimationFrame ? window.requestAnimationFrame : (then) => void setTimeout(then, 10)
/** The store tells the page of replies once a frame. What was pressed since a reply came in is there by then. */
export function noticeNextFrame(then: () => void): void {
  nextFrame(() => {
    onReply?.()
    then()
  })
}

/**
 * Before every other middleware, so nothing that comes of a reply is there yet. The frame alone is too late for what
 * doesn't wait for it: who is signed in, which is kept outside the store, and a reply that goes along with an action the
 * store tells of at once.
 */
export const tellOfReplies: Middleware = () => (next) => (action) => {
  if (onReply !== null && isAction(action) && REPLY.test(action.type) && !neverSent(action)) onReply()
  return next(action)
}
