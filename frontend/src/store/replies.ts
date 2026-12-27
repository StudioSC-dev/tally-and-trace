// Tells an open form of each reply before the store takes it in, and the page right after it (STU-1028), so the form can
// tell what the person changed from what the reply brings. The store knows of no form: `unsaved.ts`, which Home doesn't
// load, asks to be told.
import { isAction } from '@reduxjs/toolkit'
import type { Middleware } from '@reduxjs/toolkit'
import { accountingApi } from './api'
import { authApi } from './authApi'

const REPLIES = new Set(
  [accountingApi, authApi].flatMap(({ reducerPath }) => ['executeQuery', 'executeMutation'].flatMap((kind) => ['fulfilled', 'rejected'].map((end) => `${reducerPath}/${kind}/${end}`))),
)
/** A read that was never sent ends as `rejected` too, for its `condition`. */
const neverSent = (action: object): boolean => 'meta' in action && (action.meta as { condition?: boolean }).condition === true

/** Null while no form that holds something is open. */
let onReply: (() => void) | null = null
/** The store's own notice to the page. With nothing to tell it does nothing. */
let notice: () => void = () => undefined

/** What the store waits for by itself: a frame, or without frames about as long. */
const nextFrame: (then: () => void) => void = typeof window !== 'undefined' && window.requestAnimationFrame ? window.requestAnimationFrame : (then) => void setTimeout(then, 10)

/**
 * The store tells the page of requests and replies once a frame. A press in between would have the reply drawn after it,
 * as if that were what it changed. So while a form is open the page is told in the same task, before any press can come.
 */
export function tellPage(then: () => void): void {
  notice = then
  if (onReply === null) nextFrame(then)
  else queueMicrotask(then)
}

export function watchReplies(then: typeof onReply): void {
  onReply = then
  // What was waiting for the next frame as the form opened.
  if (then !== null) queueMicrotask(notice)
}

/** Before every other middleware, so nothing that comes of a reply is there yet. */
export const tellOfReplies: Middleware = () => (next) => (action) => {
  if (onReply !== null && isAction(action) && REPLIES.has(action.type) && !neverSent(action)) onReply()
  return next(action)
}
