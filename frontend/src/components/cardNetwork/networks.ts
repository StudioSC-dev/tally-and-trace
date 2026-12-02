import type { Account, CardNetwork } from '@tally-trace/shared'

/** The card networks, in the order the account form offers them. */
export const CARD_NETWORKS: readonly CardNetwork[] = ['visa', 'mastercard', 'amex', 'jcb', 'unionpay', 'discover']

/** Each network's name: the logo's accessible name and the form's option label. */
export const CARD_NETWORK_NAMES: Record<CardNetwork, string> = {
  visa: 'Visa',
  mastercard: 'Mastercard',
  amex: 'American Express',
  jcb: 'JCB',
  unionpay: 'UnionPay',
  discover: 'Discover',
}

/** What a logo needs from an account. */
export type NetworkHolder = Pick<Account, 'account_type' | 'card_network'>

/** The network whose logo an account shows: a credit card's network, or null for a card with none and any other account. */
export const shownNetwork = (account: NetworkHolder | null | undefined): CardNetwork | null =>
  account?.account_type === 'credit' ? account.card_network ?? null : null
