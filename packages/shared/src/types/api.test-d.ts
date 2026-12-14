// Type-level checks, compiled by `pnpm build` (`tsc --noEmit`); vitest does not run this file.
import type { Account, AccountInput, Bank, CardNetwork, CashflowTimelineEvent, Tag, TagArchiveState, TagCreate, TagKind, TagRef, TagUpdate } from './api'

// STU-306, timeline_event_rejects_unconverted: the timeline never sends `unconverted`,
// so a timeline event cannot carry it. The estimate labels it does send still type-check.
const estimated: CashflowTimelineEvent = {
  date: '2026-11-05', name: 'Rent', amount: -500, type: 'expense', source: 'budget_entry',
  source_id: 7, event_id: 'e1', running_balance: 100, currency: 'PHP',
  estimated: true, original_amount: 10, original_currency: 'USD', rate: 50,
  rate_as_of: '2026-11-01', rate_stale: false,
}

const unconverted: CashflowTimelineEvent = {
  ...estimated,
  // @ts-expect-error `unconverted` is not a timeline event key
  unconverted: true,
}

export const timelineEventChecks = [estimated, unconverted]

// STU-810, account_card_network_type_contract: `CardNetwork` is exactly the six networks, and
// both an account and its input body carry `card_network?: CardNetwork | null`.
type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends (<T>() => T extends B ? 1 : 2) ? true : false
const networksAreExact: Equal<
  CardNetwork, 'visa' | 'mastercard' | 'amex' | 'jcb' | 'unionpay' | 'discover'
> = true
const accountNetworkIsOptional: Equal<Pick<Account, 'card_network'>, { card_network?: CardNetwork | null }> = true
const inputNetworkIsOptional: Equal<Pick<AccountInput, 'card_network'>, { card_network?: CardNetwork | null }> = true
const inputOmitsNetwork: AccountInput = { name: 'Card' }
const inputClearsNetwork: AccountInput = { card_network: null }
// @ts-expect-error not one of the six networks
const inputUnknownNetwork: AccountInput = { card_network: 'other' }

export const cardNetworkChecks = [
  networksAreExact, accountNetworkIsOptional, inputNetworkIsOptional,
  inputOmitsNetwork, inputClearsNetwork, inputUnknownNetwork,
]

// STU-814, account_bank_type_contract: `Bank` is exactly the 18 keys, and both an account and
// its input body carry `bank?: Bank | null`.
type Banks =
  | 'bdo' | 'bpi' | 'metrobank' | 'unionbank' | 'security_bank' | 'rcbc' | 'landbank' | 'pnb'
  | 'chinabank' | 'eastwest' | 'aub' | 'gotyme' | 'gcash' | 'maya' | 'hsbc' | 'cimb' | 'tonik'
  | 'maribank'
const banksAreExact: Equal<Bank, Banks> = true
const accountBankIsOptional: Equal<Pick<Account, 'bank'>, { bank?: Bank | null }> = true
const inputBankIsOptional: Equal<Pick<AccountInput, 'bank'>, { bank?: Bank | null }> = true
const inputOmitsBank: AccountInput = { name: 'Account' }
const inputClearsBank: AccountInput = { bank: null }
const inputSetsBank: AccountInput = { bank: 'gcash' }
// @ts-expect-error not one of the 18 banks
const inputUnknownBank: AccountInput = { bank: 'other' }

export const bankChecks = [
  banksAreExact, accountBankIsOptional, inputBankIsOptional,
  inputOmitsBank, inputClearsBank, inputSetsBank, inputUnknownBank,
]

// STU-903, tag_kind_and_archive_contract: a tag has a kind, optional dates and an archive state, and a record's
// tag reference carries `archived` only optionally (a replayed response from before STU-903 lacks it).
const kindIsExact: Equal<TagKind, 'long_lived' | 'temporary'> = true
const stateIsExact: Equal<TagArchiveState, 'archived' | 'kept' | null> = true
const tagKindIsRequired: Equal<Pick<Tag, 'kind'>, { kind: TagKind }> = true
const tagDatesAreNullable: Equal<Pick<Tag, 'starts_on' | 'ends_on' | 'archived_on'>, {
  starts_on: string | null
  ends_on: string | null
  archived_on: string | null
}> = true
const tagArchivedIsRequired: Equal<Pick<Tag, 'archived'>, { archived: boolean }> = true
const refArchivedIsOptional: Equal<Pick<TagRef, 'archived'>, { archived?: boolean }> = true
const updateClearsDates: TagUpdate = { starts_on: null, ends_on: null, kind: 'long_lived' }
const createIsPlain: TagCreate = { name: 'Trip' }
// @ts-expect-error a tag needs the STU-903 fields
const tagWithoutKind: Tag = { id: 1, name: 'Trip', color: null, is_system: false, created_at: '2026-01-01T00:00:00' }

export const tagContractChecks = [
  kindIsExact, stateIsExact, tagKindIsRequired, tagDatesAreNullable, tagArchivedIsRequired, refArchivedIsOptional,
  updateClearsDates, createIsPlain, tagWithoutKind,
]
