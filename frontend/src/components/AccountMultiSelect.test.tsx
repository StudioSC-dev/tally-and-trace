// The account filter's closed trigger (STU-820), rendered to static markup: the frontend has no DOM test environment,
// and the closed trigger is all a first render draws (no effect runs, nothing is open).
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import type { PickerGroup } from '@tally-trace/shared'
import { AccountMultiSelect } from './AccountMultiSelect'
import * as GroupedPicker from './GroupedPicker'

beforeAll(() => {
  // No matchMedia: the layout reads as desktop. The closed list portals nowhere, but its target is read.
  vi.stubGlobal('window', {})
  vi.stubGlobal('document', { body: null })
})

const groups: PickerGroup[] = [
  {
    key: 'debit',
    label: 'Debit',
    options: [
      { id: 1, label: 'Payroll', accountType: 'checking', bank: null },
      { id: 2, label: 'Peso savings', accountType: 'savings', bank: 'unionbank' },
      { id: 3, label: 'Dollar reserve', accountType: 'savings', bank: 'bpi' },
    ],
  },
  { key: 'e_wallet', label: 'E-wallet', options: [{ id: 4, label: 'Maya', accountType: 'e_wallet', bank: 'maya' }] },
  { key: 'cash', label: 'Cash', options: [{ id: 5, label: 'Cash on hand', accountType: 'cash', bank: null }] },
]

const render = (value: number[], emptyText = 'All accounts'): string =>
  renderToStaticMarkup(
    <AccountMultiSelect groups={groups} value={value} onChange={() => undefined} label="Accounts" labelledBy="heading" emptyText={emptyText} dataField="filter_accounts" />,
  )

const logoIds = (html: string): string[] => {
  const strip = /data-account-multi-logos="">(.*?)<\/span><span id=/.exec(html)?.[1] ?? ''
  return [...strip.matchAll(/data-account-id="(\d+)"/g)].map((m) => m[1])
}

describe('the account filter trigger (AC5)', () => {
  it('shows the empty text and no logos with nothing selected', () => {
    const html = render([])
    expect(html).toContain('data-account-multi-value="">All accounts<')
    expect(html).not.toContain('data-account-multi-logos')
  })

  it("shows the caller's own empty text", () => {
    expect(render([], 'Choose at least one account')).toContain('>Choose at least one account<')
  })

  it('stacks the logos of the first three selected accounts that have one, in the order picked, and counts them all', () => {
    // Payroll has no bank, so no logo; the cash account shows the cash mark.
    const html = render([1, 4, 5, 2, 3])
    expect(logoIds(html)).toEqual(['4', '5', '2'])
    expect(html).toContain('data-account-multi-value="">5 accounts<')
  })

  it('says one account in the singular', () => {
    expect(render([2])).toContain('data-account-multi-value="">1 account<')
  })
})

describe('the chip account picker is gone (AC9)', () => {
  it('GroupedPicker exports the category picker and no account picker', () => {
    expect(Object.keys(GroupedPicker)).not.toContain('AccountPicker')
    expect(typeof GroupedPicker.CategoryPicker).toBe('function')
  })
})
