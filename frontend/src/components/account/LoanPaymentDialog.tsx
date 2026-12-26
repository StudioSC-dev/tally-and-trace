import { useId, useState } from 'react'
import type { FormEvent, MouseEvent } from 'react'
import { accountPickerGroups, RECORD_DATE_MIN, recordDateError, recordDateMax } from '@tally-trace/shared'
import type { LoanSchedule } from '@tally-trace/shared'
import { useSaving } from '../../hooks/useSaving'
import { useRecordLoanPaymentMutation, useRecordLoanPrepaymentMutation } from '../../store/api'
import type { Account } from '../../store/api'
import { formatCurrency } from '../../utils/currency'
import type { CurrencyCode } from '../../utils/currency'
import { AccountSelect } from '../AccountSelect'
import { Button } from '../Button'
import { Dialog } from '../Dialog'
import { DialogHead } from '../DialogHead'
import { useUnsaved } from '../unsaved'

export type LoanPaymentKind = 'payment' | 'prepayment'

const todayInput = (): string => {
  const now = new Date()
  const month = String(now.getMonth() + 1).padStart(2, '0')
  const day = String(now.getDate()).padStart(2, '0')
  return `${now.getFullYear()}-${month}-${day}`
}

const errorMessage = (error: unknown): string => {
  const detail = (error as { data?: { detail?: unknown } } | undefined)?.data?.detail
  return typeof detail === 'string' ? detail : 'Could not save the payment. Try again.'
}

const optionalNumber = (value: string): number | undefined => (value.trim() === '' ? undefined : Number(value))

interface Props {
  account: Account
  kind: LoanPaymentKind
  /** How the next payment splits, for those who are told the loan's terms. */
  proposed: LoanSchedule['proposed_split']
  /** The accounts it can be paid from. */
  fundingAccounts: Account[]
  onClose: () => void
}

/**
 * Record payment (its principal and interest are optional, over the proposed split) or Extra principal on a loan. It
 * closes once it is saved; a refusal keeps what was typed.
 */
export function LoanPaymentDialog({ account, kind, proposed, fundingAccounts, onClose }: Props) {
  const id = useId()
  const [recordPayment] = useRecordLoanPaymentMutation()
  const [recordPrepayment] = useRecordLoanPrepaymentMutation()
  const { saving, save, isSaving } = useSaving()
  const [error, setError] = useState<string | null>(null)
  // The From account's own message: a native bubble can't attach to the dropdown's button, so an empty field stops the save here.
  const [fromError, setFromError] = useState<string | null>(null)
  const [form, setForm] = useState({
    amount: '',
    principal: '',
    interest: '',
    from_account_id: account.payment_account_id ?? undefined,
    date: todayInput(),
    is_posted: true,
  })
  const held = useUnsaved({ values: form, onClose, safe: saving })
  const currency = account.currency as CurrencyCode
  const isPayment = kind === 'payment'
  // The payer as the dropdown offers it: one that can't pay this loan counts as none.
  const fromAccountId = fundingAccounts.some((a) => a.id === form.from_account_id) ? form.from_account_id : undefined

  const send = (from_account_id: number) => {
    const common = { from_account_id, transaction_date: form.date ? `${form.date}T00:00:00` : undefined, is_posted: form.is_posted }
    return isPayment
      ? recordPayment({
          id: account.id,
          data: { ...common, amount: optionalNumber(form.amount), principal: optionalNumber(form.principal), interest: optionalNumber(form.interest) },
        }).unwrap()
      : recordPrepayment({ id: account.id, data: { ...common, amount: Number(form.amount) } }).unwrap()
  }

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (isSaving()) return
    setError(null)
    if (fromAccountId === undefined) {
      setFromError('Choose an account')
      event.currentTarget.querySelector<HTMLElement>('[data-field="from_account_id"]')?.focus()
      return
    }
    setFromError(null)
    const dateError = recordDateError(form.date)
    if (dateError) {
      setError(dateError)
      return
    }
    void save(async () => {
      try {
        await send(fromAccountId)
        onClose()
      } catch (caught) {
        setError(errorMessage(caught))
      }
    })
  }

  // A native required select above the date was flagged first; the dropdown has no native constraint, so its check runs
  // on the Save press, before the browser's. Only a field above it that fails its own check still goes first. It hears the
  // click itself (`onClickCapture`): with Enter, React Aria calls `onClick` after the browser's check.
  const checkFromFirst = (event: MouseEvent) => {
    if (fromAccountId !== undefined) return
    const formEl = event.currentTarget.closest('form')
    const from = formEl?.querySelector<HTMLElement>('[data-field="from_account_id"]')
    if (!formEl || !from) return
    const earlierInvalid = Array.from(formEl.elements).some(
      (el) =>
        (el instanceof HTMLInputElement || el instanceof HTMLSelectElement || el instanceof HTMLTextAreaElement) &&
        el.willValidate &&
        !el.validity.valid &&
        (el.compareDocumentPosition(from) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0,
    )
    if (earlierInvalid) return
    event.preventDefault()
    setError(null)
    setFromError('Choose an account')
    from.focus()
  }

  const amountField = (field: 'amount' | 'principal' | 'interest', label: string, placeholder: string, required = false) => (
    <div>
      <label className="label" htmlFor={`${id}-${field}`}>{label}</label>
      <input
        id={`${id}-${field}`}
        type="number"
        step="0.01"
        min="0"
        value={form[field]}
        onChange={(event) => setForm({ ...form, [field]: event.target.value })}
        className="input-field focus-ring"
        placeholder={placeholder}
        required={required}
        data-testid={`loan-payment-${field}`}
      />
    </div>
  )

  return (
    <Dialog values={held} busy={saving} aria-labelledby={`${id}-title`} data-testid="loan-payment-dialog">
      <DialogHead onClose={held.close} closeDisabled={saving}>
        <h2 id={`${id}-title`} className="text-xl font-semibold text-ink">{isPayment ? 'Record payment' : 'Extra principal'}</h2>
      </DialogHead>
      <form onSubmit={submit} className="space-y-4">
        {amountField(
          'amount',
          isPayment ? 'Total amount (optional)' : 'Amount',
          isPayment && account.loan_payment_amount != null ? String(account.loan_payment_amount) : '0.00',
          !isPayment,
        )}
        {isPayment && (
          <>
            <div className="grid grid-cols-2 gap-3">
              {amountField('principal', 'Principal (optional)', proposed ? String(proposed.principal) : '0.00')}
              {amountField('interest', 'Interest (optional)', proposed ? String(proposed.interest) : '0.00')}
            </div>
            <p className="text-xs text-muted">
              Leave principal and interest empty to use the proposed split
              {proposed ? ` (${formatCurrency(proposed.principal, currency)} principal, ${formatCurrency(proposed.interest, currency)} interest)` : ''}
              . Use the bank&apos;s figures if you have them.
            </p>
          </>
        )}
        <div>
          <label className="label" id={`${id}-from-label`}>From account</label>
          <AccountSelect
            groups={accountPickerGroups(fundingAccounts)}
            value={fromAccountId}
            onChange={(value) => {
              setForm({ ...form, from_account_id: value === undefined ? undefined : Number(value) })
              setFromError(null)
            }}
            label="From account"
            labelledBy={`${id}-from-label`}
            dataField="from_account_id"
            describedBy={fromError ? `${id}-from-error` : undefined}
            invalid={fromError !== null}
            leading={{ label: 'Select account' }}
          />
          {fromError && (
            <p id={`${id}-from-error`} className="mt-1 text-xs text-danger" role="alert" data-testid="field-error-from_account_id">{fromError}</p>
          )}
        </div>
        <div>
          <label className="label" htmlFor={`${id}-date`}>Date</label>
          <input
            id={`${id}-date`}
            type="date"
            value={form.date}
            onChange={(event) => {
              setForm({ ...form, date: event.target.value })
              setError(null)
            }}
            min={RECORD_DATE_MIN}
            max={recordDateMax()}
            className="input-field focus-ring"
            data-testid="loan-payment-date"
            required
          />
        </div>
        <label className="tap-target inline-flex cursor-pointer items-center gap-2 text-sm text-body">
          <input
            type="checkbox"
            className="border-line text-ink"
            checked={form.is_posted}
            onChange={(event) => setForm({ ...form, is_posted: event.target.checked })}
          />
          <span>Posted (moves the balances now; otherwise it is not posted yet)</span>
        </label>
        {error && <p className="text-sm text-danger" role="alert" data-testid="loan-payment-error">{error}</p>}
        <div className="flex gap-3">
          <Button variant="primary" type="submit" pending={saving} className="flex-1" onClickCapture={checkFromFirst} data-testid="loan-payment-save">
            Save
          </Button>
          <Button variant="quiet" onClick={held.close} disabled={saving} className="flex-1">Cancel</Button>
        </div>
      </form>
    </Dialog>
  )
}
