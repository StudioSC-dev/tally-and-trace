import { useLayoutEffect, useRef } from 'react'
import { Slider as AriaSlider, SliderThumb, SliderTrack } from 'react-aria-components/Slider'

interface SliderProps {
  'aria-label': string
  value: number
  onChange: (value: number) => void
  min: number
  max: number
  step: number
  /** A value in words. A screen reader says it in place of the number. */
  say: (value: number) => string
  /** Where a mark stands on the track. */
  mark?: number
  'data-testid'?: string
}

/**
 * A figure chosen along a line: React Aria's `Slider`, moved by dragging its thumb, by pressing the line, or with the
 * arrow keys. The thumb takes presses on 44px and is drawn smaller. The value in words and the names of its ends are the
 * caller's. A value between two steps shows as it is until the slider moves, and then it goes to a step.
 */
export function Slider({ value, onChange, min, max, step, say, mark, ...rest }: SliderProps) {
  const between = (value - min) % step !== 0
  const toStep = (next: number): void => {
    // One unit at a time is an arrow key: the next step that way. Anything else goes to the nearest.
    const way = Math.abs(next - value) === 1 ? (next > value ? Math.ceil : Math.floor) : Math.round
    onChange(between ? min + way((next - min) / step) * step : next)
  }
  // The library writes the number there, and takes no words for it.
  const input = useRef<HTMLInputElement>(null)
  useLayoutEffect(() => input.current?.setAttribute('aria-valuetext', say(value)))
  return (
    // The library puts a value on a step as soon as it is given one, so between two of them every unit is a step.
    <AriaSlider minValue={min} maxValue={max} step={between ? 1 : step} value={value} onChange={toStep} className="px-5.5" {...rest}>
      <SliderTrack className="slider-track relative h-11 w-full">
        <span aria-hidden="true" className="absolute inset-x-0 top-1/2 h-1 -translate-y-1/2 rounded-full bg-line-strong" />
        {mark !== undefined && <span aria-hidden="true" className="absolute top-1/2 h-3 w-0.5 -translate-1/2 bg-line-strong" style={{ left: `${((mark - min) / (max - min)) * 100}%` }} />}
        <SliderThumb inputRef={input} className="slider-thumb top-1/2 flex h-11 w-11 items-center justify-center">
          <span className="slider-knob h-6 w-6 rounded-full border-2 border-surface bg-accent" />
        </SliderThumb>
      </SliderTrack>
    </AriaSlider>
  )
}
