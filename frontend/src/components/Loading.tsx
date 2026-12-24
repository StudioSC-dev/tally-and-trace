// Shared loading markup: skeleton placeholders and one spinner. Tokens only.

import { useEffect, useState } from 'react'

function join(...parts: Array<string | undefined>): string {
  return parts.filter(Boolean).join(' ')
}

export type SkeletonTone = 'default' | 'strong'

interface SkeletonProps {
  className?: string
  /** `strong` is for skeletons on `bg-sunken` tiles. */
  tone?: SkeletonTone
}

/** A still placeholder block: no pulse, since nothing animates on page load. Always hidden from assistive technology. */
export function Skeleton({ className, tone = 'default' }: SkeletonProps) {
  return (
    <div
      aria-hidden="true"
      className={join(tone === 'strong' ? 'bg-line-strong' : 'bg-line', className)}
    />
  )
}

interface SkeletonRowsProps {
  rows: number
  className?: string
}

/** Stacked row-height skeletons. */
export function SkeletonRows({ rows, className }: SkeletonRowsProps) {
  return (
    <div className={join('space-y-2', className)}>
      {Array.from({ length: rows }, (_, index) => (
        <Skeleton key={index} className="h-12 w-full" />
      ))}
    </div>
  )
}

export type SpinnerSize = 'xs' | 'sm' | 'md' | 'lg'
export type SpinnerTone = 'default' | 'current'

const SPINNER_SIZE: Record<SpinnerSize, string> = {
  xs: 'h-3.5 w-3.5 border',
  sm: 'h-4 w-4 border-2',
  md: 'h-8 w-8 border-2',
  lg: 'h-12 w-12 border-2',
}

const SPINNER_TONE: Record<SpinnerTone, string> = {
  default: 'border-line border-t-ink',
  current: 'border-current border-t-transparent',
}

interface SpinnerProps {
  size?: SpinnerSize
  tone?: SpinnerTone
  className?: string
}

/** A turning ring. Decorative: the caller supplies any announced status. */
export function Spinner({ size = 'md', tone = 'default', className }: SpinnerProps) {
  return (
    <span
      data-testid="spinner"
      aria-hidden="true"
      className={join('inline-block animate-spin motion-reduce:animate-none rounded-full', SPINNER_SIZE[size], SPINNER_TONE[tone], className)}
    />
  )
}

interface PageLoaderProps {
  label?: string
  className?: string
}

/** A full-screen centred spinner, with an optional visible label beneath it. */
export function PageLoader({ label, className }: PageLoaderProps) {
  return (
    <div role="status" className={join('flex min-h-screen items-center justify-center', className)}>
      {label ? (
        <div className="text-center">
          <div className="mb-4 flex justify-center">
            <Spinner size="lg" />
          </div>
          <p className="text-body">{label}</p>
        </div>
      ) : (
        <>
          <Spinner size="md" />
          <span className="sr-only">Loading</span>
        </>
      )}
    </div>
  )
}

export type LoadingLineSize = 'xs' | 'sm'

interface LoadingLineProps {
  children: string
  size?: LoadingLineSize
  className?: string
}

/** A one-line muted loading message. */
export function LoadingLine({ children, size = 'sm', className }: LoadingLineProps) {
  return <p role="status" className={join(size === 'xs' ? 'text-xs' : 'text-sm', 'text-muted', className)}>{children}</p>
}

/** How long an area may load before it offers a reload (STU-605: was the screen loader's offer). */
export const SLOW_RELOAD_MS = 20_000

/**
 * On a touch screen the Reload button is 44px tall on a line of 16px, so it reaches out of the line without moving it:
 * above and below, or only upwards where controls sit just below.
 */
const RELOAD_REACH = {
  around: 'pointer-coarse:-my-3.5',
  up: 'pointer-coarse:-mt-7 pointer-coarse:inline-flex pointer-coarse:items-end pointer-coarse:justify-center',
} as const

/**
 * Inline "Still loading. Reload" for one slow area: shown once `active` has held for
 * SLOW_RELOAD_MS, gone when it ends. Nothing else is blocked meanwhile.
 */
export function SlowReload({ active, className, reach = 'around' }: { active: boolean; className?: string; reach?: 'around' | 'up' }) {
  const [slow, setSlow] = useState(false)
  useEffect(() => {
    if (!active) {
      setSlow(false)
      return
    }
    const timer = setTimeout(() => setSlow(true), SLOW_RELOAD_MS)
    return () => clearTimeout(timer)
  }, [active])
  if (!active || !slow) return null
  return (
    <span className={join('inline-flex items-center gap-1 text-xs text-muted', className)} data-testid="slow-reload">
      Still loading.
      <button type="button" onClick={() => window.location.reload()} className={join('tap-target underline focus-ring', RELOAD_REACH[reach])} data-testid="slow-reload-button">
        Reload
      </button>
    </span>
  )
}
