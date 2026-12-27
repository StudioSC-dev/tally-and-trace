// Tells an open form of each reply before the store takes it in, and lets it have the page told of one that is in
// (STU-1028), so it can tell what the person changed from what the reply brings. The store knows of no form:
// `unsaved.ts`, which Home doesn't load, asks for both.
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
/** The store's own notice to the page. Told once, it does nothing until there is something new. */
let notice: () => void = () => undefined
export function noticeNextFrame(then: () => void): void {
  notice = then
  nextFrame(then)
}
/** Tells the page now of what waits for the next frame. */
export const tellPage = (): void => notice()

/** Before every other middleware, so nothing that comes of a reply is there yet. */
export const tellOfReplies: Middleware = () => (next) => (action) => {
  if (onReply !== null && isAction(action) && REPLY.test(action.type) && !neverSent(action)) onReply()
  return next(action)
}
