import { describe, expect, it } from 'vitest'
import { balanceWords } from './accountBalance'

describe('balanceWords', () => {
  it.each(['credit', 'loan'] as const)('says what is owed on a %s without a minus sign', (account_type) => {
    const words = (balance: number) => balanceWords({ account_type, balance, currency: 'PHP' })
    expect(words(-6261.75)).toEqual({ label: 'Owed', text: '₱6,261.75', negative: false })
    expect(words(0)).toEqual({ label: 'Owed', text: '₱0.00', negative: false })
    expect(words(500)).toEqual({ label: 'Paid ahead', text: '₱500.00', negative: false })
    // Too little to be written.
    expect(words(0.004)).toEqual({ label: 'Owed', text: '₱0.00', negative: false })
  })

  it.each(['checking', 'savings', 'e_wallet', 'cash'] as const)('keeps the sign on %s, and only below zero is negative', (account_type) => {
    const words = (balance: number) => balanceWords({ account_type, balance, currency: 'PHP' })
    expect(words(-12.5)).toEqual({ label: 'Balance', text: '−₱12.50', negative: true })
    expect(words(0)).toEqual({ label: 'Balance', text: '₱0.00', negative: false })
    expect(words(38250)).toEqual({ label: 'Balance', text: '₱38,250.00', negative: false })
  })
})
