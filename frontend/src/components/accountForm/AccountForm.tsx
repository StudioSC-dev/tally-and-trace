import { useEffect, useId, useMemo, useState } from 'react'
import { accountPickerGroups, BANKS, joinNames, ordinalDay, sharedLimitTargets } from '@tally-trace/shared'
import type { MinimumDueRule } from '@tally-trace/shared'
import { useAuth } from '../../contexts/AuthContext'
import { useSaving } from '../../hooks/useSaving'
import { useToast } from '../../hooks/useToast'
import { useCreateAccountMutation, useGetMinimumDuePresetsQuery, useUpdateAccountMutation } from '../../store/api'
import type { Account } from '../../store/api'
import { isAccountActive } from '../../utils/accountActive'
import { apiErrorMessage } from '../../utils/apiError'
import { closeDayChanged } from '../../utils/closeDaySummary'
import { CURRENCY_CONFIGS, formatCurrency, getCurrencySymbol } from '../../utils/currency'
import type { CurrencyCode } from '../../utils/currency'
import { tagIdsIfChanged, tagIdsOf } from '../../utils/tags'
import { AccountSelect } from '../AccountSelect'
import { AccountStatusSwitch } from '../AccountStatusSwitch'
import { Button } from '../Button'
import { CARD_NETWORK_NAMES, CARD_NETWORKS } from '../cardNetwork/networks'
import { CloseDayDialog } from '../CloseDayDialog'
import { Dialog } from '../Dialog'
import { DialogHead } from '../DialogHead'
import { Icon } from '../Icon'
import { TagPicker } from '../TagPicker'
import { anyOrder, useUnsaved } from '../unsaved'
import { blankForm, defaultAmortization, LOAN_FIELDS, ruleFigures, sameRule, todayInput } from './formRules'
import type { LoanAmortization, LoanKind } from './formRules'
import { MinimumDueRuleFields } from './MinimumDueRuleFields'

/** What the form starts with for an account that is being edited. */
const formOf = (account: Account, defaultCurrency: CurrencyCode): ReturnType<typeof blankForm> => ({
  name: account.name,
  account_type: account.account_type,
  balance: account.balance,
  description: account.description || '',
  credit_limit: account.credit_limit ?? undefined,
  shares_limit_with_account_id: account.shares_limit_with_account_id ?? undefined,
  card_network: account.card_network ?? null,
  bank: account.bank ?? null,
  due_date: account.due_date,
  billing_cycle_start: account.billing_cycle_start,
  currency: (account.currency as CurrencyCode) || defaultCurrency,
  days_until_due_date: account.days_until_due_date ?? 21,
  payment_account_id: account.payment_account_id ?? undefined,
  payment_overflow_account_id: account.payment_overflow_account_id ?? undefined,
  is_spending_wallet: account.is_spending_wallet ?? false,
  loan_kind: account.loan_kind ?? undefined,
  loan_annual_rate: account.loan_annual_rate ?? undefined,
  loan_term_months: account.loan_term_months ?? undefined,
  loan_payment_amount: account.loan_payment_amount ?? undefined,
  loan_first_payment_date: account.loan_first_payment_date ?? undefined,
  loan_amortization: account.loan_amortization ?? undefined,
  loan_payments_made_offset: account.loan_payments_made_offset ?? undefined,
  is_active: isAccountActive(account),
  tag_ids: tagIdsOf(account.tags),
})

interface AccountFormProps {
  /** The account to edit; null adds one. */
  account: Account | null
  /** Every account the caller sees: payment routing and the shared limit can point at any of them. */
  accounts: readonly Account[]
  onClose: () => void
  /** Runs once the form has closed on a save, and when only the closing day was saved. */
  onSaved: () => Promise<void>
}

/** The form that adds or edits an account, with the closing-day step in front of the save. Render it only while it is open. */
export function AccountForm({ account, accounts, onClose, onSaved }: AccountFormProps) {
  const { user, isAuthenticated } = useAuth()
  const defaultCurrency = (user?.default_currency as CurrencyCode) || 'PHP'
  const currencyOptions = useMemo(() => Object.keys(CURRENCY_CONFIGS) as CurrencyCode[], [])
  const formTitleId = useId()
  const showToast = useToast()
  const [editingAccount, setEditingAccount] = useState(account)
  const [formData, setFormData] = useState(() => (account ? formOf(account, defaultCurrency) : blankForm(defaultCurrency)))
  // Once the amortization is picked by hand, changing the loan kind no longer resets it.
  const [amortizationTouched, setAmortizationTouched] = useState(account !== null)
  const [showCreditSettings, setShowCreditSettings] = useState(false)
  // The minimum due rule is held beside the form data: it is a nested object, sent only
  // when the card is new or the rule changed (None sends null, which clears it).
  const [ruleDraft, setRuleDraft] = useState<MinimumDueRule | null>(account?.minimum_due_rule ?? null)
  // Why the last save failed, shown in the form until the next attempt or close.
  const [saveError, setSaveError] = useState<string | null>(null)
  const formSave = useSaving()
  // The card whose closing day is being changed, and the day it is being changed to (STU-747).
  const [closeDayStep, setCloseDayStep] = useState<{ account: Account; day: number } | null>(null)
  const { data: presets } = useGetMinimumDuePresetsQuery(undefined, { skip: !isAuthenticated || formData.account_type !== 'credit' })
  const [createAccount] = useCreateAccountMutation()
  const [updateAccount] = useUpdateAccountMutation()
  const formCurrencySymbol = getCurrencySymbol(formData.currency as CurrencyCode)

  // The cards the form's card may share its limit with, and, on an edit, the cards already
  // sharing its own limit (they carry the link, so it is changed on them).
  const limitTargets = sharedLimitTargets(accounts, {
    id: editingAccount?.id ?? null,
    currency: formData.currency,
    ownerId: editingAccount ? editingAccount.owner_id : null,
  })
  const linkedToEditing = editingAccount
    ? accounts.filter((a) => a.shares_limit_with_account_id === editingAccount.id)
    : []
  const sharedTarget = limitTargets.find((a) => a.id === formData.shares_limit_with_account_id)
  const editingOwnAccount = !editingAccount || editingAccount.my_role === 'owner'
  // Only non-credit, non-loan, non-wallet accounts can fund a statement or a loan payment
  // (a card or loan holds no cash), and an account can't pay itself. Mirrors the backend
  // validation in routers/accounts.py::_validate_payment_routing.
  const fundingAccounts = accounts.filter(
    (a) =>
      a.account_type !== 'credit' &&
      a.account_type !== 'loan' &&
      !a.is_spending_wallet &&
      a.is_active &&
      a.id !== editingAccount?.id &&
      // Routing never points across owners: a target belongs to the edited account's
      // owner, and the caller needs an edit role on it. Your own account routes to your
      // own accounts; an account shared with you (as admin) to accounts of that same
      // owner (matched by id: two owners can share a display name) shared with you as
      // editor or admin.
      (editingOwnAccount
        ? a.my_role === 'owner'
        : a.my_role !== 'owner' &&
          a.permissions.can_add_transactions &&
          a.owner_id != null &&
          a.owner_id === editingAccount?.owner_id),
  )
  // What each routing field offers: Overflow to never repeats Paid from, and a loan is paid in its own currency.
  const overflowAccounts = fundingAccounts.filter((a) => a.id !== formData.payment_account_id)
  const loanFundingAccounts = fundingAccounts.filter((a) => a.currency === formData.currency)
  // A stored route the field can't offer (the owner's account, not shared with you, or one
  // the field's own list leaves out) stays selected as it is, under a neutral name, and is left out of the save.
  const storedRoute = (field: 'payment_account_id' | 'payment_overflow_account_id', offered: readonly Account[]) => {
    const stored = editingAccount?.[field]
    if (stored == null || stored !== formData[field] || offered.some((a) => a.id === stored)) {
      return undefined
    }
    return { label: 'Current account' }
  }

  // Spell out the cycle the backend will derive, so "closes 24th, +21 days" doesn't
  // have to be worked out in your head.
  const statementSummary = (() => {
    const close = formData.billing_cycle_start
    const days = formData.days_until_due_date
    if (!close || !days) return null
    const due = new Date(Date.UTC(2026, 0, close))
    due.setUTCDate(due.getUTCDate() + days)
    return `Closes the ${ordinalDay(close)}, due around the ${ordinalDay(due.getUTCDate())} of the following month (moved to the next banking day when it falls on a weekend or PH holiday).`
  })()

  useEffect(() => {
    if (!editingAccount) {
      setFormData((prev) => ({
        ...prev,
        currency: defaultCurrency,
      }))
    }
  }, [defaultCurrency, editingAccount])

  // The rule is sent on an edit only when it changed. Only a card holds one, so changing
  // the type away from credit clears a stored rule in the same save.
  const changedRule = (account: Account): { minimum_due_rule?: MinimumDueRule | null } => {
    if (!account.permissions.can_edit_settings) return {}
    const stored = account.minimum_due_rule ?? null
    if (formData.account_type !== 'credit') return stored ? { minimum_due_rule: null } : {}
    return sameRule(ruleDraft, stored) ? {} : { minimum_due_rule: ruleDraft }
  }

  // The fields that only their own type sends. Loan terms are accepted on loans only: drop them from every other type.
  const isLoan = formData.account_type === 'loan'
  const isCredit = formData.account_type === 'credit'
  const isCash = formData.account_type === 'cash'
  const ownFields = () => {
    const { tag_ids: selectedTagIds, is_active: isActive, card_network: cardNetwork, bank, ...payload } = formData
    if (!isLoan) {
      for (const field of LOAN_FIELDS) delete payload[field]
    }
    return { selectedTagIds, isActive, cardNetwork, bank, payload }
  }
  // What a save sends. `editing` is the account being edited, as the server has it.
  const editBody = (editing: Account) => {
    const { selectedTagIds, isActive, cardNetwork, bank, payload } = ownFields()
    // Routing is sent only when it changes: the backend checks every target it is
    // sent, and an admin may not use a stored one (the owner's own account).
    // A cleared selector is undefined, which JSON drops; send null so "None" saves.
    delete payload.payment_account_id
    delete payload.payment_overflow_account_id
    // The link, likewise, goes only when it changes; None sends null to unlink. A linked
    // card has no limit of its own, so a stored one is not sent along with a new link.
    delete payload.shares_limit_with_account_id
    const link = isLoan || formData.account_type !== 'credit' ? null : formData.shares_limit_with_account_id ?? null
    const changedLink = link !== (editing.shares_limit_with_account_id ?? null)
    if (link !== null) delete payload.credit_limit
    const routing = {
      payment_account_id: formData.payment_account_id ?? null,
      payment_overflow_account_id: isLoan ? null : formData.payment_overflow_account_id ?? null,
    }
    const changedRouting = Object.fromEntries(
      Object.entries(routing).filter(
        ([field, value]) => value !== (editing[field as keyof typeof routing] ?? null),
      ),
    )
    return {
      ...payload,
      // Activating or deactivating is the owner's alone: an admin's save leaves it out.
      ...(editing.permissions.can_delete ? { is_active: isActive } : {}),
      ...tagIdsIfChanged(selectedTagIds, tagIdsOf(editing.tags)),
      ...changedRouting,
      ...(changedLink ? { shares_limit_with_account_id: link } : {}),
      // The network goes only when it changes, and only on a card; None sends null to clear it.
      ...(isCredit && cardNetwork !== (editing.card_network ?? null) ? { card_network: cardNetwork } : {}),
      // The bank goes only when it changes, and never for cash (the API clears it on a change to cash); None
      // sends null to clear it.
      ...(!isCash && bank !== (editing.bank ?? null) ? { bank } : {}),
      ...changedRule(editing),
      ...(isLoan
        ? {
            loan_annual_rate: formData.loan_annual_rate ?? null,
            loan_term_months: formData.loan_term_months ?? null,
            loan_payment_amount: formData.loan_payment_amount ?? null,
            loan_first_payment_date: formData.loan_first_payment_date || null,
            loan_payments_made_offset: formData.loan_payments_made_offset ?? null,
          }
        : {}),
    }
  }
  const createBody = () => {
    const { selectedTagIds, isActive, cardNetwork, bank, payload } = ownFields()
    if (payload.shares_limit_with_account_id !== undefined) delete payload.credit_limit
    return {
      ...payload,
      is_active: isActive,
      tag_ids: selectedTagIds,
      ...(isCredit && cardNetwork !== null ? { card_network: cardNetwork } : {}),
      ...(!isCash && bank !== null ? { bank } : {}),
      ...(isCredit && ruleDraft ? { minimum_due_rule: ruleDraft } : {}),
    }
  }
  // The type's own fields go with it: those of a type that isn't chosen any more are not sent, so they can't be lost.
  const held = useUnsaved({
    values: [
      { ...(editingAccount ? editBody(editingAccount) : createBody()), tag_ids: undefined, minimum_due_rule: undefined },
      anyOrder(formData.tag_ids),
      isCredit && ruleDraft && ruleFigures(ruleDraft),
    ],
    onClose,
    safe: formSave.saving,
  })

  // Saves the form. `editing` is the account being edited: after the closing-day step it is the
  // account as it now stands, so the PUT carries the new day as its stored one.
  const saveAccount = (editing: Account | null, afterCloseDay = false) => formSave.save(() => sendAccount(editing, afterCloseDay))

  const sendAccount = async (editing: Account | null, afterCloseDay: boolean) => {
    try {
      if (editing) await updateAccount({ id: editing.id, data: editBody(editing) }).unwrap()
      else await createAccount(createBody()).unwrap()
      onClose()
      await onSaved()
    } catch (error) {
      const reason = apiErrorMessage(error) || 'Please try again.'
      setSaveError(
        afterCloseDay && editing
          ? `The closing day is now the ${ordinalDay(editing.billing_cycle_start ?? 0)}, but the other changes were not saved: ${reason}`
          : apiErrorMessage(error) || 'Could not save the account. Please try again.',
      )
      // The closing day was written before the PUT failed: the list shows it.
      if (afterCloseDay) await onSaved()
    }
  }

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault()
    // Enter in a field still sends the form while the button is pending.
    if (formSave.isSaving()) return
    setSaveError(null)
    // A changed closing day is dry-run first. A card with installments, printed dues or minimum
    // dues to move goes through the confirm step (the PUT refuses it); any other card saves
    // through the PUT exactly as before.
    if (editingAccount && closeDayChanged(editingAccount, formData)) {
      setCloseDayStep({ account: editingAccount, day: formData.billing_cycle_start ?? 0 })
      return
    }
    void saveAccount(editingAccount)
  }

  const closeDayApplied = (step: { account: Account; day: number }) => {
    setCloseDayStep(null)
    showToast(`The closing day is now the ${ordinalDay(step.day)}.`)
    const moved = { ...step.account, billing_cycle_start: step.day }
    setEditingAccount(moved)
    void saveAccount(moved, true)
  }

  return (
    <>
      <Dialog values={held} aria-labelledby={formTitleId} className="p-6">
          <DialogHead className="flex items-center justify-between mb-6">
            <h2 id={formTitleId} className="text-xl font-semibold text-ink">
              {editingAccount ? 'Edit account' : 'Create account'}
            </h2>
            <button
              onClick={held.close}
              className="tap-target text-muted hover:text-body transition-colors duration-200 w-full sm:w-auto"
              aria-label="Close account modal"
            >
              <Icon name="close" />
            </button>
          </DialogHead>
          
          <form onSubmit={handleSubmit} className="space-y-5">
            <div>
              <label className="label">Account name</label>
              <input
                type="text"
                value={formData.name}
                onChange={(e) => setFormData({ ...formData, name: e.target.value })}
                className="input-field focus-ring"
                placeholder="Enter account name"
                required
              />
            </div>
            
            <div>
              <label className="label" htmlFor="account-form-type">Account type</label>
              <select
                id="account-form-type"
                value={formData.account_type}
                onChange={(e) => {
                  const nextType = e.target.value as Account['account_type']
                  // New cash / e-wallet accounts start as spending wallets; a card never is one.
                  const isSpendingWallet =
                    nextType === 'credit' || nextType === 'loan'
                      ? false
                      : editingAccount
                      ? formData.is_spending_wallet
                      : nextType === 'cash' || nextType === 'e_wallet'
                  const loanKind = nextType === 'loan' ? formData.loan_kind ?? 'personal' : formData.loan_kind
                  setFormData({
                    ...formData,
                    account_type: nextType,
                    is_spending_wallet: isSpendingWallet,
                    loan_kind: loanKind,
                    loan_amortization:
                      nextType === 'loan'
                        ? formData.loan_amortization ?? defaultAmortization(loanKind ?? 'personal')
                        : formData.loan_amortization,
                  })
                  setShowCreditSettings(false)
                }}
                className="select-field focus-ring"
                disabled={editingAccount?.account_type === 'loan'}
              >
                <option value="checking">Checking</option>
                <option value="savings">Savings</option>
                <option value="credit">Credit Card</option>
                <option value="cash">Cash</option>
                <option value="e_wallet">E-Wallet</option>
                <option value="loan">Loan</option>
              </select>
              {editingAccount?.account_type === 'loan' && (
                <p className="mt-1 text-xs text-muted">A loan account keeps its type.</p>
              )}
            </div>

            {/* Any account but cash may name its bank or e-wallet (STU-815); its logo shows beside the name. */}
            {formData.account_type !== 'cash' && (
              <div>
                <label className="label" htmlFor="account-form-bank">Bank</label>
                <select
                  id="account-form-bank"
                  value={formData.bank ?? ''}
                  onChange={(e) => setFormData({ ...formData, bank: BANKS.find((b) => b.key === e.target.value)?.key ?? null })}
                  className="select-field focus-ring"
                >
                  <option value="">None</option>
                  {BANKS.map((b) => (
                    <option key={b.key} value={b.key}>{b.name}</option>
                  ))}
                </select>
              </div>
            )}
            
            {formData.account_type !== 'credit' && formData.account_type !== 'loan' && (
              <div>
                <label className="tap-target inline-flex items-center gap-2 text-sm text-body cursor-pointer">
                  <input
                    type="checkbox"
                    className="border-line text-ink"
                    checked={formData.is_spending_wallet}
                    onChange={(e) => setFormData({ ...formData, is_spending_wallet: e.target.checked })}
                  />
                  <span>Spending wallet</span>
                </label>
                <p className="mt-1 text-xs text-muted">
                  Cash on hand or an e-wallet: its balance is shown but not counted in available cash or
                  projections. Topping it up counts as the expense.
                </p>
              </div>
            )}

            <div>
              <label className="label" htmlFor="account-form-currency">Account currency</label>
              <select
                id="account-form-currency"
                value={formData.currency}
                onChange={(e) => {
                  const currency = e.target.value as CurrencyCode
                  const payer = accounts.find((a) => a.id === formData.payment_account_id)
                  // A loan's paying account must be in the loan's currency.
                  const clearPayer = formData.account_type === 'loan' && !!payer && payer.currency !== currency
                  setFormData({
                    ...formData,
                    currency,
                    payment_account_id: clearPayer ? undefined : formData.payment_account_id,
                  })
                }}
                className="select-field focus-ring"
              >
                {currencyOptions.map((currency) => (
                  <option key={currency} value={currency}>
                    {currency} ({getCurrencySymbol(currency)})
                  </option>
                ))}
              </select>
            </div>
            
            <div>
              <label className="label">Initial balance</label>
              <div className="relative">
                <div className="absolute inset-y-0 left-0 pl-3 flex items-center pointer-events-none">
                  <span className="text-muted sm:text-sm">{formCurrencySymbol}</span>
                </div>
                <input
                  type="number"
                  step="0.01"
                  value={formData.balance}
                  onChange={(e) => setFormData({ ...formData, balance: parseFloat(e.target.value) || 0 })}
                  className="input-field pl-7 focus-ring"
                  placeholder="0.00"
                  required
                />
              </div>
              {formData.account_type === 'loan' && (
                <p className="mt-1 text-xs text-muted">
                  A loan's balance is negative while money is owed (for example -90000).
                </p>
              )}
              {formData.account_type === 'credit' && (
                <p className="mt-1 text-xs text-muted">
                  A credit card's balance is negative while money is owed (for example -500).
                </p>
              )}
            </div>
            
            <TagPicker
              value={formData.tag_ids}
              linkedIds={tagIdsOf(editingAccount?.tags)}
              onChange={(tag_ids) => setFormData((prev) => ({ ...prev, tag_ids }))}
              warnHousehold
            />

            <div>
              <label className="label">Description (optional)</label>
              <textarea
                value={formData.description}
                onChange={(e) => setFormData({ ...formData, description: e.target.value })}
                className="input-field focus-ring resize-none"
                rows={3}
                placeholder="Add a description for this account"
              />
            </div>
            
            {formData.account_type === 'credit' && (
              <div className="space-y-3 p-4 rounded border border-line">
                <div className="flex items-center justify-between">
                  <h3 className="text-sm font-medium text-ink">Credit card settings</h3>
                  <button
                    type="button"
                    onClick={() => setShowCreditSettings((prev) => !prev)}
                    className="tap-target inline-flex h-4 items-center gap-1 text-xs font-semibold text-ink hover:text-ink"
                  >
                    <Icon name={showCreditSettings ? 'caret-up' : 'caret-down'} />
                    {showCreditSettings ? 'Hide details' : 'Show details'}
                  </button>
                </div>

                {showCreditSettings && (
                  <div className="space-y-4">
                    <div>
                      <label className="label" htmlFor="account-card-network">Card network</label>
                      <select
                        id="account-card-network"
                        value={formData.card_network ?? ''}
                        onChange={(e) => setFormData({ ...formData, card_network: CARD_NETWORKS.find((network) => network === e.target.value) ?? null })}
                        className="select-field focus-ring"
                      >
                        <option value="">None</option>
                        {CARD_NETWORKS.map((network) => (
                          <option key={network} value={network}>{CARD_NETWORK_NAMES[network]}</option>
                        ))}
                      </select>
                    </div>

                    {sharedTarget ? (
                      <p className="text-sm text-body" data-testid="account-form-uses-limit">
                        Uses {sharedTarget.name}'s limit of {formatCurrency(sharedTarget.credit_limit ?? 0, sharedTarget.currency as CurrencyCode)}
                      </p>
                    ) : (
                    <div>
                      <label className="label">Credit limit</label>
                      <div className="relative">
                        <div className="absolute inset-y-0 left-0 pl-3 flex items-center pointer-events-none">
                          <span className="text-muted sm:text-sm">{formCurrencySymbol}</span>
                        </div>
                        <input
                          type="number"
                          step="0.01"
                          value={formData.credit_limit || ''}
                          onChange={(e) => setFormData({ ...formData, credit_limit: parseFloat(e.target.value) || undefined })}
                          className="input-field pl-7 focus-ring"
                          placeholder="0.00"
                        />
                      </div>
                    </div>
                    )}

                    <div>
                      <label className="label" id="account-shares-limit-with-label" htmlFor="account-shares-limit-with">Shares credit limit with</label>
                      <AccountSelect
                        id="account-shares-limit-with"
                        groups={accountPickerGroups(limitTargets)}
                        value={formData.shares_limit_with_account_id}
                        disabled={linkedToEditing.length > 0}
                        onChange={(id) => {
                          const target = typeof id === 'number' ? id : undefined
                          setFormData({ ...formData, shares_limit_with_account_id: target, ...(target !== undefined ? { credit_limit: undefined } : {}) })
                        }}
                        label="Shares credit limit with"
                        labelledBy="account-shares-limit-with-label"
                        dataField="shares_limit_with_account_id"
                        leading={{ label: 'None' }}
                      />
                      {linkedToEditing.length > 0 && (
                        <p className="mt-1 text-xs text-muted" data-testid="account-form-shared-with">
                          Shared with {joinNames(linkedToEditing.map((a) => a.name))}. Change it on that card.
                        </p>
                      )}
                    </div>

                    <div>
                      <label className="label" htmlFor="account-form-due-day">Due date (day of month)</label>
                      <select
                        id="account-form-due-day"
                        value={formData.due_date || ''}
                        onChange={(e) => setFormData({ ...formData, due_date: parseInt(e.target.value) || undefined })}
                        className="select-field focus-ring"
                      >
                        <option value="">Select day</option>
                        {Array.from({ length: 31 }, (_, i) => (
                          <option key={i + 1} value={i + 1}>{i + 1}</option>
                        ))}
                      </select>
                    </div>

                    <div>
                      <label className="label" htmlFor="account-form-close-day">Statement closes (day of month)</label>
                      <select
                        id="account-form-close-day"
                        value={formData.billing_cycle_start || ''}
                        onChange={(e) => setFormData({ ...formData, billing_cycle_start: parseInt(e.target.value) || undefined })}
                        className="select-field focus-ring"
                      >
                        <option value="">Select day</option>
                        {Array.from({ length: 31 }, (_, i) => (
                          <option key={i + 1} value={i + 1}>{i + 1}</option>
                        ))}
                      </select>
                      <p className="mt-1 text-xs text-muted">
                        Charges up to this day form that month's statement.
                      </p>
                    </div>

                    <div>
                      <label className="label">Days until due date</label>
                      <input
                        type="number"
                        min={1}
                        max={90}
                        value={formData.days_until_due_date}
                        onChange={(e) => {
                          const value = parseInt(e.target.value, 10)
                          setFormData({
                            ...formData,
                            days_until_due_date: Number.isNaN(value) ? 21 : value,
                          })
                        }}
                        className="input-field focus-ring"
                        placeholder="21"
                      />
                      <p className="mt-1 text-xs text-muted">
                        {statementSummary ?? 'Default is 21 days after the statement date.'}
                      </p>
                    </div>

                    <div className="pt-2 border-t border-line">
                      <p className="text-sm font-medium text-body">Statement payment</p>
                      <p className="mt-1 text-xs text-muted">
                        Where the forecast expects this card's statement to be paid from.
                      </p>
                    </div>

                    <div>
                      <label className="label" id="account-form-paid-from-label" htmlFor="account-form-paid-from">Paid from</label>
                      <AccountSelect
                        id="account-form-paid-from"
                        groups={accountPickerGroups(fundingAccounts)}
                        value={formData.payment_account_id}
                        onChange={(id) => setFormData({ ...formData, payment_account_id: typeof id === 'number' ? id : undefined })}
                        label="Paid from"
                        labelledBy="account-form-paid-from-label"
                        dataField="payment_account_id"
                        leading={{ label: 'Not set' }}
                        stored={storedRoute('payment_account_id', fundingAccounts)}
                      />
                    </div>

                    <div>
                      <label className="label" id="account-form-overflow-to-label" htmlFor="account-form-overflow-to">Overflow to</label>
                      <AccountSelect
                        id="account-form-overflow-to"
                        groups={accountPickerGroups(overflowAccounts)}
                        value={formData.payment_overflow_account_id}
                        onChange={(id) => setFormData({ ...formData, payment_overflow_account_id: typeof id === 'number' ? id : undefined })}
                        disabled={!formData.payment_account_id}
                        label="Overflow to"
                        labelledBy="account-form-overflow-to-label"
                        dataField="payment_overflow_account_id"
                        leading={{ label: 'Not set' }}
                        stored={storedRoute('payment_overflow_account_id', overflowAccounts)}
                      />
                      <p className="mt-1 text-xs text-muted">
                        Used when "Paid from" can't cover the statement on its own.
                      </p>
                    </div>

                    {(!editingAccount || editingAccount.permissions.can_edit_settings) && (
                      <MinimumDueRuleFields
                        rule={ruleDraft}
                        presets={presets ?? []}
                        currency={formData.currency as CurrencyCode}
                        onChange={setRuleDraft}
                      />
                    )}
                  </div>
                )}
              </div>
            )}

            {formData.account_type === 'loan' && (
              <fieldset className="space-y-4 p-4 rounded border border-line">
                <legend className="px-1 text-sm font-medium text-ink">Loan terms</legend>

                <div>
                  <label className="label">Kind</label>
                  <select
                    value={formData.loan_kind ?? 'personal'}
                    onChange={(e) => {
                      const kind = e.target.value as LoanKind
                      setFormData({
                        ...formData,
                        loan_kind: kind,
                        loan_amortization: amortizationTouched
                          ? formData.loan_amortization
                          : defaultAmortization(kind),
                      })
                    }}
                    className="select-field focus-ring"
                  >
                    <option value="personal">Personal</option>
                    <option value="auto">Auto</option>
                    <option value="home">Home</option>
                  </select>
                </div>

                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="label">Annual rate (%)</label>
                    <input
                      type="number"
                      step="0.0001"
                      min={0}
                      max={100}
                      value={formData.loan_annual_rate ?? ''}
                      onChange={(e) => setFormData({ ...formData, loan_annual_rate: e.target.value === '' ? undefined : parseFloat(e.target.value) })}
                      className="input-field focus-ring"
                      placeholder="6.5"
                    />
                  </div>
                  <div>
                    <label className="label">Term (months)</label>
                    <input
                      type="number"
                      min={1}
                      max={600}
                      value={formData.loan_term_months ?? ''}
                      onChange={(e) => setFormData({ ...formData, loan_term_months: parseInt(e.target.value) || undefined })}
                      className="input-field focus-ring"
                      placeholder="60"
                    />
                  </div>
                </div>

                <div>
                  <label className="label">Payment amount</label>
                  <div className="relative">
                    <div className="absolute inset-y-0 left-0 pl-3 flex items-center pointer-events-none">
                      <span className="text-muted sm:text-sm">{formCurrencySymbol}</span>
                    </div>
                    <input
                      type="number"
                      step="0.01"
                      min={0}
                      value={formData.loan_payment_amount ?? ''}
                      onChange={(e) => setFormData({ ...formData, loan_payment_amount: parseFloat(e.target.value) || undefined })}
                      className="input-field pl-7 focus-ring"
                      placeholder="0.00"
                    />
                  </div>
                </div>

                <div>
                  <label className="label">First payment date</label>
                  <input
                    type="date"
                    value={formData.loan_first_payment_date ?? ''}
                    onChange={(e) => setFormData({ ...formData, loan_first_payment_date: e.target.value || undefined })}
                    className="input-field focus-ring"
                  />
                </div>

                <div>
                  <label className="label">Amortization</label>
                  <select
                    value={formData.loan_amortization ?? defaultAmortization(formData.loan_kind ?? 'personal')}
                    onChange={(e) => {
                      setAmortizationTouched(true)
                      setFormData({ ...formData, loan_amortization: e.target.value as LoanAmortization })
                    }}
                    className="select-field focus-ring"
                  >
                    <option value="fixed">Fixed (the bank's schedule)</option>
                    <option value="reduce_term">Reduce term (extra principal shortens the loan)</option>
                  </select>
                </div>

                <div>
                  <label className="label">Payments already made</label>
                  <input
                    type="number"
                    min={0}
                    value={formData.loan_payments_made_offset ?? ''}
                    onChange={(e) => setFormData({ ...formData, loan_payments_made_offset: e.target.value === '' ? undefined : parseInt(e.target.value) })}
                    className="input-field focus-ring"
                    placeholder="0"
                  />
                  <p className="mt-1 text-xs text-muted">
                    Scheduled payments made before this loan was tracked here. Payments recorded here are counted on top.
                  </p>
                  {formData.loan_payments_made_offset === undefined &&
                    !!formData.loan_first_payment_date &&
                    formData.loan_first_payment_date < todayInput() && (
                      <p className="mt-1 text-xs text-warn">
                        The first payment date is in the past: with no payments already made, every due date
                        from then until today will show as overdue.
                      </p>
                    )}
                </div>

                <div>
                  <label className="label" id="account-loan-paid-from-label">Paid from</label>
                  <AccountSelect
                    groups={accountPickerGroups(loanFundingAccounts)}
                    value={formData.payment_account_id}
                    onChange={(id) => setFormData({ ...formData, payment_account_id: typeof id === 'number' ? id : undefined })}
                    label="Paid from"
                    labelledBy="account-loan-paid-from-label"
                    dataField="payment_account_id"
                    leading={{ label: 'Not set' }}
                    stored={storedRoute('payment_account_id', loanFundingAccounts)}
                  />
                  <p className="mt-1 text-xs text-muted">
                    The account each payment is expected to leave in the forecast, in the loan's currency.
                    Without it (or a payment amount) the loan adds no payable.
                  </p>
                </div>
              </fieldset>
            )}

            {(!editingAccount || editingAccount.permissions.can_delete) && (
            <AccountStatusSwitch
              active={formData.is_active}
              onToggle={() => setFormData((prev) => ({ ...prev, is_active: !prev.is_active }))}
            />
            )}

            {saveError && (
              <p className="text-sm text-danger" role="alert" data-testid="account-save-error">
                {saveError}
              </p>
            )}
            
            <div className="flex space-x-3 pt-6 border-t border-line">
              <Button
                variant="primary"
                type="submit"
                pending={formSave.saving}
                data-testid="account-form-submit"
                className="flex-1 w-full sm:w-auto py-3 px-4 text-base"
              >
                {editingAccount ? 'Update account' : 'Create account'}
              </Button>
              <Button
                variant="quiet"
                onClick={held.close}
                className="flex-1 w-full sm:w-auto py-3 px-4 text-base"
              >
                Cancel
              </Button>
            </div>
          </form>
      </Dialog>

      {closeDayStep && (
        <CloseDayDialog
          accountId={closeDayStep.account.id}
          newDay={closeDayStep.day}
          onApplied={() => closeDayApplied(closeDayStep)}
          onPlain={() => {
            setCloseDayStep(null)
            void saveAccount(closeDayStep.account)
          }}
          onCancel={() => setCloseDayStep(null)}
        />
      )}
    </>
  )
}
