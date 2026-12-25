import { useId } from 'react'
import { useAnimations } from '../hooks/useAnimations'
import { Switch } from './Switch'

/** The Animations setting's card on Settings. The device's own wish for less motion wins, and the switch keeps its value. */
export function AnimationsSetting() {
  const { on, lessAsked, toggle } = useAnimations()
  const helperId = useId()
  return (
    <section className="card" data-testid="animations-settings">
      <div className="flex items-center justify-between gap-4 p-4 sm:p-6">
        <div>
          <h2 className="text-lg font-semibold text-ink">Animations</h2>
          <div id={helperId} className="space-y-1 text-sm">
            <p className="text-muted">Movement when you open, choose or change something. Applies to this device only.</p>
            {lessAsked && <p className="text-body">Your device asks for less motion, so nothing moves.</p>}
          </div>
        </div>
        <Switch on={on} onToggle={toggle} aria-label="Animations" aria-describedby={helperId} data-testid="animations-switch" />
      </div>
    </section>
  )
}
