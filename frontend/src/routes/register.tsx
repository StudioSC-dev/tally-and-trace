import { createFileRoute, useNavigate } from '@tanstack/react-router'
import { SignupForm } from '../components/auth/SignupForm'
import { useAuth } from '../contexts/AuthContext'
import { useEffect } from 'react'
import { PageLoader } from '../components/Loading'
import { redirectAfterRegister } from '../utils/registerRedirect'

export const Route = createFileRoute('/register')({
  component: RegisterPage,
})

export function RegisterPage() {
  const { isAuthenticated, isLoading: authLoading } = useAuth()
  const navigate = useNavigate()

  useEffect(() => {
    if (!authLoading && isAuthenticated) {
      navigate({ to: '/' })
    }
  }, [isAuthenticated, authLoading, navigate])

  const handleSuccess = () => redirectAfterRegister(navigate)

  if (authLoading) {
    return <PageLoader />
  }

  if (isAuthenticated) {
    return null // Will redirect
  }

  return <SignupForm onSuccess={handleSuccess} />
}
