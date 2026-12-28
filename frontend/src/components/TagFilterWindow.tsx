import { useId } from 'react'
import { Button } from './Button'
import { Dialog } from './Dialog'
import { DialogHead } from './DialogHead'
import { TagFilter } from './TagFilter'

interface Props {
  value: number | undefined
  onChange: (tag: number | undefined) => void
  onClose: () => void
  returnFocus: () => HTMLElement | null | undefined
}

/** The Filters window of a page whose one filter in it is the tag. A choice applies at once to the page behind, so "Show results" only closes it. */
export function TagFilterWindow({ value, onChange, onClose, returnFocus }: Props) {
  const titleId = useId()
  return (
    <Dialog values={null} onClose={onClose} returnFocus={returnFocus} closesOutside aria-labelledby={titleId} className="dialog-fit flex flex-col" data-testid="tag-filter-window">
      <DialogHead className="flex items-start justify-between gap-4 px-5 pb-4 sm:px-6 md:pt-6" onClose={onClose} passedOver>
        <h2 id={titleId} className="text-lg font-semibold text-ink">Filters</h2>
      </DialogHead>
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-5 pt-1 pb-5 sm:px-6">
        <TagFilter value={value} onChange={onChange} className="w-full" />
      </div>
      <div className="flex shrink-0 flex-wrap justify-end gap-2 border-t border-line px-5 py-4 sm:px-6">
        {value !== undefined && (
          <Button variant="secondary" onClick={() => onChange(undefined)}>
            Reset filters
          </Button>
        )}
        <Button variant="primary" onClick={onClose} data-testid="show-results">
          Show results
        </Button>
      </div>
    </Dialog>
  )
}
