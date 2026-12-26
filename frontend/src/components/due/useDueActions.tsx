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
import { DUE_CHOICES, offered, offersDate } from './dueItemParts'
import type { DueAction, DueItem, RecordAction } from './dueItem'
import { paysItem } from './dueSaves'
import { useOnePress } from './useOnePress'
import type { DuePress } from './useOnePress'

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
  /** The item as the list has it now, whichever page of it is shown: what a window that is open goes by. */
  itemOf: (key: string) => DueItem | undefined
  /** What the list shows for the entry or card as its form opens, which its payment confirms. */
  entryDueOf: (entryId: number) => EntryDue | undefined
  /**
   * The page shows entries and not what is due: the form is opened on the entry itself, reads what is owed, and stays
   * open until the payment is recorded. Its own `entryDueOf` is not asked.
   */
  paysInForm?: boolean
  /** Told the rows whose bill is being read for a press on Mark paid, by a page that draws its rows without `stateOf` below. */
  onPresses?: (presses: readonly DuePress[]) => void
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
  const { waits, stateOf: saveStateOf, itemOf, entryDueOf, paysInForm = false, onPresses, cardDueOf, onChanged, onPost, openTransaction, transactionOpens, postDue, entryActions, answersEdit = true } = host
  const dispatch = useDispatch<AppDispatch>()
  const navigate = useNavigate()
  const entries = useSelector((state: RootState) => state.outbox.entries)
  const [details, setDetails] = useState<DueItem | null>(null)
  // The installment under review, for what else its row could do.
  const [reviewed, setReviewed] = useState<DueItem | null>(null)
  // The one of these two whose own button started what is under way.
  const [working, setWorking] = useState<DueItem | null>(null)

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

  // The rows whose bill is being read for a press on Mark paid.
  const [presses, setPresses] = useState<readonly DuePress[]>([])
  const stateOf = (item: DueItem): DueSaveState => (presses.some(({ key }) => key === item.key) ? { phase: 'saving' } : saveStateOf(item))
  // A form that reads what is owed as it opens can open beside a payment that is on its way.
  const paying = (item: DueItem) =>
    stateOf(item).phase !== 'ready' || (!paysInForm && (presses.some(({ entryId }) => entryId === item.entryId) || entries.some((entry) => paysItem(entry, item))))
  const offOf = (item: DueItem, action?: DueAction): boolean => {
    if (action?.does === 'review') return action.waits && waits(item)
    if (action?.does === 'open') return paying(item)
    if (action?.does === 'post_due') return postDue.busy || waits(item)
    return waits(item) || paying(item)
  }

  /**
   * What an open window shows of the item it was opened on: the item as the list has it now. One that has left the list
   * stays to be read, and so does what a button of the window's own is at work on. `now` is what it may still do: a
   * choice that the list no longer offers is off.
   */
  const windowOf = (opened: DueItem): { item: DueItem; now: DueItem | null } => {
    const listed = itemOf(opened.key)
    // The entry that the window had read is still there for its other choices.
    const now = (listed?.withEntry && opened.entry ? listed.withEntry(opened.entry, () => undefined) : listed) ?? null
    return { item: now === null || working === opened ? opened : now, now }
  }

  /** The item's details stay until this work is done, as their button is what says that it is under way. Others opened since stay open. */
  const staysFor = (item: DueItem, work: Promise<void>): void => {
    // The item may have its entry by now, which the one the details opened on didn't.
    const shown = [details, reviewed].find((open) => open?.key === item.key) ?? item
    setWorking(shown)
    void work.then(() => {
      setWorking((of) => (of === shown ? null : of))
      setDetails((open) => (open === shown ? null : open))
    })
  }

  const openForm = (item: DueItem, action: RecordAction, focusAmount = false) =>
    openRecord(action.entryId, item.name, action.occurrenceDate, action.action, paysInForm ? 'read' : entryDueOf(action.entryId), { focusAmount, ...(paysInForm ? { entry: fullEntry(item) } : {}) })
  const payAtOnce = useOnePress((next) => {
    setPresses(next)
    onPresses?.(next)
  }, openForm)

  const act = (item: DueItem, action: DueAction, focusAmount = false) => {
    if (action.does === 'post_due') return staysFor(item, postDue.run())
    setDetails(null)
    setReviewed(null)
    switch (action.does) {
      case 'record':
        // A list that isn't about what is due asks every time, and so does the choice to change something.
        return paysInForm || focusAmount || action.action !== 'mark_paid' ? openForm(item, action, focusAmount) : void payAtOnce(item, action)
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

  // `now` as in `windowOf`. A row's is the item itself.
  const changeDateOf = (item: DueItem, now: DueItem | null): DueChoice[] => {
    const { changeDate, entryId } = item
    if (changeDate === null || entryId === null) return []
    const run = () => {
      setDetails(null)
      setReviewed(null)
      openChangeDate(entryId, item.name, changeDate.occurrenceDate, changeDate.effectiveDate)
    }
    return [{ ...DUE_CHOICES.date, run, off: offOf(item) || !offersDate(now, changeDate) }]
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

  const moreOf = (item: DueItem, now: DueItem | null = item): DueChoice[] => {
    const record = item.actions.find((action) => action.does === 'record')
    const others = [...changeDateOf(item, now), ...editOf(item)]
    // Where the main button opens the form, the first alone is what that does. Mark paid in one press doesn't.
    if (others.length === 0 && (paysInForm || record?.action !== 'mark_paid')) return []
    return record === undefined ? others : [{ ...DUE_CHOICES.amount, run: () => act(item, record, true), off: offOf(item, record) || !offered(now, record) }, ...others]
  }

  /** What else its details hold: every action but `shown`, then what the menu has, then what can be done to its entry. */
  const restOf = (item: DueItem, now: DueItem | null, shown: DueAction | undefined): DueChoice[] => {
    const rest: DueChoice[] = item.actions
      .filter((action) => action !== shown)
      .map((action) => ({ label: action.label, run: () => act(item, action), off: offOf(item, action) || !offered(now, action), ...busyOf(action), testId: action.testId }))
    rest.push(...moreOf(item, now))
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

  const reviewing = reviewed && windowOf(reviewed)
  const reviewAction = reviewing?.item.actions.find((action) => action.does === 'review')
  const { openRecord, openChangeDate, openReview, dialogs: forms } = useOccurrenceDialogs(onChanged, {
    background: !paysInForm,
    answersEdit,
    reviewExtras: reviewing && restOf(reviewing.item, reviewing.now, reviewAction).map((choice) => ({ ...choice, testId: `due-review-${choice.testId}` })),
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
    const toReview = item.opens === 'review' ? item.actions.find((action) => action.does === 'review') : undefined
    return toReview ? () => act(item, toReview) : () => setDetails(item)
  }

  const opens = (item: DueItem): boolean => (item.opens === 'transaction' ? item.transaction !== null && transactionOpens(item.transaction) : item.opens !== 'nothing')

  const opened = details && windowOf(details)
  const detailsOf = (item: DueItem, now: DueItem | null, toCome?: ReactNode) => (
    <DueDetails
      item={item}
      main={item.actions[0] && { label: item.actions[0].label, run: () => act(item, item.actions[0]), off: offOf(item, item.actions[0]) || !offered(now, item.actions[0]), ...busyOf(item.actions[0]), testId: item.actions[0].testId }}
      rest={restOf(item, now, item.actions[0])}
      onClose={() => setDetails(null)}
      toCome={toCome}
    />
  )

  const dialogs = (
    <>
      {opened &&
        (opened.item.withEntry && opened.item.entryId !== null ? (
          <DueEntryRead item={opened.item} entryId={opened.item.entryId} withEntry={opened.item.withEntry}>{(item, toCome) => detailsOf(item, opened.now, toCome)}</DueEntryRead>
        ) : (
          detailsOf(opened.item, opened.now)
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
