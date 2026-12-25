import type { Account } from '../../store/api'
import { Icon } from '../Icon'
import { TYPE_ICONS } from './accountType'

/** The type as an icon on a tile. For cash it is the cash mark's own icon, so no mark stands beside the name. */
export function TypeTile({ type }: { type: Account['account_type'] }) {
  return (
    <span className="flex size-10 shrink-0 items-center justify-center rounded bg-sunken text-body" data-part="tile" data-testid="account-type-tile" data-type={type}>
      <Icon name={TYPE_ICONS[type]} />
    </span>
  )
}
