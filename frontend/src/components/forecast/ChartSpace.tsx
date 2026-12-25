// The forecast chart's place on the page (STU-991): the chart, or what stands there until its file is here.
import type { ComponentProps, ReactNode } from 'react'
import { LoadFailed } from '../Kept'
import { Skeleton } from '../Loading'
import type { useChartFile } from './chartFile'

type ChartFile = ReturnType<typeof useChartFile>

interface Props extends Omit<ComponentProps<NonNullable<ChartFile['Chart']>>, 'height'> {
  file: ChartFile
}

const Mark = ({ className, name }: { className: string; name: string }) => (
  <li className="flex items-center gap-2">
    <span aria-hidden="true" className={className} />
    {name}
  </li>
)

/** The balance is 248px high on a phone and 304px from 768px. The space is that, the bars' 20px title and their 144px. */
const Space = ({ children }: { children: ReactNode }) => (
  <div>
    <div className="h-103 md:h-117" data-testid="chart-space">{children}</div>
    <ul className="mt-3 flex flex-wrap gap-x-5 gap-y-1 text-sm text-muted" data-testid="chart-key">
      <Mark className="h-0.5 w-5 bg-ink" name="Balance" />
      <Mark className="size-3 bg-ok" name="In" />
      <Mark className="size-3 bg-line-strong" name="Out" />
    </ul>
  </div>
)

const Picture = () => <Skeleton className="h-full rounded" />

/** The same space before there are figures. */
export const ChartOutline = () => <Space><Picture /></Space>

export function ChartSpace({ file: { Chart, failed, again }, ...chart }: Props) {
  return (
    <Space>
      {Chart ? (
        <Chart {...chart} height="h-62 md:h-76" />
      ) : failed ? (
        <LoadFailed message="Couldn't load the chart" onRetry={again} className="h-full content-center justify-center" testId="chart-failed" />
      ) : (
        <div className="h-full" aria-busy="true" data-testid="chart-picture">
          <span role="status" className="sr-only">Loading the chart</span>
          <Picture />
        </div>
      )}
    </Space>
  )
}
