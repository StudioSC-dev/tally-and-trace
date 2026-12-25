// The draft of the "Usual spending" window (STU-992), and how it is saved. Nothing is sent before `save`.
import { useRef, useState } from 'react'
import type { EstimateChoice, EstimateSettings } from '@tally-trace/shared'
import { asUsual, changesBetween, choicesIn, sameThing, withChange } from '../components/forecast/usualDraft'
import type { Change, Choices } from '../components/forecast/usualDraft'
import { useChooseEstimateEntryMutation, useGetEstimateSettingsQuery, useLeaveOutEstimateCategoryMutation, useUpdateEstimateSettingsMutation } from '../store/api'
import { currentSessionGeneration } from '../store/baseQuery'
import { apiErrorStatus } from '../utils/apiError'
import { useSaving } from './useSaving'

interface Held {
  /** The settings as they were read when the window opened: its lists stay as they make them. */
  settings: EstimateSettings
  /** What the server has by now, as far as this window knows. */
  saved: Choices
  /** What failed. It may have gone in all the same, with only its answer lost, so it is sent again whatever is wanted now. */
  unknown: readonly Change[]
  draft: Choices
}

const held = (settings: EstimateSettings): Held => {
  const saved = choicesIn(settings)
  return { settings, saved, unknown: [], draft: saved }
}

/** `onDone` closes the window. It is told whether the server has something new. */
export function useUsualDraft(onDone: (changed: boolean) => void) {
  const query = useGetEstimateSettingsQuery()
  const [now, setNow] = useState<Held | null>(null)
  if (now === null && query.currentData) setNow(held(query.currentData))
  const [failed, setFailed] = useState(false)
  /** The server has something new, or may have. */
  const mayHaveNew = useRef(false)
  const { saving, save: once } = useSaving()
  const [choosePurchase] = useChooseEstimateEntryMutation()
  const [leaveOutCategory] = useLeaveOutEstimateCategoryMutation()
  const [update] = useUpdateEstimateSettingsMutation()

  const send = (change: Change): Promise<unknown> => {
    if (change.kind === 'purchase') return choosePurchase({ id: change.id, choice: change.choice }).unwrap()
    if (change.kind === 'category') return leaveOutCategory({ id: change.id, leftOut: change.leftOut }).unwrap()
    return update({ adjust: change.adjust }).unwrap()
  }

  const saveAll = async ({ settings, saved, unknown, draft }: Held): Promise<void> => {
    const session = currentSessionGeneration()
    const changes = changesBetween(saved, draft, unknown)
    let server = saved
    let left = unknown
    setFailed(false)
    for (const change of changes) {
      const others = left.filter((c) => !sameThing(c, change))
      try {
        await send(change)
        mayHaveNew.current = true
      } catch (error) {
        // An entry or a category that is gone has nothing left to save.
        if (change.kind === 'adjust' || apiErrorStatus(error) !== 404) {
          mayHaveNew.current = true
          setNow({ settings, saved: server, unknown: [...others, change], draft })
          setFailed(true)
          return
        }
      }
      // The next person's choices are not these.
      if (session !== currentSessionGeneration()) return
      server = withChange(server, change)
      left = others
    }
    onDone(changes.length > 0 || mayHaveNew.current)
  }

  const change = (next: (choices: Choices) => Choices): void => setNow((was) => was && { ...was, draft: next(was.draft) })
  const opened = now && choicesIn(now.settings)
  return {
    /** Null until the settings are read. */
    settings: now?.settings ?? null,
    opened,
    draft: now?.draft ?? null,
    /** A purchase or a category differs from when the window opened, so only the server knows the total. */
    unsure: now !== null && opened !== null && changesBetween(opened, now.draft).some(({ kind }) => kind !== 'adjust'),
    unread: now === null && query.error !== undefined,
    reading: query.isFetching,
    readAgain: () => void query.refetch(),
    setAdjust: (adjust: number) => change((c) => withChange(c, { kind: 'adjust', adjust })),
    setLeftOut: (id: number, leftOut: boolean) => change((c) => withChange(c, { kind: 'category', id, leftOut })),
    setPurchase: (id: number, choice: EstimateChoice | null) => change((c) => withChange(c, { kind: 'purchase', id, choice })),
    reset: () => change(asUsual),
    saving,
    failed,
    save: () => {
      if (now) void once(() => saveAll(now))
    },
    close: () => onDone(mayHaveNew.current),
  }
}
