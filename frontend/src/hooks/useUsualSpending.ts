// Whether usual spending counts in a forecast (STU-992): worked out and kept here for every page that shows one. It is
// one choice for the person, for every currency. It answers at once and is saved behind, and answers that were asked
// for before the save show it too.
import { useCallback, useMemo, useSyncExternalStore } from 'react'
import type { CashflowTimeline, CurrencyCode, EstimateMode } from '@tally-trace/shared'
import { useUpdateEstimateSettingsMutation } from '../store/api'
import { currentSessionGeneration } from '../store/baseQuery'
import { answerOrder, orderNow } from '../store/visitCache'
import { countsUnder, figuresIn, modeFor, usualBalance } from '../utils/estimate'
import type { UsualBalance } from '../utils/estimate'
import { useToast } from './useToast'

interface Choice {
  mode: EstimateMode
  /** The save is on its way. */
  saving: boolean
  /** Answers to requests sent before this don't know the choice. */
  until: number
}

/** The choice made in this visit, and in which session: the next person starts without one. */
let choice: Choice | null = null
let madeIn = currentSessionGeneration()
const listeners = new Set<() => void>()

const read = (): Choice | null => (madeIn === currentSessionGeneration() ? choice : null)
const subscribe = (listener: () => void): (() => void) => {
  listeners.add(listener)
  return () => listeners.delete(listener)
}
function choose(next: Choice | null): void {
  choice = next
  madeIn = currentSessionGeneration()
  listeners.forEach((listener) => listener())
}

interface UsualSpending {
  /** The balances with usual spending, of the currencies it counts for. Never one without figures to show. */
  balances: ReadonlyMap<CurrencyCode, UsualBalance>
  /** A press is being saved. Until it is, another does nothing. */
  saving: boolean
  /** Turns it on or off, from what it is for `currency`. */
  toggle: (currency: CurrencyCode) => void
}

export function useUsualSpending(timeline: CashflowTimeline | undefined): UsualSpending {
  const made = useSyncExternalStore(subscribe, read)
  const [save] = useUpdateEstimateSettingsMutation()
  const say = useToast()
  const pressed = made && timeline && answerOrder(timeline) < made.until ? made.mode : null

  const counts = useCallback(
    (currency: CurrencyCode): boolean => {
      const spent = figuresIn(timeline, currency)?.spent
      return spent !== undefined && (pressed === null ? spent.counts_by_default : countsUnder(pressed, spent.status))
    },
    [timeline, pressed],
  )

  const balances = useMemo(
    () =>
      new Map(
        (timeline?.by_currency ?? []).flatMap((r) => {
          const own = counts(r.currency) ? figuresIn(timeline, r.currency) : null
          return own ? [[r.currency, usualBalance(r, own.balance)] as const] : []
        }),
      ),
    [timeline, counts],
  )

  const send = useCallback(
    async (mode: EstimateMode): Promise<void> => {
      const before = read()
      if (before?.saving) return
      const session = currentSessionGeneration()
      choose({ mode, saving: true, until: Infinity })
      try {
        await save({ mode }).unwrap()
        if (session === currentSessionGeneration()) choose({ mode, saving: false, until: orderNow() })
      } catch {
        if (session !== currentSessionGeneration()) return
        choose(before)
        say("Couldn't save your choice. Try again.")
      }
    },
    [save, say],
  )

  return {
    balances,
    saving: made?.saving ?? false,
    toggle: (currency) => {
      const spent = figuresIn(timeline, currency)?.spent
      if (spent) void send(modeFor(spent.status, !counts(currency)))
    },
  }
}
