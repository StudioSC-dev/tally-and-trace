import { creditCheckKey, formatEntryDate, isLimitedEvent } from '@tally-trace/shared'
import type { CardCharges, CreditCheck, DashboardSnapshot, FullCharge, LimitedCharge, MissedCharge } from '@tally-trace/shared'
import type { Kept } from '../../hooks/useKept'
import { useListedAccount } from '../../hooks/useListedAccount'
import { CreditCheckBadge, CreditSummary } from '../CreditSummary'
import { estimateText, estimateTitle } from '../../utils/fx'
import { HomePanel } from '../home/HomePanel'
import { LateLogos } from '../home/LateLogos'
import { Outline } from '../Kept'
import { PanelMessage } from '../PanelMessage'
import { StatusText } from '../StatusText'

const KIND_LABELS: Record<FullCharge['kind'], string> = {
  installment: 'Installment',
  subscription: 'Subscription',
  bill: 'Bill',
  pending: 'Pending',
  advance: 'Cash advance',
}

/** Missed months nobody has recorded yet: a month with a pending linked row is already Charged. */
const unrecorded = (card: CardCharges): Array<MissedCharge & { oldest_unlinked: string }> =>
  card.missed.filter((m): m is MissedCharge & { oldest_unlinked: string } => m.unlinked_count > 0 && m.oldest_unlinked !== null)

const chargeKey = (cardId: number, charge: FullCharge | LimitedCharge, index: number): string =>
  isLimitedEvent(charge)
    ? `${cardId}-${charge.public_id}-${index}`
    : `${cardId}-${charge.source}-${charge.source_id}-${charge.date}-${index}`

/** The credit check for a charge, keyed on its entry occurrence or its own day. */
const checkFor = (checks: readonly CreditCheck[], charge: FullCharge): CreditCheck | undefined => {
  const key = creditCheckKey({
    source: charge.source,
    source_id: charge.source_id,
    date: charge.original_date ?? charge.date,
    occurrence_date: charge.occurrence_date,
  })
  return checks.find((check) => creditCheckKey(check) === key)
}

/** The scheduled day of a charge that sits on a forced date; null for any other. */
const movedFrom = (charge: FullCharge | LimitedCharge): string | null => {
  if (isLimitedEvent(charge) || !charge.occurrence_date) return null
  const scheduled = charge.occurrence_date.slice(0, 10)
  return scheduled !== (charge.original_date ?? charge.date).slice(0, 10) ? scheduled : null
}

/**
 * "Oct 18th, 2026", or "Oct 18th, 2026 · was due Oct 12th, 2026" for an overdue one; a charge
 * on a forced date adds "(moved from ...)" naming its scheduled day.
 */
const dayText = (charge: FullCharge | LimitedCharge): string => {
  const base =
    charge.overdue && charge.original_date
      ? `${formatEntryDate(charge.date)} · was due ${formatEntryDate(charge.original_date)}`
      : formatEntryDate(charge.date)
  const scheduled = movedFrom(charge)
  return scheduled ? `${base} (moved from ${formatEntryDate(scheduled)})` : base
}

/**
 * Upcoming charges on each card over the next 30 days: recurring card expenses,
 * unposted card transactions and cash advances, plus any subscription or bill with
 * months nobody recorded. A card's charges reach cash through its statement, so they
 * are listed here rather than in Due next; a card with no statement cycle has its
 * bills there too. No total is shown.
 *
 * An owner or admin sees the card's available credit under its name (`credit`, which the
 * API serves to no one else), and a badge on each charge the credit check flags: it would
 * exceed available credit, is fine only with a planned payment, or could not be checked.
 * A card with a limit is listed even with no charges, for that line alone.
 *
 * Read only: occurrences are recorded in the Due and overdue section of the Transactions
 * page. A charge the caller sees Limited shows its name and day only.
 */
export function CardChargesPanel({ view }: { view: Kept<DashboardSnapshot> }) {
  const listed = useListedAccount()

  const body = (cards: readonly CardCharges[]) => {
    if (cards.length === 0) {
      return <PanelMessage icon="card" title="No card charges yet" note="Installments and subscriptions on a card show here." testId="card-charges-none" />
    }
    return (
      <div className="divide-y divide-line">
        {cards.map((card) => (
          <section key={card.account_id} className="space-y-3 p-3 md:p-4" data-testid="card-charges-card" aria-label={card.account_name}>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex max-w-full min-w-0 items-center gap-2">
                <h3 className="line-clamp-2 min-w-0 font-medium wrap-anywhere text-ink" data-testid="card-charges-name">{card.account_name}</h3>
                <LateLogos account={listed(card.account_id)} card />
              </div>
              <span className="text-xs text-muted">
                {card.currency}
                {!card.statement_cycle && <span data-testid="card-charges-no-cycle"> · no statement cycle, so its bills are also in Due next</span>}
              </span>
            </div>

            {card.credit && <CreditSummary credit={card.credit} />}

            {unrecorded(card).length > 0 && (
              <ul className="space-y-2" data-testid="card-missed">
                {unrecorded(card).map((item) => (
                  <li key={item.entry_id} className="flex items-start justify-between gap-3" data-testid="card-missed-row">
                    <div className="min-w-0">
                      <p className="text-sm font-medium wrap-anywhere text-ink">{item.name}</p>
                      <p className="text-xs text-warn" data-testid="card-missed-text">
                        {item.unlinked_count} missed since {formatEntryDate(item.oldest_unlinked)}
                      </p>
                    </div>
                  </li>
                ))}
              </ul>
            )}

            {card.charges.length > 0 && (
              <ul className="space-y-3" data-testid="card-charges-list">
                {card.charges.map((charge, index) => {
                  const key = chargeKey(card.account_id, charge, index)
                  if (isLimitedEvent(charge)) {
                    return (
                      <li key={key} className="flex items-start justify-between gap-3" data-testid="card-charge-row" data-view="limited">
                        <div className="min-w-0">
                          <p className="text-sm font-medium wrap-anywhere text-ink">{charge.display_name}</p>
                          <p className="text-xs text-muted">
                            {dayText(charge)} · Shared item
                          </p>
                        </div>
                        {charge.overdue && <StatusText tone="danger" className="shrink-0" data-testid="card-charge-overdue">Overdue</StatusText>}
                      </li>
                    )
                  }
                  const check = card.credit ? checkFor(card.credit.checks, charge) : undefined
                  return (
                    <li
                      key={key}
                      className="flex items-start justify-between gap-3"
                      data-testid="card-charge-row"
                      data-view={charge.view}
                      data-source={`${charge.source}:${charge.source_id}`}
                    >
                      <div className="min-w-0">
                        <p className="text-sm font-medium wrap-anywhere text-ink">{charge.name}</p>
                        <p className="text-xs text-muted">
                          {dayText(charge)} · <span data-testid="card-charge-kind">{KIND_LABELS[charge.kind]}</span>
                          {charge.overdue && (
                            <>
                              {' · '}
                              <StatusText tone="danger" data-testid="card-charge-overdue">Overdue</StatusText>
                            </>
                          )}
                        </p>
                        {check && <CreditCheckBadge check={check} />}
                      </div>
                      <div className="text-right space-y-1 shrink-0">
                        <p className="tnum text-sm font-semibold whitespace-nowrap text-ink" data-testid="card-charge-amount" title={estimateTitle(charge)}>
                          {estimateText(charge.amount, charge.currency, charge)}
                        </p>
                      </div>
                    </li>
                  )
                })}
              </ul>
            )}
          </section>
        ))}
      </div>
    )
  }

  return (
    <HomePanel
      part="card-charges"
      title="Card charges"
      note="Charges on your cards in the next 30 days. They are paid through each card's statement."
      view={view}
      failed="Couldn't load card charges"
      outline={<Outline label="Loading card charges" rows={4} className="px-3 py-1 md:px-4" testId="card-charges-outline" />}
    >
      {(snapshot) => body(snapshot.card_charges)}
    </HomePanel>
  )
}
