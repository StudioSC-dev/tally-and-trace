import { useId, useRef } from 'react'
import type { KeyboardEvent, ReactNode, SyntheticEvent } from 'react'
import type { Transaction } from '../../store/api'
import { fieldErrorProps, formatCadenceLabel, formatEntryDate, isSharedFull, localToday, RECORD_DATE_MIN, recordDateMax, withoutError } from '@tally-trace/shared'
import { formatCurrency, getCurrencySymbol } from '../../utils/currency'
import type { CurrencyCode } from '../../utils/currency'
import { useAuth } from '../../contexts/AuthContext'
import { AccountSelect } from '../AccountSelect'
import { Button } from '../Button'
import { DATE_AND_TAGS, ENTRY_FIELDS } from '../entryPlace'
import { EntryFooter, EntryPanel } from '../EntryPanel'
import { CategoryPicker } from '../GroupedPicker'
import { Icon } from '../Icon'
import { SegmentedControl } from '../SegmentedControl'
import { Select } from '../Select'
import { TagPicker } from '../TagPicker'
import { DescriptionAutofillInput } from './DescriptionAutofillInput'
import { InstallmentSection, InstallmentFieldError } from './InstallmentSection'
import { tagIdsOf } from '../../utils/tags'
import { amountField } from './entryAmount'
import { installmentErrorProps } from './installmentField'
import { OptionSwitch } from './OptionSwitch'
import { RecentEntries } from './RecentEntries'
import { RepeatSection } from './RepeatSection'
import { REPEAT_EDIT_UNAVAILABLE, REPEAT_UNAVAILABLE, TRANSACTION_TYPE_LABELS, fieldErrorId } from './useTransactionDialogs'
import type { SaveButton } from './useEntrySave'
import type { RecentShown } from './useRecentEntries'
import type { TransactionDialogs, TransactionField } from './useTransactionDialogs'

const transactionTypeOptions: { value: Transaction['transaction_type']; label: string }[] = [
  { value: 'debit', label: 'Expense' },
  { value: 'credit', label: 'Income' },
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

/** A field of an amount, with its currency's sign before it. */
function SignedField({ sign, children }: { sign: string; children: ReactNode }) {
  return (
    <div className="relative">
      <span className="absolute inset-y-0 left-0 flex items-center text-sm text-muted">{sign}</span>
      {children}
    </div>
  )
}

/**
 * What most entries leave as it is, under one button (STU-996). Closed, the button says how many are set, and the fields
 * are only out of sight: they are still checked, and what is refused opens them (`outOfSight`).
 */
function MoreOptions({ open, onToggle, set, children }: { open: boolean; onToggle: () => void; set: number; children: ReactNode }) {
  const id = useId()
  return (
    <div>
      <Button variant="quiet" aria-expanded={open} aria-controls={id} onClick={onToggle} className="-mx-4 flex min-h-11 w-[calc(100%+2rem)] !justify-between" data-testid="more-options">
        {open || set === 0 ? 'More options' : `More options, ${set} set`}
        <Icon name={open ? 'caret-up' : 'caret-down'} />
      </Button>
      <div id={id} hidden={!open} data-more-options="" className="space-y-5 pt-3">
        {children}
      </div>
    </div>
  )
}

/**
 * The Add/Edit transaction form `dialogs` has open (`handleEdit` for a row, `openNew` for Add).
 * Its save is queued in the save outbox, and useEntrySave says when the form closes, or clears for the next entry.
 * Renders nothing while it is closed.
 */
export function TransactionFormModal({ dialogs, recent, returnFocus }: {
  dialogs: TransactionDialogs
  /** What the row of recent entries has; nothing when there is no such row. */
  recent?: RecentShown
  /** As `Dialog`'s. */
  returnFocus?: () => HTMLElement | null | undefined
}) {
  const { user } = useAuth()
  const amountInput = useRef<HTMLInputElement>(null)
  const {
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
    moreOpen,
    setMoreOpen,
    moreSet,
    openedNew,
    fillFromRecent,
    formData,
    setFormData,
    markChanged,
    autofillResetKey,
    currencyOptions,
    writableAccountGroups,
    heldEntry,
    transferDestinationOptions,
    transferDestinationGroups,
    matchingBudgetEntries,
    budgetEntriesLoading,
    selectedBudgetEntry,
    unlinkNote,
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
    formCurrency,
    amountCurrency,
    typeAmount,
    pickCurrency,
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
  const type = formData.transaction_type
  const amountKey = amountField(formData.is_posted)
  const accountLabel = type === 'transfer' ? 'From' : type === 'credit' ? 'Into' : 'Paid with'
  const canTag = !editingTransaction || editingTransaction.permissions.can_tag
  // What each button says of the save under way: the one pressed says it, and is pending unless it takes a press again.
  const saying = (button: SaveButton) => {
    const step = entrySave?.button === button ? entrySave.step : undefined
    return { pending: step === 'saving' || (step === 'saved' && !entrySave?.stays), saved: step === 'saved' }
  }
  const unanswered = entrySave?.step === 'unanswered'
  // A list or a switch that could only be opened for nothing stays shut. A text field keeps its focus and its Enter.
  const refuse = (event: SyntheticEvent) => {
    if (!entrySave?.locked || !(event.target as Element).closest('button, label, input[type="checkbox"], [role="button"]')) return
    if (event.type === 'keydown' && ['Tab', 'Escape'].includes((event as KeyboardEvent).key)) return
    event.preventDefault()
    event.stopPropagation()
  }
  const linkNote = <p className="text-xs text-muted">Link this to one of your recurring income or expenses.</p>
  return (
    <EntryPanel title={editingTransaction ? 'Edit entry' : 'Add entry'} values={heldEntry} returnFocus={returnFocus} initialFocus={editingTransaction ? undefined : amountInput}>
      <form ref={transactionForm} onSubmit={handleSubmit} onInvalidCapture={handleInvalidCapture} noValidate={unanswered || entrySave?.step === 'saving'} className="flex min-h-0 flex-1 flex-col">
        <div className={ENTRY_FIELDS} data-entry-fields="">
          <fieldset className="space-y-5 min-w-0" onPointerDownCapture={refuse} onMouseDownCapture={refuse} onClickCapture={refuse} onKeyDownCapture={refuse}>
            <div>
              <SegmentedControl
                strip
                className="flex p-1"
                aria-label="Transaction type"
                options={transactionTypeOptions}
                value={type}
                onChange={(value) => {
                  markChanged('transaction_type')
                  handleTypeChange(value)
                }}
                segmentClassName="min-h-9 flex-1 px-3 text-sm"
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

            <div>
              <label className="label" htmlFor="transaction-amount">
                {installmentActive ? 'Purchase total' : crossCurrencyTransfer ? `Amount sent (${amountCurrency})` : 'Amount'}
              </label>
              <div className="amount-box">
                <span className="shrink-0 text-2xl text-muted" data-testid="amount-sign">{getCurrencySymbol(amountCurrency)}</span>
                {/* One box, whichever of the two amounts it stands for (entryAmount.ts). */}
                <input
                  ref={amountInput}
                  id="transaction-amount"
                  className="input-field focus-ring tnum"
                  placeholder="0.00"
                  inputMode="decimal"
                  autoComplete="off"
                  data-field={amountKey}
                  onChange={(e) => typeAmount(e.target.value)}
                  {...(installmentActive
                    ? { type: 'text', value: installment.total, 'data-installment-total': '', ...installmentErrorProps('installment_total', installmentErrors.installment_total) }
                    : { type: 'number', step: '0.01', min: '0', required: true, value: formData[amountKey] ?? '', ...fieldErrorProps(fieldErrors, amountKey, fieldErrorId(amountKey)) })}
                />
              </div>
              {installmentActive
                ? <InstallmentFieldError field="installment_total" message={installmentErrors.installment_total} />
                : <FieldErrorText field={amountKey} message={fieldErrors[amountKey]} />}
            </div>

            {crossCurrencyTransfer && (
              <div>
                <label className="label" htmlFor="transfer-received">Amount received ({destinationCurrency})</label>
                <SignedField sign={getCurrencySymbol(destinationCurrency)}>
                  <input
                    id="transfer-received"
                    type="number"
                    step="0.01"
                    min="0"
                    value={formData.received_amount ?? ''}
                    onChange={(e) => {
                      const value = parseFloat(e.target.value)
                      setFormData((prev) => ({ ...prev, received_amount: Number.isNaN(value) ? undefined : value }))
                      setFieldErrors((prev) => withoutError(prev, 'received_amount'))
                    }}
                    className="input-field pl-7 focus-ring"
                    placeholder="0.00"
                    data-field="received_amount"
                    {...fieldErrorProps(fieldErrors, 'received_amount', fieldErrorId('received_amount'))}
                    required={formData.is_posted}
                  />
                </SignedField>
                <FieldErrorText field="received_amount" message={fieldErrors.received_amount} />
                <p className="mt-1 text-xs text-muted">
                  What lands in the destination, in {destinationCurrency}. {formData.is_posted ? 'Required to post a transfer between currencies.' : 'Needed before this transfer can be posted; until then the projection estimates it.'}
                </p>
              </div>
            )}

            {recent !== undefined && openedNew && type === 'debit' && formData.is_posted && !installmentActive && (
              <RecentEntries shown={recent} onPick={fillFromRecent} />
            )}

            <div>
              <label className="label" htmlFor="transaction-description">What was it?</label>
              <DescriptionAutofillInput
                id="transaction-description"
                value={formData.description}
                onValueChange={(description) => {
                  setFormData((prev) => ({ ...prev, description }))
                  setFieldErrors((prev) => withoutError(prev, 'description'))
                }}
                enabled={!editingTransaction}
                onAutofill={applyAutofill}
                resetKey={autofillResetKey}
                className="input-field focus-ring"
                placeholder={type === 'credit' ? 'Payroll' : type === 'transfer' ? 'Savings, card payment' : 'Lunch, groceries, fare'}
                data-field="description"
                {...fieldErrorProps(fieldErrors, 'description', fieldErrorId('description'))}
                required
              />
              <FieldErrorText field="description" message={fieldErrors.description} />
            </div>

            <div>
              <label className="label" id="transaction-account-label">{accountLabel}</label>
              <AccountSelect
                groups={writableAccountGroups}
                value={formData.account_id || undefined}
                onChange={(id) => {
                  if (typeof id !== 'number') return
                  markChanged('account_id', ...(type === 'transfer' ? ['transfer_from_account_id' as const] : []))
                  handleAccountSelect(id)
                }}
                recentIds={recentAccounts.recentIds}
                pinnedId={user?.main_account_id ?? undefined}
                dataField="account_id"
                label={accountLabel}
                labelledBy="transaction-account-label"
                describedBy={fieldErrorProps(fieldErrors, 'account_id', fieldErrorId('account_id'))['aria-describedby']}
                invalid={Boolean(fieldErrors.account_id)}
              />
              <FieldErrorText field="account_id" message={fieldErrors.account_id} />
              {formData.account_id !== 0 && (
                <p className="mt-1 text-xs text-muted">
                  Recording in {formCurrency} ({getCurrencySymbol(formCurrency)})
                </p>
              )}
            </div>

            {type === 'transfer' && (
              <div>
                <label className="label" id="transaction-destination-label">To</label>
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
                      transfer_fee: account ? destinationTransferFee(account, prev.transfer_fee) : prev.transfer_fee,
                    }))
                  }}
                  recentIds={recentAccounts.recentIds}
                  pinnedId={user?.main_account_id ?? undefined}
                  dataField="transfer_to_account_id"
                  label="To"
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
                <p className="label">Category</p>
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
                  {type === 'transfer' ? 'Contribution category' : 'Category'}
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
                      label: type === 'transfer' ? 'None' : 'Uncategorized',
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
                  {type === 'transfer'
                    ? 'Tag this move (e.g. Savings, Investments) to track contributions. It stays out of income and expense totals.'
                    : `Showing ${TRANSACTION_TYPE_LABELS[type].toLowerCase()} categories.`}
                </p>
              </div>
            )}

            <div className={canTag ? DATE_AND_TAGS : undefined}>
              <div>
                <label className="label" htmlFor="transaction-date">Date</label>
                <input
                  id="transaction-date"
                  ref={transactionDateInput}
                  type="date"
                  value={formData.transaction_date}
                  onChange={(e) => {
                    const day = e.target.value
                    setPostedTouched(true)
                    // A future date starts the row as not posted, and shows that it did. Moving the date back never turns it on.
                    if (formData.is_posted && day > localToday()) {
                      setPostedState(false)
                      setMoreOpen(true)
                    }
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
                {postedTouched && formData.is_posted && firstCharge === null && formData.transaction_date > localToday() && (
                  <p className="mt-1 text-xs text-muted" data-testid="future-posted-note">
                    This date is in the future. It will be saved as already posted.
                  </p>
                )}
              </div>
              {canTag && (
                <TagPicker
                  value={formData.tag_ids}
                  linkedIds={tagIdsOf(editingTransaction?.tags)}
                  onChange={(tag_ids) => {
                    markChanged('tag_ids')
                    setFormData((prev) => ({ ...prev, tag_ids }))
                  }}
                />
              )}
            </div>

            <MoreOptions open={moreOpen} onToggle={() => setMoreOpen(!moreOpen)} set={moreSet}>
              <OptionSwitch
                title="Posted"
                help="Turn off if it hasn't cleared yet"
                on={formData.is_posted}
                onToggle={(on) => {
                  setPostedTouched(true)
                  setPostedState(on)
                }}
                data-testid="posted-switch"
              />
              <div>
                <label className="label" htmlFor="posting-date">Posting date</label>
                <input
                  id="posting-date"
                  ref={postingDateInput}
                  type="date"
                  value={formData.posting_date || ''}
                  onChange={(e) => {
                    setPostingDateTouched(true)
                    setFormData((prev) => ({ ...prev, posting_date: e.target.value || undefined }))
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

              {!formData.is_posted && (
                <div>
                  <Select
                    label="Currency"
                    labelClassName="label"
                    id="transaction-currency"
                    value={amountCurrency}
                    choices={currencyOptions.map((currency) => ({ value: currency, label: currency }))}
                    onChange={(picked) => pickCurrency(picked as CurrencyCode)}
                    className="select-field focus-ring"
                    data-field="projected_currency"
                  />
                </div>
              )}

              {type === 'transfer' && (
                <div>
                  <label className="label" htmlFor="transfer-fee">{transferIntoLoan ? 'Interest' : 'Transfer fee'}</label>
                  <SignedField sign={getCurrencySymbol(formCurrency)}>
                    <input
                      id="transfer-fee"
                      type="number"
                      step="0.01"
                      min="0"
                      value={formData.transfer_fee ?? ''}
                      onChange={(e) => {
                        const value = parseFloat(e.target.value)
                        setFormData((prev) => ({ ...prev, transfer_fee: Number.isNaN(value) ? undefined : value }))
                        setFieldErrors((prev) => withoutError(prev, 'transfer_fee'))
                      }}
                      className="input-field pl-7 focus-ring"
                      placeholder="0.00"
                      data-field="transfer_fee"
                      {...fieldErrorProps(fieldErrors, 'transfer_fee', fieldErrorId('transfer_fee'))}
                    />
                  </SignedField>
                  <FieldErrorText field="transfer_fee" message={fieldErrors.transfer_fee} />
                  <p className="mt-1 text-xs text-muted">
                    {transferIntoLoan
                      ? "The interest part of this payment. Leave blank to split the amount at the loan's rate."
                      : 'Automatically deducted from the source account. Default is 0.'}
                  </p>
                </div>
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

              {type !== 'transfer' && !repeatActive && !installmentActive && !(editingTransaction && isSharedFull(editingTransaction)) && (
                <div className="flex flex-col gap-3">
                  {/* A link that is stored is sent again with a save, so it shows even where no row can be offered. */}
                  {matchingBudgetEntries.length === 0 && !formData.budget_entry_id && !editingTransaction?.budget_entry_id ? (
                    <>
                      <span className="label">Recurring entry</span>
                      {linkNote}
                      <p className="text-sm text-muted">No recurring entries of this type yet.</p>
                    </>
                  ) : (
                    <Select
                      label="Recurring entry"
                      labelClassName="label"
                      note={linkNote}
                      id="transaction-budget-entry"
                      className="select-field focus-ring"
                      value={String(formData.budget_entry_id ?? '')}
                      loading={budgetEntriesLoading}
                      choices={[
                        { value: '', label: 'None' },
                        ...matchingBudgetEntries.map((entry) => ({
                          value: String(entry.id),
                          label: `${entry.name} (${formatCadenceLabel(entry.cadence)}, ${formatCurrency(entry.amount, entry.currency)})`,
                        })),
                      ]}
                      onChange={(picked) => handleBudgetEntrySelect(matchingBudgetEntries.find((entry) => String(entry.id) === picked))}
                      aria-describedby={unlinkNote ? 'transaction-budget-entry-unlink' : undefined}
                    />
                  )}
                  {unlinkNote && (
                    <p id="transaction-budget-entry-unlink" className="text-xs text-muted">{unlinkNote}</p>
                  )}
                  {selectedBudgetEntry && (
                    <div className="rounded bg-sunken p-3 text-xs text-body space-y-1">
                      <p className="font-semibold text-ink">{selectedBudgetEntry.name}</p>
                      <p>Repeats: {formatCadenceLabel(selectedBudgetEntry.cadence)}</p>
                      <p>Next due: {formatEntryDate(selectedBudgetEntry.next_occurrence)}</p>
                      <p>Amount: {formatCurrency(selectedBudgetEntry.amount, selectedBudgetEntry.currency)}</p>
                      {selectedBudgetEntry.settlement === 'autopay' && <p>Autopay enabled</p>}
                    </div>
                  )}
                </div>
              )}
            </MoreOptions>
          </fieldset>
        </div>
        <EntryFooter>
          {/* Always mounted for a new entry, so a screen reader knows the live region before it fills. */}
          {!editingTransaction && (
            <p role="status" data-testid="transaction-saved-notice" className={`w-full text-sm break-words not-empty:mb-3 ${notice?.failed ? 'text-danger' : 'text-ok'}`}>
              {notice?.text}
            </p>
          )}
          {(formError || unanswered) && (
            <p className="mb-3 w-full text-sm text-danger break-words" role="alert" data-testid="transaction-form-error">
              {unanswered
                ? `Couldn't confirm that "${entrySave.name}" was saved. Save tries again, and can't save it twice. To change it, save it first.`
                : formError}
            </p>
          )}
          {/* First, so that it is the one Enter presses. */}
          <Button variant="primary" type="submit" className="min-h-11 flex-1" disabled={deferRefreshing} {...saying('save')}>
            Save
          </Button>
          {!editingTransaction && (
            <Button
              variant="secondary"
              type="submit"
              className="min-h-11 flex-1"
              disabled={deferRefreshing}
              data-testid="save-and-add-another"
              {...saying('another')}
            >
              Save, add another
            </Button>
          )}
        </EntryFooter>
      </form>
    </EntryPanel>
  )
}
