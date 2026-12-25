import { readDueChanged } from '@tally-trace/shared'

/** The API's reason for a refused request (a string, a validation list, or what is owed having changed), or ''. */
export const apiErrorMessage = (error: unknown): string => {
  const changed = readDueChanged(error)
  if (changed) return changed.message
  const detail = (error as { data?: { detail?: unknown } } | undefined)?.data?.detail
  return typeof detail === 'string'
    ? detail
    : Array.isArray(detail)
      ? detail.map((item) => (item as { msg?: string })?.msg).filter(Boolean).join('; ')
      : ''
}

/** The HTTP status of a failed RTK Query call, or undefined (network error, no response). */
export const apiErrorStatus = (error: unknown): number | undefined => {
  const status = (error as { status?: unknown } | undefined)?.status
  return typeof status === 'number' ? status : undefined
}

/** Whether the caller was refused what they asked for: it is no longer there, or no longer theirs to read. */
export const isRefusal = (error: unknown): boolean => [403, 404].includes(apiErrorStatus(error) ?? 0)
