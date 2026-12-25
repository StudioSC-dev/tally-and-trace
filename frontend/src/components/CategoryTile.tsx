import type { TransactionType } from '@tally-trace/shared'
import { swatchOf, tokenColor } from '../utils/palette'
import { Icon } from './Icon'
import type { IconName } from './Icon'

/** A category has no picture of its own, so the icon says which way the money went. */
const ICONS: Record<TransactionType, IconName> = { credit: 'down', debit: 'receipt', transfer: 'transactions' }

interface Props {
  type: TransactionType
  /** The category's saved colour; none for a record with no category, or one that can't be read. */
  color?: string | null | undefined
}

/**
 * A record's category as its colour on a tile. A colour of the palette fills the tile; any other keeps the plain tile
 * with an edge in it, so the icon reads on both themes. It is decoration: the category's name stands in the row.
 */
export function CategoryTile({ type, color }: Props) {
  const swatch = swatchOf(color)
  const own = swatch === null ? color?.trim() || null : null
  return (
    <span
      aria-hidden
      className={`flex size-10 shrink-0 items-center justify-center rounded ${swatch === null ? 'bg-sunken text-body' : 'text-ink'}`}
      style={swatch !== null ? { backgroundColor: tokenColor(`swatch-${swatch}`) } : own !== null ? { boxShadow: `inset 0 0 0 2px ${own}` } : undefined}
      data-testid="category-tile"
      data-colour={swatch !== null ? `swatch-${swatch}` : own ?? 'none'}
    >
      <Icon name={ICONS[type]} />
    </span>
  )
}
