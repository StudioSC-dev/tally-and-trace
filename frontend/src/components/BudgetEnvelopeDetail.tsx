import { useEffect, useId, useRef, useState } from 'react'
import { Link } from '@tanstack/react-router'
import { formatEntryDate, transactionDate, transactionDescription } from '@tally-trace/shared'
import type { Allocation, BudgetPeriod, BudgetTransaction } from '@tally-trace/shared'
import { useGetBudgetPeriodsQuery, useGetBudgetTransactionsQuery } from '../store/api'
import { amountClass, formatAmount, formatSigned } from '../utils/amount'
import { estimateLabel, estimateOf } from '../utils/budgetFigures'
import { Button } from './Button'
import { Dialog } from './Dialog'
import { EmptyState } from './EmptyState'
import { Icon } from './Icon'
import { ListSheet } from './ListSheet'
import { Pager } from './Pager'
import { Row } from './Row'
import { SkeletonRows } from './Loading'
import { StatusText } from './StatusText'

/** Counted transactions per page. */
export const COUNTED_PAGE_SIZE = 10

interface Props {
  allocation: Allocation
  /**
   * Refetches the envelope and puts the fresh copy in the list and in any open dialog; resolves with it, rejects when
   * the read fails. History is not read until it resolves, so a window that rolled over cannot show stale figures.
   */
  refresh: (id: number) => Promise<Allocation>
  onClose: () => void
  /** The element focus goes back to on close (the envelope's card); the element focused at open when it is gone. */
  restoreFocus?: () => HTMLElement | null
}

/** A window as dates: its first day to its last (the stored end is exclusive), read from the UTC components. */
const windowLabel = (period: Pick<BudgetPeriod, 'start' | 'end'>): string => {
  const end = new Date(Date.parse(period.end) - 1)
  const last = Number.isNaN(end.getTime()) ? period.end : end.toISOString()
  return `${formatEntryDate(period.start)} to ${formatEntryDate(last)}`
}

/**
 * One envelope's history (STU-798), opened from its snapshot dialog: the last 12 windows, newest first, and the
 * transactions the selected window counts, 10 to a page. The envelope is refetched first; the two history reads
 * wait for it, and the dialog is drawn from the copy it returns (a rename or a currency change shows at once). A
 * failed read shows its error in its own section, never the figures it replaces.
 */
export function BudgetEnvelopeDetail({ allocation, refresh, onClose, restoreFocus }: Props) {
  const { id } = allocation
  const titleId = useId()
  const closeRef = useRef<HTMLButtonElement>(null)
  // The envelope as the refetch returned it; until then, the copy the dialog was opened with.
  const [fresh, setFresh] = useState<Allocation | null>(null)
  const envelope = fresh ?? allocation
  const money = (amount: number) => formatSigned(amount, envelope.currency)
  const [phase, setPhase] = useState<'loading' | 'ready' | 'error'>('loading')
  const [attempt, setAttempt] = useState(0)
  const [selectedStart, setSelectedStart] = useState<string | null>(null)
  const [page, setPageState] = useState(1)
  // An answer counts only when it arrived after the dialog opened (periods) or after the window or page was last
  // changed (rows). A cached answer from an earlier open or an earlier visit is therefore never drawn, not even for the
  // one render before its refetch starts.
  const [openedAt] = useState(() => Date.now())
  const [changedAt, setChangedAt] = useState(openedAt)
  const setPage = (next: number) => {
    setChangedAt(Date.now())
    setPageState(next)
  }
  const refreshRef = useRef(refresh)
  refreshRef.current = refresh

  useEffect(() => {
    let current = true
    setPhase('loading')
    refreshRef
      .current(id)
      .then((envelopeNow) => {
        if (!current) return
        setFresh(envelopeNow)
        setPhase('ready')
      })
      .catch(() => {
        if (current) setPhase('error')
      })
    return () => {
      current = false
    }
  }, [id, attempt])

  const ready = phase === 'ready'
  // A cached answer is never drawn while the request for this open is in flight: after a roll it would still name the
  // old window as current and ask for its transactions.
  const periodsQuery = useGetBudgetPeriodsQuery(id, { skip: !ready, refetchOnMountOrArgChange: true })
  const periodsFresh = (periodsQuery.fulfilledTimeStamp ?? 0) >= openedAt
  const periods = ready && !periodsQuery.isError && !periodsQuery.isFetching && periodsFresh ? periodsQuery.currentData : undefined
  const selected: BudgetPeriod | undefined = periods
    ? periods.find((p) => p.start === selectedStart) ?? periods.find((p) => p.is_current) ?? periods[0]
    : undefined

  const countedQuery = useGetBudgetTransactionsQuery(
    { id, period_start: selected?.start, limit: COUNTED_PAGE_SIZE, offset: (page - 1) * COUNTED_PAGE_SIZE },
    { skip: !ready || !selected, refetchOnMountOrArgChange: true },
  )
  const countedFresh = (countedQuery.fulfilledTimeStamp ?? 0) >= changedAt
  const counted = ready && selected && !countedQuery.isError && !countedQuery.isFetching && countedFresh ? countedQuery.currentData : undefined

  const selectWindow = (start: string) => {
    if (start === selected?.start) return
    setSelectedStart(start)
    setPage(1)
  }

  const row = (transaction: BudgetTransaction) => {
    const description = transactionDescription(transaction) ?? 'Transaction'
    const missingRate = transaction.view === 'full' && transaction.missing_rate
    const credit = transaction.transaction_type === 'credit'
    return (
      <Row
        key={transaction.id}
        kind="counted-transaction"
        data-missing-rate={missingRate ? 'true' : undefined}
        title={
          <Link to="/transactions" search={{ edit: transaction.id }} className="row-title-link underline-offset-2 hover:underline focus-ring pointer-coarse:inline-block pointer-coarse:py-3">
            {description}
          </Link>
        }
        status={missingRate ? <StatusText tone="warn" data-testid="counted-missing-rate">Missing rate</StatusText> : undefined}
        meta={<span>{formatEntryDate(transactionDate(transaction))}</span>}
        amount={
          <span className={credit ? amountClass('in') : amountClass('out')}>
            {credit ? formatAmount('in', transaction.amount, transaction.currency) : formatSigned(transaction.amount, transaction.currency)}
          </span>
        }
      />
    )
  }

  return (
    <Dialog
      onClose={onClose}
      closesOutside
      initialFocus={closeRef}
      returnFocus={restoreFocus}
      aria-labelledby={titleId}
      width="max-w-2xl"
      className="p-6"
      data-testid="budget-detail"
    >
      <div className="flex items-start justify-between gap-4">
        <div>
          <h2 id={titleId} className="text-xl font-semibold text-ink">{envelope.name}</h2>
          <p className="text-sm text-muted">Budget envelope history</p>
        </div>
        <button
          ref={closeRef}
          onClick={onClose}
          className="tap-target inline-flex items-center justify-center text-muted hover:text-body transition-colors duration-200"
          aria-label="Close envelope history"
        >
          <Icon name="close" />
        </button>
      </div>

      {phase === 'loading' && <SkeletonRows rows={3} className="mt-6" />}

      {phase === 'error' && (
        <div className="mt-6 space-y-3" role="alert" data-testid="budget-detail-error">
          <p className="text-sm text-danger">Could not load this envelope. Its history is hidden until it loads.</p>
          <Button variant="secondary" onClick={() => setAttempt((n) => n + 1)}>Retry</Button>
        </div>
      )}

      {ready && (
        <>
          <section className="mt-6 space-y-3" aria-labelledby="budget-periods-heading" data-testid="budget-periods">
            <h3 id="budget-periods-heading" className="text-sm font-semibold text-body">Periods</h3>
            {periodsQuery.isError && (
              <div className="space-y-3" role="alert" data-testid="budget-periods-error">
                <p className="text-sm text-danger">Could not load the periods.</p>
                <Button variant="secondary" onClick={() => void periodsQuery.refetch()}>Retry</Button>
              </div>
            )}
            {!periodsQuery.isError && !periods && <SkeletonRows rows={3} />}
            {periods && (
              <ListSheet>
                {periods.map((period) => {
                  const estimate = estimateLabel(estimateOf(period))
                  const isSelected = period.start === selected?.start
                  const remaining = period.remaining
                  return (
                    <Row
                      key={period.start}
                      kind="budget-period"
                      data-start={period.start}
                      data-selected={isSelected ? 'true' : 'false'}
                      aria-current={isSelected ? 'true' : undefined}
                      className={isSelected ? 'bg-sunken' : ''}
                      onOpen={() => selectWindow(period.start)}
                      title={windowLabel(period)}
                      wrap
                      badges={
                        <>
                          {period.is_current && <StatusText tone="ok" data-testid="period-current">Current</StatusText>}
                          {period.before_created && <StatusText tone="muted" data-testid="period-before-created">Before created</StatusText>}
                          {period.estimated && <StatusText tone="muted" data-testid="period-estimated">Estimated window</StatusText>}
                        </>
                      }
                      meta={
                        <>
                          <span data-testid="period-spent">Spent {money(period.spent)}</span>
                          {period.available !== null && <span data-testid="period-available">Available {money(period.available)}</span>}
                          {remaining !== null && (
                            <span data-testid="period-remaining" className={remaining < 0 ? amountClass('negative') : undefined}>
                              {remaining < 0 ? `Over by ${money(-remaining)}` : `Remaining ${money(remaining)}`}
                            </span>
                          )}
                        </>
                      }
                      details={estimate ? [<span key="estimate" className="text-warn" data-testid="period-estimate">{estimate}</span>] : []}
                    />
                  )
                })}
              </ListSheet>
            )}
          </section>

          {selected && (
            <section className="mt-6 space-y-3" aria-labelledby="budget-counted-heading" data-testid="budget-counted">
              <h3 id="budget-counted-heading" className="text-sm font-semibold text-body">
                Counted transactions
                <span className="ml-2 font-normal text-muted" data-testid="counted-window">{windowLabel(selected)}</span>
              </h3>
              {countedQuery.isError && (
                <div className="space-y-3" role="alert" data-testid="budget-counted-error">
                  <p className="text-sm text-danger">Could not load the counted transactions.</p>
                  <Button variant="secondary" onClick={() => void countedQuery.refetch()}>Retry</Button>
                </div>
              )}
              {!countedQuery.isError && !counted && <SkeletonRows rows={3} />}
              {counted && counted.total > 0 && (
                <>
                  {counted.items.length > 0 ? (
                    <ListSheet data-testid="counted-list">{counted.items.map(row)}</ListSheet>
                  ) : (
                    // The offset passed the last row: the pager below stays, so the way back is not lost.
                    <p className="text-sm text-muted" data-testid="counted-page-empty">No transactions on this page.</p>
                  )}
                  <Pager
                    total={counted.total}
                    page={page}
                    pageSize={COUNTED_PAGE_SIZE}
                    onPage={setPage}
                    label="Counted transactions pages"
                    testId="counted-pager"
                  />
                  <div className="flex items-center justify-between text-sm text-body" data-testid="counted-footer">
                    <span>Total counted</span>
                    <span className={`font-semibold ${amountClass('out')}`} data-testid="counted-total">{money(counted.converted_total)}</span>
                  </div>
                </>
              )}
              {counted && counted.total === 0 && counted.items.length === 0 && (
                <>
                  <div data-testid="counted-empty">
                    <EmptyState message="No transactions are counted in this period." />
                  </div>
                  <div className="flex items-center justify-between text-sm text-body" data-testid="counted-footer">
                    <span>Spent in this period</span>
                    <span className={`font-semibold ${amountClass('out')}`} data-testid="counted-total">{money(selected.spent)}</span>
                  </div>
                </>
              )}
            </section>
          )}
        </>
      )}
    </Dialog>
  )
}
