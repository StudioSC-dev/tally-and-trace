import { describe, expect, it } from 'vitest'
import type { PickerGroup } from './pickerOptions'
import { groupCheckState, groupOptionIds, sameIds, setIdsChecked } from './pickerSelection'

const group: PickerGroup = {
  key: 'shared',
  label: 'Shared',
  options: [{ id: 1, label: 'A' }],
  children: [
    { key: 'shared:debit', label: 'Debit', options: [{ id: 2, label: 'B' }, { id: 3, label: 'C' }] },
    { key: 'shared:credit', label: 'Credit', options: [{ id: 4, label: 'D' }, { id: 2, label: 'B' }] },
  ],
}

describe('groupOptionIds', () => {
  it('lists a group and its nested groups in list order, each id once', () => {
    expect(groupOptionIds(group)).toEqual([1, 2, 3, 4])
    expect(groupOptionIds({ key: 'empty', label: 'Empty', options: [] })).toEqual([])
  })
})

describe('groupCheckState', () => {
  it('is all, some or none of the ids selected', () => {
    expect(groupCheckState([1, 2], [2, 9, 1])).toBe('all')
    expect(groupCheckState([1, 2], [2])).toBe('some')
    expect(groupCheckState([1, 2], [9])).toBe('none')
  })

  it('is none for a group with no ids', () => {
    expect(groupCheckState([], [1])).toBe('none')
  })
})

describe('setIdsChecked', () => {
  it('ticking keeps the selection order and adds the missing ids after it, in order', () => {
    expect(setIdsChecked([7, 2], [1, 2, 3], true)).toEqual([7, 2, 1, 3])
    expect(setIdsChecked([], [3, 1, 3], true)).toEqual([3, 1])
  })

  it('clearing removes only those ids and keeps the rest in order', () => {
    expect(setIdsChecked([7, 2, 1, 9], [1, 2, 3], false)).toEqual([7, 9])
  })

  it('never changes the input', () => {
    const selected = [7, 2]
    setIdsChecked(selected, [1], true)
    setIdsChecked(selected, [7], false)
    expect(selected).toEqual([7, 2])
  })
})

describe('sameIds', () => {
  it('is true for the same ids in the same order only', () => {
    expect(sameIds([1, 2], [1, 2])).toBe(true)
    expect(sameIds([1, 2], [2, 1])).toBe(false)
    expect(sameIds([1], [1, 2])).toBe(false)
    expect(sameIds([], [])).toBe(true)
  })
})
