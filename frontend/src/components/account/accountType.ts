import type { Account } from '../../store/api'
import type { IconName } from '../Icon'

/** Each account type's icon. */
export const TYPE_ICONS: Readonly<Record<Account['account_type'], IconName>> = {
  checking: 'accounts',
  savings: 'savings',
  credit: 'card',
  e_wallet: 'e-wallet',
  cash: 'cash',
  loan: 'loan',
}
