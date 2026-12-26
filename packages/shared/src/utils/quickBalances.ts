import type { Account, QuickBalanceTile } from '../types/api'
import { ACCOUNT_GROUPS, ACCOUNT_TYPE_GROUP } from './accountGroups'
import { formatCurrency } from './currency'
import type { CurrencyCode } from './currency'
import { joinNames } from './cardCredit'
import { parseEntryDate } from './entryDate'

/** How a line reads: `danger` for Overdue, `muted` for a note, `normal` otherwise. */
export type TileLineTone = 'normal' | 'muted' | 'danger'

/**
 * One line of a tile. `label` is the small caption before the text (null for none);
 * `secondary` lines render smaller than the headline figure.
 */
export interface TileLine {
  id: 'balance' | 'owed' | 'due' | 'unbilled' | 'available' | 'shared'
  label: string | null
  text: string
  tone: TileLineTone
  secondary: boolean
}

function line(id: TileLine['id'], label: string | null, text: string, tone: TileLineTone = 'normal', secondary = false): TileLine {
  return { id, label, text, tone, secondary }
}

/** A day as "Nov 25". Read as a calendar day, so the browser's zone never moves it. */
export function shortDate(day: string): string {
  const date = parseEntryDate(day)
  if (Number.isNaN(date.getTime())) return 'Invalid date'
  const month = new Intl.DateTimeFormat('en-US', { month: 'short', timeZone: 'UTC' }).format(date)
  return `${month} ${date.getUTCDate()}`
}

/**
 * What a card's or a loan's balance says (STU-995): how much is owed, or paid ahead, with no minus sign, since owing on
 * one isn't a fault. `money` writes an amount. One it writes as zero is owed like zero.
 */
export function owedWords(balance: number, money: (amount: number) => string): { label: 'Owed' | 'Paid ahead'; text: string } {
  const text = money(Math.abs(balance))
  return { label: balance > 0 && text !== money(0) ? 'Paid ahead' : 'Owed', text }
}

/** The group a tile sits in, as the Accounts page labels it: Debit, Credit, E-wallet, Cash or Loan. */
export function tileGroupLabel(tile: Pick<QuickBalanceTile, 'account_type'>): string {
  const group = ACCOUNT_TYPE_GROUP[tile.account_type]
  return ACCOUNT_GROUPS.find((g) => g.group === group)?.label ?? ''
}

/**
 * Whether a tile's card is known to have no credit limit: the tile has `card` (an owner or admin)
 * and no `credit`, and its `account` (from the accounts list) has no `credit_limit` and shares no
 * other card's limit. An unknown or not-yet-loaded account is never "no limit", since the API also
 * omits `credit` for a shared limit the caller can't see in full.
 */
export function tileHasNoLimit(
  tile: Pick<QuickBalanceTile, 'card' | 'credit'>,
  account: Pick<Account, 'credit_limit' | 'shares_limit_with_account_id'> | undefined,
): boolean {
  return tile.card !== undefined && tile.credit === undefined && account !== undefined &&
    account.credit_limit === null && account.shares_limit_with_account_id === null
}

/**
 * The figures a tile shows, in order, every one in the account's own currency.
 *
 * - Checking, savings, e-wallet, cash: the balance.
 * - A loan, or a credit card with no `card` (an editor or viewer): "Owed" or "Paid ahead", by `owedWords`.
 * - A card with `card`: the latest statement's amount due and due date ("Overdue" when past
 *   due, "Nothing due" at 0 (with "may be low" when incomplete), "No statement yet" with none, "may be low" when incomplete),
 *   the unbilled charges as a smaller line (omitted when null or 0), then the available
 *   credit ("at most" when incomplete, followed by "shared with ..." on a linked card, or
 *   nothing when no credit is served).
 * - `options.noLimit`: the caller knows this card has no credit limit of its own and shares none
 *   (from the account, which the API does not put on the tile), so a card with no `credit` shows a
 *   muted "No limit set" where Available would be. Without it, an absent `credit` shows nothing.
 * - `options.money`: how an amount is written; `formatCurrency` when absent. The web app passes its signed formatter,
 *   so a negative figure reads as it does everywhere else in the app and a zero is never signed.
 */
export function tileLines(
  tile: QuickBalanceTile,
  options: { noLimit?: boolean; money?: (amount: number, currency: CurrencyCode) => string } = {},
): TileLine[] {
  const format = options.money ?? formatCurrency
  const money = (amount: number) => format(amount, tile.currency)
  const owed = (): TileLine[] => {
    const { label, text } = owedWords(tile.balance, money)
    return [line('owed', label, text)]
  }
  if (tile.account_type === 'loan') return owed()
  if (tile.account_type !== 'credit') return [line('balance', null, money(tile.balance))]
  const card = tile.card
  if (card === undefined) return owed()

  const lines: TileLine[] = []
  if (card.due_date === null) {
    lines.push(line('due', null, 'No statement yet', 'muted'))
  } else if (!(card.amount_due > 0)) {
    lines.push(line('due', null, card.incomplete ? 'Nothing due (may be low)' : 'Nothing due', 'muted'))
  } else {
    const low = card.incomplete ? ' (may be low)' : ''
    lines.push(line('due', card.overdue ? 'Overdue' : 'Due', `${money(card.amount_due)} · ${shortDate(card.due_date)}${low}`, card.overdue ? 'danger' : 'normal'))
  }
  if (card.unbilled !== null && card.unbilled !== 0) {
    lines.push(line('unbilled', 'Unbilled', money(card.unbilled), 'muted', true))
  }
  const credit = tile.credit
  // The API omits `credit` for a card with no limit and for a card whose shared limit the caller
  // can't see in full (a limit it does not manage every card of), and the two look the same, so
  // an absent `credit` shows no available-credit line rather than a guess, unless the caller has
  // confirmed from the account that there is no limit (`options.noLimit`).
  if (credit !== undefined) {
    const available = money(credit.available_now)
    lines.push(line('available', 'Available', credit.complete ? available : `at most ${available}`))
    if (credit.shared_with.length > 0) {
      lines.push(line('shared', null, `shared with ${joinNames(credit.shared_with.map((c) => c.name))}`, 'muted', true))
    }
  } else if (options.noLimit === true) {
    lines.push(line('available', null, 'No limit set', 'muted'))
  }
  return lines
}

/** The most tiles a user can pin (the API's `max_tiles`). */
export const MAX_QUICK_BALANCE_PINS = 6

/**
 * `ids` with the one at `index` moved one place `earlier` or `later`, as a new list. A move
 * past either end, or from an index not in the list, leaves the order as it was.
 */
export function movePin(ids: readonly number[], index: number, direction: 'earlier' | 'later'): number[] {
  const next = [...ids]
  const target = direction === 'earlier' ? index - 1 : index + 1
  if (!Number.isInteger(index) || index < 0 || index >= next.length || target < 0 || target >= next.length) return next
  ;[next[index], next[target]] = [next[target], next[index]]
  return next
}

/** Whether another account can be pinned when `count` already are: fewer than `max` (6). */
export function canAddPin(count: number, max: number = MAX_QUICK_BALANCE_PINS): boolean {
  return count < max
}
