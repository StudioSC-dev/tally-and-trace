/** Marks a spending wallet: its balance shows, and isn't counted in Forecast or in the month-end figures. */
export function NotInForecast() {
  return (
    <span className="inline-flex items-center rounded border border-line px-2 py-1 text-xs text-muted" data-testid="not-in-forecast">
      Not in Forecast
    </span>
  )
}
