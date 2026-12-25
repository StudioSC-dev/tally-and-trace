// The Forecast page while it loads (STU-991): its shape, each part as tall as it will be, so nothing changes place.
import { Skeleton, SkeletonRows } from '../Loading'
import { ChartOutline } from './ChartSpace'
import { DayLineOutline } from './DayLine'
import { FiguresOutline } from './ForecastFigures'
import { SentenceSpace } from './ForecastSentence'
import { UsualSpace } from './UsualSpending'

export function SentenceOutline({ account }: { account: boolean }) {
  return (
    <SentenceSpace account={account} data-testid="forecast-sentence">
      <Skeleton className="h-5 w-40 rounded" />
      <Skeleton className="mt-1 h-4 w-full max-w-md rounded" />
    </SentenceSpace>
  )
}

export function PanelOutline() {
  return (
    <>
      <div className="card p-4 sm:p-6" data-testid="forecast-panel">
        <FiguresOutline />
        <DayLineOutline className="mt-4" />
        <div className="mt-3"><ChartOutline /></div>
        <UsualSpace />
      </div>
      <div className="card" data-testid="scheduled-items">
        <div className="border-b border-line p-4 sm:p-6"><Skeleton className="h-7 w-40 rounded" /></div>
        <SkeletonRows rows={8} className="p-4 sm:px-6" />
      </div>
    </>
  )
}
