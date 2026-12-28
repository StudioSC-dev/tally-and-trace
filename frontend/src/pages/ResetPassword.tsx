import { useEffect, useRef, useState } from 'react'
import type { FormEvent, ReactNode } from 'react'
import { useNavigate, useRouter, useSearch } from '@tanstack/react-router'
import { AuthFrame } from '../components/auth/AuthFrame'
import { PasswordRequirements } from '../components/auth/PasswordRequirements'
import { meetsPasswordRules } from '../components/auth/passwordRules'
import { Button } from '../components/Button'
import { IconSwap } from '../components/IconSwap'
import { useAuth } from '../contexts/AuthContext'
import { resetPassword } from '../store/passwordRequests'

const RULES_ERROR = 'Password does not meet all requirements'
const MISMATCH = 'Passwords do not match'
const TOO_MANY = 'Too many tries. Wait a while, then try again.'
const NO_CONNECTION = "Your password wasn't saved: there's no connection. Check it, then try again."
const FAILED = "Your password wasn't saved: something went wrong on our side. Try again in a moment."
const SIGN_IN_WITH_IT = 'Password changed. Sign in with your new password.'

type ValidationItem = { loc?: unknown[]; msg?: string }

/** The messages of a 422 for this field of the body. The rest of each item, which repeats what was sent, is left. */
const messagesFor = (detail: unknown, field: string): string[] =>
  Array.isArray(detail)
    ? (detail as ValidationItem[]).filter((item) => item.loc?.[0] === 'body' && item.loc[1] === field).map((item) => item.msg ?? RULES_ERROR)
    : []

/** Whose session this browser holds now: null for nobody, undefined while another is on the way in. */
function sessionUser(): number | null | undefined {
  const saved = localStorage.getItem('user')
  if (!saved) return localStorage.getItem('access_token') ? undefined : null
  try {
    return (JSON.parse(saved) as { id?: number }).id
  } catch {
    return undefined
  }
}

interface PasswordFieldProps {
  id: string
  label: string
  value: string
  errors: string[]
  onChange: (value: string) => void
  children?: ReactNode
}

function PasswordField({ id, label, value, errors, onChange, children }: PasswordFieldProps) {
  const [shown, setShown] = useState(false)
  return (
    <div>
      <label htmlFor={id} className="label mb-1">
        {label}
      </label>
      <div className="relative">
        <input
          id={id}
          name={id}
          type={shown ? 'text' : 'password'}
          autoComplete="new-password"
          autoCapitalize="none"
          spellCheck={false}
          required
          className="input-field pr-12"
          value={value}
          onChange={(event) => onChange(event.target.value)}
          aria-invalid={errors.length ? true : undefined}
          aria-describedby={errors.length ? `${id}-error` : undefined}
        />
        <button
          type="button"
          onClick={() => setShown(!shown)}
          className="tap-target absolute right-0 top-1/2 flex -translate-y-1/2 items-center justify-center text-muted hover:text-body"
          aria-label={shown ? 'Hide password' : 'Show password'}
        >
          <IconSwap name={shown ? 'hide' : 'show'} />
        </button>
      </div>
      {errors.length > 0 && (
        <div id={`${id}-error`} className="mt-1 text-xs text-danger">
          {errors.map((message) => (
            <p key={message}>{message}</p>
          ))}
        </div>
      )}
      {children}
    </div>
  )
}

export function ResetPasswordPage() {
  const { token } = useSearch({ from: '/reset-password' })
  // Another link is another form: nothing typed, shown or on its way is carried over.
  return <ResetForm key={token ?? ''} token={token} />
}

function ResetForm({ token }: { token?: string }) {
  const navigate = useNavigate()
  const router = useRouter()
  const { user, logout } = useAuth()
  const [password, setPassword] = useState('')
  const [confirm, setConfirm] = useState('')
  const [passwordErrors, setPasswordErrors] = useState<string[]>([])
  const [confirmError, setConfirmError] = useState('')
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)
  /** The server refused the link. */
  const [refused, setRefused] = useState(false)
  // A second press or Enter while a request is out sends nothing.
  const busy = useRef(false)
  const heading = useRef<HTMLHeadingElement>(null)
  const dead = !token || refused

  useEffect(() => {
    if (refused) heading.current?.focus()
  }, [refused])

  /**
   * The reset signs the person out everywhere, so a browser still signed in is signed out, as Sign out does it. Only
   * the session that sent the form is ended. Where the reader is now is read from the router, which knows a page still
   * on its way. Signing in or out draws the page anew, so this form being gone says nothing.
   */
  const saved = (sender: number | undefined) => {
    const { pathname, search } = router.latestLocation
    const stayed =
      pathname === '/login' || (pathname === '/reset-password' && String((search as { token?: unknown }).token) === token)
    const session = sender === undefined ? undefined : sessionUser()
    const signIn = { to: '/login', search: { message: SIGN_IN_WITH_IT } } as const
    if (session === null) {
      // Ended while the save was out: nothing to sign out, and a fresh load drops what this tab still shows.
      const { href } = router.buildLocation(signIn)
      if (stayed) window.location.replace(href)
      else window.location.assign(href)
      return
    }
    const signOut = sender !== undefined && session === sender
    if (!stayed && !signOut) return
    // On the way first, so that the page left behind doesn't send the reader to sign in without the message.
    void navigate({ ...signIn, replace: stayed })
    if (signOut) logout()
  }

  const submit = async (event: FormEvent) => {
    event.preventDefault()
    if (busy.current || !token) return
    const unmet = !meetsPasswordRules(password)
    const differ = confirm !== password
    setPasswordErrors(unmet ? [RULES_ERROR] : [])
    setConfirmError(differ ? MISMATCH : '')
    setError('')
    if (unmet || differ) return
    busy.current = true
    setSaving(true)
    const sender = user?.id
    // Sign in's code is asked for now, and waited for by nothing here.
    void router.preloadRoute({ to: '/login', search: { message: undefined } })
    const reply = await resetPassword(token, password)
    // The button stays busy while the reader is on the way to sign in.
    if (reply.ok) return saved(sender)
    busy.current = false
    setSaving(false)
    const forPassword = reply.status === 422 ? messagesFor(reply.detail, 'new_password') : []
    if (reply.status === 400 || (reply.status === 422 && messagesFor(reply.detail, 'token').length > 0)) setRefused(true)
    else if (forPassword.length > 0) setPasswordErrors(forPassword)
    else setError(reply.status === 429 ? TOO_MANY : reply.status === null ? NO_CONNECTION : FAILED)
  }

  if (dead) {
    return (
      <AuthFrame heading="This link doesn't work any more" headingRef={heading}>
        <p className="text-sm text-body">It may have been used already, or be more than 4 hours old.</p>
        <Button variant="primary" className="mt-6 min-h-11 w-full" onClick={() => void navigate({ to: '/forgot-password' })}>
          Email me a new link
        </Button>
      </AuthFrame>
    )
  }

  // As on sign-up, two that differ are said as they are typed.
  const mismatch = confirmError || (confirm && confirm !== password ? MISMATCH : '')

  return (
    <AuthFrame heading="Choose a new password" headingRef={heading} note="Saving it signs you out on every device.">
      <form className="space-y-5" onSubmit={submit} noValidate>
        {error && (
          <div role="alert" className="border-l-2 border-danger py-1 pl-4">
            <p className="text-sm text-danger">{error}</p>
          </div>
        )}
        <PasswordField
          id="password"
          label="New password"
          value={password}
          errors={passwordErrors}
          onChange={(value) => {
            setPassword(value)
            setPasswordErrors([])
            setConfirmError('')
          }}
        >
          {password && <PasswordRequirements password={password} />}
        </PasswordField>
        <PasswordField
          id="confirmPassword"
          label="Confirm password"
          value={confirm}
          errors={mismatch ? [mismatch] : []}
          onChange={(value) => {
            setConfirm(value)
            setConfirmError('')
          }}
        />
        <Button variant="primary" type="submit" pending={saving} className="min-h-11 w-full">
          Save new password
        </Button>
      </form>
    </AuthFrame>
  )
}
