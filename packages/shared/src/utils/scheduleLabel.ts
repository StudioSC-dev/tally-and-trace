import type { DayRule } from '../types/api'
import { weekdayOf, WEEKDAY_NAMES } from './entryDayFields'

/** A cadence's name: "Monthly", "Semi-Annual". */
export const formatCadenceLabel = (value: string) => {
  switch (value) {
    case 'daily':
      return 'Daily'
    case 'weekly':
      return 'Weekly'
    case 'biweekly':
      return 'Every 2 weeks'
    case 'semi_monthly':
      return 'Twice a month'
    case 'monthly':
      return 'Monthly'
    case 'quarterly':
      return 'Quarterly'
    case 'semi_annual':
      return 'Semi-Annual'
    case 'annual':
      return 'Annual'
    default:
      return value
  }
}

/**
 * "Monthly · last weekday" / "Monthly · day 31" / "Weekly · Tuesday" (the weekday of
 * `next_occurrence`); a legacy entry is just its cadence.
 */
export const formatScheduleLabel = (
  cadence: string,
  fields: { anchor_day?: number | null; day_rule?: DayRule | null; next_occurrence?: string | null },
) => {
  const cadenceLabel = formatCadenceLabel(cadence)
  if ((cadence === 'weekly' || cadence === 'biweekly') && fields.next_occurrence) {
    const weekday = weekdayOf(fields.next_occurrence)
    if (weekday !== null) return `${cadenceLabel} · ${WEEKDAY_NAMES[weekday]}`
  }
  if (fields.day_rule === 'last_weekday') return `${cadenceLabel} · last weekday`
  if (fields.anchor_day) return `${cadenceLabel} · day ${fields.anchor_day}`
  return cadenceLabel
}
