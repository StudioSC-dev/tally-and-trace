import type { ReactNode } from 'react'
import { useAccountActive } from '../../hooks/useAccountActive'
import type { Account } from '../../store/api'
import { AccountActions } from './AccountActions'
import { AccountTitle } from './AccountTitle'
import { BalancePanel } from './BalancePanel'
import { CardSections } from './CardSections'
import { LoanSections } from './LoanSections'

interface AccountHeadProps {
  account: Account
  accounts: readonly Account[]
  back: ReactNode
  /** What the page says about its reads, under the title. */
  notice: ReactNode
}

/** Everything about the account itself: its title and actions, its balance, and a card's statements or a loan's payments. */
export function AccountHead({ account: record, accounts, back, notice }: AccountHeadProps) {
  const { account, saving, error, toggle } = useAccountActive(record)
  return (
    <>
      <div className="space-y-3">
        <AccountTitle
          account={account}
          saving={saving}
          back={back}
          actions={<AccountActions account={account} accounts={accounts} saving={saving} onToggleActive={() => void toggle()} />}
        />
        {error && <p className="text-sm text-danger" role="alert" data-testid="account-action-error">{error}</p>}
      </div>
      {notice}
      {account.account_type === 'credit' ? (
        <CardSections account={account} />
      ) : account.account_type === 'loan' ? (
        <LoanSections account={account} accounts={accounts} />
      ) : (
        <BalancePanel account={account} facts={{ kind: 'none' }} />
      )}
    </>
  )
}
