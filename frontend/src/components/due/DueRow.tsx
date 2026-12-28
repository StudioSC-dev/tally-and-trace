import type { ReactNode } from 'react'
import type { DueItem, DueNote } from './dueItem'
import type { DueRowActions } from './useDueActions'
import { EntryCreditWarningRow } from '../AllocationsCredit'
import { CreditCheckBadge } from '../CreditSummary'
import { Icon } from '../Icon'
import { Spinner } from '../Loading'
import { Menu, MenuAction } from '../Menu'
import { StatusText } from '../StatusText'
import type { StatusTone } from '../StatusText'
import { TagChip, TagChips } from '../TagChips'
import { RowAccountMark } from '../bankLogo/BankMark'
import { hasRowMark } from '../bankLogo/banks'
import { DueRowAmount } from '../transactions/DueRowAmount'
import { DueRowTitle } from '../transactions/DueRowTitle'
import { dueRowOpenerClass } from '../transactions/dueRowOpener'
import { useTopBar } from '../../hooks/useTopBar'
import { DueButton } from './DueButton'

const TONES: Record<StatusTone, string> = { ok: 'text-ok', warn: 'text-warn', danger: 'text-danger', muted: 'text-muted' }

/**
 * An item's notes where how soon it is due is said as well: an overdue one says so once, by its count of days (STU-1032).
 * `beside` is where that count stands on its own, so the notes leave it out; otherwise it is the note.
 */
export function overdueOnce({ when, notes }: DueItem, beside: boolean): DueNote[] {
  if (when?.tone !== 'danger') return notes
  if (beside) return notes.filter((note) => note.id !== 'overdue')
  const count: DueNote = { id: 'overdue', text: when.text, tone: 'danger', dot: true, testId: 'due-overdue' }
  return notes.some((note) => note.id === 'overdue') ? notes.map((note) => (note.id === 'overdue' ? count : note)) : [count, ...notes]
}

/** What stands under a row's name: its states and warnings, one after another, and a card's credit check. */
export function DueNotes({ item, notes = item.notes, className = '' }: { item: DueItem; notes?: DueNote[]; className?: string }) {
  if (notes.length === 0 && item.credit === undefined && item.creditWarning === undefined) return null
  return (
    <div className={`text-xs text-muted ${className}`} data-testid="due-notes">
      {notes.map((note, index) => (
        <span key={note.id}>
          {index > 0 && ' · '}
          {note.dot ? (
            <StatusText tone={note.tone} data-testid={note.testId} data-state={note.state}>{note.text}</StatusText>
          ) : (
            <span className={TONES[note.tone]} data-testid={note.testId} data-state={note.state}>{note.text}</span>
          )}
        </span>
      ))}
      {item.credit && (
        <>
          {notes.length > 0 && ' '}
          <CreditCheckBadge check={item.credit} />
        </>
      )}
      {item.creditWarning && <EntryCreditWarningRow warning={item.creditWarning} />}
    </div>
  )
}

interface Props {
  item: DueItem
  actions: DueRowActions
  /** Marks on the row's element, for a list that has such rows. */
  paused?: boolean
  archived?: boolean
  children?: ReactNode
}

/**
 * One due item as a row (STU-993, docs/design-system.md, "The due row"). From 768 px: a tile, the name over its date and
 * account, its tag, how soon it is due, the amount, the main button and More. On a phone: the tile, the name over its
 * date and bank, the amount and one button with a check; what More holds is in the row's details. It is given an item
 * and what to do with it, and knows nothing of the page or list it is on. `children` stand under its notes.
 */
export function DueRow({ item, actions, paused = false, archived = false, children }: Props) {
  const wide = useTopBar()
  const state = actions.stateOf(item)
  const open = actions.openerOf(item)
  const main = item.actions[0]
  const more = wide ? actions.moreOf(item) : []
  const [tag, ...otherTags] = item.tags
  // Only what a press on the row shows in full is cut short: a transaction's dialog has its name and not its account, and
  // the page that lists a held payment isn't known to show either. A row that opens again once its payment is through
  // stays cut, so its height holds.
  const cutsName = actions.opens(item) && item.opens !== 'payment'
  const cutsAccount = cutsName && item.opens !== 'transaction'
  // Tags have no details to be in either, so all of them stand under the name.
  const tags = !cutsName && item.tags.length > 0 && <TagChips tags={item.tags} className="mt-1 flex" />
  const opening = actions.opening?.(item) ?? false
  const showAccount = item.accountText !== null || hasRowMark(item.account)

  return (
    <li
      className={`grid min-h-16 max-md:not-first:min-h-[calc(4rem+1px)] grid-cols-[2.5rem_minmax(0,1fr)_auto_2.75rem] items-center gap-x-3 px-3 py-2 md:min-h-14 md:grid-cols-[2.5rem_minmax(0,1fr)_6.5rem_minmax(6.5rem,auto)_minmax(8.5rem,auto)_2.75rem] md:px-4 ${dueRowOpenerClass(open)}`}
      data-testid="due-row"
      data-kind={item.kind}
      data-view={item.view}
      data-source={item.source}
      data-plan={item.plan}
      data-day={item.day}
      data-logged-days={item.loggedDays}
      data-paused={paused || undefined}
      data-archived={archived || undefined}
      data-save={state.phase === 'ready' ? undefined : state.phase}
    >
      <span className="flex size-10 shrink-0 items-center justify-center self-start rounded bg-sunken text-body md:self-center" data-testid="due-tile">
        {opening && !main ? (
          <>
            <Spinner size="sm" />
            <span role="status" className="sr-only">Opening…</span>
          </>
        ) : (
          <Icon name={item.icon} />
        )}
      </span>

      <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
        <div className="min-w-0 flex-1 basis-32">
          <DueRowTitle onOpen={open} className="text-sm font-medium break-words text-ink" data-testid="due-name">
            {/* Inside the title's button, which as a box of its own isn't cut from outside. */}
            {cutsName ? <span className="line-clamp-2">{item.name}</span> : item.name}
          </DueRowTitle>
          <p className={`flex min-w-0 items-center gap-x-1.5 text-xs text-muted ${cutsAccount ? '' : 'flex-wrap'}`} data-testid="due-facts">
            {item.date !== null && <span className="shrink-0" data-testid="due-date">{item.date}</span>}
            {item.date !== null && showAccount && <span aria-hidden className="shrink-0">·</span>}
            {hasRowMark(item.account) && <RowAccountMark account={item.account} className="shrink-0" />}
            {/* On a phone the bank's logo stands for the account; one without a logo, or whose row opens nothing, is named. */}
            {item.accountText !== null && (wide || !cutsName || !hasRowMark(item.account)) && (
              <span className={cutsAccount ? 'min-w-0 truncate' : 'min-w-0 break-words'} data-testid="due-account">{item.accountText}</span>
            )}
            {wide && item.autopay && (
              <>
                <span aria-hidden className="shrink-0">·</span>
                <span className="shrink-0" data-testid="due-autopay">Autopay</span>
              </>
            )}
          </p>
          {wide && <DueNotes item={item} notes={overdueOnce(item, true)} />}
          {wide && tags}
          {wide && children}
        </div>
        {wide && cutsName && tag && (
          <span className="flex min-w-0 max-w-32 items-center gap-1 text-xs text-muted" data-testid="due-tag">
            <TagChip tag={tag} />
            {otherTags.length > 0 && <span className="shrink-0">{`+${otherTags.length}`}</span>}
          </span>
        )}
      </div>

      {wide && (
        <span className="text-right" data-testid="due-when">
          {item.when && <StatusText tone={item.when.tone} data-testid={item.when.tone === 'danger' ? 'due-overdue' : undefined}>{item.when.text}</StatusText>}
        </span>
      )}

      <div className="max-w-36 text-right md:max-w-48">
        {item.amount && (
          <DueRowAmount tip={item.amount.tip} onOpen={open} className={item.amount.className}>
            {item.amount.text}
          </DueRowAmount>
        )}
      </div>

      <div className="flex justify-end">
        {main && <DueButton label={actions.labelOf(main)} testId={main.testId} name={item.name} state={state} disabled={actions.offOf(item, main)} opening={opening} iconOnly={!wide} leads={main.does === 'open'} onPress={() => actions.run(item, main)} />}
      </div>

      {/* 44 px to press in a row of 56, whose padding leaves 40. */}
      {wide && (
        <div className="-my-0.5">
          {more.length > 0 && (
            <Menu
              iconOnly
              aria-label={`More for ${item.name}`}
              trigger={<Icon name="more" />}
              triggerClassName="tap-target focus-ring flex size-11 items-center justify-center rounded text-body hover:bg-sunken hover:text-ink"
              disabled={state.phase !== 'ready'}
              data-testid="due-more"
            >
              {more.map((choice) => (
                <MenuAction key={choice.label} onAction={choice.run} disabled={choice.off}>{choice.label}</MenuAction>
              ))}
            </Menu>
          )}
        </div>
      )}

      {/* On a phone they run on under the amount and the button. */}
      {!wide && <DueNotes item={item} notes={overdueOnce(item, false)} className="col-start-2 -col-end-1" />}
      {!wide && (tags || children) && (
        <div className="col-start-2 -col-end-1">
          {tags}
          {children}
        </div>
      )}
    </li>
  )
}
