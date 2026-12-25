/** For someone with no Household to look at: none is shared with them, and none of their accounts is tagged. */
export function NoHousehold() {
  return (
    <div className="space-y-1" data-testid="no-household">
      <p className="text-base text-ink">No one shares with you yet</p>
      <p className="text-sm text-muted">Tag an account Household, or ask for a shared one.</p>
    </div>
  )
}
