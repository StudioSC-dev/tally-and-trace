// "Usual spending" (STU-992): what is usually spent in one currency, and what counts towards it. All of it is a draft
// until "Use this", so the page behind stays as it was. "Use this" and Reset stay in view while the rest scrolls.
import { useId } from 'react'
import type { ReactNode } from 'react'
import type { Account, CurrencyEstimateFigures, EstimateChoice, EstimateLeftOut, SpendingEstimate } from '@tally-trace/shared'
import { useShowMore } from '../../hooks/useShowMore'
import { useUsualDraft } from '../../hooks/useUsualDraft'
import { formatSigned, formatWhole } from '../../utils/amount'
import { dayText } from '../../utils/calendarDay'
import { manyOf } from '../../utils/currencyName'
import { Button } from '../Button'
import { Dialog } from '../Dialog'
import { DialogHead } from '../DialogHead'
import { LoadFailed } from '../Kept'
import { ListSheet } from '../ListSheet'
import { Skeleton } from '../Loading'
import { Row } from '../Row'
import { Slider } from '../Slider'
import { StatusText } from '../StatusText'
import { Switch } from '../Switch'
import { useUnsaved } from '../unsaved'
import { categoryLines, monthWith, purchaseLists } from './usualDraft'
import type { Purchase } from './usualDraft'

/** What the window is about. */
export interface UsualFigures {
  spent: CurrencyEstimateFigures
  estimate: SpendingEstimate
  /** The one account the forecast is of. */
  account: string | undefined
  today: string
}

const REASONS: Record<EstimateLeftOut['reason'], string> = {
  not_spending: 'Income, card payments and loan payments',
  linked: 'Linked to a recurring entry or a loan',
  scheduled: 'Matches a scheduled bill',
  repeated: 'The same amount every month',
  own_move: 'Moves between your accounts, and what a wallet paid for',
  left_out: 'Left out by you',
}

const percentText = (adjust: number): string => (adjust === 0 ? 'As usual' : `${Math.abs(adjust)}% ${adjust < 0 ? 'less' : 'more'}`)
const entriesText = (count: number): string => `${count} ${count === 1 ? 'entry' : 'entries'}`

function Section({ title, note, children, 'data-testid': testId }: { title: string; note?: string; children: ReactNode; 'data-testid': string }) {
  return (
    <section className="space-y-2" data-testid={testId}>
      <h3 className="text-base font-semibold text-ink">{title}</h3>
      {note !== undefined && <p className="text-sm text-muted" data-testid="usual-note">{note}</p>}
      {children}
    </section>
  )
}

/** What can be done to a purchase: its button, the choice it makes, and what the row says once it is pressed. */
interface Offer {
  label: string
  choice: EstimateChoice | null
  done: 'Counted' | 'Left out'
}
const LEAVE_OUT: Offer = { label: 'Leave out', choice: 'leave_out', done: 'Left out' }
const COUNT: Offer = { label: 'Count it', choice: 'keep', done: 'Counted' }
const PUT_BACK: Offer = { label: 'Put back', choice: null, done: 'Counted' }
const STOP_COUNTING: Offer = { label: "Don't count", choice: null, done: 'Left out' }

interface PurchasesProps {
  title: string
  note?: string
  purchases: readonly Purchase[]
  today: string
  offer: (id: number) => Offer
  /** The choices when the window opened, and now. */
  before: ReadonlyMap<number, EstimateChoice>
  now: ReadonlyMap<number, EstimateChoice>
  onChoose: (id: number, choice: EstimateChoice | null) => void
  'data-testid': string
}

function Purchases({ title, note, purchases, today, offer, before, now, onChoose, 'data-testid': testId }: PurchasesProps) {
  const { shown, next, showMore, list } = useShowMore<HTMLDivElement>(purchases.length, { first: 5, more: Infinity })
  if (purchases.length === 0) return null
  return (
    <Section title={title} note={note} data-testid={testId}>
      <ListSheet ref={list}>
        {purchases.slice(0, shown).map(({ id, name, date, amount, currency, about }) => {
          const { label, choice, done } = offer(id)
          const was = before.get(id) ?? null
          const pressed = (now.get(id) ?? null) !== was
          const on = dayText(date, today)
          const says = pressed ? 'Undo' : label
          return (
            <Row
              key={id}
              kind="usual-purchase"
              title={name}
              wrap
              // Each fact is kept whole, so an amount never breaks over two lines. An account's name may.
              meta={
                <span className="flex flex-wrap items-center gap-x-3">
                  {pressed && <StatusText tone={done === 'Counted' ? 'ok' : 'muted'}>{done}</StatusText>}
                  <span className="whitespace-nowrap">{on}</span>
                  {about.map((fact) => <span key={fact} className="min-w-0">{fact}</span>)}
                  <span className="whitespace-nowrap">{formatSigned(amount, currency)}</span>
                </span>
              }
              actions={<Button variant="secondary" aria-label={`${says} ${name}, ${on}`} onClick={() => onChoose(id, pressed ? was : choice)}>{says}</Button>}
            />
          )
        })}
      </ListSheet>
      {next > 0 && <Button variant="secondary" aria-label={`Show more: ${title}`} onClick={showMore} data-testid={`${testId}-more`}>Show more</Button>}
    </Section>
  )
}

/** The shape of the window while the choices are read. */
const Shape = () => (
  <div className="space-y-6" data-testid="usual-window-outline" data-outline aria-busy="true">
    <span role="status" className="sr-only">Loading your choices</span>
    <div className="space-y-3">
      <Skeleton className="h-5 w-28" />
      <Skeleton className="h-9 w-40" />
      <Skeleton className="h-11 w-full" />
    </div>
    <div className="space-y-2">
      <Skeleton className="h-6 w-24" />
      {Array.from({ length: 6 }, (_, i) => <Skeleton key={i} className="h-11 w-full" />)}
    </div>
  </div>
)

interface Props {
  /** Null while the forecast is read again after a save. */
  figures: UsualFigures | null
  /** They are from before what was last saved, which couldn't be read. */
  old: boolean
  /** The accounts whose names are known. */
  accounts: ReadonlyMap<number, Account>
  /** `changed`: the figures behind are from before what the server has, and are read again. */
  onClose: (changed: boolean) => void
}

export function UsualWindow({ figures, old, accounts, onClose }: Props) {
  const titleId = useId()
  const form = useUsualDraft(onClose, old)
  const { settings, opened, draft, saving } = form
  const held = useUnsaved({ values: form.unsent, from: [], onClose: form.close, safe: saving })
  const ready = figures !== null && draft !== null

  const body = () => {
    if (form.unread) return <LoadFailed message="Couldn't load your choices" onRetry={form.readAgain} retrying={form.reading} stays testId="usual-window-failed" />
    if (!figures || !settings || !opened || !draft) return <Shape />
    const { spent, estimate, account, today } = figures
    const { currency, status, months_used, one_off_share, left_out, notes } = spent
    const whole = (amount: number): string => formatWhole(amount, currency)
    const lines = categoryLines(spent, settings)
    const { oneOffs, repeats, chosen } = purchaseLists(spent, settings, (id) => accounts.get(id)?.name)
    const lists = { today, before: opened.purchases, now: draft.purchases, onChoose: form.setPurchase }
    const reasons = left_out.filter(({ entries }) => entries > 0)
    const noDates = notes.filter(({ kind }) => kind === 'card_on_purchase_day')
    const noBalance = notes.flatMap(({ kind, currency: code }) => (kind === 'no_planned_balance' && code ? [code] : []))
    return (
      <div className="space-y-6">
        <section data-testid="usual-month">
          <h3 className="text-sm text-muted">A month, about</h3>
          <p className="tnum text-3xl/9 font-semibold text-ink" data-testid="usual-total">{whole(monthWith(draft, lines, spent))}</p>
          {/* Its room is kept, so that what is pressed below stays put. */}
          <p className="min-h-10 text-sm text-muted min-[22.5rem]:min-h-5" data-testid="usual-unsure">{(form.unsure || old) && 'The exact total shows after you press Use this.'}</p>
          <p className="mt-2 text-center text-sm font-semibold text-ink" data-testid="usual-percent">{percentText(draft.adjust)}</p>
          <Slider aria-label="Compared with usual" value={draft.adjust} onChange={form.setAdjust} min={-30} max={30} step={5} mark={0} say={percentText} data-testid="usual-slider" />
          <p aria-hidden="true" className="flex justify-between text-xs text-muted"><span>30% less</span><span>30% more</span></p>
        </section>

        {lines.length > 0 && (
          <Section title="Categories" data-testid="usual-categories">
            <ul className="divide-y divide-line/50">
              {lines.map(({ key, id, name, amount }) => {
                const on = id === null || !draft.leftOut.has(id)
                return (
                  <li key={key} className="flex min-h-11 items-center gap-3 py-1 text-sm" data-testid="usual-category">
                    <span className="min-w-0 flex-1 text-ink wrap-anywhere" data-testid="usual-category-name">{name}</span>
                    <span className={`tnum shrink-0 text-right ${on ? 'text-ink' : 'text-muted'}`} data-testid="usual-category-amount">
                      {on ? amount !== null && `about ${whole(amount * (1 + draft.adjust / 100))}` : 'Not counted'}
                    </span>
                    {/* The amounts keep one edge where there is no switch. */}
                    <span className="flex w-11 shrink-0 justify-end">
                      {id !== null && <Switch on={on} onToggle={() => form.setLeftOut(id, on)} aria-label={`Count ${name}`} />}
                    </span>
                  </li>
                )
              })}
            </ul>
          </Section>
        )}

        <Purchases {...lists} title="One-off buys" note={`Spread over your months, about ${whole(one_off_share)} a month`} purchases={oneOffs} offer={() => LEAVE_OUT} data-testid="usual-one-offs" />
        {status === 'rough_guess' && <p className="text-sm text-muted" data-testid="usual-one-offs-later">One-off buys are spread in from 3 months of history.</p>}
        <Purchases {...lists} title="Same amount every month" note="Not counted, because they look like bills you schedule." purchases={repeats} offer={() => COUNT} data-testid="usual-repeats" />
        <Purchases {...lists} title="Your choices" purchases={chosen} offer={(id) => (opened.purchases.get(id) === 'keep' ? STOP_COUNTING : PUT_BACK)} data-testid="usual-choices" />

        {reasons.length > 0 && (
          <Section title="What isn't counted" data-testid="usual-reasons">
            <ul className="divide-y divide-line/50 text-sm">
              {reasons.map(({ reason, entries }) => (
                <li key={reason} className="flex justify-between gap-4 py-2 text-body" data-testid="usual-reason">
                  <span className="min-w-0">{REASONS[reason]}</span> <span className="shrink-0 text-muted">{entriesText(entries)}</span>
                </li>
              ))}
            </ul>
          </Section>
        )}

        <Section title="How it is counted" data-testid="usual-how">
          <div className="space-y-1 text-sm text-body wrap-anywhere">
            <p>From {months_used} full {months_used === 1 ? 'month' : 'months'} of history. Trips count. Budgets don&apos;t.</p>
            {account !== undefined && <p>Only what is spent from {account} and the cards paid from it.</p>}
            {estimate.by_currency.filter((row) => 'months_used' in row).length > 1 && <p>The percentage applies to every currency.</p>}
            {noDates.map(({ account_name }, i) => <p key={i}>{account_name || 'One of your cards'} has no statement dates, so its purchases count on the day they are made.</p>)}
            {noBalance.map((code) => <p key={code}>Spending paid in {manyOf(code)} isn&apos;t in the forecast, because no account in it holds {manyOf(code)}.</p>)}
          </div>
        </Section>
      </div>
    )
  }

  return (
    <Dialog
      values={held}
      busy={saving}
      aria-labelledby={titleId}
      width="max-w-lg"
      className="dialog-fit flex flex-col"
      data-testid="usual-window"
    >
      <DialogHead className="flex items-center justify-between gap-4 px-4 py-3 sm:px-6">
        <h2 id={titleId} className="text-lg font-semibold text-ink">Usual spending</h2>
        <Button variant="secondary" onClick={held.close} disabled={saving}>Close</Button>
      </DialogHead>
      {/* While it saves, the draft can't be changed. */}
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 pb-6 sm:px-6" inert={saving} data-testid="usual-window-body">
        <p className="mb-6 text-sm text-muted">What you tend to spend on top of anything scheduled.</p>
        {body()}
      </div>
      {!form.unread && (
        <div className="space-y-2 border-t border-line px-4 py-3 sm:px-6" data-testid="usual-window-foot">
          {form.failed && <p className="text-sm text-danger" role="alert">Some of this wasn&apos;t saved. Try again.</p>}
          <div className="flex gap-3">
            <Button variant="secondary" onClick={form.reset} disabled={!ready || saving}>Reset</Button>
            <Button variant="primary" className="flex-1" onClick={form.save} disabled={!ready} pending={saving}>Use this</Button>
          </div>
          <p className="text-xs text-muted" data-testid="usual-reset-note">Reset keeps the purchases you chose.</p>
        </div>
      )}
    </Dialog>
  )
}
