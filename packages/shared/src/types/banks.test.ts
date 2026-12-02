import { describe, it, expect } from 'vitest'
import { BANKS } from '../index'

// STU-814, banks_match_display_catalog: the catalog is the 18 bank keys the API accepts
// (`ck_accounts_bank`), each once, with its display name, in display order.
describe('BANKS', () => {
  it('banks_match_display_catalog', () => {
    expect(BANKS).toEqual([
      { key: 'bdo', name: 'BDO' },
      { key: 'bpi', name: 'BPI' },
      { key: 'metrobank', name: 'Metrobank' },
      { key: 'unionbank', name: 'UnionBank' },
      { key: 'security_bank', name: 'Security Bank' },
      { key: 'rcbc', name: 'RCBC' },
      { key: 'landbank', name: 'Landbank' },
      { key: 'pnb', name: 'PNB' },
      { key: 'chinabank', name: 'China Bank' },
      { key: 'eastwest', name: 'EastWest' },
      { key: 'aub', name: 'AUB' },
      { key: 'gotyme', name: 'GoTyme' },
      { key: 'gcash', name: 'GCash' },
      { key: 'maya', name: 'Maya' },
      { key: 'hsbc', name: 'HSBC' },
      { key: 'cimb', name: 'CIMB' },
      { key: 'tonik', name: 'Tonik' },
      { key: 'maribank', name: 'MariBank' },
    ])
    expect(new Set(BANKS.map((bank) => bank.key)).size).toBe(18)
  })
})
