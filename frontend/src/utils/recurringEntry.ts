// The cadence and schedule labels live with the shared schedule draft (scheduleDraft.ts).
import { ordinalDay } from '@tally-trace/shared'
export { formatCadenceLabel, formatScheduleLabel } from '@tally-trace/shared'

/** The note a card installment shows in place of the cadence and day pickers. */
export const chargedOnCloseLabel = (closeDay: number) =>
  `Charged monthly on each statement close (the ${ordinalDay(closeDay)})`
