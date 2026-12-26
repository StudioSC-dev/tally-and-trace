// The entry form's one amount box stands for two fields (STU-996): `amount`, in the account's currency, with Posted on,
// and `projected_amount`, in a currency of its own, with it off. The number in the box is always held in the field it
// stands for, so what is saved is what is on the screen.

/** The two amounts, and which of them the box is. */
export interface EntryAmounts {
  is_posted: boolean
  amount?: number
  projected_amount?: number
}

export type AmountField = 'amount' | 'projected_amount'

/** The field the box is. */
export const amountField = (posted: boolean): AmountField => (posted ? 'amount' : 'projected_amount')

/**
 * Both amounts once Posted is `posted`. In one currency the number in the box stays, in place of any the other field
 * had. Between two, each field keeps its own, so the box shows what the other one had, or nothing.
 */
export function amountsOncePosted(was: EntryAmounts, posted: boolean, sameCurrency: boolean): EntryAmounts {
  if (posted === was.is_posted) return { is_posted: was.is_posted, amount: was.amount, projected_amount: was.projected_amount }
  const shown = was[amountField(was.is_posted)]
  return sameCurrency
    ? { is_posted: posted, amount: shown, projected_amount: shown }
    : { is_posted: posted, amount: was.amount, projected_amount: was.projected_amount }
}

interface AccountChange {
  /** The currency of the account the form had, and of the one it has now. */
  from: string
  to: string
  /** Whether the planned amount's currency is still the account's: a new entry's, until another is picked by hand. */
  follows: boolean
}

/**
 * The amounts and the planned amount's currency once the account is another. The number in the box stays, in the new
 * currency. One out of sight that was in the old account's currency goes: it would come back meaning something else.
 */
export function amountsOnAccount<C extends string>(was: EntryAmounts & { projected_currency?: C }, { from, to, follows }: AccountChange): Pick<EntryAmounts, AmountField> & { projected_currency?: C } {
  const other = from !== to
  return {
    amount: other && !was.is_posted ? undefined : was.amount,
    projected_amount: other && was.is_posted && follows ? undefined : was.projected_amount,
    projected_currency: follows ? (to as C) : was.projected_currency,
  }
}

/** What a new posted entry was planned at: an amount typed in another currency than the account's, or none. */
export const plannedAbroad = (planned: number | undefined, currency: string | undefined, accountCurrency: string): number | undefined =>
  planned !== undefined && planned > 0 && currency !== undefined && currency !== accountCurrency ? planned : undefined
