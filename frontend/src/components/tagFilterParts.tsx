import { useEffect, useRef } from 'react'
import type { RefObject } from 'react'
import { useAuth } from '../contexts/AuthContext'
import { useKept } from '../hooks/useKept'
import { useWindowCode } from '../hooks/useWindowCode'
import { useGetTagsQuery } from '../store/api'
import { pageCode } from '../store/pageCode'
import { viewKey } from '../store/visitCache'
import { Button } from './Button'
import { Icon } from './Icon'

/** The window and its field are only needed once Filters is pressed, so they come in a file of their own as the press approaches. */
const windowCode = pageCode(() => import('./TagFilterWindow').then(({ TagFilterWindow }) => TagFilterWindow))

/** The tag a page is filtered by, with the way to drop it. Its name is left out while the tags aren't known. */
export function TagChip({ name, onRemove }: { name: string | undefined; onRemove: () => void }) {
  return (
    <Button
      variant="secondary"
      onClick={onRemove}
      className="flex min-h-7 w-fit max-w-full gap-1.5 px-3 py-0.5"
      aria-label={`Remove the tag filter${name === undefined ? '' : `: ${name}`}`}
      title={name}
      data-testid="tag-filter-chip"
    >
      <span className="truncate">{name ?? 'Tag'}</span>
      <Icon name="close" />
    </Button>
  )
}

/**
 * A page's tag filter (STU-1019): the Filters button with the window it opens, and the chip that says which tag is on.
 * The page places both, and holds the tag in its address. `heading` takes the focus where there is no button to give it
 * to; left out, that is the page's title.
 */
// eslint-disable-next-line react-refresh/only-export-components -- the chip is drawn by it, and by Activity alone
export function useTagFilter(value: number | undefined, onChange: (tag: number | undefined) => void, heading?: RefObject<HTMLElement | null>) {
  const { isAuthenticated } = useAuth()
  const { data: tags, failed, refused, retrying } = useKept(viewKey('tags'), useGetTagsQuery(undefined, { skip: !isAuthenticated }))
  const { Window, opening, fetch, show, close } = useWindowCode(windowCode)
  const button = useRef<HTMLButtonElement>(null)

  const tag = tags?.find(({ id }) => id === value)
  // A tag deleted since it was chosen must not leave the page filtered by an id that no longer shows anywhere. Only an
  // answer says that: the list kept from an earlier visit doesn't have the tags made since.
  const gone = value !== undefined && tags && !tag && !retrying && !failed
  useEffect(() => {
    if (gone) onChange(undefined)
  }, [gone, onChange])

  /** What has the focus once the window or the chip has gone. */
  const next = () => (tags?.length ? button.current : heading?.current ?? document.querySelector<HTMLElement>('main h1'))

  return {
    button: (
      <>
        {(tags ? tags.length > 0 : !failed && !refused) && (
          <Button
            ref={button}
            variant="secondary"
            // Its room is kept while the tags are on their way, so that nothing moves when they come.
            className={`shrink-0 max-md:min-h-11 max-md:w-11 max-md:px-0 ${tags ? '' : 'invisible'}`}
            aria-haspopup="dialog"
            aria-expanded={!!Window}
            onHoverStart={fetch}
            onFocus={fetch}
            onClick={show}
            pending={opening}
            pendingLabel="Opening…"
            iconOnly
            data-testid="tag-filters-toggle"
          >
            <Icon name="filter" />
            <span className="max-md:sr-only">Filters</span>
          </Button>
        )}
        {Window && <Window value={value} onChange={onChange} onClose={close} returnFocus={next} />}
      </>
    ),
    chip: value !== undefined && !gone && (
      <TagChip
        name={tag?.name}
        onRemove={() => {
          onChange(undefined)
          next()?.focus()
        }}
      />
    ),
  }
}
