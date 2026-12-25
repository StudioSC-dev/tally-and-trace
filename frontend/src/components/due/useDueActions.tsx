import { useCallback, useEffect, useState } from 'react'
import type { ReactNode } from 'react'
import { useDispatch, useSelector } from 'react-redux'
import { useNavigate } from '@tanstack/react-router'
import { canArchive, canUnarchive, readDueChanged } from '@tally-trace/shared'
import type { BudgetEntry, EntryDue, Transaction } from '@tally-trace/shared'
import type { AppDispatch, RootState } from '../../store'
import { outboxActions } from '../../store/outbox'
import { CARD_PAY_FORM } from '../../store/outboxForms'
import type { CardPayDraft } from '../../store/outboxForms'
import { apiErrorMessage } from '../../utils/apiError'
import { CardPayDialog } from '../CardPayDialog'
import type { CardDue, CardPayRestore } from '../CardPayDialog'
import { useOccurrenceDialogs } from '../transactions/useOccurrenceDialogs'
import type { DueSaveState } from './DueButton'
import { DueDetails } from './DueDetails'
import { DueEntryRead } from './DueEntryRead'
import { DUE_CHOICES } from './dueItemParts'
import type { DueAction, DueItem } from './dueItem'
import { paysItem } from './dueSaves'

/** What a page lets a person do to the recurring entry behind an item. A page that leaves one out doesn't offer it. */
export interface DueEntryActions {
  edit: (entry: BudgetEntry) => void
  turnOffAutoPost: (entry: BudgetEntry) => Promise<void>
  /** Put it away, or bring it back. */
  archive: (entry: BudgetEntry, away: boolean) => Promise<void>
  /** Which of these is under way for the entry. */
  busy: (entry: BudgetEntry) => 'auto-post' | 'archive' | null
}

export interface DueHost {
  /** The list is being read again: nothing may be recorded from what is about to change. */
  waits: (item: DueItem) => boolean
  stateOf: (item: DueItem) => DueSaveState
  /** What the list shows for the entry or card as its form opens, which its payment confirms. */
  entryDueOf: (entryId: number) => EntryDue | undefined
  /**
   * The page shows entries and not what is due: the form is opened on the entry itself, reads what is owed, and stays
   * open until the payment is recorded. Its own `entryDueOf` is not asked.
   */
  paysInForm?: boolean
  cardDueOf: (cardId: number) => CardDue
  /** What to call after a record changed. */
  onChanged: () => void
  /** A held or upcoming transaction is posted, and opened, in the page's own dialogs. Null: it opens nothing now. */
  onPost: (transaction: Transaction) => void
  openTransaction: (transaction: Transaction) => (() => void) | null
  /** Whether a press opens the transaction at all, whatever is being read or saved at the moment. */
  transactionOpens: (transaction: Transaction) => boolean
  /** Records every installment month that is due, and settles once the page says how that went. */
  postDue: { run: () => Promise<void>; busy: boolean }
  entryActions?: DueEntryActions
  /** False for a page that a refused payment's Edit leaves: its form opens again on Plans' due list, which answers it. */
  answersEdit?: boolean
}

/** One choice in a row's menu, or one more button in its details. */
export interface DueChoice {
  label: string
  run: () => void
  off: boolean
  /** What its button says while the work it started is under way. */
  busy?: string
  testId: string
}

/** What a row is told to do, and whether it may. */
export interface DueRowActions {
  stateOf: (item: DueItem) => DueSaveState
  labelOf: (action: DueAction) => string
  /** A press on the row, or undefined when it opens nothing now. */
  openerOf: (item: DueItem) => (() => void) | undefined
  /** Whether the row is one that opens, though it may not while its payment is on its way or its list is read again. */
  opens: (item: DueItem) => boolean
  offOf: (item: DueItem, action?: DueAction) => boolean
  /** What was pressed on the row is on its way, for a page that loads its forms when they are first asked for. */
  opening?: (item: DueItem) => boolean
  run: (item: DueItem, action: DueAction) => void
  moreOf: (item: DueItem) => DueChoice[]
}

export interface DueActions extends DueRowActions {
  /** Review an installment, from a notice as well as from its row. */
  review: (entryId: number, name: string) => void
  /** The open dialog, if any: render it once. */
  dialogs: ReactNode
}

type OwnEntry = Exclude<BudgetEntry, { view: 'limited' }>

const fullEntry = (item: DueItem): OwnEntry | undefined => (item.entry !== undefined && item.entry.view !== 'limited' ? item.entry : undefined)

/**
 * Everything a due row does (STU-993): its main action, its menu, its details and the forms they open. A page gives it
 * what the rows were read with and what to call afterwards; it reads no address, filter or list.
 */
export function useDueActions(host: DueHost): DueActions {
  const { waits, stateOf, entryDueOf, paysInForm = false, cardDueOf, onChanged, onPost, openTransaction, transactionOpens, postDue, entryActions, answersEdit = true } = host
  const dispatch = useDispatch<AppDispatch>()
  const navigate = useNavigate()
  const entries = useSelector((state: RootState) => state.outbox.entries)
  const [details, setDetails] = useState<DueItem | null>(null)
  // The installment under review, for what else its row could do.
  const [reviewed, setReviewed] = useState<DueItem | null>(null)

  // The card whose statement is being paid, with the marker its row had as Pay opened: what the payment is checked against.
  const [pay, setPay] = useState<{ cardId: number; due?: CardDue; restore?: CardPayRestore; of?: string } | null>(null)
  // Edit on a refused card payment: Pay reopens with what was typed and the server's reason.
  const editEntry = useSelector((state: RootState) =>
    state.outbox.editRequest === null ? undefined : state.outbox.entries.find((e) => e.clientId === state.outbox.editRequest),
  )
  useEffect(() => {
    // A list that sends nothing in the background has no refused payment to open again.
    if (paysInForm || !answersEdit || !editEntry || editEntry.form !== CARD_PAY_FORM || editEntry.draft === null) return
    const draft = editEntry.draft as CardPayDraft
    const error = apiErrorMessage(editEntry.error?.raw) || editEntry.error?.message || 'Could not record the payment.'
    dispatch(outboxActions.editHandled(editEntry.clientId))
    setDetails(null)
    setPay({ cardId: draft.cardId, restore: { draft, error, changed: readDueChanged(editEntry.error?.raw) }, of: editEntry.clientId })
  }, [paysInForm, answersEdit, editEntry, dispatch])

  // A form that reads what is owed as it opens can open beside a payment that is on its way.
  const paying = (item: DueItem) => stateOf(item).phase !== 'ready' || (!paysInForm && entries.some((entry) => paysItem(entry, item)))
  const offOf = (item: DueItem, action?: DueAction): boolean => {
    if (action?.does === 'review') return action.waits && waits(item)
    if (action?.does === 'open') return paying(item)
    if (action?.does === 'post_due') return postDue.busy || waits(item)
    return waits(item) || paying(item)
  }

  /** The item's details stay until this work is done, as their button is what says that it is under way. Others opened since stay open. */
  const staysFor = (item: DueItem, work: Promise<void>): void => {
    // The item may have its entry by now, which the one the details opened on didn't.
    const shown = details?.key === item.key ? details : item
    void work.then(() => setDetails((open) => (open === shown ? null : open)))
  }

  const act = (item: DueItem, action: DueAction, focusAmount = false) => {
    if (action.does === 'post_due') return staysFor(item, postDue.run())
    setDetails(null)
    setReviewed(null)
    switch (action.does) {
      case 'record':
        return openRecord(action.entryId, item.name, action.occurrenceDate, action.action, paysInForm ? 'read' : entryDueOf(action.entryId), { focusAmount, ...(paysInForm ? { entry: fullEntry(item) } : {}) })
      case 'review':
        return review(action.entryId, item.name, item)
      case 'post':
        return onPost(action.transaction)
      case 'pay':
        return setPay({ cardId: action.cardId, due: cardDueOf(action.cardId) })
      case 'open':
        return void navigate({ to: '/transactions', search: { edit: action.transactionId, view: action.view } })
    }
  }

  const changeDateOf = (item: DueItem): DueChoice[] => {
    const { changeDate, entryId } = item
    if (changeDate === null || entryId === null) return []
    const run = () => {
      setDetails(null)
      setReviewed(null)
      openChangeDate(entryId, item.name, changeDate.occurrenceDate, changeDate.effectiveDate)
    }
    return [{ ...DUE_CHOICES.date, run, off: offOf(item) }]
  }
  const editOf = (item: DueItem): DueChoice[] => {
    const entry = fullEntry(item)
    if (entry === undefined || entryActions === undefined || !entry.permissions.can_edit) return []
    const run = () => {
      setDetails(null)
      setReviewed(null)
      entryActions.edit(entry)
    }
    return [{ label: 'Edit recurring entry', run, off: paying(item), testId: 'edit-entry' }]
  }

  const moreOf = (item: DueItem): DueChoice[] => {
    const record = item.actions.find((action) => action.does === 'record')
    const others = [...changeDateOf(item), ...editOf(item)]
    // The first alone is what the main button does.
    if (others.length === 0) return []
    return record === undefined ? others : [{ ...DUE_CHOICES.amount, run: () => act(item, record, true), off: offOf(item, record) }, ...others]
  }

  /** What else its details hold: every action but `shown`, then what the menu has, then what can be done to its entry. */
  const restOf = (item: DueItem, shown: DueAction | undefined): DueChoice[] => {
    const rest: DueChoice[] = item.actions
      .filter((action) => action !== shown)
      .map((action) => ({ label: action.label, run: () => act(item, action), off: offOf(item, action), ...busyOf(action), testId: action.testId }))
    rest.push(...moreOf(item))
    const accountId = item.opensAccount === undefined ? item.account?.id : item.opensAccount
    const entry = fullEntry(item)
    if (entry !== undefined && entryActions !== undefined) rest.push(...entryChoices(item, entry, entryActions))
    if (accountId != null) {
      rest.push({ label: 'View account', run: () => void navigate({ to: '/accounts/$accountId', params: { accountId: String(accountId) } }), off: false, testId: 'account' })
    }
    return rest
  }

  /** What can be done to the entry itself, apart from its form. */
  const entryChoices = (item: DueItem, entry: OwnEntry, { busy: isBusy, turnOffAutoPost, archive }: DueEntryActions): DueChoice[] => {
    const rest: DueChoice[] = []
    const busy = isBusy(entry) !== null
    if (entry.permissions.can_edit && entry.kind === 'installment' && entry.is_active && entry.max_occurrences !== 0) {
      if (entry.auto_post_enabled) {
        rest.push({ label: 'Turn off auto-post', run: () => staysFor(item, turnOffAutoPost(entry)), off: busy, ...(isBusy(entry) === 'auto-post' ? { busy: 'Saving…' } : {}), testId: 'auto-post-off' })
      } else if (!item.actions.some((action) => action.does === 'review')) {
        rest.push({ label: entry.installment_reviewed ? 'Turn on auto-post' : 'Review', run: () => { setDetails(null); review(entry.id, item.name, item) }, off: false, testId: 'auto-post-on' })
      }
    }
    const moving = isBusy(entry) === 'archive'
    if (canArchive(entry)) rest.push({ label: 'Archive', run: () => staysFor(item, archive(entry, true)), off: busy, ...(moving ? { busy: 'Archiving…' } : {}), testId: 'archive' })
    if (canUnarchive(entry)) rest.push({ label: 'Unarchive', run: () => staysFor(item, archive(entry, false)), off: busy, ...(moving ? { busy: 'Unarchiving…' } : {}), testId: 'unarchive' })
    return rest
  }

  const busyOf = (action: DueAction): Pick<DueChoice, 'busy'> => (action.does === 'post_due' && postDue.busy ? { busy: 'Posting…' } : {})
  const labelOf = (action: DueAction): string => busyOf(action).busy ?? action.label

  const reviewAction = reviewed?.actions.find((action) => action.does === 'review')
  const { openRecord, openChangeDate, openReview, dialogs: forms } = useOccurrenceDialogs(onChanged, {
    background: !paysInForm,
    answersEdit,
    reviewExtras: reviewed && restOf(reviewed, reviewAction).map((choice) => ({ ...choice, testId: `due-review-${choice.testId}` })),
  })
  const review = useCallback(
    (entryId: number, name: string, item?: DueItem) => {
      setReviewed(item ?? null)
      openReview(entryId, name)
    },
    [openReview],
  )

  const openerOf = (item: DueItem): (() => void) | undefined => {
    if (paying(item)) return undefined
    if (item.opens === 'transaction') return (item.transaction && openTransaction(item.transaction)) ?? undefined
    if (item.opens === 'nothing') return undefined
    if (item.opens === 'payment') return () => act(item, item.actions[0])
    const reviewing = item.opens === 'review' ? item.actions.find((action) => action.does === 'review') : undefined
    return reviewing ? () => act(item, reviewing) : () => setDetails(item)
  }

  const opens = (item: DueItem): boolean => (item.opens === 'transaction' ? item.transaction !== null && transactionOpens(item.transaction) : item.opens !== 'nothing')

  const detailsOf = (item: DueItem, toCome?: ReactNode) => (
    <DueDetails
      item={item}
      main={item.actions[0] && { label: item.actions[0].label, run: () => act(item, item.actions[0]), off: offOf(item, item.actions[0]), ...busyOf(item.actions[0]), testId: item.actions[0].testId }}
      rest={restOf(item, item.actions[0])}
      onClose={() => setDetails(null)}
      toCome={toCome}
    />
  )

  const dialogs = (
    <>
      {details &&
        (details.withEntry && details.entryId !== null ? (
          <DueEntryRead item={details} entryId={details.entryId} withEntry={details.withEntry}>{detailsOf}</DueEntryRead>
        ) : (
          detailsOf(details)
        ))}
      {pay && (
        <CardPayDialog
          key={pay.of ?? pay.cardId}
          cardId={pay.cardId}
          onClose={() => setPay(null)}
          onPaid={onChanged}
          background
          {...(pay.restore ? { restore: pay.restore } : {})}
          {...(pay.due ? { due: pay.due } : {})}
        />
      )}
      {forms}
    </>
  )

  return { stateOf, labelOf, openerOf, opens, offOf, run: act, moreOf, review, dialogs }
}
