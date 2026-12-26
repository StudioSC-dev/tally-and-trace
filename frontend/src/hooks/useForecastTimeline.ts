// The forecast's figures for one period and tag (STU-991), as every page that shows a forecast asks for them and keeps
// them: the same request under the same key, so what one page has read the next one shows at once.
import { useEffect, useState } from 'react'
import { useAuth } from '../contexts/AuthContext'
import { HORIZONS } from '../components/forecast/periods'
import type { Period } from '../components/forecast/periods'
import { useGetForecastTimelineQuery } from '../store/api'
import { viewKey } from '../store/visitCache'
import { apiErrorStatus } from '../utils/apiError'
import { useKept } from './useKept'

/** The read Home's quick balances make, so coming from there asks for nothing more. */
export const ACTIVE_ACCOUNTS = { is_active: true, limit: 1000 }

// A pinned request the API refuses (the account is no longer usable) falls back to pooled.
const PIN_REFUSALS: readonly number[] = [400, 404]
const isPinRefusal = (error: unknown) => PIN_REFUSALS.includes(apiErrorStatus(error) ?? 0)

interface Asked {
  days: Period
  tag: number | undefined
  /** `main` is the main account alone, for who has one. */
  scope: 'main' | 'all'
}

export function useForecastTimeline({ days, tag, scope }: Asked) {
  const { isAuthenticated, user, refreshUser } = useAuth()
  const [refusedPin, setRefusedPin] = useState<number | null>(null)
  const pinnedId = user?.main_account_id ?? null
  const accountId = pinnedId !== null && scope === 'main' && refusedPin !== pinnedId ? pinnedId : undefined
  const pinLost = refusedPin !== null && (pinnedId === null || pinnedId === refusedPin)

  const args = {
    horizon: HORIZONS[days],
    // Always asked for, so the switch works at once.
    estimate: true as const,
    ...(tag !== undefined ? { tag } : {}),
    ...(accountId !== undefined ? { account_id: accountId } : {}),
  }
  const query = useGetForecastTimelineQuery(args, { skip: !isAuthenticated, refetchOnMountOrArgChange: true })
  const { error } = query
  // A pinned account's views share a prefix, so a refusal drops every range and tag of it.
  const pinPrefix = accountId !== undefined ? `forecast/pinned:${accountId}:` : undefined
  const view = useKept(
    pinPrefix !== undefined ? `${pinPrefix}${viewKey('timeline', args)}` : viewKey('forecast/timeline', args),
    query,
    pinPrefix !== undefined ? { refusals: PIN_REFUSALS, dropPrefix: pinPrefix } : {},
  )
  const kept = view.data
  // Only a response for the scope on screen: never a stale pooled or pinned one.
  const data = kept && (kept.account?.account_id ?? undefined) === accountId ? kept : undefined
  const refused = accountId !== undefined && isPinRefusal(error)

  useEffect(() => {
    if (!refused || accountId === undefined) return
    setRefusedPin(accountId)
    void refreshUser()
  }, [refused, accountId, refreshUser])

  return {
    args,
    query,
    view,
    data,
    /** The name of the one account the figures are of. */
    accountName: data?.account ? data.account.account_name ?? 'your main account' : undefined,
    /** The main account, and whether the forecast is of it alone. */
    pinnedId,
    accountId,
    /** The server refuses it, so the forecast is of every cash account. */
    pinLost,
    /** Its request was just refused: the one without it is on its way. */
    refused,
  }
}
