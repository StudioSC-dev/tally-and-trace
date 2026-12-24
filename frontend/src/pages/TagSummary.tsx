import { Link, getRouteApi } from '@tanstack/react-router'
import { useEffect, useState } from 'react'
import type { ReactNode } from 'react'
import {
  entryDay,
  formatEntryDate,
  formatCurrencyExact,
  getCurrencyConfig,
  parsePositiveId,
  toCsv,
  transactionDate,
  transactionDescription,
} from '@tally-trace/shared'
import type { TagSummaryReport, Transaction } from '@tally-trace/shared'
import { Button } from '../components/Button'
import { SkeletonRows } from '../components/Loading'
import { LoadFailed, RefreshNotice } from '../components/Kept'
import { useKept } from '../hooks/useKept'
import { Pager } from '../components/Pager'
import { TagChips } from '../components/TagChips'
import { TagKindBadge } from '../components/TagKindBadge'
import { useAuth } from '../contexts/AuthContext'
import { useGetTagSummaryQuery } from '../store/api'
import type { CurrencyCode } from '../store/api'
import { apiErrorStatus } from '../utils/apiError'
import { amountClass, formatAmount } from '../utils/amount'
import { formatCurrency } from '../utils/currency'
import { displayColor, NO_COLOR } from '../utils/palette'

const route = getRouteApi('/tags/$tagId')

const PAGE_SIZE = 25
const CSV_HEADER = ['Date', 'Description', 'Type', 'Account', 'Category', 'Amount', 'Currency']

/** What one included row shows and what its CSV line carries, built once for every row (all pages). */
interface SummaryRow {
  id: number
  item: Transaction
  day: string
  description: string
  account: string
  category: string
  typeLabel: 'Expense' | 'Income'
  kind: 'out' | 'in'
}

/**
 * One display row per included item. `row_labels[i]` belongs to `items[i]` (matched by id): the API gives the
 * account and category the breakdowns used, so Limited rows stay redacted and no lookups are needed. Null on a mismatch.
 */
function summaryRows(report: TagSummaryReport): SummaryRow[] | null {
  const rows: SummaryRow[] = []
  for (const [index, item] of report.items.entries()) {
    const label = report.row_labels[index]
    if (!label || label.id !== item.id) return null
    const credit = item.transaction_type === 'credit'
    rows.push({
      id: item.id,
      item,
      day: entryDay(transactionDate(item)),
      description: transactionDescription(item) || 'Untitled transaction',
      account: label.account.name,
      category: label.category_name || 'Uncategorized',
      typeLabel: credit ? 'Income' : 'Expense',
      kind: credit ? 'in' : 'out',
    })
  }
  return rows
}

const csvOf = (rows: SummaryRow[]): string =>
  toCsv(
    CSV_HEADER,
    rows.map((row) => [row.day, row.description, row.typeLabel, row.account, row.category, row.item.amount.toFixed(getCurrencyConfig(row.item.currency).decimalPlaces), row.item.currency]),
  )

const isZero = (value: string): boolean => /^-?0(\.0+)?$/.test(value)

const shortDay = (day: string, withYear: boolean): string =>
  new Date(`${day}T00:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', ...(withYear ? { year: 'numeric' } : {}), timeZone: 'UTC' })

/** "13 Dec – 14 Dec 2026", a single day as "14 Dec 2026". */
function periodText(period: NonNullable<TagSummaryReport['period']>): string {
  if (period.starts_on === period.ends_on) return shortDay(period.ends_on, true)
  const sameYear = period.starts_on.slice(0, 4) === period.ends_on.slice(0, 4)
  return `${shortDay(period.starts_on, !sameYear)} – ${shortDay(period.ends_on, true)}`
}

function BackLink() {
  return (
    <div className="top-line">
      <Link to="/settings" className="tap-target text-sm text-muted hover:text-ink focus-ring pointer-coarse:inline-flex pointer-coarse:items-center" data-testid="tag-summary-back">
        &larr; Settings
      </Link>
    </div>
  )
}

type CopyState = { tagId: number; status: 'copied' | 'failed'; count: number } | null

export function TagSummaryPage() {
  const { isAuthenticated, isLoading: authLoading } = useAuth()
  const navigate = route.useNavigate()
  const { tagId: rawId } = route.useParams()
  const id = parsePositiveId(rawId)
  const skip = !isAuthenticated || id === null
  const [pageState, setPageState] = useState<{ tagId: number | null; page: number }>({ tagId: id, page: 1 })
  const [copy, setCopy] = useState<CopyState>(null)

  useEffect(() => {
    if (!authLoading && !isAuthenticated) navigate({ to: '/login', search: { message: undefined } })
  }, [authLoading, isAuthenticated, navigate])

  // The tag's last answer shows until the refetch lands.
  const query = useGetTagSummaryQuery(id ?? 0, { skip, refetchOnMountOrArgChange: true })
  const view = useKept(`tag:${id}:summary`, query)

  if (authLoading) {
    return (
      <div className="min-h-screen flex items-center justify-center">
        <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-ink"></div>
      </div>
    )
  }
  if (!isAuthenticated) return null

  const shell = (body: ReactNode) => (
    <div className="max-w-5xl mx-auto min-w-0 px-3 py-6 sm:px-4 lg:px-6 space-y-6" data-testid="tag-summary-page">
      <BackLink />
      {body}
    </div>
  )

  // Errors first, so a failed load is never hidden behind the loading state.
  if (id === null || (view.refused && apiErrorStatus(query.error) === 404)) {
    return shell(
      <div className="card p-6" data-testid="tag-summary-not-found">
        <p className="text-base font-semibold text-ink">Tag not found</p>
      </div>,
    )
  }
  const loadError = (
    <div className="card p-6" data-testid="tag-summary-error">
      <LoadFailed message="Could not load this tag summary." onRetry={view.retry} retrying={view.retrying} />
    </div>
  )
  const report = view.data !== undefined && view.data.tag.id === id ? view.data : undefined
  if (view.refused || (!report && view.phase === 'error')) return shell(loadError)

  if (!report) {
    return shell(
      <div data-testid="tag-summary-loading" aria-busy="true" className="space-y-4">
        <SkeletonRows rows={4} />
        <span role="status" className="sr-only">Loading tag summary</span>
        <div>
          <Button variant="secondary" disabled>Copy as CSV</Button>
        </div>
      </div>,
    )
  }

  const rows = summaryRows(report)
  if (rows === null) return shell(loadError)

  const currency = report.currency as CurrencyCode
  // A refreshed report can hold fewer rows than the stored page reaches: clamp, and use this page for the pager too.
  const lastPage = Math.max(1, Math.ceil(rows.length / PAGE_SIZE))
  const page = Math.min(pageState.tagId === id ? pageState.page : 1, lastPage)
  const pageRows = rows.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE)
  const empty = report.transaction_count === 0
  const bothZero = report.unposted_count === 0 && report.transfer_count === 0
  const copyShown = copy !== null && copy.tagId === report.tag.id ? copy : null

  const copyCsv = async () => {
    try {
      if (!navigator.clipboard) throw new Error('No clipboard')
      await navigator.clipboard.writeText(csvOf(rows))
      setCopy({ tagId: report.tag.id, status: 'copied', count: rows.length })
    } catch {
      setCopy({ tagId: report.tag.id, status: 'failed', count: 0 })
    }
  }

  const notices: string[] = []
  if (report.unconverted_count > 0) {
    const n = report.unconverted_count
    notices.push(`${n} ${n === 1 ? 'transaction has' : 'transactions have'} no exchange rate and ${n === 1 ? 'is' : 'are'} left out of the ${currency} total`)
  }
  if (report.rate_stale) notices.push('Exchange rates are more than a day old')
  if (report.unposted_count > 0) {
    const n = report.unposted_count
    notices.push(`${n} unposted ${n === 1 ? 'transaction is' : 'transactions are'} left out`)
  }
  if (report.transfer_count > 0) {
    const n = report.transfer_count
    notices.push(`${n} ${n === 1 ? 'transfer is' : 'transfers are'} left out`)
  }

  return shell(
    <>
      <RefreshNotice of={[view]} />
      <header className="space-y-2" data-testid="tag-summary-header">
        <div className="flex min-w-0 items-center gap-3">
          <span
            className="h-4 w-4 shrink-0 rounded-full border border-line"
            style={{ backgroundColor: displayColor(report.tag.color, NO_COLOR) }}
            aria-hidden="true"
          />
          <h1 className="min-w-0 truncate text-2xl font-semibold text-ink" data-testid="tag-summary-title">{report.tag.name}</h1>
          <TagKindBadge tag={report.tag} />
        </div>
        <p className="text-sm text-muted" data-testid="tag-summary-meta">
          {report.period && <span data-testid="tag-summary-period">{periodText(report.period)} · </span>}
          <span data-testid="tag-summary-count">
            {report.transaction_count} {report.transaction_count === 1 ? 'transaction' : 'transactions'}
          </span>
        </p>
      </header>

      {notices.length > 0 && (
        <ul role="note" className="space-y-1 text-sm text-warn" data-testid="tag-summary-notices">
          {notices.map((text) => (
            <li key={text}>{text}</li>
          ))}
        </ul>
      )}

      {empty ? (
        <div className="card p-6" data-testid="tag-summary-empty">
          <p className="text-sm text-body">
            {bothZero ? 'No transactions carry this tag yet' : 'No posted debits or credits for this tag'}
          </p>
        </div>
      ) : (
        <>
          <section className="stat-card min-w-0 space-y-3" aria-label="Totals" data-testid="tag-summary-figures">
            <div>
              <p className="stat-label">Spent</p>
              <p className="stat-value break-words" data-testid="tag-summary-spent">{formatCurrencyExact(report.spent, currency)}</p>
            </div>
            <dl className="flex flex-wrap gap-x-6 gap-y-2 text-sm text-body">
              {report.by_currency.map((row) => (
                <div key={row.currency} data-testid="tag-summary-currency">
                  <dt className="text-xs text-muted">Paid in {row.currency}</dt>
                  <dd className="tnum break-words text-ink">{formatCurrencyExact(row.spent, row.currency)}</dd>
                </div>
              ))}
              {report.per_day !== null && (
                <div data-testid="tag-summary-per-day">
                  <dt className="text-xs text-muted">Per day</dt>
                  <dd className="tnum break-words text-ink">{formatCurrencyExact(report.per_day, currency)}</dd>
                </div>
              )}
              {!isZero(report.money_in) && (
                <div data-testid="tag-summary-money-in">
                  <dt className="text-xs text-muted">Money in</dt>
                  <dd className="tnum break-words text-ink">{formatCurrencyExact(report.money_in, currency)}</dd>
                </div>
              )}
            </dl>
          </section>

          <div className="grid gap-6 md:grid-cols-2">
            <BarList
              title="By category"
              testId="tag-summary-categories"
              currency={currency}
              rows={report.by_category.map((r) => ({ key: r.uncategorized ? '\u0000uncategorized' : r.name, name: r.name, spent: r.spent }))}
            />
            <BarList
              title="By account"
              testId="tag-summary-accounts"
              currency={currency}
              rows={report.by_account.map((r) => ({ key: r.account_id === null ? `hidden:${r.name}` : String(r.account_id), name: r.name, spent: r.spent }))}
            />
          </div>

          <section className="space-y-3" aria-labelledby="tag-summary-rows-heading">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <h2 id="tag-summary-rows-heading" className="text-lg font-semibold text-ink">Transactions</h2>
              <Button variant="secondary" onClick={() => void copyCsv()} data-testid="tag-summary-copy">
                Copy as CSV
              </Button>
            </div>
            {copyShown?.status === 'copied' && (
              <p role="status" className="text-sm text-ok" data-testid="tag-summary-copy-status">
                Copied {copyShown.count} {copyShown.count === 1 ? 'transaction' : 'transactions'}
              </p>
            )}
            {copyShown?.status === 'failed' && (
              <p role="alert" className="text-sm text-danger" data-testid="tag-summary-copy-error">Could not copy transactions</p>
            )}
            <ul className="card divide-y divide-line/50" data-testid="tag-summary-rows">
              {pageRows.map((row) => (
                <SummaryRowItem key={row.id} row={row} />
              ))}
            </ul>
            {rows.length > PAGE_SIZE && (
              <Pager
                total={rows.length}
                page={page}
                pageSize={PAGE_SIZE}
                label="Tag summary pages"
                testId="tag-summary-pager"
                onPage={(next) => setPageState({ tagId: id, page: next })}
              />
            )}
          </section>
        </>
      )}
    </>,
  )
}

function BarList({
  title,
  testId,
  currency,
  rows,
}: {
  title: string
  testId: string
  currency: CurrencyCode
  rows: { key: string; name: string; spent: string }[]
}) {
  // Width sizes the bar only and is never shown. When the largest value is 0 every bar is 0% wide, rows stay.
  const max = rows.reduce((top, row) => Math.max(top, Number(row.spent)), 0)
  return (
    <section className="min-w-0 space-y-3" data-testid={testId}>
      <h2 className="text-lg font-semibold text-ink">{title}</h2>
      <ul className="space-y-3">
        {rows.map((row) => (
          <li key={row.key} className="min-w-0" data-testid="tag-summary-bar-row">
            <div className="flex items-baseline justify-between gap-3 text-sm">
              <span className="min-w-0 truncate text-body">{row.name}</span>
              <span className="tnum shrink-0 text-ink">{formatCurrencyExact(row.spent, currency)}</span>
            </div>
            <div className="mt-1 h-1 w-full overflow-hidden rounded-full bg-line" aria-hidden="true">
              <div
                className="h-full bg-accent"
                style={{ width: `${max > 0 ? (Number(row.spent) / max) * 100 : 0}%` }}
                data-testid="tag-summary-bar"
              />
            </div>
          </li>
        ))}
      </ul>
    </section>
  )
}

function SummaryRowItem({ row }: { row: SummaryRow }) {
  const { item } = row
  const code = item.currency
  const original =
    item.view !== 'limited' && item.original_amount != null && item.original_currency
      ? formatCurrency(item.original_amount, item.original_currency)
      : null
  const fee = item.transaction_type === 'debit' && item.transfer_fee && item.transfer_fee > 0 ? formatCurrency(item.transfer_fee, code) : null
  return (
    <li className="flex min-w-0 items-start justify-between gap-3 p-3 sm:p-4" data-testid="tag-summary-row" data-transaction-id={item.id}>
      <div className="min-w-0 space-y-1">
        <p className="truncate text-sm font-medium text-ink" data-testid="tag-summary-row-description">{row.description}</p>
        <p className="text-xs text-muted">
          <span data-testid="tag-summary-row-day">{formatEntryDate(transactionDate(item))}</span>
          {' · '}
          <span className="break-words">{row.account}</span>
          {' · '}
          <span className="break-words">{row.category}</span>
          {' · '}
          <span className="font-medium">{row.typeLabel}</span>
        </p>
        <div className="min-w-0 max-w-full">
          <TagChips tags={item.tags} />
        </div>
      </div>
      <div className="shrink-0 text-right">
        <p className={`tnum text-sm ${amountClass(row.kind)}`} data-testid="tag-summary-row-amount">{formatAmount(row.kind, item.amount, code)}</p>
        {original && <p className="text-xs text-muted">Original {original}</p>}
        {fee && <p className="text-xs text-warn">Fee {fee}</p>}
      </div>
    </li>
  )
}
