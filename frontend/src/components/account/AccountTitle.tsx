import type { ReactNode } from 'react'
import { ACCOUNT_TYPE_LABELS } from '@tally-trace/shared'
import type { Account } from '../../store/api'
import { isAccountActive } from '../../utils/accountActive'
import { AccountRoleBadge } from '../AccountRoleBadge'
import { AccountMark } from '../bankLogo/BankMark'
import { isCashAccount } from '../bankLogo/banks'
import { AccountNetworkMark } from '../cardNetwork/CardNetworkMark'
import { Icon } from '../Icon'
import { StatusText } from '../StatusText'
import { TagChips } from '../TagChips'
import { NotInForecast } from './NotInForecast'
import { TYPE_ICONS } from './accountType'

/** The type as an icon on a tile. For cash it is the cash mark's own icon, so no mark stands beside the name. */
function TypeTile({ account }: { account: Account }) {
  return (
    <span className="flex size-10 shrink-0 items-center justify-center rounded bg-sunken text-body" data-testid="account-type-tile" data-type={account.account_type}>
      <Icon name={TYPE_ICONS[account.account_type]} />
    </span>
  )
}

interface AccountTitleProps {
  account: Account
  /** The change of Active under way, said in its place. */
  saving: boolean
  back: ReactNode
  actions: ReactNode
}

/**
 * The account page's title: what kind of account it is, its name with its logos, and what is known about it. The name
 * wraps and is never cut. On a phone the actions sit on the line of the back link, beside the avatar.
 */
export function AccountTitle({ account, saving, back, actions }: AccountTitleProps) {
  const active = isAccountActive(account)
  return (
    <div className="grid grid-cols-[minmax(0,1fr)_auto] items-start gap-x-3 gap-y-2">
      <div className="col-start-1 row-start-1 md:col-span-2">{back}</div>
      <div className="col-span-2 row-start-2 flex min-w-0 flex-wrap items-start gap-x-6 gap-y-3 md:col-span-1">
        <div className="flex min-w-0 basis-full gap-3 md:flex-1 md:basis-96">
          <TypeTile account={account} />
          <div className="min-w-0 flex-1">
            <div className="flex min-h-10 min-w-0 items-center gap-2" data-account-name-line>
              {!isCashAccount(account) && <AccountMark account={account} />}
              <h1 tabIndex={-1} className="min-w-0 text-xl font-semibold wrap-anywhere text-ink focus:outline-hidden md:text-2xl" data-testid="account-detail-title">{account.name}</h1>
              <AccountNetworkMark account={account} className="shrink-0 max-md:ml-auto" />
            </div>
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-muted" data-testid="account-meta">
              <span data-testid="account-type">{ACCOUNT_TYPE_LABELS[account.account_type]}</span>
              <span data-testid="account-currency">{account.currency}</span>
              <AccountRoleBadge account={account} />
            </div>
            {account.description && <p className="mt-1 text-sm wrap-anywhere text-body" data-testid="account-description">{account.description}</p>}
          </div>
        </div>
        <div className="flex min-h-10 min-w-0 flex-wrap items-center gap-x-3 gap-y-2 max-md:pl-13">
          <TagChips tags={account.tags} />
          {account.is_spending_wallet && <NotInForecast />}
          {/* An account seen through a Household comes without it. */}
          {account.is_active !== undefined && (
            <span role="status" data-testid="account-status">
              {saving ? (
                <span className="text-sm text-muted">Saving…</span>
              ) : (
                <StatusText tone={active ? 'ok' : 'muted'}>{active ? 'Active' : 'Inactive'}</StatusText>
              )}
            </span>
          )}
        </div>
      </div>
      <div className="col-start-2 row-start-1 max-md:mr-14 md:row-start-2">{actions}</div>
    </div>
  )
}
