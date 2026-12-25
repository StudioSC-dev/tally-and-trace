import { useId } from 'react'
import type { KeyboardEvent, SyntheticEvent } from 'react'
import type { Transaction } from '../../store/api'
import { fieldErrorProps, formatCadenceLabel, formatEntryDate, isSharedFull, localToday, RECORD_DATE_MIN, recordDateMax, withoutError } from '@tally-trace/shared'
import { formatCurrency, getCurrencySymbol } from '../../utils/currency'
import type { CurrencyCode } from '../../utils/currency'
import { useAuth } from '../../contexts/AuthContext'
import { AccountSelect } from '../AccountSelect'
import { Button } from '../Button'
import { Dialog } from '../Dialog'
import { CategoryPicker } from '../GroupedPicker'
import { Icon } from '../Icon'
import { SegmentedControl } from '../SegmentedControl'
import { TagPicker } from '../TagPicker'
import { showEntryForm } from '../entryFormMoves'
import { DescriptionAutofillInput } from './DescriptionAutofillInput'
import { InstallmentSection, InstallmentFieldError } from './InstallmentSection'
import { tagIdsOf } from '../../utils/tags'
import { installmentErrorProps } from './installmentField'
import { RepeatSection } from './RepeatSection'
import { REPEAT_EDIT_UNAVAILABLE, REPEAT_UNAVAILABLE, TRANSACTION_TYPE_LABELS, fieldErrorId } from './useTransactionDialogs'
import type { SaveButton } from './useEntrySave'
import type { TransactionDialogs, TransactionField } from './useTransactionDialogs'

const transactionTypeOptions: { value: Transaction['transaction_type']; label: string }[] = [
  { value: 'credit', label: 'Income' },
  { value: 'debit', label: 'Expense' },
  { value: 'transfer', label: 'Transfer' },
]

function FieldErrorText({ field, message }: { field: TransactionField; message: string | undefined }) {
  if (!message) return null
  return (
    <p id={fieldErrorId(field)} className="mt-1 text-xs text-danger" role="alert" data-testid={`field-error-${field}`}>
      {message}
    </p>
  )
}

/**
 * The Add/Edit transaction form `dialogs` has open (`handleEdit` for a row, `openNew` for Add).
 * Its save is queued in the save outbox, and useEntrySave says when the form closes, or clears for the next entry.
 * Renders nothing while it is closed.
 */
export function TransactionFormModal({ dialogs, returnFocus }: {
  dialogs: TransactionDialogs
  /** As `Dialog`'s. */
  returnFocus?: () => HTMLElement | null | undefined
}) {
  const { user } = useAuth()
  const titleId = useId()
  const {
    closeForm: close,
    editingTransaction,
    postedTouched,
    setPostedTouched,
    postingDateTouched,
    setPostingDateTouched,
    dateErrors,
    setDateErrors,
    transactionDateInput,
    postingDateInput,
    fieldErrors,
    setFieldErrors,
    formError,
    repeatErrors,
    repeatError,
    repeatUnavailable,
    installment,
    installmentErrors,
    installmentError,
    entrySave,
    notice,
    submitterRef,
    deferRefreshing,
    transactionForm,
    formData,
    setFormData,
    markChanged,
    autofillResetKey,
    currencyOptions,
    writableAccountGroups,
    formValues,
    transferDestinationOptions,
    transferDestinationGroups,
    matchingBudgetEntries,
    selectedBudgetEntry,
    visibleCategories,
    editFormHint,
    repeatBlockedReason,
    offerRepeat,
    repeatActive,
    repeatSchedule,
    repeatState,
    repeatPreview,
    repeatSettlement,
    changeRepeat,
    offerInstallment,
    installmentActive,
    firstCharge,
    installmentDeferral,
    installmentPreview,
    changeInstallment,
    toggleInstallment,
    toggleRepeat,
    destinationTransferFee,
    transferIntoLoan,
    contextHint,
    crossCurrencyTransfer,
    destinationCurrency,
    formCurrencySymbol,
    projectedCurrencySymbol,
    handleAccountSelect,
    applyAutofill,
    handleTypeChange,
    setPostedState,
    handleInvalidCapture,
    handleSubmit,
    handleBudgetEntrySelect,
    recentAccounts,
    recentCategories,
  } = dialogs
  if (!dialogs.isCreateModalOpen) return null
  // What each button says of the save under way: the one pressed says it, and is pending unless it takes a press again.
  const saying = (button: SaveButton) => {
    const step = entrySave?.button === button ? entrySave.step : undefined
    return { pending: step === 'saving' || (step === 'saved' && !entrySave?.stays), saved: step === 'saved' }
  }
  const unanswered = entrySave?.step === 'unanswered'
  // A list or a switch that could only be opened for nothing stays shut. A text field keeps its focus and its Enter.
  const refuse = (event: SyntheticEvent) => {
    if (!entrySave?.locked || !(event.target as Element).closest('button, select, label, input[type="checkbox"], [role="button"]')) return
    if (event.type === 'keydown' && ['Tab', 'Escape'].includes((event as KeyboardEvent).key)) return
    event.preventDefault()
    event.stopPropagation()
  }
  return (
    <Dialog onClose={close} returnFocus={returnFocus} moves={showEntryForm} values={formValues} aria-labelledby={titleId} width="max-w-xl" className="dialog-pad">
        <div className="flex items-start justify-between mb-4">
          <div>
            <h2 id={titleId} className="text-xl font-semibold text-ink">
          {editingTransaction ? 'Edit transaction' : 'Add transaction'}
        </h2>
            <p className="text-sm text-muted mt-1">
              {formData.transaction_type === 'transfer'
                ? 'Move funds between your accounts and optionally include fees.'
                : 'Log income, expenses, and projections to keep budgets on track.'}
            </p>
          </div>
          <button
            onClick={close}
            className="tap-target text-muted hover:text-body transition-colors duration-200"
            aria-label="Close transaction modal"
          >
            <Icon name="close" />
          </button>
        </div>

        <form ref={transactionForm} onSubmit={handleSubmit} onInvalidCapture={handleInvalidCapture} noValidate={unanswered || entrySave?.step === 'saving'} className="space-y-5">
          <fieldset className="space-y-5 min-w-0" onPointerDownCapture={refuse} onMouseDownCapture={refuse} onClickCapture={refuse} onKeyDownCapture={refuse}>
          <div>
            <label className="label">Description</label>
            <DescriptionAutofillInput
              value={formData.description}
              onValueChange={(description) => {
                setFormData((prev) => ({ ...prev, description }))
                setFieldErrors((prev) => withoutError(prev, 'description'))
              }}
              enabled={!editingTransaction}
              onAutofill={applyAutofill}
              resetKey={autofillResetKey}
              className="input-field focus-ring"
              placeholder="Add notes about this transaction"
              data-field="description"
              {...fieldErrorProps(fieldErrors, 'description', fieldErrorId('description'))}
              required
            />
            <FieldErrorText field="description" message={fieldErrors.description} />
          </div>
          <div>
            <label className="label" id="transaction-account-label">
              {formData.transaction_type === 'transfer' ? 'From account' : 'Account'}
            </label>
            <AccountSelect
              groups={writableAccountGroups}
              value={formData.account_id || undefined}
              onChange={(id) => {
                if (typeof id !== 'number') return
                markChanged('account_id', ...(formData.transaction_type === 'transfer' ? ['transfer_from_account_id' as const] : []))
                handleAccountSelect(id)
              }}
              recentIds={recentAccounts.recentIds}
              pinnedId={user?.main_account_id ?? undefined}
              dataField="account_id"
              label={formData.transaction_type === 'transfer' ? 'From account' : 'Account'}
              labelledBy="transaction-account-label"
              describedBy={fieldErrorProps(fieldErrors, 'account_id', fieldErrorId('account_id'))['aria-describedby']}
              invalid={Boolean(fieldErrors.account_id)}
            />
            <FieldErrorText field="account_id" message={fieldErrors.account_id} />
            <p className="mt-2 text-xs text-muted">
              {formData.transaction_type === 'transfer'
                ? 'Funds will move out of this account.'
                : 'This is the account where the transaction will be recorded.'}
            </p>
            {formData.account_id !== 0 && (
              <p className="mt-1 text-xs text-muted">
                Recording in {formData.currency} ({formCurrencySymbol})
              </p>
            )}
          </div>

          {formData.transaction_type === 'transfer' && (
          <div>
              <label className="label" id="transaction-destination-label">Destination account</label>
              <AccountSelect
                deselectable
                groups={transferDestinationGroups}
                value={formData.transfer_to_account_id}
                onChange={(id) => {
                  const account = transferDestinationOptions.find((a) => a.id === id)
                  markChanged('transfer_to_account_id')
                  setFieldErrors((prev) => withoutError(prev, 'transfer_to_account_id'))
                  setFormData((prev) => ({
                    ...prev,
                    transfer_to_account_id: account ? account.id : undefined,
                    transfer_fee: account
                      ? destinationTransferFee(account, prev.transfer_fee)
                      : prev.transfer_fee,
                  }))
                }}
                recentIds={recentAccounts.recentIds}
                pinnedId={user?.main_account_id ?? undefined}
                dataField="transfer_to_account_id"
                label="Destination account"
                labelledBy="transaction-destination-label"
                describedBy={fieldErrorProps(fieldErrors, 'transfer_to_account_id', fieldErrorId('transfer_to_account_id'))['aria-describedby']}
                invalid={Boolean(fieldErrors.transfer_to_account_id)}
                emptyText="Select a different source account to see destinations."
              />
              <FieldErrorText field="transfer_to_account_id" message={fieldErrors.transfer_to_account_id} />
            </div>
          )}

          {editingTransaction && isSharedFull(editingTransaction) ? (
            <div>
              <label className="label">Category</label>
              <p className="text-sm text-body" data-testid="shared-category">
                {editingTransaction.category_name || 'Uncategorized'}
              </p>
              <p className="mt-1 text-xs text-muted">
                The category belongs to {editingTransaction.created_by ?? 'the person who recorded this'} and
                can&apos;t be changed here.
              </p>
            </div>
          ) : (
          <div>
            <label className="label" id="transaction-category-label">
              {formData.transaction_type === 'transfer' ? 'Contribution category' : 'Category'}
            </label>
            <CategoryPicker
              mode="single"
              categories={visibleCategories}
              value={formData.category_id}
              onChange={(id) => {
                if (typeof id !== 'number') return
                markChanged('category_id')
                setFormData((prev) => ({ ...prev, category_id: id }))
              }}
              leading={[
                {
                  key: 'none',
                  label: formData.transaction_type === 'transfer' ? 'None' : 'Uncategorized',
                  selected: formData.category_id === undefined,
                  onClick: () => {
                    markChanged('category_id')
                    setFormData((prev) => ({ ...prev, category_id: undefined }))
                  },
                },
              ]}
              recentIds={recentCategories.recentIds}
              dataField="category_id"
              compact
              labelledBy="transaction-category-label"
            />
            <p className="mt-2 text-xs text-muted">
              {formData.transaction_type === 'transfer'
                ? 'Tag this move (e.g. Savings, Investments) to track contributions. It stays out of income and expense totals.'
                : `Showing ${TRANSACTION_TYPE_LABELS[formData.transaction_type].toLowerCase()} categories.`}
            </p>
          </div>
          )}

          <div>
            <label className="label">Transaction type</label>
            <SegmentedControl
              className="flex flex-wrap gap-2"
              aria-label="Transaction type"
              options={transactionTypeOptions}
              value={formData.transaction_type}
              onChange={(value) => {
                markChanged('transaction_type')
                handleTypeChange(value)
              }}
              segmentClassName="px-3 py-1.5 text-sm capitalize"
            />
            {contextHint && (
              <div className="mt-3 flex items-start gap-2 rounded border border-line px-3 py-2 text-xs text-ink">
                <Icon name="info" />
                <div className="space-y-1">
                  <p>{contextHint.text}</p>
                  {contextHint.suggestTransfer && (
                    <button
                      type="button"
                      onClick={() => {
                        markChanged('transaction_type')
                        handleTypeChange('transfer')
                      }}
                      className="tap-target font-semibold text-ink underline-offset-2 hover:underline"
                    >
                      Switch to transfer
                    </button>
                  )}
                </div>
              </div>
            )}
          </div>

          {!formData.is_posted && (
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div>
                <label className="label" htmlFor="transaction-projected-amount">{installmentActive ? 'Purchase total' : crossCurrencyTransfer ? `Amount sent (${formData.currency})` : 'Amount'}</label>
                <div className="relative">
                  <span className="absolute inset-y-0 left-0 pl-3 flex items-center text-muted text-sm">
                    {projectedCurrencySymbol}
                  </span>
                  {installmentActive ? (
                    <input
                      type="text"
                      inputMode="decimal"
                      autoComplete="off"
                      value={installment.total}
                      onChange={(e) => changeInstallment({ total: e.target.value })}
                      className="input-field pl-7 focus-ring"
                      placeholder="0.00"
                      id="transaction-projected-amount"
                      data-field="projected_amount"
                      data-installment-total
                      {...installmentErrorProps('installment_total', installmentErrors.installment_total)}
                    />
                  ) : (
                  <input
                    type="number"
                    step="0.01"
                    min="0"
                    value={formData.projected_amount ?? ''}
                    onChange={(e) => {
                      const value = parseFloat(e.target.value)
                      setFormData((prev) => ({
                        ...prev,
                        projected_amount: Number.isNaN(value) ? undefined : value,
                      }))
                      setFieldErrors((prev) => withoutError(prev, 'projected_amount'))
                    }}
                    className="input-field pl-7 focus-ring"
                    placeholder="0.00"
                    id="transaction-projected-amount"
                    data-field="projected_amount"
                    {...fieldErrorProps(fieldErrors, 'projected_amount', fieldErrorId('projected_amount'))}
              required
                  />
                  )}
                </div>
                {installmentActive
                  ? <InstallmentFieldError field="installment_total" message={installmentErrors.installment_total} />
                  : <FieldErrorText field="projected_amount" message={fieldErrors.projected_amount} />}
              </div>
              <div>
                <label className="label">Currency</label>
                <select
                  value={formData.projected_currency ?? formData.currency}
                  onChange={(e) =>
                    setFormData((prev) => ({
                      ...prev,
                      projected_currency: e.target.value as CurrencyCode,
                    }))
                  }
                  className="select-field focus-ring"
                >
                  {currencyOptions.map((currency) => (
                    <option key={currency} value={currency}>
                      {currency}
                    </option>
                  ))}
            </select>
          </div>
            </div>
          )}

          {crossCurrencyTransfer && (
          <div>
              <label className="label" htmlFor="transfer-received">Amount received ({destinationCurrency})</label>
              <div className="relative">
                <span className="absolute inset-y-0 left-0 pl-3 flex items-center text-muted text-sm">
                  {getCurrencySymbol(destinationCurrency)}
                </span>
                <input
                  id="transfer-received"
                  type="number"
                  step="0.01"
                  min="0"
                  value={formData.received_amount ?? ''}
                  onChange={(e) => {
                    const value = parseFloat(e.target.value)
                    setFormData((prev) => ({
                      ...prev,
                      received_amount: Number.isNaN(value) ? undefined : value,
                    }))
                    setFieldErrors((prev) => withoutError(prev, 'received_amount'))
                  }}
                  className="input-field pl-7 focus-ring"
                  placeholder="0.00"
                  data-field="received_amount"
                  {...fieldErrorProps(fieldErrors, 'received_amount', fieldErrorId('received_amount'))}
                  required={formData.is_posted}
                />
              </div>
              <FieldErrorText field="received_amount" message={fieldErrors.received_amount} />
              <p className="mt-1 text-xs text-muted">
                What lands in the destination, in {destinationCurrency}. {formData.is_posted ? 'Required to post a transfer between currencies.' : 'Needed before this transfer can be posted; until then the projection estimates it.'}
              </p>
            </div>
          )}

          {formData.transaction_type === 'transfer' && (
          <div>
              <label className="label">{transferIntoLoan ? 'Interest' : 'Transfer fee'}</label>
              <div className="relative">
                <span className="absolute inset-y-0 left-0 pl-3 flex items-center text-muted text-sm">
                  {formCurrencySymbol}
                </span>
            <input
              type="number"
              step="0.01"
              min="0"
                  value={formData.transfer_fee ?? ''}
                  onChange={(e) => {
                    const value = parseFloat(e.target.value)
                    setFormData((prev) => ({
                      ...prev,
                      transfer_fee: Number.isNaN(value) ? undefined : value,
                    }))
                    setFieldErrors((prev) => withoutError(prev, 'transfer_fee'))
                  }}
                  className="input-field pl-7 focus-ring"
                  placeholder="0.00"
                  data-field="transfer_fee"
                  {...fieldErrorProps(fieldErrors, 'transfer_fee', fieldErrorId('transfer_fee'))}
            />
          </div>
              <FieldErrorText field="transfer_fee" message={fieldErrors.transfer_fee} />
              <p className="mt-1 text-xs text-muted">
                {transferIntoLoan
                  ? "The interest part of this payment. Leave blank to split the amount at the loan's rate."
                  : 'Automatically deducted from the source account. Default is 0.'}
              </p>
            </div>
          )}

          {formData.is_posted && (
          <div>
              <label className="label" htmlFor="transaction-amount">{installmentActive ? 'Purchase total' : crossCurrencyTransfer ? `Amount sent (${formData.currency})` : 'Amount'}</label>
              <div className="relative">
                <span className="absolute inset-y-0 left-0 pl-3 flex items-center text-muted text-sm">
                  {formCurrencySymbol}
                </span>
            {installmentActive ? (
            <input
                  type="text"
                  inputMode="decimal"
                  autoComplete="off"
                  value={installment.total}
                  onChange={(e) => changeInstallment({ total: e.target.value })}
                  className="input-field pl-7 focus-ring"
                  placeholder="0.00"
                  id="transaction-amount"
                  data-field="amount"
                  data-installment-total
                  {...installmentErrorProps('installment_total', installmentErrors.installment_total)}
            />
            ) : (
            <input
                  type="number"
                  step="0.01"
                  min="0"
                  value={formData.amount ?? ''}
                  onChange={(e) => {
                    const value = parseFloat(e.target.value)
                    setFormData((prev) => ({
                      ...prev,
                      amount: Number.isNaN(value) ? undefined : value,
                    }))
                    setFieldErrors((prev) => withoutError(prev, 'amount'))
                  }}
                  className="input-field pl-7 focus-ring"
                  placeholder="0.00"
                  id="transaction-amount"
                  data-field="amount"
                  {...fieldErrorProps(fieldErrors, 'amount', fieldErrorId('amount'))}
              required
            />
            )}
          </div>
              {installmentActive
                ? <InstallmentFieldError field="installment_total" message={installmentErrors.installment_total} />
                : <FieldErrorText field="amount" message={fieldErrors.amount} />}
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div>
              <label className="label">Transaction date</label>
            <input
              ref={transactionDateInput}
              type="date"
              value={formData.transaction_date}
                onChange={(e) => {
                  const day = e.target.value
                  setPostedTouched(true)
                  // A future date starts the row as not posted. Moving the date back never ticks the box.
                  if (formData.is_posted && day > localToday()) setPostedState(false)
                  // A posted entry's posting date follows until the user edits or clears it (STU-836).
                  setFormData((prev) => ({
                    ...prev,
                    transaction_date: day,
                    ...(prev.is_posted && !postingDateTouched ? { posting_date: day || undefined } : {}),
                  }))
                  setDateErrors((prev) => ({ ...prev, transaction_date: undefined }))
                }}
                min={RECORD_DATE_MIN}
                max={recordDateMax()}
                className="input-field focus-ring"
                aria-invalid={dateErrors.transaction_date ? true : undefined}
                aria-describedby={dateErrors.transaction_date ? 'transaction-date-error' : undefined}
                data-testid="transaction-date"
                data-field="transaction_date"
              required
            />
            {dateErrors.transaction_date && (
              <p id="transaction-date-error" className="mt-1 text-xs text-danger" role="alert" data-testid="record-date-error">
                {dateErrors.transaction_date}
              </p>
            )}
          </div>
          <div>
              <label className="label">Posting date (optional)</label>
            <input
              ref={postingDateInput}
              type="date"
              value={formData.posting_date || ''}
                onChange={(e) => {
                  setPostingDateTouched(true)
                  setFormData((prev) => ({
                    ...prev,
                    posting_date: e.target.value || undefined,
                  }))
                  setDateErrors((prev) => ({ ...prev, posting_date: undefined }))
                }}
                min={RECORD_DATE_MIN}
                max={recordDateMax()}
                className="input-field focus-ring disabled:cursor-not-allowed disabled:bg-sunken disabled:text-muted"
                disabled={!formData.is_posted || firstCharge !== null}
                aria-invalid={dateErrors.posting_date ? true : undefined}
                aria-describedby={dateErrors.posting_date ? 'posting-date-error' : undefined}
                data-testid="posting-date"
                data-field="posting_date"
              />
              {dateErrors.posting_date && (
                <p id="posting-date-error" className="mt-1 text-xs text-danger" role="alert" data-testid="record-date-error">
                  {dateErrors.posting_date}
                </p>
              )}
              {editFormHint && (
                <p className="mt-1 text-xs text-muted" data-testid="posting-date-hint">{editFormHint}</p>
              )}
            </div>
          </div>

          <div className="flex flex-wrap gap-4">
            <label className="tap-target inline-flex items-center gap-2 text-sm text-body cursor-pointer">
              <input
                type="checkbox"
                className="border-line text-ink"
                checked={formData.is_posted}
                onChange={(e) => {
                  setPostedTouched(true)
                  setPostedState(e.target.checked)
                }}
              />
              <span>Mark as posted</span>
            </label>
          </div>
          {postedTouched && formData.is_posted && firstCharge === null && formData.transaction_date > localToday() && (
            <p className="-mt-2 text-xs text-muted" data-testid="future-posted-note">
              This date is in the future. It will be saved as already posted.
            </p>
          )}

          {(!editingTransaction || editingTransaction.permissions.can_tag) && (
            <TagPicker
              value={formData.tag_ids}
              linkedIds={tagIdsOf(editingTransaction?.tags)}
              onChange={(tag_ids) => {
                markChanged('tag_ids')
                setFormData((prev) => ({ ...prev, tag_ids }))
              }}
            />
          )}

          {offerInstallment && (
            <InstallmentSection
              active={installmentActive}
              onToggle={toggleInstallment}
              total={installment.total}
              months={installment.months}
              onMonthsChange={(months) => changeInstallment({ months })}
              errors={installmentErrors}
              error={installmentError}
              preview={installmentPreview}
              deferral={installmentDeferral}
            />
          )}

          {offerRepeat && !installmentActive && (
            <RepeatSection
              label={editingTransaction ? 'Make this repeat' : 'Repeat'}
              help={
                repeatBlockedReason ??
                (repeatActive && repeatState.cardInstallmentCreate
                  ? 'This is the first of the payments. The amount is each payment, not the total.'
                  : 'Starts a recurring entry with this as its first payment.')
              }
              unavailableCopy={editingTransaction ? REPEAT_EDIT_UNAVAILABLE : REPEAT_UNAVAILABLE}
              active={repeatActive}
              blocked={repeatBlockedReason !== null}
              onToggle={toggleRepeat}
              schedule={repeatSchedule}
              state={repeatState}
              preview={repeatPreview}
              settlementControl={repeatSettlement}
              onChange={changeRepeat}
              errors={repeatErrors}
              error={repeatError}
              unavailable={repeatUnavailable}
              retryDisabled={false}
              onRetry={() => {
                // Retry the button that was refused: Create (or Update), or Save and add another.
                const form = transactionForm.current
                const used = submitterRef.current
                const primary = form?.querySelector<HTMLElement>('button[type="submit"]:not([data-testid])')
                form?.requestSubmit((used && form.contains(used) ? used : primary) ?? undefined)
              }}
            />
          )}

          {formData.transaction_type !== 'transfer' && !repeatActive && !installmentActive && !(editingTransaction && isSharedFull(editingTransaction)) && (
            <div className="space-y-3">
              <label className="label">Recurring entry (optional)</label>
              <p className="text-xs text-muted">Link this to one of your recurring income or expenses.</p>
              {matchingBudgetEntries.length === 0 ? (
                <p className="text-sm text-muted">No recurring entries of this type yet.</p>
              ) : (
                <select
                  className="input-field focus-ring"
                  value={formData.budget_entry_id ?? ''}
                  onChange={(event) => {
                    const value = event.target.value
                    if (!value) {
                      handleBudgetEntrySelect(undefined)
                      return
                    }
                    const entryId = Number(value)
                    const entry = matchingBudgetEntries.find((candidate) => candidate.id === entryId)
                    handleBudgetEntrySelect(entry ?? undefined)
                  }}
                >
                  <option value="">None</option>
                  {matchingBudgetEntries.map((entry) => (
                    <option key={entry.id} value={entry.id}>
                      {entry.name} ({formatCadenceLabel(entry.cadence)}, {formatCurrency(entry.amount, entry.currency)})
                    </option>
                  ))}
                </select>
              )}
              {selectedBudgetEntry && (
                <div className="rounded bg-sunken p-3 text-xs text-body space-y-1">
                  <p className="font-semibold text-ink">{selectedBudgetEntry.name}</p>
                  <p>Cadence: {formatCadenceLabel(selectedBudgetEntry.cadence)}</p>
                  <p>Next due: {formatEntryDate(selectedBudgetEntry.next_occurrence)}</p>
                  <p>Amount: {formatCurrency(selectedBudgetEntry.amount, selectedBudgetEntry.currency)}</p>
                  {selectedBudgetEntry.settlement === 'autopay' && <p>Autopay enabled</p>}
                </div>
              )}
            </div>
          )}

          {/* Always mounted in create mode, so a screen reader knows the live region before it fills. */}
          {!editingTransaction && (
            <p role="status" data-testid="transaction-saved-notice" className={`text-sm break-words ${notice?.failed ? 'text-danger' : 'text-ok'}`}>
              {notice?.text}
            </p>
          )}
          {(formError || unanswered) && (
            <p className="text-sm text-danger break-words" role="alert" data-testid="transaction-form-error">
              {unanswered
                ? `Couldn't confirm that "${entrySave.name}" was saved. Save tries again, and can't save it twice. To change it, save it first.`
                : formError}
            </p>
          )}
          </fieldset>
          <div className="flex flex-wrap gap-3 pt-2">
            <Button variant="primary" type="submit" className="flex-1" disabled={deferRefreshing} {...saying('save')}>
              {editingTransaction ? 'Save changes' : 'Add transaction'}
            </Button>
            {!editingTransaction && (
              <Button
                variant="secondary"
                type="submit"
                className="flex-1"
                disabled={deferRefreshing}
                data-testid="save-and-add-another"
                {...saying('another')}
              >
                Save and add another
              </Button>
            )}
            <Button
              variant="quiet"
              onClick={close}
              className="flex-1"
            >
              Cancel
            </Button>
          </div>
        </form>
    </Dialog>
  )
}
