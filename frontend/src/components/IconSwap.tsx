import { useLayoutEffect, useRef, useState } from 'react'
import { MOTION, mayMove, move } from '../utils/motion'
import { Icon } from './Icon'
import type { IconName } from './Icon'

const SEEN = { opacity: '1', scale: '1', filter: 'blur(0)' }
const GONE = { opacity: '0', scale: String(MOTION.icon.scale), filter: `blur(${MOTION.icon.blur}px)` }

/**
 * An icon that turns into another as `name` changes: the old one fades out as the new one fades in, each at half size
 * and blurred when it can't be seen. Changed back midway, both go on from what is on screen. The old one is only a
 * picture, and goes when it can no longer be seen. The control that holds it says what it does by its own label.
 */
export function IconSwap({ name }: { name: IconName }) {
  const [icons, setIcons] = useState<{ name: IconName; leaving?: IconName }>({ name })
  if (icons.name !== name) setIcons({ name, leaving: mayMove() ? icons.name : undefined })
  const ref = useRef<HTMLSpanElement>(null)
  useLayoutEffect(() => {
    if (!ref.current || icons.leaving === undefined) return
    const gone = () => setIcons((now) => (now === icons ? { name: now.name } : now))
    for (const icon of ref.current.children) {
      const leaves = icon.hasAttribute('data-leaving')
      const running = icon.getAnimations()
      const { opacity, scale, filter } = getComputedStyle(icon)
      const from = running.length > 0 ? { opacity, scale, filter } : leaves ? SEEN : GONE
      const animation = move(icon, [from, leaves ? GONE : SEEN], MOTION.icon, leaves ? 'forwards' : 'none')
      for (const last of running) last.cancel()
      if (leaves) animation.finished.then(gone, gone)
    }
  }, [icons])

  const shown = icons.leaving === undefined ? [icons.name] : [icons.name, icons.leaving].sort()
  return (
    <span ref={ref} className="relative inline-flex" data-icon-swap="">
      {shown.map((icon) => {
        const leaving = icon !== icons.name
        return (
          <span key={icon} className={leaving ? 'absolute inset-0 inline-flex' : 'inline-flex'} data-leaving={leaving ? '' : undefined}>
            <Icon name={icon} />
          </span>
        )
      })}
    </span>
  )
}
