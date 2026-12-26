import { useId } from 'react'
import type { ReactNode } from 'react'
import type { Kept } from '../../hooks/useKept'
import { FAILED_NOTE, PanelMessage } from '../PanelMessage'

interface FrameProps {
  /** Names the part for tests, and with `-failed` and `-retry` what it says when its read failed. */
  part: string
  title: string
  /** The line under the title. */
  note?: ReactNode
  /** What the header offers, at its right end. */
  action?: ReactNode
  /** What the tour finds it by. */
  tour?: string
  children: ReactNode
}

/** A part of Home in its frame. The frame is there while the part loads, is empty or has failed, with the header as high as it will be. */
export function HomeFrame({ part, title, note, action, tour, children }: FrameProps) {
  const titleId = useId()
  return (
    <section className="card min-w-0" aria-labelledby={titleId} data-onboarding={tour} data-testid={part}>
      <div className={`flex min-h-17.25 ${note === undefined ? 'items-center' : 'items-start'} justify-between gap-3 border-b border-line py-3 pr-1 pl-3 md:pr-2 md:pl-4`}>
        <div className="min-w-0">
          <h2 id={titleId} className="text-lg font-semibold text-ink">{title}</h2>
          {note !== undefined && <div className="min-h-5 text-sm text-muted">{note}</div>}
        </div>
        {action}
      </div>
      {children}
    </section>
  )
}

/** What a part says when there is nothing to show because its read failed. It stays through its own retry, until that answers. */
export const HomeFailed = ({ part, title, retry, retrying }: { part: string; title: string; retry: () => void; retrying: boolean }) => (
  <PanelMessage
    failed
    icon="warning"
    title={title}
    note={FAILED_NOTE}
    action={{ label: 'Try again', variant: 'secondary', onClick: retry, pending: retrying, testId: `${part}-retry` }}
    testId={`${part}-failed`}
  />
)

interface Props<T> extends Omit<FrameProps, 'children'> {
  /** What it reads. Kept figures stay while a newer read is out or has failed. */
  view: Kept<T>
  /** What it says when its read failed with nothing kept. */
  failed: string
  /** What holds its room until the first figures. */
  outline: ReactNode
  children: (data: T) => ReactNode
}

/** A part that shows one read. */
export function HomePanel<T>({ view, failed, outline, children, ...frame }: Props<T>) {
  return (
    <HomeFrame {...frame}>
      {view.data !== undefined ? children(view.data) : view.failed || view.refused ? <HomeFailed part={frame.part} title={failed} retry={view.retry} retrying={view.retrying} /> : outline}
    </HomeFrame>
  )
}
