import { Link } from '@tanstack/react-router'
import { useKept } from '../../hooks/useKept'
import { useGetDashboardSnapshotQuery } from '../../store/api'
import { viewKey } from '../../store/visitCache'
import { billCountText, billCounts } from '../../utils/billCounts'
import { buttonClass } from '../Button'
import { Icon } from '../Icon'

// Home's own request, so that each page shows at once what the other was told.
const SNAPSHOT = {}

/**
 * How many bills are due soon or overdue, and the way to them: they are in Plans. With none, no reply yet or a read that
 * failed it says only that, whatever Home kept. Its height is the same in every case, so a late reply moves nothing.
 */
export function BillsLine({ today, skip }: { today: string; skip: boolean }) {
  const { data: snapshot, failed } = useKept(viewKey('dashboard/snapshot', SNAPSHOT), useGetDashboardSnapshotQuery(SNAPSHOT, { skip, refetchOnMountOrArgChange: true }))
  const count = failed || snapshot === undefined ? null : billCountText(billCounts(snapshot.payables, snapshot.today ?? today))
  return (
    <div
      className={`flex min-h-14 items-center gap-2 rounded border py-1 pr-1 pl-3 ${count === null ? 'border-line text-muted' : 'border-warn text-warn'}`}
      data-testid="bills-line"
      data-counted={count !== null}
    >
      <Icon name={count === null ? 'info' : 'warning'} />
      <p className={`min-w-0 flex-1 text-sm ${count === null ? 'text-body' : 'font-medium text-ink'}`} data-testid="bills-line-text">
        {count ?? 'Due and overdue bills are in Plans'}
      </p>
      <Link to="/allocations" search={{ tab: 'recurring' }} className={buttonClass('quiet', 'shrink-0')} data-variant="quiet" data-testid="due-in-plans-link">
        See due list
      </Link>
    </div>
  )
}
