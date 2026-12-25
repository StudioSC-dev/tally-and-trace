import { Button } from '../Button'

/** Under a list that starts with its first items (`useShowMore`). It is gone when all of them show. */
export function ShowMore({ next, onPress, 'data-testid': testId }: { next: number; onPress: () => void; 'data-testid': string }) {
  if (next === 0) return null
  return (
    <div className="border-t border-line/50 p-4 sm:px-6">
      <Button variant="secondary" onClick={onPress} data-testid={testId}>Show {next} more</Button>
    </div>
  )
}
