import { useNavigate } from '@tanstack/react-router'
import { SegmentedControl } from './SegmentedControl'

const PAGES = { mine: '/accounts', household: '/accounts/household' } as const
const OPTIONS = [
  { value: 'mine', label: 'Mine', testId: 'whose-mine' },
  { value: 'household', label: 'Household', testId: 'whose-household' },
] as const

/** The switch in the title of Accounts: your own, or a Household. Each is a page with an address of its own. */
export function WhoseAccounts({ value }: { value: keyof typeof PAGES }) {
  const navigate = useNavigate()
  return (
    <SegmentedControl
      strip
      className="flex space-x-1 p-1 max-sm:flex-1"
      aria-label="Whose accounts"
      data-testid="whose-accounts"
      options={OPTIONS}
      value={value}
      onChange={(next) => {
        if (next !== value) void navigate({ to: PAGES[next] })
      }}
      segmentClassName="px-4 py-1.5 text-sm max-sm:flex-auto max-sm:px-2"
    />
  )
}
