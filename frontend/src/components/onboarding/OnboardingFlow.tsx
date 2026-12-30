import { useState, useEffect, useLayoutEffect, useMemo, useRef, useId } from 'react'
import { useNavigate } from '@tanstack/react-router'
import { useCompleteOnboardingMutation } from '../../store/authApi'
import { SpotlightOverlay, type SpotlightRect } from './SpotlightOverlay'
import { resolveOnboardingTarget } from './resolveTarget'
import { placeBubble, BUBBLE_VIEWPORT_MARGIN } from './placeBubble'
import { Button } from '../Button'
import { mayMove } from '../../utils/motion'
import { useSaving } from '../../hooks/useSaving'

interface OnboardingStep {
  id: number
  title: string
  description: string
  targetSelector?: string
  navigateTo?: string
  content?: React.ReactNode
}

interface OnboardingFlowProps {
  onComplete?: () => void
  onSkip?: () => void
}

const TOTAL_STEPS = 8
const HIGHLIGHT_PADDING = 12
// Used until the bubble has rendered once and can be measured (w-80 ≈ 320px).
const BUBBLE_FALLBACK_SIZE = { width: 320, height: 200 }
// Clearance for the fixed top bar and the mobile bottom tab bar (both h-16).
const CHROME_CLEARANCE = 72
// Minimum gap between corrective re-scrolls, so a smooth scroll in progress is
// not restarted every frame.
const RESCROLL_INTERVAL_MS = 500
// Longer than that, as the first smooth scroll can come to nothing while a page loads.
const SCROLL_REST_MS = 700

function isInFixedLayer(element: HTMLElement) {
  for (let node: HTMLElement | null = element; node; node = node.parentElement) {
    if (getComputedStyle(node).position === 'fixed') return true
  }
  return false
}

// Nearest ancestor that clips the element, e.g. the desktop nav link strip,
// which scrolls sideways when the links do not fit (narrow desktop widths).
function clippingAncestor(element: HTMLElement) {
  for (let node = element.parentElement; node && node !== document.body; node = node.parentElement) {
    const style = getComputedStyle(node)
    if (style.overflowX !== 'visible' || style.overflowY !== 'visible') return node
  }
  return null
}

function isClippedBy(rect: DOMRect, container: HTMLElement) {
  const box = container.getBoundingClientRect()
  return rect.left < box.left || rect.right > box.right || rect.top < box.top || rect.bottom > box.bottom
}

// Scroll only the clipping container, by adjusting its scroll offsets directly.
// scrollIntoView would also be free to scroll the window, and for elements in
// a fixed layer browsers disagree on whether it does.
function revealWithinClippingAncestor(element: HTMLElement) {
  const container = clippingAncestor(element)
  if (!container) return
  const rect = element.getBoundingClientRect()
  const box = container.getBoundingClientRect()
  if (rect.left < box.left) container.scrollLeft -= Math.ceil(box.left - rect.left)
  else if (rect.right > box.right) container.scrollLeft += Math.ceil(rect.right - box.right)
  if (rect.top < box.top) container.scrollTop -= Math.ceil(box.top - rect.top)
  else if (rect.bottom > box.bottom) container.scrollTop += Math.ceil(rect.bottom - box.bottom)
}

// Bring a below-the-fold target to the middle of the screen. Nav items live in
// fixed bars and are always on screen, so the page is left alone and only the
// bar's own clipped strip is scrolled, if needed. Returns where the page will
// stop, if it was told to scroll.
function scrollTargetIntoView(element: HTMLElement) {
  if (isInFixedLayer(element)) {
    revealWithinClippingAncestor(element)
    return
  }
  const rect = element.getBoundingClientRect()
  if (rect.top >= CHROME_CLEARANCE && rect.bottom <= window.innerHeight - CHROME_CLEARANCE) {
    // A scroll still on its way to the last step's part would carry this one along: stop the page here.
    window.scrollBy(0, 0)
    return
  }
  const stop = scrollY + (rect.top + rect.bottom - innerHeight) / 2
  element.scrollIntoView({ block: 'center', inline: 'nearest', behavior: mayMove() ? 'smooth' : 'instant' })
  return Math.max(0, Math.min(stop, document.body.scrollHeight - innerHeight))
}

const FOCUSABLE = 'button:not([disabled]), [tabindex="0"]'

function focusableControls(bubble: HTMLElement) {
  return Array.from(bubble.querySelectorAll<HTMLElement>(FOCUSABLE))
}

// The step's primary button (Next / Get Started) takes focus, so Enter or Space
// moves on; it is the last control in the bubble.
function focusStepControl(bubble: HTMLElement) {
  const controls = focusableControls(bubble)
  const primary = controls[controls.length - 1] ?? bubble
  primary.focus({ preventScroll: true })
}

interface Size {
  width: number
  height: number
}

interface Target extends SpotlightRect {
  /** Where its top will be once the page has stopped: the bubble goes straight there. */
  rest: number
}

interface Geometry {
  element: HTMLElement | null
  target: Target | null
  bubble: Size
  viewport: Size
}

// Sub-pixel jitter is not worth a re-render
const GEOMETRY_EPSILON = 0.5

function numbersClose(a: number, b: number) {
  return Math.abs(a - b) <= GEOMETRY_EPSILON
}

function sameGeometry(a: Geometry | null, b: Geometry) {
  if (!a || a.element !== b.element) return false
  if (!numbersClose(a.bubble.width, b.bubble.width) || !numbersClose(a.bubble.height, b.bubble.height)) return false
  if (!numbersClose(a.viewport.width, b.viewport.width) || !numbersClose(a.viewport.height, b.viewport.height)) return false
  if (!a.target || !b.target) return a.target === b.target
  return (
    numbersClose(a.target.top, b.target.top) &&
    numbersClose(a.target.rest, b.target.rest) &&
    numbersClose(a.target.left, b.target.left) &&
    numbersClose(a.target.width, b.target.width) &&
    numbersClose(a.target.height, b.target.height)
  )
}

export function OnboardingFlow({ onComplete, onSkip }: OnboardingFlowProps) {
  const [currentStep, setCurrentStep] = useState(0)
  // Tagged with its step, so a target found for one step is never shown for another
  const [resolved, setResolved] = useState<{ step: number; element: HTMLElement } | null>(null)
  const targetElement = resolved?.step === currentStep ? resolved.element : null
  const bubbleRef = useRef<HTMLDivElement>(null)
  const skipRef = useRef<() => void>(() => {})
  // Where a scroll of the tour's own will leave the page, while it is on its way. Null once it is given up on.
  const landing = useRef<number | null | undefined>(undefined)
  const navigate = useNavigate()
  const [completeOnboarding] = useCompleteOnboardingMutation()
  const { saving, save } = useSaving()
  const [leaving, setLeaving] = useState<'skip' | 'done'>('done')
  const skipButton = useRef<HTMLButtonElement>(null)

  // Stop the user scrolling while the tour is active. overflow:hidden on the
  // root still allows programmatic scrolling, which the tour needs to bring
  // below-the-fold cards into view (body position:fixed did not).
  useEffect(() => {
    const root = document.documentElement
    const previousOverflow = root.style.overflow
    root.style.overflow = 'hidden'

    // The bubble's body text is the one region allowed to scroll, so long
    // copy stays readable on short screens.
    const inBubbleScroll = (e: Event) =>
      e.target instanceof Element && e.target.closest('[data-onboarding-scroll]') !== null

    // The tour is modal: keep Tab inside the bubble, let Escape skip, and
    // swallow keys that would otherwise scroll or act on the page behind.
    const handleKeyDown = (e: KeyboardEvent) => {
      const bubble = bubbleRef.current
      if (e.key === 'Escape') {
        e.preventDefault()
        e.stopPropagation()
        if (!e.repeat) skipRef.current()
        return
      }
      if (e.key === 'Tab' && bubble) {
        const controls = focusableControls(bubble)
        if (controls.length === 0) {
          e.preventDefault()
          bubble.focus({ preventScroll: true })
          return
        }
        const first = controls[0]
        const last = controls[controls.length - 1]
        const active = document.activeElement
        if (!bubble.contains(active) || (e.shiftKey && (active === first || active === bubble)) || (!e.shiftKey && active === last)) {
          e.preventDefault()
          ;(e.shiftKey ? last : first).focus({ preventScroll: true })
        }
        return
      }
      // Scrolling keys work inside the focused body text region
      if (inBubbleScroll(e)) return
      // Space presses the focused bubble button
      if (e.key === ' ' && e.target instanceof HTMLButtonElement && bubble?.contains(e.target)) return
      // Allow only Enter and the arrows through for navigation
      if (!['Enter', 'ArrowLeft', 'ArrowRight'].includes(e.key)) {
        e.preventDefault()
        e.stopPropagation()
      }
    }

    // Focus that lands outside the bubble (script, assistive tech) comes back
    const handleFocusIn = (e: FocusEvent) => {
      const bubble = bubbleRef.current
      if (bubble && e.target instanceof Node && !bubble.contains(e.target)) {
        focusStepControl(bubble)
      }
    }

    // Prevent scroll events
    const handleWheel = (e: WheelEvent) => {
      if (inBubbleScroll(e)) return
      e.preventDefault()
      e.stopPropagation()
    }
    
    // Prevent touch scroll
    const handleTouchMove = (e: TouchEvent) => {
      if (inBubbleScroll(e)) return
      e.preventDefault()
      e.stopPropagation()
    }
    
    window.addEventListener('keydown', handleKeyDown, { capture: true })
    document.addEventListener('focusin', handleFocusIn)
    window.addEventListener('wheel', handleWheel, { passive: false, capture: true })
    window.addEventListener('touchmove', handleTouchMove, { passive: false, capture: true })
    
    return () => {
      root.style.overflow = previousOverflow
      window.removeEventListener('keydown', handleKeyDown, { capture: true })
      document.removeEventListener('focusin', handleFocusIn)
      window.removeEventListener('wheel', handleWheel, { capture: true })
      window.removeEventListener('touchmove', handleTouchMove, { capture: true })
    }
  }, [])

  const steps: OnboardingStep[] = useMemo(() => [
    {
      id: 1,
      title: 'Welcome to Home',
      description: 'This is your overview, where you can see all your financial information at a glance.',
      targetSelector: '[data-onboarding="nav-home"]',
      navigateTo: '/',
    },
    {
      id: 2,
      title: 'Manage your accounts',
      description: 'Track all your accounts - cash, savings, checking, and credit cards - in one place.',
      targetSelector: '[data-onboarding="nav-accounts"]',
      navigateTo: '/accounts',
    },
    {
      id: 3,
      title: 'Record transactions',
      description: 'Add and categorize your income and expenses to keep track of your spending.',
      targetSelector: '[data-onboarding="nav-transactions"]',
      navigateTo: '/transactions',
    },
    {
      id: 4,
      title: 'Set financial goals',
      description: 'Create budgets, savings goals, and track your progress toward financial milestones.',
      targetSelector: '[data-onboarding="nav-allocations"]',
      navigateTo: '/allocations',
    },
    {
      id: 5,
      title: 'Current liquidity',
      description: 'See the money you can use now and your net worth, with the money in, money out and net for the selected period.',
      targetSelector: '[data-onboarding="leading-figure"]',
      navigateTo: '/',
    },
    {
      id: 6,
      title: 'Budgets',
      description: 'Monitor your spending against budget limits to stay on track with your financial goals.',
      targetSelector: '[data-onboarding="budget-envelopes"]',
      navigateTo: '/',
    },
    {
      id: 7,
      title: 'Due next',
      description: 'See the bills and income of the next 30 days, and mark them paid.',
      targetSelector: '[data-onboarding="upcoming-expenses"]',
      navigateTo: '/',
    },
    {
      id: 8,
      title: 'Spending breakdown',
      description: 'Open a breakdown of your posted spending by category for the dates shown, then pick a category to filter the list.',
      targetSelector: '[data-onboarding="spending-breakdown"]',
      navigateTo: '/transactions',
    },
  ], [])

  useEffect(() => {
    const step = steps[currentStep]
    if (step?.navigateTo) {
      navigate({ to: step.navigateTo as '/' })
    }
  }, [currentStep, navigate, steps])

  // Find the step's target, waiting for it if the page has not rendered it yet
  // (route change, dashboard still loading). Re-runs when the target is lost.
  useEffect(() => {
    if (targetElement) return
    const step = steps[currentStep]
    if (!step) return

    let done = false
    const attempt = () => {
      if (done) return
      const element = resolveOnboardingTarget(step.targetSelector)
      if (!element) return
      stop()
      setResolved({ step: currentStep, element })
      landing.current = scrollTargetIntoView(element)
    }
    const observer = new MutationObserver((records) => {
      // The tour's own re-renders (bubble and highlight moving) cannot reveal a target
      const external = records.some(
        (record) => !(record.target instanceof Element && record.target.closest('[data-onboarding-overlay]')),
      )
      if (external) attempt()
    })
    const stop = () => {
      done = true
      observer.disconnect()
      window.removeEventListener('resize', attempt)
    }

    // Attributes as well as childList: a target can be revealed by a class or
    // style change (a breakpoint-hidden container, a collapsed section) without
    // any node being added.
    observer.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['class', 'style', 'hidden'],
    })
    window.addEventListener('resize', attempt)
    attempt()

    return stop
  }, [currentStep, targetElement, steps])

  const handleNext = () => {
    if (currentStep < TOTAL_STEPS - 1) {
      setCurrentStep(currentStep + 1)
    } else {
      leave('done')
    }
  }

  const handlePrevious = () => {
    if (currentStep > 0) {
      setCurrentStep(currentStep - 1)
    }
  }

  // Either ends the tour, once: a second press of one, a press of the other and Escape do nothing until the answer is there.
  const leave = (by: 'skip' | 'done') =>
    void save(async () => {
      setLeaving(by)
      // Escape skips too, from the button that is now off.
      if (by === 'skip') skipButton.current?.focus({ preventScroll: true })
      try {
        await completeOnboarding().unwrap()
      } catch (error) {
        console.error(`Failed to ${by === 'skip' ? 'skip' : 'complete'} onboarding:`, error)
      }
      if (by === 'skip') onSkip?.()
      else onComplete?.()
    })

  skipRef.current = () => leave('skip')

  // Move focus into the bubble on every step
  useEffect(() => {
    if (bubbleRef.current) focusStepControl(bubbleRef.current)
  }, [currentStep])

  // Track the target, the bubble and the viewport every frame while a step is
  // active, so the highlight follows layout shifts (cards loading, smooth
  // scroll, resize). State only changes when something actually moved.
  // Whether the body text overflows; only then is it a (keyboard) scroll region
  const bodyRef = useRef<HTMLDivElement>(null)
  const lastBodyScrollable = useRef(false)
  const [bodyScrollable, setBodyScrollable] = useState(false)
  const titleId = useId()
  const descriptionId = useId()
  const lastGeometry = useRef<Geometry | null>(null)
  const [geometry, setGeometry] = useState<Geometry | null>(null)

  useLayoutEffect(() => {
    let frame = 0
    let lastRescroll = 0
    let changed = 0
    const targetIsFixed = targetElement ? isInFixedLayer(targetElement) : true
    const clipper = targetElement && targetIsFixed ? clippingAncestor(targetElement) : null
    const measure = () => {
      const now = performance.now()
      let target: Target | null = null
      if (targetElement) {
        const rect = targetElement.getBoundingClientRect()
        if (!targetElement.isConnected || rect.width === 0 || rect.height === 0) {
          // The target went away (re-render, route change): look for it again
          setResolved(null)
        } else {
          target = { top: rect.top, left: rect.left, width: rect.width, height: rect.height, rest: rect.top }
          // Content above the target grew after it was scrolled to (a card
          // finishing its own load) and pushed it off screen, or a nav link sits
          // under its strip's clip edge. The user cannot scroll during the
          // tour, so bring it back.
          const hidden = targetIsFixed
            ? clipper !== null && isClippedBy(rect, clipper)
            : rect.bottom <= CHROME_CLEARANCE || rect.top >= window.innerHeight - CHROME_CLEARANCE
          if (hidden && now - lastRescroll >= RESCROLL_INTERVAL_MS) {
            lastRescroll = now
            const stop = scrollTargetIntoView(targetElement)
            // Given up on, the page is still told to go, but the bubble no longer goes ahead of it.
            if (landing.current !== null) landing.current = stop
          }
          target.rest -= (landing.current ?? scrollY) - scrollY
        }
      }
      const bubble = bubbleRef.current
      const next: Geometry = {
        element: target ? targetElement : null,
        target,
        bubble: bubble ? { width: bubble.offsetWidth, height: bubble.offsetHeight } : BUBBLE_FALLBACK_SIZE,
        viewport: { width: window.innerWidth, height: window.innerHeight },
      }
      if (!sameGeometry(lastGeometry.current, next)) {
        lastGeometry.current = next
        setGeometry(next)
        changed = now
      }
      // There, or at rest short of it: from here on the bubble goes by where the target is.
      if (target && landing.current != null) {
        if (numbersClose(target.rest, target.top)) landing.current = undefined
        else if (now - changed > SCROLL_REST_MS) landing.current = null
      }
      const body = bodyRef.current
      const scrollable = !!body && body.scrollHeight > body.clientHeight + 1
      if (scrollable !== lastBodyScrollable.current) {
        lastBodyScrollable.current = scrollable
        setBodyScrollable(scrollable)
      }
      frame = requestAnimationFrame(measure)
    }
    measure()
    return () => cancelAnimationFrame(frame)
  }, [targetElement])

  const currentStepData = steps[currentStep]

  if (!currentStepData) {
    return null
  }

  const targetRect =
    targetElement && geometry?.element === targetElement ? geometry.target : null
  const bubbleLayout = placeBubble(
    targetRect && {
      top: targetRect.rest - HIGHLIGHT_PADDING,
      left: targetRect.left - HIGHLIGHT_PADDING,
      width: targetRect.width + HIGHLIGHT_PADDING * 2,
      height: targetRect.height + HIGHLIGHT_PADDING * 2,
    },
    geometry?.bubble ?? BUBBLE_FALLBACK_SIZE,
    geometry?.viewport ?? { width: window.innerWidth, height: window.innerHeight },
  )

  return (
    <SpotlightOverlay rect={targetRect} padding={HIGHLIGHT_PADDING}>
      {/* Always rendered, even before the target is found, so the tour can
          never strand the user behind the overlay without controls. */}
      <div
        ref={bubbleRef}
        className="absolute z-[10000] flex flex-col bg-surface rounded border border-line shadow-overlay pointer-events-auto w-80 max-w-[calc(100vw-2rem)]"
        style={{
          top: `${bubbleLayout.top}px`,
          left: `${bubbleLayout.left}px`,
          // Never taller than the viewport, so the controls cannot be clipped;
          // the measured (capped) height is what placeBubble positions.
          maxHeight: `${(geometry?.viewport.height ?? window.innerHeight) - BUBBLE_VIEWPORT_MARGIN * 2}px`,
        }}
        data-onboarding-controls
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={descriptionId}
        tabIndex={-1}
      >
        {/* Announces the step on entry; focus lands on the button, not the title */}
        <div className="sr-only" role="status" aria-live="polite">
          Step {currentStep + 1} of {TOTAL_STEPS}: {currentStepData.title}
        </div>
        <div className="flex min-h-0 flex-col p-4">
          {/* Progress indicator */}
          <div className="mb-3 shrink-0">
            <div className="flex items-center justify-between mb-2">
              <span className="text-xs font-medium text-body">
                Step {currentStep + 1} of {TOTAL_STEPS}
              </span>
              <Button
                ref={skipButton}
                variant="quiet"
                onClick={() => leave('skip')}
                pending={saving && leaving === 'skip'}
                disabled={saving && leaving !== 'skip'}
                className="-my-2 -mr-3 min-h-8 px-3 py-1 text-xs"
              >
                Skip
              </Button>
            </div>
            <div className="w-full bg-sunken rounded-full h-1.5">
              <div
                className="bg-ink h-1.5 rounded-full transition-all duration-300"
                style={{ width: `${((currentStep + 1) / TOTAL_STEPS) * 100}%` }}
              ></div>
            </div>
          </div>

          {/* Step content — the only part that scrolls when space is short */}
          <div
            ref={bodyRef}
            className="mb-4 min-h-0 overflow-y-auto overscroll-contain focus:outline-hidden focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-offset-2 focus-visible:outline-ink"
            data-onboarding-scroll
            {...(bodyScrollable
              ? { tabIndex: 0, role: 'region', 'aria-labelledby': titleId }
              : {})}
          >
            <h3 id={titleId} className="text-base font-semibold text-ink mb-1.5">
              {currentStepData.title}
            </h3>
            <p id={descriptionId} className="text-sm text-body">{currentStepData.description}</p>
          </div>

          {/* Navigation buttons */}
          <div className="flex shrink-0 flex-wrap items-center justify-between gap-3">
            <Button
              variant="secondary"
              onClick={handlePrevious}
              disabled={currentStep === 0 || saving}
              className="min-h-8 px-3 py-1"
            >
              Previous
            </Button>
            <Button
              variant="primary"
              onClick={handleNext}
              pending={saving && leaving === 'done'}
              disabled={saving && leaving !== 'done'}
              className="ml-auto min-h-8 py-1"
            >
              {currentStep === TOTAL_STEPS - 1 ? 'Get started' : 'Next'}
            </Button>
          </div>
        </div>
        
        {/* Arrow pointing to the highlighted element */}
        {bubbleLayout.placement !== 'center' && (
          <div
            className={`absolute w-0 h-0 border-8 border-transparent ${bubbleLayout.placement === 'bottom' ? 'border-b-surface -top-4 -translate-x-1/2' : bubbleLayout.placement === 'top' ? 'border-t-surface -bottom-4 -translate-x-1/2' : bubbleLayout.placement === 'right' ? 'border-r-surface -left-4 -translate-y-1/2' : 'border-l-surface -right-4 -translate-y-1/2' }`}
            style={
              bubbleLayout.placement === 'top' || bubbleLayout.placement === 'bottom'
                ? { left: bubbleLayout.arrowOffset }
                : { top: bubbleLayout.arrowOffset }
            }
          />
        )}
      </div>
    </SpotlightOverlay>
  )
}
