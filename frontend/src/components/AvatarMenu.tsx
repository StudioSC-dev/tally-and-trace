import { useSelector } from 'react-redux'
import { useNavigate, useRouterState } from '@tanstack/react-router'
import { useAuth } from '../contexts/AuthContext'
import { useConfirm } from '../hooks/useConfirm'
import { useTheme } from '../hooks/useTheme'
import type { RootState } from '../store'
import { Icon } from './Icon'
import { Menu, MenuAction, MenuLink } from './Menu'

/**
 * The avatar and its menu: Settings, the theme switch and Sign out. The frame draws one of them, in the top bar from
 * 768px (`onBar`) and on the page's title line below it. On Settings it is what shows where you are: it gets the
 * current tab's fill, and words for a screen reader.
 */
export function AvatarMenu({ onBar = false }: { onBar?: boolean }) {
  const { user, logout: signOut } = useAuth()
  const askConfirm = useConfirm()
  const queued = useSelector((state: RootState) => state.outbox.entries.length)
  const { next, toggleTheme } = useTheme()
  const navigate = useNavigate()
  const onSettings = useRouterState({ select: (s) => s.location.pathname === '/settings' })
  // Saves still queued or failed are asked about first (STU-605); they stay on this device,
  // under this user, and come back at the next sign-in as "not confirmed".
  const logout = () => {
    if (queued === 0) {
      signOut()
      return
    }
    void askConfirm({
      title: 'Sign out with unsaved changes?',
      message: `${queued === 1 ? 'One save is' : `${queued} saves are`} not confirmed yet. They are kept on this device and come back when you sign in again.`,
      confirmLabel: 'Sign out',
      tone: 'default',
    }).then((accepted) => {
      if (accepted) signOut()
    })
  }

  // On the page the mark needs the spine behind it: white at 17% shows on nothing lighter.
  const mark = onSettings ? 'nav-mark' : 'border-transparent'
  const circle = onBar ? 'border-line' : onSettings ? 'nav-mark text-ink' : 'border-line bg-surface'

  return (
    <Menu
      aria-label="User menu"
      triggerClassName={`flex h-11 min-w-11 items-center justify-center gap-2 text-sm text-body hover:text-ink focus:outline-hidden ${
        onBar ? `rounded border px-1.5 ${mark}` : 'rounded-full'
      }`}
      trigger={
        <>
          <span className={onSettings && !onBar ? 'spine rounded-full' : undefined}>
            <span className={`flex h-8 w-8 items-center justify-center rounded-full border font-mono text-xs ${circle}`}>
              {user?.first_name?.[0]}{user?.last_name?.[0]}
            </span>
          </span>
          <span className={onBar ? 'hidden xl:block' : 'hidden'}>{user?.first_name} {user?.last_name}</span>
          {onSettings && <span className="sr-only">Settings is the current page</span>}
          {onBar && <Icon name="caret-down" />}
        </>
      }
      header={
        <>
          <div className="font-medium text-ink">{user?.first_name} {user?.last_name}</div>
          <div className="mt-0.5 text-xs text-muted">{user?.email}</div>
          <div className="label mt-1.5">Default {user?.default_currency}</div>
        </>
      }
    >
      {/* A link to the page you are on would say it is the current one, which the avatar already does. */}
      {onSettings ? (
        <MenuAction onAction={() => void navigate({ to: '/settings' })} icon="settings">Settings</MenuAction>
      ) : (
        <MenuLink to="/settings" icon="settings">Settings</MenuLink>
      )}
      <MenuAction onAction={toggleTheme} icon={next === 'dark' ? 'theme-dark' : 'theme-light'}>
        {next === 'dark' ? 'Dark theme' : 'Light theme'}
      </MenuAction>
      <MenuAction onAction={logout} icon="sign-out">Sign out</MenuAction>
    </Menu>
  )
}
