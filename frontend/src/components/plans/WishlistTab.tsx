import { useEffect, useId, useMemo, useRef, useState } from 'react'
import { useDispatch } from 'react-redux'
import { accountPickerGroups } from '@tally-trace/shared'
import type { WishlistFreeFlowRow, WishlistPaymentPlan } from '@tally-trace/shared'
import { useAuth } from '../../contexts/AuthContext'
import { useConfirm } from '../../hooks/useConfirm'
import { useToast } from '../../hooks/useToast'
import { apiErrorMessage } from '../../utils/apiError'
import {
  accountingApi,
  useGetAccountsQuery,
  useGetWishlistQuery,
  useGetWishlistPlanQuery,
  useCreateWishlistItemMutation,
  useUpdateWishlistItemMutation,
  useDeleteWishlistItemMutation,
} from '../../store/api'
import { LoadFailed, Outline, RefreshNotice } from '../Kept'
import { useKept } from '../../hooks/useKept'
import { useFirstRead } from '../../hooks/useFirstRead'
import type { AppDispatch } from '../../store'
import { viewKey } from '../../store/visitCache'
import type { WishlistItem, WishlistItemPriority } from '../../store/api'
import { formatCurrency, getCurrencySymbol, CurrencyCode, CURRENCY_CONFIGS } from '../../utils/currency'
import { Button } from '../Button'
import { Icon } from '../Icon'
import { AccountSelect } from '../AccountSelect'
import { Dialog } from '../Dialog'
import { DialogHead } from '../DialogHead'
import { FAILED_NOTE, PanelMessage } from '../PanelMessage'
import { SectionIntro } from '../SectionIntro'
import { SegmentedControl } from '../SegmentedControl'
import { Select } from '../Select'
import { useUnsaved } from '../unsaved'
import { useSaving } from '../../hooks/useSaving'
import { WishlistDetails } from './WishlistDetails'
import { WishlistRow } from './WishlistRow'

const MONTHS_MIN = 2
const MONTHS_MAX = 60

const RECURRING_LINK = { label: 'Open Recurring', to: '/allocations?tab=recurring' }

const PAYMENT_OPTIONS = [
  { value: 'full' as const, label: 'Full' },
  { value: 'installment' as const, label: 'Installments' },
]

/** A want's level; Critical is the other choice, an urgent need (STU-791). */
const WANT_OPTIONS = [
  { value: 'high' as const, label: 'High' },
  { value: 'medium' as const, label: 'Medium' },
  { value: 'low' as const, label: 'Low' },
]

// What a currency row says when it has no figures, as the API words it (`free_flow.py`, `wishlist_projection.py`).
const NOT_ESTIMATED_TEXT = 'Needs one full month of history'
const INCOMPLETE_TEXT = 'Money in more than one currency is involved, so this cannot be estimated yet'
const noProjectionText = (currency: string) => `No projected income or expenses in ${currency}, so this can't be judged yet.`

/** Ends once no read of the wishlist is out, however the last one ends. A save's own read is out as its answer lands. */
const wishlistRead = async (dispatch: AppDispatch): Promise<void> => {
  const out = () => dispatch(accountingApi.util.getRunningQueriesThunk()).filter((read) => read.queryCacheKey.startsWith('getWishlist('))
  // One that was out before the save is made once more when it ends (`readAgain`), so look again after each.
  for (let reads = out(); reads.length > 0; reads = out()) await Promise.all(reads)
}

const PURCHASE_NOTE = 'Marking an item purchased does not record the payment. Its estimate moves only once you record the transaction.'

/** One of the list's parts, in the order they show. */
interface Section {
  key: 'urgent' | 'wants' | 'installments' | 'purchased'
  title: string
  note: string | null
  items: WishlistItem[]
}

/** The months of history a figure rests on, when it is a short sample: "based on your last 4 full months". */
const sampleNote = (months: number): string | null =>
  months >= 1 && months < 12 ? `Based on your last ${months} full month${months === 1 ? '' : 's'}` : null

type FormState = {
  name: string
  estimated_cost: number
  currency: CurrencyCode
  priority: WishlistItemPriority
  url: string
  notes: string
  target_date: string
  /** 0 is no account. */
  account_id: number
  payment_plan: WishlistPaymentPlan
  /** Kept as typed; read as a whole number from 2 to 60 on save. */
  installment_months: string
}

export interface WishlistPanelProps {
  /** Whether the add form is open. The page owns this, so its header button and the empty state open the same form. */
  createOpen: boolean
  /** Asks the page to open the add form (the empty state's action). */
  onCreateOpen: () => void
  /** Called when the add form closes, after a cancel or a successful save. */
  onCreateClose: () => void
  /** The page holds this choice in its address (STU-971). */
  showPurchased: boolean
  onShowPurchased: (show: boolean) => void
  /**
   * When provided, each item gets quick actions to spin up an allocation from it
   * (a budget envelope or a savings target). Used by the Allocations page tab;
   * omitted on the standalone route, where the actions are hidden.
   */
  onCreateAllocationFromItem?: (item: WishlistItem, kind: 'budget' | 'savings') => void
}

export function WishlistPanel({ createOpen, onCreateOpen, onCreateClose, showPurchased, onShowPurchased, onCreateAllocationFromItem }: WishlistPanelProps) {
  const { user, isAuthenticated } = useAuth()
  const defaultCurrency = (user?.default_currency as CurrencyCode) || 'PHP'
  const currencyOptions = useMemo(() => Object.keys(CURRENCY_CONFIGS) as CurrencyCode[], [])

  const [editing, setEditing] = useState<WishlistItem | null>(null)
  const emptyForm: FormState = { name: '', estimated_cost: 0, currency: defaultCurrency, priority: 'medium', url: '', notes: '', target_date: '', account_id: 0, payment_plan: 'full', installment_months: '' }
  const [form, setForm] = useState<FormState>(emptyForm)

  const wishlistArgs = showPurchased ? undefined : { is_purchased: false }
  // Read again on a return to the page, not on a switch of tabs within it.
  const skip = !isAuthenticated
  const firstList = useFirstRead(viewKey('wishlist', wishlistArgs))
  const firstPlan = useFirstRead('wishlist/plan')
  const firstAccounts = useFirstRead('wishlist/accounts')
  const wishlistView = useKept(viewKey('wishlist', wishlistArgs), useGetWishlistQuery(wishlistArgs, { skip, refetchOnMountOrArgChange: firstList }))
  const items = wishlistView.data
  const planView = useKept(viewKey('wishlist/plan'), useGetWishlistPlanQuery(undefined, { skip, refetchOnMountOrArgChange: firstPlan }))
  const plan = planView.data
  // The person's own currency leads.
  const flowRows = [...(plan?.net_flow ?? [])].sort((a, b) => Number(b.currency === defaultCurrency) - Number(a.currency === defaultCurrency))
  const payArgs = { is_active: true, limit: 100 }
  const accountsView = useKept(viewKey('accounts', payArgs), useGetAccountsQuery(payArgs, { skip, refetchOnMountOrArgChange: firstAccounts }))
  const accountsPage = accountsView.data
  // The API takes any account the caller can add records to (owner, admin or editor; `can_add_transactions`, as the
  // recurring form's writable accounts), never a loan; an installment is paid from a card.
  const payAccounts = useMemo(
    () => (accountsPage?.items ?? []).filter((a) => a.permissions.can_add_transactions && a.account_type !== 'loan'),
    [accountsPage],
  )
  const cardAccounts = useMemo(() => payAccounts.filter((a) => a.account_type === 'credit'), [payAccounts])
  const accountName = (id?: number | null) => payAccounts.find((a) => a.id === id)?.name
  const [saveError, setSaveError] = useState<string | null>(null)
  // Why each item could not be marked as purchased, by its id.
  const [purchaseErrors, setPurchaseErrors] = useState<ReadonlyMap<number, string>>(new Map())
  const setPurchaseError = (id: number, message: string | null) =>
    setPurchaseErrors((errors) => {
      const next = new Map(errors)
      if (message === null) next.delete(id)
      else next.set(id, message)
      return next
    })
  // The items being marked as purchased. The ref turns away a second press before anything has been drawn.
  const sending = useRef(new Set<number>())
  const [purchasing, setPurchasing] = useState<ReadonlySet<number>>(new Set())
  const [openedId, setOpenedId] = useState<number | null>(null)
  const showToast = useToast()
  const dispatch = useDispatch<AppDispatch>()
  const [createItem] = useCreateWishlistItemMutation()
  const [updateItem] = useUpdateWishlistItemMutation()
  const [deleteItem] = useDeleteWishlistItemMutation()
  const askConfirm = useConfirm()

  // The form shows for an add (the page's `createOpen`) or an edit. Each time the page opens the add form it starts
  // fresh: the defaults, and no error from an earlier save.
  const [wasCreateOpen, setWasCreateOpen] = useState(false)
  if (createOpen !== wasCreateOpen) {
    setWasCreateOpen(createOpen)
    if (createOpen) {
      setEditing(null)
      setSaveError(null)
      setForm({ ...emptyForm, currency: defaultCurrency })
    }
  }
  const isModalOpen = createOpen || editing !== null
  const formSave = useSaving(isModalOpen)
  const formTitleId = useId()
  // Each time the form opens or closes starts a new session; a save that finishes after its session ended changes nothing.
  const sessionRef = useRef(0)
  useEffect(() => {
    sessionRef.current += 1
  }, [createOpen])

  const closeModal = () => {
    sessionRef.current += 1
    setSaveError(null)
    setEditing(null)
    setForm({ ...emptyForm, currency: defaultCurrency })
    onCreateClose()
  }
  const held = useUnsaved({ values: form, onClose: closeModal, safe: formSave.saving })

  const openEdit = (item: WishlistItem) => {
    sessionRef.current += 1
    setEditing(item)
    setForm({
      name: item.name,
      estimated_cost: item.estimated_cost,
      currency: (item.currency as CurrencyCode) || defaultCurrency,
      priority: item.priority,
      url: item.url || '',
      notes: item.notes || '',
      target_date: item.target_date ? item.target_date.slice(0, 10) : '',
      account_id: item.account_id ?? 0,
      payment_plan: item.payment_plan,
      installment_months: item.installment_months != null ? String(item.installment_months) : '',
    })
  }

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault()
    void formSave.save(saveItem)
  }

  const saveItem = async () => {
    const payload: Partial<WishlistItem> = {
      name: form.name,
      estimated_cost: form.estimated_cost,
      currency: form.currency,
      priority: form.priority,
      url: form.url || undefined,
      notes: form.notes || undefined,
      target_date: form.target_date || undefined,
      account_id: form.account_id || null,
      payment_plan: form.payment_plan,
      installment_months: form.payment_plan === 'installment' ? parseInt(form.installment_months, 10) : null,
    }
    setSaveError(null)
    const session = sessionRef.current
    try {
      if (editing) {
        const saved = await updateItem({ id: editing.id, data: payload }).unwrap()
        // Switching a purchased item to Installments creates its card installment in this request; the notice says so.
        if (saved.notice) showToast(saved.notice)
      } else await createItem(payload).unwrap()
      if (session === sessionRef.current) closeModal()
    } catch (err) {
      if (session !== sessionRef.current) return
      // A refusal (a locked field once the installment exists, a card that cannot take it) shows in the form, with the API's reason.
      setSaveError(apiErrorMessage(err) || 'Could not save the wishlist item.')
    }
  }

  const togglePurchased = async (item: WishlistItem) => {
    if (item.is_purchased) {
      // Un-marking never undoes the card installment the purchase created, so say so before it runs.
      await askConfirm({
        title: 'Mark as not purchased?',
        message: item.installment_entry_id
          ? `"${item.name}" goes back on your wishlist. Its card installment keeps running in Recurring; delete it there if this purchase did not happen.`
          : `"${item.name}" goes back on your wishlist.`,
        link: item.installment_entry_id ? RECURRING_LINK : undefined,
        confirmLabel: 'Mark as not purchased',
        pendingLabel: 'Saving…',
        tone: 'default',
        action: async () => {
          const saved = await updateItem({ id: item.id, data: { is_purchased: false } }).unwrap()
          if (saved.notice) showToast(saved.notice)
        },
        errorFallback: 'Could not mark the item as not purchased.',
      })
      return
    }
    if (sending.current.has(item.id)) return
    sending.current.add(item.id)
    setPurchasing(new Set(sending.current))
    setPurchaseError(item.id, null)
    try {
      const saved = await updateItem({ id: item.id, data: { is_purchased: true } }).unwrap()
      if (saved.notice) showToast(saved.notice)
      setOpenedId((open) => (open === item.id ? null : open))
      // Until the list has been read again its row is the old one, which would offer the purchase again.
      await wishlistRead(dispatch)
    } catch (err) {
      // A refusal (no exchange rate for the installment, say) leaves the item unpurchased; its reason shows on the item.
      setPurchaseError(item.id, apiErrorMessage(err) || 'Could not mark the item as purchased.')
    } finally {
      sending.current.delete(item.id)
      setPurchasing(new Set(sending.current))
    }
  }

  const handleDelete = async (item: WishlistItem) => {
    // The delete runs from the dialog, so a refusal stays there with the server's reason.
    await askConfirm({
      title: 'Delete wishlist item?',
      message: `Delete "${item.name}" from your wishlist?`,
      confirmLabel: 'Delete item',
      action: async () => {
        await deleteItem(item.id).unwrap()
        setPurchaseError(item.id, null)
      },
      errorFallback: 'Could not delete the wishlist item.',
    })
  }

  const formSymbol = getCurrencySymbol(form.currency)
  const isInstallment = form.payment_plan === 'installment'
  const accountChoices = isInstallment ? cardAccounts : payAccounts
  // Once marking the item purchased created its card installment, the API refuses payment changes.
  const paymentLocked = editing?.installment_entry_id != null

  // Today's order: what is needed, what is wanted, what a card pays monthly, and last what has been bought.
  const sections: Section[] = [
    { key: 'urgent', title: 'Urgent needs', note: 'Bought when you need them, ahead of your savings.', items: [] },
    { key: 'wants', title: 'Wants', note: 'Saved for from what is left after your savings, in priority order.', items: [] },
    { key: 'installments', title: 'Paid by installments', note: 'Paid monthly on a card, so they are not saved up for.', items: [] },
    { key: 'purchased', title: 'Purchased', note: null, items: [] },
  ]
  for (const item of items ?? []) {
    const at = item.is_purchased ? 3 : item.payment_plan === 'installment' ? 2 : item.priority === 'critical' ? 0 : 1
    sections[at].items.push(item)
  }
  // The plan is read on its own, so it can be about the item as it was before an edit: then it says nothing of this one.
  const plannedOf = (item: WishlistItem) =>
    item.is_purchased || item.payment_plan === 'installment'
      ? undefined
      : plan?.items.find((p) => p.item_id === item.id && p.estimated_cost === item.estimated_cost && (p.currency ?? item.currency) === item.currency)
  const accountOf = (item: WishlistItem) => payAccounts.find((a) => a.id === item.account_id)
  const errorOf = (item: WishlistItem) => purchaseErrors.get(item.id) ?? null
  const flowOf = (item: WishlistItem) => flowRows.find((row) => row.currency === (plannedOf(item)?.currency ?? item.currency))
  // Read from the list, so that it is up to date and closes when it leaves the list.
  const opened = openedId === null ? undefined : items?.find((item) => item.id === openedId)
  /** Closes the item first, so that what opens next is alone. */
  const leave = (then: () => void) => () => {
    setOpenedId(null)
    then()
  }
  const planFailed = plan === undefined && (planView.failed || planView.refused)
  const listFailed = items === undefined && (wishlistView.failed || wishlistView.refused)

  return (
    <div className="space-y-6">
      <div className="space-y-1">
        <SectionIntro
          title="Wishlist"
          description="Urgent needs first, then everything else."
        />
        <p className="text-sm text-muted" data-testid="purchase-note">{PURCHASE_NOTE}</p>
      </div>

      {/* Filter */}
      <div className="flex items-center justify-end">
        <label className="tap-target inline-flex items-center gap-2 text-sm text-body">
          <input type="checkbox" checked={showPurchased} onChange={(e) => onShowPurchased(e.target.checked)} className="border-line" />
          Show purchased
        </label>
      </div>

      <RefreshNotice of={[wishlistView, planView, accountsView]} />
      <div className="card" data-testid="wishlist-panel">
        {planFailed ? (
          <LoadFailed message="Couldn't load your wishlist plan" onRetry={planView.retry} retrying={planView.retrying} stays className="border-b border-line p-4" testId="wishlist-plan-failed" />
        ) : (
          plan && flowRows.length > 0 && (
            <div className="space-y-4 border-b border-line p-4" data-testid="wishlist-figures">
              {flowRows.map((row, index) => <FlowSummary key={row.currency} row={row} main={index === 0} showCurrency={flowRows.length > 1} />)}
            </div>
          )
        )}

        {listFailed ? (
          <PanelMessage
            failed
            icon="warning"
            title="Couldn't load your wishlist"
            note={FAILED_NOTE}
            action={{ label: 'Try again', variant: 'secondary', onClick: wishlistView.retry, pending: wishlistView.retrying, testId: 'wishlist-retry' }}
            testId="wishlist-error"
          />
        ) : !items ? (
          <Outline label="Loading your wishlist" className="p-4" />
        ) : items.length === 0 ? (
          <PanelMessage icon="wishlist" title="Nothing on the list" note="Park something you want and see when it fits." action={{ label: 'Add an item', onClick: onCreateOpen }} testId="wishlist-empty" />
        ) : (
          sections.filter((section) => section.items.length > 0).map(({ key, title, note, items: rows }) => (
            <section key={key} className="border-line not-first:border-t" aria-labelledby={`plan-${key}-heading`} data-testid={`plan-${key}`}>
              <div className="border-b border-line bg-sunken px-3 py-1.5 text-body md:px-4">
                <h3 id={`plan-${key}-heading`} className="text-sm font-medium">{title}</h3>
                {note && <p className="text-xs">{note}</p>}
              </div>
              <ul className="divide-y divide-line">
                {rows.map((item) => (
                  <WishlistRow
                    key={item.id}
                    item={item}
                    account={accountOf(item)}
                    planned={plannedOf(item)}
                    saving={purchasing.has(item.id)}
                    error={openedId === item.id ? null : errorOf(item)}
                    onOpen={() => setOpenedId(item.id)}
                    onTogglePurchased={() => void togglePurchased(item)}
                  />
                ))}
              </ul>
            </section>
          ))
        )}
      </div>

      {opened && (
        <WishlistDetails
          key={opened.id}
          item={opened}
          list={wishlistView}
          account={accountOf(opened)}
          planned={plannedOf(opened)}
          flow={flowOf(opened)}
          saving={purchasing.has(opened.id)}
          error={errorOf(opened)}
          onClose={() => setOpenedId(null)}
          onTogglePurchased={opened.is_purchased ? leave(() => void togglePurchased(opened)) : () => void togglePurchased(opened)}
          onEdit={leave(() => openEdit(opened))}
          onDelete={leave(() => void handleDelete(opened))}
          onCreateAllocation={onCreateAllocationFromItem && ((kind) => leave(() => onCreateAllocationFromItem(opened, kind))())}
        />
      )}

      {/* Create/Edit modal */}
      {isModalOpen && (
        <Dialog values={held} closesOutside aria-labelledby={formTitleId} className="p-6">
              <DialogHead className="flex items-center justify-between mb-6">
                <h2 id={formTitleId} className="text-xl font-semibold text-ink">{editing ? 'Edit item' : 'Add item'}</h2>
                <button onClick={held.close} className="tap-target text-muted hover:text-body" aria-label="Close wishlist modal">
                  <Icon name="close" />
                </button>
              </DialogHead>
              <form onSubmit={handleSubmit} className="space-y-5">
                <div>
                  <label className="label">Name</label>
                  <input type="text" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} className="input-field focus-ring" placeholder="What are you saving for?" required />
                </div>
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="label">Estimated cost</label>
                    <div className="relative">
                      <div className="absolute inset-y-0 left-0 pl-3 flex items-center pointer-events-none"><span className="text-muted sm:text-sm">{formSymbol}</span></div>
                      <input type="number" step="0.01" min="0" value={form.estimated_cost} onChange={(e) => setForm({ ...form, estimated_cost: parseFloat(e.target.value) || 0 })} disabled={paymentLocked} className="input-field pl-7 focus-ring" placeholder="0.00" required />
                    </div>
                  </div>
                  <div>
                    <Select
                      label="Currency"
                      labelClassName="label"
                      id="wishlist-currency"
                      value={form.currency}
                      onChange={(picked) => setForm({ ...form, currency: picked as CurrencyCode })}
                      choices={currencyOptions.map((c) => ({ value: c, label: `${c} (${getCurrencySymbol(c)})` }))}
                      disabled={paymentLocked}
                      className="select-field focus-ring"
                    />
                  </div>
                </div>
                <fieldset className="space-y-2" data-testid="wishlist-priority">
                  <legend className="label">Priority</legend>
                  <label className={`flex items-start gap-3 rounded border p-3 ${form.priority === 'critical' ? 'border-danger' : 'border-line'}`}>
                    <input type="radio" name="wishlist-priority" checked={form.priority === 'critical'} onChange={() => setForm({ ...form, priority: 'critical' })} className="mt-1" />
                    <span className="flex flex-col gap-0.5">
                      <span className="text-sm font-semibold text-ink">Critical</span>
                      <span className="text-sm text-muted">An urgent need. It comes before your savings.</span>
                    </span>
                  </label>
                  <div className={`rounded border p-3 space-y-2 ${form.priority !== 'critical' ? 'border-ink' : 'border-line'}`}>
                    <label className="flex items-start gap-3 max-md:min-h-11">
                      <input
                        type="radio"
                        name="wishlist-priority"
                        checked={form.priority !== 'critical'}
                        onChange={() => setForm({ ...form, priority: form.priority === 'critical' ? 'medium' : form.priority })}
                        className="mt-1"
                      />
                      <span className="flex flex-col gap-0.5">
                        <span className="text-sm font-semibold text-ink">A want</span>
                        <span className="text-sm text-muted">Saved for after your savings, in this order.</span>
                      </span>
                    </label>
                    <SegmentedControl
                      className="flex flex-wrap gap-2 pl-7"
                      aria-label="How much you want it"
                      options={WANT_OPTIONS}
                      value={form.priority}
                      onChange={(priority) => setForm({ ...form, priority })}
                      segmentClassName="px-3 py-1 text-sm"
                    />
                  </div>
                </fieldset>
                <div>
                  <label className="label" htmlFor="wishlist-target-date">Target date (optional)</label>
                  <input id="wishlist-target-date" type="date" value={form.target_date} onChange={(e) => setForm({ ...form, target_date: e.target.value })} className="input-field focus-ring" />
                </div>
                <fieldset className="space-y-3" disabled={paymentLocked} data-testid="wishlist-payment">
                  <div>
                    <label className="label" id="wishlist-pay-from-label" htmlFor="wishlist-pay-from">Pay from</label>
                    <AccountSelect
                      id="wishlist-pay-from"
                      groups={accountPickerGroups(accountChoices)}
                      value={form.account_id || undefined}
                      onChange={(id) => setForm({ ...form, account_id: id === undefined ? 0 : Number(id) })}
                      disabled={paymentLocked}
                      label="Pay from"
                      labelledBy="wishlist-pay-from-label"
                      testId="wishlist-pay-from"
                      leading={{ label: isInstallment ? 'Select a credit card' : 'No account' }}
                      stored={
                        form.account_id !== 0 && !accountChoices.some((a) => a.id === form.account_id)
                          ? { label: accountName(form.account_id) ?? `Account ${form.account_id}` }
                          : undefined
                      }
                    />
                  </div>
                  <div>
                    <span className="label" id="wishlist-payment-label">Payment</span>
                    <SegmentedControl
                      className="mt-1 flex flex-wrap gap-2"
                      aria-labelledby="wishlist-payment-label"
                      options={PAYMENT_OPTIONS}
                      value={form.payment_plan}
                      onChange={(plan) =>
                        setForm({
                          ...form,
                          payment_plan: plan,
                          // An installment is a card installment, so a non-card account cannot stay chosen.
                          account_id: plan === 'installment' && !cardAccounts.some((a) => a.id === form.account_id) ? 0 : form.account_id,
                        })
                      }
                      segmentClassName="px-4 py-2 text-sm"
                    />
                  </div>
                  {isInstallment && (
                    <div>
                      <label className="label" htmlFor="wishlist-months">Months</label>
                      <input
                        id="wishlist-months"
                        type="number"
                        inputMode="numeric"
                        step="1"
                        min={MONTHS_MIN}
                        max={MONTHS_MAX}
                        value={form.installment_months}
                        onChange={(e) => setForm({ ...form, installment_months: e.target.value })}
                        className="input-field focus-ring"
                        placeholder={`${MONTHS_MIN} to ${MONTHS_MAX}`}
                        required
                      />
                    </div>
                  )}
                  {paymentLocked && (
                    <p className="text-sm text-muted">This item's card installment was created, so its price, currency and payment are fixed here. Change the installment in Recurring instead.</p>
                  )}
                </fieldset>
                <div>
                  <label className="label">Link (optional)</label>
                  <input type="url" value={form.url} onChange={(e) => setForm({ ...form, url: e.target.value })} className="input-field focus-ring" placeholder="https://..." />
                </div>
                <div>
                  <label className="label">Notes (optional)</label>
                  <textarea value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} className="input-field focus-ring resize-none" rows={2} placeholder="Any details" />
                </div>
                {saveError && <p role="alert" className="text-sm text-danger" data-testid="wishlist-save-error">{saveError}</p>}
                <div className="flex space-x-3 pt-6 border-t border-line">
                  <Button variant="primary" type="submit" pending={formSave.saving} className="flex-1 py-3 px-4 text-base">{editing ? 'Update' : 'Add'}</Button>
                  <Button variant="quiet" onClick={held.close} className="flex-1 py-3 px-4 text-base">Cancel</Button>
                </div>
              </form>
        </Dialog>
      )}
    </div>
  )
}


/** One currency's three monthly figures, or why there are none, and what the figures rest on. What is free leads. */
function FlowSummary({ row, main, showCurrency }: { row: WishlistFreeFlowRow; main: boolean; showCurrency: boolean }) {
  const currency = row.currency as CurrencyCode
  const money = (n: number | null) => (n == null ? '—' : formatCurrency(n, currency))
  const sample = sampleNote(row.sample_months)
  const status =
    row.status === 'not_estimated' ? NOT_ESTIMATED_TEXT
    : row.status === 'incomplete' ? INCOMPLETE_TEXT
    : row.status === 'no_projection' ? noProjectionText(row.currency)
    : null
  const shortfall = row.status === 'ok' && row.shortfall != null && row.shortfall > 0 ? row.shortfall : null
  return (
    <div className="space-y-2" data-testid={`flow-${row.currency}`}>
      <p className="text-xs text-muted">{showCurrency ? `${row.currency} \u00b7 per month` : 'Per month'}</p>
      {row.status === 'ok' ? (
        <dl className="grid grid-cols-2 gap-4 sm:grid-cols-3">
          <div className="min-w-0" data-testid="flow-net">
            <dt className="text-sm text-muted">Net flow</dt>
            <dd className="text-base font-semibold break-words text-ink">{money(row.net_flow)}</dd>
            <p className="text-xs text-muted">Income less spending</p>
          </div>
          <div className="min-w-0" data-testid="flow-kept">
            <dt className="text-sm text-muted">For saving</dt>
            <dd className="text-base font-semibold break-words text-ink">{money(row.reserved)}</dd>
            <p className="text-xs text-muted">Saved and needed by your goals</p>
          </div>
          <div className="min-w-0 max-sm:order-first max-sm:col-span-2" data-testid="flow-free">
            <dt className="text-sm text-muted">Free for the wishlist</dt>
            <dd className={`font-semibold break-words text-ink ${main ? 'text-2xl' : 'text-lg'}`}>{money(row.free_flow)}</dd>
            <p className="text-xs text-muted">What is left over</p>
          </div>
        </dl>
      ) : (
        status && <p className="text-sm text-warn" data-testid="flow-status">{status}</p>
      )}
      {shortfall != null && (
        <p className="text-sm text-warn" data-testid="flow-shortfall">
          Net flow is {formatCurrency(shortfall, currency)} a month short of what you keep for saving, so nothing is free for the wishlist.
        </p>
      )}
      {sample && <p className="text-sm text-muted" data-testid="flow-sample">{sample}</p>}
    </div>
  )
}
