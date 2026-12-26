import type { Account } from '../../store/api'
import { AccountMark } from '../bankLogo/BankMark'
import { AccountNetworkMark } from '../cardNetwork/CardNetworkMark'

/** The logos after an account's name: its bank's, and a card's network. They come after the name does, so their room is there before them. */
export function LateLogos({ account, card = false }: { account: Account | undefined; card?: boolean }) {
  return (
    <>
      <span className="flex h-4 w-11 shrink-0"><AccountMark account={account} size="meta" /></span>
      {card && <span className="flex h-4 w-6.25 shrink-0"><AccountNetworkMark account={account} size="meta" /></span>}
    </>
  )
}
