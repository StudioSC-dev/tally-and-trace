import { createFileRoute } from '@tanstack/react-router'
import { ForecastPage } from '../pages/Forecast'
import { readForecast } from '../addresses/forecast'

export const Route = createFileRoute('/forecast')({
  component: ForecastPage,
  validateSearch: readForecast,
})
