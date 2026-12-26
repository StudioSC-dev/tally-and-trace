import { formatCurrency } from '../../utils/currency'
import type { CurrencyCode } from '../../utils/currency'
import { Button } from '../Button'
import { RECENT_PLACE } from '../entryPlace'
import type { RecentEntry } from './recentEntries'
import type { RecentShown } from './useRecentEntries'

interface RecentEntriesProps {
  shown: RecentShown
  onPick: (entry: RecentEntry) => void
}

/** Up to three of the person's last expenses, one press each to fill in (STU-996). Its height never changes. */
export function RecentEntries({ shown, onPick }: RecentEntriesProps) {
  return (
    <div role="group" aria-label="Recent" aria-busy={shown === 'waiting' ? true : undefined} className={RECENT_PLACE} data-testid="recent-entries">
      {shown !== 'waiting' &&
        shown.map((entry) => (
          <Button key={entry.description} variant="secondary" className="h-full min-w-0 flex-col !gap-0 !px-2 !py-1 text-sm" onClick={() => onPick(entry)} data-testid="recent-entry">
            <span className="max-w-full truncate">{entry.description}</span>{' '}
            <span className="tnum whitespace-nowrap text-xs text-muted">{formatCurrency(entry.amount, entry.currency as CurrencyCode)}</span>
          </Button>
        ))}
    </div>
  )
}
