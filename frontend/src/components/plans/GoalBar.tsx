/** How much of a goal's target is saved, as a bar. The figures beside it say it in words. */
export function GoalBar({ percent }: { percent: number }) {
  return (
    <div className="h-2 w-full overflow-hidden rounded-full bg-sunken" data-testid="goal-bar">
      <div className="h-full rounded-full bg-ink" style={{ width: `${Math.min(percent, 100)}%` }} />
    </div>
  )
}
