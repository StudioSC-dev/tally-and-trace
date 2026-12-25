import { useState } from 'react'
import { pageWindow } from '@tally-trace/shared'
import type { WishlistOutlook } from '@tally-trace/shared'
import { formatCurrency } from '../../utils/currency'
import type { CurrencyCode } from '../../utils/currency'
import { Pager } from '../Pager'

const monthLabel = (ym: string) => {
  const d = new Date(`${ym}-01T00:00:00Z`)
  if (Number.isNaN(d.getTime())) return ym
  return new Intl.DateTimeFormat('en-US', { month: 'short', year: 'numeric', timeZone: 'UTC' }).format(d)
}

/** Months of the outlook shown per page. */
const OUTLOOK_PAGE_SIZE = 6

/**
 * Month by month, in the item's currency: the card installments already running, this item's payment, that month's
 * disposable income (the cash-flow forecast's net, which already counts the running installments) and the net
 * difference (disposable income less this item; for a purchased item whose installment exists, the forecast already
 * holds it, so the two are equal). A figure the API could not work out is a dash. Six months a page; the page lives
 * here, so hiding the outlook (which unmounts it) and showing it again opens on page 1.
 */
export function InstallmentOutlook({ id, outlook, linked }: { id: string; outlook: WishlistOutlook; linked: boolean }) {
  const [page, setPage] = useState(1)
  const currency = outlook.currency as CurrencyCode
  const money = (n: number | null | undefined) => (n == null ? '—' : formatCurrency(n, currency))
  // Clamped, so a refetch with fewer months (an edited term) never leaves an empty page.
  const current = pageWindow(outlook.months.length, page, OUTLOOK_PAGE_SIZE).page
  const shown = outlook.months.slice((current - 1) * OUTLOOK_PAGE_SIZE, current * OUTLOOK_PAGE_SIZE)
  return (
    <section id={id} className="mt-3" aria-labelledby={`${id}-heading`} data-testid="installment-outlook">
      <h4 id={`${id}-heading`} className="text-sm font-semibold text-ink">Installment outlook</h4>
      <div className="overflow-x-auto mt-2">
        <table className="w-full text-left text-xs">
          <thead>
            <tr className="text-muted">
              <th scope="col" className="py-1 pr-3 font-medium">Month</th>
              <th scope="col" className="py-1 pr-3 font-medium text-right">Existing installments</th>
              <th scope="col" className="py-1 pr-3 font-medium text-right">This item</th>
              <th scope="col" className="py-1 pr-3 font-medium text-right">Disposable income</th>
              <th scope="col" className="py-1 font-medium text-right">Net difference</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-line/50">
            {shown.map((m) => (
              <tr key={m.month} data-testid={`outlook-month-${m.month}`}>
                <th scope="row" className="py-1 pr-3 font-normal text-body whitespace-nowrap">{monthLabel(m.month)}</th>
                <td className="py-1 pr-3 text-right text-body">{money(m.existing_installments)}</td>
                <td className="py-1 pr-3 text-right text-body">{money(m.this_item)}</td>
                <td className="py-1 pr-3 text-right text-body" data-testid="outlook-disposable">{money(m.disposable)}</td>
                <td
                  className={`py-1 text-right ${m.net_difference != null && m.net_difference < 0 ? 'text-danger' : 'text-ink'}`}
                  data-testid="outlook-net-difference"
                >
                  {money(m.net_difference)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="mt-2">
        <Pager
          total={outlook.months.length}
          page={current}
          pageSize={OUTLOOK_PAGE_SIZE}
          onPage={setPage}
          label="Outlook months"
          testId="outlook-pager"
        />
      </div>
      {linked && (
        <p className="text-xs text-muted mt-2" data-testid="outlook-linked-note">
          This item's installment is already counted in the disposable income.
        </p>
      )}
      {(outlook.note || outlook.disposable_check.reason) && (
        <p className="text-xs text-muted mt-2">{[outlook.note, outlook.disposable_check.reason].filter(Boolean).join(' ')}</p>
      )}
    </section>
  )
}
