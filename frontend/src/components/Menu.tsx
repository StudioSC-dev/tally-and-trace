import { createContext, useContext, useEffect, useRef, useState } from 'react'
import type { ReactNode, RefObject } from 'react'
import { Link, useRouterState } from '@tanstack/react-router'
import type { LinkProps } from '@tanstack/react-router'
import { Button } from 'react-aria-components/Button'
import { Header } from 'react-aria-components/Header'
import { Menu as AriaMenu, MenuItem, MenuSection, MenuTrigger } from 'react-aria-components/Menu'
import { Popover } from 'react-aria-components/Popover'
import { Icon } from './Icon'
import type { IconName } from './Icon'

type Action = () => void

/** The action picked in the open menu, which runs once the menu is gone. */
const PickedContext = createContext<RefObject<Action | null> | null>(null)

/**
 * Runs the picked action when the panel leaves the page. While it is open the panel holds the focus, so an action that
 * opens a dialog has to wait: the button takes the focus back first, and the dialog can return it there.
 */
function RunPickedOnClose({ picked, button }: { picked: RefObject<Action | null>; button: RefObject<HTMLButtonElement | null> }) {
  useEffect(
    () => () => {
      const action = picked.current
      if (!action) return
      picked.current = null
      button.current?.focus()
      action()
    },
    [picked, button],
  )
  return null
}

interface MenuProps {
  /** What the button that opens the menu shows. */
  trigger: ReactNode
  triggerClassName: string
  'aria-label': string
  /** Shown above the items. It is read with them and cannot be chosen. */
  header: ReactNode
  /** `MenuLink`s and `MenuAction`s. */
  children: ReactNode
}

/**
 * A button that opens a list of actions, from React Aria. Arrows, Home and End move along it, Enter or Space picks,
 * and Escape, a press outside or a pick closes it and puts focus back on the button. The panel hangs under the
 * button's right end, on `<body>`, so it takes the page's colours wherever the button sits. Moving to another page
 * closes it (the browser's Back does so without a pick), because an open menu keeps the page behind it switched off.
 */
export function Menu({ trigger, triggerClassName, 'aria-label': label, header, children }: MenuProps) {
  const button = useRef<HTMLButtonElement>(null)
  const picked = useRef<Action | null>(null)
  const [isOpen, setOpen] = useState(false)
  const pathname = useRouterState({ select: (s) => s.location.pathname })
  useEffect(() => setOpen(false), [pathname])
  return (
    <MenuTrigger isOpen={isOpen} onOpenChange={setOpen}>
      <Button ref={button} className={triggerClassName}>{trigger}</Button>
      <Popover placement="bottom end" className="w-52 rounded border border-line bg-surface py-1 shadow-overlay" data-testid="menu-panel">
        <AriaMenu aria-label={label} className="outline-hidden">
          <MenuSection>
            <Header className="border-b border-line px-4 py-3 text-sm">{header}</Header>
            <PickedContext.Provider value={picked}>{children}</PickedContext.Provider>
          </MenuSection>
        </AriaMenu>
        <RunPickedOnClose picked={picked} button={button} />
      </Popover>
    </MenuTrigger>
  )
}

const ITEM = 'flex w-full cursor-pointer items-center gap-2 px-4 py-2 text-left text-sm text-body transition-colors duration-200 hover:bg-sunken hover:text-ink'

/** An item that opens a page. The router's own `Link` answers the press. */
export function MenuLink({ to, icon, children }: { to: LinkProps['to']; icon: IconName; children: string }) {
  return (
    <MenuItem href={to} textValue={children} className={ITEM} render={(props) => ('href' in props ? <Link {...props} to={to} /> : <div {...props} />)}>
      <Icon name={icon} />
      {children}
    </MenuItem>
  )
}

/** An item that does something, once the menu has closed. */
export function MenuAction({ onAction, icon, children }: { onAction: () => void; icon: IconName; children: string }) {
  const picked = useContext(PickedContext)
  return (
    <MenuItem
      onAction={() => {
        if (picked) picked.current = onAction
      }}
      textValue={children}
      className={ITEM}
    >
      <Icon name={icon} />
      {children}
    </MenuItem>
  )
}
