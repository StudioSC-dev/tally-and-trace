/*
 * Bank and e-wallet logos (STU-815). Each bank's logo is one file in `logos/`, kept byte for byte as `NOTICE.md` pins
 * it: its source, retrieval date, digests and the basis it is used on. The build serves `NOTICE.md` at
 * `/licenses/bank-logos.txt`. Vite ships each file as its own asset, never inlined (vite.config.ts), so the bytes a
 * page loads are the pinned ones.
 */
import { BANKS } from '@tally-trace/shared'
import type { Account, Bank } from '@tally-trace/shared'
import { shownNetwork } from '../cardNetwork/networks'
import aub from './logos/aub.svg'
import bdo from './logos/bdo.svg'
import bpi from './logos/bpi.svg'
import chinabank from './logos/chinabank.svg'
import cimb from './logos/cimb.svg'
import eastwest from './logos/eastwest.svg'
import gcash from './logos/gcash.svg'
import gotyme from './logos/gotyme.svg'
import hsbc from './logos/hsbc.svg'
import landbank from './logos/landbank.svg'
import maribank from './logos/maribank.png'
import maya from './logos/maya.svg'
import metrobank from './logos/metrobank.svg'
import pnb from './logos/pnb.svg'
import rcbc from './logos/rcbc.svg'
import securityBank from './logos/security_bank.svg'
import tonik from './logos/tonik.svg'
import unionbank from './logos/unionbank.svg'

/** Each bank's logo file, as the build serves it. */
export const BANK_LOGOS: Record<Bank, string> = {
  bdo,
  bpi,
  metrobank,
  unionbank,
  security_bank: securityBank,
  rcbc,
  landbank,
  pnb,
  chinabank,
  eastwest,
  aub,
  gotyme,
  gcash,
  maya,
  hsbc,
  cimb,
  tonik,
  maribank,
}

const NAMES = new Map(BANKS.map(({ key, name }) => [key, name] as const))

/** A bank's display name: its logo's accessible name and the form's option label. */
export const bankName = (bank: Bank): string => NAMES.get(bank) ?? bank

/** What an account mark needs from an account. */
export type MarkHolder = Pick<Account, 'account_type' | 'bank' | 'card_network'>

/** The bank whose logo an account shows: its bank, or null for one with none and for cash (which has no bank). */
export const shownBank = (account: Pick<Account, 'account_type' | 'bank'> | null | undefined): Bank | null =>
  account != null && account.account_type !== 'cash' ? account.bank ?? null : null

/** Whether an account shows the cash mark. */
export const isCashAccount = (account: Pick<Account, 'account_type'> | null | undefined): boolean => account?.account_type === 'cash'

/** Whether a row shows a mark for the account: its bank's logo, the cash mark, or (with neither) its card's network. */
export const hasRowMark = (account: MarkHolder | null | undefined): boolean =>
  isCashAccount(account) || shownBank(account) !== null || shownNetwork(account) !== null
