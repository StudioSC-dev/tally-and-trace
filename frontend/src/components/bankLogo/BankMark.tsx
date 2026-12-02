/*
 * Account marks (STU-815, docs/design-system.md, Icons): a bank's or e-wallet's logo on a small white tile, or the
 * cash icon on the cash tile, beside an account's name. The logos are the pinned files in `logos/` (`NOTICE.md`),
 * drawn as images; the cash icon is the app's one icon set, through `Icon`. The tiles' look is `.account-mark` in
 * index.css.
 */
import type { Bank } from '@tally-trace/shared'
import { Icon } from '../Icon'
import { AccountNetworkMark } from '../cardNetwork/CardNetworkMark'
import { BANK_LOGOS, bankName, isCashAccount, shownBank } from './banks'
import type { MarkHolder } from './banks'

/** `card`: account cards and headers (72 by 28). `meta`: rows, Due statements and quick-balance tiles (44 by 16). */
export type AccountMarkSize = 'card' | 'meta'

// Each class is named in full, so Tailwind keeps it: a class built from a template is purged from the build.
const SIZE_CLASS: Record<AccountMarkSize, string> = { card: 'account-mark-card', meta: 'account-mark-meta' }

interface MarkProps {
  size?: AccountMarkSize
  className?: string
}

/** One bank's logo on its white tile: an image named after the bank, with `data-bank` set to it. */
export function BankMark({ bank, size = 'card', className = '' }: MarkProps & { bank: Bank }) {
  return (
    <span className={`account-mark ${SIZE_CLASS[size]} account-mark-bank ${className}`} data-account-mark="bank">
      <img src={BANK_LOGOS[bank]} alt={bankName(bank)} data-bank={bank} draggable={false} />
    </span>
  )
}

/** The cash mark: the Money icon on the cash tile, named "Cash". */
export function CashMark({ size = 'card', className = '' }: MarkProps) {
  return (
    <span role="img" aria-label="Cash" className={`account-mark ${SIZE_CLASS[size]} account-mark-cash ${className}`} data-account-mark="cash">
      <Icon name="cash" />
    </span>
  )
}

/** An account's mark: its bank's logo, the cash mark for cash, or nothing for any other account. */
export function AccountMark({ account, size = 'card', className }: MarkProps & { account: MarkHolder | null | undefined }) {
  if (isCashAccount(account)) return <CashMark size={size} className={className} />
  const bank = shownBank(account)
  return bank === null ? null : <BankMark bank={bank} size={size} className={className} />
}

/**
 * A row's one mark for an account (transaction rows and Due statements), in the slot the network logo uses: the
 * account's mark, or a card's network logo when it has no bank, or nothing. `networkClassName` places the network
 * logo, when it shows, where `className` places a tile.
 */
export function RowAccountMark({
  account,
  className,
  networkClassName = className,
}: {
  account: MarkHolder | null | undefined
  className?: string
  networkClassName?: string
}) {
  if (isCashAccount(account) || shownBank(account) !== null) return <AccountMark account={account} size="meta" className={className} />
  return <AccountNetworkMark account={account} size="meta" className={networkClassName} />
}
