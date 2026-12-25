import type { CardCreditDetail, CardStatementsResponse, LimitedStatement, Statement, StatementDue } from '@tally-trace/shared'

type OpenCycle = NonNullable<CardCreditDetail['open_cycle']>

/** One close date of a card, from whichever of its two replies have it. */
export interface StatementLineView {
  /** The calendar day it closes. */
  close: string
  /** The day it is due. */
  due: string
  /** What is owed on it; null when neither reply has a total for it. */
  owed: number | null
  status: StatementDue['status'] | null
  /** Some charges have no exchange rate, so the total may be low. */
  incomplete: boolean
  /** Its dates, from the card's credit: a closed statement or the open cycle. Null when only the charges have it. */
  dates: StatementDue | OpenCycle | null
  /** The closed statement, from the card's credit, with its minimum. */
  statement: StatementDue | null
  /** Its charges, from the card's statements. */
  charges: Statement | LimitedStatement | null
  /** Listed for its moved dates alone: it has no total. */
  datesOnly: boolean
}

export interface CardStatementLists {
  /** The cycle open today: the first one closing today or later. */
  current: StatementLineView | null
  /** The ones that close after it, nearest first. */
  later: StatementLineView[]
  /** The closed ones, newest first. `older` ones show on request. */
  closed: { line: StatementLineView; older: boolean }[]
}

/** How many closed statements show at first. */
const LATEST = 6

const dayOf = (value: string): string => value.slice(0, 10)

function lineOf(close: string, statement: StatementDue | null, cycle: OpenCycle | null, charges: Statement | LimitedStatement | null): StatementLineView {
  const dates = statement ?? cycle
  const datesOnly = statement?.dates_only === true
  const own = datesOnly ? null : statement
  return {
    close,
    due: dayOf((dates ?? charges)?.due_date ?? close),
    owed: datesOnly ? null : (own?.owed ?? charges?.amount_due ?? null),
    status: datesOnly ? null : (own?.status ?? charges?.status ?? null),
    incomplete: own?.incomplete === true || charges?.incomplete === true,
    dates,
    statement,
    charges,
    datesOnly,
  }
}

/** Shown without asking: what is still to pay, and a statement whose dates were moved. */
const staysInView = ({ status, dates, datesOnly }: StatementLineView): boolean =>
  datesOnly || (status !== null && status !== 'paid') || dates?.close_overridden === true || dates?.start_overridden === true

/**
 * A card's statements, one line for each close date. Its owner and admins have two replies, `credit` (dates, what is
 * owed, the minimum) and `statements` (the charges), matched by the calendar day of the close; the second writes it with
 * a time. Where both have a date, an amount or a status, `credit` counts. `today` is Manila's day.
 */
export function cardStatementLists(
  credit: Pick<CardCreditDetail, 'statements' | 'open_cycle'> | null | undefined,
  statements: Pick<CardStatementsResponse, 'statements'> | null | undefined,
  today: string,
): CardStatementLists {
  const own = new Map((credit?.statements ?? []).map((s) => [dayOf(s.close_date), s] as const))
  const charges = new Map((statements?.statements ?? []).map((s) => [dayOf(s.close_date), s as Statement | LimitedStatement] as const))
  const cycle = credit?.open_cycle ?? null
  const days = new Set([...own.keys(), ...charges.keys(), ...(cycle ? [dayOf(cycle.close_date)] : [])])
  const lines = [...days]
    .sort()
    .map((day) => lineOf(day, own.get(day) ?? null, cycle && dayOf(cycle.close_date) === day ? cycle : null, charges.get(day) ?? null))
  const [current = null, ...later] = lines.filter((line) => line.close >= today)
  const closed = lines.filter((line) => line.close < today).reverse()
  return { current, later, closed: closed.map((line, index) => ({ line, older: index >= LATEST && !staysInView(line) })) }
}

/** A line of the list and the number it keeps. */
export interface KnownLine {
  id: number
  close: string
  /** The day its cycle usually closes; null while only the charges have it. */
  usual: string | null
}

/**
 * Gives each line a number of its own, which it keeps while its replies come in one by one: a line opened stays that
 * line. `known` are the lines shown before. The usual close tells a cycle whose close was moved, and the close tells a
 * line that only the charges had. When nothing changed, `known` itself is returned.
 */
export function identifyLines(lines: readonly Pick<StatementLineView, 'close' | 'dates'>[], known: readonly KnownLine[]): readonly KnownLine[] {
  const free = new Set(known)
  const take = (match: (line: KnownLine) => boolean): KnownLine | undefined => {
    const found = [...free].find(match)
    if (found) free.delete(found)
    return found
  }
  const wanted = lines.map(({ close, dates }) => ({ close, usual: dates ? dayOf(dates.usual_close) : null }))
  // Every usual close first, so that a stale reply's line can't take the number of the cycle that was moved from its day.
  const byUsual = wanted.map(({ usual }) => (usual === null ? undefined : take((line) => line.usual === usual)))
  let next = Math.max(0, ...known.map(({ id }) => id))
  const identified = wanted.map(({ close, usual }, index) => {
    const before = byUsual[index] ?? take((line) => line.close === close && (usual === null || line.usual === null))
    return { id: before?.id ?? ++next, close, usual: usual ?? before?.usual ?? null }
  })
  const same = identified.length === known.length && identified.every((line, i) => line.id === known[i]?.id && line.close === known[i].close && line.usual === known[i].usual)
  return same ? known : identified
}
