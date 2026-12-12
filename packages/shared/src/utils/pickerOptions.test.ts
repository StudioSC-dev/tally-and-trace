import { describe, it, expect } from 'vitest'
import type { AccountRole } from '../types/access'
import type { AccountType, Category, CategoryKind } from '../types/api'
import type { CurrencyCode } from './currency'
import {
  FLAT_LIMIT,
  accountPickerGroups,
  categoryNamePickerGroups,
  categoryPickerGroups,
  filterPickerGroups,
  pickerOptionNames,
  pushRecent,
  quickPicks,
  recentPicks,
  stepPickerRow,
  type PickerGroup,
} from './pickerOptions'
import type { Bank, CardNetwork } from '../types/api'

const acct = (
  id: number,
  name: string,
  account_type: AccountType,
  my_role: AccountRole = 'owner',
  is_shared?: boolean,
  currency: CurrencyCode = 'PHP',
) => ({ id, name, account_type, my_role, currency, ...(is_shared === undefined ? {} : { is_shared }) })

const cat = (id: number, name: string, kind?: CategoryKind, is_expense?: boolean) =>
  ({ id, name, ...(kind ? { kind } : {}), ...(is_expense === undefined ? {} : { is_expense }) }) as Pick<Category, 'id' | 'name'> &
    Partial<Pick<Category, 'kind' | 'is_expense'>>

const flat = (n: number): PickerGroup[] => [
  { key: 'g', label: null, options: Array.from({ length: n }, (_, i) => ({ id: i + 1, label: `Opt ${i + 1}` })) },
]
const ids = (g: PickerGroup): Array<number | string> => g.options.map((o) => o.id)

describe('accountPickerGroups', () => {
  const accounts = [
    acct(1, 'Wise', 'checking', 'owner', false, 'USD'),
    acct(2, 'BDO Savings', 'savings'),
    acct(3, 'BPI Visa', 'credit'),
    acct(4, 'GCash', 'e_wallet'),
    acct(5, 'Cash', 'cash'),
    acct(6, 'Car loan', 'loan'),
    acct(7, 'Joint', 'checking', 'admin'),
    acct(8, 'Family card', 'credit', 'owner', true),
  ]

  it('builds the expected tree for mixed types and roles', () => {
    const tree = accountPickerGroups(accounts)
    expect(tree.map((g) => [g.key, g.label])).toEqual([
      ['debit', 'Debit'],
      ['credit', 'Credit'],
      ['e_wallet', 'E-wallet'],
      ['cash', 'Cash'],
      ['loan', 'Loan'],
      ['shared', 'Shared'],
    ])
    expect(ids(tree[0])).toEqual([2, 1])
    const shared = tree[5]
    expect(shared.options).toEqual([])
    expect(shared.children?.map((g) => [g.label, ids(g)])).toEqual([
      ['Debit', [7]],
      ['Credit', [8]],
    ])
  })

  it('uses the currency as the hint', () => {
    expect(accountPickerGroups(accounts)[0].options.find((o) => o.id === 1)).toEqual({
      id: 1,
      label: 'Wise',
      hint: 'USD',
      bank: null,
      cardNetwork: null,
      accountType: 'checking',
      detail: 'Checking',
    })
  })

  const banked = (id: number, name: string, account_type: AccountType, bank: Bank | null, card_network: CardNetwork | null = null) => ({
    ...acct(id, name, account_type),
    bank,
    card_network,
  })

  it('carries the bank, a credit card network, the type and the second line', () => {
    const tree = accountPickerGroups([
      banked(1, 'Platinum', 'credit', 'bdo', 'visa'),
      banked(2, 'Platinum', 'credit', 'metrobank', 'mastercard'),
      banked(3, 'Payroll', 'savings', 'bpi', 'visa'),
      banked(4, 'Wallet', 'e_wallet', 'gcash'),
      banked(5, 'Cash on hand', 'cash', 'bdo'),
      banked(6, 'Plain card', 'credit', null),
    ])
    const options = tree.flatMap((g) => g.options)
    const pick = (id: number) => {
      const o = options.find((x) => x.id === id)
      return [o?.bank, o?.cardNetwork, o?.accountType, o?.detail]
    }
    expect(pick(1)).toEqual(['bdo', 'visa', 'credit', 'BDO · Credit card'])
    expect(pick(2)).toEqual(['metrobank', 'mastercard', 'credit', 'Metrobank · Credit card'])
    // Only a credit card has a network; cash never has a bank.
    expect(pick(3)).toEqual(['bpi', null, 'savings', 'BPI · Savings'])
    expect(pick(4)).toEqual(['gcash', null, 'e_wallet', 'GCash · E-wallet'])
    expect(pick(5)).toEqual([null, null, 'cash', 'Cash'])
    expect(pick(6)).toEqual([null, null, 'credit', 'Credit card'])
  })

  it('has no empty groups and no Shared group without shared accounts', () => {
    const tree = accountPickerGroups([acct(1, 'A', 'cash'), acct(2, 'B', 'loan')])
    expect(tree.map((g) => g.label)).toEqual(['Cash', 'Loan'])
    expect(tree.every((g) => g.options.length > 0)).toBe(true)
    expect(accountPickerGroups([])).toEqual([])
  })

  it('sorts by name inside a group, ignoring case', () => {
    const tree = accountPickerGroups([acct(1, 'zeta', 'cash'), acct(2, 'Alpha', 'cash'), acct(3, 'beta', 'cash')])
    expect(tree[0].options.map((o) => o.label)).toEqual(['Alpha', 'beta', 'zeta'])
  })

  it('does not mutate its input', () => {
    const input = [acct(1, 'B', 'cash'), acct(2, 'A', 'cash')]
    accountPickerGroups(input)
    expect(input.map((a) => a.id)).toEqual([1, 2])
  })
})

describe('categoryPickerGroups', () => {
  it('groups by kind in Expense, Income, Transfer order, sorted by name', () => {
    const tree = categoryPickerGroups([
      cat(1, 'Savings', 'transfer'),
      cat(2, 'Salary', 'income'),
      cat(3, 'Rent', 'expense'),
      cat(4, 'Food', 'expense'),
    ])
    expect(tree.map((g) => [g.label, g.options.map((o) => o.label)])).toEqual([
      ['Expense', ['Food', 'Rent']],
      ['Income', ['Salary']],
      ['Transfer', ['Savings']],
    ])
  })

  it('reads a legacy is_expense category without kind', () => {
    const tree = categoryPickerGroups([cat(1, 'Old out', undefined, true), cat(2, 'Old in', undefined, false), cat(3, 'New', 'expense')])
    expect(tree.map((g) => [g.key, ids(g)])).toEqual([
      ['expense', [3, 1]],
      ['income', [2]],
    ])
  })

  it('adds the kind to a same-name pair', () => {
    const all = [cat(1, 'Gifts', 'income'), cat(2, 'Gifts', 'expense'), cat(3, 'Food', 'expense')]
    const labels = categoryPickerGroups(all).flatMap((g) => g.options.map((o) => o.label))
    expect(labels).toEqual(['Food', 'Gifts (expense)', 'Gifts (income)'])
  })

  it('takes labels from `all` when the list is a filtered subset', () => {
    const all = [cat(1, 'Gifts', 'income'), cat(2, 'Gifts', 'expense')]
    const tree = categoryPickerGroups([all[0]], all)
    expect(tree[0].options[0].label).toBe('Gifts (income)')
  })

  it('gives one kind a single group with a null label', () => {
    const tree = categoryPickerGroups([cat(1, 'B', 'expense'), cat(2, 'A', 'expense')])
    expect(tree).toHaveLength(1)
    expect(tree[0].label).toBeNull()
    expect(tree[0].options.map((o) => o.label)).toEqual(['A', 'B'])
  })
})

describe('categoryNamePickerGroups', () => {
  it('lists a name used in two kinds in both groups with the same id', () => {
    const tree = categoryNamePickerGroups([cat(1, 'Gifts', 'income'), cat(2, 'Gifts', 'expense'), cat(3, 'Food', 'expense')])
    expect(tree.map((g) => [g.label, ids(g)])).toEqual([
      ['Expense', ['Food', 'Gifts']],
      ['Income', ['Gifts']],
    ])
    expect(tree[0].options[1]).toEqual({ id: 'Gifts', label: 'Gifts' })
  })

  it('shows a name once per kind and leaves a single kind unheaded', () => {
    const tree = categoryNamePickerGroups([cat(1, 'Food', 'expense'), cat(2, 'Food', 'expense')])
    expect(tree).toHaveLength(1)
    expect(tree[0].label).toBeNull()
    expect(ids(tree[0])).toEqual(['Food'])
  })
})

describe('quickPicks', () => {
  const g = flat(12)

  it('returns null at 8 options and a list at 9', () => {
    expect(FLAT_LIMIT).toBe(8)
    expect(quickPicks(flat(8))).toBeNull()
    expect(quickPicks(flat(9))).not.toBeNull()
    expect(quickPicks(flat(0))).toBeNull()
  })

  it('counts options inside nested groups', () => {
    const nested: PickerGroup[] = [
      { key: 'a', label: 'A', options: flat(5)[0].options },
      { key: 's', label: 'S', options: [], children: [{ key: 's:a', label: 'A', options: [{ id: 100, label: 'x' }, { id: 101, label: 'y' }, { id: 102, label: 'z' }, { id: 103, label: 'w' }] }] },
    ]
    expect(quickPicks(nested)).toEqual([1, 2, 3, 4, 5])
    expect(quickPicks(nested, { selected: [103] })).toEqual([103, 1, 2, 3, 4])
  })

  it('falls back to group order', () => {
    expect(quickPicks(g)).toEqual([1, 2, 3, 4, 5])
  })

  it('puts selected first, then recents in order, then pinned, then group order', () => {
    expect(quickPicks(g, { selected: [9], recentIds: [7, 3], pinnedId: 11 })).toEqual([9, 7, 3, 11, 1])
  })

  it('adds the pinned id after recents', () => {
    expect(quickPicks(g, { recentIds: [4], pinnedId: 10 })).toEqual([4, 10, 1, 2, 3])
  })

  it('de-duplicates', () => {
    expect(quickPicks(g, { selected: [2], recentIds: [2, 3, 3], pinnedId: 3 })).toEqual([2, 3, 1, 4, 5])
  })

  it('drops stale recent ids, a stale pinned id and a stale selected id', () => {
    expect(quickPicks(g, { selected: [99], recentIds: [98, 6], pinnedId: 97 })).toEqual([6, 1, 2, 3, 4])
  })

  it('caps at limit', () => {
    expect(quickPicks(g, { recentIds: [12, 11, 10, 9, 8, 7], limit: 3 })).toEqual([12, 11, 10])
  })

  it('shows every selected id even past the limit', () => {
    expect(quickPicks(g, { selected: [1, 2, 3, 4, 5, 6, 7], recentIds: [12], limit: 5 })).toEqual([1, 2, 3, 4, 5, 6, 7])
  })

  it('matches string ids', () => {
    const named: PickerGroup[] = [{ key: 'k', label: null, options: Array.from({ length: 10 }, (_, i) => ({ id: `n${i}`, label: `n${i}` })) }]
    expect(quickPicks(named, { recentIds: ['n7', 'gone'], limit: 2 })).toEqual(['n7', 'n0'])
  })
})

describe('filterPickerGroups', () => {
  const groups: PickerGroup[] = [
    { key: 'credit', label: 'Credit', options: [{ id: 1, label: 'BPI Visa' }, { id: 2, label: 'Metrobank' }] },
    { key: 'cash', label: 'Cash', options: [{ id: 3, label: 'Café fund' }] },
    {
      key: 'shared',
      label: 'Shared',
      options: [],
      children: [
        { key: 'shared:credit', label: 'Credit', options: [{ id: 4, label: 'Joint BPI' }] },
        { key: 'shared:cash', label: 'Cash', options: [{ id: 5, label: 'Pot' }] },
      ],
    },
  ]

  it('matches bpi case-insensitively and counts across nested groups', () => {
    const r = filterPickerGroups(groups, 'bpi')
    expect(r.count).toBe(2)
    expect(r.groups.map((g) => g.key)).toEqual(['credit', 'shared'])
    expect(r.groups[0].options.map((o) => o.id)).toEqual([1])
    expect(r.groups[1].children?.map((c) => [c.key, ids(c)])).toEqual([['shared:credit', [4]]])
  })

  it('matches the bank display name, ignoring case and accents', () => {
    const banks: PickerGroup[] = [
      {
        key: 'credit',
        label: 'Credit',
        options: [
          { id: 1, label: 'Platinum', bank: 'security_bank' },
          { id: 2, label: 'Platinum', bank: 'metrobank' },
          { id: 3, label: 'Rewards', bank: null },
        ],
      },
    ]
    expect(ids(filterPickerGroups(banks, 'security').groups[0])).toEqual([1])
    expect(ids(filterPickerGroups(banks, 'MÉTRO').groups[0])).toEqual([2])
    // The key is not the name: "security_bank" is "Security Bank".
    expect(filterPickerGroups(banks, 'security_bank').count).toBe(0)
    expect(ids(filterPickerGroups(banks, 'platinum').groups[0])).toEqual([1, 2])
  })

  it('matches cafe against Café and the reverse', () => {
    expect(filterPickerGroups(groups, 'cafe').count).toBe(1)
    const accented: PickerGroup[] = [{ key: 'k', label: null, options: [{ id: 1, label: 'Cafe' }] }]
    expect(filterPickerGroups(accented, 'CAFÉ').count).toBe(1)
  })

  it('returns the groups unchanged for an empty or blank query', () => {
    for (const q of ['', '   ']) {
      const r = filterPickerGroups(groups, q)
      expect(r.groups).toEqual(groups)
      expect(r.count).toBe(5)
    }
  })

  it('drops empty groups and reports zero matches', () => {
    const r = filterPickerGroups(groups, 'zzz')
    expect(r).toEqual({ groups: [], count: 0 })
  })

  it('does not mutate its input', () => {
    const before = JSON.stringify(groups)
    filterPickerGroups(groups, 'bpi')
    expect(JSON.stringify(groups)).toBe(before)
  })
})

describe('recentPicks', () => {
  it('is empty at FLAT_LIMIT options or fewer', () => {
    expect(recentPicks(flat(FLAT_LIMIT), { selected: [1], recentIds: [2], pinnedId: 3 })).toEqual([])
  })

  it('lists selected, recents, then the pin, without the group-order fill', () => {
    expect(recentPicks(flat(12), { selected: [5], recentIds: [9, 5, 2], pinnedId: 7 })).toEqual([5, 9, 2, 7])
    expect(recentPicks(flat(12))).toEqual([])
  })

  it('leaves out a pin that is not an option, and unknown recents', () => {
    expect(recentPicks(flat(12), { recentIds: [40, 3], pinnedId: 99 })).toEqual([3])
  })

  it('caps at the limit but keeps the selected id', () => {
    expect(recentPicks(flat(12), { selected: [12], recentIds: [1, 2, 3, 4, 5, 6], pinnedId: 7 })).toEqual([12, 1, 2, 3, 4])
  })

  // STU-820: a pick-several list's Recent group has every selected id first, in selection order, then recents and the pin.
  it('lists every selected id first for a pick-several list, past the limit', () => {
    expect(recentPicks(flat(12), { selected: [10, 3], recentIds: [5, 3, 1], pinnedId: 7 })).toEqual([10, 3, 5, 1, 7])
    expect(recentPicks(flat(12), { selected: [1, 2, 3, 4, 5, 6], recentIds: [9], pinnedId: 7 })).toEqual([1, 2, 3, 4, 5, 6])
  })
})

describe('pickerOptionNames', () => {
  const card = (id: number, bank: Bank | null, currency = 'PHP') =>
    ({ id, label: 'Platinum', hint: currency, bank, accountType: 'credit' as const })

  it('names an account by its name, bank, type and currency', () => {
    const names = pickerOptionNames([{ key: 'credit', label: 'Credit', options: [card(1, 'bdo'), card(2, 'metrobank')] }])
    expect(names.get(1)).toEqual({ name: 'Platinum, BDO, credit card, PHP', ordinal: null })
    expect(names.get(2)).toEqual({ name: 'Platinum, Metrobank, credit card, PHP', ordinal: null })
  })

  it('leaves out what an option does not have', () => {
    const names = pickerOptionNames([{ key: 'k', label: null, options: [card(1, null), { id: 2, label: 'Account 2' }] }])
    expect(names.get(1)?.name).toBe('Platinum, credit card, PHP')
    expect(names.get(2)?.name).toBe('Account 2')
  })

  it('gives options that still share a name ordinals by id order, across groups', () => {
    const names = pickerOptionNames([
      { key: 'credit', label: 'Credit', options: [card(9, 'bdo'), card(4, 'bdo'), card(5, 'bdo', 'USD')] },
      { key: 'shared', label: 'Shared', options: [], children: [{ key: 'shared:credit', label: 'Credit', options: [card(7, 'bdo')] }] },
    ])
    expect(names.get(4)).toEqual({ name: 'Platinum, BDO, credit card, PHP (1)', ordinal: 1 })
    expect(names.get(7)).toEqual({ name: 'Platinum, BDO, credit card, PHP (2)', ordinal: 2 })
    expect(names.get(9)).toEqual({ name: 'Platinum, BDO, credit card, PHP (3)', ordinal: 3 })
    expect(names.get(5)).toEqual({ name: 'Platinum, BDO, credit card, USD', ordinal: null })
  })

  it('counts an option listed twice once', () => {
    const names = pickerOptionNames([
      { key: 'recent', label: 'Recent', options: [card(1, 'bdo')] },
      { key: 'credit', label: 'Credit', options: [card(1, 'bdo'), card(2, 'bpi')] },
    ])
    expect(names.get(1)).toEqual({ name: 'Platinum, BDO, credit card, PHP', ordinal: null })
  })
})

describe('pushRecent', () => {
  it('puts the id first', () => {
    expect(pushRecent([1, 2, 3], 9)).toEqual([9, 1, 2, 3])
  })

  it('moves an existing id to the front without a duplicate', () => {
    expect(pushRecent([1, 2, 3], 3)).toEqual([3, 1, 2])
  })

  it('removes repeated ids that are not the new one', () => {
    expect(pushRecent([1, 1, 2], 3)).toEqual([3, 1, 2])
    expect(pushRecent([2, 1, 2, 1, 3], 1)).toEqual([1, 2, 3])
  })

  it('caps at 8 by default and at max when given', () => {
    const full = [1, 2, 3, 4, 5, 6, 7, 8]
    expect(pushRecent(full, 9)).toEqual([9, 1, 2, 3, 4, 5, 6, 7])
    expect(pushRecent(full, 9, 3)).toEqual([9, 1, 2])
  })

  it('does not mutate its input', () => {
    const list = [1, 2]
    pushRecent(list, 3)
    expect(list).toEqual([1, 2])
  })
})

describe('stepPickerRow', () => {
  it('moves from the search box to the first row and down to the last', () => {
    expect(stepPickerRow(-1, 'ArrowDown', 3)).toBe(0)
    expect(stepPickerRow(0, 'ArrowDown', 3)).toBe(1)
    expect(stepPickerRow(2, 'ArrowDown', 3)).toBe(2)
  })

  it('moves up between rows and from the first row back to the search box', () => {
    expect(stepPickerRow(2, 'ArrowUp', 3)).toBe(1)
    expect(stepPickerRow(0, 'ArrowUp', 3)).toBe(-1)
    expect(stepPickerRow(-1, 'ArrowUp', 3)).toBe(-1)
  })

  it('stays on the search box with no rows', () => {
    expect(stepPickerRow(-1, 'ArrowDown', 0)).toBe(-1)
    expect(stepPickerRow(0, 'ArrowUp', 0)).toBe(-1)
  })

  it('clamps an index past the rows', () => {
    expect(stepPickerRow(7, 'ArrowUp', 3)).toBe(2)
    expect(stepPickerRow(7, 'ArrowDown', 3)).toBe(2)
  })
})
