// Its own file, so a row takes it without the rest of what builds an item (Home's script has a size limit).
import type { DueItem, DueNote } from './dueItem'

/**
 * An item's notes where how soon it is due is said as well: an overdue one says so once, by its count of days (STU-1032).
 * `beside` is where that count stands on its own, so the notes leave it out; otherwise it is the note.
 */
export function overdueOnce({ when, notes }: DueItem, beside: boolean): DueNote[] {
  if (when?.tone !== 'danger') return notes
  if (beside) return notes.filter((note) => note.id !== 'overdue')
  const count: DueNote = { id: 'overdue', text: when.text, tone: 'danger', dot: true, testId: 'due-overdue' }
  return notes.some((note) => note.id === 'overdue') ? notes.map((note) => (note.id === 'overdue' ? count : note)) : [count, ...notes]
}
