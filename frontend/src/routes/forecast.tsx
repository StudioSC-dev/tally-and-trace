import { createFileRoute } from '@tanstack/react-router'
import { splitPage } from '../components/splitPage'
import { readForecast } from '../addresses/forecast'

const page = splitPage(() => import('../pages/Forecast').then((m) => m.ForecastPage), 'signedIn')

export const Route = createFileRoute('/forecast')({
  component: page.component,
  beforeLoad: page.open,
  validateSearch: readForecast,
})
