// Tells an open form of each reply before the store takes it in (STU-1028), so it can tell what the person changed from
// what the reply brings. The store knows of no form: `unsaved.ts`, which Home doesn't load, asks to be told.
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
export function watchReplies(then: typeof onReply): void {
  onReply = then
}

/** Before every other middleware, so nothing that comes of a reply is there yet. */
export const tellOfReplies: Middleware = () => (next) => (action) => {
  if (onReply !== null && isAction(action) && REPLIES.has(action.type) && !neverSent(action)) onReply()
  return next(action)
}
