import { createListenerMiddleware, isRejectedWithValue } from '@reduxjs/toolkit'
import { isArchivedTagRefusal } from '@tally-trace/shared'
import { accountingApi } from './api'

/**
 * A save the server refuses because it names an archived tag (400 `Tag "<name>" is archived`) means the cached tags
 * are out of date: the tag was archived after they were read. This reads them again, so the form that was refused,
 * or the draft the save outbox reopens, shows that selection as archived and lets it be removed. It matches every
 * accounting mutation, `outboxSend` (the outbox runner's save) included.
 */
export const tagRefusalListener = createListenerMiddleware()

tagRefusalListener.startListening({
  predicate: (action) => isRejectedWithValue(action) && action.type.startsWith(`${accountingApi.reducerPath}/executeMutation`),
  effect: (action, api) => {
    const payload = (action as { payload?: { status?: unknown; data?: { detail?: unknown } } }).payload
    if (isArchivedTagRefusal(payload?.status, payload?.data?.detail)) {
      api.dispatch(accountingApi.util.invalidateTags(['Tag']))
    }
  },
})
