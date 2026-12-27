import type { DueChanged, DueChangedItem } from '../types/api'

/**
 * The server's refusal of a payment from the due list. A file apart from `duePayment.ts`, which is what a payment sends:
 * every error in the app is looked at for it, on Home too, and that file is only for the forms.
 */

const recordOf = (value: unknown): Record<string, unknown> => (typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {})

const isItem = (value: unknown): value is DueChangedItem => {
  const item = recordOf(value)
  return typeof item.amount === 'number' && (item.due_date === null || typeof item.due_date === 'string')
}

/** The server's answer when what is owed changed since the payment was confirmed (409, `detail.code` "due_changed"); null for any other error. */
export function readDueChanged(raw: unknown): DueChanged | null {
  const error = recordOf(raw)
  const detail = recordOf(recordOf(error.data).detail)
  if (error.status !== 409 || detail.code !== 'due_changed') return null
  if (typeof detail.message !== 'string' || typeof detail.currency !== 'string' || typeof detail.total !== 'number') return null
  if (!Array.isArray(detail.items) || !detail.items.every(isItem)) return null
  return detail as unknown as DueChanged
}
