import { useNavigate, useRouterState, useSearch } from '@tanstack/react-router'
import { useEffect, useState } from 'react'
import { useVerifyEmailMutation } from '../store/authApi'
import { AuthFrame } from '../components/auth/AuthFrame'
import { Spinner } from '../components/Loading'
import { apiErrorMessage } from '../utils/apiError'
import { Button } from '../components/Button'
import { Icon } from '../components/Icon'

export function VerifyEmailPage() {
  const navigate = useNavigate()
  const { token } = useSearch({ from: '/verify-email' })
  const [verifyEmail, { isLoading, isSuccess, isError, error }] = useVerifyEmailMutation()
  const [countdown, setCountdown] = useState(5)
  const [errorMessage, setErrorMessage] = useState<string>('')

  useEffect(() => {
    if (!token) {
      setErrorMessage('No verification token provided.')
      return
    }

    verifyEmail({ token })
  }, [token, verifyEmail])

  // The reader is on the way somewhere: this page stays up until its code is there, and must not send them elsewhere.
  const going = useRouterState({ select: (s) => s.isLoading })

  useEffect(() => {
    if (going) return
    if (isSuccess && countdown > 0) {
      const timer = setTimeout(() => {
        setCountdown(countdown - 1)
      }, 1000)
      return () => clearTimeout(timer)
    } else if (isSuccess && countdown === 0) {
      // Navigate to onboarding or dashboard
      navigate({ to: '/' })
    }
  }, [going, isSuccess, countdown, navigate])

  useEffect(() => {
    if (isError && error) {
      setErrorMessage(apiErrorMessage(error) || 'Verification failed. Please try again.')
    }
  }, [isError, error])

  if (isLoading) {
    return (
      <AuthFrame heading="Verifying your email..." way={null}>
        <div role="status" className="flex justify-center">
          <Spinner size="lg" />
          <span className="sr-only">Loading</span>
        </div>
      </AuthFrame>
    )
  }

  // Without a token nothing is asked, and it has failed all the same.
  if (isError || !token) {
    return (
      <AuthFrame heading="Verification failed" way={null}>
        <div className="mb-4 flex text-danger">
          <Icon name="error" />
        </div>
        <p className="text-body mb-6">{errorMessage}</p>
        <Button
          variant="primary"
          onClick={() => navigate({ to: '/login', search: { message: undefined } })}
          className="w-full min-h-10 py-1.5 text-base"
        >
          Go to login
        </Button>
      </AuthFrame>
    )
  }

  if (isSuccess) {
    return (
      <AuthFrame heading="Email verified!" way={null}>
        <div className="mb-4 flex text-ok">
          <Icon name="success" />
        </div>
        <p className="text-body mb-6">
          Your email has been successfully verified. Starting your onboarding in {countdown} second{countdown !== 1 ? 's' : ''}...
        </p>
        <div className="w-full bg-sunken rounded-full h-2 mb-4">
          <div
            className="bg-ink h-2 rounded-full transition-all duration-1000"
            style={{ width: `${((5 - countdown) / 5) * 100}%` }}
          ></div>
        </div>
        <Button
          variant="primary"
          onClick={() => navigate({ to: '/' })}
          className="w-full min-h-10 py-1.5 text-base"
        >
          Continue now
        </Button>
      </AuthFrame>
    )
  }

  return null
}
