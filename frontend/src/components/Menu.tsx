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
import { Spinner } from './Loading'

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
  /** The menu's name, and the button's too when the button shows only an icon. */
  'aria-label': string
  /** The button shows no words of its own, so it takes the menu's name. */
  iconOnly?: boolean
  /** Shown above the items. It is read with them and cannot be chosen. */
  header?: ReactNode
  /** It can't be opened for now. */
  disabled?: boolean
  /** A picked action's save is under way: the button keeps its place and the focus, says "Saving…" and does not open. */
  pending?: boolean
  /** The button's test id. */
  'data-testid'?: string
  /** `MenuLink`s and `MenuAction`s. */
  children: ReactNode
}

/**
 * A button that opens a list of actions, from React Aria. Arrows, Home and End move along it, Enter or Space picks,
 * and Escape, a press outside or a pick closes it and puts focus back on the button. The panel hangs under the
 * button's right end, on `<body>`, so it takes the page's colours wherever the button sits. Any change of location
 * closes it (the browser's Back does so without a pick), because an open menu keeps the page behind it switched off.
 */
export function Menu({ trigger, triggerClassName, 'aria-label': label, iconOnly = false, header, disabled = false, pending = false, 'data-testid': testId, children }: MenuProps) {
  const button = useRef<HTMLButtonElement>(null)
  const picked = useRef<Action | null>(null)
  const [isOpen, setOpen] = useState(false)
  const href = useRouterState({ select: (s) => s.location.href })
  useEffect(() => setOpen(false), [href])
  const items = <PickedContext.Provider value={picked}>{children}</PickedContext.Provider>
  return (
    <MenuTrigger isOpen={isOpen && !pending} onOpenChange={(open) => setOpen(open && !pending)}>
      <Button ref={button} isDisabled={disabled} isPending={pending} className={triggerClassName} aria-label={iconOnly && !pending ? label : undefined} data-testid={testId}>
        {pending ? (
          <>
            <Spinner size="sm" />
            <span className="sr-only">Saving…</span>
          </>
        ) : (
          trigger
        )}
      </Button>
      <Popover placement="bottom end" className="menu-panel w-52 rounded border border-line bg-surface py-1 shadow-overlay" data-testid="menu-panel">
        <AriaMenu aria-label={label} className="outline-hidden">
          {header ? (
            <MenuSection>
              <Header className="border-b border-line px-4 py-3 text-sm">{header}</Header>
              {items}
            </MenuSection>
          ) : (
            items
          )}
        </AriaMenu>
        <RunPickedOnClose picked={picked} button={button} />
      </Popover>
    </MenuTrigger>
  )
}

const ITEM = 'tap-target flex w-full items-center gap-2 px-4 py-2 text-left text-sm text-body focus-visible:rounded'
const ENABLED = 'cursor-pointer transition-colors duration-fast hover:bg-sunken hover:text-ink'

/** An item that opens a page. The router's own `Link` answers the press. */
export function MenuLink({ to, params, icon, children }: { to: LinkProps['to']; params?: LinkProps['params']; icon?: IconName; children: string }) {
  return (
    <MenuItem href={to} textValue={children} className={`${ITEM} ${ENABLED}`} render={(props) => ('href' in props ? <Link {...props} to={to} params={params} /> : <div {...props} />)}>
      {icon && <Icon name={icon} />}
      {children}
    </MenuItem>
  )
}

/** An item that does something, once the menu has closed. `disabled` while it can't be chosen, and `title` says why. */
export function MenuAction({ onAction, icon, disabled = false, title, children }: { onAction: () => void; icon?: IconName; disabled?: boolean; title?: string; children: string }) {
  const picked = useContext(PickedContext)
  return (
    <MenuItem
      onAction={() => {
        if (picked) picked.current = onAction
      }}
      isDisabled={disabled}
      textValue={children}
      className={`${ITEM} ${disabled ? 'opacity-50' : ENABLED}`}
    >
      {icon && <Icon name={icon} />}
      {title ? <span title={title}>{children}</span> : children}
    </MenuItem>
  )
}
