import { Outline } from '../Kept'
import { Skeleton } from '../Loading'
import { SPINE_PANEL } from './BalancePanel'

/** The account's page while it first loads, in its own shape: the title, the balance panel and the activity. */
export function AccountOutline() {
  return (
    <div className="space-y-8" data-testid="account-loading">
      <div className="flex gap-3">
        <Skeleton className="size-10 rounded" />
        <div className="space-y-1">
          <Skeleton className="h-7 w-48" />
          <Skeleton className="h-5 w-32" />
        </div>
      </div>
      <div className={SPINE_PANEL}>
        <Skeleton className="h-5 w-16 bg-spine-mark/20!" />
        <div className="mt-2 md:mt-0" data-testid="account-balance-pending"><Skeleton className="h-10 w-full max-w-64 bg-spine-mark/20! md:h-14" /></div>
      </div>
      <Outline label="Loading this account" />
    </div>
  )
}
