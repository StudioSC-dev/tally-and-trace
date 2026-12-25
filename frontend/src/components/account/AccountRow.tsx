// An account as a row (STU-995): on Accounts, where the row is the link to its page, and in a Household, where it is not.
import type { ReactNode } from 'react'
import { Link } from '@tanstack/react-router'
import { ACCOUNT_TYPE_LABELS } from '@tally-trace/shared'
import type { Account } from '../../store/api'
import { balanceWords } from '../../utils/accountBalance'
import { amountClass } from '../../utils/amount'
import { isAccountActive } from '../../utils/accountActive'
import { statementLine } from '../../utils/statementLine'
import { AccountRoleBadge } from '../AccountRoleBadge'
import { AccountMark } from '../bankLogo/BankMark'
import { isCashAccount } from '../bankLogo/banks'
import { AccountNetworkMark } from '../cardNetwork/CardNetworkMark'
import { TagChips } from '../TagChips'
import { NotInForecast } from './NotInForecast'
import { TypeTile } from './TypeTile'
import { accountRecord, remember } from '../../store/visitCache'

interface SummaryProps {
  account: Account
  /** Shown after the type, on its line. */
  meta?: ReactNode
  /** Lines under it. */
  about?: ReactNode
  /** The labels beside the name, under it where there is no room. */
  labels?: ReactNode
  /** The figures before the balance: a card's credit, a loan's payments. They are a line under the name on a phone. */
  figures?: ReactNode
}

/** What every row has: the type's tile, the logos and name, the type, the role, and the balance at the right end. */
export function AccountSummary({ account, meta, about, labels, figures }: SummaryProps) {
  const { label, text, negative } = balanceWords(account)
  const labelled = label !== 'Balance'
  // On a phone the parts are the grid's own cells, so whatever is under the balance has the whole width.
  return (
    <div
      className={`grid grid-cols-[auto_minmax(0,1fr)_auto] items-start gap-x-3 px-4 py-3 md:items-center md:gap-x-4 md:px-5 ${figures ? 'md:grid-cols-[auto_minmax(0,1fr)_18rem_minmax(7rem,auto)] lg:grid-cols-[auto_minmax(0,1fr)_18rem_minmax(9rem,auto)]' : ''}`}
    >
      <div className="max-md:row-span-2">
        <TypeTile type={account.account_type} />
      </div>
      <div className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-2 max-md:contents">
        <div className="min-w-0 flex-1 basis-48 max-md:contents">
          {/* The mark is part of the line, so a long name goes on under it. */}
          <p className={`min-w-0 text-base font-semibold wrap-break-word max-md:col-start-2 max-md:row-start-1 ${isAccountActive(account) ? 'text-ink' : 'text-muted'}`} data-account-name-line>
            {!isCashAccount(account) && <AccountMark account={account} size="meta" className="mr-2 align-middle" />}
            <span data-part="name" data-testid="account-name">{account.name}</span>
          </p>
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-muted max-md:contents">
            <div className={`flex min-w-0 flex-wrap gap-x-2 max-md:col-start-2 max-md:row-start-2 ${labelled ? '' : 'max-md:col-span-2'}`} data-testid="account-meta">
              <span data-part="type" data-testid="account-type">{ACCOUNT_TYPE_LABELS[account.account_type]}</span>
              {meta}
            </div>
            {account.my_role !== 'owner' && (
              <div className="max-md:col-span-2 max-md:col-start-2 max-md:mt-1">
                <AccountRoleBadge account={account} />
              </div>
            )}
          </div>
          {about && <div className="min-w-0 max-md:col-span-2 max-md:col-start-2">{about}</div>}
        </div>
        {labels}
      </div>
      {figures && <div className="col-span-2 col-start-2 min-w-0 md:col-span-1 md:col-start-3 md:row-start-1">{figures}</div>}
      <div className={`col-start-3 row-start-1 flex flex-col items-end text-right md:col-start-auto md:row-auto ${labelled ? 'row-span-2' : ''}`} data-cell="balance">
        {labelled && (
          <span className="flex items-center gap-2 text-sm text-muted">
            <span data-testid="account-balance-label">{label}</span>
            <AccountNetworkMark account={account} size="meta" className="shrink-0" />
          </span>
        )}
        <span className={`tnum text-base font-semibold whitespace-nowrap ${amountClass(negative ? 'negative' : 'out')}`} data-part="balance" data-testid="account-balance">{text}</span>
      </div>
    </div>
  )
}

interface AccountRowProps {
  account: Account
  /** What a card has to do with a shared limit. */
  limit?: ReactNode
  figures?: ReactNode
}

/** An account on the Accounts page: one link to its page, over the whole row. */
export function AccountRow({ account, limit, figures }: AccountRowProps) {
  const statement = account.account_type === 'credit' ? statementLine(account) : null
  return (
    <li data-testid="account-card" data-account-id={account.id}>
      <Link
        to="/accounts/$accountId"
        params={{ accountId: String(account.id) }}
        state={{ viaRow: true }}
        // Its page starts with the account as it is here, until its own reply.
        onClick={() => remember(accountRecord(account.id), account)}
        className="focus-ring block rounded transition-colors duration-fast hover:bg-sunken/50"
        data-testid={`account-detail-link-${account.id}`}
      >
        <AccountSummary
          account={account}
          meta={
            <>
              <span data-testid="account-currency">{account.currency}</span>
              {account.is_spending_wallet && <span className="md:hidden" data-testid="account-not-in-forecast">Not in Forecast</span>}
            </>
          }
          about={
            <>
              {limit}
              {account.description && <p className="text-sm wrap-anywhere text-body max-md:hidden" data-testid="account-description">{account.description}</p>}
              {statement && <p className="text-sm text-muted max-md:hidden" data-testid="account-statement">{statement}</p>}
            </>
          }
          labels={
            (account.is_spending_wallet || account.tags.length > 0) && (
              <div className="flex min-w-0 flex-wrap items-center gap-2 max-md:hidden">
                {account.is_spending_wallet && <NotInForecast />}
                <TagChips tags={account.tags} />
              </div>
            )
          }
          figures={figures}
        />
      </Link>
    </li>
  )
}
