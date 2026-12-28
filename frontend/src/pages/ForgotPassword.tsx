import { useEffect, useRef, useState } from 'react'
import type { ChangeEvent, FormEvent } from 'react'
import { AuthFrame } from '../components/auth/AuthFrame'
import { Button } from '../components/Button'
import { forgotPassword } from '../store/passwordRequests'
import { keepTypedEmail, typedEmail } from '../store/typedEmail'

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
const EMAIL_ERROR = 'Please enter a valid email address'
// The same whatever the address, so nothing here says whether there is an account.
const FAILED = "We couldn't send the link. Check your connection, then try again."

export function ForgotPasswordPage() {
  const [email, setEmail] = useState(typedEmail)
  const [emailError, setEmailError] = useState(() => (email.trim() && !EMAIL.test(email.trim()) ? EMAIL_ERROR : ''))
  const [error, setError] = useState('')
  const [sending, setSending] = useState(false)
  /** The address the link was asked for, once the server has answered. */
  const [sentTo, setSentTo] = useState<string>()
  // A second press or Enter while a request is out sends nothing.
  const busy = useRef(false)
  const field = useRef<HTMLInputElement>(null)
  const heading = useRef<HTMLHeadingElement>(null)
  const goingBack = useRef(false)

  // Used once: a later visit starts empty.
  useEffect(() => keepTypedEmail(''), [])

  useEffect(() => {
    if (sentTo !== undefined) heading.current?.focus()
    else if (goingBack.current) field.current?.focus()
  }, [sentTo])

  const change = (event: ChangeEvent<HTMLInputElement>) => {
    const value = event.target.value
    setEmail(value)
    setEmailError(value.trim() && !EMAIL.test(value.trim()) ? EMAIL_ERROR : '')
  }

  const submit = async (event: FormEvent) => {
    event.preventDefault()
    if (busy.current) return
    const address = email.trim()
    if (!EMAIL.test(address)) {
      setEmailError(EMAIL_ERROR)
      return
    }
    busy.current = true
    setSending(true)
    setError('')
    const reply = await forgotPassword(address)
    busy.current = false
    setSending(false)
    if (reply.ok) setSentTo(address)
    else setError(FAILED)
  }

  if (sentTo !== undefined) {
    return (
      <AuthFrame heading="Check your email" headingRef={heading}>
        <p className="break-words text-sm text-body">
          If {sentTo} has an account, a link to choose a new password is on its way. It works once, for 4 hours. If it
          doesn&apos;t come in a few minutes, look in your spam folder.
        </p>
        <Button
          variant="secondary"
          className="mt-6 min-h-11 w-full"
          onClick={() => {
            goingBack.current = true
            setSentTo(undefined)
          }}
        >
          Use another address
        </Button>
      </AuthFrame>
    )
  }

  return (
    <AuthFrame heading="Forgot your password?" headingRef={heading}>
      <form className="space-y-5" onSubmit={submit} noValidate>
        {error && (
          <div role="alert" className="border-l-2 border-danger py-1 pl-4">
            <p className="text-sm text-danger">{error}</p>
          </div>
        )}
        <div>
          <label htmlFor="email" className="label mb-1">
            Email address
          </label>
          <input
            ref={field}
            id="email"
            name="email"
            type="email"
            autoComplete="email"
            required
            className="input-field"
            placeholder="you@example.com"
            value={email}
            onChange={change}
            aria-invalid={emailError ? true : undefined}
            aria-describedby={emailError ? 'email-error' : undefined}
          />
          {emailError && (
            <p id="email-error" className="mt-1 text-xs text-danger">
              {emailError}
            </p>
          )}
        </div>
        <Button variant="primary" type="submit" disabled={!!emailError} pending={sending} pendingLabel="Sending…" className="min-h-11 w-full">
          Email me a link
        </Button>
      </form>
    </AuthFrame>
  )
}
