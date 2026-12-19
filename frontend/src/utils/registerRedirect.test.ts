import { describe, expect, it, vi } from 'vitest'
import { redirectAfterRegister } from './registerRedirect'

describe('redirectAfterRegister', () => {
  it('redirects to /login with the verification message', () => {
    const navigate = vi.fn()
    redirectAfterRegister(navigate)
    expect(navigate).toHaveBeenCalledTimes(1)
    expect(navigate).toHaveBeenCalledWith({
      to: '/login',
      search: {
        message: 'Registration successful! Please check your email to verify your account before logging in.',
      },
    })
  })
})
