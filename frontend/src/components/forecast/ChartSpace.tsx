// The forecast chart's place on the page (STU-991): the chart, or what stands there until its file is here.
import type { ComponentProps, ReactNode } from 'react'
import { LoadFailed } from '../Kept'
import { Skeleton } from '../Loading'
import type { useChartFile } from './chartFile'

type ChartFile = ReturnType<typeof useChartFile>

interface Props extends ComponentProps<NonNullable<ChartFile['Chart']>> {
  file: ChartFile
}

const Mark = ({ className, name }: { className: string; name: string }) => (
  <li className="flex items-center gap-2">
    <span aria-hidden="true" className={className} />
    {name}
  </li>
)

/** The names of the lines. `alone` is what the first is called without the others. */
export const LineMarks = ({ usual, alone }: { usual: boolean; alone: string }) => (
  <>
    <Mark className="h-0.5 w-5 bg-ink" name={usual ? 'Scheduled' : alone} />
    {usual && <Mark className="w-5 border-t-2 border-dashed border-muted" name="With usual spending" />}
    {usual && <Mark className="h-3 w-5 bg-muted/25" name="Likely range" />}
  </>
)

/** The balance is 248px high on a phone and 304px from 768px. The space is that, the bars' 20px title and their 144px. */
const Space = ({ usual = false, children }: { usual?: boolean; children: ReactNode }) => (
  <div>
    <div className="h-103 md:h-117" data-testid="chart-space">{children}</div>
    {/* On a phone the names take two rows with usual spending. They keep the room without it, so the switch under them stays put. */}
    <ul className="mt-3 flex min-h-11 flex-wrap content-start gap-x-5 gap-y-1 text-sm text-muted sm:min-h-5" data-testid="chart-key">
      <LineMarks usual={usual} alone="Balance" />
      <Mark className="size-3 bg-ok" name="In" />
      <Mark className="size-3 bg-line-strong" name="Out" />
    </ul>
  </div>
)

const Picture = () => <Skeleton className="h-full rounded" />

/** The same space before there are figures. */
export const ChartOutline = () => <Space><Picture /></Space>

/** The chart, or what stands in its place: a picture until its file is here, or a message when that failed. */
export function ChartOrWait({ file: { Chart, failed, again }, ...chart }: Props) {
  if (Chart) return <Chart {...chart} />
  if (failed) return <LoadFailed message="Couldn't load the chart" onRetry={again} className="h-full content-center justify-center" testId="chart-failed" />
  return (
    <div className="h-full" aria-busy="true" data-testid="chart-picture">
      <span role="status" className="sr-only">Loading the chart</span>
      <Picture />
    </div>
  )
}

export function ChartSpace(props: Omit<Props, 'height'>) {
  return (
    <Space usual={props.usual !== undefined}>
      <ChartOrWait {...props} height="h-62 md:h-76" />
    </Space>
  )
}
