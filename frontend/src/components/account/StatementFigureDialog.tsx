import { useId, useState } from 'react'
import type { FormEvent } from 'react'
import { useSaving } from '../../hooks/useSaving'
import { useSetStatementDueMutation, useSetStatementMinimumMutation } from '../../store/api'
import { apiErrorMessage } from '../../utils/apiError'
import { dayText } from '../../utils/calendarDay'
import type { CurrencyCode } from '../../utils/currency'
import { Button } from '../Button'
import { Dialog } from '../Dialog'
import { DialogHead } from '../DialogHead'
import { useUnsaved } from '../unsaved'

/** What is being entered from the printed statement. */
export type StatementFigure = { kind: 'due'; close: string; due: string } | { kind: 'minimum'; close: string }

interface Props {
  accountId: number
  currency: CurrencyCode
  today: string
  figure: StatementFigure
  onClose: () => void
}

/** The due date or the minimum printed on one statement. It closes once it is saved; a refusal keeps what was typed. */
export function StatementFigureDialog({ accountId, currency, today, figure, onClose }: Props) {
  const titleId = useId()
  const inputId = useId()
  const isDue = figure.kind === 'due'
  const [value, setValue] = useState(isDue ? figure.due : '')
  const [error, setError] = useState<string | null>(null)
  const [setDue] = useSetStatementDueMutation()
  const [setMinimum] = useSetStatementMinimumMutation()
  const { saving, save, isSaving } = useSaving()
  const held = useUnsaved({ values: value, onClose, safe: saving })

  const send = async () => {
    if (isDue) {
      await setDue({ accountId, closeDate: figure.close, data: { due_date: value } }).unwrap()
      return
    }
    await setMinimum({ accountId, closeDate: figure.close, data: { amount: Math.round(Number(value) * 100) / 100 } }).unwrap()
  }
  const problem = (): string | null => {
    if (isDue) return /^\d{4}-\d{2}-\d{2}$/.test(value) ? null : 'Enter the due date shown on this statement'
    const amount = Number(value)
    return value.trim() === '' || !Number.isFinite(amount) || amount < 0 ? `Enter the minimum in ${currency}` : null
  }
  const submit = (event: FormEvent) => {
    event.preventDefault()
    if (isSaving()) return
    const wrong = problem()
    setError(wrong)
    if (wrong) return
    void save(async () => {
      try {
        await send()
        onClose()
      } catch (caught) {
        setError(apiErrorMessage(caught) || `Could not save the ${isDue ? 'due date' : 'minimum'}. Please try again.`)
      }
    })
  }

  return (
    <Dialog values={held} busy={saving} aria-labelledby={titleId} data-testid={`card-${figure.kind}-dialog`}>
      <DialogHead onClose={held.close} closeDisabled={saving} passedOver>
        <h2 id={titleId} className="text-xl font-semibold text-ink">{isDue ? 'Enter the due date' : 'Enter the minimum'}</h2>
        <p className="text-sm text-muted">Statement closing {dayText(figure.close, today)}</p>
      </DialogHead>
      <form onSubmit={submit} noValidate className="space-y-4">
        <div>
          <label className="label" htmlFor={inputId}>{isDue ? 'Due date on this statement' : `Minimum amount due (${currency})`}</label>
          <input
            id={inputId}
            {...(isDue ? { type: 'date', min: figure.close } : { type: 'number', step: '0.01', min: '0', placeholder: '0.00' })}
            value={value}
            onChange={(event) => {
              setValue(event.target.value)
              setError(null)
            }}
            className="input-field focus-ring"
            data-testid={`card-${figure.kind}-input`}
          />
        </div>
        {error && <p className="text-sm text-danger" role="alert" data-testid={`card-${figure.kind}-error`}>{error}</p>}
        <div className="flex justify-end gap-3">
          <Button variant="quiet" onClick={held.close} disabled={saving}>Cancel</Button>
          <Button variant="primary" type="submit" pending={saving} data-testid={`card-${figure.kind}-save`}>Save</Button>
        </div>
      </form>
    </Dialog>
  )
}
